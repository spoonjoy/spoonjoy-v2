// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { main, parseArgs } from "../../scripts/hide-test-account-recipes.mjs";
import { migratedSqliteD1 } from "../helpers/migrated-sqlite";

const TEST_ACCOUNT = "cleotodoc0000mr08m0an6jmz";

/** The test account and a person's kitchen, with wrangler answering from them. */
function kitchen({ username = "test-user", ignoreWrites = false } = {}) {
  const { sqlite } = migratedSqliteD1();
  const run = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).run(...params);
  run(`INSERT INTO "User" ("id", "email", "username") VALUES (?, 'test@example.com', ?), ('perry', 'perry@example.com', 'perry')`, TEST_ACCOUNT, username);
  const recipe = (id: string, chefId: string, deletedAt: string | null = null) =>
    run(`INSERT INTO "Recipe" ("id", "title", "chefId", "deletedAt", "updatedAt") VALUES (?, ?, ?, ?, '2023-03-01T00:00:00.000Z')`, id, id, chefId, deletedAt);
  recipe("copy-1", TEST_ACCOUNT);
  recipe("copy-2", TEST_ACCOUNT);
  recipe("deleted", TEST_ACCOUNT, "2023-03-02T00:00:00.000Z");
  recipe("original", "perry");
  const execFile = vi.fn((_command: string, args: string[]) => {
    const sql = args[args.indexOf("--command") + 1]!;
    if (sql.startsWith("SELECT")) return JSON.stringify([{ results: sqlite.prepare(sql).all() }]);
    if (!ignoreWrites) sqlite.exec(sql);
    return JSON.stringify([{ success: true }]);
  });
  const recipes = () => sqlite.prepare(`SELECT "id", "visibility", "updatedAt" FROM "Recipe" ORDER BY "id"`).all();
  return { execFile, recipes, io: { log: vi.fn() } };
}

describe("hiding the test account's recipes", () => {
  it("only reports unless told to write", async () => {
    const { execFile, recipes, io } = kitchen();
    const before = recipes();

    await expect(main(["--target-env", "production"], { execFile, io })).resolves.toEqual({ public: 2, private: 0 });
    expect(recipes()).toEqual(before);
    expect(io.log.mock.calls).toEqual([["The test account in production has 2 public and 0 private recipes."]]);
    expect(execFile.mock.calls[0]![1].slice(0, 6)).toEqual(["exec", "wrangler", "d1", "execute", "DB", "--remote"]);
  });

  it("makes that account's recipes private and nobody else's, and undoes it exactly", async () => {
    const { execFile, recipes, io } = kitchen();
    const before = recipes();
    const row = (id: string, visibility: string) => ({ id, visibility, updatedAt: "2023-03-01T00:00:00.000Z" });

    await expect(main(["--target-env", "qa", "--apply"], { execFile, io })).resolves.toEqual({ public: 0, private: 2 });
    expect(recipes()).toEqual([row("copy-1", "private"), row("copy-2", "private"), row("deleted", "public"), row("original", "public")]);

    await expect(main(["--target-env", "qa", "--undo"], { execFile, io })).resolves.toEqual({ public: 2, private: 0 });
    expect(recipes()).toEqual(before);
  });

  it("touches nothing when the id belongs to another username", async () => {
    const { execFile, recipes, io } = kitchen({ username: "somebody" });
    const before = recipes();

    await expect(main(["--target-env", "production", "--apply"], { execFile, io })).resolves.toEqual({ public: 0, private: 0 });
    expect(recipes()).toEqual(before);
  });

  it("fails when a write leaves recipes as they were", async () => {
    const { execFile, io } = kitchen({ ignoreWrites: true });

    await expect(main(["--target-env", "production", "--apply"], { execFile, io })).rejects.toThrow("2 of the test account's recipes in production did not change.");
  });

  it("reads its own command line, which must name a target", async () => {
    await expect(main()).rejects.toThrow("--target-env must be qa or production.");
  });

  it("takes qa or production, and one of --apply and --undo", () => {
    expect(parseArgs(["--target-env", "qa"])).toEqual({ targetEnv: "qa", write: null });
    expect(() => parseArgs(["--target-env", "local"])).toThrow("--target-env must be qa or production.");
    expect(() => parseArgs(["--target-env", "qa", "--apply", "--undo"])).toThrow("Give --apply or --undo, not both.");
  });
});
