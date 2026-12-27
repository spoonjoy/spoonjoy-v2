import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { getLocalDb } from "~/lib/db.server";
import {
  resolveImageProviderOrder,
  scheduleSpoonCoverStylization,
} from "~/lib/spoon-cover-stylization.server";
import { activateSpoonCoverForDecision } from "~/lib/spoon-cover-activation.server";
import { captureImageGenerationException } from "~/lib/image-gen-telemetry.server";
import type { ImageGenRunner } from "~/lib/image-gen.server";
import type { SpoonCoverCreationDecision } from "~/lib/spoon-cover-decision.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { expectConsoleError } from "../warning-policy";

type Database = Awaited<ReturnType<typeof getLocalDb>>;

const GENERATED_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function dataUrl(contentType: string, bytes: Uint8Array): string {
  return `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;
}

function makeRunner(): ImageGenRunner & { textToImage: ReturnType<typeof vi.fn>; imageToImage: ReturnType<typeof vi.fn> } {
  return {
    textToImage: vi.fn().mockResolvedValue({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    imageToImage: vi.fn().mockResolvedValue({ bytes: GENERATED_BYTES, contentType: "image/png" }),
  };
}

function mockR2(): R2Bucket {
  return {
    put: vi.fn(async () => ({})),
    delete: vi.fn(async () => undefined),
    get: vi.fn(),
    head: vi.fn(),
    list: vi.fn(),
    createMultipartUpload: vi.fn(),
    resumeMultipartUpload: vi.fn(),
  } as unknown as R2Bucket;
}

function postHogFetchSpy() {
  return vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
}

function postHogBodies(fetchImpl: typeof fetch): Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> {
  return (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([, init]) =>
    JSON.parse(init.body as string),
  );
}

describe("scheduleSpoonCoverStylization", () => {
  let db: Database;
  let userId: string;
  let recipeId: string;
  let coverId: string;
  let errorSpy: { error: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    const user = await db.user.create({
      data: {
        email: `${faker.string.alphanumeric(10).toLowerCase()}@example.com`,
        username: `u_${faker.string.alphanumeric(10).toLowerCase()}`,
      },
    });
    userId = user.id;
    const recipe = await db.recipe.create({
      data: { title: "Stylize Me", chefId: userId },
    });
    recipeId = recipe.id;
    const cover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/raw.png",
        sourceType: "spoon",
      },
    });
    coverId = cover.id;
    errorSpy = { error: vi.fn() };
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("writes stylizedImageUrl on success via the supplied runner", async () => {
    const runner = makeRunner();
    const bucket = mockR2();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      bucket,
      now: () => 1234,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/1234-[a-f0-9-]+\.png$/);
    expect(cover).toMatchObject({
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
      promptVersion: "spoon-photo-editorial-v1",
      styleVersion: "mendelow-phone-to-editorial-v1",
    });
    expect(bucket.put).toHaveBeenCalledWith(
      cover.stylizedImageUrl!.replace("/photos/", ""),
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
    expect(runner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("persists prompt addition and parent cover lineage for editorial regeneration", async () => {
    const parentCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/original-parent.png",
        stylizedImageUrl: "https://stub.test/original-editorial.png",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "succeeded",
      },
    });
    const runner = makeRunner();
    const boundedAddition = `keep same plate ${"x".repeat(224)}`;

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      parentCoverId: parentCover.id,
      promptAddition: `  keep   same\nplate ${"x".repeat(260)}  `,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    expect(runner.imageToImage).toHaveBeenCalledWith(
      expect.any(File),
      expect.stringContaining(`Additional direction: ${boundedAddition}.`),
      { model: "gpt-image-2", signal: expect.any(AbortSignal) },
    );
    await expect(
      db.recipeCover.findUniqueOrThrow({
        where: { id: coverId },
        select: { parentCoverId: true, promptAddition: true },
      }),
    ).resolves.toEqual({
      parentCoverId: parentCover.id,
      promptAddition: boundedAddition,
    });
  });

  it("auto-activates a completed editorial cover only when the recipe has no real active cover", async () => {
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });
    const runner = makeRunner();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("promotes an auto-seeded original spoon cover to editorial when the same cover is still active", async () => {
    const autoSeedDecision = {
      shouldCreateCover: true,
      reason: "auto-seed",
      coverMode: "auto",
      activeCoverVariant: null,
    } satisfies SpoonCoverCreationDecision;
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await expect(activateSpoonCoverForDecision(db, {
      recipeId,
      coverId,
      decision: autoSeedDecision,
      previousActiveCoverId: null,
    })).resolves.toBe(true);
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "image",
      coverMode: "auto",
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("activates an explicitly requested editorial cover when the guarded active state is unchanged", async () => {
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: coverId,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      activateWhenReady: true,
      activationGuard: {
        activeCoverId: coverId,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "manual",
    });
  });

  it("does not activate an explicitly requested editorial cover when the guarded state is stale", async () => {
    const replacement = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/replacement.png",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: replacement.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      activateWhenReady: true,
      activationGuard: {
        activeCoverId: coverId,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: replacement.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("does not auto-activate candidate-only editorial jobs", async () => {
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      suppressAutoActivation: true,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
  });

  it("does not activate explicit editorial jobs without an activation guard", async () => {
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      activateWhenReady: true,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
  });

  it("does not replace a manual raw recipe upload when editorial generation completes", async () => {
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: coverId,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: {
        sourceType: "chef-upload",
        status: "processing",
        generationStatus: "processing",
      },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      sourceType: "chef-upload",
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({
      sourceType: "chef-upload",
      status: "ready",
      generationStatus: "succeeded",
    });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/1234-[a-f0-9-]+\.png$/);
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("does not replace a different manual cover selected while a stale job is running", async () => {
    const replacement = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/manual.png",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: replacement.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: replacement.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      status: "ready",
      generationStatus: "succeeded",
    });
  });

  it("does not replace a different real active cover on auto-mode recipes", async () => {
    const activeCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/active-raw.png",
        stylizedImageUrl: "https://stub.test/active-editorial.png",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: activeCover.id,
        activeCoverVariant: "stylized",
        coverMode: "auto",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: activeCover.id,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("treats image and fallback active variants as real covers", async () => {
    const activeCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/active-raw.png",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    for (const activeCoverVariant of ["image", null] as const) {
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant,
          coverMode: "auto",
        },
      });
      await db.recipeCover.update({
        where: { id: coverId },
        data: {
          status: "processing",
          generationStatus: "processing",
          stylizedImageUrl: null,
        },
      });

      await scheduleSpoonCoverStylization({
        db,
        userId,
        recipeId,
        coverId,
        rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
        recipeTitle: "Stylize Me",
        runner: makeRunner(),
        bucket: mockR2(),
        now: () => 1234,
        logger: errorSpy,
      });

      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: activeCover.id,
        activeCoverVariant,
        coverMode: "auto",
      });
    }
  });

  it("replaces a pure AI placeholder active cover after editorialization succeeds", async () => {
    const aiCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/ai.png",
        sourceType: "ai-placeholder",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: aiCover.id,
        activeCoverVariant: "image",
        coverMode: "auto",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("replaces a different active cover that is not ready yet", async () => {
    const processingActiveCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/processing.png",
        sourceType: "chef-upload",
        status: "processing",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: processingActiveCover.id,
        activeCoverVariant: "image",
        coverMode: "auto",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("does not revive a cover archived while generation is running", async () => {
    const runner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn(async () => {
        await db.recipeCover.update({
          where: { id: coverId },
          data: { status: "archived", archivedAt: new Date() },
        });
        return { bytes: GENERATED_BYTES, contentType: "image/png" };
      }),
    };
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      status: "archived",
      generationStatus: "processing",
      stylizedImageUrl: null,
    });
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true },
      }),
    ).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null });
  });

  // A provider that never answers used to hold the job until waitUntil was cancelled, leaving
  // the cover in "processing" for good. Each attempt now has its own limit, and the job's budget
  // ends it: a slow provider falls back to the next one, and a spent budget marks the cover failed.
  function hangingAttempt(provider: string, model: string, signals: AbortSignal[]) {
    return {
      provider,
      model,
      runner: {
        textToImage: vi.fn(),
        imageToImage: vi.fn((_file: File, _prompt: string, opts: { signal?: AbortSignal }) => {
          if (opts.signal) signals.push(opts.signal);
          return new Promise<never>(() => undefined);
        }),
      } as unknown as ImageGenRunner,
    };
  }

  it("falls back to the next provider when one outlasts its attempt limit", async () => {
    const signals: AbortSignal[] = [];
    const fast = makeRunner();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {},
      createImageEditAttempts: () => [
        hangingAttempt("openai", "gpt-image-2", signals),
        { provider: "gemini", model: "gemini-test", runner: fast },
      ],
      bucket: mockR2(),
      timeLimits: { totalMs: 5_000, attemptTimeoutMs: 50 },
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({ status: "ready", generationStatus: "succeeded" });
    expect(fast.imageToImage).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
  });

  it("marks the cover failed, not processing, when every provider outlasts the job's budget", async () => {
    const signals: AbortSignal[] = [];
    const never = hangingAttempt("gemini", "gemini-never", signals);
    const started = Date.now();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {},
      createImageEditAttempts: () => [
        hangingAttempt("openai", "gpt-image-2", signals),
        hangingAttempt("openai", "gpt-image-1", signals),
        never,
      ],
      bucket: mockR2(),
      timeLimits: { totalMs: 1_000, attemptTimeoutMs: 600 },
      logger: errorSpy,
    });

    expect(Date.now() - started).toBeLessThan(5_000);
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    // The raw photo stays usable, so the cover is ready; its editorial generation failed.
    expect(cover).toMatchObject({ status: "ready", generationStatus: "failed" });
    expect(cover.failureReason).toContain("ran out of its 1000ms budget");
    // The first attempt used its 600ms, the second got the remaining budget, and the third never ran.
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(never.runner.imageToImage).not.toHaveBeenCalled();
    expect(errorSpy.error).toHaveBeenCalledWith("spoon cover stylization failed", expect.anything());
  });

  it("logs non-Error scheduler failures without throwing", async () => {
    const fakeDb = {
      recipeCover: {
        updateMany: vi.fn().mockRejectedValueOnce("db write failed"),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      $transaction: vi.fn(async (callback: (tx: never) => Promise<unknown>) => callback(fakeDb as never)),
    };

    await scheduleSpoonCoverStylization({
      db: fakeDb as never,
      userId: "user_1",
      recipeId: "recipe_1",
      coverId: "cover_1",
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      logger: errorSpy,
    });

    expect(fakeDb.recipeCover.findFirst).toHaveBeenCalled();
    expect(errorSpy.error).toHaveBeenCalledWith(
      "spoon cover stylization failed",
      { value: "db write failed" },
    );
  });

  it("does not let a corrupt cross-recipe active pointer block auto-activation", async () => {
    const foreignRecipe = await db.recipe.create({
      data: { title: "Foreign Active", chefId: userId },
    });
    const foreignCover = await db.recipeCover.create({
      data: {
        recipeId: foreignRecipe.id,
        imageUrl: "https://stub.test/foreign.png",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: foreignCover.id,
        activeCoverVariant: "image",
        coverMode: "auto",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: coverId,
      activeCoverVariant: "stylized",
      coverMode: "auto",
    });
  });

  it("does not overwrite a real active cover that appears during the activation write", async () => {
    const competingCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/competing-real.png",
        sourceType: "chef-upload",
        status: "processing",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: competingCover.id,
        activeCoverVariant: "image",
        coverMode: "auto",
      },
    });
    await db.recipeCover.update({
      where: { id: coverId },
      data: { status: "processing", generationStatus: "processing" },
    });
    let completedCompetingCover = false;
    const raceDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "recipe") return Reflect.get(target, prop, receiver);
        return new Proxy(target.recipe, {
          get(recipeTarget, recipeProp, recipeReceiver) {
            if (recipeProp !== "updateMany") return Reflect.get(recipeTarget, recipeProp, recipeReceiver);
            return async (args: Parameters<typeof target.recipe.updateMany>[0]) => {
              if (!completedCompetingCover && args.where?.id === recipeId) {
                completedCompetingCover = true;
                await target.recipeCover.update({
                  where: { id: competingCover.id },
                  data: {
                    status: "ready",
                    generationStatus: "succeeded",
                  },
                });
              }
              return target.recipe.updateMany(args);
            };
          },
        });
      },
    });

    await scheduleSpoonCoverStylization({
      db: raceDb as never,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner: makeRunner(),
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    const recipe = await db.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    });
    expect(recipe).toMatchObject({
      activeCoverVariant: "image",
      coverMode: "auto",
    });
    expect(recipe.activeCoverId).toBe(competingCover.id);
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      status: "ready",
      generationStatus: "succeeded",
    });
  });

  it("ignores archived stale jobs without consuming quota", async () => {
    const runner = makeRunner();
    await db.recipeCover.update({
      where: { id: coverId },
      data: {
        status: "archived",
        generationStatus: "processing",
        archivedAt: new Date(),
      },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      bucket: mockR2(),
      now: () => 1234,
      logger: errorSpy,
    });

    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      status: "archived",
      generationStatus: "processing",
      stylizedImageUrl: null,
    });
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("pays for no stylized cover for a live test's account, and keeps its photo", async () => {
    await db.user.update({ where: { id: userId }, data: { email: "codex-smoke-1@example.com" } });
    const runner = makeRunner();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      logger: errorSpy,
    });
    expect(runner.imageToImage).not.toHaveBeenCalled();
    expect(await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).toMatchObject({ status: "ready", generationStatus: "failed", failureReason: "test_account", stylizedImageUrl: null });
    expect(await db.imageGenLedger.count({ where: { userId } })).toBe(0);
  });

  it("does nothing when stylization quota is exhausted", async () => {
    // Pin time to a fixed UTC date so the quota bucket is deterministic across CI day boundaries.
    const fixed = new Date("2026-05-11T08:30:00Z");
    const bucketStart = new Date(
      Date.UTC(fixed.getUTCFullYear(), fixed.getUTCMonth(), fixed.getUTCDate()),
    );
    await db.imageGenLedger.create({
      data: { userId, kind: "stylization", bucketStart, count: 50 },
    });
    const runner = makeRunner();
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      now: () => fixed.getTime(),
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    expect(runner.imageToImage).not.toHaveBeenCalled();
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toBeNull();
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          sourceType: "spoon",
          quotaKind: "stylization",
          model: "none",
          reason: "quota_exhausted",
        }),
      }),
    ]);
  });

  it("returns silently before consuming quota when no image provider config is available", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {},
      sourceType: "chef-upload",
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toBeNull();
    expect(cover).toMatchObject({
      status: "ready",
      generationStatus: "failed",
      failureReason: "missing_image_provider_config",
      promptVersion: "spoon-photo-editorial-v1",
      styleVersion: "mendelow-phone-to-editorial-v1",
    });
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          sourceType: "chef-upload",
          quotaKind: "stylization",
          model: "none",
          reason: "missing_image_provider_config",
        }),
      }),
    ]);
  });

  it("does not mark a provider skip failed when another worker has cleared processing", async () => {
    let clearedProcessing = false;
    const raceDb = db.$extends({
      query: {
        recipeCover: {
          async findFirst({ args, query }) {
            if (!clearedProcessing && args.where && "id" in args.where && args.where.id === coverId) {
              clearedProcessing = true;
              await db.recipeCover.update({
                where: { id: coverId },
                data: {
                  status: "ready",
                  generationStatus: "none",
                  failureReason: null,
                },
              });
            }
            return query(args);
          },
        },
      },
    });

    await scheduleSpoonCoverStylization({
      db: raceDb as never,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {},
      logger: errorSpy,
    });

    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      status: "ready",
      generationStatus: "none",
      failureReason: null,
    });
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
  });

  it("returns silently before consuming quota when env is null", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: null,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
    expect(postHogBodies(analyticsFetchImpl)[0].properties).toEqual(
      expect.objectContaining({ reason: "missing_image_provider_config" }),
    );
  });

  it("returns silently when the OpenAI runner factory returns null", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "sk-test" },
      createRunner: () => null,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toBeNull();
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          sourceType: "spoon",
          quotaKind: "stylization",
          model: "none",
          reason: "missing_runner",
        }),
      }),
    ]);
  });

  it("uses a legacy createRunner factory when it returns a runner", async () => {
    const runner = makeRunner();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "sk-test" },
      createRunner: () => runner,
      bucket: mockR2(),
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/[0-9]+-[a-f0-9-]+\.png$/);
    expect(runner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("stores a sample image from the bucket and never calls a paid provider when QA asks for samples", async () => {
    const sampleBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 5, 5]);
    const bucket = {
      ...mockR2(),
      list: vi.fn(async () => ({ objects: [{ key: "samples/covers/crispy-chickpeas.webp" }] })),
      get: vi.fn(async () => ({ arrayBuffer: async () => sampleBytes.slice().buffer })),
    } as unknown as R2Bucket;
    const originalFetch = globalThis.fetch;
    const networkFetch = vi.fn();
    globalThis.fetch = networkFetch as unknown as typeof fetch;
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    try {
      await scheduleSpoonCoverStylization({
        db,
        userId,
        recipeId,
        coverId,
        rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
        recipeTitle: "Stylize Me",
        env: {
          OPENAI_API_KEY: "sk-test",
          GOOGLE_API_KEY: "google-test",
          IMAGE_PROVIDER_PRIMARY: "sample",
          IMAGE_PROVIDER_FALLBACKS: "openai,gemini",
          // A spent global budget stops paid covers, not free sample ones.
          SPOONJOY_AI_DAILY_GENERATION_BUDGET: "0",
        },
        fetchImpl,
        bucket,
        now: () => 5678,
        logger: errorSpy,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(networkFetch).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/5678-[a-f0-9-]+\.webp$/);
    expect(cover).toMatchObject({ status: "ready", generationStatus: "succeeded", failureReason: null });
    expect(bucket.put).toHaveBeenCalledWith(
      cover.stylizedImageUrl!.replace("/photos/", ""),
      sampleBytes,
      expect.objectContaining({ httpMetadata: { contentType: "image/webp" } }),
    );
    await expect(db.imageGenLedger.count({ where: { userId, kind: "stylization" } })).resolves.toBe(1);
    await expect(db.imageGenDailyBudget.count()).resolves.toBe(0);
    expect(errorSpy.error).not.toHaveBeenCalled();
  });

  it("skips without paying when QA asks for samples but there is no bucket", async () => {
    const originalFetch = globalThis.fetch;
    const networkFetch = vi.fn();
    globalThis.fetch = networkFetch as unknown as typeof fetch;
    try {
      await scheduleSpoonCoverStylization({
        db,
        userId,
        recipeId,
        coverId,
        rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
        recipeTitle: "Stylize Me",
        env: { OPENAI_API_KEY: "sk-test", IMAGE_PROVIDER_PRIMARY: "sample" },
        logger: errorSpy,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(networkFetch).not.toHaveBeenCalled();
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.failureReason).toContain("missing_image_provider_config");
    await expect(db.imageGenLedger.count({ where: { userId, kind: "stylization" } })).resolves.toBe(0);
  });

  it("logs errors and leaves stylizedImageUrl null when the runner throws", async () => {
    const parentCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "https://stub.test/failed-parent.png",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "succeeded",
      },
    });
    const analyticsFetchImpl = postHogFetchSpy();
    const runner: ImageGenRunner = {
      textToImage: vi.fn().mockRejectedValue(new Error("text failed")),
      imageToImage: vi.fn().mockRejectedValue(new Error("img failed")),
    };
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      parentCoverId: parentCover.id,
      promptAddition: "  try   a brighter table  ",
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    expect(errorSpy.error).toHaveBeenCalled();
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toBeNull();
    expect(cover).toMatchObject({
      // A regeneration's cover (it has a parent) only copied its parent's photo, so a failed
      // regeneration is marked failed rather than left as a usable duplicate of the parent.
      status: "failed",
      generationStatus: "failed",
      promptVersion: "spoon-photo-editorial-v1",
      styleVersion: "mendelow-phone-to-editorial-v1",
      parentCoverId: parentCover.id,
      promptAddition: "try a brighter table",
    });
    expect(cover.failureReason).toContain("Stylization stopped: no image provider returned an image");
    expect(cover.failureReason).toContain("img failed");
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "$exception",
        distinct_id: userId,
        properties: expect.objectContaining({
          $exception_message: "Stylization stopped: no image provider returned an image",
          errorDetails: expect.stringContaining("img failed"),
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          sourceType: "spoon",
          quotaKind: "stylization",
          model: "gpt-image-2",
          provider: "openai",
          retryable: false,
          fallbackAttempted: false,
        }),
      }),
    ]);
  });

  it("does not duplicate matching provider failure messages", async () => {
    const duplicateMessage = "openai:gpt-image-2 image edit failed";
    const runner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(new Error(duplicateMessage)),
    };

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.failureReason).toBe(`Stylization stopped: no image provider returned an image: ${duplicateMessage}`);
  });

  it("records each model's HTTP status and message when every provider fails", async () => {
    const invalidKey = Object.assign(new Error("401 Incorrect API key provided"), {
      status: 401,
      code: "invalid_api_key",
    });
    const outage = Object.assign(new Error("502 Bad gateway"), { status: 502 });
    const failingRunner = (error: Error): ImageGenRunner => ({
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(error),
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "sk-test" },
      createImageEditAttempts: () => [
        { provider: "openai", model: "gpt-image-2", runner: failingRunner(invalidKey) },
        { provider: "openai", model: "gpt-image-1-mini", runner: failingRunner(outage) },
      ],
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.failureReason).toBe(
      "Stylization stopped: no image provider returned an image: All image edit providers failed: "
        + "openai:gpt-image-2 image edit failed (HTTP 401 invalid_api_key): 401 Incorrect API key provided; "
        + "openai:gpt-image-1-mini image edit failed (HTTP 502): 502 Bad gateway",
    );
  });

  it("marks a processing cover failed without consuming quota when the source image is missing", async () => {
    await db.recipeCover.update({
      where: { id: coverId },
      data: { imageUrl: "", status: "processing", generationStatus: "processing" },
    });
    const runner = makeRunner();
    const analyticsFetchImpl = postHogFetchSpy();

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: "",
      recipeTitle: "Stylize Me",
      runner,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });

    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({
      imageUrl: "",
      stylizedImageUrl: null,
      status: "failed",
      generationStatus: "failed",
      failureReason: "missing_source_image",
    });
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "stylization" } }),
    ).resolves.toBe(0);
    expect(runner.imageToImage).not.toHaveBeenCalled();
    expect(postHogBodies(analyticsFetchImpl)[0]).toEqual(
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          reason: "missing_source_image",
          operation: "cover_stylize",
          coverId,
        }),
      }),
    );
  });

  it("logs nested aggregate errors in serializable form", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    function nestedCause(depth: number): Error {
      const error = new Error(`level-${depth}`);
      if (depth > 0) {
        (error as Error & { cause?: unknown }).cause = nestedCause(depth - 1);
      }
      return error;
    }
    const aggregate = new AggregateError([
      Object.assign(new Error("inner"), {
        code: "model_not_found",
        status: 404,
        requestID: "req_inner",
        request_id: "req_legacy",
        error: {
          message: "bad model",
          code: "model_not_found",
          type: "invalid_request_error",
        },
        body: { error: { message: "bad model" } },
      }),
      "plain child",
      nestedCause(5),
    ], "aggregate failure");
    const runner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(aggregate),
    };

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });

    const [, payload] = errorSpy.error.mock.calls[0];
    expect(payload).toMatchObject({
      name: "ImageGenError",
      message: "Stylization stopped: no image provider returned an image",
      cause: expect.objectContaining({
        name: "ImageProviderAttemptError",
        provider: "openai",
        model: "gpt-image-2",
        retryable: false,
        cause: {
          name: "AggregateError",
          message: "aggregate failure",
          errors: [
            expect.objectContaining({
              name: "Error",
              message: "inner",
              code: "model_not_found",
              status: 404,
              requestID: "req_inner",
              request_id: "req_legacy",
              error: {
                message: "bad model",
                code: "model_not_found",
                type: "invalid_request_error",
              },
              body: { error: { message: "bad model" } },
            }),
            { value: "plain child" },
            expect.objectContaining({ name: "Error", message: "level-5" }),
          ],
        },
      }),
    });
    expect(JSON.stringify(payload)).toContain('"truncated":true');
    const [{ properties }] = postHogBodies(analyticsFetchImpl);
    const errorDetails = JSON.parse(properties.errorDetails as string);
    expect(errorDetails).toMatchObject(payload);
  });

  it("falls back to a configured secondary provider within one consumed quota unit", async () => {
    const fixed = new Date("2026-06-08T12:00:00Z");
    const bucketStart = new Date(
      Date.UTC(fixed.getUTCFullYear(), fixed.getUTCMonth(), fixed.getUTCDate()),
    );
    const analyticsFetchImpl = postHogFetchSpy();
    const openaiRunner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(Object.assign(new Error("billing"), {
        code: "billing_hard_limit_reached",
        status: 400,
        type: "billing_limit_user_error",
        requestID: "req_openai",
      })),
    };
    const geminiRunner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockResolvedValue({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    };
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "sk-test", GOOGLE_API_KEY: "gemini-test" },
      createImageEditAttempts: () => [
        { provider: "openai", model: "gpt-image-2", runner: openaiRunner },
        { provider: "gemini", model: "gemini-3.1-flash-image", runner: geminiRunner },
      ],
      bucket: mockR2(),
      now: () => fixed.getTime(),
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/1780920000000-[a-f0-9-]+\.png$/);
    await expect(
      db.imageGenLedger.findUniqueOrThrow({
        where: {
          userId_kind_bucketStart: {
            userId,
            kind: "stylization",
            bucketStart,
          },
        },
      }),
    ).resolves.toMatchObject({ count: 1 });
    expect(openaiRunner.imageToImage).toHaveBeenCalledTimes(1);
    expect(geminiRunner.imageToImage).toHaveBeenCalledTimes(1);
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.provider_fallback",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          model: "gpt-image-2",
          provider: "openai",
          errorStatus: 400,
          errorCode: "billing_hard_limit_reached",
          errorType: "billing_limit_user_error",
          requestId: "req_openai",
          retryable: true,
          fallbackAttempted: true,
          fallbackProvider: "gemini",
          fallbackModel: "gemini-3.1-flash-image",
          primaryProvider: "openai",
          primaryModel: "gpt-image-2",
          primaryErrorStatus: 400,
          primaryErrorCode: "billing_hard_limit_reached",
          primaryErrorType: "billing_limit_user_error",
          primaryRequestId: "req_openai",
        }),
      }),
    ]);
  });

  it("constructs the default Gemini runner from image provider env", async () => {
    const bucket = mockR2();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "image/png",
              data: Buffer.from(GENERATED_BYTES).toString("base64"),
            },
          }],
        },
      }],
    }))) as unknown as typeof fetch;
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {
        IMAGE_PROVIDER_PRIMARY: "gemini",
        GOOGLE_API_KEY: "google-test",
        GEMINI_IMAGE_MODEL: "gemini-custom-image",
        GEMINI_IMAGE_TIMEOUT_MS: "45000",
      },
      fetchImpl,
      bucket,
      now: () => 1780920000000,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toMatch(/^\/photos\/covers\/1780920000000-[a-f0-9-]+\.png$/);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-custom-image:generateContent",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-goog-api-key": "google-test" }),
      }),
    );
    expect(bucket.put).toHaveBeenCalled();
  });

  it("uses the default Gemini image model when none is configured", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "image/png",
              data: Buffer.from(GENERATED_BYTES).toString("base64"),
            },
          }],
        },
      }],
    }))) as unknown as typeof fetch;
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: {
        IMAGE_PROVIDER_PRIMARY: "gemini",
        GOOGLE_API_KEY: "google-test",
      },
      fetchImpl,
      bucket: mockR2(),
      logger: errorSpy,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent",
      expect.any(Object),
    );
  });

  it("skips when a custom image edit attempt factory returns null", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { IMAGE_PROVIDER_PRIMARY: "gemini", GOOGLE_API_KEY: "google-test" },
      createImageEditAttempts: () => null,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    expect(postHogBodies(analyticsFetchImpl)[0].properties).toEqual(
      expect.objectContaining({ reason: "missing_image_provider_config" }),
    );
  });

  it("captures normalized provider metadata when all configured providers fail", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    const openaiRunner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(Object.assign(new Error("billing"), {
        code: "billing_hard_limit_reached",
        status: 400,
        type: "billing_limit_user_error",
        requestID: "req_openai",
      })),
    };
    const geminiRunner: ImageGenRunner = {
      textToImage: vi.fn(),
      imageToImage: vi.fn().mockRejectedValue(Object.assign(new Error("quota"), {
        code: "RESOURCE_EXHAUSTED",
        status: 429,
        type: "RESOURCE_EXHAUSTED",
        error: { status: "RESOURCE_EXHAUSTED", type: "quota_error", code: 429 },
      })),
    };
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "sk-test", GOOGLE_API_KEY: "gemini-test" },
      createImageEditAttempts: () => [
        { provider: "openai", model: "gpt-image-2", runner: openaiRunner },
        { provider: "gemini", model: "gemini-3.1-flash-image", runner: geminiRunner },
      ],
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.stylizedImageUrl).toBeNull();
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "$exception",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "cover_stylize",
          recipeId,
          coverId,
          model: "gemini-3.1-flash-image",
          provider: "gemini",
          errorStatus: 429,
          errorCode: "RESOURCE_EXHAUSTED",
          errorType: "RESOURCE_EXHAUSTED",
          retryable: true,
          fallbackAttempted: true,
          fallbackProvider: "gemini",
          fallbackModel: "gemini-3.1-flash-image",
          primaryProvider: "openai",
          primaryModel: "gpt-image-2",
          primaryErrorStatus: 400,
          primaryErrorCode: "billing_hard_limit_reached",
          primaryErrorType: "billing_limit_user_error",
          primaryRequestId: "req_openai",
        }),
      }),
    ]);
  });

  it("falls back to the default console logger when none is supplied", async () => {
    const imageError = new Error("img fail");
    const runner: ImageGenRunner = {
      textToImage: vi.fn().mockRejectedValue(new Error("text fail")),
      imageToImage: vi.fn().mockRejectedValue(imageError),
    };
    expectConsoleError("spoon cover stylization failed", {
      name: "ImageGenError",
      message: "Stylization stopped: no image provider returned an image",
      code: null,
      status: null,
      type: null,
      requestID: null,
      cause: {
        name: "ImageProviderAttemptError",
        message: "openai:gpt-image-2 image edit failed",
        code: null,
        status: null,
        type: null,
        requestID: null,
        provider: "openai",
        model: "gpt-image-2",
        retryable: false,
        cause: {
          name: imageError.name,
          message: imageError.message,
        },
      },
    });

    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      runner,
    });
  });

  it("uses the OpenAI runner factory when OPENAI_API_KEY is provided", async () => {
    const runner = makeRunner();
    await scheduleSpoonCoverStylization({
      db,
      userId,
      recipeId,
      coverId,
      rawPhotoUrl: dataUrl("image/png", VALID_PNG_BYTES),
      recipeTitle: "Stylize Me",
      env: { OPENAI_API_KEY: "test" },
      runner,
      logger: errorSpy,
    });
    expect(runner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("constructs a real OpenAI runner when no explicit runner is passed and the API key is set", async () => {
    const originalFetch = globalThis.fetch;
    const stubFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "stubbed" } }), { status: 500 }),
    );
    globalThis.fetch = stubFetch as unknown as typeof fetch;
    try {
      await scheduleSpoonCoverStylization({
        db,
        userId,
        recipeId,
        coverId,
        rawPhotoUrl: "https://stub.test/raw.png",
        recipeTitle: "Stylize Me",
        env: { OPENAI_API_KEY: "sk-test-invalid" },
        logger: errorSpy,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(errorSpy.error).toHaveBeenCalled();
    expect(stubFetch).toHaveBeenCalled();
  });
});

describe("captureImageGenerationException", () => {
  it("captures exception telemetry without optional error details", async () => {
    const fetchImpl = postHogFetchSpy();
    await captureImageGenerationException({
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      fetchImpl,
      userId: "user_1",
      recipeId: "recipe_1",
      coverId: "cover_1",
      operation: "cover_stylize",
      sourceType: "spoon",
      quotaKind: "stylization",
      model: "model_1",
      error: new Error("without details"),
    });

    expect(postHogBodies(fetchImpl)[0]).toEqual(
      expect.objectContaining({
        event: "$exception",
        distinct_id: "user_1",
        properties: expect.not.objectContaining({ errorDetails: expect.anything() }),
      }),
    );
  });
});

describe("resolveImageProviderOrder", () => {
  it("defaults to openai then gemini", () => {
    expect(resolveImageProviderOrder({})).toEqual(["openai", "gemini"]);
  });

  it("uses configured primary and fallbacks while ignoring duplicates and unsupported providers", () => {
    expect(resolveImageProviderOrder({
      IMAGE_PROVIDER_PRIMARY: "gemini",
      IMAGE_PROVIDER_FALLBACKS: "bfl, openai, gemini, stability",
    })).toEqual(["gemini", "openai"]);
  });
});
