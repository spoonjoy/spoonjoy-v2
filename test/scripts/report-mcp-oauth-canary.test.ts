import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

import { manageIssue } from "../../scripts/report-mcp-oauth-canary.mjs";

const sourceSha = "a".repeat(40);
const workerVersionId = "22222222-2222-4222-8222-222222222222";
const checkNames = [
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
];
const dirs: string[] = [];

function runReporter(outDir: string, extraArgs: string[] = [], cwd = process.cwd()) {
  return spawnSync(process.execPath, [
    "scripts/report-mcp-oauth-canary.mjs",
    "--artifact-dir", outDir,
    "--require-release-evidence",
    ...extraArgs,
  ], { cwd, encoding: "utf8", env: { ...process.env, NODE_PATH: "" } });
}

function writeRelease(outDir: string) {
  writeFileSync(path.join(outDir, "production-release.json"), JSON.stringify({
    status: "promoted",
    phase: "complete",
    sourceSha,
    candidateVersionId: workerVersionId,
  }));
}

function writeValidCanary(outDir: string, overrides: Record<string, unknown> = {}) {
  writeFileSync(path.join(outDir, "mcp-oauth-canary-results.json"), JSON.stringify({
    schemaVersion: 1,
    git: { branch: "main", commit: sourceSha },
    workerVersionId,
    targetEnv: "production",
    baseUrl: "https://spoonjoy.app",
    resource: "https://spoonjoy.app/mcp",
    checks: checkNames.map((name) => ({ name, elapsedMs: 1 })),
    cleanup: { target: "production D1", remaining: 0 },
    legacyProbe: { promotedResource: "https://spoonjoy.app/mcp" },
    ...overrides,
  }));
}

async function runManageIssueScenario(
  status: string,
  canRecover: boolean,
  options: { finishedAt?: string | null; createdAt?: string; comments?: Array<Record<string, unknown>> } = {},
) {
  const calls: Array<Record<string, unknown>> = [];
  await manageIssue({
    report: { checks: [], cleanup: {}, finishedAt: options.finishedAt === undefined ? "2026-12-28T20:00:00Z" : options.finishedAt },
    status,
    canRecover,
    workflowRunUrl: "",
    artifactUrl: "",
    token: "test-token",
    repository: "owner/repo",
    request: async (input: Record<string, unknown>) => {
      calls.push(input);
      if (input.method === "GET" && String(input.path).includes("/comments?")) return options.comments ?? [];
      if (input.method === "GET") return [{ number: 12, title: "MCP OAuth canary failing", created_at: options.createdAt ?? "2026-12-28T19:39:15Z" }];
      return {};
    },
  });
  return calls;
}

describe("MCP OAuth canary reporter", () => {
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("serializes both workflow reporters without replacing pending jobs", () => {
    const canary = parseDocument(readFileSync(".github/workflows/mcp-oauth-canary.yml", "utf8")).toJS();
    const deploy = parseDocument(readFileSync(".github/workflows/production-deploy.yml", "utf8")).toJS();
    expect(canary.jobs.canary.concurrency).toEqual({ group: "mcp-oauth-canary-issue", queue: "max" });
    expect(deploy.jobs["report-canary"].concurrency).toEqual(canary.jobs.canary.concurrency);
  });

  it("reports success only for canary evidence bound to the promoted release", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir);

    const result = runReporter(outDir);

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain("Status: **success**");
  });

  // Production Deploy's report-canary job checks out the repository and installs nothing, so an npm
  // package anywhere in what the reporter loads stops it. This repository's node_modules hides that.
  it("runs from a checkout with no packages installed", () => {
    const checkout = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-checkout-"));
    dirs.push(checkout);
    cpSync("scripts", path.join(checkout, "scripts"), { recursive: true });
    const outDir = path.join(checkout, "mcp-oauth-canary-artifacts");
    mkdirSync(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir);

    const result = runReporter(outDir, [], checkout);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain("Status: **success**");
  });

  // Production Deploy run 52469246484: the canary timed out signing in, the release rolled back, and the issue named
  // only the rollback, not the timeout that caused it.
  it.each([
    ["the canary's own failure", 'page.waitForResponse: Timeout 20000ms exceeded while waiting for event "response"'],
    ["the release's failure when the canary has none", undefined],
  ])("reports %s when the release was not promoted", (_label, canaryFailure) => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeFileSync(path.join(outDir, "production-release.json"), JSON.stringify({
      status: "rolled_back",
      phase: "canary",
      sourceSha,
      candidateVersionId: workerVersionId,
    }));
    writeValidCanary(outDir, canaryFailure === undefined ? {} : {
      checks: [{ name: checkNames[0], elapsedMs: 1 }],
      failure: { message: canaryFailure },
    });

    const result = runReporter(outDir);

    expect(result.status).toBe(1);
    const expected = canaryFailure ?? "Production release did not prove a promoted complete deployment.";
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain(`## Failure\n${expected}\n`);
    expect(JSON.parse(readFileSync(path.join(outDir, "mcp-oauth-canary-results.json"), "utf8")).failure.message).toBe(expected);
  });

  it.each([
    ["missing", undefined],
    ["malformed", "{"],
    ["incomplete", JSON.stringify({ schemaVersion: 1, checks: [] })],
  ])("fails closed for %s canary evidence", (_label, contents) => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    if (contents !== undefined) writeFileSync(path.join(outDir, "mcp-oauth-canary-results.json"), contents);

    const result = runReporter(outDir);

    expect(result.status).toBe(1);
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain("Status: **failure**");
  });

  it("does not report recovery when any uploaded artifact leaks a credential", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir);
    writeFileSync(path.join(outDir, "debug.log"), `Authorization: Bearer sj_${"x".repeat(40)}`);

    const result = runReporter(outDir);

    expect(result.status).toBe(1);
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain("Status: **failure**");
  });

  it("does not manage recovery without release-evidence validation", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir);

    const result = spawnSync(process.execPath, [
      "scripts/report-mcp-oauth-canary.mjs",
      "--artifact-dir", outDir,
      "--manage-issue",
    ], { cwd: process.cwd(), encoding: "utf8" });

    expect(result.status).toBe(0);
  });

  it.each([
    ["missing", undefined],
    ["malformed", "{"],
    ["not promoted", JSON.stringify({ status: "forward_repair_required", phase: "canary", sourceSha, candidateVersionId: workerVersionId })],
    ["not complete", JSON.stringify({ status: "promoted", phase: "artifact", sourceSha, candidateVersionId: workerVersionId })],
  ])("fails closed for %s production release evidence", (_label, releaseContents) => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeValidCanary(outDir);
    if (releaseContents !== undefined) writeFileSync(path.join(outDir, "production-release.json"), releaseContents);

    const result = runReporter(outDir);

    expect(result.status).toBe(1);
  });

  it.each([
    ["source", { git: { branch: "main", commit: "b".repeat(40) } }],
    ["worker", { workerVersionId: "33333333-3333-4333-8333-333333333333" }],
  ])("fails closed for a mismatched %s identity", (_label, overrides) => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir, overrides);

    expect(runReporter(outDir).status).toBe(1);
  });

  it("scans the raw canary result before rewriting a sanitized report", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "spoonjoy-canary-report-"));
    dirs.push(outDir);
    writeRelease(outDir);
    writeValidCanary(outDir, { diagnostic: `Authorization: Bearer sj_${"x".repeat(40)}` });

    const result = runReporter(outDir);

    expect(result.status).toBe(1);
    expect(readFileSync(path.join(outDir, "mcp-oauth-canary-summary.md"), "utf8")).toContain("Status: **failure**");
  });

  it("closes only for validated recovery and never for invalid or unbound success", async () => {
    const invalid = await runManageIssueScenario("failure", true);
    const unbound = await runManageIssueScenario("success", false);
    const valid = await runManageIssueScenario("success", true);

    expect(invalid).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
    expect(invalid).toContainEqual(expect.objectContaining({
      method: "POST",
      path: "/repos/owner/repo/issues/12/comments",
    }));
    expect(unbound).toEqual([]);
    const recoveryCommentIndex = valid.findIndex((call) =>
      call.method === "POST" && call.path === "/repos/owner/repo/issues/12/comments"
      && String((call.body as { body?: string } | undefined)?.body).startsWith("Recovered."));
    const closeIndex = valid.findIndex((call) => call.method === "PATCH");
    expect(recoveryCommentIndex).toBeGreaterThanOrEqual(0);
    expect(closeIndex).toBeGreaterThan(recoveryCommentIndex);
  });

  it.each(["success", "failure"])("does not apply an older %s result to an open failure", async (status) => {
    const calls = await runManageIssueScenario(status, true, { finishedAt: "2026-12-28T19:18:33Z" });

    expect(calls).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
    const comment = calls.find((call) => call.method === "POST" && String(call.path).endsWith("/comments"));
    expect((comment?.body as { body: string } | undefined)?.body).toContain("Canary result not applied");
    expect((comment?.body as { body: string } | undefined)?.body).not.toContain("## Current Status");
  });

  it.each(["2026-12-28T19:45:00Z", "invalid", "", null])("fails closed when result timing is equal to a failure or invalid: %s", async (finishedAt) => {
    const calls = await runManageIssueScenario("success", true, {
      finishedAt,
      comments: [{ body: "## Current Status\nStatus: **failure**", created_at: "2026-12-28T19:45:00Z" }],
    });
    expect(calls).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
  });

  it("uses the last failure update but ignores unrelated comments", async () => {
    const comments = [
      { body: "## Current Status\nStatus: **failure**", created_at: "2026-12-28T19:41:00Z", updated_at: "2026-12-28T19:45:00Z" },
      { body: "A human note", created_at: "2026-12-28T19:59:00Z", updated_at: "2026-12-28T19:59:00Z" },
    ];
    const older = await runManageIssueScenario("failure", true, { finishedAt: "2026-12-28T19:44:00Z", comments });
    const newer = await runManageIssueScenario("success", true, { finishedAt: "2026-12-28T19:46:00Z", comments });
    expect((older.find((call) => String(call.path).endsWith("/comments"))?.body as { body: string } | undefined)?.body).toContain("not applied");
    expect(newer).toContainEqual(expect.objectContaining({ method: "PATCH" }));
  });

  it("fails closed when the issue or failure update has no valid timestamp", async () => {
    const noIssueTime = await runManageIssueScenario("success", true, { createdAt: "invalid" });
    const noCommentTime = await runManageIssueScenario("success", true, {
      comments: [{ body: "## Current Status\nStatus: **failure**" }],
    });
    expect(noIssueTime).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
    expect(noCommentTime).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
  });

  it("checks all pages of failure comments", async () => {
    const calls: Array<Record<string, unknown>> = [];
    await manageIssue({
      report: { checks: [], finishedAt: "2026-12-28T19:44:00Z" },
      status: "success",
      canRecover: true,
      workflowRunUrl: "",
      artifactUrl: "",
      token: "test-token",
      repository: "owner/repo",
      request: async (input: Record<string, unknown>) => {
        calls.push(input);
        const path = String(input.path);
        if (path.endsWith("&page=1")) return Array.from({ length: 100 }, () => ({ body: "note" }));
        if (path.endsWith("&page=2")) return [{ body: "## Current Status\nStatus: **failure**", created_at: "2026-12-28T19:45:00Z" }];
        if (input.method === "GET") return [{ number: 12, title: "MCP OAuth canary failing", created_at: "2026-12-28T19:39:15Z" }];
        return {};
      },
    });
    expect(calls).toContainEqual(expect.objectContaining({ path: "/repos/owner/repo/issues/12/comments?per_page=100&page=2" }));
    expect(calls).not.toContainEqual(expect.objectContaining({ method: "PATCH" }));
  });
});
