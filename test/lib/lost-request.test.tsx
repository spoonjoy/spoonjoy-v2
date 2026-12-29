import { readFileSync, readdirSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Form, createMemoryRouter, RouterProvider, useActionData, useLoaderData } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "~/components/ouro/toast/toaster";
import { savedEarlierAnswer } from "~/lib/d1-write-retry.server";
import { keepPageWhenLost } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import EditRecipe from "~/routes/recipes.$id.edit";
import NewRecipe from "~/routes/recipes.new";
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

describe("a recipe whose save fails before the page can show it saving", () => {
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
