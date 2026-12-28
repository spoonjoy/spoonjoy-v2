// @vitest-environment node
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { startCheck } from "../../workers/uptime-monitor/checks";
import monitor, { runUptimeCheck, type UptimeEnv } from "../../workers/uptime-monitor/index";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (type: "pkcs1" | "pkcs8") => privateKey.export({ type, format: "pem" }).toString();
const TOKENS = "https://api.github.com/app/installations/42/access_tokens";
const ISSUES = "https://api.github.com/repos/spoonjoy/spoonjoy-v2/issues";

/** Production is down, and the shared token is out of requests, as it was on 28 December. */
function outage(over: Partial<UptimeEnv> = {}, appAnswer = () => Response.json({ token: "app-token" }, { status: 201 })) {
  const store = new Map<string, string>();
  const env = {
    TARGET_BASE_URL: "https://spoonjoy.app",
    RECIPE_PATH: "/recipes/r1",
    GITHUB_REPOSITORY: "spoonjoy/spoonjoy-v2",
    APP_REPOSITORY: "spoonjoy/spoonjoy-apple",
    GITHUB_APP_CLIENT_ID: "Iv-test",
    GITHUB_APP_INSTALLATION_ID: "42",
    GITHUB_APP_PRIVATE_KEY: pem("pkcs8"),
    GITHUB_TOKEN: "shared-token",
    STATE: { get: async (key: string) => store.get(key) ?? null, put: async (key: string, value: string) => void store.set(key, value) },
    ...over,
  } as UptimeEnv;
  const sent: Array<{ url: string; auth: string; status: number }> = [];
  let refused = "shared-token";
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (!url.startsWith("https://api.github.com/")) return new Response("down", { status: 503 });
    const auth = new Headers(init.headers).get("authorization")!.replace("Bearer ", "");
    const response = url === TOKENS ? appAnswer() : auth === refused ? new Response("no", { status: 403 }) : url.endsWith("/dispatches") ? new Response(null, { status: 204 }) : Response.json({ number: 7 }, { status: 201 });
    sent.push({ url, auth, status: response.status });
    return response;
  }) as unknown as typeof fetch;
  return {
    sent,
    refuse: (token: string) => void (refused = token),
    minute: () => runUptimeCheck(env, { fetchImpl, log: vi.fn() }),
    start: () => startCheck(env, "mcp-oauth-canary.yml", { fetchImpl, log: vi.fn() }),
    page: async () => (await monitor.fetch(new Request("https://monitor.test/checks"), env)).text(),
  };
}

describe("the uptime monitor's sign-in to GitHub", () => {
  it("opens the outage's issue as its own app while the shared token is refused", async () => {
    const down = outage();
    await down.minute();
    expect(down.sent).toEqual([]);
    const { state } = await down.minute();

    expect(state.issueNumber).toBe(7);
    expect(down.sent.map(({ url, status }) => [url, status])).toEqual([[TOKENS, 201], [ISSUES, 201]]);
    expect(down.sent[1].auth).toBe("app-token");

    const [header, claims, signature] = down.sent[0].auth.split(".");
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), createPublicKey(privateKey), Buffer.from(signature, "base64url"))).toBe(true);
    const { iss, iat, exp } = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(iss).toBe("Iv-test");
    expect(iat).toBeLessThan(Date.now() / 1000);
    // GitHub refuses one that lasts over ten minutes.
    expect(exp - iat).toBeLessThanOrEqual(600);
  });

  it("starts the hourly checks as the app, and says so", async () => {
    const down = outage();
    await down.start();
    expect(down.sent.at(-1)).toMatchObject({ auth: "app-token", status: 204 });
    expect(await down.page()).toContain("signed in to GitHub as: the app\n");
  });

  it.each([
    ["GitHub refuses the app", {}, () => new Response("no", { status: 401 }), "the app couldn't sign in: GitHub answered 401"],
    ["the key is the kind GitHub gives, not converted", { GITHUB_APP_PRIVATE_KEY: pem("pkcs1") }, undefined, "the app couldn't sign in: "],
    ["the app has no key yet", { GITHUB_APP_PRIVATE_KEY: undefined }, undefined, "the app's key is not set"],
  ])("falls back to the shared token, and says why, when %s", async (_name, over, answer, why) => {
    const down = outage(over, answer);
    down.refuse("");
    await down.minute();
    expect((await down.minute()).state.issueNumber).toBe(7);
    expect(down.sent.at(-1)).toMatchObject({ url: ISSUES, auth: "shared-token" });
    await down.start();
    expect(await down.page()).toContain(`signed in to GitHub as: the shared token, because ${why}`);
  });

  it("sends a request again with the shared token when GitHub lets the app in but refuses what it asks", async () => {
    const down = outage();
    down.refuse("app-token");
    await down.minute();
    expect((await down.minute()).state.issueNumber).toBe(7);
    expect(down.sent.filter(({ url }) => url === ISSUES).map(({ auth, status }) => [auth, status])).toEqual([["app-token", 403], ["shared-token", 201]]);
    await down.start();
    expect(await down.page()).toContain("signed in to GitHub as: the shared token, because GitHub answered the app's POST /actions/workflows/mcp-oauth-canary.yml/dispatches with 403");
  });
});
