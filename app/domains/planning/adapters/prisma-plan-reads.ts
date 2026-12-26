// What a client that keeps its own copy of a cook's plan, or a household's, reads: when each entry last changed, and entries with their
// recipe's title, cover and state as the cook may see them now. Type-only Prisma import, so this file is safe in any bundle.
import type { PrismaClient, RecipeCover } from "@prisma/client";
import { canRead, type RecipeViewer } from "~/domains/kitchen";
import type { PlanSettings } from "../application/plan";
import type { LocalDate } from "../model/local-date";
import { compareEntries, type PlanEntry } from "../model/plan-entry";
import { ENTRY_SELECT, toEntry } from "./plan-entry-row";
import { isHousehold } from "./prisma-plan-store";

/** `deleted`: its cook deleted it. `unavailable`: its cook no longer shares it with this one. */
export type PlannedRecipeState = "available" | "deleted" | "unavailable";

export type PlannedRecipe = {
  /** Null once the recipe's row is gone, with its cook's account. */
  id: string | null;
  /** The recipe's title now, or the one it was planned with when this cook can't open it. */
  title: string;
  state: PlannedRecipeState;
  /** What its cover is worked out from; null when this cook can't open it. */
  cover: { id: string; title: string; activeCoverId: string | null; activeCoverVariant: string | null; coverMode: string; activeCover: RecipeCover | null } | null;
};

export type PlanEntryDetails = {
  entry: PlanEntry;
  removed: boolean;
  /** Null for a note. */
  recipe: PlannedRecipe | null;
  /** Null once that cook's account is gone. */
  addedBy: { id: string; username: string } | null;
  changedAt: Date;
};

export type PlanEntryChange = { id: string; changedAt: Date };

type PlanReadDb = Pick<PrismaClient, "planEntry" | "householdPlanEntry">;

const DETAIL_SELECT = {
  ...ENTRY_SELECT,
  updatedAt: true,
  addedBy: { select: { id: true, username: true } },
  recipe: {
    select: {
      id: true, title: true, deletedAt: true, visibility: true, chefId: true, updatedAt: true,
      activeCoverId: true, activeCoverVariant: true, coverMode: true, activeCover: true,
    },
  },
} as const;

// A recipe's new name, cover or visibility changes the entries that use it. A removed entry shows none of them.
function changedAtOf(row: { updatedAt: Date; deletedAt: Date | null; recipe: { updatedAt: Date } | null }): Date {
  return !row.deletedAt && row.recipe && row.recipe.updatedAt > row.updatedAt ? row.recipe.updatedAt : row.updatedAt;
}

export function prismaPlanReads(db: PlanReadDb) {
  return {
    /** When each entry the plan ever had last changed, removed ones included, oldest change first. */
    async changes(plan: PlanSettings): Promise<PlanEntryChange[]> {
      const what = {
        select: { id: true, updatedAt: true, deletedAt: true, recipe: { select: { updatedAt: true } } },
        orderBy: { id: "asc" },
      } as const;
      const rows = isHousehold(plan)
        ? await db.householdPlanEntry.findMany({ where: { householdPlanId: plan.id }, ...what })
        : await db.planEntry.findMany({ where: { mealPlanId: plan.id }, ...what });
      // The sort is stable, so entries that changed at the same moment stay in id order.
      return rows.map((row) => ({ id: row.id, changedAt: changedAtOf(row) })).sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime());
    },
    /** The live entries from one day to another, both included, or the entries with these ids, removed ones included. */
    async entries(plan: PlanSettings, viewer: RecipeViewer, which: { from: LocalDate; to: LocalDate } | { ids: string[] }): Promise<PlanEntryDetails[]> {
      const some = "ids" in which ? { id: { in: which.ids } } : { deletedAt: null, date: { gte: which.from, lte: which.to } };
      const rows = isHousehold(plan)
        ? await db.householdPlanEntry.findMany({ where: { householdPlanId: plan.id, ...some }, select: DETAIL_SELECT })
        : await db.planEntry.findMany({ where: { mealPlanId: plan.id, ...some }, select: DETAIL_SELECT });
      return rows
        .map(({ recipe, addedBy, ...row }): PlanEntryDetails => {
          const entry = toEntry(row);
          const readable = recipe && !recipe.deletedAt && canRead(viewer, recipe) ? recipe : null;
          return {
            entry,
            removed: row.deletedAt !== null,
            recipe: entry.kind === "recipe"
              ? {
                  id: entry.recipeId,
                  // Every planned recipe keeps the title it was planned with.
                  title: readable?.title ?? (entry.recipeTitle as string),
                  state: readable ? "available" : !recipe || recipe.deletedAt ? "deleted" : "unavailable",
                  cover: readable,
                }
              : null,
            addedBy,
            changedAt: changedAtOf({ ...row, recipe }),
          };
        })
        .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || compareEntries(a.entry, b.entry));
    },
  };
}
