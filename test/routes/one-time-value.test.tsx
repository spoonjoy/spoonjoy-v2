import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, data, Outlet, redirect, RouterProvider, useFetcher, useLoaderData, useRouteError, UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteErrorContent } from "~/components/errors/route-error";
import { OuroRouterLink } from "~/components/navigation/ouro-router-link";
import { Toaster } from "~/components/ouro/toast/toaster";
import { useCurrentAnswer } from "~/hooks/use-current-answer";
import { saveOnOneTimePage } from "~/lib/one-time-save";
import { hearAccount, keepOneTimeValue, noteRootAsked, notingWhenItBegan, oneTimeClock, revokeOneTimeValue, useAccountInTab, useShowsOneTimeValue } from "~/lib/one-time-value";
import { keepPageWhenReloadFails, useQuietReload } from "~/lib/quiet-reload";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { toast } from "~/lib/ouro/toast";
import * as serverRoute from "~/routes/account.server-settings";
import * as accountRoute from "~/routes/account.settings";
import * as householdRoute from "~/routes/households.$id";
import { clientAction as moderationAction } from "~/routes/moderation";

// jsdom has no passkeys, so adding one is answered here; the page's part, loading itself again, is real.
vi.mock("~/lib/webauthn-client", async (original) => ({
  ...(await original<typeof import("~/lib/webauthn-client")>()),
  browserSupportsPasskeys: () => true,
  registerPasskey: () => addPasskey(),
}));
const addPasskey = vi.hoisted(() => vi.fn(async (): Promise<{ ok: true } | { ok: false; error: string }> => ({ ok: true })));
// Notifications are on in this browser, so their switches work.
vi.mock("~/lib/push-client", async (original) => ({ ...(await original<typeof import("~/lib/push-client")>()), isPushSupported: () => ({ supported: true }) }));

// Most tests say nothing about the account, and the server can't either.
beforeEach(() => tabIs("down"));

afterEach(() => {
  act(() => toast.dismiss());
  cleanup();
  vi.unstubAllGlobals();
});

/** The server's answer when the tab asks whose account it is: `nobody` when signed out, `down` when it can't say. */
function tabIs(who: string) {
  const status = { nobody: 401, down: 503 }[who] ?? 200;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(status === 200 ? { data: { id: who } } : {}, { status })));
}

const outage = () => new ErrorResponse(500, "Internal Server Error", null);

/** A promise to end or fail later. */
function hold() {
  let settle = { end: () => {}, fail: (_error: unknown) => {} };
  const promise = new Promise<void>((resolve, reject) => { settle = { end: resolve, fail: reject }; });
  return { promise, end: () => act(async () => settle.end()), fail: (error: unknown = outage()) => act(async () => settle.fail(error)) };
}

function ErrorPage() {
  // As the app's shell does, so its links stay in the tab.
  return <OuroProvider linkComponent={OuroRouterLink}><RouteErrorContent error={useRouteError()} /></OuroProvider>;
}

type RouteModule = { default: unknown; clientAction: unknown; clientLoader: unknown };

/** The page in a router that runs its clientAction and clientLoader, as a browser does, with the server's part played by `load` and `answer`. */
async function openPage(route: RouteModule, path: string, pattern: string, first: unknown) {
  const load = vi.fn(async (): Promise<unknown> => first);
  const answer = vi.fn(async (_intent: string): Promise<unknown> => ({ success: true }));
  const run = route as { default: () => React.JSX.Element; clientAction: (args: unknown) => Promise<unknown>; clientLoader: (args: unknown) => unknown };
  const router = createMemoryRouter([{
    id: "root", path: "/", Component: Outlet, errorElement: <ErrorPage />,
    children: [
      {
        id: "page", path: pattern, Component: run.default,
        loader: ({ request }) => run.clientLoader({ request, serverLoader: load }),
        action: async ({ request }) => {
          let status = 200;
          const answered = await run.clientAction({
            request,
            serverAction: async () => {
              const sent = await answer(String((await request.clone().formData()).get("intent"))) as { init?: { status?: number }; data?: unknown } | null;
              if (!sent?.init) return sent;
              status = sent.init.status!;
              return sent.data;
            },
          });
          return status === 200 ? answered : data(answered, { status });
        },
      },
      { id: "routes/moderation", path: "moderation", action: ({ request }) => moderationAction({ request, serverAction: () => answer("unblock") } as never) as never },
      { path: "elsewhere", element: <p>Elsewhere</p> },
    ],
  }], { initialEntries: [path], hydrationData: { loaderData: { page: first } } });
  render(<><RouterProvider router={router} /><Toaster /></>);
  const go = (fields: Record<string, string>) => router.navigate(path, { formMethod: "post", formData: Object.entries(fields).reduce((form, [name, value]) => (form.set(name, value), form), new FormData()) });
  const send = (fields: Record<string, string>) => act(() => go(fields));
  /** Sends without waiting for the answer. */
  const start = (fields: Record<string, string>) => act(async () => void go(fields));
  return { user: userEvent.setup(), load, answer, router, send, start };
}

const CREDENTIAL = { id: "cred1", name: "Moving my kitchen", tokenPrefix: "sj_new", scopes: ["kitchen:read"], createdAt: "2026-06-01T00:00:00.000Z", lastUsedAt: null, expiresAt: null };
const accountPage = (apiCredentials: unknown[] = [], viewerId = "u1") => ({
  viewerId, blockedChefs: [{ id: "c9", username: "noisy" }],
  user: { id: viewerId, email: "cook@example.com", username: "cook", hasPassword: true, oauthAccounts: [], photoUrl: null, passkeys: [], apiCredentials },
  notifications: { pushSubscribed: true },
});
const TOKEN = () => ({
  success: true, intent: "createApiToken", message: "Ready",
  token: { id: "cred1", name: "Moving my kitchen", secret: "sj_shown_once" }, credential: CREDENTIAL, viewerId: "u1",
});

describe("a new token", () => {
  const openAccount = () => openPage(accountRoute, "/account/settings", "account/settings", accountPage());
  const makeToken = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Make token" }));

  it.each(["before", "after"])("is on the error page when a passkey's reload fails %s the token arrives, and back on the page once it loads", async (when) => {
    const { user, load, answer, router } = await openAccount();
    const passkeyLoad = hold();
    load.mockImplementationOnce(() => passkeyLoad.promise);
    await user.click(screen.getByRole("button", { name: "Add a passkey" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const made = hold();
    const tokenLoad = hold();
    answer.mockImplementationOnce(() => made.promise.then(TOKEN));
    load.mockImplementationOnce(() => tokenLoad.promise.then(() => accountPage([CREDENTIAL])));
    await makeToken(user);
    if (when === "after") {
      await made.end();
      expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    }
    await passkeyLoad.fail();
    expect(await screen.findByRole("heading", { name: "That's on our side." })).toBeInTheDocument();
    if (when === "before") await made.end();
    expect(await screen.findByRole("textbox", { name: "Token" })).toHaveValue("sj_shown_once");
    expect(screen.getByText("Your new token is ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    await tokenLoad.end();
    expect(screen.getByRole("textbox", { name: "Token" })).toHaveValue("sj_shown_once");
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await act(() => router.navigate("/account/settings"));
    expect(await screen.findByRole("button", { name: "Copy token" })).toBeInTheDocument();
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  /** A token made, its page loaded again, and then the page lost to an ordinary save's failed reload. */
  async function loseThePage(before = async (_page: Awaited<ReturnType<typeof openAccount>>) => {}, error: unknown = outage()) {
    const page = await openAccount();
    page.answer.mockImplementationOnce(async () => TOKEN());
    page.load.mockResolvedValue(accountPage([CREDENTIAL]));
    await makeToken(page.user);
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    await waitFor(() => expect(page.load).toHaveBeenCalledTimes(1));
    await before(page);
    page.load.mockRejectedValue(error);
    await page.send({ intent: "updateUserInfo" });
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    return page;
  }

  it("is on the error page after a later save's failed reload, until the person leaves", async () => {
    const { router, load } = await loseThePage();
    expect(screen.getByRole("textbox", { name: "Token" })).toHaveValue("sj_shown_once");
    await act(() => router.navigate("/elsewhere"));
    expect(await screen.findByText("Elsewhere")).toBeInTheDocument();
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await act(() => router.navigate("/account/settings"));
    expect(await screen.findByRole("button", { name: "Make token" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it.each([401, 403, 404])("isn't on a refusal's page (%s), as when they were signed out", async (status) => {
    await loseThePage(undefined, new ErrorResponse(status, "Refused", ""));
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
  });

  it.each(["Revoke Moving my kitchen", "Sign out everywhere"])("isn't on the error page after %s", async (name) => {
    await loseThePage(async ({ user, load }) => {
      load.mockRejectedValue(outage());
      await user.click(await screen.findByRole("button", { name }));
      const confirm = screen.queryByRole("button", { name: "Confirm sign out everywhere" });
      if (confirm) await user.click(confirm);
      await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    });
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
    // It surely ended, so nothing says it may still work.
    expect(screen.queryByText(/hasn't confirmed/)).toBeNull();
  });

  it("leaves the page when a later load no longer lists it, as when it was revoked in another tab", async () => {
    const { user, load, answer, send } = await openAccount();
    answer.mockImplementationOnce(async () => TOKEN());
    load.mockResolvedValueOnce(accountPage([CREDENTIAL]));
    await makeToken(user);
    expect(await screen.findByRole("button", { name: "Revoke Moving my kitchen" })).toBeInTheDocument();
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
  });

  it("stays while the page's list is older than it, whatever stopped the reload", async () => {
    const { user, load, answer, send } = await openAccount();
    answer.mockImplementationOnce(async () => TOKEN());
    load.mockImplementationOnce(() => hold().promise);
    await makeToken(user);
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  it("is still there, with the reason, when making another is refused", async () => {
    const { user, load, answer } = await openAccount();
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    answer.mockImplementationOnce(async () => TOKEN());
    await makeToken(user);
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Make token" })).toBeEnabled());
    answer.mockImplementationOnce(async () => data({ success: false, intent: "createApiToken", message: "Try again soon." }, { status: 503 }));
    await makeToken(user);
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  /** A new token on its page, which has loaded again and lists it. */
  async function showToken() {
    const page = await openAccount();
    page.answer.mockImplementationOnce(async () => TOKEN());
    page.load.mockResolvedValue(accountPage([CREDENTIAL]));
    await makeToken(page.user);
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Revoke Moving my kitchen" })).toBeInTheDocument();
    return page;
  }

  const DISCONNECT = { intent: "changePassword", revokeConnections: "on" };

  it("is off the screen while a password change that disconnects it is under way, and back at once when that is refused", async () => {
    const { answer, load, start } = await showToken();
    const changed = hold();
    answer.mockImplementationOnce(() => changed.promise.then(() => ({ success: false, error: "invalid_current_password", message: "Your current password is incorrect" })));
    load.mockImplementation(() => hold().promise);
    await start(DISCONNECT);
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    await changed.end();
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it("stays off the screen, and off the error page, when it was revoked before, in another tab", async () => {
    const { user, answer, load, send } = await showToken();
    answer.mockResolvedValueOnce({ success: false, error: "credential_not_found", message: "Already revoked." });
    load.mockRejectedValue(outage());
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
    expect(screen.queryByText(/hasn't confirmed/)).toBeNull();
    load.mockResolvedValue(accountPage());
    await send({ intent: "updateUserInfo" });
    expect(await screen.findByRole("button", { name: "Make token" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it.each([["wasn't", [CREDENTIAL], 1], ["was", [], 0]])("is off the screen when its revoke finds the database busy, until the page has loaded by itself: it %s revoked", async (_case, listed, shown) => {
    const { user, answer, load } = await showToken();
    answer.mockResolvedValueOnce(data({ success: false, error: "temporarily_unavailable", message: "Try again soon." }, { status: 503 }));
    const reload = hold();
    const loads = load.mock.calls.length;
    load.mockImplementation(() => reload.promise.then(() => accountPage(listed)));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(loads + 1));
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await reload.end();
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Revoke Moving my kitchen" })).toHaveLength(shown));
    expect(screen.queryAllByText("sj_shown_once")).toHaveLength(shown);
  });

  it.each([
    ["sends them to sign in", () => redirect("/elsewhere"), "down", 1],
    // Signed out, the tab is nobody's, so the token is gone for good.
    ["finds them signed out", () => redirect("/elsewhere"), "nobody", 0],
    ["is refused", () => { throw new ErrorResponse(403, "Refused", ""); }, "u1", 1],
  ])("keeps the person on the page, able to send a lost save again, when the load that settles it %s", async (_case, refuse, who, shown) => {
    const { answer, load, send, router } = await showToken();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const loads = load.mock.calls.length;
    load.mockImplementation(async () => { tabIs(who); throw refuse(); });
    await send(DISCONNECT);
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(loads));
    await waitFor(() => expect(router.state.revalidation).toBe("idle"));
    expect(router.state.location.pathname).toBe("/account/settings");
    expect(screen.getByRole("button", { name: "Make token" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    // That load asked whose account the tab is, so nothing after it needs to.
    tabIs("down");
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(router.state.navigation.state).toBe("idle"));
    await waitFor(() => expect(screen.queryAllByText("sj_shown_once")).toHaveLength(shown));
  });

  it("isn't said to have been ended on the error page when only whose account the tab is isn't sure", async () => {
    const { answer, load, start } = await showToken();
    const saving = hold();
    answer.mockImplementationOnce(() => saving.promise.then(() => ({ success: true })));
    load.mockRejectedValue(outage());
    await start({ intent: "updateUserInfo" });
    tabIs("nobody");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    tabIs("down");
    await saving.end();
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
    expect(screen.queryByText(/hasn't confirmed/)).toBeNull();
  });

  it("is reached by trying again from the error page, when a revoke and the loads after it failed", async () => {
    const { user, answer, load, send, router } = await showToken();
    answer.mockResolvedValueOnce(data({ success: false, error: "temporarily_unavailable", message: "Try again soon." }, { status: 503 }));
    const loads = load.mock.calls.length;
    load.mockRejectedValue(outage());
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(loads + 1));
    await waitFor(() => expect(router.state.revalidation).toBe("idle"));
    await act(async () => {});
    await send({ intent: "updateUserInfo" });
    expect(await screen.findByText(/hasn't confirmed whether your new link or token still works/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await user.click(screen.getByRole("link", { name: "Try again" }));
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    expect(screen.queryByText(/hasn't confirmed/)).toBeNull();
  });

  it.each([
    ["it was changed and disconnected everything", {}, 0],
    ["it was changed before, which disconnected nothing now", { alreadyChanged: true }, 1],
  ])("is only said to be in doubt on the error page after a password change when it is: %s", async (_case, more, doubted) => {
    const { answer, load, send } = await showToken();
    answer.mockResolvedValueOnce({ success: true, intent: "changePassword", message: "Changed.", ...more });
    load.mockRejectedValue(outage());
    await send(DISCONNECT);
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    expect(screen.queryAllByText(/hasn't confirmed/)).toHaveLength(doubted);
  });

  it("comes back after a password change that turned out to be made before, and so disconnected nothing", async () => {
    const { answer, send } = await showToken();
    answer.mockResolvedValueOnce({ success: true, intent: "changePassword", message: "Your password was already changed to this one.", alreadyChanged: true });
    await send(DISCONNECT);
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it.each(["focus", "pageshow", "visibilitychange"])("goes when the person comes back to the tab (%s) and it is another account's", async (event) => {
    await showToken();
    tabIs("u2");
    act(() => void window.dispatchEvent(new Event(event)));
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
  });

  it("goes when a passkey is refused because the tab is signed out", async () => {
    const { user } = await showToken();
    tabIs("nobody");
    addPasskey.mockResolvedValueOnce({ ok: false, error: "Please sign in." });
    await user.click(screen.getByRole("button", { name: "Add a passkey" }));
    expect(await screen.findByText("Please sign in.")).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("goes when a notification switch is refused because the tab is signed out", async () => {
    const { user } = await showToken();
    tabIs("nobody");
    await user.click(screen.getAllByRole("switch")[0]!);
    expect((await screen.findAllByText(/That setting is back as it was/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
  });

  it("isn't on the error page when unblocking a chef fails in a tab that is another account's by now", async () => {
    const { user, answer } = await showToken();
    tabIs("u2");
    answer.mockRejectedValueOnce(outage());
    await user.click(screen.getByRole("button", { name: "Unblock" }));
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
  });

  it.each([["lists it still", true], ["no longer lists it", false]])("stays off the screen after a revoke whose answer is lost, until the page has loaded by itself and %s", async (_case, listed) => {
    const { user, answer, load, send } = await showToken();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const reload = hold();
    const loads = load.mock.calls.length;
    load.mockImplementation(() => reload.promise.then(() => accountPage(listed ? [CREDENTIAL] : [])));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Revoke Moving my kitchen" })).toBeEnabled());
    await waitFor(() => expect(load).toHaveBeenCalledTimes(loads + 1));
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await reload.end();
    if (listed) expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    else await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke Moving my kitchen" })).toBeNull());
    expect(screen.queryAllByText("sj_shown_once")).toHaveLength(listed ? 1 : 0);
    // Decided, a page that fails to load later says the same.
    load.mockRejectedValue(outage());
    await send({ intent: "updateUserInfo" });
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryAllByRole("textbox", { name: "Token" })).toHaveLength(listed ? 1 : 0);
  });

  it.each([
    ["Sign out everywhere", { intent: "signOutEverywhere" }],
    ["a password change that signs out what is connected", { intent: "changePassword", revokeConnections: "on" }],
  ])("never shows when it arrives after %s was sent and the page fails to load", async (_case, fields) => {
    const { user, answer, load, send } = await openAccount();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : { success: true }));
    load.mockRejectedValue(outage());
    await makeToken(user);
    await send(fields);
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    await made.end();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
  });

  it("comes back when a revoke of everything raced it, and the page still lists it", async () => {
    const { user, answer, load, send } = await openAccount();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : { success: true }));
    await makeToken(user);
    await send({ intent: "signOutEverywhere" });
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await made.end();
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it("stays through a password change that keeps what is connected", async () => {
    const { answer, load, send } = await showToken();
    answer.mockResolvedValue({ success: true });
    load.mockRejectedValue(outage());
    await send({ intent: "changePassword" });
    expect(await screen.findByRole("textbox", { name: "Token" })).toHaveValue("sj_shown_once");
  });

  it("goes when the page comes back as another account's, signed in from another tab", async () => {
    const { load, send } = await showToken();
    load.mockResolvedValue(accountPage([CREDENTIAL], "u2"));
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
  });

  describe.each([["the same account", "u1", 1], ["another account", "u2", 0], ["nobody", "nobody", 0], ["an account the server can't name", "down", 1]])("in a tab that is now %s's", (_case, who, shown) => {
    it.each([400, 401, 503])("after a save refused with %s", async (status) => {
      const { answer, send } = await showToken();
      tabIs(who);
      answer.mockResolvedValue(data({ success: false, message: "Not now." }, { status }));
      await send({ intent: "updateUserInfo" });
      await waitFor(() => expect(screen.queryAllByText("sj_shown_once")).toHaveLength(shown));
      expect(fetch).toHaveBeenCalledWith("/api/v1/me", expect.anything());
    });

    it.each([
      ["a save whose reload fails", async ({ load, send }: Awaited<ReturnType<typeof showToken>>) => { load.mockRejectedValue(outage()); await send({ intent: "updateUserInfo" }); }],
      ["a save that fails", async ({ answer, send }: Awaited<ReturnType<typeof showToken>>) => { answer.mockRejectedValue(outage()); await send({ intent: "updateUserInfo" }); }],
      ["a load that fails", async ({ load, router }: Awaited<ReturnType<typeof showToken>>) => { load.mockRejectedValue(outage()); await act(() => router.navigate("/account/settings")); }],
    ])("on the error page after %s", async (_name, fail) => {
      const page = await showToken();
      tabIs(who);
      await fail(page);
      expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
      expect(screen.queryAllByRole("textbox", { name: "Token" })).toHaveLength(shown);
    });
  });

  it("leaves what is typed for the next one, however its revoke ends, and only a new token empties the form", async () => {
    const { user, answer, load } = await showToken();
    const name = () => screen.getByRole("textbox", { name: "Name" });
    await user.type(name(), "Laptop");
    answer.mockResolvedValueOnce(data({ success: false, message: "Not now." }, { status: 503 }));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    expect(await screen.findByText("Not now.")).toBeInTheDocument();
    expect(name()).toHaveValue("Laptop");
    load.mockResolvedValue(accountPage());
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    expect(name()).toHaveValue("Laptop");
    answer.mockResolvedValueOnce({ ...TOKEN(), token: { id: "cred2", name: "Laptop", secret: "sj_second" }, credential: { ...CREDENTIAL, id: "cred2" } });
    load.mockResolvedValue(accountPage([{ ...CREDENTIAL, id: "cred2" }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Make token" })).toBeEnabled());
    await makeToken(user);
    expect(await screen.findByText("sj_second")).toBeInTheDocument();
    expect(name()).toHaveValue("");
  });

  it("doesn't leave the reason no token was made beside a later save's outcome", async () => {
    const { user, answer, send } = await openAccount();
    answer.mockResolvedValueOnce(data({ success: false, intent: "createApiToken", message: "Try again soon." }, { status: 503 }));
    await makeToken(user);
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(screen.queryByText("Try again soon.")).toBeNull());
  });

  it("shows without an earlier save's outcome, and neither does a refusal to make another", async () => {
    const { user, answer, load, send } = await openAccount();
    const revokedOld = async () => {
      answer.mockResolvedValueOnce({ success: true, intent: "revokeApiCredential", message: "API credential revoked" });
      await send({ intent: "revokeApiCredential", credentialId: "old" });
      expect(await screen.findByText("API credential revoked")).toBeInTheDocument();
    };
    await revokedOld();
    answer.mockResolvedValueOnce(data({ success: false, intent: "createApiToken", message: "Try again soon." }, { status: 503 }));
    await makeToken(user);
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    expect(screen.queryByText("API credential revoked")).toBeNull();
    await revokedOld();
    expect(screen.queryByText("Try again soon.")).toBeNull();
    answer.mockImplementationOnce(async () => TOKEN());
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await makeToken(user);
    expect(await screen.findByText("Moving my kitchen is ready")).toBeInTheDocument();
    expect(screen.queryByText("API credential revoked")).toBeNull();
  });

  it("doesn't leave the reason no token was made beside a next try that got no answer", async () => {
    const { user, answer } = await openAccount();
    answer.mockResolvedValueOnce(data({ success: false, intent: "createApiToken", message: "Try again soon." }, { status: 503 }));
    await makeToken(user);
    expect(await screen.findByText("Try again soon.")).toBeInTheDocument();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await makeToken(user);
    await waitFor(() => expect(screen.queryByText("Try again soon.")).toBeNull());
  });

  it("isn't kept when another account signed in while its answer was on the way", async () => {
    const { user, answer, load, send } = await openAccount();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : { success: true }));
    await makeToken(user);
    load.mockResolvedValue(accountPage([], "u2"));
    await send({ intent: "updateUserInfo" });
    await made.end();
    await waitFor(() => expect(screen.getByRole("button", { name: "Make token" })).toBeEnabled());
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("isn't kept when another account signed in while its answer was on the way, and only the tab's own check can say so", async () => {
    const { user, answer, load } = await openAccount();
    const made = hold();
    answer.mockImplementationOnce(() => made.promise.then(TOKEN));
    await makeToken(user);
    tabIs("u2");
    load.mockImplementation(() => hold().promise);
    await made.end();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("goes when a load that began as another account, before its answer, lands after it", async () => {
    const { user, answer, load, start } = await openAccount();
    const made = hold();
    const other = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : { success: true }));
    await makeToken(user);
    load.mockImplementationOnce(() => other.promise.then(() => accountPage([], "u2"))).mockImplementation(() => hold().promise);
    await start({ intent: "updateUserInfo" });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await made.end();
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    await other.end();
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
  });

  it("is gone for good once a load leaves it out, though a save that might have ended it is refused after", async () => {
    const { answer, load, start, send } = await showToken();
    const refused = hold();
    answer.mockImplementation(async (intent) => (intent === "changePassword" ? refused.promise.then(() => ({ success: false, error: "invalid_current_password", message: "Your current password is incorrect" })) : { success: true }));
    await start(DISCONNECT);
    load.mockResolvedValue(accountPage());
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke Moving my kitchen" })).toBeNull());
    load.mockRejectedValue(outage());
    await refused.end();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await send({ intent: "updateUserInfo" });
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
  });

  it.each(["before", "after"])("stays when the tab's check is refused %s a password change that gave the tab a new session is answered", async (when) => {
    const { answer, start } = await showToken();
    const changed = hold();
    const asked = hold();
    answer.mockImplementationOnce(() => changed.promise.then(() => ({ success: true, intent: "changePassword" })));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "u1" } })).mockImplementationOnce(() => asked.promise.then(() => Response.json({}, { status: 401 }))));
    act(() => void window.dispatchEvent(new Event("focus")));
    await start({ intent: "changePassword" });
    for (const next of when === "before" ? [asked, changed] : [changed, asked]) await next.end();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it("asks again when the tab's check is refused after a password change whose own check got no answer", async () => {
    const { load, start } = await showToken();
    load.mockImplementation(() => hold().promise);
    const asked = hold();
    const again = hold();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 }))
      .mockImplementationOnce(() => asked.promise.then(() => Response.json({}, { status: 401 })))
      .mockImplementationOnce(async () => Response.json({}, { status: 503 }))
      .mockImplementationOnce(() => again.promise.then(() => Response.json({ data: { id: "u1" } }))));
    act(() => void window.dispatchEvent(new Event("focus")));
    await start({ intent: "changePassword" });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await asked.end();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await again.end();
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it("goes when another tab signed out, though a save here never gets its answer", async () => {
    const { answer, load, start } = await showToken();
    load.mockImplementation(() => hold().promise);
    const never = hold();
    answer.mockImplementationOnce(() => never.promise);
    await start({ intent: "updateUserInfo" });
    tabIs("nobody");
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    await never.end();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("isn't shown when it arrives after everything was signed out, though the person left the page and came back meanwhile", async () => {
    const { user, answer, load, router, send } = await openAccount();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : { success: true }));
    await makeToken(user);
    await send({ intent: "signOutEverywhere" });
    await act(() => router.navigate("/elsewhere"));
    expect(screen.getByText("Elsewhere")).toBeInTheDocument();
    await act(() => router.navigate("/account/settings"));
    const reload = hold();
    load.mockImplementation(() => reload.promise.then(() => accountPage()));
    const loads = load.mock.calls.length;
    await made.end();
    // The answer is in, and the load that will leave the token out isn't.
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(loads));
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await reload.end();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("isn't shown when it arrives after another tab signed out, though another save here never gets its answer", async () => {
    const { user, answer, load } = await openAccount();
    const made = hold();
    const never = hold();
    answer.mockImplementation(async (intent) => (intent === "createApiToken" ? made.promise.then(TOKEN) : never.promise));
    await makeToken(user);
    // Unblocking goes through its own fetcher, so it doesn't drop the token's answer.
    await user.click(screen.getByRole("button", { name: "Unblock" }));
    load.mockImplementation(() => hold().promise);
    tabIs("nobody");
    await made.end();
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    await never.end();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });

  it("doesn't bring back why it wasn't revoked over a later save's refusal, when asking whose account the tab is takes long", async () => {
    const { user, answer } = await showToken();
    const asked = hold();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })).mockImplementationOnce(() => asked.promise.then(() => Response.json({}, { status: 503 }))));
    answer.mockResolvedValueOnce(data({ success: false, message: "Not now." }, { status: 503 }));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Not now.")).toBeInTheDocument();
    addPasskey.mockResolvedValueOnce({ ok: false, error: "Not this passkey." });
    await user.click(screen.getByRole("button", { name: "Add a passkey" }));
    expect(await screen.findByText("Not this passkey.")).toBeInTheDocument();
    await asked.end();
    expect(screen.getByText("Not this passkey.")).toBeInTheDocument();
    expect(screen.queryByText("Not now.")).toBeNull();
  });

  it("doesn't leave who can see new recipes as saved beside a later save's outcome", async () => {
    const { user, answer, send } = await openAccount();
    const section = within(screen.getByTestId("recipe-visibility-section"));
    answer.mockResolvedValueOnce({ success: true, intent: "setRecipeVisibilityDefault" });
    await user.click(section.getByRole("button", { name: "Save" }));
    expect(await section.findByText("Saved.")).toBeInTheDocument();
    await send({ intent: "updateUserInfo" });
    await waitFor(() => expect(section.queryByText("Saved.")).toBeNull());
  });

  it("isn't kept when it arrives after the person left", async () => {
    const { user, answer, router, load } = await openAccount();
    const made = hold();
    answer.mockImplementationOnce(() => made.promise.then(TOKEN));
    await makeToken(user);
    await act(() => router.navigate("/elsewhere"));
    await made.end();
    load.mockResolvedValue(accountPage([CREDENTIAL]));
    await act(() => router.navigate("/account/settings"));
    expect(await screen.findByRole("button", { name: "Revoke Moving my kitchen" })).toBeInTheDocument();
    expect(screen.queryByText("sj_shown_once")).toBeNull();
  });
});

describe("a new household invite link", () => {
  const LINK = "https://spoonjoy.app/join/once";
  const household = {
    id: "h1", name: "Home", myRole: "owner", canInvite: true, canManage: true, emailInvites: [], roleChoices: [{ value: "member", label: "Member" }, { value: "viewer", label: "View-only" }],
    members: [
      { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true },
      { userId: "ben", username: "ben_cooks", photoUrl: null, role: "viewer", roleLabel: "View-only", me: false },
    ],
  };
  const householdPage = (linkInviteIds: string[] = [], id = "h1") => ({ viewerId: "ann", linkInviteIds, household: { ...household, id } });
  const INVITE = () => ({ inviteUrl: LINK, inviteId: "i1", invitedAs: "as a member", inviteDays: 14, viewerId: "ann" });
  const openHousehold = () => openPage(householdRoute, "/households/h1", "households/:id", householdPage());
  const answers: [string, () => unknown][] = [
    ["succeeds", () => ({ done: "role" })],
    ["is refused", () => data({ error: "Not now." }, { status: 403 })],
    ["gets no answer", () => { throw new TypeError("Failed to fetch"); }],
  ];

  it.each(answers)("shows when another save is sent before it arrives, and that save %s", async (_case, other) => {
    const { user, answer, load, send } = await openHousehold();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "invite" ? made.promise.then(INVITE) : other()));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    await send({ intent: "role", targetId: "ben", role: "member" });
    load.mockResolvedValue(householdPage(["i1"]));
    await made.end();
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
  });

  it.each(answers)("stays when another save is sent while its page loads again, and that save %s", async (_case, other) => {
    const { user, answer, load, send } = await openHousehold();
    load.mockResolvedValue(householdPage(["i1"]));
    load.mockImplementationOnce(() => hold().promise);
    answer.mockImplementation(async (intent) => (intent === "invite" ? INVITE() : other()));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    await send({ intent: "role", targetId: "ben", role: "member" });
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
  });

  it("is on the error page when a save's reload fails", async () => {
    const { user, answer, load, send } = await openHousehold();
    load.mockResolvedValue(householdPage(["i1"]));
    answer.mockImplementationOnce(async () => INVITE());
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    load.mockRejectedValue(outage());
    await send({ intent: "role", targetId: "ben", role: "member" });
    expect(await screen.findByText("Your new invite link is ready")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
  });

  it("says why by its form when it is refused", async () => {
    const { user, answer } = await openHousehold();
    answer.mockImplementationOnce(async () => data({ error: "Only an owner can invite people." }, { status: 403 }));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    const section = screen.getByRole("region", { name: "Invite someone" });
    expect(await within(section).findByText("Only an owner can invite people.")).toBeInTheDocument();
  });

  it("goes once the household no longer lists it, as when somebody used it", async () => {
    const { user, answer, load, send } = await openHousehold();
    load.mockResolvedValue(householdPage(["i1"]));
    answer.mockImplementationOnce(async () => INVITE());
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    load.mockResolvedValue(householdPage());
    await send({ intent: "role", targetId: "ben", role: "member" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Invite link" })).toBeNull());
  });

  it("isn't on another household's page, when it arrives after the person went there", async () => {
    const { user, answer, load, router } = await openHousehold();
    const made = hold();
    answer.mockImplementationOnce(() => made.promise.then(INVITE));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: /invite link$/ })).toHaveAttribute("aria-busy", "true");
    load.mockResolvedValue(householdPage([], "h2"));
    await act(() => router.navigate("/households/h2"));
    await made.end();
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy invite link" })).toBeEnabled());
    expect(screen.queryByRole("textbox", { name: "Invite link" })).toBeNull();
  });

  it("goes when a refused save was sent as another account", async () => {
    const { user, answer, load, send } = await openHousehold();
    load.mockResolvedValue(householdPage(["i1"]));
    answer.mockImplementationOnce(async () => INVITE());
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    tabIs("cy");
    answer.mockResolvedValue(data({ error: "You aren't in this household." }, { status: 403 }));
    await send({ intent: "rename", name: "Ours" });
    expect(await screen.findByText("You aren't in this household.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Invite link" })).toBeNull();
  });

  it("goes to the clipboard by itself once, not again when the page comes back after an error", async () => {
    const { user, answer, load, send } = await openHousehold();
    const copied = vi.spyOn(navigator.clipboard, "writeText");
    load.mockResolvedValue(householdPage(["i1"]));
    answer.mockImplementationOnce(async () => INVITE());
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    await waitFor(() => expect(copied).toHaveBeenCalledTimes(1));
    load.mockRejectedValueOnce(outage());
    await send({ intent: "role", targetId: "ben", role: "member" });
    expect(await screen.findByText("Your new invite link is ready")).toBeInTheDocument();
    await send({ intent: "role", targetId: "ben", role: "member" });
    expect(await screen.findByRole("button", { name: "Copy invite link" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    expect(copied).toHaveBeenCalledTimes(1);
  });

  it("doesn't go to the clipboard by itself once the error page has shown it", async () => {
    const { user, answer, load, router, start } = await openHousehold();
    const copied = vi.spyOn(navigator.clipboard, "writeText").mockClear();
    const reload = hold();
    const made = hold();
    answer.mockImplementation(async (intent) => (intent === "invite" ? made.promise.then(INVITE) : { done: "role" }));
    load.mockImplementationOnce(() => reload.promise);
    await start({ intent: "role", targetId: "ben", role: "member" });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    load.mockImplementation(async () => { throw outage(); });
    await reload.fail();
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    await made.end();
    expect(await screen.findByText("Your new invite link is ready")).toBeInTheDocument();
    load.mockImplementation(async () => householdPage(["i1"]));
    await act(() => router.navigate("/households/h1"));
    expect(await screen.findByRole("button", { name: "Copy invite link" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(LINK);
    expect(copied).not.toHaveBeenCalled();
  });

  it("doesn't bring back a refusal another one replaced, when a later save gets no answer", async () => {
    const { user, answer, send } = await openHousehold();
    answer.mockResolvedValueOnce(data({ error: "Only an owner can invite people." }, { status: 403 }));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByText("Only an owner can invite people.")).toBeInTheDocument();
    answer.mockResolvedValueOnce(data({ error: "Give it a name." }, { status: 400 }));
    await send({ intent: "rename", name: "" });
    expect(await screen.findByText("Give it a name.")).toBeInTheDocument();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await send({ intent: "rename", name: "Ours" });
    await waitFor(() => expect(screen.queryByText("Give it a name.")).toBeNull());
    expect(screen.queryByText("Only an owner can invite people.")).toBeNull();
    answer.mockResolvedValueOnce(data({ error: "Give it a name." }, { status: 400 }));
    await send({ intent: "rename", name: "" });
    expect(await screen.findByText("Give it a name.")).toBeInTheDocument();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(screen.queryByText("Give it a name.")).toBeNull());
  });

  it("shows only the latest refusal", async () => {
    const { user, answer, send } = await openHousehold();
    answer.mockResolvedValueOnce(data({ error: "Only an owner can invite people." }, { status: 403 }));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByText("Only an owner can invite people.")).toBeInTheDocument();
    answer.mockResolvedValueOnce(data({ error: "Give it a name." }, { status: 400 }));
    await send({ intent: "rename", name: "" });
    expect(await screen.findByText("Give it a name.")).toBeInTheDocument();
    expect(screen.queryByText("Only an owner can invite people.")).toBeNull();
    answer.mockResolvedValueOnce(data({ error: "Only an owner can invite people." }, { status: 403 }));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByText("Only an owner can invite people.")).toBeInTheDocument();
    expect(screen.queryByText("Give it a name.")).toBeNull();
  });

  it("doesn't leave an earlier refusal beside a later save's outcome", async () => {
    const { user, answer, load, send } = await openHousehold();
    answer.mockImplementationOnce(async () => data({ error: "Only an owner can invite people." }, { status: 403 }));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByText("Only an owner can invite people.")).toBeInTheDocument();
    answer.mockImplementationOnce(async () => ({ done: "role" }));
    load.mockResolvedValue(householdPage());
    await send({ intent: "role", targetId: "ben", role: "member" });
    await waitFor(() => expect(screen.queryByText("Only an owner can invite people.")).toBeNull());
  });
});

describe("a new server invite link, when a backup is restored", () => {
  const LINK = "https://home.example/signup?invite=once";
  const invite = { id: "i1", createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2026-12-15T00:00:00.000Z" };
  const page = (invites: unknown[] = []) => ({ viewerId: "u1", signups: { mode: "invite", setBy: "admin" }, invites, ai: { provider: "off", setBy: "admin" }, backups: null });
  // Text on the settings page, a field on the error page.
  const field = () => [...screen.queryAllByText(LINK), ...screen.queryAllByDisplayValue(LINK)];
  async function invited() {
    const opened = await openPage(serverRoute, "/account/server-settings", "account/server-settings", page());
    opened.answer.mockResolvedValueOnce({ intent: "invite", success: true, link: LINK, invite, viewerId: "u1" });
    opened.load.mockResolvedValueOnce(page([invite]));
    await opened.user.click(screen.getByRole("button", { name: /invite link/i }));
    await waitFor(() => expect(opened.load).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(field()).toHaveLength(1));
    return opened;
  }
  async function restore(answered: () => Promise<unknown>, reload: () => Promise<unknown>) {
    const opened = await invited();
    opened.answer.mockImplementationOnce(answered);
    opened.load.mockImplementation(reload);
    await opened.send({ intent: "restore", name: "monday" });
    return opened;
  }
  const saved = async () => ({ intent: "restore", success: true });

  it("goes when the person comes back to a tab that is another account's by now", async () => {
    await invited();
    tabIs("u2");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(field()).toHaveLength(0));
  });

  it("is gone for good once it is revoked, though the page doesn't load again", async () => {
    const { answer, load, send } = await invited();
    answer.mockResolvedValueOnce({ intent: "revoke", success: true });
    load.mockRejectedValue(outage());
    await send({ intent: "revoke", inviteId: "i1" });
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(field()).toHaveLength(0);
    expect(screen.queryByText(/hasn't confirmed/)).toBeNull();
  });

  it("isn't on the error page when the reload fails", async () => {
    await restore(saved, async () => { throw outage(); });
    expect(await screen.findByRole("link", { name: "Go home" })).toBeInTheDocument();
    expect(field()).toHaveLength(0);
  });

  it.each([["has it", [invite], 1], ["doesn't", [], 0]])("shows after it only if the page still lists it: the backup %s", async (_case, invites, shown) => {
    await restore(saved, async () => page(invites));
    await waitFor(() => expect(field()).toHaveLength(shown));
  });

  it("stays when the restore is refused", async () => {
    await restore(async () => data({ intent: "restore", success: false, error: "No such backup.", unchanged: true }, { status: 404 }), async () => page([invite]));
    await waitFor(() => expect(field()).toHaveLength(1));
  });

  it.each([
    ["its answer is lost", async () => { throw new TypeError("Failed to fetch"); }],
    ["it fails halfway", async () => data({ intent: "restore", success: false, error: "A photo is missing.", unchanged: false }, { status: 500 })],
  ])("stays away when %s, until the page has loaded by itself and lists it", async (_case, answered) => {
    const reload = hold();
    const { load } = await restore(answered, () => reload.promise.then(() => page([invite])));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(field()).toHaveLength(0);
    await reload.end();
    await waitFor(() => expect(field()).toHaveLength(1));
  });

  it("is gone when its answer is lost and the page, loaded by itself, doesn't list it", async () => {
    const { load, send } = await restore(async () => { throw new TypeError("Failed to fetch"); }, async () => page());
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(field()).toHaveLength(0);
    // Gone, not only hidden: a later list with it in brings nothing back.
    load.mockResolvedValue(page([invite]));
    const loads = load.mock.calls.length;
    await send({ intent: "signups", mode: "open" });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(loads + 1));
    await act(async () => {});
    expect(field()).toHaveLength(0);
  });
});

describe("a save's answer beside the page's data", () => {
  it("outlasts data asked for before the save, and goes with data asked for after it", async () => {
    const load = vi.fn(async (): Promise<object> => ({ link: "on" }));
    function Page() {
      const { link } = useLoaderData<{ link: string }>();
      const fetcher = useFetcher<{ said: string }>();
      const reload = useQuietReload();
      return <><p>{`${link}, ${useCurrentAnswer(fetcher.data, fetcher.state !== "idle")?.said ?? "nothing said"}`}</p><button type="button" onClick={() => void fetcher.submit({}, { method: "post" })}>Turn off</button><button type="button" onClick={() => void reload()}>Reload</button></>;
    }
    const router = createMemoryRouter([{
      path: "/", Component: Page, shouldRevalidate: ({ formMethod }) => !formMethod,
      loader: ({ request }) => keepPageWhenReloadFails({ request, serverLoader: load }),
      action: (args) => saveOnOneTimePage({ ...args, serverAction: async () => ({ said: "turned off" }) }, { valueIn: () => undefined, saved: (_answer, shown) => shown }),
    }], { hydrationData: { loaderData: { 0: { link: "on" } } } });
    render(<RouterProvider router={router} />);
    const old = hold();
    load.mockImplementationOnce(() => old.promise.then(() => ({ link: "on still" })));
    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await userEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("on, turned off")).toBeInTheDocument();
    await old.end();
    expect(await screen.findByText("on still, turned off")).toBeInTheDocument();
    load.mockResolvedValue({ link: "off" });
    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByText("off, nothing said")).toBeInTheDocument();
  });
});

describe("the account a page and its values belong to", () => {
  const value = { id: "v1", label: "Token", value: "sj_shown_once", account: "u1" };
  function Page() {
    useAccountInTab();
    return <p>{useShowsOneTimeValue()?.value ?? "nothing"}</p>;
  }

  it.each([["the same account", "u1", "sj_shown_once"], ["another account", "u2", "nothing"], ["nobody", null, "nothing"]])("follows the app's own load, when it answers for %s", async (_case, userId, shown) => {
    let who: string | null = "u1";
    const router = createMemoryRouter([{ id: "root", path: "/", loader: () => ({ userId: who }), hydrateFallbackElement: <p>Loading</p>, Component: Page }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("nothing")).toBeInTheDocument();
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    // The page can be drawn a moment before it listens for a kept value, so wait for it.
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
    who = userId;
    await act(() => router.navigate("/"));
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it("takes no word from the app's own load when another account was heard after it began", async () => {
    const root = hold();
    let first = true;
    const loader = () => (first ? { userId: "u1" } : root.promise.then(() => ({ userId: "u1" })));
    const router = createMemoryRouter([{ id: "root", path: "/", loader, shouldRevalidate: () => { noteRootAsked(); return true; }, hydrateFallbackElement: <p>Loading</p>, Component: Page }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("nothing")).toBeInTheDocument();
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    first = false;
    await act(async () => void router.revalidate());
    const asked = oneTimeClock();
    await root.end();
    await waitFor(() => expect(router.state.revalidation).toBe("idle"));
    act(() => hearAccount("u2", asked));
    expect(screen.getByText("nothing")).toBeInTheDocument();
  });

  it("takes no word from a load that began before the last one heard", () => {
    const began = oneTimeClock();
    const router = createMemoryRouter([{ path: "/", Component: Page }]);
    render(<RouterProvider router={router} />);
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    act(() => hearAccount("u2", began));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  it.each([["lists it", "/", ["v1"], "sj_shown_once"], ["leaves it out", "/", [], "nothing"], ["is another page's", "/other", [], "sj_shown_once"]])("follows a page that loaded and %s, whatever is on screen", async (_case, path, listed, shown) => {
    render(<RouterProvider router={createMemoryRouter([{ path: "/", Component: Page }])} />);
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    await act(async () => void (await notingWhenItBegan(async () => ({}), path, () => listed)));
    expect(screen.getByText(shown)).toBeInTheDocument();
  });

  it("takes no word on what works from a page that was asked for before the value was made", async () => {
    render(<RouterProvider router={createMemoryRouter([{ path: "/", Component: Page }])} />);
    const loading = hold();
    const page = notingWhenItBegan(() => loading.promise.then(() => ({})), "/", () => []);
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    await loading.end();
    await act(async () => void (await page));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  it("isn't hidden by another page's save that never gets its answer", async () => {
    render(<RouterProvider router={createMemoryRouter([{ path: "/", Component: Page }])} />);
    act(() => void revokeOneTimeValue("/other"));
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });

  it("isn't back for a page that lists it but was asked for before its revoke was answered", async () => {
    render(<RouterProvider router={createMemoryRouter([{ path: "/", Component: Page }])} />);
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    const loading = hold();
    const page = notingWhenItBegan(() => loading.promise.then(() => ({})), "/", () => ["v1"]);
    act(() => revokeOneTimeValue("/", "v1")(false, oneTimeClock()));
    await loading.end();
    await act(async () => void (await page));
    expect(screen.getByText("nothing")).toBeInTheDocument();
    await act(async () => void (await notingWhenItBegan(async () => ({}), "/", () => ["v1"])));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });
});
