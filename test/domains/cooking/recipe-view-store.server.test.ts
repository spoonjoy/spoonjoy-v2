// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { DEFAULT_RECIPE_VIEW } from "~/domains/cooking";
import { changeRecipeView, readRecipeView, readSavedRecipeView, saveRecipeView } from "~/domains/cooking/index.server";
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

  describe("changing some of the choices", () => {
    const change = (binding: unknown, choices: Parameters<typeof changeRecipeView>[2], allows?: Parameters<typeof changeRecipeView>[3]) =>
      changeRecipeView(binding as never, "cook", choices, allows);

    /** The database, where `meanwhile` happens just before each save this makes, up to `times` of them. */
    function racing(meanwhile: (time: number) => Promise<unknown>, times = 1) {
      let time = 0;
      return {
        ...database.binding,
        batch: async (statements: Parameters<MigratedSqlite["binding"]["batch"]>[0]) => {
          if (statements.length > 1 && time < times) await meanwhile(time++);
          return database.binding.batch(statements);
        },
      };
    }

    it("leaves the others as they are, and says when it changed", async () => {
      expect(await readSavedRecipeView(database.binding as never, "cook")).toEqual({ choices: DEFAULT_RECIPE_VIEW, updatedAt: null });
      const first = await change(database.binding, { notes: false });
      expect(first).toEqual({ applied: true, view: { choices: { ...DEFAULT_RECIPE_VIEW, notes: false }, updatedAt: expect.any(Date) } });
      const second = await change(database.binding, { largeText: true });
      expect(second.view.choices).toEqual({ ...DEFAULT_RECIPE_VIEW, notes: false, largeText: true });
      expect(await readSavedRecipeView(database.binding as never, "cook")).toEqual(second.view);
    });

    it("keeps both when another device changes a different choice at the same moment", async () => {
      const phone = racing(() => change(database.binding, { notes: false }));
      expect((await change(phone, { largeText: true })).applied).toBe(true);
      expect(await readRecipeView(database.binding as never, "cook")).toEqual({ ...DEFAULT_RECIPE_VIEW, notes: false, largeText: true });
    });

    it("writes nothing when it is already so, whatever else is asked", async () => {
      expect(await change(database.binding, { notes: true }, async () => false)).toEqual({ applied: true, view: { choices: DEFAULT_RECIPE_VIEW, updatedAt: null } });
      expect(database.sqlite.prepare(`SELECT COUNT(*) AS n FROM "RecipeView"`).get()).toEqual({ n: 0 });
    });

    it("leaves the view alone when the caller no longer allows it, or it changes under every try", async () => {
      await change(database.binding, { notes: false });
      expect(await change(database.binding, { notes: true }, async () => false)).toMatchObject({ applied: false, view: { choices: { notes: false } } });
      const busy = racing((time) => change(database.binding, { miseEnPlace: time % 2 === 1 }), 3);
      expect(await change(busy, { largeText: true })).toMatchObject({ applied: false, view: { choices: { miseEnPlace: false, notes: false, largeText: false } } });
    });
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
