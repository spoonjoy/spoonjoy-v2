// @vitest-environment node
import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { getSessionSignInMethod, sessionStorage } from "~/lib/session.server";
import { commitOAuthStartSession, readOAuthStartSession } from "~/lib/oauth-route.server";
import { expectConsoleWarning } from "../warning-policy";

async function sessionSignInMethod(response: Response) {
  const sessionCookie = response.headers.getSetCookie().find((value: string) => value.startsWith("__session="))!;
  return getSessionSignInMethod(new Request("https://spoonjoy.app/", { headers: { Cookie: sessionCookie.split(";")[0] } }));
}

const mocks = vi.hoisted(() => ({
  createAppleAuthorizationURL: vi.fn(() => new URL("https://appleid.apple.com/auth/authorize?state=mock-state")),
  verifyAppleCallback: vi.fn(),
  handleAppleOAuthCallback: vi.fn(),
  getRequestDb: vi.fn(() => ({ source: "db" })),
}));

vi.mock("~/lib/apple-oauth.server", () => ({
  createAppleAuthorizationURL: mocks.createAppleAuthorizationURL,
  createRegisteredAppleAuthorizationURL: mocks.createAppleAuthorizationURL,
  verifyAppleCallback: mocks.verifyAppleCallback,
}));

vi.mock("~/lib/apple-oauth-callback.server", () => ({
  handleAppleOAuthCallback: mocks.handleAppleOAuthCallback,
}));

vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
  getRequestDb: mocks.getRequestDb,
}));

import { action, loader } from "~/routes/auth.apple";
import AppleOAuthRoute from "~/routes/auth.apple";
import { action as callbackAction, loader as callbackLoader } from "~/routes/auth.apple.callback";
import AppleOAuthCallbackRoute from "~/routes/auth.apple.callback";
import { action as legacyCallbackAction } from "~/routes/redwood-functions-auth-oauth";
import { ensureSessionUser } from "../helpers/session-user";

const appleEnv = {
  APPLE_CLIENT_ID: "apple-client",
  APPLE_TEAM_ID: "apple-team",
  APPLE_KEY_ID: "apple-key",
  APPLE_PRIVATE_KEY: "apple-private-key",
};
const appleRedirectUri = "https://spoonjoy.app/auth/apple/callback";
const legacyAppleRedirectUri = "https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple";

function cookieHeader(setCookie: string) {
  return setCookie.split(";")[0];
}

describe("Apple OAuth routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("initiates Apple OAuth from POST and stores state", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple", { method: "POST" });
    const response = await action({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain("appleid.apple.com");
    expect(response.headers.get("Set-Cookie")).toContain("__oauth_apple_");
    expect(response.headers.get("Set-Cookie")).toContain("SameSite=None");
    expect(mocks.createAppleAuthorizationURL).toHaveBeenCalledWith(
      {
        clientId: "apple-client",
        teamId: "apple-team",
        keyId: "apple-key",
        privateKey: "apple-private-key",
      },
      legacyAppleRedirectUri,
      expect.any(String),
      [legacyAppleRedirectUri]
    );
  });

  it("initiates Apple OAuth from GET", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple?redirectTo=/cookbooks");
    const response = await loader({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain("appleid.apple.com");
  });

  it("pins Apple redirect_uri to the configured origin behind hostile forwarding", async () => {
    const request = new Request("https://spoonjoy-v2.workers.dev/auth/apple", {
      headers: {
        "X-Forwarded-Host": "evil.example:8443",
        "X-Forwarded-Proto": "http",
      },
    });
    const response = await loader({
      request,
      context: {
        cloudflare: {
          env: { ...appleEnv, SPOONJOY_BASE_URL: "HTTPS://SPOONJOY.APP.:443/config/path" },
        },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(mocks.createAppleAuthorizationURL).toHaveBeenCalledWith(
      expect.anything(),
      legacyAppleRedirectUri,
      expect.any(String),
      [legacyAppleRedirectUri],
    );
  });

  it.each([
    ["absent", "https://spoonjoy.app/auth/apple"],
    ["explicit empty", "https://spoonjoy.app/auth/apple?redirectTo="],
  ])("defaults an %s redirectTo to /recipes in the signed session", async (_label, url) => {
    const response = await loader({
      request: new Request(url),
      context: { cloudflare: { env: appleEnv } },
      params: {},
    } as any);
    const stored = await readOAuthStartSession(
      new Request("https://spoonjoy.app/auth/apple/callback", {
        headers: { Cookie: cookieHeader(response.headers.get("Set-Cookie") ?? "") },
      }),
      "apple",
    );

    expect(stored?.redirectTo).toBe("/recipes");
  });

  it("redirects to OAuth error when Apple env is missing", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple", {
      headers: { Referer: "https://spoonjoy.app/signup" },
    });
    const response = await loader({ request, context: { cloudflare: { env: {} } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/signup?oauthError=oauth_unconfigured");
  });

  it("fails closed when the configured Apple callback origin is invalid", async () => {
    const response = await loader({
      request: new Request("https://spoonjoy.app/auth/apple"),
      context: {
        cloudflare: { env: { ...appleEnv, SPOONJOY_BASE_URL: "javascript:alert(1)" } },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=oauth_unconfigured");
  });

  it("redirects to OAuth error when the Apple private key PEM is malformed", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple", {
      headers: { Referer: "https://spoonjoy.app/signup" },
    });
    mocks.createAppleAuthorizationURL.mockImplementationOnce(() => {
      throw new Error("bad private key");
    });

    const response = await loader({
      request,
      context: { cloudflare: { env: appleEnv } },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/signup?oauthError=oauth_unconfigured");
  });

  it("requires login before starting a linking flow", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple?linking=true");
    const response = await loader({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?redirectTo=/account/settings&oauthError=login_required");
  });

  it("uses the linkAppleAccount return path for a logged-in linking flow", async () => {
    onTestFinished(await ensureSessionUser("user-1"));
    const session = await sessionStorage.getSession();
    session.set("userId", "user-1");
    const userCookie = await sessionStorage.commitSession(session);
    const request = new Request("https://spoonjoy.app/auth/apple?linking=true", {
      headers: { Cookie: cookieHeader(userCookie) },
    });

    const response = await loader({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain("appleid.apple.com");
    // Linking must use the registered legacy path with the linkAppleAccount method.
    expect(mocks.createAppleAuthorizationURL).toHaveBeenCalledWith(
      expect.anything(),
      "https://spoonjoy.app/.redwood/functions/auth/oauth?method=linkAppleAccount",
      expect.any(String),
      ["https://spoonjoy.app/.redwood/functions/auth/oauth?method=linkAppleAccount"],
    );
  });

  it("refuses clean Apple starts until the clean callback is registered", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple");
    const response = await loader({
      request,
      context: {
        cloudflare: {
          env: {
            ...appleEnv,
            APPLE_OAUTH_CALLBACK_MODE: "clean",
            APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED: "false",
          },
        },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=oauth_unconfigured");
    expect(mocks.createAppleAuthorizationURL).not.toHaveBeenCalled();
  });

  it("can select the clean callback only after registration is asserted", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple");
    const response = await loader({
      request,
      context: {
        cloudflare: {
          env: {
            ...appleEnv,
            APPLE_OAUTH_CALLBACK_MODE: "clean",
            APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED: "true",
          },
        },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(mocks.createAppleAuthorizationURL).toHaveBeenCalledWith(
      expect.anything(),
      appleRedirectUri,
      expect.any(String),
      [legacyAppleRedirectUri, appleRedirectUri],
    );
  });

  it("rolls starts back to legacy with one config change", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple");
    const response = await loader({
      request,
      context: {
        cloudflare: {
          env: {
            ...appleEnv,
            APPLE_OAUTH_CALLBACK_MODE: "legacy",
            APPLE_OAUTH_CLEAN_CALLBACK_REGISTERED: "true",
          },
        },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(mocks.createAppleAuthorizationURL).toHaveBeenCalledWith(
      expect.anything(),
      legacyAppleRedirectUri,
      expect.any(String),
      [legacyAppleRedirectUri, appleRedirectUri],
    );
  });

  it("renders null route components", () => {
    expect(AppleOAuthRoute()).toBeNull();
    expect(AppleOAuthCallbackRoute()).toBeNull();
  });

  it("rejects GET callbacks because Apple uses form_post", async () => {
    const request = new Request("https://spoonjoy.app/auth/apple/callback");
    const response = await callbackLoader({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_request");
  });

  it("accepts canonical Apple form_post callbacks with urlencoded bodies", async () => {
    const appleUser = { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: "A", lastName: "User", fullName: "A User" };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: true, userId: "user-1", action: "user_logged_in", redirectTo: "/recipes" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      redirectUri: appleRedirectUri,
    });
    const body = new URLSearchParams({
      state: "state",
      code: "code",
      user: "{\"name\":{\"firstName\":\"A\",\"lastName\":\"User\"}}",
    });
    const request = new Request(appleRedirectUri, {
      method: "POST",
      body,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/recipes");
    expect(mocks.verifyAppleCallback).toHaveBeenCalledWith(
      {
        clientId: "apple-client",
        teamId: "apple-team",
        keyId: "apple-key",
        privateKey: "apple-private-key",
      },
      appleRedirectUri,
      {
        code: "code",
        state: "state",
        user: "{\"name\":{\"firstName\":\"A\",\"lastName\":\"User\"}}",
      },
      expect.any(Function)
    );
  });

  it("keeps legacy Apple form_post callbacks working for in-flight auth sessions", async () => {
    const appleUser = { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: "A", lastName: "User", fullName: "A User" };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: true, userId: "user-1", action: "user_logged_in", redirectTo: "/recipes" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      redirectUri: legacyAppleRedirectUri,
    });
    const body = new URLSearchParams({
      state: "state",
      code: "code",
      user: "{\"name\":{\"firstName\":\"A\",\"lastName\":\"User\"}}",
    });
    const request = new Request(legacyAppleRedirectUri, {
      method: "POST",
      body,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await legacyCallbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/recipes");
    expect(mocks.verifyAppleCallback).toHaveBeenCalledWith(
      {
        clientId: "apple-client",
        teamId: "apple-team",
        keyId: "apple-key",
        privateKey: "apple-private-key",
      },
      legacyAppleRedirectUri,
      {
        code: "code",
        state: "state",
        user: "{\"name\":{\"firstName\":\"A\",\"lastName\":\"User\"}}",
      },
      expect.any(Function)
    );
  });

  it("accepts canonical Apple form_post callbacks with missing or generic content type", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: false, error: "invalid_code" });
    const userPayload = "{\"name\":{\"firstName\":\"A\"}}";
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      redirectUri: appleRedirectUri,
    });
    const request = new Request(appleRedirectUri, {
      method: "POST",
      body: `state=state&code=bad&user=${encodeURIComponent(userPayload)}`,
      headers: {
        Cookie: cookieHeader(cookie),
        "Content-Type": "text/plain",
      },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_code");
    expect(mocks.verifyAppleCallback).toHaveBeenCalledWith(
      {
        clientId: "apple-client",
        teamId: "apple-team",
        keyId: "apple-key",
        privateKey: "apple-private-key",
      },
      appleRedirectUri,
      {
        code: "bad",
        state: "state",
        user: userPayload,
      },
      expect.any(Function)
    );
  });

  it("falls back to raw body parsing when multipart Apple callback parsing fails", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: false, error: "invalid_code" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      redirectUri: appleRedirectUri,
    });
    const request = new Request(appleRedirectUri, {
      method: "POST",
      body: "state=state&code=bad",
      headers: {
        Cookie: cookieHeader(cookie),
        "Content-Type": "multipart/form-data",
      },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_code");
  });

  it("accepts canonical Apple form_post callbacks with no content type", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: false, error: "invalid_code" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
      redirectUri: appleRedirectUri,
    });
    const request = new Request(appleRedirectUri, {
      method: "POST",
      body: new TextEncoder().encode("state=state&code=bad"),
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_code");
  });

  it("handles provider error callbacks", async () => {
    const formData = new FormData();
    formData.set("error", "access_denied");
    formData.set("ignored-file", new Blob(["not an oauth field"]), "ignored.txt");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", { method: "POST", body: formData });
    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=access_denied");
  });

  it("rejects callbacks with missing stored state", async () => {
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", { method: "POST", body: formData });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_state");
  });

  it("rejects callbacks when stored and returned state differ", async () => {
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "other");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_state");
  });

  it("rejects callbacks with stored state but no returned state", async () => {
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_state");
  });

  it("redirects when callback env is missing", async () => {
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: {} } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=oauth_unconfigured");
  });

  it("redirects when Apple verification fails", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: false, error: "invalid_code" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "bad");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=invalid_code");
  });

  it("passes empty callback values to Apple verification when optional fields are omitted", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: false, error: "invalid_code" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    const request = new Request("https://spoonjoy-v2.workers.dev/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: {
        Cookie: cookieHeader(cookie),
        "X-Forwarded-Host": "evil.example",
        "X-Forwarded-Proto": "http",
      },
    });

    await callbackAction({
      request,
      context: {
        cloudflare: { env: { ...appleEnv, SPOONJOY_BASE_URL: "https://spoonjoy.app" } },
      },
      params: {},
    } as any);
    expect(mocks.verifyAppleCallback).toHaveBeenCalledWith(
      {
        clientId: "apple-client",
        teamId: "apple-team",
        keyId: "apple-key",
        privateKey: "apple-private-key",
      },
      legacyAppleRedirectUri,
      { code: "", state: "state", user: undefined },
      expect.any(Function)
    );
  });

  it("fails a legacy Apple callback closed when its configured fallback origin is invalid", async () => {
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const request = new Request("https://spoonjoy-v2.workers.dev/auth/apple/callback", {
      method: "POST",
      body: new URLSearchParams({ state: "state", code: "code" }),
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({
      request,
      context: {
        cloudflare: { env: { ...appleEnv, SPOONJOY_BASE_URL: "javascript:alert(1)" } },
      },
      params: {},
    } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login?oauthError=oauth_unconfigured");
    expect(mocks.verifyAppleCallback).not.toHaveBeenCalled();
  });

  it("redirects when Apple verification succeeds without a user payload", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser: null });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=oauth_error");
  });

  it("redirects when callback handler returns an error", async () => {
    mocks.verifyAppleCallback.mockResolvedValueOnce({
      success: true,
      appleUser: { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: null, lastName: null, fullName: null },
    });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({
      success: false,
      error: "account_exists",
      redirectTo: "/recipes",
    });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/login?oauthError=account_exists");
  });

  it("keeps an unlinked Apple ID whose token has no email as a pending link in this browser", async () => {
    const { db } = await import("~/lib/db.server");
    const appleUser = { id: "apple-sub-pending-web", email: null, emailVerified: false, isPrivateEmail: false, firstName: null, lastName: null, fullName: null };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: false, error: "apple_email_unavailable", redirectTo: "/recipes" });
    mocks.getRequestDb.mockResolvedValueOnce(db as any);
    onTestFinished(async () => { await db.pendingAppleLink.deleteMany({ where: { appleSub: appleUser.id } }); });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/shopping-list",
      failureRedirect: "/login?redirectTo=%2Fshopping-list",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.headers.get("Location")).toBe("/login?redirectTo=%2Fshopping-list&oauthError=apple_email_unavailable");
    const setCookie = response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("__oauth_apple_state=");
    expect(setCookie).toContain("__apple_pending=");
    await expect(db.pendingAppleLink.count({ where: { appleSub: appleUser.id, consumedAt: null } })).resolves.toBe(1);
  });

  it("still explains an email-less Apple ID when its pending link can't be saved", async () => {
    const appleUser = { id: "apple-sub-pending-down", email: null, emailVerified: false, isPrivateEmail: false, firstName: null, lastName: null, fullName: null };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: false, error: "apple_email_unavailable", redirectTo: "/recipes" });
    const failing = vi.fn().mockRejectedValue(new Error("Database down"));
    mocks.getRequestDb.mockResolvedValueOnce({ pendingAppleLink: { deleteMany: failing, create: failing, findUnique: failing } } as any);
    expectConsoleWarning(JSON.stringify({ event: "apple.pending_link", outcome: "prune_failed", error: "Error" }));
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/recipes",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);

    expect(response.headers.get("Location")).toBe("/login?oauthError=apple_email_unavailable");
    expect(response.headers.get("Set-Cookie") ?? "").not.toContain("__apple_pending=");
  });

  it("creates a session on successful Apple callback", async () => {
    const appleUser = { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: "A", lastName: "User", fullName: "A User" };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: true, userId: "user-1", action: "user_logged_in", redirectTo: "/cookbooks" });
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/cookbooks",
      failureRedirect: "/login",
      linking: false,
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    formData.set("user", "{\"name\":{\"firstName\":\"A\"}}");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/cookbooks");
    expect(response.headers.get("Set-Cookie")).toContain("__session=");
    expect(response.headers.get("Set-Cookie")).toContain("__oauth_apple_state=");
    await expect(sessionSignInMethod(response)).resolves.toBe("apple");
    expect(mocks.handleAppleOAuthCallback).toHaveBeenCalledWith({
      db: { source: "db" },
      d1: null,
      env: appleEnv,
      appleUser,
      currentUserId: null,
      redirectTo: "/cookbooks",
    });
  });

  it("passes current user ID for successful linking callbacks", async () => {
    onTestFinished(await ensureSessionUser("user-1"));
    const loginSession = await sessionStorage.getSession();
    loginSession.set("userId", "user-1");
    let cookie = await sessionStorage.commitSession(loginSession);
    cookie = await commitOAuthStartSession(
      new Request("https://spoonjoy.app/auth/apple", { headers: { Cookie: cookieHeader(cookie) } }),
      "apple",
      {
        state: "state",
        redirectTo: "/account/settings",
        failureRedirect: "/account/settings",
        linking: true,
        linkingUserId: "user-1",
      }
    );
    const appleUser = { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: null, lastName: null, fullName: null };
    mocks.verifyAppleCallback.mockResolvedValueOnce({ success: true, appleUser });
    mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: true, userId: "user-1", action: "account_linked", redirectTo: "/account/settings" });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(mocks.handleAppleOAuthCallback).toHaveBeenCalledWith(expect.objectContaining({ currentUserId: "user-1" }));
  });

  it("rejects linking callbacks without a current user", async () => {
    const cookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
      state: "state",
      redirectTo: "/account/settings",
      failureRedirect: "/account/settings",
      linking: true,
    });
    mocks.verifyAppleCallback.mockResolvedValueOnce({
      success: true,
      appleUser: { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: null, lastName: null, fullName: null },
    });
    const formData = new FormData();
    formData.set("state", "state");
    formData.set("code", "code");
    const request = new Request("https://spoonjoy.app/auth/apple/callback", {
      method: "POST",
      body: formData,
      headers: { Cookie: cookieHeader(cookie) },
    });

    const response = await callbackAction({ request, context: { cloudflare: { env: appleEnv } }, params: {} } as any);
    expect(response.headers.get("Location")).toBe("/account/settings?oauthError=login_required");
  });

  describe("linking fallback when Apple's cross-site POST carries no session cookie", () => {
    async function linkingCallback(linkingSessionVersion: number | undefined) {
      const oauthCookie = await commitOAuthStartSession(new Request("https://spoonjoy.app/auth/apple"), "apple", {
        state: "state",
        redirectTo: "/account/settings",
        failureRedirect: "/account/settings",
        linking: true,
        linkingUserId: "linking-user",
        linkingSessionVersion,
      });
      mocks.verifyAppleCallback.mockResolvedValueOnce({
        success: true,
        appleUser: { id: "a1", email: "a@example.com", emailVerified: true, isPrivateEmail: false, firstName: null, lastName: null, fullName: null },
      });
      mocks.handleAppleOAuthCallback.mockResolvedValueOnce({ success: true, userId: "linking-user", action: "account_linked", redirectTo: "/account/settings" });
      const formData = new FormData();
      formData.set("state", "state");
      formData.set("code", "code");
      return callbackAction({
        request: new Request("https://spoonjoy.app/auth/apple/callback", {
          method: "POST",
          body: formData,
          headers: { Cookie: cookieHeader(oauthCookie) },
        }),
        context: { cloudflare: { env: appleEnv } },
        params: {},
      } as any);
    }

    it("links to the user who started linking while that session is still current", async () => {
      onTestFinished(await ensureSessionUser("linking-user", 2));

      const response = await linkingCallback(2);

      expect(response.headers.get("Location")).toBe("/account/settings");
      expect(mocks.handleAppleOAuthCallback).toHaveBeenCalledWith(expect.objectContaining({ currentUserId: "linking-user" }));
    });

    it("treats a linking start recorded without a session version as version 0", async () => {
      onTestFinished(await ensureSessionUser("linking-user", 0));

      await linkingCallback(undefined);

      expect(mocks.handleAppleOAuthCallback).toHaveBeenCalledWith(expect.objectContaining({ currentUserId: "linking-user" }));
    });

    it("refuses to link once that user's sessions have been revoked", async () => {
      onTestFinished(await ensureSessionUser("linking-user", 3));

      const response = await linkingCallback(2);

      expect(response.headers.get("Location")).toBe("/account/settings?oauthError=login_required");
      expect(mocks.handleAppleOAuthCallback).not.toHaveBeenCalled();
    });

    it("refuses to link for a user who no longer exists", async () => {
      const response = await linkingCallback(0);

      expect(response.headers.get("Location")).toBe("/account/settings?oauthError=login_required");
      expect(mocks.handleAppleOAuthCallback).not.toHaveBeenCalled();
    });
  });
});
