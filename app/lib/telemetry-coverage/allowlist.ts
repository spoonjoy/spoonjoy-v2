/**
 * Ratchet allowlist: catch-bearing server files that are KNOWN to have no
 * telemetry call today and are accepted as current gaps.
 *
 * This is the heart of the "no-new-gap" ratchet. Every entry here keeps the
 * gate GREEN on day one while still blocking any NEW catch-bearing server file
 * that ships without telemetry (and without a deliberate allowlist entry).
 *
 * Each entry carries a category + reason so the gap report is honest:
 *
 *   - "swallow"    — the catch is an intentional swallow with a documented
 *                    reason (parse fallback, best-effort cleanup, optional
 *                    feature). No user-facing failure is hidden; no telemetry
 *                    is needed. Lowest backfill priority.
 *   - "rethrow"    — the catch only re-throws / recovers a race and surfaces
 *                    the error to an instrumented caller. No silent path.
 *   - "expected-4xx" — the catch maps to an expected client error (validation,
 *                    not-found, auth-rejected) handled by the caller. No
 *                    exception capture warranted.
 *   - "non-request" — module is not on a user-facing request path (stdio MCP
 *                    transport, build/codegen helper, dev-only fallback).
 *   - "delegated"  — the catch IS instrumented, but the capture happens in a
 *                    shared helper the file delegates to (so no telemetry call
 *                    appears in the file itself). Not a real gap; allowlisted
 *                    so the file ratchet does not false-positive.
 *   - "backfill"   — a genuine user-facing server error path that SHOULD emit
 *                    telemetry but does not yet. Tracked here for a follow-up
 *                    instrumentation PR (see docs/telemetry-coverage.md).
 *   - "llm-owned"  — owned by the parallel LLM-telemetry workstream; left to
 *                    that PR to instrument. Do not touch here.
 *
 * To CLOSE a gap: instrument the file, then DELETE its entry here. The ratchet
 * fails if an allowlisted file becomes instrumented but its entry lingers
 * (stale allowlist), so backfill cannot silently rot the list.
 */

export type GapCategory =
  | "swallow"
  | "rethrow"
  | "expected-4xx"
  | "non-request"
  | "delegated"
  | "backfill"
  | "llm-owned";

export interface AllowlistEntry {
  /** Repo-relative path (POSIX separators), as produced by the audit. */
  file: string;
  category: GapCategory;
  reason: string;
}

export const TELEMETRY_GAP_ALLOWLIST: AllowlistEntry[] = [
  // --- intentional swallows / parse fallbacks (no user-facing failure) ---
  {
    file: "app/lib/qa-error-logs.server.ts",
    category: "swallow",
    reason:
      "describeValue falls back to String(value) when JSON.stringify throws on a non-Error thrown value; the line it builds is itself the per-run QA error log, written beside handleError's PostHog capture.",
  },
  {
    file: "app/lib/pending-apple-link.server.ts",
    category: "swallow",
    reason:
      "Linking a pending Apple ID runs after a sign-in that already succeeded, so a database failure there is logged as a structured apple.pending_link warning and returns outcome \"error\" instead of failing the sign-in; the row is put back best-effort so a retry can still link.",
  },
  {
    file: "app/lib/photo-upload-link.server.ts",
    category: "swallow",
    reason:
      "Clearing expired photo uploads is housekeeping beside start_photo_upload, so its failure is a structured photo_upload.prune_failed warning and the next start or the photo sweep clears them; the other catches put an upload back and rethrow, and the PUT route and the API door capture what they rethrow.",
  },
  {
    file: "app/lib/db.server.ts",
    category: "swallow",
    reason:
      "Dev/test platform-proxy bind failure falls back to a local SQLite db; restricted sandboxes legitimately cannot bind loopback ports.",
  },
  {
    file: "app/lib/photo-delivery.server.ts",
    category: "swallow",
    reason:
      "A /photos/ path that is not valid percent-encoding is answered as not found, and a failed edge-cache write is skipped because the photo was already served from R2.",
  },
  {
    file: "app/lib/recipe-import-jsonld.server.ts",
    category: "swallow",
    reason:
      "Pure JSON-LD parser. Malformed <script> blocks are skipped so import can fall through to the next extractor; the orchestrator owns failure telemetry.",
  },
  {
    file: "app/lib/recipe-image-assignment.server.ts",
    category: "swallow",
    reason:
      "Best-effort cover assignment fallback; failure leaves the recipe without an auto-assigned cover, which is a non-fatal degraded state.",
  },
  {
    file: "app/lib/saved-recipe-cutover.server.ts",
    category: "swallow",
    reason:
      "Cycle-safe error recognizer treats a throwing adapter-wrapper getter as an absent field; recognized cutover errors and all non-matches still return to the instrumented request boundary.",
  },
  {
    file: "app/lib/api-auth.server.ts",
    category: "swallow",
    reason:
      "Both catches guard the advisory lastUsedAt write after the token is already authenticated: the awaited branch swallows only P2025 (credential deleted between read and write) and rethrows everything else, and the waitUntil branch logs a failed best-effort background write. No user-facing failure is hidden.",
  },
  {
    file: "app/lib/recipe-cover-stuck.server.ts",
    category: "swallow",
    reason:
      "Catch only answers the covers as they are when settling stuck generations finds the database briefly unavailable (a D1 write that ran out of retries, or a transient D1 error); settling is tidying a read does on the way, and the next read settles them. Every other error is re-thrown to the instrumented request boundary.",
  },

  // --- pure rethrow / race recovery (surfaced to instrumented callers) ---
  {
    file: "app/lib/android-launch.server.ts",
    category: "rethrow",
    reason:
      "The one catch marks a mail as undeliverable when the provider says nobody can be reached at that address, and re-throws everything else unchanged; get-the-app's tellEveryone, which called it, logs every other failure with its code and stops that run.",
  },
  {
    file: "app/lib/shopping-list-reads.server.ts",
    category: "rethrow",
    reason:
      "The one catch recovers only the race where another request made the same chef's shopping list first, by reading that list; every other failure rethrows and is captured by handleError in app/entry.server.tsx.",
  },
  {
    file: "app/lib/notification-db-d1.server.ts",
    category: "rethrow",
    reason:
      "The one catch turns D1's unique-constraint failure on a notification event's id into Prisma's P2002 code and re-throws everything else unchanged; the notification dispatcher (notification-dispatch.server.ts) reads P2002 as an already-sent event and captures the other failures.",
  },
  {
    file: "app/lib/api-idempotency.server.ts",
    category: "rethrow",
    reason:
      "Catch only recovers a unique-constraint idempotency race or re-throws; the API route layer (api-v1.server.ts) captures the surfaced exception.",
  },
  {
    file: "app/lib/d1-transient-retry.server.ts",
    category: "rethrow",
    reason:
      "Catch retries a read that failed with a transient D1 error and re-throws every other error, and the last transient one, unchanged; the route layer's handleError (entry.server.tsx) captures the surfaced exception. A second catch only keeps a throwing reporter from changing the query's outcome.",
  },
  {
    file: "app/lib/slow-call.server.ts",
    category: "rethrow",
    reason:
      "One catch clears the slow-call timer and re-throws a call's synchronous error unchanged; another only keeps a throwing reporter from changing the call's outcome; the last turns a failed lookup of the isolate's location, evidence for a per-run QA Worker's log only, into a null location. The caller's error handling sees every error of its own call as it was.",
  },
  {
    file: "app/lib/r2-transient-retry.server.ts",
    category: "rethrow",
    reason:
      "Catch puts the object again only after R2 refused it with its own internal error or unavailability, logging a platform_retry line, and re-throws every other error, and the last try's, unchanged; the caller's own error handling captures the surfaced exception.",
  },
  {
    file: "app/lib/d1-write-retry.server.ts",
    category: "rethrow",
    reason:
      "Catch runs a write again only after a transient D1 error, when the operation says that is safe, and re-throws every other error unchanged; one that runs out of tries becomes D1WriteUnavailableError, which the routes answer as a retryable 503 and the route layer's handleError captures otherwise. A second catch only keeps a throwing reporter from changing the write's outcome.",
  },
  {
    file: "app/routes/login.tsx",
    category: "rethrow",
    reason:
      "Catch answers only an unavailable database (isD1Unavailable, which the binding logs as a d1_transient_error line) with a retryable 503 that keeps what was typed and records the failed sign-in, and re-throws every other error to the route layer's handleError (entry.server.tsx), which captures it.",
  },
  {
    file: "app/routes/signup.tsx",
    category: "rethrow",
    reason:
      "Catch answers only D1WriteUnavailableError (the account write ran out of retries, which retryD1Write reports) with a retryable 503 that keeps what was typed, and re-throws every other error to the route layer's handleError (entry.server.tsx), which captures it.",
  },
  {
    file: "app/routes/agent.connect.$requestId.tsx",
    category: "rethrow",
    reason:
      "Catch answers only D1WriteUnavailableError (the approve or deny write ran out of retries, which retryD1Write reports) with a retryable 503 the page shows, and re-throws every other error to the route layer's handleError (entry.server.tsx), which captures it.",
  },
  {
    file: "app/routes/moderation.tsx",
    category: "rethrow",
    reason:
      "Catch answers only ModerationError (an unknown target, a self-block or an unknown reason) with the 4xx the report and block forms show, and re-throws every other error to the route layer's handleError (entry.server.tsx), which captures it.",
  },
  {
    file: "app/lib/auth.server.ts",
    category: "swallow",
    reason:
      "Sole catch is the best-effort upgrade of a Redwood-era password hash to bcrypt after the password was already proven; a failed write keeps the old hash, which still signs in next time, so the sign-in must not fail. It logs password.upgrade_failed with the user id and error name only.",
  },
  {
    file: "app/lib/account-revocation.server.ts",
    category: "rethrow",
    reason:
      "Catch only starts the revocation again when another account change moved the session version between its read and its batch (a D1 guard failure), and re-throws every other error, and the last race, to the account settings action, whose route boundary captures it.",
  },
  {
    file: "app/lib/recipe-write-dedupe.server.ts",
    category: "rethrow",
    reason:
      "Catch releases the idempotency reservation of a failed import or fork and re-throws, unless the import had saved its recipe, which it answers instead; the MCP route and the web fork route capture the surfaced exception.",
  },
  {
    file: "app/lib/cookbook-membership-compat.server.ts",
    category: "rethrow",
    reason:
      "Catch recovers only the exact cookbook-membership uniqueness race; every other transaction failure rethrows to the instrumented REST or first-party route boundary.",
  },
  {
    file: "app/lib/recipe-import-fetch.server.ts",
    category: "rethrow",
    reason:
      "Pure DI fetch wrapper (no PostHog config). Fetch/timeout catches throw a typed SafeFetchError; the import orchestrator maps it to ImportRecipeError, which api.$.ts captures with import_code for non-expected codes. The one bare catch (og:image URL parse) is a best-effort swallow that degrades the OG image hint to null.",
  },
  {
    file: "app/lib/recipe-import-video.server.ts",
    category: "rethrow",
    reason:
      "Video oEmbed adapter (no PostHog config). Every catch throws a typed OEmbedError preserving upstreamStatus/cause; the orchestrator's mapOEmbedError forwards the cause into ImportRecipeError, captured at api.$.ts. Not silent — surfaced to an instrumented caller.",
  },
  {
    file: "app/lib/safe-image-fetch.server.ts",
    category: "rethrow",
    reason:
      "SSRF-guarded DI fetch wrapper (no PostHog config). Catches map fetch/timeout to a typed Error surfaced to instrumented callers: the import orchestrator captures it via captureImportCoverException, and image-gen wraps it into ImageGenError captured by the stylization caller.",
  },
  {
    file: "app/lib/shopping-list-mutations.server.ts",
    category: "rethrow",
    reason:
      "Catches recover only exact shopping-identity uniqueness races by one bounded reread or full-batch rebuild; all other failures rethrow to the instrumented adapter boundary.",
  },
  {
    file: "app/lib/image-gen.server.ts",
    category: "rethrow",
    reason:
      "Lower-level image-gen helper (no PostHog config). Every catch wraps the provider error into ImageGenError/ImageProviderAttemptError preserving code/status/cause and rethrows; callers (spoon-cover-stylization.server.ts, ai-placeholder-cover.server.ts) emit captureImageGenerationException on the surfaced typed error.",
  },

  // --- expected client (4xx) outcomes handled by the caller ---
  {
    file: "app/lib/d1-write.server.ts",
    category: "rethrow",
    reason:
      "The batch catch only re-types a batch-guard failure (nothing in the batch applied) and rethrows every error; the retry catch re-runs a write only on that typed failure and rethrows everything else. Callers answer the failure or surface it at the instrumented REST, MCP or route boundary.",
  },
  {
    file: "app/lib/oauth-user.server.ts",
    category: "rethrow",
    reason:
      "The sign-up catch recovers only a unique-constraint race (the same provider identity, email or username written by another request first) by signing in to that account, answering account_exists or choosing another username; every other failure rethrows to the instrumented OAuth callback route, which captures it.",
  },
  {
    file: "app/lib/recipe-fork.server.ts",
    category: "rethrow",
    reason:
      "Catch recovers only a lost title race on the atomic D1 fork batch (the batch guard failed, so nothing was written) by resolving the title again; every other failure rethrows to the instrumented REST, MCP or first-party route boundary.",
  },
  {
    file: "app/lib/recipe-create.server.ts",
    category: "expected-4xx",
    reason:
      "Validation/draft-parse catch maps to a 4xx form error returned to the user; not an unexpected server exception.",
  },
  {
    file: "app/lib/account-settings.server.ts",
    category: "rethrow",
    reason:
      "Sole catch recovers the race where the same account was deleted by a concurrent request (AccountDeletionError) and goes on to sign out; any other error is rethrown and captured by handleError in app/entry.server.tsx.",
  },
  {
    file: "app/lib/account-deletion.server.ts",
    category: "expected-4xx",
    reason:
      "Sole catch maps the batch's existence-guard failure (account already gone) to AccountDeletionError(account_not_found), which DELETE /api/v1/me and the account settings action return as a 4xx; every other error is rethrown to the api-v1 and Worker request boundaries that capture it.",
  },
  {
    file: "app/lib/spoonjoy-api-request.server.ts",
    category: "expected-4xx",
    reason:
      "Sole catch is in resolveApiPrincipal: it swallows an expected 401 (ApiAuthError) only for public bootstrap ops and rethrows any other auth error so protected ops fail closed; the surfaced error is captured at the api.$.ts / http-mcp.server.ts route boundary. No transport catch exists.",
  },
  {
    file: "app/lib/mcp/http-mcp-protocol.server.ts",
    category: "expected-4xx",
    reason:
      "Pure MCP framing and validation: catches reject malformed encoded headers/UTF-8 or recover a bounded JSON-RPC id before returning deterministic protocol 4xx responses; the HTTP MCP entrypoint owns request telemetry.",
  },
  {
    file: "app/lib/oauth-metadata.server.ts",
    category: "expected-4xx",
    reason:
      "Pure canonical-origin parser: the catch maps an unparseable serialized client value to null so the caller rejects it as invalid metadata; no unexpected server failure is swallowed.",
  },
  {
    file: "app/lib/request-body-limit.server.ts",
    category: "expected-4xx",
    reason:
      "Shared bounded-body decoder: its only catch converts client-supplied invalid UTF-8 into a typed 400 error that the owning HTTP route reports and instruments.",
  },
  {
    file: "app/lib/api-v1-recipe-writes.server.ts",
    category: "expected-4xx",
    reason:
      "Sole catch maps known fork domain errors (missing source recipe or exhausted title choices) to typed API v1 4xx results; unexpected fork failures rethrow to the instrumented api-v1.server route boundary.",
  },
  {
    file: "app/lib/app-attest.server.ts",
    category: "delegated",
    reason:
      "A check that breaks or a proof that can't be read becomes the result \"error\" or \"wrong\", which the sign-in events and spoonjoy.oauth.token count as app_proof; a key Apple's certificate doesn't cover is refused with kept: false and logged as app_attest.key_refused, and the app then sends \"failed\", which is counted the same way.",
  },
  {
    file: "app/lib/app-proof.server.ts",
    category: "swallow",
    reason:
      "A server with a missing or mistyped Apple team ID checks no proofs instead of failing its sign-ins; a proof sent to it is counted as app_proof \"off\".",
  },
  {
    file: "app/lib/native-push.server.ts",
    category: "delegated",
    reason:
      "Its catches turn a relay that doesn't answer, or answers without JSON, into a failed NativePushResult; notification-dispatch.server reports every failed result as spoonjoy.push.native_send_failed.",
  },
  {
    file: "app/lib/native-push-token.server.ts",
    category: "delegated",
    reason:
      "Its one catch answers null for a sealed token that can't be opened (another secret or device); notification-dispatch.server drops that token and reports it as spoonjoy.push.native_token_unreadable.",
  },
  {
    file: "app/lib/shopping-list.server.ts",
    category: "expected-4xx",
    reason:
      "Ingredient-parse fallback inside a user action; failure degrades to unparsed text, surfaced as a normal action result rather than a server exception.",
  },

  // --- not on a user-facing request path ---
  {
    file: "app/lib/mcp/json-rpc-stdio.server.ts",
    category: "non-request",
    reason:
      "Local stdio MCP transport for the dev CLI server; not reachable over the Workers request path. The HTTP MCP surface (http-mcp.server.ts) is instrumented.",
  },
  {
    file: "app/lib/mcp/json-rpc.server.ts",
    category: "non-request",
    reason:
      "Transport-level JSON-RPC framing/dispatch shared by the stdio CLI; protocol-level errors are returned as JSON-RPC error objects. The HTTP MCP entrypoint owns request telemetry.",
  },
  {
    file: "app/lib/mcp/spoonjoy-token-cache.server.ts",
    category: "non-request",
    reason:
      "Dev CLI token cache for the local MCP server; file-IO catch falls back to no cache. Not part of the deployed request path.",
  },
  {
    file: "app/lib/health.server.ts",
    category: "non-request",
    reason:
      "Readiness probe for uptime monitoring (GET /health/ready), not a user path. A failed D1 or R2 check is the probe's result: it becomes a 503 with a fixed reason, which the uptime monitor alerts on and Workers Logs record.",
  },
  // --- catch IS instrumented in a shared helper the file delegates to ---
  {
    file: "app/lib/recipe-detail.server.ts",
    category: "delegated",
    reason:
      "Spoon-notify / origin-cook fan-out catches swallow only local getVapidConfig absence; the actual dispatch failures are captured by enqueueNotification via the threaded postHogConfig (proven by recipe-detail-posthog-wiring.test.ts). The remaining catches are a P2002 idempotent re-add (rethrows anything else) and an archiveRecipeCover -> 400 (expected-4xx).",
  },
  {
    file: "app/lib/web-push.server.ts",
    category: "delegated",
    reason:
      "Both catches return a typed SendPushResult ({ status: 'failed', httpStatus, error }) rather than throwing; the sole caller (notification-dispatch.server.ts) captures that result as a spoonjoy.push.send_failed event with the failureMode. Capture is delegated to the dispatcher.",
  },
  {
    file: "app/lib/spoonjoy-api.server.ts",
    category: "delegated",
    reason:
      "Handler catches are expected-4xx (fork -> ApiAuthError 404/409 else rethrow) or notification swallows that delegate capture to enqueueNotification via the threaded postHogConfig (proven by spoonjoy-api-posthog-wiring.test.ts). Genuine unexpected failures are captured at the api.$.ts and http-mcp.server.ts route boundaries.",
  },
  {
    file: "app/routes/auth.webauthn.register.options.ts",
    category: "delegated",
    reason:
      "Route catch delegates capture to webauthn-route.server.ts (startRegistration), which emits captureException + spoonjoy.webauthn failure events with the surface/phase. No capture call in the route itself.",
  },
  {
    file: "app/routes/auth.webauthn.register.verify.ts",
    category: "delegated",
    reason:
      "Route catch delegates capture to webauthn-route.server.ts (verifyRegistration), which emits captureException + spoonjoy.webauthn failure events. No capture call in the route itself.",
  },
  {
    file: "app/routes/auth.webauthn.authenticate.options.ts",
    category: "delegated",
    reason:
      "Route catch delegates capture to webauthn-route.server.ts (startAuthentication), which emits captureException + spoonjoy.webauthn failure events. No capture call in the route itself.",
  },
  {
    file: "app/routes/auth.webauthn.authenticate.verify.ts",
    category: "delegated",
    reason:
      "Route catch delegates capture to webauthn-route.server.ts (verifyAuthentication), which emits captureException + spoonjoy.webauthn failure events. No capture call in the route itself.",
  },

  // --- backfill candidates: real user-facing server error paths ---
  {
    file: "app/lib/oauth-route.server.ts",
    category: "swallow",
    reason:
      "Sole catch is in sameOriginReferer(): a malformed/absent Referer header is parsed to null so no same-origin default redirect is derived. Pure parse fallback; no user-facing failure is hidden, so no exception capture is warranted.",
  },
  {
    file: "app/lib/oauth-provider-call.server.ts",
    category: "rethrow",
    reason:
      "The bounded provider wrapper converts timeout and transport catches into OAuthProviderCallError with phase, retryability, upstream status, and original error. Google/GitHub verification catches that typed error and invokes the callback route's auth-telemetry capture sink; no failure is swallowed here.",
  },
  {
    file: "app/lib/oauth-routes.server.ts",
    category: "rethrow",
    reason:
      "authorize/token/register/revoke handlers: catches either return spec-compliant OAuthError 4xx responses, parse-fail to 400, or best-effort telemetry-metadata fallbacks. The only unexpected (non-OAuthError) path re-throws via oauthErrorResponse() to the platform, where entry.server.tsx handleError captures it with route+method. No silent swallow.",
  },
  {
    file: "app/lib/oauth-server.server.ts",
    category: "expected-4xx",
    reason:
      "Sole catch is in isValidRedirectUri(): an unparseable redirect_uri returns false, which the caller maps to an invalid_redirect_uri client (4xx) error. Validation predicate over a client-supplied value; not an unexpected server exception.",
  },
  {
    file: "app/lib/apple-oauth.server.ts",
    category: "delegated",
    reason:
      "Every catch in verifyAppleCallback already calls the threaded capture callback (capture?.({ error, phase })). The sole production caller (oauth-callback-route.server.ts) passes verifyCaptureFor(telemetry, provider), so a provider/crypto outage IS captured via the auth-telemetry PostHog sink with provider+phase. The static scanner cannot see the local-callback indirection; no capture call appears in the file itself.",
  },
  {
    file: "app/lib/google-oauth.server.ts",
    category: "delegated",
    reason:
      "Every catch in verifyGoogleCallback (token exchange, userinfo non-2xx, network) already calls the threaded capture callback. The sole production caller (oauth-callback-route.server.ts) passes verifyCaptureFor(telemetry, provider), so failures ARE captured via the auth-telemetry sink with provider+phase+httpStatus. No capture call appears in the file itself (local-callback indirection the scanner cannot resolve).",
  },
  {
    file: "app/lib/github-oauth.server.ts",
    category: "delegated",
    reason:
      "verifyGitHubCallback captures /user|/user/emails non-2xx and token-exchange/network failures via the threaded capture callback, and re-throws truly unexpected errors to the callback route (which captures + flattens). The sole production caller passes verifyCaptureFor(telemetry, provider), so failures reach the auth-telemetry sink with provider+phase+httpStatus. No capture call appears in the file itself (local-callback indirection).",
  },  {
    file: "app/lib/oidc.server.ts",
    category: "delegated",
    reason:
      "verifyOidcCallback captures discovery, token-exchange, userinfo and JWKS failures (OAuthProviderCallError) and refused ID tokens via the threaded capture callback, and re-throws unexpected errors to the callback route, which captures them. The other catches turn a malformed token or key into that refused-token error. The sole production caller passes verifyCaptureFor(telemetry, provider). No capture call appears in the file itself.",
  },


  // --- route-level: client-only swallow (server capture lives elsewhere) ---
  {
    file: "app/routes/recipes.$id.tsx",
    category: "swallow",
    reason:
      "The only catches here are client-side cook-progress localStorage parse/read/write fallbacks (window-guarded); a corrupt or unavailable store degrades to a fresh session, no user-facing failure. The server action delegates to recipe-detail.server.ts, which owns mutation-failure capture.",
  },

  // --- owned by the parallel LLM-telemetry workstream ---
  {
    file: "app/lib/recipe-import-llm.server.ts",
    category: "llm-owned",
    reason:
      "LLM fallback extractor for recipe import. Instrumentation of the OpenAI call failure path is owned by the parallel LLM-telemetry PR (captureLlmCallFailure); not touched here.",
  },
  {
    file: "app/lib/openai-client.server.ts",
    category: "swallow",
    reason:
      "fetchWholeChatAnswer drops only an error answer's unreadable body and hands its status on, so the SDK still throws the refusal; both callers (ingredient-parse.server.ts and recipe-import.server.ts) capture that failure via captureLlmCallFailure.",
  },
  {
    file: "app/lib/gemini-text.server.ts",
    category: "rethrow",
    reason:
      "Generic Gemini text adapter (no PostHog config). Every catch throws a typed GeminiTextError preserving status/code/cause for timeout/network/non-2xx/non-JSON/empty-content; the sole caller (ingredient-parse.server.ts parseWithGemini -> parseIngredients) captures the surfaced failure via captureLlmCallFailure with provider='gemini'. Not silent — surfaced to an instrumented caller.",
  },
  {
    file: "app/routes/move-in.tsx",
    category: "delegated",
    reason:
      "The loader's one catch, a failed nudge of a queued move-in, is captured by reportMoveIn in app/lib/move-in-route.server.ts, which every move-in endpoint shares.",
  },
];

/** Allowlist as a `file -> reason` map for the ratchet check. */
export function allowlistMap(): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of TELEMETRY_GAP_ALLOWLIST) {
    map.set(entry.file, `[${entry.category}] ${entry.reason}`);
  }
  return map;
}
