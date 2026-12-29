import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const WORKFLOW_PATH = ".github/workflows/production-deploy-alarm.yml";
const RUN_URL = "https://github.com/spoonjoy/spoonjoy-v2/actions/runs/123";

type Step = { name: string; env: Record<string, string>; run: string; uses?: string };
type Job = { if?: string; container?: unknown; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> };

function workflow(): Workflow {
  return parseDocument(readFileSync(WORKFLOW_PATH, "utf8")).toJS() as Workflow;
}

const DEPLOY_TITLE = "Production deploys are failing on main";
const LATER_TITLE = "A job after the production deploy is failing on main";
const PASSED = ["release-target=success", "deploy=success", "report-canary=success"];
const DEPLOY_FAILED = ["release-target=success", "deploy=failure", "report-canary=failure"];
const REPORT_FAILED = ["release-target=success", "deploy=success", "report-canary=failure"];

/** GitHub's record of a job, from "name=conclusion", or "name=conclusion unstarted" for one with no steps. */
function job(line: string) {
  const [, name, conclusion, unstarted] = /^(.+)=(\w+)( unstarted)?$/.exec(line)!;
  return { name, conclusion, steps: unstarted ? [] : [{ name: "Set up job" }] };
}

// Runs the report step with a fake gh that answers the run's jobs and the open issues by title, and
// returns the calls that change an issue. Its
// label call fails, which must not stop the alarm. `jobs: null` is GitHub refusing to list them.
function runReport({ result, jobs = PASSED, open = {} }: { result: string; jobs?: string[] | null; open?: Record<string, string> }) {
  const step = workflow().jobs.report.steps[0];
  const bin = mkdtempSync(path.join(tmpdir(), "production-deploy-alarm-"));
  const log = path.join(bin, "gh.log");
  writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env bash
if [ "$1 $2" = "label create" ]; then exit 1; fi
if [ "$1" = "api" ]; then
  if [ "$2" != "repos/spoonjoy/spoonjoy-v2/actions/runs/123/attempts/2/jobs?per_page=100" ]; then echo "unexpected $2" >&2; exit 1; fi
  if [ "$FAKE_JOBS" = "refused" ]; then echo "HTTP 403" >&2; exit 1; fi
  printf '%s' "$FAKE_JOBS" | jq -r "$4"; exit 0
fi
if [ "$1 $2" = "issue list" ]; then
  case "$*" in
    *"${DEPLOY_TITLE}"*) printf '%s' "$FAKE_DEPLOY_ISSUE" ;;
    *"${LATER_TITLE}"*) printf '%s' "$FAKE_LATER_ISSUE" ;;
  esac
  exit 0
fi
printf '%s\\n' "$*" >> "${log}"
`,
  );
  chmodSync(path.join(bin, "gh"), 0o755);
  writeFileSync(log, "");
  execFileSync("bash", ["--noprofile", "--norc", "-e", "-c", step.run], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      GH_REPO: "spoonjoy/spoonjoy-v2",
      DEPLOY_RESULT: result,
      RUN_URL,
      RUN_ID: "123",
      RUN_ATTEMPT: "2",
      HEAD_SHA: "abc1234",
      FAKE_JOBS: jobs === null ? "refused" : JSON.stringify({ jobs: jobs.map(job) }),
      FAKE_DEPLOY_ISSUE: open[DEPLOY_TITLE] ?? "",
      FAKE_LATER_ISSUE: open[LATER_TITLE] ?? "",
    },
    encoding: "utf8",
    stdio: "pipe",
  });
  return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
}

describe("Production Deploy alarm", () => {
  it("reports each finished deploy run on main, with only issue write access", () => {
    const parsed = workflow();
    expect(parsed.on).toEqual({
      workflow_run: { workflows: ["Production Deploy"], types: ["completed"], branches: ["main"] },
    });
    expect(parsed.permissions).toEqual({ issues: "write" });
    expect(Object.keys(parsed.jobs)).toEqual(["report"]);
    const report = parsed.jobs.report;
    expect(report.if).toBe(
      "github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.path == '.github/workflows/production-deploy.yml'",
    );
    expect(report.container).toBeUndefined();
    expect(report.steps).toHaveLength(1);
    expect(report.steps[0].uses).toBeUndefined();
    expect(report.steps[0].env).toMatchObject({
      DEPLOY_RESULT: "${{ github.event.workflow_run.conclusion }}",
      RUN_ID: "${{ github.event.workflow_run.id }}",
      RUN_ATTEMPT: "${{ github.event.workflow_run.run_attempt }}",
    });
  });

  it("says main may not be reaching production when the deploy job failed", () => {
    expect(runReport({ result: "failure", jobs: DEPLOY_FAILED })).toEqual([
      `issue create --title ${DEPLOY_TITLE} --label main-red --body Production Deploy ended failure in the run for abc1234: ${RUN_URL}. Failed: deploy (failure), report-canary (failure). The deploy job didn't succeed, so main may not be reaching production. Each later failure comments here. The next successful deploy on main closes this issue.`,
    ]);
  });

  it("says the same when an earlier job stopped the deploy", () => {
    const calls = runReport({ result: "failure", jobs: ["release-target=failure", "deploy=skipped", "report-canary=skipped"], open: { [DEPLOY_TITLE]: "42" } });
    expect(calls).toEqual([
      `issue comment 42 --body Failed again. Production Deploy ended failure in the run for abc1234: ${RUN_URL}. Failed: release-target (failure). The deploy job didn't succeed, so main may not be reaching production.`,
    ]);
  });

  it("says it isn't a failed deploy when only a later job failed, in an issue of its own", () => {
    expect(runReport({ result: "failure", jobs: REPORT_FAILED })).toEqual([
      `issue create --title ${LATER_TITLE} --label main-red --body Production Deploy ended failure in the run for abc1234: ${RUN_URL}. Failed: report-canary (failure). The deploy job succeeded, so this isn't a failed deploy. Each later failure comments here. The next run whose report-canary job passes closes this issue.`,
    ]);
  });

  it("closes the failed deploys' issue once a deploy succeeds, though a later job still fails", () => {
    expect(runReport({ result: "failure", jobs: REPORT_FAILED, open: { [DEPLOY_TITLE]: "42", [LATER_TITLE]: "43" } })).toEqual([
      `issue comment 43 --body Failed again. Production Deploy ended failure in the run for abc1234: ${RUN_URL}. Failed: report-canary (failure). The deploy job succeeded, so this isn't a failed deploy.`,
      `issue close 42 --reason completed --comment Deployed again, though a later job failed: ${RUN_URL}`,
    ]);
  });

  it("still sounds when it can't read the jobs, without saying how the deploy went", () => {
    const [call, ...rest] = runReport({ result: "timed_out", jobs: null });
    expect(call).toContain(`Production Deploy ended timed_out in the run for abc1234: ${RUN_URL}. GitHub wouldn't list its jobs, so check the run`);
    expect(call).not.toContain("reaching production");
    expect(rest).toEqual([]);
  });

  it("still sounds when the run never started a job", () => {
    const [call] = runReport({ result: "startup_failure", jobs: [] });
    expect(call).toContain("The deploy job didn't succeed, so main may not be reaching production.");
  });

  it("closes both issues when the deploy and its report pass, and does nothing when neither is open", () => {
    expect(runReport({ result: "success", open: { [DEPLOY_TITLE]: "42", [LATER_TITLE]: "43" } })).toEqual([
      `issue close 42 --reason completed --comment Deployed again: ${RUN_URL}`,
      `issue close 43 --reason completed --comment The deploy and the job after it both passed: ${RUN_URL}`,
    ]);
    expect(runReport({ result: "success" })).toEqual([]);
  });

  it.each([
    ["had nothing new to ship", ["release-target=success", "deploy=skipped", "report-canary=skipped"]],
    ["has jobs it can't read", null],
  ])("leaves the later job's issue open after a successful run that %s", (_label, jobs) => {
    expect(runReport({ result: "success", jobs, open: { [DEPLOY_TITLE]: "42", [LATER_TITLE]: "43" } })).toEqual([
      `issue close 42 --reason completed --comment Production Deploy passed again: ${RUN_URL}`,
    ]);
  });

  it("sounds for a run cancelled after its deploy failed or while it ran", () => {
    expect(runReport({ result: "cancelled", jobs: ["deploy=failure", "report-canary=failure"] })[0]).toContain(`issue create --title ${DEPLOY_TITLE}`);
    expect(runReport({ result: "cancelled", jobs: ["release-target=success", "deploy=cancelled"] })[0]).toContain("Failed: deploy (cancelled).");
  });

  it("leaves the issues alone when the run was skipped, or cancelled before its deploy began", () => {
    const open = { [DEPLOY_TITLE]: "42", [LATER_TITLE]: "43" };
    expect(runReport({ result: "skipped", open })).toEqual([]);
    expect(runReport({ result: "cancelled", jobs: [], open })).toEqual([]);
    expect(runReport({ result: "cancelled", jobs: ["release-target=success", "deploy=cancelled unstarted"], open })).toEqual([]);
    expect(runReport({ result: "cancelled", jobs: ["release-target=cancelled", "deploy=skipped", "report-canary=skipped"], open })).toEqual([]);
    expect(runReport({ result: "cancelled", jobs: null, open })).toEqual([]);
  });

  it("reads jobs that Production Deploy really has, by the names they show", () => {
    const deploy = parseDocument(readFileSync(".github/workflows/production-deploy.yml", "utf8")).toJS() as { jobs: Record<string, { name?: string }> };
    expect(deploy.jobs.deploy.name).toBe("deploy");
    expect(deploy.jobs["report-canary"].name).toBe("report-canary");
  });
});
