import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

import { DELETED_CHEF_ID, deleteAccount } from "../../../app/lib/account-deletion.server";
import { searchTriggerInstallStatements } from "../../../app/lib/search-triggers.server";
import { flakyD1 } from "../../helpers/flaky-d1";
import { applyRepositoryMigrations } from "./repository-migrations";

// Deleting an account on Wrangler's real D1, with the search triggers installed as production has
// them. D1 reports a statement's `changes` as sqlite3_total_changes(), so a recipe delete also
// counts the steps, ingredients and spoons it cascades to and every row the search triggers write.
// The answer must count the recipes themselves (issue #1283: 3 recipes answered as 110).

const OLD = "2026-01-01T00:00:00.000Z";

function database(): D1Database {
  return env.DB as D1Database;
}

async function run(sql: string, ...values: unknown[]) {
  await database().prepare(sql).bind(...values).run();
}

async function rows<T>(sql: string, ...values: unknown[]): Promise<T[]> {
  return (await database().prepare(sql).bind(...values).all<T>()).results;
}

async function user(id: string) {
  await run(
    `INSERT INTO "User" ("id", "email", "username", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
    id, `${id}@example.com`, id.replaceAll("-", "_"), OLD, OLD,
  );
}

/** A recipe with two steps, an ingredient on each and a cook logged by `cookId`. */
async function cookedRecipe(id: string, chefId: string, cookId: string) {
  await run(
    `INSERT INTO "Recipe" ("id", "title", "chefId", "coverMode", "createdAt", "updatedAt") VALUES (?, ?, ?, 'auto', ?, ?)`,
    id, `Counted ${id}`, chefId, OLD, OLD,
  );
  for (const stepNum of [1, 2]) {
    await run(`INSERT INTO "RecipeStep" ("id", "recipeId", "stepNum", "description") VALUES (?, ?, ?, 'Stir')`, `${id}-s${stepNum}`, id, stepNum);
    await run(
      `INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId") VALUES (?, ?, ?, 1, 'count-unit', 'count-flour')`,
      `${id}-i${stepNum}`, id, stepNum,
    );
  }
  await run(`INSERT INTO "RecipeSpoon" ("id", "chefId", "recipeId") VALUES (?, ?, ?)`, `${id}-spoon`, cookId, id);
}

/**
 * `owner` has three recipes only they cooked and two another cook (`other`) engaged with: one
 * `other` cooked, one `other` forked. `other` has two recipes of their own.
 */
async function arrangeKitchen(owner: string, other: string) {
  await user(owner);
  await user(other);
  for (const n of [1, 2, 3]) await cookedRecipe(`${owner}-own-${n}`, owner, owner);
  await cookedRecipe(`${owner}-cooked-by-other`, owner, other);
  await cookedRecipe(`${owner}-forked-by-other`, owner, owner);
  await cookedRecipe(`${other}-dish`, other, other);
  await cookedRecipe(`${other}-fork`, other, other);
  await run(`UPDATE "Recipe" SET "sourceRecipeId" = ? WHERE "id" = ?`, `${owner}-forked-by-other`, `${other}-fork`);
}

const otherCooksRecipes = (other: string) =>
  rows(`SELECT "id", "chefId", "title", "sourceRecipeId", "updatedAt" FROM "Recipe" WHERE "chefId" = ? ORDER BY "id"`, other);

describe("deleting an account on Wrangler D1 with the search triggers installed", () => {
  beforeAll(async () => {
    await applyRepositoryMigrations(database());
    for (const sql of searchTriggerInstallStatements()) await database().prepare(sql).run();
    await run(`INSERT INTO "Unit" ("id", "name") VALUES ('count-unit', 'count-unit') ON CONFLICT DO NOTHING`);
    await run(`INSERT INTO "IngredientRef" ("id", "name") VALUES ('count-flour', 'count-flour') ON CONFLICT DO NOTHING`);
  });

  it("answers with the recipes it deleted and reassigned, not D1's change counts", async () => {
    await arrangeKitchen("count-ada", "count-grace");
    const graceBefore = await otherCooksRecipes("count-grace");

    const result = await deleteAccount(database() as never, "count-ada");

    expect(result).toEqual({ reassignedRecipes: 2, deletedRecipes: 3 });
    expect(await rows(`SELECT "id" FROM "Recipe" WHERE "id" LIKE 'count-ada-%' ORDER BY "id"`)).toEqual([
      { id: "count-ada-cooked-by-other" },
      { id: "count-ada-forked-by-other" },
    ]);
    expect(await rows(`SELECT DISTINCT "chefId" FROM "Recipe" WHERE "id" LIKE 'count-ada-%'`)).toEqual([{ chefId: DELETED_CHEF_ID }]);
    expect(await rows(`SELECT "id" FROM "RecipeStep" WHERE "recipeId" LIKE 'count-ada-own-%'`)).toEqual([]);
    expect(await otherCooksRecipes("count-grace")).toEqual(graceBefore);
  });

  it("answers the same counts when the batch is retried after it never reached D1", async () => {
    await arrangeKitchen("retry-ada", "retry-grace");
    const graceBefore = await otherCooksRecipes("retry-grace");
    const flaky = flakyD1(database());
    flaky.failNext(/DELETE FROM "Recipe" WHERE "chefId" = \?/, "lost");

    const result = await deleteAccount(flaky.binding as never, "retry-ada");

    expect(flaky.failures()).toBe(1);
    expect(result).toEqual({ reassignedRecipes: 2, deletedRecipes: 3 });
    expect(await rows(`SELECT "id" FROM "User" WHERE "id" = 'retry-ada'`)).toEqual([]);
    expect(await otherCooksRecipes("retry-grace")).toEqual(graceBefore);
  });
});
