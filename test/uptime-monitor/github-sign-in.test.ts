// @vitest-environment node
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { startCheck, type ChecksEnv } from "../../workers/uptime-monitor/checks";
import { canSignIn, GitHub, type GitHubSignIn } from "../../workers/uptime-monitor/github";
import { runUptimeCheck, type UptimeEnv } from "../../workers/uptime-monitor/index";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (type: "pkcs1" | "pkcs8") => privateKey.export({ type, format: "pem" }).toString();
const APP_TOKEN = "app-token";
const SHARED_TOKEN = "shared-token";
const INSTALLATION = "https://api.github.com/app/installations/42/access_tokens";
const ISSUES = "https://api.github.com/repos/spoonjoy/spoonjoy-v2/issues";
const DISPATCH = "https://api.github.com/repos/spoonjoy/spoonjoy-v2/actions/workflows/mcp-oauth-canary.yml/dispatches";

function authHeader(init: RequestInit) {
  return new Headers(init.headers).get("authorization")!;
}

function tokenFrom(auth: string) {
  return auth.split(" ")[1]!;
}

function appCredentials(privateKeyPem = pem("pkcs1")): GitHubSignIn {
  return {
    GITHUB_APP_CLIENT_ID: "test-client-id",
    GITHUB_APP_INSTALLATION_ID: "42",
    GITHUB_APP_PRIVATE_KEY: privateKeyPem,
    GITHUB_TOKEN: SHARED_TOKEN,
  };
}

describe("GitHub App sign-in", () => {
  it.each(["pkcs1", "pkcs8"] as const)("exchanges a signed App JWT made from a %s key", async (format) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      return url === INSTALLATION
        ? Response.json({ token: APP_TOKEN }, { status: 201 })
        : Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(pem(format)), fetchImpl);

    const issue = await github.request("POST", "/issues", { title: "Outage", assignees: ["operator"] });

    expect(issue).toEqual({ number: 7 });
    expect(calls.map(({ url }) => url)).toEqual([INSTALLATION, ISSUES]);
    expect(authHeader(calls[1].init).endsWith(APP_TOKEN)).toBe(true);
    expect(calls[1].init.body).toBe(JSON.stringify({ title: "Outage", assignees: ["operator"] }));
    expect(github.signedInAs).toBe("the app");

    const [header, claims, signature] = tokenFrom(authHeader(calls[0].init)).split(".");
    expect(verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${claims}`),
      createPublicKey(privateKey),
      Buffer.from(signature, "base64url"),
    )).toBe(true);
    const jwtClaims = JSON.parse(Buffer.from(claims, "base64url").toString()) as { iss: string; iat: number; exp: number };
    expect(jwtClaims.iss).toBe("test-client-id");
    expect(jwtClaims.iat).toBeLessThan(Date.now() / 1000);
    expect(jwtClaims.exp - jwtClaims.iat).toBe(600);
  });

  it("uses the shared token when app authentication fails before sending a repository request", async () => {
    const calls: Array<{ url: string; authorization: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, authorization: authHeader(init) });
      return url === INSTALLATION
        ? new Response("unauthorized", { status: 401 })
        : Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(), fetchImpl);

    await github.request("POST", "/issues", { title: "Outage" });

    expect(calls[0].authorization.endsWith(SHARED_TOKEN)).toBe(false);
    expect(calls[1].authorization.endsWith(SHARED_TOKEN)).toBe(true);
    expect(calls.map(({ url }) => url)).toEqual([INSTALLATION, ISSUES]);
    expect(github.signedInAs).toContain("the shared token, because the app couldn't sign in: GitHub app token request returned 401");
  });

  it("falls back on a malformed key before sending a repository request", async () => {
    const calls: Array<{ url: string; authorization: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), authorization: authHeader(init) });
      return Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;
    const github = new GitHub(
      "spoonjoy/spoonjoy-v2",
      appCredentials("not a PEM"),
      fetchImpl,
    );

    await github.request("POST", "/issues", { title: "Outage" });

    expect(calls.map(({ url }) => url)).toEqual([ISSUES]);
    expect(calls[0].authorization.endsWith(SHARED_TOKEN)).toBe(true);
    expect(github.signedInAs).toContain("the shared token, because the app couldn't sign in:");
  });

  it("falls back when app sign-in rejects with a non-Error value", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === INSTALLATION) return Promise.reject(null);
      return Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(), fetchImpl);

    await github.request("POST", "/issues", { title: "Outage" });

    expect(calls).toEqual([INSTALLATION, ISSUES]);
    expect(github.signedInAs).toContain("the shared token, because the app couldn't sign in: null");
  });

  it("does not retry a refused repository request with the shared token", async () => {
    const calls: Array<{ url: string; authorization: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, authorization: authHeader(init) });
      return url === INSTALLATION
        ? Response.json({ token: APP_TOKEN }, { status: 201 })
        : new Response("rate limited", {
            status: 403,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-limit": "5000",
              "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60),
            },
          });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(), fetchImpl);

    await expect(github.request("POST", "/issues", { title: "Outage" })).rejects.toThrow(
      /returned 403, with none of its 5000 requests left until .*signed in as the app/,
    );

    expect(calls[0].authorization.endsWith(SHARED_TOKEN)).toBe(false);
    expect(calls[1].authorization.endsWith(APP_TOKEN)).toBe(true);
    expect(calls.map(({ url }) => url)).toEqual([INSTALLATION, ISSUES]);
  });

  it("uses a configured shared token when App credentials are absent", async () => {
    let authorization = "";
    const fetchImpl = (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      authorization = authHeader(init);
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", { GITHUB_TOKEN: SHARED_TOKEN }, fetchImpl);

    await expect(github.request("POST", "/actions/workflows/mcp-oauth-canary.yml/dispatches", {})).resolves.toBeNull();

    expect(authorization.endsWith(SHARED_TOKEN)).toBe(true);
    expect(github.signedInAs).toBe("the shared token, because GitHub App credentials are not configured");
  });

  it("explains missing or incomplete credentials without making a request", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const absent = new GitHub("spoonjoy/spoonjoy-v2", {}, fetchImpl);
    const incomplete = new GitHub("spoonjoy/spoonjoy-v2", { GITHUB_APP_CLIENT_ID: "test-client-id" }, fetchImpl);

    await expect(absent.request("POST", "/issues", {})).rejects.toThrow("GitHub App credentials are not configured");
    await expect(incomplete.request("POST", "/issues", {})).rejects.toThrow("GitHub App credentials are incomplete");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(canSignIn({})).toBe(false);
    expect(canSignIn({ GITHUB_APP_PRIVATE_KEY: "present" })).toBe(true);
  });

  it("falls back if an app token response has no token", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return url === INSTALLATION
        ? Response.json({}, { status: 201 })
        : Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(), fetchImpl);

    await github.request("POST", "/issues", {});

    expect(calls).toEqual([INSTALLATION, ISSUES]);
    expect(github.signedInAs).toContain("the shared token, because the app couldn't sign in: GitHub app token response has no token");
  });

  it("formats an App-token rate limit without inventing a renewal time", async () => {
    const fetchImpl = (async () => new Response("limited", {
      status: 429,
      headers: { "x-ratelimit-remaining": "0" },
    })) as typeof fetch;
    const github = new GitHub("spoonjoy/spoonjoy-v2", appCredentials(), fetchImpl);

    await expect(github.request("POST", "/issues", {})).rejects.toThrow(
      "GitHub app token request returned 429, with none of its unknown requests left",
    );
  });
});

describe("uptime monitor GitHub App integration", () => {
  it("opens an assigned outage issue through the App when the shared token is exhausted", async () => {
    const store = new Map<string, string>();
    const calls: Array<{ url: string; authorization: string; body: unknown }> = [];
    const env: UptimeEnv = {
      TARGET_BASE_URL: "https://spoonjoy.app",
      RECIPE_PATH: "/recipes/r1",
      GITHUB_REPOSITORY: "spoonjoy/spoonjoy-v2",
      APP_REPOSITORY: "spoonjoy/spoonjoy-apple",
      ALERT_ASSIGNEE: "operator",
      ...appCredentials(),
      STATE: {
        get: async (key) => store.get(key) ?? null,
        put: async (key, value) => void store.set(key, value),
      },
    };
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (!url.startsWith("https://api.github.com/")) return new Response("down", { status: 503 });
      calls.push({
        url,
        authorization: authHeader(init),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url === INSTALLATION) return Response.json({ token: APP_TOKEN }, { status: 201 });
      return Response.json({ number: 7 }, { status: 201 });
    }) as typeof fetch;

    await runUptimeCheck(env, { fetchImpl, log: vi.fn() });
    const { state } = await runUptimeCheck(env, { fetchImpl, log: vi.fn() });

    expect(state.issueNumber).toBe(7);
    expect(calls[0].authorization.endsWith(SHARED_TOKEN)).toBe(false);
    expect(calls[1].authorization.endsWith(APP_TOKEN)).toBe(true);
    expect(calls.map(({ url }) => url)).toEqual([INSTALLATION, ISSUES]);
    expect(calls[1].body).toMatchObject({ title: "Production uptime check failing", assignees: ["operator"] });
  });

  it("starts the hourly workflow through the App and reports the identity on /checks", async () => {
    const store = new Map<string, string>();
    const env: ChecksEnv = {
      GITHUB_REPOSITORY: "spoonjoy/spoonjoy-v2",
      ...appCredentials(),
      STATE: {
        get: async (key) => store.get(key) ?? null,
        put: async (key, value) => void store.set(key, value),
      },
    };
    const calls: Array<{ url: string; authorization: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, authorization: authHeader(init) });
      return url === INSTALLATION
        ? Response.json({ token: APP_TOKEN }, { status: 201 })
        : new Response(null, { status: 204 });
    }) as typeof fetch;

    await startCheck(env, "mcp-oauth-canary.yml", { fetchImpl, log: vi.fn() });

    expect(calls[0].authorization.endsWith(SHARED_TOKEN)).toBe(false);
    expect(calls[1].authorization.endsWith(APP_TOKEN)).toBe(true);
    expect(calls.map(({ url }) => url)).toEqual([INSTALLATION, DISPATCH]);
    const { checksPage } = await import("../../workers/uptime-monitor/checks");
    expect(await checksPage(env)).toContain("signed in to GitHub as: the app");
  });
});
