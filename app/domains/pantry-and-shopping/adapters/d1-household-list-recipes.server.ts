// Planned recipes onto a household shopping list, on D1. A household list holds lines of text, so the week's recipes
// are gathered first and each ingredient, scaled and combined with the same ingredient in the same unit across all of
// them, becomes one line: "6 cup chicken stock". The caller checks that the cook may change the list; this reads each
// recipe with the cook's own reading rights.
import { formatQuantity, ingredientLine, judgedAmount, unitBesideName } from "~/domains/food-knowledge";
import { readableRecipeSqlForViewerId } from "~/domains/kitchen";
import type { MealToList, ShoppingListPort } from "~/domains/planning";
import { addMealsOnD1 } from "~/domains/planning/index.server";
import { d1ReadBatch, type D1Query, type D1ReadDatabase, type D1Row } from "~/lib/d1-read.server";
import { MAX_HOUSEHOLD_LIST_ITEM_LENGTH } from "../model/household-list";

const INGREDIENTS_SQL = `SELECT i."ingredientRefId", i."unitId", i."quantity", r."name" AS "ingredient", u."name" AS "unit"
  FROM "Ingredient" i
  JOIN "IngredientRef" r ON r."id" = i."ingredientRefId"
  JOIN "Unit" u ON u."id" = i."unitId"
  WHERE i."recipeId" = ?
  ORDER BY i."stepNum", i."id"`;

type Line = { quantity: number; unit: string; ingredient: string };

/** Adds `rows` to `lines` at `scaleFactor`: each ingredient once per unit, in the order the week first uses it. */
function combine(lines: Map<string, Line>, rows: D1Row[], scaleFactor: number) {
  for (const row of rows) {
    const key = `${row.ingredientRefId}\u0000${row.unitId}`;
    const line = lines.get(key) ?? { quantity: 0, unit: String(row.unit), ingredient: String(row.ingredient) };
    line.quantity += Number(row.quantity) * scaleFactor;
    lines.set(key, line);
  }
}

function text({ quantity, unit, ingredient }: Line): string {
  const line = judgedAmount({ unit, name: ingredient }) !== null
    ? ingredientLine("", { unit, name: ingredient })
    : quantity > 0 ? [formatQuantity(quantity), unitBesideName(unit, ingredient), ingredient].filter(Boolean).join(" ") : ingredient;
  return line.slice(0, MAX_HOUSEHOLD_LIST_ITEM_LENGTH);
}

/**
 * The household list `listId` as somewhere planned meals go, changed by `userId`. A recipe that is gone, or one the cook
 * can't read, counts as missing. The lines go on together with the plan's record of the meals, so two cooks shopping for
 * the same days at once add each meal once.
 */
export function d1HouseholdListRecipes(db: D1ReadDatabase, { listId, userId }: { listId: string; userId: string }): ShoppingListPort {
  const readable = readableRecipeSqlForViewerId(undefined, userId);
  const toList = async (meals: readonly MealToList[]) => {
    const lines = new Map<string, Line>();
    const found: MealToList[] = [];
    for (const meal of meals) {
      const [recipes, rows] = await d1ReadBatch(db, [
        [`SELECT "id" FROM "Recipe" WHERE "id" = ? AND "deletedAt" IS NULL AND ${readable.sql}`, meal.recipeId, ...readable.params],
        [INGREDIENTS_SQL, meal.recipeId],
      ]);
      if (recipes.length === 0) continue;
      combine(lines, rows, meal.scale);
      found.push(meal);
    }
    const writes = (at: string) => [...lines.values()].map((line): D1Query => [
      `INSERT INTO "HouseholdListItem" ("id", "listId", "text", "addedById", "sortIndex", "createdAt", "updatedAt")
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX("sortIndex") + 1, 0) FROM "HouseholdListItem" WHERE "listId" = ?), ?, ?)`,
      crypto.randomUUID(), listId, text(line), userId, listId, at, at,
    ]);
    return { writes, found };
  };
  return { addMeals: (plan, mealsLeft) => addMealsOnD1(db, plan, mealsLeft, toList) };
}
