import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addEntry, addPlannedMealsToList, entryVersion, moveEntryIfUnchanged, planMeal, removeEntryIfUnchanged, type PlanScope } from "../../../app/domains/planning";
import { planStoreOn } from "../../../app/domains/planning/index.server";
import { d1HouseholdListRecipes } from "../../../app/domains/pantry-and-shopping";
import { getDb } from "../../../app/lib/db.server";
import { ownListForPlanOn } from "../../../app/lib/shopping-list.server";
import { interleavedD1 } from "../../helpers/interleaved-d1";
import { applyRepositoryMigrations } from "./repository-migrations";

// Meal plan changes against Wrangler's real D1 (workerd): another request's whole change lands between this one's reads
// and its batch. test/routes/plan-at-once.test.ts runs the same races through the API, the website and MCP on SQLite.

const DAY = "2027-01-05";
const DAYS = { from: DAY, to: DAY };

function database(): D1Database {
  return env.DB as D1Database;
}

async function run(sql: string, ...values: unknown[]) {
  await database().prepare(sql).bind(...values).run();
}

describe.each([
  { whose: "a cook's own", scope: { cook: "mpa-ann" } as PlanScope, entries: "PlanEntry" },
  { whose: "a household's", scope: { household: "mpa-home", actingCook: "mpa-ann" } as PlanScope, entries: "HouseholdPlanEntry" },
])("two changes at once to $whose plan on real D1", ({ scope, entries }) => {
  const household = "household" in scope;
  const storeOn = async (binding: D1Database) => planStoreOn(binding as never, await getDb({ DB: database() }));
  const listOn = async (binding: D1Database) =>
    household
      ? d1HouseholdListRecipes(binding as never, { listId: "mpa-list", userId: "mpa-ann" })
      : ownListForPlanOn(binding as never, () => getDb({ DB: database() }), "mpa-ann");
  const before = (pattern: RegExp, other: () => Promise<unknown>) => interleavedD1(database() as never, pattern, other as never);
  const dinner = { kind: "recipe", date: DAY, mealType: "dinner", recipeId: "mpa-rice", scaleFactor: 2 };
  const places = async () =>
    (await database().prepare(`SELECT "id", "mealType", "position", typeof("position") AS "type" FROM "${entries}" WHERE "deletedAt" IS NULL AND "id" LIKE 'mpa-%' ORDER BY "position"`).all()).results;

  beforeAll(() => applyRepositoryMigrations(database()));

  beforeEach(async () => {
    await run(`DELETE FROM "Household" WHERE "id" = 'mpa-home'`);
    await run(`DELETE FROM "User" WHERE "id" = 'mpa-ann'`);
    await run(`INSERT INTO "User" ("id", "email", "username", "updatedAt") VALUES ('mpa-ann', 'mpa-ann@example.com', 'mpa_ann', CURRENT_TIMESTAMP)`);
    await run(`INSERT INTO "Household" ("id", "name") VALUES ('mpa-home', 'Home')`);
    await run(`INSERT INTO "HouseholdList" ("id", "householdId", "name", "createdById") VALUES ('mpa-list', 'mpa-home', 'Groceries', 'mpa-ann')`);
    await run(`INSERT OR IGNORE INTO "Unit" ("id", "name") VALUES ('mpa-cup', 'mpa cup')`);
    await run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('mpa-ref', 'mpa rice')`);
    await run(`INSERT INTO "Recipe" ("id", "title", "chefId", "updatedAt") VALUES ('mpa-rice', 'Rice', 'mpa-ann', CURRENT_TIMESTAMP)`);
    await run(`INSERT INTO "RecipeStep" ("id", "recipeId", "stepNum", "description", "updatedAt") VALUES ('mpa-step', 'mpa-rice', 1, 'Cook', CURRENT_TIMESTAMP)`);
    await run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId", "updatedAt") VALUES ('mpa-ing', 'mpa-rice', 1, 3, 'mpa-cup', 'mpa-ref', CURRENT_TIMESTAMP)`);
  });

  it("puts each meal on the list once", async () => {
    await addEntry(await storeOn(database()), scope, "mpa-a", dinner);
    const shop = async (binding: D1Database) => addPlannedMealsToList(await storeOn(binding), await listOn(binding), scope, DAYS);
    let other: unknown;
    const racing = before(/SET "listedScale"/, async () => { other = await shop(database()); });
    expect(await shop(racing.binding as never)).toEqual({ meals: 0, missing: 0, planned: 1, gone: 0 });
    expect([racing.landed(), other]).toEqual([true, { meals: 1, missing: 0, planned: 1, gone: 0 }]);
    const { results } = household
      ? await database().prepare(`SELECT "text" FROM "HouseholdListItem" WHERE "listId" = 'mpa-list'`).all()
      : await database().prepare(`SELECT "quantity" FROM "ShoppingListItem" WHERE "ingredientRefId" = 'mpa-ref'`).all();
    expect(results).toEqual([household ? { text: "6 mpa cup mpa rice" } : { quantity: 6 }]);
  });

  it("gives two adds different places, and one of two versioned changes a conflict", async () => {
    const store = await storeOn(database());
    const racing = before(new RegExp(`INSERT INTO "${entries}"`), () => planMeal(store, scope, "mpa-b", dinner));
    expect(await planMeal(await storeOn(racing.binding as never), scope, "mpa-a", dinner)).toMatchObject({ added: true, entry: { position: 1 } });
    expect(await places()).toEqual([
      { id: "mpa-b", mealType: "dinner", position: 0, type: "integer" },
      { id: "mpa-a", mealType: "dinner", position: 1, type: "integer" },
    ]);

    const { entry } = (await store.findEntry(await store.planFor(scope), "mpa-a"))!;
    const baseVersion = await entryVersion(entry);
    const toLunch = before(/SET "date"/, () => moveEntryIfUnchanged(store, scope, "mpa-a", { mealType: "snack" }, baseVersion));
    expect(await moveEntryIfUnchanged(await storeOn(toLunch.binding as never), scope, "mpa-a", { mealType: "lunch" }, baseVersion)).toEqual({ status: "changed" });
    const seen = await entryVersion((await store.findEntry(await store.planFor(scope), "mpa-a"))!.entry);
    const removal = before(/SET "deletedAt"/, () => moveEntryIfUnchanged(store, scope, "mpa-a", { mealType: "dinner", index: 0 }, seen));
    expect(await removeEntryIfUnchanged(await storeOn(removal.binding as never), scope, "mpa-a", seen)).toEqual({ status: "changed" });
    expect(await places()).toEqual([
      { id: "mpa-a", mealType: "dinner", position: 0, type: "integer" },
      { id: "mpa-b", mealType: "dinner", position: 1, type: "integer" },
    ]);
  });
});
