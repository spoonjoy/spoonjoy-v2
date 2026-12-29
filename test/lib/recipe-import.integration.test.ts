import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { cleanupDatabase } from "../helpers/cleanup";
import {
  ImportAiKeyRejectedError,
  importRecipeFromUrl,
  type ImportRecipeDeps,
} from "~/lib/recipe-import.server";
import type { RecipeLlmRunner } from "~/lib/recipe-import-llm.server";
import type { ParsedIngredient } from "~/lib/ingredient-parse.server";
import OpenAI from "openai";
import * as openAIClient from "~/lib/openai-client.server";

const FIXTURES_DIR = path.resolve(
  process.cwd(),
  "test/fixtures/recipe-import",
);

async function loadFixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES_DIR, name), "utf-8");
}

function streamingResponse(body: string, url = "https://example.com/r"): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  const headers = new Headers([["content-type", "text/html"]]);
  return {
    ok: true,
    status: 200,
    url,
    headers,
    body: stream,
  } as unknown as Response;
}

function ingredientParser(): NonNullable<ImportRecipeDeps["ingredientParser"]> {
  return vi.fn(async (text: string): Promise<ParsedIngredient[]> =>
    text.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => ({ quantity: 1, unit: "whole", ingredientName: line })));
}

function mockLlm(payload: {
  title: string;
  description?: string | null;
  servings?: string | null;
  ingredients?: string[];
  steps?: string[];
}): RecipeLlmRunner {
  return {
    extract: vi.fn(async () => ({
      title: payload.title,
      description: payload.description ?? null,
      servings: payload.servings ?? null,
      ingredients: payload.ingredients ?? [],
      steps: payload.steps ?? [],
    })),
  };
}

function mockBucket(): R2Bucket {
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

async function makeChef() {
  const email = `int-${faker.string.alphanumeric(8).toLowerCase()}@example.com`;
  const username = `intuser_${faker.string.alphanumeric(8).toLowerCase()}`;
  return createUser(db, email, username, "test-password-1234");
}

const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function makeFetchSequence(fixture: string, imageContentType = "image/png") {
  let call = 0;
  return vi.fn(async () => {
    call++;
    if (call === 1) return streamingResponse(fixture);
    return {
      ok: true,
      status: 200,
      headers: new Headers([["content-type", imageContentType]]),
      arrayBuffer: async () => VALID_PNG_BYTES.buffer,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("recipe-import integration", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  function unavailableAi(status: number) {
    const key = "made-up-import-key";
    const providerFetch = vi.fn(async () => new Response(JSON.stringify({
      error: { message: `Rejected credential: ${key}`, code: status === 401 || status === 403 ? "invalid_api_key" : "service_unavailable" },
    }), { status, headers: { "content-type": "application/json" } }));
    vi.spyOn(openAIClient, "createOpenAIClient").mockImplementation((config) =>
      new OpenAI({ ...config, maxRetries: 0, fetch: providerFetch as typeof fetch, dangerouslyAllowBrowser: true }));
    return { key, providerFetch };
  }

  it.each([401, 403, 429, 503])("saves complete JSON-LD with the built-in reader when AI answers %i", async (status) => {
    const { key, providerFetch } = unavailableAi(status);
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: key }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    );
    expect(providerFetch).toHaveBeenCalled();
    expect(result.source).toBe("json-ld");
    const recipe = await db.recipe.findUniqueOrThrow({
      where: { id: result.recipeId! },
      include: { steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } } },
    });
    expect(recipe.sourceUrl).toBe("https://example.com/r");
    expect(recipe.steps).toHaveLength(3);
    const ingredients = recipe.steps.flatMap((step) => step.ingredients);
    expect(ingredients).toHaveLength(3);
    expect(ingredients).toEqual(expect.arrayContaining([
      expect.objectContaining({ quantity: 1, unit: expect.objectContaining({ name: "lb" }), ingredientRef: expect.objectContaining({ name: "spaghetti" }) }),
      expect.objectContaining({ quantity: 1, unit: expect.objectContaining({ name: "cup" }), ingredientRef: expect.objectContaining({ name: "grated parmesan" }) }),
    ]));
  });

  it.each(["partial-jsonld.html", "no-jsonld-rich-html.html"])("explains a rejected key without leaking it when %s needs AI", async (fixtureName) => {
    const { key } = unavailableAi(401);
    const fixture = await loadFixture(fixtureName);
    const chef = await makeChef();
    const analyticsFetchImpl = vi.fn(async () => new Response("{}"));
    const logger = { error: vi.fn() };
    const error = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db, env: { OPENAI_API_KEY: key }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch,
        postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" },
        analyticsFetchImpl, logger,
      },
    ).catch((failure: unknown) => failure);
    expect(error).toMatchObject({
      code: "llm-failed", status: 502,
      message: "This import needs AI to read the recipe, but the AI service rejected OPENAI_API_KEY. Ask the server administrator to check that key.",
    });
    expect(JSON.stringify(error)).not.toContain(key);
    expect(String(error)).not.toContain(key);
    expect(analyticsFetchImpl).toHaveBeenCalled();
    expect(JSON.stringify(analyticsFetchImpl.mock.calls)).not.toContain(key);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(key);
    expect(await db.recipe.count({ where: { chefId: chef.id } })).toBe(0);
  });

  it.each([
    ["timeout", new OpenAI.APIConnectionTimeoutError()],
    ["connection failure", new OpenAI.APIConnectionError({ message: "Connection error" })],
    ["refusal", { choices: [{ message: { refusal: "No", content: null } }] }],
    ["empty answer", { choices: [{ message: { content: null } }] }],
    ["invalid JSON", { choices: [{ message: { content: "not JSON" } }] }],
    ["invalid schema", { choices: [{ message: { content: "{}" } }] }],
  ])("saves complete JSON-LD when AI gives %s", async (_name, answer) => {
    const create = answer instanceof Error ? vi.fn().mockRejectedValue(answer) : vi.fn().mockResolvedValue(answer);
    vi.spyOn(openAIClient, "createOpenAIClient").mockReturnValue({ chat: { completions: { create } } } as unknown as OpenAI);
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: "made-up-import-key" }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    );
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
    expect(await db.recipeStep.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  // The real SDK over a network whose AI answers arrive with a good status and then go wrong.
  const brokenAnswers: Array<[string, () => Response]> = [
    ["breaks off", () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":['));
        controller.error(new TypeError("terminated"));
      },
    }), { headers: { "content-type": "application/json" } })],
    ["is not JSON", () => new Response("{oops", { headers: { "content-type": "application/json" } })],
    ["is a web page", () => new Response("<html>Bad gateway</html>", { headers: { "content-type": "text/html" } })],
    ["is not a completion", () => Response.json({ ok: true })],
    ["is empty JSON", () => Response.json(null)],
    ["has a choice with no message", () => Response.json({ choices: [{}] })],
  ];

  function brokenAi(answer: () => Response) {
    const create = openAIClient.createOpenAIClient;
    vi.spyOn(openAIClient, "createOpenAIClient").mockImplementation((config) => create({ ...config, maxRetries: 0 }));
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () => answer());
  }

  it.each(brokenAnswers)("saves complete JSON-LD when the AI's answer %s", async (_name, answer) => {
    const aiFetch = brokenAi(answer);
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: "made-up-import-key" }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    );
    expect(aiFetch).toHaveBeenCalled();
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  it.each(brokenAnswers)("explains itself when the page needs AI and the AI's answer %s", async (_name, answer) => {
    brokenAi(answer);
    const fixture = await loadFixture("no-jsonld-rich-html.html");
    const chef = await makeChef();
    await expect(importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: "made-up-import-key" }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    )).rejects.toMatchObject({ code: "llm-failed", status: 502, message: expect.stringContaining("unavailable or gave no usable answer") });
    expect(await db.recipe.count({ where: { chefId: chef.id } })).toBe(0);
  });

  /** An answer whose headers arrive and whose body never ends, until the caller gives up on it. */
  function endless(status: number, init: RequestInit | undefined): Response {
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":['));
        init!.signal!.addEventListener("abort", () => controller.error(init!.signal!.reason));
      },
    }), { status, headers: { "content-type": "application/json" } });
  }

  function endlessAi(status: number) {
    const create = openAIClient.createOpenAIClient;
    vi.spyOn(openAIClient, "createOpenAIClient").mockImplementation((config) => create({ ...config, timeout: 50, maxRetries: 0 }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => endless(status, init));
  }

  async function importPage(fixtureName: string, env: Record<string, string>, deps: Partial<Parameters<typeof importRecipeFromUrl>[1]> = {}) {
    const fixture = await loadFixture(fixtureName);
    const chef = await makeChef();
    return importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch, ...deps },
    );
  }

  it.each([200, 401, 503])("saves complete JSON-LD when the AI starts a %i answer and never finishes", async (status) => {
    endlessAi(status);
    const result = await importPage("nyt-style-jsonld.html", { OPENAI_API_KEY: "made-up-import-key" });
    expect(fetch).toHaveBeenCalled();
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  it.each([
    [200, "unavailable or gave no usable answer"],
    [401, "rejected OPENAI_API_KEY"],
    [503, "unavailable or gave no usable answer"],
  ])("explains itself when the page needs AI and a %i answer never finishes", async (status, message) => {
    endlessAi(status);
    await expect(importPage("no-jsonld-rich-html.html", { OPENAI_API_KEY: "made-up-import-key" }))
      .rejects.toMatchObject({ code: "llm-failed", status: 502, message: expect.stringContaining(message) });
  });

  it.each<[string, (init: RequestInit | undefined) => Response]>([
    ["is empty JSON", () => Response.json(null)],
    ["has an empty part", () => Response.json({ candidates: [{ content: { parts: [null] } }] })],
    ["never finishes", (init) => endless(200, init)],
  ])("saves complete JSON-LD when OpenAI is down and Gemini's answer %s", async (_name, geminiAnswer) => {
    const create = openAIClient.createOpenAIClient;
    vi.spyOn(openAIClient, "createOpenAIClient").mockImplementation((config) => create({ ...config, maxRetries: 0 }));
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      String(input).includes("generativelanguage") ? geminiAnswer(init) : new Response("{}", { status: 503 }));
    const result = await importPage("nyt-style-jsonld.html", {
      OPENAI_API_KEY: "made-up-import-key", GOOGLE_API_KEY: "made-up-google-key", GEMINI_TEXT_TIMEOUT_MS: "50",
    });
    expect(network.mock.calls.some(([input]) => String(input).includes("generativelanguage"))).toBe(true);
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  it("does not blame the key when the AI service turns a good key's account away", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(
      { error: { message: "Country, region, or territory not supported", code: "unsupported_country_region_territory" } },
      { status: 403 },
    ));
    const error = await importPage("no-jsonld-rich-html.html", { OPENAI_API_KEY: "made-up-import-key" })
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: "llm-failed", status: 502, message: expect.stringContaining("check the account") });
    expect(error).not.toBeInstanceOf(ImportAiKeyRejectedError);
    expect(String(error)).not.toContain("OPENAI_API_KEY");
  });

  it("saves complete JSON-LD when the key can't be sent at all", async () => {
    const network = vi.spyOn(globalThis, "fetch");
    const result = await importPage("nyt-style-jsonld.html", { OPENAI_API_KEY: "sk-made\nup" });
    expect(network).not.toHaveBeenCalled();
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  it("names a key that can't be sent, and prints none of it", async () => {
    const analyticsFetchImpl = vi.fn(async () => new Response("{}"));
    const logger = { error: vi.fn() };
    const error = await importPage("no-jsonld-rich-html.html", { OPENAI_API_KEY: "sk-made\nup" }, {
      postHogConfig: { enabled: true, key: "ph_test", host: "https://posthog.example" }, analyticsFetchImpl, logger,
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ImportAiKeyRejectedError);
    expect(analyticsFetchImpl).toHaveBeenCalled();
    expect(JSON.stringify([error, String(error), analyticsFetchImpl.mock.calls, logger.error.mock.calls])).not.toContain("sk-made");
  });

  it("explains an AI outage when the page needs AI and saves nothing", async () => {
    const { key } = unavailableAi(503);
    const fixture = await loadFixture("no-jsonld-rich-html.html");
    const chef = await makeChef();
    await expect(importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: key }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    )).rejects.toMatchObject({
      code: "llm-failed", status: 502,
      message: "This import needs AI to read the recipe, but the AI service is unavailable or gave no usable answer. Try again later, or enter the recipe manually.",
    });
    expect(await db.recipe.count({ where: { chefId: chef.id } })).toBe(0);
  });

  it("explains when neither AI nor the built-in reader can read the ingredient lines", async () => {
    const { key } = unavailableAi(401);
    const fixture = (await loadFixture("nyt-style-jsonld.html")).replace(
      /"recipeIngredient": \[[\s\S]*?\]/, '"recipeIngredient": ["2 cups"]',
    );
    const chef = await makeChef();
    await expect(importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      { db, env: { OPENAI_API_KEY: key }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
    )).rejects.toMatchObject({
      code: "llm-failed", status: 502,
      message: "This import needs AI to read the recipe, but the AI service rejected OPENAI_API_KEY. Ask the server administrator to check that key.",
    });
    expect(await db.recipe.count({ where: { chefId: chef.id } })).toBe(0);
  });

  it.each(["nyt-style-jsonld.html", "no-jsonld-rich-html.html"])(
    "keeps programming faults showing as errors for %s", async (fixtureName) => {
      const error = new TypeError("Unexpected parser bug");
      vi.spyOn(openAIClient, "createOpenAIClient").mockReturnValue({
        chat: { completions: { create: vi.fn().mockRejectedValue(error) } },
      } as unknown as OpenAI);
      const fixture = await loadFixture(fixtureName);
      const chef = await makeChef();
      await expect(importRecipeFromUrl(
        { url: "https://example.com/r", chefId: chef.id },
        { db, env: { OPENAI_API_KEY: "made-up-import-key" }, fetchImpl: vi.fn(async () => streamingResponse(fixture)) as typeof fetch },
      )).rejects.toBe(error);
      expect(await db.recipe.count({ where: { chefId: chef.id } })).toBe(0);
    },
  );

  it("nyt-style-jsonld fixture → Recipe + steps + ingredients; confidence=high", async () => {
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
      },
    );
    expect(result.confidence).toBe("high");
    const recipe = await db.recipe.findUnique({
      where: { id: result.recipeId! },
      include: { steps: { include: { ingredients: true } } },
    });
    expect(recipe).not.toBeNull();
    expect(recipe!.steps).toHaveLength(3);
    const allIngredients = recipe!.steps.flatMap((s) => s.ingredients);
    expect(allIngredients.length).toBeGreaterThan(0);
  });

  it("og-image-only fixture → cover row created with sourceType=import after waitUntil completes", async () => {
    const fixture = await loadFixture("og-image-only.html");
    const chef = await makeChef();
    const bucket = mockBucket();
    const waitUntil = vi.fn();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        bucket,
        waitUntil,
        fetchImpl: makeFetchSequence(fixture),
        ingredientParser: ingredientParser(),
        llmRunner: mockLlm({
          title: "Cover Only Recipe",
          ingredients: ["1 cup of nothing"],
          steps: ["Wait."],
        }),
      },
    );
    await waitUntil.mock.calls[0][0];
    const covers = await db.recipeCover.findMany({
      where: { recipeId: result.recipeId! },
    });
    expect(covers).toHaveLength(1);
    expect(covers[0].sourceType).toBe("import");
  });

  it("no-jsonld-thin-html → LLM mock returns content; recipe persisted; confidence=low", async () => {
    const fixture = await loadFixture("no-jsonld-thin-html.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
        llmRunner: mockLlm({
          title: "Thin LLM Recipe",
          ingredients: ["1 lonely ingredient"],
          steps: ["The only step."],
        }),
      },
    );
    expect(result.confidence).toBe("low");
    expect(result.source).toBe("llm");
    const recipe = await db.recipe.findUnique({ where: { id: result.recipeId! } });
    expect(recipe?.title).toBe("Thin LLM Recipe");
  });

  it("malformed-jsonld fixture → falls through to LLM; recipe persisted; no exception leaks", async () => {
    const fixture = await loadFixture("malformed-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
        llmRunner: mockLlm({
          title: "Mystery Stew",
          ingredients: ["2 carrots", "1 onion"],
          steps: ["Chop.", "Simmer."],
        }),
      },
    );
    expect(result.source).toBe("llm");
    expect(result.recipeId).toBeTruthy();
  });

  it("second call with same URL surfaces existingRecipeId", async () => {
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const first = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
      },
    );
    const second = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
      },
    );
    expect(second.existingRecipeId).toBe(first.recipeId);
  });

  it("50 consecutive imports succeed; 51st returns rate-limited", async () => {
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    // Pin time so we stay within one UTC day.
    const now = () => new Date(Date.UTC(2026, 4, 11, 12, 0));
    // Pre-load ledger to 49 to keep test fast.
    await db.imageGenLedger.create({
      data: {
        userId: chef.id,
        kind: "import",
        bucketStart: new Date(Date.UTC(2026, 4, 11)),
        count: 49,
      },
    });
    const ok = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
        now,
      },
    );
    expect(ok.recipeId).toBeTruthy();
    await expect(
      importRecipeFromUrl(
        { url: "https://example.com/r", chefId: chef.id },
        {
          db,
          env: { OPENAI_API_KEY: "k" },
          fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
          ingredientParser: ingredientParser(),
          now,
        },
      ),
    ).rejects.toMatchObject({ code: "rate-limited" });
  });

  it("dry-run path returns draft without DB rows", async () => {
    const fixture = await loadFixture("nyt-style-jsonld.html");
    const chef = await makeChef();
    const result = await importRecipeFromUrl(
      { url: "https://example.com/r", chefId: chef.id, dryRun: true },
      {
        db,
        env: { OPENAI_API_KEY: "k" },
        fetchImpl: vi.fn(async () => streamingResponse(fixture)) as unknown as typeof fetch,
        ingredientParser: ingredientParser(),
      },
    );
    expect(result.recipeId).toBeNull();
    const count = await db.recipe.count({ where: { chefId: chef.id } });
    expect(count).toBe(0);
  });
});
