import { formatQuantity, unitBesideName } from "~/domains/food-knowledge";
import webmcp from "../../actions/generated/webmcp.json";

// WebMCP lets an agent in the person's browser call a page's tools as that person. The tools are the
// declared ones in actions/generated/webmcp.json, so their names, descriptions and schemas never
// drift from MCP's or the App Intent's. A person-only action is never registered here.

type WebMcpTool = (typeof webmcp.tools)[number];

export type WebMcpToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

type RegisteredTool = WebMcpTool & { execute: (input: Record<string, unknown>) => Promise<WebMcpToolResult> };

export type ModelContextLike = {
  registerTool: (tool: RegisteredTool) => unknown;
  unregisterTool?: (name: string) => unknown;
};

/** The browser's WebMCP entry point, or null where the browser has none. */
export function browserModelContext(nav: unknown): ModelContextLike | null {
  const context = (nav as { modelContext?: Partial<ModelContextLike> } | undefined)?.modelContext;
  return typeof context?.registerTool === "function" ? (context as ModelContextLike) : null;
}

export function declaredWebMcpTool(name: string): WebMcpTool {
  const tool = webmcp.tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No declared WebMCP tool named ${name}`);
  return tool;
}

type AddDeps = {
  fetch: typeof fetch;
  newMutationId: () => string;
  /** Runs after an add lands, so the page shows the new item. */
  onAdded: () => void;
};

async function callApi(deps: AddDeps, path: string, body?: Record<string, unknown>) {
  const response = await deps.fetch(path, {
    method: body ? "POST" : "GET",
    headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    credentials: "same-origin",
    body: body && JSON.stringify(body),
  });
  return { ok: response.ok, text: await response.text() };
}

const failed = (text: string): WebMcpToolResult => ({ content: [{ type: "text", text }], isError: true });

type HouseholdsAnswer = { data: { households: Array<{ id: string; lists: Array<{ id: string; name: string }> }> } };

async function addShoppingListItem(input: Record<string, unknown>, deps: AddDeps): Promise<WebMcpToolResult> {
  const { listId, name, quantity, unit } = input;
  let path = "/api/v1/shopping-list/items";
  const body: Record<string, unknown> = {
    clientMutationId: typeof input.idempotencyKey === "string" ? input.idempotencyKey : deps.newMutationId(),
  };
  if (listId === undefined || listId === null) {
    body.name = name;
    for (const key of ["quantity", "unit", "categoryKey", "iconKey"] as const) {
      if (input[key] !== undefined) body[key] = input[key];
    }
  } else {
    // The shared list's API gets one finished line of text, so what MCP refuses in its parts is refused here.
    if (typeof name !== "string" || !name.trim()) return failed("name is required. Nothing was added.");
    const amount = quantity ?? null;
    if (amount !== null && !(typeof amount === "number" && amount > 0)) return failed("quantity must be a number above 0. Nothing was added.");
    const answer = await callApi(deps, "/api/v1/households");
    if (!answer.ok) return failed(answer.text);
    const { households } = (JSON.parse(answer.text) as HouseholdsAnswer).data;
    const household = households.find(({ lists }) => lists.some(({ id }) => id === listId));
    if (!household) {
      const theirs = households.flatMap(({ lists }) => lists.map(({ id, name }) => `${name} (${id})`)).join(", ") || "none";
      return failed(`Shopping list not found. Nothing was added. The person's shared lists: ${theirs}. Leave listId out for their own list.`);
    }
    path = `/api/v1/households/${household.id}/lists/${listId}/items`;
    // The amount goes in front, as MCP's add writes it.
    body.text = [amount === null ? null : formatQuantity(amount), typeof unit === "string" && unitBesideName(unit, name), name.trim()].filter(Boolean).join(" ");
  }
  // ownerEmail is for a local MCP server with nobody signed in; here the signed-in person always acts as themselves.
  const added = await callApi(deps, path, body);
  if (!added.ok) return failed(added.text);
  deps.onAdded();
  return { content: [{ type: "text", text: added.text }] };
}

/**
 * Registers the shopping list's declared tools with WebMCP, and returns a function that removes them.
 * Does nothing where the browser has no WebMCP.
 */
export function registerShoppingListWebMcpTools(context: ModelContextLike | null, deps: AddDeps): () => void {
  if (!context) return () => {};
  const tool = declaredWebMcpTool("add_shopping_list_item");
  const registration = context.registerTool({ ...tool, execute: (input) => addShoppingListItem(input, deps) });
  return () => {
    const unregister = (registration as { unregister?: () => void } | undefined)?.unregister;
    if (typeof unregister === "function") unregister.call(registration);
    else context.unregisterTool?.(tool.name);
  };
}
