// @vitest-environment node
// The layout choices over the API and by tool: an app follows the website's Print and layout, and changes it offline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { DEFAULT_RECIPE_VIEW } from "~/domains/cooking";
import { readRecipeView, saveRecipeView } from "~/domains/cooking/index.server";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { createTestUser } from "../utils";

// As in api-v1-households.test.ts: Prisma reads the test database itself, and D1's own statements run on the fake.
vi.mock("~/lib/route-platform.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/route-platform.server")>();
  const { getLocalDb } = await import("~/lib/db.server");
  return { ...actual, getRequestDb: getLocalDb };
});

const { action, loader } = await import("~/routes/api.v1.$");

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

describe("API v1 recipe layout", () => {
  let d1: SqliteD1;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function signedIn(scopes = ["kitchen:read", "kitchen:write"]) {
    const cook = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, cook.id, "Layout app", { scopes });
    const send = async (method: "GET" | "PATCH", body?: Json, env: unknown = { DB: d1.binding }) => {
      const request = new UndiciRequest("http://localhost/api/v1/me/recipe-layout", {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }) as unknown as Request;
      const args = { request, params: { "*": "me/recipe-layout" }, context: { cloudflare: { env } } } as never;
      const response = await (method === "GET" ? loader : action)(args);
      const answer = (await response.json()) as Json;
      return { status: response.status, data: answer.data as Json, error: answer.error as Json };
    };
    const change = (body: Json, env?: unknown) => send("PATCH", body, env);
    const tool = async (args: Json, env: unknown = { DB: d1.binding }) => {
      const context = { db, principal: await authenticateApiToken(db, token), env } as unknown as SpoonjoyMcpContext;
      return JSON.parse(await callSpoonjoyMcpTool("set_recipe_layout", args, context)) as Json;
    };
    return { cook, send, change, tool };
  }

  it("answers the defaults before a choice is made, then what the website saved", async () => {
    const { cook, send } = await signedIn();
    expect(await send("GET")).toMatchObject({ status: 200, data: { layout: DEFAULT_RECIPE_VIEW } });
    await saveRecipeView(d1.binding as never, cook.id, { largeText: true });
    expect((await send("GET")).data).toEqual({ layout: { ...DEFAULT_RECIPE_VIEW, largeText: true } });
    // Without a D1 binding the same answer comes through Prisma.
    expect((await send("GET", undefined, null)).data).toEqual({ layout: { ...DEFAULT_RECIPE_VIEW, largeText: true } });
  });

  it("changes the choices sent, for the website too, and nobody else's", async () => {
    const { cook, change } = await signedIn();
    const other = await signedIn();
    expect(await change({ notes: false })).toMatchObject({ status: 200, data: { layout: { ...DEFAULT_RECIPE_VIEW, notes: false } } });
    await change({ largeText: true });
    expect(await readRecipeView(d1.binding as never, cook.id)).toEqual({ ...DEFAULT_RECIPE_VIEW, notes: false, largeText: true });
    expect((await other.send("GET")).data.layout).toEqual(DEFAULT_RECIPE_VIEW);
  });

  it("keeps the last choice the cook made when changes made offline arrive late, out of order, or twice", async () => {
    const { send, change } = await signedIn();
    await change({ changedSecondsAgo: 600, largeText: false, stepAmounts: false });
    // The phone was offline: larger text on two hours ago, notes off one hour ago, sent the wrong way round.
    await change({ changedSecondsAgo: 3600, notes: false });
    const late = { changedSecondsAgo: 7200, largeText: true };
    const stands = { ...DEFAULT_RECIPE_VIEW, stepAmounts: false, notes: false };
    expect(await change(late)).toMatchObject({ status: 200, data: { layout: stands } });
    expect(await change(late)).toMatchObject({ status: 200, data: { layout: stands } });
    expect((await send("GET")).data.layout).toEqual(stands);
  });

  it("refuses what it can't use, and a token that may only read", async () => {
    const { change } = await signedIn();
    expect(await change({ notes: "no" })).toMatchObject({ status: 400, error: { message: "notes must be true or false" } });
    expect(await change({})).toMatchObject({ status: 400, error: { message: "Send at least one of miseEnPlace, stepAmounts, notes, largeText" } });
    expect(await change({ fontSize: 20 })).toMatchObject({ status: 400 });
    for (const changedSecondsAgo of ["60", null]) {
      expect(await change({ changedSecondsAgo, notes: false })).toMatchObject({ status: 400, error: { message: "changedSecondsAgo must be a number of seconds" } });
    }
    // A device whose clock was set back works out less than nothing.
    expect(await change({ changedSecondsAgo: -90, notes: false })).toMatchObject({ status: 200, data: { layout: { notes: false } } });
    const reader = await signedIn(["kitchen:read"]);
    expect(await reader.change({ notes: false })).toMatchObject({ status: 403, error: { code: "insufficient_scope" } });
  });

  it("asks for another try when other devices keep changing it at the same moment", async () => {
    const { cook, change, tool } = await signedIn();
    let turn = true;
    const binding = {
      ...d1.binding,
      batch: async (statements: Parameters<SqliteD1["binding"]["batch"]>[0]) => {
        // Another device saves just before each of this one's writes to the layout.
        if (statements.length > 1) await saveRecipeView(d1.binding as never, cook.id, { notes: (turn = !turn) });
        return d1.binding.batch(statements);
      },
    };
    expect(await change({ largeText: true }, { DB: binding })).toMatchObject({ status: 503, error: { code: "temporarily_unavailable" } });
    await expect(tool({ largeText: true }, { DB: binding })).rejects.toMatchObject({ status: 503, message: expect.stringContaining("Try again") });
    expect((await readRecipeView(d1.binding as never, cook.id)).largeText).toBe(false);
  });

  it("lets an agent change some of them, and says how all four now are", async () => {
    const { send, tool } = await signedIn();
    const answer = await tool({ largeText: true, notes: null });
    expect(answer).toEqual({ layout: { ...DEFAULT_RECIPE_VIEW, largeText: true } });
    expect((await send("GET")).data).toEqual(answer);
    await expect(tool({})).rejects.toMatchObject({ status: 400, message: expect.stringContaining("at least one of") });
    // Without D1, as in scripts, the tool saves through Prisma.
    expect((await tool({ notes: false }, null)).layout).toEqual({ ...DEFAULT_RECIPE_VIEW, largeText: true, notes: false });
  });
});
