// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertAdditiveMigrationSql } from "../../scripts/deploy-production-canary";
import { migratedSqliteD1 } from "../helpers/migrated-sqlite";

const migration = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");

describe("migration 0063 (sign-ups waiting for their code)", () => {
  it("mirrors the D1 migration in Prisma's folder, and only adds", () => {
    const sql = migration("migrations/0063_sign_up_code.sql");
    expect(migration("prisma/migrations/20261228100000_sign_up_code/migration.sql")).toBe(sql);
    expect(() => assertAdditiveMigrationSql("0063_sign_up_code.sql", sql)).not.toThrow();
  });

  it("starts a waiting sign-up with none of its tries used", () => {
    const database = migratedSqliteD1();
    database.sqlite.prepare(`INSERT INTO "SignUpCode" ("id", "email", "username", "hashedPassword", "codeHash", "expiresAt") VALUES ('a', 'cook@example.com', 'cook', 'hash', 'code', '2026-12-28')`).run();
    expect(database.sqlite.prepare(`SELECT "tries" FROM "SignUpCode"`).all()).toEqual([{ tries: 0 }]);
    database.close();
  });
});
