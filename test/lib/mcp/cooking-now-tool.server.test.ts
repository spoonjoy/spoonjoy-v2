// get_cooking_now: an agent sees what the person is cooking, the same list as GET /api/v1/cooking-now and the
// app's Cooking now card, so it can tell them which step they're on and how much they've checked.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { COOKING_NOW_IDLE_MS, recordCookingNow } from "~/lib/cooking-now.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../../helpers/sqlite-d1";
import { createTestRecipe, createTestUser } from "../../utils";

const ATTEMPT = "11111111-1111-4111-8111-111111111111";

async function signedIn(userId: string, scopes: string[]): Promise<SpoonjoyMcpContext> {
  const db = await getLocalDb();
  const { token } = await createApiCredential(db, userId, "Cooking now reader", { scopes });
  return { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
}

describe("get_cooking_now", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let d1: SqliteD1;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function cookWithTwoRecipes() {
    const cook = await db.user.create({ data: createTestUser() });
    const older = await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Older Soup" } });
    const newer = await db.recipe.create({ data: { ...createTestRecipe(cook.id), title: "Newer Bread" } });
    for (const stepNum of [1, 2, 3]) {
      await db.recipeStep.create({ data: { recipeId: newer.id, stepNum, description: `Step ${stepNum}` } });
    }
    const now = Date.now();
    await recordCookingNow(d1.binding, {
      userId: cook.id, recipeId: older.id, attemptId: ATTEMPT, revision: 1, activeStepId: null, activeStepIndex: 1, checkedCount: 0, touchedAt: now - 60_000,
    });
    await recordCookingNow(d1.binding, {
      userId: cook.id, recipeId: newer.id, attemptId: ATTEMPT, revision: 3, activeStepId: "step-2", activeStepIndex: 1, checkedCount: 0, touchedAt: now,
    });
    return { cook, older, newer, now };
  }

  it("lists get_cooking_now as a read-only tool that needs kitchen:read", () => {
    const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === "get_cooking_now");
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.requiredScopes).toEqual(["kitchen:read"]);
  });

  it("answers what the app's Cooking now card shows, newest first, with each recipe's step and checks", async () => {
    const { cook, older, newer, now } = await cookWithTwoRecipes();
    const context = await signedIn(cook.id, ["kitchen:read"]);

    const answer = JSON.parse(await callSpoonjoyMcpTool("get_cooking_now", {}, context)) as { recipes: Record<string, unknown>[] };

    expect(answer.recipes.map((entry) => (entry.recipe as { id: string }).id)).toEqual([newer.id, older.id]);
    expect(answer.recipes[0]).toMatchObject({
      recipe: { id: newer.id, title: "Newer Bread", href: `/recipes/${newer.id}` },
      activeStepId: "step-2",
      activeStepIndex: 1,
      stepCount: 3,
      checkedCount: 0,
      totalCount: 0,
      allCheckedAt: null,
      touchedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + COOKING_NOW_IDLE_MS).toISOString(),
    });
  });

  it("shows a cook nothing of another cook's list", async () => {
    await cookWithTwoRecipes();
    const stranger = await db.user.create({ data: createTestUser() });

    const answer = JSON.parse(await callSpoonjoyMcpTool("get_cooking_now", {}, await signedIn(stranger.id, ["kitchen:read"])));

    expect(answer).toEqual({ recipes: [] });
  });

  it("reads a local cook's list by email, and answers an email with no account with nothing, making no account", async () => {
    const { cook, newer } = await cookWithTwoRecipes();
    const local = { db, env: { SPOONJOY_BASE_URL: "https://qa.spoonjoy.test" } } as unknown as SpoonjoyMcpContext;

    const answer = JSON.parse(await callSpoonjoyMcpTool("get_cooking_now", { ownerEmail: cook.email }, local));
    expect(answer.recipes[0].recipe).toMatchObject({ id: newer.id, canonicalUrl: `https://qa.spoonjoy.test/recipes/${newer.id}` });

    const nobody = "nobody-cooking@example.com";
    expect(JSON.parse(await callSpoonjoyMcpTool("get_cooking_now", { ownerEmail: nobody }, local))).toEqual({ recipes: [] });
    expect(await db.user.findFirst({ where: { email: nobody } })).toBeNull();
  });

  it("needs the kitchen:read scope", async () => {
    const { cook } = await cookWithTwoRecipes();
    await expect(callSpoonjoyMcpTool("get_cooking_now", {}, await signedIn(cook.id, ["shopping_list:read"]))).rejects.toThrow(
      "Missing required scope: kitchen:read",
    );
  });
});
