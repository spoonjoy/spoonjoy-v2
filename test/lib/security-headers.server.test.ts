import { describe, expect, it } from "vitest";
import { CLAUDE_MCP_REDIRECT_URI } from "~/lib/oauth-server.server";
import {
  OAUTH_FORM_ACTION_ORIGIN_HEADER,
  SECURITY_HEADERS,
  buildContentSecurityPolicy,
  generateNonce,
  resolveContentSecurityPolicyMode,
  resolvePostHogBuildHost,
  resolvePostHogCspOrigins,
  withSecurityHeaders,
} from "~/lib/security-headers.server";

function directiveSources(csp: string, directive: string): string[] {
  const clause = csp
    .split("; ")
    .find((part) => part === directive || part.startsWith(`${directive} `));
  if (!clause) return [];
  return clause.split(" ").slice(1);
}

describe("withSecurityHeaders", () => {
  it("adds every baseline (non-CSP) security header", () => {
    const result = withSecurityHeaders(new Response("ok", { status: 200 }));
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(result.headers.get(name)).toBe(value);
    }
  });

  it("leaves out the opener policy where the browser would ignore it, on a plain http network address", () => {
    const opener = "Cross-Origin-Opener-Policy";
    const at = (url?: string) => withSecurityHeaders(new Response("ok"), undefined, undefined, url).headers.get(opener);
    expect(at("http://192.168.1.20:8080/recipes")).toBeNull();
    expect(at("http://recipes.home.arpa/")).toBeNull();
    for (const url of [undefined, "https://spoonjoy.app/", "http://localhost:8080/", "http://app.localhost/", "http://127.0.0.1:8080/", "http://[::1]:8080/"]) {
      expect(at(url), url).toBe(SECURITY_HEADERS[opener]);
    }
  });

  it("preserves the original status, body, and existing headers", async () => {
    const original = new Response("hello", {
      status: 201,
      statusText: "Created",
      headers: { "X-Existing": "kept", "Content-Type": "text/plain" },
    });

    const result = withSecurityHeaders(original);

    expect(result.status).toBe(201);
    expect(result.statusText).toBe("Created");
    expect(result.headers.get("X-Existing")).toBe("kept");
    expect(result.headers.get("Content-Type")).toBe("text/plain");
    await expect(result.text()).resolves.toBe("hello");
  });

  it("preserves an explicit no-referrer policy for sensitive routes", () => {
    const result = withSecurityHeaders(
      new Response("ok", { headers: { "Referrer-Policy": "no-referrer" } }),
    );

    expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("normalizes weaker explicit referrer policies to the baseline", () => {
    const result = withSecurityHeaders(
      new Response("ok", { headers: { "Referrer-Policy": "unsafe-url" } }),
    );

    expect(result.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("carries the Location header through on a redirect (null body)", () => {
    const result = withSecurityHeaders(
      new Response(null, { status: 308, headers: { Location: "https://spoonjoy.app/" } }),
    );
    expect(result.status).toBe(308);
    expect(result.headers.get("Location")).toBe("https://spoonjoy.app/");
    expect(result.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("does not constrain WebAuthn — Permissions-Policy leaves publickey-credentials alone", () => {
    const result = withSecurityHeaders(new Response("ok"));
    const permissions = result.headers.get("Permissions-Policy") ?? "";
    expect(permissions).not.toContain("publickey-credentials");
    expect(permissions).toContain("camera=()");
  });

  it("defaults absent or invalid CSP modes to enforcement", () => {
    const result = withSecurityHeaders(new Response("ok"));
    expect(result.headers.get("Content-Security-Policy")).toBe(
      buildContentSecurityPolicy(),
    );
    expect(result.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
  });

  it("embeds the per-request nonce in the default enforcing CSP when provided", () => {
    const result = withSecurityHeaders(new Response("ok"), "test-nonce-123");
    expect(result.headers.get("Content-Security-Policy")).toBe(
      buildContentSecurityPolicy("test-nonce-123"),
    );
    expect(result.headers.get("Content-Security-Policy")).toContain(
      "'nonce-test-nonce-123'",
    );
  });

  it("allows only a validated OAuth callback origin for consent form redirects", () => {
    const result = withSecurityHeaders(new Response("ok", {
      headers: { [OAUTH_FORM_ACTION_ORIGIN_HEADER]: "https://claude.ai" },
    }));
    const csp = result.headers.get("Content-Security-Policy") ?? "";

    expect(directiveSources(csp, "form-action")).toEqual(["'self'", "https://claude.ai"]);
    expect(result.headers.get(OAUTH_FORM_ACTION_ORIGIN_HEADER)).toBeNull();
  });

  const signInFor = (callback: string, page = "/login", path = "/oauth/authorize") =>
    `https://spoonjoy.app${page}?${new URLSearchParams({ redirectTo: `${path}?${new URLSearchParams({ redirect_uri: callback })}` })}`;

  it.each([
    ["/login", signInFor(CLAUDE_MCP_REDIRECT_URI), ["https://claude.ai"]],
    ["/signup", signInFor(CLAUDE_MCP_REDIRECT_URI, "/signup"), ["https://claude.ai"]],
    ["another page", signInFor(CLAUDE_MCP_REDIRECT_URI, "/recipes"), []],
    ["another app's callback", signInFor("https://attacker.example/cb"), []],
    ["another way back", signInFor(CLAUDE_MCP_REDIRECT_URI, "/login", "/recipes"), []],
    ["a plain sign-in", "https://spoonjoy.app/login", []],
  ])("lets a sign-in form go on only to Claude's callback, for Claude's connection request: %s", (_name, url, extra) => {
    const csp = withSecurityHeaders(new Response("ok"), undefined, null, url).headers.get("Content-Security-Policy") ?? "";
    expect(directiveSources(csp, "form-action")).toEqual(["'self'", ...extra]);
  });

  it.each([
    "http://evil.example",
    "https://claude.ai/callback",
    "https://user:password@claude.ai",
    "not an origin",
  ])("ignores and strips an unsafe OAuth form-action origin: %s", (origin) => {
    const result = withSecurityHeaders(new Response("ok", {
      headers: { [OAUTH_FORM_ACTION_ORIGIN_HEADER]: origin },
    }));
    const csp = result.headers.get("Content-Security-Policy") ?? "";

    expect(directiveSources(csp, "form-action")).toEqual(["'self'"]);
    expect(result.headers.get(OAUTH_FORM_ACTION_ORIGIN_HEADER)).toBeNull();
  });

  it.each(["http://localhost:5173", "http://127.0.0.1:8788"])(
    "allows a registered loopback OAuth callback origin: %s",
    (origin) => {
      const result = withSecurityHeaders(new Response("ok", {
        headers: { [OAUTH_FORM_ACTION_ORIGIN_HEADER]: origin },
      }));
      const csp = result.headers.get("Content-Security-Policy") ?? "";

      expect(directiveSources(csp, "form-action")).toEqual(["'self'", origin]);
      expect(result.headers.get(OAUTH_FORM_ACTION_ORIGIN_HEADER)).toBeNull();
    },
  );

  it.each([undefined, null, "", " ", "ENFORCE", "Report-Only", "invalid"])(
    "fails closed for a non-exact CSP mode: %s",
    (mode) => {
      expect(resolveContentSecurityPolicyMode({ SPOONJOY_CSP_MODE: mode })).toBe("enforce");
      const result = withSecurityHeaders(new Response("ok"), undefined, {
        SPOONJOY_CSP_MODE: mode,
      });
      expect(result.headers.get("Content-Security-Policy")).toBeTruthy();
      expect(result.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
    },
  );

  it("ships an enforcing CSP, not report-only, when the environment selects enforcement", () => {
    const result = withSecurityHeaders(
      new Response("ok"),
      "enforced-nonce",
      { SPOONJOY_CSP_MODE: "enforce" },
    );

    expect(result.headers.get("Content-Security-Policy")).toBe(
      buildContentSecurityPolicy("enforced-nonce"),
    );
    expect(result.headers.get("Content-Security-Policy")).toContain("'nonce-enforced-nonce'");
    expect(result.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
  });

  it("keeps the one-commit rollback flag report-only and non-enforcing", () => {
    const result = withSecurityHeaders(
      new Response("ok"),
      "rollback-nonce",
      { SPOONJOY_CSP_MODE: "report-only" },
    );

    expect(result.headers.get("Content-Security-Policy-Report-Only")).toBe(
      buildContentSecurityPolicy("rollback-nonce"),
    );
    expect(result.headers.get("Content-Security-Policy")).toBeNull();
  });
});

describe("buildContentSecurityPolicy", () => {
  it("locks down the framing/object/base/form surface", () => {
    const csp = buildContentSecurityPolicy();
    expect(directiveSources(csp, "default-src")).toEqual(["'self'"]);
    expect(directiveSources(csp, "base-uri")).toEqual(["'self'"]);
    expect(directiveSources(csp, "object-src")).toEqual(["'none'"]);
    expect(directiveSources(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(directiveSources(csp, "form-action")).toEqual(["'self'"]);
  });

  it("nonces script-src and drops 'unsafe-inline' when a nonce is supplied", () => {
    const csp = buildContentSecurityPolicy("abc");
    expect(directiveSources(csp, "script-src")).toEqual([
      "'self'",
      "'nonce-abc'",
      "https://us-assets.i.posthog.com",
    ]);
    expect(directiveSources(csp, "script-src")).not.toContain("'unsafe-inline'");
  });

  it("omits the nonce token from script-src for non-HTML responses (no inline scripts)", () => {
    const csp = buildContentSecurityPolicy();
    expect(directiveSources(csp, "script-src")).toEqual([
      "'self'",
      "https://us-assets.i.posthog.com",
    ]);
    expect(directiveSources(csp, "script-src")).not.toContain("'unsafe-inline'");
  });

  it("keeps 'unsafe-inline' on style-src (React style attributes cannot be nonced)", () => {
    const csp = buildContentSecurityPolicy("abc");
    expect(directiveSources(csp, "style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("allows the real runtime dependencies (fonts, broad images, PostHog ingest)", () => {
    const csp = buildContentSecurityPolicy();
    // The web fonts are the app's own assets, so no font or stylesheet comes from Google.
    expect(directiveSources(csp, "font-src")).toEqual(["'self'"]);
    expect(directiveSources(csp, "img-src")).toEqual(["'self'", "data:", "blob:", "https:"]);
    expect(directiveSources(csp, "connect-src")).toEqual([
      "'self'",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]);
  });

  it("uses the configured HTTPS PostHog host and matching assets origin", () => {
    const csp = buildContentSecurityPolicy("abc", {
      VITE_POSTHOG_HOST: " https://eu.i.posthog.com/project/123?ignored=1 ",
    });

    expect(directiveSources(csp, "script-src")).toEqual([
      "'self'",
      "'nonce-abc'",
      "https://eu-assets.i.posthog.com",
    ]);
    expect(directiveSources(csp, "connect-src")).toEqual([
      "'self'",
      "https://eu.i.posthog.com",
      "https://eu-assets.i.posthog.com",
    ]);
  });

  it("allows a validated custom HTTPS PostHog origin without carrying URL path data", () => {
    const csp = buildContentSecurityPolicy(undefined, {
      VITE_POSTHOG_HOST: "https://analytics.example.com/posthog?secret=ignored",
    });

    expect(directiveSources(csp, "script-src")).toEqual([
      "'self'",
      "https://analytics.example.com",
    ]);
    expect(directiveSources(csp, "connect-src")).toEqual([
      "'self'",
      "https://analytics.example.com",
    ]);
    expect(csp).not.toContain("secret=ignored");
    expect(csp).not.toContain("/posthog");
  });

  it("falls back to the conservative US PostHog origins for unsafe configured hosts", () => {
    for (const VITE_POSTHOG_HOST of [
      "http://eu.i.posthog.com",
      "javascript:alert(1)",
      "https://user:pass@eu.i.posthog.com",
      "   ",
      "not a url",
    ]) {
      expect(resolvePostHogCspOrigins({ VITE_POSTHOG_HOST })).toEqual({
        ingestOrigin: "https://us.i.posthog.com",
        assetsOrigin: "https://us-assets.i.posthog.com",
      });
    }
  });

  it("builds the same policy from its per-isolate cache as from scratch, for every nonce and host", () => {
    const hosts = [undefined, "https://eu.i.posthog.com", "https://analytics.example.com/p", "not a url"];
    const fresh = (nonce: string | undefined, host: string | undefined) =>
      buildContentSecurityPolicy(nonce, { VITE_POSTHOG_HOST: host }, "https://oauth.example");
    for (const host of hosts) {
      for (const nonce of [undefined, "", "n0nce+/=", "second-nonce"]) {
        const env = host === undefined ? undefined : { VITE_POSTHOG_HOST: host };
        const cached = buildContentSecurityPolicy(nonce, env);
        // The same call twice, from the cache the first call filled.
        expect(buildContentSecurityPolicy(nonce, env)).toBe(cached);
        // Uncached serialization (an OAuth form-action origin bypasses the cache) differs
        // only in form-action.
        expect(fresh(nonce, host).replace("form-action 'self' https://oauth.example", "form-action 'self'")).toBe(cached);
        if (nonce) {
          expect(directiveSources(cached, "script-src")).toContain(`'nonce-${nonce}'`);
        } else {
          expect(cached).not.toContain("'nonce-");
        }
      }
    }
    expect(buildContentSecurityPolicy("a", null)).toBe(buildContentSecurityPolicy("a"));
  });

  it("refuses to cache a policy in which the nonce would not appear exactly once", () => {
    // A (valid) host that contains the marker puts it in two directives.
    expect(() =>
      buildContentSecurityPolicy("abc", { VITE_POSTHOG_HOST: "https://spoonjoy-csp-nonce-marker.example" }),
    ).toThrow("The CSP nonce marker appears 3 times; expected exactly once.");
  });

  it("points violations at the sink route (legacy report-uri + modern report-to)", () => {
    const csp = buildContentSecurityPolicy();
    expect(directiveSources(csp, "report-uri")).toEqual(["/csp-report"]);
    expect(directiveSources(csp, "report-to")).toEqual(["csp-endpoint"]);
  });
});

describe("resolvePostHogBuildHost", () => {
  it.each([
    ["US", "https://us.i.posthog.com"],
    ["EU", "https://eu.i.posthog.com"],
    ["custom", "https://analytics.example.com"],
  ])("uses the authoritative Wrangler host for %s production and QA builds", (_label, host) => {
    const wrangler = {
      vars: { VITE_POSTHOG_HOST: host },
      env: { qa: { vars: { VITE_POSTHOG_HOST: host } } },
    };

    expect(resolvePostHogBuildHost(wrangler)).toBe(host);
    expect(resolvePostHogBuildHost(wrangler, "qa")).toBe(host);
  });

  it("fails closed for a missing environment or an invalid deployment host", () => {
    const wrangler = {
      vars: { VITE_POSTHOG_HOST: "http://us.i.posthog.com" },
      env: { qa: { vars: {} } },
    };

    expect(() => resolvePostHogBuildHost(wrangler)).toThrow(/origin-only HTTPS/);
    expect(() => resolvePostHogBuildHost(wrangler, "qa")).toThrow(/origin-only HTTPS/);
    expect(() => resolvePostHogBuildHost(wrangler, "missing")).toThrow(/missing/);
    expect(() => resolvePostHogBuildHost(null as never)).toThrow(/production.*missing/);
    expect(() => resolvePostHogBuildHost({
      vars: { VITE_POSTHOG_HOST: " https://us.i.posthog.com " },
    })).toThrow(/origin-only HTTPS/);
  });
});

describe("generateNonce", () => {
  it("returns a non-empty base64 string, unique per call", () => {
    const a = generateNonce();
    const b = generateNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a.length).toBeGreaterThanOrEqual(16);
    expect(a).not.toBe(b);
  });
});
