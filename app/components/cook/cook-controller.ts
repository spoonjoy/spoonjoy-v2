import type { Ingredient, StepReference } from "~/components/recipe/IngredientList";
import type { CookTimer } from "~/lib/cook-timers";

export type { Ingredient, StepReference, CookTimer };

/** One step as cook mode shows it. */
export interface CookModeStep {
  id: string;
  stepNum: number;
  stepTitle: string | null;
  description: string;
  duration?: number | null;
}

/** The recipe a cook works through: its steps, and each step's checklist keyed by step id. */
export interface CookRecipe {
  id: string;
  title: string;
  steps: CookModeStep[];
  ingredientsByStep: Map<string, Ingredient[]>;
  stepOutputUsesByStep: Map<string, StepReference[]>;
}

/**
 * Everything `RecipeCookView` shows and every action a cook can take. The recipe page supplies one
 * backed by its URL, this browser and the cook's account (`useRouteCookController`); a page with no
 * account supplies one held in React state (`useLocalCookController`).
 */
export interface CookController {
  recipe: CookRecipe;
  checkedIngredientIds: ReadonlySet<string>;
  checkedStepOutputIds: ReadonlySet<string>;
  /** The step cook mode shows, always a valid index while the recipe has steps. */
  activeStepIndex: number;
  scaleFactor: number;
  /** Cook mode is open; never true for a recipe without steps. */
  cookMode: boolean;
  /** Every step's timer, for the steps with a duration. */
  timers: readonly CookTimer[];
  toggleIngredient(id: string): void;
  toggleStepOutput(id: string): void;
  setScale(value: number): void;
  goToStep(index: number): void;
  enterCookMode(): void;
  exitCookMode(): void;
  clearProgress(): void;
  /**
   * Ends this cook: nothing checked, back at the first step, cook mode closed. The scale stays, as it does for Clear
   * progress. A message offers Undo, which puts the checks and the step back.
   */
  finishCooking(): void;
  /** Call when a timer starts, stops or rings: starting one counts as cooking. Absent where nothing lists the cook. */
  noteTimers?(): void;
}

/** How far a cook can scale a recipe, and by how much each step of the scale moves. */
export const SCALE_RANGE = { min: 0.25, max: 50, step: 0.25 } as const;

const NO_INGREDIENTS: Ingredient[] = [];
const NO_STEP_OUTPUT_USES: StepReference[] = [];

export function stepIngredients(recipe: CookRecipe, stepId: string): Ingredient[] {
  return recipe.ingredientsByStep.get(stepId) ?? NO_INGREDIENTS;
}

export function stepOutputUses(recipe: CookRecipe, stepId: string): StepReference[] {
  return recipe.stepOutputUsesByStep.get(stepId) ?? NO_STEP_OUTPUT_USES;
}

/** Keeps a step index inside the recipe's steps (0 for a recipe without steps). */
export function clampStepIndex(index: number, stepCount: number): number {
  return Math.max(0, Math.min(stepCount - 1, index));
}

/** A copy of `ids` with `id` added, or removed when it was already there. */
export function toggledId(ids: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}
