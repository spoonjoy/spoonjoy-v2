// @vitest-environment node
// Two devices, or two cooks of a household, changing one meal plan at the same moment (#1542). The first request has
// read the plan and is about to write when the second one runs from start to finish, so every run is the same race.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { Request as UndiciRequest } from "undici";
import { action as api, loader as apiRead } from "~/routes/api.v1.$";
import { action as householdPlanAction } from "~/routes/households.$id.plan";
import { action as planAction } from "~/routes/plan";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { getDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { createUserSessionCookie } from "~/lib/session.server";
import { interleavedD1 } from "../helpers/interleaved-d1";
import { expectConsoleError } from "../warning-policy";
import { migratedSqliteD1, type MigratedSqlite } from "../helpers/migrated-sqlite";

type Json = ReturnType<typeof JSON.parse>;
type Device = { userId: string; token: string; cookie: string };
type Binding = MigratedSqlite["binding"];
type Send = (device: Device, binding: Binding) => Promise<Json>;

const DAY = "2027-01-05";
const PLAN_ENTRY_WRITE = /(INSERT INTO|UPDATE)\s+(`main`\.)?[`"](Household)?PlanEntry[`"]/;
const LIST_WRITE = /INSERT INTO "(ShoppingListItem|HouseholdListItem)"/;
const PLAN_MADE = /INSERT INTO\s+(`main`\.)?[`"](MealPlan|HouseholdPlan)[`"]/;

let database: MigratedSqlite;
const devices: Record<string, Device> = {};
const run = (sql: string) => database.sqlite.prepare(sql).run();
const rows = (sql: string) => database.sqlite.prepare(sql).all() as Json[];

let sent = 0;
function call(method: string, path: string, body?: Json): Send {
  sent += 1;
  const clientMutationId = `m-${sent}`;
  return async (device, binding) => {
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${device.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify({ clientMutationId, ...body }) } : {}),
    }) as unknown as Request;
    const args = { request, params: { "*": path.split("?")[0] }, context: { cloudflare: { env: { DB: binding } } } } as never;
    const response = await (method === "GET" ? apiRead : api)(args);
    return { status: response.status, ...((await response.json()) as Json) };
  };
}

/** Sends both at once: `second` starts and finishes while `first` is about to make the write `at` matches. */
async function atOnce(first: [Device, Send], second: [Device, Send], at: RegExp): Promise<[Json, Json]> {
  let other: Json;
  const racing = interleavedD1(database.binding as never, at, async () => {
    other = await second[1](second[0], database.binding);
  });
  const answer = await first[1](first[0], racing.binding as never);
  expect(racing.landed()).toBe(true);
  return [answer, other];
}

const PRISMA_D1_TRANSACTION_WARNING = "prisma:warn Cloudflare D1 does not support transactions yet.";

beforeEach(async () => {
  const info = console.info;
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).startsWith(PRISMA_D1_TRANSACTION_WARNING)) Reflect.apply(info, console, args);
  });
  database = migratedSqliteD1();
  const db = await getDb({ DB: database.binding as never });
  for (const id of ["ann", "ben"]) {
    run(`INSERT INTO "User" ("id", "email", "username") VALUES ('${id}', '${id}@example.com', '${id}_cooks')`);
    const { token } = await createApiCredential(db, id, "Phone", { scopes: ["kitchen:read", "kitchen:write", "shopping_list:read", "shopping_list:write"] });
    const cookie = (await createUserSessionCookie(id, { DB: database.binding } as unknown as Parameters<typeof createUserSessionCookie>[1])).split(";")[0]!;
    devices[id] = { userId: id, token, cookie };
  }
  run(`INSERT INTO "Household" ("id", "name") VALUES ('h1', 'Home')`);
  run(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES ('h1', 'ann', 'owner'), ('h1', 'ben', 'member')`);
  run(`INSERT INTO "HouseholdList" ("id", "householdId", "name", "createdById") VALUES ('l1', 'h1', 'Groceries', 'ann')`);
  run(`INSERT OR IGNORE INTO "Unit" ("id", "name") VALUES ('u-cup', 'cup')`);
  run(`INSERT OR IGNORE INTO "IngredientRef" ("id", "name") VALUES ('i-rice', 'rice')`);
  run(`INSERT INTO "Recipe" ("id", "title", "chefId", "visibility") VALUES ('r1', 'Rice', 'ann', 'public')`);
  run(`INSERT INTO "RecipeStep" ("id", "recipeId", "stepNum", "description") VALUES ('s1', 'r1', 1, 'Cook')`);
  run(`INSERT INTO "Ingredient" ("id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId")
    VALUES ('g1', 'r1', 1, 6, (SELECT "id" FROM "Unit" WHERE "name" = 'cup'), (SELECT "id" FROM "IngredientRef" WHERE "name" = 'rice'))`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  database.close();
});

// A cook's own plan is raced by their two devices; a household's by two of its cooks.
describe.each([
  { plan: "a cook's own plan", on: "", list: {}, other: "ann", table: "PlanEntry" },
  { plan: "a household's plan", on: "?household=h1", list: { listId: "l1" }, other: "ben", table: "HouseholdPlanEntry" },
])("two changes at the same moment to $plan", ({ on, list, other, table }) => {
  const household = on !== "";
  const pair = () => [devices.ann!, devices[other]!] as const;
  const add = (more: Json = {}) => call("POST", `plan/entries${on}`, { kind: "recipe", recipeId: "r1", date: DAY, mealType: "dinner", ...more });
  const shop = (to = DAY) => call("POST", `plan/shopping-list${on}`, { from: DAY, to, ...list });
  const change = (method: string, id: string, body: Json) => call(method, `plan/entries/${id}${on}`, body);
  const plan = async () => {
    const answer = await call("GET", `plan?from=2027-01-01&to=2027-01-28${on.replace("?", "&")}`)(devices.ann!, database.binding);
    return answer.data.entries as Json[];
  };
  const planned = async (more?: Json) => (await add(more)(devices.ann!, database.binding)).data.entry as Json;
  /** What the list holds, one text per line on it. */
  const listed = () =>
    household
      ? rows(`SELECT "text" FROM "HouseholdListItem" ORDER BY "sortIndex"`).map(({ text }) => text)
      : rows(`SELECT "quantity" FROM "ShoppingListItem" WHERE "deletedAt" IS NULL`).map(({ quantity }) => `${quantity} cup rice`);

  it("puts the meals on the list once when both shop for the same days, and tells the second there was nothing left", async () => {
    await planned();
    const [ann, ben] = pair();
    const answers = await atOnce([ann, shop()], [ben, shop()], LIST_WRITE);
    expect(listed()).toEqual(["6 cup rice"]);
    expect(answers.map(({ status, data }) => [status, data.added])).toEqual([[200, 0], [200, 1]]);
    expect((await plan()).map((entry) => entry.onShoppingList)).toEqual([true]);
  });

  // The other request's server clock runs a second later, as when time passes between the two, or a second earlier.
  it.each([1000, -1000])("adds only the meals the other hadn't when their days overlap, and a phone that synced in between hears of it (clock %i ms)", async (later) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    await planned();
    await planned({ date: "2027-01-06" });
    const [ann, ben] = pair();
    // Both keep a cursor: the list's own sync, and the plan's.
    const listSync = (cursor = "") => call("GET", `shopping-list/sync${cursor}`)(devices.ann!, database.binding);
    const planSync = (cursor = "") => call("GET", `plan/sync${on}${cursor && `${household ? "&" : "?"}${cursor.slice(1)}`}`)(devices.ann!, database.binding);
    let listCursor = "";
    let planCursor = "";
    const shopFirstDay = shop();
    const shopThenSync: Send = async (device, binding) => {
      vi.setSystemTime(start + 5000);
      const answer = await shopFirstDay(device, binding);
      listCursor = `?cursor=${encodeURIComponent((await listSync()).data.nextCursor)}`;
      planCursor = `?cursor=${encodeURIComponent((await planSync()).data.nextCursor)}`;
      vi.setSystemTime(start + 5000 + later);
      return answer;
    };
    const answers = await atOnce([ann, shop("2027-01-06")], [ben, shopThenSync], LIST_WRITE);
    expect(listed()).toEqual(household ? ["6 cup rice", "6 cup rice"] : ["12 cup rice"]);
    expect(answers.map(({ data }) => data.added)).toEqual([1, 1]);
    if (household) {
      const [first, second] = rows(`SELECT "updatedAt" FROM "HouseholdListItem" ORDER BY "sortIndex"`).map(({ updatedAt }) => Date.parse(updatedAt));
      expect([first, second]).toEqual([start + 5000, start + 5000 + later]);
    } else {
      expect((await listSync(listCursor)).data.items).toMatchObject([{ quantity: 12 }]);
    }
    if (later > 0) expect((await planSync(planCursor)).data.changes).toMatchObject([{ entry: { date: "2027-01-06", onShoppingList: true } }]);
  });

  it("tells a phone that synced in between of the second of two moves, though its server's clock is behind", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const meal = await planned();
    const [ann, ben] = pair();
    let cursor = "";
    const sync = () => call("GET", `plan/sync${on || "?"}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`)(devices.ann!, database.binding);
    const toSnack = change("PATCH", meal.id, { mealType: "snack" });
    await atOnce([ann, change("PATCH", meal.id, { mealType: "lunch" })], [ben, async (device, binding) => {
      vi.setSystemTime(start + 5000);
      const answer = await toSnack(device, binding);
      cursor = (await sync()).data.nextCursor;
      vi.setSystemTime(start);
      return answer;
    }], PLAN_ENTRY_WRITE);
    expect((await sync()).data.changes).toMatchObject([{ id: meal.id, entry: { mealType: "lunch" } }]);
  });

  it("leaves off the list a meal removed as it was being shopped for", async () => {
    const meal = await planned();
    const [ann, ben] = pair();
    const [shopped] = await atOnce([ann, shop()], [ben, change("DELETE", meal.id, {})], LIST_WRITE);
    expect(shopped.data.added).toBe(0);
    expect(listed()).toEqual([]);
  });

  it("lets one of two moves from the same version win, and tells the other what the meal is now", async () => {
    const meal = await planned();
    const [ann, ben] = pair();
    const to = (mealType: string) => change("PATCH", meal.id, { mealType, baseVersion: meal.version });
    const [late, first] = await atOnce([ann, to("breakfast")], [ben, to("snack")], PLAN_ENTRY_WRITE);
    expect(first).toMatchObject({ status: 200, data: { entry: { mealType: "snack" } } });
    expect(late).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entryId: meal.id, entry: { mealType: "snack" } } } });
    expect((await plan()).map((entry) => entry.mealType)).toEqual(["snack"]);
  });

  it("tells both it's done when they make the same move", async () => {
    const meal = await planned();
    const [ann, ben] = pair();
    const to = () => change("PATCH", meal.id, { mealType: "snack", baseVersion: meal.version });
    const answers = await atOnce([ann, to()], [ben, to()], PLAN_ENTRY_WRITE);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
  });

  it("lets the last of two moves without a version win", async () => {
    const meal = await planned();
    const [ann, ben] = pair();
    const answers = await atOnce(
      [ann, change("PATCH", meal.id, { mealType: "breakfast" })],
      [ben, change("PATCH", meal.id, { mealType: "snack" })],
      PLAN_ENTRY_WRITE,
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect((await plan()).map((entry) => entry.mealType)).toEqual(["breakfast"]);
  });

  it("doesn't remove a meal that was moved after the version sent, nor move one that was removed", async () => {
    const meal = await planned();
    const gone = await planned();
    const [ann, ben] = pair();
    const [removal] = await atOnce(
      [ann, change("DELETE", meal.id, { baseVersion: meal.version })],
      [ben, change("PATCH", meal.id, { mealType: "snack", baseVersion: meal.version })],
      PLAN_ENTRY_WRITE,
    );
    expect(removal).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entry: { mealType: "snack" } } } });
    const [move] = await atOnce(
      [ann, change("PATCH", gone.id, { mealType: "lunch" })],
      [ben, change("DELETE", gone.id, {})],
      PLAN_ENTRY_WRITE,
    );
    expect(move).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { entry: null } } });
    expect((await plan()).map((entry) => entry.id)).toEqual([meal.id]);
  });

  it("gives two adds to one meal their own places, at the end or at a place asked for", async () => {
    await planned();
    const [ann, ben] = pair();
    const last = await atOnce([ann, add()], [ben, add()], PLAN_ENTRY_WRITE);
    expect(last.map(({ status, data }) => [status, data.entry.position])).toEqual([[201, 2], [201, 1]]);
    const first = await atOnce([ann, add({ position: 0 })], [ben, add({ position: 0 })], PLAN_ENTRY_WRITE);
    expect(first.map(({ status }) => status)).toEqual([201, 201]);
    expect((await plan()).map((entry) => entry.position)).toEqual([0, 1, 2, 3, 4]);
  });

  it("plans both meals when they are the first the plan ever had", async () => {
    const [ann, ben] = pair();
    // Prisma's D1 adapter logs the refusal the first one gets, before the plan store reads the plan the other made.
    const taken = household ? "HouseholdPlan.householdId" : "MealPlan.ownerId";
    expectConsoleError("Error in performIO: %O", new Database.SqliteError(`UNIQUE constraint failed: ${taken}`, "SQLITE_CONSTRAINT_UNIQUE"));
    const answers = await atOnce([ann, add()], [ben, add()], PLAN_MADE);
    expect(answers.map(({ status, data }) => [status, data?.entry.position])).toEqual([[201, 1], [201, 0]]);
    expect(rows(`SELECT COUNT(*) AS "count" FROM "${household ? "HouseholdPlan" : "MealPlan"}"`)).toEqual([{ count: 1 }]);
  });

  it("puts the week on the list once when two people press the website's button", async () => {
    await planned();
    const press: Send = async (device, binding) => {
      const request = new UndiciRequest("http://localhost/plan", {
        method: "POST",
        headers: { Cookie: device.cookie, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "add-week-to-list", week: DAY, ...list }).toString(),
      });
      const args = { request, params: { id: "h1" }, context: { cloudflare: { env: { DB: binding } } } } as never;
      return household ? householdPlanAction(args) : planAction(args);
    };
    const [ann, ben] = pair();
    const answers = await atOnce([ann, press], [ben, press], LIST_WRITE);
    expect(answers.map(({ data }) => data.added)).toEqual([{ meals: 0, missing: 0, planned: 1, gone: 0 }, { meals: 1, missing: 0, planned: 1, gone: 0 }]);
    expect(listed()).toEqual(["6 cup rice"]);
  });

  it("plans, and shops, once per meal when two agents do it through MCP", async () => {
    const tool = (name: string, input: Json): Send => async (device, binding) => {
      const db = await getDb({ DB: binding as never });
      const context = { db, principal: await authenticateApiToken(db, device.token), env: { DB: binding } } as unknown as SpoonjoyMcpContext;
      return JSON.parse(await callSpoonjoyMcpTool(name, { ...input, ...(household ? { householdId: "h1" } : {}) }, context));
    };
    const [ann, ben] = pair();
    const planMeal = tool("plan_meal", { recipeId: "r1", date: DAY, mealType: "dinner" });
    await atOnce([ann, planMeal], [ben, planMeal], PLAN_ENTRY_WRITE);
    expect(rows(`SELECT "position" FROM "${table}" ORDER BY "position"`)).toEqual([{ position: 0 }, { position: 1 }]);
    const shopFor = tool("add_meal_plan_to_shopping_list", { from: DAY, to: DAY, ...list });
    const answers = await atOnce([ann, shopFor], [ben, shopFor], LIST_WRITE);
    expect(answers).toEqual([{ added: 0, missing: 0 }, { added: 2, missing: 0 }]);
    expect(listed()).toEqual(["12 cup rice"]);
  });
});
