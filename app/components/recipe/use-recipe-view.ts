import { useState } from "react";
import { useFetcher } from "react-router";
import { RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";

/** The recipe page's action intent that saves a person's view. */
export const SAVE_RECIPE_VIEW_INTENT = "saveRecipeView";

/** What the save form posts: each changed choice as "true" or "false". */
function recipeViewFormData(change: Partial<RecipeViewChoices>): Record<string, string> {
  return {
    intent: SAVE_RECIPE_VIEW_INTENT,
    ...Object.fromEntries(Object.entries(change).map(([choice, on]) => [choice, String(on)])),
  };
}

export type RecipeViewSaveStatus = "idle" | "saving" | "saved" | "failed";

interface SaveAnswer {
  success?: boolean;
  recipeView?: RecipeViewChoices;
  error?: string;
}

/** What the dialog says when Spoonjoy answered a save without keeping it, or didn't answer at all. */
export const NO_SAVE_ANSWER = "Your layout wasn't saved: Spoonjoy sent no answer to the save.";

/**
 * The view the recipe page and its printed page follow. A change applies at once; signed in, it is also saved for
 * every recipe, and the status says whether the server kept it. Only what the cook changed here is sent, so a tab left
 * open doesn't put back what they have since changed on another device.
 */
export function useRecipeView(saved: RecipeViewChoices, { canSave }: { canSave: boolean }) {
  const [chosen, setChosen] = useState(saved);
  const [unsaved, setUnsaved] = useState<Partial<RecipeViewChoices>>({});
  // The answer that was already here when the last save was sent, so it isn't read as that save's own.
  const [sent, setSent] = useState<{ before: SaveAnswer | undefined } | null>(null);
  const fetcher = useFetcher<SaveAnswer>({ key: "recipe-view" });
  const save = (change: Partial<RecipeViewChoices>) => {
    fetcher.submit(recipeViewFormData(change), { method: "post" });
    setUnsaved(change);
    setSent({ before: fetcher.data });
  };
  let status: RecipeViewSaveStatus = "idle";
  if (sent) {
    if (fetcher.state !== "idle" || fetcher.data === sent.before) status = "saving";
    else status = fetcher.data!.success === true ? "saved" : "failed";
  }
  // Once saved, the page follows what is kept, which has the changes the cook made on other devices too.
  const view = (status === "saved" ? fetcher.data?.recipeView : null) ?? chosen;
  const change = (next: RecipeViewChoices) => {
    setChosen(next);
    if (!canSave) return;
    const changed = Object.fromEntries(RECIPE_VIEW_CHOICES.flatMap((choice) => (next[choice] === view[choice] ? [] : [[choice, next[choice]]])));
    // A save still on its way, or one that failed, goes along with this one.
    save(status === "saved" ? changed : { ...unsaved, ...changed });
  };
  const failure = status === "failed" ? fetcher.data?.error ?? NO_SAVE_ANSWER : null;
  return { view, change, retry: () => save(unsaved), status, failure };
}
