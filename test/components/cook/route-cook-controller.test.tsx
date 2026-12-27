import { act, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COOK_TAB_STORAGE_KEY, readCookTab, writeCookTab } from "~/lib/cook-tab";
import { COOKING_NOW_LOCAL_STORAGE_KEY, readLocalCookingNow } from "~/lib/cooking-now";
import { useLocation } from "react-router";
import { RecipeCookView } from "~/components/cook/RecipeCookView";
import { CookTimerTray } from "~/components/recipe/CookTimers";
import { Toaster } from "~/components/ouro/toast/toaster";
import {
  getCookProgressStorageKey,
  toCookRecipe,
  useRouteCookController,
  type RecipeDetailLoaderData,
} from "~/hooks/use-route-cook-controller";
import { readTimerCooks } from "~/lib/cook/timer-cook";
import { resetTimer, restoreTimer } from "~/lib/ouro/use-timer";
import type { CookController } from "~/components/cook/cook-controller";
import { writeSyncedCookCache, type CookProgressValue } from "~/lib/cook-session-sync";
import { createTestRoutesStub } from "../../utils";
import loaderFixture from "../../fixtures/cook/recipe-detail-loader.json";
import { contractLoaderData, describeCookAutoTimer } from "./cook-auto-timer.contract";
import { describeCookView } from "./recipe-cook-view.contract";

// Recorded from the real recipe loader (loadRecipeDetail) for a signed-out visitor.
const LOADER_DATA = loaderFixture as RecipeDetailLoaderData;
const RECIPE_PATH = `/recipes/${LOADER_DATA.recipe.id}`;

function inRecipeRoute(view: ReactElement, entry = RECIPE_PATH): ReactElement {
  const Stub = createTestRoutesStub([{ path: "/recipes/:id", Component: () => view }]);
  return <Stub initialEntries={[entry]} />;
}

function RouteCookView({ loaderData = LOADER_DATA }: { loaderData?: RecipeDetailLoaderData }) {
  return <RecipeCookView controller={useRouteCookController(loaderData)} />;
}

// A closed page keeps sending a signed-in cook's unsaved progress for up to 10 s, which outlives a test's own
// fake server. Those late sends fail here instead of going out to a real address.
beforeAll(() => {
  globalThis.fetch = async () => {
    throw new TypeError("offline");
  };
});

beforeEach(() => {
  window.localStorage.clear();
  // Each test is a new tab: it keeps no tab state from the last.
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describeCookView("route controller", () => ({
  useController: () => useRouteCookController(LOADER_DATA),
  wrap: (view) => inRecipeRoute(view),
}));

describeCookAutoTimer("route controller", (checked) => {
  const loaderData = contractLoaderData(LOADER_DATA);
  if (checked.length > 0) {
    window.localStorage.setItem(getCookProgressStorageKey(loaderData.recipe.id), JSON.stringify({
      version: 1,
      activeStepIndex: 0,
      activeStepId: null,
      scaleFactor: 1,
      checkedIngredientIds: checked,
      checkedStepOutputIds: [],
      updatedAt: new Date().toISOString(),
    }));
  }
  return {
    useController: () => useRouteCookController(loaderData),
    wrapper: ({ children }) => inRecipeRoute(<>{children}</>, `/recipes/${loaderData.recipe.id}`),
  };
});

describe("toCookRecipe", () => {
  it("turns the loader's recipe into the cook view's recipe", () => {
    const recipe = toCookRecipe(LOADER_DATA.recipe);
    const [rinse, simmer, fluff] = LOADER_DATA.recipe.steps;

    expect(recipe.id).toBe("fixture-lemon-rice");
    expect(recipe.title).toBe("Lemon Herb Rice");
    expect(recipe.steps).toEqual([
      { id: rinse.id, stepNum: 1, stepTitle: "Rinse the rice", description: "Rinse until the water runs clear.", duration: null },
      { id: simmer.id, stepNum: 2, stepTitle: "Simmer", description: "Cover and simmer gently.", duration: 15 },
      { id: fluff.id, stepNum: 3, stepTitle: "Fluff", description: "Fluff with a fork and fold in the zest.", duration: null },
    ]);
    expect(recipe.ingredientsByStep.get(rinse.id)).toEqual([
      expect.objectContaining({ id: rinse.ingredients[0].id, quantity: 2, unit: "cup", name: "jasmine rice" }),
    ]);
    expect(recipe.ingredientsByStep.get(rinse.id)?.[0].iconKey).toEqual(expect.any(String));
    expect(recipe.stepOutputUsesByStep.get(rinse.id)).toEqual([]);
    expect(recipe.stepOutputUsesByStep.get(simmer.id)).toEqual([
      { id: simmer.usingSteps![0].id, stepNumber: 1, stepTitle: "Rinse the rice" },
    ]);
  });

  it("reads a step without step-output uses as having none", () => {
    const [step] = LOADER_DATA.recipe.steps;
    const recipe = toCookRecipe({ ...LOADER_DATA.recipe, steps: [{ ...step, usingSteps: undefined }] });

    expect(recipe.stepOutputUsesByStep.get(step.id)).toEqual([]);
  });
});

describe("useRouteCookController", () => {
  function wrapper({ children }: { children: ReactNode }) {
    return inRecipeRoute(<>{children}</>);
  }

  it("keeps the step inside the recipe", async () => {
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });

    await act(async () => result.current.goToStep(8));
    expect(result.current.activeStepIndex).toBe(2);
    await act(async () => result.current.goToStep(-1));
    expect(result.current.activeStepIndex).toBe(0);
  });

  it("opens cook mode from a #cook link at the saved step", async () => {
    window.localStorage.setItem(getCookProgressStorageKey(LOADER_DATA.recipe.id), JSON.stringify({
      version: 1,
      activeStepIndex: 1,
      activeStepId: LOADER_DATA.recipe.steps[1].id,
      scaleFactor: 2,
      checkedIngredientIds: [],
      checkedStepOutputIds: [],
      updatedAt: "2026-10-18T00:00:00.000Z",
    }));
    render(inRecipeRoute(<RouteCookView />, `${RECIPE_PATH}#cook`));

    const panel = await screen.findByTestId("cook-mode-panel");
    expect(within(panel).getAllByText("Step 2 of 3")[0]).toBeInTheDocument();
    expect(within(panel).getByRole("textbox", { name: "Scale" })).toHaveValue("2");
  });

  it("server-renders with no progress, hydrates without a mismatch, then restores saved progress", async () => {
    const [rinse] = LOADER_DATA.recipe.steps;
    window.localStorage.setItem(getCookProgressStorageKey(LOADER_DATA.recipe.id), JSON.stringify({
      version: 1,
      activeStepIndex: 0,
      activeStepId: rinse.id,
      scaleFactor: 1,
      checkedIngredientIds: [rinse.ingredients[0].id],
      checkedStepOutputIds: [],
      updatedAt: "2026-10-18T00:00:00.000Z",
    }));
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    let root: Root | undefined;
    try {
      container.innerHTML = renderToString(inRecipeRoute(<RouteCookView />));
      document.body.appendChild(container);
      expect(within(container).getByRole("checkbox", { name: "jasmine rice" })).toHaveAttribute("aria-checked", "false");

      const recoverableErrors: unknown[] = [];
      await act(async () => {
        root = hydrateRoot(container, inRecipeRoute(<RouteCookView />), {
          onRecoverableError: (error) => {
            recoverableErrors.push(error);
          },
        });
      });

      expect(recoverableErrors).toEqual([]);
      expect(within(container).getByRole("checkbox", { name: "jasmine rice" })).toHaveAttribute("aria-checked", "true");
    } finally {
      act(() => root?.unmount());
      container.remove();
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  });
});

describe("each tab's own cooking state", () => {
  const [rinse, simmer, fluff] = LOADER_DATA.recipe.steps;

  function wrapper({ children }: { children: ReactNode }) {
    return inRecipeRoute(<>{children}</>);
  }

  function saveSharedStep(index: number) {
    window.localStorage.setItem(getCookProgressStorageKey(LOADER_DATA.recipe.id), JSON.stringify({
      version: 1,
      activeStepIndex: index,
      activeStepId: LOADER_DATA.recipe.steps[index].id,
      scaleFactor: 1,
      checkedIngredientIds: [],
      checkedStepOutputIds: [],
      updatedAt: "2026-10-18T00:00:00.000Z",
    }));
  }

  it("comes back to this tab's step, not the one another tab saved last", async () => {
    saveSharedStep(2);
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "read", activeStepIndex: 0, activeStepId: simmer.id });
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });

    await act(async () => undefined);
    expect(result.current.activeStepIndex).toBe(1);
    expect(result.current.resumeStepNum).toBe(2);
  });

  it("follows the shared step in a tab that has none, and offers no scroll on the first step", async () => {
    saveSharedStep(2);
    writeCookTab({ recipeId: "another-recipe", mode: "read", activeStepIndex: 1, activeStepId: null });
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(result.current.activeStepIndex).toBe(2);
    expect(result.current.resumeStepNum).toBe(3);

    window.localStorage.clear();
    window.sessionStorage.clear();
    const fresh = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(fresh.result.current.resumeStepNum).toBeNull();
  });

  it("records this tab's recipe, mode and step as they change", async () => {
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(readCookTab(LOADER_DATA.recipe.id)).toEqual({ recipeId: LOADER_DATA.recipe.id, mode: "read", activeStepIndex: 0, activeStepId: rinse.id });

    await act(async () => result.current.goToStep(2));
    await act(async () => result.current.enterCookMode());
    expect(readCookTab(LOADER_DATA.recipe.id)).toEqual({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 2, activeStepId: fluff.id });
  });

  it("reopens cook mode when this tab left the recipe with it open", async () => {
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 1, activeStepId: simmer.id });
    let hash = "";
    function Probe() {
      hash = useLocation().hash;
      return null;
    }
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), {
      wrapper: ({ children }) => inRecipeRoute(<>{children}<Probe /></>),
    });

    await act(async () => undefined);
    expect(hash).toBe("#cook");
    expect(result.current.cookMode).toBe(true);
    expect(result.current.activeStepIndex).toBe(1);
  });

  it("leaves a #cook page as it is when this tab was cooking", async () => {
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 0, activeStepId: null });
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), {
      wrapper: ({ children }) => inRecipeRoute(<>{children}</>, `${RECIPE_PATH}#cook`),
    });
    await act(async () => undefined);
    expect(result.current.cookMode).toBe(true);
    expect(window.sessionStorage.getItem(COOK_TAB_STORAGE_KEY)).toContain('"mode":"cook"');
  });

  it("does not reopen cook mode for a recipe without steps", async () => {
    const empty = { ...LOADER_DATA, recipe: { ...LOADER_DATA.recipe, steps: [] } };
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 0, activeStepId: null });
    const { result } = renderHook(() => useRouteCookController(empty), { wrapper });
    await act(async () => undefined);
    expect(result.current.cookMode).toBe(false);
  });

  it("keeps a signed-out cook's Cooking now list in this browser", async () => {
    const { result } = renderHook(
      () => useRouteCookController(LOADER_DATA, { coverImageUrl: "/photos/rice.jpg" }),
      { wrapper },
    );
    await act(async () => undefined);
    expect(window.localStorage.getItem(COOKING_NOW_LOCAL_STORAGE_KEY)).not.toBeNull();
    expect(readLocalCookingNow()).toEqual([]);

    await act(async () => result.current.toggleIngredient(rinse.ingredients[0].id));
    expect(readLocalCookingNow()).toEqual([expect.objectContaining({
      recipe: { id: LOADER_DATA.recipe.id, title: "Lemon Herb Rice", coverImageUrl: "/photos/rice.jpg", href: RECIPE_PATH },
      checkedCount: 1,
      stepCount: 3,
    })]);
  });

  it("leaves a signed-in cook's list to the account, and never lets another device move this tab's step", async () => {
    const userId = "user-1";
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "read", activeStepIndex: 0, activeStepId: rinse.id });
    const progress = { activeStepIndex: 2, activeStepId: fluff.id, scaleFactor: 2, checkedIngredientIds: [rinse.ingredients[0].id], checkedStepOutputIds: [] };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      state: { attemptId: "11111111-1111-4111-8111-111111111111", revision: 3, progress },
    })));
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: userId }), { wrapper });
      await vi.waitFor(() => expect(result.current.scaleFactor).toBe(2));

      expect(result.current.checkedIngredientIds.has(rinse.ingredients[0].id)).toBe(true);
      expect(result.current.activeStepIndex).toBe(0);
      expect(window.localStorage.getItem(COOKING_NOW_LOCAL_STORAGE_KEY)).toBeNull();
      unmount();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it.each([
    { when: "with something checked", mode: "read", checked: [rinse.ingredients[0].id], step: 0 },
    { when: "in cook mode with something checked", mode: "cook", checked: [rinse.ingredients[0].id], step: 0 },
    { when: "with nothing checked", mode: "read", checked: [], step: 0 },
    // Nothing says whether the other device finished or only turned back, and someone is reading this step.
    { when: "in cook mode with nothing checked", mode: "cook", checked: [], step: 2 },
  ] as const)("a cook finished on another device leaves a tab $when at step $step", async ({ mode, checked, step }) => {
    const attemptId = "11111111-1111-4111-8111-111111111111";
    const cooking = { activeStepIndex: 2, activeStepId: fluff.id, scaleFactor: 1, checkedIngredientIds: [...checked], checkedStepOutputIds: [] };
    const finished = { ...cooking, activeStepIndex: 0, activeStepId: rinse.id, checkedIngredientIds: [] };
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode, activeStepIndex: 2, activeStepId: fluff.id });
    // Its timer rang here before the cook was finished there.
    window.localStorage.setItem(`ouro-timer:spoonjoy-cook-timer:user:user-1:${LOADER_DATA.recipe.id}:2`, JSON.stringify({ status: "done", duration: 900, endedAt: Date.now() }));
    writeSyncedCookCache("user-1", LOADER_DATA.recipe.id, { progress: cooking, server: { attemptId, revision: 3, progress: cooking } });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      state: { attemptId, revision: 4, progress: finished },
    })));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: "user-1" }), { wrapper });
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      // The page takes what it read when that act ends, so a save it leads to is only due after it.
      await act(async () => vi.advanceTimersByTimeAsync(5_000));

      expect(result.current.activeStepIndex).toBe(step);
      expect([...result.current.checkedIngredientIds]).toEqual([]);
      expect(readTimerCooks("user-1")).toEqual([]);
      // A tab that sent its old step again would list the recipe as cooking.
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([]);
      unmount();
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it("shows a tab's own step without saving it over the account's, until a page is turned", async () => {
    const further = { activeStepIndex: 2, activeStepId: fluff.id, scaleFactor: 1, checkedIngredientIds: [rinse.ingredients[0].id], checkedStepOutputIds: [] };
    const state = { attemptId: "11111111-1111-4111-8111-111111111111", revision: 3, progress: further };
    const saves: unknown[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify({ state }));
      const { changes } = JSON.parse(String(init.body));
      saves.push(changes);
      return new Response(JSON.stringify({ state: { ...state, revision: 4, progress: { ...further, ...changes } } }));
    });
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 0, activeStepId: rinse.id });
    writeSyncedCookCache("user-1", LOADER_DATA.recipe.id, { progress: further, server: state });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: "user-1" }), { wrapper });
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.activeStepIndex).toBe(0);
      expect(saves).toEqual([]);

      await act(async () => result.current.goToStep(1));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.activeStepIndex).toBe(1);
      expect(saves).toEqual([{ activeStepIndex: 1, activeStepId: simmer.id }]);
      unmount();
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it.each([
    { what: "an ingredient", act: (cook: CookController) => cook.toggleIngredient(simmer.ingredients[0].id) },
    { what: "a step's output", act: (cook: CookController) => cook.toggleStepOutput(fluff.usingSteps![0].id) },
  ])("starts a finished cook again on the step being read when $what is checked there", async ({ act: check }) => {
    const finished = { activeStepIndex: 0, activeStepId: rinse.id, scaleFactor: 1, checkedIngredientIds: [], checkedStepOutputIds: [] };
    const state = { attemptId: "11111111-1111-4111-8111-111111111111", revision: 4, progress: finished };
    const saves: Partial<CookProgressValue>[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify({ state }));
      const { changes } = JSON.parse(String(init.body));
      saves.push(changes);
      return new Response(JSON.stringify({ state: { ...state, revision: 5, progress: { ...finished, ...changes } } }));
    });
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 2, activeStepId: fluff.id });
    writeSyncedCookCache("user-1", LOADER_DATA.recipe.id, { progress: finished, server: state });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: "user-1" }), { wrapper });
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.activeStepIndex).toBe(2);
      expect(saves).toEqual([]);

      await act(async () => check(result.current));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.activeStepIndex).toBe(2);
      expect(saves).toEqual([expect.objectContaining({ activeStepIndex: 2, activeStepId: fluff.id })]);
      unmount();
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it("leaves the step this browser keeps for a signed-out cook alone when a tab on an earlier one loads", async () => {
    saveSharedStep(2);
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 0, activeStepId: rinse.id });
    const first = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(first.result.current.activeStepIndex).toBe(0);
    first.unmount();

    window.sessionStorage.clear();
    const fresh = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(fresh.result.current.activeStepIndex).toBe(2);
  });

  it.each([
    { tap: "turns a page", act: (cook: CookController) => cook.goToStep(1), step: 0, checked: [], relisted: false },
    { tap: "checks something", act: (cook: CookController) => cook.toggleIngredient(simmer.ingredients[0].id), step: 2, checked: [simmer.ingredients[0].id], relisted: true },
  ])("when a tab hasn't heard its cook was finished elsewhere and $tap, the cook starts again: $relisted", async ({ act: tap, step, checked, relisted }) => {
    const cooking = { activeStepIndex: 2, activeStepId: fluff.id, scaleFactor: 1, checkedIngredientIds: [rinse.ingredients[0].id], checkedStepOutputIds: [] };
    const finished = { ...cooking, activeStepIndex: 0, activeStepId: rinse.id, checkedIngredientIds: [] };
    let state = { attemptId: "11111111-1111-4111-8111-111111111111", revision: 3, progress: cooking as CookProgressValue };
    // Answers as the account does: a save made from an older revision is refused with the newer progress.
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify({ state }));
      const { expectedRevision, changes } = JSON.parse(String(init.body));
      if (expectedRevision !== state.revision) return new Response(JSON.stringify({ error: { code: "revision_conflict", state } }), { status: 409 });
      state = { ...state, revision: state.revision + 1, progress: { ...state.progress, ...changes } };
      return new Response(JSON.stringify({ state }));
    });
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "cook", activeStepIndex: 2, activeStepId: fluff.id });
    writeSyncedCookCache("user-1", LOADER_DATA.recipe.id, { progress: cooking, server: state });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: "user-1" }), { wrapper });
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.activeStepIndex).toBe(2);

      state = { ...state, revision: 4, progress: finished };
      await act(async () => tap(result.current));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      await act(async () => vi.advanceTimersByTimeAsync(5_000));

      expect(result.current.activeStepIndex).toBe(step);
      expect([...result.current.checkedIngredientIds]).toEqual(checked);
      expect(state.revision > 4).toBe(relisted);
      expect(state.progress).toMatchObject({ activeStepIndex: step, checkedIngredientIds: checked });
      unmount();
    } finally {
      vi.useRealTimers();
      fetchMock.mockRestore();
    }
  });

  it("starts at the first step again in a tab whose cook was finished in another tab", async () => {
    saveSharedStep(0);
    writeCookTab({ recipeId: LOADER_DATA.recipe.id, mode: "read", activeStepIndex: 2, activeStepId: fluff.id });
    const { result } = renderHook(() => useRouteCookController(LOADER_DATA), { wrapper });
    await act(async () => undefined);
    expect(result.current.activeStepIndex).toBe(0);
  });

  it("takes another device's step in a tab with no step of its own", async () => {
    const progress = { activeStepIndex: 2, activeStepId: fluff.id, scaleFactor: 2, checkedIngredientIds: [], checkedStepOutputIds: [] };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      state: { attemptId: "11111111-1111-4111-8111-111111111111", revision: 3, progress },
    })));
    try {
      const { result, unmount } = renderHook(() => useRouteCookController({ ...LOADER_DATA, cookSessionUserId: "user-1" }), { wrapper });
      await vi.waitFor(() => expect(result.current.activeStepIndex).toBe(2));
      unmount();
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe("each signed-in cook's own step timers", () => {
  const loaderData = contractLoaderData(LOADER_DATA);
  const path = `/recipes/${loaderData.recipe.id}`;
  let fetchMock: { mockRestore(): void };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    // A signed-in cook's progress syncs with their account; neither cook has any there yet.
    fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ state: null })));
  });

  afterEach(() => {
    fetchMock.mockRestore();
    vi.useRealTimers();
  });

  async function cookAs(userId: string) {
    const view = renderHook(() => useRouteCookController({ ...loaderData, cookSessionUserId: userId }), {
      wrapper: ({ children }) => inRecipeRoute(<>{children}</>, path),
    });
    await act(async () => undefined);
    return view;
  }

  /** The step's timer as HX's Timer keeps it in this browser, or null when it has none. */
  function stored(timerId: string): unknown {
    return JSON.parse(window.localStorage.getItem(`ouro-timer:${timerId}`) ?? "null");
  }

  /** What the step's Timer stores when the cook presses its Start. */
  function start(timer: { timerId: string; duration: number }) {
    act(() => {
      restoreTimer(timer.timerId, { status: "running", duration: timer.duration, endsAt: Date.now() + timer.duration * 1000 });
    });
  }

  it("another cook signed in on this browser neither sees nor stops the first cook's timer, and their own is theirs alone", async () => {
    const first = await cookAs("user-a");
    const [firstTimer] = first.result.current.timers;
    start(firstTimer);
    const firstState = stored(firstTimer.timerId);
    first.unmount();

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    const second = await cookAs("user-b");
    const [secondTimer] = second.result.current.timers;
    expect(stored(secondTimer.timerId), "the second cook's step shows the first cook's running timer").toBeNull();

    // Their Cancel, before they have started anything, leaves the first cook's timer running.
    act(() => {
      resetTimer(secondTimer.timerId);
    });
    expect(stored(firstTimer.timerId), "the second cook's Cancel stopped the first cook's timer").toEqual(firstState);

    // Their own checks start a timer of their own, beside the first cook's, which their Cancel stops alone.
    await act(async () => second.result.current.toggleIngredient("ing-rice"));
    await act(async () => second.result.current.toggleIngredient("ing-stock"));
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(stored(secondTimer.timerId), "the second cook's checks started no timer of their own").toMatchObject({ status: "running", endsAt: Date.now() + secondTimer.duration * 1000 });
    expect(stored(firstTimer.timerId)).toEqual(firstState);
    act(() => {
      resetTimer(secondTimer.timerId);
    });
    expect(stored(firstTimer.timerId), "the second cook's Cancel stopped the first cook's timer with their own").toEqual(firstState);
    second.unmount();

    // The first cook signs back in: their timer still runs, as they left it.
    const again = await cookAs("user-a");
    expect(again.result.current.timers[0].timerId).toBe(firstTimer.timerId);
    expect(stored(firstTimer.timerId), "the first cook's timer is gone after another cook used the browser").toEqual(firstState);
    again.unmount();
  });

  // Starting a step's timer counts as cooking (#1508).
  async function cookWithTray(userId: string | null) {
    const view = renderHook(() => useRouteCookController({ ...loaderData, cookSessionUserId: userId }, { coverImageUrl: "/photos/rice.jpg" }), {
      wrapper: ({ children }) => inRecipeRoute(<>{children}</>, path),
    });
    await act(async () => undefined);
    const onTimerChange = () => view.result.current.noteTimers!();
    render(<><CookTimerTray timers={view.result.current.timers} onTimerChange={onTimerChange} /><Toaster /></>);
    return view;
  }
  const cookingByTimer = (userId: string | null) => readTimerCooks(userId).map((entry) => entry.recipe.id);

  for (const [who, userId] of [["signed-in", "user-a"], ["signed-out", null]] as const) {
    it(`a ${who} cook's started timer counts as cooking until it is cancelled or the cook is finished, which Undo takes back`, async () => {
      const { result } = await cookWithTray(userId);
      const [timer] = result.current.timers;
      expect(cookingByTimer(userId)).toEqual([]);

      start(timer);
      expect(readTimerCooks(userId)).toEqual([expect.objectContaining({
        recipe: { id: loaderData.recipe.id, title: loaderData.recipe.title, coverImageUrl: "/photos/rice.jpg", href: path },
        activeStepIndex: 0,
      })]);
      act(() => void resetTimer(timer.timerId));
      expect(cookingByTimer(userId)).toEqual([]);

      start(timer);
      await act(async () => result.current.finishCooking());
      expect(cookingByTimer(userId)).toEqual([]);
      // The clock here is a fake one, which findBy would wait on for ever.
      await act(async () => vi.advanceTimersByTimeAsync(100));
      const undo = within(screen.getByRole("dialog", { name: "Finished cooking" })).getByRole("button", { name: "Undo" });
      await act(async () => undo.click());
      expect(cookingByTimer(userId)).toEqual([loaderData.recipe.id]);

      await act(async () => result.current.clearProgress());
      expect(cookingByTimer(userId)).toEqual([]);
    });
  }

  it.each([
    { from: "an old cook's progress", progress: { activeStepIndex: 1, activeStepId: null, checkedIngredientIds: ["ing-rice"] }, checkedCount: 1 },
    { from: "nothing in progress", progress: { activeStepIndex: 0, activeStepId: null, checkedIngredientIds: [] }, checkedCount: 0 },
  ])("a started timer counts as cooking when the account sends $from", async ({ progress, checkedCount }) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      state: { attemptId: "11111111-1111-4111-8111-111111111111", revision: 3, progress: { scaleFactor: 1, checkedStepOutputIds: [], ...progress } },
    })));
    try {
      const view = await cookWithTray("user-a");
      start(view.result.current.timers[0]);
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(view.result.current.checkedIngredientIds.size).toBe(checkedCount);
      expect(readTimerCooks("user-a")).toEqual([expect.objectContaining({ checkedCount })]);
      view.unmount();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("leaves the recipe to the account's list while something is checked, and takes it back once nothing is", async () => {
    const { result } = await cookWithTray("user-a");
    start(result.current.timers[0]);
    await act(async () => result.current.toggleIngredient("ing-rice"));
    expect(cookingByTimer("user-a")).toEqual([]);
    await act(async () => result.current.toggleIngredient("ing-rice"));
    expect(cookingByTimer("user-a")).toEqual([loaderData.recipe.id]);
    await act(async () => result.current.goToStep(0));
    expect(cookingByTimer("user-a"), "staying on the same step put the recipe on the account's list").toEqual([loaderData.recipe.id]);
  });

  it("a timer this browser kept before timers had owners is no signed-in cook's, and is never moved to one", async () => {
    const unowned = `ouro-timer:spoonjoy-cook-timer:${loaderData.recipe.id}:1`;
    const running = JSON.stringify({ status: "running", duration: 900, endsAt: Date.now() + 600_000 });
    window.localStorage.setItem(unowned, running);
    const view = await cookAs("user-a");
    const [timer] = view.result.current.timers;
    expect(stored(timer.timerId), "a signed-in cook's step shows a timer no cook owns").toBeNull();
    expect(timer.legacyStorageKey, "a signed-in cook's timers would take this browser's older timers").toBeNull();
    expect(window.localStorage.getItem(unowned)).toBe(running);
    view.unmount();
  });
});
