// The PlanStore on Prisma. The Worker uses it for everything but changes to entries: those take several statements here,
// which is only for a database with no D1 binding (unit tests, scripts), and one batch in d1-plan-store.server.ts.
// Type-only Prisma import, so this file is safe in any bundle.
// A cook's plan lives in MealPlan and PlanEntry, a household's in HouseholdPlan and HouseholdPlanEntry (migration 0052
// says why). Each method picks the tables by the plan's scope, so nothing above this adapter knows there are two.
import type { PrismaClient } from "@prisma/client";
import { readableRecipeWhere } from "~/domains/kitchen";
import { actingCookOf, type EntryPlace, type PlanScope, type PlanSettings, type PlanStore } from "../application/plan";
import type { MealToList } from "../application/plan-to-list";
import { compareEntries, type PlanEntry } from "../model/plan-entry";
import { ENTRY_SELECT, toEntry } from "./plan-entry-row";

type PlanDb = Pick<PrismaClient, "mealPlan" | "planEntry" | "householdPlan" | "householdPlanEntry" | "recipe" | "recipeSpoon">;

const PLAN_SELECT = { id: true, firstDayOfWeek: true, timeZone: true } as const;

export function isHousehold(plan: PlanSettings): boolean {
  return "household" in plan.scope;
}

/** The acting cook as a recipe reader, and whose recipes the scope offers: theirs and, on a household's plan, its cooks'. */
function readerOf(scope: PlanScope) {
  const id = actingCookOf(scope);
  const householdChefIds = "household" in scope ? (scope.householdChefIds ?? new Set<string>()) : new Set<string>();
  return { viewer: { id, householdChefIds }, authors: [id, ...householdChefIds] };
}

type EntryChange = Partial<Pick<PlanEntry, "date" | "mealType" | "position" | "listedScale">> & { deletedAt?: Date };

/** Changes a live entry of the plan, if it still says what `seen` does; answers how many rows that was. */
async function updateEntry(db: PlanDb, plan: PlanSettings, id: string, data: EntryChange, seen?: PlanEntry): Promise<number> {
  const said = seen && { date: seen.date, mealType: seen.mealType, title: seen.title, note: seen.note, scaleFactor: seen.scaleFactor };
  const where = { id, deletedAt: null, ...said };
  const { count } = isHousehold(plan)
    ? await db.householdPlanEntry.updateMany({ where: { ...where, householdPlanId: plan.id }, data })
    : await db.planEntry.updateMany({ where: { ...where, mealPlanId: plan.id }, data });
  return count;
}

/** Records the scale each meal is on a shopping list at, for a list written without a D1 binding. */
export async function prismaMarkListed(db: PlanDb, plan: PlanSettings, meals: readonly MealToList[]): Promise<void> {
  for (const { entryId, to } of meals) await updateEntry(db, plan, entryId, { listedScale: to });
}

export function prismaPlanStore(db: PlanDb): PlanStore {
  const live = async (plan: PlanSettings, where: { date: string | { gte: string; lte: string }; mealType?: string }) => {
    const rows = isHousehold(plan)
      ? await db.householdPlanEntry.findMany({ where: { householdPlanId: plan.id, deletedAt: null, ...where }, select: ENTRY_SELECT })
      : await db.planEntry.findMany({ where: { mealPlanId: plan.id, deletedAt: null, ...where }, select: ENTRY_SELECT });
    return rows.map(toEntry);
  };
  /** Numbers the meal's other entries around `index`, the place it answers, or the end. */
  const makeRoom = async (plan: PlanSettings, entryId: string, { date, mealType, index }: EntryPlace) => {
    const others = (await live(plan, { date, mealType })).filter(({ id }) => id !== entryId).sort(compareEntries);
    const place = Math.min(index ?? others.length, others.length);
    for (const [at, { id, position }] of others.entries()) {
      const next = at < place ? at : at + 1;
      if (position !== next) await updateEntry(db, plan, id, { position: next });
    }
    return place;
  };
  return {
    async planFor(scope) {
      // Not upsert: Prisma wraps one in a transaction, which D1 doesn't have.
      const read = async () => "cook" in scope
        ? await db.mealPlan.findUnique({ where: { ownerId: scope.cook }, select: PLAN_SELECT })
          ?? await db.mealPlan.create({ data: { ownerId: scope.cook }, select: PLAN_SELECT })
        : await db.householdPlan.findUnique({ where: { householdId: scope.household }, select: PLAN_SELECT })
          ?? await db.householdPlan.create({ data: { householdId: scope.household }, select: PLAN_SELECT });
      // Of two first uses at once, one is refused (P2002) by the plan the other just made, which it then reads.
      const plan = await read().catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== "P2002") throw error;
        return read();
      });
      return { ...plan, scope };
    },
    async setTimeZone(cookId, timeZone) {
      await db.mealPlan.update({ where: { ownerId: cookId }, data: { timeZone } });
    },
    async entriesBetween(plan, from, to) {
      return live(plan, { date: { gte: from, lte: to } });
    },
    async plannableRecipeTitle(scope, recipeId) {
      const { viewer } = readerOf(scope);
      const recipe = await db.recipe.findFirst({ where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(viewer) }, select: { title: true } });
      return recipe?.title ?? null;
    },
    async listPlannableRecipes(scope, limit) {
      const { viewer, authors } = readerOf(scope);
      return db.recipe.findMany({
        where: {
          deletedAt: null,
          ...readableRecipeWhere(viewer),
          AND: [{ OR: [{ chefId: { in: authors } }, { cookbooks: { some: { cookbook: { authorId: viewer.id } } } }, { savedBy: { some: { userId: viewer.id } } }] }],
        },
        select: { id: true, title: true },
        orderBy: [{ title: "asc" }, { id: "asc" }],
        take: limit,
      });
    },
    async findEntry(plan, entryId) {
      const row = isHousehold(plan)
        ? await db.householdPlanEntry.findFirst({ where: { id: entryId, householdPlanId: plan.id }, select: ENTRY_SELECT })
        : await db.planEntry.findFirst({ where: { id: entryId, mealPlanId: plan.id }, select: ENTRY_SELECT });
      return row ? { entry: toEntry(row), removed: row.deletedAt !== null } : null;
    },
    async insertEntry(plan, addedById, entry, index) {
      const taken = { where: { id: entry.id }, select: { id: true } };
      if (isHousehold(plan) ? await db.householdPlanEntry.findUnique(taken) : await db.planEntry.findUnique(taken)) return null;
      const position = await makeRoom(plan, entry.id, { ...entry, index });
      const { id, date, mealType, kind, recipeId, recipeTitle, title, note, scaleFactor } = entry;
      const fields = { id, addedById, date, mealType, position, kind, recipeId, recipeTitle, title, note, scaleFactor };
      try {
        if (isHousehold(plan)) await db.householdPlanEntry.create({ data: { ...fields, householdPlanId: plan.id } });
        else await db.planEntry.create({ data: { ...fields, mealPlanId: plan.id } });
      } catch (error) {
        // The id is the only unique key this sets, so the same add sent at the same moment took it first.
        if ((error as { code?: unknown }).code === "P2002") return null;
        throw error;
      }
      return position;
    },
    async removeEntry(plan, entryId, seen) {
      return (await updateEntry(db, plan, entryId, { deletedAt: new Date() }, seen)) > 0;
    },
    async moveEntry(plan, entryId, { date, mealType, index }, seen) {
      const position = await makeRoom(plan, entryId, { date, mealType, index });
      return (await updateEntry(db, plan, entryId, { date, mealType, position }, seen)) > 0 ? position : null;
    },

    async lastCooked(chefId, recipeIds) {
      const groups = await db.recipeSpoon.groupBy({
        by: ["recipeId"],
        where: { chefId, recipeId: { in: [...recipeIds] }, deletedAt: null },
        _max: { cookedAt: true },
      });
      // A group exists only for a recipe with a live cook, and cookedAt is never null, so _max always has one.
      return groups.map((group) => ({ recipeId: group.recipeId, cookedAt: group._max.cookedAt as Date }));
    },
  };
}
