/**
 * Baseline security response headers + a mode-controlled Content-Security-Policy,
 * applied to every Worker response by {@link withSecurityHeaders}.
 *
 * Static headers (never depend on per-request state):
 * - `Strict-Transport-Security` — pin HTTPS for two years (incl. subdomains).
 *   Ignored by browsers over plain HTTP, so local dev is unaffected.
 * - `X-Content-Type-Options: nosniff` — stop MIME sniffing.
 * - `X-Frame-Options: DENY` — Spoonjoy is never meant to be framed; blocks
 *   clickjacking. (Kept alongside, not replaced by, the CSP.)
 * - `Referrer-Policy` — send only the origin on cross-origin navigations.
 * - `Permissions-Policy` — drop powerful features the app doesn't use. It
 *   intentionally does NOT touch `publickey-credentials-*`, so passkeys keep
 *   their default `self` allowance.
 *
 * `SPOONJOY_CSP_MODE=report-only` emits
 * `Content-Security-Policy-Report-Only`; every other runtime value fails closed
 * to `Content-Security-Policy`.
 *
 * `script-src` is **nonce-based**: a per-request nonce ({@link generateNonce},
 * generated once in `workers/app.ts`) is threaded both into this header AND into
 * the SSR shell's inline `<script>`s (theme-flash guard + React Router's
 * `<Scripts>`/`<ScrollRestoration>`, via `AppLoadContext` → `NonceContext`), and
 * `'unsafe-inline'` is dropped from `script-src`, so any inline script lacking
 * the nonce is rejected or reported according to the selected mode. `style-src`
 * deliberately KEEPS `'unsafe-inline'`: a CSP nonce covers
 * `<style>` elements but NOT inline `style="…"` attributes, which React emits
 * everywhere — so a nonce cannot replace `'unsafe-inline'` for styles.
 */

/**
 * CSP directives, keyed in serialization order. `script-src` varies with the
 * per-request `nonce`; every other directive is static except PostHog origins.
 * Each non-`self` origin is justified against a real dependency: PostHog
 * (configured ingestion + asset origins). The web fonts are the app's own
 * assets (app/styles/fonts.css), so styles and fonts need only `self`. `img-src` stays broad (`https:`)
 * because legacy/imported recipe and profile images can still be external.
 */
const DEFAULT_POSTHOG_INGEST_ORIGIN = "https://us.i.posthog.com";
const DEFAULT_POSTHOG_ASSETS_ORIGIN = "https://us-assets.i.posthog.com";
export const OAUTH_FORM_ACTION_ORIGIN_HEADER = "X-Spoonjoy-OAuth-Form-Action-Origin";

interface PostHogCspEnv {
  VITE_POSTHOG_HOST?: string | null;
}

export interface PostHogCspOrigins {
  ingestOrigin: string;
  assetsOrigin: string;
}

interface WranglerPostHogEnvironment {
  vars?: unknown;
}

interface WranglerPostHogConfig extends WranglerPostHogEnvironment {
  env?: unknown;
}

function safeHttpsOrigin(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;

  if (/\s/.test(value) || !URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) {
    return null;
  }
  return url.origin;
}

function postHogAssetsOriginFor(ingestOrigin: string): string {
  const url = new URL(ingestOrigin);
  const postHogIngest = url.hostname.match(/^([a-z0-9-]+)\.i\.posthog\.com$/i);
  if (postHogIngest) {
    return `https://${postHogIngest[1].toLowerCase()}-assets.i.posthog.com`;
  }
  return ingestOrigin;
}

export function resolvePostHogCspOrigins(env?: PostHogCspEnv | null): PostHogCspOrigins {
  const ingestOrigin = safeHttpsOrigin(env?.VITE_POSTHOG_HOST) ?? DEFAULT_POSTHOG_INGEST_ORIGIN;
  return {
    ingestOrigin,
    assetsOrigin: postHogAssetsOriginFor(ingestOrigin),
  };
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function resolvePostHogBuildHost(
  wrangler: WranglerPostHogConfig,
  environment?: string,
): string {
  const root = objectValue(wrangler);
  const environmentConfig = environment
    ? objectValue(objectValue(root?.env)?.[environment])
    : root;
  if (!environmentConfig) {
    throw new Error(`Wrangler environment ${environment ?? "production"} is missing.`);
  }

  const configured = objectValue(environmentConfig.vars)?.VITE_POSTHOG_HOST;
  const raw = typeof configured === "string" ? configured : "";
  const origin = safeHttpsOrigin(raw);
  if (!origin || raw !== origin) {
    throw new Error(
      `Wrangler environment ${environment ?? "production"} must define an origin-only HTTPS VITE_POSTHOG_HOST.`,
    );
  }
  return origin;
}

function uniqueSources(sources: readonly string[]): readonly string[] {
  return Array.from(new Set(sources));
}

function safeOAuthFormActionOrigin(raw: string | null): string | null {
  const value = (raw ?? "").trim();
  if (!value || /\s/.test(value) || !URL.canParse(value)) return null;

  const url = new URL(value);
  if (value !== url.origin || url.username || url.password || !url.hostname) return null;
  if (url.protocol === "https:") return url.origin;
  if (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  ) {
    return url.origin;
  }
  return null;
}

function cspDirectives(
  nonce?: string,
  env?: PostHogCspEnv | null,
  formActionOrigin?: string | null,
): Record<string, readonly string[]> {
  const postHog = resolvePostHogCspOrigins(env);
  const oauthFormActionOrigin = safeOAuthFormActionOrigin(formActionOrigin ?? null);
  return {
    "default-src": ["'self'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "form-action": uniqueSources([
      "'self'",
      ...(oauthFormActionOrigin ? [oauthFormActionOrigin] : []),
    ]),
    "script-src": nonce
      ? uniqueSources(["'self'", `'nonce-${nonce}'`, postHog.assetsOrigin])
      : uniqueSources(["'self'", postHog.assetsOrigin]),
    "style-src": ["'self'", "'unsafe-inline'"],
    "font-src": ["'self'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "connect-src": uniqueSources(["'self'", postHog.ingestOrigin, postHog.assetsOrigin]),
    "report-uri": ["/csp-report"],
    // Modern Reporting API: `report-to` names a group defined by the
    // `Reporting-Endpoints` response header (see SECURITY_HEADERS). Kept
    // alongside the deprecated-but-still-supported `report-uri` so violations
    // are reported across both legacy and current browsers (Chrome has
    // deprecated `report-uri`).
    "report-to": ["csp-endpoint"],
  };
}

/**
 * Serialize the CSP for a response. Pass the per-request `nonce` for
 * HTML renders (so the SSR inline scripts validate); omit it for non-HTML
 * responses (redirects, CORS preflight, resource routes) which carry no inline
 * script and therefore need no nonce in `script-src`.
 */
function serializeContentSecurityPolicy(
  nonce?: string,
  env?: PostHogCspEnv | null,
  formActionOrigin?: string | null,
): string {
  return Object.entries(cspDirectives(nonce, env, formActionOrigin))
    .map(([directive, sources]) => [directive, ...sources].join(" "))
    .join("; ");
}

// Every response carries a CSP, and all of it but the nonce depends only on configuration
// (the PostHog host). Serializing it means parsing and validating that host as a URL, so
// each isolate keeps the serialized policy per host, split around the nonce, and a request
// only joins the pieces. Responses that name an OAuth form-action origin are rare and are
// serialized in full, so the cache holds one entry per configured host.
const NONCE_MARKER = "spoonjoy-csp-nonce-marker";
const cachedPolicies = new Map<string, { withNonce: readonly [string, string]; withoutNonce: string }>();

function cachedPolicyFor(env?: PostHogCspEnv | null) {
  const key = env?.VITE_POSTHOG_HOST ?? "";
  let policy = cachedPolicies.get(key);
  if (!policy) {
    const parts = serializeContentSecurityPolicy(NONCE_MARKER, env).split(NONCE_MARKER);
    // The split is only correct if the nonce appears exactly once. If a second directive
    // took the nonce, or a configured host contained the marker, joining two pieces would
    // silently drop the rest of the policy, so refuse to cache it instead.
    if (parts.length !== 2) {
      throw new Error(`The CSP nonce marker appears ${parts.length - 1} times; expected exactly once.`);
    }
    policy = { withNonce: [parts[0]!, parts[1]!], withoutNonce: serializeContentSecurityPolicy(undefined, env) };
    cachedPolicies.set(key, policy);
  }
  return policy;
}

export function buildContentSecurityPolicy(
  nonce?: string,
  env?: PostHogCspEnv | null,
  formActionOrigin?: string | null,
): string {
  if (formActionOrigin) {
    return serializeContentSecurityPolicy(nonce, env, formActionOrigin);
  }
  const policy = cachedPolicyFor(env);
  return nonce ? `${policy.withNonce[0]}${nonce}${policy.withNonce[1]}` : policy.withoutNonce;
}

export type ContentSecurityPolicyMode = "enforce" | "report-only";

interface ContentSecurityPolicyEnv {
  SPOONJOY_CSP_MODE?: string | null;
  VITE_POSTHOG_HOST?: string | null;
}

export function resolveContentSecurityPolicyMode(
  env?: ContentSecurityPolicyEnv | null,
): ContentSecurityPolicyMode {
  return env?.SPOONJOY_CSP_MODE === "report-only" ? "report-only" : "enforce";
}

/**
 * A fresh per-request CSP nonce: 16 cryptographically-random bytes, base64.
 * Generated once per request in `workers/app.ts` and used for BOTH the CSP
 * `script-src` here and the SSR inline `<script>` nonces (threaded via
 * `AppLoadContext`), so the two always match.
 */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Whether a browser treats the URL's origin as potentially trustworthy (HTTPS, or a loopback
 * address over http), the origins where it honours the opener policy.
 */
export function isPotentiallyTrustworthy(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:") return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

const AUTHORIZE_PREFIX = "/oauth/authorize?";
/** `CLAUDE_MCP_REDIRECT_URI`, kept here because the Vite config loads this file on its own. */
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/**
 * Claude's origin on a sign-in page that a connection request from Claude led to. A faulty request
 * is answered to Claude right after the sign-in, and until the page's script has started the browser
 * submits the form itself, following that redirect only where `form-action` allows.
 */
function signInFormActionOrigin(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.pathname !== "/login" && url.pathname !== "/signup") return null;
  const redirectTo = url.searchParams.get("redirectTo");
  if (!redirectTo?.startsWith(AUTHORIZE_PREFIX)) return null;
  const callback = new URLSearchParams(redirectTo.slice(AUTHORIZE_PREFIX.length)).get("redirect_uri");
  return callback === CLAUDE_CALLBACK ? new URL(CLAUDE_CALLBACK).origin : null;
}

/** Static, nonce-independent security headers. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // Isolate the browsing context from cross-origin windows (defense-in-depth vs
  // tabnabbing / cross-window XS-Leaks). `allow-popups` keeps any popups the app
  // opens working; Spoonjoy uses redirect-based OAuth and `noopener` popups, so
  // it never relies on a cross-origin `window.opener`.
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  // Defines the `csp-endpoint` reporting group named by the CSP `report-to`
  // directive — points modern browsers' Reporting API at the same sink route.
  "Reporting-Endpoints": 'csp-endpoint="/csp-report"',
};

/**
 * Return a copy of `response` with the baseline security headers + the selected
 * CSP mode added. Pass the per-request `nonce` for HTML renders so the CSP's
 * nonce-based `script-src` matches the SSR inline-script nonces.
 *
 * Rebuilds the response so a streamed SSR body, a redirect (null body +
 * `Location`), or an immutable `Response.redirect` result all pick the headers
 * up uniformly. Existing headers are preserved; the security headers win on
 * any key collision, except an explicit `Referrer-Policy: no-referrer`, which
 * is stricter than the baseline for sensitive callback routes.
 */
export function withSecurityHeaders(
  response: Response,
  nonce?: string,
  env?: ContentSecurityPolicyEnv | null,
  requestUrl?: string,
): Response {
  const headers = new Headers(response.headers);
  const oauthFormActionOrigin = headers.get(OAUTH_FORM_ACTION_ORIGIN_HEADER)
    ?? (requestUrl ? signInFormActionOrigin(requestUrl) : null);
  headers.delete(OAUTH_FORM_ACTION_ORIGIN_HEADER);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (name === "Referrer-Policy" && headers.get(name)?.trim().toLowerCase() === "no-referrer") {
      continue;
    }
    headers.set(name, value);
  }
  // A browser ignores the opener policy on an origin it doesn't trust, such as a self-hosted server
  // at a plain http:// network address, and logs an error for every page that sends it.
  if (requestUrl && !isPotentiallyTrustworthy(requestUrl)) headers.delete("Cross-Origin-Opener-Policy");
  const cspHeaderName = resolveContentSecurityPolicyMode(env) === "enforce"
    ? "Content-Security-Policy"
    : "Content-Security-Policy-Report-Only";
  headers.delete("Content-Security-Policy");
  headers.delete("Content-Security-Policy-Report-Only");
  headers.set(cspHeaderName, buildContentSecurityPolicy(nonce, env, oauthFormActionOrigin));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
