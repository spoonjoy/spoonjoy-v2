// Cooking (core): cook mode, cook sessions, timers, cooking now, spoons and last-made.
// Its public surface: code outside this context imports only from "~/domains/cooking" (docs/domains.md).
export {
  DEFAULT_RECIPE_VIEW,
  INGREDIENTS_HIDDEN,
  miseEnPlaceLines,
  RECIPE_PAGE_MAX_NOTES,
  RECIPE_PAGE_PROGRAM,
  RECIPE_VIEW_CHOICE_LABELS,
  RECIPE_VIEW_CHOICES,
  recipePageData,
  type RecipePageData,
  type RecipePageInput,
  type RecipePageOptions,
  type RecipePageStep,
  type RecipeViewChoices,
} from "./model/recipe-page";
export { RECIPE_PAGE_CATALOG, recipePageText, recipePageTree, recipeViewFromStored, recipeViewRun } from "./adapters/recipe-page-surface";
