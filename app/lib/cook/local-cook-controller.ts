import { useEffect, useMemo, useRef, useState } from "react";
import type { CookController, CookRecipe } from "~/components/cook/cook-controller";
import { clampStepIndex, toggledId } from "~/components/cook/cook-controller";
import { cookTimers } from "~/lib/cook-timers";
import { type CookAutoStartMemory, useCookAutoStart } from "~/lib/cook/auto-timer";
import { useFinishCooking } from "~/lib/cook/finish-cooking";

/** A cook's progress through one recipe, as a page without an account keeps it. */
export interface CookProgress {
  checkedIngredientIds: string[];
  checkedStepOutputIds: string[];
  activeStepIndex: number;
  scaleFactor: number;
  /** The steps whose timers this cook's checks started, so they never start them again. Missing in older progress. */
  autoStartedStepIds?: string[];
}

/** Where a local controller keeps progress between visits, such as the browser's storage. */
export interface CookProgressStorage {
  /** The saved progress for a recipe, or null when there is none. Never throws. */
  read(recipeId: string): CookProgress | null;
  /** Saves a recipe's progress. Never throws. */
  write(recipeId: string, progress: CookProgress): void;
}

/**
 * A cook controller held in React state, for pages without a signed-in cook. With no `storage`
 * no progress is kept and closing the page forgets it. With `storage`, saved progress is read once
 * the page has hydrated (so the server render and the first client render agree), and every
 * change after that is written back. Step timers are HX timers either way, kept under their
 * timerId so they carry on through a reload.
 */
export function useLocalCookController(recipe: CookRecipe, storage?: CookProgressStorage): CookController {
  const [checkedIngredientIds, setCheckedIngredientIds] = useState<ReadonlySet<string>>(() => new Set());
  const [checkedStepOutputIds, setCheckedStepOutputIds] = useState<ReadonlySet<string>>(() => new Set());
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [scaleFactor, setScaleFactor] = useState(1);
  const [cookModeOpen, setCookModeOpen] = useState(false);
  const [autoStartedStepIds, setAutoStartedStepIds] = useState<ReadonlySet<string>>(() => new Set());
  // Ahead of the next render, so a second start in the same pause sees the first.
  const autoStarted = useRef(autoStartedStepIds);
  // Set in the same update as the restored progress, so the first write saves what was read.
  const [restored, setRestored] = useState(false);
  const stepCount = recipe.steps.length;

  useEffect(() => {
    if (!storage) return;
    const saved = storage.read(recipe.id);
    if (saved) {
      setCheckedIngredientIds(new Set(saved.checkedIngredientIds));
      setCheckedStepOutputIds(new Set(saved.checkedStepOutputIds));
      // Saved against an older copy of the recipe, the step may no longer exist.
      setActiveStepIndex(clampStepIndex(saved.activeStepIndex, recipe.steps.length));
      setScaleFactor(saved.scaleFactor);
    }
    // What checks started belongs to the saved cook: with none saved, this is a new one.
    autoStarted.current = new Set(saved?.autoStartedStepIds ?? []);
    setAutoStartedStepIds(autoStarted.current);
    setRestored(true);
  }, [storage, recipe.id, recipe.steps.length]);

  useEffect(() => {
    // Before the restore, the state is still the empty server render's: never save that over it.
    if (!storage || !restored) return;
    storage.write(recipe.id, {
      checkedIngredientIds: [...checkedIngredientIds],
      checkedStepOutputIds: [...checkedStepOutputIds],
      activeStepIndex,
      scaleFactor,
      autoStartedStepIds: [...autoStartedStepIds],
    });
  }, [storage, restored, recipe.id, checkedIngredientIds, checkedStepOutputIds, activeStepIndex, scaleFactor, autoStartedStepIds]);

  const timers = useMemo(() => cookTimers(`local:${recipe.id}`, recipe.steps, null), [recipe.id, recipe.steps]);
  const autoStartMemory = useMemo<CookAutoStartMemory>(() => ({
    // Clear progress and a reload are this controller's only changes of cook, and both end what was waiting.
    cook: () => null,
    has: (stepId) => autoStarted.current.has(stepId),
    add: (stepId) => {
      autoStarted.current = new Set([...autoStarted.current, stepId]);
      setAutoStartedStepIds(autoStarted.current);
    },
  }), []);
  const autoStart = useCookAutoStart(recipe, timers, checkedIngredientIds, autoStartMemory);

  const clearProgress = () => {
    setCheckedIngredientIds(new Set());
    setCheckedStepOutputIds(new Set());
    autoStarted.current = new Set();
    setAutoStartedStepIds(autoStarted.current);
    autoStart.startOver();
  };

  const cooking = checkedIngredientIds.size + checkedStepOutputIds.size > 0 || activeStepIndex > 0;
  const finishCooking = useFinishCooking(recipe.id, cooking, () => {
    clearProgress();
    setActiveStepIndex(0);
    setCookModeOpen(false);
    return () => {
      setCheckedIngredientIds(checkedIngredientIds);
      setCheckedStepOutputIds(checkedStepOutputIds);
      setActiveStepIndex(activeStepIndex);
    };
  });

  return {
    recipe,
    checkedIngredientIds,
    checkedStepOutputIds,
    activeStepIndex: clampStepIndex(activeStepIndex, stepCount),
    scaleFactor,
    cookMode: cookModeOpen && stepCount > 0,
    timers,
    toggleIngredient: (id) => {
      const next = toggledId(checkedIngredientIds, id);
      setCheckedIngredientIds(next);
      autoStart.afterCheck(checkedIngredientIds, next);
    },
    toggleStepOutput: (id) => setCheckedStepOutputIds((current) => toggledId(current, id)),
    setScale: setScaleFactor,
    goToStep: (index) => setActiveStepIndex(clampStepIndex(index, stepCount)),
    enterCookMode: () => setCookModeOpen(true),
    exitCookMode: () => setCookModeOpen(false),
    clearProgress,
    finishCooking,
  };
}
