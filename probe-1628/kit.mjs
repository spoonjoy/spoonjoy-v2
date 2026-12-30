import { chromium, webkit, devices } from "playwright";
import { randomBytes, createECDH, randomUUID } from "node:crypto";
import ece from "http_ece";
import { mkdirSync, readFileSync } from "node:fs";
export const [base, label = "run"] = process.argv.slice(2);
const live = base.includes("spoonjoy.app");
const say = (...parts) => console.log(parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" "));
const shots = `shots/${label}`; mkdirSync(shots, { recursive: true });
const engines = { webkit, chromium };
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices["iPhone 14"].userAgent };
const browsers = {}; const engine = async (n) => (browsers[n] ??= await engines[n].launch());
const health = async () => { const r = await fetch(`${base}/api/v1/health`); const d = (await r.json()).data; return { sha: d.sourceSha, now: new Date().toISOString() }; };
const ready = async (page) => { await page.waitForLoadState("load"); await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); };
const cooks = [];
async function signUp(name, options = {}, kind = "webkit") {
  const context = await (await engine(kind)).newContext({ ...options });
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  const token = randomBytes(5).toString("hex");
  const cook = { name, username: `codex_e2e_v_${token}`, password: `Pw-${randomBytes(15).toString("hex")}`, context, page };
  if (live) { // an account made as docs/deployment.md says, because sign-up there mails a code
    await new Promise((r) => setTimeout(r, 6000));
    Object.assign(cook, JSON.parse(readFileSync(process.env.ACCOUNTS, "utf8"))[cooks.length]);
    await page.goto(`${base}/login`); await ready(page);
    await page.locator('input[name="identifier"]').fill(cook.email); await page.locator('input[name="password"]').fill(cook.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await page.waitForURL((u) => !u.pathname.startsWith("/login"));
    cooks.push(cook); await ready(page); return cook;
  }
  await page.goto(`${base}/signup`); await ready(page);
  await page.locator('input[name="email"]').fill(`codex-e2e-v-${token}@example.com`);
  await page.locator('input[name="username"]').fill(cook.username);
  await page.locator('input[name="password"]').fill(cook.password);
  await page.locator('input[name="confirmPassword"]').fill(cook.password);
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/signup"));
  cooks.push(cook); await ready(page); return cook;
}
async function api(cook, method, path, body) {
  const answer = await cook.page.evaluate(async ([m, p, b]) => {
    const r = await fetch(`/api/v1${p}`, { method: m, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p === "/tokens" ? b : { clientMutationId: crypto.randomUUID?.() ?? String(Math.random()), ...b }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [method, path, body ?? {}]);
  if (answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${JSON.stringify(answer.json?.error)}`);
  return answer.json.data;
}
const makeRecipe = async (cook, title) => (await api(cook, "POST", "/recipes", { title, servings: "2", steps: [{ description: "Warm it through.", ingredients: [{ quantity: 1, unit: "cup", name: "stock" }] }] })).recipe.id;
async function remove(cook) { // Settings, Delete account, as a person does it
  const { page } = cook;
  await page.goto(`${base}/account/settings`); await ready(page);
  await page.getByRole("button", { name: "Delete account…" }).click();
  const box = page.getByTestId("delete-account");
  await box.locator('input[name="confirmUsername"]').pressSequentially(cook.username);
  await box.locator('input[name="password"]').fill(cook.password);
  await box.getByRole("button", { name: "Delete my account" }).click();
  await page.waitForURL(/account\/deleted/);
  cook.gone = true;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (b) => b.toString("base64url");
const devicesOf = new Map(); const pushes = []; let ws, hello; const pending = new Map();
async function connect() { // a real Mozilla push client, as Firefox is
  ws = new WebSocket("wss://push.services.mozilla.com/"); 
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("push service unreachable")); });
  const ready = new Promise((r) => { hello = r; });
  ws.onclose = (e) => say("push socket closed", e.code, e.reason);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.messageType === "hello") hello(m);
    if (m.messageType === "register") pending.get(m.channelID)(m);
    if (m.messageType === "notification") {
      ws.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: m.channelID, version: m.version, code: 100 }] }));
      const d = devicesOf.get(m.channelID); let text;
      try {
        const h = m.headers ?? {}, raw = Buffer.from(m.data, "base64url");
        const opts = h.encoding === "aesgcm" ? { version: "aesgcm", salt: /salt="?([^;"]+)/.exec(h.encryption)[1], dh: /dh="?([^;,"]+)/.exec(h.crypto_key)[1] } : { version: "aes128gcm" };
        text = JSON.parse(ece.decrypt(raw, { ...opts, privateKey: d.ecdh, authSecret: d.auth }).toString());
      } catch (err) { text = { title: `could not read: ${String(err).slice(0, 80)}` }; }
      pushes.push({ to: d.name, at: Date.now(), ...text });
    }
  };
  ws.send(JSON.stringify({ messageType: "hello", use_webpush: true, broadcasts: {} }));
  say("push service", (await ready).status); setInterval(() => ws.send("{}"), 240000).unref();
}
async function device(cook, suffix = "") {
  const { key } = await (await fetch(`${base}/api/push/public-key`)).json();
  const channelID = randomUUID(), ecdh = createECDH("prime256v1"); ecdh.generateKeys(); const auth = randomBytes(16);
  devicesOf.set(channelID, { name: cook.name + suffix, ecdh, auth: b64(auth) });
  const answer = new Promise((r) => pending.set(channelID, r));
  ws.send(JSON.stringify({ messageType: "register", channelID, key }));
  const { pushEndpoint, status } = await answer; if (!pushEndpoint) throw new Error(`no endpoint: ${status}`);
  const r = await cook.page.evaluate(async (b) => { const r = await fetch("/api/push/subscriptions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }); return `${r.status} ${await r.text()}`; }, { endpoint: pushEndpoint, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } });
  if (!r.startsWith("201")) throw new Error(`subscribe: ${r}`);
}
export { live, say, shots, phone, browsers, health, ready, cooks, signUp, api, makeRecipe, remove, wait, pushes, connect, device };
