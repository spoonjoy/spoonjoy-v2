import { describe, expect, it, vi } from "vitest";
import { probeEdge, probePaths } from "../../scripts/probe-qa-edge.mjs";

describe("QA edge probe", () => {
  it("chooses the login, sample cover and three built files", () => {
    expect(probePaths(["z.js", "b.css", "a.js", "c.js", ".hidden"])).toEqual([
      "/login", "/photos/samples/covers/squash-soup.jpg?w=256", "/assets/a.js", "/assets/b.css", "/assets/c.js",
    ]);
  });

  it("records 404s with time, ray and app-header distinction, and keeps measuring after errors", async () => {
    let clock = 0;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 404, headers: { "cf-ray": "ray-IAD" } }))
      .mockResolvedValueOnce(new Response("", { status: 404, headers: { "content-security-policy": "default-src 'self'" } }))
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValue(new Response("", { status: 200 }));
    const log = vi.fn();
    const sleep = vi.fn(async (ms: number) => { clock += ms; });

    await probeEdge({ baseUrl: "https://example.test", paths: ["/login", "/photo", "/asset"], fetchImpl, now: () => clock, sleep, log, durationMs: 10, intervalMs: 5 });

    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ connection: "close" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("1970-01-01T00:00:00.000Z /login 404 cf-ray ray-IAD"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("/photo 404 cf-ray none app-csp yes"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("404s 2"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("errors 1"));
  });
});
