import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { redirect } from "react-router";
import { onActionReport, type ActionReport } from "~/lib/ouro/action-reports";
import { clientAction as editClientAction } from "~/routes/recipes.$id.edit";
import NewRecipe, { clientAction as newClientAction } from "~/routes/recipes.new";
import { createTestRoutesStub } from "../utils";

let reports: ActionReport[] = [];
let unplug = () => {};
beforeEach(() => {
  reports = [];
  unplug = onActionReport((report) => reports.push(report));
});
afterEach(() => unplug());

const outcomes = () => reports.map(({ action, outcome }) => `${action} ${outcome}`);

async function press(serverAction: () => Promise<unknown>, { body = new FormData() as BodyInit, signal }: { body?: BodyInit; signal?: AbortSignal } = {}) {
  const request = new Request("http://localhost/recipes/r1/edit", { method: "POST", body, signal });
  await editClientAction({ request, serverAction } as never).catch(() => undefined);
}

describe("the recipe save's report", () => {
  it.each([
    ["worked when the server opens the saved recipe", async () => { throw redirect("/recipes/r1"); }, "worked"],
    ["failed when the server refuses it", async () => ({ errors: { title: "Title is required" } }), "failed"],
    ["failed when a signed-out cook is sent to sign in", async () => { throw redirect("/login?redirectTo=%2Frecipes%2Fr1%2Fedit"); }, "failed"],
    ["failed when the server breaks", async () => { throw new Response(null, { status: 500 }); }, "failed"],
    ["failed when the connection drops", async () => { throw new TypeError("Failed to fetch"); }, "failed"],
  ])("says it %s", async (_, serverAction, outcome) => {
    await press(serverAction);
    expect(outcomes()).toEqual([`recipe-save ${outcome}`]);
  });

  it("says it was cancelled when the save's request was stopped", async () => {
    const stopped = new AbortController();
    await press(async () => {
      stopped.abort();
      throw new DOMException("stopped", "AbortError");
    }, { signal: stopped.signal });
    expect(outcomes()).toEqual(["recipe-save cancelled"]);
  });

  it("leaves out a step's move or delete on the same page", async () => {
    await press(async () => ({ success: true }), { body: new URLSearchParams({ intent: "deleteStep", stepId: "s1" }) });
    expect(reports).toEqual([]);
  });

  it("covers a new recipe, and nothing else that page sends", async () => {
    await newClientAction({ request: new Request("http://localhost/recipes/new", { method: "POST" }), serverAction: async () => ({}) } as never);
    expect(reports).toEqual([]);

    const Stub = createTestRoutesStub([
      { path: "/recipes/new", Component: NewRecipe, loader: () => ({ visibilityDefault: "public" }), action: ({ request }) => newClientAction({ request, serverAction: async () => redirect("/recipes/r1") } as never) },
      { path: "/recipes/:id", Component: () => <p>Saved</p> },
    ]);
    render(<Stub initialEntries={["/recipes/new"]} />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Title" }), "Soup");
    await userEvent.click(screen.getByRole("button", { name: "Create recipe" }));
    await screen.findByText("Saved");
    await waitFor(() => expect(outcomes()).toEqual(["recipe-save worked"]));
  });
});
