// test-changed: scans .github/workflows/
// Installs that compile better-sqlite3 use the headers that came with Node, so a dropped download
// from nodejs.org can't fail them (#1744).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

type Step = { name?: string; uses?: string; run?: string; if?: string };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

const STEP_NAME = "Use Node's own headers";
const WORKFLOWS = ".github/workflows";

// The headers step has to follow the last Setup Node.js before the install, or it names another Node's.
function installsIn(file: string, workflow: Workflow) {
  return Object.entries(workflow.jobs).flatMap(([job, { steps = [] }]) => steps.flatMap((step, index) => {
    if (!step.run?.includes("pnpm install") || step.run.includes("--ignore-scripts")) return [];
    const before = steps.slice(0, index);
    const setup = before.findLastIndex((earlier) => earlier.uses?.startsWith("actions/setup-node@"));
    const headers = before.slice(setup + 1).find((earlier) => earlier.name === STEP_NAME);
    return [{ job: `${file}/${job}`, install: step, hasSetup: setup >= 0, headers }];
  }));
}

const installs = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file)).flatMap((file) => (
  installsIn(file, parseDocument(readFileSync(join(WORKFLOWS, file), "utf8")).toJS() as Workflow)
));

describe("Node headers for installs that run build scripts", () => {
  it("come from Node itself before every such install, whenever the install runs", () => {
    expect(installs.map(({ job }) => job)).toEqual(expect.arrayContaining([
      "photo-variants.yml/qa", "photo-variants.yml/production", "production-deploy.yml/deploy",
    ]));
    for (const { job, install, hasSetup, headers } of installs) {
      expect(hasSetup, job).toBe(true);
      expect(headers, job).toBeDefined();
      expect(headers?.if, job).toBe(install.if);
      expect(headers?.run, job).toBe(installs[0].headers?.run);
    }
  });

  it("don't count when another Node is set up after them", () => {
    const setup = { uses: "actions/setup-node@0000" };
    const headers = { name: STEP_NAME, run: "echo" };
    const install = { run: "pnpm install --frozen-lockfile" };
    const found = (steps: Step[]) => installsIn("a.yml", { jobs: { b: { steps } } })[0].headers;

    expect(found([setup, headers, install])).toBe(headers);
    expect(found([headers, setup, install])).toBeUndefined();
    expect(found([setup, headers, setup, install])).toBeUndefined();
  });

  it("match the Node that runs", () => {
    const directory = mkdtempSync(join(tmpdir(), "node-headers-"));
    try {
      const envFile = join(directory, "env");
      execFileSync("bash", ["-e", "-o", "pipefail", "-c", installs[0].headers!.run!], {
        env: { ...process.env, GITHUB_ENV: envFile },
      });
      const [, nodedir] = readFileSync(envFile, "utf8").match(/^npm_config_nodedir=(.+)\n$/)!;
      const header = readFileSync(join(nodedir, "include/node/node_version.h"), "utf8");
      const version = ["MAJOR", "MINOR", "PATCH"].map((part) => header.match(new RegExp(`#define NODE_${part}_VERSION (\\d+)`))?.[1]);
      expect(version.join(".")).toBe(process.versions.node);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
