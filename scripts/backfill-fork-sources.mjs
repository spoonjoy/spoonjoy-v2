#!/usr/bin/env node
// A fork keeps the web page its recipe first came from (app/lib/recipe-fork.server.ts copies the original's sourceUrl).
// Forks made before that have none; this fills each one in from the nearest recipe up its sourceRecipeId chain that
// has one, so a fork of a fork of an import still names the website, even once the import is private or deleted.
//
//   node scripts/backfill-fork-sources.mjs --target-env qa|production [--apply]
//
// Without --apply it only reports. D1 is read and written through wrangler (CLOUDFLARE_API_TOKEN). It writes only a
// fork whose sourceUrl is still empty, so running it twice changes nothing the second time.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { arg } from "./script-environment.mjs";

const TARGETS = {
  qa: ["d1", "execute", "DB", "--remote", "--env", "qa"],
  production: ["d1", "execute", "DB", "--remote"],
};

/** Every recipe a chain can pass through: forks, and recipes with a web source. */
export const CHAIN_SQL = `SELECT "id", "sourceRecipeId", "sourceUrl" FROM "Recipe" WHERE "sourceRecipeId" IS NOT NULL OR "sourceUrl" IS NOT NULL`;

/** How many updates go in one wrangler command, which keeps each command well under Linux's 128 KB argument limit. */
export const STATEMENTS_PER_COMMAND = 200;

export function parseArgs(argv) {
  const targetEnv = arg(argv, "--target-env");
  if (!Object.hasOwn(TARGETS, targetEnv ?? "")) {
    throw new Error("--target-env must be qa or production.");
  }
  return { targetEnv, apply: argv.includes("--apply") };
}

function webSource(row) {
  return typeof row?.sourceUrl === "string" && row.sourceUrl.trim() ? row.sourceUrl : null;
}

/**
 * The forks that have no web source, and of those, each one's fill: the sourceUrl of the nearest recipe up its chain
 * that has one. A chain that loops or reaches a recipe with no source and no original gives nothing.
 */
export function planForkSourceBackfill(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const unsourced = rows.filter((row) => row.sourceRecipeId && !webSource(row));
  const fills = [];
  for (const fork of unsourced) {
    const seen = new Set([fork.id]);
    let up = byId.get(fork.sourceRecipeId);
    while (up && !seen.has(up.id)) {
      const found = webSource(up);
      if (found) {
        fills.push({ id: fork.id, sourceUrl: found });
        break;
      }
      seen.add(up.id);
      up = up.sourceRecipeId ? byId.get(up.sourceRecipeId) : undefined;
    }
  }
  fills.sort((a, b) => a.id.localeCompare(b.id));
  return { unsourced: unsourced.length, fills };
}

function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** The updates for these fills, in commands of at most STATEMENTS_PER_COMMAND; each writes only a still-empty fork. */
export function buildApplyCommands(fills, now) {
  const at = sqlText(now.toISOString());
  const statements = fills.map(({ id, sourceUrl }) =>
    `UPDATE "Recipe" SET "sourceUrl" = ${sqlText(sourceUrl)}, "updatedAt" = ${at} WHERE "id" = ${sqlText(id)} AND ("sourceUrl" IS NULL OR TRIM("sourceUrl") = '');`,
  );
  const commands = [];
  for (let start = 0; start < statements.length; start += STATEMENTS_PER_COMMAND) {
    commands.push(statements.slice(start, start + STATEMENTS_PER_COMMAND).join("\n"));
  }
  return commands;
}

function runD1({ targetEnv, execFile }, command) {
  const output = execFile(
    "pnpm",
    ["exec", "wrangler", ...TARGETS[targetEnv], "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(output).flatMap((statement) => statement.results ?? []);
}

export function defaultDeps() {
  return { execFile: execFileSync, io: console, now: () => new Date() };
}

export async function main(argv = process.argv.slice(2), deps = defaultDeps()) {
  const { execFile, io, now } = { ...defaultDeps(), ...deps };
  const options = parseArgs(argv);
  const target = { targetEnv: options.targetEnv, execFile };
  const plan = planForkSourceBackfill(runD1(target, CHAIN_SQL));
  io.log(`${plan.unsourced} forks in ${options.targetEnv} have no web source; ${plan.fills.length} can take one from up their chain.`);
  if (!options.apply || plan.fills.length === 0) return plan;
  for (const command of buildApplyCommands(plan.fills, now())) runD1(target, command);
  const after = planForkSourceBackfill(runD1(target, CHAIN_SQL));
  if (after.fills.length > 0) {
    throw new Error(`${after.fills.length} forks in ${options.targetEnv} still have no web source after the backfill wrote ${plan.fills.length}: ${after.fills.slice(0, 5).map((fill) => fill.id).join(", ")}.`);
  }
  io.log(`Filled ${plan.fills.length} forks in ${options.targetEnv}; ${after.unsourced} have no web source anywhere up their chain.`);
  return { ...plan, after };
}

export function isCliEntry(moduleUrl, argv1 = process.argv[1]) {
  return typeof argv1 === "string" && moduleUrl === pathToFileURL(argv1).href;
}

export async function runCliIfEntry({ moduleUrl = import.meta.url, argv1 = process.argv[1], runMain = main, io = console } = {}) {
  if (!isCliEntry(moduleUrl, argv1)) return false;
  try {
    await runMain();
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  return true;
}

await runCliIfEntry();
