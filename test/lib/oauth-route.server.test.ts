// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  APPLE_CLEAN_RETURN_PATH,
  APPLE_LEGACY_RETURN_PATH,
  APPLE_REGISTERED_RETURN_PATH,
  appendOAuthError,
  assertCanStartOAuthLinking,
  buildAppleReturnUrl,
  buildRegisteredAppleReturnUrls,
  buildOAuthCallbackUrl,
  commitOAuthStartSession,
  generateOAuthState,
  getOAuthEnv,
  isValidOAuthState,
  readOAuthStartSession,
  redirectWithOAuthError,
  resolveOAuthProviderHintStartPath,
  resolveOAuthStartSessionData,
  sanitizeInternalRedirect,
} from "~/lib/oauth-route.server";
import { oauthSessionStorage, sessionStorage } from "~/lib/session.server";
import { ensureSessionUser } from "../helpers/session-user";

function cookieHeader(setCookie: string) {
  return setCookie.split(";")[0];
}

describe("oauth-route.server", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("generates a state token", () => {
    const state = generateOAuthState();
    expect(typeof state).toBe("string");
    expect(state.length).toBeGreaterThan(0);
  });

  it("returns Cloudflare env when present and process.env otherwise", () => {
    const env = { GOOGLE_CLIENT_ID: "cf-client" } as Env;
    expect(getOAuthEnv({ cloudflare: { env } })).toBe(env);
    expect(getOAuthEnv({ cloudflare: { env: null } })).toBe(process.env);
    expect(getOAuthEnv({})).toBe(process.env);
  });

  it("builds provider callback URLs from request origin", () => {
    const request = new Request("https://spoonjoy.app/auth/google");
    expect(buildOAuthCallbackUrl(request, "google")).toBe(
      "https://spoonjoy.app/auth/google/callback"
    );
    expect(buildOAuthCallbackUrl(request, "github")).toBe(
      "https://spoonjoy.app/auth/github/callback"
    );
    expect(buildOAuthCallbackUrl(request, "apple")).toBe(
      "https://spoonjoy.app/auth/apple/callback"
    );
  });

  // GOLDEN / SOURCE-OF-TRUTH PIN: this exact value must match the Return URL
  // registered on the Apple Service ID `app.spoonjoy.client`. If this assertion
  // fails, Sign in with Apple is broken in production (Apple rejects the
  // redirect_uri with invalid_request). Do not "fix" the test by changing the
  // expected string — change it only after updating the Apple Developer portal,
  // and re-run scripts/smoke-apple-oauth.ts against the live endpoint.
  it("pins the Apple redirect_uri to the registered Service ID Return URL", () => {
    expect(APPLE_LEGACY_RETURN_PATH).toBe("/.redwood/functions/auth/oauth");
    expect(APPLE_REGISTERED_RETURN_PATH).toBe("/.redwood/functions/auth/oauth");
    expect(APPLE_CLEAN_RETURN_PATH).toBe("/auth/apple/callback");
    const request = new Request("https://spoonjoy.app/auth/apple");
    expect(buildAppleReturnUrl(request, "loginWithApple")).toBe(
      "https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple"
    );
    expect(buildAppleReturnUrl(request, "linkAppleAccount")).toBe(
      "https://spoonjoy.app/.redwood/functions/auth/oauth?method=linkAppleAccount"
    );
    expect(buildAppleReturnUrl(request, "loginWithApple", "clean")).toBe(
      "https://spoonjoy.app/auth/apple/callback"
    );
  });

  it("builds only provider-registered Apple return URLs", () => {
    const request = new Request("https://spoonjoy.app/auth/apple");

    expect(buildRegisteredAppleReturnUrls(request, "loginWithApple", {
      mode: "legacy",
      cleanCallbackRegistered: false,
    })).toEqual([
      "https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple",
    ]);
    expect(buildRegisteredAppleReturnUrls(request, "linkAppleAccount", {
      mode: "clean",
      cleanCallbackRegistered: true,
    })).toEqual([
      "https://spoonjoy.app/.redwood/functions/auth/oauth?method=linkAppleAccount",
      "https://spoonjoy.app/auth/apple/callback",
    ]);
  });

  it("keeps callback config, runtime types, and operator docs in parity", () => {
    const files = [
      ".env.example",
      "app/cloudflare-env.d.ts",
      "DEPLOY.md",
      "docs/production-cutover.md",
    ].map((file) => readFileSync(resolve(process.cwd(), file), "utf8"));

    for (const contents of files) {
      expect(contents).toContain("APPLE_OAUTH_CALLBACK_MODE");
      expect(contents).toContain("APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED");
    }

    expect(files[0]).toContain('APPLE_OAUTH_CALLBACK_MODE="legacy"');
    expect(files[0]).toContain('APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED="false"');
    expect(files[2]).toContain("https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple");
    expect(files[2]).toContain("https://spoonjoy.app/auth/apple/callback");
    expect(files[3]).toContain("https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple");
    expect(files[3]).toContain("https://spoonjoy.app/auth/apple/callback");
  });

  it("canonicalizes www callback URLs to the apex Spoonjoy host", () => {
    const request = new Request("https://www.spoonjoy.app/auth/apple");

    expect(buildOAuthCallbackUrl(request, "google")).toBe(
      "https://spoonjoy.app/auth/google/callback"
    );
    expect(buildOAuthCallbackUrl(request, "apple")).toBe(
      "https://spoonjoy.app/auth/apple/callback"
    );
  });

  it("builds provider callback URLs from forwarded public origin", () => {
    const request = new Request("https://spoonjoy-v2.mendelow-studio.workers.dev/auth/github", {
      headers: {
        "X-Forwarded-Host": "spoonjoy.app",
        "X-Forwarded-Proto": "https",
      },
    });

    expect(buildOAuthCallbackUrl(request, "github")).toBe(
      "https://spoonjoy.app/auth/github/callback"
    );
  });

  it("lets the configured production origin override hostile forwarding headers", () => {
    const request = new Request("https://spoonjoy-v2.workers.dev/auth/apple", {
      headers: {
        "X-Forwarded-Host": "evil.example:8443",
        "X-Forwarded-Proto": "http",
      },
    });

    expect(buildOAuthCallbackUrl(request, "github", "HTTPS://SPOONJOY.APP.:443/path")).toBe(
      "https://spoonjoy.app/auth/github/callback",
    );
    expect(buildAppleReturnUrl(
      request,
      "loginWithApple",
      "legacy",
      "HTTPS://SPOONJOY.APP.:443/path",
    )).toBe("https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple");
  });

  it("allows forwarded http origins for local proxy callback URLs", () => {
    const request = new Request("https://spoonjoy-v2.mendelow-studio.workers.dev/auth/google", {
      headers: {
        "X-Forwarded-Host": "local.spoonjoy.app:8787",
        "X-Forwarded-Proto": "http",
      },
    });

    expect(buildOAuthCallbackUrl(request, "google")).toBe(
      "http://local.spoonjoy.app:8787/auth/google/callback"
    );
  });

  it("defaults forwarded callback URLs to https when the forwarded proto is missing", () => {
    const request = new Request("https://spoonjoy-v2.mendelow-studio.workers.dev/auth/apple", {
      headers: {
        "X-Forwarded-Host": "spoonjoy.app",
      },
    });

    expect(buildOAuthCallbackUrl(request, "apple")).toBe(
      "https://spoonjoy.app/auth/apple/callback"
    );
  });

  it("canonicalizes forwarded www callback URLs to the apex Spoonjoy host", () => {
    const request = new Request("https://spoonjoy-v2.mendelow-studio.workers.dev/auth/apple", {
      headers: {
        "X-Forwarded-Host": "www.spoonjoy.app",
        "X-Forwarded-Proto": "https",
      },
    });

    expect(buildOAuthCallbackUrl(request, "apple")).toBe(
      "https://spoonjoy.app/auth/apple/callback"
    );
  });

  it("ignores malformed forwarded hosts for provider callback URLs", () => {
    const request = new Request("https://spoonjoy-v2.mendelow-studio.workers.dev/auth/apple", {
      headers: {
        "X-Forwarded-Host": "spoonjoy.app/evil",
        "X-Forwarded-Proto": "https",
      },
    });

    expect(buildOAuthCallbackUrl(request, "apple")).toBe(
      "https://spoonjoy-v2.mendelow-studio.workers.dev/auth/apple/callback"
    );
  });

  it("sanitizes redirects to internal paths only", () => {
    expect(sanitizeInternalRedirect("/recipes", "/fallback")).toBe("/recipes");
    expect(sanitizeInternalRedirect("//evil.example", "/fallback")).toBe("/fallback");
    expect(sanitizeInternalRedirect("https://evil.example", "/fallback")).toBe("/fallback");
    expect(sanitizeInternalRedirect("/\\evil.example", "/fallback")).toBe("/fallback");
    expect(sanitizeInternalRedirect("/\u0000evil", "/fallback")).toBe("/fallback");
    expect(sanitizeInternalRedirect(null, "/fallback")).toBe("/fallback");
  });

  it("resolves default login OAuth session data", () => {
    const request = new Request("https://spoonjoy.app/auth/google");
    expect(resolveOAuthStartSessionData(request, "state", { codeVerifier: "verifier" })).toEqual({
      state: "state",
      codeVerifier: "verifier",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
  });

  it("resolves signup failure redirect from same-origin referer", () => {
    const request = new Request("https://spoonjoy.app/auth/google", {
      headers: { Referer: "https://spoonjoy.app/signup" },
    });

    expect(resolveOAuthStartSessionData(request, "state").failureRedirect).toBe("/signup");
  });

  it("keeps a safe destination on the fallback failure page", () => {
    const target = "/shopping-list?sort=name#items";
    for (const page of ["/login", "/signup"]) {
      const request = new Request(`https://spoonjoy.app/auth/google?${new URLSearchParams({ redirectTo: target })}`, {
        headers: { Referer: `https://spoonjoy.app${page}` },
      });
      expect(resolveOAuthStartSessionData(request, "state").failureRedirect)
        .toBe(`${page}?${new URLSearchParams({ redirectTo: target })}`);
    }
    const unsafe = new Request("https://spoonjoy.app/auth/google?redirectTo=%2F%2Fevil.example");
    expect(resolveOAuthStartSessionData(unsafe, "state").failureRedirect).toBe("/login");
  });

  it("keeps the invite and the destination on an invite's failure page", () => {
    const request = new Request(`https://spoonjoy.app/auth/oidc?${new URLSearchParams({ redirectTo: "/shopping-list", invite: "invite-token", failureRedirect: "/signup?invite=invite-token" })}`);
    expect(resolveOAuthStartSessionData(request, "state").failureRedirect).toBe("/signup?invite=invite-token&redirectTo=%2Fshopping-list");
  });

  it.each(["/.//evil.example", "/x/..//evil.example", "/%2e//evil.example"])("sends nobody to another site when a start fails: %s", (crafted) => {
    for (const name of ["failureRedirect", "redirectTo"]) {
      const request = new Request(`https://spoonjoy.app/auth/oidc?${new URLSearchParams({ [name]: crafted })}`);
      const data = resolveOAuthStartSessionData(request, "state");
      expect(data).toMatchObject({ redirectTo: "/recipes", failureRedirect: "/login" });
      expect(new URL(appendOAuthError(data.failureRedirect, "oauth_unconfigured"), request.url).origin).toBe("https://spoonjoy.app");
    }
  });

  it.each(["google", "github", "apple", "oidc"] as const)("starts a %s sign-in for a long destination, and keeps it for a success and a failure", async (provider) => {
    const target = `/oauth/authorize?client_id=app&state=${"s".repeat(2000)}`;
    for (const page of ["/login", "/signup"]) {
      const start = new Request(`https://spoonjoy.app/auth/${provider}?${new URLSearchParams({ redirectTo: target })}`, {
        headers: { Referer: `https://spoonjoy.app${page}` },
      });
      const cookie = await commitOAuthStartSession(start, provider, resolveOAuthStartSessionData(start, "state", { codeVerifier: "v".repeat(43), nonce: "nonce" }));
      const read = await readOAuthStartSession(
        new Request(`https://spoonjoy.app/auth/${provider}/callback`, { headers: { Cookie: cookieHeader(cookie) } }),
        provider,
      );
      expect(read).toMatchObject({ redirectTo: target, failureRedirect: `${page}?${new URLSearchParams({ redirectTo: target })}` });

      // A later start with no destination doesn't keep the earlier one.
      const plain = new Request(`https://spoonjoy.app/auth/${provider}`, { headers: { Cookie: cookieHeader(cookie) } });
      const next = await commitOAuthStartSession(plain, provider, resolveOAuthStartSessionData(plain, "state"));
      expect(await readOAuthStartSession(
        new Request(`https://spoonjoy.app/auth/${provider}/callback`, { headers: { Cookie: cookieHeader(next) } }),
        provider,
      )).toMatchObject({ redirectTo: "/recipes", failureRedirect: "/login" });
    }
  });

  describe("after the 10 minutes a sign-in has", () => {
    afterEach(() => void vi.useRealTimers());
    const returning = (provider: string, cookie: string) => new Request(`https://spoonjoy.app/auth/${provider}/callback`, { headers: { Cookie: cookieHeader(cookie) } });

    it.each(["google", "github", "apple", "oidc"] as const)("still knows the page a %s sign-in was for, but can't be finished", async (provider) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T08:00:00Z") });
      const start = new Request(`https://spoonjoy.app/auth/${provider}?redirectTo=/shopping-list`);
      const data = { ...resolveOAuthStartSessionData(start, "state", { codeVerifier: "verifier", nonce: "nonce" }), linkingUserId: "u1", linkingSessionVersion: 2 };
      const cookie = await commitOAuthStartSession(start, provider, data);

      vi.setSystemTime(new Date("2026-12-29T08:10:00Z"));
      expect(await readOAuthStartSession(returning(provider, cookie), provider)).toMatchObject({ state: "state", codeVerifier: "verifier" });

      vi.setSystemTime(new Date("2026-12-30T08:00:00Z"));
      const read = await readOAuthStartSession(returning(provider, cookie), provider);
      expect(read).toEqual({ state: "", redirectTo: "/shopping-list", failureRedirect: "/login?redirectTo=%2Fshopping-list", linking: false });
      expect(isValidOAuthState(read!.state, "state")).toBe(false);
      expect(isValidOAuthState(read!.state, "")).toBe(false);
    });

    it("makes way for a new start, but one that can still finish stays", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T08:00:00Z") });
      const long = (letter: string) => `/oauth/authorize?state=${letter.repeat(2000)}`;
      const begin = async (provider: "google" | "github" | "apple", target: string, cookie?: string) => {
        const start = new Request(`https://spoonjoy.app/auth/${provider}?${new URLSearchParams({ redirectTo: target })}`, cookie ? { headers: { Cookie: cookieHeader(cookie) } } : {});
        return commitOAuthStartSession(start, provider, resolveOAuthStartSessionData(start, "state"));
      };
      const first = await begin("google", long("a"));

      vi.setSystemTime(new Date("2026-12-29T09:00:00Z"));
      const second = await begin("github", long("b"), first);
      expect(await readOAuthStartSession(returning("google", second), "google")).toBeNull();
      expect(await readOAuthStartSession(returning("github", second), "github")).toMatchObject({ redirectTo: long("b") });

      const third = await begin("apple", "/recipes", second);
      expect(await readOAuthStartSession(returning("github", third), "github")).toMatchObject({ state: "state", redirectTo: long("b") });
    });
  });

  it("ignores cross-origin and malformed referers", () => {
    const crossOrigin = new Request("https://spoonjoy.app/auth/google", {
      headers: { Referer: "https://evil.example/signup" },
    });
    const malformed = new Request("https://spoonjoy.app/auth/google", {
      headers: { Referer: "not a url" },
    });

    expect(resolveOAuthStartSessionData(crossOrigin, "state").failureRedirect).toBe("/login");
    expect(resolveOAuthStartSessionData(malformed, "state").failureRedirect).toBe("/login");
  });

  it("resolves linking redirects and sanitizes requested redirect targets", () => {
    const request = new Request(
      "https://spoonjoy.app/auth/google?linking=true&redirectTo=https://evil.example&failureRedirect=/bad"
    );

    expect(resolveOAuthStartSessionData(request, "state")).toEqual({
      state: "state",
      codeVerifier: undefined,
      redirectTo: "/account/settings",
      failureRedirect: "/account/settings",
      linking: true,
    });
  });

  it("uses safe requested redirect and failure paths for non-linking starts", () => {
    const request = new Request(
      "https://spoonjoy.app/auth/google?redirectTo=/cookbooks&failureRedirect=/signup"
    );

    expect(resolveOAuthStartSessionData(request, "state")).toMatchObject({
      redirectTo: "/cookbooks",
      failureRedirect: "/signup?redirectTo=%2Fcookbooks",
      linking: false,
    });
  });

  it("preserves a provider-hinted authorize handoff and cancellation target without enabling linking", () => {
    const returnTo = "/oauth/authorize?client_id=cm_native&state=state_0123456789abcdef&provider=google";
    const failureRedirect = `/login?redirectTo=${encodeURIComponent(returnTo)}`;
    const request = new Request(
      `https://spoonjoy.app/auth/google?redirectTo=${encodeURIComponent(returnTo)}&failureRedirect=${encodeURIComponent(failureRedirect)}`,
    );

    const data = resolveOAuthStartSessionData(request, "provider-state", { codeVerifier: "provider-verifier" });
    expect(data).toEqual({
      state: "provider-state",
      codeVerifier: "provider-verifier",
      redirectTo: returnTo,
      failureRedirect,
      linking: false,
    });
    expect(appendOAuthError(data.failureRedirect, "access_denied")).toBe(
      `/login?redirectTo=${encodeURIComponent(returnTo)}&oauthError=access_denied`,
    );
  });

  it.each(["google", "github"] as const)(
    "builds the exact %s start path for a validated first-party authorize request",
    (provider) => {
      const returnTo = `/oauth/authorize?client_id=cm_native&redirect_uri=${encodeURIComponent("https://spoonjoy.app/oauth/callback")}&provider=${provider}`;
      const request = new Request(`https://spoonjoy.app${returnTo}`);

      const path = resolveOAuthProviderHintStartPath(request, {
        clientId: "cm_native",
        clientName: "Spoonjoy Apple",
        redirectUris: ["https://spoonjoy.app/oauth/callback"],
      });
      const location = new URL(path ?? "", "https://spoonjoy.app");

      expect(location.pathname).toBe(`/auth/${provider}`);
      expect(location.searchParams.get("redirectTo")).toBe(returnTo);
      expect(location.searchParams.get("failureRedirect")).toBe(
        `/login?redirectTo=${encodeURIComponent(returnTo)}`,
      );
    },
  );

  it.each([
    {
      label: "missing hint",
      query: "",
      client: { clientId: "cm", clientName: "Spoonjoy Apple", redirectUris: ["https://spoonjoy.app/oauth/callback"] },
    },
    {
      label: "duplicate hint",
      query: "&provider=google&provider=github",
      client: { clientId: "cm", clientName: "Spoonjoy Apple", redirectUris: ["https://spoonjoy.app/oauth/callback"] },
    },
    {
      label: "unsupported hint",
      query: "&provider=apple",
      client: { clientId: "cm", clientName: "Spoonjoy Apple", redirectUris: ["https://spoonjoy.app/oauth/callback"] },
    },
    { label: "deleted client", query: "&provider=google", client: null },
    {
      label: "third-party name",
      query: "&provider=google",
      client: { clientId: "cm", clientName: "Example App", redirectUris: ["https://spoonjoy.app/oauth/callback"] },
    },
    {
      label: "registration without native callback",
      query: "&provider=google",
      client: { clientId: "cm", clientName: "Spoonjoy Apple", redirectUris: ["https://example.com/callback"] },
    },
    {
      label: "non-native selected callback",
      query: "&provider=google",
      client: {
        clientId: "cm",
        clientName: "Spoonjoy Apple",
        redirectUris: ["https://spoonjoy.app/oauth/callback", "https://example.com/callback"],
      },
      redirectUri: "https://example.com/callback",
    },
  ])("rejects a $label", ({ query, client, redirectUri = "https://spoonjoy.app/oauth/callback" }) => {
    const request = new Request(
      `https://spoonjoy.app/oauth/authorize?client_id=cm&redirect_uri=${encodeURIComponent(redirectUri)}${query}`,
    );

    expect(resolveOAuthProviderHintStartPath(request, client)).toBeNull();
  });

  it("allows non-linking starts without a user", async () => {
    const request = new Request("https://spoonjoy.app/auth/google");
    const data = resolveOAuthStartSessionData(request, "state");
    await expect(assertCanStartOAuthLinking(request, data)).resolves.toBeNull();
  });

  it("allows linking starts when a user session exists", async () => {
    const removeUser = await ensureSessionUser("user-1");
    try {
      const session = await sessionStorage.getSession();
      session.set("userId", "user-1");
      const cookie = await sessionStorage.commitSession(session);
      const request = new Request("https://spoonjoy.app/auth/google?linking=true", {
        headers: { Cookie: cookieHeader(cookie) },
      });
      const data = resolveOAuthStartSessionData(request, "state");

      await expect(assertCanStartOAuthLinking(request, data)).resolves.toBeNull();
      expect(data.linkingUserId).toBe("user-1");
      expect(data.linkingSessionVersion).toBe(0);
    } finally {
      await removeUser();
    }
  });

  it("records the session version of the user who starts linking", async () => {
    const removeUser = await ensureSessionUser("user-2", 4);
    try {
      const session = await sessionStorage.getSession();
      session.set("userId", "user-2");
      session.set("sessionVersion", 4);
      const cookie = await sessionStorage.commitSession(session);
      const request = new Request("https://spoonjoy.app/auth/google?linking=true", {
        headers: { Cookie: cookieHeader(cookie) },
      });
      const data = resolveOAuthStartSessionData(request, "state");

      await expect(assertCanStartOAuthLinking(request, data)).resolves.toBeNull();
      expect(data).toMatchObject({ linkingUserId: "user-2", linkingSessionVersion: 4 });
    } finally {
      await removeUser();
    }
  });

  it("redirects linking starts without a user session", async () => {
    const request = new Request("https://spoonjoy.app/auth/google?linking=true");
    const data = resolveOAuthStartSessionData(request, "state");
    const response = await assertCanStartOAuthLinking(request, data);

    expect(response).toBeInstanceOf(Response);
    expect(response?.status).toBe(302);
    expect(response?.headers.get("Location")).toBe("/login?redirectTo=/account/settings&oauthError=login_required");
  });

  it("carries a self-hosted server's invite link from sign-up to the callback, but never into linking", async () => {
    const start = new Request("https://spoonjoy.app/auth/oidc?invite=invite-token-1&failureRedirect=%2Fsignup%3Finvite%3Dinvite-token-1");
    const data = resolveOAuthStartSessionData(start, "state", { codeVerifier: "verifier", nonce: "nonce" });
    expect(data).toMatchObject({ inviteToken: "invite-token-1", failureRedirect: "/signup?invite=invite-token-1" });
    expect(resolveOAuthStartSessionData(new Request("https://spoonjoy.app/auth/oidc?invite=x&linking=true"), "state"))
      .not.toHaveProperty("inviteToken");

    const cookie = await commitOAuthStartSession(start, "oidc", data);
    const read = await readOAuthStartSession(
      new Request("https://spoonjoy.app/auth/oidc/callback", { headers: { Cookie: cookieHeader(cookie) } }),
      "oidc",
    );
    expect(read?.inviteToken).toBe("invite-token-1");

    // A later start without an invite doesn't keep the earlier one.
    const again = await commitOAuthStartSession(
      new Request("https://spoonjoy.app/auth/oidc", { headers: { Cookie: cookieHeader(cookie) } }),
      "oidc",
      { ...data, inviteToken: undefined },
    );
    const reread = await readOAuthStartSession(
      new Request("https://spoonjoy.app/auth/oidc/callback", { headers: { Cookie: cookieHeader(again) } }),
      "oidc",
    );
    expect(reread).not.toHaveProperty("inviteToken");
  });

  it("commits and reads OAuth session data with a code verifier", async () => {
    const request = new Request("https://spoonjoy.app/auth/google");
    const cookie = await commitOAuthStartSession(request, "google", {
      state: "state",
      codeVerifier: "verifier",
      redirectTo: "/cookbooks",
      failureRedirect: "/signup",
      linking: false,
    });

    const readRequest = new Request("https://spoonjoy.app/auth/google/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    await expect(readOAuthStartSession(readRequest, "google")).resolves.toEqual({
      state: "state",
      codeVerifier: "verifier",
      redirectUri: undefined,
      redirectTo: "/cookbooks",
      failureRedirect: "/signup",
      linking: false,
      linkingUserId: undefined,
    });
  });

  it("scopes OAuth start cookies to the runtime session secret", async () => {
    const request = new Request("https://spoonjoy.app/auth/google");
    const env = { SESSION_SECRET: "runtime-oauth-secret" };
    const cookie = await commitOAuthStartSession(request, "google", {
      state: "state",
      codeVerifier: "verifier",
      redirectTo: "/cookbooks",
      failureRedirect: "/signup",
      linking: false,
    }, env);

    const readRequest = new Request("https://spoonjoy.app/auth/google/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    await expect(readOAuthStartSession(readRequest, "google")).resolves.toBeNull();
    await expect(readOAuthStartSession(readRequest, "google", env)).resolves.toMatchObject({
      state: "state",
      codeVerifier: "verifier",
    });
  });

  it("commits and reads OAuth session data without a code verifier", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple");
    const cookie = await commitOAuthStartSession(request, "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: true,
    });

    const readRequest = new Request("https://spoonjoy.app/auth/apple/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    expect(cookie).toContain("__oauth=");
    expect(cookie).toContain("Max-Age=2592000");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=None");
    await expect(readOAuthStartSession(readRequest, "apple")).resolves.toEqual({
      state: "state",
      codeVerifier: undefined,
      redirectUri: undefined,
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: true,
      linkingUserId: undefined,
    });
  });

  it("commits and reads OAuth callback URI and linking user fallback", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple");
    const cookie = await commitOAuthStartSession(request, "apple", {
      state: "state",
      redirectUri: "https://spoonjoy.app/auth/apple/callback",
      redirectTo: "/account/settings",
      failureRedirect: "/account/settings",
      linking: true,
      linkingUserId: "user-1",
      linkingSessionVersion: 3,
    });

    const readRequest = new Request("https://spoonjoy.app/auth/apple/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    await expect(readOAuthStartSession(readRequest, "apple")).resolves.toEqual({
      state: "state",
      codeVerifier: undefined,
      redirectUri: "https://spoonjoy.app/auth/apple/callback",
      redirectTo: "/account/settings",
      failureRedirect: "/account/settings",
      linking: true,
      linkingUserId: "user-1",
      linkingSessionVersion: 3,
    });

    const relinked = await commitOAuthStartSession(readRequest, "apple", {
      state: "state-2",
      redirectTo: "/account/settings",
      failureRedirect: "/account/settings",
      linking: true,
      linkingUserId: "user-1",
    });
    const relinkedRequest = new Request("https://spoonjoy.app/auth/apple/callback", {
      headers: { Cookie: cookieHeader(relinked) },
    });
    const relinkedData = await readOAuthStartSession(relinkedRequest, "apple");
    expect(relinkedData).toMatchObject({ state: "state-2", linkingUserId: "user-1" });
    expect(relinkedData).not.toHaveProperty("linkingSessionVersion", 3);
  });

  it("ignores a stored linking session version that is not a number", async () => {
    const session = await oauthSessionStorage.getSession();
    session.set("oauth:apple:state", "state");
    session.set("oauth:apple:linking", "true");
    session.set("oauth:apple:linkingUserId", "user-1");
    session.set("oauth:apple:linkingSessionVersion", "3");
    const cookie = await oauthSessionStorage.commitSession(session);
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    await expect(readOAuthStartSession(request, "apple")).resolves.toMatchObject({
      linkingUserId: "user-1",
      linkingSessionVersion: undefined,
    });
  });

  it("falls back to safe redirects when stored OAuth redirect values are missing", async () => {
    const session = await oauthSessionStorage.getSession();
    session.set("oauth:google:state", "state");
    const cookie = await oauthSessionStorage.commitSession(session);
    const request = new Request("https://spoonjoy.app/auth/google/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    await expect(readOAuthStartSession(request, "google")).resolves.toEqual({
      state: "state",
      codeVerifier: undefined,
      redirectUri: undefined,
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      linkingUserId: undefined,
    });
  });

  it("returns null when no OAuth state is stored", async () => {
    const request = new Request("https://spoonjoy.app/auth/google/callback");
    await expect(readOAuthStartSession(request, "google")).resolves.toBeNull();
  });

  it("appends OAuth error parameters", () => {
    expect(appendOAuthError("/login", "invalid_state")).toBe("/login?oauthError=invalid_state");
    expect(appendOAuthError("/login?next=1", undefined)).toBe("/login?next=1&oauthError=oauth_error");
  });

  it("redirects with OAuth error and clears stored state", async () => {
    const start = new Request("https://spoonjoy.app/auth/google");
    const env = { SESSION_SECRET: "runtime-oauth-secret" };
    const cookie = await commitOAuthStartSession(start, "google", {
      state: "state",
      codeVerifier: "verifier",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    }, env);
    const request = new Request("https://spoonjoy.app/auth/google/callback", {
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await redirectWithOAuthError(request, "google", "/login", "invalid_state", env);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_state");

    const nextRequest = new Request("https://spoonjoy.app/auth/google/callback", {
      headers: { Cookie: cookieHeader(response.headers.get("Set-Cookie") ?? "") },
    });
    await expect(readOAuthStartSession(nextRequest, "google", env)).resolves.toBeNull();
  });

  it("validates OAuth state", () => {
    expect(isValidOAuthState("state", "state")).toBe(true);
    expect(isValidOAuthState("state", "other")).toBe(false);
    expect(isValidOAuthState(undefined, "state")).toBe(false);
    expect(isValidOAuthState("state", null)).toBe(false);
  });
});
