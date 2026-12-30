import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import {
  ImportAiKeyRejectedError,
  ImportAiNotConfiguredError,
  importRecipeFromSource,
  type NativeRecipeImportSource,
} from "~/lib/recipe-import.server";
import { cleanupDatabase } from "../helpers/cleanup";

const GEMINI = { GEMINI_API_KEY: "made-up-gemini-key" };
const SOUP = {
  title: "Leek Soup",
  description: null,
  servings: "4",
  ingredients: ["2 cups leeks", "1 cup cream"],
  steps: ["Soften the leeks.", "Stir in the cream."],
};
const PHOTO: NativeRecipeImportSource = { type: "photo", photo: new Uint8Array([1, 2, 3]), contentType: "image/png" };
const TEXT: NativeRecipeImportSource = { type: "text", text: "Leek Soup\n2 cups leeks\nSoften the leeks." };

const geminiAnswer = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
// What Google answered a made-up key on 30 December 2026.
const keyRefused = () => Response.json({
  error: {
    code: 400,
    message: "API key not valid. Please pass a valid API key.",
    status: "INVALID_ARGUMENT",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }],
  },
}, { status: 400 });

describe("which AI a recipe import needs", () => {
  let chefId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    const name = `import_ai_${faker.string.alphanumeric(8).toLowerCase()}`;
    chefId = (await createUser(db, `${name}@example.com`, name, "test-password-1234")).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  const run = (source: NativeRecipeImportSource, env: Record<string, string>, fetchImpl?: typeof fetch) =>
    importRecipeFromSource({ chefId, source }, { db, env, fetchImpl });

  async function pageFetch(fixture: string): Promise<typeof fetch> {
    const html = await readFile(path.resolve("test/fixtures/recipe-import", fixture), "utf-8");
    return async () => new Response(html, { headers: { "content-type": "text/html" } });
  }

  const LINK: NativeRecipeImportSource = { type: "url", url: "https://example.com/r" };

  it.each<[string, Record<string, string>]>([
    ["only a Gemini key, which Google refuses", GEMINI],
    ["no AI at all", {}],
  ])("imports a page holding the whole recipe on a server with %s", async (_name, env) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => keyRefused());
    const result = await run(LINK, env, await pageFetch("nyt-style-jsonld.html"));
    expect(result.source).toBe("json-ld");
    expect(await db.ingredient.count({ where: { recipeId: result.recipeId! } })).toBe(3);
    expect(await db.recipeStep.count({ where: { recipeId: result.recipeId! } })).toBe(3);
  });

  it("has Gemini read pasted text on a server with only a Gemini key", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => geminiAnswer(JSON.stringify(SOUP)));
    const result = await run(TEXT, GEMINI);
    const recipe = await db.recipe.findUniqueOrThrow({ where: { id: result.recipeId! }, include: { steps: { orderBy: { stepNum: "asc" } } } });
    expect(recipe).toMatchObject({ title: "Leek Soup", servings: "4" });
    expect(recipe.steps.map((step) => step.description)).toEqual(SOUP.steps);
    const [url, init] = network.mock.calls[0]!;
    expect(String(url)).toContain("generativelanguage.googleapis.com");
    expect(JSON.parse(String(init!.body)).contents[0].parts).toEqual([{ text: TEXT.type === "text" && TEXT.text }]);
  });

  it("has Gemini read a recipe photo, with the model the server names", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => geminiAnswer(JSON.stringify(SOUP)));
    const result = await run(PHOTO, { ...GEMINI, GEMINI_TEXT_MODEL: "gemini-chosen" });
    expect(result.recipe.title).toBe("Leek Soup");
    const [url, init] = network.mock.calls[0]!;
    expect(String(url)).toContain("/models/gemini-chosen:");
    expect(JSON.parse(String(init!.body)).contents[0].parts[1]).toEqual({ inlineData: { mimeType: "image/png", data: "AQID" } });
  });

  it("asks OpenAI first when the server has both keys", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }));
    await expect(run(TEXT, { ...GEMINI, OPENAI_API_KEY: "made-up-openai-key" })).rejects.toMatchObject({ keyName: "OPENAI_API_KEY" });
    expect(String(network.mock.calls[0]![0])).toContain("api.openai.com");
  });

  it.each([
    ["GEMINI_API_KEY", "made-up-gemini-key"],
    ["GOOGLE_API_KEY", "made-up-gemini-key"],
    ["GEMINI_API_KEY", "made-up\ngemini-key"],
  ])("names %s, and prints none of it, when the key is no good", async (keyName, key) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => keyRefused());
    const error = await run(TEXT, { [keyName]: key }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ImportAiKeyRejectedError);
    expect(String(error)).toContain(`rejected ${keyName}`);
    expect(JSON.stringify(error) + String(error)).not.toContain("made-up");
  });

  it.each([
    ["is not JSON", "Here is your recipe"],
    ["has no steps", JSON.stringify({ ...SOUP, steps: undefined })],
  ])("explains itself when Gemini's answer %s", async (_name, text) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => geminiAnswer(text));
    await expect(run(TEXT, GEMINI)).rejects.toMatchObject({ code: "llm-failed", message: expect.stringContaining("gave no usable answer") });
    expect(await db.recipe.count({ where: { chefId } })).toBe(0);
  });

  it("turns away a GIF, which Gemini can't read, before it counts as one of the day's photos", async () => {
    await expect(run({ ...PHOTO, contentType: "image/gif" } as NativeRecipeImportSource, GEMINI)).rejects.toMatchObject({ code: "bad-image", status: 415 });
    expect(await db.imageGenLedger.count({ where: { userId: chefId } })).toBe(0);
  });

  it.each<[string, NativeRecipeImportSource]>([
    ["text", TEXT],
    ["a photo", PHOTO],
    ["a video", { type: "video-url", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }],
  ])("says a server with no AI can't read %s, before it counts as one of the day's imports", async (_name, source) => {
    await expect(run(source, {})).rejects.toBeInstanceOf(ImportAiNotConfiguredError);
    expect(await db.imageGenLedger.count({ where: { userId: chefId } })).toBe(0);
  });

  it("says a server with no AI can't read a page whose recipe isn't in its data", async () => {
    await expect(run(LINK, {}, await pageFetch("no-jsonld-rich-html.html"))).rejects.toBeInstanceOf(ImportAiNotConfiguredError);
  });

  const ODD: NativeRecipeImportSource = {
    type: "json-ld",
    jsonLd: { "@type": "Recipe", name: "Odd Soup", recipeIngredient: ["2 cups"], recipeInstructions: "Stir." },
  };

  it("has Gemini read an ingredient line the built-in reader can't", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => geminiAnswer(JSON.stringify({ ingredients: [{ quantity: 2, unit: "cup", ingredientName: "stock" }] })));
    const result = await run(ODD, GEMINI);
    const ingredient = await db.ingredient.findFirstOrThrow({ where: { recipeId: result.recipeId! }, include: { ingredientRef: true } });
    expect(ingredient.ingredientRef.name).toBe("stock");
  });

  it("names the refused Gemini key when an ingredient line needed it", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => keyRefused());
    await expect(run(ODD, GEMINI)).rejects.toMatchObject({ keyName: "GEMINI_API_KEY" });
  });

  it("says a server with no AI can't read ingredient lines the built-in reader can't", async () => {
    await expect(run(ODD, {})).rejects.toBeInstanceOf(ImportAiNotConfiguredError);
    expect(await db.recipe.count({ where: { chefId } })).toBe(0);
  });
});
