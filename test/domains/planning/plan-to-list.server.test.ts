// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import {
  addEntry,
  addPlannedMealsToList,
  getWeek,
  isOnList,
  prismaMarkListed,
  prismaPlanStore,
  removeEntry,
  scaleToList,
  type PlanEntry,
  type PlanStore,
  type ShoppingListPort,
} from "~/domains/planning";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../../utils";

function entry(overrides: Partial<PlanEntry>): PlanEntry {
  return { id: "e", date: "2026-11-23", mealType: "dinner", position: 0, kind: "recipe", recipeId: "r1", recipeTitle: "Rice", title: "", note: "", scaleFactor: 1, listedScale: 0, ...overrides };
}

describe("what a planned meal still needs on the list", () => {
  it("is the whole scale until the meal is on the list, then only what its scale grew by", () => {
    expect(scaleToList(entry({ scaleFactor: 2 }))).toBe(2);
    expect(scaleToList(entry({ scaleFactor: 2, listedScale: 2 }))).toBe(0);
    expect(scaleToList(entry({ scaleFactor: 3, listedScale: 2 }))).toBe(1);
    expect(scaleToList(entry({ scaleFactor: 0.3, listedScale: 0.1 }))).toBe(0.2);
  });

  it("is nothing once its scale went down, for a meal whose recipe was deleted, and for a note", () => {
    expect(scaleToList(entry({ scaleFactor: 1, listedScale: 2 }))).toBe(0);
    expect(scaleToList(entry({ recipeId: null }))).toBe(0);
    expect(scaleToList(entry({ kind: "note", recipeId: null, title: "Eat out" }))).toBe(0);
  });

  it("is on the list once all of its scale is, and a note never is", () => {
    expect(isOnList(entry({ scaleFactor: 2, listedScale: 2 }))).toBe(true);
    expect(isOnList(entry({ scaleFactor: 1, listedScale: 2 }))).toBe(true);
    expect(isOnList(entry({ scaleFactor: 3, listedScale: 2 }))).toBe(false);
    expect(isOnList(entry({}))).toBe(false);
    expect(isOnList(entry({ kind: "note", recipeId: null, title: "Eat out" }))).toBe(false);
  });
});

describe("adding planned meals to the shopping list", () => {
  let db: PrismaClient;
  let store: PlanStore;
  let added: Array<{ recipeId: string; scale: number }>;
  let gone: Set<string>;
  let list: ShoppingListPort;
  const week = { from: "2026-11-23", to: "2026-11-29" } as const;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    store = prismaPlanStore(db);
    added = [];
    gone = new Set();
    // A list that keeps its side of the port: what it was given, and the plan's record of it.
    list = {
      async addMeals(plan, mealsLeft) {
        const meals = await mealsLeft();
        for (const { recipeId, scale } of meals) added.push({ recipeId, scale });
        const found = meals.filter(({ recipeId }) => !gone.has(recipeId));
        await prismaMarkListed(db, plan, found);
        return { meals: found.length, missing: meals.length - found.length };
      },
    };
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function cookWithRecipes() {
    const chef = await db.user.create({ data: createTestUser() });
    const rice = await db.recipe.create({ data: { ...createTestRecipe(chef.id), title: "Rice" } });
    const soup = await db.recipe.create({ data: { ...createTestRecipe(chef.id), title: "Soup" } });
    return { chef, rice, soup, scope: { cook: chef.id } };
  }

  async function listedScales(scope: { cook: string }) {
    const { days } = await getWeek(store, scope, week.from);
    return Object.fromEntries(days.flatMap((day) => day.entries).map((planned) => [planned.id, planned.listedScale]));
  }

  it("adds each new meal planned in the days asked for at its scale, and records it on the meal", async () => {
    const { rice, soup, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: 2 });
    await addEntry(store, scope, "wed", { kind: "recipe", date: "2026-11-25", mealType: "lunch", recipeId: rice.id, scaleFactor: 1 });
    await addEntry(store, scope, "thu", { kind: "recipe", date: "2026-11-26", mealType: "dinner", recipeId: soup.id });
    await addEntry(store, scope, "next-week", { kind: "recipe", date: "2026-11-30", mealType: "dinner", recipeId: soup.id });
    await addEntry(store, scope, "note", { kind: "note", date: "2026-11-24", mealType: "dinner", title: "Eat out" });

    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 3, missing: 0 });

    expect(added).toEqual([
      { recipeId: rice.id, scale: 2 },
      { recipeId: rice.id, scale: 1 },
      { recipeId: soup.id, scale: 1 },
    ]);
    expect(await listedScales(scope)).toEqual({ mon: 2, wed: 1, thu: 1, note: 0 });
  });

  it("after a reload adds nothing more, and a meal planned later adds only that meal", async () => {
    const { rice, soup, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id });
    await addPlannedMealsToList(store, list, scope, week);
    added = [];

    // A fresh store is a reload or another device: all it has is what the meals recorded.
    store = prismaPlanStore(db);
    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 0, missing: 0 });
    expect(added).toEqual([]);

    await addEntry(store, scope, "tue", { kind: "recipe", date: "2026-11-24", mealType: "dinner", recipeId: soup.id });
    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 1, missing: 0 });
    expect(added).toEqual([{ recipeId: soup.id, scale: 1 }]);
  });

  it("adds the meal planned in place of a removed one, and takes nothing off the list for the removed meal", async () => {
    const { rice, soup, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id });
    await addPlannedMealsToList(store, list, scope, week);
    await removeEntry(store, scope, "mon");
    await addEntry(store, scope, "mon-2", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: soup.id });
    added = [];

    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 1, missing: 0 });
    expect(added).toEqual([{ recipeId: soup.id, scale: 1 }]);
  });

  it("counts the meals planned, and the ones shown that are gone, from the read the list was written from", async () => {
    const { rice, scope } = await cookWithRecipes();
    for (const [id, date] of [["mon", "2026-11-23"], ["tue", "2026-11-24"], ["wed", "2026-11-25"]] as const) {
      await addEntry(store, scope, id, { kind: "recipe", date, mealType: "dinner", recipeId: rice.id });
    }
    await addEntry(store, scope, "note", { kind: "note", date: "2026-11-24", mealType: "dinner", title: "Eat out" });
    await db.planEntry.update({ where: { id: "wed" }, data: { date: "2026-11-30" } });
    // Another device removes Tuesday's meal after the list's first read, so the list reads again.
    const readsTwice: ShoppingListPort = {
      async addMeals(plan, mealsLeft) {
        await mealsLeft();
        await removeEntry(store, scope, "tue");
        return list.addMeals(plan, mealsLeft);
      },
    };
    expect(await addPlannedMealsToList(store, readsTwice, scope, week, ["mon", "tue", "wed", "tue"])).toEqual({ meals: 1, missing: 0, planned: 1, gone: 2 });
  });

  it("adds only what a meal's scale grew by, and nothing when it shrank", async () => {
    const { rice, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id });
    await addPlannedMealsToList(store, list, scope, week);
    added = [];

    await db.planEntry.update({ where: { id: "mon" }, data: { scaleFactor: 2 } });
    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 1, missing: 0 });
    expect(added).toEqual([{ recipeId: rice.id, scale: 1 }]);
    expect(await listedScales(scope)).toEqual({ mon: 2 });

    added = [];
    await db.planEntry.update({ where: { id: "mon" }, data: { scaleFactor: 1 } });
    expect(await addPlannedMealsToList(store, list, scope, week)).toMatchObject({ meals: 0, missing: 0 });
    expect(added).toEqual([]);
    expect(await listedScales(scope)).toEqual({ mon: 2 });
  });

  it("says which scales each meal goes between, afresh each time the list reads them", async () => {
    const { rice, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: 3 });
    await db.planEntry.update({ where: { id: "mon" }, data: { listedScale: 1 } });
    const reads: unknown[] = [];
    const twice: ShoppingListPort = {
      async addMeals(_plan, mealsLeft) {
        reads.push(await mealsLeft());
        await db.planEntry.update({ where: { id: "mon" }, data: { listedScale: 3 } });
        reads.push(await mealsLeft());
        return { meals: 0, missing: 0 };
      },
    };
    await addPlannedMealsToList(store, twice, scope, week);
    expect(reads).toEqual([[{ entryId: "mon", recipeId: rice.id, scale: 2, from: 1, to: 3 }], []]);
  });

  it("adds just one day when asked, and counts a meal whose recipe the list could not find each time, since it never went on", async () => {
    const { rice, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id });
    await addEntry(store, scope, "tue", { kind: "recipe", date: "2026-11-24", mealType: "dinner", recipeId: rice.id, scaleFactor: 4 });
    gone.add(rice.id);

    expect(await addPlannedMealsToList(store, list, scope, { from: "2026-11-24", to: "2026-11-24" })).toMatchObject({ meals: 0, missing: 1 });
    expect(await listedScales(scope)).toEqual({ mon: 0, tue: 0 });
    expect(await addPlannedMealsToList(store, list, scope, { from: "2026-11-24", to: "2026-11-24" })).toMatchObject({ meals: 0, missing: 1 });
  });

  it("counts a meal whose recipe went with its cook's account as missing, unless it was on the list by then", async () => {
    const { rice, soup, scope } = await cookWithRecipes();
    await addEntry(store, scope, "mon", { kind: "recipe", date: "2026-11-23", mealType: "dinner", recipeId: rice.id });
    await addPlannedMealsToList(store, list, scope, week);
    await addEntry(store, scope, "tue", { kind: "recipe", date: "2026-11-24", mealType: "dinner", recipeId: soup.id });
    await db.planEntry.updateMany({ data: { recipeId: null } });

    expect(await addPlannedMealsToList(store, list, scope, week)).toEqual({ meals: 0, missing: 1, planned: 1, gone: 0 });
    await removeEntry(store, scope, "tue");
    expect(await addPlannedMealsToList(store, list, scope, week, ["mon"])).toEqual({ meals: 0, missing: 0, planned: 1, gone: 0 });
  });

  it("refuses a range backwards or longer than a week", async () => {
    const { scope } = await cookWithRecipes();
    await expect(addPlannedMealsToList(store, list, scope, { from: "2026-11-25", to: "2026-11-24" })).rejects.toThrow("from");
    await expect(addPlannedMealsToList(store, list, scope, { from: "2026-11-23", to: "2026-11-30" })).rejects.toThrow("week");
  });
});
