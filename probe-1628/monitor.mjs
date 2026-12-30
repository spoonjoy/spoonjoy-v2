// Runs the monitor Worker's real code in workerd, minute by minute, against a stand-in for GitHub and for a site that is down.
import { createRequire } from "node:module";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
const here = createRequire(`${process.cwd()}/x.js`);
const require = createRequire(here.resolve("wrangler/package.json"));
const { Miniflare, Response } = require("miniflare"); const { buildSync } = require("esbuild");
const [dir, label] = process.argv.slice(2);
const say = (...p) => console.log(p.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
const script = buildSync({ stdin: { contents: `export { default } from "./index.ts"`, resolveDir: `${dir}/workers/uptime-monitor` }, bundle: true, format: "esm", write: false }).outputFiles[0].text;
const vars = JSON.parse(readFileSync(`${dir}/workers/uptime-monitor/wrangler.json`, "utf8")).vars;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const refused = () => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1500) });
async function scenario(name, { minutes, key = true, world, each }) {
  let minute = 0; const calls = [];
  const mf = new Miniflare({
    modules: true, script, compatibilityDate: "2026-05-01", kvNamespaces: ["STATE"],
    bindings: { ...vars, GITHUB_TOKEN: "shared", ...(key ? { GITHUB_APP_PRIVATE_KEY: privateKey } : {}) },
    outboundService: async (request) => {
      const url = new URL(request.url), now = world(minute);
      if (url.host === "spoonjoy.app") {
        if (now.down) return new Response("down", { status: 503 });
        if (url.pathname === "/api/v1/health") return json({ ok: true });
        if (url.pathname === "/health/ready") return json({ status: "ready" });
        return new Response("<html></html>", { headers: { "content-type": "text/html" } });
      }
      const auth = (request.headers.get("authorization") ?? "").replace("Bearer ", "");
      if (url.pathname.startsWith("/app/installations/")) {
        const [h, c, s] = auth.split(".");
        const good = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s ?? "", "base64url")) && JSON.parse(Buffer.from(c, "base64url")).iss === vars.GITHUB_APP_CLIENT_ID;
        return now.appSignIn === "fails" || !good ? json({}, 401) : json({ token: "app" }, 201);
      }
      const who = auth === "app" ? "app" : "shared";
      if (url.pathname.includes("/deployments")) {
        calls.push(`minute ${minute}: read the released builds as ${who} -> ${now.sharedOut ? "refused 403" : "answered"}`);
        return now.sharedOut ? refused() : json([{ created_at: "2026-12-28T10:00:00Z", payload: { build: 900, platform: "ios" } }]);
      }
      if (!url.pathname.includes("/issues")) return new Response(null, { status: 204 });
      const out = who === "app" ? now.appOut : now.sharedOut;
      calls.push(`minute ${minute}: ${request.method} ${url.pathname.split("/").slice(4).join("/")} as ${who} -> ${out ? "refused 403" : "taken"}`);
      return out ? refused() : json({ number: 1 }, 201);
    },
  });
  const worker = await mf.getWorker();
  for (minute = 1; minute <= minutes; minute++) {
    await worker.scheduled({ cron: "* * * * *", scheduledTime: new Date(1798440060000) });
    await each?.(mf, worker, minute, (line) => calls.push(`minute ${minute}: ${line}`));
    await new Promise((r) => setTimeout(r, 300));
  }
  const when = (re) => calls.find((c) => re.test(c) && c.endsWith("taken"))?.split(":")[0] ?? "never";
  say("RESULT", label, name, { opened: when(/POST issues as/), closed: when(/PATCH/), issuesOpened: calls.filter((c) => /POST issues as .*taken/.test(c)).length });
  for (const c of calls) say("    ", c);
  await mf.dispose();
}
await scenario("REPORTED outage from minute 1, shared account out until minute 9", { minutes: 12, world: (m) => ({ down: true, sharedOut: m < 9 }) });
await scenario("outage with requests left everywhere", { minutes: 4, world: () => ({ down: true }) });
await scenario("site back at minute 5 while the shared account is out from minute 3 to 9", { minutes: 12, world: (m) => ({ down: m < 5, sharedOut: m >= 3 && m < 9 }) });
await scenario("the app can't sign in, shared account fine", { minutes: 4, world: () => ({ down: true, appSignIn: "fails" }) });
await scenario("the app's key is missing, shared account fine", { minutes: 4, key: false, world: () => ({ down: true }) });
await scenario("the app is out, shared account fine", { minutes: 4, world: () => ({ down: true, appOut: true }) });
await scenario("both are out until minute 6", { minutes: 8, world: (m) => ({ down: true, appOut: m < 6, sharedOut: m < 6 }) });
const report = (from) => async (mf, worker, minute, note) => {
  if (minute === from) {
    const r = await mf.dispatchFetch("http://monitor/launches", { method: "POST", body: JSON.stringify({ outcome: "crash_loop", platform: "ios", version: "1.2", build: "900" }) }).catch((e) => ({ status: 0, text: async () => String(e) }));
    note(`a new iPhone build says it can't open -> ${r.status} ${(await r.text()).split("\n")[0].slice(0, 160)}`);
  }
  if (minute === 7) { await worker.scheduled({ cron: "23 * * * *" }); note("hourly run over"); }
};
await scenario("a new iPhone build can't open, shared account fine", { minutes: 8, world: () => ({}), each: report(2) });
await scenario("a new iPhone build can't open, shared account out until minute 5", { minutes: 8, world: (m) => ({ sharedOut: m < 5 }), each: report(2) });
process.exit(0);
