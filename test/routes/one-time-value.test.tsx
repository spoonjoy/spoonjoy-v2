import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, data, Outlet, RouterProvider, useRouteError, UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouteErrorContent } from "~/components/errors/route-error";
import { hearAccount, keepOneTimeValue, oneTimeClock, useAccountInTab, useShowsOneTimeValue } from "~/lib/one-time-value";
import * as accountRoute from "~/routes/account.settings";
import * as householdRoute from "~/routes/households.$id";

// jsdom has no passkeys, so adding one is answered here; the page's part, loading itself again, is real.
vi.mock("~/lib/webauthn-client", async (original) => ({
  ...(await original<typeof import("~/lib/webauthn-client")>()),
  browserSupportsPasskeys: () => true,
  registerPasskey: async () => ({ ok: true }),
}));

afterEach(cleanup);

const outage = () => new ErrorResponse(500, "Internal Server Error", null);

/** A promise to end or fail later. */
function hold() {
  let settle = { end: () => {}, fail: (_error: unknown) => {} };
  const promise = new Promise<void>((resolve, reject) => { settle = { end: resolve, fail: reject }; });
  return { promise, end: () => act(async () => settle.end()), fail: (error: unknown = outage()) => act(async () => settle.fail(error)) };
}

function ErrorPage() {
  return <RouteErrorContent error={useRouteError()} />;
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
      { path: "elsewhere", element: <p>Elsewhere</p> },
    ],
  }], { initialEntries: [path], hydrationData: { loaderData: { page: first } } });
  render(<RouterProvider router={router} />);
  const send = (fields: Record<string, string>) => act(() => router.navigate(path, { formMethod: "post", formData: Object.entries(fields).reduce((form, [name, value]) => (form.set(name, value), form), new FormData()) }));
  return { user: userEvent.setup(), load, answer, router, send };
}

const CREDENTIAL = { id: "cred1", name: "Moving my kitchen", tokenPrefix: "sj_new", scopes: ["kitchen:read"], createdAt: "2026-06-01T00:00:00.000Z", lastUsedAt: null, expiresAt: null };
const accountPage = (apiCredentials: unknown[] = [], viewerId = "u1") => ({
  viewerId,
  user: { id: viewerId, email: "cook@example.com", username: "cook", hasPassword: true, oauthAccounts: [], photoUrl: null, passkeys: [], apiCredentials },
  notifications: { pushSubscribed: false },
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
    await loseThePage(async ({ user }) => {
      await user.click(await screen.findByRole("button", { name }));
      const confirm = screen.queryByRole("button", { name: "Confirm sign out everywhere" });
      if (confirm) await user.click(confirm);
      await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    });
    expect(screen.queryByRole("textbox", { name: "Token" })).toBeNull();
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

  it("is off the screen while it is being revoked, and back when that is refused", async () => {
    const { user, answer } = await showToken();
    const revoked = hold();
    answer.mockImplementationOnce(() => revoked.promise.then(() => data({ success: false, message: "Try again soon." }, { status: 503 })));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    await waitFor(() => expect(screen.queryByText("sj_shown_once")).toBeNull());
    await revoked.end();
    expect(await screen.findByText("sj_shown_once")).toBeInTheDocument();
  });

  it.each([["lists it still", true], ["no longer lists it", false]])("stays off the screen after a revoke whose answer is lost, until the page loads again and %s", async (_case, listed) => {
    const { user, answer, load, send } = await showToken();
    answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Revoke Moving my kitchen" })).toBeEnabled());
    expect(screen.queryByText("sj_shown_once")).toBeNull();
    load.mockResolvedValue(accountPage(listed ? [CREDENTIAL] : []));
    await send({ intent: "updateUserInfo" });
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
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
    who = userId;
    await act(() => router.navigate("/"));
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it("takes no word from a load that began before the last one heard", () => {
    const began = oneTimeClock();
    const router = createMemoryRouter([{ path: "/", Component: Page }]);
    render(<RouterProvider router={router} />);
    act(() => keepOneTimeValue("/", {}, value, oneTimeClock()));
    act(() => hearAccount("u2", began));
    expect(screen.getByText("sj_shown_once")).toBeInTheDocument();
  });
});
