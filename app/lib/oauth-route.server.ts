import type { AppLoadContext, Session } from "react-router";
import { redirect } from "react-router";
import { generateState } from "arctic";
import { requestCanonicalOrigin } from "~/lib/canonical-host.server";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import type {
  AppleOAuthCallbackConfig,
  AppleOAuthCallbackMode,
  OAuthEnv,
} from "~/lib/env.server";
import type { RegisteredOAuthClient } from "~/lib/oauth-server.server";
import {
  isCanonicalOAuthClientRegistration,
  SPOONJOY_APPLE_OAUTH_CLIENT_NAME,
  SPOONJOY_APPLE_OAUTH_REDIRECT_URI,
} from "~/lib/oauth-server.server";
import { getCloudflareEnv } from "~/lib/route-platform.server";
import { getCurrentSessionIdentity, getOAuthSessionStorage, sanitizeSessionRedirect, type SessionEnv } from "~/lib/session.server";

export type OAuthProvider = "google" | "github" | "apple" | "oidc";
export type OAuthProviderHint = Extract<OAuthProvider, "google" | "github">;

export interface OAuthStartSessionData {
  state: string;
  codeVerifier?: string;
  /** OpenID Connect's nonce, which the provider's ID token must carry back. */
  nonce?: string;
  redirectUri?: string;
  redirectTo: string;
  failureRedirect: string;
  linking: boolean;
  linkingUserId?: string;
  // Session version of the user who started linking, so a callback that falls
  // back to linkingUserId can refuse a session revoked in the meantime.
  linkingSessionVersion?: number;
  // The invite link a sign-up on a self-hosted server started from (`?invite=`), which the
  // account-creation gate takes in place of open sign-ups. Never kept for linking.
  inviteToken?: string;
}

const OAUTH_SESSION_PREFIX = "oauth";
/**
 * How long after its start a provider sign-in or link can finish. The cookie lasts longer, so that a person who comes
 * back later still gets the page they came for, but nobody can finish what somebody else left open on this computer.
 */
export const OAUTH_START_MS = 10 * 60 * 1000;
const CALLBACK_PATHS: Record<OAuthProvider, string> = {
  apple: "/auth/apple/callback",
  github: "/auth/github/callback",
  google: "/auth/google/callback",
  oidc: "/auth/oidc/callback",
};

const PROVIDERS = Object.keys(CALLBACK_PATHS) as OAuthProvider[];

function oauthSessionKey(provider: OAuthProvider, key: keyof OAuthStartSessionData | "failureKeepsDestination" | "startedAt") {
  return `${OAUTH_SESSION_PREFIX}:${provider}:${key}`;
}

/** Whether a provider's start is too old to finish. */
function startIsOver(session: Session, provider: OAuthProvider): boolean {
  const startedAt = session.get(oauthSessionKey(provider, "startedAt"));
  // A start from before this was recorded has a cookie that lasts 10 minutes itself.
  return typeof startedAt === "number" && Date.now() - startedAt > OAUTH_START_MS;
}

export function generateOAuthState(): string {
  return generateState();
}

export function getOAuthEnv(context: AppLoadContext): OAuthEnv {
  return (getCloudflareEnv(context) ?? process.env) as OAuthEnv;
}

function oauthCallbackOrigin(request: Request, baseUrl?: string | null): string {
  return baseUrl ? resolveIssuerOrigin(request.url, baseUrl) : requestCanonicalOrigin(request);
}

export function buildOAuthCallbackUrl(
  request: Request,
  provider: OAuthProvider,
  baseUrl?: string | null,
): string {
  return `${oauthCallbackOrigin(request, baseUrl)}${CALLBACK_PATHS[provider]}`;
}

/**
 * ⚠️ SOURCE OF TRUTH — this path MUST exactly match a Return URL registered on
 * the Apple Service ID `app.spoonjoy.client` in the Apple Developer portal
 * (Identifiers → Service IDs → Sign In with Apple → Configure → Return URLs).
 *
 * The Service ID is registered with the original RedwoodJS dbAuth-oauth plugin's
 * endpoint `${RWJS_API_URL}/auth/oauth`, which on spoonjoy.app resolves to
 * `/.redwood/functions/auth/oauth`. v2 keeps a compatibility route there
 * (`routes/redwood-functions-auth-oauth.tsx`) that dispatches Apple's
 * `form_post` callback to `handleAppleCallback`.
 *
 * Apple validates `redirect_uri` against this registration and rejects any
 * mismatch with `invalid_request` ON ITS OWN sign-in screen (so no amount of
 * server-side testing of "the code builds URL X" catches a wrong value — only
 * matching the portal does). DO NOT change this path without first adding the
 * new URL to the Service ID's Return URLs. Guarded by:
 *   - the golden pin test in test/lib/oauth-route.server.test.ts, and
 *   - scripts/smoke-apple-oauth.ts (hits Apple's real authorize endpoint).
 */
export const APPLE_LEGACY_RETURN_PATH = "/.redwood/functions/auth/oauth";
export const APPLE_CLEAN_RETURN_PATH = "/auth/apple/callback";

// Backward-compatible export for code and tests that pin the currently
// registered legacy Service ID return path.
export const APPLE_REGISTERED_RETURN_PATH = APPLE_LEGACY_RETURN_PATH;

/**
 * Build the Apple `redirect_uri` Apple will accept. `method` is `loginWithApple`
 * for sign-in/up and `linkAppleAccount` when linking an existing account.
 */
export function buildAppleReturnUrl(
  request: Request,
  method: "loginWithApple" | "linkAppleAccount",
  mode: AppleOAuthCallbackMode = "legacy",
  baseUrl?: string | null,
): string {
  const origin = oauthCallbackOrigin(request, baseUrl);
  if (mode === "clean") {
    return `${origin}${APPLE_CLEAN_RETURN_PATH}`;
  }

  return `${origin}${APPLE_LEGACY_RETURN_PATH}?method=${method}`;
}

export function buildRegisteredAppleReturnUrls(
  request: Request,
  method: "loginWithApple" | "linkAppleAccount",
  config: AppleOAuthCallbackConfig,
  baseUrl?: string | null,
): string[] {
  const registered = [buildAppleReturnUrl(request, method, "legacy", baseUrl)];
  if (config.cleanCallbackRegistered) {
    registered.push(buildAppleReturnUrl(request, method, "clean", baseUrl));
  }
  return registered;
}

export function redirectTo(location: string, headers?: HeadersInit) {
  return new Response(null, {
    status: 302,
    headers: {
      ...headers,
      Location: location,
    },
  });
}

export function sanitizeInternalRedirect(value: string | null | undefined, fallback: string): string {
  return sanitizeSessionRedirect(value, fallback);
}

export function getOAuthProviderHint(request: Request): OAuthProviderHint | null {
  const providerHints = new URL(request.url).searchParams.getAll("provider");
  if (providerHints.length !== 1) return null;

  const provider = providerHints[0];
  return provider === "google" || provider === "github" ? provider : null;
}

export function resolveOAuthProviderHintStartPath(
  request: Request,
  client: RegisteredOAuthClient | null,
): string | null {
  const url = new URL(request.url);
  const provider = getOAuthProviderHint(request);
  if (!provider) return null;
  if (
    !client
    || !isCanonicalOAuthClientRegistration(
      client,
      SPOONJOY_APPLE_OAUTH_CLIENT_NAME,
      SPOONJOY_APPLE_OAUTH_REDIRECT_URI,
    )
    || url.searchParams.get("redirect_uri") !== SPOONJOY_APPLE_OAUTH_REDIRECT_URI
  ) {
    return null;
  }

  const returnTo = `${url.pathname}${url.search}`;
  const failureRedirect = `/login?${new URLSearchParams({ redirectTo: returnTo })}`;
  const providerParams = new URLSearchParams({ redirectTo: returnTo, failureRedirect });
  return `/auth/${provider}?${providerParams}`;
}

function sameOriginReferer(request: Request): URL | null {
  const referer = request.headers.get("Referer") || request.referrer;
  if (!referer || referer === "about:client") return null;

  try {
    const requestUrl = new URL(request.url);
    const refererUrl = new URL(referer);
    return refererUrl.origin === requestUrl.origin ? refererUrl : null;
  } catch {
    return null;
  }
}

/** The page a failed sign-in returns to, carrying the page the person came for, so signing in another way opens it. */
function withDestination(failureRedirect: string, destination: string): string {
  const url = new URL(failureRedirect, "http://spoonjoy.local");
  url.searchParams.set("redirectTo", destination);
  return `${url.pathname}${url.search}`;
}

export function resolveOAuthStartSessionData(
  request: Request,
  state: string,
  options?: { codeVerifier?: string; nonce?: string }
): OAuthStartSessionData {
  const url = new URL(request.url);
  const refererUrl = sameOriginReferer(request);
  const linking = url.searchParams.get("linking") === "true";
  const refererPath = refererUrl?.pathname;
  const failurePage = refererPath === "/signup" ? "/signup" : "/login";
  const defaultRedirectTo = linking ? "/account/settings" : "/recipes";

  const requestedRedirectTo =
    url.searchParams.get("redirectTo") ?? refererUrl?.searchParams.get("redirectTo");
  const safeRequestedRedirect = sanitizeInternalRedirect(requestedRedirectTo, "");
  const failureRedirect = sanitizeInternalRedirect(url.searchParams.get("failureRedirect"), failurePage);
  const inviteToken = url.searchParams.get("invite")?.trim();

  return {
    state,
    codeVerifier: options?.codeVerifier,
    ...(options?.nonce ? { nonce: options.nonce } : {}),
    redirectTo: sanitizeInternalRedirect(requestedRedirectTo, defaultRedirectTo),
    failureRedirect: linking
      ? "/account/settings"
      : safeRequestedRedirect ? withDestination(failureRedirect, safeRequestedRedirect) : failureRedirect,
    linking,
    ...(inviteToken && !linking ? { inviteToken } : {}),
  };
}

export async function assertCanStartOAuthLinking(
  request: Request,
  data: OAuthStartSessionData,
  env?: SessionEnv | null
) {
  if (!data.linking) return null;

  const identity = await getCurrentSessionIdentity(request, env);
  if (identity) {
    data.linkingUserId = identity.userId;
    data.linkingSessionVersion = identity.sessionVersion;
    return null;
  }

  return redirect("/login?redirectTo=/account/settings&oauthError=login_required");
}

export async function commitOAuthStartSession(
  request: Request,
  provider: OAuthProvider,
  data: OAuthStartSessionData,
  env?: SessionEnv | null
): Promise<string> {
  const storage = getOAuthSessionStorage(env);
  const session = await storage.getSession(request.headers.get("Cookie"));

  // The cookie has room for one long destination, so starts that are over make way for this one.
  const over = PROVIDERS.filter((other) => startIsOver(session, other)).map((other) => `${OAUTH_SESSION_PREFIX}:${other}:`);
  for (const key of Object.keys(session.data)) if (over.some((prefix) => key.startsWith(prefix))) session.unset(key);

  session.set(oauthSessionKey(provider, "startedAt"), Date.now());
  session.set(oauthSessionKey(provider, "state"), data.state);
  session.set(oauthSessionKey(provider, "redirectTo"), data.redirectTo);
  // The destination can be long, as an app's authorization request is, and the cookie holds 4,096 characters: keep it once.
  const failure = new URL(data.failureRedirect, "http://spoonjoy.local");
  if (failure.searchParams.get("redirectTo") === data.redirectTo) {
    failure.searchParams.delete("redirectTo");
    session.set(oauthSessionKey(provider, "failureRedirect"), `${failure.pathname}${failure.search}`);
    session.set(oauthSessionKey(provider, "failureKeepsDestination"), "true");
  } else {
    session.set(oauthSessionKey(provider, "failureRedirect"), data.failureRedirect);
    session.unset(oauthSessionKey(provider, "failureKeepsDestination"));
  }
  session.set(oauthSessionKey(provider, "linking"), data.linking ? "true" : "false");

  if (data.codeVerifier) {
    session.set(oauthSessionKey(provider, "codeVerifier"), data.codeVerifier);
  } else {
    session.unset(oauthSessionKey(provider, "codeVerifier"));
  }

  if (data.nonce) {
    session.set(oauthSessionKey(provider, "nonce"), data.nonce);
  } else {
    session.unset(oauthSessionKey(provider, "nonce"));
  }

  if (data.redirectUri) {
    session.set(oauthSessionKey(provider, "redirectUri"), data.redirectUri);
  } else {
    session.unset(oauthSessionKey(provider, "redirectUri"));
  }

  if (data.inviteToken) {
    session.set(oauthSessionKey(provider, "inviteToken"), data.inviteToken);
  } else {
    session.unset(oauthSessionKey(provider, "inviteToken"));
  }

  if (data.linkingUserId) {
    session.set(oauthSessionKey(provider, "linkingUserId"), data.linkingUserId);
  } else {
    session.unset(oauthSessionKey(provider, "linkingUserId"));
  }

  if (data.linkingSessionVersion !== undefined) {
    session.set(oauthSessionKey(provider, "linkingSessionVersion"), data.linkingSessionVersion);
  } else {
    session.unset(oauthSessionKey(provider, "linkingSessionVersion"));
  }

  return storage.commitSession(session);
}

export async function readOAuthStartSession(
  request: Request,
  provider: OAuthProvider,
  env?: SessionEnv | null
): Promise<OAuthStartSessionData | null> {
  const session = await getOAuthSessionStorage(env).getSession(request.headers.get("Cookie"));
  const state = session.get(oauthSessionKey(provider, "state"));

  if (typeof state !== "string" || !state) {
    return null;
  }

  const codeVerifier = session.get(oauthSessionKey(provider, "codeVerifier"));
  const redirectTo = session.get(oauthSessionKey(provider, "redirectTo"));
  const nonce = session.get(oauthSessionKey(provider, "nonce"));
  const redirectUri = session.get(oauthSessionKey(provider, "redirectUri"));
  const storedFailure = session.get(oauthSessionKey(provider, "failureRedirect"));
  const failureKeepsDestination = session.get(oauthSessionKey(provider, "failureKeepsDestination")) === "true";
  const linking = session.get(oauthSessionKey(provider, "linking"));
  const linkingUserId = session.get(oauthSessionKey(provider, "linkingUserId"));
  const linkingSessionVersion = session.get(oauthSessionKey(provider, "linkingSessionVersion"));
  const inviteToken = session.get(oauthSessionKey(provider, "inviteToken"));

  const destination = sanitizeInternalRedirect(typeof redirectTo === "string" ? redirectTo : null, "/recipes");
  const failureRedirect = sanitizeInternalRedirect(typeof storedFailure === "string" ? storedFailure : null, "/login");

  const ways = {
    redirectTo: destination,
    failureRedirect: failureKeepsDestination ? withDestination(failureRedirect, destination) : failureRedirect,
    linking: linking === "true",
  };
  // An empty state matches no callback, so only the way back is left of a start that is over.
  if (startIsOver(session, provider)) return { state: "", ...ways };

  return {
    state,
    codeVerifier: typeof codeVerifier === "string" ? codeVerifier : undefined,
    ...(typeof nonce === "string" && nonce ? { nonce } : {}),
    redirectUri: typeof redirectUri === "string" ? redirectUri : undefined,
    ...ways,
    linkingUserId: typeof linkingUserId === "string" ? linkingUserId : undefined,
    linkingSessionVersion: typeof linkingSessionVersion === "number" ? linkingSessionVersion : undefined,
    ...(typeof inviteToken === "string" && inviteToken ? { inviteToken } : {}),
  };
}

export function appendOAuthError(redirectTo: string, error: string | undefined): string {
  const url = new URL(redirectTo, "http://spoonjoy.local");
  url.searchParams.set("oauthError", error || "oauth_error");
  return `${url.pathname}${url.search}`;
}

export async function redirectWithOAuthError(
  request: Request,
  provider: OAuthProvider,
  failureRedirect: string,
  error: string | undefined,
  env?: SessionEnv | null
) {
  return redirectTo(appendOAuthError(failureRedirect, error), {
    "Set-Cookie": await destroyOAuthStartSession(request, env),
  });
}

export async function destroyOAuthStartSession(
  request: Request,
  env?: SessionEnv | null
): Promise<string> {
  const storage = getOAuthSessionStorage(env);
  const session = await storage.getSession(request.headers.get("Cookie"));
  return storage.destroySession(session);
}

export function isValidOAuthState(storedState: string | undefined, callbackState: string | null) {
  return Boolean(storedState && callbackState && storedState === callbackState);
}
