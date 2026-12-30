import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import { agentConnectionScopeFix } from "~/lib/oauth-scope-labels";
import { settleStuckCoverGenerations, stuckCoverStore } from "~/lib/recipe-cover-stuck.server";
import { buildAccountExport } from "~/lib/account-export.server";
import { gateAccountCreation, type ServerAccessEnv } from "~/lib/server-access.server";
import { afterUniqueRace, D1WriteUnavailableError, formWriteToken, idForWriteToken, isD1Unavailable, retryD1Write } from "~/lib/d1-write-retry.server";
import type {
  Prisma,
  PrismaClient as PrismaClientType,
  ShoppingListItem,
} from "@prisma/client";
import {
  ApiAuthError,
  assertCanUseOwnerEmail,
  createApiCredentialForPrincipal,
  expandCredentialScopes,
  normalizeCredentialScopes,
  resolvePersonalTokenExpiry,
  requireApiPrincipal,
  type ApiPrincipal,
} from "~/lib/api-auth.server";
import {
  completeCommittedIdempotencyKey,
  idempotencyCompletionFailureSummary,
  hashIdempotencyRequest,
  idempotencyClientKey,
  IDEMPOTENCY_TTL_MS,
  reserveIdempotencyKey,
} from "~/lib/api-idempotency.server";
import {
  pollAgentConnection,
  startAgentConnection,
  type AgentConnectionRequester,
} from "~/lib/agent-connection.server";
import { validateActiveRecipeTitleUnique } from "~/lib/recipe-title-uniqueness.server";
import { RECIPE_PAGE_MAX_NOTES, recipePageData, recipePageText, recipePageTree, type RecipePageInput } from "~/domains/cooking";
import { changeCookProgress, readCookProgress, readRecipeView, type CookProgressEnv } from "~/domains/cooking/index.server";
import type { UnitSystem } from "~/domains/food-knowledge";
import {
  addToSharedList,
  checkOnSharedList,
  deleteSharedList,
  householdCaller,
  householdPlanScope,
  inviteLink,
  joinByLink,
  makeSharedList,
  nameHousehold,
  readHouseholds,
  readSharedList,
  removeFromSharedList,
  removeMember,
  setRole,
  sharedListForPlan,
  startHousehold,
  turnOffInvite,
  type HouseholdCaller,
} from "~/lib/household-tools.server";
import { canRead, DEFAULT_RECIPE_VISIBILITY, parseRecipeVisibility, readableRecipeWhere, RECIPE_VISIBILITY_INVALID, type RecipeViewer, type RecipeVisibility } from "~/domains/kitchen";
import {
  deleteNamedOrganizer,
  findOrganizedRecipes,
  findSmartCookbook,
  listOrganizersWithPrisma,
  makeSmartCookbook,
  mergeNamedOrganizers,
  organizeRecipeWithPrisma,
  recipeOrganizersWithPrisma,
  removeSmartCookbook,
  renameNamedOrganizer,
  retitleSmartCookbook,
  saveNewRecipeVisibility,
  saveRecipe,
  setSmartCookbookRules,
  smartCookbookListWithPrisma,
  smartCookbookPageWithPrisma,
  unsaveRecipe,
  type SmartCookbookView,
} from "~/domains/kitchen/index.server";
import { likeContainsSearch, type FlagEnv } from "~/domains/platform";
import { addEntry, feedLinkMadeAt, getWeek, isOnList, parseLocalDate, prismaFeedLinkStore, removeEntry, type PlanEntry, type PlanScope } from "~/domains/planning";
import { planStoreOn } from "~/domains/planning/index.server";
import { makeCalendarLink, removeCalendarLink, shopForDays, type PlanApiCaller } from "~/lib/api-v1-plan.server";
import { clearShoppingListOf, ownListForPlanOn } from "~/lib/shopping-list.server";
import { listCookingNow } from "~/lib/cooking-now.server";
import { matchesSavedRecipeQuery, readSavedRecipesWithPrisma } from "~/lib/collection-reads.server";
import { recipeViewerFor } from "~/lib/recipe-viewer.server";
import { cookRecipeVisibilityDefault } from "~/lib/recipe-create.server";
import { runAfterRecipeSave } from "~/lib/recipe-save-follow-up.server";
import { d1Binding, d1ReadBatch, type D1ReadDatabase } from "~/lib/d1-read.server";
import { changeRecipeLayout } from "~/lib/api-v1-recipe-layout.server";
import { API_V1_ERROR_STATUS } from "~/lib/api-v1-contract.server";
import { blockChef, hidesChef, hidesContent, listBlockedChefs, loadViewerHides, ModerationError, unblockChef, withoutHidden, type ViewerHides } from "~/lib/moderation.server";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  readNotificationPreferences,
  saveNotificationPreferences,
  setProfilePhoto,
  type NotificationPreferenceFlags,
  type ProfilePhotoStorage,
} from "~/domains/households-and-identity";
import { saveAccountIdentity } from "~/lib/account-identity.server";
import { normalizeUsername, USERNAME_HINT, usernameFormatError } from "~/lib/username";
import { chefActivity, chefRef, type ChefRef } from "~/lib/chef-activity.server";
import { DEFAULT_LIMIT as CHEF_LIST_PAGE, listFellowChefs, listKitchenVisitors, type FellowChefListResult } from "~/lib/fellow-chefs.server";
import { readChefProfileWithPrisma } from "~/lib/chef-profile-reads.server";
import { deleteNativeRecipe } from "~/lib/api-v1-recipe-writes.server";
import { d1Timestamp, d1WriteBatch, retryOnD1GuardFailure } from "~/lib/d1-write.server";
import { d1WriteOnceKey, type D1WriteOnceKey } from "~/lib/d1-write-once.server";
import { putShoppingListItemOnceOnD1, type D1ShoppingItemPut } from "~/lib/shopping-list-d1-actions.server";
import {
  applyRecipeStepsUpdateWithPrisma,
  loadCurrentRecipeSteps,
  planRecipeStepPatches,
  planRecipeStepsUpdate,
  earlierSteps,
  type StepPatch,
  type StepUpdate,
} from "~/lib/recipe-steps-update.server";
import {
  RecipeWriteInFlightError,
  type DedupedRecipeWriteRequest,
  RecipeWriteKeyConflictError,
  type RecipeWriteRecovery,
  runDedupedRecipeWrite,
} from "~/lib/recipe-write-dedupe.server";
import {
  activeRecipeTitleFreeGuard,
  cookbooksForRecipeTouchStatement,
  recipeActiveGuard,
  recipeInsertStatement,
  recipeStepsReplaceStatements,
  recipeUpdateStatement,
  type RecipeFields,
  type ReplacementStep,
} from "~/lib/recipe-d1-writes.server";
import {
  archiveRecipeCover,
  clearActiveRecipeCover,
  coverInsertStatement,
  createCover,
  startRecipeCoverRegeneration,
  getRecipeCoverDisplay,
  getRecipeCoverProvenanceLabel,
  setActiveRecipeCover,
  type RecipeCoverVariant,
} from "~/lib/recipe-cover.server";
import { uploadFoodImage, type FoodImageUploadNamespace, type FoodImageUploadResult } from "~/lib/image-upload-tools.server";
import { photoUploadIsUsable, photoUploadSigningSecret, PHOTO_UPLOAD_REFUSAL, startPhotoUpload, spendPhotoUpload } from "~/lib/photo-upload-link.server";
import { FOOD_IMAGE_TYPES } from "~/lib/recipe-image";
import { validateSpoonPhotoAssignment } from "~/lib/recipe-image-assignment.server";
import { touchNativeSyncCookbooksForRecipe } from "~/lib/native-sync-invalidation.server";
import { normalizeSearchScope, searchSpoonjoy } from "~/lib/search.server";
import {
  createSpoon as createRecipeSpoon,
  deleteSpoon as deleteRecipeSpoon,
  isOriginCookCandidate,
  listSpoonsByChef,
  listSpoonsForRecipe,
  updateSpoon as updateRecipeSpoon,
  SpoonValidationError,
  SpoonAuthError,
  SpoonNotFoundError,
} from "~/lib/recipe-spoon.server";
import {
  activateRecipeCoverWithBestAvailableVariant,
  sanitizeRecipeCoverPromptAddition,
  scheduleRecipeCoverStylization,
  scheduleRecipePlaceholderGeneration,
  validateRecipeCoverImageSource,
} from "~/lib/recipe-cover-service.server";
import type { ImageGenEnv, ImageGenRunner } from "~/lib/image-gen.server";
import {
  resolvePostHogServerConfig,
  type PostHogServerEnv,
} from "~/lib/analytics-server";
import * as recipeImport from "~/lib/recipe-import.server";
import {
  forkRecipe,
  ForkSourceNotFoundError,
  ForkTitleExhaustedError,
} from "~/lib/recipe-fork.server";
import {
  notifySpoonOnMyRecipe,
  notifyForkOfMyRecipe,
  notifyCookbookSaveOfMine,
} from "~/lib/notification-triggers.server";
import { fanoutFellowChefOriginCook } from "~/lib/notification-fanout.server";
import { getNativePushConfig, type NativePushEnv } from "~/lib/native-push.server";
import { getVapidConfig, type VapidEnv } from "~/lib/env.server";
import { retryD1Write as retryApiTokenRevoke } from "~/lib/d1-write-retry.server";
import { assertAcceptableText } from "~/lib/objectionable-terms";
import { declaredMcpTool } from "~/lib/mcp/declared-actions.server";
import { resolveIngredientAffordance } from "~/lib/ingredient-affordances";
import { parseDateTime } from "~/lib/date-time";
import { shoppingRecipeSources } from "~/lib/shopping-recipe-sources";

import {
  addRecipeToCookbook,
  asCompatibleCookbookD1Database,
  deleteCookbookWithTombstone,
  removeRecipeFromCookbook,
} from "~/lib/cookbook-membership-compat.server";
import {
  addShoppingListItem,
  asCompatibleD1Database,
  coalesceShoppingRecipeIngredients,
  createCompatibleShoppingListD1Batch,
  findCompatibleShoppingListItem,
  mergedShoppingItemQuantity,
  runCompatibleShoppingListBatch,
  type ShoppingListItemWritePlan,
} from "~/lib/shopping-list-mutations.server";

export interface SpoonjoyApiContext {
  db: PrismaClientType;
  principal?: ApiPrincipal | null;
  defaultOwnerEmail?: string;
  allowOwnerEmailFallback?: boolean;
  waitUntil?: (promise: Promise<unknown>) => void;
  env?: (ImageGenEnv & { DB?: unknown; SPOONJOY_BASE_URL?: string; SESSION_SECRET?: string; NODE_ENV?: string } & ServerAccessEnv & CookProgressEnv & VapidEnv & PostHogServerEnv & NonNullable<FlagEnv>) | null;
  bucket?: R2Bucket;
  imageGenRunner?: ImageGenRunner;
  allowLocalImageFallback?: boolean;
  logger?: Pick<Console, "error">;
  /** Network details of the caller, recorded on agent connection requests. Never verified. */
  requester?: AgentConnectionRequester | null;
}

/**
 * A tool declared once in actions/ (Ouro UI's action model): its name, description and input schema are the generated
 * MCP tool's, so the REST operation, its argument check and the MCP door all read one declaration.
 */
function declaredOperation(name: string): Pick<SpoonjoyApiOperation, "name" | "description" | "inputSchema"> {
  const tool = declaredMcpTool(name);
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
}

/** A declared tool's MCP title and annotations, from its consent class and hints. */
function declaredAnnotations(name: string): McpToolAnnotations {
  const tool = declaredMcpTool(name);
  return { title: tool.title, ...tool.annotations };
}

export interface SpoonjoyApiOperationInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiredScopes?: readonly string[];
}

/**
 * MCP tool annotations (per the MCP `tools/list` spec). Connector directories
 * (Anthropic, OpenAI) require every tool to advertise a human `title` and the
 * applicable behavioral hints; missing/incorrect labels are a top rejection
 * cause. Hints follow the spec's meaning:
 *  - `readOnlyHint`: the tool does not modify any state.
 *  - `destructiveHint`: a write that may remove/overwrite existing data
 *    (only meaningful when `readOnlyHint` is false).
 *  - `idempotentHint`: repeating the call with the same args has no extra effect.
 *  - `openWorldHint`: the tool reaches outside Spoonjoy (e.g. fetches the web).
 */
export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A tool descriptor enriched with MCP annotations, as returned to clients. */
export interface SpoonjoyMcpToolDescriptor extends SpoonjoyApiOperationInfo {
  title: string;
  annotations: McpToolAnnotations;
}

interface SpoonjoyApiOperation extends SpoonjoyApiOperationInfo {
  /** A scope that lets a caller in on its own, in place of requiredScopes. */
  sufficientScope?: string;
  handle(args: Record<string, unknown>, context: SpoonjoyApiContext): Promise<unknown>;
}

type Database = PrismaClientType | Prisma.TransactionClient;

type RecipeWithDetails = Prisma.RecipeGetPayload<{
  include: {
    chef: { select: { id: true; username: true } };
    covers: true;
    steps: {
      include: {
        ingredients: { include: { unit: true; ingredientRef: true } };
      };
    };
  };
}>;

type ShoppingListWithItems = Prisma.ShoppingListGetPayload<{
  include: {
    items: { include: { unit: true; ingredientRef: true } };
  };
}>;

type ApiCredentialRecord = Prisma.ApiCredentialGetPayload<{}>;

type CookbookWithRecipes = Prisma.CookbookGetPayload<{
  include: {
    author: { select: { id: true; username: true } };
    recipes: {
      include: {
        recipe: {
          include: {
            chef: { select: { id: true; username: true } };
            covers: true;
            steps: {
              include: {
                ingredients: { include: { unit: true; ingredientRef: true } };
              };
            };
          };
        };
      };
    };
  };
}>;

type CookbookSummaryBase = Prisma.CookbookGetPayload<{
  include: {
    author: { select: { id: true; username: true } };
  };
}>;

type CookbookSummaryRecipeRow = Prisma.RecipeInCookbookGetPayload<{
  include: {
    recipe: {
      include: {
        covers: true;
      };
    };
  };
}>;

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;

const cookbookRecipeInclude = {
  author: { select: { id: true, username: true } },
  recipes: {
    orderBy: { createdAt: "desc" },
    include: {
      recipe: {
        include: {
          chef: { select: { id: true, username: true } },
          covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
          steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } },
        },
      },
    },
  },
} satisfies Prisma.CookbookInclude;

const cookbookSummaryInclude = {
  author: { select: { id: true, username: true } },
} satisfies Prisma.CookbookInclude;

const cookbookSummaryRecipeInclude = {
  recipe: {
    include: {
      covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
    },
  },
} satisfies Prisma.RecipeInCookbookInclude;

// Who is reading, for canRead: the signed-in principal, else the local owner a stdio server runs as, else signed out.
async function apiViewer(context: SpoonjoyApiContext): Promise<RecipeViewer> {
  if (context.principal) return readerFor(context, context.principal.id);
  const email = context.defaultOwnerEmail?.toLowerCase();
  if (!email) return null;
  const owner = await context.db.user.findUnique({ where: { email }, select: { id: true } });
  return readerFor(context, owner?.id);
}

/** This user as a recipe reader, with the cooks who share a household with them. */
function readerFor(context: SpoonjoyApiContext, userId: string | null | undefined): Promise<RecipeViewer> {
  return recipeViewerFor(userId, { db: context.db });
}

function json(value: unknown): unknown {
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function hasArgument(args: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(args, key);
}

/** The level given, or undefined when left out. Null counts as left out: agents send it for that. */
function optionalVisibility(args: Record<string, unknown>): RecipeVisibility | undefined {
  if (args.visibility === undefined || args.visibility === null) return undefined;
  return requiredVisibility(args);
}

function requiredVisibility(args: Record<string, unknown>): RecipeVisibility {
  const visibility = parseRecipeVisibility(args.visibility);
  if (!visibility) throw new ApiAuthError(RECIPE_VISIBILITY_INVALID, 400);
  return visibility;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args[key]);
  if (!value) throw new ApiAuthError(`${key} is required`, 400);
  return value;
}

function optionalNullableStringArgument(args: Record<string, unknown>, key: string): string | null | undefined {
  if (!hasArgument(args, key)) return undefined;

  const value = args[key];
  if (value === null) return null;
  if (typeof value !== "string") throw new SpoonjoyRefusal(`${key} must be a string or null`);

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalStringArgument(args: Record<string, unknown>, key: string): string | undefined {
  if (!hasArgument(args, key)) return undefined;
  const value = args[key];
  if (value === null) return undefined;
  if (typeof value !== "string") throw new ApiAuthError(`${key} must be a string`, 400);
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

// The date-time the REST API takes (date-time.ts): an agent writes the person's own time, with its offset.
function dateTimeMessage(key: string) {
  return `${key} must be an ISO date-time with a time zone, such as 2026-02-01T19:30:00-08:00`;
}

function optionalIsoDateArgument(args: Record<string, unknown>, key: string): Date | undefined {
  const raw = optionalStringArgument(args, key);
  if (!raw) return undefined;
  const date = parseDateTime(raw);
  if (!date) throw new ApiAuthError(dateTimeMessage(key), 400);
  return date;
}

function optionalBooleanArgument(args: Record<string, unknown>, key: string, fallback = false): boolean {
  if (!hasArgument(args, key)) return fallback;
  const value = args[key];
  if (typeof value !== "boolean") throw new ApiAuthError(`${key} must be a boolean`, 400);
  return value;
}

function requiredCoverVariant(args: Record<string, unknown>, key: string): RecipeCoverVariant {
  const value = requiredString(args, key);
  if (value !== "image" && value !== "stylized") {
    throw new ApiAuthError(`${key} must be image or stylized`, 400);
  }
  return value;
}

function optionalCoverVariant(args: Record<string, unknown>, key: string): RecipeCoverVariant | null {
  if (!hasArgument(args, key)) return null;
  return requiredCoverVariant(args, key);
}

function optionalPositiveNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

function positiveNumber(value: unknown, key: string): number {
  const parsed = optionalPositiveNumber(value);
  if (parsed === undefined) throw new SpoonjoyRefusal(`${key} must be a positive number`);
  return parsed;
}

function optionalQuantity(value: unknown, key: string): number | null {
  if (value === undefined || value === null) return null;
  const parsed = optionalPositiveNumber(value);
  if (parsed === undefined) throw new SpoonjoyRefusal(`${key} must be a positive number`);
  return parsed;
}

function requiredBoolean(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (typeof value !== "boolean") throw new SpoonjoyRefusal(`${key} must be a boolean`);
  return value;
}

function normalizeLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(value)));
}

function normalizeOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function normalizeBrowseLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MAX_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(value)));
}

function ownerEmail(args: Record<string, unknown>, context: SpoonjoyApiContext): string | undefined {
  const requestedOwnerEmail = optionalString(args.ownerEmail)?.toLowerCase();

  if (context.principal) {
    const principalEmail = context.principal.email.toLowerCase();
    if (requestedOwnerEmail) {
      assertCanUseOwnerEmail(context.principal, requestedOwnerEmail);
    }
    return principalEmail;
  }

  if (context.allowOwnerEmailFallback === false) {
    return context.defaultOwnerEmail?.toLowerCase();
  }

  return requestedOwnerEmail ?? context.defaultOwnerEmail?.toLowerCase();
}

function requireOwnerEmail(args: Record<string, unknown>, context: SpoonjoyApiContext): string {
  const email = ownerEmail(args, context);
  if (!email) throw new ApiAuthError("ownerEmail is required, or authenticate/set SPOONJOY_MCP_USER_EMAIL", 401);
  return email.toLowerCase();
}

function rejectOwnerEmail(args: Record<string, unknown>): void {
  if (Object.prototype.hasOwnProperty.call(args, "ownerEmail")) {
    throw new ApiAuthError(
      "ownerEmail is not supported on this op; use API token",
      400,
    );
  }
}

function runOrSchedule(
  context: SpoonjoyApiContext,
  task: Promise<unknown>,
): Promise<unknown> {
  if (context.waitUntil) {
    context.waitUntil(task);
    return Promise.resolve();
  }
  return task;
}

function formatSpoon(spoon: {
  id: string;
  chefId: string;
  recipeId: string;
  cookedAt: Date;
  photoUrl: string | null;
  note: string | null;
  nextTime: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: spoon.id,
    chefId: spoon.chefId,
    recipeId: spoon.recipeId,
    cookedAt: spoon.cookedAt.toISOString(),
    photoUrl: spoon.photoUrl,
    note: spoon.note,
    nextTime: spoon.nextTime,
    deletedAt: spoon.deletedAt ? spoon.deletedAt.toISOString() : null,
    createdAt: spoon.createdAt.toISOString(),
    updatedAt: spoon.updatedAt.toISOString(),
  };
}

function formatCover(cover: {
  id: string;
  recipeId: string;
  imageUrl: string;
  stylizedImageUrl: string | null;
  sourceType: string;
  sourceSpoonId: string | null;
  createdAt: Date;
}) {
  return {
    id: cover.id,
    recipeId: cover.recipeId,
    imageUrl: cover.imageUrl,
    stylizedImageUrl: cover.stylizedImageUrl,
    sourceType: cover.sourceType,
    sourceSpoonId: cover.sourceSpoonId,
    createdAt: cover.createdAt.toISOString(),
  };
}

function nonEmptyString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

function preferredCoverVariant(cover: {
  imageUrl: string | null;
  stylizedImageUrl: string | null;
}): RecipeCoverVariant | null {
  if (nonEmptyString(cover.stylizedImageUrl)) return "stylized";
  if (nonEmptyString(cover.imageUrl)) return "image";
  return null;
}

function coverUrlForVariant(
  cover: { imageUrl: string | null; stylizedImageUrl: string | null },
  variant: RecipeCoverVariant,
): string | null {
  return variant === "stylized" ? cover.stylizedImageUrl : cover.imageUrl;
}

function activeCoverDisplayFields(recipe: RecipeIdentityForCoverPayload, covers: Prisma.RecipeCoverGetPayload<{}>[]) {
  const display = getRecipeCoverDisplay(recipe, covers);
  if (!display) {
    return {
      imageUrl: null,
      coverImageUrl: null,
      coverProvenanceLabel: null,
      coverSourceType: null,
      coverVariant: null,
      coverStatus: null,
      coverGenerationStatus: null,
      activeCover: null,
    };
  }

  return {
    imageUrl: display.displayUrl,
    coverImageUrl: display.displayUrl,
    coverProvenanceLabel: display.provenanceLabel,
    coverSourceType: display.sourceType,
    coverVariant: display.activeVariant,
    coverStatus: display.cover.status,
    coverGenerationStatus: display.cover.generationStatus,
    activeCover: publicCoverPayload(display),
  };
}

type RecipeIdentityForCoverPayload = {
  id: string;
  title: string;
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  coverMode: string | null;
};

function publicCoverPayload(display: {
  cover: Prisma.RecipeCoverGetPayload<{}>;
  displayUrl: string;
  activeVariant: RecipeCoverVariant;
  sourceType: string;
  provenanceLabel: string;
}) {
  return {
    id: display.cover.id,
    recipeId: display.cover.recipeId,
    imageUrl: display.displayUrl,
    displayUrl: display.displayUrl,
    sourceType: display.sourceType,
    activeVariant: display.activeVariant,
    provenanceLabel: display.provenanceLabel,
    status: display.cover.status,
    generationStatus: display.cover.generationStatus,
  };
}

function fullCoverPayload(
  cover: Prisma.RecipeCoverGetPayload<{}>,
  recipe: { activeCoverId: string | null; activeCoverVariant: string | null },
) {
  const activeVariant = recipe.activeCoverId === cover.id &&
    (recipe.activeCoverVariant === "image" || recipe.activeCoverVariant === "stylized")
    ? recipe.activeCoverVariant
    : null;
  const displayVariant = activeVariant ?? preferredCoverVariant(cover);
  const displayUrl = displayVariant ? coverUrlForVariant(cover, displayVariant) : null;

  return {
    id: cover.id,
    recipeId: cover.recipeId,
    status: cover.status,
    sourceType: cover.sourceType,
    imageUrl: cover.imageUrl,
    stylizedImageUrl: cover.stylizedImageUrl,
    displayUrl,
    activeVariant,
    provenanceLabel: displayVariant
      ? getRecipeCoverProvenanceLabel(cover.sourceType, displayVariant)
      : null,
    sourceSpoonId: cover.sourceSpoonId,
    createdById: cover.createdById,
    archivedAt: cover.archivedAt?.toISOString() ?? null,
    generationStatus: cover.generationStatus,
    failureReason: cover.failureReason,
    sourceImageUrl: cover.sourceImageUrl,
    createdAt: cover.createdAt.toISOString(),
  };
}

function paginationFor(pageSize: number, limit: number, offset: number, hasMore: boolean) {
  return { limit, offset, count: pageSize, hasMore };
}

type CoverMutationRecipe = {
  id: string;
  title: string;
  description: string | null;
  chefId: string;
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  coverMode: string;
};

type FullCoverPayload = ReturnType<typeof fullCoverPayload>;

type CoverMutationResult = {
  activeCover: FullCoverPayload | null;
  previousActiveCover: FullCoverPayload | null;
  createdCover: FullCoverPayload | null;
  generationStatus: string;
  warnings: string[];
  nextActions: string[];
  mutation: { idempotencyKey: string | null; replayed: boolean };
};

type ActiveCoverMutationResult = {
  activeCover: FullCoverPayload | null;
  previousActiveCover: FullCoverPayload | null;
  archivedCover: FullCoverPayload | null;
  warnings: string[];
  nextActions: string[];
  mutation: { idempotencyKey: string | null; replayed: boolean };
};

async function findOwnedCoverMutationRecipe(
  context: SpoonjoyApiContext,
  principal: ApiPrincipal,
  recipeId: string,
): Promise<CoverMutationRecipe> {
  const recipe = await context.db.recipe.findFirst({
    where: { id: recipeId, deletedAt: null },
    select: {
      id: true,
      title: true,
      description: true,
      chefId: true,
      activeCoverId: true,
      activeCoverVariant: true,
      coverMode: true,
    },
  });
  if (!recipe) throw new ApiAuthError("Recipe not found", 404);
  if (recipe.chefId !== principal.id) throw new ApiAuthError("Unauthorized", 403);
  return recipe;
}

async function reloadCoverMutationRecipe(
  context: SpoonjoyApiContext,
  recipeId: string,
): Promise<CoverMutationRecipe> {
  return context.db.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    select: {
      id: true,
      title: true,
      description: true,
      chefId: true,
      activeCoverId: true,
      activeCoverVariant: true,
      coverMode: true,
    },
  });
}

async function activeFullCoverPayload(
  context: SpoonjoyApiContext,
  recipe: { id: string; activeCoverId: string | null; activeCoverVariant: string | null },
): Promise<FullCoverPayload | null> {
  if (!recipe.activeCoverId) return null;
  const [cover] = await settleStuckCoverGenerations(stuckCoverStore(context.db, d1Binding(context.env?.DB)), recipe.id, [await context.db.recipeCover.findFirstOrThrow({
    where: { id: recipe.activeCoverId, recipeId: recipe.id },
  })]);
  return fullCoverPayload(cover, recipe);
}

async function reloadFullCoverPayload(
  context: SpoonjoyApiContext,
  recipe: { id: string; activeCoverId: string | null; activeCoverVariant: string | null },
  coverId: string,
): Promise<FullCoverPayload> {
  const cover = await context.db.recipeCover.findFirstOrThrow({
    where: { id: coverId, recipeId: recipe.id },
  });
  return fullCoverPayload(cover, recipe);
}

function coverMutationResponse(input: {
  activeCover: FullCoverPayload | null;
  previousActiveCover: FullCoverPayload | null;
  createdCover: FullCoverPayload | null;
  generationStatus: string;
  warnings?: string[];
  nextActions: string[];
  idempotencyKey?: string | null;
  replayed?: boolean;
}): CoverMutationResult {
  return {
    activeCover: input.activeCover,
    previousActiveCover: input.previousActiveCover,
    createdCover: input.createdCover,
    generationStatus: input.generationStatus,
    warnings: input.warnings ?? [],
    nextActions: input.nextActions,
    mutation: {
      idempotencyKey: input.idempotencyKey ?? null,
      replayed: input.replayed ?? false,
    },
  };
}

function activeCoverMutationResponse(input: {
  activeCover: FullCoverPayload | null;
  previousActiveCover: FullCoverPayload | null;
  archivedCover: FullCoverPayload | null;
  warnings?: string[];
  nextActions: string[];
  idempotencyKey?: string | null;
  replayed?: boolean;
}): ActiveCoverMutationResult {
  return {
    activeCover: input.activeCover,
    previousActiveCover: input.previousActiveCover,
    archivedCover: input.archivedCover,
    warnings: input.warnings ?? [],
    nextActions: input.nextActions,
    mutation: {
      idempotencyKey: input.idempotencyKey ?? null,
      replayed: input.replayed ?? false,
    },
  };
}

function normalizedMcpIdempotencyBody(args: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(args).filter(([key]) => key !== "dryRun" && key !== "idempotencyKey"),
  );
}

async function mcpMutationRequestHash(
  operation: string,
  recipeId: string,
  args: Record<string, unknown>,
) {
  return hashIdempotencyRequest({
    method: "MCP",
    path: `/mcp/tools/${operation}/recipes/${recipeId}`,
    body: normalizedMcpIdempotencyBody(args),
  });
}

function internalMcpCoverIdempotencyKey(operation: string, requestHash: string): string {
  return `spoonjoy:mcp-cover:${operation}:${requestHash}`;
}

function markMcpReplay(body: unknown, idempotencyKey: string | null): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const record = body as { mutation?: { idempotencyKey?: string | null; replayed?: boolean } };
  record.mutation = { ...(record.mutation ?? {}), idempotencyKey, replayed: true };
  return record;
}

async function runIdempotentMcpCoverMutation<T>(
  context: SpoonjoyApiContext,
  principal: ApiPrincipal,
  input: {
    operation: string;
    recipeId: string;
    args: Record<string, unknown>;
    idempotencyKey?: string;
    dryRun: boolean;
    write: (idempotencyKey: string | null) => Promise<T>;
  },
): Promise<unknown> {
  if (input.dryRun) {
    return input.write(input.idempotencyKey ?? null);
  }

  const requestHash = await mcpMutationRequestHash(input.operation, input.recipeId, input.args);
  const publicIdempotencyKey = input.idempotencyKey ?? null;
  const reservationKey = input.idempotencyKey ?? internalMcpCoverIdempotencyKey(input.operation, requestHash);
  const reservation = await reserveIdempotencyKey(context.db, {
    userId: principal.id,
    credentialId: principal.source === "bearer" ? principal.credentialId : null,
    clientKey: idempotencyClientKey(principal),
    key: reservationKey,
    operation: input.operation,
    requestHash,
  });

  if (reservation.status === "replay") {
    return markMcpReplay(JSON.parse(reservation.record.responseBody as string), publicIdempotencyKey);
  }
  if (reservation.status === "in_flight") {
    throw new ApiAuthError("idempotencyKey is already in progress; retry shortly", 409);
  }
  if (reservation.status === "conflict") {
    throw new ApiAuthError("idempotencyKey was already used for a different request", 409);
  }

  let result: T;
  try {
    result = await input.write(publicIdempotencyKey);
  } catch (error) {
    // Releasing the key is a delete by id, so it is safe to run again after a transient D1 error.
    await retryD1Write(
      { scope: "idempotency.release.mcp" },
      () => context.db.apiIdempotencyKey.deleteMany({ where: { id: reservation.record.id } }),
    );
    throw error;
  }

  // The write has committed: answer it even if its response cannot be saved on the key.
  const completionFailure = await completeCommittedIdempotencyKey(context.db, reservation.record.id, {
    status: 200,
    body: result,
  });
  if (completionFailure) {
    console.error("[spoonjoy-api] idempotency_completion_failed", {
      operation: input.operation,
      error: idempotencyCompletionFailureSummary(completionFailure),
    });
  }
  return result;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

function usernameFromEmail(email: string): string {
  const local = email.split("@")[0]?.toLowerCase() || "agent";
  return local.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "agent";
}

async function uniqueUsername(db: Database, email: string): Promise<string> {
  const base = usernameFromEmail(email);
  let candidate = base;
  let suffix = 2;

  while (await db.user.findUnique({ where: { username: candidate } })) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }

  return candidate;
}

/**
 * The account for an owner email (already lowercase). The exact match uses the unique email
 * index. Only when it misses does a case-insensitive match run, which scans the table: sign-up
 * checks email case-insensitively, so a legacy account stored with capitals must be found
 * rather than given a second account. Two legacy accounts that differ only in case are
 * refused, because picking one would be arbitrary.
 */
async function findOwnerByEmail(db: Database, email: string) {
  const exact = await db.user.findUnique({ where: { email } });
  if (exact) return exact;

  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM User WHERE LOWER(email) = ${email} LIMIT 2
  `;
  if (rows.length > 1) {
    throw new ApiAuthError(
      `More than one account uses the email ${email} in different letter case; sign in with an API token for the account to use`,
      409,
    );
  }
  return rows[0] ? db.user.findUnique({ where: { id: rows[0].id } }) : null;
}

/**
 * The account a tool acts for. A signed-in caller (an API or OAuth token, a browser session,
 * or the local server's configured user) acts as their own account, loaded by id: a lookup by
 * email could land on another account whose email differs only in case. Only a call without a
 * principal (the local MCP server's owner email) finds, or creates, the owner by email.
 */
async function getOrCreateOwner(context: SpoonjoyApiContext, email: string) {
  const db = context.db;
  if (context.principal) {
    const user = await db.user.findUnique({ where: { id: context.principal.id } });
    if (!user) throw new ApiAuthError("The signed-in account no longer exists", 401);
    return user;
  }

  const existing = await findOwnerByEmail(db, email);
  if (existing) return existing;

  // A self-hosted server's account-creation gate decides, as for every new account.
  const gate = await gateAccountCreation(db, context.env);
  if (!gate.allowed) throw new ApiAuthError(gate.message, 403);
  let owner;
  try {
    owner = await db.user.create({
      data: {
        email,
        username: await uniqueUsername(db, email),
      },
    });
  } catch (error) {
    await gate.abandoned();
    // Two sends for one email also choose the same username, so either may be the one that collides.
    return afterUniqueRace(error, [["email"], ["username"]], () => findOwnerByEmail(db, email));
  }
  await gate.created(owner.id);
  return owner;
}

/**
 * The account a read tool acts for: the signed-in caller's, or the account the owner email already has. A read makes
 * none, since a client may run a read-only tool without asking; with none it answers an empty kitchen.
 */
async function readOwner(context: SpoonjoyApiContext, email: string) {
  return context.principal ? getOrCreateOwner(context, email) : findOwnerByEmail(context.db, email);
}

/** An optional MCP `idempotencyKey`: null when absent, refused when malformed. */
function optionalWriteKey(value: unknown): string | null {
  const raw = optionalString(value);
  if (raw === undefined) return null;
  const key = formWriteToken(raw);
  if (key === null) throw new SpoonjoyRefusal("idempotencyKey must be 8-100 letters, digits, '_' or '-'");
  return key;
}

async function getOrCreateUnit(db: Database, name: string) {
  const normalized = normalizeName(name);
  const existing = await db.unit.findUnique({ where: { name: normalized } });
  if (existing) return existing;
  // Unique by name: after a transient D1 error, a try that committed is found by that name.
  return retryD1Write(
    { scope: "unit.create.mcp", applied: () => db.unit.findUnique({ where: { name: normalized } }) },
    () => db.unit.create({ data: { name: normalized } }),
  ).catch((error: unknown) => afterUniqueRace(error, [["name"]], () => db.unit.findUnique({ where: { name: normalized } })));
}

async function getOrCreateIngredientRef(db: Database, name: string) {
  const normalized = normalizeName(name);
  const existing = await db.ingredientRef.findUnique({ where: { name: normalized } });
  if (existing) return existing;
  // Unique by name: after a transient D1 error, a try that committed is found by that name.
  return retryD1Write(
    { scope: "ingredient_ref.create.mcp", applied: () => db.ingredientRef.findUnique({ where: { name: normalized } }) },
    () => db.ingredientRef.create({ data: { name: normalized } }),
  ).catch((error: unknown) => afterUniqueRace(error, [["name"]], () => db.ingredientRef.findUnique({ where: { name: normalized } })));
}

function formatRecipe(recipe: RecipeWithDetails) {
  const steps = [...recipe.steps]
    .sort((a, b) => a.stepNum - b.stepNum)
    .map((step) => ({
      id: step.id,
      stepNum: step.stepNum,
      title: step.stepTitle,
      description: step.description,
      duration: step.duration,
      // In the order the chef added them, as the recipe page lists them.
      ingredients: step.ingredients.map((ingredient) => ({
        id: ingredient.id,
        quantity: ingredient.quantity,
        unit: ingredient.unit.name,
        name: ingredient.ingredientRef.name,
      })),
    }));

  const coverFields = activeCoverDisplayFields(recipe, recipe.covers);
  return {
    id: recipe.id,
    title: recipe.title,
    description: recipe.description,
    servings: recipe.servings,
    sourceUrl: recipe.sourceUrl,
    sourceRecipeId: recipe.sourceRecipeId,
    // A stored value that isn't a level is read as private everywhere (canRead), so it is shown as private too.
    visibility: parseRecipeVisibility(recipe.visibility) ?? "private",
    ...coverFields,
    chef: recipe.chef,
    steps,
    ingredientCount: steps.reduce((sum, step) => sum + step.ingredients.length, 0),
  };
}

function formatRecipeSummary(recipe: RecipeWithDetails) {
  const ingredientNames = recipe.steps.flatMap((step) => step.ingredients.map((ingredient) => ingredient.ingredientRef.name));
  return recipeSummary(recipe, recipe.steps.length, ingredientNames);
}

type RecipeSummaryBase = Omit<RecipeWithDetails, "steps">;

/** The recipe's page, to give the person. */
function recipePageUrl(context: SpoonjoyApiContext, recipeId: string): string {
  return `${siteOrigin(context)}/recipes/${recipeId}`;
}

function siteOrigin(context: SpoonjoyApiContext): string {
  return (context.env?.SPOONJOY_BASE_URL ?? "https://spoonjoy.app").replace(/\/+$/, "");
}

function recipeSummary(recipe: RecipeSummaryBase, stepCount: number, ingredientNames: Iterable<string>) {
  const coverFields = activeCoverDisplayFields(recipe, recipe.covers);
  return {
    id: recipe.id,
    title: recipe.title,
    description: recipe.description,
    servings: recipe.servings,
    ...coverFields,
    chef: recipe.chef,
    stepCount,
    ingredientNames: [...new Set(ingredientNames)].sort(),
  };
}

/**
 * Each recipe's step count and ingredient names, read by recipe id. Loading them as nested includes binds two values per
 * step, which a page of long recipes takes past D1's limit of 100 bound values a query; this binds one per recipe.
 */
async function recipeSummaryParts(db: PrismaClientType, recipeIds: string[]) {
  const parts = new Map(recipeIds.map((id) => [id, { stepCount: 0, ingredientNames: [] as string[] }]));
  if (recipeIds.length === 0) return parts;
  const marks = recipeIds.map(() => "?").join(", ");
  const [steps, ingredients] = await Promise.all([
    db.$queryRawUnsafe<{ recipeId: string; steps: number | bigint }[]>(
      `SELECT "recipeId", COUNT(*) AS "steps" FROM "RecipeStep" WHERE "recipeId" IN (${marks}) GROUP BY "recipeId"`,
      ...recipeIds,
    ),
    db.$queryRawUnsafe<{ recipeId: string; name: string }[]>(
      `SELECT i."recipeId" AS "recipeId", ir."name" AS "name" FROM "Ingredient" i JOIN "IngredientRef" ir ON ir."id" = i."ingredientRefId" WHERE i."recipeId" IN (${marks})`,
      ...recipeIds,
    ),
  ]);
  for (const row of steps) parts.get(row.recipeId)!.stepCount = Number(row.steps);
  for (const row of ingredients) parts.get(row.recipeId)!.ingredientNames.push(row.name);
  return parts;
}

function formatShoppingList(list: ShoppingListWithItems) {
  return {
    id: list.id,
    ownerId: list.authorId,
    items: [...list.items]
      .filter((item) => !item.deletedAt)
      .sort((a, b) => a.sortIndex - b.sortIndex || a.ingredientRef.name.localeCompare(b.ingredientRef.name))
      .map((item) => ({
        id: item.id,
        quantity: item.quantity,
        unit: item.unit?.name ?? null,
        name: item.ingredientRef.name,
        checked: item.checked,
        categoryKey: item.categoryKey,
        iconKey: item.iconKey,
        sortIndex: item.sortIndex,
      })),
  };
}

function formatApiCredential(credential: ApiCredentialRecord) {
  return {
    id: credential.id,
    userId: credential.userId,
    name: credential.name,
    tokenPrefix: credential.tokenPrefix,
    lastUsedAt: credential.lastUsedAt?.toISOString() ?? null,
    revokedAt: credential.revokedAt?.toISOString() ?? null,
    createdAt: credential.createdAt.toISOString(),
    updatedAt: credential.updatedAt.toISOString(),
  };
}

// These tools read only the caller's own cookbooks, so the cookbook's author is the reader. A recipe they blocked or
// reported, or one by a chef they blocked or reported, leaves their cookbook as it does on the cookbook page.
function activeCookbookRecipes(cookbook: CookbookWithRecipes, author: RecipeViewer, hides: ViewerHides) {
  const readable = cookbook.recipes.filter((item) => !item.recipe.deletedAt && canRead(author, item.recipe));
  return withoutHidden(hides, readable, (item) => ({ type: "recipe", id: item.recipe.id, chefId: item.recipe.chefId }));
}

function formatCookbookSummary(cookbook: CookbookWithRecipes, author: RecipeViewer, hides: ViewerHides) {
  const recipes = activeCookbookRecipes(cookbook, author, hides);

  return {
    id: cookbook.id,
    title: cookbook.title,
    ownerId: cookbook.authorId,
    author: cookbook.author,
    recipeCount: recipes.length,
    recipes: recipes.map((item) => {
      const coverFields = activeCoverDisplayFields(item.recipe, item.recipe.covers);
      return {
        id: item.recipe.id,
        title: item.recipe.title,
        imageUrl: coverFields.imageUrl,
        coverImageUrl: coverFields.coverImageUrl,
        coverProvenanceLabel: coverFields.coverProvenanceLabel,
        coverSourceType: coverFields.coverSourceType,
        coverVariant: coverFields.coverVariant,
        coverStatus: coverFields.coverStatus,
        coverGenerationStatus: coverFields.coverGenerationStatus,
      };
    }),
  };
}

function formatLeanCookbookSummary(cookbook: CookbookSummaryBase, recipes: CookbookSummaryRecipeRow[]) {
  return {
    id: cookbook.id,
    title: cookbook.title,
    ownerId: cookbook.authorId,
    author: cookbook.author,
    recipeCount: recipes.length,
    recipes: recipes.map((item) => {
      const coverFields = activeCoverDisplayFields(item.recipe, item.recipe.covers);
      return {
        id: item.recipe.id,
        title: item.recipe.title,
        imageUrl: coverFields.imageUrl,
        coverImageUrl: coverFields.coverImageUrl,
        coverProvenanceLabel: coverFields.coverProvenanceLabel,
        coverSourceType: coverFields.coverSourceType,
        coverVariant: coverFields.coverVariant,
        coverStatus: coverFields.coverStatus,
        coverGenerationStatus: coverFields.coverGenerationStatus,
      };
    }),
  };
}

function formatDeletedRecipe(recipe: { id: string; title: string; deletedAt: Date }) {
  return {
    id: recipe.id,
    title: recipe.title,
    deletedAt: recipe.deletedAt.toISOString(),
  };
}

function formatCookbook(cookbook: CookbookWithRecipes, author: RecipeViewer, hides: ViewerHides) {
  return {
    ...formatCookbookSummary(cookbook, author, hides),
    recipes: activeCookbookRecipes(cookbook, author, hides).map((item) => ({
      relationId: item.id,
      addedById: item.addedById,
      addedAt: item.createdAt.toISOString(),
      recipe: formatRecipeSummary(item.recipe),
    })),
  };
}

/** The caller's own cookbook as they read it on its page. */
async function formatOwnCookbook(context: SpoonjoyApiContext, cookbook: CookbookWithRecipes) {
  return formatCookbook(cookbook, await readerFor(context, cookbook.authorId), await loadViewerHides(context.db, cookbook.authorId));
}

function parseIngredient(value: unknown, index: number) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SpoonjoyRefusal(`steps.ingredients[${index}] must be an object`);
  }

  const raw = value as Record<string, unknown>;
  return {
    name: requiredString(raw, "name"),
    quantity: positiveNumber(raw.quantity, "quantity"),
    unit: requiredString(raw, "unit"),
  };
}

function parseStep(value: unknown, index: number) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SpoonjoyRefusal(`steps[${index}] must be an object`);
  }

  const raw = value as Record<string, unknown>;
  const rawIngredients = raw.ingredients ?? [];
  if (!Array.isArray(rawIngredients)) throw new SpoonjoyRefusal(`steps[${index}].ingredients must be a list`);

  const title = optionalString(raw.title);
  const description = requiredString(raw, "description");
  assertAcceptableText(title, description);
  return {
    title,
    description,
    duration: optionalPositiveNumber(raw.duration),
    ingredients: rawIngredients.map((ingredient, ingredientIndex) => parseIngredient(ingredient, ingredientIndex)),
    outputStepNums: parseOutputStepNums(raw.outputStepNums, `steps[${index}]`),
  };
}

/** The numbers of the steps a step uses the output of, as sent; undefined when the call doesn't say. */
function parseOutputStepNums(value: unknown, at: string): number[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((num) => Number.isInteger(num))) {
    throw new SpoonjoyRefusal(`${at}.outputStepNums must be an array of step numbers`);
  }
  return value as number[];
}

/** create_recipe's steps: each may use the output of the steps before it. */
function parseNewSteps(value: unknown) {
  return parseSteps(value).map((step, index) => ({
    ...step,
    outputStepNums: earlierSteps(`steps[${index}]`, index + 1, step.outputStepNums ?? []),
  }));
}

function parseSteps(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SpoonjoyRefusal("steps must be an array");
  return value.map((step, index) => parseStep(step, index));
}

async function findRecipeByIdOrTitle(db: PrismaClientType, args: Record<string, unknown>, viewer: RecipeViewer) {
  const id = optionalString(args.id);
  const title = optionalString(args.title);

  if (!id && !title) throw new SpoonjoyRefusal("id or title is required");

  const readable = readableRecipeWhere(viewer);
  return db.recipe.findFirst({
    where: id ? { id, deletedAt: null, ...readable } : { title, deletedAt: null, ...readable },
    include: {
      chef: { select: { id: true, username: true } },
      covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
      steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } },
    },
  });
}

async function findOwnerCookbook(db: Database, ownerId: string, args: Record<string, unknown>) {
  const cookbookId = optionalString(args.cookbookId);
  const title = optionalString(args.title) ?? optionalString(args.cookbookTitle);

  if (!cookbookId && !title) throw new SpoonjoyRefusal("cookbookId or title is required");

  return db.cookbook.findFirst({
    where: {
      authorId: ownerId,
      ...(cookbookId ? { id: cookbookId } : { title }),
    },
    include: cookbookRecipeInclude,
  });
}

/**
 * The owner's ordinary cookbook the call names, to rename or delete, or null when it names none. A title that a smart
 * cookbook has too is refused, so the change never lands on the one the caller didn't mean.
 */
async function ownerCookbookToChange(context: SpoonjoyApiContext, ownerId: string, args: Record<string, unknown>) {
  const cookbook = await findOwnerCookbook(context.db, ownerId, args);
  if (!cookbook || optionalString(args.cookbookId)) return cookbook;
  const smart = await findSmartCookbook(smartCookbookDatabases(context), ownerId, { title: cookbook.title });
  if (!smart) return cookbook;
  throw new ApiAuthError(
    `Two cookbooks have the title "${cookbook.title}": ${cookbook.id}, which they add recipes to, and ${smart.id}, a smart cookbook that fills itself. Nothing changed. Ask again with the cookbookId of the one you mean.`,
    409,
  );
}

async function reloadOwnerCookbook(db: Database, ownerId: string, cookbookId: string) {
  return db.cookbook.findFirstOrThrow({
    where: { id: cookbookId, authorId: ownerId },
    include: cookbookRecipeInclude,
  });
}

async function nextSortIndex(db: Database, shoppingListId: string): Promise<number> {
  const maxItem = await db.shoppingListItem.findFirst({
    where: { shoppingListId, deletedAt: null },
    orderBy: { sortIndex: "desc" },
    select: { sortIndex: true },
  });
  return (maxItem?.sortIndex ?? -1) + 1;
}

async function getOrCreateShoppingList(db: Database, ownerId: string) {
  const existing = await db.shoppingList.findUnique({ where: { authorId: ownerId } });
  if (existing) return existing;
  // One list per chef: after a transient D1 error, a try that committed is found by its chef.
  return retryD1Write(
    { scope: "shopping_list.create.mcp", applied: () => db.shoppingList.findUnique({ where: { authorId: ownerId } }) },
    () => db.shoppingList.create({ data: { authorId: ownerId } }),
  ).catch((error: unknown) => afterUniqueRace(error, [["authorId"]], () => db.shoppingList.findUnique({ where: { authorId: ownerId } })));
}

async function reloadShoppingList(db: Database, shoppingListId: string): Promise<ShoppingListWithItems> {
  return db.shoppingList.findUniqueOrThrow({
    where: { id: shoppingListId },
    include: { items: { include: { unit: true, ingredientRef: true } } },
  });
}

async function getCredentialOwner(args: Record<string, unknown>, context: SpoonjoyApiContext) {
  const email = requireOwnerEmail(args, context);
  return getOrCreateOwner(context, email);
}

function normalizeCreateApiTokenScopes(value: unknown, principal: ApiPrincipal | null | undefined): string | undefined {
  let storedScopes: string | undefined;

  if (value === undefined) {
    storedScopes = principal?.source === "bearer"
      ? normalizeCredentialScopes(principal.scopes.filter((scope) => scope !== "offline_access"))
      : undefined;
  } else if (typeof value === "string") {
    storedScopes = normalizeCredentialScopes(value);
  } else if (Array.isArray(value) && value.every((scope) => typeof scope === "string")) {
    storedScopes = normalizeCredentialScopes(value);
  } else {
    throw new ApiAuthError("scopes must be a string or string array", 400);
  }

  if (principal?.source === "bearer" && storedScopes !== undefined) {
    const requestedScopes = expandCredentialScopes(storedScopes);
    const callerScopes = new Set(principal.scopes.filter((scope) => scope !== "offline_access"));
    const missing = requestedScopes.filter((scope) => !callerScopes.has(scope));
    if (missing.length > 0) {
      throw new ApiAuthError(`Cannot create a token with scopes outside the caller's scopes: ${missing.join(", ")}`, 403);
    }
  }

  return storedScopes;
}

async function replaceRecipeSteps(db: PrismaClientType, recipeId: string, steps: ReturnType<typeof parseNewSteps>) {
  // Pre-resolve all unit + ingredientRef ids OUTSIDE the swap. They're
  // idempotent getOrCreates and don't need to be atomic with the recipe's
  // step replacement; they just need their ids ready.
  const unitNames = new Set<string>();
  const ingredientNames = new Set<string>();
  for (const step of steps) {
    for (const ingredient of step.ingredients) {
      unitNames.add(normalizeName(ingredient.unit));
      ingredientNames.add(normalizeName(ingredient.name));
    }
  }
  const unitIds = new Map<string, string>();
  for (const name of unitNames) {
    unitIds.set(name, (await getOrCreateUnit(db, name)).id);
  }
  const ingredientRefIds = new Map<string, string>();
  for (const name of ingredientNames) {
    ingredientRefIds.set(name, (await getOrCreateIngredientRef(db, name)).id);
  }

  // Clear-then-rebuild as one Prisma array transaction, so a mid-sequence failure rolls back
  // the deletes. This is atomic only without a D1 binding (SQLite in tests and scripts):
  // Prisma's D1 adapter runs both the array and the interactive `$transaction` forms as
  // separate statements. Production callers with a binding replace the steps with
  // recipeStepsReplaceStatements in one d1WriteBatch instead.
  const ops: Prisma.PrismaPromise<unknown>[] = [
    db.stepOutputUse.deleteMany({ where: { recipeId } }),
    db.ingredient.deleteMany({ where: { recipeId } }),
    db.recipeStep.deleteMany({ where: { recipeId } }),
  ];
  for (const [index, step] of steps.entries()) {
    const stepNum = index + 1;
    ops.push(
      db.recipeStep.create({
        data: {
          recipeId,
          stepNum,
          stepTitle: step.title ?? null,
          description: step.description,
          duration: step.duration ?? null,
        },
      }),
    );
    for (const ingredient of step.ingredients) {
      ops.push(
        db.ingredient.create({
          data: {
            recipeId,
            stepNum,
            quantity: ingredient.quantity,
            unitId: unitIds.get(normalizeName(ingredient.unit))!,
            ingredientRefId: ingredientRefIds.get(normalizeName(ingredient.name))!,
          },
        }),
      );
    }
  }
  // After every step is in: a use names both its steps.
  ops.push(...steps.flatMap((step, index) => step.outputStepNums.map((outputStepNum) =>
    db.stepOutputUse.create({ data: { recipeId, inputStepNum: index + 1, outputStepNum } }))));
  await db.$transaction(ops);
}

/** The MCP recipe steps with unit and ingredient names normalized, for D1 statements. */
function normalizedReplacementSteps(steps: ReturnType<typeof parseSteps>): ReplacementStep[] {
  return steps.map((step) => ({
    title: step.title,
    description: step.description,
    duration: step.duration,
    ingredients: step.ingredients.map((ingredient) => ({
      name: normalizeName(ingredient.name),
      quantity: ingredient.quantity,
      unit: normalizeName(ingredient.unit),
    })),
    outputStepNums: step.outputStepNums,
  }));
}

/**
 * update_recipe's steps: each is a create_recipe step plus the optional `id` of the step it
 * updates. A title, duration or ingredients left out stays out, so the step keeps its own; null
 * clears it, and so does an empty list of ingredients.
 */
function parseStepUpdates(value: unknown): StepUpdate[] {
  const steps = parseSteps(value);
  return normalizedReplacementSteps(steps).map((step, index) => {
    const raw = (value as Array<Record<string, unknown>>)[index]!;
    const update: StepUpdate = { ...step };
    if (raw.ingredients === undefined) delete update.ingredients;
    update.title = optionalNullableStringArgument(raw, "title");
    if (hasArgument(raw, "duration")) update.duration = clearableMinutes(raw.duration, `steps[${index}]`);
    if (raw.id !== undefined) update.id = requiredString(raw, "id");
    return update;
  });
}

/** A step's new duration in minutes, or null to clear it. */
function clearableMinutes(value: unknown, at: string): number | null {
  if (value === null) return null;
  const minutes = optionalPositiveNumber(value);
  if (minutes === undefined) throw new SpoonjoyRefusal(`${at}.duration must be a number of minutes above 0, or null to clear it`);
  return minutes;
}

/**
 * update_recipe's stepPatches: each names one step by stepId or stepNum and gives the fields of
 * that step to change. A title or duration of null clears it; a description can't be cleared.
 */
function parseStepPatches(value: unknown): StepPatch[] {
  if (!Array.isArray(value) || value.length === 0) throw new SpoonjoyRefusal("stepPatches must be a list of at least one step patch");
  return value.map((raw, index) => {
    const at = `stepPatches[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SpoonjoyRefusal(`${at} must be an object`);
    const entry = raw as Record<string, unknown>;
    const hasId = entry.stepId !== undefined;
    if (hasId === (entry.stepNum !== undefined)) throw new SpoonjoyRefusal(`${at} needs exactly one of stepId or stepNum`);
    const patch: StepPatch = {};
    if (hasId) patch.id = requiredString(entry, "stepId");
    else if (Number.isInteger(entry.stepNum) && (entry.stepNum as number) >= 1) patch.stepNum = entry.stepNum as number;
    else throw new SpoonjoyRefusal(`${at}.stepNum must be a step number, from 1`);
    if (hasArgument(entry, "title")) patch.title = optionalNullableStringArgument(entry, "title") ?? null;
    if (hasArgument(entry, "description")) patch.description = requiredString(entry, "description");
    if (hasArgument(entry, "duration")) patch.duration = clearableMinutes(entry.duration, at);
    if (hasArgument(entry, "outputStepNums")) patch.outputStepNums = parseOutputStepNums(entry.outputStepNums, at);
    if (patch.title === undefined && patch.description === undefined && patch.duration === undefined && patch.outputStepNums === undefined) {
      throw new SpoonjoyRefusal(`${at} changes nothing: give title, description, duration or outputStepNums`);
    }
    assertAcceptableText(patch.title ?? undefined, patch.description);
    return patch;
  });
}

/** The recipe fields that make a new chef-upload cover the active one, as setActiveRecipeCover does. */
function placeholderCoverFields(ownerId: string) {
  return {
    imageUrl: "",
    sourceType: "ai-placeholder",
    status: "processing",
    createdById: ownerId,
    generationStatus: "processing",
  } as const;
}

function activeImageCover(coverId: string): RecipeFields {
  return { activeCoverId: coverId, activeCoverVariant: "image", coverMode: "manual" };
}

/**
 * Runs a recipe tool's checks and write, whose D1 batch re-checks what it read. When another
 * request changed those rows in between, nothing applied and they run again, so the caller
 * gets the answer the checks now give (the title error, "Recipe not found"). Steps after
 * the write (stylization, activation) stay outside, so they never run twice.
 */
function withRaceRetry<T>(attempt: () => Promise<T>): Promise<T> {
  return retryOnD1GuardFailure(attempt, () => {
    throw new SpoonjoyRefusal(RECIPE_CHANGED_DURING_REQUEST_MESSAGE);
  });
}

const RECIPE_CHANGED_DURING_REQUEST_MESSAGE = "This recipe changed while this request ran; reload it and try again.";

/** Whether this caller may change anything: a connection only when the person allowed it a scope that writes. */
const canWrite = ({ principal, defaultOwnerEmail }: SpoonjoyApiContext) =>
  principal ? principal.scopes.some((scope) => scope.endsWith(":write")) : Boolean(defaultOwnerEmail);

const healthTool: SpoonjoyApiOperation = {
  ...declaredOperation("health"),
  async handle(_args, context) {
    return json({
      ok: true,
      app: "spoonjoy-v2",
      authenticated: Boolean(context.principal),
      authSource: context.principal?.source ?? null,
      defaultOwnerEmail: context.defaultOwnerEmail ?? null,
      writable: canWrite(context),
    });
  },
};

function formatPrincipal(principal: ApiPrincipal | null | undefined) {
  if (!principal) return null;

  return {
    id: principal.id,
    email: principal.email,
    username: principal.username,
    authSource: principal.source,
    credentialId: principal.credentialId ?? null,
  };
}

/**
 * When the person has to approve this connection again: null when it never ends. Left out when no
 * token signed the caller in, and for OAuth, whose client renews its access by itself.
 */
function signInEnd(principal: ApiPrincipal | null | undefined) {
  if (!principal || principal.oauthClientId || principal.credentialExpiresAt === undefined) return {};
  return { signInEndsAt: principal.credentialExpiresAt?.toISOString() ?? null };
}

const authStatusTool: SpoonjoyApiOperation = {
  ...declaredOperation("auth_status"),
  async handle(_args, context) {
    const defaultOwnerEmail = context.defaultOwnerEmail?.toLowerCase() ?? null;
    const defaultOwner = defaultOwnerEmail
      ? await context.db.user.findUnique({
          where: { email: defaultOwnerEmail },
          select: { id: true, email: true, username: true },
        })
      : null;

    return json({
      authenticated: Boolean(context.principal),
      principal: formatPrincipal(context.principal),
      ...signInEnd(context.principal),
      defaultOwnerEmail,
      defaultOwner: defaultOwner
        ? { id: defaultOwner.id, email: defaultOwner.email, username: defaultOwner.username }
        : null,
      writable: canWrite(context),
      scopes: context.principal?.scopes ?? null,
      standards: ["Custom Spoonjoy delegated approval link", "MCP OAuth authorization"],
      guidance: context.principal ?? defaultOwnerEmail
        ? "Use the authenticated principal or configured owner. Never ask for raw Spoonjoy credentials. Scopes are what the person allowed this connection to do: a tool that needs another is refused, and the refusal says what to do about it."
        : "Without an account you can search_recipes, get_recipe and print_recipe for public recipes. When none fits, write the person a recipe in your reply from what they tell you and the cooks and notes on the closest public recipes, and say it isn't saved. To save anything, connect Spoonjoy: call the tool that saves it, and the refusal asks your MCP client to connect, where the person signs in and allows it. Only the local Spoonjoy bridge has no connect step; there, call start_agent_connection for an approval link. Never ask for their password.",
    });
  },
};

const startAgentConnectionTool: SpoonjoyApiOperation = {
  ...declaredOperation("start_agent_connection"),
  async handle(args, context) {
    const started = await startAgentConnection(context.db, {
      agentName: optionalString(args.agentName),
      baseUrl: context.env?.SPOONJOY_BASE_URL ?? optionalString(args.baseUrl),
      scopes: optionalString(args.scopes),
      requester: context.requester,
    });

    return json({
      deviceCode: started.deviceCode,
      userCode: started.request.userCode,
      authorizationUrl: started.authorizationUrl,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresAt: started.request.expiresAt.toISOString(),
      expiresIn: started.expiresIn,
      interval: started.interval,
      message:
        "Show the user authorizationUrl (or verificationUri on constrained devices) and, separately, userCode. They type the code on that page to approve; the link alone cannot approve. After approval, call poll_agent_connection with deviceCode. Never ask for their Spoonjoy password.",
    });
  },
};

const pollAgentConnectionTool: SpoonjoyApiOperation = {
  ...declaredOperation("poll_agent_connection"),
  async handle(args, context) {
    return json(await pollAgentConnection(context.db, {
      deviceCode: requiredString(args, "deviceCode"),
      tokenName: optionalString(args.tokenName),
      baseUrl: context.env?.SPOONJOY_BASE_URL ?? optionalString(args.baseUrl),
    }));
  },
};

const createApiTokenTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_api_token"),
  requiredScopes: ["tokens:write"],
  async handle(args, context) {
    const owner = await getCredentialOwner(args, context);
    const name = optionalString(args.name) ?? "Spoonjoy API token";
    const scopes = normalizeCreateApiTokenScopes(args.scopes, context.principal);
    const expiresAt = resolvePersonalTokenExpiry(args.expiresInDays);
    // A signed-in caller's token is fenced on the session version it authenticated with.
    const created = await createApiCredentialForPrincipal(
      context.db,
      { id: owner.id, sessionVersion: context.principal?.sessionVersion, credentialId: context.principal?.credentialId },
      name,
      { scopes, expiresAt, d1: d1Binding(context.env?.DB) },
    );

    return json({
      token: created.token,
      credential: formatApiCredential(created.credential),
    });
  },
};

const listApiTokensTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_api_tokens"),
  requiredScopes: ["tokens:read"],
  async handle(args, context) {
    const owner = await getCredentialOwner(args, context);
    const credentials = await context.db.apiCredential.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: "desc" },
    });

    return json({ credentials: credentials.map(formatApiCredential) });
  },
};

const revokeApiTokenTool: SpoonjoyApiOperation = {
  ...declaredOperation("revoke_api_token"),
  requiredScopes: ["tokens:write"],
  async handle(args, context) {
    const owner = await getCredentialOwner(args, context);
    const credentialId = requiredString(args, "credentialId");
    const credential = await context.db.apiCredential.findFirst({
      where: { id: credentialId, userId: owner.id },
    });

    if (!credential) throw new SpoonjoyRefusal("API token not found", 404);

    // Sets a time chosen once, so running it again after a lost answer leaves the same row.
    const revokedAt = new Date();
    const updated = credential.revokedAt
      ? credential
      : await retryApiTokenRevoke({ scope: "api_credential.revoke" }, () => context.db.apiCredential.update({
          where: { id: credential.id },
          data: { revokedAt },
        }));

    return json({
      revoked: !credential.revokedAt,
      credential: formatApiCredential(updated),
    });
  },
};

/** What an empty search of several words is told: they must all match, which a caller who guessed the query can't see. */
const ALL_WORDS_HINT = "No recipe matches all of those words. Fix: try fewer words, or put commas between them to match any.";

const searchRecipesTool: SpoonjoyApiOperation = {
  ...declaredOperation("search_recipes"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const query = optionalString(args.query);
    const chefEmail = optionalString(args.chefEmail)?.toLowerCase();
    const chefUsername = optionalString(args.chefUsername);
    const limit = normalizeLimit(args.limit);

    // Emails are private (audit 2026-10-09, findings 1 and 14). A chefEmail filter that matched any
    // account let anyone ask "does this address have a Spoonjoy account?" by comparing results, so
    // it now matches only the caller's own address (or the local owner in stdio mode), and any
    // other address returns nothing without looking it up. Usernames are public, so chefUsername
    // filters by any chef.
    // Without a principal, only a configured owner (stdio MCP mode) counts as the caller; the web
    // API never configures one, so an anonymous web caller matches no email.
    const callerEmail = (context.principal ? context.principal.email : context.defaultOwnerEmail)?.toLowerCase();
    if (chefEmail && chefEmail !== callerEmail) {
      return json({ recipes: [], hasMore: false });
    }
    const ownChef = chefEmail
      ? context.principal
        ? { id: context.principal.id }
        : await context.db.user.findUnique({ where: { email: chefEmail }, select: { id: true } })
      : null;
    const namedChef = chefUsername
      ? await context.db.user.findUnique({ where: { username: chefUsername }, select: { id: true } })
      : null;
    // Given both, they must name the same chef.
    const chef = chefEmail && chefUsername ? (ownChef && namedChef?.id === ownChef.id ? ownChef : null) : ownChef ?? namedChef;

    if ((chefEmail || chefUsername) && !chef) {
      return json({ recipes: [], hasMore: false });
    }

    const viewer = await apiViewer(context);
    let ids: string[];
    let hasMore: boolean;
    const byOrganizer = args.with !== undefined || args.without !== undefined;
    if (byOrganizer) {
      // Tags, categories and tools are the reader's own, on their own recipes.
      if (!viewer) throw new ApiAuthError("with and without look through the signed-in person's own recipes, so connect Spoonjoy first", 401);
      if (chef && chef.id !== viewer.id) return json({ recipes: [], hasMore: false });
      const organized = await findOrganizedRecipes(context.db, viewer.id, { with: args.with, without: args.without, query, limit });
      if (!organized.ok) throw new ApiAuthError(organized.message, organized.status);
      ids = organized.recipeIds;
      hasMore = organized.hasMore;
    } else {
      // One more than asked for, to tell whether others match.
      const found = await searchSpoonjoy(context.db, {
        query,
        scope: "recipes",
        ownerId: chef?.id,
        viewerId: viewer?.id ?? null,
        limit: limit + 1,
      });
      ids = found.slice(0, limit).map((result) => result.id);
      hasMore = found.length > limit;
    }
    const resultOrder = new Map(ids.map((id, index) => [id, index]));

    const recipes = ids.length
      ? await context.db.recipe.findMany({
          where: {
            id: { in: ids },
            deletedAt: null,
            ...readableRecipeWhere(viewer),
          },
          include: {
            chef: { select: { id: true, username: true } },
            covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
          },
        })
      : [];

    recipes.sort((a, b) => (resultOrder.get(a.id) as number) - (resultOrder.get(b.id) as number));
    const parts = await recipeSummaryParts(context.db, recipes.map((recipe) => recipe.id));
    const counts = await cookAndForkCounts(
      context.db,
      recipes.map((recipe) => recipe.id),
      viewer,
      await loadViewerHides(context.db, viewer?.id),
    );

    return json({
      recipes: recipes.map((recipe) => {
        const { stepCount, ingredientNames } = parts.get(recipe.id)!;
        return { ...recipeSummary(recipe, stepCount, ingredientNames), url: recipePageUrl(context, recipe.id), ...counts.get(recipe.id) };
      }),
      hasMore,
      ...(!byOrganizer && !ids.length && query?.split(",").some((part) => /\S\s+\S/.test(part)) ? { hint: ALL_WORDS_HINT } : {}),
    });
  },
};

const listRecipeOrganizersTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_recipe_organizers"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    return json(owner ? await listOrganizersWithPrisma(context.db, owner.id) : { tags: [], categories: [], tools: [] });
  },
};

const organizeRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("organize_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const recipeId = requiredString(args, "recipeId");
    const { tags, categories, tools } = args;
    // Sets fixed lists, so running it again ends the same.
    const organized = await retryD1Write({ scope: "recipe.organize.mcp" }, () =>
      organizeRecipeWithPrisma(context.db, owner.id, recipeId, { tags, categories, tools }));
    if (!organized) throw new SpoonjoyRefusal("Recipe not found", 404);
    if (!organized.ok) throw new ApiAuthError(organized.message, organized.status);
    return json({ recipeId, url: recipePageUrl(context, recipeId), organizers: organized.organizers });
  },
};

/** A tool that changes one of the owner's tags, categories or tools, by its kind and name. */
function organizerChangeTool(
  id: "rename_recipe_organizer" | "merge_recipe_organizers" | "delete_recipe_organizer",
  change: (context: SpoonjoyApiContext, ownerId: string, args: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; status: number; message: string }>,
): SpoonjoyApiOperation {
  return {
    ...declaredOperation(id),
    requiredScopes: ["kitchen:write"],
    async handle(args, context) {
      const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
      requiredString(args, "name");
      const changed = await change(context, owner.id, args);
      if (!changed.ok) throw new ApiAuthError(changed.message, changed.status);
      const { ok: _, ...answer } = changed;
      return json(answer);
    },
  };
}

const renameRecipeOrganizerTool = organizerChangeTool("rename_recipe_organizer", ({ db }, ownerId, args) =>
  renameNamedOrganizer(db, ownerId, { kind: args.kind, name: args.name, newName: requiredString(args, "newName") }));

const mergeRecipeOrganizersTool = organizerChangeTool("merge_recipe_organizers", ({ db, env }, ownerId, args) =>
  mergeNamedOrganizers({ db, d1: d1Binding(env?.DB) }, ownerId, { kind: args.kind, name: args.name, into: requiredString(args, "into") }));

const deleteRecipeOrganizerTool = organizerChangeTool("delete_recipe_organizer", ({ db }, ownerId, args) =>
  deleteNamedOrganizer(db, ownerId, { kind: args.kind, name: args.name }));

const listSavedRecipesTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_saved_recipes"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    if (!owner) return json({ recipes: [], hasMore: false });
    const limit = normalizeLimit(args.limit);
    const query = optionalString(args.query) ?? "";
    const hides = await loadViewerHides(context.db, owner.id);
    const found = withoutHidden(hides, await readSavedRecipesWithPrisma(context.db, owner.id), (recipe) => ({ type: "recipe", id: recipe.id, chefId: recipe.chef.id }))
      .filter((recipe) => matchesSavedRecipeQuery(recipe, query));
    return json({
      recipes: found.slice(0, limit).map(({ savedCookbookTitles, ...recipe }) => ({
        ...recipe,
        chef: recipe.chef.username,
        cookbooks: savedCookbookTitles,
        url: recipePageUrl(context, recipe.id),
      })),
      hasMore: found.length > limit,
    });
  },
};

const saveRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("save_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const recipeId = requiredString(args, "recipeId");
    const saved = args.saved !== false;
    if (!saved) await unsaveRecipe(context.db, { userId: owner.id, recipeId });
    else if (!await saveRecipe(context.db, { userId: owner.id, recipeId })) throw new SpoonjoyRefusal("Recipe not found", 404);
    return json({ recipeId, saved, url: recipePageUrl(context, recipeId) });
  },
};

const searchSpoonjoyTool: SpoonjoyApiOperation = {
  ...declaredOperation("search_spoonjoy"),
  requiredScopes: ["recipes:read", "cookbooks:read", "shopping_list:read"],
  async handle(args, context) {
    const query = optionalString(args.query);
    const scope = normalizeSearchScope(optionalString(args.scope));
    const email = ownerEmail(args, context)?.toLowerCase();
    const owner = email ? await readOwner(context, email) : null;

    const results = await searchSpoonjoy(context.db, {
      query,
      scope,
      viewerId: owner?.id ?? (await apiViewer(context))?.id ?? null,
      limit: normalizeLimit(args.limit),
    });

    return json({
      query: query ?? "",
      scope,
      results,
    });
  },
};

const searchShoppingListTool: SpoonjoyApiOperation = {
  ...declaredOperation("search_shopping_list"),
  requiredScopes: ["shopping_list:read"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await readOwner(context, email);
    const query = optionalString(args.query);
    const items = owner
      ? await searchSpoonjoy(context.db, {
          query,
          scope: "shopping-list",
          viewerId: owner.id,
          ownerId: owner.id,
          limit: normalizeLimit(args.limit),
        })
      : [];

    return json({
      query: query ?? "",
      items,
    });
  },
};

/** Who can read a cook's note on a recipe: whoever can read the recipe. */
function notesReadableBy(visibility: string | null | undefined): "anyone" | "the chef's household" | "only the chef" {
  if (visibility === "public") return "anyone";
  if (visibility === "household") return "the chef's household";
  return "only the chef";
}

const RECIPE_NOTES_SHOWN = 5;

/**
 * What is recorded about a recipe, for an agent asked "is this any good?": its cooks and their latest notes, and its
 * forks. Deleted cooks and what the reader blocked or reported are left out before anything is counted.
 */
async function recipeRecord(
  db: PrismaClientType,
  recipe: { id: string; sourceRecipeId: string | null },
  viewer: RecipeViewer,
  hides: ViewerHides,
) {
  const spoons = await db.recipeSpoon.findMany({
    where: { recipeId: recipe.id, deletedAt: null },
    orderBy: [{ cookedAt: "desc" }, { id: "desc" }],
    select: { id: true, chefId: true, note: true, nextTime: true, cookedAt: true, chef: { select: { username: true } } },
  });
  const forks = await db.recipe.findMany({
    where: { sourceRecipeId: recipe.id, deletedAt: null, ...readableRecipeWhere(viewer) },
    select: { id: true, chefId: true },
  });
  const original = recipe.sourceRecipeId
    ? await db.recipe.findFirst({
        where: { id: recipe.sourceRecipeId, deletedAt: null, ...readableRecipeWhere(viewer) },
        select: { id: true, title: true, chefId: true, chef: { select: { username: true } } },
      })
    : null;
  const cooks = withoutHidden(hides, spoons, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chefId }));
  const [latest] = cooks;
  const shownOriginal = original && !hidesContent(hides, "recipe", original.id, original.chefId) ? original : null;
  return {
    cooks: {
      count: cooks.length,
      lastCookedAt: latest ? latest.cookedAt.toISOString() : null,
      notes: cooks
        .filter((spoon) => spoon.note || spoon.nextTime)
        .slice(0, RECIPE_NOTES_SHOWN)
        .map((spoon) => ({ chef: spoon.chef.username, note: spoon.note, nextTime: spoon.nextTime, cookedAt: spoon.cookedAt.toISOString() })),
    },
    forks: {
      count: withoutHidden(hides, forks, (fork) => ({ type: "recipe", id: fork.id, chefId: fork.chefId })).length,
      forkedFrom: shownOriginal ? { id: shownOriginal.id, title: shownOriginal.title, chef: shownOriginal.chef.username } : null,
    },
  };
}

/** Each recipe's logged cooks and readable forks, counted as recipeRecord counts them, for suggesting what to cook. */
async function cookAndForkCounts(db: PrismaClientType, recipeIds: string[], viewer: RecipeViewer, hides: ViewerHides) {
  const counts = new Map(recipeIds.map((id) => [id, { cookCount: 0, forkCount: 0 }]));
  if (recipeIds.length === 0) return counts;
  const spoons = await db.recipeSpoon.findMany({
    where: { recipeId: { in: recipeIds }, deletedAt: null },
    select: { id: true, chefId: true, recipeId: true },
  });
  const forks = await db.recipe.findMany({
    where: { sourceRecipeId: { in: recipeIds }, deletedAt: null, ...readableRecipeWhere(viewer) },
    select: { id: true, chefId: true, sourceRecipeId: true },
  });
  for (const spoon of withoutHidden(hides, spoons, (row) => ({ type: "spoon", id: row.id, chefId: row.chefId }))) {
    counts.get(spoon.recipeId)!.cookCount += 1;
  }
  for (const fork of withoutHidden(hides, forks, (row) => ({ type: "recipe", id: row.id, chefId: row.chefId }))) {
    counts.get(fork.sourceRecipeId!)!.forkCount += 1;
  }
  return counts;
}

/** One answer for a recipe that isn't there and one the caller can't read, so it never tells which. */
const NO_SUCH_RECIPE = {
  recipe: null,
  message: "No recipe you can read has that id or exact title. Find recipes with search_recipes.",
};

const getRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_recipe"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const viewer = await apiViewer(context);
    const recipe = await findRecipeByIdOrTitle(context.db, args, viewer);
    if (!recipe) return json(NO_SUCH_RECIPE);
    // What the person blocked or reported reads as no recipe for them, as it does on the web and in the app.
    const hides = await loadViewerHides(context.db, viewer?.id);
    if (hidesContent(hides, "recipe", recipe.id, recipe.chefId)) return json(NO_SUCH_RECIPE);
    const record = await recipeRecord(context.db, recipe, viewer, hides);
    // The earlier steps a step folds in, as the recipe page lists them with that step's ingredients.
    const uses = await context.db.stepOutputUse.findMany({
      where: { recipeId: recipe.id },
      orderBy: { outputStepNum: "asc" },
      include: { outputOfStep: { select: { stepNum: true, stepTitle: true } } },
    });
    const formatted = formatRecipe(recipe);
    return json({
      recipe: {
        ...formatted,
        url: recipePageUrl(context, recipe.id),
        steps: formatted.steps.map((step) => ({
          ...step,
          usesSteps: uses
            .filter((use) => use.inputStepNum === step.stepNum)
            .map((use) => ({ stepNum: use.outputOfStep.stepNum, title: use.outputOfStep.stepTitle })),
        })),
        // The original's id only where its forkedFrom is shown: a private original's id stays with those who can read it.
        sourceRecipeId: record.forks.forkedFrom?.id ?? null,
        ...record,
        notesReadableBy: notesReadableBy(recipe.visibility),
        // Only the recipe's cook files it (recipes.$id.organize.tsx), so only they read how.
        organizers: viewer?.id === recipe.chefId ? await recipeOrganizersWithPrisma(context.db, recipe.id) : null,
      },
    });
  },
};

const PRINT_UNIT_SYSTEMS: readonly UnitSystem[] = ["original", "metric", "us", "imperial"];

function printScale(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0.25 || value > 50) {
    throw new ApiAuthError("scale must be a number from 0.25 to 50", 400);
  }
  return value;
}

function printUnitSystem(value: unknown): UnitSystem {
  if (value === undefined || value === null) return "original";
  if (!PRINT_UNIT_SYSTEMS.includes(value as UnitSystem)) throw new ApiAuthError("unitSystem must be original, metric, us or imperial", 400);
  return value as UnitSystem;
}

// The one page a person prints, as the recipe page prints it (app/components/recipe/RecipePrintPage.tsx): the same
// program, the reader's own layout and next-time notes, and a link that opens it ready to print.
const printRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("print_recipe"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const recipeId = requiredString(args, "recipeId");
    const scale = printScale(args.scale);
    const unitSystem = printUnitSystem(args.unitSystem);
    const viewer = await apiViewer(context);
    const recipe = await context.db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(viewer) },
      include: {
        chef: { select: { username: true } },
        sourceRecipe: { select: { title: true, chefId: true, visibility: true, chef: { select: { username: true } } } },
        steps: {
          orderBy: { stepNum: "asc" },
          include: {
            ingredients: { include: { unit: true, ingredientRef: true } },
            usingSteps: { include: { outputOfStep: { select: { stepNum: true, stepTitle: true } } }, orderBy: { outputStepNum: "asc" } },
          },
        },
      },
    });
    const hides = await loadViewerHides(context.db, viewer?.id);
    if (!recipe || hidesContent(hides, "recipe", recipe.id, recipe.chefId)) throw new ApiAuthError("Recipe not found", 404);

    const spoons = viewer
      ? await context.db.recipeSpoon.findMany({
        where: { recipeId: recipe.id, chefId: viewer.id, deletedAt: null, nextTime: { not: null } },
        orderBy: [{ cookedAt: "desc" }, { id: "desc" }],
        select: { nextTime: true },
      })
      : [];
    const nextTimeNotes = spoons.flatMap((spoon) => spoon.nextTime?.trim() || []).slice(0, RECIPE_PAGE_MAX_NOTES);
    const source = recipe.sourceRecipe;
    const forkedFrom = source && canRead(viewer, source) ? { title: source.title, chefUsername: source.chef.username } : null;
    const origin = siteOrigin(context);
    const input: RecipePageInput = {
      title: recipe.title,
      servings: recipe.servings,
      chefUsername: recipe.chef.username,
      forkedFrom,
      webSource: recipe.sourceUrl,
      nextTimeNotes,
      source: `${origin.replace(/^https?:\/\//, "")}/recipes/${recipe.id}`,
      steps: recipe.steps.map((step) => ({
        stepNum: step.stepNum,
        title: step.stepTitle,
        description: step.description,
        duration: step.duration,
        ingredients: step.ingredients.map((ingredient) => ({ quantity: ingredient.quantity, unit: ingredient.unit.name, name: ingredient.ingredientRef.name })),
        usesSteps: step.usingSteps.map((use) => ({ stepNum: use.outputOfStep.stepNum, title: use.outputOfStep.stepTitle })),
      })),
    };
    const layout = await readRecipeView(context.db, viewer?.id);
    const query = new URLSearchParams({ print: "1" });
    if (scale !== 1) query.set("scale", String(scale));
    if (unitSystem !== "original") query.set("units", unitSystem);
    return json({
      title: recipe.title,
      printUrl: `${origin}/recipes/${recipe.id}?${query}`,
      layout,
      text: recipePageText(recipePageTree(recipePageData(input, { scale, unitSystem }), layout)),
    });
  },
};
const listRecipeCoversTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_recipe_covers"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const limit = normalizeBrowseLimit(args.limit);
    const offset = normalizeOffset(args.offset);
    const recipe = await context.db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await readerFor(context, principal.id)) },
      select: {
        id: true,
        title: true,
        chefId: true,
        activeCoverId: true,
        activeCoverVariant: true,
        coverMode: true,
      },
    });
    const hides = await loadViewerHides(context.db, principal.id);
    if (!recipe || hidesContent(hides, "recipe", recipe.id, recipe.chefId)) throw new ApiAuthError("Recipe not found", 404);

    const canReadFullHistory = recipe.chefId === principal.id && principal.scopes.includes("kitchen:write");
    // Settled first, so the history read below already sees it failed.
    const [activeCover] = await settleStuckCoverGenerations(stuckCoverStore(context.db, d1Binding(context.env?.DB)), recipe.id, [
      recipe.activeCoverId
        ? await context.db.recipeCover.findFirst({
            where: { id: recipe.activeCoverId, recipeId: recipe.id },
          })
        : null,
    ]);

    if (!canReadFullHistory) {
      const publicActiveCover = activeCoverDisplayFields(recipe, activeCover ? [activeCover] : []).activeCover;
      const publicCovers = publicActiveCover && offset === 0 ? [publicActiveCover] : [];
      return json({
        covers: publicCovers,
        activeCover: publicActiveCover,
        pagination: paginationFor(publicCovers.length, limit, offset, false),
      });
    }

    const includeArchived = args.includeArchived === true;
    // A generation whose job died reads as failed, not processing forever.
    const covers = await settleStuckCoverGenerations(stuckCoverStore(context.db, d1Binding(context.env?.DB)), recipe.id, await context.db.recipeCover.findMany({
      where: {
        recipeId: recipe.id,
        ...(includeArchived ? {} : { status: { not: "archived" }, archivedAt: null }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      skip: offset,
    }));
    const page = covers.slice(0, limit);
    const activePayload = activeCover ? fullCoverPayload(activeCover, recipe) : null;
    return json({
      covers: page.map((cover) => fullCoverPayload(cover, recipe)),
      activeCover: activePayload,
      pagination: paginationFor(page.length, limit, offset, covers.length > limit),
    });
  },
};

const listRecipeSpoonImagesTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_recipe_spoon_images"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const recipe = await context.db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null },
      select: { id: true, chefId: true },
    });
    if (!recipe) throw new ApiAuthError("Recipe not found", 404);
    if (recipe.chefId !== principal.id) throw new ApiAuthError("Unauthorized", 403);

    const limit = normalizeBrowseLimit(args.limit);
    const offset = normalizeOffset(args.offset);
    const spoons = await context.db.recipeSpoon.findMany({
      where: {
        recipeId,
        deletedAt: null,
        photoUrl: { not: null },
        NOT: { photoUrl: "" },
      },
      select: {
        id: true,
        recipeId: true,
        chefId: true,
        photoUrl: true,
        cookedAt: true,
        createdAt: true,
        updatedAt: true,
        chef: { select: { id: true, username: true, photoUrl: true } },
      },
      orderBy: [{ cookedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      skip: offset,
    });
    // Leaves out the cooks of chefs the owner blocked or reported, and cooks they reported, as the recipe page does.
    const hides = await loadViewerHides(context.db, principal.id);
    const page = withoutHidden(hides, spoons, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chefId }))
      .filter((spoon): spoon is typeof spoon & { photoUrl: string } => nonEmptyString(spoon.photoUrl))
      .slice(0, limit);
    return json({
      spoonImages: page.map((spoon) => ({
        id: spoon.id,
        recipeId: spoon.recipeId,
        chefId: spoon.chefId,
        photoUrl: spoon.photoUrl,
        cookedAt: spoon.cookedAt.toISOString(),
        createdAt: spoon.createdAt.toISOString(),
        updatedAt: spoon.updatedAt.toISOString(),
        chef: spoon.chef,
      })),
      pagination: paginationFor(page.length, limit, offset, spoons.length > limit),
    });
  },
};

const createRecipeCoverFromUploadTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_recipe_cover_from_upload"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const uploadId = photoUploadIdArgument(args, "imageUrl");
    const activate = optionalBooleanArgument(args, "activateWhenReady", optionalBooleanArgument(args, "activate"));
    const generateEditorial = optionalBooleanArgument(args, "generateEditorial", true);
    const dryRun = optionalBooleanArgument(args, "dryRun");
    const idempotencyKey = optionalString(args.idempotencyKey);
    const promptAddition = sanitizeRecipeCoverPromptAddition(optionalStringArgument(args, "promptAddition"));
    const postAsSpoon = optionalBooleanArgument(args, "postAsSpoon");
    const note = optionalStringArgument(args, "note") ?? null;
    const nextTime = optionalStringArgument(args, "nextTime") ?? null;
    const cookedAt = optionalIsoDateArgument(args, "cookedAt");

    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    const createCoverFromImage = async (imageUrl: string, mutationKey: string | null) => {
      const spoon = postAsSpoon
        ? (await createRecipeSpoon(context.db, {
            chefId: principal.id,
            recipeId,
            photoUrl: imageUrl,
            note,
            nextTime,
            cookedAt,
          })).spoon
        : null;

      const cover = await createCover(context.db, {
        recipeId,
        imageUrl,
        sourceType: spoon ? "spoon" : "chef-upload",
        sourceSpoonId: spoon?.id,
        status: generateEditorial ? "processing" : "ready",
        createdById: principal.id,
        sourceImageUrl: imageUrl,
        generationStatus: generateEditorial ? "processing" : "none",
        promptAddition,
      });

      if (generateEditorial) {
        await scheduleRecipeCoverStylization(context, {
          userId: principal.id,
          recipeId,
          coverId: cover.id,
          rawPhotoUrl: imageUrl,
          recipeTitle: recipe.title,
          sourceType: spoon ? "spoon" : "chef-upload",
          promptAddition,
          activateWhenReady: activate,
          suppressAutoActivation: !activate,
          activationGuard: activate
            ? {
                activeCoverId: recipe.activeCoverId,
                activeCoverVariant: recipe.activeCoverVariant,
                coverMode: recipe.coverMode,
              }
            : undefined,
        });
      } else if (activate) {
        await setActiveRecipeCover(context.db, {
          recipeId,
          coverId: cover.id,
          variant: "image",
        }, d1Binding(context.env?.DB));
      }

      const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
      const createdCover = await reloadFullCoverPayload(context, nextRecipe, cover.id);
      const activeCover = await activeFullCoverPayload(context, nextRecipe);
      return coverMutationResponse({
        activeCover,
        previousActiveCover,
        createdCover,
        generationStatus: createdCover.generationStatus,
        nextActions: activate ? ["get_cover_generation_status"] : ["set_active_recipe_cover", "get_cover_generation_status"],
        idempotencyKey: mutationKey,
      });
    };

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "create_recipe_cover_from_upload",
      recipeId,
      args,
      idempotencyKey,
      dryRun,
      write: async (mutationKey) => {
        if (uploadId && !(await photoUploadIsUsable(context.db, { uploadId, ownerId: principal.id }))) {
          throw new ApiAuthError(PHOTO_UPLOAD_REFUSAL, 404);
        }
        if (!uploadId) {
          await validateRecipeCoverImageSource({
            imageUrl: requiredString(args, "imageUrl"),
            ownerId: principal.id,
            bucket: context.bucket,
            allowLocalImageFallback: context.allowLocalImageFallback,
          });
        }

        if (dryRun) {
          return coverMutationResponse({
            activeCover: previousActiveCover,
            previousActiveCover,
            createdCover: null,
            generationStatus: "dry_run",
            nextActions: ["create_recipe_cover_from_upload"],
            idempotencyKey: mutationKey,
          });
        }

        // An upload is stored where a photo of its kind goes: with the spoon when one preserves it.
        if (uploadId) {
          return spendPhotoUpload(context.db, {
            uploadId,
            ownerId: principal.id,
            namespace: postAsSpoon ? "spoons" : "recipes",
            bucket: context.bucket,
            allowLocalImageFallback: context.allowLocalImageFallback,
          }, (stored) => createCoverFromImage(stored.imageUrl, mutationKey));
        }
        return createCoverFromImage(requiredString(args, "imageUrl"), mutationKey);
      },
    });
  },
};

const generateRecipeCoverPlaceholderTool: SpoonjoyApiOperation = {
  ...declaredOperation("generate_recipe_cover_placeholder"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const idempotencyKey = requiredString(args, "idempotencyKey");
    const promptAddition = sanitizeRecipeCoverPromptAddition(optionalStringArgument(args, "promptAddition"));
    const activateWhenReady = optionalBooleanArgument(args, "activateWhenReady");
    const dryRun = optionalBooleanArgument(args, "dryRun");
    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "generate_recipe_cover_placeholder",
      recipeId,
      args,
      idempotencyKey,
      dryRun,
      write: async (mutationKey) => {
        if (dryRun) {
          return coverMutationResponse({
            activeCover: previousActiveCover,
            previousActiveCover,
            createdCover: null,
            generationStatus: "dry_run",
            nextActions: ["generate_recipe_cover_placeholder"],
            idempotencyKey: mutationKey,
          });
        }

        const cover = await createCover(context.db, {
          recipeId,
          imageUrl: "",
          sourceType: "ai-placeholder",
          status: "processing",
          createdById: principal.id,
          generationStatus: "processing",
          promptAddition,
        });

        await scheduleRecipePlaceholderGeneration(context, {
          userId: principal.id,
          recipeId,
          coverId: cover.id,
          title: recipe.title,
          description: recipe.description,
          promptAddition,
          activateWhenReady,
          activationGuard: activateWhenReady
            ? {
                activeCoverId: recipe.activeCoverId,
                activeCoverVariant: recipe.activeCoverVariant,
                coverMode: recipe.coverMode,
              }
            : undefined,
        }, {
          scheduling: "waitUntil",
        });

        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        const createdCover = await reloadFullCoverPayload(context, nextRecipe, cover.id);
        const activeCover = await activeFullCoverPayload(context, nextRecipe);
        return coverMutationResponse({
          activeCover,
          previousActiveCover,
          createdCover,
          generationStatus: createdCover.generationStatus,
          nextActions: ["get_cover_generation_status"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const createRecipeCoverFromSpoonTool: SpoonjoyApiOperation = {
  name: "create_recipe_cover_from_spoon",
  description: "Create a recipe cover candidate from an existing spoon photo.",
  requiredScopes: ["kitchen:write"],
  inputSchema: {
    type: "object",
    properties: {
      recipeId: { type: "string" },
      spoonId: { type: "string" },
      activate: { type: "boolean" },
      generateEditorial: { type: "boolean" },
      idempotencyKey: { type: "string" },
      dryRun: { type: "boolean" },
    },
    required: ["recipeId", "spoonId"],
    additionalProperties: false,
  },
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const spoonId = requiredString(args, "spoonId");
    const activate = optionalBooleanArgument(args, "activate");
    const generateEditorial = optionalBooleanArgument(args, "generateEditorial", true);
    const dryRun = optionalBooleanArgument(args, "dryRun");
    const idempotencyKey = optionalString(args.idempotencyKey);

    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "create_recipe_cover_from_spoon",
      recipeId,
      args,
      idempotencyKey,
      dryRun,
      write: async (mutationKey) => {
        const spoon = await context.db.recipeSpoon.findFirst({
          where: {
            id: spoonId,
            recipeId,
            deletedAt: null,
            photoUrl: { not: null },
            NOT: { photoUrl: "" },
          },
          select: { id: true, photoUrl: true },
        });
        if (!spoon?.photoUrl) throw new ApiAuthError("Spoon photo not found", 404);

        if (dryRun) {
          return coverMutationResponse({
            activeCover: previousActiveCover,
            previousActiveCover,
            createdCover: null,
            generationStatus: "dry_run",
            nextActions: ["create_recipe_cover_from_spoon"],
            idempotencyKey: mutationKey,
          });
        }

        const cover = await createCover(context.db, {
          recipeId,
          imageUrl: spoon.photoUrl,
          sourceType: "spoon",
          sourceSpoonId: spoon.id,
          status: generateEditorial ? "processing" : "ready",
          createdById: principal.id,
          sourceImageUrl: spoon.photoUrl,
          generationStatus: generateEditorial ? "processing" : "none",
        });

        if (generateEditorial) {
          await scheduleRecipeCoverStylization(context, {
            userId: principal.id,
            recipeId,
            coverId: cover.id,
            rawPhotoUrl: spoon.photoUrl,
            recipeTitle: recipe.title,
            sourceType: "spoon",
            activateWhenReady: activate,
            suppressAutoActivation: !activate,
            activationGuard: activate
              ? {
                  activeCoverId: recipe.activeCoverId,
                  activeCoverVariant: recipe.activeCoverVariant,
                  coverMode: recipe.coverMode,
                }
              : undefined,
          });
        } else if (activate) {
          await setActiveRecipeCover(context.db, {
            recipeId,
            coverId: cover.id,
            variant: "image",
          }, d1Binding(context.env?.DB));
        }

        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        const createdCover = await reloadFullCoverPayload(context, nextRecipe, cover.id);
        const activeCover = await activeFullCoverPayload(context, nextRecipe);
        return coverMutationResponse({
          activeCover,
          previousActiveCover,
          createdCover,
          generationStatus: createdCover.generationStatus,
          nextActions: activate ? ["get_cover_generation_status"] : ["set_active_recipe_cover", "get_cover_generation_status"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const regenerateRecipeCoverTool: SpoonjoyApiOperation = {
  ...declaredOperation("regenerate_recipe_cover"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const coverId = requiredString(args, "coverId");
    const activateWhenReady = optionalBooleanArgument(args, "activateWhenReady");
    const dryRun = optionalBooleanArgument(args, "dryRun");
    const idempotencyKey = optionalString(args.idempotencyKey);
    const promptAddition = sanitizeRecipeCoverPromptAddition(optionalStringArgument(args, "promptAddition"));
    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "regenerate_recipe_cover",
      recipeId,
      args,
      idempotencyKey,
      dryRun,
      write: async (mutationKey) => {
        const cover = await context.db.recipeCover.findFirst({ where: { id: coverId, recipeId } });
        if (!cover) throw new ApiAuthError("Cover not found", 404);
        if (cover.status === "archived" || cover.archivedAt) {
          throw new ApiAuthError("Archived covers cannot be regenerated", 400);
        }
        const rawPhotoUrl = cover.sourceImageUrl || cover.imageUrl;
        if (!rawPhotoUrl.trim()) throw new ApiAuthError("Cover has no source image", 400);

        if (dryRun) {
          return coverMutationResponse({
            activeCover: previousActiveCover,
            previousActiveCover,
            createdCover: fullCoverPayload(cover, recipe),
            generationStatus: "dry_run",
            nextActions: ["regenerate_recipe_cover"],
            idempotencyKey: mutationKey,
          });
        }

        const regeneration = await startRecipeCoverRegeneration(context.db, cover, {
          createdById: principal.id,
          rawPhotoUrl,
          promptAddition,
        });
        await scheduleRecipeCoverStylization(context, {
          userId: principal.id,
          recipeId,
          coverId: regeneration.coverId,
          parentCoverId: regeneration.parentCoverId,
          promptAddition,
          rawPhotoUrl,
          recipeTitle: recipe.title,
          sourceType: cover.sourceType === "spoon" ? "spoon" : "chef-upload",
          activateWhenReady,
          suppressAutoActivation: !activateWhenReady,
          activationGuard: activateWhenReady
            ? {
                activeCoverId: recipe.activeCoverId,
                activeCoverVariant: recipe.activeCoverVariant,
                coverMode: recipe.coverMode,
              }
            : undefined,
        });

        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        const regeneratedCover = await reloadFullCoverPayload(context, nextRecipe, regeneration.coverId);
        const activeCover = await activeFullCoverPayload(context, nextRecipe);
        return coverMutationResponse({
          activeCover,
          previousActiveCover,
          createdCover: regeneratedCover,
          generationStatus: regeneratedCover.generationStatus,
          nextActions: ["get_cover_generation_status"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const getCoverGenerationStatusTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_cover_generation_status"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const coverId = requiredString(args, "coverId");
    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const found = await context.db.recipeCover.findFirst({ where: { id: coverId, recipeId } });
    if (!found) throw new ApiAuthError("Cover not found", 404);
    // A generation whose job died reads as failed, so a client polling this stops.
    const [cover] = await settleStuckCoverGenerations(stuckCoverStore(context.db, d1Binding(context.env?.DB)), recipeId, [found]);
    return json({
      cover: fullCoverPayload(cover, recipe),
      activeCover: await activeFullCoverPayload(context, recipe),
    });
  },
};

const setActiveRecipeCoverTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_active_recipe_cover"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const coverId = requiredString(args, "coverId");
    const variant = requiredCoverVariant(args, "variant");
    const idempotencyKey = optionalString(args.idempotencyKey);

    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "set_active_recipe_cover",
      recipeId,
      args,
      idempotencyKey,
      dryRun: false,
      write: async (mutationKey) => {
        await setActiveRecipeCover(context.db, { recipeId, coverId, variant }, d1Binding(context.env?.DB));
        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        return activeCoverMutationResponse({
          activeCover: await activeFullCoverPayload(context, nextRecipe),
          previousActiveCover,
          archivedCover: null,
          nextActions: ["list_recipe_covers", "get_recipe"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const setRecipeNoCoverTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_recipe_no_cover"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    if (args.confirmNoCover !== true) {
      throw new ApiAuthError("confirmNoCover must be true", 400);
    }
    const idempotencyKey = requiredString(args, "idempotencyKey");
    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "set_recipe_no_cover",
      recipeId,
      args,
      idempotencyKey,
      dryRun: false,
      write: async (mutationKey) => {
        await clearActiveRecipeCover(context.db, recipeId, d1Binding(context.env?.DB));
        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        return activeCoverMutationResponse({
          activeCover: await activeFullCoverPayload(context, nextRecipe),
          previousActiveCover,
          archivedCover: null,
          warnings: [],
          nextActions: ["list_recipe_covers", "get_recipe"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const archiveRecipeCoverTool: SpoonjoyApiOperation = {
  ...declaredOperation("archive_recipe_cover"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const coverId = requiredString(args, "coverId");
    const replacementCoverId = optionalString(args.replacementCoverId) ?? null;
    const replacementVariant = optionalCoverVariant(args, "replacementVariant");
    const confirmNoCover = optionalBooleanArgument(args, "confirmNoCover");
    const deleteSafeObjects = optionalBooleanArgument(args, "deleteSafeObjects");
    const idempotencyKey = optionalString(args.idempotencyKey);

    const recipe = await findOwnedCoverMutationRecipe(context, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(context, recipe);

    return runIdempotentMcpCoverMutation(context, principal, {
      operation: "archive_recipe_cover",
      recipeId,
      args,
      idempotencyKey,
      dryRun: false,
      write: async (mutationKey) => {
        const result = await archiveRecipeCover(context.db, {
          recipeId,
          coverId,
          replacementCoverId,
          replacementVariant,
          confirmNoCover,
        }, d1Binding(context.env?.DB));
        const archivedCoverId = result.archivedCover.id;

        const nextRecipe = await reloadCoverMutationRecipe(context, recipeId);
        const warnings = deleteSafeObjects
          ? ["deleteSafeObjects is not implemented; the cover record was archived without deleting image objects."]
          : [];
        return activeCoverMutationResponse({
          activeCover: await activeFullCoverPayload(context, nextRecipe),
          previousActiveCover,
          archivedCover: await reloadFullCoverPayload(context, nextRecipe, archivedCoverId),
          warnings,
          nextActions: ["list_recipe_covers", "get_recipe"],
          idempotencyKey: mutationKey,
        });
      },
    });
  },
};

const createRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    // Only the checks and the write retry on a lost race: nothing after the write may run twice.
    const { owner, title, imageUrl, created, coverId } = await withRaceRetry(async () => {
      const email = requireOwnerEmail(args, context);
      const title = requiredString(args, "title");
      assertAcceptableText(optionalString(args.description));
      const imageUrl = optionalString(args.imageUrl);
      const steps = parseNewSteps(args.steps);
      const chosenVisibility = optionalVisibility(args);

      const owner = await getOrCreateOwner(context, email);
      const titleUniqueness = await validateActiveRecipeTitleUnique(context.db, {
        chefId: owner.id,
        title,
      });
      if (!titleUniqueness.valid) throw new SpoonjoyRefusal(titleUniqueness.error);
      const visibility = chosenVisibility ?? await cookRecipeVisibilityDefault(context.db, owner.id);
      if (imageUrl) {
        await validateRecipeCoverImageSource({
          imageUrl,
          ownerId: owner.id,
          bucket: context.bucket,
          allowLocalImageFallback: context.allowLocalImageFallback,
        });
      }

      const d1 = d1Binding(context.env?.DB);
      let created: { id: string };
      let coverId: string | null = null;
      if (d1) {
        // One atomic batch: the recipe, its steps and its cover (created and made active) apply
        // together, and the title is re-checked as they are written.
        const now = new Date();
        const recipeId = crypto.randomUUID();
        created = { id: recipeId };
        const newCoverId = crypto.randomUUID();
        coverId = newCoverId;
        // The ids are chosen before the first try, so after a transient D1 error the batch either
        // finds the recipe its earlier try wrote or writes once. A late earlier try makes a retry
        // fail its own title guard; the check finds that recipe and takes it as the answer.
        await retryD1Write({
          scope: "recipe.create.mcp",
          applied: async () =>
            (await d1ReadBatch(d1, [[`SELECT 1 FROM "Recipe" WHERE "id" = ? AND "chefId" = ?`, recipeId, owner.id]]))[0]!.length > 0
              ? true
              : null,
        }, async () => {
          await d1WriteBatch(d1, [
            activeRecipeTitleFreeGuard(owner.id, title),
            recipeInsertStatement({
              id: recipeId,
              title,
              description: optionalString(args.description) ?? null,
              servings: optionalString(args.servings) ?? null,
              sourceUrl: optionalString(args.sourceUrl) ?? null,
              chefId: owner.id,
              visibility,
              now,
            }),
            ...recipeStepsReplaceStatements(recipeId, normalizedReplacementSteps(steps), now),
            ...(imageUrl
              ? [
                coverInsertStatement({ id: newCoverId, recipeId: recipeId, imageUrl, sourceType: "chef-upload" }, now),
                recipeUpdateStatement(recipeId, activeImageCover(newCoverId), now),
              ]
              // No image: the processing placeholder the website writes; generation fills it in.
              : [coverInsertStatement({ id: newCoverId, recipeId: recipeId, ...placeholderCoverFields(owner.id) }, now)]),
          ]);
          return true;
        });
      } else {
        created = await context.db.recipe.create({
          data: {
            title,
            description: optionalString(args.description) ?? null,
            servings: optionalString(args.servings) ?? null,
            sourceUrl: optionalString(args.sourceUrl) ?? null,
            chefId: owner.id,
            visibility,
          },
        });

        await replaceRecipeSteps(context.db, created.id, steps);
        coverId = (await createCover(context.db, imageUrl
          ? { recipeId: created.id, imageUrl, sourceType: "chef-upload" }
          : { recipeId: created.id, ...placeholderCoverFields(owner.id) })).id;
      }
      return { owner, title, imageUrl, created, coverId };
    });
    if (!imageUrl && coverId) {
      // The recipe is saved; a scheduling failure is logged and captured, never a failed create.
      await runAfterRecipeSave(() => scheduleRecipePlaceholderGeneration(context, {
        userId: owner.id,
        recipeId: created.id,
        coverId,
        title,
        description: optionalString(args.description) ?? null,
        // Like the website, let the placeholder become the active cover while the recipe has none.
        suppressAutoActivation: false,
      }, { scheduling: "waitUntil" }), {
        env: context.env ?? null,
        waitUntil: context.waitUntil,
        distinctId: owner.id,
        surface: "recipe_create",
      });
    }
    if (imageUrl && coverId) {
      await scheduleRecipeCoverStylization(context, {
        userId: owner.id,
        recipeId: created.id,
        coverId,
        rawPhotoUrl: imageUrl,
        recipeTitle: title,
        sourceType: "chef-upload",
      });
      await activateRecipeCoverWithBestAvailableVariant(context.db, {
        recipeId: created.id,
        coverId,
      }, d1Binding(context.env?.DB));
    }

    const recipe = await context.db.recipe.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        chef: { select: { id: true, username: true } },
        covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
        steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } },
      },
    });

    return json({ recipe: formatRecipe(recipe) });
  },
};

const updateRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("update_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    // Only the checks and the write retry on a lost race: nothing after the write may run twice.
    const { owner, title, imageUrl, existing, coverId } = await withRaceRetry(async () => {
      const email = requireOwnerEmail(args, context);
      const id = requiredString(args, "id");
      const title = hasArgument(args, "title") ? requiredString(args, "title") : undefined;
      const description = optionalNullableStringArgument(args, "description");
      const servings = optionalNullableStringArgument(args, "servings");
      const sourceUrl = optionalNullableStringArgument(args, "sourceUrl");
      const visibility = optionalVisibility(args);
      const requestedImageUrl = optionalNullableStringArgument(args, "imageUrl");
      if (hasArgument(args, "steps") && hasArgument(args, "stepPatches")) throw new SpoonjoyRefusal("Pass steps or stepPatches, not both");
      const steps = hasArgument(args, "steps") ? parseStepUpdates(args.steps) : undefined;
      const stepPatches = hasArgument(args, "stepPatches") ? parseStepPatches(args.stepPatches) : undefined;

      const owner = await getOrCreateOwner(context, email);
      const existing = await context.db.recipe.findFirst({
        where: { id, chefId: owner.id, deletedAt: null },
        select: { id: true, title: true, activeCoverId: true },
      });
      if (!existing) throw new SpoonjoyRefusal("Recipe not found", 404);
      // The same image as the active cover is that cover, not a new one, so an agent repeating
      // the call (after a lost answer or a retryable error) never adds a second cover.
      const repeatsActiveCover = Boolean(requestedImageUrl && existing.activeCoverId) && (await context.db.recipeCover.count({
        where: { id: existing.activeCoverId!, recipeId: existing.id, imageUrl: requestedImageUrl!, archivedAt: null },
      })) > 0;
      const imageUrl = repeatsActiveCover ? null : requestedImageUrl;
      const stepsPlan = steps
        ? planRecipeStepsUpdate(existing.id, await loadCurrentRecipeSteps(context.db, existing.id), steps, new Date())
        : stepPatches
          ? planRecipeStepPatches(existing.id, await loadCurrentRecipeSteps(context.db, existing.id), stepPatches, new Date())
          : undefined;

      const data: Pick<RecipeFields, "title" | "description" | "servings" | "sourceUrl" | "visibility"> = {};
      if (title !== undefined) {
        const titleUniqueness = await validateActiveRecipeTitleUnique(context.db, {
          chefId: owner.id,
          title,
          excludeRecipeId: existing.id,
        });
        if (!titleUniqueness.valid) throw new SpoonjoyRefusal(titleUniqueness.error);
        data.title = title;
      }
      if (description !== undefined) {
        assertAcceptableText(description);
        data.description = description;
      }
      if (servings !== undefined) data.servings = servings;
      if (sourceUrl !== undefined) data.sourceUrl = sourceUrl;
      if (visibility !== undefined) data.visibility = visibility;

      if (imageUrl) {
        await validateRecipeCoverImageSource({
          imageUrl,
          ownerId: owner.id,
          bucket: context.bucket,
          allowLocalImageFallback: context.allowLocalImageFallback,
        });
      }

      const d1 = d1Binding(context.env?.DB);
      let coverId: string | null = null;
      if (d1 && (Object.keys(data).length > 0 || stepsPlan || imageUrl)) {
        // One atomic batch: the field changes, the step update and the new cover (created
        // and made active) apply together. The guards re-check that the recipe is still active
        // and a new title still free, and that the steps are still the ones the update was planned from.
        const now = new Date();
        coverId = imageUrl ? crypto.randomUUID() : null;
        const appliedMarker = coverId
          ? ([`SELECT 1 FROM "RecipeCover" WHERE "id" = ? AND "recipeId" = ?`, coverId, existing.id] as const)
          : ([`SELECT 1 FROM "Recipe" WHERE "id" = ? AND "updatedAt" = ?`, existing.id, d1Timestamp(now)] as const);
        // The batch's ids and timestamp are chosen once, so after a transient D1 error it either
        // finds its earlier try's cover (or its stamp on the recipe) or writes once.
        await retryD1Write({
          scope: "recipe.update.mcp",
          applied: async () => ((await d1ReadBatch(d1, [[...appliedMarker]]))[0]!.length > 0 ? true : null),
        }, async () => {
          await d1WriteBatch(d1, [
            recipeActiveGuard(existing.id),
            ...(title === undefined ? [] : [activeRecipeTitleFreeGuard(owner.id, title, existing.id)]),
            ...(stepsPlan ? [stepsPlan.guard, ...stepsPlan.statements] : []),
            ...(coverId
              ? [coverInsertStatement({ id: coverId, recipeId: existing.id, imageUrl: imageUrl!, sourceType: "chef-upload" }, now)]
              : []),
            recipeUpdateStatement(existing.id, { ...data, ...(coverId ? activeImageCover(coverId) : {}) }, now),
            // A cookbook that holds the recipe shows its cover, and counts it only for those who can read it.
            ...(coverId || data.visibility ? [cookbooksForRecipeTouchStatement(existing.id, now)] : []),
          ]);
          return true;
        });
      } else {
        if (Object.keys(data).length > 0) {
          await context.db.recipe.update({ where: { id: existing.id }, data });
        }
        if (data.visibility) await touchNativeSyncCookbooksForRecipe(context.db, existing.id);

        if (stepsPlan) {
          await applyRecipeStepsUpdateWithPrisma(context.db, stepsPlan);
          await context.db.recipe.update({ where: { id: existing.id }, data: { updatedAt: new Date() } });
        }
        if (imageUrl) {
          coverId = (await createCover(context.db, {
            recipeId: existing.id,
            imageUrl,
            sourceType: "chef-upload",
          })).id;
        }
      }
      return { owner, title, imageUrl, existing, coverId };
    });
    if (imageUrl && coverId) {
      await scheduleRecipeCoverStylization(context, {
        userId: owner.id,
        recipeId: existing.id,
        coverId,
        rawPhotoUrl: imageUrl,
        recipeTitle: title ?? existing.title,
        sourceType: "chef-upload",
      });
      await activateRecipeCoverWithBestAvailableVariant(context.db, {
        recipeId: existing.id,
        coverId,
      }, d1Binding(context.env?.DB));
    }

    const recipe = await context.db.recipe.findUniqueOrThrow({
      where: { id: existing.id },
      include: {
        chef: { select: { id: true, username: true } },
        covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
        steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } },
      },
    });

    return json({ recipe: formatRecipe(recipe) });
  },
};

const deleteRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("delete_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const id = requiredString(args, "id");
    const owner = await getOrCreateOwner(context, email);
    const findOwned = () => context.db.recipe.findFirst({
      where: { id, chefId: owner.id },
      select: { id: true, title: true, deletedAt: true },
    });
    const existing = await findOwned();

    if (!existing) throw new SpoonjoyRefusal("Recipe not found", 404);
    if (!existing.deletedAt) {
      // The same delete as REST and the web: the soft delete, its updatedAt bump, the
      // native sync tombstone and the cookbook touches go together (one D1 batch), so
      // native apps drop the recipe on their next sync.
      const result = await deleteNativeRecipe(context.db, owner.id, existing.id, d1Binding(context.env?.DB));
      if (result.ok) {
        return json({ deleted: true, recipe: formatDeletedRecipe(result.data.recipe) });
      }
    }

    // Already deleted, or another request deleted it first: answer as a repeated delete.
    const deleted = existing.deletedAt ? existing : await findOwned();
    if (!deleted) throw new SpoonjoyRefusal("Recipe not found", 404);
    // Still active: every attempt lost a race to another change, so nothing was deleted.
    if (!deleted.deletedAt) throw new SpoonjoyRefusal(RECIPE_CHANGED_DURING_REQUEST_MESSAGE);
    return json({
      deleted: false,
      recipe: formatDeletedRecipe({ ...deleted, deletedAt: deleted.deletedAt }),
    });
  },
};

/**
 * Which photo a call names: an uploadId from start_photo_upload, or the bytes or URL under `other`.
 * Exactly one is required.
 */
function photoUploadIdArgument(args: Record<string, unknown>, other: "imageBase64" | "imageUrl"): string | null {
  const uploadId = optionalString(args.uploadId);
  const hasOther = optionalString(args[other]) !== undefined;
  if (uploadId && hasOther) throw new ApiAuthError(`Pass uploadId or ${other}, not both`, 400);
  if (!uploadId && !hasOther) throw new ApiAuthError(`uploadId or ${other} is required`, 400);
  return uploadId ?? null;
}

async function uploadFoodImageForOwner(
  args: Record<string, unknown>,
  context: SpoonjoyApiContext,
  namespace: FoodImageUploadNamespace,
  forPhoto: (stored: FoodImageUploadResult, owner: { id: string; username: string }) => Promise<unknown> = async (stored) => json(stored),
): Promise<unknown> {
  const email = requireOwnerEmail(args, context);
  const uploadId = photoUploadIdArgument(args, "imageBase64");
  const owner = await getOrCreateOwner(context, email);
  if (uploadId) {
    return spendPhotoUpload(context.db, {
      uploadId,
      ownerId: owner.id,
      namespace,
      filename: optionalString(args.filename),
      bucket: context.bucket,
      allowLocalImageFallback: context.allowLocalImageFallback,
    }, (stored) => forPhoto(stored, owner));
  }
  return forPhoto(await uploadFoodImage({
    imageBase64: requiredString(args, "imageBase64"),
    mimeType: requiredString(args, "mimeType"),
    filename: requiredString(args, "filename"),
    ownerId: owner.id,
    namespace,
    bucket: context.bucket,
    allowLocalImageFallback: context.allowLocalImageFallback,
  }), owner);
}

const startPhotoUploadTool: SpoonjoyApiOperation = {
  ...declaredOperation("start_photo_upload"),
  requiredScopes: ["kitchen:write"],
  // It only makes a link; the tool that spends the upload checks its own scope. A profile photo needs account:write.
  sufficientScope: "account:write",
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await getOrCreateOwner(context, email);
    return json(await startPhotoUpload(context.db, {
      ownerId: owner.id,
      baseUrl: context.env?.SPOONJOY_BASE_URL ?? "https://spoonjoy.app",
      secret: photoUploadSigningSecret(context.env),
      bucket: context.bucket,
    }));
  },
};

const uploadRecipeImageTool: SpoonjoyApiOperation = {
  ...declaredOperation("upload_recipe_image"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    return uploadFoodImageForOwner(args, context, "recipes");
  },
};

const uploadSpoonPhotoTool: SpoonjoyApiOperation = {
  ...declaredOperation("upload_spoon_photo"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    return uploadFoodImageForOwner(args, context, "spoons");
  },
};

const addRecipeToShoppingListTool: SpoonjoyApiOperation = {
  ...declaredOperation("add_recipe_to_shopping_list"),
  requiredScopes: ["shopping_list:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const recipeId = requiredString(args, "recipeId");
    const idempotencyKey = optionalString(args.idempotencyKey) ?? null;
    const scaleFactor = args.scaleFactor ?? 1;
    if (typeof scaleFactor !== "number" || !Number.isFinite(scaleFactor) || scaleFactor <= 0) {
      throw new SpoonjoyRefusal("scaleFactor must be a number greater than 0. Fix: send a positive number or leave it out.");
    }

    const owner = await getOrCreateOwner(context, email);
    const shoppingList = await getOrCreateShoppingList(context.db, owner.id);
    const recipe = await context.db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await readerFor(context, owner.id)) },
      select: { id: true },
    });
    if (!recipe) throw new SpoonjoyRefusal("Recipe not found", 404);

    const ingredients = await context.db.ingredient.findMany({
      where: { recipeId },
      orderBy: [{ stepNum: "asc" }, { id: "asc" }],
    });
    const coalesced = coalesceShoppingRecipeIngredients(
      ingredients.map((ingredient) => ({
        stepNum: ingredient.stepNum,
        ingredientId: ingredient.id,
        ingredientRefId: ingredient.ingredientRefId,
        unitId: ingredient.unitId,
        quantity: ingredient.quantity,
        categoryKey: null,
        iconKey: null,
      })),
      scaleFactor,
    );
    const nativeD1 = asCompatibleD1Database(context.env?.DB);
    // Quantities add up, so on D1 the batch writes once under a key: the caller's idempotencyKey,
    // so a repeat of the call adds nothing more, or else this request's own, so a retry after a
    // transient D1 error within it adds nothing more.
    const writeKey = await d1WriteOnceKey({ userId: owner.id, operation: "mcp.add_recipe_to_shopping_list", token: mcpWriteToken(idempotencyKey), request: scaleFactor === 1 ? { recipeId } : { recipeId, scaleFactor } });
    // The winning try noted the items it created; the tool answers counts, not items.
    const replay = async (createdIds: string[]) => ({
      items: [],
      metadata: { created: createdIds.length, updated: coalesced.length - createdIds.length },
    });

    const add = async (db: Database) => (await runCompatibleShoppingListBatch(db, async () => {
      const existingItems: Array<ShoppingListItem | null> = [];
      for (const row of coalesced) {
        existingItems.push(await findCompatibleShoppingListItem(db, {
          shoppingListId: shoppingList.id,
          ingredientRefId: row.ingredientRefId,
          unitId: row.unitId,
        }));
      }

      let nextSort = await nextSortIndex(db, shoppingList.id);
      let created = 0;
      let updated = 0;
      const operations: Array<Prisma.PrismaPromise<ShoppingListItem>> = [];
      const writePlans: ShoppingListItemWritePlan[] = [];
      for (const [index, row] of coalesced.entries()) {
        const existing = existingItems[index];
        if (existing) {
          updated += 1;
          const shouldMoveToEnd = Boolean(existing.checked || existing.checkedAt || existing.deletedAt);
          const sortIndex = shouldMoveToEnd ? nextSort++ : existing.sortIndex;
          const quantity = mergedShoppingItemQuantity(existing, row.quantity);
          const categoryKey = row.categoryKey ?? existing.categoryKey;
          const iconKey = row.iconKey ?? existing.iconKey;
          operations.push(db.shoppingListItem.update({
            where: { id: existing.id },
            data: {
              quantity,
              checked: false,
              checkedAt: null,
              deletedAt: null,
              sortIndex,
              categoryKey,
              iconKey,
            },
          }));
          writePlans.push({
            mode: "update",
            id: existing.id,
            shoppingListId: shoppingList.id,
            ingredientRefId: row.ingredientRefId,
            unitId: row.unitId,
            quantity,
            quantityDelta: row.quantity,
            checked: false,
            checkedAt: null,
            deletedAt: null,
            sortIndex,
            categoryKey,
            iconKey,
            updatedAt: new Date(),
          });
          continue;
        }

        created += 1;
        const id = crypto.randomUUID();
        const sortIndex = nextSort++;
        operations.push(db.shoppingListItem.create({
          data: {
            id,
            shoppingListId: shoppingList.id,
            quantity: row.quantity,
            unitId: row.unitId,
            ingredientRefId: row.ingredientRefId,
            sortIndex,
            categoryKey: row.categoryKey,
            iconKey: row.iconKey,
          },
        }));
        writePlans.push({
          mode: "create",
          id,
          shoppingListId: shoppingList.id,
          ingredientRefId: row.ingredientRefId,
          unitId: row.unitId,
          quantity: row.quantity,
          checked: false,
          checkedAt: null,
          deletedAt: null,
          sortIndex,
          categoryKey: row.categoryKey,
          iconKey: row.iconKey,
          updatedAt: new Date(),
        });
      }

      return {
        operations,
        metadata: { created, updated },
        native: createCompatibleShoppingListD1Batch(nativeD1, writePlans),
        writeOnce: { key: writeKey, replay },
      };
    })).metadata;
    const counts = nativeD1 || !idempotencyKey ? await add(context.db) : await addOnceOnPrisma(context.db, writeKey, add);

    const result = {
      created: counts.created,
      updated: counts.updated,
      shoppingList: await reloadShoppingList(context.db, shoppingList.id),
    };

    return json({
      created: result.created,
      updated: result.updated,
      shoppingList: formatShoppingList(result.shoppingList),
    });
  },
};

const listCookbooksTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_cookbooks"),
  requiredScopes: ["cookbooks:read"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await readOwner(context, email);
    if (!owner) return json({ cookbooks: [], smartCookbooks: [] });
    const query = optionalString(args.query);
    // D1 refuses a LIKE over 50 bytes, so a long query searches by its start and is checked in full here.
    const search = query ? likeContainsSearch(query) : null;
    const limit = normalizeLimit(args.limit);

    const found = await context.db.cookbook.findMany({
      where: {
        authorId: owner.id,
        ...(search ? { title: { contains: search.pattern } } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: search?.narrowed ? undefined : limit,
      include: cookbookSummaryInclude,
    });
    const cookbooks = search?.narrowed ? found.filter((cookbook) => search.matches(cookbook.title)).slice(0, limit) : found;

    // Single batched fetch of every cookbook's recipes instead of one
    // findMany per cookbook (was up to 1 + N round-trips at the audited
    // hot path). Group in memory; per-cookbook ordering is preserved by
    // the shared `orderBy: createdAt desc` + Map insertion order.
    const cookbookIds = cookbooks.map((cookbook) => cookbook.id);
    const allRecipes = cookbookIds.length > 0
      ? await context.db.recipeInCookbook.findMany({
          where: {
            cookbookId: { in: cookbookIds },
            recipe: { deletedAt: null, ...readableRecipeWhere(await readerFor(context, owner.id)) },
          },
          orderBy: { createdAt: "desc" },
          include: cookbookSummaryRecipeInclude,
        })
      : [];
    const hides = await loadViewerHides(context.db, owner.id);
    const byCookbook = new Map<string, typeof allRecipes>();
    for (const row of withoutHidden(hides, allRecipes, (item) => ({ type: "recipe", id: item.recipe.id, chefId: item.recipe.chefId }))) {
      const list = byCookbook.get(row.cookbookId);
      if (list) {
        list.push(row);
      } else {
        byCookbook.set(row.cookbookId, [row]);
      }
    }

    const summaries = cookbooks.map((cookbook) =>
      formatLeanCookbookSummary(cookbook, byCookbook.get(cookbook.id) ?? []),
    );
    // The smart cookbooks the Cookbooks page lists beside these (cookbooks._index.tsx), all of them, as the page shows.
    const smartCookbooks = (await smartCookbookListWithPrisma(context.db, owner.id))
      .map((cookbook) => ({ ...cookbook, href: `/cookbooks/smart/${cookbook.id}` }));

    return json({ cookbooks: summaries, smartCookbooks });
  },
};

const getCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_cookbook"),
  requiredScopes: ["cookbooks:read"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await readOwner(context, email);
    if (!owner) return json({ cookbook: null });
    const cookbook = await findOwnerCookbook(context.db, owner.id, args);
    if (cookbook) return json({ cookbook: await formatOwnCookbook(context, cookbook) });

    // The id or title may name one of the person's smart cookbooks (list_cookbooks lists them): open it as its page does.
    const smart = await smartCookbookPageWithPrisma(context.db, owner.id, {
      id: optionalString(args.cookbookId),
      title: optionalString(args.title) ?? optionalString(args.cookbookTitle),
    });
    if (!smart) return json({ cookbook: null });
    return json({
      cookbook: null,
      smartCookbook: {
        id: smart.id,
        title: smart.title,
        href: `/cookbooks/smart/${smart.id}`,
        rules: smart.rules,
        recipeCount: smart.total,
        hasMoreRecipes: smart.hasNextPage,
        recipes: smart.recipes.map((recipe) => ({ ...recipe, href: `/recipes/${recipe.id}` })),
      },
    });
  },
};

const createCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const title = requiredString(args, "title");
    assertAcceptableText(title);
    const idempotencyKey = optionalWriteKey(args.idempotencyKey);

    const owner = await getOrCreateOwner(context, email);
    // A key derives the cookbook's id, so a repeat after a lost answer finds the cookbook the
    // first call made and answers it as created, as the first call would have.
    const cookbookId = idempotencyKey
      ? await idForWriteToken("mcp.create_cookbook", owner.id, idempotencyKey)
      : crypto.randomUUID();
    const saved = async () => {
      const cookbook = (idempotencyKey && await context.db.cookbook.findFirst({ where: { id: cookbookId, authorId: owner.id }, include: cookbookRecipeInclude }))
        || await context.db.cookbook.findFirst({ where: { authorId: owner.id, title }, include: cookbookRecipeInclude });
      if (!cookbook) return null;
      const replayed = cookbook.id === cookbookId;
      if (replayed && cookbook.title !== title) {
        throw new ApiAuthError("idempotencyKey was already used for a different request", 409);
      }
      return { created: replayed, replayed, cookbook };
    };
    const create = async () => {
      // The id is chosen before the first try, so after a transient D1 error the create
      // either finds the cookbook its earlier try wrote or writes it once.
      const { id } = await retryD1Write(
        {
          scope: "cookbook.create.mcp",
          applied: () => context.db.cookbook.findFirst({ where: { id: cookbookId, authorId: owner.id } }),
        },
        () => context.db.cookbook.create({ data: { id: cookbookId, authorId: owner.id, title } }),
      );
      return { created: true, replayed: false, cookbook: await reloadOwnerCookbook(context.db, owner.id, id) };
    };
    // Of two calls at once, the one that loses answers the cookbook the other made.
    const result = await saved()
      ?? await create().catch((error: unknown) => afterUniqueRace(error, [["id"], ["authorId", "title"]], saved));

    return json({
      created: result.created,
      cookbook: await formatOwnCookbook(context, result.cookbook),
      ...(idempotencyKey ? { mutation: { idempotencyKey, replayed: result.replayed } } : {}),
    });
  },
};

const addRecipeToCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("add_recipe_to_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const recipeId = requiredString(args, "recipeId");

    const owner = await getOrCreateOwner(context, email);
    const cookbook = await findOwnerCookbook(context.db, owner.id, args);
    if (!cookbook) throw new SpoonjoyRefusal("Cookbook not found", 404);

    const recipe = await context.db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await readerFor(context, owner.id)) },
      select: { id: true },
    });
    if (!recipe) throw new SpoonjoyRefusal("Recipe not found", 404);

    // The same membership write as the web and REST paths: one D1 batch with the cookbook
    // touch, and a concurrent add of the same recipe answers "already in the cookbook"
    // instead of surfacing the unique-constraint error.
    const added = await addRecipeToCookbook({
      database: context.db,
      nativeDatabase: asCompatibleCookbookD1Database(context.env?.DB),
      cookbookId: cookbook.id,
      recipeId,
      userId: owner.id,
    });

    const result = {
      added,
      ownerId: owner.id,
      cookbook: await reloadOwnerCookbook(context.db, owner.id, cookbook.id),
    };

    // Fire-and-forget: notify the recipe owner when someone else saved their
    // recipe. Only on first add (idempotent re-adds set `added=false`).
    if (result.added) {
      try {
        const env = context.env ?? {};
        const vapid = getVapidConfig(env as VapidEnv);
        const nativePush = getNativePushConfig(env as NativePushEnv);
        const notifyTask = notifyCookbookSaveOfMine(
          context.db,
          { recipeId, actorId: result.ownerId },
          {
            vapid,
            nativePush,
            waitUntil: context.waitUntil,
            postHogConfig: resolvePostHogServerConfig(env),
          },
        );
        await runOrSchedule(context, notifyTask);
      } catch {
        // VAPID not configured — skip silently.
      }
    }

    return json({ added: result.added, cookbook: await formatOwnCookbook(context, result.cookbook) });
  },
};

const removeRecipeFromCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("remove_recipe_from_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const recipeId = requiredString(args, "recipeId");

    const owner = await getOrCreateOwner(context, email);
    const cookbook = await findOwnerCookbook(context.db, owner.id, args);
    if (!cookbook) throw new SpoonjoyRefusal("Cookbook not found", 404);

    // The same membership write as the web and REST paths: the removal and the cookbook
    // touch (native sync's change marker) land together, as one D1 batch on the Worker.
    const removed = await removeRecipeFromCookbook({
      database: context.db,
      nativeDatabase: asCompatibleCookbookD1Database(context.env?.DB),
      cookbookId: cookbook.id,
      recipeId,
    });
    const result = {
      removed,
      cookbook: await reloadOwnerCookbook(context.db, owner.id, cookbook.id),
    };

    return json({ removed: result.removed, cookbook: await formatOwnCookbook(context, result.cookbook) });
  },
};

/** Where a tool's smart cookbook writes go: the Worker's D1 binding, or Prisma where there is none. */
function smartCookbookDatabases(context: SpoonjoyApiContext) {
  const d1 = d1Binding(context.env?.DB);
  return d1 ? { d1 } : { d1: null, db: context.db };
}

/** The owner's smart cookbook the call names, by id or else by exact title. */
async function requireSmartCookbook(context: SpoonjoyApiContext, ownerId: string, args: Record<string, unknown>) {
  const [id, title] = [optionalString(args.cookbookId), optionalString(args.title)];
  if (!id && !title) throw new SpoonjoyRefusal("cookbookId or title is required");
  const cookbook = await findSmartCookbook(smartCookbookDatabases(context), ownerId, { id, title });
  if (!cookbook) throw new SpoonjoyRefusal("Cookbook not found", 404);
  return cookbook;
}

function formatSmartCookbook(cookbook: SmartCookbookView) {
  return { ...cookbook, href: `/cookbooks/smart/${cookbook.id}` };
}

const createSmartCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_smart_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const title = requiredString(args, "title");
    assertAcceptableText(title);
    const owner = await getOrCreateOwner(context, email);
    const made = await makeSmartCookbook(smartCookbookDatabases(context), owner.id, { title, with: args.with, without: args.without });
    if (!made.ok) throw new ApiAuthError(made.message, made.status);
    return json({ created: made.created, smartCookbook: formatSmartCookbook(made.cookbook) });
  },
};

const setSmartCookbookRulesTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_smart_cookbook_rules"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const cookbook = await requireSmartCookbook(context, owner.id, args);
    const changed = await setSmartCookbookRules(smartCookbookDatabases(context), cookbook, { with: args.with, without: args.without });
    if (!changed.ok) throw new ApiAuthError(changed.message, changed.status);
    return json({ smartCookbook: formatSmartCookbook(changed.cookbook) });
  },
};

const renameCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("rename_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const newTitle = requiredString(args, "newTitle");
    assertAcceptableText(newTitle);

    const owner = await getOrCreateOwner(context, email);
    const cookbook = await ownerCookbookToChange(context, owner.id, args);
    if (!cookbook) {
      const renamed = await retitleSmartCookbook(smartCookbookDatabases(context), await requireSmartCookbook(context, owner.id, args), newTitle);
      if (!renamed.ok) throw new ApiAuthError(renamed.message, renamed.status);
      return json({ cookbook: null, smartCookbook: formatSmartCookbook(renamed.cookbook) });
    }
    try {
      // Sets a fixed title, so running it again ends the same.
      await retryD1Write({ scope: "cookbook.rename" }, () =>
        context.db.cookbook.update({ where: { id: cookbook.id }, data: { title: newTitle } }));
    } catch (error) {
      if ((error as { code?: unknown }).code !== "P2002") throw error;
      throw new ApiAuthError("The owner already has a cookbook with that title. Choose another newTitle.", 409);
    }
    return json({ cookbook: await formatOwnCookbook(context, await reloadOwnerCookbook(context.db, owner.id, cookbook.id)) });
  },
};

const deleteCookbookTool: SpoonjoyApiOperation = {
  ...declaredOperation("delete_cookbook"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await getOrCreateOwner(context, email);
    const cookbook = await ownerCookbookToChange(context, owner.id, args);
    if (cookbook) {
      // The same delete as the web and REST: native apps drop the cookbook on their next sync.
      await deleteCookbookWithTombstone({
        database: context.db,
        nativeDatabase: asCompatibleCookbookD1Database(context.env?.DB),
        accountId: owner.id,
        cookbookId: cookbook.id,
        title: cookbook.title,
      });
      return json({ deleted: true, cookbook: { id: cookbook.id, title: cookbook.title } });
    }
    // A repeat after a lost answer finds what the first call left for native sync.
    const cookbookId = optionalString(args.cookbookId);
    const gone = cookbookId
      ? await context.db.nativeSyncTombstone.findFirst({ where: { accountId: owner.id, resourceType: "cookbook", resourceId: cookbookId } })
      : null;
    if (gone) return json({ deleted: false, cookbook: { id: gone.resourceId, title: gone.title } });
    const smart = await requireSmartCookbook(context, owner.id, args);
    const deleted = await removeSmartCookbook(smartCookbookDatabases(context), smart);
    return json({ deleted, cookbook: { id: smart.id, title: smart.title } });
  },
};

/** The write-once token for a tool's add: the caller's idempotencyKey, or none (the request's own key). */
function mcpWriteToken(idempotencyKey: string | null): string | null {
  return idempotencyKey ? `mcp:${idempotencyKey}` : null;
}

/**
 * A keyed add with no D1 binding (plain SQLite): the add and its saved answer are one transaction, so a call that is
 * cut off leaves neither, and a repeat answers what the first call did and adds nothing.
 */
async function addOnceOnPrisma<T>(
  db: PrismaClientType,
  { userId, key, operation, requestHash }: D1WriteOnceKey,
  add: (db: Database) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => {
    const now = new Date();
    const owned = { userId, clientKey: `chef:${userId}`, key };
    // A write comes first, so an overlapping repeat waits for this transaction and then finds its answer.
    await tx.apiIdempotencyKey.deleteMany({ where: { ...owned, expiresAt: { lte: now } } });
    const saved = await tx.apiIdempotencyKey.findUnique({ where: { userId_clientKey_key: owned } });
    if (saved) return JSON.parse(saved.responseBody!) as T;
    const added = await add(tx);
    await tx.apiIdempotencyKey.create({
      data: {
        ...owned,
        operation,
        requestHash,
        responseStatus: 200,
        responseBody: JSON.stringify(added),
        expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
      },
    });
    return added;
  });
}

/**
 * The tool's single add on D1: one batch under a write-once key, the caller's idempotencyKey or
 * else this request's own, so a repeat of the call or a retry after a transient D1 error adds the
 * quantity once.
 */
async function addShoppingListItemOnceOnD1(
  d1: D1ReadDatabase,
  writeKey: D1WriteOnceKey,
  put: Omit<D1ShoppingItemPut, "itemId" | "writeKey" | "now">,
): Promise<{ created: boolean; id: string } | null> {
  return putShoppingListItemOnceOnD1(d1, { ...put, itemId: crypto.randomUUID(), writeKey, now: new Date() });
}

const addShoppingListItemTool: SpoonjoyApiOperation = {
  ...declaredOperation("add_shopping_list_item"),
  requiredScopes: ["shopping_list:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const name = requiredString(args, "name");
    const quantity = optionalQuantity(args.quantity, "quantity");
    const unitName = optionalString(args.unit);
    const categoryKey = optionalString(args.categoryKey) ?? null;
    const iconKey = optionalString(args.iconKey) ?? null;
    const idempotencyKey = optionalString(args.idempotencyKey) ?? null;

    const owner = await getOrCreateOwner(context, email);
    const listId = optionalString(args.listId);
    if (listId) {
      const added = await addToSharedList(householdCallerOf(context, owner.id), listId, { name, quantity, unit: unitName, key: idempotencyKey });
      return json({ shoppingList: added });
    }
    const shoppingList = await getOrCreateShoppingList(context.db, owner.id);
    const ingredientRef = await getOrCreateIngredientRef(context.db, name);
    const unit = unitName ? await getOrCreateUnit(context.db, unitName) : null;
    const identity = {
      shoppingListId: shoppingList.id,
      ingredientRefId: ingredientRef.id,
      unitId: unit?.id ?? null,
    };
    const d1 = asCompatibleD1Database(context.env?.DB);
    const put = { ...identity, quantity, categoryKey, iconKey };
    const writeKey = await d1WriteOnceKey({ userId: owner.id, operation: "mcp.add_shopping_list_item", token: mcpWriteToken(idempotencyKey), request: put });
    const add = async (db: Database) => {
      const added = d1
        ? await addShoppingListItemOnceOnD1(d1, writeKey, put)
        : await addShoppingListItem(db, { identity, quantity, categoryKey, iconKey, nextSortIndex: () => nextSortIndex(db, shoppingList.id) });
      if (!added) throw new SpoonjoyRefusal("Shopping list not found", 404);
      return added;
    };
    const mutation = d1 || !idempotencyKey ? await add(context.db) : await addOnceOnPrisma(context.db, writeKey, add);
    const result = {
      created: mutation.created ? 1 : 0,
      updated: mutation.created ? 0 : 1,
      shoppingList: await reloadShoppingList(context.db, shoppingList.id),
    };

    return json({
      created: result.created,
      updated: result.updated,
      shoppingList: formatShoppingList(result.shoppingList),
    });
  },
};

const setShoppingListItemCheckedTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_shopping_list_item_checked"),
  requiredScopes: ["shopping_list:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const itemId = requiredString(args, "itemId");
    const checked = requiredBoolean(args, "checked");

    const owner = await getOrCreateOwner(context, email);
    const listId = optionalString(args.listId);
    if (listId) return json({ shoppingList: await checkOnSharedList(householdCallerOf(context, owner.id), listId, itemId, checked) });
    const shoppingList = await getOrCreateShoppingList(context.db, owner.id);
    const item = await context.db.shoppingListItem.findFirst({
      where: { id: itemId, shoppingListId: shoppingList.id, deletedAt: null },
    });
    if (!item) throw new SpoonjoyRefusal("Shopping list item not found", 404);

    // Unchecking leaves the position alone rather than writing back the one read above, which a
    // concurrent renumbering may already have changed. The values are fixed before the first try,
    // so after a transient D1 error running the update again sets the same state.
    const data = {
      checked,
      checkedAt: checked ? new Date() : null,
      ...(checked ? { sortIndex: await nextSortIndex(context.db, shoppingList.id) } : {}),
    };
    await retryD1Write(
      { scope: "shopping_list.set_checked.mcp" },
      () => context.db.shoppingListItem.update({ where: { id: item.id }, data }),
    );

    const result = await reloadShoppingList(context.db, shoppingList.id);

    return json({ shoppingList: formatShoppingList(result) });
  },
};

const clearShoppingListTool: SpoonjoyApiOperation = {
  ...declaredOperation("clear_shopping_list"),
  requiredScopes: ["shopping_list:write"],
  async handle(args, context) {
    const { items } = args;
    if (items !== "checked" && items !== "all") throw new ApiAuthError("items must be checked or all", 400);
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const { id } = await getOrCreateShoppingList(context.db, owner.id);
    const before = formatShoppingList(await reloadShoppingList(context.db, id));
    await clearShoppingListOf(d1Binding(context.env?.DB), context.db, owner.id, items);
    const shoppingList = formatShoppingList(await reloadShoppingList(context.db, id));
    const left = new Set(shoppingList.items.map((item) => item.id));
    return json({ removed: before.items.filter((item) => !left.has(item.id)).length, shoppingList });
  },
};

const removeShoppingListItemTool: SpoonjoyApiOperation = {
  ...declaredOperation("remove_shopping_list_item"),
  requiredScopes: ["shopping_list:write"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const itemId = requiredString(args, "itemId");

    const owner = await getOrCreateOwner(context, email);
    const listId = optionalString(args.listId);
    if (listId) return json({ shoppingList: await removeFromSharedList(householdCallerOf(context, owner.id), listId, itemId) });
    const shoppingList = await getOrCreateShoppingList(context.db, owner.id);
    const item = await context.db.shoppingListItem.findFirst({
      where: { id: itemId, shoppingListId: shoppingList.id },
    });
    if (!item) throw new SpoonjoyRefusal("Shopping list item not found", 404);

    if (!item.deletedAt) {
      // One removal time for every try, so running it again after a transient D1 error sets the same value.
      const deletedAt = new Date();
      await retryD1Write(
        { scope: "shopping_list.remove_item.mcp" },
        () => context.db.shoppingListItem.update({ where: { id: item.id }, data: { deletedAt } }),
      );
    }

    const result = await reloadShoppingList(context.db, shoppingList.id);

    return json({ shoppingList: formatShoppingList(result) });
  },
};

const getShoppingListTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_shopping_list"),
  requiredScopes: ["shopping_list:read"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const owner = await readOwner(context, email);
    if (!owner) return json({ shoppingList: null });
    const listId = optionalString(args.listId);
    if (listId) return json({ shoppingList: await readSharedList(householdCallerOf(context, owner.id), listId) });
    const shoppingList = await getOrCreateShoppingList(context.db, owner.id);
    const reloaded = await reloadShoppingList(context.db, shoppingList.id);
    const formatted = formatShoppingList(reloaded);

    // The person's own recipes that call for the list's ingredients, as the page's For these recipes panel reads them
    // (shopping-list-reads.server.ts), in the list's order.
    const refIdByItem = new Map(reloaded.items.map((item) => [item.id, item.ingredientRefId]));
    const listed = formatted.items.map((item) => ({ id: item.id, checked: item.checked, ingredientRefId: refIdByItem.get(item.id)! }));
    const recipeIngredientRefs = await context.db.ingredient.findMany({
      where: {
        ingredientRefId: { in: [...new Set(listed.map((item) => item.ingredientRefId))] },
        recipeStep: { recipe: { chefId: owner.id, deletedAt: null } },
      },
      select: { recipeId: true, ingredientRefId: true },
      distinct: ["recipeId", "ingredientRefId"],
    });
    const recipes = await context.db.recipe.findMany({
      where: { id: { in: [...new Set(recipeIngredientRefs.map((ref) => ref.recipeId))] } },
      select: { id: true, title: true },
    });

    // The aisle the person's list files each item under (shopping-list.tsx): its stored category, or else the aisle its
    // name falls in, which is how an item an agent added by name, stored without one, reaches the right aisle.
    return json({
      shoppingList: {
        ...formatted,
        items: formatted.items.map((item) => {
          const { categoryKey, categoryLabel } = resolveIngredientAffordance(item.name, item.categoryKey, null);
          return { ...item, aisle: { key: categoryKey, label: categoryLabel } };
        }),
        forRecipes: shoppingRecipeSources(listed, recipes, recipeIngredientRefs).map((source) => ({
          id: source.id,
          title: source.title,
          itemIds: source.matchedItemIds,
          toBuyItemIds: source.remainingItemIds,
        })),
      },
    });
  },
};

/** The cook behind a meal plan call. */
async function mealPlanner(args: Record<string, unknown>, context: SpoonjoyApiContext) {
  return getOrCreateOwner(context, requireOwnerEmail(args, context));
}

/** The person's own plan, or the household's that `householdId` names. */
async function planScopeOf(args: Record<string, unknown>, context: SpoonjoyApiContext, userId: string, use: "read" | "edit-shared"): Promise<PlanScope> {
  const householdId = optionalString(args.householdId);
  return householdId ? householdPlanScope(householdCallerOf(context, userId), householdId, use) : { cook: userId };
}

function formatPlannedMeal(entry: PlanEntry) {
  return {
    id: entry.id,
    mealType: entry.mealType,
    kind: entry.kind,
    recipeId: entry.recipeId,
    // A recipe keeps the title it had when planned; a note has only its own.
    title: entry.recipeTitle ?? entry.title,
    note: entry.note,
    scaleFactor: entry.scaleFactor,
  };
}

const getMealPlanTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_meal_plan"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    if (!owner) return json({ mealPlan: null });
    const asked = optionalString(args.week);
    const week = asked === undefined ? null : parseLocalDate(asked);
    if (asked !== undefined && !week) throw new ApiAuthError("week must be a day as YYYY-MM-DD", 400);
    const store = planStoreOn(d1Binding(context.env?.DB), context.db);
    const scope = await planScopeOf(args, context, owner.id, "read");
    const plan = await getWeek(store, scope, week);
    // Only a person's own plan has a calendar link.
    const linkMadeAt = "cook" in scope ? await feedLinkMadeAt(store, prismaFeedLinkStore(context.db), owner.id) : null;
    return json({
      mealPlan: {
        calendarLinkMadeAt: linkMadeAt?.toISOString() ?? null,
        weekStart: plan.start,
        today: plan.today,
        timeZone: plan.timeZone,
        firstDayOfWeek: plan.firstDayOfWeek,
        days: plan.days.map((day) => ({
          date: day.date,
          // With what the plan page adds to each: the day the person last cooked the recipe ("Last made"; null for a note)
          // and whether it is on their shopping list at its whole scale ("On your list").
          meals: day.entries.map((entry) => ({
            ...formatPlannedMeal(entry),
            lastMade: (entry.recipeId && plan.lastMade[entry.recipeId]) || null,
            onList: isOnList(entry),
          })),
        })),
      },
    });
  },
};

// The person's Cooking now list, the same rows as GET /api/v1/cooking-now and the app's Cooking now card. A read never
// creates an account: a local owner email with none answers an empty list.
const getCookingNowTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_cooking_now"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const email = requireOwnerEmail(args, context);
    const ownerId = context.principal?.id ?? (await findOwnerByEmail(context.db, email))?.id;
    const rows = ownerId ? await listCookingNow(context.db, ownerId) : [];
    const origin = context.env?.SPOONJOY_BASE_URL ?? "https://spoonjoy.app";
    return json({
      recipes: rows.map((row) => {
        const href = `/recipes/${row.recipe.id}`;
        return {
          recipe: { id: row.recipe.id, title: row.recipe.title, href, canonicalUrl: new URL(href, origin).toString() },
          activeStepId: row.activeStepId,
          activeStepIndex: row.activeStepIndex,
          stepCount: row.stepCount,
          checkedCount: row.checkedCount,
          totalCount: row.totalCount,
          allCheckedAt: row.allCheckedAt?.toISOString() ?? null,
          touchedAt: row.touchedAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
        };
      }),
    });
  },
};

/** The person as a household tool acts for them. */
function householdCallerOf(context: SpoonjoyApiContext, userId: string): HouseholdCaller {
  return householdCaller(context.env?.DB, userId, siteOrigin(context));
}

const listHouseholdsTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_households"),
  requiredScopes: ["kitchen:read", "shopping_list:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    return json({ households: owner ? await readHouseholds(householdCallerOf(context, owner.id)) : [] });
  },
};

/** A tool that changes a household the person is in; `run` answers what the tool does. */
function householdWrite(name: string, scope: string, run: (caller: HouseholdCaller, args: Record<string, unknown>) => Promise<unknown>): SpoonjoyApiOperation {
  const operation = declaredOperation(name);
  return {
    ...operation,
    requiredScopes: [scope],
    async handle(args, context) {
      // An argument left out is named first, whatever else would refuse the call.
      for (const key of operation.inputSchema.required as string[]) {
        if (args[key] === undefined || args[key] === null) throw new ApiAuthError(`${key} is required`, 400);
      }
      const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
      return json(await run(householdCallerOf(context, owner.id), args));
    },
  };
}

const householdWriteTools = [
  householdWrite("create_household", "kitchen:write", async (caller, args) => ({ household: await startHousehold(caller, args.name) })),
  householdWrite("rename_household", "kitchen:write", async (caller, args) => ({ household: await nameHousehold(caller, requiredString(args, "householdId"), args.name) })),
  householdWrite("invite_to_household", "kitchen:write", async (caller, args) => ({ invite: await inviteLink(caller, requiredString(args, "householdId"), optionalString(args.role), args.email) })),
  householdWrite("turn_off_household_invite", "kitchen:write", async (caller, args) => ({ household: await turnOffInvite(caller, requiredString(args, "householdId"), requiredString(args, "inviteId")) })),
  householdWrite("join_household", "kitchen:write", (caller, args) => joinByLink(caller, requiredString(args, "inviteUrl"))),
  householdWrite("set_household_role", "kitchen:write", async (caller, args) => ({ household: await setRole(caller, requiredString(args, "householdId"), requiredString(args, "userId"), args.role) })),
  householdWrite("remove_household_member", "kitchen:write", async (caller, args) => {
    const left = await removeMember(caller, requiredString(args, "householdId"), requiredString(args, "userId"));
    return { removed: true, ...left };
  }),
  householdWrite("create_household_list", "shopping_list:write", async (caller, args) => ({ shoppingList: await makeSharedList(caller, requiredString(args, "householdId"), args.name) })),
  householdWrite("delete_household_list", "shopping_list:write", async (caller, args) => {
    await deleteSharedList(caller, requiredString(args, "listId"));
    return { deleted: true };
  }),
];

/** The recipe a cook tool names, when the person can read it and hasn't blocked or reported it; else 404. */
async function cookedRecipe(args: Record<string, unknown>, context: SpoonjoyApiContext, userId: string | undefined) {
  const id = requiredString(args, "recipeId");
  const viewer = await readerFor(context, userId);
  const recipe = await context.db.recipe.findFirst({ where: { id, deletedAt: null, ...readableRecipeWhere(viewer) }, select: { id: true, title: true, chefId: true } });
  if (!recipe || hidesContent(await loadViewerHides(context.db, userId), "recipe", recipe.id, recipe.chefId)) {
    throw new ApiAuthError("Recipe not found", 404);
  }
  return { id: recipe.id, title: recipe.title, url: `${recipePageUrl(context, recipe.id)}#cook` };
}

const getCookProgressTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_cook_progress"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    const recipe = await cookedRecipe(args, context, owner?.id);
    return json({ recipe, cook: owner && await readCookProgress(context.db, context.env, owner.id, recipe.id) });
  },
};

/** An optional list of checklist item ids. */
function optionalItemIds(args: Record<string, unknown>, name: string): string[] | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) throw new ApiAuthError(`${name} must be a list of itemIds`, 400);
  return value;
}

const updateCookProgressTool: SpoonjoyApiOperation = {
  ...declaredOperation("update_cook_progress"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const recipe = await cookedRecipe(args, context, owner.id);
    return json({
      recipe,
      cook: await changeCookProgress(context.db, context.env, owner.id, recipe.id, {
        stepId: optionalString(args.stepId),
        scaleFactor: args.scaleFactor === undefined || args.scaleFactor === null ? undefined : Number(args.scaleFactor),
        check: optionalItemIds(args, "check"),
        uncheck: optionalItemIds(args, "uncheck"),
      }),
    });
  },
};

const setRecipeLayoutTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_recipe_layout"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const changed = await changeRecipeLayout(d1Binding(context.env?.DB) ?? context.db, owner.id, args);
    if (!changed.ok) throw new ApiAuthError(changed.message, API_V1_ERROR_STATUS[changed.code]);
    return json(changed.data);
  },
};

const getNewRecipeVisibilityTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_new_recipe_visibility"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    return json({ visibility: owner ? await cookRecipeVisibilityDefault(context.db, owner.id) : DEFAULT_RECIPE_VISIBILITY });
  },
};

const setNewRecipeVisibilityTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_new_recipe_visibility"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const visibility = requiredVisibility(args);
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    await saveNewRecipeVisibility(context.db, owner.id, visibility);
    return json({ visibility });
  },
};

/** A chef as another chef's lists name them. */
function chefLink(chef: ChefRef) {
  return { id: chef.id, username: chef.username, href: `/users/${chef.username}` };
}

const getChefActivityTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_chef_activity"),
  requiredScopes: ["kitchen:read"],
  async handle(args, context) {
    const viewer = await readOwner(context, requireOwnerEmail(args, context));
    if (!viewer) return json({ activity: [] });
    const [activity, hides] = await Promise.all([
      chefActivity(context.db, viewer.id, chefRef(viewer)),
      loadViewerHides(context.db, viewer.id),
    ]);
    return json({
      activity: activity.filter((row) => !hidesChef(hides, row.otherChef.id)).slice(0, normalizeLimit(args.limit)).map((row) => ({
        kind: row.kind,
        direction: row.direction,
        at: row.eventAt.toISOString(),
        summary: row.label,
        chef: chefLink(row.otherChef),
        recipe: row.recipe && { ...row.recipe, href: `/recipes/${row.recipe.id}` },
      })),
    });
  },
};

const listBlockedChefsTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_blocked_chefs"),
  requiredScopes: ["account:read"],
  async handle(args, context) {
    const viewer = await readOwner(context, requireOwnerEmail(args, context));
    const blocks = viewer ? await listBlockedChefs(context.db, viewer.id) : [];
    return json({ blockedChefs: blocks.map((block) => ({ ...chefLink(block.chef), blockedAt: block.createdAt.toISOString() })) });
  },
};

const blockChefTool: SpoonjoyApiOperation = {
  ...declaredOperation("block_chef"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    const viewer = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const block = await blockChef(context.db, viewer.id, requiredString(args, "chefId")).catch((error: unknown) => {
      if (error instanceof ModerationError) throw new ApiAuthError(error.message, error.code === "not_found" ? 404 : 400);
      throw error;
    });
    return json({ blocked: { ...chefLink(block.chef), blockedAt: block.createdAt.toISOString() } });
  },
};

const unblockChefTool: SpoonjoyApiOperation = {
  ...declaredOperation("unblock_chef"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    const viewer = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    await unblockChef(context.db, viewer.id, requiredString(args, "chefId"));
    return json({ unblocked: true });
  },
};

/** The four notification kinds by the names the tools give them. */
const NOTIFICATION_SETTINGS = {
  cooks: "notifySpoonOnMyRecipe",
  forks: "notifyForkOfMyRecipe",
  cookbookSaves: "notifyCookbookSaveOfMine",
  fellowChefFirstCooks: "notifyFellowChefOriginCook",
} as const satisfies Record<string, keyof NotificationPreferenceFlags>;
type NotificationSetting = keyof typeof NOTIFICATION_SETTINGS;
const NOTIFICATION_SETTING_NAMES = Object.keys(NOTIFICATION_SETTINGS) as NotificationSetting[];

/** Browsers and Apple devices a notification would be sent to now, as notification-dispatch.server.ts picks them. */
async function registeredDeviceCount(context: SpoonjoyApiContext, userId: string): Promise<number> {
  const browsers = await context.db.pushSubscription.count({ where: { userId } });
  if (!getNativePushConfig(context.env as NativePushEnv | null | undefined)) return browsers;
  return browsers + await context.db.nativePushDevice.count({ where: { userId, revokedAt: null, sealedToken: { not: null } } });
}

async function notificationSettingsAnswer(context: SpoonjoyApiContext, userId: string | null, flags: NotificationPreferenceFlags) {
  const registeredDevices = userId ? await registeredDeviceCount(context, userId) : 0;
  return {
    settings: Object.fromEntries(NOTIFICATION_SETTING_NAMES.map((name) => [name, flags[NOTIFICATION_SETTINGS[name]]])),
    registeredDevices,
    ...(registeredDevices === 0 && {
      note: `No browser or device of theirs is set up to get notifications, so none arrive yet. The person turns them on under Notifications at ${siteOrigin(context)}/account/settings, in the browser that should get them.`,
    }),
  };
}

const getNotificationSettingsTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_notification_settings"),
  requiredScopes: ["account:read"],
  async handle(args, context) {
    const owner = await readOwner(context, requireOwnerEmail(args, context));
    const flags = owner ? await readNotificationPreferences(context.db, owner.id) : DEFAULT_NOTIFICATION_PREFERENCES;
    return json(await notificationSettingsAnswer(context, owner?.id ?? null, flags));
  },
};

const updateNotificationSettingsTool: SpoonjoyApiOperation = {
  ...declaredOperation("update_notification_settings"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    const changes: Partial<NotificationPreferenceFlags> = {};
    for (const name of NOTIFICATION_SETTING_NAMES) {
      if (hasArgument(args, name)) changes[NOTIFICATION_SETTINGS[name]] = optionalBooleanArgument(args, name);
    }
    if (Object.keys(changes).length === 0) {
      throw new ApiAuthError(`Nothing to change. Fix: pass true or false for at least one of ${NOTIFICATION_SETTING_NAMES.join(", ")}.`, 400);
    }
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    return json(await notificationSettingsAnswer(context, owner.id, await saveNotificationPreferences(context.db, owner.id, changes)));
  },
};

const changeUsernameTool: SpoonjoyApiOperation = {
  ...declaredOperation("change_username"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    const username = normalizeUsername(args.username);
    const malformed = usernameFormatError(username);
    if (malformed) throw new ApiAuthError(`${malformed}. Nothing changed. Fix: ask the person for a username of ${USERNAME_HINT}`, 400);
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const profileUrl = `${siteOrigin(context)}/users/${username}`;
    if (username === owner.username) return json({ changed: false, username, profileUrl, note: "That is already their username, so nothing changed." });
    const saved = await saveAccountIdentity(context.db, { userId: owner.id, email: owner.email, username, emailChanged: false, usernameChanged: true });
    if (saved !== "saved") throw new ApiAuthError(`The username ${username} is taken. Nothing changed. Fix: ask the person for another.`, 409);
    return json({
      changed: true,
      username,
      previousUsername: owner.username,
      profileUrl,
      note: `They sign in with ${username} or their email from now on, and links to /users/${owner.username} no longer open their profile.`,
    });
  },
};

function profilePhotoStorageOf(context: SpoonjoyApiContext): ProfilePhotoStorage {
  return { bucket: context.bucket, postHogConfig: resolvePostHogServerConfig(context.env ?? {}), waitUntil: context.waitUntil };
}

const setProfilePhotoTool: SpoonjoyApiOperation = {
  ...declaredOperation("set_profile_photo"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    // The account is saved while the upload is held, so a save that fails leaves the uploadId good for a retry.
    return uploadFoodImageForOwner(args, context, "profiles", async (stored, owner) => {
      const replaced = await setProfilePhoto(context.db, profilePhotoStorageOf(context), owner.id, stored.imageUrl);
      return json({
        photoUrl: new URL(stored.imageUrl, siteOrigin(context)).href,
        replacedPrevious: replaced !== null,
        profileUrl: `${siteOrigin(context)}/users/${owner.username}`,
      });
    });
  },
};

const removeProfilePhotoTool: SpoonjoyApiOperation = {
  ...declaredOperation("remove_profile_photo"),
  requiredScopes: ["account:write"],
  async handle(args, context) {
    const owner = await getOrCreateOwner(context, requireOwnerEmail(args, context));
    const removed = await setProfilePhoto(context.db, profilePhotoStorageOf(context), owner.id, null);
    return json({ removed: removed !== null });
  },
};

// The answer carries the whole export into the agent's conversation, so it stops at a size and points at the same
// export as a file.
const ACCOUNT_EXPORT_MAX_BYTES = 1024 * 1024;

const exportAccountTool: SpoonjoyApiOperation = {
  ...declaredOperation("export_account"),
  requiredScopes: ["account:read", "kitchen:read"],
  async handle(_args, context) {
    if (context.principal?.source !== "bearer") {
      throw new ApiAuthError("Sign in with an OAuth or API credential with account:read and kitchen:read to export your data.", 401);
    }
    const origin = siteOrigin(context);
    const asFile = `The person can get the same copy as a file with Download my data at ${origin}/account/settings.`;
    let exported;
    let bytes: number;
    try {
      exported = await buildAccountExport(context.db, context.principal.id, origin, new Date());
      bytes = new TextEncoder().encode(JSON.stringify(exported, null, 2)).byteLength;
    } catch (error) {
      if (isD1Unavailable(error)) throw error;
      // The cause can quote the person's own data, so only its kind is logged and the answer leaves it out.
      console.error("export_account failed", (error as Error).name);
      throw new SpoonjoyRefusal(`Spoonjoy's account export failed while preparing your data. Try again later. ${asFile}`, 500);
    }
    if (!exported) throw new ApiAuthError("Spoonjoy found no account for this export. Sign in again and retry.", 404);
    if (bytes > ACCOUNT_EXPORT_MAX_BYTES) {
      throw new ApiAuthError(`This account's export is over 1 MB, too large for this tool, so nothing was returned. ${asFile}`, 413);
    }
    return exported;
  },
};

/** A chef's page as the person sees it (users.$identifier.tsx): the page's own reads, less what they blocked or reported. */
const getChefTool: SpoonjoyApiOperation = {
  ...declaredOperation("get_chef"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    const identifier = requiredString(args, "chefIdOrUsername");
    const viewerId = (await apiViewer(context))?.id ?? null;
    const rows = await readChefProfileWithPrisma(context.db, { identifier, recipeLimit: normalizeLimit(args.limit), viewerId });
    const hides = await loadViewerHides(context.db, viewerId);
    const chef = rows.profileUser;
    if (!chef || hidesChef(hides, chef.id)) return json({ chef: null });
    const recipes = withoutHidden(hides, rows.recipes, (recipe) => ({ type: "recipe", id: recipe.id, chefId: chef.id }));
    const cookbooks = withoutHidden(hides, rows.cookbooks, (cookbook) => ({ type: "cookbook", id: cookbook.id, chefId: chef.id }));
    // The lists the chef's two counts open (users.$identifier.fellow-chefs.tsx and kitchen-visitors.tsx), their first
    // page, less the chefs the person blocked or reported, as those pages show them.
    const [fellowChefs, kitchenVisitors] = await Promise.all([listFellowChefs(context.db, chef.id), listKitchenVisitors(context.db, chef.id)]);
    const chefList = (path: string, list: FellowChefListResult) => ({
      href: `/users/${chef.username}/${path}`,
      total: list.total,
      hasMore: list.total > CHEF_LIST_PAGE,
      chefs: list.rows.filter((row) => !hidesChef(hides, row.chefId)).map((row) => ({
        username: row.username,
        href: `/users/${row.username}`,
        photoUrl: row.photoUrl,
        interactionCounts: row.interactionCounts,
        latestInteractionAt: row.latestInteractionAt.toISOString(),
      })),
    });
    return json({
      chef: {
        id: chef.id,
        username: chef.username,
        photoUrl: chef.photoUrl,
        joinedAt: chef.createdAt.toISOString(),
        href: `/users/${chef.username}`,
        recipeCount: rows.recipeCount,
        fellowChefsCount: rows.fellowChefsCount,
        kitchenVisitorsCount: rows.kitchenVisitorsCount,
        fellowChefs: chefList("fellow-chefs", fellowChefs),
        kitchenVisitors: chefList("kitchen-visitors", kitchenVisitors),
        recipes: recipes.map((recipe) => {
          const cover = activeCoverDisplayFields(recipe, recipe.covers);
          return {
            id: recipe.id,
            title: recipe.title,
            href: `/recipes/${recipe.id}`,
            coverImageUrl: cover.coverImageUrl,
            coverProvenanceLabel: cover.coverProvenanceLabel,
          };
        }),
        cookbooks: cookbooks.map((cookbook) => ({
          id: cookbook.id,
          title: cookbook.title,
          recipeCount: cookbook._count.recipes,
          href: `/cookbooks/${cookbook.id}`,
        })),
      },
    });
  },
};

const planMealTool: SpoonjoyApiOperation = {
  ...declaredOperation("plan_meal"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    // A call that leaves out the day or the meal says which argument; the planning rules' own words are for a person
    // choosing on the page.
    requiredString(args, "date");
    requiredString(args, "mealType");
    const owner = await mealPlanner(args, context);
    const key = optionalString(args.idempotencyKey);
    // A retry key names the meal, so the same call sent again finds the meal the first one planned.
    const entryId = key ? await idForWriteToken("plan-entry", owner.id, `mcp:${key}`) : crypto.randomUUID();
    const input = {
      kind: optionalString(args.recipeId) ? "recipe" : "note",
      date: args.date,
      mealType: args.mealType,
      recipeId: args.recipeId,
      title: args.title,
      note: args.note,
      scaleFactor: args.scaleFactor,
    };
    const store = planStoreOn(d1Binding(context.env?.DB), context.db);
    const scope = await planScopeOf(args, context, owner.id, "edit-shared");
    const planned = await retryD1Write({ scope: "plan_entry.add.mcp" }, () => addEntry(store, scope, entryId, input));
    if (!planned.ok) throw new ApiAuthError(planned.error, 400);
    return json({ meal: formatPlannedMeal(planned.value) });
  },
};

const removeMealPlanEntryTool: SpoonjoyApiOperation = {
  ...declaredOperation("remove_meal_plan_entry"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const owner = await mealPlanner(args, context);
    const entryId = requiredString(args, "entryId");
    const store = planStoreOn(d1Binding(context.env?.DB), context.db);
    const scope = await planScopeOf(args, context, owner.id, "edit-shared");
    const removed = await retryD1Write({ scope: "plan_entry.remove.mcp" }, () => removeEntry(store, scope, entryId));
    return json({ removed });
  },
};

/** The caller whose own plan a tool changes, for the rules the plan's API v1 routes share. */
async function planToolCaller(args: Record<string, unknown>, context: SpoonjoyApiContext): Promise<Pick<PlanApiCaller, "db" | "d1" | "viewer">> {
  const owner = await mealPlanner(args, context);
  return { db: context.db, d1: d1Binding(context.env?.DB), viewer: { id: owner.id } };
}

const shopForMealPlanTool: SpoonjoyApiOperation = {
  ...declaredOperation("add_meal_plan_to_shopping_list"),
  requiredScopes: ["kitchen:read", "shopping_list:write"],
  async handle(args, context) {
    const owner = await mealPlanner(args, context);
    const householdId = optionalString(args.householdId);
    const listId = optionalString(args.listId);
    if (listId && !householdId) throw new ApiAuthError("listId goes with householdId: a household's plan is shopped for onto its own list", 400);
    const openList = householdId
      ? () => sharedListForPlan(householdCallerOf(context, owner.id), householdId, listId)
      : () => ownListForPlanOn(d1Binding(context.env?.DB), () => context.db, owner.id);
    const shopped = await shopForDays({ db: context.db, d1: d1Binding(context.env?.DB) }, await planScopeOf(args, context, owner.id, "edit-shared"), openList, args);
    if (!shopped.ok) throw new ApiAuthError(shopped.message, 400);
    return json(shopped.data);
  },
};

const makeMealPlanCalendarLinkTool: SpoonjoyApiOperation = {
  ...declaredOperation("make_meal_plan_calendar_link"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    const origin = new URL(context.env?.SPOONJOY_BASE_URL ?? "https://spoonjoy.app").origin;
    const { link, replaced } = await makeCalendarLink(await planToolCaller(args, context), origin);
    return json({ link, replaced });
  },
};

const removeMealPlanCalendarLinkTool: SpoonjoyApiOperation = {
  ...declaredOperation("remove_meal_plan_calendar_link"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    return json({ removed: await removeCalendarLink(await planToolCaller(args, context)) });
  },
};

/** Whether a spoon was its chef's first cook of their own recipe, judged against earlier spoons. */
async function wasOriginCook(
  db: PrismaClientType,
  spoon: { id: string; chefId: string; recipeId: string; createdAt: Date },
): Promise<boolean> {
  const recipe = await db.recipe.findUnique({ where: { id: spoon.recipeId }, select: { chefId: true } });
  if (recipe?.chefId !== spoon.chefId) return false;
  const earlier = await db.recipeSpoon.count({
    where: { chefId: spoon.chefId, recipeId: spoon.recipeId, deletedAt: null, id: { not: spoon.id }, createdAt: { lt: spoon.createdAt } },
  });
  return earlier === 0;
}

const createSpoonTool: SpoonjoyApiOperation = {
  ...declaredOperation("create_spoon"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const idempotencyKeyArg = optionalString(args.idempotencyKey);
    const idempotencyKey = idempotencyKeyArg === undefined ? null : formWriteToken(idempotencyKeyArg);
    if (idempotencyKeyArg !== undefined && idempotencyKey === null) {
      throw new SpoonjoyRefusal("idempotencyKey must be 8-100 letters, digits, '_' or '-'");
    }
    // A key derives the spoon's id, so a repeat after a lost answer finds the spoon the first call
    // wrote instead of logging the cook twice. The chef's id is part of the derivation.
    const spoonId = idempotencyKey ? await idForWriteToken("mcp.create_spoon", principal.id, idempotencyKey) : undefined;
    const replayedSpoon = spoonId
      ? await context.db.recipeSpoon.findFirst({ where: { id: spoonId, chefId: principal.id } })
      : null;
    if (replayedSpoon && replayedSpoon.recipeId !== recipeId) {
      throw new ApiAuthError("idempotencyKey was already used for a different request", 409);
    }
    const photoUrl = optionalString(args.photoUrl) ?? null;
    const photoAssignment = photoUrl
      ? await validateSpoonPhotoAssignment({
          photoUrl,
          ownerId: principal.id,
          bucket: context.bucket,
          allowLocalImageFallback: context.allowLocalImageFallback,
        })
      : { stylizable: false };
    const cookedAtRaw = optionalString(args.cookedAt);
    const cookedAt = cookedAtRaw ? parseDateTime(cookedAtRaw) : undefined;
    if (cookedAt === null) throw new SpoonjoyRefusal(dateTimeMessage("cookedAt"));

    const result = replayedSpoon
      ? { spoon: replayedSpoon, isOriginCook: await wasOriginCook(context.db, replayedSpoon) }
      : await createRecipeSpoon(context.db, {
          id: spoonId,
          chefId: principal.id,
          recipeId,
          photoUrl,
          note: optionalString(args.note) ?? null,
          nextTime: optionalString(args.nextTime) ?? null,
          cookedAt,
        }).catch(async (error: unknown) => {
          if (!spoonId) throw error;
          await afterUniqueRace(error, [["id"]], () => context.db.recipeSpoon.findFirst({ where: { id: spoonId, chefId: principal.id } }));
          throw new ApiAuthError("idempotencyKey is already in progress; retry shortly", 409);
        });

    // Notify the recipe owner when someone else cooks their recipe. A replay already notified.
    if (!replayedSpoon) {
      try {
        const env = context.env ?? {};
        const vapid = getVapidConfig(env as VapidEnv);
        const nativePush = getNativePushConfig(env as NativePushEnv);
        const notifyTask = notifySpoonOnMyRecipe(
          context.db,
          { recipeId, spoonerId: principal.id },
          {
            vapid,
            nativePush,
            waitUntil: context.waitUntil,
            postHogConfig: resolvePostHogServerConfig(env),
          },
        );
        await runOrSchedule(context, notifyTask);
      } catch {
        // VAPID not configured — skip silently.
      }
    }

    let coverPayload: ReturnType<typeof formatCover> | null = null;
    // A replay returns the cover its first call made; it makes one only if that call stopped first.
    const existingCover = replayedSpoon
      ? await context.db.recipeCover.findFirst({ where: { recipeId, sourceSpoonId: replayedSpoon.id } })
      : null;
    if (existingCover) {
      coverPayload = formatCover(existingCover);
    } else if (result.isOriginCook && result.spoon.photoUrl) {
      const recipe = await context.db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { id: true, title: true },
      });
      const coverId = idempotencyKey ? await idForWriteToken("mcp.create_spoon.cover", principal.id, idempotencyKey) : undefined;
      let createdCover = true;
      const cover = await createCover(context.db, {
        id: coverId,
        recipeId,
        imageUrl: result.spoon.photoUrl,
        sourceType: "spoon",
        sourceSpoonId: result.spoon.id,
      }).catch(async (error: unknown) => {
        if (!coverId) throw error;
        const saved = await afterUniqueRace(error, [["id"]], () => context.db.recipeCover.findFirst({
          where: { id: coverId, recipeId, sourceSpoonId: result.spoon.id },
        }));
        if (replayedSpoon) throw new ApiAuthError("idempotencyKey is already in progress; retry shortly", 409);
        createdCover = false;
        return saved;
      });
      if (createdCover && photoAssignment.stylizable) {
        await scheduleRecipeCoverStylization(context, {
          userId: principal.id,
          recipeId,
          coverId: cover.id,
          rawPhotoUrl: result.spoon.photoUrl,
          recipeTitle: recipe.title,
          sourceType: "spoon",
        });
      }
      coverPayload = formatCover(
        await context.db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }),
      );
    }

    // Fan-out fellow_chef_origin_cook to every chef who has cooked, forked
    // or saved one of the spooner's recipes — runs only when the spoon was an origin cook, and not again on a replay.
    if (result.isOriginCook && !replayedSpoon) {
      try {
        const env = context.env ?? {};
        const vapid = getVapidConfig(env as VapidEnv);
        const nativePush = getNativePushConfig(env as NativePushEnv);
        const recipeMeta = await context.db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { id: true, title: true },
        });
        const fanoutTask = fanoutFellowChefOriginCook(
          context.db,
          {
            spoonerId: principal.id,
            recipeId: recipeMeta.id,
            recipeTitle: recipeMeta.title,
            spoonerUsername: principal.username,
          },
          {
            vapid,
            nativePush,
            waitUntil: context.waitUntil,
            postHogConfig: resolvePostHogServerConfig(env),
          },
        );
        await runOrSchedule(context, fanoutTask);
      } catch {
        // VAPID not configured — skip silently.
      }
    }

    // Read now, after the write: who can read the note is whoever can read the recipe at this moment.
    const { visibility } = await context.db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { visibility: true } });
    return json({
      spoon: formatSpoon(result.spoon),
      readableBy: notesReadableBy(visibility),
      isOriginCook: result.isOriginCook,
      cover: coverPayload,
      ...(idempotencyKey ? { mutation: { idempotencyKey, replayed: replayedSpoon !== null } } : {}),
    });
  },
};

const updateSpoonTool: SpoonjoyApiOperation = {
  ...declaredOperation("update_spoon"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const spoonId = requiredString(args, "spoonId");
    const patch: {
      note?: string | null;
      nextTime?: string | null;
      photoUrl?: string | null;
      cookedAt?: Date;
    } = {};
    if (Object.prototype.hasOwnProperty.call(args, "note")) {
      patch.note = typeof args.note === "string" ? args.note : null;
    }
    if (Object.prototype.hasOwnProperty.call(args, "nextTime")) {
      patch.nextTime = typeof args.nextTime === "string" ? args.nextTime : null;
    }
    if (Object.prototype.hasOwnProperty.call(args, "photoUrl")) {
      patch.photoUrl = typeof args.photoUrl === "string" ? args.photoUrl : null;
    }
    if (Object.prototype.hasOwnProperty.call(args, "cookedAt")) {
      const cookedAt = parseDateTime(optionalString(args.cookedAt) ?? "");
      if (!cookedAt) throw new SpoonjoyRefusal(dateTimeMessage("cookedAt"));
      patch.cookedAt = cookedAt;
    }

    const photoAssignment = typeof patch.photoUrl === "string" && patch.photoUrl
      ? await validateSpoonPhotoAssignment({
          photoUrl: patch.photoUrl,
          ownerId: principal.id,
          bucket: context.bucket,
          allowLocalImageFallback: context.allowLocalImageFallback,
        })
      : { stylizable: false };

    const spoon = await updateRecipeSpoon(context.db, spoonId, principal.id, patch);
    let coverPayload: ReturnType<typeof formatCover> | null = null;
    if (patch.photoUrl !== undefined && spoon.photoUrl) {
      const recipe = await context.db.recipe.findUniqueOrThrow({
        where: { id: spoon.recipeId },
        select: { id: true, title: true, chefId: true },
      });
      const existingOriginCover = recipe.chefId === principal.id
        ? await context.db.recipeCover.findFirst({
            where: {
              recipeId: spoon.recipeId,
              sourceSpoonId: spoon.id,
            },
            select: { id: true },
          })
        : null;
      if (existingOriginCover) {
        const cover = await createCover(context.db, {
          recipeId: spoon.recipeId,
          imageUrl: spoon.photoUrl,
          sourceType: "spoon",
          sourceSpoonId: spoon.id,
        });
        if (photoAssignment.stylizable) {
          await scheduleRecipeCoverStylization(context, {
            userId: principal.id,
            recipeId: spoon.recipeId,
            coverId: cover.id,
            rawPhotoUrl: spoon.photoUrl,
            recipeTitle: recipe.title,
            sourceType: "spoon",
          });
        }
        coverPayload = formatCover(
          await context.db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }),
        );
      }
    }
    return json({ spoon: formatSpoon(spoon), cover: coverPayload });
  },
};

function formatSpoonWithChef(spoon: {
  id: string;
  chefId: string;
  recipeId: string;
  cookedAt: Date;
  photoUrl: string | null;
  note: string | null;
  nextTime: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  chef: { id: string; username: string; photoUrl: string | null };
}) {
  return {
    ...formatSpoon(spoon),
    chef: spoon.chef,
  };
}

const listSpoonsForRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_spoons_for_recipe"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const recipeId = requiredString(args, "recipeId");
    const limit = typeof args.limit === "number" ? args.limit : undefined;
    const offset = typeof args.offset === "number" ? args.offset : undefined;
    // A recipe the caller may not read, or blocked or reported, answers as one that does not exist.
    const access = await context.db.recipe.findUnique({ where: { id: recipeId }, select: { chefId: true, visibility: true } });
    const hides = await loadViewerHides(context.db, principal.id);
    if (access && (!canRead(await readerFor(context, principal.id), access) || hidesContent(hides, "recipe", recipeId, access.chefId))) {
      throw new SpoonNotFoundError(`Recipe ${recipeId} not found`);
    }
    const spoons = withoutHidden(hides, await listSpoonsForRecipe(context.db, recipeId, {
      limit,
      offset,
    }), (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chefId }));
    const recipe = await context.db.recipe.findUnique({
      where: { id: recipeId },
      include: {
        covers: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
      },
    });
    const coverFields = recipe ? activeCoverDisplayFields(recipe, recipe.covers) : null;
    return json({
      spoons: spoons.map((spoon) => ({
        ...formatSpoonWithChef(spoon),
        coverImageUrl: coverFields?.coverImageUrl ?? null,
        coverProvenanceLabel: coverFields?.coverProvenanceLabel ?? null,
        coverSourceType: coverFields?.coverSourceType ?? null,
        coverVariant: coverFields?.coverVariant ?? null,
        coverStatus: coverFields?.coverStatus ?? null,
        coverGenerationStatus: coverFields?.coverGenerationStatus ?? null,
      })),
    });
  },
};

const listSpoonsByChefTool: SpoonjoyApiOperation = {
  ...declaredOperation("list_spoons_by_chef"),
  requiredScopes: ["recipes:read"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const chefIdOrUsername = requiredString(args, "chefIdOrUsername");
    const limit = typeof args.limit === "number" ? args.limit : undefined;
    const offset = typeof args.offset === "number" ? args.offset : undefined;
    // A chef the caller blocked or reported answers as no such chef, as their profile does on the web.
    const hides = await loadViewerHides(context.db, principal.id);
    const chef = await context.db.user.findFirst({
      where: { OR: [{ id: chefIdOrUsername }, { username: chefIdOrUsername }] },
      select: { id: true },
    });
    if (hidesChef(hides, chef?.id)) throw new SpoonNotFoundError(`Chef ${chefIdOrUsername} not found`);
    const spoons = withoutHidden(hides, await listSpoonsByChef(context.db, chefIdOrUsername, {
      limit,
      offset,
      viewer: await readerFor(context, principal.id),
    }), (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chefId }));
    return json({
      spoons: spoons.map((spoon) => {
        const coverFields = activeCoverDisplayFields(spoon.recipe, spoon.recipe.covers);
        return {
          ...formatSpoonWithChef(spoon),
          recipe: {
            id: spoon.recipe.id,
            title: spoon.recipe.title,
            chefId: spoon.recipe.chefId,
          },
          coverImageUrl: coverFields.coverImageUrl,
          coverProvenanceLabel: coverFields.coverProvenanceLabel,
          coverSourceType: coverFields.coverSourceType,
          coverVariant: coverFields.coverVariant,
          coverStatus: coverFields.coverStatus,
          coverGenerationStatus: coverFields.coverGenerationStatus,
        };
      }),
    });
  },
};

const deleteSpoonTool: SpoonjoyApiOperation = {
  ...declaredOperation("delete_spoon"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const spoonId = requiredString(args, "spoonId");
    const spoon = await deleteRecipeSpoon(context.db, spoonId, principal.id);
    return json({ spoon: formatSpoon(spoon) });
  },
};

const importRecipeFromUrlTool: SpoonjoyApiOperation = {
  name: "import_recipe_from_url",
  description:
    "Import a recipe from a public web URL into the authenticated principal's library. Retrying the same import "
    + "(the same idempotencyKey, or the same url without a key) within 24 hours returns the first import's recipe "
    + "instead of creating another, unless that recipe was deleted.",
  requiredScopes: ["kitchen:write"],
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string" },
      dryRun: { type: "boolean", default: false },
      idempotencyKey: { type: "string", description: "Stable key for a replay-safe import; reuse it when retrying." },
    },
    required: ["url"],
    additionalProperties: false,
  },
  async handle(args, context) {
    rejectOwnerEmail(args);
    const url = requiredString(args, "url");
    const dryRun = args.dryRun === true;
    const idempotencyKey = optionalString(args.idempotencyKey) ?? null;
    const chefId = await resolveImportChefId(context);
    type ImportAnswer = Omit<recipeImport.ImportRecipeResult, "confidence" | "source"> & { confidence: string | null; source: string | null };
    const runImport = async (recipeId?: string): Promise<ImportAnswer> => {
      const result = await recipeImport.importRecipeFromUrl(
        { url, chefId, dryRun, ...(recipeId && { recipeId }) },
        {
          db: context.db,
          env: context.env ?? undefined,
          bucket: context.bucket,
          waitUntil: context.waitUntil,
          imageGenRunner: context.imageGenRunner,
          logger: context.logger,
        },
      );
      return {
        recipe: result.recipe,
        recipeId: result.recipeId,
        confidence: result.confidence,
        source: result.source,
        existingRecipeId: result.existingRecipeId,
        coverPending: result.coverPending,
      };
    };
    if (dryRun) return json(await runImport());
    const { value, replayed } = await dedupedMcpRecipeWrite<ImportAnswer>(context.db, {
      chefId,
      operation: "mcp.import_recipe_from_url",
      key: idempotencyKey,
      request: { url },
      write: runImport,
      recovery: {
        stoppedAfterMs: recipeImport.IMPORT_STOPPED_AFTER_MS,
        find: (id) => recipeImport.recoverImportedRecipe(context.db, chefId, id),
      },
    });
    return json({ ...value, mutation: { idempotencyKey, replayed } });
  },
};

/** runDedupedRecipeWrite, with its key errors answered as MCP errors. */
async function dedupedMcpRecipeWrite<T extends { recipeId: string | null }>(
  db: PrismaClientType,
  input: DedupedRecipeWriteRequest<T> & { recovery?: RecipeWriteRecovery<T> },
): Promise<{ value: T; replayed: boolean }> {
  try {
    return await runDedupedRecipeWrite({ db, ...input });
  } catch (error) {
    if (error instanceof RecipeWriteKeyConflictError || error instanceof RecipeWriteInFlightError) {
      throw new ApiAuthError(error.message, 409);
    }
    throw error;
  }
}

async function resolveImportChefId(context: SpoonjoyApiContext): Promise<string> {
  if (context.principal) return context.principal.id;
  const email = context.defaultOwnerEmail?.toLowerCase();
  if (!email) {
    throw new ApiAuthError("Authentication required for import_recipe_from_url", 401);
  }
  const user = await context.db.user.findUnique({ where: { email } });
  if (!user) {
    throw new ApiAuthError(
      "Authentication required: defaultOwnerEmail does not match any user",
      401,
    );
  }
  return user.id;
}

const forkRecipeTool: SpoonjoyApiOperation = {
  ...declaredOperation("fork_recipe"),
  requiredScopes: ["kitchen:write"],
  async handle(args, context) {
    rejectOwnerEmail(args);
    const principal = requireApiPrincipal(context.principal);
    const sourceRecipeId = requiredString(args, "sourceRecipeId");
    const titleOverride = optionalString(args.title) ?? null;
    const idempotencyKey = optionalString(args.idempotencyKey) ?? null;

    try {
      const { value, replayed } = await dedupedMcpRecipeWrite(context.db, {
        chefId: principal.id,
        operation: "mcp.fork_recipe",
        key: idempotencyKey,
        request: { sourceRecipeId, titleOverride },
        write: () => forkAndNotify(context, principal.id, sourceRecipeId, titleOverride),
      });
      return json({ ...value, mutation: { idempotencyKey, replayed } });
    } catch (err) {
      if (err instanceof ForkSourceNotFoundError) {
        throw new ApiAuthError("Source recipe not found", 404);
      }
      if (err instanceof ForkTitleExhaustedError) {
        throw new ApiAuthError(
          "Every title for this fork is already taken: rename the recipe, then fork it again",
          409,
        );
      }
      throw err;
    }
  },
};

/** Forks the recipe and notifies the source chef, as fork_recipe answers it. */
async function forkAndNotify(
  context: SpoonjoyApiContext,
  viewerId: string,
  sourceRecipeId: string,
  titleOverride: string | null,
) {
  const result = await forkRecipe(context.db, {
    sourceRecipeId,
    viewerId,
    titleOverride,
  }, d1Binding(context.env?.DB));

  // Fire-and-forget: notify the source chef when someone else forked.
  try {
    const env = context.env ?? {};
    const vapid = getVapidConfig(env as VapidEnv);
    const nativePush = getNativePushConfig(env as NativePushEnv);
    const notifyTask = notifyForkOfMyRecipe(
      context.db,
      {
        forkedRecipeId: result.recipe.id,
        sourceRecipeId: result.attribution.sourceRecipeId,
        forkerId: viewerId,
        sourceChefId: result.attribution.sourceChef.id,
        appliedTitle: result.appliedTitle,
      },
      {
        vapid,
        nativePush,
        waitUntil: context.waitUntil,
        postHogConfig: resolvePostHogServerConfig(env),
      },
    );
    await runOrSchedule(context, notifyTask);
  } catch {
    // VAPID not configured — skip silently.
  }

  return {
    recipeId: result.recipe.id,
    recipe: formatRecipe(result.recipe),
    attribution: result.attribution,
    appliedTitle: result.appliedTitle,
    titleWasSuffixed: result.titleWasSuffixed,
  };
}

const tools: SpoonjoyApiOperation[] = [
  healthTool,
  authStatusTool,
  startAgentConnectionTool,
  pollAgentConnectionTool,
  createApiTokenTool,
  listApiTokensTool,
  revokeApiTokenTool,
  searchSpoonjoyTool,
  searchRecipesTool,
  searchShoppingListTool,
  getRecipeTool,
  printRecipeTool,
  listRecipeCoversTool,
  listRecipeSpoonImagesTool,
  createRecipeCoverFromUploadTool,
  generateRecipeCoverPlaceholderTool,
  createRecipeCoverFromSpoonTool,
  regenerateRecipeCoverTool,
  getCoverGenerationStatusTool,
  setActiveRecipeCoverTool,
  setRecipeNoCoverTool,
  archiveRecipeCoverTool,
  createRecipeTool,
  updateRecipeTool,
  deleteRecipeTool,
  uploadRecipeImageTool,
  startPhotoUploadTool,
  uploadSpoonPhotoTool,
  importRecipeFromUrlTool,
  forkRecipeTool,
  listRecipeOrganizersTool,
  organizeRecipeTool,
  renameRecipeOrganizerTool,
  mergeRecipeOrganizersTool,
  deleteRecipeOrganizerTool,
  listSavedRecipesTool,
  saveRecipeTool,
  addRecipeToShoppingListTool,
  listCookbooksTool,
  getCookbookTool,
  createCookbookTool,
  addRecipeToCookbookTool,
  removeRecipeFromCookbookTool,
  renameCookbookTool,
  deleteCookbookTool,
  createSmartCookbookTool,
  setSmartCookbookRulesTool,
  addShoppingListItemTool,
  setShoppingListItemCheckedTool,
  removeShoppingListItemTool,
  clearShoppingListTool,
  getShoppingListTool,
  createSpoonTool,
  updateSpoonTool,
  deleteSpoonTool,
  listSpoonsForRecipeTool,
  listSpoonsByChefTool,
  getMealPlanTool,
  planMealTool,
  removeMealPlanEntryTool,
  shopForMealPlanTool,
  makeMealPlanCalendarLinkTool,
  removeMealPlanCalendarLinkTool,
  getCookingNowTool,
  getCookProgressTool,
  updateCookProgressTool,
  setRecipeLayoutTool,
  listHouseholdsTool,
  ...householdWriteTools,
  getChefTool,
  getChefActivityTool,
  listBlockedChefsTool,
  blockChefTool,
  unblockChefTool,
  getNotificationSettingsTool,
  updateNotificationSettingsTool,
  getNewRecipeVisibilityTool,
  setNewRecipeVisibilityTool,
  changeUsernameTool,
  setProfilePhotoTool,
  removeProfilePhotoTool,
  exportAccountTool,
];

/**
 * MCP annotations for every operation, keyed by tool name. Kept here (next to
 * the registry) so reviewers can see the read/write classification at a glance.
 * Completeness is enforced by a test that asserts every operation in `tools`
 * has an entry and that there are no orphans.
 */
const TOOL_ANNOTATIONS = {
  health: declaredAnnotations("health"),
  auth_status: declaredAnnotations("auth_status"),
  start_agent_connection: declaredAnnotations("start_agent_connection"),
  poll_agent_connection: declaredAnnotations("poll_agent_connection"),
  create_api_token: declaredAnnotations("create_api_token"),
  list_api_tokens: declaredAnnotations("list_api_tokens"),
  revoke_api_token: declaredAnnotations("revoke_api_token"),
  search_spoonjoy: declaredAnnotations("search_spoonjoy"),
  search_recipes: declaredAnnotations("search_recipes"),
  search_shopping_list: declaredAnnotations("search_shopping_list"),
  get_recipe: declaredAnnotations("get_recipe"),
  print_recipe: declaredAnnotations("print_recipe"),
  list_recipe_covers: declaredAnnotations("list_recipe_covers"),
  list_recipe_spoon_images: declaredAnnotations("list_recipe_spoon_images"),
  create_recipe_cover_from_upload: declaredAnnotations("create_recipe_cover_from_upload"),
  generate_recipe_cover_placeholder: declaredAnnotations("generate_recipe_cover_placeholder"),
  create_recipe_cover_from_spoon: { title: "Create recipe cover from spoon", readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  regenerate_recipe_cover: declaredAnnotations("regenerate_recipe_cover"),
  get_cover_generation_status: declaredAnnotations("get_cover_generation_status"),
  set_active_recipe_cover: declaredAnnotations("set_active_recipe_cover"),
  set_recipe_no_cover: declaredAnnotations("set_recipe_no_cover"),
  archive_recipe_cover: declaredAnnotations("archive_recipe_cover"),
  create_recipe: declaredAnnotations("create_recipe"),
  update_recipe: declaredAnnotations("update_recipe"),
  delete_recipe: declaredAnnotations("delete_recipe"),
  upload_recipe_image: declaredAnnotations("upload_recipe_image"),
  start_photo_upload: declaredAnnotations("start_photo_upload"),
  upload_spoon_photo: declaredAnnotations("upload_spoon_photo"),
  import_recipe_from_url: { title: "Import recipe from URL", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  fork_recipe: declaredAnnotations("fork_recipe"),
  list_recipe_organizers: declaredAnnotations("list_recipe_organizers"),
  organize_recipe: declaredAnnotations("organize_recipe"),
  rename_recipe_organizer: declaredAnnotations("rename_recipe_organizer"),
  merge_recipe_organizers: declaredAnnotations("merge_recipe_organizers"),
  delete_recipe_organizer: declaredAnnotations("delete_recipe_organizer"),
  list_saved_recipes: declaredAnnotations("list_saved_recipes"),
  save_recipe: declaredAnnotations("save_recipe"),
  add_recipe_to_shopping_list: declaredAnnotations("add_recipe_to_shopping_list"),
  list_cookbooks: declaredAnnotations("list_cookbooks"),
  get_cookbook: declaredAnnotations("get_cookbook"),
  create_cookbook: declaredAnnotations("create_cookbook"),
  add_recipe_to_cookbook: declaredAnnotations("add_recipe_to_cookbook"),
  remove_recipe_from_cookbook: declaredAnnotations("remove_recipe_from_cookbook"),
  rename_cookbook: declaredAnnotations("rename_cookbook"),
  delete_cookbook: declaredAnnotations("delete_cookbook"),
  create_smart_cookbook: declaredAnnotations("create_smart_cookbook"),
  set_smart_cookbook_rules: declaredAnnotations("set_smart_cookbook_rules"),
  add_shopping_list_item: declaredAnnotations("add_shopping_list_item"),
  set_shopping_list_item_checked: declaredAnnotations("set_shopping_list_item_checked"),
  remove_shopping_list_item: declaredAnnotations("remove_shopping_list_item"),
  clear_shopping_list: declaredAnnotations("clear_shopping_list"),
  get_shopping_list: declaredAnnotations("get_shopping_list"),
  create_spoon: declaredAnnotations("create_spoon"),
  update_spoon: declaredAnnotations("update_spoon"),
  delete_spoon: declaredAnnotations("delete_spoon"),
  list_spoons_for_recipe: declaredAnnotations("list_spoons_for_recipe"),
  list_spoons_by_chef: declaredAnnotations("list_spoons_by_chef"),
  get_meal_plan: declaredAnnotations("get_meal_plan"),
  plan_meal: declaredAnnotations("plan_meal"),
  remove_meal_plan_entry: declaredAnnotations("remove_meal_plan_entry"),
  add_meal_plan_to_shopping_list: declaredAnnotations("add_meal_plan_to_shopping_list"),
  make_meal_plan_calendar_link: declaredAnnotations("make_meal_plan_calendar_link"),
  remove_meal_plan_calendar_link: declaredAnnotations("remove_meal_plan_calendar_link"),
  get_cooking_now: declaredAnnotations("get_cooking_now"),
  get_cook_progress: declaredAnnotations("get_cook_progress"),
  update_cook_progress: declaredAnnotations("update_cook_progress"),
  set_recipe_layout: declaredAnnotations("set_recipe_layout"),
  list_households: declaredAnnotations("list_households"),
  create_household: declaredAnnotations("create_household"),
  rename_household: declaredAnnotations("rename_household"),
  invite_to_household: declaredAnnotations("invite_to_household"),
  turn_off_household_invite: declaredAnnotations("turn_off_household_invite"),
  join_household: declaredAnnotations("join_household"),
  set_household_role: declaredAnnotations("set_household_role"),
  remove_household_member: declaredAnnotations("remove_household_member"),
  create_household_list: declaredAnnotations("create_household_list"),
  delete_household_list: declaredAnnotations("delete_household_list"),
  get_chef: declaredAnnotations("get_chef"),
  get_chef_activity: declaredAnnotations("get_chef_activity"),
  list_blocked_chefs: declaredAnnotations("list_blocked_chefs"),
  block_chef: declaredAnnotations("block_chef"),
  unblock_chef: declaredAnnotations("unblock_chef"),
  get_notification_settings: declaredAnnotations("get_notification_settings"),
  update_notification_settings: declaredAnnotations("update_notification_settings"),
  get_new_recipe_visibility: declaredAnnotations("get_new_recipe_visibility"),
  set_new_recipe_visibility: declaredAnnotations("set_new_recipe_visibility"),
  change_username: declaredAnnotations("change_username"),
  set_profile_photo: declaredAnnotations("set_profile_photo"),
  remove_profile_photo: declaredAnnotations("remove_profile_photo"),
  export_account: declaredAnnotations("export_account"),
} satisfies Record<string, McpToolAnnotations>;

/**
 * Whether a call that failed because D1 was briefly unavailable can be sent again as it was: the
 * error came from a write that `retryD1Write` gave up on (which either did not apply, or is safe
 * to run again), or the operation reads only or repeats with no extra effect. Any other write
 * may have committed, so a second call could apply it twice; it stays an internal error.
 */
export function isSpoonjoyOperationRetryableAfterD1Error(name: string, error: unknown): boolean {
  if (!isD1Unavailable(error)) return false;
  if (error instanceof D1WriteUnavailableError) return true;
  const annotations: McpToolAnnotations | undefined = TOOL_ANNOTATIONS[name as keyof typeof TOOL_ANNOTATIONS];
  return Boolean(annotations && (annotations.readOnlyHint || annotations.idempotentHint));
}

export function listSpoonjoyApiOperations(): SpoonjoyMcpToolDescriptor[] {
  return tools.map(({ name, description, inputSchema, requiredScopes }) => {
    const annotations = TOOL_ANNOTATIONS[name as keyof typeof TOOL_ANNOTATIONS];
    return { name, title: annotations.title, description, inputSchema, requiredScopes, annotations };
  });
}

function missingScopes(tool: SpoonjoyApiOperation, granted: readonly string[]): string[] {
  if (tool.sufficientScope && granted.includes(tool.sufficientScope)) return [];
  return (tool.requiredScopes ?? []).filter((scope) => !granted.includes(scope));
}

/** The scopes a caller granted `granted` still needs to call the tool; none for a name that is no tool. */
export function missingToolScopes(name: string, granted: readonly string[]): string[] {
  return tools.filter((tool) => tool.name === name).flatMap((tool) => missingScopes(tool, granted));
}

function assertToolScopes(tool: SpoonjoyApiOperation, context: SpoonjoyApiContext) {
  if (!context.principal) return;
  const { scopes } = context.principal;
  const missing = missingScopes(tool, scopes);
  if (missing.length > 0) {
    throw new ApiAuthError(`Missing required scope: ${missing.join(" and ")}. Nothing was done. ${agentConnectionScopeFix(missing, scopes)}`, 403);
  }
}

function schemaObject(value: unknown): Record<string, unknown> | null {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function schemaHasType(schema: Record<string, unknown>, type: string): boolean {
  const schemaType = schema.type;
  return schemaType === type || (Array.isArray(schemaType) && schemaType.includes(type));
}

function assertNoUnknownArguments(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
): void {
  const objectSchema = schemaHasType(schema, "object") || schemaObject(schema.properties) !== null;
  if (objectSchema) {
    const objectValue = schemaObject(value);
    if (!objectValue) return;
    const properties = schemaObject(schema.properties) ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(objectValue)) {
        const topLevelOwnerEmail = path === "create_spoon" || path === "update_spoon" ||
          path === "list_spoons_for_recipe" || path === "list_spoons_by_chef" ||
          path === "delete_spoon" || path === "import_recipe_from_url" ||
          path === "fork_recipe";
        if (!(key in properties) && !(topLevelOwnerEmail && key === "ownerEmail")) {
          const allowed = Object.keys(properties);
          const fix = allowed.length > 0 ? `use only ${allowed.join(", ")}` : "leave it out";
          throw new ApiAuthError(`${path}.${key} is not allowed. Fix: ${fix}.`, 400);
        }
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      const childSchema = schemaObject(propertySchema);
      if (childSchema && Object.prototype.hasOwnProperty.call(objectValue, key)) {
        assertNoUnknownArguments(childSchema, objectValue[key], `${path}.${key}`);
      }
    }
    return;
  }

  if (schemaHasType(schema, "array") && Array.isArray(value)) {
    const itemSchema = schemaObject(schema.items);
    if (!itemSchema) return;
    value.forEach((item, index) => {
      assertNoUnknownArguments(itemSchema, item, `${path}[${index}]`);
    });
  }
}

export const __internal__ = {
  assertNoUnknownArguments,
};

export async function callSpoonjoyApiOperation(
  name: string,
  args: Record<string, unknown>,
  context: SpoonjoyApiContext
): Promise<unknown> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new SpoonjoyRefusal(`Unknown Spoonjoy operation: ${name}. Fix: call tools/list for the tool names.`, 404);
  assertToolScopes(tool, context);
  assertNoUnknownArguments(tool.inputSchema, args, name);
  return tool.handle(args, context);
}
