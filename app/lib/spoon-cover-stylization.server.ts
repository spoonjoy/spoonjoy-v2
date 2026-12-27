import type { Prisma, PrismaClient } from "@prisma/client";
import {
  createGeminiImageRunner,
  createOpenAIImageRunner,
  imageJobBudget,
  DEFAULT_GEMINI_IMAGE_MODEL,
  DEFAULT_GEMINI_IMAGE_TIMEOUT_MS,
  ImageProviderAttemptError,
  OPENAI_IMAGE_EDIT_MODELS,
  sanitizeImagePromptAddition,
  stylizeSpoonPhoto,
  type ImageEditAttempt,
  type ImageGenEnv,
  type ImageGenRunner,
  type StylizationResult,
} from "~/lib/image-gen.server";
import { isTestAccount, tryConsumeImageGenQuota } from "~/lib/image-gen-ledger.server";
import { d1Binding, type D1Query, type D1ReadDatabase } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";
import { isD1Unavailable, retryD1Write } from "~/lib/d1-write-retry.server";
import {
  captureImageGenerationException,
  captureImageGenerationProviderFallback,
  captureImageGenerationSkipped,
  type ImageGenerationSkipReason,
  type ImageGenerationSourceType,
} from "~/lib/image-gen-telemetry.server";
import {
  touchNativeSyncCookbooksForRecipeOperation,
  touchNativeSyncRecipeOperation,
} from "~/lib/native-sync-invalidation.server";
import { createOpenAIClient } from "~/lib/openai-client.server";
import {
  createSampleImageRunner,
  SAMPLE_IMAGE_MODEL,
  SAMPLE_IMAGE_PROVIDER,
  usesSampleImages,
} from "~/lib/sample-cover-images.server";
import type { PostHogServerConfig, PostHogServerEnv } from "~/lib/analytics-server";

const STYLIZATION_MODEL = "configured";
const STYLIZATION_PROMPT_VERSION = "spoon-photo-editorial-v1";
const STYLIZATION_STYLE_VERSION = "mendelow-phone-to-editorial-v1";

type ImageGenerationSchedulerEnv = ImageGenEnv & PostHogServerEnv & { DB?: unknown };
type ImageGenRunnerFactory = (env: ImageGenerationSchedulerEnv) => ImageGenRunner | null;
type ImageEditAttemptsFactory = (
  env: ImageGenerationSchedulerEnv,
  fetchImpl?: typeof fetch,
) => ImageEditAttempt[] | null;
type SupportedImageProvider = "openai" | "gemini";

export interface ScheduleSpoonStylizationInput {
  db: PrismaClient;
  userId: string;
  recipeId: string;
  coverId: string;
  parentCoverId?: string | null;
  promptAddition?: string | null;
  rawPhotoUrl: string;
  recipeTitle: string;
  env?: ImageGenerationSchedulerEnv | null;
  bucket?: R2Bucket;
  runner?: ImageGenRunner;
  createRunner?: ImageGenRunnerFactory;
  createImageEditAttempts?: ImageEditAttemptsFactory;
  fetchImpl?: typeof fetch;
  allowLocalImageFallback?: boolean;
  sourceType?: Extract<ImageGenerationSourceType, "chef-upload" | "spoon">;
  activateWhenReady?: boolean;
  suppressAutoActivation?: boolean;
  activationGuard?: {
    activeCoverId: string | null;
    activeCoverVariant: string | null;
    coverMode: string;
  };
  postHogConfig?: PostHogServerConfig;
  analyticsFetchImpl?: typeof fetch;
  now?: () => number;
  /** Overrides the job's provider time limits (IMAGE_JOB_BUDGET_MS, IMAGE_ATTEMPT_TIMEOUT_MS). */
  timeLimits?: { totalMs?: number; attemptTimeoutMs?: number };
  logger?: Pick<Console, "error">;
}

function sourceTypeFor(input: ScheduleSpoonStylizationInput) {
  return input.sourceType ?? "spoon";
}

function hasNonEmptyUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

// A failed stylization leaves a cover usable when it still has its own image. A regeneration's
// cover (a child of the cover it regenerates) only copied that image, so it fails as failed rather
// than leaving a duplicate of its parent in the history.
function failureStatusFor(cover: { id: string; imageUrl: string | null; parentCoverId: string | null }): "ready" | "failed" {
  const isRegeneration = cover.parentCoverId !== null && cover.parentCoverId !== cover.id;
  return hasNonEmptyUrl(cover.imageUrl) && !isRegeneration ? "ready" : "failed";
}

function serializeError(error: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4) return { truncated: true };
  if (!(error instanceof Error)) {
    return { value: String(error) };
  }

  const withDetails = error as Error & {
    cause?: unknown;
    code?: unknown;
    status?: unknown;
    type?: unknown;
    param?: unknown;
    request_id?: unknown;
    requestID?: unknown;
    body?: unknown;
    error?: unknown;
    errors?: unknown;
    provider?: unknown;
    model?: unknown;
    retryable?: unknown;
  };
  const details: Record<string, unknown> = {
    name: error.name,
    message: error.message,
  };

  for (const key of ["code", "status", "type", "param", "request_id", "requestID"] as const) {
    if (withDetails[key] !== undefined) details[key] = withDetails[key];
  }
  for (const key of ["provider", "model", "retryable"] as const) {
    if (withDetails[key] !== undefined) details[key] = withDetails[key];
  }
  if (withDetails.body !== undefined) details.body = withDetails.body;
  if (withDetails.error !== undefined) details.error = withDetails.error;
  if (withDetails.cause !== undefined) details.cause = serializeError(withDetails.cause, depth + 1);
  if (Array.isArray(withDetails.errors)) {
    details.errors = withDetails.errors.map((item) => serializeError(item, depth + 1));
  }
  return details;
}

function trimmed(value: string | undefined): string {
  return value?.trim() ?? "";
}

function positiveInteger(value: string | undefined): number | undefined {
  const parsed = Number(trimmed(value));
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}

function normalizeProvider(value: string): SupportedImageProvider | null {
  const normalized = value.trim().toLowerCase();
  return normalized === "openai" || normalized === "gemini" ? normalized : null;
}

export function resolveImageProviderOrder(
  env: ImageGenerationSchedulerEnv | null | undefined,
): SupportedImageProvider[] {
  const configured = [
    trimmed(env?.IMAGE_PROVIDER_PRIMARY),
    ...trimmed(env?.IMAGE_PROVIDER_FALLBACKS).split(","),
  ].map((value) => value.trim()).filter(Boolean);
  const rawOrder = configured.length > 0 ? configured : ["openai", "gemini"];
  const order: SupportedImageProvider[] = [];
  for (const item of rawOrder) {
    const provider = normalizeProvider(item);
    if (provider && !order.includes(provider)) order.push(provider);
  }
  return order;
}

function createDefaultImageEditAttempts(
  env: ImageGenerationSchedulerEnv,
  fetchImpl?: typeof fetch,
): ImageEditAttempt[] {
  const attempts: ImageEditAttempt[] = [];
  for (const provider of resolveImageProviderOrder(env)) {
    if (provider === "openai") {
      const apiKey = trimmed(env.OPENAI_API_KEY);
      if (!apiKey) continue;
      const runner = createOpenAIImageRunner(createOpenAIClient({ apiKey }) as never);
      for (const model of OPENAI_IMAGE_EDIT_MODELS) {
        attempts.push({ provider, model, runner });
      }
    }
    if (provider === "gemini") {
      const apiKey = trimmed(env.GEMINI_API_KEY) || trimmed(env.GOOGLE_API_KEY);
      if (!apiKey) continue;
      attempts.push({
        provider,
        model: trimmed(env.GEMINI_IMAGE_MODEL) || DEFAULT_GEMINI_IMAGE_MODEL,
        runner: createGeminiImageRunner({
          apiKey,
          fetchImpl,
          timeoutMs: positiveInteger(env.GEMINI_IMAGE_TIMEOUT_MS) ?? DEFAULT_GEMINI_IMAGE_TIMEOUT_MS,
        }),
      });
    }
  }
  return attempts;
}

function resolveProviderAttempts(
  input: ScheduleSpoonStylizationInput,
): { runner: ImageGenRunner } | { imageEditAttempts: ImageEditAttempt[] } | { reason: ImageGenerationSkipReason } {
  if (input.runner) return { runner: input.runner };
  if (!input.env) return { reason: "missing_image_provider_config" };

  if (input.createRunner) {
    const runner = input.createRunner(input.env);
    return runner ? { runner } : { reason: "missing_runner" };
  }

  if (usesSampleImages(input.env)) {
    if (!input.bucket) return { reason: "missing_image_provider_config" };
    return {
      imageEditAttempts: [{
        provider: SAMPLE_IMAGE_PROVIDER,
        model: SAMPLE_IMAGE_MODEL,
        runner: createSampleImageRunner({ bucket: input.bucket, seed: input.recipeId }),
      }],
    };
  }

  const createAttempts = input.createImageEditAttempts ?? createDefaultImageEditAttempts;
  const attempts = createAttempts(input.env, input.fetchImpl) ?? [];
  return attempts.length > 0 ? { imageEditAttempts: attempts } : { reason: "missing_image_provider_config" };
}

async function captureSkipped(
  input: ScheduleSpoonStylizationInput,
  reason: ImageGenerationSkipReason,
): Promise<void> {
  await captureImageGenerationSkipped({
    env: input.env,
    postHogConfig: input.postHogConfig,
    fetchImpl: input.analyticsFetchImpl,
    userId: input.userId,
    recipeId: input.recipeId,
    coverId: input.coverId,
    operation: "cover_stylize",
    sourceType: sourceTypeFor(input),
    quotaKind: "stylization",
    model: "none",
    reason,
  });
}

async function currentCoverForLifecycle(input: ScheduleSpoonStylizationInput) {
  return input.db.recipeCover.findFirst({
    where: { id: input.coverId, recipeId: input.recipeId },
    select: {
      id: true,
      imageUrl: true,
      status: true,
      generationStatus: true,
      archivedAt: true,
      parentCoverId: true,
    },
  });
}

type StylizationCoverFields = {
  status: string;
  generationStatus: string;
  failureReason: string | null;
  stylizedImageUrl?: string;
  generationStartedAt?: Date;
};

// Prisma's `status: { not: "archived" }, archivedAt: null` on the cover.
const UNARCHIVED_COVER = `"id" = ? AND "recipeId" = ? AND "status" <> 'archived' AND "archivedAt" IS NULL`;

function stylizationD1(input: ScheduleSpoonStylizationInput): D1ReadDatabase | null {
  return d1Binding((input.env as { DB?: unknown } | null | undefined)?.DB);
}

/**
 * The cover's lifecycle update and the native-sync touches of its recipe and that recipe's
 * cookbooks, as one D1 batch: all apply or none do. The update only matches a cover that is
 * not archived, and the touches only apply when it did, as the Prisma path touches only
 * after a matching update. Returns the number of covers updated.
 *
 * Every statement sets fixed values (the times are taken once, by the caller), and an activation
 * only matches while the recipe is as it was before this cover became its cover, so after a
 * transient D1 error the batch runs again and ends as one run would; the cover update still
 * matches its cover, so the count it answers is the same. With `keepSucceeded`, a cover whose
 * generation succeeded is left alone.
 */
async function updateStylizationCoverOnD1(
  input: ScheduleSpoonStylizationInput,
  d1: D1ReadDatabase,
  fields: StylizationCoverFields,
  updatedAt: Date,
  activation: D1Query[] = [],
  options: { keepSucceeded?: boolean } = {},
): Promise<number> {
  const columns: Record<string, unknown> = {
    ...(fields.stylizedImageUrl !== undefined ? { stylizedImageUrl: fields.stylizedImageUrl } : {}),
    status: fields.status,
    generationStatus: fields.generationStatus,
    ...(fields.generationStartedAt !== undefined ? { generationStartedAt: d1Timestamp(fields.generationStartedAt) } : {}),
    failureReason: fields.failureReason,
    promptVersion: STYLIZATION_PROMPT_VERSION,
    styleVersion: STYLIZATION_STYLE_VERSION,
    promptAddition: sanitizeImagePromptAddition(input.promptAddition),
    ...(input.parentCoverId !== undefined ? { parentCoverId: input.parentCoverId } : {}),
  };
  const touchedAt = d1Timestamp(updatedAt);
  // The touches below run after the cover update, so with `keepSucceeded` a cover it left alone
  // (still succeeded) touches nothing either, and one it marked failed still matches.
  const coverMatches = `${UNARCHIVED_COVER}${options.keepSucceeded ? ` AND "generationStatus" <> 'succeeded'` : ""}`;
  const coverStillUnarchived = `EXISTS (SELECT 1 FROM "RecipeCover" WHERE ${coverMatches})`;
  const [coverUpdate] = await retryD1Write({ scope: "cover.stylization_update" }, () => d1WriteBatch(d1, [
    [
      `UPDATE "RecipeCover" SET ${Object.keys(columns).map((column) => `"${column}" = ?`).join(", ")}
       WHERE ${coverMatches}`,
      ...Object.values(columns),
      input.coverId,
      input.recipeId,
    ],
    [
      `UPDATE "Recipe" SET "updatedAt" = ? WHERE "id" = ? AND ${coverStillUnarchived}`,
      touchedAt,
      input.recipeId,
      input.coverId,
      input.recipeId,
    ],
    [
      `UPDATE "Cookbook" SET "updatedAt" = ?
       WHERE "id" IN (SELECT "cookbookId" FROM "RecipeInCookbook" WHERE "recipeId" = ?) AND ${coverStillUnarchived}`,
      touchedAt,
      input.recipeId,
      input.coverId,
      input.recipeId,
    ],
    ...activation,
  ]));
  return coverUpdate.changes;
}

/** Updates a cover that is not archived, then touches its recipe and cookbooks if it did. */
async function updateStylizationCover(
  input: ScheduleSpoonStylizationInput,
  fields: StylizationCoverFields,
): Promise<boolean> {
  const updatedAt = new Date();
  const d1 = stylizationD1(input);
  if (d1) return (await updateStylizationCoverOnD1(input, d1, fields, updatedAt)) > 0;

  const promptAddition = sanitizeImagePromptAddition(input.promptAddition);
  const result = await input.db.recipeCover.updateMany({
    where: {
      id: input.coverId,
      recipeId: input.recipeId,
      status: { not: "archived" },
      archivedAt: null,
    },
    data: {
      ...fields,
      promptVersion: STYLIZATION_PROMPT_VERSION,
      styleVersion: STYLIZATION_STYLE_VERSION,
      promptAddition,
      ...(input.parentCoverId !== undefined ? { parentCoverId: input.parentCoverId } : {}),
    },
  });
  if (result.count > 0) {
    await input.db.$transaction([
      touchNativeSyncRecipeOperation(input.db, input.recipeId, updatedAt),
      touchNativeSyncCookbooksForRecipeOperation(input.db, input.recipeId, updatedAt),
    ]);
  }
  return result.count > 0;
}

async function markStylizationProcessing(input: ScheduleSpoonStylizationInput): Promise<boolean> {
  return updateStylizationCover(input, {
    status: "processing",
    generationStatus: "processing",
    generationStartedAt: new Date(),
    failureReason: null,
  });
}

async function markStylizationSucceeded(
  input: ScheduleSpoonStylizationInput,
  stylizedImageUrl: string,
): Promise<boolean> {
  return updateStylizationCover(input, {
    stylizedImageUrl,
    status: "ready",
    generationStatus: "succeeded",
    failureReason: null,
  });
}

async function markStylizationFailed(
  input: ScheduleSpoonStylizationInput,
  failureReason: string,
  options: { force?: boolean; keepSucceeded?: boolean } = {},
): Promise<void> {
  const cover = await currentCoverForLifecycle(input);
  if (!cover || cover.status === "archived" || cover.archivedAt) return;
  const wasRequested = cover.status === "processing" || cover.generationStatus === "processing";
  if (!options.force && !wasRequested) return;
  // The job's error path never undoes a generation that succeeded: its success write may have
  // committed with the answer lost, or something after it may have failed.
  const keepSucceeded = options.keepSucceeded === true;
  if (keepSucceeded && cover.generationStatus === "succeeded") return;

  const fields = { status: failureStatusFor(cover), generationStatus: "failed", failureReason };
  const d1 = stylizationD1(input);
  if (d1) {
    // A cover archived since the read is left alone, as the check above would leave it, and with
    // `keepSucceeded` so is one whose success landed since the read.
    await updateStylizationCoverOnD1(input, d1, fields, new Date(), [], { keepSucceeded });
    return;
  }

  const updatedAt = new Date();
  const promptAddition = sanitizeImagePromptAddition(input.promptAddition);
  // Only while the cover is still unarchived: one archived since the read is left alone.
  const result = await input.db.recipeCover.updateMany({
    where: {
      id: cover.id,
      recipeId: input.recipeId,
      status: { not: "archived" },
      archivedAt: null,
      ...(keepSucceeded ? { generationStatus: { not: "succeeded" } } : {}),
    },
    data: {
      ...fields,
      promptVersion: STYLIZATION_PROMPT_VERSION,
      styleVersion: STYLIZATION_STYLE_VERSION,
      promptAddition,
      ...(input.parentCoverId !== undefined ? { parentCoverId: input.parentCoverId } : {}),
    },
  });
  if (result.count === 0) return;
  await input.db.$transaction([
    touchNativeSyncRecipeOperation(input.db, input.recipeId, updatedAt),
    touchNativeSyncCookbooksForRecipeOperation(input.db, input.recipeId, updatedAt),
  ]);
}

/**
 * The reason stored on a failed cover. It follows `.cause` and, when every provider failed,
 * each attempt in the AggregateError, so the reason names each model and its HTTP status
 * (for example "openai:gpt-image-2 image edit failed (HTTP 401 invalid_api_key): ...").
 */
function failureReasonFor(error: unknown): string {
  if (error instanceof AggregateError) {
    return `${error.message}: ${error.errors.map((attempt) => failureReasonFor(attempt)).join("; ")}`;
  }
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = error instanceof ImageProviderAttemptError ? attemptFailureLabel(error) : rawMessage;
  const cause = typeof error === "object" && error !== null && "cause" in error
    ? (error as { cause?: unknown }).cause
    : undefined;
  if (cause === undefined) return message;

  const causeMessage = failureReasonFor(cause);
  return causeMessage === message || causeMessage === rawMessage ? message : `${message}: ${causeMessage}`;
}

function attemptFailureLabel(error: ImageProviderAttemptError): string {
  const details = [error.status === null ? null : `HTTP ${error.status}`, error.code]
    .filter((detail): detail is string => detail !== null);
  return details.length > 0 ? `${error.message} (${details.join(" ")})` : error.message;
}

function hasActiveVariantUrl(cover: {
  imageUrl: string | null;
  stylizedImageUrl: string | null;
}, variant: string | null): boolean {
  if (variant === "stylized") return hasNonEmptyUrl(cover.stylizedImageUrl);
  if (variant === "image") return hasNonEmptyUrl(cover.imageUrl);
  return hasNonEmptyUrl(cover.stylizedImageUrl) || hasNonEmptyUrl(cover.imageUrl);
}

function hasRealActiveCover(recipe: {
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  activeCover: {
    id: string;
    recipeId: string;
    imageUrl: string | null;
    stylizedImageUrl: string | null;
    sourceType: string;
    status: string;
    archivedAt: Date | null;
  } | null;
}, candidateCoverId: string, recipeId: string): boolean {
  const cover = recipe.activeCover;
  if (!recipe.activeCoverId || recipe.activeCoverId === candidateCoverId) return false;
  if (!cover || cover.id !== recipe.activeCoverId || cover.recipeId !== recipeId) return false;
  if (cover.status !== "ready" || cover.archivedAt) return false;
  if (cover.sourceType === "ai-placeholder") return false;
  return hasActiveVariantUrl(cover, recipe.activeCoverVariant);
}

/**
 * The stylized cover may only become the recipe's cover while it is still this recipe's,
 * ready, unarchived and has its stylized image: one archived after it was marked succeeded
 * must not become the active cover (the recipe would then show none).
 */
function activatableStylizedCover(input: ScheduleSpoonStylizationInput): Prisma.RecipeCoverWhereInput {
  return {
    id: input.coverId,
    status: "ready",
    archivedAt: null,
    AND: [{ stylizedImageUrl: { not: null } }, { stylizedImageUrl: { not: "" } }],
  };
}

const ACTIVATABLE_STYLIZED_COVER_SQL = `EXISTS (SELECT 1 FROM "RecipeCover"
  WHERE "id" = ? AND "recipeId" = ? AND "status" = 'ready' AND "archivedAt" IS NULL
    AND COALESCE("stylizedImageUrl", '') <> '')`;

// SQL for `hasRealActiveCover` on the row being updated: the recipe's active cover (other than
// the candidate) is its own, ready, unarchived, not a placeholder, and has its variant's image.
const HAS_REAL_ACTIVE_COVER_SQL = `("activeCoverId" IS NOT NULL AND "activeCoverId" <> ? AND EXISTS (
  SELECT 1 FROM "RecipeCover" AS "active"
  WHERE "active"."id" = "Recipe"."activeCoverId" AND "active"."recipeId" = "Recipe"."id"
    AND "active"."status" = 'ready' AND "active"."archivedAt" IS NULL AND "active"."sourceType" <> 'ai-placeholder'
    AND CASE "Recipe"."activeCoverVariant"
      WHEN 'stylized' THEN COALESCE("active"."stylizedImageUrl", '') <> ''
      WHEN 'image' THEN COALESCE("active"."imageUrl", '') <> ''
      ELSE COALESCE("active"."stylizedImageUrl", '') <> '' OR COALESCE("active"."imageUrl", '') <> ''
    END))`;

/**
 * The activation that follows a successful stylization, as statements for the same D1 batch as
 * the success mark, so the cover is never left marked succeeded with its activation lost. Each
 * only matches while the recipe is as the request (or the auto rules) expect and the candidate
 * cover is still activatable. The batch's cookbook touch already covers the recipe's cookbooks.
 */
async function stylizedActivationStatements(
  input: ScheduleSpoonStylizationInput,
  updatedAt: Date,
): Promise<D1Query[]> {
  const touchedAt = d1Timestamp(updatedAt);
  if (input.activateWhenReady) {
    const guard = input.activationGuard;
    if (!guard) return [];
    return [[
      `UPDATE "Recipe" SET "activeCoverId" = ?, "activeCoverVariant" = 'stylized', "coverMode" = 'manual', "updatedAt" = ?
       WHERE "id" = ? AND "activeCoverId" IS ? AND "activeCoverVariant" IS ? AND "coverMode" = ?
         AND ${ACTIVATABLE_STYLIZED_COVER_SQL}`,
      input.coverId,
      touchedAt,
      input.recipeId,
      guard.activeCoverId,
      guard.activeCoverVariant,
      guard.coverMode,
      input.coverId,
      input.recipeId,
    ]];
  }
  if (input.suppressAutoActivation) return [];
  return [[
    `UPDATE "Recipe" SET "activeCoverId" = ?, "activeCoverVariant" = 'stylized', "updatedAt" = ?
     WHERE "id" = ? AND "coverMode" = 'auto' AND NOT ${HAS_REAL_ACTIVE_COVER_SQL}
       AND ${ACTIVATABLE_STYLIZED_COVER_SQL}`,
    input.coverId,
    touchedAt,
    input.recipeId,
    input.coverId,
    input.coverId,
    input.recipeId,
  ]];
}

async function autoActivateStylizedCoverIfSafe(input: ScheduleSpoonStylizationInput): Promise<void> {
  const recipe = await input.db.recipe.findUnique({
    where: { id: input.recipeId },
    select: {
      coverMode: true,
      activeCoverId: true,
      activeCoverVariant: true,
      activeCover: {
        select: {
          id: true,
          recipeId: true,
          imageUrl: true,
          stylizedImageUrl: true,
          sourceType: true,
          status: true,
          archivedAt: true,
        },
      },
    },
  });
  if (!recipe || recipe.coverMode !== "auto") return;
  if (hasRealActiveCover(recipe, input.coverId, input.recipeId)) return;

  const noRealActiveCover: Prisma.RecipeWhereInput = {
    OR: [
      { activeCoverId: null },
      { activeCoverId: input.coverId },
      { activeCover: null },
      { activeCover: { is: { recipeId: { not: input.recipeId } } } },
      { activeCover: { is: { status: { not: "ready" } } } },
      { activeCover: { is: { archivedAt: { not: null } } } },
      { activeCover: { is: { sourceType: "ai-placeholder" } } },
      {
        AND: [
          { activeCoverVariant: "image" },
          { activeCover: { is: { imageUrl: "" } } },
        ],
      },
      {
        AND: [
          { activeCoverVariant: "stylized" },
          {
            activeCover: {
              is: {
                OR: [{ stylizedImageUrl: null }, { stylizedImageUrl: "" }],
              },
            },
          },
        ],
      },
      {
        AND: [
          { activeCoverVariant: null },
          { activeCover: { is: { imageUrl: "" } } },
          {
            activeCover: {
              is: {
                OR: [{ stylizedImageUrl: null }, { stylizedImageUrl: "" }],
              },
            },
          },
        ],
      },
    ],
  };

  const updatedAt = new Date();
  const result = await input.db.recipe.updateMany({
    where: {
      id: input.recipeId,
      coverMode: "auto",
      activeCoverId: recipe.activeCoverId,
      ...noRealActiveCover,
      AND: [{ covers: { some: activatableStylizedCover(input) } }],
    },
    data: {
      activeCoverId: input.coverId,
      activeCoverVariant: "stylized",
      updatedAt,
    },
  });
  if (result.count > 0) {
    await touchNativeSyncCookbooksForRecipeOperation(input.db, input.recipeId, updatedAt);
  }
}

async function activateStylizedCoverIfStillRequested(input: ScheduleSpoonStylizationInput): Promise<void> {
  if (!input.activateWhenReady || !input.activationGuard) return;
  const updatedAt = new Date();
  const result = await input.db.recipe.updateMany({
    where: {
      id: input.recipeId,
      activeCoverId: input.activationGuard?.activeCoverId,
      activeCoverVariant: input.activationGuard?.activeCoverVariant,
      coverMode: input.activationGuard?.coverMode,
      covers: { some: activatableStylizedCover(input) },
    },
    data: {
      activeCoverId: input.coverId,
      activeCoverVariant: "stylized",
      coverMode: "manual",
      updatedAt,
    },
  });
  if (result.count > 0) {
    await touchNativeSyncCookbooksForRecipeOperation(input.db, input.recipeId, updatedAt);
  }
}

async function captureGenerationException(
  input: ScheduleSpoonStylizationInput,
  error: unknown,
  serializedError: Record<string, unknown>,
): Promise<void> {
  const details = imageGenerationFailureDetails(error);
  await captureImageGenerationException({
    env: input.env,
    postHogConfig: input.postHogConfig,
    fetchImpl: input.analyticsFetchImpl,
    userId: input.userId,
    recipeId: input.recipeId,
    coverId: input.coverId,
    operation: "cover_stylize",
    sourceType: sourceTypeFor(input),
    quotaKind: "stylization",
    model: details.model ?? STYLIZATION_MODEL,
    provider: details.provider,
    errorStatus: details.status,
    errorCode: details.code,
    errorType: details.type,
    requestId: details.requestID,
    retryable: details.retryable,
    fallbackAttempted: details.fallbackAttempted,
    fallbackProvider: details.fallbackProvider,
    fallbackModel: details.fallbackModel,
    primaryProvider: details.primaryProvider,
    primaryModel: details.primaryModel,
    primaryErrorStatus: details.primaryStatus,
    primaryErrorCode: details.primaryCode,
    primaryErrorType: details.primaryType,
    primaryRequestId: details.primaryRequestID,
    error,
    errorDetails: JSON.stringify(serializedError),
  });
}

async function captureRecoveredProviderFallback(
  input: ScheduleSpoonStylizationInput,
  result: StylizationResult,
): Promise<void> {
  const details = imageGenerationRecoveredDetails(result);
  if (!details) return;
  await captureImageGenerationProviderFallback({
    env: input.env,
    postHogConfig: input.postHogConfig,
    fetchImpl: input.analyticsFetchImpl,
    userId: input.userId,
    recipeId: input.recipeId,
    coverId: input.coverId,
    operation: "cover_stylize",
    sourceType: sourceTypeFor(input),
    quotaKind: "stylization",
    model: details.model,
    provider: details.provider,
    errorStatus: details.status,
    errorCode: details.code,
    errorType: details.type,
    requestId: details.requestID,
    retryable: details.retryable,
    fallbackAttempted: true,
    fallbackProvider: result.usedProvider,
    fallbackModel: result.usedModel,
    primaryProvider: details.primaryProvider,
    primaryModel: details.primaryModel,
    primaryErrorStatus: details.primaryStatus,
    primaryErrorCode: details.primaryCode,
    primaryErrorType: details.primaryType,
    primaryRequestId: details.primaryRequestID,
  });
}

function collectAttemptErrors(error: unknown, output: ImageProviderAttemptError[] = []): ImageProviderAttemptError[] {
  if (error instanceof ImageProviderAttemptError) {
    output.push(error);
  }
  if (error instanceof AggregateError) {
    for (const child of error.errors) collectAttemptErrors(child, output);
  }
  if (error instanceof Error && "cause" in error) {
    collectAttemptErrors((error as Error & { cause?: unknown }).cause, output);
  }
  return output;
}

function imageGenerationFailureDetails(error: unknown): {
  provider?: string;
  model?: string;
  status?: number | null;
  code?: string | null;
  type?: string | null;
  requestID?: string | null;
  retryable?: boolean;
  fallbackAttempted?: boolean;
  fallbackProvider?: string;
  fallbackModel?: string;
  primaryProvider?: string;
  primaryModel?: string;
  primaryStatus?: number | null;
  primaryCode?: string | null;
  primaryType?: string | null;
  primaryRequestID?: string | null;
} {
  const attempts = collectAttemptErrors(error);
  const primary = attempts[0];
  const final = attempts.at(-1);
  const distinctProviders = attempts
    .map((attempt) => attempt.provider)
    .filter((provider, index, providers) => providers.indexOf(provider) === index);
  return {
    provider: final?.provider,
    model: final?.model,
    status: final?.status,
    code: final?.code,
    type: final?.type,
    requestID: final?.requestID,
    retryable: final?.retryable,
    fallbackAttempted: attempts.length > 1,
    fallbackProvider: distinctProviders[1],
    fallbackModel: attempts.length > 1 ? final?.model : undefined,
    primaryProvider: primary?.provider,
    primaryModel: primary?.model,
    primaryStatus: primary?.status,
    primaryCode: primary?.code,
    primaryType: primary?.type,
    primaryRequestID: primary?.requestID,
  };
}

function imageGenerationRecoveredDetails(result: StylizationResult): {
  provider: string;
  model: string;
  status: number | null;
  code: string | null;
  type: string | null;
  requestID: string | null;
  retryable: boolean;
  fallbackAttempted: true;
  fallbackProvider: string;
  fallbackModel: string;
  primaryProvider: string;
  primaryModel: string;
  primaryStatus: number | null;
  primaryCode: string | null;
  primaryType: string | null;
  primaryRequestID: string | null;
} | null {
  const failures = result.attemptFailures ?? [];
  if (failures.length === 0) return null;
  const primary = failures[0];
  return {
    provider: primary.provider,
    model: primary.model,
    status: primary.status,
    code: primary.code,
    type: primary.type,
    requestID: primary.requestID,
    retryable: primary.retryable,
    fallbackAttempted: true,
    fallbackProvider: result.usedProvider,
    fallbackModel: result.usedModel,
    primaryProvider: primary.provider,
    primaryModel: primary.model,
    primaryStatus: primary.status,
    primaryCode: primary.code,
    primaryType: primary.type,
    primaryRequestID: primary.requestID,
  };
}

/**
 * Background task: consumes one stylization quota unit, runs image edits against
 * `rawPhotoUrl`, and records durable generation state on the cover row.
 * Failures keep a usable raw image ready when one exists. This function never throws.
 */
export async function scheduleSpoonCoverStylization(
  input: ScheduleSpoonStylizationInput,
): Promise<void> {
  const logger = input.logger ?? console;
  // The budget starts with the job, so a hung provider is cut off well inside waitUntil's window
  // and the cover is marked failed, never left in "processing".
  const budget = imageJobBudget(input.timeLimits);
  try {
    if (!input.rawPhotoUrl.trim()) {
      await markStylizationFailed(input, "missing_source_image", { force: true });
      await captureSkipped(input, "missing_source_image");
      return;
    }

    const coverUpdated = await markStylizationProcessing(input);
    if (!coverUpdated) return;

    const providerResolution = resolveProviderAttempts(input);
    if ("reason" in providerResolution) {
      await markStylizationFailed(input, providerResolution.reason);
      await captureSkipped(input, providerResolution.reason);
      return;
    }

    const free = "imageEditAttempts" in providerResolution
      && providerResolution.imageEditAttempts.every((attempt) => attempt.provider === SAMPLE_IMAGE_PROVIDER);
    if (!free && await isTestAccount(input.db, input.userId)) {
      await markStylizationFailed(input, "test_account");
      await captureSkipped(input, "test_account");
      return;
    }

    const consumed = await tryConsumeImageGenQuota(
      input.db,
      input.userId,
      "stylization",
      {
        ...(input.now ? { now: () => new Date(input.now!()) } : {}),
        d1: d1Binding(input.env?.DB),
        env: input.env,
        free,
      },
    );
    if (!consumed) {
      await markStylizationFailed(input, "quota_exhausted");
      await captureSkipped(input, "quota_exhausted");
      return;
    }

    const result = await stylizeSpoonPhoto(input.rawPhotoUrl, input.recipeTitle, {
      env: input.env ?? {},
      ...("runner" in providerResolution
        ? { runner: providerResolution.runner }
        : { imageEditAttempts: providerResolution.imageEditAttempts }),
      budget,
      fetchImpl: input.fetchImpl,
      bucket: input.bucket,
      now: input.now,
      allowLocalImageFallback: input.allowLocalImageFallback,
    }, {
      promptAddition: input.promptAddition,
    });

    const d1 = stylizationD1(input);
    if (d1) {
      const updatedAt = new Date();
      await updateStylizationCoverOnD1(input, d1, {
        stylizedImageUrl: result.url,
        status: "ready",
        generationStatus: "succeeded",
        failureReason: null,
      }, updatedAt, await stylizedActivationStatements(input, updatedAt));
      await captureRecoveredProviderFallback(input, result);
      return;
    }

    const coverUpdatedAfterGeneration = await markStylizationSucceeded(input, result.url);
    if (coverUpdatedAfterGeneration) {
      if (input.activateWhenReady) {
        await activateStylizedCoverIfStillRequested(input);
      } else if (!input.suppressAutoActivation) {
        await autoActivateStylizedCoverIfSafe(input);
      }
    }

    await captureRecoveredProviderFallback(input, result);
  } catch (error) {
    const serializedError = serializeError(error);
    try {
      await markStylizationFailed(input, failureReasonFor(error), { force: true, keepSucceeded: true });
    } catch (markError) {
      // While the database is still unavailable the stuck-generation check fails the cover later;
      // any other error surfaces as before.
      if (!isD1Unavailable(markError)) throw markError;
      logger.error("spoon cover stylization failure state update failed", serializeError(markError));
    }
    await captureGenerationException(input, error, serializedError);
    logger.error("spoon cover stylization failed", serializedError);
  }
}
