/**
 * Shared request-handling helpers for the Spoonjoy operation layer.
 *
 * Both the REST surface (`app/routes/api.$.ts`) and the MCP surfaces (stdio
 * bridge, HTTP `/mcp` connector) authenticate the same way and build the
 * same operation context. This module is the single source of truth for:
 *
 * - which operations are public bootstrap ops (no auth required),
 * - resolving the principal from a request (allowing invalid tokens on
 *   bootstrap ops), and
 * - assembling a `SpoonjoyApiContext` from the Cloudflare env.
 */

import type { PrismaClient as PrismaClientType } from "@prisma/client";
import {
  ApiAuthError,
  authenticateApiRequest,
  type ApiPrincipal,
} from "~/lib/api-auth.server";
import type { SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import type { ImageGenEnv } from "~/lib/image-gen.server";

/**
 * Operations callable without authentication. These are the discovery /
 * health / delegated-auth-bootstrap ops; everything else requires a
 * principal (enforced inside the operation layer).
 */
export const PUBLIC_BOOTSTRAP_OPERATIONS: ReadonlySet<string> = new Set([
  "health",
  "auth_status",
  "start_agent_connection",
  "poll_agent_connection",
]);

/**
 * Authenticate a request for a given operation. Returns the principal, or
 * `null` when no credentials are present. If a bearer token is present but
 * invalid, the 401 is swallowed (returns `null`) only for public bootstrap
 * operations; otherwise it is rethrown so protected ops fail closed.
 */
export async function resolveApiPrincipal(
  db: PrismaClientType,
  request: Request,
  env: { SESSION_SECRET?: string } | null | undefined,
  operation: string,
): Promise<ApiPrincipal | null> {
  try {
    return await authenticateApiRequest(db, request, env);
  } catch (error) {
    if (
      error instanceof ApiAuthError &&
      error.status === 401 &&
      PUBLIC_BOOTSTRAP_OPERATIONS.has(operation)
    ) {
      return null;
    }
    throw error;
  }
}

interface CloudflareEnvLike extends ImageGenEnv {
  GEMINI_TEXT_MODEL?: string;
  DB?: unknown;
  SPOONJOY_BASE_URL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PHOTOS?: R2Bucket;
  SESSION_SECRET?: string;
  NODE_ENV?: string;
  POSTHOG_KEY?: string;
  POSTHOG_HOST?: string;
  POSTHOG_DISABLED?: string;
  SPOONJOY_FLAGS?: string;
  SPOONJOY_FLAG_USERS?: string;
  COOK_SESSIONS?: unknown;
  COOK_SESSION_PROTOCOL?: string;
}

/**
 * Assemble the operation context shared by REST + MCP. Owner-email fallback
 * is always disabled here: callers act only as their authenticated principal.
 */
export function buildSpoonjoyApiContext(params: {
  db: PrismaClientType;
  principal: ApiPrincipal | null;
  cloudflareEnv: CloudflareEnvLike | null | undefined;
  waitUntil?: (promise: Promise<unknown>) => void;
  request?: Request | null;
}): SpoonjoyApiContext {
  const { db, principal, cloudflareEnv, waitUntil } = params;
  return {
    db,
    principal,
    requester: params.request ? requestNetworkDetails(params.request) : null,
    allowOwnerEmailFallback: false,
    waitUntil,
    env: cloudflareEnv
      ? {
          DB: cloudflareEnv.DB,
          OPENAI_API_KEY: cloudflareEnv.OPENAI_API_KEY,
          GOOGLE_API_KEY: cloudflareEnv.GOOGLE_API_KEY,
          GEMINI_API_KEY: cloudflareEnv.GEMINI_API_KEY,
          GEMINI_TEXT_MODEL: cloudflareEnv.GEMINI_TEXT_MODEL,
          GEMINI_IMAGE_MODEL: cloudflareEnv.GEMINI_IMAGE_MODEL,
          GEMINI_IMAGE_TIMEOUT_MS: cloudflareEnv.GEMINI_IMAGE_TIMEOUT_MS,
          IMAGE_PROVIDER_PRIMARY: cloudflareEnv.IMAGE_PROVIDER_PRIMARY,
          IMAGE_PROVIDER_FALLBACKS: cloudflareEnv.IMAGE_PROVIDER_FALLBACKS,
          SPOONJOY_BASE_URL: cloudflareEnv.SPOONJOY_BASE_URL,
          // Signs photo upload links (start_photo_upload).
          SESSION_SECRET: cloudflareEnv.SESSION_SECRET,
          NODE_ENV: cloudflareEnv.NODE_ENV,
          VAPID_PUBLIC_KEY: cloudflareEnv.VAPID_PUBLIC_KEY,
          VAPID_PRIVATE_KEY: cloudflareEnv.VAPID_PRIVATE_KEY,
          VAPID_SUBJECT: cloudflareEnv.VAPID_SUBJECT,
          POSTHOG_KEY: cloudflareEnv.POSTHOG_KEY,
          POSTHOG_HOST: cloudflareEnv.POSTHOG_HOST,
          POSTHOG_DISABLED: cloudflareEnv.POSTHOG_DISABLED,
          // Feature flags, which gate tools such as the meal planner's.
          SPOONJOY_FLAGS: cloudflareEnv.SPOONJOY_FLAGS,
          SPOONJOY_FLAG_USERS: cloudflareEnv.SPOONJOY_FLAG_USERS,
          // Where cook progress is kept (get_cook_progress, update_cook_progress).
          COOK_SESSIONS: cloudflareEnv.COOK_SESSIONS,
          COOK_SESSION_PROTOCOL: cloudflareEnv.COOK_SESSION_PROTOCOL,
        }
      : null,
    bucket: cloudflareEnv?.PHOTOS ?? undefined,
  };
}

/**
 * The caller's IP, user agent and country as Cloudflare reports them, for showing to a chef on the
 * agent connection approval page. These describe the network, not a verified identity.
 */
export function requestNetworkDetails(request: Request): { ip: string | null; userAgent: string | null; country: string | null } {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  const cfCountry = typeof cf?.country === "string" ? cf.country : null;
  return {
    ip: request.headers.get("CF-Connecting-IP"),
    userAgent: request.headers.get("User-Agent"),
    country: cfCountry ?? request.headers.get("CF-IPCountry"),
  };
}
