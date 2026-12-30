// @vitest-environment node
import type { AppLoadContext } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_READ_MS, pageAfterSave } from "~/lib/page-after-save.server";

const request = new Request("https://spoonjoy.test/plan?week=2026-12-28", { method: "POST" });
const args = (cloudflare?: unknown) => ({ request, context: { cloudflare } as AppLoadContext });
const reporting = () => {
  const sent = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
  const waitUntil = vi.fn();
  return { sent, waitUntil, args: args({ env: { POSTHOG_KEY: "ph_test" }, ctx: { waitUntil } }) };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pageAfterSave", () => {
  it("gives the page's data", async () => {
    await expect(pageAfterSave(async () => ({ signups: "open" }), args())).resolves.toEqual({ signups: "open" });
  });

  it("leaves the save's answer without the page when the page can't be read", async () => {
    await expect(pageAfterSave(async () => { throw new Error("D1 is busy"); }, args())).resolves.toBeUndefined();
  });

  it("reports a page that can't be read, without holding the answer for the report", async () => {
    const { sent, waitUntil, args } = reporting();
    await expect(pageAfterSave(async () => { throw new Error("D1 is busy"); }, args)).resolves.toBeUndefined();
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0]![0];
    expect(sent).toHaveBeenCalledTimes(1);
    const { event, properties } = JSON.parse(String(sent.mock.calls[0]![1]?.body)) as { event: string; properties: Record<string, unknown> };
    expect(event).toBe("$exception");
    expect(properties).toMatchObject({ $exception_message: "D1 is busy", route: "/plan", method: "POST", stage: "page_after_save" });
  });

  it("reports nothing when the page refuses the person", async () => {
    const { sent, waitUntil, args } = reporting();
    await expect(pageAfterSave(async () => { throw new Response("Household not found", { status: 404 }); }, args)).resolves.toBeUndefined();
    expect(waitUntil).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it("answers without the page when reading it takes too long, and leaves no timer behind", async () => {
    vi.useFakeTimers();
    const answer = pageAfterSave(() => new Promise<never>(() => {}), args());
    await vi.advanceTimersByTimeAsync(PAGE_READ_MS);
    await expect(answer).resolves.toBeUndefined();
    await pageAfterSave(async () => ({}), args());
    expect(vi.getTimerCount()).toBe(0);
  });
});
