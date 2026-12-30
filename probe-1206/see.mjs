// #1206: does the page move when its HTML arrives in two parts? A proxy holds the rest back at a marker for 1.5 s.
import { chromium } from "playwright"; import http from "node:http"; import { mkdirSync } from "node:fs"; import { enter } from "./enter.mjs";
const base = "http://localhost:8080"; let marker = null, last = "";
http.createServer((q, s) => {
  const up = http.request({ host: "localhost", port: 8080, path: q.url, method: q.method, headers: { ...q.headers, "accept-encoding": "identity" } }, (r) => {
    if (!marker || !(r.headers["content-type"] ?? "").includes("text/html")) { s.writeHead(r.statusCode, r.headers); r.pipe(s); return; }
    const parts = []; r.on("data", (d) => parts.push(d)); r.on("end", async () => {
      const html = Buffer.concat(parts).toString(), at = html.indexOf(marker), cut = at < 0 ? -1 : html.lastIndexOf("<", at); last = at < 0 ? "MARKER NOT FOUND" : "held";
      const headers = { ...r.headers }; delete headers["content-length"]; s.writeHead(r.statusCode, headers);
      if (cut < 0) { s.end(html); return; }
      s.write(html.slice(0, cut)); await new Promise((d) => setTimeout(d, 1500)); s.end(html.slice(cut));
    });
  }); up.on("error", () => s.destroy()); q.pipe(up);
}).listen(8090);
mkdirSync("/tmp/see/shots", { recursive: true });
const b = await chromium.launch(), c = await b.newContext({ serviceWorkers: "block", reducedMotion: "reduce", viewport: { width: 1440, height: 900 }, colorScheme: "dark" }), p = await c.newPage(); await enter(p, base);
const api = (path, method, body) => p.evaluate(async ([path, method, body]) => { const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(method === "PATCH" ? body : { clientMutationId: crypto.randomUUID(), ...body }) }); return { status: r.status, body: await r.json() }; }, [path, method, body]);
const step = (n) => ({ stepTitle: `Part ${n}`, description: "Simmer it gently until it is done, stirring now and then.", ingredients: [{ quantity: 2, unit: "cup", name: `rice ${n}` }, { quantity: 1, unit: "whole", name: `lemon ${n}` }] });
const make = async (title, steps) => { const r = await api("/api/v1/recipes", "POST", { title, servings: "4", steps }); const id = r.body.data?.recipe?.id; if (!id) throw new Error(`no recipe: ${JSON.stringify(r).slice(0, 400)}`); return id; };
const rice = await make("Moving rice", [1, 2, 3].map(step)), bare = await make("Nothing yet", []);
const add = await api("/api/v1/shopping-list/add-from-recipe", "POST", { recipeId: rice }); console.log("add to list", add.status);
const layout = async (l) => { const r = await api("/api/v1/me/recipe-layout", "PATCH", l); if (r.status !== 200) throw new Error(`layout ${JSON.stringify(r).slice(0, 300)}`); };
await p.addInitScript(() => { window.__s = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__s.push({ v: +e.value.toFixed(3), at: Math.round(e.startTime), n: e.sources.map((x) => `${x.node?.id ? "#" + x.node.id : x.node?.nodeName + "." + String(x.node?.className ?? "").split(" ")[0]} x${Math.round(x.previousRect.x)} y${Math.round(x.previousRect.y)} w${Math.round(x.previousRect.width)} > x${Math.round(x.currentRect.x)} y${Math.round(x.currentRect.y)} w${Math.round(x.currentRect.width)}`) }); }).observe({ type: "layout-shift", buffered: true }); });
async function see(name, path, at, size = [1440, 900]) {
  await p.setViewportSize({ width: size[0], height: size[1] }); marker = at;
  const go = p.goto(`http://localhost:8090${path}`, { waitUntil: "load" }); await new Promise((r) => setTimeout(r, 1300)); await p.screenshot({ path: `/tmp/see/shots/${name.replace(/\W+/g, "-")}-early.png`, timeout: 5000 }).catch(() => {});
  await go; await p.waitForTimeout(1500); const s = await p.evaluate(() => window.__s), box = await p.evaluate(() => { const r = (q) => { const e = document.querySelector(q)?.getBoundingClientRect(); return e && [e.x, e.y, e.width, e.height].map(Math.round).join(","); }; return { steps: r("#steps"), opening: r(".sj-steps-opening"), mise: r("[data-testid=cook-mise-en-place]"), first: r("#step-1"), list: r("[data-testid=shopping-list-checklist-board]") }; });
  await p.screenshot({ path: `/tmp/see/shots/${name.replace(/\W+/g, "-")}.png`, fullPage: true });
  console.log(`${name} [${last}] total ${s.reduce((n, x) => n + x.v, 0).toFixed(3)}`, JSON.stringify(box)); for (const x of s) console.log("    ", x.v, `${x.at}ms`, x.n.join(" | "));
}
const R = `/recipes/${rice}`, spread = 'class="sj-cookbook-spread', heading = 'data-testid="cook-mise-en-place"';
for (const amounts of [true, false]) {
  await layout({ miseEnPlace: true, stepAmounts: amounts }); marker = null;
  for (const w of [951, 1200]) {
    await p.setViewportSize({ width: w, height: 900 }); await p.goto(`http://localhost:8090${R}`, { waitUntil: "load" }); await p.waitForTimeout(1000);
    const box = await p.evaluate((w) => { const h = document.documentElement; h.setAttribute("data-fold", "vertical"); h.style.setProperty("--sj-fold-start", `${w / 2}px`); h.style.setProperty("--sj-fold-end", `${w / 2}px`);
      const r = (q) => { const e = document.querySelector(q)?.getBoundingClientRect(); return e && [e.x, e.y, e.width, e.height].map(Math.round).join(","); }; const m = [...document.querySelectorAll("#step-1 p")].map((e) => { const b = e.getBoundingClientRect(); return `${Math.round(b.x)}-${Math.round(b.right)} ${e.textContent.slice(0, 20)}`; });
      return { fold: w / 2, steps: r("#steps"), first: r("#step-1"), text: m, sideways: h.scrollWidth - h.clientWidth }; }, w);
    console.log(`fold ${w} amounts ${amounts}`, JSON.stringify(box)); await p.screenshot({ path: `/tmp/see/shots/fold-${w}-${amounts}.png`, fullPage: true });
  }
}
await b.close(); process.exit(0);
