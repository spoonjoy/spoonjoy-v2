import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/analytics-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/analytics-server")>()),
  captureException: vi.fn(() => Promise.resolve()),
}));

import { Request as UndiciRequest } from "undici";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub } from "../utils";
import { createUserSessionCookie } from "~/lib/session.server";
import { migratedSqliteD1, type MigratedSqlite } from "../helpers/migrated-sqlite";
import PlanPage, { action, clientLoader, loader, meta } from "~/routes/households.$id.plan";
import { captureException } from "~/lib/analytics-server";

// A household's meal plan at /households/:id/plan: its cooks read the week, owners and members plan and remove meals,
// and view-only members only read. People outside the household get a 404.

let database: MigratedSqlite;
let env: Record<string, unknown>;
const cookies: Record<string, string> = {};

type Answer = { type?: string; data?: unknown; init?: { status?: number } } & Record<string, unknown>;

type CallOptions = { query?: string; fields?: Record<string, string>; ctx?: { waitUntil: (promise: Promise<unknown>) => void } };

async function call(fn: (args: never) => Promise<unknown>, user: string, { query = "", fields, ctx }: CallOptions = {}) {
  const init: Record<string, unknown> = { headers: { Cookie: cookies[user]! } };
  if (fields) {
    init.method = "POST";
    (init.headers as Record<string, string>)["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(fields).toString();
  }
  const request = new UndiciRequest(`http://localhost:3000/households/h1/plan${query}`, init) as unknown as Request;
  try {
    return (await fn({ request, params: { id: "h1" }, context: { cloudflare: { env, ...(ctx ? { ctx } : {}) } } } as never)) as Answer | Response;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

// oxlint-disable-next-line typescript/no-explicit-any -- assertions read whatever shape each answer has
function payload(result: unknown): any {
  const answer = result as Answer;
  return answer?.type === "DataWithResponseInit" ? answer.data : answer;
}

function statusOf(result: unknown): number {
  if (result instanceof Response) return result.status;
  const answer = result as Answer;
  return answer?.type === "DataWithResponseInit" ? (answer.init?.status ?? 200) : 200;
}

const run = (sql: string) => database.sqlite.prepare(sql).run();
const WEEK = "?week=2027-03-01";
const note = (title: string) => ({ intent: "add-note", date: "2027-03-02", mealType: "dinner", title });

function entries(result: unknown): Array<{ title: string; recipeTitle: string | null; listedScale: number }> {
  return payload(result).week.days.flatMap((day: { entries: unknown[] }) => day.entries);
}

// Prisma's D1 adapter announces, once and on Linux only, that the plan's upsert runs without a transaction.
const PRISMA_D1_TRANSACTION_WARNING =
  "prisma:warn Cloudflare D1 does not support transactions yet. When using Prisma's D1 adapter, " +
  "implicit & explicit transactions will be ignored and run as individual queries, which breaks " +
  "the guarantees of the ACID properties of transactions. For more details see " +
  "https://pris.ly/d/d1-transactions";
let restoreInfo = () => {};

beforeEach(async () => {
  const originalInfo = console.info;
  const spy = vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    if (args.length === 1 && args[0] === PRISMA_D1_TRANSACTION_WARNING) return;
    Reflect.apply(originalInfo, console, args);
  });
  restoreInfo = () => spy.mockRestore();
  database = migratedSqliteD1();
  env = { DB: database.binding };
  for (const id of ["ann", "ben", "cal", "dee"]) {
    run(`INSERT INTO "User" ("id", "email", "username") VALUES ('${id}', '${id}@example.com', '${id}_cooks')`);
    cookies[id] = (await createUserSessionCookie(id, { DB: database.binding } as Parameters<typeof createUserSessionCookie>[1])).split(";")[0]!;
  }
  run(`INSERT INTO "Household" ("id", "name") VALUES ('h1', 'The Lee kitchen')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'ann', 'owner')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'ben', 'member')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'cal', 'viewer')`);
  // Ben keeps a recipe to the household; Dee, outside it, keeps one to hers.
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r-ben', 'Ben''s Stew', 'ben', 'household')`);
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r-dee', 'Dee''s Pie', 'dee', 'household')`);
});

afterEach(() => {
  restoreInfo();
  cleanup();
  database.close();
});

describe("a household's meal plan", () => {
  it("is titled for the household", () => {
    expect(meta({ data: { household: { name: "The Lee kitchen" } } } as never)).toEqual([{ title: "Meal plan - The Lee kitchen - Spoonjoy" }]);
    expect(meta({ data: undefined } as never)).toEqual([{ title: "Meal plan - Spoonjoy" }]);
  });

  it("lets an owner and a member plan meals that every cook in the household reads, after a reload too", async () => {
    expect(statusOf(await call(action, "ann", { fields: note("Pizza night") }))).toBe(302);
    expect(statusOf(await call(action, "ben", { fields: { ...note("Leftovers"), mealType: "lunch" } }))).toBe(302);
    for (const reader of ["ann", "ben", "cal"]) {
      const loaded = await call(loader, reader, { query: WEEK });
      expect(entries(loaded).map((entry) => entry.title).sort(), reader).toEqual(["Leftovers", "Pizza night"]);
    }
  });

  it("sends a new meal back to the household's week", async () => {
    const answer = (await call(action, "ben", { fields: note("Tacos") })) as Response;
    expect(answer.headers.get("Location")).toBe("/households/h1/plan?week=2027-03-02");
  });

  it("offers the household's recipes to plan, and none kept to another household", async () => {
    const loaded = payload(await call(loader, "ann", { query: WEEK }));
    expect(loaded.recipes).toEqual([{ id: "r-ben", title: "Ben's Stew" }]);
    expect(statusOf(await call(action, "ann", { fields: { intent: "add-recipe", date: "2027-03-03", mealType: "dinner", recipeId: "r-ben", scaleFactor: "2" } }))).toBe(302);
    expect(entries(await call(loader, "cal", { query: WEEK })).map((entry) => entry.recipeTitle)).toEqual(["Ben's Stew"]);
    const refused = await call(action, "ann", { fields: { intent: "add-recipe", date: "2027-03-03", mealType: "dinner", recipeId: "r-dee", scaleFactor: "1" } });
    expect(statusOf(refused)).toBe(400);
  });

  it("removes a meal for an owner or a member", async () => {
    await call(action, "ann", { fields: note("Eat out") });
    const [planned] = payload(await call(loader, "ben", { query: WEEK })).week.days[1].entries;
    expect(payload(await call(action, "ben", { fields: { intent: "remove", entryId: planned.id } }))).toEqual({ intent: "remove", removed: true });
    expect(entries(await call(loader, "ann", { query: WEEK }))).toEqual([]);
  });

  it("lets a view-only member read the plan and change nothing", async () => {
    await call(action, "ann", { fields: note("Soup") });
    const loaded = payload(await call(loader, "cal", { query: WEEK }));
    expect(loaded).toMatchObject({ household: { id: "h1", name: "The Lee kitchen" }, canEdit: false });
    const [planned] = loaded.week.days[1].entries;
    for (const fields of [note("Sneaky"), { intent: "remove", entryId: planned.id }]) {
      const refused = await call(action, "cal", { fields });
      expect(statusOf(refused)).toBe(403);
      expect(payload(refused)).toMatchObject({ errors: { general: "View-only members read the household's plan but can't change it." } });
    }
    expect(entries(await call(loader, "ann", { query: WEEK })).map((entry) => entry.title)).toEqual(["Soup"]);
  });

  it("is not found for someone outside the household", async () => {
    expect(statusOf(await call(loader, "dee"))).toBe(404);
    expect(statusOf(await call(action, "dee", { fields: note("Intruder") }))).toBe(404);
  });

  it("refuses what the plan can't do here", async () => {
    expect(payload(await call(action, "ann", { fields: { intent: "share", week: "2027-03-01" } }))).toEqual({
      intent: "share",
      errors: { general: "That isn't something the plan can do." },
    });
    expect(payload(await call(action, "ann", { fields: { title: "No intent" } }))).toEqual({ errors: { general: "That isn't something the plan can do." } });
  });
});

describe("a recipe's link to a household's plan, when the server takes the cook to be on another day", () => {
  // Dec 21 for the server, which goes by UTC here, and Dec 20 for the cook.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T02:00:00Z"));
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "America/Los_Angeles" } as Intl.ResolvedDateTimeFormatOptions);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
  });

  it.each([
    { link: "names no week", query: "?recipe=r-ben", day: "Sunday, Dec 20" },
    { link: "names the cook's week", query: "?week=2026-12-14&recipe=r-ben", day: "Sunday, Dec 20" },
    { link: "names another week", query: "?week=2026-12-21&recipe=r-ben", day: "Monday, Dec 21" },
  ])("opens its sheet on $day when it $link (#1501)", async ({ query, day }) => {
    const loaded = payload(await call(loader, "ben", { query }));
    const Stub = createTestRoutesStub([{ path: "/households/:id/plan", Component: PlanPage, loader: () => loaded }]);
    render(<Stub initialEntries={[`/households/h1/plan${query}`]} />);
    expect(await screen.findByRole("dialog")).toHaveAccessibleName(`Add to ${day}`);
  });

  it("keeps the open sheet when the page's own second load fails (#1603)", async () => {
    const query = "?recipe=r-ben";
    const loaded = payload(await call(loader, "ben", { query }));
    const loads = vi.fn().mockResolvedValueOnce(loaded).mockRejectedValue(new Error("Unexpected Server Error"));
    const Stub = createTestRoutesStub([{ path: "/households/:id/plan", Component: PlanPage, loader: ({ request }) => clientLoader({ request, serverLoader: loads }) }]);
    render(<Stub initialEntries={[`/households/h1/plan${query}`]} />);
    const sheet = await screen.findByRole("dialog");
    await waitFor(() => expect(loads).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBe(sheet);
  });
});

describe("a household's week on one of its shopping lists", () => {
  const items = () => database.sqlite.prepare(`SELECT "text", "addedById" FROM "HouseholdListItem" WHERE "listId" = 'l1' ORDER BY "sortIndex"`).all();
  const shop = (fields: Record<string, string> = {}) => ({ intent: "add-week-to-list", week: "2027-03-01", listId: "l1", ...fields });

  beforeEach(async () => {
    run(`INSERT INTO "HouseholdList" ("id", "householdId", "name", "createdById") VALUES ('l1', 'h1', 'Groceries', 'ann')`);
    run(`INSERT INTO "Household" ("id", "name") VALUES ('h2', 'Cabin')`);
    run(`INSERT INTO "HouseholdList" ("id", "householdId", "name", "createdById") VALUES ('l2', 'h2', 'Cabin list', NULL)`);
    run(`INSERT OR IGNORE INTO "Unit" ("id", "name") VALUES ('u-cup', 'cup')`);
    run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('i-beans', 'beans')`);
    run(`INSERT INTO "RecipeStep" ("id", "recipeId", "stepNum", "description") VALUES ('s1', 'r-ben', 1, 'Simmer')`);
    run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId")
      VALUES ('g1', 'r-ben', 1, 1.5, (SELECT "id" FROM "Unit" WHERE "name" = 'cup'), (SELECT "id" FROM "IngredientRef" WHERE "name" = 'beans'))`);
    await call(action, "ben", { fields: { intent: "add-recipe", date: "2027-03-03", mealType: "dinner", recipeId: "r-ben", scaleFactor: "2" } });
  });

  it("offers an owner or a member the household's lists, and a view-only member none", async () => {
    expect(payload(await call(loader, "ann", { query: WEEK })).lists).toEqual([{ id: "l1", name: "Groceries" }]);
    expect(payload(await call(loader, "cal", { query: WEEK })).lists).toEqual([]);
  });

  it("puts the week's planned meals, scaled, on the chosen list once, as the cook who sent them, and then only a meal planned since", async () => {
    const answer = await call(action, "ann", { fields: shop() });
    expect(payload(answer)).toEqual({
      intent: "add-week-to-list",
      added: { meals: 1, missing: 0, planned: 1, gone: 0 },
      list: { name: "Groceries", href: "/households/h1/lists/l1" },
    });
    expect(payload(await call(action, "ann", { fields: shop() })).added).toEqual({ meals: 0, missing: 0, planned: 1, gone: 0 });
    expect(items()).toEqual([{ text: "3 cup beans", addedById: "ann" }]);
    expect(entries(await call(loader, "ben", { query: WEEK })).map((entry) => entry.listedScale)).toEqual([2]);

    await call(action, "ben", { fields: { intent: "add-recipe", date: "2027-03-04", mealType: "dinner", recipeId: "r-ben", scaleFactor: "1" } });
    expect(payload(await call(action, "ann", { fields: shop() })).added).toEqual({ meals: 1, missing: 0, planned: 2, gone: 0 });
    expect(items()).toEqual([{ text: "3 cup beans", addedById: "ann" }, { text: "1 ½ cup beans", addedById: "ann" }]);
  });

  it("refuses a list from another household, a missing week and a view-only member", async () => {
    expect(payload(await call(action, "ann", { fields: shop({ listId: "l2" }) }))).toEqual({
      intent: "add-week-to-list",
      errors: { general: "Choose one of the household's shopping lists." },
    });
    expect(payload(await call(action, "ann", { fields: shop({ listId: "" }) })).errors.general).toBe("Choose one of the household's shopping lists.");
    const { listId: _, ...noList } = shop();
    expect(payload(await call(action, "ann", { fields: noList })).errors.general).toBe("Choose one of the household's shopping lists.");
    expect(payload(await call(action, "ann", { fields: shop({ week: "soon" }) })).errors.general).toBe("Choose a week to shop for.");
    expect(statusOf(await call(action, "cal", { fields: shop() }))).toBe(403);
    expect(items()).toEqual([]);
  });

  it("shows a member the list to pick and what went on it", async () => {
    const loaded = payload(await call(loader, "ben", { query: WEEK }));
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id/plan",
        Component: PlanPage,
        loader: () => loaded,
        action: () => ({ intent: "add-week-to-list", added: { meals: 1, missing: 0, planned: 1, gone: 0 }, list: { name: "Groceries", href: "/households/h1/lists/l1" } }),
      },
    ]);
    render(<Stub initialEntries={["/households/h1/plan?week=2027-03-01"]} />);
    expect(await screen.findByRole("combobox", { name: "Shopping list" })).toHaveValue("l1");
    await userEvent.setup().click(screen.getByRole("button", { name: "Add 1 meal to the list" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Added 1 meal to Groceries.");
    expect(within(screen.getByRole("status")).getByRole("link", { name: "Open the list" })).toHaveAttribute("href", "/households/h1/lists/l1");
  });

  /** Ben's page as it loaded, whose button really shops, still showing what it did then. */
  async function openPage() {
    const loaded = payload(await call(loader, "ben", { query: WEEK }));
    const answers: unknown[] = [];
    const Stub = createTestRoutesStub([
      {
        path: "/households/:id/plan",
        Component: PlanPage,
        loader: () => loaded,
        action: async ({ request }) => {
          const said = payload(await call(action, "ben", { fields: Object.fromEntries(new URLSearchParams(await request.text())) }));
          answers.push(said.added);
          return said;
        },
      },
    ]);
    render(<Stub initialEntries={["/households/h1/plan?week=2027-03-01"]} />);
    await screen.findByRole("combobox", { name: "Shopping list" });
    return { answers };
  }

  it("says the week has no meals left when another cook removed the one this page still shows", async () => {
    await openPage();
    run(`UPDATE "HouseholdPlanEntry" SET "deletedAt" = CURRENT_TIMESTAMP`);
    await userEvent.setup().click(screen.getByRole("button", { name: "Add 1 meal to the list" }));
    expect(await screen.findByText("This week no longer has any meals to shop for, so nothing was added to the list.")).toBeInTheDocument();
    expect(items()).toEqual([]);
  });

  it("says which meals are gone when another cook removed one and put the rest on the list", async () => {
    await call(action, "ben", { fields: { intent: "add-recipe", date: "2027-03-04", mealType: "dinner", recipeId: "r-ben", scaleFactor: "1" } });
    await openPage();
    run(`UPDATE "HouseholdPlanEntry" SET "deletedAt" = CURRENT_TIMESTAMP WHERE "date" = '2027-03-04'`);
    await call(action, "ann", { fields: shop() });
    await userEvent.setup().click(screen.getByRole("button", { name: "Add 2 meals to the list" }));
    expect(await screen.findByText("1 meal is no longer in this week's plan. The rest were already on the list, so nothing more went on it.")).toBeInTheDocument();
    expect(items()).toEqual([{ text: "3 cup beans", addedById: "ann" }]);
  });

  it.each([
    ["deleted", `UPDATE "Recipe" SET "deletedAt" = CURRENT_TIMESTAMP WHERE "id" = 'r-ben'`, 1],
    ["gone with its cook's account", `DELETE FROM "Recipe" WHERE "id" = 'r-ben'`, 0],
  ])("says each time that a planned recipe is no longer available once it is %s, never that it was on the list", async (_how, sql, planned) => {
    const { answers } = await openPage();
    run(sql);
    const user = userEvent.setup();
    for (const press of [1, 2]) {
      await user.click(screen.getByRole("button", { name: "Add 1 meal to the list" }));
      await waitFor(() => expect(answers).toHaveLength(press));
      expect(await screen.findByText(/^Added 0 meals to Groceries; 1 recipe is no longer available\./)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 meal to the list" })).not.toHaveAttribute("aria-busy", "true"));
    }
    expect(answers).toEqual(Array(2).fill({ meals: 0, missing: 1, planned, gone: 0 }));
    expect(entries(await call(loader, "ben", { query: WEEK })).map((entry) => entry.listedScale)).toEqual([0]);
    expect(items()).toEqual([]);
  });

  it("points a member with no lists yet at making one", async () => {
    run(`DELETE FROM "HouseholdList" WHERE "id" = 'l1'`);
    const loaded = payload(await call(loader, "ben", { query: WEEK }));
    const Stub = createTestRoutesStub([{ path: "/households/:id/plan", Component: PlanPage, loader: () => loaded }]);
    render(<Stub initialEntries={["/households/h1/plan?week=2027-03-01"]} />);
    expect(await screen.findByText(/Make a shopping list to shop for the week\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Shopping lists" })).toHaveAttribute("href", "/households/h1/lists");
    expect(screen.queryByRole("button", { name: /to the list/ })).toBeNull();
  });

  it("offers no add while the week plans no recipe, and says once its meals are all on the list", async () => {
    const page = async () => {
      const loaded = payload(await call(loader, "ben", { query: WEEK }));
      const Stub = createTestRoutesStub([{ path: "/households/:id/plan", Component: PlanPage, loader: () => loaded }]);
      render(<Stub initialEntries={["/households/h1/plan?week=2027-03-01"]} />);
      await screen.findByRole("heading", { level: 1 });
    };
    await page();
    expect(screen.getByRole("button", { name: "Add 1 meal to the list" })).toBeInTheDocument();
    cleanup();

    await call(action, "ann", { fields: shop() });
    await page();
    expect(screen.getByRole("button", { name: "This week is on your list" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/On your list/)).toBeInTheDocument();
    cleanup();

    run(`UPDATE "HouseholdPlanEntry" SET "deletedAt" = CURRENT_TIMESTAMP`);
    await page();
    expect(screen.queryByRole("combobox", { name: "Shopping list" })).toBeNull();
    expect(screen.queryByRole("button", { name: /to the list|on your list/ })).toBeNull();
  });
});

describe("when the database fails a household plan write", () => {
  /** Makes the batches that write HouseholdPlanEntry throw `error`, leaving every read and every other table alone. */
  function failPlanWrites(error: Error) {
    const binding = database.binding;
    const writes = new WeakSet<object>();
    env = {
      ...env,
      POSTHOG_KEY: "phc_test",
      DB: {
        ...binding,
        prepare: (sql: string) => {
          const statement = binding.prepare(sql);
          if (!/(INSERT INTO|UPDATE) "HouseholdPlanEntry"/.test(sql)) return statement;
          return { bind: (...values: unknown[]) => { const bound = statement.bind(...values); writes.add(bound); return bound; } };
        },
        batch: async (statements: object[]) => {
          if (statements.some((statement) => writes.has(statement))) throw error;
          return binding.batch(statements as never);
        },
      },
    };
  }

  it("answers 503 while the database is unavailable, so the cook can try again", async () => {
    failPlanWrites(new Error("Network connection lost."));
    const answer = await call(action, "ben", { fields: note("Tacos") });
    expect(statusOf(answer)).toBe(503);
  });

  it("reports any other failure to PostHog, after the response when the worker can wait", async () => {
    failPlanWrites(new Error("boom"));
    const waitUntil = vi.fn();
    await expect(call(action, "ben", { fields: note("Tacos"), ctx: { waitUntil } })).rejects.toThrow("boom");
    expect(captureException).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ error: expect.any(Error), distinctId: "ben", route: "/households/h1/plan", extras: { action: "plan_add_note" } }),
    );
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(call(action, "ann", { fields: note("Soup") })).rejects.toThrow("boom");
    expect(captureException).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ distinctId: "ann" }));
  });
});

describe("the household plan page", () => {
  async function renderPage(user: string) {
    const loaded = await call(loader, user, { query: WEEK });
    const Stub = createTestRoutesStub([{ path: "/households/:id/plan", Component: PlanPage, loader: () => payload(loaded) }]);
    render(<Stub initialEntries={["/households/h1/plan?week=2027-03-01"]} />);
    await screen.findByRole("heading", { level: 1, name: "Week of Mar 1" });
  }

  it("names the household with a link back to it, links its weeks and lets a member plan each day", async () => {
    await call(action, "ann", { fields: note("Pizza night") });
    await renderPage("ben");
    expect(screen.getByRole("link", { name: "The Lee kitchen" })).toHaveAttribute("href", "/households/h1");
    expect(screen.getByRole("link", { name: "Next week" })).toHaveAttribute("href", "/households/h1/plan?week=2027-03-08");
    // An empty day has only its own button; a day with meals has the header's Add.
    const monday = screen.getByRole("region", { name: "Monday, Mar 1" });
    expect(within(monday).getByRole("button", { name: "Plan a meal for Monday" })).toBeInTheDocument();
    expect(within(monday).queryByRole("button", { name: "Add to Monday" })).toBeNull();
    const tuesday = screen.getByRole("region", { name: "Tuesday, Mar 2" });
    expect(within(tuesday).getByRole("button", { name: "Add to Tuesday" })).toBeInTheDocument();
    expect(within(tuesday).getByRole("button", { name: "Remove Pizza night from Tuesday" })).toBeInTheDocument();
  });

  it("shows a view-only member the week with no Add and no Remove", async () => {
    await call(action, "ann", { fields: note("Pizza night") });
    await renderPage("cal");
    expect(screen.queryByRole("button", { name: /^Add to / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Plan a meal for / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Monday, Mar 1" })).getByText("Nothing planned")).toBeInTheDocument();
    expect(screen.getByText("View-only: you can read this plan.")).toBeInTheDocument();
  });
});
