import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const WORKFLOW_DIRECTORY = ".github/workflows";

function workflowSource(name: string): string {
  return readFileSync(`${WORKFLOW_DIRECTORY}/${name}`, "utf8");
}

function normalizedStepRun(workflow: string, stepName: string, nextStepName: string): string {
  const section = workflow.slice(
    workflow.indexOf(`      - name: ${stepName}`),
    workflow.indexOf(`      - name: ${nextStepName}`),
  );
  const runStart = section.indexOf("        run: |");
  if (runStart < 0) throw new Error(`Missing run block for ${stepName}.`);
  return section
    .slice(runStart + "        run: |".length)
    .split(/\r?\n/)
    .map((line) => {
      const comment = line.indexOf("#");
      return (comment < 0 ? line : line.slice(0, comment)).trim();
    })
    .filter(Boolean)
    .join("\n");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("GitHub Actions supply-chain policy", () => {
  it("pins every action to an immutable commit with a readable version comment", () => {
    const mutableReferences: string[] = [];

    for (const file of readdirSync(WORKFLOW_DIRECTORY).filter((name) => /\.ya?ml$/.test(name))) {
      const lines = workflowSource(file).split(/\r?\n/);
      lines.forEach((line, index) => {
        if (!/^\s*(?:-\s*)?uses:/.test(line)) return;
        if (/uses:\s+\.\/\.github\/actions\/node-headers\s*$/.test(line)) return;
        if (!/uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s+v\d+(?:\.\d+){0,2}\s*$/.test(line)) {
          mutableReferences.push(`${file}:${index + 1}`);
        }
      });
    }

    expect(mutableReferences).toEqual([]);
  });

  it("recognizes both supported workflow file extensions", () => {
    expect(["ci.yml", "release.yaml", "notes.md"].filter((name) => /\.ya?ml$/.test(name))).toEqual([
      "ci.yml",
      "release.yaml",
    ]);
  });
});

describe("production release provenance", () => {
  const production = workflowSource("production-deploy.yml");

  it("runs only after successful main-branch CI or an explicit exact-SHA dispatch", () => {
    expect(production).not.toMatch(/^\s{2}push:/m);
    expect(production).toContain("  workflow_run:");
    expect(production).toContain("    workflows: [CI]");
    expect(production).toContain("    branches: [main]");
    expect(production).toContain("    types: [completed]");
    expect(production).toContain("      source_sha:");
    expect(production).toContain("        required: true");
    expect(production).toContain("      rollback_version_id:");
    expect(production).not.toContain("      allow_rollback:");
    expect(production).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(production).toContain("github.event.workflow_run.event == 'push'");
    expect(production).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(production).toContain("github.event.workflow_run.path == '.github/workflows/ci.yml'");
    expect(production).toContain("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
    expect(production).toContain("environment: production");
    expect(production).toContain("concurrency:\n  group: production-deploy\n  cancel-in-progress: false");
    expect(production.match(/^concurrency:$/gm)).toHaveLength(1);
    const concurrencyStart = production.indexOf("concurrency:");
    const concurrencyEnd = production.indexOf("\nenv:", concurrencyStart);
    const concurrency = production.slice(concurrencyStart, concurrencyEnd);
    expect(concurrency.match(/^  group: production-deploy$/gm)).toHaveLength(1);
    expect(concurrency.match(/^  cancel-in-progress: false$/gm)).toHaveLength(1);
  });

  it("checks out, validates, deploys, and records the same source SHA", () => {
    const workflowSecurity = readFileSync("scripts/workflow-security.mjs", "utf8");
    const parsed = parseDocument(production).toJS() as {
      jobs: { deploy: { steps: Array<{ name?: string; run?: string }> } };
    };
    const deploySteps = parsed.jobs.deploy.steps;

    expect(production).toContain(
      "SOURCE_SHA: ${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_sha || inputs.source_sha }}",
    );
    expect(production).toContain("ref: ${{ env.SOURCE_SHA }}");
    expect(production).toContain("persist-credentials: false");
    expect(production).toContain(
      "node scripts/workflow-security.mjs validate-production-deploy-source",
    );
    expect(workflowSecurity).toContain("const SHA_PATTERN = /^[0-9a-f]{40}$/");
    expect(workflowSecurity).toContain('await run("git", ["merge-base", "--is-ancestor", release.sourceSha, "origin/main"])');
    expect(workflowSecurity).toContain('const CI_WORKFLOW_PATH = ".github/workflows/ci.yml"');
    expect(workflowSecurity).toContain('"--workflow", CI_WORKFLOW_PATH');
    expect(workflowSecurity).toContain('"--event", "workflow_dispatch"');
    expect(workflowSecurity).toContain('workflowPath: CI_WORKFLOW_PATH,\n    sha: release.sourceSha,\n    jobs: CANONICAL_CI_JOB_NAMES,');
    expect(workflowSecurity).toContain('const originMainSha = (await run("git", ["rev-parse", "origin/main"])).trim()');
    expect(production).toContain("ROLLBACK_VERSION_ID: ${{ github.event_name == 'workflow_dispatch' && inputs.rollback_version_id || '' }}");
    expect(deploySteps.filter((step) => step.run === "node scripts/workflow-security.mjs run-production-deploy"))
      .toHaveLength(1);
    expect(workflowSecurity).toContain('const args = ["run", "deploy:auto"]');
    expect(workflowSecurity).toContain('args.push("--", "--rollback-version-id", rollbackVersionId)');
    expect(workflowSecurity).toContain('await run("pnpm", args)');
    expect(production).not.toContain("ALLOW_ROLLBACK");
    expect(production).not.toMatch(/^\s{2}VITE_POSTHOG_HOST:/m);
    expect(production).toContain('Source SHA: `%s`');
    expect(production).not.toMatch(/^\s{2}issues:\s+write$/m);
    expect(production).toMatch(/report-canary:[\s\S]*permissions:[\s\S]*issues: write/);

    const stepNames = deploySteps.map((step) => step.name ?? "");
    const checkout = stepNames.indexOf("Checkout approved source SHA");
    const validation = stepNames.indexOf("Validate release source");
    const setup = stepNames.indexOf("Setup Node.js");
    const deploy = stepNames.indexOf("Deploy staged release to Cloudflare Workers");
    const record = stepNames.indexOf("Record release source");
    expect([checkout, validation, setup, deploy, record]).toEqual([0, 2, 3, 9, 10]);
  });

  it("freezes the deploy step inventory and security-sensitive shell bodies", () => {
    const deployJob = production.slice(
      production.indexOf("  deploy:"),
      production.indexOf("  report-canary:"),
    );
    expect(
      [...deployJob.matchAll(/^      - name: (.+)$/gm)].map((match) => match[1]),
    ).toEqual([
      "Checkout approved source SHA",
      "Checkout trusted rollback tooling",
      "Validate release source",
      "Setup Node.js",
      "Activate pnpm",
      "Use Node's own headers",
      "Install dependencies",
      "Generate Prisma client",
      "Install Playwright Chromium",
      "Deploy staged release to Cloudflare Workers",
      "Record release source",
      "Ensure release artifact exists",
      "Upload MCP OAuth canary artifacts",
      "Abort unfinished move-in uploads after a day",
    ]);
    expect(sha256(normalizedStepRun(production, "Validate release source", "Setup Node.js")))
      .toBe("283e04140eb920c5e5080311dd43d8d772606fc024f23ff5e2d67f8f4433e4b8");
    expect(sha256(normalizedStepRun(
      production,
      "Ensure release artifact exists",
      "Upload MCP OAuth canary artifacts",
    ))).toBe("41ecb18082678011e76875d3b6433f01e50bb5169722e6bc1b6aac078b78b0f8");
  });

  it("derives release recovery only from required canary evidence", () => {
    const reportJob = production.slice(production.indexOf("  report-canary:"));

    expect(reportJob).not.toContain("MCP_CANARY_STATUS: ${{ needs.deploy.result }}");
    expect(reportJob).not.toContain("continue-on-error: true");
    expect(reportJob).toContain("--require-release-evidence");
    expect(reportJob).not.toContain("--allow-recovery");
  });

  it("pins the gradual protocol-v1-canary lifecycle in source and refuses cross-boundary rollback", () => {
    // Product activation (#358) introduced the boundary marker; releases now stage at 0% and promote.
    const markerCommit = "7e115e4a6f8d7971f391b8167e42c1e8be350836";
    // A shallow CI checkout reports every file as added in its root commit, so compare with Git
    // history only when the full history is present. The production workflow re-checks it with fetch-depth 0.
    if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8" }).trim() === "false") {
      expect(execFileSync(
        "git",
        ["log", "--diff-filter=A", "--format=%H", "--reverse", "--", "workers/cook-session-protocol-v1-boundary"],
        { encoding: "utf8" },
      ).trim()).toBe(markerCommit);
    }
    const modeLine = "  SPOONJOY_RELEASE_MODE: protocol-v1-canary";
    const boundaryLine = `  SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA: "${markerCommit}"`;
    const rollbackGuard =
      'if [ -n "$ROLLBACK_VERSION_ID" ] && [ "$SPOONJOY_RELEASE_MODE" != "protocol-v1-canary" ]; then';
    const ancestryCheck =
      'git merge-base --is-ancestor "$SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA" "$SOURCE_SHA"';
    const markerPath = "workers/cook-session-protocol-v1-boundary";
    expect(production.split(modeLine)).toHaveLength(2);
    expect(production.split(boundaryLine)).toHaveLength(2);
    expect(production.match(/^  SPOONJOY_RELEASE_MODE:/gm)).toHaveLength(1);
    expect(production.match(/^  SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA:/gm)).toHaveLength(1);
    expect(production.indexOf(modeLine)).toBeLessThan(production.indexOf("jobs:"));
    expect(production.indexOf(boundaryLine)).toBeLessThan(production.indexOf("jobs:"));
    expect(production).not.toContain("      release_mode:");
    expect(production).not.toContain("      protocol_v1_boundary_sha:");
    expect(production).not.toContain("--release-mode");
    expect(production).not.toContain("--protocol-v1-boundary-sha");
    // Rollback dispatches work in every release mode; only canary mode adds the boundary ancestry check.
    expect(production).not.toContain(rollbackGuard);
    expect(production.split(ancestryCheck)).toHaveLength(2);

    const validationStart = production.indexOf("name: Validate release source");
    const setupStart = production.indexOf("name: Setup Node.js");
    const deployStart = production.indexOf("name: Deploy staged release to Cloudflare Workers");
    const validation = production.slice(validationStart, setupStart);
    expect(validation).not.toContain(rollbackGuard);
    expect(validation).toContain('test -n "$SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA"');
    expect(validation).toContain(`protocol_boundary_marker=${markerPath}`);
    expect(validation).toContain(
      'marker_boundary_history="$(git log --format=\'%H\' --diff-filter=A --reverse -- "$protocol_boundary_marker")"',
    );
    expect(validation).toContain(
      'test "$(printf \'%s\\n\' "$marker_boundary_history" | sed \'/^$/d\' | wc -l | tr -d \' \')" -eq 1',
    );
    expect(validation).toContain(
      'marker_boundary_sha="$marker_boundary_history"',
    );
    expect(validation).toContain(
      'test "$SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA" = "$marker_boundary_sha"',
    );
    expect(validation).toContain(ancestryCheck);
    expect(existsSync(markerPath)).toBe(true);
    expect(production.indexOf(ancestryCheck)).toBeLessThan(deployStart);
    expect(production).toContain('releaseMode: $release_mode');
    expect(production).toContain(
      'status: (if $release_mode == "protocol-v1-canary" then "release_state_unknown" else "forward_repair_required" end)',
    );
    expect(production).toContain('phase: "unknown"');
    expect(production).toContain('migrationApply: "unknown"');
    expect(production).toContain("reviewedMigrations: null");
    expect(production).toContain(
      'sourceSha: (if ($source_sha | test("^[0-9a-f]{40}$")) then $source_sha else null end)',
    );
    expect(production).toContain("databaseRollbackSupported: false");
    expect(production).toContain(
      'failure: "Release workflow failed without a trustworthy orchestrator artifact."',
    );
    const fallbackStart = production.indexOf("name: Ensure release artifact exists");
    const fallbackEnd = production.indexOf("name: Upload MCP OAuth canary artifacts");
    const fallback = production.slice(fallbackStart, fallbackEnd);
    expect(fallback).toContain('if [ -f "$artifact_path" ] && jq -e');
    expect(fallback).toContain('((keys - ["candidateVersionId",');
    expect(fallback).toContain('(.status | IN("promoted",');
    expect(fallback).toContain('(.phase | IN("validate",');
    expect(fallback).toContain('"version_lookup", "stage_revalidation", "promotion_revalidation", "rollback_version_lookup", "rollback_current_deployment", "rollback_already_active", "protocol_ancestry", "rollback_protocol_ancestry", "active_version_mapping", "rollback_active_version_mapping", "stage"');
    expect(fallback).toContain('(.sourceSha | type == "string" and test("^[0-9a-f]{40}$"))');
    expect(fallback).toContain('(.treeHash | type == "string" and test("^[0-9a-f]{40}$"))');
    expect(fallback).toContain('(.previousVersionId | type == "string" and test("^[0-9a-f]{8}-');
    expect(fallback).toContain('(.candidateVersionId | type == "string" and test("^[0-9a-f]{8}-');
    expect(fallback).toContain('all(.reviewedMigrations[]; (test("^[0-9]{4}_[A-Za-z0-9][A-Za-z0-9_.-]*[.]sql$") and (contains("..") | not)))');
    expect(fallback).toContain('((.reviewedMigrations | unique | length) == (.reviewedMigrations | length))');
    expect(fallback).toContain('def sanitized_failure:');
    expect(fallback).toContain('length > 0 and length <= 500');
    expect(fallback).toContain('test("Bearer\\\\s+\\\\S+"; "i") | not');
    expect(fallback).toContain('$ENV.CLOUDFLARE_D1_API_TOKEN');
    expect(fallback).toContain('$ENV.CLOUDFLARE_WORKERS_API_TOKEN');
    expect(fallback).toContain('if has("failure") then (.failure | sanitized_failure) else true end');
    expect(fallback).toContain('if has("rollbackFailure") then (.rollbackFailure | sanitized_failure) else true end');
    expect(fallback).toContain(
      'then (if .phase == "rollback_already_active" then .previousVersionId == .candidateVersionId else .previousVersionId != .candidateVersionId end) else true end',
    );
    expect(fallback).toContain('if .migrationApply == "not_needed" then (.reviewedMigrations | length) == 0');
    expect(fallback).toContain(
      'if $release_mode == "protocol-v1-canary" then',
    );
    expect(fallback).toContain(
      '(.phase == "migration_apply" and .migrationApply == "failed")',
    );
    expect(fallback).toContain(
      '((.phase | IN("full_preflight", "deployment_revalidation", "version_upload", "version_lookup", "stage_revalidation")) and .migrationApply == "succeeded"))',
    );
    expect(fallback).toContain(
      'if .phase == "bootstrap_probe" then $release_mode == "atomic-bootstrap" else true end',
    );
    expect(fallback).toContain(
      '(.phase == "full_preflight" and .migrationApply == "not_needed") or',
    );
    expect(fallback).toContain(
      'if (.phase | IN("protocol_ancestry", "active_version_mapping")) then .migrationApply == "not_started"',
    );
    expect(fallback).toContain(
      'elif (.phase | IN("rollback_version_lookup", "rollback_current_deployment", "rollback_already_active", "rollback_protocol_ancestry", "rollback_active_version_mapping")) then .migrationApply == "not_needed"',
    );
    expect(fallback).toContain(
      'if (.phase | IN("rollback_current_deployment", "migration_review")) then true',
    );
    expect(fallback).toContain(
      'if (.phase | IN("stage_revalidation", "rollback_current_deployment", "rollback_already_active", "rollback_protocol_ancestry", "rollback_active_version_mapping")) then has("candidateVersionId") else (has("candidateVersionId") | not) end',
    );
    expect(fallback).toContain(
      'if (.phase | IN("validate", "provenance", "initial_preflight", "build", "post_build_posthog", "post_build_provenance", "migration_list")) then',
    );
    expect(fallback).toContain(
      'if .phase == "migration_apply" then',
    );
    expect(fallback).toContain(
      '(.phase == "complete" and has("treeHash") and has("previousVersionId") and has("candidateVersionId") and',
    );
    expect(fallback).toContain(
      'elif .status == "rollback_failed" then',
    );
    expect(fallback).toContain(
      'if $release_mode == "protocol-v1-canary" and .phase == "stage_revalidation" then has("candidateVersionId")',
    );
    expect(fallback).toContain(
      'elif .phase == "deployment_revalidation" then (.migrationApply | IN("not_started", "not_needed", "succeeded"))',
    );
    expect(fallback).toContain(
      'elif (.phase | IN("full_preflight", "deployment_revalidation")) then .migrationApply == "succeeded"',
    );
    expect(fallback).toContain('if [ "$artifact_valid" -ne 1 ]; then');
    expect(fallback).toContain(
      'if $protocol_boundary_sha == "" then {} else {protocolV1BoundarySha: $protocol_boundary_sha} end',
    );
    const generatedFallbackStart = fallback.indexOf("jq -n");
    expect(generatedFallbackStart).toBeGreaterThan(-1);
    const generatedFallback = fallback.slice(generatedFallbackStart);
    expect(generatedFallback).not.toContain("previousVersionId");
    expect(generatedFallback).not.toContain("candidateVersionId");
    expect(generatedFallback).not.toContain("rollbackFailure");
    expect(production.match(/^\s+run: node scripts\/workflow-security\.mjs run-production-deploy$/gm))
      .toHaveLength(1);
    expect(production).toContain(
      'deploymentStrategy: (if $release_mode == "protocol-v1-canary" then "gradual" else "atomic" end)',
    );
    expect(production).toContain("protocolV1BoundarySha: $protocol_boundary_sha");
  });
});

describe("web dependency advisory gate", () => {
  const ci = workflowSource("ci.yml");
  const storybook = workflowSource("storybook.yml");

  it("uses disjoint report-only job names that cannot satisfy canonical required checks", () => {
    expect(ci).toContain(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'report-only-advisory' || 'advisory' }}",
    );
    expect(ci).toContain(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'report-only-coverage' || 'coverage' }}",
    );
    expect(ci).toContain(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'report-only-workers-coverage' || 'workers-coverage' }}",
    );
    expect(ci).toContain(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'report-only-e2e' || 'e2e' }}",
    );
    expect(storybook).toContain(
      "name: ${{ github.event_name == 'workflow_dispatch' && 'manual-build-storybook' || 'build-storybook' }}",
    );
  });

  it("pins Node before executing repository TypeScript in every CI job", () => {
    const parsed = parseDocument(ci).toJS() as {
      jobs: Record<string, { steps: Array<{ uses?: string; run?: string }> }>;
    };

    for (const job of Object.values(parsed.jobs)) {
      const setupIndex = job.steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
      const validationIndex = job.steps.findIndex(
        (step) => step.run === "node scripts/warning-gate.ts -- node scripts/workflow-security.mjs validate-ci-invocation",
      );

      expect(setupIndex).toBe(1);
      expect(validationIndex).toBe(2);
    }
  });

  it("runs a fail-closed OSV-compatible pnpm-lock advisory scan in canonical CI", () => {
    const advisoryScan = readFileSync("scripts/advisory-scan.ts", "utf8");

    expect(ci).toContain("advisory");
    expect(ci).toContain("pnpm run advisory:scan");
    expect(advisoryScan).toContain('"--lockfile=pnpm-lock.yaml"');
    expect(ci).toContain("osv-scanner_linux_amd64");
    expect(ci).toContain("bc98e15319ed0d515e3f9235287ba53cdc5535d576d24fd573978ecfe9ab92dc");
    // The tag lookup is authenticated with the job's read-only token, so it cannot hit the shared
    // unauthenticated rate limit (2026-10-10: a 403 there failed a required advisory check). Even
    // authenticated it can hit a rate limit, so the script retries 403 and 429 (spoonjoy-v2#840).
    const tagLookup = readFileSync("scripts/fetch-osv-scanner-tag.mjs", "utf8");
    expect(tagLookup).toContain("https://api.github.com/repos/google/osv-scanner/git/ref/tags/${version}");
    expect(tagLookup).toContain("Authorization: `Bearer ${token}`");
    expect(tagLookup).toContain("token: process.env.GITHUB_TOKEN");
    for (const source of [ci, readFileSync(".github/workflows/advisory-scheduled.yml", "utf8")]) {
      expect(source).toContain(
        "node scripts/warning-gate.ts -- node scripts/fetch-osv-scanner-tag.mjs .cache/osv-scanner/tag.json",
      );
      expect(source).not.toContain("osv-scanner/git/ref/tags");
      expect(source).toContain("GITHUB_TOKEN: ${{ github.token }}");
    }
    expect(ci).toContain(
      "node scripts/warning-gate.ts -- jq -e --arg expected \"$OSV_SCANNER_TAG_SHA\" '.object | select(.type == \"commit\" and .sha == $expected)' .cache/osv-scanner/tag.json",
    );
    expect(ci).toContain("pnpm install --frozen-lockfile --ignore-scripts");

    const tagVerification = ci.indexOf("jq -e --arg expected");
    const binaryDownload = ci.indexOf("osv-scanner_linux_amd64");
    const dependencyInstall = ci.indexOf("pnpm install --frozen-lockfile --ignore-scripts");
    const advisoryRun = ci.indexOf("pnpm run advisory:scan");
    expect(tagVerification).toBeGreaterThan(-1);
    expect(binaryDownload).toBeGreaterThan(tagVerification);
    expect(dependencyInstall).toBeGreaterThan(binaryDownload);
    expect(advisoryRun).toBeGreaterThan(dependencyInstall);
  });

  it("requires every canonical coverage and advisory job before production can release an exact SHA", () => {
    const production = workflowSource("production-deploy.yml");
    const workflowSecurity = readFileSync("scripts/workflow-security.mjs", "utf8");

    expect(production).toContain("validate-production-deploy-source");
    expect(workflowSecurity).toContain('["coverage", "workers-coverage", "e2e", "advisory"]');
    expect(production).not.toContain("gh run list --workflow .github/workflows/ci.yml");
    expect(production).not.toContain("gh run list --workflow .github/workflows/storybook.yml");
  });

  it("runs the same pinned advisory scan daily on main from a workflow that cannot trigger a deploy", () => {
    const scheduled = workflowSource("advisory-scheduled.yml");
    const production = workflowSource("production-deploy.yml");

    expect(scheduled).toContain("schedule:");
    expect(scheduled).toContain("cron:");
    expect(scheduled).toContain("ref: main");
    expect(scheduled).toContain("pnpm run advisory:scan");
    expect(scheduled).not.toContain("secrets.");
    expect(scheduled).not.toMatch(/name: CI\b/);
    expect(production).toContain("workflows: [CI]");
    for (const pin of ["OSV_SCANNER_VERSION", "OSV_SCANNER_TAG_SHA", "OSV_SCANNER_LINUX_AMD64_SHA256"]) {
      const line = (source: string) => source.split("\n").find((entry) => entry.trim().startsWith(`${pin}:`));
      expect(line(scheduled)).toBeDefined();
      expect(line(scheduled)).toBe(line(ci));
    }
    for (const step of [
      "pnpm install --frozen-lockfile --ignore-scripts",
      "--scanner .cache/osv-scanner/osv-scanner --output .advisory/osv-results.json",
    ]) {
      expect(scheduled).toContain(step);
      expect(ci).toContain(step);
    }
  });
});

describe("CI warning suppression at source", () => {
  const ci = workflowSource("ci.yml");
  const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };

  it("hides only Prisma's supported update message before every gated client generation", () => {
    const envIndex = ci.indexOf('  PRISMA_HIDE_UPDATE_MESSAGE: "1"');
    const jobsIndex = ci.indexOf("\njobs:");
    const generateCommands = Array.from(
      ci.matchAll(/node scripts\/warning-gate\.ts -- pnpm prisma:generate/g),
      (match) => match.index,
    );

    expect(envIndex).toBeGreaterThan(-1);
    expect(envIndex).toBeLessThan(jobsIndex);
    // coverage-parts, coverage, unit-changed and e2e.
    expect(generateCommands).toHaveLength(4);
    expect(generateCommands.every((index) => index > envIndex)).toBe(true);
    // Install also writes the Ouro provenance manifest, which is generated, never committed.
    expect(packageJson.scripts.postinstall).toBe(
      "PRISMA_HIDE_UPDATE_MESSAGE=1 prisma generate && node scripts/generate-ouro-provenance.mjs",
    );
    expect(packageJson.scripts["prisma:generate"]).toBe(
      "PRISMA_HIDE_UPDATE_MESSAGE=1 prisma generate",
    );
  });

  it("does not add a Prisma update-banner allowance to the warning gate", () => {
    const warningGate = readFileSync("scripts/warning-gate.ts", "utf8");

    expect(warningGate).not.toContain("PRISMA_HIDE_UPDATE_MESSAGE");
    expect(warningGate).not.toContain("Update available 6.19.2 -> 7.8.0");
  });

  // e2e runs in Playwright's image (test/workflows/playwright-image.test.ts), which has its
  // browsers and their system packages, so canonical CI never installs a package or uses sudo.
  it("installs no system package and uses no sudo in canonical CI", () => {
    expect(ci).not.toMatch(/\bsudo\b|apt-get|NEEDRESTART|debconf|man-db|playwright install/);
  });

  it("routes every Corepack command in canonical CI through the warning gate", () => {
    // advisory, coverage-parts, coverage, unit-changed, workers-coverage and e2e.
    expect(ci.match(/node scripts\/warning-gate\.ts -- corepack enable/g)).toHaveLength(6);
    expect(ci).not.toMatch(/^\s*corepack\s/m);
  });
});

describe("Storybook on a push to main", () => {
  type Step = { name?: string; if?: string };
  const parsed = parseDocument(workflowSource("storybook.yml")).toJS() as {
    jobs: Record<string, { needs?: string; if?: string; steps: Step[] }>;
  };
  const build = parsed.jobs["build-storybook"];
  const skipsWhenTested = (step: Step) => String(step.if ?? "").includes("needs.queue-tested.outputs.tested != 'true'");

  it("asks whether the merge queue already tested this commit, and still builds when the answer is missing", () => {
    expect(parsed.jobs["queue-tested"].if).toBe("github.event_name == 'push'");
    expect(JSON.stringify(parsed.jobs["queue-tested"].steps)).toContain("node scripts/workflow-security.mjs queue-tested-storybook");
    expect(build.needs).toBe("queue-tested");
    expect(build.if).toBe("${{ !cancelled() }}");
  });

  it("skips only the tests the queue ran, and still builds and deploys Storybook", () => {
    const skipped = build.steps.filter(skipsWhenTested).map((step) => step.name);
    expect(skipped).toEqual([
      "🧪 Ouro UI browser tests and coverage",
      "⏱️ Ouro UI timing tests (not required)",
      "🎭 Ouro UI specs against the built Storybook",
      "♿ Story accessibility in both themes",
    ]);
    for (const name of ["📚 Build Storybook", "Prepare Cloudflare Pages deploy directory", "Deploy to Cloudflare Pages"]) {
      const step = build.steps.find((candidate) => candidate.name === name);
      expect(step, name).toBeDefined();
      expect(skipsWhenTested(step!), name).toBe(false);
    }
  });
});
