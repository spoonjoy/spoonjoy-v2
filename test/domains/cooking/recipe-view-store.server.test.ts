// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { DEFAULT_RECIPE_VIEW } from "~/domains/cooking";
import { readRecipeView, saveRecipeView } from "~/domains/cooking/index.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { migratedSqliteD1, type MigratedSqlite } from "../../helpers/migrated-sqlite";
import { createTestUser } from "../../utils";

let db: PrismaClient;

describe("a person's saved recipe view", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("is the defaults signed out and before anything is saved", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    expect(await readRecipeView(db, null)).toEqual(DEFAULT_RECIPE_VIEW);
    expect(await readRecipeView(db, cook.id)).toEqual(DEFAULT_RECIPE_VIEW);
  });

  it("keeps what was saved for that person only, and a second save replaces the first", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    const other = await db.user.create({ data: createTestUser() });
    const larger = { ...DEFAULT_RECIPE_VIEW, largeText: true, notes: false };
    expect(await saveRecipeView(db, cook.id, larger)).toEqual(larger);
    expect(await readRecipeView(db, cook.id)).toEqual(larger);
    expect(await readRecipeView(db, other.id)).toEqual(DEFAULT_RECIPE_VIEW);

    const plain = { ...DEFAULT_RECIPE_VIEW, miseEnPlace: false };
    await saveRecipeView(db, cook.id, plain);
    expect(await readRecipeView(db, cook.id)).toEqual(plain);
    expect(await db.recipeView.count({ where: { userId: cook.id } })).toBe(1);
  });

  it("reads a row it can't make sense of as the defaults", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    await db.recipeView.create({ data: { userId: cook.id, run: "{not json" } });
    expect(await readRecipeView(db, cook.id)).toEqual(DEFAULT_RECIPE_VIEW);
  });

  it("goes with the account", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    await saveRecipeView(db, cook.id, { ...DEFAULT_RECIPE_VIEW, largeText: true });
    await db.user.delete({ where: { id: cook.id } });
    expect(await db.recipeView.count({ where: { userId: cook.id } })).toBe(0);
  });

  it("reads as the defaults while the table hasn't reached D1, and fails on any other error", async () => {
    const missing = { recipeView: { findUnique: vi.fn().mockRejectedValue(new Error("D1_ERROR: no such table: RecipeView: SQLITE_ERROR")) } };
    expect(await readRecipeView(missing as never, "u1")).toEqual(DEFAULT_RECIPE_VIEW);
    const broken = { recipeView: { findUnique: vi.fn().mockRejectedValue(new Error("D1_ERROR: network")) } };
    await expect(readRecipeView(broken as never, "u1")).rejects.toThrow("network");
    const odd = { recipeView: { findUnique: vi.fn().mockRejectedValue("not an error") } };
    await expect(readRecipeView(odd as never, "u1")).rejects.toBe("not an error");
  });
});

describe("a person's saved recipe view on D1", () => {
  let database: MigratedSqlite;

  beforeEach(() => {
    database = migratedSqliteD1();
    database.sqlite.prepare(`INSERT INTO "User" ("id", "email", "username") VALUES (?, ?, ?)`).run("cook", "cook@example.com", "cook");
  });

  afterEach(() => {
    database.close();
  });

  it("reads the defaults before anything is saved, then what was saved, in one row", async () => {
    const binding = database.binding as never;
    expect(await readRecipeView(binding, "cook")).toEqual(DEFAULT_RECIPE_VIEW);
    const larger = { ...DEFAULT_RECIPE_VIEW, largeText: true };
    expect(await saveRecipeView(binding, "cook", larger)).toEqual(larger);
    const plain = { ...DEFAULT_RECIPE_VIEW, stepAmounts: false };
    await saveRecipeView(binding, "cook", plain);
    expect(await readRecipeView(binding, "cook")).toEqual(plain);
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "RecipeView"`).get()).toEqual({ n: 1 });
  });

  it("goes with the account, as the migration says", async () => {
    await saveRecipeView(database.binding as never, "cook", DEFAULT_RECIPE_VIEW);
    database.sqlite.prepare(`DELETE FROM "User" WHERE "id" = ?`).run("cook");
    expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "RecipeView"`).get()).toEqual({ n: 0 });
  });

  it("reads the defaults while the migration hasn't run", async () => {
    database.sqlite.exec(`DROP TABLE "RecipeView"`);
    expect(await readRecipeView(database.binding as never, "cook")).toEqual(DEFAULT_RECIPE_VIEW);
  });
});
