#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  canaryRestartLine,
  OtherWorkerVersionError,
  requestFromCandidateWorker,
  buildBrowserEnvironment,
  buildD1CommandEnvironment,
  buildMcpCanaryCleanupD1Args,
  buildMcpCanaryConnectionResourceD1Args,
  buildMcpCanaryLegacyRefreshInsertD1Args,
  buildMcpCanaryUserLookupD1Args,
  buildUserCountD1Args,
  buildWorkerVersionRequestHeaders,
  createWorkerVersionResponseTracker,
  completeConsentSubmission,
  deployedMcpToolNames,
  deployedSourceCommit,
  installWorkerVersionBrowserRouting,
  isRouteActionResponse,
  mcpToolInventoryDrift,
  parseD1CountOutput,
  parseD1RowsOutput,
  parseMcpCanaryArgs,
  readGitMetadata,
  runCanaryAttempts,
  serializeSanitizedMcpCanaryReport,
  waitForWorkerChannelsReady,
} from "./smoke-live-helpers.mjs";
import { buildDisposableUserInsertD1Args } from "./smoke-disposable-user.mjs";

const execFileAsync = promisify(execFile);
// MCP-bound access tokens last 90 days (app/lib/oauth-server.server.ts OAUTH_MCP_ACCESS_TOKEN_TTL_SECONDS).
const MCP_ACCESS_TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60;
const requireFromCwd = createRequire(join(process.cwd(), "package.json"));
const { chromium, expect } = requireFromCwd("@playwright/test");

const CLAUDE_MCP_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_MODERN_PROTOCOL_VERSION = "2026-07-28";
const MCP_CANARY_CLIENT_INFO = Object.freeze({ name: "spoonjoy-live-canary", version: "1.0.0" });

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(prefix) {
  return `${prefix}${base64Url(randomBytes(32))}`;
}

function sha256Base64Url(value) {
  return base64Url(createHash("sha256").update(value).digest());
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function mcpResourceForTarget({ baseUrl, targetEnv }) {
  return targetEnv === "production" ? "https://spoonjoy.app/mcp" : new URL("/mcp", baseUrl).toString();
}

// Answers the live Worker gave to a pinned request that was then sent again (see
// requestFromCandidateWorker); written into the canary report.
const otherVersionAnswers = [];

// MCP methods that only read, so a request answered by another Worker version can be sent again.
const REPEATABLE_MCP_METHODS = new Set(["initialize", "tools/list", "server/discover"]);

async function spoonjoyRequest(request, { baseUrl, workerVersionId, method, url, label, options = {} }) {
  return requestFromCandidateWorker({
    send: () => request[method](url, {
      ...options,
      maxRedirects: 0,
      headers: buildWorkerVersionRequestHeaders({
        baseUrl,
        requestUrl: url,
        headers: options.headers,
        workerVersionId,
      }),
    }),
    workerVersionId,
    label,
    repeatable: method === "get" || REPEATABLE_MCP_METHODS.has(options.data?.method),
    onOtherVersion: (answer) => otherVersionAnswers.push({ ...answer, at: new Date().toISOString() }),
  });
}

async function waitForCandidateWorker(page, mutationPage, request, { baseUrl, workerVersionId }) {
  const url = new URL("/.well-known/oauth-protected-resource/mcp", baseUrl).toString();
  const mutationPath = "/.well-known/spoonjoy-release-readiness";
  const mutationUrl = new URL(mutationPath, baseUrl).toString();
  return waitForWorkerChannelsReady({
    workerVersionId,
    probes: [
      async ({ timeoutMs }) => {
        const response = await page.goto(url, { waitUntil: "commit", timeout: timeoutMs });
        if (response === null) return null;
        return { status: response.status(), headers: response.headers() };
      },
      async ({ timeoutMs }) => {
        const response = await request.get(url, {
          maxRedirects: 0,
          timeout: timeoutMs,
          headers: buildWorkerVersionRequestHeaders({
            baseUrl,
            requestUrl: url,
            workerVersionId,
          }),
        });
        return { status: response.status(), headers: response.headers() };
      },
      async ({ timeoutMs }) => {
        const startedAt = Date.now();
        const navigation = await mutationPage.goto(mutationUrl, { waitUntil: "commit", timeout: timeoutMs });
        if (navigation === null) return null;
        if (navigation.status() !== 200) {
          return { status: navigation.status(), headers: navigation.headers() };
        }
        const requestTimeoutMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
        const actionResponse = mutationPage.waitForResponse((response) => isRouteActionResponse({
          baseUrl,
          responseUrl: response.url(),
          routePath: mutationPath,
          requestMethod: response.request().method(),
        }), { timeout: requestTimeoutMs });
        const [response] = await Promise.all([
          actionResponse,
          mutationPage.getByRole("button", { name: "Probe Worker mutation channel" }).click({ timeout: requestTimeoutMs }),
        ]);
        return { status: response.status(), headers: response.headers() };
      },
    ],
  });
}

async function readProtectedResource(request, baseUrl, workerVersionId) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "get",
    url: new URL("/.well-known/oauth-protected-resource/mcp", baseUrl).toString(),
    label: "MCP protected-resource metadata response",
  });
  assert.equal(response.status(), 200, `protected-resource metadata failed with ${response.status()}`);
  const body = await responseJson(response, "MCP protected-resource metadata");
  assert.match(body.resource, /^https?:\/\/.+\/mcp$/);
  return body.resource;
}

async function assertAuthorizationServerMetadata(request, baseUrl, workerVersionId) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "get",
    url: new URL("/.well-known/oauth-authorization-server", baseUrl).toString(),
    label: "authorization-server metadata response",
  });
  assert.equal(response.status(), 200, `authorization-server metadata failed with ${response.status()}`);
  const body = await responseJson(response, "authorization-server metadata");
  assert.equal(body.issuer, new URL(baseUrl).origin);
  assert.equal(body.authorization_response_iss_parameter_supported, true);
  assert.equal(body.registration_endpoint, new URL("/oauth/register", baseUrl).toString());
  assert.equal(Object.hasOwn(body, "client_id_metadata_document_supported"), false);
}

async function screenshot(page, outDir, name) {
  await page.waitForTimeout(250);
  const path = join(outDir, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  return path;
}

async function responseJson(response, label) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not return JSON: ${text.slice(0, 200)}`);
  }
}

async function runWranglerD1(args) {
  const { stdout, stderr } = await execFileAsync("pnpm", args, {
    encoding: "utf8",
    env: buildD1CommandEnvironment(process.env),
    maxBuffer: 1024 * 1024 * 4,
  });
  return { stdout, stderr };
}

async function signInDisposableUser(page, { baseUrl, email, username, password, responseTracker, targetEnv }) {
  await runWranglerD1(buildDisposableUserInsertD1Args({ email, username, password }, { targetEnv }));
  const pageCheckpoint = responseTracker.checkpoint();
  await page.goto(new URL("/login", baseUrl).toString(), { waitUntil: "commit" });
  responseTracker.assertSince(pageCheckpoint, "login page load");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.locator('input[name="identifier"]:visible').fill(email);
  await page.locator('input[name="password"]:visible').fill(password);
  const submitCheckpoint = responseTracker.checkpoint();
  const loginResponse = page.waitForResponse((response) => isRouteActionResponse({
    baseUrl,
    responseUrl: response.url(),
    routePath: "/login",
    requestMethod: response.request().method(),
  }), { timeout: 20_000 });
  await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();
  await loginResponse;
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
  await page.waitForLoadState("domcontentloaded");
  responseTracker.assertSince(submitCheckpoint, "login submission");
}

async function registerClaudeClient(request, baseUrl, workerVersionId) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "post",
    url: new URL("/oauth/register", baseUrl).toString(),
    label: "OAuth dynamic registration response",
    options: {
      data: {
        client_name: "Claude",
        redirect_uris: [CLAUDE_MCP_REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: "web",
        scope: "kitchen:read kitchen:write",
      },
    },
  });
  assert.equal(response.status(), 201, `OAuth dynamic registration failed with ${response.status()}`);
  const body = await responseJson(response, "OAuth dynamic registration");
  assert.equal(body.client_name, "Claude");
  assert.equal(body.redirect_uris?.[0], CLAUDE_MCP_REDIRECT_URI);
  assert.equal(body.application_type, "web");
  assert.ok(body.client_id, "OAuth dynamic registration did not return client_id");
  return body.client_id;
}

async function approveConsent(page, { baseUrl, clientId, codeChallenge, resource, outDir, report, responseTracker }) {
  const authorizeUrl = new URL("/oauth/authorize", baseUrl);
  authorizeUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: CLAUDE_MCP_REDIRECT_URI,
    response_type: "code",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    scope: "kitchen:read kitchen:write",
    state: `mcp-canary-${Date.now().toString(36)}`,
    resource,
  }).toString();

  await page.setViewportSize({ width: 1440, height: 900 });
  const pageCheckpoint = responseTracker.checkpoint();
  await page.goto(authorizeUrl.toString(), { waitUntil: "commit" });
  responseTracker.assertSince(pageCheckpoint, "authorization page load");
  await expect(page.getByRole("heading", { name: /connect claude to spoonjoy/i })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/read recipes, cookbooks, and your shopping list/i)).toBeVisible();
  await expect(page.getByText(/add, edit, and remove kitchen data/i)).toBeVisible();
  const allow = page.getByRole("button", { name: /approve access/i });
  await expect(allow).toBeVisible();
  await expect(allow.locator("xpath=ancestor::form[1]")).toHaveAttribute("method", "post");
  await expect(allow.locator("xpath=ancestor::form[1]")).not.toHaveAttribute("data-discover", /.*/);

  const metrics = await page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    width: document.documentElement.scrollWidth,
    viewportHeight: window.innerHeight,
    viewportWidth: window.innerWidth,
  }));
  assert.ok(metrics.width <= metrics.viewportWidth, `Consent page has horizontal overflow: ${metrics.width} > ${metrics.viewportWidth}`);
  assert.ok(metrics.height <= metrics.viewportHeight + 4, `Consent page scrolls at desktop size: ${metrics.height} > ${metrics.viewportHeight}`);
  report.screenshots.push(await screenshot(page, outDir, "01-consent-desktop"));

  const callbackRequest = page.waitForRequest((request) => request.url().startsWith(CLAUDE_MCP_REDIRECT_URI), {
    timeout: 20_000,
  });
  const consentCheckpoint = responseTracker.checkpoint();
  const consentResponse = page.waitForResponse((response) => isRouteActionResponse({
    baseUrl,
    responseUrl: response.url(),
    routePath: "/oauth/authorize",
    requestMethod: response.request().method(),
  }), { timeout: 20_000 });
  const { callbackRequestValue } = await completeConsentSubmission({
    callbackRequest,
    consentResponse,
    submit: () => allow.click(),
  });
  responseTracker.assertSince(consentCheckpoint, "authorization consent submission");
  const callback = new URL(callbackRequestValue.url());
  assert.equal(callback.searchParams.get("state"), authorizeUrl.searchParams.get("state"));
  assert.equal(callback.searchParams.get("iss"), new URL(baseUrl).origin);
  const code = callback.searchParams.get("code");
  assert.ok(code, "Approve did not redirect back with an authorization code");
  return code;
}

async function exchangeCodeForTokens(request, { baseUrl, clientId, code, codeVerifier, workerVersionId }) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "post",
    url: new URL("/oauth/token", baseUrl).toString(),
    label: "authorization_code token exchange response",
    options: {
      form: {
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: CLAUDE_MCP_REDIRECT_URI,
        code,
        code_verifier: codeVerifier,
      },
    },
  });
  assert.equal(response.status(), 200, `authorization_code exchange failed with ${response.status()}`);
  const body = await responseJson(response, "authorization_code token exchange");
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.scope, "kitchen:read kitchen:write");
  assert.equal(body.expires_in, MCP_ACCESS_TOKEN_TTL_SECONDS);
  assert.match(body.access_token, /^sj_/);
  assert.match(body.refresh_token, /^ort_/);
  return { accessToken: body.access_token, refreshToken: body.refresh_token };
}

async function refreshTokens(request, { baseUrl, clientId, refreshToken, workerVersionId }) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "post",
    url: new URL("/oauth/token", baseUrl).toString(),
    label: "refresh_token exchange response",
    options: {
      form: {
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: refreshToken,
      },
    },
  });
  assert.equal(response.status(), 200, `refresh_token exchange failed with ${response.status()}`);
  const body = await responseJson(response, "refresh_token exchange");
  assert.equal(body.expires_in, MCP_ACCESS_TOKEN_TTL_SECONDS);
  assert.match(body.access_token, /^sj_/);
  assert.match(body.refresh_token, /^ort_/);
  assert.notEqual(body.refresh_token, refreshToken);
  return { accessToken: body.access_token, refreshToken: body.refresh_token };
}

async function expectRefreshReplayRejected(request, { baseUrl, clientId, refreshToken, workerVersionId }) {
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "post",
    url: new URL("/oauth/token", baseUrl).toString(),
    label: "refresh replay rejection response",
    options: {
      form: {
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: refreshToken,
      },
    },
  });
  assert.equal(response.status(), 400, `refresh replay should fail, got ${response.status()}`);
  const body = await responseJson(response, "refresh replay rejection");
  assert.equal(body.error, "invalid_grant");
}

async function mcpRpc(request, {
  baseUrl,
  accessToken,
  id,
  method,
  params,
  workerVersionId,
  modern = false,
  // Also return the Worker version that answered (workers/app.ts's X-Spoonjoy-Worker-Version header).
  withVersion = false,
}) {
  const requestParams = modern
    ? {
        ...(params ?? {}),
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MCP_MODERN_PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": MCP_CANARY_CLIENT_INFO,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }
    : params;
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "post",
    url: new URL("/mcp", baseUrl).toString(),
    label: `MCP ${method} response`,
    options: {
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${accessToken}`,
        ...(modern
          ? {
              "MCP-Protocol-Version": MCP_MODERN_PROTOCOL_VERSION,
              "Mcp-Method": method,
              ...(method === "tools/call" ? { "Mcp-Name": params.name } : {}),
            }
          : {}),
      },
      data: {
        jsonrpc: "2.0",
        id,
        method,
        ...(requestParams === undefined ? {} : { params: requestParams }),
      },
    },
  });
  assert.equal(response.status(), 200, `MCP ${method} failed with ${response.status()}`);
  const body = await responseJson(response, `MCP ${method}`);
  assert.equal(body.error, undefined);
  return withVersion ? { result: body.result, version: response.headers()["x-spoonjoy-worker-version"] ?? null } : body.result;
}

async function expectMcpReady(request, { baseUrl, accessToken, workerVersionId }) {
  const init = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: 1,
    method: "initialize",
    params: { protocolVersion: MCP_PROTOCOL_VERSION },
    workerVersionId,
  });
  assert.equal(init.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(init.serverInfo?.name, "spoonjoy");

  const tools = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: 2,
    method: "tools/list",
    workerVersionId,
  });
  const names = tools.tools.map((tool) => tool.name);
  assert.ok(names.includes("search_spoonjoy"), "MCP tools/list omitted search_spoonjoy");
  assert.ok(names.includes("get_shopping_list"), "MCP tools/list omitted get_shopping_list");

  const discovery = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: "modern-discover",
    method: "server/discover",
    workerVersionId,
    modern: true,
  });
  assert.equal(discovery.resultType, "complete");
  assert.deepEqual(discovery.supportedVersions, [MCP_MODERN_PROTOCOL_VERSION]);
  assert.equal(discovery.cacheScope, "public");
  assert.ok(discovery.ttlMs > 0, "Modern MCP discovery omitted a positive ttlMs");
  assert.deepEqual(discovery._meta?.["io.modelcontextprotocol/serverInfo"], {
    name: "spoonjoy",
    version: "1.0.0",
  });

  const modernTools = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: "modern-tools-list",
    method: "tools/list",
    workerVersionId,
    modern: true,
  });
  assert.equal(modernTools.resultType, "complete");
  assert.equal(modernTools.cacheScope, "private");
  assert.ok(modernTools.ttlMs > 0, "Modern MCP tools/list omitted a positive ttlMs");
  assert.deepEqual(modernTools._meta?.["io.modelcontextprotocol/serverInfo"], {
    name: "spoonjoy",
    version: "1.0.0",
  });
  const modernNames = modernTools.tools.map((tool) => tool.name);
  assert.ok(modernNames.includes("search_spoonjoy"), "Modern MCP tools/list omitted search_spoonjoy");
  assert.ok(modernNames.includes("get_shopping_list"), "Modern MCP tools/list omitted get_shopping_list");

  const modernCall = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: "modern-tools-call",
    method: "tools/call",
    params: { name: "get_shopping_list", arguments: {} },
    workerVersionId,
    modern: true,
  });
  assert.equal(modernCall.resultType, "complete");
  assert.equal(modernCall.isError, false);
  assert.ok(Array.isArray(modernCall.content), "Modern MCP tools/call omitted content");
  assert.deepEqual(modernCall._meta?.["io.modelcontextprotocol/serverInfo"], {
    name: "spoonjoy",
    version: "1.0.0",
  });
  assert.deepEqual([...modernNames].sort(), [...names].sort(), "Modern and legacy MCP tools/list name different tools");
}

// Every tool the Worker lists, against what the commit it was built from declares (deployedMcpToolNames), so a deploy
// that drops a tool, or serves one no commit declares, fails here. /api/v1/health's deploy tag names the Worker's commit. Unpinned
// (the scheduled run), the list and the commit must come from the same Worker version: a promotion between the two
// requests leaves the inventory unverified rather than comparing one version's tools with another's commit.
async function expectDeclaredToolInventory(request, { baseUrl, accessToken, workerVersionId, checkoutCommit }) {
  const listed = await mcpRpc(request, {
    baseUrl,
    accessToken,
    id: "inventory-tools-list",
    method: "tools/list",
    workerVersionId,
    withVersion: true,
  });
  const liveNames = listed.result.tools.map((tool) => tool.name);
  const response = await spoonjoyRequest(request, {
    baseUrl,
    workerVersionId,
    method: "get",
    url: new URL("/api/v1/health", baseUrl).toString(),
    label: "API health response",
  });
  assert.equal(response.status(), 200, `API health failed with ${response.status()}`);
  const health = (await responseJson(response, "API health")).data ?? {};
  const healthVersion = health.deployment?.id ?? null;
  const inventory = listed.version !== null && listed.version === healthVersion
    ? await deployedMcpToolNames({
      sourceSha: deployedSourceCommit(health),
      checkoutCommit,
      readCheckoutInventory: () => readFileSync("actions/generated/mcp.json", "utf8"),
      fetchText: async (url) => {
        const answer = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
        return answer.text();
      },
    })
    : { status: "unverified", reason: `tools/list came from Worker version ${listed.version} and /api/v1/health from ${healthVersion}` };
  if (inventory.status === "verified") {
    const drift = mcpToolInventoryDrift(liveNames, inventory.names);
    assert.deepEqual(drift, { missing: [], unexpected: [] }, `MCP tools/list differs from what ${inventory.sourceSha} declares in actions/generated/mcp.json: ${JSON.stringify(drift)}`);
  } else {
    console.warn(`MCP tool inventory unverified: ${inventory.reason}`);
  }
  return { status: inventory.status, sourceSha: inventory.sourceSha, source: inventory.source, reason: inventory.reason, workerVersion: listed.version, tools: liveNames.length };
}

async function lookupCanaryUserId(email, { targetEnv }) {
  const { stdout } = await runWranglerD1(buildMcpCanaryUserLookupD1Args(email, { targetEnv }));
  const rows = parseD1RowsOutput(stdout);
  const userId = rows[0]?.id;
  assert.ok(userId, `Could not find disposable canary user ${email} in ${targetEnv} D1`);
  return userId;
}

async function verifyLegacyClaudePromotion(request, input) {
  const legacyRefreshToken = randomToken("ort_");
  const legacyRefreshId = `mcp_canary_${input.stamp}`;
  const connectionKey = `mcp_canary_connection_${input.stamp}`;
  const userId = await lookupCanaryUserId(input.email, { targetEnv: input.targetEnv });
  input.report.legacyProbe = {
    userId,
    connectionKey,
    insertedRefreshId: legacyRefreshId,
    resource: input.resource,
  };

  await runWranglerD1(buildMcpCanaryLegacyRefreshInsertD1Args({
    id: legacyRefreshId,
    tokenHash: sha256Hex(legacyRefreshToken),
    userId,
    clientId: input.clientId,
    scope: "kitchen:read kitchen:write",
    connectionKey,
  }, { targetEnv: input.targetEnv }));

  const promoted = await refreshTokens(request, {
    baseUrl: input.baseUrl,
    clientId: input.clientId,
    refreshToken: legacyRefreshToken,
    workerVersionId: input.workerVersionId,
  });
  await expectMcpReady(request, {
    baseUrl: input.baseUrl,
    accessToken: promoted.accessToken,
    workerVersionId: input.workerVersionId,
  });

  const { stdout } = await runWranglerD1(buildMcpCanaryConnectionResourceD1Args({
    userId,
    clientId: input.clientId,
    connectionKey,
  }, { targetEnv: input.targetEnv }));
  const rows = parseD1RowsOutput(stdout);
  assert.equal(rows[0]?.resource, input.resource);
  input.report.legacyProbe.promotedResource = rows[0]?.resource;
  return connectionKey;
}

async function cleanupCanary({ email, clientId, connectionKey, targetEnv }) {
  const cleanup = await runWranglerD1(buildMcpCanaryCleanupD1Args({ email, clientId, connectionKey }, { targetEnv }));
  const verify = await runWranglerD1(buildUserCountD1Args(email, { targetEnv }));
  const remaining = parseD1CountOutput(verify.stdout);
  return { target: `${targetEnv} D1`, remaining, stdout: cleanup.stdout, stderr: cleanup.stderr };
}

// One complete run of the canary with its own disposable account, client and browser.
async function runCanaryAttempt({ baseUrl, includeLegacyDbProbe, outDir, shouldCleanup, target, targetEnv, workerVersionId }) {
  const stamp = Date.now().toString(36);
  const email = `codex-mcp-canary-${stamp}@example.com`;
  const username = `codex_mcp_${stamp}`;
  const password = `Mcp-Canary-${stamp}-1234`;
  let resource = mcpResourceForTarget({ baseUrl, targetEnv });
  const git = readGitMetadata();
  const report = {
    schemaVersion: 1,
    baseUrl,
    generatedAt: new Date().toISOString(),
    targetEnv,
    environment: {
      targetEnv: target.targetEnv,
      baseUrl: target.baseUrl,
      d1Target: target.d1Target,
      r2Target: target.r2Target,
      destructiveScope: target.destructiveScope,
    },
    git,
    email,
    username,
    redirectUri: CLAUDE_MCP_REDIRECT_URI,
    resource,
    workerVersionId,
    screenshots: [],
    checks: [],
    cleanup: null,
    legacyProbe: includeLegacyDbProbe ? null : { skipped: true, reason: "--skip-legacy-db-probe" },
    otherVersionAnswers,
  };
  let browser;
  let context;
  let pageRouting;
  let mutationPageRouting;
  let responseTracker;
  let clientId = null;
  let connectionKey = `mcp_canary_connection_${stamp}`;
  let canaryMutationStarted = false;
  let failure = null;

  const check = async (name, fn) => {
    const startedAt = Date.now();
    await fn();
    report.checks.push({ name, elapsedMs: Date.now() - startedAt });
  };

  try {
    browser = await chromium.launch({
      headless: true,
      env: buildBrowserEnvironment(process.env),
    });
    context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const mutationPage = await context.newPage();
    const claudeCallback = new URL(CLAUDE_MCP_REDIRECT_URI);
    pageRouting = await installWorkerVersionBrowserRouting(page, {
      baseUrl,
      workerVersionId,
      interceptRequest: async (request) => {
        const requestUrl = new URL(request.url);
        if (requestUrl.origin !== claudeCallback.origin || requestUrl.pathname !== claudeCallback.pathname) return null;
        return {
          status: 200,
          headers: { "Content-Type": "text/html" },
          body: "<!doctype html><title>Claude callback intercepted by Spoonjoy canary</title>",
        };
      },
    });
    mutationPageRouting = await installWorkerVersionBrowserRouting(mutationPage, {
      baseUrl,
      workerVersionId,
      interceptRequest: async () => null,
    });
    const verifier = randomToken("");
    const challenge = sha256Base64Url(verifier);

    await check("candidate Worker override readiness", async () => {
      report.workerVersionReadiness = await waitForCandidateWorker(page, mutationPage, page.request, { baseUrl, workerVersionId });
    });

    responseTracker = createWorkerVersionResponseTracker({ baseUrl, workerVersionId });
    context.on("response", (response) => {
      const request = response.request();
      const url = new URL(response.url());
      responseTracker.record({
        url: response.url(),
        headers: response.headers(),
        label: `${request.method()} ${url.pathname}`,
      });
    });

    // Recovery evidence is checked by this name (MCP_CANARY_REQUIRED_CHECK_NAMES).
    await check("signup disposable user", async () => {
      canaryMutationStarted = true;
      await signInDisposableUser(page, { baseUrl, email, username, password, responseTracker, targetEnv });
      report.screenshots.push(await screenshot(page, outDir, "00-after-sign-in"));
    });

    await check("protected-resource metadata", async () => {
      await assertAuthorizationServerMetadata(page.request, baseUrl, workerVersionId);
      resource = await readProtectedResource(page.request, baseUrl, workerVersionId);
      report.resource = resource;
    });

    await check("dynamic client registration", async () => {
      clientId = await registerClaudeClient(page.request, baseUrl, workerVersionId).catch(async (error) => {
        // The live version registered the client, so the clean-up has to know it.
        if (error instanceof OtherWorkerVersionError) {
          clientId = (await error.response.json().catch(() => null))?.client_id ?? null;
        }
        throw error;
      });
      report.clientId = clientId;
    });

    let code = null;
    await check("authorize consent UI and approve redirect", async () => {
      code = await approveConsent(page, {
        baseUrl,
        clientId,
        codeChallenge: challenge,
        resource,
        outDir,
        report,
        responseTracker,
      });
    });

    let firstTokens;
    await check("authorization_code token exchange", async () => {
      firstTokens = await exchangeCodeForTokens(page.request, {
        baseUrl,
        clientId,
        code,
        codeVerifier: verifier,
        workerVersionId,
      });
    });

    await check("mcp initialize and tools/list with issued access token", async () => {
      await expectMcpReady(page.request, { baseUrl, accessToken: firstTokens.accessToken, workerVersionId });
      report.mcpToolInventory = await expectDeclaredToolInventory(page.request, {
        baseUrl,
        accessToken: firstTokens.accessToken,
        workerVersionId,
        checkoutCommit: git.commit,
      });
    });

    let rotatedTokens;
    await check("refresh rotation and replay rejection", async () => {
      const successor = await refreshTokens(page.request, {
        baseUrl,
        clientId,
        refreshToken: firstTokens.refreshToken,
        workerVersionId,
      });
      // An unused successor is recoverable after a lost response. Rotate it so rejection cannot race the deferred access-use write.
      await expectMcpReady(page.request, { baseUrl, accessToken: successor.accessToken, workerVersionId });
      rotatedTokens = await refreshTokens(page.request, {
        baseUrl,
        clientId,
        refreshToken: successor.refreshToken,
        workerVersionId,
      });
      await expectRefreshReplayRejected(page.request, {
        baseUrl,
        clientId,
        refreshToken: firstTokens.refreshToken,
        workerVersionId,
      });
    });

    await check("mcp initialize and tools/list with refreshed access token", async () => {
      await expectMcpReady(page.request, { baseUrl, accessToken: rotatedTokens.accessToken, workerVersionId });
    });

    if (includeLegacyDbProbe) {
      await check("legacy Claude refresh token promotion", async () => {
        connectionKey = await verifyLegacyClaudePromotion(page.request, {
          baseUrl,
          clientId,
          email,
          report,
          resource,
          stamp,
          targetEnv,
          workerVersionId,
        });
      });
    }
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => null);
    pageRouting.assertHealthy();
    mutationPageRouting.assertHealthy();
    responseTracker.assertAll("complete browser flow");
  } catch (error) {
    failure = error;
    report.failure = error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) };
  } finally {
    await context?.close().catch(() => null);
    await browser?.close().catch(() => null);

    if (shouldCleanup && canaryMutationStarted) {
      try {
        report.cleanup = await cleanupCanary({ email, clientId, connectionKey, targetEnv });
      } catch (error) {
        report.cleanup = { error: error instanceof Error ? error.message : String(error) };
      }
    } else if (!shouldCleanup) {
      report.cleanup = { skipped: true, reason: "--keep-smoke-data" };
    } else {
      report.cleanup = { skipped: true, reason: "candidate Worker was not ready; no canary mutation started" };
    }
  }

  return { report, failure };
}

async function main() {
  const options = parseMcpCanaryArgs();
  const { outDir, shouldCleanup } = options;
  mkdirSync(outDir, { recursive: true });
  const { report, failure } = await runCanaryAttempts({
    runAttempt: () => runCanaryAttempt(options),
    onRestart: (restart) => console.log(canaryRestartLine(restart)),
  });
  writeFileSync(join(outDir, "mcp-oauth-canary-results.json"), serializeSanitizedMcpCanaryReport(report));

  if (failure) {
    console.error(`MCP OAuth canary failed: ${failure instanceof Error ? failure.message : String(failure)}`);
    process.exitCode = 1;
    return;
  }
  if (shouldCleanup && report.cleanup?.error) {
    console.error(`MCP OAuth canary passed, but cleanup failed: ${report.cleanup.error}`);
    process.exitCode = 1;
    return;
  }
  if (shouldCleanup && report.cleanup?.remaining !== 0) {
    console.error(`MCP OAuth canary passed, but cleanup left ${report.cleanup?.remaining} disposable user(s).`);
    process.exitCode = 1;
    return;
  }

  console.log(join(outDir, "mcp-oauth-canary-results.json"));
}

await main();
