import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CookController, CookRecipe } from "~/components/cook/cook-controller";
import type { RecipeDetailLoaderData } from "~/hooks/use-route-cook-controller";
import { resetTimer, restoreTimer } from "~/lib/ouro/use-timer";
import contract from "../../fixtures/native-contracts/cook-auto-timer.json";

/**
 * The cook auto-timer contract (test/fixtures/native-contracts/cook-auto-timer.json): when checking off ingredients
 * starts a step's timer by itself. spoonjoy-apple runs the same file against its own cook code, so a cook gets the
 * same outcome from the same checks on the web and in the app. Every `CookController` passes it unchanged.
 */
type ContractEvent =
  | { at: number; check: string }
  | { at: number; uncheck: string }
  | { at: number; start: string }
  | { at: number; cancel: string }
  | { at: number; dismiss: string }
  | { at: number; clearProgress: true }
  | { at: number; reopen: true }
  | { at: number; expect: { running: Record<string, number> } };

interface ContractScenario {
  name: string;
  checked: string[];
  events: ContractEvent[];
}

const SCENARIOS = contract.scenarios as unknown as ContractScenario[];
/** The clock at a scenario's time 0. */
const START = Date.UTC(2026, 0, 1);

/**
 * How one controller cooks the contract's recipe: `checked` is the progress it restores, not checks the cook made. The
 * harness's storage outlives the controller, so a controller made again from it restores the same cook, as a reload
 * does.
 */
export interface CookAutoTimerHarness {
  useController(): CookController;
  wrapper?: (props: { children: ReactNode }) => ReactNode;
}

/** The contract's recipe as cook mode's recipe. */
export function contractCookRecipe(): CookRecipe {
  const { recipe } = contract;
  return {
    id: recipe.id,
    title: recipe.title,
    steps: recipe.steps.map(({ id, stepNum, stepTitle, description, duration }) => ({ id, stepNum, stepTitle, description, duration })),
    ingredientsByStep: new Map(recipe.steps.map((step) => [
      step.id,
      step.ingredients.map(({ id, name, quantity, unit }) => ({ id, name, quantity, unit })),
    ])),
    stepOutputUsesByStep: new Map(recipe.steps.map((step) => [step.id, []])),
  };
}

/** The recipe loader's data with the contract's recipe in place of `base`'s. */
export function contractLoaderData(base: RecipeDetailLoaderData): RecipeDetailLoaderData {
  const { recipe } = contract;
  const updatedAt = new Date(START).toISOString();
  const steps = recipe.steps.map((step) => ({
    id: step.id,
    recipeId: recipe.id,
    stepNum: step.stepNum,
    stepTitle: step.stepTitle,
    description: step.description,
    duration: step.duration,
    updatedAt,
    ingredients: step.ingredients.map((ingredient) => ({
      id: ingredient.id,
      recipeId: recipe.id,
      stepNum: step.stepNum,
      quantity: ingredient.quantity,
      unitId: `unit-${ingredient.unit}`,
      ingredientRefId: `ref-${ingredient.name}`,
      updatedAt,
      unit: { id: `unit-${ingredient.unit}`, name: ingredient.unit, updatedAt },
      ingredientRef: { id: `ref-${ingredient.name}`, name: ingredient.name, updatedAt },
    })),
    usingSteps: [],
  }));
  return { ...base, recipe: { ...base.recipe, id: recipe.id, title: recipe.title, steps } } as unknown as RecipeDetailLoaderData;
}

/** The HX timer of the contract step `stepId`. */
function stepTimer(controller: CookController, stepId: string) {
  const step = controller.recipe.steps.find((candidate) => candidate.id === stepId)!;
  return controller.timers.find((candidate) => candidate.stepNum === step.stepNum)!;
}

/** Each step whose HX timer runs now, with the scenario time it started. A timer whose end has passed has finished. */
function running(controller: CookController): Record<string, number> {
  const result: Record<string, number> = {};
  for (const step of controller.recipe.steps) {
    const timer = controller.timers.find((candidate) => candidate.stepNum === step.stepNum);
    const stored = timer ? JSON.parse(window.localStorage.getItem(`ouro-timer:${timer.timerId}`) ?? "null") : null;
    if (timer && stored?.status === "running" && stored.endsAt > Date.now()) result[step.id] = stored.endsAt - timer.duration * 1000 - START;
  }
  return result;
}

export function describeCookAutoTimer(name: string, makeHarness: (checked: string[]) => CookAutoTimerHarness) {
  describe(`cook auto-timer contract: ${name}`, () => {
    beforeEach(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(START);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("pauses as long as the contract says", () => {
      expect(contract.pauseMs).toBe(250);
    });

    for (const scenario of SCENARIOS) {
      it(scenario.name, async () => {
        const harness = makeHarness(scenario.checked);
        let view = renderHook(() => harness.useController(), { wrapper: harness.wrapper });
        await act(async () => undefined);
        expect([...view.result.current.checkedIngredientIds].sort()).toEqual([...scenario.checked].sort());

        let now = 0;
        for (const event of scenario.events) {
          if (event.at > now) {
            await act(async () => {
              vi.advanceTimersByTime(event.at - now);
            });
            now = event.at;
          }
          if ("check" in event) {
            expect(view.result.current.checkedIngredientIds.has(event.check)).toBe(false);
            await act(async () => view.result.current.toggleIngredient(event.check));
          } else if ("uncheck" in event) {
            expect(view.result.current.checkedIngredientIds.has(event.uncheck)).toBe(true);
            await act(async () => view.result.current.toggleIngredient(event.uncheck));
          } else if ("start" in event) {
            const timer = stepTimer(view.result.current, event.start);
            // What the step's Timer stores when the cook presses its Start.
            await act(async () => {
              restoreTimer(timer.timerId, { status: "running", duration: timer.duration, endsAt: Date.now() + timer.duration * 1000 });
            });
          } else if ("cancel" in event || "dismiss" in event) {
            // The step's Timer forgets its state when the cook presses its Cancel, or its Dismiss once it has ended.
            const timer = stepTimer(view.result.current, "cancel" in event ? event.cancel : event.dismiss);
            await act(async () => {
              resetTimer(timer.timerId);
            });
          } else if ("clearProgress" in event) {
            await act(async () => view.result.current.clearProgress());
          } else if ("reopen" in event) {
            // A reload: this controller goes, with anything it was waiting on, and a new one restores the cook.
            const checked = [...view.result.current.checkedIngredientIds].sort();
            view.unmount();
            view = renderHook(() => harness.useController(), { wrapper: harness.wrapper });
            await act(async () => undefined);
            expect([...view.result.current.checkedIngredientIds].sort(), "checks restored by the reload").toEqual(checked);
          } else {
            expect(running(view.result.current), `running timers at ${event.at} ms`).toEqual(event.expect.running);
          }
        }
      });
    }
  });
}
