import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

it("loads Prisma in a later request after the request that began loading has ended", async () => {
  expect(await (await SELF.fetch("https://test/isolation-check")).text()).toBe("1");
  expect(await (await SELF.fetch("https://test/abandon")).text()).toBe("load started");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await (await SELF.fetch("https://test/abandon-finished")).text()).toBe("false");
  const response = await SELF.fetch("https://test/query", { signal: AbortSignal.timeout(3_000) });
  expect(await response.json()).toEqual([{ answer: 42 }]);
}, 5_000);
