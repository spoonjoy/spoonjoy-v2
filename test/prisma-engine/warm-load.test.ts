import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

it("detects when a previous request has already loaded Prisma", async () => {
  expect(await (await SELF.fetch("https://test/isolation-check")).text()).toBe("1");
  expect((await SELF.fetch("https://test/query")).status).toBe(200);
  expect((await SELF.fetch("https://test/fail")).status).toBe(200);
});
