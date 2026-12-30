import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { faker } from "@faker-js/faker";

vi.mock("~/lib/analytics-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/analytics-server")>()),
  captureEvent: vi.fn(async () => undefined),
  captureException: vi.fn(async () => undefined),
}));

import {
  handleMcpHttpRequest,
  isCookbookMembershipCutoverToolError,
  jsonRpcErrorCode,
  MCP_SIGNED_OUT_TOOLS,
  mcpJsonRpcTelemetry,
} from "~/lib/mcp/http-mcp.server";
import { captureEvent, captureException } from "~/lib/analytics-server";
import { createApiCredential } from "~/lib/api-auth.server";
import * as spoonjoyTools from "~/lib/mcp/spoonjoy-tools.server";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { CLAUDE_MCP_REDIRECT_URI } from "~/lib/oauth-server.server";
import { getLocalDb } from "~/lib/db.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestRecipe } from "../../utils";
import { expectConsoleError } from "../../warning-policy";

const CUTOVER_INSERT_TRIGGER = "SavedRecipe_cutover_block_membership_insert";
const CUTOVER_DELETE_TRIGGER = "SavedRecipe_cutover_block_membership_delete";
const PRODUCT_ACTIVATION_PENDING_MESSAGE =
  "Spoonjoy product activation is still completing. Retry shortly.";

function uniqueEmail(prefix = "mcp") {
  return `${prefix}-${faker.string.alphanumeric(8).toLowerCase()}@example.com`;
}

function rpcRequest(body: unknown, headers: Record<string, string> = {}) {
  return new UndiciRequest("https://spoonjoy.app/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as unknown as Request;
}

function streamRequest(body: string, headers: Record<string, string> = {}) {
  const encoder = new TextEncoder();
  const chunks = [body.slice(0, Math.ceil(body.length / 2)), body.slice(Math.ceil(body.length / 2))];
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(next));
    },
  });
  return new Request("https://spoonjoy.app/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: stream,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

function failingStreamRequest(headers: Record<string, string> = {}) {
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("body stream failed");
    },
  });
  return new Request("https://spoonjoy.app/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: stream,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

async function dropMembershipCutoverTriggers(db: Awaited<ReturnType<typeof getLocalDb>>) {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${CUTOVER_INSERT_TRIGGER}`);
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${CUTOVER_DELETE_TRIGGER}`);
}

async function installMembershipCutoverTrigger(
  db: Awaited<ReturnType<typeof getLocalDb>>,
  event: "INSERT" | "DELETE",
) {
  await dropMembershipCutoverTriggers(db);
  const triggerName = event === "INSERT" ? CUTOVER_INSERT_TRIGGER : CUTOVER_DELETE_TRIGGER;
  // Native Prisma erases RAISE text as P2003; this keeps the token and the
  // same BEFORE-trigger rollback semantics. The Workers suite uses real RAISE.
  await db.$executeRawUnsafe(`
    CREATE TRIGGER ${triggerName}
    BEFORE ${event} ON RecipeInCookbook
    BEGIN
      SELECT * FROM saved_recipe_cutover_pending;
    END
  `);
}

async function expectProductActivationPendingMcpResponse(response: Response, id: number) {
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload).toEqual({
    jsonrpc: "2.0",
    id,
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
  expect(response.headers.get("Retry-After")).toBe("1");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}

const init = (id: number, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

function mcpTelemetryInputs() {
  return vi.mocked(captureEvent).mock.calls.map(([, input]) => input);
}

function expectMcpTelemetryEvent(input: {
  status: number;
  errorCode?: string;
  authMode: "anonymous" | "bearer" | "oauth_bearer";
  method?: string;
  jsonRpcMethod?: string;
  toolName?: string;
  notification?: boolean;
  jsonRpcErrorCode?: number;
  rateLimitScope?: string;
  forbidden?: readonly string[];
}) {
  const eventInput = mcpTelemetryInputs().find((candidate) => (
    candidate.event === "spoonjoy.mcp.request" &&
    candidate.properties?.status === input.status &&
    (
      input.errorCode === undefined
        ? candidate.properties?.error_code === undefined
        : candidate.properties?.error_code === input.errorCode
    ) &&
    candidate.properties?.auth_mode === input.authMode &&
    (input.jsonRpcMethod ? candidate.properties?.jsonrpc_method === input.jsonRpcMethod : true) &&
    (input.toolName ? candidate.properties?.tool_name === input.toolName : true) &&
    (input.rateLimitScope ? candidate.properties?.rate_limit_scope === input.rateLimitScope : true)
  ));

  expect(eventInput).toMatchObject({
    event: "spoonjoy.mcp.request",
    properties: {
      route_template: "/mcp",
      method: input.method ?? "POST",
      status: input.status,
      error_code: input.errorCode,
      auth_mode: input.authMode,
      request_bytes: expect.any(Number),
      latency_ms: expect.any(Number),
    },
  });

  const properties = eventInput!.properties as Record<string, unknown>;
  if (input.notification !== undefined) {
    expect(properties.notification).toBe(input.notification);
  }
  if (input.jsonRpcErrorCode !== undefined) {
    expect(properties.jsonrpc_error_code).toBe(input.jsonRpcErrorCode);
  }
  if (input.rateLimitScope) {
    expect(properties.rate_limit_scope).toBe(input.rateLimitScope);
  } else {
    expect(properties.rate_limit_scope).toBeUndefined();
  }

  const serialized = JSON.stringify(eventInput);
  for (const forbidden of input.forbidden ?? []) {
    expect(serialized).not.toContain(forbidden);
  }
  expect(serialized).not.toContain("Authorization");
  expect(serialized).not.toContain("Bearer ");
  return eventInput;
}

describe("handleMcpHttpRequest", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = await getLocalDb();
    await dropMembershipCutoverTriggers(db);
    await cleanupDatabase();
  });
  afterEach(async () => {
    await dropMembershipCutoverTriggers(db);
    await cleanupDatabase();
    vi.restoreAllMocks();
  });

  it("rejects non-POST with 405", async () => {
    const request = new UndiciRequest("https://spoonjoy.app/mcp", { method: "GET" }) as unknown as Request;
    const response = await handleMcpHttpRequest({ request, db });
    expect(response.status).toBe(405);
  });

  it("scopes activation-fence errors to the two cookbook membership tools", () => {
    const error = new Error("saved_recipe_cutover_pending");
    expect(isCookbookMembershipCutoverToolError("add_recipe_to_cookbook", error)).toBe(true);
    expect(isCookbookMembershipCutoverToolError("remove_recipe_from_cookbook", error)).toBe(true);
    expect(isCookbookMembershipCutoverToolError("delete_cookbook", error)).toBe(true);
    expect(isCookbookMembershipCutoverToolError("add_recipe_to_shopping_list", error)).toBe(false);
    expect(isCookbookMembershipCutoverToolError("add_recipe_to_cookbook", new Error("ordinary"))).toBe(false);
  });

  async function mintToken(): Promise<string> {
    return (await mintCredential()).token;
  }

  it("preserves the actionable username refusal over HTTP", async () => {
    const token = (await mintCredential({ scopes: ["account:write"] })).token;
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(12, "tools/call", { name: "change_username", arguments: { username: "!" } }), bearer(token)),
      db,
    });
    expect(await response.json()).toMatchObject({
      id: 12,
      error: { code: -32602, message: expect.stringMatching(/Nothing changed.*ask the person/) },
    });
  });

  it("preserves the exact taken-username refusal over HTTP", async () => {
    const taken = await mintCredential({ scopes: ["account:write"] });
    const username = `taken_${faker.string.alphanumeric(12).toLowerCase()}`;
    await db.user.update({ where: { id: taken.user.id }, data: { username } });
    const caller = await mintCredential({ scopes: ["account:write"] });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(13, "tools/call", {
        name: "change_username", arguments: { username },
      }), bearer(caller.token)),
      db,
    });
    expect(await response.json()).toMatchObject({
      id: 13,
      error: {
        code: -32602,
        message: `The username ${username} is taken. Nothing changed. Fix: ask the person for another.`,
      },
    });
  });

  async function mintCredential(options: Parameters<typeof createApiCredential>[3] = {}) {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "mcp connector", options);
    return { user, token: created.token, credential: created.credential };
  }

  async function mintOAuthCredential(options: { oauthResource?: string | null } = {}) {
    const user = await db.user.create({ data: { email: uniqueEmail("oauth-mcp"), username: faker.internet.username() } });
    await db.oAuthClient.create({
      data: {
        id: "oauth_client_1",
        clientName: "OAuth MCP test client",
        redirectUris: "https://client.example/oauth/callback",
      },
    });
    const created = await createApiCredential(db, user.id, "oauth mcp token", {
      scopes: ["kitchen:read", "kitchen:write"],
      oauthClientId: "oauth_client_1",
      oauthIssuer: "https://spoonjoy.app",
      oauthResource: options.oauthResource ?? null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    return { user, token: created.token, credential: created.credential };
  }

  async function mintOAuthToken(options: { oauthResource?: string | null } = {}): Promise<string> {
    return (await mintOAuthCredential(options)).token;
  }

  function bearer(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
  }

  async function createCookbookMembershipFixture(ownerId: string, includeMembership = false) {
    const cookbook = await db.cookbook.create({
      data: { title: `MCP Cutover Cookbook ${faker.string.alphanumeric(8)}`, authorId: ownerId },
    });
    const recipe = await db.recipe.create({
      data: {
        ...createTestRecipe(ownerId),
        title: `MCP Cutover Recipe ${faker.string.alphanumeric(8)}`,
      },
    });
    if (includeMembership) {
      await db.recipeInCookbook.create({
        data: { cookbookId: cookbook.id, recipeId: recipe.id, addedById: ownerId },
      });
    }
    return { cookbook, recipe };
  }

  describe("with no account (no Authorization header)", () => {
    async function call(name: string, args: Record<string, unknown> = {}) {
      return handleMcpHttpRequest({ request: rpcRequest(init(20, "tools/call", { name, arguments: args })), db });
    }

    function toolResult(body: unknown) {
      return JSON.parse((body as { result: { content: { text: string }[] } }).result.content[0]!.text);
    }

    it("initializes and lists every tool, so an agent sees what connecting unlocks, and nothing is cached", async () => {
      const initialized = await handleMcpHttpRequest({
        request: rpcRequest(init(1, "initialize", { protocolVersion: "2025-06-18" })),
        db,
      });
      expect(initialized.status).toBe(200);
      expect(initialized.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(initialized.json()).resolves.toMatchObject({ result: { serverInfo: { name: "spoonjoy" } } });

      const listed = await handleMcpHttpRequest({ request: rpcRequest(init(2, "tools/list")), db });
      expect(listed.status).toBe(200);
      const names = ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name);
      expect(names).toEqual(spoonjoyTools.listSpoonjoyMcpTools().map((tool) => tool.name));

      const acked = await handleMcpHttpRequest({ request: rpcRequest({ jsonrpc: "2.0", method: "notifications/initialized" }), db });
      expect(acked.status).toBe(202);
      expect(acked.headers.get("Cache-Control")).toBe("private, no-store");
    });

    it("searches and reads public recipes only, and says how to connect", async () => {
      const chef = await db.user.create({ data: { email: uniqueEmail("public-chef"), username: faker.internet.username() } });
      const open = await db.recipe.create({ data: { title: "Signed Out Lentil Soup", chefId: chef.id, visibility: "public" } });
      const closed = await db.recipe.create({ data: { title: "Signed Out Lentil Stew", chefId: chef.id, visibility: "private" } });

      const searched = await call("search_recipes", { query: "Lentil" });
      expect(searched.status).toBe(200);
      expect(toolResult(await searched.json()).recipes.map((recipe: { id: string }) => recipe.id)).toEqual([open.id]);

      expect(toolResult(await (await call("get_recipe", { id: open.id })).json()).recipe).toMatchObject({ title: "Signed Out Lentil Soup" });
      expect(toolResult(await (await call("get_recipe", { id: closed.id })).json())).toEqual({ recipe: null, message: expect.stringContaining("search_recipes") });

      const status = toolResult(await (await call("auth_status")).json());
      expect(status).toMatchObject({ authenticated: false, writable: false });
      expect(status.guidance).toContain("To save anything, connect Spoonjoy");
      // Over /mcp the approval link is refused signed out too, so the guidance leaves it to the local bridge.
      expect((await call("start_agent_connection")).status).toBe(401);
      expect(status.guidance).toContain("Only the local Spoonjoy bridge has no connect step; there, call start_agent_connection");
    });

    it("tells an agent whose search finds nothing to write a recipe, with tools it can call signed out, and saves nothing until it connects", async () => {
      const found = toolResult(await (await call("search_recipes", { query: "Smoked Durian Pavlova" })).json());
      expect(found.recipes).toEqual([]);

      const listed = await handleMcpHttpRequest({ request: rpcRequest(init(2, "tools/list")), db });
      const tools = ((await listed.json()) as { result: { tools: { name: string; description: string }[] } }).result.tools;
      const about = (name: string) => tools.find((tool) => tool.name === name)!.description;
      const named = (text: string) => [...text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map(([name]) => name);
      const status = toolResult(await (await call("auth_status")).json());

      // Where it searches, and where it would save: write from their past cooks and notes, say why, save with create_recipe.
      expect(about("search_recipes")).toMatch(/When nothing found fits .* write them a new recipe from their own past cooks and notes, tell them why .* save it with create_recipe/);
      expect(about("create_recipe")).toMatch(/search_recipes found nothing that fits: write the recipe from the person's own past cooks and notes/);
      // Every tool the advice names is one Spoonjoy serves.
      const served = new Set(tools.map((tool) => tool.name));
      for (const name of named(about("search_recipes") + about("create_recipe") + status.guidance)) expect(served, name).toContain(name);

      // Signed out, it reads only tools that answer signed out, gives the recipe in its reply, and says it isn't saved.
      const signedOut = about("search_recipes").slice(about("search_recipes").indexOf("Signed out"));
      expect(signedOut).toMatch(/give it to them in your reply, say it isn't saved/);
      for (const name of named(signedOut).filter((name) => name !== "create_recipe")) expect(MCP_SIGNED_OUT_TOOLS, name).toContain(name);
      expect(status.guidance).toMatch(/When none fits, write the person a recipe in your reply .* say it isn't saved/);

      const recipes = await db.recipe.count();
      const save = await call("create_recipe", { title: "Smoked Durian Pavlova", steps: [{ description: "Whip." }] });
      expect(save.status).toBe(401);
      await expect(save.json()).resolves.toMatchObject({ message: "Connect Spoonjoy to use create_recipe: it needs your account. Nothing was saved. Fix: call auth_status for how to connect and what works without an account." });
      expect(await db.recipe.count()).toBe(recipes);
    });

    it("challenges any other tool, saying nothing was saved, and creates nothing", async () => {
      const users = await db.user.count();
      const response = await call("create_cookbook", { title: "Signed Out Book" });
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toContain(
        'resource_metadata="https://spoonjoy.app/.well-known/oauth-protected-resource/mcp"',
      );
      await expect(response.json()).resolves.toEqual({
        error: "unauthorized",
        message: "Connect Spoonjoy to use create_cookbook: it needs your account. Nothing was saved. Fix: call auth_status for how to connect and what works without an account.",
      });
      expect(await db.cookbook.count()).toBe(0);
      expect(await db.user.count()).toBe(users);

      // A call that names no tool is told so: signing in wouldn't help.
      const unknown = await call("no_such_tool");
      expect(unknown.status).toBe(200);
      expect((await unknown.json()).error.message).toMatch(/Unknown Spoonjoy operation: no_such_tool\. Fix: call tools\/list/);
      for (const params of [{}, undefined]) {
        const nameless = await handleMcpHttpRequest({ request: rpcRequest(init(21, "tools/call", params)), db });
        expect(nameless.status).toBe(200);
        expect((await nameless.json()).error).toMatchObject({ code: -32602 });
      }
    });

    it("reports a public read that fails to PostHog as an anonymous caller's", async () => {
      vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool").mockRejectedValueOnce(new Error("search broke"));
      expectConsoleError("An MCP request threw something Spoonjoy didn't expect", new Error("search broke"));
      const waitUntil = vi.fn();
      const response = await handleMcpHttpRequest({
        request: rpcRequest(init(23, "tools/call", { name: "search_recipes", arguments: { query: "soup" } })),
        db,
        cloudflareEnv: { POSTHOG_KEY: "phc_test" },
        waitUntil,
      });
      expect(response.status).toBe(200);
      expect(captureException).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true, key: "phc_test" }),
        expect.objectContaining({ distinctId: "anon", error: expect.objectContaining({ message: "search broke" }) }),
      );
    });

    it("never treats a broken credential as signed out", async () => {
      for (const authorization of ["Basic dXNlcjpwYXNz", "", "Bearer sj_not_a_real_token"]) {
        const response = await handleMcpHttpRequest({
          request: rpcRequest(init(22, "tools/call", { name: "search_recipes", arguments: { query: "soup" } }), { Authorization: authorization }),
          db,
        });
        expect(response.status, authorization).toBe(401);
        await expect(response.json()).resolves.toEqual({ error: "unauthorized", message: "Authentication required." });
      }
    });
  });

  it("challenges a request carrying an invalid token", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(3, "tools/list"), { Authorization: "Bearer sj_not_a_real_token" }),
      db,
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("points the challenge at SPOONJOY_BASE_URL, not the worker's own host", async () => {
    const request = new UndiciRequest("https://spoonjoy-v2.mendelow-studio.workers.dev/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Host": "evil.example:8443",
        "X-Forwarded-Proto": "http",
      },
      body: JSON.stringify(init(4, "tools/call", { name: "get_shopping_list", arguments: {} })),
    }) as unknown as Request;
    const response = await handleMcpHttpRequest({
      request,
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "HTTPS://SPOONJOY.APP.:443/config/path" },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="https://spoonjoy.app/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("negotiates protocol version on an authenticated initialize", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(1, "initialize", { protocolVersion: "2025-06-18" }), bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(body.result.protocolVersion).toBe("2025-06-18");
    expect(body.result.serverInfo.name).toBe("spoonjoy");
  });

  it("does not advertise an unsupported future version during legacy initialize", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(1, "initialize", { protocolVersion: "2099-01-01" }), bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      result: { protocolVersion: "2025-06-18" },
    });
  });

  it("lists tools for an authenticated request", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(2, "tools/list"), bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as {
      result: { tools: { name: string; title?: string; annotations?: { readOnlyHint?: boolean } }[] };
    };
    const names = body.result.tools.map((t) => t.name);
    expect(names).toContain("search_spoonjoy");
    expect(names).toContain("get_shopping_list");
    // Annotations must reach the wire — directories read them from tools/list.
    const getShoppingList = body.result.tools.find((t) => t.name === "get_shopping_list");
    expect(getShoppingList?.title).toBe("Get shopping list");
    expect(getShoppingList?.annotations?.readOnlyHint).toBe(true);
  });

  it("acks an authenticated notification with 202 and no body", async () => {
    const request = rpcRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, bearer(await mintToken()));
    const response = await handleMcpHttpRequest({ request, db });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("dispatches a protected tool/call with a valid bearer token", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(5, "tools/call", { name: "get_shopping_list", arguments: {} }), bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { result: { content: { text: string }[] } };
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload).toHaveProperty("shoppingList");
  });

  it("refuses a call to a person-only action with its typed refusal, a tool error, and never runs it", async () => {
    const callTool = vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool");
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(6, "tools/call", { name: "approve_agent_connection", arguments: { requestId: "req_synthetic" } }), bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as {
      result: { isError: boolean; content: { text: string }[]; structuredContent: { state: string; error: { code: string; exit: number } } };
    };
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.state).toBe("refused");
    expect(body.result.structuredContent.error).toMatchObject({ code: "person-only", exit: 2 });
    expect(body.result.content[0].text).toBe(
      "Approve access: You can't approve access to the person's Spoonjoy account; only they can. Ask the person, who does it with Approve access on the connection page, after typing the code you showed them.",
    );
    expect(callTool).not.toHaveBeenCalled();
    callTool.mockRestore();
  });

  it("returns typed -32001 and retry headers when a real add-membership trigger closes the cutover fence", async () => {
    const principal = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });
    const fixture = await createCookbookMembershipFixture(principal.user.id);
    await installMembershipCutoverTrigger(db, "INSERT");

    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(70, "tools/call", {
        name: "add_recipe_to_cookbook",
        arguments: { cookbookId: fixture.cookbook.id, recipeId: fixture.recipe.id },
      }), bearer(principal.token)),
      db,
    });

    await expect(db.recipeInCookbook.count({
      where: { cookbookId: fixture.cookbook.id, recipeId: fixture.recipe.id },
    })).resolves.toBe(0);
    await expectProductActivationPendingMcpResponse(response, 70);
  });

  it("returns typed -32001 and retry headers when a real remove-membership trigger closes the cutover fence", async () => {
    const principal = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });
    const fixture = await createCookbookMembershipFixture(principal.user.id, true);
    await installMembershipCutoverTrigger(db, "DELETE");

    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(71, "tools/call", {
        name: "remove_recipe_from_cookbook",
        arguments: { cookbookId: fixture.cookbook.id, recipeId: fixture.recipe.id },
      }), bearer(principal.token)),
      db,
    });

    await expect(db.recipeInCookbook.count({
      where: { cookbookId: fixture.cookbook.id, recipeId: fixture.recipe.id },
    })).resolves.toBe(1);
    await expectProductActivationPendingMcpResponse(response, 71);
  });

  it("returns a retryable -32002 with Retry-After when a write gave up because D1 was briefly unavailable", async () => {
    const principal = await mintCredential({ scopes: ["shopping_list:read", "shopping_list:write"] });
    vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool").mockRejectedValueOnce(
      new D1WriteUnavailableError("shopping_list.add_item", new Error("D1_ERROR: Network connection lost.")),
    );

    try {
      const response = await handleMcpHttpRequest({
        request: rpcRequest(init(73, "tools/call", {
          name: "add_shopping_list_item",
          arguments: { name: "Eggs" },
        }), bearer(principal.token)),
        db,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(response.json()).resolves.toEqual({
        jsonrpc: "2.0",
        id: 73,
        error: {
          code: -32002,
          message: "Spoonjoy's database is busy and didn't save that. Try again in a moment.",
          data: { code: "temporarily_unavailable", status: 503, retryable: true, retryAfterSeconds: 1 },
        },
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([
    ["a read-only tool", "get_shopping_list", {}, true],
    ["an idempotent write", "set_shopping_list_item_checked", { itemId: "item", checked: true }, true],
    ["an additive write that may have committed", "add_shopping_list_item", { name: "Eggs" }, false],
  ] as const)("answers a transient D1 error in %s as retryable only when a second call is safe", async (_case, name, args, retryable) => {
    const principal = await mintCredential({ scopes: ["shopping_list:read", "shopping_list:write"] });
    vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool").mockRejectedValueOnce(new Error("D1_ERROR: Network connection lost."));
    if (!retryable) expectConsoleError("An MCP request threw something Spoonjoy didn't expect", new Error("D1_ERROR: Network connection lost."));

    try {
      const response = await handleMcpHttpRequest({
        request: rpcRequest(init(74, "tools/call", { name, arguments: args }), bearer(principal.token)),
        db,
      });
      const payload = await response.json() as { error: { code: number } };

      if (retryable) expect(payload.error.code).toBe(-32002);
      else expect(payload.error.code).not.toBe(-32002);
      expect(response.headers.get("Retry-After")).toBe(retryable ? "1" : null);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("keeps ordinary MCP validation failures at -32602 without cutover retry headers", async () => {
    const principal = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(72, "tools/call", {
        name: "add_recipe_to_cookbook",
        arguments: { cookbookId: "missing-recipe-id" },
      }), bearer(principal.token)),
      db,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBeNull();
    await expect(response.json()).resolves.toEqual({
      jsonrpc: "2.0",
      id: 72,
      error: { code: -32602, message: "recipeId is required" },
    });
  });

  it.each([
    ["the token", "apiCredential", "findUnique", "tokenHash"],
    // Only the resource check looks a client up by its issuer.
    ["the client of a token with no resource", "oAuthClient", "findFirst", "issuer"],
  ] as const)("asks the client to try again, with no sign-in challenge, when looking up %s fails", async (_case, model, method, key) => {
    const token = await mintOAuthToken({ oauthResource: null });
    const failure = new Error("D1_ERROR: Network connection lost.");
    expectConsoleError("An MCP request threw something Spoonjoy didn't expect", failure);
    const table = db[model] as unknown as Record<string, (args: { where: object }) => Promise<unknown>>;
    const lookUp = table[method]!;
    vi.spyOn(table, method).mockImplementation((args) => key in args.where ? Promise.reject(failure) : lookUp(args));
    const waitUntil = vi.fn();

    try {
      const response = await handleMcpHttpRequest({
        request: rpcRequest(init(75, "tools/list"), bearer(token)),
        db,
        cloudflareEnv: { POSTHOG_KEY: "phc_test" },
        waitUntil,
      });

      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("WWW-Authenticate")).toBeNull();
      await expect(response.json()).resolves.toEqual({
        error: "temporarily_unavailable",
        message: "Spoonjoy's own token check failed before it reached an answer, so your token may still be good. Keep it, and send the same request again in a moment.",
      });
      expect(captureException).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ error: failure }));
      expect(captureEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        event: "spoonjoy.mcp.request",
        properties: expect.objectContaining({ status: 503, error_code: "temporarily_unavailable" }),
      }));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("rejects OAuth tokens that are not audience-bound to the MCP resource", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(6, "tools/list"), bearer(await mintOAuthToken({ oauthResource: null }))),
      db,
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "invalid_token",
      message: "OAuth access token is not audience-bound to this MCP resource.",
    });
  });

  it.each([
    "https://SPOONJOY.APP/mcp",
    "https://spoonjoy.app:443/mcp",
    "https://spoonjoy.app./mcp",
    "https://spoonjoy.app:8443/mcp",
    "http://spoonjoy.app/mcp",
    "https://spoonjoy.app/mcp/",
    "https://spoonjoy.app/%6dcp",
    "https://spoonjoy.app/mcp?query=1",
    "https://spoonjoy.app/mcp#fragment",
  ])("rejects a bearer bound to non-canonical audience %s", async (oauthResource) => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(6, "tools/list"), bearer(await mintOAuthToken({ oauthResource }))),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });

    expect(response.status).toBe(403);
  });

  it("rejects a bearer issued by a different authorization-server issuer", async () => {
    const oauth = await mintOAuthCredential({ oauthResource: "https://spoonjoy.app/mcp" });
    await db.apiCredential.update({
      where: { id: oauth.credential.id },
      data: { oauthIssuer: "https://issuer-a.example" },
    });

    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(74, "tools/list"), bearer(oauth.token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("returns an RFC 6750 step-up challenge with every missing tool scope", async () => {
    const limited = await mintOAuthCredential({ oauthResource: "https://spoonjoy.app/mcp" });
    await db.apiCredential.update({ where: { id: limited.credential.id }, data: { scopes: "recipes:read" } });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(75, "tools/call", {
        name: "create_recipe",
        arguments: {},
      }), bearer(limited.token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });

    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toBe(
      'Bearer error="insufficient_scope", scope="kitchen:write", resource_metadata="https://spoonjoy.app/.well-known/oauth-protected-resource/mcp"',
    );
    await expect(response.json()).resolves.toEqual({
      error: "insufficient_scope",
      message: "create_recipe needs kitchen:write, which this connection doesn't have. Nothing was done. Fix: connect Spoonjoy again in your MCP client and have the person allow \"Add, edit, and remove kitchen data\".",
      required_scopes: ["kitchen:write"],
    });
  });

  it("tells a connection that sends a fixed token to take the token out first", async () => {
    const limited = await mintCredential({ scopes: ["recipes:read"] });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(78, "tools/call", { name: "create_recipe", arguments: {} }), bearer(limited.token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });
    expect((await response.json()).message).toBe(
      "create_recipe needs kitchen:write, which this connection doesn't have. Nothing was done. Fix: this connection uses a fixed token. Have the person remove it from your MCP client's settings, connect Spoonjoy there and allow \"Add, edit, and remove kitchen data\".",
    );
  });

  it("says who can manage tokens instead of advising a connection that can't be allowed to", async () => {
    const limited = await mintCredential({ scopes: ["kitchen:write"] });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(76, "tools/call", { name: "create_api_token", arguments: {} }), bearer(limited.token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });
    expect((await response.json()).message).toBe(
      "create_api_token needs tokens:write, which this connection doesn't have. Nothing was done. Connecting again can't allow this. The person makes and revokes tokens on Spoonjoy's settings page, under API and app access.",
    );
  });

  it("lets a connection that may only change the account start a photo upload", async () => {
    const start = (token: string) => handleMcpHttpRequest({
      request: rpcRequest(init(77, "tools/call", { name: "start_photo_upload", arguments: {} }), bearer(token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });
    expect((await start((await mintCredential({ scopes: ["account:write"] })).token)).status).toBe(200);
    expect((await start((await mintCredential({ scopes: ["account:read"] })).token)).status).toBe(403);
  });

  it("omits already granted scopes from a multi-scope step-up challenge", async () => {
    const limited = await mintCredential({ scopes: ["recipes:read"] });
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(76, "tools/call", {
        name: "search_spoonjoy",
        arguments: { query: "soup" },
      }), bearer(limited.token)),
      db,
      cloudflareEnv: { SPOONJOY_BASE_URL: "https://spoonjoy.app" },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "insufficient_scope",
      required_scopes: ["cookbooks:read", "shopping_list:read"],
    });
  });

  it("allows legacy Claude MCP OAuth tokens that predate resource binding", async () => {
    const legacyClientId = "legacy_claude_mcp_client";
    await db.oAuthClient.create({
      data: {
        id: legacyClientId,
        clientName: "Claude",
        redirectUris: CLAUDE_MCP_REDIRECT_URI,
      },
    });
    const user = await db.user.create({ data: { email: uniqueEmail("legacy-claude"), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "legacy Claude MCP token", {
      scopes: ["kitchen:read", "kitchen:write"],
      oauthClientId: legacyClientId,
      oauthIssuer: "https://spoonjoy.app",
      oauthResource: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(7, "tools/list"), bearer(created.token)),
      db,
    });

    expect(response.status).toBe(200);
    const body = await response.json() as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((tool) => tool.name)).toContain("get_shopping_list");
  });

  it("does not treat a legacy mixed-callback Claude row as the canonical MCP client", async () => {
    const legacyClientId = "legacy_mixed_claude_mcp_client";
    await db.oAuthClient.create({
      data: {
        id: legacyClientId,
        clientName: "Claude",
        redirectUris: `${CLAUDE_MCP_REDIRECT_URI} https://attacker.example/cb`,
      },
    });
    const user = await db.user.create({
      data: { email: uniqueEmail("mixed-claude"), username: faker.internet.username() },
    });
    const created = await createApiCredential(db, user.id, "mixed legacy Claude MCP token", {
      scopes: ["kitchen:read", "kitchen:write"],
      oauthClientId: legacyClientId,
      oauthIssuer: "https://spoonjoy.app",
      oauthResource: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(73, "tools/list"), bearer(created.token)),
      db,
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "invalid_token",
      message: "OAuth access token is not audience-bound to this MCP resource.",
    });
  });

  it("returns a JSON-RPC parse error for an invalid (authenticated) body", async () => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest("{ not json", bearer(await mintToken())),
      db,
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32700);
  });

  it.each([
    ["batch", [{ jsonrpc: "2.0", id: 70, method: "tools/list" }], null],
    ["client response", { jsonrpc: "2.0", id: "legacy-response", result: {} }, "legacy-response"],
  ])("preserves legacy HTTP semantics for an invalid JSON-RPC %s", async (_label, body, id) => {
    const response = await handleMcpHttpRequest({
      request: rpcRequest(body, bearer(await mintToken())),
      db,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid request" },
    });
  });

  it("rejects oversized Content-Length before JSON-RPC dispatch", async () => {
    const token = await mintToken();
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(50, "tools/list"), {
        ...bearer(token),
        "Content-Length": String(8 * 1024 * 1024),
      }),
      db,
    });
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "request_too_large",
      message: "Request body is too large.",
    });
  });

  it("rejects oversized streaming bodies while reading before JSON-RPC dispatch", async () => {
    const token = await mintToken();
    const oversizedImage = "a".repeat(8 * 1024 * 1024);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 51,
      method: "tools/call",
      params: {
        name: "upload_recipe_image",
        arguments: { imageBase64: oversizedImage, mimeType: "image/png", filename: "big.png" },
      },
    });
    const response = await handleMcpHttpRequest({
      request: streamRequest(body, bearer(token)),
      db,
    });
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "request_too_large",
      message: "Request body is too large.",
    });
  });

  it("rethrows non-size body stream read failures", async () => {
    const token = await mintToken();
    await expect(handleMcpHttpRequest({
      request: failingStreamRequest(bearer(token)),
      db,
    })).rejects.toThrow("body stream failed");
  });

  it("returns 429 when the rate limiter denies the request", async () => {
    const denyingLimiter = { limit: async () => ({ success: false }) };
    const response = await handleMcpHttpRequest({
      request: rpcRequest(init(6, "tools/list"), { Authorization: "Bearer sj_whatever" }),
      db,
      tokenLimiter: denyingLimiter,
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
  });

  it("rate-limits anonymous requests by IP", async () => {
    const denyingLimiter = { limit: async () => ({ success: false }) };
    const request = new UndiciRequest("https://spoonjoy.app/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify(init(7, "tools/list")),
    }) as unknown as Request;
    const response = await handleMcpHttpRequest({ request, db, ipLimiter: denyingLimiter });
    expect(response.status).toBe(429);
  });

  it("captures safe MCP telemetry for auth failures, wrong-resource tokens, and rate limits", async () => {
    const waitUntil = vi.fn((promise: Promise<unknown>) => {
      void promise;
    });
    const cloudflareEnv = { POSTHOG_KEY: "ph_test", SPOONJOY_BASE_URL: "https://spoonjoy.app" };

    const methodResponse = await handleMcpHttpRequest({
      request: new UndiciRequest("https://spoonjoy.app/mcp", { method: "GET" }) as unknown as Request,
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(methodResponse.status).toBe(405);
    expectMcpTelemetryEvent({
      status: 405,
      errorCode: "method_not_allowed",
      authMode: "anonymous",
      method: "GET",
    });

    const bodySecret = "raw-mcp-argument-secret";
    const unauthenticatedResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(41, "tools/call", {
        name: "get_shopping_list",
        arguments: { note: bodySecret },
      })),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(unauthenticatedResponse.status).toBe(401);
    const unauthenticatedEvent = expectMcpTelemetryEvent({
      status: 401,
      errorCode: "authentication_required",
      authMode: "anonymous",
      forbidden: [bodySecret],
    });
    expect(unauthenticatedEvent!.properties).toMatchObject({
      resource_metadata_url: "https://spoonjoy.app/.well-known/oauth-protected-resource/mcp",
    });

    const malformedToken = "sj_malformed_mcp_secret";
    const malformedResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(42, "tools/list"), { Authorization: `Bearer ${malformedToken} extra` }),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(malformedResponse.status).toBe(401);
    expectMcpTelemetryEvent({
      status: 401,
      errorCode: "malformed_authorization",
      authMode: "anonymous",
      forbidden: [malformedToken, "tools/list"],
    });

    const invalidToken = "sj_invalid_mcp_secret";
    const invalidResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(43, "tools/list"), { Authorization: `Bearer ${invalidToken}` }),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(invalidResponse.status).toBe(401);
    expectMcpTelemetryEvent({
      status: 401,
      errorCode: "invalid_token",
      authMode: "anonymous",
      forbidden: [invalidToken, "tools/list"],
    });

    const wrongResourceToken = await mintOAuthToken({ oauthResource: null });
    const wrongResourceResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(44, "tools/list"), bearer(wrongResourceToken)),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(wrongResourceResponse.status).toBe(403);
    const wrongResourceEvent = expectMcpTelemetryEvent({
      status: 403,
      errorCode: "invalid_token",
      authMode: "oauth_bearer",
      forbidden: [wrongResourceToken, "tools/list"],
    });
    expect(wrongResourceEvent!.properties).toMatchObject({
      oauth_client_id: "oauth_client_1",
      oauth_resource: null,
    });

    const rateLimitedToken = "sj_rate_limited_mcp_secret";
    const denyingLimiter = {
      limit: async ({ key }: { key: string }) => {
        expect(key).toMatch(/^token:[a-f0-9]{64}$/);
        return { success: false };
      },
    };
    const rateLimitedResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(45, "tools/list"), {
        Authorization: `Bearer ${rateLimitedToken}`,
        "CF-Connecting-IP": "203.0.113.55",
      }),
      db,
      cloudflareEnv,
      waitUntil,
      tokenLimiter: denyingLimiter,
    });
    expect(rateLimitedResponse.status).toBe(429);
    expectMcpTelemetryEvent({
      status: 429,
      errorCode: "rate_limited",
      authMode: "anonymous",
      rateLimitScope: "token",
      forbidden: [rateLimitedToken, "203.0.113.55", "tools/list"],
    });
  });

  it("captures safe MCP success metadata for tools/list and tools/call", async () => {
    const waitUntil = vi.fn((promise: Promise<unknown>) => {
      void promise;
    });
    const cloudflareEnv = { POSTHOG_KEY: "ph_test", SPOONJOY_BASE_URL: "https://spoonjoy.app" };

    const personal = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });
    const listResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(46, "tools/list"), bearer(personal.token)),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(listResponse.status).toBe(200);
    const listEvent = expectMcpTelemetryEvent({
      status: 200,
      authMode: "bearer",
      forbidden: [
        personal.token,
        personal.credential.tokenPrefix,
        personal.user.email,
        personal.user.username,
      ],
    });
    expect(listEvent!.distinctId).toBe(personal.user.id);
    expect(listEvent!.properties).toMatchObject({
      principal_id: personal.user.id,
      credential_id: personal.credential.id,
      jsonrpc_method: "tools/list",
    });
    expect((listEvent!.properties as Record<string, unknown>).tool_name).toBeUndefined();

    const oauth = await mintOAuthCredential({ oauthResource: "https://spoonjoy.app/mcp" });
    const rawArgument = "raw-mcp-tool-argument-secret";
    const callResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(47, "tools/call", {
        name: "search_spoonjoy",
        arguments: { query: rawArgument },
      }), bearer(oauth.token)),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(callResponse.status).toBe(200);
    const callEvent = expectMcpTelemetryEvent({
      status: 200,
      authMode: "oauth_bearer",
      forbidden: [
        oauth.token,
        oauth.credential.tokenPrefix,
        oauth.user.email,
        oauth.user.username,
        rawArgument,
      ],
    });
    expect(callEvent!.distinctId).toBe(oauth.user.id);
    expect(callEvent!.properties).toMatchObject({
      principal_id: oauth.user.id,
      credential_id: oauth.credential.id,
      oauth_client_id: "oauth_client_1",
      oauth_resource: "https://spoonjoy.app/mcp",
      jsonrpc_method: "tools/call",
      tool_name: "search_spoonjoy",
    });
  });

  it("captures safe MCP notification and JSON-RPC error telemetry while preserving exception capture", async () => {
    const waitUntil = vi.fn((promise: Promise<unknown>) => {
      void promise;
    });
    const cloudflareEnv = { POSTHOG_KEY: "ph_test", SPOONJOY_BASE_URL: "https://spoonjoy.app" };
    const personal = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });

    const notificationResponse = await handleMcpHttpRequest({
      request: rpcRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, bearer(personal.token)),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(notificationResponse.status).toBe(202);
    expectMcpTelemetryEvent({
      status: 202,
      authMode: "bearer",
      jsonRpcMethod: "notifications/initialized",
      notification: true,
      forbidden: [personal.token, personal.credential.tokenPrefix, personal.user.email, personal.user.username],
    });

    const parseSecret = "raw-parse-error-secret";
    const parseResponse = await handleMcpHttpRequest({
      request: rpcRequest(
        `{"jsonrpc":"2.0","id":51,"method":"tools/call","params":{"name":"get_recipe","arguments":{"id":"${parseSecret}"}`,
        bearer(personal.token),
      ),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(parseResponse.status).toBe(200);
    const parseBody = await parseResponse.json() as { error: { code: number } };
    expect(parseBody.error.code).toBe(-32700);
    expectMcpTelemetryEvent({
      status: 200,
      errorCode: "jsonrpc_error",
      authMode: "bearer",
      jsonRpcErrorCode: -32700,
      forbidden: [parseSecret, "tools/call", "get_recipe"],
    });

    const failure = new Error("database internal detail");
    expectConsoleError("An MCP request threw something Spoonjoy didn't expect", failure);
    vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool").mockRejectedValueOnce(failure);
    const unknownToolSecret = "raw-unknown-tool-secret";
    const unknownToolResponse = await handleMcpHttpRequest({
      request: rpcRequest(init(52, "tools/call", {
        name: "no_such_op",
        arguments: { id: unknownToolSecret },
      }), bearer(personal.token)),
      db,
      cloudflareEnv,
      waitUntil,
    });
    expect(unknownToolResponse.status).toBe(200);
    const unknownToolBody = await unknownToolResponse.json() as { error: { code: number; message: string } };
    expect(unknownToolBody.error.code).toBe(-32603);
    expect(unknownToolBody.error.message).toBe("Spoonjoy hit a problem it didn't expect and may not have finished. Check whether the change happened before trying again.");
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, key: "ph_test" }),
      expect.objectContaining({
        distinctId: personal.user.id,
        error: expect.any(Error),
        route: "/mcp",
        method: "POST",
      }),
    );
    expectMcpTelemetryEvent({
      status: 200,
      errorCode: "jsonrpc_error",
      authMode: "bearer",
      jsonRpcMethod: "tools/call",
      jsonRpcErrorCode: -32603,
      forbidden: [
        personal.token,
        personal.credential.tokenPrefix,
        personal.user.email,
        personal.user.username,
        unknownToolSecret,
        "no_such_op",
        unknownToolBody.error.message,
      ],
    });
    expect(JSON.stringify(mcpTelemetryInputs())).not.toContain("No such tool");
  });

  it("normalizes MCP JSON-RPC telemetry helper edge cases without leaking unknown values", () => {
    expect(mcpJsonRpcTelemetry("not an object")).toEqual({});
    expect(mcpJsonRpcTelemetry([])).toEqual({});
    expect(mcpJsonRpcTelemetry({ jsonrpc: "2.0", id: 61, method: 42 })).toEqual({});
    expect(mcpJsonRpcTelemetry({ jsonrpc: "2.0", id: 62, method: "resources/read" })).toEqual({});
    expect(mcpJsonRpcTelemetry({ jsonrpc: "2.0", id: 62, method: "server/discover" })).toEqual({
      jsonRpcMethod: "server/discover",
      toolName: undefined,
    });
    expect(mcpJsonRpcTelemetry({
      jsonrpc: "2.0",
      id: 63,
      method: "tools/call",
      params: { name: "raw_secret_tool_name" },
    })).toEqual({ jsonRpcMethod: "tools/call", toolName: undefined });

    expect(jsonRpcErrorCode(null)).toBeUndefined();
    expect(jsonRpcErrorCode({ error: null })).toBeUndefined();
    expect(jsonRpcErrorCode({ error: { code: "raw-error-code" } })).toBeUndefined();
    expect(jsonRpcErrorCode({ error: { code: -32000 } })).toBe(-32000);
  });

  // An unexpected dispatch failure reaches the error logger and optional PostHog sink.
  function badToolCall(token: string) {
    vi.spyOn(spoonjoyTools, "callSpoonjoyMcpTool").mockRejectedValueOnce(new Error("database detail"));
    expectConsoleError("An MCP request threw something Spoonjoy didn't expect", new Error("database detail"));
    return rpcRequest(
      init(8, "tools/call", { name: "no_such_op", arguments: {} }),
      bearer(token),
    );
  }

  it("hands a tool call to waitUntil, so one whose caller disconnects still finishes and its resend gets the answer", async () => {
    const { token, user } = await mintCredential({ scopes: ["kitchen:read", "kitchen:write"] });
    const source = await db.recipe.create({ data: createTestRecipe(user.id) });
    const kept: Promise<unknown>[] = [];
    const fork = () => handleMcpHttpRequest({
      request: rpcRequest(
        init(24, "tools/call", { name: "fork_recipe", arguments: { sourceRecipeId: source.id, idempotencyKey: "caller-gone-1" } }),
        bearer(token),
      ),
      db,
      waitUntil: (work) => void kept.push(work),
    });

    // Nothing reads the first answer: only the work Cloudflare was asked to keep is waited for, the token's lastUsedAt
    // write and the call.
    void fork();
    await vi.waitFor(() => expect(kept).toHaveLength(2));
    await Promise.all(kept);

    const resend = await (await fork()).json() as { result: { content: { text: string }[] } };
    expect(JSON.parse(resend.result.content[0]!.text)).toMatchObject({ mutation: { idempotencyKey: "caller-gone-1", replayed: true } });
    await expect(db.recipe.count({ where: { sourceRecipeId: source.id } })).resolves.toBe(1);
  });

  it("returns a JSON-RPC failure and skips capture when waitUntil is missing", async () => {
    const response = await handleMcpHttpRequest({ request: badToolCall(await mintToken()), db });
    expect(response.status).toBe(200);
    const body = await response.json() as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32603);
    expect(body.error.message).toBe("Spoonjoy hit a problem it didn't expect and may not have finished. Check whether the change happened before trying again.");
  });

  it("skips PostHog capture when cloudflareEnv is missing but waitUntil is set", async () => {
    const waitUntil = vi.fn();
    await handleMcpHttpRequest({ request: badToolCall(await mintToken()), db, waitUntil });
    // The only deferred work is the bearer token's lastUsedAt write and the tool call itself; nothing goes to PostHog.
    expect(waitUntil).toHaveBeenCalledTimes(2);
    await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
    expect(captureException).not.toHaveBeenCalled();
    expect(captureEvent).not.toHaveBeenCalled();
  });

  it("skips PostHog capture when env is set but POSTHOG_KEY is not configured", async () => {
    const waitUntil = vi.fn();
    await handleMcpHttpRequest({
      request: badToolCall(await mintToken()),
      db,
      cloudflareEnv: {}, // no POSTHOG_KEY → resolvePostHogServerConfig returns enabled=false
      waitUntil,
    });
    // The only deferred work is the bearer token's lastUsedAt write and the tool call itself; nothing goes to PostHog.
    expect(waitUntil).toHaveBeenCalledTimes(2);
    await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
    expect(captureException).not.toHaveBeenCalled();
    expect(captureEvent).not.toHaveBeenCalled();
  });

  it("captures the raw exception via waitUntil when PostHog is configured", async () => {
    const waitUntil = vi.fn();
    await handleMcpHttpRequest({
      request: badToolCall(await mintToken()),
      db,
      cloudflareEnv: { POSTHOG_KEY: "phc_test" },
      waitUntil,
    });
    expect(waitUntil.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, key: "phc_test" }),
      expect.objectContaining({
        distinctId: expect.any(String),
        error: expect.any(Error),
        route: "/mcp",
        method: "POST",
      }),
    );
    expect(captureEvent).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, key: "phc_test" }),
      expect.objectContaining({
        event: "spoonjoy.mcp.request",
        properties: expect.objectContaining({
          route_template: "/mcp",
          status: 200,
          error_code: "jsonrpc_error",
          jsonrpc_method: "tools/call",
          jsonrpc_error_code: -32603,
        }),
      }),
    );
  });
});
