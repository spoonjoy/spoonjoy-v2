import { describe, it, expect, vi } from "vitest";
import {
  IMAGE_FALLBACK_ERROR_CODES,
  ImageGenError,
  ImageGenTimeoutError,
  ImageProviderEmptyOutputError,
  composePlaceholderPrompt,
  composeStylizationFallbackPrompt,
  composeStylizationPrompt,
  createGeminiImageRunner,
  createOpenAIImageRunner,
  generatePlaceholderImage,
  imageJobBudget,
  isImageProviderFallbackError,
  makeFallbackPlaceholderSvg,
  stylizeSpoonPhoto,
  type ImageGenDeps,
  type ImageGenRunner,
} from "~/lib/image-gen.server";

const GENERATED_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const VALID_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const VALID_WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 5]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function dataUrl(contentType: string, bytes: Uint8Array): string {
  return `data:${contentType};base64,${b64(bytes)}`;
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

function mockFetchReturning(bytes: Uint8Array): typeof fetch {
  return vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => bytes.buffer as ArrayBuffer,
  })) as unknown as typeof fetch;
}

function mockRunner(overrides: Partial<ImageGenRunner> = {}): ImageGenRunner {
  return {
    textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    ...overrides,
  };
}

describe("image-gen.server prompts and constants", () => {
  it("composes the placeholder prompt verbatim with title + description", () => {
    const prompt = composePlaceholderPrompt("Tomato Soup", "warming and rich");
    expect(prompt).toContain("Warm editorial food photograph of Tomato Soup, warming and rich.");
    expect(prompt).toContain("Plated on cream ceramic with brass-toned cutlery");
    expect(prompt).toContain("No text, no watermarks, no people.");
  });

  it("omits the description clause when description is null", () => {
    const prompt = composePlaceholderPrompt("Tomato Soup", null);
    expect(prompt).toContain("Warm editorial food photograph of Tomato Soup.");
    expect(prompt).not.toContain(", null");
    expect(prompt).not.toContain("Tomato Soup, .");
  });

  it("appends a sanitized bounded prompt addition to placeholder prompts", () => {
    const prompt = composePlaceholderPrompt("Tomato Soup", null, {
      promptAddition: `  brighter   herbs\n${"x".repeat(260)}  `,
    });
    expect(prompt).toContain(`Additional direction: brighter herbs ${"x".repeat(225)}`);
    expect(prompt).not.toContain("\n");
    expect(prompt).not.toContain("x".repeat(226));
  });

  it("returns the verbatim stylization prompt", () => {
    expect(composeStylizationPrompt()).toContain(
      "Create an appetizing editorial food photograph based on the provided dish image",
    );
    expect(composeStylizationPrompt()).toContain(
      "Do not add text, logos, utensils, hands, new ingredients, or fantasy elements",
    );
  });

  it("appends a sanitized bounded prompt addition to stylization prompts", () => {
    const boundedAddition = `keep same plate ${"x".repeat(224)}`;
    const prompt = composeStylizationPrompt({
      promptAddition: `  keep   same\nplate ${"x".repeat(260)}  `,
    });
    expect(prompt).toContain(`Additional direction: ${boundedAddition}.`);
    expect(prompt).not.toContain("\n");
    expect(prompt).not.toContain("x".repeat(225));
  });

  it("keeps prompt addition punctuation when already present", () => {
    const prompt = composeStylizationPrompt({
      promptAddition: "make the sauce glossier!",
    });
    expect(prompt).toContain("Additional direction: make the sauce glossier!");
    expect(prompt).not.toContain("make the sauce glossier!.");
  });

  it("returns a text-only fallback prompt for the text-to-image model", () => {
    const prompt = composeStylizationFallbackPrompt("Tomato Soup");
    expect(prompt).toContain("Restyle this photograph");
    expect(prompt).toContain("warm editorial cookbook photography");
    expect(prompt).toContain("Tomato Soup");
  });

  it("re-exports the SVG fallback helper", () => {
    const { url } = makeFallbackPlaceholderSvg("X");
    expect(url.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("declares the OpenAI fallback error codes", () => {
    expect(IMAGE_FALLBACK_ERROR_CODES).toEqual([
      "model_not_found",
      "model_unsupported",
      "billing_hard_limit_reached",
      "insufficient_quota",
      "quota_exceeded",
      "rate_limit",
      "rate_limit_exceeded",
      "resource_exhausted",
      "unauthenticated",
      "permission_denied",
      "billing_limit_user_error",
      "404",
    ]);
  });
});

describe("generatePlaceholderImage", () => {
  it("calls textToImage with the composed prompt and the gpt-image-2 model", async () => {
    const runner = mockRunner();
    const deps: ImageGenDeps = {
      env: {},
      runner,
      bucket: mockR2(),
      now: () => 12345,
      randomId: () => "generated-id",
    };
    await generatePlaceholderImage("Pasta", "fresh and bright", deps);
    expect(runner.textToImage).toHaveBeenCalledWith(
      composePlaceholderPrompt("Pasta", "fresh and bright"),
      { model: "gpt-image-2" },
    );
  });

  it("forwards prompt additions to textToImage", async () => {
    const runner = mockRunner();
    await generatePlaceholderImage("Pasta", null, {
      env: {},
      runner,
      bucket: mockR2(),
    }, {
      promptAddition: "use a blue linen napkin",
    });

    expect(runner.textToImage).toHaveBeenCalledWith(
      expect.stringContaining("Additional direction: use a blue linen napkin."),
      { model: "gpt-image-2" },
    );
  });

  it("passes an explicit placeholder model to textToImage", async () => {
    const runner = mockRunner();
    await generatePlaceholderImage("Pasta", null, {
      env: {},
      runner,
      bucket: mockR2(),
      model: "gemini-3.1-flash-image",
    });

    expect(runner.textToImage).toHaveBeenCalledWith(
      composePlaceholderPrompt("Pasta", null),
      { model: "gemini-3.1-flash-image" },
    );
  });

  it("uploads generated bytes to R2 under a unique covers key and returns /photos/...", async () => {
    const bucket = mockR2();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const deps: ImageGenDeps = {
      env: {},
      runner: mockRunner(),
      fetchImpl,
      bucket,
      now: () => 4242,
      randomId: () => "uuid-a",
    };
    const url = await generatePlaceholderImage("Cake", null, deps);
    expect(url).toBe("/photos/covers/4242-uuid-a.png");
    expect(bucket.put).toHaveBeenCalledWith(
      "covers/4242-uuid-a.png",
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses unique generated cover keys for same-millisecond calls", async () => {
    const bucket = mockR2();
    const ids = ["uuid-a", "uuid-b"];
    await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner(),
      bucket,
      now: () => 4242,
      randomId: () => ids.shift()!,
    });
    await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner(),
      bucket,
      now: () => 4242,
      randomId: () => ids.shift()!,
    });
    expect((bucket.put as ReturnType<typeof vi.fn>).mock.calls.map(([key]) => key))
      .toEqual(["covers/4242-uuid-a.png", "covers/4242-uuid-b.png"]);
  });

  it("uses file extensions matching non-PNG generated content types", async () => {
    const bucket = mockR2();
    await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner({
        textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/jpeg" })),
      }),
      bucket,
      now: () => 1,
      randomId: () => "jpeg-id",
    });
    await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner({
        textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/webp" })),
      }),
      bucket,
      now: () => 2,
      randomId: () => "webp-id",
    });
    expect((bucket.put as ReturnType<typeof vi.fn>).mock.calls.map(([key]) => key))
      .toEqual(["covers/1-jpeg-id.jpg", "covers/2-webp-id.webp"]);
  });

  it("defaults generated byte content type to PNG", async () => {
    const bucket = mockR2();
    await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner({
        textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES })),
      }),
      bucket,
      now: () => 3,
      randomId: () => "default-type",
    });
    expect(bucket.put).toHaveBeenCalledWith(
      "covers/3-default-type.png",
      GENERATED_BYTES,
      expect.objectContaining({ httpMetadata: { contentType: "image/png" } }),
    );
  });

  it("returns a deterministic data URL when bucket is absent and local fallback is explicit", async () => {
    const url = await generatePlaceholderImage("Cake", null, {
      env: {},
      runner: mockRunner(),
      allowLocalImageFallback: true,
    });
    expect(url).toBe(`data:image/png;base64,${b64(GENERATED_BYTES)}`);
  });

  it("throws when bucket is absent and local fallback is not explicit", async () => {
    await expect(
      generatePlaceholderImage("Cake", null, {
        env: {},
        runner: mockRunner(),
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("throws when generated output has empty bytes and no URL", async () => {
    await expect(
      generatePlaceholderImage("Cake", null, {
        env: {},
        runner: mockRunner({
          textToImage: vi.fn(async () => ({ bytes: new Uint8Array(), contentType: "image/png" })),
        }),
        bucket: mockR2(),
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("wraps runner failures in ImageGenError preserving the cause", async () => {
    const cause = new Error("boom");
    const runner = mockRunner({
      textToImage: vi.fn(async () => {
        throw cause;
      }),
    });
    await expect(
      generatePlaceholderImage("X", null, { env: {}, runner }),
    ).rejects.toMatchObject({ name: "ImageGenError", cause });
  });

  it("preserves the OpenAI code/type/status on the wrapping ImageGenError", async () => {
    const cause = Object.assign(new Error("You exceeded your quota"), {
      status: 429,
      code: "insufficient_quota",
      type: "insufficient_quota",
      requestID: "req_123",
    });
    const runner = mockRunner({
      textToImage: vi.fn(async () => {
        throw cause;
      }),
    });
    await expect(
      generatePlaceholderImage("X", null, { env: {}, runner }),
    ).rejects.toMatchObject({
      name: "ImageGenError",
      code: "insufficient_quota",
      type: "insufficient_quota",
      status: 429,
      requestID: "req_123",
    });
  });

  it("throws ImageGenError when the bucket fetch returns a non-OK response", async () => {
    const failingFetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as typeof fetch;
    await expect(
      generatePlaceholderImage("X", null, {
        env: {},
        runner: mockRunner({
          textToImage: vi.fn(async () => ({ url: "https://openai.test/x.png" })),
        }),
        fetchImpl: failingFetch,
        bucket: mockR2(),
        now: () => 1,
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("falls back to global fetch for legacy URL outputs", async () => {
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => GENERATED_BYTES.buffer as ArrayBuffer,
    }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const bucket = mockR2();
      const url = await generatePlaceholderImage("Cake", null, {
        env: {},
        runner: mockRunner({
          textToImage: vi.fn(async () => ({ url: "https://openai.test/legacy.png" })),
        }),
        bucket,
        now: () => 4,
        randomId: () => "legacy-url",
      });
      expect(url).toBe("/photos/covers/4-legacy-url.png");
      expect(fetchSpy).toHaveBeenCalledWith("https://openai.test/legacy.png");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("stylizeSpoonPhoto", () => {
  const twoOpenAIAttempts = (runner: ImageGenRunner) => [
    { provider: "openai", model: "gpt-image-2", runner },
    { provider: "openai", model: "next-image-model", runner },
  ];

  it("resolves a data URL source to a validated File before imageToImage", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    });
    const rawPhotoUrl = dataUrl("image/png", VALID_PNG_BYTES);
    const deps: ImageGenDeps = {
      env: {},
      runner,
      bucket: mockR2(),
      now: () => 1,
      randomId: () => "img-id",
    };
    await stylizeSpoonPhoto(rawPhotoUrl, "Tomato Soup", deps);
    expect(runner.imageToImage).toHaveBeenCalledWith(
      expect.any(File),
      composeStylizationPrompt(),
      { model: "gpt-image-2" },
    );
    const sourceFile = (runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File;
    expect(sourceFile.type).toBe("image/png");
    expect(new Uint8Array(await sourceFile.arrayBuffer())).toEqual(VALID_PNG_BYTES);
  });

  it("forwards prompt additions to imageToImage", async () => {
    const runner = mockRunner();
    await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "Tomato Soup", {
      env: {},
      runner,
      bucket: mockR2(),
    }, {
      promptAddition: "preserve the garnish but brighten the background",
    });

    expect(runner.imageToImage).toHaveBeenCalledWith(
      expect.any(File),
      expect.stringContaining(
        "Additional direction: preserve the garnish but brighten the background.",
      ),
      { model: "gpt-image-2" },
    );
  });

  it("resolves an R2 /photos source to a validated File before imageToImage", async () => {
    const runner = mockRunner();
    const bucket = mockR2();
    bucket.get = vi.fn(async () => ({
      arrayBuffer: async () => VALID_PNG_BYTES.buffer,
      httpMetadata: { contentType: "image/png" },
    })) as unknown as R2Bucket["get"];

    await stylizeSpoonPhoto("/photos/recipes/u/r/raw.png", "Tomato Soup", {
      env: {},
      runner,
      bucket,
      now: () => 2,
      randomId: () => "r2-id",
    });

    expect(bucket.get).toHaveBeenCalledWith("recipes/u/r/raw.png");
    const sourceFile = (runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File;
    expect(sourceFile.name).toBe("raw.png");
    expect(sourceFile.type).toBe("image/png");
  });

  it("fetches an HTTPS source through the safe image fetch path before imageToImage", async () => {
    const runner = mockRunner();
    const fetchImpl = vi.fn(async () => new Response(VALID_JPEG_BYTES, {
      headers: { "content-type": "image/jpeg" },
    })) as unknown as typeof fetch;

    await stylizeSpoonPhoto("https://photos.example/raw.jpg", "Tomato Soup", {
      env: {},
      runner,
      bucket: mockR2(),
      fetchImpl,
      now: () => 3,
      randomId: () => "https-id",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://photos.example/raw.jpg",
      expect.objectContaining({ redirect: "manual", signal: expect.any(AbortSignal) }),
    );
    const sourceFile = (runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File;
    expect(sourceFile.type).toBe("image/jpeg");
  });

  it("rejects plaintext HTTP source URLs before imageToImage", async () => {
    const runner = mockRunner();
    const fetchImpl = vi.fn(async () => new Response(VALID_JPEG_BYTES, {
      headers: { "content-type": "image/jpeg" },
    })) as unknown as typeof fetch;

    await expect(
      stylizeSpoonPhoto("http://photos.example/raw.jpg", "Tomato Soup", {
        env: {},
        runner,
        bucket: mockR2(),
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(ImageGenError);

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("uses a fallback filename for HTTPS source URLs without a path filename", async () => {
    const runner = mockRunner();
    const fetchImpl = vi.fn(async () => new Response(VALID_JPEG_BYTES, {
      headers: { "content-type": "image/jpeg" },
    })) as unknown as typeof fetch;

    await stylizeSpoonPhoto("https://photos.example/", "Tomato Soup", {
      env: {},
      runner,
      bucket: mockR2(),
      fetchImpl,
      now: () => 30,
      randomId: () => "fallback-name",
    });

    const sourceFile = (runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File;
    expect(sourceFile.name).toBe("source.jpg");
  });

  it("does not fall back to text generation after an image edit failure", async () => {
    const fallbackErr = Object.assign(new Error("nope"), { code: "model_not_found" });
    const runner = mockRunner({
      imageToImage: vi.fn(async () => {
        throw fallbackErr;
      }),
      textToImage: vi.fn(async () => ({ url: "https://openai.test/fallback.png" })),
    });
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "Pasta", {
        env: {},
        runner,
        bucket: mockR2(),
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.textToImage).not.toHaveBeenCalled();
    expect(runner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("returns usedModel=gpt-image-2 when the primary call succeeds", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      runner,
      bucket: mockR2(),
      now: () => 8,
      randomId: () => "primary-id",
    });
    expect(result.usedModel).toBe("gpt-image-2");
    expect(result.usedProvider).toBe("openai");
    expect(result.attemptFailures).toBeUndefined();
    expect(runner.imageToImage).toHaveBeenCalledWith(
      expect.any(File),
      composeStylizationPrompt(),
      { model: "gpt-image-2" },
    );
  });

  it("falls back to the next GPT Image edit model for model access failures", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "model_not_found" }))
        .mockResolvedValueOnce({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: twoOpenAIAttempts(runner),
      bucket: mockR2(),
      now: () => 9,
      randomId: () => "fallback-id",
    });
    expect(result.usedModel).toBe("next-image-model");
    expect((runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls.map(([, , opts]) => opts.model))
      .toEqual(["gpt-image-2", "next-image-model"]);
  });

  it("falls back when OpenAI reports a status-only 404 model error", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }))
        .mockResolvedValueOnce({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: twoOpenAIAttempts(runner),
      bucket: mockR2(),
      now: () => 10,
      randomId: () => "status-fallback-id",
    });
    expect(result.usedModel).toBe("next-image-model");
    expect((runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls.map(([, , opts]) => opts.model))
      .toEqual(["gpt-image-2", "next-image-model"]);
  });

  it("falls back when OpenAI nests a model error code in the response payload", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error("payload"), {
          error: { code: "model_unsupported" },
        }))
        .mockResolvedValueOnce({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: twoOpenAIAttempts(runner),
      bucket: mockR2(),
      now: () => 11,
      randomId: () => "payload-fallback-id",
    });
    expect(result.usedModel).toBe("next-image-model");
    expect((runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls.map(([, , opts]) => opts.model))
      .toEqual(["gpt-image-2", "next-image-model"]);
  });

  it("falls back when OpenAI says a model no longer exists", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error("The model 'gpt-image-2' does not exist."), {
          status: 400,
          code: "invalid_value",
          param: "model",
        }))
        .mockResolvedValueOnce({ bytes: GENERATED_BYTES, contentType: "image/png" }),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: twoOpenAIAttempts(runner),
      bucket: mockR2(),
      now: () => 13,
      randomId: () => "retired-model-fallback",
    });
    expect(result.usedModel).toBe("next-image-model");
    expect(result.attemptFailures).toEqual([
      expect.objectContaining({ model: "gpt-image-2", status: 400, code: "invalid_value", retryable: true }),
    ]);
  });

  it("does not fall back on a 400 about a parameter other than the model", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn().mockRejectedValue(Object.assign(new Error("bad size"), {
        status: 400,
        code: "invalid_value",
        param: "size",
      })),
    });
    await expect(stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: twoOpenAIAttempts(runner),
      bucket: mockR2(),
    })).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("falls back across configured providers for retryable provider failures", async () => {
    const openaiRunner = mockRunner({
      imageToImage: vi.fn(async () => {
        throw Object.assign(new Error("billing"), {
          code: "billing_hard_limit_reached",
          status: 400,
          requestID: "req_openai",
        });
      }),
    });
    const geminiRunner = mockRunner({
      imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/webp" })),
    });
    const bucket = mockR2();
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: [
        { provider: "openai", model: "gpt-image-2", runner: openaiRunner },
        { provider: "gemini", model: "gemini-3.1-flash-image", runner: geminiRunner },
      ],
      bucket,
      now: () => 12,
      randomId: () => "provider-fallback",
    });
    expect(result).toMatchObject({
      url: "/photos/covers/12-provider-fallback.webp",
      usedModel: "gemini-3.1-flash-image",
      usedProvider: "gemini",
    });
    expect(result.attemptFailures).toEqual([
      expect.objectContaining({
        provider: "openai",
        model: "gpt-image-2",
        code: "billing_hard_limit_reached",
        status: 400,
        requestID: "req_openai",
        retryable: true,
      }),
    ]);
    expect(openaiRunner.imageToImage).toHaveBeenCalledTimes(1);
    expect(geminiRunner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("falls back when the Gemini runner returns an empty image response", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [] } }],
    }))) as unknown as typeof fetch;
    const geminiRunner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    const openaiRunner = mockRunner({
      imageToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    });
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      imageEditAttempts: [
        { provider: "gemini", model: "gemini-3.1-flash-image", runner: geminiRunner },
        { provider: "openai", model: "gpt-image-2", runner: openaiRunner },
      ],
      bucket: mockR2(),
      now: () => 13,
      randomId: () => "empty-provider-fallback",
    });
    expect(result).toMatchObject({
      url: "/photos/covers/13-empty-provider-fallback.png",
      usedModel: "gpt-image-2",
      usedProvider: "openai",
    });
    expect(result.attemptFailures).toEqual([
      expect.objectContaining({
        provider: "gemini",
        model: "gemini-3.1-flash-image",
        retryable: true,
      }),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(openaiRunner.imageToImage).toHaveBeenCalledTimes(1);
  });

  it("does not fall back across providers for non-retryable image input failures", async () => {
    const openaiRunner = mockRunner({
      imageToImage: vi.fn(async () => {
        throw Object.assign(new Error("bad input"), { code: "invalid_image" });
      }),
    });
    const geminiRunner = mockRunner();
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
        env: {},
        imageEditAttempts: [
          { provider: "openai", model: "gpt-image-2", runner: openaiRunner },
          { provider: "gemini", model: "gemini-3.1-flash-image", runner: geminiRunner },
        ],
        bucket: mockR2(),
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(geminiRunner.imageToImage).not.toHaveBeenCalled();
  });

  it("rethrows as ImageGenError on a non-fallback error", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn(async () => {
        const err = Object.assign(new Error("rate"), { code: "rate_limit" });
        throw err;
      }),
    });
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", { env: {}, runner }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("rejects unsafe source bytes before imageToImage", async () => {
    const runner = mockRunner({
      textToImage: vi.fn(async () => ({ bytes: GENERATED_BYTES, contentType: "image/png" })),
    });
    await expect(
      stylizeSpoonPhoto(dataUrl("image/gif", GIF_BYTES), "X", { env: {}, runner, bucket: mockR2() }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
    expect(runner.textToImage).not.toHaveBeenCalled();
  });

  it("rejects stored /photos sources when no bucket is available", async () => {
    const runner = mockRunner();
    await expect(
      stylizeSpoonPhoto("/photos/recipes/u/r/raw.png", "X", { env: {}, runner }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("rejects stored /photos sources when the object is missing", async () => {
    const runner = mockRunner();
    const bucket = mockR2();
    bucket.get = vi.fn(async () => null) as unknown as R2Bucket["get"];
    await expect(
      stylizeSpoonPhoto("/photos/recipes/u/r/raw.png", "X", { env: {}, runner, bucket }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it.each([
    ["image/png", VALID_PNG_BYTES, "raw.png"],
    ["image/jpeg", VALID_JPEG_BYTES, "raw.jpg"],
    ["image/webp", VALID_WEBP_BYTES, "raw.webp"],
  ] as const)("infers stored /photos source content type %s when metadata is missing", async (
    expectedType,
    bytes,
    filename,
  ) => {
    const runner = mockRunner();
    const bucket = mockR2();
    bucket.get = vi.fn(async () => ({
      arrayBuffer: async () => bytes.buffer,
      httpMetadata: {},
    })) as unknown as R2Bucket["get"];
    await stylizeSpoonPhoto(`/photos/recipes/u/r/${filename}`, "X", {
      env: {},
      runner,
      bucket,
      now: () => 42,
      randomId: () => "metadata-less",
    });
    const sourceFile = (runner.imageToImage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File;
    expect(sourceFile.type).toBe(expectedType);
  });

  it("rejects stored /photos sources with missing metadata and unknown bytes", async () => {
    const runner = mockRunner();
    const bucket = mockR2();
    bucket.get = vi.fn(async () => ({
      arrayBuffer: async () => GIF_BYTES.buffer,
      httpMetadata: {},
    })) as unknown as R2Bucket["get"];
    await expect(
      stylizeSpoonPhoto("/photos/recipes/u/r/raw.gif", "X", { env: {}, runner, bucket }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("rejects malformed source URLs before imageToImage", async () => {
    const runner = mockRunner();
    await expect(
      stylizeSpoonPhoto("not a url", "X", { env: {}, runner, bucket: mockR2() }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("rejects unsupported source URL schemes before imageToImage", async () => {
    const runner = mockRunner();
    await expect(
      stylizeSpoonPhoto("file:///tmp/raw.png", "X", { env: {}, runner, bucket: mockR2() }),
    ).rejects.toBeInstanceOf(ImageGenError);
    expect(runner.imageToImage).not.toHaveBeenCalled();
  });

  it("returns a data URL when bucket is absent on success and local fallback is explicit", async () => {
    const runner = mockRunner();
    const result = await stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
      env: {},
      runner,
      allowLocalImageFallback: true,
    });
    expect(result.url).toBe(`data:image/png;base64,${b64(GENERATED_BYTES)}`);
  });

  it("throws when stylization succeeds without a bucket or explicit local fallback", async () => {
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
        env: {},
        runner: mockRunner(),
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("throws when no image edit attempts or runner are configured", async () => {
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", {
        env: {},
      }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });
});

describe("createOpenAIImageRunner", () => {
  it("calls client.images.generate for textToImage and decodes b64_json", async () => {
    const generate = vi.fn(async () => ({ data: [{ b64_json: b64(GENERATED_BYTES) }] }));
    const runner = createOpenAIImageRunner({
      images: { generate, edit: vi.fn() },
    });
    const signal = new AbortController().signal;
    const result = await runner.textToImage("prompt", { model: "dall-e-3", signal });
    // The attempt's abort signal reaches the provider request.
    expect(generate).toHaveBeenCalledWith({
      prompt: "prompt",
      model: "dall-e-3",
      n: 1,
      size: "1024x1024",
      response_format: "b64_json",
    }, { signal });
    expect(result).toEqual({ bytes: GENERATED_BYTES, contentType: "image/png" });
  });

  it("calls client.images.edit for imageToImage and decodes b64_json", async () => {
    const edit = vi.fn(async () => ({ data: [{ b64_json: b64(GENERATED_BYTES) }] }));
    const runner = createOpenAIImageRunner({
      images: { generate: vi.fn(), edit },
    });
    const sourceFile = new File([VALID_PNG_BYTES], "raw.png", { type: "image/png" });
    const signal = new AbortController().signal;
    const result = await runner.imageToImage(
      sourceFile,
      "prompt",
      { model: "gpt-image-1", signal },
    );
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({
        image: sourceFile,
        prompt: "prompt",
        model: "gpt-image-1",
      }),
      { signal },
    );
    expect(result).toEqual({ bytes: GENERATED_BYTES, contentType: "image/png" });
  });

  it("throws when the OpenAI response contains neither b64_json nor URL", async () => {
    const runner = createOpenAIImageRunner({
      images: {
        generate: vi.fn(async () => ({ data: [{}] })),
        edit: vi.fn(),
      },
    });
    await expect(runner.textToImage("p", { model: "dall-e-3" })).rejects.toBeInstanceOf(
      ImageProviderEmptyOutputError,
    );
  });

  it("still returns URL responses for legacy image clients", async () => {
    const runner = createOpenAIImageRunner({
      images: {
        generate: vi.fn(async () => ({ data: [{ url: "https://openai.test/legacy.png" }] })),
        edit: vi.fn(),
      },
    });
    await expect(runner.textToImage("p", { model: "dall-e-3" }))
      .resolves.toEqual({ url: "https://openai.test/legacy.png" });
  });

  it("treats non-object thrown values as non-fallback errors", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn(async () => {
        // Throw a string (not an object) — must not enter the fallback branch.
        throw "boom";
      }),
    });
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", { env: {}, runner }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("treats non-string error codes as non-fallback errors", async () => {
    const runner = mockRunner({
      imageToImage: vi.fn(async () => {
        throw Object.assign(new Error("weird"), { code: 404 });
      }),
    });
    await expect(
      stylizeSpoonPhoto(dataUrl("image/png", VALID_PNG_BYTES), "X", { env: {}, runner }),
    ).rejects.toBeInstanceOf(ImageGenError);
  });

  it("falls back to Date.now and crypto.randomUUID when no overrides are supplied", async () => {
    const originalNow = Date.now;
    const originalRandomUUID = crypto.randomUUID;
    const stamp = 999_000;
    Date.now = () => stamp;
    crypto.randomUUID = vi.fn(() => "crypto-id") as unknown as Crypto["randomUUID"];
    try {
      const bucket = mockR2();
      const url = await generatePlaceholderImage("X", null, {
        env: {},
        runner: mockRunner(),
        bucket,
      });
      expect(url).toBe(`/photos/covers/${stamp}-crypto-id.png`);
    } finally {
      Date.now = originalNow;
      crypto.randomUUID = originalRandomUUID;
    }
  });

  it("throws when imageToImage returns no URL", async () => {
    const runner = createOpenAIImageRunner({
      images: {
        generate: vi.fn(),
        edit: vi.fn(async () => ({ data: [{}] })),
      },
    });
    await expect(
      runner.imageToImage(new File([VALID_PNG_BYTES], "raw.png", { type: "image/png" }), "p", { model: "gpt-image-1" }),
    ).rejects.toBeInstanceOf(ImageProviderEmptyOutputError);
  });
});

describe("provider fallback classification", () => {
  it.each([
    Object.assign(new Error("billing"), { code: "billing_hard_limit_reached" }),
    Object.assign(new Error("quota"), { error: { code: "insufficient_quota" } }),
    Object.assign(new Error("rate"), { status: 429 }),
    Object.assign(new Error("auth"), { status: 401 }),
    Object.assign(new Error("provider"), { status: 503 }),
    Object.assign(new Error("gemini"), { error: { status: "RESOURCE_EXHAUSTED", code: 429 } }),
    Object.assign(new Error("nested status"), { error: { code: 503 } }),
    new ImageProviderEmptyOutputError("Gemini", "imageToImage"),
  ])("marks retryable provider failures %#", (error) => {
    expect(isImageProviderFallbackError(error)).toBe(true);
  });

  it.each([
    Object.assign(new Error("invalid"), { code: "invalid_image" }),
    Object.assign(new Error("moderated"), { error: { code: "content_policy_violation" } }),
    Object.assign(new Error("bad request"), { status: 400 }),
    new ImageGenError("Gemini returned no image data for imageToImage"),
    "plain string",
  ])("does not mark user/input failures retryable %#", (error) => {
    expect(isImageProviderFallbackError(error)).toBe(false);
  });
});

describe("createGeminiImageRunner", () => {
  it("calls Gemini generateContent for textToImage and decodes inlineData", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mimeType: "image/jpeg", data: b64(GENERATED_BYTES) } }],
        },
      }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    const result = await runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-goog-api-key": "gemini-key" }),
      }),
    );
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [{ parts: [{ text: "prompt" }] }],
      generationConfig: { responseModalities: ["Image"] },
    });
    expect(result).toEqual({ bytes: GENERATED_BYTES, contentType: "image/jpeg" });
  });

  it("calls Gemini generateContent with inline source image data for imageToImage", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inline_data: { mime_type: "image/png", data: b64(GENERATED_BYTES) } }],
        },
      }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    const sourceFile = new File([VALID_PNG_BYTES], "raw.png", { type: "image/png" });
    const result = await runner.imageToImage(
      sourceFile,
      "prompt",
      { model: "gemini-3.1-flash-image" },
    );
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [{
        parts: [
          { text: "prompt" },
          {
            inline_data: {
              mime_type: "image/png",
              data: b64(VALID_PNG_BYTES),
            },
          },
        ],
      }],
      generationConfig: { responseModalities: ["Image"] },
    });
    expect(result).toEqual({ bytes: GENERATED_BYTES, contentType: "image/png" });
  });

  it("defaults Gemini imageToImage source MIME type to PNG when File.type is empty", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mimeType: "image/png", data: b64(GENERATED_BYTES) } }],
        },
      }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    await runner.imageToImage(new File([VALID_PNG_BYTES], "raw"), "prompt", {
      model: "gemini-3.1-flash-image",
    });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body as string).contents[0].parts[1].inline_data.mime_type)
      .toBe("image/png");
  });

  it("uses global fetch when no Gemini fetch implementation is supplied", async () => {
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mimeType: "image/png", data: b64(GENERATED_BYTES) } }],
        },
      }],
    })));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const runner = createGeminiImageRunner({ apiKey: "gemini-key" });
      await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
        .resolves.toEqual({ bytes: GENERATED_BYTES, contentType: "image/png" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws retryable provider-shaped errors for Gemini quota responses", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "quota exhausted",
      },
    }), { status: 429 })) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
      .rejects.toMatchObject({
        status: 429,
        code: "RESOURCE_EXHAUSTED",
        type: "RESOURCE_EXHAUSTED",
      });
    try {
      await runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
    } catch (error) {
      expect(isImageProviderFallbackError(error)).toBe(true);
    }
  });

  it("defaults Gemini inlineData without a supported MIME type to PNG", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mimeType: "application/octet-stream", data: b64(GENERATED_BYTES) } }],
        },
      }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
      .resolves.toEqual({ bytes: GENERATED_BYTES, contentType: "image/png" });
  });

  it("supports Gemini inlineData with snake-case MIME metadata", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mime_type: "image/webp", data: b64(GENERATED_BYTES) } }],
        },
      }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
      .resolves.toEqual({ bytes: GENERATED_BYTES, contentType: "image/webp" });
  });

  it("throws provider-shaped Gemini errors when the error body is not JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("not json", {
      status: 503,
      statusText: "Service Unavailable",
    })) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
      .rejects.toMatchObject({
        status: 503,
        code: "503",
      });
  });

  it("throws a retryable empty-output error when Gemini returns no inline image data", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "the image could not be produced this time" }] } }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    try {
      await runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
      throw new Error("expected Gemini to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ImageProviderEmptyOutputError);
      expect(isImageProviderFallbackError(error)).toBe(true);
    }
  });

  it.each([
    {
      response: { promptFeedback: { blockReason: "SAFETY" } },
      message: "prompt blocked: safety",
    },
    {
      response: { candidates: [{ finishReason: "PROHIBITED_CONTENT", content: { parts: [] } }] },
      message: "candidate finished with prohibited_content",
    },
    {
      response: { candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }] },
      message: "candidate finished with image_safety",
    },
    {
      response: { candidates: [{ finishReason: "IMAGE_PROHIBITED_CONTENT", content: { parts: [] } }] },
      message: "candidate finished with image_prohibited_content",
    },
    {
      response: { candidates: [{ finishReason: "BLOCKLIST", content: { parts: [] } }] },
      message: "candidate finished with blocklist",
    },
    {
      response: { candidates: [{ content: { parts: [{ text: "I can't help generate that image." }] } }] },
      message: "text refusal",
    },
  ])("throws a non-retryable error when Gemini returns a blocked no-image response %#", async ({ response, message }) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(response))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    try {
      await runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
      throw new Error("expected Gemini to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ImageGenError);
      expect(error).toMatchObject({
        code: "content_policy_violation",
        type: "content_policy_violation",
        message: expect.stringContaining(message),
      });
      expect(isImageProviderFallbackError(error)).toBe(false);
    }
  });

  it("treats neutral Gemini text-only output as retryable empty output", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "unable to generate an image right now" }] } }],
    }))) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl });
    try {
      await runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
      throw new Error("expected Gemini to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ImageProviderEmptyOutputError);
      expect(isImageProviderFallbackError(error)).toBe(true);
    }
  });

  it("throws retryable empty-output errors when Gemini returns no candidates or content parts", async () => {
    const noCandidatesFetch = vi.fn(async () => new Response(JSON.stringify({}))) as unknown as typeof fetch;
    const missingPartsFetch = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: {} }],
    }))) as unknown as typeof fetch;
    const emptyPartFetch = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{}] } }],
    }))) as unknown as typeof fetch;
    await expect(
      createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl: noCandidatesFetch })
        .textToImage("prompt", { model: "gemini-3.1-flash-image" }),
    ).rejects.toBeInstanceOf(ImageProviderEmptyOutputError);
    await expect(
      createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl: missingPartsFetch })
      .textToImage("prompt", { model: "gemini-3.1-flash-image" }),
    ).rejects.toBeInstanceOf(ImageProviderEmptyOutputError);
    await expect(
      createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl: emptyPartFetch })
        .textToImage("prompt", { model: "gemini-3.1-flash-image" }),
    ).rejects.toBeInstanceOf(ImageProviderEmptyOutputError);
  });

  it("times out slow Gemini requests with retryable provider-shaped metadata", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      })) as unknown as typeof fetch;
    try {
      const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl, timeoutMs: 25 });
      const promise = runner.textToImage("prompt", { model: "gemini-3.1-flash-image" });
      const assertion = expect(promise).rejects.toMatchObject({
        status: 408,
        code: "timeout",
        type: "timeout",
      });
      await vi.advanceTimersByTimeAsync(25);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a Gemini request as soon as the job's signal is aborted, before its own timeout", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      })) as unknown as typeof fetch;
    const job = new AbortController();
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl, timeoutMs: 60_000 });
    const promise = runner.textToImage("prompt", { model: "gemini-3.1-flash-image", signal: job.signal });
    const assertion = expect(promise).rejects.toMatchObject({ code: "timeout" });
    job.abort();
    await assertion;
  });

  it("propagates non-timeout Gemini fetch failures", async () => {
    const cause = new Error("network down");
    const fetchImpl = vi.fn(async () => {
      throw cause;
    }) as unknown as typeof fetch;
    const runner = createGeminiImageRunner({ apiKey: "gemini-key", fetchImpl, timeoutMs: 1000 });
    await expect(runner.textToImage("prompt", { model: "gemini-3.1-flash-image" }))
      .rejects.toBe(cause);
  });
});

describe("image job budget", () => {
  it("never calls the provider once the job's budget is spent", async () => {
    const runner: ImageGenRunner = { textToImage: vi.fn(), imageToImage: vi.fn() };
    const budget = imageJobBudget({ now: () => 1_000, totalMs: 0 });

    const failure = await generatePlaceholderImage("Pasta", null, { env: {}, runner, budget }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ImageGenError);
    expect((failure as ImageGenError).cause).toBeInstanceOf(ImageGenTimeoutError);
    expect((failure as ImageGenError).cause).toMatchObject({ scope: "budget", code: "timeout", message: "Image generation ran out of its 0ms budget" });
    expect(runner.textToImage).not.toHaveBeenCalled();
  });

  it("treats a slow attempt as a reason to try the next provider, and a spent budget as final", () => {
    expect(isImageProviderFallbackError(new ImageGenTimeoutError("attempt", 50))).toBe(true);
    expect(isImageProviderFallbackError(new ImageGenTimeoutError("budget", 22_000))).toBe(false);
  });

  it("keeps the overall budget under 25 seconds and each attempt inside it", () => {
    const budget = imageJobBudget({ now: () => 0 });
    expect(budget.totalMs).toBeLessThan(25_000);
    expect(budget.deadline).toBe(budget.totalMs);
    expect(budget.attemptTimeoutMs).toBeLessThanOrEqual(budget.totalMs);
  });
});
