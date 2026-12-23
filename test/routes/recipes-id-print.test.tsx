import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { data, Outlet, type ShouldRevalidateFunctionArgs } from "react-router";
import { createTestRoutesStub } from "../utils";
import RecipeDetail, { shouldRevalidate } from "~/routes/recipes.$id";

const LARGER = { miseEnPlace: true, stepAmounts: true, notes: true, largeText: true };

function recipeData(overrides: Record<string, unknown> = {}) {
  return {
    recipe: {
      id: "recipe-1",
      title: "Garlic Rice",
      description: null,
      servings: "2",
      coverImageUrl: null,
      chef: { id: "chef-2", username: "testchef" },
      sourceRecipe: { id: "recipe-0", title: "Plain Rice", chef: { username: "firstchef" } },
      sourceUrl: "https://www.seriouseats.com/garlic-rice",
      steps: [
        {
          id: "step-1",
          stepNum: 1,
          stepTitle: "Cook the rice",
          description: "Cook the rice with the garlic.",
          ingredients: [
            { id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "jasmine rice" } },
            { id: "ing-2", quantity: 2, unit: { name: "cloves" }, ingredientRef: { name: "garlic" } },
          ],
          usingSteps: [],
        },
        {
          id: "step-2",
          stepNum: 2,
          stepTitle: null,
          description: "Rest it, covered.",
          duration: 10,
          ingredients: [],
          usingSteps: [{ id: "use-1", outputOfStep: { stepNum: 1, stepTitle: "Cook the rice" } }],
        },
      ],
    },
    isOwner: false,
    isAuthenticated: true,
    cookbooks: [],
    savedInCookbookIds: [],
    canonicalUrl: "https://spoonjoy.app/recipes/recipe-1",
    recipeView: LARGER,
    nextTimeNotes: ["Less salt."],
    unitSystem: "original",
    ...overrides,
  };
}

function renderRecipe({
  flags = ["cook_print"],
  overrides = {},
  path = "/recipes/recipe-1",
  action = () => ({ success: true, intent: "saveRecipeView" }),
}: {
  flags?: string[];
  overrides?: Record<string, unknown>;
  path?: string;
  action?: (args: { request: Request }) => unknown;
} = {}) {
  const Stub = createTestRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ flags }),
      Component: () => <Outlet />,
      // With the route's own shouldRevalidate, as the app runs it: a saved layout doesn't reload the page.
      children: [{ path: "recipes/:id", Component: RecipeDetail, loader: () => recipeData(overrides), action, shouldRevalidate }],
    },
  ]);
  render(<Stub initialEntries={[path]} />);
}

/** jsdom's window.print, replaced for one test: a spy restored by vi.restoreAllMocks leaves none behind to spy on. */
function stubPrint() {
  const print = vi.fn();
  window.print = print;
  return print;
}

async function openPrintAndLayout() {
  // The page's heading and the printed page's (hidden on screen by print CSS, which tests don't load).
  await screen.findAllByRole("heading", { level: 1, name: "Garlic Rice" });
  await userEvent.click(screen.getAllByRole("button", { name: "Recipe actions" })[0]!);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Print and layout" }));
  return screen.findByRole("dialog", { name: "Print and layout" });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the printed recipe page", () => {
  it("is the one-page recipe in the person's kept layout, with their notes, the original and where it lives", async () => {
    renderRecipe();
    const printed = await screen.findByTestId("recipe-print-page");
    expect(within(printed).getByRole("heading", { level: 1, name: "Garlic Rice" })).toBeInTheDocument();
    expect(within(printed).getByRole("heading", { level: 2, name: "Mise en place" })).toBeInTheDocument();
    expect(within(printed).getAllByText("1 cup jasmine rice")).toHaveLength(2);
    expect(within(printed).getByRole("heading", { level: 3, name: "1. Cook the rice" })).toBeInTheDocument();
    expect(within(printed).getByRole("heading", { level: 3, name: "2. Step 2 · 10 min" })).toBeInTheDocument();
    expect(within(printed).getByText("From Step 1, Cook the rice")).toBeInTheDocument();
    expect(within(printed).getByText("Less salt.")).toBeInTheDocument();
    expect(within(printed).getByText("Forked from Plain Rice by firstchef")).toBeInTheDocument();
    expect(within(printed).getByText("Originally from seriouseats.com")).toBeInTheDocument();
    expect(within(printed).getByText("spoonjoy.app/recipes/recipe-1")).toBeInTheDocument();
    expect(printed.firstElementChild).toHaveClass("sj-recipe-page--large");
  });

  it("isn't on the page, and the menu has no Print and layout, while cook_print is off", async () => {
    renderRecipe({ flags: [] });
    await screen.findByRole("heading", { level: 1, name: "Garlic Rice" });
    expect(screen.queryByTestId("recipe-print-page")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Recipe actions" }));
    await screen.findByRole("menuitem", { name: "Log cook" });
    expect(screen.queryByRole("menuitem", { name: "Print and layout" })).not.toBeInTheDocument();
  });

  it("reads the defaults where the loader has no view, notes or address", async () => {
    renderRecipe({ overrides: { recipeView: undefined, nextTimeNotes: undefined, canonicalUrl: undefined, recipe: { ...recipeData().recipe, sourceRecipe: null } } });
    const printed = await screen.findByTestId("recipe-print-page");
    expect(printed.firstElementChild).not.toHaveClass("sj-recipe-page--large");
    expect(within(printed).queryByText("Less salt.")).not.toBeInTheDocument();
    expect(within(printed).queryByText(/Forked from/)).not.toBeInTheDocument();
  });
});

describe("a print link", () => {
  it("opens the page ready to print, once", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    renderRecipe({ path: "/recipes/recipe-1?print=1&scale=2" });
    await screen.findByTestId("recipe-print-page");
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("doesn't print on its own without ?print=1, or while cook_print is off", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    renderRecipe();
    await screen.findByTestId("recipe-print-page");
    cleanup();
    renderRecipe({ flags: [], path: "/recipes/recipe-1?print=1" });
    await screen.findByRole("heading", { level: 1, name: "Garlic Rice" });
    expect(printSpy).not.toHaveBeenCalled();
  });
});

describe("Print and layout", () => {
  it("saves a change for every recipe and says so once the server has kept it", async () => {
    const saved: Record<string, FormDataEntryValue>[] = [];
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    renderRecipe({
      action: async ({ request }) => {
        saved.push(Object.fromEntries(await request.formData()));
        await answered;
        return { success: true, intent: "saveRecipeView" };
      },
    });
    const sheet = await openPrintAndLayout();
    expect(within(sheet).getByText("Your layout is kept for every recipe you cook or print.")).toBeInTheDocument();
    expect(within(sheet).getByRole("checkbox", { name: "Larger text" })).toBeChecked();

    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Your next-time notes" }));
    expect(await within(sheet).findByText("Saving…")).toBeInTheDocument();
    answer();
    expect(await within(sheet).findByText("Saved for every recipe")).toBeInTheDocument();
    expect(saved).toEqual([{ intent: "saveRecipeView", miseEnPlace: "true", stepAmounts: "true", notes: "false", largeText: "true" }]);
    expect(within(screen.getByTestId("recipe-print-page")).queryByText("Less salt.")).not.toBeInTheDocument();
  });

  it("says when a save failed, keeps the choice here, and Retry saves it again", async () => {
    const answers = [
      data({ success: false, intent: "saveRecipeView", error: 'Your layout wasn\'t saved: the database answered "D1_ERROR: busy".' }, { status: 503 }),
      { success: true, intent: "saveRecipeView" },
    ];
    const action = vi.fn(async () => answers.shift());
    renderRecipe({ action });
    const sheet = await openPrintAndLayout();

    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    expect(await within(sheet).findByText('Your layout wasn\'t saved: the database answered "D1_ERROR: busy". It still applies on this page.')).toBeInTheDocument();
    expect(within(sheet).getByRole("checkbox", { name: "Larger text" })).not.toBeChecked();

    await userEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
    expect(await within(sheet).findByText("Saved for every recipe")).toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("says Spoonjoy sent no answer when a failed save names no reason", async () => {
    renderRecipe({ action: async () => data({ success: false, intent: "saveRecipeView" }, { status: 503 }) });
    const sheet = await openPrintAndLayout();

    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    expect(await within(sheet).findByText("Your layout wasn't saved: Spoonjoy sent no answer to the save. It still applies on this page.")).toBeInTheDocument();
  });

  it("signed out, applies choices to this visit and offers sign-in to keep them", async () => {
    const action = vi.fn(() => ({ success: true, intent: "saveRecipeView" }));
    renderRecipe({ overrides: { isAuthenticated: false }, action });
    const sheet = await openPrintAndLayout();
    expect(within(sheet).getByRole("link", { name: "Sign in to keep this layout" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Frecipes%2Frecipe-1",
    );
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Mise en place at the top" }));
    expect(within(sheet).getByRole("checkbox", { name: "Mise en place at the top" })).not.toBeChecked();
    expect(within(screen.getByTestId("recipe-print-page")).queryByRole("heading", { name: "Mise en place" })).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  it("prints from its Print button", async () => {
    const print = stubPrint();
    renderRecipe();
    const sheet = await openPrintAndLayout();
    await userEvent.click(within(sheet).getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("opens from cook mode's header, which keeps the printed page", async () => {
    window.history.replaceState(null, "", "/recipes/recipe-1#cook");
    renderRecipe({ path: "/recipes/recipe-1#cook" });
    const cookMode = await screen.findByTestId("cook-mode-panel");
    expect(screen.getByTestId("recipe-print-page")).toBeInTheDocument();
    await userEvent.click(within(cookMode).getByRole("button", { name: "Print and layout" }));
    const sheet = await screen.findByRole("dialog", { name: "Print and layout" });
    expect(within(sheet).getByRole("checkbox", { name: "Larger text" })).toBeChecked();
    window.history.replaceState(null, "", "/");
  });

  it("has no button in cook mode while cook_print is off", async () => {
    window.history.replaceState(null, "", "/recipes/recipe-1#cook");
    renderRecipe({ flags: [], path: "/recipes/recipe-1#cook" });
    const cookMode = await screen.findByTestId("cook-mode-panel");
    expect(within(cookMode).queryByRole("button", { name: "Print and layout" })).not.toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });
});

describe("revalidating after Print and layout saves", () => {
  it("is skipped, since the saved layout changes nothing else the page shows", () => {
    const formData = new FormData();
    formData.set("intent", "saveRecipeView");
    expect(shouldRevalidate({ formData, defaultShouldRevalidate: true } as unknown as ShouldRevalidateFunctionArgs)).toBe(false);
  });

  it("keeps the default for any other submission", () => {
    const formData = new FormData();
    formData.set("intent", "createSpoon");
    const url = new URL("https://spoonjoy.app/recipes/recipe-1");
    expect(shouldRevalidate({ formData, formMethod: "POST", currentUrl: url, nextUrl: url, defaultShouldRevalidate: true } as unknown as ShouldRevalidateFunctionArgs)).toBe(true);
  });
});
