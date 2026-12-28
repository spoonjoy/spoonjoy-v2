// Planned meals onto a list and the record on each meal that it is there, as one D1 batch, for the shopping lists that
// take them (the ShoppingListPort). The lists bring the statements that write their items; this holds the meals to what
// was read, records them, and reads again when another device got there first.
import { d1ReadBatch, type D1Query, type D1ReadDatabase } from "~/lib/d1-read.server";
import { D1WriteUnavailableError, retryD1Write } from "~/lib/d1-write-retry.server";
import { d1Guard, d1Timestamp, d1WriteBatch, LATER_UPDATED_AT, retryOnD1GuardFailure } from "~/lib/d1-write.server";
import type { PlanSettings } from "../application/plan";
import type { MealsListed, MealToList } from "../application/plan-to-list";
import { entryTableOf } from "./d1-plan-store.server";

const SCOPE = "plan.add_to_list";
const ATTEMPTS = 5;

export async function addMealsOnD1(
  db: D1ReadDatabase,
  plan: PlanSettings,
  mealsLeft: () => Promise<MealToList[]>,
  /** The statements that put the meals on the list, for the time they are sent at, and how many of their recipes are gone. */
  toList: (meals: readonly MealToList[]) => Promise<{ writes: (at: string) => D1Query[]; missing: number }>,
): Promise<MealsListed> {
  const { entries, planId } = entryTableOf(plan);
  return retryOnD1GuardFailure(
    async () => {
      const meals = await mealsLeft();
      if (meals.length === 0) return { meals: 0, missing: 0 };
      const { writes, missing } = await toList(meals);
      const batch = (at: string): D1Query[] => [
        ...meals.map(({ entryId, from, to }) => d1Guard(
          `EXISTS (SELECT 1 FROM ${entries} WHERE "id" = ? AND ${planId} = ? AND "deletedAt" IS NULL AND "listedScale" = ? AND "scaleFactor" = ?)`,
          entryId, plan.id, from, to,
        )),
        ...writes(at),
        ...meals.map(({ entryId, to }): D1Query => [`UPDATE ${entries} SET "listedScale" = ?, "updatedAt" = ${LATER_UPDATED_AT} WHERE "id" = ?`, to, at, entryId]),
      ];
      // After a lost answer, the meals say whether the batch went in: they are listed only together with the list's items.
      const applied = async () => {
        const found = await d1ReadBatch(db, meals.map(({ entryId, to }): D1Query => [`SELECT 1 FROM ${entries} WHERE "id" = ? AND "listedScale" = ?`, entryId, to]));
        return found.every((rows) => rows.length > 0) ? [] : null;
      };
      await retryD1Write({ scope: SCOPE, applied }, () => d1WriteBatch(db, batch(d1Timestamp(new Date()))));
      return { meals: meals.length - missing, missing };
    },
    () => {
      throw new D1WriteUnavailableError(SCOPE, new Error("The planned meals kept changing while they went on the list."));
    },
    ATTEMPTS,
  );
}
