import { readFileSync, readdirSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { data, Form, createMemoryRouter, redirect, RouterProvider, UNSAFE_ErrorResponseImpl, useActionData, useFetcher, useLoaderData, type ClientActionFunctionArgs } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "~/components/ouro/toast/toaster";
import { savedEarlierAnswer } from "~/lib/d1-write-retry.server";
import { keepPageWhenLost, keepPageWhenSaveFails } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { toast } from "~/lib/ouro/toast";
import EditRecipe from "~/routes/recipes.$id.edit";
import NewRecipe, { clientAction as newRecipeClientAction } from "~/routes/recipes.new";
import { createTestRoutesStub } from "../utils";

afterEach(() => {
  cleanup();
  toast.dismiss();
});

function openPage(serverAction: () => Promise<unknown>) {
  const loader = vi.fn(() => ({ greeting: "New cookbook" }));
  function Page() {
    const { greeting } = useLoaderData<typeof loader>();
    const answer = useActionData() as { error?: string } | null | undefined;
    return (
      <Form method="post">
        <h1>{greeting}</h1>
        <p>{answer?.error ?? "no answer"}</p>
        <input aria-label="Title" name="title" />
        <button type="submit">Save</button>
      </Form>
    );
  }
  const router = createMemoryRouter(
    [{
      path: "/",
      Component: Page,
      loader,
      hydrateFallbackElement: <p>Loading</p>,
      errorElement: <p>Error page</p>,
      action: (args) => keepPageWhenLost({ ...args, serverAction: serverAction as never }),
    }],
  );
  render(<><RouterProvider router={router} /><Toaster /></>);
  return loader;
}

describe("keepPageWhenLost", () => {
  it("keeps the page and its words, says why until the next try, and sends again", async () => {
    const serverAction = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ error: "Give it a title." });
    const loader = openPage(serverAction);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Sunday soups" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alertdialog", { name: NETWORK_FAILURE_MESSAGE })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Sunday soups");
    expect(screen.queryByText("Error page")).toBeNull();
    // Reloading the page's data would fail as the save did.
    expect(loader).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Give it a title.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(NETWORK_FAILURE_MESSAGE)).toBeNull());
  });

  it("keeps the page and its words, and offers what the first send saved, when a changed form is sent again", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    openPage(vi.fn().mockResolvedValue({ savedEarlier: { message: "“Soups” was saved the first time you sent this.", href: "/cookbooks/soups" } }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Sunday soups" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect((await screen.findAllByText("“Soups” was saved the first time you sent this.")).length).toBeGreaterThan(0);
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Sunday soups");
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    expect(assign).toHaveBeenCalledWith("/cookbooks/soups");
    assign.mockRestore();
  });

  it("says once what the first send saved, and tells a page that only knows error messages too", async () => {
    const sent = { id: "new", sameForm: null, wordlessId: "old" };
    const answer = savedEarlierAnswer(sent, { id: "first", name: "“Soups”", href: "/cookbooks/soups" }).data;
    const forOldPages = "“Soups” was saved the first time you sent this. What you changed since then isn't in it. To make a new one, copy anything you want to keep, then open this page again.";
    expect(answer).toMatchObject({ error: forOldPages, errors: { general: forOldPages } });

    openPage(vi.fn().mockResolvedValue(answer));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect((await screen.findAllByText(answer.savedEarlier.message)).length).toBeGreaterThan(0);
    expect(screen.getByText("no answer")).toBeInTheDocument();
    expect(screen.queryByText(forOldPages)).toBeNull();
  });

  it("leaves a server's error to the error page", async () => {
    openPage(vi.fn().mockRejectedValue(new Error("Unexpected Server Error")));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByText("Error page")).toBeInTheDocument();
    expect(screen.queryByText(NETWORK_FAILURE_MESSAGE)).toBeNull();
  });
});

describe("new recipe save recovery", () => {
  const createUrl = "https://spoonjoy.app/new?recipe-create=1";
  const unconfirmed = { errors: { general: "Not confirmed." } };
  it.each([
    ["redirect", redirect("/login")],
    ["abort", new DOMException("Aborted", "AbortError")],
  ])("leaves a thrown %s alone", async (_name, failure) => {
    const request = new Request(createUrl, { method: "POST", body: new FormData() });
    const args = { request, serverAction: async () => { throw failure; } } as ClientActionFunctionArgs;
    await expect(keepPageWhenSaveFails(args, unconfirmed)).rejects.toBe(failure);
  });

  it.each([
    ["500", new UNSAFE_ErrorResponseImpl(500, "Internal Server Error", "bad gateway")],
    ["403 from in front of the server", new UNSAFE_ErrorResponseImpl(403, "Forbidden", "blocked")],
    ["404 from in front of the server", new UNSAFE_ErrorResponseImpl(404, "Not Found", "")],
    ["429", new Response("Slow down", { status: 429 })],
    ["error the server threw", new Error("Unexpected Server Error")],
  ])("keeps the page for a save answered with a %s", async (_name, failure) => {
    const request = new Request(createUrl, { method: "POST", body: new FormData() });
    const args = { request, serverAction: async () => { throw failure; } } as ClientActionFunctionArgs;
    await expect(keepPageWhenSaveFails(args, unconfirmed)).resolves.toMatchObject({ data: unconfirmed, init: { status: 503 } });
  });

  it("does not recover a save the router already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const request = new Request(createUrl, { method: "POST", body: new FormData(), signal: controller.signal });
    const failure = new Error("Unexpected Server Error");
    const args = { request, serverAction: async () => { throw failure; } } as ClientActionFunctionArgs;
    await expect(keepPageWhenSaveFails(args, unconfirmed)).rejects.toBe(failure);
  });

  it("passes through a late success after the router aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    const request = new Request(createUrl, { method: "POST", body: new FormData(), signal: controller.signal });
    const answer = { success: true };
    const args = { request, serverAction: async () => answer } as unknown as ClientActionFunctionArgs;
    await expect(keepPageWhenSaveFails(args, unconfirmed)).resolves.toBe(answer);
  });

  it("preserves an answered 500 with its own form message", async () => {
    const answer = data({ errors: { general: "Try a different image." } }, { status: 500 });
    const request = new Request(createUrl, { method: "POST", body: new FormData() });
    const args = { request, serverAction: async () => answer } as unknown as ClientActionFunctionArgs;
    await expect(keepPageWhenSaveFails(args, unconfirmed)).resolves.toBe(answer);
  });

  it.each([createUrl, "https://spoonjoy.app/new"])("does not read or clone the form body before the server action (%s)", async (url) => {
    const request = new Request(url, { method: "POST", body: new FormData() });
    const clone = vi.spyOn(request, "clone").mockImplementation(() => { throw new Error("body must not be cloned"); });
    const answer = data({ errors: { image: "Image is too large." } }, { status: 413 });
    const serverAction = vi.fn(async () => answer);
    await expect(newRecipeClientAction({ request, serverAction } as never)).resolves.toBe(answer);
    expect(serverAction).toHaveBeenCalledOnce();
    expect(clone).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });

  it.each(["import", "parseIngredients"])("leaves a thrown 500 from %s alone, even with a create marker in the page URL", async (intent) => {
    const form = new FormData();
    form.set("intent", intent);
    const request = new Request(createUrl, { method: "POST", body: form });
    const failure = new Error("Unexpected Server Error");
    const args = { request, serverAction: async () => { throw failure; } } as ClientActionFunctionArgs;
    await expect(newRecipeClientAction(args as never)).rejects.toBe(failure);
  });

  it("leaves a one-time-value page's server error unchanged", async () => {
    const request = new Request("https://spoonjoy.app/settings", { method: "POST", body: new FormData() });
    const valueIn = vi.fn();
    const failure = new Error("Unexpected Server Error");
    const answer = saveOnOneTimePage(
      { request, serverAction: async () => { throw failure; } },
      { valueIn, saved: (_answer, page: object) => page },
    );
    await expect(answer).rejects.toBe(failure);
    expect(valueIn).not.toHaveBeenCalled();
  });
});

describe("a recipe whose save fails before the page can show it saving", () => {
  const unconfirmedInForm = [/isn't confirmed as saved/i, { selector: '[data-slot="form-error"]' }] as const;

  it.each([false, true])("keeps the new recipe and its create token after an unconfirmed 500 (changed: %s)", async (changed) => {
    const user = userEvent.setup();
    const tokens: string[] = [];
    const Stub = createTestRoutesStub([{
      path: "/recipes/new",
      Component: NewRecipe,
      loader: () => ({ visibilityDefault: "PRIVATE" }),
      action: async ({ request, ...rest }) => {
        tokens.push(String((await request.formData()).get("recipeToken")));
        const serverAction = async () => {
          if (tokens.length === 1) throw new Error("Unexpected Server Error");
          return changed
            ? savedEarlierAnswer({ id: "two", sameForm: null }, { id: "one", name: "“Sunday soups”", href: "/recipes/one/edit" }).data
            : { errors: { title: "Check the title." } };
        };
        return newRecipeClientAction({ request, ...rest, serverAction } as never);
      },
    }]);
    render(<><Stub initialEntries={["/recipes/new"]} /><Toaster /></>);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Sunday soups" } });
    fireEvent.change(screen.getByRole("textbox", { name: /description/i }), { target: { value: "For winter" } });
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(await screen.findByText(...unconfirmedInForm)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Sunday soups");
    expect(screen.getByRole("textbox", { name: /description/i })).toHaveValue("For winter");
    await waitFor(() => expect(screen.getByRole("button", { name: "Create recipe" })).toBeEnabled());
    if (changed) await user.clear(screen.getByRole("textbox", { name: "Title" }));
    if (changed) await user.type(screen.getByRole("textbox", { name: "Title" }), "Summer soups");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    await waitFor(() => expect(tokens).toHaveLength(2));
    if (changed) expect(await screen.findByRole("button", { name: "Open it" })).toBeInTheDocument();
    expect(tokens[0]).toMatch(/^[\w-]{8,}$/);
    expect(tokens[1]).toBe(tokens[0]);
  });

  it.each(["before", "after"])("says nothing about kept words once the cook has left (%s the 500 came)", async (left) => {
    const user = userEvent.setup();
    let fail!: () => void;
    const failed = new Promise<never>((_resolve, reject) => { fail = () => reject(new Error("Unexpected Server Error")); });
    let finished = false;
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/new",
        Component: NewRecipe,
        loader: () => ({ visibilityDefault: "PRIVATE" }),
        action: async (args) => {
          const answer = await newRecipeClientAction({ ...args, serverAction: () => failed } as never);
          finished = true;
          return answer;
        },
      },
      { path: "/recipes", Component: () => <h1>My recipes</h1> },
    ]);
    render(<><Stub initialEntries={["/recipes/new"]} /><Toaster /></>);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Sunday soups" } });
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    if (left === "after") {
      await act(async () => fail());
      expect(await screen.findByText(...unconfirmedInForm)).toBeInTheDocument();
    }
    await user.click(screen.getByRole("link", { name: /back to recipes/i }));
    expect(await screen.findByRole("heading", { name: "My recipes" })).toBeInTheDocument();
    if (left === "before") await act(async () => fail());
    await waitFor(() => expect(finished).toBe(true));
    expect(screen.getByRole("heading", { name: "My recipes" })).toBeInTheDocument();
    // Whatever its words: no message about that save, in the page or over it.
    // (The Toaster's own live region is always there, and empty.)
    for (const region of screen.queryAllByRole("alert")) expect(region).toBeEmptyDOMElement();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps saying a save isn't confirmed while the ingredient box reads what was typed", async () => {
    const user = userEvent.setup();
    let parses = 0;
    const Parse = () => {
      const fetcher = useFetcher();
      return <button type="button" onClick={() => void fetcher.submit({ intent: "parseIngredients" }, { method: "post", action: "/recipes/new" })}>Read ingredients</button>;
    };
    const WithParse = createTestRoutesStub([{
      path: "/recipes/new",
      Component: (props) => <><NewRecipe {...props as never} /><Parse /></>,
      loader: () => ({ visibilityDefault: "PRIVATE" }),
      action: async (args) => {
        const parse = (await args.request.clone().formData()).get("intent") === "parseIngredients";
        const serverAction = async () => {
          if (!parse) throw new Error("Unexpected Server Error");
          parses += 1;
          return { parsedIngredients: [] };
        };
        return newRecipeClientAction({ ...args, serverAction } as never);
      },
    }]);
    render(<><WithParse initialEntries={["/recipes/new"]} /><Toaster /></>);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Sunday soups" } });
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    expect(await screen.findByText(...unconfirmedInForm)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Read ingredients" }));
    await waitFor(() => expect(parses).toBe(1));
    expect(screen.getByText(...unconfirmedInForm)).toBeInTheDocument();
  });

  it.each([
    { page: "New recipe", path: "/recipes/new", Component: NewRecipe, save: "Create recipe" },
    { page: "Edit recipe", path: "/recipes/recipe-1/edit", Component: EditRecipe, save: "Save recipe" },
  ])("can be sent again each time it is lost, from $page", async ({ path, Component, save }) => {
    const serverAction = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const Stub = createTestRoutesStub([{
      path: path.replace("recipe-1", ":id"),
      Component,
      loader: () => ({
        recipe: { id: "recipe-1", title: "Lemon rice", description: null, servings: null, steps: [] },
        coverImageUrl: "",
        formattedSteps: [],
      }),
      action: (args) => keepPageWhenLost({ ...args, serverAction: serverAction as never }),
    }]);
    render(<><Stub initialEntries={[path]} /><Toaster /></>);
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }, { timeout: 20_000 }), { target: { value: "Lemon rice" } });

    // act() holds back rendering, so the page never shows the state in between.
    const pressTwiceAndLose = (times: number) => act(async () => {
      const button = screen.getByRole("button", { name: save });
      fireEvent.click(button);
      fireEvent.click(button);
      await vi.waitFor(() => expect(serverAction).toHaveBeenCalledTimes(times), { timeout: 20_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await pressTwiceAndLose(1);
    expect(serverAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: save }), "after the first loss").toBeEnabled();

    await pressTwiceAndLose(2);
    expect(serverAction).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: save }), "after the second loss").toBeEnabled();
  });
});

describe("routes with an action", () => {
  // Pages no in-app form posts to: other services and full-page forms do, or a release check.
  const NO_FORM = [
    "auth.apple.callback.tsx",
    "auth.apple.tsx",
    "auth.github.tsx",
    "auth.google.tsx",
    "auth.oidc.tsx",
    "mcp.tsx",
    "oauth.authorize.tsx",
    "redwood-functions-auth-oauth.tsx",
    "well-known.spoonjoy-release-readiness.tsx",
  ];

  it("keep the page when a form's request is lost", () => {
    const withoutClientAction = readdirSync("app/routes")
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) => {
        const source = readFileSync(`app/routes/${file}`, "utf8");
        return /^export (?:(?:async function|function|const) action\b|\{[^}]*\baction\b)/m.test(source) && !/^export .*\bclientAction\b/m.test(source);
      })
      .sort();
    expect(withoutClientAction).toEqual(NO_FORM);
  });
});
