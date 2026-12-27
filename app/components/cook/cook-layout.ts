import type { RecipePageInput, RecipeViewChoices } from "~/domains/cooking";

/** The Print and layout choices the cook view follows on screen, with what they show. */
export interface CookLayout {
  view: RecipeViewChoices;
  /** The same recipe and notes the printed page reads. */
  page: Pick<RecipePageInput, "steps" | "nextTimeNotes">;
  /** Turns the ingredients back on, where both places that list them are off. */
  onShowIngredients: () => void;
}

/** What the layout shows of this recipe. Without a layout: each step's amounts, and nothing else. */
export function shownParts(layout: CookLayout | undefined) {
  if (!layout) return { stepAmounts: true, miseEnPlace: false, notes: false, largeText: false, ingredientsHidden: false };
  const { view, page } = layout;
  const hasIngredients = page.steps.some((step) => step.ingredients.length > 0);
  return {
    stepAmounts: view.stepAmounts,
    miseEnPlace: view.miseEnPlace && hasIngredients,
    notes: view.notes && page.nextTimeNotes.length > 0,
    largeText: view.largeText,
    ingredientsHidden: !view.miseEnPlace && !view.stepAmounts && hasIngredients,
  };
}
