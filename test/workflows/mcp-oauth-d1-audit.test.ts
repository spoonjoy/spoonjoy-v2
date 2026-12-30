import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

type Step = { name: string; id?: string; if?: string; run: string };
type Job = { if?: string; outputs?: Record<string, string>; steps: Step[] };
type Workflow = { jobs: Record<string, Job> };

const results = "mcp-oauth-d1-audit-artifacts/mcp-oauth-d1-audit-results.json";
const load = (file: string) => parseDocument(readFileSync(file, "utf8")).toJS() as Workflow;
const audit = load(".github/workflows/mcp-oauth-d1-audit.yml");
const alarm = load(".github/workflows/hourly-checks-alarm.yml");
const step = (job: Job, name: string) => job.steps.find((item) => item.name === name)!;

function run(script: string, gh: string, env: Record<string, string> = {}, tools: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "audit-workflow-"));
  try {
    const bin = path.join(dir, "bin");
    execFileSync("mkdir", [bin]);
    for (const [name, body] of Object.entries({ gh, sleep: "exit 0", ...tools })) {
      writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    }
    const output = path.join(dir, "output");
    const summary = path.join(dir, "summary");
    const log = path.join(dir, "log");
    for (const file of [output, summary, log]) writeFileSync(file, "");
    const result = spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: "owner/repo", GH_REPO: "owner/repo", LOG: log, ...env },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8"), log: readFileSync(log, "utf8"), kept: existsSync(path.join(dir, results)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("MCP OAuth D1 audit workflow", () => {
  const job = audit.jobs.audit;
  const read = step(job, "Audit production while no deploy or canary is running");
  const tools = {
    node: 'echo "backfill" >> "$LOG"; exit "${BACKFILL_EXIT:-0}"',
    pnpm: `echo "audit" >> "$LOG"
mkdir -p mcp-oauth-d1-audit-artifacts
echo '{}' > ${results}
echo "invariants" > mcp-oauth-d1-audit-artifacts/mcp-oauth-d1-audit-summary.md
[ -z "$GITHUB_STEP_SUMMARY" ] || echo "published early" >> "$GITHUB_STEP_SUMMARY"
exit "\${AUDIT_EXIT:-0}"`,
  };
  // Each check asks about two workflows. STATUSES has one word per check, and its last word repeats.
  const gh = `
calls=$(cat calls 2>/dev/null || echo 0)
echo $((calls + 1)) > calls
set -- $STATUSES
check=$((calls / 2))
[ "$check" -lt "$#" ] || check=$(($# - 1))
shift "$check"
[ "$1" != refuse ] || { echo unavailable >&2; exit 1; }
printf 'completed\\n%s\\n' "$1"`;
  const auditWhile = (statuses: string, env: Record<string, string> = {}) => run(read.run, gh, { STATUSES: statuses, APPLY: "false", ...env }, tools);

  it.each(["completed", "queued", "waiting", "pending", "requested"])("reads production once while other runs are only %s", (status) => {
    const result = auditWhile(status);
    expect(result.status).toBe(0);
    expect(result.output).toBe("ready=true\n");
    expect(result.log).toBe("backfill\naudit\n");
    expect(result.summary).toBe("invariants\n");
    expect(result.kept).toBe(true);
  });

  it("skips visibly, without reading, while a run stays in progress", () => {
    const result = auditWhile("in_progress");
    expect(result.status).toBe(0);
    expect(result.output).toBe("ready=false\n");
    expect(result.log).toBe("");
    expect(result.stdout).toContain("::notice title=Audit skipped::");
    expect(result.summary).toContain("no audit results and no backfill was applied");
  });

  it("discards a read that a run started during, failed or not, and reads again when it ends", () => {
    for (const env of [{}, { AUDIT_EXIT: "1" }]) {
      const result = auditWhile("queued in_progress in_progress completed", env);
      expect(result.log).toBe("backfill\naudit\nbackfill\naudit\n");
      expect(result.summary).toBe("invariants\n");
      expect(result.output).toBe("ready=true\n");
    }
    const skipped = auditWhile("queued in_progress");
    expect(skipped.output).toBe("ready=false\n");
    expect(skipped.kept).toBe(false);
  });

  it("still fails when the audit or the dry run fails", () => {
    const invariants = auditWhile("queued", { AUDIT_EXIT: "1" });
    expect(invariants.status).toBe(1);
    expect(invariants.kept).toBe(true);
    const dryRun = auditWhile("queued", { BACKFILL_EXIT: "3" });
    expect(dryRun.status).toBe(3);
    expect(dryRun.log).toBe("backfill\n");
  });

  it("fails without keeping results when GitHub cannot report status, before or after the read", () => {
    for (const statuses of ["refuse", "queued refuse"]) {
      const result = auditWhile(statuses);
      expect(result.status).not.toBe(0);
      expect(result.output).toBe("");
      expect(result.summary).toBe("");
      expect(result.kept).toBe(false);
    }
  });

  it.each(["queued", "waiting", "pending", "requested", "in_progress"])("keeps the protected apply waiting for a %s run", (status) => {
    const result = auditWhile(status, { APPLY: "true" });
    expect(result.output).toBe("ready=false\n");
    expect(result.log).toBe("");
  });

  it("applies nothing after a skip", () => {
    expect(read).toMatchObject({ env: { APPLY: "${{ inputs.apply_oauth_grant_backfill || false }}" } });
    expect(job.outputs?.ready).toContain("steps.audit.outputs.ready");
    expect(audit.jobs.apply.if).toContain("needs.audit.outputs.ready == 'true'");
  });

  it("checks the results file even after failure and gates the issue and upload on it", () => {
    const probe = step(job, "Check for audit results");
    expect(probe.if).toContain("!cancelled()");
    expect(run(probe.run, "").output).toBe("");
    const present = run(`mkdir mcp-oauth-d1-audit-artifacts; touch mcp-oauth-d1-audit-artifacts/mcp-oauth-d1-audit-results.json\n${probe.run}`, "");
    expect(present.output).toBe("written=true\n");
    for (const name of ["Open an issue when a connector's token refresh was refused", "Upload MCP OAuth D1 audit artifacts"]) {
      expect(step(job, name).if).toContain("steps.results.outputs.written == 'true'");
    }
  });
});

describe("D1 audit freshness alarm", () => {
  const script = alarm.jobs["audit-freshness"].steps[0].run;
  const gh = `
case "$*" in
  *actions/workflows/*/runs*) [ "$REFUSE" != runs ] || exit 1; printf '%s' "$RUNS" ;;
  *actions/runs/*/artifacts*) [ "$REFUSE" != artifacts ] || exit 1; printf '%s' "$ARTIFACTS" ;;
  "issue list"*) printf '%s' "$ISSUE" ;;
  issue*) printf '%s\\n' "$*" >> "$LOG" ;;
esac`;
  const runs = JSON.stringify([{ workflow_runs: [{ id: 1, status: "completed" }] }]);
  const artifacts = (items: unknown[]) => JSON.stringify([{ artifacts: items }]);
  const evidence = { name: "mcp-oauth-d1-audit-artifacts", expired: false };
  const check = (vars: Record<string, string>) => run(script, gh, { RUNS: runs, ARTIFACTS: artifacts([]), ISSUE: "", REFUSE: "", ...vars });

  it("opens or updates an issue when recent runs have no results", () => {
    expect(check({}).log).toContain("issue create --title Production MCP OAuth D1 audit has no recent results");
    expect(check({ ISSUE: "42" }).log).toContain("issue edit 42 --body");
    expect(check({ ARTIFACTS: artifacts([{ ...evidence, expired: true }]) }).log).toContain("issue create");
    expect(check({ RUNS: JSON.stringify([{ workflow_runs: [{ id: 1, status: "in_progress" }] }]) }).log).toContain("issue create");
  });

  it("closes only when an unexpired results artifact exists, even after an audit failure", () => {
    expect(check({ ARTIFACTS: artifacts([evidence]), ISSUE: "42" }).log).toContain("issue close 42");
    expect(check({ ARTIFACTS: artifacts([evidence]) }).log).toBe("");
    expect(check({ ARTIFACTS: JSON.stringify([{ artifacts: [] }, { artifacts: [evidence] }]), ISSUE: "42" }).log).toContain("issue close 42");
  });

  it("fails without changing issues on API errors or malformed responses", () => {
    for (const vars of [{ REFUSE: "runs" }, { REFUSE: "artifacts" }, { RUNS: "{}" }, { ARTIFACTS: "{}" }]) {
      const result = check(vars);
      expect(result.status).not.toBe(0);
      expect(result.log).toBe("");
    }
  });
});
