// Cook-mode timers: one per step with a duration, run and kept by HX's Timer and TimerTray
// under a timerId, so a timer carries on through moving between steps and a reload.

import { restoreTimer, type TimerState } from "~/lib/ouro/use-timer";

export interface CookTimerStepSource {
  stepNum: number;
  stepTitle?: string | null;
  duration?: number | null;
}

export interface CookTimer {
  stepNum: number;
  /** "Step 2 · Boil pasta", or "Step 2" for a step without a title. */
  label: string;
  /** The step's duration, in whole seconds. */
  duration: number;
  timerId: string;
  legacyStorageKey: string | null;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * Whose timers a recipe's are. A signed-in cook's are theirs alone, so another cook signed in on this browser neither
 * sees nor stops them, and they find them again when they sign back in. A cook whose progress stays in this browser
 * (signed out, or without cook-session sync) has the recipe's own. Each id is URI-encoded, so no two cooks or
 * recipes share a scope. A timer kept under the recipe's own scope is never a signed-in cook's.
 */
export function cookTimerScope(userId: string | null, recipeId: string): string {
  return userId === null ? recipeId : `user:${encodeURIComponent(userId)}:${encodeURIComponent(recipeId)}`;
}

/** The start of the timerId of every timer under `scope` (`cookTimerScope`): its steps' timers. */
export function cookTimerIdPrefix(scope: string): string {
  return `spoonjoy-cook-timer:${scope}:`;
}

/** Where HX's Timer keeps a timer with a timerId (app/lib/ouro/use-timer.ts). */
const HX_TIMER_STORAGE_PREFIX = "ouro-timer:";

/** Whether a localStorage key is a cook timer's, for a page that follows the timers other tabs change. */
export function isCookTimerStorageKey(key: string): boolean {
  return key.startsWith(`${HX_TIMER_STORAGE_PREFIX}spoonjoy-cook-timer:`);
}

/** One stored timer: when it reaches zero (null while paused), and when it did (null until then). */
export interface StoredCookTimer {
  endsAt: number | null;
  endedAt: number | null;
}

/**
 * The timers this browser has under `scope` by timerId, read from HX Timer's stored state, so a page without the
 * recipe's timers on it (the Kitchen) can still tell. One whose end passed while no page had it open has rung. Throws
 * where storage is blocked.
 */
export function storedCookTimers(scope: string, now: number): Map<string, StoredCookTimer> {
  const prefix = HX_TIMER_STORAGE_PREFIX + cookTimerIdPrefix(scope);
  const timers = new Map<string, StoredCookTimer>();
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key === null || !key.startsWith(prefix)) continue;
    let timer: Record<string, unknown> | null;
    try {
      timer = JSON.parse(window.localStorage.getItem(key) ?? "") as Record<string, unknown> | null;
    } catch {
      continue;
    }
    const timerId = key.slice(HX_TIMER_STORAGE_PREFIX.length);
    if (timer?.status === "running" && finite(timer.endsAt)) {
      timers.set(timerId, timer.endsAt > now ? { endsAt: timer.endsAt, endedAt: null } : { endsAt: null, endedAt: timer.endsAt });
    } else if (timer?.status === "paused") {
      timers.set(timerId, { endsAt: null, endedAt: null });
    } else if (timer?.status === "done" && finite(timer.endedAt)) {
      timers.set(timerId, { endsAt: null, endedAt: timer.endedAt });
    }
  }
  return timers;
}

/**
 * Seconds left on the soonest running timer of the recipe in this browser, or null when none
 * runs, for a page without the recipe's timers on it (the Kitchen's Cooking now strip).
 */
export function soonestRunningCookTimerSeconds(scope: string, now: number): number | null {
  let timers: Map<string, StoredCookTimer>;
  try {
    timers = storedCookTimers(scope, now);
  } catch {
    return null;
  }
  const ends = [...timers.values()].flatMap(({ endsAt }) => (endsAt === null ? [] : [endsAt]));
  return ends.length === 0 ? null : Math.ceil((Math.min(...ends) - now) / 1000);
}

/** Every step's timer, for the steps whose duration is positive, in step order. */
export function cookTimers(scope: string, steps: readonly CookTimerStepSource[], legacyRecipeId: string | null = scope): CookTimer[] {
  return steps.flatMap((step) => {
    const duration = Math.round((step.duration ?? 0) * 60);
    if (duration <= 0) return [];
    return [{
      stepNum: step.stepNum,
      label: step.stepTitle ? `Step ${step.stepNum} · ${step.stepTitle}` : `Step ${step.stepNum}`,
      duration,
      timerId: `${cookTimerIdPrefix(scope)}${step.stepNum}`,
      legacyStorageKey: legacyRecipeId === null ? null : `spoonjoy-cook-timers:v1:${legacyRecipeId}`,
    }];
  });
}

function legacyState(value: unknown): TimerState | null {
  if (typeof value !== "object" || value === null) return null;
  const timer = value as Record<string, unknown>;
  const duration = timer.durationSeconds;
  if (!finite(duration) || duration <= 0) return null;
  if (timer.status === "running" && finite(timer.endsAt)) return { status: "running", duration, endsAt: timer.endsAt };
  if (timer.status === "paused" && finite(timer.remainingMs) && timer.remainingMs >= 0) return { status: "paused", duration, remainingMs: timer.remainingMs };
  if (timer.status === "done" && finite(timer.endedAt)) return { status: "done", duration, endedAt: timer.endedAt };
  return null;
}

/** Transfers one legacy step without discarding other steps or unpersisted progress. */
export function restoreCookTimer(timer: CookTimer): boolean {
  const key = timer.legacyStorageKey;
  if (key === null) return true;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return false;
  }
  if (raw === null) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const records = parsed as Record<string, unknown>;
  const step = String(timer.stepNum);
  if (records[step] === undefined) return true;
  const state = legacyState(records[step]);
  if (!state || !restoreTimer(timer.timerId, state)) return false;
  const remaining = { ...records };
  delete remaining[step];
  try {
    // Another tab may have changed the legacy record while native storage was updated.
    if (window.localStorage.getItem(key) !== raw) return false;
    if (Object.keys(remaining).length > 0) window.localStorage.setItem(key, JSON.stringify(remaining));
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
