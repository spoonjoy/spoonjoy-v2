import { useMemo } from "react";
import { FluidSurface } from "~/components/ouro/fluid-surface/fluid-surface";
import { useUnitSystem } from "~/components/recipe/use-unit-system";
import {
  RECIPE_PAGE_CATALOG,
  RECIPE_PAGE_PROGRAM,
  RECIPE_VIEW_CHOICES,
  recipePageData,
  recipeViewRun,
  type RecipePageInput,
  type RecipeViewChoices,
} from "~/domains/cooking";
import type { Obj } from "~/lib/ouro/a2ui-core";
import { cn } from "~/lib/ouro/cn";

/* istanbul ignore next -- @preserve FluidSurface requires both handlers, and nothing on the page can be pressed */
const ignore = () => {};
const atZero = () => 0;

export interface RecipePageSurfaceProps {
  input: RecipePageInput;
  view: RecipeViewChoices;
  scale: number;
  className?: string;
}

/**
 * The one-page recipe: the recipe-page program drawn by HX's FluidSurface, for this view, at the cook's scale and
 * units. Nothing on it acts, so it needs no handlers.
 */
export function RecipePageSurface({ input, view, scale, className }: RecipePageSurfaceProps) {
  const { system } = useUnitSystem();
  const data = useMemo(() => recipePageData(input, { scale, unitSystem: system }), [input, scale, system]);
  const run = useMemo(() => recipeViewRun(view), [view]);
  return (
    <div className={cn("sj-recipe-page", view.largeText && "sj-recipe-page--large", className)}>
      {/* FluidSurface reads `run` only where it starts, so a changed view starts it afresh. */}
      <FluidSurface
        key={RECIPE_VIEW_CHOICES.map((choice) => `${choice}:${view[choice]}`).join(",")}
        catalog={RECIPE_PAGE_CATALOG}
        program={RECIPE_PAGE_PROGRAM}
        data={data as unknown as Obj}
        run={run}
        onPress={ignore}
        onHandoff={ignore}
        now={atZero}
      />
    </div>
  );
}

/**
 * The page as it prints: hidden on screen, and in print media the only thing printed (app/styles/tailwind.css), from
 * the recipe page and from cook mode alike.
 */
export function RecipePrintPage(props: RecipePageSurfaceProps) {
  return (
    // A copy of what the page already says, for paper: print CSS hides it on screen, and it is hidden from assistive
    // technology so it is never read twice.
    <div aria-hidden="true" className="sj-recipe-print-page" data-testid="recipe-print-page">
      <RecipePageSurface {...props} />
    </div>
  );
}
