import OpenAI from "openai";

export interface OpenAIClientConfig {
  apiKey: string;
  /** An OpenAI-compatible address; unset is OpenAI's own. */
  baseURL?: string;
  timeout?: number;
  maxRetries?: number;
  /** How the client reaches the network; {@link fetchWholeChatAnswer} for a chat completion. */
  fetch?: typeof fetch;
}

/**
 * The network call for a chat completion, which reads the whole answer before handing it on. The SDK
 * stops its timeout once the headers arrive and reads the body outside its own error handling, so an
 * answer that stalls, breaks off or isn't a completion would hang or look like a fault in our code.
 * Read here, each is a failed connection: the SDK times it, retries it and throws `APIConnectionError`.
 */
export const fetchWholeChatAnswer: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!response.ok) return response;
  const answer: unknown = JSON.parse(await response.text());
  if (!Array.isArray((answer as { choices?: unknown } | null)?.choices)) {
    throw new Error("The AI service's answer was not a chat completion");
  }
  return Response.json(answer, { status: response.status });
};

export function createOpenAIClient(config: OpenAIClientConfig): OpenAI {
  return new OpenAI({
    ...config,
    // Cloudflare Workers and happy-dom are browser-like runtimes to the SDK,
    // but this module is server-only and reads keys from env/Worker bindings.
    dangerouslyAllowBrowser: true,
  });
}
