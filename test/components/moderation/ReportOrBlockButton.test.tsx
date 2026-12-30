import { useEffect, useState } from "react";
import { Link, useRouteError } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub } from "../../utils";
import { ReportOrBlockButton } from "~/components/moderation/ReportOrBlockButton";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { clientAction } from "~/routes/moderation";

const toast = vi.hoisted(() => Object.assign(vi.fn(), { dismiss: vi.fn() }));
vi.mock("~/lib/ouro/toast", () => ({ toast }));

beforeEach(() => { toast.mockClear(); toast.dismiss.mockClear(); });
afterEach(cleanup);

/** The moderation page's action as the browser runs it, over what the server answers. */
const moderation = (answer: (fields: Record<string, FormDataEntryValue>) => Promise<unknown>) => ({
  path: "/moderation",
  action: ({ request, params }: { request: Request; params: object }) =>
    clientAction({ request, params, serverAction: async () => answer(Object.fromEntries(await request.formData())) } as never) as never,
});

function renderButton(answer: (fields: Record<string, FormDataEntryValue>) => Promise<unknown>) {
  const Stub = createTestRoutesStub([
    {
      path: "/recipes/r1",
      Component: () => (
        <ReportOrBlockButton targetType="recipe" targetId="r1" chefId="c1" chefUsername="loud_chef" targetLabel="this recipe" triggerTestId="report" />
      ),
    },
    moderation(answer),
  ]);
  render(<Stub initialEntries={["/recipes/r1"]} />);
}

describe("ReportOrBlockButton", () => {
  it("reports the content with a reason and details, then thanks the chef", async () => {
    const user = userEvent.setup();
    const answer = vi.fn(async () => ({ intent: "report", success: true }));
    renderButton(answer);

    await user.click(await screen.findByTestId("report"));
    expect(await screen.findByRole("dialog", { name: "Report this recipe" })).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "Send report" });
    expect(send).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "Spam" }));
    await user.type(screen.getByLabelText("Anything else (optional)"), "ads");
    await user.click(send);

    await waitFor(() =>
      expect(answer).toHaveBeenCalledWith(expect.objectContaining({ intent: "report", targetType: "recipe", targetId: "r1", reason: "spam", details: "ads" })),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/^Thanks\./), { tone: "success" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("blocks the chef", async () => {
    const user = userEvent.setup();
    const answer = vi.fn(async () => ({ intent: "block", success: true }));
    renderButton(answer);

    await user.click(await screen.findByRole("button", { name: "Report" }));
    await user.click(await screen.findByRole("button", { name: "Block @loud_chef" }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(expect.objectContaining({ intent: "block", chefId: "c1" })));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining("You blocked @loud_chef"), { tone: "success" }));
  });

  it("shows the server's error, or a generic one", async () => {
    const user = userEvent.setup();
    const answer = vi.fn()
      .mockResolvedValueOnce({ intent: "block", success: false, error: "You can't block yourself." })
      .mockResolvedValueOnce({ intent: "block", success: false });
    renderButton(answer);

    await user.click(await screen.findByRole("button", { name: "Report" }));
    await user.click(await screen.findByRole("button", { name: "Block @loud_chef" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You can't block yourself.");
    await user.click(screen.getByRole("button", { name: "Block @loud_chef" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Spoonjoy didn't record that and sent back no reason. Try again."));
  });
});

// The person can leave before the answer, or what they hid can go with the page's reload. They still hear, once (#1774).
describe("how a report or block ended, when its button may be gone", () => {
  const THANKS = expect.stringMatching(/^Thanks\./);

  function Page() {
    return (
      <>
        <ReportOrBlockButton targetType="recipe" targetId="r1" chefId="c1" chefUsername="loud_chef" targetLabel="this recipe" />
        <Link to="/elsewhere">Leave</Link>
        <Link to="/slow">Leave slowly</Link>
      </>
    );
  }

  /** Opens the page and sends, with the server's answer held back until `answer` or `fail`. */
  async function send(what: "report" | "block") {
    const user = userEvent.setup();
    let arrive!: () => void;
    const slow = new Promise<null>((resolve) => { arrive = () => resolve(null); });
    let settle!: { resolve: (answer: unknown) => void; reject: (error: unknown) => void };
    const server = vi.fn(() => new Promise<unknown>((resolve, reject) => { settle = { resolve, reject }; }));
    const Stub = createTestRoutesStub([
      { path: "/", Component: Page, ErrorBoundary: () => <p>{`Error page: ${(useRouteError() as Error).message}`}</p> },
      { path: "/elsewhere", Component: () => <p>Another page</p> },
      { path: "/slow", loader: () => slow, Component: () => <p>A slow page</p> },
      moderation(server),
    ]);
    render(<Stub initialEntries={["/"]} />);
    await user.click(await screen.findByRole("button", { name: "Report" }));
    await user.click(await screen.findByRole("radio", { name: "Spam" }));
    await user.click(screen.getByRole("button", { name: what === "report" ? "Send report" : "Block @loud_chef" }));
    await waitFor(() => expect(server).toHaveBeenCalledTimes(1));
    const close = async () => {
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    return {
      user,
      server,
      close,
      startLeaving: async () => {
        await close();
        await user.click(screen.getByRole("link", { name: "Leave slowly" }));
      },
      arrive: async () => {
        await act(async () => arrive());
        await screen.findByText("A slow page");
      },
      leave: async () => {
        await close();
        await user.click(screen.getByRole("link", { name: "Leave" }));
        await screen.findByText("Another page");
      },
      answer: (answer: object) => act(async () => settle.resolve(answer)),
      fail: (error: unknown) => act(async () => settle.reject(error)),
    };
  }

  it("thanks someone who left the page before their report was answered", async () => {
    const sent = await send("report");
    await sent.leave();
    expect(toast).not.toHaveBeenCalled();
    await sent.answer({ intent: "report", success: true });
    expect(toast.mock.calls).toEqual([[THANKS, { tone: "success" }]]);
    expect(screen.getByText("Another page")).toBeInTheDocument();
  });

  it.each([
    ["report recipe r1", "report", "Your report didn't go through.", "That content no longer exists"],
    ["block c1", "block", "Blocking @loud_chef didn't work.", "That chef doesn't exist"],
  ] as const)("says it was refused, and why (%s), to someone who left the page", async (id, what, title, error) => {
    const sent = await send(what);
    await sent.leave();
    await sent.answer({ intent: what, success: false, error });
    expect(toast.mock.calls).toEqual([[title, { id, tone: "destructive", description: error, duration: Infinity }]]);
  });

  it("says a report was refused to someone who closed the dialog and stayed", async () => {
    const sent = await send("report");
    await sent.close();
    await sent.answer({ intent: "report", success: false, error: "That content no longer exists" });
    expect(toast.mock.calls).toEqual([["Your report didn't go through.", expect.objectContaining({ description: "That content no longer exists" })]]);
  });

  it("takes the refusal away when they try again, and never says it twice", async () => {
    const sent = await send("report");
    await sent.close();
    await sent.answer({ intent: "report", success: false, error: "Try later" });
    const { id } = toast.mock.calls[0]![1] as { id: string };
    toast.dismiss.mockClear();
    await sent.user.click(screen.getByRole("button", { name: "Report" }));
    const again = await screen.findByRole("button", { name: "Send report" });
    expect(screen.queryByRole("alert")).toBeNull();
    const added: (string | null)[] = [];
    const watch = new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) added.push(node.textContent); });
    watch.observe(document.body, { childList: true, subtree: true });
    await sent.user.click(again);
    expect(toast.dismiss).toHaveBeenCalledWith(id);
    await waitFor(() => expect(sent.server).toHaveBeenCalledTimes(2));
    watch.disconnect();
    expect(added).not.toContain("Try later");
    await sent.answer({ intent: "report", success: false, error: "Still not" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Still not");
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("says a report failed at the server to someone whose next page is still loading", async () => {
    const sent = await send("report");
    await sent.startLeaving();
    await sent.fail(new Error("the server broke"));
    await sent.arrive();
    expect(toast.mock.calls).toEqual([["Your report didn't go through.", expect.objectContaining({ tone: "destructive" })]]);
  });

  it("tells each of two blocks sent from different pages how it ended", async () => {
    const user = userEvent.setup();
    const block = (chef: string) => <ReportOrBlockButton targetType="chef" targetId={chef} chefId={chef} chefUsername={chef} targetLabel="this chef" />;
    let load!: () => void;
    // The moderation page's code is still loading when the second one is sent.
    const code = new Promise<void>((resolve) => { load = resolve; });
    const { path, action } = moderation(async ({ chefId }) => chefId === "ann" ? { success: true } : { success: false, error: "That chef doesn't exist" });
    const sent = vi.fn();
    const Stub = createTestRoutesStub([
      { path: "/", Component: () => <>{block("ann")}<Link to="/bob">Next chef</Link></> },
      { path: "/bob", Component: () => <>{block("bob")}<Link to="/done">Done</Link></> },
      { path: "/done", Component: () => <p>Another page</p> },
      { path, action: async (args) => { sent(); await code; return action(args); } },
    ]);
    render(<Stub initialEntries={["/"]} />);
    for (const [chef, next] of [["ann", "Next chef"], ["bob", "Done"]] as const) {
      await user.click(await screen.findByRole("button", { name: "Report" }));
      await user.click(await screen.findByRole("button", { name: `Block @${chef}` }));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await user.click(screen.getByRole("link", { name: next }));
    }
    await screen.findByText("Another page");
    expect(sent).toHaveBeenCalledTimes(2);
    await act(async () => load());
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(toast.mock.calls.map(([message]) => message).sort()).toEqual(["Blocking @bob didn't work.", expect.stringContaining("You blocked @ann.")]);
  });

  it("tells how each of two blocks of the same chef ended, when the first got no answer", async () => {
    const user = userEvent.setup();
    const settles: { resolve: (answer: unknown) => void; reject: (error: unknown) => void }[] = [];
    const Stub = createTestRoutesStub([
      { path: "/", Component: Page },
      { path: "/elsewhere", Component: () => <Link to="/">Back</Link> },
      moderation(() => new Promise((resolve, reject) => { settles.push({ resolve, reject }); })),
    ]);
    render(<Stub initialEntries={["/"]} />);
    const block = async () => {
      await user.click(await screen.findByRole("button", { name: "Report" }));
      await user.click(await screen.findByRole("button", { name: "Block @loud_chef" }));
    };
    await block();
    await waitFor(() => expect(settles).toHaveLength(1));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("link", { name: "Leave" }));
    await user.click(await screen.findByRole("link", { name: "Back" }));
    await block();
    await waitFor(() => expect(settles).toHaveLength(2));

    await act(async () => settles[0]!.reject(new TypeError("Failed to fetch")));
    await act(async () => settles[1]!.resolve({ intent: "block", success: true }));
    expect(toast.mock.calls.map(([message]) => message)).toEqual([NETWORK_FAILURE_MESSAGE, expect.stringContaining("You blocked @loud_chef.")]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("leaves a refusal to the dialog while that is open", async () => {
    const sent = await send("block");
    await sent.answer({ intent: "block", success: false, error: "That chef doesn't exist" });
    expect(screen.getByRole("alert")).toHaveTextContent("That chef doesn't exist");
    expect(toast).not.toHaveBeenCalled();
  });

  it("says once that a report got no answer", async () => {
    const sent = await send("report");
    await sent.leave();
    await sent.fail(new TypeError("Failed to fetch"));
    expect(toast.mock.calls).toEqual([[NETWORK_FAILURE_MESSAGE, expect.objectContaining({ tone: "destructive" })]]);
  });

  it("says a report failed at the server to someone who left the page", async () => {
    const sent = await send("report");
    await sent.leave();
    await sent.fail(new Error("the server broke"));
    expect(toast.mock.calls).toEqual([["Your report didn't go through.", expect.objectContaining({ description: expect.stringContaining("no reason") })]]);
    expect(screen.getByText("Another page")).toBeInTheDocument();
  });

  it("leaves a failure at the server to the error page while they are on it", async () => {
    const sent = await send("report");
    await sent.fail(new Error("the server broke"));
    expect(await screen.findByText("Error page: the server broke")).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it("thanks them once when the answer and the page without the button arrive together", async () => {
    const user = userEvent.setup();
    function HidingPage() {
      const [hidden, setHidden] = useState(false);
      useEffect(() => {
        const hide = () => setHidden(true);
        window.addEventListener("test:hide", hide);
        return () => window.removeEventListener("test:hide", hide);
      }, []);
      return hidden ? <p>You've hidden this recipe.</p> : <Page />;
    }
    const { path, action } = moderation(async () => ({ intent: "report", success: true }));
    const Stub = createTestRoutesStub([
      { path: "/", Component: HidingPage },
      { path, action: async (args) => {
        const answer = await action(args);
        act(() => { window.dispatchEvent(new Event("test:hide")); });
        return answer;
      } },
    ]);
    render(<Stub initialEntries={["/"]} />);
    await user.click(await screen.findByRole("button", { name: "Report" }));
    await user.click(await screen.findByRole("radio", { name: "Spam" }));
    await user.click(screen.getByRole("button", { name: "Send report" }));
    expect(await screen.findByText("You've hidden this recipe.")).toBeInTheDocument();
    expect(toast.mock.calls).toEqual([[THANKS, { tone: "success" }]]);
  });
});
