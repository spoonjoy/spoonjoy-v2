// Plan to shopping list: puts what the planned meals need onto a shopping list. The list is a port, so Planning never
// reaches into the shopping list's storage; the shopping list scales each recipe and merges its ingredients. Each meal
// records the scale it went on the list at, so adding the week again adds only the meals not yet on it, after a reload
// or on another device as well. The list writes its ingredients and those records together, so neither is there without
// the other, and two people shopping for one week at the same moment add each meal once.
import { addDays, type LocalDate } from "../model/local-date";
import { scaleToList, type PlanEntry } from "../model/plan-entry";
import type { PlanScope, PlanSettings, PlanStore } from "./plan";

/** A planned meal that still needs `scale` of its recipe on the list, which takes it from being listed at `from` to `to`. */
export type MealToList = { entryId: string; recipeId: string; scale: number; from: number; to: number };

/** How many meals went on the list, and how many had a recipe that is gone. */
export type MealsListed = { meals: number; missing: number };

/**
 * `planned` is how many meals with a recipe the days hold, and `gone` how many of the meals the cook was shown they no
 * longer do. `missing` also counts a meal the cook was shown that is still planned but whose recipe is gone for good.
 */
export type DaysListed = MealsListed & { planned: number; gone: number };

export interface ShoppingListPort {
  /**
   * Puts each of `mealsLeft`'s recipes on the list at its scale, and records on this plan the scale each meal is now
   * listed at, all in one step. If a meal is no longer as `mealsLeft` read it when that step runs, nothing is written
   * and the list reads them again, so a meal someone else just listed isn't added twice. A meal whose recipe is gone
   * counts as missing and isn't recorded, since nothing of it went on the list.
   */
  addMeals(plan: PlanSettings, mealsLeft: () => Promise<MealToList[]>): Promise<MealsListed>;
}

export type DaysToShop = { from: LocalDate; to: LocalDate };

/**
 * Adds the meals planned from `days.from` to `days.to` (at most a week) that are not on the list yet, each at its
 * scale, or only what its scale grew by since it went on. `shown` is the ids of the meals the cook was looking at, so
 * the answer can count the ones another device has removed or moved to other days.
 */
export async function addPlannedMealsToList(store: PlanStore, list: ShoppingListPort, scope: PlanScope, days: DaysToShop, shown: readonly string[] = []): Promise<DaysListed> {
  if (days.to < days.from) throw new Error("The days to shop for must run from an earlier day to a later one.");
  if (days.to > addDays(days.from, 6)) throw new Error("Shop for a week at most.");
  const plan = await store.planFor(scope);
  // The list may read the meals again, and what it adds is what it read last, so the counts come from that read too.
  let meals: PlanEntry[] = [];
  const listed = await list.addMeals(plan, async () => {
    meals = await store.entriesBetween(plan, days.from, days.to);
    return meals.flatMap((meal) => {
      const scale = scaleToList(meal);
      // scaleToList is above 0 only for a recipe, so recipeId is set.
      return scale > 0 ? [{ entryId: meal.id, recipeId: meal.recipeId as string, scale, from: meal.listedScale, to: meal.scaleFactor }] : [];
    });
  });
  const now = new Map(meals.map((meal) => [meal.id, meal]));
  const seen = [...new Set(shown)];
  return {
    meals: listed.meals,
    // The page shows only meals with a recipe, so one without has lost it since: its cook deleted their account.
    missing: listed.missing + seen.filter((id) => now.get(id)?.recipeId === null).length,
    planned: meals.filter((meal) => meal.recipeId !== null).length,
    gone: seen.filter((id) => !now.has(id)).length,
  };
}
