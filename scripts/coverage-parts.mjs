#!/usr/bin/env node
// The full unit coverage run, split across CI jobs (#635). `run` runs one part of the test files
// (COVERAGE_PART, 1 to COVERAGE_PARTS) and writes its results and coverage to .vitest-reports/.
// `merge` puts the parts' reports back together and holds the whole to vitest.config.ts's 100%.
// A part covers only its own tests' code, so `run` sets the thresholds aside. Vitest merges whatever
// reports it finds and says nothing of a missing part, so `merge` first checks that each is there.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInherited } from "./test-changed.mjs";

// How many parts .github/workflows/ci.yml's coverage-parts job runs.
export const COVERAGE_PARTS = 2;
export const REPORTS_FOLDER = ".vitest-reports";

const NO_THRESHOLDS = ["lines", "branches", "functions", "statements"].map((name) => `--coverage.thresholds.${name}=0`);

export function coverageParts(mode, { env = process.env, run = runInherited, listFolder = readdirSync } = {}) {
  if (mode === "run") {
    const part = Number(env.COVERAGE_PART);
    if (!Number.isInteger(part) || part < 1 || part > COVERAGE_PARTS) {
      throw new Error(`COVERAGE_PART must be a whole number from 1 to ${COVERAGE_PARTS}.`);
    }
    return run("pnpm", [
      "exec", "vitest", "run", "--coverage", `--shard=${part}/${COVERAGE_PARTS}`,
      "--reporter=default", "--reporter=blob", "--coverage.reporter=text-summary", ...NO_THRESHOLDS,
    ]);
  }
  if (mode === "merge") {
    const expected = Array.from({ length: COVERAGE_PARTS }, (_, index) => `blob-${index + 1}-${COVERAGE_PARTS}.json`);
    const found = listFolder(REPORTS_FOLDER).sort();
    if (found.join() !== expected.join()) {
      throw new Error(`${REPORTS_FOLDER} must hold exactly ${expected.join(", ")}, but holds ${found.join(", ") || "nothing"}.`);
    }
    return run("pnpm", ["exec", "vitest", "run", `--merge-reports=${REPORTS_FOLDER}`, "--coverage"]);
  }
  throw new Error("usage: coverage-parts.mjs run|merge");
}

/* istanbul ignore if -- @preserve CLI boundary delegates to the tested coverageParts above. */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = coverageParts(process.argv[2]);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
