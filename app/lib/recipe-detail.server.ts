import { parseUnitSystem, unitSystemFromCookie } from "~/domains/food-knowledge";
import { RECIPE_VIEW_CHOICES, recipeViewFromStored, type RecipeViewChoices } from "~/domains/cooking";
import { saveRecipeView } from "~/domains/cooking/index.server";
import { saveRecipe, unsaveRecipe } from "~/domains/kitchen/index.server";
import type { AppLoadContext } from "react-router";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";
import { data, redirect } from "react-router";
import { deferBackgroundTask } from "~/lib/background-task.server";
import { getRequestDb } from "~/lib/route-platform.server";
import { d1ReadBatch, requestD1, type D1Query, type D1ReadDatabase } from "~/lib/d1-read.server";
import {
  addRecipeToCookbookOnD1,
  assertActiveRecipeOnD1,
  assertOwnedActiveRecipeOnD1,
  createCookbookWithRecipeOnD1,
  deleteSpoonOnD1,
  isOwnDeletedRecipeOnD1,
  removeRecipeFromCookbookOnD1,
} from "~/lib/recipe-detail-d1-actions.server";
import { d1Guard, d1Timestamp, d1WriteBatch, isD1GuardFailure, noRowInRange } from "~/lib/d1-write.server";
import {
  cookbooksForRecipeTouchStatement,
  recipeActiveGuard,
  recipeUpdateStatement,
} from "~/lib/recipe-d1-writes.server";
import { readRecipeDetailFromD1, readRecipeDetailWithPrisma } from "~/lib/recipe-detail-reads.server";
import { d1StuckCoverStore, prismaStuckCoverStore, settleStuckCoverGenerations } from "~/lib/recipe-cover-stuck.server";
import {
  archiveRecipeCover,
  archiveRecipeCoverOnD1,
  activateRecipeCoverOnD1,
  createCover,
  startRecipeCoverRegeneration,
  getRecipeCoverDisplay,
  getRecipeCoverProvenanceLabel,
  coverInsertStatement,
  getScopedActiveCover,
  setActiveRecipeCover,
  type RecipeCoverVariant,
} from "~/lib/recipe-cover.server";
import { activateSpoonCoverForDecision } from "~/lib/spoon-cover-activation.server";
import {
  createSpoon,
  deleteSpoon,
  prepareSpoonContent,
  SpoonAuthError,
  SpoonNotFoundError,
  SpoonValidationError,
} from "~/lib/recipe-spoon.server";
import { scheduleSpoonCoverStylization } from "~/lib/spoon-cover-stylization.server";
import { createSpoonOnD1, spoonInsertStatement } from "~/lib/recipe-spoon-d1.server";
import {
  coverRegenerationStatement,
  readOwnedRecipeForCoverJobOnD1,
  regenerationRecord,
  regenerationRecordQuery,
  regenerationRecordStatement,
} from "~/lib/recipe-cover-jobs-d1.server";
import { scheduleAiPlaceholderCover, type SchedulePlaceholderInput } from "~/lib/ai-placeholder-cover.server";
import { getUserId, requireUserId } from "~/lib/session.server";
import { hidesContent, withoutHidden } from "~/lib/moderation.server";
import { notifyCookbookSaveOfMine, notifySpoonOnMyRecipe } from "~/lib/notification-triggers.server";
import { notificationDbOnD1, type NotificationDb } from "~/lib/notification-db-d1.server";
import { fanoutFellowChefOriginCook } from "~/lib/notification-fanout.server";
import { getVapidConfig, type VapidEnv } from "~/lib/env.server";
import { getNativePushConfig, type NativePushEnv } from "~/lib/native-push.server";
import { absoluteUrlFromRequest, isRasterImageUrl, shareImageUrl } from "~/lib/og-metadata";
import { DELETED_CHEF_USERNAME } from "~/lib/username";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import { buildRecipeJsonLd } from "~/lib/recipe-structured-data.server";
import {
  nativeSyncTombstoneUpsertOperation,
  nativeSyncTombstoneUpsertStatement,
  touchNativeSyncRecipeAndContainingCookbooks,
} from "~/lib/native-sync-invalidation.server";
import {
  addRecipeToCookbook,
  asCompatibleCookbookD1Database,
  createCookbookWithRecipe,
  isCookbookTitleUniqueConflict,
  removeRecipeFromCookbook,
} from "~/lib/cookbook-membership-compat.server";
import {
  resolvePostHogServerConfig,
  type PostHogServerEnv,
} from "~/lib/analytics-server";
import type { ImageGenEnv } from "~/lib/image-gen.server";
import {
  decideSpoonCoverCreation,
  getSpoonCoverPromptMode,
  hasActiveRealRecipeCover,
} from "~/lib/spoon-cover-decision.server";
import type { RecipeCover } from "@prisma/client";
import type { ScheduleSpoonStylizationInput } from "~/lib/spoon-cover-stylization.server";
import {
  deleteStoredImage,
  imageUploadFormDataWithinLimit,
  RECIPE_IMAGE_TYPES,
  storeImage,
  validateImageFileForStorage,
} from "~/lib/image-storage.server";
import { FOOD_IMAGE_SIZE_MESSAGE, FOOD_IMAGE_TYPE_MESSAGE } from "~/lib/recipe-image";
import { sanitizeImagePromptAddition } from "~/lib/image-gen.server";
import { productActivationPendingWebResponse } from "~/lib/saved-recipe-cutover.server";
import {
  d1UnavailableWebResponse,
  idForWriteToken,
  isD1Unavailable,
  retryD1Write,
  savedEarlierAnswer,
  sentForm,
  type SentForm,
} from "~/lib/d1-write-retry.server";
import { readableRecipeWhere } from "~/domains/kitchen";
import { recipeViewerFor } from "~/lib/recipe-viewer.server";

interface CloudflareContextLike {
  cloudflare?: {
    env?:
      | (ImageGenEnv & { PHOTOS?: R2Bucket; DB?: unknown } & VapidEnv & NativePushEnv & PostHogServerEnv)
      | null;
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void };
  };
}

function spoonErrorToResponse(error: unknown): never {
  if (error instanceof SpoonValidationError) {
    throw new Response(error.message, { status: 400 });
  }
  if (error instanceof SpoonAuthError) {
    throw new Response(error.message, { status: 403 });
  }
  if (error instanceof SpoonNotFoundError) {
    throw new Response(error.message, { status: 404 });
  }
  throw error;
}

/** A cook or photo refused for what it holds, answered to its form so the words and photo stay. */
function refusedSpoonAnswer<Intent extends "createSpoon" | "createFirstPhotoCover">(error: unknown, intent: Intent) {
  if (error instanceof SpoonValidationError) {
    return data({ intent, error: error.message }, { status: 400 });
  }
  return spoonErrorToResponse(error);
}

function getCloudflareCtx(context: AppLoadContext): {
  bucket?: R2Bucket;
  env: (ImageGenEnv & PostHogServerEnv & { DB?: unknown }) | null;
  vapidEnv: VapidEnv;
  /** The settings native push reads (getNativePushConfig), next to the VAPID ones. */
  nativePushEnv: NativePushEnv | null;
  waitUntil?: (promise: Promise<unknown>) => void;
} {
  const cf = (context as unknown as CloudflareContextLike).cloudflare;
  const envSource = cf?.env ?? null;
  return {
    bucket: cf?.env?.PHOTOS,
    env: envSource
      ? {
          OPENAI_API_KEY: envSource.OPENAI_API_KEY,
          GOOGLE_API_KEY: envSource.GOOGLE_API_KEY,
          GEMINI_API_KEY: envSource.GEMINI_API_KEY,
          GEMINI_IMAGE_MODEL: envSource.GEMINI_IMAGE_MODEL,
          GEMINI_IMAGE_TIMEOUT_MS: envSource.GEMINI_IMAGE_TIMEOUT_MS,
          IMAGE_PROVIDER_PRIMARY: envSource.IMAGE_PROVIDER_PRIMARY,
          IMAGE_PROVIDER_FALLBACKS: envSource.IMAGE_PROVIDER_FALLBACKS,
          POSTHOG_KEY: envSource.POSTHOG_KEY,
          POSTHOG_HOST: envSource.POSTHOG_HOST,
          POSTHOG_DISABLED: envSource.POSTHOG_DISABLED,
          // The D1 binding: background stylization and its quota claim write through atomic
          // D1 batches with it, and fall back to separate Prisma writes without it.
          DB: envSource.DB,
        }
      : null,
    vapidEnv: {
      VAPID_PUBLIC_KEY: envSource?.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: envSource?.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: envSource?.VAPID_SUBJECT,
    },
    nativePushEnv: envSource,
    waitUntil: cf?.ctx?.waitUntil ? cf.ctx.waitUntil.bind(cf.ctx) : undefined,
  };
}


interface RecipeDetailRouteArgs {
  request: Request;
  params: { id: string };
  context: AppLoadContext;
}

function nonEmpty(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

function recipeCoverHistoryFor(recipe: {
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  covers: RecipeCover[];
}) {
  return recipe.covers.map((cover) => {
    const variants = [
      nonEmpty(cover.imageUrl)
        ? {
            variant: "image" as const,
            imageUrl: cover.imageUrl,
            provenanceLabel: getRecipeCoverProvenanceLabel(cover.sourceType, "image"),
            isActive: recipe.activeCoverId === cover.id && recipe.activeCoverVariant === "image",
          }
        : null,
      nonEmpty(cover.stylizedImageUrl)
        ? {
            variant: "stylized" as const,
            imageUrl: cover.stylizedImageUrl,
            provenanceLabel: getRecipeCoverProvenanceLabel(cover.sourceType, "stylized"),
            isActive: recipe.activeCoverId === cover.id && recipe.activeCoverVariant === "stylized",
          }
        : null,
    ].filter((item): item is NonNullable<typeof item> => item !== null);

    return {
      id: cover.id,
      status: cover.status,
      generationStatus: cover.generationStatus,
      sourceType: cover.sourceType,
      sourceImageUrl: cover.sourceImageUrl,
      parentCoverId: cover.parentCoverId,
      archivedAt: cover.archivedAt?.toISOString() ?? null,
      createdAt: cover.createdAt.toISOString(),
      isActive: recipe.activeCoverId === cover.id,
      activeVariant: recipe.activeCoverId === cover.id ? recipe.activeCoverVariant : null,
      variants,
    };
  });
}

function activeCoverProcessingFor(recipe: {
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  activeCover?: RecipeCover | null;
}): {
  coverId: string;
  activeVariant: "image";
  targetVariant: "stylized";
  status: string;
  generationStatus: string;
} | null {
  const activeCover = recipe.activeCover;
  if (!activeCover || activeCover.id !== recipe.activeCoverId || activeCover.archivedAt) {
    return null;
  }
  const activeVariant = recipe.activeCoverVariant === "stylized" ? "stylized" : "image";
  if (activeVariant !== "image" || !nonEmpty(activeCover.imageUrl)) {
    return null;
  }
  if (activeCover.status !== "processing" && activeCover.generationStatus !== "processing") {
    return null;
  }

  return {
    coverId: activeCover.id,
    activeVariant: "image",
    targetVariant: "stylized" as const,
    status: activeCover.status,
    generationStatus: activeCover.generationStatus,
  };
}

async function runOrQueueSpoonCoverStylization(
  input: ScheduleSpoonStylizationInput,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  if (waitUntil) {
    waitUntil(deferBackgroundTask(() => scheduleSpoonCoverStylization(input)));
    return;
  }
  await scheduleSpoonCoverStylization(input);
}

/** The placeholder job, marking its start as a stylization job does, so a resubmit while it runs doesn't pay for a second image. */
async function startAiPlaceholderCover(input: SchedulePlaceholderInput): Promise<void> {
  const generationStartedAt = new Date();
  await retryD1Write({ scope: "cover.start_placeholder.prisma" }, () =>
    input.db.recipeCover.updateMany({ where: { id: input.coverId }, data: { generationStartedAt } }));
  await scheduleAiPlaceholderCover(input);
}

async function runOrQueueAiPlaceholderCover(
  input: SchedulePlaceholderInput,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  if (waitUntil) {
    waitUntil(deferBackgroundTask(() => startAiPlaceholderCover(input)));
    return;
  }
  await startAiPlaceholderCover(input);
}

/** What the recipe page's not-found screen is told about a recipe it cannot show. */
export interface RecipeNotFoundData {
  message: "Recipe not found";
  // True when the recipe existed and was deleted; false when there is no such recipe.
  deleted: boolean;
  // True when the viewer blocked or reported the recipe or its chef.
  hidden?: boolean;
}

// A recipe link can outlive its recipe. The page says whether the recipe was deleted (product audit
// 2026-10-09, finding 20). It reads only the deletion time: naming the chef would need to know the
// recipe was public when it was deleted, and nothing records that yet.
async function recipeNotFoundResponse(context: RecipeDetailRouteArgs["context"], id: string): Promise<Response> {
  const d1 = requestD1(context);
  const row = d1
    ? ((await d1ReadBatch(d1, [['SELECT "deletedAt" FROM "Recipe" WHERE "id" = ? LIMIT 1', id]]))[0][0] as { deletedAt: unknown } | undefined)
    : await (await getRequestDb(context)).recipe.findUnique({ where: { id }, select: { deletedAt: true } });
  const deleted = row !== undefined && row !== null && row.deletedAt !== null && row.deletedAt !== undefined;
  const body: RecipeNotFoundData = { message: "Recipe not found", deleted };
  return Response.json(body, { status: 404 });
}

export async function loadRecipeDetail({ request, params, context }: RecipeDetailRouteArgs) {
  const userId = await getUserId(request, context.cloudflare?.env);
  const { id } = params;
  const linkedUnits = new URL(request.url).searchParams.get("units");

  // On the Worker the page's reads go to D1 as one batch; Prisma is only the fallback
  // where there is no binding (unit tests, local scripts).
  const d1 = requestD1(context);
  const reads = d1
    ? await readRecipeDetailFromD1(d1, { recipeId: id, userId })
    : await readRecipeDetailWithPrisma(await getRequestDb(context), { recipeId: id, userId });
  const { recipe } = reads;

  if (!recipe) {
    throw await recipeNotFoundResponse(context, id);
  }

  const { hides } = reads;
  if (hidesContent(hides, "recipe", recipe.id, recipe.chefId)) {
    const body: RecipeNotFoundData = { message: "Recipe not found", deleted: false, hidden: true };
    throw Response.json(body, { status: 404 });
  }

  const isOwner = userId !== null && recipe.chefId === userId;
  // A generation whose job died is failed here, for any viewer of its active cover and for
  // the owner's history, so neither spins forever.
  const [settledActiveCover, ...settledHistory] = await settleStuckCoverGenerations(
    d1 ? d1StuckCoverStore(d1) : prismaStuckCoverStore(await getRequestDb(context)),
    recipe.id,
    [recipe.activeCover, ...reads.coverHistoryCovers],
  );
  recipe.activeCover = settledActiveCover;
  // Only the first entry can be null: the history holds rows read from the table.
  const coverHistoryCovers = settledHistory as typeof reads.coverHistoryCovers;
  const activeCover = getScopedActiveCover(recipe);
  const coverDisplay = getRecipeCoverDisplay(recipe, activeCover ? [activeCover] : []);
  const activeRealCover = hasActiveRealRecipeCover(recipe);
  const coverImageUrl = coverDisplay?.displayUrl ?? null;
  const coverProvenanceLabel = coverDisplay?.provenanceLabel ?? null;
  const activeCoverProcessing = activeCoverProcessingFor(recipe);
  const publicOrigin = resolveIssuerOrigin(request.url, context.cloudflare?.env?.SPOONJOY_BASE_URL);
  const canonicalUrl = absoluteUrlFromRequest(publicOrigin, `/recipes/${id}`);
  // Link previews and Google's recipe results need a photo they can show: the dish's own, or
  // Spoonjoy's PNG card for previews. The /og/ cards are SVG, which neither renders.
  const ogImageUrl = shareImageUrl(publicOrigin, [coverImageUrl]);
  const recipeJsonLd = buildRecipeJsonLd(recipe, {
    canonicalUrl,
    // Google asks for a photo of the dish, so an AI-made cover stays out of the recipe result.
    imageUrl: isRasterImageUrl(coverImageUrl) && coverDisplay?.sourceType !== "ai-placeholder"
      ? absoluteUrlFromRequest(publicOrigin, coverImageUrl)
      : null,
    // A deleted chef's recipes keep their placeholder name but link to no kitchen.
    authorUrl: recipe.chef.username === DELETED_CHEF_USERNAME
      ? undefined
      : absoluteUrlFromRequest(publicOrigin, `/users/${encodeURIComponent(recipe.chef.username)}`),
  });

  const userCookbooks = reads.userCookbooks;

  const cookbooks = userCookbooks.map((cookbook) => ({
    id: cookbook.id,
    title: cookbook.title,
  }));
  const savedInCookbookIds = userCookbooks
    .filter((cookbook) => cookbook.recipes.length > 0)
    .map((cookbook) => cookbook.id);

  const recipeIngredientKeys = new Set(
    recipe.steps.flatMap((step) =>
      step.ingredients.map((ingredient) => `${ingredient.ingredientRefId}:${ingredient.unitId}`)
    )
  );
  const recipeIngredientRefIds = Array.from(
    new Set(recipe.steps.flatMap((step) => step.ingredients.map((ingredient) => ingredient.ingredientRefId)))
  );

  let hasIngredientsInShoppingList = false;
  if (userId && recipeIngredientKeys.size > 0 && recipeIngredientRefIds.length > 0) {
    const shoppingListIngredientKeys = new Set(
      reads.shoppingListItems.map(
        (item) => `${item.ingredientRefId}:${item.unitId ?? "null"}`
      )
    );
    hasIngredientsInShoppingList = Array.from(recipeIngredientKeys).every((key) =>
      shoppingListIngredientKeys.has(key)
    );
  }

  const spoonsRaw = withoutHidden(hides, reads.spoons, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chef.id }));
  const originCookCandidate = reads.isOriginCookCandidate;
  const spoons = spoonsRaw.map((spoon) => ({
    id: spoon.id,
    cookedAt: spoon.cookedAt.toISOString(),
    photoUrl: spoon.photoUrl,
    note: spoon.note,
    nextTime: spoon.nextTime,
    chef: spoon.chef,
  }));
  const spoonImages = withoutHidden(hides, reads.spoonImages, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chef.id }));
  const { activeCover: _activeCover, ...recipeForClient } = recipe;
  // The one-page recipe: the view this person keeps for every recipe, and their own next-time notes, newest first, which
  // the page prints under the steps.
  const recipeView: RecipeViewChoices = recipeViewFromStored(reads.recipeViewRun);
  const nextTimeNotes = spoons.flatMap((spoon) => {
    const nextTime = spoon.chef.id === userId ? spoon.nextTime?.trim() : undefined;
    return nextTime ? [nextTime] : [];
  });

  return {
    recipe: recipeForClient,
    coverImageUrl,
    coverProvenanceLabel,
    activeCoverProcessing,
    canonicalUrl,
    ogImageUrl,
    recipeJsonLd,
    isOwner,
    cookbooks,
    savedInCookbookIds,
    isSaved: reads.isSaved,
    hasIngredientsInShoppingList,
    spoons,
    coverHistory: isOwner
      ? recipeCoverHistoryFor({ ...recipe, covers: coverHistoryCovers })
      : [],
    spoonImages: spoonImages
      .filter((spoon): spoon is typeof spoon & { photoUrl: string } => nonEmpty(spoon.photoUrl))
      .map((spoon) => ({
        id: spoon.id,
        photoUrl: spoon.photoUrl,
        cookedAt: spoon.cookedAt.toISOString(),
        chef: spoon.chef,
      })),
    isOriginCookCandidate: originCookCandidate,
    coverPromptMode: getSpoonCoverPromptMode({
      isOwner,
      isOriginCookCandidate: originCookCandidate,
      coverMode: recipe.coverMode,
      hasActiveRealCover: activeRealCover,
    }),
    isAuthenticated: Boolean(userId),
    // Cook progress syncs across the signed-in cook's devices where cook-session protocol v1 is
    // enabled (COOK_SESSION_PROTOCOL=v1); elsewhere it stays in this browser only.
    cookSessionUserId: userId && context.cloudflare?.env?.COOK_SESSION_PROTOCOL === "v1" ? userId : null,
    // The cook's unit system from their cookie, so the page first renders in it.
    // A print link (print_recipe) names its units; otherwise the cook's own, kept in a cookie.
    unitSystem: linkedUnits ? parseUnitSystem(linkedUnits) : unitSystemFromCookie(request.headers.get("Cookie")),
    recipeView,
    nextTimeNotes,
  };
}

/** Saves the view this person keeps for every recipe, and answers with it; a failure answers 503 and saves nothing. */
async function handleSaveRecipeView(context: AppLoadContext, userId: string, formData: FormData) {
  // The page posts only what the cook changed, so a choice made elsewhere since it opened stays.
  const change = Object.fromEntries(RECIPE_VIEW_CHOICES.flatMap((choice) => (formData.has(choice) ? [[choice, formData.get(choice) === "true"]] : [])));
  try {
    const d1 = requestD1(context);
    const recipeView = await saveRecipeView(d1 ?? await getRequestDb(context), userId, change);
    if (!recipeView) throw new Error("the layout kept changing");
    return { success: true, intent: "saveRecipeView", recipeView };
  } catch (error) {
    const answer = (error instanceof Error ? error.message : String(error)).slice(0, 160);
    return data({ success: false, intent: "saveRecipeView", error: `Your layout wasn't saved: the database answered "${answer}".` }, { status: 503 });
  }
}

function spoonFormFields(formData: FormData) {
  const photoEntry = formData.get("photo");
  const noteRaw = formData.get("note");
  const nextTimeRaw = formData.get("nextTime");
  return {
    photoFile: photoEntry instanceof File && photoEntry.size > 0 ? photoEntry : undefined,
    note: typeof noteRaw === "string" ? noteRaw : undefined,
    nextTime: typeof nextTimeRaw === "string" ? nextTimeRaw : undefined,
    cookedAt: parseOptionalCookedAt(formData.get("cookedAt")),
    useAsRecipeCover: formData.get("useAsRecipeCover") === "true",
  };
}

type BackgroundTask = (database: Awaited<ReturnType<typeof getRequestDb>>) => Promise<unknown>;

/**
 * Runs request work after the answer (through waitUntil) with one Prisma client, built when the
 * first task starts, so the request itself never waits on Prisma. Without waitUntil (tests) each
 * task runs before the answer.
 */
function backgroundWithRequestDb(
  context: AppLoadContext,
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
): (task: BackgroundTask) => Promise<unknown> {
  let database: ReturnType<typeof getRequestDb> | undefined;
  return (task) => {
    const run = async () => task(await (database ??= getRequestDb(context)));
    if (!waitUntil) return run();
    waitUntil(deferBackgroundTask(run));
    return Promise.resolve();
  };
}

// Logging a cook on D1: the spoon (and a cover from its photo) is written without Prisma. The
// cook's notification runs after the answer, on D1 too. The fellow-chef fan-out and the cover's
// stylization run after the answer, each building the request's Prisma client only when it
// starts. Without waitUntil (tests) they all run before the answer.
async function handleCreateSpoonOnD1(
  d1: D1ReadDatabase,
  userId: string,
  recipeId: string,
  formData: FormData,
  context: AppLoadContext,
) {
  const { useAsRecipeCover, ...fields } = spoonFormFields(formData);
  const { bucket, env, vapidEnv, nativePushEnv, waitUntil } = getCloudflareCtx(context);
  // The D1 binding comes from the environment, so it is always present here.
  const postHogConfig = resolvePostHogServerConfig(env as NonNullable<typeof env>);
  // The dialog sends a token it keeps until an answer settles it, and the spoon's id comes from it, so a
  // resubmit of the same cook (after a 503, a lost answer or a double tap) answers the spoon already logged. One that says
  // something else than the first is told what was saved, and leaves the dialog as it is. A cook
  // deleted since is not coming back, so the form then logs a new one.
  const logCook = async (kind: string) => {
    const sent = await sentForm(kind, userId, formData, "spoonToken");
    const { id, sameForm } = sent;
    return { sent, result: await createSpoonOnD1(d1, { id, sameForm, chefId: userId, recipeId, useAsRecipeCover, ...fields }, { bucket }) };
  };
  let logged: Awaited<ReturnType<typeof logCook>>;
  try {
    logged = await logCook(`spoon:${recipeId}`);
    while (logged.result.replayed === "deleted") logged = await logCook(`spoon:${logged.result.spoon.id}`);
  } catch (error) {
    return refusedSpoonAnswer(error, "createSpoon");
  }
  const { sent, result } = logged;
  if (result.replayed === "changed") {
    // The query makes the browser load the recipe, with the cook, even from the recipe's own page.
    const href = `/recipes/${recipeId}?cook=${result.spoon.id}#cooks`;
    return savedEarlierAnswer(sent, { id: result.spoon.id, name: "This cook", href }, { intent: "createSpoon" });
  }
  // A resubmit of a cook already logged: its notifications and cover work went with the first one.
  if (result.replayed) {
    return { success: true, intent: "createSpoon", spoon: { id: result.spoon.id }, isOriginCook: false };
  }

  // One Prisma client for all of this cook's background work, built when the first task starts.
  const later = backgroundWithRequestDb(context, waitUntil);

  try {
    const vapid = getVapidConfig(vapidEnv);
    const nativePush = getNativePushConfig(nativePushEnv);
    // The cook's notification reads and writes on D1, so it builds no Prisma client after the
    // answer (see notification-db-d1.server.ts).
    const notify = () => notifySpoonOnMyRecipe(notificationDbOnD1(d1), { recipeId, spoonerId: userId }, { vapid, nativePush, waitUntil, postHogConfig });
    if (waitUntil) waitUntil(deferBackgroundTask(notify));
    else await notify();
  } catch {
    // VAPID not configured locally — skip silently.
  }

  const { cover, spoon, recipe, spoonerUsername } = result;
  if (cover && spoon.photoUrl) {
    const rawPhotoUrl = spoon.photoUrl;
    await later((database) =>
      scheduleSpoonCoverStylization({
        db: database,
        userId,
        recipeId,
        coverId: cover.id,
        rawPhotoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
      }),
    );
  }

  if (result.isOriginCook && spoonerUsername) {
    try {
      const vapid = getVapidConfig(vapidEnv);
      const nativePush = getNativePushConfig(nativePushEnv);
      await later((database) =>
        fanoutFellowChefOriginCook(
          database,
          { spoonerId: userId, recipeId: recipe.id, recipeTitle: recipe.title, spoonerUsername },
          { vapid, nativePush, waitUntil, postHogConfig },
        ),
      );
    } catch {
      // VAPID not configured locally — skip silently.
    }
  }

  return { success: true, intent: "createSpoon", spoon: { id: spoon.id }, isOriginCook: result.isOriginCook };
}

async function handleCreateSpoon(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  userId: string,
  recipeId: string,
  formData: FormData,
  context: AppLoadContext,
) {
  const { photoFile, note, nextTime, cookedAt, useAsRecipeCover } = spoonFormFields(formData);
  // A recipe in the trash takes no new cooks, as on the API.
  await assertActiveRecipe(database, recipeId, userId);

  const { bucket, env, vapidEnv, nativePushEnv, waitUntil } = getCloudflareCtx(context);
  // Resolve once: threaded into both the spoon notify and the origin-cook
  // fan-out so silent dispatch/push failures self-capture (no-op when
  // POSTHOG_KEY is absent).
  const postHogConfig = resolvePostHogServerConfig(env ?? {});

  let result: Awaited<ReturnType<typeof createSpoon>>;
  try {
    result = await createSpoon(database, { chefId: userId, recipeId, photoFile, note, nextTime, cookedAt }, { bucket });
  } catch (error) {
    return refusedSpoonAnswer(error, "createSpoon");
  }

  // Notify the recipe owner when someone else cooks their recipe.
  try {
    const vapid = getVapidConfig(vapidEnv);
    const nativePush = getNativePushConfig(nativePushEnv);
    const notifyTask = notifySpoonOnMyRecipe(
      database,
      { recipeId, spoonerId: userId },
      { vapid, nativePush, waitUntil, postHogConfig },
    );
    if (waitUntil) {
      waitUntil(notifyTask);
    } else {
      await notifyTask;
    }
  } catch {
    // VAPID not configured locally — skip silently.
  }

  if (result.spoon.photoUrl) {
    const recipe = await database.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      select: {
        id: true,
        title: true,
        chefId: true,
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
    const coverDecision = decideSpoonCoverCreation({
      recipe,
      userId,
      isOriginCook: result.isOriginCook,
      hasPhoto: true,
      useAsRecipeCover,
    });

    if (coverDecision.shouldCreateCover) {
      const cover = await createCover(database, {
        recipeId,
        imageUrl: result.spoon.photoUrl,
        sourceType: "spoon",
        sourceSpoonId: result.spoon.id,
        status: "processing",
        createdById: userId,
        sourceImageUrl: result.spoon.photoUrl,
        generationStatus: "processing",
      });
      await activateSpoonCoverForDecision(database, {
        recipeId,
        coverId: cover.id,
        decision: coverDecision,
        previousActiveCoverId: recipe.activeCoverId,
      });
      const stylizationInput = {
        db: database,
        userId,
        recipeId,
        coverId: cover.id,
        rawPhotoUrl: result.spoon.photoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
      };
      await runOrQueueSpoonCoverStylization(stylizationInput, waitUntil);
    }
  }

  // Fan-out fellow_chef_origin_cook to every chef who has cooked, forked
  // or saved one of the spooner's recipes — runs only when the spoon was an origin cook for the chef.
  if (result.isOriginCook) {
    try {
      const recipeMeta = await database.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { id: true, title: true },
      });
      const spooner = await database.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, username: true },
      });
      const vapid = getVapidConfig(vapidEnv);
      const nativePush = getNativePushConfig(nativePushEnv);
      const fanoutTask = fanoutFellowChefOriginCook(
        database,
        {
          spoonerId: userId,
          recipeId: recipeMeta.id,
          recipeTitle: recipeMeta.title,
          spoonerUsername: spooner.username,
        },
        { vapid, nativePush, waitUntil, postHogConfig },
      );
      if (waitUntil) {
        waitUntil(fanoutTask);
      } else {
        await fanoutTask;
      }
    } catch {
      // VAPID not configured locally — skip silently.
    }
  }

  return {
    success: true,
    intent: "createSpoon",
    spoon: { id: result.spoon.id },
    isOriginCook: result.isOriginCook,
  };
}

function optionalFormText(formData: FormData, field: string): string | undefined {
  const value = formData.get(field);
  return typeof value === "string" ? value : undefined;
}

// An ISO 8601 date-time that says which timezone it is in: "Z" or a "+hh:mm" / "-hh:mm" offset.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

// "Cooked at" must be an instant. The browser sends one (~/lib/cooked-at); a bare datetime-local
// value ("2026-09-26T07:30") has no timezone, and this Worker runs in UTC, so reading it here
// would shift the cook by the cook's own offset. It is refused instead.
function parseOptionalCookedAt(value: FormDataEntryValue | null): Date | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  const trimmed = value.trim();
  const parsed = new Date(trimmed);
  if (!ISO_INSTANT.test(trimmed) || Number.isNaN(parsed.getTime())) {
    throw new Response("Invalid cookedAt: send an ISO 8601 instant with a timezone", { status: 400 });
  }
  return parsed;
}

async function validateAndStoreDirectRecipePhoto(
  photoFile: File,
  input: {
    bucket?: R2Bucket;
    userId: string;
    recipeId: string;
  },
) {
  const photoError = await validateImageFileForStorage(photoFile, {
    allowedTypes: RECIPE_IMAGE_TYPES,
    messages: {
      invalidType: FOOD_IMAGE_TYPE_MESSAGE,
      fileTooLarge: FOOD_IMAGE_SIZE_MESSAGE,
    },
  });
  if (photoError) {
    throw new SpoonValidationError(photoError);
  }
  return storeImage({
    bucket: input.bucket,
    file: photoFile,
    namespace: `recipes/${input.userId}/${input.recipeId}`,
  });
}

async function cleanupFirstPhotoCoverAttempt(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  input: {
    bucket?: R2Bucket;
    recipeId: string;
    coverId: string | null;
    spoonId: string | null;
    photoUrl: string | null;
  },
) {
  if (input.coverId) {
    await database.recipeCover.deleteMany({
      where: { id: input.coverId, recipeId: input.recipeId },
    }).catch(() => undefined);
  }
  if (input.spoonId) {
    await database.recipeSpoon.deleteMany({
      where: { id: input.spoonId, recipeId: input.recipeId },
    }).catch(() => undefined);
  }
  if (input.photoUrl) {
    await deleteStoredImage({ bucket: input.bucket, imageUrl: input.photoUrl }).catch(() => false);
  }
}

/** The editorial job for a first photo's cover; when the cover was made active, only while it still is. */
function firstPhotoStylization(input: {
  database: Awaited<ReturnType<typeof getRequestDb>>;
  userId: string;
  recipeId: string;
  coverId: string;
  photoUrl: string;
  recipeTitle: string;
  env: ScheduleSpoonStylizationInput["env"];
  bucket: ScheduleSpoonStylizationInput["bucket"];
  sourceType: "spoon" | "chef-upload";
  promptAddition: string | null;
  activateWhenReady: boolean;
}): ScheduleSpoonStylizationInput {
  return {
    db: input.database,
    userId: input.userId,
    recipeId: input.recipeId,
    coverId: input.coverId,
    rawPhotoUrl: input.photoUrl,
    recipeTitle: input.recipeTitle,
    env: input.env,
    bucket: input.bucket,
    sourceType: input.sourceType,
    promptAddition: input.promptAddition,
    activateWhenReady: input.activateWhenReady,
    suppressAutoActivation: !input.activateWhenReady,
    activationGuard: input.activateWhenReady
      ? { activeCoverId: input.coverId, activeCoverVariant: "image", coverMode: "manual" }
      : undefined,
  };
}

async function handleCreateFirstPhotoCover(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  userId: string,
  recipeId: string,
  recipe: {
    title: string;
  },
  formData: FormData,
  context: AppLoadContext,
) {
  const photoEntry = formData.get("photo");
  const photoFile = photoEntry instanceof File && photoEntry.size > 0 ? photoEntry : null;
  if (!photoFile) {
    throw new Response("Please select a photo to upload", { status: 400 });
  }

  const postAsSpoon = formData.get("postAsSpoon") === "true";
  const generateEditorial = formData.get("generateEditorial") !== "false";
  const activateWhenReady = formData.get("activateWhenReady") !== "false";
  const note = optionalFormText(formData, "note");
  const nextTime = optionalFormText(formData, "nextTime");
  const cookedAt = parseOptionalCookedAt(formData.get("cookedAt"));
  const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
  const { bucket, env, waitUntil } = getCloudflareCtx(context);
  const { sent, spoonId } = await coverJobIds(formData, { userId, recipeId, intent: "createFirstPhotoCover" });
  // A resubmit of a first photo that was saved answers as the first did, without storing the
  // photo or writing again; it starts the editorial job only if the first request never did.
  const replayed = await readReplayedCoverJob(database, recipeId, sent);
  if (replayed?.changed) return changedCoverJobAnswer(sent, replayed, { recipeId, intent: "createFirstPhotoCover", name: "This photo" });
  if (replayed) {
    if (generateEditorial && replayed.jobPending) {
      await runOrQueueSpoonCoverStylization(
        firstPhotoStylization({
          database, userId, recipeId, coverId: replayed.coverId, photoUrl: replayed.imageUrl, recipeTitle: recipe.title,
          env, bucket, sourceType: replayed.sourceSpoonId ? "spoon" : "chef-upload", promptAddition, activateWhenReady,
        }),
        waitUntil,
      );
    }
    return {
      success: true,
      intent: "createFirstPhotoCover",
      spoon: replayed.sourceSpoonId ? { id: replayed.sourceSpoonId } : null,
      coverId: replayed.coverId,
    };
  }
  let photoUrl: string | null = null;
  let sourceSpoonId: string | null = null;
  let coverId: string | null = null;

  try {
    if (postAsSpoon) {
      const spoonResult = await createSpoon(
        database,
        {
          id: spoonId,
          chefId: userId,
          recipeId,
          photoFile,
          note,
          nextTime,
          cookedAt,
        },
        { bucket },
      );
      photoUrl = spoonResult.spoon.photoUrl;
      sourceSpoonId = spoonResult.spoon.id;
    } else {
      photoUrl = await validateAndStoreDirectRecipePhoto(photoFile, {
        bucket,
        userId,
        recipeId,
      });
    }

    if (!photoUrl) {
      throw new Response("Please select a photo to upload", { status: 400 });
    }

    const sourceType = sourceSpoonId ? "spoon" : "chef-upload";
    const cover = await createCover(database, {
      id: sent.id,
      recipeId,
      imageUrl: photoUrl,
      sourceType,
      sourceSpoonId,
      status: generateEditorial ? "processing" : "ready",
      createdById: userId,
      sourceImageUrl: photoUrl,
      generationStatus: generateEditorial ? "processing" : "none",
      promptAddition,
    });
    coverId = cover.id;

    if (activateWhenReady) {
      await setActiveRecipeCover(database, {
        recipeId,
        coverId: cover.id,
        variant: "image",
      }, requestD1(context));
    }

    if (generateEditorial) {
      await runOrQueueSpoonCoverStylization(
        firstPhotoStylization({
          database, userId, recipeId, coverId: cover.id, photoUrl, recipeTitle: recipe.title,
          env, bucket, sourceType, promptAddition, activateWhenReady,
        }),
        waitUntil,
      );
    }

    return {
      success: true,
      intent: "createFirstPhotoCover",
      spoon: sourceSpoonId ? { id: sourceSpoonId } : null,
      coverId: cover.id,
    };
  } catch (error) {
    await cleanupFirstPhotoCoverAttempt(database, {
      bucket,
      recipeId,
      coverId,
      spoonId: sourceSpoonId,
      photoUrl,
    });
    return refusedSpoonAnswer(error, "createFirstPhotoCover");
  }
}

async function handleDeleteSpoon(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  userId: string,
  formData: FormData,
) {
  const spoonId = formData.get("spoonId");
  if (typeof spoonId !== "string" || !spoonId) {
    throw new Response("spoonId is required", { status: 400 });
  }
  await deleteSpoon(database, spoonId, userId).catch(spoonErrorToResponse);
  return { success: true };
}

// What a D1-handled intent answered. The action turns these into the same object literals the
// Prisma path returns, so the route's inferred action type (and the page's narrowing of it) is
// unchanged.
type CoverIntent = "setRecipeCover" | "setRecipeNoCover" | "archiveRecipeCover";

type RecipeDetailD1Answer =
  | { kind: "success" }
  | { kind: "coverChanged"; intent: CoverIntent }
  | { kind: "newCookbook"; newCookbook: { id: string; title: string } }
  | { kind: "response"; response: ReturnType<typeof data<{ error: string; intent: string }>> }
  | { kind: "cutover"; response: NonNullable<ReturnType<typeof productActivationPendingWebResponse>> }
  | { kind: "redirect"; response: Response };

type CoverJobIntent = "createCoverFromSpoon" | "generateRecipeCoverPlaceholder" | "regenerateRecipeCover";
/**
 * What a cover job's form writes (`sentForm`), and the cook's id for a first photo posted as a cook. The same submission
 * always names the same cover, so a resubmit after a 503 or a lost answer finds what the first one wrote instead of adding
 * a second cover and starting a second job, and one whose photo or words changed since is told so. The kind names the
 * recipe, the job and its target, so one form's token never names a cover another job made. Without a token, each
 * submission gets fresh ids.
 */
async function coverJobIds(
  formData: FormData,
  input: { userId: string; recipeId: string; intent: string; target?: string },
): Promise<{ sent: SentForm; spoonId: string }> {
  const kind = `cover:${input.recipeId}:${input.intent}:${input.target ?? ""}`;
  const sent = await sentForm(kind, input.userId, formData, "coverToken");
  return { sent, spoonId: await idForWriteToken(`${kind}:spoon`, input.userId, sent.id) };
}

/** A cover job an earlier submission of the same form wrote. */
type ReplayedCoverJob = {
  /** The id the earlier submission wrote under: the cover's, or a regeneration's own record (`regenerationRecordStatement`). */
  id: string;
  coverId: string;
  /** The form says something else now than when it was saved. */
  changed: boolean;
  imageUrl: string;
  sourceSpoonId: string | null;
  /** The cover still waits for a job that never started (the earlier request answered a 503). */
  jobPending: boolean;
};

function replayedCoverJob(sent: SentForm, cover: {
  id: string;
  coverId: string;
  imageUrl: string;
  sourceSpoonId: string | null;
  generationStatus: string;
  generationStartedAt: unknown;
  archivedAt: unknown;
}): ReplayedCoverJob {
  return {
    id: cover.id,
    coverId: cover.coverId,
    changed: cover.id !== sent.id,
    imageUrl: cover.imageUrl,
    sourceSpoonId: cover.sourceSpoonId,
    // A job marks its start; a cover still processing without that mark has none, so the replay starts one.
    jobPending: cover.generationStatus === "processing" && cover.generationStartedAt == null && cover.archivedAt == null,
  };
}

/**
 * The answer to a cover job sent again with another photo or other words than the ones its first send saved. Its link
 * opens Manage covers, where the saved cover is.
 */
function changedCoverJobAnswer<Intent extends CoverJobIntent | "createFirstPhotoCover">(
  sent: SentForm,
  { id, coverId }: ReplayedCoverJob,
  { recipeId, intent, name }: { recipeId: string; intent: Intent; name: string },
) {
  // The query makes the browser load the recipe, with the cover, even from the recipe's own page.
  return savedEarlierAnswer(sent, { id, name, href: `/recipes/${recipeId}?cover=${coverId}` }, { intent });
}

/**
 * What an earlier submission of the form wrote, or null. `regenerates` is the cover a regeneration starts from, whose
 * in-place regenerations are found by their record.
 */
async function readReplayedCoverJobOnD1(
  d1: D1ReadDatabase,
  recipeId: string,
  sent: SentForm,
  regenerates?: string,
): Promise<ReplayedCoverJob | null> {
  if (!sent.sameForm) return null;
  const { gte, lt } = sent.sameForm;
  const queries: D1Query[] = [[
    `SELECT "id", "id" AS "coverId", "imageUrl", "sourceSpoonId", "generationStatus", "generationStartedAt", "archivedAt"
     FROM "RecipeCover" WHERE "id" >= ? AND "id" < ? AND "recipeId" = ?`,
    gte,
    lt,
    recipeId,
  ]];
  if (regenerates) queries.push(regenerationRecordQuery(regenerates, sent.sameForm));
  const [row] = (await d1ReadBatch(d1, queries)).flat();
  return row ? replayedCoverJob(sent, row as Parameters<typeof replayedCoverJob>[1]) : null;
}

/**
 * Writes a cover job's batch, unless a submission of the same form already wrote one. When one lands first (its late commit
 * falling between this request's check and its write), answers that one as a replay instead of failing.
 */
async function writeCoverJobOnD1(
  d1: D1ReadDatabase,
  input: { recipeId: string; sent: SentForm; statements: D1Query[]; scope: string; inPlace?: string },
): Promise<ReplayedCoverJob | null> {
  const { recipeId, sent, inPlace } = input;
  const guard = sent.sameForm ? [d1Guard(...noRowInRange(inPlace ? "ApiIdempotencyKey" : "RecipeCover", sent.sameForm))] : [];
  try {
    await writeExistingRecipeOnD1(d1, recipeId, [...guard, ...input.statements], {
      scope: input.scope,
      committedWhen: inPlace
        ? sent.sameForm ? [`SELECT 1 AS "recorded" FROM "ApiIdempotencyKey" WHERE "id" = ?`, sent.id] : undefined
        : [`SELECT 1 AS "created" FROM "RecipeCover" WHERE "id" = ?`, sent.id],
    });
    return null;
  } catch (error) {
    const replayed = isD1Unavailable(error) ? null : await readReplayedCoverJobOnD1(d1, recipeId, sent, inPlace);
    if (replayed) return replayed;
    throw error;
  }
}

/** `readReplayedCoverJobOnD1` through Prisma. */
async function readReplayedCoverJob(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  recipeId: string,
  sent: SentForm,
  regenerates?: RecipeCover,
): Promise<ReplayedCoverJob | null> {
  if (!sent.sameForm) return null;
  const cover = await database.recipeCover.findFirst({ where: { id: sent.sameForm, recipeId } });
  if (cover) return replayedCoverJob(sent, { ...cover, coverId: cover.id });
  const record = regenerates && await database.apiIdempotencyKey.findFirst({ where: { id: sent.sameForm } });
  if (!record) return null;
  const started = regenerates.generationStartedAt?.getTime() !== record.createdAt.getTime();
  return replayedCoverJob(sent, { ...regenerates, id: record.id, coverId: regenerates.id, generationStartedAt: started || null });
}

/**
 * The chef's first photo as the recipe's cover, on D1: the owner check, then the photo stored
 * (as a cook's photo when it is posted as a cook, else as a recipe photo), then one guarded batch
 * with the cook, the cover and (when asked) the cover made active with its cookbooks touched. The
 * batch applies whole or not at all, so a failed write leaves only the stored photo to remove.
 * The editorial job runs after the answer and builds its own Prisma client.
 */
async function handleCreateFirstPhotoCoverOnD1(
  d1: D1ReadDatabase,
  userId: string,
  recipeId: string,
  formData: FormData,
  context: AppLoadContext,
) {
  const { recipe } = await readOwnedRecipeForCoverJobOnD1(d1, { recipeId, userId });
  const photoEntry = formData.get("photo");
  const photoFile = photoEntry instanceof File && photoEntry.size > 0 ? photoEntry : null;
  if (!photoFile) {
    throw new Response("Please select a photo to upload", { status: 400 });
  }

  const postAsSpoon = formData.get("postAsSpoon") === "true";
  const generateEditorial = formData.get("generateEditorial") !== "false";
  const activateWhenReady = formData.get("activateWhenReady") !== "false";
  const note = optionalFormText(formData, "note");
  const nextTime = optionalFormText(formData, "nextTime");
  const cookedAt = parseOptionalCookedAt(formData.get("cookedAt"));
  const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
  const { bucket, env, waitUntil } = getCloudflareCtx(context);
  const { sent, spoonId } = await coverJobIds(formData, { userId, recipeId, intent: "createFirstPhotoCover" });
  // A resubmit of a first photo that was saved answers as the first did, without storing the
  // photo or writing again; it starts the editorial job only if the first request never did.
  let replayed = await readReplayedCoverJobOnD1(d1, recipeId, sent);
  const changedAnswer = (earlier: ReplayedCoverJob) =>
    changedCoverJobAnswer(sent, earlier, { recipeId, intent: "createFirstPhotoCover", name: "This photo" });
  if (replayed?.changed) return changedAnswer(replayed);
  const coverId = sent.id;
  let photoUrl: string;
  let sourceSpoonId: string | null;
  if (replayed) {
    photoUrl = replayed.imageUrl;
    sourceSpoonId = replayed.sourceSpoonId;
  } else {
    let spoon: Awaited<ReturnType<typeof prepareSpoonContent>> | null;
    try {
      spoon = postAsSpoon
        ? await prepareSpoonContent({ chefId: userId, recipeId, photoFile, note, nextTime, cookedAt }, { bucket })
        : null;
      // prepareSpoonContent stores the photo file it is given, so a posted cook always has a photo URL.
      photoUrl = spoon ? spoon.photoUrl! : await validateAndStoreDirectRecipePhoto(photoFile, { bucket, userId, recipeId });
    } catch (error) {
      return refusedSpoonAnswer(error, "createFirstPhotoCover");
    }
    sourceSpoonId = spoon ? spoonId : null;
    const now = new Date();
    const writes: D1Query[] = [];
    if (spoon && sourceSpoonId) {
      writes.push(spoonInsertStatement(
        { id: sourceSpoonId, chefId: userId, recipeId, cookedAt: cookedAt ?? null, photoUrl, note: spoon.note, nextTime: spoon.nextTime },
        now,
      ));
    }
    writes.push(coverInsertStatement(
      {
        id: coverId,
        recipeId,
        imageUrl: photoUrl,
        sourceType: sourceSpoonId ? "spoon" : "chef-upload",
        sourceSpoonId,
        status: generateEditorial ? "processing" : "ready",
        createdById: userId,
        sourceImageUrl: photoUrl,
        generationStatus: generateEditorial ? "processing" : "none",
        promptAddition,
      },
      now,
    ));
    if (activateWhenReady) {
      writes.push(
        recipeUpdateStatement(recipeId, { activeCoverId: coverId, activeCoverVariant: "image", coverMode: "manual" }, now),
        cookbooksForRecipeTouchStatement(recipeId, now),
      );
    }
    const storedPhotoUrl = photoUrl;
    try {
      replayed = await writeCoverJobOnD1(d1, {
        recipeId, sent, statements: writes, scope: "cover.create_first_photo",
      });
    } catch (error) {
      // When the database was unavailable, a try may still have committed with the photo in it,
      // so the photo is kept (at worst unused) rather than deleted from under a saved cover.
      if (!isD1Unavailable(error)) await deleteStoredImage({ bucket, imageUrl: storedPhotoUrl }).catch(() => false);
      throw error;
    }
    if (replayed) {
      // An earlier submission's cover landed first: this request's copy of the photo is unused.
      await deleteStoredImage({ bucket, imageUrl: storedPhotoUrl }).catch(() => false);
      if (replayed.changed) return changedAnswer(replayed);
      photoUrl = replayed.imageUrl;
      sourceSpoonId = replayed.sourceSpoonId;
    }
  }
  const sourceType = sourceSpoonId ? "spoon" : "chef-upload";

  if (generateEditorial && (!replayed || replayed.jobPending)) {
    const later = backgroundWithRequestDb(context, waitUntil);
    await later((database) =>
      scheduleSpoonCoverStylization({
        db: database,
        userId,
        recipeId,
        coverId,
        rawPhotoUrl: photoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
        sourceType,
        promptAddition,
        activateWhenReady,
        suppressAutoActivation: !activateWhenReady,
        activationGuard: activateWhenReady
          ? { activeCoverId: coverId, activeCoverVariant: "image", coverMode: "manual" }
          : undefined,
      }),
    );
  }

  return {
    success: true,
    intent: "createFirstPhotoCover",
    spoon: sourceSpoonId ? { id: sourceSpoonId } : null,
    coverId,
  };
}

const COVER_JOB_INTENTS: ReadonlySet<unknown> = new Set<CoverJobIntent>([
  "createCoverFromSpoon",
  "generateRecipeCoverPlaceholder",
  "regenerateRecipeCover",
]);

function formId(formData: FormData, field: string): string | undefined {
  const value = formData.get(field);
  return typeof value === "string" && value ? value : undefined;
}

/**
 * The owner's cover jobs on D1: the cover row is written in one guarded batch and its stylization
 * or placeholder job runs after the answer, building the request's Prisma client only when it
 * starts. Answers as the Prisma path does, in its order: 404 and 403 for the recipe, then the
 * job's own 400 and 404.
 */
async function handleCoverJobOnD1(
  d1: D1ReadDatabase,
  intent: CoverJobIntent,
  userId: string,
  recipeId: string,
  formData: FormData,
  context: AppLoadContext,
) {
  const spoonId = intent === "createCoverFromSpoon" ? formId(formData, "spoonId") : undefined;
  const coverId = intent === "regenerateRecipeCover" ? formId(formData, "coverId") : undefined;
  const { recipe, spoon, cover } = await readOwnedRecipeForCoverJobOnD1(d1, { recipeId, userId, spoonId, coverId });

  const activateWhenReady = formData.get("activateWhenReady") === "true";
  const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
  const activationGuard = activateWhenReady
    ? { activeCoverId: recipe.activeCoverId, activeCoverVariant: recipe.activeCoverVariant, coverMode: recipe.coverMode }
    : undefined;
  const { bucket, env, waitUntil } = getCloudflareCtx(context);
  const later = backgroundWithRequestDb(context, waitUntil);
  const now = new Date();
  const changedAnswer = (sent: SentForm, earlier: ReplayedCoverJob) =>
    changedCoverJobAnswer(sent, earlier, { recipeId, intent, name: "This cover" });

  if (intent === "createCoverFromSpoon") {
    if (!spoonId) throw new Response("spoonId is required", { status: 400 });
    if (!spoon) throw new Response("Spoon photo not found", { status: 404 });
    const { sent } = await coverJobIds(formData, { userId, recipeId, intent, target: spoon.id });
    const newCoverId = sent.id;
    const replayed = await readReplayedCoverJobOnD1(d1, recipeId, sent) ?? await writeCoverJobOnD1(d1, {
      recipeId,
      sent,
      scope: "cover.create_from_spoon",
      statements: [
        coverInsertStatement(
          {
            id: newCoverId,
            recipeId,
            imageUrl: spoon.photoUrl,
            sourceType: "spoon",
            sourceSpoonId: spoon.id,
            status: "processing",
            createdById: userId,
            sourceImageUrl: spoon.photoUrl,
            generationStatus: "processing",
            promptAddition,
          },
          now,
        ),
      ],
    });
    if (replayed?.changed) return changedAnswer(sent, replayed);
    if (replayed && !replayed.jobPending) return { success: true, intent, coverId: newCoverId };
    await later((database) =>
      scheduleSpoonCoverStylization({
        db: database,
        userId,
        recipeId,
        coverId: newCoverId,
        rawPhotoUrl: spoon.photoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
        promptAddition,
        activateWhenReady,
        suppressAutoActivation: !activateWhenReady,
        activationGuard,
      }),
    );
    return { success: true, intent, coverId: newCoverId };
  }

  if (intent === "generateRecipeCoverPlaceholder") {
    const { sent } = await coverJobIds(formData, { userId, recipeId, intent });
    const newCoverId = sent.id;
    const replayed = await readReplayedCoverJobOnD1(d1, recipeId, sent) ?? await writeCoverJobOnD1(d1, {
      recipeId,
      sent,
      scope: "cover.create_placeholder",
      statements: [
        coverInsertStatement(
          {
            id: newCoverId,
            recipeId,
            imageUrl: "",
            sourceType: "ai-placeholder",
            sourceSpoonId: null,
            status: "processing",
            createdById: userId,
            sourceImageUrl: null,
            generationStatus: "processing",
            promptAddition,
          },
          now,
        ),
      ],
    });
    if (replayed?.changed) return changedAnswer(sent, replayed);
    if (replayed && !replayed.jobPending) return { success: true, intent, coverId: newCoverId };
    await later((database) =>
      startAiPlaceholderCover({
        db: database,
        userId,
        recipeId,
        coverId: newCoverId,
        title: recipe.title,
        description: recipe.description,
        env,
        bucket,
        promptAddition,
        activateWhenReady,
        activationGuard,
      }),
    );
    return { success: true, intent, coverId: newCoverId };
  }

  if (!coverId) throw new Response("coverId is required", { status: 400 });
  if (!cover) throw new Response("Cover not found", { status: 404 });
  if (cover.status === "archived" || cover.archivedAt) {
    throw new Response("Archived covers cannot be regenerated", { status: 400 });
  }
  const rawPhotoUrl = cover.sourceImageUrl || cover.imageUrl;
  if (!rawPhotoUrl.trim()) throw new Response("Cover has no source image", { status: 400 });
  const { sent } = await coverJobIds(formData, { userId, recipeId, intent, target: cover.id });
  const regeneration = coverRegenerationStatement(cover, { createdById: userId, rawPhotoUrl, promptAddition, childCoverId: sent.id }, now);
  const inPlace = regeneration.parentCoverId ? undefined : cover.id;
  const replayed = await readReplayedCoverJobOnD1(d1, recipeId, sent, cover.id) ?? await writeCoverJobOnD1(d1, {
    recipeId,
    sent,
    statements: inPlace && sent.sameForm
      ? [regeneration.statement, regenerationRecordStatement({ id: sent.id, userId }, now)]
      : [regeneration.statement],
    scope: "cover.regenerate",
    inPlace,
  });
  if (replayed?.changed) return changedAnswer(sent, replayed);
  // A cover regenerated in place may have its styled image by now, so the earlier submission says which cover it was.
  const regeneratedId = replayed?.coverId ?? regeneration.coverId;
  if (replayed && !replayed.jobPending) return { success: true, intent, coverId: regeneratedId };
  await later((database) =>
    scheduleSpoonCoverStylization({
      db: database,
      userId,
      recipeId,
      coverId: regeneratedId,
      rawPhotoUrl,
      recipeTitle: recipe.title,
      env,
      bucket,
      sourceType: cover.sourceType === "spoon" ? "spoon" : "chef-upload",
      parentCoverId: regeneration.parentCoverId,
      promptAddition,
      activateWhenReady,
      suppressAutoActivation: !activateWhenReady,
      activationGuard,
    }),
  );
  return { success: true, intent, coverId: regeneratedId };
}

function activeCoverChoice(formData: FormData, recipeId: string) {
  const coverId = formData.get("coverId");
  const variant = formData.get("variant");
  if (typeof coverId !== "string" || !coverId) {
    throw new Response("coverId is required", { status: 400 });
  }
  if (variant !== "image" && variant !== "stylized") {
    throw new Response("Invalid cover variant", { status: 400 });
  }
  return { recipeId, coverId, variant: variant as RecipeCoverVariant };
}

function assertNoCoverConfirmed(formData: FormData): void {
  if (formData.get("confirmNoCover") !== "true") {
    throw new Response("confirmNoCover is required", { status: 400 });
  }
}

function archiveCoverChoice(formData: FormData, recipeId: string) {
  const coverId = formData.get("coverId");
  if (typeof coverId !== "string" || !coverId) {
    throw new Response("coverId is required", { status: 400 });
  }
  const replacementCoverId = formData.get("replacementCoverId");
  const replacementVariant = formData.get("replacementVariant");
  if (
    typeof replacementCoverId === "string" &&
    replacementCoverId &&
    replacementVariant !== "image" &&
    replacementVariant !== "stylized"
  ) {
    throw new Response("replacementVariant is required", { status: 400 });
  }
  return {
    recipeId,
    coverId,
    replacementCoverId: typeof replacementCoverId === "string" && replacementCoverId ? replacementCoverId : null,
    replacementVariant: replacementVariant === "image" || replacementVariant === "stylized" ? replacementVariant : null,
    confirmNoCover: formData.get("confirmNoCover") === "true",
  } as const;
}

// The recipe owner's cover choices on D1, after the same owner checks as the Prisma path.
async function handleCoverChoiceOnD1(
  d1: D1ReadDatabase,
  intent: CoverIntent,
  userId: string,
  recipeId: string,
  formData: FormData,
): Promise<RecipeDetailD1Answer> {
  await assertOwnedActiveRecipeOnD1(d1, { recipeId, userId });
  if (intent === "setRecipeCover") {
    await activateRecipeCoverOnD1(d1, activeCoverChoice(formData, recipeId));
  } else if (intent === "setRecipeNoCover") {
    assertNoCoverConfirmed(formData);
    // One atomic batch: the cleared cover (with the recipe touch) and the cookbook touch.
    const updatedAt = new Date();
    await writeExistingRecipeOnD1(d1, recipeId, [
      recipeUpdateStatement(recipeId, { activeCoverId: null, activeCoverVariant: null, coverMode: "none" }, updatedAt),
      cookbooksForRecipeTouchStatement(recipeId, updatedAt),
    ], { scope: "cover.clear" });
  } else {
    const input = archiveCoverChoice(formData, recipeId);
    try {
      await archiveRecipeCoverOnD1(d1, input);
    } catch (error) {
      // The database being briefly unavailable is not a bad request: the action answers it with
      // a retryable 503.
      if (isD1Unavailable(error)) throw error;
      throw new Response((error as Error).message, { status: 400 });
    }
  }
  return { kind: "coverChanged", intent };
}

/** Tells the recipe's chef that someone saved it to a cookbook, after the answer when the host allows it. */
async function notifyCookbookSave(context: AppLoadContext, db: NotificationDb, userId: string, recipeId: string) {
  const { env, vapidEnv, nativePushEnv, waitUntil } = getCloudflareCtx(context);
  const postHogConfig = resolvePostHogServerConfig(env ?? {});
  try {
    const deps = {
      vapid: getVapidConfig(vapidEnv),
      nativePush: getNativePushConfig(nativePushEnv),
      waitUntil,
      postHogConfig,
    };
    const notify = () => notifyCookbookSaveOfMine(db, { recipeId, actorId: userId }, deps);
    if (waitUntil) waitUntil(deferBackgroundTask(notify));
    else await notify();
  } catch {
    // VAPID not configured locally: skip silently.
  }
}

const COVER_INTENTS: ReadonlySet<unknown> = new Set<CoverIntent>(["setRecipeCover", "setRecipeNoCover", "archiveRecipeCover"]);

// The intents that run on D1 alone. Anything else (or a cookbook intent without a cookbook id,
// which falls through to the owner checks below as before) returns null.
async function handleRecipeDetailActionOnD1(
  d1: D1ReadDatabase,
  intent: FormDataEntryValue | null,
  userId: string,
  recipeId: string,
  formData: FormData,
  context: AppLoadContext,
): Promise<RecipeDetailD1Answer | null> {
  if (COVER_INTENTS.has(intent)) {
    return handleCoverChoiceOnD1(d1, intent as CoverIntent, userId, recipeId, formData);
  }

  if (intent === "deleteSpoon") {
    const spoonId = formData.get("spoonId");
    if (typeof spoonId !== "string" || !spoonId) {
      throw new Response("spoonId is required", { status: 400 });
    }
    await deleteSpoonOnD1(d1, { userId, spoonId }).catch(spoonErrorToResponse);
    return { kind: "success" };
  }

  if (intent === "delete") {
    try {
      await deleteRecipeOnD1(d1, { recipeId, userId });
    } catch (error) {
      // Deleted already, by a first press whose answer was lost or in another tab: it ends as that one did.
      const alreadyGone = error instanceof Response && error.status === 404 && await isOwnDeletedRecipeOnD1(d1, { recipeId, userId });
      if (!alreadyGone) throw error;
    }
    return { kind: "redirect", response: redirect("/recipes") };
  }

  try {
    if (intent === "createCookbookAndSave") {
      const title = formData.get("title")?.toString()?.trim();
      if (!title) {
        await assertActiveRecipeOnD1(d1, recipeId, userId);
        return { kind: "response", response: data({ error: "Title is required", intent: "createCookbookAndSave" }, { status: 400 }) };
      }
      if (containsObjectionableContent(title)) {
        await assertActiveRecipeOnD1(d1, recipeId, userId);
        return { kind: "response", response: data({ error: OBJECTIONABLE_CONTENT_MESSAGE, intent: "createCookbookAndSave" }, { status: 400 }) };
      }
      try {
        // Sent again after a lost answer, the form finds the cookbook its first send made.
        const sent = await sentForm(`cookbook-with-recipe:${recipeId}`, userId, formData, "cookbookToken");
        const { savedEarlier, ...newCookbook } = await createCookbookWithRecipeOnD1(d1, { userId, recipeId, title, id: sent.id, sameForm: sent.sameForm });
        if (savedEarlier && newCookbook.id !== sent.id) {
          const earlier = { id: newCookbook.id, name: `“${newCookbook.title}”`, href: `/cookbooks/${newCookbook.id}` };
          return { kind: "response", response: savedEarlierAnswer(sent, earlier, { intent: "createCookbookAndSave", newCookbook }) };
        }
        if (!savedEarlier) await notifyCookbookSave(context, notificationDbOnD1(d1), userId, recipeId);
        return { kind: "newCookbook", newCookbook };
      } catch (error) {
        if (isCookbookTitleUniqueConflict(error)) {
          return {
            kind: "response",
            response: data({ error: "You already have a cookbook with this title", intent: "createCookbookAndSave" }, { status: 400 }),
          };
        }
        throw error;
      }
    }

    const cookbookId = formData.get("cookbookId")?.toString();
    if ((intent === "addToCookbook" || intent === "removeFromCookbook") && cookbookId) {
      const input = { userId, cookbookId, recipeId };
      if (intent === "removeFromCookbook") await removeRecipeFromCookbookOnD1(d1, input);
      else if (await addRecipeToCookbookOnD1(d1, input)) await notifyCookbookSave(context, notificationDbOnD1(d1), userId, recipeId);
      return { kind: "success" };
    }
  } catch (error) {
    const cutoverResponse = productActivationPendingWebResponse(error);
    if (cutoverResponse) return { kind: "cutover", response: cutoverResponse };
    throw error;
  }

  return null;
}

export async function handleRecipeDetailAction({ request, params, context }: RecipeDetailRouteArgs) {
  const userId = await requireUserId(request, "/login", context.cloudflare?.env);
  // A spoon photo is the only large field, so the body is read through the image upload limit: an
  // oversized upload is refused before it is buffered whole.
  const formData = await imageUploadFormDataWithinLimit(request);
  if (!formData) {
    throw new Response(FOOD_IMAGE_SIZE_MESSAGE, { status: 413 });
  }
  try {
    return await handleRecipeDetailIntent(userId, params.id, formData, context);
  } catch (error) {
    // The database was briefly unavailable: answer a retryable 503 the page shows where the user
    // acted, with their input still there, instead of replacing the page with a 500.
    const unavailable = d1UnavailableWebResponse(error, formData.get("intent"));
    if (unavailable) return unavailable;
    throw error;
  }
}

async function handleRecipeDetailIntent(
  userId: string,
  id: string,
  formData: FormData,
  context: AppLoadContext,
) {
  const intent = formData.get("intent");
  if (intent === "saveRecipeView") return handleSaveRecipeView(context, userId, formData);

  // With a D1 binding, the everyday actions run as one D1 batch each and never build a Prisma
  // client (a request's Prisma client can hang in a poisoned isolate).
  const d1 = requestD1(context);
  if (intent === "saveRecipe" || intent === "unsaveRecipe") {
    const db = d1 ?? await getRequestDb(context);
    if (intent === "unsaveRecipe") await unsaveRecipe(db, { userId, recipeId: id });
    else if (!await saveRecipe(db, { userId, recipeId: id })) throw new Response("Recipe not found", { status: 404 });
    return { success: true, intent };
  }
  if (d1 && intent === "createSpoon") {
    return handleCreateSpoonOnD1(d1, userId, id, formData, context);
  }
  if (d1 && intent === "createFirstPhotoCover") {
    return handleCreateFirstPhotoCoverOnD1(d1, userId, id, formData, context);
  }
  if (d1 && COVER_JOB_INTENTS.has(intent)) {
    return handleCoverJobOnD1(d1, intent as CoverJobIntent, userId, id, formData, context);
  }
  if (d1) {
    const answered = await handleRecipeDetailActionOnD1(d1, intent, userId, id, formData, context);
    if (answered?.kind === "success") return { success: true };
    if (answered?.kind === "coverChanged") return { success: true, intent: answered.intent };
    if (answered?.kind === "newCookbook") {
      return { success: true, newCookbook: { id: answered.newCookbook.id, title: answered.newCookbook.title } };
    }
    if (answered) return answered.response;
  }

  const database = await getRequestDb(context);

  if (intent === "createSpoon") {
    return handleCreateSpoon(database, userId, id, formData, context);
  }

  if (intent === "deleteSpoon") {
    return handleDeleteSpoon(database, userId, formData);
  }

  if (intent === "createCookbookAndSave") {
    await assertActiveRecipe(database, id, userId);

    // Validation failures are answered, not thrown, so the Save dialog shows them instead of the
    // route's error boundary replacing the recipe page.
    const title = formData.get("title")?.toString()?.trim();
    if (!title) {
      return data({ error: "Title is required", intent: "createCookbookAndSave" }, { status: 400 });
    }
    if (containsObjectionableContent(title)) {
      return data({ error: OBJECTIONABLE_CONTENT_MESSAGE, intent: "createCookbookAndSave" }, { status: 400 });
    }
    let newCookbook: { id: string; title: string };
    try {
      newCookbook = await createCookbookWithRecipe({
        database,
        nativeDatabase: asCompatibleCookbookD1Database(context.cloudflare?.env?.DB),
        title,
        userId,
        recipeId: id,
      });
    } catch (error) {
      const cutoverResponse = productActivationPendingWebResponse(error);
      if (cutoverResponse) {
        return cutoverResponse;
      }
      // A title the user already has is their mistake to fix in the Save dialog, not a crash.
      if (isCookbookTitleUniqueConflict(error)) {
        return data(
          { error: "You already have a cookbook with this title", intent: "createCookbookAndSave" },
          { status: 400 },
        );
      }
      throw error;
    }
    await notifyCookbookSave(context, database, userId, id);
    return { success: true, newCookbook: { id: newCookbook.id, title: newCookbook.title } };
  }

  if (intent === "addToCookbook" || intent === "removeFromCookbook") {
    const cookbookId = formData.get("cookbookId")?.toString();
    if (cookbookId) {
      const cookbook = await database.cookbook.findUnique({
        where: { id: cookbookId },
        select: { authorId: true },
      });
      if (!cookbook || cookbook.authorId !== userId) {
        throw new Response("Unauthorized", { status: 403 });
      }

      if (intent === "removeFromCookbook") {
        try {
          await removeRecipeFromCookbook({
            database,
            nativeDatabase: asCompatibleCookbookD1Database(context.cloudflare?.env?.DB),
            cookbookId,
            recipeId: id,
          });
        } catch (error) {
          const cutoverResponse = productActivationPendingWebResponse(error);
          if (cutoverResponse) {
            return cutoverResponse;
          }
          throw error;
        }
        return { success: true };
      }

      await assertActiveRecipe(database, id, userId);

      try {
        const added = await addRecipeToCookbook({
          database,
          nativeDatabase: asCompatibleCookbookD1Database(context.cloudflare?.env?.DB),
          cookbookId,
          recipeId: id,
          userId,
        });
        if (added) await notifyCookbookSave(context, database, userId, id);
        return { success: true };
      } catch (error) {
        const cutoverResponse = productActivationPendingWebResponse(error);
        if (cutoverResponse) {
          return cutoverResponse;
        }
        throw error;
      }
    }
  }

  const recipe = await database.recipe.findUnique({
    where: { id },
    select: {
      chefId: true,
      deletedAt: true,
      title: true,
      description: true,
      activeCoverId: true,
      activeCoverVariant: true,
      coverMode: true,
    },
  });

  // With a D1 binding a repeated delete was answered on D1 above; this is the fallback.
  if (intent === "delete" && recipe?.deletedAt && recipe.chefId === userId) return redirect("/recipes");

  if (!recipe || recipe.deletedAt) {
    throw new Response("Recipe not found", { status: 404 });
  }

  if (recipe.chefId !== userId) {
    throw new Response("Unauthorized", { status: 403 });
  }

  // With a D1 binding the first photo was answered on D1 above; this is the fallback.
  if (intent === "createFirstPhotoCover") {
    return handleCreateFirstPhotoCover(database, userId, id, recipe, formData, context);
  }

  // With a D1 binding the cover choices were answered on D1 above; these are the fallbacks.
  if (intent === "setRecipeCover") {
    await setActiveRecipeCover(database, activeCoverChoice(formData, id));
    return { success: true, intent: "setRecipeCover" };
  }

  if (intent === "setRecipeNoCover") {
    assertNoCoverConfirmed(formData);
    const updatedAt = new Date();
    await database.$transaction(async (tx) => {
      await tx.recipe.update({
        where: { id },
        data: {
          activeCoverId: null,
          activeCoverVariant: null,
          coverMode: "none",
          updatedAt,
        },
      });
      await touchNativeSyncRecipeAndContainingCookbooks(tx, id, updatedAt);
    });
    return { success: true, intent: "setRecipeNoCover" };
  }

  // With a D1 binding the cover jobs were answered on D1 above; these are the fallbacks.
  if (intent === "createCoverFromSpoon") {
    const spoonId = formData.get("spoonId");
    const activateWhenReady = formData.get("activateWhenReady") === "true";
    const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
    if (typeof spoonId !== "string" || !spoonId) {
      throw new Response("spoonId is required", { status: 400 });
    }
    const spoon = await database.recipeSpoon.findFirst({
      where: { id: spoonId, recipeId: id, deletedAt: null, photoUrl: { not: null } },
      select: { id: true, photoUrl: true },
    });
    if (!spoon?.photoUrl) {
      throw new Response("Spoon photo not found", { status: 404 });
    }
    const { bucket, env, waitUntil } = getCloudflareCtx(context);
    const { sent } = await coverJobIds(formData, { userId, recipeId: id, intent, target: spoon.id });
    const replayed = await readReplayedCoverJob(database, id, sent);
    if (replayed?.changed) return changedCoverJobAnswer(sent, replayed, { recipeId: id, intent, name: "This cover" });
    if (replayed && !replayed.jobPending) return { success: true, intent: "createCoverFromSpoon", coverId: sent.id };
    const cover = replayed ? { id: sent.id } : await createCover(database, {
      id: sent.id,
      recipeId: id,
      imageUrl: spoon.photoUrl,
      sourceType: "spoon",
      sourceSpoonId: spoon.id,
      status: "processing",
      createdById: userId,
      sourceImageUrl: spoon.photoUrl,
      generationStatus: "processing",
      promptAddition,
    });
    await runOrQueueSpoonCoverStylization(
      {
        db: database,
        userId,
        recipeId: id,
        coverId: cover.id,
        rawPhotoUrl: spoon.photoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
        promptAddition,
        activateWhenReady,
        suppressAutoActivation: !activateWhenReady,
        activationGuard: activateWhenReady
          ? {
              activeCoverId: recipe.activeCoverId,
              activeCoverVariant: recipe.activeCoverVariant,
              coverMode: recipe.coverMode,
            }
          : undefined,
      },
      waitUntil,
    );
    return { success: true, intent: "createCoverFromSpoon", coverId: cover.id };
  }

  if (intent === "generateRecipeCoverPlaceholder") {
    const activateWhenReady = formData.get("activateWhenReady") === "true";
    const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
    const { bucket, env, waitUntil } = getCloudflareCtx(context);
    const { sent } = await coverJobIds(formData, { userId, recipeId: id, intent });
    const replayed = await readReplayedCoverJob(database, id, sent);
    if (replayed?.changed) return changedCoverJobAnswer(sent, replayed, { recipeId: id, intent, name: "This cover" });
    if (replayed && !replayed.jobPending) {
      return { success: true, intent: "generateRecipeCoverPlaceholder", coverId: sent.id };
    }
    const cover = replayed ? { id: sent.id } : await createCover(database, {
      id: sent.id,
      recipeId: id,
      imageUrl: "",
      sourceType: "ai-placeholder",
      sourceSpoonId: null,
      status: "processing",
      createdById: userId,
      sourceImageUrl: null,
      generationStatus: "processing",
      promptAddition,
    });
    await runOrQueueAiPlaceholderCover(
      {
        db: database,
        userId,
        recipeId: id,
        coverId: cover.id,
        title: recipe.title,
        description: recipe.description,
        env,
        bucket,
        promptAddition,
        activateWhenReady,
        activationGuard: activateWhenReady
          ? {
              activeCoverId: recipe.activeCoverId,
              activeCoverVariant: recipe.activeCoverVariant,
              coverMode: recipe.coverMode,
            }
          : undefined,
      },
      waitUntil,
    );
    return { success: true, intent: "generateRecipeCoverPlaceholder", coverId: cover.id };
  }

  if (intent === "regenerateRecipeCover") {
    const coverId = formData.get("coverId");
    const activateWhenReady = formData.get("activateWhenReady") === "true";
    const promptAddition = sanitizeImagePromptAddition(optionalFormText(formData, "promptAddition"));
    if (typeof coverId !== "string" || !coverId) {
      throw new Response("coverId is required", { status: 400 });
    }
    const cover = await database.recipeCover.findFirst({
      where: { id: coverId, recipeId: id },
    });
    if (!cover) {
      throw new Response("Cover not found", { status: 404 });
    }
    if (cover.status === "archived" || cover.archivedAt) {
      throw new Response("Archived covers cannot be regenerated", { status: 400 });
    }
    const rawPhotoUrl = cover.sourceImageUrl || cover.imageUrl;
    if (!rawPhotoUrl.trim()) {
      throw new Response("Cover has no source image", { status: 400 });
    }
    const { bucket, env, waitUntil } = getCloudflareCtx(context);
    const { sent } = await coverJobIds(formData, { userId, recipeId: id, intent, target: cover.id });
    const replayed = await readReplayedCoverJob(database, id, sent, cover);
    if (replayed?.changed) return changedCoverJobAnswer(sent, replayed, { recipeId: id, intent, name: "This cover" });
    if (replayed && !replayed.jobPending) return { success: true, intent: "regenerateRecipeCover", coverId: replayed.coverId };
    const startedAt = new Date();
    const regeneration = replayed
      ? { coverId: replayed.coverId, parentCoverId: cover.stylizedImageUrl ? cover.id : undefined }
      : await startRecipeCoverRegeneration(database, cover, { createdById: userId, rawPhotoUrl, promptAddition, childCoverId: sent.id, startedAt });
    if (!replayed && sent.sameForm && !regeneration.parentCoverId) {
      await database.apiIdempotencyKey.create({ data: regenerationRecord({ id: sent.id, userId }, startedAt) });
    }
    await runOrQueueSpoonCoverStylization(
      {
        db: database,
        userId,
        recipeId: id,
        coverId: regeneration.coverId,
        rawPhotoUrl,
        recipeTitle: recipe.title,
        env,
        bucket,
        sourceType: cover.sourceType === "spoon" ? "spoon" : "chef-upload",
        parentCoverId: regeneration.parentCoverId,
        promptAddition,
        activateWhenReady,
        suppressAutoActivation: !activateWhenReady,
        activationGuard: activateWhenReady
          ? {
              activeCoverId: recipe.activeCoverId,
              activeCoverVariant: recipe.activeCoverVariant,
              coverMode: recipe.coverMode,
            }
          : undefined,
      },
      waitUntil,
    );
    return { success: true, intent: "regenerateRecipeCover", coverId: regeneration.coverId };
  }

  if (intent === "archiveRecipeCover") {
    const input = archiveCoverChoice(formData, id);
    try {
      await archiveRecipeCover(database, input);
    } catch (error) {
      throw new Response((error as Error).message, { status: 400 });
    }
    return { success: true, intent: "archiveRecipeCover" };
  }

  // With a D1 binding the delete was answered on D1 above; this is the fallback.
  if (intent === "delete") {
    const deletedAt = new Date();
    await database.$transaction([
      database.recipe.update({
        where: { id },
        data: { deletedAt, updatedAt: deletedAt },
      }),
      nativeSyncTombstoneUpsertOperation(database, {
        accountId: userId,
        resourceType: "recipe",
        resourceId: id,
        title: recipe.title,
        deletedAt,
        updatedAt: deletedAt,
      }),
    ]);

    return redirect("/recipes");
  }

  return null;
}

/**
 * How a write on an existing recipe runs again after a transient D1 error. An idempotent write
 * (one that sets fixed values) names only its scope; one that creates a cover also names the
 * cover's id, chosen before the first try, and after an ambiguous failure the cover's presence
 * says whether the earlier try (an atomic batch) committed.
 */
interface ExistingRecipeWriteRetry {
  scope: string;
  /**
   * A read that returns a row only when the earlier try committed, such as the cover it made or
   * the recipe deleted at this request's time.
   */
  committedWhen?: D1Query;
}

// One atomic batch: the soft delete and its native sync tombstone. A try that runs again
// after the earlier one committed finds the recipe already deleted and fails its guard; the
// recipe deleted at this request's own time says the earlier try committed.
async function deleteRecipeOnD1(d1: D1ReadDatabase, { recipeId, userId }: { recipeId: string; userId: string }) {
  const { title } = await assertOwnedActiveRecipeOnD1(d1, { recipeId, userId });
  const deletedAt = new Date();
  const deletedAtValue = d1Timestamp(deletedAt);
  await writeExistingRecipeOnD1(d1, recipeId, [
    [`UPDATE "Recipe" SET "deletedAt" = ?, "updatedAt" = ? WHERE "id" = ?`, deletedAtValue, deletedAtValue, recipeId],
    nativeSyncTombstoneUpsertStatement({
      accountId: userId,
      resourceType: "recipe",
      resourceId: recipeId,
      title,
      deletedAt,
      updatedAt: deletedAt,
    }),
  ], {
    scope: "recipe.delete",
    committedWhen: [`SELECT 1 AS "deleted" FROM "Recipe" WHERE "id" = ? AND "deletedAt" = ?`, recipeId, deletedAtValue],
  });
}

/**
 * Runs a recipe page write as one atomic D1 batch that first re-checks the recipe still
 * exists; if it was removed after the page's checks, nothing applies and the answer is 404.
 */
async function writeExistingRecipeOnD1(
  d1: D1ReadDatabase,
  recipeId: string,
  statements: D1Query[],
  retry: ExistingRecipeWriteRetry,
) {
  const write = async () => {
    await d1WriteBatch(d1, [recipeActiveGuard(recipeId), ...statements]);
    return true as const;
  };
  const committedWhen = retry.committedWhen;
  try {
    await retryD1Write({
      scope: retry.scope,
      applied: committedWhen
        ? async () => {
          const [rows] = await d1ReadBatch(d1, [committedWhen]);
          return rows.length > 0 ? (true as const) : null;
        }
        : undefined,
    }, write);
  } catch (error) {
    if (isD1GuardFailure(error)) throw new Response("Recipe not found", { status: 404 });
    throw error;
  }
}

// A recipe the chef may not read answers as one that is gone.
async function assertActiveRecipe(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  recipeId: string,
  userId: string,
) {
  const recipe = await database.recipe.findFirst({
    where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await recipeViewerFor(userId, { db: database })) },
    select: { id: true },
  });
  if (!recipe) {
    throw new Response("Recipe not found", { status: 404 });
  }
}
