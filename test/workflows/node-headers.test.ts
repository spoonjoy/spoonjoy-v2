import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";

const actionPath = ".github/actions/node-headers";
const action = parseDocument(readFileSync(`${actionPath}/action.yml`, "utf8")).toJS();
const run = action.runs.steps[0].run as string;
const script = run.slice(run.indexOf("\n") + 1, run.lastIndexOf("\nNODE"));

function localHeaders(header: string, missing?: string) {
  const appendFileSync = vi.fn();
  const readFileSync = vi.fn((file: string) => {
    if (file.endsWith(missing ?? "/absent")) throw new Error("Missing local header");
    return file.endsWith("node_version.h") ? header : "";
  });
  const execute = () => runInNewContext(script, {
    require: (name: string) => {
      if (name === "node:path") return path;
      if (name === "node:fs") return {
        appendFileSync,
        readFileSync,
        realpathSync: () => "/toolcache/node/bin/node",
      };
      throw new Error(`Unexpected module ${name}`);
    },
    process: {
      execPath: "/symlink/node",
      versions: { node: "22.24.0" },
      env: { GITHUB_ENV: "/job/env" },
    },
  });
  return { execute, appendFileSync, readFileSync };
}

const header = "#define NODE_MAJOR_VERSION 22\n#define NODE_MINOR_VERSION 24\n#define NODE_PATCH_VERSION 0\n";

describe("local Node headers for workflow installs", () => {
  it("uses the real Node installation only after checking its version and build files", () => {
    const setup = localHeaders(header);
    setup.execute();
    expect(setup.readFileSync.mock.calls.map(([file]) => file)).toEqual([
      "/toolcache/node/include/node/node_version.h",
      "/toolcache/node/include/node/node.h",
      "/toolcache/node/include/node/common.gypi",
      "/toolcache/node/include/node/config.gypi",
    ]);
    expect(setup.appendFileSync).toHaveBeenCalledExactlyOnceWith(
      "/job/env", "npm_config_nodedir=/toolcache/node\n",
    );
  });

  it.each(["MAJOR", "MINOR", "PATCH"])("rejects a missing %s version instead of downloading headers", part => {
    const setup = localHeaders(header.replace(new RegExp(`#define NODE_${part}_VERSION \\d+\\n`), ""));
    expect(setup.execute).toThrow(`Missing NODE_${part}_VERSION`);
    expect(setup.appendFileSync).not.toHaveBeenCalled();
  });

  it("rejects headers for a different Node patch version", () => {
    const setup = localHeaders(header.replace("PATCH_VERSION 0", "PATCH_VERSION 1"));
    expect(setup.execute).toThrow("Local Node headers 22.24.1 do not match Node 22.24.0");
    expect(setup.appendFileSync).not.toHaveBeenCalled();
  });

  it.each(["node_version.h", "node.h", "common.gypi", "config.gypi"])("fails when %s is absent", missing => {
    const setup = localHeaders(header, missing);
    expect(setup.execute).toThrow("Missing local header");
    expect(setup.appendFileSync).not.toHaveBeenCalled();
  });

  it("runs the composite shell step with the current Node installation", () => {
    const directory = mkdtempSync(join(tmpdir(), "node-headers-"));
    const envFile = join(directory, "env");
    try {
      execFileSync("bash", ["-e", "-o", "pipefail", "-c", run], {
        env: { ...process.env, GITHUB_ENV: envFile },
      });
      expect(readFileSync(envFile, "utf8")).toBe(
        `npm_config_nodedir=${path.dirname(path.dirname(process.execPath))}\n`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("prepares every script-enabled hosted install, preserving conditions and failures", () => {
    const installs: string[] = [];
    for (const file of readdirSync(".github/workflows").filter(file => /\.ya?ml$/.test(file))) {
      const workflow = parseDocument(readFileSync(`.github/workflows/${file}`, "utf8")).toJS();
      for (const [jobName, job] of Object.entries(workflow.jobs) as Array<[string, {
        steps?: Array<{ uses?: string; run?: string; if?: string; "continue-on-error"?: boolean }>;
      }]>) {
        const steps = job.steps ?? [];
        steps.forEach((step, index) => {
          if (!step.run?.includes("pnpm install") || step.run.includes("--ignore-scripts")) return;
          installs.push(`${file}/${jobName}`);
          const setupIndex = steps.findIndex(previous => previous.uses === `./${actionPath}`);
          expect(setupIndex, `${file}/${jobName}`).toBeGreaterThan(-1);
          expect(setupIndex, `${file}/${jobName}`).toBeLessThan(index);
          expect(steps[setupIndex].if).toBe(step.if);
          expect(step["continue-on-error"]).not.toBe(true);
          expect(step.run).not.toMatch(/pnpm install[^\n]*(?:\|\| true|--ignore-scripts)/);
        });
      }
    }
    expect(installs).toContain("photo-variants.yml/qa");
    expect(installs).toContain("photo-variants.yml/production");
    expect(installs).toContain("self-host-image.yml/image");
    expect(installs).toHaveLength(21);
  });
});
