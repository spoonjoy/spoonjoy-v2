import { base, label, say, shots, phone, browsers, health, ready, cooks, signUp, api, makeRecipe, remove, wait, pushes, connect, device } from "./kit.mjs";

const P = {};
const results = [];
async function step(name, expected, act) {
  const from = pushes.length;
  try { await act(); } catch (e) {
    say("COULD NOT", name, String(e).slice(0, 500)); results.push(`COULD NOT ${name}`);
    for (const [n, c] of Object.entries(P)) await c.page.screenshot({ path: `${shots}/error-${results.length}-${n}.png` }).catch(() => {});
    return [];
  }
  await wait(12000);
  const got = pushes.slice(from), heard = got.map((g) => g.to).sort(), want = expected && [...expected].sort();
  const verdict = !want ? "SAW" : JSON.stringify(heard) === JSON.stringify(want) ? "RIGHT" : "WRONG";
  results.push(`${verdict} ${name} | heard ${JSON.stringify(heard)}`);
  say(verdict, name, { expected: want, heard });
  for (const g of got) say("    ", g.to, "|", g.title, "|", g.body, "|", g.url);
  return got;
}
const book = async (who, title) => { const c = await api(P[who], "POST", "/cookbooks", { title }); return (c.cookbook ?? c).id; };
async function openSave(page, id) { // the recipe page's own Save, as a person opens it
  await page.goto(`${base}/recipes/${id}`); await ready(page);
  await page.getByTestId("recipe-header-save-action").click();
  const box = page.getByRole("dialog", { name: /^Save (recipe|to cookbook)$/ });
  await box.waitFor(); await page.waitForTimeout(700);
  return box;
}
const settle = async (page, act) => {
  const answer = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/recipes/"));
  await act(); const r = await answer; say("  answer", r.status()); await page.waitForTimeout(800);
};
const pick = async (box, title) => {
  const b = box.getByRole("button", { name: title, exact: true });
  await settle(box.page(), () => b.click()); say("  pressed", title, await b.getAttribute("aria-pressed"));
};
const field = (box) => box.getByRole("textbox", { name: "Create new cookbook", exact: true });
const make = async (box, title) => { await field(box).fill(title); await settle(box.page(), () => box.getByTestId("create-cookbook-button").click()); };
async function inCookbook(who, id, title) { // after a fresh load
  const box = await openSave(P[who].page, id);
  say("  after a reload,", title, "is on:", await box.getByRole("button", { name: title, exact: true }).getAttribute("aria-pressed"));
}
async function mcp(token, method, params) {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await r.json()).result;
}
async function settings() {
  for (const who of ["ben", "phone"]) {
    const { page } = P[who];
    await page.goto(`${base}/account/settings`); await ready(page); await page.waitForTimeout(1500);
    const switches = page.getByRole("group", { name: "What to notify me about" });
    if (!(await switches.count())) {
      say("SETTINGS", who, "no switches:", await page.getByRole("heading", { name: "Notifications", exact: true }).locator("xpath=ancestor::section[1]").innerText().catch(() => "?"));
      continue;
    }
    await switches.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${shots}/settings-${who}.png` });
    say("SETTINGS", who, "card:", (await switches.locator("xpath=ancestor::section[1]").innerText()).split("\n").filter(Boolean));
    say("SWITCHES", who, await switches.ariaSnapshot());
  }
  const { tools } = await mcp(null, "tools/list", {});
  for (const t of tools.filter((one) => one.name.endsWith("notification_settings"))) {
    say("TOOL", t.name, "|", t.description, "|", Object.fromEntries(Object.entries(t.inputSchema.properties ?? {}).map(([k, v]) => [k, `${v.title ?? ""}: ${v.description ?? ""}`])));
  }
}
async function run() {
  await connect();
  const wide = { serviceWorkers: "block", viewport: { width: 1280, height: 800 } };
  for (const n of ["ben", "saver", "off"]) { P[n] = await signUp(n, wide, "chromium"); await device(P[n]); }
  P.phone = await signUp("phone", { ...phone, serviceWorkers: "block" }, "webkit"); await device(P.phone);
  await device(P.ben, " second device");
  const BEN = ["ben", "ben second device"];
  await settings().catch((e) => { say("COULD NOT read settings", String(e).slice(0, 600)); });
  const R = {};
  for (const t of ["stew", "pie", "cake", "curry", "rice", "bread", "soup", "tart", "salad"]) R[t] = await makeRecipe(P.ben, `Ben's ${t}`);
  const offs = await makeRecipe(P.off, "Quiet broth");
  say("off switch", await P.off.page.evaluate(async () => {
    const r = await fetch("/api/push/preferences", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notifyCookbookSaveOfMine: false }) });
    return `${r.status} ${await r.text()}`;
  }));
  await book("saver", "Weeknights"); await book("saver", "Sundays"); await book("phone", "Pocket"); await book("ben", "Mine");
  const page = P.saver.page;

  await step("Ben turns the cookbook switch off on the page, and it stays off", [], async () => {
    const b = P.ben.page; await b.goto(`${base}/account/settings`); await ready(b);
    const sw = b.getByRole("switch", { name: /cookbook/i }).first(); const show = async (when) => say("  switch", when, await sw.getAttribute("aria-checked"));
    const saved = () => b.waitForResponse((r) => r.url().includes("/api/push/preferences"));
    await show("at first"); let w = saved(); await sw.click(); await w; await b.reload(); await ready(b); await show("after pressing and a reload");
    await pick(await openSave(page, R.salad), "Sundays"); await wait(8000);
    await b.bringToFront(); w = saved(); await sw.click(); await w; await b.reload(); await ready(b); await show("after pressing again and a reload");
  });
  await step("control: saver cooks Ben's recipe", BEN, () => api(P.saver, "POST", `/recipes/${R.stew}/spoons`, { note: "Good." }));
  const first = await step("REPORTED saves to a cookbook they already have", BEN, async () => {
    await pick(await openSave(page, R.stew), "Weeknights"); await inCookbook("saver", R.stew, "Weeknights");
  });
  for (const g of first.slice(0, 1)) {
    const r = await P.ben.page.goto(new URL(g.url, base).href); await ready(P.ben.page);
    say("  opened from the notification:", r.status(), await P.ben.page.locator("h1").first().textContent());
  }
  await step("REPORTED makes a cookbook in the dialog", BEN, async () => {
    await make(await openSave(page, R.pie), "Puddings"); await inCookbook("saver", R.pie, "Puddings");
  });
  await step("saves it to a second cookbook too", BEN, async () => pick(await openSave(page, R.stew), "Sundays"));
  await step("takes it out of a cookbook", [], async () => pick(await openSave(page, R.stew), "Sundays"));
  await step("puts it back in the same cookbook", null, async () => pick(await openSave(page, R.stew), "Sundays"));
  await step("on a page left open since before, saves to a cookbook that already has it (told once)", BEN, async () => {
    const other = await P.saver.context.newPage(); other.setDefaultTimeout(20000);
    const stale = await openSave(other, R.cake);
    await pick(await openSave(page, R.cake), "Weeknights"); await wait(3000);
    await pick(stale, "Weeknights"); await other.close(); await inCookbook("saver", R.cake, "Weeknights");
  });
  await step("only presses Saved recipes, without a cookbook", [], async () => {
    const b = await openSave(page, R.curry); await settle(page, () => b.getByTestId("save-recipe-toggle").click());
  });
  await step("presses Create & Save twice, fast (told once)", BEN, async () => {
    const b = await openSave(page, R.curry); await field(b).fill("Fast");
    await settle(page, () => b.getByTestId("create-cookbook-button").dblclick()); await inCookbook("saver", R.curry, "Fast");
  });
  await step("makes a cookbook with a name they already have (refused)", [], async () => {
    const b = await openSave(page, R.bread); await make(b, "Weeknights");
    say("  refusals shown:", await b.getByText("You already have a cookbook with this title").count());
  });
  await step("makes a cookbook by pressing Enter", BEN, async () => {
    const b = await openSave(page, R.bread); await field(b).fill("Baking"); await settle(page, () => field(b).press("Enter"));
  });
  await step("saves, the answer is lost, then loads the page again", BEN, async () => {
    const b = await openSave(page, R.rice);
    await page.route("**/recipes/**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch(); await route.abort("connectionreset");
    });
    await b.getByRole("button", { name: "Weeknights", exact: true }).click(); await wait(4000);
    await page.unroute("**/recipes/**"); await inCookbook("saver", R.rice, "Weeknights");
  });
  await step("iPhone-sized WebKit, saves to a cookbook they have", BEN, async () => {
    await pick(await openSave(P.phone.page, R.soup), "Pocket"); await P.phone.page.screenshot({ path: `${shots}/phone-save.png` });
  });
  await step("iPhone-sized WebKit, makes a cookbook", BEN, async () => make(await openSave(P.phone.page, R.tart), "Phone puddings"));
  await step("Ben saves his own recipe to his cookbook", [], async () => pick(await openSave(P.ben.page, R.stew), "Mine"));
  await step("the chef has turned this notification off", [], async () => pick(await openSave(page, offs), "Weeknights"));
  await step("an agent (MCP) saves it", BEN, async () => {
    const t = await api(P.saver, "POST", "/tokens", { name: "Probe", scopes: ["kitchen:read", "kitchen:write"] });
    const cookbookId = await book("saver", "Agent picks");
    const r = await mcp(t.token, "tools/call", { name: "add_recipe_to_cookbook", arguments: { cookbookId, recipeId: R.salad } });
    say("  tool error:", r?.isError ?? false, JSON.stringify(r?.content ?? r ?? null).slice(0, 160));
  });
  for (const r of results) say("RESULT", label, r);
}
let failed = false;
say("## ", label, base, await health());
try { await run(); } catch (error) { failed = true; say("STOPPED", String(error).slice(0, 700)); }
finally {
  for (const cook of cooks.filter((c) => !c.gone)) { for (let i = 0; i < 2 && !cook.gone; i++) await remove(cook).catch((e) => say("left behind:", cook.username, String(e).slice(0, 150))); }
  say("accounts made", cooks.length, "deleted", cooks.filter((c) => c.gone).length, await health());
  for (const b of Object.values(browsers)) await b.close();
}
process.exit(failed ? 1 : 0);
