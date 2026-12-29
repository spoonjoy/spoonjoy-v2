// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1HouseholdListRecipes } from "~/domains/pantry-and-shopping";
import type { PlanSettings } from "~/domains/planning";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { migratedSqliteD1, type MigratedSqlite } from "../../helpers/migrated-sqlite";

// Putting a planned recipe on a household shopping list: its ingredients, scaled and combined, each become a line of
// text on the list, combined across the week's recipes, added by the cook who sent them, with the plan's record of the meals.

let database: MigratedSqlite;
const run = (sql: string) => database.sqlite.prepare(sql).run();

function items() {
  return database.sqlite.prepare(`SELECT "text", "addedById", "sortIndex" FROM "HouseholdListItem" WHERE "listId" = 'l1' ORDER BY "sortIndex"`).all();
}

const plan: PlanSettings = { id: "p1", scope: { household: "h1", actingCook: "ben" }, firstDayOfWeek: 1, timeZone: "UTC" };
let planned = 0;

/** Plans each recipe at its scale, then puts them on the list as Ben. */
function shop(...meals: Array<[recipeId: string, scale: number]>) {
  const left = meals.map(([recipeId, scale]) => {
    planned += 1;
    const entryId = `e${planned}`;
    run(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "recipeTitle", "scaleFactor") VALUES ('${entryId}', 'p1', '2026-11-24', 'dinner', 'recipe', 'x', ${scale})`);
    return { entryId, recipeId, scale, from: 0, to: scale };
  });
  return d1HouseholdListRecipes(database.binding, { listId: "l1", userId: "ben" }).addMeals(plan, async () => left);
}

function listedScales() {
  return database.sqlite.prepare(`SELECT "listedScale" FROM "HouseholdPlanEntry" ORDER BY "id"`).pluck().all();
}

beforeEach(() => {
  database = migratedSqliteD1();
  for (const id of ["ann", "ben", "dee"]) {
    run(`INSERT INTO "User" ("id", "email", "username") VALUES ('${id}', '${id}@example.com', '${id}_cooks')`);
  }
  run(`INSERT INTO "Household" ("id", "name") VALUES ('h1', 'Home')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'ann', 'owner')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'ben', 'member')`);
  run(`INSERT INTO "HouseholdList" ("id", "householdId", "name", "createdById") VALUES ('l1', 'h1', 'Groceries', 'ann')`);
  run(`INSERT INTO "HouseholdPlan" ("id", "householdId") VALUES ('p1', 'h1')`);
  run(`INSERT INTO "HouseholdListItem" ("id", "listId", "text", "sortIndex", "addedById") VALUES ('x1', 'l1', 'Milk', 0, 'ann')`);
  // The migrations may already hold these units and ingredients; the recipe uses whichever rows have these names.
  run(`INSERT OR IGNORE INTO "Unit" ("id", "name") VALUES ('u-cup', 'cup'), ('u-whole', 'whole')`);
  run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('i-rice', 'rice'), ('i-onion', 'onion'), ('i-salt', 'salt')`);
  // Ann keeps her stew to the household; Dee, outside it, keeps her pie to herself.
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r-stew', 'Stew', 'ann', 'household')`);
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r-pie', 'Pie', 'dee', 'private')`);
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r-toast', 'Toast', 'ann', 'public')`);
  run(`INSERT INTO "RecipeStep" ("id", "recipeId", "stepNum", "description") VALUES ('s1', 'r-stew', 1, 'Cook'), ('s2', 'r-stew', 2, 'Serve'), ('s3', 'r-pie', 1, 'Bake')`);
  const unit = (name: string) => `(SELECT "id" FROM "Unit" WHERE "name" = '${name}')`;
  const ingredient = (name: string) => `(SELECT "id" FROM "IngredientRef" WHERE "name" = '${name}')`;
  for (const [id, recipe, step, quantity, unitName, name] of [
    ["g1", "r-stew", 1, 1, "cup", "rice"],
    ["g2", "r-stew", 2, 0.5, "cup", "rice"],
    ["g3", "r-stew", 1, 1, "whole", "onion"],
    ["g4", "r-stew", 2, 0, "whole", "salt"],
    ["g5", "r-pie", 1, 2, "cup", "rice"],
  ] as const) {
    run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId")
      VALUES ('${id}', '${recipe}', ${step}, ${quantity}, ${unit(unitName)}, ${ingredient(name)})`);
  }
});

afterEach(() => {
  vi.useRealTimers();
  database.close();
});

describe("a planned recipe on a household shopping list", () => {
  it("adds the recipe's ingredients, scaled and combined, after what the list already has", async () => {
    expect(await shop(["r-stew", 2])).toEqual({ meals: 1, missing: 0 });
    expect(listedScales()).toEqual([2]);
    expect(items()).toEqual([
      { text: "Milk", addedById: "ann", sortIndex: 0 },
      { text: "3 cup rice", addedById: "ben", sortIndex: 1 },
      { text: "2 whole onion", addedById: "ben", sortIndex: 2 },
      { text: "salt", addedById: "ben", sortIndex: 3 },
    ]);
  });

  it("combines the same ingredient in the same unit across the week's recipes into one line", async () => {
    run(`UPDATE "Recipe" SET "visibility" = 'public' WHERE "id" = 'r-pie'`);
    expect(await shop(["r-stew", 1], ["r-pie", 1])).toEqual({ meals: 2, missing: 0 });
    expect(items().map((item) => (item as { text: string }).text)).toEqual(["Milk", "3 ½ cup rice", "1 whole onion", "salt"]);
  });

  it("adds an amount the cook judges as the food and its words, with no number", async () => {
    run(`INSERT OR IGNORE INTO "Unit" ("id", "name") VALUES ('u-to-taste', 'to taste')`);
    run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('i-pepper', 'pepper')`);
    run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId")
      VALUES ('g6', 'r-stew', 2, 1, (SELECT "id" FROM "Unit" WHERE "name" = 'to taste'), (SELECT "id" FROM "IngredientRef" WHERE "name" = 'pepper'))`);
    await shop(["r-stew", 2]);
    expect(items().map((item) => (item as { text: string }).text)).toContain("pepper, to taste");
  });

  it('says "whole" once for a food whose own name starts with it', async () => {
    run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('i-cloves', 'whole cloves')`);
    run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId")
      VALUES ('g7', 'r-stew', 2, 5, (SELECT "id" FROM "Unit" WHERE "name" = 'whole'), (SELECT "id" FROM "IngredientRef" WHERE "name" = 'whole cloves'))`);
    await shop(["r-stew", 2]);
    expect(items().map((item) => (item as { text: string }).text)).toEqual(["Milk", "3 cup rice", "2 whole onion", "salt", "10 whole cloves"]);
  });

  it("adds nothing for a recipe the cook can't read, or one that's gone, and doesn't record it as listed", async () => {
    run(`UPDATE "Recipe" SET "deletedAt" = CURRENT_TIMESTAMP WHERE "id" = 'r-stew'`);
    expect(await shop(["r-pie", 1], ["r-missing", 1], ["r-stew", 1])).toEqual({ meals: 0, missing: 3 });
    expect(listedScales()).toEqual([0, 0, 0]);
    expect(items()).toHaveLength(1);
  });

  it("counts a recipe with no ingredients as added, and adds nothing", async () => {
    expect(await shop(["r-toast", 1])).toEqual({ meals: 1, missing: 0 });
    expect(items()).toHaveLength(1);
  });

  it("dates the lines when the batch that adds them is sent, not when the first try began", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-24T12:00:00.000Z") });
    let sends = 0;
    const binding = {
      ...database.binding,
      batch: async (statements: never) => {
        sends += 1;
        // The first batch reads the recipe; the second, which adds it, is lost before D1 runs it.
        if (sends !== 2) return database.binding.batch(statements);
        vi.setSystemTime(new Date("2026-11-24T12:00:05.000Z"));
        throw new Error("Network connection lost.");
      },
    };
    run(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "recipeTitle") VALUES ('e-late', 'p1', '2026-11-24', 'dinner', 'recipe', 'x')`);
    const list = d1HouseholdListRecipes(binding as never, { listId: "l1", userId: "ben" });
    expect(await list.addMeals(plan, async () => [{ entryId: "e-late", recipeId: "r-stew", scale: 1, from: 0, to: 1 }])).toEqual({ meals: 1, missing: 0 });
    const added = `SELECT DISTINCT "updatedAt" FROM "HouseholdListItem" WHERE "addedById" = 'ben'`;
    expect(database.sqlite.prepare(added).pluck().all()).toEqual(["2026-11-24T12:00:05.000Z"]);
  });

  it("writes nothing when a meal isn't as it was read, however often it is read again, and says to try later", async () => {
    const entry = { entryId: "e-none", recipeId: "r-stew", scale: 1, from: 0, to: 1 };
    let reads = 0;
    const list = d1HouseholdListRecipes(database.binding, { listId: "l1", userId: "ben" });
    await expect(list.addMeals(plan, async () => { reads += 1; return [entry]; })).rejects.toBeInstanceOf(D1WriteUnavailableError);
    expect(reads).toBe(5);
    expect(items()).toHaveLength(1);
  });
});
