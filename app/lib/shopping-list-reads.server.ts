import type { IngredientRef, PrismaClient, RecipeCover, ShoppingList, ShoppingListItem, Unit } from "@prisma/client";
import { d1ReadBatch, type D1ReadDatabase, type D1Row } from "~/lib/d1-read.server";
import {
  INGREDIENT_REF_COLUMNS,
  mapModel,
  RECIPE_COVER_COLUMNS,
  selectColumns,
  UNIT_COLUMNS,
  type ColumnSpec,
} from "~/lib/d1-models.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";
import { afterUniqueRace, retryD1Write } from "~/lib/d1-write-retry.server";
import { getRecipeCoverDisplay, type RecipeIdentity } from "~/lib/recipe-cover.server";
import type { RecipeIngredientRef } from "~/lib/shopping-recipe-sources";

// Reads behind the shopping list page (`/shopping-list`). The Prisma reader is the original
// sequence of queries; the D1 reader returns the same data in one batch, plus one write the
// first time a chef opens the page.

export type ShoppingListPageItem = ShoppingListItem & { unit: Unit | null; ingredientRef: IngredientRef };

/** One of the chef's recipes, with its cover as other lists of recipes show it (null without one). */
export interface ShoppingListPageRecipe {
  id: string;
  title: string;
  coverImageUrl: string | null;
  coverProvenanceLabel: string | null;
}

export interface ShoppingListPageReads {
  shoppingList: ShoppingList & { items: ShoppingListPageItem[] };
  recipes: ShoppingListPageRecipe[];
  /** Which of those recipes call for which ingredients on the list (shopping-recipe-sources.ts). */
  recipeIngredientRefs: RecipeIngredientRef[];
}

const SHOPPING_LIST_COLUMNS: ColumnSpec<ShoppingList> = {
  id: "string",
  authorId: "string",
  createdAt: "dateTime",
  updatedAt: "dateTime",
};

const SHOPPING_LIST_ITEM_COLUMNS: ColumnSpec<ShoppingListItem> = {
  id: "string",
  shoppingListId: "string",
  quantity: "float?",
  unitId: "string?",
  ingredientRefId: "string",
  checked: "boolean",
  checkedAt: "dateTime?",
  deletedAt: "dateTime?",
  sortIndex: "int",
  categoryKey: "string?",
  iconKey: "string?",
  updatedAt: "dateTime",
};

export async function readShoppingListWithPrisma(db: PrismaClient, userId: string): Promise<ShoppingListPageReads> {
  const findShoppingList = () => db.shoppingList.findUnique({
    where: { authorId: userId },
    include: {
      items: {
        where: { deletedAt: null },
        include: { unit: true, ingredientRef: true },
        orderBy: [{ sortIndex: "asc" }, { ingredientRef: { name: "asc" } }],
      },
    },
  });
  let shoppingList = await findShoppingList();

  if (!shoppingList) {
    await db.shoppingList.create({ data: { authorId: userId } })
      .catch((error: unknown) => afterUniqueRace(error, [["authorId"]], findShoppingList));
    shoppingList = await db.shoppingList.findUniqueOrThrow({
      where: { authorId: userId },
      include: {
        items: {
          where: { deletedAt: null },
          include: { unit: true, ingredientRef: true },
          orderBy: [{ sortIndex: "asc" }, { ingredientRef: { name: "asc" } }],
        },
      },
    });
  }

  const recipes = (await db.recipe.findMany({
    where: { chefId: userId, deletedAt: null },
    select: { id: true, title: true, activeCoverId: true, activeCoverVariant: true, coverMode: true, activeCover: true },
    orderBy: { title: "asc" },
  })).map(({ activeCover, ...recipe }) => withCover(recipe, activeCover));

  const recipeIngredientRefs = await db.ingredient.findMany({
    where: {
      ingredientRefId: { in: [...new Set(shoppingList.items.map((item) => item.ingredientRefId))] },
      recipeStep: { recipe: { chefId: userId, deletedAt: null } },
    },
    select: { recipeId: true, ingredientRefId: true },
    distinct: ["recipeId", "ingredientRefId"],
    orderBy: [{ recipeId: "asc" }, { ingredientRefId: "asc" }],
  });

  return { shoppingList, recipes, recipeIngredientRefs };
}

const LIST_SQL = `SELECT ${selectColumns(SHOPPING_LIST_COLUMNS, "sl")} FROM "ShoppingList" sl WHERE sl."authorId" = ?`;

const ITEMS_SQL = `SELECT ${selectColumns(SHOPPING_LIST_ITEM_COLUMNS, "sli")},
    ${selectColumns(UNIT_COLUMNS, "u", "u_")},
    ${selectColumns(INGREDIENT_REF_COLUMNS, "r", "r_")}
  FROM "ShoppingListItem" sli
  JOIN "ShoppingList" sl ON sl."id" = sli."shoppingListId"
  LEFT JOIN "Unit" u ON u."id" = sli."unitId"
  JOIN "IngredientRef" r ON r."id" = sli."ingredientRefId"
  WHERE sl."authorId" = ? AND sli."deletedAt" IS NULL
  ORDER BY sli."sortIndex" ASC, r."name" ASC`;

const RECIPE_COVER_CHOICE_COLUMNS: ColumnSpec<Required<Omit<RecipeIdentity, "id" | "title">>> = {
  activeCoverId: "string?",
  activeCoverVariant: "string?",
  coverMode: "string",
};

// The chef's recipes, each with its own active cover.
const RECIPES_SQL = `SELECT r."id", r."title", ${selectColumns(RECIPE_COVER_CHOICE_COLUMNS, "r")}, ${selectColumns(RECIPE_COVER_COLUMNS, "rc", "cover_")}
  FROM "Recipe" r
  LEFT JOIN "RecipeCover" rc ON rc."id" = r."activeCoverId" AND rc."recipeId" = r."id"
  WHERE r."chefId" = ? AND r."deletedAt" IS NULL
  ORDER BY r."title" ASC`;

// The chef's recipes that call for an ingredient on the list, once per ingredient.
const RECIPE_INGREDIENT_REFS_SQL = `SELECT DISTINCT i."recipeId", i."ingredientRefId"
  FROM "Ingredient" i
  JOIN "Recipe" rc ON rc."id" = i."recipeId"
  WHERE rc."chefId" = ? AND rc."deletedAt" IS NULL
    AND i."ingredientRefId" IN (
      SELECT sli."ingredientRefId"
      FROM "ShoppingListItem" sli
      JOIN "ShoppingList" sl ON sl."id" = sli."shoppingListId"
      WHERE sl."authorId" = ? AND sli."deletedAt" IS NULL
    )
  ORDER BY i."recipeId" ASC, i."ingredientRefId" ASC`;

function mapItem(row: D1Row): ShoppingListPageItem {
  return {
    ...mapModel(SHOPPING_LIST_ITEM_COLUMNS, row),
    unit: row.u_id === null ? null : mapModel(UNIT_COLUMNS, row, "u_"),
    ingredientRef: mapModel(INGREDIENT_REF_COLUMNS, row, "r_"),
  };
}

function withCover(recipe: RecipeIdentity, cover: RecipeCover | null): ShoppingListPageRecipe {
  const display = getRecipeCoverDisplay(recipe, cover ? [cover] : []);
  return {
    id: recipe.id,
    title: recipe.title,
    coverImageUrl: display?.displayUrl ?? null,
    coverProvenanceLabel: display?.provenanceLabel ?? null,
  };
}

function mapRecipe(row: D1Row): ShoppingListPageRecipe {
  if (typeof row.id !== "string" || typeof row.title !== "string") {
    throw new Error("D1 recipe row is missing its id or title");
  }
  return withCover(
    { id: row.id, title: row.title, ...mapModel(RECIPE_COVER_CHOICE_COLUMNS, row) },
    row.cover_id === null ? null : mapModel(RECIPE_COVER_COLUMNS, row, "cover_"),
  );
}

function mapRecipeIngredientRef(row: D1Row): RecipeIngredientRef {
  if (typeof row.recipeId !== "string" || typeof row.ingredientRefId !== "string") {
    throw new Error("D1 recipe ingredient row is missing its recipe or ingredient");
  }
  return { recipeId: row.recipeId, ingredientRefId: row.ingredientRefId };
}

/**
 * The shopping list page's reads in one D1 batch. A chef with no list yet gets one created,
 * as the Prisma reader does; the insert ignores a list a concurrent request created first.
 */
export async function readShoppingListFromD1(
  db: D1ReadDatabase,
  userId: string,
  now: () => Date = () => new Date(),
): Promise<ShoppingListPageReads> {
  let [lists, items, recipes, recipeIngredientRefs] = await d1ReadBatch(db, [
    [LIST_SQL, userId],
    [ITEMS_SQL, userId],
    [RECIPES_SQL, userId],
    [RECIPE_INGREDIENT_REFS_SQL, userId, userId],
  ]);

  if (lists.length === 0) {
    const at = d1Timestamp(now());
    const id = crypto.randomUUID();
    // The insert ignores an existing list, so it is safe to run again after a transient D1 error.
    await retryD1Write({ scope: "shopping_list.create_on_read" }, () => d1WriteBatch(db, [[
      `INSERT INTO "ShoppingList" ("id", "authorId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?)
       ON CONFLICT ("authorId") DO NOTHING`,
      id,
      userId,
      at,
      at,
    ]]));
    [lists, items] = await d1ReadBatch(db, [
      [LIST_SQL, userId],
      [ITEMS_SQL, userId],
    ]);
  }

  const [list] = lists;
  /* istanbul ignore if -- @preserve the insert above leaves exactly one list for the chef */
  if (!list) throw new Error("D1 shopping list was not created");

  return {
    shoppingList: { ...mapModel(SHOPPING_LIST_COLUMNS, list), items: items.map(mapItem) },
    recipes: recipes.map(mapRecipe),
    recipeIngredientRefs: recipeIngredientRefs.map(mapRecipeIngredientRef),
  };
}
