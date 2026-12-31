import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { data, Link, Outlet, redirect, useRouteError, type ShouldRevalidateFunctionArgs } from "react-router";
import { Toaster } from "~/components/ouro/toast/toaster";
import { toast } from "~/lib/ouro/toast";
import { createTestRoutesStub } from "../utils";
import RecipeDetail, { clientAction, shouldRevalidate } from "~/routes/recipes.$id";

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

/** The messages people see that say `text`: a toast also puts its words in a hidden region for screen readers. */
const messages = (text: string) =>
  screen.queryAllByRole("alertdialog", { hidden: true }).filter((message) => within(message).queryByText(text));
const saidOnce = (text: string) => waitFor(() => expect(messages(text)).toHaveLength(1));

/** What the page posted, without the number that ties the answer to its sender. */
async function posted(request: Request) {
  const { sendId: _sendId, ...fields } = Object.fromEntries(await request.formData());
  return fields;
}

/** The route's action as a browser runs it: through its clientAction, which gets the body of the server's answer. */
const throughClientAction = (action: (args: { request: Request }) => unknown) => async (args: { request: Request }) => {
  let status = 200;
  const answered = await clientAction({
    ...args,
    serverAction: async () => {
      const sent = (await action({ request: args.request })) as { data?: unknown; init?: { status?: number } } | undefined;
      if (!sent?.init) return sent;
      status = sent.init.status!;
      return sent.data;
    },
  } as never);
  return data(answered, { status });
};

function ErrorPage() {
  return <p>Error page: {String(useRouteError())}</p>;
}

function renderRecipe({
  flags = [],
  overrides = {},
  path = "/recipes/recipe-1",
  action = () => ({ success: true, intent: "saveRecipeView" }),
  elsewhere = () => null,
}: {
  flags?: string[];
  overrides?: Record<string, unknown>;
  path?: string;
  action?: (args: { request: Request }) => unknown;
  /** Holds back the page they leave for. */
  elsewhere?: () => unknown;
} = {}) {
  const Stub = createTestRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ flags }),
      Component: () => <><Link to="/elsewhere">Leave</Link><Outlet /></>,
      ErrorBoundary: ErrorPage,
      // With the route's own shouldRevalidate, as the app runs it: a saved layout doesn't reload the page.
      children: [
        { path: "recipes/:id", Component: RecipeDetail, loader: () => recipeData(overrides), action: throughClientAction(action), shouldRevalidate },
        { path: "elsewhere", loader: elsewhere, Component: () => <Link to="/recipes/recipe-1">Back to a recipe</Link> },
        { path: "login", Component: () => <p>Log in</p> },
      ],
    },
  ]);
  render(<><Stub initialEntries={[path]} /><Toaster /></>);
}

// The printed copy is hidden on screen, so text queries skip it (test/setup.ts) and role queries find it only when
// asked for hidden elements. These read it on purpose.
const READ_PRINTED_COPY = { ignore: "script, style" };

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
  act(() => toast.dismiss());
  cleanup();
  vi.restoreAllMocks();
});

describe("the printed recipe page", () => {
  it("is the one-page recipe in the person's kept layout, with their notes, the original and where it lives", async () => {
    renderRecipe();
    const printed = await screen.findByTestId("recipe-print-page");
    expect(within(printed).getByRole("heading", { hidden: true, level: 1, name: "Garlic Rice" })).toBeInTheDocument();
    expect(within(printed).getByRole("heading", { hidden: true, level: 2, name: "Mise en place" })).toBeInTheDocument();
    expect(within(printed).getAllByText("1 cup jasmine rice", READ_PRINTED_COPY)).toHaveLength(2);
    expect(within(printed).getByRole("heading", { hidden: true, level: 3, name: "1. Cook the rice" })).toBeInTheDocument();
    expect(within(printed).getByRole("heading", { hidden: true, level: 3, name: "2. Step 2 · 10 min" })).toBeInTheDocument();
    expect(within(printed).getByText("From Step 1, Cook the rice", READ_PRINTED_COPY)).toBeInTheDocument();
    expect(within(printed).getByText("Less salt.", READ_PRINTED_COPY)).toBeInTheDocument();
    expect(within(printed).getByText("Forked from Plain Rice by firstchef", READ_PRINTED_COPY)).toBeInTheDocument();
    expect(within(printed).getByText("Originally from seriouseats.com", READ_PRINTED_COPY)).toBeInTheDocument();
    expect(within(printed).getByText("spoonjoy.app/recipes/recipe-1", READ_PRINTED_COPY)).toBeInTheDocument();
    expect(printed.firstElementChild).toHaveClass("sj-recipe-page--large");
  });

  it("reads the defaults where the loader has no view, notes or address", async () => {
    renderRecipe({ overrides: { recipeView: undefined, nextTimeNotes: undefined, canonicalUrl: undefined, recipe: { ...recipeData().recipe, sourceRecipe: null } } });
    const printed = await screen.findByTestId("recipe-print-page");
    expect(printed.firstElementChild).not.toHaveClass("sj-recipe-page--large");
    expect(within(printed).queryByText("Less salt.", READ_PRINTED_COPY)).not.toBeInTheDocument();
    expect(within(printed).queryByText(/Forked from/, READ_PRINTED_COPY)).not.toBeInTheDocument();
  });
});

describe("a print link", () => {
  it("opens the page ready to print, once", async () => {
    const printSpy = stubPrint();
    renderRecipe({ path: "/recipes/recipe-1?print=1&scale=2" });
    await screen.findByTestId("recipe-print-page");
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("doesn't print on its own without ?print=1", async () => {
    const printSpy = stubPrint();
    renderRecipe();
    await screen.findByTestId("recipe-print-page");
    expect(printSpy).not.toHaveBeenCalled();
  });
});

describe("Print and layout", () => {
  it("changes the page behind it at once, and Show ingredients saves both lists back on", async () => {
    const saved: Record<string, FormDataEntryValue>[] = [];
    renderRecipe({
      action: async ({ request }) => {
        saved.push(await posted(request));
        return { success: true, intent: "saveRecipeView" };
      },
    });
    const dialog = await openPrintAndLayout();
    expect(screen.getByTestId("cook-mise-en-place")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Mise en place at the top" }));
    expect(screen.queryByTestId("cook-mise-en-place")).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Amounts in each step" }));
    expect(screen.queryByTestId("step-ingredients-block")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(await screen.findByRole("button", { name: "Show ingredients" }));
    expect(screen.getByTestId("cook-mise-en-place")).toBeInTheDocument();
    expect(screen.getAllByTestId("step-ingredients-block")).toHaveLength(2);
    await vi.waitFor(() => expect(saved.at(-1)).toMatchObject({ miseEnPlace: "true", stepAmounts: "true" }));
  });

  it("saves a change for every recipe and says so once the server has kept it", async () => {
    const saved: Record<string, FormDataEntryValue>[] = [];
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    renderRecipe({
      action: async ({ request }) => {
        saved.push(await posted(request));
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
    expect(saved).toEqual([{ intent: "saveRecipeView", notes: "false" }]);
    expect(within(screen.getByTestId("recipe-print-page")).queryByText("Less salt.", READ_PRINTED_COPY)).not.toBeInTheDocument();
  });

  it("says when a save failed, keeps the choice here, and Retry saves it again", async () => {
    const answers = [
      data({ success: false, intent: "saveRecipeView", error: 'Your layout wasn\'t saved: the database answered "D1_ERROR: busy".' }, { status: 503 }),
      { success: true, intent: "saveRecipeView" },
    ];
    const sent: Record<string, FormDataEntryValue>[] = [];
    const action = vi.fn(async ({ request }: { request: Request }) => {
      sent.push(await posted(request));
      return answers.shift();
    });
    renderRecipe({ action });
    const sheet = await openPrintAndLayout();

    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    expect(await within(sheet).findByText('Your layout wasn\'t saved: the database answered "D1_ERROR: busy". It still applies on this page.')).toBeInTheDocument();
    expect(within(sheet).getByRole("checkbox", { name: "Larger text" })).not.toBeChecked();

    await userEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
    expect(await within(sheet).findByText("Saved for every recipe")).toBeInTheDocument();
    expect(sent).toEqual([{ intent: "saveRecipeView", largeText: "false" }, { intent: "saveRecipeView", largeText: "false" }]);
  });

  it("shows what the cook changed on another device once a save here answers with it", async () => {
    renderRecipe({
      action: () => ({ success: true, intent: "saveRecipeView", recipeView: { miseEnPlace: true, stepAmounts: true, notes: false, largeText: false } }),
    });
    const sheet = await openPrintAndLayout();
    expect(within(sheet).getByRole("checkbox", { name: "Your next-time notes" })).toBeChecked();
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    await within(sheet).findByText("Saved for every recipe");
    expect(within(sheet).getByRole("checkbox", { name: "Your next-time notes" })).not.toBeChecked();
    expect(within(sheet).getByRole("checkbox", { name: "Larger text" })).not.toBeChecked();
  });

  it("sends a choice whose save failed along with the next one, and a saved one no more", async () => {
    const sent: Record<string, FormDataEntryValue>[] = [];
    renderRecipe({
      action: async ({ request }) => {
        sent.push(await posted(request));
        return sent.length === 1 ? data({ success: false, intent: "saveRecipeView" }, { status: 503 }) : { success: true, intent: "saveRecipeView" };
      },
    });
    const sheet = await openPrintAndLayout();
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    await within(sheet).findByRole("button", { name: "Retry" });
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Your next-time notes" }));
    await within(sheet).findByText("Saved for every recipe");
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Mise en place at the top" }));
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map(({ intent: _intent, ...choices }) => choices)).toEqual([{ largeText: "false" }, { largeText: "false", notes: "false" }, { miseEnPlace: "false" }]);
  });

  it("says Spoonjoy sent no answer when a failed save names no reason", async () => {
    renderRecipe({ action: async () => data({ success: false, intent: "saveRecipeView" }, { status: 503 }) });
    const sheet = await openPrintAndLayout();

    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    expect(await within(sheet).findByText("Your layout wasn't saved: Spoonjoy sent no answer to the save. It still applies on this page.")).toBeInTheDocument();
  });

  describe("a refused save", () => {
    const REASON = 'Your layout wasn\'t saved: the database answered "D1_ERROR: busy".';
    const NO_REASON = "Your layout wasn't saved: Spoonjoy sent no answer to the save.";
    const UNSURE = "Your layout may not be saved: Spoonjoy's answer was an error or didn't arrive.";
    const LARGER_TEXT = "Open Print and layout on a recipe to change “Larger text” again.";
    const refused = (error?: string) => data({ success: false, intent: "saveRecipeView", error }, { status: 503 });

    /** Saves whose answers wait until `answer` gives them, in the order they were sent. */
    function holdSaves() {
      const sends: { give: (answer: unknown) => void; fail: (error: unknown) => void }[] = [];
      const action = () => new Promise((give, fail) => { sends.push({ give, fail }); });
      const answer = (send: number, given: unknown) => act(async () => {
        if (given instanceof Error || given instanceof Response) sends[send]!.fail(given);
        else sends[send]!.give(given);
      });
      return { action, answer, sends };
    }
    const chooseSmallerText = async () => {
      const sheet = await openPrintAndLayout();
      await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
    };
    const closeSheet = async () => {
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Print and layout" })).not.toBeInTheDocument());
    };
    const leave = async () => {
      await closeSheet();
      await userEvent.click(screen.getByRole("link", { name: "Leave" }));
      await screen.findByRole("link", { name: "Back to a recipe" });
    };

    it.each([
      ["with the server's reason", refused(REASON), REASON],
      ["that gives no reason", refused(), NO_REASON],
      ["that is a server error", new Error("boom"), UNSURE],
    ])("%s is said once, on the page they went to", async (_what, given, said) => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await leave();
      expect(screen.queryByText(said)).not.toBeInTheDocument();
      await answer(0, given);
      await saidOnce(said);
      expect(messages(LARGER_TEXT)).toHaveLength(1);
      expect(screen.getByRole("link", { name: "Back to a recipe" })).toBeInTheDocument();
    });

    it("is said in a message once the dialog is closed, and by the dialog with its Retry when they open it", async () => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await closeSheet();
      await answer(0, refused(REASON));
      await saidOnce(REASON);
      expect(messages(LARGER_TEXT)).toHaveLength(1);

      const sheet = await openPrintAndLayout();
      expect(within(sheet).getByText(`${REASON} It still applies on this page.`)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByText(REASON)).not.toBeInTheDocument());
      await userEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
      await answer(1, { success: true, intent: "saveRecipeView" });
      expect(await within(sheet).findByText("Saved for every recipe")).toBeInTheDocument();
    });

    it("isn't repeated in a message while the open dialog says it", async () => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await answer(0, refused(REASON));
      expect(await screen.findByText(`${REASON} It still applies on this page.`)).toBeInTheDocument();
      expect(screen.queryByText(REASON)).not.toBeInTheDocument();
    });

    it("stays said on the page they go to when it comes on their way there, with the dialog still open", async () => {
      const { action, answer } = holdSaves();
      let arrive = () => {};
      renderRecipe({ action, elsewhere: () => new Promise((resolve) => { arrive = () => resolve(null); }) });
      await chooseSmallerText();
      // The open dialog covers the link, but the browser's Back works.
      fireEvent.click(screen.getByText("Leave"));
      await answer(0, refused(REASON));
      await saidOnce(REASON);
      await act(async () => arrive());
      await screen.findByRole("link", { name: "Back to a recipe" });
      await saidOnce(REASON);
    });

    it("isn't taken away by another choice's save, refused or saved", async () => {
      const { action, answer, sends } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await leave();
      await userEvent.click(screen.getByRole("link", { name: "Back to a recipe" }));
      const sheet = await openPrintAndLayout();
      await userEvent.click(within(sheet).getByRole("checkbox", { name: "Your next-time notes" }));
      await waitFor(() => expect(sends).toHaveLength(2));
      await answer(0, refused(REASON));
      await answer(1, refused(REASON));
      await within(sheet).findByText(`${REASON} It still applies on this page.`);
      await saidOnce(LARGER_TEXT);
      await userEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
      await answer(2, { success: true, intent: "saveRecipeView" });
      await within(sheet).findByText("Saved for every recipe");
      await saidOnce(LARGER_TEXT);
    });

    it("names only the choices they haven't saved again, and goes once they have saved them all", async () => {
      const { action, answer, sends } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await userEvent.click(screen.getByRole("checkbox", { name: "Your next-time notes" }));
      await waitFor(() => expect(sends).toHaveLength(2));
      await leave();
      await answer(1, refused(REASON));
      await saidOnce("Open Print and layout on a recipe to change “Larger text” and “Your next-time notes” again.");
      await userEvent.click(screen.getByRole("link", { name: "Back to a recipe" }));
      const sheet = await openPrintAndLayout();
      await userEvent.click(within(sheet).getByRole("checkbox", { name: "Your next-time notes" }));
      await saidOnce(LARGER_TEXT);
      await answer(2, { success: true, intent: "saveRecipeView" });
      await userEvent.click(within(sheet).getByRole("checkbox", { name: "Larger text" }));
      await waitFor(() => expect(messages(REASON)).toHaveLength(0));
    });

    it.each([["after they left", true], ["while they stay", false]])("because they were signed out says so once, %s", async (_when, leaves) => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      if (leaves) await leave();
      await answer(0, redirect("/login?redirectTo=%2Frecipes%2Frecipe-1"));
      await saidOnce("Your layout wasn't saved: you were signed out.");
      expect(messages("Sign in, then open Print and layout on a recipe to change “Larger text” again.")).toHaveLength(1);
      expect(messages(UNSURE)).toHaveLength(0);
      if (!leaves) expect(await screen.findByText("Log in")).toBeInTheDocument();
    });

    it("is still said when they save again from another recipe before its answer comes", async () => {
      const { action, answer, sends } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await leave();
      await userEvent.click(screen.getByRole("link", { name: "Back to a recipe" }));
      const sheet = await openPrintAndLayout();
      await userEvent.click(within(sheet).getByRole("checkbox", { name: "Your next-time notes" }));
      await waitFor(() => expect(sends).toHaveLength(2));
      await answer(1, { success: true, intent: "saveRecipeView" });
      await within(sheet).findByText("Saved for every recipe");
      await answer(0, refused(REASON));
      await saidOnce(REASON);
    });

    it("isn't said about a choice they saved again from another recipe", async () => {
      const { action, answer, sends } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await leave();
      await userEvent.click(screen.getByRole("link", { name: "Back to a recipe" }));
      await chooseSmallerText();
      await waitFor(() => expect(sends).toHaveLength(2));
      await answer(1, { success: true, intent: "saveRecipeView" });
      await screen.findByText("Saved for every recipe");
      await answer(0, refused(REASON));
      expect(screen.queryByText(REASON)).not.toBeInTheDocument();
    });

    it("leaves a server error to the error page while they are still here", async () => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await closeSheet();
      await answer(0, new Error("boom"));
      expect(await screen.findByText(/^Error page:/)).toBeInTheDocument();
      expect(screen.queryByText(UNSURE)).not.toBeInTheDocument();
    });

    it("says nothing about a save that went well after they left", async () => {
      const { action, answer } = holdSaves();
      renderRecipe({ action });
      await chooseSmallerText();
      await leave();
      await answer(0, { success: true, intent: "saveRecipeView" });
      expect(screen.queryByText(/layout/)).not.toBeInTheDocument();
    });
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
    expect(within(screen.getByTestId("recipe-print-page")).queryByRole("heading", { hidden: true, name: "Mise en place" })).not.toBeInTheDocument();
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
