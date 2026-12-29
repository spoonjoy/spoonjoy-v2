// Tries #1598 as an agent does: adds a recipe to the shopping list at a scale over MCP, then reads the list back.
import { chromium } from "playwright";
import { createHash, randomBytes, randomUUID } from "node:crypto";
const [base, label] = process.argv.slice(2); const live = base.includes("spoonjoy.app");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hide = (s) => String(s).replace(/sj_[\w-]+/g, "<token>").replace(/https?:\/\/[^\s"\\]*(sig|upload)[^\s"\\]*/g, "<upload link>").replace(/[\w.-]+@example\.com/g, "<email>").replace(/codex_e2e_see_/g, "see_");
const say = (...p) => console.log(hide(p.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")).slice(0, 900));
const browser = await chromium.launch(); const cooks = [];
const ready = async (page) => { await page.waitForLoadState("load"); await page.waitForFunction(() => !("__reactRouterContext" in window) || document.documentElement.hasAttribute("data-hydrated")); };
async function web(url, options = {}) { for (let i = 0; ; i++) try { return await fetch(url, { redirect: "manual", ...options, headers: { Connection: "close", ...options.headers } }); } catch (e) { if (i > 3) throw e; await sleep(1000); } }
async function apiToken(cook, scopes) { const r = await cook.page.evaluate(async (scopes) => (await fetch("/api/v1/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "See it working", scopes }) })).json(), scopes); if (!r.data?.token) throw new Error(`no token: ${JSON.stringify(r.error)}`); return r.data.token; }
async function tool(token, name, args = {}) { const r = await rpc(token, "tools/call", { name, arguments: args }); const text = r.result?.content?.map((c) => c.text ?? "").join(""); let data; try { data = JSON.parse(text); } catch { /* plain words */ } return { status: r.status, error: r.error, isError: r.result?.isError, data: data?.data ?? data, text: text ?? JSON.stringify(r.error ?? r.raw) }; }
const ask = async (what, token, name, args) => { const r = await tool(token, name, args); say(`ASK ${what} ->`, r.status, r.error || r.isError ? "REFUSED" : "ok", r.text); return r; };
async function signUp(role) {
  if (live) await sleep(7000);
  const page = await (await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce" })).newPage(); page.setDefaultTimeout(20000);
  const t = randomBytes(5).toString("hex"), cook = { role, page, email: `codex-e2e-see-${t}@example.com`, username: `codex_e2e_see_${t}`, password: `Pw-${randomBytes(15).toString("hex")}` };
  await page.goto(`${base}/signup`); await ready(page);
  await page.locator('input[name="email"]').fill(cook.email); await page.locator('input[name="username"]').fill(cook.username);
  await page.locator('input[name="password"]').fill(cook.password); await page.locator('input[name="confirmPassword"]').fill(cook.password);
  await page.getByRole("button", { name: "Sign up", exact: true }).click(); await page.waitForURL((u) => !u.pathname.startsWith("/signup")); await ready(page); cooks.push(cook); return cook;
}
async function rpc(token, method, params) {
  const r = await web(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const t = await r.text(), line = t.split("\n").find((l) => l.startsWith("data:")); let j; try { j = JSON.parse(line ? line.slice(5) : t); } catch { j = { raw: t.slice(0, 200) }; } return { status: r.status, ...j };
}
const health = (await (await web(`${base}/api/v1/health`)).json()).data; say("COPY", base, health.sourceSha, new Date().toISOString());
const listed = (await rpc(null, "tools/list", {})).result?.tools ?? [];
const amounts = (r) => JSON.stringify((r.data?.items ?? r.data?.shoppingList?.items ?? r.data ?? []).map?.((i) => [i.name ?? i.ingredient, i.quantity, i.unit]) ?? r.text);
async function connect(cook, scope) { // as claude.ai: register, ask the person, trade the code
  const back = "http://localhost:9/callback", meta = await (await web(`${base}/.well-known/oauth-authorization-server`)).json(), resource = (await (await web(`${base}/.well-known/oauth-protected-resource/mcp`)).json()).resource;
  const client = await (await web(meta.registration_endpoint.replace(/^https?:\/\/[^/]+/, base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "See it working", redirect_uris: [back], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json();
  const secret = randomBytes(40).toString("base64url"), q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: back, code_challenge: createHash("sha256").update(secret).digest("base64url"), code_challenge_method: "S256", state: randomUUID(), resource }); if (scope) q.set("scope", scope);
  const p = await cook.page.context().newPage(); let landed; p.on("request", (r) => { if (r.url().startsWith(back)) landed = r.url(); });
  await p.goto(`${base}/oauth/authorize?${q}`).catch((e) => { if (!landed) throw e; }); await ready(p); const asks = (await p.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 700);
  if (!(await p.getByRole("button", { name: /approve access/i }).count())) { const at = new URL(landed ?? p.url()); if (at.searchParams.has("code")) at.searchParams.set("code", "<hidden>"); await p.close(); throw new Error(`no approve button; landed on ${at}; asked for ${scope ?? "nothing named"} at ${resource}; client ${client.client_id ? "registered" : JSON.stringify(client)}; page says: ${asks}`); } await p.getByRole("button", { name: /approve access/i }).click(); for (let i = 0; i < 100 && !landed; i++) await sleep(100); await p.close();
  const got = await (await web(`${base}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: new URL(landed).searchParams.get("code"), redirect_uri: back, client_id: client.client_id, code_verifier: secret, resource }) })).json();
  if (!got.access_token) throw new Error(`no connection: ${JSON.stringify(got)}`); return { token: got.access_token, scope: got.scope, asks };
}
let pass = 0, fail = 0; const failed = [];
const check = (name, ok, saw) => { ok ? pass++ : (fail++, failed.push(name)); say(ok ? "PASS" : "FAIL", name, "| saw:", saw); };
const items = async (token) => { const r = await tool(token, "get_shopping_list"); const l = r.data?.items ?? r.data?.shoppingList?.items; if (!l) throw new Error(`no list: ${r.text.slice(0, 300)}`); return l.filter((i) => !i.deletedAt); };
const list = async (token) => (await items(token)).map((i) => `${i.name ?? i.ingredient} ${i.quantity} ${i.unit}`).sort().join("; ");
const add = (token, args) => tool(token, "add_recipe_to_shopping_list", args);
const no = (r) => Boolean(r.error || r.isError || r.status >= 400);
const made = async (token, title, steps) => { const r = await tool(token, "create_recipe", { title, servings: "2", steps }); const id = r.data?.recipe?.id ?? r.data?.id; if (!id) throw new Error(`no recipe: ${r.text}`); return id; };
try {
  const cook = await signUp("cook"), friend = await signUp("friend"), scopes = ["kitchen:read", "kitchen:write"];
  const token = await apiToken(cook, scopes), theirs = await apiToken(friend, scopes);
  let agent = null; try { const c = await connect(cook, "kitchen:read kitchen:write"); agent = c.token; say("OAUTH connected:", c.scope); } catch (e) { say("OAUTH not connected:", String(e).slice(0, 400)); }
  const offered = (await rpc(agent ?? token, "tools/list", {})).result?.tools?.find((t) => t.name === "add_recipe_to_shopping_list");
  say("SCHEMA", Object.keys(offered?.inputSchema?.properties ?? {}).join(","), "| scaleFactor:", offered?.inputSchema?.properties?.scaleFactor ?? "none");
  const g = "grams", w = "whole";
  const id = await made(token, "Scale check", [{ description: "Mix.", ingredients: [{ name: "flour", quantity: 200, unit: g }, { name: "eggs", quantity: 3, unit: w }] }, { description: "Dust.", ingredients: [{ name: "flour", quantity: 50, unit: g }, { name: "milk", quantity: 0.25, unit: "cup" }] }]);
  const other = await made(theirs, "Friend's scale check", [{ description: "Boil.", ingredients: [{ name: "rice", quantity: 150, unit: g }] }]);
  const clear = async () => { const r = await tool(token, "clear_shopping_list", { items: "all" }); if (no(r)) throw new Error(`not cleared: ${r.text}`); const left = await list(token); if (left) throw new Error(`still listed: ${left}`); };
  const want = (n) => `eggs ${3 * n} whole; flour ${250 * n} grams; milk ${0.25 * n} cup`;
  for (const n of [2, 0.5, 1.5, 1, 10, undefined]) { await clear(); const r = await add(token, { recipeId: id, ...(n === undefined ? {} : { scaleFactor: n }) }); const saw = await list(token); check(`scale ${n ?? "left out"}`, !no(r) && saw === want(n ?? 1), no(r) ? `REFUSED ${r.text}` : saw); }
  if (agent) { await clear(); const r = await add(agent, { recipeId: id, scaleFactor: 2 }); const saw = await list(token); check("scale 2 as a connected agent (OAuth)", !no(r) && saw === want(2), no(r) ? `REFUSED ${r.text}` : saw); }
  { await clear(); const r = await web(`${base}/api/v1/shopping-list/add-from-recipe`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ clientMutationId: randomUUID(), recipeId: id, scaleFactor: 2 }) }); const saw = await list(token); check("the apps' own request at 2, for comparison", r.ok && saw === want(2), saw); }
  { await clear(); const r = await web(`${base}/api/tools/add_recipe_to_shopping_list`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ recipeId: id, scaleFactor: 2 }) }); const t = await r.text(), saw = await list(token); check("scale 2 over /api/tools", r.ok && saw === want(2), `${r.status} ${saw || t.slice(0, 250)}`); }
  { await clear(); await add(token, { recipeId: id, scaleFactor: 2 }); await add(token, { recipeId: id }); const saw = await list(token); check("2 and then as written makes 3", saw === want(3), saw); }
  { await clear(); const key = randomUUID(), a = await add(token, { recipeId: id, scaleFactor: 2, idempotencyKey: key }), b = await add(token, { recipeId: id, scaleFactor: 2, idempotencyKey: key }); let saw = await list(token); check("sent again with the same key, added once", !no(a) && !no(b) && saw === want(2), saw || a.text); const c = await add(token, { recipeId: id, scaleFactor: 3, idempotencyKey: key }); saw = await list(token); check("same key at another scale adds nothing more", !no(a) && saw === want(2), `${no(c) ? "REFUSED" : "ok"} ${c.text.slice(0, 200)} | ${saw}`); }
  { await clear(); await add(token, { recipeId: id }); for (const i of await items(token)) await tool(token, "remove_shopping_list_item", { itemId: i.id }); const gone = await list(token); const r = await add(token, { recipeId: id, scaleFactor: 2 }); const saw = await list(token); check("removed items come back at double", !gone && !no(r) && saw === want(2), saw || r.text); }
  { await clear(); await add(token, { recipeId: id }); const egg = (await items(token)).find((i) => (i.name ?? i.ingredient) === "eggs"); await tool(token, "set_shopping_list_item_checked", { itemId: egg.id, checked: true }); await add(token, { recipeId: id, scaleFactor: 2 }); say("LOOK a ticked item, then 2 more:", (await items(token)).map((i) => [i.name ?? i.ingredient, i.quantity, i.checked ?? i.checkedAt])); }
  { await clear(); const r = await add(token, { recipeId: other, scaleFactor: 2 }); const saw = await list(token); check("another cook's recipe at 2", !no(r) && saw === "rice 300 grams", saw || r.text); }
  await clear();
  for (const bad of [0, -1, "2", null, true, [2]]) { const r = await add(token, { recipeId: id, scaleFactor: bad }); const saw = await list(token); check(`scale ${JSON.stringify(bad)} is refused and adds nothing`, no(r) && saw === "", `${no(r) ? "REFUSED" : "ok"} ${r.text.slice(0, 220)} | list: ${saw || "empty"}`); if (saw) await clear(); }
  await clear(); await add(token, { recipeId: id, scaleFactor: 2 }); await cook.page.goto(`${base}/shopping-list`); await ready(cook.page); say("PAGE after 2:", (await cook.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 500));
  say(`TALLY ${pass} pass, ${fail} fail:`, failed.join(" / "));

} catch (e) { say("STOPPED", e.stack ?? e); process.exitCode = 1; }
finally {
  for (const c of cooks) try { const { page } = c; await page.goto(`${base}/account/settings`); await ready(page); await page.getByRole("button", { name: "Delete account…" }).click(); const box = page.getByTestId("delete-account"); const name = (await box.innerText()).match(/codex_e2e_see_\w+/)?.[0] ?? c.username; await box.locator('input[name="confirmUsername"]').pressSequentially(name); await box.locator('input[name="password"]').fill(c.password); await box.getByRole("button", { name: "Delete my account" }).click(); await page.waitForURL(/account\/deleted/); say("deleted", c.role); } catch (e) { say("NOT DELETED", c.role, c.username, String(e).slice(0, 160)); }
  await browser.close();
}
