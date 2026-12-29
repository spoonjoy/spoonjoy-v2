/**
 * HTTP MCP transport for the Spoonjoy Claude connector.
 *
 * A stateless remote Streamable-HTTP MCP endpoint: each POST carries one
 * JSON-RPC message, which we route through the shared transport-agnostic
 * core (`handleJsonRpcMessage`) against a `JsonRpcToolRouter` backed by the
 * same operation layer the REST API and stdio bridge use. Responses are
 * `application/json` (no SSE); notifications get a 202 with no body.
 *
 * The endpoint is an OAuth-protected resource with a signed-out door. A request
 * that sends no `Authorization` header at all is a signed-out reader: it may
 * discover, initialize, list every tool and call the read tools in
 * MCP_SIGNED_OUT_TOOLS, which see only public recipes. Any other listed tool, signed
 * out, gets a 401 + `WWW-Authenticate` pointing at the protected-resource
 * metadata — the cue an OAuth-capable client (claude.ai) uses to run login +
 * consent — and saves nothing. A bearer that is present but malformed, expired
 * or revoked always gets that 401, never a signed-out answer. Claude Code
 * authenticates via its bearer header. Requests are rate-limited before any auth
 * work.
 */

import {
  D1_WRITE_RETRY_AFTER_SECONDS,
  D1_WRITE_UNAVAILABLE_CODE,
  D1_WRITE_UNAVAILABLE_MESSAGE,
} from "~/lib/d1-write-retry.server";
import { mcpScopeFix } from "~/lib/oauth-scope-labels";
import { isSpoonjoyOperationRetryableAfterD1Error, missingToolScopes } from "~/lib/spoonjoy-api.server";
import type { PrismaClient as PrismaClientType } from "@prisma/client";
import {
  handleJsonRpcMessage,
  JsonRpcError,
  parseJsonRpcLine,
  type JsonRpcFailure,
  type JsonRpcToolRouter,
} from "~/lib/mcp/json-rpc.server";
import {
  MCP_LEGACY_VERSION,
  validateModernMcpRequest,
  type McpProtocolContext,
} from "~/lib/mcp/http-mcp-protocol.server";
import {
  callSpoonjoyMcpTool,
  listSpoonjoyMcpTools,
  refuseSpoonjoyMcpTool,
} from "~/lib/mcp/spoonjoy-tools.server";
import {
  buildSpoonjoyApiContext,
} from "~/lib/spoonjoy-api-request.server";
import {
  ApiAuthError,
  authenticateApiToken,
  extractBearerToken,
  type ApiPrincipal,
} from "~/lib/api-auth.server";
import {
  isCanonicalMcpResource,
  protectedResourceMetadataUrl,
  resolveIssuerOrigin,
} from "~/lib/oauth-metadata.server";
import { getOAuthClient, isClaudeMcpOAuthClient } from "~/lib/oauth-server.server";
import {
  enforceRateLimit,
  rateLimitedResponse,
  type RateLimitScope,
  type RateLimiterBinding,
} from "~/lib/rate-limit.server";
import {
  captureEvent,
  captureException,
  requestContentBytes,
  resolvePostHogServerConfig,
  safeHeaderHost,
  userAgentFamily,
} from "~/lib/analytics-server";
import {
  RequestBodyInvalidUtf8Error,
  RequestBodyTooLargeError,
  readLimitedTextBody,
} from "~/lib/request-body-limit.server";
import type { ImageGenEnv } from "~/lib/image-gen.server";
import {
  PRODUCT_ACTIVATION_PENDING_CODE,
  PRODUCT_ACTIVATION_PENDING_MESSAGE,
  isSavedRecipeCutoverPendingError,
} from "~/lib/saved-recipe-cutover.server";

interface CloudflareEnvLike extends ImageGenEnv {
  SESSION_SECRET?: string;
  SPOONJOY_BASE_URL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PHOTOS?: R2Bucket;
  POSTHOG_KEY?: string;
  POSTHOG_HOST?: string;
  POSTHOG_DISABLED?: string;
}

const MCP_SAFE_JSONRPC_METHODS = new Set([
  "server/discover",
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/call",
  "tools/list",
]);
/**
 * The tools a caller with no account may call: their answers depend only on what is public (a signed-out reader sees
 * public recipes, as on the web), and they write nothing.
 */
export const MCP_SIGNED_OUT_TOOLS: ReadonlySet<string> = new Set(["search_recipes", "get_recipe", "print_recipe", "health", "auth_status"]);
/** What a signed-out call to a tool that needs an account is told, with the 401 that starts the client's connect. */
export function signedOutRefusal(toolName: string): string {
  return `Connect Spoonjoy to use ${toolName}: it needs your account. Nothing was saved. Fix: call auth_status for how to connect and what works without an account.`;
}
const MCP_TOOLS = listSpoonjoyMcpTools();
const MCP_TOOL_NAMES = new Set(MCP_TOOLS.map((tool) => tool.name));
const PRODUCT_ACTIVATION_PENDING_JSON_RPC_CODE = -32001;
const PRODUCT_ACTIVATION_RETRY_AFTER_SECONDS = 1;
/** The JSON-RPC code for a tool call D1 could not answer after its retries; data.code is temporarily_unavailable. */
const TEMPORARILY_UNAVAILABLE_JSON_RPC_CODE = -32002;
const AUTH_CHECK_FAILED_MESSAGE = "Spoonjoy's own token check failed before it reached an answer, so your token may still be good. Keep it, and send the same request again in a moment.";

export function isCookbookMembershipCutoverToolError(
  toolName: string,
  error: unknown,
): boolean {
  return (
    toolName === "add_recipe_to_cookbook" ||
    toolName === "remove_recipe_from_cookbook" ||
    toolName === "delete_cookbook"
  ) && isSavedRecipeCutoverPendingError(error);
}

export interface HandleMcpHttpRequestParams {
  request: Request;
  db: PrismaClientType;
  cloudflareEnv?: CloudflareEnvLike | null;
  waitUntil?: (promise: Promise<unknown>) => void;
  tokenLimiter?: RateLimiterBinding;
  ipLimiter?: RateLimiterBinding;
  transport?: McpProtocolContext;
}

type McpTelemetryInput = {
  response: Response;
  startedAt: number;
  principal?: ApiPrincipal | null;
  errorCode?: string;
  legacyOAuthResourceAllowed?: boolean;
  resourceMetadataUrl?: string;
  jsonRpcMethod?: string;
  jsonRpcErrorCode?: number;
  notification?: boolean;
  toolName?: string;
  rateLimitScope?: RateLimitScope;
};

/** Marks an answer as never to be cached: a signed-out answer is per request, like a signed-in one. */
function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Build the 401 that tells an MCP client to authenticate. The
 * `WWW-Authenticate` header points at the protected-resource metadata, which is
 * how an OAuth-capable client (claude.ai) discovers the authorization server
 * and starts the login + consent flow.
 */
function authChallengeResponse(
  request: Request,
  cloudflareEnv: CloudflareEnvLike | null | undefined,
  message = "Authentication required.",
): Response {
  const resourceMetadataUrl = authChallengeMetadataUrl(request, cloudflareEnv);
  return new Response(
    JSON.stringify({ error: "unauthorized", message }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
      },
    },
  );
}

function authChallengeMetadataUrl(
  request: Request,
  cloudflareEnv: CloudflareEnvLike | null | undefined,
): string {
  const origin = resolveIssuerOrigin(request.url, cloudflareEnv?.SPOONJOY_BASE_URL);
  return protectedResourceMetadataUrl(origin);
}

function insufficientScopeResponse(
  request: Request,
  cloudflareEnv: CloudflareEnvLike | null | undefined,
  toolName: string,
  requiredScopes: readonly string[],
  signedInWithOAuth: boolean,
): Response {
  const resourceMetadataUrl = authChallengeMetadataUrl(request, cloudflareEnv);
  return new Response(JSON.stringify({
    error: "insufficient_scope",
    message: `${toolName} needs ${requiredScopes.join(" and ")}, which this connection doesn't have. Nothing was done. ${mcpScopeFix(requiredScopes, signedInWithOAuth)}`,
    required_scopes: requiredScopes,
  }), {
    status: 403,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${requiredScopes.join(" ")}", resource_metadata="${resourceMetadataUrl}"`,
    },
  });
}

function mcpAuthMode(principal: ApiPrincipal | null): string {
  if (!principal) return "anonymous";
  return principal.oauthClientId ? "oauth_bearer" : principal.source;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function mcpJsonRpcTelemetry(parsed: unknown): Pick<McpTelemetryInput, "jsonRpcMethod" | "toolName"> {
  if (!isRecord(parsed)) return {};

  const method = typeof parsed.method === "string" && MCP_SAFE_JSONRPC_METHODS.has(parsed.method)
    ? parsed.method
    : undefined;
  if (!method) return {};

  const params = parsed.params;
  const toolName = method === "tools/call" && isRecord(params) && typeof params.name === "string" && MCP_TOOL_NAMES.has(params.name)
    ? params.name
    : undefined;
  return { jsonRpcMethod: method, toolName };
}

function isJsonRpcSuccessResponse(response: unknown): boolean {
  return isRecord(response) && "result" in response && !("error" in response);
}

export function jsonRpcErrorCode(response: unknown): number | undefined {
  if (!isRecord(response) || !isRecord(response.error)) return undefined;
  return typeof response.error.code === "number" ? response.error.code : undefined;
}

function observeMcpResponse(
  params: HandleMcpHttpRequestParams,
  input: McpTelemetryInput,
): Response {
  const { request, cloudflareEnv, waitUntil } = params;
  if (!cloudflareEnv || !waitUntil) return input.response;

  const postHogConfig = resolvePostHogServerConfig(cloudflareEnv);
  if (!postHogConfig.enabled) return input.response;

  const principal = input.principal ?? null;
  waitUntil(captureEvent(postHogConfig, {
    event: "spoonjoy.mcp.request",
    distinctId: principal?.id ?? "anon",
    properties: {
      route_template: "/mcp",
      method: request.method,
      status: input.response.status,
      error_code: input.errorCode,
      resource_metadata_url: input.resourceMetadataUrl,
      auth_mode: mcpAuthMode(principal),
      principal_id: principal?.id,
      credential_id: principal?.credentialId,
      oauth_client_id: principal?.oauthClientId || undefined,
      oauth_resource: principal?.oauthClientId ? (principal.oauthResource ?? null) : undefined,
      legacy_oauth_resource_allowed: input.legacyOAuthResourceAllowed || undefined,
      scopes: principal?.scopes,
      jsonrpc_method: input.jsonRpcMethod,
      jsonrpc_error_code: input.jsonRpcErrorCode,
      notification: input.notification,
      tool_name: input.toolName,
      request_bytes: requestContentBytes(request),
      origin_host: safeHeaderHost(request.headers.get("Origin")),
      referrer_host: safeHeaderHost(request.headers.get("Referer")),
      user_agent_family: userAgentFamily(request.headers.get("User-Agent")),
      rate_limit_scope: input.rateLimitScope,
      latency_ms: Math.max(0, Date.now() - input.startedAt),
    },
  }));

  return input.response;
}

async function mcpOAuthResourceAllowed(
  db: PrismaClientType,
  principal: ApiPrincipal,
  expectedOrigin: string,
): Promise<{ allowed: boolean; legacyAllowed: boolean }> {
  if (!principal.oauthClientId) return { allowed: true, legacyAllowed: false };
  if (isCanonicalMcpResource(principal.oauthResource, expectedOrigin)) {
    return { allowed: true, legacyAllowed: false };
  }
  if (principal.oauthResource) return { allowed: false, legacyAllowed: false };

  const client = await getOAuthClient(db, principal.oauthClientId, expectedOrigin);
  const legacyAllowed = isClaudeMcpOAuthClient(client);
  return { allowed: legacyAllowed, legacyAllowed };
}

export async function handleMcpHttpRequest(params: HandleMcpHttpRequestParams): Promise<Response> {
  const { request, db, cloudflareEnv, waitUntil, tokenLimiter, ipLimiter } = params;
  const transport = params.transport ?? { era: "legacy", protocolVersion: null };
  const startedAt = Date.now();

  async function readBody(principal?: ApiPrincipal): Promise<{ body: string } | { response: Response }> {
    try {
      return {
        body: await readLimitedTextBody(request, undefined, {
          fatalUtf8: transport.era === "modern",
        }),
      };
    } catch (error) {
      if (error instanceof RequestBodyInvalidUtf8Error) {
        const response = jsonResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: the request body is not valid UTF-8" },
        }, error.status);
        return {
          response: observeMcpResponse(params, {
            response,
            startedAt,
            principal,
            errorCode: "jsonrpc_error",
            jsonRpcErrorCode: -32700,
          }),
        };
      }
      if (!(error instanceof RequestBodyTooLargeError)) throw error;
      const response = jsonResponse(
        { error: "request_too_large", message: error.message },
        error.status,
      );
      return {
        response: observeMcpResponse(params, {
          response,
          startedAt,
          principal,
          errorCode: "request_too_large",
        }),
      };
    }
  }

  if (request.method !== "POST") {
    const response = jsonResponse(
      { error: "method_not_allowed", message: "The MCP endpoint accepts POST." },
      405,
    );
    return observeMcpResponse(params, { response, startedAt, errorCode: "method_not_allowed" });
  }

  const rateLimit = await enforceRateLimit({
    authorization: request.headers.get("Authorization"),
    ip: request.headers.get("CF-Connecting-IP"),
    tokenLimiter,
    ipLimiter,
  });
  if (!rateLimit.allowed) {
    const response = rateLimitedResponse(rateLimit.retryAfterSeconds);
    return observeMcpResponse(params, {
      response,
      startedAt,
      errorCode: "rate_limited",
      rateLimitScope: rateLimit.scope,
    });
  }

  let body: string | undefined;
  let parsedMessage: unknown;
  let parsedError: JsonRpcFailure | undefined;
  if (transport.era === "modern") {
    const bodyResult = await readBody();
    if ("response" in bodyResult) return bodyResult.response;
    body = bodyResult.body;
    const parsed = parseJsonRpcLine(body);
    if (!parsed.ok) {
      const response = jsonResponse(parsed.error, 400);
      return observeMcpResponse(params, {
        response,
        startedAt,
        errorCode: "jsonrpc_error",
        jsonRpcErrorCode: parsed.error.error.code,
      });
    }
    const validated = validateModernMcpRequest(request, parsed.value);
    if (!validated.ok) {
      const response = jsonResponse(validated.error, validated.status);
      return observeMcpResponse(params, {
        response,
        startedAt,
        ...mcpJsonRpcTelemetry(parsed.value),
        errorCode: "jsonrpc_error",
        jsonRpcErrorCode: validated.error.error.code,
      });
    }
    parsedMessage = validated.message;
  }

  // No Authorization header at all is a signed-out reader. A header that is there but isn't a working bearer is a
  // broken credential, and gets the challenge below.
  const signedOut = request.headers.get("Authorization") === null;
  let principal: ApiPrincipal | null = null;
  let legacyOAuthResourceAllowed: boolean | undefined;
  // Surface unexpected exceptions in the token check and tool dispatch to PostHog. Without
  // this they become a 503, or a generic JSON-RPC -32603, and leave no
  // record of the original stack in observability.
  const onError = (error: unknown) => {
    console.error("An MCP request threw something Spoonjoy didn't expect", error);
    if (!waitUntil || !cloudflareEnv) return;
    const phConfig = resolvePostHogServerConfig(cloudflareEnv);
    if (!phConfig.enabled) return;
    waitUntil(
      captureException(phConfig, {
        error,
        distinctId: principal?.id ?? "anon",
        route: new URL(request.url).pathname,
        method: request.method,
      }),
    );
  };

  if (!signedOut) {
    let authenticated: ApiPrincipal;
    let resourceAllowed: Awaited<ReturnType<typeof mcpOAuthResourceAllowed>>;
    const expectedOrigin = resolveIssuerOrigin(request.url, cloudflareEnv?.SPOONJOY_BASE_URL);
    try {
      const bearerToken = extractBearerToken(request);
      if (!bearerToken) {
        const response = authChallengeResponse(request, cloudflareEnv);
        return observeMcpResponse(params, {
          response,
          startedAt,
          errorCode: "authentication_required",
          resourceMetadataUrl: authChallengeMetadataUrl(request, cloudflareEnv),
        });
      }
      authenticated = await authenticateApiToken(db, bearerToken, expectedOrigin, { waitUntil });
      resourceAllowed = await mcpOAuthResourceAllowed(db, authenticated, expectedOrigin);
    } catch (error) {
      if (!(error instanceof ApiAuthError)) {
        // Our own check failed, which says nothing about the token. A 401 would make the client
        // drop a good connection, so ask it to send the request again.
        onError(error);
        const response = noStore(jsonResponse({ error: D1_WRITE_UNAVAILABLE_CODE, message: AUTH_CHECK_FAILED_MESSAGE }, 503));
        response.headers.set("Retry-After", String(D1_WRITE_RETRY_AFTER_SECONDS));
        return observeMcpResponse(params, { response, startedAt, errorCode: D1_WRITE_UNAVAILABLE_CODE });
      }
      const response = authChallengeResponse(request, cloudflareEnv);
      return observeMcpResponse(params, {
        response,
        startedAt,
        errorCode: error.status === 400 ? "malformed_authorization" : "invalid_token",
        resourceMetadataUrl: authChallengeMetadataUrl(request, cloudflareEnv),
      });
    }
    if (!resourceAllowed.allowed) {
      const response = jsonResponse(
        { error: "invalid_token", message: "OAuth access token is not audience-bound to this MCP resource." },
        403,
      );
      return observeMcpResponse(params, {
        response,
        startedAt,
        principal: authenticated,
        errorCode: "invalid_token",
      });
    }
    principal = authenticated;
    legacyOAuthResourceAllowed = resourceAllowed.legacyAllowed;
  }

  let retryAfterSeconds: number | null = null;
  const router: JsonRpcToolRouter = {
    listTools() {
      return { tools: listSpoonjoyMcpTools() };
    },
    async callTool(name, args) {
      const refused = refuseSpoonjoyMcpTool(name);
      if (refused) return refused;
      const context = buildSpoonjoyApiContext({ db, principal, cloudflareEnv, waitUntil, request });
      try {
        // Cloudflare stops a request's work when its caller disconnects. Stopped between taking an idempotencyKey and
        // writing, a tool would leave the key taken and every resend told "in progress", so waitUntil holds the call.
        const call = callSpoonjoyMcpTool(name, args, context);
        waitUntil?.(call.catch(() => undefined));
        const text = await call;
        return { content: [{ type: "text", text }] };
      } catch (error) {
        if (isCookbookMembershipCutoverToolError(name, error)) {
          retryAfterSeconds = PRODUCT_ACTIVATION_RETRY_AFTER_SECONDS;
          throw new JsonRpcError(
            PRODUCT_ACTIVATION_PENDING_JSON_RPC_CODE,
            PRODUCT_ACTIVATION_PENDING_MESSAGE,
            {
              code: PRODUCT_ACTIVATION_PENDING_CODE,
              retryable: true,
              retryAfterSeconds: PRODUCT_ACTIVATION_RETRY_AFTER_SECONDS,
            },
          );
        }
        if (isSpoonjoyOperationRetryableAfterD1Error(name, error)) {
          // D1 was briefly unavailable, and calling the tool again cannot apply a write twice.
          // Tell the agent to call it again in a moment, as a retryable error.
          retryAfterSeconds = D1_WRITE_RETRY_AFTER_SECONDS;
          throw new JsonRpcError(
            TEMPORARILY_UNAVAILABLE_JSON_RPC_CODE,
            D1_WRITE_UNAVAILABLE_MESSAGE,
            {
              code: D1_WRITE_UNAVAILABLE_CODE,
              status: 503,
              retryable: true,
              retryAfterSeconds: D1_WRITE_RETRY_AFTER_SECONDS,
            },
          );
        }
        throw error;
      }
    },
  };

  if (body === undefined) {
    const bodyResult = await readBody(principal ?? undefined);
    if ("response" in bodyResult) return bodyResult.response;
    body = bodyResult.body;
    const parsed = parseJsonRpcLine(body);
    if (parsed.ok) parsedMessage = parsed.value;
    else parsedError = parsed.error;
  }
  const jsonRpcTelemetry = mcpJsonRpcTelemetry(parsedMessage);
  // A name that is no tool goes on to the router, which says so: asking for sign-in would send the agent the wrong way.
  if (!principal && jsonRpcTelemetry.toolName && !MCP_SIGNED_OUT_TOOLS.has(jsonRpcTelemetry.toolName)) {
    return observeMcpResponse(params, {
      response: noStore(authChallengeResponse(request, cloudflareEnv, signedOutRefusal(jsonRpcTelemetry.toolName))),
      startedAt,
      ...jsonRpcTelemetry,
      errorCode: "authentication_required",
      resourceMetadataUrl: authChallengeMetadataUrl(request, cloudflareEnv),
    });
  }
  if (jsonRpcTelemetry.toolName && principal) {
    const missingScopes = missingToolScopes(jsonRpcTelemetry.toolName, principal.scopes);
    if (missingScopes.length) {
      return observeMcpResponse(params, {
        response: insufficientScopeResponse(request, cloudflareEnv, jsonRpcTelemetry.toolName, missingScopes, Boolean(principal.oauthClientId)),
        startedAt,
        principal,
        legacyOAuthResourceAllowed,
        ...jsonRpcTelemetry,
        errorCode: "insufficient_scope",
      });
    }
  }
  const response = parsedError ?? await handleJsonRpcMessage(
    parsedMessage,
    router,
    {
      onError,
      era: transport.era,
      protocolVersion: transport.era === "legacy" ? MCP_LEGACY_VERSION : transport.protocolVersion,
    },
  );

  // Notifications (no id) produce no JSON-RPC response — ack with 202.
  if (response === null) {
    return observeMcpResponse(params, {
      response: principal ? new Response(null, { status: 202 }) : noStore(new Response(null, { status: 202 })),
      startedAt,
      principal,
      legacyOAuthResourceAllowed,
      ...jsonRpcTelemetry,
      notification: true,
    });
  }

  const httpStatus = transport.era === "modern" && jsonRpcErrorCode(response) === -32601 ? 404 : 200;
  const httpResponse = jsonResponse(response, httpStatus);
  if (retryAfterSeconds !== null) {
    httpResponse.headers.set("Retry-After", String(retryAfterSeconds));
    httpResponse.headers.set("Cache-Control", "private, no-store");
  }
  if (!principal) noStore(httpResponse);
  if (!isJsonRpcSuccessResponse(response)) {
    return observeMcpResponse(params, {
      response: httpResponse,
      startedAt,
      principal,
      legacyOAuthResourceAllowed,
      ...jsonRpcTelemetry,
      errorCode: "jsonrpc_error",
      jsonRpcErrorCode: jsonRpcErrorCode(response),
    });
  }
  return observeMcpResponse(params, {
    response: httpResponse,
    startedAt,
    principal,
    legacyOAuthResourceAllowed,
    ...jsonRpcTelemetry,
  });
}
