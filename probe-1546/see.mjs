import { spawnSync } from "node:child_process";
import { chromium, webkit, devices } from "playwright";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [base, what, label = "run"] = process.argv.slice(2);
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
  const cook = { name, username: `codex_see_${token}`, password: `Pw-${randomBytes(15).toString("hex")}`, context, page };
  if (live) await new Promise((r) => setTimeout(r, 6000)); // under the site's 20 sign-ups a minute
  await page.goto(`${base}/signup`); await ready(page);
  await page.locator('input[name="email"]').fill(`codex-see-${token}@example.com`);
  await page.locator('input[name="username"]').fill(cook.username);
  await page.locator('input[name="password"]').fill(cook.password);
  await page.locator('input[name="confirmPassword"]').fill(cook.password);
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/signup"));
  cooks.push(cook); await ready(page); return cook;
}
async function api(cook, method, path, body) {
  const answer = await cook.page.evaluate(async ([m, p, b]) => {
    const r = await fetch(`/api/v1${p}`, { method: m, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientMutationId: crypto.randomUUID?.() ?? String(Math.random()), ...b }) });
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
const dayIn = (zone) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: zone }).format(new Date());
const file = (s) => s.replace(/[^\w.]+/g, "-");
const HOLD = Number(process.env.HOLD ?? 4000);
// Ways: normal (press at once), held (second load slow, press early), mash (press on every frame from first draw),
// note / enter (a note, pressed or Enter in its title while held), double (two fast presses once free), menu (from the recipe's menu, held),
// moved (known zone, since travelled, held), day (Add from a chosen day, held), fail / lost (second load answers 500 / never arrives), nocookie (the page can't save a cookie)
async function plan() {
  for (const kind of (process.env.KINDS ?? "webkit,chromium").split(",")) for (const zone of (process.env.ZONES ?? "Pacific/Kiritimati").split(",")) for (const way of process.env.WAYS.split(",")) {
    const name = `${kind} ${zone} ${way}`; let cook;
    const options = { serviceWorkers: "block", ...(kind === "webkit" ? phone : { viewport: { width: 1280, height: 800 } }) };
    try {
      cook = await signUp(name, { ...options, timezoneId: way === "moved" ? (process.env.HOME_ZONE ?? "UTC") : zone }, kind);
      const tag = randomBytes(3).toString("hex"), id = await makeRecipe(cook, `See soup ${tag}`);
      if (way === "moved") {
        await cook.page.goto(`${base}/plan`); await ready(cook.page); await cook.page.waitForTimeout(1500);
        const state = await cook.context.storageState(); await cook.context.close();
        cook.context = await (await engine(kind)).newContext({ ...options, timezoneId: zone, storageState: state }); cook.page = await cook.context.newPage(); cook.page.setDefaultTimeout(20000);
      }
      const { page } = cook; let held = 0, posts = 0; const got = { today: dayIn(zone), server: dayIn("UTC") };
      page.on("request", (r) => { if (r.method() === "POST" && /\/plan/.test(r.url())) posts++; });
      await page.addInitScript((opts) => {
        window.__seen = []; let last; const t = () => Math.round(performance.now());
        const look = () => {
          const d = [...document.querySelectorAll("[role=dialog]")].find((e) => /^Add to /.test(e.querySelector("h1,h2,h3")?.textContent ?? ""));
          const b = d && [...d.querySelectorAll("button")].find((x) => /^Add(ing)?\b/.test((x.textContent || "").trim()) || x.type === "submit");
          const now = d ? `${d.querySelector("h1,h2,h3").textContent} | ${b ? `${b.textContent.trim()} busy=${b.getAttribute("aria-busy")} off=${b.disabled || b.getAttribute("aria-disabled")}` : "no button"}` : "no sheet";
          if (now !== last) { last = now; window.__seen.push(`${t()}ms ${now}`); }
          if (opts.mash && b && !window.__stop) { window.__presses = (window.__presses ?? 0) + 1; b.click(); }
          requestAnimationFrame(look);
        }; look();
        if (opts.nocookie) { const p = Object.getOwnPropertyDescriptor(Document.prototype, "cookie"); Object.defineProperty(document, "cookie", { get: () => p.get.call(document), set() {} }); }
      }, { mash: way === "mash", nocookie: way === "nocookie" });
      if (!["normal", "nocookie", "double"].includes(way)) await page.route(/\/plan\.data/, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        held++; if (way === "fail") return route.fulfill({ status: 500, body: "no" }); if (way === "lost") return route.abort("internetdisconnected");
        await new Promise((r) => setTimeout(r, HOLD)); await route.continue().catch(() => {});
      });
      const sheet = page.getByRole("dialog", { name: /^Add to / });
      const button = sheet.getByRole("button", { name: /^Add/ }).last();
      const shot = (s) => page.screenshot({ path: `${shots}/${file(`${name}-${s}`)}.png` });
      const press = async () => { try { await button.click({ force: true, timeout: 3000 }); } catch (e) { return `press failed: ${String(e).slice(0, 80)}`; } return "pressed"; };
      if (way === "menu") { await page.goto(`${base}/recipes/${id}`); await ready(page); await page.getByTestId("recipe-header-more-action").click(); await page.waitForTimeout(700); await page.getByRole("menuitem", { name: "Plan this meal", exact: true }).click(); }
      else if (way === "day") { await page.goto(`${base}/plan`, { waitUntil: "commit" }); }
      else await page.goto(`${base}/plan?recipe=${id}`, { waitUntil: "commit" });
      if (way === "day") {
        const adds = page.locator("main").getByRole("button", { name: /Plan a meal/ }); await adds.last().waitFor(); await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated"));
        const third = adds.nth(2); got.chosen = await third.evaluate((e) => e.closest("section,[role=region]")?.querySelector("h2,h3")?.textContent); got.chosenAt = await page.evaluate(() => Math.round(performance.now()));
        await third.click(); await sheet.waitFor(); await sheet.getByRole("radio", { name: "Note", exact: true }).click(); await sheet.getByRole("textbox", { name: "Title", exact: true }).fill(`Eat out ${tag}`);
      }
      if (way !== "mash") await button.waitFor();
      if (way === "note" || way === "enter") { await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); await sheet.getByRole("radio", { name: "Note", exact: true }).click(); await sheet.getByRole("textbox", { name: "Title", exact: true }).fill(`Eat out ${tag}`); }
      if (way === "double") { await page.waitForTimeout(3000); got.first = await button.dblclick({ timeout: 5000 }).then(() => "double pressed", (e) => String(e).slice(0, 80)); }
      else if (way === "enter") { await sheet.getByRole("textbox", { name: "Title", exact: true }).press("Enter"); got.first = "Enter"; }
      else if (way !== "mash") { got.first = await press(); if (!["normal", "nocookie"].includes(way)) got.again = [await press(), await press()]; }
      await page.waitForTimeout(500); await shot("early"); got.stillOpenEarly = await sheet.isVisible(); got.postsEarly = posts;
      await page.waitForTimeout(["normal", "nocookie", "double"].includes(way) ? 5000 : HOLD + 5000);
      await page.evaluate(() => { window.__stop = true; });
      got.openLater = await sheet.isVisible(); await shot("later");
      if (got.openLater) { got.thenPressed = await press(); await page.waitForTimeout(4000); got.openAtEnd = await sheet.isVisible(); await shot("end"); }
      got.held = held; got.posts = posts; got.seen = await page.evaluate(() => window.__seen); got.presses = await page.evaluate(() => window.__presses ?? 0);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const landed = {};
      for (const off of [-7, 0, 7]) {
        await page.goto(`${base}/plan?week=${new Date(Date.now() + off * 864e5).toISOString().slice(0, 10)}`); await ready(page); await page.waitForTimeout(800);
        const week = await page.evaluate((t) => { const items = new Set(); const w = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT); while (w.nextNode()) if (w.currentNode.data.includes(t)) items.add(w.currentNode.parentElement.closest("li,article") ?? w.currentNode.parentElement); return [...items].map((e) => { const g = e.closest("section,[role=region]"); return `${g?.getAttribute("aria-label") ?? g?.querySelector("h2,h3")?.textContent}`; }); }, tag);
        landed[off] = week;
      }
      got.landed = landed; say("PLAN", name, got);
    } catch (error) { say("COULD NOT", name, String(error).slice(0, 600)); if (cook) await cook.page.screenshot({ path: `${shots}/error-${file(name)}.png` }).catch(() => {}); }
    finally { if (cook) { await cook.page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {}); await remove(cook).catch((e) => say("delete, will retry", String(e).slice(0, 100))); if (cook.gone) await cook.context.close(); } }
  }
}
// An impatient person: real taps where the button will be, every EVERY ms from before the page draws, on slower and slower machines.
async function taps() {
  for (const [kind, slow] of [["webkit", 1], ["chromium", 1], ["chromium", 4], ["chromium", 8], ["chromium", 20]]) {
    const options = { serviceWorkers: "block", timezoneId: "Pacific/Kiritimati", ...(kind === "webkit" ? phone : { ...phone, userAgent: devices["Pixel 7"].userAgent }) };
    const cook = await signUp(`taps ${kind} ${slow}`, options, kind); const state = await cook.context.storageState(); const tally = {}, gaps = []; let spot;
    for (let i = 0; i < Number(process.env.TRIES ?? 12) + 1; i++) {
      const tag = randomBytes(3).toString("hex"), id = await makeRecipe(cook, `See soup ${tag}`);
      const context = await (await engine(kind)).newContext({ ...options, storageState: state }); const page = await context.newPage(); page.setDefaultTimeout(30000);
      if (slow > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slow });
      await page.addInitScript(() => { window.__g = {}; const look = () => { const d = [...document.querySelectorAll("[role=dialog]")].find((e) => /^Add to /.test(e.querySelector("h1,h2,h3")?.textContent ?? "")); const b = d && [...d.querySelectorAll("button")].find((x) => x.type === "submit" || /^Add to plan/.test(x.textContent)); const g = window.__g; if (b) { const t = performance.now(); g.first ??= t; if (b.getAttribute("aria-busy")) g.busy ??= t; g.last = d.querySelector("h1,h2,h3").textContent; } requestAnimationFrame(look); }; look(); });
      await page.route(/\/plan\.data/, async (r) => { if (r.request().method() === "GET") await new Promise((d) => setTimeout(d, 1500)); await r.continue().catch(() => {}); });
      await page.goto(`${base}/plan?recipe=${id}`, { waitUntil: "commit" });
      const sheet = page.getByRole("dialog", { name: /^Add to / });
      if (!spot) { await page.waitForTimeout(6000); const b = await sheet.getByRole("button", { name: "Add to plan", exact: true }).boundingBox(); spot = [b.x + b.width / 2, b.y + b.height / 2]; await context.close(); continue; }
      let n = 0; const until = Date.now() + 1500 + 1500 * Math.min(slow, 6), every = Number(process.env.EVERY ?? 120);
      while (Date.now() < until) { const t = Date.now(); await page.touchscreen.tap(...spot).catch(() => {}); n++; await new Promise((r) => setTimeout(r, Math.max(0, every - (Date.now() - t)))); }
      await page.waitForTimeout(3500); const g = await page.evaluate(() => window.__g).catch(() => ({})); gaps.push(g.busy ? Math.round(g.busy - g.first) : `none(${g.last})`);
      await page.unrouteAll({ behavior: "ignoreErrors" }); if (slow > 1) { await context.close(); }
      const read = cook.page; const where = [];
      for (const off of [0, 7]) { await read.goto(`${base}/plan?week=${new Date(Date.now() + off * 864e5).toISOString().slice(0, 10)}`); await ready(read); await read.waitForTimeout(500);
        where.push(...await read.evaluate((t) => [...document.querySelectorAll("main section, main [role=region]")].filter((e) => e.textContent.includes(t) && !e.querySelector("section")).map((e) => (e.getAttribute("aria-label") ?? e.querySelector("h2,h3")?.textContent)), tag)); }
      const key = [...new Set(where)].join("+") || "nowhere"; tally[key] = (tally[key] ?? 0) + 1; if (slow === 1) await context.close();
    }
    say("TAPS", kind, `slowed x${slow}`, tally, "free for ms:", gaps); await remove(cook).catch((e) => say("retry", String(e).slice(0, 100)));
  }
}
async function pages() {
  const cook = await signUp("pages", { viewport: { width: 1280, height: 800 } }, "chromium");
  const ing = (l) => l.split("; ").map((x) => { const [q, u, ...n] = x.split(" "); return { quantity: Number(q), unit: u, name: n.join(" ") }; });
  const recipes = [
    ["Weeknight tomato soup", [["Warm the oil and soften the onion.", "2 tablespoon olive oil; 1 cup yellow onion, finely chopped; 3 clove garlic; 1 teaspoon sea salt"], ["Add the tomatoes and simmer for twenty minutes.", "28 ounce whole peeled tomatoes; 2 cup vegetable stock; 1 teaspoon dried oregano"], ["Blend, then finish with cream.", "0.5 cup heavy cream; 4 slice sourdough bread, toasted; 2 tablespoon chopped flat-leaf parsley"]]],
    ["Plain toast", [["Toast the bread and butter it.", "2 slice bread; 1 tablespoon butter"]]],
    ["Slow braised short ribs with an unreasonably long title for a phone", [["Season and brown the ribs on every side.", "4 pound bone-in beef short ribs, trimmed of excess fat; 1 tablespoon kosher salt; 2 teaspoon freshly ground black pepper; 2 tablespoon neutral oil"], ["Soften the vegetables.", "2 cup carrots, cut into thick coins; 2 cup celery; 1 cup leeks, white and pale green parts only"], ["Braise until tender.", "750 milliliter dry red wine; 4 cup beef stock; 3 sprig thyme; 2 leaf bay"]]],
  ];
  const ids = [];
  for (const [title, steps] of recipes) ids.push((await api(cook, "POST", "/recipes", { title, servings: "4", steps: steps.map(([description, l]) => ({ description, ingredients: ing(l) })) })).recipe.id);
  const paths = [...ids.map((i) => `/recipes/${i}`), "/login", "/signup", "/forgot-password", "/reset-password", "/privacy"];
  if (process.env.CHECK) for (const eng of ["webkit"]) {
    const out = `${shots}/check-${eng}`;
    const r = spawnSync("node", [process.env.CHECK, ...[...paths, "/api/playground"].map((p) => base + p), "--sizes", "320x640,390x844,844x390,768x1024,1440x900", "--engine", eng, "--out", out, ...(live ? ["--no-measured"] : [])], { encoding: "utf8", timeout: 40 * 60e3, maxBuffer: 1e8 });
    const text = (r.stdout + r.stderr); say("CHECK", eng, "exit", r.status); console.log(text.slice(-6000));
  }
  const names = ["soup", "toast", "ribs", "login", "signup", "forgot", "reset", "privacy"];
  for (const [kind, width, height] of [["webkit", 320, 640], ["webkit", 390, 844], ["chromium", 390, 844], ["webkit", 1440, 900], ["chromium", 1440, 900]]) for (const colorScheme of ["light", "dark"]) for (const root of [16, 24, 32, 12]) {
    if (root !== 16 && colorScheme === "dark") continue;
    const context = await (await engine(kind)).newContext({ viewport: { width, height }, colorScheme, serviceWorkers: "block", deviceScaleFactor: width < 500 ? 2 : 1 }); const page = await context.newPage(); page.setDefaultTimeout(20000);
    for (const [i, path] of paths.entries()) {
      await page.goto(base + path); await ready(page); if (root !== 16) await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, root);
      await page.waitForTimeout(400);
      const m = await page.evaluate(() => {
        const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left * 10) / 10, Math.round(b.right * 10) / 10, Math.round(b.width * 10) / 10]; };
        const lone = [...document.querySelectorAll("main li, main p")].filter((e) => e.getClientRects().length && !e.querySelector("p,li,div")).flatMap((e) => { const r = document.createRange(), lines = {}; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); while (w.nextNode()) for (const x of w.currentNode.data.matchAll(/\S+/g)) { r.setStart(w.currentNode, x.index); r.setEnd(w.currentNode, x.index + x[0].length); const b = r.getBoundingClientRect(); if (b.width) (lines[Math.round(b.bottom / 6)] ??= []).push(x[0]); } const l = Object.values(lines); return l.length > 1 && l.at(-1).length === 1 ? [l.at(-1)[0]] : []; });
        const list = document.querySelector(".sj-mise-en-place-columns"), s = list && getComputedStyle(list);
        return { slides: document.documentElement.scrollWidth - innerWidth, mise: box(list), gap: s && `${s.columnGap}/${s.rowGap}`, cols: s?.columnCount, h1: box(document.querySelector("h1")), form: box(document.querySelector("main form")), field: box(document.querySelector("main form input:not([type=hidden])")), lone };
      });
      say("PAGE", kind, width, colorScheme, `text ${root}`, names[i], m);
      if (root !== 32 || width === 390) await page.screenshot({ path: `${shots}/${kind}-${width}-${colorScheme}-${root}-${names[i]}.png`, fullPage: names[i] !== 'privacy' });
    }
    await context.close();
  }
  await remove(cook);
  for (const id of ids) say("recipe after its cook left", (await fetch(`${base}/recipes/${id}`, { headers: { accept: "text/html" } })).status);
}
let failed = false;
say("## ", label, what, base, await health());
try { await { plan, taps, pages }[what](); } catch (error) { failed = true; say("STOPPED", String(error).slice(0, 700)); }
finally {
  for (const cook of cooks.filter((c) => !c.gone)) { for (let i = 0; i < 2 && !cook.gone; i++) await remove(cook).catch((e) => say("left behind:", cook.username, String(e).slice(0, 150))); }
  say("accounts made", cooks.length, "deleted", cooks.filter((c) => c.gone).length, await health());
  for (const b of Object.values(browsers)) await b.close();
}
process.exitCode = failed ? 1 : 0;
