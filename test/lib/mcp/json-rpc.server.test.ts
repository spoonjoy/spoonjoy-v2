import { describe, expect, it, vi } from "vitest";
import {
  INTERNAL_ERROR_MESSAGE,
  handleJsonRpcLine,
  handleJsonRpcMessage,
  parseJsonRpcLine,
  type JsonRpcToolRouter,
} from "~/lib/mcp/json-rpc.server";
import { ApiAuthError } from "~/lib/api-auth.server";
import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import { StepUpdateError } from "~/lib/recipe-steps-update.server";
import { SpoonNotFoundError, SpoonAuthError, SpoonValidationError } from "~/lib/recipe-spoon.server";
import { ActiveRecipeTitleConflictError } from "~/lib/recipe-title-uniqueness.server";
import { ForkSourceNotFoundError, ForkTitleExhaustedError } from "~/lib/recipe-fork.server";
import { RecipeWriteInFlightError, RecipeWriteKeyConflictError } from "~/lib/recipe-write-dedupe.server";
import { ObjectionableContentError } from "~/lib/objectionable-terms";
import { PlanEntryConflictError } from "~/domains/planning";

function router(overrides: Partial<JsonRpcToolRouter> = {}): JsonRpcToolRouter {
  return {
    listTools: vi.fn(() => ({ tools: [{ name: "health" }] })),
    callTool: vi.fn(async (_name, args) => ({ content: [{ type: "text", text: JSON.stringify(args) }] })),
    ...overrides,
  };
}

describe("parseJsonRpcLine", () => {
  it.each([
    { jsonrpc: "2.0", id: 7, method: "tools/list" },
    { jsonrpc: "2.0", id: "request-id", method: "tools/list" },
    { jsonrpc: "2.0", id: null, method: "tools/list" },
  ])("parses one JSON-RPC message without changing its request id: $id", (message) => {
    expect(parseJsonRpcLine(JSON.stringify(message))).toEqual({
      ok: true,
      value: message,
    });
  });

  it("keeps a valid JSON batch available for message-shape validation", () => {
    const batch = [{ jsonrpc: "2.0", id: 1, method: "tools/list" }];

    expect(parseJsonRpcLine(JSON.stringify(batch))).toEqual({
      ok: true,
      value: batch,
    });
  });

  it("returns the canonical parse error for malformed JSON", () => {
    expect(parseJsonRpcLine("{")).toEqual({
      ok: false,
      error: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: the message is not valid JSON" },
      },
    });
  });
});

describe("json-rpc MCP server", () => {
  it.each([
    new ApiAuthError("username is taken", 409),
    new SpoonjoyRefusal("This server doesn't keep cook progress.", 503),
    new StepUpdateError("step is invalid"),
    new SpoonValidationError("invalid spoon"),
    new SpoonAuthError("not your spoon"),
    new SpoonNotFoundError("spoon not found"),
    new ActiveRecipeTitleConflictError(),
    new ForkSourceNotFoundError("missing"),
    new ForkTitleExhaustedError("recipe"),
    new RecipeWriteInFlightError(),
    new RecipeWriteKeyConflictError(),
    new ObjectionableContentError(),
    new PlanEntryConflictError(),
  ])("keeps intentional refusals actionable: $message", async (refusal) => {
    const onError = vi.fn();
    const result = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x" } },
      router({ callTool: async () => { throw refusal; } }), { onError },
    );
    expect(result).toMatchObject({ error: { code: -32602, message: refusal.message } });
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([new ApiAuthError("database secret", 503), "raw secret", { detail: "database secret" }])(
    "hides unexpected failures and reports the original value", async (failure) => {
      const onError = vi.fn();
      const result = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "x" } },
        router({ callTool: async () => { throw failure; } }), { onError },
      );
      expect(result).toMatchObject({ error: { code: -32603, message: INTERNAL_ERROR_MESSAGE } });
      expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    },
  );
  it("hides unexpected tool failures while reporting the original error", async () => {
    const error = new Error("database connector: internal details");
    const onError = vi.fn();
    const response = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_profile_photo" } },
      router({ callTool: async () => { throw error; } }),
      { onError },
    );

    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: {
        code: -32603,
        message: "Spoonjoy hit a problem it didn't expect and may not have finished. Check whether the change happened before trying again.",
      },
    });
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("returns parse and invalid request errors", async () => {
    await expect(handleJsonRpcLine("{", router())).resolves.toMatchObject({
      id: null,
      error: { code: -32700, message: "Parse error: the message is not valid JSON" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: { nope: true } }), router())).resolves.toMatchObject({
      id: null,
      error: { code: -32600, message: "Invalid request" },
    });

    await expect(handleJsonRpcLine(JSON.stringify("not an object"), router())).resolves.toMatchObject({
      id: null,
      error: { code: -32600, message: "Invalid request" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "1.0", id: 9, method: "tools/list" }), router())).resolves.toMatchObject({
      id: 9,
      error: { code: -32600, message: "Invalid request" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 10, method: 123 }), router())).resolves.toMatchObject({
      id: 10,
      error: { code: -32600, message: "Invalid request" },
    });
  });

  it("ignores notifications", async () => {
    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }), router())).resolves.toBeNull();
  });

  it("handles initialize", async () => {
    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }), router())).resolves.toMatchObject({
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "spoonjoy" },
        capabilities: { tools: {} },
      },
    });
  });

  it("advertises square icons in serverInfo", async () => {
    const response = await handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }), router());
    const icons = (response as { result: { serverInfo: { icons: Array<{ src: string; sizes: string[] }> } } }).result.serverInfo.icons;
    expect(icons.map((icon) => icon.src)).toEqual([
      "https://spoonjoy.app/favicon.svg",
      "https://spoonjoy.app/icons/sj-192.png",
      "https://spoonjoy.app/icons/sj-512.png",
    ]);
    for (const icon of icons.slice(1)) {
      const [w, h] = icon.sizes[0].split("x");
      expect(w).toBe(h);
    }
  });

  it("lists tools", async () => {
    const testRouter = router();
    const response = await handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: "tools", method: "tools/list" }), testRouter);

    expect(response).toEqual({ jsonrpc: "2.0", id: "tools", result: { tools: [{ name: "health" }] } });
    expect(testRouter.listTools).toHaveBeenCalledOnce();
  });

  it("calls tools with omitted arguments", async () => {
    const testRouter = router();
    const response = await handleJsonRpcLine(
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "health" } }),
      testRouter
    );

    expect(response).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "{}" }] } });
    expect(testRouter.callTool).toHaveBeenCalledWith("health", {});
  });

  it("calls tools with object arguments", async () => {
    const testRouter = router();
    await handleJsonRpcLine(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "pie" } } }),
      testRouter
    );

    expect(testRouter.callTool).toHaveBeenCalledWith("search", { query: "pie" });
  });

  it("rejects invalid tool call params", async () => {
    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call" }), router())).resolves.toMatchObject({
      error: { code: -32602, message: "tools/call params must be an object" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "" } }), router())).resolves.toMatchObject({
      error: { code: -32602, message: "tools/call params.name is required" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "x", arguments: [] } }), router())).resolves.toMatchObject({
      error: { code: -32602, message: "tools/call params.arguments must be an object" },
    });
  });

  it("answers a ping with an empty result", async () => {
    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "ping" }), router())).resolves.toEqual({
      jsonrpc: "2.0",
      id: "p1",
      result: {},
    });
  });

  it("returns method not found and internal errors", async () => {
    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "missing" }), router())).resolves.toMatchObject({
      error: { code: -32601, message: "Method not found: missing" },
    });

    await expect(handleJsonRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }), router({ listTools: () => { throw new Error("boom"); } }))).resolves.toMatchObject({
      error: { code: -32603, message: INTERNAL_ERROR_MESSAGE },
    });

    await expect(handleJsonRpcLine(
      JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "explode" } }),
      router({ callTool: async () => { throw "string boom"; } })
    )).resolves.toMatchObject({
      error: { code: -32603, message: INTERNAL_ERROR_MESSAGE },
    });
  });

  it("returns deterministic modern server discovery with the exact string ID", async () => {
    await expect(handleJsonRpcMessage(
      { jsonrpc: "2.0", id: "discover-1", method: "server/discover", params: {} },
      router(),
      { era: "modern" },
    )).resolves.toEqual({
      jsonrpc: "2.0",
      id: "discover-1",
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

  it.each([
    { jsonrpc: "2.0", id: 20, method: "initialize" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: "unknown", method: "recipes/list" },
  ])("does not inherit a legacy handler for modern method $method", async (message) => {
    await expect(handleJsonRpcMessage(message, router(), { era: "modern" })).resolves.toEqual({
      jsonrpc: "2.0",
      id: "id" in message ? message.id : null,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
  });

  it("keeps a tool error a tool error in a modern result, and marks every other result not an error", async () => {
    const refusal = { content: [{ type: "text", text: "refused" }], structuredContent: { state: "refused" }, isError: true };
    const refusing = router({ callTool: vi.fn(async () => refusal) });
    const call = { jsonrpc: "2.0", id: "call-modern", method: "tools/call", params: { name: "approve_agent_connection", arguments: {} } };
    await expect(handleJsonRpcMessage(call, refusing, { era: "modern" })).resolves.toMatchObject({
      result: { resultType: "complete", content: refusal.content, structuredContent: { state: "refused" }, isError: true },
    });
    await expect(handleJsonRpcMessage(call, router(), { era: "modern" })).resolves.toMatchObject({
      result: { resultType: "complete", isError: false },
    });
  });

  it("adds deterministic private caching hints to a modern tool list", async () => {
    const testRouter = router();
    await expect(handleJsonRpcMessage(
      { jsonrpc: "2.0", id: "tools-modern", method: "tools/list", params: {} },
      testRouter,
      { era: "modern" },
    )).resolves.toEqual({
      jsonrpc: "2.0",
      id: "tools-modern",
      result: {
        resultType: "complete",
        tools: [{ name: "health" }],
        ttlMs: 300_000,
        cacheScope: "private",
        _meta: {
          "io.modelcontextprotocol/serverInfo": { name: "spoonjoy", version: "1.0.0" },
        },
      },
    });
    expect(testRouter.listTools).toHaveBeenCalledOnce();
  });

  it("marks a modern tool call result complete without changing its content", async () => {
    const testRouter = router();
    await expect(handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "health", arguments: { verbose: true } },
      },
      testRouter,
      { era: "modern" },
    )).resolves.toEqual({
      jsonrpc: "2.0",
      id: 21,
      result: {
        resultType: "complete",
        content: [{ type: "text", text: JSON.stringify({ verbose: true }) }],
        isError: false,
        _meta: {
          "io.modelcontextprotocol/serverInfo": { name: "spoonjoy", version: "1.0.0" },
        },
      },
    });
    expect(testRouter.callTool).toHaveBeenCalledWith("health", { verbose: true });
  });

  it("invokes onError with the raw exception before collapsing it to JSON-RPC", async () => {
    // The transport (e.g. /mcp) uses this to report unexpected exceptions to
    // its observability sink — the wire only carries the message+code, so the
    // raw Error has to escape the catch through this side channel.
    const onError = vi.fn();
    const boom = new Error("kaboom");
    const response = await handleJsonRpcLine(
      JSON.stringify({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "explode" } }),
      router({ callTool: async () => { throw boom; } }),
      { onError },
    );
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(response).toMatchObject({ error: { code: -32603, message: INTERNAL_ERROR_MESSAGE } });
  });

  it("preserves a typed transient tool error code and data", async () => {
    const jsonRpcModule = await import("~/lib/mcp/json-rpc.server");
    const JsonRpcError = (jsonRpcModule as unknown as {
      JsonRpcError?: new (code: number, message: string, data?: unknown) => Error;
    }).JsonRpcError;
    expect(JsonRpcError).toBeTypeOf("function");
    if (!JsonRpcError) return;

    const transientData = {
      code: "product_activation_pending",
      retryable: true,
      retryAfterSeconds: 1,
    };
    const transient = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: "cutover", method: "tools/call", params: { name: "add_recipe_to_cookbook" } },
      router({
        callTool: async () => {
          throw new JsonRpcError(
            -32001,
            "Spoonjoy product activation is still completing. Retry shortly.",
            transientData,
          );
        },
      }),
    );

    expect(transient).toEqual({
      jsonrpc: "2.0",
      id: "cutover",
      error: {
        code: -32001,
        message: "Spoonjoy product activation is still completing. Retry shortly.",
        data: transientData,
      },
    });
  });

  it("does not trust an ordinary error even when it sounds like a refusal", async () => {
    const ordinary = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: "ordinary", method: "tools/call", params: { name: "invalid" } },
      router({ callTool: async () => { throw new Error("recipeId is required"); } }),
    );
    expect(ordinary).toEqual({
      jsonrpc: "2.0",
      id: "ordinary",
      error: { code: -32603, message: INTERNAL_ERROR_MESSAGE },
    });
  });
});

describe("handleJsonRpcMessage (transport-agnostic core)", () => {
  it("routes an already-parsed object without re-parsing JSON", async () => {
    const testRouter = router();
    const response = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: "p", method: "tools/list" },
      testRouter
    );
    expect(response).toEqual({ jsonrpc: "2.0", id: "p", result: { tools: [{ name: "health" }] } });
  });

  it("returns invalid request for a non-object message", async () => {
    await expect(handleJsonRpcMessage("nope", router())).resolves.toMatchObject({
      id: null,
      error: { code: -32600, message: "Invalid request" },
    });
  });

  it("returns null for notifications (no id)", async () => {
    await expect(
      handleJsonRpcMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, router())
    ).resolves.toBeNull();
  });

  describe("initialize protocol-version negotiation", () => {
    it("uses a transport-pinned version instead of falsely advertising a future request", async () => {
      const response = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" } },
        router(),
        { protocolVersion: "2025-06-18" },
      );
      expect(response).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    });

    it("echoes the client's requested protocolVersion when it is a non-empty string", async () => {
      const response = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        router()
      );
      expect(response).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    });

    it("falls back to the default when protocolVersion is absent", async () => {
      const response = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        router()
      );
      expect(response).toMatchObject({ result: { protocolVersion: "2024-11-05" } });
    });

    it("falls back to the default when protocolVersion is blank or non-string", async () => {
      const blank = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "   " } },
        router()
      );
      expect(blank).toMatchObject({ result: { protocolVersion: "2024-11-05" } });

      const nonString = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: 5 } },
        router()
      );
      expect(nonString).toMatchObject({ result: { protocolVersion: "2024-11-05" } });
    });

    it("honors a caller-provided defaultProtocolVersion option", async () => {
      const response = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        router(),
        { defaultProtocolVersion: "2025-03-26" }
      );
      expect(response).toMatchObject({ result: { protocolVersion: "2025-03-26" } });
    });

    it("ignores params when it is not an object", async () => {
      const response = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: "garbage" },
        router()
      );
      expect(response).toMatchObject({ result: { protocolVersion: "2024-11-05" } });
    });
  });
});
