import { inspect } from "node:util";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";

import * as smokeHelpers from "../../scripts/smoke-live-helpers.mjs";
import {
  requestFromCandidateWorker,
  runCanaryAttempts,
  canaryRestartLine,
  MCP_CANARY_MAX_ATTEMPTS,
  OtherWorkerVersionError,
  assertConsentActionRedirect,
  assertResponseStatus,
  assertWorkerVersionResponse,
  buildWorkerVersionRequestHeaders,
  buildD1CommandArgs,
  buildMcpCanaryCleanupD1Args,
  buildMcpCanaryConnectionResourceD1Args,
  buildMcpCanaryIssueBody,
  buildMcpCanaryLegacyRefreshInsertD1Args,
  buildMcpCanaryStepSummary,
  buildMcpCanaryUserLookupD1Args,
  buildMcpOAuthAuditSummary,
  buildMcpOAuthInvariantAuditD1Args,
  buildQaR2DeleteArgs,
  buildQaR2GetArgs,
  buildCleanupD1Args,
  buildUserCountD1Args,
  buildWorkerVersionOverrideHeaders,
  buildBrowserEnvironment,
  buildD1CommandEnvironment,
  createWorkerVersionResponseTracker,
  publicStaticAssetPaths,
  completeConsentSubmission,
  decideMcpCanaryIssueAction,
  findMcpCanarySecretLeaks,
  isRouteActionResponse,
  installWorkerVersionBrowserRouting,
  isQaR2ObjectMissingError,
  mcpOAuthAuditHasFailures,
  normalizeMcpOAuthAuditRows,
  parseD1CountOutput,
  parseD1RowsOutput,
  parseMcpCanaryArgs,
  parseMcpOAuthAuditArgs,
  parseSmokeArgs,
  readGitMetadata,
  redactMcpCanaryText,
  runOAuthNavigationCanary,
  serializeOAuthNavigationEvidence,
  serializeSanitizedMcpCanaryReport,
  shouldRunAppleOAuthCheck,
  usesLocalD1,
  validateMcpCanaryRecoveryEvidence,
  waitForBrowserWorkerVersionReady,
  waitForWorkerChannelsReady,
  waitForWorkerVersionReady,
} from "../../scripts/smoke-live-helpers.mjs";
import { buildDisposableUserInsertD1Args } from "../../scripts/smoke-disposable-user.mjs";
import { createReleaseCommandRunner } from "../../scripts/deploy-production-canary";

const CANDIDATE_VERSION = "22222222-2222-4222-8222-222222222222";

describe("smoke-live helpers", () => {
  const appleCanary = {
    provider: "apple",
    appOrigin: "https://spoonjoy.app",
    expectedProviderHost: "appleid.apple.com",
    expectedProviderPath: "/auth/authorize",
    expectedClientId: "app.spoonjoy.client",
    expectedRedirectUri: "https://spoonjoy.app/.redwood/functions/auth/oauth?method=loginWithApple",
    expectedResponseMode: "form_post",
    redirectTo: "/oauth/authorize?client_id=abc&response_type=code",
    publicSignInMarker: "Sign in to Apple",
    publicErrorSentinel: "invalid_request",
  };

  const successfulAppleObservation = {
    controllerUrl: "https://spoonjoy.app/sw.js?raw-secret=never-persist",
    documentUrl: `https://spoonjoy.app/auth/apple?redirectTo=${encodeURIComponent(appleCanary.redirectTo)}`,
    providerUrl: "https://appleid.apple.com/auth/authorize?client_id=app.spoonjoy.client&redirect_uri=https%3A%2F%2Fspoonjoy.app%2F.redwood%2Ffunctions%2Fauth%2Foauth%3Fmethod%3DloginWithApple&response_mode=form_post&state=private-state&nonce=private-nonce&code_challenge=private-pkce",
    publicSignInMarkerPresent: true,
    publicErrorSentinelPresent: false,
    cspViolations: [],
    cookies: "session=private-cookie",
    providerText: "Sign in to Apple private provider DOM",
  };

  it("accepts an OAuth consent redirect without touching its body or callback fallback", async () => {
    const response = { status: vi.fn(() => 302), text: vi.fn() };

    await expect(assertConsentActionRedirect(response)).resolves.toBeUndefined();

    expect(response.text).not.toHaveBeenCalled();
  });

  it("fails consent immediately with the action status and bounded response body", async () => {
    const response = {
      status: vi.fn(() => 400),
      text: vi.fn(async () => {
        return `${"x".repeat(200)}private-tail`;
      }),
    };

    const error: unknown = await assertConsentActionRedirect(response).catch((caught) => caught);

    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error("expected redirect assertion to throw");
    expect(error.message).toBe(`Consent action failed with 400: ${"x".repeat(200)}`);
    expect(error.message).not.toContain("private-tail");
  });

  it("reports an unavailable consent error body without masking the action status", async () => {
    const response = {
      status: vi.fn(() => 503),
      text: vi.fn(async () => {
        throw new Error("body stream failed");
      }),
    };

    await expect(assertConsentActionRedirect(response)).rejects.toThrow(
      "Consent action failed with 503: <response body unavailable>",
    );
  });

  // Production's hourly canary failed on "MCP initialize failed with 503" (run 52616733134) and kept nothing else to
  // tell which Worker version answered or what it asked for. The message goes to stderr and the public issue, so it
  // repeats nothing from the answer beyond a known error code and a bounded Retry-After.
  it("names a failed step's Worker version, known error code and bounded Retry-After, and nothing else", async () => {
    const answer = (status: number, headers: Record<string, string>, body: string) => ({
      status: () => status,
      headers: () => headers,
      text: vi.fn(async () => body),
    });
    const appCode = readFileSync("app/lib/d1-write-retry.server.ts", "utf8").match(/D1_WRITE_UNAVAILABLE_CODE = "([^"]+)"/)?.[1];
    const worker = "11111111-1111-4111-8111-111111111111";

    await expect(assertResponseStatus(answer(200, {}, ""), 200, "MCP initialize")).resolves.toBeUndefined();
    await expect(assertResponseStatus(
      answer(503, { "x-spoonjoy-worker-version": worker, "retry-after": "1" }, JSON.stringify({ error: appCode, message: "busy" })),
      200,
      "MCP initialize",
    )).rejects.toThrow(`MCP initialize failed with 503 (worker ${worker}; error temporarily_unavailable; Retry-After 1s)`);
    await expect(assertResponseStatus(
      answer(503, { "x-spoonjoy-worker-version": worker }, JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, data: { code: appCode } } })),
      200,
      "MCP tools/list",
    )).rejects.toThrow(`MCP tools/list failed with 503 (worker ${worker}; error temporarily_unavailable)`);
    await expect(assertResponseStatus(answer(400, {}, JSON.stringify({ error: "invalid_grant" })), 200, "authorization_code exchange"))
      .rejects.toThrow("authorization_code exchange failed with 400 (worker unknown; error invalid_grant)");
    // A Content-Security-Policy alone doesn't say which Worker answered, and a missing marker doesn't say who did.
    await expect(assertResponseStatus(answer(503, { "content-security-policy": "default-src 'self'" }, ""), 200, "MCP initialize"))
      .rejects.toThrow(/^MCP initialize failed with 503 \(worker unknown\)$/);
    await expect(assertResponseStatus(answer(502, {}, "<html>Bad gateway</html>"), 200, "API health"))
      .rejects.toThrow(/^API health failed with 502 \(worker unknown\)$/);
    await expect(assertResponseStatus(answer(404, { "x-spoonjoy-worker-version": worker }, JSON.stringify({ error: { code: -32601 } })), 200, "MCP tools/call"))
      .rejects.toThrow(new RegExp(`^MCP tools/call failed with 404 \\(worker ${worker}\\)$`));
    await expect(assertResponseStatus(answer(500, { "x-spoonjoy-worker-version": worker }, "{}"), 200, "MCP initialize"))
      .rejects.toThrow(new RegExp(`^MCP initialize failed with 500 \\(worker ${worker}\\)$`));
    const unreadable = { status: () => 502, headers: () => ({ "retry-after": "30" }), text: vi.fn(async () => { throw new Error("stream"); }) };
    await expect(assertResponseStatus(unreadable, 200, "API health"))
      .rejects.toThrow(/^API health failed with 502 \(worker unknown; Retry-After 30s\)$/);

    // Private-looking text, in the body or a header, never reaches the message.
    const privateText = "sj_live_private_token_0123456789 cook@example.com";
    await expect(assertResponseStatus(answer(503, { "x-spoonjoy-worker-version": privateText }, ""), 200, "MCP initialize"))
      .rejects.toThrow(/^MCP initialize failed with 503 \(worker unknown\)$/);
    const privateAnswers: Array<[body: string, retryAfter: string]> = [
      [JSON.stringify({ error: privateText }), privateText],
      [JSON.stringify({ error: { data: { code: privateText } } }), "Wed, 21 Oct 2026 07:28:00 GMT"],
      [`<p>${privateText}</p>`, "5000"],
    ];
    for (const [body, retryAfter] of privateAnswers) {
      const error: unknown = await assertResponseStatus(answer(503, { "retry-after": retryAfter }, body), 200, "MCP initialize").catch((caught) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("MCP initialize failed with 503 (worker unknown)");
    }
  });

  it("names what answered at each of the live canary's status checks", () => {
    const source = readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8");
    expect(source).not.toMatch(/failed with \$\{response\.status\(\)\}/);
    expect(source.match(/await assertResponseStatus\(response, /g)).toHaveLength(7);
  });

  it("observes both consent waiters before submission and returns their successful values", async () => {
    const callbackRequestValue = { url: () => "https://claude.ai/api/mcp/auth_callback?code=ok" };
    const consentActionResponse = { status: () => 302, text: vi.fn() };
    const submit = vi.fn(async () => undefined);

    await expect(completeConsentSubmission({
      callbackRequest: Promise.resolve(callbackRequestValue),
      consentResponse: Promise.resolve(consentActionResponse),
      submit,
    })).resolves.toEqual({ callbackRequestValue, consentActionResponse });

    expect(submit).toHaveBeenCalledOnce();
  });

  it("settles a concurrent callback rejection when the consent waiter fails", async () => {
    const callbackFailure = new Error("callback waiter timed out");
    const consentFailure = new Error("consent waiter timed out");

    await expect(completeConsentSubmission({
      callbackRequest: Promise.reject(callbackFailure),
      consentResponse: Promise.reject(consentFailure),
      submit: async () => undefined,
    })).rejects.toBe(consentFailure);
  });

  it("runs a provider-parameterized observable OAuth navigation canary", async () => {
    const observe = vi.fn(async () => ({ ...successfulAppleObservation, cspViolations: null }));

    await expect(runOAuthNavigationCanary({ ...appleCanary, observe })).resolves.toEqual({
      provider: "apple",
      appOrigin: "https://spoonjoy.app",
      controllerPath: "/sw.js",
      documentPath: "/auth/apple",
      providerHost: "appleid.apple.com",
      clientIdMatches: true,
      redirectUriMatches: true,
      responseModeMatches: true,
      redirectToPreserved: true,
      publicSignInMarkerPresent: true,
      publicErrorSentinelAbsent: true,
      cspViolations: [],
    });
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      provider: "apple",
      appOrigin: "https://spoonjoy.app",
      documentPath: "/auth/apple",
      controllerPath: "/sw.js",
    }));
  });

  function createOAuthPageHarness({
    controllerInitially = true,
    hasServiceWorker = true,
    href = successfulAppleObservation.documentUrl,
    captureDocumentRequest = true,
    documentRequestUrl = successfulAppleObservation.documentUrl,
    documentRequestFrameId = "root-frame",
    markerResult = true,
    sentinelResult = false,
    title = "",
    missingCspState = false,
    initialCspEvents = [],
    replacePageCspStateAfterClick = false,
  } = {}) {
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const controller = { scriptURL: "https://spoonjoy.app/sw.js" };
    const fakeNavigator = hasServiceWorker
      ? { serviceWorker: { ready: Promise.resolve(), controller: controllerInitially ? controller : null } }
      : {};
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: fakeNavigator,
    });

    let securityPolicyHandler: ((event: Record<string, string>) => void) | undefined;
    const exposedBindings: string[] = [];
    let documentRequestHandler: ((event: { type: string; frameId: string; request: { url: string } }) => void) | undefined;
    const cdp = {
      send: vi.fn(async (method: string) => method === "Page.getFrameTree"
        ? { frameTree: { frame: { id: "root-frame" } } }
        : undefined),
      on: vi.fn((_name: string, handler: typeof documentRequestHandler) => {
        documentRequestHandler = handler;
        handler?.({ type: "Fetch", frameId: "root-frame", request: { url: documentRequestUrl } });
        handler?.({ type: "Document", frameId: "root-frame", request: { url: "https://spoonjoy.app/not-apple" } });
        if (captureDocumentRequest) {
          handler?.({ type: "Document", frameId: documentRequestFrameId, request: { url: documentRequestUrl } });
        }
      }),
      off: vi.fn(),
      detach: vi.fn(async () => undefined),
    };
    const link = {
      getAttribute: vi.fn(async () => href),
      click: vi.fn(async () => {
        if (replacePageCspStateAfterClick) {
          globalThis.__spoonjoyOAuthCanary = { cspViolations: [], phase: "login-load" };
        }
      }),
    };
    const page = {
      exposeFunction: vi.fn(async (name: string, callback: (...args: unknown[]) => unknown) => {
        exposedBindings.push(name);
        Object.defineProperty(globalThis, name, { configurable: true, value: callback });
      }),
      addInitScript: vi.fn(async (callback: (binding: string) => void, binding: string) => {
        const originalAddEventListener = globalThis.addEventListener;
        globalThis.addEventListener = ((name: string, handler: (event: Record<string, string>) => void) => {
          expect(name).toBe("securitypolicyviolation");
          securityPolicyHandler = handler;
        }) as typeof globalThis.addEventListener;
        callback(binding);
        globalThis.addEventListener = originalAddEventListener;
        for (const event of initialCspEvents) securityPolicyHandler?.(event);
      }),
      goto: vi.fn(async () => undefined),
      evaluate: vi.fn(async (callback: () => unknown) => {
        if (
          missingCspState
          && (
            callback.toString().includes("?.cspViolations")
            || callback.toString().includes("cspViolations ??")
          )
        ) {
          delete globalThis.__spoonjoyOAuthCanary;
        }
        return await callback();
      }),
      reload: vi.fn(async () => {
        if ("serviceWorker" in fakeNavigator) fakeNavigator.serviceWorker.controller = controller;
      }),
      context: vi.fn(() => ({ newCDPSession: vi.fn(async () => cdp) })),
      getByRole: vi.fn(() => link),
      waitForURL: vi.fn(async (predicate: (url: URL) => boolean) => {
        expect(predicate(new URL("https://spoonjoy.app/login"))).toBe(false);
        expect(predicate(new URL(successfulAppleObservation.providerUrl))).toBe(true);
      }),
      getByText: vi.fn((text: string) => ({
        first: () => ({
          isVisible: () => {
            const result = text === appleCanary.publicSignInMarker ? markerResult : sentinelResult;
            return result === "reject" ? Promise.reject(new Error("not found")) : Promise.resolve(result);
          },
        }),
      })),
      title: vi.fn(async () => title),
      url: vi.fn(() => successfulAppleObservation.providerUrl),
    };

    return {
      page,
      restore() {
        delete globalThis.__spoonjoyOAuthCanary;
        for (const name of exposedBindings) delete globalThis[name];
        if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
      },
    };
  }

  it("observes the real page adapter with an already-controlled rendered link", async () => {
    const harness = createOAuthPageHarness();
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page })).resolves.toMatchObject({
        controllerPath: "/sw.js",
        documentPath: "/auth/apple",
        redirectToPreserved: true,
      });
      expect(harness.page.reload).not.toHaveBeenCalled();
    } finally {
      harness.restore();
    }
  });

  it("rejects a provider handoff when no matching top-level document request was observed", async () => {
    const harness = createOAuthPageHarness({ captureDocumentRequest: false });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .rejects.toThrow(/document navigation.*\/auth\/apple/i);
    } finally {
      harness.restore();
    }
  });

  describe("when the page doesn't leave after the press", () => {
    const address = "https://spoonjoy.app/auth/apple?redirectTo=%2Fsecret";
    const sent = { name: "Network.requestWillBeSent", type: "Document", frameId: "root-frame", requestId: "1", request: { url: address } };

    it.each([
      ["The page didn't leave for apple", "was never sent", []],
      ["The page didn't leave for apple", "was sent and got no answer", [sent, { name: "Network.responseReceived", requestId: "another", response: { status: 200 } }]],
      ["The page left for apple but didn't finish loading", "was answered with 302", [
        sent,
        { ...sent, request: { url: "https://appleid.apple.com/" }, redirectResponse: { status: 302 } },
        { name: "Network.responseReceived", requestId: "1", response: { status: 200 } },
      ]],
      ["The page didn't leave for apple", "was answered with 503", [sent, { name: "Network.responseReceived", requestId: "1", response: { status: 503 } }]],
    ])("says: %s, the request %s, without an address", async (where, what, events) => {
      const harness = createOAuthPageHarness();
      const handlers = new Map<string, (event: object) => void>();
      const cdp = {
        send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "root-frame" } } } : undefined),
        on: (name: string, handler: (event: object) => void) => handlers.set(name, handler),
        off: (name: string) => handlers.delete(name),
        detach: async () => undefined,
      };
      harness.page.context.mockReturnValue({ newCDPSession: vi.fn(async () => cdp) } as never);
      harness.page.waitForURL.mockImplementation(async () => {
        for (const { name, ...event } of events) handlers.get(name)?.(event);
        harness.page.url.mockReturnValue(where.includes("left") ? "https://appleid.apple.com/auth?state=secret" : "https://spoonjoy.app/login");
        throw Object.assign(new Error(`Timeout 15000ms exceeded.\n  navigated to "${address}"`), { name: "TimeoutError" });
      });
      try {
        const error = await runOAuthNavigationCanary({ ...appleCanary, page: harness.page }).catch((caught: Error) => caught);
        expect(error.message).toBe(`${where} (TimeoutError): the request for /auth/apple ${what}.`);
        expect(inspect(error, { showHidden: true })).not.toContain("ecret");
        expect(handlers.size).toBe(0);
      } finally {
        harness.restore();
      }
    });
  });

  it("rejects a matching child-frame document request without a matching root-frame request", async () => {
    const harness = createOAuthPageHarness({ documentRequestFrameId: "child-frame" });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .rejects.toThrow(/document navigation.*\/auth\/apple/i);
    } finally {
      harness.restore();
    }
  });

  it("retains a pre-handoff Spoonjoy CSP violation across provider document replacement", async () => {
    const harness = createOAuthPageHarness({
      replacePageCspStateAfterClick: true,
      initialCspEvents: [{
        effectiveDirective: "form-action",
        violatedDirective: "unused",
        documentURI: "https://spoonjoy.app/login",
        blockedURI: "https://spoonjoy.app/auth/apple",
      }],
    });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .rejects.toThrow(/CSP violation/i);
    } finally {
      harness.restore();
    }
  });

  it("ignores CSP violations emitted by the provider document", async () => {
    const harness = createOAuthPageHarness({
      initialCspEvents: [{
        effectiveDirective: "",
        violatedDirective: "script-src",
        documentURI: "https://appleid.apple.com/auth/authorize",
        blockedURI: "https://provider-cdn.example/file.js",
      }],
    });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .resolves.toMatchObject({ cspViolations: [] });
    } finally {
      harness.restore();
    }
  });

  it("covers controller reload, request capture, absent redirect, and title/catch fallbacks", async () => {
    const harness = createOAuthPageHarness({
      controllerInitially: false,
      href: null,
      captureDocumentRequest: true,
      documentRequestUrl: "https://spoonjoy.app/auth/apple",
      markerResult: "reject",
      sentinelResult: "reject",
      title: appleCanary.publicSignInMarker,
      missingCspState: true,
    });
    try {
      const { redirectTo: _redirectTo, ...withoutRedirect } = appleCanary;
      await expect(runOAuthNavigationCanary({ ...withoutRedirect, page: harness.page })).resolves.toMatchObject({
        redirectToPreserved: true,
        publicSignInMarkerPresent: true,
        publicErrorSentinelAbsent: true,
      });
      expect(harness.page.reload).toHaveBeenCalledOnce();
    } finally {
      harness.restore();
    }
  });

  it("covers the page adapter's missing-service-worker failure", async () => {
    const harness = createOAuthPageHarness({ hasServiceWorker: false });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .rejects.toThrow(/service-worker controller/i);
    } finally {
      harness.restore();
    }
  });

  it.each([
    [false, false, "", /public sign-in marker/i],
    [true, true, "", /public error sentinel/i],
  ])("covers real-page marker and sentinel rejection branches", async (markerResult, sentinelResult, title, expected) => {
    const harness = createOAuthPageHarness({ markerResult, sentinelResult, title });
    try {
      await expect(runOAuthNavigationCanary({ ...appleCanary, page: harness.page }))
        .rejects.toThrow(expected as RegExp);
    } finally {
      harness.restore();
    }
  });

  it("serializes only the exact privacy-safe OAuth evidence allowlist", () => {
    const projected = {
      provider: "apple",
      appOrigin: "https://spoonjoy.app",
      controllerPath: "/sw.js",
      documentPath: "/auth/apple",
      providerHost: "appleid.apple.com",
      clientIdMatches: true,
      redirectUriMatches: true,
      responseModeMatches: true,
      redirectToPreserved: true,
      publicSignInMarkerPresent: true,
      publicErrorSentinelAbsent: true,
      cspViolations: [{
        directive: "form-action",
        documentPath: "/login",
        blockedOrigin: "https://spoonjoy.app",
        phase: "provider-click",
        state: "must-not-survive",
      }],
      state: "private-state",
      codeVerifier: "private-verifier",
      codeChallenge: "private-challenge",
      nonce: "private-nonce",
      cookie: "private-cookie",
      providerUrl: successfulAppleObservation.providerUrl,
      documentUrl: successfulAppleObservation.documentUrl,
      providerText: successfulAppleObservation.providerText,
      unexpected: { nested: "private" },
    };

    const serialized = serializeOAuthNavigationEvidence(projected);
    const parsed = JSON.parse(serialized);
    expect(Object.keys(parsed)).toEqual([
      "provider",
      "appOrigin",
      "controllerPath",
      "documentPath",
      "providerHost",
      "clientIdMatches",
      "redirectUriMatches",
      "responseModeMatches",
      "redirectToPreserved",
      "publicSignInMarkerPresent",
      "publicErrorSentinelAbsent",
      "cspViolations",
    ]);
    expect(parsed.cspViolations).toEqual([{
      directive: "form-action",
      documentPath: "/login",
      blockedOrigin: "https://spoonjoy.app",
      phase: "provider-click",
    }]);
    for (const secret of [
      "private-state",
      "private-verifier",
      "private-challenge",
      "private-nonce",
      "private-cookie",
      "Sign in to Apple private provider DOM",
      "redirect_uri=",
      "state=",
      "unexpected",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("projects malformed and missing evidence to fixed non-secret sentinels", () => {
    const unstringifiable = Symbol("must-not-survive");
    const parsed = JSON.parse(serializeOAuthNavigationEvidence({
      provider: "private-provider",
      appOrigin: unstringifiable,
      controllerPath: unstringifiable,
      documentPath: unstringifiable,
      providerHost: "private/host",
      cspViolations: [{
        directive: "private-directive",
        documentPath: unstringifiable,
        blockedOrigin: unstringifiable,
        phase: "private-phase",
      }],
    }));

    expect(parsed).toEqual({
      provider: "unknown",
      appOrigin: "invalid",
      controllerPath: "/invalid",
      documentPath: "/invalid",
      providerHost: "invalid",
      clientIdMatches: false,
      redirectUriMatches: false,
      responseModeMatches: false,
      redirectToPreserved: false,
      publicSignInMarkerPresent: false,
      publicErrorSentinelAbsent: false,
      cspViolations: [{
        directive: "unknown",
        documentPath: "/invalid",
        blockedOrigin: "invalid",
        phase: "unknown",
      }],
    });
    expect(JSON.parse(serializeOAuthNavigationEvidence(null)).cspViolations).toEqual([]);
  });

  it.each([
    ["missing controller", { controllerUrl: null }, /service-worker controller/i],
    ["wrong controller", { controllerUrl: "https://spoonjoy.app/not-sw.js" }, /controller.*\/sw\.js/i],
    ["wrong document path", { documentUrl: "https://spoonjoy.app/login" }, /document navigation.*\/auth\/apple/i],
    ["wrong provider", { providerUrl: "https://example.com/auth/authorize" }, /provider host/i],
    ["wrong provider path", { providerUrl: successfulAppleObservation.providerUrl.replace("/auth/authorize", "/unexpected") }, /provider path/i],
    ["wrong client", { providerUrl: successfulAppleObservation.providerUrl.replace("app.spoonjoy.client", "wrong-client") }, /client ID/i],
    ["wrong callback", { providerUrl: successfulAppleObservation.providerUrl.replace("method%3DloginWithApple", "method%3Dwrong") }, /redirect URI/i],
    ["wrong response mode", { providerUrl: successfulAppleObservation.providerUrl.replace("form_post", "query") }, /response mode/i],
    ["redirectTo lost", { documentUrl: "https://spoonjoy.app/auth/apple" }, /redirectTo/i],
    ["marker missing", { publicSignInMarkerPresent: false }, /public sign-in marker/i],
    ["error sentinel present", { publicErrorSentinelPresent: true }, /public error sentinel/i],
    ["scoped CSP failure", { cspViolations: [{ effectiveDirective: "form-action", documentUrl: "https://spoonjoy.app/login?private=yes", blockedUrl: "https://appleid.apple.com/private", phase: "provider-click" }] }, /CSP violation/i],
  ])("rejects the OAuth canary when %s", async (_label, override, expected) => {
    await expect(runOAuthNavigationCanary({
      ...appleCanary,
      observe: async () => ({ ...successfulAppleObservation, ...override }),
    })).rejects.toThrow(expected as RegExp);
  });

  it("captures the current red baseline through the injected observer", async () => {
    await expect(runOAuthNavigationCanary({
      ...appleCanary,
      observe: async () => ({
        ...successfulAppleObservation,
        documentUrl: "https://spoonjoy.app/login",
        providerUrl: "https://spoonjoy.app/login",
        publicSignInMarkerPresent: false,
        cspViolations: [{
          effectiveDirective: "form-action",
          documentUrl: "https://spoonjoy.app/login",
          blockedUrl: "https://spoonjoy.app/auth/apple",
          phase: "provider-click",
        }],
      }),
    })).rejects.toThrow();
  });

  it("recognizes React Router action responses at canonical and data URLs", () => {
    const input = {
      baseUrl: "https://spoonjoy.app",
      routePath: "/signup",
      requestMethod: "POST",
    };

    expect(isRouteActionResponse({ ...input, responseUrl: "https://spoonjoy.app/signup" })).toBe(true);
    expect(isRouteActionResponse({ ...input, responseUrl: "https://spoonjoy.app/signup.data?_routes=routes/signup" })).toBe(true);
    expect(isRouteActionResponse({ ...input, responseUrl: "https://spoonjoy.app/signup", requestMethod: "GET" })).toBe(false);
    expect(isRouteActionResponse({ ...input, responseUrl: "https://spoonjoy.app/login.data" })).toBe(false);
    expect(isRouteActionResponse({ ...input, responseUrl: "https://example.com/signup.data" })).toBe(false);
    expect(isRouteActionResponse({ ...input, responseUrl: "not a url" })).toBe(false);
  });

  it("isolates the D1 token from Chromium and the Workers token from D1 commands", () => {
    const env = {
      PATH: "/test/bin",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      CLOUDFLARE_API_TOKEN: "legacy-token",
      CLOUDFLARE_D1_API_TOKEN: "d1-token",
      CLOUDFLARE_WORKERS_API_TOKEN: "workers-token",
      CF_API_KEY: "api-key",
      CF_API_TOKEN: "cf-token",
      CLOUDFLARE_EMAIL: "ari@example.test",
      SAFE_VALUE: "visible",
    };

    expect(buildD1CommandEnvironment(env)).toEqual({
      PATH: "/test/bin",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      CLOUDFLARE_API_TOKEN: "d1-token",
      SAFE_VALUE: "visible",
    });
    expect(buildBrowserEnvironment(env)).toEqual({
      PATH: "/test/bin",
      SAFE_VALUE: "visible",
    });
    expect(buildD1CommandEnvironment({ PATH: "/test/bin", CLOUDFLARE_API_TOKEN: "legacy-token" })).toEqual({
      PATH: "/test/bin",
      CLOUDFLARE_API_TOKEN: "legacy-token",
    });
    expect(buildD1CommandEnvironment({ PATH: "/test/bin" })).toEqual({ PATH: "/test/bin" });
  });

  it("detects local D1 targets from localhost base URLs", () => {
    expect(usesLocalD1("http://localhost:5173")).toBe(true);
    expect(usesLocalD1("http://127.0.0.1:5173")).toBe(true);
    expect(usesLocalD1("https://spoonjoy-v2-qa.mendelow-studio.workers.dev")).toBe(false);
  });

  it("builds local cleanup args for local smoke targets", () => {
    const args = buildCleanupD1Args("codex-smoke-local@example.com", { targetEnv: "local" });

    expect(args).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--local",
      "--command",
      `DELETE FROM "User" WHERE email = 'codex-smoke-local@example.com';`,
    ]);
  });

  it("builds QA cleanup args with --env qa", () => {
    const args = buildCleanupD1Args("codex-smoke-qa@example.com", { targetEnv: "qa" });

    expect(args).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy-qa-2",
      "--remote",
      "--command",
      `DELETE FROM "User" WHERE email = 'codex-smoke-qa@example.com';`,
    ]);
  });

  it("builds explicit production cleanup args by database name", () => {
    expect(buildCleanupD1Args("codex-smoke-prod@example.com", { targetEnv: "production" })).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy",
      "--remote",
      "--command",
      `DELETE FROM "User" WHERE email = 'codex-smoke-prod@example.com';`,
    ]);
  });

  it("builds QA user-count verification args with --env qa", () => {
    expect(buildUserCountD1Args("codex-smoke-qa@example.com", { targetEnv: "qa" })).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy-qa-2",
      "--remote",
      "--command",
      `SELECT COUNT(*) AS count FROM "User" WHERE email = 'codex-smoke-qa@example.com';`,
    ]);
  });

  it("builds generic D1 command args for the target environment", () => {
    expect(buildD1CommandArgs("SELECT 1;", { targetEnv: "production" })).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy",
      "--remote",
      "--command",
      "SELECT 1;",
    ]);
  });

  it("writes a smoke run's account straight to D1, and only a disposable one", () => {
    const account = { email: "codex-smoke-1@example.com", username: "codex_smoke_1", password: "a password for smoke" };
    const args = buildDisposableUserInsertD1Args(account, { targetEnv: "production" });
    const values = /VALUES \('([^']+)', '([^']+)', '([^']+)', '([^']+)', '([^']+)', /.exec(args.at(-1) ?? "");

    expect(args.slice(0, -1)).toEqual(["exec", "wrangler", "d1", "execute", "spoonjoy", "--remote", "--command"]);
    expect(values?.slice(2, 4)).toEqual([account.email, account.username]);
    expect(bcrypt.compareSync(account.password, values?.[4] ?? "")).toBe(true);
    expect(values?.[4].startsWith(values[5])).toBe(true);
    expect(() => buildDisposableUserInsertD1Args({ ...account, email: "ari@example.com" }, { targetEnv: "production" })).toThrow(/codex-/);
  });

  it("builds MCP canary D1 lookup, legacy insert, resource query, and cleanup args", () => {
    expect(buildMcpCanaryUserLookupD1Args("canary.o'hara@example.com", { targetEnv: "production" })).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy",
      "--remote",
      "--command",
      `SELECT id FROM "User" WHERE email = 'canary.o''hara@example.com' LIMIT 1;`,
    ]);

    expect(buildMcpCanaryLegacyRefreshInsertD1Args({
      id: "mcp_canary_1",
      tokenHash: "abc123",
      userId: "user_1",
      clientId: "client_1",
      scope: "kitchen:read kitchen:write",
      connectionKey: "connection_1",
    }, { targetEnv: "qa" })).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "spoonjoy-qa-2",
      "--remote",
      "--command",
      [
        `INSERT INTO "OAuthRefreshToken" (id, tokenHash, userId, clientId, scope, resource, connectionKey, revokedAt, createdAt)`,
        `VALUES ('mcp_canary_1', 'abc123', 'user_1', 'client_1', 'kitchen:read kitchen:write', NULL, 'connection_1', NULL, CURRENT_TIMESTAMP);`,
      ].join(" "),
    ]);

    expect(buildMcpCanaryConnectionResourceD1Args({
      userId: "user_1",
      clientId: "client_1",
      connectionKey: "connection_1",
    }, { targetEnv: "production" }).at(-1)).toBe([
      `SELECT resource FROM "OAuthRefreshToken"`,
      `WHERE userId = 'user_1' AND clientId = 'client_1' AND connectionKey = 'connection_1' AND revokedAt IS NULL`,
      `ORDER BY createdAt DESC LIMIT 1;`,
    ].join(" "));

    expect(buildMcpCanaryCleanupD1Args({
      email: "canary@example.com",
      clientId: "client_1",
      connectionKey: "connection_1",
    }, { targetEnv: "production" }).at(-1)).toBe([
      `DELETE FROM "OAuthGrant" WHERE connectionKey = 'connection_1';`,
      `DELETE FROM "OAuthRefreshToken" WHERE connectionKey = 'connection_1';`,
      `DELETE FROM "OAuthClient" WHERE id = 'client_1';`,
      `DELETE FROM "User" WHERE email = 'canary@example.com';`,
    ].join(" "));

    expect(buildMcpCanaryCleanupD1Args({
      email: "canary@example.com",
      clientId: null,
      connectionKey: "connection_1",
    }, { targetEnv: "production" }).at(-1)).toBe([
      `DELETE FROM "OAuthGrant" WHERE connectionKey = 'connection_1';`,
      `DELETE FROM "OAuthRefreshToken" WHERE connectionKey = 'connection_1';`,
      `DELETE FROM "User" WHERE email = 'canary@example.com';`,
    ].join(" "));
  });

  it("only runs the production Apple OAuth guard for production smoke", () => {
    expect(shouldRunAppleOAuthCheck("production")).toBe(true);
    expect(shouldRunAppleOAuthCheck("qa")).toBe(false);
    expect(shouldRunAppleOAuthCheck("local")).toBe(false);
  });

  it("requires explicit target env for remote smoke URLs", () => {
    expect(() =>
      parseSmokeArgs(["--base-url", "https://spoonjoy-v2-qa.mendelow-studio.workers.dev"]),
    ).toThrow(/--target-env/);
  });

  it("uses process argv defaults when no args are provided", () => {
    const originalArgv = process.argv;
    const originalBaseUrl = process.env.SPOONJOY_SMOKE_BASE_URL;
    try {
      process.argv = ["node", "scripts/smoke-live.mjs"];
      delete process.env.SPOONJOY_SMOKE_BASE_URL;
      expect(() => parseSmokeArgs()).toThrow(/--target-env/);
    } finally {
      process.argv = originalArgv;
      if (originalBaseUrl === undefined) {
        delete process.env.SPOONJOY_SMOKE_BASE_URL;
      } else {
        process.env.SPOONJOY_SMOKE_BASE_URL = originalBaseUrl;
      }
    }
  });

  it("allows local smoke URLs to infer local target env", () => {
    expect(parseSmokeArgs(["--base-url", "http://localhost:5173"])).toMatchObject({
      baseUrl: "http://localhost:5173",
      targetEnv: "local",
      shouldCleanup: true,
    });
  });

  it("parses explicit QA smoke args", () => {
    expect(
      parseSmokeArgs([
        "--target-env",
        "qa",
        "--base-url",
        "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
        "--out",
        "qa-live-smoke-artifacts",
        "--keep-smoke-data",
      ]),
    ).toMatchObject({
      targetEnv: "qa",
      baseUrl: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
      outDir: "qa-live-smoke-artifacts",
      shouldCleanup: false,
    });
  });

  it("parses MCP canary args with live-smoke target safeguards", () => {
    expect(parseMcpCanaryArgs([
      "--target-env",
      "production",
      "--base-url",
      "https://spoonjoy.app",
      "--out",
      "mcp-oauth-canary-artifacts",
      "--keep-smoke-data",
      "--skip-legacy-db-probe",
      "--worker-version-id",
      CANDIDATE_VERSION,
    ])).toMatchObject({
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
      outDir: "mcp-oauth-canary-artifacts",
      shouldCleanup: false,
      includeLegacyDbProbe: false,
      workerVersionId: CANDIDATE_VERSION,
    });
    expect(parseMcpCanaryArgs(["--base-url", "http://localhost:5173"])).toMatchObject({
      targetEnv: "local",
      includeLegacyDbProbe: true,
      workerVersionId: null,
    });
  });

  it("normalizes valid Worker version UUIDs and rejects ambiguous or malformed values", () => {
    expect(parseMcpCanaryArgs([
      "--base-url",
      "http://localhost:5173",
      "--worker-version-id",
      CANDIDATE_VERSION.toUpperCase(),
    ])).toMatchObject({ workerVersionId: CANDIDATE_VERSION });

    for (const argv of [
      ["--base-url", "http://localhost:5173", "--worker-version-id"],
      ["--base-url", "http://localhost:5173", "--worker-version-id", "not-a-uuid"],
      ["--base-url", "http://localhost:5173", "--worker-version-id", "22222222222242228222222222222222"],
      ["--base-url", "http://localhost:5173", "--worker-version-id", "22222222-2222-0222-8222-222222222222"],
      ["--base-url", "http://localhost:5173", "--worker-version-id", "22222222-2222-4222-7222-222222222222"],
      [
        "--base-url",
        "http://localhost:5173",
        "--worker-version-id",
        CANDIDATE_VERSION,
        "--worker-version-id",
        "33333333-3333-4333-8333-333333333333",
      ],
    ]) {
      expect(() => parseMcpCanaryArgs(argv)).toThrow(/--worker-version-id.*valid UUID/i);
    }
  });

  it("builds an exact Cloudflare structured Worker-version override header", () => {
    expect(buildWorkerVersionOverrideHeaders(null)).toEqual({});
    expect(buildWorkerVersionOverrideHeaders(CANDIDATE_VERSION)).toEqual({
      "Cloudflare-Workers-Version-Overrides": `spoonjoy-v2="${CANDIDATE_VERSION}"`,
    });
    expect(() => buildWorkerVersionOverrideHeaders("not-a-uuid")).toThrow(/valid UUID/i);
  });

  it("requires every labeled Spoonjoy response to prove the exact candidate Worker version", () => {
    expect(() => assertWorkerVersionResponse({}, null)).not.toThrow();
    expect(() => assertWorkerVersionResponse(
      { "x-spoonjoy-worker-version": CANDIDATE_VERSION },
      CANDIDATE_VERSION,
    )).not.toThrow();
    expect(() => assertWorkerVersionResponse(
      { "X-Spoonjoy-Worker-Version": CANDIDATE_VERSION },
      CANDIDATE_VERSION,
    )).not.toThrow();
    expect(() => assertWorkerVersionResponse(
      new Headers({ "X-Spoonjoy-Worker-Version": CANDIDATE_VERSION }),
      CANDIDATE_VERSION,
    )).not.toThrow();
    expect(() => assertWorkerVersionResponse({}, CANDIDATE_VERSION)).toThrow(/missing.*candidate Worker/i);
    expect(() => assertWorkerVersionResponse(
      { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      CANDIDATE_VERSION,
      "OAuth token exchange",
    )).toThrow(/OAuth token exchange.*expected.*22222222.*received.*33333333/i);
    expect(() => assertWorkerVersionResponse(
      { "x-spoonjoy-worker-version": CANDIDATE_VERSION.toUpperCase() },
      CANDIDATE_VERSION,
    )).not.toThrow();
    expect(() => assertWorkerVersionResponse(null, CANDIDATE_VERSION)).toThrow(/missing/i);
  });

  it("adds the override only to same-origin requests and strips it everywhere else", () => {
    const existingHeaders = {
      Authorization: "Bearer token",
      "cloudflare-workers-version-overrides": "stale-worker=\"stale-version\"",
      Accept: "application/json",
    };

    expect(buildWorkerVersionRequestHeaders({
      baseUrl: "https://spoonjoy.app",
      requestUrl: "https://spoonjoy.app/oauth/token?flow=refresh",
      headers: existingHeaders,
      workerVersionId: CANDIDATE_VERSION,
    })).toEqual({
      Authorization: "Bearer token",
      Accept: "application/json",
      "Cloudflare-Workers-Version-Overrides": `spoonjoy-v2="${CANDIDATE_VERSION}"`,
    });

    for (const requestUrl of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://assets.spoonjoy.app/image.jpg",
      "http://spoonjoy.app/oauth/token",
      "https://spoonjoy.app:444/oauth/token",
      "not a URL",
    ]) {
      expect(buildWorkerVersionRequestHeaders({
        baseUrl: "https://spoonjoy.app",
        requestUrl,
        headers: existingHeaders,
        workerVersionId: CANDIDATE_VERSION,
      })).toEqual({
        Authorization: "Bearer token",
        Accept: "application/json",
      });
    }

    expect(buildWorkerVersionRequestHeaders({
      baseUrl: "https://spoonjoy.app",
      requestUrl: "https://spoonjoy.app/signup",
      headers: new Headers({ "X-Test": "yes" }),
      workerVersionId: null,
    })).toEqual({ "X-Test": "yes" });
    expect(() => buildWorkerVersionRequestHeaders({
      baseUrl: "https://spoonjoy.app",
      requestUrl: "https://spoonjoy.app/signup",
      workerVersionId: "not-a-uuid",
    })).toThrow(/valid UUID/i);
  });

  it("routes every Chromium request through redirect-safe Worker-version interception", async () => {
    let requestPaused: ((event: any) => Promise<void>) | undefined;
    const session = {
      send: vi.fn(async () => undefined),
      on: vi.fn((event: string, handler: (input: any) => Promise<void>) => {
        expect(event).toBe("Fetch.requestPaused");
        requestPaused = handler;
      }),
    };
    const page = {
      context: () => ({ newCDPSession: vi.fn(async () => session) }),
    };
    const interceptRequest = vi.fn(async (request: { url: string }) => (
      request.url.startsWith("https://claude.ai/api/mcp/auth_callback")
        ? {
            status: 200,
            headers: { "Content-Type": "text/plain" },
            body: "intercepted",
          }
        : null
    ));

    const routing = await installWorkerVersionBrowserRouting(page, {
      baseUrl: "https://spoonjoy.app",
      workerVersionId: CANDIDATE_VERSION,
      interceptRequest,
    });

    expect(session.send).toHaveBeenNthCalledWith(1, "Fetch.enable", {
      patterns: [{ requestStage: "Request", urlPattern: "*" }],
    });
    await requestPaused?.({
      requestId: "same-origin-hop",
      request: {
        url: "https://spoonjoy.app/oauth/authorize",
        method: "POST",
        headers: {
          Accept: "text/html",
          "cloudflare-workers-version-overrides": `spoonjoy-v2="${CANDIDATE_VERSION}"`,
        },
      },
    });
    expect(session.send).toHaveBeenNthCalledWith(2, "Fetch.continueRequest", {
      requestId: "same-origin-hop",
      headers: [
        { name: "Accept", value: "text/html" },
        {
          name: "Cloudflare-Workers-Version-Overrides",
          value: `spoonjoy-v2="${CANDIDATE_VERSION}"`,
        },
      ],
    });

    await requestPaused?.({
      requestId: "external-hop",
      request: {
        url: "https://claude.ai/api/mcp/auth_callback?code=secret&state=opaque",
        method: "GET",
        headers: {
          Accept: "text/html",
          "Cloudflare-Workers-Version-Overrides": `spoonjoy-v2="${CANDIDATE_VERSION}"`,
        },
      },
    });
    expect(session.send).toHaveBeenNthCalledWith(3, "Fetch.fulfillRequest", {
      requestId: "external-hop",
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "text/plain" }],
      body: Buffer.from("intercepted").toString("base64"),
    });
    expect(interceptRequest).toHaveBeenCalledTimes(2);
    expect(() => routing.assertHealthy()).not.toThrow();
  });

  it("fails closed and reports Chromium interception errors", async () => {
    let requestPaused: ((event: any) => Promise<void>) | undefined;
    const session = {
      send: vi.fn(async (method: string) => {
        if (method === "Fetch.failRequest") throw new Error("page already closed");
      }),
      on: vi.fn((_event: string, handler: (input: any) => Promise<void>) => {
        requestPaused = handler;
      }),
    };
    const page = { context: () => ({ newCDPSession: vi.fn(async () => session) }) };
    const routing = await installWorkerVersionBrowserRouting(page, {
      baseUrl: "https://spoonjoy.app",
      workerVersionId: null,
      interceptRequest: async () => {
        throw new Error("interceptor exploded");
      },
    });

    await requestPaused?.({
      requestId: "failed-hop",
      request: { url: "https://spoonjoy.app/signup", method: "GET", headers: {} },
    });

    expect(session.send).toHaveBeenLastCalledWith("Fetch.failRequest", {
      requestId: "failed-hop",
      errorReason: "Aborted",
    });
    expect(() => routing.assertHealthy()).toThrow(/Chromium request interception failed.*interceptor exploded/i);
  });

  it("waits through Cloudflare override propagation before declaring the candidate ready", async () => {
    const responses = [
      {},
      { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      { "x-spoonjoy-worker-version": CANDIDATE_VERSION },
    ];
    let now = 1_000;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });
    const probe = vi.fn(async () => responses.shift() ?? {});

    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe,
      timeoutMs: 2_000,
      intervalMs: 250,
      now: () => now,
      sleep,
    })).resolves.toEqual({
      attempts: 3,
      elapsedMs: 500,
      workerVersionId: CANDIDATE_VERSION,
    });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 250);
    expect(sleep).toHaveBeenNthCalledWith(2, 250);
  });

  it("uses the bounded real timer when no sleep dependency is supplied", async () => {
    let attempts = 0;
    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe: async () => {
        attempts += 1;
        return attempts === 1 ? {} : { "x-spoonjoy-worker-version": CANDIDATE_VERSION };
      },
      timeoutMs: 100,
      intervalMs: 1,
    })).resolves.toMatchObject({ attempts: 2, workerVersionId: CANDIDATE_VERSION });
  });

  it("bounds Worker override readiness and reports the last observed version", async () => {
    let now = 5_000;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });

    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe: async () => ({
        "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333",
      }),
      timeoutMs: 600,
      intervalMs: 250,
      now: () => now,
      sleep,
    })).rejects.toThrow(/not ready after 3 attempts and 600ms.*33333333/i);
    expect(sleep.mock.calls).toEqual([[250], [250], [100]]);

    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe: async () => ({}),
      timeoutMs: 1,
      intervalMs: 1,
      now: (() => {
        let current = 0;
        return () => current++;
      })(),
      sleep: async () => undefined,
    })).rejects.toThrow(/last observed version: missing/i);
  });

  it("allows a full minute for default Worker override propagation", async () => {
    let now = 0;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });

    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe: async () => ({}),
      now: () => now,
      sleep,
    })).rejects.toThrow(/not ready after 120 attempts and 60000ms/i);
    expect(sleep).toHaveBeenCalledTimes(120);
  });

  it("proves readiness on the browser path and caps navigation at the remaining budget", async () => {
    let now = 1_000;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });
    const navigate = vi.fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("browser connection reset"))
      .mockResolvedValueOnce({ status: 503, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } })
      .mockResolvedValueOnce({ status: 200, headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" } })
      .mockResolvedValueOnce({ status: 200, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } });

    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      navigate,
      timeoutMs: 2_000,
      intervalMs: 250,
      now: () => now,
      sleep,
    })).resolves.toEqual({ attempts: 5, elapsedMs: 1_000, workerVersionId: CANDIDATE_VERSION });
    expect(navigate.mock.calls.map(([input]) => input.timeoutMs)).toEqual([2_000, 1_750, 1_500, 1_250, 1_000]);

    const boundedNavigate = vi.fn(async ({ timeoutMs }: { timeoutMs: number }) => {
      now += timeoutMs;
      throw new Error("navigation timed out");
    });
    now = 0;
    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      navigate: boundedNavigate,
      timeoutMs: 1_000,
      intervalMs: 250,
      now: () => now,
      sleep,
    })).rejects.toThrow(/not ready after 1 attempt and 1000ms/i);
    expect(boundedNavigate).toHaveBeenCalledWith({ attempt: 1, timeoutMs: 1_000 });

    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: null,
      navigate: undefined,
    })).resolves.toEqual({ attempts: 0, elapsedMs: 0, workerVersionId: null });
    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      navigate: undefined,
    })).rejects.toThrow(/navigate function/i);
  });

  it("rejects candidate browser responses at or after the readiness deadline", async () => {
    let now = 0;
    const lateCandidate = vi.fn(async ({ timeoutMs }: { timeoutMs: number }) => {
      now += timeoutMs + 1;
      return { status: 200, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } };
    });

    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      navigate: lateCandidate,
      timeoutMs: 1_000,
      intervalMs: 1_000,
      now: () => now,
      sleep: async (delayMs) => {
        now += delayMs;
      },
    })).rejects.toThrow(/not ready after 1 attempt and 1001ms/i);
    expect(lateCandidate).toHaveBeenCalledOnce();

    now = 0;
    const deadlineCandidate = vi.fn()
      .mockResolvedValueOnce({
        status: 200,
        headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      })
      .mockResolvedValueOnce({ status: 200, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } });
    await expect(waitForBrowserWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      navigate: deadlineCandidate,
      timeoutMs: 1_000,
      intervalMs: 1_000,
      now: () => now,
      sleep: async (delayMs) => {
        now += delayMs;
      },
    })).rejects.toThrow(/not ready after 1 attempt and 1000ms/i);
    expect(deadlineCandidate).toHaveBeenCalledOnce();
  });

  it("requires stable candidate readiness across navigation, API, and browser mutation channels", async () => {
    let now = 1_000;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });
    const candidate = { status: 200, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } };
    const browserProbe = vi.fn()
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce({ status: 503, headers: candidate.headers })
      .mockRejectedValueOnce(new Error("browser connection reset"))
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce(candidate);
    const apiProbe = vi.fn()
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce({
        status: 200,
        headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      })
      .mockResolvedValue(candidate);
    const mutationProbe = vi.fn()
      .mockResolvedValueOnce({
        status: 405,
        headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      })
      .mockResolvedValue(candidate);

    await expect(waitForWorkerChannelsReady({
      workerVersionId: CANDIDATE_VERSION,
      probes: [browserProbe, apiProbe, mutationProbe],
      timeoutMs: 2_000,
      intervalMs: 250,
      stableForMs: 250,
      now: () => now,
      sleep,
    })).resolves.toEqual({ attempts: 6, elapsedMs: 1_250, workerVersionId: CANDIDATE_VERSION });
    expect(browserProbe).toHaveBeenCalledTimes(6);
    expect(apiProbe).toHaveBeenCalledTimes(6);
    expect(mutationProbe).toHaveBeenCalledTimes(6);
    expect(browserProbe.mock.calls.map(([input]) => input.timeoutMs)).toEqual([2_000, 1_750, 1_500, 1_250, 1_000, 750]);
    expect(apiProbe.mock.calls.map(([input]) => input.timeoutMs)).toEqual([2_000, 1_750, 1_500, 1_250, 1_000, 750]);
    expect(mutationProbe.mock.calls.map(([input]) => input.timeoutMs)).toEqual([2_000, 1_750, 1_500, 1_250, 1_000, 750]);

    await expect(waitForWorkerChannelsReady({
      workerVersionId: null,
      probes: undefined,
    })).resolves.toEqual({ attempts: 0, elapsedMs: 0, workerVersionId: null });
    for (const probes of [undefined, [], [browserProbe], [browserProbe, undefined]]) {
      await expect(waitForWorkerChannelsReady({
        workerVersionId: CANDIDATE_VERSION,
        probes,
      })).rejects.toThrow(/at least two channel probe functions/i);
    }
  });

  it("proves the candidate only after every channel has agreed for the whole stable window", async () => {
    let now = 0;
    const sleep = vi.fn(async (delayMs: number) => {
      now += delayMs;
    });
    const candidate = { status: 200, headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION } };
    const previous = { status: 200, headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" } };
    // Ready at once on both channels, then the previous version answers once at 3 s: the window restarts.
    const apiProbe = vi.fn(async () => (now === 3_000 ? previous : candidate));
    const browserProbe = vi.fn(async () => candidate);

    await expect(waitForWorkerChannelsReady({
      workerVersionId: CANDIDATE_VERSION,
      probes: [browserProbe, apiProbe],
      intervalMs: 1_000,
      now: () => now,
      sleep,
    })).resolves.toEqual({ attempts: 20, elapsedMs: 19_000, workerVersionId: CANDIDATE_VERSION });

    // Two good cycles a second apart are no longer enough by default.
    now = 0;
    await expect(waitForWorkerChannelsReady({
      workerVersionId: CANDIDATE_VERSION,
      probes: [browserProbe, browserProbe],
      timeoutMs: 10_000,
      intervalMs: 1_000,
      now: () => now,
      sleep,
    })).rejects.toThrow(/not ready after/i);

    for (const stableForMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(waitForWorkerChannelsReady({
        workerVersionId: CANDIDATE_VERSION,
        probes: [browserProbe, apiProbe],
        stableForMs,
      })).rejects.toThrow(/stable window must be a non-negative finite number/i);
    }
  });

  it("enforces the readiness deadline around probes that never settle", async () => {
    let now = 0;
    let deadlineAdvanced = false;
    const setTimer = vi.fn((callback: () => void, delayMs: number) => {
      if (!deadlineAdvanced) {
        now += delayMs;
        deadlineAdvanced = true;
      }
      callback();
      return 17;
    });
    const clearTimer = vi.fn();
    const neverSettles = vi.fn(() => new Promise(() => undefined));
    const candidate = vi.fn(async () => ({
      status: 200,
      headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION },
    }));

    await expect(waitForWorkerChannelsReady({
      workerVersionId: CANDIDATE_VERSION,
      probes: [neverSettles, candidate],
      timeoutMs: 1_000,
      intervalMs: 100,
      now: () => now,
      sleep: async () => undefined,
      setTimer,
      clearTimer,
    })).rejects.toThrow(/not ready after 1 attempt and 1000ms/i);
    expect(setTimer).toHaveBeenCalledTimes(2);
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 1_000);
    expect(clearTimer.mock.calls).toEqual([[17], [17]]);
  });

  it("skips readiness without a candidate and rejects invalid polling configuration", async () => {
    const probe = vi.fn(async () => ({}));
    await expect(waitForWorkerVersionReady({
      workerVersionId: null,
      probe,
    })).resolves.toEqual({
      attempts: 0,
      elapsedMs: 0,
      workerVersionId: null,
    });
    expect(probe).not.toHaveBeenCalled();

    for (const input of [
      { probe: null, timeoutMs: 1, intervalMs: 1 },
      { probe, timeoutMs: 0, intervalMs: 1 },
      { probe, timeoutMs: 1, intervalMs: 0 },
      { probe, timeoutMs: Number.POSITIVE_INFINITY, intervalMs: 1 },
    ]) {
      await expect(waitForWorkerVersionReady({
        workerVersionId: CANDIDATE_VERSION,
        ...input,
      })).rejects.toThrow(/readiness/i);
    }

    const failure = new Error("probe failed");
    await expect(waitForWorkerVersionReady({
      workerVersionId: CANDIDATE_VERSION,
      probe: async () => {
        throw failure;
      },
    })).rejects.toBe(failure);
  });

  it("tracks every same-origin browser response between flow checkpoints", () => {
    const tracker = createWorkerVersionResponseTracker({
      baseUrl: "https://spoonjoy.app",
      workerVersionId: CANDIDATE_VERSION,
    });
    const signupCheckpoint = tracker.checkpoint();

    expect(tracker.record({
      url: "https://claude.ai/api/mcp/auth_callback",
      headers: {},
      label: "Claude callback",
    })).toBe(false);
    expect(tracker.record({
      url: "https://spoonjoy.app/signup",
      headers: { "x-spoonjoy-worker-version": CANDIDATE_VERSION },
      label: "GET /signup",
    })).toBe(true);
    expect(() => tracker.assertSince(signupCheckpoint, "signup page")).not.toThrow();

    const submitCheckpoint = tracker.checkpoint();
    tracker.record({
      url: "https://spoonjoy.app/signup",
      headers: {},
      label: "POST /signup",
    });
    tracker.record({
      url: "https://spoonjoy.app/my-recipes",
      headers: { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" },
      label: "GET /my-recipes",
    });
    expect(() => tracker.assertSince(submitCheckpoint, "signup submission")).toThrow(
      /signup submission.*POST \/signup.*missing.*GET \/my-recipes.*expected/i,
    );
    expect(() => tracker.assertAll("browser flow")).toThrow(/browser flow.*POST \/signup/i);
  });

  it("ignores built and public/ files and Cloudflare's own /cdn-cgi/ answers, and nothing named like them", () => {
    const tracker = createWorkerVersionResponseTracker({
      baseUrl: "https://spoonjoy.app",
      workerVersionId: CANDIDATE_VERSION,
    });
    for (const path of ["/assets/entry.client-example.js", "/images/chef-rj.png", "/icons/sj-192.png", "/manifest.webmanifest", "/sw.js", "/cdn-cgi/rum"]) {
      expect(tracker.record({ url: `https://spoonjoy.app${path}`, headers: {}, label: `GET ${path}` })).toBe(false);
    }
    expect(() => tracker.assertAll("assets-only phase")).toThrow(/observed no Spoonjoy responses/i);
    for (const [path, headers] of [
      ["/images/not-shipped.png", {}],
      ["/cdn-cgi-notes", {}],
      ["/recipes/cdn-cgi/rum", { "x-spoonjoy-worker-version": "33333333-3333-4333-8333-333333333333" }],
    ] as const) {
      const checkpoint = tracker.checkpoint();
      expect(tracker.record({ url: `https://spoonjoy.app${path}`, headers, label: `POST ${path}` })).toBe(true);
      expect(() => tracker.assertSince(checkpoint, "browser flow")).toThrow(`POST ${path}`);
    }
  });

  it("lists every public file by URL path and leaves out the binding's _headers config", () => {
    const paths = publicStaticAssetPaths();
    expect(paths).toContain("/images/chef-rj.png");
    expect(paths).toContain("/.well-known/appspecific/com.chrome.devtools.json");
    expect(paths).not.toContain("/_headers");
    expect([...paths].every((path) => path.startsWith("/") && !path.includes("\\"))).toBe(true);
  });

  it("requires browser phases to observe responses and validates tracker checkpoints", () => {
    const tracker = createWorkerVersionResponseTracker({
      baseUrl: "https://spoonjoy.app",
      workerVersionId: CANDIDATE_VERSION,
    });
    expect(() => tracker.assertSince(0, "authorize page")).toThrow(/observed no Spoonjoy responses/i);
    expect(() => tracker.assertSince(-1, "invalid phase")).toThrow(/checkpoint/i);
    expect(() => tracker.assertSince(1, "future phase")).toThrow(/checkpoint/i);

    const disabled = createWorkerVersionResponseTracker({
      baseUrl: "https://spoonjoy.app",
      workerVersionId: null,
    });
    expect(disabled.record({ url: "https://spoonjoy.app/signup", headers: {} })).toBe(false);
    expect(() => disabled.assertSince(0, "local signup")).not.toThrow();
    expect(() => disabled.assertAll("local browser flow")).not.toThrow();

    const hostileHeaders = new Proxy({}, {
      ownKeys() {
        throw "header enumeration failed";
      },
    });
    tracker.record({
      url: "https://spoonjoy.app/oauth/authorize",
      headers: hostileHeaders,
      label: "hostile response",
    });
    expect(() => tracker.assertAll("defensive response handling")).toThrow(/header enumeration failed/i);
  });

  it("keeps the candidate ID while redacting the persisted MCP canary report", () => {
    const serialized = serializeSanitizedMcpCanaryReport({
      workerVersionId: CANDIDATE_VERSION,
      failure: { message: "Authorization: Bearer sj_abcdefghijklmnopqrstuvwxyz0123456789" },
    });

    expect(JSON.parse(serialized)).toEqual({
      workerVersionId: CANDIDATE_VERSION,
      failure: { message: "Authorization: Bearer [REDACTED]" },
    });
    expect(serialized).not.toContain("sj_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("wires pre-mutation readiness, exhaustive response proof, scoped overrides, and sanitized reporting into the live canary", () => {
    const source = readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8");
    const wrangler = JSON.parse(readFileSync("wrangler.json", "utf8"));

    expect(source).not.toContain("extraHTTPHeaders");
    expect(source).toContain("installWorkerVersionBrowserRouting(page, {");
    expect(source).toContain("installWorkerVersionBrowserRouting(mutationPage, {");
    expect(source).not.toContain('context.route("**/*"');
    expect(source).not.toContain('page.context().route("**/api/mcp/auth_callback**"');
    expect(source).toContain('context.on("response"');
    expect(source).toContain("createWorkerVersionResponseTracker({");
    expect(source).toContain("return requestFromCandidateWorker({");
    expect(source).toContain('const REPEATABLE_MCP_METHODS = new Set(["initialize", "tools/list", "server/discover"]);');
    expect(source).toContain('repeatable: method === "get" || REPEATABLE_MCP_METHODS.has(options.data?.method)');
    expect(source).toContain("\n    otherVersionAnswers,\n");
    expect(source).toContain("return waitForWorkerChannelsReady({");
    const readinessSource = source.match(/async function waitForCandidateWorker\([\s\S]*?\n}\n/)?.[0] ?? "";
    expect(readinessSource).toContain("page.goto(url");
    expect(readinessSource).toContain("request.get(url");
    expect(readinessSource).toContain("mutationPage.goto(mutationUrl");
    expect(readinessSource).toContain("mutationPage.waitForResponse(");
    expect(readinessSource).toContain("isRouteActionResponse({");
    expect(readinessSource).toContain("routePath: mutationPath");
    expect(readinessSource).toContain('getByRole("button", { name: "Probe Worker mutation channel" }).click');
    expect(readinessSource).not.toContain("mutationPage.evaluate(");
    expect(readinessSource).toContain('const mutationPath = "/.well-known/spoonjoy-release-readiness"');
    expect(readinessSource).toContain("timeout: timeoutMs");
    expect(source).toContain("waitForCandidateWorker(page, mutationPage, page.request, { baseUrl, workerVersionId })");
    expect(source).toContain('assert.equal(body.application_type, "web")');
    expect(source).toContain('assert.equal(callback.searchParams.get("iss"), new URL(baseUrl).origin)');
    expect(source.indexOf('check("candidate Worker override readiness"')).toBeLessThan(
      source.indexOf('check("signup disposable user"'),
    );
    expect(source.indexOf('check("candidate Worker override readiness"')).toBeLessThan(
      source.indexOf('context.on("response"'),
    );
    expect(source).toContain("responseTracker.assertAll(\"complete browser flow\")");
    expect(source).toContain("maxRedirects: 0");
    expect(source).toContain('serviceWorkers: "block"');
    expect(source).toContain("env: buildBrowserEnvironment(process.env)");
    expect(source).toContain("env: buildD1CommandEnvironment(process.env)");
    expect(source).toContain('new URL("/login", baseUrl).toString(), { waitUntil: "commit" }');
    expect(source).toContain('await page.goto(authorizeUrl.toString(), { waitUntil: "commit" })');
    expect(source).toContain("completeConsentSubmission({");
    const screenshotSource = source.match(/async function screenshot\([\s\S]*?\n}\n/)?.[0] ?? "";
    expect(screenshotSource).not.toContain("waitForLoadState");
    expect(source.indexOf('check("candidate Worker override readiness"')).toBeLessThan(
      source.indexOf("canaryMutationStarted = true"),
    );
    for (const functionName of [
      "readProtectedResource",
      "registerClaudeClient",
      "exchangeCodeForTokens",
      "refreshTokens",
      "expectRefreshReplayRejected",
      "mcpRpc",
    ]) {
      const functionSource = source.match(
        new RegExp(`async function ${functionName}\\([\\s\\S]*?\\n}\\n`),
      )?.[0] ?? "";
      expect(functionSource, `${functionName} must use the verified request wrapper`).toContain("spoonjoyRequest(request");
    }
    const mcpRpcSource = source.match(/async function mcpRpc\([\s\S]*?\n}\n/)?.[0] ?? "";
    expect(mcpRpcSource).toContain('Accept: "application/json, text/event-stream"');
    expect(mcpRpcSource).toContain('"MCP-Protocol-Version": MCP_MODERN_PROTOCOL_VERSION');
    expect(mcpRpcSource).toContain('"Mcp-Method": method');
    expect(mcpRpcSource).toContain('"Mcp-Name": params.name');
    expect(mcpRpcSource).toContain(
      '"io.modelcontextprotocol/protocolVersion": MCP_MODERN_PROTOCOL_VERSION',
    );
    expect(mcpRpcSource).toContain('"io.modelcontextprotocol/clientInfo": MCP_CANARY_CLIENT_INFO');
    expect(mcpRpcSource).toContain('"io.modelcontextprotocol/clientCapabilities": {}');
    const expectMcpReadySource = source.match(
      /async function expectMcpReady\([\s\S]*?\n}\n/,
    )?.[0] ?? "";
    expect(expectMcpReadySource).toContain('method: "server/discover"');
    expect(expectMcpReadySource).toContain('method: "tools/list"');
    expect(expectMcpReadySource).toContain('method: "tools/call"');
    expect(expectMcpReadySource).toContain('name: "get_shopping_list"');
    expect(expectMcpReadySource.match(/modern: true/g)).toHaveLength(3);
    expect(expectMcpReadySource).toContain('resultType, "complete"');
    expect(expectMcpReadySource).toContain('cacheScope, "public"');
    expect(expectMcpReadySource).toContain('cacheScope, "private"');
    expect(expectMcpReadySource).toContain('isError, false');
    expect(expectMcpReadySource).toContain('"io.modelcontextprotocol/serverInfo"');
    expect(source).toContain("workerVersionId,");
    expect(source).toContain("serializeSanitizedMcpCanaryReport(report)");
    expect(wrangler.version_metadata).toEqual({ binding: "CF_VERSION_METADATA" });
  });

  it("uses process defaults for omitted MCP canary args", () => {
    const originalArgv = process.argv;
    const originalBaseUrl = process.env.SPOONJOY_MCP_CANARY_BASE_URL;
    process.argv = [originalArgv[0] ?? "node", "smoke-mcp-oauth-live.mjs"];
    process.env.SPOONJOY_MCP_CANARY_BASE_URL = "http://localhost:5173";

    try {
      expect(parseMcpCanaryArgs()).toMatchObject({
        targetEnv: "local",
        baseUrl: "http://localhost:5173",
        outDir: "mcp-oauth-canary-artifacts",
        shouldCleanup: true,
        includeLegacyDbProbe: true,
      });
    } finally {
      process.argv = originalArgv;
      if (originalBaseUrl === undefined) {
        delete process.env.SPOONJOY_MCP_CANARY_BASE_URL;
      } else {
        process.env.SPOONJOY_MCP_CANARY_BASE_URL = originalBaseUrl;
      }
    }
  });

  it("redacts MCP canary artifacts and detects leaked OAuth secrets", () => {
    const leaked = [
      "Authorization: Bearer sj_abcdefghijklmnopqrstuvwxyz0123456789",
      "refresh=ort_abcdefghijklmnopqrstuvwxyz0123456789",
      "callback?code=oac_abcdefghijklmnopqrstuvwxyz0123456789&state=ok",
      "client_secret=something",
    ].join("\n");

    expect(redactMcpCanaryText(leaked)).toBe([
      "Authorization: Bearer [REDACTED]",
      "refresh=[REDACTED]",
      "callback?code=[REDACTED]&state=ok",
      "client_secret=[REDACTED]",
    ].join("\n"));
    expect(findMcpCanarySecretLeaks(leaked).map((leak) => leak.kind)).toEqual([
      "bearer_authorization",
      "spoonjoy_access_token",
      "oauth_refresh_token",
      "oauth_authorization_code",
      "callback_code_query",
      "client_secret",
    ]);
    expect(findMcpCanarySecretLeaks(redactMcpCanaryText(leaked))).toEqual([]);
  });

  it("renders MCP canary step summaries without secrets", () => {
    const summary = buildMcpCanaryStepSummary({
      report: {
        targetEnv: "production",
        baseUrl: "https://spoonjoy.app",
        resource: "https://spoonjoy.app/mcp",
        generatedAt: "2026-07-06T20:16:18.000Z",
        checks: [
          { name: "authorization_code token exchange", elapsedMs: 123 },
          { name: "mcp initialize and tools/list with issued access token", elapsedMs: 456 },
        ],
        cleanup: { target: "production D1", remaining: 0 },
        legacyProbe: { promotedResource: "https://spoonjoy.app/mcp" },
        failure: { message: "bad token sj_abcdefghijklmnopqrstuvwxyz0123456789" },
      },
      status: "failure",
      workflowRunUrl: "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1",
      artifactUrl: "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1/artifacts/2",
    });

    expect(summary).toContain("# MCP OAuth Canary");
    expect(summary).toContain("| authorization_code token exchange | 123 |");
    expect(summary).toContain("legacy Claude refresh promotion");
    expect(summary).toContain("[workflow run](https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1)");
    expect(summary).toContain("[REDACTED]");
    expect(summary).not.toContain("sj_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("decides MCP canary issue actions for failures and recoveries", () => {
    expect(decideMcpCanaryIssueAction({ status: "failure", openIssueNumber: null })).toEqual({ action: "create" });
    expect(decideMcpCanaryIssueAction({ status: "failure", openIssueNumber: 12 })).toEqual({ action: "comment", issueNumber: 12 });
    expect(decideMcpCanaryIssueAction({ status: "success", openIssueNumber: 12 })).toEqual({ action: "close", issueNumber: 12 });
    expect(decideMcpCanaryIssueAction({ status: "success", openIssueNumber: null })).toEqual({ action: "none" });
  });

  it("accepts recovery only from the exact versioned production canary evidence", () => {
    const sourceSha = "a".repeat(40);
    const workerVersionId = CANDIDATE_VERSION;
    const checks = [
      "candidate Worker override readiness",
      "signup disposable user",
      "protected-resource metadata",
      "dynamic client registration",
      "authorize consent UI and approve redirect",
      "authorization_code token exchange",
      "mcp initialize and tools/list with issued access token",
      "refresh rotation and replay rejection",
      "mcp initialize and tools/list with refreshed access token",
      "legacy Claude refresh token promotion",
    ].map((name) => ({ name, elapsedMs: 1 }));
    const report = {
      schemaVersion: 1,
      git: { branch: "main", commit: sourceSha },
      workerVersionId,
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
      resource: "https://spoonjoy.app/mcp",
      checks,
      cleanup: { target: "production D1", remaining: 0 },
      legacyProbe: { promotedResource: "https://spoonjoy.app/mcp" },
    };
    const expected = { sourceSha, workerVersionId };

    expect(validateMcpCanaryRecoveryEvidence(report, expected)).toEqual({ ok: true });
    expect(validateMcpCanaryRecoveryEvidence(
      { ...report, git: { branch: "main", commit: "main" } },
      { ...expected, sourceSha: "main" },
    )).toEqual({ ok: false, error: expect.any(String) });
    expect(validateMcpCanaryRecoveryEvidence(
      { ...report, workerVersionId: "latest" },
      { ...expected, workerVersionId: "latest" },
    )).toEqual({ ok: false, error: expect.any(String) });
    const uppercaseWorker = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    expect(validateMcpCanaryRecoveryEvidence(
      { ...report, workerVersionId: uppercaseWorker },
      { ...expected, workerVersionId: uppercaseWorker },
    )).toEqual({ ok: false, error: expect.any(String) });

    const invalidCases = [
      ["missing report", null],
      ["array report", []],
      ["unknown schema", { ...report, schemaVersion: 2 }],
      ["wrong target", { ...report, targetEnv: "qa" }],
      ["wrong base URL", { ...report, baseUrl: "https://example.com" }],
      ["wrong resource", { ...report, resource: "https://spoonjoy.app/not-mcp" }],
      ["wrong source", { ...report, git: { branch: "main", commit: "b".repeat(40) } }],
      ["wrong worker", { ...report, workerVersionId: "33333333-3333-4333-8333-333333333333" }],
      ["non-array checks", { ...report, checks: null }],
      ["missing check", { ...report, checks: checks.slice(0, -1) }],
      ["duplicate check", { ...report, checks: [...checks.slice(0, -1), checks[0]] }],
      ["extra check", { ...report, checks: [...checks, { name: "extra", elapsedMs: 1 }] }],
      ["invalid timing", { ...report, checks: checks.map((check, index) => index === 0 ? { ...check, elapsedMs: -1 } : check) }],
      ["reported failure", { ...report, failure: { message: "failed" } }],
      ["skipped cleanup", { ...report, cleanup: { skipped: true } }],
      ["cleanup error", { ...report, cleanup: { remaining: 0, error: "failed" } }],
      ["cleanup residue", { ...report, cleanup: { remaining: 1 } }],
      ["missing legacy proof", { ...report, legacyProbe: { skipped: true } }],
    ] as const;

    for (const [label, invalidReport] of invalidCases) {
      expect(validateMcpCanaryRecoveryEvidence(invalidReport, expected), label).toEqual({
        ok: false,
        error: expect.any(String),
      });
    }
    expect(validateMcpCanaryRecoveryEvidence(report, null)).toEqual({ ok: false, error: expect.any(String) });
    expect(validateMcpCanaryRecoveryEvidence(report, [])).toEqual({ ok: false, error: expect.any(String) });
  });

  it("keeps the live canary producer aligned with the recovery evidence contract", () => {
    const source = readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8");
    const emittedChecks = [...source.matchAll(/await check\("([^"]+)"/g)].map((match) => match[1]);

    expect(source).toContain("schemaVersion: 1");
    expect(source).toContain("const git = readGitMetadata()");
    expect(source).toContain("\n    git,\n");
    expect(emittedChecks).toEqual(smokeHelpers.MCP_CANARY_REQUIRED_CHECK_NAMES);
  });

  it("renders MCP canary issue bodies with safe diagnostics", () => {
    const body = buildMcpCanaryIssueBody({
      report: {
        targetEnv: "production",
        baseUrl: "https://spoonjoy.app",
        resource: "https://spoonjoy.app/mcp",
        git: { branch: "main", commit: "abc123" },
        cleanup: { error: "cleanup failed" },
        checks: [{ name: "signup disposable user", elapsedMs: 10 }],
        failure: { message: "Authorization: Bearer sj_abcdefghijklmnopqrstuvwxyz0123456789" },
      },
      status: "failure",
      workflowRunUrl: "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1",
      artifactUrl: "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1/artifacts/2",
    });

    expect(body).toContain("## Current Status");
    expect(body).toContain("production");
    expect(body).toContain("cleanup failed");
    expect(body).toContain("abc123");
    expect(body).toContain("[artifact](https://github.com/spoonjoy/spoonjoy-v2/actions/runs/1/artifacts/2)");
    expect(body).not.toContain("sj_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(body).toContain("[REDACTED]");
  });

  it("renders MCP canary fallback summaries when optional artifact data is missing", () => {
    const summary = buildMcpCanaryStepSummary({
      report: {
        targetEnv: "production",
        baseUrl: null,
        resource: "",
        generatedAt: undefined,
        checks: null,
        legacyProbe: { reason: "disabled" },
      },
      status: "success",
      workflowRunUrl: "",
      artifactUrl: "",
    });
    const noLegacySummary = buildMcpCanaryStepSummary({
      report: { targetEnv: "production", baseUrl: "https://spoonjoy.app", resource: "https://spoonjoy.app/mcp", generatedAt: "now" },
      status: "success",
      workflowRunUrl: "",
      artifactUrl: "",
    });
    const issue = buildMcpCanaryIssueBody({
      report: {
        targetEnv: "production",
        baseUrl: "https://spoonjoy.app",
        resource: "https://spoonjoy.app/mcp",
        checks: null,
      },
      status: "success",
      workflowRunUrl: "",
      artifactUrl: "",
    });

    expect(summary).toContain("Run: n/a");
    expect(summary).toContain("Artifact: n/a");
    expect(summary).toContain("legacy Claude refresh promotion: disabled");
    expect(summary).toContain("Target: production (n/a)");
    expect(noLegacySummary).toContain("legacy Claude refresh promotion: n/a");
    expect(issue).toContain("Commit: n/a");
    expect(issue).toContain("Cleanup error: n/a");
    expect(issue).toContain("## Failure\nn/a");
  });

  it("parses the QA-only image-cover smoke flag", () => {
    expect(
      parseSmokeArgs([
        "--target-env",
        "qa",
        "--base-url",
        "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
        "--include-image-cover-smoke",
      ]),
    ).toMatchObject({
      targetEnv: "qa",
      includeImageCoverSmoke: true,
    });
  });

  it("refuses image-cover smoke outside QA", () => {
    expect(() =>
      parseSmokeArgs([
        "--target-env",
        "production",
        "--base-url",
        "https://spoonjoy-v2.mendelow-studio.workers.dev",
        "--include-image-cover-smoke",
      ]),
    ).toThrow(/image-cover smoke.*QA/i);
    expect(() =>
      parseSmokeArgs([
        "--base-url",
        "http://localhost:5173",
        "--include-image-cover-smoke",
      ]),
    ).toThrow(/image-cover smoke.*QA/i);
  });

  it("builds QA R2 object get and delete args", () => {
    expect(buildQaR2GetArgs("recipes/user-1/uploads/photo.jpg")).toEqual([
      "exec",
      "wrangler",
      "r2",
      "object",
      "get",
      "spoonjoy-photos-qa/recipes/user-1/uploads/photo.jpg",
      "--remote",
      "--pipe",
    ]);
    expect(buildQaR2DeleteArgs("spoons/user-1/uploads/photo.png")).toEqual([
      "exec",
      "wrangler",
      "r2",
      "object",
      "delete",
      "spoonjoy-photos-qa/spoons/user-1/uploads/photo.png",
      "--remote",
      "--force",
    ]);
  });

  it("only treats known Wrangler R2 missing-key errors as deleted-object proof", () => {
    expect(isQaR2ObjectMissingError(Object.assign(new Error("wrangler failed"), {
      stderr: "\u001b[31mERROR\u001b[0m The specified key does not exist.",
    }))).toBe(true);
    expect(isQaR2ObjectMissingError({
      stdout: new TextEncoder().encode("NoSuchKey: missing object"),
    })).toBe(true);
    expect(isQaR2ObjectMissingError(Object.assign(new Error("wrangler failed"), {
      stderr: "Authentication failed: invalid API token",
    }))).toBe(false);
    expect(isQaR2ObjectMissingError({ stderr: 403 })).toBe(false);
    expect(isQaR2ObjectMissingError(Object.assign(new Error("network failed"), {
      code: "ENOTFOUND",
    }))).toBe(false);
    expect(isQaR2ObjectMissingError("The specified key does not exist.")).toBe(true);
  });

  it("allows explicit production smoke args for the production Worker URL", () => {
    expect(
      parseSmokeArgs([
        "--target-env",
        "production",
        "--base-url",
        "https://spoonjoy-v2.mendelow-studio.workers.dev",
      ]),
    ).toMatchObject({
      targetEnv: "production",
      baseUrl: "https://spoonjoy-v2.mendelow-studio.workers.dev",
    });
  });

  it("allows explicit production smoke args for the production custom domain", () => {
    expect(parseSmokeArgs(["--target-env", "production", "--base-url", "https://spoonjoy.app"])).toMatchObject({
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
    });
  });

  it("refuses mismatched QA target env and production URL", () => {
    expect(() =>
      parseSmokeArgs(["--target-env", "qa", "--base-url", "https://spoonjoy-v2.mendelow-studio.workers.dev"]),
    ).toThrow(/QA smoke/);
  });

  it("refuses mismatched production target env and QA URL", () => {
    expect(() =>
      parseSmokeArgs([
        "--target-env",
        "production",
        "--base-url",
        "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
      ]),
    ).toThrow(/Production smoke/);
  });

  it("refuses mismatched local target env and remote URL", () => {
    expect(() =>
      parseSmokeArgs(["--target-env", "local", "--base-url", "https://spoonjoy-v2.mendelow-studio.workers.dev"]),
    ).toThrow(/Local smoke/);
  });

  it("refuses unknown target envs", () => {
    expect(() =>
      parseSmokeArgs(["--target-env", "staging", "--base-url", "http://localhost:5173"]),
    ).toThrow(/must be one of local, qa, or production/);
  });

  it("parses D1 count output variants and rejects malformed output", () => {
    expect(parseD1CountOutput(JSON.stringify([{ results: [{ count: 2 }] }]))).toBe(2);
    expect(parseD1CountOutput(JSON.stringify([{ results: [{ "COUNT(*)": "3" }] }]))).toBe(3);
    expect(parseD1CountOutput(JSON.stringify([{ results: [{ "count(*)": 4 }] }]))).toBe(4);
    expect(() => parseD1CountOutput("no json here")).toThrow(/JSON array/);
    expect(() => parseD1CountOutput(JSON.stringify([{ results: [{}] }]))).toThrow(/numeric count/);
  });

  it("parses D1 result rows and rejects malformed row output", () => {
    expect(parseD1RowsOutput(JSON.stringify([{ results: [{ id: "user_1" }] }]))).toEqual([{ id: "user_1" }]);
    expect(() => parseD1RowsOutput("no json here")).toThrow(/JSON array/);
    expect(() => parseD1RowsOutput(JSON.stringify([{ result: [] }]))).toThrow(/results array/);
  });

  it("parses MCP OAuth audit args with production safeguards", () => {
    expect(parseMcpOAuthAuditArgs(["--target-env", "production", "--base-url", "https://spoonjoy.app", "--out", "audit-out"])).toMatchObject({
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
      outDir: "audit-out",
    });
    expect(parseMcpOAuthAuditArgs(["--base-url", "http://localhost:5173"])).toMatchObject({
      targetEnv: "local",
      baseUrl: "http://localhost:5173",
    });
  });

  it("uses process defaults for omitted MCP OAuth audit args", () => {
    const originalArgv = process.argv;
    const originalBaseUrl = process.env.SPOONJOY_MCP_AUDIT_BASE_URL;
    process.argv = [originalArgv[0] ?? "node", "audit-mcp-oauth-d1.mjs"];
    process.env.SPOONJOY_MCP_AUDIT_BASE_URL = "http://localhost:5173";

    try {
      expect(parseMcpOAuthAuditArgs()).toMatchObject({
        targetEnv: "local",
        baseUrl: "http://localhost:5173",
        outDir: "mcp-oauth-d1-audit-artifacts",
      });
    } finally {
      process.argv = originalArgv;
      if (originalBaseUrl === undefined) {
        delete process.env.SPOONJOY_MCP_AUDIT_BASE_URL;
      } else {
        process.env.SPOONJOY_MCP_AUDIT_BASE_URL = originalBaseUrl;
      }
    }
  });

  it("builds a readonly MCP OAuth invariant audit D1 command", () => {
    const args = buildMcpOAuthInvariantAuditD1Args({ targetEnv: "production" });

    expect(args.slice(0, 6)).toEqual(["exec", "wrangler", "d1", "execute", "spoonjoy", "--remote"]);
    const command = args.at(-1) ?? "";
    expect(command).toContain("active_refresh_missing_resource");
    expect(command).toContain("duplicate_active_connection_keys");
    expect(command).toContain("access_refresh_resource_mismatch");
    expect(command).toContain("canary_user_residue");
    expect(command).toContain("canary_refresh_residue");
    expect(command).toContain("foreign_key_violations");
    expect(command).toContain("active_refresh_without_grant");
    expect(command).toContain("active_access_without_grant");
    expect(command).toContain("grant_cutoff_invalid");
    expect(command).toContain("0027_oauth_grants_and_lineage.sql");
    expect(command).toContain("datetime(rt_unlinked.createdAt)");
    expect(command).toContain("datetime(ac_unlinked.createdAt)");
    expect(command).toContain("active_grant_without_active_refresh");
    expect(command).toContain("grant_identity_mismatch");
    expect(command).toContain("oauth_grant_count");
    expect(command).toContain("pragma_foreign_key_check");
    expect(command).toContain("NOT (rt_identity.issuer IS g_refresh.issuer)");
    expect(command).toContain("json_each");
    expect(command).toContain("EXCEPT SELECT DISTINCT value");
    expect(command).toContain("claude_redirect_client_count");
    expect(command).toContain(`lower(trim(oc_missing.clientName)) = 'claude'`);
    expect(command).toContain(`oc_missing.redirectUris = 'https://claude.ai/api/mcp/auth_callback'`);
    expect(command).toContain(`oc_missing.revokedAt IS NULL`);
    expect(command).toContain(`lower(trim(clientName)) = 'claude'`);
    expect(command).toContain(`redirectUris = 'https://claude.ai/api/mcp/auth_callback'`);
    expect(command).not.toContain("redirectUris LIKE");
    expect(command).toContain("https://claude.ai/api/mcp/auth_callback");
    expect(command).toContain(`datetime(ac.expiresAt) > datetime('now')`);
    expect(command).toContain("NOT EXISTS");
    expect(command).toContain("SELECT");
    expect(command).not.toMatch(/\b(?:DELETE|UPDATE|INSERT|DROP|ALTER)\b/i);
    expect(command).not.toContain("clientId IS NOT NULL AND resource IS NULL");
  });

  it("executes the full invariant audit and detects null and semantic grant identity corruption", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE "User" (id TEXT PRIMARY KEY, email TEXT NOT NULL);
      CREATE TABLE "OAuthClient" (id TEXT PRIMARY KEY, clientName TEXT, redirectUris TEXT NOT NULL, revokedAt DATETIME);
      CREATE TABLE "OAuthGrant" (id TEXT PRIMARY KEY, userId TEXT NOT NULL, clientId TEXT NOT NULL, issuer TEXT NOT NULL, resource TEXT, scope TEXT NOT NULL, connectionKey TEXT NOT NULL, status TEXT NOT NULL, statusReason TEXT, statusChangedAt DATETIME);
      CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TIMESTAMP);
      CREATE TABLE "OAuthRefreshToken" (id TEXT PRIMARY KEY, userId TEXT NOT NULL, clientId TEXT NOT NULL, issuer TEXT, resource TEXT, scope TEXT NOT NULL, connectionKey TEXT, revokedAt DATETIME, grantId TEXT, createdAt DATETIME);
      CREATE TABLE "ApiCredential" (id TEXT PRIMARY KEY, userId TEXT NOT NULL, oauthClientId TEXT, oauthIssuer TEXT, oauthResource TEXT, scopes TEXT NOT NULL, oauthConnectionKey TEXT, oauthGrantId TEXT, revokedAt DATETIME, expiresAt DATETIME, createdAt DATETIME);
      INSERT INTO d1_migrations VALUES (28, '0027_oauth_grants_and_lineage.sql', '2026-08-30 08:04:30');
      INSERT INTO "User" VALUES ('user-1', 'person@example.com');
      INSERT INTO "OAuthClient" VALUES ('client-1', 'Not Claude', 'https://client.example/callback', NULL);
      INSERT INTO "OAuthGrant" VALUES ('grant-1', 'user-1', 'client-1', 'https://issuer.example', NULL, 'account:read kitchen:read', 'connection-1', 'active', NULL, '2026-08-30T08:04:31Z');
      INSERT INTO "OAuthRefreshToken" VALUES
        ('refresh-good', 'user-1', 'client-1', 'https://issuer.example', NULL, 'kitchen:read account:read', 'connection-1', NULL, 'grant-1', '2026-08-30T08:04:31Z'),
        ('refresh-null-issuer', 'user-1', 'client-1', NULL, NULL, 'account:read kitchen:read', 'connection-1', NULL, 'grant-1', '2026-08-30T08:04:31Z'),
        ('refresh-null-key', 'user-1', 'client-1', 'https://issuer.example', NULL, 'account:read kitchen:read', NULL, NULL, 'grant-1', '2026-08-30T08:04:31Z'),
        ('refresh-wrong-scope', 'user-1', 'client-1', 'https://issuer.example', NULL, 'kitchen:read', 'connection-1', NULL, 'grant-1', '2026-08-30T08:04:31Z'),
        ('refresh-legacy', 'user-1', 'client-1', 'https://issuer.example', NULL, 'kitchen:read', 'legacy', NULL, NULL, '2026-08-30T08:04:29Z'),
        ('refresh-exact', 'user-1', 'client-1', 'https://issuer.example', NULL, 'kitchen:read', 'exact', NULL, NULL, '2026-08-30T08:04:30Z'),
        ('refresh-after', 'user-1', 'client-1', 'https://issuer.example', NULL, 'kitchen:read', 'after', NULL, NULL, '2026-08-30T08:04:31Z');
      INSERT INTO "ApiCredential" VALUES
        ('access-null-issuer', 'user-1', 'client-1', NULL, NULL, 'account:read kitchen:read', 'connection-1', 'grant-1', NULL, NULL, '2026-08-30T08:04:31Z'),
        ('access-null-key', 'user-1', 'client-1', 'https://issuer.example', NULL, 'account:read kitchen:read', NULL, 'grant-1', NULL, NULL, '2026-08-30T08:04:31Z'),
        ('access-missing-grant', 'user-1', 'client-1', 'https://issuer.example', NULL, 'account:read kitchen:read', 'connection-1', NULL, NULL, NULL, '2026-08-30T08:04:31Z'),
        ('access-legacy', 'user-1', 'client-1', 'https://issuer.example', NULL, 'account:read kitchen:read', 'legacy', NULL, NULL, NULL, '2026-08-30T08:04:29Z');
    `);

    const command = buildMcpOAuthInvariantAuditD1Args({ targetEnv: "local" }).at(-1)!;
    const rows = db.prepare(command).all() as Array<{ invariant: string; count: number }>;
    const counts = Object.fromEntries(rows.map((row) => [row.invariant, row.count]));

    expect(counts.grant_identity_mismatch).toBe(5);
    expect(counts.grant_cutoff_invalid).toBe(0);
    expect(counts.foreign_key_violations).toBe(0);
    expect(counts.active_refresh_without_grant).toBe(2);
    expect(counts.active_access_without_grant).toBe(1);

    expect(counts.latest_connector_refresh_refused_at).toBe(0);
    const mcp = "https://issuer.example/mcp";
    const ended = db.prepare(`INSERT INTO "OAuthGrant" VALUES (?, 'user-1', 'client-1', 'https://issuer.example', ?, 'kitchen:read', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?))`);
    ([
      ["replayed", mcp, "compromised", "refresh_reuse", "-6 days"],
      ["expired", mcp, "revoked", "inactivity_expiry", "-5 hours"],
      ["older", mcp, "compromised", "refresh_reuse", "-8 days"],
      ["disconnected", mcp, "revoked", "disconnect", "-1 hour"],
      ["iphone-app", null, "compromised", "refresh_reuse", "-1 hour"],
    ] as const).forEach(([id, resource, status, reason, age]) => ended.run(id, resource, id, status, reason, age));
    const refused = db.prepare(command).all() as Array<{ invariant: string; count: number }>;
    const refusedAt = refused.find((row) => row.invariant === "latest_connector_refresh_refused_at")!.count;
    expect(Math.abs(Date.now() / 1000 - 5 * 3600 - refusedAt)).toBeLessThan(60);
    expect(mcpOAuthAuditHasFailures(normalizeMcpOAuthAuditRows(refused.filter((row) => row.invariant === "latest_connector_refresh_refused_at")))).toBe(false);

    for (const appliedAt of [undefined, null, "not-a-date"]) {
      db.prepare("DELETE FROM d1_migrations").run();
      if (appliedAt !== undefined) db.prepare("INSERT INTO d1_migrations VALUES (28, '0027_oauth_grants_and_lineage.sql', ?)").run(appliedAt);
      const failedClosed = Object.fromEntries((db.prepare(command).all() as Array<{ invariant: string; count: number }>).map((row) => [row.invariant, row.count]));
      expect(failedClosed.grant_cutoff_invalid).toBe(1);
      expect(failedClosed.active_refresh_without_grant).toBe(3);
      expect(failedClosed.active_access_without_grant).toBe(2);
    }
    db.exec("INSERT INTO d1_migrations VALUES (29, '0027_oauth_grants_and_lineage.sql', '2026-08-30 08:04:30'); INSERT INTO d1_migrations VALUES (30, '0027_oauth_grants_and_lineage.sql', '2026-08-30 08:04:30');");
    const duplicateCutoff = Object.fromEntries((db.prepare(command).all() as Array<{ invariant: string; count: number }>).map((row) => [row.invariant, row.count]));
    expect(duplicateCutoff.grant_cutoff_invalid).toBe(1);
    expect(duplicateCutoff.active_refresh_without_grant).toBe(3);
    expect(duplicateCutoff.active_access_without_grant).toBe(2);
    db.exec('DELETE FROM "OAuthRefreshToken"; DELETE FROM "ApiCredential";');
    const emptyButInvalid = Object.fromEntries((db.prepare(command).all() as Array<{ invariant: string; count: number }>).map((row) => [row.invariant, row.count]));
    expect(emptyButInvalid.grant_cutoff_invalid).toBe(1);
    db.close();
  });

  it("normalizes MCP OAuth invariant rows and detects failures", () => {
    const normalized = normalizeMcpOAuthAuditRows([
      { invariant: "active_refresh_missing_resource", count: "0" },
      { invariant: "duplicate_active_connection_keys", count: 2 },
      { invariant: "claude_redirect_client_count", count: "3" },
    ]);

    expect(normalized).toEqual([
      { invariant: "active_refresh_missing_resource", count: 0, status: "pass" },
      { invariant: "duplicate_active_connection_keys", count: 2, status: "fail" },
      { invariant: "claude_redirect_client_count", count: 3, status: "info" },
    ]);
    expect(mcpOAuthAuditHasFailures(normalized)).toBe(true);
    expect(mcpOAuthAuditHasFailures([{ invariant: "claude_redirect_client_count", count: 3, status: "info" }])).toBe(false);
    expect(() => normalizeMcpOAuthAuditRows([{ invariant: "bad", count: "nope" }])).toThrow(/numeric count/);
  });

  it("renders MCP OAuth audit summaries", () => {
    const summary = buildMcpOAuthAuditSummary({
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
      generatedAt: "2026-07-06T21:00:00.000Z",
      rows: [
        { invariant: "active_refresh_missing_resource", count: 0, status: "pass" },
        { invariant: "duplicate_active_connection_keys", count: 1, status: "fail" },
        { invariant: "claude_redirect_client_count", count: 4, status: "info" },
      ],
      workflowRunUrl: "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/3",
    });

    expect(summary).toContain("# MCP OAuth D1 Audit");
    expect(summary).toContain("| active_refresh_missing_resource | 0 | pass |");
    expect(summary).toContain("| duplicate_active_connection_keys | 1 | fail |");
    expect(summary).toContain("[workflow run](https://github.com/spoonjoy/spoonjoy-v2/actions/runs/3)");
  });

  it("rejects unsupported target envs for D1 arg builders", () => {
    expect(() => buildUserCountD1Args("codex@example.com", { targetEnv: "staging" })).toThrow(/targetEnv/);
  });

  it("reads git metadata with unknown fallbacks", () => {
    expect(readGitMetadata()).toEqual({
      branch: expect.stringMatching(/\S/),
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(readGitMetadata(() => "")).toEqual({ branch: "unknown", commit: "unknown" });

    let calls = 0;
    expect(readGitMetadata(() => {
      calls += 1;
      if (calls === 1) throw new Error("git unavailable");
      return "abc123def456\n";
    })).toEqual({ branch: "unknown", commit: "abc123def456" });
  });

  it("builds live smoke artifact metadata with empty R2 arrays for normal smoke", () => {
    expect(typeof smokeHelpers.buildSmokeReport).toBe("function");

    const report = smokeHelpers.buildSmokeReport({
      generatedAt: "2026-06-12T14:00:00.000Z",
      target: {
        targetEnv: "production",
        baseUrl: "https://spoonjoy.app",
        d1Target: "production D1 spoonjoy (--remote)",
        r2Target: "production R2 spoonjoy-photos (--remote)",
        destructiveScope: "production read-only by default; exact smoke cleanup only",
      },
      git: { branch: "spoonjoy/sj-044-cleanup-harness", commit: "abc1234" },
      created: {
        email: "codex-smoke@example.com",
        username: "codex_smoke",
        recipeTitle: "Codex smoke skillet",
        recipeId: "recipe-1",
      },
      screenshots: ["01.png"],
      consoleErrors: [],
      pageErrors: [],
      cleanup: { target: "production D1" },
      cleanupVerification: { remaining: 0 },
      apple: { skipped: false },
      pushPublicKeyStatus: 200,
    });

    expect(report.environment).toEqual({
      targetEnv: "production",
      baseUrl: "https://spoonjoy.app",
      d1Target: "production D1 spoonjoy (--remote)",
      r2Target: "production R2 spoonjoy-photos (--remote)",
      destructiveScope: "production read-only by default; exact smoke cleanup only",
    });
    expect(report.git).toEqual({ branch: "spoonjoy/sj-044-cleanup-harness", commit: "abc1234" });
    expect(report.created).toEqual({
      email: "codex-smoke@example.com",
      username: "codex_smoke",
      recipeTitle: "Codex smoke skillet",
      recipeId: "recipe-1",
    });
    expect(report.cleanup).toEqual({ target: "production D1" });
    expect(report.cleanupVerification).toEqual({ remaining: 0 });
    expect(report.r2).toEqual({ retainedKeys: [], deletedKeys: [], verifiedDeletedKeys: [] });
    expect(report).toMatchObject({
      baseUrl: "https://spoonjoy.app",
      email: "codex-smoke@example.com",
      username: "codex_smoke",
      recipeTitle: "Codex smoke skillet",
      recipeId: "recipe-1",
      targetEnv: "production",
    });
  });

  it("mirrors image-cover R2 arrays into the top-level live smoke artifact", () => {
    expect(typeof smokeHelpers.buildSmokeReport).toBe("function");

    const report = smokeHelpers.buildSmokeReport({
      generatedAt: "2026-06-12T14:00:00.000Z",
      target: {
        targetEnv: "qa",
        baseUrl: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
        d1Target: "QA D1 spoonjoy-qa-2 (--remote --env qa)",
        r2Target: "QA R2 spoonjoy-photos-qa (--remote)",
        destructiveScope: "QA disposable test data only",
      },
      git: { branch: "spoonjoy/sj-044-cleanup-harness", commit: "def5678" },
      created: {
        email: "codex-smoke@example.com",
        username: "codex_smoke",
        recipeTitle: "Codex smoke skillet",
        recipeId: "recipe-1",
      },
      imageCoverSmoke: {
        r2: {
          retainedKeys: ["recipes/other-user/uploads/keep.jpg"],
          deletedKeys: ["recipes/user-1/uploads/oriented.jpg"],
          verifiedDeletedKeys: ["recipes/user-1/uploads/oriented.jpg"],
          generatedCoverKeys: ["covers/generated.jpg"],
        },
      },
    });

    expect(report.r2).toEqual({
      retainedKeys: ["recipes/other-user/uploads/keep.jpg"],
      deletedKeys: ["recipes/user-1/uploads/oriented.jpg"],
      verifiedDeletedKeys: ["recipes/user-1/uploads/oriented.jpg"],
      generatedCoverKeys: ["covers/generated.jpg"],
    });
  });
});

describe("runCanaryAttempts", () => {
  // Production Deploys 51268342749, 51336851524, 51346735843 and 51377023241 (#1266): one pinned
  // request was answered by the live Worker, at a different step each time.
  const CANDIDATE = "d44dcc32-d2f0-48f2-8343-e822a650adc1";
  const LIVE = "42f1ca8f-c8e5-47cc-9196-42830cb09315";
  const otherVersion = () => new OtherWorkerVersionError(
    `authorization_code token exchange response expected candidate Worker ${CANDIDATE} but received ${LIVE}.`,
  );
  const attempt = (failure: Error | null, remaining = 0) => ({
    report: { checks: [{ name: "signup disposable user", elapsedMs: 1 }], cleanup: { remaining } } as Record<string, unknown>,
    failure,
  });

  it("runs once when the attempt passes", async () => {
    const runAttempt = vi.fn(async () => attempt(null));
    const before = Date.now();
    const result = await runCanaryAttempts({ runAttempt });
    expect(result).toMatchObject({ failure: null, report: { restarts: [] } });
    expect(Date.parse(result.report.finishedAt as string)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(result.report.finishedAt as string)).toBeLessThanOrEqual(Date.now());
    expect(runAttempt).toHaveBeenCalledTimes(1);
  });

  it("starts over when another version answered, and records why", async () => {
    const outcomes = [attempt(otherVersion()), attempt(null)];
    const runAttempt = vi.fn(async () => outcomes.shift()!);
    const onRestart = vi.fn();
    const { report, failure } = await runCanaryAttempts({ runAttempt, onRestart });
    expect(failure).toBeNull();
    expect(runAttempt).toHaveBeenCalledTimes(2);
    expect(report.restarts).toEqual([expect.objectContaining({ afterChecks: 1, message: otherVersion().message })]);
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it("says so in output the production deploy accepts from a passing command", async () => {
    const line = canaryRestartLine({ message: otherVersion().message });
    const run = createReleaseCommandRunner((_command, _args, _options, callback) => callback(null, `${line}\n`, ""));
    await expect(run("pnpm", ["run", "smoke:mcp:oauth"])).resolves.toMatchObject({ stdout: `${line}\n` });

    const source = readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8");
    expect(source).toContain("onRestart: (restart) => console.log(canaryRestartLine(restart))");
  });

  it("hands back the other version's answer, so what it made can be cleaned up", async () => {
    const response = { headers: () => ({ "x-spoonjoy-worker-version": LIVE }) };
    await expect(requestFromCandidateWorker({ send: async () => response, workerVersionId: CANDIDATE, label: "OAuth dynamic registration response" }))
      .rejects.toMatchObject({ name: "OtherWorkerVersionError", response });
    expect(readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8")).toContain(
      "clientId = (await error.response.json().catch(() => null))?.client_id ?? null;",
    );
  });

  it("fails after three attempts that another version answered", async () => {
    const runAttempt = vi.fn(async () => attempt(otherVersion()));
    const { report, failure } = await runCanaryAttempts({ runAttempt });
    expect(failure).toBeInstanceOf(OtherWorkerVersionError);
    expect(runAttempt).toHaveBeenCalledTimes(MCP_CANARY_MAX_ATTEMPTS);
    expect(report.restarts).toHaveLength(MCP_CANARY_MAX_ATTEMPTS - 1);
  });

  it("never starts over on the candidate's own failure", async () => {
    const wrong = new Error("authorization_code exchange failed with 500");
    const runAttempt = vi.fn(async () => attempt(wrong));
    await expect(runCanaryAttempts({ runAttempt })).resolves.toMatchObject({ failure: wrong });
    expect(runAttempt).toHaveBeenCalledTimes(1);
  });

  it("stops when the failed attempt's account may still be there", async () => {
    const leftBehind = vi.fn(async () => attempt(otherVersion(), 1));
    await runCanaryAttempts({ runAttempt: leftBehind });
    expect(leftBehind).toHaveBeenCalledTimes(1);

    const notCleaned = vi.fn(async () => ({ report: { checks: [] } as Record<string, unknown>, failure: otherVersion() }));
    await runCanaryAttempts({ runAttempt: notCleaned });
    expect(notCleaned).toHaveBeenCalledTimes(1);
  });

  it("tells another version's answer from a missing version header", () => {
    expect(() => assertWorkerVersionResponse({ "x-spoonjoy-worker-version": LIVE }, CANDIDATE)).toThrow(OtherWorkerVersionError);
    expect(() => assertWorkerVersionResponse({}, CANDIDATE)).not.toThrow(OtherWorkerVersionError);

    const tracker = createWorkerVersionResponseTracker({ baseUrl: "https://spoonjoy.app", workerVersionId: CANDIDATE });
    tracker.record({ url: "https://spoonjoy.app/signup", headers: {}, label: "GET /signup" });
    expect(() => tracker.assertAll("signup page load")).not.toThrow(OtherWorkerVersionError);
    tracker.record({ url: "https://spoonjoy.app/signup", headers: { "x-spoonjoy-worker-version": LIVE }, label: "POST /signup" });
    expect(() => tracker.assertAll("signup submission")).toThrow(OtherWorkerVersionError);
  });

  it("lists each restart in the run summary", () => {
    const summary = buildMcpCanaryStepSummary({
      report: { restarts: [{ message: otherVersion().message }] }, status: "success", workflowRunUrl: "", artifactUrl: "",
    });
    expect(summary).toContain("## Started over");
    expect(summary).toContain(`- ${otherVersion().message}`);
    expect(buildMcpCanaryStepSummary({ report: {}, status: "success", workflowRunUrl: "", artifactUrl: "" })).not.toContain("Started over");
  });

  it("gives every attempt its own account, and writes one report", () => {
    const source = readFileSync("scripts/smoke-mcp-oauth-live.mjs", "utf8");
    const attemptSource = source.match(/async function runCanaryAttempt\([\s\S]*?\n}\n/)?.[0] ?? "";
    expect(attemptSource).toContain("const stamp = Date.now().toString(36);");
    expect(attemptSource).not.toContain("writeFileSync(");
    expect(source).toContain("runAttempt: () => runCanaryAttempt(options)");
  });
});

describe("requestFromCandidateWorker", () => {
  // Production Deploy 45371021499: the candidate answered the canary steadily for 22 s and through
  // eight checks, then one MCP initialize carrying the version override was answered by the live
  // Worker, and the release rolled back.
  const CANDIDATE = "304bc1c6-2f6e-4fc3-9856-cf5f265628b1";
  const LIVE = "1b84e5ab-a9f8-494a-b8a2-dc8c0ec8eab8";
  const answer = (version: string | null, body = version) => ({
    body,
    headers: () => (version === null ? {} : { "x-spoonjoy-worker-version": version }),
  });
  const clock = () => {
    let now = 0;
    return { now: () => now, sleep: vi.fn(async (ms: number) => { now += ms; }) };
  };

  it("returns the candidate's answer at once", async () => {
    const send = vi.fn(async () => answer(CANDIDATE));
    await expect(requestFromCandidateWorker({ send, workerVersionId: CANDIDATE, label: "MCP initialize response", repeatable: true }))
      .resolves.toMatchObject({ body: CANDIDATE });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends a repeatable request again until the candidate answers it, and reports the other version", async () => {
    const answers = [answer(LIVE), answer(LIVE), answer(CANDIDATE)];
    const send = vi.fn(async () => answers.shift()!);
    const onOtherVersion = vi.fn();
    const { now, sleep } = clock();

    await expect(requestFromCandidateWorker({
      send, workerVersionId: CANDIDATE, label: "MCP initialize response", repeatable: true, onOtherVersion, now, sleep,
    })).resolves.toMatchObject({ body: CANDIDATE });
    expect(send).toHaveBeenCalledTimes(3);
    expect(onOtherVersion).toHaveBeenCalledWith({ label: "MCP initialize response", observed: LIVE });
  });

  it("fails with the version it last saw when the candidate never answers within the limit", async () => {
    const send = vi.fn(async () => answer(LIVE));
    const { now, sleep } = clock();

    await expect(requestFromCandidateWorker({
      send, workerVersionId: CANDIDATE, label: "MCP initialize response", repeatable: true, timeoutMs: 2_000, now, sleep,
    })).rejects.toThrow(`MCP initialize response expected candidate Worker ${CANDIDATE} but received ${LIVE}.`);
    expect(send.mock.calls.length).toBeGreaterThan(1);
  });

  it("never sends a request that changes state again", async () => {
    const send = vi.fn(async () => answer(LIVE));
    await expect(requestFromCandidateWorker({ send, workerVersionId: CANDIDATE, label: "token exchange response" }))
      .rejects.toThrow(`token exchange response expected candidate Worker ${CANDIDATE} but received ${LIVE}.`);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("still fails an answer with no version header", async () => {
    const send = vi.fn(async () => answer(null));
    const { now, sleep } = clock();
    await expect(requestFromCandidateWorker({ send, workerVersionId: CANDIDATE, label: "MCP tools/list response", repeatable: true, timeoutMs: 1_000, now, sleep }))
      .rejects.toThrow(/MCP tools\/list response is missing X-Spoonjoy-Worker-Version/);
  });

  it("checks nothing when no candidate is pinned", async () => {
    const send = vi.fn(async () => answer(null));
    await expect(requestFromCandidateWorker({ send, workerVersionId: null, label: "x", repeatable: true })).resolves.toMatchObject({ body: null });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

// The live canary compares production's MCP tools/list with what the commit the Worker was built from declares, so a
// deploy that drops a tool (or serves one no commit declares) fails the canary instead of passing on two named tools.
describe("the MCP canary's deployed tool inventory", () => {
  const sha = "a".repeat(40);
  const declared = JSON.stringify({ generator: "ouro-actions", tools: [{ name: "search_spoonjoy" }, { name: "get_cooking_now" }, { name: "health" }] });

  it("reads the tool names a commit's actions/generated/mcp.json declares, and this checkout's file", () => {
    expect(smokeHelpers.declaredMcpToolNames(JSON.parse(declared))).toEqual(["get_cooking_now", "health", "search_spoonjoy"]);
    expect(() => smokeHelpers.declaredMcpToolNames({ tools: "none" })).toThrow("actions/generated/mcp.json has no tools list");
    expect(smokeHelpers.declaredMcpToolNames(JSON.parse(readFileSync("actions/generated/mcp.json", "utf8")))).toContain("search_spoonjoy");
  });

  it("finds a tools/list missing a declared tool or listing one the commit doesn't declare", () => {
    const names = ["get_cooking_now", "health", "search_spoonjoy"];
    expect(smokeHelpers.mcpToolInventoryDrift(["health", "search_spoonjoy", "get_cooking_now"], names)).toEqual({ missing: [], unexpected: [] });
    expect(smokeHelpers.mcpToolInventoryDrift(["old_tool", "health", "search_spoonjoy"], names)).toEqual({ missing: ["get_cooking_now"], unexpected: ["old_tool"] });
  });

  it("reads the checkout when it is the Worker's commit, and GitHub otherwise", async () => {
    const fetchText = vi.fn(async () => declared);
    const readCheckoutInventory = vi.fn(() => declared);
    await expect(smokeHelpers.deployedMcpToolNames({ sourceSha: sha, checkoutCommit: sha, readCheckoutInventory, fetchText }))
      .resolves.toEqual({ status: "verified", sourceSha: sha, source: "checkout", names: ["get_cooking_now", "health", "search_spoonjoy"] });
    expect(fetchText).not.toHaveBeenCalled();

    await expect(smokeHelpers.deployedMcpToolNames({ sourceSha: sha, checkoutCommit: "b".repeat(40), readCheckoutInventory, fetchText }))
      .resolves.toMatchObject({ status: "verified", source: "github" });
    expect(fetchText).toHaveBeenCalledWith(`https://raw.githubusercontent.com/spoonjoy/spoonjoy-v2/${sha}/actions/generated/mcp.json`);
  });

  it("takes the commit a Worker was built from only from its Cloudflare deploy tag", () => {
    // A production deploy tags the version with the commit it built. In a version deployed before #1514 was
    // fixed, the baked-in sourceSha can be another commit of main, so it is never a fallback: an untagged Worker leaves
    // the inventory unverified.
    expect(smokeHelpers.deployedSourceCommit({ sourceSha: "b".repeat(40), deployment: { id: "v1", tag: sha, timestamp: "" } })).toBe(sha);
    expect(smokeHelpers.deployedSourceCommit({ sourceSha: sha, deployment: { id: "v1", tag: "", timestamp: "" } })).toBeNull();
    expect(smokeHelpers.deployedSourceCommit({ sourceSha: sha, deployment: null })).toBeNull();
  });

  it("leaves the inventory unverified, with the reason, when the Worker names no commit or its file can't be read", async () => {
    const readCheckoutInventory = vi.fn(() => declared);
    await expect(smokeHelpers.deployedMcpToolNames({ sourceSha: null, checkoutCommit: sha, readCheckoutInventory, fetchText: vi.fn() }))
      .resolves.toEqual({ status: "unverified", sourceSha: null, reason: "the Worker's deploy tag doesn't name a commit" });
    await expect(smokeHelpers.deployedMcpToolNames({ sourceSha: sha, checkoutCommit: "b".repeat(40), readCheckoutInventory, fetchText: vi.fn(async () => { throw new Error("503"); }) }))
      .resolves.toEqual({ status: "unverified", sourceSha: sha, reason: `https://raw.githubusercontent.com/spoonjoy/spoonjoy-v2/${sha}/actions/generated/mcp.json: Error: 503` });
    await expect(smokeHelpers.deployedMcpToolNames({ sourceSha: sha, checkoutCommit: sha, readCheckoutInventory: () => { throw new Error("unreadable"); }, fetchText: vi.fn() }))
      .resolves.toEqual({ status: "unverified", sourceSha: sha, reason: "actions/generated/mcp.json: Error: unreadable" });
  });
});
