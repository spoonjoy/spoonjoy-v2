// A person's saved recipe view, one row per person in RecipeView: the recipe-page program's run, as JSON. On the
// Worker it reads and writes D1 directly, as the recipe page's other reads do; Prisma is the fallback where there is
// no binding (unit tests, scripts).
import type { PrismaClient } from "@prisma/client";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { d1ReadBatch } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { DEFAULT_RECIPE_VIEW, type RecipeViewChoices } from "../model/recipe-page";
import { recipeViewFromStored, storedRecipeView } from "./recipe-page-surface";

/** Where the view is kept: the request's D1 binding, or a Prisma client. */
export type RecipeViewDb = D1ReadDatabase | Pick<PrismaClient, "recipeView">;

function isD1(db: RecipeViewDb): db is D1ReadDatabase {
  return "prepare" in db;
}

/** D1's answer while the RecipeView migration hasn't reached it yet: the page reads the defaults then. */
function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table: RecipeView/i.test(error.message);
}

async function storedRun(db: RecipeViewDb, userId: string): Promise<unknown> {
  if (isD1(db)) {
    const [rows] = await d1ReadBatch(db, [['SELECT "run" FROM "RecipeView" WHERE "userId" = ? LIMIT 1', userId]]);
    return rows![0]?.run;
  }
  return (await db.recipeView.findUnique({ where: { userId }, select: { run: true } }))?.run;
}

/** The view this person saved, or the defaults: signed out, never saved, unreadable, or before the table exists. */
export async function readRecipeView(db: RecipeViewDb, userId: string | null | undefined): Promise<RecipeViewChoices> {
  if (!userId) return { ...DEFAULT_RECIPE_VIEW };
  try {
    const run = await storedRun(db, userId);
    return recipeViewFromStored(typeof run === "string" ? run : null);
  } catch (error) {
    if (isMissingTable(error)) return { ...DEFAULT_RECIPE_VIEW };
    throw error;
  }
}

/** Saves this person's view for every recipe, and answers with what is now saved. */
export async function saveRecipeView(db: RecipeViewDb, userId: string, choices: RecipeViewChoices): Promise<RecipeViewChoices> {
  const run = storedRecipeView(choices);
  // Saving the same run again is the same row, so a retry after a lost answer changes nothing more.
  await retryD1Write({ scope: "recipe_view.save" }, async () => {
    if (isD1(db)) {
      await d1WriteBatch(db, [[
        'INSERT INTO "RecipeView" ("userId", "run", "updatedAt") VALUES (?, ?, ?) ON CONFLICT ("userId") DO UPDATE SET "run" = excluded."run", "updatedAt" = excluded."updatedAt"',
        userId,
        run,
        d1Timestamp(new Date()),
      ]]);
    } else {
      await db.recipeView.upsert({ where: { userId }, create: { userId, run }, update: { run } });
    }
  });
  return recipeViewFromStored(run);
}