import { chromium, webkit, devices } from "playwright";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
const [base, label, engineName] = process.argv.slice(2);
const say = (...p) => console.log(p.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
const shots = "shots"; mkdirSync(shots, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices[engineName === "webkit" ? "iPhone 14" : "Pixel 7"].userAgent };
const VIEWS = { desktop: { viewport: { width: 1280, height: 900 } }, sideways: { ...phone, viewport: { width: 734, height: 343 } }, upright: { ...phone, viewport: { width: 390, height: 844 } } };
const MSG = '[data-ouro-toast-id="lost-request"]', ANY = '[data-ouro="toast"]', BOX = "[data-ouro-confirm]";
const browser = await { webkit, chromium }[engineName].launch();
const health = async () => (await (await fetch(`${base}/api/v1/health`)).json()).data?.sourceSha;
const ready = async (page) => { await page.waitForLoadState("load"); await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); };
const go = async (page, path) => { await page.goto(base + path); await ready(page); };
let state;
async function signUp() {
  const context = await browser.newContext(VIEWS.desktop), page = await context.newPage(), t = randomBytes(5).toString("hex"), pw = `Pw-${randomBytes(15).toString("hex")}`;
  await go(page, "/signup");
  await page.locator('input[name="email"]').fill(`codex-e2e-v-${t}@example.com`);
  await page.locator('input[name="username"]').fill(`codex_e2e_v_${t}`);
  await page.locator('input[name="password"]').fill(pw); await page.locator('input[name="confirmPassword"]').fill(pw);
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/signup"));
  state = await context.storageState(); await context.close();
}
async function api(page, method, path, body) {
  const a = await page.evaluate(async ([m, p, b]) => {
    const r = await fetch(`/api/v1${p}`, { method: m, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: m === "GET" ? undefined : JSON.stringify({ clientMutationId: String(Math.random()), ...b }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [method, path, body ?? {}]);
  if (a.status >= 300) throw new Error(`${method} ${path}: ${a.status} ${JSON.stringify(a.json?.error)}`);
  return a.json.data;
}
const recipe = async (page, title) => { if (page.url() === "about:blank") await go(page, "/my-recipes"); return (await api(page, "POST", "/recipes", { title, servings: "2", steps: ["Chop the onion.", "Fry it slowly.", "Serve it warm."].map((description, i) => ({ description, ingredients: [{ quantity: i + 1, unit: "cup", name: `stock ${i}` }] })) })).recipe.id; };

/** What covers what, as the person sees it now. */
const look = (page) => page.evaluate(([MSG, ANY, BOX]) => {
  const shown = (e) => e && e.checkVisibility(), r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); };
  const m = [...document.querySelectorAll(MSG), ...document.querySelectorAll(ANY)].find((e) => shown(e) && !e.hasAttribute("data-ending-style")), b = document.querySelector(BOX);
  const over = (a, c) => a[0] < c[2] && a[2] > c[0] && a[1] < c[3] && a[3] > c[1];
  const hits = (e) => { const [l, t, R, B] = r(e); return [[.5, .5], [.1, .2], [.9, .2], [.1, .8], [.9, .8]].filter(([x, y]) => { const h = document.elementFromPoint(l + (R - l) * x, t + (B - t) * y); return h && (e.contains(h) || h.contains(e) && !h.closest(ANY) && h.closest(BOX)); }).length; };
  const out = { window: [innerWidth, innerHeight], message: m ? r(m) : null };
  if (m) { out.messageWhole = out.message[0] >= 0 && out.message[1] >= 0 && out.message[2] <= innerWidth && out.message[3] <= innerHeight; out.messageOnTop = `${hits(m)}/5`; }
  if (b) {
    out.box = r(b); out.boxWhole = out.box[1] >= 0 && out.box[3] <= innerHeight; out.boxScrolls = [b.scrollTop, b.clientHeight, b.scrollHeight, getComputedStyle(b).overflowY];
    const parts = { title: b.querySelector("h2"), question: b.querySelector("p"), cancel: b.querySelector('[data-ouro-part="cancel"]'), confirm: b.querySelector('[data-ouro-part="confirm"]') };
    out.covered = m ? Object.entries(parts).filter(([, e]) => e && over(r(e), out.message)).map(([n]) => n) : [];
    out.boxCovered = m ? over(out.box, out.message) : false;
    out.reach = Object.fromEntries(Object.entries(parts).filter(([, e]) => e).map(([n, e]) => [n, `${hits(e)}/5`]));
  }
  return out;
}, [MSG, ANY, BOX]);
const short = (l) => (({ message, box, boxWhole, boxCovered, covered, reach, messageWhole, messageOnTop, boxScrolls }) => ({ message, messageWhole, messageOnTop, box, boxWhole, boxCovered, covered, reach, boxScrolls }))(l);

class Run {
  constructor(name, view) { this.name = `${name} ${view}`; this.view = view; this.n = 0; this.posts = []; this.notes = []; }
  async start({ block = false } = {}) {
    this.context = await browser.newContext({ ...VIEWS[this.view], storageState: state, serviceWorkers: block ? "block" : "allow" });
    this.page = await this.context.newPage(); this.page.setDefaultTimeout(12000);
    this.page.on("request", (q) => { if (q.method() === "POST" && new URL(q.url()).pathname.endsWith(".data")) this.posts.push({ q, path: new URL(q.url()).pathname }); });
    this.page.on("requestfailed", (q) => { const p = this.posts.find((x) => x.q === q); if (p) p.end = q.failure()?.errorText; });
    this.page.on("response", (s) => { const p = this.posts.find((x) => x.q === s.request()); if (p) p.end = s.status(); });
    this.page.on("pageerror", (e) => say("   page error", this.name, String(e).slice(0, 200)));
    return this.page;
  }
  async shot(what) { await this.page.screenshot({ path: `${shots}/${this.name.replaceAll(" ", "-")}-${++this.n}-${what}.png` }); }
  note(k, v) { this.notes.push([k, v]); say("  ", this.name, "|", k, v); }
  /** Presses the middle of this where it is, as a finger or mouse does; scrolls first only when it is out of the window. */
  async press(target, what) {
    await target.waitFor(); 
    const at = () => target.evaluate((e) => { const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2, h = document.elementFromPoint(x, y); return { x, y, inside: y > 0 && y < innerHeight, hit: !!h && e.contains(h), got: h && (h.closest('[data-ouro="toast"]') ? "the message" : h.tagName + "." + String(h.className).slice(0, 40)) }; });
    let p = await at(), scrolled = false;
    if (!p.inside || (!p.hit && p.got !== "the message")) { await target.evaluate((e) => e.scrollIntoView({ block: "nearest", behavior: "instant" })); scrolled = true; await wait(300); p = await at(); }
    if (!p.hit || scrolled) this.note(`press ${what}`, { landsOnIt: p.hit, got: p.got, scrolledFirst: scrolled });
    if (this.view === "desktop") await this.page.mouse.click(p.x, p.y); else await this.page.touchscreen.tap(p.x, p.y);
    return p.hit;
  }
  async sent(from, ms = 6000) { for (let t = 0; t < ms; t += 100) { if (this.posts.length > from && this.posts.at(-1).end !== undefined) return true; await wait(100); } return this.posts.length > from; }
  async message() { return this.page.locator(ANY).filter({ hasText: "No answer from Spoonjoy" }).first().waitFor({ timeout: 10000 }).then(() => wait(900)).then(() => true, () => false); }
  async settle(what) { // watches the box and message for 2 s, for a cover that lasts and one that passes
    await this.page.locator(BOX).waitFor(); let covered = 0, last = 0; const from = Date.now();
    while (Date.now() - from < 2000) { if ((await look(this.page)).boxCovered) { covered++; last = Date.now() - from; } await wait(60); }
    const l = await look(this.page); this.note(what, short(l)); if (covered) this.note(`${what}: covered during its first`, `${last} ms${l.boxCovered ? " and still" : ", then clear"}`);
    await this.shot(what.replaceAll(" ", "-")); return l;
  }
  /** How the connection is lost: off, or the server saves and its answer is dropped. */
  async lose(how) { if (how === "off") return this.context.setOffline(true); if (how === "cut") return this.page.route((u) => u.pathname.endsWith(".data"), (r) => r.request().method() === "POST" ? r.abort("connectionreset") : r.fallback()); await this.page.route((u) => u.pathname.endsWith(".data"), async (r) => { if (r.request().method() !== "POST") return r.fallback(); await r.fetch({ maxRedirects: 0 }); await r.abort("connectionreset"); }); }
  async restore(how) { if (how === "off") await this.context.setOffline(false); else await this.page.unrouteAll({ behavior: "wait" }); await wait(400); }
}
const results = [];
async function scenario(name, view, act, opts) {
  const run = new Run(name, view); let verdict;
  try { await run.start(opts); verdict = await act(run, run.page); } catch (e) { verdict = `COULD NOT: ${String(e).slice(0, 400)}`; await run.shot("stuck").catch(() => {}); }
  results.push([run.name, verdict]); say("RESULT", label, engineName, "|", run.name, "|", verdict); await run.context?.close();
}
const ids = (page, title) => page.locator('a[href^="/recipes/"]').filter({ hasText: title }).evaluateAll((as) => new Set(as.map((a) => a.getAttribute("href"))).size);

/** Notes each change of the page's scroll, the button and the message, and who scrolled, until read. */
const watch = (page) => page.evaluate(() => {
  const log = (window.__log = []), from = performance.now(); let was = "";
  for (const [o, k] of [[window, "scrollBy"], [window, "scrollTo"], [window, "scroll"], [Element.prototype, "scrollIntoView"], [Element.prototype, "scrollBy"], [Element.prototype, "scrollTo"]]) { const f = o[k]; o[k] = function (...a) { log.push([Math.round(performance.now() - from), `${k} ${JSON.stringify(a)}`]); return f.apply(this, a); }; }
  const b = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Create recipe"); window.__first = b;
  const step = () => {
    const now = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Create recipe"), m = document.querySelector('[data-ouro-toast-id="lost-request"]') ?? [...document.querySelectorAll('[data-ouro="toast"]')].at(-1), t = document.querySelector('[data-ouro="toaster"]');
    const R = (e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.top)}-${Math.round(r.bottom)}`; };
    const s = `scroll ${Math.round(scrollY)}/${document.documentElement.scrollHeight - innerHeight} button ${now ? R(now) : "none"}${b.isConnected ? "" : " (a new one)"}${now?.disabled ? " disabled" : ""} message ${m ? R(m) : "none"}${t?.hasAttribute("data-ouro-toaster-moved") ? " MOVED" : ""}${now?.hasAttribute("data-keep-clear") ? " keep-clear" : ""} focus ${document.activeElement?.tagName}`;
    if (s !== was) { log.push([Math.round(performance.now() - from), s]); was = s; } requestAnimationFrame(step);
  }; step();
});
async function newRecipe(run, page, how, { keys = false, start = "edge" } = {}) {
  const title = `Lost soup ${randomBytes(4).toString("hex")}`;
  await go(page, "/recipes/new"); await page.locator('input[name="title"]').fill(title);
  const create = page.getByRole("button", { name: "Create recipe", exact: true });
  const press = async (w) => { if (!keys) return run.press(create, w); if (w === "Create first") await create.focus(); await page.keyboard.press("Enter"); return true; };
  if (start === "end") await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  if (start === "middle") await create.evaluate((e) => e.scrollIntoView({ block: "center" }));
  // As a person does: scrolls down in small moves until the button is whole.
  if (start === "wheel") for (let i = 0; i < 80 && !await create.evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight - 4); i++) { if (run.view === "desktop") { await page.mouse.move(500, 400); await page.mouse.wheel(0, 60); } else await page.evaluate(() => scrollBy(0, 40)); await wait(60); }
  await wait(400); await run.lose(how); await watch(page); await press("Create first");
  if (!await run.message()) { await run.shot("no-message"); return `no message; ${(await page.locator("body").innerText()).slice(0, 150)}`; }
  await wait(3000); await run.restore(how); const l = await look(page); await run.shot("message");
  const box = () => create.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }), b = await box();
  const over = (a, c) => c && a[0] < c[2] && a[2] > c[0] && a[1] < c[3] && a[3] > c[1], part = over(b, l.message) ? Math.round(100 * (Math.min(b[3], l.message[3]) - Math.max(b[1], l.message[1])) / (b[3] - b[1])) : 0;
  run.note("button and message", { button: b, message: l.message, whole: l.messageWhole, onTop: l.messageOnTop });
  for (const line of await page.evaluate(() => window.__log.slice(0, 60))) run.note("time", line);
  const before = run.posts.length; let hit = await press("Create again"), sent = await run.sent(before), extra = "";
  await wait(2000); await run.shot("after-second-press");
  if (!hit) { await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await wait(500); const m = (await look(page)).message, c = await box(); await run.shot("after-scrolling-down"); const h2 = await run.press(create, "Create after scrolling down"), s2 = await run.sent(before); extra = `; after scrolling down ${over(c, m) ? "still covered" : "clear"}, ${h2 && s2 ? "sent" : "not sent"}`; await wait(2000); }
  run.note("sent", run.posts.map((p) => p.end)); run.note("now at", new URL(page.url()).pathname);
  const kept = await page.locator(ANY).allInnerTexts(); if (kept.length) run.note("messages now", kept);
  await go(page, "/my-recipes"); await wait(500); const n = await ids(page, title); await run.shot("my-recipes");
  return `message covers ${part}% of the button's height, second press ${hit ? "landed" : "HIT THE MESSAGE"}, ${sent ? "sent" : "NOT SENT"}${extra}, saved ${n}x after reload`;
}

/** Confirm, lose it, ask again, cancel, ask again, Escape, ask again, confirm. */
async function confirmAgain(run, page, { open, how = "off", saved, keys = false }) {
  const box = page.locator(BOX), cancel = box.locator('[data-ouro-part="cancel"]'), confirm = box.locator('[data-ouro-part="confirm"]');
  await open("first"); await run.settle("box before any message");
  await run.lose(how);
  if (keys) { await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); } else await run.press(confirm, "Confirm first");
  if (!await run.message()) { await wait(500); await run.shot("no-message"); await run.restore(how); return `NO MESSAGE; page says: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 220)}`; }
  await box.waitFor({ state: "detached" }); await run.restore(how);
  const l = await look(page); run.note("message, box closed", short(l)); await run.shot("message");
  const bad = []; const judge = (x, w) => { if (x.boxCovered) bad.push(`${w}: message over the box (${x.covered.join(",") || "edge only"})`); if (!x.message) bad.push(`${w}: message gone`); else { if (!x.messageWhole) bad.push(`${w}: message partly off screen`); if (x.messageOnTop !== "5/5") bad.push(`${w}: message under something ${x.messageOnTop}`); } };
  await open("second"); judge(await run.settle("box again"), "2nd open");
  if (!keys) {
    const c = await run.press(cancel, "Cancel"); await wait(700); if (!c || await box.count()) { bad.push("Cancel didn't close it"); await page.keyboard.press("Escape"); await wait(500); }
    await open("third"); judge(await run.settle("box after Cancel"), "3rd open");
  }
  await page.keyboard.press("Escape"); await box.waitFor({ state: "detached" }); await wait(500);
  await open("fourth"); judge(await run.settle("box after Escape"), "after Escape");
  const from = run.posts.length; let hit = true;
  if (keys) { await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); } else hit = await run.press(confirm, "Confirm again");
  let sent = await run.sent(from); if (!hit || !sent) bad.push(`Confirm ${hit ? "landed but nothing was sent" : "press hit the message"}`);
  await wait(2000); await run.shot("after-confirm");
  if (!sent) { await page.keyboard.press("Escape").catch(() => {}); }
  run.note("sent", run.posts.map((p) => `${p.path} ${p.end}`)); const texts = await page.locator(ANY).allInnerTexts(); if (texts.length) run.note("messages now", texts);
  return `${bad.length ? `BAD ${bad.join("; ")}` : "clear, pressed, sent"}; after reload: ${await saved()}`;
}
const stepBox = async (run, page, extra = {}) => {
  const id = await recipe(page, `Steps ${randomBytes(4).toString("hex")}`); await go(page, `/recipes/${id}/edit`);
  const del = page.getByRole("region", { name: "Recipe steps" }).getByRole("article", { name: "Step 2", exact: true }).getByRole("button", { name: "Delete", exact: true });
  return confirmAgain(run, page, { ...extra, open: async (w) => { if (!extra.keys) return run.press(del, `Delete ${w}`); if (w === "first") await del.focus(); await page.keyboard.press("Enter"); }, saved: async () => {
    await go(page, `/recipes/${id}/edit`); const t = await page.getByRole("region", { name: "Recipe steps" }).innerText();
    return ["Chop the onion", "Fry it slowly", "Serve it warm"].map((s) => `${s}: ${t.includes(s) ? "there" : "gone"}`).join(", ");
  } });
};
const LONGLIST = "Everything we need for the long weekend at the lake house with both our families"; // 80 letters, the most it takes
const LONGTAG = "Slow Sunday dinners that everybody in the family asks for";
const LONGTITLE = "Grandmother's slow-cooked Sunday beef and barley stew with roasted root vegetables, red wine, thyme and a very generous spoon of horseradish cream, as she made it every winter";

async function run() {
  await signUp();
  const views = label === "older" ? ["desktop"] : ["desktop", "sideways", "upright"];
  for (const v of views) for (const start of ["edge", "edge again", "wheel", "middle", "end"]) await scenario(`new recipe, connection off, button at ${start}`, v, (r, p) => newRecipe(r, p, "off", { start: start.split(" ")[0] }));
  for (const v of views) for (const how of ["cut", "after"]) await scenario(`new recipe, ${how === "cut" ? "request cut" : "answer lost after saving"}, button at edge`, v, (r, p) => newRecipe(r, p, how), { block: true });
  if (label === "older") return;
  for (const v of ["sideways", "upright", "desktop"]) await scenario("delete step", v, (r, p) => stepBox(r, p));
  await scenario("delete step, answer lost after deleting", "sideways", (r, p) => stepBox(r, p, { how: "after" }), { block: true });
  for (const v of ["sideways", "desktop"]) await scenario("delete step by keyboard", v, (r, p) => stepBox(r, p, { keys: true }));
  // The message comes while the box is open again.
  for (const v of ["sideways", "upright"]) await scenario("delete step, message comes with the box open", v, async (r, page) => {
    const id = await recipe(page, `Held ${randomBytes(3).toString("hex")}`); await go(page, `/recipes/${id}/edit`);
    const del = page.getByRole("article", { name: "Step 2", exact: true }).getByRole("button", { name: "Delete", exact: true }), confirm = page.locator(`${BOX} [data-ouro-part="confirm"]`);
    let drop; const held = new Promise((k) => { drop = k; }); let first = true;
    await page.route((u) => u.pathname.endsWith("edit.data"), async (q) => { if (q.request().method() !== "POST" || !first) return q.fallback(); first = false; await held; await q.abort("connectionreset"); });
    await r.press(del, "Delete"); await page.locator(BOX).waitFor(); await wait(500); await r.press(confirm, "Confirm"); await wait(700);
    await r.press(del, "Delete while waiting"); await page.locator(BOX).waitFor(); await wait(500); drop();
    if (!await r.message()) return "no message"; const l = await r.settle("box with the new message");
    const n = r.posts.length, hit = await r.press(confirm, "Confirm again"), sent = await r.sent(n); await wait(1500);
    await go(page, `/recipes/${id}/edit`); const t = await page.getByRole("region", { name: "Recipe steps" }).innerText();
    return `${l.boxCovered ? `BAD message over ${l.covered}` : "clear"}, ${hit ? "landed" : "HIT THE MESSAGE"}, ${sent ? "sent" : "NOT SENT"}; step 2 ${t.includes("Fry it slowly") ? "there" : "gone"}, others ${t.includes("Chop") && t.includes("Serve") ? "there" : "LOST"}`;
  }, { block: true });
  let household;
  for (const v of ["sideways", "upright"]) {
    await scenario("delete shared list, long name", v, async (r, page) => {
      if (!household) { await go(page, "/households"); await page.locator('input[name="name"]').fill("Lake house"); await page.getByRole("button", { name: "Create household" }).click(); await page.waitForURL(/\/households\/[^/]+$/); household = new URL(page.url()).pathname; }
      await go(page, `${household}/lists`); await page.locator('input[name="name"]').fill(LONGLIST); await page.getByRole("button", { name: "Make list" }).click(); await page.waitForURL(/\/lists\/[^/]+$/); const at = new URL(page.url()).pathname; await go(page, at);
      const del = page.getByRole("button", { name: "Delete list", exact: true });
      return confirmAgain(r, page, { open: (w) => r.press(del, `Delete ${w}`), saved: async () => { await go(page, `${household}/lists`); return `list ${await page.getByText(LONGLIST).count() ? "there" : "gone"}`; } });
    });
    await scenario("delete tag, long name", v, async (r, page) => {
      await go(page, "/my-recipes"); const id = await recipe(page, `Tagged ${randomBytes(3).toString("hex")}`); const o = await api(page, "PUT", `/recipes/${id}/organizers`, { tags: [LONGTAG] }); const slug = o.organizers.find((x) => x.name === LONGTAG)?.slug ?? LONGTAG.toLowerCase().replaceAll(" ", "-");
      await go(page, `/tags/${slug}`); const del = page.getByRole("button", { name: "Delete tag", exact: true });
      return confirmAgain(r, page, { open: (w) => r.press(del, `Delete ${w}`), saved: async () => `tag page answers ${(await page.goto(`${base}/tags/${slug}`)).status()}` });
    });
    const menu = async (r, page, item) => { await r.press(page.getByTestId("recipe-header-more-action"), "More"); await page.getByRole("menu").waitFor(); await wait(900); await r.press(page.getByRole("menuitem", { name: item, exact: true }), item); await wait(300); };
    const gone = (page, id) => async () => `recipe page answers ${(await page.goto(`${base}/recipes/${id}`)).status()}`;
    for (const [n, title] of [["delete recipe", "Plain stew"], ["delete recipe, long title", LONGTITLE]]) {
      await scenario(n, v, async (r, page) => { await go(page, "/my-recipes"); const id = await recipe(page, `${title} ${randomBytes(3).toString("hex")}`); await go(page, `/recipes/${id}`); const out = await confirmAgain(r, page, { open: () => menu(r, page, "Delete"), saved: gone(page, id) }); return `${out}; ${await gone(page, id)()}`; });
      // A save lost on Edit recipe leaves the message up on the recipe's own page.
      await scenario(`${n}, under a message from Edit recipe`, v, async (r, page) => {
        await go(page, "/my-recipes"); const id = await recipe(page, `${title} ${randomBytes(3).toString("hex")}`); await go(page, `/recipes/${id}`); await menu(r, page, "Edit"); await page.waitForURL(/\/edit$/); await wait(800);
        await r.context.setOffline(true); await r.press(page.getByRole("article", { name: "Step 3", exact: true }).getByRole("button", { name: "Delete", exact: true }), "Delete step"); await page.locator(BOX).waitFor(); await wait(400); await r.press(page.locator(`${BOX} [data-ouro-part="confirm"]`), "Confirm step");
        if (!await r.message()) return "no message on Edit recipe"; await r.context.setOffline(false); await wait(300); await page.goBack(); await page.getByTestId("recipe-header-more-action").waitFor(); await wait(1000);
        const up = await page.locator(MSG).count(); await r.shot("back-on-the-recipe"); if (!up) return "the message goes when you leave Edit recipe";
        const bad = []; for (const w of ["box", "box again"]) { await menu(r, page, "Delete"); const l = await r.settle(w); if (l.boxCovered) bad.push(`${w}: message over ${l.covered.join(",") || "edge only"}`); if (!l.messageWhole) bad.push(`${w}: message partly off screen`); if (w === "box") { if (!await r.press(page.locator(`${BOX} [data-ouro-part="cancel"]`), "Cancel")) bad.push("Cancel press hit the message"); await wait(700); if (await page.locator(BOX).count()) { await page.keyboard.press("Escape"); await wait(500); } } }
        const c = r.posts.length, hit = await r.press(page.locator(`${BOX} [data-ouro-part="confirm"]`), "Delete it"), sent = await r.sent(c); await wait(2000); await r.shot("after-delete");
        return `${bad.length ? `BAD ${bad.join("; ")}` : "clear"}, ${hit ? "landed" : "HIT THE MESSAGE"}, ${sent ? "sent" : "NOT SENT"}; ${await gone(page, id)()}`;
      });
    }
    await scenario("delete cookbook", v, async (r, page) => {
      await go(page, "/my-recipes"); const c = await api(page, "POST", "/cookbooks", { title: `Book ${randomBytes(3).toString("hex")}` }); const id = (c.cookbook ?? c).id; await go(page, `/cookbooks/${id}`);
      return confirmAgain(r, page, { open: async (w) => { const d = page.getByRole("button", { name: "Delete cookbook", exact: true }); if (!await d.isVisible()) { await r.press(page.getByText("Owner tools", { exact: true }), "Owner tools"); await wait(700); } return r.press(page.getByRole("button", { name: "Delete cookbook", exact: true }), `Delete ${w}`); }, saved: async () => `cookbook page answers ${(await page.goto(`${base}/cookbooks/${id}`)).status()}` });
    });
  }
}
say("##", label, engineName, await health(), new Date().toISOString());
let failed = false; try { await run(); } catch (e) { failed = true; say("STOPPED", String(e).slice(0, 600)); }
say("##", "all results"); for (const [n, v] of results) say(n, "|", v);
await browser.close(); process.exit(failed ? 1 : 0);
