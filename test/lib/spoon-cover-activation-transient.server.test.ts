// @vitest-environment node
// Making a cook's photo the recipe's cover when D1's connection drops. After each outcome (the
// write never ran, it committed but its answer was lost, or it committed late) the recipe points
// at the new cover and the answer says so, and a write the database never takes fails as
// retryable instead of reporting a cover that is not there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getDb, getLocalDb } from "~/lib/db.server";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { activateSpoonCoverForDecision } from "~/lib/spoon-cover-activation.server";
import type { SpoonCoverCreationDecision } from "~/lib/spoon-cover-decision.server";
import { cleanupDatabase } from "../helpers/cleanup";
import type { FlakyOutcome } from "../helpers/flaky-d1";
import { flakyPrisma } from "../helpers/flaky-prisma";
import { sqliteD1 } from "../helpers/sqlite-d1";
import { createTestRecipe, createTestUser } from "../utils";

const OUTCOMES: FlakyOutcome[] = ["lost", "lost-answer", "late"];

const autoSeed = {
  shouldCreateCover: true,
  reason: "auto-seed",
  coverMode: "auto",
  activeCoverVariant: null,
} satisfies SpoonCoverCreationDecision;

const manual = {
  shouldCreateCover: true,
  reason: "manual-opt-in",
  coverMode: "manual",
  activeCoverVariant: "image",
} satisfies SpoonCoverCreationDecision;

let db: PrismaClient;
let recipeId: string;

async function spoonCover() {
  return db.recipeCover.create({
    data: { recipeId, imageUrl: "https://example.test/spoon.png", sourceType: "spoon", status: "processing" },
  });
}

async function recipeCoverChoice() {
  return db.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
  });
}

beforeEach(async () => {
  await cleanupDatabase();
  db = await getLocalDb();
  const chef = await db.user.create({ data: createTestUser() });
  recipeId = (await db.recipe.create({ data: { ...createTestRecipe(chef.id), chefId: chef.id } })).id;
});

afterEach(async () => {
  await cleanupDatabase();
});

describe("activateSpoonCoverForDecision after a transient D1 error", () => {
  it.each(OUTCOMES)("makes a chosen cook photo the cover once (%s)", async (outcome) => {
    const cover = await spoonCover();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", "update", outcome);

    await expect(activateSpoonCoverForDecision(flaky.db, {
      recipeId,
      coverId: cover.id,
      decision: manual,
      previousActiveCoverId: null,
    })).resolves.toBe(true);

    expect(flaky.failures()).toBe(1);
    await expect(recipeCoverChoice()).resolves.toEqual({ activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" });
  });

  it.each(OUTCOMES)("fills an open cover gap and answers that it did (%s)", async (outcome) => {
    const cover = await spoonCover();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", "updateMany", outcome);

    await expect(activateSpoonCoverForDecision(flaky.db, {
      recipeId,
      coverId: cover.id,
      decision: autoSeed,
      previousActiveCoverId: null,
    })).resolves.toBe(true);

    expect(flaky.failures()).toBe(1);
    await expect(recipeCoverChoice()).resolves.toEqual({ activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "auto" });
  });

  async function choiceNow() {
    return db.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true, updatedAt: true },
    });
  }

  it.each(OUTCOMES)("makes a chosen cook photo the cover once while the recipe is unchanged (%s)", async (outcome) => {
    const cover = await spoonCover();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", "updateMany", outcome);

    await expect(activateSpoonCoverForDecision(flaky.db, {
      recipeId, coverId: cover.id, decision: manual, previousActiveCoverId: null, onlyFrom: await choiceNow(),
    })).resolves.toBe(true);

    expect(flaky.failures()).toBe(1);
    await expect(recipeCoverChoice()).resolves.toEqual({ activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" });
  });

  it("keeps a newer choice when the write is tried again", async () => {
    const cover = await spoonCover();
    const onlyFrom = await choiceNow();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", "updateMany", "lost");
    await db.recipe.update({ where: { id: recipeId }, data: { coverMode: "none" } });

    await expect(activateSpoonCoverForDecision(flaky.db, {
      recipeId, coverId: cover.id, decision: manual, previousActiveCoverId: null, onlyFrom,
    })).resolves.toBe(false);

    await expect(recipeCoverChoice()).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "none" });
  });

  it.each(["Z", "+00:00"])("finds an unchanged recipe on D1 whose time is stored ending in %s", async (ending) => {
    const cover = await spoonCover();
    const d1 = sqliteD1();
    // Prisma's D1 adapter says once per client that D1 has no transactions; this write needs none.
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const stored = (ms: string) => db.$executeRaw`UPDATE "Recipe" SET "updatedAt" = ${`2026-12-27T10:00:00.${ms}${ending}`} WHERE "id" = ${recipeId}`;
      const d1Db = await getDb({ DB: d1.binding as unknown as D1Database });
      const input = { recipeId, coverId: cover.id, decision: manual, previousActiveCoverId: null };
      const onlyFrom = { activeCoverId: null, activeCoverVariant: null, coverMode: "auto", updatedAt: new Date("2026-12-27T10:00:00.123Z") };
      await stored("124");
      await expect(activateSpoonCoverForDecision(d1Db, { ...input, onlyFrom })).resolves.toBe(false);
      await stored("123");
      await expect(activateSpoonCoverForDecision(d1Db, { ...input, onlyFrom })).resolves.toBe(true);
      expect(info).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Cloudflare D1 does not support transactions yet"));
    } finally {
      info.mockRestore();
      d1.close();
    }
  });

  it("answers false when a retry finds the gap closed by a real cover it did not set", async () => {
    const real = await db.recipeCover.create({
      data: { recipeId, imageUrl: "https://example.test/real.png", sourceType: "chef-upload", status: "ready" },
    });
    await db.recipe.update({ where: { id: recipeId }, data: { activeCoverId: real.id, activeCoverVariant: "image", coverMode: "auto" } });
    const cover = await spoonCover();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", "updateMany", "lost");

    await expect(activateSpoonCoverForDecision(flaky.db, {
      recipeId,
      coverId: cover.id,
      decision: autoSeed,
      previousActiveCoverId: real.id,
    })).resolves.toBe(false);

    await expect(recipeCoverChoice()).resolves.toEqual({ activeCoverId: real.id, activeCoverVariant: "image", coverMode: "auto" });
  });

  it.each([
    ["a chosen cook photo", manual, "update", "cover.activate_spoon"],
    ["an automatic cook photo", autoSeed, "updateMany", "cover.auto_seed_spoon"],
  ] as const)("gives up on %s with a retryable error, leaving the recipe as it was", async (_label, decision, method, scope) => {
    const cover = await spoonCover();
    const flaky = flakyPrisma(db);
    flaky.failNext("recipe", method, "lost", "lost", "lost", "lost");

    const failure = activateSpoonCoverForDecision(flaky.db, { recipeId, coverId: cover.id, decision, previousActiveCoverId: null });
    await expect(failure).rejects.toBeInstanceOf(D1WriteUnavailableError);
    await expect(failure).rejects.toMatchObject({ scope });
    await expect(recipeCoverChoice()).resolves.toMatchObject({ activeCoverId: null });
  });
});
