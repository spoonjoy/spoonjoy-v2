import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

it("retries a failed Prisma engine load on a later request", async () => {
  expect(await (await SELF.fetch("https://test/isolation-check")).text()).toBe("1");
  const failure = await SELF.fetch("https://test/fail");
  expect(failure.status).toBe(500);
  expect(await failure.text()).toContain("injected load failure");

  const response = await SELF.fetch("https://test/query");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([{ answer: 42 }]);
});
