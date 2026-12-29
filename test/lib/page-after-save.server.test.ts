import { describe, expect, it } from "vitest";
import { pageAfterSave } from "~/lib/page-after-save.server";

describe("pageAfterSave", () => {
  it("gives the page's data", async () => {
    await expect(pageAfterSave(async () => ({ signups: "open" }))).resolves.toEqual({ signups: "open" });
  });

  it("leaves the save's answer without the page when the page can't be read", async () => {
    await expect(pageAfterSave(async () => { throw new Error("D1 is busy"); })).resolves.toBeUndefined();
  });
});
