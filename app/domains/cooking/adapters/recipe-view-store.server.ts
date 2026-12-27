// A person's saved recipe view, one row per person in RecipeView: the recipe-page program's run, as JSON. On the
// Worker it reads and writes D1 directly, as the recipe page's other reads do; Prisma is the fallback where there is
// no binding (unit tests, scripts).
import type { PrismaClient } from "@prisma/client";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { d1DateTime, d1ReadBatch } from "~/lib/d1-read.server";
import { d1Guard, d1Timestamp, d1WriteBatch, retryOnD1GuardFailure } from "~/lib/d1-write.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { DEFAULT_RECIPE_VIEW, RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "../model/recipe-page";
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

async function storedView(db: RecipeViewDb, userId: string): Promise<{ run: string; updatedAt: Date } | null> {
  if (!isD1(db)) return db.recipeView.findUnique({ where: { userId }, select: { run: true, updatedAt: true } });
  const [rows] = await d1ReadBatch(db, [['SELECT "run", "updatedAt" FROM "RecipeView" WHERE "userId" = ? LIMIT 1', userId]]);
  const row = rows![0];
  return row ? { run: String(row.run), updatedAt: d1DateTime(row.updatedAt, "updatedAt") } : null;
}

/** The view this person saved, or the defaults: signed out, never saved, unreadable, or before the table exists. */
export async function readRecipeView(db: RecipeViewDb, userId: string | null | undefined): Promise<RecipeViewChoices> {
  return userId ? (await readSavedRecipeView(db, userId)).choices : { ...DEFAULT_RECIPE_VIEW };
}

/** A person's view, and when they last saved it: null when they never have. */
export interface SavedRecipeView {
  choices: RecipeViewChoices;
  updatedAt: Date | null;
}

export async function readSavedRecipeView(db: RecipeViewDb, userId: string): Promise<SavedRecipeView> {
  try {
    const stored = await storedView(db, userId);
    return { choices: recipeViewFromStored(stored?.run), updatedAt: stored?.updatedAt ?? null };
  } catch (error) {
    if (isMissingTable(error)) return { choices: { ...DEFAULT_RECIPE_VIEW }, updatedAt: null };
    throw error;
  }
}

const SAVE_VIEW = `INSERT INTO "RecipeView" ("userId", "run", "updatedAt") VALUES (?, ?, ?)
  ON CONFLICT ("userId") DO UPDATE SET "run" = excluded."run", "updatedAt" = excluded."updatedAt"`;

/** Saves this person's view for every recipe, and answers with what is now saved. */
export async function saveRecipeView(db: RecipeViewDb, userId: string, choices: RecipeViewChoices): Promise<RecipeViewChoices> {
  const run = storedRecipeView(choices);
  // Saving the same run again is the same row, so a retry after a lost answer changes nothing more.
  await retryD1Write({ scope: "recipe_view.save" }, async () => {
    if (isD1(db)) await d1WriteBatch(db, [[SAVE_VIEW, userId, run, d1Timestamp(new Date())]]);
    else await db.recipeView.upsert({ where: { userId }, create: { userId, run }, update: { run } });
  });
  return recipeViewFromStored(run);
}

/**
 * Changes some of this person's choices and leaves the rest as they are saved now, so two devices changing different
 * ones both keep theirs. `allows` sees the view the change would land on. When it says no, or the view keeps changing
 * under the write, nothing is written: `applied` is false and the view is the one that stands. A change that is already
 * so is applied, and writes nothing.
 */
export async function changeRecipeView(
  db: D1ReadDatabase,
  userId: string,
  change: Partial<RecipeViewChoices>,
  allows: (saved: SavedRecipeView) => Promise<boolean> = async () => true,
): Promise<{ applied: boolean; view: SavedRecipeView }> {
  const attempt = async () => {
    const stored = await storedView(db, userId);
    const saved = { choices: recipeViewFromStored(stored?.run), updatedAt: stored?.updatedAt ?? null };
    const choices = { ...saved.choices, ...change };
    if (RECIPE_VIEW_CHOICES.every((name) => choices[name] === saved.choices[name])) return { applied: true, view: saved };
    if (!(await allows(saved))) return { applied: false, view: saved };
    const updatedAt = new Date();
    await d1WriteBatch(db, [
      d1Guard('(SELECT "run" FROM "RecipeView" WHERE "userId" = ?) IS ?', userId, stored?.run ?? null),
      [SAVE_VIEW, userId, storedRecipeView(choices), d1Timestamp(updatedAt)],
    ]);
    return { applied: true, view: { choices, updatedAt } };
  };
  const changed = await retryD1Write({ scope: "recipe_view.change" }, () => retryOnD1GuardFailure<Awaited<ReturnType<typeof attempt>> | null>(attempt, () => null));
  return changed ?? { applied: false, view: await readSavedRecipeView(db, userId) };
}
