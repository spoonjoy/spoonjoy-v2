// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { loader } from "~/routes/get";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const STORE = "https://apps.apple.com/app/id6787505444";

async function get(agent: string, query = "") {
  const request = new Request(`https://spoonjoy.app/get${query}`, { headers: { "user-agent": agent } });
  const response = await loader({ request, params: {}, context: {} } as never);
  expect(response.status).toBe(302);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.headers.get("location");
}

describe("/get", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends an Android phone to the page that says there is no app yet", async () => {
    expect(await get(ANDROID)).toBe("/android");
  });

  it("sends an iPhone and a computer to the App Store page, without asking Apple", async () => {
    const asked = vi.spyOn(globalThis, "fetch");
    expect(await get(IPHONE)).toBe(STORE);
    expect(await get(WINDOWS)).toBe(STORE);
    expect(asked).not.toHaveBeenCalled();
  });

  it("takes a household invite to its own page first", async () => {
    expect(await get(ANDROID, "?invite=abc123")).toBe("/join/abc123");
    expect(await get(IPHONE, "?invite=abc123")).toBe("/join/abc123");
  });
});
