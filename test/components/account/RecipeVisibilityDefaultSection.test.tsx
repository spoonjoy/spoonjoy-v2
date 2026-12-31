import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoutesStub, Link, redirect } from "react-router";
import { RecipeVisibilityDefaultSection } from "~/components/account/RecipeVisibilityDefaultSection";
import { Toaster } from "~/components/ouro/toast/toaster";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { clientAction } from "~/routes/account.settings";

/** The messages people see that say `text`: a toast also puts its words in a hidden region for screen readers. */
const messages = (text: string) =>
  screen.queryAllByRole("alertdialog", { hidden: true }).filter((message) => within(message).queryByText(text));
const saidOnce = (text: string) => waitFor(() => expect(messages(text)).toHaveLength(1));

describe("RecipeVisibilityDefaultSection", () => {
  function setup(answer: { success: boolean; intent: string; message?: string }) {
    const posted: Array<Record<string, string>> = [];
    const Stub = createRoutesStub([
      {
        path: "/account/settings",
        Component: () => <RecipeVisibilityDefaultSection value="public" />,
        action: async ({ request }) => {
          const { sendId: _sendId, ...fields } = Object.fromEntries((await request.formData()).entries()) as Record<string, string>;
          posted.push(fields);
          return answer;
        },
      },
    ]);
    render(<Stub initialEntries={["/account/settings"]} />);
    return posted;
  }

  it("saves the default the cook picks and says so", async () => {
    const user = userEvent.setup();
    const posted = setup({ success: true, intent: "setRecipeVisibilityDefault" });

    const group = await screen.findByRole("radiogroup", { name: "Who can see your new recipes" });
    expect(within(group).getByRole("radio", { name: /Public/ })).toBeChecked();
    await user.click(within(group).getByRole("radio", { name: /Only me/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(posted).toEqual([{ intent: "setRecipeVisibilityDefault", visibility: "private" }]);
  });

  it("offers Household as the default", async () => {
    const user = userEvent.setup();
    const posted = setup({ success: true, intent: "setRecipeVisibilityDefault" });

    const group = await screen.findByRole("radiogroup", { name: "Who can see your new recipes" });
    await user.click(within(group).getByRole("radio", { name: /Household/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(posted).toEqual([{ intent: "setRecipeVisibilityDefault", visibility: "household" }]);
  });

  describe("a refused save", () => {
    const REASON = "Choose public, household or only me.";
    const REFUSED = { success: false, intent: "setRecipeVisibilityDefault", error: "invalid_visibility", message: REASON };
    const NOT_SAVED = "Who can see your new recipes wasn't saved.";
    const UNSURE = "Who can see your new recipes may not be saved.";

    afterEach(() => {
      act(() => toast.dismiss());
      cleanup();
      vi.unstubAllGlobals();
    });

    /** The section under the settings page's own clientAction, with each answer held until `answer` gives it. */
    async function open(load: () => unknown = () => null) {
      // Whose account it is, which the page asks after a save.
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
      const sends: { give: (answer: unknown) => void; fail: (error: unknown) => void }[] = [];
      const Stub = createRoutesStub([
        {
          path: "/account/settings",
          loader: load,
          HydrateFallback: () => null,
          ErrorBoundary: () => <p>Error page</p>,
          Component: () => <><RecipeVisibilityDefaultSection value="public" /><Link to="/elsewhere">Leave</Link></>,
          action: (args) => clientAction({ ...args, serverAction: () => new Promise((give, fail) => { sends.push({ give, fail }); }) } as never) as never,
        },
        { path: "/elsewhere", Component: () => <Link to="/account/settings">Settings</Link> },
        { path: "/login", Component: () => <p>Log in</p> },
      ]);
      const user = userEvent.setup();
      render(<><Stub initialEntries={["/account/settings"]} /><Toaster /></>);
      return {
        save: async () => {
          const before = sends.length;
          await user.click(await screen.findByRole("button", { name: "Save" }));
          await waitFor(() => expect(sends).toHaveLength(before + 1));
        },
        go: async (name: "Leave" | "Settings") => {
          await user.click(screen.getByRole("link", { name }));
          await screen.findByRole("link", { name: name === "Leave" ? "Settings" : "Leave" });
        },
        answer: (send: number, given: unknown) => act(async () => {
          if (given instanceof Error || given instanceof Response) sends[send]!.fail(given);
          else sends[send]!.give(given);
        }),
      };
    }

    // A busy database is refused for every settings form alike, so that answer doesn't say which form it was.
    const BUSY = { success: false, error: "temporarily_unavailable", message: "Spoonjoy's database is busy and didn't save that. Try again in a moment." };

    it.each([
      ["why, on the page they went to", REFUSED, true],
      ["why, while they stay", REFUSED, false],
      ["that the database was busy, on the page they went to", BUSY, true],
      ["that the database was busy, while they stay", BUSY, false],
    ])("is said once, with %s", async (_what, refusal, leaves) => {
      const { save, go, answer } = await open();
      await save();
      if (leaves) await go("Leave");
      expect(messages(NOT_SAVED)).toHaveLength(0);
      await answer(0, refusal);
      await saidOnce(NOT_SAVED);
      expect(messages(refusal.message)).toHaveLength(1);
      expect(screen.queryByText("Saved.")).not.toBeInTheDocument();
    });

    it("is said once when they leave while the page reloads after it", async () => {
      let loads = 0;
      const { save, go, answer } = await open(() => (++loads === 1 ? null : new Promise(() => {})));
      await save();
      await answer(0, REFUSED);
      await waitFor(() => expect(loads).toBe(2));
      await go("Leave");
      await saidOnce(NOT_SAVED);
    });

    it.each([["after they left", true], ["while they stay", false]])("because they were signed out says so once, %s", async (_when, leaves) => {
      const { save, go, answer } = await open();
      await save();
      if (leaves) await go("Leave");
      await answer(0, redirect("/login?redirectTo=%2Faccount%2Fsettings"));
      await saidOnce(NOT_SAVED);
      expect(messages("You were signed out. Sign in, then choose it again in Settings.")).toHaveLength(1);
      if (!leaves) expect(await screen.findByText("Log in")).toBeInTheDocument();
    });

    it("leaves a server error to the error page while they are still here", async () => {
      const { save, answer } = await open();
      await save();
      await answer(0, new Error("boom"));
      expect(await screen.findByText("Error page")).toBeInTheDocument();
      expect(messages(UNSURE)).toHaveLength(0);
    });

    it("that is a server error says it may not be saved, on the page they went to", async () => {
      const { save, go, answer } = await open();
      await save();
      await go("Leave");
      await answer(0, new Error("boom"));
      await saidOnce(UNSURE);
      expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
    });

    it("isn't added to the message that a request got no answer", async () => {
      const { save, go, answer } = await open();
      await save();
      await go("Leave");
      await answer(0, new TypeError("Failed to fetch"));
      await saidOnce(NETWORK_FAILURE_MESSAGE);
      expect(screen.queryByText(UNSURE)).not.toBeInTheDocument();
      expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
    });

    it("isn't said about a choice a later save has replaced", async () => {
      const { save, go, answer } = await open();
      await save();
      await go("Leave");
      await go("Settings");
      await save();
      await answer(1, { success: true, intent: "setRecipeVisibilityDefault" });
      expect(await screen.findByText("Saved.")).toBeInTheDocument();
      await go("Leave");
      await answer(0, REFUSED);
      expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
    });
  });
});
