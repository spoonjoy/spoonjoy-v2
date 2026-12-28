// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { ApiPrincipal } from "~/lib/api-auth.server";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import * as placeholderCoverModule from "~/lib/ai-placeholder-cover.server";
import { getLocalDb } from "~/lib/db.server";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } from "~/lib/recipe-title-uniqueness.server";
import { callSpoonjoyApiOperation, type SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import { expectConsoleError } from "../warning-policy";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { flakyD1, type FlakyOutcome } from "../helpers/flaky-d1";
import { createTestUser } from "../utils";

// The MCP create_recipe and update_recipe tools with a D1 binding: the recipe, its fields
// and its replaced steps go to D1 as one batch (through the SQLite-backed fake binding),
// leaving the same rows as the Prisma path, which still runs where there is no binding.

let db: PrismaClient;
let d1: SqliteD1;
let principal: ApiPrincipal;

function context(DB?: D1ReadDatabase): SpoonjoyApiContext {
  return { db, principal, env: DB ? { DB } : null };
}

async function graph(recipeId: string) {
  const recipe = await db.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    include: {
      steps: {
        orderBy: { stepNum: "asc" },
        include: { ingredients: { include: { unit: true, ingredientRef: true } } },
      },
    },
  });
  return {
    description: recipe.description,
    servings: recipe.servings,
    sourceUrl: recipe.sourceUrl,
    chefId: recipe.chefId,
    coverMode: recipe.coverMode,
    steps: recipe.steps.map((step) => ({
      stepNum: step.stepNum,
      stepTitle: step.stepTitle,
      description: step.description,
      duration: step.duration,
      ingredients: step.ingredients.map((ingredient) => `${ingredient.quantity} ${ingredient.unit.name} ${ingredient.ingredientRef.name}`).sort(),
    })),
    uses: await db.stepOutputUse.count({ where: { recipeId } }),
  };
}

async function createdId(result: unknown): Promise<string> {
  return (result as { recipe: { id: string } }).recipe.id;
}

const steps = [
  { title: "Soak", description: "Soak the beans", duration: 60, ingredients: [{ name: "Black Beans", quantity: 2, unit: "Cup" }] },
  { description: "Simmer", ingredients: [{ name: "salt", quantity: 1, unit: "tsp" }, { name: "Water", quantity: 4, unit: "cup" }] },
];

describe("MCP recipe tools on a D1 binding", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    d1 = sqliteD1();
    // MCP resolves the owner by lower-cased email.
    const testUser = createTestUser();
    const user = await db.user.create({ data: { ...testUser, email: testUser.email.toLowerCase() } });
    principal = { id: user.id, email: user.email, username: user.username, source: "bearer", scopes: ["kitchen:read", "kitchen:write"] };
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  it("creates a recipe with its steps in one batch, as the Prisma path does", async () => {
    // The placeholder job runs inline here (no waitUntil) and writes its own D1 batch when it
    // fails without an image key. It has its own tests, so stub it to count only the create.
    const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
    try {
      const args = (title: string) => ({ title, description: "Hearty", servings: "4", sourceUrl: "https://example.com/beans", steps });
      const viaPrisma = await createdId(await callSpoonjoyApiOperation("create_recipe", args("Prisma Beans"), context()));
      const before = d1.roundTrips();
      const viaD1 = await createdId(await callSpoonjoyApiOperation("create_recipe", args("D1 Beans"), context(d1.binding)));

      expect(d1.statements.filter((statement) => statement.sql.startsWith("SELECT json(")).length).toBe(1);
      expect(d1.roundTrips() - before).toBe(1);
      expect(placeholder).toHaveBeenLastCalledWith(expect.objectContaining({ recipeId: viaD1 }));
      expect(await graph(viaD1)).toEqual(await graph(viaPrisma));
    } finally {
      placeholder.mockRestore();
    }
  });

  it("returns a step's ingredients in the order the chef wrote them, as the recipe page lists them", async () => {
    const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
    try {
      const rice = [{
        description: "Simmer rice in stock until tender.",
        ingredients: [{ name: "jasmine rice", quantity: 1, unit: "cup" }, { name: "chicken stock", quantity: 2, unit: "cup" }],
      }];
      const created = await callSpoonjoyApiOperation("create_recipe", { title: "Lemon Herb Rice", steps: rice }, context(d1.binding)) as {
        recipe: { steps: Array<{ ingredients: Array<{ name: string }> }> };
      };

      expect(created.recipe.steps[0].ingredients.map((ingredient) => ingredient.name)).toEqual(["jasmine rice", "chicken stock"]);
    } finally {
      placeholder.mockRestore();
    }
  });

  it("reports a title taken between the check and the write, and rethrows other failures", async () => {
    const racing: D1ReadDatabase = {
      prepare: (sql) => d1.binding.prepare(sql),
      async batch(statements) {
        await db.recipe.create({ data: { title: "Race", chefId: principal.id } });
        return d1.binding.batch(statements as never);
      },
    };
    await expect(callSpoonjoyApiOperation("create_recipe", { title: "Race", steps }, context(racing)))
      .rejects.toThrow(ACTIVE_RECIPE_TITLE_CONFLICT_ERROR);
    await expect(db.recipe.count({ where: { title: "Race" } })).resolves.toBe(1);

    const failing: D1ReadDatabase = { prepare: (sql) => d1.binding.prepare(sql), batch: async () => { throw new Error("D1 is down"); } };
    await expect(callSpoonjoyApiOperation("create_recipe", { title: "Down", steps }, context(failing))).rejects.toThrow("D1 is down");
  });

  it.each([
    ["fields", { title: "Renamed", description: null, servings: "8", sourceUrl: null }],
    ["steps", { steps: [{ description: "Just one", ingredients: [{ name: "Rice", quantity: 1, unit: "cup" }] }] }],
    ["fields and steps", { description: "Both", steps: [] }],
    ["one step's text", { stepPatches: [{ stepNum: 2, description: "Simmer until tender", duration: 45 }, { stepNum: 1, title: null }] }],
  ])("updates %s in one batch, as the Prisma path does", async (_label, update) => {
    const seed = async (title: string) => createdId(await callSpoonjoyApiOperation("create_recipe", { title, steps }, context()));
    const viaPrisma = await seed("Update via Prisma");
    const viaD1 = await seed("Update via D1");
    const title = (id: string) => ("title" in update ? { title: `${update.title} ${id}` } : {});

    await callSpoonjoyApiOperation("update_recipe", { id: viaPrisma, ...update, ...title(viaPrisma) }, context());
    const before = d1.roundTrips();
    await callSpoonjoyApiOperation("update_recipe", { id: viaD1, ...update, ...title(viaD1) }, context(d1.binding));

    expect(d1.roundTrips() - before).toBe(1);
    expect(await graph(viaD1)).toEqual(await graph(viaPrisma));
  });

  // Sync finds changed cookbooks by updatedAt, and a cookbook shows a recipe's cover and counts it
  // only for those who can read it, so another cook's copy goes stale unless the change touches it.
  it.each([
    ["without a D1 binding", false],
    ["on a D1 binding", true],
  ])("touches the cookbooks holding a recipe when who can see it changes, and not for a new title, %s", async (_label, onD1) => {
    const old = new Date("2026-01-01T00:00:00.000Z");
    const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Shared soup", steps }, context()));
    const other = await db.user.create({ data: createTestUser() });
    const cookbook = await db.cookbook.create({ data: { title: "Their book", authorId: other.id, updatedAt: old } });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: id, addedById: other.id } });
    const touchedBy = async (update: object) => {
      await callSpoonjoyApiOperation("update_recipe", { id, ...update }, context(onD1 ? d1.binding : undefined));
      return (await db.cookbook.findUniqueOrThrow({ where: { id: cookbook.id } })).updatedAt.getTime() > old.getTime();
    };

    expect(await touchedBy({ title: "Renamed soup" })).toBe(false);
    expect(await touchedBy({ visibility: "private" })).toBe(true);
  });

  it("leaves a recipe alone when there is nothing to update", async () => {
    const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Untouched", steps }, context()));
    const before = d1.roundTrips();
    await callSpoonjoyApiOperation("update_recipe", { id }, context(d1.binding));
    expect(d1.roundTrips()).toBe(before);
  });

  it("stops an update whose title was taken, or whose recipe went away, before the write", async () => {
    const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Mine", steps }, context()));
    const interleaved = (before: () => Promise<unknown>): D1ReadDatabase => ({
      prepare: (sql) => d1.binding.prepare(sql),
      async batch(statements) {
        await before();
        return d1.binding.batch(statements as never);
      },
    });

    await expect(callSpoonjoyApiOperation("update_recipe", { id, title: "Taken", steps: [] }, context(interleaved(
      () => db.recipe.create({ data: { title: "Taken", chefId: principal.id } }),
    )))).rejects.toThrow(ACTIVE_RECIPE_TITLE_CONFLICT_ERROR);
    expect((await graph(id)).steps).toHaveLength(2);

    await expect(callSpoonjoyApiOperation("update_recipe", { id, description: "Gone" }, context(interleaved(
      () => db.recipe.delete({ where: { id } }),
    )))).rejects.toThrow("Recipe not found");
  });

  it("answers after three lost races instead of writing", async () => {
    const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Contested home", steps }, context()));
    let races = 0;
    // A rival holds the title only while each batch runs, so every check passes and every batch loses.
    const rivalDuringBatch: D1ReadDatabase = {
      prepare: (sql) => d1.binding.prepare(sql),
      async batch(statements) {
        races += 1;
        const rival = await db.recipe.create({ data: { title: "Contested", chefId: principal.id } });
        try {
          return await d1.binding.batch(statements as never);
        } finally {
          await db.recipe.delete({ where: { id: rival.id } });
        }
      },
    };
    await expect(callSpoonjoyApiOperation("update_recipe", { id, title: "Contested" }, context(rivalDuringBatch)))
      .rejects.toThrow("This recipe changed while this request ran; reload it and try again.");
    expect(races).toBe(3);
  });

  describe("delete_recipe", () => {
    const OLD = new Date("2026-01-01T00:00:00.000Z");

    async function seedInCookbook(title: string) {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title, steps }, context()));
      const cookbook = await db.cookbook.create({ data: { title: `${title} book`, authorId: principal.id } });
      await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: id, addedById: principal.id } });
      await db.recipe.update({ where: { id }, data: { updatedAt: OLD } });
      await db.cookbook.update({ where: { id: cookbook.id }, data: { updatedAt: OLD } });
      return { id, cookbookId: cookbook.id };
    }

    async function syncState(recipeId: string, cookbookId: string) {
      const recipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });
      const cookbook = await db.cookbook.findUniqueOrThrow({ where: { id: cookbookId } });
      const tombstones = await db.nativeSyncTombstone.findMany({ where: { resourceId: recipeId } });
      return {
        deleted: recipe.deletedAt !== null,
        updatedAtIsDeletedAt: recipe.updatedAt.getTime() === recipe.deletedAt?.getTime(),
        cookbookTouched: cookbook.updatedAt.getTime() === recipe.deletedAt?.getTime(),
        tombstones: tombstones.map((tombstone) => ({
          accountId: tombstone.accountId,
          resourceType: tombstone.resourceType,
          title: tombstone.title,
          deletedAtMatches: tombstone.deletedAt.getTime() === recipe.deletedAt?.getTime(),
        })),
      };
    }

    const synced = (title: string) => ({
      deleted: true,
      updatedAtIsDeletedAt: true,
      cookbookTouched: true,
      tombstones: [{ accountId: principal.id, resourceType: "recipe", title, deletedAtMatches: true }],
    });

    it.each([
      ["without a D1 binding", false],
      ["on a D1 binding, in one batch", true],
    ])("writes the sync tombstone, bumps updatedAt and touches the cookbooks %s", async (_label, onD1) => {
      const { id, cookbookId } = await seedInCookbook("Tombstoned Soup");
      const before = d1.roundTrips();

      const result = await callSpoonjoyApiOperation("delete_recipe", { id }, context(onD1 ? d1.binding : undefined));

      expect(result).toMatchObject({ deleted: true, recipe: { id, title: "Tombstoned Soup", deletedAt: expect.any(String) } });
      expect(d1.roundTrips() - before).toBe(onD1 ? 1 : 0);
      expect(await syncState(id, cookbookId)).toEqual(synced("Tombstoned Soup"));
    });

    it("answers a delete that lost the race to another delete as already deleted, writing nothing twice", async () => {
      const { id, cookbookId } = await seedInCookbook("Raced Soup");
      const otherDelete: D1ReadDatabase = {
        prepare: (sql) => d1.binding.prepare(sql),
        async batch(statements) {
          if (!(await db.recipe.findUniqueOrThrow({ where: { id } })).deletedAt) {
            await callSpoonjoyApiOperation("delete_recipe", { id }, context());
          }
          return d1.binding.batch(statements as never);
        },
      };

      const result = await callSpoonjoyApiOperation("delete_recipe", { id }, context(otherDelete));

      const recipe = await db.recipe.findUniqueOrThrow({ where: { id } });
      expect(result).toEqual({ deleted: false, recipe: { id, title: "Raced Soup", deletedAt: recipe.deletedAt!.toISOString() } });
      expect(await syncState(id, cookbookId)).toEqual(synced("Raced Soup"));
    });

    it("answers the changed-recipe message when every attempt loses a race and the recipe stays active", async () => {
      const { id } = await seedInCookbook("Contested Soup");
      let batches = 0;
      // Another request deletes the recipe just before each batch and restores it just after,
      // so the guard fails every time while the recipe is still active afterwards.
      const flickering: D1ReadDatabase = {
        prepare: (sql) => d1.binding.prepare(sql),
        async batch(statements) {
          batches += 1;
          await db.recipe.update({ where: { id }, data: { deletedAt: new Date() } });
          try {
            return await d1.binding.batch(statements as never);
          } finally {
            await db.recipe.update({ where: { id }, data: { deletedAt: null } });
          }
        },
      };

      await expect(callSpoonjoyApiOperation("delete_recipe", { id }, context(flickering)))
        .rejects.toThrow("This recipe changed while this request ran; reload it and try again.");
      expect(batches).toBeGreaterThan(1);
      await expect(db.recipe.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ deletedAt: null });
      await expect(db.nativeSyncTombstone.count({ where: { resourceId: id } })).resolves.toBe(0);
    });

    it("answers Recipe not found when the recipe is removed before the batch", async () => {
      const { id } = await seedInCookbook("Vanishing Soup");
      const removed: D1ReadDatabase = {
        prepare: (sql) => d1.binding.prepare(sql),
        async batch(statements) {
          await db.recipeInCookbook.deleteMany({ where: { recipeId: id } });
          await db.recipe.deleteMany({ where: { id } });
          return d1.binding.batch(statements as never);
        },
      };

      await expect(callSpoonjoyApiOperation("delete_recipe", { id }, context(removed))).rejects.toThrow("Recipe not found");
      await expect(db.nativeSyncTombstone.count({ where: { resourceId: id } })).resolves.toBe(0);
    });
  });

  describe("with a cover image", () => {
    const image = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");
    const imageContext = (DB?: D1ReadDatabase): SpoonjoyApiContext => ({ ...context(DB), allowLocalImageFallback: true });

    async function coverState(recipeId: string) {
      const recipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, include: { covers: true } });
      return {
        coverMode: recipe.coverMode,
        activeCoverVariant: recipe.activeCoverVariant,
        activeIsTheCover: recipe.covers.length === 1 && recipe.activeCoverId === recipe.covers[0]!.id,
        covers: recipe.covers.map((cover) => ({
          sourceType: cover.sourceType,
          status: cover.status,
          generationStatus: cover.generationStatus,
          failureReason: cover.failureReason,
          imageUrl: cover.imageUrl,
        })),
        ...(await graph(recipeId)),
      };
    }

    it("creates and updates a recipe with its cover in one batch, as the Prisma path does", async () => {
      const viaPrisma = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Cover Prisma", imageUrl: image, steps }, imageContext()));
      const viaD1 = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Cover D1", imageUrl: image, steps }, imageContext(d1.binding)));
      expect(await coverState(viaD1)).toEqual(await coverState(viaPrisma));

      const plainPrisma = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Plain Prisma", steps }, context()));
      const plainD1 = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Plain D1", steps }, context()));
      await callSpoonjoyApiOperation("update_recipe", { id: plainPrisma, imageUrl: image }, imageContext());
      await callSpoonjoyApiOperation("update_recipe", { id: plainD1, imageUrl: image }, imageContext(d1.binding));
      expect(await coverState(plainD1)).toEqual(await coverState(plainPrisma));
    });

    it.each<FlakyOutcome>(["lost", "lost-answer", "late"])("adds a cover once when D1 drops the connection during the update (%s)", async (outcome) => {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Flaky cover", steps }, context()));
      const flaky = flakyD1(d1.binding);
      // The update's batch opens with the "recipe is still active" guard.
      flaky.failNext(/"deletedAt" IS NULL\) THEN/, outcome);

      await callSpoonjoyApiOperation("update_recipe", { id, title: "Flaky cover renamed", imageUrl: image }, imageContext(flaky.binding));

      expect(flaky.failures()).toBe(1);
      // create_recipe without an image also queued an AI placeholder; the chef's own covers are what count.
      const recipe = await db.recipe.findUniqueOrThrow({ where: { id }, include: { covers: { where: { sourceType: "chef-upload" } } } });
      expect(recipe.title).toBe("Flaky cover renamed");
      expect(recipe.covers).toHaveLength(1);
      expect(recipe.activeCoverId).toBe(recipe.covers[0]!.id);
    });

    it.each<FlakyOutcome>(["lost-answer", "late"])("finds its own stamp on the recipe when an update without an image loses its answer (%s)", async (outcome) => {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Stamped", steps }, context()));
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/"deletedAt" IS NULL\) THEN/, outcome);

      await callSpoonjoyApiOperation("update_recipe", { id, title: "Stamped again" }, context(flaky.binding));

      expect(flaky.failures()).toBe(1);
      await expect(db.recipe.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ title: "Stamped again" });
    });

    it("answers a retryable error, writing nothing, when D1 stays unavailable", async () => {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Down cover", steps }, context()));
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/"deletedAt" IS NULL\) THEN/, "lost", "lost", "lost", "lost");

      await expect(callSpoonjoyApiOperation("update_recipe", { id, imageUrl: image }, imageContext(flaky.binding)))
        .rejects.toBeInstanceOf(D1WriteUnavailableError);
      await expect(db.recipeCover.count({ where: { recipeId: id, sourceType: "chef-upload" } })).resolves.toBe(0);
    });

    it("keeps one cover when an agent repeats the update with the same image", async () => {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Repeat cover", steps }, context()));
      await callSpoonjoyApiOperation("update_recipe", { id, imageUrl: image }, imageContext(d1.binding));
      const first = await db.recipe.findUniqueOrThrow({ where: { id } });

      await callSpoonjoyApiOperation("update_recipe", { id, imageUrl: image }, imageContext(d1.binding));

      await expect(db.recipeCover.count({ where: { recipeId: id, sourceType: "chef-upload" } })).resolves.toBe(1);
      await expect(db.recipe.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ activeCoverId: first.activeCoverId });

      // A different image is a new cover.
      const other = image.replace(/.$/, "A");
      await callSpoonjoyApiOperation("update_recipe", { id, imageUrl: other }, imageContext(d1.binding));
      await expect(db.recipeCover.count({ where: { recipeId: id, sourceType: "chef-upload" } })).resolves.toBe(2);
    });

    it("writes nothing when the cover insert fails", async () => {
      const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: "Keep me", steps }, context()));
      await db.$executeRawUnsafe(`CREATE TRIGGER "McpRecipeD1_cover_abort" BEFORE INSERT ON "RecipeCover"
        BEGIN SELECT RAISE(ABORT, 'cover_insert_failed'); END`);
      try {
        await expect(callSpoonjoyApiOperation("create_recipe", { title: "Broken cover", imageUrl: image, steps }, imageContext(d1.binding)))
          .rejects.toThrow("cover_insert_failed");
        await expect(callSpoonjoyApiOperation("update_recipe", { id, title: "Renamed", imageUrl: image, steps: [] }, imageContext(d1.binding)))
          .rejects.toThrow("cover_insert_failed");
      } finally {
        await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "McpRecipeD1_cover_abort"`);
      }
      await expect(db.recipe.count({ where: { title: "Broken cover" } })).resolves.toBe(0);
      await expect(db.recipe.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ title: "Keep me", activeCoverId: null });
      expect((await graph(id)).steps).toHaveLength(2);
    });
  });

  describe("placeholder cover on create", () => {
    const image = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");

    afterEach(() => {
      vi.restoreAllMocks();
    });

    for (const path of ["Prisma", "D1"] as const) {
      const ctx = (extra: Partial<SpoonjoyApiContext> = {}): SpoonjoyApiContext => ({ ...context(path === "D1" ? d1.binding : undefined), ...extra });

      it(`writes a processing placeholder and queues generation when there is no image (${path})`, async () => {
        const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
        const waitUntil = vi.fn((promise: Promise<unknown>) => { void promise.catch(() => undefined); });

        const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: `No image ${path}`, description: "A soup", steps }, ctx({ waitUntil })));

        const cover = await db.recipeCover.findFirstOrThrow({ where: { recipeId: id } });
        expect(cover).toMatchObject({ sourceType: "ai-placeholder", status: "processing", generationStatus: "processing", imageUrl: "", createdById: principal.id });
        expect(waitUntil).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(placeholder).toHaveBeenCalledTimes(1));
        expect(placeholder).toHaveBeenCalledWith(expect.objectContaining({
          userId: principal.id,
          recipeId: id,
          coverId: cover.id,
          title: `No image ${path}`,
          description: "A soup",
          suppressAutoActivation: false,
        }));
        expect(await db.recipeCover.count({ where: { recipeId: id } })).toBe(1);
      });

      it(`runs the scheduling inline when there is no waitUntil (${path})`, async () => {
        const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
        await createdId(await callSpoonjoyApiOperation("create_recipe", { title: `Inline ${path}`, steps }, ctx()));
        expect(placeholder).toHaveBeenCalledTimes(1);
      });

      it(`does not queue a placeholder when an image is given (${path})`, async () => {
        const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
        const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: `With image ${path}`, imageUrl: image, steps }, ctx({ allowLocalImageFallback: true })));
        expect(placeholder).not.toHaveBeenCalled();
        const covers = await db.recipeCover.findMany({ where: { recipeId: id } });
        expect(covers.map((cover) => cover.sourceType)).toEqual(["chef-upload"]);
      });

      it(`still creates the recipe when queuing the placeholder fails (${path})`, async () => {
        const error = new Error("scheduler down");
        vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockRejectedValue(error);
        expectConsoleError("recipe save follow-up failed", { surface: "recipe_create", error });

        const id = await createdId(await callSpoonjoyApiOperation("create_recipe", { title: `Scheduler down ${path}`, steps }, ctx()));

        expect(await db.recipe.findUnique({ where: { id } })).not.toBeNull();
      });
    }
  });

  it("never repeats what runs after the write when it hits a guard failure", async () => {
    vi.resetModules();
    const { D1GuardFailure } = await import("~/lib/d1-write.server");
    const actual = await vi.importActual<typeof import("~/lib/recipe-cover-service.server")>("~/lib/recipe-cover-service.server");
    const activate = vi.fn(async () => {
      throw new D1GuardFailure(new Error("malformed JSON"));
    });
    vi.doMock("~/lib/recipe-cover-service.server", () => ({ ...actual, activateRecipeCoverWithBestAvailableVariant: activate }));
    try {
      const { callSpoonjoyApiOperation: call } = await import("~/lib/spoonjoy-api.server");
      const image = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");
      // Name each round trip by what it writes: the recipe batch, or a stylization status
      // write (the cover's status plus its sync touches, one batch each), which runs
      // before activation on the same binding. Anything else would fail the assertion.
      const roundTrips: string[] = [];
      const binding = {
        prepare: d1.binding.prepare,
        batch: async (statements: Parameters<typeof d1.binding.batch>[0]) => {
          const sql = statements.map((statement) => statement.sql);
          roundTrips.push(
            sql.some((text) => text.startsWith('INSERT INTO "Recipe" ('))
              ? "recipe"
              : sql[0].startsWith('UPDATE "RecipeCover" SET "status" = ?')
                ? "stylization status"
                : `other: ${sql[0].slice(0, 60)}`,
          );
          return d1.binding.batch(statements);
        },
      };
      const before = d1.roundTrips();
      await expect(call("create_recipe", { title: "Written once", imageUrl: image, steps }, { ...context(binding), allowLocalImageFallback: true }))
        .rejects.toBeInstanceOf(D1GuardFailure);
      expect(roundTrips).toEqual(["recipe", "stylization status", "stylization status"]);
      // No single-statement round trips besides the batches above.
      expect(d1.roundTrips() - before).toBe(roundTrips.length);
      expect(activate).toHaveBeenCalledTimes(1);
      await expect(db.recipe.count({ where: { title: "Written once" } })).resolves.toBe(1);
    } finally {
      vi.doUnmock("~/lib/recipe-cover-service.server");
      vi.resetModules();
    }
  });
});
