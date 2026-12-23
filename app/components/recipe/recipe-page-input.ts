import { stepIngredients, stepOutputUses, type CookRecipe } from "~/components/cook/cook-controller";
import type { RecipePageInput } from "~/domains/cooking";

/** What the one-page recipe shows besides the steps a cook works through. */
export interface RecipePageAbout {
  servings: string | null;
  chefUsername: string | null;
  forkedFrom: RecipePageInput["forkedFrom"];
  webSource: string | null;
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
