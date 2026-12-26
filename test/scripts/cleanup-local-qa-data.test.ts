import DatabaseSync from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { vi } from "vitest";

import * as cleanup from "../../scripts/cleanup-local-qa-data.mjs";
import { expectConsoleError } from "../warning-policy";

const { buildApplySql, buildDryRunSql, wranglerLocalD1Args } = cleanup;

const originalArgv = process.argv;
const originalExitCode = process.exitCode;

function writableBuffer() {
  let text = "";
  return {
    stream: {
      write(chunk: string) {
        text += String(chunk);
      },
    },
    text: () => text,
  };
}

function wranglerJson(results: unknown[] = []) {
  return JSON.stringify([{ success: true, results }]);
}

/** How many read-only statements one command carries; each starts with WITH. */
function readStatementCount(args: string[]) {
  return args.at(-1)!.match(/^WITH\b/gm)?.length ?? 1;
}

/**
 * A fake Wrangler for a migrated local D1: it answers the schema preflight with the User table and
 * hands every other command to `impl`. Like Wrangler, it answers one result set per statement, so
 * `impl`'s single set is followed by an empty one for each other statement in the command.
 */
function migratedD1(impl: (cmd: string, args: string[]) => Promise<{ stdout?: string; stderr?: string }>) {
  return vi.fn(async (cmd: string, args: string[]) => {
    if (args.join(" ").includes(cleanup.buildSchemaPresentSql())) {
      return { stdout: wranglerJson([{ name: "User" }]), stderr: "" };
    }
    const answer = await impl(cmd, args);
    const others = readStatementCount(args) - 1;
    if (others === 0 || !answer.stdout) return answer;
    const empty = Array.from({ length: others }, () => ({ success: true, results: [] }));
    return { ...answer, stdout: JSON.stringify([...JSON.parse(answer.stdout), ...empty]) };
  });
}

function expectInOrder(text: string, fragments: string[]) {
  let cursor = -1;
  for (const fragment of fragments) {
    const next = text.indexOf(fragment, cursor + 1);
    expect(next, `Expected ${JSON.stringify(fragment)} after index ${cursor}`).toBeGreaterThan(cursor);
    cursor = next;
  }
}

function sqlLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function expectAll(text: string, fragments: string[]) {
  for (const fragment of fragments) {
    expect(text).toContain(fragment);
  }
}

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe("cleanup-local-qa-data", () => {
  it("dry-runs the disposable Spoonjoy QA data patterns", () => {
    const sql = buildDryRunSql();

    expect(sql).toContain("lower(title) LIKE 'e2e %'");
    expect(sql).toContain("lower(title) LIKE 'mobile dock save%'");
    expect(sql).toContain("lower(title) LIKE 'codex %'");
    expect(sql).toContain("id IN (");
    expect(sql).toContain("email LIKE 'codex-%'");
    expect(sql).toContain("email LIKE 'e2e-passkey-%'");
    expect(sql).toContain("instr(username, 'codex_') = 1");
    expect(sql).toContain("instr(username, 'e2e_passkey_') = 1");
    expect(sql).toContain(
      "email LIKE 'codex-%' AND instr(username, 'codex_') = 1 AND instr(email, 'codex-native-') != 1",
    );
    expect(sql).not.toContain("username LIKE 'codex_%'");
    expect(sql).not.toContain("username LIKE 'e2e_passkey_%'");
    expect(sql).not.toContain("lower(coalesce(note,''))");
    expect(sql).not.toContain("OAuthClient");
    expect(sql).toContain("'stale native journey users' AS item");
  });

  it("requires coupled literal email and username markers for generated disposable users", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('real-lookalike', 'person@example.com', 'codexXvictim', datetime('now')),
        ('email-only', 'codex-run@example.com', 'ordinary_user', datetime('now')),
        ('username-only', 'person2@example.com', 'codex_generated', datetime('now')),
        ('codex-disposable', 'codex-run@example.com', 'codex_generated', datetime('now')),
        ('passkey-disposable', 'e2e-passkey-run@example.com', 'e2e_passkey_generated', datetime('now'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: "codex-disposable" }, { id: "passkey-disposable" }]);
  });

  it("sweeps codex-native users only after 3 hours, in every createdAt storage form", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('stale-datetime-text', 'codex-native-r1-1@example.com', 'codex_native_r1_1', datetime('now', '-4 hours')),
        ('stale-iso-text', 'codex-native-r1-2@example.com', 'codex_native_r1_2', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 hours')),
        ('stale-epoch-ms-integer', 'codex-native-r1-3@example.com', 'codex_native_r1_3', (unixepoch('now', '-4 hours') * 1000)),
        ('young-datetime-text', 'codex-native-r1-4@example.com', 'codex_native_r1_4', datetime('now', '-2 hours')),
        ('young-iso-text', 'codex-native-r1-5@example.com', 'codex_native_r1_5', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 hours')),
        ('young-epoch-ms-integer', 'codex-native-r1-6@example.com', 'codex_native_r1_6', (unixepoch('now', '-2 hours') * 1000)),
        ('unparseable-created-at', 'codex-native-r1-7@example.com', 'codex_native_r1_7', 'not a date');
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([
      { id: "stale-datetime-text" },
      { id: "stale-epoch-ms-integer" },
      { id: "stale-iso-text" },
    ]);
  });

  it("sweeps a stale account and keeps a young one in the real @prisma/adapter-d1 createdAt format", () => {
    // @prisma/adapter-d1 serializes every bound Date as `arg.toISOString().replace("Z", "+00:00")`
    // (node_modules/.pnpm/@prisma+adapter-d1@6.19.2.../dist/index.js), so every real
    // `codex-native-*` account's createdAt is stored as e.g. '2026-09-27T12:34:56.789+00:00' --
    // never the space-separated CURRENT_TIMESTAMP form, the 'Z'-suffixed form, or an integer.
    // This is the one storage form that actually matters for correctness.
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        (
          'stale-prisma-d1-offset',
          'codex-native-r2-1@example.com',
          'codex_native_r2_1',
          replace(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 hours'), 'Z', '+00:00')
        ),
        (
          'young-prisma-d1-offset',
          'codex-native-r2-2@example.com',
          'codex_native_r2_2',
          replace(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'Z', '+00:00')
        );
    `);

    const sample = db.prepare("SELECT createdAt FROM User WHERE id = 'stale-prisma-d1-offset'").get() as {
      createdAt: string;
    };
    expect(sample.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$/);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: "stale-prisma-d1-offset" }]);
  });

  it("treats exactly 3 hours old as stale and one second short of 3 hours as young", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('exactly-3h00m00s-old', 'codex-native-r3-1@example.com', 'codex_native_r3_1', datetime('now', '-10800 seconds')),
        ('exactly-2h59m59s-old', 'codex-native-r3-2@example.com', 'codex_native_r3_2', datetime('now', '-10799 seconds'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: "exactly-3h00m00s-old" }]);
  });

  it("keeps a native account with a future createdAt (clock skew) young, never stale", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('clock-skew-future', 'codex-native-r4-1@example.com', 'codex_native_r4_1', datetime('now', '+1 hour'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([]);
  });

  it("sweeps a stale account whose createdAt is stored as a REAL-typed epoch-millisecond value", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('stale-epoch-ms-real', 'codex-native-r5-1@example.com', 'codex_native_r5_1', (unixepoch('now', '-4 hours') * 1000.0)),
        ('young-epoch-ms-real', 'codex-native-r5-2@example.com', 'codex_native_r5_2', (unixepoch('now', '-2 hours') * 1000.0));
    `);

    const sample = db.prepare("SELECT typeof(createdAt) AS t FROM User WHERE id = 'stale-epoch-ms-real'").get() as {
      t: string;
    };
    expect(sample.t).toBe("real");

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: "stale-epoch-ms-real" }]);
  });

  it("never sweeps a young codex-native account through the generic codex clause", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('young-native', 'codex-native-r1-1@example.com', 'codex_native_r1_1', datetime('now')),
        ('young-e2e', 'codex-e2e-s-x@example.com', 'codex_e2e_s_x', datetime('now'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: "young-e2e" }]);
  });

  it("requires both native markers for the stale sweep", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('mismatched-username', 'codex-native-r1-1@example.com', 'ordinary', datetime('now', '-4 hours'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([]);
  });

  it("keeps every LIKE pattern within D1's 50-byte limit", () => {
    for (const sql of [buildApplySql(), buildDryRunSql(), cleanup.buildQaR2CandidateSql()]) {
      const likeLiterals = [...sql.matchAll(/LIKE '((?:[^']|'')*)'/g)].map((match) =>
        match[1].replaceAll("''", "'"),
      );
      expect(likeLiterals.length).toBeGreaterThan(0);
      for (const literal of likeLiterals) {
        expect(Buffer.byteLength(literal, "utf8")).toBeLessThanOrEqual(50);
      }
    }
  });

  it("matches only the one retired seed-qa.mjs identity by its exact id and email", () => {
    // Referenced from the script's own exported constants rather than spelled out here, so this
    // legacy identity literal appears in exactly the one place the demo-source policy allowlists:
    // the scripts/cleanup-local-qa-data.mjs cleanup-target-definition it exercises.
    const legacyId = cleanup.LEGACY_QA_DEMO_USER_ID;
    const legacyEmail = cleanup.LEGACY_QA_DEMO_EMAIL;

    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      INSERT INTO User (id, email, username, createdAt) VALUES
        ('real-lookalike', 'person@example.com', 'sjXqaXdemoXvictim', datetime('now')),
        ('qa-kitchen-chef', 'qa-kitchen-chef@example.com', 'qa_kitchen_chef', datetime('now')),
        -- A real account that happens to share the legacy namespace's username shape must
        -- survive: only the exact retired id+email pair is disposable, not a prefix.
        ('real-ari', 'ari@example.com', 'sj_qa_demo_ari', datetime('now')),
        -- Same id, different email: must not match (the retired account never had this email).
        ('id-only-lookalike', 'someone-else@example.com', 'someone_else', datetime('now')),
        -- Same email, different id: must not match either.
        ('email-only-lookalike', ${sqlLiteral(legacyEmail)}, 'someone_else', datetime('now')),
        (${sqlLiteral(legacyId)}, ${sqlLiteral(legacyEmail)}, 'sj_qa_demo_chef', datetime('now'));
    `);

    const rows = db.prepare(`SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE} ORDER BY id`).all();

    expect(rows).toEqual([{ id: legacyId }]);
  });

  it("drops the retired seed-qa.mjs shared Unit/IngredientRef rows only once orphaned", () => {
    const unitId = cleanup.LEGACY_QA_DEMO_UNIT_ID;
    const ingredientRefId = cleanup.LEGACY_QA_DEMO_INGREDIENT_REF_ID;

    const stillReferenced = new DatabaseSync(":memory:");
    stillReferenced.exec(`
      CREATE TABLE Unit (id TEXT PRIMARY KEY);
      CREATE TABLE IngredientRef (id TEXT PRIMARY KEY);
      CREATE TABLE Ingredient (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      CREATE TABLE ShoppingListItem (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      INSERT INTO Unit VALUES (${sqlLiteral(unitId)});
      INSERT INTO IngredientRef VALUES (${sqlLiteral(ingredientRefId)});
      -- A real, unrelated recipe still uses these shared rows, so they must be kept.
      INSERT INTO Ingredient VALUES ('real-ingredient', ${sqlLiteral(unitId)}, ${sqlLiteral(ingredientRefId)});
    `);
    stillReferenced.exec(cleanup.buildLegacyQaDemoOrphanReferenceCleanupSql());

    expect(stillReferenced.prepare("SELECT id FROM Unit").all()).toEqual([{ id: unitId }]);
    expect(stillReferenced.prepare("SELECT id FROM IngredientRef").all()).toEqual([{ id: ingredientRefId }]);

    const orphaned = new DatabaseSync(":memory:");
    orphaned.exec(`
      CREATE TABLE Unit (id TEXT PRIMARY KEY);
      CREATE TABLE IngredientRef (id TEXT PRIMARY KEY);
      CREATE TABLE Ingredient (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      CREATE TABLE ShoppingListItem (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      INSERT INTO Unit VALUES (${sqlLiteral(unitId)});
      INSERT INTO IngredientRef VALUES (${sqlLiteral(ingredientRefId)});
    `);
    orphaned.exec(cleanup.buildLegacyQaDemoOrphanReferenceCleanupSql());

    expect(orphaned.prepare("SELECT id FROM Unit").all()).toEqual([]);
    expect(orphaned.prepare("SELECT id FROM IngredientRef").all()).toEqual([]);

    const referencedOnlyByShoppingList = new DatabaseSync(":memory:");
    referencedOnlyByShoppingList.exec(`
      CREATE TABLE Unit (id TEXT PRIMARY KEY);
      CREATE TABLE IngredientRef (id TEXT PRIMARY KEY);
      CREATE TABLE Ingredient (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      CREATE TABLE ShoppingListItem (id TEXT PRIMARY KEY, unitId TEXT, ingredientRefId TEXT);
      INSERT INTO Unit VALUES (${sqlLiteral(unitId)});
      INSERT INTO IngredientRef VALUES (${sqlLiteral(ingredientRefId)});
      INSERT INTO ShoppingListItem VALUES ('real-item', ${sqlLiteral(unitId)}, ${sqlLiteral(ingredientRefId)});
    `);
    referencedOnlyByShoppingList.exec(cleanup.buildLegacyQaDemoOrphanReferenceCleanupSql());

    expect(referencedOnlyByShoppingList.prepare("SELECT id FROM Unit").all()).toEqual([{ id: unitId }]);
    expect(referencedOnlyByShoppingList.prepare("SELECT id FROM IngredientRef").all()).toEqual([
      { id: ingredientRefId },
    ]);
  });

  it("soft-deletes recipes and deletes only disposable local support rows on apply", () => {
    const sql = buildApplySql();

    expect(sql).toContain("UPDATE Recipe");
    expect(sql).toContain("SET deletedAt = CURRENT_TIMESTAMP");
    expect(sql).not.toContain("DELETE FROM OAuthClient");
    expect(sql).toContain("DELETE FROM UserCredential");
    expect(sql).toContain("DELETE FROM User");
    expect(sql).toContain("DROP TABLE IF EXISTS main.disposable_users");
  });

  it("builds local-only Wrangler D1 args", () => {
    const args = wranglerLocalD1Args("DB", "SELECT 1;");

    expect(args).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--local",
      "--command",
      "SELECT 1;",
    ]);
    expect(args).not.toContain("--remote");
  });

  it("parses explicit local, QA, and production target environments", () => {
    expect(cleanup.parseCleanupArgs(["--target-env", "local"])).toMatchObject({
      apply: false,
      dbName: "DB",
      target: {
        targetEnv: "local",
        baseUrl: "http://localhost:5173",
        d1Target: "local D1 (--local)",
        r2Target: "local R2 spoonjoy-photos (--local)",
        destructiveScope: "local disposable test data only",
      },
    });
    expect(cleanup.parseCleanupArgs(["--target-env", "qa", "--db", "QA_DB"])).toMatchObject({
      dbName: "QA_DB",
      target: {
        targetEnv: "qa",
        baseUrl: "https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
        d1Target: "QA D1 spoonjoy-qa-2 (--remote --env qa)",
        r2Target: "QA R2 spoonjoy-photos-qa (--remote)",
        destructiveScope: "QA disposable test data only",
      },
    });
    expect(cleanup.parseCleanupArgs(["--target-env", "production"])).toMatchObject({
      target: {
        targetEnv: "production",
        baseUrl: "https://spoonjoy.app",
        d1Target: "production D1 spoonjoy (--remote)",
        r2Target: "production R2 spoonjoy-photos (--remote)",
        destructiveScope: "production read-only by default; exact smoke cleanup only",
      },
    });
  });

  it("reads --older-than-hours as a fixed cutoff time, counted back from --as-of or now, and has none without it", () => {
    const now = { nowSeconds: 1_800_000_000 };
    expect(cleanup.parseCleanupArgs(["--target-env", "qa"], now)).toMatchObject({ createdBefore: 0 });
    expect(cleanup.parseCleanupArgs(["--target-env", "qa", "--older-than-hours", "6"], now)).toMatchObject({ createdBefore: 1_800_000_000 - 21_600 });
    expect(cleanup.parseCleanupArgs(["--target-env", "qa", "--older-than-hours", "6", "--as-of", "1700000000"], now)).toMatchObject({ createdBefore: 1_700_000_000 - 21_600 });
    const before = Math.floor(Date.now() / 1000);
    const { createdBefore } = cleanup.parseCleanupArgs(["--older-than-hours", "1"]);
    expect(createdBefore).toBeGreaterThanOrEqual(before - 3600);
    expect(createdBefore).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) - 3600);
    for (const bad of ["0", "-1", "1.5", "six", "06"]) {
      expect(() => cleanup.parseCleanupArgs(["--target-env", "qa", "--older-than-hours", bad], now)).toThrow(/whole number of hours, at least 1/);
    }
    for (const bad of ["0", "-5", "1.5", "today"]) {
      expect(() => cleanup.parseCleanupArgs(["--older-than-hours", "6", "--as-of", bad], now)).toThrow(/--as-of must be a time in whole seconds since 1970/);
    }
    expect(() => cleanup.parseCleanupArgs(["--as-of", "1700000000"], now)).toThrow("--as-of only applies with --older-than-hours.");
    expect(() => cleanup.parseCleanupArgs(["--older-than-hours", "6", "--as-of", "100"], now)).toThrow("--as-of 100 minus --older-than-hours is before 1970.");
    expect(() => cleanup.parseCleanupArgs(["--older-than-hours", "6"], { nowSeconds: 100 })).toThrow("--as-of 100 minus --older-than-hours is before 1970.");
    expect(() => cleanup.parseCleanupArgs(["--older-than-hours"], now)).toThrow(/Missing value for --older-than-hours/);
  });

  it("leaves every SQL statement unchanged without a cutoff", () => {
    expect(cleanup.disposableUserScope()).toEqual({
      usersWhere: cleanup.DISPOSABLE_USER_WHERE,
      staleNativeWhere: cleanup.STALE_NATIVE_JOURNEY_USER_WHERE,
      keepYoungSql: "",
      keptYoungCountSql: "",
    });
    expect(cleanup.buildApplySql({ createdBefore: 0 })).toBe(cleanup.buildApplySql());
    expect(cleanup.buildDryRunSql({ createdBefore: 0 })).toBe(cleanup.buildDryRunSql());
  });

  it("puts the same fixed cutoff in every statement that chooses disposable accounts", () => {
    const createdBefore = 1_700_000_000;
    const cutoff = "<= 1700000000";
    for (const sql of [
      cleanup.buildQaR2CandidateSql({ createdBefore }),
      cleanup.buildR2ReferenceSql(["profiles/old/a.jpg"], { createdBefore }),
      cleanup.buildQaR2SearchReferenceSql(["profiles/old/a.jpg"], { createdBefore }),
      cleanup.buildBlockerReportSql({ createdBefore }),
      cleanup.buildDryRunSql({ createdBefore }),
      cleanup.buildApplySql({ createdBefore }),
    ]) {
      expect(sql).toContain(cutoff);
      expect(sql.replaceAll(cleanup.STALE_NATIVE_JOURNEY_USER_WHERE, "")).not.toContain("strftime('%s', 'now')");
    }
  });

  it("applies the cutoff to every statement that chooses disposable accounts, on a QA apply", async () => {
    const stdout = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));
    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply", "--older-than-hours", "6", "--as-of", "1700021600"],
      runCommand,
      stdout: stdout.stream,
      stderr: writableBuffer().stream,
    });

    expect(stdout.text()).toContain("Only disposable accounts created before 2023-11-14T22:13:20.000Z, with their data.");
    const sql = runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "));
    const choosing = sql.filter((command) => /disposable_users AS \(|INSERT INTO disposable_users/.test(command));
    expect(choosing.length).toBeGreaterThan(5);
    for (const command of choosing) expect(command).toContain("<= 1700000000");
    const softDeleting = sql.filter((command) => /soft_delete_recipes AS \(|INSERT INTO soft_delete_recipes/.test(command));
    expect(softDeleting.length).toBeGreaterThan(0);
    for (const command of softDeleting) expect(command).toContain(`AND chefId NOT IN (SELECT id FROM User WHERE ${cleanup.DISPOSABLE_USER_WHERE})`);
  });

  it("counts the accounts the cutoff keeps in a dry run, and stale native accounts only past the cutoff", async () => {
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));
    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--older-than-hours", "6", "--as-of", "1700021600"],
      runCommand,
      stdout: writableBuffer().stream,
      stderr: writableBuffer().stream,
    });
    const dryRun = (runCommand.mock.calls.at(-1)![1] as string[]).join(" ");
    expect(dryRun).toContain("disposable users kept because they are newer than the cutoff");
    expect(dryRun).toContain(`WHERE ${cleanup.STALE_NATIVE_JOURNEY_USER_WHERE}\n    AND `);
  });

  it("keeps the backwards-compatible missing-target default as a local dry-run", () => {
    expect(cleanup.parseCleanupArgs([])).toMatchObject({
      apply: false,
      target: {
        targetEnv: "local",
        baseUrl: "http://localhost:5173",
      },
    });
  });

  it("can parse cleanup args from process argv by default", () => {
    process.argv = ["node", "scripts/cleanup-local-qa-data.mjs", "--target-env", "local"];

    expect(cleanup.parseCleanupArgs()).toMatchObject({
      apply: false,
      target: {
        targetEnv: "local",
      },
    });
  });

  it("rejects missing and invalid target env values", () => {
    expect(() => cleanup.parseCleanupArgs(["--target-env"])).toThrow(/Missing value for --target-env/);
    expect(() => cleanup.parseCleanupArgs(["--target-env", "staging"])).toThrow(/local, qa, or production/);
    expect(() => cleanup.parseCleanupArgs(["--remote"])).toThrow(/Use --target-env qa or --target-env production/);
    expect(() => cleanup.parseCleanupArgs(["--db"])).toThrow(/Missing value for --db/);
    expect(() =>
      cleanup.parseCleanupArgs(["--target-env", "qa", "--base-url", "https://spoonjoy.app"]),
    ).toThrow(/QA target mismatch/);
  });

  it("names the run's own database when qa-run-scope has rewritten the QA binding", () => {
    const { target } = cleanup.parseCleanupArgs(["--target-env", "qa"]);
    const runConfig = {
      env: {
        qa: {
          vars: { SPOONJOY_BASE_URL: "https://spoonjoy-v2-qa-run-1-1.mendelow-studio.workers.dev" },
          d1_databases: [{ binding: "DB", database_name: "spoonjoy-qa-run-1-1", database_id: "run-id" }],
        },
      },
    };

    expect(cleanup.formatCleanupTargetSummary(cleanup.resolveRunScopedQaTarget(target, "DB", runConfig))).toEqual([
      "Target environment: qa",
      "Base URL: https://spoonjoy-v2-qa-run-1-1.mendelow-studio.workers.dev",
      "D1 target: QA run D1 spoonjoy-qa-run-1-1 (--remote --env qa, rewritten by qa-run-scope)",
      "R2 target: QA R2 spoonjoy-photos-qa (--remote)",
      "Destructive scope: QA disposable test data only",
    ]);
    expect(cleanup.resolveRunScopedQaTarget(target, "DB", { env: { qa: { d1_databases: [{ binding: "DB", database_name: "spoonjoy-qa-run-1-1" }] } } }))
      .toMatchObject({ baseUrl: target.baseUrl, d1Target: "QA run D1 spoonjoy-qa-run-1-1 (--remote --env qa, rewritten by qa-run-scope)" });
    expect(cleanup.resolveRunScopedQaTarget(target, "OTHER_DB", runConfig)).toBe(target);
    expect(cleanup.resolveRunScopedQaTarget(target, "DB", { env: { qa: { d1_databases: [{ binding: "DB", database_name: "spoonjoy-qa-2" }] } } })).toBe(target);
    expect(cleanup.resolveRunScopedQaTarget(target, "DB", {})).toBe(target);
    const local = cleanup.parseCleanupArgs([]).target;
    expect(cleanup.resolveRunScopedQaTarget(local, "DB", runConfig)).toBe(local);
  });

  it("prints the run database from wrangler.json before a QA cleanup", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));
    const readWranglerConfig = vi.fn(() => ({
      env: { qa: { d1_databases: [{ binding: "DB", database_name: "spoonjoy-qa-run-9-1" }] } },
    }));

    await cleanup.runCleanupCli({ argv: ["--target-env", "qa"], runCommand, stdout: stdout.stream, stderr: stderr.stream, readWranglerConfig });

    expect(readWranglerConfig).toHaveBeenCalledTimes(1);
    expect(stdout.text()).toContain("D1 target: QA run D1 spoonjoy-qa-run-9-1 (--remote --env qa, rewritten by qa-run-scope)\n");
    expect(stdout.text()).not.toContain("D1 target: QA D1 spoonjoy-qa-2 ");
  });

  it("formats the target summary printed before cleanup commands", () => {
    const options = cleanup.parseCleanupArgs(["--target-env", "qa"]);

    expect(cleanup.formatCleanupTargetSummary(options.target)).toEqual([
      "Target environment: qa",
      "Base URL: https://spoonjoy-v2-qa.mendelow-studio.workers.dev",
      "D1 target: QA D1 spoonjoy-qa-2 (--remote --env qa)",
      "R2 target: QA R2 spoonjoy-photos-qa (--remote)",
      "Destructive scope: QA disposable test data only",
    ]);
  });

  it("runs local dry-run and local apply with explicit target summaries and local Wrangler args", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async () => ({ stdout: wranglerJson(), stderr: "" }));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Target environment: local");
    expect(stdout.text()).toContain("Dry run only. Pass --apply to mutate local D1.");
    expect(runCommand).toHaveBeenLastCalledWith(
      "pnpm",
      ["exec", "wrangler", "d1", "execute", "DB", "--local", "--command", buildDryRunSql()],
      expect.objectContaining({ encoding: "utf8" }),
    );

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Applied local QA cleanup.");
    expect(runCommand).toHaveBeenCalledWith(
      "pnpm",
      ["exec", "wrangler", "d1", "execute", "DB", "--local", "--command", buildApplySql()],
      expect.objectContaining({ encoding: "utf8" }),
    );
    expect(runCommand).toHaveBeenLastCalledWith(
      "pnpm",
      ["exec", "wrangler", "d1", "execute", "DB", "--local", "--command", cleanup.buildScratchCleanupSql()],
      expect.objectContaining({ encoding: "utf8" }),
    );
  });

  it("asks a local database each kind of question in one Wrangler process, and QA in one per statement", async () => {
    async function readCommands(targetEnv: string) {
      const runCommand = migratedD1(async () => ({ stdout: wranglerJson(), stderr: "" }));
      await cleanup.runCleanupCli({
        argv: ["--target-env", targetEnv, "--apply"],
        runCommand,
        stdout: writableBuffer().stream,
        stderr: writableBuffer().stream,
      });
      return runCommand.mock.calls.map((call) => call[1]).filter((args) => /^WITH\b/.test(args.at(-1)!));
    }

    const local = await readCommands("local");
    const qa = await readCommands("qa");

    expect(local).toHaveLength(2);
    expect(qa.length).toBeGreaterThan(10);
    expect(qa.map(readStatementCount)).toEqual(qa.map(() => 1));
    // The same statements in the same order, however many processes carry them.
    const statements = (commands: string[][]) => commands.map((args) => args.at(-1)).join("\n").replace(/[;\s]+/g, " ");
    expect(statements(local)).toBe(statements(qa));
  });

  it("refuses a local cleanup when Wrangler answers fewer result sets than it was asked for", async () => {
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => ({
      stdout: wranglerJson(args.at(-1) === cleanup.buildSchemaPresentSql() ? [{ name: "User" }] : []),
      stderr: "",
    }));

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: writableBuffer().stream,
      stderr: writableBuffer().stream,
    })).rejects.toThrow(/R2 candidate preflight did not return one Wrangler result set per statement/);
    expect(runCommand.mock.calls.map((call) => call[1].at(-1))).not.toContain(buildApplySql());
  });

  it.each([
    ["a blocker", (sets: unknown[]) => [...sets.slice(0, -1), { success: true, results: [{ blocker: "blocker_notification_payload", rowId: "event-1" }] }], /blocker_notification_payload:event-1/],
    ["a failure", (sets: unknown[]) => [...sets.slice(0, -1), { success: false, results: [] }], /did not report Wrangler success/],
    ["no results", (sets: unknown[]) => [...sets.slice(0, -1), { success: true }], /did not return a results array/],
    ["one set too many", (sets: unknown[]) => [...sets, { success: true, results: [] }], /one Wrangler result set per statement/],
  ])("deletes nothing locally when the last answer of a shared process is %s", async (_case, change, refusal) => {
    const answer = migratedD1(async (_cmd: string, args: string[]) => ({
      stdout: wranglerJson(args.at(-1)!.includes("candidate_r2_keys") ? [{ action: "delete", key: "covers/seed/photo.jpg" }] : []),
      stderr: "",
    }));
    const runCommand = vi.fn(async (cmd: string, args: string[]) => {
      const result = await answer(cmd, args);
      if (!args.at(-1)!.includes("AS blocker,")) return result;
      return { ...result, stdout: JSON.stringify(change(JSON.parse(result.stdout!))) };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: writableBuffer().stream,
      stderr: writableBuffer().stream,
    })).rejects.toThrow(refusal);

    const commands = runCommand.mock.calls.map((call) => call[1].join(" "));
    expect(commands.filter((command) => command.includes("AS blocker,"))).toHaveLength(1);
    expect(commands.filter((command) => command.includes("r2 object") || command.includes(buildApplySql()))).toEqual([]);
  });

  it("skips local apply with one info line when the local D1 database was never migrated", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    // A never-migrated local D1: every query succeeds but sqlite_master lists no tables.
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    const joinedCalls = runCommand.mock.calls.map((call) => (call as unknown as [string, string[]])[1].join(" "));
    expect(joinedCalls.some((command) => command.includes(cleanup.buildSchemaPresentSql()))).toBe(true);
    expect(joinedCalls.filter((command) => command.includes("candidate_r2_keys"))).toHaveLength(0);
    expect(joinedCalls).not.toContainEqual(expect.stringContaining(buildApplySql()));
    expect(joinedCalls.at(-1)).toContain(cleanup.buildScratchCleanupSql());
    expect(stdout.text()).toContain("Skipped local cleanup: the local D1 database has no schema yet (no User table).\n");
    expect(stdout.text()).not.toContain("Applied local QA cleanup.");
    expect(stderr.text()).toBe("");
  });

  it("detects the schema by asking sqlite_master for the User table", async () => {
    expect(cleanup.buildSchemaPresentSql()).toBe(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'User';",
    );
  });

  it("deletes and verifies exact disposable local R2 keys before D1 cleanup", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "delete", key: "spoons/codex-user/recipe-1/spoon.jpg" }] },
          ]),
          stderr: "",
        };
      }
      if (command.includes("r2 object get")) {
        const error = new Error("NoSuchKey");
        Object.assign(error, { stderr: "The specified key does not exist." });
        throw error;
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    const calls = runCommand.mock.calls.map((call) => call[1] as string[]);
    const joinedCalls = calls.map((args) => args.join(" "));
    expectInOrder(joinedCalls.join("\n"), [
      "candidate_r2_keys",
      "r2_reference_blockers",
      "r2 object delete",
      "r2 object get",
      buildApplySql(),
    ]);
    expect(calls).toEqual(expect.arrayContaining([
      cleanup.buildLocalR2DeleteArgs("spoons/codex-user/recipe-1/spoon.jpg"),
      cleanup.buildLocalR2GetArgs("spoons/codex-user/recipe-1/spoon.jpg"),
    ]));
    expect(stdout.text()).toContain("Deleting 1 local R2 key, 1 at a time.");
    expect(stdout.text()).toContain("Verified deleted local R2 keys: spoons/codex-user/recipe-1/spoon.jpg");
  });

  it("reports retained local R2 keys without deleting them", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      if (args.join(" ").includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "retain", key: "recipes/real-user/recipe-9/source.jpg" }] },
          ]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Retained local R2 keys: recipes/real-user/recipe-9/source.jpg");
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("r2 object delete")]),
    );
  });

  it("prints help without executing a cleanup command", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));

    await cleanup.runCleanupCli({
      argv: ["--help"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Usage: node scripts/cleanup-local-qa-data.mjs");
    expect(stdout.text()).toContain("--target-env local|qa|production");
    expect(stdout.text()).toContain("--older-than-hours N [--as-of SECONDS]");
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("prints help from default process argv/stdout options", async () => {
    process.argv = ["node", "scripts/cleanup-local-qa-data.mjs", "--help"];
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await cleanup.runCleanupCli();

    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining("--target-env local|qa|production"));
  });

  it("forwards Wrangler stderr from successful cleanup checks", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "wrangler note\n" }));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Dry run only");
    expect(stderr.text()).toBe("wrangler note\n");
  });

  it("does not write stderr when Wrangler returns no stderr field", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson() }));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Dry run only");
    expect(stderr.text()).toBe("");
  });

  it("does not write stdout or stderr when Wrangler returns no output fields", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({}));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "local"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Dry run only. Pass --apply to mutate local D1.");
    expect(stdout.text()).not.toContain("[]");
    expect(stderr.text()).toBe("");
  });

  it("runs QA remote dry-run and cleans exact validated R2 keys before D1 apply", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [
                { action: "delete", key: "profiles/codex-user/avatar.jpg" },
                { action: "delete", key: "recipes/codex-user/recipe-1/source.jpg" },
                { action: "delete", key: "spoons/codex-user/recipe-1/spoon.jpg" },
                { action: "retain", key: "recipes/not-disposable/recipe-1/source.jpg", reason: "unsafe namespace" },
              ],
            },
          ]),
          stderr: "",
        };
      }
      if (command.includes("r2 object get")) {
        const error = new Error("NoSuchKey");
        Object.assign(error, { stderr: "The specified key does not exist." });
        throw error;
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Target environment: qa");
    expect(stdout.text()).toContain("Pass --apply to mutate exact validated disposable QA D1/R2 data");
    expect(stdout.text()).not.toContain("mutate local D1");
    expect(runCommand).toHaveBeenLastCalledWith(
      "pnpm",
      ["exec", "wrangler", "d1", "execute", "DB", "--remote", "--env", "qa", "--command", buildDryRunSql()],
      expect.objectContaining({ encoding: "utf8" }),
    );

    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    const calls = runCommand.mock.calls.map((call) => call[1] as string[]);
    const joinedCalls = calls.map((args) => args.join(" "));
    expect(joinedCalls[1]).toContain(cleanup.buildScratchCleanupSql());
    expect(joinedCalls[2]).toContain("sqlite_master");
    expect(joinedCalls[2]).toContain("SearchDocument");
    expect(joinedCalls[2]).toContain("SearchIndexMetadata");
    expect(joinedCalls.filter((command) => command.includes("candidate_r2_keys"))).toHaveLength(5);
    expectInOrder(joinedCalls.join("\n"), [
      "candidate_r2_keys",
      "r2_reference_blockers",
      "blocker_recipe_sourceRecipeId",
      "r2 object delete",
      "r2 object get",
      buildApplySql(),
      cleanup.buildScratchCleanupSql(),
    ]);
    expect(joinedCalls.filter((command) => command.includes(" AS blocker"))).toHaveLength(11);
    expect(joinedCalls.filter((command) => command.includes("candidate_r2_keys"))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("FROM SearchDocument")]),
    );
    // QA keys are deleted several at a time, so only each key's own order is fixed: delete, then check.
    const objectCalls = calls.filter((args) => args.includes("object")).map((args) => args.join(" "));
    const r2Keys = ["profiles/codex-user/avatar.jpg", "recipes/codex-user/recipe-1/source.jpg", "spoons/codex-user/recipe-1/spoon.jpg"];
    expect(objectCalls).toHaveLength(r2Keys.length * 2);
    for (const key of r2Keys) {
      const deleteAt = objectCalls.indexOf(cleanup.buildQaR2DeleteArgs(key).join(" "));
      const getAt = objectCalls.indexOf(cleanup.buildQaR2GetArgs(key).join(" "));
      expect(deleteAt).toBeGreaterThan(-1);
      expect(getAt).toBeGreaterThan(deleteAt);
    }
    expect(stdout.text()).toContain("Deleting 3 QA R2 keys, 4 at a time.");
    expect(joinedCalls.at(-1)).toContain(cleanup.buildScratchCleanupSql());
    expect(stdout.text()).toContain("Retained QA R2 keys: recipes/not-disposable/recipe-1/source.jpg");
    expect(stdout.text()).toContain("Skipped SearchDocument cleanup: table absent.");
    expect(stdout.text()).toContain("Applied QA D1 cleanup.");
    expect(stdout.text()).toContain("Verified deleted QA R2 keys: profiles/codex-user/avatar.jpg");
  });

  it("runs production read-only dry-run and refuses broad production apply", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: wranglerJson(), stderr: "" }));

    await cleanup.runCleanupCli({
      argv: ["--target-env", "production"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Target environment: production");
    expect(stdout.text()).toContain("Production cleanup is read-only for broad disposable sweeps.");
    expect(stdout.text()).toContain("Production broad cleanup is read-only");
    expect(stdout.text()).not.toContain("mutate local D1");
    expect(runCommand).toHaveBeenLastCalledWith(
      "pnpm",
      ["exec", "wrangler", "d1", "execute", "DB", "--remote", "--command", buildDryRunSql()],
      expect.objectContaining({ encoding: "utf8" }),
    );

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "production", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/Refusing broad production cleanup/);
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it("detects CLI entrypoints and routes CLI errors", async () => {
    const onError = vi.fn();
    const runMain = vi.fn(async () => {
      throw new Error("boom");
    });

    expect(cleanup.isCliEntry("file:///tmp/cleanup-local-qa-data.mjs", "/tmp/cleanup-local-qa-data.mjs")).toBe(true);
    expect(cleanup.isCliEntry("file:///tmp/cleanup-local-qa-data.mjs", undefined)).toBe(false);
    expect(
      cleanup.runCliIfEntry({
        moduleUrl: "file:///tmp/other.mjs",
        argv1: "/tmp/cleanup-local-qa-data.mjs",
        runMain,
        onError,
      }),
    ).toBe(false);
    expect(runMain).not.toHaveBeenCalled();

    expect(
      cleanup.runCliIfEntry({
        moduleUrl: "file:///tmp/cleanup-local-qa-data.mjs",
        argv1: "/tmp/cleanup-local-qa-data.mjs",
        runMain,
        onError,
      }),
    ).toBe(true);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.any(Error)));
  });

  it("prints default CLI error output for Error and non-Error failures", () => {
    expectConsoleError("cleanup failed");
    cleanup.defaultCliErrorHandler(new Error("cleanup failed"));
    expect(process.exitCode).toBe(1);

    expectConsoleError("string failure");
    cleanup.defaultCliErrorHandler("string failure");
    expect(process.exitCode).toBe(1);
  });

  it("dry-runs the full D1 disposable target surface without inferring OAuth ownership", () => {
    const sql = buildDryRunSql();

    expectAll(sql, [
      "'hard-delete recipes owned by disposable users'",
      "'soft-delete suspicious recipes owned by non-disposable users'",
      "'disposable users'",
      "'spoons owned by disposable users'",
      "'cross-boundary cleanup blockers'",
      "chefId IN (SELECT id FROM disposable_users)",
      "chefId NOT IN (SELECT id FROM disposable_users)",
    ]);
    expect(sql).not.toContain("coalesce(note");
    expect(sql).not.toContain("OAuthClient");
  });

  it("dry-run blocker count is computed from real cross-boundary blocker queries", () => {
    const sql = buildDryRunSql();

    expect(sql).toContain("SELECT 'cross-boundary cleanup blockers' AS item,");
    expect(sql).toContain("AS count");
    expect(sql).toContain("(SELECT COUNT(*) FROM Recipe");
    expect(sql).toContain("blocker_recipe_activeCoverId");
    expect(sql).toContain("blocker_notification_payload");
    expect(sql).not.toContain("SELECT 'cross-boundary cleanup blockers' AS item, 0 AS count");
  });

  it("applies cleanup from explicit disposable target snapshots before any mutation", () => {
    const sql = buildApplySql();

    expectInOrder(sql, [
      "CREATE TABLE disposable_users",
      "CREATE TABLE hard_delete_recipes",
      "CREATE TABLE soft_delete_recipes",
      "CREATE TABLE disposable_spoons",
      "CREATE TABLE disposable_credentials",
      "CREATE TABLE cleanup_blockers",
    ]);
    expectAll(sql, [
      "INSERT INTO disposable_credentials",
      "ApiCredential",
      "CREATE TABLE disposable_users",
      "DROP TABLE IF EXISTS main.disposable_users",
    ]);
    expect(sql).not.toContain("SELECT id FROM OAuthClient");
    expect(sql).not.toContain("DELETE FROM OAuthClient");
    expect(sql).not.toContain("clientName = 'E2E OAuth Client'");
  });

  it("blocker-reports every non-disposable cross-boundary D1 reference before mutation", () => {
    const sql = buildApplySql();

    expectAll(sql, [
      "blocker_recipe_sourceRecipeId",
      "blocker_recipe_activeCoverId",
      "blocker_spoon_recipeId",
      "blocker_recipe_in_non_disposable_cookbook",
      "blocker_recipe_in_cookbook_addedById",
      "blocker_cover_sourceSpoonId",
      "blocker_cover_createdById",
      "blocker_agent_connection_approvedById",
      "blocker_agent_connection_credentialId",
      "blocker_api_idempotency_credentialId",
      "blocker_notification_payload",
      "SELECT CASE WHEN EXISTS (SELECT 1 FROM cleanup_blockers)",
      "RAISE(ABORT, 'Refusing cleanup because non-disposable rows still reference disposable targets')",
    ]);
    expect(sql).not.toMatch(
      /blocker_(?:api_credential_oauthClientId|oauth_code_userId|oauth_refresh_token_userId)/,
    );
  });

  it("keeps broad cleanup away from OAuth client graphs", () => {
    const sql = buildApplySql();

    expect(sql).not.toContain("OAuthClient");
    expect(sql).not.toContain("OAuthAuthCode");
    expect(sql).not.toContain("OAuthRefreshToken");
  });

  it("keeps exact-ID OAuth cleanup separate from broad signed-test cleanup", () => {
    const applySql = buildApplySql();
    const blockerSql = cleanup.buildBlockerReportSql();
    const exactSql = cleanup.buildExactOauthClientCleanupSql(["client-exact", "client-'quoted"]);

    expectAll(exactSql, [
      "oauthClientId IN ('client-exact', 'client-''quoted')",
      "CREATE TABLE __e2e_exact_credentials",
      "CREATE TABLE __e2e_exact_connections",
      "CREATE TABLE __e2e_exact_idempotency_keys",
      "CREATE TABLE __e2e_exact_mutation_tombstones",
      "DELETE FROM ApiMutationTombstone",
      "DELETE FROM AgentConnectionRequest",
      "DELETE FROM ApiIdempotencyKey",
      "DELETE FROM OAuthGrant",
      "DELETE FROM ApiCredential",
      "DELETE FROM OAuthAuthCode",
      "DELETE FROM OAuthRefreshToken",
      "DELETE FROM OAuthClient",
      "WHERE id IN ('client-exact', 'client-''quoted')",
      "SELECT COUNT(*) FROM AgentConnectionRequest",
      "SELECT COUNT(*) FROM ApiIdempotencyKey",
      "SELECT COUNT(*) FROM ApiMutationTombstone",
      "SELECT COUNT(*) FROM OAuthGrant",
      "DROP TABLE IF EXISTS main.__e2e_exact_credentials",
    ]);
    expectInOrder(exactSql, [
      "DELETE FROM OAuthGrant",
      "DELETE FROM ApiCredential",
      "DELETE FROM OAuthAuthCode",
      "DELETE FROM OAuthRefreshToken",
      "DELETE FROM OAuthClient",
    ]);
    expect(exactSql).not.toContain("clientName");
    expect(exactSql).not.toContain("redirectUris");
    expect(applySql).not.toContain("OAuthClient");
    expect(blockerSql).not.toContain("OAuthClient");
    expect(() => cleanup.buildExactOauthClientCleanupSql([])).toThrow(/exact OAuth client ID/);
    expect(() => cleanup.buildExactOauthClientCleanupSql([""])).toThrow(/non-empty string/);
    expect(() => cleanup.buildExactOauthClientCleanupSql([123])).toThrow(/non-empty string/);
  });

  it("orders credential, cookbook, cover, spoon, recipe, user, and cascade cleanup safely", () => {
    const sql = buildApplySql();

    expectInOrder(sql, [
      "INSERT INTO disposable_credentials",
      "DELETE FROM AgentConnectionRequest",
      "DELETE FROM ApiIdempotencyKey",
      "DELETE FROM OAuthGrant",
      "DELETE FROM ApiCredential",
      "DELETE FROM NativePushDevice",
      "DELETE FROM RecipeCover",
      "DELETE FROM RecipeSpoon",
      "DELETE FROM RecipeInCookbook",
      "DELETE FROM Cookbook",
      "UPDATE Recipe\nSET sourceRecipeId = NULL",
      "DELETE FROM Recipe\nWHERE id IN (SELECT id FROM hard_delete_recipes)",
      "UPDATE Recipe\nSET deletedAt = COALESCE(deletedAt, CURRENT_TIMESTAMP)\nWHERE id IN (SELECT id FROM soft_delete_recipes)",
      "DELETE FROM User\nWHERE id IN (SELECT id FROM disposable_users)",
    ]);
  });

  it("clears recipe forks only inside the disposable hard-delete target set", () => {
    const sql = buildApplySql();

    expect(sql).toContain("UPDATE Recipe\nSET sourceRecipeId = NULL");
    expect(sql).toContain("WHERE id IN (SELECT id FROM hard_delete_recipes)");
    expect(sql).toContain("sourceRecipeId IN (SELECT id FROM hard_delete_recipes)");
    expect(sql).not.toContain("SET sourceRecipeId = NULL\nWHERE sourceRecipeId IS NOT NULL;");
  });

  it("does not touch absent search tables in default apply SQL", () => {
    const sql = buildApplySql();

    expect(sql).toContain("DELETE FROM User");
    expect(sql).not.toContain("SearchDocument");
    expect(sql).not.toContain("SearchIndexMetadata");
    expect(sql).not.toContain("CREATE VIRTUAL TABLE");
  });

  it("cleans existing search tables without creating them", () => {
    const sql = buildApplySql({ existingSearchTables: ["SearchDocument", "SearchIndexMetadata"] });

    expectAll(sql, [
      "SearchDocument",
      "SearchIndexMetadata",
      "DELETE FROM SearchDocument",
      "ownerId IN (SELECT id FROM disposable_users)",
      "entityId IN (SELECT id FROM hard_delete_recipes)",
      "entityId IN (SELECT id FROM soft_delete_recipes)",
      "imageUrl",
      "DELETE FROM SearchIndexMetadata",
    ]);
    expect(sql).not.toContain("CREATE VIRTUAL TABLE");
    expect(sql).not.toContain("CREATE TABLE IF NOT EXISTS SearchIndexMetadata");
  });

  it("builds read-only search table existence SQL outside apply SQL", () => {
    const sql = cleanup.buildSearchTablesExistSql();

    expectAll(sql, [
      "sqlite_master",
      "SearchDocument",
      "SearchIndexMetadata",
    ]);
    expect(sql).not.toContain("CREATE");
    expect(sql).not.toContain("DELETE");

    expect(cleanup.buildQaR2SearchTableExistsSql()).toContain("name IN ('SearchDocument')");
    expect(cleanup.buildQaR2SearchTableExistsSql()).not.toContain("SearchIndexMetadata");
    expect(cleanup.buildSearchTablesExistSql([])).toContain("AND 0;");
  });

  it("distinguishes direct disposable NotificationEvent cleanup from non-disposable payload blockers", () => {
    const sql = buildApplySql();

    expectAll(sql, [
      "DELETE FROM NotificationEvent",
      "recipientId IN (SELECT id FROM disposable_users)",
      "EXISTS (SELECT 1 FROM disposable_users WHERE instr(NotificationEvent.payload, disposable_users.id) > 0)",
      "EXISTS (SELECT 1 FROM hard_delete_recipes WHERE instr(NotificationEvent.payload, hard_delete_recipes.id) > 0)",
      "EXISTS (SELECT 1 FROM disposable_spoons WHERE instr(NotificationEvent.payload, disposable_spoons.id) > 0)",
      "EXISTS (SELECT 1 FROM disposable_covers WHERE instr(NotificationEvent.payload, disposable_covers.id) > 0)",
      "blocker_notification_payload",
    ]);
  });

  it("never builds an id into a concatenated LIKE pattern, which Cloudflare D1 caps at 50 bytes (SQLITE_ERROR 7500 'LIKE or GLOB pattern too complex') — uses instr(...) instead, which has no such limit", () => {
    // A pre-fix scratch user id of this shape ('codex-e2e-scratch-<16-char stamp>-<16-char
    // token>-<n>', 54+ characters) broke QA cleanup: '%' || id || '%' became a 56+ byte runtime
    // LIKE pattern once D1 evaluated it per row. instr(column, expr) performs the same
    // substring test with no pattern-length limit at any id length, so none of these id-based
    // blocker/cleanup queries may ever build a LIKE pattern out of a variable id again —
    // regardless of how long an id gets, which is why this is a text assertion on the
    // generated SQL rather than one tied to a specific id value.
    for (const sql of [buildApplySql(), buildDryRunSql(), cleanup.buildBlockerReportSql()]) {
      expect(sql).not.toContain("LIKE '%' ||");
      expect(sql).not.toContain("' || '%'");
    }
    expect(buildApplySql()).toContain("instr(NotificationEvent.payload, disposable_users.id) > 0");
  });

  it("extracts only Spoonjoy photo keys from /photos/ URLs", () => {
    expect(cleanup.photoKeyFromImageUrl("/photos/profiles/codex-user/avatar.jpg")).toBe(
      "profiles/codex-user/avatar.jpg",
    );
    expect(cleanup.photoKeyFromImageUrl("https://example.com/photo.jpg")).toBeNull();
    expect(cleanup.photoKeyFromImageUrl("/images/chef-rj.png")).toBeNull();
    expect(cleanup.photoKeyFromImageUrl("/photos/")).toBeNull();
    expect(cleanup.photoKeyFromImageUrl(null)).toBeNull();
  });

  it("plans QA R2 cleanup keys, retained keys, and non-disposable surviving-reference blockers", () => {
    const plan = cleanup.planQaR2Cleanup({
      disposableUserIds: ["codex-user"],
      hardDeleteRecipeIds: ["recipe-1"],
      disposableSpoonIds: ["spoon-1"],
      generatedCoverKeys: ["recipes/codex-user/recipe-1/generated-cover.jpg"],
      references: {
        users: [
          { id: "codex-user", photoUrl: "/photos/profiles/codex-user/avatar.jpg" },
          { id: "real-user", photoUrl: "/photos/profiles/codex-user/avatar.jpg" },
        ],
        spoons: [
          {
            id: "spoon-1",
            chefId: "codex-user",
            recipeId: "recipe-1",
            photoUrl: "/photos/spoons/codex-user/recipe-1/spoon.jpg",
          },
          {
            id: "spoon-2",
            chefId: "real-user",
            recipeId: "recipe-2",
            photoUrl: "/photos/spoons/codex-user/recipe-1/spoon.jpg",
          },
        ],
        covers: [
          {
            id: "cover-1",
            recipeId: "recipe-1",
            imageUrl: "/photos/recipes/codex-user/recipe-1/raw.jpg",
            stylizedImageUrl: "/photos/recipes/codex-user/uploads/stylized.jpg",
            sourceImageUrl: "/photos/recipes/codex-user/uploads/source.jpg",
          },
          {
            id: "cover-2",
            recipeId: "recipe-2",
            imageUrl: "/photos/recipes/codex-user/recipe-1/raw.jpg",
            stylizedImageUrl: null,
            sourceImageUrl: null,
          },
        ],
        searchDocuments: [
          {
            id: "search-1",
            ownerId: "real-user",
            imageUrl: "/photos/recipes/codex-user/uploads/source.jpg",
          },
        ],
      },
    });

    expect(plan.deleteKeys).toEqual([
      "profiles/codex-user/avatar.jpg",
      "spoons/codex-user/recipe-1/spoon.jpg",
      "recipes/codex-user/recipe-1/raw.jpg",
      "recipes/codex-user/uploads/stylized.jpg",
      "recipes/codex-user/uploads/source.jpg",
      "recipes/codex-user/recipe-1/generated-cover.jpg",
    ]);
    expect(plan.retainedKeys).toEqual([]);
    expect(plan.blockers).toEqual([
      {
        key: "profiles/codex-user/avatar.jpg",
        reason: "non-disposable User.photoUrl still references candidate key",
        rowId: "real-user",
      },
      {
        key: "spoons/codex-user/recipe-1/spoon.jpg",
        reason: "non-disposable RecipeSpoon.photoUrl still references candidate key",
        rowId: "spoon-2",
      },
      {
        key: "recipes/codex-user/recipe-1/raw.jpg",
        reason: "non-disposable RecipeCover image field still references candidate key",
        rowId: "cover-2",
      },
      {
        key: "recipes/codex-user/uploads/source.jpg",
        reason: "non-disposable SearchDocument.imageUrl still references candidate key",
        rowId: "search-1",
      },
    ]);
  });

  it("retains generated cover keys outside disposable namespaces", () => {
    const plan = cleanup.planQaR2Cleanup({
      disposableUserIds: ["codex-user"],
      hardDeleteRecipeIds: ["recipe-1"],
      generatedCoverKeys: ["recipes/real-user/recipe-9/generated-cover.jpg"],
    });

    expect(plan.deleteKeys).toEqual([]);
    expect(plan.retainedKeys).toEqual(["recipes/real-user/recipe-9/generated-cover.jpg"]);
    expect(plan.blockers).toEqual([]);
  });

  it("plans generated cover keys from the app covers namespace for deletion", () => {
    const plan = cleanup.planQaR2Cleanup({
      generatedCoverKeys: ["covers/1760000000000-generated.png"],
    });

    expect(plan.deleteKeys).toEqual(["covers/1760000000000-generated.png"]);
    expect(plan.retainedKeys).toEqual([]);
    expect(plan.blockers).toEqual([]);
  });

  it("handles default QA R2 planning args, null photo URLs, duplicates, and spoon upload keys", () => {
    expect(cleanup.planQaR2Cleanup()).toEqual({ deleteKeys: [], retainedKeys: [], blockers: [] });

    const plan = cleanup.planQaR2Cleanup({
      disposableUserIds: ["codex-user"],
      references: {
        users: [{ id: "codex-user", photoUrl: null }],
      },
      generatedCoverKeys: [
        "spoons/codex-user/uploads/spoon.jpg",
        "spoons/codex-user/uploads/spoon.jpg",
      ],
    });

    expect(plan.deleteKeys).toEqual(["spoons/codex-user/uploads/spoon.jpg"]);
    expect(plan.retainedKeys).toEqual([]);
    expect(plan.blockers).toEqual([]);
  });

  it("splits R2 candidate collection from surviving-reference checks for D1 compatibility", () => {
    const sql = cleanup.buildQaR2CandidateSql();

    expectAll(sql, [
      "candidate_r2_keys",
      "unsafe disposable user photo namespace",
      "unsafe disposable spoon photo namespace",
      "unsafe disposable cover imageUrl namespace",
      "unsafe disposable cover stylizedImageUrl namespace",
      "unsafe disposable cover sourceImageUrl namespace",
      "WHERE key IS NOT NULL AND key != ''",
    ]);
    expect(sql).not.toContain("r2_reference_blockers");
    const statements = sql.split(/;\s*(?=WITH\b)/);
    expect(statements).toHaveLength(5);
    expect(statements.every((statement) => (statement.match(/\bUNION\b/g) ?? []).length <= 1)).toBe(true);
    expect(statements.every((statement) => /SELECT 'delete' AS action,[\s\S]+ AS key,[\s\S]+ AS reason/.test(statement))).toBe(true);
    expect(sql).not.toContain("FROM SearchDocument");

    const referencesSql = cleanup.buildR2ReferenceSql([
      "profiles/codex-user/avatar.jpg",
      "spoons/codex-user/recipe-1/spoon.jpg",
    ]);
    expectAll(referencesSql, [
      "r2_reference_blockers",
      "blocker_user_photoUrl",
      "blocker_spoon_photoUrl",
      "blocker_cover_imageUrl",
      "blocker_cover_stylizedImageUrl",
      "blocker_cover_sourceImageUrl",
      "profiles/codex-user/avatar.jpg",
      "spoons/codex-user/recipe-1/spoon.jpg",
    ]);
  });

  it("uses literal prefix checks for dynamic R2 namespaces", () => {
    const sql = cleanup.buildQaR2CandidateSql();

    expectAll(sql, [
      "instr(photoUrl, '/photos/profiles/' || id || '/') = 1",
      "instr(photoUrl, '/photos/spoons/' || chefId || '/' || recipeId || '/') = 1",
      "instr(photoUrl, '/photos/spoons/' || chefId || '/uploads/') = 1",
      "instr(imageUrl, '/photos/recipes/' || r.chefId || '/' || dc.recipeId || '/') = 1",
      "instr(stylizedImageUrl, '/photos/recipes/' || r.chefId || '/uploads/') = 1",
      "instr(sourceImageUrl, '/photos/covers/') = 1",
    ]);
    expect(sql).not.toMatch(/\b(?:photoUrl|imageUrl|stylizedImageUrl|sourceImageUrl)\s+(?:NOT\s+)?LIKE\s+'[^']*'\s*\|\|/);
  });

  it("builds an empty base-table R2 blocker query safely", () => {
    const sql = cleanup.buildR2ReferenceSql();

    expect(sql).toContain("SELECT NULL AS key WHERE 0");
    expect(sql).toContain("r2_reference_blockers");
  });

  it("does not classify spoons from non-disposable users by their free-form notes", () => {
    const sql = cleanup.buildQaR2CandidateSql();

    expect(sql).toMatch(/SELECT 'delete' AS action,\s+substr\(photoUrl, length\('\/photos\/'\) \+ 1\) AS key,\s+NULL AS reason\s+FROM disposable_spoons\s+WHERE chefId IN \(SELECT id FROM disposable_users\)/s);
    expect(sql).toMatch(/disposable_spoons AS \(\s+SELECT id, chefId, recipeId, photoUrl FROM RecipeSpoon\s+WHERE chefId IN \(SELECT id FROM disposable_users\)\s+\)/s);
    expect(sql).toContain("instr(photoUrl, '/photos/spoons/' || chefId || '/' || recipeId || '/') = 1");
    expect(sql).toContain("instr(photoUrl, '/photos/spoons/' || chefId || '/uploads/') = 1");
    expect(sql).toContain("'unsafe disposable spoon photo namespace'");
    expect(sql).not.toContain("coalesce(note");
  });

  it("deletes generated cover R2 keys under the app's covers namespace for hard-delete recipes", () => {
    const sql = cleanup.buildQaR2CandidateSql();

    expectAll(sql, [
      "instr(imageUrl, '/photos/covers/') = 1",
      "instr(stylizedImageUrl, '/photos/covers/') = 1",
      "instr(sourceImageUrl, '/photos/covers/') = 1",
    ]);
  });

  it("builds the SearchDocument R2 blocker SQL separately from base candidate collection", () => {
    expect(typeof cleanup.buildQaR2SearchReferenceSql).toBe("function");
    const sql = cleanup.buildQaR2SearchReferenceSql([
      "profiles/codex-user/avatar.jpg",
      "recipes/codex-user/recipe-1/source.jpg",
    ]);

    expectAll(sql, [
      "FROM SearchDocument",
      "blocker_search_imageUrl",
      "SearchDocument.imageUrl still references candidate key",
      "profiles/codex-user/avatar.jpg",
      "recipes/codex-user/recipe-1/source.jpg",
      "sd.ownerId IS NULL OR sd.ownerId NOT IN (SELECT id FROM disposable_users)",
    ]);
  });

  it("builds an empty SearchDocument R2 blocker query safely", () => {
    const sql = cleanup.buildQaR2SearchReferenceSql();

    expect(sql).toContain("SELECT NULL AS key WHERE 0");
    expect(sql).toContain("FROM SearchDocument");
  });

  it("still flags a young native user's SearchDocument reference as a blocker even with a codex-titled recipe", () => {
    // soft_delete_recipes here must exclude native users the same way buildApplySql's and
    // buildDryRunSql's copies do, or a young native user's still-referenced R2 image could be
    // deleted out from under them (the recipe row itself would stay, since buildApplySql/
    // buildDryRunSql correctly exclude it -- but the R2 key backing it would not).
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, createdAt);
      CREATE TABLE Recipe (id TEXT PRIMARY KEY, title TEXT NOT NULL, chefId TEXT NOT NULL);
      CREATE TABLE RecipeSpoon (id TEXT PRIMARY KEY, chefId TEXT NOT NULL);
      CREATE TABLE RecipeCover (id TEXT PRIMARY KEY, recipeId TEXT NOT NULL);
      CREATE TABLE SearchDocument (id TEXT PRIMARY KEY, ownerId TEXT, entityId TEXT, imageUrl TEXT);

      INSERT INTO User (id, email, username, createdAt) VALUES
        ('young-native-user', 'codex-native-r6-1@example.com', 'codex_native_r6_1', datetime('now'));
      -- Native recipes are only ever titled 'Journey ...', never 'codex ...'; this title
      -- deliberately collides with SUSPICIOUS_RECIPE_WHERE to prove the exclusion holds even if
      -- that naming rule were ever violated (forked recipe, manual QA test, bug).
      INSERT INTO Recipe (id, title, chefId) VALUES ('young-native-recipe', 'codex young native recipe', 'young-native-user');
      INSERT INTO SearchDocument (id, ownerId, entityId, imageUrl) VALUES (
        'young-native-search-doc',
        'young-native-user',
        'young-native-recipe',
        '/photos/recipes/young-native-user/young-native-recipe/cover.jpg'
      );
    `);

    const sql = cleanup.buildQaR2SearchReferenceSql(["recipes/young-native-user/young-native-recipe/cover.jpg"]);
    const rows = db.prepare(sql).all();

    expect(rows).toEqual([
      {
        action: "blocker_search_imageUrl",
        key: "recipes/young-native-user/young-native-recipe/cover.jpg",
        reason: "SearchDocument.imageUrl still references candidate key",
      },
    ]);
  });

  it("refuses QA apply before D1 mutation when base tables retain candidate R2 references", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("r2_reference_blockers")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [
                {
                  action: "blocker_user_photoUrl",
                  key: "profiles/codex-user/avatar.jpg",
                  reason: "non-disposable User.photoUrl still references candidate key",
                },
              ],
            },
          ]),
          stderr: "",
        };
      }
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] },
          ]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/non-disposable rows still reference candidate keys/);

    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("formats base-table R2 blockers that omit an optional reason", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("r2_reference_blockers")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "blocker_user_photoUrl", key: "profiles/codex-user/avatar.jpg" }] },
          ]),
          stderr: "",
        };
      }
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] },
          ]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(
      "non-disposable rows still reference candidate keys: blocker_user_photoUrl:profiles/codex-user/avatar.jpg",
    );
  });

  it("fails closed when a base-reference preflight omits Wrangler output", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ action: "delete", key: "spoons/codex-user/recipe-1/spoon.jpg" }] },
          ]),
          stderr: "",
        };
      }
      if (command.includes("r2_reference_blockers")) return { stderr: "" };
      if (command.includes("r2 object get")) {
        const error = new Error("NoSuchKey");
        Object.assign(error, { stderr: "The specified key does not exist." });
        throw error;
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/base R2 reference preflight.*valid Wrangler JSON/i);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("refuses QA apply before D1 mutation when search documents reference candidate R2 keys", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      if (command.includes("sqlite_master") && command.includes("SearchDocument")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ name: "SearchDocument" }] }]), stderr: "" };
      }
      if (command.includes("FROM SearchDocument")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [
                {
                  action: "blocker_search_imageUrl",
                  key: "profiles/codex-user/avatar.jpg",
                  reason: "SearchDocument.imageUrl still references candidate key",
                },
              ],
            },
          ]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/blocker_search_imageUrl:profiles\/codex-user\/avatar\.jpg/);

    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("checks thousands of candidate keys in reference queries that each fit one command-line argument", async () => {
    // Linux refuses any single argument over 128 KiB (spawn E2BIG), which is what failed QA Data
    // Cleanup daily once shared QA held a few thousand disposable photos.
    const keys = Array.from({ length: 3000 }, (_, i) => `recipes/codex-user-${i}/recipe-${i}/cover-1797390001000-${i}.jpg`);
    const lastKey = keys.at(-1)!;
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson(keys.map((key) => ({ action: "delete", key }))), stderr: "" };
      }
      if (command.includes("sqlite_master") && command.includes("SearchDocument")) {
        return { stdout: wranglerJson([{ name: "SearchDocument" }]), stderr: "" };
      }
      if (command.includes("FROM SearchDocument") && command.includes(lastKey)) {
        return {
          stdout: wranglerJson([{ action: "blocker_search_imageUrl", key: lastKey, reason: "SearchDocument.imageUrl still references candidate key" }]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: writableBuffer().stream,
      stderr: writableBuffer().stream,
    })).rejects.toThrow(`blocker_search_imageUrl:${lastKey}`);

    const args = runCommand.mock.calls.flatMap((call) => call[1] as string[]);
    for (const arg of args) expect(Buffer.byteLength(arg)).toBeLessThan(cleanup.MAX_D1_COMMAND_BYTES);
    const referenceQueries = args.filter((arg) => arg.includes("r2_reference_keys(key)"));
    const searchQueries = args.filter((arg) => arg.includes("search_r2_keys(key)"));
    expect(referenceQueries.length).toBeGreaterThan(1);
    expect(searchQueries.length).toBeGreaterThan(1);
    for (const key of keys) {
      expect(referenceQueries.filter((sql) => sql.includes(`('${key}')`))).toHaveLength(1);
      expect(searchQueries.filter((sql) => sql.includes(`('${key}')`))).toHaveLength(1);
    }
    expect(args.join("\n")).not.toContain(buildApplySql());
  });

  it("refuses SQL too long for one command-line argument, naming the fix", () => {
    expect(() => cleanup.wranglerD1Args("DB", "x".repeat(cleanup.MAX_D1_COMMAND_BYTES), { d1Args: ["--remote"] })).toThrow(
      /too long for one wrangler --command argument.*split it/,
    );
  });

  it("reports D1 cleanup blockers before running the apply mutation", async () => {
    expect(typeof cleanup.buildBlockerReportSql).toBe("function");
    const blockerSql = cleanup.buildBlockerReportSql();
    expect(blockerSql).toMatch(/WITH\s+disposable_users AS/s);
    expect(blockerSql).toContain("'blocker_recipe_activeCoverId' AS blocker");
    expect(blockerSql).toContain("id AS rowId");
    expect(blockerSql).not.toContain("CREATE TABLE");
    expect(blockerSql).not.toContain("CREATE VIRTUAL TABLE");
    expect(blockerSql).not.toContain("DELETE FROM");
    expect(blockerSql).not.toContain("SearchDocument");
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("'blocker_recipe_activeCoverId' AS blocker")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [{ blocker: "blocker_recipe_activeCoverId", rowId: "recipe-1" }] },
          ]),
          stderr: "",
        };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "local", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/blocker_recipe_activeCoverId:recipe-1/);

    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
    const sqlCalls = runCommand.mock.calls.map((call) => (call[1] as string[]).at(-1));
    expect(sqlCalls.at(0)).toContain(cleanup.buildScratchCleanupSql());
    expect(sqlCalls).toEqual(expect.arrayContaining([
      expect.stringContaining("'blocker_recipe_activeCoverId' AS blocker"),
    ]));
    expect(sqlCalls.at(-1)).toContain(cleanup.buildScratchCleanupSql());
  });

  it("drops scratch schema in finally when the D1 apply command fails", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      const sql = args.at(-1);
      if (sql === buildApplySql()) throw new Error("D1 apply failed");
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow("D1 apply failed");

    expect(runCommand.mock.calls.at(-1)?.[1]).toEqual([
      "exec",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--local",
      "--command",
      cleanup.buildScratchCleanupSql(),
    ]);
  });

  it("runs QA apply with valid empty R2 candidate results and no R2 delete/get commands", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson(), stderr: "" };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    const joinedCalls = runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "));
    expect(joinedCalls).toEqual(expect.arrayContaining([expect.stringContaining(buildApplySql())]));
    expect(joinedCalls).not.toEqual(expect.arrayContaining([expect.stringContaining("r2 object")]));
    expect(stdout.text()).not.toContain("Deleted QA R2 keys");
    expect(stdout.text()).not.toContain("Verified deleted QA R2 keys");
  });

  it("fails closed when the search-table existence preflight omits Wrangler output", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      if (command.includes("sqlite_master") && command.includes("SearchDocument")) {
        return { stderr: "" };
      }
      if (command.includes("r2 object get")) {
        throw "NoSuchKey";
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/search-table existence preflight.*valid Wrangler JSON/i);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it.each([
    ["non-JSON output", "wrangler completed without a result envelope", /valid Wrangler JSON/i],
    ["malformed JSON", "[not-json]", /valid Wrangler JSON/i],
    ["zero result sets", "[]", /one Wrangler result set per statement/i],
  ])("fails closed when a preflight returns %s", async (_case, preflightOutput, errorPattern) => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: preflightOutput, stderr: "" }));

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(errorPattern);
    expect(runCommand).toHaveBeenCalledTimes(3);
    expect(runCommand.mock.calls.at(0)?.[1]).toEqual(expect.arrayContaining([cleanup.buildScratchCleanupSql()]));
    expect(runCommand.mock.calls.at(-1)?.[1]).toEqual(expect.arrayContaining([cleanup.buildScratchCleanupSql()]));
  });

  it("fails closed when a preflight result does not report success", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async () => ({ stdout: JSON.stringify([{ results: [] }]), stderr: "" }));

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/did not report Wrangler success/i);
    expect(runCommand).toHaveBeenCalledTimes(3);
    expect(runCommand.mock.calls.at(0)?.[1]).toEqual(expect.arrayContaining([cleanup.buildScratchCleanupSql()]));
    expect(runCommand.mock.calls.at(-1)?.[1]).toEqual(expect.arrayContaining([cleanup.buildScratchCleanupSql()]));
  });

  it.each([
    ["search-table existence", "sqlite_master", { unexpected: "table" }, /search-table existence preflight.*row shape/i],
    ["R2 candidate", "candidate_r2_keys", { action: "delete" }, /R2 candidate preflight.*row shape/i],
    ["base R2 reference", "r2_reference_blockers", { action: "unexpected", key: "profiles/disposable/avatar.jpg" }, /base R2 reference preflight.*row shape/i],
    ["D1 blocker", "blocker_recipe_sourceRecipeId", { blocker: "blocker_recipe_sourceRecipeId" }, /D1 cleanup blocker preflight.*row shape/i],
  ])("fails closed on malformed %s rows", async (_case, commandMarker, malformedRow, errorPattern) => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = migratedD1(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes(commandMarker)) return { stdout: wranglerJson([malformedRow]), stderr: "" };
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson([{ action: "delete", key: "profiles/disposable/avatar.jpg" }]), stderr: "" };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "local", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(errorPattern);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("fails closed when search-reference or D1 blocker preflights omit Wrangler output", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      if (command.includes("sqlite_master") && command.includes("SearchDocument")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ name: "SearchDocument" }] }]), stderr: "" };
      }
      if (command.includes("FROM SearchDocument")) {
        return { stderr: "" };
      }
      if (command.includes("'blocker_recipe_activeCoverId' AS blocker")) {
        return { stderr: "" };
      }
      if (command.includes("r2 object get")) {
        throw "NoSuchKey";
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/SearchDocument R2 reference preflight.*valid Wrangler JSON/i);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql({ existingSearchTables: ["SearchDocument"] }))]),
    );
  });

  it("fails closed when candidate rows omit results or candidate output is missing", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    let candidateCalls = 0;
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        candidateCalls += 1;
        return candidateCalls === 1 ? { stdout: JSON.stringify([{}]), stderr: "" } : { stderr: "" };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/R2 candidate preflight.*results array/i);
    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/R2 candidate preflight.*valid Wrangler JSON/i);

    expect(candidateCalls).toBe(2);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining("r2 object")]),
    );
  });

  describe("deleting many R2 keys", () => {
    const keys = Array.from({ length: 20 }, (_, index) => `covers/codex-${index}.jpg`);
    function manyKeysRun(failKey?: string) {
      let inFlight = 0;
      let mostInFlight = 0;
      const deletes: string[] = [];
      const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
        const command = args.join(" ");
        if (command.includes("candidate_r2_keys")) {
          return { stdout: wranglerJson(keys.map((key) => ({ action: "delete", key }))), stderr: "" };
        }
        if (!command.includes("r2 object")) return { stdout: wranglerJson(), stderr: "" };
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        if (command.includes("r2 object delete")) {
          deletes.push(command);
          if (failKey && command.includes(failKey)) throw new Error("Command failed: wrangler r2 object delete: auth");
          return { stdout: "", stderr: "" };
        }
        throw "NoSuchKey";
      });
      return { runCommand, deletes, mostInFlight: () => mostInFlight };
    }

    it("deletes four at a time and verifies every key", async () => {
      const stdout = writableBuffer();
      const run = manyKeysRun();
      await cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand: run.runCommand, stdout: stdout.stream, stderr: writableBuffer().stream });

      expect(cleanup.R2_DELETE_CONCURRENCY).toBe(4);
      expect(run.mostInFlight()).toBe(4);
      expect(run.deletes).toHaveLength(keys.length);
      expect(stdout.text()).toContain("Deleting 20 QA R2 keys, 4 at a time.");
      expect(stdout.text()).toContain(`Verified deleted QA R2 keys: ${keys.join(", ")}`);
    });

    it("stops taking new keys after one fails, and reports that failure", async () => {
      const run = manyKeysRun("covers/codex-1.jpg");
      await expect(
        cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand: run.runCommand, stdout: writableBuffer().stream, stderr: writableBuffer().stream }),
      ).rejects.toThrow(/auth/);
      expect(run.deletes.length).toBeLessThan(keys.length);
    });
  });

  it("verifies R2 deletion when missing errors are reported as strings or stdout", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    let getCalls = 0;
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [
                { action: "delete", key: "profiles/codex-user/avatar.jpg" },
                { action: "delete", key: "spoons/codex-user/uploads/spoon.jpg" },
              ],
            },
          ]),
          stderr: "",
        };
      }
      if (command.includes("r2 object get")) {
        getCalls += 1;
        if (getCalls === 1) throw "NoSuchKey";
        throw { stdout: "The specified key does not exist." };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(stdout.text()).toContain("Verified deleted QA R2 keys: profiles/codex-user/avatar.jpg, spoons/codex-user/uploads/spoon.jpg");
  });

  it.each(["delete", "get"])("does not treat a missing R2 bucket during %s as proof that an object is absent", async (failurePhase) => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson([{ action: "delete", key: "profiles/codex-user/avatar.jpg" }]), stderr: "" };
      }
      if (command.includes(`r2 object ${failurePhase}`)) {
        throw new Error("404 Not Found: R2 bucket not found");
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/R2 bucket not found/);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  describe("transient Cloudflare R2 API refusals", () => {
    const enableR2 = () => Object.assign(new Error("Command failed: pnpm exec wrangler r2 object delete"), {
      stderr: '✘ [ERROR] Failed to fetch /accounts/x/r2/buckets/spoonjoy-photos-qa/objects/covers/a.jpg - 403: Forbidden;\n{"success":false,"errors":[{"code":10042,"message":"Please enable R2 through the Cloudflare Dashboard."}]}',
    });
    const r2Command = (phases: Array<() => unknown>) => {
      let calls = 0;
      return vi.fn(async (_cmd: string, args: string[]) => {
        const command = args.join(" ");
        if (command.includes("candidate_r2_keys")) {
          return { stdout: wranglerJson([{ action: "delete", key: "covers/a.jpg" }]), stderr: "" };
        }
        if (command.includes("r2 object delete")) {
          const phase = phases[calls] ?? (() => ({ stdout: "", stderr: "" }));
          calls += 1;
          return phase();
        }
        if (command.includes("r2 object get")) throw "NoSuchKey";
        return { stdout: wranglerJson(), stderr: "" };
      });
    };

    it("retries a refused delete with backoff and then verifies it", async () => {
      const stdout = writableBuffer();
      const stderr = writableBuffer();
      const sleep = vi.fn(async () => {});
      const runCommand = r2Command([
        () => { throw enableR2(); },
        () => { throw { stderr: "Failed to fetch /accounts/x/r2/buckets/b/objects/covers/a.jpg - 503: Service Unavailable" }; },
        () => ({ stdout: "", stderr: "" }),
      ]);

      await cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: stdout.stream, stderr: stderr.stream, sleep });

      expect(sleep.mock.calls.map((call) => call[0])).toEqual([5_000, 15_000]);
      expect(stdout.text()).toContain("Cloudflare's R2 API refused the delete of covers/a.jpg for a moment; trying again in 5 s (retry 1 of 3).");
      expect(stdout.text()).toContain("Verified deleted QA R2 keys: covers/a.jpg");
      expect(stdout.text()).not.toMatch(/warn/i);
    });

    it("waits with a real timer by default", async () => {
      vi.useFakeTimers();
      try {
        const stdout = writableBuffer();
        const stderr = writableBuffer();
        const runCommand = r2Command([() => { throw enableR2(); }]);
        const done = cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: stdout.stream, stderr: stderr.stream });
        await vi.advanceTimersByTimeAsync(5_000);
        await done;
        expect(stdout.text()).toContain("Verified deleted QA R2 keys: covers/a.jpg");
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives up after three retries", async () => {
      const stdout = writableBuffer();
      const stderr = writableBuffer();
      const sleep = vi.fn(async () => {});
      const runCommand = r2Command([0, 1, 2, 3].map(() => () => { throw enableR2(); }));

      await expect(cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: stdout.stream, stderr: stderr.stream, sleep }))
        .rejects.toThrow(/wrangler r2 object delete/);
      expect(sleep).toHaveBeenCalledTimes(3);
    });

    it("never retries an error that is not a transient API refusal", async () => {
      const stdout = writableBuffer();
      const stderr = writableBuffer();
      const sleep = vi.fn(async () => {});
      const runCommand = r2Command([() => { throw new Error("404 Not Found: R2 bucket not found"); }]);

      await expect(cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: stdout.stream, stderr: stderr.stream, sleep }))
        .rejects.toThrow(/R2 bucket not found/);
      expect(sleep).not.toHaveBeenCalled();
    });

    it.each([
      ["429", { stderr: "Failed to fetch /accounts/x/r2/buckets/b/objects/k - 429: Too Many Requests" }, true],
      ["a plain string", 'Please enable R2 through the Cloudflare Dashboard.', true],
      ["stdout code", { stdout: '{"errors":[{"code": 10042}]}' }, true],
      ["403 without 10042", { stderr: "Failed to fetch /accounts/x/r2/buckets/b/objects/k - 403: Forbidden" }, false],
      ["lost connection", { stderr: "▲ [WARNING] A fetch request failed, likely due to a connectivity issue.\n\n✘ [ERROR] fetch failed" }, true],
      ["missing key", new Error("The specified key does not exist."), false],
      ["nothing", undefined, false],
    ])("classifies %s", (_label, error, transient) => {
      expect(cleanup.isTransientR2ApiError(error)).toBe(transient);
    });
  });

  describe("transient Cloudflare D1 API errors", () => {
    // Journeys run 45348033648 lost part 2 to this answer on its final scratch-table drop, after
    // every journey had passed.
    const internalError = () => ({
      stderr: [
        "✘ [ERROR] A request to the Cloudflare API (/accounts/x/d1/database/526dc279/query) failed.",
        "",
        "  internal error; reference = e_fPYqxG_abeefd612d4f474bafdcf610e84d81a7 [code: 7429]",
      ].join("\n"),
    });
    const scratchDrop = (phases: Array<() => unknown>) => {
      let calls = 0;
      return vi.fn(async (_cmd: string, args: string[]) => {
        if (args.join(" ").includes("DROP TABLE IF EXISTS main.__e2e_exact_mutation_tombstones")) {
          const phase = phases[calls] ?? (() => ({ stdout: wranglerJson(), stderr: "" }));
          calls += 1;
          return phase();
        }
        return { stdout: wranglerJson(), stderr: "" };
      });
    };

    it.each([
      ["the 7429 answer run 45348033648 got", internalError(), true],
      ["an internal authentication error", { stderr: "A request to the Cloudflare API (/accounts/x/workers/scripts/s/deployments) failed.\n  Internal authentication error: internal server error [code: 10500]" }, true],
      ["a 503", { stderr: "A request to the Cloudflare API (/accounts/x/d1/database/d/query) failed.\n  Service Unavailable [code: 503]" }, true],
      ["an SQL error", { stderr: "A request to the Cloudflare API (/accounts/x/d1/database/d/query) failed.\n  no such table: User: SQLITE_ERROR [code: 7500]" }, false],
      ["a plain string", "A request to the Cloudflare API (/accounts/x/d1/database/d/query) failed.\n  internal error [code: 7429]", true],
      ["a 429 on stdout", { stdout: "A request to the Cloudflare API (/accounts/x/d1/database/d/query) failed.\n  Too Many Requests [code: 429]" }, true],
      ["the setup seed's answer in run 45350929268", { stderr: "✘ [ERROR] internal error; reference = e_fPYqxG_6426c8fd1ef74c4ead37ff6d25179260" }, true],
      ["an internal error from somewhere else", new Error("internal error"), false],
      ["nothing", undefined, false],
    ])("classifies %s", (_label, error, transient) => {
      expect(cleanup.isTransientCloudflareApiError(error)).toBe(transient);
    });

    it("retries a D1 command with backoff when Cloudflare answers an internal error", async () => {
      const stdout = writableBuffer();
      const stderr = writableBuffer();
      const sleep = vi.fn(async () => {});
      const runCommand = scratchDrop([() => { throw internalError(); }, () => { throw internalError(); }]);

      await cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: stdout.stream, stderr: stderr.stream, sleep });

      expect(sleep.mock.calls.map((call) => call[0])).toEqual([5_000, 15_000]);
      expect(stdout.text()).toContain("Cloudflare's D1 API answered an internal error; trying the D1 command again in 5 s (retry 1 of 3).");
      expect(stdout.text()).toContain("trying the D1 command again in 15 s (retry 2 of 3).");
      expect(stdout.text()).not.toMatch(/warn/i);
      expect(stderr.text()).toBe("");
    });

    it("gives up after three retries with an error that says the failure was Cloudflare's", async () => {
      const sleep = vi.fn(async () => {});
      const runCommand = scratchDrop(Array.from({ length: 8 }, () => () => { throw internalError(); }));

      const failure = cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: writableBuffer().stream, stderr: writableBuffer().stream, sleep });

      await expect(failure).rejects.toBeInstanceOf(cleanup.TransientCloudflareApiError);
      await expect(failure).rejects.toThrow("Cloudflare's D1 API still answered an internal error after 3 retries");
      expect(sleep.mock.calls.map((call) => call[0])).toEqual([5_000, 15_000, 30_000]);
    });

    it("never retries a D1 error that is not Cloudflare's", async () => {
      const sleep = vi.fn(async () => {});
      const runCommand = scratchDrop([() => { throw new Error("no such table: User: SQLITE_ERROR"); }]);

      await expect(cleanup.runCleanupCli({ argv: ["--target-env", "qa", "--apply"], runCommand, stdout: writableBuffer().stream, stderr: writableBuffer().stream, sleep }))
        .rejects.toThrow("no such table: User");
      expect(sleep).not.toHaveBeenCalled();
    });

    it("exits 75 with the reason on stdout when Cloudflare's failure outlasted the retries", () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        cleanup.defaultCliErrorHandler(new cleanup.TransientCloudflareApiError("Cloudflare's D1 API still answered an internal error after 3 retries"));
        expect(log).toHaveBeenCalledWith("Cloudflare's D1 API still answered an internal error after 3 retries");
        expect(process.exitCode).toBe(cleanup.TRANSIENT_CLOUDFLARE_EXIT_CODE);
        expect(cleanup.TRANSIENT_CLOUDFLARE_EXIT_CODE).toBe(75);
      } finally {
        log.mockRestore();
        process.exitCode = originalExitCode;
      }
    });
  });

  it("fails QA apply when R2 verification still fetches a deleted key", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/QA R2 object still exists after delete/);
  });

  it("surfaces unexpected R2 verification failures", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      if (command.includes("r2 object get")) {
        throw new Error("network timeout");
      }
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/network timeout/);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("surfaces unexpected R2 deletion failures before D1 mutation", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson([{ action: "delete", key: "profiles/codex-user/avatar.jpg" }]), stderr: "" };
      }
      if (command.includes("r2 object delete")) throw new Error("R2 permission denied");
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    })).rejects.toThrow(/R2 permission denied/);
    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });

  it("deletes R2 first so a failed D1 apply remains discoverable and retryable", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: JSON.stringify([{ success: true, results: [{ action: "delete", key: "profiles/codex-user/avatar.jpg" }] }]), stderr: "" };
      }
      if (command.includes(buildApplySql())) {
        throw new Error("D1 apply failed");
      }
      if (command.includes("r2 object get")) throw "NoSuchKey";
      return { stdout: wranglerJson(), stderr: "" };
    });

    await expect(
      cleanup.runCleanupCli({
        argv: ["--target-env", "qa", "--apply"],
        runCommand,
        stdout: stdout.stream,
        stderr: stderr.stream,
      }),
    ).rejects.toThrow(/D1 apply failed/);

    expectInOrder(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" ")).join("\n"), [
      "r2 object delete",
      "r2 object get",
      buildApplySql(),
    ]);
  });

  it("treats an already-missing R2 delete as an idempotent retry before D1 apply", async () => {
    const stdout = writableBuffer();
    const stderr = writableBuffer();
    const runCommand = vi.fn(async (_cmd: string, args: string[]) => {
      const command = args.join(" ");
      if (command.includes("candidate_r2_keys")) {
        return { stdout: wranglerJson([{ action: "delete", key: "profiles/codex-user/avatar.jpg" }]), stderr: "" };
      }
      if (command.includes("r2 object delete") || command.includes("r2 object get")) throw "NoSuchKey";
      return { stdout: wranglerJson(), stderr: "" };
    });

    await cleanup.runCleanupCli({
      argv: ["--target-env", "qa", "--apply"],
      runCommand,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    expect(runCommand.mock.calls.map((call) => (call[1] as string[]).join(" "))).toEqual(
      expect.arrayContaining([expect.stringContaining(buildApplySql())]),
    );
  });
});
