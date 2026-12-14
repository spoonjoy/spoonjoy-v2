import { useEffect, useRef } from "react";
import type { CookRecipe, CookTimer } from "~/components/cook/cook-controller";
import { restoreTimer } from "~/lib/ouro/use-timer";

/** The pause between the check that completes a step and its timer starting, so the tick lands first. */
export const COOK_AUTO_START_DELAY_MS = 250;

function ingredientIds(recipe: CookRecipe, stepId: string): string[] {
  return (recipe.ingredientsByStep.get(stepId) ?? []).map((ingredient) => ingredient.id);
}

/**
 * The steps a cook's change of checks completes: each step with a duration and ingredients whose every ingredient
 * `next` checks and `previous` did not.
 */
export function stepsCompletedByCheck(recipe: CookRecipe, previous: ReadonlySet<string>, next: ReadonlySet<string>): string[] {
  return recipe.steps.filter((step) => {
    const ids = ingredientIds(recipe, step.id);
    return (step.duration ?? 0) > 0 && ids.length > 0 && ids.every((id) => next.has(id)) && !ids.every((id) => previous.has(id));
  }).map((step) => step.id);
}

/**
 * Starts the timer of each of `stepIds` whose ingredients `checked` still all checks, unless checks already started it
 * in this cook: `started` holds the timerIds they started or found started, and gains each one this call reaches. A
 * step whose timer already has a state (the cook started it, or it runs, is paused or ended) keeps it: HX's
 * restoreTimer never replaces a stored timer.
 */
export function startCompletedStepTimers(
  recipe: CookRecipe,
  timers: readonly CookTimer[],
  stepIds: readonly string[],
  checked: ReadonlySet<string>,
  now: number,
  started: Set<string>,
): void {
  for (const step of recipe.steps) {
    if (!stepIds.includes(step.id) || !ingredientIds(recipe, step.id).every((id) => checked.has(id))) continue;
    const timer = timers.find((candidate) => candidate.stepNum === step.stepNum);
    if (!timer || started.has(timer.timerId)) continue;
    started.add(timer.timerId);
    restoreTimer(timer.timerId, { status: "running", duration: timer.duration, endsAt: now + timer.duration * 1000 });
  }
}

/** A cook controller's automatic step timers: what `useCookAutoStart` returns. */
export interface CookAutoStart {
  /**
   * Call with the checks before and after each check the cook makes (never with progress restored or synced from
   * elsewhere). A check that completes a timed step starts its timer after the pause, if the step is still fully
   * checked then and checks have not started its timer before in this cook.
   */
  afterCheck(previous: ReadonlySet<string>, next: ReadonlySet<string>): void;
  /** Call when the cook clears the recipe's progress: a new cook, whose checks start each step's timer once again. */
  startOver(): void;
}

/**
 * A cook controller's automatic step timers, as in the native app: checks start a step's timer at most once in a cook,
 * and the cook's own Start always starts it.
 */
export function useCookAutoStart(
  recipe: CookRecipe,
  timers: readonly CookTimer[],
  checked: ReadonlySet<string>,
): CookAutoStart {
  const latest = useRef(checked);
  useEffect(() => {
    latest.current = checked;
  }, [checked]);
  const pending = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const handles = pending.current;
    return () => {
      for (const handle of handles) clearTimeout(handle);
      handles.clear();
    };
  }, []);

  const started = useRef(new Set<string>());

  return {
    afterCheck: (previous, next) => {
      const stepIds = stepsCompletedByCheck(recipe, previous, next);
      if (stepIds.length === 0) return;
      const handle = setTimeout(() => {
        pending.current.delete(handle);
        startCompletedStepTimers(recipe, timers, stepIds, latest.current, Date.now(), started.current);
      }, COOK_AUTO_START_DELAY_MS);
      pending.current.add(handle);
    },
    startOver: () => started.current.clear(),
  };
}
