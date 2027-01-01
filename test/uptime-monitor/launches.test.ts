// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import monitor, { type UptimeEnv } from "../../workers/uptime-monitor/index";
import { RELEASES_FRESH_MS, launchesPage, openMissedIssues, recordLaunch } from "../../workers/uptime-monitor/launches";

/** GitHub's own answer for spoonjoy-apple's builds, cut to what is read (26 December 2026). */
const DEPLOYMENTS = [
  { created_at: "2026-12-26T14:58:51Z", payload: { build: 178, platform: "mac" } },
  { created_at: "2026-12-26T12:22:47Z", payload: { build: 270, platform: "ios" } },
  { created_at: "2026-12-26T09:10:35Z", payload: { build: 269, platform: "ios" } },
];

const issues: Array<{ title: string; body: string; assignees?: string[] }> = [];
let store: Map<string, string>;
let env: UptimeEnv;
let clock: number;
let reads: number;
let down: boolean;
let releasesDown: boolean;
let expirations: number[];

const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/spoonjoy-apple/deployments")) {
    reads += 1;
    if (releasesDown) return new Response("denied", { status: 403 });
    return Response.json(DEPLOYMENTS);
  }
  if (url === "https://api.github.com/repos/spoonjoy/spoonjoy-v2/issues" && init?.method === "POST") {
    if (down) return new Response("down", { status: 502 });
    issues.push(JSON.parse(String(init.body)));
    return Response.json({ number: 500 + issues.length }, { status: 201 });
  }
  throw new Error(`unexpected request to ${url}`);
}) as unknown as typeof fetch;

const deps = { fetchImpl, now: () => clock };
const crash = { outcome: "crash_loop", platform: "ios", version: "1.3.4", build: "270", test: false };

beforeEach(() => {
  issues.length = 0;
  store = new Map();
  clock = Date.parse("2026-12-26T16:00:00Z");
  reads = 0;
  down = false;
  releasesDown = false;
  expirations = [];
  env = {
    TARGET_BASE_URL: "https://spoonjoy.app",
    RECIPE_PATH: "/recipes/r1",
    GITHUB_REPOSITORY: "spoonjoy/spoonjoy-v2",
    APP_REPOSITORY: "spoonjoy/spoonjoy-apple",
    GITHUB_TOKEN: "test-token",
    STATE: { get: async (key) => store.get(key) ?? null, put: async (key, value, options) => {
      if (options?.expirationTtl) expirations.push(options.expirationTtl);
      store.set(key, value);
    } },
  };
});

afterEach(() => vi.unstubAllGlobals());

describe("launch watch", () => {
  it("opens one issue for a released build that can't open, however many devices say so", async () => {
    expect(await recordLaunch(env, crash, deps)).toBe("trouble");
    expect(await recordLaunch(env, crash, deps)).toBe("known");
    expect(issues).toHaveLength(1);
    expect(issues[0].title).toBe("Spoonjoy 1.3.4 (270) for iPhone and iPad can't open on some devices");
    expect(issues[0].assignees).toBeUndefined();
    expect(issues[0].body).toContain("Not yet, as far as we've heard.");

    await recordLaunch(env, { ...crash, platform: "macos", build: "178" }, deps);
    expect(issues[1].title).toContain("(178) for Mac");
  });

  it("believes nobody about a build that was never released, or a report it can't read", async () => {
    expect(await recordLaunch(env, { ...crash, build: "99999" }, deps)).toBe("ignored");
    expect(await recordLaunch(env, { ...crash, platform: "macos" }, deps)).toBe("pending");
    for (const report of [
      { ...crash, platform: "android" },
      { ...crash, build: "270; @everyone" },
      { ...crash, version: "[click](https://example.com)" },
      { ...crash, outcome: "bored" },
      null,
    ]) {
      expect(await recordLaunch(env, report, deps)).toBe("ignored");
    }
    expect(issues).toHaveLength(0);
  });

  it("holds an unknown build when GitHub refuses the release list and retries after recovery", async () => {
    releasesDown = true;
    expect(await recordLaunch(env, crash, deps)).toBe("pending");
    expect(issues).toHaveLength(0);
    await expect(openMissedIssues(env, deps)).rejects.toThrow("returned 403");
    releasesDown = false;
    clock += RELEASES_FRESH_MS;
    await openMissedIssues(env, deps);
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(1);
    expect(issues[0].title).toContain("(270)");
  });

  it("holds reports missing from a fresh cached list, and checks them against refreshed releases", async () => {
    await recordLaunch(env, { ...crash, build: "999" }, deps);
    store.set("released-builds", JSON.stringify({ at: clock, builds: [] }));
    expect(await recordLaunch(env, crash, deps)).toBe("pending");
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(1);
  });

  it("bounds and expires unverified reports, without treating test or invalid reports as real crashes", async () => {
    releasesDown = true;
    expect(await recordLaunch(env, { ...crash, test: true }, deps)).toBe("ignored");
    expect(await recordLaunch(env, { ...crash, outcome: "invalid" }, deps)).toBe("ignored");
    for (let build = 0; build < 1100; build += 1) {
      await recordLaunch(env, { ...crash, build: String(build + 10000) }, deps);
    }
    expect(store.size).toBeLessThanOrEqual(1024);
    expect(expirations).toHaveLength(1100);
    expect(expirations.every((ttl) => ttl > 0 && ttl <= 7 * 24 * 60 * 60)).toBe(true);
    releasesDown = false;
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(0);
  });

  it("also defers opened reports and preserves them in the eventual crash alert", async () => {
    releasesDown = true;
    expect(await recordLaunch(env, { ...crash, outcome: "opened" }, deps)).toBe("pending");
    expect(await recordLaunch(env, crash, deps)).toBe("pending");
    releasesDown = false;
    await openMissedIssues(env, deps);
    expect(issues[0].body).toContain("Yes.");
  });

  it("retries a deferred crash if the issue cannot be opened after verification", async () => {
    releasesDown = true;
    await recordLaunch(env, crash, deps);
    releasesDown = false;
    down = true;
    await expect(openMissedIssues(env, deps)).rejects.toThrow("returned 502");
    down = false;
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(1);
  });

  it("asks GitHub for the released builds at most once a minute, however many made-up builds come", async () => {
    for (let build = 1000; build < 1020; build += 1) await recordLaunch(env, { ...crash, build: String(build) }, deps);
    expect(reads).toBe(1);
    clock += RELEASES_FRESH_MS;
    await recordLaunch(env, { ...crash, build: "270" }, deps);
    expect(reads).toBe(1);
    await recordLaunch(env, { ...crash, build: "271" }, deps);
    expect(reads).toBe(2);
  });

  it("marks a test as one, for the newest build only, and still alerts for a real report after it", async () => {
    expect(await recordLaunch(env, { ...crash, build: "269", test: true }, deps)).toBe("ignored");
    expect(await recordLaunch(env, { ...crash, test: true }, deps)).toBe("trouble");
    expect(await recordLaunch(env, { ...crash, test: true }, deps)).toBe("known");
    await recordLaunch(env, crash, deps);
    expect(issues.map(({ title }) => title.startsWith("Test: "))).toEqual([true, false]);
    expect(issues[0].body).toContain("This is a test");
  });

  it("never takes a test for trouble with the build", async () => {
    await recordLaunch(env, { ...crash, test: true }, deps);
    await openMissedIssues(env, deps);
    expect(issues.map(({ title }) => title.startsWith("Test: "))).toEqual([true]);
    expect(await launchesPage(env, deps)).not.toContain("can't open");
  });

  it("tries again later when GitHub doesn't take the issue", async () => {
    down = true;
    await expect(recordLaunch(env, crash, deps)).rejects.toThrow("returned 502");
    down = false;
    clock += RELEASES_FRESH_MS;
    await openMissedIssues(env, deps);
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(1);
    expect(reads).toBe(3);
  });

  it("retries known trouble even when refreshing the releases fails", async () => {
    down = true;
    await expect(recordLaunch(env, crash, deps)).rejects.toThrow("returned 502");
    down = false;
    releasesDown = true;
    await openMissedIssues(env, deps);
    expect(issues).toHaveLength(1);
  });

  it("says which builds nobody has opened, and gives no counts", async () => {
    await recordLaunch(env, { ...crash, outcome: "opened" }, deps);
    expect(await recordLaunch(env, { ...crash, outcome: "opened" }, deps)).toBe("known");
    await recordLaunch(env, crash, deps);
    expect(issues[0].body).toContain("Yes.");
    expect((await launchesPage(env, deps)).split("\n")).toEqual([
      "Spoonjoy for iPhone and iPad",
      "  build 270, sent 2026-12-26T12:22:47Z: has opened, can't open on some devices: https://github.com/spoonjoy/spoonjoy-v2/issues/501",
      "  build 269, sent 2026-12-26T09:10:35Z: not opened yet",
      "",
      "Spoonjoy for Mac",
      "  build 178, sent 2026-12-26T14:58:51Z: not opened yet",
      "",
    ]);
  });

  it("keeps quiet without a GitHub token", async () => {
    expect(await recordLaunch({ ...env, GITHUB_TOKEN: undefined }, crash, deps)).toBe("ignored");
  });

  it("answers the app Worker and a reader over HTTP", async () => {
    vi.stubGlobal("fetch", fetchImpl);
    const url = "https://launch-watch/launches";
    const posted = await monitor.fetch(new Request(url, { method: "POST", body: JSON.stringify(crash) }), env);
    expect(await posted.json()).toEqual({ result: "trouble" });
    expect(await (await monitor.fetch(new Request(url), env)).text()).toContain("build 270");
    expect(await (await monitor.fetch(new Request("https://launch-watch/"), env)).text()).toBe("spoonjoy uptime monitor\n");
  });
});
