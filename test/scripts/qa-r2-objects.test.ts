import { describe, expect, it, vi } from "vitest";
import { buildQaR2DeleteArgs, buildQaR2GetArgs, isTransientR2ApiError, runCleanupCli } from "../../scripts/cleanup-local-qa-data.mjs";
import { PACED_GAP_MS, UNPACED_REQUESTS, withDirectQaR2 } from "../../scripts/qa-r2-objects.mjs";

const env = { CLOUDFLARE_API_TOKEN: "test-token", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) };
const missing = () => new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: "The specified key does not exist." }] }), { status: 404 });

function runner(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, more = {}) {
  const wrangler = vi.fn(async () => ({ stdout: "wrangler", stderr: "" }));
  return { wrangler, run: withDirectQaR2(wrangler, { env, fetchImpl: fetchImpl as typeof fetch, ...more }) };
}

describe("withDirectQaR2", () => {
  it("sends a QA photo's delete and check to Cloudflare's API without starting wrangler", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
    const { run, wrangler } = runner(fetchImpl);

    await run("pnpm", buildQaR2DeleteArgs("covers/a b#1.jpg"), {});
    await run("pnpm", buildQaR2GetArgs("covers/a b#1.jpg"), {});

    const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/r2/buckets/spoonjoy-photos-qa/objects/covers/a%20b%231.jpg`;
    expect(fetchImpl.mock.calls.map(([sentTo, init]) => [init.method, sentTo])).toEqual([["DELETE", url], ["GET", url]]);
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer test-token" });
    expect(wrangler).not.toHaveBeenCalled();
  });

  it("passes every other command to wrangler", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const { run, wrangler } = runner(fetchImpl);

    await run("pnpm", ["exec", "wrangler", "d1", "execute", "DB"], { encoding: "utf8" });
    await run("pnpm", ["exec", "wrangler", "r2", "object", "delete", "spoonjoy-photos/a.jpg", "--local"], {});
    await run("pnpm", ["exec", "wrangler", "r2", "object", "put", "spoonjoy-photos-qa/a.jpg", "--remote"], {});
    await run("pnpm", ["exec", "wrangler", "r2", "object", "delete", "spoonjoy-photos/a.jpg", "--remote"], {});
    await run("npx", buildQaR2DeleteArgs("a.jpg"), {});

    expect(wrangler).toHaveBeenCalledTimes(5);
    expect(wrangler).toHaveBeenNthCalledWith(1, "pnpm", ["exec", "wrangler", "d1", "execute", "DB"], { encoding: "utf8" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["covers/../profiles/chef/avatar.jpg", "./a.jpg"])("refuses the key %s, which a URL would resolve to another photo", async (key) => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const { run, wrangler } = runner(fetchImpl);
    await expect(run("pnpm", buildQaR2DeleteArgs(key), {})).rejects.toThrow(/relative segment/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(wrangler).not.toHaveBeenCalled();
  });

  it.each([{}, { CLOUDFLARE_API_TOKEN: "test-token" }])("leaves the photos to wrangler when the environment has no full credentials", (partial) => {
    const wrangler = vi.fn();
    expect(withDirectQaR2(wrangler, { env: partial })).toBe(wrangler);
  });

  it.each([
    ["a 503", async () => new Response("busy", { status: 503 }), true],
    ["a 429", async () => new Response("slow down", { status: 429 }), true],
    ["R2 refusing for a moment", async () => new Response('{"errors":[{"code": 10042}]}', { status: 403 }), true],
    ["a lost connection", async () => { throw new TypeError("fetch failed"); }, true],
    ["a connection that failed without an Error", async () => { throw "reset"; }, true],
    ["a refused token", async () => new Response('{"errors":[{"code": 10000}]}', { status: 403 }), false],
    ["a missing bucket", async () => new Response("The specified bucket does not exist.", { status: 404 }), false],
  ])("fails on %s in words the cleanup's retry understands", async (_name, fetchImpl, retried) => {
    const { run } = runner(fetchImpl);
    const error = await run("pnpm", buildQaR2DeleteArgs("a.jpg"), {}).then(() => null, (failure: Error) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(isTransientR2ApiError(error)).toBe(retried);
    expect(error!.message).not.toContain("test-token");
  });

  it("slows down after one run's worth of requests", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const { run } = runner(async () => new Response(null), { sleep, now: () => 1_000 });
    for (let index = 0; index < UNPACED_REQUESTS; index += 1) await run("pnpm", buildQaR2DeleteArgs("a.jpg"), {});
    expect(sleep).not.toHaveBeenCalled();
    for (let index = 0; index < 3; index += 1) await run("pnpm", buildQaR2DeleteArgs("a.jpg"), {});
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([0, PACED_GAP_MS, 2 * PACED_GAP_MS]);
  });

  it("waits on the real clock by default", async () => {
    const wrangler = vi.fn();
    const run = withDirectQaR2(wrangler, { env, fetchImpl: async () => new Response(null) });
    for (let index = 0; index < UNPACED_REQUESTS + 1; index += 1) await run("pnpm", buildQaR2DeleteArgs("a.jpg"), {});
    expect(wrangler).not.toHaveBeenCalled();
  });

  it("lets the cleanup delete a photo and prove it is gone", async () => {
    const photos = new Set(["profiles/codex-user/avatar.jpg"]);
    const d1 = async (_command: string, args: string[]) => {
      const rows = args.join(" ").includes("candidate_r2_keys") ? [...photos].map((key) => ({ action: "delete", key })) : [];
      return { stdout: JSON.stringify([{ success: true, results: rows }]), stderr: "" };
    };
    const fetchImpl = async (url: string, init: RequestInit) => {
      const key = url.split("/objects/")[1];
      if (init.method === "DELETE") return photos.delete(key) ? new Response("{}") : missing();
      return photos.has(key) ? new Response("photo") : missing();
    };
    let printed = "";
    const stream = { write: (text: string) => { printed += text; return true; } };

    await runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand: withDirectQaR2(d1, { env, fetchImpl: fetchImpl as typeof fetch }), stdout: stream as never, stderr: stream as never });

    expect(photos.size).toBe(0);
    expect(printed).toContain("Verified deleted QA R2 keys: profiles/codex-user/avatar.jpg");
  });
});
