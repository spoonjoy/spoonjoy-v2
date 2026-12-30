import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AppLoadContext } from "react-router";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { cleanupDatabase } from "../helpers/cleanup";
import {
  IMPORT_MESSAGES,
  IMPORT_TEXT_MAX_LENGTH,
  IMPORT_URL_MAX_LENGTH,
  importRecipeForSession,
  parseSessionImportForm,
  sessionImportRecipeId,
  type SessionImportArgs,
  type SessionImportInput,
} from "~/lib/recipe-import-session.server";
import { RecipeLlmError, type RecipeLlmRunner } from "~/lib/recipe-import-llm.server";
import type { ParsedIngredient } from "~/lib/ingredient-parse.server";
import { IMPORT_DAILY_CAP, PHOTO_IMPORT_DAILY_CAP, startOfUtcDay } from "~/lib/image-gen-ledger.server";
import { RECIPE_PHOTO_MAX_BYTES } from "~/lib/recipe-import.server";
import * as analytics from "~/lib/analytics-server";

const IMPORT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function form(fields: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

const PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function photoFile(type = "image/jpeg", bytes: Uint8Array = PHOTO_BYTES): File {
  return new File([bytes], "card.jpg", { type });
}

function photoLlm(payload: Partial<{ title: string; ingredients: string[]; steps: string[] }>): RecipeLlmRunner {
  return {
    extract: vi.fn(),
    extractFromPhoto: vi.fn(async () => ({
      title: payload.title ?? "",
      description: null,
      servings: null,
      ingredients: payload.ingredients ?? [],
      steps: payload.steps ?? [],
    })),
  };
}

function htmlResponse(body: string, url = "https://example.com/r"): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    url,
    headers: new Headers([["content-type", "text/html"]]),
    body: stream,
  } as unknown as Response;
}

function ingredientParser() {
  return vi.fn(async (text: string): Promise<ParsedIngredient[]> =>
    text.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => ({ quantity: 1, unit: "whole", ingredientName: line })));
}

function llm(payload: Partial<{ title: string; ingredients: string[]; steps: string[] }>): RecipeLlmRunner {
  return {
    extract: vi.fn(async () => ({
      title: payload.title ?? "",
      description: null,
      servings: null,
      ingredients: payload.ingredients ?? [],
      steps: payload.steps ?? [],
    })),
  };
}

function context(env: Record<string, unknown> | null = { OPENAI_API_KEY: "k" }): AppLoadContext {
  return { cloudflare: { env, ctx: undefined } } as unknown as AppLoadContext;
}

function request(ip?: string): Request {
  const headers = new Headers();
  if (ip) headers.set("CF-Connecting-IP", ip);
  return new Request("https://spoonjoy.app/recipes/new", { method: "POST", headers });
}

async function makeChef() {
  return createUser(
    db,
    `sess-import-${faker.string.alphanumeric(8).toLowerCase()}@example.com`,
    `sess_import_${faker.string.alphanumeric(8).toLowerCase()}`,
    "test-password-1234",
  );
}

describe("parseSessionImportForm", () => {
  it("accepts a link with an import id and normalises it", () => {
    expect(parseSessionImportForm(form({ importKind: "link", importId: IMPORT_ID, url: "  https://Example.com/pasta  " }))).toEqual({
      ok: true,
      input: { kind: "link", importId: IMPORT_ID, url: "https://example.com/pasta" },
    });
  });

  it("treats a missing kind as a link and gives a form sent before the page loaded its own id", () => {
    const parsed = parseSessionImportForm(form({ url: "http://example.com/a" }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.input.kind).toBe("link");
    expect(parsed.input.importId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects an import id that is not a UUID", () => {
    expect(parseSessionImportForm(form({ importKind: "link", importId: "../x", url: "https://example.com" }))).toEqual({
      ok: false,
      kind: "link",
      message: IMPORT_MESSAGES.failed,
    });
  });

  it.each([
    ["", IMPORT_MESSAGES.linkMissing],
    ["   ", IMPORT_MESSAGES.linkMissing],
    ["not a url", IMPORT_MESSAGES.linkInvalid],
    ["ftp://example.com/r", IMPORT_MESSAGES.linkInvalid],
    ["javascript:alert(1)", IMPORT_MESSAGES.linkInvalid],
    [`https://example.com/${"a".repeat(IMPORT_URL_MAX_LENGTH)}`, IMPORT_MESSAGES.linkTooLong],
  ])("rejects the link %j", (url, message) => {
    expect(parseSessionImportForm(form({ importKind: "link", importId: IMPORT_ID, url }))).toEqual({ ok: false, kind: "link", message });
  });

  it("rejects a link field that is missing entirely", () => {
    expect(parseSessionImportForm(form({ importKind: "link", importId: IMPORT_ID }))).toEqual({
      ok: false,
      kind: "link",
      message: IMPORT_MESSAGES.linkMissing,
    });
  });

  it("accepts pasted text as it was typed", () => {
    expect(parseSessionImportForm(form({ importKind: "text", importId: IMPORT_ID, text: " Toast\nbread\nToast it " }))).toEqual({
      ok: true,
      input: { kind: "text", importId: IMPORT_ID, text: " Toast\nbread\nToast it " },
    });
  });

  it.each([
    [undefined, IMPORT_MESSAGES.textMissing],
    ["  \n ", IMPORT_MESSAGES.textMissing],
    ["x".repeat(IMPORT_TEXT_MAX_LENGTH + 1), IMPORT_MESSAGES.textTooLong],
  ])("rejects pasted text %#", (text, message) => {
    const fields: Record<string, string> = { importKind: "text", importId: IMPORT_ID };
    if (text !== undefined) fields.text = text;
    expect(parseSessionImportForm(form(fields))).toEqual({ ok: false, kind: "text", message });
  });
});

describe("parseSessionImportForm — photos", () => {
  it("accepts a photo of the recipe", () => {
    const photo = photoFile();
    const parsed = parseSessionImportForm(form({ importKind: "photo", importId: IMPORT_ID, photo }));
    expect(parsed).toEqual({ ok: true, input: { kind: "photo", importId: IMPORT_ID, photo: expect.any(Blob) } });
    if (parsed.ok) expect(parsed.input.photo!.type).toBe("image/jpeg");
  });

  it.each([
    ["no photo", undefined, IMPORT_MESSAGES.photoMissing],
    ["a text field instead of a file", "card.jpg", IMPORT_MESSAGES.photoMissing],
    ["an empty file", photoFile("image/jpeg", new Uint8Array()), IMPORT_MESSAGES.photoMissing],
    ["a HEIC photo", photoFile("image/heic"), IMPORT_MESSAGES.photoType],
    ["a PDF", photoFile("application/pdf"), IMPORT_MESSAGES.photoType],
    ["a photo over the size limit", photoFile("image/png", new Uint8Array(RECIPE_PHOTO_MAX_BYTES + 1)), IMPORT_MESSAGES.photoTooLarge],
  ])("rejects %s", (_name, photo, message) => {
    const fields: Record<string, string | Blob> = { importKind: "photo", importId: IMPORT_ID };
    if (photo !== undefined) fields.photo = photo;
    expect(parseSessionImportForm(form(fields))).toEqual({ ok: false, kind: "photo", message });
  });

  it("names the size limit in megabytes", () => {
    expect(IMPORT_MESSAGES.photoTooLarge).toBe("That photo is over 10 MB. Try a smaller one, or a screenshot of it.");
  });
});

describe("importRecipeForSession", () => {
  let chefId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    chefId = (await makeChef()).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  function args(input: Omit<SessionImportInput, "importId"> & { importId?: string }, overrides: Partial<SessionImportArgs> = {}): SessionImportArgs {
    return {
      db,
      userId: chefId,
      input: { importId: IMPORT_ID, ...input },
      request: request(),
      context: context(),
      ...overrides,
    };
  }

  it("imports a recipe page through the shared pipeline, under the form's id, and spends one import", async () => {
    const fixture = await readFile(path.resolve(process.cwd(), "test/fixtures/recipe-import/nyt-style-jsonld.html"), "utf-8");
    const fetchImpl = vi.fn(async () => htmlResponse(fixture)) as unknown as typeof fetch;

    const outcome = await importRecipeForSession(args(
      { kind: "link", url: "https://example.com/r" },
      { pipeline: { fetchImpl, ingredientParser: ingredientParser() } },
    ));

    expect(outcome).toEqual({ ok: true, recipeId: sessionImportRecipeId(IMPORT_ID) });
    const recipe = await db.recipe.findUniqueOrThrow({
      where: { id: sessionImportRecipeId(IMPORT_ID) },
      include: { steps: { include: { ingredients: true } } },
    });
    expect(recipe.chefId).toBe(chefId);
    expect(recipe.sourceUrl).toBe("https://example.com/r");
    expect(recipe.steps.length).toBeGreaterThan(0);
    expect(recipe.steps.flatMap((step) => step.ingredients).length).toBeGreaterThan(0);
    const ledger = await db.imageGenLedger.findFirstOrThrow({ where: { userId: chefId, kind: "import" } });
    expect(ledger.count).toBe(1);
  });

  it("imports pasted text with the model", async () => {
    const runner = llm({ title: "Buttered Toast", ingredients: ["1 slice bread"], steps: ["Toast the bread."] });
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "Buttered toast. 1 slice bread. Toast the bread." },
      { pipeline: { llmRunner: runner, ingredientParser: ingredientParser() } },
    ));
    expect(outcome).toEqual({ ok: true, recipeId: sessionImportRecipeId(IMPORT_ID) });
    expect(runner.extract).toHaveBeenCalledWith("Buttered toast. 1 slice bread. Toast the bread.");
    const recipe = await db.recipe.findUniqueOrThrow({ where: { id: sessionImportRecipeId(IMPORT_ID) } });
    expect(recipe.title).toBe("Buttered Toast");
    expect(recipe.sourceUrl).toBeNull();
  });

  it("opens the recipe a first submit of the same form wrote, without importing again", async () => {
    await db.recipe.create({ data: { id: sessionImportRecipeId(IMPORT_ID), title: "Already here", chefId } });
    const runner = llm({ title: "Second" });
    const outcome = await importRecipeForSession(args({ kind: "text", text: "x" }, { pipeline: { llmRunner: runner } }));
    expect(outcome).toEqual({ ok: true, recipeId: sessionImportRecipeId(IMPORT_ID) });
    expect(runner.extract).not.toHaveBeenCalled();
    expect(await db.imageGenLedger.count()).toBe(0);
  });

  it("does not open another chef's recipe that happens to carry the id", async () => {
    const other = await makeChef();
    await db.recipe.create({ data: { id: sessionImportRecipeId(IMPORT_ID), title: "Theirs", chefId: other.id } });
    const outcome = await importRecipeForSession(args({ kind: "text", text: "x" }, { context: context({}) }));
    expect(outcome).toEqual({ ok: false, kind: "text", message: IMPORT_MESSAGES.unavailable });
  });

  it("points at the recipe the cook already imported from the same link, without spending an import", async () => {
    const existing = await db.recipe.create({ data: { title: "Grandma's Pasta", chefId, sourceUrl: "https://example.com/r" } });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const outcome = await importRecipeForSession(args({ kind: "link", url: "https://example.com/r" }, { pipeline: { fetchImpl } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "link",
      message: "You already brought this one in as “Grandma's Pasta”.",
      existingRecipe: { id: existing.id, title: "Grandma's Pasta" },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("ignores a deleted earlier import of the same link", async () => {
    await db.recipe.create({ data: { title: "Old", chefId, sourceUrl: "https://example.com/r", deletedAt: new Date() } });
    const outcome = await importRecipeForSession(args({ kind: "link", url: "https://example.com/r" }, {
      pipeline: { fetchImpl: vi.fn(async () => htmlResponse("<html><body>No food here</body></html>")) as unknown as typeof fetch, llmRunner: llm({ title: "" }) },
    }));
    expect(outcome).toEqual({ ok: false, kind: "link", message: "Spoonjoy found no recipe on that page. Paste the recipe text instead." });
  });

  it("says the recipe needs AI when the server has no model key, like the API does", async () => {
    for (const noAi of [context(null), context({ OPENAI_API_KEY: " " }), {} as AppLoadContext]) {
      expect(await importRecipeForSession(args({ kind: "text", text: "toast" }, { context: noAi }))).toEqual({
        ok: false,
        kind: "text",
        message: IMPORT_MESSAGES.unavailable,
      });
    }
  });

  it("offers other photo types when the server's AI can't read this one", async () => {
    const outcome = await importRecipeForSession(args(
      { kind: "photo", photo: photoFile("image/gif") },
      { context: context({ GEMINI_API_KEY: "k" }) },
    ));
    expect(outcome).toEqual({
      ok: false,
      kind: "photo",
      message: "The AI on this server can't read that kind of photo. Try a JPEG, PNG or WebP photo, or paste the recipe instead.",
    });
  });

  it("applies the API's per-IP limiter", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "x" },
      { request: request("203.0.113.9"), context: context({ OPENAI_API_KEY: "k", API_IP_RATE_LIMITER: { limit } }) },
    ));
    expect(outcome).toEqual({ ok: false, kind: "text", message: IMPORT_MESSAGES.busy });
    expect(limit).toHaveBeenCalledWith({ key: "ip:203.0.113.9" });
  });

  it("stops at the daily import quota", async () => {
    await db.imageGenLedger.create({
      data: { userId: chefId, kind: "import", bucketStart: startOfUtcDay(new Date()), count: IMPORT_DAILY_CAP },
    });
    const runner = llm({ title: "Toast" });
    const outcome = await importRecipeForSession(args({ kind: "text", text: "toast" }, { pipeline: { llmRunner: runner } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "text",
      message: `You've brought in ${IMPORT_DAILY_CAP} recipes today, the daily limit. You can import more tomorrow, or write this one below.`,
    });
    expect(runner.extract).not.toHaveBeenCalled();
  });

  it("refuses private addresses through the pipeline's fetch guard", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const outcome = await importRecipeForSession(args({ kind: "link", url: "http://127.0.0.1/admin" }, { pipeline: { fetchImpl } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "link",
      message: "Spoonjoy can only read public web pages. Check the link, or paste the recipe instead.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("explains a text with no recipe in it", async () => {
    const outcome = await importRecipeForSession(args({ kind: "text", text: "hello" }, { pipeline: { llmRunner: llm({ title: " " }) } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "text",
      message: "Spoonjoy found no recipe in that text. Include the ingredients and the steps.",
    });
  });

  it("explains a page with no recipe on it", async () => {
    const fetchImpl = vi.fn(async () => htmlResponse("<html><body>No food here</body></html>")) as unknown as typeof fetch;
    const outcome = await importRecipeForSession(args(
      { kind: "link", url: "https://example.com/blog" },
      { pipeline: { fetchImpl, llmRunner: llm({ title: "" }) } },
    ));
    expect(outcome).toEqual({ ok: false, kind: "link", message: "Spoonjoy found no recipe on that page. Paste the recipe text instead." });
  });

  it("explains a model outage", async () => {
    const runner: RecipeLlmRunner = { extract: vi.fn(async () => { throw new RecipeLlmError("boom"); }) };
    const outcome = await importRecipeForSession(args({ kind: "text", text: "toast" }, { pipeline: { llmRunner: runner } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "text",
      message: "This recipe needs AI to read it, and the AI service gave no usable answer. Try again in a few minutes, or write the recipe below.",
    });
  });

  it("names the key, and prints none of it, when the AI service refused the key", async () => {
    const refusal = Object.assign(new Error("Incorrect API key provided: made-up-key"), { status: 401 });
    const refuse = vi.fn(async () => { throw new RecipeLlmError("OpenAI rejected the API key (authentication)", refusal); });
    const outcomes = [
      await importRecipeForSession(args({ kind: "text", text: "toast" }, { pipeline: { llmRunner: { extract: refuse } } })),
      await importRecipeForSession(args({ kind: "photo", photo: photoFile() }, { pipeline: { llmRunner: { extract: vi.fn(), extractFromPhoto: refuse } } })),
    ];
    expect(outcomes).toEqual([
      { ok: false, kind: "text", message: expect.stringContaining("rejected this server's OPENAI_API_KEY") },
      { ok: false, kind: "photo", message: expect.stringContaining("rejected this server's OPENAI_API_KEY") },
    ]);
    expect(JSON.stringify(outcomes)).not.toContain("made-up-key");
  });

  it("imports a photo with the vision model and spends one photo import, not a text one", async () => {
    const runner = photoLlm({ title: "Nana's Scones", ingredients: ["2 cups flour", "1 egg"], steps: ["Rub the flour and butter.", "Beat in the egg."] });
    const outcome = await importRecipeForSession(args(
      { kind: "photo", photo: photoFile() },
      { pipeline: { llmRunner: runner, ingredientParser: ingredientParser() } },
    ));
    expect(outcome).toEqual({ ok: true, recipeId: sessionImportRecipeId(IMPORT_ID) });
    expect(runner.extractFromPhoto).toHaveBeenCalledWith({
      dataUrl: `data:image/jpeg;base64,${Buffer.from(PHOTO_BYTES).toString("base64")}`,
    });
    expect(runner.extract).not.toHaveBeenCalled();
    const recipe = await db.recipe.findUniqueOrThrow({
      where: { id: sessionImportRecipeId(IMPORT_ID) },
      include: { steps: { include: { ingredients: { include: { ingredientRef: true } } }, orderBy: { stepNum: "asc" } } },
    });
    expect(recipe).toMatchObject({ title: "Nana's Scones", sourceUrl: null, chefId });
    expect(recipe.steps.map((step) => step.ingredients.map((i) => i.ingredientRef.name))).toEqual([["2 cups flour"], ["1 egg"]]);
    const ledger = await db.imageGenLedger.findMany({ where: { userId: chefId } });
    expect(ledger.map((row) => [row.kind, row.count])).toEqual([["import-photo", 1]]);
  });

  it("says a photo needs AI when the server has no model key, and doesn't count it", async () => {
    const outcome = await importRecipeForSession(args({ kind: "photo", photo: photoFile() }, { context: context({}) }));
    expect(outcome).toEqual({ ok: false, kind: "photo", message: IMPORT_MESSAGES.unavailable });
    expect(await db.imageGenLedger.count({ where: { userId: chefId } })).toBe(0);
  });

  it("stops at the daily photo limit", async () => {
    await db.imageGenLedger.create({
      data: { userId: chefId, kind: "import-photo", bucketStart: startOfUtcDay(new Date()), count: PHOTO_IMPORT_DAILY_CAP },
    });
    const runner = photoLlm({ title: "Toast" });
    const outcome = await importRecipeForSession(args({ kind: "photo", photo: photoFile() }, { pipeline: { llmRunner: runner } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "photo",
      message: `You've read ${PHOTO_IMPORT_DAILY_CAP} recipe photos today, the daily limit. Paste the recipe instead, or try the photo tomorrow.`,
    });
    expect(runner.extractFromPhoto).not.toHaveBeenCalled();
  });

  it("explains a photo with no recipe in it", async () => {
    const outcome = await importRecipeForSession(args({ kind: "photo", photo: photoFile() }, { pipeline: { llmRunner: photoLlm({ title: "" }) } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "photo",
      message: "Spoonjoy found no recipe in that photo. Try a sharper photo with the whole recipe in it, or paste the recipe instead.",
    });
  });

  it("explains that photo reading is down when the model can't read photos", async () => {
    const outcome = await importRecipeForSession(args({ kind: "photo", photo: photoFile() }, { pipeline: { llmRunner: llm({ title: "Toast" }) } }));
    expect(outcome).toEqual({
      ok: false,
      kind: "photo",
      message: "This recipe needs AI to read it, and the AI service gave no usable answer. Try again in a few minutes, or write the recipe below.",
    });
  });

  it("opens the recipe when the write throws after it landed", async () => {
    const parser = vi.fn(async () => {
      await db.recipe.create({ data: { id: sessionImportRecipeId(IMPORT_ID), title: "Raced", chefId } });
      throw new Error("write reported late");
    });
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "toast" },
      { pipeline: { llmRunner: llm({ title: "Toast", ingredients: ["bread"], steps: ["Toast."] }), ingredientParser: parser } },
    ));
    expect(outcome).toEqual({ ok: true, recipeId: sessionImportRecipeId(IMPORT_ID) });
  });

  it("captures an unexpected failure and answers in plain words", async () => {
    const capture = vi.spyOn(analytics, "captureException").mockRejectedValue(new Error("posthog down"));
    const parser = vi.fn(async () => { throw new Error("parser exploded"); });
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "toast" },
      {
        context: context({ OPENAI_API_KEY: "k", POSTHOG_API_KEY: "phc_test" }),
        pipeline: { llmRunner: llm({ title: "Toast", ingredients: ["bread"], steps: ["Toast."] }), ingredientParser: parser },
      },
    ));
    expect(outcome).toEqual({ ok: false, kind: "text", message: IMPORT_MESSAGES.failed });
    expect(capture).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ distinctId: chefId, extras: { feature: "recipe_import_web", importKind: "text" } }),
    );
  });

  it("answers a failure plainly when the landed-check itself fails", async () => {
    const realFindFirst = db.recipe.findFirst.bind(db.recipe);
    let ownLookups = 0;
    vi.spyOn(db.recipe, "findFirst").mockImplementation(((query: { where?: { id?: string } }) => {
      if (query?.where?.id === sessionImportRecipeId(IMPORT_ID) && ++ownLookups === 2) {
        return Promise.reject(new Error("d1 unavailable"));
      }
      return realFindFirst(query as never);
    }) as never);
    const parser = vi.fn(async () => { throw new Error("parser exploded"); });
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "toast" },
      { pipeline: { llmRunner: llm({ title: "Toast", ingredients: ["bread"], steps: ["Toast."] }), ingredientParser: parser } },
    ));
    expect(outcome).toEqual({ ok: false, kind: "text", message: IMPORT_MESSAGES.failed });
  });

  it("passes the platform's waitUntil to the pipeline", async () => {
    const waitUntil = vi.fn();
    const ctx = { cloudflare: { env: { OPENAI_API_KEY: "k" }, ctx: { waitUntil } } } as unknown as AppLoadContext;
    const outcome = await importRecipeForSession(args(
      { kind: "text", text: "toast" },
      { context: ctx, pipeline: { llmRunner: llm({ title: "Toast", steps: ["Toast."] }), ingredientParser: ingredientParser() } },
    ));
    expect(outcome.ok).toBe(true);
  });
});
