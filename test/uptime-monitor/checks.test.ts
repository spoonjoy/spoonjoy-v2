// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import monitor, { type UptimeEnv } from "../../workers/uptime-monitor/index";
import { startCheck, startMissedChecks } from "../../workers/uptime-monitor/checks";

const CANARY = "mcp-oauth-canary.yml";
const AUDIT = "mcp-oauth-d1-audit.yml";
const at = (time: string) => Date.parse(`2026-12-28T${time}Z`);

function setup({ token = "test-token" as string | undefined } = {}) {
  const store = new Map<string, string>();
  const started: string[] = [];
  let answer = () => new Response(null, { status: 204 });
  const env = {
    GITHUB_REPOSITORY: "spoonjoy/spoonjoy-v2",
    GITHUB_TOKEN: token,
    STATE: { get: async (key: string) => store.get(key) ?? null, put: async (key: string, value: string) => void store.set(key, value) },
  } as unknown as UptimeEnv;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const response = answer();
    if (response.ok) started.push(`${init.method} ${url} ${init.body}`);
    return response;
  }) as unknown as typeof fetch;
  const deps = (time: string) => ({ fetchImpl, now: () => at(time), log: vi.fn() });
  return {
    refuse: (headers: Record<string, string> = {}) => void (answer = () => new Response("no", { status: 403, headers })),
    accept: () => void (answer = () => new Response(null, { status: 204 })),
    names: () => started.splice(0).map((call) => call.match(/workflows\/(.+)\/dispatches/)?.[1]),
    calls: () => started,
    cron: (workflow: string, time: string) => startCheck(env, workflow, deps(time)),
    minute: (time: string) => startMissedChecks(env, at(time), deps(time)),
    page: async () => (await monitor.fetch(new Request("https://monitor.test/checks"), env)).text(),
  };
}

describe("hourly checks", () => {
  it("starts the workflow on main, and leaves it alone until its next hour", async () => {
    const monitor = setup();
    await monitor.cron(AUDIT, "04:53:05");
    await monitor.cron(CANARY, "05:23:05");
    expect(monitor.calls()[1]).toBe(`POST https://api.github.com/repos/spoonjoy/spoonjoy-v2/actions/workflows/${CANARY}/dispatches {"ref":"main","inputs":{"started_by":"uptime-monitor"}}`);
    monitor.names();
    for (const time of ["05:25:00", "05:50:00"]) await monitor.minute(time);
    expect(monitor.names()).toEqual([]);
    expect(await monitor.page()).toContain(`${CANARY}, due hourly at :23\n  last started: 2026-12-28T05:23:05.000Z\n  signed in to GitHub as: the shared token, because GitHub App credentials are not configured\n  last failure: none kept`);
  });

  it("tries a refused start again every five minutes until GitHub takes it, and says why it was refused", async () => {
    const monitor = setup();
    await monitor.cron(AUDIT, "04:53:05");
    monitor.names();
    monitor.refuse({ "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(at("05:28:00") / 1000) });
    await monitor.cron(CANARY, "05:23:05");
    await monitor.minute("05:25:00");
    expect(await monitor.page()).toContain("last failure: 2026-12-28T05:25:00.000Z, GitHub POST /actions/workflows/mcp-oauth-canary.yml/dispatches returned 403, with none of its 5000 requests left until 2026-12-28T05:28:00.000Z");
    monitor.accept();
    await monitor.minute("05:29:00");
    expect(monitor.names()).toEqual([]);
    await monitor.minute("05:30:00");
    await monitor.minute("05:35:00");
    expect(monitor.names()).toEqual([CANARY]);
    expect(await monitor.page()).toContain("last started: 2026-12-28T05:30:00.000Z, on a retry");
  });

  it("starts a check whose own cron never ran", async () => {
    const monitor = setup();
    await monitor.cron(CANARY, "04:23:05");
    await monitor.cron(AUDIT, "04:53:05");
    monitor.names();
    await monitor.minute("05:20:00");
    expect(monitor.names()).toEqual([]);
    await monitor.minute("05:25:00");
    expect(monitor.names()).toEqual([CANARY]);
  });

  it("shows a request to slow down, a plain refusal and a missing token as different failures", async () => {
    const monitor = setup();
    expect(await monitor.page()).toContain("last started: not yet");
    monitor.refuse({ "retry-after": "60" });
    await monitor.cron(CANARY, "05:23:05");
    expect(await monitor.page()).toContain("returned 403, asking to wait 60 s");
    monitor.refuse({ "x-ratelimit-remaining": "12" });
    await monitor.cron(CANARY, "05:23:05");
    expect(await monitor.page()).toMatch(/returned 403, signed in as the shared token/);

    const unset = setup({ token: "" });
    await unset.cron(CANARY, "05:23:05");
    expect(await unset.page()).toContain("GITHUB_TOKEN is not set");
  });
});
