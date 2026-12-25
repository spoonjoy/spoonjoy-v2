import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectConsoleError } from "../warning-policy";
import packageJson from "../../package.json";
import { CHECKER, TEXT_FIX, defaultDeps, isCliEntry, main, pullRequestText, pullRequestUrl, runCliIfEntry } from "../../scripts/claims-pr.mjs";

const url = "https://api.github.com/repos/spoonjoy/spoonjoy-v2/pulls/7";
const event = { pull_request: { url, title: "The old title", body: "The old text.", user: { login: "arimendelow" } } };
const live = { title: "Adopt Ouro HX v1.2.0", body: "It installs 3 items.[^n]", user: { login: "arimendelow" } };
const answered = (pullRequest: object) => ({ status: 0, stdout: JSON.stringify(pullRequest), stderr: "" });

function setup(overrides: Record<string, unknown> = {}) {
  const io = { error: vi.fn() };
  const run = vi.fn().mockReturnValue({ status: 0 });
  const readFile = vi.fn().mockReturnValue(JSON.stringify(event));
  const revParse = vi.fn().mockReturnValue({ status: 0, stdout: "abc123\n", stderr: "" });
  const readPullRequest = vi.fn().mockReturnValue(answered(live));
  const env = { GITHUB_EVENT_PATH: "/event.json", PATH: "/bin" };
  return { io, run, readFile, readPullRequest, revParse, env, ...overrides };
}

describe("the pull request", () => {
  it("reads the title, body and author of a pull request, and empty text when they are missing", () => {
    expect(pullRequestText(live)).toEqual({ title: "Adopt Ouro HX v1.2.0", body: "It installs 3 items.[^n]", author: "arimendelow" });
    expect(pullRequestText({})).toEqual({ title: "", body: "", author: "" });
  });

  it("refuses an event that is not a pull request's", () => {
    expect(() => pullRequestUrl({ merge_group: {} })).toThrow("holds no pull_request event");
    expect(() => pullRequestUrl(null)).toThrow("holds no pull_request event");
  });
});

describe("main", () => {
  it("runs the ratchet, the title and body lint and the full check against the base commit", () => {
    const deps = setup();
    expect(main(deps)).toBe(0);
    expect(deps.readFile).toHaveBeenCalledWith("/event.json");
    expect(deps.readPullRequest).toHaveBeenCalledWith(url);
    expect(deps.run.mock.calls.map(([command, args]) => [command, args])).toEqual([
      [process.execPath, ["app/lib/ouro/claims-check.mjs", "ratchet"]],
      [process.execPath, ["app/lib/ouro/claims-check.mjs", "lint", "--pr"]],
      [process.execPath, ["app/lib/ouro/claims-check.mjs", "check", "--network=changed"]],
    ]);
    for (const [, , options] of deps.run.mock.calls) {
      expect(options.env).toEqual({
        GITHUB_EVENT_PATH: "/event.json",
        PATH: "/bin",
        CLAIMS_BASE_REF: "abc123",
        PR_TITLE: "Adopt Ouro HX v1.2.0",
        PR_BODY: "It installs 3 items.[^n]",
        PR_AUTHOR: "arimendelow",
      });
    }
  });

  it.each(["ratchet", "lint", "check"])("runs every required phase and fails when %s fails", (failedPhase) => {
    const run = vi.fn((_command: string, args: string[]) => ({ status: args[1] === failedPhase ? 1 : 0 }));
    const deps = setup({ run });
    expect(main(deps)).toBe(1);
    expect(run).toHaveBeenCalledTimes(3);
    expect(deps.io.error.mock.calls).toEqual(failedPhase === "lint" ? [[TEXT_FIX]] : []);
  });

  it("names a command package.json has, which gh ouro-pr also looks for", () => {
    expect(TEXT_FIX).toContain("pnpm run claims:lint ");
    expect(packageJson.scripts["claims:lint"]).toBe(`node ${CHECKER} lint`);
  });

  it("needs the event file", () => {
    const deps = setup({ env: {} });
    expect(main(deps)).toBe(2);
    expect(deps.io.error).toHaveBeenCalledWith("claims-pr: GITHUB_EVENT_PATH is not set; run it in a pull_request workflow.");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it.each([
    ["GitHub refuses", { status: 1, stderr: "gh: Not Found (HTTP 404)\n" }, "claims-pr: cannot read the pull request: gh: Not Found (HTTP 404)"],
    ["gh is missing", { status: null, error: new Error("spawnSync gh ENOENT") }, "claims-pr: cannot read the pull request: spawnSync gh ENOENT"],
    ["gh says nothing", { status: 1 }, "claims-pr: cannot read the pull request:"],
  ])("fails, rather than lint old text, when %s", (_label, answer, message) => {
    const deps = setup({ readPullRequest: vi.fn().mockReturnValue(answer) });
    expect(main(deps)).toBe(2);
    expect(deps.io.error).toHaveBeenCalledWith(message);
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("needs the base commit", () => {
    const deps = setup({ revParse: vi.fn().mockReturnValue({ status: 128, stdout: "", stderr: "fatal: no HEAD^1\n" }) });
    expect(main(deps)).toBe(2);
    expect(deps.io.error).toHaveBeenCalledWith("claims-pr: cannot read the base commit (HEAD^1): fatal: no HEAD^1");
    const silent = setup({ revParse: vi.fn().mockReturnValue({ status: 128, stdout: "" }) });
    expect(main(silent)).toBe(2);
    expect(silent.io.error).toHaveBeenCalledWith("claims-pr: cannot read the base commit (HEAD^1):");
  });
});

describe("defaults", () => {
  it("reads files, runs commands, reads the base commit and reports to the console", () => {
    const dir = mkdtempSync(join(tmpdir(), "claims-pr-"));
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    expect(JSON.parse(defaultDeps.readFile(join(dir, "event.json")))).toEqual(event);
    expect(defaultDeps.run(process.execPath, ["-e", "process.exit(3)"], {}).status).toBe(3);
    expect(typeof defaultDeps.revParse().status).toBe("number");
    expect(typeof defaultDeps.readPullRequest("--help")).toBe("object");
    expect(defaultDeps.io).toBe(console);
    expect(defaultDeps.env).toBe(process.env);
  });

  it("uses the defaults it is not given", () => {
    const run = vi.fn().mockReturnValue({ status: 0 });
    const dir = mkdtempSync(join(tmpdir(), "claims-pr-"));
    writeFileSync(join(dir, "event.json"), JSON.stringify(event));
    const revParse = vi.fn().mockReturnValue({ status: 0, stdout: "base\n" });
    expect(main({ env: { GITHUB_EVENT_PATH: join(dir, "event.json") }, run, readPullRequest: () => answered(live), revParse })).toBe(0);
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe("the command line", () => {
  it("runs nothing when imported, and only as the entry script", () => {
    expect(runCliIfEntry()).toBe(false);
    expect(isCliEntry("file:///repo/scripts/claims-pr.mjs", "/repo/scripts/claims-pr.mjs")).toBe(true);
    expect(isCliEntry("file:///repo/scripts/claims-pr.mjs", undefined)).toBe(false);
  });

  it("sets the exit code from main when it is the entry script", () => {
    const exitCode = process.exitCode;
    const runMain = vi.fn().mockReturnValue(1);
    expect(runCliIfEntry({ moduleUrl: "file:///repo/scripts/claims-pr.mjs", argv1: "/repo/scripts/claims-pr.mjs", runMain })).toBe(true);
    expect(process.exitCode).toBe(1);
    process.exitCode = exitCode;
  });

  it("runs main with the real dependencies by default", () => {
    const exitCode = process.exitCode;
    const eventPath = process.env.GITHUB_EVENT_PATH;
    delete process.env.GITHUB_EVENT_PATH;
    expectConsoleError("claims-pr: GITHUB_EVENT_PATH is not set; run it in a pull_request workflow.");
    try {
      expect(runCliIfEntry({ moduleUrl: "file:///repo/scripts/claims-pr.mjs", argv1: "/repo/scripts/claims-pr.mjs" })).toBe(true);
      expect(process.exitCode).toBe(2);
    } finally {
      if (eventPath !== undefined) process.env.GITHUB_EVENT_PATH = eventPath;
      process.exitCode = exitCode;
    }
  });
});
