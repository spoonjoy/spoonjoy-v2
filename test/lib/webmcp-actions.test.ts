import { describe, expect, it, vi } from "vitest";
import webmcp from "../../actions/generated/webmcp.json";
import {
  browserModelContext,
  declaredWebMcpTool,
  registerShoppingListWebMcpTools,
  type ModelContextLike,
} from "~/lib/webmcp-actions";

type Registered = Parameters<ModelContextLike["registerTool"]>[0];

function fakeContext(registration?: unknown) {
  const tools: Registered[] = [];
  const context = {
    registerTool: vi.fn((tool: Registered) => {
      tools.push(tool);
      return registration;
    }),
    unregisterTool: vi.fn(),
  };
  return { context, tools };
}

function deps(response: Response) {
  return {
    fetch: vi.fn(async () => response) as unknown as typeof fetch & ReturnType<typeof vi.fn>,
    newMutationId: () => "mutation-1",
    onAdded: vi.fn(),
  };
}

describe("WebMCP tools from Spoonjoy's declared actions", () => {
  it("finds the browser's WebMCP only where it can register tools", () => {
    const context = { registerTool: () => undefined };
    expect(browserModelContext({ modelContext: context })).toBe(context);
    expect(browserModelContext({ modelContext: {} })).toBeNull();
    expect(browserModelContext({})).toBeNull();
    expect(browserModelContext(undefined)).toBeNull();
  });

  it("registers add_shopping_list_item exactly as declared, and never a person-only action", () => {
    const { context, tools } = fakeContext();
    registerShoppingListWebMcpTools(context, deps(new Response("{}")));
    expect(tools.map(({ execute, ...tool }) => tool)).toEqual([declaredWebMcpTool("add_shopping_list_item")]);
    expect(tools[0]).toHaveProperty("inputSchema.properties.quantity.exclusiveMinimum", 0);
    expect(Object.keys(webmcp.refusals)).toContain("approve_agent_connection");
    expect(tools.map((tool) => tool.name)).not.toContain("approve_agent_connection");
  });

  it("adds through the signed-in person's API, then refreshes the page", async () => {
    const { context, tools } = fakeContext();
    const d = deps(new Response('{"item":{"name":"oat milk"}}', { status: 201 }));
    registerShoppingListWebMcpTools(context, d);

    const result = await tools[0].execute({ name: "oat milk", quantity: 2, unit: "cartons", ownerEmail: "someone@example.com" });

    expect(result).toEqual({ content: [{ type: "text", text: '{"item":{"name":"oat milk"}}' }] });
    expect(d.fetch).toHaveBeenCalledWith("/api/v1/shopping-list/items", expect.objectContaining({ method: "POST", credentials: "same-origin" }));
    const body = JSON.parse((d.fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({ clientMutationId: "mutation-1", name: "oat milk", quantity: 2, unit: "cartons" });
    expect(d.onAdded).toHaveBeenCalledOnce();
  });

  it("sends an agent's idempotency key as the mutation id, and its aisle and icon keys", async () => {
    const { context, tools } = fakeContext();
    const d = deps(new Response("{}", { status: 201 }));
    registerShoppingListWebMcpTools(context, d);

    await tools[0].execute({ name: "flour", listId: null, categoryKey: "pantry", iconKey: "wheat", idempotencyKey: "retry-7" });

    const body = JSON.parse((d.fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({ clientMutationId: "retry-7", name: "flour", categoryKey: "pantry", iconKey: "wheat" });
  });

  it("answers a failed add with the API's error as a tool error, and leaves the page alone", async () => {
    const { context, tools } = fakeContext();
    const d = deps(new Response('{"error":{"code":"validation_failed"}}', { status: 400 }));
    registerShoppingListWebMcpTools(context, d);

    const result = await tools[0].execute({ name: "" });

    expect(result).toEqual({ content: [{ type: "text", text: '{"error":{"code":"validation_failed"}}' }], isError: true });
    expect(d.onAdded).not.toHaveBeenCalled();
  });

  describe("with a shared list's id", () => {
    const households = JSON.stringify({ ok: true, data: { households: [{ id: "h1", lists: [] }, { id: "h2", lists: [{ id: "l1", name: "Groceries" }, { id: "l2", name: "Party" }] }] } });

    async function add(input: Record<string, unknown>, ...responses: Response[]) {
      const { context, tools } = fakeContext();
      const d = deps(new Response("{}"));
      for (const response of responses) d.fetch.mockResolvedValueOnce(response);
      registerShoppingListWebMcpTools(context, d);
      const result = await tools[0].execute(input);
      const calls = d.fetch.mock.calls as unknown as Array<[string, RequestInit]>;
      return { result, d, calls: calls.map(([path, init]) => [init.method, path, init.body && JSON.parse(init.body as string)]) };
    }

    it.each([
      [{ name: "tomatoes", quantity: 2, unit: "cans" }, "2 cans tomatoes"],
      [{ name: "oat milk", quantity: null }, "oat milk"],
      [{ name: "milk", quantity: 2, unit: " cans " }, "2 cans milk"],
      [{ name: "milk", quantity: 2, unit: 5 }, "2 milk"],
      [{ name: "whole cloves", quantity: 5, unit: "whole" }, "5 whole cloves"],
    ])("adds %j to that list, as the line MCP writes, and not to the person's own", async (item, text) => {
      const { result, d, calls } = await add({ ...item, listId: "l2", idempotencyKey: "retry-7" }, new Response(households), new Response('{"ok":true}', { status: 201 }));

      expect(calls).toEqual([
        ["GET", "/api/v1/households", undefined],
        ["POST", "/api/v1/households/h2/lists/l2/items", { clientMutationId: "retry-7", text }],
      ]);
      expect(result).toEqual({ content: [{ type: "text", text: '{"ok":true}' }] });
      expect(d.onAdded).toHaveBeenCalledOnce();
    });

    it.each(["gone", ""])("adds nothing when no household of theirs has the list %j", async (listId) => {
      const { result, d, calls } = await add({ name: "oat milk", listId }, new Response(households));

      expect(calls).toHaveLength(1);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Nothing was added. The person's shared lists: Groceries (l1), Party (l2).");
      expect(d.onAdded).not.toHaveBeenCalled();
    });

    it("says so when they have no shared list", async () => {
      const { result } = await add({ name: "oat milk", listId: "l1" }, new Response(JSON.stringify({ data: { households: [] } })));

      expect(result.content[0].text).toContain("shared lists: none.");
    });

    it.each([
      [{ quantity: 2, unit: "cans" }, "name is required"],
      [{ name: " " }, "name is required"],
      [{ name: "milk", quantity: 0 }, "quantity must be a number above 0"],
      [{ name: "milk", quantity: "2" }, "quantity must be a number above 0"],
    ])("refuses %j as MCP does, and asks the server nothing", async (item, message) => {
      const { result, calls } = await add({ ...item, listId: "l1" });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(message) }] });
    });

    it("adds nothing when their households can't be read", async () => {
      const { result, d, calls } = await add({ name: "oat milk", listId: "l1" }, new Response("signed out", { status: 401 }));

      expect(calls).toHaveLength(1);
      expect(result).toEqual({ content: [{ type: "text", text: "signed out" }], isError: true });
      expect(d.onAdded).not.toHaveBeenCalled();
    });
  });

  it("removes its tool with the registration's unregister, or by name where there is none", () => {
    const registration = { unregister: vi.fn() };
    const withHandle = fakeContext(registration);
    registerShoppingListWebMcpTools(withHandle.context, deps(new Response("{}")))();
    expect(registration.unregister).toHaveBeenCalledOnce();
    expect(withHandle.context.unregisterTool).not.toHaveBeenCalled();

    const byName = fakeContext();
    registerShoppingListWebMcpTools(byName.context, deps(new Response("{}")))();
    expect(byName.context.unregisterTool).toHaveBeenCalledWith("add_shopping_list_item");

    const neither = { registerTool: vi.fn() };
    expect(() => registerShoppingListWebMcpTools(neither, deps(new Response("{}")))()).not.toThrow();
  });

  it("does nothing where the browser has no WebMCP", () => {
    expect(() => registerShoppingListWebMcpTools(null, deps(new Response("{}")))()).not.toThrow();
  });

  it("refuses to register a tool nobody declared", () => {
    expect(() => declaredWebMcpTool("place_grocery_order")).toThrow("No declared WebMCP tool named place_grocery_order");
  });
});
