// signs a page in: a prepared account on the live site, a fresh sign-up on a copy of our own
import { readFileSync } from "node:fs"; import { randomBytes } from "node:crypto";
const ready = async (p) => { await p.waitForLoadState("load"); await p.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated")); };
let next = 0;
export async function enter(p, base) {
  if (base.includes("spoonjoy.app")) {
    if (next) await new Promise((r) => setTimeout(r, 5000));
    const a = JSON.parse(readFileSync("/tmp/see/accounts.json", "utf8"))[next++]; if (!a) throw new Error("no accounts left");
    await p.goto(`${base}/login`); await ready(p); await p.locator('input[name="identifier"]').fill(a.email); await p.locator('input[name="password"]').fill(a.password);
    await p.getByRole("button", { name: "Sign in", exact: true }).click(); await p.waitForURL((u) => !u.pathname.startsWith("/login")); await ready(p); return a;
  }
  const t = randomBytes(5).toString("hex"), a = { t, email: `codex-e2e-see-${t}@example.com`, username: `codex_e2e_see_${t}`, password: `Pw-${randomBytes(15).toString("hex")}` };
  await p.goto(`${base}/signup`); await ready(p); await p.locator('input[name="email"]').fill(a.email); await p.locator('input[name="username"]').fill(a.username);
  await p.locator('input[name="password"]').fill(a.password); await p.locator('input[name="confirmPassword"]').fill(a.password);
  await p.getByRole("button", { name: "Sign up", exact: true }).click(); await p.waitForURL((u) => !u.pathname.startsWith("/signup")); await ready(p); return a;
}
export async function remove(p, base, a) {
  await p.goto(`${base}/account/settings`); await ready(p); await p.getByRole("button", { name: "Delete account…" }).click(); const box = p.getByTestId("delete-account");
  await box.locator('input[name="confirmUsername"]').pressSequentially(a.username); await box.locator('input[name="password"]').fill(a.password); await box.getByRole("button", { name: "Delete my account" }).click(); await p.waitForURL(/account\/deleted/); console.log("   account deleted");
}
