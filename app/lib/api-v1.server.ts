import { cookRecipeVisibilityDefault } from "~/lib/recipe-create.server";
import { authenticateUserByEmailOrUsername, lookupUserIdByEmailOrUsername } from "~/lib/auth.server";
import { recordAccountSignIn, touchLastSeen, type AccountActivityEnv } from "~/lib/account-activity.server";
import {
  recordSignInFailed,
  recordSignInSucceeded,
  type SignInClient,
  type SignInEventCapture,
  type SignInIdentifyCapture,
  type SignInOutcomeMethod,
} from "~/lib/sign-in-outcome.server";
import { listCookingNow } from "~/lib/cooking-now.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";
import {
  blockChef,
  hidesChef,
  hidesContent,
  loadRequestViewerHides,
  withoutHidden,
  type ViewerHides,
  createContentReport,
  listBlockedChefs,
  ModerationError,
  notifyModerators,
  unblockChef,
  type BlockedChef,
  type ModerationEnv,
} from "~/lib/moderation.server";
import { chefActivity, chefRef as chefActivityRef, type ChefRef } from "~/lib/chef-activity.server";
import { settleStuckCoverGenerations, stuckCoverStore } from "~/lib/recipe-cover-stuck.server";
import {
  DEFAULT_LIMIT as CHEF_GRAPH_DEFAULT_LIMIT,
  MAX_LIMIT as CHEF_GRAPH_MAX_LIMIT,
  listFellowChefs,
  listKitchenVisitors,
  type FellowChefRow,
} from "~/lib/fellow-chefs.server";
import { readChefProfileFromD1, readChefProfileWithPrisma } from "~/lib/chef-profile-reads.server";
import type { ApiCredential, ApiIdempotencyKey, NativePushDevice, Prisma, RecipeCover, RecipeSpoon } from "@prisma/client";
import { requestD1, type D1ReadDatabase } from "~/lib/d1-read.server";
import { loadApiRecipeFromD1, loadApiRecipeWithPrisma } from "~/lib/api-recipe-reads.server";
import { canRead, parseRecipeVisibility, readableRecipeWhere, RECIPE_VISIBILITY_INVALID, type RecipeViewer, type RecipeVisibility } from "~/domains/kitchen";
import { saveNewRecipeVisibility } from "~/domains/kitchen/index.server";
import {
  addPlanEntry,
  answerCalendarLinkOff,
  answerNewCalendarLink,
  movePlanEntry,
  PLAN_ENTRY_CREATE_FIELDS,
  PLAN_ENTRY_MOVE_FIELDS,
  PLAN_SHOPPING_FIELDS,
  readCalendarLink,
  readPlan,
  removePlanEntry,
  shopForPlan,
  syncPlan,
  type PlanApiCaller,
  type PlanApiResult,
} from "~/lib/api-v1-plan.server";
import {
  acceptHouseholdInvite,
  addHouseholdItem,
  addHouseholdList,
  changeHouseholdName,
  changeHouseholdRole,
  checkHouseholdItem,
  HOUSEHOLD_ACCEPT_FIELDS,
  HOUSEHOLD_CREATE_FIELDS,
  HOUSEHOLD_DELETE_FIELDS,
  HOUSEHOLD_INVITE_FIELDS,
  HOUSEHOLD_INVITE_PREVIEW_FIELDS,
  HOUSEHOLD_ITEM_CHECK_FIELDS,
  HOUSEHOLD_ITEM_FIELDS,
  HOUSEHOLD_LIST_DELETE_FIELDS,
  HOUSEHOLD_LIST_FIELDS,
  HOUSEHOLD_RENAME_FIELDS,
  HOUSEHOLD_ROLE_FIELDS,
  householdForPlan,
  householdNow,
  inviteToHousehold,
  previewHouseholdInvite,
  readHouseholdsInFull,
  removeHouseholdItem,
  removeHouseholdList,
  removeHouseholdMember,
  sharedListForPlanDays,
  startHousehold,
  turnOffHouseholdInvite,
  type HouseholdApiCaller,
} from "~/lib/api-v1-households.server";
import {
  addSmartCookbook,
  changeSmartCookbook,
  mergeIntoOrganizer,
  ORGANIZER_DELETE_FIELDS,
  ORGANIZER_MERGE_FIELDS,
  ORGANIZER_RENAME_FIELDS,
  readOrganizers,
  RECIPE_ORGANIZERS_FIELDS,
  removeOrganizer,
  removeSmartCookbook,
  renameOrganizer,
  setOrganizersOnRecipe,
  SMART_COOKBOOK_CREATE_FIELDS,
  SMART_COOKBOOK_UPDATE_FIELDS,
  type OrganizerCaller,
} from "~/lib/api-v1-organizers.server";
import { changeRecipeLayoutFrom, readRecipeLayout, RECIPE_LAYOUT_FIELDS } from "~/lib/api-v1-recipe-layout.server";
import { keepInSaved, readSaved, SAVED_RECIPE_FIELDS, takeOutOfSaved } from "~/lib/api-v1-saved-recipes.server";
import { appLaunchFrom, likeContainsSearch } from "~/domains/platform";
import { recipeViewerFor, type RecipeViewerSources } from "~/lib/recipe-viewer.server";
import { d1WriteBatch } from "~/lib/d1-write.server";
import { d1WriteOnceKey } from "~/lib/d1-write-once.server";
import { ownListForPlan } from "~/lib/shopping-list.server";
import { putShoppingListItemOnceOnD1, type D1ShoppingItemPut } from "~/lib/shopping-list-d1-actions.server";
import type { AppLoadContext } from "react-router";
import {
  ApiAuthError,
  authenticateApiRequest,
  createApiCredentialForPrincipal,
  expandCredentialScopes,
  normalizeCredentialScopes,
  resolvePersonalTokenExpiry,
  type ApiPrincipal,
} from "~/lib/api-auth.server";
import { profilePhotoStorage } from "~/lib/account-settings.server";
import {
  readNotificationPreferences,
  saveNotificationPreferences,
  setProfilePhoto,
  type NotificationPreferenceFlags,
} from "~/domains/households-and-identity";
import { saveAccountIdentity } from "~/lib/account-identity.server";
import { sampleApiEvent } from "~/lib/api-v1-event-sampling.server";
import { isValidEmail, normalizeEmail } from "~/lib/email";
import { normalizeUsername, usernameFormatError } from "~/lib/username";
import {
  captureEvent,
  captureException,
  captureIdentify,
  requestContentBytes,
  resolvePostHogServerConfig,
  safeHeaderHost,
  userAgentFamily,
} from "~/lib/analytics-server";
import {
  completeCommittedIdempotencyKey,
  completeIdempotencyKey,
  idempotencyCompletionFailureSummary,
  hashIdempotencyRequest,
  IDEMPOTENCY_RETRY_AFTER_SECONDS,
  IDEMPOTENCY_TTL_MS,
  idempotencyClientKey,
  releaseIdempotencyKeyForRetry,
  replayIdempotencyResponse,
  reserveIdempotencyKey,
} from "~/lib/api-idempotency.server";
import {
  isLateResendOperation,
  isLateResendSaved,
  keptForLateResend,
  LATE_RESEND_TTL_MS,
  type LateResendSaved,
} from "~/lib/late-resend.server";
import { D1_WRITE_RETRY_AFTER_SECONDS, isD1Unavailable } from "~/lib/d1-write-retry.server";
import {
  buildApiV1ConnectorOpenApiDocument,
  buildApiV1OpenApiDocument,
  buildApiV1SdkOpenApiDocument,
} from "~/lib/api-v1-openapi.server";
import { safeOAuthClientDisplayName } from "~/lib/oauth-client-metadata";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import {
  OAuthError,
  oauthAccessConnectionOwnership,
  OAUTH_CONNECTION_KEY_BATCH_SIZE,
  oauthRefreshConnectionOwnership,
  promoteLegacyOAuthIssuerForUser,
  promoteLegacyOAuthIssuerForUserOnD1,
  revokeConnectorGrantsByConnectionKeys,
  validateConnectorGrantConnectionKeys,
} from "~/lib/oauth-server.server";
import {
  normalizeSearchLimit,
  normalizeSearchScope,
  SEARCH_SCOPES,
  searchSpoonjoy,
  type SearchResult,
  type SearchScope,
} from "~/lib/search.server";
import {
  createNativeRecipe,
  deleteNativeRecipe,
  forkNativeRecipe,
  parseNativeRecipeCreateBody,
  parseNativeRecipeDeleteBody,
  parseNativeRecipeForkBody,
  parseNativeRecipePatchBody,
  updateNativeRecipe,
  type ApiV1RecipeWriteResult,
} from "~/lib/api-v1-recipe-writes.server";
import {
  createNativeRecipeStep,
  createNativeRecipeStepIngredient,
  deleteNativeRecipeStep,
  deleteNativeRecipeStepIngredient,
  parseNativeRecipeStepCreateBody,
  parseNativeRecipeStepDeleteBody,
  parseNativeRecipeStepIngredientCreateBody,
  parseNativeRecipeStepIngredientDeleteBody,
  parseNativeRecipeStepOutputUsesBody,
  parseNativeRecipeStepPatchBody,
  parseNativeRecipeStepReorderBody,
  reorderNativeRecipeStep,
  replaceNativeRecipeStepOutputUses,
  updateNativeRecipeStep,
  type ApiV1RecipeStepResult,
  type NativeRecipeStepCreateInput,
  type NativeRecipeStepIngredientInput,
  type NativeRecipeStepIngredientCreateInput,
} from "~/lib/api-v1-recipe-steps.server";
import { getAppleNativeAuthConfig, getVapidConfig, type OAuthEnv, type VapidEnv } from "~/lib/env.server";
import { getNativePushConfig, type NativePushEnv } from "~/lib/native-push.server";
import { nativePushTokenSecret, sealNativePushToken } from "~/lib/native-push-token.server";
import {
  handleNativeAppleSignIn,
  NativeAppleAuthError,
  verifyNativeAppleIdentityToken,
} from "~/lib/apple-native-auth.server";
import { claimPendingAppleLink } from "~/lib/pending-apple-link.server";
import { AccountDeletionError, deleteAccount } from "~/lib/account-deletion.server";
import { accountExportFileName, buildAccountExport } from "~/lib/account-export.server";
import { verifyAccountOwnerProof } from "~/lib/account-reauthentication.server";
import {
  handleNativePasswordSignIn,
  NativePasswordAuthError,
} from "~/lib/native-password-auth.server";
import type { NotificationDispatchDeps } from "~/lib/notification-dispatch.server";
import { fanoutFellowChefOriginCook } from "~/lib/notification-fanout.server";
import { notifyCookbookSaveOfMine, notifyForkOfMyRecipe, notifySpoonOnMyRecipe } from "~/lib/notification-triggers.server";
import { buildSourceSha, deploymentMetadataFromEnv } from "~/lib/build-info.server";
import { nativeConfigData } from "~/lib/native-kill-switches.server";
import {
  APP_ATTEST_CHALLENGE_MS,
  appProofReason,
  checkAppProof,
  createAppAttestChallenge,
  keepAppAttestKey,
  type AppProof,
} from "~/lib/app-attest.server";
import { spoonjoyAppAttestId, withAppProofAnswer } from "~/lib/app-proof.server";
import { DEFAULT_RETRY_AFTER_SECONDS, enforceAuthRateLimit, enforceRateLimit } from "~/lib/rate-limit.server";
import { getRequestDb } from "~/lib/route-platform.server";
import {
  nativeSyncDeletedKind,
  recordNativeSyncTombstone,
} from "~/lib/native-sync-invalidation.server";
import {
  addRecipeToCookbook,
  asCompatibleCookbookD1Database,
  deleteCookbookWithTombstone,
  removeRecipeFromCookbook,
} from "~/lib/cookbook-membership-compat.server";
import {
  API_V1_DISCOVERY_DATA,
  API_V1_ERROR_STATUS,
  API_V1_RESOURCES,
  API_V1_SCOPE_REQUIREMENTS,
  API_V1_TEMPORARILY_UNAVAILABLE_MESSAGE,
  type ApiV1ErrorCode,
} from "~/lib/api-v1-contract.server";
import {
  addShoppingListItem,
  asCompatibleD1Database,
  coalesceShoppingRecipeIngredients,
  shoppingListItemsRemoveStatements,
  createCompatibleShoppingListD1Batch,
  findCompatibleShoppingListItem,
  mergedShoppingItemQuantity,
  runCompatibleShoppingListBatch,
  type ShoppingListItemWritePlan,
} from "~/lib/shopping-list-mutations.server";
import {
  isSavedRecipeCutoverPendingError,
  PRODUCT_ACTIVATION_PENDING_CODE,
  PRODUCT_ACTIVATION_PENDING_MESSAGE,
} from "~/lib/saved-recipe-cutover.server";
import {
  deleteStoredImageWithCapture,
  detectImageMimeType,
  type DetectedImageMimeType,
  hasUploadedImageFile,
  imageUploadFormDataWithinLimit,
  RECIPE_IMAGE_TYPES,
  storeImage,
  validateImageFile,
  validateImageFileForStorage,
} from "~/lib/image-storage.server";
import { RequestBodyTooLargeError, readLimitedTextBody } from "~/lib/request-body-limit.server";
import {
  FOOD_IMAGE_SIZE_MESSAGE,
  FOOD_IMAGE_TYPE_MESSAGE,
  IMAGE_MAX_FILE_SIZE,
  PROFILE_IMAGE_TYPES,
} from "~/lib/recipe-image";
import { listUserPasskeys } from "~/lib/webauthn-route.server";
import {
  archiveRecipeCover,
  clearActiveRecipeCover,
  createCover,
  createCoverOnce,
  startRecipeCoverRegeneration,
  getRecipeCoverDisplay,
  getRecipeCoverProvenanceLabel,
  getScopedActiveCover,
  RECIPE_COVER_DISPLAY_SELECT,
  setActiveRecipeCover,
  type RecipeCoverVariant,
} from "~/lib/recipe-cover.server";
import {
  createSpoon,
  deleteSpoon,
  SpoonAuthError,
  SpoonNotFoundError,
  SpoonValidationError,
  updateSpoon,
  type UpdateSpoonPatch,
} from "~/lib/recipe-spoon.server";
import { activateSpoonCoverForDecision, SAVED_COVER_CHOICE_RESOURCE, type SpoonCoverChoice } from "~/lib/spoon-cover-activation.server";
import { afterUniqueRace, retryD1Write } from "~/lib/d1-write-retry.server";
import { decideSpoonCoverCreation } from "~/lib/spoon-cover-decision.server";
import { validateSpoonPhotoAssignment } from "~/lib/recipe-image-assignment.server";
import { resolveIngredientAffordance } from "~/lib/ingredient-affordances";
import {
  sanitizeRecipeCoverPromptAddition,
  scheduleRecipeCoverStylization,
  scheduleRecipePlaceholderGeneration,
  validateRecipeCoverImageSource,
  type RecipeCoverGenerationContext,
  type ScheduleRecipeCoverStylizationInput,
  type ScheduleRecipePlaceholderGenerationInput,
} from "~/lib/recipe-cover-service.server";
import { runAfterRecipeSave } from "~/lib/recipe-save-follow-up.server";
import {
  IMPORT_STOPPED_AFTER_MS,
  ImportRecipeError,
  importRecipeFromSource,
  type ImportRecipeDeps,
  type NativeRecipeImportCapture,
  type NativeRecipeImportSource,
} from "~/lib/recipe-import.server";
import type { PostHogServerEnv } from "~/lib/analytics-server";
import { retryD1Write as retryAccountD1Write } from "~/lib/d1-write-retry.server";
import { parseDateTime } from "~/lib/date-time";

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const MAX_JSON_BODY_BYTES = 16 * 1024;
const MAX_SHORT_TEXT_LENGTH = 160;
const MAX_IMPORT_TEXT_LENGTH = 12 * 1024;

export interface ApiV1ScopeRequirement {
  auth: "optional" | "bearer";
  scopes: readonly string[];
}

type ApiV1ScopeRule = ApiV1ScopeRequirement & {
  method: string;
  path: string;
};

const API_V1_SCOPE_RULES: readonly ApiV1ScopeRule[] = API_V1_SCOPE_REQUIREMENTS;
type ApiV1Db = Awaited<ReturnType<typeof getRequestDb>>;
type ApiV1WriteDb = ApiV1Db;

export interface ApiV1RouteArgs {
  request: Request;
  params: { "*": string };
  context: AppLoadContext;
}

type ApiV1CloudflareContext = ApiV1RouteArgs["context"]["cloudflare"];

interface ApiV1TelemetryMetadata {
  operation?: string;
  errorCode?: ApiV1ErrorCode;
  idempotencyOutcome?: "aborted" | "committed" | "conflict" | "in_progress" | "none" | "not_attempted" | "replayed";
  rateLimitScope?: "ip" | "skip" | "token";
}

type NativeTelemetryEventName =
  | "bootstrap_failed"
  | "bootstrap_offline"
  | "app_intent_completed"
  | "app_intent_failed"
  | "auth_flow_started"
  | "auth_flow_completed"
  | "auth_flow_failed"
  | "search_started"
  | "search_completed"
  | "search_failed"
  | "settings_refresh_failed"
  | "sync_failed"
  | "launch_completed";

const NATIVE_TELEMETRY_EVENTS = new Set<NativeTelemetryEventName>([
  "bootstrap_failed",
  "bootstrap_offline",
  "app_intent_completed",
  "app_intent_failed",
  "auth_flow_started",
  "auth_flow_completed",
  "auth_flow_failed",
  "search_started",
  "search_completed",
  "search_failed",
  "settings_refresh_failed",
  "sync_failed",
  "launch_completed",
]);

const NATIVE_DIAGNOSTIC_KINDS = new Set(["crash", "hang"]);
const NATIVE_DIAGNOSTIC_MAX_FRAMES = 24;
const NATIVE_INSTALL_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

const NATIVE_TELEMETRY_ENVIRONMENTS = new Set(["local", "preview", "production"]);
const NATIVE_TELEMETRY_PLATFORMS = new Set(["ios", "macos"]);
const NATIVE_TELEMETRY_SEARCH_SCOPES = new Set<string>(SEARCH_SCOPES);

export class ApiV1Error extends Error {
  code: ApiV1ErrorCode;
  status: number;
  details?: unknown;
  principal?: ApiPrincipal | null;
  /** What a refused sign-in's App Attest proof said, for the answer to carry. */
  appProof?: AppProof;

  constructor(code: ApiV1ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiV1Error";
    this.code = code;
    this.status = API_V1_ERROR_STATUS[code];
    this.details = details;
  }
}

function withApiV1ErrorPrincipal(error: ApiV1Error, principal: ApiPrincipal | null): ApiV1Error {
  error.principal = principal;
  return error;
}

export function requestIdFor(request: Request): string {
  const incoming = request.headers.get("X-Request-Id")?.trim();
  return incoming || `req_${crypto.randomUUID()}`;
}

export function apiV1Headers(requestId: string, json = true): Headers {
  const headers = new Headers({
    "X-Request-Id": requestId,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Request-Id, X-Client-Mutation-Id",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": "X-Request-Id, Retry-After",
  });
  if (json) {
    headers.set("Content-Type", "application/json; charset=utf-8");
  }
  return headers;
}

// Private answers depend on the caller's credentials, so they also name the headers that carry them:
// a cache that ignores no-store still keys them by credential. Errors use these headers too, so an
// error for a request with a token (an expired one, a chef that does not exist) is never shared.
function apiV1PrivateHeaders(requestId: string): Headers {
  const headers = apiV1Headers(requestId);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  headers.set("Vary", "Authorization, Cookie");
  return headers;
}

function apiV1SamePartyPrivateHeaders(requestId: string, json = true): Headers {
  const headers = new Headers({
    "X-Request-Id": requestId,
    "Cache-Control": "private, no-store",
    Pragma: "no-cache",
  });
  if (json) {
    headers.set("Content-Type", "application/json; charset=utf-8");
  }
  return headers;
}

export function apiV1Success(requestId: string, data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = apiV1Headers(requestId);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  }
  return Response.json({ ok: true, requestId, data }, {
    status,
    headers,
  });
}

function apiV1PrivateSuccess(requestId: string, data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = apiV1PrivateHeaders(requestId);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  }
  return Response.json({ ok: true, requestId, data }, { status, headers });
}

function apiV1SamePartyPrivateSuccess(
  requestId: string,
  data: unknown,
  status: number,
  extraHeaders: HeadersInit,
): Response {
  const headers = apiV1SamePartyPrivateHeaders(requestId);
  new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  return Response.json({ ok: true, requestId, data }, { status, headers });
}

/** Kill switches are the same for everyone; a minute's cache bounds how long a flip takes to reach a device. */
const NATIVE_CONFIG_CACHE_CONTROL = "public, max-age=60";

const TOKEN_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
} as const;

export function apiV1ErrorResponse(requestId: string, error: ApiV1Error): Response {
  const body: {
    ok: false;
    requestId: string;
    error: { code: ApiV1ErrorCode; message: string; status: number; details?: unknown };
  } = {
    ok: false,
    requestId,
    error: {
      code: error.code,
      message: error.message,
      status: error.status,
    },
  };
  if (error.details !== undefined) {
    body.error.details = error.details;
  }
  const headers = apiV1PrivateHeaders(requestId);
  if (
    error.code === "idempotency_in_progress" ||
    error.code === PRODUCT_ACTIVATION_PENDING_CODE ||
    error.code === "temporarily_unavailable"
  ) {
    headers.set("Retry-After", String(retryAfterSecondsFromError(error)));
  }
  if (
    error.code === "method_not_allowed" &&
    error.details &&
    typeof error.details === "object" &&
    !Array.isArray(error.details) &&
    typeof (error.details as { allow?: unknown }).allow === "string"
  ) {
    headers.set("Allow", (error.details as { allow: string }).allow);
  }
  return Response.json(body, {
    status: error.status,
    headers,
  });
}

function apiV1SamePartyErrorResponse(requestId: string, error: ApiV1Error): Response {
  const body: {
    ok: false;
    requestId: string;
    error: { code: ApiV1ErrorCode; message: string; status: number; details?: unknown };
  } = {
    ok: false,
    requestId,
    error: {
      code: error.code,
      message: error.message,
      status: error.status,
    },
  };
  if (error.details !== undefined) {
    body.error.details = error.details;
  }
  const headers = apiV1SamePartyPrivateHeaders(requestId);
  if (error.code === "rate_limited" || error.code === "temporarily_unavailable") {
    headers.set("Retry-After", String(retryAfterSecondsFromError(error)));
  }
  if (
    error.code === "method_not_allowed" &&
    error.details &&
    typeof error.details === "object" &&
    !Array.isArray(error.details) &&
    typeof (error.details as { allow?: unknown }).allow === "string"
  ) {
    headers.set("Allow", (error.details as { allow: string }).allow);
  }
  return Response.json(body, {
    status: error.status,
    headers,
  });
}

export function retryAfterSecondsFromError(error: ApiV1Error): number {
  if (
    error.details &&
    typeof error.details === "object" &&
    !Array.isArray(error.details) &&
    typeof (error.details as { retryAfterSeconds?: unknown }).retryAfterSeconds === "number" &&
    Number.isFinite((error.details as { retryAfterSeconds: number }).retryAfterSeconds) &&
    (error.details as { retryAfterSeconds: number }).retryAfterSeconds > 0
  ) {
    return Math.ceil((error.details as { retryAfterSeconds: number }).retryAfterSeconds);
  }
  return DEFAULT_RETRY_AFTER_SECONDS;
}

async function enforceApiV1RateLimit(
  args: ApiV1RouteArgs,
  requestId: string,
  options: { samePartyError: boolean },
): Promise<Response | null> {
  const env = args.context.cloudflare?.env;
  const rateLimit = await enforceRateLimit({
    authorization: args.request.headers.get("Authorization"),
    ip: args.request.headers.get("CF-Connecting-IP"),
    tokenLimiter: env?.API_TOKEN_RATE_LIMITER,
    ipLimiter: env?.API_IP_RATE_LIMITER,
  });
  if (rateLimit.allowed) return null;

  const response = (options.samePartyError ? apiV1SamePartyErrorResponse : apiV1ErrorResponse)(
    requestId,
    new ApiV1Error("rate_limited", "Too many requests. Try again later.", {
      retryAfterSeconds: rateLimit.retryAfterSeconds,
      scope: rateLimit.scope,
    }),
  );
  response.headers.set("Retry-After", String(rateLimit.retryAfterSeconds));
  return withApiV1Telemetry(response, {
    errorCode: "rate_limited",
    rateLimitScope: rateLimit.scope,
  });
}

export function apiV1WaitUntilFor(args: ApiV1RouteArgs): ((promise: Promise<unknown>) => void) | undefined {
  const ctx = apiV1CloudflareFor(args)?.ctx;
  return ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : undefined;
}

function apiV1CloudflareFor(args: ApiV1RouteArgs): ApiV1CloudflareContext | undefined {
  try {
    return args.context.cloudflare;
  } catch {
    return undefined;
  }
}

function cacheClassFor(response: Response): string {
  const cacheControl = (response.headers.get("Cache-Control") ?? "").toLowerCase();
  if (cacheControl.includes("no-store")) return "no_store";
  /* istanbul ignore next -- @preserve current private API responses also include no-store; this class remains for future cache policies. */
  if (cacheControl.includes("private")) return "private";
  if (cacheControl.includes("public")) return "public";
  return "none";
}

function apiV1RouteResource(method: string, path: string) {
  const normalizedMethod = method.toUpperCase();
  return API_V1_RESOURCES.find((resource) => (
    (resource.methods as readonly string[]).includes(normalizedMethod) &&
    pathTemplateMatches(resource.path, path)
  ));
}

function apiV1PathResource(path: string) {
  return API_V1_RESOURCES.find((resource) => pathTemplateMatches(resource.path, path));
}

function authModeForPrincipal(principal: ApiPrincipal | null): string {
  if (!principal) return "anonymous";
  if (principal.oauthClientId) return "oauth_bearer";
  return principal.source;
}

const API_V1_TELEMETRY = Symbol("apiV1Telemetry");

type ApiV1TelemetryResponse = Response & { [API_V1_TELEMETRY]?: ApiV1TelemetryMetadata };

function withApiV1Telemetry(response: Response, telemetry: ApiV1TelemetryMetadata): Response {
  Object.defineProperty(response, API_V1_TELEMETRY, {
    value: telemetry,
    configurable: true,
  });
  return response;
}

function responseTelemetry(response: Response): ApiV1TelemetryMetadata {
  return (response as ApiV1TelemetryResponse)[API_V1_TELEMETRY] ?? {};
}

function apiV1OperationFor(method: string, path: string): string | undefined {
  const resource = apiV1RouteResource(method, path);
  if (!resource) return undefined;

  switch (`${method.toUpperCase()} ${resource.name}`) {
    case "GET root":
      return "root.read";
    case "GET health":
      return "health.read";
    case "GET openapi":
      return "openapi.read";
    case "GET openapi-sdk":
      return "openapi.sdk.read";
    case "GET openapi-connector":
      return "openapi.connector.read";
    case "POST auth-apple-native":
      return "auth.apple.native.sign-in";
    case "POST auth-password-native":
      return "auth.password.native.sign-in";
    case "GET native-config":
      return "native.config.read";
    case "POST native-app-challenge":
      return "native.app-challenge.create";
    case "POST native-app-key":
      return "native.app-key.create";
    case "POST native-telemetry":
      return "native.telemetry.capture";
    case "GET search":
      return "search.read";
    case "GET recipes":
      return "recipes.list";
    case "POST recipe-import":
      return "recipes.import";
    case "GET recipe":
      return "recipes.get";
    case "POST recipe-create":
      return "recipes.create";
    case "PATCH recipe-write":
      return "recipes.update";
    case "DELETE recipe-write":
      return "recipes.delete";
    case "POST recipe-fork":
      return "recipes.fork";
    case "POST recipe-steps":
      return "recipes.steps.create";
    case "PATCH recipe-step":
      return "recipes.steps.update";
    case "DELETE recipe-step":
      return "recipes.steps.delete";
    case "POST recipe-step-reorder":
      return "recipes.steps.reorder";
    case "POST recipe-step-ingredients":
      return "recipes.steps.ingredients.create";
    case "DELETE recipe-step-ingredient":
      return "recipes.steps.ingredients.delete";
    case "PUT recipe-step-output-uses":
      return "recipes.steps.output-uses.replace";
    case "GET recipe-spoons":
      return "recipes.spoons.list";
    case "POST recipe-spoons-create":
      return "recipes.spoons.create";
    case "PATCH recipe-spoon":
      return "recipes.spoons.update";
    case "DELETE recipe-spoon":
      return "recipes.spoons.delete";
    case "POST recipe-image":
      return "recipes.image.upload";
    case "GET recipe-covers":
      return "recipes.covers.list";
    case "PATCH recipe-covers":
      return "recipes.covers.set-no-cover";
    case "PATCH recipe-cover":
      return "recipes.covers.activate";
    case "DELETE recipe-cover":
      return "recipes.covers.archive";
    case "POST recipe-cover-regenerate":
      return "recipes.covers.regenerate";
    case "POST recipe-cover-from-spoon":
      return "recipes.covers.from-spoon";
    case "GET cookbooks":
      return "cookbooks.list";
    case "POST cookbooks-create":
      return "cookbooks.create";
    case "GET cookbook":
      return "cookbooks.get";
    case "PATCH cookbook-mutate":
      return "cookbooks.update";
    case "DELETE cookbook-mutate":
      return "cookbooks.delete";
    case "POST cookbook-recipes":
      return "cookbooks.recipes.add";
    case "DELETE cookbook-recipes":
      return "cookbooks.recipes.remove";
    case "GET user":
      return "users.get";
    case "GET user-fellow-chefs":
      return "users.fellow-chefs.list";
    case "GET user-kitchen-visitors":
      return "users.kitchen-visitors.list";
    case "GET me":
      return "account.read";
    case "PATCH me":
      return "account.update";
    case "DELETE me":
      return "account.delete";
    case "GET me-export":
      return "account.export";
    case "POST me-photo":
      return "account.photo.upload";
    case "DELETE me-photo":
      return "account.photo.remove";
    case "GET me-chefs":
      return "account.chefs.read";
    case "GET cooking-now":
      return "cooking-now.read";
    case "POST reports":
      return "moderation.report.create";
    case "GET blocks":
      return "moderation.blocks.read";
    case "POST blocks":
      return "moderation.block.create";
    case "DELETE block":
      return "moderation.block.delete";
    case "GET me-notification-preferences":
      return "account.notification-preferences.read";
    case "PATCH me-notification-preferences":
      return "account.notification-preferences.update";
    case "POST me-apns-devices":
      return "account.apns.register";
    case "DELETE me-apns-device":
      return "account.apns.revoke";
    case "GET me-connections":
      return "account.connections.list";
    case "DELETE me-connection":
      return "account.connections.disconnect";
    case "GET shopping-list":
      return "shopping-list.read";
    case "GET shopping-list-sync":
      return "shopping-list.sync";
    case "POST shopping-list-items":
      return "shopping-list.items.create";
    case "PATCH shopping-list-item":
      return "shopping-list.items.check";
    case "DELETE shopping-list-item":
      return "shopping-list.items.delete";
    case "POST shopping-list-add-from-recipe":
      return "shopping-list.add-from-recipe";
    case "POST shopping-list-clear-completed":
      return "shopping-list.clear-completed";
    case "POST shopping-list-clear-all":
      return "shopping-list.clear-all";
    case "GET plan":
      return "plan.read";
    case "GET plan-sync":
      return "plan.sync";
    case "POST plan-entries":
      return "plan.entries.create";
    case "PATCH plan-entry":
      return "plan.entries.move";
    case "DELETE plan-entry":
      return "plan.entries.delete";
    case "POST plan-shopping-list":
      return "plan.shopping-list";
    case "GET plan-calendar-feed":
      return "plan.calendar-feed.read";
    case "POST plan-calendar-feed":
      return "plan.calendar-feed.create";
    case "DELETE plan-calendar-feed":
      return "plan.calendar-feed.delete";
    case "GET households":
      return "households.read";
    case "POST households":
      return "households.create";
    case "PATCH household":
      return "households.rename";
    case "PATCH household-member":
      return "households.set-role";
    case "DELETE household-member":
      return "households.remove-member";
    case "POST household-invites":
      return "households.invite";
    case "DELETE household-invite":
      return "households.revoke-invite";
    case "POST household-invite-preview":
      return "households.preview-invite";
    case "POST household-invite-accept":
      return "households.join";
    case "POST household-lists":
      return "household-lists.create";
    case "DELETE household-list":
      return "household-lists.delete";
    case "POST household-list-items":
      return "household-lists.add-item";
    case "PATCH household-list-item":
      return "household-lists.check-item";
    case "DELETE household-list-item":
      return "household-lists.remove-item";
    case "GET organizers":
      return "organizers.read";
    case "PATCH organizer":
      return "organizers.rename";
    case "DELETE organizer":
      return "organizers.delete";
    case "POST organizer-merge":
      return "organizers.merge";
    case "PUT recipe-organizers":
      return "organizers.set-on-recipe";
    case "POST smart-cookbooks":
      return "smart-cookbooks.create";
    case "PATCH smart-cookbook":
      return "smart-cookbooks.update";
    case "DELETE smart-cookbook":
      return "smart-cookbooks.delete";
    case "GET recipe-layout":
      return "recipe-layout.read";
    case "PATCH recipe-layout":
      return "recipe-layout.change";
    case "GET new-recipe-visibility":
      return "new-recipe-visibility.read";
    case "PATCH new-recipe-visibility":
      return "new-recipe-visibility.change";
    case "GET saved-recipes":
      return "saved-recipes.read";
    case "PUT saved-recipe":
      return "saved-recipes.save";
    case "DELETE saved-recipe":
      return "saved-recipes.remove";
    case "GET tokens":
      return "tokens.list";
    case "POST tokens":
      return "tokens.create";
    case "DELETE token":
      return "tokens.revoke";
    /* istanbul ignore next -- @preserve API_V1_RESOURCES only defines the method/resource combinations above. */
    default:
      return undefined;
  }
}

const IDEMPOTENT_ACCOUNT_OPERATIONS = new Set([
  "account.update",
  "account.photo.upload",
  "account.photo.remove",
  "account.notification-preferences.update",
  "account.apns.register",
  "account.apns.revoke",
]);

const IDEMPOTENT_HOUSEHOLD_OPERATIONS = new Set([
  "households.create",
  "households.rename",
  "households.set-role",
  "households.remove-member",
  "households.invite",
  "households.revoke-invite",
  "households.join",
  "household-lists.create",
  "household-lists.delete",
  "household-lists.add-item",
  "household-lists.check-item",
  "household-lists.remove-item",
]);

const IDEMPOTENT_KITCHEN_OPERATIONS = new Set([
  "organizers.rename",
  "organizers.delete",
  "organizers.merge",
  "organizers.set-on-recipe",
  "smart-cookbooks.create",
  "smart-cookbooks.update",
  "smart-cookbooks.delete",
  "saved-recipes.save",
  "saved-recipes.remove",
]);

function isIdempotentAccountOperation(operation: string): boolean {
  return IDEMPOTENT_ACCOUNT_OPERATIONS.has(operation);
}

function defaultIdempotencyOutcome(operation: string | undefined, errorCode: ApiV1ErrorCode | undefined) {
  if (!operation) return undefined;
  if (operation.startsWith("tokens.")) return "none";
  if (
    !operation.startsWith("shopping-list.items.") &&
    operation !== "shopping-list.add-from-recipe" &&
    operation !== "shopping-list.clear-completed" &&
    operation !== "shopping-list.clear-all" &&
    operation !== "recipes.import" &&
    operation !== "recipes.create" &&
    operation !== "recipes.update" &&
    operation !== "recipes.delete" &&
    operation !== "recipes.fork" &&
    !operation.startsWith("recipes.image.") &&
    !operation.startsWith("recipes.spoons.") &&
    !operation.startsWith("recipes.covers.") &&
    !operation.startsWith("cookbooks.") &&
    !operation.startsWith("plan.entries.") &&
    operation !== "plan.shopping-list" &&
    !IDEMPOTENT_HOUSEHOLD_OPERATIONS.has(operation) &&
    !IDEMPOTENT_KITCHEN_OPERATIONS.has(operation) &&
    !isIdempotentAccountOperation(operation)
  ) {
    return undefined;
  }
  if (errorCode === "idempotency_conflict") return "conflict";
  if (errorCode === "idempotency_in_progress") return "in_progress";
  if (errorCode === "invalid_json" || errorCode === "validation_error") return "not_attempted";
  /* istanbul ignore else -- @preserve successful idempotent mutations attach explicit replay/create metadata before telemetry observes them. */
  if (errorCode) return "aborted";
  /* istanbul ignore next -- @preserve successful idempotent mutations attach explicit replay/create metadata before telemetry observes them. */
  return undefined;
}

function observeApiV1Response(
  args: ApiV1RouteArgs,
  input: {
    requestId: string;
    path: string;
    response: Response;
    startedAt: number;
    principal?: ApiPrincipal | null;
    telemetry?: ApiV1TelemetryMetadata;
  },
): Response {
  const cloudflare = apiV1CloudflareFor(args);
  const env = cloudflare?.env;
  const ctx = cloudflare?.ctx;
  const waitUntil = ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : undefined;
  if (!env || !waitUntil) return input.response;
  const lastSeen = input.principal ? touchLastSeen(env as AccountActivityEnv, input.principal.id) : null;
  if (lastSeen) waitUntil(lastSeen);

  const postHogConfig = resolvePostHogServerConfig(env);
  if (!postHogConfig.enabled) return input.response;

  const resource = apiV1RouteResource(args.request.method, input.path);
  const routeResource = resource ?? apiV1PathResource(input.path);
  const principal = input.principal ?? null;
  const responseMetadata = responseTelemetry(input.response);
  const operation = input.telemetry?.operation ?? responseMetadata.operation ?? apiV1OperationFor(args.request.method, input.path);
  const errorCode = input.telemetry?.errorCode ?? responseMetadata.errorCode;
  const idempotencyOutcome = input.telemetry?.idempotencyOutcome
    ?? responseMetadata.idempotencyOutcome
    ?? defaultIdempotencyOutcome(operation, errorCode);
  const rateLimitScope = input.telemetry?.rateLimitScope ?? responseMetadata.rateLimitScope;
  const latencyMs = Math.max(0, Date.now() - input.startedAt);
  const sample = sampleApiEvent(
    { method: args.request.method, status: input.response.status, errorCode, latencyMs },
    env,
  );
  if (!sample.send) return input.response;
  waitUntil(
    captureEvent(postHogConfig, {
      event: "spoonjoy.api_v1.request",
      distinctId: principal?.id ?? "anon",
      properties: {
        route_template: routeResource?.path ?? "/api/v1/{unknown}",
        resource: routeResource?.name ?? "unknown",
        method: args.request.method,
        status: input.response.status,
        request_id: input.requestId,
        operation,
        error_code: errorCode,
        auth_mode: authModeForPrincipal(principal),
        principal_id: principal?.id,
        credential_id: principal?.credentialId,
        oauth_client_id: principal?.oauthClientId || undefined,
        oauth_resource: principal?.oauthClientId ? (principal.oauthResource ?? null) : undefined,
        scopes: principal?.scopes,
        request_bytes: requestContentBytes(args.request),
        privacy_class: principal ? "authenticated" : routeResource?.auth === "bearer" ? "private" : "public",
        cache_class: cacheClassFor(input.response),
        origin_host: safeHeaderHost(args.request.headers.get("Origin")),
        referrer_host: safeHeaderHost(args.request.headers.get("Referer")),
        user_agent_family: userAgentFamily(args.request.headers.get("User-Agent")),
        idempotency_outcome: idempotencyOutcome,
        rate_limit_scope: rateLimitScope,
        latency_ms: latencyMs,
        sample_rate: sample.sampleRate,
        sample_reason: sample.reason,
      },
    }),
  );

  return input.response;
}

function normalizeApiV1Path(path: string): string {
  return path.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean).join("/");
}

function pathTemplateMatches(template: string, path: string): boolean {
  const templateSegments = normalizeApiV1Path(template).split("/").filter(Boolean);
  const pathSegments = normalizeApiV1Path(path).split("/").filter(Boolean);
  if (templateSegments.length !== pathSegments.length) return false;
  return templateSegments.every((segment, index) => {
    if (segment.startsWith("{") && segment.endsWith("}")) return pathSegments[index].length > 0;
    return segment === pathSegments[index];
  });
}

export function resolveApiV1ScopeRequirement(method: string, path: string): ApiV1ScopeRequirement | null {
  const normalizedPath = normalizeApiV1Path(path);
  const normalizedMethod = method.toUpperCase();
  const rule = API_V1_SCOPE_RULES.find((candidate) => (
    candidate.method === normalizedMethod && pathTemplateMatches(candidate.path, normalizedPath)
  ));
  return rule ? { auth: rule.auth, scopes: [...rule.scopes] } : null;
}

function isKnownApiV1Path(path: string): boolean {
  return API_V1_RESOURCES.some((resource) => pathTemplateMatches(resource.path, path));
}

function allowedApiV1Methods(path: string): string | null {
  const methods = API_V1_RESOURCES
    .filter((candidate) => pathTemplateMatches(candidate.path, path))
    .flatMap((resource) => [...resource.methods]);
  return methods.length > 0 ? Array.from(new Set(methods)).join(", ") : null;
}

export async function parseApiV1JsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.includes("application/json")) return {};

  // Read through the limit so a body with no Content-Length is cut off as soon as it passes it,
  // instead of being buffered whole first.
  let text: string;
  try {
    text = await readLimitedTextBody(request, MAX_JSON_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      throw new ApiV1Error("validation_error", `JSON body must be at most ${MAX_JSON_BODY_BYTES} bytes`);
    }
    throw error;
  }
  if (!text.trim()) return {};

  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    throw new ApiV1Error("invalid_json", "Invalid JSON body");
  }

  throw new ApiV1Error("validation_error", "JSON body must be an object");
}

export function normalizeApiV1AuthError(error: ApiAuthError): ApiV1Error {
  if (error.status === 401 && error.message === "Invalid API token") {
    return new ApiV1Error("invalid_token", error.message);
  }
  if (error.status === 400) {
    return new ApiV1Error("validation_error", error.message);
  }
  if (error.status === 403) {
    return new ApiV1Error("insufficient_scope", error.message);
  }
  return new ApiV1Error("authentication_required", error.message);
}

async function optionalPrincipal(args: ApiV1RouteArgs): Promise<ApiPrincipal | null> {
  const db = await getRequestDb(args.context);
  try {
    return await authenticateApiRequest(db, args.request, args.context.cloudflare?.env ?? null, {
      waitUntil: apiV1WaitUntilFor(args),
    });
  } catch (error) {
    if (error instanceof ApiAuthError) {
      throw normalizeApiV1AuthError(error);
    }
    throw error;
  }
}

function principalSummary(principal: ApiPrincipal | null) {
  if (!principal) return null;
  return {
    id: principal.id,
    username: principal.username,
    source: principal.source,
  };
}

function principalHasScope(principal: ApiPrincipal | null, scope: string) {
  if (!principal) return true;
  if (principal.scopes.includes(scope)) return true;
  return principal.scopes.includes("public:read") && (scope === "recipes:read" || scope === "cookbooks:read");
}

function canSelfRevokeCredential(principal: ApiPrincipal | null, method: string, path: string, scope: string) {
  return (
    scope === "tokens:write" &&
    method === "DELETE" &&
    path.startsWith("tokens/") &&
    principal?.source === "bearer" &&
    principal.credentialId === path.slice("tokens/".length)
  );
}

async function authorizeApiV1Route(args: ApiV1RouteArgs, path: string): Promise<ApiPrincipal | null> {
  const requirement = resolveApiV1ScopeRequirement(args.request.method, path);
  if (!requirement) {
    throw new ApiV1Error("not_found", `Unknown Spoonjoy API v1 endpoint: /api/v1/${path}`);
  }

  const principal = await optionalPrincipal(args);
  if (principal?.oauthResource) {
    throw withApiV1ErrorPrincipal(
      new ApiV1Error("insufficient_scope", "This OAuth access token is bound to a different protected resource"),
      principal,
    );
  }
  if (requirement.auth === "bearer" && !principal) {
    throw new ApiV1Error("authentication_required", "Authentication required");
  }
  for (const scope of requirement.scopes) {
    if (!principalHasScope(principal, scope) && !canSelfRevokeCredential(principal, args.request.method, path, scope)) {
      throw withApiV1ErrorPrincipal(new ApiV1Error("insufficient_scope", `Missing required scope: ${scope}`), principal);
    }
  }
  return principal;
}

function parseListLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw.trim() === "") return DEFAULT_LIST_LIMIT;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new ApiV1Error("validation_error", "limit must be an integer between 1 and 50");
  }
  return limit;
}

function parseShoppingSyncLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw.trim() === "") return DEFAULT_LIST_LIMIT;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new ApiV1Error("validation_error", "limit must be an integer between 1 and 50");
  }
  return limit;
}

function parseSearchLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw.trim() === "") return normalizeSearchLimit(null);
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new ApiV1Error("validation_error", "limit must be an integer between 1 and 50");
  }
  return normalizeSearchLimit(limit);
}

type ListCursor = { createdAt: Date; id: string; raw: string };

function listCursorFor(row: Pick<RecipeSummaryRow, "createdAt" | "id">): string {
  return `v1.${base64UrlEncodeText(JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id }))}`;
}

function parseListCursor(url: URL): ListCursor | null {
  const raw = url.searchParams.get("cursor");
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("v1.")) {
    throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy list cursor");
  }
  try {
    const parsed = JSON.parse(base64UrlDecodeText(trimmed.slice(3))) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { createdAt?: unknown }).createdAt === "string" &&
      typeof (parsed as { id?: unknown }).id === "string"
    ) {
      const createdAt = new Date((parsed as { createdAt: string }).createdAt);
      if (!Number.isNaN(createdAt.getTime()) && createdAt.toISOString() === (parsed as { createdAt: string }).createdAt) {
        return { createdAt, id: (parsed as { id: string }).id, raw: trimmed };
      }
    }
  } catch {
    throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy list cursor");
  }
  throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy list cursor");
}

function listCursorWhere(cursor: ListCursor | null) {
  if (!cursor) return {};
  return {
    OR: [
      { createdAt: { gt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { gt: cursor.id } },
    ],
  };
}

type SpoonListCursor = { cookedAt: Date; id: string; raw: string };

function spoonListCursorFor(row: Pick<RecipeSpoon, "cookedAt" | "id">): string {
  return `v1.${base64UrlEncodeText(JSON.stringify({ cookedAt: row.cookedAt.toISOString(), id: row.id }))}`;
}

function parseSpoonListCursor(url: URL): SpoonListCursor | null {
  const raw = url.searchParams.get("cursor");
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("v1.")) {
    throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy spoon list cursor");
  }
  try {
    const parsed = JSON.parse(base64UrlDecodeText(trimmed.slice(3))) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { cookedAt?: unknown }).cookedAt === "string" &&
      typeof (parsed as { id?: unknown }).id === "string"
    ) {
      const cookedAt = new Date((parsed as { cookedAt: string }).cookedAt);
      if (!Number.isNaN(cookedAt.getTime()) && cookedAt.toISOString() === (parsed as { cookedAt: string }).cookedAt) {
        return { cookedAt, id: (parsed as { id: string }).id, raw: trimmed };
      }
    }
  } catch {
    throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy spoon list cursor");
  }
  throw new ApiV1Error("invalid_cursor", "cursor must be a Spoonjoy spoon list cursor");
}

function spoonListCursorWhere(cursor: SpoonListCursor | null): Prisma.RecipeSpoonWhereInput {
  if (!cursor) return {};
  return {
    OR: [
      { cookedAt: { lt: cursor.cookedAt } },
      { cookedAt: cursor.cookedAt, id: { lt: cursor.id } },
    ],
  };
}

function publicOrigin(args: ApiV1RouteArgs): string {
  const configured = args.context.cloudflare?.env?.SPOONJOY_BASE_URL;
  return new URL(configured || args.request.url).origin;
}

function publicContentOrigin(args: ApiV1RouteArgs): string {
  const configured = args.context.cloudflare?.env?.SPOONJOY_BASE_URL;
  return new URL(configured || "https://spoonjoy.app").origin;
}

function nativeSyncEnvironment(args: ApiV1RouteArgs): "local" | "preview" | "production" {
  const env = args.context.cloudflare?.env as ({
    NODE_ENV?: unknown;
    SPOONJOY_ALLOW_INSECURE_LOCAL_SESSIONS?: unknown;
    SPOONJOY_NATIVE_ENVIRONMENT?: unknown;
    SPOONJOY_BASE_URL?: string;
  } | undefined);
  const configured = env?.SPOONJOY_NATIVE_ENVIRONMENT;
  if (configured === "local" || configured === "preview" || configured === "production") {
    return configured;
  }

  const configuredBaseUrl = env?.SPOONJOY_BASE_URL;
  if (isLocalhostUrl(configuredBaseUrl)) {
    return "local";
  }

  const requestUrl = new URL(args.request.url);
  if (
    !isProductionEnv(env?.NODE_ENV) &&
    configuredBaseUrl === undefined &&
    isLocalhostHostname(requestUrl.hostname)
  ) {
    return "local";
  }

  if (isEnabledEnvFlag(env?.SPOONJOY_ALLOW_INSECURE_LOCAL_SESSIONS) && isLocalhostHostname(requestUrl.hostname)) {
    return "local";
  }

  const host = normalizedHost(new URL(configuredBaseUrl || args.request.url).hostname);
  if (host === "spoonjoy.app" || host === "www.spoonjoy.app") {
    return "production";
  }
  return "preview";
}

function normalizedHost(hostname: string): string {
  const lowercased = hostname.toLowerCase();
  return lowercased.startsWith("[") && lowercased.endsWith("]") ? lowercased.slice(1, -1) : lowercased;
}

function isLocalhostHostname(hostname: string): boolean {
  const host = normalizedHost(hostname);
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1";
}

function isLocalhostUrl(value: string | undefined): boolean {
  return Boolean(value && URL.canParse(value) && isLocalhostHostname(new URL(value).hostname));
}

function isEnabledEnvFlag(value: unknown): boolean {
  return typeof value === "string" && /^(1|true|yes)$/i.test(value.trim());
}

function isProductionEnv(value: unknown): boolean {
  return value === "production" || process.env.NODE_ENV === "production";
}

function canonicalUrl(origin: string, href: string): string {
  return new URL(href, origin).toString();
}

function publicCacheHeaders() {
  return {
    "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    "Vary": "Authorization, Cookie",
    "Access-Control-Expose-Headers": "X-Request-Id, Cache-Control",
  };
}

function authenticatedPublicCacheHeaders() {
  return {
    "Cache-Control": "private, no-store",
    "Vary": "Authorization, Cookie",
    "Access-Control-Expose-Headers": "X-Request-Id, Cache-Control",
  };
}

function publicAssetUrl(origin: string, value: string | null): string | null {
  if (!value || value.startsWith("data:")) return null;
  try {
    return new URL(value, origin).toString();
  } catch {
    return null;
  }
}

const API_V1_SPOON_CHEF_SELECT = { id: true, username: true, photoUrl: true } as const;

function canReadPrivateSearch(principal: ApiPrincipal | null): principal is ApiPrincipal {
  return Boolean(principal && principalHasScope(principal, "shopping_list:read"));
}

function viewerIdForSearchScope(scope: SearchScope, principal: ApiPrincipal | null): string | null {
  if (scope === "shopping-list") {
    if (!principal) {
      throw new ApiV1Error("authentication_required", "Authentication required");
    }
    if (!canReadPrivateSearch(principal)) {
      throw withApiV1ErrorPrincipal(
        new ApiV1Error("insufficient_scope", "Missing required scope: shopping_list:read"),
        principal,
      );
    }
    return principal.id;
  }

  return canReadPrivateSearch(principal) ? principal.id : null;
}

function searchResultPayload(result: SearchResult, origin: string) {
  return {
    type: result.type,
    id: result.id,
    ownerId: result.ownerId,
    ownerUsername: result.ownerUsername,
    title: result.title,
    subtitle: result.subtitle,
    snippet: result.snippet,
    href: result.href,
    canonicalUrl: canonicalUrl(origin, result.href),
    imageUrl: publicAssetUrl(origin, result.imageUrl),
    score: result.score,
    metadata: result.metadata,
  };
}

async function handleSearch(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null) {
  const db = await getRequestDb(args.context);
  const url = new URL(args.request.url);
  const origin = publicContentOrigin(args);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const scope = normalizeSearchScope(url.searchParams.get("scope"));
  const limit = parseSearchLimit(url);
  const viewerId = viewerIdForSearchScope(scope, principal);
  const results = await searchSpoonjoy(db, {
    query,
    scope,
    viewerId,
    readerId: principal?.id ?? null,
    hideFor: principal?.id ?? null,
    limit,
  });

  return apiV1Success(requestId, {
    query,
    scope,
    limit,
    isAuthenticated: Boolean(principal),
    results: results.map((result) => searchResultPayload(result, origin)),
  }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

type ApiV1SpoonWithChef = Prisma.RecipeSpoonGetPayload<{
  include: { chef: { select: typeof API_V1_SPOON_CHEF_SELECT } };
}>;

function spoonPayload(spoon: ApiV1SpoonWithChef, origin: string) {
  return {
    id: spoon.id,
    chefId: spoon.chefId,
    recipeId: spoon.recipeId,
    cookedAt: spoon.cookedAt.toISOString(),
    photoUrl: publicAssetUrl(origin, spoon.photoUrl),
    note: spoon.note,
    nextTime: spoon.nextTime,
    deletedAt: spoon.deletedAt?.toISOString() ?? null,
    createdAt: spoon.createdAt.toISOString(),
    updatedAt: spoon.updatedAt.toISOString(),
    chef: {
      ...spoon.chef,
      photoUrl: publicAssetUrl(origin, spoon.chef.photoUrl),
    },
  };
}

type SourceRecipeRow = {
  id: string;
  title: string;
  deletedAt: Date | null;
  visibility: string;
  chef: { id: string; username: string };
} | null;

// The reader canRead and the readable-recipe queries take: the principal and the cooks who share a household with them.
function apiReader(principal: ApiPrincipal | null, sources: RecipeViewerSources): Promise<RecipeViewer> {
  return recipeViewerFor(principal?.id, sources);
}

// A fork whose source the reader may not read shows no source, as on its web page.
function withReadableSource<T extends { sourceRecipe: SourceRecipeRow }>(recipe: T, viewer: RecipeViewer): T {
  const source = recipe.sourceRecipe;
  if (!source || canRead(viewer, { chefId: source.chef.id, visibility: source.visibility })) return recipe;
  return { ...recipe, sourceRecipe: null };
}

function withReadableSources<T extends { recipes: Array<{ recipe: { sourceRecipe: SourceRecipeRow } }> }>(cookbook: T, viewer: RecipeViewer): T {
  return { ...cookbook, recipes: cookbook.recipes.map((entry) => ({ ...entry, recipe: withReadableSource(entry.recipe, viewer) })) };
}

function sourceHost(sourceUrl: string | null): string | null {
  if (!sourceUrl) return null;
  try {
    return new URL(sourceUrl).hostname || null;
  } catch {
    return null;
  }
}

function recipeAttribution(recipe: {
  title: string;
  chef: { username: string };
  href: string;
  sourceUrl: string | null;
  sourceRecipe: SourceRecipeRow;
}, origin: string) {
  const sourceRecipeHref = recipe.sourceRecipe ? `/recipes/${recipe.sourceRecipe.id}` : null;
  const sourceRecipeDeleted = Boolean(recipe.sourceRecipe?.deletedAt);
  return {
    creditText: `${recipe.title} by ${recipe.chef.username} on Spoonjoy`,
    canonicalUrl: canonicalUrl(origin, recipe.href),
    sourceUrl: recipe.sourceUrl,
    sourceHost: sourceHost(recipe.sourceUrl),
    sourceRecipe: recipe.sourceRecipe ? {
      id: recipe.sourceRecipe.id,
      title: sourceRecipeDeleted ? null : recipe.sourceRecipe.title,
      chef: sourceRecipeDeleted ? null : {
        id: recipe.sourceRecipe.chef.id,
        username: recipe.sourceRecipe.chef.username,
      },
      href: sourceRecipeDeleted ? null : sourceRecipeHref,
      canonicalUrl: sourceRecipeDeleted ? null : canonicalUrl(origin, sourceRecipeHref!),
      deleted: sourceRecipeDeleted,
    } : null,
  };
}

type RecipeSummaryRow = {
  id: string;
  title: string;
  description: string | null;
  servings: string | null;
  chef: { id: string; username: string };
  sourceUrl: string | null;
  sourceRecipe: SourceRecipeRow;
  createdAt: Date;
  updatedAt: Date;
  coverImageUrl: string | null;
  coverProvenanceLabel: string | null;
  coverSourceType: string | null;
  coverVariant: RecipeCoverVariant | null;
};

type RecipeCoverFieldsInput = {
  id: string;
  title: string;
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  coverMode: string | null;
  activeCover: RecipeCover | null;
};

function emptyRecipeCoverApiFields() {
  return {
    coverImageUrl: null,
    coverProvenanceLabel: null,
    coverSourceType: null,
    coverVariant: null,
  };
}

function recipeCoverApiFields(recipe: RecipeCoverFieldsInput, origin: string) {
  const activeCover = getScopedActiveCover(recipe);
  const coverDisplay = getRecipeCoverDisplay(recipe, activeCover ? [activeCover] : []);
  if (!coverDisplay) return emptyRecipeCoverApiFields();

  const coverImageUrl = publicAssetUrl(origin, coverDisplay.displayUrl);
  if (!coverImageUrl) {
    return emptyRecipeCoverApiFields();
  }
  return {
    coverImageUrl,
    coverProvenanceLabel: coverDisplay.provenanceLabel,
    coverSourceType: coverDisplay.sourceType,
    coverVariant: coverDisplay.activeVariant,
  };
}

function recipeSummary(recipe: RecipeSummaryRow, origin: string) {
  const href = `/recipes/${recipe.id}`;
  return {
    id: recipe.id,
    title: recipe.title,
    description: recipe.description,
    servings: recipe.servings,
    chef: { id: recipe.chef.id, username: recipe.chef.username },
    coverImageUrl: recipe.coverImageUrl,
    coverProvenanceLabel: recipe.coverProvenanceLabel,
    coverSourceType: recipe.coverSourceType,
    coverVariant: recipe.coverVariant,
    href,
    canonicalUrl: canonicalUrl(origin, href),
    attribution: recipeAttribution({ ...recipe, href }, origin),
    createdAt: recipe.createdAt.toISOString(),
    updatedAt: recipe.updatedAt.toISOString(),
  };
}

function recipeDetail(recipe: RecipeRow, origin: string) {
  return {
    ...recipeSummary({ ...recipe, ...recipeCoverApiFields(recipe, origin) }, origin),
    // A stored value that isn't a level is read as private everywhere (canRead), so it is shown as private too.
    visibility: parseRecipeVisibility(recipe.visibility) ?? "private",
    steps: [...recipe.steps]
      .sort((a, b) => a.stepNum - b.stepNum)
      .map((step) => ({
        id: step.id,
        stepNum: step.stepNum,
        stepTitle: step.stepTitle,
        description: step.description,
        duration: step.duration,
        // In the order the chef added them, as the recipe page lists them (the reader returns them so).
        ingredients: step.ingredients.map((ingredient) => ({
          id: ingredient.id,
          name: ingredient.ingredientRef.name,
          quantity: ingredient.quantity,
          unit: ingredient.unit.name,
        })),
        usingSteps: [...step.usingSteps]
          .sort((a, b) => a.outputStepNum - b.outputStepNum)
          .map((use) => ({
            id: use.id,
            inputStepNum: use.inputStepNum,
            outputStepNum: use.outputStepNum,
            outputOfStep: {
              stepNum: use.outputOfStep.stepNum,
              stepTitle: use.outputOfStep.stepTitle,
            },
          })),
      })),
    cookbooks: recipe.cookbooks.map((entry) => ({
      id: entry.cookbook.id,
      title: entry.cookbook.title,
      href: `/cookbooks/${entry.cookbook.id}`,
      canonicalUrl: canonicalUrl(origin, `/cookbooks/${entry.cookbook.id}`),
    })),
  };
}

type RecipeCoverOwnerRow = {
  id: string;
  title: string;
  description: string | null;
  chefId: string;
  activeCoverId: string | null;
  activeCoverVariant: string | null;
  coverMode: string;
};

type RecipeForApiV1SpoonCoverRow = RecipeCoverOwnerRow & {
  updatedAt: Date;
  activeCover: {
    id: string;
    recipeId: string;
    imageUrl: string | null;
    stylizedImageUrl: string | null;
    sourceType: string;
    status: string;
    archivedAt: Date | null;
  } | null;
};

function preferredCoverVariant(cover: Pick<RecipeCover, "imageUrl" | "stylizedImageUrl">): RecipeCoverVariant | null {
  if (cover.stylizedImageUrl) return "stylized";
  if (cover.imageUrl) return "image";
  return null;
}

function coverURLForVariant(cover: Pick<RecipeCover, "imageUrl" | "stylizedImageUrl">, variant: RecipeCoverVariant): string | null {
  return variant === "stylized" ? cover.stylizedImageUrl : cover.imageUrl;
}

function fullCoverPayload(
  cover: RecipeCover,
  recipe: Pick<RecipeCoverOwnerRow, "activeCoverId" | "activeCoverVariant">,
  origin: string,
) {
  const activeVariant = recipe.activeCoverId === cover.id &&
    (recipe.activeCoverVariant === "image" || recipe.activeCoverVariant === "stylized")
    ? recipe.activeCoverVariant
    : null;
  const displayVariant = activeVariant ?? preferredCoverVariant(cover);
  const displayUrl = displayVariant ? publicAssetUrl(origin, coverURLForVariant(cover, displayVariant)) : null;
  return {
    id: cover.id,
    recipeId: cover.recipeId,
    status: cover.status,
    sourceType: cover.sourceType,
    imageUrl: publicAssetUrl(origin, cover.imageUrl),
    stylizedImageUrl: publicAssetUrl(origin, cover.stylizedImageUrl),
    displayUrl,
    activeVariant,
    provenanceLabel: displayVariant ? getRecipeCoverProvenanceLabel(cover.sourceType, displayVariant) : null,
    sourceSpoonId: cover.sourceSpoonId,
    createdById: cover.createdById,
    archivedAt: cover.archivedAt?.toISOString() ?? null,
    generationStatus: cover.generationStatus,
    failureReason: cover.failureReason,
    sourceImageUrl: publicAssetUrl(origin, cover.sourceImageUrl),
    createdAt: cover.createdAt.toISOString(),
  };
}

async function loadOwnedCoverRecipe(db: ApiV1Db, principal: ApiPrincipal, recipeId: string): Promise<RecipeCoverOwnerRow> {
  const recipe = await db.recipe.findFirst({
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
  if (!recipe) {
    throw new ApiV1Error("not_found", "Recipe not found", { resource: "recipe", recipeId });
  }
  if (recipe.chefId !== principal.id) {
    throw new ApiV1Error("insufficient_scope", "Only the recipe owner can manage covers", { resource: "recipe", recipeId });
  }
  return recipe;
}

// Pass the reader to answer a recipe they may not read as not found. Reloads after a write the
// reader already passed this check for leave it out.
async function loadActiveRecipeForSpoons(db: ApiV1Db, recipeId: string, reader?: { viewer: RecipeViewer }): Promise<RecipeForApiV1SpoonCoverRow> {
  const recipe = await db.recipe.findFirst({
    where: { id: recipeId, deletedAt: null, ...(reader ? readableRecipeWhere(reader.viewer) : {}) },
    select: {
      id: true,
      title: true,
      description: true,
      chefId: true,
      activeCoverId: true,
      activeCoverVariant: true,
      coverMode: true,
      updatedAt: true,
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
  if (!recipe) {
    throw new ApiV1Error("not_found", "Recipe not found", { resource: "recipe", recipeId });
  }
  return recipe;
}

async function loadSpoonInRecipe(db: ApiV1Db, recipeId: string, spoonId: string): Promise<ApiV1SpoonWithChef> {
  const spoon = await db.recipeSpoon.findFirst({
    where: { id: spoonId, recipeId, deletedAt: null },
    include: { chef: { select: API_V1_SPOON_CHEF_SELECT } },
  });
  if (!spoon) {
    throw new ApiV1Error("not_found", "Spoon not found", { resource: "recipe_spoon", spoonId, recipeId });
  }
  return spoon;
}

export function mapSpoonDomainErrorForApiV1(error: unknown, spoonId?: string): ApiV1Error {
  if (error instanceof SpoonValidationError) {
    return new ApiV1Error("validation_error", error.message);
  }
  if (error instanceof SpoonAuthError) {
    return new ApiV1Error("insufficient_scope", error.message);
  }
  if (error instanceof SpoonNotFoundError) {
    return new ApiV1Error("not_found", "Spoon not found", { resource: "recipe_spoon", spoonId });
  }
  throw error;
}

function parseCoverOffset(url: URL): number {
  const raw = url.searchParams.get("offset");
  if (raw === null || raw.trim() === "") return 0;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new ApiV1Error("validation_error", "offset must be an integer greater than or equal to 0");
  }
  return offset;
}

function requiredCoverVariant(value: unknown): RecipeCoverVariant {
  if (value === "image" || value === "stylized") return value;
  throw new ApiV1Error("validation_error", "variant must be image or stylized");
}

function optionalCoverVariant(value: unknown): RecipeCoverVariant | null {
  if (value === undefined || value === null || value === "") return null;
  return requiredCoverVariant(value);
}

function optionalPromptAddition(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiV1Error("validation_error", "promptAddition must be a string", { field: "promptAddition" });
  }
  return sanitizeRecipeCoverPromptAddition(value);
}

function normalizeRecipeCoverImageUrl(value: unknown, origin: string): string {
  const raw = nonblankString(value, "imageUrl", 2048);
  let pathname = raw;

  if (URL.canParse(raw)) {
    const parsed = new URL(raw);
    const expectedOrigin = new URL(origin);
    if (parsed.protocol !== expectedOrigin.protocol || normalizedHost(parsed.hostname) !== normalizedHost(expectedOrigin.hostname)) {
      throw new ApiV1Error("validation_error", "imageUrl must be a Spoonjoy uploaded image URL", { field: "imageUrl" });
    }
    if (parsed.search || parsed.hash) {
      throw new ApiV1Error("validation_error", "imageUrl must not include query parameters or fragments", { field: "imageUrl" });
    }
    pathname = parsed.pathname;
  }

  if (!pathname.startsWith("/photos/")) {
    throw new ApiV1Error("validation_error", "imageUrl must be a Spoonjoy uploaded image URL", { field: "imageUrl" });
  }

  const key = pathname.slice("/photos/".length);
  let decoded: string;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    throw new ApiV1Error("validation_error", "imageUrl must be a clean Spoonjoy uploaded image URL", { field: "imageUrl" });
  }
  if (
    decoded !== key ||
    decoded.includes("\\") ||
    decoded.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new ApiV1Error("validation_error", "imageUrl must be a clean Spoonjoy uploaded image URL", { field: "imageUrl" });
  }

  return pathname;
}

function coverMutationError(error: unknown, coverId: string): ApiV1Error {
  // The database being briefly unavailable is not the client's mistake; it passes through.
  if (isD1Unavailable(error)) throw error;
  const message = error instanceof Error ? error.message : "The cover change threw a value that is not an Error";
  if (/cover was not found/i.test(message)) {
    return new ApiV1Error("not_found", "Cover not found", { resource: "recipe_cover", coverId });
  }
  return new ApiV1Error("validation_error", message);
}

async function activeFullCoverPayload(db: ApiV1Db, recipe: RecipeCoverOwnerRow, origin: string, d1: D1ReadDatabase | null) {
  if (!recipe.activeCoverId) return null;
  const [cover] = await settleStuckCoverGenerations(stuckCoverStore(db, d1), recipe.id, [await db.recipeCover.findFirst({
    where: { id: recipe.activeCoverId, recipeId: recipe.id },
  })]);
  return cover ? fullCoverPayload(cover, recipe, origin) : null;
}

function coverGenerationContext(args: ApiV1RouteArgs, db: ApiV1Db): RecipeCoverGenerationContext {
  const cf = apiV1CloudflareFor(args);
  return {
    db,
    bucket: cf?.env?.PHOTOS,
    env: (cf?.env ?? null) as RecipeCoverGenerationContext["env"],
    waitUntil: apiV1WaitUntilFor(args),
    imageGenRunner: (args.context as { imageGenRunner?: RecipeCoverGenerationContext["imageGenRunner"] }).imageGenRunner,
  };
}

async function validateApiV1SpoonPhotoUrl(args: ApiV1RouteArgs, principal: ApiPrincipal, photoUrl: string) {
  const cf = apiV1CloudflareFor(args);
  try {
    await validateSpoonPhotoAssignment({
      photoUrl,
      ownerId: principal.id,
      bucket: cf?.env?.PHOTOS,
      allowLocalImageFallback: false,
      allowExternal: false,
    });
  } catch (error) {
    if (error instanceof ApiAuthError) {
      if (error.status === 400) {
        throw new ApiV1Error("validation_error", error.message);
      }
      throw new ApiV1Error("internal_error", error.message);
    }
    throw error;
  }
}

async function validateApiV1RecipeCoverImageUrl(args: ApiV1RouteArgs, principal: ApiPrincipal, imageUrl: string) {
  const cf = apiV1CloudflareFor(args);
  try {
    await validateRecipeCoverImageSource({
      imageUrl,
      ownerId: principal.id,
      bucket: cf?.env?.PHOTOS,
      allowLocalImageFallback: false,
    });
  } catch (error) {
    if (error instanceof ApiAuthError) {
      if (error.status === 400) {
        throw new ApiV1Error("validation_error", error.message);
      }
      throw new ApiV1Error("internal_error", error.message);
    }
    throw error;
  }
}

async function validateApiV1SpoonPhotoUrlForWrite(input: {
  args: ApiV1RouteArgs;
  principal: ApiPrincipal;
  photoUrl: string | null;
}) {
  if (!input.photoUrl) return;
  await validateApiV1SpoonPhotoUrl(input.args, input.principal, input.photoUrl);
}

type ApiRecipeCoverStylizationInput = ScheduleRecipeCoverStylizationInput & { db: ApiV1Db };
type ApiRecipePlaceholderGenerationInput = ScheduleRecipePlaceholderGenerationInput & { db: ApiV1Db };

async function queueApiRecipeCoverStylization(
  args: ApiV1RouteArgs,
  input: ApiRecipeCoverStylizationInput,
) {
  await scheduleRecipeCoverStylization(coverGenerationContext(args, input.db), input, {
    scheduling: "waitUntil",
    defer: true,
  });
}

async function queueApiRecipePlaceholderGeneration(
  args: ApiV1RouteArgs,
  input: ApiRecipePlaceholderGenerationInput,
) {
  await scheduleRecipePlaceholderGeneration(coverGenerationContext(args, input.db), input, {
    scheduling: "waitUntil",
    defer: true,
  });
}

type RecipeRow = NonNullable<Awaited<ReturnType<typeof loadRecipeById>>>;
type CookbookRow = NonNullable<Awaited<ReturnType<typeof loadCookbookById>>>;

async function loadRecipeById(db: Awaited<ReturnType<typeof getRequestDb>>, id: string) {
  return loadApiRecipeWithPrisma(db, id);
}

const RECIPE_SUMMARY_SELECT = {
  id: true,
  title: true,
  description: true,
  servings: true,
  sourceUrl: true,
  activeCoverId: true,
  activeCoverVariant: true,
  coverMode: true,
  createdAt: true,
  updatedAt: true,
  chef: { select: { id: true, username: true } },
  sourceRecipe: {
    select: {
      id: true,
      title: true,
      deletedAt: true,
      visibility: true,
      chef: { select: { id: true, username: true } },
    },
  },
  activeCover: { select: RECIPE_COVER_DISPLAY_SELECT },
} satisfies Prisma.RecipeSelect;

async function handleRecipeList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null) {
  const db = await getRequestDb(args.context);
  const url = new URL(args.request.url);
  const origin = publicContentOrigin(args);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const limit = parseListLimit(url);
  const cursor = parseListCursor(url);
  const cursorWhere = listCursorWhere(cursor);
  // D1 refuses a LIKE over 50 bytes, so a long query searches by its start and is checked in full below.
  const search = likeContainsSearch(query);
  const queryWhere = query
    ? {
        OR: [
          { title: { contains: search.pattern } },
          { description: { contains: search.pattern } },
        ],
      }
    : {};
  const reader = await apiReader(principal, { db });
  const found = await db.recipe.findMany({
    where: {
      deletedAt: null,
      AND: [cursorWhere, queryWhere, readableRecipeWhere(reader)],
    },
    select: RECIPE_SUMMARY_SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: search.narrowed ? undefined : limit + 1,
  });
  const recipes = search.narrowed
    ? found.filter((recipe) => search.matches(recipe.title, recipe.description)).slice(0, limit + 1)
    : found;
  const page = recipes.slice(0, limit);
  const hasMore = recipes.length > limit;
  const nextCursor = hasMore && page.length > 0 ? listCursorFor(page[page.length - 1]!) : null;
  const hides = await apiViewerHides(args, principal);

  return apiV1Success(requestId, {
    query: query || null,
    limit,
    cursor: cursor?.raw ?? null,
    nextCursor,
    hasMore,
    recipes: withoutHidden(hides, page, (recipe) => ({ type: "recipe", id: recipe.id, chefId: recipe.chef.id }))
      .map((recipe) => withReadableSource(recipe, reader))
      .map((recipe) => recipeSummary({ ...recipe, ...recipeCoverApiFields(recipe, origin) }, origin)),
  }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

async function handleRecipeDetail(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null, id: string) {
  const origin = publicContentOrigin(args);
  // One D1 batch where the binding exists, instead of Prisma's query per relation level.
  const d1 = requestD1(args.context);
  const db = d1 ? null : await getRequestDb(args.context);
  const [recipe, viewer] = await Promise.all([
    d1 ? loadApiRecipeFromD1(d1, id) : loadRecipeById(db!, id),
    apiReader(principal, { d1, db }),
  ]);
  if (
    !recipe
    || !canRead(viewer, { chefId: recipe.chef.id, visibility: recipe.visibility })
    || hidesContent(await apiViewerHides(args, principal), "recipe", recipe.id, recipe.chef.id)
  ) {
    throw new ApiV1Error("not_found", "Recipe not found");
  }

  return apiV1Success(requestId, { recipe: recipeDetail(withReadableSource(recipe, viewer), origin) }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

function objectBody(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiV1Error("validation_error", `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function importText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiV1Error("validation_error", `${field} must be a nonblank string`);
  }
  if (value.length > MAX_IMPORT_TEXT_LENGTH) {
    throw new ApiV1Error("validation_error", `${field} must be at most ${MAX_IMPORT_TEXT_LENGTH} characters`);
  }
  return value;
}

function optionalImportSourceUrl(value: unknown): string | null {
  return optionalNullableString(value, "source.url", 2048);
}

function parseRecipeImportCapture(value: unknown): NativeRecipeImportCapture | null {
  if (value === undefined || value === null) return null;
  const capture = objectBody(value, "source.capture");
  assertKnownFields(capture, ["source", "assetIdentifier"]);
  const source = nonblankString(capture.source, "source.capture.source", 64);
  if (source !== "camera" && source !== "photo-library") {
    throw new ApiV1Error("validation_error", "source.capture.source must be camera or photo-library");
  }
  return {
    source,
    assetIdentifier: optionalNullableString(capture.assetIdentifier, "source.capture.assetIdentifier", 512),
  };
}

function parseRecipeImportSource(value: unknown): NativeRecipeImportSource {
  const source = objectBody(value, "source");
  assertKnownFields(source, ["type", "url", "text", "jsonLd", "capture"]);
  const type = nonblankString(source.type, "source.type", 32);
  switch (type) {
    case "url":
      return { type, url: nonblankString(source.url, "source.url", 2048) };
    case "video-url":
      return { type, url: nonblankString(source.url, "source.url", 2048) };
    case "text":
      return {
        type,
        text: importText(source.text, "source.text"),
        sourceUrl: optionalImportSourceUrl(source.url),
        capture: parseRecipeImportCapture(source.capture),
      };
    case "json-ld":
      if (!hasOwnField(source, "jsonLd") || source.jsonLd === null || source.jsonLd === undefined) {
        throw new ApiV1Error("validation_error", "source.jsonLd is required");
      }
      return {
        type,
        jsonLd: source.jsonLd,
        sourceUrl: optionalImportSourceUrl(source.url),
      };
    default:
      throw new ApiV1Error("validation_error", "source.type must be url, video-url, text, or json-ld");
  }
}

function recipeImportProvidersConfigured(args: ApiV1RouteArgs): boolean {
  return Boolean(apiV1CloudflareFor(args)?.env?.OPENAI_API_KEY?.trim());
}

function providerSecretImportData(clientMutationId: string) {
  return {
    recipe: null,
    importCode: "provider_secret_required",
    blockers: [{
      capability: "ProviderSecret",
      provider: "openai",
      resource: "recipe-import",
    }],
    mutation: { clientMutationId, replayed: false },
  };
}

function mapRecipeImportErrorForApiV1(error: ImportRecipeError): ApiV1Error {
  if (error.code === "rate-limited") {
    return new ApiV1Error("rate_limited", error.message, {
      importCode: error.code,
      upstreamStatus: error.status,
    });
  }
  if (error.status === 504) {
    return new ApiV1Error("upstream_timeout", error.message, {
      importCode: error.code,
      upstreamStatus: error.status,
    });
  }
  if (error.status >= 500) {
    return new ApiV1Error("upstream_error", error.message, {
      importCode: error.code,
      upstreamStatus: error.status,
    });
  }
  return new ApiV1Error("validation_error", error.message, {
    importCode: error.code,
    upstreamStatus: error.status,
  });
}

async function recipeImportMutationData(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    recipeId: string | null;
    clientMutationId: string;
    confidence: string | null;
    source: string | null;
    existingRecipeId: string | null;
    coverPending: boolean;
  },
) {
  const origin = publicContentOrigin(args);
  const recipe = input.recipeId ? await loadRecipeById(input.db, input.recipeId) : null;
  return {
    recipe: recipe ? recipeDetail(recipe, origin) : null,
    importCode: null,
    blockers: [],
    confidence: input.confidence,
    source: input.source,
    existingRecipeId: input.existingRecipeId,
    coverPending: input.coverPending,
    mutation: { clientMutationId: input.clientMutationId, replayed: false },
  };
}

async function recoverRecipeImport(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    principal: ApiPrincipal;
    clientMutationId: string;
    record: ApiIdempotencyKey;
  },
) {
  const recipe = await input.db.recipe.findFirst({
    where: {
      id: input.record.id,
      chefId: input.principal.id,
      deletedAt: null,
    },
    select: { id: true },
  });
  if (!recipe) return null;
  return {
    status: 201,
    data: await recipeImportMutationData(args, {
      db: input.db,
      recipeId: recipe.id,
      clientMutationId: input.clientMutationId,
      confidence: null,
      source: null,
      existingRecipeId: null,
      coverPending: false,
    }),
  };
}

async function handleRecipeImport(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "source", "dryRun"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const source = parseRecipeImportSource(body.source);
  const dryRun = optionalBoolean(body.dryRun, "dryRun");

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.import", async (db, reservation) => {
    if (!recipeImportProvidersConfigured(args)) {
      return {
        status: 200,
        data: providerSecretImportData(clientMutationId),
      };
    }

    try {
      const cloudflare = apiV1CloudflareFor(args)!;
      const rawEnv = cloudflare.env!;
      const env = rawEnv as NonNullable<ImportRecipeDeps["env"]>;
      const deps: ImportRecipeDeps = {
        db,
        env,
        bucket: (rawEnv as { PHOTOS?: R2Bucket }).PHOTOS,
        waitUntil: apiV1WaitUntilFor(args),
        imageGenRunner: (args.context as { imageGenRunner?: ImportRecipeDeps["imageGenRunner"] }).imageGenRunner,
        logger: console,
      };
      const importOptions = dryRun
        ? { chefId: principal.id, source, dryRun }
        : { chefId: principal.id, source, recipeId: reservation.id };
      const result = await importRecipeFromSource(importOptions, deps);
      return {
        status: result.recipeId ? 201 : 200,
        data: await recipeImportMutationData(args, {
          db,
          recipeId: result.recipeId,
          clientMutationId,
          confidence: result.confidence,
          source: result.source,
          existingRecipeId: result.existingRecipeId,
          coverPending: result.coverPending,
        }),
      };
    } catch (error) {
      if (error instanceof ImportRecipeError) {
        throw mapRecipeImportErrorForApiV1(error);
      }
      throw error;
    }
  }, {
    stoppedAfterMs: IMPORT_STOPPED_AFTER_MS,
    deleteReservationOnWriteError: false,
    hasRecoverableWrite: async (db, record) => Boolean(await db.recipe.findFirst({
      where: {
        id: record.id,
        chefId: principal.id,
        deletedAt: null,
      },
      select: { id: true },
    })),
    recoverInFlight: async (db, record) => recoverRecipeImport(args, {
      db,
      principal,
      clientMutationId,
      record,
    }),
  });
}

async function handleRecipeSpoonList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null, recipeId: string) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const url = new URL(args.request.url);
  const limit = parseListLimit(url);
  const cursor = parseSpoonListCursor(url);
  await loadActiveRecipeForSpoons(db, recipeId, { viewer: await apiReader(principal, { db }) });
  const spoons = await db.recipeSpoon.findMany({
    where: {
      recipeId,
      deletedAt: null,
      AND: [spoonListCursorWhere(cursor)],
    },
    orderBy: [{ cookedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: { chef: { select: API_V1_SPOON_CHEF_SELECT } },
  });
  const page = spoons.slice(0, limit);
  const hasMore = spoons.length > limit;
  const nextCursor = hasMore && page.length > 0 ? spoonListCursorFor(page[page.length - 1]!) : null;
  const hides = await apiViewerHides(args, principal);

  return apiV1Success(requestId, {
    limit,
    cursor: cursor?.raw ?? null,
    nextCursor,
    hasMore,
    spoons: withoutHidden(hides, page, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chefId })).map((spoon) => spoonPayload(spoon, origin)),
  }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

type SpoonCoverData = {
  activeCover: Awaited<ReturnType<typeof activeFullCoverPayload>>;
  previousActiveCover: Awaited<ReturnType<typeof activeFullCoverPayload>>;
  createdCover: ReturnType<typeof fullCoverPayload> | null;
  generationStatus: string | null;
};

/**
 * Makes a cook's photo the recipe's cover: makes the cover, makes it active, then asks for its drawing. `unfinished` is
 * the cover an earlier try of the same request made without getting that far; it is finished instead of made again.
 * `firstTry` says no earlier try can have seen the recipe before this one did.
 */
async function maybeCreateSpoonCover(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    origin: string;
    principal: ApiPrincipal;
    recipe: RecipeForApiV1SpoonCoverRow;
    spoon: RecipeSpoon;
    isOriginCook: boolean;
    useAsRecipeCover: boolean;
    reservation: ApiIdempotencyKey;
    firstTry: boolean;
    unfinished: RecipeCover | null;
  },
): Promise<SpoonCoverData> {
  const photoUrl = input.unfinished?.imageUrl ?? input.spoon.photoUrl;
  if (!photoUrl) {
    return {
      activeCover: await activeFullCoverPayload(input.db, input.recipe, input.origin, requestD1(args.context)),
      previousActiveCover: null,
      createdCover: null,
      generationStatus: null,
    };
  }
  const decision = decideSpoonCoverCreation({
    recipe: input.recipe,
    userId: input.principal.id,
    isOriginCook: input.isOriginCook,
    hasPhoto: true,
    useAsRecipeCover: input.useAsRecipeCover,
  });
  if (!decision.shouldCreateCover && !input.unfinished) {
    return {
      activeCover: await activeFullCoverPayload(input.db, input.recipe, input.origin, requestD1(args.context)),
      previousActiveCover: null,
      createdCover: null,
      generationStatus: null,
    };
  }

  const previousActiveCover = await activeFullCoverPayload(input.db, input.recipe, input.origin, requestD1(args.context));
  // The cover takes the cook's id, so when two tries of one request both get here only one makes it. The other finds it,
  // and finishes it if it still needs finishing.
  const cover = input.unfinished ?? await createCover(input.db, {
    id: input.spoon.id,
    recipeId: input.recipe.id,
    imageUrl: photoUrl,
    sourceType: "spoon",
    sourceSpoonId: input.spoon.id,
    status: "processing",
    createdById: input.principal.id,
    sourceImageUrl: photoUrl,
    generationStatus: "processing",
  }).catch((error: unknown) => {
    if (isPrismaErrorCode(error, "P2002")) return null;
    throw error;
  });
  if (!cover) return await spoonCoverData(args, { ...input, firstTry: false });
  // The first try makes its cover active. A later one does so only if the recipe's cover choice is still the one the first
  // try found, or nobody has made one (auto-seed), and the write itself checks that. Otherwise the cook's newer choice
  // stays, and the photo is still drawn. This reads the first try's choice only now, because loading the active cover
  // above can settle it, which moves the saved choice along.
  let activated = false;
  if (decision.shouldCreateCover && input.recipe.activeCoverId !== cover.id) {
    activated = await activateSpoonCoverForDecision(input.db, {
      recipeId: input.recipe.id,
      coverId: cover.id,
      decision,
      previousActiveCoverId: input.recipe.activeCoverId,
      onlyFrom: input.firstTry && !input.unfinished ? undefined : await savedCoverChoice(input.db, input.reservation, input.recipe.id),
    });
  }
  if (await claimCoverDrawing(input.db, input.reservation, cover.id)) {
    if (input.unfinished) {
      // The stuck-drawing check times a drawing from here, instead of from when the cover was made. The drawing is asked
      // for even if this fails.
      await Promise.allSettled([startRecipeCoverRegeneration(input.db, cover, {
        createdById: input.principal.id,
        rawPhotoUrl: photoUrl,
        promptAddition: null,
      })]);
    }
    await queueApiRecipeCoverStylization(args, {
      db: input.db,
      userId: input.principal.id,
      recipeId: input.recipe.id,
      coverId: cover.id,
      rawPhotoUrl: photoUrl,
      recipeTitle: input.recipe.title,
      sourceType: "spoon",
      activateWhenReady: false,
      suppressAutoActivation: false,
    });
  }

  const nextRecipe = await loadActiveRecipeForSpoons(input.db, input.recipe.id);
  const createdCover = await input.db.recipeCover.findFirstOrThrow({ where: { id: cover.id, recipeId: input.recipe.id } });
  return {
    activeCover: await activeFullCoverPayload(input.db, nextRecipe, input.origin, requestD1(args.context)),
    previousActiveCover: activated ? previousActiveCover : null,
    createdCover: fullCoverPayload(createdCover, nextRecipe, input.origin),
    generationStatus: createdCover.generationStatus,
  };
}

async function isRecoveredOriginCook(db: ApiV1Db, recipe: { id: string; chefId: string }, spoon: RecipeSpoon, principal: ApiPrincipal) {
  if (recipe.chefId !== principal.id || spoon.chefId !== principal.id || spoon.recipeId !== recipe.id) return false;
  const earlierSpoon = await db.recipeSpoon.findFirst({
    where: {
      id: { not: spoon.id },
      chefId: principal.id,
      recipeId: recipe.id,
      deletedAt: null,
      createdAt: { lte: spoon.createdAt },
    },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return !earlierSpoon;
}

/** The answer about a cook's cover: the one it already has, finished first if an earlier try left it half made, or a new one. */
async function spoonCoverData(
  args: ApiV1RouteArgs,
  input: Omit<Parameters<typeof maybeCreateSpoonCover>[1], "unfinished">,
): Promise<SpoonCoverData> {
  const { db, origin, spoon } = input;
  const covers = await db.recipeCover.findMany({
    where: { recipeId: input.recipe.id, sourceSpoonId: spoon.id },
    orderBy: { createdAt: "desc" },
  });
  // The cover this request makes has the cook's id. Any other was made from the cook later, or before covers took that id.
  const own = covers.find((cover) => cover.id === spoon.id);
  // A cover the cook archived or had drawn again since is theirs now, so it is left as it is.
  if (own && !own.archivedAt && !own.generationStartedAt &&
    !(await writeFinished(db, input.reservation, WRITE_FINISHED_RESOURCE.recipeCover, own.id))) {
    return await maybeCreateSpoonCover(args, { ...input, unfinished: own });
  }
  const existingCover = own ?? covers[0];
  if (!existingCover) return await maybeCreateSpoonCover(args, { ...input, unfinished: null });
  const nextRecipe = await loadActiveRecipeForSpoons(db, input.recipe.id);
  return {
    activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
    previousActiveCover: null,
    createdCover: fullCoverPayload(existingCover, nextRecipe, origin),
    generationStatus: existingCover.generationStatus,
  };
}

/** Sends a notification after a write, in the background when the host allows it. */
async function sendApiV1Notification(args: ApiV1RouteArgs, send: (deps: NotificationDispatchDeps) => Promise<unknown>) {
  try {
    const env = args.context.cloudflare?.env ?? {};
    const waitUntil = apiV1WaitUntilFor(args);
    const task = send({
      vapid: getVapidConfig(env as VapidEnv),
      nativePush: getNativePushConfig(env as NativePushEnv),
      waitUntil,
      postHogConfig: resolvePostHogServerConfig(env),
    });
    if (waitUntil) waitUntil(task);
    else await task;
  } catch {
    // VAPID is optional in local/dev environments; missing push config must not break the write.
  }
}

/** Tells the recipe's chef about a cook, and fellow chefs about a chef's first cook of their own recipe. */
async function notifyApiV1Cook(
  args: ApiV1RouteArgs,
  input: { db: ApiV1Db; principal: ApiPrincipal; recipe: { id: string; title: string }; spoonId: string; isOriginCook: boolean },
) {
  const { db, principal, recipe, spoonId } = input;
  await sendApiV1Notification(args, (deps) =>
    notifySpoonOnMyRecipe(db, { recipeId: recipe.id, spoonerId: principal.id, spoonId }, deps));
  if (!input.isOriginCook) return;
  await sendApiV1Notification(args, (deps) => fanoutFellowChefOriginCook(db, {
    spoonerId: principal.id,
    recipeId: recipe.id,
    recipeTitle: recipe.title,
    spoonerUsername: principal.username,
  }, deps));
}

async function recipeSpoonCreateData(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    principal: ApiPrincipal;
    recipeId: string;
    spoonId: string;
    clientMutationId: string;
    isOriginCook: boolean;
    useAsRecipeCover: boolean;
    reservation: ApiIdempotencyKey;
    firstTry: boolean;
  },
) {
  const origin = publicContentOrigin(args);
  const recipe = await loadActiveRecipeForSpoons(input.db, input.recipeId, { viewer: await apiReader(input.principal, { db: input.db }) });
  const spoon = await input.db.recipeSpoon.findFirstOrThrow({
    where: { id: input.spoonId, recipeId: input.recipeId },
    include: { chef: { select: API_V1_SPOON_CHEF_SELECT } },
  });
  const coverData = await spoonCoverData(args, {
    db: input.db,
    origin,
    principal: input.principal,
    recipe,
    spoon,
    isOriginCook: input.isOriginCook,
    useAsRecipeCover: input.useAsRecipeCover,
    reservation: input.reservation,
    firstTry: input.firstTry,
  });
  // Also reached when a cook is recovered, because the first try may have stopped before notifying.
  await notifyApiV1Cook(args, { ...input, recipe });
  return {
    spoon: spoonPayload(spoon, origin),
    isOriginCook: input.isOriginCook,
    ...coverData,
    mutation: { clientMutationId: input.clientMutationId, replayed: false },
  };
}

async function recoverRecipeSpoonCreate(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    principal: ApiPrincipal;
    recipeId: string;
    clientMutationId: string;
    useAsRecipeCover: boolean;
    record: ApiIdempotencyKey;
  },
) {
  const spoon = await input.db.recipeSpoon.findFirst({
    where: {
      id: input.record.id,
      chefId: input.principal.id,
      recipeId: input.recipeId,
      deletedAt: null,
    },
  });
  if (!spoon) return null;
  const recipe = await loadActiveRecipeForSpoons(input.db, input.recipeId, { viewer: await apiReader(input.principal, { db: input.db }) });
  return {
    status: 201,
    data: await recipeSpoonCreateData(args, {
      db: input.db,
      principal: input.principal,
      recipeId: input.recipeId,
      spoonId: spoon.id,
      clientMutationId: input.clientMutationId,
      isOriginCook: await isRecoveredOriginCook(input.db, recipe, spoon, input.principal),
      useAsRecipeCover: input.useAsRecipeCover,
      reservation: input.record,
      firstTry: false,
    }),
  };
}

function recipeSpoonCreateRecoveryOptions(
  args: ApiV1RouteArgs,
  input: { principal: ApiPrincipal; recipeId: string; clientMutationId: string; useAsRecipeCover: boolean },
): ApiV1IdempotentMutationOptions {
  return {
    deleteReservationOnWriteError: false,
    hasRecoverableWrite: async (db, record) => Boolean(await db.recipeSpoon.findFirst({
      where: {
        id: record.id,
        chefId: input.principal.id,
        recipeId: input.recipeId,
      },
      select: { id: true },
    })),
    recoverInFlight: async (db, record) => recoverRecipeSpoonCreate(args, {
      db,
      principal: input.principal,
      recipeId: input.recipeId,
      clientMutationId: input.clientMutationId,
      useAsRecipeCover: input.useAsRecipeCover,
      record,
    }),
  };
}

async function handleRecipeSpoonCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  if ((args.request.headers.get("Content-Type") ?? "").includes("multipart/form-data")) {
    return await handleRecipeSpoonCreateWithPhoto(args, requestId, principal, recipeId);
  }
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "note", "nextTime", "cookedAt", "photoUrl", "useAsRecipeCover"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const note = optionalNullableString(body.note, "note");
  const nextTime = optionalNullableString(body.nextTime, "nextTime");
  const cookedAt = optionalIsoDate(body.cookedAt, "cookedAt");
  const photoUrl = optionalNullableString(body.photoUrl, "photoUrl", 2048);
  const useAsRecipeCover = optionalBoolean(body.useAsRecipeCover, "useAsRecipeCover");
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.spoons.create", async (db, reservation) => {
    const recipe = await loadActiveRecipeForSpoons(db, recipeId, { viewer: await apiReader(principal, { db }) });
    const firstTry = useAsRecipeCover && await saveCoverChoice(db, reservation, recipe);
    let created: Awaited<ReturnType<typeof createSpoon>>;
    try {
      created = await createSpoon(db, {
        id: reservation.id,
        chefId: principal.id,
        recipeId,
        note,
        nextTime,
        cookedAt,
        photoUrl,
      });
    } catch (error) {
      throw mapSpoonDomainErrorForApiV1(error);
    }
    return {
      status: 201,
      data: await recipeSpoonCreateData(args, {
        db,
        principal,
        recipeId,
        spoonId: created.spoon.id,
        clientMutationId,
        isOriginCook: created.isOriginCook,
        useAsRecipeCover,
        reservation,
        firstTry,
      }),
    };
  }, {
    beforeWrite: async () => validateApiV1SpoonPhotoUrlForWrite({
      args,
      principal,
      photoUrl,
    }),
    ...recipeSpoonCreateRecoveryOptions(args, { principal, recipeId, clientMutationId, useAsRecipeCover }),
  });
}

const RECIPE_SPOON_PHOTO_CREATE_FIELDS = [
  "clientMutationId",
  "photo",
  "note",
  "nextTime",
  "cookedAt",
  "useAsRecipeCover",
] as const;

/**
 * POST /recipes/{id}/spoons as multipart/form-data: the native app's spoon with a photo file.
 * The photo is checked and stored first, then the spoon is created with its URL under the
 * reservation's id, exactly as the JSON create does, so replay and recovery are shared. If the
 * spoon is not written, the stored photo is deleted again.
 */
async function handleRecipeSpoonCreateWithPhoto(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const formData = await accountPhotoFormDataWithinLimit(args.request);
  assertKnownFormDataFields(formData, RECIPE_SPOON_PHOTO_CREATE_FIELDS);
  const clientMutationId = clientMutationIdFromFormDataHeaderOrQuery(args, formData);
  const photo = singleFormDataValue(formData, "photo");
  const note = optionalFormDataString(formData, "note");
  const nextTime = optionalFormDataString(formData, "nextTime");
  const cookedAt = optionalFormDataIsoDate(formData, "cookedAt");
  const useAsRecipeCover = optionalFormDataBoolean(formData, "useAsRecipeCover", false);
  const idempotencyBody = {
    clientMutationId,
    photo: await accountPhotoIdempotencyValue(photo),
    note,
    nextTime,
    cookedAt: cookedAt?.toISOString() ?? null,
    useAsRecipeCover,
  };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.spoons.create", async (db, reservation) => {
    const recipe = await loadActiveRecipeForSpoons(db, recipeId, { viewer: await apiReader(principal, { db }) });

    if (!hasUploadedImageFile(photo)) {
      throw new ApiV1Error("validation_error", "Please select a photo to upload", { field: "photo", reason: "missing" });
    }
    const photoError = await validateImageFileForStorage(photo, {
      allowedTypes: RECIPE_IMAGE_TYPES,
      messages: {
        invalidType: FOOD_IMAGE_TYPE_MESSAGE,
        fileTooLarge: FOOD_IMAGE_SIZE_MESSAGE,
      },
    });
    if (photoError) {
      throw new ApiV1Error("validation_error", photoError, { field: "photo" });
    }

    const firstTry = useAsRecipeCover && await saveCoverChoice(db, reservation, recipe);
    const photoUrl = await storeImage({
      bucket: apiV1CloudflareFor(args)?.env?.PHOTOS,
      file: photo,
      namespace: `spoons/${principal.id}/${recipeId}`,
    });
    let created: Awaited<ReturnType<typeof createSpoon>>;
    try {
      created = await createSpoon(db, {
        id: reservation.id,
        chefId: principal.id,
        recipeId,
        note,
        nextTime,
        cookedAt,
        photoUrl,
      });
    } catch (error) {
      // Keep the photo if the spoon row exists after all (or cannot be checked): recovery serves
      // that spoon, and its photo must still be there.
      const written = await db.recipeSpoon.findFirst({ where: { id: reservation.id }, select: { id: true } })
        .catch(() => ({ id: reservation.id }));
      if (!written) await cleanupUploadedSpoonPhotoObject(args, principal, photoUrl);
      throw mapSpoonDomainErrorForApiV1(error);
    }
    return {
      status: 201,
      data: await recipeSpoonCreateData(args, {
        db,
        principal,
        recipeId,
        spoonId: created.spoon.id,
        clientMutationId,
        isOriginCook: created.isOriginCook,
        useAsRecipeCover,
        reservation,
        firstTry,
      }),
    };
  }, recipeSpoonCreateRecoveryOptions(args, { principal, recipeId, clientMutationId, useAsRecipeCover }));
}

async function handleRecipeSpoonUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, spoonId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "note", "nextTime", "cookedAt", "photoUrl"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const patch: UpdateSpoonPatch = {};
  if (hasOwnField(body, "note")) patch.note = optionalNullableString(body.note, "note");
  if (hasOwnField(body, "nextTime")) patch.nextTime = optionalNullableString(body.nextTime, "nextTime");
  if (hasOwnField(body, "cookedAt")) patch.cookedAt = optionalIsoDate(body.cookedAt, "cookedAt");
  if (hasOwnField(body, "photoUrl")) patch.photoUrl = optionalNullableString(body.photoUrl, "photoUrl", 2048);
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.spoons.update", async (db) => {
    const origin = publicContentOrigin(args);
    await loadSpoonInRecipe(db, recipeId, spoonId);
    try {
      await updateSpoon(db, spoonId, principal.id, patch);
    } catch (error) {
      throw mapSpoonDomainErrorForApiV1(error, spoonId);
    }
    const spoon = await loadSpoonInRecipe(db, recipeId, spoonId);
    return {
      status: 200,
      data: {
        spoon: spoonPayload(spoon, origin),
        mutation: { clientMutationId, replayed: false },
      },
    };
  }, {
    beforeWrite: async () => validateApiV1SpoonPhotoUrlForWrite({
      args,
      principal,
      photoUrl: typeof patch.photoUrl === "string" ? patch.photoUrl : null,
    }),
  });
}

async function handleRecipeSpoonDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, spoonId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const url = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const idempotencyBody = { clientMutationId };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.spoons.delete", async (db) => {
    const origin = publicContentOrigin(args);
    await loadSpoonInRecipe(db, recipeId, spoonId);
    let deleted: RecipeSpoon;
    try {
      deleted = await deleteSpoon(db, spoonId, principal.id);
    } catch (error) {
      throw mapSpoonDomainErrorForApiV1(error, spoonId);
    }
    const spoon = await db.recipeSpoon.findFirstOrThrow({
      where: { id: deleted.id, recipeId },
      include: { chef: { select: API_V1_SPOON_CHEF_SELECT } },
    });
    return {
      status: 200,
      data: {
        removed: true,
        spoon: spoonPayload(spoon, origin),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function recipeImageUploadData(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    principal: ApiPrincipal;
    recipeId: string;
    coverId: string;
    spoonId: string | null;
    clientMutationId: string;
    previousActiveCover: ReturnType<typeof fullCoverPayload> | null;
  },
) {
  const origin = publicContentOrigin(args);
  const recipe = await loadOwnedCoverRecipe(input.db, input.principal, input.recipeId);
  const cover = await input.db.recipeCover.findFirstOrThrow({ where: { id: input.coverId, recipeId: input.recipeId } });
  const spoon = input.spoonId
    ? await input.db.recipeSpoon.findFirstOrThrow({
        where: { id: input.spoonId, recipeId: input.recipeId },
        include: { chef: { select: API_V1_SPOON_CHEF_SELECT } },
      })
    : null;
  return {
    spoon: spoon ? spoonPayload(spoon, origin) : null,
    activeCover: await activeFullCoverPayload(input.db, recipe, origin, requestD1(args.context)),
    previousActiveCover: input.previousActiveCover,
    createdCover: fullCoverPayload(cover, recipe, origin),
    generationStatus: cover.generationStatus,
    mutation: { clientMutationId: input.clientMutationId, replayed: false },
  };
}

async function recoverRecipeImageUpload(
  args: ApiV1RouteArgs,
  input: {
    db: ApiV1Db;
    principal: ApiPrincipal;
    recipeId: string;
    clientMutationId: string;
    record: ApiIdempotencyKey;
    attempt: ApiV1RecoveryAttempt;
  },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipe = await loadOwnedCoverRecipe(input.db, input.principal, input.recipeId);
  // Without the marker the upload may have stopped (or may still be running) before its spoon,
  // activation or job: the cover row alone is not an upload.
  if (!await writeFinished(input.db, input.record, WRITE_FINISHED_RESOURCE.recipeImageUpload, input.record.id)) {
    if (input.attempt.takenOver) {
      // The upload before this one has stopped, however recently, and its own clean-up may have failed too. This retry
      // keeps the key and uploads afresh under the same ids, so nothing of that one may be left.
      await undoAbandonedRecipeImageUpload(args, input);
    } else if (!input.attempt.stopped && Date.now() - input.record.updatedAt.getTime() >= ABANDONED_UPLOAD_AFTER_MS) {
      await undoAbandonedRecipeImageUpload(args, input);
      await releaseAbandonedUploadKey(input.db, input.record.id);
    }
    return null;
  }
  const cover = await input.db.recipeCover.findFirst({
    where: {
      id: input.record.id,
      recipeId: input.recipeId,
      createdById: input.principal.id,
    },
    select: { id: true, sourceSpoonId: true, sourceSpoon: true },
  });
  if (!cover) return null;

  const data = await recipeImageUploadData(args, {
    db: input.db,
    principal: input.principal,
    recipeId: input.recipeId,
    coverId: cover.id,
    spoonId: cover.sourceSpoonId,
    clientMutationId: input.clientMutationId,
    previousActiveCover: null,
  });
  // The first try may have stopped before notifying.
  if (cover.sourceSpoon) {
    await notifyApiV1Cook(args, {
      db: input.db,
      principal: input.principal,
      recipe,
      spoonId: cover.sourceSpoon.id,
      isOriginCook: await isRecoveredOriginCook(input.db, recipe, cover.sourceSpoon, input.principal),
    });
  }
  return { status: 201, data };
}

/**
 * An upload that stopped before its marker and never cleaned up after itself (its Worker died, or
 * the clean-up failed) would hold its key in flight for the key's whole lifetime. Undo what it left,
 * as its own cleanup would have, so that with the key released, or taken over, a retry runs the
 * upload afresh. Its cover and its cook both have the key's id, so a cook is found even when it was
 * never linked to the cover, or the cover has already gone. The recipe's earlier active cover is not
 * known here, so if the stopped upload had activated its cover, the recipe is left with no active cover.
 */
async function undoAbandonedRecipeImageUpload(
  args: ApiV1RouteArgs,
  input: { db: ApiV1Db; principal: ApiPrincipal; recipeId: string; record: ApiIdempotencyKey },
) {
  const cover = await input.db.recipeCover.findFirst({
    where: { id: input.record.id, recipeId: input.recipeId, createdById: input.principal.id },
    select: { imageUrl: true, sourceSpoonId: true },
  });
  // Spoon first, then cover, then photo, and the caller's key last. A failed delete throws, the key stays held,
  // and the next retry repeats only what is left: the cover row still points at the photo
  // until it goes, so neither the spoon nor the photo is ever orphaned.
  // Each delete is by id, so it runs again after a transient D1 error.
  // An upload from before cooks took the key's id is found by its cover's link.
  const spoonIds = [input.record.id, cover?.sourceSpoonId].filter((id) => typeof id === "string");
  await retryD1Write({ scope: "upload.release_spoon" }, () =>
    input.db.recipeSpoon.deleteMany({ where: { id: { in: spoonIds }, chefId: input.principal.id, recipeId: input.recipeId } }));
  if (cover) {
    await retryD1Write({ scope: "upload.release_cover" }, () =>
      input.db.recipeCover.deleteMany({ where: { id: input.record.id, recipeId: input.recipeId } }));
    await cleanupUploadedRecipeImageObject(args, input.principal, cover.imageUrl);
  }
}

async function releaseAbandonedUploadKey(db: ApiV1Db, id: string) {
  await retryD1Write({ scope: "upload.release_key" }, () =>
    db.apiIdempotencyKey.deleteMany({ where: { id, responseStatus: null } }));
}

async function handleRecipeImageUpload(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const formData = await accountPhotoFormDataWithinLimit(args.request);
  assertKnownFormDataFields(formData, RECIPE_IMAGE_UPLOAD_FIELDS);
  const clientMutationId = clientMutationIdFromFormDataHeaderOrQuery(args, formData);
  const photo = singleFormDataValue(formData, "photo");
  const activateWhenReady = formData.has("activateWhenReady")
    ? optionalFormDataBoolean(formData, "activateWhenReady", true)
    : optionalFormDataBoolean(formData, "activate", true);
  const generateEditorial = optionalFormDataBoolean(formData, "generateEditorial", true);
  const promptAdditionValue = singleFormDataValue(formData, "promptAddition");
  if (promptAdditionValue instanceof File) {
    throw new ApiV1Error("validation_error", "promptAddition must be a string", { field: "promptAddition" });
  }
  const promptAddition = optionalPromptAddition(promptAdditionValue);
  const postAsSpoon = optionalFormDataBoolean(formData, "postAsSpoon", false);
  const note = optionalFormDataString(formData, "note");
  const nextTime = optionalFormDataString(formData, "nextTime");
  const cookedAt = optionalFormDataIsoDate(formData, "cookedAt");
  const idempotencyBody = {
    clientMutationId,
    photo: await accountPhotoIdempotencyValue(photo),
    activateWhenReady,
    generateEditorial,
    promptAddition,
    postAsSpoon,
    note,
    nextTime,
    cookedAt: cookedAt?.toISOString() ?? null,
  };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.image.upload", async (db, reservation) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));

    if (!hasUploadedImageFile(photo)) {
      throw new ApiV1Error("validation_error", "Please select a photo to upload", { field: "photo", reason: "missing" });
    }

    const photoError = await validateImageFileForStorage(photo, {
      allowedTypes: RECIPE_IMAGE_TYPES,
      messages: {
        invalidType: FOOD_IMAGE_TYPE_MESSAGE,
        fileTooLarge: FOOD_IMAGE_SIZE_MESSAGE,
      },
    });
    if (photoError) {
      throw new ApiV1Error("validation_error", photoError, { field: "photo" });
    }

    let uploadedImageUrl: string | null = null;
    let createdCoverId: string | null = null;
    let createdSpoonId: string | null = null;
    let isOriginCook = false;
    let finishedMarked = false;

    try {
      uploadedImageUrl = await storeImage({
        bucket: apiV1CloudflareFor(args)?.env?.PHOTOS,
        file: photo,
        namespace: postAsSpoon
          ? `spoons/${principal.id}/${recipeId}`
          : `recipes/${principal.id}/${recipeId}`,
      });

      const sourceType = postAsSpoon ? "spoon" : "chef-upload";
      let createdCover = await createCover(db, {
        id: reservation.id,
        recipeId,
        imageUrl: uploadedImageUrl,
        sourceType,
        sourceSpoonId: null,
        status: generateEditorial ? "processing" : "ready",
        createdById: principal.id,
        sourceImageUrl: uploadedImageUrl,
        generationStatus: generateEditorial ? "processing" : "none",
        promptAddition,
      });
      createdCoverId = createdCover.id;

      if (postAsSpoon) {
        let created: Awaited<ReturnType<typeof createSpoon>>;
        try {
          created = await createSpoon(db, {
            id: reservation.id,
            chefId: principal.id,
            recipeId,
            photoUrl: uploadedImageUrl,
            note,
            nextTime,
            cookedAt,
          });
        } catch (error) {
          throw mapSpoonDomainErrorForApiV1(error);
        }
        createdSpoonId = created.spoon.id;
        isOriginCook = created.isOriginCook;
        const coverId = createdCover.id;
        // Sets a fixed value by id, so it runs again after a transient D1 error.
        createdCover = await retryD1Write({ scope: "cover.link_spoon" }, () => db.recipeCover.update({
          where: { id: coverId },
          data: { sourceSpoonId: created.spoon.id },
        }));
      }

      if (activateWhenReady) {
        try {
          await setActiveRecipeCover(db, { recipeId, coverId: createdCover.id, variant: "image" }, requestD1(args.context));
        } catch (error) {
          throw coverMutationError(error, createdCover.id);
        }
      }

      // Last, just before the job is queued: queueing hands the job to waitUntil without I/O, and
      // a marker written after it would let the job run ahead of the response's read of the cover.
      finishedMarked = await markWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeImageUpload, createdCover.id);
      if (generateEditorial) {
        await queueApiRecipeCoverStylization(args, {
          db,
          userId: principal.id,
          recipeId,
          coverId: createdCover.id,
          promptAddition,
          rawPhotoUrl: uploadedImageUrl,
          recipeTitle: recipe.title,
          sourceType,
          activateWhenReady,
          suppressAutoActivation: !activateWhenReady,
          activationGuard: activateWhenReady ? {
            activeCoverId: createdCover.id,
            activeCoverVariant: "image",
            coverMode: "manual",
          } : undefined,
        });
      }

      const data = await recipeImageUploadData(args, {
        db,
        principal,
        recipeId,
        coverId: createdCover.id,
        spoonId: createdSpoonId,
        clientMutationId,
        previousActiveCover,
      });
      // Last, because a failure above undoes the cook.
      if (createdSpoonId) await notifyApiV1Cook(args, { db, principal, recipe, spoonId: createdSpoonId, isOriginCook });
      return { status: 201, data };
    } catch (error) {
      // A step after the marker failed. Undo the marker before undoing the upload; if the marker
      // cannot be removed, keep the upload whole, so recovery's answer that it is done stays true.
      if (finishedMarked && !await unmarkWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeImageUpload)) {
        throw error;
      }
      if (uploadedImageUrl) {
        await cleanupRecipeImageUploadRows(db, { recipe, coverId: createdCoverId, spoonId: createdSpoonId });
        await cleanupUploadedRecipeImageObject(args, principal, uploadedImageUrl);
      }
      throw error;
    }
  }, {
    // A failed upload whose clean-up failed too keeps its key, so a retry undoes what is left instead of adding to it.
    deleteReservationOnWriteError: false,
    hasRecoverableWrite: async (db, { id }) => Boolean(
      await db.recipeCover.findUnique({ where: { id }, select: { id: true } })
        ?? await db.recipeSpoon.findUnique({ where: { id }, select: { id: true } }),
    ),
    recoverInFlight: async (db, record, attempt) => recoverRecipeImageUpload(args, {
      db,
      principal,
      recipeId,
      clientMutationId,
      record,
      attempt,
    }),
  });
}

async function handleRecipeCoverList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const url = new URL(args.request.url);
  const includeArchived = url.searchParams.get("includeArchived") === "true";
  const limit = parseListLimit(url);
  const offset = parseCoverOffset(url);
  const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
  // A generation whose job died reads as failed, not processing forever.
  const covers = await settleStuckCoverGenerations(stuckCoverStore(db, requestD1(args.context)), recipeId, await db.recipeCover.findMany({
    where: {
      recipeId,
      ...(includeArchived ? {} : { status: { not: "archived" }, archivedAt: null }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    skip: offset,
  }));
  const page = covers.slice(0, limit);
  const spoonImages = await db.recipeSpoon.findMany({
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
    take: 20,
  });

  return apiV1PrivateSuccess(requestId, {
    covers: page.map((cover) => fullCoverPayload(cover, recipe, origin)),
    activeCover: await activeFullCoverPayload(db, recipe, origin, requestD1(args.context)),
    spoonImages: spoonImages
      .filter((spoon): spoon is typeof spoon & { photoUrl: string } => Boolean(spoon.photoUrl))
      .map((spoon) => ({
        id: spoon.id,
        recipeId: spoon.recipeId,
        chefId: spoon.chefId,
        photoUrl: publicAssetUrl(origin, spoon.photoUrl),
        cookedAt: spoon.cookedAt.toISOString(),
        createdAt: spoon.createdAt.toISOString(),
        updatedAt: spoon.updatedAt.toISOString(),
        chef: spoon.chef,
      })),
    pagination: {
      limit,
      offset,
      nextOffset: covers.length > limit ? offset + page.length : null,
      hasMore: covers.length > limit,
    },
  });
}

async function handleRecipeCoverCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "imageUrl", "activate", "generateEditorial", "promptAddition"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const origin = publicContentOrigin(args);
  const imageUrl = normalizeRecipeCoverImageUrl(body.imageUrl, origin);
  const activate = optionalBoolean(body.activate, "activate");
  const generateEditorial = optionalBoolean(body.generateEditorial, "generateEditorial", true);
  const promptAddition = optionalPromptAddition(body.promptAddition);
  const idempotencyBody = { clientMutationId, imageUrl, activate, generateEditorial, promptAddition };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.covers.create", async (db, reservation) => {
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    await validateApiV1RecipeCoverImageUrl(args, principal, imageUrl);
    const cover = await createCoverOnce(db, {
      id: reservation.id,
      recipeId,
      imageUrl,
      sourceType: "chef-upload",
      sourceSpoonId: null,
      status: generateEditorial ? "processing" : "ready",
      createdById: principal.id,
      sourceImageUrl: imageUrl,
      generationStatus: generateEditorial ? "processing" : "none",
      promptAddition,
    });

    if (activate) {
      try {
        await setActiveRecipeCover(db, { recipeId, coverId: cover.id, variant: "image" }, requestD1(args.context));
      } catch (error) {
        throw coverMutationError(error, cover.id);
      }
    }

    if (generateEditorial) {
      await markCoverBeforeQueueing(db, reservation, cover.id);
      await queueApiRecipeCoverStylization(args, {
        db,
        userId: principal.id,
        recipeId,
        coverId: cover.id,
        promptAddition,
        rawPhotoUrl: imageUrl,
        recipeTitle: recipe.title,
        sourceType: "chef-upload",
        activateWhenReady: activate,
        suppressAutoActivation: !activate,
        activationGuard: activate ? {
          activeCoverId: cover.id,
          activeCoverVariant: "image",
          coverMode: "manual",
        } : undefined,
      });
    } else {
      await markWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeCover, cover.id);
    }

    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const createdCover = await db.recipeCover.findFirstOrThrow({ where: { id: cover.id, recipeId } });
    return {
      status: 201,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        createdCover: fullCoverPayload(createdCover, nextRecipe, origin),
        generationStatus: createdCover.generationStatus,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverGenerate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "promptAddition", "activateWhenReady"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const promptAddition = optionalPromptAddition(body.promptAddition);
  const activateWhenReady = optionalBoolean(body.activateWhenReady, "activateWhenReady");
  const idempotencyBody = { clientMutationId, promptAddition, activateWhenReady };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.covers.generate", async (db, reservation) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    const cover = await createCoverOnce(db, {
      id: reservation.id,
      recipeId,
      imageUrl: "",
      sourceType: "ai-placeholder",
      sourceSpoonId: null,
      status: "processing",
      createdById: principal.id,
      sourceImageUrl: null,
      generationStatus: "processing",
      promptAddition,
    });

    await markCoverBeforeQueueing(db, reservation, cover.id);
    await queueApiRecipePlaceholderGeneration(args, {
      db,
      userId: principal.id,
      recipeId,
      coverId: cover.id,
      title: recipe.title,
      description: recipe.description,
      promptAddition,
      activateWhenReady,
      activationGuard: activateWhenReady ? {
        activeCoverId: recipe.activeCoverId,
        activeCoverVariant: recipe.activeCoverVariant,
        coverMode: recipe.coverMode,
      } : undefined,
    });

    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const createdCover = await db.recipeCover.findFirstOrThrow({ where: { id: cover.id, recipeId } });
    return {
      status: 201,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        createdCover: fullCoverPayload(createdCover, nextRecipe, origin),
        generationStatus: createdCover.generationStatus,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverSetNoCover(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "confirmNoCover"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const confirmNoCover = requiredBoolean(body.confirmNoCover, "confirmNoCover");
  if (!confirmNoCover) {
    throw new ApiV1Error("validation_error", "confirmNoCover must be true");
  }

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.covers.set-no-cover", async (db) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    const nextRecipe = await clearActiveRecipeCover(db, recipe.id, requestD1(args.context));
    return {
      status: 200,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverActivate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, coverId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "variant"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const variant = requiredCoverVariant(body.variant);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.covers.activate", async (db) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    try {
      await setActiveRecipeCover(db, { recipeId, coverId, variant }, requestD1(args.context));
    } catch (error) {
      throw coverMutationError(error, coverId);
    }
    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    return {
      status: 200,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverArchive(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, coverId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "replacementCoverId", "replacementVariant", "confirmNoCover", "deleteSafeObjects"]);
  const url = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const idempotencyBody = { ...body, clientMutationId };
  const replacementCoverId = optionalNullableString(body.replacementCoverId, "replacementCoverId");
  const replacementVariant = optionalCoverVariant(body.replacementVariant);
  const confirmNoCover = optionalBoolean(body.confirmNoCover, "confirmNoCover");
  const deleteSafeObjects = optionalBoolean(body.deleteSafeObjects, "deleteSafeObjects");

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.covers.archive", async (db) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    let archivedCoverId: string;
    try {
      const result = await archiveRecipeCover(db, {
        recipeId,
        coverId,
        replacementCoverId,
        replacementVariant,
        confirmNoCover,
      }, requestD1(args.context));
      archivedCoverId = result.archivedCover.id;
    } catch (error) {
      throw coverMutationError(error, coverId);
    }
    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const archivedCover = await db.recipeCover.findFirstOrThrow({ where: { id: archivedCoverId, recipeId } });
    return {
      status: 200,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        archivedCover: fullCoverPayload(archivedCover, nextRecipe, origin),
        warnings: deleteSafeObjects ? ["deleteSafeObjects is not implemented; the cover record was archived without deleting image objects."] : [],
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverRegenerate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "coverId", "promptAddition", "activateWhenReady"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const coverId = nonblankString(body.coverId, "coverId");
  const promptAddition = optionalPromptAddition(body.promptAddition);
  const activateWhenReady = optionalBoolean(body.activateWhenReady, "activateWhenReady");
  const idempotencyBody = { clientMutationId, coverId, promptAddition, activateWhenReady };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "recipes.covers.regenerate", async (db, reservation) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    const cover = await db.recipeCover.findFirst({ where: { id: coverId, recipeId } });
    if (!cover) {
      throw new ApiV1Error("not_found", "Cover not found", { resource: "recipe_cover", coverId });
    }
    if (cover.status === "archived" || cover.archivedAt) {
      throw new ApiV1Error("validation_error", "Archived covers cannot be regenerated");
    }
    const rawPhotoUrl = cover.sourceImageUrl || cover.imageUrl;
    if (!rawPhotoUrl.trim()) {
      throw new ApiV1Error("validation_error", "Cover has no source image");
    }
    const regeneration = await startRecipeCoverRegeneration(db, cover, { createdById: principal.id, rawPhotoUrl, promptAddition, childCoverId: reservation.id });
    await markCoverBeforeQueueing(db, reservation, regeneration.coverId);
    await queueApiRecipeCoverStylization(args, {
      db,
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
      activationGuard: activateWhenReady ? {
        activeCoverId: recipe.activeCoverId,
        activeCoverVariant: recipe.activeCoverVariant,
        coverMode: recipe.coverMode,
      } : undefined,
    });
    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const regeneratedCover = await db.recipeCover.findFirstOrThrow({ where: { id: regeneration.coverId, recipeId } });
    return {
      status: 200,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        createdCover: fullCoverPayload(regeneratedCover, nextRecipe, origin),
        generationStatus: regeneratedCover.generationStatus,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleRecipeCoverFromSpoon(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, spoonId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "activate", "generateEditorial"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const activate = optionalBoolean(body.activate, "activate");
  const generateEditorial = optionalBoolean(body.generateEditorial, "generateEditorial", true);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "recipes.covers.from-spoon", async (db, reservation) => {
    const origin = publicContentOrigin(args);
    const recipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const previousActiveCover = await activeFullCoverPayload(db, recipe, origin, requestD1(args.context));
    const spoon = await db.recipeSpoon.findFirst({
      where: { id: spoonId, recipeId, deletedAt: null, photoUrl: { not: null } },
      select: { id: true, photoUrl: true },
    });
    if (!spoon?.photoUrl) {
      throw new ApiV1Error("not_found", "Spoon photo not found", { resource: "recipe_spoon", spoonId });
    }
    const cover = await createCoverOnce(db, {
      id: reservation.id,
      recipeId,
      imageUrl: spoon.photoUrl,
      sourceType: "spoon",
      sourceSpoonId: spoon.id,
      status: generateEditorial ? "processing" : "ready",
      createdById: principal.id,
      sourceImageUrl: spoon.photoUrl,
      generationStatus: generateEditorial ? "processing" : "none",
    });
    if (activate && !generateEditorial) {
      await setActiveRecipeCover(db, { recipeId, coverId: cover.id, variant: "image" }, requestD1(args.context));
    }
    if (generateEditorial) {
      await markCoverBeforeQueueing(db, reservation, cover.id);
      await queueApiRecipeCoverStylization(args, {
        db,
        userId: principal.id,
        recipeId,
        coverId: cover.id,
        rawPhotoUrl: spoon.photoUrl,
        recipeTitle: recipe.title,
        sourceType: "spoon",
        activateWhenReady: activate,
        suppressAutoActivation: !activate,
        activationGuard: activate ? {
          activeCoverId: recipe.activeCoverId,
          activeCoverVariant: recipe.activeCoverVariant,
          coverMode: recipe.coverMode,
        } : undefined,
      });
    } else {
      await markWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeCover, cover.id);
    }
    const nextRecipe = await loadOwnedCoverRecipe(db, principal, recipeId);
    const createdCover = await db.recipeCover.findFirstOrThrow({ where: { id: cover.id, recipeId } });
    return {
      status: 201,
      data: {
        activeCover: await activeFullCoverPayload(db, nextRecipe, origin, requestD1(args.context)),
        previousActiveCover,
        createdCover: fullCoverPayload(createdCover, nextRecipe, origin),
        generationStatus: createdCover.generationStatus,
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

// A recipe the person reported, or one by a chef they blocked or reported, leaves their view of a cookbook, as it leaves
// the cookbook's page (cookbooks.$id.tsx).
function activeCookbookRecipeEntries(cookbook: CookbookRow, hides: ViewerHides) {
  const live = cookbook.recipes.filter((entry) => !entry.recipe.deletedAt);
  return withoutHidden(hides, live, (entry) => ({ type: "recipe", id: entry.recipe.id, chefId: entry.recipe.chef.id }));
}

function cookbookSummary(cookbook: CookbookRow, origin: string, hides: ViewerHides) {
  const activeEntries = activeCookbookRecipeEntries(cookbook, hides);
  const href = `/cookbooks/${cookbook.id}`;
  return {
    id: cookbook.id,
    title: cookbook.title,
    chef: { id: cookbook.author.id, username: cookbook.author.username },
    recipeCount: activeEntries.length,
    coverImageUrls: activeEntries
      .map((entry) => recipeCoverApiFields(entry.recipe, origin).coverImageUrl)
      .filter((url): url is string => Boolean(url))
      .slice(0, 4),
    href,
    canonicalUrl: canonicalUrl(origin, href),
    attribution: {
      creditText: `${cookbook.title} by ${cookbook.author.username} on Spoonjoy`,
      canonicalUrl: canonicalUrl(origin, href),
    },
    createdAt: cookbook.createdAt.toISOString(),
    updatedAt: cookbook.updatedAt.toISOString(),
  };
}

function cookbookDetail(cookbook: CookbookRow, origin: string, hides: ViewerHides) {
  return {
    ...cookbookSummary(cookbook, origin, hides),
    recipes: activeCookbookRecipeEntries(cookbook, hides).map((entry) =>
      recipeSummary({ ...entry.recipe, ...recipeCoverApiFields(entry.recipe, origin) }, origin)
    ),
  };
}

function nativeAccountSyncCookbookPayload(cookbook: CookbookRow, origin: string, hides: ViewerHides) {
  return {
    ...cookbookSummary(cookbook, origin, hides),
    recipes: [],
  };
}

// Lists only the entries the reader may read.
async function loadCookbookById(db: Awaited<ReturnType<typeof getRequestDb>>, id: string, viewer: RecipeViewer) {
  const cookbook = await db.cookbook.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      createdAt: true,
      updatedAt: true,
      author: { select: { id: true, username: true } },
      recipes: {
        where: { recipe: readableRecipeWhere(viewer) },
        select: {
          createdAt: true,
          recipeId: true,
          recipe: {
            select: {
              id: true,
              title: true,
              description: true,
              servings: true,
              sourceUrl: true,
              deletedAt: true,
              activeCoverId: true,
              activeCoverVariant: true,
              coverMode: true,
              createdAt: true,
              updatedAt: true,
              sourceRecipe: {
                select: {
                  id: true,
                  title: true,
                  deletedAt: true,
                  visibility: true,
                  chef: { select: { id: true, username: true } },
                },
              },
              activeCover: { select: RECIPE_COVER_DISPLAY_SELECT },
              chef: { select: { id: true, username: true } },
            },
          },
        },
        orderBy: [{ createdAt: "asc" }, { recipeId: "asc" }],
      },
    },
  });
  return cookbook ? withReadableSources(cookbook, viewer) : null;
}

async function handleCookbookList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null) {
  const db = await getRequestDb(args.context);
  const url = new URL(args.request.url);
  const origin = publicContentOrigin(args);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const limit = parseListLimit(url);
  const cursor = parseListCursor(url);
  const cursorWhere = listCursorWhere(cursor);
  // D1 refuses a LIKE over 50 bytes, so a long query searches by its start and is checked in full below.
  const search = likeContainsSearch(query);
  const queryWhere = query
    ? {
        OR: [
          { title: { contains: search.pattern } },
          { author: { username: { contains: search.pattern } } },
        ],
      }
    : {};
  const reader = await apiReader(principal, { db });
  const found = await db.cookbook.findMany({
    where: { AND: [cursorWhere, queryWhere] },
    select: {
      id: true,
      title: true,
      createdAt: true,
      updatedAt: true,
      author: { select: { id: true, username: true } },
      recipes: {
        where: { recipe: readableRecipeWhere(reader) },
        select: {
          createdAt: true,
          recipeId: true,
          recipe: {
            select: {
              id: true,
              title: true,
              description: true,
              servings: true,
              sourceUrl: true,
              deletedAt: true,
              activeCoverId: true,
              activeCoverVariant: true,
              coverMode: true,
              createdAt: true,
              updatedAt: true,
              sourceRecipe: {
                select: {
                  id: true,
                  title: true,
                  deletedAt: true,
                  visibility: true,
                  chef: { select: { id: true, username: true } },
                },
              },
              activeCover: { select: RECIPE_COVER_DISPLAY_SELECT },
              chef: { select: { id: true, username: true } },
            },
          },
        },
        orderBy: [{ createdAt: "asc" }, { recipeId: "asc" }],
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: search.narrowed ? undefined : limit + 1,
  });
  const cookbooks = search.narrowed
    ? found.filter((cookbook) => search.matches(cookbook.title, cookbook.author.username)).slice(0, limit + 1)
    : found;
  const page = cookbooks.slice(0, limit);
  const hasMore = cookbooks.length > limit;
  const nextCursor = hasMore && page.length > 0 ? listCursorFor(page[page.length - 1]!) : null;
  const hides = await apiViewerHides(args, principal);

  return apiV1Success(requestId, {
    query: query || null,
    limit,
    cursor: cursor?.raw ?? null,
    nextCursor,
    hasMore,
    cookbooks: withoutHidden(hides, page, (cookbook) => ({ type: "cookbook", id: cookbook.id, chefId: cookbook.author.id })).map((cookbook) => cookbookSummary(withReadableSources(cookbook, reader), origin, hides)),
  }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

async function handleCookbookDetail(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null, id: string) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const cookbook = await loadCookbookById(db, id, await apiReader(principal, { db }));
  const hides = await apiViewerHides(args, principal);
  if (!cookbook || hidesContent(hides, "cookbook", cookbook.id, cookbook.author.id)) {
    throw new ApiV1Error("not_found", "Cookbook not found");
  }

  return apiV1Success(requestId, { cookbook: cookbookDetail(cookbook, origin, hides) }, 200, principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders());
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === code,
  );
}

function productActivationPendingApiV1Error(error: unknown): ApiV1Error | null {
  return isSavedRecipeCutoverPendingError(error)
    ? new ApiV1Error(
      PRODUCT_ACTIVATION_PENDING_CODE,
      PRODUCT_ACTIVATION_PENDING_MESSAGE,
      { retryAfterSeconds: 1 },
    )
    : null;
}

async function loadExistingCookbookById(db: ApiV1Db, id: string, viewer: RecipeViewer) {
  const cookbook = await loadCookbookById(db, id, viewer);
  if (!cookbook) {
    throw new ApiV1Error("not_found", "Cookbook not found", { resource: "cookbook", cookbookId: id });
  }
  return cookbook;
}

async function loadOwnedCookbookById(db: ApiV1Db, principal: ApiPrincipal, id: string) {
  const cookbook = await loadExistingCookbookById(db, id, await apiReader(principal, { db }));
  if (cookbook.author.id !== principal.id) {
    throw new ApiV1Error("insufficient_scope", "Only the cookbook owner can mutate this cookbook", { resource: "cookbook", cookbookId: id });
  }
  return cookbook;
}

function duplicateCookbookTitleError() {
  return new ApiV1Error("validation_error", "You already have a cookbook with this title", { field: "title" });
}

async function handleCookbookCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "title"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const title = acceptableText(nonblankString(body.title, "title"), "title");
  const origin = publicContentOrigin(args);
  // Read before the mutation, outside its transaction.
  const hides = await apiViewerHides(args, principal);

  const createdResult = async (db: ApiV1WriteDb, cookbookId: string): Promise<ApiV1IdempotentMutationResult> => ({
    status: 201,
    data: {
      created: true,
      cookbook: cookbookDetail(await loadExistingCookbookById(db, cookbookId, await apiReader(principal, { db })), origin, hides),
      mutation: { clientMutationId, replayed: false },
    },
  });

  // The cookbook takes its reservation's id, so a create that committed although its answer was
  // lost is found again by that id rather than made twice (or refused as a duplicate title).
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "cookbooks.create", async (db, reservation) => {
    try {
      // A try whose answer was lost is found by the reservation's id, so a later try's clash with
      // the row it wrote is not taken for a duplicate title.
      await retryD1Write({
        scope: "api_v1.cookbook_create",
        applied: () => db.cookbook.findFirst({ where: { id: reservation.id, authorId: principal.id, title }, select: { id: true } }),
      }, () => db.cookbook.create({
        data: { id: reservation.id, title, authorId: principal.id },
        select: { id: true },
      }));
    } catch (error) {
      if (isPrismaErrorCode(error, "P2002")) {
        throw duplicateCookbookTitleError();
      }
      throw error;
    }
    return await createdResult(db, reservation.id);
  }, async (db, reservation) => {
    const committed = await db.cookbook.findFirst({
      where: { id: reservation.id, authorId: principal.id, title },
      select: { id: true },
    });
    return committed ? await createdResult(db, committed.id) : null;
  });
}

async function handleCookbookUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, id: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "title"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const title = acceptableText(nonblankString(body.title, "title"), "title");
  const origin = publicContentOrigin(args);

  // Read before the mutation, outside its transaction.
  const hides = await apiViewerHides(args, principal);
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "cookbooks.update", async (db) => {
    await loadOwnedCookbookById(db, principal, id);
    try {
      // Sets a fixed title, so running it again ends the same.
      await retryD1Write({ scope: "api_v1.cookbook_update" }, () => db.cookbook.update({
        where: { id },
        data: { title },
      }));
    } catch (error) {
      if (isPrismaErrorCode(error, "P2002")) {
        throw duplicateCookbookTitleError();
      }
      throw error;
    }

    const cookbook = await loadExistingCookbookById(db, id, await apiReader(principal, { db }));
    return {
      status: 200,
      data: {
        updated: true,
        cookbook: cookbookDetail(cookbook, origin, hides),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleCookbookDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, id: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const url = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const idempotencyBody = { clientMutationId };
  const origin = publicContentOrigin(args);

  // Read before the mutation, outside its transaction.
  const hides = await apiViewerHides(args, principal);
  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "cookbooks.delete", async (db) => {
    const cookbook = await loadOwnedCookbookById(db, principal, id);
    try {
      await deleteCookbookWithTombstone({
        database: db,
        nativeDatabase: asCompatibleCookbookD1Database(args.context.cloudflare?.env?.DB),
        accountId: principal.id,
        cookbookId: cookbook.id,
        title: cookbook.title,
      });
    } catch (error) {
      throw productActivationPendingApiV1Error(error) ?? error;
    }
    return {
      status: 200,
      data: {
        deleted: true,
        cookbook: cookbookDetail(cookbook, origin, hides),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleCookbookRecipeAdd(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal,
  cookbookId: string,
  recipeId: string,
) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const origin = publicContentOrigin(args);

  // Read before the mutation, outside its transaction.
  const hides = await apiViewerHides(args, principal);
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "cookbooks.recipes.add", async (db) => {
    await loadOwnedCookbookById(db, principal, cookbookId);
    const recipe = await db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await apiReader(principal, { db })) },
      select: { id: true },
    });
    if (!recipe) {
      throw new ApiV1Error("not_found", "Recipe not found", { resource: "recipe", recipeId });
    }

    let added: boolean;
    try {
      added = await addRecipeToCookbook({
        database: db,
        nativeDatabase: asCompatibleCookbookD1Database(args.context.cloudflare?.env?.DB),
        cookbookId,
        recipeId,
        userId: principal.id,
      });
    } catch (error) {
      const activationError = productActivationPendingApiV1Error(error);
      if (activationError) throw activationError;
      throw error;
    }

    if (added) {
      await sendApiV1Notification(args, (deps) => notifyCookbookSaveOfMine(db, { recipeId, actorId: principal.id }, deps));
    }

    const cookbook = await loadExistingCookbookById(db, cookbookId, await apiReader(principal, { db }));
    return {
      status: added ? 201 : 200,
      data: {
        added,
        recipeId,
        cookbook: cookbookDetail(cookbook, origin, hides),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleCookbookRecipeRemove(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal,
  cookbookId: string,
  recipeId: string,
) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const url = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const idempotencyBody = { clientMutationId };
  const origin = publicContentOrigin(args);

  // Read before the mutation, outside its transaction.
  const hides = await apiViewerHides(args, principal);
  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "cookbooks.recipes.remove", async (db) => {
    await loadOwnedCookbookById(db, principal, cookbookId);
    let removed: boolean;
    try {
      removed = await removeRecipeFromCookbook({
        database: db,
        nativeDatabase: asCompatibleCookbookD1Database(args.context.cloudflare?.env?.DB),
        cookbookId,
        recipeId,
      });
    } catch (error) {
      throw productActivationPendingApiV1Error(error) ?? error;
    }
    const cookbook = await loadExistingCookbookById(db, cookbookId, await apiReader(principal, { db }));
    return {
      status: 200,
      data: {
        removed,
        recipeId,
        cookbook: cookbookDetail(cookbook, origin, hides),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function loadShoppingListForUser(
  db: ApiV1WriteDb,
  userId: string,
  itemWhere: Prisma.ShoppingListItemWhereInput = {},
) {
  const include = {
    author: { select: { id: true, username: true } },
    items: {
      where: itemWhere,
      include: { unit: true, ingredientRef: true },
      orderBy: [{ sortIndex: "asc" as const }, { updatedAt: "asc" as const }, { id: "asc" as const }],
    },
  } satisfies Prisma.ShoppingListInclude;
  const find = () => db.shoppingList.findUnique({ where: { authorId: userId }, include });
  const existing = await find();
  if (existing) return existing;
  // One list per chef: a try whose answer was lost is found by its chef. The create reads nothing back, because with an
  // `include` Prisma puts it in a transaction, and on a shared connection (local SQLite) its rollback also undoes what
  // another request wrote meanwhile.
  return await retryD1Write({ scope: "api_v1.shopping_list_create", applied: find }, async () => {
    await db.shoppingList.create({ data: { authorId: userId } });
    return await db.shoppingList.findUniqueOrThrow({ where: { authorId: userId }, include });
  }).catch((error: unknown) => afterUniqueRace(error, [["authorId"]], find));
}

type ShoppingListRow = NonNullable<Awaited<ReturnType<typeof loadShoppingListForUser>>>;
type ShoppingItemRow = ShoppingListRow["items"][number];

function shoppingItem(item: ShoppingItemRow) {
  return {
    id: item.id,
    name: item.ingredientRef.name,
    quantity: item.quantity,
    unit: item.unit?.name ?? null,
    checked: item.checked,
    checkedAt: item.checkedAt?.toISOString() ?? null,
    deletedAt: item.deletedAt?.toISOString() ?? null,
    categoryKey: item.categoryKey,
    iconKey: item.iconKey,
    sortIndex: item.sortIndex,
    updatedAt: item.updatedAt.toISOString(),
  };
}

function maxUpdatedAt(items: ShoppingItemRow[], fallback: Date) {
  return items.reduce((latest, item) => (
    item.updatedAt.getTime() > latest.getTime() ? item.updatedAt : latest
  ), fallback);
}

function shoppingListPayload(list: ShoppingListRow) {
  const activeItems = list.items.filter((item) => !item.deletedAt);
  return {
    shoppingList: {
      id: list.id,
      chef: { id: list.author.id, username: list.author.username },
      items: activeItems.map(shoppingItem),
      updatedAt: list.updatedAt.toISOString(),
    },
    nextCursor: maxUpdatedAt(activeItems, list.updatedAt).toISOString(),
  };
}

function normalizeName(value: string) {
  return value.trim().toLowerCase();
}

async function getOrCreateApiV1Unit(db: ApiV1WriteDb, name: string) {
  const normalized = normalizeName(name);
  const existing = await db.unit.findUnique({ where: { name: normalized } });
  if (existing) return existing;
  // Units are unique by name: a try whose answer was lost is found by it.
  return await retryD1Write({
    scope: "api_v1.unit_create",
    applied: () => db.unit.findUnique({ where: { name: normalized } }),
  }, () => db.unit.create({ data: { name: normalized } }))
    .catch((error: unknown) => afterUniqueRace(error, [["name"]], () => db.unit.findUnique({ where: { name: normalized } })));
}

async function getOrCreateApiV1IngredientRef(db: ApiV1WriteDb, name: string) {
  const normalized = normalizeName(name);
  const existing = await db.ingredientRef.findUnique({ where: { name: normalized } });
  if (existing) return existing;
  // Ingredients are unique by name: a try whose answer was lost is found by it.
  return await retryD1Write({
    scope: "api_v1.ingredient_ref_create",
    applied: () => db.ingredientRef.findUnique({ where: { name: normalized } }),
  }, () => db.ingredientRef.create({ data: { name: normalized } }))
    .catch((error: unknown) => afterUniqueRace(error, [["name"]], () => db.ingredientRef.findUnique({ where: { name: normalized } })));
}

async function nextShoppingSortIndex(db: ApiV1WriteDb, shoppingListId: string) {
  const maxItem = await db.shoppingListItem.findFirst({
    where: { shoppingListId, deletedAt: null },
    orderBy: { sortIndex: "desc" },
    select: { sortIndex: true },
  });
  return (maxItem?.sortIndex ?? -1) + 1;
}

type SyncCursor = { updatedAt: Date; id: string | null; raw: string };
type NativeSyncEntryKind = "profile" | "recipe" | "cookbook" | "shoppingItem";
type NativeSyncEntryAction = "upsert" | "delete";

interface NativeSyncTombstonePayload {
  resourceType: NativeSyncEntryKind;
  resourceId: string;
  parentResourceId: string | null;
  title: string | null;
  deletedAt: string;
  updatedAt: string;
}

interface NativeSyncEntry {
  action: NativeSyncEntryAction;
  kind: NativeSyncEntryKind;
  resourceId: string;
  updatedAt: string;
  payload?: unknown;
  tombstone?: NativeSyncTombstonePayload;
}

function base64UrlEncodeText(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecodeText(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return atob(padded);
}

function syncCursorForItem(item: { id: string; updatedAt: Date }): string {
  return `v1.${base64UrlEncodeText(JSON.stringify({ updatedAt: item.updatedAt.toISOString(), id: item.id }))}`;
}

function nativeSyncCursorForEntry(entry: Pick<NativeSyncEntry, "resourceId" | "updatedAt" | "kind">): string {
  return `v1.${base64UrlEncodeText(JSON.stringify({ updatedAt: entry.updatedAt, id: `${entry.kind}:${entry.resourceId}` }))}`;
}

function syncCursorForDate(date: Date): string {
  return date.toISOString();
}

function parseSyncCursor(url: URL): SyncCursor | null {
  const raw = url.searchParams.get("cursor");
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("v1.")) {
    try {
      const parsed = JSON.parse(base64UrlDecodeText(trimmed.slice(3))) as unknown;
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        typeof (parsed as { updatedAt?: unknown }).updatedAt === "string" &&
        typeof (parsed as { id?: unknown }).id === "string"
      ) {
        const updatedAt = new Date((parsed as { updatedAt: string }).updatedAt);
        if (!Number.isNaN(updatedAt.getTime()) && updatedAt.toISOString() === (parsed as { updatedAt: string }).updatedAt) {
          return { updatedAt, id: (parsed as { id: string }).id, raw: trimmed };
        }
      }
    } catch {
      throw new ApiV1Error("invalid_cursor", "cursor must be an ISO datetime or Spoonjoy sync cursor");
    }
    throw new ApiV1Error("invalid_cursor", "cursor must be an ISO datetime or Spoonjoy sync cursor");
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    throw new ApiV1Error("invalid_cursor", "cursor must be an ISO datetime or Spoonjoy sync cursor");
  }
  const updatedAt = new Date(trimmed);
  if (Number.isNaN(updatedAt.getTime()) || updatedAt.toISOString() !== trimmed) {
    throw new ApiV1Error("invalid_cursor", "cursor must be an ISO datetime or Spoonjoy sync cursor");
  }
  return { updatedAt, id: null, raw: trimmed };
}

async function handleCookingNowRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const rows = await listCookingNow(db, principal.id);
  return apiV1PrivateSuccess(requestId, {
    recipes: rows.map((row) => {
      const href = `/recipes/${row.recipe.id}`;
      return {
        recipe: {
          id: row.recipe.id,
          title: row.recipe.title,
          coverImageUrl: recipeCoverApiFields(row.recipe, origin).coverImageUrl,
          href,
          canonicalUrl: canonicalUrl(origin, href),
        },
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
}

/** What the caller hid: chefs they blocked or reported and content they reported. */
async function apiViewerHides(args: ApiV1RouteArgs, principal: ApiPrincipal | null): Promise<ViewerHides> {
  return loadRequestViewerHides(args.context, principal?.id);
}

function moderationApiError(error: unknown): never {
  if (error instanceof ModerationError) {
    throw new ApiV1Error(error.code, error.message);
  }
  throw error;
}

function blockedChefPayload(block: BlockedChef, origin: string) {
  return {
    chef: { id: block.chef.id, username: block.chef.username, photoUrl: publicAssetUrl(origin, block.chef.photoUrl) },
    createdAt: block.createdAt.toISOString(),
  };
}

async function handleReportCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["targetType", "targetId", "reason", "details"]);
  const db = await getRequestDb(args.context);
  const filed = await createContentReport(db, {
    reporterId: principal.id,
    targetType: body.targetType,
    targetId: body.targetId,
    reason: body.reason,
    details: body.details,
  }).catch(moderationApiError);
  const reporter = await db.user.findUnique({ where: { id: principal.id }, select: { username: true } });
  const notify = notifyModerators(db, apiV1CloudflareFor(args)?.env as ModerationEnv | undefined, filed, reporter?.username ?? principal.id, principal.id);
  const waitUntil = apiV1WaitUntilFor(args);
  if (waitUntil) waitUntil(notify);
  else await notify;
  return apiV1PrivateSuccess(requestId, { report: filed.report }, filed.created ? 201 : 200);
}

async function handleBlocksRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const blocks = await listBlockedChefs(db, principal.id);
  return apiV1PrivateSuccess(requestId, { blocks: blocks.map((block) => blockedChefPayload(block, origin)) });
}

async function handleBlockCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["chefId"]);
  const db = await getRequestDb(args.context);
  const block = await blockChef(db, principal.id, body.chefId).catch(moderationApiError);
  return apiV1PrivateSuccess(requestId, { block: blockedChefPayload(block, publicContentOrigin(args)) });
}

async function handleBlockDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, chefId: string) {
  const db = await getRequestDb(args.context);
  await unblockChef(db, principal.id, chefId);
  return apiV1PrivateSuccess(requestId, { unblocked: true });
}

async function handleShoppingListRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const list = await loadShoppingListForUser(db, principal.id);
  return apiV1PrivateSuccess(requestId, shoppingListPayload(list));
}

async function handleShoppingListSync(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const url = new URL(args.request.url);
  const cursor = parseSyncCursor(url);
  const limit = parseShoppingSyncLimit(url);
  const list = await loadShoppingListForUser(db, principal.id);
  const matchingItems = list.items
    .filter((item) => {
      if (cursor === null) return true;
      const updatedAt = item.updatedAt.getTime();
      const cursorUpdatedAt = cursor.updatedAt.getTime();
      if (updatedAt > cursorUpdatedAt) return true;
      return cursor.id !== null && updatedAt === cursorUpdatedAt && item.id > cursor.id;
    })
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id));
  const items = matchingItems.slice(0, limit);
  const hasMore = matchingItems.length > limit;
  const nextCursor = items.length > 0
    ? syncCursorForItem(items[items.length - 1]!)
    : cursor?.raw ?? syncCursorForDate(list.updatedAt);

  return apiV1PrivateSuccess(requestId, {
    items: items.map(shoppingItem),
    nextCursor,
    hasMore,
  });
}

async function planCaller(args: ApiV1RouteArgs, principal: ApiPrincipal, db: ApiV1WriteDb): Promise<PlanApiCaller> {
  const origin = publicContentOrigin(args);
  const { searchParams } = new URL(args.request.url);
  const householdId = searchParams.get("household");
  const household = householdId === null ? null : planDataOrThrow(await householdForPlan(householdApiCaller(args, principal), householdId));
  return {
    db,
    d1: requestD1(args.context),
    household,
    viewer: { id: principal.id, householdChefIds: (await apiReader(principal, { db }))?.householdChefIds },
    planId: searchParams.get("plan"),
    coverUrl: (cover) => recipeCoverApiFields(cover, origin).coverImageUrl,
  };
}

/** What a plan write's saved answer is kept for: the same change to another plan, named in the address, is another change. */
function planMutationBody(args: ApiV1RouteArgs, body: Record<string, unknown>): Record<string, unknown> {
  const household = new URL(args.request.url).searchParams.get("household");
  return household === null ? body : { ...body, household };
}

function planDataOrThrow<T>(result: PlanApiResult<T>): T {
  if (!result.ok) throw new ApiV1Error(result.code, result.message, result.details);
  return result.data;
}

async function handlePlanRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const { searchParams } = new URL(args.request.url);
  const caller = await planCaller(args, principal, await getRequestDb(args.context));
  const { lastChange, ...plan } = planDataOrThrow(await readPlan(caller, { from: searchParams.get("from"), to: searchParams.get("to") }));
  // A plan that never had an entry starts from the beginning of time: whatever comes first is new.
  return apiV1PrivateSuccess(requestId, { ...plan, syncCursor: lastChange ? syncCursorForItem(lastChange) : syncCursorForDate(new Date(0)) });
}

async function handlePlanSync(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const url = new URL(args.request.url);
  const cursor = parseSyncCursor(url);
  const limit = parseShoppingSyncLimit(url);
  const caller = await planCaller(args, principal, await getRequestDb(args.context));
  const { lastChange, hasMore, ...plan } = planDataOrThrow(await syncPlan(caller, cursor, limit));
  const nextCursor = lastChange ? syncCursorForItem(lastChange) : cursor?.raw ?? syncCursorForDate(new Date(0));
  return apiV1PrivateSuccess(requestId, { ...plan, nextCursor, hasMore });
}

async function handlePlanEntryCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, PLAN_ENTRY_CREATE_FIELDS);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  return await runIdempotentApiV1Mutation(args, requestId, principal, planMutationBody(args, body), clientMutationId, "plan.entries.create", async (db) => {
    const data = planDataOrThrow(await addPlanEntry(await planCaller(args, principal, db), clientMutationId, body));
    return { status: data.created ? 201 : 200, data: { ...data, mutation: { clientMutationId, replayed: false } } };
  });
}

async function handlePlanEntryMove(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, entryId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, PLAN_ENTRY_MOVE_FIELDS);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  return await runIdempotentApiV1Mutation(args, requestId, principal, planMutationBody(args, body), clientMutationId, "plan.entries.move", async (db) => {
    const data = planDataOrThrow(await movePlanEntry(await planCaller(args, principal, db), entryId, body));
    return { status: 200, data: { ...data, mutation: { clientMutationId, replayed: false } } };
  });
}

async function handlePlanEntryDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, entryId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "baseVersion"]);
  const { searchParams } = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const baseVersion = body.baseVersion ?? searchParams.get("baseVersion") ?? undefined;
  const idempotencyBody = { clientMutationId, ...(baseVersion === undefined ? {} : { baseVersion }) };
  return await runIdempotentApiV1Mutation(args, requestId, principal, planMutationBody(args, idempotencyBody), clientMutationId, "plan.entries.delete", async (db) => {
    const data = planDataOrThrow(await removePlanEntry(await planCaller(args, principal, db), entryId, baseVersion));
    return { status: 200, data: { ...data, mutation: { clientMutationId, replayed: false } } };
  });
}

async function handlePlanShoppingList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, PLAN_SHOPPING_FIELDS);
  // shopping_list:write is for the cook's own list. A household's list takes what its own routes take.
  if (new URL(args.request.url).searchParams.has("household") && !principalHasScope(principal, "kitchen:write")) {
    throw withApiV1ErrorPrincipal(new ApiV1Error("insufficient_scope", "Missing required scope: kitchen:write"), principal);
  }
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  return await runIdempotentApiV1Mutation(args, requestId, principal, planMutationBody(args, body), clientMutationId, "plan.shopping-list", async (db) => {
    const openOwnList = () => ownListForPlan(args.context, principal.id);
    const openSharedList = (householdId: string, listId: string) => sharedListForPlanDays(householdApiCaller(args, principal), householdId, listId);
    const data = planDataOrThrow(await shopForPlan(await planCaller(args, principal, db), openOwnList, openSharedList, body));
    return { status: 200, data: { ...data, mutation: { clientMutationId, replayed: false } } };
  });
}

async function handlePlanCalendarFeed(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const caller = await planCaller(args, principal, await getRequestDb(args.context));
  if (args.request.method === "GET") return apiV1PrivateSuccess(requestId, planDataOrThrow(await readCalendarLink(caller)));
  if (args.request.method === "DELETE") return apiV1PrivateSuccess(requestId, planDataOrThrow(await answerCalendarLinkOff(caller)));
  const origin = resolveIssuerOrigin(args.request.url, args.context.cloudflare?.env?.SPOONJOY_BASE_URL);
  return apiV1PrivateSuccess(requestId, planDataOrThrow(await answerNewCalendarLink(caller, origin)), 201, TOKEN_RESPONSE_HEADERS);
}

async function handleOrganizersRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const caller = { db: await getRequestDb(args.context), d1: requestD1(args.context), ownerId: principal.id };
  return apiV1PrivateSuccess(requestId, planDataOrThrow(await readOrganizers(caller, new URL(args.request.url).searchParams.get("version"))));
}

type KitchenWrite = {
  operation: string;
  fields: readonly string[];
  write: (caller: OrganizerCaller, body: Record<string, unknown>) => Promise<PlanApiResult<object>>;
};

async function handleSavedRecipesRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const [reader, hides] = await Promise.all([apiReader(principal, { db }), apiViewerHides(args, principal)]);
  const known = new URL(args.request.url).searchParams.get("version");
  const saved = await readSaved({ db, ownerId: principal.id }, known, hides, async (ids) => {
    const recipes = await db.recipe.findMany({ where: { id: { in: ids } }, select: RECIPE_SUMMARY_SELECT });
    return recipes
      .map((recipe) => withReadableSource(recipe, reader))
      .map((recipe) => recipeSummary({ ...recipe, ...recipeCoverApiFields(recipe, origin) }, origin));
  });
  return apiV1PrivateSuccess(requestId, saved);
}

async function handleRecipeLayout(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = requestD1(args.context) ?? await getRequestDb(args.context);
  if (args.request.method === "GET") return apiV1PrivateSuccess(requestId, await readRecipeLayout(db, principal.id));
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, RECIPE_LAYOUT_FIELDS);
  return apiV1PrivateSuccess(requestId, planDataOrThrow(await changeRecipeLayoutFrom(db, principal.id, body)));
}

async function handleNewRecipeVisibility(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  if (args.request.method === "PATCH") {
    const body = await parseApiV1JsonBody(args.request);
    assertKnownFields(body, ["visibility"]);
    const visibility = parseRecipeVisibility(body.visibility);
    if (!visibility) throw new ApiV1Error("validation_error", RECIPE_VISIBILITY_INVALID);
    await saveNewRecipeVisibility(db, principal.id, visibility);
  }
  return apiV1PrivateSuccess(requestId, { visibility: await cookRecipeVisibilityDefault(db, principal.id) });
}

/** What a write to the caller's organizers, smart cookbooks or Saved does, or null when the request is not one. */
function kitchenWriteFor(method: string, segments: string[]): KitchenWrite | null {
  const [first, id, more] = segments;
  const depth = segments.length;
  if (method === "PUT" && first === "recipes" && more === "organizers" && depth === 3) {
    return { operation: "organizers.set-on-recipe", fields: RECIPE_ORGANIZERS_FIELDS, write: (caller, body) => setOrganizersOnRecipe(caller, id, body) };
  }
  if (method === "POST" && first === "organizers" && more === "merge" && depth === 3) {
    return { operation: "organizers.merge", fields: ORGANIZER_MERGE_FIELDS, write: (caller, body) => mergeIntoOrganizer(caller, id, body) };
  }
  if (method === "PATCH" && first === "organizers" && depth === 2) {
    return { operation: "organizers.rename", fields: ORGANIZER_RENAME_FIELDS, write: (caller, body) => renameOrganizer(caller, id, body) };
  }
  if (method === "DELETE" && first === "organizers" && depth === 2) {
    return { operation: "organizers.delete", fields: ORGANIZER_DELETE_FIELDS, write: (caller, body) => removeOrganizer(caller, id, body) };
  }
  if (method === "POST" && first === "smart-cookbooks" && depth === 1) {
    return { operation: "smart-cookbooks.create", fields: SMART_COOKBOOK_CREATE_FIELDS, write: addSmartCookbook };
  }
  if (method === "PATCH" && first === "smart-cookbooks" && depth === 2) {
    return { operation: "smart-cookbooks.update", fields: SMART_COOKBOOK_UPDATE_FIELDS, write: (caller, body) => changeSmartCookbook(caller, id, body) };
  }
  if (method === "DELETE" && first === "smart-cookbooks" && depth === 2) {
    return { operation: "smart-cookbooks.delete", fields: ORGANIZER_DELETE_FIELDS, write: (caller, body) => removeSmartCookbook(caller, id, body) };
  }
  if (method === "PUT" && first === "saved-recipes" && depth === 2) {
    return { operation: "saved-recipes.save", fields: SAVED_RECIPE_FIELDS, write: (caller) => keepInSaved(caller, id) };
  }
  if (method === "DELETE" && first === "saved-recipes" && depth === 2) {
    return { operation: "saved-recipes.remove", fields: SAVED_RECIPE_FIELDS, write: (caller) => takeOutOfSaved(caller, id) };
  }
  return null;
}

/** A write's body and its clientMutationId. */
async function mutationBody(args: ApiV1RouteArgs, fields: readonly string[]) {
  const sent = await parseApiV1JsonBody(args.request);
  assertKnownFields(sent, fields);
  // A client that can't put a body on a DELETE sends these two in the address, as the other deletes take them.
  const { searchParams } = new URL(args.request.url);
  const inAddress = args.request.method === "DELETE" ? Object.fromEntries([...searchParams].filter(([name]) => fields.includes(name))) : {};
  const body: Record<string, unknown> = { ...inAddress, ...sent };
  const clientMutationId = nonblankString(body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id"), "clientMutationId");
  return { body, clientMutationId };
}

async function handleKitchenWrite(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, { operation, fields, write }: KitchenWrite) {
  const { body, clientMutationId } = await mutationBody(args, fields);
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, operation, async (db) => {
    const data = planDataOrThrow(await write({ db, d1: requestD1(args.context), ownerId: principal.id }, body));
    return { status: "created" in data && data.created ? 201 : 200, data: { ...data, mutation: { clientMutationId, replayed: false } } };
  });
}

function householdApiCaller(args: ApiV1RouteArgs, principal: ApiPrincipal): HouseholdApiCaller {
  const d1 = requestD1(args.context);
  if (!d1) throw new ApiV1Error("temporarily_unavailable", "This server has no households");
  const origin = publicContentOrigin(args);
  return { d1, userId: principal.id, origin, photoUrl: (stored) => publicAssetUrl(origin, stored) };
}

async function handleHouseholdsRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const caller = householdApiCaller(args, principal);
  return apiV1PrivateSuccess(requestId, planDataOrThrow(await readHouseholdsInFull(caller, new URL(args.request.url).searchParams.get("version"))));
}

/** Reads an invite. It is a POST so that the link, which lets anyone in, stays out of addresses and the logs that keep them. */
async function handleHouseholdInvitePreview(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, HOUSEHOLD_INVITE_PREVIEW_FIELDS);
  return apiV1PrivateSuccess(requestId, planDataOrThrow(await previewHouseholdInvite(householdApiCaller(args, principal), body)));
}

type HouseholdWrite = {
  operation: string;
  fields: readonly string[];
  write: (caller: HouseholdApiCaller, body: Record<string, unknown>, clientMutationId: string) => Promise<PlanApiResult<object>>;
};

/** What a write to one of the caller's households does, or null when the request is not one. */
function householdWriteFor(method: string, segments: string[]): HouseholdWrite | null {
  const [first, id, part, partId, more, itemId] = segments;
  if (first === "household-invites" && id === "accept" && segments.length === 2 && method === "POST") {
    return { operation: "households.join", fields: HOUSEHOLD_ACCEPT_FIELDS, write: acceptHouseholdInvite };
  }
  if (first !== "households") return null;
  switch ([method, ...[part, more].filter(Boolean), segments.length].join(" ")) {
    case "POST 1":
      return { operation: "households.create", fields: HOUSEHOLD_CREATE_FIELDS, write: startHousehold };
    case "PATCH 2":
      return { operation: "households.rename", fields: HOUSEHOLD_RENAME_FIELDS, write: (caller, body) => changeHouseholdName(caller, id, body) };
    case "PATCH members 4":
      return { operation: "households.set-role", fields: HOUSEHOLD_ROLE_FIELDS, write: (caller, body) => changeHouseholdRole(caller, id, partId, body) };
    case "DELETE members 4":
      return { operation: "households.remove-member", fields: HOUSEHOLD_DELETE_FIELDS, write: (caller) => removeHouseholdMember(caller, id, partId) };
    case "POST invites 3":
      return { operation: "households.invite", fields: HOUSEHOLD_INVITE_FIELDS, write: (caller, body) => inviteToHousehold(caller, id, body) };
    case "DELETE invites 4":
      return { operation: "households.revoke-invite", fields: HOUSEHOLD_DELETE_FIELDS, write: (caller) => turnOffHouseholdInvite(caller, id, partId) };
    case "POST lists 3":
      return { operation: "household-lists.create", fields: HOUSEHOLD_LIST_FIELDS, write: (caller, body, key) => addHouseholdList(caller, id, body, key) };
    case "DELETE lists 4":
      return { operation: "household-lists.delete", fields: HOUSEHOLD_LIST_DELETE_FIELDS, write: (caller, body) => removeHouseholdList(caller, id, partId, body) };
    case "POST lists items 5":
      return { operation: "household-lists.add-item", fields: HOUSEHOLD_ITEM_FIELDS, write: (caller, body, key) => addHouseholdItem(caller, id, partId, body, key) };
    case "PATCH lists items 6":
      return { operation: "household-lists.check-item", fields: HOUSEHOLD_ITEM_CHECK_FIELDS, write: (caller, body) => checkHouseholdItem(caller, id, partId, itemId, body) };
    case "DELETE lists items 6":
      return { operation: "household-lists.remove-item", fields: HOUSEHOLD_DELETE_FIELDS, write: (caller) => removeHouseholdItem(caller, id, partId, itemId) };
    default:
      return null;
  }
}

async function handleHouseholdWrite(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, { operation, fields, write }: HouseholdWrite) {
  const caller = householdApiCaller(args, principal);
  const { body, clientMutationId } = await mutationBody(args, fields);
  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, operation, async () => {
    const data = { ...planDataOrThrow(await write(caller, body, clientMutationId)), mutation: { clientMutationId, replayed: false } };
    const { household } = data as { household?: { id: string } | null };
    return {
      status: "created" in data ? 201 : 200,
      data,
      savedData: {
        ...data,
        // Only which household it was: a resend reads it again, so it never answers an old copy or one the caller has left.
        household: household && { id: household.id },
        // An invite's link lets anyone in, so the saved answer leaves it out and a resend can't show it again.
        ...("invite" in data ? { invite: { ...(data.invite as object), url: null } } : {}),
      },
    };
  }, {
    refreshReplay: async (saved) => {
      const household = saved.household as { id: string } | null;
      return { ...saved, household: household && await householdNow(caller, household.id) };
    },
  });
}

function profileSyncPayload(origin: string, user: {
  id: string;
  email: string;
  username: string;
  photoUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    photoUrl: privateAccountPhotoUrl(origin, user.photoUrl),
    joinedLabel: "Joined Spoonjoy",
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function nativeSyncEntrySort(a: NativeSyncEntry, b: NativeSyncEntry) {
  const updatedAt = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
  if (updatedAt !== 0) return updatedAt;
  const kind = a.kind.localeCompare(b.kind);
  if (kind !== 0) return kind;
  return a.resourceId.localeCompare(b.resourceId);
}

function nativeSyncEntryAfterCursor(entry: NativeSyncEntry, cursor: SyncCursor | null) {
  if (cursor === null) return true;
  const updatedAt = new Date(entry.updatedAt).getTime();
  const cursorUpdatedAt = cursor.updatedAt.getTime();
  if (updatedAt > cursorUpdatedAt) return true;
  return cursor.id !== null && updatedAt === cursorUpdatedAt && `${entry.kind}:${entry.resourceId}` > cursor.id;
}

function nativeSyncUpdatedAtWhere(cursor: SyncCursor | null) {
  return cursor ? { updatedAt: { gte: cursor.updatedAt } } : {};
}

async function handleNativeAccountSync(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const url = new URL(args.request.url);
  const cursor = parseSyncCursor(url);
  const limit = parseShoppingSyncLimit(url);
  const origin = publicContentOrigin(args);
  const environment = nativeSyncEnvironment(args);
  const generatedAt = new Date().toISOString();

  const user = await db.user.findUnique({
    where: { id: principal.id },
    select: { id: true, email: true, username: true, photoUrl: true, createdAt: true, updatedAt: true },
  });
  /* istanbul ignore if -- @preserve bearer/session auth already resolved the user; this keeps sync honest if the row disappears mid-request. */
  if (!user) {
    throw new ApiV1Error("not_found", "Account not found");
  }

  const recipeRefs = await db.recipe.findMany({
    where: { chefId: principal.id, deletedAt: null, ...nativeSyncUpdatedAtWhere(cursor) },
    select: { id: true, updatedAt: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
  });
  const cookbookRefs = await db.cookbook.findMany({
    where: { authorId: principal.id, ...nativeSyncUpdatedAtWhere(cursor) },
    select: { id: true, updatedAt: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
  });
  const tombstoneRefs = await db.nativeSyncTombstone.findMany({
    where: { accountId: principal.id, ...nativeSyncUpdatedAtWhere(cursor) },
    select: {
      resourceType: true,
      resourceId: true,
      parentResourceId: true,
      title: true,
      deletedAt: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: "asc" }, { resourceType: "asc" }, { resourceId: "asc" }],
  });
  const shoppingList = await loadShoppingListForUser(db, principal.id, nativeSyncUpdatedAtWhere(cursor));

  const profileEntry: NativeSyncEntry = {
    action: "upsert",
    kind: "profile",
    resourceId: user.id,
    updatedAt: user.updatedAt.toISOString(),
    payload: profileSyncPayload(origin, user),
  };
  const recipeEntries = recipeRefs.map((recipe): NativeSyncEntry => ({
    action: "upsert",
    kind: "recipe",
    resourceId: recipe.id,
    updatedAt: recipe.updatedAt.toISOString(),
  }));
  const cookbookEntries = cookbookRefs.map((cookbook): NativeSyncEntry => ({
    action: "upsert",
    kind: "cookbook",
    resourceId: cookbook.id,
    updatedAt: cookbook.updatedAt.toISOString(),
  }));
  const tombstoneEntries = tombstoneRefs.flatMap((tombstone): NativeSyncEntry[] => {
    const kind = nativeSyncDeletedKind(tombstone.resourceType);
    if (!kind) return [];
    const updatedAt = tombstone.updatedAt.toISOString();
    return [{
      action: "delete",
      kind,
      resourceId: tombstone.resourceId,
      updatedAt,
      tombstone: {
        resourceType: kind,
        resourceId: tombstone.resourceId,
        parentResourceId: tombstone.parentResourceId,
        title: tombstone.title,
        deletedAt: tombstone.deletedAt.toISOString(),
        updatedAt,
      },
    }];
  });
  const shoppingEntries = shoppingList.items.map((item): NativeSyncEntry => {
      const updatedAt = item.updatedAt.toISOString();
      if (item.deletedAt) {
        return {
          action: "delete",
          kind: "shoppingItem",
          resourceId: item.id,
          updatedAt,
          tombstone: {
            resourceType: "shoppingItem",
            resourceId: item.id,
            parentResourceId: shoppingList.id,
            title: item.ingredientRef.name,
            deletedAt: item.deletedAt.toISOString(),
            updatedAt,
          },
        };
      }
      return {
        action: "upsert",
        kind: "shoppingItem",
        resourceId: item.id,
        updatedAt,
        payload: shoppingItem(item),
      };
    });
  const entries = [
    profileEntry,
    ...recipeEntries,
    ...cookbookEntries,
    ...tombstoneEntries,
    ...shoppingEntries,
  ].sort(nativeSyncEntrySort);

  const matchingEntries = entries.filter((entry) => nativeSyncEntryAfterCursor(entry, cursor));
  const pageRefs = matchingEntries.slice(0, limit);
  const hasMore = matchingEntries.length > limit;
  const reader = await apiReader(principal, { db });
  const hides = await apiViewerHides(args, principal);
  const pageEntries = await Promise.all(pageRefs.map(async (entry): Promise<NativeSyncEntry | null> => {
    if (entry.action === "upsert" && entry.kind === "recipe") {
      const recipe = await loadRecipeById(db, entry.resourceId);
      return recipe ? { ...entry, payload: recipeDetail(withReadableSource(recipe, reader), origin) } : null;
    }
    if (entry.action === "upsert" && entry.kind === "cookbook") {
      const cookbook = await loadCookbookById(db, entry.resourceId, reader);
      return cookbook ? { ...entry, payload: nativeAccountSyncCookbookPayload(cookbook, origin, hides) } : null;
    }
    return entry;
  }));
  const visiblePageEntries = pageEntries.filter((entry): entry is NativeSyncEntry => entry !== null);
  let nextCursor: string;
  if (pageRefs.length > 0) {
    nextCursor = nativeSyncCursorForEntry(pageRefs[pageRefs.length - 1]!);
  } else {
    // The profile entry is always present on an uncursored native account sync,
    // so an empty page only occurs when the caller asks past the latest entry.
    nextCursor = cursor!.raw;
  }

  return apiV1PrivateSuccess(requestId, {
    freshness: {
      accountId: principal.id,
      environment,
      schemaVersion: 1,
      sourceEndpoint: "/api/v1/me/sync",
      generatedAt,
      lastValidatedAt: generatedAt,
    },
    entries: visiblePageEntries,
    nextCursor,
    hasMore,
  });
}

function optionalPositiveNumber(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new ApiV1Error("validation_error", `${field} must be a number greater than 0`);
  }
  return value;
}

function optionalNullableString(value: unknown, field: string, maxLength = MAX_SHORT_TEXT_LENGTH): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ApiV1Error("validation_error", `${field} must be a string or null`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new ApiV1Error("validation_error", `${field} must be at most ${maxLength} characters`);
  }
  return trimmed === "" ? null : trimmed;
}

function optionalIsoDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  // The date-time the OpenAPI document promises (date-time.ts), which the agent tools read too.
  const parsed = typeof value === "string" ? parseDateTime(value) : null;
  if (!parsed) {
    throw new ApiV1Error("validation_error", `${field} must be an ISO datetime string`);
  }
  return parsed;
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ApiV1Error("validation_error", `${field} must be a boolean`);
  }
  return value;
}

function optionalBoolean(value: unknown, field: string, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  return requiredBoolean(value, field);
}

function idempotentMutationBody(
  requestId: string,
  data: Record<string, unknown>,
) {
  return { ok: true, requestId, data };
}

const IDEMPOTENCY_RECOVERY_TIMESTAMP_TOLERANCE_MS = 1_000;

/** `savedData` is what is kept for a resend, for an answer whose own data holds a secret or goes out of date. */
type ApiV1IdempotentMutationResult = { status: number; data: Record<string, unknown>; savedData?: Record<string, unknown> };
type ApiV1IdempotentRecovery = (
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  attempt: ApiV1RecoveryAttempt,
) => Promise<ApiV1IdempotentMutationResult | null>;
/**
 * `stopped` is true when the attempt that reserved the key is known to have stopped: recovery
 * runs in that attempt's own request after its write threw. A retry that finds the key in flight
 * cannot know whether the first attempt is still running. `takenOver` is true for a retry that holds
 * the key of an earlier request, which has stopped too: what that request left is this one's to undo.
 */
type ApiV1RecoveryAttempt = { stopped: boolean; takenOver?: boolean };
type ApiV1IdempotentMutationOptions = {
  beforeWrite?: (
    db: ApiV1WriteDb,
    record: ApiIdempotencyKey,
  ) => Promise<void>;
  deleteReservationOnWriteError?: boolean;
  hasRecoverableWrite?: (
    db: ApiV1WriteDb,
    record: ApiIdempotencyKey,
  ) => Promise<boolean>;
  recoverInFlight?: ApiV1IdempotentRecovery;
  /** How long after it started a try with no answer has stopped, for an operation that can't run for a day. */
  stoppedAfterMs?: number;
  /** Brings a saved answer's data up to date before a resend gets it. */
  refreshReplay?: (saved: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

export async function shouldKeepIdempotencyReservationForRecovery(input: {
  deleteReservationOnWriteError?: boolean;
  hasRecoverableWrite?: () => Promise<boolean>;
}): Promise<boolean> {
  if (input.deleteReservationOnWriteError !== false || !input.hasRecoverableWrite) return false;
  try {
    return await input.hasRecoverableWrite();
  } catch {
    return false;
  }
}

export async function deleteIdempotencyReservationAfterWriteError(input: {
  keepReservationForRecovery: boolean;
  deleteReservation: () => Promise<unknown>;
}): Promise<void> {
  if (input.keepReservationForRecovery) return;
  try {
    await input.deleteReservation();
  } catch {
    // The original write error is more useful than a best-effort cleanup miss.
  }
}

function apiV1IdempotentResponse(
  requestId: string,
  operation: string,
  result: ApiV1IdempotentMutationResult,
  idempotencyOutcome: ApiV1TelemetryMetadata["idempotencyOutcome"],
): Response {
  const responseBody = idempotentMutationBody(requestId, result.data);
  return withApiV1Telemetry(Response.json(responseBody, {
    status: result.status,
    headers: apiV1PrivateHeaders(requestId),
  }), { idempotencyOutcome, operation });
}

function apiV1RecoveredReplayResponse(
  requestId: string,
  operation: string,
  result: ApiV1IdempotentMutationResult,
): Response {
  const responseBody = idempotentMutationBody(requestId, result.data);
  const replay = replayIdempotencyResponse({
    responseStatus: result.status,
    responseBody: JSON.stringify(responseBody),
  }, requestId);
  return withApiV1Telemetry(Response.json(replay.body, {
    status: replay.status,
    headers: apiV1PrivateHeaders(requestId),
  }), { idempotencyOutcome: "replayed", operation });
}

/** What a mutation's key keeps of its answer: ids only for one kept for a late resend (late-resend.server.ts). */
function savedIdempotentAnswer(reservation: ApiIdempotencyKey, requestId: string, result: ApiV1IdempotentMutationResult) {
  const { status } = result;
  if (!isLateResendOperation(reservation.operation)) {
    return { status, body: idempotentMutationBody(requestId, result.savedData ?? result.data) };
  }
  const kept = result.savedData ?? keptForLateResend(result.data);
  return kept
    ? { status, body: idempotentMutationBody(requestId, kept) }
    // It made nothing, so sending it again later makes no second one.
    : {
      status,
      body: idempotentMutationBody(requestId, result.data),
      expiresAt: new Date(reservation.createdAt.getTime() + IDEMPOTENCY_TTL_MS),
    };
}

async function completeRecoveredIdempotencyKey(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  requestId: string,
  result: ApiV1IdempotentMutationResult,
) {
  await completeIdempotencyKey(db, reservation.id, savedIdempotentAnswer(reservation, requestId, result));
}

/**
 * What an operation kept for a late resend has already made under this key, for a key whose answer was never saved.
 * The row has the key's id, so it is found however it was edited or deleted since, where the operation's own recovery
 * wants it as it was first made. An upload is left to its own recovery, which knows whether it finished.
 */
async function findMadeByLateResend(
  principal: ApiPrincipal,
  db: ApiV1Db,
  reservation: ApiIdempotencyKey,
  clientMutationId: string,
): Promise<LateResendSaved | null> {
  const { id, operation } = reservation;
  const found = (made: Partial<LateResendSaved>, coversOf: string | null = null): LateResendSaved =>
    ({ ...made, idsOnly: { coversOf }, mutation: { clientMutationId, replayed: false } });
  const chefId = principal.id;
  switch (operation) {
    case "recipes.create":
    case "recipes.import":
    case "recipes.fork": {
      if (!await db.recipe.findFirst({ where: { id, chefId }, select: { id: true } })) return null;
      const recipe = { id, summary: false };
      if (operation === "recipes.create") return found({ created: true, recipe });
      if (operation === "recipes.fork") return found({ fork: { titleWasSuffixed: false }, recipe });
      return found({ importCode: null, blockers: [], confidence: null, source: null, existingRecipeId: null, coverPending: false, recipe });
    }
    case "recipes.steps.create": {
      const step = await db.recipeStep.findFirst({ where: { id, recipe: { chefId } }, select: { recipeId: true } });
      return step && found({ created: true, step: { id }, recipe: { id: step.recipeId, summary: false } });
    }
    case "recipes.steps.ingredients.create": {
      const ingredient = await db.ingredient.findFirst({ where: { id, recipeStep: { recipe: { chefId } } }, select: { recipeId: true, recipeStep: { select: { id: true } } } });
      return ingredient && found({
        created: true,
        ingredient: { id },
        step: { id: ingredient.recipeStep.id },
        recipe: { id: ingredient.recipeId, summary: false },
      });
    }
    case "recipes.spoons.create": {
      const spoon = await db.recipeSpoon.findFirst({ where: { id, chefId }, select: { recipeId: true } });
      return spoon && found({ spoon: { id }, isOriginCook: false }, spoon.recipeId);
    }
    case "cookbooks.create": {
      const cookbook = await db.cookbook.findFirst({ where: { id, authorId: chefId }, select: { id: true } })
        ?? await db.nativeSyncTombstone.findFirst({ where: { accountId: chefId, resourceType: "cookbook", resourceId: id }, select: { id: true } });
      return cookbook && found({ created: true, cookbook: { id } });
    }
    case "recipes.covers.create":
    case "recipes.covers.generate":
    case "recipes.covers.regenerate":
    case "recipes.covers.from-spoon": {
      const { resourceType } = WRITE_FINISHED_RESOURCE.recipeCover;
      const finished = await db.apiMutationTombstone.findFirst({ where: { idempotencyKeyId: id, resourceType }, select: { resourceId: true } });
      const cover = finished && await db.recipeCover.findUnique({ where: { id: finished.resourceId }, select: { id: true, recipeId: true } });
      // Without its marker, a cover may not have been made active, or its drawing asked for: the write runs again and
      // finishes the same cover (createCoverOnce).
      return cover && found({ createdCover: { id: cover.id } }, cover.recipeId);
    }
    default:
      return null;
  }
}

/**
 * The first answer of a change sent again, read from what it made as that is now. What has been deleted since, or is
 * no longer the cook's to read, is null, with its id beside it (`recipeId`, `itemId` and so on), and isn't made again.
 */
async function answerLateResend(
  args: ApiV1RouteArgs,
  principal: ApiPrincipal,
  db: ApiV1Db,
  saved: LateResendSaved,
): Promise<Record<string, unknown>> {
  const { idsOnly: { coversOf }, recipe, cookbook, step, ingredient, spoon, item, items, previousActiveCover, createdCover, fork, ...answer } = saved;
  const origin = publicContentOrigin(args);
  const viewer = await apiReader(principal, { db });
  const put = (name: string, id: string, made: unknown) => {
    answer[name] = made ?? null;
    if (!made) answer[`${name}Id`] = id;
  };

  if (recipe?.summary) {
    put("recipe", recipe.id, await db.recipe.findFirst({
      where: { id: recipe.id, deletedAt: null, ...readableRecipeWhere(viewer) },
      select: { id: true, title: true },
    }));
  } else if (recipe) {
    const row = await loadRecipeById(db, recipe.id);
    const readable = row && withReadableSource(row, viewer);
    const detail = readable && recipeDetail(readable, origin);
    put("recipe", recipe.id, detail);
    if (step) put("step", step.id, detail && findSerializedStep(detail, step.id));
    if (step && ingredient) put("ingredient", ingredient.id, detail && findSerializedIngredient(detail, step.id, ingredient.id)?.ingredient);
    if (fork) {
      const source = readable?.sourceRecipe;
      answer.fork = readable && source && !source.deletedAt
        ? { appliedTitle: readable.title, sourceChef: { id: source.chef.id, username: source.chef.username }, sourceRecipeId: source.id, titleWasSuffixed: fork.titleWasSuffixed }
        : null;
    }
  }
  if (cookbook) {
    const row = await loadCookbookById(db, cookbook.id, viewer);
    put("cookbook", cookbook.id, row && cookbookDetail(row, origin, await apiViewerHides(args, principal)));
  }

  // In the first answer's order, without any taken off the list since.
  const itemsNow = async (listed: Array<{ id: string }>) => {
    const rows = await db.shoppingListItem.findMany({
      where: { id: { in: listed.map(({ id }) => id) }, deletedAt: null },
      include: { unit: true, ingredientRef: true },
    });
    return listed.flatMap(({ id }) => rows.filter((row) => row.id === id).map(shoppingItem));
  };
  if (item) put("item", item.id, (await itemsNow([item]))[0]);
  if (items) answer.items = await itemsNow(items);

  if (spoon) {
    const row = await db.recipeSpoon.findFirst({ where: { id: spoon.id, deletedAt: null }, include: { chef: { select: API_V1_SPOON_CHEF_SELECT } } });
    put("spoon", spoon.id, row && spoonPayload(row, origin));
  } else if (spoon === null) {
    answer.spoon = null;
  }
  if (coversOf) {
    const d1 = requestD1(args.context);
    const owner = await db.recipe.findFirst({ where: { id: coversOf, deletedAt: null, ...readableRecipeWhere(viewer) } });
    const coverNow = async (id: string | undefined) => {
      const row = owner && id ? await db.recipeCover.findFirst({ where: { id, recipeId: owner.id } }) : null;
      const [settled] = await settleStuckCoverGenerations(stuckCoverStore(db, d1), coversOf, [row]);
      return settled;
    };
    const created = await coverNow(createdCover?.id);
    const previous = await coverNow(previousActiveCover?.id);
    answer.activeCover = owner && await activeFullCoverPayload(db, owner, origin, d1);
    answer.previousActiveCover = previous && fullCoverPayload(previous, {
      activeCoverId: previous.id,
      activeCoverVariant: previousActiveCover!.activeVariant,
    }, origin);
    answer.createdCover = created && fullCoverPayload(created, owner!, origin);
    answer.generationStatus = created && created.generationStatus;
  }
  return answer;
}

function normalizeApiV1IdempotentMutationOptions(
  optionsOrRecovery?: ApiV1IdempotentMutationOptions | ApiV1IdempotentRecovery,
): ApiV1IdempotentMutationOptions {
  return typeof optionsOrRecovery === "function"
    ? { deleteReservationOnWriteError: false, recoverInFlight: optionsOrRecovery }
    : optionsOrRecovery ?? {};
}

/** What the write under a key this retry has taken over made, as any later resend will be answered, or null when it made nothing. */
async function recoverTakenOver(
  args: ApiV1RouteArgs,
  principal: ApiPrincipal,
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  clientMutationId: string,
  options: ApiV1IdempotentMutationOptions,
): Promise<ApiV1IdempotentMutationResult | null> {
  let own: ApiV1IdempotentMutationResult | null = null;
  try {
    own = await options.recoverInFlight?.(db, reservation, { stopped: true, takenOver: true }) ?? null;
  } catch (error) {
    // The operation refuses what the cook may no longer do, such as log a cook of a recipe that has gone private.
    // Whether that write was already made is still to be asked; if it wasn't, writing is refused the same way.
    if (!(error instanceof ApiV1Error)) throw error;
  }
  if (!isLateResendOperation(reservation.operation)) return own;
  const savedData = own ? keptForLateResend(own.data) : await findMadeByLateResend(principal, db, reservation, clientMutationId);
  return savedData && {
    status: own?.status ?? (reservation.operation === "recipes.covers.regenerate" ? 200 : 201),
    data: await answerLateResend(args, principal, db, savedData),
    savedData,
  };
}

/**
 * Runs a write once per clientMutationId. The write is given to `waitUntil` because Cloudflare
 * stops a request's work when its client disconnects: stopped between taking the key and writing,
 * it would leave the key taken and every resend told "in progress". Cloudflare allows 30 seconds
 * after the disconnect, which a slow recipe import can outlast.
 */
export function runIdempotentApiV1Mutation(...input: Parameters<typeof runApiV1MutationOnce>) {
  const run = runApiV1MutationOnce(...input);
  apiV1WaitUntilFor(input[0])?.(run.catch(() => undefined));
  return run;
}

async function runApiV1MutationOnce(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal,
  body: Record<string, unknown>,
  clientMutationId: string,
  operation: string,
  write: (db: ApiV1WriteDb, reservation: ApiIdempotencyKey) => Promise<ApiV1IdempotentMutationResult>,
  optionsOrRecovery?: ApiV1IdempotentMutationOptions | ApiV1IdempotentRecovery,
) {
  const options = normalizeApiV1IdempotentMutationOptions(optionsOrRecovery);
  const db = await getRequestDb(args.context);
  const path = normalizeApiV1Path(args.params["*"]);
  const requestHash = await hashIdempotencyRequest({
    method: args.request.method,
    path: `/api/v1/${path}`,
    body,
  });
  const reservation = await reserveIdempotencyKey(db, {
    userId: principal.id,
    credentialId: principal.source === "bearer" ? principal.credentialId : null,
    clientKey: idempotencyClientKey(principal),
    key: clientMutationId,
    operation,
    requestHash,
    ttlMs: isLateResendOperation(operation) ? LATE_RESEND_TTL_MS : IDEMPOTENCY_TTL_MS,
    stoppedAfterMs: options.stoppedAfterMs,
  });

  if (reservation.status === "replay") {
    const replay = replayIdempotencyResponse(reservation.record, requestId);
    const saved = replay.body as { data: Record<string, unknown> };
    const refresh = isLateResendSaved(saved.data)
      ? (data: Record<string, unknown>) => answerLateResend(args, principal, db, data as LateResendSaved)
      : options.refreshReplay;
    const body = refresh ? { ...saved, data: await refresh(saved.data) } : saved;
    return withApiV1Telemetry(Response.json(body, {
      status: replay.status,
      headers: apiV1PrivateHeaders(requestId),
    }), { idempotencyOutcome: "replayed", operation });
  }

  if (reservation.status === "in_flight") {
    const recovered = await options.recoverInFlight?.(db, reservation.record, { stopped: false });
    if (recovered) {
      await completeRecoveredIdempotencyKey(db, reservation.record, requestId, recovered);
      return apiV1RecoveredReplayResponse(requestId, operation, recovered);
    }
    throw new ApiV1Error(
      "idempotency_in_progress",
      "clientMutationId is already in progress; retry after the Retry-After header",
      { retryAfterSeconds: IDEMPOTENCY_RETRY_AFTER_SECONDS },
    );
  }

  if (reservation.status === "conflict") {
    throw new ApiV1Error("idempotency_conflict", "clientMutationId was already used for a different request");
  }

  if (reservation.resumed) {
    // This retry took over the key of a write that failed because D1 was briefly unavailable, or
    // that stopped without an answer. That write may have committed after all; if so, answer it.
    let recovered: ApiV1IdempotentMutationResult | null;
    try {
      recovered = await recoverTakenOver(args, principal, db, reservation.record, clientMutationId, options);
    } catch (error) {
      // Nothing was written, so the next retry can take the key over at once.
      await Promise.allSettled([releaseIdempotencyKeyForRetry(db, reservation.record.id)]);
      throw error;
    }
    if (recovered) {
      await completeRecoveredIdempotencyKey(db, reservation.record, requestId, recovered);
      return apiV1RecoveredReplayResponse(requestId, operation, recovered);
    }
  }

  let result: Awaited<ReturnType<typeof write>>;
  try {
    await options.beforeWrite?.(db, reservation.record);
    result = await write(db, reservation.record);
  } catch (error) {
    if (isD1Unavailable(error)) {
      // The write may have committed before its answer was lost: if the operation finds it,
      // answer it as committed. A recovery that D1 also refuses counts as not found.
      const committed = await options.recoverInFlight?.(db, reservation.record, { stopped: true }).catch(() => null);
      if (committed) {
        await completeRecoveredIdempotencyKey(db, reservation.record, requestId, committed);
        return apiV1IdempotentResponse(requestId, operation, committed, "committed");
      }
      // The write may still commit. Keep its key, released for the client's retry of the same
      // clientMutationId, which takes it over with the same key id (see api-idempotency.server).
      // If D1 is still down, the key stays in flight, as before.
      await releaseIdempotencyKeyForRetry(db, reservation.record.id).catch(() => undefined);
      throw error;
    }
    const recovered = error instanceof ApiV1Error
      ? null
      : await options.recoverInFlight?.(db, reservation.record, { stopped: true });
    if (recovered) {
      await completeRecoveredIdempotencyKey(db, reservation.record, requestId, recovered);
      return apiV1IdempotentResponse(requestId, operation, recovered, "committed");
    }
    const keepReservationForRecovery = await shouldKeepIdempotencyReservationForRecovery({
      deleteReservationOnWriteError: options.deleteReservationOnWriteError,
      hasRecoverableWrite: options.hasRecoverableWrite
        ? () => options.hasRecoverableWrite!(db, reservation.record)
        : undefined,
    });
    await deleteIdempotencyReservationAfterWriteError({
      keepReservationForRecovery,
      // Deleting by id is idempotent: a try whose answer was lost leaves nothing to delete.
      // A resend that has taken the key over since stamped it with a new time, and keeps it.
      deleteReservation: () => retryD1Write(
        { scope: "api_v1.idempotency_release_after_error" },
        () => db.apiIdempotencyKey.deleteMany({ where: { id: reservation.record.id, updatedAt: reservation.record.updatedAt } }),
      ),
    });
    throw error;
  }

  const responseBody = idempotentMutationBody(requestId, result.data);
  // The write has committed: answer it as committed even if its response cannot be saved.
  const completionFailure = await completeCommittedIdempotencyKey(
    db,
    reservation.record.id,
    savedIdempotentAnswer(reservation.record, requestId, result),
  );
  if (completionFailure) reportIdempotencyCompletionFailure(args, requestId, operation, completionFailure);

  return withApiV1Telemetry(Response.json(responseBody, {
    status: result.status,
    headers: apiV1PrivateHeaders(requestId),
  }), { idempotencyOutcome: "committed", operation });
}

/**
 * The write-once key for one API v1 shopping add on D1: this client's mutation and its body, so
 * the client's resubmit of the same mutation after a 503 finds it claimed and adds nothing more.
 */
function apiV1ShoppingWriteKey(principal: ApiPrincipal, operation: string, clientMutationId: string, body: Record<string, unknown>) {
  return d1WriteOnceKey({
    userId: principal.id,
    operation,
    token: `${idempotencyClientKey(principal)}:${clientMutationId}`,
    request: body,
    ttlMs: LATE_RESEND_TTL_MS,
  });
}

async function addShoppingItemOnceOnD1(
  d1: D1ReadDatabase,
  principal: ApiPrincipal,
  clientMutationId: string,
  body: Record<string, unknown>,
  put: Omit<D1ShoppingItemPut, "itemId" | "writeKey" | "now">,
): Promise<{ created: boolean; id: string } | null> {
  const writeKey = await apiV1ShoppingWriteKey(principal, "api_v1.shopping_item_create", clientMutationId, body);
  return putShoppingListItemOnceOnD1(d1, { ...put, itemId: crypto.randomUUID(), writeKey, now: new Date() });
}

async function handleShoppingItemCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "name", "quantity", "unit", "categoryKey", "iconKey"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const name = nonblankString(body.name, "name");
  const quantity = optionalPositiveNumber(body.quantity, "quantity");
  const unitName = optionalNullableString(body.unit, "unit");
  const categoryKey = optionalNullableString(body.categoryKey, "categoryKey");
  const iconKey = optionalNullableString(body.iconKey, "iconKey");

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "shopping-list.items.create", async (db) => {
    const list = await loadShoppingListForUser(db, principal.id);
    const ingredientRef = await getOrCreateApiV1IngredientRef(db, name);
    const unit = unitName ? await getOrCreateApiV1Unit(db, unitName) : null;
    const identity = {
      shoppingListId: list.id,
      ingredientRefId: ingredientRef.id,
      unitId: unit?.id ?? null,
    };
    // Quantities add up, so on D1 the add claims a write-once key in its own batch: a retry after
    // a transient D1 error, or the client's resubmit of this mutation after a 503, adds nothing
    // more. The key is this client's mutation and its body; the new item's id comes from it, so
    // every try agrees on whether this mutation created the item.
    const d1 = requestD1(args.context);
    const result = d1
      ? await addShoppingItemOnceOnD1(d1, principal, clientMutationId, body, {
        shoppingListId: list.id,
        ingredientRefId: ingredientRef.id,
        unitId: unit?.id ?? null,
        quantity,
        categoryKey,
        iconKey,
      })
      : await addShoppingListItem(db, {
        identity,
        quantity,
        categoryKey,
        iconKey,
        nextSortIndex: () => nextShoppingSortIndex(db, list.id),
      });
    if (!result) throw new ApiV1Error("not_found", "Shopping list not found", { resource: "shopping_list" });
    const item = await db.shoppingListItem.findUniqueOrThrow({
      where: { id: result.id },
      include: { unit: true, ingredientRef: true },
    });
    return {
      status: result.created ? 201 : 200,
      data: {
        created: result.created,
        updated: !result.created,
        item: shoppingItem(item),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleShoppingItemCheck(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, itemId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "checked"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const checked = requiredBoolean(body.checked, "checked");

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "shopping-list.items.check", async (db) => {
    const list = await loadShoppingListForUser(db, principal.id);
    const existing = await db.shoppingListItem.findFirst({
      where: { id: itemId, shoppingListId: list.id },
    });
    if (!existing) {
      throw new ApiV1Error("not_found", "Shopping list item not found", { resource: "shopping_list_item", itemId });
    }
    if (existing.deletedAt) {
      throw new ApiV1Error("not_found", "Shopping list item has been removed; create or restore it with POST /api/v1/shopping-list/items", { resource: "shopping_list_item", itemId });
    }

    // The target state is worked out once, so every try sets the same values.
    const data = {
      checked,
      checkedAt: checked ? new Date() : null,
      deletedAt: null,
      sortIndex: checked ? await nextShoppingSortIndex(db, list.id) : existing.sortIndex,
    };
    const item = await retryD1Write({ scope: "api_v1.shopping_item_check" }, () => db.shoppingListItem.update({
      where: { id: existing.id },
      data,
      include: { unit: true, ingredientRef: true },
    }));
    return {
      status: 200,
      data: {
        item: shoppingItem(item),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleShoppingItemDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, itemId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const url = new URL(args.request.url);
  const clientMutationId = nonblankString(
    body.clientMutationId ?? args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
  const idempotencyBody = { clientMutationId };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "shopping-list.items.delete", async (db) => {
    const list = await loadShoppingListForUser(db, principal.id);
    const existing = await db.shoppingListItem.findFirst({
      where: { id: itemId, shoppingListId: list.id },
    });
    if (!existing) {
      throw new ApiV1Error("not_found", "Shopping list item not found", { resource: "shopping_list_item", itemId });
    }

    // The removal time is chosen once, so every try sets the same value.
    const deletedAt = new Date();
    const item = await retryD1Write({ scope: "api_v1.shopping_item_delete" }, () => db.shoppingListItem.update({
      where: { id: existing.id },
      data: { deletedAt },
      include: { unit: true, ingredientRef: true },
    }));
    return {
      status: 200,
      data: {
        removed: true,
        item: shoppingItem(item),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleShoppingAddFromRecipe(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId", "recipeId", "scaleFactor"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const recipeId = nonblankString(body.recipeId, "recipeId");
  const scaleFactor = optionalPositiveNumber(body.scaleFactor, "scaleFactor") ?? 1;

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "shopping-list.add-from-recipe", async (db) => {
    const list = await loadShoppingListForUser(db, principal.id);
    const recipe = await db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await apiReader(principal, { db })) },
      include: {
        steps: {
          orderBy: { stepNum: "asc" },
          include: {
            ingredients: {
              orderBy: { id: "asc" },
              include: { unit: true, ingredientRef: true },
            },
          },
        },
      },
    });
    if (!recipe) {
      throw new ApiV1Error("not_found", "Recipe not found", { resource: "recipe", recipeId });
    }

    let requestedRows: ReturnType<typeof coalesceShoppingRecipeIngredients>;
    try {
      requestedRows = coalesceShoppingRecipeIngredients(
        recipe.steps.flatMap((step) => step.ingredients.map((ingredient) => {
          const affordance = resolveIngredientAffordance(ingredient.ingredientRef.name, null, null);
          return {
            stepNum: step.stepNum,
            ingredientId: ingredient.id,
            ingredientRefId: ingredient.ingredientRefId,
            unitId: ingredient.unitId,
            quantity: ingredient.quantity,
            categoryKey: affordance.categoryKey,
            iconKey: affordance.iconKey,
          };
        })),
        scaleFactor,
      );
    } catch {
      throw new ApiV1Error("internal_error", "Internal error: Spoonjoy's server hit an unexpected fault");
    }
    const nativeD1 = asCompatibleD1Database(apiV1CloudflareFor(args)?.env?.DB);
    // Quantities add up, so on D1 the batch writes once under this client's mutation: a retry
    // after a transient D1 error, or the resubmit after a 503, adds nothing more and answers
    // from the list as it is, counting as created the items the winning try noted it created.
    const writeKey = nativeD1
      ? await apiV1ShoppingWriteKey(principal, "api_v1.shopping_add_from_recipe", clientMutationId, body)
      : null;
    const replay = async (createdIds: string[]) => {
      const items: ShoppingItemRow[] = [];
      for (const requested of requestedRows) {
        const identity = { shoppingListId: list.id, ingredientRefId: requested.ingredientRefId, unitId: requested.unitId };
        // An ingredient the recipe gained since the add isn't on the list.
        const found = await findCompatibleShoppingListItem(db, identity);
        if (found) items.push(await db.shoppingListItem.findUniqueOrThrow({ where: { id: found.id }, include: { unit: true, ingredientRef: true } }));
      }
      const created = items.filter((item) => createdIds.includes(item.id)).length;
      return { items, metadata: { created, updated: items.length - created } };
    };
    const relationsByIdentity = new Map(
      recipe.steps.flatMap((step) => step.ingredients).map((ingredient) => [
        JSON.stringify([ingredient.ingredientRefId, ingredient.unitId]),
        { unit: ingredient.unit, ingredientRef: ingredient.ingredientRef },
      ]),
    );

    const batch = await runCompatibleShoppingListBatch(db, async () => {
      const existingRows = [];
      for (const requested of requestedRows) {
        existingRows.push(await findCompatibleShoppingListItem(db, {
          shoppingListId: list.id,
          ingredientRefId: requested.ingredientRefId,
          unitId: requested.unitId,
        }));
      }

      let nextSortIndexValue = await nextShoppingSortIndex(db, list.id);
      let created = 0;
      let updated = 0;
      const operations: Prisma.PrismaPromise<ShoppingItemRow>[] = [];
      const writePlans: ShoppingListItemWritePlan[] = [];

      for (const [index, requested] of requestedRows.entries()) {
        const existing = existingRows[index];
        if (existing) {
          const sortIndex = existing.deletedAt || existing.checkedAt || existing.checked
            ? nextSortIndexValue++
            : existing.sortIndex;
          const quantity = mergedShoppingItemQuantity(existing, requested.quantity);
          const categoryKey = existing.categoryKey ?? requested.categoryKey;
          const iconKey = existing.iconKey ?? requested.iconKey;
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
            include: { unit: true, ingredientRef: true },
          }));
          writePlans.push({
            mode: "update",
            id: existing.id,
            shoppingListId: list.id,
            ingredientRefId: requested.ingredientRefId,
            unitId: requested.unitId,
            quantity,
            quantityDelta: requested.quantity,
            checked: false,
            checkedAt: null,
            deletedAt: null,
            sortIndex,
            categoryKey,
            iconKey,
            updatedAt: new Date(),
          });
          updated += 1;
        } else {
          const id = crypto.randomUUID();
          const sortIndex = nextSortIndexValue++;
          operations.push(db.shoppingListItem.create({
            data: {
              id,
              shoppingListId: list.id,
              quantity: requested.quantity,
              unitId: requested.unitId,
              ingredientRefId: requested.ingredientRefId,
              sortIndex,
              categoryKey: requested.categoryKey,
              iconKey: requested.iconKey,
            },
            include: { unit: true, ingredientRef: true },
          }));
          writePlans.push({
            mode: "create",
            id,
            shoppingListId: list.id,
            ingredientRefId: requested.ingredientRefId,
            unitId: requested.unitId,
            quantity: requested.quantity,
            checked: false,
            checkedAt: null,
            deletedAt: null,
            sortIndex,
            categoryKey: requested.categoryKey,
            iconKey: requested.iconKey,
            updatedAt: new Date(),
          });
          created += 1;
        }
      }

      const plannedItem = (plan: ShoppingListItemWritePlan, quantity: number | null): ShoppingItemRow => ({
        id: plan.id,
        shoppingListId: plan.shoppingListId,
        ingredientRefId: plan.ingredientRefId,
        unitId: plan.unitId,
        quantity,
        checked: plan.checked,
        checkedAt: plan.checkedAt,
        deletedAt: plan.deletedAt,
        sortIndex: plan.sortIndex,
        categoryKey: plan.categoryKey,
        iconKey: plan.iconKey,
        updatedAt: plan.updatedAt,
        ...relationsByIdentity.get(JSON.stringify([
          plan.ingredientRefId,
          plan.unitId,
        ]))!,
      });

      return {
        operations,
        metadata: { created, updated },
        native: createCompatibleShoppingListD1Batch(nativeD1, writePlans, plannedItem),
        writeOnce: writeKey ? { key: writeKey, replay } : undefined,
      };
    });

    return {
      status: 200,
      data: {
        recipe: { id: recipe.id, title: recipe.title },
        created: batch.metadata.created,
        updated: batch.metadata.updated,
        items: batch.items.map(shoppingItem),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

async function handleShoppingClear(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal,
  mode: "completed" | "all",
) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const operation = mode === "completed" ? "shopping-list.clear-completed" : "shopping-list.clear-all";

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, operation, async (db) => {
    const list = await loadShoppingListForUser(db, principal.id);
    const items = await db.shoppingListItem.findMany({
      where: {
        shoppingListId: list.id,
        deletedAt: null,
        ...(mode === "completed" ? { OR: [{ checkedAt: { not: null } }, { checked: true }] } : {}),
      },
      include: { unit: true, ingredientRef: true },
      orderBy: [{ sortIndex: "asc" }, { updatedAt: "asc" }, { id: "asc" }],
    });

    const deletedAt = new Date();
    const nativeD1 = asCompatibleD1Database(apiV1CloudflareFor(args)?.env?.DB);
    let removedItems: ShoppingItemRow[] = [];
    if (items.length > 0 && nativeD1) {
      // One batch, so the list is cleared all at once or not at all.
      // It sets one removal time on fixed items, so running it again ends the same.
      await retryD1Write(
        { scope: mode === "completed" ? "api_v1.shopping_clear_completed" : "api_v1.shopping_clear" },
        () => d1WriteBatch(nativeD1, shoppingListItemsRemoveStatements(list.id, items.map((item) => item.id), deletedAt)),
      );
      removedItems = items.map((item) => ({ ...item, deletedAt, updatedAt: deletedAt }));
    } else if (items.length > 0) {
      removedItems = await db.$transaction(items.map((item) => db.shoppingListItem.update({
        where: { id: item.id },
        data: { deletedAt },
        include: { unit: true, ingredientRef: true },
      })));
    }

    return {
      status: 200,
      data: {
        removed: removedItems.length,
        items: removedItems.map(shoppingItem),
        mutation: { clientMutationId, replayed: false },
      },
    };
  });
}

function privateAccountPhotoUrl(origin: string, value: string | null): string | null {
  if (!value) return null;
  if (value.startsWith("data:")) return value;
  return publicAssetUrl(origin, value);
}

async function accountProfilePayload(args: ApiV1RouteArgs, userId: string) {
  const db = await getRequestDb(args.context);
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      hashedPassword: true,
      photoUrl: true,
      OAuth: {
        select: {
          provider: true,
          providerUsername: true,
        },
        orderBy: [{ provider: "asc" }],
      },
    },
  });
  /* istanbul ignore if -- @preserve auth verifies the account before profile payload construction; this is a database race guard. */
  if (!user) {
    throw new ApiV1Error("not_found", "Account not found");
  }

  const passkeys = await listUserPasskeys(db, userId);
  const origin = publicContentOrigin(args);
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    photoUrl: privateAccountPhotoUrl(origin, user.photoUrl),
    hasPassword: user.hashedPassword !== null,
    oauthAccounts: user.OAuth.map((account) => ({
      // A self-hosted server's OpenID Connect link is stored as oidc:<issuer> (oidcProviderKey);
      // apps see the provider kind, not the issuer.
      provider: account.provider.startsWith("oidc:") ? "oidc" : account.provider,
      providerUsername: account.providerUsername,
    })),
    passkeys: passkeys.map((passkey) => ({
      id: passkey.id,
      name: passkey.name ?? "Passkey",
      transports: passkey.transports,
      createdAt: passkey.createdAt?.toISOString() ?? null,
    })),
  };
}

function mutationMetadata(clientMutationId: string) {
  return { clientMutationId, replayed: false };
}

async function accountProfileMutationPayload(args: ApiV1RouteArgs, userId: string, clientMutationId: string) {
  return {
    ...await accountProfilePayload(args, userId),
    mutation: mutationMetadata(clientMutationId),
  };
}

function clientMutationIdFromBodyHeaderOrQuery(args: ApiV1RouteArgs, body: Record<string, unknown>) {
  const url = new URL(args.request.url);
  return nonblankString(
    body.clientMutationId
      ?? args.request.headers.get("X-Client-Mutation-Id")
      ?? url.searchParams.get("clientMutationId"),
    "clientMutationId",
  );
}

function clientMutationIdFromFormDataHeaderOrQuery(args: ApiV1RouteArgs, formData: FormData) {
  const formValue = formData.get("clientMutationId");
  return clientMutationIdFromBodyHeaderOrQuery(args, {
    clientMutationId: typeof formValue === "string" ? formValue : undefined,
  });
}

const ACCOUNT_PHOTO_EXTENSIONS: Record<DetectedImageMimeType, string> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function accountPhotoExtension(mimeType: DetectedImageMimeType) {
  return ACCOUNT_PHOTO_EXTENSIONS[mimeType];
}

const UNKNOWN_MULTIPART_FILE_TYPES = new Set(["", "application/octet-stream"]);

function accountPhotoTooLargeError() {
  return new ApiV1Error("validation_error", "Photo must be less than 5MB", { field: "photo" });
}

async function accountPhotoFormDataWithinLimit(request: Request): Promise<FormData> {
  const formData = await imageUploadFormDataWithinLimit(request);
  if (!formData) throw accountPhotoTooLargeError();
  return formData;
}

async function normalizeAccountPhotoFile(photo: File): Promise<File> {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const detectedType = detectImageMimeType(bytes);
  const declaredType = photo.type.trim();
  if (
    detectedType === null ||
    (!UNKNOWN_MULTIPART_FILE_TYPES.has(declaredType) && detectedType !== declaredType)
  ) {
    throw new ApiV1Error("validation_error", "Please upload an image file", { field: "photo" });
  }
  return new File([bytes], `profile.${accountPhotoExtension(detectedType)}`, {
    type: detectedType,
    lastModified: photo.lastModified,
  });
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return bytesToHex(new Uint8Array(digest));
}

async function accountPhotoIdempotencyValue(photo: FormDataEntryValue | null) {
  if (photo instanceof File) {
    const bytes = new Uint8Array(await photo.arrayBuffer());
    return {
      kind: "file",
      sha256: await sha256HexBytes(bytes),
      size: photo.size,
      type: photo.type,
    };
  }
  if (typeof photo === "string") {
    return { kind: "field", value: photo };
  }
  return { kind: "missing" };
}

const RECIPE_IMAGE_UPLOAD_FIELDS = [
  "clientMutationId",
  "photo",
  "activateWhenReady",
  // Legacy alias accepted for older native builds and pre-canonical automation clients.
  "activate",
  "generateEditorial",
  "promptAddition",
  "postAsSpoon",
  "note",
  "nextTime",
  "cookedAt",
] as const;

function assertKnownFormDataFields(formData: FormData, allowed: readonly string[]) {
  const allowedSet = new Set(allowed);
  const unknown = Array.from(new Set(Array.from(formData.keys())))
    .filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    throw new ApiV1Error("validation_error", "Unknown request body fields", { fields: unknown });
  }
}

function singleFormDataValue(formData: FormData, field: string): FormDataEntryValue | null {
  const values = formData.getAll(field);
  if (values.length > 1) {
    throw new ApiV1Error("validation_error", `${field} must be provided once`, { field });
  }
  return values[0] ?? null;
}

function optionalFormDataString(formData: FormData, field: string, maxLength = MAX_SHORT_TEXT_LENGTH): string | null {
  const value = singleFormDataValue(formData, field);
  if (value === null) return null;
  if (value instanceof File) {
    throw new ApiV1Error("validation_error", `${field} must be a string or null`, { field });
  }
  return optionalNullableString(value, field, maxLength);
}

function optionalFormDataBoolean(formData: FormData, field: string, fallback: boolean): boolean {
  const value = singleFormDataValue(formData, field);
  if (value === null) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ApiV1Error("validation_error", `${field} must be true or false`, { field });
}

function optionalFormDataIsoDate(formData: FormData, field: string): Date | undefined {
  const value = singleFormDataValue(formData, field);
  if (value === null) return undefined;
  if (value instanceof File) {
    throw new ApiV1Error("validation_error", `${field} must be an ISO datetime string`, { field });
  }
  return optionalIsoDate(value, field);
}

function recipeImageUploadPostHogConfig(args: ApiV1RouteArgs) {
  const env = apiV1CloudflareFor(args)?.env;
  return env
    ? resolvePostHogServerConfig(env)
    : ({ enabled: false, reason: "missing-key" } as const);
}

async function cleanupUploadedRecipeImageObject(args: ApiV1RouteArgs, principal: ApiPrincipal, imageUrl: string | null) {
  await deleteStoredImageWithCapture({
    bucket: apiV1CloudflareFor(args)?.env?.PHOTOS,
    imageUrl,
    event: "spoonjoy.storage.recipe_image_upload_cleanup_failed",
    postHogConfig: recipeImageUploadPostHogConfig(args),
    waitUntil: apiV1WaitUntilFor(args),
    distinctId: principal.id,
  });
}

async function cleanupUploadedSpoonPhotoObject(args: ApiV1RouteArgs, principal: ApiPrincipal, imageUrl: string) {
  await deleteStoredImageWithCapture({
    bucket: apiV1CloudflareFor(args)?.env?.PHOTOS,
    imageUrl,
    event: "spoonjoy.storage.spoon_photo_upload_cleanup_failed",
    postHogConfig: recipeImageUploadPostHogConfig(args),
    waitUntil: apiV1WaitUntilFor(args),
    distinctId: principal.id,
  });
}

async function cleanupRecipeImageUploadRows(
  db: ApiV1Db,
  input: {
    recipe: RecipeCoverOwnerRow;
    coverId: string | null;
    spoonId: string | null;
  },
) {
  // Best effort, as before; each write deletes by id or sets the recipe's earlier cover choice, so
  // it runs again after a transient D1 error.
  const { coverId, spoonId } = input;
  if (coverId) {
    await retryD1Write({ scope: "upload.cleanup_cover" }, () =>
      db.recipeCover.deleteMany({ where: { id: coverId, recipeId: input.recipe.id } })).catch(() => undefined);
  }
  if (spoonId) {
    await retryD1Write({ scope: "upload.cleanup_spoon" }, () =>
      db.recipeSpoon.deleteMany({ where: { id: spoonId, recipeId: input.recipe.id } })).catch(() => undefined);
  }
  await retryD1Write({ scope: "upload.cleanup_restore_cover" }, () => db.recipe.update({
    where: { id: input.recipe.id },
    data: {
      activeCoverId: input.recipe.activeCoverId,
      activeCoverVariant: input.recipe.activeCoverVariant,
      coverMode: input.recipe.coverMode,
    },
  })).catch(() => undefined);
}

function booleanField(body: Record<string, unknown>, field: keyof NotificationPreferenceFlags): boolean {
  const value = body[field];
  if (typeof value !== "boolean") {
    throw new ApiV1Error("validation_error", `${field} must be a boolean`, { field });
  }
  return value;
}

async function handleAccountRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, await accountProfilePayload(args, principal.id)),
    { idempotencyOutcome: "none" },
  );
}

async function handleAccountUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["email", "username", "clientMutationId"]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  // `email` must be the account's current address: the API never changes it. Clients (the native
  // app included) send the profile they show, so an unchanged email is accepted as before.
  const normalizedEmail = normalizeEmail(body.email);
  const submittedUsername = normalizeUsername(body.username);
  const fieldErrors: string[] = [];
  if (!isValidEmail(normalizedEmail)) fieldErrors.push("email");
  if (!submittedUsername) fieldErrors.push("username");
  if (fieldErrors.length > 0) {
    throw new ApiV1Error("validation_error", "Invalid account profile fields", { fields: fieldErrors });
  }

  return await runIdempotentApiV1Mutation(args, requestId, principal, {
    clientMutationId,
    email: normalizedEmail,
    username: submittedUsername,
  }, clientMutationId, "account.update", async (db) => {
    const currentUser = await db.user.findUnique({
      where: { id: principal.id },
      select: { email: true, username: true },
    });
    /* istanbul ignore if -- @preserve auth verifies the account before profile updates; this is a database race guard. */
    if (!currentUser) {
      throw new ApiV1Error("not_found", "Account not found");
    }

    // The API never changes the email. A token (personal, OAuth, agent or the native app's) that
    // could change it could hand the account to whoever controls the new address, since that
    // address could then sign in with Google or GitHub. A request that only changes the email is
    // refused with its own code, so the client can send the person to the website rather than
    // treat it as a token problem. When the username changes too, the email is ignored: a queued
    // username edit can carry an email cached before a change on the web, and the edit still saves.
    const usernameChanged = submittedUsername !== currentUser.username.trim();
    if (normalizedEmail !== currentUser.email.toLowerCase() && !usernameChanged) {
      throw new ApiV1Error(
        "email_change_requires_web",
        "Your email can only be changed in Account settings on the Spoonjoy website.",
        { field: "email" },
      );
    }

    // The same username rule as signup and account settings (app/lib/username.ts), applied only
    // to a changed username, so an older username that predates it can still save its email.
    const username = usernameChanged ? submittedUsername : currentUser.username;
    if (usernameChanged) {
      const formatError = usernameFormatError(username);
      if (formatError) {
        throw new ApiV1Error("validation_error", formatError, { field: "username" });
      }
    }

    const saved = await saveAccountIdentity(db, {
      userId: principal.id,
      email: currentUser.email,
      username,
      emailChanged: false,
      usernameChanged,
    });
    // The API never changes the email (that is web-only), so only the username can collide.
    if (saved === "username_taken") {
      throw new ApiV1Error("validation_error", "This username is already taken", { field: "username" });
    }

    return {
      status: 200,
      data: await accountProfileMutationPayload(args, principal.id, clientMutationId),
    };
  });
}

async function handleAccountPhotoUpload(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const formData = await accountPhotoFormDataWithinLimit(args.request);
  const clientMutationId = clientMutationIdFromFormDataHeaderOrQuery(args, formData);
  const photo = formData.get("photo");
  const idempotencyBody = {
    clientMutationId,
    photo: await accountPhotoIdempotencyValue(photo),
  };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "account.photo.upload", async (db) => {
    if (!hasUploadedImageFile(photo)) {
      throw new ApiV1Error("validation_error", "Please select a photo to upload", { field: "photo", reason: "missing" });
    }

    const imageError = validateImageFile(photo, {
      allowedTypes: [...PROFILE_IMAGE_TYPES, ...UNKNOWN_MULTIPART_FILE_TYPES],
      messages: {
        invalidType: "Please upload an image file",
        fileTooLarge: "Photo must be less than 5MB",
      },
    });
    if (imageError) {
      throw new ApiV1Error("validation_error", imageError, { field: "photo" });
    }

    const storage = profilePhotoStorage(args.context);
    const photoUrl = await storeImage({
      bucket: storage.bucket,
      file: await normalizeAccountPhotoFile(photo),
      namespace: `profiles/${principal.id}`,
    });
    await setProfilePhoto(db, storage, principal.id, photoUrl);

    return {
      status: 200,
      data: await accountProfileMutationPayload(args, principal.id, clientMutationId),
    };
  });
}

async function handleAccountPhotoRemove(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const clientMutationId = clientMutationIdFromBodyHeaderOrQuery(args, body);
  const idempotencyBody = { clientMutationId };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "account.photo.remove", async (db) => {
    await setProfilePhoto(db, profilePhotoStorage(args.context), principal.id, null);

    return {
      status: 200,
      data: await accountProfileMutationPayload(args, principal.id, clientMutationId),
    };
  });
}

/**
 * DELETE /api/v1/me: deletes the account (account-deletion.server.ts) after the owner proves it is
 * them (account-reauthentication.server.ts) and types the username. Not idempotent by design: the
 * account's idempotency keys go with it, and every token stops working, so a retry after success
 * gets 401.
 */
async function handleAccountDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const env = args.context.cloudflare?.env;
  // A stolen token must not become a password-guessing oracle.
  const authRateLimit = await enforceAuthRateLimit(args.request, env?.AUTH_IP_RATE_LIMITER);
  if (!authRateLimit.allowed) {
    throw new ApiV1Error("rate_limited", "Too many requests. Try again later.", {
      retryAfterSeconds: authRateLimit.retryAfterSeconds,
      scope: authRateLimit.scope,
    });
  }

  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["confirmUsername", "password", "appleIdentityToken", "appleRawNonce"]);
  const confirmUsername = nonblankString(body.confirmUsername, "confirmUsername");
  const password = typeof body.password === "string" && body.password ? body.password : null;
  const hasApple = body.appleIdentityToken !== undefined || body.appleRawNonce !== undefined;
  const apple = hasApple
    ? {
      identityToken: nonblankString(body.appleIdentityToken, "appleIdentityToken", 8192),
      rawNonce: nonblankString(body.appleRawNonce, "appleRawNonce", 256),
    }
    : null;

  if (confirmUsername !== principal.username) {
    throw new ApiV1Error("validation_error", "Type your username exactly to confirm.", { field: "confirmUsername", reason: "confirmation_mismatch" });
  }

  const db = await getRequestDb(args.context);
  let proof;
  try {
    proof = await verifyAccountOwnerProof(db, principal.id, { password, apple }, {
      verifyAppleCredential: async (credential) =>
        (await verifyNativeAppleIdentityToken(credential, getAppleNativeAuthConfig((env ?? {}) as OAuthEnv))).id,
    });
  } catch (error) {
    if (error instanceof NativeAppleAuthError) {
      throw new ApiV1Error("validation_error", error.message, { field: "appleIdentityToken", reason: "apple_credential_invalid", providerCode: error.code });
    }
    if (error instanceof Error && error.message.startsWith("Missing required environment variable")) {
      throw new ApiV1Error("validation_error", "Native Apple sign-in is not configured", { providerCode: "apple_native_unconfigured" });
    }
    throw error;
  }
  if (!proof.ok) {
    /* istanbul ignore if -- @preserve auth resolved the account; this is a race guard. */
    if (proof.reason === "account_not_found") throw new ApiV1Error("not_found", "Account not found");
    throw new ApiV1Error("validation_error", proof.message, { reason: proof.reason });
  }

  const d1 = requestD1(args.context);
  if (!d1) throw new ApiV1Error("internal_error", "Account deletion needs the database binding");
  try {
    const result = await deleteAccount(d1, principal.id);
    return withApiV1Telemetry(
      apiV1PrivateSuccess(requestId, { deleted: true, ...result }),
      { idempotencyOutcome: "none" },
    );
  } catch (error) {
    /* istanbul ignore next -- @preserve the account existed when auth ran; a concurrent deletion lands here. */
    if (error instanceof AccountDeletionError) throw new ApiV1Error("not_found", "Account not found");
    /* istanbul ignore next -- @preserve D1 failures propagate as internal errors. */
    throw error;
  }
}

/** GET /api/v1/me/export: everything the account put into Spoonjoy, as a JSON download. */
async function handleAccountExport(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const now = new Date();
  const exported = await buildAccountExport(db, principal.id, publicContentOrigin(args), now);
  /* istanbul ignore if -- @preserve auth resolved the account; this keeps the read honest if the row disappears mid-request. */
  if (!exported) throw new ApiV1Error("not_found", "Account not found");
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, exported, 200, {
      "Content-Disposition": `attachment; filename="${accountExportFileName(principal.username, now)}"`,
    }),
    { idempotencyOutcome: "none" },
  );
}

// Public chef profiles: the same reads as the web profile (`/users/:identifier`) and its
// chef-graph pages, shaped for the native profile surface. Every recipe, cookbook and
// spoon that is not deleted is public, as on the web; the identifier is a username or a
// user id, and an id answers directly instead of redirecting.
const API_V1_PROFILE_RECIPE_LIMIT = 24;

type ChefGraphDirection = "fellow-chefs" | "kitchen-visitors";

const CHEF_GRAPH_EMPTY_STATES: Record<ChefGraphDirection, { title: string; message: string; systemImage: string }> = {
  "fellow-chefs": {
    title: "No fellow chefs yet",
    message: "Fellow chefs appear after this chef cooks, forks, or saves recipes from other chefs.",
    systemImage: "person.2",
  },
  "kitchen-visitors": {
    title: "No kitchen visitors yet",
    message: "Kitchen visitors appear after other chefs cook, fork, or save this chef's recipes.",
    systemImage: "person.crop.circle.badge.clock",
  },
};

function profileHref(username: string): string {
  return `/users/${encodeURIComponent(username)}`;
}

function profileJoinedLabel(createdAt: Date): string {
  const month = createdAt.toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return `Joined ${month}`;
}

function profileCoverFields(
  recipe: Parameters<typeof getRecipeCoverDisplay>[0],
  covers: RecipeCover[],
  origin: string,
) {
  const display = getRecipeCoverDisplay(recipe, covers);
  const coverImageUrl = display ? publicAssetUrl(origin, display.displayUrl) : null;
  return {
    coverImageUrl,
    coverProvenanceLabel: coverImageUrl ? display!.provenanceLabel : null,
  };
}

function parseProfileRecipeCursor(url: URL): string | null {
  const raw = url.searchParams.get("after");
  if (raw === null || raw === "") return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new ApiV1Error("invalid_cursor", "after must be a recipe id from recipesNextCursor");
  }
  return raw;
}

function parseChefGraphPage(url: URL): number {
  const raw = url.searchParams.get("page");
  if (raw === null || raw.trim() === "") return 1;
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new ApiV1Error("validation_error", "page must be a positive integer");
  }
  return page;
}

function parseChefGraphLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw.trim() === "") return CHEF_GRAPH_DEFAULT_LIMIT;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > CHEF_GRAPH_MAX_LIMIT) {
    throw new ApiV1Error("validation_error", `limit must be an integer between 1 and ${CHEF_GRAPH_MAX_LIMIT}`);
  }
  return limit;
}

// A profile read with credentials says whether the caller owns it (isOwner), so it is private and
// never stored; without credentials it is the same for everyone and may be cached publicly.
function publicProfileHeaders(principal: ApiPrincipal | null) {
  return principal ? authenticatedPublicCacheHeaders() : publicCacheHeaders();
}

async function handleUserProfile(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal | null, identifier: string) {
  const origin = publicContentOrigin(args);
  const after = parseProfileRecipeCursor(new URL(args.request.url));
  const d1 = requestD1(args.context);
  const readInput = { identifier, recipeLimit: API_V1_PROFILE_RECIPE_LIMIT + 1, recipeAfter: after, viewerId: principal?.id ?? null };
  const rows = d1
    ? await readChefProfileFromD1(d1, readInput)
    : await readChefProfileWithPrisma(await getRequestDb(args.context), readInput);
  const profileUser = rows.profileUser;
  const hides = await apiViewerHides(args, principal);
  if (!profileUser || hidesChef(hides, profileUser.id)) {
    throw new ApiV1Error("not_found", "Chef not found", { resource: "user", identifier });
  }

  const recipePage = rows.recipes.slice(0, API_V1_PROFILE_RECIPE_LIMIT);
  const recipesNextCursor = rows.recipes.length > API_V1_PROFILE_RECIPE_LIMIT ? recipePage[recipePage.length - 1]!.id : null;
  const recipes = withoutHidden(hides, recipePage, (recipe) => ({ type: "recipe", id: recipe.id, chefId: profileUser.id }));
  const href = profileHref(profileUser.username);
  const recipeLink = (id: string) => {
    const recipeHref = `/recipes/${id}`;
    return { href: recipeHref, canonicalUrl: canonicalUrl(origin, recipeHref) };
  };

  return apiV1Success(requestId, {
    profile: {
      id: profileUser.id,
      username: profileUser.username,
      photoUrl: publicAssetUrl(origin, profileUser.photoUrl),
      joinedLabel: profileJoinedLabel(profileUser.createdAt),
      joinedAt: profileUser.createdAt.toISOString(),
      href,
      canonicalUrl: canonicalUrl(origin, href),
    },
    isOwner: principal?.id === profileUser.id,
    recipes: recipes.map(({ covers, ...recipe }) => ({
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      servings: recipe.servings,
      ...profileCoverFields(recipe, covers, origin),
      ...recipeLink(recipe.id),
    })),
    recipeCount: rows.recipeCount,
    recipesNextCursor,
    cookbooks: withoutHidden(hides, rows.cookbooks, (cookbook) => ({ type: "cookbook", id: cookbook.id, chefId: profileUser.id })).map((cookbook) => {
      const cookbookHref = `/cookbooks/${cookbook.id}`;
      return {
        id: cookbook.id,
        title: cookbook.title,
        recipeCount: cookbook._count.recipes,
        recipes: cookbook.recipes.map(({ recipe }) => ({
          id: recipe.id,
          title: recipe.title,
          ...profileCoverFields(recipe, recipe.covers, origin),
          ...recipeLink(recipe.id),
        })),
        href: cookbookHref,
        canonicalUrl: canonicalUrl(origin, cookbookHref),
      };
    }),
    recentSpoons: withoutHidden(hides, rows.recentSpoons, (spoon) => ({ type: "spoon", id: spoon.id, chefId: spoon.chef.id })).map((spoon) => ({
      id: spoon.id,
      cookedAt: spoon.cookedAt.toISOString(),
      photoUrl: publicAssetUrl(origin, spoon.photoUrl),
      note: spoon.note,
      nextTime: spoon.nextTime,
      chef: {
        id: spoon.chef.id,
        username: spoon.chef.username,
        photoUrl: publicAssetUrl(origin, spoon.chef.photoUrl),
      },
      recipe: { id: spoon.recipe.id, title: spoon.recipe.title, chefId: spoon.recipe.chefId },
      ...profileCoverFields(spoon.recipe, spoon.recipe.covers, origin),
    })),
    fellowChefsCount: rows.fellowChefsCount,
    kitchenVisitorsCount: rows.kitchenVisitorsCount,
  }, 200, publicProfileHeaders(principal));
}

async function handleUserChefGraph(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal | null,
  identifier: string,
  direction: ChefGraphDirection,
) {
  const origin = publicContentOrigin(args);
  const url = new URL(args.request.url);
  const page = parseChefGraphPage(url);
  const pageSize = parseChefGraphLimit(url);
  const db = await getRequestDb(args.context);
  const userSelect = { id: true, username: true } as const;
  const profileUser =
    (await db.user.findUnique({ where: { username: identifier }, select: userSelect })) ??
    (await db.user.findUnique({ where: { id: identifier }, select: userSelect }));
  const hides = await apiViewerHides(args, principal);
  if (!profileUser || hidesChef(hides, profileUser.id)) {
    throw new ApiV1Error("not_found", "Chef not found", { resource: "user", identifier });
  }

  const list = direction === "fellow-chefs" ? listFellowChefs : listKitchenVisitors;
  const result = await list(db, profileUser.id, { limit: pageSize, offset: (page - 1) * pageSize });
  const href = profileHref(profileUser.username);
  const hasMore = page * pageSize < result.total;

  return apiV1Success(requestId, {
    profile: {
      id: profileUser.id,
      username: profileUser.username,
      href,
      canonicalUrl: canonicalUrl(origin, href),
    },
    direction,
    isOwner: principal?.id === profileUser.id,
    page,
    pageSize,
    total: result.total,
    nextCursor: hasMore ? String(page + 1) : null,
    rows: result.rows.filter((row) => !hidesChef(hides, row.chefId)).map((row) => {
      const rowHref = profileHref(row.username);
      return {
        chefId: row.chefId,
        username: row.username,
        photoUrl: publicAssetUrl(origin, row.photoUrl),
        href: rowHref,
        canonicalUrl: canonicalUrl(origin, rowHref),
        interactionCounts: row.interactionCounts,
        latestInteractionAt: row.latestInteractionAt.toISOString(),
      };
    }),
    emptyState: result.rows.length === 0 ? CHEF_GRAPH_EMPTY_STATES[direction] : null,
  }, 200, publicProfileHeaders(principal));
}

async function handleNativeChefsRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const origin = publicContentOrigin(args);
  const viewer = await db.user.findUnique({
    where: { id: principal.id },
    select: { id: true, username: true, photoUrl: true },
  });
  /* istanbul ignore if -- @preserve bearer/session auth already resolved the user; this keeps the read honest if the row disappears mid-request. */
  if (!viewer) {
    throw new ApiV1Error("not_found", "Account not found");
  }
  const chefRefData = (chef: ChefRef) => ({
    id: chef.id,
    username: chef.username,
    photoUrl: publicAssetUrl(origin, chef.photoUrl),
  });
  const hides = await apiViewerHides(args, principal);
  const chefRows = (rows: FellowChefRow[]) => rows.filter((row) => !hidesChef(hides, row.chefId)).map((row) => ({
    chefId: row.chefId,
    username: row.username,
    photoUrl: publicAssetUrl(origin, row.photoUrl),
    interactionCounts: row.interactionCounts,
    latestInteractionAt: row.latestInteractionAt.toISOString(),
  }));
  const [fellowChefs, chefsUsingMyRecipes, activity] = await Promise.all([
    listFellowChefs(db, principal.id),
    listKitchenVisitors(db, principal.id),
    chefActivity(db, principal.id, chefActivityRef(viewer)),
  ]);
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, {
      viewer: chefRefData(chefActivityRef(viewer)),
      fellowChefs: { total: fellowChefs.total, rows: chefRows(fellowChefs.rows) },
      chefsUsingMyRecipes: { total: chefsUsingMyRecipes.total, rows: chefRows(chefsUsingMyRecipes.rows) },
      activity: activity.filter((row) => !hidesChef(hides, row.otherChef.id)).map((row) => ({
        id: row.id,
        kind: row.kind,
        direction: row.direction,
        eventAt: row.eventAt.toISOString(),
        actor: chefRefData(row.actor),
        otherChef: chefRefData(row.otherChef),
        recipe: row.recipe,
        cookbook: row.cookbook,
        label: row.label,
      })),
    }),
    { idempotencyOutcome: "none" },
  );
}

async function handleNotificationPreferencesRead(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, await readNotificationPreferences(db, principal.id)),
    { idempotencyOutcome: "none" },
  );
}

async function handleNotificationPreferencesUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, [
    "notifySpoonOnMyRecipe",
    "notifyForkOfMyRecipe",
    "notifyCookbookSaveOfMine",
    "notifyFellowChefOriginCook",
    "clientMutationId",
  ]);
  const clientMutationId = nonblankString(body.clientMutationId, "clientMutationId");
  const preferences: NotificationPreferenceFlags = {
    notifySpoonOnMyRecipe: booleanField(body, "notifySpoonOnMyRecipe"),
    notifyForkOfMyRecipe: booleanField(body, "notifyForkOfMyRecipe"),
    notifyCookbookSaveOfMine: booleanField(body, "notifyCookbookSaveOfMine"),
    notifyFellowChefOriginCook: booleanField(body, "notifyFellowChefOriginCook"),
  };

  return await runIdempotentApiV1Mutation(args, requestId, principal, {
    clientMutationId,
    ...preferences,
  }, clientMutationId, "account.notification-preferences.update", async (db) => {
    await saveNotificationPreferences(db, principal.id, preferences);

    return {
      status: 200,
      data: {
        ...preferences,
        mutation: mutationMetadata(clientMutationId),
      },
    };
  });
}

const APNS_DEVICE_FIELDS = [
  "clientMutationId",
  "deviceId",
  "platform",
  "environment",
  "token",
  "deviceName",
  "appVersion",
] as const;
const APNS_PLATFORMS = new Set(["ios", "ipados", "macos"]);
const APNS_ENVIRONMENTS = new Set(["development", "production"]);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashApnsToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return bytesToHex(new Uint8Array(digest));
}

function apnsRequiredText(
  body: Record<string, unknown>,
  field: typeof APNS_DEVICE_FIELDS[number],
  errors: Record<string, string>,
  maxLength = MAX_SHORT_TEXT_LENGTH,
) {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    errors[field] = `${field} must be a nonblank string`;
    return "";
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    errors[field] = `${field} must be at most ${maxLength} characters`;
    return "";
  }
  return trimmed;
}

function apnsOptionalText(
  body: Record<string, unknown>,
  field: typeof APNS_DEVICE_FIELDS[number],
  errors: Record<string, string>,
) {
  if (body[field] === undefined || body[field] === null) return null;
  return apnsRequiredText(body, field, errors);
}

function apiDateTime(value: Date | string): string {
  return typeof value === "string" ? value : value.toISOString();
}

function nullableApiDateTime(value: Date | string | null): string | null {
  return value === null ? null : apiDateTime(value);
}

function apnsDevicePayload(device: NativePushDevice) {
  return {
    id: device.id,
    deviceId: device.deviceId,
    platform: device.platform,
    environment: device.environment,
    tokenPrefix: device.tokenPrefix,
    deviceName: device.deviceName,
    appVersion: device.appVersion,
    enabledAt: apiDateTime(device.enabledAt),
    revokedAt: nullableApiDateTime(device.revokedAt),
    lastRegisteredAt: apiDateTime(device.lastRegisteredAt),
    createdAt: apiDateTime(device.createdAt),
    updatedAt: apiDateTime(device.updatedAt),
  };
}

async function handleApnsDeviceRegister(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  const fieldErrors: Record<string, string> = {};
  for (const field of Object.keys(body)) {
    if (!(APNS_DEVICE_FIELDS as readonly string[]).includes(field)) {
      fieldErrors[field] = "Unknown field";
    }
  }
  const clientMutationId = apnsRequiredText(body, "clientMutationId", fieldErrors);
  const deviceId = apnsRequiredText(body, "deviceId", fieldErrors);
  const platform = apnsRequiredText(body, "platform", fieldErrors);
  const environment = apnsRequiredText(body, "environment", fieldErrors);
  const token = apnsRequiredText(body, "token", fieldErrors, 4096);
  const deviceName = apnsOptionalText(body, "deviceName", fieldErrors);
  const appVersion = apnsOptionalText(body, "appVersion", fieldErrors);

  if (platform && !APNS_PLATFORMS.has(platform)) {
    fieldErrors.platform = "platform must be ios, ipados, or macos";
  }
  if (environment && !APNS_ENVIRONMENTS.has(environment)) {
    fieldErrors.environment = "environment must be development or production";
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiV1Error("validation_error", "Invalid APNs device registration", { fieldErrors });
  }

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, clientMutationId, "account.apns.register", async (db) => {
    const tokenHash = await hashApnsToken(token);
    // Kept sealed so notifications can be sent to the device through the push relay (native-push.server.ts).
    const sealedToken = await sealNativePushToken(
      nativePushTokenSecret((args.context.cloudflare?.env ?? {}) as NativePushEnv),
      { userId: principal.id, deviceId, platform, environment },
      token,
    );
    // Every write sets fixed values chosen here, once, so each runs again safely after a lost
    // answer; a retried create recognises its row by the device key and this registration time.
    const now = new Date();
    await retryAccountD1Write({ scope: "apns.revoke_token_elsewhere" }, () => db.nativePushDevice.updateMany({
      where: {
        tokenHash,
        platform,
        environment,
        revokedAt: null,
        NOT: {
          userId: principal.id,
          deviceId,
          platform,
          environment,
        },
      },
      // A revoked device's token is dropped too: nothing is sent to it again.
      data: { revokedAt: now.toISOString(), sealedToken: null },
    }));
    const existing = await db.nativePushDevice.findFirst({
      where: { userId: principal.id, deviceId, platform, environment },
    });
    const device = existing
      ? await retryAccountD1Write({ scope: "apns.register_existing" }, () => db.nativePushDevice.update({
          where: { id: existing.id },
          data: {
            tokenHash,
            tokenPrefix: token.slice(0, 12),
            sealedToken,
            deviceName,
            appVersion,
            enabledAt: now,
            revokedAt: null,
            lastRegisteredAt: now,
          },
        }))
      : await retryAccountD1Write({
        scope: "apns.register_new",
        applied: () => db.nativePushDevice.findFirst({
          where: { userId: principal.id, deviceId, platform, environment, tokenHash, lastRegisteredAt: now },
        }),
      }, () => db.nativePushDevice.create({
          data: {
            userId: principal.id,
            deviceId,
            platform,
            environment,
            tokenHash,
            tokenPrefix: token.slice(0, 12),
            sealedToken,
            deviceName,
            appVersion,
            enabledAt: now,
            lastRegisteredAt: now,
          },
        }));

    return {
      status: existing ? 200 : 201,
      data: {
        created: !existing,
        device: apnsDevicePayload(device),
        mutation: mutationMetadata(clientMutationId),
      },
    };
  });
}

async function handleApnsDeviceRevoke(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, deviceId: string) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["clientMutationId"]);
  const clientMutationId = clientMutationIdFromBodyHeaderOrQuery(args, body);
  const idempotencyBody = { clientMutationId };

  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, clientMutationId, "account.apns.revoke", async (db) => {
    const existingDevices = await db.nativePushDevice.findMany({
      where: { userId: principal.id, deviceId },
      orderBy: [{ lastRegisteredAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });
    if (existingDevices.length === 0) {
      throw new ApiV1Error("not_found", "Native push device not found");
    }

    const activeDeviceIds = existingDevices
      .filter((device) => device.revokedAt === null)
      .map((device) => device.id);
    if (activeDeviceIds.length > 0) {
      const revokedAt = new Date().toISOString();
      await retryAccountD1Write({ scope: "apns.revoke" }, () => db.nativePushDevice.updateMany({
        where: { id: { in: activeDeviceIds } },
        data: { revokedAt, sealedToken: null },
      }));
    }
    const devices = await db.nativePushDevice.findMany({
      where: { userId: principal.id, deviceId },
      orderBy: [{ lastRegisteredAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });

    return {
      status: 200,
      data: {
        revoked: activeDeviceIds.length > 0,
        revokedCount: activeDeviceIds.length,
        device: apnsDevicePayload(devices[0]!),
        devices: devices.map(apnsDevicePayload),
        mutation: mutationMetadata(clientMutationId),
      },
    };
  });
}

function accountConnectionId(clientId: string, issuer: string, resource: string | null, connectionKeys: string[]): string {
  return `conn_${base64UrlEncodeText(JSON.stringify({ clientId, issuer, resource, connectionKeys }))}`;
}

function parseAccountConnectionId(connectionId: string): { clientId: string; issuer: string; resource: string | null; connectionKeys: string[] } {
  if (!connectionId.startsWith("conn_")) {
    throw new ApiV1Error("not_found", "OAuth connection not found");
  }
  try {
    const parsed = JSON.parse(base64UrlDecodeText(connectionId.slice("conn_".length))) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { clientId?: unknown }).clientId === "string" &&
      typeof (parsed as { issuer?: unknown }).issuer === "string"
    ) {
      const resource = (parsed as { resource?: unknown }).resource;
      const rawConnectionKeys = (parsed as { connectionKeys?: unknown; connectionKey?: unknown }).connectionKeys;
      const legacyConnectionKey = (parsed as { connectionKey?: unknown }).connectionKey;
      const connectionKeys = Array.isArray(rawConnectionKeys)
        ? rawConnectionKeys
        : typeof legacyConnectionKey === "string" ? [legacyConnectionKey] : [];
      if (
        (resource === null || typeof resource === "string") &&
        connectionKeys.length > 0 &&
        connectionKeys.length <= OAUTH_CONNECTION_KEY_BATCH_SIZE &&
        connectionKeys.every((key) => typeof key === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(key))
      ) {
        return {
          clientId: (parsed as { clientId: string }).clientId,
          issuer: (parsed as { issuer: string }).issuer,
          resource,
          connectionKeys: [...new Set(connectionKeys)].sort(),
        };
      }
    }
  } catch {
    // Fall through to the not_found below so invalid opaque ids do not leak parser detail.
  }
  throw new ApiV1Error("not_found", "OAuth connection not found");
}

async function oauthConnectionSummaries(
  db: ApiV1Db,
  nativeDatabase: D1ReadDatabase | null,
  userId: string,
  issuer: string,
) {
  // On D1 the promotion is one atomic batch; Prisma's D1 adapter would run its steps as
  // separate, non-atomic queries.
  if (nativeDatabase) {
    await promoteLegacyOAuthIssuerForUserOnD1(nativeDatabase, userId, issuer);
  } else {
    await promoteLegacyOAuthIssuerForUser(db as never, userId, issuer);
  }
  const activeRefreshTokens = await db.oAuthRefreshToken.findMany({
    where: { userId, revokedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      clientId: true,
      issuer: true,
      resource: true,
      scope: true,
      connectionKey: true,
      createdAt: true,
    },
  });
  const oauthClientIds = [...new Set(activeRefreshTokens.map((token) => token.clientId))];
  const oauthClients = oauthClientIds.length
    ? await db.oAuthClient.findMany({
        where: { id: { in: oauthClientIds } },
        select: { id: true, clientName: true },
      })
    : [];
  const clientNames = new Map(
    oauthClients.map((client) => [
      client.id,
      client.clientName === null ? null : safeOAuthClientDisplayName(client.clientName),
    ]),
  );
  const accessCredentialCounts = await db.apiCredential.groupBy({
    by: ["oauthClientId", "oauthIssuer", "oauthResource", "oauthConnectionKey"],
    where: {
      userId,
      revokedAt: null,
      oauthClientId: { in: oauthClientIds.length ? oauthClientIds : ["__none__"] },
    },
    _count: { _all: true },
  });
  const accessCounts = new Map(
    accessCredentialCounts.map((row) => [
      `${row.oauthClientId!}\u0000${row.oauthIssuer ?? ""}\u0000${row.oauthResource ?? ""}\u0000${row.oauthConnectionKey ?? ""}`,
      row._count._all,
    ]),
  );
  const groups = new Map<string, {
    clientId: string;
    clientName: string;
    issuer: string;
    resource: string | null;
    connectionKeys: Set<string>;
    tokens: typeof activeRefreshTokens;
  }>();
  for (const token of activeRefreshTokens) {
    if (!token.issuer) continue;
    const key = `${token.clientId}\u0000${token.issuer}\u0000${token.resource ?? ""}`;
    const connectionKey = token.connectionKey ?? token.id;
    const existing = groups.get(key);
    if (existing) {
      existing.connectionKeys.add(connectionKey);
      existing.tokens.push(token);
      continue;
    }
    groups.set(key, {
      clientId: token.clientId,
      clientName: clientNames.get(token.clientId) ?? token.clientId,
      issuer: token.issuer,
      resource: token.resource,
      connectionKeys: new Set([connectionKey]),
      tokens: [token],
    });
  }

  return Array.from(groups.values()).flatMap((connection) => {
    const keys = Array.from(connection.connectionKeys).sort();
    const batches = Array.from(
      { length: Math.ceil(keys.length / OAUTH_CONNECTION_KEY_BATCH_SIZE) },
      (_, index) => keys.slice(index * OAUTH_CONNECTION_KEY_BATCH_SIZE, (index + 1) * OAUTH_CONNECTION_KEY_BATCH_SIZE),
    );
    return batches.map((connectionKeys, index) => {
      const tokens = connection.tokens.filter((token) => connectionKeys.includes(token.connectionKey ?? token.id));
      const scopes = new Set(tokens.flatMap((token) => token.scope.trim().split(/\s+/).filter(Boolean)));
      const createdAt = tokens.reduce(
        (earliest, token) => token.createdAt < earliest ? token.createdAt : earliest,
        tokens[0]!.createdAt,
      );
      const tuple = `${connection.clientId}\u0000${connection.issuer}\u0000${connection.resource ?? ""}\u0000`;
      const accessTokenCount = connectionKeys.reduce(
        (count, connectionKey) => count + (accessCounts.get(`${tuple}${connectionKey}`) ?? 0),
        index === 0 ? (accessCounts.get(tuple) ?? 0) : 0,
      );
      return {
        id: accountConnectionId(connection.clientId, connection.issuer, connection.resource, connectionKeys),
        clientId: connection.clientId,
        clientName: connection.clientName,
        issuer: connection.issuer,
        resource: connection.resource,
        scopes: Array.from(scopes).sort(),
        createdAt: createdAt.toISOString(),
        refreshTokenCount: tokens.length,
        accessTokenCount,
      };
    });
  });
}

async function handleOAuthConnectionList(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, {
      connections: await oauthConnectionSummaries(
        db,
        requestD1(args.context),
        principal.id,
        resolveIssuerOrigin(args.request.url, args.context.cloudflare?.env?.SPOONJOY_BASE_URL),
      ),
    }),
    { idempotencyOutcome: "none" },
  );
}

async function handleOAuthConnectionDisconnect(
  args: ApiV1RouteArgs,
  requestId: string,
  principal: ApiPrincipal,
  connectionId: string,
) {
  const connection = parseAccountConnectionId(connectionId);
  const db = await getRequestDb(args.context);
  const now = new Date();
  const ownership = oauthRefreshConnectionOwnership(connection.connectionKeys);
  await validateConnectorGrantConnectionKeys(db, {
    userId: principal.id,
    clientId: connection.clientId,
    issuer: connection.issuer,
    resource: connection.resource,
    connectionKeys: connection.connectionKeys,
  });
  // Each sweep answers how many rows it revoked. A retry after a lost answer would count none, so
  // the count is of the rows revoked at exactly `now`, chosen once: this request's revocations.
  const connectionRefresh = {
    userId: principal.id,
    clientId: connection.clientId,
    issuer: connection.issuer,
    resource: connection.resource,
    ...ownership,
  };
  const refresh = await retryAccountD1Write({ scope: "oauth.disconnect_refresh" }, async () => {
    await db.oAuthRefreshToken.updateMany({ where: { ...connectionRefresh, revokedAt: null }, data: { revokedAt: now } });
    return { count: await db.oAuthRefreshToken.count({ where: { ...connectionRefresh, revokedAt: now } }) };
  });
  const cleanupCutoff = (await db.oAuthRefreshToken.findFirst({
        where: {
          userId: principal.id,
          clientId: connection.clientId,
          issuer: connection.issuer,
          resource: connection.resource,
          revokedAt: { not: null },
          ...ownership,
        },
        orderBy: { revokedAt: "desc" },
        select: { revokedAt: true },
      }))?.revokedAt;
  if (!cleanupCutoff) {
    throw new ApiV1Error("not_found", "OAuth connection not found or already disconnected");
  }
  const connectionAccess = {
    userId: principal.id,
    oauthClientId: connection.clientId,
    oauthIssuer: connection.issuer,
    oauthResource: connection.resource,
    ...oauthAccessConnectionOwnership(connection.connectionKeys, cleanupCutoff),
  };
  const access = await retryAccountD1Write({ scope: "oauth.disconnect_access" }, async () => {
    await db.apiCredential.updateMany({ where: { ...connectionAccess, revokedAt: null }, data: { revokedAt: now } });
    return { count: await db.apiCredential.count({ where: { ...connectionAccess, revokedAt: now } }) };
  });
  await revokeConnectorGrantsByConnectionKeys(db, {
    userId: principal.id,
    clientId: connection.clientId,
    issuer: connection.issuer,
    resource: connection.resource,
    connectionKeys: connection.connectionKeys,
    now,
  });
  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, {
      disconnected: true,
      connectionId,
      clientId: connection.clientId,
      issuer: connection.issuer,
      resource: connection.resource,
      revokedRefreshTokens: refresh.count,
      revokedAccessTokens: access.count,
    }),
    { idempotencyOutcome: "none" },
  );
}

function recipeWriteResultOrThrow<T>(
  result: ApiV1RecipeWriteResult<T>,
): { status: number; data: T } {
  if (!result.ok) {
    throw new ApiV1Error(result.code, result.message, result.details);
  }
  return result;
}

function recipeStepResultOrThrow<T>(
  result: ApiV1RecipeStepResult<T>,
): { status: number; data: T } {
  if (!result.ok) {
    throw new ApiV1Error(result.code, result.message, result.details);
  }
  return result;
}

async function serializedRecipeOrThrow(db: ApiV1WriteDb, recipeId: string, origin: string) {
  const recipe = await loadRecipeById(db, recipeId);
  /* istanbul ignore next -- @preserve post-write reads are covered on every recipe write path; this is a defensive invariant tripwire. */
  if (!recipe) {
    throw new Error(`Recipe ${recipeId} was not readable after write`);
  }
  return recipeDetail(recipe, origin);
}

type SerializedRecipe = Awaited<ReturnType<typeof serializedRecipeOrThrow>>;
type SerializedRecipeStep = SerializedRecipe["steps"][number];

function findSerializedStep(recipe: SerializedRecipe, stepId: string): SerializedRecipeStep | null {
  return recipe.steps.find((step) => step.id === stepId) ?? null;
}

function findSerializedIngredient(recipe: SerializedRecipe, stepId: string, ingredientId: string) {
  const step = findSerializedStep(recipe, stepId);
  const ingredient = step?.ingredients.find((candidate) => candidate.id === ingredientId) ?? null;
  return step && ingredient ? { step, ingredient } : null;
}

async function serializedRecipeStepOrThrow(
  db: ApiV1WriteDb,
  recipeId: string,
  stepId: string,
  origin: string,
) {
  const recipe = await serializedRecipeOrThrow(db, recipeId, origin);
  const step = findSerializedStep(recipe, stepId);
  /* istanbul ignore next -- @preserve post-write reads are covered on every step write path; this is a defensive invariant tripwire. */
  if (!step) {
    throw new Error(`Recipe step ${stepId} was not readable after write`);
  }
  return { recipe, step };
}

async function serializedRecipeStepIngredientOrThrow(
  db: ApiV1WriteDb,
  recipeId: string,
  stepId: string,
  ingredientId: string,
  origin: string,
) {
  const recipe = await serializedRecipeOrThrow(db, recipeId, origin);
  const match = findSerializedIngredient(recipe, stepId, ingredientId);
  /* istanbul ignore next -- @preserve post-write reads are covered on every step ingredient write path; this is a defensive invariant tripwire. */
  if (!match) {
    throw new Error(`Recipe step ingredient ${ingredientId} was not readable after write`);
  }
  return { recipe, step: match.step, ingredient: match.ingredient };
}

function numericArraysEqual(actual: number[], expected: number[]) {
  if (actual.length !== expected.length) return false;
  return actual.every((value, index) => value === expected[index]);
}

function normalizedText(value: string) {
  return value.trim().toLowerCase();
}

function outputStepNumsForSerializedStep(step: SerializedRecipeStep) {
  return step.usingSteps.map((use) => use.outputStepNum).sort((a, b) => a - b);
}

function requestedOutputStepNums(outputStepNums: number[]) {
  return [...new Set(outputStepNums)].sort((a, b) => a - b);
}

function recipeStepOrderIsContiguous(recipe: SerializedRecipe) {
  const stepNums = recipe.steps.map((step) => step.stepNum).sort((a, b) => a - b);
  return stepNums.every((stepNum, index) => stepNum === index + 1);
}

function ingredientInputsMatch(
  actual: SerializedRecipeStep["ingredients"],
  expected: NativeRecipeStepIngredientInput[],
) {
  if (actual.length !== expected.length) return false;
  const actualKeys = actual
    .map((ingredient) => `${normalizedText(ingredient.name)}\u0000${normalizedText(ingredient.unit)}\u0000${ingredient.quantity}`)
    .sort();
  const expectedKeys = expected
    .map((ingredient) => `${normalizedText(ingredient.ingredientName)}\u0000${normalizedText(ingredient.unit)}\u0000${ingredient.quantity}`)
    .sort();
  return actualKeys.every((key, index) => key === expectedKeys[index]);
}

function stepMatchesCreateInput(step: SerializedRecipeStep, input: NativeRecipeStepCreateInput) {
  if (input.stepNum !== undefined && step.stepNum !== input.stepNum) return false;
  if (step.stepTitle !== input.stepTitle) return false;
  if (step.description !== input.description) return false;
  if (step.duration !== input.duration) return false;
  if (!numericArraysEqual(outputStepNumsForSerializedStep(step), requestedOutputStepNums(input.outputStepNums))) return false;
  if (!ingredientInputsMatch(step.ingredients, input.ingredients)) return false;
  return true;
}

function ingredientMatchesCreateInput(
  actual: SerializedRecipeStep["ingredients"][number],
  expected: NativeRecipeStepIngredientCreateInput,
) {
  return actual.quantity === expected.quantity &&
    normalizedText(actual.unit) === normalizedText(expected.unit) &&
    normalizedText(actual.name) === normalizedText(expected.ingredientName);
}

/**
 * A write made of several steps that are not one batch (an upload's cover, spoon, activation and
 * job; a create's commit and its placeholder job) records this marker after its last step.
 * Recovery answers such a write as done only with the marker, so a retry is never told about a
 * spoon, an activation or a job that did not happen.
 */
const WRITE_FINISHED_RESOURCE = {
  recipeCover: { operation: "recipes.covers", resourceType: "recipe_cover" },
  recipeImageUpload: { operation: "recipes.image.upload", resourceType: "recipe_cover" },
  recipeCreate: { operation: "recipes.create", resourceType: "recipe" },
} as const;

/**
 * The recipe's cover choice as the first try of a cook sent as the cover found it, saved before that try logs the cook.
 * It is kept under the recipe's id, where settling a stuck cover finds it (see recipe-cover-stuck.server).
 */
const COVER_CHOICE_BEFORE = { operation: "recipes.spoons.create", resourceType: SAVED_COVER_CHOICE_RESOURCE } as const;

/** How long after its key was last taken an unfinished write is taken to have stopped. */
export const UNFINISHED_WRITE_STOPPED_AFTER_MS = 30_000;

/**
 * How long after its key was last taken an unfinished upload is taken to be abandoned. An upload can
 * run for as long as its client stays connected, and up to 30 seconds after it leaves, so it gets far
 * longer than 30 seconds before its rows are undone: releasing a live upload would let its own later cleanup overwrite the retry's cover.
 */
export const ABANDONED_UPLOAD_AFTER_MS = 5 * 60_000;

function markerErrorLine(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0];
}

/**
 * Writes a finished marker, again after a transient D1 error. The marker's id is chosen before the
 * first try, so a try that runs again after its earlier try committed with the answer lost fails
 * on that marker, and finding the marker by this id says the write is in. A marker another
 * request wrote has a different id, so it still fails as taken.
 */
async function createMarker(
  db: ApiV1WriteDb,
  scope: string,
  reservation: ApiIdempotencyKey,
  marker: (typeof WRITE_FINISHED_RESOURCE)[keyof typeof WRITE_FINISHED_RESOURCE] | typeof COVER_CHOICE_BEFORE,
  resourceId: string,
  payload: string | null = null,
): Promise<void> {
  const id = crypto.randomUUID();
  await retryD1Write(
    {
      scope,
      applied: async () =>
        (await db.apiMutationTombstone.findUnique({ where: { id }, select: { id: true } })) ? true : null,
    },
    async () => {
      await db.apiMutationTombstone.create({
        data: {
          id,
          idempotencyKeyId: reservation.id,
          operation: marker.operation,
          resourceType: marker.resourceType,
          resourceId,
          payload,
        },
      });
      return true;
    },
  );
}

/**
 * Records that a cover is made and its drawing is about to be asked for. A failed marker fails the write, so a drawing
 * is never asked for without one: the retry finishes the same cover, and asks for one drawing.
 */
async function markCoverBeforeQueueing(db: ApiV1WriteDb, reservation: ApiIdempotencyKey, coverId: string): Promise<void> {
  await createMarker(db, "api_marker.cover", reservation, WRITE_FINISHED_RESOURCE.recipeCover, coverId);
}

/** The recipe's cover choice the first try found, or null when none was saved. */
async function savedCoverChoice(db: ApiV1WriteDb, reservation: ApiIdempotencyKey, recipeId: string): Promise<SpoonCoverChoice | null> {
  const saved = await findMutationTombstone(db, reservation, { ...COVER_CHOICE_BEFORE, resourceId: recipeId });
  if (!saved) return null;
  const choice = JSON.parse(saved.payload!) as Omit<SpoonCoverChoice, "updatedAt"> & { updatedAt: string };
  return { ...choice, updatedAt: new Date(choice.updatedAt) };
}

/**
 * Saves the recipe's cover choice for a later try, and answers whether this try is the first. A try that took over the
 * key is not. If the try before it saved nothing and the recipe has changed since the request first arrived, the change
 * may be the cook's newer choice, so this try saves nothing either, and none makes the photo the cover.
 */
async function saveCoverChoice(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  recipe: SpoonCoverChoice & { id: string },
): Promise<boolean> {
  const { activeCoverId, activeCoverVariant, coverMode, updatedAt } = recipe;
  const tookOver = reservation.updatedAt > reservation.createdAt;
  if (tookOver && updatedAt >= reservation.createdAt) return false;
  try {
    await createMarker(db, "api_marker.cover_choice", reservation, COVER_CHOICE_BEFORE, recipe.id,
      JSON.stringify({ activeCoverId, activeCoverVariant, coverMode, updatedAt }));
    return !tookOver;
  } catch (error) {
    if (isPrismaErrorCode(error, "P2002")) return false;
    throw error;
  }
}

/** Records it as markCoverBeforeQueueing does. False when another try of the same request already has. */
async function claimCoverDrawing(db: ApiV1WriteDb, reservation: ApiIdempotencyKey, coverId: string): Promise<boolean> {
  try {
    await markCoverBeforeQueueing(db, reservation, coverId);
    return true;
  } catch (error) {
    if (isPrismaErrorCode(error, "P2002")) return false;
    throw error;
  }
}

/**
 * Records that a multi-step write finished. A failed marker never fails the write: every step
 * has happened, so the answer is still true. Recovery, needed only if saving the response fails
 * as well, then treats the write as unfinished.
 */
async function markWriteFinished(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  marker: (typeof WRITE_FINISHED_RESOURCE)[keyof typeof WRITE_FINISHED_RESOURCE],
  resourceId: string,
): Promise<boolean> {
  try {
    await createMarker(db, "api_marker.finish", reservation, marker, resourceId);
    return true;
  } catch (error) {
    console.error("[api-v1] write_finished_mark_failed", {
      operation: marker.operation,
      error: markerErrorLine(error),
    });
    return false;
  }
}

/**
 * Removes a finished marker when a step after it failed and the write is being undone, so
 * recovery does not answer the undone write as done. Returns false, and logs, if it could not.
 */
async function unmarkWriteFinished(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  marker: (typeof WRITE_FINISHED_RESOURCE)[keyof typeof WRITE_FINISHED_RESOURCE],
): Promise<boolean> {
  try {
    // A delete by key, so it runs again after a transient D1 error.
    await retryD1Write({ scope: "api_marker.unmark" }, () => db.apiMutationTombstone.deleteMany({
      where: { idempotencyKeyId: reservation.id, operation: marker.operation, resourceType: marker.resourceType },
    }));
    return true;
  } catch (error) {
    console.error("[api-v1] write_finished_unmark_failed", {
      operation: marker.operation,
      error: markerErrorLine(error),
    });
    return false;
  }
}

/**
 * Claims the finished marker for a recovery that is about to finish the write itself. Only one
 * claim can succeed, because the marker is unique per key, resource type and resource: a
 * recovery that loses the race leaves the work to the winner. A claim that fails for any other
 * reason is logged, and recovery goes ahead without the marker.
 */
async function claimWriteFinished(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  marker: (typeof WRITE_FINISHED_RESOURCE)[keyof typeof WRITE_FINISHED_RESOURCE],
  resourceId: string,
): Promise<"claimed" | "taken" | "unmarked"> {
  try {
    await createMarker(db, "api_marker.claim", reservation, marker, resourceId);
    return "claimed";
  } catch (error) {
    if (isPrismaErrorCode(error, "P2002")) return "taken";
    console.error("[api-v1] write_finished_mark_failed", {
      operation: marker.operation,
      error: markerErrorLine(error),
    });
    return "unmarked";
  }
}

async function writeFinished(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  marker: (typeof WRITE_FINISHED_RESOURCE)[keyof typeof WRITE_FINISHED_RESOURCE],
  resourceId: string,
) {
  return Boolean(await findMutationTombstone(db, reservation, { ...marker, resourceId }));
}

async function findMutationTombstone(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { operation: string; resourceType: string; resourceId: string; parentResourceId?: string },
) {
  const tombstone = await db.apiMutationTombstone.findUnique({
    where: {
      idempotencyKeyId_resourceType_resourceId: {
        idempotencyKeyId: reservation.id,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
      },
    },
  });
  if (!tombstone || tombstone.operation !== input.operation) return null;
  if (input.parentResourceId !== undefined && tombstone.parentResourceId !== input.parentResourceId) return null;
  return tombstone;
}

async function recoverNativeRecipeCreate(
  args: ApiV1RouteArgs,
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  attempt: ApiV1RecoveryAttempt,
  input: {
    clientMutationId: string;
    origin: string;
    principalId: string;
    title: string;
    description: string | null;
    /** True when this request's own write already scheduled the placeholder. */
    placeholderScheduled: () => boolean;
  },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipe = await loadRecipeById(db, reservation.id);
  if (!recipe || recipe.chef.id !== input.principalId) return null;
  if (!await writeFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeCreate, reservation.id)) {
    // The recipe committed, but its placeholder may never have been scheduled. While the first
    // attempt may still be running (it schedules right after its commit), the retry waits; once
    // it has stopped, recovery schedules the placeholder itself, so the answer is true. Recovery
    // claims the marker first, so two late retries never both schedule (each run spends quota).
    // The key's updatedAt is when it was last taken, so a retry that took it over counts as running from then.
    const stopped = attempt.stopped || Date.now() - reservation.updatedAt.getTime() >= UNFINISHED_WRITE_STOPPED_AFTER_MS;
    if (!stopped) return null;
    const claim = await claimWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeCreate, reservation.id);
    const placeholder = claim === "taken" ? null : await db.recipeCover.findFirst({
      where: { recipeId: reservation.id, sourceType: "ai-placeholder", generationStatus: "processing" },
      select: { id: true },
    });
    if (placeholder && !input.placeholderScheduled()) {
      await scheduleApiRecipeCreatePlaceholder(args, db, {
        userId: input.principalId,
        recipeId: reservation.id,
        coverId: placeholder.id,
        title: input.title,
        description: input.description,
      });
    }
  }
  return {
    status: 201,
    data: {
      created: true,
      recipe: recipeDetail(recipe, input.origin),
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeUpdate(
  db: ApiV1WriteDb,
  _reservation: ApiIdempotencyKey,
  input: {
    clientMutationId: string;
    fields: {
      title?: string;
      description?: string | null;
      servings?: string | null;
      visibility?: RecipeVisibility;
    };
    origin: string;
    principalId: string;
    recipeId: string;
    updated: boolean;
  },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipe = await loadRecipeById(db, input.recipeId);
  if (!recipe || recipe.chef.id !== input.principalId) return null;
  if (input.fields.title !== undefined && recipe.title !== input.fields.title) return null;
  if (input.fields.description !== undefined && recipe.description !== input.fields.description) return null;
  if (input.fields.servings !== undefined && recipe.servings !== input.fields.servings) return null;
  if (input.fields.visibility !== undefined && recipe.visibility !== input.fields.visibility) return null;
  return {
    status: 200,
    data: {
      updated: input.updated,
      recipe: recipeDetail(recipe, input.origin),
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeDelete(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; principalId: string; recipeId: string },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipe = await db.recipe.findUnique({
    where: { id: input.recipeId },
    select: { id: true, chefId: true, title: true, deletedAt: true, updatedAt: true },
  });
  if (!recipe || recipe.chefId !== input.principalId || !recipe.deletedAt) return null;
  if (
    recipe.deletedAt.getTime() + IDEMPOTENCY_RECOVERY_TIMESTAMP_TOLERANCE_MS <
    reservation.createdAt.getTime()
  ) {
    return null;
  }
  // An upsert by account and recipe with fixed values, so running it again ends the same.
  const deletedAt = recipe.deletedAt;
  await retryD1Write({ scope: "api_v1.recipe_delete_tombstone" }, () => recordNativeSyncTombstone(db, {
    accountId: input.principalId,
    resourceType: "recipe",
    resourceId: recipe.id,
    title: recipe.title,
    deletedAt,
    updatedAt: recipe.updatedAt,
  }));
  return {
    status: 200,
    data: {
      deleted: true,
      recipe: {
        id: recipe.id,
        deletedAt: recipe.deletedAt.toISOString(),
        updatedAt: recipe.updatedAt.toISOString(),
      },
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeFork(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: {
    clientMutationId: string;
    origin: string;
    principalId: string;
    sourceRecipeId: string;
    titleOverride: string | null;
  },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipe = await loadRecipeById(db, reservation.id);
  if (
    !recipe ||
    recipe.chef.id !== input.principalId ||
    recipe.sourceRecipe?.id !== input.sourceRecipeId ||
    !recipe.sourceRecipe.chef
  ) {
    return null;
  }

  const baseTitle = input.titleOverride ?? recipe.sourceRecipe.title;
  return {
    status: 201,
    data: {
      fork: {
        appliedTitle: recipe.title,
        sourceChef: {
          id: recipe.sourceRecipe.chef.id,
          username: recipe.sourceRecipe.chef.username,
        },
        sourceRecipeId: recipe.sourceRecipe.id,
        titleWasSuffixed: recipe.title !== baseTitle,
      },
      recipe: recipeDetail(recipe, input.origin),
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

/**
 * Queues placeholder cover generation after a committed API create, as the website does. The
 * recipe is already saved, so a scheduling failure is logged and captured, never a failed create.
 */
async function scheduleApiRecipeCreatePlaceholder(
  args: ApiV1RouteArgs,
  db: ApiV1WriteDb,
  input: { userId: string; recipeId: string; coverId: string; title: string; description: string | null },
) {
  const waitUntil = apiV1WaitUntilFor(args);
  await runAfterRecipeSave(() => queueApiRecipePlaceholderGeneration(args, {
    db,
    ...input,
    // Like the website, let the placeholder become the active cover while the recipe has none.
    suppressAutoActivation: false,
  }), {
    env: apiV1CloudflareFor(args)?.env ?? null,
    waitUntil,
    distinctId: input.userId,
    request: args.request,
    surface: "recipe_create",
  });
}

async function handleRecipeCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeCreateBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);
  let placeholderScheduled = false;

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.create", async (db, reservation) => {
    // The create request has no cover field, so every API-created recipe starts with the same
    // AI placeholder cover the website gives a recipe made without a photo.
    const placeholderCoverId = crypto.randomUUID();
    const created = recipeWriteResultOrThrow(await createNativeRecipe(db, principal.id, parsed.data, {
      recipeId: reservation.id,
      d1: requestD1(args.context),
      placeholderCoverId,
      visibility: parsed.data.visibility ?? await cookRecipeVisibilityDefault(db, principal.id),
    }));
    await scheduleApiRecipeCreatePlaceholder(args, db, {
      userId: principal.id,
      recipeId: created.data.recipeId,
      coverId: placeholderCoverId,
      title: parsed.data.title,
      description: parsed.data.description,
    });
    placeholderScheduled = true;
    await markWriteFinished(db, reservation, WRITE_FINISHED_RESOURCE.recipeCreate, created.data.recipeId);
    const recipe = await serializedRecipeOrThrow(db, created.data.recipeId, origin);
    return {
      status: created.status,
      data: {
        created: true,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation, attempt) => recoverNativeRecipeCreate(args, db, reservation, attempt, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    title: parsed.data.title,
    description: parsed.data.description,
    placeholderScheduled: () => placeholderScheduled,
  }));
}

async function handleRecipeUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipePatchBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);
  const updated = Object.keys(parsed.data.fields).length > 0;

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.update", async (db) => {
    const result = await updateNativeRecipe(db, principal.id, recipeId, parsed.data, requestD1(args.context));
    if (!result.ok && result.code === "edit_conflict") {
      // The recipe changed after the client's expectedUpdatedAt. Nothing was written; the
      // answer carries the recipe as it is now, so the client can merge and retry.
      const current = await serializedRecipeOrThrow(db, recipeId, origin);
      throw new ApiV1Error(result.code, result.message, { ...(result.details as object), recipe: current });
    }
    const updated = recipeWriteResultOrThrow(result);
    const recipe = await serializedRecipeOrThrow(db, updated.data.recipeId, origin);
    return {
      status: updated.status,
      data: {
        updated: updated.data.updated,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeUpdate(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    fields: parsed.data.fields,
    updated,
  }));
}

async function handleRecipeDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const url = new URL(args.request.url);
  const parsed = parseNativeRecipeDeleteBody(
    body,
    args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
  );
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }

  const idempotencyBody = { clientMutationId: parsed.data.clientMutationId };
  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, parsed.data.clientMutationId, "recipes.delete", async (db) => {
    const deleted = recipeWriteResultOrThrow(await deleteNativeRecipe(db, principal.id, recipeId, requestD1(args.context)));
    return {
      status: deleted.status,
      data: {
        deleted: true,
        recipe: {
          id: deleted.data.recipe.id,
          deletedAt: deleted.data.recipe.deletedAt.toISOString(),
          updatedAt: deleted.data.recipe.updatedAt.toISOString(),
        },
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeDelete(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    principalId: principal.id,
    recipeId,
  }));
}

async function handleRecipeFork(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, sourceRecipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeForkBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.fork", async (db, reservation) => {
    const forked = recipeWriteResultOrThrow(await forkNativeRecipe(db, principal.id, sourceRecipeId, parsed.data, {
      recipeId: reservation.id,
      d1: requestD1(args.context),
    }));
    await sendApiV1Notification(args, (deps) => notifyForkOfMyRecipe(db, {
      appliedTitle: forked.data.fork.appliedTitle,
      forkerId: principal.id,
      forkedRecipeId: forked.data.recipeId,
      sourceChefId: forked.data.fork.sourceChef.id,
      sourceRecipeId: forked.data.fork.sourceRecipeId,
    }, deps));
    const recipe = await serializedRecipeOrThrow(db, forked.data.recipeId, origin);
    return {
      status: forked.status,
      data: {
        fork: forked.data.fork,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeFork(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    sourceRecipeId,
    titleOverride: parsed.data.titleOverride,
  }));
}

async function recoverNativeRecipeStepCreate(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; request: NativeRecipeStepCreateInput },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const step = findSerializedStep(recipe, reservation.id);
  if (!step || !stepMatchesCreateInput(step, input.request)) return null;
  return {
    status: 201,
    data: {
      created: true,
      step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepUpdate(
  db: ApiV1WriteDb,
  _reservation: ApiIdempotencyKey,
  input: {
    clientMutationId: string;
    origin: string;
    principalId: string;
    recipeId: string;
    stepId: string;
    fields: {
      stepTitle?: string | null;
      description?: string;
      duration?: number | null;
      outputStepNums?: number[];
    };
    updated: boolean;
  },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const step = findSerializedStep(recipe, input.stepId);
  if (!step) return null;
  if (input.fields.stepTitle !== undefined && step.stepTitle !== input.fields.stepTitle) return null;
  if (input.fields.description !== undefined && step.description !== input.fields.description) return null;
  if (input.fields.duration !== undefined && step.duration !== input.fields.duration) return null;
  if (
    input.fields.outputStepNums !== undefined &&
    !numericArraysEqual(
      outputStepNumsForSerializedStep(step),
      requestedOutputStepNums(input.fields.outputStepNums),
    )
  ) {
    return null;
  }
  return {
    status: 200,
    data: {
      updated: input.updated,
      step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepDelete(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; stepId: string },
): Promise<ApiV1IdempotentMutationResult | null> {
  const tombstone = await findMutationTombstone(db, reservation, {
    operation: "recipes.steps.delete",
    resourceType: "recipe_step",
    resourceId: input.stepId,
    parentResourceId: input.recipeId,
  });
  if (!tombstone) return null;

  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  if (findSerializedStep(recipe, input.stepId)) return null;
  return {
    status: 200,
    data: {
      deleted: true,
      step: { id: input.stepId },
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepIngredientCreate(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; stepId: string; request: NativeRecipeStepIngredientCreateInput },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const match = findSerializedIngredient(recipe, input.stepId, reservation.id);
  if (!match || !ingredientMatchesCreateInput(match.ingredient, input.request)) return null;
  return {
    status: 201,
    data: {
      created: true,
      ingredient: match.ingredient,
      step: match.step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepIngredientDelete(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; stepId: string; ingredientId: string },
): Promise<ApiV1IdempotentMutationResult | null> {
  const tombstone = await findMutationTombstone(db, reservation, {
    operation: "recipes.steps.ingredients.delete",
    resourceType: "recipe_step_ingredient",
    resourceId: input.ingredientId,
    parentResourceId: input.stepId,
  });
  if (!tombstone) return null;

  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const step = findSerializedStep(recipe, input.stepId);
  if (!step || step.ingredients.some((ingredient) => ingredient.id === input.ingredientId)) return null;
  return {
    status: 200,
    data: {
      deleted: true,
      ingredient: { id: input.ingredientId },
      step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepReorder(
  db: ApiV1WriteDb,
  reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; stepId: string; toStepNum: number },
): Promise<ApiV1IdempotentMutationResult | null> {
  const tombstone = await findMutationTombstone(db, reservation, {
    operation: "recipes.steps.reorder",
    resourceType: "recipe_step_reorder",
    resourceId: input.stepId,
    parentResourceId: input.recipeId,
  });
  if (!tombstone?.payload) return null;
  let payload: { toStepNum?: unknown; reordered?: unknown };
  try {
    payload = JSON.parse(tombstone.payload) as { toStepNum?: unknown; reordered?: unknown };
  } catch {
    return null;
  }
  if (payload.toStepNum !== input.toStepNum || typeof payload.reordered !== "boolean") return null;

  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const step = findSerializedStep(recipe, input.stepId);
  if (!step || step.stepNum !== input.toStepNum || !recipeStepOrderIsContiguous(recipe)) return null;
  return {
    status: 200,
    data: {
      reordered: payload.reordered,
      step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function recoverNativeRecipeStepOutputUses(
  db: ApiV1WriteDb,
  _reservation: ApiIdempotencyKey,
  input: { clientMutationId: string; origin: string; principalId: string; recipeId: string; stepId: string; outputStepNums: number[] },
): Promise<ApiV1IdempotentMutationResult | null> {
  const recipeRow = await loadRecipeById(db, input.recipeId);
  if (!recipeRow || recipeRow.chef.id !== input.principalId) return null;
  const recipe = recipeDetail(recipeRow, input.origin);
  const step = findSerializedStep(recipe, input.stepId);
  if (!step) return null;
  if (!numericArraysEqual(
    outputStepNumsForSerializedStep(step),
    requestedOutputStepNums(input.outputStepNums),
  )) {
    return null;
  }
  return {
    status: 200,
    data: {
      replaced: true,
      step,
      recipe,
      mutation: { clientMutationId: input.clientMutationId, replayed: false },
    },
  };
}

async function handleRecipeStepCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeStepCreateBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.steps.create", async (db, reservation) => {
    const created = recipeStepResultOrThrow(await createNativeRecipeStep(db, principal.id, recipeId, parsed.data, { stepId: reservation.id, d1: requestD1(args.context) }));
    const { recipe, step } = await serializedRecipeStepOrThrow(db, created.data.recipeId, created.data.stepId, origin);
    return {
      status: created.status,
      data: {
        created: true,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepCreate(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    request: parsed.data,
  }));
}

async function handleRecipeStepUpdate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, stepId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeStepPatchBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);
  const updated = Object.keys(parsed.data.fields).length > 0;

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.steps.update", async (db) => {
    const saved = recipeStepResultOrThrow(await updateNativeRecipeStep(db, principal.id, recipeId, stepId, parsed.data, { d1: requestD1(args.context) }));
    const { recipe, step } = await serializedRecipeStepOrThrow(db, saved.data.recipeId, saved.data.stepId, origin);
    return {
      status: saved.status,
      data: {
        updated: saved.data.updated,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepUpdate(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId,
    fields: parsed.data.fields,
    updated,
  }));
}

async function handleRecipeStepDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, stepId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const url = new URL(args.request.url);
  const parsed = parseNativeRecipeStepDeleteBody(
    body,
    args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
  );
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }

  const origin = publicContentOrigin(args);
  const idempotencyBody = { clientMutationId: parsed.data.clientMutationId };
  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, parsed.data.clientMutationId, "recipes.steps.delete", async (db, reservation) => {
    const deleted = recipeStepResultOrThrow(await deleteNativeRecipeStep(db, principal.id, recipeId, stepId, {
      tombstone: { idempotencyKeyId: reservation.id, operation: "recipes.steps.delete" },
      d1: requestD1(args.context),
    }));
    const recipe = await serializedRecipeOrThrow(db, deleted.data.recipeId, origin);
    return {
      status: deleted.status,
      data: {
        deleted: true,
        step: deleted.data.step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepDelete(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId,
  }));
}

async function handleRecipeStepIngredientCreate(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, stepId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeStepIngredientCreateBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.steps.ingredients.create", async (db, reservation) => {
    const created = recipeStepResultOrThrow(await createNativeRecipeStepIngredient(db, principal.id, recipeId, stepId, parsed.data, { ingredientId: reservation.id, d1: requestD1(args.context) }));
    const { recipe, step, ingredient } = await serializedRecipeStepIngredientOrThrow(db, created.data.recipeId, created.data.stepId, created.data.ingredientId, origin);
    return {
      status: created.status,
      data: {
        created: true,
        ingredient,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepIngredientCreate(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId,
    request: parsed.data,
  }));
}

async function handleRecipeStepIngredientDelete(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string, stepId: string, ingredientId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const url = new URL(args.request.url);
  const parsed = parseNativeRecipeStepIngredientDeleteBody(
    body,
    args.request.headers.get("X-Client-Mutation-Id") ?? url.searchParams.get("clientMutationId"),
  );
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }

  const origin = publicContentOrigin(args);
  const idempotencyBody = { clientMutationId: parsed.data.clientMutationId };
  return await runIdempotentApiV1Mutation(args, requestId, principal, idempotencyBody, parsed.data.clientMutationId, "recipes.steps.ingredients.delete", async (db, reservation) => {
    const deleted = recipeStepResultOrThrow(await deleteNativeRecipeStepIngredient(db, principal.id, recipeId, stepId, ingredientId, {
      tombstone: { idempotencyKeyId: reservation.id, operation: "recipes.steps.ingredients.delete" },
      d1: requestD1(args.context),
    }));
    const recipe = await serializedRecipeOrThrow(db, deleted.data.recipeId, origin);
    const step = findSerializedStep(recipe, deleted.data.stepId);
    if (!step) {
      throw new Error(`Recipe step ${deleted.data.stepId} was not readable after ingredient delete`);
    }
    return {
      status: deleted.status,
      data: {
        deleted: true,
        ingredient: deleted.data.ingredient,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepIngredientDelete(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId,
    ingredientId,
  }));
}

async function handleRecipeStepReorder(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeStepReorderBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.steps.reorder", async (db, reservation) => {
    const reordered = recipeStepResultOrThrow(await reorderNativeRecipeStep(db, principal.id, recipeId, parsed.data, {
      tombstone: { idempotencyKeyId: reservation.id, operation: "recipes.steps.reorder" },
      d1: requestD1(args.context),
    }));
    const { recipe, step } = await serializedRecipeStepOrThrow(db, reordered.data.recipeId, reordered.data.stepId, origin);
    return {
      status: reordered.status,
      data: {
        reordered: reordered.data.reordered,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepReorder(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId: parsed.data.stepId,
    toStepNum: parsed.data.toStepNum,
  }));
}

async function handleRecipeStepOutputUsesReplace(args: ApiV1RouteArgs, requestId: string, principal: ApiPrincipal, recipeId: string) {
  const body = await parseApiV1JsonBody(args.request);
  const parsed = parseNativeRecipeStepOutputUsesBody(body);
  if (!parsed.ok) {
    throw new ApiV1Error(parsed.code, parsed.message, parsed.details);
  }
  const origin = publicContentOrigin(args);

  return await runIdempotentApiV1Mutation(args, requestId, principal, body, parsed.data.clientMutationId, "recipes.steps.output-uses.replace", async (db) => {
    const replaced = recipeStepResultOrThrow(await replaceNativeRecipeStepOutputUses(db, principal.id, recipeId, parsed.data, { d1: requestD1(args.context) }));
    const { recipe, step } = await serializedRecipeStepOrThrow(db, replaced.data.recipeId, replaced.data.stepId, origin);
    return {
      status: replaced.status,
      data: {
        replaced: replaced.data.replaced,
        step,
        recipe,
        mutation: { clientMutationId: parsed.data.clientMutationId, replayed: false },
      },
    };
  }, (db, reservation) => recoverNativeRecipeStepOutputUses(db, reservation, {
    clientMutationId: parsed.data.clientMutationId,
    origin,
    principalId: principal.id,
    recipeId,
    stepId: parsed.data.inputStepId,
    outputStepNums: parsed.data.outputStepNums,
  }));
}

function credentialMetadata(credential: ApiCredential) {
  return {
    id: credential.id,
    name: credential.name,
    tokenPrefix: credential.tokenPrefix,
    scopes: expandCredentialScopes(credential.scopes),
    createdAt: credential.createdAt.toISOString(),
    updatedAt: credential.updatedAt.toISOString(),
    lastUsedAt: credential.lastUsedAt?.toISOString() ?? null,
    revokedAt: credential.revokedAt?.toISOString() ?? null,
    expiresAt: credential.expiresAt?.toISOString() ?? null,
  };
}

function assertKnownFields(body: Record<string, unknown>, allowed: readonly string[]) {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(body).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    throw new ApiV1Error("validation_error", "Unknown request body fields", { fields: unknown });
  }
}

function hasOwnField(body: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field);
}

/** Rejects a write whose text carries a term from the objectionable-content filter. */
function acceptableText(value: string, field: string): string {
  if (containsObjectionableContent(value)) {
    throw new ApiV1Error("validation_error", `${field}: ${OBJECTIONABLE_CONTENT_MESSAGE}`);
  }
  return value;
}

function nonblankString(value: unknown, field: string, maxLength = MAX_SHORT_TEXT_LENGTH) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiV1Error("validation_error", `${field} must be a nonblank string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new ApiV1Error("validation_error", `${field} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function normalizeCreateTokenScopes(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return normalizeScopesOrInvalidScope(value);
  if (Array.isArray(value) && value.every((scope) => typeof scope === "string")) {
    return normalizeScopesOrInvalidScope(value);
  }
  throw new ApiV1Error("validation_error", "scopes must be a string or string array");
}

function normalizeScopesOrInvalidScope(scopes: string | string[]) {
  try {
    return normalizeCredentialScopes(scopes);
  } catch (error) {
    const { message } = error as Error;
    throw new ApiV1Error("invalid_scope", message);
  }
}

function bearerDefaultCreateScopes(principal: ApiPrincipal) {
  return principal.scopes.filter((scope) => scope !== "offline_access").sort();
}

function assertBearerScopeSubset(principal: ApiPrincipal, storedScopes: string) {
  if (principal.source !== "bearer") return;
  const requestedScopes = expandCredentialScopes(storedScopes);
  const callerScopes = new Set(principal.scopes.filter((scope) => scope !== "offline_access"));
  const missing = requestedScopes.filter((scope) => !callerScopes.has(scope));
  if (missing.length > 0) {
    throw new ApiV1Error("insufficient_scope", "Cannot create a token with scopes outside the caller's scopes", { scopes: missing });
  }
}

function optionalNativeAppleText(body: Record<string, unknown>, field: string, maxLength: number): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ApiV1Error("validation_error", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new ApiV1Error("validation_error", `${field} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function nativeSignInTokenPayload(
  clientId: string,
  tokens: Awaited<ReturnType<typeof handleNativeAppleSignIn>>["tokens"],
) {
  return {
    client_id: clientId,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    scope: tokens.scope,
  };
}

/** Sign out everywhere or a password change landed part way through a native sign-in. */
function revokedDuringSignIn(error: unknown): boolean {
  return error instanceof OAuthError && error.reason === "revoked_by_user";
}

/** Optional client fields the native sign-in exchanges accept, for sign-in telemetry only. */
const NATIVE_SIGN_IN_CLIENT_FIELDS = ["platform", "appVersion", "installId"] as const;

function nativeSignInClient(body: Record<string, unknown>): SignInClient {
  const platform = optionalNativeTelemetryEnum(body.platform, "platform", NATIVE_TELEMETRY_PLATFORMS);
  return {
    platform: platform === "ios" || platform === "macos" ? platform : "native",
    appVersion: optionalNullableString(body.appVersion, "appVersion", 40),
    installId: optionalNativeInstallId(body.installId),
  };
}

/**
 * One native sign-in attempt's outcome. The handler fills in the client and, for a password
 * attempt, the account the identifier matched; it reports success itself, and anything that
 * escapes it (a validation error, a bad credential, a fault) is reported as a failure once.
 */
interface NativeSignInOutcome {
  client: SignInClient;
  matchedUserId: string | null;
  succeeded(userId: string, newAccount: boolean): void;
  failed(reason: string): void;
}

/** Sends each sign-in event once the app's proof is read, with what it said. */
function nativeSignInSinks(args: ApiV1RouteArgs, proof: Promise<AppProof>): { capture: SignInEventCapture; identify: SignInIdentifyCapture } {
  const env = apiV1CloudflareFor(args)?.env as PostHogServerEnv | undefined;
  const ignore = () => undefined;
  if (!env) return { capture: ignore, identify: ignore };
  const config = resolvePostHogServerConfig(env);
  const waitUntil = apiV1WaitUntilFor(args);
  const schedule = (task: Promise<void>) => waitUntil?.(task);
  return {
    capture: (event, distinctId, properties) => schedule(proof.then((app_proof) => (
      captureEvent(config, { event, distinctId, properties: { ...properties, app_proof, app_proof_reason: appProofReason(args.request) } })
    ))),
    identify: (distinctId, anonDistinctId) => schedule(captureIdentify(config, { distinctId, anonDistinctId })),
  };
}

function nativeSignInFailureReason(error: unknown): string {
  if (error instanceof ApiV1Error) {
    const details = error.details as { providerCode?: unknown } | undefined;
    return typeof details?.providerCode === "string" ? details.providerCode : error.code;
  }
  return "unexpected_error";
}

async function withNativeSignInOutcome(
  args: ApiV1RouteArgs,
  method: SignInOutcomeMethod,
  handle: (outcome: NativeSignInOutcome) => Promise<Response>,
): Promise<Response> {
  // Runs beside the sign-in, and starts before the handler reads the body they share.
  const proof = checkAppProof(args.request, spoonjoyAppAttestId(args.context.cloudflare?.env), () => getRequestDb(args.context));
  const { capture, identify } = nativeSignInSinks(args, proof);
  const accountSignIns: Promise<void>[] = [];
  let reported = false;
  const outcome: NativeSignInOutcome = {
    client: { platform: "native" },
    matchedUserId: null,
    succeeded(userId, newAccount) {
      reported = true;
      recordSignInSucceeded(capture, { method, ...outcome.client, userId, newAccount }, identify);
      accountSignIns.push(recordAccountSignIn(apiV1CloudflareFor(args)?.env as AccountActivityEnv | undefined, userId, method));
    },
    failed(reason) {
      reported = true;
      recordSignInFailed(capture, { method, ...outcome.client, failureReason: reason, matchedUserId: outcome.matchedUserId });
    },
  };
  try {
    return withAppProofAnswer(await handle(outcome), await proof);
  } catch (error) {
    if (!reported) outcome.failed(nativeSignInFailureReason(error));
    if (error instanceof ApiV1Error) error.appProof = await proof;
    throw error;
  } finally {
    await Promise.all(accountSignIns);
  }
}

function requireAppAttestId(args: ApiV1RouteArgs) {
  const app = spoonjoyAppAttestId(args.context.cloudflare?.env);
  if (!app) throw new ApiV1Error("not_found", "This server doesn't check the Spoonjoy app");
  return app;
}

async function handleNativeAppChallengeRequest(args: ApiV1RouteArgs, requestId: string) {
  requireAppAttestId(args);
  const challenge = await createAppAttestChallenge(await getRequestDb(args.context));
  return withApiV1Telemetry(
    apiV1SamePartyPrivateSuccess(requestId, { challenge, expiresInSeconds: APP_ATTEST_CHALLENGE_MS / 1000 }, 201, {}),
    { idempotencyOutcome: "none" },
  );
}

async function handleNativeAppKeyRequest(args: ApiV1RouteArgs, requestId: string) {
  const app = requireAppAttestId(args);
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["key", "challenge", "attestation"]);
  const offered = {
    key: nonblankString(body.key, "key", 128),
    challenge: nonblankString(body.challenge, "challenge", 128),
    attestation: nonblankString(body.attestation, "attestation", 20_000),
  };
  const kept = await keepAppAttestKey(await getRequestDb(args.context), app, offered);
  return withApiV1Telemetry(apiV1SamePartyPrivateSuccess(requestId, { kept }, 201, {}), { idempotencyOutcome: "none" });
}

async function handleNativeAppleSignInRequest(args: ApiV1RouteArgs, requestId: string, outcome: NativeSignInOutcome) {
  const authRateLimit = await enforceAuthRateLimit(args.request, args.context.cloudflare?.env?.AUTH_IP_RATE_LIMITER);
  if (!authRateLimit.allowed) {
    outcome.failed("rate_limited");
    const response = apiV1SamePartyErrorResponse(
      requestId,
      new ApiV1Error("rate_limited", "Too many requests. Try again later.", {
        retryAfterSeconds: authRateLimit.retryAfterSeconds,
        scope: authRateLimit.scope,
      }),
    );
    return withApiV1Telemetry(response, {
      errorCode: "rate_limited",
      rateLimitScope: authRateLimit.scope,
    });
  }

  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["identityToken", "rawNonce", "email", "fullName", ...NATIVE_SIGN_IN_CLIENT_FIELDS]);
  outcome.client = nativeSignInClient(body);
  const identityToken = nonblankString(body.identityToken, "identityToken", 8192);
  const rawNonce = nonblankString(body.rawNonce, "rawNonce", 256);
  const email = optionalNativeAppleText(body, "email", 320);
  const fullName = optionalNativeAppleText(body, "fullName", 320);
  const db = await getRequestDb(args.context);

  try {
    const result = await handleNativeAppleSignIn(
      db,
      { identityToken, rawNonce, email, fullName },
      getAppleNativeAuthConfig((args.context.cloudflare?.env ?? {}) as OAuthEnv),
      {
        issuer: resolveIssuerOrigin(args.request.url, args.context.cloudflare?.env?.SPOONJOY_BASE_URL),
        d1: requestD1(args.context),
        env: args.context.cloudflare?.env,
      },
    );
    outcome.succeeded(result.userId, result.action === "user_created");
    return withApiV1Telemetry(
      apiV1SamePartyPrivateSuccess(requestId, {
        action: result.action,
        userId: result.userId,
        ...nativeSignInTokenPayload(result.clientId, result.tokens),
      }, 201, TOKEN_RESPONSE_HEADERS),
      { idempotencyOutcome: "none" },
    );
  } catch (error) {
    if (error instanceof NativeAppleAuthError) {
      const code = error.status === 401 ? "invalid_token" : "validation_error";
      throw new ApiV1Error(code, error.message, {
        providerCode: error.code,
        // The app sends this back with its next sign-in by another method, which links Apple then.
        ...(error.pendingLink
          ? {
              pendingAppleLinkToken: error.pendingLink.token,
              pendingAppleLinkExpiresAt: error.pendingLink.expiresAt.toISOString(),
            }
          : {}),
      });
    }
    if (revokedDuringSignIn(error)) {
      throw new ApiV1Error("validation_error", "Your account was signed out everywhere while you were signing in. Try again.", {
        providerCode: "sign_in_interrupted",
      });
    }
    if (error instanceof Error && error.message.startsWith("Missing required environment variable")) {
      throw new ApiV1Error("validation_error", "Native Apple sign-in is not configured", { providerCode: "apple_native_unconfigured" });
    }
    throw error;
  }
}

async function handleNativePasswordSignInRequest(args: ApiV1RouteArgs, requestId: string, outcome: NativeSignInOutcome) {
  const authRateLimit = await enforceAuthRateLimit(args.request, args.context.cloudflare?.env?.AUTH_IP_RATE_LIMITER);
  if (!authRateLimit.allowed) {
    outcome.failed("rate_limited");
    const response = apiV1SamePartyErrorResponse(
      requestId,
      new ApiV1Error("rate_limited", "Too many requests. Try again later.", {
        retryAfterSeconds: authRateLimit.retryAfterSeconds,
        scope: authRateLimit.scope,
      }),
    );
    return withApiV1Telemetry(response, {
      errorCode: "rate_limited",
      rateLimitScope: authRateLimit.scope,
    });
  }

  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["emailOrUsername", "password", "pendingAppleLinkToken", ...NATIVE_SIGN_IN_CLIENT_FIELDS]);
  outcome.client = nativeSignInClient(body);
  const emailOrUsername = nonblankString(body.emailOrUsername, "emailOrUsername", 320);
  const password = nonblankString(body.password, "password", 1024);
  const pendingAppleLinkToken = optionalNativeAppleText(body, "pendingAppleLinkToken", 128);
  const db = await getRequestDb(args.context);

  try {
    const result = await handleNativePasswordSignIn(
      db,
      { emailOrUsername, password },
      { issuer: resolveIssuerOrigin(args.request.url, args.context.cloudflare?.env?.SPOONJOY_BASE_URL) },
    );
    outcome.succeeded(result.userId, false);
    // An Apple sign-in on this device that found no account left a pending link: connect it now.
    const appleLink = pendingAppleLinkToken
      ? await claimPendingAppleLink(db, pendingAppleLinkToken, result.userId)
      : null;
    return withApiV1Telemetry(
      apiV1SamePartyPrivateSuccess(requestId, {
        action: result.action,
        userId: result.userId,
        ...(appleLink ? { appleLink } : {}),
        ...nativeSignInTokenPayload(result.clientId, result.tokens),
      }, 201, TOKEN_RESPONSE_HEADERS),
      { idempotencyOutcome: "none" },
    );
  } catch (error) {
    if (error instanceof NativePasswordAuthError) {
      outcome.matchedUserId = await lookupUserIdByEmailOrUsername(db, emailOrUsername);
      const code = error.status === 401 ? "invalid_token" : "validation_error";
      throw new ApiV1Error(code, error.message, { providerCode: error.code });
    }
    if (revokedDuringSignIn(error)) {
      // A password change since the check makes this a failed sign-in; sign out everywhere alone
      // leaves the password right, so ask the chef to try again.
      if (await authenticateUserByEmailOrUsername(db, emailOrUsername, password)) {
        throw new ApiV1Error("validation_error", "Your account was signed out everywhere while you were signing in. Try again.", {
          providerCode: "sign_in_interrupted",
        });
      }
      throw new ApiV1Error("invalid_token", "Invalid username/email or password.", { providerCode: "invalid_credentials" });
    }
    throw error;
  }
}

async function handleNativeTelemetryRequest(args: ApiV1RouteArgs, requestId: string, authenticated: ApiPrincipal | null) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, [
    "event",
    "stage",
    "environment",
    "platform",
    "appVersion",
    "buildNumber",
    "route",
    "errorType",
    "requestId",
    "status",
    "apiCode",
    "retry",
    "accountBound",
    "hasRenderableCacheContent",
    "recipes",
    "cookbooks",
    "shoppingItems",
    "queuedMutations",
    "intentName",
    "intentActionKind",
    "intentOutcome",
    "intentReturnsValue",
    "intentQueuedMutationId",
    "intentQueuedMutationKind",
    "intentOpensUrl",
    "authProvider",
    "authPhase",
    "authOutcome",
    "authDiagnosticCode",
    "authSessionState",
    "authCredentialPresent",
    "authIdentityTokenPresent",
    "authRawNoncePresent",
    "authEmailPresent",
    "authFullNamePresent",
    "authOAuthStatePresent",
    "authRedirectScheme",
    "authRedirectHost",
    "searchScope",
    "searchQueryLength",
    "searchResultCount",
    "durationMilliseconds",
    "installId",
  ]);

  const nativeEvent = nativeTelemetryEvent(body.event);
  const installId = optionalNativeInstallId(body.installId);
  const environment = nativeTelemetryEnvironment(body.environment, args);
  const platform = optionalNativeTelemetryEnum(body.platform, "platform", NATIVE_TELEMETRY_PLATFORMS);
  const payload = {
    native_event: nativeEvent,
    stage: optionalNullableString(body.stage, "stage", 80),
    environment,
    platform,
    app_version: optionalNullableString(body.appVersion, "appVersion", 40),
    build_number: optionalNullableString(body.buildNumber, "buildNumber", 40),
    route: optionalNullableString(body.route, "route", 80),
    error_type: optionalNullableString(body.errorType, "errorType", 80),
    native_request_id: optionalNullableString(body.requestId, "requestId", 160),
    http_status: optionalNativeTelemetryInteger(body.status, "status", 100, 599),
    api_error_code: optionalNullableString(body.apiCode, "apiCode", 80),
    retry: optionalNullableString(body.retry, "retry", 80),
    account_bound: optionalNativeTelemetryBoolean(body.accountBound, "accountBound"),
    has_renderable_cache_content: optionalNativeTelemetryBoolean(body.hasRenderableCacheContent, "hasRenderableCacheContent"),
    recipe_count: optionalNativeTelemetryInteger(body.recipes, "recipes", 0, 100_000),
    cookbook_count: optionalNativeTelemetryInteger(body.cookbooks, "cookbooks", 0, 100_000),
    shopping_item_count: optionalNativeTelemetryInteger(body.shoppingItems, "shoppingItems", 0, 100_000),
    queued_mutation_count: optionalNativeTelemetryInteger(body.queuedMutations, "queuedMutations", 0, 100_000),
    intent_name: optionalNullableString(body.intentName, "intentName", 120),
    intent_action_kind: optionalNullableString(body.intentActionKind, "intentActionKind", 80),
    intent_outcome: optionalNullableString(body.intentOutcome, "intentOutcome", 40),
    intent_returns_value: optionalNativeTelemetryBoolean(body.intentReturnsValue, "intentReturnsValue"),
    intent_queued_mutation_id: optionalNullableString(body.intentQueuedMutationId, "intentQueuedMutationId", 160),
    intent_queued_mutation_kind: optionalNullableString(body.intentQueuedMutationKind, "intentQueuedMutationKind", 80),
    intent_opens_url: optionalNullableString(body.intentOpensUrl, "intentOpensUrl", 320),
    auth_provider: optionalNullableString(body.authProvider, "authProvider", 80),
    auth_phase: optionalNullableString(body.authPhase, "authPhase", 120),
    auth_outcome: optionalNullableString(body.authOutcome, "authOutcome", 40),
    auth_diagnostic_code: optionalNullableString(body.authDiagnosticCode, "authDiagnosticCode", 120),
    auth_session_state: optionalNullableString(body.authSessionState, "authSessionState", 80),
    auth_credential_present: optionalNativeTelemetryBoolean(body.authCredentialPresent, "authCredentialPresent"),
    auth_identity_token_present: optionalNativeTelemetryBoolean(body.authIdentityTokenPresent, "authIdentityTokenPresent"),
    auth_raw_nonce_present: optionalNativeTelemetryBoolean(body.authRawNoncePresent, "authRawNoncePresent"),
    auth_email_present: optionalNativeTelemetryBoolean(body.authEmailPresent, "authEmailPresent"),
    auth_full_name_present: optionalNativeTelemetryBoolean(body.authFullNamePresent, "authFullNamePresent"),
    auth_oauth_state_present: optionalNativeTelemetryBoolean(body.authOAuthStatePresent, "authOAuthStatePresent"),
    auth_redirect_scheme: optionalNullableString(body.authRedirectScheme, "authRedirectScheme", 40),
    auth_redirect_host: optionalNullableString(body.authRedirectHost, "authRedirectHost", 160),
    search_scope: optionalNativeTelemetryEnum(body.searchScope, "searchScope", NATIVE_TELEMETRY_SEARCH_SCOPES),
    search_query_length: optionalNativeTelemetryInteger(body.searchQueryLength, "searchQueryLength", 0, 100_000),
    search_result_count: optionalNativeTelemetryInteger(body.searchResultCount, "searchResultCount", 0, 100_000),
    duration_milliseconds: optionalNativeTelemetryInteger(body.durationMilliseconds, "durationMilliseconds", 0, 86_400_000),
    install_id: installId,
    server_request_id: requestId,
  };

  const env = args.context.cloudflare?.env as PostHogServerEnv | undefined;
  if (env) {
    const task = captureEvent(resolvePostHogServerConfig(env), {
      event: "spoonjoy.native.telemetry",
      distinctId: nativeDistinctId(authenticated, installId),
      properties: payload,
    });
    const launch = appLaunchFrom(payload);
    const watch = launch ? args.context.cloudflare?.env?.LAUNCH_WATCH : undefined;
    const told = watch
      ?.fetch("https://launch-watch/launches", { method: "POST", body: JSON.stringify(launch) })
      .catch((error: unknown) => console.error("launch watch didn't answer", error));
    const waitUntil = apiV1WaitUntilFor(args);
    if (waitUntil) {
      waitUntil(Promise.all([task, told]));
    } else {
      await Promise.all([task, told]);
    }
  }

  return withApiV1Telemetry(
    authenticated
      ? apiV1PrivateSuccess(requestId, { accepted: true }, 202)
      : apiV1Success(requestId, { accepted: true }, 202),
    { operation: "native.telemetry.capture", idempotencyOutcome: "none" },
  );
}

/** PostHog distinct id for a native report: the account when signed in, else the install, else the shared anonymous id. */
function nativeDistinctId(authenticated: ApiPrincipal | null, installId: string | null): string {
  if (authenticated) return authenticated.id;
  return installId ? `native_install:${installId}` : "anonymous_native_app";
}

function optionalNativeInstallId(value: unknown): string | null {
  const installId = optionalNullableString(value, "installId", 64);
  if (installId !== null && !NATIVE_INSTALL_ID_PATTERN.test(installId)) {
    throw new ApiV1Error("validation_error", "installId must be 8 to 64 letters, digits, or hyphens");
  }
  return installId;
}

/**
 * MetricKit crash and hang summaries from the Apple apps. Only system-generated
 * fields are accepted (codes, signal, termination reason, unsymbolicated frames as
 * binary name + offset), never exception messages or user content.
 */
async function handleNativeDiagnosticsRequest(args: ApiV1RouteArgs, requestId: string, authenticated: ApiPrincipal | null) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, [
    "kind",
    "diagnosticId",
    "installId",
    "environment",
    "platform",
    "appVersion",
    "buildNumber",
    "osVersion",
    "deviceModel",
    "timestampBegin",
    "timestampEnd",
    "exceptionType",
    "exceptionCode",
    "signal",
    "terminationReason",
    "hangDurationMilliseconds",
    "frames",
  ]);

  const kind = nonblankString(body.kind, "kind", 20);
  if (!NATIVE_DIAGNOSTIC_KINDS.has(kind)) {
    throw new ApiV1Error("validation_error", "kind must be crash or hang");
  }
  const installId = optionalNativeInstallId(body.installId);
  const frames = nativeDiagnosticFrames(body.frames);
  const payload = {
    diagnostic_kind: kind,
    diagnostic_id: nonblankString(body.diagnosticId, "diagnosticId", 80),
    install_id: installId,
    environment: nativeTelemetryEnvironment(body.environment, args),
    platform: optionalNativeTelemetryEnum(body.platform, "platform", NATIVE_TELEMETRY_PLATFORMS),
    app_version: optionalNullableString(body.appVersion, "appVersion", 40),
    build_number: optionalNullableString(body.buildNumber, "buildNumber", 40),
    os_version: optionalNullableString(body.osVersion, "osVersion", 80),
    device_model: optionalNullableString(body.deviceModel, "deviceModel", 80),
    timestamp_begin: optionalNativeDiagnosticTimestamp(body.timestampBegin, "timestampBegin"),
    timestamp_end: optionalNativeDiagnosticTimestamp(body.timestampEnd, "timestampEnd"),
    exception_type: optionalNativeTelemetryInteger(body.exceptionType, "exceptionType", 0, 1_000_000),
    exception_code: optionalNullableString(body.exceptionCode, "exceptionCode", 40),
    signal: optionalNativeTelemetryInteger(body.signal, "signal", 0, 1_000),
    termination_reason: optionalNullableString(body.terminationReason, "terminationReason", 300),
    hang_duration_milliseconds: optionalNativeTelemetryInteger(body.hangDurationMilliseconds, "hangDurationMilliseconds", 0, 86_400_000),
    frame_count: frames.length,
    top_frame: frames[0] ?? null,
    frames,
    server_request_id: requestId,
  };

  const env = args.context.cloudflare?.env as PostHogServerEnv | undefined;
  if (env) {
    const task = captureEvent(resolvePostHogServerConfig(env), {
      event: kind === "crash" ? "spoonjoy.native.crash" : "spoonjoy.native.hang",
      distinctId: nativeDistinctId(authenticated, installId),
      properties: payload,
    });
    const waitUntil = apiV1WaitUntilFor(args);
    if (waitUntil) {
      waitUntil(task);
    } else {
      await task;
    }
  }

  return withApiV1Telemetry(
    authenticated
      ? apiV1PrivateSuccess(requestId, { accepted: true }, 202)
      : apiV1Success(requestId, { accepted: true }, 202),
    { operation: "native.diagnostics.capture", idempotencyOutcome: "none" },
  );
}

function optionalNativeDiagnosticTimestamp(value: unknown, field: string): string | null {
  const text = optionalNullableString(value, field, 40);
  if (text !== null && Number.isNaN(Date.parse(text))) {
    throw new ApiV1Error("validation_error", `${field} must be an ISO-8601 timestamp`);
  }
  return text;
}

/** Flatten frames to `binary+0xoffset [uuid]` strings, since PostHog properties cannot nest objects. */
function nativeDiagnosticFrames(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > NATIVE_DIAGNOSTIC_MAX_FRAMES) {
    throw new ApiV1Error("validation_error", `frames must be an array of at most ${NATIVE_DIAGNOSTIC_MAX_FRAMES} frames`);
  }
  return value.map((frame, index) => {
    const field = `frames[${index}]`;
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
      throw new ApiV1Error("validation_error", `${field} must be an object`);
    }
    const record = frame as Record<string, unknown>;
    assertKnownFields(record, ["binaryName", "binaryUUID", "offsetIntoBinaryTextSegment"]);
    const binaryName = nonblankString(record.binaryName, `${field}.binaryName`, 120);
    const binaryUUID = optionalNullableString(record.binaryUUID, `${field}.binaryUUID`, 40);
    const offset = optionalNativeTelemetryInteger(
      record.offsetIntoBinaryTextSegment,
      `${field}.offsetIntoBinaryTextSegment`,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    if (offset === null) {
      throw new ApiV1Error("validation_error", `${field}.offsetIntoBinaryTextSegment is required`);
    }
    return `${binaryName}+0x${offset.toString(16)}${binaryUUID ? ` [${binaryUUID}]` : ""}`;
  });
}

function nativeTelemetryEvent(value: unknown): NativeTelemetryEventName {
  const event = nonblankString(value, "event", 80);
  if (!NATIVE_TELEMETRY_EVENTS.has(event as NativeTelemetryEventName)) {
    throw new ApiV1Error("validation_error", "event is not a supported native telemetry event");
  }
  return event as NativeTelemetryEventName;
}

function nativeTelemetryEnvironment(value: unknown, args: ApiV1RouteArgs): "local" | "preview" | "production" {
  if (value === undefined || value === null) return nativeSyncEnvironment(args);
  const environment = nonblankString(value, "environment", 40);
  if (!NATIVE_TELEMETRY_ENVIRONMENTS.has(environment)) {
    throw new ApiV1Error("validation_error", "environment must be local, preview, or production");
  }
  return environment as "local" | "preview" | "production";
}

function optionalNativeTelemetryEnum(value: unknown, field: string, allowed: ReadonlySet<string>): string | null {
  if (value === undefined || value === null || value === "") return null;
  const normalized = nonblankString(value, field, 40).toLowerCase();
  if (!allowed.has(normalized)) {
    throw new ApiV1Error("validation_error", `${field} is not supported`);
  }
  return normalized;
}

function optionalNativeTelemetryInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new ApiV1Error("validation_error", `${field} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function optionalNativeTelemetryBoolean(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") {
    throw new ApiV1Error("validation_error", `${field} must be a boolean`);
  }
  return value;
}

function isNativeAuthPath(path: string): boolean {
  return path === "auth/apple/native" || path === "auth/password/native";
}

async function handleTokenList(args: ApiV1RouteArgs, requestId: string, authenticated: ApiPrincipal) {
  const db = await getRequestDb(args.context);
  const credentials = await db.apiCredential.findMany({
    where: { userId: authenticated.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  return withApiV1Telemetry(
    apiV1PrivateSuccess(requestId, { tokens: credentials.map(credentialMetadata) }),
    { idempotencyOutcome: "none" },
  );
}

async function handleTokenCreate(args: ApiV1RouteArgs, requestId: string, authenticated: ApiPrincipal) {
  const body = await parseApiV1JsonBody(args.request);
  assertKnownFields(body, ["name", "scopes", "expiresInDays"]);
  const name = nonblankString(body.name, "name");
  let expiresAt: Date | null;
  try {
    expiresAt = resolvePersonalTokenExpiry(body.expiresInDays);
  } catch (error) {
    // The expiry check throws only ApiAuthError.
    throw normalizeApiV1AuthError(error as ApiAuthError);
  }
  const normalizedScopes = normalizeCreateTokenScopes(body.scopes);
  const storedScopes = normalizedScopes ?? (
    authenticated.source === "bearer"
      ? normalizeScopesOrInvalidScope(bearerDefaultCreateScopes(authenticated))
      : undefined
  );
  if (storedScopes !== undefined) {
    assertBearerScopeSubset(authenticated, storedScopes);
  }

  const db = await getRequestDb(args.context);
  let created: Awaited<ReturnType<typeof createApiCredentialForPrincipal>>;
  try {
    created = await createApiCredentialForPrincipal(db, authenticated, name, { scopes: storedScopes, expiresAt, d1: requestD1(args.context) });
  } catch (error) {
    // Sign out everywhere or a password change landed while the token was created.
    if (error instanceof ApiAuthError) throw normalizeApiV1AuthError(error);
    throw error;
  }

  return withApiV1Telemetry(apiV1PrivateSuccess(requestId, {
    token: created.token,
    credential: credentialMetadata(created.credential),
  }, 201, TOKEN_RESPONSE_HEADERS), { idempotencyOutcome: "none" });
}

async function handleTokenRevoke(args: ApiV1RouteArgs, requestId: string, authenticated: ApiPrincipal, credentialId: string) {
  const db = await getRequestDb(args.context);
  const credential = await db.apiCredential.findFirst({
    where: { id: credentialId, userId: authenticated.id },
  });
  if (!credential) {
    throw new ApiV1Error("not_found", "API token not found");
  }

  const revoked = credential.revokedAt === null;
  // Sets a time chosen once, so running it again after a lost answer leaves the same row.
  const revokedAt = new Date();
  const updated = revoked
    ? await retryAccountD1Write({ scope: "api_credential.revoke" }, () => db.apiCredential.update({
        where: { id: credential.id },
        data: { revokedAt },
      }))
    : credential;

  return withApiV1Telemetry(apiV1PrivateSuccess(requestId, {
    revoked,
    credential: credentialMetadata(updated),
  }), { idempotencyOutcome: "none" });
}

export async function handleApiV1Request(args: ApiV1RouteArgs): Promise<Response> {
  const requestId = requestIdFor(args.request);
  const startedAt = Date.now();
  const path = args.params["*"] ?? "";
  let telemetryPrincipal: ApiPrincipal | null = null;
  const authorize = async (candidatePath: string): Promise<ApiPrincipal | null> => {
    const principal = await authorizeApiV1Route(args, candidatePath);
    telemetryPrincipal = principal;
    return principal;
  };

  try {
    if ((path === "auth/apple/native" || path === "auth/password/native") && args.request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: apiV1SamePartyPrivateHeaders(requestId, false) });
    }

    if (args.request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: apiV1Headers(requestId, false) });
    }

    const throttled = await enforceApiV1RateLimit(args, requestId, { samePartyError: isNativeAuthPath(path) });
    if (throttled) {
      return observeApiV1Response(args, { requestId, path, response: throttled, startedAt });
    }

    if (args.request.method === "GET" && path === "") {
      const principal = await authorize(path);
      return observeApiV1Response(args, {
        requestId,
        path,
        response: apiV1Success(requestId, API_V1_DISCOVERY_DATA),
        startedAt,
        principal,
      });
    }

    if (args.request.method === "GET" && path === "health") {
      const principal = await authorize(path);
      const health = {
        ok: true,
        version: "v1",
        sourceSha: buildSourceSha(),
        deployment: deploymentMetadataFromEnv(args.context.cloudflare?.env),
        authenticated: Boolean(principal),
        principal: principalSummary(principal),
        scopes: principal?.scopes ?? [],
      };
      const response = principal
        ? apiV1PrivateSuccess(requestId, health)
        : apiV1Success(requestId, health);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "openapi.json") {
      const principal = await authorize(path);
      const response = Response.json(buildApiV1OpenApiDocument({ serverUrl: publicOrigin(args) }), {
        headers: apiV1Headers(requestId),
      });
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "openapi.connector.json") {
      const principal = await authorize(path);
      const response = Response.json(buildApiV1ConnectorOpenApiDocument({ serverUrl: publicOrigin(args) }), {
        headers: apiV1Headers(requestId),
      });
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "openapi.sdk.json") {
      const principal = await authorize(path);
      const response = Response.json(buildApiV1SdkOpenApiDocument({ serverUrl: publicOrigin(args) }), {
        headers: apiV1Headers(requestId),
      });
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (path === "auth/apple/native" && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "auth/apple/native") {
      const response = await withNativeSignInOutcome(args, "apple", (outcome) => handleNativeAppleSignInRequest(args, requestId, outcome));
      return observeApiV1Response(args, { requestId, path, response, startedAt });
    }

    if (path === "auth/password/native" && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "auth/password/native") {
      const response = await withNativeSignInOutcome(args, "password", (outcome) => handleNativePasswordSignInRequest(args, requestId, outcome));
      return observeApiV1Response(args, { requestId, path, response, startedAt });
    }

    if (args.request.method === "GET" && path === "native/config") {
      // Public and credential-free: the app asks before it may have a working session, and an expired
      // token must never stop it learning which features are switched off.
      const response = apiV1Success(requestId, nativeConfigData(args.context.cloudflare?.env, apiV1WaitUntilFor(args)), 200, {
        "Cache-Control": NATIVE_CONFIG_CACHE_CONTROL,
      });
      return observeApiV1Response(args, { requestId, path, response, startedAt });
    }

    if ((path === "native/app-challenge" || path === "native/app-key") && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "native/app-challenge") {
      const response = await handleNativeAppChallengeRequest(args, requestId);
      return observeApiV1Response(args, { requestId, path, response, startedAt });
    }

    if (args.request.method === "POST" && path === "native/app-key") {
      const response = await handleNativeAppKeyRequest(args, requestId);
      return observeApiV1Response(args, { requestId, path, response, startedAt });
    }

    if (path === "native/telemetry" && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "native/telemetry") {
      const principal = await authorize(path);
      const response = await handleNativeTelemetryRequest(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (path === "native/diagnostics" && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "native/diagnostics") {
      const principal = await authorize(path);
      const response = await handleNativeDiagnosticsRequest(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "search") {
      const principal = await authorize(path);
      const response = await handleSearch(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "recipes") {
      const principal = await authorize(path);
      const response = await handleRecipeList(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "recipes") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    const segments = path.split("/").filter(Boolean);
    if (path === "recipes/import" && args.request.method !== "POST") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: "POST" });
    }

    if (args.request.method === "POST" && path === "recipes/import") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeImport(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && segments[0] === "recipes" && segments.length === 2) {
      const principal = await authorize(path);
      const response = await handleRecipeDetail(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && segments[0] === "users" && segments.length === 2) {
      const principal = await authorize(path);
      const response = await handleUserProfile(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (
      args.request.method === "GET" &&
      segments[0] === "users" &&
      segments.length === 3 &&
      (segments[2] === "fellow-chefs" || segments[2] === "kitchen-visitors")
    ) {
      const principal = await authorize(path);
      const response = await handleUserChefGraph(args, requestId, principal, segments[1], segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "recipes" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeUpdate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "recipes" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeDelete(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "fork" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeFork(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "steps" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepCreate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "recipes" && segments[2] === "steps" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepUpdate(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "recipes" && segments[2] === "steps" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepDelete(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "steps" && segments[3] === "reorder" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepReorder(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "steps" && segments[4] === "ingredients" && segments.length === 5) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepIngredientCreate(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "recipes" && segments[2] === "steps" && segments[4] === "ingredients" && segments.length === 6) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepIngredientDelete(args, requestId, principal, segments[1], segments[3], segments[5]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PUT" && segments[0] === "recipes" && segments[2] === "step-output-uses" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeStepOutputUsesReplace(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && segments[0] === "recipes" && segments[2] === "spoons" && segments.length === 3) {
      const principal = await authorize(path);
      const response = await handleRecipeSpoonList(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "spoons" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeSpoonCreate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "recipes" && segments[2] === "spoons" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeSpoonUpdate(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "recipes" && segments[2] === "spoons" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeSpoonDelete(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "image" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeImageUpload(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && segments[0] === "recipes" && segments[2] === "covers" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverList(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "covers" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverCreate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "recipes" && segments[2] === "covers" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverSetNoCover(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "recipes" && segments[2] === "covers" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverActivate(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "recipes" && segments[2] === "covers" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverArchive(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "covers" && segments[3] === "generate" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverGenerate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "covers" && segments[3] === "regenerate" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverRegenerate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "recipes" && segments[2] === "covers" && segments[3] === "from-spoon" && segments.length === 5) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeCoverFromSpoon(args, requestId, principal, segments[1], segments[4]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "cookbooks") {
      const principal = await authorize(path);
      const response = await handleCookbookList(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "cookbooks") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookbookCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && segments[0] === "cookbooks" && segments.length === 2) {
      const principal = await authorize(path);
      const response = await handleCookbookDetail(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "cookbooks" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookbookUpdate(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "cookbooks" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookbookDelete(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && segments[0] === "cookbooks" && segments[2] === "recipes" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookbookRecipeAdd(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "cookbooks" && segments[2] === "recipes" && segments.length === 4) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookbookRecipeRemove(args, requestId, principal, segments[1], segments[3]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && path === "me") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountDelete(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me/export") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountExport(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me/sync") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleNativeAccountSync(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me/chefs") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleNativeChefsRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && path === "me") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountUpdate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "me/photo") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountPhotoUpload(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && path === "me/photo") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleAccountPhotoRemove(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me/notification-preferences") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleNotificationPreferencesRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && path === "me/notification-preferences") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleNotificationPreferencesUpdate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "me/apns-devices") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleApnsDeviceRegister(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "me" && segments[1] === "apns-devices" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleApnsDeviceRevoke(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "me/connections") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleOAuthConnectionList(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "me" && segments[1] === "connections" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleOAuthConnectionDisconnect(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "cooking-now") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleCookingNowRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "reports") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleReportCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "blocks") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleBlocksRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "blocks") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleBlockCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "blocks" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleBlockDelete(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "shopping-list") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingListRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "shopping-list/sync") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingListSync(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "shopping-list/items") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingItemCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "shopping-list" && segments[1] === "items" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingItemCheck(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "shopping-list" && segments[1] === "items" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingItemDelete(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "shopping-list/add-from-recipe") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingAddFromRecipe(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "shopping-list/clear-completed") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingClear(args, requestId, principal, "completed");
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "shopping-list/clear-all") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleShoppingClear(args, requestId, principal, "all");
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "plan") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "plan/sync") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanSync(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "plan/entries") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanEntryCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "PATCH" && segments[0] === "plan" && segments[1] === "entries" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanEntryMove(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "plan" && segments[1] === "entries" && segments.length === 3) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanEntryDelete(args, requestId, principal, segments[2]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "plan/shopping-list") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanShoppingList(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (path === "plan/calendar-feed" && (args.request.method === "GET" || args.request.method === "POST" || args.request.method === "DELETE")) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handlePlanCalendarFeed(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "organizers") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleOrganizersRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if ((args.request.method === "GET" || args.request.method === "PATCH") && path === "me/recipe-layout") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleRecipeLayout(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if ((args.request.method === "GET" || args.request.method === "PATCH") && path === "me/new-recipe-visibility") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleNewRecipeVisibility(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "saved-recipes") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleSavedRecipesRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "households") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleHouseholdsRead(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "household-invites/preview") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleHouseholdInvitePreview(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    const householdWrite = householdWriteFor(args.request.method, segments);
    if (householdWrite) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleHouseholdWrite(args, requestId, principal, householdWrite);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    const kitchenWrite = kitchenWriteFor(args.request.method, segments);
    if (kitchenWrite) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleKitchenWrite(args, requestId, principal, kitchenWrite);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "GET" && path === "tokens") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleTokenList(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "POST" && path === "tokens") {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleTokenCreate(args, requestId, principal);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method === "DELETE" && segments[0] === "tokens" && segments.length === 2) {
      const principal = await authorize(path) as ApiPrincipal;
      const response = await handleTokenRevoke(args, requestId, principal, segments[1]);
      return observeApiV1Response(args, { requestId, path, response, startedAt, principal });
    }

    if (args.request.method !== "GET" && args.request.method !== "POST" && args.request.method !== "PUT" && args.request.method !== "PATCH" && args.request.method !== "DELETE") {
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: allowedApiV1Methods(path) ?? "GET, POST, PATCH, PUT, DELETE" });
    }

    if (isKnownApiV1Path(path)) {
      /* istanbul ignore next -- @preserve known paths always have an allowed-method header from API_V1_RESOURCES. */
      throw new ApiV1Error("method_not_allowed", "Method not allowed", { allow: allowedApiV1Methods(path) ?? "GET, POST, PATCH, PUT, DELETE" });
    }

    if (args.request.method === "GET") {
      await authorize(path);
    }

    throw new ApiV1Error("not_found", `Unknown Spoonjoy API v1 endpoint: /api/v1/${path}`);
  } catch (error) {
    if (error instanceof ApiV1Error) {
      const response = isNativeAuthPath(path)
        ? apiV1SamePartyErrorResponse(requestId, error)
        : apiV1ErrorResponse(requestId, error);
      return observeApiV1Response(args, {
        requestId,
        path,
        response: withAppProofAnswer(response, error.appProof),
        startedAt,
        principal: error.principal ?? telemetryPrincipal,
        telemetry: { errorCode: error.code },
      });
    }

    const internalError = normalizeApiV1InternalError(error);
    // A transient D1 failure is expected now and then and is answered as retryable (the request
    // event records its code, and retried writes log their own decisions); only unexpected
    // failures are logged and go to exception telemetry.
    if (internalError.code === "internal_error") {
      logApiV1InternalError(args, requestId, error);
      captureApiV1InternalException(args, error);
    }
    const response = isNativeAuthPath(path)
      ? apiV1SamePartyErrorResponse(requestId, internalError)
      : apiV1ErrorResponse(requestId, internalError);
    return observeApiV1Response(args, {
      requestId,
      path,
      response,
      startedAt,
      principal: telemetryPrincipal,
      telemetry: { errorCode: internalError.code },
    });
  }
}

export function normalizeApiV1InternalError(error: unknown): ApiV1Error {
  if (isD1Unavailable(error)) {
    return new ApiV1Error("temporarily_unavailable", API_V1_TEMPORARILY_UNAVAILABLE_MESSAGE, {
      retryAfterSeconds: D1_WRITE_RETRY_AFTER_SECONDS,
    });
  }
  return new ApiV1Error("internal_error", "Internal error: Spoonjoy's server hit an unexpected fault");
}

/**
 * A committed write whose response could not be saved on its idempotency key. The write is
 * answered as committed; this makes the stuck key visible in logs and exception telemetry.
 */
function reportIdempotencyCompletionFailure(args: ApiV1RouteArgs, requestId: string, operation: string, error: unknown) {
  console.error("[api-v1] idempotency_completion_failed", {
    requestId,
    operation,
    error: idempotencyCompletionFailureSummary(error),
  });
  captureApiV1InternalException(args, error);
}

function logApiV1InternalError(args: ApiV1RouteArgs, requestId: string, error: unknown) {
  const url = new URL(args.request.url);
  console.error("[api-v1] internal_error", {
    requestId,
    method: args.request.method,
    path: url.pathname,
    error: error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : String(error),
  });
}

/**
 * Capture the stack for an unexpected (non-`ApiV1Error`) internal failure.
 * The lifecycle `spoonjoy.api_v1.request` event records only `error_code:
 * "internal_error"` with no stack, so without this an infra/bug failure on a
 * v1 route is invisible in exception telemetry. Wrapped in `ctx.waitUntil` so
 * capture never blocks or breaks the 500 response.
 */
function captureApiV1InternalException(args: ApiV1RouteArgs, error: unknown): void {
  const cloudflare = apiV1CloudflareFor(args);
  const env = cloudflare?.env;
  const waitUntil = apiV1WaitUntilFor(args);
  if (!env || !waitUntil) return;

  const postHogConfig = resolvePostHogServerConfig(env);
  if (!postHogConfig.enabled) return;

  waitUntil(
    captureException(postHogConfig, {
      error,
      distinctId: "server",
      route: new URL(args.request.url).pathname,
      method: args.request.method,
    }),
  );
}
