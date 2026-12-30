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

/** A key that can't go in a header at all, such as one pasted with a line break. Its message never holds the key. */
export class UnsendableOpenAIKeyError extends Error {
  readonly status = 401;
  readonly code = "invalid_api_key";
  constructor() {
    super("OPENAI_API_KEY holds a character no key has, such as a line break");
    this.name = "UnsendableOpenAIKeyError";
  }
}

/** Refuses such a key before the SDK does: its own error is a plain `TypeError` that, on Node, repeats the whole key. */
export function assertSendableOpenAIKey(apiKey: string): void {
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new UnsendableOpenAIKeyError();
}

/** Whether every choice has the message our readers look inside. */
function isChatAnswer(answer: unknown): boolean {
  const choices = (answer as { choices?: unknown } | null)?.choices;
  return Array.isArray(choices) &&
    choices.every((choice) => typeof choice?.message === "object" && choice.message !== null);
}

/**
 * The network call for a chat completion, which reads the whole answer before handing it on. The SDK
 * stops its timeout once the headers arrive and reads the body outside its own error handling, so an
 * answer that stalls, breaks off or isn't a completion would hang or look like a fault in our code.
 * Read here, each is a failed connection: the SDK times it, retries it and throws `APIConnectionError`.
 * An error answer keeps its status even when its body never ends.
 */
export const fetchWholeChatAnswer: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    const { status, statusText, headers } = response;
    return new Response(reason || null, { status, statusText, headers });
  }
  const answer: unknown = JSON.parse(await response.text());
  if (!isChatAnswer(answer)) {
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
