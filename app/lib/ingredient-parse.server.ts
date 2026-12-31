/**
 * Ingredient parsing with OpenAI structured outputs.
 *
 * This module provides LLM-powered parsing of natural language ingredient text
 * (e.g., "2 cups flour") into structured data (quantity, unit, ingredient name).
 */

import { z } from 'zod'
import { APIConnectionError, APIConnectionTimeoutError, APIError } from 'openai/core/error'
import { assertSendableOpenAIKey, createOpenAIClient, fetchWholeChatAnswer } from '~/lib/openai-client.server'
import { namedAsTyped } from '~/lib/ingredient-text-parser'
import { extractOpenAIErrorFields } from '~/lib/openai-error.server'
import { captureLlmCallFailure, captureLlmCallSucceeded } from '~/lib/llm-telemetry.server'
import {
  DEFAULT_GEMINI_TEXT_MODEL,
  DEFAULT_GEMINI_TEXT_TIMEOUT_MS,
  GeminiTextError,
  geminiGenerateJson,
} from '~/lib/gemini-text.server'
import type { PostHogServerConfig, PostHogServerEnv } from '~/lib/analytics-server'
import { enforceIngredientParseRateLimit, type RateLimiterBinding } from '~/lib/rate-limit.server'

export const DEFAULT_INGREDIENT_PARSE_PROVIDER = 'openai'
export const DEFAULT_INGREDIENT_PARSE_MODEL = 'gpt-4o-mini'
export const DEFAULT_INGREDIENT_PARSE_TIMEOUT_MS = 8_000
export const DEFAULT_INGREDIENT_PARSE_MAX_RETRIES = 1

/**
 * The longest ingredient text sent to an AI model, in characters. About 100 typical ingredient
 * lines, far more than one recipe step (or one imported recipe) needs; longer text is refused
 * before any model call so one request cannot buy an arbitrarily large prompt.
 */
export const MAX_INGREDIENT_PARSE_TEXT_LENGTH = 4_000

/**
 * Output cap for the OpenAI call. One parsed ingredient is roughly 20-30 tokens of JSON, so this
 * fits every ingredient {@link MAX_INGREDIENT_PARSE_TEXT_LENGTH} characters can hold.
 */
export const INGREDIENT_PARSE_MAX_OUTPUT_TOKENS = 4_096

/**
 * Output cap for the Gemini fallback. Gemini 2.5 counts its thinking tokens against
 * `maxOutputTokens`, so this leaves room for them on top of the answer.
 */
export const INGREDIENT_PARSE_GEMINI_MAX_OUTPUT_TOKENS = 8_192

export const INGREDIENT_PARSE_TEXT_TOO_LONG_MESSAGE =
  'This ingredient text is too long to parse. Keep it under 4,000 characters, or add the ingredients in smaller batches.'

export const INGREDIENT_PARSE_RATE_LIMITED_MESSAGE =
  'Too many ingredient parses in a short time. Try again in a minute.'

/** {@link IngredientParseError.code} when the text is over {@link MAX_INGREDIENT_PARSE_TEXT_LENGTH}. */
export const INGREDIENT_PARSE_TEXT_TOO_LONG_CODE = 'ingredient_text_too_long'

/** {@link IngredientParseError.code} when the user's per-minute parse limit is spent. */
export const INGREDIENT_PARSE_RATE_LIMITED_CODE = 'ingredient_parse_rate_limited'

export type IngredientParseProvider = typeof DEFAULT_INGREDIENT_PARSE_PROVIDER

export interface IngredientParserEnv extends PostHogServerEnv {
  OPENAI_API_KEY?: string
  INGREDIENT_PARSE_PROVIDER?: string
  INGREDIENT_PARSE_MODEL?: string
  INGREDIENT_PARSE_TIMEOUT_MS?: string
  INGREDIENT_PARSE_MAX_RETRIES?: string
  GOOGLE_API_KEY?: string
  GEMINI_TEXT_MODEL?: string
  GEMINI_TEXT_TIMEOUT_MS?: string
  /** Per-user throttle on AI parses (`wrangler.json` `ratelimits`). Absent: no throttle. */
  INGREDIENT_PARSE_RATE_LIMITER?: RateLimiterBinding
}

/**
 * Optional telemetry context for {@link parseIngredients}. When supplied (and
 * PostHog is configured), LLM-call failures are captured to PostHog with the
 * preserved OpenAI error code/type/status. Callers without analytics wiring can
 * omit it entirely — capture then no-ops.
 */
export interface IngredientParseTelemetry {
  postHogConfig?: PostHogServerConfig
  fetchImpl?: typeof fetch
  /** The user making the request. It also keys the per-user rate limit; without it there is none. */
  distinctId?: string
}

export interface IngredientParserConfig {
  provider: IngredientParseProvider
  apiKey: string
  model: string
  timeoutMs: number
  maxRetries: number
  googleApiKey: string
  geminiModel: string
  geminiTimeoutMs: number
}

export type IngredientParserConfigInput = string | IngredientParserEnv | undefined

/**
 * Schema for a single parsed ingredient.
 */
export const ParsedIngredientSchema = z.object({
  quantity: z.number().positive(),
  unit: z.string().min(1),
  ingredientName: z.string().min(1),
})

export type ParsedIngredient = z.infer<typeof ParsedIngredientSchema>

/**
 * Schema for the LLM response containing parsed ingredients.
 */
export const ParsedIngredientsResponseSchema = z.object({
  ingredients: z.array(ParsedIngredientSchema),
})

export type ParsedIngredientsResponse = z.infer<typeof ParsedIngredientsResponseSchema>

/**
 * Error thrown when ingredient parsing fails.
 *
 * When the failure originates from OpenAI, the original machine-readable error
 * `code`/`type` and HTTP `status` are preserved (rather than collapsed into the
 * mapped, user-facing message) so out-of-credit (`insufficient_quota`) failures
 * can be told apart from `rate_limit_exceeded` or `model_not_found`.
 */
export class IngredientParseError extends Error {
  readonly code: string | null
  readonly type: string | null
  readonly status: number | null

  constructor(
    message: string,
    public readonly cause?: unknown,
    code?: string
  ) {
    super(message)
    this.name = 'IngredientParseError'
    const fields = extractOpenAIErrorFields(cause)
    this.code = code ?? fields.code
    this.type = fields.type
    this.status = fields.status
  }
}

/**
 * True when parsing was refused by one of our own caps (text too long, or the user's rate limit)
 * rather than by a provider. No model was called, so a non-AI fallback can stand in.
 */
export function isIngredientParseLimitError(error: unknown): error is IngredientParseError {
  return (
    error instanceof IngredientParseError &&
    (error.code === INGREDIENT_PARSE_TEXT_TOO_LONG_CODE ||
      error.code === INGREDIENT_PARSE_RATE_LIMITED_CODE)
  )
}

/** True when the text is over {@link MAX_INGREDIENT_PARSE_TEXT_LENGTH}. */
export function isIngredientParseTextTooLongError(error: unknown): error is IngredientParseError {
  return error instanceof IngredientParseError && error.code === INGREDIENT_PARSE_TEXT_TOO_LONG_CODE
}

/**
 * JSON Schema for OpenAI structured outputs.
 * This defines the expected response format for the LLM.
 */
const INGREDIENT_RESPONSE_JSON_SCHEMA = {
  name: 'ingredient_response',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      ingredients: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            quantity: {
              type: 'number',
              description: 'The numeric quantity of the ingredient (must be positive)',
            },
            unit: {
              type: 'string',
              description:
                'The unit of measurement (e.g., cup, tbsp, tsp, oz, lb, whole, piece, pinch, dash). Use singular form.',
            },
            ingredientName: {
              type: 'string',
              description:
                'The name of the ingredient, including any modifiers or prep notes (e.g., "extra virgin olive oil", "flour, sifted")',
            },
          },
          required: ['quantity', 'unit', 'ingredientName'],
          additionalProperties: false,
        },
      },
    },
    required: ['ingredients'],
    additionalProperties: false,
  },
} as const

/**
 * Gemini structured-output response schema (OpenAPI subset). Mirrors
 * {@link INGREDIENT_RESPONSE_JSON_SCHEMA} so the Gemini fallback is constrained
 * to the same `{ ingredients: [{ quantity, unit, ingredientName }] }` shape.
 */
const GEMINI_INGREDIENT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          quantity: { type: 'number' },
          unit: { type: 'string' },
          ingredientName: { type: 'string' },
        },
        required: ['quantity', 'unit', 'ingredientName'],
      },
    },
  },
  required: ['ingredients'],
} as const

/**
 * System prompt for the ingredient parsing LLM.
 */
const SYSTEM_PROMPT = `You are an expert recipe ingredient parser. Parse natural language ingredient descriptions into structured data.

Rules:
1. Convert fractions to decimals (1/2 → 0.5, 1/4 → 0.25, 3/4 → 0.75, 1 1/2 → 1.5)
2. Convert unicode fractions to decimals (½ → 0.5, ¼ → 0.25, ¾ → 0.75)
3. Use singular unit forms (cups → cup, tablespoons → tbsp, teaspoons → tsp)
4. Standard abbreviations: tbsp, tsp, oz, lb, g, kg, ml, l
5. For countable items without units (e.g., "2 eggs"), use "whole" as the unit
6. For "cloves of garlic", use "clove" as unit and "garlic" as ingredient
7. For "pinch of X" or "dash of X", use quantity=1 with "pinch" or "dash" as unit
8. For ranges like "2-3 cups", use the lower number
9. Ignore approximate words like "about", "approximately"
10. Keep prep notes with the ingredient name (e.g., "flour, sifted", "onion, diced")
11. Keep modifiers with ingredient name (e.g., "extra virgin olive oil", "kosher salt", "dark brown sugar")
12. If input is empty or whitespace-only, return an empty ingredients array
13. Copy the ingredient name from the text word for word, singular or plural as written ("6 granny smith apples" → "granny smith apples")
14. "whole" can be part of the food's name: keep it there ("2 whole wheat tortillas" → 2, "whole", "whole wheat tortillas"; "1 cup whole milk" → 1, "cup", "whole milk"). When it only counts the food, it is just the unit ("1 whole egg" → 1, "whole", "egg")
15. A unit word or a number can be part of the food's name too: keep it there ("1 pound cake" → 1, "whole", "pound cake"; "1 head cheese" → 1, "whole", "head cheese"; "3-bean salad" → 1, "whole", "3-bean salad"; "2% milk" → 1, "whole", "2% milk"). Text with no amount is 1, "whole"

Parse each line or comma-separated ingredient independently.`

function getConfigSource(input: IngredientParserConfigInput): IngredientParserEnv {
  if (typeof input === 'string') {
    return { OPENAI_API_KEY: input }
  }

  return input ?? {}
}

function resolveProvider(provider: string | undefined): IngredientParseProvider {
  const normalized = (provider || DEFAULT_INGREDIENT_PARSE_PROVIDER).trim().toLowerCase()

  if (normalized === DEFAULT_INGREDIENT_PARSE_PROVIDER) {
    return DEFAULT_INGREDIENT_PARSE_PROVIDER
  }

  throw new IngredientParseError(`Unsupported ingredient parser provider: ${provider}`)
}

function resolveNonEmpty(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return trimmed ? trimmed : fallback
}

function resolveInteger(value: string | undefined, fallback: number, minimum: number): number {
  const trimmed = value?.trim()
  if (!trimmed) {
    return fallback
  }

  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    return fallback
  }

  return parsed
}

export function resolveIngredientParserConfig(input?: IngredientParserConfigInput): IngredientParserConfig {
  const source = getConfigSource(input)

  return {
    provider: resolveProvider(source.INGREDIENT_PARSE_PROVIDER),
    apiKey: resolveNonEmpty(source.OPENAI_API_KEY, ''),
    model: resolveNonEmpty(source.INGREDIENT_PARSE_MODEL, DEFAULT_INGREDIENT_PARSE_MODEL),
    timeoutMs: resolveInteger(
      source.INGREDIENT_PARSE_TIMEOUT_MS,
      DEFAULT_INGREDIENT_PARSE_TIMEOUT_MS,
      1
    ),
    maxRetries: resolveInteger(
      source.INGREDIENT_PARSE_MAX_RETRIES,
      DEFAULT_INGREDIENT_PARSE_MAX_RETRIES,
      0
    ),
    googleApiKey: resolveNonEmpty(source.GOOGLE_API_KEY, ''),
    geminiModel: resolveNonEmpty(source.GEMINI_TEXT_MODEL, DEFAULT_GEMINI_TEXT_MODEL),
    geminiTimeoutMs: resolveInteger(
      source.GEMINI_TEXT_TIMEOUT_MS,
      DEFAULT_GEMINI_TEXT_TIMEOUT_MS,
      1
    ),
  }
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return undefined
  }

  const status = (error as { status?: unknown }).status
  return typeof status === 'number' ? status : undefined
}

function mapOpenAIError(error: unknown): IngredientParseError {
  const status = getErrorStatus(error)

  if (status === 401 || status === 403) {
    return new IngredientParseError('OpenAI rejected the API key (authentication)', error)
  }

  if (status === 429) {
    return new IngredientParseError('OpenAI rate limit exceeded', error)
  }

  if (status === 408 || (status !== undefined && status >= 500)) {
    return new IngredientParseError('OpenAI request timeout or temporary service failure', error)
  }

  if (error instanceof APIConnectionTimeoutError) {
    return new IngredientParseError('OpenAI request timeout', error)
  }

  if (error instanceof APIConnectionError) {
    return new IngredientParseError('OpenAI connection dropped before it answered', error)
  }

  if (error instanceof APIError || status !== undefined) {
    return new IngredientParseError('Failed to parse ingredients', error)
  }
  // Not the AI service's doing, so a fault of ours: let it show.
  throw error
}

/**
 * Decide whether a (mapped) OpenAI failure is transient enough to warrant
 * falling through to the Gemini fallback.
 *
 * Retryable: rate limit (429), request timeout (408), and 5xx service failures.
 * NOT retryable: auth failures (401/403) — a bad/absent OpenAI key won't be
 * fixed by re-asking; and parse/refusal/empty/schema/generic errors (which carry
 * no `status`) — those are not provider outages, so the fallback can't help.
 *
 * For transport-level failures the OpenAI SDK reports without an HTTP status
 * (timeouts, dropped connections), we fall back when the mapped message names a
 * known transient transport condition.
 */
export function isRetryableForFallback(error: IngredientParseError): boolean {
  if (error.status !== null) {
    return error.status === 429 || error.status === 408 || error.status >= 500
  }

  const message = error.message.toLowerCase()
  return (
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('connection') ||
    message.includes('network') ||
    /temporary service failure/.test(message)
  )
}

/**
 * Parse natural language ingredient text into structured data using the configured provider.
 *
 * @param text - The ingredient text to parse (e.g., "2 cups flour" or multiple lines)
 * @param configInput - The OpenAI API key string or ingredient parser env/config values
 * @param telemetry - Optional analytics context; when supplied, LLM-call
 *   failures are captured to PostHog with the preserved OpenAI error code.
 * @returns Array of parsed ingredients
 * @throws IngredientParseError if parsing fails, if the text is over
 *   {@link MAX_INGREDIENT_PARSE_TEXT_LENGTH} characters, or if the user's rate limit is spent
 *   (see {@link isIngredientParseLimitError})
 *
 * @example
 * ```typescript
 * const ingredients = await parseIngredients("2 cups flour\n1/2 tsp salt", env)
 * // Returns: [
 * //   { quantity: 2, unit: "cup", ingredientName: "flour" },
 * //   { quantity: 0.5, unit: "tsp", ingredientName: "salt" }
 * // ]
 * ```
 */
export async function parseIngredients(
  text: string,
  configInput?: IngredientParserConfigInput,
  telemetry?: IngredientParseTelemetry
): Promise<ParsedIngredient[]> {
  if (text.length > MAX_INGREDIENT_PARSE_TEXT_LENGTH) {
    throw new IngredientParseError(
      INGREDIENT_PARSE_TEXT_TOO_LONG_MESSAGE,
      undefined,
      INGREDIENT_PARSE_TEXT_TOO_LONG_CODE
    )
  }

  const config = resolveIngredientParserConfig(configInput)

  if (!config.apiKey) {
    throw new IngredientParseError('OpenAI API key is required')
  }

  const env = getConfigSource(configInput)

  if (env.INGREDIENT_PARSE_RATE_LIMITER && telemetry?.distinctId) {
    const rateLimit = await enforceIngredientParseRateLimit(
      env.INGREDIENT_PARSE_RATE_LIMITER,
      telemetry.distinctId,
      telemetry.postHogConfig
    )
    if (!rateLimit.allowed) {
      throw new IngredientParseError(
        INGREDIENT_PARSE_RATE_LIMITED_MESSAGE,
        undefined,
        INGREDIENT_PARSE_RATE_LIMITED_CODE
      )
    }
  }

  const startedAt = Date.now()
  try {
    const ingredients = await parseWithOpenAI(text, config)
    await reportIngredientParseSuccess(env, config, 'openai', Date.now() - startedAt, telemetry)
    return ingredients
  } catch (error) {
    const mapped = error instanceof IngredientParseError ? error : mapOpenAIError(error)

    await reportIngredientParseFailure(env, config, 'openai', mapped, telemetry)

    if (config.googleApiKey && isRetryableForFallback(mapped)) {
      const geminiStartedAt = Date.now()
      try {
        const ingredients = await parseWithGemini(text, config)
        await reportIngredientParseSuccess(
          env,
          config,
          'gemini',
          Date.now() - geminiStartedAt,
          telemetry
        )
        return ingredients
      } catch (geminiError) {
        if (!(geminiError instanceof IngredientParseError) && !(geminiError instanceof GeminiTextError)) {
          throw geminiError
        }
        const geminiMapped =
          geminiError instanceof IngredientParseError
            ? geminiError
            : new IngredientParseError('Gemini fallback threw something other than a parse error', geminiError)

        await reportIngredientParseFailure(env, config, 'gemini', geminiMapped, telemetry)
      }
    }

    throw mapped
  }
}

/**
 * Call the primary provider (OpenAI structured outputs), parse, and validate the
 * response. Throws {@link IngredientParseError} for an empty/refused/malformed
 * response and lets raw provider errors propagate (the caller maps them).
 */
async function parseWithOpenAI(
  text: string,
  config: IngredientParserConfig
): Promise<ParsedIngredient[]> {
  assertSendableOpenAIKey(config.apiKey)
  const openai = createOpenAIClient({
    apiKey: config.apiKey,
    timeout: config.timeoutMs,
    maxRetries: config.maxRetries,
    fetch: fetchWholeChatAnswer,
  })

  const response = await openai.chat.completions.create({
    model: config.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: text },
    ],
    max_completion_tokens: INGREDIENT_PARSE_MAX_OUTPUT_TOKENS,
    response_format: {
      type: 'json_schema',
      json_schema: INGREDIENT_RESPONSE_JSON_SCHEMA,
    },
  })

  const choice = response.choices[0]
  if (!choice) {
    throw new IngredientParseError('No response from OpenAI API')
  }

  const refusal = choice.message.refusal
  if (refusal) {
    throw new IngredientParseError('OpenAI refused to parse this ingredient text')
  }

  if (choice.finish_reason === 'length') {
    throw new IngredientParseError('OpenAI response was cut off at the output token limit')
  }

  const content = choice.message.content
  if (!content) {
    throw new IngredientParseError('Empty response content from OpenAI API')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (jsonError) {
    throw new IngredientParseError('Invalid JSON in OpenAI response', jsonError)
  }

  const result = ParsedIngredientsResponseSchema.safeParse(parsed)
  if (!result.success) {
    throw new IngredientParseError(
      `Response does not match expected schema: ${result.error.message}`,
      result.error
    )
  }

  return namedAsTyped(result.data.ingredients, text)
}

/**
 * Call the Gemini fallback provider, parse, and validate the response against
 * the same {@link ParsedIngredientsResponseSchema} as the primary path. Throws
 * {@link IngredientParseError} on invalid JSON or a schema mismatch; the raw
 * {@link import('~/lib/gemini-text.server').GeminiTextError} for transport /
 * API / empty-content failures propagates to the caller.
 */
async function parseWithGemini(
  text: string,
  config: IngredientParserConfig
): Promise<ParsedIngredient[]> {
  const raw = await geminiGenerateJson({
    config: {
      apiKey: config.googleApiKey,
      model: config.geminiModel,
      timeoutMs: config.geminiTimeoutMs,
    },
    systemPrompt: SYSTEM_PROMPT,
    userText: text,
    responseSchema: GEMINI_INGREDIENT_RESPONSE_SCHEMA,
    maxOutputTokens: INGREDIENT_PARSE_GEMINI_MAX_OUTPUT_TOKENS,
  })

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (jsonError) {
    throw new IngredientParseError('Invalid JSON in Gemini response', jsonError)
  }

  const result = ParsedIngredientsResponseSchema.safeParse(parsed)
  if (!result.success) {
    throw new IngredientParseError(
      'Gemini response does not match expected schema',
      result.error
    )
  }

  return namedAsTyped(result.data.ingredients, text)
}

/**
 * Capture a successful ingredient-parse LLM call to PostHog with privacy-safe
 * metadata only (operation/provider/model/durationMs — never the parsed text or
 * response). Never throws — telemetry must not turn a successful parse into a
 * failure.
 */
async function reportIngredientParseSuccess(
  env: IngredientParserEnv,
  config: IngredientParserConfig,
  provider: string,
  durationMs: number,
  telemetry: IngredientParseTelemetry | undefined
): Promise<void> {
  await captureLlmCallSucceeded({
    env,
    postHogConfig: telemetry?.postHogConfig,
    fetchImpl: telemetry?.fetchImpl,
    distinctId: telemetry?.distinctId,
    operation: 'ingredient_parse',
    provider,
    model: provider === 'gemini' ? config.geminiModel : config.model,
    durationMs,
  })
}

/**
 * Capture an ingredient-parse failure to PostHog with the preserved OpenAI
 * error code/type/status. Never throws — telemetry must not mask the original
 * parse failure (which is re-thrown by the caller).
 */
async function reportIngredientParseFailure(
  env: IngredientParserEnv,
  config: IngredientParserConfig,
  provider: string,
  error: IngredientParseError,
  telemetry: IngredientParseTelemetry | undefined
): Promise<void> {
  await captureLlmCallFailure({
    env,
    postHogConfig: telemetry?.postHogConfig,
    fetchImpl: telemetry?.fetchImpl,
    distinctId: telemetry?.distinctId,
    operation: 'ingredient_parse',
    provider,
    model: provider === 'gemini' ? config.geminiModel : config.model,
    errorCode: error.code,
    errorType: error.type,
    errorStatus: error.status,
    errorMessage: error.message,
  })
}
