import { useState } from "react";
import { useFetcher } from "react-router";
import { RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";

/** The recipe page's action intent that saves a person's view. */
export const SAVE_RECIPE_VIEW_INTENT = "saveRecipeView";

/** The view as the save form posts it: each choice as "true" or "false". */
export function recipeViewFormData(view: RecipeViewChoices): Record<string, string> {
  return {
    intent: SAVE_RECIPE_VIEW_INTENT,
    ...Object.fromEntries(RECIPE_VIEW_CHOICES.map((choice) => [choice, String(view[choice])])),
  };
}

export type RecipeViewSaveStatus = "idle" | "saving" | "saved" | "failed";

interface SaveAnswer {
  success?: boolean;
  error?: string;
}

/** What the dialog says when Spoonjoy answered a save without keeping it, or didn't answer at all. */
export const NO_SAVE_ANSWER = "Your layout wasn't saved: Spoonjoy sent no answer to the save.";

/**
 * The view the recipe page and its printed page follow. A change applies at once; signed in, it is also saved for
 * every recipe, and the status says whether the server kept it.
 */
export function useRecipeView(saved: RecipeViewChoices, { canSave }: { canSave: boolean }) {
  const [view, setView] = useState(saved);
  const [asked, setAsked] = useState(false);
  const fetcher = useFetcher<SaveAnswer>({ key: "recipe-view" });
  const save = (next: RecipeViewChoices) => {
    fetcher.submit(recipeViewFormData(next), { method: "post" });
    setAsked(true);
  };
  const change = (next: RecipeViewChoices) => {
    setView(next);
    if (canSave) save(next);
  };
  let status: RecipeViewSaveStatus = "idle";
  if (asked) {
    if (fetcher.state !== "idle") status = "saving";
    else status = fetcher.data?.success === true ? "saved" : "failed";
  }
  const failure = status === "failed" ? fetcher.data?.error ?? NO_SAVE_ANSWER : null;
  return { view, change, retry: () => save(view), status, failure };
}
