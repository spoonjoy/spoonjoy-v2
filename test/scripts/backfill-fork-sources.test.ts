// @vitest-environment node
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  buildApplyCommands,
  CHAIN_SQL,
  defaultDeps,
  isCliEntry,
  main,
  parseArgs,
  planForkSourceBackfill,
  runCliIfEntry,
  STATEMENTS_PER_COMMAND,
} from "../../scripts/backfill-fork-sources.mjs";
import { migratedSqliteD1 } from "../helpers/migrated-sqlite";

const SITE = "https://example.com/lemon-rice";
const NOW = new Date("2026-12-23T05:00:00.000Z");

function kitchen() {
  const database = migratedSqliteD1();
  const run = (sql: string, ...params: unknown[]) => database.sqlite.prepare(sql).run(...params);
  // Off while arranging: two of these chains point at a recipe that is gone or not yet written.
  database.sqlite.pragma("foreign_keys = OFF");
  run(`INSERT INTO "User" ("id", "email", "username") VALUES ('chef', 'chef@example.com', 'chef')`);
  const recipe = (id: string, sourceRecipeId: string | null, sourceUrl: string | null, visibility = "public") =>
    run(
      `INSERT INTO "Recipe" ("id", "title", "chefId", "sourceRecipeId", "sourceUrl", "visibility", "updatedAt") VALUES (?, ?, 'chef', ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
      id, id, sourceRecipeId, sourceUrl, visibility,
    );
  // An import, its fork and a fork of that fork, made before forks kept the source; then the import went private.
  recipe("import", null, SITE, "private");
  recipe("fork", "import", null);
  recipe("fork-of-fork", "fork", null);
  // A fork whose own page says something else keeps it; a homemade recipe's fork has nothing to take.
  recipe("own-source", "import", "https://other.example/rice");
  recipe("homemade", null, null);
  recipe("homemade-fork", "homemade", null);
  // A fork of a recipe that is gone, and two forks of each other, end without a source.
  recipe("orphan", "missing", null);
  recipe("loop-a", "loop-b", null);
  recipe("loop-b", "loop-a", null);
  // An empty source counts as none.
  recipe("blank", "import", " ");
  const rows = () => database.sqlite.prepare(CHAIN_SQL).all() as Array<{ id: string; sourceRecipeId: string | null; sourceUrl: string | null }>;
  const source = (id: string) => database.sqlite.prepare(`SELECT "sourceUrl", "updatedAt" FROM "Recipe" WHERE "id" = ?`).get(id);
  const apply = (sql: string) => database.sqlite.exec(sql);
  return { database, rows, source, apply };
}

describe("backfilling forks' web sources", () => {
  it("fills each fork down an import's chain from the import, after it went private, and nothing else", () => {
    const { database, rows, source, apply } = kitchen();
    const plan = planForkSourceBackfill(rows());
    expect(plan).toEqual({
      unsourced: 7,
      fills: [
        { id: "blank", sourceUrl: SITE },
        { id: "fork", sourceUrl: SITE },
        { id: "fork-of-fork", sourceUrl: SITE },
      ],
    });

    for (const command of buildApplyCommands(plan.fills, NOW)) apply(command);
    expect(source("fork")).toEqual({ sourceUrl: SITE, updatedAt: NOW.toISOString() });
    expect(source("fork-of-fork")).toEqual({ sourceUrl: SITE, updatedAt: NOW.toISOString() });
    expect(source("own-source")).toEqual({ sourceUrl: "https://other.example/rice", updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(source("homemade-fork")).toEqual({ sourceUrl: null, updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(planForkSourceBackfill(rows())).toEqual({ unsourced: 4, fills: [] });
    database.close();
  });

  it("gives nothing when the chain ends at a recipe with no source and no original", () => {
    expect(planForkSourceBackfill([
      { id: "homemade", sourceRecipeId: null, sourceUrl: null },
      { id: "homemade-fork", sourceRecipeId: "homemade", sourceUrl: null },
    ])).toEqual({ unsourced: 1, fills: [] });
  });

  it("never overwrites a source written since it planned, and quotes what it writes", () => {
    const { database, source, apply } = kitchen();
    apply(`UPDATE "Recipe" SET "sourceUrl" = 'https://since.example/' WHERE "id" = 'fork'`);
    const [command] = buildApplyCommands([{ id: "fork", sourceUrl: SITE }, { id: "fork-of-fork", sourceUrl: "https://example.com/it's" }], NOW);
    apply(command!);
    expect(source("fork")).toMatchObject({ sourceUrl: "https://since.example/" });
    expect(source("fork-of-fork")).toMatchObject({ sourceUrl: "https://example.com/it's" });
    database.close();
  });

  it("splits a large backfill into commands of a bounded size", () => {
    const fills = Array.from({ length: STATEMENTS_PER_COMMAND + 1 }, (_, n) => ({ id: `r${n}`, sourceUrl: SITE }));
    const commands = buildApplyCommands(fills, NOW);
    expect(commands.map((command) => command.split("\n").length)).toEqual([STATEMENTS_PER_COMMAND, 1]);
    expect(buildApplyCommands([], NOW)).toEqual([]);
  });

  it("takes qa or production, and applies only with --apply", () => {
    expect(parseArgs(["--target-env", "qa"])).toEqual({ targetEnv: "qa", apply: false });
    expect(parseArgs(["--target-env", "production", "--apply"])).toEqual({ targetEnv: "production", apply: true });
    expect(() => parseArgs([])).toThrow("--target-env must be qa or production.");
    expect(() => parseArgs(["--target-env", "local"])).toThrow("--target-env must be qa or production.");
  });
});

describe("main", () => {
  /** wrangler as main calls it, over a kitchen's database. */
  function wrangler(kitchenDb: ReturnType<typeof kitchen>, { ignoreWrites = false } = {}) {
    return vi.fn((_command: string, args: string[]) => {
      const sql = args[args.indexOf("--command") + 1]!;
      if (sql === CHAIN_SQL) return JSON.stringify([{ results: kitchenDb.rows() }]);
      if (!ignoreWrites) kitchenDb.apply(sql);
      return JSON.stringify([{ success: true }]);
    });
  }

  it("reports without writing, then applies against the named environment and checks what it wrote", async () => {
    const db = kitchen();
    const io = { log: vi.fn(), error: vi.fn() };
    const execFile = wrangler(db);

    expect(await main(["--target-env", "qa"], { execFile, io, now: () => NOW })).toMatchObject({ unsourced: 7, fills: [{ id: "blank" }, { id: "fork" }, { id: "fork-of-fork" }] });
    expect(io.log).toHaveBeenLastCalledWith("7 forks in qa have no web source; 3 can take one from up their chain.");
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0]![1]).toEqual(["exec", "wrangler", "d1", "execute", "DB", "--remote", "--env", "qa", "--json", "--command", CHAIN_SQL]);

    const applied = await main(["--target-env", "production", "--apply"], { execFile, io, now: () => NOW });
    expect(applied.after).toEqual({ unsourced: 4, fills: [] });
    expect(io.log).toHaveBeenLastCalledWith("Filled 3 forks in production; 4 have no web source anywhere up their chain.");
    expect(execFile.mock.calls[1]![1].slice(0, 6)).toEqual(["exec", "wrangler", "d1", "execute", "DB", "--remote"]);
    expect(db.source("fork-of-fork")).toMatchObject({ sourceUrl: SITE });

    // A second run finds nothing to fill, and writes nothing.
    const calls = execFile.mock.calls.length;
    expect(await main(["--target-env", "production", "--apply"], { execFile, io, now: () => NOW })).toEqual({ unsourced: 4, fills: [] });
    expect(execFile.mock.calls.length).toBe(calls + 1);
    db.database.close();
  });

  it("fails, naming the forks, when a fill didn't hold", async () => {
    const db = kitchen();
    const io = { log: vi.fn(), error: vi.fn() };
    await expect(main(["--target-env", "qa", "--apply"], { execFile: wrangler(db, { ignoreWrites: true }), io, now: () => NOW }))
      .rejects.toThrow("3 forks in qa still have no web source after the backfill wrote 3: blank, fork, fork-of-fork.");
    db.database.close();
  });

  it("runs wrangler and logs to the console by default", () => {
    const deps = defaultDeps();
    expect(deps.io).toBe(console);
    expect(typeof deps.execFile).toBe("function");
    expect(deps.now()).toBeInstanceOf(Date);
  });

  it("reads the process's own arguments by default, and refuses to run without a target", async () => {
    const argv = process.argv;
    process.argv = ["node", "backfill-fork-sources.mjs"];
    try {
      await expect(main()).rejects.toThrow("--target-env must be qa or production.");
    } finally {
      process.argv = argv;
    }
  });

  it("reads wrangler's answer when a statement has no results", async () => {
    const io = { log: vi.fn(), error: vi.fn() };
    const execFile = vi.fn(() => JSON.stringify([{ success: true }]));
    expect(await main(["--target-env", "qa"], { execFile, io })).toEqual({ unsourced: 0, fills: [] });
  });
});

describe("the command line", () => {
  it("runs main only as the entry point, and reports a failure as an exit code", async () => {
    const io = { error: vi.fn() };
    expect(isCliEntry("file:///x/backfill-fork-sources.mjs", null)).toBe(false);
    expect(isCliEntry("file:///x/backfill-fork-sources.mjs")).toBe(false);
    expect(await runCliIfEntry({ moduleUrl: "file:///nowhere.mjs", argv1: "/elsewhere.mjs", runMain: vi.fn(), io })).toBe(false);

    const entry = new URL("../../scripts/backfill-fork-sources.mjs", import.meta.url);
    const argv1 = fileURLToPath(entry);
    const runMain = vi.fn(async () => {
      throw new Error("wrangler is not logged in");
    });
    expect(await runCliIfEntry({ moduleUrl: entry.href, argv1, runMain, io })).toBe(true);
    expect(io.error).toHaveBeenCalledWith("wrangler is not logged in");
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;

    const thrown = vi.fn(async () => {
      throw "plain failure";
    });
    await runCliIfEntry({ moduleUrl: entry.href, argv1, runMain: thrown, io });
    expect(io.error).toHaveBeenLastCalledWith("plain failure");
    process.exitCode = 0;
  });
});
