import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { WORKFLOW_CRONS } from "../../workers/uptime-monitor/checks";

type Workflow = {
  on: { workflow_run: { workflows: string[] }; schedule: unknown[] };
  permissions: Record<string, string>;
  jobs: { report: { steps: Array<{ run: string; uses?: string }> } };
};

const workflow = parseDocument(readFileSync(".github/workflows/hourly-checks-alarm.yml", "utf8")).toJS() as Workflow;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z");

/** GitHub's list of a check's started runs, newest first: the Worker's last one, after any started by hand. */
const runs = (byWorker: string, byHand = "") =>
  JSON.stringify({
    workflow_runs: [
      ...(byHand ? [{ created_at: byHand, display_title: "MCP OAuth Canary" }] : []),
      ...(byWorker ? [{ created_at: byWorker, display_title: "MCP OAuth Canary (uptime monitor)" }] : []),
    ],
  });

/** Runs the step with a fake gh, and returns what it changed on the issue. */
function runReport({ canary, audit, byHand, openIssue = "", refused = false }: { canary: string; audit: string; byHand?: string; openIssue?: string; refused?: boolean }) {
  const bin = mkdtempSync(path.join(tmpdir(), "hourly-checks-alarm-"));
  const log = path.join(bin, "gh.log");
  writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash
case "$1 $2" in
  *mcp-oauth-canary.yml/runs?event=workflow_dispatch*) [ -z "$REFUSED" ] || exit 1; printf '%s' "$CANARY" | jq -r "$4" ;;
  *mcp-oauth-d1-audit.yml/runs?event=workflow_dispatch*) printf '%s' "$AUDIT" | jq -r "$4" ;;
  "issue list") printf '%s' "$OPEN_ISSUE" ;;
  issue*) printf '%s\\n' "$*" >> "${log}" ;;
esac
`,
  );
  chmodSync(path.join(bin, "gh"), 0o755);
  writeFileSync(log, "");
  let failed = false;
  try {
    execFileSync("bash", ["-e", "-c", workflow.jobs.report.steps[0].run], {
      env: { PATH: `${bin}:${process.env.PATH}`, GH_REPO: "spoonjoy/spoonjoy-v2", CANARY: runs(canary, byHand), AUDIT: runs(audit), OPEN_ISSUE: openIssue, REFUSED: refused ? "1" : "" },
    });
  } catch {
    failed = true;
  }
  return { failed, changes: readFileSync(log, "utf8").trim() };
}

describe("Hourly Checks alarm", () => {
  it("watches every workflow the Worker starts, from triggers the Worker isn't needed for", () => {
    const { run } = workflow.jobs.report.steps[0];
    expect(run.match(/for workflow in (.*); do/)?.[1].split(" ")).toEqual(Object.values(WORKFLOW_CRONS));
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.on.workflow_run.workflows).toContain("Production Deploy");
    for (const file of Object.values(WORKFLOW_CRONS)) {
      expect(readFileSync(`.github/workflows/${file}`, "utf8")).toContain("${{ inputs.started_by == 'uptime-monitor' && ' (uptime monitor)' || '' }}");
    }
    expect(workflow.permissions).toEqual({ actions: "read", issues: "write" });
  });

  it("opens an issue naming only the check that stopped, and when it last started", () => {
    const canary = hoursAgo(4);
    const { changes } = runReport({ canary, audit: hoursAgo(1) });
    expect(changes).toMatch(/^issue create --title Hourly production checks have stopped starting --label hourly-check-missing/);
    expect(changes).toContain(`- \`mcp-oauth-canary.yml\`: last started by it ${canary}`);
    expect(changes).not.toContain("mcp-oauth-d1-audit.yml");
  });

  it("brings the open issue up to date instead of opening another", () => {
    const { changes } = runReport({ canary: "", audit: hoursAgo(5), openIssue: "42" });
    expect(changes).toMatch(/^issue edit 42 --body/);
    expect(changes).toContain("`mcp-oauth-canary.yml`: last started by it not in the last 50 runs");
    expect(changes).toContain("`mcp-oauth-d1-audit.yml`");
  });

  it("closes the issue once both start again, and says nothing while they do", () => {
    const recent = { canary: hoursAgo(2.5), audit: hoursAgo(0) };
    expect(runReport({ ...recent, openIssue: "42" }).changes).toMatch(/^issue close 42 --reason completed/);
    expect(runReport(recent).changes).toBe("");
  });

  it("keeps the issue open when the only recent run was started by hand", () => {
    const { changes } = runReport({ canary: hoursAgo(5), byHand: hoursAgo(0.5), audit: hoursAgo(1), openIssue: "42" });
    expect(changes).toMatch(/^issue edit 42 --body/);
  });

  it("fails, and leaves the issue alone, when GitHub can't say what ran", () => {
    expect(runReport({ canary: "", audit: hoursAgo(1), openIssue: "42", refused: true })).toEqual({ failed: true, changes: "" });
  });
});
