import { afterEach, describe, expect, it, vi } from "vitest";
import { assertSendableOpenAIKey, createOpenAIClient, fetchWholeChatAnswer } from "~/lib/openai-client.server";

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

  it("hands on a refusal's status, headers and body for the SDK to read", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 429, headers: { "retry-after": "3" } }));
    const response = await fetchWholeChatAnswer("https://ai.example");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(await response.text()).toBe("nope");
  });

  it("keeps a refusal's status when its body breaks off", async () => {
    const body = new ReadableStream({ start: (controller) => controller.error(new TypeError("terminated")) });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 401 }));
    const response = await fetchWholeChatAnswer("https://ai.example");
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
  });

  it.each(["{oops", "<html></html>", "null", "{}", '{"choices":[null]}', '{"choices":[{}]}', '{"choices":[{"message":null}]}'])("fails on a good status whose body is %s", async (body) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
    await expect(fetchWholeChatAnswer("https://ai.example")).rejects.toThrow();
  });
});

describe("assertSendableOpenAIKey", () => {
  it("passes a key made of the characters keys have", () => {
    expect(() => assertSendableOpenAIKey("sk-proj_Made-up.1")).not.toThrow();
  });

  it.each(["sk-made\nup", "sk-made up", "sk-made\u2026up"])("refuses %j as a rejected key, without repeating it", (key) => {
    let refusal: unknown;
    try {
      assertSendableOpenAIKey(key);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({ status: 401, code: "invalid_api_key" });
    expect(String(refusal)).not.toContain("sk-made");
  });
});
