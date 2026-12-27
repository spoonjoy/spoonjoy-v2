import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { db } from "~/lib/db.server";
import { scheduleAiPlaceholderCover } from "~/lib/ai-placeholder-cover.server";
import type { ImageGenRunner } from "~/lib/image-gen.server";
import {
  PLACEHOLDER_DAILY_CAP,
  tryConsumeImageGenQuota,
} from "~/lib/image-gen-ledger.server";
import { createTestUser, createTestRecipe } from "../utils";
import { cleanupDatabase } from "../helpers/cleanup";
import { expectConsoleError } from "../warning-policy";

const GENERATED_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function makeRunner(): ImageGenRunner {
  return {
    textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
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

const SAMPLE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7]);

// A photo bucket holding one QA sample image under samples/covers/.
function sampleR2(): R2Bucket {
  return {
    ...mockR2(),
    list: vi.fn(async () => ({ objects: [{ key: "samples/covers/roast-chicken.jpg" }] })),
    get: vi.fn(async () => ({ arrayBuffer: async () => SAMPLE_BYTES.slice().buffer })),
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

describe("ai-placeholder-cover.server scheduleAiPlaceholderCover", () => {
  let userId: string;
  let recipeId: string;
  let coverId: string;
  let errorSpy: { error: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    const user = await db.user.create({ data: createTestUser() });
    userId = user.id;
    const recipe = await db.recipe.create({
      data: { ...createTestRecipe(userId), chefId: userId },
    });
    recipeId = recipe.id;
    const cover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "",
        sourceType: "ai-placeholder",
        status: "processing",
        generationStatus: "processing",
        createdById: userId,
      },
    });
    coverId = cover.id;
    errorSpy = { error: vi.fn() };
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function expectPlaceholderFailed(reason: string) {
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({
      imageUrl: "",
      status: "failed",
      generationStatus: "failed",
    });
    expect(cover.failureReason).toContain(reason);
  }

  it("marks the generated placeholder ready and activates it only after success", async () => {
    const runner = makeRunner();
    const bucket = mockR2();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      bucket,
      now: () => 1234,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
    });
    expect(cover.imageUrl).toMatch(/^\/photos\/covers\/1234-[a-f0-9-]+\.png$/);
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
    expect(bucket.put).toHaveBeenCalledWith(
      cover.imageUrl.replace("/photos/", ""),
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
    expect(runner.textToImage).toHaveBeenCalledTimes(1);
    expect(errorSpy.error).not.toHaveBeenCalled();
  });

  it("persists the sanitized prompt addition and forwards it to the provider", async () => {
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      promptAddition: "  brighter   herbs\nand tighter crop  ",
      runner,
      bucket: mockR2(),
      logger: errorSpy,
    });

    expect(runner.textToImage).toHaveBeenCalledWith(
      expect.stringContaining("Additional direction: brighter herbs and tighter crop."),
      { model: "gpt-image-2", signal: expect.any(AbortSignal) },
    );
    await expect(
      db.recipeCover.findUniqueOrThrow({
        where: { id: coverId },
        select: { promptAddition: true },
      }),
    ).resolves.toEqual({
      promptAddition: "brighter herbs and tighter crop",
    });
  });

  it("returns silently when the quota is exhausted", async () => {
    const now = () => new Date("2026-05-11T08:30:00Z");
    for (let i = 0; i < PLACEHOLDER_DAILY_CAP; i++) {
      await tryConsumeImageGenQuota(db, userId, "placeholder", { now });
    }
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      now: () => now().getTime(),
      logger: errorSpy,
    });
    expect(runner.textToImage).not.toHaveBeenCalled();
    await expectPlaceholderFailed("quota_exhausted");
  });

  describe("for a live test's account", () => {
    const makeCover = (email: string, extra: Partial<Parameters<typeof scheduleAiPlaceholderCover>[0]>) =>
      db.user.update({ where: { id: userId }, data: { email } })
        .then(() => scheduleAiPlaceholderCover({ db, userId, recipeId, coverId, title: "Pasta", description: null, logger: errorSpy, ...extra }));

    it("pays for no cover and spends no quota", async () => {
      const runner = makeRunner();
      const analyticsFetchImpl = postHogFetchSpy();
      await makeCover("codex-smoke-1@example.com", { runner, bucket: mockR2(), postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" }, analyticsFetchImpl });
      expect(runner.textToImage).not.toHaveBeenCalled();
      await expectPlaceholderFailed("test_account");
      expect(await db.imageGenLedger.count({ where: { userId } })).toBe(0);
      expect(postHogBodies(analyticsFetchImpl)).toEqual([
        expect.objectContaining({ event: "spoonjoy.image_generation.skipped", properties: expect.objectContaining({ reason: "test_account" }) }),
      ]);
    });

    it("still makes a real cover when the account is there to test covers", async () => {
      const runner = makeRunner();
      await makeCover("codex-cover-1@example.com", { runner, bucket: mockR2() });
      expect(runner.textToImage).toHaveBeenCalledOnce();
    });

    it("still uses QA's sample pictures, which cost nothing", async () => {
      await makeCover("codex-smoke-1@example.com", { env: { IMAGE_PROVIDER_PRIMARY: "sample" }, bucket: sampleR2() });
      expect(await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).toMatchObject({ status: "ready", generationStatus: "succeeded" });
    });
  });

  it("returns silently when no placeholder image provider is configured", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: {},
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.imageUrl).toBe("");
    expect(cover.status).toBe("failed");
    expect(cover.generationStatus).toBe("failed");
    expect(cover.failureReason).toContain("missing_image_provider_config");
    expect(errorSpy.error).not.toHaveBeenCalled();
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "placeholder" } }),
    ).resolves.toBe(0);
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "placeholder_generate",
          recipeId,
          coverId,
          sourceType: "ai-placeholder",
          quotaKind: "placeholder",
          model: "none",
          reason: "missing_image_provider_config",
        }),
      }),
    ]);
  });

  it("returns silently when the OpenAI runner factory returns null", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: { OPENAI_API_KEY: "sk-test" },
      createRunner: () => null,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.imageUrl).toBe("");
    expect(cover.status).toBe("failed");
    expect(cover.generationStatus).toBe("failed");
    expect(cover.failureReason).toContain("missing_runner");
    await expect(
      db.imageGenLedger.count({ where: { userId, kind: "placeholder" } }),
    ).resolves.toBe(0);
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "spoonjoy.image_generation.skipped",
        distinct_id: userId,
        properties: expect.objectContaining({
          feature: "recipe_image_generation",
          operation: "placeholder_generate",
          recipeId,
          coverId,
          sourceType: "ai-placeholder",
          quotaKind: "placeholder",
          model: "none",
          reason: "missing_runner",
        }),
      }),
    ]);
  });

  it("uses a custom runner factory when it returns a runner", async () => {
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: { OPENAI_API_KEY: "sk-test" },
      createRunner: () => runner,
      bucket: mockR2(),
      logger: errorSpy,
    });

    await expect(
      db.recipeCover.findUniqueOrThrow({
        where: { id: coverId },
        select: { status: true, generationStatus: true, failureReason: true },
      }),
    ).resolves.toEqual({
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
    });
    expect(runner.textToImage).toHaveBeenCalledTimes(1);
  });

  it("returns silently when env is null", async () => {
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: null,
      logger: errorSpy,
    });
    expect(errorSpy.error).not.toHaveBeenCalled();
    await expectPlaceholderFailed("missing_image_provider_config");
  });

  describe("where no person sees the cover (IMAGE_PROVIDER_PRIMARY=sample, as on QA)", () => {
    const paidKeys = { OPENAI_API_KEY: "sk-test", GOOGLE_API_KEY: "google-test", GEMINI_API_KEY: "gemini-test" };

    it("stores a sample image from the bucket and never calls a paid provider", async () => {
      const originalFetch = globalThis.fetch;
      const networkFetch = vi.fn();
      globalThis.fetch = networkFetch as unknown as typeof fetch;
      const fetchImpl = vi.fn() as unknown as typeof fetch;
      const bucket = sampleR2();
      try {
        await scheduleAiPlaceholderCover({
          db,
          userId,
          recipeId,
          coverId,
          title: "Pasta",
          description: null,
          // A spent global budget stops paid covers, not free sample ones.
          env: {
            ...paidKeys,
            IMAGE_PROVIDER_PRIMARY: "sample",
            IMAGE_PROVIDER_FALLBACKS: "openai,gemini",
            SPOONJOY_AI_DAILY_GENERATION_BUDGET: "0",
          },
          fetchImpl,
          bucket,
          now: () => 4321,
          logger: errorSpy,
        });
      } finally {
        globalThis.fetch = originalFetch;
      }

      expect(networkFetch).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
      const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
      expect(cover).toMatchObject({ status: "ready", generationStatus: "succeeded", failureReason: null });
      expect(cover.imageUrl).toMatch(/^\/photos\/covers\/4321-[a-f0-9-]+\.jpg$/);
      expect(bucket.get).toHaveBeenCalledWith("samples/covers/roast-chicken.jpg");
      expect(bucket.put).toHaveBeenCalledWith(
        cover.imageUrl.replace("/photos/", ""),
        SAMPLE_BYTES,
        expect.objectContaining({ httpMetadata: { contentType: "image/jpeg" } }),
      );
      // The rest of the pipeline runs as for a generated cover: the chef's quota spent, cover made
      // active. The global budget, which bounds the provider bill, is untouched.
      await expect(db.imageGenLedger.count({ where: { userId, kind: "placeholder" } })).resolves.toBe(1);
      await expect(db.imageGenDailyBudget.count()).resolves.toBe(0);
      await expect(
        db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { activeCoverId: true } }),
      ).resolves.toEqual({ activeCoverId: coverId });
      expect(errorSpy.error).not.toHaveBeenCalled();
    });

    it("fails the cover rather than pay for one when there is no bucket to sample", async () => {
      const originalFetch = globalThis.fetch;
      const networkFetch = vi.fn();
      globalThis.fetch = networkFetch as unknown as typeof fetch;
      try {
        await scheduleAiPlaceholderCover({
          db,
          userId,
          recipeId,
          coverId,
          title: "Pasta",
          description: null,
          env: { ...paidKeys, IMAGE_PROVIDER_PRIMARY: "sample" },
          logger: errorSpy,
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
      expect(networkFetch).not.toHaveBeenCalled();
      await expectPlaceholderFailed("missing_image_provider_config");
    });
  });

  it("generates with OpenAI when OPENAI_API_KEY is set and no provider is named, as in production", async () => {
    const originalFetch = globalThis.fetch;
    const openAiFetch = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ b64_json: Buffer.from(GENERATED_BYTES).toString("base64") }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = openAiFetch as unknown as typeof fetch;
    const geminiFetch = vi.fn() as unknown as typeof fetch;
    const bucket = mockR2();
    try {
      await scheduleAiPlaceholderCover({
        db,
        userId,
        recipeId,
        coverId,
        title: "Pasta",
        description: null,
        env: { OPENAI_API_KEY: "sk-test", GOOGLE_API_KEY: "google-test" },
        fetchImpl: geminiFetch,
        bucket,
        logger: errorSpy,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(geminiFetch).not.toHaveBeenCalled();
    expect(openAiFetch).toHaveBeenCalledTimes(1);
    const [request, init] = openAiFetch.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit | undefined];
    expect(String(request instanceof Request ? request.url : request)).toBe("https://api.openai.com/v1/images/generations");
    // OpenAI no longer serves dall-e-3 to our key; gpt-image models return base64 without response_format.
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: "gpt-image-2", size: "1024x1024" });
    expect(body).not.toHaveProperty("response_format");
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({ status: "ready", generationStatus: "succeeded" });
    expect(bucket.put).toHaveBeenCalledWith(
      cover.imageUrl.replace("/photos/", ""),
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
  });

  it("logs and swallows runner errors without throwing", async () => {
    const runner: ImageGenRunner = {
      textToImage: vi.fn(async () => {
        throw new Error("boom");
      }),
      imageToImage: vi.fn(),
    };
    await expect(
      scheduleAiPlaceholderCover({
        db,
        userId,
        recipeId,
        coverId,
        title: "Pasta",
        description: null,
        runner,
        logger: errorSpy,
      }),
    ).resolves.toBeUndefined();
    expect(errorSpy.error).toHaveBeenCalledTimes(1);
    await expectPlaceholderFailed("boom");
  });

  // A provider that never answers used to hold the job until waitUntil was cancelled, leaving
  // the cover in "processing" for good. The job's budget now cuts the call off and marks it failed.
  it("marks the placeholder failed, not processing, when the provider outlasts the job's budget", async () => {
    let providerSignal: AbortSignal | undefined;
    const runner: ImageGenRunner = {
      textToImage: vi.fn((_prompt: string, opts: { signal?: AbortSignal }) => {
        providerSignal = opts.signal;
        return new Promise<never>(() => undefined);
      }),
      imageToImage: vi.fn(),
    };
    const started = Date.now();

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      bucket: mockR2(),
      timeLimits: { totalMs: 500, attemptTimeoutMs: 500 },
      logger: errorSpy,
    });

    expect(Date.now() - started).toBeLessThan(5_000);
    await expectPlaceholderFailed("ran out of its 500ms budget");
    // The provider request itself is aborted, not just abandoned.
    expect(providerSignal?.aborted).toBe(true);
    expect(errorSpy.error).toHaveBeenCalledWith("ai-placeholder cover generation failed", expect.anything());
  });

  it("includes non-Error provider failures in the visible failure reason", async () => {
    const runner: ImageGenRunner = {
      textToImage: vi.fn(async () => {
        throw "plain provider failure";
      }),
      imageToImage: vi.fn(),
    };

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      logger: errorSpy,
    });

    await expectPlaceholderFailed("plain provider failure");
  });

  it("does not duplicate wrapper and cause messages when they match", async () => {
    const runner: ImageGenRunner = {
      textToImage: vi.fn(async () => {
        throw new Error("Placeholder image generation failed");
      }),
      imageToImage: vi.fn(),
    };

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover.failureReason).toBe("Placeholder image generation failed");
  });

  it("defaults logger to console when none provided and generation fails", async () => {
    const bucketError = new Error("boom");
    const bucket = mockR2();
    vi.mocked(bucket.put).mockRejectedValueOnce(bucketError);
    expectConsoleError("ai-placeholder cover generation failed", bucketError);

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner: makeRunner(),
      bucket,
    });
  });

  it("logs when a failed placeholder row can no longer be updated", async () => {
    const runner: ImageGenRunner = {
      textToImage: vi.fn(async () => {
        throw new Error("boom");
      }),
      imageToImage: vi.fn(),
    };

    // The failure write itself fails. (A missing or archived cover is no longer an error: the
    // write is guarded and simply matches nothing.)
    const updateMany = vi.spyOn(db.recipeCover, "updateMany").mockRejectedValueOnce(new Error("D1 unavailable"));

    await expect(
      scheduleAiPlaceholderCover({
        db,
        userId,
        recipeId,
        coverId,
        title: "Pasta",
        description: null,
        runner,
        logger: errorSpy,
      }),
    ).resolves.toBeUndefined();
    updateMany.mockRestore();

    expect(errorSpy.error).toHaveBeenCalledWith(
      "ai-placeholder cover failure state update failed",
      expect.anything(),
    );
    expect(errorSpy.error).toHaveBeenCalledWith(
      "ai-placeholder cover generation failed",
      expect.any(Error),
    );
  });

  it("uses the OpenAI runner factory when OPENAI_API_KEY is provided", async () => {
    // The default runner makes a real OpenAI call; supply a stub runner so this
    // unit test never reaches the network while still exercising the env-present
    // branch (the explicit runner takes precedence over the factory).
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: "warm",
      env: { OPENAI_API_KEY: "test" },
      runner,
      logger: errorSpy,
    });
    expect(runner.textToImage).toHaveBeenCalledTimes(1);
  });

  it("constructs a real OpenAI runner when no explicit runner is passed and the API key is set", async () => {
    // Stub global fetch so the OpenAI client never reaches the real network.
    const originalFetch = globalThis.fetch;
    const stubFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "stubbed" } }), { status: 500 }),
    );
    globalThis.fetch = stubFetch as unknown as typeof fetch;
    try {
      await scheduleAiPlaceholderCover({
        db,
        userId,
        recipeId,
        coverId,
        title: "Pasta",
        description: null,
        env: { OPENAI_API_KEY: "sk-test-invalid" },
        logger: errorSpy,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    // The factory ran and built a runner; the runner's textToImage call hit the stub
    // (500), so generatePlaceholderImage threw and we landed in the catch block.
    expect(errorSpy.error).toHaveBeenCalled();
    expect(stubFetch).toHaveBeenCalled();
    await expectPlaceholderFailed("stubbed");
  });

  it("constructs a real Gemini placeholder runner when only GOOGLE_API_KEY is set", async () => {
    const bucket = mockR2();
    const responseBody = {
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  data: Buffer.from(GENERATED_BYTES).toString("base64"),
                  mimeType: "image/png",
                },
              },
            ],
          },
        },
      ],
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: "warm",
      env: { GOOGLE_API_KEY: "google-test", IMAGE_PROVIDER_PRIMARY: "gemini", GEMINI_IMAGE_TIMEOUT_MS: "12000" },
      fetchImpl,
      bucket,
      now: () => 9876,
      logger: errorSpy,
    });

    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } });
    expect(cover).toMatchObject({
      imageUrl: expect.stringMatching(/^\/photos\/covers\/9876-[a-f0-9-]+\.png$/),
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toContain("/models/gemini-3.1-flash-image:generateContent");
    expect(init).toEqual(
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-goog-api-key": "google-test" }),
      }),
    );
    expect(JSON.parse(init.body as string)).toEqual(
      expect.objectContaining({
        contents: [
          {
            parts: [
              {
                text: expect.stringContaining("Warm editorial food photograph of Pasta"),
              },
            ],
          },
        ],
        generationConfig: { responseModalities: ["Image"] },
      }),
    );
    expect(bucket.put).toHaveBeenCalledWith(
      cover.imageUrl.replace("/photos/", ""),
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
    expect(errorSpy.error).not.toHaveBeenCalled();
  });

  it("falls back to Gemini defaults when provider order and timeout config are noisy", async () => {
    const responseBody = {
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  data: Buffer.from(GENERATED_BYTES).toString("base64"),
                  mimeType: "image/png",
                },
              },
            ],
          },
        },
      ],
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: {
        GOOGLE_API_KEY: "google-test",
        IMAGE_PROVIDER_PRIMARY: "unknown",
        IMAGE_PROVIDER_FALLBACKS: "gemini",
        GEMINI_IMAGE_TIMEOUT_MS: "not-a-number",
      },
      fetchImpl,
      bucket: mockR2(),
      logger: errorSpy,
    });

    await expect(
      db.recipeCover.findUniqueOrThrow({
        where: { id: coverId },
        select: { status: true, generationStatus: true, failureReason: true },
      }),
    ).resolves.toEqual({
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("uses the default Gemini timeout when timeout config is omitted", async () => {
    const responseBody = {
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  data: Buffer.from(GENERATED_BYTES).toString("base64"),
                  mimeType: "image/png",
                },
              },
            ],
          },
        },
      ],
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      env: { GEMINI_API_KEY: "gemini-test", IMAGE_PROVIDER_PRIMARY: "gemini" },
      fetchImpl,
      bucket: mockR2(),
      logger: errorSpy,
    });

    await expect(
      db.recipeCover.findUniqueOrThrow({
        where: { id: coverId },
        select: { status: true, generationStatus: true, failureReason: true },
      }),
    ).resolves.toEqual({
      status: "ready",
      generationStatus: "succeeded",
      failureReason: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("captures generation exceptions with image-generation metadata", async () => {
    const analyticsFetchImpl = postHogFetchSpy();
    const error = new Error("openai down");
    const runner: ImageGenRunner = {
      textToImage: vi.fn(async () => {
        throw error;
      }),
      imageToImage: vi.fn(),
    };
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
      analyticsFetchImpl,
      logger: errorSpy,
    });
    await expectPlaceholderFailed("openai down");
    expect(postHogBodies(analyticsFetchImpl)).toEqual([
      expect.objectContaining({
        event: "$exception",
        distinct_id: userId,
        properties: expect.objectContaining({
          $exception_message: "Placeholder image generation failed",
          feature: "recipe_image_generation",
          operation: "placeholder_generate",
          recipeId,
          coverId,
          sourceType: "ai-placeholder",
          quotaKind: "placeholder",
          model: "gpt-image-2",
        }),
      }),
    ]);
  });

  it("does not replace a manual cover when placeholder generation finishes later", async () => {
    const manualCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "/photos/manual/raw.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: manualCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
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
      activeCoverId: manualCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } }))
      .resolves.toMatchObject({
        status: "ready",
        generationStatus: "succeeded",
      });
  });

  it("activates a requested generated placeholder only when the guard still matches", async () => {
    const runner = makeRunner();
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner,
      bucket: mockR2(),
      activateWhenReady: true,
      suppressAutoActivation: true,
      activationGuard: {
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: "auto",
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
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("leaves the active cover alone when requested placeholder activation guard is stale", async () => {
    const manualCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "/photos/manual/stale-guard.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: manualCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });

    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner: makeRunner(),
      bucket: mockR2(),
      activateWhenReady: true,
      suppressAutoActivation: true,
      activationGuard: {
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: "auto",
      },
      logger: errorSpy,
    });

    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: manualCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("does not activate a requested generated placeholder when no guard is provided", async () => {
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner: makeRunner(),
      bucket: mockR2(),
      activateWhenReady: true,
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
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } }))
      .resolves.toMatchObject({
        status: "ready",
        generationStatus: "succeeded",
      });
  });

  it("can suppress automatic placeholder activation after successful generation", async () => {
    await scheduleAiPlaceholderCover({
      db,
      userId,
      recipeId,
      coverId,
      title: "Pasta",
      description: null,
      runner: makeRunner(),
      bucket: mockR2(),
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
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } }))
      .resolves.toMatchObject({
        status: "ready",
        generationStatus: "succeeded",
      });
  });

  describe("a placeholder archived while it is generating", () => {
    async function archive() {
      await db.recipeCover.update({ where: { id: coverId }, data: { status: "archived", archivedAt: new Date() } });
    }
    async function recipeCover() {
      return db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      });
    }

    it("stays archived and is not made the recipe's cover when generation finishes", async () => {
      const runner = makeRunner();
      runner.textToImage = vi.fn(async () => {
        await archive();
        return { bytes: GENERATED_BYTES, contentType: "image/png" };
      });

      await scheduleAiPlaceholderCover({ db, userId, recipeId, coverId, title: "Pasta", description: null, runner, bucket: mockR2(), logger: errorSpy });

      expect(await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).toMatchObject({ status: "archived", imageUrl: "" });
      expect(await recipeCover()).toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "auto" });
      expect(errorSpy.error).not.toHaveBeenCalled();
    });

    it("stays archived when a requested activation's guard still matches", async () => {
      const runner = makeRunner();
      runner.textToImage = vi.fn(async () => {
        await archive();
        return { bytes: GENERATED_BYTES, contentType: "image/png" };
      });

      await scheduleAiPlaceholderCover({
        db, userId, recipeId, coverId, title: "Pasta", description: null, runner, bucket: mockR2(), logger: errorSpy,
        activateWhenReady: true,
        suppressAutoActivation: true,
        activationGuard: { activeCoverId: null, activeCoverVariant: null, coverMode: "auto" },
      });

      expect((await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).status).toBe("archived");
      expect((await recipeCover()).activeCoverId).toBeNull();
    });

    it("is not activated when it is archived just after it was marked ready", async () => {
      const markReady = db.recipeCover.updateMany.bind(db.recipeCover);
      vi.spyOn(db.recipeCover, "updateMany").mockImplementation((async (args: Parameters<typeof markReady>[0]) => {
        const result = await markReady(args);
        await archive();
        return result;
      }) as never);

      await scheduleAiPlaceholderCover({ db, userId, recipeId, coverId, title: "Pasta", description: null, runner: makeRunner(), bucket: mockR2(), logger: errorSpy });
      vi.mocked(db.recipeCover.updateMany).mockRestore();

      expect((await recipeCover()).activeCoverId).toBeNull();
    });

    it("stays archived when generation fails", async () => {
      const runner: ImageGenRunner = {
        textToImage: vi.fn(async () => {
          await archive();
          throw new Error("provider down");
        }),
        imageToImage: vi.fn(),
      };

      await scheduleAiPlaceholderCover({ db, userId, recipeId, coverId, title: "Pasta", description: null, runner, logger: errorSpy });

      expect(await db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).toMatchObject({ status: "archived", failureReason: null });
    });
  });
});
