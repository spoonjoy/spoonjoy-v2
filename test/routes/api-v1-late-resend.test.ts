// A change whose answer was lost can wait on a phone for weeks before it is sent again. Each test here sends a change
// that makes something, ignores its answer, moves the clock on, sends the same request again, and looks at what is there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { action } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import * as recipeImport from "~/lib/recipe-import.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { createTestRecipe, createTestUser, getOrCreateIngredientRef, getOrCreateUnit } from "../utils";

// Rows seeded through the local client hold dates D1's adapter can't read, so only the SQL sent to the binding runs on D1.
vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("~/lib/route-platform.server")>(),
  getRequestDb: () => getLocalDb(),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const START = new Date("2026-03-02T08:00:00.000Z");
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Db = Awaited<ReturnType<typeof getLocalDb>>;
type Made = { id: string; recipeId: string; imageUrl: string; attribution: unknown };
/** Each thing the change made, by its name in the answer. */
type AnswerData = Record<string, Made> & { mutation: { replayed: boolean } };
type Send = { path: string; body: Record<string, unknown> | (() => UndiciFormData); env?: Record<string, unknown> };

function photoBucket() {
  const keys = new Set<string>();
  return {
    put: vi.fn(async (key: string) => void keys.add(key)),
    get: vi.fn(async (key: string) => (keys.has(key) ? { key } : null)),
    head: vi.fn(async (key: string) => (keys.has(key) ? { key } : null)),
    delete: vi.fn(async (key: string) => void keys.delete(key)),
  };
}

function photoForm(fields: Record<string, string>) {
  return () => {
    const form = new UndiciFormData();
    form.append("photo", new File([PNG_BYTES], "dish.png", { type: "image/png" }));
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    return form;
  };
}

async function kitchen(db: Db) {
  const cook = await db.user.create({ data: createTestUser() });
  const friend = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, cook.id, "Late resend", { scopes: ["kitchen:write", "shopping_list:write"] });
  const list = await db.shoppingList.create({ data: { authorId: cook.id } });
  const unit = await getOrCreateUnit(db, "cup");
  const ref = await getOrCreateIngredientRef(db, `late flour ${faker.string.alphanumeric(8)}`.toLowerCase());
  const recipeOf = async (chefId: string, title: string) => {
    const recipe = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: `${title} ${faker.string.alphanumeric(8)}` } });
    const step = await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 1, stepTitle: "Mix", description: "Mix it." } });
    await db.ingredient.create({ data: { recipeId: recipe.id, stepNum: 1, quantity: 2, unitId: unit.id, ingredientRefId: ref.id } });
    return { ...recipe, stepId: step.id };
  };
  return { cook, friend, token, list, own: await recipeOf(cook.id, "Own bread"), theirs: await recipeOf(friend.id, "Friend's bread") };
}

describe("a change sent again weeks after its answer was lost", () => {
  let db: Db;
  let d1: SqliteD1 | null;
  let sends = 0;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    await cleanupDatabase();
    db = await getLocalDb();
    d1 = null;
  });

  afterEach(async () => {
    d1?.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  async function send(token: string, { path, body, env = {} }: Send) {
    const multipart = typeof body === "function";
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Request-Id": `req_late_${(sends += 1)}`,
        ...(multipart ? {} : { "Content-Type": "application/json" }),
      },
      body: multipart ? body() : JSON.stringify(body),
      ...(multipart ? { duplex: "half" as const } : {}),
    });
    const response = await action({
      request,
      params: { "*": path },
      context: { cloudflare: { env, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } } },
    } as never);
    return { status: response.status, ...(await response.json()) as { data: AnswerData; error?: unknown } };
  }

  /** Sends it, then again `days` later, and answers both. */
  async function sendTwice(token: string, request: Send, days = 45) {
    const first = await send(token, request);
    expect(first.error).toBeUndefined();
    vi.setSystemTime(new Date(Date.now() + days * DAY_MS));
    const again = await send(token, request);
    expect(again.error).toBeUndefined();
    expect(again.status).toBe(first.status);
    expect(first.data.mutation.replayed).toBe(false);
    expect(again.data.mutation.replayed).toBe(true);
    return { first: first.data, again: again.data };
  }

  /** An importer that writes a recipe under the id it is given, as the real one does. */
  function stubImporter() {
    return vi.spyOn(recipeImport, "importRecipeFromSource").mockImplementation(async (input, deps) => {
      const recipe = await (deps.db as Db).recipe.create({
        data: { ...createTestRecipe(input.chefId), id: input.recipeId, title: `Imported soup ${faker.string.alphanumeric(8)}` },
      });
      return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false } as never;
    });
  }

  it("imports a recipe once", async () => {
    const { cook, token } = await kitchen(db);
    const importer = stubImporter();
    const before = await db.recipe.count({ where: { chefId: cook.id } });
    const { first, again } = await sendTwice(token, {
      path: "recipes/import",
      body: { clientMutationId: "late-import", source: { type: "text", text: "Soup\n1 cup stock" } },
      env: { OPENAI_API_KEY: "test-key" },
    });
    expect(importer).toHaveBeenCalledTimes(1);
    expect(await db.recipe.count({ where: { chefId: cook.id } })).toBe(before + 1);
    expect(again).toEqual({ ...first, mutation: { clientMutationId: "late-import", replayed: true } });
  });

  it("copies someone's recipe once", async () => {
    const { cook, token, theirs } = await kitchen(db);
    const { first, again } = await sendTwice(token, { path: `recipes/${theirs.id}/fork`, body: { clientMutationId: "late-fork" } });
    expect(await db.recipe.count({ where: { chefId: cook.id, sourceRecipeId: theirs.id } })).toBe(1);
    expect(again).toEqual({ ...first, mutation: { clientMutationId: "late-fork", replayed: true } });
  });

  it("logs a cook once, without a photo and with one", async () => {
    const { cook, token, theirs, own } = await kitchen(db);
    const plain = await sendTwice(token, { path: `recipes/${theirs.id}/spoons`, body: { clientMutationId: "late-cook", note: "Good" } });
    expect(plain.again).toEqual({ ...plain.first, mutation: { clientMutationId: "late-cook", replayed: true } });
    expect(await db.recipeSpoon.count({ where: { chefId: cook.id } })).toBe(1);

    const PHOTOS = photoBucket();
    const photo = await sendTwice(token, {
      path: `recipes/${own.id}/spoons`,
      body: photoForm({ clientMutationId: "late-cook-photo", note: "Better", useAsRecipeCover: "true" }),
      env: { PHOTOS },
    });
    expect(photo.again.spoon).toEqual(photo.first.spoon);
    expect(photo.again.createdCover.id).toBe(photo.first.createdCover.id);
    expect(PHOTOS.put).toHaveBeenCalledTimes(1);
    expect(await db.recipeSpoon.count({ where: { chefId: cook.id } })).toBe(2);
    expect(await db.recipeCover.count({ where: { recipeId: own.id } })).toBe(1);
  });

  it.each(["Prisma", "D1"])("adds a shopping item's amount, and a recipe's ingredients, once through %s", async (store) => {
    const { token, list, own } = await kitchen(db);
    if (store === "D1") d1 = sqliteD1();
    const env = d1 ? { DB: d1.binding } : {};
    const quantities = async () => (await db.shoppingListItem.findMany({ where: { shoppingListId: list.id }, orderBy: { sortIndex: "asc" } })).map(({ quantity }) => quantity);

    const item = await sendTwice(token, { path: "shopping-list/items", body: { clientMutationId: "late-item", name: "late lemons", quantity: 3 }, env });
    expect(await quantities()).toEqual([3]);
    expect(item.again).toEqual({ ...item.first, mutation: { clientMutationId: "late-item", replayed: true } });

    const recipe = await sendTwice(token, { path: "shopping-list/add-from-recipe", body: { clientMutationId: "late-recipe", recipeId: own.id }, env });
    expect(await quantities()).toEqual([3, 2]);
    expect(recipe.again).toEqual({ ...recipe.first, mutation: { clientMutationId: "late-recipe", replayed: true } });
  });

  it("keeps the shopping list's own guard as long as the key, for an answer the server could not save", async () => {
    const { token, list, own } = await kitchen(db);
    d1 = sqliteD1();
    const env = { DB: d1.binding };
    const requests: Send[] = [
      { path: "shopping-list/items", body: { clientMutationId: "guard-item", name: "guard lemons", quantity: 3 }, env },
      { path: "shopping-list/add-from-recipe", body: { clientMutationId: "guard-recipe", recipeId: own.id }, env },
    ];
    for (const request of requests) {
      await send(token, request);
      await db.apiIdempotencyKey.updateMany({
        where: { key: request.body && "clientMutationId" in request.body ? String(request.body.clientMutationId) : "" },
        data: { responseStatus: null, responseBody: null },
      });
    }
    vi.setSystemTime(new Date(START.getTime() + 45 * DAY_MS));
    for (const request of requests) expect((await send(token, request)).error).toBeUndefined();
    const items = await db.shoppingListItem.findMany({ where: { shoppingListId: list.id }, orderBy: { sortIndex: "asc" } });
    expect(items.map(({ quantity }) => quantity)).toEqual([3, 2]);
  });

  it("makes a cover once, uploaded, from an address, from a cook's photo, drawn or redone", async () => {
    const { cook, token, own } = await kitchen(db);
    const PHOTOS = photoBucket();
    const env = { PHOTOS };
    const covers = () => db.recipeCover.count({ where: { recipeId: own.id } });

    const upload = await sendTwice(token, {
      path: `recipes/${own.id}/image`,
      body: photoForm({ clientMutationId: "late-upload", generateEditorial: "false", postAsSpoon: "true", note: "First" }),
      env,
    }, 20);
    expect(upload.again).toEqual({ ...upload.first, mutation: { clientMutationId: "late-upload", replayed: true } });
    expect(await covers()).toBe(1);
    expect(await db.recipeSpoon.count({ where: { recipeId: own.id } })).toBe(1);

    const spoon = await db.recipeSpoon.create({
      data: { chefId: cook.id, recipeId: own.id, photoUrl: "/photos/spoons/late.jpg", cookedAt: START },
    });
    const kinds: Array<[string, Record<string, unknown>]> = [
      [`recipes/${own.id}/covers/from-spoon/${spoon.id}`, { clientMutationId: "late-from-cook", generateEditorial: false }],
      [`recipes/${own.id}/covers/generate`, { clientMutationId: "late-drawn" }],
      [`recipes/${own.id}/covers/regenerate`, { clientMutationId: "late-redone", coverId: upload.first.createdCover.id }],
    ];
    for (const [path, body] of kinds) {
      const before = await covers();
      const { first, again } = await sendTwice(token, { path, body, env }, 20);
      const after = await covers();
      expect(after - before).toBeLessThanOrEqual(1);
      expect(again.createdCover.id).toBe(first.createdCover.id);
      expect(again.previousActiveCover?.id).toBe(first.previousActiveCover?.id);
    }
    expect(await covers()).toBe(4);
  });

  it("answers a new recipe and a new cookbook with the first one, even after a rename", async () => {
    const { cook, token } = await kitchen(db);
    const recipe = await sendTwice(token, { path: "recipes", body: { clientMutationId: "late-recipe-new", title: "Late loaf", steps: [] } });
    expect(recipe.again.recipe.id).toBe(recipe.first.recipe.id);

    const request = { path: "cookbooks", body: { clientMutationId: "late-cookbook", title: "Late suppers" } };
    const cookbook = await sendTwice(token, request, 30);
    expect(cookbook.again).toEqual({ ...cookbook.first, mutation: { clientMutationId: "late-cookbook", replayed: true } });
    await db.cookbook.update({ where: { id: cookbook.first.cookbook.id }, data: { title: "Sunday suppers" } });
    const renamed = await send(token, request);
    expect(renamed.data.cookbook).toMatchObject({ id: cookbook.first.cookbook.id, title: "Sunday suppers" });
    expect(await db.cookbook.count({ where: { authorId: cook.id } })).toBe(1);
  });

  it("answers a new step and a new ingredient with the first one", async () => {
    const { token, own } = await kitchen(db);
    const step = await sendTwice(token, { path: `recipes/${own.id}/steps`, body: { clientMutationId: "late-step", stepNum: 2, description: "Bake it." } });
    expect(step.again).toEqual({ ...step.first, mutation: { clientMutationId: "late-step", replayed: true } });
    const ingredient = await sendTwice(token, {
      path: `recipes/${own.id}/steps/${own.stepId}/ingredients`,
      body: { clientMutationId: "late-ingredient", quantity: 1, unit: "cup", name: "late salt" },
    });
    expect(ingredient.again).toEqual({ ...ingredient.first, mutation: { clientMutationId: "late-ingredient", replayed: true } });
    expect(await db.recipeStep.count({ where: { recipeId: own.id } })).toBe(2);
  });
});
