// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyApiOperation, type SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import type { ApiPrincipal } from "~/lib/api-auth.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { getOrCreateIngredientRef, getOrCreateUnit } from "../utils";

// What an agent reads to answer "is this any good?": a recipe's cooks, notes and forks, counted only from what the
// reader can see, and who can read a note logged on it.

let db: PrismaClient;

const SCOPES = ["recipes:read", "kitchen:read", "kitchen:write"];

async function makeChef(name: string) {
  const user = await db.user.create({ data: { email: `${name}@example.com`, username: name } });
  const principal: ApiPrincipal = { id: user.id, email: user.email, username: user.username, source: "bearer", scopes: SCOPES };
  return { user, context: { db, principal, env: null } satisfies SpoonjoyApiContext };
}

const daysAgo = (days: number) => new Date(Date.UTC(2026, 11, 20) - days * 86_400_000);

interface RecipeRecord {
  sourceRecipeId: string | null;
  cooks: { count: number; lastCookedAt: string | null; notes: Array<{ chef: string; note: string | null; nextTime: string | null; cookedAt: string }> };
  forks: { count: number; forkedFrom: { id: string; title: string; chef: string } | null };
  notesReadableBy: string;
}

async function record(id: string, context: SpoonjoyApiContext): Promise<RecipeRecord> {
  const got = await callSpoonjoyApiOperation("get_recipe", { id }, context) as { recipe: RecipeRecord };
  return got.recipe;
}

describe("a recipe's cooks, notes and forks over MCP", () => {
  let cook: Awaited<ReturnType<typeof makeChef>>;
  let friend: Awaited<ReturnType<typeof makeChef>>;
  let blocked: Awaited<ReturnType<typeof makeChef>>;
  let reader: Awaited<ReturnType<typeof makeChef>>;
  let anon: SpoonjoyApiContext;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    cook = await makeChef("record_cook");
    friend = await makeChef("record_friend");
    blocked = await makeChef("record_blocked");
    reader = await makeChef("record_reader");
    anon = { db, principal: null, env: null };
    await db.chefBlock.create({ data: { blockerId: reader.user.id, blockedId: blocked.user.id } });
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("says nobody has cooked a recipe nobody has cooked, to a reader with no account", async () => {
    const recipe = await db.recipe.create({ data: { title: "Untouched Barley", chefId: cook.user.id } });
    expect(await record(recipe.id, anon)).toMatchObject({
      sourceRecipeId: null,
      cooks: { count: 0, lastCookedAt: null, notes: [] },
      forks: { count: 0, forkedFrom: null },
      notesReadableBy: "anyone",
    });
  });

  it("leaves out deleted cooks and what the reader blocked or reported before counting, dating and keeping five notes", async () => {
    const recipe = await db.recipe.create({ data: { title: "Busy Dal", chefId: cook.user.id } });
    const spoon = (chefId: string, days: number, note: string | null, extra: { deletedAt?: Date } = {}) =>
      db.recipeSpoon.create({ data: { recipeId: recipe.id, chefId, cookedAt: daysAgo(days), note, nextTime: note ? `${note}, again` : null, ...extra } });
    await spoon(friend.user.id, 0, "deleted", { deletedAt: daysAgo(0) });
    await spoon(blocked.user.id, 0.5, "blocked");
    await spoon(friend.user.id, 1, "first");
    const reported = await spoon(friend.user.id, 2, "reported");
    for (const [days, note] of [[3, "third"], [4, "fourth"], [5, "fifth"], [6, "sixth"]] as const) await spoon(friend.user.id, days, note);
    await db.recipeSpoon.create({ data: { recipeId: recipe.id, chefId: friend.user.id, cookedAt: daysAgo(3.5), nextTime: "only next time" } });
    await spoon(friend.user.id, 7, null);
    await spoon(friend.user.id, 8, "eighth");
    await db.contentReport.create({ data: { reporterId: reader.user.id, targetType: "spoon", targetId: reported.id, targetChefId: friend.user.id, reason: "spam" } });

    const seen = await record(recipe.id, reader.context);
    expect(seen.cooks.count).toBe(8);
    expect(seen.cooks.lastCookedAt).toBe(daysAgo(1).toISOString());
    expect(seen.cooks.notes.map((note) => note.note ?? note.nextTime)).toEqual(["first", "third", "only next time", "fourth", "fifth"]);
    expect(seen.cooks.notes[0]).toEqual({ chef: "record_friend", note: "first", nextTime: "first, again", cookedAt: daysAgo(1).toISOString() });

    const open = await record(recipe.id, anon);
    expect(open.cooks.count).toBe(10);
    expect(open.cooks.lastCookedAt).toBe(daysAgo(0.5).toISOString());
    expect(open.cooks.notes.map((note) => note.note ?? note.nextTime)).toEqual(["blocked", "first", "reported", "third", "only next time"]);
  });

  it("counts only the forks the reader can read, and names the original only while the reader can read it", async () => {
    const original = await db.recipe.create({ data: { title: "Mother Stew", chefId: cook.user.id } });
    const fork = (chefId: string, title: string, extra: { visibility?: string; deletedAt?: Date } = {}) =>
      db.recipe.create({ data: { title, chefId, sourceRecipeId: original.id, ...extra } });
    const open = await fork(friend.user.id, "Open Stew");
    await fork(friend.user.id, "Kept Stew", { visibility: "private" });
    await fork(blocked.user.id, "Blocked Stew");
    await fork(friend.user.id, "Gone Stew", { deletedAt: daysAgo(1) });

    expect((await record(original.id, reader.context)).forks.count).toBe(1);
    // The friend reads their own private fork, and hasn't blocked anyone.
    expect((await record(original.id, friend.context)).forks.count).toBe(3);
    expect((await record(original.id, anon)).forks.count).toBe(2);

    const forkedFrom = { id: original.id, title: "Mother Stew", chef: "record_cook" };
    expect(await record(open.id, anon)).toMatchObject({ sourceRecipeId: original.id, forks: { count: 0, forkedFrom } });

    await db.recipe.update({ where: { id: original.id }, data: { visibility: "private" } });
    expect(await record(open.id, anon)).toMatchObject({ sourceRecipeId: null, forks: { forkedFrom: null } });
    expect(await record(open.id, reader.context)).toMatchObject({ sourceRecipeId: null, forks: { forkedFrom: null } });
    expect(await record(open.id, cook.context)).toMatchObject({ sourceRecipeId: original.id, forks: { forkedFrom } });
  });

  it("names no original the reader blocked", async () => {
    const original = await db.recipe.create({ data: { title: "Blocked Mother", chefId: blocked.user.id } });
    const open = await db.recipe.create({ data: { title: "Friendly Fork", chefId: friend.user.id, sourceRecipeId: original.id } });
    expect(await record(open.id, reader.context)).toMatchObject({ sourceRecipeId: null, forks: { forkedFrom: null } });
    expect(await record(open.id, anon)).toMatchObject({ sourceRecipeId: original.id });
  });

  it("says who can read a note, in get_recipe before a cook is logged and in create_spoon's answer after", async () => {
    for (const [visibility, readableBy] of [["public", "anyone"], ["household", "the chef's household"], ["private", "only the chef"]] as const) {
      const recipe = await db.recipe.create({ data: { title: `${visibility} soup`, chefId: cook.user.id, visibility } });
      expect((await record(recipe.id, cook.context)).notesReadableBy).toBe(readableBy);
      const logged = await callSpoonjoyApiOperation("create_spoon", { recipeId: recipe.id, note: "too salty", nextTime: "less salt" }, cook.context) as {
        spoon: { note: string; nextTime: string };
        readableBy: string;
      };
      expect(logged).toMatchObject({ spoon: { note: "too salty", nextTime: "less salt" }, readableBy });
    }
  });

  it("gives each search result its cook and fork counts, from what the reader can see", async () => {
    const dal = await db.recipe.create({ data: { title: "Counted Lentil Dal", chefId: cook.user.id } });
    const soup = await db.recipe.create({ data: { title: "Counted Lentil Soup", chefId: cook.user.id } });
    await db.recipeSpoon.create({ data: { recipeId: dal.id, chefId: friend.user.id } });
    await db.recipeSpoon.create({ data: { recipeId: dal.id, chefId: blocked.user.id } });
    await db.recipeSpoon.create({ data: { recipeId: dal.id, chefId: friend.user.id, deletedAt: daysAgo(1) } });
    await db.recipe.create({ data: { title: "Forked Dal", chefId: friend.user.id, sourceRecipeId: dal.id } });
    await db.recipe.create({ data: { title: "Blocked Dal", chefId: blocked.user.id, sourceRecipeId: dal.id } });

    const counts = async (context: SpoonjoyApiContext) => {
      const found = await callSpoonjoyApiOperation("search_recipes", { query: "Counted Lentil" }, context) as {
        recipes: Array<{ id: string; cookCount: number; forkCount: number }>;
      };
      return Object.fromEntries(found.recipes.map((recipe) => [recipe.id, [recipe.cookCount, recipe.forkCount]]));
    };
    expect(await counts(reader.context)).toEqual({ [dal.id]: [1, 1], [soup.id]: [0, 0] });
    expect(await counts(anon)).toEqual({ [dal.id]: [2, 2], [soup.id]: [0, 0] });
    const none = await callSpoonjoyApiOperation("search_recipes", { query: "nothingmatcheshere" }, anon) as { recipes: unknown[] };
    expect(none.recipes).toEqual([]);
  });

  it("summarises a full page of long recipes: each one's steps and ingredients, read by recipe", async () => {
    // Ten recipes of eight steps: as nested includes, their ingredients took two bound values a step, past D1's 100.
    const grams = await getOrCreateUnit(db, "g");
    const rice = await getOrCreateIngredientRef(db, "rice");
    const ids: string[] = [];
    for (let n = 0; n < 10; n += 1) {
      const recipe = await db.recipe.create({ data: { title: `Long Pilaf ${n}`, chefId: cook.user.id } });
      ids.push(recipe.id);
      for (let stepNum = 1; stepNum <= 8; stepNum += 1) {
        await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum, description: `Step ${stepNum}.` } });
        const spice = await getOrCreateIngredientRef(db, `spice ${stepNum}`);
        await db.ingredient.create({ data: { recipeId: recipe.id, stepNum, quantity: 1, unitId: grams.id, ingredientRefId: (stepNum === 1 ? rice : spice).id } });
      }
    }
    const bare = await db.recipe.create({ data: { title: "Long Pilaf Bare", chefId: cook.user.id } });

    const found = await callSpoonjoyApiOperation("search_recipes", { query: "Long Pilaf", limit: 25 }, anon) as {
      recipes: Array<{ id: string; stepCount: number; ingredientNames: string[] }>;
    };
    const byId = new Map(found.recipes.map((recipe) => [recipe.id, recipe]));
    expect(byId.size).toBe(11);
    for (const id of ids) {
      expect(byId.get(id)).toMatchObject({
        stepCount: 8,
        ingredientNames: ["rice", "spice 2", "spice 3", "spice 4", "spice 5", "spice 6", "spice 7", "spice 8"],
      });
    }
    expect(byId.get(bare.id)).toMatchObject({ stepCount: 0, ingredientNames: [] });
  });
});
