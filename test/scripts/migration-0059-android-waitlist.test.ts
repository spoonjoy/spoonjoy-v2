// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { join, listed, tellEveryone, type ListDatabase } from "get-the-app";
import { assertAdditiveMigrationSql } from "../../scripts/deploy-production-canary";
import { migratedSqliteD1 } from "../helpers/migrated-sqlite";

const migration = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");

describe("migration 0059 (the Android list)", () => {
  it("mirrors the D1 migration in Prisma's folder, and only adds", () => {
    const sql = migration("migrations/0059_android_waitlist.sql");
    expect(migration("prisma/migrations/20261223020000_android_waitlist/migration.sql")).toBe(sql);
    expect(() => assertAdditiveMigrationSql("0059_android_waitlist.sql", sql)).not.toThrow();
  });

  it("is the table get-the-app lists people in, tells them from once, and forgets them from", async () => {
    const database = migratedSqliteD1();
    const list = database.binding as unknown as ListDatabase;
    await join(list, "cook@example.com");
    await join(list, "cook@example.com", "abc123");
    expect(database.sqlite.prepare(`SELECT "contact", "invite_code", "told_at" FROM "waitlist"`).all())
      .toEqual([{ contact: "cook@example.com", invite_code: "abc123", told_at: null }]);
    expect(await listed(list, "cook@example.com")).toBe(true);
    expect(await listed(list, "other@example.com")).toBe(false);

    const told: string[] = [];
    await tellEveryone(list, { email: async (contact) => { told.push(contact); } });
    expect(told).toEqual(["cook@example.com"]);
    expect(await listed(list, "cook@example.com")).toBe(false);
    database.close();
  });
});
