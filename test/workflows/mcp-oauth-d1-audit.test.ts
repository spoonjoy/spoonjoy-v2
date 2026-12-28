import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

type Step = { name: string; id?: string; if?: string; run: string };
type Job = { if?: string; outputs?: Record<string, string>; steps: Step[] };
type Workflow = { jobs: Record<string, Job> };

const load = (file: string) => parseDocument(readFileSync(file, "utf8")).toJS() as Workflow;
const audit = load(".github/workflows/mcp-oauth-d1-audit.yml");
const alarm = load(".github/workflows/hourly-checks-alarm.yml");
const step = (job: Job, name: string) => job.steps.find((item) => item.name === name)!;

function run(script: string, gh: string, env: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "audit-workflow-"));
  try {
    const bin = path.join(dir, "bin");
    execFileSync("mkdir", [bin]);
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash\n${gh}\n`);
    writeFileSync(path.join(bin, "sleep"), "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(path.join(bin, "gh"), 0o755);
    chmodSync(path.join(bin, "sleep"), 0o755);
    const output = path.join(dir, "output");
    const summary = path.join(dir, "summary");
    const log = path.join(dir, "log");
    for (const file of [output, summary, log]) writeFileSync(file, "");
    const result = spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: "owner/repo", GH_REPO: "owner/repo", LOG: log, ...env },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8"), log: readFileSync(log, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("MCP OAuth D1 audit workflow", () => {
  const job = audit.jobs.audit;
  const wait = step(job, "Wait for in-flight production deploy or canary");

  it("proceeds only when both workflows are clear", () => {
    const result = run(wait.run, 'printf "completed\\n"');
    expect(result.status).toBe(0);
    expect(result.output).toBe("ready=true\n");
  });

  it.each(["queued", "in_progress", "waiting", "pending", "requested"])("visibly skips a busy %s run", (status) => {
    const result = run(wait.run, `printf '%s\\n' "${status}"`);
    expect(result.status).toBe(0);
    expect(result.output).toBe("ready=false\n");
    expect(result.stdout).toContain("Audit skipped");
    expect(result.summary).toContain("Production was not audited and no backfill was applied");
  });

  it("fails closed when GitHub cannot report status", () => {
    const result = run(wait.run, 'echo unavailable >&2; exit 1');
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain("ready=true");
  });

  it("skips reads and protected apply after a timeout", () => {
    expect(step(job, "Dry-run OAuth grant backfill").if).toBe("steps.wait.outputs.ready == 'true'");
    expect(step(job, "Run MCP OAuth D1 audit").if).toBe("steps.wait.outputs.ready == 'true'");
    expect(job.outputs?.ready).toContain("steps.wait.outputs.ready");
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
