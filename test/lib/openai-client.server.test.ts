import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenAIClient, fetchWholeChatAnswer } from "~/lib/openai-client.server";

const constructorOptions = vi.hoisted(() => vi.fn());

vi.mock("openai", () => ({
  default: class MockOpenAI {
    constructor(options: unknown) {
      constructorOptions(options);
    }
  },
}));

describe("createOpenAIClient", () => {
  it("centralizes server-side OpenAI construction for Workers-like runtimes", () => {
    const client = createOpenAIClient({
      apiKey: "sk-test",
      timeout: 1234,
      maxRetries: 0,
    });

    expect(client).toBeInstanceOf(Object);
    expect(constructorOptions).toHaveBeenCalledWith({
      apiKey: "sk-test",
      timeout: 1234,
      maxRetries: 0,
      dangerouslyAllowBrowser: true,
    });
  });
});

describe("fetchWholeChatAnswer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hands on a chat completion it has read to the end", async () => {
    const answer = { choices: [{ message: { content: "{}" } }] };
    const network = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(answer));
    const init = { method: "POST" };
    const response = await fetchWholeChatAnswer("https://ai.example/v1/chat/completions", init);
    expect(network).toHaveBeenCalledWith("https://ai.example/v1/chat/completions", init);
    expect(await response.json()).toEqual(answer);
  });

  it("leaves a refusal's body for the SDK to read", async () => {
    const refusal = new Response("nope", { status: 401 });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(refusal);
    expect(await fetchWholeChatAnswer("https://ai.example")).toBe(refusal);
  });

  it.each(["{oops", "<html></html>", "null", "{}"])("fails on a good status whose body is %s", async (body) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
    await expect(fetchWholeChatAnswer("https://ai.example")).rejects.toThrow();
  });
});
