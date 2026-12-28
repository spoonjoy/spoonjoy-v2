import type { ComponentType } from "react";
import { redirect, useFetchers, useNavigation, type ClientActionFunctionArgs } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub } from "../utils";
import { Toaster } from "~/components/ouro/toast/toaster";
import { savedEarlierAnswer } from "~/lib/d1-write-retry.server";
import { keepPageWhenLost } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import NewCookbook from "~/routes/cookbooks.new";
import NewSmartCookbook from "~/routes/cookbooks.smart.new";
import Households from "~/routes/households._index";
import HouseholdLists from "~/routes/households.$id.lists._index";
import NewRecipe from "~/routes/recipes.new";
import NewStep from "~/routes/recipes.$id.steps.new";

// Each create form, with the field its write token travels in.
const forms = [
  { name: "New cookbook", page: NewCookbook, loaded: null, field: /Cookbook Title/, press: "Create cookbook", token: "cookbookToken" },
  { name: "New smart cookbook", page: NewSmartCookbook, loaded: { choices: [], titleMaxLength: 80 }, field: /Title/, press: "Create smart cookbook", token: "token" },
  { name: "New household", page: Households, loaded: { households: [], maxNameLength: 60 }, field: /Household name/, press: "Create household", token: "token" },
  { name: "New shared list", page: HouseholdLists, loaded: { household: { id: "h1", name: "Home" }, canEdit: true, lists: [] }, field: /List name/, press: "Make list", token: "token" },
  { name: "New recipe", page: NewRecipe, loaded: null, field: /^Title/, press: "Create recipe", token: "recipeToken" },
  { name: "New step", page: NewStep, loaded: { recipe: { id: "r1", title: "Soup" }, nextStepNum: 1, availableSteps: [] }, field: /Description/, press: /Create/, token: "stepToken" },
];

/** There while a send, or the page's reload after one, is still going. */
function Busy() {
  const busy = [useNavigation(), ...useFetchers()].some(({ state }) => state !== "idle");
  return busy ? <p data-testid="busy" /> : null;
}

describe("a create form's write token", () => {
  afterEach(cleanup);

  it.each(forms)("$name keeps it until the page has said what an earlier send saved", async ({ page, loaded, field, press, token }) => {
    const user = userEvent.setup();
    // As React Router hands them to a page, without their status.
    const answers = [
      // Lost, then refused, then told of the first send, whose answer never came, and then sent as a new one.
      { answer: () => { throw new TypeError("Load failed"); }, shows: NETWORK_FAILURE_MESSAGE },
      { answer: () => ({ error: "Not now.", errors: { general: "Not now." } }), shows: "Not now." },
      { answer: () => savedEarlierAnswer({ id: "two", sameForm: null }, { id: "one", name: "“One”", href: "/one" }).data, shows: /“One” was saved the first time you sent this/ },
      { answer: () => redirect("/made"), shows: "Made" },
    ];
    const tokens: string[] = [];
    const Page = page as ComponentType<{ loaderData: unknown }>;
    const Stub = createTestRoutesStub([
      {
        path: "/new",
        Component: () => <><Page loaderData={loaded} /><Busy /><Toaster /></>,
        loader: () => loaded,
        action: async ({ request, ...rest }) => {
          tokens.push(String((await request.formData()).get(token)));
          const serverAction = async () => answers[tokens.length - 1]!.answer();
          return keepPageWhenLost({ request, ...rest, serverAction } as unknown as ClientActionFunctionArgs);
        },
      },
      { path: "/made", Component: () => <p>Made</p> },
    ]);
    render(<Stub initialEntries={["/new"]} />);
    await user.type(await screen.findByLabelText(field), "Two");
    for (const { shows } of answers) {
      const button = await screen.findByRole("button", { name: press });
      await waitFor(() => expect(button).toBeEnabled());
      await user.click(button);
      expect((await screen.findAllByText(shows)).length).toBeGreaterThan(0);
      // The message shows a moment before the page has the answer, and with it the new token.
      await waitFor(() => expect(screen.queryByTestId("busy")).toBeNull());
    }

    expect(tokens).toHaveLength(4);
    expect(tokens[0]).toMatch(/^[\w-]{8,}$/);
    expect(tokens.slice(0, 3)).toEqual([tokens[0], tokens[0], tokens[0]]);
    expect(tokens[3]).toMatch(/^[\w-]{8,}$/);
    expect(tokens[3]).not.toBe(tokens[0]);
  });
});
