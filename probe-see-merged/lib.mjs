import { chromium, webkit, devices } from "playwright";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import http from "node:http";

export const LABEL = process.env.LABEL ?? "run";
export const HOST = process.env.SEE_HOST ?? "localhost";
export const BASE = `http://${HOST}:9090`;
export const say = (...p) => console.log(p.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const words = (s) => `${s} ${randomBytes(3).toString("hex")}`;
mkdirSync("shots", { recursive: true });

// Everything goes through this proxy. An armed rule lets a matching request reach the server and drops only the
// answer ("lose"), or never passes it on ("offline"), or passes the answer on late ("slow").
// Connection: close, so a browser never quietly resends on a reused connection.
const rules = []; export const log = [];
export function arm(mode, match, times = 1, ms = 0) { const rule = { mode, match, times, ms, hits: 0 }; rules.push(rule); return rule; }
export const disarm = () => { rules.length = 0; };
http.createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
    const body = Buffer.concat(chunks);
    const rule = rules.find((r) => r.times > 0 && r.match(req, body.toString("latin1")));
    if (rule) { rule.times--; rule.hits++; }
    const entry = { method: req.method, url: req.url.replace(/token=[^&]+/, "token=…").slice(0, 110), mode: rule?.mode ?? "" };
    if (req.method !== "GET" || rule) log.push(entry);
    if (rule?.mode === "offline") return res.destroy();
    const up = http.request({ host: "127.0.0.1", port: 8080, method: req.method, path: req.url, headers: { ...req.headers, connection: "close" } }, (r) => {
      entry.status = r.statusCode; if (r.headers.location) entry.to = r.headers.location;
      const parts = []; r.on("data", (c) => parts.push(c)); r.on("end", async () => {
        if (rule?.mode === "lose") return res.destroy();
        if (rule?.mode === "slow") await wait(rule.ms);
        const headers = { ...r.headers, connection: "close" }; delete headers["transfer-encoding"]; headers["content-length"] = Buffer.concat(parts).length;
        res.writeHead(r.statusCode, headers); res.end(Buffer.concat(parts));
      });
      r.on("error", () => res.destroy());
    });
    up.on("error", (e) => { entry.error = String(e); res.destroy(); }); up.end(body);
  });
}).listen(9090);
export const post = (path) => (req) => req.method === "POST" && (path instanceof RegExp ? path.test(req.url) : req.url.split("?")[0].replace(/\.data$/, "") === path);

const engines = { chromium, webkit }; const browsers = {};
export const kinds = {
  computer: { engine: "chromium", viewport: { width: 1280, height: 800 } },
  phone: { ...devices["iPhone 14"], engine: "webkit", viewport: { width: 390, height: 664 } },
};
delete kinds.phone.defaultBrowserType;
export async function openDevice(kind, storageState) {
  const { engine, ...options } = kinds[kind]; browsers[engine] ??= await engines[engine].launch();
  const context = await browsers[engine].newContext({ ...options, storageState });
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => say("   pageerror", kind, String(e).slice(0, 200)));
  page.on("response", (r) => { if (r.status() >= 500) say("   server", r.status(), r.request().method(), new URL(r.url()).pathname); });
  return page;
}
export const closeAll = async () => { for (const b of Object.values(browsers)) await b.close(); };
export async function go(page, path) { await page.goto(BASE + path); await ready(page); }
export async function ready(page) { await page.waitForLoadState("load"); await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); }
export async function fillSignup(page, cook) {
  await page.locator('input[name="email"]').fill(cook.email); await page.locator('input[name="username"]').fill(cook.username);
  await page.locator('input[name="password"]').fill(cook.password); await page.locator('input[name="confirmPassword"]').fill(cook.password);
}
export function person() { const t = randomBytes(5).toString("hex"); return { username: `codex_e2e_v_${t}`, email: `codex-e2e-v-${t}@example.com`, password: `Pw-${randomBytes(12).toString("hex")}` }; }
export async function signUp(kind = "computer") {
  const cook = person(); cook.kind = kind; cook.page = await openDevice(kind); await go(cook.page, "/signup"); await fillSignup(cook.page, cook);
  await cook.page.getByRole("button", { name: "Sign up", exact: true }).click(); await cook.page.waitForURL((u) => !u.pathname.startsWith("/signup")); await ready(cook.page);
  const t = await call(null, "POST", "/auth/password/native", { emailOrUsername: cook.username, password: cook.password });
  cook.token = t.data?.access_token; if (!cook.token) say("no bearer", t.status, t.error);
  const made = await cook.page.context().request.post(`${BASE}/api/v1/tokens`, { headers: { Origin: BASE }, data: { name: "agent", scopes: ["kitchen:read", "kitchen:write", "shopping_list:read", "shopping_list:write", "recipes:read", "cookbooks:read"] } }).then((r) => r.json()).catch((e) => ({ e: String(e) }));
  cook.mcpToken = made.data?.token; if (!cook.mcpToken) say("no agent token", made);
  return cook;
}
export async function logIn(page, cook, password = cook.password) {
  await go(page, "/login"); await page.getByLabel("Username or email").fill(cook.username); await page.locator('input[name="password"]').fill(password);
  await page.getByRole("button", { name: /^Log in$/ }).click();
}
// Straight to the server, past the proxy.
const again = (send, what) => send().catch((e) => { if (e.cause?.message !== "other side closed") throw e; say("   the server had closed the connection; sent once more", what); return send(); });
export async function call(token, method, path, body, signal) {
  const r = await again(() => fetch(`http://127.0.0.1:8080/api/v1${path}`, { method, signal, headers: { host: `${HOST}:9090`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) }), `${method} ${path}`);
  const j = await r.json().catch(() => null); return { status: r.status, data: j?.data, error: j?.error?.code, message: j?.error?.message, headers: r.headers };
}
export const api = (cook, method, path, body) => call(cook?.token, method, path, method === "GET" ? undefined : { clientMutationId: randomUUID(), ...body });
let id = 0;
export async function mcp(cook, name, args = {}) {
  const r = await again(() => fetch("http://127.0.0.1:8080/mcp", { method: "POST", headers: { Authorization: `Bearer ${cook.mcpToken ?? cook.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: name === "tools/list" ? name : "tools/call", params: name === "tools/list" ? {} : { name, arguments: args } }) }), name);
  const t = await r.text(); const line = t.startsWith("{") ? t : (t.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
  try { return JSON.parse(line); } catch { return { status: r.status, text: t.slice(0, 300) }; }
}
export const mcpText = (a) => (a.result?.content?.map((c) => c.text).join(" ") ?? JSON.stringify(a)).replace(/\s+/g, " ");
export const makeRecipe = async (cook, title, more = {}) => { const r = await api(cook, "POST", "/recipes", { title, servings: "2", steps: [{ description: "Warm it through.", ingredients: [{ quantity: 1, unit: "cup", name: words("stock") }] }], ...more }); if (!r.data?.recipe) throw new Error(`makeRecipe ${r.status} ${r.error} ${r.message}`); return r.data.recipe; };
// What the page tells the person: alerts, statuses and messages.
export async function told(page, ms = 1500) {
  await wait(ms);
  return page.evaluate(() => { const s = new Set(); for (const e of document.querySelectorAll('[role=alert],[role=status],[role=alertdialog],[aria-label^=Notifications] [role=dialog],[aria-label^=Notifications] li,[data-ouro-control=toast]')) { const t = e.innerText?.replace(/\s+/g, " ").trim(); if (t && e.getClientRects().length) s.add(t); } return [...s].join(" / ").slice(0, 500); }).catch((e) => String(e).slice(0, 100));
}
let n = 0;
export async function shot(page, name) { await page.screenshot({ path: `shots/${LABEL}-${String(++n).padStart(3, "0")}-${name.replace(/[^\w-]+/g, "_")}.png` }).catch(() => {}); }
export const RESULT = (kase, kind, outcome) => say("RESULT |", kase, "|", kind, "|", outcome);
export async function part(kase, kind, page, body) {
  disarm(); const from = log.length;
  try { RESULT(kase, kind, await body()); } catch (e) { RESULT(kase, kind, `STOPPED ${String(e).split("\n").slice(0, 3).join(" ").slice(0, 320)} ${e.cause ?? ""} ${e.stack?.match(/\w+\.mjs:\d+:\d+/g) ?? ""}`); say("   told:", page ? await told(page, 0) : ""); if (page) await shot(page, `STOPPED-${kase}-${kind}`); }
  for (const l of log.slice(from).filter((l) => !/cook-sessions|csp|\/api\/v1\/native/.test(l.url)).slice(0, 14)) say("     ", l); disarm();
}
export async function begin() { const h = await call(null, "GET", "/health"); say("## ", LABEL, HOST, h.data?.sourceSha ?? h.data, new Date().toISOString()); }
