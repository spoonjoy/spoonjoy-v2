// Three made-up cooks. On the live site they are made and removed by sim-callback-throwaway.yml on main, which alone may touch production's data.
import { execFileSync } from "node:child_process"; import { randomBytes } from "node:crypto"; import { existsSync, readFileSync, writeFileSync } from "node:fs"; import bcrypt from "bcryptjs";
const file = `${process.env.RUNNER_TEMP}/people.json`, live = process.env.LABEL === "live", repo = process.env.GITHUB_REPOSITORY, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gh = (args, input) => execFileSync("gh", ["api", ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });
const send = (action, p) => {
  const body = { ref: "main", return_run_details: true, inputs: { action, account_id: p.id, email: p.email, username: p.username, ...(action === "seed" ? { password_hash: bcrypt.hashSync(p.password, 10) } : {}) } };
  const id = JSON.parse(gh(["-X", "POST", `repos/${repo}/actions/workflows/sim-callback-throwaway.yml/dispatches`, "--input", "-"], JSON.stringify(body)) || "{}").workflow_run_id;
  if (!id) throw new Error(`no run id came back for ${action}`);
  return id;
};
const done = async (id) => { for (let i = 0; i < 60; i++) { await sleep(15000); let run; try { run = JSON.parse(gh([`repos/${repo}/actions/runs/${id}`])); } catch { continue; } if (run.status === "completed") return run.conclusion; } return "still going"; };
if (process.argv[2] === "make") {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const people = ["cook"].map((k) => { const tag = randomBytes(4).toString("hex"); return { k, id: `probecb${randomBytes(9).toString("hex")}`, email: `sim-callback-probe-${day}-${tag}@example.com`, username: `simcallbackprobe${tag}`, password: `Pw-${randomBytes(24).toString("hex")}` }; });
  for (const p of people) console.log(`::add-mask::${p.password}`);
  const save = () => writeFileSync(file, JSON.stringify(people), { mode: 0o600 }); save();
  if (live) {
    for (const p of people) { p.seed = send("seed", p); save(); }
    const ends = await Promise.all(people.map((p) => done(p.seed)));
    people.forEach((p, i) => console.log("made", p.k, p.seed, ends[i]));
    if (ends.some((e) => e !== "success")) process.exit(1);
  }
} else if (existsSync(file)) {
  const people = JSON.parse(readFileSync(file, "utf8")).filter((p) => p.seed); let bad = 0;
  await Promise.all(people.map(async (p) => {
    for (const action of p.deleted ? ["scan", "cleanup"] : ["cleanup", "scan"]) { const id = send(action, p), end = await done(id); console.log(p.k, action, id, end); if (end === "success") return; }
    bad++;
  }));
  if (bad) process.exit(1);
}
