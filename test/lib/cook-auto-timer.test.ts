import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CookRecipe } from "~/components/cook/cook-controller";
import { COOK_AUTO_START_DELAY_MS, startCompletedStepTimers, stepsCompletedByCheck, useCookAutoStart } from "~/lib/cook/auto-timer";
import { cookTimers } from "~/lib/cook-timers";
import { contractCookRecipe } from "../components/cook/cook-auto-timer.contract";

// The contract's Lemon Herb Rice: step-rice (15 min; jasmine rice, chicken stock) and step-dressing (no duration; lemon).
const RECIPE: CookRecipe = contractCookRecipe();
const TIMERS = cookTimers("auto-timer-test", RECIPE.steps, null);
const RICE = ["ing-rice", "ing-stock"];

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
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, new Set());
    expect(stored(1)).toEqual({ status: "running", duration: 900, endsAt: 901_000 });
  });

  it("skips a step that lost a check, a step it wasn't asked for, and a step with no timer", () => {
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(["ing-rice"]), 1_000, new Set());
    startCompletedStepTimers(RECIPE, TIMERS, [], new Set(RICE), 1_000, new Set());
    startCompletedStepTimers(RECIPE, [], ["step-rice"], new Set(RICE), 1_000, new Set());
    expect(stored(1)).toBeNull();
  });

  it("leaves alone a timer checks already started in this cook, even once it is gone", () => {
    const started = new Set<string>();
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, started);
    window.localStorage.clear();
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 5_000, started);
    expect(stored(1)).toBeNull();
  });

  it("keeps a timer the step already has", () => {
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 1_000, new Set());
    startCompletedStepTimers(RECIPE, TIMERS, ["step-rice"], new Set(RICE), 5_000, new Set());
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
    const { result, unmount } = renderHook(() => useCookAutoStart(RECIPE, TIMERS, new Set(RICE)));
    result.current.afterCheck(new Set(["ing-rice"]), new Set(RICE));
    unmount();
    vi.advanceTimersByTime(COOK_AUTO_START_DELAY_MS);
    expect(stored(1)).toBeNull();
  });
});
