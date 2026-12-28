import { SELF, env } from "cloudflare:test";
import { trackedExecutionContext } from "./helpers/execution-contexts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { action as legacyApiAction } from "../../app/routes/api.$";
import { action as apiV1Action } from "../../app/routes/api.v1.$";
import { handleRecipeDetailAction } from "../../app/lib/recipe-detail.server";
import { handleShoppingListAction } from "../../app/lib/shopping-list.server";
import { getRequestDb } from "../../app/lib/route-platform.server";
import {
  OAUTH_CONNECTION_KEY_BATCH_SIZE,
  oauthRefreshConnectionOwnership,
} from "../../app/lib/oauth-server.server";
import {
  addShoppingListItem,
  mutateCompatibleShoppingListItem,
} from "../../app/lib/shopping-list-mutations.server";
import { createUserSessionCookie } from "../../app/lib/session.server";
import { expectConsoleError } from "../warning-policy";
// This suite deliberately runs through the same full-schema D1 owner. Keeping
// it here preserves the established --no-isolate CookSession → repository-schema lifecycle.
import "./helpers/oauth-concurrency-d1-suite";
import "./helpers/hot-read-paths-d1-suite";
import "./helpers/recipe-atomic-writes-d1-suite";
import "./helpers/shopping-cookbook-atomic-writes-d1-suite";
import "./helpers/webauthn-sign-in-atomic-d1-suite";
import "./helpers/transient-write-retry-d1-suite";
import "./helpers/token-write-retry-d1-suite";
import "./helpers/api-shopping-add-retry-d1-suite";
import "./helpers/pending-apple-link-d1-suite";
import "./helpers/move-in-spoonjoy-source-d1-suite";
import "./helpers/account-deletion-counts-d1-suite";
import "./helpers/meal-plan-atomic-writes-d1-suite";
import "./helpers/send-again-d1-suite";
import { applyRepositoryMigrations } from "./helpers/repository-migrations";

interface TestD1Statement {
  bind(...values: unknown[]): TestD1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface TestD1Database {
  batch(statements: TestD1Statement[]): Promise<unknown>;
  exec(sql: string): Promise<unknown>;
  prepare(sql: string): TestD1Statement;
}

const TEST_ORIGIN = "https://spoonjoy.test";
const USER_ID = "cutover-d1-user";
const COOKBOOK_ID = "cutover-d1-cookbook";
const REST_RECIPE_ID = "cutover-d1-rest-recipe";
const LEGACY_RECIPE_ID = "cutover-d1-legacy-recipe";
const MCP_RECIPE_ID = "cutover-d1-mcp-recipe";
const LEGACY_MEMBERSHIP_ID = "cutover-d1-legacy-membership";
const TOKEN = "sj_cutover_d1_adapter_test";
const FIXTURE_TIMESTAMP = "2026-07-20T00:00:00.000Z";
const CUTOVER_INSERT_TRIGGER = "SavedRecipe_cutover_block_membership_insert";
const CUTOVER_DELETE_TRIGGER = "SavedRecipe_cutover_block_membership_delete";
const CUTOVER_TOKEN = "saved_recipe_cutover_pending";
const PRODUCT_ACTIVATION_PENDING_MESSAGE =
  "Spoonjoy product activation is still completing. Retry shortly.";
const PROBE_TABLE = "SavedRecipeCutoverRecognizerProbe";
const PROBE_TRIGGER = "SavedRecipeCutoverRecognizerProbe_abort";
const SHOPPING_LIST_ID = "cutover-d1-shopping-list";
const SHOPPING_UNIT_ID = "cutover-d1-shopping-unit";
const SHOPPING_FIRST_REF_ID = "cutover-d1-shopping-first-ref";
const SHOPPING_SECOND_REF_ID = "cutover-d1-shopping-second-ref";
const SHOPPING_ABORT_TRIGGER = "ShoppingListItem_atomic_batch_abort";
const COOKBOOK_ABORT_TRIGGER = "Cookbook_compatibility_batch_abort";
const OAUTH_D1_CLIENT_ID = "oauth-disconnect-d1-client";

const webActivationPendingBody = {
  error: {
    code: "product_activation_pending",
    message: PRODUCT_ACTIVATION_PENDING_MESSAGE,
    retryable: true,
  },
};

function database() {
  return (env as unknown as { DB: TestD1Database }).DB;
}

async function hashToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function executeStatement(sql: string) {
  await database().prepare(sql).run();
}

async function seedAdapterFixture() {
  const db = database();
  await db.prepare(`
    INSERT INTO "User" ("id", "email", "username", "createdAt", "updatedAt")
    VALUES (?, ?, ?, ?, ?)
  `).bind(
    USER_ID,
    "cutover-d1@example.com",
    "cutover_d1_user",
    FIXTURE_TIMESTAMP,
    FIXTURE_TIMESTAMP,
  ).run();
  await db.prepare(`
    INSERT INTO "ApiCredential" (
      "id", "userId", "name", "tokenHash", "tokenPrefix", "scopes", "createdAt", "updatedAt"
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    "cutover-d1-credential",
    USER_ID,
    "Cutover D1 adapter credential",
    await hashToken(TOKEN),
    TOKEN.slice(0, 12),
    "kitchen:read kitchen:write shopping_list:write",
    FIXTURE_TIMESTAMP,
    FIXTURE_TIMESTAMP,
  ).run();
  await db.prepare(`
    INSERT INTO "Cookbook" ("id", "title", "authorId", "createdAt", "updatedAt")
    VALUES (?, ?, ?, ?, ?)
  `).bind(
    COOKBOOK_ID,
    "Cutover D1 Cookbook",
    USER_ID,
    FIXTURE_TIMESTAMP,
    FIXTURE_TIMESTAMP,
  ).run();

  for (const [id, title] of [
    [REST_RECIPE_ID, "Cutover D1 REST Recipe"],
    [LEGACY_RECIPE_ID, "Cutover D1 Legacy Recipe"],
    [MCP_RECIPE_ID, "Cutover D1 MCP Recipe"],
  ]) {
    await db.prepare(`
      INSERT INTO "Recipe" ("id", "title", "chefId", "createdAt", "updatedAt")
      VALUES (?, ?, ?, ?, ?)
    `).bind(id, title, USER_ID, FIXTURE_TIMESTAMP, FIXTURE_TIMESTAMP).run();
  }

  await db.prepare(`
    INSERT INTO "RecipeInCookbook" (
      "id", "cookbookId", "recipeId", "addedById", "createdAt", "updatedAt"
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    LEGACY_MEMBERSHIP_ID,
    COOKBOOK_ID,
    LEGACY_RECIPE_ID,
    USER_ID,
    FIXTURE_TIMESTAMP,
    FIXTURE_TIMESTAMP,
  ).run();

  await db.prepare(`
    INSERT INTO "ShoppingList" ("id", "authorId", "createdAt", "updatedAt")
    VALUES (?, ?, ?, ?)
  `).bind(SHOPPING_LIST_ID, USER_ID, FIXTURE_TIMESTAMP, FIXTURE_TIMESTAMP).run();
  await db.prepare(`INSERT INTO "Unit" ("id", "name", "updatedAt") VALUES (?, ?, ?)`)
    .bind(SHOPPING_UNIT_ID, "cutover d1 each", FIXTURE_TIMESTAMP).run();
  await db.prepare(`INSERT INTO "IngredientRef" ("id", "name", "updatedAt") VALUES (?, ?, ?)`)
    .bind(SHOPPING_FIRST_REF_ID, "cutover d1 apples", FIXTURE_TIMESTAMP).run();
  await db.prepare(`INSERT INTO "IngredientRef" ("id", "name", "updatedAt") VALUES (?, ?, ?)`)
    .bind(SHOPPING_SECOND_REF_ID, "cutover d1 flour", FIXTURE_TIMESTAMP).run();
  await db.prepare(`
    INSERT INTO "RecipeStep" (
      "id", "recipeId", "stepNum", "stepTitle", "description", "updatedAt"
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    "cutover-d1-shopping-step",
    REST_RECIPE_ID,
    1,
    "Gather",
    "Gather the atomic D1 ingredients.",
    FIXTURE_TIMESTAMP,
  ).run();
  await db.prepare(`
    INSERT INTO "Ingredient" (
      "id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId", "updatedAt"
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(
    "cutover-d1-shopping-ingredient-a",
    REST_RECIPE_ID,
    1,
    2,
    SHOPPING_UNIT_ID,
    SHOPPING_FIRST_REF_ID,
    FIXTURE_TIMESTAMP,
  ).run();
  await db.prepare(`
    INSERT INTO "Ingredient" (
      "id", "recipeId", "stepNum", "quantity", "unitId", "ingredientRefId", "updatedAt"
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(
    "cutover-d1-shopping-ingredient-z",
    REST_RECIPE_ID,
    1,
    3,
    SHOPPING_UNIT_ID,
    SHOPPING_SECOND_REF_ID,
    FIXTURE_TIMESTAMP,
  ).run();
}

async function dropCutoverFence() {
  await executeStatement(`DROP TRIGGER IF EXISTS "${CUTOVER_INSERT_TRIGGER}"`);
  await executeStatement(`DROP TRIGGER IF EXISTS "${CUTOVER_DELETE_TRIGGER}"`);
}

async function dropShoppingAbortTrigger() {
  await executeStatement(`DROP TRIGGER IF EXISTS "${SHOPPING_ABORT_TRIGGER}"`);
}

async function dropCookbookAbortTrigger() {
  await executeStatement(`DROP TRIGGER IF EXISTS "${COOKBOOK_ABORT_TRIGGER}"`);
}

async function installCookbookAbortTrigger() {
  await dropCookbookAbortTrigger();
  await executeStatement(`
    CREATE TRIGGER "${COOKBOOK_ABORT_TRIGGER}"
    BEFORE UPDATE OF "updatedAt" ON "Cookbook"
    WHEN OLD."id" = '${COOKBOOK_ID}'
    BEGIN
      SELECT RAISE(ABORT, '${CUTOVER_TOKEN}');
    END
  `);
}

async function installCutoverFence(message = CUTOVER_TOKEN) {
  await dropCutoverFence();
  await executeStatement(`
    CREATE TRIGGER "${CUTOVER_INSERT_TRIGGER}"
    BEFORE INSERT ON "RecipeInCookbook"
    BEGIN
      SELECT RAISE(ABORT, '${message}');
    END
  `);
  await executeStatement(`
    CREATE TRIGGER "${CUTOVER_DELETE_TRIGGER}"
    BEFORE DELETE ON "RecipeInCookbook"
    BEGIN
      SELECT RAISE(ABORT, '${message}');
    END
  `);
}

async function membershipCount(recipeId: string) {
  const row = await database().prepare(`
    SELECT COUNT(*) AS "count"
    FROM "RecipeInCookbook"
    WHERE "cookbookId" = ? AND "recipeId" = ?
  `).bind(COOKBOOK_ID, recipeId).first<{ count: number }>();
  return row?.count ?? -1;
}

async function cookbookUpdatedAt() {
  const row = await database().prepare(`
    SELECT "updatedAt" FROM "Cookbook" WHERE "id" = ?
  `).bind(COOKBOOK_ID).first<{ updatedAt: string }>();
  return row?.updatedAt ?? null;
}

async function idempotencyReservationCount(clientMutationId: string) {
  const row = await database().prepare(`
    SELECT COUNT(*) AS "count"
    FROM "ApiIdempotencyKey"
    WHERE "userId" = ? AND "key" = ?
  `).bind(USER_ID, clientMutationId).first<{ count: number }>();
  return row?.count ?? -1;
}

async function tombstoneCount() {
  const row = await database().prepare(`
    SELECT COUNT(*) AS "count"
    FROM "NativeSyncTombstone"
    WHERE "accountId" = ? AND "resourceType" = 'cookbook' AND "resourceId" = ?
  `).bind(USER_ID, COOKBOOK_ID).first<{ count: number }>();
  return row?.count ?? -1;
}

async function cookbookTitleCount(title: string) {
  const row = await database().prepare(`
    SELECT COUNT(*) AS "count"
    FROM "Cookbook"
    WHERE "authorId" = ? AND "title" = ?
  `).bind(USER_ID, title).first<{ count: number }>();
  return row?.count ?? -1;
}

function bearerHeaders(extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${TOKEN}`,
    ...extra,
  };
}

function routeContext(databaseOverride?: TestD1Database) {
  const routeEnv = databaseOverride
    ? new Proxy(env as object, {
        get(target, property, receiver) {
          return property === "DB"
            ? databaseOverride
            : Reflect.get(target, property, receiver);
        },
      })
    : env;
  return { cloudflare: { env: routeEnv, ctx: trackedExecutionContext() } };
}

async function expectRetryHeaders(response: Response) {
  expect(response.headers.get("Retry-After")).toBe("1");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}

async function installProbeTrigger(message: string) {
  await executeStatement(`DROP TRIGGER IF EXISTS "${PROBE_TRIGGER}"`);
  await executeStatement(`DROP TABLE IF EXISTS "${PROBE_TABLE}"`);
  await executeStatement(`CREATE TABLE "${PROBE_TABLE}" ("id" INTEGER PRIMARY KEY)`);
  await executeStatement(`
    CREATE TRIGGER "${PROBE_TRIGGER}"
    BEFORE INSERT ON "${PROBE_TABLE}"
    BEGIN
      SELECT RAISE(ABORT, '${message}');
    END
  `);
}

async function executeFencedProbeInsert(): Promise<unknown> {
  try {
    await database().prepare(`INSERT INTO "${PROBE_TABLE}" ("id") VALUES (1)`).run();
    throw new Error("expected the D1 trigger to abort");
  } catch (error) {
    return error;
  }
}

describe("saved recipe cutover through the deployed Worker and Wrangler D1", () => {
  beforeAll(async () => {
    await applyRepositoryMigrations(database());
    await seedAdapterFixture();
  });

  afterEach(async () => {
    await dropCutoverFence();
    await dropShoppingAbortTrigger();
    await dropCookbookAbortTrigger();
    await executeStatement(`DELETE FROM "ShoppingListItem" WHERE "shoppingListId" = '${SHOPPING_LIST_ID}'`);
    await database().prepare(`DELETE FROM "OAuthRefreshToken" WHERE "clientId" = ?`)
      .bind(OAUTH_D1_CLIENT_ID).run();
    await executeStatement(`DROP TRIGGER IF EXISTS "${PROBE_TRIGGER}"`);
    await executeStatement(`DROP TABLE IF EXISTS "${PROBE_TABLE}"`);
  });

  afterAll(async () => {
    await dropCutoverFence();
  });

  it("rolls back a native D1 tombstone when the REST cookbook delete fails second", async () => {
    await installCutoverFence();
    const beforeUpdatedAt = await cookbookUpdatedAt();
    const requestId = "req_cutover_d1_delete_second";
    const clientMutationId = "cm_cutover_d1_delete_second";
    const response = await apiV1Action({
      request: new Request(`${TEST_ORIGIN}/api/v1/cookbooks/${COOKBOOK_ID}`, {
        method: "DELETE",
        headers: bearerHeaders({
          "Content-Type": "application/json",
          "X-Request-Id": requestId,
        }),
        body: JSON.stringify({ clientMutationId }),
      }),
      params: { "*": `cookbooks/${COOKBOOK_ID}` },
      context: routeContext(),
    } as any);

    expect(response.status).toBe(503);
    await expectRetryHeaders(response);
    expect(await membershipCount(LEGACY_RECIPE_ID)).toBe(1);
    expect(await cookbookUpdatedAt()).toBe(beforeUpdatedAt);
    expect(await tombstoneCount()).toBe(0);
    expect(await idempotencyReservationCount(clientMutationId)).toBe(0);
  });

  it("keeps a maximum OAuth ownership batch below D1's 100-bound-parameter limit", async () => {
    const connectionKeys = Array.from(
      { length: OAUTH_CONNECTION_KEY_BATCH_SIZE },
      (_, index) => `ocn_d1_${String(index).padStart(2, "0")}`,
    );
    await database().batch(connectionKeys.map((connectionKey, index) => database().prepare(`
      INSERT INTO "OAuthRefreshToken" (
        "id", "tokenHash", "userId", "clientId", "issuer", "scope", "connectionKey"
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      `refresh-d1-${index}`,
      `refresh-d1-hash-${index}`,
      USER_ID,
      OAUTH_D1_CLIENT_ID,
      TEST_ORIGIN,
      "shopping_list:read",
      connectionKey,
    )));

    const bindCounts: number[] = [];
    const realDatabase = database();
    const measuredDatabase = new Proxy(realDatabase, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(statementTarget, statementProperty) {
                if (statementProperty === "bind") {
                  return (...values: unknown[]) => {
                    bindCounts.push(values.length);
                    if (values.length > 100) throw new Error(`D1 bind limit exceeded: ${values.length}`);
                    return statementTarget.bind(...values);
                  };
                }
                const value = Reflect.get(statementTarget, statementProperty);
                return typeof value === "function" ? value.bind(statementTarget) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as TestD1Database;
    const prisma = await getRequestDb(routeContext(measuredDatabase) as any);

    const result = await prisma.oAuthRefreshToken.findMany({
      where: {
        userId: USER_ID,
        clientId: OAUTH_D1_CLIENT_ID,
        issuer: TEST_ORIGIN,
        resource: null,
        revokedAt: null,
        ...oauthRefreshConnectionOwnership(connectionKeys),
      },
      select: { id: true },
    });

    expect(result).toHaveLength(OAUTH_CONNECTION_KEY_BATCH_SIZE);
    expect(Math.max(...bindCounts)).toBeLessThanOrEqual(100);
    expect(Math.max(...bindCounts)).toBeGreaterThan(OAUTH_CONNECTION_KEY_BATCH_SIZE * 2);
  });

  it("rolls back a newly created cookbook when its native D1 membership fails second", async () => {
    await installCutoverFence();
    const title = "Cutover D1 Rolled Back Cookbook";
    const cookie = await createUserSessionCookie(
      USER_ID,
      env as unknown as { SESSION_SECRET?: string },
      new Request(`${TEST_ORIGIN}/recipes/${REST_RECIPE_ID}`),
    );
    const formData = new FormData();
    formData.set("intent", "createCookbookAndSave");
    formData.set("title", title);

    const result = await handleRecipeDetailAction({
      request: new Request(`${TEST_ORIGIN}/recipes/${REST_RECIPE_ID}`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: formData,
      }),
      params: { id: REST_RECIPE_ID },
      context: routeContext(),
    } as any);
    const response = result as { data: unknown; init?: { status?: number } | null };

    expect(response.init?.status).toBe(503);
    expect(response.data).toEqual(webActivationPendingBody);
    expect(await cookbookTitleCount(title)).toBe(0);
    expect(await membershipCount(REST_RECIPE_ID)).toBe(0);
  });

  it("answers a native D1 duplicate cookbook title with a 400 the Save dialog can show", async () => {
    const title = "Cutover D1 Cookbook";
    const cookie = await createUserSessionCookie(
      USER_ID,
      env as unknown as { SESSION_SECRET?: string },
      new Request(`${TEST_ORIGIN}/recipes/${REST_RECIPE_ID}`),
    );
    const formData = new FormData();
    formData.set("intent", "createCookbookAndSave");
    formData.set("title", title);
    const membershipsBefore = await membershipCount(REST_RECIPE_ID);

    const result = await handleRecipeDetailAction({
      request: new Request(`${TEST_ORIGIN}/recipes/${REST_RECIPE_ID}`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: formData,
      }),
      params: { id: REST_RECIPE_ID },
      context: routeContext(),
    } as any);
    const response = result as { data: unknown; init?: { status?: number } | null };

    expect(response.init?.status).toBe(400);
    expect(response.data).toEqual({
      error: "You already have a cookbook with this title",
      intent: "createCookbookAndSave",
    });
    expect(await cookbookTitleCount(title)).toBe(1);
    expect(await membershipCount(REST_RECIPE_ID)).toBe(membershipsBefore);
  });

  it("rolls back a native D1 REST membership when the cookbook touch fails second", async () => {
    await installCookbookAbortTrigger();
    const requestId = "req_cutover_d1_rest_second";
    const clientMutationId = "cm_cutover_d1_rest_second";
    const beforeUpdatedAt = await cookbookUpdatedAt();

    const response = await apiV1Action({
      request: new Request(
        `${TEST_ORIGIN}/api/v1/cookbooks/${COOKBOOK_ID}/recipes/${REST_RECIPE_ID}`,
        {
          method: "POST",
          headers: bearerHeaders({
            "Content-Type": "application/json",
            "X-Request-Id": requestId,
          }),
          body: JSON.stringify({ clientMutationId }),
        },
      ),
      params: { "*": `cookbooks/${COOKBOOK_ID}/recipes/${REST_RECIPE_ID}` },
      context: routeContext(),
    } as any);

    expect(response.status).toBe(503);
    await expectRetryHeaders(response);
    expect(await membershipCount(REST_RECIPE_ID)).toBe(0);
    expect(await cookbookUpdatedAt()).toBe(beforeUpdatedAt);
    expect(await idempotencyReservationCount(clientMutationId)).toBe(0);
  });

  it("restores a native D1 membership when the first-party web cookbook touch fails second", async () => {
    await installCookbookAbortTrigger();
    const cookie = await createUserSessionCookie(
      USER_ID,
      env as unknown as { SESSION_SECRET?: string },
      new Request(`${TEST_ORIGIN}/recipes/${LEGACY_RECIPE_ID}`),
    );
    const formData = new FormData();
    formData.set("intent", "removeFromCookbook");
    formData.set("cookbookId", COOKBOOK_ID);

    const result = await handleRecipeDetailAction({
      request: new Request(`${TEST_ORIGIN}/recipes/${LEGACY_RECIPE_ID}`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: formData,
      }),
      params: { id: LEGACY_RECIPE_ID },
      context: routeContext(),
    } as any);
    const response = result as { data: unknown; init?: { status?: number } | null };

    expect(response.init?.status).toBe(503);
    expect(response.data).toEqual(webActivationPendingBody);
    expect(await membershipCount(LEGACY_RECIPE_ID)).toBe(1);
  });

  it("maps a real D1 insert fence through REST v1 and releases the rolled-back mutation id", async () => {
    await installCutoverFence();
    const requestId = "req_cutover_d1_rest";
    const clientMutationId = "cm_cutover_d1_rest";
    const beforeUpdatedAt = await cookbookUpdatedAt();

    const response = await apiV1Action({
      request: new Request(
        `${TEST_ORIGIN}/api/v1/cookbooks/${COOKBOOK_ID}/recipes/${REST_RECIPE_ID}`,
        {
        method: "POST",
        headers: bearerHeaders({
          "Content-Type": "application/json",
          "X-Request-Id": requestId,
        }),
        body: JSON.stringify({ clientMutationId }),
        },
      ),
      params: { "*": `cookbooks/${COOKBOOK_ID}/recipes/${REST_RECIPE_ID}` },
      context: routeContext(),
    } as any);

    expect(response.status).toBe(503);
    await expectRetryHeaders(response);
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      requestId,
      error: {
        code: "product_activation_pending",
        message: PRODUCT_ACTIVATION_PENDING_MESSAGE,
        status: 503,
        details: { retryAfterSeconds: 1 },
      },
    });
    expect(await membershipCount(REST_RECIPE_ID)).toBe(0);
    expect(await cookbookUpdatedAt()).toBe(beforeUpdatedAt);
    expect(await idempotencyReservationCount(clientMutationId)).toBe(0);
  });

  it("maps a real D1 delete fence through legacy /api and preserves the membership", async () => {
    await installCutoverFence();

    const response = await legacyApiAction({
      request: new Request(
        `${TEST_ORIGIN}/api/cookbooks/${COOKBOOK_ID}/recipes/${LEGACY_RECIPE_ID}`,
        {
        method: "DELETE",
        headers: bearerHeaders({ "X-Request-Id": "req_cutover_d1_legacy" }),
        },
      ),
      params: { "*": `cookbooks/${COOKBOOK_ID}/recipes/${LEGACY_RECIPE_ID}` },
      context: routeContext(),
    } as any);

    expect(response.status).toBe(503);
    await expectRetryHeaders(response);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: {
        message: PRODUCT_ACTIVATION_PENDING_MESSAGE,
        status: 503,
      },
    });
    expect(await membershipCount(LEGACY_RECIPE_ID)).toBe(1);
  });

  it("maps a real D1 insert fence through MCP HTTP and preserves JSON-RPC transport status", async () => {
    await installCutoverFence();

    const response = await SELF.fetch(new Request(`${TEST_ORIGIN}/mcp`, {
      method: "POST",
      headers: bearerHeaders({
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 91,
        method: "tools/call",
        params: {
          name: "add_recipe_to_cookbook",
          arguments: { cookbookId: COOKBOOK_ID, recipeId: MCP_RECIPE_ID },
        },
      }),
    }));

    expect(response.status).toBe(200);
    await expectRetryHeaders(response);
    await expect(response.json()).resolves.toEqual({
      jsonrpc: "2.0",
      id: 91,
      error: {
        code: -32001,
        message: PRODUCT_ACTIVATION_PENDING_MESSAGE,
        data: {
          code: "product_activation_pending",
          retryable: true,
          retryAfterSeconds: 1,
        },
      },
    });
    expect(await membershipCount(MCP_RECIPE_ID)).toBe(0);
  });

  it("serves authenticated modern MCP discovery through the real Worker and D1 adapter", async () => {
    const response = await SELF.fetch(new Request(`${TEST_ORIGIN}/mcp`, {
      method: "POST",
      headers: bearerHeaders({
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "server/discover",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "worker-modern-discover",
        method: "server/discover",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "spoonjoy-worker-integration-test",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jsonrpc: "2.0",
      id: "worker-modern-discover",
      result: {
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {} },
        _meta: {
          "io.modelcontextprotocol/serverInfo": { name: "spoonjoy", version: "1.0.0" },
        },
        instructions: "Use Spoonjoy tools for authorized kitchen work.",
        ttlMs: 3_600_000,
        cacheScope: "public",
      },
    });
  });

  it("recognizes the exact token through the real D1 error wrapper", async () => {
    await installProbeTrigger(CUTOVER_TOKEN);
    const error = await executeFencedProbeInsert();
    const { isSavedRecipeCutoverPendingError } = await import(
      "../../app/lib/saved-recipe-cutover.server"
    );

    expect(String(error)).toContain(CUTOVER_TOKEN);
    expect(isSavedRecipeCutoverPendingError(error)).toBe(true);
  });

  it("rejects an identifier-suffixed near miss through the real D1 error wrapper", async () => {
    await installProbeTrigger(`${CUTOVER_TOKEN}_suffix`);
    const error = await executeFencedProbeInsert();
    const { isSavedRecipeCutoverPendingError } = await import(
      "../../app/lib/saved-recipe-cutover.server"
    );

    expect(String(error)).toContain(`${CUTOVER_TOKEN}_suffix`);
    expect(isSavedRecipeCutoverPendingError(error)).toBe(false);
  });

  it("rolls back the second native D1 REST shopping write and safely retries the mutation id", async () => {
    await executeStatement(`
      CREATE TRIGGER "${SHOPPING_ABORT_TRIGGER}"
      BEFORE INSERT ON "ShoppingListItem"
      WHEN NEW."ingredientRefId" = '${SHOPPING_SECOND_REF_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'shopping_bulk_atomic_failure');
      END
    `);
    const clientMutationId = "cm_cutover_d1_shopping_atomic";
    const request = (requestId: string) => new Request(
      `${TEST_ORIGIN}/api/v1/shopping-list/add-from-recipe`,
      {
        method: "POST",
        headers: bearerHeaders({
          "Content-Type": "application/json",
          "X-Request-Id": requestId,
        }),
        body: JSON.stringify({
          clientMutationId,
          recipeId: REST_RECIPE_ID,
        }),
      },
    );
    const blockedRequestId = "req_cutover_d1_shopping_blocked";
    const nativeBatchError = new Error("shopping_bulk_atomic_failure");
    const realDatabase = database();
    const wrappedDatabase: TestD1Database = {
      exec: realDatabase.exec.bind(realDatabase),
      prepare: realDatabase.prepare.bind(realDatabase),
      async batch(statements) {
        try {
          return await realDatabase.batch(statements);
        } catch {
          throw nativeBatchError;
        }
      },
    };
    expectConsoleError(
      "[api-v1] internal_error",
      {
        requestId: blockedRequestId,
        method: "POST",
        path: "/api/v1/shopping-list/add-from-recipe",
        error: {
          name: nativeBatchError.name,
          message: nativeBatchError.message,
          stack: nativeBatchError.stack,
        },
      },
    );
    const blocked = await apiV1Action({
      request: request(blockedRequestId),
      params: { "*": "shopping-list/add-from-recipe" },
      context: routeContext(wrappedDatabase),
    } as any);

    expect(blocked.status).toBe(500);
    await expect(blocked.json()).resolves.toEqual({
      ok: false,
      requestId: blockedRequestId,
      error: {
        code: "internal_error",
        message: "Internal error: Spoonjoy's server hit an unexpected fault",
        status: 500,
      },
    });
    const blockedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(blockedRow?.count).toBe(0);
    expect(await idempotencyReservationCount(clientMutationId)).toBe(0);

    await dropShoppingAbortTrigger();
    const retryRequestId = "req_cutover_d1_shopping_retry";
    const retry = await apiV1Action({
      request: request(retryRequestId),
      params: { "*": "shopping-list/add-from-recipe" },
      context: routeContext(),
    } as any);

    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({
      ok: true,
      requestId: retryRequestId,
      data: {
        created: 2,
        updated: 0,
        items: expect.arrayContaining([
          expect.objectContaining({ quantity: 2 }),
          expect.objectContaining({ quantity: 3 }),
        ]),
      },
    });
    const retriedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(retriedRow?.count).toBe(2);
    expect(await idempotencyReservationCount(clientMutationId)).toBe(1);
  });

  it("recovers a real Prisma-D1 expression-index shopping uniqueness race", async () => {
    const db = await getRequestDb(routeContext() as any);
    let observedConflict: unknown;
    await executeStatement(
      'DROP INDEX "ShoppingListItem_shoppingListId_unitId_ingredientRefId_key"',
    );
    await executeStatement(`
      CREATE UNIQUE INDEX "ShoppingListItem_active_identity_key"
      ON "ShoppingListItem" (
        "shoppingListId",
        "ingredientRefId",
        COALESCE('u:' || "unitId", 'n:')
      )
      WHERE "deletedAt" IS NULL
    `);

    try {
      const result = await mutateCompatibleShoppingListItem({
        database: db,
        identity: {
          shoppingListId: SHOPPING_LIST_ID,
          ingredientRefId: SHOPPING_FIRST_REF_ID,
          unitId: SHOPPING_UNIT_ID,
        },
        async create() {
          await db.shoppingListItem.create({
            data: {
              id: "cutover-d1-real-race-winner",
              shoppingListId: SHOPPING_LIST_ID,
              ingredientRefId: SHOPPING_FIRST_REF_ID,
              unitId: SHOPPING_UNIT_ID,
              quantity: 4,
              sortIndex: 0,
            },
          });
          try {
            return await db.shoppingListItem.create({
              data: {
                id: "cutover-d1-real-race-loser",
                shoppingListId: SHOPPING_LIST_ID,
                ingredientRefId: SHOPPING_FIRST_REF_ID,
                unitId: SHOPPING_UNIT_ID,
                quantity: 3,
                sortIndex: 1,
              },
            });
          } catch (error) {
            observedConflict = error;
            throw error;
          }
        },
        update(existing) {
          return db.shoppingListItem.update({
            where: { id: existing.id },
            data: { quantity: (existing.quantity ?? 0) + 3 },
          });
        },
      });

      expect(observedConflict).toMatchObject({
        code: "P2002",
        meta: { target: ["index 'ShoppingListItem_active_identity_key'"] },
      });
      expect(result).toMatchObject({
        created: false,
        item: { id: "cutover-d1-real-race-winner", quantity: 7 },
      });
      expect(await database().prepare(`
        SELECT COUNT(*) AS "count"
        FROM "ShoppingListItem"
        WHERE "shoppingListId" = ?
      `).bind(SHOPPING_LIST_ID).first<{ count: number }>()).toEqual({ count: 1 });
    } finally {
      await executeStatement('DROP INDEX IF EXISTS "ShoppingListItem_active_identity_key"');
      await executeStatement(`
        CREATE UNIQUE INDEX "ShoppingListItem_shoppingListId_unitId_ingredientRefId_key"
        ON "ShoppingListItem" ("shoppingListId", "unitId", "ingredientRefId")
      `);
    }
  });

  it("keeps both amounts when two adds race on one shopping row through real Prisma-D1", async () => {
    const db = await getRequestDb(routeContext() as any);
    const identity = {
      shoppingListId: SHOPPING_LIST_ID,
      ingredientRefId: SHOPPING_FIRST_REF_ID,
      unitId: SHOPPING_UNIT_ID,
    };
    const rowQuantity = async () => (await database().prepare(`
      SELECT "quantity", "deletedAt", "checked" FROM "ShoppingListItem" WHERE "id" = 'cutover-d1-race-row'
    `).first<{ quantity: number | null; deletedAt: string | null; checked: number }>());

    // Both adds must have read the row before either writes, so the two writes always race.
    async function raceTwoAdds(first: number, second: number) {
      let reads = 0;
      let release!: () => void;
      const bothRead = new Promise<void>((resolve) => {
        release = resolve;
      });
      // Both rows below are checked or removed, so each add asks for a sort index at the end of
      // the list after reading the row; that hook holds both reads until both have happened.
      const add = (added: number) => addShoppingListItem(db, {
        identity,
        quantity: added,
        categoryKey: null,
        iconKey: null,
        async nextSortIndex() {
          reads += 1;
          if (reads === 2) release();
          await bothRead;
          return 0;
        },
      });
      await Promise.all([add(first), add(second)]);
      expect(reads).toBe(2);
    }

    // A removed row: the first add brings it back at its amount, the second adds on top.
    await database().prepare(`
      INSERT INTO "ShoppingListItem" (
        "id", "shoppingListId", "ingredientRefId", "unitId", "quantity", "checked", "checkedAt",
        "deletedAt", "sortIndex", "updatedAt"
      ) VALUES ('cutover-d1-race-row', ?, ?, ?, 9, 1, ?, ?, 0, ?)
    `).bind(SHOPPING_LIST_ID, SHOPPING_FIRST_REF_ID, SHOPPING_UNIT_ID, FIXTURE_TIMESTAMP, FIXTURE_TIMESTAMP, FIXTURE_TIMESTAMP).run();

    await raceTwoAdds(3, 2);
    expect(await rowQuantity()).toEqual({ quantity: 5, deletedAt: null, checked: 0 });

    // A live (checked) row: both amounts go on top.
    await database().prepare(`UPDATE "ShoppingListItem" SET "checked" = 1 WHERE "id" = 'cutover-d1-race-row'`).run();
    await raceTwoAdds(4, 1);
    expect(await rowQuantity()).toEqual({ quantity: 10, deletedAt: null, checked: 0 });
  });

  it("uses the same atomic native D1 recipe batch through MCP", async () => {
    await executeStatement(`
      CREATE TRIGGER "${SHOPPING_ABORT_TRIGGER}"
      BEFORE INSERT ON "ShoppingListItem"
      WHEN NEW."ingredientRefId" = '${SHOPPING_SECOND_REF_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'shopping_bulk_atomic_failure');
      END
    `);
    const request = (id: number) => new Request(`${TEST_ORIGIN}/mcp`, {
      method: "POST",
      headers: bearerHeaders({
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "add_recipe_to_shopping_list",
          arguments: { recipeId: REST_RECIPE_ID },
        },
      }),
    });

    // The agent isn't shown the database's words; the log has them.
    const reason = "shopping_bulk_atomic_failure: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)";
    expectConsoleError(
      "An MCP request threw something Spoonjoy didn't expect",
      new Error(`D1_ERROR: ${reason}`, { cause: new Error(reason) }),
    );
    const blocked = await SELF.fetch(request(101));
    expect(blocked.status).toBe(200);
    await expect(blocked.json()).resolves.toMatchObject({
      jsonrpc: "2.0",
      id: 101,
      error: { code: -32603, message: "Spoonjoy hit a problem it didn't expect and may not have finished. Check whether the change happened before trying again." },
    });
    const blockedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(blockedRow?.count).toBe(0);

    await dropShoppingAbortTrigger();
    const retry = await SELF.fetch(request(102));
    expect(retry.status).toBe(200);
    const retryBody = await retry.json() as {
      result?: { content?: Array<{ text?: string }> };
    };
    const toolResult = JSON.parse(retryBody.result?.content?.[0]?.text ?? "null");
    expect(toolResult).toMatchObject({ created: 2, updated: 0 });
    const retriedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(retriedRow?.count).toBe(2);
  });

  it("uses the same atomic native D1 recipe batch through the first-party web action", async () => {
    await executeStatement(`
      CREATE TRIGGER "${SHOPPING_ABORT_TRIGGER}"
      BEFORE INSERT ON "ShoppingListItem"
      WHEN NEW."ingredientRefId" = '${SHOPPING_SECOND_REF_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'shopping_bulk_atomic_failure');
      END
    `);
    const cookie = await createUserSessionCookie(
      USER_ID,
      env as unknown as { SESSION_SECRET?: string },
      new Request(`${TEST_ORIGIN}/shopping-list`),
    );
    const request = () => {
      const formData = new FormData();
      formData.set("intent", "addFromRecipe");
      formData.set("recipeId", REST_RECIPE_ID);
      formData.set("scaleFactor", "1");
      return new Request(`${TEST_ORIGIN}/shopping-list`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: formData,
      });
    };

    await expect(handleShoppingListAction({
      request: request(),
      context: routeContext() as any,
    })).rejects.toThrow("shopping_bulk_atomic_failure");
    const blockedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(blockedRow?.count).toBe(0);

    await dropShoppingAbortTrigger();
    const retry = await handleShoppingListAction({
      request: request(),
      context: routeContext() as any,
    });
    expect(retry).toMatchObject({ data: { success: true } });
    const retriedRow = await database().prepare(`
      SELECT COUNT(*) AS "count"
      FROM "ShoppingListItem"
      WHERE "shoppingListId" = ?
    `).bind(SHOPPING_LIST_ID).first<{ count: number }>();
    expect(retriedRow?.count).toBe(2);
  });
});
