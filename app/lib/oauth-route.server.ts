import type { AppLoadContext } from "react-router";
import { createCookie, redirect } from "react-router";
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
import { getCurrentSessionIdentity, sanitizeSessionRedirect, signedCookieSettings, type SessionEnv } from "~/lib/session.server";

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

/** How long after its start a provider sign-in or link can finish. */
export const OAUTH_START_MS = 10 * 60 * 1000;
/** How long the browser remembers the page a start was for, so that a person who comes back later still gets it. */
const REMEMBERED_SECONDS = 60 * 60 * 24 * 30;
/** The most a browser keeps of one cookie. */
const COOKIE_CHARACTERS = 4096;
/**
 * The most a browser's whole Cookie header may hold once a start is remembered. A proxy in front of a self-hosted server
 * can refuse a header line over 8,192 characters, on every page, so this leaves room for what later requests add.
 */
export const COOKIE_HEADER_CHARACTERS = 7000;
const CALLBACK_PATHS: Record<OAuthProvider, string> = {
  apple: "/auth/apple/callback",
  github: "/auth/github/callback",
  google: "/auth/google/callback",
  oidc: "/auth/oidc/callback",
};

/**
 * What a start's cookie holds. Each start has a cookie of its own, so tabs that sign in at the same time neither replace
 * nor prolong each other's. The destination can be long, as an app's authorization request is, and the page a failure
 * returns to carries it too: `failure` keeps it once.
 */
type StoredStart = Omit<OAuthStartSessionData, "failureRedirect"> & { failure: string; failureKeepsDestination: boolean; startedAt?: number };
type FoundStart = { name: string; start: StoredStart };

/** The one cookie all starts shared until each got its own. It lasts 10 minutes, so this can go once that is live. */
const SHARED_COOKIE = "__oauth";
const cookiePrefix = (provider: OAuthProvider) => `${SHARED_COOKIE}_${provider}_`;

/** The start each callback request came back from, whose cookie goes when the callback answers. */
const cameBackFrom = new WeakMap<Request, string>();

function startCookie(name: string, request: Request, env?: SessionEnv | null) {
  // Apple posts its callback from its own site, which only SameSite=None cookies survive.
  return createCookie(name, { secrets: [signedCookieSettings(env, request).secret], sameSite: "none", path: "/", httpOnly: true, secure: true, maxAge: REMEMBERED_SECONDS });
}

const forgetCookie = (name: string, request: Request, env?: SessionEnv | null) =>
  startCookie(name, request, env).serialize("", { maxAge: 0, expires: new Date(0) });

/** The starts this browser remembers under a prefix, the latest first. */
async function rememberedStarts(request: Request, prefix: string, env?: SessionEnv | null): Promise<(FoundStart & { size: number })[]> {
  const header = request.headers.get("Cookie") ?? "";
  const pairs = header.split(";").map((pair) => pair.trim()).filter((pair) => pair.startsWith(prefix));
  const starts = await Promise.all(pairs.map(async (pair) => {
    const name = pair.slice(0, pair.indexOf("="));
    return { name, size: pair.length + "; ".length, start: (await startCookie(name, request, env).parse(header)) as StoredStart | null };
  }));
  return starts.filter((found): found is FoundStart & { size: number } => Boolean(found.start)).sort((a, b) => b.start.startedAt! - a.start.startedAt!);
}

async function sharedStart(request: Request, provider: OAuthProvider, env?: SessionEnv | null): Promise<FoundStart[]> {
  const all = (await startCookie(SHARED_COOKIE, request, env).parse(request.headers.get("Cookie"))) as Record<string, unknown> | null;
  const field = <T>(key: string) => all?.[`oauth:${provider}:${key}`] as T;
  if (!field("state")) return [];
  return [{
    name: SHARED_COOKIE,
    start: {
      state: field("state"),
      codeVerifier: field("codeVerifier"),
      nonce: field("nonce"),
      redirectUri: field("redirectUri"),
      redirectTo: field("redirectTo"),
      failure: field("failureRedirect"),
      failureKeepsDestination: field("failureKeepsDestination") === "true",
      linking: field("linking") === "true",
      linkingUserId: field("linkingUserId"),
      linkingSessionVersion: field("linkingSessionVersion"),
      inviteToken: field("inviteToken"),
    },
  }];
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

/** The page a failed start returns to, without the destination it carries when that is the start's own. */
function splitFailure(failureRedirect: string, redirectTo: string): Pick<StoredStart, "failure" | "failureKeepsDestination"> {
  const failure = new URL(failureRedirect, "http://spoonjoy.local");
  if (failure.searchParams.get("redirectTo") !== redirectTo) return { failure: failureRedirect, failureKeepsDestination: false };
  failure.searchParams.delete("redirectTo");
  return { failure: `${failure.pathname}${failure.search}`, failureKeepsDestination: true };
}

/** The Set-Cookie value that remembers a start. */
export async function commitOAuthStartSession(
  request: Request,
  provider: OAuthProvider,
  data: OAuthStartSessionData,
  env?: SessionEnv | null
): Promise<string> {
  const { failureRedirect, ...rest } = data;
  const start: StoredStart = { ...rest, ...splitFailure(failureRedirect, data.redirectTo), startedAt: Date.now() };
  const cookie = startCookie(`${cookiePrefix(provider)}${data.state.slice(0, 12)}`, request, env);
  const home = data.linking ? "/account/settings" : "/recipes";
  // Too long an address to keep doesn't stop the sign-in: it ends on the page a sign-in without one does.
  const shorter = [
    { ...start, redirectTo: home, failureKeepsDestination: false },
    { ...start, redirectTo: home, failureKeepsDestination: false, failure: "/login", inviteToken: undefined },
  ];
  const fits = async (candidate: StoredStart) => {
    // Generated state, verifier and nonce use base64url characters. Normalize them so their random contents cannot
    // change the decision; reserve the longest percent-encoded SHA-256 signature (42 escaped characters and one safe).
    const normalize = (value: string | undefined) => value?.replace(/./g, "a");
    const value = await cookie.serialize({
      ...candidate,
      state: normalize(candidate.state),
      codeVerifier: normalize(candidate.codeVerifier),
      nonce: normalize(candidate.nonce),
    });
    const end = value.indexOf(";");
    const signatureLength = end - value.lastIndexOf(".", end) - 1;
    return value.length - signatureLength + 127 <= COOKIE_CHARACTERS;
  };
  let chosen = start;
  for (const less of shorter) if (!await fits(chosen)) chosen = less;
  return cookie.serialize(chosen);
}

/** Sends the browser to the provider, remembering this start and as many of the latest others as there is room for. */
export async function redirectToProvider(
  request: Request,
  provider: OAuthProvider,
  authorizationUrl: URL,
  data: OAuthStartSessionData,
  env?: SessionEnv | null
): Promise<Response> {
  const cookie = await commitOAuthStartSession(request, provider, data, env);
  const response = redirectTo(authorizationUrl.toString(), { "Set-Cookie": cookie });
  const others = await rememberedStarts(request, `${SHARED_COOKIE}_`, env);
  const everythingElse = (request.headers.get("Cookie") ?? "").length - others.reduce((sum, { size }) => sum + size, 0);
  let size = cookie.length + everythingElse;
  for (const other of others) {
    size += other.size;
    if (size > COOKIE_HEADER_CHARACTERS) response.headers.append("Set-Cookie", await forgetCookie(other.name, request, env));
  }
  return response;
}

/**
 * The start a callback came back from: the one with the `state` the provider handed back, or the provider's latest when it
 * handed back none.
 */
export async function readOAuthStartSession(
  request: Request,
  provider: OAuthProvider,
  env?: SessionEnv | null,
  state?: string | null
): Promise<OAuthStartSessionData | null> {
  const starts: FoundStart[] = [...(await rememberedStarts(request, cookiePrefix(provider), env)), ...(await sharedStart(request, provider, env))];
  const found = state ? starts.find(({ start }) => start.state === state) : starts[0];
  if (!found) return null;
  cameBackFrom.set(request, found.name);

  const { startedAt, failure, failureKeepsDestination, redirectTo: destination, ...rest } = found.start;
  const redirectTo = sanitizeInternalRedirect(destination, "/recipes");
  const failureRedirect = sanitizeInternalRedirect(failure, "/login");
  const ways = {
    redirectTo,
    failureRedirect: failureKeepsDestination ? withDestination(failureRedirect, redirectTo) : failureRedirect,
    linking: rest.linking,
  };
  // An empty state matches no callback, so only the way back is left of a start that is over: nobody can finish what
  // somebody else left open on this computer. The shared cookie ends by itself.
  if (startedAt && Date.now() - startedAt > OAUTH_START_MS) return { state: "", ...ways };
  return { ...rest, ...ways };
}

export function appendOAuthError(redirectTo: string, error: string | undefined): string {
  const url = new URL(redirectTo, "http://spoonjoy.local");
  url.searchParams.set("oauthError", error || "oauth_error");
  return `${url.pathname}${url.search}`;
}

export async function redirectWithOAuthError(
  request: Request,
  failureRedirect: string,
  error: string | undefined,
  env?: SessionEnv | null
) {
  const response = redirectTo(appendOAuthError(failureRedirect, error));
  await forgetOAuthStart(response, request, env);
  return response;
}

/** Forgets the start a callback came back from (`readOAuthStartSession`), now that it has its answer. Others stay. */
export async function forgetOAuthStart(response: Response, request: Request, env?: SessionEnv | null): Promise<void> {
  const name = cameBackFrom.get(request);
  if (name) response.headers.append("Set-Cookie", await forgetCookie(name, request, env));
}

export function isValidOAuthState(storedState: string | undefined, callbackState: string | null) {
  return Boolean(storedState && callbackState && storedState === callbackState);
}
