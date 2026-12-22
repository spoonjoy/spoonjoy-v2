import { useMemo } from "react";
import { FluidSurface } from "~/components/ouro/fluid-surface/fluid-surface";
import { stepIngredients, stepOutputUses, type CookRecipe } from "~/components/cook/cook-controller";
import { useUnitSystem } from "~/components/recipe/use-unit-system";
import {
  RECIPE_PAGE_CATALOG,
  RECIPE_PAGE_PROGRAM,
  recipePageData,
  recipeViewRun,
  type RecipePageInput,
  type RecipeViewChoices,
} from "~/domains/cooking";
import type { Obj } from "~/lib/ouro/a2ui-core";
import { cn } from "~/lib/ouro/cn";

/** What the one-page recipe shows besides the steps a cook works through. */
export interface RecipePageAbout {
  servings: string | null;
  chefUsername: string | null;
  forkedFrom: RecipePageInput["forkedFrom"];
  nextTimeNotes: readonly string[];
  source: string;
}

/** The recipe the cook view holds, as the recipe-page program reads it. */
export function recipePageInput(recipe: CookRecipe, about: RecipePageAbout): RecipePageInput {
  return {
    title: recipe.title,
    ...about,
    steps: recipe.steps.map((step) => ({
      stepNum: step.stepNum,
      title: step.stepTitle,
      description: step.description,
      duration: step.duration ?? null,
      ingredients: stepIngredients(recipe, step.id).map(({ quantity, unit, name }) => ({ quantity, unit, name })),
      usesSteps: stepOutputUses(recipe, step.id).map(({ stepNumber, stepTitle }) => ({ stepNum: stepNumber, title: stepTitle })),
    })),
  };
}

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
      <FluidSurface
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
    <div className="sj-recipe-print-page" data-testid="recipe-print-page">
      <RecipePageSurface {...props} />
    </div>
  );
}
