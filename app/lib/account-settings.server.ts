import type { AppLoadContext } from "react-router";
import { data, redirect } from "react-router";
import { getCloudflareEnv, getRequestDb } from "~/lib/route-platform.server";
import { requestD1 } from "~/lib/d1-read.server";
import { readAccountSettingsFromD1, readAccountSettingsWithPrisma, type AccountSettingsReads } from "~/lib/account-settings-reads.server";
import { createUserSessionCookie, destroyUserSession, getSessionAuthenticatedAt, getSessionIdentity, getSessionSignIn, getUserId, requireUserId } from "~/lib/session.server";
import { ApiAuthError, createApiCredentialForPrincipal, resolvePersonalTokenExpiry } from "~/lib/api-auth.server";
import { isRecentSignIn, verifyAccountOwnerProof } from "~/lib/account-reauthentication.server";
import { AccountDeletionError, deleteAccount } from "~/lib/account-deletion.server";
import { enforceAuthRateLimit } from "~/lib/rate-limit.server";
import { unlinkOAuthAccount } from "~/lib/oauth-user.server";
import { hashPassword, verifyStoredPassword } from "~/lib/auth.server";
import { removeUserPasskey, renameUserPasskey } from "~/lib/webauthn-route.server";
import {
  hasUploadedImageFile,
  imageUploadFormDataWithinLimit,
  storeImage,
  validateImageFileForStorage,
} from "~/lib/image-storage.server";
import { resolvePostHogServerConfig } from "~/lib/analytics-server";
import { PROFILE_IMAGE_TYPES } from "~/lib/recipe-image";
import { safeOAuthClientDisplayName } from "~/lib/oauth-client-metadata";
import { normalizeUsername, usernameFormatError } from "~/lib/username";
import { isValidEmail, normalizeEmail } from "~/lib/email";
import { saveAccountIdentity } from "~/lib/account-identity.server";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import { rememberPasswordChanged } from "~/lib/password-changed-notice.server";
import { changePasswordKeepingConnections, revokeAllAccountAccess } from "~/lib/account-revocation.server";
import { endPasswordResetLinksAfterPasswordChange } from "~/lib/password-reset.server";
import {
  D1_WRITE_UNAVAILABLE_CODE,
  D1_WRITE_UNAVAILABLE_MESSAGE,
  d1UnavailableHeaders,
  d1UnavailablePageError,
  formWriteToken,
  idForWriteToken,
  isD1Unavailable,
  retryD1Write,
} from "~/lib/d1-write-retry.server";
import {
  oauthAccessConnectionOwnership,
  OAUTH_CONNECTION_KEY_BATCH_SIZE,
  oauthRefreshConnectionOwnership,
  promoteLegacyOAuthIssuerForUser,
  promoteLegacyOAuthIssuerForUserOnD1,
  revokeConnectorGrantsByConnectionKeys,
  validateConnectorGrantConnectionKeys,
} from "~/lib/oauth-server.server";
import { parseRecipeVisibility } from "~/domains/kitchen";
import { saveNewRecipeVisibility } from "~/domains/kitchen/index.server";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  setProfilePhoto,
  type NotificationPreferenceFlags,
  type ProfilePhotoStorage,
} from "~/domains/households-and-identity";


// Signing out everywhere keeps the ways the chef signs in. Say so, so a chef recovering from a
// compromise knows to check them for anything they did not add.
const KEPT_SIGN_INS_NOTE = "Your passkeys and linked Google, GitHub or Apple sign-ins still work; remove any you don't recognise below.";

export interface AccountSettingsLoaderData {
  user: {
    id: string;
    email: string;
    username: string;
    hasPassword: boolean;
    photoUrl: string | null;
    oauthAccounts: Array<{
      provider: string;
      providerUsername: string;
    }>;
    passkeys: Array<{
      id: string;
      name: string | null;
      transports: string | null;
      createdAt: string | null;
    }>;
    apiCredentials?: Array<{
      id: string;
      name: string;
      tokenPrefix: string;
      scopes: string[];
      createdAt: string;
      lastUsedAt: string | null;
      expiresAt: string | null;
    }>;
    oauthConnections?: Array<{
      clientId: string;
      clientName: string | null;
      issuer: string;
      resource: string | null;
      scopes: string[];
      createdAt: string;
      refreshTokenCount: number;
      accessTokenCount: number;
      connectionKeys: string[];
    }>;
  };
  notifications: {
    pushSubscribed: boolean;
    preferences: NotificationPreferenceFlags;
  };
  oauthError?: string;
}

// The forms whose results the page needs to tell apart: a successful Save closes the user
// information form, a successful password change or set closes the password form, and a photo
// upload's error shows next to the photo instead of in the page banner.
// A failed account deletion shows its error inside the deletion form.
export type AccountSettingsFormIntent =
  | "updateUserInfo"
  | "changePassword"
  | "setPassword"
  | "removePassword"
  | "uploadPhoto"
  | "setRecipeVisibilityDefault"
  | "createApiToken"
  | "deleteAccount";

/** Where "Sign in again" sends a passwordless chef, so they come back to finish deleting. */
export const DELETE_ACCOUNT_REAUTH_REDIRECT = "/login?redirectTo=%2Faccount%2Fsettings%23delete-account";

/** Where "Sign in again" sends a passwordless chef, so they come back to finish changing their email. */
export const EMAIL_CHANGE_REAUTH_REDIRECT = "/login?redirectTo=%2Faccount%2Fsettings%23user-info";

/** Where "Sign in again" sends a chef who can't remove their password yet, so they come back to it. */
export const REMOVE_PASSWORD_REAUTH_REDIRECT = "/login?redirectTo=%2Faccount%2Fsettings%23password";

/** What a chef sees when they leave the current password blank and their sign-in is too old to remove it. */
export const REMOVE_PASSWORD_RECENT_SIGN_IN_MESSAGE =
  "For your safety, enter your current password, or sign in again and then remove it within 10 minutes.";

/** What a passwordless chef sees when their sign-in is too old to change their email. */
export const EMAIL_CHANGE_RECENT_SIGN_IN_MESSAGE =
  "For your safety, sign in again, then change your email within 10 minutes.";

export interface AccountSettingsActionResult {
  success: boolean;
  intent?: AccountSettingsFormIntent;
  /** A password change sent again after it landed: this send changed and disconnected nothing. */
  alreadyChanged?: boolean;
  error?:
    | "email_taken"
    | "username_taken"
    | "validation_error"
    | "no_file"
    | "invalid_file_type"
    | "file_too_large"
    | "last_auth_method"
    | "provider_not_linked"
    | "invalid_provider"
    | "provider_already_linked"
    | "invalid_current_password"
    | "password_mismatch"
    | "password_too_short"
    | "password_required"
    | "current_password_required"
    | "no_password_set"
    | "same_password"
    | "password_already_set"
    | "no_password_to_remove"
    | "passkey_not_found"
    | "credential_not_found"
    | "oauth_connection_not_found"
    | "confirmation_mismatch"
    | "password_incorrect"
    | "recent_sign_in_required"
    | "apple_account_mismatch"
    | "rate_limited"
    | "invalid_visibility"
    | "signed_out"
    | typeof D1_WRITE_UNAVAILABLE_CODE;
  message?: string;
  fieldErrors?: {
    email?: string;
    username?: string;
    newPassword?: string;
    /** Why the current password did not prove an email change (updateUserInfo). */
    currentPassword?: string;
  };
  photoUrl?: string;
  /** A token made by `createApiToken`, shown once: only its hash is stored. */
  token?: { id: string; name: string; secret: string };
  /** The same token as the page lists it. */
  credential?: ApiCredentialRow;
  /** Whose account it opens. */
  viewerId?: string;
}

type ApiCredentialRow = NonNullable<AccountSettingsLoaderData["user"]["apiCredentials"]>[number];

/** A token as the settings page lists it, without its secret. */
function apiCredentialRow(credential: Pick<AccountSettingsReads["apiCredentials"][number], keyof ApiCredentialRow>): ApiCredentialRow {
  return {
    id: credential.id,
    name: credential.name,
    tokenPrefix: credential.tokenPrefix,
    scopes: credential.scopes.trim().split(/\s+/).filter(Boolean),
    createdAt: credential.createdAt.toISOString(),
    lastUsedAt: credential.lastUsedAt ? credential.lastUsedAt.toISOString() : null,
    expiresAt: credential.expiresAt ? credential.expiresAt.toISOString() : null,
  };
}

/**
 * What a token made on this page is for, in the cook's words, and what each one may do. A program
 * gets the personal-token default; a move to another Spoonjoy only reads the kitchen, for a week.
 */
// A program's token reads the kitchen and the account and changes only the shopping list: no account or token
// changes, so a 90-day token can't make itself a successor that outlives it.
export const API_TOKEN_PURPOSES = {
  program: {
    name: "Spoonjoy API token",
    scopes: "public:read recipes:read cookbooks:read shopping_list:read shopping_list:write account:read",
    expiresInDays: 90,
  },
  move: { name: "Moving my kitchen", scopes: "account:read kitchen:read", expiresInDays: 7 },
} as const;
export type ApiTokenPurpose = keyof typeof API_TOKEN_PURPOSES;

// Password changes and "Sign out everywhere" bump the user's session version,
// which revokes every existing browser session. Their result carries a fresh
// session cookie at the new version so this browser stays signed in.
export type AccountSettingsActionResponse =
  | AccountSettingsActionResult
  | ReturnType<typeof data<AccountSettingsActionResult>>;

interface AccountSettingsRouteArgs {
  request: Request;
  context: AppLoadContext;
}

const VALID_PROVIDERS = ["google", "github", "apple"] as const;
type ValidProvider = typeof VALID_PROVIDERS[number];

function isValidProvider(provider: string): provider is ValidProvider {
  return VALID_PROVIDERS.includes(provider as ValidProvider);
}

async function promoteThenReadWithPrisma(
  database: Awaited<ReturnType<typeof getRequestDb>>,
  userId: string,
  issuer: string,
) {
  await promoteLegacyOAuthIssuerForUser(database, userId, issuer);
  return readAccountSettingsWithPrisma(database, userId);
}

export async function loadAccountSettings({
  request,
  context,
}: AccountSettingsRouteArgs): Promise<AccountSettingsLoaderData> {
  const userId = await requireUserId(request, "/login", getCloudflareEnv(context));
  const url = new URL(request.url);
  const oauthError = url.searchParams.get("oauthError") ?? undefined;

  // On the Worker the page (legacy OAuth promotion, then reads) goes to D1 as one atomic
  // batch; Prisma is only the fallback where there is no binding.
  const d1 = requestD1(context);
  const issuer = resolveIssuerOrigin(request.url, getCloudflareEnv(context)?.SPOONJOY_BASE_URL);
  // The database briefly unavailable answers a retryable 503, not a 500.
  const reads = d1
    ? await readAccountSettingsFromD1(d1, userId, issuer).catch((error: unknown) => {
      throw d1UnavailablePageError(error) ?? error;
    })
    : await promoteThenReadWithPrisma(await getRequestDb(context), userId, issuer);
  const { user, passkeys, apiCredentials, activeRefreshTokens, oauthClients } = reads;

  /* istanbul ignore next -- @preserve user should exist if session is valid */
  if (!user) {
    throw new Response("User not found", { status: 404 });
  }

  const preferences: NotificationPreferenceFlags = reads.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES;
  const clientNames = new Map(
    oauthClients.map((client) => [
      client.id,
      client.clientName === null ? null : safeOAuthClientDisplayName(client.clientName),
    ]),
  );
  const accessCounts = new Map(
    reads.accessCredentialCounts.map((row) => [
      `${row.oauthClientId!}\u0000${row.oauthIssuer ?? ""}\u0000${row.oauthResource ?? ""}\u0000${row.oauthConnectionKey ?? ""}`,
      row.count,
    ]),
  );
  const oauthConnectionGroups = new Map<string, {
    clientId: string;
    clientName: string | null;
    issuer: string;
    resource: string | null;
    connectionKeys: Set<string>;
    tokens: typeof activeRefreshTokens;
  }>();
  for (const token of activeRefreshTokens) {
    if (!token.issuer) continue;
    const key = `${token.clientId}\u0000${token.issuer}\u0000${token.resource ?? ""}`;
    const connectionKey = token.connectionKey ?? token.id;
    const existing = oauthConnectionGroups.get(key);
    if (existing) {
      existing.connectionKeys.add(connectionKey);
      existing.tokens.push(token);
      continue;
    }
    oauthConnectionGroups.set(key, {
      clientId: token.clientId,
      clientName: clientNames.get(token.clientId) ?? null,
      issuer: token.issuer,
      resource: token.resource,
      connectionKeys: new Set([connectionKey]),
      tokens: [token],
    });
  }

  return {
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      hasPassword: user.hasPassword,
      photoUrl: user.photoUrl,
      oauthAccounts: user.OAuth,
      passkeys: passkeys.map((passkey) => ({
        id: passkey.id,
        name: passkey.name,
        transports: passkey.transports,
        createdAt: passkey.createdAt ? passkey.createdAt.toISOString() : null,
      })),
      apiCredentials: apiCredentials.map(apiCredentialRow),
      oauthConnections: Array.from(oauthConnectionGroups.values()).flatMap((connection) => {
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
            clientId: connection.clientId,
            clientName: connection.clientName,
            issuer: connection.issuer,
            resource: connection.resource,
            scopes: Array.from(scopes).sort(),
            createdAt: createdAt.toISOString(),
            refreshTokenCount: tokens.length,
            accessTokenCount,
            connectionKeys,
          };
        });
      }),
    },
    notifications: {
      pushSubscribed: reads.pushSubscriptionCount > 0,
      preferences,
    },
    oauthError,
  };
}

const PROFILE_PHOTO_TOO_LARGE_MESSAGE = "Photo must be less than 5MB";

export function profilePhotoStorage(context: AppLoadContext): ProfilePhotoStorage {
  const env = getCloudflareEnv(context);
  const ctx = context.cloudflare?.ctx;
  return {
    bucket: env?.PHOTOS,
    postHogConfig: env ? resolvePostHogServerConfig(env) : { enabled: false, reason: "missing-key" },
    waitUntil: ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : undefined,
  };
}

export async function handleAccountSettingsAction(args: AccountSettingsRouteArgs): Promise<AccountSettingsActionResponse> {
  try {
    return await handleAccountSettingsIntent(args);
  } catch (error) {
    // The database was briefly unavailable: say so on the page, which keeps what the chef typed,
    // instead of replacing it with a 500.
    if (!isD1Unavailable(error)) throw error;
    return data(
      { success: false, error: D1_WRITE_UNAVAILABLE_CODE, message: D1_WRITE_UNAVAILABLE_MESSAGE },
      { status: 503, headers: d1UnavailableHeaders() },
    );
  }
}

/**
 * Whether a signed-out visitor sent a password change that already landed. Changing the password ends the session it was
 * sent from, so when the answer, with its new session, is lost, the same form comes back signed out. It is told so only
 * for the account its old session names and only with that account's password, on log-in's limit, so it learns nothing
 * logging in wouldn't say, and it is not signed in.
 */
async function sentPasswordChangeAgain({ request, context }: AccountSettingsRouteArgs): Promise<boolean> {
  const env = getCloudflareEnv(context);
  const sentFrom = await getSessionIdentity(request, env);
  if (!sentFrom || (await getUserId(request, env))) return false;
  const form = await imageUploadFormDataWithinLimit(request);
  if (form?.get("intent") !== "changePassword") return false;
  if (!(await enforceAuthRateLimit(request, env?.AUTH_IP_RATE_LIMITER)).allowed) return false;
  const user = await (await getRequestDb(context)).user.findUnique({
    where: { id: sentFrom.userId },
    select: { hashedPassword: true, salt: true },
  });
  if (!user?.hashedPassword) return false;
  return verifyStoredPassword(String(form.get("newPassword")), { hashedPassword: user.hashedPassword, salt: user.salt });
}

async function handleAccountSettingsIntent({
  request,
  context,
}: AccountSettingsRouteArgs): Promise<AccountSettingsActionResponse> {
  if (await sentPasswordChangeAgain({ request, context })) {
    const { pathname, search } = new URL(request.url);
    const signIn = new URLSearchParams({ redirectTo: `${pathname}${search}` });
    const signedOut = await destroyUserSession(request, `/login?${signIn}`, getCloudflareEnv(context));
    signedOut.headers.append("Set-Cookie", await rememberPasswordChanged(getCloudflareEnv(context), request));
    throw signedOut;
  }
  const userId = await requireUserId(request, "/login", getCloudflareEnv(context));

  const database = await getRequestDb(context);
  const withSessionForVersion = async (result: AccountSettingsActionResult, sessionVersion: number) =>
    data(result, {
      headers: {
        // The same sign-in, so the cookie keeps its sign-in time and method.
        "Set-Cookie": await createUserSessionCookie(userId, getCloudflareEnv(context), request, {
          sessionVersion,
          ...(await getSessionSignIn(request, getCloudflareEnv(context))),
        }),
      },
    });
  // Legacy OAuth rows are promoted on every settings request. On D1 that is one atomic
  // batch; Prisma's D1 adapter would run its steps as separate, non-atomic queries.
  const issuerOrigin = resolveIssuerOrigin(request.url, getCloudflareEnv(context)?.SPOONJOY_BASE_URL);
  const d1 = requestD1(context);
  if (d1) {
    await promoteLegacyOAuthIssuerForUserOnD1(d1, userId, issuerOrigin);
  } else {
    await promoteLegacyOAuthIssuerForUser(database, userId, issuerOrigin);
  }

  // Every settings form posts here, and the profile photo is the only large field, so the body is
  // read through the image upload limit: an oversized upload is refused before it is buffered whole.
  const formData = await imageUploadFormDataWithinLimit(request);
  if (!formData) {
    return { success: false, intent: "uploadPhoto", error: "file_too_large", message: PROFILE_PHOTO_TOO_LARGE_MESSAGE };
  }
  const intent = formData.get("intent");

  if (intent === "updateUserInfo") {
    const email = normalizeEmail(formData.get("email"));
    const submittedUsername = normalizeUsername(formData.get("username"));

    // Validation
    const fieldErrors: { email?: string; username?: string } = {};

    if (!email) {
      fieldErrors.email = "Email is required";
    } else if (!isValidEmail(email)) {
      fieldErrors.email = "Please enter a valid email address";
    }

    if (!submittedUsername) {
      fieldErrors.username = "Username is required";
    }

    if (Object.keys(fieldErrors).length > 0) {
      return {
        success: false,
        intent: "updateUserInfo",
        error: "validation_error",
        fieldErrors,
      };
    }

    // Get current user to check if values actually changed
    const currentUser = await database.user.findUnique({
      where: { id: userId },
      select: { email: true, username: true },
    });

    /* istanbul ignore next -- @preserve user should exist if session is valid */
    if (!currentUser) {
      return {
        success: false,
        error: "validation_error",
        message: "User not found",
      };
    }

    // The username is unchanged when it matches the stored one after trimming both, so an older
    // username stored with surrounding spaces keeps its exact value. A changed username must follow
    // the username rule (an account whose older username predates it can still save its email).
    const usernameChanged = submittedUsername !== currentUser.username.trim();
    const username = usernameChanged ? submittedUsername : currentUser.username;
    if (usernameChanged) {
      const formatError = usernameFormatError(username);
      if (formatError) {
        return {
          success: false,
          intent: "updateUserInfo",
          error: "validation_error",
          fieldErrors: { username: formatError },
        };
      }
    }

    // Changing the email needs proof the owner is here right now (the password, or for an account
    // without one, a recent sign-in), the same proof account deletion asks for. Otherwise a stolen
    // session could move the account to the thief's address and then sign in with Google or GitHub
    // there (audit 2026-10-09, finding 2). A username-only save needs no proof.
    const emailChanged = email !== currentUser.email.toLowerCase();
    if (emailChanged) {
      const env = getCloudflareEnv(context);
      // A stolen session must not become a password-guessing oracle.
      const rateLimit = await enforceAuthRateLimit(request, env?.AUTH_IP_RATE_LIMITER);
      if (!rateLimit.allowed) {
        return {
          success: false,
          intent: "updateUserInfo",
          error: "rate_limited",
          fieldErrors: { currentPassword: "Too many attempts. Try again in a few minutes." },
        };
      }
      const proof = await verifyAccountOwnerProof(database, userId, {
        password: formData.get("currentPassword")?.toString() || null,
        sessionAuthenticatedAt: await getSessionAuthenticatedAt(request, env),
      });
      if (!proof.ok) {
        /* istanbul ignore if -- @preserve the account was read just above; this is a race guard. */
        if (proof.reason === "account_not_found") throw await destroyUserSession(request, "/login", env);
        return {
          success: false,
          intent: "updateUserInfo",
          error: proof.reason,
          // A passwordless account has no password field, so its error shows under the email.
          fieldErrors: proof.reason === "recent_sign_in_required"
            ? { email: EMAIL_CHANGE_RECENT_SIGN_IN_MESSAGE }
            : { currentPassword: proof.message },
        };
      }
    }

    // Checks that neither value belongs to another account (usernames regardless of case, and
    // not another account's ID) and saves both in one guarded write.
    const saved = await saveAccountIdentity(database, {
      userId,
      email,
      username,
      emailChanged,
      usernameChanged,
    });

    if (saved === "email_taken") {
      return {
        success: false,
        intent: "updateUserInfo",
        error: "email_taken",
        message: "This email is already in use by another account",
      };
    }

    if (saved === "username_taken") {
      return {
        success: false,
        intent: "updateUserInfo",
        error: "username_taken",
        message: "This username is already taken",
      };
    }

    return { success: true, intent: "updateUserInfo", message: "Account details saved." };
  }

  if (intent === "uploadPhoto") {
    const photo = formData.get("photo");

    if (!hasUploadedImageFile(photo)) {
      return {
        success: false,
        intent: "uploadPhoto",
        error: "no_file",
        message: "Please select a photo to upload",
      };
    }

    // Check the declared type, the size, and that the bytes really are that
    // image format (the client-declared type alone is not trusted).
    const imageError = await validateImageFileForStorage(photo, {
      allowedTypes: PROFILE_IMAGE_TYPES,
      messages: {
        invalidType: "Please upload an image file",
        fileTooLarge: PROFILE_PHOTO_TOO_LARGE_MESSAGE,
      },
    });

    if (imageError === "Please upload an image file") {
      return {
        success: false,
        intent: "uploadPhoto",
        error: "invalid_file_type",
        message: imageError,
      };
    }

    if (imageError === PROFILE_PHOTO_TOO_LARGE_MESSAGE) {
      return {
        success: false,
        intent: "uploadPhoto",
        error: "file_too_large",
        message: imageError,
      };
    }

    const storage = profilePhotoStorage(context);
    const photoUrl = await storeImage({
      bucket: storage.bucket,
      file: photo,
      namespace: `profiles/${userId}`,
    });
    await setProfilePhoto(database, storage, userId, photoUrl);

    return { success: true, intent: "uploadPhoto", photoUrl };
  }

  if (intent === "setRecipeVisibilityDefault") {
    // Who can see the cook's new recipes.
    const visibility = parseRecipeVisibility(formData.get("visibility"));
    if (!visibility) {
      return { success: false, intent: "setRecipeVisibilityDefault", error: "invalid_visibility", message: "Choose public, household or only me." };
    }
    await saveNewRecipeVisibility(database, userId, visibility);
    return { success: true, intent: "setRecipeVisibilityDefault" };
  }

  if (intent === "removePhoto") {
    await setProfilePhoto(database, profilePhotoStorage(context), userId, null);

    return { success: true };
  }

  if (intent === "unlinkOAuth") {
    const provider = formData.get("provider")?.toString();

    if (!provider || !isValidProvider(provider)) {
      return {
        success: false,
        error: "invalid_provider",
        message: "Invalid OAuth provider",
      };
    }

    const result = await unlinkOAuthAccount(database, userId, provider);

    // Map the error from oauth-user.server.ts to match test expectations
    if (!result.success) {
      if (result.error === "only_auth_method") {
        return {
          success: false,
          error: "last_auth_method",
          message: "Cannot unlink your last authentication method. Please add a password or another OAuth provider first.",
        };
      }
      return {
        success: false,
        error: result.error as AccountSettingsActionResult["error"],
        message: result.message,
      };
    }

    return {
      success: true,
      message: `${provider.charAt(0).toUpperCase() + provider.slice(1)} account unlinked successfully`,
    };
  }

  if (intent === "revokeApiCredential") {
    const credentialId = formData.get("credentialId")?.toString() || "";
    if (!credentialId) {
      return {
        success: false,
        error: "credential_not_found",
        message: "API credential not found",
      };
    }

    // The revocation time is chosen once, so a retry after a lost answer recognises its own
    // earlier try (the row revoked at exactly this time) instead of answering "already revoked".
    const revokedAt = new Date();
    const revokedByThisRequest = async () =>
      (await database.apiCredential.findFirst({ where: { id: credentialId, userId, revokedAt }, select: { id: true } })) ? true : null;
    const revoked = await retryD1Write({ scope: "api_credential.revoke", applied: revokedByThisRequest }, async () => {
      const { count } = await database.apiCredential.updateMany({
        where: { id: credentialId, userId, revokedAt: null },
        data: { revokedAt },
      });
      return count === 1 || (await revokedByThisRequest()) === true;
    });

    if (!revoked) {
      return {
        success: false,
        error: "credential_not_found",
        message: "API credential not found or already revoked",
      };
    }

    return {
      success: true,
      message: "API credential revoked",
    };
  }

  if (intent === "createApiToken") {
    const purposeValue = formData.get("purpose")?.toString();
    // Anything but a program's token is the narrowest one, the page's own default.
    const purpose: ApiTokenPurpose = purposeValue === "program" ? "program" : "move";
    const made = API_TOKEN_PURPOSES[purpose];
    const name = (formData.get("name")?.toString().trim() || made.name).slice(0, 100);
    const identity = await getSessionIdentity(request, getCloudflareEnv(context));
    /* istanbul ignore if -- @preserve requireUserId read this same cookie a moment ago. */
    if (!identity) throw new Error("The session that requireUserId accepted has no identity");
    const sent = formWriteToken(formData.get("token"));
    const id = sent ? await idForWriteToken("api-token", userId, sent) : undefined;
    try {
      // Fenced on this session's version, like the API's own token call: sign out everywhere wins.
      const created = await createApiCredentialForPrincipal(
        database,
        { id: userId, sessionVersion: identity.sessionVersion },
        name,
        { scopes: made.scopes, expiresAt: resolvePersonalTokenExpiry(made.expiresInDays), d1, id },
      );
      // The answer carries the secret, so no cache and no back-and-forward history keeps it.
      return data<AccountSettingsActionResult>(
        {
          success: true,
          intent,
          message: `${created.credential.name} is ready. Copy it now: Spoonjoy won't show it again.`,
          token: { id: created.credential.id, name: created.credential.name, secret: created.token },
          credential: apiCredentialRow(created.credential),
          viewerId: userId,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      if (!(error instanceof ApiAuthError)) throw error;
      return { success: false, intent, error: "signed_out", message: error.message };
    }
  }

  if (intent === "disconnectOAuthClient") {
    const clientId = formData.get("clientId")?.toString() || "";
    const issuer = formData.get("issuer")?.toString() || "";
    const resourceValue = formData.get("resource")?.toString() || "";
    const resource = resourceValue || null;
    const submittedConnectionKeys = formData.getAll("connectionKey").map((value) => value.toString());
    const connectionKeys = [...new Set(submittedConnectionKeys)];
    if (
      !clientId ||
      !issuer ||
      connectionKeys.length === 0 ||
      connectionKeys.length > OAUTH_CONNECTION_KEY_BATCH_SIZE ||
      connectionKeys.some((key) => !/^[A-Za-z0-9_-]{1,128}$/.test(key))
    ) {
      return {
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found",
      };
    }

    const ownership = oauthRefreshConnectionOwnership(connectionKeys);
    const now = new Date();
    await validateConnectorGrantConnectionKeys(database, {
      userId,
      clientId,
      issuer,
      resource,
      connectionKeys,
    });
    // Both sweeps set fixed values and their counts are not used, so each simply runs again.
    await retryD1Write({ scope: "oauth.disconnect_refresh" }, () => database.oAuthRefreshToken.updateMany({
      where: { userId, clientId, issuer, resource, revokedAt: null, ...ownership },
      data: { revokedAt: now },
    }));
    const cleanupCutoff = (await database.oAuthRefreshToken.findFirst({
      where: { userId, clientId, issuer, resource, revokedAt: { not: null }, ...ownership },
      orderBy: { revokedAt: "desc" },
      select: { revokedAt: true },
    }))?.revokedAt;
    if (!cleanupCutoff) {
      return {
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found or already disconnected",
      };
    }
    await retryD1Write({ scope: "oauth.disconnect_access" }, () => database.apiCredential.updateMany({
      where: {
        userId,
        oauthClientId: clientId,
        oauthIssuer: issuer,
        oauthResource: resource,
        revokedAt: null,
        ...oauthAccessConnectionOwnership(connectionKeys, cleanupCutoff),
      },
      data: { revokedAt: now },
    }));
    await revokeConnectorGrantsByConnectionKeys(database, {
      userId,
      clientId,
      issuer,
      resource,
      connectionKeys,
      now,
    });

    return {
      success: true,
      message: "OAuth connection disconnected",
    };
  }

  if (intent === "linkOAuth") {
    const provider = formData.get("provider")?.toString();

    if (!provider || !isValidProvider(provider)) {
      return {
        success: false,
        error: "invalid_provider",
        message: "Invalid OAuth provider",
      };
    }

    // Check if provider is already linked
    const existingOAuth = await database.oAuth.findUnique({
      where: {
        userId_provider: {
          userId,
          provider,
        },
      },
    });

    if (existingOAuth) {
      return {
        success: false,
        error: "provider_already_linked",
        message: `Your ${provider.charAt(0).toUpperCase() + provider.slice(1)} account is already linked.`,
      };
    }

    // Redirect to OAuth initiation endpoint with linking flag
    throw redirect(`/auth/${provider}?linking=true`);
  }

  if (intent === "changePassword") {
    const currentPassword = formData.get("currentPassword")?.toString() || "";
    const newPassword = formData.get("newPassword")?.toString() || "";
    const confirmPassword = formData.get("confirmPassword")?.toString() || "";

    const user = await database.user.findUnique({
      where: { id: userId },
      select: { hashedPassword: true, salt: true },
    });

    if (!user?.hashedPassword) {
      return {
        success: false,
        error: "no_password_set",
        message: "You don't have a password set. Please set a password instead.",
      };
    }

    if (!currentPassword) {
      return {
        success: false,
        error: "current_password_required",
        message: "Please enter your current password",
      };
    }

    if (!newPassword) {
      return {
        success: false,
        error: "password_required",
        message: "Please enter a new password",
      };
    }

    if (newPassword.length < 8) {
      return {
        success: false,
        error: "password_too_short",
        message: "Password must be at least 8 characters",
        fieldErrors: {
          newPassword: "Password must be at least 8 characters",
        },
      };
    }

    if (newPassword !== confirmPassword) {
      return {
        success: false,
        error: "password_mismatch",
        message: "Passwords do not match",
      };
    }

    // Verify current password
    const isValid = await verifyStoredPassword(currentPassword, { hashedPassword: user.hashedPassword, salt: user.salt });
    if (!isValid) {
      // The same form sent again after its answer was lost: the new password is the account's already.
      if (await verifyStoredPassword(newPassword, { hashedPassword: user.hashedPassword, salt: user.salt })) {
        return { success: true, intent: "changePassword", message: "Your password was already changed to this one.", alreadyChanged: true };
      }
      return {
        success: false,
        error: "invalid_current_password",
        message: "Your current password is incorrect",
      };
    }

    const isSamePassword = await verifyStoredPassword(newPassword, { hashedPassword: user.hashedPassword, salt: user.salt });
    if (isSamePassword) {
      return {
        success: false,
        error: "same_password",
        message: "New password must be different from your current password",
      };
    }

    // A password change is usually account recovery, so by default it also disconnects every
    // app, agent and API token. The form can opt out: it marks that it offers the choice, and an
    // unticked box then sends no `revokeConnections` value. A request without the marker (an old
    // cached form, a script) revokes.
    const offersChoice = formData.has("connectionsChoice");
    const revokeConnections = !offersChoice || formData.has("revokeConnections");
    const { hashedPassword, salt } = await hashPassword(newPassword);
    // The password write, the session-version bump (which signs out every other browser) and,
    // when chosen, the bearer revocation apply together or not at all.
    const sessionVersion = revokeConnections
      ? (await revokeAllAccountAccess(database, userId, {
        d1: requestD1(context),
        password: { hashedPassword, salt },
      })).sessionVersion
      : await changePasswordKeepingConnections(database, userId, { hashedPassword, salt });
    // A password change ends any reset link still in the inbox.
    await endPasswordResetLinksAfterPasswordChange(database, userId, getCloudflareEnv(context));

    return withSessionForVersion({
      success: true,
      intent: "changePassword",
      message: revokeConnections
        ? `Your password has been changed. Other browsers have been signed out, and apps, agents and API tokens have been disconnected. ${KEPT_SIGN_INS_NOTE}`
        : "Your password has been changed successfully. Other browsers signed in to your account have been signed out.",
    }, sessionVersion);
  }

  if (intent === "signOutEverywhere") {
    // Everywhere includes bearer credentials: the iPhone app, connected agents, OAuth apps and
    // personal API tokens. Otherwise a stolen token outlives the sign-out meant to stop it. The
    // session-version bump and the revocation apply together or not at all.
    const { sessionVersion } = await revokeAllAccountAccess(database, userId, { d1: requestD1(context) });

    return withSessionForVersion({
      success: true,
      message: `You've been signed out everywhere else, and apps, agents and API tokens have been disconnected. You're still signed in here. ${KEPT_SIGN_INS_NOTE}`,
    }, sessionVersion);
  }

  if (intent === "deleteAccount") {
    return handleDeleteAccount({ request, context, formData, userId, database });
  }

  if (intent === "reauthenticate") {
    // Sign out, then back in: the new session's sign-in time lets a passwordless chef delete the
    // account or change its email, and the sign-in returns them to the form they came from.
    const reauthFor = formData.get("for");
    const redirectTo = reauthFor === "email"
      ? EMAIL_CHANGE_REAUTH_REDIRECT
      : reauthFor === "password" ? REMOVE_PASSWORD_REAUTH_REDIRECT : DELETE_ACCOUNT_REAUTH_REDIRECT;
    throw await destroyUserSession(request, redirectTo, getCloudflareEnv(context));
  }

  if (intent === "setPassword") {
    const newPassword = formData.get("newPassword")?.toString() || "";
    const confirmPassword = formData.get("confirmPassword")?.toString() || "";

    const user = await database.user.findUnique({
      where: { id: userId },
      select: { hashedPassword: true },
    });

    if (user?.hashedPassword) {
      return {
        success: false,
        error: "password_already_set",
        message: "You already have a password set. Use change password instead.",
      };
    }

    if (!newPassword) {
      return {
        success: false,
        error: "password_required",
        message: "Please enter a password",
      };
    }

    if (newPassword.length < 8) {
      return {
        success: false,
        error: "password_too_short",
        message: "Password must be at least 8 characters",
        fieldErrors: {
          newPassword: "Password must be at least 8 characters",
        },
      };
    }

    if (newPassword !== confirmPassword) {
      return {
        success: false,
        error: "password_mismatch",
        message: "Passwords do not match",
      };
    }

    const { hashedPassword, salt } = await hashPassword(newPassword);
    await retryD1Write({ scope: "account.set_password" }, () => database.user.update({
      where: { id: userId },
      data: { hashedPassword, salt },
    }));
    await endPasswordResetLinksAfterPasswordChange(database, userId, getCloudflareEnv(context));

    return {
      success: true,
      intent: "setPassword",
      message: "Your password has been set successfully",
    };
  }

  if (intent === "removePassword") {
    const currentPassword = formData.get("currentPassword")?.toString() || "";
    const failure = (error: AccountSettingsActionResult["error"], message: string): AccountSettingsActionResult => ({
      success: false,
      intent: "removePassword",
      error,
      message,
    });

    const user = await database.user.findUnique({
      where: { id: userId },
      select: {
        hashedPassword: true,
        salt: true,
        _count: {
          select: { OAuth: true, credentials: true },
        },
      },
    });

    if (!user?.hashedPassword) {
      return failure("no_password_to_remove", "You don't have a password to remove");
    }

    // Check if the password is the only auth method. A linked OAuth account or
    // an enrolled passkey both count as a remaining way to log in.
    if (user._count.OAuth === 0 && user._count.credentials === 0) {
      return failure("last_auth_method", "Cannot remove password. You must have at least one way to log in.");
    }

    // Removing the password, then setting a new one, takes over password sign-in, so it needs proof
    // the owner is here right now (issue #683): the current password, or, for a chef who has
    // forgotten it, a sign-in within the last 10 minutes (the same window account deletion uses).
    // Every sign-in (password, passkey, Google, GitHub, Apple) stamps the session's sign-in time.
    if (currentPassword) {
      // A stolen session must not become a password-guessing oracle.
      const rateLimit = await enforceAuthRateLimit(request, getCloudflareEnv(context)?.AUTH_IP_RATE_LIMITER);
      if (!rateLimit.allowed) return failure("rate_limited", "Too many attempts. Try again in a few minutes.");
      const isValid = await verifyStoredPassword(currentPassword, { hashedPassword: user.hashedPassword, salt: user.salt });
      if (!isValid) {
        return failure("invalid_current_password", "Your current password is incorrect");
      }
    } else if (!isRecentSignIn(await getSessionAuthenticatedAt(request, getCloudflareEnv(context)))) {
      return failure("recent_sign_in_required", REMOVE_PASSWORD_RECENT_SIGN_IN_MESSAGE);
    }

    await retryD1Write({ scope: "account.remove_password" }, () => database.user.update({
      where: { id: userId },
      data: { hashedPassword: null, salt: null },
    }));
    await endPasswordResetLinksAfterPasswordChange(database, userId, getCloudflareEnv(context));

    return {
      success: true,
      intent: "removePassword",
      message: "Your password has been removed successfully",
    };
  }

  if (intent === "removePasskey") {
    const credentialId = formData.get("credentialId")?.toString() || "";

    if (!credentialId) {
      return {
        success: false,
        error: "validation_error",
        message: "Missing passkey identifier",
      };
    }

    // Don't let the user delete their last remaining way to sign in. A passkey
    // counts as an auth method, so removal is allowed only when the user keeps a
    // password, a linked OAuth account, or at least one other passkey.
    const user = await database.user.findUnique({
      where: { id: userId },
      select: {
        hashedPassword: true,
        _count: { select: { OAuth: true, credentials: true } },
      },
    });

    /* istanbul ignore next -- @preserve user should exist if session is valid */
    if (!user) {
      return {
        success: false,
        error: "validation_error",
        message: "User not found",
      };
    }

    const hasOtherAuthMethod =
      user.hashedPassword !== null ||
      user._count.OAuth > 0 ||
      user._count.credentials > 1;

    if (!hasOtherAuthMethod) {
      return {
        success: false,
        error: "last_auth_method",
        message: "Cannot remove your last passkey. You must have at least one way to log in.",
      };
    }

    const { removed } = await removeUserPasskey(database, userId, credentialId);
    if (!removed) {
      return {
        success: false,
        error: "passkey_not_found",
        message: "That passkey isn't on this account any more",
      };
    }

    return {
      success: true,
      message: "Passkey removed successfully",
    };
  }

  if (intent === "renamePasskey") {
    const credentialId = formData.get("credentialId")?.toString() || "";
    const name = formData.get("name")?.toString() || "";

    if (!credentialId) {
      return {
        success: false,
        error: "validation_error",
        message: "Missing passkey identifier",
      };
    }

    const { renamed } = await renameUserPasskey(database, userId, credentialId, name);
    if (!renamed) {
      return {
        success: false,
        error: "passkey_not_found",
        message: "That passkey isn't on this account any more",
      };
    }

    return {
      success: true,
      message: "Passkey renamed successfully",
    };
  }

  return { success: false };
}

interface DeleteAccountArgs extends AccountSettingsRouteArgs {
  formData: FormData;
  userId: string;
  database: Awaited<ReturnType<typeof getRequestDb>>;
}

// Deleting the account needs the username typed back plus proof the chef is the owner right now:
// the password, or for an account without one, a sign-in in the last few minutes. See
// docs/account-deletion.md for what happens to the data.
async function handleDeleteAccount({ request, context, formData, userId, database }: DeleteAccountArgs): Promise<AccountSettingsActionResult> {
  const env = getCloudflareEnv(context);
  const failure = (error: AccountSettingsActionResult["error"], message: string): AccountSettingsActionResult => ({
    success: false,
    intent: "deleteAccount",
    error,
    message,
  });

  // A stolen session must not become a password-guessing oracle.
  const rateLimit = await enforceAuthRateLimit(request, env?.AUTH_IP_RATE_LIMITER);
  if (!rateLimit.allowed) return failure("rate_limited", "Too many attempts. Try again in a few minutes.");

  const user = await database.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  const confirmUsername = formData.get("confirmUsername")?.toString().trim() ?? "";
  if (confirmUsername !== user.username) {
    return failure("confirmation_mismatch", "Type your username exactly to confirm.");
  }

  const proof = await verifyAccountOwnerProof(database, userId, {
    password: formData.get("password")?.toString() || null,
    sessionAuthenticatedAt: await getSessionAuthenticatedAt(request, env),
  });
  if (!proof.ok) {
    /* istanbul ignore if -- @preserve requireUserId found the account; this is a race guard. */
    if (proof.reason === "account_not_found") throw await destroyUserSession(request, "/login", env);
    return failure(proof.reason, proof.message);
  }

  const d1 = requestD1(context);
  if (!d1) throw new Error("Account deletion needs the D1 database binding");
  try {
    await deleteAccount(d1, userId);
  } catch (error) {
    /* istanbul ignore next -- @preserve a concurrent deletion of the same account lands here. */
    if (!(error instanceof AccountDeletionError)) throw error;
  }
  throw await destroyUserSession(request, "/account/deleted", env);
}
