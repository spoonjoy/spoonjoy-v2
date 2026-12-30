import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { CookController, CookRecipe } from "~/components/cook/cook-controller";
import { clampStepIndex, toggledId } from "~/components/cook/cook-controller";
import { RecipeCookView } from "~/components/cook/RecipeCookView";
import type { CookLayout } from "~/components/cook/cook-layout";
import { recipePageInput } from "~/components/recipe/recipe-page-input";
import { DEFAULT_RECIPE_VIEW, INGREDIENTS_HIDDEN, type RecipeViewChoices } from "~/domains/cooking";
import { Timer } from "~/components/ouro/timer/timer";

const ROOT = path.resolve(__dirname, "../../..");
const ALIASES: Array<[string, string]> = [
  ["~/", "app/"],
  ["@/", "app/components/"],
];
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveLocal(specifier: string, fromFile: string): string | null {
  const alias = ALIASES.find(([prefix]) => specifier.startsWith(prefix));
  const base = alias
    ? path.join(ROOT, alias[1], specifier.slice(alias[0].length))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(fromFile), specifier)
      : null;
  if (!base) return null;
  const file = EXTENSIONS.map((extension) => base + extension).find((candidate) => existsSync(candidate) && candidate.match(/\.tsx?$/));
  if (!file) throw new Error(`Cannot resolve ${specifier} from ${path.relative(ROOT, fromFile)}`);
  return file;
}

/** Every package the module imports, directly or through the app modules it imports (types included). */
function packagesReachableFrom(entry: string): { packages: Set<string>; modules: Set<string> } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const pending = [path.join(ROOT, entry)];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (modules.has(file)) continue;
    modules.add(file);
    const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
    for (const { fileName } of importedFiles) {
      const local = resolveLocal(fileName, file);
      if (local) pending.push(local);
      else packages.add(fileName);
    }
  }
  return { packages, modules: new Set(Array.from(modules, (file) => path.relative(ROOT, file))) };
}

function isRouterPackage(specifier: string): boolean {
  return /^(?:react-router|@react-router\/)/.test(specifier);
}

function fakeController(recipe: CookRecipe, overrides: Partial<CookController> = {}): CookController {
  return {
    recipe,
    checkedIngredientIds: new Set(),
    checkedStepOutputIds: new Set(),
    activeStepIndex: 0,
    scaleFactor: 1,
    cookMode: false,
    timers: [],
    toggleIngredient: vi.fn(),
    toggleStepOutput: vi.fn(),
    setScale: vi.fn(),
    goToStep: vi.fn(),
    enterCookMode: vi.fn(),
    exitCookMode: vi.fn(),
    clearProgress: vi.fn(),
    finishCooking: vi.fn(),
    ...overrides,
  };
}

const BARE_RECIPE: CookRecipe = {
  id: "bare",
  title: "Bare Toast",
  steps: [
    { id: "s1", stepNum: 1, stepTitle: null, description: "Toast the bread." },
    { id: "s2", stepNum: 2, stepTitle: "Butter", description: "Butter it.", duration: 2 },
  ],
  ingredientsByStep: new Map(),
  stepOutputUsesByStep: new Map(),
};

describe("RecipeCookView", () => {
  it("imports nothing from React Router, directly or through anything it imports", () => {
    const { packages, modules } = packagesReachableFrom("app/components/cook/RecipeCookView.tsx");

    expect(modules).toContain("app/components/cook/cook-controller.ts");
    expect(modules).toContain("app/components/recipe/IngredientList.tsx");
    // Two imports away: the walk follows the view's imports' imports.
    expect(modules).toContain("app/components/ouro/checklist/checklist.tsx");
    expect(packages).toContain("react");
    expect(Array.from(packages).filter(isRouterPackage)).toEqual([]);
  });

  it("finds React Router where it is imported, so the module walk sees what it must", () => {
    const { packages, modules } = packagesReachableFrom("app/hooks/use-route-cook-controller.ts");

    expect(modules).toContain("app/components/cook/cook-controller.ts");
    expect(Array.from(packages).filter(isRouterPackage)).toContain("react-router");
    expect(() => resolveLocal("./missing-module", path.join(ROOT, "app/hooks/use-route-cook-controller.ts"))).toThrow(
      "Cannot resolve ./missing-module from app/hooks/use-route-cook-controller.ts",
    );
  });

  it("shows a recipe without steps, with the page's own action and content", () => {
    const controller = fakeController({ ...BARE_RECIPE, steps: [] });
    render(
      <RecipeCookView controller={controller} emptyStepsAction={<span>Add the first step</span>}>
        <p>After the steps</p>
      </RecipeCookView>,
    );

    expect(screen.getByText("No steps added yet")).toBeInTheDocument();
    expect(screen.getByText("Add the first step")).toBeInTheDocument();
    expect(screen.getByText("After the steps")).toBeInTheDocument();
    expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument();
  });

  it("sets the cook step's instruction at display size on every screen, as the Apple app does", () => {
    render(<RecipeCookView controller={fakeController(BARE_RECIPE, { cookMode: true })} />);

    const panel = screen.getByTestId("cook-mode-panel");
    const instruction = within(panel).getByText("Toast the bread.");
    // The instruction is the step's focus, in Fraunces at display size from a phone up (desk target.md, Cook step).
    expect(instruction).toHaveClass("sj-type-display");
    expect(instruction).not.toHaveClass("sj-type-step");
  });

  it("heads a step's checklist with For this step alone, keeping its Ingredients name for screen readers", () => {
    const recipe: CookRecipe = {
      ...BARE_RECIPE,
      ingredientsByStep: new Map([["s1", [
        { id: "i1", quantity: 1, unit: "cup", name: "jasmine rice" },
        { id: "i2", quantity: 2, unit: "cup", name: "chicken stock" },
      ]]]),
    };
    render(<RecipeCookView controller={fakeController(recipe, { cookMode: true })} />);

    const panel = screen.getByTestId("cook-mode-panel");
    expect(within(panel).getByRole("group", { name: "Ingredients" })).toBeInTheDocument();
    expect(within(panel).getByText("Ingredients")).toHaveClass("sr-only");
    expect(within(panel).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("shows steps whose checklists are missing from the recipe as having none", () => {
    render(<RecipeCookView controller={fakeController(BARE_RECIPE)} />);

    expect(screen.getByText("Toast the bread.")).toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("No steps added yet")).not.toBeInTheDocument();
  });

  it("says which step it is when the step has no title", () => {
    const steps = [1, 2].map((stepNum) => ({ ...BARE_RECIPE.steps[0], id: `untitled-${stepNum}`, stepNum, stepTitle: null }));
    const recipe = { ...BARE_RECIPE, steps };
    const { rerender } = render(<RecipeCookView controller={fakeController(recipe, { cookMode: true, activeStepIndex: 0 })} />);
    rerender(<RecipeCookView controller={fakeController(recipe, { cookMode: true, activeStepIndex: 1 })} />);
    expect(screen.getByTestId("cook-mode-announcement").textContent).toBe("Step 2 of 2");
  });

  it("asks the controller to go to the step a timer belongs to", async () => {
    const goToStep = vi.fn();
    const timers = [{ stepNum: 2, label: "Step 2 · Butter", duration: 120, timerId: "recipe-cook-view:2" }];
    render(
      <>
        <Timer label="Step 2 · Butter" duration={120} timerId="recipe-cook-view:2" />
        <RecipeCookView controller={fakeController(BARE_RECIPE, { cookMode: true, goToStep, timers })} />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));

    const panel = screen.getByTestId("cook-mode-panel");
    expect(within(panel).getAllByText("No checklist items")).toHaveLength(2);
    expect(within(panel).getByText("No ingredients to check on this step.")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("link", { name: "Go to Step 2 · Butter" }));
    expect(goToStep).toHaveBeenCalledWith(1);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
});

describe("cook controller helpers", () => {
  it("keeps a step index inside the recipe", () => {
    expect(clampStepIndex(-1, 3)).toBe(0);
    expect(clampStepIndex(1, 3)).toBe(1);
    expect(clampStepIndex(7, 3)).toBe(2);
    expect(clampStepIndex(4, 0)).toBe(0);
  });

  it("toggles an id in a copy of the set", () => {
    const ids = new Set(["a"]);
    expect(Array.from(toggledId(ids, "b"))).toEqual(["a", "b"]);
    expect(Array.from(toggledId(ids, "a"))).toEqual([]);
    expect(Array.from(ids)).toEqual(["a"]);
  });
});

const RICE: CookRecipe = {
  id: "rice",
  title: "Garlic Rice",
  steps: [
    { id: "s1", stepNum: 1, stepTitle: "Cook", description: "Cook it." },
    { id: "s2", stepNum: 2, stepTitle: "Rest", description: "Rest it." },
  ],
  ingredientsByStep: new Map([
    ["s1", [{ id: "i1", quantity: 1, unit: "cup", name: "rice" }]],
    ["s2", [{ id: "i2", quantity: 1, unit: "cup", name: "rice" }]],
  ]),
  stepOutputUsesByStep: new Map([["s2", [{ id: "o1", stepNumber: 1, stepTitle: "Cook" }]]]),
};

function cookLayout(view: Partial<RecipeViewChoices> = {}, nextTimeNotes: string[] = ["Less salt."], recipe = RICE): CookLayout {
  return {
    view: { ...DEFAULT_RECIPE_VIEW, ...view },
    page: recipePageInput(recipe, { servings: null, chefUsername: null, forkedFrom: null, webSource: null, nextTimeNotes, source: "" }),
    onShowIngredients: vi.fn(),
  };
}

describe("the Print and layout choices on screen", () => {
  const items = (testId: string) => within(screen.getByTestId(testId)).getAllByRole("listitem").map((item) => item.textContent);

  it("lists everything to get out above the steps, scaled and combined, and the newest notes after them", () => {
    const { container } = render(<RecipeCookView controller={fakeController(RICE, { scaleFactor: 2 })} layout={cookLayout({}, ["d", "c", "c", "a"])} />);

    expect(items("cook-mise-en-place")).toEqual(["4 cups rice"]);
    expect(items("cook-next-time")).toEqual(["d", "c", "c"]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Mise en place", "Steps", "Next time"]);
    expect(screen.getAllByTestId("step-ingredients-block")).toHaveLength(2);
    expect(container.querySelector("[data-large-text]")).toBeNull();
  });

  it("follows each choice turned away from its default on the page", () => {
    const { container } = render(
      <RecipeCookView
        controller={fakeController(RICE, { checkedIngredientIds: new Set(["i1"]) })}
        layout={cookLayout({ stepAmounts: false, notes: false, largeText: true })}
      />,
    );

    expect(screen.getByTestId("cook-mise-en-place")).toBeVisible();
    expect(screen.queryByTestId("step-ingredients-block")).toBeNull();
    expect(screen.queryByText("Tap ingredients as you go")).toBeNull();
    // Its ticks aren't on the page, so there is nothing here to clear.
    expect(screen.queryByRole("button", { name: "Clear progress" })).toBeNull();
    expect(screen.queryByTestId("cook-next-time")).toBeNull();
    expect(container.querySelector("#steps")).toHaveAttribute("data-large-text");
  });

  // The style sheet reads these on the opening tags: a page still arriving is drawn before its steps are there (#1206).
  it.each([
    { name: "each step's amounts and mise en place", recipe: RICE, layout: cookLayout(), spread: true, miseEnPlace: true },
    { name: "no layout to choose", recipe: RICE, layout: undefined, spread: true, miseEnPlace: false },
    { name: "no amounts in the steps", recipe: RICE, layout: cookLayout({ stepAmounts: false }), spread: false, miseEnPlace: true },
    { name: "no mise en place", recipe: RICE, layout: cookLayout({ miseEnPlace: false }), spread: true, miseEnPlace: false },
    { name: "no steps", recipe: { ...RICE, steps: [] }, layout: undefined, spread: false, miseEnPlace: false },
  ])("names the spread and mise en place on the elements they lay out: $name", ({ recipe, layout, spread, miseEnPlace }) => {
    const { container } = render(<RecipeCookView controller={fakeController(recipe)} layout={layout} />);
    expect(container.querySelector("#steps")?.hasAttribute("data-spread")).toBe(spread);
    expect(container.querySelector(".sj-steps-opening")?.hasAttribute("data-mise-en-place")).toBe(miseEnPlace);
  });

  it("says the ingredients are hidden when the layout lists them nowhere, and brings them back", async () => {
    const layout = cookLayout({ miseEnPlace: false, stepAmounts: false });
    const { rerender } = render(<RecipeCookView controller={fakeController(RICE)} layout={layout} />);
    expect(screen.getByTestId("cook-ingredients-hidden")).toHaveTextContent(INGREDIENTS_HIDDEN);
    await userEvent.click(screen.getByRole("button", { name: "Show ingredients" }));
    expect(layout.onShowIngredients).toHaveBeenCalledTimes(1);

    rerender(<RecipeCookView controller={fakeController(RICE, { cookMode: true })} layout={layout} />);
    await userEvent.click(screen.getByRole("button", { name: "Show ingredients" }));
    expect(layout.onShowIngredients).toHaveBeenCalledTimes(2);

    // A recipe without ingredients hides none, and lists nothing to get out.
    rerender(<RecipeCookView controller={fakeController(BARE_RECIPE)} layout={cookLayout({ miseEnPlace: false, stepAmounts: false }, [], BARE_RECIPE)} />);
    expect(screen.queryByTestId("cook-ingredients-hidden")).toBeNull();
    rerender(<RecipeCookView controller={fakeController(BARE_RECIPE)} layout={cookLayout({}, [], BARE_RECIPE)} />);
    expect(screen.queryByTestId("cook-mise-en-place")).toBeNull();
    expect(screen.queryByTestId("cook-next-time")).toBeNull();
  });

  it("shows mise en place and notes on cook mode's first step, then only each step's own amounts", () => {
    const { rerender } = render(<RecipeCookView controller={fakeController(RICE, { cookMode: true })} layout={cookLayout()} />);
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["For this step · 0 of 1", "Mise en place", "Next time"]);

    rerender(<RecipeCookView controller={fakeController(RICE, { cookMode: true, activeStepIndex: 1 })} layout={cookLayout()} />);
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["For this step · 0 of 2"]);
  });

  it("keeps mise en place on every cook mode step when the steps list no amounts", () => {
    render(<RecipeCookView controller={fakeController(RICE, { cookMode: true, activeStepIndex: 1 })} layout={cookLayout({ stepAmounts: false, largeText: true })} />);

    expect(items("cook-mise-en-place")).toEqual(["2 cups rice"]);
    expect(screen.queryByText(/For this step/)).toBeNull();
    expect(screen.queryByText(/checked$/)).toBeNull();
    expect(screen.getByTestId("cook-mode-panel")).toHaveAttribute("data-large-text");
  });

  it("changes nothing where the page has no layout to choose", () => {
    const { container } = render(<RecipeCookView controller={fakeController(RICE)} />);
    expect(screen.getAllByTestId("step-ingredients-block")).toHaveLength(2);
    expect(screen.queryByTestId("cook-mise-en-place")).toBeNull();
    expect(container.querySelector("[data-large-text]")).toBeNull();
  });
});
