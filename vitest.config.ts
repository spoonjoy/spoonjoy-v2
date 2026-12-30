import { defineConfig } from "vitest/config";
import { changedCoverageFiles } from "./scripts/coverage-changed.mjs";
import { claimRunDbDir, releaseRunDbDirOnExit, sweepStaleRunDbDirs } from "./test/support/worker-db";

const appDirectory = new URL("./app", import.meta.url).pathname;
const componentsDirectory = new URL("./app/components", import.meta.url).pathname;
const serverBuildStub = new URL("./test/workers/helpers/server-build-stub.ts", import.meta.url).pathname;
const coverageInclude = [
  "app/entry.server.tsx",
  "app/lib/**/*.ts",
  "app/domains/**/*.ts",
  "app/domains/**/*.tsx",
  "app/routes/**/*.ts",
  "app/routes/**/*.tsx",
  "app/components/**/*.tsx",
  "app/hooks/**/*.ts",
  "scripts/advisory-scan.ts",
  "scripts/script-environment.mjs",
  "scripts/cleanup-local-qa-data.mjs",
  "scripts/seed-qa-kitchen.mjs",
  "scripts/retry-cloudflare.mjs",
  "scripts/generate-photo-variants.mjs",
  "scripts/backfill-fork-sources.mjs",
  "scripts/hide-test-account-recipes.mjs",
  "scripts/smoke-disposable-user.mjs",
  "scripts/smoke-live-helpers.mjs",
  "scripts/smoke-live-oauth.mjs",
  "scripts/smoke-live-runtime.mjs",
  "scripts/smoke-image-cover-live.mjs",
  "scripts/smoke-api-live.mjs",
  "scripts/qa-preflight.ts",
  "scripts/deployment-preflight.ts",
  "scripts/deploy-production-canary.ts",
  "scripts/production-image-key.ts",
  "scripts/production-push-relay-key.ts",
  "scripts/production-email-connection.ts",
  "scripts/native-kill-switches.ts",
  "scripts/run-with-warning-policy.mjs",
  "scripts/cancel-stale-queue-runs.mjs",
  "scripts/e2e-run-cleanup.mjs",
  "scripts/check-journey-rules.mjs",
  "scripts/generate-ouro-provenance.mjs",
  "scripts/claims-pr.mjs",
  "scripts/sanitize-journey-traces.mjs",
  "scripts/count-cloudflare-requests.mjs",
  "scripts/qa-run-scope.mjs",
  "scripts/test-changed.mjs",
  "scripts/coverage-changed.mjs",
  "scripts/d1-logical-export.mjs",
  "scripts/journeys-scope.mjs",
  "scripts/move-in-proof/kitchen.mjs",
  "scripts/move-in-proof/photo.mjs",
  "scripts/move-in-proof/manifest.mjs",
  "scripts/move-in-proof/adapters/mealie/profile.mjs",
  "scripts/self-host-smoke-seed.mjs",
  "self-host/config.mjs",
  "self-host/cron.mjs",
  "self-host/health.mjs",
  "self-host/migrations.mjs",
  "self-host/backup.mjs",
  "self-host/push-keys.mjs",
  "self-host/push-relay.mjs",
  "self-host/host-api.mjs",
  "scripts/check-domain-boundaries.mjs",
  "scripts/check-storybook-preloads.mjs",
  "test/warning-policy.ts",
  "e2e/warning-policy.ts",
  "e2e/fixtures.ts",
  "e2e/support/global-teardown.ts",
  "e2e/support/start-ephemeral-wrangler.mjs",
  "scripts/production-readiness.ts",
  "scripts/posthog-build-metadata.ts",
  "scripts/react-router-build-runner.ts",
  "scripts/warning-gate.ts",
  "scripts/workflow-security.mjs",
  "workers/app.ts",
  "workers/push-relay/index.ts",
  "workers/move-in-stand-in/index.ts",
] as const;

// Ouro UI, installed from its shadcn registry: its components, helpers and the tests that ship with
// them. Its tests run in Chromium and WebKit (vitest.ouro.config.ts), not in happy-dom, and so do
// Spoonjoy's own browser checks of it in test/ouro.
const OURO_UI_PATHS = ["app/components/ouro/**", "app/lib/ouro/**"];
const OURO_BROWSER_TESTS = "test/ouro/**";

const hasCoverageFlag = process.argv.some((arg) =>
  arg === "--coverage" || arg.startsWith("--coverage."),
);
const hasFocusedTestFilter = process.argv.some((arg) =>
  !arg.startsWith("-") &&
  (
    arg.startsWith("test/") ||
    arg.startsWith("app/") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(arg)
  ),
);
// Full coverage gates keep repo-wide thresholds; focused unit coverage reports
// should not fail because unrelated imported helpers are partially covered.
const isFocusedCoverageRun = hasCoverageFlag && hasFocusedTestFilter;

const coverageExclude = [
  "node_modules/**",
  "test/**/*.{test,spec}.{ts,tsx}",
  "test/setup.ts",
  "**/*.config.ts",
  "**/*.d.ts",
  "**/types/**",
  // Covered to 100% by Ouro UI's own browser tests under vitest.ouro.config.ts instead.
  ...OURO_UI_PATHS,
];
// unit-changed (scripts/test-changed.mjs) names the pull request's changed files. Those the full
// coverage run measures are held to its 100% here, so a gap fails on the pull request instead of
// costing a merge-queue round.
const changedCoverage = changedCoverageFiles(process.env.SPOONJOY_COVERAGE_CHANGED, { include: coverageInclude, exclude: coverageExclude });
// Only this run measures them: a test that starts its own Vitest (the warning-policy tests do) must
// not inherit the list, or the two runs write the same coverage folder and the inner one fails.
delete process.env.SPOONJOY_COVERAGE_CHANGED;
const fullThresholds = { statements: 100, branches: 100, functions: 100, lines: 100 };

// One temporary directory per run for each worker process's own copy of prisma/test.db
// (test/support/worker-db.ts). Set SPOONJOY_TEST_DB_DIR="" to use prisma/test.db directly; that
// shares one file, so the run is then serial. Directories that runs killed before their teardown
// left behind go first; this run's own goes at its teardown, or at exit if the run ends sooner.
sweepStaleRunDbDirs();
const runDbDir = claimRunDbDir();
releaseRunDbDirOnExit();
const requestedDbWorkers = Number(process.env.VITEST_DB_WORKERS ?? 4);
const dbWorkers = runDbDir && Number.isInteger(requestedDbWorkers) && requestedDbWorkers > 0 ? requestedDbWorkers : 1;

export default defineConfig({
  test: {
    environment: "happy-dom",
    globals: true,
    setupFiles: ["./test/setup.ts"],
    pool: "forks",
    // DB-backed tests run in parallel: test/setup.ts gives each worker process its own copy of
    // prisma/test.db (test/support/worker-db.ts); the global setup removes the copies afterwards.
    globalSetup: ["./test/support/global-setup.ts"],
    maxWorkers: dbWorkers,
    fileParallelism: dbWorkers > 1,
    // A test here can start a browser-like page, a database or a child process. On a loaded machine
    // passing tests have run past Vitest's 5 s (and 10 s for hooks), which failed runs, the merge
    // queue's among them (#861). A stuck test still fails, half a minute in.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    sequence: {
      shuffle: false,
    },
    // `--changed` follows imports only. These files reach tests another way (setup, the database,
    // the lockfile, TypeScript settings), so a change to any of them reruns every test.
    forceRerunTriggers: [
      "**/package.json/**",
      "**/{vitest,vite}.config.*/**",
      "pnpm-lock.yaml",
      "tsconfig*.json",
      "test/setup.ts",
      "test/support/**",
      "prisma/schema.prisma",
      "migrations/**",
      "scripts/test-changed.mjs",
    ],
    exclude: [
      "**/node_modules/**",
      "**/e2e/**",
      "**/.claude/**",
      "test/prisma-engine/**",
      "test/workers/cook-session-bootstrap.test.ts",
      "test/workers/cook-session-protocol.test.ts",
      "test/workers/d1-transient-retry.test.ts",
      "test/workers/saved-recipe-cutover-d1.test.ts",
      "test/workers/native-cook-session-recordings.test.ts",
      "scripts/bench/**",
      // Ouro UI's shipped tests need a real browser; vitest.ouro.config.ts runs them.
      ...OURO_UI_PATHS,
      OURO_BROWSER_TESTS,
    ],
    coverage: changedCoverage.length > 0 ? {
      enabled: true,
      provider: "istanbul",
      reporter: ["text"],
      include: changedCoverage,
      exclude: coverageExclude,
      thresholds: { ...fullThresholds, perFile: true },
    } : {
      provider: "istanbul",
      reporter: ["text", "json", "html"],
      include: isFocusedCoverageRun ? undefined : [...coverageInclude],
      exclude: coverageExclude,
      thresholds: isFocusedCoverageRun ? undefined : {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
  resolve: {
    alias: {
      "~": appDirectory,
      "@": componentsDirectory,
      // Only a build has this module. A coverage part (scripts/coverage-parts.mjs) reads workers/app.ts,
      // which imports it, even when the test that mocks it runs in the other part.
      "virtual:react-router/server-build": serverBuildStub,
    }
  }
});
