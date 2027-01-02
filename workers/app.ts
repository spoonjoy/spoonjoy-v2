import { createRequestHandler } from "react-router";
import * as serverBuild from "virtual:react-router/server-build";
import { applyServerAi } from "../app/lib/server-ai.server";
import { canonicalizeRequestUrlForHost } from "../app/lib/canonical-host.server";
import { ApiAuthError, authenticateApiRequest } from "../app/lib/api-auth.server";
import { d1Binding } from "../app/lib/d1-read.server";
import { D1_ANSWER_WITHIN_MS, d1RouteLabel, staticRouteSegments, withTransientD1Retry } from "../app/lib/d1-transient-retry.server";
import { runWithD1WriteRetryReporter } from "../app/lib/d1-write-retry.server";
import { qaErrorLogsEnabled } from "../app/lib/qa-error-logs.server";
import { isolateColoReport, isolateRequestReport } from "../app/lib/slow-call.server";
import { getDb } from "../app/lib/db.server";
import { tellAndroidList } from "../app/lib/android-launch.server";
import { SPOONJOY_APP } from "../app/lib/app-store";
import type { ListDatabase } from "get-the-app";
import { jobRegistry, renewUsageCountsOff, type Jobs } from "../app/domains/platform";
import { deleteUnusedAppAttestKeys } from "../app/lib/app-attest.server";
import { deleteExpiredIdempotencyKeys } from "../app/lib/api-idempotency.server";
import { cloudflarePlatform, consumeJobBatch, d1JobKeys, expireDoneJobKeys, jobKeysDatabase, queueJobs, replayJobMessages } from "../app/domains/platform/index.server";
import { classifyMcpTransportRequest } from "../app/lib/mcp/http-mcp-protocol.server";
import { handleMcpRouteRequest } from "../app/lib/mcp/http-mcp-route.server";
import { resolveIssuerOrigin } from "../app/lib/oauth-metadata.server";
import { oauthCorsPreflightResponse } from "../app/lib/oauth-cors.server";
import { canSendAccountEmail } from "../app/lib/transactional-email.server";
import { defaultPhotoCache, deliverPhoto, photoKeyFromPath } from "../app/lib/photo-delivery.server";
import { isServablePhotoKey, runScheduledPhotoSweep } from "../app/lib/photo-lifecycle.server";
import { MOVE_IN_JOB, MOVE_IN_MAIL, MOVE_IN_WATCH, moveInEnv, moveInJobHandler, moveInMailHandler, moveInWatchHandler, runScheduledMoveInSweep } from "../app/domains/move-in";
import { serveReleaseAssetFallback } from "../app/lib/release-assets.server";
import { generateNonce, withSecurityHeaders } from "../app/lib/security-headers.server";
import {
  captureException,
  resolvePostHogServerConfig,
} from "../app/lib/analytics-server";

import { handleCookSessionProtocolRequest, type CookProtocolOperation } from "./cook-session-api";

export { CookSession } from "./cook-session";

declare global {
  interface CloudflareEnvironment extends Env {}
}

// The server build (every route module, React's server renderer and their libraries) is a
// static import, so it is evaluated while the Worker starts up rather than inside the first
// request an isolate serves. Cloudflare runs startup outside any request, so a cold
// isolate's first request no longer spends its CPU limit evaluating the whole build.
const requestHandler = createRequestHandler(serverBuild, import.meta.env.MODE);

const COOK_SESSION_PREFIX = "/api/cook-sessions";
// The route paths' fixed words, so a transient D1 error's log line names its route without a slug or id.
const ROUTE_SEGMENTS = staticRouteSegments(serverBuild.routes, COOK_SESSION_PREFIX.split("/"));
const COOK_SESSION_BOOTSTRAP_PATH = "/.well-known/spoonjoy-cook-session-bootstrap";
const ACCOUNT_DELETE_INTENT_RESOURCE = "urn:spoonjoy:account-delete-intent:v1";

interface CookRouteRequirement {
  ownerDelete?: boolean;
  /** Set for the protocol-v1 operations this release implements; every other route stays 503. */
  operation?: CookProtocolOperation;
  originRequired: boolean;
  scope: "account:write" | "kitchen:read" | "kitchen:write";
}

function cookErrorResponse(
  status: number,
  code: string,
  message: string,
  retryable = false,
) {
  return Response.json({ error: { code, message, retryable } }, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function cookProtocolUnavailableResponse() {
  const response = cookErrorResponse(
    503,
    "cook_session_protocol_unavailable",
    "Cook session protocol is temporarily unavailable.",
    true,
  );
  response.headers.set("Retry-After", "1");
  return response;
}

function configuredCookSessionOrigin(env: CloudflareEnvironment): string | null {
  if (!env.SPOONJOY_BASE_URL) return null;
  try {
    const url = new URL(env.SPOONJOY_BASE_URL);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function requestHasQueryComponent(request: Request): boolean {
  return request.url.includes("?");
}

async function requestHasBodyBytes(request: Request): Promise<boolean> {
  if (!request.body) return false;

  const reader = request.body.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      if (chunk.value.byteLength > 0) {
        try {
          await reader.cancel();
        } catch {
          // Payload validation has already failed; cancellation is cleanup only.
        }
        return true;
      }
    }
  } catch {
    // An unreadable stream cannot satisfy the required empty-body contract.
    return true;
  } finally {
    reader.releaseLock();
  }
}

function classifyCookRoute(request: Request, url: URL): CookRouteRequirement | null {
  if (requestHasQueryComponent(request)) return null;
  if (request.method === "DELETE" && url.pathname === COOK_SESSION_PREFIX) {
    return { scope: "account:write", originRequired: true, ownerDelete: true };
  }
  if (request.method === "GET" && url.pathname === COOK_SESSION_PREFIX) {
    return { scope: "kitchen:read", originRequired: false };
  }

  const recipePath = `${COOK_SESSION_PREFIX}/[^/]+`;
  if (request.method === "GET" && new RegExp(`^${recipePath}$`).test(url.pathname)) {
    return { scope: "kitchen:read", originRequired: false, operation: "detail" };
  }
  if (request.method === "GET" && new RegExp(`^${recipePath}/socket$`).test(url.pathname)) {
    return { scope: "kitchen:read", originRequired: true };
  }
  if (request.method === "PATCH" && new RegExp(`^${recipePath}$`).test(url.pathname)) {
    return { scope: "kitchen:write", originRequired: true, operation: "patch" };
  }
  if (request.method === "DELETE" && new RegExp(`^${recipePath}$`).test(url.pathname)) {
    return { scope: "kitchen:write", originRequired: true };
  }
  if (request.method === "POST" && new RegExp(`^${recipePath}/start$`).test(url.pathname)) {
    return { scope: "kitchen:write", originRequired: true, operation: "start" };
  }
  if (
    request.method === "POST" &&
    new RegExp(`^${recipePath}/(?:complete|abandon|restart)$`).test(url.pathname)
  ) {
    return { scope: "kitchen:write", originRequired: true };
  }
  return null;
}

async function handleCookSessionRequest(
  request: Request,
  env: CloudflareEnvironment,
): Promise<Response> {
  const url = new URL(request.url);
  const isOwnerDelete = request.method === "DELETE" && url.pathname === COOK_SESSION_PREFIX;
  if (isOwnerDelete && requestHasQueryComponent(request)) {
    return cookErrorResponse(400, "invalid_request", "Cook session request is invalid.");
  }
  const requirement = classifyCookRoute(request, url);
  if (!requirement) return new Response(null, { status: 404 });

  try {
    // A browser session is checked on D1; only a bearer token builds a Prisma client.
    const principal = await authenticateApiRequest(
      () => getDb({ DB: env.DB as D1Database }),
      request,
      env,
      { d1: d1Binding(env.DB) },
    );
    if (!principal) {
      return cookErrorResponse(401, "authentication_required", "Authentication required.");
    }
    if (
      requirement.ownerDelete
        ? principal.source !== "bearer" ||
          !principal.credentialId ||
          !principal.scopes.includes(requirement.scope) ||
          principal.oauthResource !== ACCOUNT_DELETE_INTENT_RESOURCE
        : principal.source === "bearer" && !principal.scopes.includes(requirement.scope)
    ) {
      return cookErrorResponse(
        403,
        "insufficient_scope",
        "This credential does not include the required cook-session scope.",
      );
    }
    const configuredOrigin = requirement.originRequired
      ? configuredCookSessionOrigin(env)
      : null;
    if (
      requirement.originRequired &&
      (!configuredOrigin || request.headers.get("Origin") !== configuredOrigin)
    ) {
      return cookErrorResponse(403, "origin_forbidden", "Request origin is not allowed.");
    }
    if (requirement.ownerDelete && await requestHasBodyBytes(request)) {
      return cookErrorResponse(400, "invalid_request", "Cook session request is invalid.");
    }
    // Protocol v1 is switched on per environment through COOK_SESSION_PROTOCOL; QA and
    // production both set it (see docs/deployment.md).
    if (requirement.operation && env.COOK_SESSION_PROTOCOL === "v1") {
      return await handleCookSessionProtocolRequest(request, env, principal.id, requirement.operation, {
        // Browser (cookie) callers must name their user; see COOK_EXPECTED_USER_HEADER.
        requireExpectedUser: principal.source === "session",
      });
    }
    return cookProtocolUnavailableResponse();
  } catch (error) {
    if (!(error instanceof ApiAuthError)) throw error;
    if (error.status === 400) {
      return cookErrorResponse(400, "invalid_request", "Authentication request is invalid.");
    }
    return cookErrorResponse(401, "authentication_required", "Authentication required.");
  }
}

async function handleCookSessionBootstrapRequest(
  request: Request,
  env: CloudflareEnvironment,
): Promise<Response> {
  const url = new URL(request.url);
  const workerVersionId = env.CF_VERSION_METADATA?.id;
  const connectingIp = request.headers.get("CF-Connecting-IP");
  const contentLength = request.headers.get("Content-Length");
  if (
    url.pathname !== COOK_SESSION_BOOTSTRAP_PATH ||
    url.search ||
    request.method !== "POST" ||
    env.COOK_SESSION_BOOTSTRAP_MODE !== "1" ||
    !workerVersionId ||
    !env.COOK_SESSIONS ||
    (request.body !== null && contentLength !== "0") ||
    request.headers.has("Content-Type") ||
    request.headers.has("Transfer-Encoding") ||
    ![null, "0"].includes(contentLength) ||
    !connectingIp ||
    !env.AUTH_IP_RATE_LIMITER
  ) {
    return new Response(null, { status: 404 });
  }
  const rateLimit = await env.AUTH_IP_RATE_LIMITER.limit({
    key: `cook-session-bootstrap:${connectingIp}`,
  });
  if (!rateLimit.success) return new Response(null, { status: 404 });

  const objectId = env.COOK_SESSIONS.idFromName(`bootstrap:${workerVersionId}`);
  const response = await env.COOK_SESSIONS.get(objectId).fetch(new Request(
    "https://cook-session.internal/__bootstrap/probe",
    {
      method: "POST",
      headers: { "X-Spoonjoy-Internal-Probe": "1" },
      body: new TextEncoder().encode('{"version":1}'),
    },
  ));
  const payload = await response.json() as Record<string, unknown>;
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  return Response.json({ ...payload, workerVersionId }, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The scheduled event a self-hosted server sends itself when it starts; Cloudflare never sends it. */
const SELF_HOST_BOOT_EVENT = "self-host:boot";

function finalizeResponse(
  request: Request,
  response: Response,
  env: CloudflareEnvironment,
  nonce?: string,
): Response {
  const finalized = withSecurityHeaders(response, nonce, env, request.url);
  const workerVersionId = env.CF_VERSION_METADATA?.id;
  if (workerVersionId) {
    finalized.headers.set("X-Spoonjoy-Worker-Version", workerVersionId);
  }
  return finalized;
}

async function handleFetch(request: Request, env: CloudflareEnvironment, ctx: ExecutionContext): Promise<Response> {
  const oauthPreflight = oauthCorsPreflightResponse(request);
  if (oauthPreflight) {
    return finalizeResponse(request, oauthPreflight, env);
  }

  const canonicalUrl =
    canonicalizeRequestUrlForHost(request.url, request.headers.get("X-Forwarded-Host")) ??
    canonicalizeRequestUrlForHost(request.url, request.headers.get("Host"));

  if (canonicalUrl) {
    return finalizeResponse(request, Response.redirect(canonicalUrl.toString(), 308), env);
  }

  try {
    const url = new URL(request.url);
    if (url.pathname.startsWith(COOK_SESSION_BOOTSTRAP_PATH)) {
      return finalizeResponse(request, await handleCookSessionBootstrapRequest(request, env), env);
    }
    if (url.pathname.startsWith(COOK_SESSION_PREFIX)) {
      return finalizeResponse(request, await handleCookSessionRequest(request, env), env);
    }
    // Photos skip React Router: a list screen asks for dozens at once, and each one only needs R2
    // or the edge cache.
    const photoKey = request.method === "GET" || request.method === "HEAD" ? photoKeyFromPath(url.pathname) : null;
    // Quarantined photos (moved there by the photo sweep) are never served.
    if (photoKey && !isServablePhotoKey(photoKey)) {
      return finalizeResponse(request, new Response("Not Found", { status: 404 }), env);
    }
    if (photoKey && env.PHOTOS) {
      const response = await deliverPhoto({
        request,
        key: photoKey,
        bucket: env.PHOTOS,
        cache: defaultPhotoCache(),
        waitUntil: (promise) => ctx.waitUntil(promise),
      });
      return finalizeResponse(request, response, env);
    }

    // React Router would render the guide page around the loader's refusal, so a client gets the refusal from here.
    if (request.method !== "POST" && url.pathname === "/mcp") {
      const decision = classifyMcpTransportRequest(request, {
        canonicalOrigin: resolveIssuerOrigin(request.url, env.SPOONJOY_BASE_URL),
      });
      if (decision.kind === "response") return finalizeResponse(request, decision.response, env);
    }
    if (request.method === "POST" && url.pathname === "/mcp") {
      const response = await handleMcpRouteRequest(request, {
        cloudflare: { env, ctx },
      });
      return finalizeResponse(request, response, env);
    }

    // Static assets already served the current build; a hashed asset that reaches the Worker
    // belongs to an earlier release, so serve it from the release archive before the 404 page.
    const archivedAsset = await serveReleaseAssetFallback(request, env.PHOTOS);
    if (archivedAsset) {
      return finalizeResponse(request, archivedAsset, env);
    }

    // One nonce per request: it must appear identically in the selected CSP
    // header (below) and in the SSR shell's inline <script> nonces,
    // threaded via loadContext → entry.server → NonceContext.
    const nonce = generateNonce();
    const response = await requestHandler(request, {
      cloudflare: { env, ctx, timeZone: (request as Request & { cf?: { timezone?: string } }).cf?.timezone },
      nonce,
    });
    const page = finalizeResponse(request, response, env, nonce);
    renewUsageCountsOff(request, page);
    return page;
  } catch (error) {
    // Outer catch: errors that escaped React Router's onError (e.g. thrown
    // before the response stream started, or from a non-route boundary).
    const postHogConfig = resolvePostHogServerConfig(env);
    if (postHogConfig.enabled) {
      ctx.waitUntil(
        captureException(postHogConfig, {
          error,
          distinctId: "server",
          route: new URL(request.url).pathname,
          method: request.method,
        }),
      );
    }
    throw error;
  }
}

// Each context's job kinds register their handlers here, with the bindings they need, for each batch.
function jobHandlers(env: CloudflareEnvironment, jobs: Jobs) {
  const registry = jobRegistry();
  const moveIn = moveInEnv(env);
  if (moveIn) {
    registry.on(MOVE_IN_JOB, moveInJobHandler(moveIn, jobs));
    registry.on(MOVE_IN_WATCH, moveInWatchHandler(moveIn, jobs));
    registry.on(MOVE_IN_MAIL, moveInMailHandler(moveIn, { email: cloudflarePlatform(env).email, canMail: canSendAccountEmail(env) }));
  }
  return registry;
}

export default {
  async fetch(request, rawEnv, ctx) {
    // A per-run QA Worker logs which isolate served each request, and, once per isolate, where it
    // runs, so the Journeys tail summary can line cold isolates and Smart Placement moves up with
    // requests that stalled.
    if (qaErrorLogsEnabled(rawEnv)) {
      const report = isolateRequestReport(request);
      console.log(JSON.stringify(report));
      if (report.request === 1) {
        ctx.waitUntil(isolateColoReport(report.isolate).then((where) => console.log(JSON.stringify(where))));
      }
    }
    // A self-hosted server's admin may have picked its AI on Server settings (server-ai.server.ts).
    const env = withTransientD1Retry(await applyServerAi(rawEnv), { route: d1RouteLabel(new URL(request.url).pathname, ROUTE_SEGMENTS), answerWithinMs: D1_ANSWER_WITHIN_MS });
    // A per-run QA Worker logs each write retry for the Journeys tail summary.
    return runWithD1WriteRetryReporter(rawEnv, () => handleFetch(request, env, ctx));
  },

  // The cron trigger in wrangler.json. The photo sweep runs in PHOTO_SWEEP_MODE, which is a dry
  // run unless that setting is exactly "apply" (see app/lib/photo-lifecycle.server.ts). Old job keys
  // are expired alongside it.
  async scheduled(controller, rawEnv, ctx) {
    // A self-hosted server that just started (self-host/server.mjs) sends again the jobs its in-memory queue lost.
    if (controller.cron === SELF_HOST_BOOT_EVENT) {
      const env = withTransientD1Retry(rawEnv);
      const db = jobKeysDatabase(env.DB);
      if (db && env.JOBS) await replayJobMessages(db, env.JOBS);
      return;
    }
    const aiEnv = await applyServerAi(rawEnv);
    // Each sweep wraps D1 for retries on its own, so one sweep's stalled reads never use up another's re-sends.
    const scheduled = { route: "scheduled" };
    ctx.waitUntil(runScheduledPhotoSweep(withTransientD1Retry(aiEnv, scheduled)));
    const moveInEnvironment = withTransientD1Retry(aiEnv, scheduled);
    ctx.waitUntil(runScheduledMoveInSweep(moveInEnvironment, new Date(), cloudflarePlatform(moveInEnvironment).jobs));
    const env = withTransientD1Retry(aiEnv, scheduled);
    // Done job keys older than JOB_KEY_KEPT_DAYS are forgotten, so the table doesn't grow without end;
    // a sweep that fails is reported, and the next one catches up.
    const jobKeys = jobKeysDatabase(env.DB);
    if (jobKeys) {
      ctx.waitUntil(
        expireDoneJobKeys(jobKeys).catch((error: unknown) =>
          captureException(resolvePostHogServerConfig(env), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "job-keys" } }),
        ),
      );
      // So are the keys of API changes past the time they were kept for, which hold what those changes answered.
      ctx.waitUntil(
        deleteExpiredIdempotencyKeys(jobKeys).catch((error: unknown) =>
          captureException(resolvePostHogServerConfig(env), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "idempotency-keys" } }),
        ),
      );
      // And the App Attest keys no sign-in has used for 90 days, as the privacy page promises.
      ctx.waitUntil(
        getDb({ DB: env.DB as D1Database }).then(deleteUnusedAppAttestKeys).catch((error: unknown) =>
          captureException(resolvePostHogServerConfig(env), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "app-attest-keys" } }),
        ),
      );
      // Once the Android app is out, the people waiting for it hear, 40 a run.
      ctx.waitUntil(
        getDb({ DB: env.DB as D1Database })
          .then((db) => tellAndroidList(env.DB as unknown as ListDatabase, db, env, SPOONJOY_APP))
          .catch((error: unknown) =>
            captureException(resolvePostHogServerConfig(env), { error, distinctId: "platform-jobs", route: "scheduled", extras: { sweep: "android-list" } }),
          ),
      );
    }
  },

  // Platform jobs on the JOBS queue (app/domains/platform/ports/jobs.ts); a job that runs out of
  // attempts is reported, and its key freed to be enqueued again.
  async queue(batch: MessageBatch<unknown>, rawEnv: CloudflareEnvironment) {
    const env = withTransientD1Retry(rawEnv, { route: "queue" });
    const db = jobKeysDatabase(env.DB);
    if (!db) throw new Error("Platform jobs need the DB binding for their keys.");
    const keys = d1JobKeys(db);
    await consumeJobBatch(batch, jobHandlers(env, queueJobs(env.JOBS, keys)), keys, {
      onFailed: (message, error) =>
        captureException(resolvePostHogServerConfig(env), { error, distinctId: "platform-jobs", route: "queue", extras: { type: message.type } }),
    });
  },
} satisfies ExportedHandler<CloudflareEnvironment>;
