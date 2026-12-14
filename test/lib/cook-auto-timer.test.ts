import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CookRecipe } from "~/components/cook/cook-controller";
import {
  COOK_AUTO_START_DELAY_MS,
  type CookAutoStartMemory,
  startCompletedStepTimers,
  stepsCompletedByCheck,
  storedCookAutoStartMemory,
  useCookAutoStart,
} from "~/lib/cook/auto-timer";
import {
  clearCookProgressCache,
  cookAutoStartStorageKey,
  DEFAULT_COOK_PROGRESS,
  syncedCookProgressStorageKey,
  writeSyncedCookCache,
} from "~/lib/cook-session-sync";
import { cookTimers } from "~/lib/cook-timers";
import { contractCookRecipe } from "../components/cook/cook-auto-timer.contract";

// The contract's Lemon Herb Rice: step-rice (15 min; jasmine rice, chicken stock) and step-dressing (no duration; lemon).
const RECIPE: CookRecipe = contractCookRecipe();
const TIMERS = cookTimers("auto-timer-test", RECIPE.steps, null);
const RICE = ["ing-rice", "ing-stock"];

/** A cook's memory that lasts as long as the test. */
function memory(): CookAutoStartMemory {
  const stepIds = new Set<string>();
  return { cook: () => null, has: (stepId) => stepIds.has(stepId), add: (stepId) => void stepIds.add(stepId) };
}

/** Signed-in progress cached for `attemptId`, as the cook-session sync leaves it. */
function syncedAttempt(userId: string, attemptId: string) {
  writeSyncedCookCache(userId, RECIPE.id, {
    progress: DEFAULT_COOK_PROGRESS,
    server: { attemptId, revision: 1, progress: DEFAULT_COOK_PROGRESS },
  });
}

/** This browser's storage, still readable, refusing every write, as a full one does. */
function storageRefusingWrites() {
  const real = window.localStorage;
  const refuse = (): never => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  return vi.spyOn(window, "localStorage", "get").mockReturnValue({
    get length() {
      return real.length;
    },
    key: (index: number) => real.key(index),
    getItem: (key: string) => real.getItem(key),
    setItem: refuse,
    removeItem: refuse,
    clear: () => real.clear(),
  });
}

function stored(stepNum: number) {
  const timer = TIMERS.find((candidate) => candidate.stepNum === stepNum)!;
  return JSON.parse(window.localStorage.getItem(`ouro-timer:${timer.timerId}`) ?? "null");
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("stepsCompletedByCheck", () => {
  it("names a timed step only on the check that completes it", () => {
    expect(stepsCompletedByCheck(RECIPE, new Set(["ing-rice"]), new Set(RICE))).toEqual(["step-rice"]);
    expect(stepsCompletedByCheck(RECIPE, new Set(), new Set(["ing-rice"]))).toEqual([]);
    // Checking the lemon leaves the rice complete, as it already was.
    expect(stepsCompletedByCheck(RECIPE, new Set(RICE), new Set([...RICE, "ing-lemon"]))).toEqual([]);
  });

  it("never names a step without a duration or without ingredients", () => {
    expect(stepsCompletedByCheck(RECIPE, new Set(), new Set(["ing-lemon"]))).toEqual([]);
    const bare: CookRecipe = { ...RECIPE, steps: [{ id: "step-rest", stepNum: 3, stepTitle: "Rest", description: "Rest.", duration: 5 }] };
    expect(stepsCompletedByCheck(bare, new Set(), new Set(RICE))).toEqual([]);
  });
});

describe("startCompletedStepTimers", () => {
  it("starts a still-complete step's timer from now", () => {
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, memory());
    expect(stored(1)).toEqual({ status: "running", duration: 900, endsAt: 901_000 });
  });

  it("skips a step that lost a check, a step it wasn't asked for, and a step with no timer", () => {
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(["ing-rice"]), 1_000, memory());
    startCompletedStepTimers(RECIPE, TIMERS, [], new Set(RICE), 1_000, memory());
    startCompletedStepTimers(RECIPE, [], ["step-rice"], new Set(RICE), 1_000, memory());
    expect(stored(1)).toBeNull();
  });

  it("leaves alone a timer checks already started in this cook, even once it is gone", () => {
    const started = memory();
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, started);
    window.localStorage.clear();
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 5_000, started);
    expect(stored(1)).toBeNull();
    expect(started.has("step-rice")).toBe(true);
  });

  it("keeps a timer the step already has", () => {
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, memory());
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 5_000, memory());
    expect(stored(1)).toEqual({ status: "running", duration: 900, endsAt: 901_000 });
  });
});

describe("useCookAutoStart", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts nothing when the controller goes away during the pause", () => {
    const { result, unmount } = renderHook(() => useCookAutoStart(RECIPE, TIMERS, new Set(RICE), memory()));
    result.current.afterCheck(new Set(["ing-rice"]), new Set(RICE));
    unmount();
    vi.advanceTimersByTime(COOK_AUTO_START_DELAY_MS);
    expect(stored(1)).toBeNull();
  });

  it("starts nothing for a cook the page has moved on from during the pause, such as another account's", () => {
    const first = memory();
    const next = memory();
    const { result, rerender } = renderHook(
      ({ cook }: { cook: CookAutoStartMemory }) => useCookAutoStart(RECIPE, TIMERS, new Set(RICE), cook),
      { initialProps: { cook: first } },
    );
    result.current.afterCheck(new Set(["ing-rice"]), new Set(RICE));
    rerender({ cook: next });
    vi.advanceTimersByTime(COOK_AUTO_START_DELAY_MS);

    expect(stored(1)).toBeNull();
    expect(first.has("step-rice")).toBe(false);
    expect(next.has("step-rice")).toBe(false);
  });

  it("starts nothing once the signed-in cook's progress belongs to another server attempt", () => {
    syncedAttempt("user-1", "attempt-1");
    const cook = storedCookAutoStartMemory("user-1", RECIPE.id);
    const { result } = renderHook(() => useCookAutoStart(RECIPE, TIMERS, new Set(RICE), cook));
    result.current.afterCheck(new Set(["ing-rice"]), new Set(RICE));
    syncedAttempt("user-1", "attempt-2");
    vi.advanceTimersByTime(COOK_AUTO_START_DELAY_MS);

    expect(stored(1)).toBeNull();
    expect(cook.has("step-rice")).toBe(false);
  });

  it("starts the timer when the cook's first sync names its attempt during the pause", () => {
    const cook = storedCookAutoStartMemory("user-1", RECIPE.id);
    const { result } = renderHook(() => useCookAutoStart(RECIPE, TIMERS, new Set(RICE), cook));
    result.current.afterCheck(new Set(["ing-rice"]), new Set(RICE));
    syncedAttempt("user-1", "attempt-1");
    vi.advanceTimersByTime(COOK_AUTO_START_DELAY_MS);

    expect(stored(1)).toEqual({ status: "running", duration: 900, endsAt: 250 + 900_000 });
    expect(cook.has("step-rice")).toBe(true);
  });
});

describe("storedCookAutoStartMemory", () => {

  it("keeps each account's cook apart, signed out included, and a reload restores it", () => {
    storedCookAutoStartMemory("user-1", RECIPE.id).add("step-rice");

    expect(storedCookAutoStartMemory("user-1", RECIPE.id).has("step-rice")).toBe(true);
    expect(storedCookAutoStartMemory("user-2", RECIPE.id).has("step-rice")).toBe(false);
    expect(storedCookAutoStartMemory(null, RECIPE.id).has("step-rice")).toBe(false);
    expect(storedCookAutoStartMemory("user-1", "another-recipe").has("step-rice")).toBe(false);
  });

  it("reads a memory kept for another server attempt as another cook's", () => {
    syncedAttempt("user-1", "attempt-1");
    const cook = storedCookAutoStartMemory("user-1", RECIPE.id);
    cook.add("step-rice");
    cook.add("step-rice");
    expect(JSON.parse(window.localStorage.getItem(cookAutoStartStorageKey("user-1", RECIPE.id))!)).toEqual({
      version: 1, attemptId: "attempt-1", stepIds: ["step-rice"],
    });

    syncedAttempt("user-1", "attempt-2");
    expect(cook.has("step-rice")).toBe(false);
    cook.add("step-dressing");
    expect(cook.has("step-dressing")).toBe(true);
    expect(cook.has("step-rice")).toBe(false);
  });

  it("takes the attempt of a cook's first sync for what its checks started before it", () => {
    const cook = storedCookAutoStartMemory("user-1", RECIPE.id);
    cook.add("step-rice");
    syncedAttempt("user-1", "attempt-1");
    cook.add("step-dressing");

    expect(JSON.parse(window.localStorage.getItem(cookAutoStartStorageKey("user-1", RECIPE.id))!)).toEqual({
      version: 1, attemptId: "attempt-1", stepIds: ["step-rice", "step-dressing"],
    });
  });

  it("goes when the cook clears its progress, and with every cached cook at sign-out", () => {
    const cleared = storedCookAutoStartMemory(null, RECIPE.id);
    cleared.add("step-rice");
    cleared.clear();
    expect(cleared.has("step-rice")).toBe(false);
    expect(window.localStorage.getItem(cookAutoStartStorageKey(null, RECIPE.id))).toBeNull();

    storedCookAutoStartMemory(null, RECIPE.id).add("step-rice");
    storedCookAutoStartMemory("user-1", RECIPE.id).add("step-rice");
    clearCookProgressCache();
    expect(storedCookAutoStartMemory(null, RECIPE.id).has("step-rice")).toBe(false);
    expect(storedCookAutoStartMemory("user-1", RECIPE.id).has("step-rice")).toBe(false);
  });

  it("remembers a start for as long as the page when storage reads but cannot save it", () => {
    const storage = storageRefusingWrites();
    try {
      const cook = storedCookAutoStartMemory(null, RECIPE.id);
      cook.add("step-rice");
      expect(cook.has("step-rice")).toBe(true);
    } finally {
      storage.mockRestore();
    }
  });

  it("keeps a cleared cook cleared when storage reads but cannot remove what it saved", () => {
    const cook = storedCookAutoStartMemory(null, RECIPE.id);
    cook.add("step-rice");
    const storage = storageRefusingWrites();
    try {
      cook.clear();
      expect(cook.has("step-rice")).toBe(false);
      cook.add("step-dressing");
      expect(cook.has("step-dressing")).toBe(true);
      expect(cook.has("step-rice")).toBe(false);
    } finally {
      storage.mockRestore();
    }
    // Once storage saves again, the page's memory goes back to it.
    cook.add("step-rice");
    expect(storedCookAutoStartMemory(null, RECIPE.id).has("step-rice")).toBe(true);
    expect(storedCookAutoStartMemory(null, RECIPE.id).has("step-dressing")).toBe(true);
  });

  it("remembers for as long as the page when storage is unavailable", () => {
    const storage = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    try {
      const cook = storedCookAutoStartMemory("user-1", RECIPE.id);
      cook.add("step-rice");
      expect(cook.has("step-rice")).toBe(true);
      expect(storedCookAutoStartMemory("user-1", RECIPE.id).has("step-rice")).toBe(false);
    } finally {
      storage.mockRestore();
    }
  });

  it("starts empty from a stored memory or synced cache it cannot read", () => {
    const key = cookAutoStartStorageKey("user-1", RECIPE.id);
    window.localStorage.setItem(syncedCookProgressStorageKey("user-1", RECIPE.id), JSON.stringify({ version: 99 }));
    for (const value of ["null", "5", JSON.stringify({ version: 2, stepIds: ["step-rice"] }), JSON.stringify({ version: 1 })]) {
      window.localStorage.setItem(key, value);
      expect(storedCookAutoStartMemory("user-1", RECIPE.id).has("step-rice"), value).toBe(false);
    }
    window.localStorage.setItem(syncedCookProgressStorageKey("user-1", RECIPE.id), JSON.stringify({ version: 1, server: null }));
    window.localStorage.setItem(key, JSON.stringify({ version: 1, attemptId: 7, stepIds: ["step-rice", 3] }));
    expect(storedCookAutoStartMemory("user-1", RECIPE.id).has("step-rice")).toBe(true);
  });
});
