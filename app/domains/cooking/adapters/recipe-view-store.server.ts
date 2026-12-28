// A person's saved recipe view, one row per person in RecipeView: the recipe-page program's run, as JSON, with when
// they made each choice. On the
// Worker it reads and writes D1 directly, as the recipe page's other reads do; Prisma is the fallback where there is
// no binding (unit tests, scripts).
import type { PrismaClient } from "@prisma/client";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { d1DateTime, d1ReadBatch } from "~/lib/d1-read.server";
import { d1Guard, d1Timestamp, d1WriteBatch, retryOnD1GuardFailure } from "~/lib/d1-write.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { DEFAULT_RECIPE_VIEW, RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "../model/recipe-page";
import { recipeViewFromStored, recipeViewRun } from "./recipe-page-surface";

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
  if (!userId) return { ...DEFAULT_RECIPE_VIEW };
  try {
    return recipeViewFromStored((await storedView(db, userId))?.run);
  } catch (error) {
    if (isMissingTable(error)) return { ...DEFAULT_RECIPE_VIEW };
    throw error;
  }
}

/**
 * When the person made each choice, in milliseconds, kept beside the run as `chosenAt`. A row saved before the times
 * were kept says only when it was saved, and with no row nothing was ever chosen.
 */
function chosenTimes(stored: { run: string; updatedAt: Date } | null): Record<keyof RecipeViewChoices, number> {
  let kept: Record<string, unknown> = {};
  try {
    kept = JSON.parse(stored?.run ?? "{}").chosenAt ?? {};
  } catch {
    // An unreadable run is read as the defaults, and so are its times.
  }
  const otherwise = stored?.updatedAt.getTime() ?? 0;
  return Object.fromEntries(
    RECIPE_VIEW_CHOICES.map((name) => [name, typeof kept[name] === "number" ? kept[name] : otherwise]),
  ) as Record<keyof RecipeViewChoices, number>;
}

/**
 * How much newer a saved choice must be to stand against one that arrives after it. Two changes made on one device
 * right after each other can take different times to arrive, and then the one sent last is the one to keep.
 */
const ARRIVAL_SLACK_MS = 5_000;

/**
 * Saves some of a person's choices, for every recipe, and answers with all of them as they now stand; the ones left
 * out stay as saved. A device that was offline says how long ago the person chose, and its choice is kept unless the
 * saved one is newer, so the last choice the person made stands whichever device reports first. Null when other
 * changes landed under every try, and nothing was saved.
 */
export async function saveRecipeView(
  db: RecipeViewDb,
  userId: string,
  change: Partial<RecipeViewChoices>,
  msAgo = 0,
): Promise<RecipeViewChoices | null> {
  const made = Date.now() - msAgo;
  const save = async () => {
    const stored = await storedView(db, userId);
    const choices = recipeViewFromStored(stored?.run);
    const chosenAt = chosenTimes(stored);
    let changed = false;
    for (const name of RECIPE_VIEW_CHOICES) {
      const value = change[name];
      const newer = made - chosenAt[name];
      if (value === undefined || newer < -ARRIVAL_SLACK_MS || (value === choices[name] && newer <= ARRIVAL_SLACK_MS)) continue;
      choices[name] = value;
      chosenAt[name] = Math.max(made, chosenAt[name]);
      changed = true;
    }
    // Sent again after a lost answer, a change is already saved, and there is nothing to write.
    if (!changed) return choices;
    const run = JSON.stringify({ ...recipeViewRun(choices), chosenAt });
    if (isD1(db)) {
      await d1WriteBatch(db, [
        d1Guard('(SELECT "run" FROM "RecipeView" WHERE "userId" = ?) IS ?', userId, stored?.run ?? null),
        [
          'INSERT INTO "RecipeView" ("userId", "run", "updatedAt") VALUES (?, ?, ?) ON CONFLICT ("userId") DO UPDATE SET "run" = excluded."run", "updatedAt" = excluded."updatedAt"',
          userId,
          run,
          d1Timestamp(new Date()),
        ],
      ]);
    } else {
      await db.recipeView.upsert({ where: { userId }, create: { userId, run }, update: { run } });
    }
    return choices;
  };
  return retryD1Write({ scope: "recipe_view.save" }, () => retryOnD1GuardFailure<RecipeViewChoices | null>(save, () => null));
}
