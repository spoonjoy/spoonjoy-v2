import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen } from "@testing-library/react";
import { createTestRoutesStub } from "../utils";
import OAuthAuthorize, { action, headers as authorizeHeaders, loader, meta } from "~/routes/oauth.authorize";
import type { AuthorizeView } from "~/lib/oauth-routes.server";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";
import { OAUTH_FORM_ACTION_ORIGIN_HEADER } from "~/lib/security-headers.server";
import { held } from "../helpers/held";

const getOAuthClientCalls = vi.hoisted(() => vi.fn());

vi.mock("~/lib/oauth-server.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/oauth-server.server")>();
  return {
    ...actual,
    getOAuthClient: async (...args: Parameters<typeof actual.getOAuthClient>) => {
      getOAuthClientCalls(...args);
      return actual.getOAuthClient(...args);
    },
  };
});

// undici's Request preserves the `Cookie` header that happy-dom's global drops.
const Request = UndiciRequest as unknown as typeof globalThis.Request;

const VERIFIER = "verifier-0123456789-abcdefghijklmnopqrstuvwxyz";

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(Array.from(new Uint8Array(digest), (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function authedCookie(userId: string): Promise<string> {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

const redirectUri = "https://claude.ai/cb";
const nativeRedirectUri = "https://spoonjoy.app/oauth/callback";

describe("oauth.authorize route", () => {
  beforeEach(async () => {
    getOAuthClientCalls.mockClear();
    await cleanupDatabase();
  });
  afterEach(async () => { cleanup(); await cleanupDatabase(); });

  it("falls back to a generic authorize title when there is no view yet", () => {
    expect(meta({ data: undefined } as any)).toEqual([
      { title: "Authorize access - Spoonjoy" },
      { name: "description", content: "Authorize an app to access your Spoonjoy kitchen." },
    ]);
  });

  it("titles the consent view with the requesting app's name", () => {
    const view: AuthorizeView = {
      kind: "consent",
      clientName: "Recipe Robot",
      isClaude: false,
      scope: "kitchen:read",
      params: {
        clientId: "client_1",
        redirectUri: "https://example.com/callback",
        responseType: "code",
        state: "state",
        scope: "kitchen:read",
        codeChallenge: "challenge",
        codeChallengeMethod: "S256",
        resource: null,
      } as any,
      consentToken: "token",
    };
    expect(meta({ data: view } as any)).toEqual([
      { title: "Authorize Recipe Robot - Spoonjoy" },
      { name: "description", content: "Recipe Robot is requesting access to your Spoonjoy kitchen." },
    ]);
  });

  it("falls back to a safe display name when the client has no name", () => {
    const view: AuthorizeView = {
      kind: "consent",
      clientName: null,
      isClaude: false,
      scope: "kitchen:read",
      params: {
        clientId: "client_1",
        redirectUri: "https://example.com/callback",
        responseType: "code",
        state: "state",
        scope: "kitchen:read",
        codeChallenge: "challenge",
        codeChallengeMethod: "S256",
        resource: null,
      } as any,
      consentToken: "token",
    };
    expect(meta({ data: view } as any)[0]).toEqual({ title: "Authorize This app - Spoonjoy" });
  });

  it("titles the error view as a connection problem", () => {
    const view: AuthorizeView = { kind: "error", message: "Something went wrong." };
    expect(meta({ data: view } as any)).toEqual([
      { title: "Connection problem - Spoonjoy" },
      { name: "description", content: "There was a problem with this Spoonjoy connection request." },
    ]);
  });

  async function setup(options: {
    clientName?: string;
    redirectUri?: string;
    redirectUris?: string[];
  } = {}) {
    const user = await db.user.create({ data: createTestUser() });
    const requestedRedirectUri = options.redirectUri ?? redirectUri;
    const redirectUris = options.redirectUris ?? [requestedRedirectUri];
    const client = await db.oAuthClient.create({
      data: {
        clientName: options.clientName ?? "Example App",
        redirectUris: redirectUris.join(" "),
      },
    });
    const query = new URLSearchParams({
      client_id: client.id,
      redirect_uri: requestedRedirectUri,
      response_type: "code",
      code_challenge: await challengeFor(VERIFIER),
      code_challenge_method: "S256",
      scope: "kitchen:read",
      state: "state_0123456789abcdef",
      resource: "https://spoonjoy.app/mcp",
    });
    return { userId: user.id, clientId: client.id, query };
  }

  async function thrownResponse(request: Request): Promise<Response> {
    try {
      await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    } catch (error) {
      expect(error).toBeInstanceOf(Response);
      return error as Response;
    }
    throw new Error("Expected the authorize loader to throw a Response");
  }

  async function consentFor(userId: string, query: URLSearchParams) {
    const cookie = await authedCookie(userId);
    const result = await loader({
      request: new Request(`https://spoonjoy.app/oauth/authorize?${query}`, {
        headers: { Cookie: cookie },
      }),
      context: { cloudflare: { env: null } },
      params: {},
    } as any) as { data: { consentToken?: string } };
    expect(result.data.consentToken).toBeTruthy();
    return { cookie, consentToken: result.data.consentToken! };
  }

  function providerStartLocation(response: Response, provider: "google" | "github", returnTo: string) {
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location") ?? "", "https://spoonjoy.app");
    expect(location.pathname).toBe(`/auth/${provider}`);
    expect(location.searchParams.get("redirectTo")).toBe(returnTo);
    expect(location.searchParams.get("failureRedirect")).toBe(
      `/login?redirectTo=${encodeURIComponent(returnTo)}`,
    );
  }

  it("loader throws a redirect Response when not authenticated", async () => {
    const { query } = await setup();
    const request = new Request(`https://spoonjoy.app/oauth/authorize?${query}`);
    const response = await thrownResponse(request);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      `/login?redirectTo=${encodeURIComponent(`/oauth/authorize?${query}`)}`,
    );
  });

  it("does not perform an extra client lookup for the no-hint login redirect", async () => {
    const { query } = await setup();

    await thrownResponse(new Request(`https://spoonjoy.app/oauth/authorize?${query}`));

    expect(getOAuthClientCalls).toHaveBeenCalledTimes(1);
  });

  it.each(["google", "github"] as const)(
    "routes a validated first-party %s hint directly to that provider",
    async (provider) => {
      const { query } = await setup({ clientName: "Spoonjoy Apple", redirectUri: nativeRedirectUri });
      query.set("provider", provider);
      const returnTo = `/oauth/authorize?${query}`;
      const response = await thrownResponse(new Request(`https://spoonjoy.app${returnTo}`));

      providerStartLocation(response, provider, returnTo);
    },
  );

  it.each([
    { label: "unknown", providers: ["apple"] },
    { label: "empty", providers: [""] },
    { label: "duplicate", providers: ["google", "github"] },
  ])("ignores $label provider hints", async ({ providers }) => {
    const { query } = await setup({ clientName: "Spoonjoy Apple", redirectUri: nativeRedirectUri });
    for (const provider of providers) query.append("provider", provider);
    const returnTo = `/oauth/authorize?${query}`;
    const response = await thrownResponse(new Request(`https://spoonjoy.app${returnTo}`));

    expect(response.headers.get("Location")).toBe(`/login?redirectTo=${encodeURIComponent(returnTo)}`);
  });

  it.each([
    {
      label: "third-party client name",
      clientName: "Example App",
      requestedRedirectUri: nativeRedirectUri,
      redirectUris: [nativeRedirectUri],
    },
    {
      label: "untrusted callback",
      clientName: "Spoonjoy Apple",
      requestedRedirectUri: "https://example.com/oauth/callback",
      redirectUris: ["https://example.com/oauth/callback"],
    },
    {
      label: "untrusted selected callback on a mixed registration",
      clientName: "Spoonjoy Apple",
      requestedRedirectUri: "https://example.com/oauth/callback",
      redirectUris: [nativeRedirectUri, "https://example.com/oauth/callback"],
    },
  ])("does not honor a hint for a $label", async ({ clientName, requestedRedirectUri, redirectUris }) => {
    const { query } = await setup({ clientName, redirectUri: requestedRedirectUri, redirectUris });
    query.set("provider", "google");
    const returnTo = `/oauth/authorize?${query}`;
    const response = await thrownResponse(new Request(`https://spoonjoy.app${returnTo}`));

    expect(response.headers.get("Location")).toBe(`/login?redirectTo=${encodeURIComponent(returnTo)}`);
  });

  it.each([
    { field: "state", value: "short", error: "invalid_request" },
    { field: "code_challenge", value: "not-valid", error: "invalid_request" },
  ])("validates $field before honoring a provider hint", async ({ field, value, error }) => {
    const { query } = await setup({ clientName: "Spoonjoy Apple", redirectUri: nativeRedirectUri });
    query.set("provider", "google");
    query.set(field, value);
    const response = await thrownResponse(
      new Request(`https://spoonjoy.app/oauth/authorize?${query}`),
    );
    const location = new URL(response.headers.get("Location") ?? "");

    expect(location.origin + location.pathname).toBe(nativeRedirectUri);
    expect(location.searchParams.get("error")).toBe(error);
    expect(location.searchParams.get("state")).toBe(query.get("state"));
  });

  it("loader returns consent with the exact validated callback origin for CSP", async () => {
    const { userId, query } = await setup({ clientName: "Claude", redirectUri });
    query.set("provider", "google");
    const headers = new Headers();
    headers.set("Cookie", await authedCookie(userId));
    const request = new Request(`https://spoonjoy.app/oauth/authorize?${query}`, { headers });
    const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    expect(result).toMatchObject({
      data: {
        kind: "consent",
        scope: "kitchen:read",
        params: {
          clientId: query.get("client_id"),
          redirectUri,
          state: query.get("state"),
          codeChallenge: query.get("code_challenge"),
        },
      },
      init: {
        headers: {
          [OAUTH_FORM_ACTION_ORIGIN_HEADER]: "https://claude.ai",
        },
      },
    });
  });

  it("forwards the validated consent origin into the document response headers", () => {
    const loaderHeaders = new Headers({
      [OAUTH_FORM_ACTION_ORIGIN_HEADER]: "https://claude.ai",
    });
    const parentHeaders = new Headers({ "X-Parent": "kept" });

    const result = new Headers(authorizeHeaders({
      loaderHeaders,
      parentHeaders,
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    }));

    expect(result.get(OAUTH_FORM_ACTION_ORIGIN_HEADER)).toBe("https://claude.ai");
    expect(result.get("X-Parent")).toBe("kept");
  });

  it("loader returns 429 when the IP rate limiter denies the request", async () => {
    const { query } = await setup();
    const denyingLimiter = { limit: async () => ({ success: false }) };
    const headers = new Headers();
    headers.set("CF-Connecting-IP", "203.0.113.9");
    const request = new Request(`https://spoonjoy.app/oauth/authorize?${query}`, { headers });
    await expect(
      loader({
        request,
        context: { cloudflare: { env: { API_IP_RATE_LIMITER: denyingLimiter } } },
        params: {},
      } as any),
    ).rejects.toSatisfy((thrown: Response) => {
      expect(thrown).toBeInstanceOf(Response);
      expect(thrown.status).toBe(429);
      return true;
    });
  });

  it("action returns 429 when the IP rate limiter denies the request", async () => {
    const { query } = await setup();
    const body = new URLSearchParams(query);
    body.set("decision", "approve");
    const denyingLimiter = { limit: async () => ({ success: false }) };
    const headers = new Headers();
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    headers.set("CF-Connecting-IP", "203.0.113.9");
    const request = new Request("https://spoonjoy.app/oauth/authorize", {
      method: "POST",
      headers,
      body,
    });
    const response = await action({
      request,
      context: { cloudflare: { env: { API_IP_RATE_LIMITER: denyingLimiter } } },
      params: {},
    } as any);
    expect(response.status).toBe(429);
  });

  it("action mints a code and redirects back on approve", async () => {
    const { userId, clientId, query } = await setup();
    const consent = await consentFor(userId, query);
    const headers = new Headers();
    headers.set("Cookie", consent.cookie);
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    const body = new URLSearchParams(query);
    body.set("decision", "approve");
    body.set("consent_token", consent.consentToken);
    const request = new Request("https://spoonjoy.app/oauth/authorize", { method: "POST", headers, body });
    const response = await action({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toContain(`${redirectUri}?code=`);
    expect(clientId).toBeTruthy();
  });

  it.each([
    { decision: "approve", expectedError: null },
    { decision: "deny", expectedError: "access_denied" },
  ])("keeps first-party consent $decision independent of the provider hint", async ({ decision, expectedError }) => {
    const { userId, query } = await setup({ clientName: "Spoonjoy Apple", redirectUri: nativeRedirectUri });
    query.set("provider", "github");
    const consent = await consentFor(userId, query);
    const headers = new Headers();
    headers.set("Cookie", consent.cookie);
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    const body = new URLSearchParams(query);
    body.set("decision", decision);
    body.set("consent_token", consent.consentToken);
    const response = await action({
      request: new Request("https://spoonjoy.app/oauth/authorize", { method: "POST", headers, body }),
      context: { cloudflare: { env: null } },
      params: {},
    } as any);
    const location = new URL(response.headers.get("Location") ?? "");

    expect(location.origin + location.pathname).toBe(nativeRedirectUri);
    expect(location.searchParams.get("state")).toBe(query.get("state"));
    expect(location.searchParams.get("error")).toBe(expectedError);
    expect(location.searchParams.has("provider")).toBe(false);
    expect(location.searchParams.has(decision === "approve" ? "code" : "error")).toBe(true);
  });

  function renderView(view: AuthorizeView) {
    const Stub = createTestRoutesStub([
      { path: "/oauth/authorize", Component: OAuthAuthorize, loader: () => view },
    ]);
    return render(<Stub initialEntries={["/oauth/authorize"]} />);
  }

  it("renders a simple consent screen with scopes and working forms", async () => {
    const rendered = renderView({
      kind: "consent",
      clientName: "Claude",
      isClaude: false,
      scope: "kitchen:read kitchen:write",
      consentToken: "oct_test_consent",
      params: {
        clientId: "c",
        redirectUri,
        responseType: "code",
        state: "state_0123456789abcdef",
        scope: "kitchen:read kitchen:write",
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "r",
      },
    });
    expect(await screen.findByRole("heading", { name: /connect claude to spoonjoy/i })).toBeInTheDocument();
    expect(screen.getByText("Unverified app")).toBeVisible();
    expect(screen.getAllByText("https://claude.ai")).toHaveLength(2);
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Unverified appSends you back to https://claude.ai. Approve only if you recognize this site and started the connection.",
      expect.stringMatching(held("Claude can make broad kitchen changes. Approve only if this is the connection you\u00a0started.")),
    ]);
    expect(screen.getByText(/read recipes, cookbooks, and your shopping list/i)).toBeInTheDocument();
    expect(screen.getByText(/add, edit, and remove kitchen data/i)).toBeInTheDocument();
    expect(screen.getByText(/stays active while claude keeps using it/i)).toHaveTextContent(/unused for 180 days/i);
    expect(screen.getByText(/connection details/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve access" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /allow access/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /deny/i })).toBeInTheDocument();
    const forms = Array.from(rendered.container.querySelectorAll("form"));
    expect(forms).toHaveLength(2);
    expect(forms.every((form) => form.getAttribute("method") === "post")).toBe(true);
    expect(forms.every((form) => !form.hasAttribute("data-discover"))).toBe(true);
    expect(forms.every((form) => {
      const inputs = Array.from(form.querySelectorAll("input"));
      return inputs.length === 1
        && inputs[0]?.getAttribute("name") === "consent_token"
        && inputs[0]?.getAttribute("value") === "oct_test_consent";
    })).toBe(true);
    expect(screen.queryByText("Bring your kitchen with you.")).not.toBeInTheDocument();
    expect(screen.getByText("Kitchen connection")).toBeInTheDocument();
    expect(screen.queryByText("Kitchen sign-in")).not.toBeInTheDocument();
    const visibleCopy = rendered.container.textContent ?? "";
    expect(visibleCopy.indexOf("Unverified app")).toBeLessThan(visibleCopy.indexOf("Claude"));
    expect(visibleCopy.indexOf("https://claude.ai")).toBeLessThan(visibleCopy.indexOf("Claude"));
  });

  it.each([
    { scope: "kitchen:read kitchen:write", access: "Claude can make broad kitchen\u00a0changes." },
    { scope: "shopping_list:read", access: null },
  ])("names claude.ai and warns once when the client is Claude's own, for $scope", async ({ scope, access }) => {
    const { container } = renderView({
      kind: "consent",
      clientName: "Claude",
      isClaude: true,
      scope,
      consentToken: "oct_test_consent",
      params: {
        clientId: "c",
        redirectUri,
        responseType: "code",
        state: "state_0123456789abcdef",
        scope,
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "r",
      },
    });
    await screen.findByRole("heading", { name: "Connect Claude to Spoonjoy" });
    expect(screen.queryByText("Unverified app")).not.toBeInTheDocument();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Sends you back to https://claude.ai. Approve only if you started this connection.",
      ...(access ? [expect.stringMatching(held(access))] : []),
    ]);
    expect(container.textContent!.match(/approve only/gi)).toHaveLength(1);
  });

  it("renders an unnamed client and an unknown scope verbatim", async () => {
    renderView({
      kind: "consent",
      clientName: null,
      isClaude: false,
      scope: "kitchen:read kitchen:future",
      consentToken: "oct_test_consent",
      params: {
        clientId: "c",
        redirectUri,
        responseType: "code",
        state: "",
        scope: "kitchen:read kitchen:future",
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "",
      },
    });
    expect(await screen.findByRole("heading", { name: /connect this app to spoonjoy/i })).toBeInTheDocument();
    expect(screen.getByText("Unverified app")).toBeVisible();
    expect(screen.getByText(/kitchen:future/)).toBeInTheDocument();
  });

  it("sanitizes and truncates a legacy stored client name by Unicode code point", async () => {
    const legacyName = `${"😀".repeat(79)}safe\u202eevil-tail`;
    const rendered = renderView({
      kind: "consent",
      clientName: legacyName,
      isClaude: false,
      scope: "recipes:read",
      consentToken: "oct_test_consent",
      params: {
        clientId: "legacy",
        redirectUri: "https://example.com/callback",
        responseType: "code",
        state: "state_0123456789abcdef",
        scope: "recipes:read",
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "",
      },
    });

    await screen.findByRole("heading", { level: 1 });
    expect(rendered.container.textContent).not.toContain("\u202e");
    expect(rendered.container.textContent).not.toContain("evil-tail");
    expect(rendered.container.textContent).toContain(`${"😀".repeat(79)}s`);
    expect(screen.getByText("Unverified app")).toBeVisible();
  });

  it("omits the broad-scope warning for narrow scopes", async () => {
    renderView({
      kind: "consent",
      clientName: "Tiny client",
      isClaude: false,
      scope: "recipes:read",
      consentToken: "oct_test_consent",
      params: {
        clientId: "c",
        redirectUri,
        responseType: "code",
        state: "state_0123456789abcdef",
        scope: "recipes:read",
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "",
      },
    });
    expect(await screen.findByRole("heading", { name: /connect tiny client to spoonjoy/i })).toBeInTheDocument();
    expect(screen.queryByText(/broad kitchen changes/i)).not.toBeInTheDocument();
  });

  // Audit 2026-10-09: a read-only kitchen connection was warned it "can make broad kitchen changes".
  it.each([
    ["kitchen:read", /can read your whole kitchen.*cannot change anything/i, /broad kitchen changes/i],
    ["kitchen:read kitchen:write", /can make broad kitchen changes/i, /cannot change anything/i],
    ["kitchen:write", /can make broad kitchen changes/i, /cannot change anything/i],
    ["account:read kitchen:read", /with kitchen access, get a copy of your email, recipes, meal plan, and cooks/i, /broad kitchen changes/i],
  ])("words the kitchen warning for %s", async (scope, shown, absent) => {
    renderView({
      kind: "consent",
      clientName: "Kitchen client",
      isClaude: false,
      scope,
      consentToken: "oct_test_consent",
      params: {
        clientId: "c",
        redirectUri,
        responseType: "code",
        state: "state_0123456789abcdef",
        scope,
        codeChallenge: "cc",
        codeChallengeMethod: "S256",
        resource: "",
      },
    });
    expect(await screen.findByRole("heading", { name: /connect kitchen client to spoonjoy/i })).toBeInTheDocument();
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(absent)).not.toBeInTheDocument();
  });

  it("names the site a faulty request leads to, and goes there only when the person chooses", async () => {
    const continueUrl = "https://attacker.example/cb?error=invalid_scope&iss=https%3A%2F%2Fspoonjoy.app";
    const view: AuthorizeView = { kind: "leave", clientName: "Recipe Robot", continueUrl };
    expect(meta({ data: view } as Parameters<typeof meta>[0])[0]).toEqual({ title: "Connection problem - Spoonjoy" });
    renderView(view);
    expect(await screen.findByRole("heading", { level: 1, name: "Connection problem" })).toBeInTheDocument();
    // Only about this request: the app may hold a connection from before.
    expect(screen.getByText("Recipe Robot asked to connect to your kitchen, but its request has a mistake in it. This request gave it no access.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Unverified app");
    expect(screen.getByRole("alert")).toHaveTextContent("Continuing leaves Spoonjoy for https://attacker.example and tells it what went wrong.");
    expect(screen.getByRole("link", { name: "Continue to this site" })).toHaveAttribute("href", continueUrl);
    expect(screen.getByRole("link", { name: "Stay on Spoonjoy" })).toHaveAttribute("href", "/");
  });

  it("renders the error view", async () => {
    renderView({ kind: "error", message: "Unknown OAuth client." });
    expect(await screen.findByRole("heading", { name: /connection problem/i })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Unknown OAuth client.");
    // The error view can render to a signed-out visitor, so its copy stays auth-neutral.
    expect(screen.getByText("Kitchen connection")).toBeInTheDocument();
    expect(screen.queryByText("Kitchen sign-in")).not.toBeInTheDocument();
  });
});
