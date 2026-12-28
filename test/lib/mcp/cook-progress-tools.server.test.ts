// @vitest-environment node
// An agent moves a cook along: the same session the web page and the Apple app keep, through the same protocol.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { handleJsonRpcMessage, INTERNAL_ERROR_MESSAGE } from "~/lib/mcp/json-rpc.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { fakeCookSessions, type FakeCookSessions } from "../../helpers/cook-sessions";
import { sqliteD1, type SqliteD1 } from "../../helpers/sqlite-d1";
import { createTestUser, getOrCreateIngredientRef, getOrCreateUnit } from "../../utils";

type Item = { itemId: string; kind: string; checked: boolean; name?: string; quantity?: number; stepNum?: number };
type Cook = {
  cooking: boolean;
  startedAt: string | null;
  scaleFactor: number;
  currentStepId: string | null;
  steps: { stepId: string; checklist: Item[] }[];
};
type Answer = { recipe: { id: string; title: string; url: string }; cook: Cook };

describe("cook progress by tool", () => {
  let d1: SqliteD1;
  let sessions: FakeCookSessions;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
    sessions = fakeCookSessions();
  });

  afterEach(async () => {
    sessions.close();
    d1.close();
    await cleanupDatabase();
  });

  async function signedIn(scopes = ["kitchen:read", "kitchen:write"]) {
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Cook", { scopes });
    const env = { DB: d1.binding, COOK_SESSIONS: sessions.binding, COOK_SESSION_PROTOCOL: "v1" };
    const context = { db, principal: await authenticateApiToken(db, token), env } as unknown as SpoonjoyMcpContext;
    const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
    return { user, context, call };
  }

  /** Rice cooked in step 1 and folded into step 2 with a lemon. */
  async function riceBy(chefId: string, visibility = "public") {
    const unit = await getOrCreateUnit(db, "whole");
    const recipe = await db.recipe.create({ data: { title: "Lemon rice", chefId, visibility } });
    const steps = [];
    const ingredients = [];
    for (const [stepNum, name] of [[1, "rice"], [2, "lemon"]] as const) {
      steps.push(await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum, description: `Use the ${name}` } }));
      const ref = await getOrCreateIngredientRef(db, name);
      ingredients.push(await db.ingredient.create({ data: { recipeId: recipe.id, stepNum, quantity: 1, unitId: unit.id, ingredientRefId: ref.id } }));
    }
    const use = await db.stepOutputUse.create({ data: { recipeId: recipe.id, outputStepNum: 1, inputStepNum: 2 } });
    return { recipeId: recipe.id, steps: steps.map(({ id }) => id), rice: ingredients[0].id, lemon: ingredients[1].id, use: use.id };
  }

  const checkedItems = ({ cook }: Answer) => cook.steps.flatMap((step) => step.checklist).filter((item) => item.checked).map((item) => item.itemId);

  it("does not expose a cook-session 5xx body as an actionable refusal", async () => {
    const { user, context } = await signedIn();
    const { recipeId } = await riceBy(user.id);
    sessions.binding.get = () => ({
      fetch: async () => Response.json({ error: { message: "storage library secret" } }, { status: 503 }),
    });
    const onError = vi.fn();
    const response = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_cook_progress", arguments: { recipeId } } },
      {
        listTools: () => ({ tools: [] }),
        callTool: async (name, args) => ({ content: [{ type: "text", text: await callSpoonjoyMcpTool(name, args, context) }] }),
      },
      { onError },
    );
    expect(response).toMatchObject({ error: { code: -32603, message: INTERNAL_ERROR_MESSAGE } });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("storage library secret") }));
  });

  it("keeps the explicit missing cook-service refusal actionable", async () => {
    const { user, context } = await signedIn();
    const { recipeId } = await riceBy(user.id);
    const onError = vi.fn();
    const response = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_cook_progress", arguments: { recipeId } } },
      {
        listTools: () => ({ tools: [] }),
        callTool: async (name, args) => ({ content: [{ type: "text", text: await callSpoonjoyMcpTool(name, args, { ...context, env: {} }) }] }),
      },
      { onError },
    );
    expect(response).toMatchObject({ error: { code: -32602, message: "This server doesn't keep cook progress." } });
    expect(onError).not.toHaveBeenCalled();
  });

  it("lists a read that needs kitchen:read, and a write that is safe to repeat", async () => {
    const tools = listSpoonjoyMcpTools();
    const tool = (name: string) => tools.find((candidate) => candidate.name === name)!;
    expect(tool("get_cook_progress")).toMatchObject({ requiredScopes: ["kitchen:read"], annotations: { readOnlyHint: true } });
    expect(tool("update_cook_progress")).toMatchObject({ requiredScopes: ["kitchen:write"], annotations: { readOnlyHint: false, idempotentHint: true } });
    const { call } = await signedIn(["kitchen:read"]);
    await expect(call("update_cook_progress", { recipeId: "any" })).rejects.toThrow("Missing required scope: kitchen:write");
  });

  it("starts the cook at the first change, and shows it with amounts at its scale", async () => {
    const { user, call } = await signedIn();
    const { recipeId, steps, rice, lemon, use } = await riceBy(user.id);
    const before = await call("get_cook_progress", { recipeId });
    expect(before.recipe).toEqual({ id: recipeId, title: "Lemon rice", url: `https://spoonjoy.app/recipes/${recipeId}#cook` });
    expect(before.cook).toMatchObject({ cooking: false, startedAt: null, scaleFactor: 1, currentStepId: null });
    expect(before.cook.steps[1].checklist).toEqual([
      { itemId: use, kind: "earlierStep", stepNum: 1, title: null, checked: false },
      { itemId: lemon, kind: "ingredient", name: "lemon", quantity: 1, unit: "whole", checked: false },
    ]);

    const moved = await call("update_cook_progress", { recipeId, stepId: steps[1], check: [rice, use], scaleFactor: 2 });
    expect(moved.cook).toMatchObject({ cooking: true, startedAt: expect.any(String), scaleFactor: 2, currentStepId: steps[1] });
    expect(moved.cook.steps[0].checklist[0]).toMatchObject({ quantity: 2, checked: true });
    expect(await call("get_cook_progress", { recipeId })).toEqual(moved);

    // What isn't named stays.
    const unchecked = await call("update_cook_progress", { recipeId, uncheck: [use] });
    expect(checkedItems(unchecked)).toEqual([rice]);
    expect(unchecked.cook).toMatchObject({ scaleFactor: 2, currentStepId: steps[1] });
    // It is the session the Cooking now list follows.
    await expect(db.cookingNow.findFirst({ where: { recipeId } })).resolves.toMatchObject({ userId: user.id, activeStepId: steps[1], checkedCount: 1 });
  });

  it("falls back to the step's place when its id is gone from the recipe", async () => {
    const { user, call } = await signedIn();
    const { recipeId, steps } = await riceBy(user.id);
    await call("update_cook_progress", { recipeId, stepId: steps[1] });
    await db.recipeStep.delete({ where: { id: steps[1] } });
    expect((await call("get_cook_progress", { recipeId })).cook.currentStepId).toBe(steps[0]);
  });

  it("keeps a check made on another device meanwhile, and gives up when they keep coming", async () => {
    const { user, call } = await signedIn();
    const { recipeId, rice, lemon } = await riceBy(user.id);
    await call("update_cook_progress", { recipeId, scaleFactor: 1 });
    const elsewhere = (args: Record<string, unknown>) => async (request: Request) => {
      if (request.method !== "PATCH") return;
      const again = sessions.before;
      sessions.before = null;
      await call("update_cook_progress", { recipeId, ...args });
      if (args.scaleFactor) {
        args.scaleFactor = Number(args.scaleFactor) + 1;
        sessions.before = again;
      }
    };
    sessions.before = elsewhere({ check: [lemon] });
    expect(checkedItems(await call("update_cook_progress", { recipeId, check: [rice] })).sort()).toEqual([rice, lemon].sort());

    sessions.before = elsewhere({ scaleFactor: 2 });
    await expect(call("update_cook_progress", { recipeId, uncheck: [rice] })).rejects.toMatchObject({ message: "The cook is changing on another device right now. Try again.", status: 409 });
    sessions.before = null;
    expect(checkedItems(await call("get_cook_progress", { recipeId }))).toContain(rice);
  });

  it("refuses a change that doesn't fit the recipe, without starting a cook", async () => {
    const { user, call } = await signedIn();
    const { recipeId, rice } = await riceBy(user.id);
    const change = (args: Record<string, unknown>) => call("update_cook_progress", { recipeId, ...args });
    await expect(change({})).rejects.toThrow("Give a stepId, a scaleFactor, or items to check or uncheck");
    await expect(change({ stepId: "gone" })).rejects.toThrow("stepId isn't one of this recipe's steps");
    for (const scaleFactor of [0.1, 51, "lots"]) await expect(change({ scaleFactor })).rejects.toThrow("scaleFactor must be a number from 0.25 to 50");
    await expect(change({ check: ["gone"] })).rejects.toThrow("check and uncheck take itemIds from this recipe's checklist");
    await expect(change({ check: rice })).rejects.toThrow("check must be a list of itemIds");
    await expect(change({ uncheck: [1] })).rejects.toThrow("uncheck must be a list of itemIds");
    await expect(change({ check: [rice], uncheck: [rice] })).rejects.toThrow("An item can't be in both check and uncheck");
    expect((await call("get_cook_progress", { recipeId })).cook.cooking).toBe(false);
  });

  it("answers another cook's private recipe as not found, and keeps each person's cook their own", async () => {
    const owner = await signedIn();
    const guest = await signedIn();
    const hidden = await riceBy(owner.user.id, "private");
    await expect(guest.call("get_cook_progress", { recipeId: hidden.recipeId })).rejects.toMatchObject({ message: "Recipe not found", status: 404 });
    await expect(guest.call("update_cook_progress", { recipeId: hidden.recipeId, check: [hidden.rice] })).rejects.toMatchObject({ status: 404 });
    const shared = await riceBy(owner.user.id);
    await owner.call("update_cook_progress", { recipeId: shared.recipeId, check: [shared.rice] });
    expect((await guest.call("get_cook_progress", { recipeId: shared.recipeId })).cook.cooking).toBe(false);
  });

  it("passes on the session's own refusal", async () => {
    const { user, call } = await signedIn();
    const { recipeId } = await riceBy(user.id);
    // An edit removes the step between the tool's check and the session's.
    sessions.before = async (request) => {
      if (request.method === "POST") await db.recipeStep.deleteMany({ where: { recipeId, stepNum: 2 } });
    };
    const { stepId } = (await call("get_cook_progress", { recipeId })).cook.steps[1];
    await expect(call("update_cook_progress", { recipeId, stepId })).rejects.toMatchObject({ message: "Cook session request is invalid.", status: 400 });
  });

  it("says so on a server that keeps no cook progress, and answers a local owner with no account with no cook", async () => {
    const { user, context } = await signedIn();
    const { recipeId } = await riceBy(user.id);
    const read = (env: unknown) => callSpoonjoyMcpTool("get_cook_progress", { recipeId }, { ...context, env } as SpoonjoyMcpContext);
    for (const env of [null, {}, { COOK_SESSIONS: sessions.binding }, { ...context.env, COOK_SESSION_PROTOCOL: undefined }]) {
      await expect(read(env)).rejects.toMatchObject({ message: "This server doesn't keep cook progress.", status: 503 });
    }
    const local = { db, defaultOwnerEmail: "new-cook@example.test", env: context.env } as SpoonjoyMcpContext;
    expect(JSON.parse(await callSpoonjoyMcpTool("get_cook_progress", { recipeId }, local))).toMatchObject({ recipe: { id: recipeId }, cook: null });
  });
});
