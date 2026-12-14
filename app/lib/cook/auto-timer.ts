import { useEffect, useRef } from "react";
import type { CookRecipe, CookTimer } from "~/components/cook/cook-controller";
import { cookAutoStartStorageKey, readSyncedCookAttemptId } from "~/lib/cook-session-sync";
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
 * What a cook remembers about its automatic starts: the steps whose timers its checks started, or found already
 * started. It belongs to the cook, apart from the timers' own state, so a timer the cook cancels or dismisses leaves it
 * as it is.
 */
export interface CookAutoStartMemory {
  /**
   * The cook this memory belongs to now, where it can tell them apart (a signed-in cook's server attempt), else null.
   * A start chosen in one cook never happens in another.
   */
  cook(): string | null;
  /** Whether checks started, or found started, the step's timer in this cook. */
  has(stepId: string): boolean;
  /** Remembers that checks started, or found started, the step's timer in this cook. */
  add(stepId: string): void;
}

/**
 * Starts the timer of each of `stepIds` whose ingredients `checked` still all checks, unless checks already started it
 * in this cook: `memory` gains each step this call reaches. A step whose timer already has a state (the cook started
 * it, or it runs, is paused or ended) keeps it: HX's restoreTimer never replaces a stored timer.
 */
export function startCompletedStepTimers(
  recipe: CookRecipe,
  timers: readonly CookTimer[],
  stepIds: readonly string[],
  checked: ReadonlySet<string>,
  now: number,
  memory: CookAutoStartMemory,
): void {
  for (const step of recipe.steps) {
    if (!stepIds.includes(step.id) || !ingredientIds(recipe, step.id).every((id) => checked.has(id))) continue;
    const timer = timers.find((candidate) => candidate.stepNum === step.stepNum);
    if (!timer || memory.has(step.id)) continue;
    memory.add(step.id);
    restoreTimer(timer.timerId, { status: "running", duration: timer.duration, endsAt: now + timer.duration * 1000 });
  }
}

interface StoredAutoStarts {
  /** The server attempt the signed-in cook's progress belonged to when checks first started a timer, if known. */
  attemptId: string | null;
  stepIds: string[];
}

const AUTO_START_MEMORY_VERSION = 1;

function parseStoredAutoStarts(value: string | null): StoredAutoStarts | null {
  const parsed = JSON.parse(value ?? "null") as unknown;
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record["version"] !== AUTO_START_MEMORY_VERSION || !Array.isArray(record["stepIds"])) return null;
  return {
    attemptId: typeof record["attemptId"] === "string" ? record["attemptId"] : null,
    stepIds: record["stepIds"].filter((id): id is string => typeof id === "string"),
  };
}

/**
 * A route cook's memory, kept in this browser beside the cook's progress (under `cookAutoStartStorageKey`), so a
 * reload restores it with the cook and signing out clears it with the cook's cached progress. A signed-in cook's
 * memory names the server attempt its synced progress belonged to: once that progress belongs to another attempt, the
 * memory is another cook's and reads as empty. Without storage it lasts as long as the page.
 */
export function storedCookAutoStartMemory(userId: string | null, recipeId: string): CookAutoStartMemory & { clear(): void } {
  const key = cookAutoStartStorageKey(userId, recipeId);
  const currentAttempt = () => (userId === null ? null : readSyncedCookAttemptId(userId, recipeId));
  let unsaved: StoredAutoStarts | null = null;
  // A write storage refused (it is full, say) leaves it behind this page: until one saves, the page's copy is current.
  let storageBehind = false;

  const read = (): StoredAutoStarts => {
    let stored = unsaved;
    if (!storageBehind) {
      try {
        stored = parseStoredAutoStarts(window.localStorage.getItem(key));
      } catch {
        // Unavailable or unreadable storage: what this page remembers is all there is.
      }
    }
    const attemptId = currentAttempt();
    if (!stored || (stored.attemptId !== null && attemptId !== null && stored.attemptId !== attemptId)) {
      return { attemptId, stepIds: [] };
    }
    return stored;
  };

  const write = (next: StoredAutoStarts | null) => {
    unsaved = next;
    try {
      if (next) window.localStorage.setItem(key, JSON.stringify({ version: AUTO_START_MEMORY_VERSION, ...next }));
      else window.localStorage.removeItem(key);
      storageBehind = false;
    } catch {
      // Unavailable or full storage: the page still remembers it until it closes.
      storageBehind = true;
    }
  };

  return {
    cook: currentAttempt,
    has: (stepId) => read().stepIds.includes(stepId),
    add: (stepId) => {
      const stored = read();
      if (stored.stepIds.includes(stepId)) return;
      write({ attemptId: stored.attemptId ?? currentAttempt(), stepIds: [...stored.stepIds, stepId] });
    },
    clear: () => write(null),
  };
}

/** A cook controller's automatic step timers: what `useCookAutoStart` returns. */
export interface CookAutoStart {
  /**
   * Call with the checks before and after each check the cook makes (never with progress restored or synced from
   * elsewhere). A check that completes a timed step starts its timer after the pause, if the page is still on the same
   * cook then, the step is still fully checked, and checks have not started its timer before in this cook.
   */
  afterCheck(previous: ReadonlySet<string>, next: ReadonlySet<string>): void;
  /**
   * Call when the cook clears the recipe's progress, after clearing the memory: a start still waiting out its pause
   * belongs to the cook that was cleared, so it never happens.
   */
  startOver(): void;
}

/**
 * A cook controller's automatic step timers, as in the native app: checks start a step's timer at most once in a cook,
 * as `memory` remembers it, and the cook's own Start always starts it.
 */
export function useCookAutoStart(
  recipe: CookRecipe,
  timers: readonly CookTimer[],
  checked: ReadonlySet<string>,
  memory: CookAutoStartMemory,
): CookAutoStart {
  const latest = useRef({ checked, memory });
  useEffect(() => {
    latest.current = { checked, memory };
  }, [checked, memory]);
  const pending = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const handles = pending.current;
    return () => {
      for (const handle of handles) clearTimeout(handle);
      handles.clear();
    };
  }, []);

  return {
    afterCheck: (previous, next) => {
      const stepIds = stepsCompletedByCheck(recipe, previous, next);
      if (stepIds.length === 0) return;
      // The cook this check was made in: another account's, recipe's or server attempt's is not it.
      const cook = memory.cook();
      const handle = setTimeout(() => {
        pending.current.delete(handle);
        const now = latest.current;
        const nowCook = now.memory.cook();
        if (now.memory !== memory || (cook !== null && nowCook !== null && cook !== nowCook)) return;
        startCompletedStepTimers(recipe, timers, stepIds, now.checked, Date.now(), memory);
      }, COOK_AUTO_START_DELAY_MS);
      pending.current.add(handle);
    },
    startOver: () => {
      for (const handle of pending.current) clearTimeout(handle);
      pending.current.clear();
    },
  };
}
