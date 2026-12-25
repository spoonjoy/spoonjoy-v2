#!/usr/bin/env node
// Makes the recipes of Spoonjoy's own test account private, so a visitor's search doesn't list its half-empty copies
// above real ones (#1384). It is not a migration because production's deploy takes only migrations that add
// (assertAdditiveMigrationSql in scripts/deploy-production-canary.ts).
//
//   node scripts/hide-test-account-recipes.mjs --target-env qa|production [--apply | --undo]
//
// Without --apply or --undo it only reports. D1 is read and written through wrangler (CLOUDFLARE_API_TOKEN). It touches
// one account, found by its id and username together, deletes nothing, and leaves updatedAt alone so that --undo, which
// makes them public again, puts everything back as it was. The search index follows by its triggers
// (app/lib/search-triggers.server.ts).
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { arg } from "./script-environment.mjs";

const TARGETS = {
  qa: ["d1", "execute", "DB", "--remote", "--env", "qa"],
  production: ["d1", "execute", "DB", "--remote"],
};

/** The account, named twice so that a wrong id can't reach a person's recipes. */
const ITS_RECIPES = `"deletedAt" IS NULL AND "chefId" = (SELECT "id" FROM "User" WHERE "id" = 'cleotodoc0000mr08m0an6jmz' AND "username" = 'test-user')`;

export const COUNT_SQL = `SELECT COALESCE(SUM("visibility" = 'public'), 0) AS "public", COALESCE(SUM("visibility" = 'private'), 0) AS "private" FROM "Recipe" WHERE ${ITS_RECIPES}`;
export const HIDE_SQL = `UPDATE "Recipe" SET "visibility" = 'private' WHERE "visibility" = 'public' AND ${ITS_RECIPES}`;
export const UNDO_SQL = `UPDATE "Recipe" SET "visibility" = 'public' WHERE "visibility" = 'private' AND ${ITS_RECIPES}`;

export function parseArgs(argv) {
  const targetEnv = arg(argv, "--target-env");
  if (!Object.hasOwn(TARGETS, targetEnv ?? "")) throw new Error("--target-env must be qa or production.");
  const apply = argv.includes("--apply");
  const undo = argv.includes("--undo");
  if (apply && undo) throw new Error("Give --apply or --undo, not both.");
  return { targetEnv, write: apply ? "apply" : undo ? "undo" : null };
}

export async function main(argv = process.argv.slice(2), { execFile = execFileSync, io = console } = {}) {
  const { targetEnv, write } = parseArgs(argv);
  const d1 = (command) => JSON.parse(execFile(
    "pnpm",
    ["exec", "wrangler", ...TARGETS[targetEnv], "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  )).flatMap((statement) => statement.results ?? []);
  const report = () => {
    const [count] = d1(COUNT_SQL);
    io.log(`The test account in ${targetEnv} has ${count.public} public and ${count.private} private recipes.`);
    return count;
  };
  const before = report();
  if (!write) return before;
  d1(write === "apply" ? HIDE_SQL : UNDO_SQL);
  const after = report();
  const left = write === "apply" ? after.public : after.private;
  if (left > 0) throw new Error(`${left} of the test account's recipes in ${targetEnv} did not change.`);
  return after;
}

/* istanbul ignore if -- @preserve CLI boundary delegates to the tested main above. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
