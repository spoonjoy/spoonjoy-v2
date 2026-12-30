import {
  API_V1_ERROR_STATUS,
  API_V1_DISCOVERY_DATA,
  API_V1_RESOURCES,
  API_V1_SCOPE_REQUIREMENTS,
  API_V1_TEMPORARILY_UNAVAILABLE_MESSAGE,
  type ApiV1ErrorCode,
} from "~/lib/api-v1-contract.server";
import { OAUTH_ACCESS_TOKEN_TTL_SECONDS, OAUTH_MCP_ACCESS_TOKEN_TTL_SECONDS } from "~/lib/oauth-server.server";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, USERNAME_PATTERN_SOURCE } from "~/lib/username";
import { SEARCH_SCOPES } from "~/lib/search.server";
import { MAX_NOTE_LENGTH, MAX_SCALE_FACTOR, MAX_TITLE_LENGTH, MEAL_TYPES } from "~/domains/planning";
import { ORGANIZER_FILTER_MAX, ORGANIZER_KINDS, ORGANIZER_NAME_MAX_LENGTH, RECIPE_VISIBILITY_CHOICES, SMART_COOKBOOK_SIDES, SMART_COOKBOOK_TITLE_MAX_LENGTH } from "~/domains/kitchen";
import { HOUSEHOLD_ROLES, MAX_HOUSEHOLD_NAME_LENGTH } from "~/domains/households-and-identity";
import { MAX_HOUSEHOLD_LIST_ITEM_LENGTH, MAX_HOUSEHOLD_LIST_NAME_LENGTH } from "~/domains/pantry-and-shopping";
import { MAX_ORGANIZERS_PER_REQUEST, NO_ORGANIZERS_VERSION } from "~/lib/api-v1-organizers.server";
import { MAX_PLAN_DAYS, MAX_SHOPPING_DAYS } from "~/lib/api-v1-plan.server";
import { NATIVE_FEATURES, NATIVE_KILL_SWITCH_REASON_MAX_LENGTH } from "~/lib/native-kill-switches.server";
import { DEFAULT_RECIPE_VIEW, RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";
import { PRODUCT_ACTIVATION_PENDING_MESSAGE } from "~/lib/saved-recipe-cutover.server";

// UpdateAccountProfileRequest. A JSON Schema pattern/minLength/maxLength on username would reject
// the current username of an account that predates the rule, which the server accepts, so the rule
// is stated in the description instead of enforced by the schema.
const USERNAME_REQUEST_DESCRIPTION =
  "Surrounding whitespace is trimmed; a value that is empty after trimming fails with validation_error, " +
  "message \"Invalid account profile fields\" and details.fields including \"username\". Sending the " +
  "account's current username keeps it unchanged, even if it predates the username rule. A new username " +
  `must be ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters matching ${USERNAME_PATTERN_SOURCE}, ` +
  "include a letter or a number, and not look like an account ID, or the request fails with " +
  "validation_error, the rule's message and details.field \"username\". A new username that another " +
  "account holds in any letter case, or that equals another account's ID, fails the same way with " +
  "\"This username is already taken\".";
const EMAIL_REQUEST_DESCRIPTION =
  "Surrounding whitespace is trimmed and the address is lowercased before it is validated, checked " +
  "against other accounts regardless of case, and stored.";

type JsonSchema = Record<string, unknown>;
type HttpMethod = typeof API_V1_RESOURCES[number]["methods"][number];
type ResourcePath = typeof API_V1_RESOURCES[number]["path"];
type OperationAuth = "optional" | "bearer";
type CredentialMode = "anonymous" | "session" | "bearer" | "oauth_pkce";

interface OperationConfig {
  operationId: string;
  tags: string[];
  summary: string;
  auth: OperationAuth;
  scopes: string[];
  success: Record<number, string>;
  errors: ApiV1ErrorCode[];
  parameters?: unknown[];
  requestBody?: string;
  requestBodyRequired?: boolean;
  requestBodyContentType?: "application/json" | "multipart/form-data";
  requestBodyEncoding?: Record<string, { contentType: string }>;
  /** A multipart/form-data body the operation also accepts beside its JSON requestBody. */
  alternateMultipartRequestBody?: { schema: string; encoding: Record<string, { contentType: string }> };
}

interface BuildOpenApiOptions {
  serverUrl?: string;
}

const jsonContent = (schema: JsonSchema, example: unknown) => ({
  "application/json": {
    schema,
    examples: {
      example: { value: example },
    },
  },
});

const jsonContentExamples = (schema: JsonSchema, examples: Record<string, unknown>) => ({
  "application/json": {
    schema,
    examples: Object.fromEntries(
      Object.entries(examples).map(([name, value]) => [name, { value }]),
    ),
  },
});

const formContentExamples = (schema: JsonSchema, examples: Record<string, unknown>) => ({
  "application/x-www-form-urlencoded": {
    schema,
    examples: Object.fromEntries(
      Object.entries(examples).map(([name, value]) => [name, { value }]),
    ),
  },
});

const multipartContent = (
  schema: JsonSchema,
  example: unknown,
  encoding: Record<string, { contentType: string }>,
) => ({
  "multipart/form-data": {
    schema,
    encoding,
    examples: {
      example: { value: example },
    },
  },
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const idSchema = { type: "string", minLength: 1 };
const shortTextSchema = { type: "string", minLength: 1, maxLength: 160 };
const dateTimeSchema = { type: "string", format: "date-time" };
const nullableDateTimeSchema = { type: ["string", "null"], format: "date-time" };
const nullableStringSchema = { type: ["string", "null"] };
const nullableNumberSchema = { type: ["number", "null"] };
const coverSourceTypeSchema = {
  type: ["string", "null"],
  enum: ["ai-placeholder", "chef-upload", "import", "spoon", null],
  description: "Active cover provenance source. Null when the recipe has no active public cover.",
};
const recipeVisibilitySchema = {
  type: "string",
  enum: [...RECIPE_VISIBILITY_CHOICES],
  description: "Who can see the recipe: public is anyone, signed in or not; household is its chef and the people in their household; private is only its chef.",
};
const coverVariantSchema = {
  type: ["string", "null"],
  enum: ["image", "stylized", null],
  description: "Active cover variant: image is verbatim/pure AI/imported display; stylized is an editorialized chef photo. Null when no active cover is available.",
};
const uriSchema = { type: "string", format: "uri" };
const redirectUriSchema = {
  ...uriSchema,
  description: "Exact OAuth redirect URI. Production callbacks must use HTTPS. HTTP is accepted only for localhost or 127.0.0.1 development loopback. Fragments, userinfo, wildcards, and custom schemes are rejected.",
};
const localDateSchema = { type: "string", format: "date", description: "A calendar day, YYYY-MM-DD, with no time zone." };
const mealTypeSchema = { type: "string", enum: MEAL_TYPES.map(({ id }) => id) };
const baseVersionSchema = { type: "string", minLength: 1, description: "Optional precondition: the entry's version as the client last saw it. If the entry has changed since, it stays as it is and the answer is 409 edit_conflict with the current entry in error.details.entry." };
const householdNameSchema = { type: "string", minLength: 1, maxLength: MAX_HOUSEHOLD_NAME_LENGTH };
const householdInviteRoleSchema = { type: "string", enum: ["member", "viewer"] };
const inviteUrlSchema = { type: "string", minLength: 1, description: "The whole invite link, or its last part." };
const exportedOrganizerKindSchema = { type: ["string", "null"], description: "tag, category or tool. Null when it has been deleted, so no recipe matches it." };
const organizerNameSchema = { type: "string", minLength: 1, maxLength: ORGANIZER_NAME_MAX_LENGTH };
const organizerNamesSchema = { type: "array", items: organizerNameSchema, maxItems: MAX_ORGANIZERS_PER_REQUEST };
const organizerBaseVersionSchema = { type: "string", minLength: 1, description: "Optional precondition: the version as the client last saw it. If it has changed since, it stays as it is and the answer is 409 edit_conflict with the current one in error.details." };
const boundedNullableStringSchema = { type: ["string", "null"], maxLength: 160 };

const DEFAULT_SERVER_URL = "https://spoonjoy.app";

function serverUrlFor(options: BuildOpenApiOptions) {
  return (options.serverUrl ?? DEFAULT_SERVER_URL).replace(/\/+$/, "");
}

function absoluteApiUrl(origin: string, path: string) {
  return `${origin}${path}`;
}

function objectSchema(required: string[], properties: Record<string, JsonSchema>, extra: Partial<JsonSchema> = {}): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    required,
    properties,
    ...extra,
  };
}

/** What a change made, or null when it was deleted, or stopped being the caller's to read, before the change was sent again. */
function unlessGone(name: string): JsonSchema {
  return { oneOf: [ref(name), { type: "null" }], description: "Null only in the answer to a change sent again, when this has been deleted since; its id is then given on its own." };
}

/** Its id, given only when the thing itself is null. */
const goneIdSchema: JsonSchema = { ...idSchema, description: "Given only when what it names is null because it has been deleted since." };

function arrayOf(schema: JsonSchema): JsonSchema {
  return { type: "array", items: schema };
}

function successEnvelope(dataSchema: JsonSchema): JsonSchema {
  return objectSchema(["ok", "requestId", "data"], {
    ok: { const: true },
    requestId: idSchema,
    data: dataSchema,
  });
}

const accountProfileProperties: Record<string, JsonSchema> = {
  id: idSchema,
  email: { type: "string", format: "email" },
  username: { type: "string", minLength: 1 },
  photoUrl: { type: ["string", "null"], description: "Absolute /photos URL, data URL in local mode, or null." },
  hasPassword: { type: "boolean" },
  oauthAccounts: arrayOf(ref("LinkedAuthProvider")),
  passkeys: arrayOf(ref("PasskeySummary")),
};

const accountProfileRequired = ["id", "email", "username", "photoUrl", "hasPassword", "oauthAccounts", "passkeys"];

const notificationPreferenceProperties: Record<string, JsonSchema> = {
  notifySpoonOnMyRecipe: { type: "boolean" },
  notifyForkOfMyRecipe: { type: "boolean" },
  notifyCookbookSaveOfMine: { type: "boolean" },
  notifyFellowChefOriginCook: { type: "boolean" },
};

const notificationPreferenceRequired = [
  "notifySpoonOnMyRecipe",
  "notifyForkOfMyRecipe",
  "notifyCookbookSaveOfMine",
  "notifyFellowChefOriginCook",
];

const recipeLayoutProperties = {
  miseEnPlace: { type: "boolean", description: "Everything to get out, scaled and combined, above the steps." },
  stepAmounts: { type: "boolean", description: "Each step lists its own amounts." },
  notes: { type: "boolean", description: "The next-time notes from the cook's own cooks of the recipe." },
  largeText: { type: "boolean", description: "Larger text, to read from across the counter." },
} satisfies Record<keyof RecipeViewChoices, object>;
const recipeSummaryRequired = ["id", "title", "description", "servings", "chef", "coverImageUrl", "coverProvenanceLabel", "coverSourceType", "coverVariant", "href", "canonicalUrl", "attribution", "createdAt", "updatedAt"];
const recipeSummaryProperties = {
  id: idSchema,
  title: { type: "string" },
  description: nullableStringSchema,
  servings: nullableStringSchema,
  chef: ref("ChefSummary"),
  coverImageUrl: { ...nullableStringSchema, description: "Public cover image URL for transient display. Spoonjoy-hosted /photos/ URLs accept ?w=<pixels> for a smaller WebP; see photoVariants in the API root. API v1 does not provide image alt text or a license to copy/store photos outside Spoonjoy." },
  coverProvenanceLabel: { ...nullableStringSchema, description: "Human-readable active cover provenance label such as Original photo, Editorial photo, Imported photo, or AI generated." },
  coverSourceType: coverSourceTypeSchema,
  coverVariant: coverVariantSchema,
  href: { type: "string" },
  canonicalUrl: uriSchema,
  attribution: ref("RecipeAttribution"),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
};

const schemas = {
  ErrorDetails: { type: "object", additionalProperties: true },
  ErrorObject: objectSchema(["code", "message", "status"], {
    code: { type: "string", enum: Object.keys(API_V1_ERROR_STATUS) },
    message: { type: "string" },
    status: { type: "integer" },
    details: ref("ErrorDetails"),
  }),
  ErrorEnvelope: objectSchema(["ok", "requestId", "error"], {
    ok: { const: false },
    requestId: idSchema,
    error: ref("ErrorObject"),
  }),
  SuccessEnvelope: objectSchema(["ok", "requestId", "data"], {
    ok: { const: true },
    requestId: idSchema,
    data: { type: "object" },
  }),
  OpenApiInfo: objectSchema(["title", "version", "description"], {
    title: { type: "string" },
    version: { type: "string" },
    description: { type: "string" },
  }),
  OpenApiServer: objectSchema(["url"], { url: { type: "string" } }),
  OpenApiDocument: objectSchema(["openapi", "info", "servers", "paths", "components"], {
    openapi: { const: "3.1.0" },
    info: ref("OpenApiInfo"),
    servers: arrayOf(ref("OpenApiServer")),
    paths: { type: "object", additionalProperties: true },
    components: { type: "object", additionalProperties: true },
    "x-oauth-scope-map": { type: "object", additionalProperties: true },
    "x-auth-flows": arrayOf({ type: "object", additionalProperties: true }),
    "x-client-scenarios": arrayOf({ type: "object", additionalProperties: true }),
    "x-current-capabilities": { type: "object", additionalProperties: true },
  }, { additionalProperties: true }),
  SdkOpenApiDocument: objectSchema(["openapi", "info", "servers", "paths", "components"], {
    openapi: { const: "3.1.0" },
    info: ref("OpenApiInfo"),
    servers: arrayOf(ref("OpenApiServer")),
    paths: { type: "object", additionalProperties: true },
    components: { type: "object", additionalProperties: true },
    "x-sdk-profile": { type: "object", additionalProperties: true },
  }, { additionalProperties: true }),
  ConnectorOpenApiDocument: objectSchema(["openapi", "info", "servers", "paths", "components"], {
    openapi: { const: "3.0.3" },
    info: ref("OpenApiInfo"),
    servers: arrayOf(ref("OpenApiServer")),
    paths: { type: "object", additionalProperties: true },
    components: { type: "object", additionalProperties: true },
    "x-connector-profile": { type: "object", additionalProperties: true },
  }, { additionalProperties: true }),
  OAuthRegisterRequest: objectSchema(["redirect_uris"], {
    client_name: {
      type: "string",
      maxLength: 80,
      description: "At most 80 Unicode code points. Control and bidirectional formatting characters are rejected. Dynamically registered client names are self-asserted, and every app except Claude's own client is displayed as unverified.",
    },
    redirect_uris: { ...arrayOf(redirectUriSchema), uniqueItems: true },
    token_endpoint_auth_method: { const: "none" },
    grant_types: arrayOf({ type: "string", enum: ["authorization_code", "refresh_token"] }),
    response_types: arrayOf({ type: "string", enum: ["code"] }),
    scope: { type: "string", examples: ["kitchen:read", "account:read account:write", "shopping_list:read shopping_list:write"] },
    application_type: { type: "string", enum: ["web", "native"], description: "Optional RFC 7591/OIDC application type. Omitted values default to web; valid values are echoed in the registration response." },
    client_uri: { ...uriSchema, description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    logo_uri: { ...uriSchema, description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    policy_uri: { ...uriSchema, description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    tos_uri: { ...uriSchema, description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    contacts: { ...arrayOf({ type: "string" }), description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    jwks_uri: { ...uriSchema, description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    jwks: { type: "object", additionalProperties: true, description: "Accepted RFC 7591 metadata; not used because Spoonjoy public clients use PKCE and no client secret." },
    sector_identifier_uri: { ...uriSchema, description: "Accepted OIDC metadata; not used by Spoonjoy." },
    subject_type: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    software_id: { type: "string", description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    software_version: { type: "string", description: "Accepted RFC 7591 metadata; not used by Spoonjoy." },
    default_max_age: { type: "integer", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    require_auth_time: { type: "boolean", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    default_acr_values: { ...arrayOf({ type: "string" }), description: "Accepted OIDC metadata; not used by Spoonjoy." },
    initiate_login_uri: { ...uriSchema, description: "Accepted OIDC metadata; not used by Spoonjoy." },
    request_uris: { ...arrayOf(uriSchema), description: "Accepted OIDC metadata; not used by Spoonjoy." },
    id_token_signed_response_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    id_token_encrypted_response_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    id_token_encrypted_response_enc: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    userinfo_signed_response_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    userinfo_encrypted_response_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    userinfo_encrypted_response_enc: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    request_object_signing_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    request_object_encryption_alg: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    request_object_encryption_enc: { type: "string", description: "Accepted OIDC metadata; not used by Spoonjoy." },
    token_endpoint_auth_signing_alg: { type: "string", description: "Accepted RFC 7591 metadata; not used because Spoonjoy public clients use token_endpoint_auth_method: none." },
  }),
  OAuthRegisterResponse: objectSchema(["client_id", "redirect_uris", "token_endpoint_auth_method", "grant_types", "response_types"], {
    client_id: idSchema,
    client_name: { type: "string" },
    redirect_uris: arrayOf(redirectUriSchema),
    token_endpoint_auth_method: { const: "none" },
    grant_types: arrayOf({ type: "string", enum: ["authorization_code", "refresh_token"] }),
    response_types: arrayOf({ type: "string", enum: ["code"] }),
  }),
  OAuthTokenCodeRequest: objectSchema(["grant_type", "client_id", "redirect_uri", "code", "code_verifier"], {
    grant_type: { const: "authorization_code" },
    client_id: idSchema,
    redirect_uri: redirectUriSchema,
    code: { type: "string", minLength: 1 },
    code_verifier: { type: "string", minLength: 43 },
    pending_apple_link_token: { type: "string", maxLength: 128, description: "Spoonjoy extension, honored only for Spoonjoy's own native app client and ignored for every other client: the pendingAppleLinkToken from an Apple sign-in on this device that found no Spoonjoy account. When the code exchange succeeds, Apple is linked to the code's account, once, within thirty minutes of that Apple sign-in." },
    platform: { type: ["string", "null"], enum: ["ios", "macos", null], description: "Which native app is signing in, for sign-in telemetry." },
    appVersion: { type: ["string", "null"], maxLength: 40, description: "The app's marketing version, for sign-in telemetry." },
    installId: { type: ["string", "null"], pattern: "^[A-Za-z0-9-]{8,64}$", description: "The app's random per-install id; after sign-in, its earlier anonymous telemetry is linked to the account." },
  }),
  OAuthTokenRefreshRequest: objectSchema(["grant_type", "client_id", "refresh_token"], {
    grant_type: { const: "refresh_token" },
    client_id: idSchema,
    refresh_token: { type: "string", pattern: "^ort_" },
  }),
  OAuthRevokeRequest: objectSchema(["token"], {
    token: { type: "string", pattern: "^ort_" },
    client_id: { ...idSchema, description: "Recommended. Spoonjoy checks it when present; the refresh token itself still identifies the public client so clients can disconnect even if client_id storage is lost." },
    token_type_hint: { type: "string", enum: ["refresh_token"] },
  }),
  NativeAppleSignInRequest: objectSchema(["identityToken", "rawNonce"], {
    identityToken: { type: "string", minLength: 1, maxLength: 8192, description: "JWT identity token returned by native Sign in with Apple." },
    rawNonce: { type: "string", minLength: 1, maxLength: 256, description: "The un-hashed nonce generated by the native app for this Apple authorization request." },
    email: { type: ["string", "null"], maxLength: 320, description: "Accepted for compatibility and ignored. Only the email in Apple's signed identity token, when Apple marks it verified, can match or create an account." },
    fullName: { type: ["string", "null"], maxLength: 320, description: "Display name from the native Apple credential when Apple returns it on first sign-in." },
    platform: { type: ["string", "null"], enum: ["ios", "macos", null], description: "Which native app is signing in, for sign-in telemetry." },
    appVersion: { type: ["string", "null"], maxLength: 40, description: "The app's marketing version, for sign-in telemetry." },
    installId: { type: ["string", "null"], pattern: "^[A-Za-z0-9-]{8,64}$", description: "The app's random per-install id; after sign-in, its earlier anonymous telemetry is linked to the account." },
  }),
  NativePasswordSignInRequest: objectSchema(["emailOrUsername", "password"], {
    emailOrUsername: { type: "string", minLength: 1, maxLength: 320, description: "Spoonjoy account email address or exact username. This first-party native app endpoint is not OAuth grant_type=password." },
    password: { type: "string", minLength: 1, maxLength: 1024, description: "Spoonjoy account password. Native clients must submit it only over HTTPS and must never persist it." },
    pendingAppleLinkToken: { type: ["string", "null"], maxLength: 128, description: "The pendingAppleLinkToken from an Apple sign-in on this device that found no Spoonjoy account (error providerCode apple_email_unavailable). After this sign-in succeeds, Apple is linked to the account, once, within thirty minutes of that Apple sign-in." },
  }),
  NativeTelemetryRequest: objectSchema(["event"], {
    event: { type: "string", enum: ["bootstrap_failed", "bootstrap_offline", "app_intent_completed", "app_intent_failed", "auth_flow_started", "auth_flow_completed", "auth_flow_failed", "search_started", "search_completed", "search_failed", "settings_refresh_failed", "sync_failed", "launch_completed"], description: "Constrained native diagnostic event name. Raw search text, error messages, and response bodies are not accepted." },
    stage: { type: ["string", "null"], maxLength: 80 },
    environment: { type: ["string", "null"], enum: ["local", "preview", "production", null] },
    platform: { type: ["string", "null"], enum: ["ios", "macos", null] },
    appVersion: { type: ["string", "null"], maxLength: 40 },
    buildNumber: { type: ["string", "null"], maxLength: 40 },
    route: { type: ["string", "null"], maxLength: 80 },
    errorType: { type: ["string", "null"], maxLength: 80 },
    requestId: { type: ["string", "null"], maxLength: 160 },
    status: { type: ["integer", "null"], minimum: 100, maximum: 599 },
    apiCode: { type: ["string", "null"], maxLength: 80 },
    retry: { type: ["string", "null"], maxLength: 80 },
    accountBound: { type: ["boolean", "null"] },
    hasRenderableCacheContent: { type: ["boolean", "null"] },
    recipes: { type: ["integer", "null"], minimum: 0, maximum: 100000 },
    cookbooks: { type: ["integer", "null"], minimum: 0, maximum: 100000 },
    shoppingItems: { type: ["integer", "null"], minimum: 0, maximum: 100000 },
    queuedMutations: { type: ["integer", "null"], minimum: 0, maximum: 100000 },
    intentName: { type: ["string", "null"], maxLength: 120 },
    intentActionKind: { type: ["string", "null"], maxLength: 80 },
    intentOutcome: { type: ["string", "null"], maxLength: 40 },
    intentReturnsValue: { type: ["boolean", "null"] },
    intentQueuedMutationId: { type: ["string", "null"], maxLength: 160 },
    intentQueuedMutationKind: { type: ["string", "null"], maxLength: 80 },
    intentOpensUrl: { type: ["string", "null"], maxLength: 320 },
    authProvider: { type: ["string", "null"], maxLength: 80 },
    authPhase: { type: ["string", "null"], maxLength: 120 },
    authOutcome: { type: ["string", "null"], maxLength: 40 },
    authDiagnosticCode: { type: ["string", "null"], maxLength: 120 },
    authSessionState: { type: ["string", "null"], maxLength: 80 },
    authCredentialPresent: { type: ["boolean", "null"] },
    authIdentityTokenPresent: { type: ["boolean", "null"] },
    authRawNoncePresent: { type: ["boolean", "null"] },
    authEmailPresent: { type: ["boolean", "null"] },
    authFullNamePresent: { type: ["boolean", "null"] },
    authOAuthStatePresent: { type: ["boolean", "null"] },
    authRedirectScheme: { type: ["string", "null"], maxLength: 40 },
    authRedirectHost: { type: ["string", "null"], maxLength: 160 },
    searchScope: { type: ["string", "null"], enum: [...SEARCH_SCOPES, null], description: "Canonical search scope. This field never contains search text." },
    searchQueryLength: { type: ["integer", "null"], minimum: 0, maximum: 100000, description: "Search query length only. The raw query is never accepted." },
    searchResultCount: { type: ["integer", "null"], minimum: 0, maximum: 100000 },
    durationMilliseconds: { type: ["integer", "null"], minimum: 0, maximum: 86400000 },
    installId: { type: ["string", "null"], pattern: "^[A-Za-z0-9-]{8,64}$", description: "Random per-install id, used as the anonymous analytics id before sign-in." },
  }),
  NativeDiagnosticsRequest: objectSchema(["kind", "diagnosticId"], {
    kind: { type: "string", enum: ["crash", "hang"], description: "MetricKit diagnostic kind." },
    diagnosticId: { type: "string", minLength: 1, maxLength: 80, description: "Client id for the diagnostic, stable across retries." },
    installId: { type: ["string", "null"], pattern: "^[A-Za-z0-9-]{8,64}$" },
    environment: { type: ["string", "null"], enum: ["local", "preview", "production", null] },
    platform: { type: ["string", "null"], enum: ["ios", "macos", null] },
    appVersion: { type: ["string", "null"], maxLength: 40 },
    buildNumber: { type: ["string", "null"], maxLength: 40 },
    osVersion: { type: ["string", "null"], maxLength: 80 },
    deviceModel: { type: ["string", "null"], maxLength: 80 },
    timestampBegin: { type: ["string", "null"], maxLength: 40, format: "date-time" },
    timestampEnd: { type: ["string", "null"], maxLength: 40, format: "date-time" },
    exceptionType: { type: ["integer", "null"], minimum: 0, maximum: 1000000 },
    exceptionCode: { type: ["string", "null"], maxLength: 40 },
    signal: { type: ["integer", "null"], minimum: 0, maximum: 1000 },
    terminationReason: { type: ["string", "null"], maxLength: 300 },
    hangDurationMilliseconds: { type: ["integer", "null"], minimum: 0, maximum: 86400000 },
    frames: {
      type: ["array", "null"],
      maxItems: 24,
      description: "Top frames of the crashed (or first) thread, unsymbolicated. No symbol text or user content.",
      items: objectSchema(["binaryName", "offsetIntoBinaryTextSegment"], {
        binaryName: { type: "string", minLength: 1, maxLength: 120 },
        binaryUUID: { type: ["string", "null"], maxLength: 40 },
        offsetIntoBinaryTextSegment: { type: "integer", minimum: 0 },
      }),
    },
  }),
  NativeTelemetryData: objectSchema(["accepted"], {
    accepted: { type: "boolean" },
  }),
  NativeKillSwitch: objectSchema(["off", "reason"], {
    off: { const: true, description: "Always true: a feature that is on is left out of killSwitches." },
    reason: { type: ["string", "null"], maxLength: NATIVE_KILL_SWITCH_REASON_MAX_LENGTH, description: "Why the operator switched the feature off, for diagnostics. Never shown as an error." },
  }),
  NativeAppChallengeData: objectSchema(["challenge", "expiresInSeconds"], {
    challenge: { type: "string", description: "Random text for the app to sign once with App Attest." },
    expiresInSeconds: { type: "integer", minimum: 1 },
  }),
  NativeAppKeyRequest: objectSchema(["key", "challenge", "attestation"], {
    key: { type: "string", minLength: 1, maxLength: 128, description: "The App Attest key id the device made." },
    challenge: { type: "string", minLength: 1, maxLength: 128, description: "A challenge from POST /api/v1/native/app-challenge, used once." },
    attestation: { type: "string", minLength: 1, maxLength: 20000, description: "Apple's attestation for the key, in base64." },
  }),
  NativeAppKeyData: objectSchema(["kept"], {
    kept: { type: "boolean", description: "False when Apple's certificate does not show that the Spoonjoy app made the key. The app can still sign in." },
  }),
  NativeConfigData: objectSchema(["killSwitches", "features"], {
    killSwitches: {
      type: "object",
      description: "The native feature paths the server has switched off, by feature name. A feature that is not listed is on. Clients ignore names they do not know and keep every feature on when they cannot read this.",
      propertyNames: { enum: [...NATIVE_FEATURES] },
      additionalProperties: ref("NativeKillSwitch"),
    },
    features: { type: "array", items: { type: "string", enum: [...NATIVE_FEATURES] }, description: "Every feature name this server can switch off." },
  }),
  NativeAppleSignInTokenData: objectSchema(["action", "userId", "client_id", "access_token", "refresh_token", "token_type", "expires_in", "scope"], {
    action: { type: "string", enum: ["user_created", "user_logged_in"] },
    userId: idSchema,
    client_id: idSchema,
    access_token: { type: "string", pattern: "^sj_" },
    refresh_token: { type: "string", pattern: "^ort_" },
    token_type: { const: "Bearer" },
    expires_in: { type: "integer", const: OAUTH_ACCESS_TOKEN_TTL_SECONDS },
    scope: { type: "string" },
  }),
  NativeAppleSignInEnvelope: objectSchema(["ok", "requestId", "data"], {
    ok: { const: true },
    requestId: idSchema,
    data: ref("NativeAppleSignInTokenData"),
  }),
  NativePasswordSignInTokenData: objectSchema(["action", "userId", "client_id", "access_token", "refresh_token", "token_type", "expires_in", "scope"], {
    action: { type: "string", enum: ["user_logged_in"] },
    userId: idSchema,
    appleLink: { type: "string", enum: ["linked", "already_linked", "taken", "provider_already_linked", "expired", "consumed", "invalid", "error"], description: "Present only when the request sent a pending Apple link token: what became of it. linked means Apple now signs this account in; taken means that Apple ID is linked to another account and stays there; error means Spoonjoy didn't save the link and the sign-in still succeeded." },
    client_id: idSchema,
    access_token: { type: "string", pattern: "^sj_" },
    refresh_token: { type: "string", pattern: "^ort_" },
    token_type: { const: "Bearer" },
    expires_in: { type: "integer", const: OAUTH_ACCESS_TOKEN_TTL_SECONDS },
    scope: { type: "string" },
  }),
  NativePasswordSignInEnvelope: objectSchema(["ok", "requestId", "data"], {
    ok: { const: true },
    requestId: idSchema,
    data: ref("NativePasswordSignInTokenData"),
  }),
  OAuthTokenResponse: objectSchema(["access_token", "refresh_token", "token_type", "scope"], {
    access_token: { type: "string", pattern: "^sj_" },
    refresh_token: { type: "string", pattern: "^ort_" },
    token_type: { const: "Bearer" },
    expires_in: {
      type: "integer",
      enum: [OAUTH_ACCESS_TOKEN_TTL_SECONDS, OAUTH_MCP_ACCESS_TOKEN_TTL_SECONDS],
      description: "Seconds until the access token expires: 900 (15 minutes) for generic OAuth clients and 7776000 (90 days) for MCP-bound connections. Refresh before it runs out; each refresh_token is accepted for 180 days after it was issued.",
    },
    scope: { type: "string" },
    apple_link: { type: "string", enum: ["linked", "already_linked", "taken", "provider_already_linked", "expired", "consumed", "invalid", "error"], description: "Present only when an authorization_code request sent pending_apple_link_token: what became of it." },
  }),
  OAuthErrorResponse: objectSchema(["error", "error_description"], {
    error: { type: "string" },
    error_description: { type: "string" },
    reason: {
      type: "string",
      enum: ["revoked_by_user"],
      description: "Present on a refused refresh when the chef ended the session (sign out everywhere, a password change, or a disconnect). Sign out quietly instead of reporting an error.",
    },
  }),
  RateLimitResponse: objectSchema(["error", "message", "retryAfterSeconds"], {
    error: { type: "string", const: "rate_limited" },
    message: { type: "string" },
    retryAfterSeconds: { type: "integer", minimum: 1 },
  }),
  AgentStartRequest: objectSchema([], {
    agentName: { type: "string" },
    scopes: { type: "string", examples: ["shopping_list:read shopping_list:write", "account:read account:write", "kitchen:read kitchen:write"] },
  }),
  AgentStartData: objectSchema(["deviceCode", "userCode", "authorizationUrl", "verificationUri", "verificationUriComplete", "expiresAt", "expiresIn", "interval", "message"], {
    deviceCode: { type: "string", pattern: "^sjdc_" },
    userCode: { type: "string" },
    authorizationUrl: uriSchema,
    verificationUri: uriSchema,
    verificationUriComplete: uriSchema,
    expiresAt: dateTimeSchema,
    expiresIn: { type: "integer", const: 600 },
    interval: { type: "integer", const: 2 },
    message: { type: "string" },
  }),
  AgentStartEnvelope: objectSchema(["ok", "data"], {
    ok: { const: true },
    data: ref("AgentStartData"),
  }),
  AgentPollRequest: objectSchema(["deviceCode"], {
    deviceCode: { type: "string", pattern: "^sjdc_" },
    tokenName: { type: "string" },
  }),
  AgentCredentialMetadata: objectSchema(["id", "name", "tokenPrefix", "scopes", "createdAt", "expiresAt"], {
    id: idSchema,
    name: { type: "string" },
    tokenPrefix: { type: "string" },
    scopes: arrayOf({ type: "string" }),
    createdAt: dateTimeSchema,
    expiresAt: nullableDateTimeSchema,
  }),
  AgentPollData: objectSchema(["status", "expiresAt", "message"], {
    status: { type: "string", enum: ["pending", "approved", "denied", "expired", "claimed"] },
    expiresAt: dateTimeSchema,
    authorizationUrl: uriSchema,
    verificationUri: uriSchema,
    verificationUriComplete: uriSchema,
    userCode: { type: "string" },
    token: { type: "string", pattern: "^sj_" },
    credential: ref("AgentCredentialMetadata"),
    message: { type: "string" },
  }),
  AgentPollEnvelope: objectSchema(["ok", "data"], {
    ok: { const: true },
    data: ref("AgentPollData"),
  }),
  LegacyToolEnvelope: objectSchema(["ok", "data"], {
    ok: { const: true },
    data: { type: "object", additionalProperties: true },
  }),
  LegacyToolErrorEnvelope: objectSchema(["ok", "error"], {
    ok: { const: false },
    error: objectSchema(["message", "status"], {
      message: { type: "string" },
      status: { type: "integer" },
    }),
  }),
  McpJsonRpcRequest: objectSchema(["jsonrpc", "id", "method"], {
    jsonrpc: { const: "2.0" },
    id: { type: ["string", "number"] },
    method: { type: "string" },
    params: { type: "object", additionalProperties: true },
  }),
  McpJsonRpcResponse: objectSchema(["jsonrpc", "id"], {
    jsonrpc: { const: "2.0" },
    id: { type: ["string", "number", "null"] },
    result: { type: "object", additionalProperties: true },
    error: { type: "object", additionalProperties: true },
  }),
  ChefSummary: objectSchema(["id", "username"], {
    id: idSchema,
    username: { type: "string", minLength: 1 },
    photoUrl: { type: ["string", "null"], format: "uri" },
  }),
  ApiPrincipalSummary: objectSchema(["id", "username", "source"], {
    id: idSchema,
    username: { type: "string", minLength: 1 },
    source: { type: "string", enum: ["session", "bearer", "environment"] },
  }),
  RecipeIngredient: objectSchema(["id", "name", "quantity", "unit"], {
    id: idSchema,
    name: { type: "string", description: "Author-provided ingredient name. Render as text, not HTML." },
    quantity: { type: "number", description: "Author-provided numeric quantity. API v1 does not expose a separate free-form display line or conversion metadata." },
    unit: { ...nullableStringSchema, description: "Author-provided free-form display unit. Null when unset; not a canonical unit registry value." },
  }),
  RecipeStepOutputUse: objectSchema(["id", "inputStepNum", "outputStepNum", "outputOfStep"], {
    id: idSchema,
    inputStepNum: { type: "integer", description: "Step number that consumes output from another step." },
    outputStepNum: { type: "integer", description: "Step number whose output is used by inputStepNum." },
    outputOfStep: objectSchema(["stepNum", "stepTitle"], {
      stepNum: { type: "integer" },
      stepTitle: nullableStringSchema,
    }),
  }),
  RecipeStep: objectSchema(["id", "stepNum", "stepTitle", "description", "duration", "ingredients", "usingSteps"], {
    id: idSchema,
    stepNum: { type: "integer", description: "Display order. Recipe detail responses return steps in ascending stepNum order." },
    stepTitle: { ...nullableStringSchema, description: "Optional author-provided step heading. Render as text, not HTML." },
    description: { type: "string", description: "Author-provided instruction text. Render as text, not HTML." },
    duration: { type: ["integer", "null"], description: "Minutes, when the author supplied a duration. Null means no duration was set." },
    ingredients: { ...arrayOf(ref("RecipeIngredient")), description: "Ingredients attached to this step, in the order the chef added them, as the recipe page lists them. API v1 does not expose a separate ingredient display-text field." },
    usingSteps: { ...arrayOf(ref("RecipeStepOutputUse")), description: "Prior recipe steps whose outputs this step uses, ordered by outputStepNum." },
  }),
  CookbookLink: objectSchema(["id", "title", "href", "canonicalUrl"], {
    id: idSchema,
    title: { type: "string" },
    href: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  SourceRecipeAttribution: objectSchema(["id", "title", "chef", "href", "canonicalUrl", "deleted"], {
    id: idSchema,
    title: nullableStringSchema,
    chef: { oneOf: [ref("ChefSummary"), { type: "null" }] },
    href: nullableStringSchema,
    canonicalUrl: { type: ["string", "null"], format: "uri" },
    deleted: { type: "boolean" },
  }),
  RecipeAttribution: objectSchema(["creditText", "canonicalUrl", "sourceUrl", "sourceHost", "sourceRecipe"], {
    creditText: { type: "string" },
    canonicalUrl: uriSchema,
    sourceUrl: { ...nullableStringSchema, description: "User-provided provenance URL. Validate and allow-list schemes before rendering as a link." },
    sourceHost: nullableStringSchema,
    sourceRecipe: { oneOf: [ref("SourceRecipeAttribution"), { type: "null" }] },
  }),
  CookbookAttribution: objectSchema(["creditText", "canonicalUrl"], {
    creditText: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  RecipeSummary: objectSchema(recipeSummaryRequired, recipeSummaryProperties),
  RecipeDetail: objectSchema(["id", "title", "description", "servings", "chef", "coverImageUrl", "coverProvenanceLabel", "coverSourceType", "coverVariant", "href", "canonicalUrl", "attribution", "createdAt", "updatedAt", "visibility", "steps", "cookbooks"], {
    id: idSchema,
    title: { type: "string" },
    description: nullableStringSchema,
    servings: nullableStringSchema,
    chef: ref("ChefSummary"),
    coverImageUrl: { ...nullableStringSchema, description: "Public cover image URL for transient display. Spoonjoy-hosted /photos/ URLs accept ?w=<pixels> for a smaller WebP; see photoVariants in the API root. API v1 does not provide image alt text or a license to copy/store photos outside Spoonjoy." },
    coverProvenanceLabel: { ...nullableStringSchema, description: "Human-readable active cover provenance label such as Original photo, Editorial photo, Imported photo, or AI generated." },
    coverSourceType: coverSourceTypeSchema,
    coverVariant: coverVariantSchema,
    href: { type: "string" },
    canonicalUrl: uriSchema,
    attribution: ref("RecipeAttribution"),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    visibility: recipeVisibilitySchema,
    steps: { ...arrayOf(ref("RecipeStep")), description: "Recipe steps returned in ascending stepNum order." },
    cookbooks: arrayOf(ref("CookbookLink")),
  }),
  RecipeCover: objectSchema(["id", "recipeId", "status", "sourceType", "imageUrl", "stylizedImageUrl", "displayUrl", "activeVariant", "provenanceLabel", "archivedAt", "generationStatus", "sourceImageUrl", "createdAt"], {
    id: idSchema,
    recipeId: idSchema,
    status: { type: "string", enum: ["processing", "ready", "failed", "archived"] },
    sourceType: { type: "string", enum: ["ai-placeholder", "chef-upload", "import", "spoon"] },
    imageUrl: { type: ["string", "null"], format: "uri" },
    stylizedImageUrl: { type: ["string", "null"], format: "uri" },
    displayUrl: { type: ["string", "null"], format: "uri" },
    activeVariant: coverVariantSchema,
    provenanceLabel: nullableStringSchema,
    sourceSpoonId: nullableStringSchema,
    createdById: nullableStringSchema,
    archivedAt: nullableDateTimeSchema,
    generationStatus: { type: "string", enum: ["none", "processing", "succeeded", "failed"] },
    failureReason: nullableStringSchema,
    sourceImageUrl: { type: ["string", "null"], format: "uri" },
    createdAt: dateTimeSchema,
  }),
  RecipeCoverSpoonImage: objectSchema(["id", "recipeId", "chefId", "photoUrl", "cookedAt", "createdAt", "updatedAt", "chef"], {
    id: idSchema,
    recipeId: idSchema,
    chefId: idSchema,
    photoUrl: { type: ["string", "null"], format: "uri" },
    cookedAt: dateTimeSchema,
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    chef: ref("ChefSummary"),
  }),
  RecipeSpoon: objectSchema(["id", "chefId", "recipeId", "cookedAt", "photoUrl", "note", "nextTime", "deletedAt", "createdAt", "updatedAt", "chef"], {
    id: idSchema,
    chefId: idSchema,
    recipeId: idSchema,
    cookedAt: dateTimeSchema,
    photoUrl: { type: ["string", "null"], format: "uri" },
    note: boundedNullableStringSchema,
    nextTime: boundedNullableStringSchema,
    deletedAt: nullableDateTimeSchema,
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    chef: ref("ChefSummary"),
  }),
  RecipeCoverPagination: objectSchema(["limit", "offset", "nextOffset", "hasMore"], {
    limit: { type: "integer" },
    offset: { type: "integer" },
    nextOffset: { type: ["integer", "null"] },
    hasMore: { type: "boolean" },
  }),
  CookbookSummary: objectSchema(["id", "title", "chef", "recipeCount", "coverImageUrls", "href", "canonicalUrl", "attribution", "createdAt", "updatedAt"], {
    id: idSchema,
    title: { type: "string" },
    chef: ref("ChefSummary"),
    recipeCount: { type: "integer" },
    coverImageUrls: { ...arrayOf({ type: "string" }), description: "Public recipe cover image URLs for transient display. API v1 does not provide image alt text or a license to copy/store photos outside Spoonjoy." },
    href: { type: "string" },
    canonicalUrl: uriSchema,
    attribution: ref("CookbookAttribution"),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  }),
  CookbookDetail: objectSchema(["id", "title", "chef", "recipeCount", "coverImageUrls", "href", "canonicalUrl", "attribution", "createdAt", "updatedAt", "recipes"], {
    id: idSchema,
    title: { type: "string" },
    chef: ref("ChefSummary"),
    recipeCount: { type: "integer" },
    coverImageUrls: { ...arrayOf({ type: "string" }), description: "Public recipe cover image URLs for transient display. API v1 does not provide image alt text or a license to copy/store photos outside Spoonjoy." },
    href: { type: "string" },
    canonicalUrl: uriSchema,
    attribution: ref("CookbookAttribution"),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    recipes: { ...arrayOf(ref("RecipeSummary")), description: "Currently public, non-deleted recipe summaries in cookbook order." },
  }),
  CreateCookbookRequest: objectSchema(["clientMutationId", "title"], {
    clientMutationId: shortTextSchema,
    title: shortTextSchema,
  }),
  UpdateCookbookRequest: objectSchema(["clientMutationId", "title"], {
    clientMutationId: shortTextSchema,
    title: shortTextSchema,
  }),
  DeleteCookbookRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  CookbookRecipeMutationRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  LinkedAuthProvider: objectSchema(["provider", "providerUsername"], {
    provider: { type: "string", enum: ["apple", "github", "google", "oidc"] },
    providerUsername: { type: "string" },
  }),
  PasskeySummary: objectSchema(["id", "name", "transports", "createdAt"], {
    id: idSchema,
    name: { type: "string" },
    transports: nullableStringSchema,
    createdAt: nullableDateTimeSchema,
  }),
  AccountProfile: objectSchema(accountProfileRequired, accountProfileProperties),
  AccountProfileMutationData: objectSchema([...accountProfileRequired, "mutation"], {
    ...accountProfileProperties,
    mutation: ref("MutationMetadata"),
  }),
  UpdateAccountProfileRequest: objectSchema(["clientMutationId", "email", "username"], {
    clientMutationId: shortTextSchema,
    email: {
      type: "string",
      format: "email",
      description:
        "The API never changes the email. A different address is refused with 403 email_change_requires_web " +
        "when the username is unchanged, and ignored when the username changes in the same request. " +
        "Email changes happen only in Account settings on the website, and a new address starts unverified. " +
        EMAIL_REQUEST_DESCRIPTION,
    },
    // Describes what the server accepts, not only the rule for a new username: the caller's
    // current username is accepted unchanged even when it predates the rule (app/lib/username.ts).
    username: {
      type: "string",
      minLength: 1,
      description: USERNAME_REQUEST_DESCRIPTION,
    },
  }),
  ProfilePhotoUploadRequest: objectSchema(["clientMutationId", "photo"], {
    clientMutationId: shortTextSchema,
    photo: { type: "string", format: "binary", description: "JPEG, PNG, GIF, or WebP profile photo up to 5MB." },
  }),
  RecipeImageUploadRequest: objectSchema(["clientMutationId", "photo"], {
    clientMutationId: shortTextSchema,
    photo: { type: "string", format: "binary", description: "JPG, PNG, or WebP recipe photo up to 5MB." },
    activateWhenReady: { type: "boolean", default: true },
    generateEditorial: { type: "boolean", default: true },
    promptAddition: { type: ["string", "null"], maxLength: 240 },
    postAsSpoon: { type: "boolean", default: false },
    note: boundedNullableStringSchema,
    nextTime: boundedNullableStringSchema,
    cookedAt: dateTimeSchema,
  }),
  AccountDeleteMutationRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  // Proof for DELETE /api/v1/me: the username typed back, plus the current password for an account
  // with one, or a fresh native Sign in with Apple credential for the linked Apple ID.
  DeleteAccountRequest: objectSchema(["confirmUsername"], {
    confirmUsername: shortTextSchema,
    password: { type: "string", minLength: 1, maxLength: 1024 },
    appleIdentityToken: { type: "string", minLength: 1, maxLength: 8192 },
    appleRawNonce: { type: "string", minLength: 1, maxLength: 256 },
  }),
  AccountDeletion: objectSchema(["deleted", "reassignedRecipes", "deletedRecipes"], {
    deleted: { const: true },
    reassignedRecipes: { type: "integer", minimum: 0 },
    deletedRecipes: { type: "integer", minimum: 0 },
  }),
  AccountExport: objectSchema(["format", "exportedAt", "account", "recipes", "cookbooks", "organizers", "smartCookbooks", "savedRecipes", "mealPlan", "shoppingList", "cooks"], {
    format: { const: "spoonjoy.account-export.v1" },
    exportedAt: dateTimeSchema,
    account: objectSchema(["id", "username", "email", "photoUrl", "createdAt", "signInMethods"], {
      id: idSchema,
      username: idSchema,
      email: idSchema,
      photoUrl: nullableStringSchema,
      createdAt: nullableDateTimeSchema,
      signInMethods: { type: "array", items: idSchema },
    }),
    recipes: {
      type: "array",
      items: objectSchema(["id", "title", "description", "servings", "sourceUrl", "visibility", "forkedFromRecipeId", "createdAt", "updatedAt", "deletedAt", "url", "steps", "tags", "categories", "tools", "movedInFrom", "covers"], {
        id: idSchema,
        title: idSchema,
        description: nullableStringSchema,
        servings: nullableStringSchema,
        sourceUrl: nullableStringSchema,
        visibility: { type: "string", enum: ["private", "household", "public"] },
        forkedFromRecipeId: nullableStringSchema,
        createdAt: nullableDateTimeSchema,
        updatedAt: nullableDateTimeSchema,
        deletedAt: nullableDateTimeSchema,
        url: idSchema,
        steps: {
          type: "array",
          items: objectSchema(["stepNum", "title", "description", "durationMinutes", "usesOutputOfSteps", "ingredients"], {
            stepNum: { type: "integer" },
            title: nullableStringSchema,
            description: { type: "string" },
            durationMinutes: { type: ["integer", "null"] },
            usesOutputOfSteps: { type: "array", items: { type: "integer" } },
            ingredients: {
              type: "array",
              items: objectSchema(["quantity", "unit", "name"], { quantity: { type: "number" }, unit: { type: "string" }, name: { type: "string" } }),
            },
          }),
        },
        tags: { type: "array", items: { type: "string" } },
        categories: { type: "array", items: { type: "string" } },
        tools: { type: "array", items: { type: "string" } },
        movedInFrom: {
          type: "array",
          items: objectSchema(["kind", "serverUrl", "sourceKey", "contentHash"], {
            kind: idSchema,
            serverUrl: nullableStringSchema,
            sourceKey: idSchema,
            contentHash: nullableStringSchema,
          }),
        },
        covers: {
          type: "array",
          items: objectSchema(["id", "active", "status", "sourceType", "imageUrl", "stylizedImageUrl", "sourceImageUrl", "createdAt"], {
            id: idSchema,
            active: { type: "boolean" },
            status: idSchema,
            sourceType: idSchema,
            imageUrl: nullableStringSchema,
            stylizedImageUrl: nullableStringSchema,
            sourceImageUrl: nullableStringSchema,
            createdAt: nullableDateTimeSchema,
          }),
        },
      }),
    },
    cookbooks: {
      type: "array",
      items: objectSchema(["id", "title", "createdAt", "recipes"], {
        id: idSchema,
        title: idSchema,
        createdAt: nullableDateTimeSchema,
        recipes: {
          type: "array",
          items: objectSchema(["id", "title", "chef", "addedAt"], { id: idSchema, title: idSchema, chef: idSchema, addedAt: nullableDateTimeSchema }),
        },
      }),
    },
    organizers: {
      type: "array",
      items: objectSchema(["kind", "name"], { kind: { type: "string", enum: ["tag", "category", "tool"] }, name: idSchema }),
    },
    smartCookbooks: {
      type: "array",
      items: objectSchema(["id", "title", "createdAt", "rules"], {
        id: idSchema,
        title: idSchema,
        createdAt: nullableDateTimeSchema,
        rules: {
          type: "array",
          items: objectSchema(["side", "kind", "name"], {
            side: { type: "string", enum: ["with", "without"] },
            kind: exportedOrganizerKindSchema,
            name: nullableStringSchema,
          }),
        },
      }),
    },
    savedRecipes: {
      type: "array",
      items: objectSchema(["id", "title", "chef", "savedAt"], { id: idSchema, title: idSchema, chef: idSchema, savedAt: nullableDateTimeSchema }),
    },
    mealPlan: {
      description: "The person's own meal plan. Null when they have none.",
      anyOf: [objectSchema(["timeZone", "firstDayOfWeek", "entries", "rules"], {
        timeZone: idSchema,
        firstDayOfWeek: { type: "integer", minimum: 0, maximum: 6 },
        entries: {
          type: "array",
          items: objectSchema(["id", "date", "mealType", "kind", "recipeId", "recipeTitle", "title", "note", "scaleFactor"], {
            id: idSchema,
            date: localDateSchema,
            mealType: mealTypeSchema,
            kind: { type: "string", enum: ["recipe", "note"] },
            recipeId: nullableStringSchema,
            recipeTitle: nullableStringSchema,
            title: { type: "string" },
            note: { type: "string" },
            scaleFactor: { type: "number" },
          }),
        },
        rules: {
          type: "array",
          items: objectSchema(["weekday", "mealType", "organizers"], {
            weekday: { type: ["integer", "null"], minimum: 0, maximum: 6, description: "0 is Sunday. Null means any day." },
            mealType: { type: ["string", "null"], description: "Null means any meal." },
            organizers: { type: "array", items: objectSchema(["kind", "name"], { kind: exportedOrganizerKindSchema, name: nullableStringSchema }) },
          }),
        },
      }), { type: "null" }],
    },
    shoppingList: {
      type: "array",
      items: objectSchema(["name", "quantity", "unit", "checked", "category"], {
        name: idSchema,
        quantity: { type: ["number", "null"] },
        unit: nullableStringSchema,
        checked: { type: "boolean" },
        category: nullableStringSchema,
      }),
    },
    cooks: {
      type: "array",
      items: objectSchema(["id", "recipeId", "recipeTitle", "cookedAt", "note", "nextTime", "photoUrl"], {
        id: idSchema,
        recipeId: idSchema,
        recipeTitle: idSchema,
        cookedAt: nullableDateTimeSchema,
        note: nullableStringSchema,
        nextTime: nullableStringSchema,
        photoUrl: nullableStringSchema,
      }),
    },
  }),
  NativeChefRef: objectSchema(["id", "username", "photoUrl"], { id: shortTextSchema, username: shortTextSchema, photoUrl: nullableStringSchema }),
  NativeChefRow: objectSchema(["chefId", "username", "photoUrl", "interactionCounts", "latestInteractionAt"], {
    chefId: shortTextSchema,
    username: shortTextSchema,
    photoUrl: nullableStringSchema,
    interactionCounts: objectSchema(["spoons", "forks", "cookbookSaves"], {
      spoons: { type: "integer", minimum: 0 },
      forks: { type: "integer", minimum: 0 },
      cookbookSaves: { type: "integer", minimum: 0 },
    }),
    latestInteractionAt: dateTimeSchema,
  }),
  NativeChefList: objectSchema(["total", "rows"], { total: { type: "integer", minimum: 0 }, rows: { type: "array", items: ref("NativeChefRow") } }),
  NativeChefActivity: objectSchema(["id", "kind", "direction", "eventAt", "actor", "otherChef", "recipe", "cookbook", "label"], {
    id: shortTextSchema,
    kind: { type: "string", enum: ["spooned", "forked", "saved"] },
    direction: { type: "string", enum: ["outbound", "inbound"] },
    eventAt: dateTimeSchema,
    actor: ref("NativeChefRef"),
    otherChef: ref("NativeChefRef"),
    recipe: { oneOf: [objectSchema(["id", "title"], { id: shortTextSchema, title: shortTextSchema }), { type: "null" }] },
    cookbook: { oneOf: [objectSchema(["id", "title"], { id: shortTextSchema, title: shortTextSchema }), { type: "null" }] },
    label: shortTextSchema,
  }),
  CookingNowRecipe: objectSchema(["id", "title", "coverImageUrl", "href", "canonicalUrl"], {
    id: shortTextSchema,
    title: shortTextSchema,
    coverImageUrl: nullableStringSchema,
    href: shortTextSchema,
    canonicalUrl: shortTextSchema,
  }),
  CookingNowEntry: objectSchema(["recipe", "activeStepId", "activeStepIndex", "stepCount", "checkedCount", "totalCount", "allCheckedAt", "touchedAt", "expiresAt"], {
    recipe: ref("CookingNowRecipe"),
    activeStepId: nullableStringSchema,
    activeStepIndex: { type: "integer", minimum: 0 },
    stepCount: { type: "integer", minimum: 0 },
    checkedCount: { type: "integer", minimum: 0 },
    totalCount: { type: "integer", minimum: 0 },
    allCheckedAt: nullableDateTimeSchema,
    touchedAt: dateTimeSchema,
    expiresAt: dateTimeSchema,
  }),
  CreateReportRequest: objectSchema(["targetType", "targetId", "reason"], {
    targetType: { type: "string", enum: ["recipe", "chef", "spoon", "cookbook"] },
    targetId: shortTextSchema,
    reason: { type: "string", enum: ["spam", "offensive", "harassment", "copyright", "other"] },
    details: { type: "string", maxLength: 1000 },
  }),
  ContentReport: objectSchema(["report"], {
    report: objectSchema(["id", "status"], { id: shortTextSchema, status: { type: "string", enum: ["open", "actioned", "dismissed"] } }),
  }),
  BlockedChef: objectSchema(["chef", "createdAt"], {
    chef: objectSchema(["id", "username", "photoUrl"], { id: shortTextSchema, username: shortTextSchema, photoUrl: nullableStringSchema }),
    createdAt: dateTimeSchema,
  }),
  BlockedChefList: objectSchema(["blocks"], { blocks: { type: "array", items: ref("BlockedChef") } }),
  CreateBlockRequest: objectSchema(["chefId"], { chefId: shortTextSchema }),
  CreatedBlock: objectSchema(["block"], { block: ref("BlockedChef") }),
  Unblocked: objectSchema(["unblocked"], { unblocked: { type: "boolean", enum: [true] } }),
  CookingNow: objectSchema(["recipes"], {
    recipes: { type: "array", maxItems: 50, items: ref("CookingNowEntry") },
  }),
  NativeChefs: objectSchema(["viewer", "fellowChefs", "chefsUsingMyRecipes", "activity"], {
    viewer: ref("NativeChefRef"),
    fellowChefs: ref("NativeChefList"),
    chefsUsingMyRecipes: ref("NativeChefList"),
    activity: { type: "array", items: ref("NativeChefActivity") },
  }),
  PublicProfileCover: objectSchema(["coverImageUrl", "coverProvenanceLabel"], {
    coverImageUrl: { ...nullableStringSchema, format: "uri" },
    coverProvenanceLabel: nullableStringSchema,
  }),
  PublicProfileSummary: objectSchema(["id", "username", "photoUrl", "joinedLabel", "joinedAt", "href", "canonicalUrl"], {
    id: shortTextSchema,
    username: shortTextSchema,
    photoUrl: { ...nullableStringSchema, format: "uri" },
    joinedLabel: { type: "string", description: "Join month in UTC, for example \"Joined Jun 2026\"." },
    joinedAt: dateTimeSchema,
    href: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  PublicProfileRecipe: objectSchema(["id", "title", "description", "servings", "coverImageUrl", "coverProvenanceLabel", "href", "canonicalUrl"], {
    id: shortTextSchema,
    title: { type: "string" },
    description: nullableStringSchema,
    servings: nullableStringSchema,
    coverImageUrl: { ...nullableStringSchema, format: "uri" },
    coverProvenanceLabel: nullableStringSchema,
    href: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  PublicProfileCookbookRecipe: objectSchema(["id", "title", "coverImageUrl", "coverProvenanceLabel", "href", "canonicalUrl"], {
    id: shortTextSchema,
    title: { type: "string" },
    coverImageUrl: { ...nullableStringSchema, format: "uri" },
    coverProvenanceLabel: nullableStringSchema,
    href: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  PublicProfileCookbook: objectSchema(["id", "title", "recipeCount", "recipes", "href", "canonicalUrl"], {
    id: shortTextSchema,
    title: { type: "string" },
    recipeCount: { type: "integer", minimum: 0 },
    recipes: { type: "array", items: ref("PublicProfileCookbookRecipe"), description: "Up to four of the cookbook's most recently added recipes." },
    href: { type: "string" },
    canonicalUrl: uriSchema,
  }),
  PublicProfileSpoon: objectSchema(["id", "cookedAt", "photoUrl", "note", "nextTime", "chef", "recipe", "coverImageUrl", "coverProvenanceLabel"], {
    id: shortTextSchema,
    cookedAt: dateTimeSchema,
    photoUrl: { ...nullableStringSchema, format: "uri" },
    note: nullableStringSchema,
    nextTime: nullableStringSchema,
    chef: ref("NativeChefRef"),
    recipe: objectSchema(["id", "title", "chefId"], { id: shortTextSchema, title: { type: "string" }, chefId: shortTextSchema }),
    coverImageUrl: { ...nullableStringSchema, format: "uri" },
    coverProvenanceLabel: nullableStringSchema,
  }),
  PublicProfile: objectSchema(["profile", "isOwner", "recipes", "recipeCount", "recipesNextCursor", "cookbooks", "recentSpoons", "fellowChefsCount", "kitchenVisitorsCount"], {
    profile: ref("PublicProfileSummary"),
    isOwner: { type: "boolean", description: "True when the request's credentials belong to this chef." },
    recipes: { type: "array", items: ref("PublicProfileRecipe"), description: "Up to 24 recipes, most recently changed first." },
    recipeCount: { type: "integer", minimum: 0 },
    recipesNextCursor: { ...nullableStringSchema, description: "Pass as after to read the next page of recipes. Null on the last page." },
    cookbooks: { type: "array", items: ref("PublicProfileCookbook") },
    recentSpoons: { type: "array", items: ref("PublicProfileSpoon"), description: "Up to 10 of the chef's most recent cooks." },
    fellowChefsCount: { type: "integer", minimum: 0 },
    kitchenVisitorsCount: { type: "integer", minimum: 0 },
  }),
  PublicProfileGraphRow: objectSchema(["chefId", "username", "photoUrl", "href", "canonicalUrl", "interactionCounts", "latestInteractionAt"], {
    chefId: shortTextSchema,
    username: shortTextSchema,
    photoUrl: { ...nullableStringSchema, format: "uri" },
    href: { type: "string" },
    canonicalUrl: uriSchema,
    interactionCounts: objectSchema(["spoons", "forks", "cookbookSaves"], {
      spoons: { type: "integer", minimum: 0 },
      forks: { type: "integer", minimum: 0 },
      cookbookSaves: { type: "integer", minimum: 0 },
    }),
    latestInteractionAt: dateTimeSchema,
  }),
  PublicProfileGraph: objectSchema(["profile", "direction", "isOwner", "page", "pageSize", "total", "nextCursor", "rows", "emptyState"], {
    profile: objectSchema(["id", "username", "href", "canonicalUrl"], { id: shortTextSchema, username: shortTextSchema, href: { type: "string" }, canonicalUrl: uriSchema }),
    direction: { type: "string", enum: ["fellow-chefs", "kitchen-visitors"] },
    isOwner: { type: "boolean" },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    total: { type: "integer", minimum: 0 },
    nextCursor: { ...nullableStringSchema, description: "The next page number as a string, or null on the last page." },
    rows: { type: "array", items: ref("PublicProfileGraphRow") },
    emptyState: {
      oneOf: [
        objectSchema(["title", "message", "systemImage"], { title: { type: "string" }, message: { type: "string" }, systemImage: { type: "string" } }),
        { type: "null" },
      ],
    },
  }),
  NotificationPreferences: objectSchema(notificationPreferenceRequired, notificationPreferenceProperties),
  NotificationPreferencesMutationData: objectSchema([...notificationPreferenceRequired, "mutation"], {
    ...notificationPreferenceProperties,
    mutation: ref("MutationMetadata"),
  }),
  UpdateNotificationPreferencesRequest: objectSchema([
    "clientMutationId",
    "notifySpoonOnMyRecipe",
    "notifyForkOfMyRecipe",
    "notifyCookbookSaveOfMine",
    "notifyFellowChefOriginCook",
  ], {
    clientMutationId: shortTextSchema,
    notifySpoonOnMyRecipe: { type: "boolean" },
    notifyForkOfMyRecipe: { type: "boolean" },
    notifyCookbookSaveOfMine: { type: "boolean" },
    notifyFellowChefOriginCook: { type: "boolean" },
  }),
  ApnsDeviceRegistrationRequest: objectSchema(["clientMutationId", "deviceId", "platform", "environment", "token"], {
    clientMutationId: shortTextSchema,
    deviceId: { type: "string", minLength: 1, maxLength: 160 },
    platform: { type: "string", enum: ["ios", "ipados", "macos"] },
    environment: { type: "string", enum: ["development", "production"] },
    token: { type: "string", minLength: 1, maxLength: 4096, description: "Raw APNs token. Spoonjoy stores only a hash and returns only tokenPrefix." },
    deviceName: nullableStringSchema,
    appVersion: nullableStringSchema,
  }),
  ApnsDevice: objectSchema(["id", "deviceId", "platform", "environment", "tokenPrefix", "deviceName", "appVersion", "enabledAt", "revokedAt", "lastRegisteredAt", "createdAt", "updatedAt"], {
    id: idSchema,
    deviceId: idSchema,
    platform: { type: "string", enum: ["ios", "ipados", "macos"] },
    environment: { type: "string", enum: ["development", "production"] },
    tokenPrefix: { type: "string", description: "First characters of the APNs token for diagnostics. The full token is never returned." },
    deviceName: nullableStringSchema,
    appVersion: nullableStringSchema,
    enabledAt: dateTimeSchema,
    revokedAt: nullableDateTimeSchema,
    lastRegisteredAt: dateTimeSchema,
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  }),
  ApnsDeviceRegistrationData: objectSchema(["created", "device", "mutation"], {
    created: { type: "boolean" },
    device: ref("ApnsDevice"),
    mutation: ref("MutationMetadata"),
  }),
  ApnsDeviceRevokeData: objectSchema(["revoked", "revokedCount", "device", "devices", "mutation"], {
    revoked: { type: "boolean" },
    revokedCount: { type: "integer", minimum: 0 },
    device: ref("ApnsDevice"),
    devices: arrayOf(ref("ApnsDevice")),
    mutation: ref("MutationMetadata"),
  }),
  OAuthConnectionSummary: objectSchema(["id", "clientId", "clientName", "issuer", "resource", "scopes", "createdAt", "refreshTokenCount", "accessTokenCount"], {
    id: { type: "string", pattern: "^conn_" },
    clientId: idSchema,
    clientName: { type: "string" },
    issuer: uriSchema,
    resource: nullableStringSchema,
    scopes: arrayOf({ type: "string" }),
    createdAt: dateTimeSchema,
    refreshTokenCount: { type: "integer", minimum: 0 },
    accessTokenCount: { type: "integer", minimum: 0 },
  }),
  SearchResult: objectSchema(["type", "id", "ownerId", "ownerUsername", "title", "subtitle", "snippet", "href", "canonicalUrl", "imageUrl", "score", "metadata"], {
    type: { type: "string", enum: ["recipe", "cookbook", "chef", "shopping-list-item"] },
    id: idSchema,
    ownerId: idSchema,
    ownerUsername: { type: "string" },
    title: { type: "string" },
    subtitle: { type: "string" },
    snippet: { type: "string" },
    href: { type: "string" },
    canonicalUrl: uriSchema,
    imageUrl: { type: ["string", "null"], format: "uri" },
    score: { type: "number", description: "Lower values are better for full-text ranked queries. Pantry queries (comma-separated alternatives) are ordered by how many alternatives each result matches first, then by this score. Empty-query recency results use 0." },
    metadata: {
      type: "object",
      additionalProperties: true,
      description: "Type-specific display metadata. Render values as data, not HTML.",
    },
  }),
  CredentialMetadata: objectSchema(["id", "name", "tokenPrefix", "scopes", "createdAt", "updatedAt", "lastUsedAt", "revokedAt", "expiresAt"], {
    id: idSchema,
    name: shortTextSchema,
    tokenPrefix: { type: "string" },
    scopes: arrayOf({ type: "string" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    lastUsedAt: nullableDateTimeSchema,
    revokedAt: nullableDateTimeSchema,
    expiresAt: nullableDateTimeSchema,
  }),
  ShoppingItem: objectSchema(["id", "name", "quantity", "unit", "checked", "checkedAt", "deletedAt", "categoryKey", "iconKey", "sortIndex", "updatedAt"], {
    id: idSchema,
    name: shortTextSchema,
    quantity: nullableNumberSchema,
    unit: boundedNullableStringSchema,
    checked: { type: "boolean" },
    checkedAt: nullableDateTimeSchema,
    deletedAt: nullableDateTimeSchema,
    categoryKey: boundedNullableStringSchema,
    iconKey: boundedNullableStringSchema,
    sortIndex: { type: "integer" },
    updatedAt: dateTimeSchema,
  }),
  ShoppingList: objectSchema(["id", "chef", "items", "updatedAt"], {
    id: idSchema,
    chef: ref("ChefSummary"),
    items: arrayOf(ref("ShoppingItem")),
    updatedAt: dateTimeSchema,
  }),
  MutationMetadata: objectSchema(["clientMutationId", "replayed"], {
    clientMutationId: shortTextSchema,
    replayed: { type: "boolean" },
  }),
  CreateRecipeSpoonRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    note: boundedNullableStringSchema,
    nextTime: boundedNullableStringSchema,
    cookedAt: dateTimeSchema,
    photoUrl: { type: ["string", "null"], maxLength: 2048 },
    useAsRecipeCover: { type: "boolean", default: false },
  }),
  CreateRecipeSpoonWithPhotoRequest: objectSchema(["clientMutationId", "photo"], {
    clientMutationId: shortTextSchema,
    photo: { type: "string", format: "binary", description: "JPG, PNG, or WebP spoon photo up to 5MB. Stored as the spoon's photo." },
    note: boundedNullableStringSchema,
    nextTime: boundedNullableStringSchema,
    cookedAt: dateTimeSchema,
    useAsRecipeCover: { type: "boolean", default: false },
  }),
  UpdateRecipeSpoonRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    note: boundedNullableStringSchema,
    nextTime: boundedNullableStringSchema,
    cookedAt: dateTimeSchema,
    photoUrl: { type: ["string", "null"], maxLength: 2048 },
  }),
  DeleteRecipeSpoonRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  SetRecipeCoverRequest: objectSchema(["clientMutationId", "variant"], {
    clientMutationId: shortTextSchema,
    variant: { type: "string", enum: ["image", "stylized"] },
  }),
  SetRecipeNoCoverRequest: objectSchema(["clientMutationId", "confirmNoCover"], {
    clientMutationId: shortTextSchema,
    confirmNoCover: { const: true },
  }),
  CreateRecipeCoverRequest: objectSchema(["clientMutationId", "imageUrl"], {
    clientMutationId: shortTextSchema,
    imageUrl: { type: "string", maxLength: 2048 },
    activate: { type: "boolean", default: false },
    generateEditorial: { type: "boolean", default: true },
    promptAddition: { type: ["string", "null"], maxLength: 240 },
  }),
  GenerateRecipeCoverRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    promptAddition: { type: ["string", "null"], maxLength: 240 },
    activateWhenReady: { type: "boolean", default: false },
  }),
  RegenerateRecipeCoverRequest: objectSchema(["clientMutationId", "coverId"], {
    clientMutationId: shortTextSchema,
    coverId: idSchema,
    promptAddition: { type: ["string", "null"], maxLength: 240 },
    activateWhenReady: { type: "boolean", default: false },
  }),
  ArchiveRecipeCoverRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    replacementCoverId: nullableStringSchema,
    replacementVariant: coverVariantSchema,
    confirmNoCover: { type: "boolean", default: false },
    deleteSafeObjects: { type: "boolean", default: false },
  }),
  CreateRecipeCoverFromSpoonRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    activate: { type: "boolean", default: false },
    generateEditorial: { type: "boolean", default: true },
  }),
  RecipeImportCapture: objectSchema(["source"], {
    source: { type: "string", enum: ["camera", "photo-library"] },
    assetIdentifier: nullableStringSchema,
  }),
  RecipeImportSource: {
    oneOf: [
      objectSchema(["type", "url"], {
        type: { const: "url" },
        url: uriSchema,
      }),
      objectSchema(["type", "url"], {
        type: { const: "video-url" },
        url: uriSchema,
      }),
      objectSchema(["type", "text"], {
        type: { const: "text" },
        text: { type: "string", minLength: 1, maxLength: 12288 },
        url: { ...nullableStringSchema, maxLength: 2048 },
        capture: { oneOf: [ref("RecipeImportCapture"), { type: "null" }] },
      }),
      objectSchema(["type", "jsonLd"], {
        type: { const: "json-ld" },
        jsonLd: { oneOf: [{ type: "object", additionalProperties: true }, { type: "array" }, { type: "string" }] },
        url: { ...nullableStringSchema, maxLength: 2048 },
      }),
    ],
  },
  RecipeImportRequest: objectSchema(["clientMutationId", "source"], {
    clientMutationId: shortTextSchema,
    source: ref("RecipeImportSource"),
    dryRun: { type: "boolean", default: false },
  }),
  RecipeImportBlocker: objectSchema(["capability", "provider", "resource"], {
    capability: { const: "ProviderSecret" },
    provider: { const: "openai" },
    resource: { const: "recipe-import" },
    retryAfterSeconds: { type: "integer", minimum: 1 },
  }),
  CreateTokenRequest: objectSchema(["name"], {
    name: shortTextSchema,
    scopes: {
      oneOf: [
        { type: "string" },
        arrayOf({ type: "string" }),
      ],
    },
    expiresInDays: {
      description: "Days until the token expires, from 1 to 365. Omit it for the 90-day default; send null or \"never\" for a token that never expires.",
      oneOf: [
        { type: "integer", minimum: 1, maximum: 365 },
        { type: "null" },
        { type: "string", enum: ["never"] },
      ],
    },
  }),
  CreateShoppingItemRequest: objectSchema(["clientMutationId", "name"], {
    clientMutationId: shortTextSchema,
    name: shortTextSchema,
    quantity: { type: "number", exclusiveMinimum: 0 },
    unit: boundedNullableStringSchema,
    categoryKey: boundedNullableStringSchema,
    iconKey: boundedNullableStringSchema,
  }),
  CheckShoppingItemRequest: objectSchema(["clientMutationId", "checked"], {
    clientMutationId: shortTextSchema,
    checked: { type: "boolean" },
  }),
  DeleteShoppingItemRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  AddRecipeIngredientsToShoppingListRequest: objectSchema(["clientMutationId", "recipeId"], {
    clientMutationId: shortTextSchema,
    recipeId: idSchema,
    scaleFactor: { type: "number", exclusiveMinimum: 0, default: 1 },
  }),
  ClearShoppingListRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  DiscoveryData: objectSchema(["app", "version", "status", "docsUrl", "openapiUrl", "sdkOpenapiUrl", "connectorOpenapiUrl", "resources", "photoVariants", "auth"], {
    app: { const: "spoonjoy" },
    version: { const: "v1" },
    status: { const: "ok" },
    docsUrl: { type: "string" },
    openapiUrl: { type: "string" },
    sdkOpenapiUrl: { type: "string" },
    connectorOpenapiUrl: { type: "string" },
    resources: arrayOf({ type: "object" }),
    photoVariants: objectSchema(["queryParameter", "widths", "contentType", "note"], {
      queryParameter: { const: "w", description: "Query parameter that asks a Spoonjoy-hosted /photos/ URL for a size variant." },
      widths: { ...arrayOf({ type: "integer" }), description: "Stored variant widths in pixels. A requested width rounds up to the next one and is capped at the largest." },
      contentType: { const: "image/webp" },
      note: { type: "string" },
    }),
    auth: { type: "object" },
  }),
  BuildDeployment: objectSchema(["id", "tag", "timestamp"], {
    id: { type: "string", description: "Cloudflare Worker version id for the running deployment." },
    tag: { type: "string", description: "Deploy tag Cloudflare attached to the version; empty string when none." },
    timestamp: { type: "string", description: "ISO timestamp Cloudflare recorded for the version; empty string when none." },
  }),
  HealthData: objectSchema(["ok", "version", "sourceSha", "deployment", "authenticated", "principal", "scopes"], {
    ok: { const: true },
    version: { const: "v1" },
    sourceSha: {
      type: "string",
      description:
        'The 40-char git commit SHA the running Worker was built from, or "unknown" outside a build. Deployed-identity proof for the web surface: a caller can assert it matches the change it expects to be live.',
    },
    deployment: {
      oneOf: [ref("BuildDeployment"), { type: "null" }],
      description: "Cloudflare version metadata for the running Worker, or null when the CF_VERSION_METADATA binding is unavailable.",
    },
    authenticated: { type: "boolean" },
    principal: { oneOf: [ref("ApiPrincipalSummary"), { type: "null" }] },
    scopes: arrayOf({ type: "string" }),
  }),
  SearchData: objectSchema(["query", "scope", "limit", "isAuthenticated", "results"], {
    query: { type: "string" },
    scope: { type: "string", enum: ["all", "recipes", "cookbooks", "chefs", "shopping-list"] },
    limit: { type: "integer" },
    isAuthenticated: { type: "boolean" },
    results: arrayOf(ref("SearchResult")),
  }),
  RecipeListData: objectSchema(["query", "limit", "cursor", "nextCursor", "hasMore", "recipes"], {
    query: nullableStringSchema,
    limit: { type: "integer" },
    cursor: nullableStringSchema,
    nextCursor: nullableStringSchema,
    hasMore: { type: "boolean" },
    recipes: arrayOf(ref("RecipeSummary")),
  }),
  RecipeDetailData: objectSchema(["recipe"], { recipe: ref("RecipeDetail") }),
  RecipeIngredientInput: objectSchema(["quantity", "unit", "name"], {
    quantity: { type: "number", minimum: 0.001, maximum: 99999 },
    unit: { type: "string", minLength: 1, maxLength: 50 },
    name: { type: "string", minLength: 1, maxLength: 100 },
  }),
  RecipeStepInput: objectSchema(["description"], {
    stepTitle: { type: ["string", "null"], maxLength: 200 },
    description: { type: "string", minLength: 1, maxLength: 5000 },
    duration: { type: ["integer", "null"], minimum: 1 },
    ingredients: arrayOf(ref("RecipeIngredientInput")),
    outputStepNums: {
      ...arrayOf({ type: "integer", minimum: 1 }),
      description: "Step numbers of earlier steps in this request whose output this step uses. Each must be lower than this step's own number (its 1-based position in steps).",
    },
  }),
  CreateRecipeRequest: objectSchema(["clientMutationId", "title"], {
    clientMutationId: shortTextSchema,
    title: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 2000 },
    servings: { type: ["string", "null"], maxLength: 100 },
    visibility: { ...recipeVisibilitySchema, description: `${recipeVisibilitySchema.description} Left out, the chef's default for new recipes decides.` },
    steps: arrayOf(ref("RecipeStepInput")),
  }),
  UpdateRecipeRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    title: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 2000 },
    servings: { type: ["string", "null"], maxLength: 100 },
    visibility: { ...recipeVisibilitySchema, description: `${recipeVisibilitySchema.description} Left out, it stays as it is.` },
    expectedUpdatedAt: {
      ...dateTimeSchema,
      description: "Optional precondition: the recipe's updatedAt as the client last read it. When given and the recipe has changed since, nothing is updated and the answer is 409 edit_conflict with the current recipe in error.details.recipe. Omit it to update whatever changed in between.",
    },
  }),
  DeleteRecipeRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  ForkRecipeRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    title: { type: ["string", "null"], minLength: 1, maxLength: 200 },
  }),
  CreateRecipeStepRequest: objectSchema(["clientMutationId", "description"], {
    clientMutationId: shortTextSchema,
    stepNum: { type: "integer", minimum: 1, description: "Optional next step number assertion. Omit to append." },
    stepTitle: { type: ["string", "null"], maxLength: 200 },
    description: { type: "string", minLength: 1, maxLength: 5000 },
    duration: { type: ["integer", "null"], minimum: 1 },
    ingredients: arrayOf(ref("RecipeIngredientInput")),
    outputStepNums: arrayOf({ type: "integer", minimum: 1 }),
  }),
  UpdateRecipeStepRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    stepTitle: { type: ["string", "null"], maxLength: 200 },
    description: { type: "string", minLength: 1, maxLength: 5000 },
    duration: { type: ["integer", "null"], minimum: 1 },
    outputStepNums: arrayOf({ type: "integer", minimum: 1 }),
  }),
  DeleteRecipeStepRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  CreateRecipeStepIngredientRequest: objectSchema(["clientMutationId", "quantity", "unit", "name"], {
    clientMutationId: shortTextSchema,
    quantity: { type: "number", minimum: 0.001, maximum: 99999 },
    unit: { type: "string", minLength: 1, maxLength: 50 },
    name: { type: "string", minLength: 1, maxLength: 100 },
  }),
  DeleteRecipeStepIngredientRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
  }),
  ReorderRecipeStepRequest: objectSchema(["clientMutationId", "stepId", "toStepNum"], {
    clientMutationId: shortTextSchema,
    stepId: idSchema,
    toStepNum: { type: "integer", minimum: 1 },
  }),
  ReplaceRecipeStepOutputUsesRequest: objectSchema(["clientMutationId", "inputStepId", "outputStepNums"], {
    clientMutationId: shortTextSchema,
    inputStepId: idSchema,
    outputStepNums: arrayOf({ type: "integer", minimum: 1 }),
  }),
  DeletedRecipeTombstone: objectSchema(["id", "deletedAt", "updatedAt"], {
    id: idSchema,
    deletedAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  }),
  DeletedRecipeStepTombstone: objectSchema(["id"], {
    id: idSchema,
  }),
  DeletedRecipeIngredientTombstone: objectSchema(["id"], {
    id: idSchema,
  }),
  RecipeForkMetadata: objectSchema(["appliedTitle", "sourceChef", "sourceRecipeId", "titleWasSuffixed"], {
    appliedTitle: { type: "string" },
    sourceChef: ref("ChefSummary"),
    sourceRecipeId: idSchema,
    titleWasSuffixed: { type: "boolean" },
  }),
  CreateRecipeData: objectSchema(["created", "recipe", "mutation"], {
    created: { type: "boolean" },
    recipe: unlessGone("RecipeDetail"),
    recipeId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  UpdateRecipeData: objectSchema(["updated", "recipe", "mutation"], {
    updated: { type: "boolean" },
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  DeleteRecipeData: objectSchema(["deleted", "recipe", "mutation"], {
    deleted: { type: "boolean" },
    recipe: ref("DeletedRecipeTombstone"),
    mutation: ref("MutationMetadata"),
  }),
  ForkRecipeData: objectSchema(["fork", "recipe", "mutation"], {
    fork: { oneOf: [ref("RecipeForkMetadata"), { type: "null" }], description: "Null only in the answer to a change sent again, when either recipe has been deleted since or the source is no longer the caller's to read." },
    recipe: unlessGone("RecipeDetail"),
    recipeId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  CreateRecipeStepData: objectSchema(["created", "step", "recipe", "mutation"], {
    created: { type: "boolean" },
    step: unlessGone("RecipeStep"),
    stepId: goneIdSchema,
    recipe: unlessGone("RecipeDetail"),
    recipeId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  UpdateRecipeStepData: objectSchema(["updated", "step", "recipe", "mutation"], {
    updated: { type: "boolean" },
    step: ref("RecipeStep"),
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  DeleteRecipeStepData: objectSchema(["deleted", "step", "recipe", "mutation"], {
    deleted: { type: "boolean" },
    step: ref("DeletedRecipeStepTombstone"),
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  CreateRecipeStepIngredientData: objectSchema(["created", "ingredient", "step", "recipe", "mutation"], {
    created: { type: "boolean" },
    ingredient: unlessGone("RecipeIngredient"),
    ingredientId: goneIdSchema,
    step: unlessGone("RecipeStep"),
    stepId: goneIdSchema,
    recipe: unlessGone("RecipeDetail"),
    recipeId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  DeleteRecipeStepIngredientData: objectSchema(["deleted", "ingredient", "step", "recipe", "mutation"], {
    deleted: { type: "boolean" },
    ingredient: ref("DeletedRecipeIngredientTombstone"),
    step: ref("RecipeStep"),
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  ReorderRecipeStepData: objectSchema(["reordered", "step", "recipe", "mutation"], {
    reordered: { type: "boolean" },
    step: ref("RecipeStep"),
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  ReplaceRecipeStepOutputUsesData: objectSchema(["replaced", "step", "recipe", "mutation"], {
    replaced: { type: "boolean" },
    step: ref("RecipeStep"),
    recipe: ref("RecipeDetail"),
    mutation: ref("MutationMetadata"),
  }),
  RecipeSpoonListData: objectSchema(["limit", "cursor", "nextCursor", "hasMore", "spoons"], {
    limit: { type: "integer" },
    cursor: nullableStringSchema,
    nextCursor: nullableStringSchema,
    hasMore: { type: "boolean" },
    spoons: arrayOf(ref("RecipeSpoon")),
  }),
  RecipeSpoonMutationData: objectSchema(["spoon", "mutation"], {
    spoon: unlessGone("RecipeSpoon"),
    spoonId: goneIdSchema,
    isOriginCook: { type: "boolean" },
    activeCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    previousActiveCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    createdCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    generationStatus: nullableStringSchema,
    removed: { type: "boolean" },
    mutation: ref("MutationMetadata"),
  }),
  RecipeCoverListData: objectSchema(["covers", "activeCover", "spoonImages", "pagination"], {
    covers: arrayOf(ref("RecipeCover")),
    activeCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    spoonImages: arrayOf(ref("RecipeCoverSpoonImage")),
    pagination: ref("RecipeCoverPagination"),
  }),
  RecipeCoverMutationData: objectSchema(["activeCover", "previousActiveCover", "mutation"], {
    activeCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    previousActiveCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    createdCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    archivedCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    generationStatus: nullableStringSchema,
    warnings: arrayOf({ type: "string" }),
    mutation: ref("MutationMetadata"),
  }),
  RecipeImageUploadData: objectSchema(["spoon", "activeCover", "previousActiveCover", "createdCover", "generationStatus", "mutation"], {
    spoon: { oneOf: [ref("RecipeSpoon"), { type: "null" }] },
    spoonId: goneIdSchema,
    activeCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    previousActiveCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    createdCover: { oneOf: [ref("RecipeCover"), { type: "null" }] },
    generationStatus: nullableStringSchema,
    mutation: ref("MutationMetadata"),
  }),
  RecipeImportData: objectSchema(["recipe", "importCode", "blockers", "mutation"], {
    recipe: { oneOf: [ref("RecipeDetail"), { type: "null" }] },
    recipeId: goneIdSchema,
    importCode: nullableStringSchema,
    blockers: arrayOf(ref("RecipeImportBlocker")),
    confidence: { type: ["string", "null"], enum: ["high", "medium", "low", null] },
    source: { type: ["string", "null"], enum: ["json-ld", "llm", "mixed", "video-oembed-llm", null] },
    existingRecipeId: nullableStringSchema,
    coverPending: { type: "boolean" },
    mutation: ref("MutationMetadata"),
  }),
  CookbookListData: objectSchema(["query", "limit", "cursor", "nextCursor", "hasMore", "cookbooks"], {
    query: nullableStringSchema,
    limit: { type: "integer" },
    cursor: nullableStringSchema,
    nextCursor: nullableStringSchema,
    hasMore: { type: "boolean" },
    cookbooks: arrayOf(ref("CookbookSummary")),
  }),
  CookbookDetailData: objectSchema(["cookbook"], { cookbook: ref("CookbookDetail") }),
  CreateCookbookData: objectSchema(["created", "cookbook", "mutation"], {
    created: { type: "boolean" },
    cookbook: unlessGone("CookbookDetail"),
    cookbookId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  UpdateCookbookData: objectSchema(["updated", "cookbook", "mutation"], {
    updated: { type: "boolean" },
    cookbook: ref("CookbookDetail"),
    mutation: ref("MutationMetadata"),
  }),
  DeleteCookbookData: objectSchema(["deleted", "cookbook", "mutation"], {
    deleted: { type: "boolean" },
    cookbook: ref("CookbookDetail"),
    mutation: ref("MutationMetadata"),
  }),
  CookbookRecipeMutationData: objectSchema(["recipeId", "cookbook", "mutation"], {
    added: { type: "boolean" },
    removed: { type: "boolean" },
    recipeId: idSchema,
    cookbook: ref("CookbookDetail"),
    mutation: ref("MutationMetadata"),
  }),
  OAuthConnectionListData: objectSchema(["connections"], {
    connections: arrayOf(ref("OAuthConnectionSummary")),
  }),
  DisconnectOAuthConnectionData: objectSchema(["disconnected", "connectionId", "clientId", "issuer", "resource", "revokedRefreshTokens", "revokedAccessTokens"], {
    disconnected: { type: "boolean" },
    connectionId: { type: "string", pattern: "^conn_" },
    clientId: idSchema,
    issuer: uriSchema,
    resource: nullableStringSchema,
    revokedRefreshTokens: { type: "integer", minimum: 0 },
    revokedAccessTokens: { type: "integer", minimum: 0 },
  }),
  TokenListData: objectSchema(["tokens"], { tokens: arrayOf(ref("CredentialMetadata")) }),
  CreateTokenData: objectSchema(["token", "credential"], {
    token: { type: "string" },
    credential: ref("CredentialMetadata"),
  }),
  RevokeTokenData: objectSchema(["revoked", "credential"], {
    revoked: { type: "boolean" },
    credential: ref("CredentialMetadata"),
  }),
  NativeProfileSnapshot: objectSchema(["id", "email", "username", "photoUrl", "joinedLabel", "createdAt", "updatedAt"], {
    id: idSchema,
    email: { type: "string", format: "email" },
    username: { type: "string", minLength: 1 },
    photoUrl: nullableStringSchema,
    joinedLabel: { type: "string" },
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  }),
  NativeSyncFreshness: objectSchema(["accountId", "environment", "schemaVersion", "sourceEndpoint", "generatedAt", "lastValidatedAt"], {
    accountId: idSchema,
    environment: { type: "string", enum: ["local", "preview", "production"] },
    schemaVersion: { type: "integer", minimum: 1 },
    sourceEndpoint: { const: "/api/v1/me/sync" },
    generatedAt: dateTimeSchema,
    lastValidatedAt: dateTimeSchema,
  }),
  NativeSyncTombstone: objectSchema(["resourceType", "resourceId", "parentResourceId", "title", "deletedAt", "updatedAt"], {
    resourceType: { type: "string", enum: ["recipe", "cookbook", "shoppingItem"] },
    resourceId: idSchema,
    parentResourceId: nullableStringSchema,
    title: nullableStringSchema,
    deletedAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  }),
  NativeSyncEntry: objectSchema(["action", "kind", "resourceId", "updatedAt"], {
    action: { type: "string", enum: ["upsert", "delete"] },
    kind: { type: "string", enum: ["profile", "recipe", "cookbook", "shoppingItem"] },
    resourceId: idSchema,
    updatedAt: dateTimeSchema,
    payload: {
      oneOf: [
        ref("NativeProfileSnapshot"),
        ref("RecipeDetail"),
        ref("CookbookDetail"),
        ref("ShoppingItem"),
        { type: "object", additionalProperties: true },
        { type: "null" },
      ],
    },
    tombstone: { oneOf: [ref("NativeSyncTombstone"), { type: "null" }] },
  }),
  NativeAccountSyncData: objectSchema(["freshness", "entries", "nextCursor", "hasMore"], {
    freshness: ref("NativeSyncFreshness"),
    entries: arrayOf(ref("NativeSyncEntry")),
    nextCursor: nullableStringSchema,
    hasMore: { type: "boolean" },
  }),
  ShoppingListData: objectSchema(["shoppingList", "nextCursor"], {
    shoppingList: ref("ShoppingList"),
    nextCursor: {
      type: "string",
      description: "Bootstrap cursor for /api/v1/shopping-list/sync. Store and pass back opaquely even when it looks like an ISO timestamp.",
    },
  }),
  ShoppingListSyncData: objectSchema(["items", "nextCursor", "hasMore"], {
    items: arrayOf(ref("ShoppingItem")),
    nextCursor: { type: "string", description: "Opaque v1.* sync cursor to store only after applying the whole page." },
    hasMore: { type: "boolean" },
  }),
  CreateShoppingItemData: objectSchema(["created", "updated", "item", "mutation"], {
    created: { type: "boolean" },
    updated: { type: "boolean" },
    item: unlessGone("ShoppingItem"),
    itemId: goneIdSchema,
    mutation: ref("MutationMetadata"),
  }),
  UpdateShoppingItemData: objectSchema(["item", "mutation"], {
    item: ref("ShoppingItem"),
    mutation: ref("MutationMetadata"),
  }),
  DeleteShoppingItemData: objectSchema(["removed", "item", "mutation"], {
    removed: { type: "boolean" },
    item: ref("ShoppingItem"),
    mutation: ref("MutationMetadata"),
  }),
  MealPlanSummary: objectSchema(["id", "kind"], {
    id: idSchema,
    kind: { type: "string", enum: ["cook", "household"] },
    householdId: { ...idSchema, description: "Whose plan it is, on a household's." },
  }),
  PlannedRecipe: objectSchema(["id", "title", "coverImageUrl", "state"], {
    id: { ...nullableStringSchema, description: "Null once the recipe went with its cook's account." },
    title: { type: "string", description: "The recipe's title now, or the one it was planned with when state isn't available." },
    coverImageUrl: nullableStringSchema,
    state: { type: "string", enum: ["available", "deleted", "unavailable"], description: "unavailable: its cook no longer shares it with the caller." },
  }),
  PlanEntry: objectSchema(["id", "version", "date", "mealType", "position", "kind", "recipe", "title", "note", "scaleFactor", "onShoppingList", "addedBy", "updatedAt"], {
    id: idSchema,
    version: { type: "string", description: "Names the entry's day, meal, text and servings; send it back as baseVersion. A change of position alone keeps it." },
    date: localDateSchema,
    mealType: mealTypeSchema,
    position: { type: "integer", minimum: 0, description: "Orders the entries of one meal; numbers can be skipped." },
    kind: { type: "string", enum: ["recipe", "note"] },
    recipe: { anyOf: [ref("PlannedRecipe"), { type: "null" }], description: "Null for a note." },
    title: { type: "string" },
    note: { type: "string" },
    scaleFactor: { type: "number", exclusiveMinimum: 0 },
    onShoppingList: { type: "boolean" },
    addedBy: { anyOf: [objectSchema(["id", "username"], { id: idSchema, username: { type: "string" } }), { type: "null" }] },
    updatedAt: dateTimeSchema,
  }),
  PlanData: objectSchema(["plan", "timeZone", "firstDayOfWeek", "entries", "syncCursor"], {
    plan: ref("MealPlanSummary"),
    timeZone: { type: "string" },
    firstDayOfWeek: { type: "integer", minimum: 0, maximum: 6, description: "0 is Sunday." },
    entries: { type: "array", items: ref("PlanEntry") },
    syncCursor: { type: "string", description: "Where GET /api/v1/plan/sync starts from for a client that has just read these days." },
  }),
  PlanEntryChange: objectSchema(["action", "id", "changedAt", "entry"], {
    action: { type: "string", enum: ["upsert", "delete"] },
    id: idSchema,
    changedAt: dateTimeSchema,
    entry: { anyOf: [ref("PlanEntry"), { type: "null" }], description: "Null when the entry was removed." },
  }),
  PlanSyncData: objectSchema(["plan", "changes", "nextCursor", "hasMore"], {
    plan: ref("MealPlanSummary"),
    changes: { type: "array", items: ref("PlanEntryChange") },
    nextCursor: { type: "string" },
    hasMore: { type: "boolean" },
  }),
  CreatePlanEntryData: objectSchema(["created", "removed", "id", "entry", "mutation"], {
    created: { type: "boolean", description: "False when an earlier send of the same add made the entry." },
    removed: { type: "boolean", description: "True when the entry this add made has been removed since; it isn't added back." },
    id: idSchema,
    entry: { anyOf: [ref("PlanEntry"), { type: "null" }] },
    mutation: ref("MutationMetadata"),
  }),
  MovePlanEntryData: objectSchema(["entry", "mutation"], { entry: ref("PlanEntry"), mutation: ref("MutationMetadata") }),
  DeletePlanEntryData: objectSchema(["removed", "id", "mutation"], { removed: { const: true }, id: idSchema, mutation: ref("MutationMetadata") }),
  CreatePlanEntryRequest: objectSchema(["clientMutationId", "kind", "date", "mealType"], {
    clientMutationId: { ...shortTextSchema, description: "Also decides the entry's id, so sending the same add again finds the same entry however late." },
    kind: { type: "string", enum: ["recipe", "note"] },
    date: localDateSchema,
    mealType: mealTypeSchema,
    position: { type: "integer", minimum: 0, description: "Its place among the meal's entries, 0 first. The end of the meal when left out." },
    recipeId: { ...idSchema, description: "Required for a recipe." },
    title: { type: "string", maxLength: MAX_TITLE_LENGTH, description: "Required for a note." },
    note: { type: "string", maxLength: MAX_NOTE_LENGTH },
    scaleFactor: { type: "number", exclusiveMinimum: 0, maximum: MAX_SCALE_FACTOR, default: 1 },
  }),
  MovePlanEntryRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    date: localDateSchema,
    mealType: mealTypeSchema,
    position: { type: "integer", minimum: 0, description: "Its place among the meal's other entries, 0 first." },
    baseVersion: baseVersionSchema,
  }),
  DeletePlanEntryRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema, baseVersion: baseVersionSchema }),
  ShoppingRecipeMutationSummary: objectSchema(["id", "title"], {
    id: idSchema,
    title: { type: "string" },
  }),
  AddRecipeIngredientsToShoppingListData: objectSchema(["recipe", "created", "updated", "items", "mutation"], {
    recipe: unlessGone("ShoppingRecipeMutationSummary"),
    recipeId: goneIdSchema,
    created: { type: "integer", minimum: 0 },
    updated: { type: "integer", minimum: 0 },
    items: arrayOf(ref("ShoppingItem")),
    mutation: ref("MutationMetadata"),
  }),
  ClearShoppingItemsData: objectSchema(["removed", "items", "mutation"], {
    removed: { type: "integer", minimum: 0 },
    items: arrayOf(ref("ShoppingItem")),
    mutation: ref("MutationMetadata"),
  }),
  DiscoveryEnvelope: successEnvelope(ref("DiscoveryData")),
  HealthEnvelope: successEnvelope(ref("HealthData")),
  SearchEnvelope: successEnvelope(ref("SearchData")),
  RecipeListEnvelope: successEnvelope(ref("RecipeListData")),
  RecipeDetailEnvelope: successEnvelope(ref("RecipeDetailData")),
  CreateRecipeEnvelope: successEnvelope(ref("CreateRecipeData")),
  UpdateRecipeEnvelope: successEnvelope(ref("UpdateRecipeData")),
  DeleteRecipeEnvelope: successEnvelope(ref("DeleteRecipeData")),
  ForkRecipeEnvelope: successEnvelope(ref("ForkRecipeData")),
  CreateRecipeStepEnvelope: successEnvelope(ref("CreateRecipeStepData")),
  UpdateRecipeStepEnvelope: successEnvelope(ref("UpdateRecipeStepData")),
  DeleteRecipeStepEnvelope: successEnvelope(ref("DeleteRecipeStepData")),
  CreateRecipeStepIngredientEnvelope: successEnvelope(ref("CreateRecipeStepIngredientData")),
  DeleteRecipeStepIngredientEnvelope: successEnvelope(ref("DeleteRecipeStepIngredientData")),
  ReorderRecipeStepEnvelope: successEnvelope(ref("ReorderRecipeStepData")),
  ReplaceRecipeStepOutputUsesEnvelope: successEnvelope(ref("ReplaceRecipeStepOutputUsesData")),
  RecipeSpoonListEnvelope: successEnvelope(ref("RecipeSpoonListData")),
  CreateRecipeSpoonEnvelope: successEnvelope(ref("RecipeSpoonMutationData")),
  UpdateRecipeSpoonEnvelope: successEnvelope(ref("RecipeSpoonMutationData")),
  DeleteRecipeSpoonEnvelope: successEnvelope(ref("RecipeSpoonMutationData")),
  RecipeCoverListEnvelope: successEnvelope(ref("RecipeCoverListData")),
  RecipeCoverMutationEnvelope: successEnvelope(ref("RecipeCoverMutationData")),
  RecipeImageUploadEnvelope: successEnvelope(ref("RecipeImageUploadData")),
  RecipeImportEnvelope: successEnvelope(ref("RecipeImportData")),
  CookbookListEnvelope: successEnvelope(ref("CookbookListData")),
  CookbookDetailEnvelope: successEnvelope(ref("CookbookDetailData")),
  CreateCookbookEnvelope: successEnvelope(ref("CreateCookbookData")),
  UpdateCookbookEnvelope: successEnvelope(ref("UpdateCookbookData")),
  DeleteCookbookEnvelope: successEnvelope(ref("DeleteCookbookData")),
  CookbookRecipeMutationEnvelope: successEnvelope(ref("CookbookRecipeMutationData")),
  CookbookRecipeRemoveEnvelope: successEnvelope(ref("CookbookRecipeMutationData")),
  AccountProfileEnvelope: successEnvelope(ref("AccountProfile")),
  AccountProfileMutationEnvelope: successEnvelope(ref("AccountProfileMutationData")),
  AccountDeletionEnvelope: successEnvelope(ref("AccountDeletion")),
  AccountExportEnvelope: successEnvelope(ref("AccountExport")),
  NotificationPreferencesEnvelope: successEnvelope(ref("NotificationPreferences")),
  NativeChefsEnvelope: successEnvelope(ref("NativeChefs")),
  CookingNowEnvelope: successEnvelope(ref("CookingNow")),
  ContentReportEnvelope: successEnvelope(ref("ContentReport")),
  BlockedChefListEnvelope: successEnvelope(ref("BlockedChefList")),
  CreatedBlockEnvelope: successEnvelope(ref("CreatedBlock")),
  UnblockedEnvelope: successEnvelope(ref("Unblocked")),
  PublicProfileEnvelope: successEnvelope(ref("PublicProfile")),
  PublicProfileGraphEnvelope: successEnvelope(ref("PublicProfileGraph")),
  NotificationPreferencesMutationEnvelope: successEnvelope(ref("NotificationPreferencesMutationData")),
  ApnsDeviceRegistrationEnvelope: successEnvelope(ref("ApnsDeviceRegistrationData")),
  ApnsDeviceRevokeEnvelope: successEnvelope(ref("ApnsDeviceRevokeData")),
  OAuthConnectionListEnvelope: successEnvelope(ref("OAuthConnectionListData")),
  DisconnectOAuthConnectionEnvelope: successEnvelope(ref("DisconnectOAuthConnectionData")),
  TokenListEnvelope: successEnvelope(ref("TokenListData")),
  CreateTokenEnvelope: successEnvelope(ref("CreateTokenData")),
  RevokeTokenEnvelope: successEnvelope(ref("RevokeTokenData")),
  NativeTelemetryEnvelope: successEnvelope(ref("NativeTelemetryData")),
  NativeConfigEnvelope: successEnvelope(ref("NativeConfigData")),
  NativeAppChallengeEnvelope: successEnvelope(ref("NativeAppChallengeData")),
  NativeAppKeyEnvelope: successEnvelope(ref("NativeAppKeyData")),
  NativeAccountSyncEnvelope: successEnvelope(ref("NativeAccountSyncData")),
  ShoppingListEnvelope: successEnvelope(ref("ShoppingListData")),
  ShoppingListSyncEnvelope: successEnvelope(ref("ShoppingListSyncData")),
  CreateShoppingItemEnvelope: successEnvelope(ref("CreateShoppingItemData")),
  UpdateShoppingItemEnvelope: successEnvelope(ref("UpdateShoppingItemData")),
  DeleteShoppingItemEnvelope: successEnvelope(ref("DeleteShoppingItemData")),
  AddRecipeIngredientsToShoppingListEnvelope: successEnvelope(ref("AddRecipeIngredientsToShoppingListData")),
  ClearShoppingItemsEnvelope: successEnvelope(ref("ClearShoppingItemsData")),
  PlanShoppingListRequest: objectSchema(["clientMutationId", "from", "to"], {
    clientMutationId: shortTextSchema,
    from: localDateSchema,
    to: { ...localDateSchema, description: `The last day to shop for, YYYY-MM-DD, at most ${MAX_SHOPPING_DAYS} days in all.` },
    listId: { ...idSchema, description: "Which of the household's shopping lists, for a household's plan. The caller's own plan goes on their own list." },
  }),
  PlanShoppingListData: objectSchema(["plan", "added", "missing", "mutation"], {
    plan: ref("MealPlanSummary"),
    added: { type: "integer", minimum: 0, description: "How many meals went on the list. Meals already on it don't count again." },
    missing: { type: "integer", minimum: 0, description: "How many meals had a recipe that is gone, so nothing was added for them." },
    mutation: ref("MutationMetadata"),
  }),
  PlanCalendarFeedData: objectSchema(["plan", "link"], {
    plan: ref("MealPlanSummary"),
    link: { anyOf: [objectSchema(["createdAt"], { createdAt: dateTimeSchema }), { type: "null" }], description: "Null when there is no link. The address itself is answered only when the link is made." },
  }),
  CreatePlanCalendarFeedData: objectSchema(["plan", "link", "replaced"], {
    plan: ref("MealPlanSummary"),
    link: objectSchema(["createdAt", "url", "webcalUrl"], {
      createdAt: dateTimeSchema,
      url: { type: "string", format: "uri", description: "Private: anyone who has it can read the plan. Shown this once." },
      webcalUrl: { type: "string", format: "uri", description: "The same address at webcal://, which opens the device's calendar app." },
    }),
    replaced: { type: "boolean", description: "True when the plan had a link before, which has stopped working." },
  }),
  HouseholdMember: objectSchema(["userId", "version", "username", "photoUrl", "role"], {
    userId: idSchema,
    version: { type: "string", description: "Changes with their role; send it back as baseVersion." },
    username: { type: "string" },
    photoUrl: { type: ["string", "null"] },
    role: { type: "string", enum: [...HOUSEHOLD_ROLES], description: "viewer reads what the household shares and changes nothing." },
  }),
  HouseholdInvite: objectSchema(["id", "role", "email", "expiresAt"], {
    id: idSchema,
    role: householdInviteRoleSchema,
    email: { type: ["string", "null"], description: "Set for an invite made for one address, which only that account can use." },
    expiresAt: { type: "string", format: "date-time" },
  }),
  HouseholdListItem: objectSchema(["id", "text", "checked", "addedBy"], {
    id: idSchema,
    text: { type: "string" },
    checked: { type: "boolean" },
    addedBy: { type: ["string", "null"], description: "Username of whoever added it; null once their account is gone." },
  }),
  HouseholdList: objectSchema(["id", "version", "name", "canDelete", "items"], {
    id: idSchema,
    version: { type: "string", description: "Changes with the list's items; send it back as baseVersion to delete the list only as you saw it." },
    name: { type: "string" },
    canDelete: { type: "boolean", description: "Whether the caller may delete the whole list: its maker and the household's owners may." },
    items: { type: "array", items: ref("HouseholdListItem") },
  }),
  Household: objectSchema(["id", "version", "name", "myRole", "members", "invites", "lists"], {
    id: idSchema,
    version: { type: "string", description: "Changes with the household's name; send it back as baseVersion." },
    name: { type: "string" },
    myRole: { type: "string", enum: [...HOUSEHOLD_ROLES] },
    members: { type: "array", items: ref("HouseholdMember"), description: "In the order they joined." },
    invites: { type: "array", items: ref("HouseholdInvite"), description: "The invites that still work, for an owner; empty for everyone else." },
    lists: { type: "array", items: ref("HouseholdList") },
  }),
  HouseholdsData: objectSchema(["changed", "version"], {
    changed: { type: "boolean", description: "False when nothing changed since the version asked about; households is then left out." },
    version: { type: "string", description: "Send it back as ?version= to ask whether anything changed." },
    households: { type: "array", items: ref("Household") },
  }),
  HouseholdData: objectSchema(["household", "mutation"], { household: ref("Household"), mutation: ref("MutationMetadata") }),
  CreateHouseholdData: objectSchema(["created", "household", "mutation"], { created: { const: true }, household: ref("Household"), mutation: ref("MutationMetadata") }),
  HouseholdRemovedData: objectSchema(["removed", "id", "household", "mutation"], {
    removed: { const: true },
    id: idSchema,
    household: { anyOf: [ref("Household"), { type: "null" }], description: "The household as it is now, or null when the caller has left it." },
    mutation: ref("MutationMetadata"),
  }),
  HouseholdInviteData: objectSchema(["created", "invite", "household", "mutation"], {
    created: { const: true },
    invite: objectSchema(["id", "url", "role", "email", "expiresAt"], {
      id: idSchema,
      url: { type: ["string", "null"], description: "The link to share. Only the first answer holds it: a resend answers null, so make another invite." },
      role: householdInviteRoleSchema,
      email: { type: ["string", "null"], description: "The one address whose account the link works for. Null for a link anyone holding it can use." },
      expiresAt: { type: "string", format: "date-time" },
    }),
    household: ref("Household"),
    mutation: ref("MutationMetadata"),
  }),
  HouseholdInvitePreviewData: objectSchema(["invite"], {
    invite: objectSchema(["status", "householdName", "role", "householdId"], {
      status: { type: "string", enum: ["usable", "expired", "used", "revoked"], description: "revoked: an owner turned it off. usable: it still works, though one made for an address lets in only that address's account (forDifferentAddress)." },
      householdName: { type: ["string", "null"], description: "Null when the invite can't be used, unless the caller is in the household." },
      role: { anyOf: [householdInviteRoleSchema, { type: "null" }], description: "What the invite lets someone join as. Null when householdName is." },
      householdId: { type: ["string", "null"], description: "Set only when the caller is in the household already, whatever the status." },
      forDifferentAddress: { type: "boolean", const: true, description: "Present only when a usable invite was made for an address that isn't the caller's, so they can't join with it. The address is never given." },
    }),
  }),
  JoinHouseholdData: objectSchema(["joined", "household", "mutation"], {
    joined: { type: "boolean", description: "False when the caller was in it already." },
    household: ref("Household"),
    mutation: ref("MutationMetadata"),
  }),
  CreateHouseholdListData: objectSchema(["created", "listId", "household", "mutation"], { created: { const: true }, listId: idSchema, household: ref("Household"), mutation: ref("MutationMetadata") }),
  CreateHouseholdListItemData: objectSchema(["created", "itemId", "household", "mutation"], { created: { const: true }, itemId: idSchema, household: ref("Household"), mutation: ref("MutationMetadata") }),
  CreateHouseholdRequest: objectSchema(["clientMutationId", "name"], { clientMutationId: shortTextSchema, name: householdNameSchema }),
  RenameHouseholdRequest: objectSchema(["clientMutationId", "name"], { clientMutationId: shortTextSchema, name: householdNameSchema, baseVersion: organizerBaseVersionSchema }),
  SetHouseholdRoleRequest: objectSchema(["clientMutationId", "role"], {
    clientMutationId: shortTextSchema,
    role: { type: "string", enum: [...HOUSEHOLD_ROLES] },
    baseVersion: organizerBaseVersionSchema,
  }),
  InviteToHouseholdRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema, role: { ...householdInviteRoleSchema, default: "member" }, email: { type: "string", minLength: 1, description: "Makes the link work only for the account with this address. Spoonjoy doesn't mail it: the caller sends the link." } }),
  PreviewHouseholdInviteRequest: objectSchema(["inviteUrl"], { inviteUrl: inviteUrlSchema }),
  JoinHouseholdRequest: objectSchema(["clientMutationId", "inviteUrl"], { clientMutationId: shortTextSchema, inviteUrl: inviteUrlSchema }),
  CreateHouseholdListRequest: objectSchema(["clientMutationId", "name"], { clientMutationId: shortTextSchema, name: { type: "string", minLength: 1, maxLength: MAX_HOUSEHOLD_LIST_NAME_LENGTH } }),
  DeleteHouseholdListRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema, baseVersion: organizerBaseVersionSchema }),
  CreateHouseholdListItemRequest: objectSchema(["clientMutationId", "text"], { clientMutationId: shortTextSchema, text: { type: "string", minLength: 1, maxLength: MAX_HOUSEHOLD_LIST_ITEM_LENGTH, description: "What to buy, as someone would write it." } }),
  CheckHouseholdListItemRequest: objectSchema(["clientMutationId", "checked"], { clientMutationId: shortTextSchema, checked: { type: "boolean" } }),
  HouseholdDeleteRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema }),
  Organizer: objectSchema(["id", "version", "kind", "name", "slug"], {
    id: idSchema,
    version: { type: "string", description: "Changes when it is renamed; send it back as baseVersion." },
    kind: { type: "string", enum: [...ORGANIZER_KINDS] },
    name: { type: "string" },
    slug: { type: "string", description: "Names that differ only in case, accents or punctuation share a slug, and are one organizer." },
  }),
  RecipeOrganizers: objectSchema(["recipeId", "version", "organizerIds"], {
    recipeId: idSchema,
    version: { type: "string", description: `Changes when the recipe gains or loses one; "${NO_ORGANIZERS_VERSION}" when it carries none.` },
    organizerIds: { type: "array", items: idSchema },
  }),
  SmartCookbookRule: objectSchema(["side", "organizerId"], {
    side: { type: "string", enum: [...SMART_COOKBOOK_SIDES], description: "with: a recipe must carry the organizer. without: it must not." },
    organizerId: { ...idSchema, description: "Can name an organizer that has been deleted: a with rule on it then matches no recipe, and a without rule changes nothing." },
  }),
  SmartCookbook: objectSchema(["id", "version", "title", "rules"], {
    id: idSchema,
    version: { type: "string", description: "Changes with the title or the rules; send it back as baseVersion." },
    title: { type: "string" },
    rules: { type: "array", items: ref("SmartCookbookRule") },
  }),
  OrganizersData: objectSchema(["changed", "version"], {
    changed: { type: "boolean", description: "False when nothing changed since the version asked about; the lists are then left out." },
    version: { type: "string", description: "Send it back as ?version= to ask whether anything changed." },
    organizers: { type: "array", items: ref("Organizer") },
    recipes: { type: "array", items: ref("RecipeOrganizers"), description: "The caller's recipes that carry an organizer. One that is not here carries none." },
    smartCookbooks: { type: "array", items: ref("SmartCookbook") },
  }),
  SetRecipeOrganizersRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    tags: { ...organizerNamesSchema, description: "The recipe's tags by name, the whole list: a new name makes a tag, and one left off comes off the recipe. A kind left out stays as it is." },
    categories: organizerNamesSchema,
    tools: organizerNamesSchema,
    baseVersion: organizerBaseVersionSchema,
  }),
  RecipeOrganizersData: objectSchema(["recipe", "organizers", "mutation"], {
    recipe: ref("RecipeOrganizers"),
    organizers: { type: "array", items: ref("Organizer"), description: "The ones the recipe carries now, those just made included." },
    mutation: ref("MutationMetadata"),
  }),
  RenameOrganizerRequest: objectSchema(["clientMutationId", "name"], { clientMutationId: shortTextSchema, name: organizerNameSchema, baseVersion: organizerBaseVersionSchema }),
  OrganizerData: objectSchema(["organizer", "mutation"], { organizer: ref("Organizer"), mutation: ref("MutationMetadata") }),
  MergeOrganizersRequest: objectSchema(["clientMutationId", "organizerIds"], {
    clientMutationId: shortTextSchema,
    organizerIds: { type: "array", items: idSchema, minItems: 1, maxItems: MAX_ORGANIZERS_PER_REQUEST, description: "The ones that go. They must be of the kept one's kind." },
  }),
  MergeOrganizersData: objectSchema(["organizer", "mergedIds", "mutation"], { organizer: ref("Organizer"), mergedIds: { type: "array", items: idSchema }, mutation: ref("MutationMetadata") }),
  DeleteOrganizerRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema, baseVersion: organizerBaseVersionSchema }),
  OrganizerRemovedData: objectSchema(["removed", "id", "mutation"], { removed: { const: true }, id: idSchema, mutation: ref("MutationMetadata") }),
  CreateSmartCookbookRequest: objectSchema(["clientMutationId", "title", "rules"], {
    clientMutationId: shortTextSchema,
    title: { type: "string", minLength: 1, maxLength: SMART_COOKBOOK_TITLE_MAX_LENGTH },
    rules: { type: "array", items: ref("SmartCookbookRule"), minItems: 1, description: `At most ${ORGANIZER_FILTER_MAX} on each side.` },
  }),
  UpdateSmartCookbookRequest: objectSchema(["clientMutationId"], {
    clientMutationId: shortTextSchema,
    title: { type: "string", minLength: 1, maxLength: SMART_COOKBOOK_TITLE_MAX_LENGTH },
    rules: { type: "array", items: ref("SmartCookbookRule"), minItems: 1, description: "The whole list, in place of the rules it had." },
    baseVersion: organizerBaseVersionSchema,
  }),
  SmartCookbookData: objectSchema(["smartCookbook", "mutation"], { smartCookbook: ref("SmartCookbook"), mutation: ref("MutationMetadata") }),
  CreateSmartCookbookData: objectSchema(["created", "smartCookbook", "mutation"], {
    created: { type: "boolean", description: "False when the caller already had one with this title and these rules." },
    smartCookbook: ref("SmartCookbook"),
    mutation: ref("MutationMetadata"),
  }),
  SavedRecipe: objectSchema([...recipeSummaryRequired, "inSaved", "cookbooks"], {
    ...recipeSummaryProperties,
    inSaved: { type: "boolean", description: "True when the caller keeps it in Saved itself; false when it is here only because one of their cookbooks has it." },
    cookbooks: { type: "array", items: objectSchema(["id", "title"], { id: idSchema, title: { type: "string" } }), description: "The caller's cookbooks it is in." },
  }),
  SavedRecipesData: objectSchema(["changed", "version"], {
    changed: { type: "boolean", description: "False when nothing changed since the version asked about; the list is then left out." },
    version: { type: "string", description: "Send it back as ?version= to ask whether anything changed." },
    recipes: { type: "array", items: ref("SavedRecipe"), description: "Every recipe the caller keeps in Saved or in a cookbook, last saved first." },
  }),
  RecipeLayout: objectSchema([...RECIPE_VIEW_CHOICES], recipeLayoutProperties),
  RecipeLayoutData: objectSchema(["layout"], { layout: ref("RecipeLayout") }),
  ChangeRecipeLayoutRequest: { ...objectSchema([], {
    changedSecondsAgo: { type: "number", default: 0, description: "How long ago the cook made the change, worked out again each time it is sent. A choice they have changed since then, by more than five seconds, stays as it is. Less than 0 counts as 0." },
    ...recipeLayoutProperties,
  }), description: "Send the choices to change, at least one. The others stay as they are. To send a change again, add the time that has passed to changedSecondsAgo." },
  RecipeLayoutEnvelope: successEnvelope(ref("RecipeLayoutData")),
  NewRecipeVisibilityData: objectSchema(["visibility"], { visibility: recipeVisibilitySchema }),
  ChangeNewRecipeVisibilityRequest: objectSchema(["visibility"], { visibility: recipeVisibilitySchema }),
  NewRecipeVisibilityEnvelope: successEnvelope(ref("NewRecipeVisibilityData")),
  SaveRecipeRequest: objectSchema(["clientMutationId"], { clientMutationId: shortTextSchema }),
  SaveRecipeData: objectSchema(["recipeId", "inSaved", "mutation"], {
    recipeId: idSchema,
    inSaved: { type: "boolean" },
    mutation: ref("MutationMetadata"),
  }),
  SavedRecipesEnvelope: successEnvelope(ref("SavedRecipesData")),
  SaveRecipeEnvelope: successEnvelope(ref("SaveRecipeData")),
  HouseholdsEnvelope: successEnvelope(ref("HouseholdsData")),
  HouseholdEnvelope: successEnvelope(ref("HouseholdData")),
  CreateHouseholdEnvelope: successEnvelope(ref("CreateHouseholdData")),
  HouseholdRemovedEnvelope: successEnvelope(ref("HouseholdRemovedData")),
  HouseholdInviteEnvelope: successEnvelope(ref("HouseholdInviteData")),
  HouseholdInvitePreviewEnvelope: successEnvelope(ref("HouseholdInvitePreviewData")),
  JoinHouseholdEnvelope: successEnvelope(ref("JoinHouseholdData")),
  CreateHouseholdListEnvelope: successEnvelope(ref("CreateHouseholdListData")),
  CreateHouseholdListItemEnvelope: successEnvelope(ref("CreateHouseholdListItemData")),
  OrganizersEnvelope: successEnvelope(ref("OrganizersData")),
  RecipeOrganizersEnvelope: successEnvelope(ref("RecipeOrganizersData")),
  OrganizerEnvelope: successEnvelope(ref("OrganizerData")),
  MergeOrganizersEnvelope: successEnvelope(ref("MergeOrganizersData")),
  OrganizerRemovedEnvelope: successEnvelope(ref("OrganizerRemovedData")),
  SmartCookbookEnvelope: successEnvelope(ref("SmartCookbookData")),
  CreateSmartCookbookEnvelope: successEnvelope(ref("CreateSmartCookbookData")),
  PlanEnvelope: successEnvelope(ref("PlanData")),
  PlanSyncEnvelope: successEnvelope(ref("PlanSyncData")),
  CreatePlanEntryEnvelope: successEnvelope(ref("CreatePlanEntryData")),
  MovePlanEntryEnvelope: successEnvelope(ref("MovePlanEntryData")),
  DeletePlanEntryEnvelope: successEnvelope(ref("DeletePlanEntryData")),
  PlanShoppingListEnvelope: successEnvelope(ref("PlanShoppingListData")),
  PlanCalendarFeedEnvelope: successEnvelope(ref("PlanCalendarFeedData")),
  CreatePlanCalendarFeedEnvelope: successEnvelope(ref("CreatePlanCalendarFeedData")),
} satisfies Record<string, JsonSchema>;

const pathParameters = {
  id: { name: "id", in: "path", required: true, description: "Spoonjoy resource id from a previous list response.", schema: idSchema },
  recipeId: { name: "recipeId", in: "path", required: true, description: "Recipe id to add to or remove from an owned cookbook.", schema: idSchema },
  coverId: { name: "coverId", in: "path", required: true, description: "Recipe cover candidate id from GET /api/v1/recipes/{id}/covers.", schema: idSchema },
  spoonId: { name: "spoonId", in: "path", required: true, description: "Recipe spoon id from a cover-management spoon image candidate.", schema: idSchema },
  stepId: { name: "stepId", in: "path", required: true, description: "Recipe step id from the recipe detail response.", schema: idSchema },
  chefId: { name: "chefId", in: "path", required: true, description: "Id of a chef the authenticated chef blocked.", schema: idSchema },
  ingredientId: { name: "ingredientId", in: "path", required: true, description: "Recipe step ingredient id from the recipe detail response.", schema: idSchema },
  itemId: { name: "itemId", in: "path", required: true, description: "Shopping-list item id from GET /api/v1/shopping-list or /sync.", schema: idSchema },
  entryId: { name: "entryId", in: "path", required: true, description: "Meal plan entry id from GET /api/v1/plan or /sync.", schema: idSchema },
  householdId: { name: "householdId", in: "path", required: true, description: "Household id from GET /api/v1/households.", schema: idSchema },
  householdMemberId: { name: "userId", in: "path", required: true, description: "The person's userId from the household's members; the caller's own to leave.", schema: idSchema },
  householdInviteId: { name: "inviteId", in: "path", required: true, description: "Invite id from the household's invites.", schema: idSchema },
  householdListId: { name: "listId", in: "path", required: true, description: "List id from the household's lists.", schema: idSchema },
  householdListItemId: { name: "itemId", in: "path", required: true, description: "Item id from the list's items.", schema: idSchema },
  organizerId: { name: "organizerId", in: "path", required: true, description: "Id of a tag, category or tool from GET /api/v1/organizers.", schema: idSchema },
  smartCookbookId: { name: "smartCookbookId", in: "path", required: true, description: "Smart cookbook id from GET /api/v1/organizers.", schema: idSchema },
  credentialId: { name: "credentialId", in: "path", required: true, description: "Bearer credential id from GET /api/v1/tokens.", schema: idSchema },
  deviceId: { name: "deviceId", in: "path", required: true, description: "Native APNs device id provided during registration.", schema: idSchema },
  identifier: { name: "identifier", in: "path", required: true, description: "Chef username, or the chef's user id.", schema: idSchema },
  connectionId: { name: "connectionId", in: "path", required: true, description: "Opaque OAuth app connection id from GET /api/v1/me/connections.", schema: { type: "string", pattern: "^conn_" } },
  requestIdHeader: {
    name: "X-Request-Id",
    in: "header",
    required: false,
    description: "Optional client-generated request id. Spoonjoy echoes it in X-Request-Id and the REST envelope for logs, retries, and support.",
    schema: { type: "string", minLength: 1, maxLength: 160 },
  },
  clientMutationIdHeader: {
    name: "X-Client-Mutation-Id",
    in: "header",
    required: false,
    description: "Optional chef-wide idempotency key for this delete. Prefer the JSON body clientMutationId when possible, and use the same value when retrying the exact same request after a timeout.",
    schema: { type: "string", minLength: 1, maxLength: 160 },
  },
};

const queryParameters = {
  query: { name: "query", in: "query", required: false, description: "Search text. When both query and q are sent, query wins.", schema: { type: "string" } },
  q: { name: "q", in: "query", required: false, description: "Search-text alias for clients that conventionally use q. Ignored when query is also present.", schema: { type: "string" } },
  // /api/v1/search uses the full-text search index, so its query text has pantry semantics; the
  // shared query/q above stay plain substring matches for /api/v1/recipes and /api/v1/cookbooks.
  searchQuery: { name: "query", in: "query", required: false, description: "Search text. Without commas, every word must match. Commas separate alternatives: a result matching any of them is returned, ordered by how many alternatives it matches and then by relevance. At most 12 alternatives are used. When both query and q are sent, query wins.", schema: { type: "string" } },
  searchQ: { name: "q", in: "query", required: false, description: "Search-text alias for clients that conventionally use q, with the same comma-separated alternatives as query. Ignored when query is also present.", schema: { type: "string" } },
  scope: { name: "scope", in: "query", required: false, description: "Global search scope. The legacy value shopping is accepted as shopping-list.", schema: { type: "string", enum: ["all", "recipes", "cookbooks", "chefs", "shopping-list"], default: "all" } },
  cursor: { name: "cursor", in: "query", required: false, description: "Opaque pagination cursor returned as nextCursor. Catalog cursors are v1.* values; shopping-list sync also accepts an ISO timestamp only to start a sync.", schema: { type: "string" }, examples: { catalog: { value: "v1.cursor_from_nextCursor" }, sync: { value: "v1.cursor_or_iso_bootstrap" } } },
  limit: { name: "limit", in: "query", required: false, description: "Page size from 1 to 50. Defaults to 20.", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
  plan: { name: "plan", in: "query", required: false, description: "Which plan, by its id. The caller's own when left out.", schema: idSchema },
  planHousehold: { name: "household", in: "query", required: false, description: "Use this household's plan, by the household's id, instead of the caller's own.", schema: idSchema },
  planFrom: { name: "from", in: "query", required: true, description: "The first day to read, YYYY-MM-DD.", schema: { type: "string", format: "date" } },
  planTo: { name: "to", in: "query", required: true, description: `The last day to read, YYYY-MM-DD, at most ${MAX_PLAN_DAYS} days in all.`, schema: { type: "string", format: "date" } },
  planCursor: { name: "cursor", in: "query", required: false, description: "syncCursor from GET /api/v1/plan or nextCursor from the last sync. The whole plan from its first change when left out.", schema: { type: "string" } },
  householdsVersion: { name: "version", in: "query", required: false, description: "The version from the last read. An answer with changed: false means nothing is different.", schema: { type: "string", minLength: 1 } },
  householdListBaseVersion: { name: "baseVersion", in: "query", required: false, description: "baseVersion for a DELETE sent without a JSON body.", schema: { type: "string", minLength: 1 } },
  organizersVersion: { name: "version", in: "query", required: false, description: "The version from the last read. An answer with changed: false means nothing is different.", schema: { type: "string" } },
  savedRecipesVersion: { name: "version", in: "query", required: false, description: "The version from the last read. An answer with changed: false means nothing is different.", schema: { type: "string" } },
  organizerBaseVersion: { name: "baseVersion", in: "query", required: false, description: "baseVersion for a DELETE sent without a JSON body.", schema: { type: "string", minLength: 1 } },
  planBaseVersion: { name: "baseVersion", in: "query", required: false, description: "baseVersion for a DELETE sent without a JSON body.", schema: { type: "string", minLength: 1 } },
  offset: { name: "offset", in: "query", required: false, description: "Zero-based offset for owner cover-history pagination.", schema: { type: "integer", minimum: 0, default: 0 } },
  profileRecipesAfter: { name: "after", in: "query", required: false, description: "recipesNextCursor from the previous profile page; returns the chef's next 24 recipes.", schema: { type: "string" } },
  chefGraphPage: { name: "page", in: "query", required: false, description: "1-based page number. Defaults to 1.", schema: { type: "integer", minimum: 1, default: 1 } },
  chefGraphLimit: { name: "limit", in: "query", required: false, description: "Page size from 1 to 100. Defaults to 50.", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
  includeArchived: { name: "includeArchived", in: "query", required: false, description: "Include archived cover rows in owner cover history.", schema: { type: "boolean", default: false } },
  clientMutationId: { name: "clientMutationId", in: "query", required: false, description: "Optional chef-wide idempotency key for DELETE retries when a client cannot send a JSON body.", schema: { type: "string", minLength: 1, maxLength: 160 } },
};

const deleteIdempotencyParameters = (...parameters: unknown[]) => [
  ...parameters,
  pathParameters.clientMutationIdHeader,
  queryParameters.clientMutationId,
];

const operationMeta: Record<ResourcePath, Partial<Record<HttpMethod, OperationConfig>>> = {
  "/api/v1": {
    GET: { operationId: "getApiV1Root", tags: ["Discovery"], summary: "Discover the Spoonjoy API", auth: "optional", scopes: [], success: { 200: "DiscoveryEnvelope" }, errors: ["validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/health": {
    GET: { operationId: "getApiV1Health", tags: ["Discovery"], summary: "Check API health", auth: "optional", scopes: [], success: { 200: "HealthEnvelope" }, errors: ["validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/openapi.json": {
    GET: { operationId: "getApiV1OpenApi", tags: ["Discovery"], summary: "Fetch the OpenAPI document", auth: "optional", scopes: [], success: { 200: "OpenApiDocument" }, errors: ["validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/openapi.sdk.json": {
    GET: { operationId: "getApiV1SdkOpenApi", tags: ["Discovery"], summary: "Fetch the SDK OpenAPI profile", auth: "optional", scopes: [], success: { 200: "SdkOpenApiDocument" }, errors: ["validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/openapi.connector.json": {
    GET: { operationId: "getApiV1ConnectorOpenApi", tags: ["Discovery"], summary: "Fetch the no-code connector OpenAPI profile", auth: "optional", scopes: [], success: { 200: "ConnectorOpenApiDocument" }, errors: ["validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/auth/apple/native": {
    POST: { operationId: "postApiV1AuthAppleNative", tags: ["Auth"], summary: "Exchange a native Sign in with Apple credential for Spoonjoy app tokens", auth: "optional", scopes: [], success: { 201: "NativeAppleSignInEnvelope" }, errors: ["invalid_json", "validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "NativeAppleSignInRequest" },
  },
  "/api/v1/auth/password/native": {
    POST: { operationId: "postApiV1AuthPasswordNative", tags: ["Auth"], summary: "Exchange first-party native Spoonjoy username/password credentials for app tokens", auth: "optional", scopes: [], success: { 201: "NativePasswordSignInEnvelope" }, errors: ["invalid_json", "validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "NativePasswordSignInRequest" },
  },
  "/api/v1/native/telemetry": {
    POST: { operationId: "postApiV1NativeTelemetry", tags: ["Native"], summary: "Capture redacted first-party native app diagnostics", auth: "optional", scopes: [], success: { 202: "NativeTelemetryEnvelope" }, errors: ["invalid_json", "validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "NativeTelemetryRequest" },
  },
  "/api/v1/native/diagnostics": {
    POST: { operationId: "postApiV1NativeDiagnostics", tags: ["Native"], summary: "Capture MetricKit crash and hang summaries from the first-party native apps", auth: "optional", scopes: [], success: { 202: "NativeTelemetryEnvelope" }, errors: ["invalid_json", "validation_error", "invalid_token", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "NativeDiagnosticsRequest" },
  },
  "/api/v1/native/config": {
    GET: { operationId: "getApiV1NativeConfig", tags: ["Native"], summary: "Read which Spoonjoy Apple app features the server has switched off", auth: "optional", scopes: [], success: { 200: "NativeConfigEnvelope" }, errors: ["method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/native/app-challenge": {
    POST: { operationId: "postApiV1NativeAppChallenge", tags: ["Native"], summary: "Get random text for the Spoonjoy Apple app to sign with App Attest", auth: "optional", scopes: [], success: { 201: "NativeAppChallengeEnvelope" }, errors: ["not_found", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/native/app-key": {
    POST: { operationId: "postApiV1NativeAppKey", tags: ["Native"], summary: "Keep an App Attest key the Spoonjoy Apple app made on a device", auth: "optional", scopes: [], success: { 201: "NativeAppKeyEnvelope" }, errors: ["invalid_json", "validation_error", "not_found", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "NativeAppKeyRequest" },
  },
  "/api/v1/search": {
    GET: { operationId: "getApiV1Search", tags: ["Search"], summary: "Search recipes, cookbooks, chefs, and authorized private shopping-list items", auth: "optional", scopes: [], success: { 200: "SearchEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.searchQuery, queryParameters.searchQ, queryParameters.scope, queryParameters.limit] },
  },
  "/api/v1/recipes": {
    GET: { operationId: "getApiV1Recipes", tags: ["Recipes"], summary: "Search public recipes", auth: "optional", scopes: ["recipes:read"], success: { 200: "RecipeListEnvelope" }, errors: ["validation_error", "invalid_cursor", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.query, queryParameters.q, queryParameters.cursor, queryParameters.limit] },
    POST: { operationId: "postApiV1Recipes", tags: ["Recipes"], summary: "Create a recipe", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateRecipeRequest" },
  },
  "/api/v1/recipes/{id}": {
    GET: { operationId: "getApiV1Recipe", tags: ["Recipes"], summary: "Read one public recipe", auth: "optional", scopes: ["recipes:read"], success: { 200: "RecipeDetailEnvelope" }, errors: ["validation_error", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id] },
    PATCH: { operationId: "patchApiV1Recipe", tags: ["Recipes"], summary: "Update a recipe", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "UpdateRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "UpdateRecipeRequest" },
    DELETE: { operationId: "deleteApiV1Recipe", tags: ["Recipes"], summary: "Delete a recipe", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeleteRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id), requestBody: "DeleteRecipeRequest", requestBodyRequired: false },
  },
  "/api/v1/recipes/{id}/fork": {
    POST: { operationId: "postApiV1RecipeFork", tags: ["Recipes"], summary: "Fork a recipe", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "ForkRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "ForkRecipeRequest" },
  },
  "/api/v1/recipes/import": {
    POST: { operationId: "postApiV1RecipeImport", tags: ["Recipes"], summary: "Import a recipe from URL, video, text, or JSON-LD", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeImportEnvelope", 201: "RecipeImportEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "upstream_error", "upstream_timeout", "internal_error"], requestBody: "RecipeImportRequest" },
  },
  "/api/v1/recipes/{id}/steps": {
    POST: { operationId: "postApiV1RecipeSteps", tags: ["Recipe Steps"], summary: "Create a recipe step", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateRecipeStepEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "CreateRecipeStepRequest" },
  },
  "/api/v1/recipes/{id}/steps/{stepId}": {
    PATCH: { operationId: "patchApiV1RecipeStep", tags: ["Recipe Steps"], summary: "Update a recipe step", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "UpdateRecipeStepEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, pathParameters.stepId], requestBody: "UpdateRecipeStepRequest" },
    DELETE: { operationId: "deleteApiV1RecipeStep", tags: ["Recipe Steps"], summary: "Delete a recipe step", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeleteRecipeStepEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id, pathParameters.stepId), requestBody: "DeleteRecipeStepRequest", requestBodyRequired: false },
  },
  "/api/v1/recipes/{id}/steps/reorder": {
    POST: { operationId: "postApiV1RecipeStepsReorder", tags: ["Recipe Steps"], summary: "Reorder recipe steps", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "ReorderRecipeStepEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "ReorderRecipeStepRequest" },
  },
  "/api/v1/recipes/{id}/steps/{stepId}/ingredients": {
    POST: { operationId: "postApiV1RecipeStepIngredients", tags: ["Recipe Steps"], summary: "Add a step ingredient", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateRecipeStepIngredientEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, pathParameters.stepId], requestBody: "CreateRecipeStepIngredientRequest" },
  },
  "/api/v1/recipes/{id}/steps/{stepId}/ingredients/{ingredientId}": {
    DELETE: { operationId: "deleteApiV1RecipeStepIngredient", tags: ["Recipe Steps"], summary: "Delete a step ingredient", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeleteRecipeStepIngredientEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id, pathParameters.stepId, pathParameters.ingredientId), requestBody: "DeleteRecipeStepIngredientRequest", requestBodyRequired: false },
  },
  "/api/v1/recipes/{id}/step-output-uses": {
    PUT: { operationId: "putApiV1RecipeStepOutputUses", tags: ["Recipe Steps"], summary: "Replace step-output dependency uses", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "ReplaceRecipeStepOutputUsesEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "ReplaceRecipeStepOutputUsesRequest" },
  },
  "/api/v1/recipes/{id}/spoons": {
    GET: { operationId: "getApiV1RecipeSpoons", tags: ["Recipe Spoons"], summary: "List recent public cook events for one recipe", auth: "optional", scopes: ["recipes:read"], success: { 200: "RecipeSpoonListEnvelope" }, errors: ["validation_error", "invalid_cursor", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, queryParameters.cursor, queryParameters.limit] },
    POST: { operationId: "postApiV1RecipeSpoons", tags: ["Recipe Spoons"], summary: "Create a recipe spoon cook event", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateRecipeSpoonEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "CreateRecipeSpoonRequest", alternateMultipartRequestBody: { schema: "CreateRecipeSpoonWithPhotoRequest", encoding: { photo: { contentType: "image/jpeg,image/png,image/webp" } } } },
  },
  "/api/v1/recipes/{id}/spoons/{spoonId}": {
    PATCH: { operationId: "patchApiV1RecipeSpoon", tags: ["Recipe Spoons"], summary: "Update one owned recipe spoon cook event", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "UpdateRecipeSpoonEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, pathParameters.spoonId], requestBody: "UpdateRecipeSpoonRequest" },
    DELETE: { operationId: "deleteApiV1RecipeSpoon", tags: ["Recipe Spoons"], summary: "Soft-delete one owned recipe spoon cook event", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeleteRecipeSpoonEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id, pathParameters.spoonId), requestBody: "DeleteRecipeSpoonRequest", requestBodyRequired: false },
  },
  "/api/v1/recipes/{id}/image": {
    POST: { operationId: "postApiV1RecipeImage", tags: ["Recipe Covers"], summary: "Upload a first recipe photo, optionally preserve it as a Spoon, and queue editorialization", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "RecipeImageUploadEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "RecipeImageUploadRequest", requestBodyContentType: "multipart/form-data", requestBodyEncoding: { photo: { contentType: "image/jpeg,image/png,image/webp" } } },
  },
  "/api/v1/recipes/{id}/covers": {
    GET: { operationId: "getApiV1RecipeCovers", tags: ["Recipe Covers"], summary: "List owner recipe cover candidates and spoon photo sources", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeCoverListEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, queryParameters.includeArchived, queryParameters.limit, queryParameters.offset] },
    POST: { operationId: "postApiV1RecipeCovers", tags: ["Recipe Covers"], summary: "Create a cover candidate from an uploaded image URL", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "CreateRecipeCoverRequest" },
    PATCH: { operationId: "patchApiV1RecipeCovers", tags: ["Recipe Covers"], summary: "Set an explicit no-cover state", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "SetRecipeNoCoverRequest" },
  },
  "/api/v1/recipes/{id}/covers/{coverId}": {
    PATCH: { operationId: "patchApiV1RecipeCover", tags: ["Recipe Covers"], summary: "Set an existing cover variant active", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, pathParameters.coverId], requestBody: "SetRecipeCoverRequest" },
    DELETE: { operationId: "deleteApiV1RecipeCover", tags: ["Recipe Covers"], summary: "Archive a recipe cover candidate", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id, pathParameters.coverId), requestBody: "ArchiveRecipeCoverRequest", requestBodyRequired: false },
  },
  "/api/v1/recipes/{id}/covers/generate": {
    POST: { operationId: "postApiV1RecipeCoverGenerate", tags: ["Recipe Covers"], summary: "Generate an AI placeholder cover candidate", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "GenerateRecipeCoverRequest" },
  },
  "/api/v1/recipes/{id}/covers/regenerate": {
    POST: { operationId: "postApiV1RecipeCoverRegenerate", tags: ["Recipe Covers"], summary: "Regenerate the editorial image for a cover", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "RegenerateRecipeCoverRequest" },
  },
  "/api/v1/recipes/{id}/covers/from-spoon/{spoonId}": {
    POST: { operationId: "postApiV1RecipeCoverFromSpoon", tags: ["Recipe Covers"], summary: "Create a cover candidate from an existing spoon photo", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "RecipeCoverMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id, pathParameters.spoonId], requestBody: "CreateRecipeCoverFromSpoonRequest" },
  },
  "/api/v1/cookbooks": {
    GET: { operationId: "getApiV1Cookbooks", tags: ["Cookbooks"], summary: "Search public cookbooks", auth: "optional", scopes: ["cookbooks:read"], success: { 200: "CookbookListEnvelope" }, errors: ["validation_error", "invalid_cursor", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.query, queryParameters.q, queryParameters.cursor, queryParameters.limit] },
    POST: { operationId: "postApiV1Cookbooks", tags: ["Cookbooks"], summary: "Create an owned cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateCookbookEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateCookbookRequest" },
  },
  "/api/v1/cookbooks/{id}": {
    GET: { operationId: "getApiV1Cookbook", tags: ["Cookbooks"], summary: "Read one public cookbook", auth: "optional", scopes: ["cookbooks:read"], success: { 200: "CookbookDetailEnvelope" }, errors: ["validation_error", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id] },
    PATCH: { operationId: "patchApiV1Cookbook", tags: ["Cookbooks"], summary: "Rename an owned cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "UpdateCookbookEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "UpdateCookbookRequest" },
    DELETE: { operationId: "deleteApiV1Cookbook", tags: ["Cookbooks"], summary: "Delete an owned cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeleteCookbookEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "product_activation_pending", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id), requestBody: "DeleteCookbookRequest", requestBodyRequired: false },
  },
  "/api/v1/cookbooks/{id}/recipes/{recipeId}": {
    POST: { operationId: "postApiV1CookbookRecipe", tags: ["Cookbooks"], summary: "Add a recipe to an owned cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "CookbookRecipeMutationEnvelope", 201: "CookbookRecipeMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "product_activation_pending", "internal_error"], parameters: [pathParameters.id, pathParameters.recipeId], requestBody: "CookbookRecipeMutationRequest" },
    DELETE: { operationId: "deleteApiV1CookbookRecipe", tags: ["Cookbooks"], summary: "Remove a recipe from an owned cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "CookbookRecipeRemoveEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "product_activation_pending", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id, pathParameters.recipeId), requestBody: "CookbookRecipeMutationRequest", requestBodyRequired: false },
  },
  "/api/v1/users/{identifier}": {
    GET: { operationId: "getApiV1User", tags: ["Chefs"], summary: "Read a chef's public profile: recipes, cookbooks, recent cooks, and chef-graph counts", auth: "optional", scopes: [], success: { 200: "PublicProfileEnvelope" }, errors: ["invalid_cursor", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.identifier, queryParameters.profileRecipesAfter] },
  },
  "/api/v1/users/{identifier}/fellow-chefs": {
    GET: { operationId: "getApiV1UserFellowChefs", tags: ["Chefs"], summary: "List the chefs whose recipes this chef has cooked, forked, or saved", auth: "optional", scopes: [], success: { 200: "PublicProfileGraphEnvelope" }, errors: ["validation_error", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.identifier, queryParameters.chefGraphPage, queryParameters.chefGraphLimit] },
  },
  "/api/v1/users/{identifier}/kitchen-visitors": {
    GET: { operationId: "getApiV1UserKitchenVisitors", tags: ["Chefs"], summary: "List the chefs who have cooked, forked, or saved this chef's recipes", auth: "optional", scopes: [], success: { 200: "PublicProfileGraphEnvelope" }, errors: ["validation_error", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.identifier, queryParameters.chefGraphPage, queryParameters.chefGraphLimit] },
  },
  "/api/v1/me": {
    GET: { operationId: "getApiV1Me", tags: ["Account"], summary: "Read the authenticated account profile", auth: "bearer", scopes: ["account:read"], success: { 200: "AccountProfileEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"] },
    PATCH: { operationId: "patchApiV1Me", tags: ["Account"], summary: "Update the authenticated account username (the email cannot be changed through the API)", auth: "bearer", scopes: ["account:write"], success: { 200: "AccountProfileMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "email_change_requires_web", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "UpdateAccountProfileRequest" },
    DELETE: { operationId: "deleteApiV1Me", tags: ["Account"], summary: "Permanently delete the authenticated account after re-authentication", auth: "bearer", scopes: ["account:write"], success: { 200: "AccountDeletionEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "DeleteAccountRequest" },
  },
  "/api/v1/me/export": {
    GET: { operationId: "getApiV1MeExport", tags: ["Account"], summary: "Download everything the authenticated account put into Spoonjoy as JSON", auth: "bearer", scopes: ["account:read", "kitchen:read"], success: { 200: "AccountExportEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/me/sync": {
    GET: { operationId: "getApiV1MeSync", tags: ["Account"], summary: "Bootstrap native offline account data", auth: "bearer", scopes: ["account:read", "kitchen:read"], success: { 200: "NativeAccountSyncEnvelope" }, errors: ["invalid_cursor", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.cursor, queryParameters.limit] },
  },
  "/api/v1/me/chefs": {
    GET: { operationId: "getApiV1MeChefs", tags: ["Account"], summary: "Read the signed-in chef's fellow chefs, kitchen visitors, and recent chef activity", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "NativeChefsEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/me/photo": {
    POST: { operationId: "postApiV1MePhoto", tags: ["Account"], summary: "Upload the authenticated account profile photo", auth: "bearer", scopes: ["account:write"], success: { 200: "AccountProfileMutationEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "ProfilePhotoUploadRequest", requestBodyContentType: "multipart/form-data", requestBodyEncoding: { photo: { contentType: "image/jpeg,image/png,image/gif,image/webp" } } },
    DELETE: { operationId: "deleteApiV1MePhoto", tags: ["Account"], summary: "Remove the authenticated account profile photo", auth: "bearer", scopes: ["account:write"], success: { 200: "AccountProfileMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(), requestBody: "AccountDeleteMutationRequest", requestBodyRequired: false },
  },
  "/api/v1/me/notification-preferences": {
    GET: { operationId: "getApiV1MeNotificationPreferences", tags: ["Account"], summary: "Read account notification preferences", auth: "bearer", scopes: ["account:read"], success: { 200: "NotificationPreferencesEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
    PATCH: { operationId: "patchApiV1MeNotificationPreferences", tags: ["Account"], summary: "Update account notification preferences", auth: "bearer", scopes: ["account:write"], success: { 200: "NotificationPreferencesMutationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "UpdateNotificationPreferencesRequest" },
  },
  "/api/v1/me/apns-devices": {
    POST: { operationId: "postApiV1MeApnsDevices", tags: ["Account"], summary: "Register or refresh a native APNs device", auth: "bearer", scopes: ["account:write"], success: { 200: "ApnsDeviceRegistrationEnvelope", 201: "ApnsDeviceRegistrationEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "ApnsDeviceRegistrationRequest" },
  },
  "/api/v1/me/apns-devices/{deviceId}": {
    DELETE: { operationId: "deleteApiV1MeApnsDevice", tags: ["Account"], summary: "Revoke native APNs registrations for one device", auth: "bearer", scopes: ["account:write"], success: { 200: "ApnsDeviceRevokeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.deviceId), requestBody: "AccountDeleteMutationRequest", requestBodyRequired: false },
  },
  "/api/v1/me/connections": {
    GET: { operationId: "getApiV1MeConnections", tags: ["Account"], summary: "List OAuth app connections for the authenticated account", auth: "bearer", scopes: ["tokens:read"], success: { 200: "OAuthConnectionListEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/me/connections/{connectionId}": {
    DELETE: { operationId: "deleteApiV1MeConnection", tags: ["Account"], summary: "Disconnect an OAuth app connection", auth: "bearer", scopes: ["tokens:write"], success: { 200: "DisconnectOAuthConnectionEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.connectionId] },
  },
  "/api/v1/cooking-now": {
    GET: { operationId: "getApiV1CookingNow", tags: ["Cooking"], summary: "List the recipes the signed-in cook has in progress, most recently touched first", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "CookingNowEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/reports": {
    POST: { operationId: "postApiV1Reports", tags: ["Moderation"], summary: "Report a recipe, cookbook, cook log or chef to Spoonjoy's moderators; hides it from the reporter at once and returns the reporter's open report about the same target when there is one", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "ContentReportEnvelope", 200: "ContentReportEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateReportRequest" },
  },
  "/api/v1/blocks": {
    GET: { operationId: "getApiV1Blocks", tags: ["Moderation"], summary: "List the chefs the authenticated chef blocked, newest first", auth: "bearer", scopes: ["account:read"], success: { 200: "BlockedChefListEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
    POST: { operationId: "postApiV1Blocks", tags: ["Moderation"], summary: "Block a chef: hides their recipes, cookbooks, cooks and profile and stops their notifications", auth: "bearer", scopes: ["account:write"], success: { 200: "CreatedBlockEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateBlockRequest" },
  },
  "/api/v1/blocks/{chefId}": {
    DELETE: { operationId: "deleteApiV1Block", tags: ["Moderation"], summary: "Unblock a chef", auth: "bearer", scopes: ["account:write"], success: { 200: "UnblockedEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.chefId] },
  },
  "/api/v1/shopping-list": {
    GET: { operationId: "getApiV1ShoppingList", tags: ["Shopping List"], summary: "Read the authenticated shopping list", auth: "bearer", scopes: ["shopping_list:read"], success: { 200: "ShoppingListEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
  },
  "/api/v1/shopping-list/sync": {
    GET: { operationId: "getApiV1ShoppingListSync", tags: ["Shopping List"], summary: "Sync shopping-list changes", auth: "bearer", scopes: ["shopping_list:read"], success: { 200: "ShoppingListSyncEnvelope" }, errors: ["invalid_cursor", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.cursor, queryParameters.limit] },
  },
  "/api/v1/shopping-list/items": {
    POST: { operationId: "postApiV1ShoppingListItems", tags: ["Shopping List"], summary: "Add or restore a shopping-list item", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "CreateShoppingItemEnvelope", 201: "CreateShoppingItemEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateShoppingItemRequest" },
  },
  "/api/v1/shopping-list/items/{itemId}": {
    PATCH: { operationId: "patchApiV1ShoppingListItem", tags: ["Shopping List"], summary: "Set a shopping-list item checked state", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "UpdateShoppingItemEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.itemId], requestBody: "CheckShoppingItemRequest" },
    DELETE: { operationId: "deleteApiV1ShoppingListItem", tags: ["Shopping List"], summary: "Remove a shopping-list item", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "DeleteShoppingItemEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.itemId), requestBody: "DeleteShoppingItemRequest", requestBodyRequired: false },
  },
  "/api/v1/shopping-list/add-from-recipe": {
    POST: { operationId: "postApiV1ShoppingListAddFromRecipe", tags: ["Shopping List"], summary: "Add recipe ingredients to the shopping list", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "AddRecipeIngredientsToShoppingListEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "AddRecipeIngredientsToShoppingListRequest" },
  },
  "/api/v1/shopping-list/clear-completed": {
    POST: { operationId: "postApiV1ShoppingListClearCompleted", tags: ["Shopping List"], summary: "Clear completed shopping-list items", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "ClearShoppingItemsEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "ClearShoppingListRequest" },
  },
  "/api/v1/shopping-list/clear-all": {
    POST: { operationId: "postApiV1ShoppingListClearAll", tags: ["Shopping List"], summary: "Clear all shopping-list items", auth: "bearer", scopes: ["shopping_list:write"], success: { 200: "ClearShoppingItemsEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "ClearShoppingListRequest" },
  },
  "/api/v1/plan": {
    GET: { operationId: "getApiV1Plan", tags: ["Meal Plan"], summary: "Read the days of the meal plan", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "PlanEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [queryParameters.planFrom, queryParameters.planTo, queryParameters.plan, queryParameters.planHousehold] },
  },
  "/api/v1/plan/sync": {
    GET: { operationId: "getApiV1PlanSync", tags: ["Meal Plan"], summary: "Sync meal plan changes", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "PlanSyncEnvelope" }, errors: ["invalid_cursor", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [queryParameters.planCursor, queryParameters.limit, queryParameters.plan, queryParameters.planHousehold] },
  },
  "/api/v1/plan/entries": {
    POST: { operationId: "postApiV1PlanEntries", tags: ["Meal Plan"], summary: "Plan a recipe or a note", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "CreatePlanEntryEnvelope", 201: "CreatePlanEntryEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "recipe_unavailable", "method_not_allowed", "rate_limited", "not_allowed", "temporarily_unavailable", "internal_error"], parameters: [queryParameters.plan, queryParameters.planHousehold], requestBody: "CreatePlanEntryRequest" },
  },
  "/api/v1/plan/entries/{entryId}": {
    PATCH: { operationId: "patchApiV1PlanEntry", tags: ["Meal Plan"], summary: "Move a planned meal", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "MovePlanEntryEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "not_allowed", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.entryId, queryParameters.plan, queryParameters.planHousehold], requestBody: "MovePlanEntryRequest" },
    DELETE: { operationId: "deleteApiV1PlanEntry", tags: ["Meal Plan"], summary: "Remove a planned meal", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "DeletePlanEntryEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "not_allowed", "temporarily_unavailable", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.entryId), queryParameters.planBaseVersion, queryParameters.plan, queryParameters.planHousehold], requestBody: "DeletePlanEntryRequest", requestBodyRequired: false },
  },
  "/api/v1/plan/shopping-list": {
    POST: { operationId: "postApiV1PlanShoppingList", tags: ["Meal Plan"], summary: "Add planned meals to the shopping list", auth: "bearer", scopes: ["kitchen:read", "shopping_list:write"], success: { 200: "PlanShoppingListEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "not_allowed", "temporarily_unavailable", "internal_error"], parameters: [queryParameters.plan, queryParameters.planHousehold], requestBody: "PlanShoppingListRequest" },
  },
  "/api/v1/plan/calendar-feed": {
    GET: { operationId: "getApiV1PlanCalendarFeed", tags: ["Meal Plan"], summary: "Say whether the plan has a calendar link", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "PlanCalendarFeedEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.plan] },
    POST: { operationId: "postApiV1PlanCalendarFeed", tags: ["Meal Plan"], summary: "Make a calendar link, replacing any earlier one", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreatePlanCalendarFeedEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.plan] },
    DELETE: { operationId: "deleteApiV1PlanCalendarFeed", tags: ["Meal Plan"], summary: "Turn the calendar link off", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "PlanCalendarFeedEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.plan] },
  },
  "/api/v1/organizers": {
    GET: { operationId: "getApiV1Organizers", tags: ["Organizers"], summary: "Read tags, categories, tools and smart cookbooks", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "OrganizersEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.organizersVersion] },
  },
  "/api/v1/organizers/{organizerId}": {
    PATCH: { operationId: "patchApiV1Organizer", tags: ["Organizers"], summary: "Rename a tag, category or tool", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "OrganizerEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "name_taken", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.organizerId], requestBody: "RenameOrganizerRequest" },
    DELETE: { operationId: "deleteApiV1Organizer", tags: ["Organizers"], summary: "Delete a tag, category or tool", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "OrganizerRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.organizerId), queryParameters.organizerBaseVersion], requestBody: "DeleteOrganizerRequest", requestBodyRequired: false },
  },
  "/api/v1/organizers/{organizerId}/merge": {
    POST: { operationId: "postApiV1OrganizerMerge", tags: ["Organizers"], summary: "Merge others of its kind into a tag, category or tool", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "MergeOrganizersEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.organizerId], requestBody: "MergeOrganizersRequest" },
  },
  "/api/v1/recipes/{id}/organizers": {
    PUT: { operationId: "putApiV1RecipeOrganizers", tags: ["Organizers"], summary: "Set a recipe's tags, categories and tools", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeOrganizersEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "SetRecipeOrganizersRequest" },
  },
  "/api/v1/smart-cookbooks": {
    POST: { operationId: "postApiV1SmartCookbooks", tags: ["Organizers"], summary: "Make a smart cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "CreateSmartCookbookEnvelope", 201: "CreateSmartCookbookEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "name_taken", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateSmartCookbookRequest" },
  },
  "/api/v1/smart-cookbooks/{smartCookbookId}": {
    PATCH: { operationId: "patchApiV1SmartCookbook", tags: ["Organizers"], summary: "Change a smart cookbook's title or rules", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "SmartCookbookEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "name_taken", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.smartCookbookId], requestBody: "UpdateSmartCookbookRequest" },
    DELETE: { operationId: "deleteApiV1SmartCookbook", tags: ["Organizers"], summary: "Delete a smart cookbook", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "OrganizerRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "edit_conflict", "method_not_allowed", "rate_limited", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.smartCookbookId), queryParameters.organizerBaseVersion], requestBody: "DeleteOrganizerRequest", requestBodyRequired: false },
  },
  "/api/v1/me/recipe-layout": {
    GET: { operationId: "getApiV1RecipeLayout", tags: ["Recipes"], summary: "Read how your recipes are laid out", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "RecipeLayoutEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
    PATCH: { operationId: "patchApiV1RecipeLayout", tags: ["Recipes"], summary: "Change how your recipes are laid out", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "RecipeLayoutEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], requestBody: "ChangeRecipeLayoutRequest" },
  },
  "/api/v1/me/new-recipe-visibility": {
    GET: { operationId: "getApiV1NewRecipeVisibility", tags: ["Recipes"], summary: "Read who can see your new recipes", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "NewRecipeVisibilityEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
    PATCH: { operationId: "patchApiV1NewRecipeVisibility", tags: ["Recipes"], summary: "Change who can see your new recipes", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "NewRecipeVisibilityEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], requestBody: "ChangeNewRecipeVisibilityRequest" },
  },
  "/api/v1/saved-recipes": {
    GET: { operationId: "getApiV1SavedRecipes", tags: ["Recipes"], summary: "List the recipes you saved", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "SavedRecipesEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], parameters: [queryParameters.savedRecipesVersion] },
  },
  "/api/v1/saved-recipes/{id}": {
    PUT: { operationId: "putApiV1SavedRecipe", tags: ["Recipes"], summary: "Keep a recipe in Saved", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "SaveRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.id], requestBody: "SaveRecipeRequest" },
    DELETE: { operationId: "deleteApiV1SavedRecipe", tags: ["Recipes"], summary: "Take a recipe out of Saved", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "SaveRecipeEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "internal_error"], parameters: deleteIdempotencyParameters(pathParameters.id), requestBody: "SaveRecipeRequest", requestBodyRequired: false },
  },
  "/api/v1/households": {
    GET: { operationId: "getApiV1Households", tags: ["Households"], summary: "Read the households, their people and shared shopping lists", auth: "bearer", scopes: ["kitchen:read"], success: { 200: "HouseholdsEnvelope" }, errors: ["authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [queryParameters.householdsVersion] },
    POST: { operationId: "postApiV1Households", tags: ["Households"], summary: "Start a household", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateHouseholdEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], requestBody: "CreateHouseholdRequest" },
  },
  "/api/v1/households/{householdId}": {
    PATCH: { operationId: "patchApiV1Household", tags: ["Households"], summary: "Rename a household", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "edit_conflict", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId], requestBody: "RenameHouseholdRequest" },
  },
  "/api/v1/households/{householdId}/members/{userId}": {
    PATCH: { operationId: "patchApiV1HouseholdMember", tags: ["Households"], summary: "Change someone's role", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "edit_conflict", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId, pathParameters.householdMemberId], requestBody: "SetHouseholdRoleRequest" },
    DELETE: { operationId: "deleteApiV1HouseholdMember", tags: ["Households"], summary: "Take someone out, or leave", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.householdId, pathParameters.householdMemberId)], requestBody: "HouseholdDeleteRequest", requestBodyRequired: false },
  },
  "/api/v1/households/{householdId}/invites": {
    POST: { operationId: "postApiV1HouseholdInvites", tags: ["Households"], summary: "Make an invite link", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "HouseholdInviteEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId], requestBody: "InviteToHouseholdRequest" },
  },
  "/api/v1/households/{householdId}/invites/{inviteId}": {
    DELETE: { operationId: "deleteApiV1HouseholdInvite", tags: ["Households"], summary: "Turn an invite off", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.householdId, pathParameters.householdInviteId)], requestBody: "HouseholdDeleteRequest", requestBodyRequired: false },
  },
  "/api/v1/household-invites/preview": {
    POST: { operationId: "postApiV1HouseholdInvitePreview", tags: ["Households"], summary: "See what an invite link joins, without using it", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdInvitePreviewEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], requestBody: "PreviewHouseholdInviteRequest" },
  },
  "/api/v1/household-invites/accept": {
    POST: { operationId: "postApiV1HouseholdInviteAccept", tags: ["Households"], summary: "Join a household with an invite link", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "JoinHouseholdEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], requestBody: "JoinHouseholdRequest" },
  },
  "/api/v1/households/{householdId}/lists": {
    POST: { operationId: "postApiV1HouseholdLists", tags: ["Households"], summary: "Make a shared shopping list", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateHouseholdListEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId], requestBody: "CreateHouseholdListRequest" },
  },
  "/api/v1/households/{householdId}/lists/{listId}": {
    DELETE: { operationId: "deleteApiV1HouseholdList", tags: ["Households"], summary: "Delete a shared shopping list", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "edit_conflict", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.householdId, pathParameters.householdListId), queryParameters.householdListBaseVersion], requestBody: "DeleteHouseholdListRequest", requestBodyRequired: false },
  },
  "/api/v1/households/{householdId}/lists/{listId}/items": {
    POST: { operationId: "postApiV1HouseholdListItems", tags: ["Households"], summary: "Add an item to a shared shopping list", auth: "bearer", scopes: ["kitchen:write"], success: { 201: "CreateHouseholdListItemEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId, pathParameters.householdListId], requestBody: "CreateHouseholdListItemRequest" },
  },
  "/api/v1/households/{householdId}/lists/{listId}/items/{itemId}": {
    PATCH: { operationId: "patchApiV1HouseholdListItem", tags: ["Households"], summary: "Check an item on or off", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [pathParameters.householdId, pathParameters.householdListId, pathParameters.householdListItemId], requestBody: "CheckHouseholdListItemRequest" },
    DELETE: { operationId: "deleteApiV1HouseholdListItem", tags: ["Households"], summary: "Take an item off a shared shopping list", auth: "bearer", scopes: ["kitchen:write"], success: { 200: "HouseholdRemovedEnvelope" }, errors: ["invalid_json", "validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_allowed", "not_found", "idempotency_conflict", "idempotency_in_progress", "method_not_allowed", "rate_limited", "temporarily_unavailable", "internal_error"], parameters: [...deleteIdempotencyParameters(pathParameters.householdId, pathParameters.householdListId, pathParameters.householdListItemId)], requestBody: "HouseholdDeleteRequest", requestBodyRequired: false },
  },
  "/api/v1/tokens": {
    GET: { operationId: "getApiV1Tokens", tags: ["Tokens"], summary: "List bearer credentials", auth: "bearer", scopes: ["tokens:read"], success: { 200: "TokenListEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"] },
    POST: { operationId: "postApiV1Tokens", tags: ["Tokens"], summary: "Create a bearer credential", auth: "bearer", scopes: ["tokens:write"], success: { 201: "CreateTokenEnvelope" }, errors: ["invalid_json", "validation_error", "invalid_scope", "authentication_required", "invalid_token", "insufficient_scope", "method_not_allowed", "rate_limited", "internal_error"], requestBody: "CreateTokenRequest" },
  },
  "/api/v1/tokens/{credentialId}": {
    DELETE: { operationId: "deleteApiV1Token", tags: ["Tokens"], summary: "Revoke a bearer credential", auth: "bearer", scopes: ["tokens:write"], success: { 200: "RevokeTokenEnvelope" }, errors: ["validation_error", "authentication_required", "invalid_token", "insufficient_scope", "not_found", "method_not_allowed", "rate_limited", "internal_error"], parameters: [pathParameters.credentialId] },
  },
};

const exampleTimestamp = "2026-06-01T00:00:00.000Z";
const exampleChef = { id: "chef_1", username: "ari" };
const exampleSourceChef = { id: "chef_source", username: "jules" };
const examplePrincipal = { ...exampleChef, source: "bearer" };
const exampleRecipeIngredient = { id: "ingredient_1", name: "pasta", quantity: 1, unit: "lb" };
const exampleGarlicIngredient = { id: "ingredient_2", name: "garlic", quantity: 2, unit: "cloves" };
const exampleRecipeStep = {
  id: "step_1",
  stepNum: 1,
  stepTitle: null,
  description: "Boil pasta.",
  duration: null,
  ingredients: [exampleRecipeIngredient],
  usingSteps: [],
};
const exampleRecipeStepOutputUse = {
  id: "step_use_1",
  inputStepNum: 2,
  outputStepNum: 1,
  outputOfStep: { stepNum: 1, stepTitle: null },
};
const exampleDependentRecipeStep = {
  id: "step_2",
  stepNum: 2,
  stepTitle: "Sauce",
  description: "Toss pasta with sauce.",
  duration: 3,
  ingredients: [],
  usingSteps: [exampleRecipeStepOutputUse],
};
const exampleDependentRecipeStepWithGarlic = {
  ...exampleDependentRecipeStep,
  ingredients: [exampleGarlicIngredient],
};
const exampleCookbookLink = {
  id: "cookbook_1",
  title: "Weeknights",
  href: "/cookbooks/cookbook_1",
  canonicalUrl: "https://spoonjoy.app/cookbooks/cookbook_1",
};
const exampleRecipeSummary = {
  id: "recipe_1",
  title: "Pasta",
  description: "Weeknight pasta",
  servings: "4",
  chef: exampleChef,
  coverImageUrl: "https://spoonjoy.app/photos/recipes/recipe_1/cover.jpg",
  coverProvenanceLabel: "Original photo",
  coverSourceType: "chef-upload",
  coverVariant: "image",
  href: "/recipes/recipe_1",
  canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
  attribution: {
    creditText: "Pasta by ari on Spoonjoy",
    canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
    sourceUrl: "https://example.com/original-pasta",
    sourceHost: "example.com",
    sourceRecipe: null,
  },
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleRecipeDetail = {
  ...exampleRecipeSummary,
  visibility: "public",
  steps: [exampleRecipeStep, exampleDependentRecipeStep],
  cookbooks: [exampleCookbookLink],
};
const exampleRecipeDetailAfterStepDelete = {
  ...exampleRecipeDetail,
  steps: [exampleRecipeStep],
};
const exampleRecipeDetailWithGarlic = {
  ...exampleRecipeDetail,
  steps: [exampleRecipeStep, exampleDependentRecipeStepWithGarlic],
};
const exampleCreatedRecipeDetail = {
  ...exampleRecipeDetail,
  attribution: {
    ...exampleRecipeDetail.attribution,
    sourceUrl: null,
    sourceHost: null,
    sourceRecipe: null,
  },
};
const exampleForkedRecipeDetail = {
  ...exampleRecipeDetail,
  id: "recipe_fork_1",
  title: "Pasta (variation 2)",
  href: "/recipes/recipe_fork_1",
  canonicalUrl: "https://spoonjoy.app/recipes/recipe_fork_1",
  attribution: {
    creditText: "Pasta (variation 2) by ari on Spoonjoy",
    canonicalUrl: "https://spoonjoy.app/recipes/recipe_fork_1",
    sourceUrl: null,
    sourceHost: null,
    sourceRecipe: {
      id: "recipe_source_1",
      title: "Pasta",
      chef: exampleSourceChef,
      href: "/recipes/recipe_source_1",
      canonicalUrl: "https://spoonjoy.app/recipes/recipe_source_1",
      deleted: false,
    },
  },
};
const exampleRecipeCover = {
  id: "cover_1",
  recipeId: "recipe_1",
  status: "ready",
  sourceType: "spoon",
  imageUrl: "https://spoonjoy.app/photos/spoons/chef_1/uploads/cover-raw.jpg",
  stylizedImageUrl: "https://spoonjoy.app/photos/covers/cover-editorial.jpg",
  displayUrl: "https://spoonjoy.app/photos/covers/cover-editorial.jpg",
  activeVariant: "stylized",
  provenanceLabel: "Editorial photo",
  sourceSpoonId: "spoon_1",
  createdById: "chef_1",
  archivedAt: null,
  generationStatus: "succeeded",
  failureReason: null,
  sourceImageUrl: "https://spoonjoy.app/photos/spoons/chef_1/uploads/cover-raw.jpg",
  createdAt: exampleTimestamp,
};
const exampleUploadedRecipeCover = {
  ...exampleRecipeCover,
  id: "cover_upload_1",
  status: "processing",
  sourceType: "chef-upload",
  imageUrl: "https://spoonjoy.app/photos/uploads/cover-raw.jpg",
  stylizedImageUrl: null,
  displayUrl: "https://spoonjoy.app/photos/uploads/cover-raw.jpg",
  activeVariant: "image",
  provenanceLabel: "Original photo",
  sourceSpoonId: null,
  generationStatus: "processing",
  sourceImageUrl: "https://spoonjoy.app/photos/uploads/cover-raw.jpg",
};
const exampleGeneratedPlaceholderCover = {
  ...exampleRecipeCover,
  id: "cover_ai_1",
  status: "processing",
  sourceType: "ai-placeholder",
  imageUrl: null,
  stylizedImageUrl: null,
  displayUrl: null,
  activeVariant: null,
  provenanceLabel: "AI generated",
  sourceSpoonId: null,
  generationStatus: "processing",
  sourceImageUrl: null,
};
const exampleRegeneratingRecipeCover = {
  ...exampleRecipeCover,
  status: "processing",
  generationStatus: "processing",
};
const exampleRecipeCoverSpoonImage = {
  id: "spoon_1",
  recipeId: "recipe_1",
  chefId: "chef_1",
  photoUrl: "https://spoonjoy.app/photos/spoons/chef_1/uploads/cover-raw.jpg",
  cookedAt: exampleTimestamp,
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
  chef: exampleChef,
};
const exampleRecipeSpoon = {
  ...exampleRecipeCoverSpoonImage,
  note: "Added more lemon.",
  nextTime: "Try a wider pan.",
  deletedAt: null,
};
const exampleDeletedRecipe = {
  id: "recipe_1",
  deletedAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleRecipeFork = {
  appliedTitle: "Pasta (variation 2)",
  sourceChef: exampleSourceChef,
  sourceRecipeId: "recipe_source_1",
  titleWasSuffixed: true,
};
const exampleCookbookSummary = {
  id: "cookbook_1",
  title: "Weeknights",
  chef: exampleChef,
  recipeCount: 1,
  coverImageUrls: ["https://spoonjoy.app/photos/recipes/recipe_1/cover.jpg"],
  href: "/cookbooks/cookbook_1",
  canonicalUrl: "https://spoonjoy.app/cookbooks/cookbook_1",
  attribution: {
    creditText: "Weeknights by ari on Spoonjoy",
    canonicalUrl: "https://spoonjoy.app/cookbooks/cookbook_1",
  },
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleCookbookDetail = { ...exampleCookbookSummary, recipes: [exampleRecipeSummary] };
const exampleEmptyCookbookDetail = {
  ...exampleCookbookSummary,
  recipeCount: 0,
  coverImageUrls: [],
  recipes: [],
};
const exampleCredential = {
  id: "cred_1",
  name: "Tiny client",
  tokenPrefix: "sj_abc123456",
  scopes: ["recipes:read", "shopping_list:read", "shopping_list:write"],
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
  lastUsedAt: null,
  revokedAt: null,
  expiresAt: null,
};
const exampleAccountProfile = {
  id: "chef_1",
  email: "ari@spoonjoy.app",
  username: "ari",
  photoUrl: "https://spoonjoy.app/photos/profiles/chef_1/avatar.jpg",
  hasPassword: true,
  oauthAccounts: [{ provider: "google", providerUsername: "ari@example.com" }],
  passkeys: [{ id: "pk_1", name: "Kitchen Mac", transports: "internal", createdAt: exampleTimestamp }],
};
const exampleNativeProfileSnapshot = {
  id: "chef_1",
  email: "ari@spoonjoy.app",
  username: "ari",
  photoUrl: "https://spoonjoy.app/photos/profiles/chef_1/avatar.jpg",
  joinedLabel: "Joined Spoonjoy",
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleChefRef = { id: "chef_2", username: "julia", photoUrl: null };
const exampleNativeChefs = {
  viewer: { id: "chef_1", username: "ari", photoUrl: null },
  fellowChefs: {
    total: 1,
    rows: [{ chefId: "chef_2", username: "julia", photoUrl: null, interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 1 }, latestInteractionAt: exampleTimestamp }],
  },
  chefsUsingMyRecipes: { total: 0, rows: [] },
  activity: [{
    id: "outbound:spoon:spoon_1",
    kind: "spooned",
    direction: "outbound",
    eventAt: exampleTimestamp,
    actor: { id: "chef_1", username: "ari", photoUrl: null },
    otherChef: exampleChefRef,
    recipe: { id: "recipe_1", title: "Lemon Pasta" },
    cookbook: null,
    label: "You cooked Lemon Pasta from julia.",
  }],
};
const examplePublicProfile = {
  profile: {
    id: "chef_1",
    username: "ari",
    photoUrl: "https://spoonjoy.app/photos/profiles/chef_1/avatar.jpg",
    joinedLabel: "Joined Jun 2026",
    joinedAt: exampleTimestamp,
    href: "/users/ari",
    canonicalUrl: "https://spoonjoy.app/users/ari",
  },
  isOwner: false,
  recipes: [{
    id: "recipe_1",
    title: "Pasta",
    description: "Weeknight pasta",
    servings: "4",
    coverImageUrl: "https://spoonjoy.app/photos/recipes/recipe_1/cover.jpg",
    coverProvenanceLabel: "Original photo",
    href: "/recipes/recipe_1",
    canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
  }],
  recipeCount: 1,
  recipesNextCursor: null,
  cookbooks: [{
    id: "cookbook_1",
    title: "Weeknights",
    recipeCount: 1,
    recipes: [{
      id: "recipe_1",
      title: "Pasta",
      coverImageUrl: "https://spoonjoy.app/photos/recipes/recipe_1/cover.jpg",
      coverProvenanceLabel: "Original photo",
      href: "/recipes/recipe_1",
      canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
    }],
    href: "/cookbooks/cookbook_1",
    canonicalUrl: "https://spoonjoy.app/cookbooks/cookbook_1",
  }],
  recentSpoons: [{
    id: "spoon_1",
    cookedAt: exampleTimestamp,
    photoUrl: null,
    note: "Added extra lemon.",
    nextTime: null,
    chef: { id: "chef_1", username: "ari", photoUrl: null },
    recipe: { id: "recipe_2", title: "Lemon Pasta", chefId: "chef_2" },
    coverImageUrl: null,
    coverProvenanceLabel: null,
  }],
  fellowChefsCount: 1,
  kitchenVisitorsCount: 0,
};
const examplePublicProfileGraph = {
  profile: { id: "chef_1", username: "ari", href: "/users/ari", canonicalUrl: "https://spoonjoy.app/users/ari" },
  direction: "fellow-chefs",
  isOwner: false,
  page: 1,
  pageSize: 50,
  total: 1,
  nextCursor: null,
  rows: [{
    chefId: "chef_2",
    username: "julia",
    photoUrl: null,
    href: "/users/julia",
    canonicalUrl: "https://spoonjoy.app/users/julia",
    interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 1 },
    latestInteractionAt: exampleTimestamp,
  }],
  emptyState: null,
};
const exampleNotificationPreferences = {
  notifySpoonOnMyRecipe: true,
  notifyForkOfMyRecipe: true,
  notifyCookbookSaveOfMine: true,
  notifyFellowChefOriginCook: true,
};
const exampleApnsDevice = {
  id: "npd_1",
  deviceId: "ios-simulator-1",
  platform: "ios",
  environment: "development",
  tokenPrefix: "apns-token-",
  deviceName: "Ari's iPhone",
  appVersion: "1.0.0",
  enabledAt: exampleTimestamp,
  revokedAt: null,
  lastRegisteredAt: exampleTimestamp,
  createdAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleOAuthConnection = {
  id: "conn_eyJjbGllbnRJZCI6ImNtXzEiLCJpc3N1ZXIiOiJodHRwczovL3Nwb29uam95LmFwcCIsInJlc291cmNlIjpudWxsLCJjb25uZWN0aW9uS2V5cyI6WyJvY25fZXhhbXBsZSJdfQ",
  clientId: "cm_1",
  clientName: "Meal planner",
  issuer: "https://spoonjoy.app",
  resource: null,
  scopes: ["shopping_list:read", "shopping_list:write"],
  createdAt: exampleTimestamp,
  refreshTokenCount: 1,
  accessTokenCount: 1,
};
const exampleShoppingItem = {
  id: "item_1",
  name: "eggs",
  quantity: 12,
  unit: "each",
  checked: false,
  checkedAt: null,
  deletedAt: null,
  categoryKey: null,
  iconKey: null,
  sortIndex: 0,
  updatedAt: exampleTimestamp,
};
const exampleDeletedShoppingItemTombstone = {
  resourceType: "shoppingItem",
  resourceId: "item_removed",
  parentResourceId: "shopping_list_1",
  title: "flour",
  deletedAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleDeletedRecipeTombstone = {
  resourceType: "recipe",
  resourceId: "recipe_removed",
  parentResourceId: null,
  title: "Pasta",
  deletedAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleDeletedCookbookTombstone = {
  resourceType: "cookbook",
  resourceId: "cookbook_removed",
  parentResourceId: null,
  title: "Weeknights",
  deletedAt: exampleTimestamp,
  updatedAt: exampleTimestamp,
};
const exampleSearchResults = [
  {
    type: "recipe",
    id: "recipe_1",
    ownerId: "chef_1",
    ownerUsername: "ari",
    title: "Pasta",
    subtitle: "Recipe by ari",
    snippet: "Weeknight pasta",
    href: "/recipes/recipe_1",
    canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
    imageUrl: "https://spoonjoy.app/photos/recipes/recipe_1/cover.jpg",
    score: -1.25,
    metadata: { chefUsername: "ari", ingredientNames: ["pasta"], coverProvenanceLabel: "Original photo" },
  },
  {
    type: "shopping-list-item",
    id: "item_1",
    ownerId: "chef_1",
    ownerUsername: "ari",
    title: "eggs",
    subtitle: "Shopping list item for ari",
    snippet: "12 each eggs",
    href: "/shopping-list",
    canonicalUrl: "https://spoonjoy.app/shopping-list",
    imageUrl: null,
    score: -0.5,
    metadata: { quantity: 12, unit: "each", checked: false, categoryKey: null },
  },
];
const exampleShoppingList = {
  id: "list_1",
  chef: exampleChef,
  items: [exampleShoppingItem],
  updatedAt: exampleTimestamp,
};
const exampleMutation = { clientMutationId: "device-uuid-1", replayed: false };
const exampleCheckedShoppingItem = { ...exampleShoppingItem, checked: true, checkedAt: exampleTimestamp };
const exampleDeletedShoppingItem = { ...exampleShoppingItem, deletedAt: exampleTimestamp };
const exampleShoppingRecipeMutationSummary = { id: "recipe_1", title: "Pasta" };

const examplePlan = { id: "plan_1", kind: "cook" };
const examplePlanEntry = {
  id: "entry_1",
  version: "9f2c41d07ab35e18",
  date: "2026-06-02",
  mealType: "dinner",
  position: 0,
  kind: "recipe",
  recipe: { id: "recipe_1", title: "Lemon Pasta", coverImageUrl: null, state: "available" },
  title: "",
  note: "",
  scaleFactor: 1,
  onShoppingList: false,
  addedBy: exampleChef,
  updatedAt: exampleTimestamp,
};
const examplePlanCursor = "v1.eyJ1cGRhdGVkQXQiOiIyMDI2LTA2LTAxVDAwOjAwOjAwLjAwMFoiLCJpZCI6ImVudHJ5XzEifQ";

const exampleHousehold = {
  id: "household_1",
  version: "d07ab35e189f2c41",
  name: "Home",
  myRole: "owner",
  members: [{ userId: "chef_1", version: "b35e189f2c41d07a", username: "jules", photoUrl: null, role: "owner" }],
  invites: [],
  lists: [{ id: "list_1", version: "9f2c41d07ab35e18", name: "Groceries", canDelete: true, items: [{ id: "item_1", text: "2 lemons", checked: false, addedBy: "jules" }] }],
};
const exampleOrganizer = { id: "organizer_1", version: "41d07ab35e189f2c", kind: "tag", name: "Weeknight", slug: "weeknight" };
const exampleRecipeOrganizers = { recipeId: "recipe_1", version: "7ab35e189f2c41d0", organizerIds: ["organizer_1"] };
const exampleSmartCookbook = { id: "smart_cookbook_1", version: "5e189f2c41d07ab3", title: "Quick dinners", rules: [{ side: "with", organizerId: "organizer_1" }] };

const responseExamples: Record<string, unknown> = {
  RecipeLayoutEnvelope: { ok: true, requestId: "req_example", data: { layout: { ...DEFAULT_RECIPE_VIEW, largeText: true } } },
  NewRecipeVisibilityEnvelope: { ok: true, requestId: "req_example", data: { visibility: "household" } },
  SavedRecipesEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { changed: true, version: "2c41d07ab35e189f", recipes: [{ ...exampleRecipeSummary, inSaved: true, cookbooks: [{ id: "cookbook_1", title: "Weeknight" }] }] },
  },
  SaveRecipeEnvelope: { ok: true, requestId: "req_example", data: { recipeId: "recipe_1", inSaved: true, mutation: exampleMutation } },
  HouseholdsEnvelope: { ok: true, requestId: "req_example", data: { changed: true, version: "2c41d07ab35e189f", households: [exampleHousehold] } },
  HouseholdEnvelope: { ok: true, requestId: "req_example", data: { household: exampleHousehold, mutation: exampleMutation } },
  CreateHouseholdEnvelope: { ok: true, requestId: "req_example", data: { created: true, household: exampleHousehold, mutation: exampleMutation } },
  HouseholdRemovedEnvelope: { ok: true, requestId: "req_example", data: { removed: true, id: "item_2", household: exampleHousehold, mutation: exampleMutation } },
  HouseholdInviteEnvelope: { ok: true, requestId: "req_example", data: { created: true, invite: { id: "invite_1", url: "https://spoonjoy.app/join/EXAMPLE", role: "member", email: null, expiresAt: "2027-01-09T12:00:00.000Z" }, household: exampleHousehold, mutation: exampleMutation } },
  HouseholdInvitePreviewEnvelope: { ok: true, requestId: "req_example", data: { invite: { status: "usable", householdName: "Home", role: "member", householdId: null } } },
  JoinHouseholdEnvelope: { ok: true, requestId: "req_example", data: { joined: true, household: exampleHousehold, mutation: exampleMutation } },
  CreateHouseholdListEnvelope: { ok: true, requestId: "req_example", data: { created: true, listId: "list_1", household: exampleHousehold, mutation: exampleMutation } },
  CreateHouseholdListItemEnvelope: { ok: true, requestId: "req_example", data: { created: true, itemId: "item_1", household: exampleHousehold, mutation: exampleMutation } },
  OrganizersEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { changed: true, version: "189f2c41d07ab35e", organizers: [exampleOrganizer], recipes: [exampleRecipeOrganizers], smartCookbooks: [exampleSmartCookbook] },
  },
  RecipeOrganizersEnvelope: { ok: true, requestId: "req_example", data: { recipe: exampleRecipeOrganizers, organizers: [exampleOrganizer], mutation: exampleMutation } },
  OrganizerEnvelope: { ok: true, requestId: "req_example", data: { organizer: exampleOrganizer, mutation: exampleMutation } },
  MergeOrganizersEnvelope: { ok: true, requestId: "req_example", data: { organizer: exampleOrganizer, mergedIds: ["organizer_2"], mutation: exampleMutation } },
  OrganizerRemovedEnvelope: { ok: true, requestId: "req_example", data: { removed: true, id: "organizer_1", mutation: exampleMutation } },
  SmartCookbookEnvelope: { ok: true, requestId: "req_example", data: { smartCookbook: exampleSmartCookbook, mutation: exampleMutation } },
  CreateSmartCookbookEnvelope: { ok: true, requestId: "req_example", data: { created: true, smartCookbook: exampleSmartCookbook, mutation: exampleMutation } },
  PlanEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { plan: examplePlan, timeZone: "America/Los_Angeles", firstDayOfWeek: 1, entries: [examplePlanEntry], syncCursor: examplePlanCursor },
  },
  PlanSyncEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      plan: examplePlan,
      changes: [
        { action: "delete", id: "entry_0", changedAt: exampleTimestamp, entry: null },
        { action: "upsert", id: "entry_1", changedAt: exampleTimestamp, entry: examplePlanEntry },
      ],
      nextCursor: examplePlanCursor,
      hasMore: false,
    },
  },
  CreatePlanEntryEnvelope: { ok: true, requestId: "req_example", data: { created: true, removed: false, id: "entry_1", entry: examplePlanEntry, mutation: exampleMutation } },
  MovePlanEntryEnvelope: { ok: true, requestId: "req_example", data: { entry: examplePlanEntry, mutation: exampleMutation } },
  DeletePlanEntryEnvelope: { ok: true, requestId: "req_example", data: { removed: true, id: "entry_1", mutation: exampleMutation } },
  PlanShoppingListEnvelope: { ok: true, requestId: "req_example", data: { plan: examplePlan, added: 5, missing: 0, mutation: exampleMutation } },
  PlanCalendarFeedEnvelope: { ok: true, requestId: "req_example", data: { plan: examplePlan, link: null } },
  CreatePlanCalendarFeedEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      plan: examplePlan,
      link: { createdAt: exampleTimestamp, url: "https://spoonjoy.app/calendar/example-token.ics", webcalUrl: "webcal://spoonjoy.app/calendar/example-token.ics" },
      replaced: false,
    },
  },
  OpenApiDocument: {
    openapi: "3.1.0",
    info: {
      title: "Spoonjoy API",
      version: "v1",
      description: "Spoonjoy's public-by-default Chef graph plus authenticated token and shopping-list APIs.",
    },
    servers: [{ url: "https://spoonjoy.app" }],
    paths: { "/api/v1/openapi.json": { get: { operationId: "getApiV1OpenApi" } } },
    components: { schemas: { OpenApiDocument: { type: "object" } } },
  },
  SdkOpenApiDocument: {
    openapi: "3.1.0",
    info: {
      title: "Spoonjoy API v1 SDK Profile",
      version: "v1",
      description: "REST-only Spoonjoy API profile for generated SDKs. Browser OAuth redirects, MCP JSON-RPC, connector helpers, cookie auth, and raw spec endpoints are intentionally omitted.",
    },
    servers: [{ url: "https://spoonjoy.app" }],
    paths: { "/api/v1/recipes": { get: { operationId: "getApiV1Recipes" } } },
    components: { schemas: { RecipeListEnvelope: { type: "object" } } },
    "x-sdk-profile": { source: "/api/v1/openapi.json" },
  },
  ConnectorOpenApiDocument: {
    openapi: "3.0.3",
    info: {
      title: "Spoonjoy API v1 Connector Profile",
      version: "v1",
      description: "REST-only Spoonjoy API profile for no-code connector imports.",
    },
    servers: [{ url: "https://spoonjoy.app" }],
    paths: { "/api/v1/shopping-list/sync": { get: { operationId: "getApiV1ShoppingListSync" } } },
    components: { schemas: { ShoppingListSyncEnvelope: { type: "object" } } },
    "x-connector-profile": { source: "/api/v1/openapi.json" },
  },
  DiscoveryEnvelope: {
    ok: true,
    requestId: "req_example",
    data: API_V1_DISCOVERY_DATA,
  },
  HealthEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      ok: true,
      version: "v1",
      sourceSha: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
      deployment: {
        id: "c0ffee00-1234-4a5b-8c9d-000000000000",
        tag: "",
        timestamp: "2026-01-01T00:00:00.000Z",
      },
      authenticated: true,
      principal: examplePrincipal,
      scopes: ["recipes:read"],
    },
  },
  SearchEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      query: "pasta",
      scope: "all",
      limit: 20,
      isAuthenticated: true,
      results: exampleSearchResults,
    },
  },
  RecipeListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      query: "pasta",
      limit: 20,
      cursor: null,
      nextCursor: "v1.eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTAxVDAwOjAwOjAwLjAwMFoiLCJpZCI6InJlY2lwZV8xIn0",
      hasMore: false,
      recipes: [exampleRecipeSummary],
    },
  },
  RecipeDetailEnvelope: { ok: true, requestId: "req_example", data: { recipe: exampleRecipeDetail } },
  CreateRecipeEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { created: true, recipe: exampleCreatedRecipeDetail, mutation: exampleMutation },
  },
  UpdateRecipeEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { updated: true, recipe: exampleRecipeDetail, mutation: exampleMutation },
  },
  DeleteRecipeEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { deleted: true, recipe: exampleDeletedRecipe, mutation: exampleMutation },
  },
  ForkRecipeEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { fork: exampleRecipeFork, recipe: exampleForkedRecipeDetail, mutation: exampleMutation },
  },
  CreateRecipeStepEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      created: true,
      step: exampleDependentRecipeStep,
      recipe: exampleRecipeDetail,
      mutation: exampleMutation,
    },
  },
  UpdateRecipeStepEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      updated: true,
      step: { ...exampleDependentRecipeStep, description: "Toss pasta with glossy sauce.", duration: null },
      recipe: exampleRecipeDetail,
      mutation: exampleMutation,
    },
  },
  DeleteRecipeStepEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      deleted: true,
      step: { id: "step_2" },
      recipe: exampleRecipeDetailAfterStepDelete,
      mutation: exampleMutation,
    },
  },
  CreateRecipeStepIngredientEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      created: true,
      ingredient: exampleGarlicIngredient,
      step: exampleDependentRecipeStepWithGarlic,
      recipe: exampleRecipeDetailWithGarlic,
      mutation: exampleMutation,
    },
  },
  DeleteRecipeStepIngredientEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      deleted: true,
      ingredient: { id: "ingredient_2" },
      step: exampleDependentRecipeStep,
      recipe: exampleRecipeDetail,
      mutation: exampleMutation,
    },
  },
  ReorderRecipeStepEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      reordered: true,
      step: exampleDependentRecipeStep,
      recipe: exampleRecipeDetail,
      mutation: exampleMutation,
    },
  },
  ReplaceRecipeStepOutputUsesEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      replaced: true,
      step: exampleDependentRecipeStep,
      recipe: exampleRecipeDetail,
      mutation: exampleMutation,
    },
  },
  RecipeSpoonListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      limit: 20,
      cursor: null,
      nextCursor: "v1.eyJjb29rZWRBdCI6IjIwMjYtMDYtMDFUMDA6MDA6MDAuMDAwWiIsImlkIjoic3Bvb25fMSJ9",
      hasMore: false,
      spoons: [exampleRecipeSpoon],
    },
  },
  CreateRecipeSpoonEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      spoon: exampleRecipeSpoon,
      isOriginCook: true,
      activeCover: exampleRecipeCover,
      previousActiveCover: null,
      createdCover: exampleRecipeCover,
      generationStatus: "processing",
      mutation: { clientMutationId: "device-uuid-spoon-create", replayed: false },
    },
  },
  UpdateRecipeSpoonEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      spoon: { ...exampleRecipeSpoon, note: "After dinner notes.", nextTime: "Less salt." },
      mutation: { clientMutationId: "device-uuid-spoon-update", replayed: false },
    },
  },
  DeleteRecipeSpoonEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      removed: true,
      spoon: { ...exampleRecipeSpoon, deletedAt: exampleTimestamp },
      mutation: { clientMutationId: "device-uuid-spoon-delete", replayed: false },
    },
  },
  RecipeCoverListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      covers: [exampleRecipeCover],
      activeCover: exampleRecipeCover,
      spoonImages: [exampleRecipeCoverSpoonImage],
      pagination: { limit: 20, offset: 0, nextOffset: null, hasMore: false },
    },
  },
  RecipeCoverMutationEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      activeCover: exampleRecipeCover,
      previousActiveCover: null,
      createdCover: exampleRecipeCover,
      archivedCover: null,
      generationStatus: "processing",
      warnings: [],
      mutation: exampleMutation,
    },
  },
  RecipeImageUploadEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      spoon: exampleRecipeSpoon,
      activeCover: exampleRecipeCover,
      previousActiveCover: null,
      createdCover: exampleRecipeCover,
      generationStatus: "processing",
      mutation: { clientMutationId: "device-uuid-recipe-image", replayed: false },
    },
  },
  RecipeImportEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      recipe: exampleRecipeDetail,
      importCode: null,
      blockers: [],
      confidence: "low",
      source: "llm",
      existingRecipeId: null,
      coverPending: false,
      mutation: { clientMutationId: "device-uuid-import", replayed: false },
    },
  },
  CookbookListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      query: "weeknight",
      limit: 20,
      cursor: null,
      nextCursor: "v1.eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTAxVDAwOjAwOjAwLjAwMFoiLCJpZCI6ImNvb2tib29rXzEifQ",
      hasMore: false,
      cookbooks: [exampleCookbookSummary],
    },
  },
  CookbookDetailEnvelope: { ok: true, requestId: "req_example", data: { cookbook: exampleCookbookDetail } },
  CreateCookbookEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      created: true,
      cookbook: exampleEmptyCookbookDetail,
      mutation: { clientMutationId: "device-uuid-cookbook-create", replayed: false },
    },
  },
  UpdateCookbookEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      updated: true,
      cookbook: { ...exampleCookbookDetail, title: "Weeknight Favorites" },
      mutation: { clientMutationId: "device-uuid-cookbook-update", replayed: false },
    },
  },
  DeleteCookbookEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      deleted: true,
      cookbook: exampleCookbookDetail,
      mutation: { clientMutationId: "device-uuid-cookbook-delete", replayed: false },
    },
  },
  CookbookRecipeMutationEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      added: true,
      recipeId: "recipe_1",
      cookbook: exampleCookbookDetail,
      mutation: { clientMutationId: "device-uuid-cookbook-recipe", replayed: false },
    },
  },
  CookbookRecipeRemoveEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      removed: true,
      recipeId: "recipe_1",
      cookbook: exampleEmptyCookbookDetail,
      mutation: { clientMutationId: "device-uuid-cookbook-recipe-remove", replayed: false },
    },
  },
  AccountProfileEnvelope: { ok: true, requestId: "req_example", data: exampleAccountProfile },
  AccountDeletionEnvelope: { ok: true, requestId: "req_example", data: { deleted: true, reassignedRecipes: 2, deletedRecipes: 5 } },
  AccountExportEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      format: "spoonjoy.account-export.v1",
      exportedAt: exampleTimestamp,
      account: { id: "chef_1", username: "ari", email: "ari@spoonjoy.app", photoUrl: null, createdAt: exampleTimestamp, signInMethods: ["password"] },
      recipes: [],
      cookbooks: [],
      organizers: [{ kind: "tag", name: "Weeknight" }],
      smartCookbooks: [{ id: "smart_1", title: "Quick dinners", createdAt: exampleTimestamp, rules: [{ side: "with", kind: "tag", name: "Weeknight" }] }],
      savedRecipes: [],
      mealPlan: null,
      shoppingList: [],
      cooks: [],
    },
  },
  AccountProfileMutationEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      ...exampleAccountProfile,
      mutation: { clientMutationId: "device-uuid-account-update", replayed: false },
    },
  },
  NativeChefsEnvelope: { ok: true, requestId: "req_example", data: exampleNativeChefs },
  CookingNowEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      recipes: [{
        recipe: {
          id: "recipe_1",
          title: "Lemon Pasta",
          coverImageUrl: null,
          href: "/recipes/recipe_1",
          canonicalUrl: "https://spoonjoy.app/recipes/recipe_1",
        },
        activeStepId: "step_3",
        activeStepIndex: 2,
        stepCount: 7,
        checkedCount: 5,
        totalCount: 12,
        allCheckedAt: null,
        touchedAt: exampleTimestamp,
        expiresAt: exampleTimestamp,
      }],
    },
  },
  ContentReportEnvelope: { ok: true, requestId: "req_example", data: { report: { id: "report_1", status: "open" } } },
  BlockedChefListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { blocks: [{ chef: { id: "chef_2", username: "noisychef", photoUrl: null }, createdAt: exampleTimestamp }] },
  },
  CreatedBlockEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { block: { chef: { id: "chef_2", username: "noisychef", photoUrl: null }, createdAt: exampleTimestamp } },
  },
  UnblockedEnvelope: { ok: true, requestId: "req_example", data: { unblocked: true } },
  PublicProfileEnvelope: { ok: true, requestId: "req_example", data: examplePublicProfile },
  PublicProfileGraphEnvelope: { ok: true, requestId: "req_example", data: examplePublicProfileGraph },
  NotificationPreferencesEnvelope: { ok: true, requestId: "req_example", data: exampleNotificationPreferences },
  NotificationPreferencesMutationEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      ...exampleNotificationPreferences,
      mutation: { clientMutationId: "device-uuid-notification-preferences", replayed: false },
    },
  },
  ApnsDeviceRegistrationEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      created: true,
      device: exampleApnsDevice,
      mutation: { clientMutationId: "device-uuid-apns-register", replayed: false },
    },
  },
  ApnsDeviceRevokeEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      revoked: true,
      revokedCount: 1,
      device: { ...exampleApnsDevice, revokedAt: exampleTimestamp },
      devices: [{ ...exampleApnsDevice, revokedAt: exampleTimestamp }],
      mutation: { clientMutationId: "device-uuid-apns-revoke", replayed: false },
    },
  },
  OAuthConnectionListEnvelope: { ok: true, requestId: "req_example", data: { connections: [exampleOAuthConnection] } },
  DisconnectOAuthConnectionEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      disconnected: true,
      connectionId: exampleOAuthConnection.id,
      clientId: exampleOAuthConnection.clientId,
      issuer: exampleOAuthConnection.issuer,
      resource: exampleOAuthConnection.resource,
      revokedRefreshTokens: 1,
      revokedAccessTokens: 1,
    },
  },
  NativeAppleSignInEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      action: "user_logged_in",
      userId: "chef_1",
      client_id: "spoonjoy-apple-native",
      access_token: "sj_secret",
      refresh_token: "ort_secret",
      token_type: "Bearer",
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      scope: "kitchen:read kitchen:write shopping_list:read shopping_list:write account:read account:write",
    },
  },
  NativePasswordSignInEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      action: "user_logged_in",
      userId: "chef_1",
      client_id: "spoonjoy-apple-native",
      access_token: "sj_secret",
      refresh_token: "ort_secret",
      token_type: "Bearer",
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      scope: "kitchen:read kitchen:write shopping_list:read shopping_list:write account:read account:write",
    },
  },
  NativeTelemetryEnvelope: { ok: true, requestId: "req_example", data: { accepted: true } },
  NativeConfigEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { killSwitches: { "cook-session-sync": { off: true, reason: "Cook sessions are being repaired" } }, features: [...NATIVE_FEATURES] },
  },
  NativeAppChallengeEnvelope: { ok: true, requestId: "req_example", data: { challenge: "q0Zb8mJ1c2VxYV9leGFtcGxlX2NoYWxsZW5nZQ", expiresInSeconds: 600 } },
  NativeAppKeyEnvelope: { ok: true, requestId: "req_example", data: { kept: true } },
  TokenListEnvelope: { ok: true, requestId: "req_example", data: { tokens: [exampleCredential] } },
  CreateTokenEnvelope: { ok: true, requestId: "req_example", data: { token: "sj_secret", credential: exampleCredential } },
  RevokeTokenEnvelope: { ok: true, requestId: "req_example", data: { revoked: true, credential: { ...exampleCredential, revokedAt: exampleTimestamp } } },
  NativeAccountSyncEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      freshness: {
        accountId: "chef_1",
        environment: "production",
        schemaVersion: 1,
        sourceEndpoint: "/api/v1/me/sync",
        generatedAt: exampleTimestamp,
        lastValidatedAt: exampleTimestamp,
      },
      entries: [
        {
          action: "upsert",
          kind: "profile",
          resourceId: "chef_1",
          updatedAt: exampleTimestamp,
          payload: exampleNativeProfileSnapshot,
        },
        {
          action: "upsert",
          kind: "recipe",
          resourceId: "recipe_1",
          updatedAt: exampleTimestamp,
          payload: exampleRecipeDetail,
        },
        {
          action: "upsert",
          kind: "cookbook",
          resourceId: "cookbook_1",
          updatedAt: exampleTimestamp,
          payload: { ...exampleCookbookSummary, recipes: [] },
        },
        {
          action: "delete",
          kind: "recipe",
          resourceId: "recipe_removed",
          updatedAt: exampleTimestamp,
          tombstone: exampleDeletedRecipeTombstone,
        },
        {
          action: "delete",
          kind: "cookbook",
          resourceId: "cookbook_removed",
          updatedAt: exampleTimestamp,
          tombstone: exampleDeletedCookbookTombstone,
        },
        {
          action: "delete",
          kind: "shoppingItem",
          resourceId: "item_removed",
          updatedAt: exampleTimestamp,
          tombstone: exampleDeletedShoppingItemTombstone,
        },
      ],
      nextCursor: "v1.eyJ1cGRhdGVkQXQiOiIyMDI2LTA2LTAxVDAwOjAwOjAwLjAwMFoiLCJpZCI6InNob3BwaW5nSXRlbTppdGVtX3JlbW92ZWQifQ",
      hasMore: false,
    },
  },
  ShoppingListEnvelope: { ok: true, requestId: "req_example", data: { shoppingList: exampleShoppingList, nextCursor: exampleTimestamp } },
  ShoppingListSyncEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      items: [exampleShoppingItem],
      nextCursor: "v1.eyJ1cGRhdGVkQXQiOiIyMDI2LTA2LTAxVDAwOjAwOjAwLjAwMFoiLCJpZCI6Iml0ZW1fMSJ9",
      hasMore: false,
    },
  },
  CreateShoppingItemEnvelope: {
    ok: true,
    requestId: "req_example",
    data: { created: true, updated: false, item: exampleShoppingItem, mutation: exampleMutation },
  },
  UpdateShoppingItemEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      item: exampleCheckedShoppingItem,
      mutation: { clientMutationId: "device-uuid-2", replayed: false },
    },
  },
  DeleteShoppingItemEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      removed: true,
      item: exampleDeletedShoppingItem,
      mutation: { clientMutationId: "device-uuid-3", replayed: false },
    },
  },
  AddRecipeIngredientsToShoppingListEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      recipe: exampleShoppingRecipeMutationSummary,
      created: 1,
      updated: 0,
      items: [exampleShoppingItem],
      mutation: { clientMutationId: "device-uuid-4", replayed: false },
    },
  },
  ClearShoppingItemsEnvelope: {
    ok: true,
    requestId: "req_example",
    data: {
      removed: 1,
      items: [exampleDeletedShoppingItem],
      mutation: { clientMutationId: "device-uuid-5", replayed: false },
    },
  },
};

const requestExamples: Record<string, unknown> = {
  ChangeRecipeLayoutRequest: { changedSecondsAgo: 5400, largeText: true },
  ChangeNewRecipeVisibilityRequest: { visibility: "household" },
  SaveRecipeRequest: { clientMutationId: "device-uuid-save" },
  CreateHouseholdRequest: { clientMutationId: "device-uuid-household", name: "Home" },
  RenameHouseholdRequest: { clientMutationId: "device-uuid-household-rename", name: "Our place", baseVersion: "d07ab35e189f2c41" },
  SetHouseholdRoleRequest: { clientMutationId: "device-uuid-household-role", role: "member", baseVersion: "b35e189f2c41d07a" },
  InviteToHouseholdRequest: { clientMutationId: "device-uuid-household-invite", role: "member" },
  PreviewHouseholdInviteRequest: { inviteUrl: "https://spoonjoy.app/join/EXAMPLE" },
  JoinHouseholdRequest: { clientMutationId: "device-uuid-household-join", inviteUrl: "https://spoonjoy.app/join/EXAMPLE" },
  CreateHouseholdListRequest: { clientMutationId: "device-uuid-household-list", name: "Groceries" },
  DeleteHouseholdListRequest: { clientMutationId: "device-uuid-household-list-delete", baseVersion: "9f2c41d07ab35e18" },
  CreateHouseholdListItemRequest: { clientMutationId: "device-uuid-household-item", text: "2 lemons" },
  CheckHouseholdListItemRequest: { clientMutationId: "device-uuid-household-check", checked: true },
  HouseholdDeleteRequest: { clientMutationId: "device-uuid-household-delete" },
  SetRecipeOrganizersRequest: { clientMutationId: "device-uuid-organize", tags: ["Weeknight"], tools: ["Stand mixer"], baseVersion: "7ab35e189f2c41d0" },
  RenameOrganizerRequest: { clientMutationId: "device-uuid-organizer-rename", name: "Weeknights", baseVersion: "41d07ab35e189f2c" },
  MergeOrganizersRequest: { clientMutationId: "device-uuid-organizer-merge", organizerIds: ["organizer_2"] },
  DeleteOrganizerRequest: { clientMutationId: "device-uuid-organizer-delete", baseVersion: "41d07ab35e189f2c" },
  CreateSmartCookbookRequest: { clientMutationId: "device-uuid-smart-cookbook", title: "Quick dinners", rules: [{ side: "with", organizerId: "organizer_1" }] },
  UpdateSmartCookbookRequest: { clientMutationId: "device-uuid-smart-cookbook-edit", title: "Fast dinners", baseVersion: "5e189f2c41d07ab3" },
  CreatePlanEntryRequest: { clientMutationId: "device-uuid-plan-add", kind: "recipe", date: "2026-06-02", mealType: "dinner", recipeId: "recipe_1", scaleFactor: 1 },
  MovePlanEntryRequest: { clientMutationId: "device-uuid-plan-move", date: "2026-06-03", mealType: "dinner", position: 0, baseVersion: "9f2c41d07ab35e18" },
  DeletePlanEntryRequest: { clientMutationId: "device-uuid-plan-remove", baseVersion: "9f2c41d07ab35e18" },
  PlanShoppingListRequest: { clientMutationId: "device-uuid-plan-shop", from: "2026-06-01", to: "2026-06-07" },
  CreateRecipeRequest: {
    clientMutationId: "device-uuid-recipe-create",
    title: "Pasta",
    description: "Weeknight pasta",
    servings: "4",
    steps: [
      {
        stepTitle: null,
        description: "Boil pasta.",
        duration: null,
        ingredients: [{ quantity: 1, unit: "lb", name: "pasta" }],
        outputStepNums: [],
      },
      {
        stepTitle: "Sauce",
        description: "Toss the pasta with sauce.",
        duration: 3,
        ingredients: [{ quantity: 2, unit: "cloves", name: "garlic" }],
        outputStepNums: [1],
      },
    ],
  },
  UpdateRecipeRequest: {
    clientMutationId: "device-uuid-recipe-update",
    title: "Better Pasta",
    description: null,
    servings: "6",
  },
  DeleteRecipeRequest: { clientMutationId: "device-uuid-recipe-delete" },
  ForkRecipeRequest: { clientMutationId: "device-uuid-recipe-fork", title: "My Pasta" },
  CreateRecipeStepRequest: {
    clientMutationId: "step-device-uuid-1",
    stepTitle: "Sauce",
    description: "Toss pasta with sauce.",
    duration: 3,
    ingredients: [{ quantity: 2, unit: "cloves", name: "garlic" }],
    outputStepNums: [1],
  },
  UpdateRecipeStepRequest: {
    clientMutationId: "step-device-uuid-2",
    stepTitle: null,
    description: "Toss pasta with glossy sauce.",
    duration: null,
    outputStepNums: [1],
  },
  DeleteRecipeStepRequest: { clientMutationId: "step-device-uuid-3" },
  CreateRecipeStepIngredientRequest: {
    clientMutationId: "step-ingredient-device-uuid-1",
    quantity: 2,
    unit: "cloves",
    name: "garlic",
  },
  DeleteRecipeStepIngredientRequest: { clientMutationId: "step-ingredient-device-uuid-2" },
  ReorderRecipeStepRequest: {
    clientMutationId: "step-reorder-device-uuid-1",
    stepId: "step_2",
    toStepNum: 2,
  },
  ReplaceRecipeStepOutputUsesRequest: {
    clientMutationId: "step-output-device-uuid-1",
    inputStepId: "step_2",
    outputStepNums: [1],
  },
  UpdateAccountProfileRequest: { clientMutationId: "device-uuid-account-update", email: "ari@spoonjoy.app", username: "ari" },
  ProfilePhotoUploadRequest: { clientMutationId: "device-uuid-profile-photo", photo: "(binary image file)" },
  AccountDeleteMutationRequest: { clientMutationId: "device-uuid-account-delete" },
  DeleteAccountRequest: { confirmUsername: "ari", password: "current password" },
  UpdateNotificationPreferencesRequest: {
    clientMutationId: "device-uuid-notification-preferences",
    notifySpoonOnMyRecipe: true,
    notifyForkOfMyRecipe: true,
    notifyCookbookSaveOfMine: false,
    notifyFellowChefOriginCook: true,
  },
  ApnsDeviceRegistrationRequest: {
    clientMutationId: "device-uuid-apns-register",
    deviceId: "ios-simulator-1",
    platform: "ios",
    environment: "development",
    token: "apns-token-example-secret",
    deviceName: "Ari's iPhone",
    appVersion: "1.0.0",
  },
  NativeAppleSignInRequest: {
    identityToken: "eyJraWQiOiJhcHBsZS1rZXkifQ.eyJpc3MiOiJodHRwczovL2FwcGxlaWQuYXBwbGUuY29tIn0.signature",
    rawNonce: "native-nonce-uuid",
    email: "ari@spoonjoy.app",
    fullName: "Ari",
  },
  NativePasswordSignInRequest: {
    emailOrUsername: "ari@spoonjoy.app",
    password: "correct horse battery staple",
  },
  NativeAppKeyRequest: {
    key: "SC86LZmoFbL/KxWfezr7ihgEdLHK8ZrDbTwMtAkBCbM=",
    challenge: "q0Zb8mJ1c2VxYV9leGFtcGxlX2NoYWxsZW5nZQ",
    attestation: "o2NmbXRvYXBwbGUtYXBwYXR0ZXN0",
  },
  NativeDiagnosticsRequest: {
    kind: "crash",
    diagnosticId: "5B0D3C1E-1F7A-4C2E-9D7B-3A1E2F4C5D6E",
    platform: "ios",
    appVersion: "1.2.2",
    buildNumber: "176",
    osVersion: "iPhone OS 27.1 (25B74)",
    deviceModel: "iPhone17,1",
    exceptionType: 1,
    exceptionCode: "0",
    signal: 11,
    terminationReason: "Namespace SIGNAL, Code 11 Segmentation fault: 11",
    frames: [{ binaryName: "Spoonjoy", binaryUUID: "70B89F27-1634-3580-A695-57CDB41D7743", offsetIntoBinaryTextSegment: 123456 }],
  },
  NativeTelemetryRequest: {
    event: "search_completed",
    stage: "search",
    environment: "production",
    platform: "ios",
    appVersion: "1.0",
    buildNumber: "42",
    route: "search",
    accountBound: true,
    searchScope: "all",
    searchQueryLength: 12,
    searchResultCount: 4,
    durationMilliseconds: 184,
  },
  CreateTokenRequest: { name: "Tiny client", scopes: ["recipes:read", "shopping_list:read", "shopping_list:write"] },
  CreateRecipeSpoonRequest: {
    clientMutationId: "device-uuid-spoon-create",
    note: "Added more lemon.",
    nextTime: "Try a wider pan.",
    cookedAt: exampleTimestamp,
    photoUrl: "/photos/spoons/chef_1/uploads/cover-raw.jpg",
    useAsRecipeCover: true,
  },
  CreateRecipeSpoonWithPhotoRequest: {
    clientMutationId: "device-uuid-spoon-create-photo",
    photo: "(binary image file)",
    note: "Added more lemon.",
    nextTime: "Try a wider pan.",
    cookedAt: exampleTimestamp,
    useAsRecipeCover: true,
  },
  UpdateRecipeSpoonRequest: {
    clientMutationId: "device-uuid-spoon-update",
    note: "After dinner notes.",
    nextTime: "Less salt.",
    cookedAt: exampleTimestamp,
    photoUrl: "/photos/spoons/chef_1/uploads/cover-raw.jpg",
  },
  DeleteRecipeSpoonRequest: { clientMutationId: "device-uuid-spoon-delete" },
  RecipeImageUploadRequest: {
    clientMutationId: "device-uuid-recipe-image",
    photo: "(binary image file)",
    activateWhenReady: true,
    generateEditorial: true,
    promptAddition: "moodier window light",
    postAsSpoon: true,
    note: "Added more lemon.",
    nextTime: "Try a wider pan.",
    cookedAt: exampleTimestamp,
  },
  SetRecipeCoverRequest: { clientMutationId: "device-uuid-cover-active", variant: "stylized" },
  SetRecipeNoCoverRequest: { clientMutationId: "device-uuid-cover-none", confirmNoCover: true },
  CreateRecipeCoverRequest: {
    clientMutationId: "device-uuid-cover-create",
    imageUrl: "https://spoonjoy.app/photos/uploads/cover-raw.jpg",
    activate: true,
    generateEditorial: true,
    promptAddition: "brighter herbs and tighter crop",
  },
  GenerateRecipeCoverRequest: {
    clientMutationId: "device-uuid-cover-generate",
    promptAddition: "brighter herbs and tighter crop",
    activateWhenReady: true,
  },
  RegenerateRecipeCoverRequest: {
    clientMutationId: "device-uuid-cover-regenerate",
    coverId: "cover_1",
    promptAddition: "keep the plating but brighten the background",
    activateWhenReady: true,
  },
  ArchiveRecipeCoverRequest: { clientMutationId: "device-uuid-cover-archive", confirmNoCover: true, deleteSafeObjects: false },
  CreateRecipeCoverFromSpoonRequest: { clientMutationId: "device-uuid-cover-spoon", activate: true, generateEditorial: true },
  RecipeImportRequest: {
    clientMutationId: "device-uuid-import",
    source: {
      type: "text",
      text: "Grandma sauce\n2 tomatoes\nSimmer until glossy.",
      url: "https://capture.example/grandma-sauce",
      capture: { source: "photo-library", assetIdentifier: "local-asset-1" },
    },
  },
  CreateCookbookRequest: { clientMutationId: "device-uuid-cookbook-create", title: "Weeknight Favorites" },
  CreateReportRequest: { targetType: "recipe", targetId: "recipe_1", reason: "offensive", details: "The description is abusive." },
  CreateBlockRequest: { chefId: "chef_2" },
  UpdateCookbookRequest: { clientMutationId: "device-uuid-cookbook-update", title: "Weeknight Favorites" },
  DeleteCookbookRequest: { clientMutationId: "device-uuid-cookbook-delete" },
  CookbookRecipeMutationRequest: { clientMutationId: "device-uuid-cookbook-recipe" },
  CreateShoppingItemRequest: {
    clientMutationId: "device-uuid-1",
    name: "Eggs",
    quantity: 12,
    unit: "Each",
    categoryKey: null,
    iconKey: null,
  },
  CheckShoppingItemRequest: { clientMutationId: "device-uuid-2", checked: true },
  DeleteShoppingItemRequest: { clientMutationId: "device-uuid-3" },
  AddRecipeIngredientsToShoppingListRequest: { clientMutationId: "device-uuid-4", recipeId: "recipe_1", scaleFactor: 1 },
  ClearShoppingListRequest: { clientMutationId: "device-uuid-5" },
};

function requestExampleFor(schemaName: string, path: ResourcePath, method: HttpMethod): unknown {
  if (schemaName === "ClearShoppingListRequest" && path === "/api/v1/shopping-list/clear-completed") {
    return { clientMutationId: "device-uuid-clear-completed" };
  }
  if (schemaName === "ClearShoppingListRequest" && path === "/api/v1/shopping-list/clear-all") {
    return { clientMutationId: "device-uuid-clear-all" };
  }
  if (schemaName === "CookbookRecipeMutationRequest" && method === "DELETE") {
    return { clientMutationId: "device-uuid-cookbook-recipe-remove" };
  }
  if (schemaName === "AccountDeleteMutationRequest" && path === "/api/v1/me/photo") {
    return { clientMutationId: "device-uuid-profile-photo-remove" };
  }
  if (schemaName === "AccountDeleteMutationRequest" && path === "/api/v1/me/apns-devices/{deviceId}") {
    return { clientMutationId: "device-uuid-apns-revoke" };
  }
  return requestExamples[schemaName];
}

function clientMutationIdFromRequestExample(example: unknown) {
  return example && typeof example === "object" && !Array.isArray(example) &&
    typeof (example as { clientMutationId?: unknown }).clientMutationId === "string"
    ? (example as { clientMutationId: string }).clientMutationId
    : null;
}

function responseExampleFor(schemaName: string, path: ResourcePath, method: HttpMethod, requestSchemaName?: string) {
  const example = responseExamples[schemaName];
  if (!requestSchemaName) return example;

  const clientMutationId = clientMutationIdFromRequestExample(requestExampleFor(requestSchemaName, path, method));
  if (!clientMutationId) return example;

  const operationExample = JSON.parse(JSON.stringify(example)) as {
    data: {
      activeCover?: unknown;
      createdCover?: unknown;
      generationStatus?: string | null;
      inSaved?: boolean;
      mutation: { clientMutationId: string };
    };
  };
  operationExample.data.mutation.clientMutationId = clientMutationId;
  if (schemaName === "RecipeCoverMutationEnvelope" && path === "/api/v1/recipes/{id}/covers" && method === "POST") {
    operationExample.data.activeCover = exampleUploadedRecipeCover;
    operationExample.data.createdCover = exampleUploadedRecipeCover;
    operationExample.data.generationStatus = "processing";
  }
  if (schemaName === "RecipeCoverMutationEnvelope" && path === "/api/v1/recipes/{id}/covers/generate" && method === "POST") {
    operationExample.data.createdCover = exampleGeneratedPlaceholderCover;
    operationExample.data.generationStatus = "processing";
  }
  if (schemaName === "RecipeCoverMutationEnvelope" && path === "/api/v1/recipes/{id}/covers/regenerate" && method === "POST") {
    operationExample.data.activeCover = exampleRegeneratingRecipeCover;
    operationExample.data.createdCover = exampleRegeneratingRecipeCover;
    operationExample.data.generationStatus = "processing";
  }
  if (schemaName === "SaveRecipeEnvelope") operationExample.data.inSaved = method === "PUT";
  return operationExample;
}

const errorMessages: Record<ApiV1ErrorCode, string> = {
  invalid_json: "Invalid JSON body",
  validation_error: "Request validation failed: a field is missing or malformed",
  invalid_cursor: "cursor must be a valid Spoonjoy cursor",
  invalid_scope: "Unknown API credential scope: recipes:delete",
  authentication_required: "Authentication required",
  invalid_token: "Invalid API token",
  insufficient_scope: "Missing required scope",
  email_change_requires_web: "Your email can only be changed in Account settings on the Spoonjoy website.",
  not_allowed: "The household's rules don't let this person do that",
  not_found: "Resource not found",
  method_not_allowed: "Method not allowed",
  idempotency_conflict: "Idempotency key was already used for a different request",
  idempotency_in_progress: "Idempotency key is already in progress; retry shortly",
  edit_conflict: "It changed after the version the request named; nothing was updated",
  name_taken: "Another of the caller's already has that name",
  recipe_unavailable: "That recipe was deleted or is no longer shared with you, so it can't be planned",
  rate_limited: "Too many requests",
  upstream_error: "Upstream import provider failed",
  product_activation_pending: PRODUCT_ACTIVATION_PENDING_MESSAGE,
  temporarily_unavailable: API_V1_TEMPORARILY_UNAVAILABLE_MESSAGE,
  upstream_timeout: "Upstream import provider timed out",
  internal_error: "Internal error: Spoonjoy's server hit an unexpected fault",
};

function successResponse(schemaName: string, options: { publicCache?: boolean; noStore?: boolean; example: unknown }) {
  const headers: Record<string, unknown> = {
    "X-Request-Id": {
      description: "Request identifier generated by Spoonjoy or echoed from the request.",
      schema: { type: "string" },
    },
  };
  if (options.publicCache) {
    headers["Cache-Control"] = {
      description: "Present on anonymous public recipe, cookbook and chef profile responses: public, max-age=60, stale-while-revalidate=300. A public read that carries credentials validates scopes, may personalize the answer (a profile's isOwner), and is answered private, no-store.",
      schema: { type: "string" },
    };
    headers.Vary = {
      description: "Present with public cache headers so shared caches vary by credentials.",
      schema: { type: "string", example: "Authorization, Cookie" },
    };
  }
  if (options.noStore) {
    headers["Cache-Control"] = {
      description: "Authenticated/private response. Clients and intermediaries must not store it.",
      schema: { type: "string", example: "private, no-store" },
    };
    headers.Pragma = {
      description: "Legacy no-cache companion header for authenticated/private responses.",
      schema: { type: "string", example: "no-cache" },
    };
    headers.Vary = {
      description: "Names the credential headers the private response depends on.",
      schema: { type: "string", example: "Authorization, Cookie" },
    };
  }
  return {
    description: "Success",
    headers,
    content: jsonContent(ref(schemaName), options.example),
  };
}

function errorMessageFor(code: ApiV1ErrorCode, scopes: readonly string[]) {
  if (code === "insufficient_scope") return `Missing required scope: ${scopes[0]!}`;
  return errorMessages[code];
}

function errorExampleFor(code: ApiV1ErrorCode, scopes: readonly string[]) {
  return {
    ok: false,
    requestId: "req_example",
    error: {
      code,
      message: errorMessageFor(code, scopes),
      status: API_V1_ERROR_STATUS[code],
      ...(code === "idempotency_in_progress"
        ? { details: { retryAfterSeconds: 2 } }
        : code === "product_activation_pending" || code === "temporarily_unavailable"
          ? { details: { retryAfterSeconds: 1 } }
          : {}),
    },
  };
}

function errorResponse(codes: ApiV1ErrorCode[], scopes: readonly string[]) {
  return {
    description: `Errors: ${codes.join(", ")}`,
    headers: {
      "X-Request-Id": {
        description: "Request identifier generated by Spoonjoy or echoed from the request.",
        schema: { type: "string" },
      },
      "Cache-Control": {
        description: "Error envelopes are not cacheable.",
        schema: { type: "string", example: "private, no-store" },
      },
      Vary: {
        description: "Error envelopes name the credential headers they may depend on.",
        schema: { type: "string", example: "Authorization, Cookie" },
      },
      ...(codes.includes("product_activation_pending") || codes.includes("temporarily_unavailable")
        ? {
            "Retry-After": {
              description: codes.includes("product_activation_pending")
                ? "Seconds to wait before retrying product activation, or the same request after the database was briefly unavailable."
                : "Seconds to wait before retrying the same request after the database was briefly unavailable. Retry a write with the same clientMutationId.",
              schema: { type: "integer", example: 1 },
            },
          }
        : codes.includes("rate_limited") || codes.includes("idempotency_in_progress")
        ? {
            "Retry-After": {
              description: "Seconds to wait before retrying the rate-limited or still-running idempotent request.",
              schema: { type: "integer" },
            },
          }
        : {}),
    },
    content: jsonContentExamples(
      ref("ErrorEnvelope"),
      Object.fromEntries(codes.map((code) => [code, errorExampleFor(code, scopes)])),
    ),
  };
}

/**
 * Every operation that can fail with an internal error can also find the database briefly
 * unavailable, which it answers as a retryable 503 `temporarily_unavailable`.
 */
function withTemporarilyUnavailable(codes: ApiV1ErrorCode[]): ApiV1ErrorCode[] {
  return codes.flatMap((code): ApiV1ErrorCode[] => (code === "internal_error" ? ["temporarily_unavailable", code] : [code]));
}

function errorCodesByStatus(codes: ApiV1ErrorCode[]) {
  const grouped = new Map<number, ApiV1ErrorCode[]>();
  for (const code of codes) {
    const status = API_V1_ERROR_STATUS[code];
    grouped.set(status, [...(grouped.get(status) ?? []), code]);
  }
  return grouped;
}

function scopeRequirementForOperation(path: ResourcePath, method: HttpMethod) {
  return API_V1_SCOPE_REQUIREMENTS.find((requirement) => (
    requirement.path === path && requirement.method === method
  ))!;
}

function oauthAppliesToScopes(scopes: readonly string[]) {
  return scopes.some((scope) => !scope.startsWith("tokens:") && scope !== "offline_access");
}

function credentialModesFor(auth: OperationAuth, scopes: readonly string[]): CredentialMode[] {
  const modes: CredentialMode[] = auth === "bearer" ? ["session", "bearer"] : ["anonymous", "session", "bearer"];
  if (oauthAppliesToScopes(scopes)) modes.push("oauth_pkce");
  return modes;
}

function dedupeSecurityRequirements(requirements: Array<Record<string, unknown>>) {
  const seen = new Set<string>();
  return requirements.filter((requirement) => {
    const key = JSON.stringify(requirement);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function securityFor(auth: OperationAuth, scopes: readonly string[]) {
  const oauthScopes = scopes.filter((scope) => !scope.startsWith("tokens:") && scope !== "offline_access");
  const oauthAlternatives = acceptedOauthScopeSets(scopes).map((scopeSet) => ({ oauth2: scopeSet }));
  const publicScopeAlternative = oauthScopes.some((scope) => scope === "recipes:read" || scope === "cookbooks:read")
    ? [{ oauth2: ["public:read"] }]
    : [];
  if (auth === "bearer") {
    return oauthScopes.length > 0
      ? dedupeSecurityRequirements([{ bearerAuth: [] }, { cookieAuth: [] }, { oauth2: oauthScopes }, ...oauthAlternatives])
      : dedupeSecurityRequirements([{ bearerAuth: [] }, { cookieAuth: [] }]);
  }
  if (scopes.length > 0) return dedupeSecurityRequirements([{}, { bearerAuth: [] }, { cookieAuth: [] }, { oauth2: oauthScopes }, ...oauthAlternatives, ...publicScopeAlternative]);
  return dedupeSecurityRequirements([{}]);
}

function acceptedOauthScopeSets(scopes: readonly string[]) {
  const alternatives: string[][] = [];
  if (scopes.some((scope) => scope === "recipes:read" || scope === "cookbooks:read" || scope === "shopping_list:read")) {
    alternatives.push(["kitchen:read"]);
  }
  if (scopes.some((scope) => scope === "recipes:read" || scope === "cookbooks:read")) {
    alternatives.push(["public:read"]);
  }
  if (scopes.includes("shopping_list:write")) {
    alternatives.push(["kitchen:write"]);
  }
  return alternatives.filter((alternative) => !alternative.every((scope) => scopes.includes(scope)));
}

function isIdempotentCoverMutation(path: ResourcePath, method: HttpMethod) {
  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") return false;
  return path.startsWith("/api/v1/recipes/{id}/covers");
}

function isIdempotentRecipeSpoonMutation(path: ResourcePath, method: HttpMethod) {
  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") return false;
  return path === "/api/v1/recipes/{id}/spoons" || path === "/api/v1/recipes/{id}/spoons/{spoonId}";
}

function isIdempotentRecipeImportMutation(path: ResourcePath, method: HttpMethod) {
  return path === "/api/v1/recipes/import" && method === "POST";
}

function isIdempotentCookbookMutation(path: ResourcePath, method: HttpMethod) {
  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") return false;
  return path === "/api/v1/cookbooks" ||
    path === "/api/v1/cookbooks/{id}" ||
    path === "/api/v1/cookbooks/{id}/recipes/{recipeId}";
}

function isIdempotentAccountMutation(path: ResourcePath, method: HttpMethod) {
  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") return false;
  // Deleting the account removes its idempotency keys with it, so DELETE /api/v1/me never replays.
  return (path === "/api/v1/me" && method !== "DELETE") ||
    path === "/api/v1/me/photo" ||
    path === "/api/v1/me/notification-preferences" ||
    path === "/api/v1/me/apns-devices" ||
    path === "/api/v1/me/apns-devices/{deviceId}";
}

/** Whether the operation's request schema has a clientMutationId, which is what makes it safe to send again. */
function takesClientMutationId(path: ResourcePath, method: HttpMethod) {
  const { requestBody } = operationMeta[path][method]!;
  if (!requestBody) return false;
  const schema = schemas[requestBody as keyof typeof schemas] as { properties: Record<string, unknown> };
  return "clientMutationId" in schema.properties;
}

function retryPolicyFor(path: ResourcePath, method: HttpMethod) {
  if (path === "/api/v1/tokens" && method === "POST") {
    return {
      automaticRetry: false,
      retryOn: ["429"],
      retryAfterHeader: "Retry-After",
      reason: "Creates a one-time-display bearer secret. Do not auto-retry network timeouts or 5xx responses because a successful first attempt may have returned a token the client did not receive.",
    };
  }
  if (takesClientMutationId(path, method)) {
    return {
      retryOn: ["network_timeout", "429", "5xx", "idempotency_in_progress"],
      retryAfterHeader: "Retry-After",
      preserveClientMutationId: true,
      doNotRetryUnchanged: ["validation_error", "insufficient_scope", "idempotency_conflict"],
    };
  }
  return {
    retryOn: ["network_timeout", "429", "5xx"],
    retryAfterHeader: "Retry-After",
    preserveClientMutationId: false,
    doNotRetryUnchanged: ["validation_error", "invalid_cursor", "insufficient_scope"],
  };
}

function cursorPolicyFor(path: ResourcePath) {
  if (path === "/api/v1/shopping-list") {
    return {
      returnsBootstrapCursor: true,
      nextEndpoint: "/api/v1/shopping-list/sync",
      store: "Pass data.nextCursor to /api/v1/shopping-list/sync after applying the list response.",
    };
  }
  if (path === "/api/v1/shopping-list/sync") {
    return {
      cursor: "opaque",
      limit: { min: 1, max: 50, default: 20 },
      store: "Persist data.nextCursor for each page only after applying every returned item and tombstone durably. When hasMore is true, immediately continue from that checkpoint to drain the backlog.",
      tombstones: "Rows with deletedAt are removals.",
    };
  }
  if (path === "/api/v1/me/sync") {
    return {
      cursor: "opaque",
      limit: { min: 1, max: 50, default: 20 },
      store: "Persist data.nextCursor only after applying every native sync entry, including tombstones, inside the account/environment/schema cache boundary.",
      tombstones: "Delete entries include tombstones so native offline caches can remove stale private rows.",
    };
  }
  if (path === "/api/v1/recipes" || path === "/api/v1/cookbooks") {
    return {
      cursor: "opaque",
      limit: { min: 1, max: 50, default: 20 },
      order: "createdAt/id cursor walk",
      caveat: "Not an updatedAt incremental feed and not a repeatable snapshot guarantee.",
    };
  }
  if (path === "/api/v1/recipes/{id}/spoons") {
    return {
      cursor: "opaque",
      limit: { min: 1, max: 50, default: 20 },
      order: "cookedAt/id cursor walk",
      caveat: "Recipe spoon list cursors page recent non-deleted cook events for one recipe and are not a deletion tombstone feed.",
    };
  }
  return null;
}

function idempotencyPolicyFor(path: ResourcePath, method: HttpMethod) {
  if (path === "/api/v1/recipes" && method === "POST") {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [201],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (path === "/api/v1/recipes/{id}" && method === "PATCH") {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (path === "/api/v1/recipes/{id}" && method === "DELETE") {
    return {
      key: "clientMutationId",
      location: "jsonBody, query, or X-Client-Mutation-Id",
      retentionHours: 24,
      replayStatus: [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same recipe delete path for this clientMutationId. Delete requests may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header.",
    };
  }
  if (path === "/api/v1/recipes/{id}/fork" && method === "POST") {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [201],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (
    (
      path === "/api/v1/recipes/{id}/steps" ||
      path === "/api/v1/recipes/{id}/steps/{stepId}" ||
      path === "/api/v1/recipes/{id}/steps/reorder" ||
      path === "/api/v1/recipes/{id}/steps/{stepId}/ingredients" ||
      path === "/api/v1/recipes/{id}/steps/{stepId}/ingredients/{ingredientId}" ||
      path === "/api/v1/recipes/{id}/step-output-uses"
    ) &&
    (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE")
  ) {
    const acceptsDeleteFallback = method === "DELETE" && (
      path === "/api/v1/recipes/{id}/steps/{stepId}" ||
      path === "/api/v1/recipes/{id}/steps/{stepId}/ingredients/{ingredientId}"
    );
    return {
      key: "clientMutationId",
      location: acceptsDeleteFallback ? "jsonBody, query, or X-Client-Mutation-Id" : "jsonBody",
      retentionHours: 24,
      replayStatus: [method === "POST" && (path === "/api/v1/recipes/{id}/steps" || path === "/api/v1/recipes/{id}/steps/{stepId}/ingredients") ? 201 : 200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: acceptsDeleteFallback
        ? "Persist and retry the same parsed JSON body for this clientMutationId, or the same X-Client-Mutation-Id header/query value when the DELETE body is omitted. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts."
        : "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (isIdempotentRecipeImportMutation(path, method)) {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [200, 201],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body/source for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and source values still define conflicts.",
    };
  }
  if (isIdempotentCookbookMutation(path, method)) {
    return {
      key: "clientMutationId",
      location: method === "DELETE" ? "jsonBody, query, or X-Client-Mutation-Id" : "jsonBody",
      retentionHours: 24,
      replayStatus: path === "/api/v1/cookbooks" && method === "POST"
        ? [201]
        : path === "/api/v1/cookbooks/{id}/recipes/{recipeId}" && method === "POST"
          ? [200, 201]
          : [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same cookbook mutation body and path for this clientMutationId. Delete requests may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header.",
    };
  }
  if (isIdempotentAccountMutation(path, method)) {
    const isDelete = method === "DELETE";
    const isPhotoUpload = path === "/api/v1/me/photo" && method === "POST";
    return {
      key: "clientMutationId",
      location: isDelete
        ? "jsonBody, query, or X-Client-Mutation-Id"
        : isPhotoUpload
          ? "multipartFormData"
          : "jsonBody",
      retentionHours: 24,
      replayStatus: path === "/api/v1/me/apns-devices" && method === "POST" ? [200, 201] : [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: isDelete
        ? "Persist and retry the same account mutation path for this clientMutationId. Delete requests may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header."
        : isPhotoUpload
          ? "Persist and retry the same multipart profile photo payload for this clientMutationId. The uploaded file digest, size, type, and field values define conflicts."
          : "Persist and retry the same parsed account JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (isIdempotentRecipeSpoonMutation(path, method)) {
    return {
      key: "clientMutationId",
      location: method === "DELETE"
        ? "jsonBody, query, or X-Client-Mutation-Id"
        : method === "POST" && path === "/api/v1/recipes/{id}/spoons"
          ? "jsonBody or multipartFormData"
          : "jsonBody",
      retentionHours: 24,
      replayStatus: method === "POST" ? [201] : [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same mutation body and path for this clientMutationId. A multipart spoon create with a photo is matched on the uploaded file digest, size, type, and field values. Spoon deletes may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header.",
    };
  }
  if (path === "/api/v1/recipes/{id}/image" && method === "POST") {
    return {
      key: "clientMutationId",
      location: "multipartFormData",
      retentionHours: 24,
      replayStatus: [201],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same multipart recipe image payload for this clientMutationId. The uploaded file digest, size, type, and field values define conflicts.",
    };
  }
  if (isIdempotentCoverMutation(path, method)) {
    const createsCover = path === "/api/v1/recipes/{id}/covers" ||
      path === "/api/v1/recipes/{id}/covers/generate" ||
      path === "/api/v1/recipes/{id}/covers/from-spoon/{spoonId}";
    return {
      key: "clientMutationId",
      location: method === "DELETE" ? "jsonBody, query, or X-Client-Mutation-Id" : "jsonBody",
      retentionHours: 24,
      replayStatus: method === "POST" && createsCover ? [201] : [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same mutation body and path for this clientMutationId. Delete requests may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header.",
    };
  }
  if (path === "/api/v1/shopping-list/items" && method === "POST") {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [200, 201],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (
    (
      path === "/api/v1/shopping-list/add-from-recipe" ||
      path === "/api/v1/shopping-list/clear-completed" ||
      path === "/api/v1/shopping-list/clear-all"
    ) &&
    method === "POST"
  ) {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (path === "/api/v1/shopping-list/items/{itemId}" && method === "PATCH") {
    return {
      key: "clientMutationId",
      location: "jsonBody",
      retentionHours: 24,
      replayStatus: [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same parsed JSON body for this clientMutationId. Spoonjoy canonicalizes object key order and ignores whitespace, but method, path, and body values still define conflicts.",
    };
  }
  if (path === "/api/v1/shopping-list/items/{itemId}" && method === "DELETE") {
    return {
      key: "clientMutationId",
      location: "jsonBody, query, or X-Client-Mutation-Id",
      retentionHours: 24,
      replayStatus: [200],
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same delete target for this clientMutationId. Delete requests may put the idempotency key in the JSON body, query string, or X-Client-Mutation-Id header.",
    };
  }
  if (takesClientMutationId(path, method)) {
    return {
      key: "clientMutationId",
      location: method === "DELETE" ? "jsonBody, query, or X-Client-Mutation-Id" : "jsonBody",
      retentionHours: 24,
      replayStatus: Object.keys(operationMeta[path][method]!.success).map(Number),
      conflictStatus: 409,
      inProgressRetryAfterSeconds: 2,
      retryBodyRule: "Persist and retry the same request, method, path and values included, for this clientMutationId. Spoonjoy ignores JSON key order and whitespace.",
    };
  }
  return null;
}

function operationExtensions(path: ResourcePath, method: HttpMethod) {
  const cursorPolicy = cursorPolicyFor(path);
  const idempotencyPolicy = idempotencyPolicyFor(path, method);
  return {
    "x-retry-policy": retryPolicyFor(path, method),
    ...(cursorPolicy ? { "x-cursor-policy": cursorPolicy } : {}),
    ...(idempotencyPolicy ? { "x-idempotency": idempotencyPolicy } : {}),
    ...(path === "/api/v1/search" && method === "GET"
      ? {
          "x-private-result-scope": {
            scope: "shopping-list",
            requiredScope: "shopping_list:read",
            acceptedLegacyScope: "kitchen:read",
            behavior: "Anonymous and under-scoped callers receive public recipe, cookbook, and chef rows. Explicit scope=shopping-list requires authentication and shopping-list read access.",
          },
        }
      : {}),
    ...(path === "/api/v1/tokens" || path === "/api/v1/tokens/{credentialId}"
      ? {
          "x-personal-token-only": true,
          "x-oauth-note": "OAuth-issued access tokens never grant tokens:read or tokens:write. Use a Spoonjoy session or a personal bearer credential for token management.",
        }
      : {}),
    ...(path === "/api/v1/tokens/{credentialId}" && method === "DELETE"
      ? {
          "x-self-revoke-exception": "A bearer credential may revoke its own credential id without tokens:write. Revoking any other credential still requires tokens:write.",
        }
      : {}),
  };
}

const oauthRegisterExample = {
  client_name: "Grocery helper",
  redirect_uris: ["https://example.com/oauth/callback"],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
};
const spoonjoyAppleOAuthRegisterExample = {
  client_name: "Spoonjoy Apple",
  redirect_uris: ["https://spoonjoy.app/oauth/callback"],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
};
const oauthRegisterResponseExample = {
  client_id: "cm_client_id_from_register",
  client_name: "Grocery helper",
  redirect_uris: ["https://example.com/oauth/callback"],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
};
const oauthTokenRequestExample = {
  grant_type: "authorization_code",
  client_id: "cm_client_id_from_register",
  redirect_uri: "https://example.com/oauth/callback",
  code: "oac_...",
  code_verifier: "pkce_verifier_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEF",
};
const oauthRefreshRequestExample = {
  grant_type: "refresh_token",
  client_id: "cm_client_id_from_register",
  refresh_token: "ort_...",
};
const oauthRevokeRequestExample = {
  token: "ort_...",
  client_id: "cm_client_id_from_register",
  token_type_hint: "refresh_token",
};
const oauthTokenResponseExample = {
  access_token: "sj_...",
  refresh_token: "ort_...",
  token_type: "Bearer",
  expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  scope: "shopping_list:read shopping_list:write",
};
const oauthErrorExample = { error: "invalid_scope", error_description: "Unsupported scope: tokens:write" };
const oauthRateLimitExample = {
  error: "rate_limited",
  message: "Too many requests",
  retryAfterSeconds: 60,
};
function oauthRateLimitResponse() {
  return {
    description: "Rate limited. This is the generic Spoonjoy rate-limit shape, not a standard OAuth error.",
    headers: {
      "Retry-After": {
        description: "Seconds to wait before retrying.",
        schema: { type: "integer" },
      },
    },
    content: jsonContent(ref("RateLimitResponse"), oauthRateLimitExample),
  };
}
const agentStartRequestExample = { agentName: "Kitchen display", scopes: "shopping_list:read shopping_list:write" };
const agentStartResponseExample = {
  ok: true,
  data: {
    deviceCode: "sjdc_...",
    userCode: "ABCD-2345",
    authorizationUrl: "https://spoonjoy.app/agent/connect/acr_123",
    verificationUri: "https://spoonjoy.app/agent/connect",
    verificationUriComplete: "https://spoonjoy.app/agent/connect/acr_123",
    expiresAt: exampleTimestamp,
    expiresIn: 600,
    interval: 2,
    message: "Show the user authorizationUrl (or verificationUri on constrained devices) and, separately, userCode. They type the code on that page to approve; the link alone cannot approve. After approval, call poll_agent_connection with deviceCode. Never ask for their Spoonjoy password.",
  },
};
const agentPollRequestExample = { deviceCode: "sjdc_..." };
const agentPollPendingExample = {
  ok: true,
  data: {
    status: "pending",
    expiresAt: exampleTimestamp,
    authorizationUrl: "https://spoonjoy.app/agent/connect/acr_123",
    verificationUri: "https://spoonjoy.app/agent/connect",
    verificationUriComplete: "https://spoonjoy.app/agent/connect/acr_123",
    userCode: "ABCD-2345",
    message: "Waiting for the user to approve this Spoonjoy connection. Show them authorizationUrl and, separately, userCode: they type the code on that page to approve.",
  },
};
const agentPollApprovedExample = {
  ok: true,
  data: {
    status: "approved",
    expiresAt: exampleTimestamp,
    token: "sj_...",
	    credential: {
	      id: "cred_1",
	      name: "Kitchen display delegated token",
	      tokenPrefix: "sj_abc123456",
	      scopes: ["shopping_list:read", "shopping_list:write"],
	      createdAt: exampleTimestamp,
	      expiresAt: "2026-08-30T00:00:00.000Z",
	    },
    message: "Connection approved. Cache this token locally and use it for future Spoonjoy calls.",
  },
};
const agentPollDeniedExample = { ok: true, data: { status: "denied", expiresAt: exampleTimestamp, message: "Connection request was denied." } };
const agentPollExpiredExample = { ok: true, data: { status: "expired", expiresAt: exampleTimestamp, message: "Connection request expired." } };
const agentPollClaimedExample = { ok: true, data: { status: "claimed", expiresAt: exampleTimestamp, message: "Connection request was already claimed." } };
const legacyToolErrorExample = {
  ok: false,
  error: { message: "deviceCode is required", status: 400 },
};
const mcpRequestExample = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const mcpResponseExample = { jsonrpc: "2.0", id: 1, result: { tools: [] } };

function authOperationPaths() {
  return {
    "/oauth/register": {
      post: {
        operationId: "postOAuthRegister",
        tags: ["OAuth"],
        summary: "Register a public OAuth client",
        "x-auth": "optional",
        "x-scopes": [],
        "x-credential-modes": ["anonymous"],
        security: [{}],
        requestBody: {
          required: true,
          content: jsonContentExamples(ref("OAuthRegisterRequest"), {
            example: oauthRegisterExample,
            spoonjoy_apple_native: spoonjoyAppleOAuthRegisterExample,
          }),
        },
        responses: {
          201: { description: "Registered client", content: jsonContent(ref("OAuthRegisterResponse"), oauthRegisterResponseExample) },
          400: { description: "OAuth error response", content: jsonContent(ref("OAuthErrorResponse"), oauthErrorExample) },
          429: oauthRateLimitResponse(),
        },
      },
    },
    "/oauth/authorize": {
      get: {
        operationId: "getOAuthAuthorize",
        tags: ["OAuth"],
        summary: "Redirect the chef through OAuth consent",
        "x-auth": "optional",
        "x-scopes": [],
        "x-grantable-scopes": ["account:read", "account:write", "cookbooks:read", "kitchen:read", "kitchen:write", "public:read", "recipes:read", "shopping_list:read", "shopping_list:write"],
        "x-credential-modes": ["anonymous", "session"],
        security: [{}, { cookieAuth: [] }],
        parameters: [
          { name: "response_type", in: "query", required: true, schema: { type: "string", const: "code", default: "code" } },
          { name: "client_id", in: "query", required: true, schema: idSchema },
          { name: "redirect_uri", in: "query", required: true, schema: redirectUriSchema },
          { name: "scope", in: "query", required: false, description: "Requested grant scopes. Omit for Spoonjoy's runtime default of kitchen:read; shopping-list apps should explicitly request shopping_list:read shopping_list:write.", "x-recommended-scope": "shopping_list:read shopping_list:write", schema: { type: "string", examples: ["kitchen:read", "shopping_list:read shopping_list:write"] } },
          { name: "state", in: "query", required: true, description: "Opaque client state generated per authorization attempt and verified after the redirect callback.", schema: { type: "string", minLength: 16, examples: ["state_random_32_chars_per_attempt"] } },
          { name: "code_challenge", in: "query", required: true, schema: { type: "string" } },
          { name: "code_challenge_method", in: "query", required: true, schema: { type: "string", const: "S256", default: "S256" } },
          { name: "resource", in: "query", required: false, description: "Protected resource audience. Use https://spoonjoy.app/mcp only for MCP OAuth; omit for REST OAuth apps.", schema: uriSchema },
        ],
        responses: {
          302: { description: "Redirects to login or to the callback, with state preserved. A faulty request goes to login first too, then sends the error on its own only to Claude's callback; Spoonjoy's own callback gets it without a login." },
          200: { description: "Renders Spoonjoy HTML: consent for a signed-in chef; for a faulty request, a page that names the callback's site and lets the signed-in chef choose whether to send the error there; or an error page for an unknown client or an unregistered redirect_uri." },
        },
      },
    },
    "/oauth/token": {
      post: {
        operationId: "postOAuthToken",
        tags: ["OAuth"],
        summary: "Exchange or refresh an OAuth token",
        "x-auth": "optional",
        "x-scopes": [],
        "x-credential-modes": ["anonymous"],
        security: [{}],
        requestBody: {
          required: true,
          content: formContentExamples({ oneOf: [ref("OAuthTokenCodeRequest"), ref("OAuthTokenRefreshRequest")] }, {
            authorization_code: oauthTokenRequestExample,
            refresh_token: oauthRefreshRequestExample,
          }),
        },
        responses: {
          200: {
            description: "Token response",
            headers: {
              "Cache-Control": {
                description: "Always no-store for token-bearing responses.",
                schema: { type: "string", example: "no-store" },
              },
              Pragma: {
                description: "Always no-cache for token-bearing responses.",
                schema: { type: "string", example: "no-cache" },
              },
            },
            content: jsonContent(ref("OAuthTokenResponse"), oauthTokenResponseExample),
          },
          400: { description: "OAuth error response", content: jsonContent(ref("OAuthErrorResponse"), oauthErrorExample) },
          429: oauthRateLimitResponse(),
        },
      },
    },
    "/oauth/revoke": {
      post: {
        operationId: "postOAuthRevoke",
        tags: ["OAuth"],
        summary: "Revoke a rotating OAuth refresh token",
        "x-auth": "optional",
        "x-scopes": [],
        "x-credential-modes": ["anonymous"],
        security: [{}],
        requestBody: {
          required: true,
          content: formContentExamples(ref("OAuthRevokeRequest"), {
            refresh_token: oauthRevokeRequestExample,
          }),
        },
        responses: {
          200: { description: "Refresh token revoked or already unusable." },
          400: { description: "OAuth error response", content: jsonContent(ref("OAuthErrorResponse"), oauthErrorExample) },
          429: oauthRateLimitResponse(),
        },
      },
    },
    "/api/tools/start_agent_connection": {
      post: {
        operationId: "postStartAgentConnection",
        tags: ["Agent Approval"],
        summary: "Start a delegated approval connection",
        "x-auth": "optional",
        "x-scopes": [],
        "x-grantable-scopes": ["public:read", "recipes:read", "cookbooks:read", "kitchen:read", "kitchen:write", "shopping_list:read", "shopping_list:write"],
        "x-credential-modes": ["anonymous"],
        security: [{}],
        requestBody: {
          required: false,
          content: jsonContent(ref("AgentStartRequest"), agentStartRequestExample),
        },
        responses: {
          200: { description: "Delegated connection started", content: jsonContent(ref("AgentStartEnvelope"), agentStartResponseExample) },
          400: { description: "Tool error envelope", content: jsonContent(ref("LegacyToolErrorEnvelope"), legacyToolErrorExample) },
          429: oauthRateLimitResponse(),
        },
      },
    },
    "/api/tools/poll_agent_connection": {
      post: {
        operationId: "postPollAgentConnection",
        tags: ["Agent Approval"],
        summary: "Poll a delegated approval connection",
        "x-auth": "optional",
        "x-scopes": [],
        "x-credential-modes": ["anonymous"],
        security: [{}],
        requestBody: {
          required: true,
          content: jsonContent(ref("AgentPollRequest"), agentPollRequestExample),
        },
        responses: {
          200: {
            description: "Pending or approved delegated connection",
            content: jsonContentExamples(ref("AgentPollEnvelope"), {
              pending: agentPollPendingExample,
              approved: agentPollApprovedExample,
              denied: agentPollDeniedExample,
              expired: agentPollExpiredExample,
              claimed: agentPollClaimedExample,
            }),
          },
          400: { description: "Tool error envelope", content: jsonContent(ref("LegacyToolErrorEnvelope"), legacyToolErrorExample) },
          429: oauthRateLimitResponse(),
        },
      },
    },
    "/mcp": {
      post: {
        operationId: "postMcp",
        tags: ["MCP"],
        summary: "Call the remote Spoonjoy MCP endpoint",
        "x-auth": "bearer",
        "x-scopes": ["kitchen:read", "kitchen:write"],
        "x-credential-modes": ["bearer", "oauth_pkce"],
        security: [{ bearerAuth: [] }, { oauth2: ["kitchen:read", "kitchen:write"] }],
        requestBody: {
          required: true,
          content: jsonContent(ref("McpJsonRpcRequest"), mcpRequestExample),
        },
        responses: {
          200: { description: "JSON-RPC response", content: jsonContent(ref("McpJsonRpcResponse"), mcpResponseExample) },
          401: { description: "OAuth bearer challenge. See WWW-Authenticate and .well-known/oauth-protected-resource/mcp." },
          429: oauthRateLimitResponse(),
        },
      },
    },
  };
}

export function buildApiV1OpenApiDocument(options: BuildOpenApiOptions = {}) {
  const serverUrl = serverUrlFor(options);
  const paths: Record<string, Record<string, unknown>> = {};

  for (const path of Object.keys(operationMeta) as ResourcePath[]) {
    paths[path] = {};
    for (const method of Object.keys(operationMeta[path]) as HttpMethod[]) {
      const meta = operationMeta[path][method]!;
      const requirement = scopeRequirementForOperation(path, method);
      const responses: Record<string, unknown> = {};
      const isSearchOperation = path === "/api/v1/search" && method === "GET";
      for (const [status, schemaName] of Object.entries(meta.success)) {
        responses[status] = successResponse(schemaName, {
          publicCache: method === "GET" && (
            path === "/api/v1/search" ||
            path === "/api/v1/recipes" ||
            path === "/api/v1/recipes/{id}" ||
            path === "/api/v1/recipes/{id}/spoons" ||
            path === "/api/v1/cookbooks" ||
            path === "/api/v1/cookbooks/{id}" ||
            path === "/api/v1/users/{identifier}" ||
            path === "/api/v1/users/{identifier}/fellow-chefs" ||
            path === "/api/v1/users/{identifier}/kitchen-visitors"
          ),
          noStore: requirement.auth === "bearer",
          example: responseExampleFor(schemaName, path, method, meta.requestBody),
        });
      }
      const errorScopes = isSearchOperation ? ["shopping_list:read"] : requirement.scopes;
      for (const [status, codes] of errorCodesByStatus(withTemporarilyUnavailable(meta.errors))) {
        responses[String(status)] = errorResponse(codes, errorScopes);
      }

      const parameters = [...(meta.parameters ?? []), pathParameters.requestIdHeader];

      paths[path][method.toLowerCase()] = {
        operationId: meta.operationId,
        tags: meta.tags,
        summary: meta.summary,
        "x-auth": requirement.auth,
        "x-scopes": [...requirement.scopes],
        "x-accepted-oauth-scopes": isSearchOperation
          ? [["shopping_list:read"], ["kitchen:read"]]
          : acceptedOauthScopeSets(requirement.scopes),
        "x-credential-modes": isSearchOperation
          ? ["anonymous", "session", "bearer", "oauth_pkce"]
          : credentialModesFor(requirement.auth, requirement.scopes),
        ...operationExtensions(path, method),
        security: isSearchOperation
          ? dedupeSecurityRequirements([{}, { bearerAuth: [] }, { cookieAuth: [] }, { oauth2: ["shopping_list:read"] }, { oauth2: ["kitchen:read"] }])
          : securityFor(requirement.auth, requirement.scopes),
        parameters,
        ...(meta.requestBody
          ? {
              requestBody: {
                required: meta.requestBodyRequired ?? true,
                content: meta.requestBodyContentType === "multipart/form-data"
                  ? multipartContent(ref(meta.requestBody), requestExampleFor(meta.requestBody, path, method), meta.requestBodyEncoding!)
                  : {
                      ...jsonContent(ref(meta.requestBody), requestExampleFor(meta.requestBody, path, method)),
                      ...(meta.alternateMultipartRequestBody
                        ? multipartContent(
                          ref(meta.alternateMultipartRequestBody.schema),
                          requestExampleFor(meta.alternateMultipartRequestBody.schema, path, method),
                          meta.alternateMultipartRequestBody.encoding,
                        )
                        : {}),
                    },
              },
            }
          : {}),
        responses,
      };
    }
  }

  Object.assign(paths, authOperationPaths());

  return {
    openapi: "3.1.0",
    info: {
      title: "Spoonjoy API",
      version: "v1",
      description: "Spoonjoy's public-by-default Chef graph plus authenticated token and shopping-list APIs.",
    },
    servers: [{ url: serverUrl }],
    security: [],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "Spoonjoy API token",
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "__session",
          description: "Same-origin Spoonjoy browser session cookie. Use only from spoonjoy.app; external clients should use bearerAuth or OAuth/PKCE.",
        },
        oauth2: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: absoluteApiUrl(serverUrl, "/oauth/authorize"),
              tokenUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
              refreshUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
              scopes: {
                "account:read": "Least-privilege delegated access to the chef's account profile and notification preferences.",
                "account:write": "Least-privilege delegated access to update the chef's account profile, profile photo, and notification preferences.",
                "cookbooks:read": "Least-privilege delegated access to public cookbook reads.",
                "kitchen:read": "Delegated read access to public recipes, public cookbooks, and the chef's shopping list.",
                "kitchen:write": "Delegated write access for MCP kitchen tools, recipe-cover management, and shopping-list mutations. Does not include token management.",
                "public:read": "Least-privilege delegated access to public Spoonjoy data.",
                "recipes:read": "Least-privilege delegated access to public recipe reads.",
                "shopping_list:read": "Least-privilege delegated access to the chef's shopping list.",
                "shopping_list:write": "Least-privilege delegated access to add, check, remove, add recipe ingredients, and clear shopping-list items.",
              },
            },
          },
          description: "Public OAuth/PKCE clients self-register with POST /oauth/register, then use authorization_code plus rotating refresh_token grants.",
        },
      },
      schemas,
    },
    "x-oauth-scope-map": {
      "account:read": ["account:read"],
      "account:write": ["account:write"],
      "kitchen:read": ["cookbooks:read", "public:read", "recipes:read", "shopping_list:read"],
      "kitchen:write": ["kitchen:write", "shopping_list:write"],
      "shopping_list:read": ["shopping_list:read"],
      "shopping_list:write": ["shopping_list:write"],
      "recipes:read": ["recipes:read"],
      "cookbooks:read": ["cookbooks:read"],
      "public:read": ["recipes:read", "cookbooks:read"],
    },
    "x-oauth-discovery": {
      authorizationServerMetadataUrl: absoluteApiUrl(serverUrl, "/.well-known/oauth-authorization-server"),
      protectedResourceMetadataUrl: absoluteApiUrl(serverUrl, "/.well-known/oauth-protected-resource/mcp"),
      authorizationUrl: absoluteApiUrl(serverUrl, "/oauth/authorize"),
      tokenUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
      refreshUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
      revokeUrl: absoluteApiUrl(serverUrl, "/oauth/revoke"),
      dynamicRegistrationUrl: absoluteApiUrl(serverUrl, "/oauth/register"),
      pkce: "S256",
      tokenEndpointAuthMethod: "none",
    },
    "x-public-data-policy": {
      termsUrl: absoluteApiUrl(serverUrl, "/terms"),
      allowed: [
        "lightweight public embeds with visible Spoonjoy attribution and linkback",
        "public catalog search, crawling, and internal analytics that respect rate limits",
        "personal or operational use of public recipe/cookbook metadata returned by API v1",
      ],
      notGranted: [
        "commercial republication of complete recipes or datasets without permission",
        "copying, storing, or redistributing Spoonjoy or source-site photos as your own assets",
        "bypassing later removals, 404s, or source-owner rights",
      ],
      attribution: "Show attribution.creditText and link it to attribution.canonicalUrl whenever public Spoonjoy content is displayed outside Spoonjoy.",
      removal: "Hide or remove mirrored public content when a later fetch returns 404 not_found. Public catalog endpoints do not emit recipe/cookbook deletion tombstones in v1.",
      crawling: "Follow cursors serially or with conservative concurrency, respect Retry-After, and restart full crawls periodically to catch edits/removals.",
      photos: "Use coverImageUrl or coverImageUrls only for transient display in contexts where removals can be honored; API v1 does not provide alt text or a photo-copying license.",
    },
    "x-auth-flows": [
      {
        id: "oauth-pkce",
        title: "OAuth/PKCE delegated app",
        eyebrow: "Mobile, SaaS, extension",
        audience: "Use for third-party apps that can receive a redirect callback and should never handle a chef password.",
        endpoints: ["/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/authorize", "/oauth/token", "/oauth/revoke"],
        scopes: ["account:read", "account:write", "kitchen:read", "kitchen:write", "shopping_list:read", "shopping_list:write"],
        notes: [
          "Dynamic client registration remains available for compatibility and returns token_endpoint_auth_method: none.",
          "Redirect URIs must be HTTPS; HTTP is accepted only for localhost and 127.0.0.1.",
          "PKCE is required: use a 43-128 character code_verifier and S256 code_challenge.",
          "Authorization codes are single-use and expire after 60 seconds.",
          `Access tokens are sj_... bearer credentials with a ${OAUTH_ACCESS_TOKEN_TTL_SECONDS}-second lifetime.`,
          "Refresh tokens are ort_... values and rotate on every refresh grant; POST /oauth/revoke disconnects a stored refresh token and revokes live OAuth access credentials for that client/resource.",
          "Registration validates optional scope metadata but does not grant it; the authorize request scope is the grant. Blank authorize scope defaults to kitchen:read, but apps should send explicit least-privilege scopes.",
          "Account profile, profile-photo, and notification settings require explicit account:read or account:write; broad kitchen scopes do not include account identity settings.",
          "OAuth scopes never grant tokens:read or tokens:write; personal token management uses /api/v1/tokens.",
          "grant_type=password is never supported.",
          "Most OAuth errors use standard OAuth JSON. Rate-limit responses are Spoonjoy's generic rate-limit shape with Retry-After.",
        ],
        sample: [
          "curl -sS 'https://spoonjoy.app/oauth/register' \\",
          "  -H 'Content-Type: application/json' \\",
          "  --data '{\"client_name\":\"Example grocery app\",\"redirect_uris\":[\"https://example.com/oauth/callback\"],\"token_endpoint_auth_method\":\"none\"}'",
          "",
          "# Open this URL in the browser after generating a PKCE S256 challenge.",
          "open 'https://spoonjoy.app/oauth/authorize?client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&response_type=code&scope=shopping_list%3Aread+shopping_list%3Awrite&state=...&code_challenge=...&code_challenge_method=S256'",
          "",
          "curl -sS 'https://spoonjoy.app/oauth/token' \\",
          "  -H 'Content-Type: application/x-www-form-urlencoded' \\",
          "  --data 'grant_type=authorization_code&client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&code=oac_...&code_verifier=pkce_verifier_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEF'",
          "",
          "curl -sS -X POST 'https://spoonjoy.app/oauth/revoke' \\",
          "  -H 'Content-Type: application/x-www-form-urlencoded' \\",
          "  --data 'token=ort_...&client_id=cm_client_id_from_register&token_type_hint=refresh_token'",
        ].join("\n"),
      },
      {
        id: "delegated-approval",
        title: "Delegated approval link",
        eyebrow: "Agent, appliance, no callback",
        audience: "Use for agents, CLIs, kitchen displays, and constrained devices that can show a chef an approval URL but cannot run an OAuth callback.",
        endpoints: ["/api/tools/start_agent_connection", "/api/tools/poll_agent_connection", "/api/v1/tokens/{credentialId}"],
        scopes: ["public:read", "recipes:read", "cookbooks:read", "kitchen:read", "kitchen:write", "shopping_list:read", "shopping_list:write"],
        notes: [
          "Delegated approval never grants account:* or tokens:* scopes; requests for them fail with 400.",
          "The approval link never carries the code: the chef opens it, signs in, and types userCode, so show both.",
          "Approved delegated tokens expire after 90 days; start a new connection after that.",
          "The device code expires after 10 minutes.",
          "Poll no faster than the returned interval, currently 2 seconds.",
          "A pending poll returns pending plus authorizationUrl, verificationUri, verificationUriComplete, and userCode.",
          "Pass scopes such as shopping_list:read shopping_list:write to request a least-privilege delegated token; omitted scopes default to shopping_list:read shopping_list:write.",
          "Tiny devices can show verificationUri plus userCode instead of the long authorizationUrl; verificationUriComplete is the same link as authorizationUrl and also needs the typed code.",
          "An approved poll returns the sj_... token once, plus token metadata.",
          "The token is a normal bearer credential. A device can revoke its own credential id with DELETE /api/v1/tokens/{credentialId}; revoking any other credential requires tokens:write.",
        ],
        sample: [
          "SJ_BASE='https://spoonjoy.app'",
          "umask 077",
          "state_dir=\"$(mktemp -d \"${TMPDIR:-/tmp}/spoonjoy.XXXXXX\")\"",
          "trap 'rm -rf \"$state_dir\"' EXIT",
          "",
          "curl -sS 'https://spoonjoy.app/api/tools/start_agent_connection' \\",
          "  -H 'Content-Type: application/json' \\",
          "  --data '{\"agentName\":\"Kitchen display\",\"scopes\":\"shopping_list:read shopping_list:write\"}' \\",
          "  > \"$state_dir/start.json\"",
          "",
          "echo \"Open $(jq -r '.data.verificationUri' \"$state_dir/start.json\") and enter $(jq -r '.data.userCode' \"$state_dir/start.json\")\"",
          "",
          "while :; do",
          "  curl -sS \"$SJ_BASE/api/tools/poll_agent_connection\" \\",
          "    -H 'Content-Type: application/json' \\",
          "    --data \"{\\\"deviceCode\\\":\\\"$(jq -r '.data.deviceCode' \"$state_dir/start.json\")\\\"}\" \\",
          "    > \"$state_dir/poll.json\"",
          "  status=$(jq -r '.data.status' \"$state_dir/poll.json\")",
          "  test \"$status\" = approved && break",
          "  test \"$status\" = pending || exit 1",
          "  sleep \"$(jq -r '.data.interval // 2' \"$state_dir/start.json\")\"",
          "done",
          "export SPOONJOY_TOKEN=\"$(jq -r '.data.token' \"$state_dir/poll.json\")\"",
        ].join("\n"),
      },
      {
        id: "mcp",
        title: "Remote MCP client",
        eyebrow: "Assistant runtime",
        audience: "Use for MCP-capable clients that discover OAuth metadata, get a bearer token, then call the remote Spoonjoy MCP endpoint.",
        endpoints: ["/mcp", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"],
        scopes: ["kitchen:read", "kitchen:write"],
        notes: [
          "POST /mcp challenges unauthenticated callers with path-specific OAuth protected-resource metadata.",
          "MCP delegated scopes use kitchen:read and kitchen:write.",
          "Token-management tools require personal tokens:read or tokens:write scopes; OAuth kitchen scopes do not grant them.",
          "The approved bearer token must be sent as Authorization: Bearer sj_...",
        ],
        sample: [
          "curl -sS 'https://spoonjoy.app/mcp' \\",
          "  -H 'Authorization: Bearer sj_...' \\",
          "  -H 'Content-Type: application/json' \\",
          "  --data '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\",\"params\":{}}'",
        ].join("\n"),
      },
    ],
    "x-client-scenarios": [
      {
        id: "spoonjoy-apple-native-dogfood",
        title: "Spoonjoy Apple native dogfood",
        eyebrow: "iOS + macOS",
        audience: "Use this shape for Spoonjoy's first-party native app when validating native sign-in, offline cache bootstrap, and owner-scoped sync behavior.",
        notes: [
          "For unsigned local dogfood, run the Apple repo verifier with --web-repo; it starts pnpm native:dogfood:api against a disposable SQLite database, seeds a disposable username/password account, proves bad credentials return 401, then drives the Swift native client against the real API v1 dispatcher.",
          "First-party native sign-in uses POST /api/v1/auth/password/native for local dogfood and POST /api/v1/auth/apple/native for production-shaped Apple identity tokens. Do not bounce the native app to the website for ordinary sign-in.",
          "Enable Associated Domains with applinks:spoonjoy.app and keep the custom URL scheme for app navigation/deep links; neither is a replacement for the native auth API contract.",
          "Persist access_token and rotating refresh_token in Keychain; never persist the password or stash auth tokens in the general offline cache.",
          "Replace the stored refresh token atomically after every refresh and use single-flight refresh before retrying REST API v1 requests.",
          "Decode Spoonjoy REST envelopes for /api/v1 resources and treat /api/v1/me/sync as the first-party owner bootstrap feed.",
          "Apply the Offline Product Contract: cache account/environment/schema/freshness/source metadata, preserve server revision markers, queue only safe product writes with stable clientMutationId, and keep secrets out of general cache storage.",
        ],
        sample: [
          "cd ../spoonjoy-apple",
          "./scripts/verify-native-password-dogfood.sh --web-repo ../spoonjoy-v2 --api-port 5179",
          "",
          "POST /api/v1/auth/password/native",
          "{\"emailOrUsername\":\"codex-native@example.test\",\"password\":\"<ephemeral dogfood password>\"}",
          "",
          "Associated Domains: applinks:spoonjoy.app",
          "URL scheme: spoonjoy://recipes/{id}, spoonjoy://cookbooks/{id}, spoonjoy://search",
          "Store access_token/refresh_token in Keychain; delete the file-backed dogfood vault before review.",
          "",
          "GET /api/v1/me/sync?limit=50",
          "Authorization: Bearer sj_...",
          "# Decode { ok, requestId, data } and apply profile, recipe, cookbook, shopping-list entries, and tombstones before saving nextCursor.",
        ].join("\n"),
      },
      {
        id: "cloudflare-worker-sync",
        title: "Cloudflare Worker sync bridge",
        eyebrow: "Serverless",
        audience: "Use for scheduled or queued sync jobs that store OAuth tokens and cursors in Worker storage.",
        notes: [
          "Store access_token, rotating refresh_token, and sync cursor behind a Durable Object, queue-level serializer, or D1 row lock; KV alone is not a safe compare-and-set primitive for refresh-token rotation.",
          "Replace the stored refresh token atomically after every refresh before releasing the per-chef lock.",
          "Do not put authenticated bearer responses in caches.default. Cache only anonymous public recipe/cookbook JSON if your bridge needs it.",
          "Respect Retry-After on 429 and retry network, 429, and 5xx failures with the same clientMutationId for mutations.",
          "OAuth token endpoints are form-encoded and do not use bearer or session auth headers; API v1 calls use Authorization: Bearer sj_...",
        ],
        sample: [
          "export default {",
          "  async queue(batch, env) {",
          "    for (const message of batch.messages) {",
          "      const id = env.SPOONJOY_CHEF_SYNC.idFromName(message.body.chefId);",
          "      await env.SPOONJOY_CHEF_SYNC.get(id).fetch('https://sync/run', {",
          "        method: 'POST',",
          "        body: JSON.stringify(message.body),",
          "      });",
          "      message.ack();",
          "    }",
          "  }",
          "};",
          "",
          "export class SpoonjoyChefSync {",
          "  constructor(state, env) {",
          "    this.state = state;",
          "    this.env = env;",
          "  }",
          "",
          "  async fetch(request) {",
          "    const job = await request.json();",
          "    const state = await this.readState(job.chefId);",
          "    const next = await this.syncShoppingList(state);",
          "    await this.writeState(job.chefId, next);",
          "    return new Response('ok');",
          "  }",
          "",
          "  async readState(chefId) {",
          "    const state = await this.env.SPOONJOY_STATE.get(`chef:${chefId}`, 'json');",
          "  if (!state?.access_token || !state?.refresh_token) throw new Error('Reconnect Spoonjoy OAuth.');",
          "  return state;",
          "  }",
          "",
          "  async writeState(chefId, state) {",
          "    await this.env.SPOONJOY_STATE.put(`chef:${chefId}`, JSON.stringify(state));",
          "  }",
          "",
          "  async refresh(state) {",
          "    const res = await fetch('https://spoonjoy.app/oauth/token', {",
          "      method: 'POST',",
          "      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },",
          "      body: new URLSearchParams({",
          "        grant_type: 'refresh_token',",
          "        client_id: this.env.SPOONJOY_CLIENT_ID,",
          "        refresh_token: state.refresh_token,",
          "      }),",
          "    });",
          "    if (!res.ok) throw new Error(`Spoonjoy refresh failed: ${res.status}`);",
          "    const tokens = await res.json();",
          "    return { ...state, access_token: tokens.access_token, refresh_token: tokens.refresh_token };",
          "  }",
          "",
          "  async spoonjoyFetch(state, path, init = {}) {",
          "  const request = (tokenState) => fetch(`https://spoonjoy.app${path}`, {",
          "    ...init,",
          "    headers: { Authorization: `Bearer ${tokenState.access_token}`, ...(init.headers || {}) },",
          "  });",
          "  let res = await request(state);",
          "  if (res.status === 401) {",
          "    state = await this.refresh(state);",
          "    res = await request(state);",
          "  }",
          "  return { res, state };",
          "  }",
          "",
          "  async syncShoppingList(state) {",
          "  let nextCursor = state.cursor ?? '';",
          "  while (true) {",
          "    const cursor = nextCursor ? `&cursor=${encodeURIComponent(nextCursor)}` : '';",
          "    const result = await this.spoonjoyFetch(state, `/api/v1/shopping-list/sync?limit=50${cursor}`);",
          "    state = result.state;",
          "    if (result.res.status === 429) throw new Error(`Retry after ${result.res.headers.get('Retry-After') ?? 'later'}`);",
          "    if (!result.res.ok) throw new Error(`Spoonjoy sync failed: ${result.res.status}`);",
          "    const body = await result.res.json();",
          "    if (body.ok !== true) throw new Error(body.error?.code ?? 'spoonjoy_error');",
          "    await this.applyItems(body.data.items);",
          "    nextCursor = body.data.nextCursor;",
          "    state = { ...state, cursor: nextCursor };",
          "    if (!body.data.hasMore) break;",
          "  }",
          "  return state;",
          "  }",
          "",
          "  async applyItems(items) {",
          "  console.log(`Apply ${items.length} Spoonjoy shopping-list changes before saving the cursor.`);",
          "  }",
          "}",
        ].join("\n"),
      },
      {
        id: "browser-extension-shopping-sync",
        title: "Browser extension ingredient sync",
        eyebrow: "Extension background",
        audience: "Use for extensions that turn scraped ingredient rows into shopping-list mutations without exposing tokens to content scripts.",
        notes: [
          "Use /api/v1/recipes/import with kitchen:write for full recipe clipping, or keep shopping_list:read shopping_list:write when the extension only syncs ingredient rows.",
          "Run OAuth/PKCE in the extension background or service worker, store state and code_verifier until callback, and keep bearer tokens out of content scripts.",
          "Register exactly the HTTPS callback that chrome.identity.getRedirectURL returns for launchWebAuthFlow. Custom extension schemes are refused.",
          "Use shopping_list:read shopping_list:write for ingredient sync, then post one row at a time with deterministic clientMutationId values.",
          "Call /oauth/revoke on disconnect and clear extension storage after the refresh token is revoked.",
        ],
        sample: [
          "const item = { sourceRowId: 'row-42', name: 'Eggs', quantity: 12, unit: 'Each' };",
          "await fetch('https://spoonjoy.app/api/v1/shopping-list/items', {",
          "  method: 'POST',",
          "  headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },",
          "  body: JSON.stringify({",
          "    clientMutationId: `extension:${await sha256(recipeUrl)}:${item.sourceRowId}:${await sha256(JSON.stringify(item))}`,",
          "    name: item.name,",
          "    quantity: item.quantity,",
          "    unit: item.unit,",
          "  }),",
          "});",
        ].join("\n"),
      },
      {
        id: "no-code-connector",
        title: "No-code connector",
        eyebrow: "Zapier / Make",
        audience: "Use the connector OpenAPI profile for actions and polling triggers that no-code importers can understand.",
        notes: [
          "Import /api/v1/openapi.connector.json instead of the full playground spec when your builder wants OAS 3.0 and REST-only operations.",
          "API v1 does not have webhooks, REST Hooks, SSE, or event subscriptions yet; expose polling triggers only.",
          "Shopping-list sync is the reliable polling trigger: poll /api/v1/shopping-list/sync?limit=50, emit rows in reverse updatedAt order for no-code platforms, then persist nextCursor after the platform accepts the bundle.",
          "Public recipe/cookbook lists are catalog search snapshots, not owner export feeds; they do not include private data or deletion tombstones.",
          "Use OAuth/PKCE for user connections and call /oauth/revoke on disconnect; refresh-token revoke also revokes live OAuth access credentials for that client/resource.",
        ],
        sample: [
          "Trigger: New, updated, or removed shopping-list item",
          "1. GET /api/v1/shopping-list/sync?limit=50 with Authorization: Bearer sj_...",
          "2. Sort returned items by updatedAt descending before handing them to Zapier/Make.",
          "3. Include deletedAt rows as removals or filtered tombstones, depending on the platform.",
          "4. Persist data.nextCursor only after the trigger run succeeds.",
        ].join("\n"),
      },
      {
        id: "public-data-export",
        title: "Public data export",
        eyebrow: "BI / reporting",
        audience: "Use for public catalog snapshots and analytics where anonymous public data is enough.",
        notes: [
          "Recipes and cookbooks are cursor-paginated by createdAt/id for deterministic catalog walks.",
          "They are not repeatable snapshot guarantees, incremental updatedAt exports, or deletion-tombstone feeds in v1.",
          "Anonymous public responses expose Cache-Control: public, max-age=60, stale-while-revalidate=300; the API does not provide ETag or Last-Modified yet.",
          "Follow nextCursor until hasMore is false, and restart a full snapshot when you need to catch edits or removals.",
          "Owner-scoped incremental data is currently limited to shopping-list sync.",
        ],
        sample: [
          "snapshot_resource() {",
          "  path=\"$1\"",
          "  array_key=\"$2\"",
          "  out=\"$3\"",
          "  cursor=''",
          "  : > \"$out\"",
          "  while true; do",
          "    url=\"https://spoonjoy.app/api/v1/$path?limit=50\"",
          "    test -n \"$cursor\" && url=\"$url&cursor=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' \"$cursor\")\"",
          "    curl -fsS \"$url\" | tee page.json",
          "    jq -c \".data.$array_key[]\" page.json >> \"$out\"",
          "    test \"$(jq -r '.data.hasMore' page.json)\" = true || break",
          "    cursor=\"$(jq -r '.data.nextCursor' page.json)\"",
          "  done",
          "}",
          "",
          "snapshot_resource recipes recipes recipes.ndjson",
          "snapshot_resource cookbooks cookbooks cookbooks.ndjson",
          "# Restart full crawls periodically to catch public edits or removals.",
        ].join("\n"),
      },
    ],
    "x-current-capabilities": {
      available: [
        "public recipe and cookbook reads",
        "Authenticated recipe create, update, delete, fork, step editing, and import from URL, video URL, text, or JSON-LD",
        "public recipe spoon history plus authenticated recipe spoon create, update, and delete",
        "Owner-scoped recipe cover candidate management",
        "owner-scoped shopping-list read, sync, item writes, recipe adds, and clear actions",
        "Owner-scoped meal plan read, sync, entry changes, shopping-list adds, and calendar link",
        "Full account export: the same file as Download my data",
        "native account profile, profile-photo, notification-preference, APNs device, token, and OAuth app connection settings",
        "session-created and bearer-created API tokens",
        "OAuth/PKCE delegated access",
        "delegated agent/device approval links",
        "remote MCP endpoint",
        "cursor-paginated public recipe and cookbook lists",
      ],
      notYetAvailable: [
        "Recipe export endpoints beyond the current create, edit, delete, fork, import, step, spoon, and cover surfaces",
        "Private recipe-library endpoints",
        "Inventory or pantry stock APIs",
        "Canonical unit registry or density-based ingredient conversion",
        "webhooks, REST Hooks, SSE, and event subscriptions",
        "Arbitrary bulk shopping-list import or batch mutation endpoints",
      ],
    },
  };
}

type MutableOpenApiDocument = Record<string, any>;

const CONNECTOR_PATHS = new Set([
  "/api/v1/recipes",
  "/api/v1/recipes/import",
  "/api/v1/recipes/{id}",
  "/api/v1/cookbooks",
  "/api/v1/cookbooks/{id}",
  "/api/v1/cookbooks/{id}/recipes/{recipeId}",
  "/api/v1/shopping-list",
  "/api/v1/shopping-list/sync",
  "/api/v1/shopping-list/items",
  "/api/v1/shopping-list/items/{itemId}",
  "/api/v1/shopping-list/add-from-recipe",
  "/api/v1/shopping-list/clear-completed",
  "/api/v1/shopping-list/clear-all",
]);

const SDK_PATHS = new Set([
  "/oauth/register",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/revoke",
  "/api/tools/start_agent_connection",
  "/api/tools/poll_agent_connection",
  "/api/v1",
  "/api/v1/health",
  "/api/v1/search",
  "/api/v1/recipes",
  "/api/v1/recipes/import",
  "/api/v1/recipes/{id}",
  "/api/v1/recipes/{id}/spoons",
  "/api/v1/recipes/{id}/spoons/{spoonId}",
  "/api/v1/recipes/{id}/image",
  "/api/v1/recipes/{id}/covers",
  "/api/v1/recipes/{id}/covers/{coverId}",
  "/api/v1/recipes/{id}/covers/generate",
  "/api/v1/recipes/{id}/covers/regenerate",
  "/api/v1/recipes/{id}/covers/from-spoon/{spoonId}",
  "/api/v1/cookbooks",
  "/api/v1/cookbooks/{id}",
  "/api/v1/cookbooks/{id}/recipes/{recipeId}",
  "/api/v1/me",
  "/api/v1/me/export",
  "/api/v1/me/sync",
  "/api/v1/me/chefs",
  "/api/v1/me/photo",
  "/api/v1/me/notification-preferences",
  "/api/v1/me/connections",
  "/api/v1/me/connections/{connectionId}",
  "/api/v1/cooking-now",
  "/api/v1/reports",
  "/api/v1/blocks",
  "/api/v1/blocks/{chefId}",
  "/api/v1/shopping-list",
  "/api/v1/shopping-list/sync",
  "/api/v1/shopping-list/items",
  "/api/v1/shopping-list/items/{itemId}",
  "/api/v1/shopping-list/add-from-recipe",
  "/api/v1/shopping-list/clear-completed",
  "/api/v1/shopping-list/clear-all",
  "/api/v1/plan",
  "/api/v1/plan/sync",
  "/api/v1/plan/entries",
  "/api/v1/plan/entries/{entryId}",
  "/api/v1/plan/shopping-list",
  "/api/v1/plan/calendar-feed",
  "/api/v1/tokens",
  "/api/v1/tokens/{credentialId}",
]);

function visitOpenApiNode(value: unknown, visitor: (node: Record<string, any>) => void) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) visitOpenApiNode(item, visitor);
    return;
  }
  const node = value as Record<string, any>;
  visitor(node);
  for (const child of Object.values(node)) visitOpenApiNode(child, visitor);
}

function collectSchemaRefs(value: unknown, refs = new Set<string>()): Set<string> {
  visitOpenApiNode(value, (node) => {
    if (typeof node.$ref === "string" && node.$ref.startsWith("#/components/schemas/")) {
      refs.add(node.$ref.slice("#/components/schemas/".length));
    }
  });
  return refs;
}

function normalizeSchemaForOpenApi30(value: unknown) {
  visitOpenApiNode(value, (node) => {
    if (Object.prototype.hasOwnProperty.call(node, "const")) {
      node.enum = [node.const];
      delete node.const;
    }
    if (typeof node.exclusiveMinimum === "number") {
      node.minimum = node.exclusiveMinimum;
      node.exclusiveMinimum = true;
    }
    if (Array.isArray(node.oneOf) && node.oneOf.length === 2) {
      const nullIndex = node.oneOf.findIndex((item: unknown) => (
        Boolean(item) && typeof item === "object" && (item as { type?: unknown }).type === "null"
      ));
      /* istanbul ignore else -- @preserve current generated schemas only use nullable oneOf pairs that contain null. */
      if (nullIndex >= 0) {
        /* istanbul ignore next -- @preserve current connector nullable oneOf schemas put the null schema after the non-null schema. */
        const nonNull = node.oneOf[nullIndex === 0 ? 1 : 0];
        delete node.oneOf;
        /* istanbul ignore else -- @preserve current connector schemas express nullable refs; inline schemas are a defensive future fallback. */
        if (nonNull && typeof nonNull === "object" && "$ref" in nonNull) {
          node.allOf = [nonNull];
          node.nullable = true;
        } else {
          // Defensive conversion for future inline nullable oneOf schemas; current connector schemas use nullable refs or type arrays.
          /* istanbul ignore next -- @preserve defensive future inline nullable oneOf conversion */
          Object.assign(node, nonNull, { nullable: true });
        }
      }
    }
    if (Array.isArray(node.type) && node.type.includes("null")) {
      const nonNullTypes = node.type.filter((type: unknown) => type !== "null");
      node.nullable = true;
      /* istanbul ignore next -- @preserve current generated nullable type arrays collapse to one non-null type. */
      node.type = nonNullTypes.length === 1 ? nonNullTypes[0] : nonNullTypes;
    }
  });
}

function stripCookieAuthFromConnectorPaths(paths: MutableOpenApiDocument) {
  visitOpenApiNode(paths, (node) => {
    if (!Array.isArray(node.security)) return;
    node.security = node.security.filter((entry: unknown) => (
      !entry || typeof entry !== "object" || !Object.prototype.hasOwnProperty.call(entry, "cookieAuth")
    ));
  });
}

function stripCredentialMode(paths: MutableOpenApiDocument, mode: string) {
  visitOpenApiNode(paths, (node) => {
    if (Array.isArray(node["x-credential-modes"])) {
      node["x-credential-modes"] = node["x-credential-modes"].filter((entry: unknown) => entry !== mode);
    }
  });
}

function preferOAuthForConnectorPaths(paths: MutableOpenApiDocument) {
  visitOpenApiNode(paths, (node) => {
    if (!Array.isArray(node.security)) return;
    const oauth = node.security.filter((entry: unknown) => (
      entry && typeof entry === "object" && Object.prototype.hasOwnProperty.call(entry, "oauth2")
    ));
    const anonymous = node.security.filter((entry: unknown) => (
      entry && typeof entry === "object" && Object.keys(entry as Record<string, unknown>).length === 0
    ));
    const bearer = node.security.filter((entry: unknown) => (
      entry && typeof entry === "object" && Object.prototype.hasOwnProperty.call(entry, "bearerAuth")
    ));
    node.security = [...anonymous, ...oauth, ...bearer];
  });
}

function annotateConnectorOperations(paths: MutableOpenApiDocument) {
  const annotations: Record<string, Record<string, Record<string, unknown>>> = {
    "/api/v1/recipes": {
      get: {
        "x-connector-role": "search",
        "x-display-name": "Search public recipes",
        "x-item-path": "$.data.recipes",
        "x-cursor-path": "$.data.nextCursor",
      },
    },
    "/api/v1/cookbooks": {
      get: {
        "x-connector-role": "search",
        "x-display-name": "Search public cookbooks",
        "x-item-path": "$.data.cookbooks",
        "x-cursor-path": "$.data.nextCursor",
      },
      post: {
        "x-connector-role": "action",
        "x-display-name": "Create cookbook",
      },
    },
    "/api/v1/cookbooks/{id}": {
      patch: {
        "x-connector-role": "action",
        "x-display-name": "Rename cookbook",
      },
      delete: {
        "x-connector-role": "action",
        "x-display-name": "Delete cookbook",
      },
    },
    "/api/v1/cookbooks/{id}/recipes/{recipeId}": {
      post: {
        "x-connector-role": "action",
        "x-display-name": "Add recipe to cookbook",
      },
      delete: {
        "x-connector-role": "action",
        "x-display-name": "Remove recipe from cookbook",
      },
    },
    "/api/v1/shopping-list/sync": {
      get: {
        "x-connector-role": "pollingTrigger",
        "x-display-name": "New, updated, or removed shopping-list item",
        "x-item-path": "$.data.items",
        "x-cursor-path": "$.data.nextCursor",
        "x-dedupe-id": "id:updatedAt",
        "x-dedupe-fields": ["id", "updatedAt"],
        "x-updated-at": "updatedAt",
        "x-tombstone-field": "deletedAt",
        "x-removal-when": "deletedAt is not null",
      },
    },
    "/api/v1/shopping-list/items": {
      post: {
        "x-connector-role": "action",
        "x-display-name": "Add shopping-list item",
      },
    },
    "/api/v1/shopping-list/items/{itemId}": {
      patch: {
        "x-connector-role": "action",
        "x-display-name": "Set shopping-list item checked",
      },
      delete: {
        "x-connector-role": "action",
        "x-display-name": "Remove shopping-list item",
      },
    },
    "/api/v1/shopping-list/add-from-recipe": {
      post: {
        "x-connector-role": "action",
        "x-display-name": "Add recipe ingredients to shopping list",
      },
    },
    "/api/v1/shopping-list/clear-completed": {
      post: {
        "x-connector-role": "action",
        "x-display-name": "Clear completed shopping-list items",
      },
    },
    "/api/v1/shopping-list/clear-all": {
      post: {
        "x-connector-role": "action",
        "x-display-name": "Clear all shopping-list items",
      },
    },
  };
  for (const [path, methods] of Object.entries(annotations)) {
    for (const [method, annotation] of Object.entries(methods)) {
      Object.assign(paths[path][method], annotation);
    }
  }
}

function stripCookieAuth(document: MutableOpenApiDocument) {
  delete document.components?.securitySchemes?.cookieAuth;
  stripCookieAuthFromConnectorPaths(document.paths);
  stripCredentialMode(document.paths, "session");
}

function stripDeleteRequestBodies(paths: MutableOpenApiDocument) {
  visitOpenApiNode(paths, (node) => {
    if (node.delete && typeof node.delete === "object") {
      delete node.delete.requestBody;
    }
  });
}

function sdkSchemasFor(document: MutableOpenApiDocument, paths: MutableOpenApiDocument) {
  return connectorSchemasFor(document, paths);
}

function connectorSchemasFor(document: MutableOpenApiDocument, paths: MutableOpenApiDocument) {
  const sourceSchemas = document.components.schemas;
  const needed = collectSchemaRefs(paths);
  const included = new Set<string>();
  const result: Record<string, unknown> = {};

  for (const name of needed) {
    const queue = [name];
    while (queue.length > 0) {
      const current = queue.pop()!;
      if (included.has(current) || !sourceSchemas[current]) continue;
      included.add(current);
      result[current] = sourceSchemas[current];
      for (const refName of collectSchemaRefs(sourceSchemas[current])) {
        queue.push(refName);
      }
    }
  }

  return result;
}

export function buildApiV1ConnectorOpenApiDocument(options: BuildOpenApiOptions = {}) {
  const full = JSON.parse(JSON.stringify(buildApiV1OpenApiDocument(options))) as MutableOpenApiDocument;
  const serverUrl = full.servers[0].url;
  const paths = Object.fromEntries(
    Object.entries(full.paths).filter(([path]) => CONNECTOR_PATHS.has(path)),
  );
  stripCookieAuthFromConnectorPaths(paths);
  stripCredentialMode(paths, "session");
  preferOAuthForConnectorPaths(paths);
  stripDeleteRequestBodies(paths);
  annotateConnectorOperations(paths);
  const schemas = connectorSchemasFor(full, paths);
  const document: MutableOpenApiDocument = {
    openapi: "3.0.3",
    info: {
      title: "Spoonjoy API v1 Connector Profile",
      version: full.info.version,
      description: "REST-only Spoonjoy API profile for no-code connector imports. OAuth authorize, MCP JSON-RPC, and delegated approval helper operations are intentionally omitted.",
    },
    servers: full.servers,
    security: [],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: full.components.securitySchemes.bearerAuth,
        oauth2: full.components.securitySchemes.oauth2,
      },
      schemas,
    },
    "x-connector-profile": {
      source: "/api/v1/openapi.json",
      docsUrl: absoluteApiUrl(serverUrl, "/api"),
      playgroundUrl: absoluteApiUrl(serverUrl, "/api/playground"),
      oauth: {
        registrationUrl: absoluteApiUrl(serverUrl, "/oauth/register"),
        authorizationUrl: absoluteApiUrl(serverUrl, "/oauth/authorize"),
        tokenUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
        revokeUrl: absoluteApiUrl(serverUrl, "/oauth/revoke"),
        refreshUrl: absoluteApiUrl(serverUrl, "/oauth/token"),
        pkce: true,
        tokenEndpointAuthMethod: "none",
        "x-pkce": true,
        "x-token-endpoint-auth-method": "none",
      },
      triggers: [
        {
          id: "shopping-list-sync",
          path: "/api/v1/shopping-list/sync",
          polling: true,
          eventName: "new_updated_or_removed_shopping_list_item",
          tombstoneField: "deletedAt",
          removalWhen: "deletedAt is not null",
          sortForNoCode: "Return rows to Zapier/Make newest-first by updatedAt after receiving Spoonjoy's cursor-ordered response.",
          cursorRule: "Persist data.nextCursor only after the trigger run succeeds.",
        },
      ],
      unavailable: [
        "webhooks, REST Hooks, SSE, and event subscriptions",
        "public recipe/cookbook updatedAt export feeds and public deletion tombstones",
        "recipe write/import/export endpoints",
      ],
    },
  };
  normalizeSchemaForOpenApi30(document);
  return document;
}

export function buildApiV1SdkOpenApiDocument(options: BuildOpenApiOptions = {}) {
  const full = JSON.parse(JSON.stringify(buildApiV1OpenApiDocument(options))) as MutableOpenApiDocument;
  const serverUrl = full.servers[0].url;
  const paths = Object.fromEntries(
    Object.entries(full.paths).filter(([path]) => SDK_PATHS.has(path)),
  );
  full.paths = paths;
  stripCookieAuth(full);
  full.info = {
    title: "Spoonjoy API v1 SDK Profile",
    version: full.info.version,
    description: "Generated-SDK profile for Spoonjoy REST v1 resources, OAuth/PKCE URL construction and token exchange, delegated approval bootstrap helpers, and bearer-token lifecycle operations. MCP JSON-RPC, connector-only annotations, same-origin cookie auth, and raw spec endpoints are intentionally omitted.",
  };
  full.paths = paths;
  full.components.schemas = sdkSchemasFor(full, paths);
  full.components.schemas.SdkOpenApiDocument = schemas.SdkOpenApiDocument;
  full["x-sdk-profile"] = {
    source: "/api/v1/openapi.json",
    docsUrl: absoluteApiUrl(serverUrl, "/api"),
    playgroundUrl: absoluteApiUrl(serverUrl, "/api/playground"),
    auth: "Use bearerAuth for API v1 calls. OAuth register/authorize/token/revoke are included for PKCE linking; delegated approval helpers are included for CLIs and no-callback devices; same-origin session cookies are intentionally omitted from this profile.",
    omitted: [
      "MCP JSON-RPC endpoint",
      "raw OpenAPI document endpoints",
      "same-origin cookieAuth",
    ],
  };
  delete full["x-auth-flows"];
  delete full["x-client-scenarios"];
  delete full["x-current-capabilities"];
  delete full["x-oauth-scope-map"];
  return full;
}
