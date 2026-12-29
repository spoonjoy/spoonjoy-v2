import { signUp, api, call, begin, part, say, wait, words, RESULT, go, arm, told, shot, closeAll } from "./lib.mjs";
import https from "node:https"; import { readFileSync } from "node:fs"; import { execFileSync } from "node:child_process"; import { randomUUID } from "node:crypto";
// Stands in for OpenAI. "[delay=20]" in the recipe text says how long to take; "[hang]" never answers; "[stall]" starts and stops.
const calls = {};
https.createServer({ key: readFileSync("tls/key.pem"), cert: readFileSync("tls/cert.pem") }, (req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
    const recipe = b.includes("recipe_response"); const name = b.match(/Dish-\w+/)?.[0]; say("   provider", new Date().toISOString().slice(11, 19), req.url, recipe ? "recipe" : "other", name ?? "", b.match(/\[(delay=\d+|hang|stall)\]/)?.[0] ?? "");
    if (!recipe) { res.writeHead(400, { "content-type": "application/json" }); return res.end('{"error":{"message":"not here"}}'); }
    calls[name] = (calls[name] ?? 0) + 1; if (b.includes("[hang]")) return; const ok = () => res.writeHead(200, { "content-type": "application/json" }); if (b.includes("[stall]")) { ok(); return res.write('{"id":"x",'); }
    await wait(1000 * Number(b.match(/\[delay=(\d+)\]/)?.[1] ?? 0)); ok();
    res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "fake", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ title: name, description: "", servings: "2", ingredients: ["1 cup stock"], steps: ["Warm it."] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
}).listen(443);
await begin();
const cook = await signUp(); let n = 0; const dish = () => `Dish-${Date.now().toString(36)}${n++}`;
const count = async (d) => (await api(cook, "GET", `/recipes?query=${d}&limit=50`)).data?.recipes?.filter((r) => r.title.includes(d)).length;
const send = (d, mark, key, signal) => call(cook.token, "POST", "/recipes/import", { clientMutationId: key, source: { type: "text", text: `${d} ${mark}\nServes 2\n1 cup stock\nWarm it.` } }, signal).then((r) => `${r.status} ${r.error ?? (r.data?.mutation?.replayed ? "replayed" : "made")}`).catch((e) => `no answer (${e.name}/${e.cause?.code ?? ""})`);
const timed = async (f) => { const t = Date.now(); const r = await f(); return `${r} in ${((Date.now() - t) / 1000).toFixed(1)} s`; };
await part("plain import works", "API", null, async () => { const d = dish(), k = randomUUID(); const a = await send(d, "", k), b = await send(d, "", k); return `${a}, same again ${b}, recipes ${await count(d)}, provider calls ${calls[d]}`; });
await part("app drops the connection at 3 s, provider answers at 15 s", "API", null, async () => { const d = dish(), k = randomUUID(); const a = await send(d, "[delay=15]", k, AbortSignal.timeout(3000)); const now = await send(d, "[delay=15]", k); await wait(20000); const c1 = await count(d); const later = await send(d, "[delay=15]", k); return `first ${a}; sent again at once ${now}; after 20 s recipes ${c1}; sent again ${later}; recipes ${await count(d)}, provider calls ${calls[d]}`; });
await part("two at once, same key", "API", null, async () => { const d = dish(), k = randomUUID(); const r = await Promise.all([send(d, "[delay=5]", k), send(d, "[delay=5]", k)]); return `${r}; recipes ${await count(d)}, provider calls ${calls[d]}`; });
for (const kind of ["computer", "phone"]) { const c = kind === "computer" ? cook : await signUp(kind), page = c.page; await part("web import of pasted text: answer lost, pressed again", kind, page, async () => { const d = dish(); await go(page, "/recipes/new"); await page.getByRole("list", { name: "How to bring the recipe in" }).getByText(/text/i).first().click(); await page.getByLabel("Recipe text").fill(`${d}\nServes 2\n1 cup stock\nWarm it.`); const b = page.getByRole("button", { name: "Import recipe", exact: true }); arm("lose", (q) => q.method === "POST" && /recipes\/new/.test(q.url)); await b.click(); const lost = await told(page, 5000); await shot(page, `import-lost-${kind}`); const a = await count(d); await b.click(); await wait(5000); await shot(page, `import-again-${kind}`); return `recipes ${a}→${await count(d)}; provider calls ${calls[d]}; at ${new URL(page.url()).pathname}; lost "${lost}", then "${await told(page, 0)}"`; }); }
const slow = ["[hang]", "[stall]"].map(async (m) => { const d = dish(); const k = randomUUID(); return `${m}: ${await timed(() => send(d, m, k))}, provider calls ${calls[d]}, sent again ${await timed(() => send(d, m, k, AbortSignal.timeout(5000)))}`; });
await part("provider never answers / starts then stalls", "API", null, async () => (await Promise.all(slow)).join("; "));
await part("server stopped in the middle of the import", "API", null, async () => {
  const jobs = ["at once and at 5 min", "after 11 min", "every minute", "two at once after 11 min"].map((name) => ({ name, d: dish(), k: randomUUID() })); const first = jobs.map((j) => send(j.d, "[delay=25]", j.k)); await wait(6000);
  execFileSync("docker", ["kill", "sj"]); const cut = Date.now(); say("   killed", new Date().toISOString()); say("   first answers", await Promise.all(first)); execFileSync("docker", ["start", "sj"]); for (let i = 0; i < 60; i++) { if ((await call(null, "GET", "/health").catch(() => ({}))).status === 200) break; await wait(1000); }
  const at = () => `${((Date.now() - cut) / 60000).toFixed(1)} min`; const again = (j) => send(j.d, "", j.k); const said = Object.fromEntries(jobs.map((j) => [j.name, []])); const put = async (j) => said[j.name].push(`${at()} ${await again(j)}`);
  await put(jobs[0]); for (let m = 1; m <= 12; m++) { while (Date.now() - cut < m * 60000) await wait(500); await put(jobs[2]); if (m === 5) await put(jobs[0]); if (m === 11) { await put(jobs[1]); await Promise.all([put(jobs[3]), put(jobs[3])]); await put(jobs[3]); } }
  const out = []; for (const j of jobs) { await put(j); out.push(`${j.name}: ${said[j.name].join(", ")}; recipes ${await count(j.d)}`); } return out.join(" || ");
});
await closeAll(); process.exit(0);
