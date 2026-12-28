import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { action } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../utils";

const VAPID_ENV = {
  VAPID_PUBLIC_KEY: "test-public",
  VAPID_PRIVATE_KEY: "test-private",
  VAPID_SUBJECT: "mailto:test@example.com",
};

describe("API v1 notifies chefs about cooks and saves, as the website does", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function chefWithToken() {
    const chef = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, chef.id, "Phone", { scopes: ["kitchen:write"] });
    return { chef, token };
  }

  async function post(path: string, token: string, body: Record<string, unknown> | UndiciFormData, env: Record<string, unknown> = {}) {
    const isForm = body instanceof UndiciFormData;
    const background: Promise<unknown>[] = [];
    const response = await action({
      request: new UndiciRequest(`http://localhost/api/v1/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, ...(isForm ? {} : { "Content-Type": "application/json" }) },
        body: isForm ? body : JSON.stringify(body),
      }),
      params: { "*": path },
      context: {
        cloudflare: { env: { ...VAPID_ENV, ...env }, ctx: { waitUntil: (task: Promise<unknown>) => background.push(task) } },
      },
    } as never);
    await Promise.all(background);
    return response;
  }

  /** As when a write finished but its answer was never saved: the phone's retry recovers it. */
  const loseAnswer = (userId: string) => db.apiIdempotencyKey.updateMany({
    where: { userId }, data: { responseStatus: null, responseBody: null },
  });

  const eventsFor = (recipientId: string) =>
    db.notificationEvent.findMany({ where: { recipientId }, select: { kind: true, payload: true } });

  it("tells the recipe's chef about a cook once, through replays and recovery", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const recipe = await db.recipe.create({ data: createTestRecipe(owner.id) });
    const { chef: cook, token } = await chefWithToken();
    const path = `recipes/${recipe.id}/spoons`;
    const body = { clientMutationId: "phone-cook", note: "Lovely" };

    expect((await post(path, token, body)).status).toBe(201);
    expect((await post(path, token, body)).status).toBe(201);
    const events = await eventsFor(owner.id);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("spoon_on_my_recipe");
    expect(JSON.parse(events[0].payload)).toEqual({
      recipeId: recipe.id, recipeTitle: recipe.title, spoonerUsername: cook.username,
    });

    await loseAnswer(cook.id);
    expect((await post(path, token, body)).status).toBe(201);
    expect(await eventsFor(owner.id)).toHaveLength(1);

    // The first try stopped before notifying: the recovery sends it.
    await db.notificationEvent.deleteMany({ where: { recipientId: owner.id } });
    await loseAnswer(cook.id);
    expect((await post(path, token, body)).status).toBe(201);
    expect(await eventsFor(owner.id)).toHaveLength(1);
    expect(await db.recipeSpoon.count({ where: { recipeId: recipe.id } })).toBe(1);
  });

  it("tells fellow chefs about a chef's first cook of a new recipe, logged alone or with the recipe's photo", async () => {
    const { chef, token } = await chefWithToken();
    const fan = await db.user.create({ data: createTestUser() });
    const cookedBefore = await db.recipe.create({ data: createTestRecipe(chef.id) });
    await db.recipeSpoon.create({ data: { chefId: fan.id, recipeId: cookedBefore.id } });
    const [logged, photographed] = [
      await db.recipe.create({ data: createTestRecipe(chef.id) }),
      await db.recipe.create({ data: createTestRecipe(chef.id) }),
    ];

    expect((await post(`recipes/${logged.id}/spoons`, token, { clientMutationId: "first-cook", note: "Finally" })).status).toBe(201);

    const stored = new Set<string>();
    const find = async (key: string) => (stored.has(key) ? { key } : null);
    const PHOTOS = {
      put: vi.fn(async (key: string) => void stored.add(key)),
      get: vi.fn(find),
      head: vi.fn(find),
      delete: vi.fn(async (key: string) => void stored.delete(key)),
    };
    const upload = (postAsSpoon: boolean) => {
      const form = new UndiciFormData();
      form.append("clientMutationId", `photo-${postAsSpoon}`);
      form.append("photo", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "dish.png", { type: "image/png" }));
      form.append("postAsSpoon", String(postAsSpoon));
      form.append("generateEditorial", "false");
      return post(`recipes/${photographed.id}/image`, token, form, { PHOTOS });
    };
    expect((await upload(true)).status).toBe(201);

    const events = await eventsFor(fan.id);
    expect(events.map(({ kind }) => kind)).toEqual(["fellow_chef_origin_cook", "fellow_chef_origin_cook"]);
    expect(events.map(({ payload }) => JSON.parse(payload).recipeId).sort()).toEqual([logged.id, photographed.id].sort());
    expect(await eventsFor(chef.id)).toEqual([]);

    // The first try stopped before notifying: the recovery sends it. A photo that is no cook tells nobody.
    expect((await upload(false)).status).toBe(201);
    await db.notificationEvent.deleteMany({ where: { recipientId: fan.id } });
    await loseAnswer(chef.id);
    expect((await upload(true)).status).toBe(201);
    expect((await upload(false)).status).toBe(201);
    expect((await eventsFor(fan.id)).map(({ payload }) => JSON.parse(payload).recipeId)).toEqual([photographed.id]);
  });

  it("tells the recipe's chef about a cookbook save, and not when it is already there", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const recipe = await db.recipe.create({ data: createTestRecipe(owner.id) });
    const { chef: saver, token } = await chefWithToken();
    const cookbook = await db.cookbook.create({ data: { title: "Keepers", authorId: saver.id } });
    const path = `cookbooks/${cookbook.id}/recipes/${recipe.id}`;

    expect((await post(path, token, { clientMutationId: "save-1" })).status).toBe(201);
    expect((await post(path, token, { clientMutationId: "save-2" })).status).toBe(200);
    const events = await eventsFor(owner.id);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("cookbook_save_of_mine");
    expect(JSON.parse(events[0].payload)).toMatchObject({ recipeId: recipe.id, actorUsername: saver.username });
  });
});
