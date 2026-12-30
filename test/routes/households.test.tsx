import { contactFragment } from "get-the-app";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider, UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import * as householdRoute from "~/routes/households.$id";
import { Toaster } from "~/components/ouro/toast/toaster";
import { PAGE_MAY_BE_OLD_MESSAGE } from "~/lib/quiet-reload";
import { shouldRevalidate } from "~/root";
import { createTestRoutesStub } from "../utils";
import { createUserSessionCookie } from "~/lib/session.server";
import { neverStill } from "../helpers/changing-household";
import { writesAtOnce } from "../helpers/flaky-d1";
import { migratedSqliteD1, type MigratedSqlite } from "../helpers/migrated-sqlite";
import HouseholdsIndex, { action as indexAction, loader as indexLoader, meta as indexMeta } from "~/routes/households._index";
import { LeaveHousehold } from "~/components/households/leave-household";
import HouseholdPage, { action as householdAction, loader as householdLoader, meta as householdMeta } from "~/routes/households.$id";
import JoinPage, { action as joinAction, loader as joinLoader, meta as joinMeta } from "~/routes/join.$token";
import { hashInviteToken } from "~/domains/households-and-identity/application/households.server";

let database: MigratedSqlite;
let baseEnv: Record<string, unknown>;
const cookies: Record<string, string> = {};

function addUser(id: string) {
  database.sqlite
    .prepare(`INSERT INTO "User" ("id", "email", "username") VALUES (?, ?, ?)`)
    .run(id, `${id}@example.com`, `${id}_cooks`);
}

type Ctx = { waitUntil(promise: Promise<unknown>): void };
type RouteArgs = { request: Request; params: Record<string, string>; context: { cloudflare: { env: unknown; ctx?: Ctx } } };
type Answer = { type?: string; data?: unknown; init?: { status?: number } } & Record<string, unknown>;

async function call(fn: (args: never) => Promise<unknown>, path: string, user: string | null, fields?: Record<string, string>, env = baseEnv, ctx?: Ctx) {
  const headers: Record<string, string> = {};
  if (user) headers.Cookie = cookies[user]!;
  const init: Record<string, unknown> = { headers };
  if (fields) {
    init.method = "POST";
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(fields).toString();
  }
  const request = new UndiciRequest(`http://localhost:3000${path}`, init);
  const params = Object.fromEntries(
    [...path.matchAll(/\/(households|join)\/([^/?]+)/g)].map((m) => [m[1] === "join" ? "token" : "id", m[2]]),
  );
  try {
    const args: RouteArgs = { request: request as unknown as Request, params, context: { cloudflare: { env, ctx } } };
    return (await fn(args as never)) as Answer | Response;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

// oxlint-disable-next-line typescript/no-explicit-any -- assertions read whatever shape each route returns
function payload(result: unknown): any {
  const answer = result as Answer;
  return answer?.type === "DataWithResponseInit" ? answer.data : answer;
}

function statusOf(result: unknown): number {
  if (result instanceof Response) return result.status;
  const answer = result as Answer;
  return answer?.type === "DataWithResponseInit" ? (answer.init?.status ?? 200) : 200;
}

async function makeHousehold(name = "The Lee kitchen"): Promise<string> {
  const result = (await call(indexAction, "/households", "ann", { intent: "create", name })) as Response;
  return result.headers.get("Location")!.replace("/households/", "");
}

async function makeInvite(id: string, role = "member"): Promise<string> {
  const result = payload(await call(householdAction, `/households/${id}`, "ann", { intent: "invite", role }));
  // The page keeps the link for this account only.
  expect(result.viewerId).toBe("ann");
  return new URL(result.inviteUrl).pathname.replace("/join/", "");
}

beforeEach(async () => {
  database = migratedSqliteD1();
  baseEnv = { DB: database.binding };
  for (const id of ["ann", "ben", "cal"]) {
    addUser(id);
    cookies[id] = (await createUserSessionCookie(id, { DB: database.binding } as Parameters<typeof createUserSessionCookie>[1])).split(";")[0]!;
  }
});

afterEach(() => {
  cleanup();
  database.close();
});

describe("households for everyone", () => {
  it.each(["The Lee kitchen", "Renamed in another tab"])("keeps a new invite and copy button when its reload fails, but not another save, for %s", async (current) => {
    const id = await makeHousehold();
    const renamed = current !== "The Lee kitchen";
    const path = `/households/${id}`;
    const pageLoader = vi.fn(() => call(householdLoader, path, "ann"));
    // The root loads once: in an outage, loading it again would show the error page too.
    const rootLoader = vi.fn<() => null>(() => { throw new ErrorResponse(500, "Internal Server Error", null); }).mockReturnValueOnce(null);
    const router = createMemoryRouter([{
      path: "/", Component: Outlet, loader: rootLoader, shouldRevalidate, hydrateFallbackElement: <p>Loading</p>, errorElement: <p>Error page</p>,
      children: [{
        path: "households/:id", Component: HouseholdPage,
        loader: ({ request }) => ("clientLoader" in householdRoute
          ? (householdRoute.clientLoader as (args: unknown) => unknown)({ request, serverLoader: pageLoader })
          : pageLoader()),
        action: ({ request }) => householdRoute.clientAction({
          request,
          serverAction: async () => {
            const answered = payload(await call(householdAction, path, "ann", Object.fromEntries(await request.formData()) as Record<string, string>));
            // Not renamed: the server couldn't read the page, so its answer comes without it.
            return renamed ? answered : { ...answered, page: undefined };
          },
        } as never),
      }],
    }], { initialEntries: [path] });
    const user = userEvent.setup();
    render(<><RouterProvider router={router} /><Toaster /></>);
    await screen.findByRole("heading", { name: "The Lee kitchen" });
    // Inside act(), as the Toaster may settle meanwhile.
    if (renamed) await act(async () => { await call(householdAction, path, "ann", { intent: "rename", name: current }); });
    pageLoader.mockRejectedValue(new ErrorResponse(500, "Internal Server Error", null));
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(pageLoader).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole("textbox", { name: "Invite link" }) as HTMLInputElement).value).toContain("/join/");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: current })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryAllByText(PAGE_MAY_BE_OLD_MESSAGE).length > 0).toBe(!renamed));
    expect(rootLoader).toHaveBeenCalledTimes(1);
    const name = screen.getByRole("textbox", { name: /household name/i });
    await user.clear(name);
    await user.type(name, "A new name");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByText("Error page")).toBeInTheDocument();
  });
  it("opens /households for any signed-in cook, with no flag set", async () => {
    expect(payload(await call(indexLoader, "/households", "ann", undefined, { DB: database.binding }))).toHaveProperty("households");
  });

  it("sends a signed-out visitor to sign in, and back to the invite after", async () => {
    const result = (await call(joinLoader, "/join/abc", null)) as Response;
    expect(result.status).toBe(302);
    expect(result.headers.get("Location")).toBe("/login?redirectTo=%2Fjoin%2Fabc");
  });

});

describe("/households", () => {
  it("titles the page", () => {
    expect(indexMeta()).toEqual([
      { title: "Households - Spoonjoy" },
      { name: "description", content: "Share shopping lists with the people you cook with." },
    ]);
  });

  it("makes one household when the same form is sent again after a lost answer", async () => {
    const send = async (token: string) =>
      ((await call(indexAction, "/households", "ann", { intent: "create", name: "Home", token })) as Response).headers.get("Location");
    const first = await send("form-opened-once");
    expect(await send("form-opened-once")).toBe(first);
    expect(await send("form-opened-again")).not.toBe(first);
    expect(payload(await call(indexLoader, "/households", "ann")).households).toHaveLength(2);
  });

  it("says what the first send saved when the name changed before sending again, and makes no second household", async () => {
    const send = (name: string) => call(indexAction, "/households", "ann", { intent: "create", name, token: "form-opened-once" });
    const place = ((await send("Home")) as Response).headers.get("Location");
    const again = await send("The Lee kitchen");
    expect(statusOf(again)).toBe(409);
    expect(payload(again).savedEarlier).toEqual({ message: "“Home” was saved the first time you sent this. What you changed since then isn't in it. Sending this again makes a new one.", href: place });
    expect(payload(await call(indexLoader, "/households", "ann")).households.map((household: { name: string }) => household.name)).toEqual(["Home"]);
  });

  it("makes one household when the form is sent twice at once with different names, and says so to the later one", async () => {
    const env = { DB: writesAtOnce(database.binding, /INSERT INTO "Household"/) };
    const answers = await Promise.all(["Home", "The Lee kitchen"].map((name) =>
      call(indexAction, "/households", "ann", { intent: "create", name, token: "form-opened-once" }, env)));
    const { households } = payload(await call(indexLoader, "/households", "ann"));
    expect(households).toHaveLength(1);
    const opened = answers.find((answer) => answer instanceof Response) as Response;
    expect(opened.headers.get("Location")).toBe(`/households/${households[0].id}`);
    expect(payload(answers.find((answer) => !(answer instanceof Response))).savedEarlier).toMatchObject({
      message: expect.stringContaining(`“${households[0].name}” was saved`), href: `/households/${households[0].id}`,
    });
  });

  it("makes a new household from the same form once its cook has left the first", async () => {
    const send = async (name: string) =>
      ((await call(indexAction, "/households", "ann", { intent: "create", name, token: "form-opened-once" })) as Response).headers.get("Location");
    const first = await send("Home");
    database.sqlite.prepare(`DELETE FROM "HouseholdMember" WHERE "userId" = 'ann'`).run();
    const second = await send("The Lee kitchen");
    expect(second).not.toBe(first);
    expect(payload(await call(indexLoader, "/households", "ann")).households).toMatchObject([{ name: "The Lee kitchen" }]);
  });

  it("creates a household and lists it with its owner's role", async () => {
    const id = await makeHousehold();
    expect(payload(await call(indexLoader, "/households", "ann"))).toEqual({
      households: [{ id, name: "The Lee kitchen", role: "owner", roleLabel: "Owner", memberCount: 1 }],
      maxNameLength: 80,
    });
  });

  it("says why a household can't be made, keeping the form", async () => {
    const result = await call(indexAction, "/households", "ann", { intent: "create", name: "  " });
    expect(statusOf(result)).toBe(400);
    expect(payload(result)).toEqual({ error: "Give the household a name." });
    expect(payload(await call(indexAction, "/households", "ann", { intent: "create" }))).toEqual({ error: "Give the household a name." });
    expect(payload(await call(indexAction, "/households", "ann", { intent: "dance" }))).toEqual({ error: "Unknown action." });
  });

  it("refuses a name the content filter blocks", async () => {
    const result = await call(indexAction, "/households", "ann", { intent: "create", name: "kkk kitchen" });
    expect(statusOf(result)).toBe(400);
  });

  it("shows an empty state, then the household list", async () => {
    const Stub = createTestRoutesStub([
      { path: "/households", Component: HouseholdsIndex, loader: () => ({ households: [], maxNameLength: 80 }) },
    ]);
    render(<Stub initialEntries={["/households"]} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Cook together" })).toBeTruthy();
    expect(screen.getByText("No households yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create household" })).toBeTruthy();
    cleanup();

    const Listed = createTestRoutesStub([
      {
        path: "/households",
        Component: HouseholdsIndex,
        loader: () => ({
          households: [
            { id: "h1", name: "Home", role: "owner", roleLabel: "Owner", memberCount: 3 },
            { id: "h2", name: "Grandma's", role: "viewer", roleLabel: "View-only", memberCount: 1 },
          ],
          maxNameLength: 80,
        }),
        action: () => ({ error: "Give the household a name." }),
      },
    ]);
    render(<Listed initialEntries={["/households"]} />);
    const list = await screen.findByRole("list", { name: "Your households" });
    expect(within(list).getByRole("link", { name: /Home/ }).getAttribute("href")).toBe("/households/h1");
    expect(within(list).getByText("Owner · 3 people")).toBeTruthy();
    expect(within(list).getByText("View-only · 1 person")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Household name"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Create household" }));
    expect(await screen.findByText("Give the household a name.")).toBeTruthy();
  });
});

// The whole last-person warning. Ouro's Text joined its last two words with a no-break space until v1.3.1476, which
// writes an ordinary one, so either may stand before "working".
const LAST_PERSON_WARNING = /^You’re the last person in The Lee kitchen, so leaving deletes it for good\. Nothing is on its shared lists \(Weekly shop\) or its meal plan\. Invites you’ve sent stop[ \u00a0]working\.$/;

describe("/households/:id", () => {
  it("reads the whole last-person warning with either space before its last word, and nothing else", () => {
    const warning = (gap: string) => `You’re the last person in The Lee kitchen, so leaving deletes it for good. Nothing is on its shared lists (Weekly shop) or its meal plan. Invites you’ve sent stop${gap}working.`;
    expect(warning("\u00a0")).toMatch(LAST_PERSON_WARNING);
    expect(warning(" ")).toMatch(LAST_PERSON_WARNING);
    expect(warning("  ")).not.toMatch(LAST_PERSON_WARNING);
    expect(warning(" ").replace(" or its meal plan", "")).not.toMatch(LAST_PERSON_WARNING);
    expect(`${warning(" ")} Leave anyway?`).not.toMatch(LAST_PERSON_WARNING);
    // A button whose description points at nothing has none to read.
    render(<button type="button" aria-describedby="no-such-warning">Leave household</button>);
    const detached = screen.getByRole("button", { name: "Leave household" });
    expect(() => expect(detached).toHaveAccessibleDescription(LAST_PERSON_WARNING)).toThrow();
  });

  it("warns before one-press deletion of an empty household, including empty lists", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('empty', ?, 'Weekly shop')`).run(id);
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    const Stub = createTestRoutesStub([
      { path: "/households/:id", Component: HouseholdPage, loader: () => loaded,
        action: async ({ request }: { request: Request }) => payload(await call(householdAction, `/households/${id}`, "ann", Object.fromEntries(await request.formData()) as Record<string, string>)) },
      { path: "/households", Component: () => <p>All households</p> },
    ]);
    render(<Stub initialEntries={[`/households/${id}`]} />);
    const button = await screen.findByRole("button", { name: "Leave household" });
    expect(button).toHaveAccessibleDescription(LAST_PERSON_WARNING);
    await userEvent.click(button);
    await screen.findByText("All households");
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeUndefined();
  });

  it("lets a keyboard user cancel or escape the last-person confirmation without changing anything", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('list', ?, 'Weekly shop')`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdListItem" ("id", "listId", "text") VALUES ('item', 'list', '2 lemons')`).run();
    const action = vi.fn(async ({ request }: { request: Request }) => payload(await call(householdAction, `/households/${id}`, "ann", Object.fromEntries(await request.formData()) as Record<string, string>)));
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    const Stub = createTestRoutesStub([
      { path: "/households/:id", Component: HouseholdPage, loader: () => loaded, action },
      { path: "/households", Component: () => <p>All households</p> },
    ]);
    render(<Stub initialEntries={[`/households/${id}`]} />);
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Leave household" });
    button.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "Leave and delete The Lee kitchen?" });
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("Weekly shop"));
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    // Browsers read a label in place of the text it labels, so the part that scrolls must have none.
    expect(within(dialog).getByRole("group", { name: "" })).toHaveFocus();
    await user.keyboard("{Tab}");
    expect(cancel).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
    await user.keyboard("{Enter}");
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(button).toHaveFocus());
    expect(action).not.toHaveBeenCalled();
    expect(database.sqlite.prepare(`SELECT "text" FROM "HouseholdListItem"`).all()).toEqual([{ text: "2 lemons" }]);
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "HouseholdMember"`).get()).toEqual({ n: 1 });
    await user.keyboard("{Enter}");
    const confirming = await screen.findByRole("alertdialog");
    await user.click(within(confirming).getByRole("button", { name: "Leave and delete household" }));
    await screen.findByText("All households");
    expect(action).toHaveBeenCalledTimes(1);
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "HouseholdListItem"`).get()).toEqual({ n: 0 });
  });

  it("says a household without lists or meals holds neither, and doesn't warn while others stay", async () => {
    const id = await makeHousehold();
    const show = async () => {
      const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
      const Stub = createTestRoutesStub([{ path: "/households/:id", Component: HouseholdPage, loader: () => loaded }]);
      render(<Stub initialEntries={[`/households/${id}`]} />);
      return screen.findByRole("button", { name: "Leave household" });
    };
    expect(await show()).toHaveAccessibleDescription(expect.stringContaining("Its lists and meal plan are empty."));
    cleanup();
    database.sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, 'ben', 'owner')`).run(id);
    expect(await show()).not.toHaveAccessibleDescription();
    expect(screen.queryByText(/last person/)).not.toBeInTheDocument();
  });

  it("names the meals from today in the plan's time zone, and counts the ones from earlier days", async () => {
    vi.useFakeTimers({ now: new Date("2027-03-02T03:00:00Z"), toFake: ["Date"] });
    try {
      const id = await makeHousehold();
      database.sqlite.prepare(`INSERT INTO "HouseholdPlan" ("id", "householdId", "timeZone") VALUES ('plan', ?, 'America/New_York')`).run(id);
      const plan = database.sqlite.prepare(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "title") VALUES (?, 'plan', ?, 'dinner', 'note', ?)`);
      plan.run("sunday", "2027-02-28", "Roast");
      const show = async () => {
        const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
        const Stub = createTestRoutesStub([{ path: "/households/:id", Component: HouseholdPage, loader: () => loaded }]);
        render(<Stub initialEntries={[`/households/${id}`]} />);
        await userEvent.click(await screen.findByRole("button", { name: "Leave household" }));
        return screen.findByRole("alertdialog");
      };
      expect(await show()).toHaveAccessibleDescription(expect.stringContaining("Planned meals: 1 meal from earlier days."));
      cleanup();
      plan.run("saturday", "2027-02-27", "Curry");
      plan.run("monday", "2027-03-01", "Pasta");
      expect(await show()).toHaveAccessibleDescription(expect.stringContaining("Planned meals: Monday, Mar 1: Dinner, Pasta. 2 meals from earlier days."));
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats removed meals as empty but deletes their stored history with the household", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdPlan" ("id", "householdId") VALUES ('plan', ?)`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "title", "deletedAt") VALUES ('removed', 'plan', '2030-06-01', 'dinner', 'note', 'Removed meal', CURRENT_TIMESTAMP)`).run();
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    expect(loaded.departure.meals).toEqual([]);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "leave", departureVersion: loaded.departure.version }))).toBe(302);
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "HouseholdPlanEntry"`).get()).toEqual({ n: 0 });
  });

  it("shows fresh server confirmation, permits cancellation, then deletes only after confirmation", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, 'ben', 'owner')`).run(id);
    const send = vi.fn(async ({ request }: { request: Request }) => call(householdAction, `/households/${id}`, "ann", Object.fromEntries(await request.formData()) as Record<string, string>));
    const Stub = createTestRoutesStub([
      { path: "/households/:id", Component: HouseholdPage, loader: () => call(householdLoader, `/households/${id}`, "ann"), action: send, shouldRevalidate: householdRoute.shouldRevalidate },
      { path: "/households", Component: () => <p>All households</p> },
    ]);
    render(<Stub initialEntries={[`/households/${id}`]} />);
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Leave household" });
    expect(screen.getByText("2 people")).toBeInTheDocument();
    database.sqlite.prepare(`DELETE FROM "HouseholdMember" WHERE "userId" = 'ben'`).run();
    database.sqlite.prepare(`INSERT INTO "HouseholdPlan" ("id", "householdId") VALUES ('plan', ?)`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "title") VALUES ('meal', 'plan', '2030-06-01', 'dinner', 'note', 'Rice night')`).run();
    await user.click(button);
    let dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("so nothing was deleted"));
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("Saturday, Jun 1, 2030: Dinner, Rice night."));
    expect(dialog).not.toHaveAccessibleDescription(expect.stringContaining("Shared lists"));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    // The page has caught up, so asking again shows what goes without another refusal.
    await waitFor(() => expect(button).toHaveFocus());
    expect(await screen.findByText("1 person")).toBeInTheDocument();
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "HouseholdPlanEntry"`).get()).toEqual({ n: 1 });
    await user.click(screen.getByRole("button", { name: "Leave household" }));
    dialog = await screen.findByRole("alertdialog");
    expect(send).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("Rice night"));
    expect(dialog).not.toHaveAccessibleDescription(expect.stringContaining("so nothing was deleted"));
    await user.click(within(dialog).getByRole("button", { name: "Leave and delete household" }));
    await screen.findByText("All households");
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "HouseholdPlanEntry"`).get()).toEqual({ n: 0 });
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "Household"`).get()).toEqual({ n: 0 });
  });

  it("says what goes when the form was sent before the page could, without saying the household changed", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('list', ?, 'Weekly shop')`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdListItem" ("id", "listId", "text") VALUES ('item', 'list', '2 lemons')`).run();
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    const Stub = createTestRoutesStub([{ path: "/households/:id", Component: HouseholdPage, loader: () => loaded }]);
    const { container } = render(<Stub initialEntries={[`/households/${id}`]} />);
    await screen.findByRole("button", { name: "Leave household" });
    const sent = Object.fromEntries(new FormData(container.querySelector<HTMLInputElement>('input[value="leave"]')!.form!)) as Record<string, string>;
    // The form still sets itself up just after it appears; the page is done with, so nothing updates while the server answers.
    cleanup();
    const answer = await call(householdAction, `/households/${id}`, "ann", sent);
    expect(statusOf(answer)).toBe(409);
    expect(payload(answer)).toMatchObject({ changed: false, departure: { lists: [{ name: "Weekly shop", items: 1 }] } });
  });

  it("returns focus to the button after a click that didn't focus it, and stays closed once someone else has joined and left", async () => {
    const alone = { name: "Home", lists: [{ id: "list", name: "Weekly shop", items: 1 }], meals: [], earlierMeals: 0, version: "v1" };
    let show: (departure: typeof alone | null) => void = () => {};
    const Page = () => {
      const [departure, setDeparture] = useState<typeof alone | null>(alone);
      useEffect(() => {
        show = setDeparture;
      }, []);
      return <LeaveHousehold departure={departure} asked={null} onAskedClose={() => {}} />;
    };
    const Stub = createTestRoutesStub([{ path: "/", Component: Page }]);
    render(<Stub />);
    const button = await screen.findByRole("button", { name: "Leave household" });
    // As in Safari, this click leaves focus where it was.
    fireEvent.click(button);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(button).toHaveFocus());

    fireEvent.click(button);
    await screen.findByRole("alertdialog");
    act(() => show(null));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    act(() => show(alone));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not disclose deletion contents to someone outside the household", async () => {
    const id = await makeHousehold();
    const answer = await call(householdAction, `/households/${id}`, "ben", { intent: "leave" });
    expect(statusOf(answer)).toBe(403);
    expect(payload(answer)).not.toHaveProperty("departure");
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeTruthy();
  });

  it.each(["item", "meal", "rename"] as const)("requires fresh consent when %s changes after loading an empty household", async (change) => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('list', ?, 'Weekly shop')`).run(id);
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    if (change === "item") database.sqlite.prepare(`INSERT INTO "HouseholdListItem" ("id", "listId", "text") VALUES ('item', 'list', '2 lemons')`).run();
    if (change === "meal") {
      database.sqlite.prepare(`INSERT INTO "HouseholdPlan" ("id", "householdId") VALUES ('plan', ?)`).run(id);
      database.sqlite.prepare(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "title") VALUES ('meal', 'plan', '2030-06-01', 'dinner', 'note', 'Rice night')`).run();
    }
    if (change === "rename") database.sqlite.prepare(`UPDATE "HouseholdList" SET "name" = 'Party shop'`).run();
    const answer = await call(householdAction, `/households/${id}`, "ann", { intent: "leave", departureVersion: loaded.departure.version });
    expect(statusOf(answer)).toBe(409);
    expect(payload(answer).departure.version).not.toBe(loaded.departure.version);
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeTruthy();
  });

  it("asks when another person left after the page loaded, but leaves at once if someone joined", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, 'ben', 'owner')`).run(id);
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    expect(loaded.departure).toBeNull();
    database.sqlite.prepare(`DELETE FROM "HouseholdMember" WHERE "userId" = 'ben'`).run();
    const answer = await call(householdAction, `/households/${id}`, "ann", { intent: "leave" });
    expect(statusOf(answer)).toBe(409);
    database.sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, 'ben', 'owner')`).run(id);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "leave", departureVersion: payload(answer).departure.version }))).toBe(302);
    expect(database.sqlite.prepare(`SELECT "userId" FROM "HouseholdMember"`).all()).toEqual([{ userId: "ben" }]);
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeTruthy();
  });

  it.each(["item", "person"] as const)("guards a %s change between the action's read and its deletion batch", async (change) => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('list', ?, 'Weekly shop')`).run(id);
    if (change === "person") database.sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, 'ben', 'owner')`).run(id);
    const loaded = payload(await call(householdLoader, `/households/${id}`, "ann"));
    let changed = false;
    const binding = database.binding;
    const env = { DB: { ...binding, batch: async (statements: Parameters<typeof binding.batch>[0]) => {
      if (!changed && statements.some(({ sql }) => sql.startsWith('DELETE FROM "HouseholdMember"'))) {
        changed = true;
        if (change === "item") database.sqlite.prepare(`INSERT INTO "HouseholdListItem" ("id", "listId", "text") VALUES ('item', 'list', '2 lemons')`).run();
        else database.sqlite.prepare(`DELETE FROM "HouseholdMember" WHERE "userId" = 'ben'`).run();
      }
      return binding.batch(statements);
    } } };
    const answer = await call(householdAction, `/households/${id}`, "ann", { intent: "leave", ...(loaded.departure ? { departureVersion: loaded.departure.version } : {}) }, env);
    expect(changed).toBe(true);
    expect(statusOf(answer)).toBe(409);
    expect(payload(answer).departure).toBeTruthy();
    expect(database.sqlite.prepare(`SELECT "userId" FROM "HouseholdMember"`).all()).toEqual([{ userId: "ann" }]);
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeTruthy();
  });

  it("asks before the last person deletes shared lists and meals, including meals far ahead", async () => {
    const id = await makeHousehold();
    database.sqlite.prepare(`INSERT INTO "HouseholdList" ("id", "householdId", "name") VALUES ('list', ?, 'Weekly shop')`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdListItem" ("id", "listId", "text") VALUES ('item', 'list', '2 lemons')`).run();
    database.sqlite.prepare(`INSERT INTO "HouseholdPlan" ("id", "householdId") VALUES ('plan', ?)`).run(id);
    database.sqlite.prepare(`INSERT INTO "HouseholdPlanEntry" ("id", "householdPlanId", "date", "mealType", "kind", "title") VALUES ('meal', 'plan', '2030-06-01', 'dinner', 'note', 'Rice night')`).run();
    const answer = await call(householdAction, `/households/${id}`, "ann", { intent: "leave" });
    expect(statusOf(answer)).toBe(409);
    expect(payload(answer).departure.lists).toEqual([{ id: "list", name: "Weekly shop", items: 1 }]);
    expect(payload(answer).departure.meals).toEqual([{ id: "meal", day: "Saturday, Jun 1, 2030", type: "Dinner", title: "Rice night" }]);
    expect(database.sqlite.prepare(`SELECT * FROM "Household" WHERE "id" = ?`).get(id)).toBeTruthy();
    const left = await call(householdAction, `/households/${id}`, "ann", { intent: "leave", departureVersion: payload(answer).departure.version });
    expect(statusOf(left)).toBe(302);
    for (const table of ["Household", "HouseholdInvite", "HouseholdList", "HouseholdListItem", "HouseholdPlan", "HouseholdPlanEntry"]) {
      expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()).toEqual({ n: 0 });
    }
  });

  it("titles the page with the household's name", () => {
    expect(householdMeta({ data: { household: { name: "Home" } } } as unknown as Parameters<typeof householdMeta>[0])).toEqual([{ title: "Home - Spoonjoy" }]);
    expect(householdMeta({ data: undefined } as unknown as Parameters<typeof householdMeta>[0])).toEqual([{ title: "Household - Spoonjoy" }]);
  });

  it("shows a household to its members only", async () => {
    const id = await makeHousehold();
    const seen = payload(await call(householdLoader, `/households/${id}`, "ann"));
    expect(seen.viewerId).toBe("ann");
    expect(seen.household).toMatchObject({ id, name: "The Lee kitchen", myRole: "owner", canInvite: true, canManage: true, canRename: true, maxNameLength: 80 });
    expect(seen.household.members).toEqual([
      { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true },
    ]);
    expect(statusOf(await call(householdLoader, `/households/${id}`, "ben"))).toBe(404);
  });

  it("makes an invite link that joins someone, who then sees the household", async () => {
    const id = await makeHousehold();
    const token = await makeInvite(id, "viewer");
    const preview = payload(await call(joinLoader, `/join/${token}`, "ben"));
    expect(preview).toEqual({ invite: { householdName: "The Lee kitchen", role: "viewer", status: "usable" } });
    const joined = (await call(joinAction, `/join/${token}`, "ben", {})) as Response;
    expect(joined.headers.get("Location")).toBe(`/households/${id}`);
    const seen = payload(await call(householdLoader, `/households/${id}`, "ben"));
    expect(seen.household.myRole).toBe("viewer");
    expect(seen.household.canInvite).toBe(false);
    expect(seen.household.members.map((m: { username: string }) => m.username)).toEqual(["ann_cooks", "ben_cooks"]);
  });

  it("opens the household for everyone already in it, whatever the invite, and keeps the invite for the person it is for", async () => {
    const sent: Array<{ text: string }> = [];
    const mail = { ...baseEnv, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: async (message: { text: string }) => { sent.push(message); } } };
    addUser("dee");
    cookies.dee = (await createUserSessionCookie("dee", { DB: database.binding } as Parameters<typeof createUserSessionCookie>[1])).split(";")[0]!;
    const id = await makeHousehold();
    const used = await makeInvite(id);
    await call(joinAction, `/join/${used}`, "ben", {});
    await call(joinAction, `/join/${await makeInvite(id, "viewer")}`, "cal", {});
    const roles = () => database.sqlite.prepare(`SELECT "userId", "role" FROM "HouseholdMember" WHERE "householdId" = ? ORDER BY "userId"`).all(id);
    const before = roles();
    expect(before).toEqual([{ userId: "ann", role: "owner" }, { userId: "ben", role: "member" }, { userId: "cal", role: "viewer" }]);

    await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "dee@example.com", role: "member" }, mail);
    const mailed = /\/join\/([A-Za-z0-9_-]+)/.exec(sent[0]!.text)![1]!;
    const [asMember, asViewer, expired, turnedOff] = [await makeInvite(id), await makeInvite(id, "viewer"), await makeInvite(id), await makeInvite(id)];
    for (const [token, column] of [[expired, "expiresAt"], [turnedOff, "revokedAt"]] as const) {
      database.sqlite.prepare(`UPDATE "HouseholdInvite" SET "${column}" = ? WHERE "tokenHash" = ?`).run("2020-01-01T00:00:00.000Z", await hashInviteToken(token));
    }
    const invites = () => database.sqlite.prepare(`SELECT "id", "usesLeft" FROM "HouseholdInvite" ORDER BY "id"`).all();
    const uses = invites();

    for (const [kind, token] of Object.entries({ asMember, asViewer, mailed, used, expired, turnedOff })) {
      for (const user of ["ann", "ben", "cal"]) {
        const opened = await call(joinLoader, `/join/${token}`, user);
        expect(opened, `${kind} opened by ${user}`).toBeInstanceOf(Response);
        expect((opened as Response).headers.get("Location"), `${kind} opened by ${user}`).toBe(`/households/${id}`);
      }
    }
    expect(roles()).toEqual(before);
    expect(invites()).toEqual(uses);

    // Nobody else is sent there, and the invite still works for the person it was made for.
    expect(payload(await call(joinLoader, `/join/${expired}`, "dee")).invite.status).toBe("expired");
    expect(payload(await call(joinLoader, `/join/${mailed}`, "dee"))).toStrictEqual({ invite: { householdName: "The Lee kitchen", role: "member", status: "usable" } });
    expect(((await call(joinAction, `/join/${mailed}`, "dee", {})) as Response).headers.get("Location")).toBe(`/households/${id}`);
    expect(roles()).toEqual([...before, { userId: "dee", role: "member" }]);
  });

  it("emails an invite that only the address it went to can use, and lists it until it is used", async () => {
    const sent: Array<{ to: string; from: string; subject: string; text: string }> = [];
    const mail = { ...baseEnv, SPOONJOY_EMAIL_FROM: "Spoonjoy <hello@spoonjoy.app>", EMAIL: { send: async (message: (typeof sent)[number]) => { sent.push(message); } } };
    const id = await makeHousehold();
    expect(payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household).toMatchObject({ canEmailInvites: true, emailInvites: [] });
    expect(payload(await call(householdLoader, `/households/${id}`, "ann")).household.canEmailInvites).toBe(false);

    const answer = await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "Cal@Example.com", role: "viewer" }, mail);
    expect(payload(answer)).toEqual({ invitedEmail: "cal@example.com" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "cal@example.com", subject: "ann_cooks invited you to The Lee kitchen on Spoonjoy" });
    const token = /http:\/\/localhost:3000\/join\/([A-Za-z0-9_-]+)/.exec(sent[0]!.text)![1]!;
    // The mail's Android link carries the invited address after the #, where no server sees it; the join link has none.
    const android = /http:\/\/localhost:3000\/android(\S*)/.exec(sent[0]!.text)![1]!;
    expect(android).toBe(`#${contactFragment("cal@example.com")}`);
    expect(sent[0]!.text).not.toMatch(/\?[^\s]*cal/i);
    expect(sent[0]!.text).toContain(`/join/${token}\n`);
    expect(payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household.emailInvites).toEqual([
      { id: expect.any(String), email: "cal@example.com", roleLabel: "View-only" },
    ]);

    const wrongAccount = payload(await call(joinLoader, `/join/${token}`, "ben"));
    expect(wrongAccount).toStrictEqual({ invite: { householdName: "The Lee kitchen", role: "viewer", status: "usable", emailMismatch: true } });
    expect(JSON.stringify(wrongAccount)).not.toContain("cal@example.com");
    const WrongAccountPage = createTestRoutesStub([
      { path: "/join/:token", Component: JoinPage, loader: () => wrongAccount },
    ]);
    render(<WrongAccountPage initialEntries={[`/join/${token}`]} />);
    expect(await screen.findByRole("heading", { level: 1, name: "This invite is for a different email address." })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Sign in with the invited account" })).toBeTruthy();
    expect(screen.getByText("Log out, then open this link again and sign in with the account it was sent to. To join with this account instead, ask for a new invite.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log out" }).getAttribute("href")).toBe("/logout");
    expect(screen.queryByRole("button", { name: "Join household" })).toBeNull();
    expect(document.body.innerHTML).not.toContain("cal@example.com");
    cleanup();

    const rightAccount = payload(await call(joinLoader, `/join/${token}`, "cal"));
    expect(rightAccount).toStrictEqual({ invite: { householdName: "The Lee kitchen", role: "viewer", status: "usable" } });
    expect(JSON.stringify(rightAccount)).not.toContain("cal@example.com");
    const RightAccountPage = createTestRoutesStub([
      { path: "/join/:token", Component: JoinPage, loader: () => rightAccount },
    ]);
    render(<RightAccountPage initialEntries={[`/join/${token}`]} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Join The Lee kitchen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Join household" })).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("cal@example.com");
    cleanup();

    const signedOut = await call(joinLoader, `/join/${token}`, null) as Response;
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get("Location")).toBe(`/login?redirectTo=${encodeURIComponent(`/join/${token}`)}`);
    const refused = await call(joinAction, `/join/${token}`, "ben", {});
    expect(statusOf(refused)).toBe(400);
    expect(payload(refused)).toStrictEqual({ error: "This invite is for a different email address." });
    expect(database.sqlite.prepare(`SELECT "usesLeft" FROM "HouseholdInvite" WHERE "householdId" = ?`).get(id)).toEqual({ usesLeft: 1 });
    expect(database.sqlite.prepare(`SELECT "userId" FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" = 'ben'`).get(id)).toBeUndefined();
    expect(((await call(joinAction, `/join/${token}`, "cal", {})) as Response).headers.get("Location")).toBe(`/households/${id}`);
    expect(payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household.emailInvites).toEqual([]);
  });

  it("leaves Android out of an invite from a self-hosted server, which keeps no list to ask on", async () => {
    const sent: Array<{ text: string }> = [];
    const mail = { ...baseEnv, SPOONJOY_SELF_HOSTED: "true", SPOONJOY_EMAIL_FROM: "hello@kitchen.example.com", EMAIL: { send: async (message: { text: string }) => { sent.push(message); } } };
    const id = await makeHousehold();
    await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "cal@example.com" }, mail);
    expect(sent[0]!.text).toContain("/join/");
    expect(sent[0]!.text).not.toContain("ndroid");
  });

  it("leaves one invite link that works, the one it shows, when Copy invite link is sent again after a lost answer", async () => {
    const id = await makeHousehold();
    const copy = async (role: string, token: string) =>
      new URL(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "invite", role, token })).inviteUrl).pathname;
    const lost = await copy("member", "opened-once");
    // They picked another role before pressing again: the link shown is for that one.
    const shown = await copy("viewer", "opened-once");
    expect(statusOf(await call(joinAction, lost, "ben", {}))).toBe(400);
    expect(((await call(joinAction, shown, "ben", {})) as Response).headers.get("Location")).toBe(`/households/${id}`);
    expect(database.sqlite.prepare(`SELECT "role" FROM "HouseholdMember" WHERE "userId" = 'ben'`).all()).toEqual([{ role: "viewer" }]);
    expect(database.sqlite.prepare(`SELECT "usesLeft" FROM "HouseholdInvite"`).all()).toEqual([{ usesLeft: 0 }]);
    // Another press makes another invite.
    await copy("member", "opened-again");
    expect(database.sqlite.prepare(`SELECT "id" FROM "HouseholdInvite"`).all()).toHaveLength(2);
  });

  it("mails an address once when Send invite is sent again after a lost answer, and says it has it already", async () => {
    const sent: Array<{ to: string; text: string }> = [];
    const refuse = { next: false };
    const mail = {
      ...baseEnv,
      SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app",
      EMAIL: { send: async (message: { to: string; text: string }) => {
        if (refuse.next) { refuse.next = false; throw new Error("refused"); }
        sent.push(message);
      } },
    };
    const id = await makeHousehold();
    const send = (email: string, role = "member", token = "opened-once") =>
      call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email, role, token }, mail);
    const waiting = async () => payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household.emailInvites
      .map((invite: { email: string; roleLabel: string }) => `${invite.email} ${invite.roleLabel}`).sort();

    expect(payload(await send("cal@example.com"))).toEqual({ invitedEmail: "cal@example.com" });
    // The role picked last is the one the mailed link gives.
    expect(payload(await send(" Cal@Example.com", "viewer"))).toEqual({ invitedEmail: "cal@example.com", sentBefore: true });
    expect(sent.map(({ to }) => to)).toEqual(["cal@example.com"]);
    expect(await waiting()).toEqual(["cal@example.com View-only"]);

    // Another address is another invite.
    await send("dee@example.com");
    expect(sent.map(({ to }) => to)).toEqual(["cal@example.com", "dee@example.com"]);
    expect(await waiting()).toEqual(["cal@example.com View-only", "dee@example.com Member"]);

    // One the mail service refused was turned off, so sending again mails it.
    refuse.next = true;
    expect(statusOf(await send("eve@example.com"))).toBe(503);
    expect(payload(await send("eve@example.com"))).toEqual({ invitedEmail: "eve@example.com" });
    const token = /\/join\/([A-Za-z0-9_-]+)/.exec(sent[2]!.text)![1]!;
    expect(payload(await call(joinLoader, `/join/${token}`, "cal")).invite.status).toBe("usable");
  });

  it("mails no second invite when Send invite is sent again after the person joined, but mails a new one", async () => {
    const sent: Array<{ to: string; text: string }> = [];
    const mail = { ...baseEnv, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: async (message: { to: string; text: string }) => { sent.push(message); } } };
    const id = await makeHousehold();
    const send = async (token: string) =>
      payload(await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "cal@example.com", role: "member", token }, mail));
    await send("opened-once");
    const [link] = /\/join\/[A-Za-z0-9_-]+/.exec(sent[0]!.text)!;
    expect(((await call(joinAction, link, "cal", {})) as Response).headers.get("Location")).toBe(`/households/${id}`);

    expect(await send("opened-once")).toEqual({ invitedEmail: "cal@example.com", sentBefore: true });
    expect(sent).toHaveLength(1);
    expect(database.sqlite.prepare(`SELECT "usesLeft" FROM "HouseholdInvite"`).all()).toEqual([{ usesLeft: 0 }]);

    expect(await send("opened-again")).toEqual({ invitedEmail: "cal@example.com" });
    expect(sent).toHaveLength(2);
  });

  it("finishes mailing an invite when the browser hangs up first, and says to a second send only that it has it", async () => {
    let deliver!: () => void;
    const mail = { ...baseEnv, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: () => new Promise<void>((resolve) => { deliver = resolve; }) } };
    const kept: Promise<unknown>[] = [];
    const id = await makeHousehold();
    const answer = call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "cal@example.com", token: "opened-once" }, mail, {
      waitUntil: (promise) => { kept.push(promise); },
    });
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
    expect(kept).toHaveLength(1);
    // The mail may still be refused, so this answer doesn't say it was sent.
    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "cal@example.com", token: "opened-once" }, mail)))
      .toEqual({ invitedEmail: "cal@example.com", sentBefore: true });
    deliver();
    await expect(kept[0]).resolves.toEqual({ ok: true, value: { to: "cal@example.com" } });
    expect(payload(await answer)).toEqual({ invitedEmail: "cal@example.com" });
  });

  it("cancels an email invite for its owner, so its link stops working; anyone else is refused with 403", async () => {
    const sent: Array<{ text: string }> = [];
    const mail = { ...baseEnv, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: async (message: { text: string }) => { sent.push(message); } } };
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    await call(householdAction, `/households/${id}`, "ann", { intent: "email-invite", email: "cal@example.com" }, mail);
    const token = /\/join\/([A-Za-z0-9_-]+)/.exec(sent[0]!.text)![1]!;
    const [pending] = payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household.emailInvites;

    const refused = await call(householdAction, `/households/${id}`, "ben", { intent: "revoke-invite", inviteId: pending.id });
    expect(statusOf(refused)).toBe(403);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "revoke-invite", inviteId: "nope" }))).toBe(400);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "revoke-invite" }))).toBe(400);

    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "revoke-invite", inviteId: pending.id }))).toEqual({ done: "revoked" });
    expect(payload(await call(householdLoader, `/households/${id}`, "ann", undefined, mail)).household.emailInvites).toEqual([]);
    expect(statusOf(await call(joinAction, `/join/${token}`, "cal", {}))).toBe(400);
  });

  it("refuses an email invite from a non-owner (403), without an address (400), and where mail can't go (503)", async () => {
    const refusing = { ...baseEnv, SPOONJOY_EMAIL_FROM: "hello@spoonjoy.app", EMAIL: { send: async () => { throw new Error("refused"); } } };
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    const send = (user: string, fields: Record<string, string>, env: Record<string, unknown>) =>
      call(householdAction, `/households/${id}`, user, { intent: "email-invite", ...fields }, env);

    const notOwner = await send("ben", { email: "cal@example.com" }, refusing);
    expect(statusOf(notOwner)).toBe(403);
    expect(payload(notOwner)).toEqual({ error: "Only an owner can invite people." });
    expect(statusOf(await send("ann", {}, refusing))).toBe(400);
    const wrongNumber = await send("ann", { email: "555-0123" }, refusing);
    expect(statusOf(wrongNumber)).toBe(400);
    expect(payload(wrongNumber)).toEqual({ error: "That doesn't look right. Check it, and start a phone number with its country code, like +44." });
    const noMail = await send("ann", { email: "cal@example.com" }, baseEnv);
    expect(statusOf(noMail)).toBe(503);
    expect(payload(noMail)).toEqual({ error: "Email isn't set up on this Spoonjoy server. Make an invite link and send it to them yourself." });
    const bounced = await send("ann", { email: "cal@example.com" }, refusing);
    expect(statusOf(bounced)).toBe(503);
    expect(payload(bounced)).toEqual({ error: "The mail service turned down the invite to cal@example.com, so it is turned off. Make an invite link and send it to them yourself." });
    expect(payload(await call(householdLoader, `/households/${id}`, "ann", undefined, refusing)).household.emailInvites).toEqual([]);
  });

  it("refuses an invite from a non-owner, and lets a member leave", async () => {
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    const refused = await call(householdAction, `/households/${id}`, "ben", { intent: "invite", role: "member" });
    // Refusals about who is asking are 403, like the app's other permission refusals; input it can't use is 400.
    expect(statusOf(refused)).toBe(403);
    expect(payload(refused)).toEqual({ error: "Only an owner can invite people." });
    const badInvite = await call(householdAction, `/households/${id}`, "ann", { intent: "invite", role: "owner" });
    expect(statusOf(badInvite)).toBe(400);
    const owner = await call(householdAction, `/households/${id}`, "ann", { intent: "leave" });
    expect(statusOf(owner)).toBe(403);
    expect(payload(owner)).toEqual({ error: "Make someone else an owner before you leave." });
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "dance" }))).toBe(400);
    const left = (await call(householdAction, `/households/${id}`, "ben", { intent: "leave" })) as Response;
    expect(left.headers.get("Location")).toBe("/households");
    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "dance" }))).toEqual({ error: "Unknown action." });
  });

  it("says to try again (503) when the household changes under every try", async () => {
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    const changing = { ...baseEnv, DB: neverStill(database.binding) };
    for (const [user, fields] of [
      ["ann", { intent: "role", targetId: "ben", role: "viewer" }],
      ["ann", { intent: "remove", targetId: "ben" }],
      ["ben", { intent: "leave" }],
    ] as const) {
      const busy = await call(householdAction, `/households/${id}`, user, fields, changing);
      expect(statusOf(busy), fields.intent).toBe(503);
      expect(payload(busy)).toEqual({ error: "The household just changed. Try again." });
    }
  });

  it("lets an owner change someone's role and remove them, and no one else", async () => {
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    expect(payload(await call(householdLoader, `/households/${id}`, "ann")).household.canManage).toBe(true);
    expect(payload(await call(householdLoader, `/households/${id}`, "ben")).household.canManage).toBe(false);

    const changed = await call(householdAction, `/households/${id}`, "ann", { intent: "role", targetId: "ben", role: "viewer" });
    expect(payload(changed)).toEqual({ done: "role" });
    const seen = payload(await call(householdLoader, `/households/${id}`, "ann"));
    expect(seen.household.members.map((m: { userId: string; role: string }) => [m.userId, m.role])).toEqual([
      ["ann", "owner"],
      ["ben", "viewer"],
    ]);

    const refused = await call(householdAction, `/households/${id}`, "ben", { intent: "role", targetId: "ann", role: "viewer" });
    expect(statusOf(refused)).toBe(403);
    expect(payload(refused)).toEqual({ error: "Only an owner can change roles." });
    const notRemoved = await call(householdAction, `/households/${id}`, "ben", { intent: "remove", targetId: "ann" });
    expect(statusOf(notRemoved)).toBe(403);
    expect(payload(notRemoved)).toEqual({ error: "Only an owner can remove people." });
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "role", targetId: "ann", role: "member" }))).toBe(403);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "remove", targetId: "ann" }))).toBe(403);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "role", targetId: "ben", role: "chef" }))).toBe(400);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "role", role: "viewer" }))).toBe(400);
    expect(statusOf(await call(householdAction, `/households/${id}`, "ann", { intent: "remove" }))).toBe(400);

    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "role", role: "viewer" }))).toEqual({
      error: "That person isn't in this household.",
    });
    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "remove" }))).toEqual({
      error: "That person isn't in this household.",
    });
    expect(payload(await call(householdAction, `/households/${id}`, "ann", { intent: "remove", targetId: "ben" }))).toEqual({ done: "removed" });
    expect(statusOf(await call(householdLoader, `/households/${id}`, "ben"))).toBe(404);
  });

  it("lets an owner rename the household; someone else is refused with 403, and a name it can't use with 400", async () => {
    const id = await makeHousehold();
    await call(joinAction, `/join/${await makeInvite(id)}`, "ben", {});
    expect(payload(await call(householdLoader, `/households/${id}`, "ben")).household.canRename).toBe(false);

    const renamed = await call(householdAction, `/households/${id}`, "ann", { intent: "rename", name: "The Lee and Okafor kitchen" });
    expect(payload(renamed)).toEqual({ done: "renamed" });
    expect(payload(await call(householdLoader, `/households/${id}`, "ben")).household.name).toBe("The Lee and Okafor kitchen");

    const refused = await call(householdAction, `/households/${id}`, "ben", { intent: "rename", name: "Ben's" });
    expect(statusOf(refused)).toBe(403);
    expect(payload(refused)).toEqual({ error: "Only an owner can rename the household." });
    const blank = await call(householdAction, `/households/${id}`, "ann", { intent: "rename", name: " " });
    expect(statusOf(blank)).toBe(400);
    expect(payload(blank)).toEqual({ error: "Give the household a name." });
    const missing = await call(householdAction, `/households/${id}`, "ann", { intent: "rename" });
    expect(statusOf(missing)).toBe(400);
    const blocked = await call(householdAction, `/households/${id}`, "ann", { intent: "rename", name: "kkk kitchen" });
    expect(statusOf(blocked)).toBe(400);
    expect(payload(await call(householdLoader, `/households/${id}`, "ann")).household.name).toBe("The Lee and Okafor kitchen");
  });

  it("shows owners the household's name to change, and no one else", async () => {
    const submitted: Array<Record<string, string>> = [];
    const pageFor = (canRename: boolean) =>
      createTestRoutesStub([
        {
          path: "/households/:id",
          Component: HouseholdPage,
          loader: () => ({
            linkInviteIds: ["tok"],
            household: {
              id: "h1",
              name: "Home",
              myRole: canRename ? "owner" : "member",
              canInvite: canRename,
              emailInvites: [],
              canManage: canRename,
              canRename,
              maxNameLength: 80,
              roleChoices: [],
              members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
            },
          }),
          action: async ({ request }: { request: Request }) => {
            submitted.push(Object.fromEntries((await request.formData()) as unknown as Iterable<[string, string]>));
            return { done: "renamed" };
          },
        },
      ]);

    const Member = pageFor(false);
    render(<Member initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    expect(screen.queryByLabelText("Household name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    cleanup();

    const Owner = pageFor(true);
    const user = userEvent.setup();
    render(<Owner initialEntries={["/households/h1"]} />);
    const field = await screen.findByLabelText("Household name");
    expect(field).toHaveValue("Home");
    expect(field).toHaveAttribute("maxlength", "80");
    await user.clear(field);
    await user.type(field, "The Lee kitchen");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await vi.waitFor(() => expect(submitted).toEqual([{ intent: "rename", name: "The Lee kitchen" }]));
  });

  it("gives owners a menu on everyone else's row to change their role or remove them", async () => {
    const submitted: Array<Record<string, string>> = [];
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "owner",
            canInvite: true,
            emailInvites: [],
            canManage: true,
            roleChoices: [
              { value: "owner", label: "Owner" },
              { value: "member", label: "Member" },
              { value: "viewer", label: "View-only" },
            ],
            members: [
              { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true },
              { userId: "ben", username: "ben_cooks", photoUrl: null, role: "member", roleLabel: "Member", me: false },
            ],
          },
        }),
        action: async ({ request }: { request: Request }) => {
          submitted.push(Object.fromEntries((await request.formData()) as unknown as Iterable<[string, string]>));
          return { done: "role" };
        },
      },
    ]);
    const user = userEvent.setup();
    render(<Stub initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    expect(screen.queryByRole("button", { name: "Actions for ann_cooks" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Actions for ben_cooks" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "View-only" }));
    await vi.waitFor(() => expect(submitted).toEqual([{ intent: "role", targetId: "ben", role: "viewer" }]));

    // The menu comes back once the change is saved.
    await user.click(await screen.findByRole("button", { name: "Actions for ben_cooks" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from household" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remove ben_cooks?" });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await vi.waitFor(() => expect(submitted[1]).toEqual({ intent: "remove", targetId: "ben" }));
  });

  it("shows a row saving until the server answers, then its role, and keeps the old role with the reason when refused", async () => {
    const server = { benRole: "member" as "member" | "viewer", refuse: false };
    let release: () => void = () => {};
    const labels = { owner: "Owner", member: "Member", viewer: "View-only" } as const;
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "owner",
            canInvite: false,
            emailInvites: [],
            canManage: true,
            roleChoices: [
              { value: "owner", label: "Owner" },
              { value: "member", label: "Member" },
              { value: "viewer", label: "View-only" },
            ],
            members: [
              { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true },
              { userId: "ben", username: "ben_cooks", photoUrl: null, role: server.benRole, roleLabel: labels[server.benRole], me: false },
            ],
          },
        }),
        action: async ({ request }: { request: Request }) => {
          const role = (await request.formData()).get("role") as "member" | "viewer";
          await new Promise<void>((resolve) => (release = resolve));
          if (server.refuse) return { error: "Only an owner can change roles." };
          server.benRole = role;
          return { done: "role" };
        },
      },
    ]);
    const user = userEvent.setup();
    render(<Stub initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    const people = () => screen.getByRole("list", { name: "People" });

    await user.click(screen.getByRole("button", { name: "Actions for ben_cooks" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "View-only" }));
    // While the server decides, the row says it's saving and still shows the role it has.
    expect(await within(people()).findByText("Saving")).toBeTruthy();
    expect(within(people()).getByText("Member")).toBeTruthy();
    expect(within(people()).queryByText("View-only")).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for ben_cooks" })).toBeNull();
    release();
    expect(await within(people()).findByText("View-only")).toBeTruthy();
    expect(within(people()).queryByText("Saving")).toBeNull();

    server.refuse = true;
    await user.click(await screen.findByRole("button", { name: "Actions for ben_cooks" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Member" }));
    expect(await within(people()).findByText("Saving")).toBeTruthy();
    release();
    expect(await screen.findByText("Only an owner can change roles.")).toBeTruthy();
    expect(within(people()).getByText("View-only")).toBeTruthy();
    expect(within(people()).queryByText("Saving")).toBeNull();
  });

  it("gives someone who can't manage people no member menus", async () => {
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "member",
            canInvite: false,
            emailInvites: [],
            canManage: false,
            members: [
              { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: false },
              { userId: "ben", username: "ben_cooks", photoUrl: null, role: "member", roleLabel: "Member", me: true },
            ],
          },
        }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    expect(screen.queryByRole("button", { name: "Actions for ann_cooks" })).toBeNull();
  });

  it("shows people, the invite form for owners and a new link once", async () => {
    const household = {
      id: "h1",
      name: "Home",
      myRole: "owner",
      canInvite: true,
      emailInvites: [],
      members: [
        { userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true },
        { userId: "ben", username: "ben_cooks", photoUrl: "/photos/ben.jpg", role: "viewer", roleLabel: "View-only", me: false },
      ],
    };
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({ household, linkInviteIds: ["tok"] }),
        action: () => ({ inviteUrl: "https://spoonjoy.app/join/tok", inviteId: "tok", invitedAs: "as a member", inviteDays: 14 }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Home" })).toBeTruthy();
    const people = screen.getByRole("list", { name: "People" });
    expect(within(people).getByText("ann_cooks (you)")).toBeTruthy();
    expect(within(people).getByText("View-only")).toBeTruthy();
    const shared = screen.getByRole("list", { name: "Shared" });
    expect(within(shared).getByRole("link", { name: /Shopping lists/ }).getAttribute("href")).toBe("/households/h1/lists");
    expect(within(shared).getByRole("link", { name: /Meal plan/ }).getAttribute("href")).toBe("/households/h1/plan");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByDisplayValue("https://spoonjoy.app/join/tok")).toBeTruthy();
    expect(await screen.findByText("Link copied. Anyone with it joins as a member. It works once, for 14 days.")).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe("https://spoonjoy.app/join/tok");
  });

  it("still shows a new invite link to copy by hand when the browser refuses the clipboard", async () => {
    const household = {
      id: "h1",
      name: "Home",
      myRole: "owner",
      canInvite: true,
      emailInvites: [],
      members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
    };
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({ household, linkInviteIds: ["tok"] }),
        action: () => ({ inviteUrl: "https://spoonjoy.app/join/tok", inviteId: "tok", invitedAs: "as a member", inviteDays: 14 }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    const user = userEvent.setup();
    const refused = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await user.click(await screen.findByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByDisplayValue("https://spoonjoy.app/join/tok")).toBeTruthy();
    expect(await screen.findByText("Anyone with this link joins as a member. It works once, for 14 days.")).toBeTruthy();
    expect(screen.queryByText(/^Link copied/)).toBeNull();
    expect(refused).toHaveBeenCalledWith("https://spoonjoy.app/join/tok");
    refused.mockRestore();
  });

  it("invites from one form: copy a link, or send it to an address where mail works", async () => {
    const submitted: Array<Record<string, string>> = [];
    const pageFor = (canEmailInvites: boolean) =>
      createTestRoutesStub([
        {
          path: "/households/:id",
          Component: HouseholdPage,
          loader: () => ({
            linkInviteIds: ["tok"],
            household: {
              id: "h1",
              name: "Home",
              myRole: "owner",
              canInvite: true,
              canEmailInvites,
              emailInvites: [],
              members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
            },
          }),
          action: async ({ request }: { request: Request }) => {
            const fields = Object.fromEntries((await request.formData()) as unknown as Iterable<[string, string]>);
            submitted.push(fields);
            return fields.intent === "invite"
              ? { inviteUrl: "https://spoonjoy.app/join/tok", inviteId: "tok", invitedAs: "as a member", inviteDays: 14 }
              : { invitedEmail: fields.email!, ...(fields.email === "dee@example.com" ? { sentBefore: true } : {}) };
          },
        },
      ]);

    const NoMail = pageFor(false);
    render(<NoMail initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    const linkOnly = screen.getByRole("form", { name: "Invite someone" });
    expect(within(linkOnly).queryByLabelText("Phone or email")).toBeNull();
    expect(within(linkOnly).queryByRole("button", { name: "Send invite" })).toBeNull();
    expect(within(linkOnly).getByRole("button", { name: "Copy invite link" })).toBeTruthy();
    cleanup();

    const WithMail = pageFor(true);
    render(<WithMail initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    const form = screen.getByRole("form", { name: "Invite someone" });
    expect(within(form).getAllByLabelText("They join as")).toHaveLength(1);
    expect(within(form).getByRole("option", { name: "Member: adds to the shared lists" })).toBeTruthy();
    const send = within(form).getByRole("button", { name: "Send invite" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await userEvent.type(within(form).getByLabelText("Phone or email"), "cal@example.com");
    expect(send.getAttribute("aria-disabled")).toBeNull();
    await userEvent.selectOptions(within(form).getByLabelText("They join as"), "viewer");
    await userEvent.click(send);
    expect(await screen.findByText("Invite sent to cal@example.com.")).toBeTruthy();
    expect(submitted).toEqual([{ role: "viewer", email: "cal@example.com", intent: "email-invite", token: expect.any(String) }]);
    expect((within(form).getByLabelText("Phone or email") as HTMLInputElement).value).toBe("");

    // Copying a link afterwards leaves a newly typed address where it is.
    await userEvent.type(within(form).getByLabelText("Phone or email"), "dee@example.com");
    await userEvent.click(within(form).getByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByDisplayValue("https://spoonjoy.app/join/tok")).toBeTruthy();
    expect((within(form).getByLabelText("Phone or email") as HTMLInputElement).value).toBe("dee@example.com");

    // An invite an earlier send made may still be on its way to the mail service, so the page doesn't say it was sent.
    await userEvent.click(send);
    expect(await screen.findByText("Your invite to dee@example.com was already made, so this didn't send another.")).toBeTruthy();
    expect(screen.queryByText(/Invite sent to/)).toBeNull();
  });

  it.each([true, false])("writes the text that invites a phone number, for the inviter to send (Android list: %s)", async (hasAndroidList) => {
    const submitted: Array<Record<string, string>> = [];
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "owner",
            canInvite: true,
            canEmailInvites: true,
            country: "US",
            hasAndroidList,
            emailInvites: [],
            members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
          },
        }),
        action: async ({ request }: { request: Request }) => {
          submitted.push(Object.fromEntries((await request.formData()) as unknown as Iterable<[string, string]>));
          return { inviteUrl: "https://spoonjoy.app/join/tok", inviteId: "tok", invitedAs: "as a member", inviteDays: 14 };
        },
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    await userEvent.type(await screen.findByLabelText("Phone or email"), "(415) 555-0123");
    await userEvent.click(screen.getByRole("button", { name: "Write the text" }));
    const link = await screen.findByRole("link", { name: "Text it to +14155550123" });
    // Written, so the field is ready for the next person and nothing is left to keep as unsent.
    expect(screen.getByLabelText("Phone or email")).toHaveValue("");
    // The number stays on this device: the server never gets it, and analytics skips the button that shows it.
    expect(submitted.map(({ intent }) => intent)).toEqual(["invite"]);
    expect(submitted[0]).not.toHaveProperty("email");
    expect(link.className).toContain("ph-no-capture");
    const href = link.getAttribute("href")!;
    expect(href).toMatch(/^sms:\+14155550123\?&body=/);
    const words = decodeURIComponent(href.split("&body=")[1]!);
    expect(words).toBe(
      hasAndroidList
        ? `Join Home on Spoonjoy: https://spoonjoy.app/join/tok\n\nOn Android? Hear when the app is out: https://spoonjoy.app/android#${contactFragment("+14155550123")}`
        : "Join Home on Spoonjoy: https://spoonjoy.app/join/tok",
    );

    // A link copied afterwards is for anyone, so it is not offered to that number.
    await userEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: /^Text it to/ })).toBeNull());
  });

  it("lists invites waiting to join under their heading, each with a way to cancel it", async () => {
    const submitted: Array<Record<string, string>> = [];
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "owner",
            canInvite: true,
            canEmailInvites: true,
            emailInvites: [
              { id: "i1", email: "dee@example.com", roleLabel: "Member" },
              { id: "i2", email: "eve@example.com", roleLabel: "View-only" },
            ],
            members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
          },
        }),
        action: async ({ request }: { request: Request }) => {
          submitted.push(Object.fromEntries((await request.formData()) as unknown as Iterable<[string, string]>));
          return { done: "revoked" };
        },
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    expect(await screen.findByRole("heading", { level: 3, name: "Waiting to join" })).toBeTruthy();
    expect(screen.getByText("2 invites")).toBeTruthy();
    const waiting = screen.getByRole("list", { name: "Waiting to join" });
    expect(within(waiting).getByText("dee@example.com")).toBeTruthy();
    expect(within(waiting).getByText("View-only")).toBeTruthy();
    await userEvent.click(within(waiting).getByRole("button", { name: "Cancel invite to eve@example.com" }));
    await vi.waitFor(() => expect(submitted).toEqual([{ intent: "revoke-invite", inviteId: "i2" }]));
  });

  it("counts a single invite waiting to join as 1 invite", async () => {
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "owner",
            canInvite: true,
            canEmailInvites: true,
            emailInvites: [{ id: "i1", email: "dee@example.com", roleLabel: "Member" }],
            members: [{ userId: "ann", username: "ann_cooks", photoUrl: null, role: "owner", roleLabel: "Owner", me: true }],
          },
        }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    expect(await screen.findByRole("heading", { level: 3, name: "Waiting to join" })).toBeTruthy();
    expect(screen.getByText("1 invite")).toBeTruthy();
  });

  it("hides the invite form from someone who can't invite, and shows an action's error", async () => {
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id",
        Component: HouseholdPage,
        loader: () => ({
          linkInviteIds: ["tok"],
          household: {
            id: "h1",
            name: "Home",
            myRole: "member",
            canInvite: false,
            emailInvites: [],
            members: [{ userId: "ben", username: "ben_cooks", photoUrl: null, role: "member", roleLabel: "Member", me: true }],
          },
        }),
        action: () => ({ error: "Make someone else an owner before you leave." }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Home" });
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Leave household" }));
    expect(await screen.findByText("Make someone else an owner before you leave.")).toBeTruthy();
  });
});

describe("/join/:token", () => {
  it("titles the page", () => {
    expect(joinMeta()).toEqual([{ title: "Join a household - Spoonjoy" }]);
  });

  it("says when a link doesn't work, and refuses to join with it", async () => {
    expect(payload(await call(joinLoader, "/join/nope", "ben"))).toEqual({ invite: null });
    const refused = await call(joinAction, "/join/nope", "ben", {});
    expect(statusOf(refused)).toBe(400);
    expect(payload(refused)).toEqual({ error: "This invite link doesn't work. Ask for a new one." });
  });

  it("offers to join, or says why it can't", async () => {
    const Stub = createTestRoutesStub([
      {
        path: "/join/:token",
        Component: JoinPage,
        loader: () => ({ invite: { householdName: "Home", role: "member", status: "usable" } }),
        action: () => ({ error: "This invite has already been used." }),
      },
    ]);
    render(<Stub initialEntries={["/join/t"]} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Join Home" })).toBeTruthy();
    expect(screen.getByText("You'll join as a member: you can add to the shared lists.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Join household" }));
    expect(await screen.findByText("This invite has already been used.")).toBeTruthy();
    cleanup();

    for (const [invite, text] of [
      [{ householdName: "Home", role: "viewer", status: "usable" }, "You'll join view-only: you can see what it shares."],
      [{ householdName: "Home", role: "member", status: "expired" }, "This invite has expired. Ask for a new one."],
      [{ householdName: "Home", role: "member", status: "revoked" }, "This invite was turned off. Ask for a new one."],
      [{ householdName: "Home", role: "member", status: "used" }, "This invite has already been used."],
      [null, "This invite link doesn't work. Ask for a new one."],
    ] as const) {
      const Page = createTestRoutesStub([{ path: "/join/:token", Component: JoinPage, loader: () => ({ invite }) }]);
      render(<Page initialEntries={["/join/t"]} />);
      expect(await screen.findByText(text)).toBeTruthy();
      cleanup();
    }
  });
});
