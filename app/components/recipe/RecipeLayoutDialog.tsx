import { Printer } from "lucide-react";
import { useState } from "react";
import { useFetcher } from "react-router";
import { Button } from "~/components/ouro/button/button";
import { Checkbox } from "~/components/ouro/checkbox/checkbox";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Fieldset } from "~/components/ouro/field/fieldset";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { RECIPE_VIEW_CHOICE_LABELS, RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";
import { RecipePageSurface, type RecipePageSurfaceProps } from "~/components/recipe/RecipePrintPage";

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

export interface RecipeLayoutDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: RecipeViewChoices;
  onViewChange: (next: RecipeViewChoices) => void;
  status: RecipeViewSaveStatus;
  /** Why the last save failed, as the server said it; null unless it failed. */
  failure: string | null;
  onRetry: () => void;
  /** Where signing in leads back here, for a reader who isn't signed in; null when signed in. */
  signInHref: string | null;
  /** The recipe the preview shows. */
  page: Omit<RecipePageSurfaceProps, "view" | "className">;
}

function SaveStatus({ status, failure, onRetry, signInHref }: Pick<RecipeLayoutDialogProps, "status" | "failure" | "onRetry" | "signInHref">) {
  if (signInHref) {
    return (
      <Text tone="muted" size="sm">
        These choices apply to this visit. <Link href={signInHref}>Sign in to keep this layout</Link>
      </Text>
    );
  }
  if (status === "saving") return <Text tone="muted" size="sm">Saving…</Text>;
  if (status === "saved") return <Text tone="muted" size="sm">Saved for every recipe</Text>;
  if (status === "failed") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Text size="sm">{failure} It still applies on this page.</Text>
        <Button variant="outline" tone="secondary" onClick={onRetry}>Retry</Button>
      </div>
    );
  }
  return <Text tone="muted" size="sm">Your layout is kept for every recipe you cook or print.</Text>;
}

/**
 * Print and layout: the four choices the recipe page and its printed page follow, a preview of the page as it prints,
 * and Print. The same sheet opens from the recipe's menu and from cook mode.
 */
export function RecipeLayoutDialog({ open, onOpenChange, view, onViewChange, status, failure, onRetry, signInHref, page }: RecipeLayoutDialogProps) {
  return (
    <Dialog
      title="Print and layout"
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      footer={
        <Button onClick={() => window.print()}>
          <Printer aria-hidden="true" />
          Print
        </Button>
      }
    >
      <div className="space-y-5" data-testid="recipe-layout">
        <Fieldset legend="Show">
          {RECIPE_VIEW_CHOICES.map((choice) => (
            <Checkbox
              key={choice}
              label={RECIPE_VIEW_CHOICE_LABELS[choice]}
              checked={view[choice]}
              onCheckedChange={(checked) => onViewChange({ ...view, [choice]: checked })}
            />
          ))}
        </Fieldset>
        <div role="status" aria-live="polite" data-testid="recipe-layout-status">
          <SaveStatus status={status} failure={failure} onRetry={onRetry} signInHref={signInHref} />
        </div>
        <div>
          <Text tone="muted" size="sm" className="mb-2">Preview</Text>
          {/* A picture of the printed page: what it says is the recipe the page already shows, so it is hidden from
              assistive technology rather than read twice. */}
          <div aria-hidden="true" className="max-h-[50vh] overflow-auto rounded-ouro-md sj-recipe-paper border border-[var(--sj-border)] p-4">
            <RecipePageSurface {...page} view={view} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
