// A change whose answer was lost can wait on a phone for weeks before it is sent again. Each test here sends a change
// that makes something, ignores its answer, moves the clock on, sends the same request again, and looks at what is there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { action } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { deleteExpiredIdempotencyKeys } from "~/lib/api-idempotency.server";
import { d1WriteOnceClaim, d1WriteOnceKey } from "~/lib/d1-write-once.server";
import { getLocalDb } from "~/lib/db.server";
import { LATE_RESEND_TTL_MS } from "~/lib/late-resend.server";
import * as recipeImport from "~/lib/recipe-import.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { NETWORK_LOST_MESSAGE } from "../helpers/flaky-d1";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { expectConsoleError } from "../warning-policy";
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
        data: { responseStatus: null, responseBody: null, updatedAt: START },
      });
    }
    // The recipe has an ingredient more by then, which the add that was made didn't list.
    const more = await getOrCreateIngredientRef(db, `late yeast ${faker.string.alphanumeric(8)}`.toLowerCase());
    const cup = await getOrCreateUnit(db, "cup");
    await db.ingredient.create({ data: { recipeId: own.id, stepNum: 1, quantity: 1, unitId: cup.id, ingredientRefId: more.id } });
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
      [`recipes/${own.id}/covers`, { clientMutationId: "late-address", imageUrl: upload.first.createdCover.imageUrl, generateEditorial: false }],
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
    // Redoing a cover that has no drawn picture yet fills that same cover.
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

  const keyOf = (key: string) => db.apiIdempotencyKey.findFirstOrThrow({ where: { key } });
  const savedOf = async (key: string) => (await keyOf(key)).responseBody!;

  it("keeps the key for 90 days, and none of the text of what was made", async () => {
    const { token, own, theirs, friend } = await kitchen(db);
    const sent: Array<[string, Send]> = [
      ["text-recipe", { path: "recipes", body: { clientMutationId: "text-recipe", title: "Secret loaf", description: "Secret crumb", steps: [{ description: "Secret step" }] } }],
      ["text-fork", { path: `recipes/${theirs.id}/fork`, body: { clientMutationId: "text-fork", title: "Secret copy" } }],
      ["text-cook", { path: `recipes/${own.id}/spoons`, body: { clientMutationId: "text-cook", note: "Secret note" } }],
      ["text-item", { path: "shopping-list/items", body: { clientMutationId: "text-item", name: "secret lemons", quantity: 1 } }],
      ["text-list", { path: "shopping-list/add-from-recipe", body: { clientMutationId: "text-list", recipeId: theirs.id } }],
      ["text-cookbook", { path: "cookbooks", body: { clientMutationId: "text-cookbook", title: "Secret suppers" } }],
    ];
    for (const [key, request] of sent) {
      expect((await send(token, request)).error).toBeUndefined();
      const { expiresAt, createdAt, responseBody } = await keyOf(key);
      expect(expiresAt.getTime() - createdAt.getTime()).toBe(LATE_RESEND_TTL_MS);
      for (const text of ["secret", "bread", friend.username.toLowerCase()]) expect(responseBody!.toLowerCase()).not.toContain(text);
    }
  });

  it("answers null and the id for what was deleted since, and doesn't make it again", async () => {
    const { cook, token, list, own } = await kitchen(db);
    const requests = {
      recipe: { path: "recipes", body: { clientMutationId: "gone-recipe", title: "Gone loaf", steps: [] } },
      cookbook: { path: "cookbooks", body: { clientMutationId: "gone-cookbook", title: "Gone suppers" } },
      ingredient: { path: `recipes/${own.id}/steps/${own.stepId}/ingredients`, body: { clientMutationId: "gone-ingredient", quantity: 1, unit: "cup", name: "gone salt" } },
      step: { path: `recipes/${own.id}/steps`, body: { clientMutationId: "gone-step", stepNum: 2, description: "Bake it." } },
      item: { path: "shopping-list/items", body: { clientMutationId: "gone-item", name: "gone lemons", quantity: 3 } },
      spoon: { path: `recipes/${own.id}/spoons`, body: { clientMutationId: "gone-spoon", note: "Gone" } },
    } satisfies Record<string, Send>;
    const ids: Record<string, string> = {};
    for (const [name, request] of Object.entries(requests)) {
      const { data, error } = await send(token, request);
      expect(error).toBeUndefined();
      ids[name] = data[name].id;
    }
    const recipes = await db.recipe.count({ where: { chefId: cook.id } });
    await db.recipe.update({ where: { id: ids.recipe }, data: { deletedAt: new Date() } });
    await db.cookbook.delete({ where: { id: ids.cookbook } });
    await db.ingredient.delete({ where: { id: ids.ingredient } });
    await db.recipeStep.delete({ where: { id: ids.step } });
    // The app deletes these two by marking them, so their text is still in the table.
    await db.shoppingListItem.update({ where: { id: ids.item }, data: { deletedAt: new Date() } });
    await db.recipeSpoon.update({ where: { id: ids.spoon }, data: { deletedAt: new Date() } });
    vi.setSystemTime(new Date(Date.now() + 45 * DAY_MS));

    for (const [name, request] of Object.entries(requests)) {
      const { data } = await send(token, request);
      expect(data).toMatchObject({ [name]: null, [`${name}Id`]: ids[name], mutation: { replayed: true } });
    }
    expect(await db.recipe.count({ where: { chefId: cook.id } })).toBe(recipes);
    expect(await db.cookbook.count({ where: { authorId: cook.id } })).toBe(0);
    expect(await db.recipeStep.count({ where: { recipeId: own.id } })).toBe(1);
    expect(await db.shoppingListItem.count({ where: { shoppingListId: list.id, deletedAt: null } })).toBe(0);
    expect(await db.recipeSpoon.count({ where: { recipeId: own.id } })).toBe(1);

    // The recipe a step and an ingredient went into can be gone too.
    await db.recipe.update({ where: { id: own.id }, data: { deletedAt: new Date() } });
    const ingredient = await send(token, requests.ingredient);
    expect(ingredient.data).toMatchObject({ recipe: null, recipeId: own.id, step: null, stepId: own.stepId, ingredient: null, ingredientId: ids.ingredient });
  });

  it("no longer shows a friend's recipe that has gone private or been deleted, or its covers", async () => {
    const { token, theirs } = await kitchen(db);
    const cover = await db.recipeCover.create({ data: { recipeId: theirs.id, imageUrl: "/photos/recipes/theirs.jpg", sourceType: "chef-upload", status: "ready" } });
    await db.recipe.update({ where: { id: theirs.id }, data: { activeCoverId: cover.id, activeCoverVariant: "image" } });
    const fork: Send = { path: `recipes/${theirs.id}/fork`, body: { clientMutationId: "private-fork" } };
    const cooked: Send = { path: `recipes/${theirs.id}/spoons`, body: { clientMutationId: "private-cook", note: "Mine" } };
    const listed: Send = { path: "shopping-list/add-from-recipe", body: { clientMutationId: "private-list", recipeId: theirs.id } };
    for (const request of [fork, cooked, listed]) expect((await send(token, request)).error).toBeUndefined();
    expect((await send(token, cooked)).data.activeCover.id).toBe(cover.id);

    const seesNoSource = async () => {
      const copy = await send(token, fork);
      expect(copy.data).toMatchObject({ fork: null, recipe: { id: expect.any(String) } });
      const cook = await send(token, cooked);
      expect(cook.data).toMatchObject({ spoon: { recipeId: theirs.id }, activeCover: null, previousActiveCover: null, createdCover: null, generationStatus: null });
      const list = await send(token, listed);
      expect(list.data).toMatchObject({ recipe: null, recipeId: theirs.id, items: [{ quantity: 2 }] });
      expect(JSON.stringify([cook.data, list.data])).not.toContain(theirs.title);
      return copy.data;
    };
    await db.recipe.update({ where: { id: theirs.id }, data: { visibility: "private" } });
    expect(JSON.stringify((await seesNoSource()).recipe.attribution)).not.toContain(theirs.id);
    await db.recipe.update({ where: { id: theirs.id }, data: { visibility: "public", deletedAt: new Date() } });
    await seesNoSource();
    // The copy itself is gone: there is nothing left to say about where it came from.
    await db.recipe.updateMany({ where: { sourceRecipeId: theirs.id }, data: { deletedAt: new Date() } });
    expect((await send(token, fork)).data).toMatchObject({ fork: null, recipe: null });
  });

  it("answers a cover made over an earlier one with both, as they are now", async () => {
    const { token, own } = await kitchen(db);
    const env = { PHOTOS: photoBucket() };
    const upload = (id: string): Send => ({ path: `recipes/${own.id}/image`, body: photoForm({ clientMutationId: id, generateEditorial: "false" }), env });
    const first = await send(token, upload("cover-one"));
    const second = await sendTwice(token, upload("cover-two"));
    expect(second.first.previousActiveCover.id).toBe(first.data.createdCover.id);
    expect(second.again).toEqual({ ...second.first, mutation: { clientMutationId: "cover-two", replayed: true } });
  });

  it("keeps an answer that made nothing for a day, like any other", async () => {
    const { token } = await kitchen(db);
    // The server has no import provider, so the import says so and makes nothing.
    const request: Send = { path: "recipes/import", body: { clientMutationId: "made-nothing", source: { type: "text", text: "Soup" } } };
    expect((await send(token, request)).data.importCode).toBe("provider_secret_required");
    const { expiresAt, createdAt } = await keyOf("made-nothing");
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(DAY_MS);
    expect((await send(token, request)).data).toMatchObject({ importCode: "provider_secret_required", mutation: { replayed: true } });
  });

  it("answers from a whole answer saved before keys were kept this long", async () => {
    const { token } = await kitchen(db);
    const request: Send = { path: "cookbooks", body: { clientMutationId: "older", title: "Older suppers" } };
    const { data } = await send(token, request);
    await db.apiIdempotencyKey.updateMany({ where: { key: "older" }, data: { responseBody: JSON.stringify({ ok: true, requestId: "req_older", data }) } });
    expect((await send(token, request)).data).toEqual({ ...data, mutation: { clientMutationId: "older", replayed: true } });
  });

  it("takes over a change whose first try stopped before its answer was saved", async () => {
    const { cook, token, own } = await kitchen(db);
    const cookbook: Send = { path: "cookbooks", body: { clientMutationId: "stopped-cookbook", title: "Stopped suppers" } };
    const first = await send(token, cookbook);
    const env = { PHOTOS: photoBucket() };
    const upload: Send = { path: `recipes/${own.id}/image`, body: photoForm({ clientMutationId: "stopped-upload", generateEditorial: "false", postAsSpoon: "true" }), env };
    await send(token, upload);
    const { id: uploadKey } = await keyOf("stopped-upload");
    // The upload stopped before it was marked finished, and neither saved its answer.
    await db.apiMutationTombstone.deleteMany({ where: { idempotencyKeyId: uploadKey } });
    await db.apiIdempotencyKey.updateMany({ data: { responseStatus: null, responseBody: null, updatedAt: START } });

    vi.setSystemTime(new Date(Date.now() + 45 * DAY_MS));
    const again = await send(token, cookbook);
    expect(again.data).toMatchObject({ cookbook: { id: first.data.cookbook.id }, mutation: { replayed: true } });
    expect(await db.cookbook.count({ where: { authorId: cook.id } })).toBe(1);
    expect(await savedOf("stopped-cookbook")).not.toContain("Stopped suppers");

    const uploaded = await send(token, upload);
    expect(uploaded.error).toBeUndefined();
    expect(uploaded.data.createdCover.id).toBe(uploadKey);
    expect(await db.recipeCover.count({ where: { recipeId: own.id } })).toBe(1);
    expect(await db.recipeSpoon.count({ where: { recipeId: own.id } })).toBe(1);
  });

  it("finds what a stopped first try made, however it was changed or deleted since", async () => {
    const { cook, token, own, theirs } = await kitchen(db);
    stubImporter();
    const env = { PHOTOS: photoBucket() };
    const photo = (await send(token, { path: `recipes/${own.id}/image`, body: photoForm({ clientMutationId: "stopped-photo", generateEditorial: "false", postAsSpoon: "true" }), env })).data;
    // Redoing this one makes a new cover, because it already has a drawn picture to keep.
    const drawn = await db.recipeCover.create({
      data: { recipeId: own.id, imageUrl: photo.createdCover.imageUrl, sourceImageUrl: photo.createdCover.imageUrl, stylizedImageUrl: "/photos/drawn.jpg", sourceType: "chef-upload", status: "ready", createdById: cook.id },
    });
    const covers = `recipes/${own.id}/covers`;
    const sent: Array<{ name: string; path: string; body: Record<string, unknown> }> = [
      { name: "recipe", path: "recipes", body: { title: "Stopped loaf", steps: [] } },
      { name: "recipe", path: "recipes/import", body: { source: { type: "text", text: "Soup" } } },
      { name: "recipe", path: `recipes/${theirs.id}/fork`, body: {} },
      { name: "step", path: `recipes/${own.id}/steps`, body: { stepNum: 2, description: "Bake it." } },
      { name: "ingredient", path: `recipes/${own.id}/steps/${own.stepId}/ingredients`, body: { quantity: 1, unit: "cup", name: "stopped salt" } },
      { name: "spoon", path: `recipes/${theirs.id}/spoons`, body: { note: "Stopped" } },
      { name: "cookbook", path: "cookbooks", body: { title: "Stopped suppers" } },
      { name: "cookbook", path: "cookbooks", body: { title: "Stopped lunches" } },
      { name: "createdCover", path: covers, body: { imageUrl: photo.createdCover.imageUrl, generateEditorial: false } },
      { name: "createdCover", path: `${covers}/generate`, body: {} },
      { name: "createdCover", path: `${covers}/regenerate`, body: { coverId: drawn.id } },
      { name: "createdCover", path: `${covers}/from-spoon/${photo.spoon.id}`, body: { generateEditorial: false } },
      { name: "recipe", path: `recipes/${theirs.id}/fork`, body: {} },
    ];
    const requests = sent.map(({ name, path, body }, n) => ({
      name,
      path,
      env: path === "recipes/import" ? { ...env, OPENAI_API_KEY: "test-key" } : env,
      body: { clientMutationId: `stopped-${n}`, ...body },
    }));
    const first: Array<{ status: number; id: string }> = [];
    for (const request of requests) {
      const answer = await send(token, request);
      expect(answer.error).toBeUndefined();
      first.push({ status: answer.status, id: answer.data[request.name].id });
    }
    const [created, imported, copied, step, ingredient, , renamed, deleted] = first.map(({ id }) => id);
    await db.recipe.updateMany({ where: { id: { in: [created!, imported!, first.at(-1)!.id] } }, data: { deletedAt: new Date() } });
    await db.recipe.update({ where: { id: theirs.id }, data: { visibility: "private" } });
    await db.recipeStep.update({ where: { id: step }, data: { description: "Bake it longer." } });
    await db.ingredient.update({ where: { id: ingredient }, data: { quantity: 9 } });
    await db.cookbook.update({ where: { id: renamed }, data: { title: "Sunday suppers" } });
    await db.cookbook.delete({ where: { id: deleted } });
    await db.nativeSyncTombstone.create({ data: { accountId: cook.id, resourceType: "cookbook", resourceId: deleted!, deletedAt: new Date() } });
    await db.apiIdempotencyKey.updateMany({ data: { responseStatus: null, responseBody: null, updatedAt: START } });
    const counts = async () => [
      await db.recipe.count(), await db.recipeStep.count(), await db.ingredient.count(), await db.recipeSpoon.count(), await db.cookbook.count(), await db.recipeCover.count(),
    ];
    const before = await counts();
    vi.setSystemTime(new Date(Date.now() + 45 * DAY_MS));

    for (const [n, request] of requests.entries()) {
      const again = await send(token, request);
      expect(again, request.path).toMatchObject({ status: first[n]!.status, data: { mutation: { replayed: true } } });
      const id = again.data[request.name]?.id ?? again.data[`${request.name}Id`];
      expect(id, request.path).toBe(first[n]!.id);
      // A third send answers the same from what the second one saved.
      expect((await send(token, request)).data, request.path).toEqual(again.data);
    }
    expect(await counts()).toEqual(before);
    expect((await db.recipe.findUniqueOrThrow({ where: { id: copied } })).deletedAt).toBeNull();
  });

  it("makes a change its stopped first try never made, and passes on a fault while looking", async () => {
    const { cook, token, theirs, own } = await kitchen(db);
    const keyFor = async (key: string, request: Send) => {
      await send(token, request);
      await db.apiIdempotencyKey.updateMany({ where: { key }, data: { responseStatus: null, responseBody: null, updatedAt: START } });
    };
    const cookbook: Send = { path: "cookbooks", body: { clientMutationId: "never-cookbook", title: "Never suppers" } };
    await keyFor("never-cookbook", cookbook);
    const note: Send = { path: `recipes/${theirs.id}/spoons`, body: { clientMutationId: "never-cook", note: "Never" } };
    await keyFor("never-cook", note);
    const recipe: Send = { path: "recipes", body: { clientMutationId: "never-recipe", title: "Never loaf", steps: [] } };
    await keyFor("never-recipe", recipe);
    const step: Send = { path: `recipes/${own.id}/steps`, body: { clientMutationId: "never-step", stepNum: 2, description: "Never." } };
    await keyFor("never-step", step);
    const ingredient: Send = { path: `recipes/${own.id}/steps/${own.stepId}/ingredients`, body: { clientMutationId: "never-ingredient", quantity: 1, unit: "cup", name: "never salt" } };
    await keyFor("never-ingredient", ingredient);
    const drawing: Send = { path: `recipes/${own.id}/covers/generate`, body: { clientMutationId: "never-drawn" } };
    await keyFor("never-drawn", drawing);
    const PHOTOS = photoBucket();
    const upload: Send = { path: `recipes/${own.id}/image`, body: photoForm({ clientMutationId: "never-uploaded", generateEditorial: "false" }), env: { PHOTOS } };
    await keyFor("never-uploaded", upload);
    // Take away what those tries wrote, as if they had stopped before writing. The drawing's and the upload's
    // covers were written, but their requests stopped before they were finished.
    await db.apiMutationTombstone.deleteMany();
    await db.cookbook.deleteMany({ where: { authorId: cook.id } });
    await db.recipeSpoon.deleteMany();
    await db.recipe.deleteMany({ where: { title: "Never loaf" } });
    await db.recipeStep.deleteMany({ where: { recipeId: own.id, stepNum: 2 } });
    const { id: ingredientId } = await keyOf("never-ingredient");
    await db.ingredient.delete({ where: { id: ingredientId } });
    vi.setSystemTime(new Date(Date.now() + 45 * DAY_MS));

    const fault = new Error("lookup failed");
    const findFirst = db.cookbook.findFirst;
    db.cookbook.findFirst = vi.fn().mockRejectedValue(fault) as unknown as typeof findFirst;
    expectConsoleError("[api-v1] internal_error", {
      requestId: `req_late_${sends + 1}`,
      method: "POST",
      path: "/api/v1/cookbooks",
      error: { name: fault.name, message: fault.message, stack: fault.stack },
    });
    const faulted = await send(token, cookbook);
    db.cookbook.findFirst = findFirst;
    expect(faulted.status).toBe(500);

    for (const request of [cookbook, note, recipe, step, ingredient, drawing, upload]) {
      const made = await send(token, request);
      expect(made.error, request.path).toBeUndefined();
      expect(made.data.mutation.replayed, request.path).toBe(false);
    }
    expect(await db.recipeSpoon.count()).toBe(1);
    expect(await db.recipeCover.count({ where: { recipeId: own.id } })).toBe(2);
    // The stopped try's photo goes, and the one the cover shows now stays.
    const [stopped, kept] = PHOTOS.put.mock.calls.map(([key]) => key);
    expect(await PHOTOS.head(stopped!)).toBeNull();
    expect(await PHOTOS.head(kept!)).toEqual({ key: kept });
  });

  it("keeps a finished cover it can't tell is finished, and finishes the same cover when noting it failed", async () => {
    const { token, own } = await kitchen(db);
    const env = { PHOTOS: photoBucket() };
    const photo = (await send(token, { path: `recipes/${own.id}/image`, body: photoForm({ clientMutationId: "kept-photo", generateEditorial: "false", postAsSpoon: "true" }), env })).data;
    const made: Send = { path: `recipes/${own.id}/covers/from-spoon/${photo.spoon.id}`, body: { clientMutationId: "kept-cover", activate: true, generateEditorial: false }, env };
    const cover = (await send(token, made)).data.createdCover;
    await db.apiMutationTombstone.deleteMany();
    await db.apiIdempotencyKey.updateMany({ data: { responseStatus: null, responseBody: null, updatedAt: START } });
    await db.recipeSpoon.update({ where: { id: photo.spoon.id }, data: { deletedAt: new Date() } });
    vi.setSystemTime(new Date(START.getTime() + 45 * DAY_MS));
    expect((await send(token, made)).status).toBe(404);
    expect((await db.recipe.findUniqueOrThrow({ where: { id: own.id } })).activeCoverId).toBe(cover.id);

    const drawing: Send = { path: `recipes/${own.id}/covers/generate`, body: { clientMutationId: "one-drawing" } };
    const create = db.apiMutationTombstone.create;
    db.apiMutationTombstone.create = vi.fn().mockRejectedValue(new Error(NETWORK_LOST_MESSAGE)) as unknown as typeof create;
    const lost = await send(token, drawing);
    db.apiMutationTombstone.create = create;
    expect(lost.status).toBe(503);
    const waiting = await db.recipeCover.findMany({ where: { recipeId: own.id, sourceType: "ai-placeholder" } });
    expect(waiting.map(({ generationStatus }) => generationStatus)).toEqual(["processing"]);
    const drawn = await send(token, drawing);
    expect(drawn.status).toBe(201);
    expect(drawn.data.createdCover.id).toBe(waiting[0]!.id);
    expect(await db.recipeCover.count({ where: { recipeId: own.id, sourceType: "ai-placeholder" } })).toBe(1);
  });

  it("sweeps away keys past their time, a chunk at a time, and leaves the rest", async () => {
    const { cook } = await kitchen(db);
    d1 = sqliteD1();
    const claim = async (token: string, ttlMs?: number) => {
      const key = await d1WriteOnceKey({ userId: cook.id, operation: `sweep.${token}`, token, request: {}, ttlMs });
      await d1!.binding.batch(d1WriteOnceClaim(key, START).statements.map(([sql, ...values]) => d1!.binding.prepare(sql).bind(...values)));
    };
    for (const token of ["a", "b", "c"]) await claim(token);
    await claim("long", LATE_RESEND_TTL_MS);
    const later = new Date(START.getTime() + 2 * DAY_MS);
    expect(await deleteExpiredIdempotencyKeys(d1.binding, START)).toBe(0);
    expect(await deleteExpiredIdempotencyKeys(d1.binding, later, { chunk: 1, maxChunks: 2 })).toBe(2);
    expect(await deleteExpiredIdempotencyKeys(d1.binding, later)).toBe(1);
    expect((await db.apiIdempotencyKey.findMany({ where: { userId: cook.id } })).map(({ operation }) => operation)).toEqual(["sweep.long"]);
    const silent = { prepare: () => ({ bind: () => ({ run: async () => ({ meta: {} }) }) }) };
    expect(await deleteExpiredIdempotencyKeys(silent)).toBe(0);
  });
});
