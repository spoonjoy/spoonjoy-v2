// Reads lines with the recipe form's reader (saves nothing) and the shopping list on the live site.
import { chromium } from "playwright"; import { readFileSync } from "node:fs";
const { BASE: base, OUT: out } = process.env, [cook] = JSON.parse(readFileSync(`${process.env.RUNNER_TEMP}/people.json`, "utf8"));
const health = async () => (await (await fetch(`${base}/api/v1/health`)).json()).data.sourceSha;
const browser = await chromium.launch(), p = await browser.newPage(); p.setDefaultTimeout(30000);
const go = async (path) => { await p.goto(base + path); await p.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); };
console.log("live is", await health(), new Date().toISOString());
await go("/login"); await p.locator('input[name="identifier"]').fill(cook.email); await p.locator('input[name="password"]').fill(cook.password); await p.locator('input[name="password"]').press("Enter"); await p.waitForURL((u) => !u.pathname.startsWith("/login"));
const seen = new Map(); let calls = 0;
const ask = async (text) => {
  if (++calls % 18 === 0) await p.waitForTimeout(61000);
  const a = await p.evaluate(async (x) => { const r = await fetch("/recipes/new.data", { method: "POST", body: new URLSearchParams({ intent: "parseIngredients", ingredientText: x }) }); return { status: r.status, text: await r.text() }; }, text);
  // React Router's turbo-stream: a flat array in which numbers point at other entries.
  let v; try { const flat = JSON.parse(a.text.split("\n")[0]); const get = (i) => { if (i < 0) return null; const x = flat[i]; if (Array.isArray(x)) return x.map(get); if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, n]) => [get(+k.slice(1)), get(n)])); return x; }; v = get(0); } catch { return a.text.slice(0, 300); }
  const find = (x) => x && typeof x === "object" ? (Array.isArray(x.parsedIngredients) ? x.parsedIngredients : Object.values(x).map(find).find(Boolean)) : undefined;
  return find(v)?.map((i) => `${i.quantity} | ${i.unit} | ${i.ingredientName}`) ?? a.text.slice(0, 300);
};
const note = (line, read) => { const m = seen.get(line) ?? new Map(); const k = JSON.stringify(read); m.set(k, (m.get(k) ?? 0) + 1); seen.set(line, m); };
await go("/recipes/new");
const named = ["2 whole wheat tortillas", "1 cup whole milk", "6 whole granny smith apples", "1 whole egg", "2 whole cloves garlic", "5 whole cloves", "2 whole grain rolls"];
const others = ["1 pound cake", "2 pound cakes", "2% milk", "1 cup 2% milk", "7up", "1 can 7up", "5 spice powder", "1 tsp 5-spice powder", "medium grain rice", "2 cups medium grain rice", "1 cup small curd cottage cheese", "00 flour", "2 cups 00 flour", "1 head cheese", "1 stick cinnamon", "1 cup half and half", "3-bean salad", "1 loaf 12 grain bread", "2 T bone steaks", "3 large eggs", "8 oz medium cheddar", "5 cloves", "100% whole wheat bread"];
for (let i = 0; i < 8; i++) for (const line of named.slice(0, 2)) note(line, await ask(line));
for (let i = 0; i < 4; i++) for (const line of [...named.slice(2), ...others]) note(line, await ask(line));
for (const text of [named.join("\n"), others.join("\n"), "For the wraps:\n2 whole wheat tortillas\nsalt and pepper"]) for (let i = 0; i < 3; i++) note(text.replaceAll("\n", " / "), await ask(text));
for (const [line, m] of seen) { console.log(`\n${line}`); for (const [k, n] of m) console.log(`   ${n}x ${k}`); }
await go("/shopping-list"); await p.waitForTimeout(61000);
const add = async (line) => { const f = p.locator('input[name="ingredientText"]'); await f.fill(line); await f.press("Enter"); await p.waitForFunction(() => document.querySelector('input[name="ingredientText"]').value === "", null, { timeout: 25000 }).catch(() => console.log("  not added:", line)); await p.waitForTimeout(1500); };
for (let i = 0; i < 6; i++) for (const line of ["2 whole wheat tortillas", "6 whole granny smith apples"]) await add(line);
for (const line of ["1 pint whole milk", "1 pound cake", "2 pound cakes"]) await add(line);
await go("/shopping-list"); console.log("\nshopping list after a reload, wheat and apples typed 6 times:\n" + (await p.getByRole("main").innerText()).replace(/\n+/g, "\n"));
await p.screenshot({ path: `${out}/shopping-list.png`, fullPage: true });
console.log("live is", await health()); await browser.close();
