import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import type { CookController } from "~/components/cook/cook-controller";
import { RecipeCookView } from "~/components/cook/RecipeCookView";
import { act } from "~/lib/ouro/testing/act";

// A step longer than a wide window used to be centred in it, which put its first lines above the
// scroller's top, where no scrolling reaches (#1268). This lays cook mode out in real browsers.

const originalViewport = { width: innerWidth, height: innerHeight };
const root = document.documentElement;
let dispose: (() => Promise<void>) | undefined;

afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  root.removeAttribute("data-fold");
  root.style.removeProperty("--sj-fold-start");
  await page.viewport(originalViewport.width, originalViewport.height);
});

const noop = () => undefined;

function longStep(): CookController {
  const step = { id: "step", stepNum: 1, stepTitle: "Simmer the sauce", description: "Simmer until thick, stirring now and then. ".repeat(20), duration: null };
  return {
    recipe: { id: "shakshuka", title: "Shakshuka", steps: [step], ingredientsByStep: new Map(), stepOutputUsesByStep: new Map() },
    checkedIngredientIds: new Set(),
    checkedStepOutputIds: new Set(),
    activeStepIndex: 0,
    scaleFactor: 1,
    cookMode: true,
    timers: [],
    toggleIngredient: noop,
    toggleStepOutput: noop,
    setScale: noop,
    goToStep: noop,
    enterCookMode: noop,
    exitCookMode: noop,
    clearProgress: noop,
    finishCooking: () => noop,
  } as unknown as CookController;
}

it.each([
  ["a desktop window", null],
  ["a foldable held like a book", "vertical"],
  ["a half-open foldable", "horizontal"],
])("starts a long step at its first line on %s, with the rest a scroll away", async (_name, fold) => {
  await page.viewport(1280, 800);
  if (fold) root.dataset.fold = fold;
  // Where the screen bends, as the page's fold script publishes it.
  root.style.setProperty("--sj-fold-start", "392px");
  const host = document.createElement("div");
  document.body.append(host);
  const reactRoot = createRoot(host);
  dispose = async () => {
    await act(async () => reactRoot.unmount());
    host.remove();
  };
  await act(async () => reactRoot.render(<RecipeCookView controller={longStep()} />));

  const pager = host.querySelector<HTMLElement>('[data-testid="cook-mode-pager"]')!;
  const article = pager.querySelector("article")!;
  // The step scrolls in the pager on a desktop window, and in its own page on a foldable.
  const scroller = fold ? article : pager;
  const text = article.querySelector(":scope > h2 + p")!;
  expect(article.firstElementChild!.getBoundingClientRect().top).toBeGreaterThanOrEqual(scroller.getBoundingClientRect().top);

  scroller.scrollTop = scroller.scrollHeight;
  expect(text.getBoundingClientRect().bottom).toBeLessThanOrEqual(Math.ceil(scroller.getBoundingClientRect().bottom));
});
