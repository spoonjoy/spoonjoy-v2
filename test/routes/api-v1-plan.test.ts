// The meal plan's API: an app keeps its own copy of the plan, changes it offline and sends the changes later.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { planForFeedToken, prismaFeedLinkStore } from "~/domains/planning";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser, getOrCreateIngredientRef, getOrCreateUnit, shareHousehold } from "../utils";

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

let db: Awaited<ReturnType<typeof getLocalDb>>;

async function cookWithToken(scopes: string[] = ["kitchen:read", "kitchen:write"]) {
  const cook = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, cook.id, "Plan app", { scopes });
  const call = async (method: string, path: string, body?: Json, headers: Record<string, string> = {}) => {
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) as unknown as Request;
    const args = { request, params: { "*": path.split("?")[0] }, context: { cloudflare: { env: null } } } as never;
    const response = await (method === "GET" ? loader : action)(args);
    const answer = (await response.json()) as Json;
    return { status: response.status, data: answer.data as Json, error: answer.error as Json };
  };
  return { cook, call };
}

type Caller = Awaited<ReturnType<typeof cookWithToken>>["call"];

let sent = 0;
async function planNote(call: Caller, title: string, more: Json = {}) {
  sent += 1;
  const { data } = await call("POST", "plan/entries", { clientMutationId: `add-${sent}`, kind: "note", date: "2026-12-28", mealType: "dinner", title, ...more });
  return data.entry as Json;
}

async function titles(call: Caller, date = "2026-12-28") {
  const { data } = await call("GET", `plan?from=${date}&to=${date}`);
  return data.entries.map((entry: Json) => entry.title);
}

async function sync(call: Caller, cursor?: string, more = "") {
  const { data } = await call("GET", `plan/sync?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${more}`);
  return data;
}

// Changes are ordered by the millisecond, so a test that syncs from a cursor lets one pass first.
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("API v1 meal plan", () => {
  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  it("answers the planned meals of the days asked for, with each recipe's title, cover and who added it", async () => {
    const { cook, call } = await cookWithToken();
    const recipe = await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Shakshuka" } });
    const cover = await db.recipeCover.create({ data: { recipeId: recipe.id, imageUrl: "/photos/recipes/shakshuka.jpg", sourceType: "chef-upload", status: "ready" } });
    await db.recipe.update({ where: { id: recipe.id }, data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" } });

    const added = await call("POST", "plan/entries", { clientMutationId: "a", kind: "recipe", date: "2026-12-28", mealType: "dinner", recipeId: recipe.id, scaleFactor: 2 });
    expect(added.status).toBe(201);
    expect(added.data).toMatchObject({ created: true, removed: false, id: added.data.entry.id, mutation: { clientMutationId: "a", replayed: false } });
    await planNote(call, "Eat out", { date: "2026-12-29", note: "With Sam" });
    await planNote(call, "Not asked for", { date: "2027-01-02" });

    const { status, data } = await call("GET", "plan?from=2026-12-28&to=2027-01-01");
    expect(status).toBe(200);
    expect(data).toMatchObject({ plan: { kind: "cook" }, timeZone: "UTC", firstDayOfWeek: 1, syncCursor: expect.stringMatching(/^v1\./) });
    expect(data.entries).toEqual([
      {
        id: added.data.id,
        version: expect.stringMatching(/^[0-9a-f]{16}$/),
        date: "2026-12-28",
        mealType: "dinner",
        position: 0,
        kind: "recipe",
        recipe: { id: recipe.id, title: "Shakshuka", coverImageUrl: expect.stringContaining("/photos/recipes/shakshuka.jpg"), state: "available" },
        title: "",
        note: "",
        scaleFactor: 2,
        onShoppingList: false,
        addedBy: { id: cook.id, username: cook.username },
        updatedAt: expect.any(String),
      },
      expect.objectContaining({ date: "2026-12-29", kind: "note", title: "Eat out", note: "With Sam", recipe: null }),
    ]);
    expect(added.data.entry).toEqual(data.entries[0]);
  });

  it("refuses days it can't read and a span that is too long", async () => {
    const { call } = await cookWithToken();
    for (const query of ["", "?from=2026-12-28", "?from=2026-02-30&to=2026-03-01", "?from=2026-12-28&to=2026-12-27", "?from=2026-01-01&to=2026-04-03"]) {
      expect((await call("GET", `plan${query}`)).error, query).toMatchObject({ code: "validation_error" });
    }
    expect((await call("GET", "plan?from=2026-01-01&to=2026-04-02")).status).toBe(200);
  });

  it("needs kitchen:read to look and kitchen:write to change", async () => {
    const reader = await cookWithToken(["kitchen:read"]);
    expect((await reader.call("GET", "plan?from=2026-12-28&to=2026-12-28")).status).toBe(200);
    expect((await reader.call("POST", "plan/entries", { clientMutationId: "a", kind: "note", date: "2026-12-28", mealType: "dinner", title: "x" })).error).toMatchObject({ code: "insufficient_scope" });
    const other = await cookWithToken(["recipes:read"]);
    expect((await other.call("GET", "plan/sync")).error).toMatchObject({ code: "insufficient_scope" });
  });

  it("opens the plan named by its id for its own cook, and no one else's", async () => {
    const { call } = await cookWithToken();
    const stranger = await cookWithToken();
    const entry = await planNote(call, "Tacos");
    const { data } = await call("GET", "plan?from=2026-12-28&to=2026-12-28");
    const named = `plan=${data.plan.id}`;
    expect((await call("GET", `plan?from=2026-12-28&to=2026-12-28&${named}`)).data.entries).toHaveLength(1);
    expect((await call("PATCH", `plan/entries/${entry.id}?${named}`, { clientMutationId: "named", mealType: "lunch" })).status).toBe(200);

    const attempts = [
      () => stranger.call("GET", `plan?from=2026-12-28&to=2026-12-28&${named}`),
      () => stranger.call("GET", `plan/sync?${named}`),
      () => stranger.call("POST", `plan/entries?${named}`, { clientMutationId: "s1", kind: "note", date: "2026-12-28", mealType: "dinner", title: "x" }),
      () => stranger.call("PATCH", `plan/entries/${entry.id}?${named}`, { clientMutationId: "s2", mealType: "snack" }),
      () => stranger.call("DELETE", `plan/entries/${entry.id}?${named}`, { clientMutationId: "s3" }),
      () => stranger.call("PATCH", `plan/entries/${entry.id}`, { clientMutationId: "s4", mealType: "snack" }),
      () => stranger.call("DELETE", `plan/entries/${entry.id}`, { clientMutationId: "s5" }),
    ];
    for (const attempt of attempts) {
      const { status, error } = await attempt();
      expect(status).toBe(404);
      expect(error).toMatchObject({ code: "not_found" });
    }
    expect(await titles(call)).toEqual(["Tacos"]);
  });

  it("adds a meal at a place in its meal, or last, and moves the others down", async () => {
    const { call } = await cookWithToken();
    await planNote(call, "First");
    await planNote(call, "Second");
    expect(await planNote(call, "Between", { position: 1 })).toMatchObject({ position: 1 });
    expect(await planNote(call, "Far past the end", { position: 40 })).toMatchObject({ position: 3 });
    expect(await titles(call)).toEqual(["First", "Between", "Second", "Far past the end"]);
  });

  it("repeats a recorded add after its entry was removed, and sync says the entry is gone", async () => {
    const { call } = await cookWithToken();
    const add = { clientMutationId: "once", kind: "note", date: "2026-12-28", mealType: "dinner", title: "Eat out" };
    const first = await call("POST", "plan/entries", add);
    await call("DELETE", `plan/entries/${first.data.id}`, { clientMutationId: "gone" });
    const again = await call("POST", "plan/entries", add);
    expect(again).toMatchObject({ status: 201, data: { created: true, removed: false, entry: first.data.entry, mutation: { replayed: true } } });
    expect(await titles(call)).toEqual([]);
    expect((await sync(call)).changes).toEqual([expect.objectContaining({ action: "delete", id: first.data.id, entry: null })]);
  });

  it("finds the entry an add already made after its recorded answer is gone, and never brings back a removed one", async () => {
    const { call } = await cookWithToken();
    const body = { clientMutationId: "once", kind: "note", date: "2026-12-28", mealType: "dinner", title: "Tacos" };
    const first = await call("POST", "plan/entries", body);
    expect((await call("POST", "plan/entries", body)).data).toMatchObject({ entry: first.data.entry, mutation: { replayed: true } });

    await db.apiIdempotencyKey.deleteMany({});
    const later = await call("POST", "plan/entries", body);
    expect(later).toMatchObject({ status: 200, data: { created: false, removed: false, id: first.data.id, entry: first.data.entry } });

    await call("DELETE", `plan/entries/${first.data.id}`, { clientMutationId: "gone" });
    await db.apiIdempotencyKey.deleteMany({});
    const afterRemoval = await call("POST", "plan/entries", body);
    expect(afterRemoval).toMatchObject({ status: 200, data: { created: false, removed: true, id: first.data.id, entry: null } });
    expect(await titles(call)).toEqual([]);
  });

  it("says a recipe is gone with its own code, so the app doesn't try again", async () => {
    const { cook, call } = await cookWithToken();
    const friend = await db.user.create({ data: createTestUser() });
    const deleted = await db.recipe.create({ data: { ...createTestRecipe(cook.id), deletedAt: new Date() } });
    const hidden = await db.recipe.create({ data: { ...createTestRecipe(friend.id), visibility: "private" } });
    for (const recipeId of [deleted.id, hidden.id, "never-was"]) {
      const answer = await call("POST", "plan/entries", { clientMutationId: `gone-${recipeId}`, kind: "recipe", date: "2026-12-28", mealType: "dinner", recipeId });
      expect(answer).toMatchObject({ status: 409, error: { code: "recipe_unavailable", details: { recipeId } } });
    }
    expect(await db.planEntry.count()).toBe(0);
  });

  it("refuses an add or a move it can't read, and text it won't carry", async () => {
    const { call } = await cookWithToken();
    const entry = await planNote(call, "Tacos");
    const good = { kind: "note", date: "2026-12-28", mealType: "dinner", title: "x" };
    const bad: Json[] = [{ mealType: "brunch" }, { date: "tomorrow" }, { position: -1 }, { position: 1.5 }, { title: 7 }, { note: ["x"] }, { note: "free porn here" }, { surprise: true }];
    for (const [at, change] of bad.entries()) {
      expect((await call("POST", "plan/entries", { clientMutationId: `bad-${at}`, ...good, ...change })).error, JSON.stringify(change)).toMatchObject({ code: "validation_error" });
    }
    const moves: Json[] = [{}, { date: "soon" }, { mealType: "brunch" }, { position: "first" }, { mealType: "lunch", baseVersion: 4 }, { mealType: "lunch", baseVersion: " " }, { title: "New" }];
    for (const [at, move] of moves.entries()) {
      expect((await call("PATCH", `plan/entries/${entry.id}`, { clientMutationId: `move-${at}`, ...move })).error, JSON.stringify(move)).toMatchObject({ code: "validation_error" });
    }
    expect((await call("PATCH", `plan/entries/${entry.id}`, { mealType: "lunch" })).error).toMatchObject({ code: "validation_error" });
    expect((await call("DELETE", `plan/entries/${entry.id}`, { clientMutationId: "d", baseVersion: 4 })).error).toMatchObject({ code: "validation_error" });
    expect((await call("DELETE", `plan/entries/${entry.id}`)).error).toMatchObject({ code: "validation_error" });
    expect(await titles(call)).toEqual(["Tacos"]);
  });

  it("moves a meal to a day, a meal type and a place, and keeps what the move leaves out", async () => {
    const { call } = await cookWithToken();
    const soup = await planNote(call, "Soup");
    const salad = await planNote(call, "Salad");
    await planNote(call, "Lunch already there", { date: "2026-12-30", mealType: "lunch" });

    const reordered = await call("PATCH", `plan/entries/${salad.id}`, { clientMutationId: "m1", position: 0 });
    expect(reordered.data.entry).toMatchObject({ date: "2026-12-28", mealType: "dinner", position: 0, version: salad.version });
    expect(await titles(call)).toEqual(["Salad", "Soup"]);

    const moved = await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "m2", date: "2026-12-30", mealType: "lunch" });
    expect(moved).toMatchObject({ status: 200, data: { entry: { date: "2026-12-30", mealType: "lunch", position: 1 }, mutation: { replayed: false } } });
    expect(moved.data.entry.version).not.toBe(soup.version);
    const first = await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "m3", position: 0 });
    expect(first.data.entry.position).toBe(0);
    expect((await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "m4", position: 0 })).data.entry).toEqual(first.data.entry);
    expect((await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "m5", mealType: "lunch" })).data.entry).toEqual(first.data.entry);
    expect(await titles(call, "2026-12-30")).toEqual(["Soup", "Lunch already there"]);
  });

  it("leaves an entry as someone else changed it, and says what it is now", async () => {
    const { call } = await cookWithToken();
    const seen = await planNote(call, "Soup");
    const now = (await call("PATCH", `plan/entries/${seen.id}`, { clientMutationId: "phone", date: "2026-12-29", baseVersion: seen.version })).data.entry;

    const late = await call("PATCH", `plan/entries/${seen.id}`, { clientMutationId: "tablet", date: "2026-12-31", baseVersion: seen.version });
    expect(late).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entryId: seen.id, entry: now } } });
    const lateRemoval = await call("DELETE", `plan/entries/${seen.id}`, { clientMutationId: "tablet-2", baseVersion: seen.version });
    expect(lateRemoval).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entry: now } } });
    expect(await titles(call, "2026-12-29")).toEqual(["Soup"]);

    // The same move from another device is already made, and without baseVersion the change is applied anyway.
    expect((await call("PATCH", `plan/entries/${seen.id}`, { clientMutationId: "same", date: "2026-12-29", baseVersion: seen.version })).status).toBe(200);
    expect((await call("PATCH", `plan/entries/${seen.id}`, { clientMutationId: "anyway", date: "2026-12-31" })).data.entry.date).toBe("2026-12-31");
  });

  it("doesn't let a neighbour's move make a queued change fail", async () => {
    const { call } = await cookWithToken();
    const soup = await planNote(call, "Soup");
    const salad = await planNote(call, "Salad");
    await call("PATCH", `plan/entries/${salad.id}`, { clientMutationId: "up", position: 0 });
    const queued = await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "queued", mealType: "lunch", baseVersion: soup.version });
    expect(queued).toMatchObject({ status: 200, data: { entry: { mealType: "lunch" } } });
  });

  it("removes a meal once, and counts one that is already gone as done", async () => {
    const { call } = await cookWithToken();
    const soup = await planNote(call, "Soup");
    const moved = (await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "m", mealType: "lunch" })).data.entry;
    const removed = await call("DELETE", `plan/entries/${soup.id}?clientMutationId=d1&baseVersion=${moved.version}`);
    expect(removed).toMatchObject({ status: 200, data: { removed: true, id: soup.id, mutation: { clientMutationId: "d1" } } });
    const again = await call("DELETE", `plan/entries/${soup.id}`, { baseVersion: soup.version }, { "X-Client-Mutation-Id": "d2" });
    expect(again).toMatchObject({ status: 200, data: { removed: true } });
    const move = await call("PATCH", `plan/entries/${soup.id}`, { clientMutationId: "late", mealType: "dinner" });
    expect(move).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entryId: soup.id, entry: null } } });
  });

  it("finishes a move whose first try stopped halfway, though the app sent a version", async () => {
    const { call } = await cookWithToken();
    await planNote(call, "First", { mealType: "lunch" });
    const soup = await planNote(call, "Soup");
    vi.spyOn(db.planEntry, "updateMany").mockRejectedValueOnce(new D1WriteUnavailableError("plan_entry.move", new Error("busy")));
    const body = { clientMutationId: "m", mealType: "lunch", position: 0, baseVersion: soup.version };
    expect((await call("PATCH", `plan/entries/${soup.id}`, body)).error).toMatchObject({ code: "temporarily_unavailable" });
    expect(await call("PATCH", `plan/entries/${soup.id}`, body)).toMatchObject({ status: 200, data: { entry: { mealType: "lunch", position: 0 } } });
    expect(await titles(call)).toEqual(["Soup", "First"]);
  });

  it("syncs from the first read: adds, moves with the neighbours they renumber, and removals", async () => {
    const { call } = await cookWithToken();
    const { data: empty } = await call("GET", "plan?from=2026-12-28&to=2026-12-28");
    expect(await sync(call, empty.syncCursor)).toMatchObject({ changes: [], nextCursor: empty.syncCursor, hasMore: false });
    const soup = await planNote(call, "Soup");
    expect((await sync(call, empty.syncCursor)).changes).toEqual([{ action: "upsert", id: soup.id, changedAt: soup.updatedAt, entry: soup }]);

    const { data: read } = await call("GET", "plan?from=2026-12-28&to=2026-12-28");
    expect((await sync(call, read.syncCursor)).changes).toEqual([]);
    await tick();
    const salad = await planNote(call, "Salad", { position: 0 });
    const page = await sync(call, read.syncCursor);
    expect(page.changes.map((change: Json) => change.id).sort()).toEqual([soup.id, salad.id].sort());
    expect(page.changes.find((change: Json) => change.id === soup.id).entry).toMatchObject({ position: 1, version: soup.version });

    await tick();
    await call("DELETE", `plan/entries/${soup.id}`, { clientMutationId: "d" });
    expect((await sync(call, page.nextCursor)).changes).toEqual([{ action: "delete", id: soup.id, changedAt: expect.any(String), entry: null }]);
  });

  it("gives a long sync in pages that miss and repeat nothing, even for changes made at the same moment", async () => {
    const { call } = await cookWithToken();
    const added = [];
    for (const title of ["A", "B", "C", "D", "E"]) added.push((await planNote(call, title)).id);
    await db.planEntry.updateMany({ data: { updatedAt: new Date("2026-12-25T12:00:00.000Z") } });

    const seen: string[] = [];
    let cursor = "";
    let pages = 0;
    for (let hasMore = true; hasMore; pages += 1) {
      const { data } = await call("GET", `plan/sync?limit=2${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...data.changes.map((change: Json) => change.id));
      ({ nextCursor: cursor, hasMore } = data);
    }
    expect(pages).toBe(3);
    expect(seen).toEqual(added.toSorted());
    expect(await sync(call, "2026-12-25T12:00:00.000Z")).toMatchObject({ changes: [], nextCursor: "2026-12-25T12:00:00.000Z" });
    expect((await call("GET", "plan/sync?cursor=last-year")).error).toMatchObject({ code: "invalid_cursor" });
    expect((await call("GET", "plan/sync?limit=0")).error).toMatchObject({ code: "validation_error" });
  });

  it("syncs a planned recipe's rename, then its cook hiding or deleting it", async () => {
    const { cook, call } = await cookWithToken();
    const friend = await db.user.create({ data: createTestUser() });
    const recipe = await db.recipe.create({ data: { ...createTestRecipe(friend.id), title: "Lemon Rice" } });
    await call("POST", "plan/entries", { clientMutationId: "a", kind: "recipe", date: "2026-12-28", mealType: "dinner", recipeId: recipe.id });
    let { syncCursor: cursor } = (await call("GET", "plan?from=2026-12-28&to=2026-12-28")).data;
    const next = async (change: Json) => {
      await tick();
      await db.recipe.update({ where: { id: recipe.id }, data: change });
      const { changes, nextCursor } = await sync(call, cursor);
      cursor = nextCursor;
      expect(changes).toHaveLength(1);
      return changes[0].entry.recipe;
    };
    expect(await next({ title: "Lemon Herb Rice" })).toMatchObject({ title: "Lemon Herb Rice", state: "available" });
    expect(await next({ visibility: "private" })).toEqual({ id: recipe.id, title: "Lemon Rice", coverImageUrl: null, state: "unavailable" });
    await shareHousehold(db, cook.id, friend.id);
    expect(await next({ visibility: "household" })).toMatchObject({ title: "Lemon Herb Rice", state: "available" });
    expect(await next({ deletedAt: new Date() })).toMatchObject({ title: "Lemon Rice", state: "deleted" });

    // A removed entry has nothing left to show, so its recipe's later changes don't come back.
    const { id } = (await call("GET", "plan?from=2026-12-28&to=2026-12-28")).data.entries[0];
    await tick();
    await call("DELETE", `plan/entries/${id}`, { clientMutationId: "d" });
    const gone = await sync(call, cursor);
    await tick();
    await db.recipe.update({ where: { id: recipe.id }, data: { title: "Later" } });
    expect((await sync(call, gone.nextCursor)).changes).toEqual([]);

    // Once the recipe's row itself is gone the entry still says what was planned.
    const { data } = await call("POST", "plan/entries", { clientMutationId: "own", kind: "recipe", date: "2026-12-29", mealType: "dinner", recipeId: (await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Short-lived" } })).id });
    await db.recipe.delete({ where: { id: data.entry.recipe.id } });
    expect((await call("GET", "plan?from=2026-12-29&to=2026-12-29")).data.entries[0].recipe).toEqual({ id: null, title: "Short-lived", coverImageUrl: null, state: "deleted" });
  });

  it("puts planned days on the shopping list once, and says which recipes are gone", async () => {
    const { cook, call } = await cookWithToken(["kitchen:read", "kitchen:write", "shopping_list:write"]);
    const rice = await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Rice" } });
    await db.recipeStep.create({
      data: {
        recipeId: rice.id,
        stepNum: 1,
        description: "Boil",
        ingredients: { create: { quantity: 2, unitId: (await getOrCreateUnit(db, "cup")).id, ingredientRefId: (await getOrCreateIngredientRef(db, "rice")).id } },
      },
    });
    const gone = await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Gone" } });
    const plan = (date: string, recipeId: string, scaleFactor = 1) =>
      call("POST", "plan/entries", { clientMutationId: `${date}-${recipeId}`, kind: "recipe", date, mealType: "dinner", recipeId, scaleFactor });
    await plan("2026-12-28", rice.id, 2);
    await plan("2026-12-29", gone.id);
    await plan("2027-01-04", rice.id);
    await db.recipe.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const { syncCursor } = (await call("GET", "plan?from=2026-12-28&to=2026-12-28")).data;
    await tick();

    const week = { from: "2026-12-28", to: "2027-01-03" };
    const shopped = await call("POST", "plan/shopping-list", { clientMutationId: "shop", ...week });
    expect(shopped.status).toBe(200);
    expect(shopped.data).toEqual({ plan: { id: expect.any(String), kind: "cook" }, added: 1, missing: 1, mutation: { clientMutationId: "shop", replayed: false } });
    expect((await call("POST", "plan/shopping-list", { clientMutationId: "shop", ...week })).data).toMatchObject({ added: 1, mutation: { replayed: true } });
    expect((await call("POST", "plan/shopping-list", { clientMutationId: "another-device", ...week })).data).toMatchObject({ added: 0, missing: 1 });

    const items = await db.shoppingListItem.findMany({ where: { shoppingList: { authorId: cook.id }, deletedAt: null } });
    expect(items.map((item) => item.quantity)).toEqual([4]);
    const { changes } = await sync(call, syncCursor);
    expect(changes.map((change: Json) => [change.entry.date, change.entry.onShoppingList])).toContainEqual(["2026-12-28", true]);
  });

  it("refuses to shop for days it can't read, more than a week, someone else's plan, or without both scopes", async () => {
    const { call } = await cookWithToken(["kitchen:read", "shopping_list:write"]);
    const shop = async (from: unknown, to: unknown, plan = "") =>
      (await call("POST", `plan/shopping-list${plan}`, { clientMutationId: `${from}-${to}${plan}`, from, to })).error;
    expect(await shop("2026-12-28", "2027-01-04")).toMatchObject({ code: "validation_error", message: "from and to can span at most 7 days" });
    expect(await shop("Monday", "2026-12-29")).toMatchObject({ code: "validation_error" });
    expect(await shop(20261228, "2026-12-29")).toMatchObject({ code: "validation_error" });
    expect(await shop("2026-12-29", "2026-12-28")).toMatchObject({ code: "validation_error" });
    expect(await shop("2026-12-28", "2026-12-28", "?plan=not-mine")).toMatchObject({ code: "not_found" });
    for (const scopes of [["kitchen:read"], ["shopping_list:write"]]) {
      const under = await cookWithToken(scopes);
      const refused = await under.call("POST", "plan/shopping-list", { clientMutationId: "a", from: "2026-12-28", to: "2026-12-28" });
      expect(refused.error).toMatchObject({ code: "insufficient_scope" });
    }
  });

  it("makes a calendar link that works, shows it once, replaces it and turns it off", async () => {
    const { cook, call } = await cookWithToken();
    const links = prismaFeedLinkStore(db);
    const opens = async (url: string) => (await planForFeedToken(links, url.split("/").at(-1)!.replace(".ics", "")))?.ownerId ?? null;
    expect((await call("GET", "plan/calendar-feed")).data).toEqual({ plan: { id: expect.any(String), kind: "cook" }, link: null });

    const first = await call("POST", "plan/calendar-feed");
    expect(first.status).toBe(201);
    expect(first.data).toMatchObject({ replaced: false, link: { url: expect.stringMatching(/^http.*\/calendar\/[\w-]{43}\.ics$/) } });
    expect(first.data.link.webcalUrl).toBe(first.data.link.url.replace(/^https?:/, "webcal:"));
    expect(await opens(first.data.link.url)).toBe(cook.id);
    expect((await call("GET", "plan/calendar-feed")).data.link).toEqual({ createdAt: first.data.link.createdAt });

    const second = await call("POST", "plan/calendar-feed");
    expect(second.data.replaced).toBe(true);
    expect([await opens(first.data.link.url), await opens(second.data.link.url)]).toEqual([null, cook.id]);

    for (const again of [1, 2]) {
      expect((await call("DELETE", "plan/calendar-feed")).data, `turned off, time ${again}`).toMatchObject({ link: null });
    }
    expect(await opens(second.data.link.url)).toBeNull();
    // The link is a secret, so no recorded answer may hold it.
    expect(await db.apiIdempotencyKey.count({ where: { userId: cook.id } })).toBe(0);
  });

  it("keeps the calendar link to its own cook's plan and scopes", async () => {
    const { call } = await cookWithToken();
    for (const method of ["GET", "POST", "DELETE"]) {
      expect((await call(method, "plan/calendar-feed?plan=not-mine")).error).toMatchObject({ code: "not_found" });
    }
    const reader = await cookWithToken(["kitchen:read"]);
    expect((await reader.call("GET", "plan/calendar-feed")).status).toBe(200);
    expect((await reader.call("POST", "plan/calendar-feed")).error).toMatchObject({ code: "insufficient_scope" });
    expect((await reader.call("DELETE", "plan/calendar-feed")).error).toMatchObject({ code: "insufficient_scope" });
  });
});
