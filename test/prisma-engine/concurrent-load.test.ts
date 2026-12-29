import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

it("loads Prisma for concurrent requests", async () => {
  expect(await (await SELF.fetch("https://test/isolation-check")).text()).toBe("1");
  const firstRequest = SELF.fetch("https://test/slow");
  let started = false;
  for (let attempt = 0; attempt < 100 && !started; attempt++) {
    started = await (await SELF.fetch("https://test/status")).text() === "true";
    if (!started) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(started).toBe(true);
  const second = await SELF.fetch("https://test/query");
  expect(second.status).toBe(200);
  expect(await (await SELF.fetch("https://test/slow-finished")).text()).toBe("false");
  expect(await second.json()).toEqual([{ answer: 42 }]);
  const first = await firstRequest;
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual([{ answer: 42 }]);
}, 15_000);
