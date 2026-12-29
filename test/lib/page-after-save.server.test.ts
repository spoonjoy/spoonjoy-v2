import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_READ_MS, pageAfterSave } from "~/lib/page-after-save.server";

afterEach(() => vi.useRealTimers());

describe("pageAfterSave", () => {
  it("gives the page's data", async () => {
    await expect(pageAfterSave(async () => ({ signups: "open" }))).resolves.toEqual({ signups: "open" });
  });

  it("leaves the save's answer without the page when the page can't be read", async () => {
    await expect(pageAfterSave(async () => { throw new Error("D1 is busy"); })).resolves.toBeUndefined();
  });

  it("answers without the page when reading it takes too long, and leaves no timer behind", async () => {
    vi.useFakeTimers();
    const answer = pageAfterSave(() => new Promise<never>(() => {}));
    await vi.advanceTimersByTimeAsync(PAGE_READ_MS);
    await expect(answer).resolves.toBeUndefined();
    await pageAfterSave(async () => ({}));
    expect(vi.getTimerCount()).toBe(0);
  });
});
