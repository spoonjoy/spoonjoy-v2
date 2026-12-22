// A person's saved recipe view, one row per person in RecipeView: the recipe-page program's run, as JSON.
import type { PrismaClient } from "@prisma/client";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { DEFAULT_RECIPE_VIEW, type RecipeViewChoices } from "../model/recipe-page";
import { recipeViewFromStored, storedRecipeView } from "./recipe-page-surface";

type RecipeViewDb = Pick<PrismaClient, "recipeView">;

/** D1's answer while the RecipeView migration hasn't reached it yet: the page reads the defaults then. */
function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table: RecipeView/i.test(error.message);
}

/** The view this person saved, or the defaults: signed out, never saved, unreadable, or before the table exists. */
export async function readRecipeView(db: RecipeViewDb, userId: string | null | undefined): Promise<RecipeViewChoices> {
  if (!userId) return { ...DEFAULT_RECIPE_VIEW };
  try {
    const row = await db.recipeView.findUnique({ where: { userId }, select: { run: true } });
    return recipeViewFromStored(row?.run);
  } catch (error) {
    if (isMissingTable(error)) return { ...DEFAULT_RECIPE_VIEW };
    throw error;
  }
}

/** Saves this person's view for every recipe, and answers with what is now saved. */
export async function saveRecipeView(db: RecipeViewDb, userId: string, choices: RecipeViewChoices): Promise<RecipeViewChoices> {
  const run = storedRecipeView(choices);
  // An upsert of the same run is the same row, so a retry after a lost answer changes nothing more.
  const row = await retryD1Write({ scope: "recipe_view.save" }, () =>
    db.recipeView.upsert({ where: { userId }, create: { userId, run }, update: { run }, select: { run: true } }),
  );
  return recipeViewFromStored(row.run);
}
