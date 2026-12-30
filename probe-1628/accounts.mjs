// Makes two test accounts on the live site the way docs/deployment.md says, or removes exactly those. Uses the repository's own smoke helpers.
import { execFileSync } from "node:child_process"; import { randomBytes } from "node:crypto"; import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildDisposableUserInsertD1Args } from "../scripts/smoke-disposable-user.mjs"; import { buildCleanupD1Args, buildUserCountD1Args, parseD1CountOutput } from "../scripts/smoke-live-helpers.mjs";
const file = `${process.env.RUNNER_TEMP}/accounts.json`, on = { targetEnv: "production" };
const d1 = (args, what) => { try { return execFileSync("npx", args.slice(1), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { console.log(what, "refused:", String(e.stderr).replace(/\$2[aby]\$[^\s'"]+/g, "<hash>").slice(0, 400)); process.exit(1); } };
if (process.argv[2] === "make") {
  const all = ["ben", "saver", "off", "phone"].map(() => { const t = randomBytes(5).toString("hex"); return { email: `codex-e2e-see-${t}@example.com`, username: `codex_e2e_see_${t}`, password: `Pw-${randomBytes(15).toString("hex")}` }; });
  for (const a of all) console.log(`::add-mask::${a.password}`);
  writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  for (const a of all) d1(buildDisposableUserInsertD1Args(a, on), "insert");
  console.log("made", all.length, "test accounts");
} else if (existsSync(file)) for (const { email } of JSON.parse(readFileSync(file, "utf8"))) {
  const count = () => parseD1CountOutput(d1([...buildUserCountD1Args(email, on), "--json"], "count"));
  const left = count(); if (left) d1(buildCleanupD1Args(email, on), "delete"); console.log("account left by the page's own Delete account:", left, "| now:", count());
}
