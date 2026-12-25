import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { COVERAGE_PARTS, REPORTS_FOLDER, coverageParts } from "../../scripts/coverage-parts.mjs";

describe("the coverage run in parts", () => {
  it("runs one part with its report and without the thresholds", () => {
    const run = vi.fn(() => 3);

    expect(coverageParts("run", { env: { COVERAGE_PART: "2" }, run })).toBe(3);
    expect(run).toHaveBeenCalledExactlyOnceWith("pnpm", [
      "exec", "vitest", "run", "--coverage", "--shard=2/2", "--reporter=default", "--reporter=blob", "--coverage.reporter=text-summary",
      "--coverage.thresholds.lines=0", "--coverage.thresholds.branches=0", "--coverage.thresholds.functions=0", "--coverage.thresholds.statements=0",
    ]);
  });

  it.each([undefined, "", "0", "3", "1.5", "one"])("refuses the part %s", (part) => {
    const run = vi.fn();

    expect(() => coverageParts("run", { env: { COVERAGE_PART: part }, run })).toThrow("COVERAGE_PART must be a whole number from 1 to 2.");
    expect(run).not.toHaveBeenCalled();
  });

  it("merges the parts under the config's own thresholds", () => {
    const run = vi.fn(() => 0);

    expect(coverageParts("merge", { run, listFolder: () => ["blob-2-2.json", "blob-1-2.json"] })).toBe(0);
    expect(run).toHaveBeenCalledExactlyOnceWith("pnpm", ["exec", "vitest", "run", "--merge-reports=.vitest-reports", "--coverage"]);
  });

  it.each([
    [["blob-1-2.json"], "blob-1-2.json"],
    [["blob-1-2.json", "blob-2-2.json", "blob-3-3.json"], "blob-1-2.json, blob-2-2.json, blob-3-3.json"],
    [[], "nothing"],
  ])("refuses to merge %j", (files, holds) => {
    const run = vi.fn();

    expect(() => coverageParts("merge", { run, listFolder: () => files })).toThrow(
      `.vitest-reports must hold exactly blob-1-2.json, blob-2-2.json, but holds ${holds}.`,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses any other mode", () => {
    expect(() => coverageParts(undefined)).toThrow("usage: coverage-parts.mjs run|merge");
  });

  it("has a CI job for each part, and a coverage job that needs them all to pass", () => {
    const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
    const parts = Array.from({ length: COVERAGE_PARTS }, (_, index) => index + 1);

    expect(jobs["coverage-parts"].strategy).toEqual({ "fail-fast": false, matrix: { part: parts } });
    expect(jobs.coverage.needs).toEqual(["queue-tested", "coverage-parts"]);
    const runs = jobs.coverage.steps.map((step: { run?: string }) => step.run);
    expect(runs).toContain('test "${{ needs.coverage-parts.result }}" = "success"');
    expect(readFileSync(".gitignore", "utf8").split("\n")).toContain(`${REPORTS_FOLDER}/`);
  });
});
