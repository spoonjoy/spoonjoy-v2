/**
 * HTTP handlers for the OAuth 2.1 authorization-server endpoints, kept in a
 * coverage-measured lib behind thin route shells (mirrors `http-mcp.server.ts`
 * under `mcp.tsx`). The wire formats follow RFC 6749 / 7591 / 7636; the grant
 * logic lives in `oauth-server.server.ts`.
 *
 * The token endpoint validates the PKCE code grant or rotating `refresh_token`
 * grant, then returns a fresh access token plus refresh token pair.
 */

import type { PrismaClient as PrismaClientType } from "@prisma/client";
import { getCurrentSessionIdentity, getSessionSignInMethod, type SignInMethod } from "~/lib/session.server";
import { sessionVersionUnchanged } from "~/lib/session-version-fence.server";
import { d1Binding } from "~/lib/d1-read.server";
import { claimPendingAppleLink } from "~/lib/pending-apple-link.server";
import {
  D1_WRITE_UNAVAILABLE_CODE,
  D1_WRITE_UNAVAILABLE_MESSAGE,
  d1UnavailableHeaders,
  isD1Unavailable,
  retryD1Write,
} from "~/lib/d1-write-retry.server";
import { RequestBodyTooLargeError, readLimitedTextBody } from "~/lib/request-body-limit.server";
import {
  CLAUDE_MCP_REDIRECT_URI,
  clientAllowsRedirect,
  consumeAuthorizationCode,
  createOAuthOpaqueToken,
  createAuthorizationCode,
  getOAuthClient,
  hashOAuthOpaqueToken,
  issueConnectorTokens,
  isClaudeMcpOAuthClient,
  isFirstPartyNativeClient,
  normalizeScope,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAuthError,
  type OAuthRefreshRefusal,
  registerOAuthClient,
  SPOONJOY_APPLE_OAUTH_REDIRECT_URI,
  revokeConnectorRefreshToken,
  rotateConnectorTokens,
  type IssuedConnectorTokens,
  type RegisteredOAuthClient,
} from "~/lib/oauth-server.server";
import {
  clearFirstPartyLoginMarkerCookie,
  firstPartyLoginMarkerCookie,
  firstPartySameFlowLogin,
  isFirstPartyAutoApprovalRequest,
  type FirstPartyLoginRoute,
} from "~/lib/oauth-first-party-consent.server";
import { getOAuthProviderHint } from "~/lib/oauth-route.server";
import {
  isCanonicalMcpResource,
  mcpResourceUrl,
  parseSerializedHttpOrigin,
  resolveIssuerOrigin,
} from "~/lib/oauth-metadata.server";

type Database = PrismaClientType;

interface OAuthEnv {
  SESSION_SECRET?: string;
  SPOONJOY_BASE_URL?: string;
  /** The D1 binding, so a refresh rotation writes as one batch. */
  DB?: unknown;
}

export interface OAuthRegisterTelemetryMetadata {
  clientId?: string;
  errorCode?: string;
  redirectUriCount?: number;
  scopeCount?: number;
}

const oauthRegisterTelemetrySymbol = Symbol("spoonjoy.oauth.register.telemetry");

export function withOAuthRegisterTelemetry(
  response: Response,
  metadata: OAuthRegisterTelemetryMetadata,
): Response {
  Object.defineProperty(response, oauthRegisterTelemetrySymbol, {
    value: metadata,
    enumerable: false,
  });
  return response;
}

export function oauthRegisterTelemetryFor(response: Response): OAuthRegisterTelemetryMetadata {
  return (response as Response & { [oauthRegisterTelemetrySymbol]?: OAuthRegisterTelemetryMetadata })[oauthRegisterTelemetrySymbol] ?? {};
}

const MAX_OAUTH_JSON_BODY_BYTES = 16 * 1024;
const MAX_OAUTH_FORM_BODY_BYTES = 8 * 1024;

function oauthErrorResponse(error: unknown): Response {
  /* istanbul ignore if -- @preserve unexpected errors bubble to the platform handler */
  if (!(error instanceof OAuthError)) {
    throw error;
  }
  return Response.json(
    { error: error.code, error_description: error.message, ...(error.reason ? { reason: error.reason } : {}) },
    { status: error.status },
  );
}

/**
 * The database was briefly unavailable and a write could not be made safely: a retryable 503 in
 * the OAuth error format, so the client can send the same request again.
 */
function d1UnavailableOAuthResponse(): Response {
  return Response.json(
    { error: D1_WRITE_UNAVAILABLE_CODE, error_description: D1_WRITE_UNAVAILABLE_MESSAGE },
    { status: 503, headers: d1UnavailableHeaders() },
  );
}

function bodyTooLargeError(): OAuthError {
  return new OAuthError("invalid_request", "Request body is too large");
}

async function readLimitedBodyText(request: Request, maxBytes: number): Promise<string> {
  // Streams the body and stops as soon as it passes maxBytes, so a body with no Content-Length is
  // never buffered whole.
  try {
    return await readLimitedTextBody(request, maxBytes);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      throw bodyTooLargeError();
    }
    throw error;
  }
}

async function readLimitedJsonBody(request: Request): Promise<RegisterBody> {
  const text = await readLimitedBodyText(request, MAX_OAUTH_JSON_BODY_BYTES);
  return JSON.parse(text) as RegisterBody;
}

function isRegisterBody(value: unknown): value is RegisterBody {
  return isJsonObject(value);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readLimitedFormBody(request: Request): Promise<URLSearchParams> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (contentType && !contentType.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    throw new OAuthError("invalid_request", "Form body must be application/x-www-form-urlencoded");
  }
  return new URLSearchParams(await readLimitedBodyText(request, MAX_OAUTH_FORM_BODY_BYTES));
}

function normalizedHostname(hostname: string): string {
  const lowercased = hostname.toLowerCase();
  return lowercased.startsWith("[") && lowercased.endsWith("]") ? lowercased.slice(1, -1) : lowercased;
}

function isLocalhostHostname(hostname: string): boolean {
  const normalized = normalizedHostname(hostname);
  return normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized === "::1";
}

function trustedConsentOrigins(request: Request, env: OAuthEnv | null | undefined): Set<string> {
  const requestUrl = new URL(request.url);
  const origins = new Set([resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL)]);
  if (isLocalhostHostname(requestUrl.hostname)) {
    origins.add(requestUrl.origin);
  }
  return origins;
}

function crossOriginConsentResponse(request: Request, env: OAuthEnv | null | undefined): Response | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const parsedOrigin = parseSerializedHttpOrigin(origin);
  if (parsedOrigin && trustedConsentOrigins(request, env).has(parsedOrigin)) return null;
  return Response.json(
    { error: "invalid_request", error_description: "OAuth consent must be submitted from Spoonjoy." },
    { status: 403 },
  );
}

type RegisterBody = {
  redirect_uris?: unknown;
  client_name?: unknown;
  token_endpoint_auth_method?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  scope?: unknown;
  application_type?: unknown;
  client_uri?: unknown;
  logo_uri?: unknown;
  policy_uri?: unknown;
  tos_uri?: unknown;
  contacts?: unknown;
  jwks_uri?: unknown;
  jwks?: unknown;
  sector_identifier_uri?: unknown;
  subject_type?: unknown;
  software_id?: unknown;
  software_version?: unknown;
  default_max_age?: unknown;
  require_auth_time?: unknown;
  default_acr_values?: unknown;
  initiate_login_uri?: unknown;
  request_uris?: unknown;
  id_token_signed_response_alg?: unknown;
  id_token_encrypted_response_alg?: unknown;
  id_token_encrypted_response_enc?: unknown;
  userinfo_signed_response_alg?: unknown;
  userinfo_encrypted_response_alg?: unknown;
  userinfo_encrypted_response_enc?: unknown;
  request_object_signing_alg?: unknown;
  request_object_encryption_alg?: unknown;
  request_object_encryption_enc?: unknown;
  token_endpoint_auth_signing_alg?: unknown;
};

const REGISTER_METADATA_FIELDS = new Set([
  "redirect_uris",
  "client_name",
  "token_endpoint_auth_method",
  "grant_types",
  "response_types",
  "scope",
  "application_type",
  "client_uri",
  "logo_uri",
  "policy_uri",
  "tos_uri",
  "contacts",
  "jwks_uri",
  "jwks",
  "sector_identifier_uri",
  "subject_type",
  "software_id",
  "software_version",
  "default_max_age",
  "require_auth_time",
  "default_acr_values",
  "initiate_login_uri",
  "request_uris",
  "id_token_signed_response_alg",
  "id_token_encrypted_response_alg",
  "id_token_encrypted_response_enc",
  "userinfo_signed_response_alg",
  "userinfo_encrypted_response_alg",
  "userinfo_encrypted_response_enc",
  "request_object_signing_alg",
  "request_object_encryption_alg",
  "request_object_encryption_enc",
  "token_endpoint_auth_signing_alg",
]);

function rejectInvalidClientMetadata(message: string): never {
  throw new OAuthError("invalid_client_metadata", message);
}

function validateStringArray(value: unknown, field: string): string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    rejectInvalidClientMetadata(`${field} must be an array of strings`);
  }
  return value;
}

function validateRegisterMetadata(body: RegisterBody): void {
  for (const key of Object.keys(body)) {
    if (!REGISTER_METADATA_FIELDS.has(key)) {
      rejectInvalidClientMetadata(`Unsupported client metadata: ${key}`);
    }
  }

  validateStringArray(body.redirect_uris, "redirect_uris");
  if (body.client_name !== undefined && typeof body.client_name !== "string") {
    rejectInvalidClientMetadata("client_name must be a string");
  }

  if (
    body.token_endpoint_auth_method !== undefined
    && body.token_endpoint_auth_method !== "none"
  ) {
    rejectInvalidClientMetadata("Only token_endpoint_auth_method: none is supported");
  }

  if (
    body.application_type !== undefined
    && body.application_type !== "web"
    && body.application_type !== "native"
  ) {
    rejectInvalidClientMetadata('application_type must be "web" or "native"');
  }

  const grantTypes = validateStringArray(body.grant_types, "grant_types");
  if (grantTypes) {
    const allowed = new Set(["authorization_code", "refresh_token"]);
    if (!grantTypes.includes("authorization_code") || grantTypes.some((grant) => !allowed.has(grant))) {
      rejectInvalidClientMetadata("Supported grant_types are authorization_code and refresh_token");
    }
  }

  const responseTypes = validateStringArray(body.response_types, "response_types");
  if (responseTypes && (responseTypes.length !== 1 || responseTypes[0] !== "code")) {
    rejectInvalidClientMetadata("Only response_types: [\"code\"] is supported");
  }

  if (body.scope !== undefined) {
    if (typeof body.scope !== "string") rejectInvalidClientMetadata("scope must be a string");
    normalizeScope(body.scope);
  }
}

function registerTelemetryForBody(body: RegisterBody): OAuthRegisterTelemetryMetadata {
  const redirectUriCount = Array.isArray(body.redirect_uris)
    ? body.redirect_uris.filter((item) => typeof item === "string").length
    : undefined;
  const trimmedScope = typeof body.scope === "string" ? body.scope.trim() : "";
  return {
    redirectUriCount,
    scopeCount: trimmedScope ? trimmedScope.split(/\s+/).length : undefined,
  };
}

/** RFC 7591 Dynamic Client Registration. */
export async function handleOAuthRegister(
  request: Request,
  db: Database,
  env?: OAuthEnv | null,
): Promise<Response> {
  if (request.method !== "POST") {
    return withOAuthRegisterTelemetry(
      Response.json({ error: "invalid_request", error_description: "POST required" }, { status: 405 }),
      { errorCode: "invalid_request" },
    );
  }

  let body: RegisterBody;
  try {
    body = await readLimitedJsonBody(request);
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthRegisterTelemetry(oauthErrorResponse(error), { errorCode: error.code });
    }
    return withOAuthRegisterTelemetry(
      Response.json({ error: "invalid_request", error_description: "Invalid JSON body" }, { status: 400 }),
      { errorCode: "invalid_request" },
    );
  }
  if (!isRegisterBody(body)) {
    return withOAuthRegisterTelemetry(
      Response.json({ error: "invalid_request", error_description: "Registration metadata must be a JSON object" }, { status: 400 }),
      { errorCode: "invalid_request" },
    );
  }

  const telemetry = registerTelemetryForBody(body);

  try {
    validateRegisterMetadata(body);
    const redirectUris = body.redirect_uris as string[];
    const clientName = (body.client_name as string | undefined) ?? null;
    const client = await registerOAuthClient(db, {
      clientName,
      redirectUris,
      issuer: resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL),
    });
    return withOAuthRegisterTelemetry(
      Response.json(
        {
          client_id: client.clientId,
          client_name: client.clientName ?? undefined,
          redirect_uris: client.redirectUris,
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          application_type: typeof body.application_type === "string" ? body.application_type : "web",
        },
        { status: 201 },
      ),
      { ...telemetry, clientId: client.clientId },
    );
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthRegisterTelemetry(oauthErrorResponse(error), { ...telemetry, errorCode: error.code });
    }
    if (isD1Unavailable(error)) {
      return withOAuthRegisterTelemetry(d1UnavailableOAuthResponse(), { ...telemetry, errorCode: D1_WRITE_UNAVAILABLE_CODE });
    }
    return oauthErrorResponse(error);
  }
}

function tokenResponse(tokens: IssuedConnectorTokens, extra: Record<string, string> = {}): Response {
  const payload: Record<string, string | number> = {
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    scope: tokens.scope,
    ...extra,
  };

  return Response.json(payload, {
    headers: {
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
  });
}

// "persistent" names the long-lived MCP-bound access token (90 days), as distinct from a
// generic client's 15-minute one. The telemetry value predates MCP tokens having an expiry.
function tokenLifetime(tokens: IssuedConnectorTokens): "expiring" | "persistent" {
  return tokens.expiresIn > OAUTH_ACCESS_TOKEN_TTL_SECONDS ? "persistent" : "expiring";
}

/**
 * RFC 6749 token endpoint. Supports the `authorization_code` grant (PKCE,
 * public client) and the `refresh_token` grant (rotating). Both return a fresh
 * access token + refresh token.
 */
export async function handleOAuthToken(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
): Promise<Response> {
  if (request.method !== "POST") {
    return withOAuthTokenTelemetry(
      Response.json({ error: "invalid_request", error_description: "POST required" }, { status: 405 }),
      { outcome: "error", grantType: "unknown", errorCode: "invalid_request" },
    );
  }

  let form: URLSearchParams;
  try {
    form = await readLimitedFormBody(request);
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthTokenTelemetry(
        oauthErrorResponse(error),
        { outcome: "error", grantType: "unknown", errorCode: error.code },
      );
    }
    return withOAuthTokenTelemetry(
      Response.json({ error: "invalid_request", error_description: "Invalid form body" }, { status: 400 }),
      { outcome: "error", grantType: "unknown", errorCode: "invalid_request" },
    );
  }
  const field = (name: string) => form.get(name)?.toString() ?? "";
  const grantType = field("grant_type");
  const safeGrantType = oauthTokenGrantType(grantType);
  const clientId = field("client_id") || undefined;
  const issuer = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
  const fromApp = grantType === "authorization_code" && field("redirect_uri") === SPOONJOY_APPLE_OAUTH_REDIRECT_URI;

  try {
    if (grantType === "authorization_code") {
      const persistentMcpResource = mcpResourceUrl(issuer);
      const grant = await consumeAuthorizationCode(db, {
        code: field("code"),
        clientId: field("client_id"),
        redirectUri: field("redirect_uri"),
        codeVerifier: field("code_verifier"),
        issuer,
      });
      const tokens = await issueConnectorTokens(db, {
        userId: grant.userId,
        clientId: field("client_id"),
        scope: grant.scope,
        resource: grant.resource,
        persistentMcpResource,
        issuer,
        sessionVersion: grant.sessionVersion,
      });
      // Spoonjoy's native app signs in with Google, GitHub or a passkey through this exchange. An
      // Apple sign-in on that device that found no account left a pending link: connect it now.
      // Only for Spoonjoy's own app: a third-party client the chef approved must not be able to
      // attach an Apple ID of its choosing to the chef's account.
      const pendingAppleLinkToken = field("pending_apple_link_token");
      const appleLink = pendingAppleLinkToken && await isFirstPartyNativeClient(db, field("client_id"))
        ? await claimPendingAppleLink(db, pendingAppleLinkToken, grant.userId)
        : null;
      return withOAuthTokenTelemetry(
        tokenResponse(tokens, appleLink ? { apple_link: appleLink } : {}),
        {
          outcome: "issued",
          grantType: "authorization_code",
          clientId,
          scope: grant.scope,
          resource: grant.resource ?? undefined,
          tokenLifetime: tokenLifetime(tokens),
          fromApp,
        },
      );
    }

    if (grantType === "refresh_token") {
      const tokens = await rotateConnectorTokens(db, {
        refreshToken: field("refresh_token"),
        clientId: field("client_id"),
        issuer,
        legacyMcpResource: mcpResourceUrl(issuer),
        d1: d1Binding(env?.DB),
        successorKey: env?.SESSION_SECRET,
      });
      return withOAuthTokenTelemetry(
        tokenResponse(tokens),
        {
          outcome: "refreshed",
          grantType: "refresh_token",
          clientId,
          scope: tokens.scope,
          resource: tokens.resource ?? undefined,
          tokenLifetime: tokenLifetime(tokens),
        },
      );
    }

    return withOAuthTokenTelemetry(
      Response.json(
        { error: "unsupported_grant_type", error_description: "Supported grants: authorization_code, refresh_token" },
        { status: 400 },
      ),
      { outcome: "error", grantType: safeGrantType, errorCode: "unsupported_grant_type" },
    );
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthTokenTelemetry(
        oauthErrorResponse(error),
        {
          outcome: "error",
          grantType: safeGrantType,
          clientId,
          errorCode: error.code,
          fromApp,
          ...(error.refusal ? { refusal: error.refusal } : {}),
        },
      );
    }
    // The database was briefly unavailable and the write could not be made safely: a retryable
    // 503. Either nothing was written, so the same request works again, or a rotation committed
    // late, and presenting the same refresh token again answers the pair it rotated to.
    if (isD1Unavailable(error)) {
      return withOAuthTokenTelemetry(
        d1UnavailableOAuthResponse(),
        { outcome: "error", grantType: safeGrantType, clientId, errorCode: D1_WRITE_UNAVAILABLE_CODE },
      );
    }
    return oauthErrorResponse(error);
  }
}

/**
 * RFC 7009-style refresh-token revocation. Spoonjoy OAuth clients are public,
 * so revocation authenticates by possession of the refresh token and optional
 * client_id binding.
 */
export async function handleOAuthRevoke(
  request: Request,
  db: Database,
  env?: OAuthEnv | null,
): Promise<Response> {
  if (request.method !== "POST") {
    return withOAuthRevokeTelemetry(
      Response.json({ error: "invalid_request", error_description: "POST required" }, { status: 405 }),
      {
        outcome: "error",
        errorCode: "invalid_request",
        tokenTypeHint: "unknown",
      },
    );
  }

  let form: URLSearchParams;
  try {
    form = await readLimitedFormBody(request);
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthRevokeTelemetry(oauthErrorResponse(error), {
        outcome: "error",
        errorCode: error.code,
        tokenTypeHint: "unknown",
      });
    }
    return withOAuthRevokeTelemetry(
      Response.json({ error: "invalid_request", error_description: "Invalid form body" }, { status: 400 }),
      {
        outcome: "error",
        errorCode: "invalid_request",
        tokenTypeHint: "unknown",
      },
    );
  }
  const clientId = (form.get("client_id") ?? "").toString() || undefined;
  const tokenTypeHint = oauthRevokeTokenHint((form.get("token_type_hint") ?? "").toString());

  try {
    const revoked = await revokeConnectorRefreshToken(db, {
      refreshToken: (form.get("token") ?? "").toString(),
      clientId,
      issuer: resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL),
    });
    return withOAuthRevokeTelemetry(
      new Response(null, { status: 200 }),
      {
        outcome: revoked ? "revoked" : "not_found",
        clientId: revoked ? clientId : undefined,
        tokenTypeHint,
      },
    );
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthRevokeTelemetry(oauthErrorResponse(error), {
        outcome: "error",
        errorCode: error.code,
        tokenTypeHint,
      });
    }
    // Every revoke write runs again after a transient D1 error, so the same request works again.
    if (isD1Unavailable(error)) {
      return withOAuthRevokeTelemetry(d1UnavailableOAuthResponse(), {
        outcome: "error",
        errorCode: D1_WRITE_UNAVAILABLE_CODE,
        tokenTypeHint,
      });
    }
    return oauthErrorResponse(error);
  }
}

export interface AuthorizeRequestParams {
  clientId: string;
  redirectUri: string;
  responseType: string;
  state: string;
  scope: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
}

export type AuthorizeView =
  | {
      kind: "consent";
      clientName: string | null;
      /** From the stored registration (`isClaudeMcpOAuthClient`), never the name alone. */
      isClaude: boolean;
      scope: string;
      params: AuthorizeRequestParams;
      consentToken: string;
    }
  /** A faulty request at an address Spoonjoy has no reason to trust: the person chooses whether to go. */
  | { kind: "leave"; clientName: string | null; continueUrl: string }
  | { kind: "error"; message: string; retryable?: true };

const OAUTH_CONSENT_TTL_MS = 10 * 60 * 1000;

async function createConsentTransaction(
  db: Database,
  input: { userId: string; issuer: string; params: AuthorizeRequestParams; expiresAt: Date },
): Promise<string> {
  const token = createOAuthOpaqueToken("oct_");
  const tokenHash = await hashOAuthOpaqueToken(token);
  // Dropping expired screens deletes by a fixed rule, so after a transient D1 error it simply runs
  // again. The new screen's key is its token's hash, chosen before the first try, so a retry fails
  // on it when an earlier try committed, and that screen is the one used.
  const pruneBefore = new Date();
  await retryD1Write({ scope: "oauth.consent_prune" }, () => db.oAuthConsentTransaction.deleteMany({
    where: { expiresAt: { lte: pruneBefore } },
  }));
  await retryD1Write({
    scope: "oauth.consent_create",
    applied: async () => (await db.oAuthConsentTransaction.findFirst({
      where: { tokenHash, userId: input.userId },
      select: { tokenHash: true },
    })) ? token : null,
  }, async () => {
    await db.oAuthConsentTransaction.create({ data: {
      tokenHash,
      userId: input.userId,
      issuer: input.issuer,
      clientId: input.params.clientId,
      redirectUri: input.params.redirectUri,
      state: input.params.state,
      scope: input.params.scope,
      codeChallenge: input.params.codeChallenge,
      resource: input.params.resource || null,
      expiresAt: input.expiresAt,
    } });
    return token;
  });
  return token;
}

type OAuthAuthorizeStateClass = "missing" | "short" | "present" | "unknown";

export interface OAuthAuthorizeTelemetryMetadata {
  outcome?:
    | "login_redirect"
    | "consent"
    | "client_error"
    | "redirect_error"
    /** The page that says where a faulty request leads and lets the person choose. */
    | "redirect_choice"
    | "approved"
    | "auto_approved"
    | "denied"
    | "rate_limited"
    | "error";
  clientId?: string;
  /** Where the authorize request sent the person to sign in, on a first-party auto-approval. */
  loginRoute?: FirstPartyLoginRoute;
  /** The method the person signed in with, as the session records it, on a first-party auto-approval. */
  loginMethod?: SignInMethod;
  principalId?: string;
  decision?: "approve" | "deny" | "other";
  errorCode?: string;
  stateClass?: OAuthAuthorizeStateClass;
  scope?: string;
  resource?: string;
}

const oauthAuthorizeTelemetrySymbol = Symbol("spoonjoy.oauth.authorize.telemetry");

export function withOAuthAuthorizeTelemetry<T extends AuthorizeView | Response>(
  target: T,
  metadata: OAuthAuthorizeTelemetryMetadata,
): T {
  Object.defineProperty(target, oauthAuthorizeTelemetrySymbol, {
    value: metadata,
    enumerable: false,
  });
  return target;
}

export function oauthAuthorizeTelemetryFor(target: AuthorizeView | Response): OAuthAuthorizeTelemetryMetadata {
  return (target as (AuthorizeView | Response) & {
    [oauthAuthorizeTelemetrySymbol]?: OAuthAuthorizeTelemetryMetadata;
  })[oauthAuthorizeTelemetrySymbol] ?? {};
}

export type OAuthTokenGrantType = "authorization_code" | "refresh_token" | "unsupported" | "unknown";

export interface OAuthTokenTelemetryMetadata {
  outcome?: "issued" | "refreshed" | "error" | "rate_limited";
  grantType?: OAuthTokenGrantType;
  clientId?: string;
  errorCode?: string;
  scope?: string;
  resource?: string;
  tokenLifetime?: "expiring" | "persistent";
  /** The code went to the Spoonjoy app's own address, so the app is what's asking. */
  fromApp?: boolean;
  /** Why a refresh was refused: a replay in the grace window, reuse that revoked the connection, or expiry. */
  refusal?: OAuthRefreshRefusal;
}

const oauthTokenTelemetrySymbol = Symbol("spoonjoy.oauth.token.telemetry");

export function withOAuthTokenTelemetry(
  response: Response,
  metadata: OAuthTokenTelemetryMetadata,
): Response {
  Object.defineProperty(response, oauthTokenTelemetrySymbol, {
    value: metadata,
    enumerable: false,
  });
  return response;
}

export function oauthTokenTelemetryFor(response: Response): OAuthTokenTelemetryMetadata {
  return (response as Response & {
    [oauthTokenTelemetrySymbol]?: OAuthTokenTelemetryMetadata;
  })[oauthTokenTelemetrySymbol] ?? {};
}

function oauthTokenGrantType(value: string): OAuthTokenGrantType {
  if (value === "authorization_code" || value === "refresh_token") return value;
  if (value) return "unsupported";
  return "unknown";
}

type OAuthRevokeTokenHint = "refresh_token" | "unsupported" | "unknown";

export interface OAuthRevokeTelemetryMetadata {
  outcome?: "revoked" | "not_found" | "error" | "rate_limited";
  clientId?: string;
  errorCode?: string;
  tokenTypeHint?: OAuthRevokeTokenHint;
}

const oauthRevokeTelemetrySymbol = Symbol("spoonjoy.oauth.revoke.telemetry");

export function withOAuthRevokeTelemetry(
  response: Response,
  metadata: OAuthRevokeTelemetryMetadata,
): Response {
  Object.defineProperty(response, oauthRevokeTelemetrySymbol, {
    value: metadata,
    enumerable: false,
  });
  return response;
}

export function oauthRevokeTelemetryFor(response: Response): OAuthRevokeTelemetryMetadata {
  return (response as Response & {
    [oauthRevokeTelemetrySymbol]?: OAuthRevokeTelemetryMetadata;
  })[oauthRevokeTelemetrySymbol] ?? {};
}

function oauthRevokeTokenHint(value: string): OAuthRevokeTokenHint {
  if (value === "refresh_token") return "refresh_token";
  if (value) return "unsupported";
  return "unknown";
}

function readAuthorizeParams(source: URLSearchParams | FormData): AuthorizeRequestParams {
  const get = (name: string) => (source.get(name) ?? "").toString();
  return {
    clientId: get("client_id"),
    redirectUri: get("redirect_uri"),
    responseType: get("response_type"),
    state: get("state"),
    scope: get("scope"),
    codeChallenge: get("code_challenge"),
    codeChallengeMethod: get("code_challenge_method"),
    resource: get("resource"),
  };
}

function authorizeStateClass(state: string): OAuthAuthorizeStateClass {
  const trimmed = state.trim();
  if (!trimmed) return "missing";
  if (trimmed.length < 16) return "short";
  return "present";
}

export async function oauthAuthorizeTelemetryForRequest(
  request: Request,
  phase: "loader" | "action",
): Promise<OAuthAuthorizeTelemetryMetadata> {
  try {
    if (phase !== "loader") return { stateClass: "unknown" };
    const params = readAuthorizeParams(new URL(request.url).searchParams);
    return { stateClass: authorizeStateClass(params.state) };
  } catch {
    return { stateClass: "unknown" };
  }
}

function validatedAuthorizeTelemetry(
  params: AuthorizeRequestParams,
  validation: { scope: string; resource: string | null },
  principalId?: string,
): OAuthAuthorizeTelemetryMetadata {
  return {
    clientId: params.clientId,
    principalId,
    stateClass: authorizeStateClass(params.state),
    scope: validation.scope,
    resource: validation.resource ?? undefined,
  };
}

function authorizeDecision(value: string): "approve" | "deny" | "other" {
  if (value === "approve" || value === "deny") return value;
  return "other";
}

/**
 * Validate the client + redirect URI before we trust them enough to redirect
 * back to. A bad client/redirect surfaces an on-site error (never an open
 * redirect); other problems go to `answerFaultyAuthorizeRequest`.
 */
async function validateClientRedirect(
  db: Database,
  params: AuthorizeRequestParams,
  issuer: string,
): Promise<
  | { ok: true; client: RegisteredOAuthClient }
  | { ok: false; code: "invalid_client" | "invalid_redirect_uri"; message: string }
> {
  const client = await getOAuthClient(db, params.clientId, issuer);
  if (!client) return { ok: false, code: "invalid_client", message: "Unknown OAuth client." };
  if (!params.redirectUri || !clientAllowsRedirect(client, params.redirectUri)) {
    return {
      ok: false,
      code: "invalid_redirect_uri",
      message: "The redirect URI is not registered for this client.",
    };
  }
  return { ok: true, client };
}

function errorRedirectUrl(params: AuthorizeRequestParams, code: string, issuer: string): string {
  const url = new URL(params.redirectUri);
  url.searchParams.set("error", code);
  if (params.state) url.searchParams.set("state", params.state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

function redirectBackWithError(params: AuthorizeRequestParams, code: string, issuer: string): Response {
  return new Response(null, { status: 302, headers: { Location: errorRedirectUrl(params, code, issuer) } });
}

/**
 * Answer a faulty request from a registered app at one of its registered addresses. Anyone can
 * register any https address, so sending people straight on would let a spoonjoy.app link land
 * wherever its writer likes (RFC 9700 section 4.11.2). The address decides, never the app's name:
 * - Spoonjoy's own callback, spoonjoy.app's on every server, gets the error at once, signed in or not;
 * - anywhere else, the person signs in first;
 * - then Claude's callback gets the error, and any other address is shown for the person to choose.
 */
async function answerFaultyAuthorizeRequest(
  request: Request,
  env: OAuthEnv | null | undefined,
  params: AuthorizeRequestParams,
  fault: { code: string; clientName: string | null; resource?: string | null },
  issuer: string,
): Promise<AuthorizeView | Response> {
  const telemetry = {
    clientId: params.clientId,
    errorCode: fault.code,
    stateClass: authorizeStateClass(params.state),
    resource: fault.resource ?? undefined,
  };
  const answerApp = (principalId?: string) => withOAuthAuthorizeTelemetry(
    redirectBackWithError(params, fault.code, issuer),
    { ...telemetry, principalId, outcome: "redirect_error" },
  );
  if (params.redirectUri === SPOONJOY_APPLE_OAUTH_REDIRECT_URI) return answerApp();

  const identity = await getCurrentSessionIdentity(request, env);
  if (!identity) {
    return withOAuthAuthorizeTelemetry(
      new Response(null, { status: 302, headers: { Location: loginLocation(request) } }),
      { ...telemetry, outcome: "login_redirect" },
    );
  }
  if (params.redirectUri === CLAUDE_MCP_REDIRECT_URI) return answerApp(identity.userId);
  return withOAuthAuthorizeTelemetry(
    { kind: "leave", clientName: fault.clientName, continueUrl: errorRedirectUrl(params, fault.code, issuer) },
    { ...telemetry, principalId: identity.userId, outcome: "redirect_choice" },
  );
}

/** The sign-in page, which comes back to this same request afterwards. */
function loginLocation(request: Request): string {
  const url = new URL(request.url);
  return `/login?redirectTo=${encodeURIComponent(`${url.pathname}${url.search}`)}`;
}

function validS256CodeChallenge(value: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

function normalizeAuthorizeResource(request: Request, env: OAuthEnv | null | undefined, resource: string) {
  if (!resource) return null;
  const origin = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
  return isCanonicalMcpResource(resource, origin) ? resource : "";
}

async function validateAuthorizeRequest(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
  params: AuthorizeRequestParams,
): Promise<
  | { ok: true; client: RegisteredOAuthClient; clientName: string | null; scope: string; resource: string | null }
  | { ok: false; kind: "local"; code: string; message: string }
  | { ok: false; kind: "redirect"; code: string; clientName: string | null; resource?: string | null }
> {
  const issuer = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
  const validation = await validateClientRedirect(db, params, issuer);
  if (!validation.ok) return { ok: false, kind: "local", code: validation.code, message: validation.message };
  const { clientName } = validation.client;
  if (params.responseType !== "code") return { ok: false, kind: "redirect", code: "unsupported_response_type", clientName };
  if (params.state.trim().length < 16) return { ok: false, kind: "redirect", code: "invalid_request", clientName };
  if (params.codeChallengeMethod !== "S256" || !validS256CodeChallenge(params.codeChallenge)) {
    return { ok: false, kind: "redirect", code: "invalid_request", clientName };
  }
  const resource = normalizeAuthorizeResource(request, env, params.resource);
  if (resource === "") return { ok: false, kind: "redirect", code: "invalid_target", clientName };
  try {
    return {
      ok: true,
      client: validation.client,
      clientName,
      scope: normalizeScope(params.scope),
      resource,
    };
  } catch {
    return { ok: false, kind: "redirect", code: "invalid_scope", clientName, resource };
  }
}

/**
 * GET /oauth/authorize. Returns either a redirect (login gate / error back to
 * a trusted address) or the view data for the route to render.
 */
export async function loadOAuthAuthorize(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
): Promise<AuthorizeView | Response> {
  try {
    return await loadOAuthAuthorizeView(request, db, env);
  } catch (error) {
    // The database was briefly unavailable: say so, and reloading the page tries again.
    if (!isD1Unavailable(error)) throw error;
    return withOAuthAuthorizeTelemetry(
      { kind: "error", message: D1_WRITE_UNAVAILABLE_MESSAGE, retryable: true },
      { outcome: "error", errorCode: D1_WRITE_UNAVAILABLE_CODE, stateClass: authorizeStateClass(readAuthorizeParams(new URL(request.url).searchParams).state) },
    );
  }
}

async function loadOAuthAuthorizeView(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
): Promise<AuthorizeView | Response> {
  const url = new URL(request.url);
  const issuer = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
  const params = readAuthorizeParams(url.searchParams);

  const validation = await validateAuthorizeRequest(request, db, env, params);
  if (!validation.ok && validation.kind === "local") {
    return withOAuthAuthorizeTelemetry(
      { kind: "error", message: validation.message },
      {
        outcome: "client_error",
        errorCode: validation.code,
        stateClass: authorizeStateClass(params.state),
      },
    );
  }
  if (!validation.ok) {
    return answerFaultyAuthorizeRequest(request, env, params, validation, issuer);
  }

  const firstParty = isFirstPartyAutoApprovalRequest(validation.client, params, validation);
  const identity = await getCurrentSessionIdentity(request, env);
  if (!identity) {
    const headers: Record<string, string> = { Location: loginLocation(request) };
    // Marks this request as sent to sign in, so the sign-in it comes back with can skip consent.
    if (firstParty) {
      headers["Set-Cookie"] = await firstPartyLoginMarkerCookie(env, request, params, getOAuthProviderHint(request) ?? "login_page");
    }
    return withOAuthAuthorizeTelemetry(
      new Response(null, { status: 302, headers }),
      {
        ...validatedAuthorizeTelemetry(params, validation),
        outcome: "login_redirect",
      },
    );
  }

  const userId = identity.userId;
  const loginRoute = firstParty ? await firstPartySameFlowLogin(env, request, params) : null;
  if (loginRoute) {
    return autoApproveFirstParty(request, db, env, { params, validation, identity, issuer, loginRoute });
  }

  return withOAuthAuthorizeTelemetry(
    {
      kind: "consent",
      clientName: validation.clientName,
      isClaude: isClaudeMcpOAuthClient(validation.client),
      scope: validation.scope,
      params: { ...params, scope: validation.scope, resource: validation.resource ?? "" },
      consentToken: await createConsentTransaction(db, {
        issuer,
        userId,
        params: { ...params, scope: validation.scope, resource: validation.resource ?? "" },
        expiresAt: new Date(Date.now() + OAUTH_CONSENT_TTL_MS),
      }),
    },
    {
      ...validatedAuthorizeTelemetry(params, validation, userId),
      outcome: "consent",
    },
  );
}

/**
 * Spoonjoy Apple, signed in during this request's own login round trip: mint the code without the
 * consent screen. The code goes only to Spoonjoy's own callback, and the PKCE verifier stays in the
 * app's web authentication session, so a code that reaches anything else cannot be exchanged.
 */
async function autoApproveFirstParty(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
  input: {
    params: AuthorizeRequestParams;
    validation: { scope: string; resource: string | null };
    identity: { userId: string; sessionVersion: number };
    issuer: string;
    loginRoute: FirstPartyLoginRoute;
  },
): Promise<Response> {
  const { params, validation, identity, issuer, loginRoute } = input;
  // A session from before sign-in methods were recorded has none; the property is then left out.
  const loginMethod = (await getSessionSignInMethod(request, env)) ?? undefined;
  const code = await createAuthorizationCode(db, {
    clientId: params.clientId,
    userId: identity.userId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    scope: validation.scope,
    resource: validation.resource,
    issuer,
  });
  // The session-version fence, as on the consent form: a sign out everywhere that landed after
  // this request's session was checked must not leave this code alive.
  if (!(await sessionVersionUnchanged(db, identity.userId, identity.sessionVersion))) {
    const codeHash = await hashOAuthOpaqueToken(code);
    await retryD1Write({ scope: "oauth.code_withdraw" }, () => db.oAuthAuthCode.deleteMany({ where: { codeHash } }));
    return withOAuthAuthorizeTelemetry(
      redirectBackWithError(params, "access_denied", issuer),
      {
        ...validatedAuthorizeTelemetry(params, validation, identity.userId),
        outcome: "error",
        errorCode: "access_denied",
        loginRoute,
        loginMethod,
      },
    );
  }

  const url = new URL(params.redirectUri);
  url.searchParams.set("code", code);
  url.searchParams.set("state", params.state);
  url.searchParams.set("iss", issuer);
  return withOAuthAuthorizeTelemetry(
    new Response(null, {
      status: 302,
      headers: { Location: url.toString(), "Set-Cookie": await clearFirstPartyLoginMarkerCookie(env, request) },
    }),
    {
      ...validatedAuthorizeTelemetry(params, validation, identity.userId),
      outcome: "auto_approved",
      decision: "approve",
      loginRoute,
      loginMethod,
    },
  );
}

/**
 * POST /oauth/authorize (the consent form). On approve, mint a code and
 * redirect back with it; on deny, redirect back with access_denied.
 */
export async function handleOAuthAuthorizeAction(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
): Promise<Response> {
  try {
    return await handleOAuthAuthorizeDecision(request, db, env);
  } catch (error) {
    // The database was briefly unavailable: a retryable 503. The consent screen is still valid
    // unless an earlier try consumed it, so submitting it again works.
    if (!isD1Unavailable(error)) throw error;
    return withOAuthAuthorizeTelemetry(d1UnavailableOAuthResponse(), {
      outcome: "error",
      errorCode: D1_WRITE_UNAVAILABLE_CODE,
      stateClass: "unknown",
    });
  }
}

async function handleOAuthAuthorizeDecision(
  request: Request,
  db: Database,
  env: OAuthEnv | null | undefined,
): Promise<Response> {
  const issuer = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
  const crossOrigin = crossOriginConsentResponse(request, env);
  if (crossOrigin) {
    return withOAuthAuthorizeTelemetry(crossOrigin, {
      outcome: "error",
      errorCode: "invalid_request",
      stateClass: "unknown",
    });
  }

  let form: URLSearchParams;
  try {
    form = await readLimitedFormBody(request);
  } catch (error) {
    if (error instanceof OAuthError) {
      return withOAuthAuthorizeTelemetry(oauthErrorResponse(error), {
        outcome: "error",
        errorCode: error.code,
        stateClass: "unknown",
      });
    }
    return withOAuthAuthorizeTelemetry(
      Response.json({ error: "invalid_request", error_description: "Invalid form body" }, { status: 400 }),
      {
        outcome: "error",
        errorCode: "invalid_request",
        stateClass: "unknown",
      },
    );
  }
  const decision = (form.get("decision") ?? "").toString();
  const identity = await getCurrentSessionIdentity(request, env);
  const consentToken = (form.get("consent_token") ?? "").toString();
  if (!identity || (decision !== "approve" && decision !== "deny") || !consentToken) {
    return withOAuthAuthorizeTelemetry(
      Response.json({ error: "invalid_request", error_description: "The consent transaction is invalid or expired." }, { status: 400 }),
      {
        outcome: "error",
        errorCode: "invalid_request",
        principalId: identity?.userId,
        decision: authorizeDecision(decision),
        stateClass: "unknown",
      },
    );
  }

  const userId = identity.userId;
  const now = new Date();
  const transaction = await db.oAuthConsentTransaction.findFirst({
    where: {
      tokenHash: await hashOAuthOpaqueToken(consentToken),
      userId,
      issuer,
      expiresAt: { gt: now },
    },
  });
  if (!transaction) {
    return withOAuthAuthorizeTelemetry(
      Response.json({ error: "invalid_request", error_description: "The consent transaction is invalid or expired." }, { status: 400 }),
      {
        outcome: "error",
        principalId: userId,
        decision,
        errorCode: "invalid_request",
        stateClass: "unknown",
      },
    );
  }

  const params: AuthorizeRequestParams = {
    clientId: transaction.clientId,
    redirectUri: transaction.redirectUri,
    responseType: "code",
    state: transaction.state,
    scope: transaction.scope,
    codeChallenge: transaction.codeChallenge,
    codeChallengeMethod: "S256",
    resource: transaction.resource ?? "",
  };
  const validation = await validateAuthorizeRequest(request, db, env, params);
  if (!validation.ok) {
    return withOAuthAuthorizeTelemetry(
      Response.json({ error: "invalid_request", error_description: "The consent transaction is no longer valid." }, { status: 400 }),
      {
        outcome: "error",
        clientId: params.clientId,
        principalId: userId,
        decision,
        errorCode: "invalid_request",
        stateClass: authorizeStateClass(params.state),
      },
    );
  }

  // Consuming the screen answers on whether it deleted the row. After a transient D1 error it runs
  // again, and the row being gone means an earlier try deleted it. (A second submit of the same
  // screen racing a lost try could also find it gone; the session-version fence below still holds,
  // and each code is single-use.)
  const consentGone = async () => (await db.oAuthConsentTransaction.findUnique({
    where: { tokenHash: transaction.tokenHash },
    select: { tokenHash: true },
  })) ? null : { count: 1 };
  let triedBefore = false;
  const consumeConsent = () => retryD1Write({ scope: "oauth.consent_consume", applied: consentGone }, async () => {
    // A retry that deletes nothing may follow an earlier try that landed late. A first try that
    // deletes nothing means another request consumed the screen.
    const retry = triedBefore;
    triedBefore = true;
    const result = await db.oAuthConsentTransaction.deleteMany({
      where: { tokenHash: transaction.tokenHash, userId, issuer, expiresAt: { gt: now } },
    });
    return result.count === 1 || !retry ? result : (await consentGone()) ?? result;
  });
  // Withdrawing the code deletes it by its hash, so after a transient D1 error it simply runs again.
  const withdrawCode = async (code: string) => {
    const codeHash = await hashOAuthOpaqueToken(code);
    await retryD1Write({ scope: "oauth.code_withdraw" }, () => db.oAuthAuthCode.deleteMany({ where: { codeHash } }));
  };
  const consumedError = () => withOAuthAuthorizeTelemetry(
    Response.json({ error: "invalid_request", error_description: "The consent transaction is invalid or expired." }, { status: 400 }),
    {
      ...validatedAuthorizeTelemetry(params, validation, userId),
      outcome: "error" as const,
      decision,
      errorCode: "invalid_request",
    },
  );

  if (decision === "deny") {
    if ((await consumeConsent()).count !== 1) return consumedError();
    return withOAuthAuthorizeTelemetry(
      redirectBackWithError(params, "access_denied", issuer),
      {
        ...validatedAuthorizeTelemetry(params, validation, userId),
        outcome: "denied",
        decision: authorizeDecision(decision),
        errorCode: "access_denied",
      },
    );
  }

  const code = await createAuthorizationCode(db, {
    clientId: params.clientId,
    userId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    scope: validation.scope,
    resource: validation.resource,
    issuer,
  });
  let consumed: { count: number };
  try {
    consumed = await consumeConsent();
  } catch (error) {
    await withdrawCode(code);
    throw error;
  }
  // The session-version fence: sign out everywhere or a password change that landed after this
  // request's session was checked spent every code then, before this one existed, so this one
  // must not survive it. One that lands after this check finds the code and spends it. (This
  // read is consistent with the revocation's write because D1 read replication is off.)
  if (consumed.count !== 1 || !(await sessionVersionUnchanged(db, userId, identity.sessionVersion))) {
    await withdrawCode(code);
    return consumedError();
  }

  const url = new URL(params.redirectUri);
  url.searchParams.set("code", code);
  url.searchParams.set("state", params.state);
  url.searchParams.set("iss", issuer);
  return withOAuthAuthorizeTelemetry(
    new Response(null, { status: 302, headers: { Location: url.toString() } }),
    {
      ...validatedAuthorizeTelemetry(params, validation, userId),
      outcome: "approved",
      decision: "approve",
    },
  );
}
