import { createInterface } from "node:readline";
import { ApiAuthError, authenticateApiToken, principalFromUserEmail, type ApiPrincipal } from "../app/lib/api-auth.server";
import { getLocalD1, getLocalDb } from "../app/lib/db.server";
import { createJsonRpcLineSession } from "../app/lib/mcp/json-rpc-stdio.server";
import type { JsonRpcToolRouter } from "../app/lib/mcp/json-rpc.server";
import { spoonjoyRemoteAuthorizationHeader } from "../app/lib/mcp/spoonjoy-remote-auth.server";
import { getSpoonjoyMcpEnv } from "../app/lib/mcp/spoonjoy-mcp-env.server";
import { readSpoonjoyMcpCachedToken, writeSpoonjoyMcpCachedToken } from "../app/lib/mcp/spoonjoy-token-cache.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, refuseSpoonjoyMcpTool } from "../app/lib/mcp/spoonjoy-tools.server";
import type { SpoonjoyApiContext } from "../app/lib/spoonjoy-api.server";
import { SpoonjoyRefusal } from "../app/lib/spoonjoy-refusal.server";
import { D1_WRITE_UNAVAILABLE_CODE, D1_WRITE_UNAVAILABLE_MESSAGE } from "../app/lib/d1-write-retry.server";
import { PRODUCT_ACTIVATION_PENDING_CODE, PRODUCT_ACTIVATION_PENDING_MESSAGE } from "../app/lib/saved-recipe-cutover.server";

type RemoteOperation = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

async function getProtocolSafeDb() {
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    return await getLocalDb();
  } finally {
    process.stdout.write = originalWrite as typeof process.stdout.write;
  }
}

function remoteBaseUrl(): string | null {
  const raw = process.env.SPOONJOY_MCP_API_BASE_URL?.trim();
  if (!raw) return null;
  return new URL(raw).origin;
}

function remoteUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl).toString();
}

async function remoteJson(baseUrl: string, path: string, init?: RequestInit & { operation?: string }): Promise<unknown> {
  const headers = new Headers(init?.headers);
  const authorization = spoonjoyRemoteAuthorizationHeader(init?.operation, process.env.SPOONJOY_MCP_API_TOKEN);
  if (authorization) {
    headers.set("Authorization", authorization);
  }
  const response = await fetch(remoteUrl(baseUrl, path), { ...init, headers });
  const payload = await response.json() as {
    ok?: boolean;
    data?: unknown;
    error?: { message?: string; code?: string };
  };
  if (!response.ok || payload.ok === false) {
    if (response.status === 503 && payload.error?.code === D1_WRITE_UNAVAILABLE_CODE) {
      throw new SpoonjoyRefusal(D1_WRITE_UNAVAILABLE_MESSAGE, 503);
    }
    if (response.status === 503 && response.headers.get("X-Spoonjoy-Error-Code") === PRODUCT_ACTIVATION_PENDING_CODE) {
      throw new SpoonjoyRefusal(PRODUCT_ACTIVATION_PENDING_MESSAGE, 503);
    }
    // The rate limiter answers in a shape of its own, with the message beside the error (rate-limit.server.ts).
    if (response.status === 429) throw new SpoonjoyRefusal("Too many requests. Try again later.", 429);
    if (payload.error?.code === "spoonjoy_refusal" && typeof payload.error.message === "string") {
      throw new SpoonjoyRefusal(payload.error.message, response.status);
    }
    throw new Error(`Spoonjoy API request failed (${response.status}): ${payload.error?.message ?? "no detail"}`);
  }
  return payload.data;
}

async function remoteTools(baseUrl: string): Promise<RemoteOperation[]> {
  const data = await remoteJson(baseUrl, "/api/tools") as { operations?: RemoteOperation[] };
  return data.operations ?? [];
}

function redactTokenFromPollResult(data: unknown, cached: Awaited<ReturnType<typeof writeSpoonjoyMcpCachedToken>>): unknown {
  if (!data || typeof data !== "object" || !("token" in data)) return data;
  const safeData = { ...data } as Record<string, unknown>;
  delete safeData.token;
  safeData.storage = {
    localMcpCache: cached.stored,
    message: cached.stored
      ? "Token stored by the Spoonjoy MCP bridge for future sessions. Do not call credential_store and do not ask for Spoonjoy credentials."
      : "Token active in this Spoonjoy MCP process. Do not call credential_store and do not ask for Spoonjoy credentials.",
  };
  safeData.message = cached.stored
    ? "Connection approved. Spoonjoy MCP is authenticated now and cached locally for future sessions."
    : "Connection approved. Spoonjoy MCP is authenticated for this process.";
  return safeData;
}

const explicitApiToken = process.env.SPOONJOY_MCP_API_TOKEN?.trim() ?? "";
const cachedApiToken = explicitApiToken ? null : await readSpoonjoyMcpCachedToken();
process.env.SPOONJOY_MCP_API_TOKEN = explicitApiToken || cachedApiToken || "";

const baseUrl = remoteBaseUrl();
let db: Awaited<ReturnType<typeof getProtocolSafeDb>> | null = null;
let defaultOwnerEmail: string | undefined;
const toolEnv = getSpoonjoyMcpEnv(process.env);
let env: SpoonjoyApiContext["env"] = toolEnv;
let principal: ApiPrincipal | null = null;
const remoteToolList = baseUrl ? await remoteTools(baseUrl) : null;

if (!baseUrl) {
  db = await getProtocolSafeDb();
  // As on the Worker: with the binding, the tools save in atomic batches.
  const DB = await getLocalD1();
  if (DB) env = { ...toolEnv, DB };

  if (process.env.SPOONJOY_MCP_API_TOKEN) {
    try {
      principal = await authenticateApiToken(db, process.env.SPOONJOY_MCP_API_TOKEN);
    } catch (error) {
      if (explicitApiToken || !(error instanceof ApiAuthError)) {
        throw error;
      }
      process.env.SPOONJOY_MCP_API_TOKEN = "";
    }
  }

  defaultOwnerEmail = process.env.SPOONJOY_MCP_API_TOKEN ? undefined : process.env.SPOONJOY_MCP_USER_EMAIL;
  if (!principal && defaultOwnerEmail) {
    principal = await principalFromUserEmail(db, defaultOwnerEmail, "environment");
  }
}

const router: JsonRpcToolRouter = {
  listTools() {
    return { tools: remoteToolList ?? listSpoonjoyMcpTools() };
  },
  async callTool(name, args) {
    const refused = refuseSpoonjoyMcpTool(name);
    if (refused) return refused;
    if (baseUrl) {
      const data = await remoteJson(baseUrl, `/api/tools/${encodeURIComponent(name)}`, {
        method: "POST",
        operation: name,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      if (name === "poll_agent_connection" && data && typeof data === "object" && "token" in data) {
        const token = String((data as { token: unknown }).token);
        process.env.SPOONJOY_MCP_API_TOKEN = token;
        const cached = await writeSpoonjoyMcpCachedToken(token);
        return { content: [{ type: "text", text: JSON.stringify(redactTokenFromPollResult(data, cached), null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    if (!db) throw new Error("Spoonjoy database is unavailable");
    const text = await callSpoonjoyMcpTool(name, args, { db, principal, defaultOwnerEmail, env });
    if (name === "poll_agent_connection") {
      const parsed = JSON.parse(text) as { token?: string };
      if (parsed.token) {
        principal = await authenticateApiToken(db, parsed.token);
        const cached = await writeSpoonjoyMcpCachedToken(parsed.token);
        return { content: [{ type: "text", text: JSON.stringify(redactTokenFromPollResult(parsed, cached), null, 2) }] };
      }
    }
    return { content: [{ type: "text", text }] };
  },
};

const reader = createInterface({ input: process.stdin });

const session = createJsonRpcLineSession(router, {
  write(line) {
    process.stdout.write(line);
  },
  async disconnect() {
    await db?.$disconnect();
  },
});

reader.on("line", session.onLine);

reader.on("close", () => {
  session.close()
    .catch(() => undefined)
    .finally(() => process.exit(0));
});
