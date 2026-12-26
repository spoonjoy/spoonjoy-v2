import type { Prisma, PrismaClient } from "@prisma/client";
import { d1Count, d1ReadBatch, type D1ReadDatabase } from "~/lib/d1-read.server";
import {
  COOKBOOK_COLUMNS,
  mapModel,
  RECIPE_COVER_COLUMNS,
  selectColumns,
  type ColumnSpec,
} from "~/lib/d1-models.server";
import {
  COOKBOOK_PREVIEW_RECIPES,
  cookbookPreviewQuery,
  cookbookPreviewsById,
  type CookbookPreviewEntry,
} from "~/lib/cookbook-previews.server";
import { recipeNotHiddenSql, recipeNotHiddenWhere } from "~/lib/viewer-hidden-recipes.server";
import { getRecipeCoverDisplay } from "~/lib/recipe-cover.server";
import { searchSpoonjoy, searchSpoonjoyFromD1 } from "~/lib/search.server";
import { readableRecipeSql, readableRecipeSqlForViewerId, readableRecipeWhere } from "~/domains/kitchen";
import { recipeViewerFor } from "~/lib/recipe-viewer.server";

// Reads behind the recipe, saved-recipe and cookbook lists (`/recipes`, `/saved-recipes`,
// `/cookbooks`). Each page has the original Prisma reads, used where there is no D1
// binding (unit tests, scripts), and a D1 reader that returns the same result from one
// batch of raw statements.

// ---------------------------------------------------------------------------------------
// `/recipes`: public recipes from every kitchen, newest first, or the search results.

export interface PublicRecipe {
  id: string;
  title: string;
  description: string | null;
  servings: string | null;
  chef: { id: string; username: string };
  coverImageUrl: string | null;
  coverProvenanceLabel: string | null;
}

export interface PublicRecipesInput {
  query: string;
  limit: number;
  // Browse only (no query): start after this recipe, the last one on the previous page. The order
  // is newest change first with the id breaking ties, so every recipe is on exactly one page.
  after?: string | null;
}

type CoverDisplayRecipe = Parameters<typeof getRecipeCoverDisplay>[0];
type CoverList = Parameters<typeof getRecipeCoverDisplay>[1];

function toPublicRecipe(
  recipe: CoverDisplayRecipe & { title: string; description: string | null; servings: string | null; chef: { id: string; username: string } },
  covers: CoverList,
): PublicRecipe {
  const coverDisplay = getRecipeCoverDisplay(recipe, covers);
  return {
    id: recipe.id,
    title: recipe.title,
    description: recipe.description,
    servings: recipe.servings,
    chef: recipe.chef,
    coverImageUrl: coverDisplay?.displayUrl ?? null,
    coverProvenanceLabel: coverDisplay?.provenanceLabel ?? null,
  };
}

// Search results keep the search's order.
function inSearchOrder<T extends { id: string }>(recipes: T[], recipeIds: string[]): T[] {
  const order = new Map(recipeIds.map((id, index) => [id, index]));
  return [...recipes].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

// All public recipes lists only what anyone may read: the rule for a viewer who is not signed in. A cook's own
// private and household recipes are on My Recipes, not here.
const PUBLIC_ONLY_SQL = readableRecipeSql("r", null).sql;
const PUBLIC_ONLY_WHERE = readableRecipeWhere(null);

export async function readPublicRecipesWithPrisma(
  database: PrismaClient,
  { query, limit, after }: PublicRecipesInput,
): Promise<PublicRecipe[]> {
  const recipeIds = query
    ? (await searchSpoonjoy(database, { query, scope: "recipes", limit })).map((result) => result.id)
    : [];
  // Keyset on the cursor row's own values, as on D1. (Prisma's `cursor` option would skip a row when
  // the cursor recipe has since been deleted, because it is no longer in the result to skip.)
  const cursorRow = !query && after
    ? await database.recipe.findUnique({ where: { id: after }, select: { id: true, updatedAt: true } })
    : null;
  if (!query && after && !cursorRow) return [];

  const recipes = await database.recipe.findMany({
    where: {
      deletedAt: null,
      // AND keeps the readable rule and the cursor's OR from replacing each other.
      AND: [PUBLIC_ONLY_WHERE],
      ...(query ? { id: { in: recipeIds } } : {}),
      ...(cursorRow
        ? {
            OR: [
              { updatedAt: { lt: cursorRow.updatedAt } },
              { updatedAt: cursorRow.updatedAt, id: { lt: cursorRow.id } },
            ],
          }
        : {}),
    },
    include: {
      chef: { select: { id: true, username: true } },
      covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
    },
    orderBy: query ? undefined : [{ updatedAt: "desc" }, { id: "desc" }],
    take: limit,
  });

  return (query ? inSearchOrder(recipes, recipeIds) : recipes).map(({ covers, ...recipe }) =>
    toPublicRecipe(recipe, covers));
}

const PUBLIC_RECIPE_COLUMNS: ColumnSpec<{
  id: string;
  title: string;
  description: string | null;
  servings: string | null;
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  coverMode: string;
  chefId: string;
  chefUsername: string;
}> = {
  id: "string",
  title: "string",
  description: "string?",
  servings: "string?",
  activeCoverId: "string?",
  activeCoverVariant: "string?",
  coverMode: "string",
  chefId: "string",
  chefUsername: "string",
};

const PUBLIC_RECIPE_SELECT = `SELECT r."id", r."title", r."description", r."servings",
    r."activeCoverId", r."activeCoverVariant", r."coverMode", r."chefId", u."username" AS "chefUsername",
    ${selectColumns(RECIPE_COVER_COLUMNS, "rc", "cover_")}
  FROM "Recipe" r
  JOIN "User" u ON u."id" = r."chefId"
  LEFT JOIN "RecipeCover" rc ON rc."id" = r."activeCoverId" AND rc."recipeId" = r."id"`;

/**
 * `/recipes` on D1. Without a query: one batch. With a query: the search (its own batch),
 * then one statement for the matching recipes. Deleted recipes never appear.
 */
export async function readPublicRecipesFromD1(
  db: D1ReadDatabase,
  { query, limit, after }: PublicRecipesInput,
): Promise<PublicRecipe[]> {
  const recipeIds = query
    ? (await searchSpoonjoyFromD1(db, { query, scope: "recipes", limit })).map((result) => result.id)
    : [];
  if (query && recipeIds.length === 0) return [];

  const [rows] = await d1ReadBatch(db, [
    query
      ? [
          `${PUBLIC_RECIPE_SELECT} WHERE r."deletedAt" IS NULL AND ${PUBLIC_ONLY_SQL} AND r."id" IN (${recipeIds.map(() => "?").join(", ")}) LIMIT ?`,
          ...recipeIds,
          limit,
        ]
      : after
        ? [
            // Keyset: compare with the cursor row's stored values, so the page boundary uses exactly
            // the ordering below, whatever format a row's timestamp was written in.
            `${PUBLIC_RECIPE_SELECT} WHERE r."deletedAt" IS NULL AND ${PUBLIC_ONLY_SQL}
              AND (r."updatedAt", r."id") < (SELECT c."updatedAt", c."id" FROM "Recipe" c WHERE c."id" = ?)
              ORDER BY r."updatedAt" DESC, r."id" DESC LIMIT ?`,
            after,
            limit,
          ]
        : [`${PUBLIC_RECIPE_SELECT} WHERE r."deletedAt" IS NULL AND ${PUBLIC_ONLY_SQL} ORDER BY r."updatedAt" DESC, r."id" DESC LIMIT ?`, limit],
  ]);
  const recipes = rows!.map((row) => {
    const { chefId, chefUsername, ...recipe } = mapModel(PUBLIC_RECIPE_COLUMNS, row);
    // Display uses only the active cover, and the join requires it to belong to the recipe.
    const covers = row.cover_id === null ? [] : [mapModel(RECIPE_COVER_COLUMNS, row, "cover_")];
    return { ...recipe, chef: { id: chefId, username: chefUsername }, covers };
  });

  return (query ? inSearchOrder(recipes, recipeIds) : recipes).map(({ covers, ...recipe }) =>
    toPublicRecipe(recipe, covers));
}

// ---------------------------------------------------------------------------------------
// `/saved-recipes`: recipes (not deleted) the signed-in user keeps in Saved or has in their cookbooks.

export interface SavedRecipe {
  id: string;
  title: string;
  description: string | null;
  servings: string | null;
  chef: { id: string; username: string };
  /** The user's cookbooks it is in; empty when they only keep it in Saved. */
  savedCookbookTitles: string[];
}

/** Whether a saved recipe has these words in its title, description, servings, cook or cookbooks. */
export function matchesSavedRecipeQuery(recipe: SavedRecipe, query: string) {
  if (!query) return true;
  const needle = query.toLowerCase();
  return [
    recipe.title,
    recipe.description,
    recipe.servings,
    recipe.chef.username,
    ...recipe.savedCookbookTitles,
  ].some((value) => value?.toLowerCase().includes(needle));
}

interface SavedMembership {
  recipeId: string;
  // Null for the row that keeps it in Saved itself.
  cookbook: { title: string } | null;
  recipe: Omit<SavedRecipe, "savedCookbookTitles">;
}

// One entry per recipe, in the order it was last saved anywhere, listing
// every cookbook it is saved in.
function savedRecipesFrom(memberships: SavedMembership[]): SavedRecipe[] {
  const byRecipeId = new Map<string, SavedRecipe>();
  for (const membership of memberships) {
    const titles = membership.cookbook ? [membership.cookbook.title] : [];
    const existing = byRecipeId.get(membership.recipeId);
    if (existing) {
      existing.savedCookbookTitles.push(...titles);
      continue;
    }

    byRecipeId.set(membership.recipeId, {
      id: membership.recipe.id,
      title: membership.recipe.title,
      description: membership.recipe.description,
      servings: membership.recipe.servings,
      chef: membership.recipe.chef,
      savedCookbookTitles: titles,
    });
  }
  return Array.from(byRecipeId.values());
}

export async function readSavedRecipesWithPrisma(database: PrismaClient, userId: string): Promise<SavedRecipe[]> {
  const viewer = await recipeViewerFor(userId, { db: database });
  // A recipe its cook has since made private leaves the saver's lists.
  const recipe = { deletedAt: null, ...readableRecipeWhere(viewer) };
  const withChef = { include: { chef: { select: { id: true, username: true } } } } as const;
  const [memberships, saves] = await Promise.all([
    database.recipeInCookbook.findMany({
      where: { cookbook: { authorId: userId }, recipe },
      include: { cookbook: { select: { title: true } }, recipe: withChef },
    }),
    database.savedRecipe.findMany({ where: { userId, recipe }, include: { recipe: withChef } }),
  ]);
  const rows = [
    ...memberships.map((row) => ({ ...row, savedAt: row.updatedAt })),
    ...saves.map((row) => ({ ...row, id: row.recipeId, cookbook: null })),
  ];
  return savedRecipesFrom(rows.sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime() || Number(a.id < b.id) - Number(a.id > b.id)));
}

const SAVED_MEMBERSHIP_COLUMNS: ColumnSpec<{
  recipeId: string;
  cookbookTitle: string | null;
  title: string;
  description: string | null;
  servings: string | null;
  chefId: string;
  chefUsername: string;
}> = {
  recipeId: "string",
  cookbookTitle: "string?",
  title: "string",
  description: "string?",
  servings: "string?",
  chefId: "string",
  chefUsername: "string",
};

/** `/saved-recipes` on D1: one statement, of what the signed-in user keeps in Saved and in their cookbooks. */
export async function readSavedRecipesFromD1(db: D1ReadDatabase, userId: string): Promise<SavedRecipe[]> {
  const readable = readableRecipeSqlForViewerId("r", userId);
  const [rows] = await d1ReadBatch(db, [
    [
      `SELECT saved."recipeId", saved."cookbookTitle", r."title", r."description", r."servings",
         u."id" AS "chefId", u."username" AS "chefUsername"
       FROM (
         SELECT ric."recipeId", c."title" AS "cookbookTitle", ric."updatedAt" AS "savedAt", ric."id" AS "id"
         FROM "RecipeInCookbook" ric JOIN "Cookbook" c ON c."id" = ric."cookbookId" WHERE c."authorId" = ?
         UNION ALL
         SELECT "recipeId", NULL, "savedAt", "recipeId" FROM "SavedRecipe" WHERE "userId" = ?
       ) saved
       JOIN "Recipe" r ON r."id" = saved."recipeId"
       JOIN "User" u ON u."id" = r."chefId"
       WHERE r."deletedAt" IS NULL AND ${readable.sql}
       ORDER BY saved."savedAt" DESC, saved."id" DESC`,
      userId,
      userId,
      ...readable.params,
    ],
  ]);
  return savedRecipesFrom(rows!.map((row) => {
    const membership = mapModel(SAVED_MEMBERSHIP_COLUMNS, row);
    return {
      recipeId: membership.recipeId,
      cookbook: membership.cookbookTitle === null ? null : { title: membership.cookbookTitle },
      recipe: {
        id: membership.recipeId,
        title: membership.title,
        description: membership.description,
        servings: membership.servings,
        chef: { id: membership.chefId, username: membership.chefUsername },
      },
    };
  }));
}

// ---------------------------------------------------------------------------------------
// `/cookbooks`: the signed-in user's cookbooks, each with its newest recipes (not
// deleted) and the titles its search matches against.

export interface CookbookListItem {
  id: string;
  title: string;
  authorId: string;
  createdAt: Date;
  updatedAt: Date;
  _count: { recipes: number };
  searchableRecipeTitles: string[];
  recipes: Array<{
    id: string;
    cookbookId: string;
    recipeId: string;
    addedById: string;
    createdAt: Date;
    updatedAt: Date;
    recipe: { id: string; title: string; coverImageUrl: string | null; coverProvenanceLabel: string | null };
  }>;
}

function toCookbookListItem(
  cookbook: Omit<CookbookListItem, "recipes" | "searchableRecipeTitles">,
  previews: CookbookPreviewEntry[],
  searchableRecipeTitles: string[],
): CookbookListItem {
  return {
    ...cookbook,
    searchableRecipeTitles,
    recipes: previews.map(({ recipe, ...entry }) => {
      const coverDisplay = getRecipeCoverDisplay(recipe, recipe.covers);
      return {
        ...entry,
        recipe: {
          id: recipe.id,
          title: recipe.title,
          coverImageUrl: coverDisplay?.displayUrl ?? null,
          coverProvenanceLabel: coverDisplay?.provenanceLabel ?? null,
        },
      };
    }),
  };
}

export async function readCookbookListWithPrisma(database: PrismaClient, userId: string): Promise<CookbookListItem[]> {
  // A card leaves out what the user hid, as the cookbook's page does.
  const listed: Prisma.RecipeWhereInput = {
    AND: [
      { deletedAt: null, ...readableRecipeWhere(await recipeViewerFor(userId, { db: database })) },
      await recipeNotHiddenWhere(database, userId),
    ],
  };
  const cookbooks = await database.cookbook.findMany({
    where: { authorId: userId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    include: {
      // A deleted recipe stays in its cookbooks, but no card counts it (as on the kitchen home).
      _count: { select: { recipes: { where: { recipe: listed } } } },
      recipes: {
        take: COOKBOOK_PREVIEW_RECIPES,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        where: {
          recipe: listed,
        },
        include: {
          recipe: {
            select: {
              id: true,
              title: true,
              activeCoverId: true,
              activeCoverVariant: true,
              coverMode: true,
              covers: {
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              },
            },
          },
        },
      },
    },
  });
  const titlesByCookbookId = new Map<string, string[]>();

  if (cookbooks.length > 0) {
    const recipeTitleRows = await database.recipeInCookbook.findMany({
      where: {
        cookbookId: { in: cookbooks.map((cookbook) => cookbook.id) },
        recipe: listed,
      },
      // Only the page's search reads these titles; a fixed order keeps both readers equal.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        cookbookId: true,
        recipe: {
          select: { title: true },
        },
      },
    });

    for (const row of recipeTitleRows) {
      const titles = titlesByCookbookId.get(row.cookbookId) ?? [];
      titles.push(row.recipe.title);
      titlesByCookbookId.set(row.cookbookId, titles);
    }
  }

  return cookbooks.map(({ recipes, ...cookbook }) =>
    toCookbookListItem(cookbook, recipes, titlesByCookbookId.get(cookbook.id) ?? []));
}

const RECIPE_TITLE_COLUMNS: ColumnSpec<{ cookbookId: string; title: string }> = {
  cookbookId: "string",
  title: "string",
};

/**
 * `/cookbooks` on D1: one batch of three statements, all filtered by the signed-in
 * user's cookbooks. A card's count, preview and search titles all skip entries whose
 * recipe was deleted.
 */
export async function readCookbookListFromD1(db: D1ReadDatabase, userId: string): Promise<CookbookListItem[]> {
  const userCookbookIds = `SELECT "id" FROM "Cookbook" WHERE "authorId" = ?`;
  const live = readableRecipeSqlForViewerId("live", userId);
  const liveShown = recipeNotHiddenSql("live", userId);
  const listed = readableRecipeSqlForViewerId("r", userId);
  const listedShown = recipeNotHiddenSql("r", userId);
  const [cookbookRows, previewRows, titleRows] = await d1ReadBatch(db, [
    [
      `SELECT ${selectColumns(COOKBOOK_COLUMNS, "c")},
         (SELECT COUNT(*) FROM "RecipeInCookbook" ric
          JOIN "Recipe" live ON live."id" = ric."recipeId" AND live."deletedAt" IS NULL AND ${live.sql} AND ${liveShown.sql}
          WHERE ric."cookbookId" = c."id") AS "recipeCount"
       FROM "Cookbook" c
       WHERE c."authorId" = ?
       ORDER BY c."updatedAt" DESC, c."id" DESC`,
      ...live.params,
      ...liveShown.params,
      userId,
    ],
    cookbookPreviewQuery(userId, userCookbookIds, userId),
    [
      `SELECT ric."cookbookId", r."title"
       FROM "RecipeInCookbook" ric
       JOIN "Recipe" r ON r."id" = ric."recipeId" AND r."deletedAt" IS NULL AND ${listed.sql} AND ${listedShown.sql}
       WHERE ric."cookbookId" IN (${userCookbookIds})
       ORDER BY ric."createdAt" ASC, ric."id" ASC`,
      ...listed.params,
      ...listedShown.params,
      userId,
    ],
  ]);

  const previews = cookbookPreviewsById(previewRows!);
  const titlesByCookbookId = new Map<string, string[]>();
  for (const row of titleRows!) {
    const { cookbookId, title } = mapModel(RECIPE_TITLE_COLUMNS, row);
    const titles = titlesByCookbookId.get(cookbookId) ?? [];
    titles.push(title);
    titlesByCookbookId.set(cookbookId, titles);
  }

  return cookbookRows!.map((row) => {
    const cookbook = mapModel(COOKBOOK_COLUMNS, row);
    return toCookbookListItem(
      { ...cookbook, _count: { recipes: d1Count(row.recipeCount, "recipeCount") } },
      previews.get(cookbook.id) ?? [],
      titlesByCookbookId.get(cookbook.id) ?? [],
    );
  });
}
