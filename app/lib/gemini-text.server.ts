/**
 * Gemini structured-JSON completion: the fallback for ingredient parsing when the
 * primary provider (OpenAI) is unavailable, and the reader for recipe imports on
 * a server set to Gemini.
 *
 * Calls Google's `generativelanguage` `:generateContent` endpoint with a JSON
 * `responseSchema`, so the model is constrained to emit schema-shaped JSON. The
 * caller still validates the parsed result against its own (Zod) schema — this
 * adapter only guarantees "a JSON string came back", never that its contents are
 * correct — so a malformed/empty Gemini response surfaces as a thrown
 * {@link GeminiTextError} and the caller can fall through to its primary error.
 *
 * `GOOGLE_API_KEY` already exists as a Worker secret (used by image generation).
 */

const GENERATIVELANGUAGE_MODELS_URL =
  "https://generativelanguage.googleapis.com/v1beta/models";

/** Default Gemini text model. Overridable via `GEMINI_TEXT_MODEL`. */
export const DEFAULT_GEMINI_TEXT_MODEL = "gemini-2.5-flash";

/** The `code` of a refused key. Google answers one with a plain 400, so the status alone can't tell. */
export const GEMINI_KEY_REFUSED = "API_KEY_INVALID";

/** Default per-call timeout for the Gemini text fallback. */
export const DEFAULT_GEMINI_TEXT_TIMEOUT_MS = 8_000;

export interface GeminiTextConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/**
 * Error from the Gemini text API. Preserves the HTTP `status` and Google error
 * `code` so callers can classify/telemeter it like other LLM-call failures.
 */
export class GeminiTextError extends Error {
  readonly status: number | null;
  readonly code: string | null;

  constructor(
    message: string,
    options?: { status?: number | null; code?: string | null; cause?: unknown },
  ) {
    super(message);
    this.name = "GeminiTextError";
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/** Gemini's answer as we hope to find it. It comes off the network, so any part may be missing, null or another type. */
type GeminiGenerateContentResponse = {
  candidates?: Array<{ content?: { parts?: unknown } | null } | null> | null;
} | null;

/** Concatenate all text parts of the first candidate; an answer of another shape has no text. */
function extractText(response: GeminiGenerateContentResponse): string {
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part: { text?: unknown } | null) => (typeof part?.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

/** Turn a non-2xx Gemini response into a {@link GeminiTextError}. */
function geminiTextApiError(response: Response, body: string): GeminiTextError {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = null;
  }
  const googleError =
    typeof payload === "object" && payload !== null && "error" in payload
      ? (payload as { error?: { message?: string; status?: string; details?: unknown } }).error
      : undefined;
  const details = Array.isArray(googleError?.details) ? googleError.details as Array<{ reason?: unknown } | null> : [];
  const keyRefused = details.some((detail) => detail?.reason === GEMINI_KEY_REFUSED);
  const message = googleError?.message ?? response.statusText;
  return new GeminiTextError(
    `Gemini text generation failed with status ${response.status}: ${message}`,
    { status: response.status, code: keyRefused ? GEMINI_KEY_REFUSED : googleError?.status ?? String(response.status) },
  );
}

/**
 * Generate a JSON completion from Gemini, constrained to `responseSchema`.
 * Returns the raw JSON text (the caller parses + validates it). Throws
 * {@link GeminiTextError} on timeout, transport failure, a non-2xx response, a
 * non-JSON body, or empty content.
 */
export async function geminiGenerateJson(input: {
  config: GeminiTextConfig;
  systemPrompt: string;
  userText: string;
  /** A picture to read along with the text; `data` is base64. */
  image?: { mimeType: string; data: string };
  responseSchema: unknown;
  /** Caps the answer's length (thinking tokens included on Gemini 2.5). Unset: the model default. */
  maxOutputTokens?: number;
}): Promise<string> {
  const { config, systemPrompt, userText, image, responseSchema, maxOutputTokens } = input;
  // The network call's own error for a key that can't go in a header repeats the key.
  if (!/^[\x21-\x7e]+$/.test(config.apiKey)) {
    throw new GeminiTextError("The Gemini key holds a character no key has, such as a line break", { code: GEMINI_KEY_REFUSED });
  }
  const fetchImpl = config.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  let response: Response;
  let body: string;
  try {
    response = await fetchImpl(
      `${GENERATIVELANGUAGE_MODELS_URL}/${encodeURIComponent(config.model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": config.apiKey,
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userText }, ...(image ? [{ inlineData: image }] : [])] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema,
            ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
          },
        }),
        signal: controller.signal,
      },
    );
    // Read under the same timer, so an answer that starts and never ends times out too.
    // An error answer keeps its status without its body.
    body = response.ok ? await response.text() : await response.text().catch(() => "");
  } catch (cause) {
    const timedOut = controller.signal.aborted;
    throw new GeminiTextError(timedOut ? "Gemini request timed out" : "Gemini request got no answer: the network call threw", {
      code: timedOut ? "timeout" : "network",
      cause,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw geminiTextApiError(response, body);
  }

  let payload: GeminiGenerateContentResponse;
  try {
    payload = JSON.parse(body) as GeminiGenerateContentResponse;
  } catch (cause) {
    throw new GeminiTextError("Gemini returned a non-JSON response", {
      status: response.status,
      cause,
    });
  }

  const text = extractText(payload);
  if (!text) {
    throw new GeminiTextError("Gemini returned empty content", { status: response.status });
  }
  return text;
}
