import type { ApiCredential, PrismaClient as PrismaClientType, User } from "@prisma/client";
import { getSessionIdentity, isCurrentSession, type SessionEnv } from "~/lib/session.server";
import { resolveIssuerOrigin } from "~/lib/oauth-metadata.server";
import { d1Boolean, d1Count, d1NullableDateTime, d1ReadBatch, type D1Query, type D1ReadDatabase } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";
import { D1WriteUnavailableError, retryD1Write } from "~/lib/d1-write-retry.server";
import { newReservationId } from "~/lib/api-idempotency.server";

export type ApiPrincipalSource = "session" | "bearer" | "environment";

export const API_CREDENTIAL_SCOPE_VALUES = [
  "public:read",
  "recipes:read",
  "shopping_list:read",
  "shopping_list:write",
  "cookbooks:read",
  "account:read",
  "account:write",
  "tokens:read",
  "tokens:write",
  "offline_access",
  "kitchen:read",
  "kitchen:write",
] as const;

export type ApiCredentialScope = (typeof API_CREDENTIAL_SCOPE_VALUES)[number];

export const DEFAULT_PERSONAL_API_TOKEN_SCOPES = [
  "cookbooks:read",
  "account:read",
  "account:write",
  "public:read",
  "recipes:read",
  "shopping_list:read",
  "shopping_list:write",
  "tokens:read",
  "tokens:write",
] as const satisfies readonly ApiCredentialScope[];

export const ALL_FIRST_SLICE_SCOPES = [
  ...DEFAULT_PERSONAL_API_TOKEN_SCOPES,
  "kitchen:read",
  "kitchen:write",
  "offline_access",
] as const satisfies readonly ApiCredentialScope[];

const LEGACY_SCOPE_EXPANSIONS = {
  "kitchen:read": ["cookbooks:read", "public:read", "recipes:read", "shopping_list:read"],
  "kitchen:write": ["shopping_list:write"],
} as const satisfies Record<"kitchen:read" | "kitchen:write", readonly ApiCredentialScope[]>;

const API_CREDENTIAL_SCOPE_SET = new Set<string>(API_CREDENTIAL_SCOPE_VALUES);

export interface ApiPrincipal {
  id: string;
  email: string;
  username: string;
  source: ApiPrincipalSource;
  credentialId?: string;
  oauthClientId?: string | null;
  oauthIssuer?: string | null;
  oauthResource?: string | null;
  /** When the bearer credential stops working, or null when it never does. Unset without one. */
  credentialExpiresAt?: Date | null;
  scopes: string[];
  /**
   * The account's session version when this request authenticated (a browser session, or a bearer
   * token): the fence for a token it creates. Unset for an environment-configured owner.
   */
  sessionVersion?: number;
}

export interface CreatedApiCredential {
  token: string;
  credential: ApiCredential;
}

export class ApiAuthError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiAuthError";
    this.status = status;
  }
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;

  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== "bearer" || !token || rest.length > 0) {
    throw new ApiAuthError("Malformed Authorization header", 400);
  }

  return token;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function hashApiToken(token: string): Promise<string> {
  const encoded = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

export function generateApiToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `sj_${bytesToBase64Url(bytes)}`;
}

function parseScopeParts(scopes: string | readonly string[]): string[] {
  const parts: readonly string[] = typeof scopes === "string" ? scopes.trim().split(/\s+/) : scopes;
  return parts.map((scope) => scope.trim()).filter(Boolean);
}

export function normalizeCredentialScopes(scopes?: string | string[] | null): string {
  const rawScopes = scopes ?? DEFAULT_PERSONAL_API_TOKEN_SCOPES;
  const uniqueScopes = new Set<string>();

  for (const scope of parseScopeParts(rawScopes)) {
    if (!API_CREDENTIAL_SCOPE_SET.has(scope)) {
      throw new ApiAuthError(`Unknown API credential scope: ${scope}`, 400);
    }
    uniqueScopes.add(scope);
  }

  return Array.from(uniqueScopes).sort().join(" ");
}

export function expandCredentialScopes(scopes: string | null | undefined): string[] {
  const expanded = new Set<string>();

  for (const scope of parseScopeParts(scopes ?? "")) {
    if (!API_CREDENTIAL_SCOPE_SET.has(scope)) {
      throw new ApiAuthError(`Unknown API credential scope: ${scope}`, 400);
    }

    if (scope === "kitchen:read" || scope === "kitchen:write") {
      expanded.add(scope);
      for (const expandedScope of LEGACY_SCOPE_EXPANSIONS[scope]) {
        expanded.add(expandedScope);
      }
      continue;
    }

    expanded.add(scope);
  }

  return Array.from(expanded).sort();
}

function toPrincipal(
  user: Pick<User, "id" | "email" | "username"> & { sessionVersion?: number },
  source: ApiPrincipalSource,
  credentialId?: string,
  scopes: readonly string[] = ALL_FIRST_SLICE_SCOPES,
  oauthClientId?: string | null,
  oauthIssuer?: string | null,
  oauthResource?: string | null,
  credentialExpiresAt?: Date | null,
): ApiPrincipal {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    source,
    credentialId,
    oauthClientId,
    oauthIssuer,
    oauthResource,
    ...(credentialExpiresAt === undefined ? {} : { credentialExpiresAt }),
    scopes: [...scopes],
    ...(user.sessionVersion === undefined ? {} : { sessionVersion: user.sessionVersion }),
  };
}

export async function principalFromUserEmail(
  db: PrismaClientType,
  email: string,
  source: ApiPrincipalSource = "environment"
): Promise<ApiPrincipal | null> {
  const user = await db.user.findUnique({
    where: { email: email.toLowerCase() },
    select: { id: true, email: true, username: true },
  });

  return user ? toPrincipal(user, source) : null;
}

/**
 * OAuth access credentials issued before MCP tokens had an expiry (migration 0031) have
 * `expiresAt` NULL. They stop working at this cutover, 90 days after the change shipped, and the
 * client refreshes. Personal and delegated tokens (no OAuth client) keep a NULL expiry as chosen.
 */
export const LEGACY_OAUTH_ACCESS_EXPIRES_AT = new Date("2027-01-07T00:00:00.000Z");

/** When a credential stops working, or null when it never does. */
export function effectiveCredentialExpiry(credential: { expiresAt: Date | null; oauthClientId: string | null }): Date | null {
  if (credential.expiresAt) return credential.expiresAt;
  return credential.oauthClientId ? LEGACY_OAUTH_ACCESS_EXPIRES_AT : null;
}

/** Personal API tokens expire after this many days unless the caller chooses otherwise. */
export const DEFAULT_PERSONAL_API_TOKEN_TTL_DAYS = 90;
export const MAX_PERSONAL_API_TOKEN_TTL_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a new personal API token expires. Omitted means the 90-day default; a whole number of
 * days from 1 to 365 sets it; `null` or "never" makes a non-expiring token, which callers must
 * ask for explicitly so a leaked token does not work forever by default.
 */
export function resolvePersonalTokenExpiry(value: unknown, now: Date = new Date()): Date | null {
  if (value === undefined) return new Date(now.getTime() + DEFAULT_PERSONAL_API_TOKEN_TTL_DAYS * DAY_MS);
  if (value === null || value === "never") return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_PERSONAL_API_TOKEN_TTL_DAYS
  ) {
    throw new ApiAuthError(
      `expiresInDays must be a whole number of days from 1 to ${MAX_PERSONAL_API_TOKEN_TTL_DAYS}, or null or "never" for a token that never expires`,
      400,
    );
  }
  return new Date(now.getTime() + value * DAY_MS);
}

export interface ApiCredentialOptions {
  expiresAt?: Date | null;
  scopes?: string | string[] | null;
  oauthClientId?: string | null;
  oauthIssuer?: string | null;
  oauthResource?: string | null;
  oauthConnectionKey?: string | null;
  oauthGrantId?: string | null;
  /** The secret to store, when the caller chose it (an OAuth rotation derives it); otherwise a new one. */
  token?: string;
}

/**
 * Creates a credential and answers its secret. The secret and the row id are chosen before the
 * first try, so after a transient D1 error the insert runs again with both: a try that had
 * committed makes the retry fail on the id, and the row it wrote is answered with the same secret.
 * The caller therefore always holds the secret of the one row that exists. If every try fails,
 * a try that commits later leaves a row whose secret nobody holds (only its hash is stored), so
 * it can authenticate no one; the owner sees it in their token list and can revoke it.
 */
export async function createApiCredential(
  db: PrismaClientType,
  userId: string,
  name: string,
  options: ApiCredentialOptions = {}
): Promise<CreatedApiCredential> {
  const token = options.token ?? generateApiToken();
  const tokenHash = await hashApiToken(token);
  // Shaped like the cuid Prisma would choose, as every credential id was before.
  const id = newReservationId(new Date());
  const credential = await retryD1Write({
    scope: "api_credential.create",
    applied: () => db.apiCredential.findFirst({ where: { id, tokenHash } }),
  }, () => db.apiCredential.create({
    data: {
      id,
      userId,
      name: name.trim(),
      tokenHash,
      tokenPrefix: token.slice(0, 12),
      scopes: normalizeCredentialScopes(options.scopes),
      oauthClientId: options.oauthClientId ?? null,
      oauthIssuer: options.oauthIssuer ?? null,
      oauthResource: options.oauthResource ?? null,
      oauthConnectionKey: options.oauthConnectionKey ?? null,
      oauthGrantId: options.oauthGrantId ?? null,
      expiresAt: options.expiresAt ?? null,
    },
  }));

  return { token, credential };
}

/**
 * Create a personal API token for the chef `principal` authenticated as, fenced on how they
 * authenticated: the insert only happens while the account's session version is still the one
 * `principal` read and, for a bearer caller, while the calling token is still unrevoked.
 *
 * The check and the insert are one `INSERT ... SELECT ... WHERE` statement, so sign out
 * everywhere or a password change lands either before it (nothing is inserted and the request
 * is refused) or after it (the revocation's sweep finds the token). There is no insert-then-undo
 * step that could fail and leave a token behind. Checking the calling token as well covers the
 * bearer read itself: Prisma reads the token and its user in two queries, so a revocation in
 * between hands the caller an unrevoked token and the new version, but the same atomic
 * revocation also revoked the token, which the insert then sees.
 *
 * With a D1 binding the statement runs as a D1 batch; without one (unit tests, scripts) it runs
 * through Prisma as the same single statement. Like the other fences, this relies on D1 read
 * replication being off. An environment-configured owner carries neither a version nor a
 * token, so nothing is fenced.
 *
 * A caller that may send the same form twice gives the credential's `id`. There is then one
 * credential: the second answer carries a new secret for it, with what was asked for last, and
 * the first secret, whose answer was lost, stops working. Only hashes are stored, so the first
 * one can't be shown again.
 */
export async function createApiCredentialForPrincipal(
  db: PrismaClientType,
  principal: Pick<ApiPrincipal, "id" | "sessionVersion" | "credentialId">,
  name: string,
  options: { expiresAt?: Date | null; scopes?: string | string[] | null; d1?: D1ReadDatabase | null; id?: string } = {},
): Promise<CreatedApiCredential> {
  const guards: string[] = [];
  const guardValues: unknown[] = [];
  if (principal.sessionVersion !== undefined) {
    guards.push(`EXISTS (SELECT 1 FROM "User" WHERE "id" = ? AND "sessionVersion" = ?)`);
    guardValues.push(principal.id, principal.sessionVersion);
  }
  if (principal.credentialId) {
    guards.push(`EXISTS (SELECT 1 FROM "ApiCredential" WHERE "id" = ? AND "userId" = ? AND "revokedAt" IS NULL)`);
    guardValues.push(principal.credentialId, principal.id);
  }
  if (guards.length === 0) return createApiCredential(db, principal.id, name, options);

  const token = generateApiToken();
  const tokenHash = await hashApiToken(token);
  const id = options.id ?? crypto.randomUUID();
  const at = d1Timestamp(new Date());
  const query: D1Query = [
    `INSERT INTO "ApiCredential" ("id", "userId", "name", "tokenHash", "tokenPrefix", "scopes", "expiresAt", "createdAt", "updatedAt")
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guards.join(" AND ")}
     ON CONFLICT ("id") DO UPDATE SET
       "name" = excluded."name", "tokenHash" = excluded."tokenHash", "tokenPrefix" = excluded."tokenPrefix",
       "scopes" = excluded."scopes", "expiresAt" = excluded."expiresAt", "createdAt" = excluded."createdAt",
       "updatedAt" = excluded."updatedAt", "lastUsedAt" = NULL, "revokedAt" = NULL`,
    id,
    principal.id,
    name.trim(),
    tokenHash,
    token.slice(0, 12),
    normalizeCredentialScopes(options.scopes),
    options.expiresAt ? d1Timestamp(options.expiresAt) : null,
    at,
    at,
    ...guardValues,
  ];
  const [sql, ...values] = query;
  const d1 = options.d1;
  // The id and secret are chosen before the first try, so after a transient D1 error the row an
  // earlier try committed is known by both, and is the one answered, with the secret this request
  // holds (see `createApiCredential`).
  const inserted = await retryD1Write({
    scope: "api_credential.create_fenced",
    applied: async () => {
      const row = await db.apiCredential.findUnique({ where: { id, tokenHash }, select: { revokedAt: true } });
      if (!row) return null;
      // Signed out everywhere after the earlier try committed: the token it wrote is already revoked.
      if (row.revokedAt) throw signedOutError();
      return 1;
    },
  }, async () => d1 ? (await d1WriteBatch(d1, [query]))[0].changes : await db.$executeRawUnsafe(sql, ...values));
  if (inserted !== 1) throw signedOutError();
  return { token, credential: await db.apiCredential.findUniqueOrThrow({ where: { id } }) };
}

function signedOutError(): ApiAuthError {
  return new ApiAuthError("Your session was signed out. Sign in again to create a token.", 401);
}

/**
 * The `lastUsedAt` touch ran out of tries. It only records when a token was last used, so the
 * request, already authenticated, goes on without it.
 */
function lastUsedAtUnavailable(error: unknown): boolean {
  if (!(error instanceof D1WriteUnavailableError)) return false;
  console.warn("[api-auth] lastUsedAt update skipped: the database was briefly unavailable");
  return true;
}

function isRecordNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2025";
}

/** `lastUsedAt` is advisory, so it is refreshed at most this often per credential. */
export const LAST_USED_AT_WRITE_INTERVAL_MS = 5 * 60 * 1000;

export type ApiAuthOptions = {
  /** Runs the throttled `lastUsedAt` write after the response instead of before it. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /**
   * The request's D1 binding. A browser session's user and a bearer token's credential are then
   * read from it, so a request needs a Prisma client only to bind a legacy OAuth issuer.
   */
  d1?: D1ReadDatabase | null;
};

/** A Prisma client, or a function that builds one only when a read needs it. */
export type ApiAuthDatabase = PrismaClientType | (() => Promise<PrismaClientType>);

const SESSION_USER_SQL = 'SELECT "id", "email", "username", "sessionVersion" FROM "User" WHERE "id" = ?';

/** The browser session's user, read from D1 in one statement; null when the user is gone. */
async function readSessionUserFromD1(
  d1: D1ReadDatabase,
  userId: string,
): Promise<Pick<User, "id" | "email" | "username" | "sessionVersion"> | null> {
  const [[row]] = await d1ReadBatch(d1, [[SESSION_USER_SQL, userId]]);
  if (!row) return null;
  const { id, email, username, sessionVersion } = row;
  if (typeof id !== "string" || typeof email !== "string" || typeof username !== "string" || typeof sessionVersion !== "number") {
    throw new Error("D1 user row is missing its id, email, username or session version");
  }
  return { id, email, username, sessionVersion };
}

export async function authenticateApiToken(
  db: PrismaClientType,
  token: string,
  expectedOAuthIssuer: string,
  options: ApiAuthOptions = {},
): Promise<ApiPrincipal> {
  const tokenHash = await hashApiToken(token);
  const credential = await db.apiCredential.findUnique({
    where: { tokenHash },
    include: { user: { select: { id: true, email: true, username: true, sessionVersion: true } } },
  });

  if (
    !credential ||
    credential.revokedAt ||
    (effectiveCredentialExpiry(credential)?.getTime() ?? Infinity) <= Date.now()
  ) {
    throw new ApiAuthError("Invalid API token", 401);
  }

  // An OAuth credential is only as live as its grant. Revoking a connection, or every connection
  // on the account, revokes the grant first; a refresh that raced it and inserted an access token
  // after the token sweep must still mint nothing usable.
  if (credential.oauthClientId && (credential.oauthGrantId || credential.oauthConnectionKey)) {
    // Any grant the token names, by id or by connection key, that is not active refuses it.
    const inactiveGrant = await db.oAuthGrant.findFirst({
      where: {
        OR: [
          ...(credential.oauthGrantId ? [{ id: credential.oauthGrantId }] : []),
          ...(credential.oauthConnectionKey ? [{ connectionKey: credential.oauthConnectionKey }] : []),
        ],
        status: { not: "active" },
      },
      select: { id: true },
    });
    if (inactiveGrant) throw new ApiAuthError("Invalid API token", 401);
  }

  let oauthIssuer = credential.oauthIssuer;
  if (credential.oauthClientId) {
    if (oauthIssuer !== null && oauthIssuer !== expectedOAuthIssuer) {
      throw new ApiAuthError("Invalid API token", 401);
    }
    // Legacy clients registered before issuers existed are bound to the first
    // issuer that uses them. Read first so a bound client (every client after
    // its first use) costs one read and no write on the request path.
    let client = await db.oAuthClient.findFirst({
      where: { id: credential.oauthClientId, revokedAt: null },
      select: { id: true, issuer: true },
    });
    if (client && client.issuer === null) {
      // Fills an empty issuer and reads the result back, so after a transient D1 error it simply
      // runs again.
      const clientId = credential.oauthClientId;
      await retryD1Write({ scope: "api_auth.bind_client_issuer" }, () => db.oAuthClient.updateMany({
        where: { id: clientId, issuer: null, revokedAt: null },
        data: { issuer: expectedOAuthIssuer },
      }));
      client = await db.oAuthClient.findFirst({
        where: { id: credential.oauthClientId, revokedAt: null },
        select: { id: true, issuer: true },
      });
    }
    if (!client || client.issuer !== expectedOAuthIssuer) throw new ApiAuthError("Invalid API token", 401);

    if (oauthIssuer === null) {
      await retryD1Write({ scope: "api_auth.bind_credential_issuer" }, () => db.apiCredential.updateMany({
        where: { id: credential.id, oauthIssuer: null },
        data: { oauthIssuer: expectedOAuthIssuer },
      }));
      oauthIssuer = (await db.apiCredential.findUniqueOrThrow({
        where: { id: credential.id },
        select: { oauthIssuer: true },
      })).oauthIssuer;
    }
    if (oauthIssuer !== expectedOAuthIssuer) throw new ApiAuthError("Invalid API token", 401);
  } else if (oauthIssuer !== null) {
    throw new ApiAuthError("Invalid API token", 401);
  }

  const now = Date.now();
  if (credential.lastUsedAt === null || now - credential.lastUsedAt.getTime() >= LAST_USED_AT_WRITE_INTERVAL_MS) {
    // `update`, not `updateMany`: Prisma's D1 adapter runs updateMany as an
    // implicit transaction and warns that D1 cannot do one.
    // It sets a fixed time, so after a transient D1 error it simply runs again.
    const touch = retryD1Write({ scope: "api_credential.touch_last_used" }, () => db.apiCredential.update({
      where: { id: credential.id },
      data: { lastUsedAt: new Date(now) },
    }));
    if (options.waitUntil) {
      options.waitUntil(touch.catch((error: unknown) => {
        console.warn("[api-auth] lastUsedAt update failed", error);
      }));
    } else {
      try {
        await touch;
      } catch (error) {
        // P2025: the credential was deleted after we read it. The request was
        // already authenticated, and there is nothing left to record.
        if (!isRecordNotFound(error) && !lastUsedAtUnavailable(error)) throw error;
      }
    }
  }

  return toPrincipal(
    credential.user,
    "bearer",
    credential.id,
    expandCredentialScopes(credential.scopes),
    credential.oauthClientId,
    oauthIssuer,
    credential.oauthResource,
    effectiveCredentialExpiry(credential),
  );
}

// The credential, its user, and what its OAuth grant and client say, in one statement. A grant
// counts against the token when any grant it names (by id or by connection key) is not active.
const BEARER_CREDENTIAL_SQL = `SELECT
  c."id", c."scopes", c."lastUsedAt", c."revokedAt", c."expiresAt",
  c."oauthClientId", c."oauthIssuer", c."oauthResource",
  u."id" AS "userId", u."email", u."username", u."sessionVersion",
  EXISTS (
    SELECT 1 FROM "OAuthGrant" g
    WHERE (g."id" = c."oauthGrantId" OR g."connectionKey" = c."oauthConnectionKey") AND g."status" <> 'active'
  ) AS "grantInactive",
  (SELECT COUNT(*) FROM "OAuthClient" cl WHERE cl."id" = c."oauthClientId" AND cl."revokedAt" IS NULL) AS "clientCount",
  (SELECT cl."issuer" FROM "OAuthClient" cl WHERE cl."id" = c."oauthClientId" AND cl."revokedAt" IS NULL) AS "clientIssuer"
FROM "ApiCredential" c JOIN "User" u ON u."id" = c."userId"
WHERE c."tokenHash" = ?`;

function nullableText(value: unknown, column: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`D1 credential row has a non-text ${column}`);
  return value;
}

/** Marks a credential whose OAuth issuer is not bound yet; binding it writes, so Prisma does it. */
const NEEDS_ISSUER_BINDING = Symbol("needs issuer binding");

/**
 * `authenticateApiToken` on D1: one read, then the throttled `lastUsedAt` write. A legacy OAuth
 * credential or client that has no issuer yet answers NEEDS_ISSUER_BINDING, because binding it
 * (once per client and credential) is left to the Prisma path.
 */
async function authenticateApiTokenOnD1(
  d1: D1ReadDatabase,
  token: string,
  expectedOAuthIssuer: string,
  options: ApiAuthOptions,
): Promise<ApiPrincipal | typeof NEEDS_ISSUER_BINDING> {
  const [[row]] = await d1ReadBatch(d1, [[BEARER_CREDENTIAL_SQL, await hashApiToken(token)]]);
  if (!row) throw new ApiAuthError("Invalid API token", 401);
  const { id, userId, email, username, sessionVersion } = row;
  if (
    typeof id !== "string" || typeof userId !== "string" || typeof email !== "string" ||
    typeof username !== "string" || typeof sessionVersion !== "number"
  ) {
    throw new Error("D1 credential row is missing its id, user, email, username or session version");
  }
  const oauthClientId = nullableText(row.oauthClientId, "oauthClientId");
  const oauthIssuer = nullableText(row.oauthIssuer, "oauthIssuer");
  const expiresAt = d1NullableDateTime(row.expiresAt, "expiresAt");
  if (
    d1NullableDateTime(row.revokedAt, "revokedAt") ||
    (effectiveCredentialExpiry({ expiresAt, oauthClientId })?.getTime() ?? Infinity) <= Date.now() ||
    (oauthClientId && d1Boolean(row.grantInactive, "grantInactive"))
  ) {
    throw new ApiAuthError("Invalid API token", 401);
  }

  if (oauthClientId) {
    if (oauthIssuer !== null && oauthIssuer !== expectedOAuthIssuer) throw new ApiAuthError("Invalid API token", 401);
    if (d1Count(row.clientCount, "clientCount") === 0) throw new ApiAuthError("Invalid API token", 401);
    const clientIssuer = nullableText(row.clientIssuer, "clientIssuer");
    if (clientIssuer === null || oauthIssuer === null) return NEEDS_ISSUER_BINDING;
    if (clientIssuer !== expectedOAuthIssuer) throw new ApiAuthError("Invalid API token", 401);
  } else if (oauthIssuer !== null) {
    throw new ApiAuthError("Invalid API token", 401);
  }

  const now = Date.now();
  const lastUsedAt = d1NullableDateTime(row.lastUsedAt, "lastUsedAt");
  if (lastUsedAt === null || now - lastUsedAt.getTime() >= LAST_USED_AT_WRITE_INTERVAL_MS) {
    // A credential deleted since the read updates no row, which is fine: there is nothing to record.
    const touchedAt = d1Timestamp(new Date(now));
    const touch = retryD1Write({ scope: "api_credential.touch_last_used" }, () => d1WriteBatch(d1, [[
      'UPDATE "ApiCredential" SET "lastUsedAt" = ?, "updatedAt" = ? WHERE "id" = ?',
      touchedAt, touchedAt, id,
    ]]));
    if (options.waitUntil) {
      options.waitUntil(touch.catch((error: unknown) => {
        console.warn("[api-auth] lastUsedAt update failed", error);
      }));
    } else {
      try {
        await touch;
      } catch (error) {
        if (!lastUsedAtUnavailable(error)) throw error;
      }
    }
  }

  return toPrincipal(
    { id: userId, email, username, sessionVersion },
    "bearer",
    id,
    expandCredentialScopes(nullableText(row.scopes, "scopes")),
    oauthClientId,
    oauthIssuer,
    nullableText(row.oauthResource, "oauthResource"),
    effectiveCredentialExpiry({ expiresAt, oauthClientId }),
  );
}

export async function authenticateApiRequest(
  db: ApiAuthDatabase,
  request: Request,
  env?: (SessionEnv & { SPOONJOY_BASE_URL?: string }) | null,
  options: ApiAuthOptions = {},
): Promise<ApiPrincipal | null> {
  const prisma = () => (typeof db === "function" ? db() : Promise.resolve(db));
  const bearerToken = extractBearerToken(request);
  if (bearerToken) {
    const issuer = resolveIssuerOrigin(request.url, env?.SPOONJOY_BASE_URL);
    if (options.d1) {
      const principal = await authenticateApiTokenOnD1(options.d1, bearerToken, issuer, options);
      if (principal !== NEEDS_ISSUER_BINDING) return principal;
    }
    return authenticateApiToken(await prisma(), bearerToken, issuer, options);
  }

  const cookie = request.headers.get("Cookie");
  if (!/(^|;\s*)__session=/.test(cookie ?? "")) {
    return null;
  }

  // Browser session: one user read both loads the principal and checks that the
  // cookie's session version is still current (not revoked, user not deleted).
  const identity = await getSessionIdentity(request, env);
  if (!identity) return null;

  const user = options.d1
    ? await readSessionUserFromD1(options.d1, identity.userId)
    : await (await prisma()).user.findUnique({
      where: { id: identity.userId },
      select: { id: true, email: true, username: true, sessionVersion: true },
    });
  return user && isCurrentSession(identity, user.sessionVersion) ? toPrincipal(user, "session") : null;
}

export function requireApiPrincipal(principal: ApiPrincipal | null | undefined): ApiPrincipal {
  if (!principal) {
    throw new ApiAuthError("Authentication required", 401);
  }

  return principal;
}

export function assertCanUseOwnerEmail(principal: ApiPrincipal | null | undefined, ownerEmail: string) {
  if (principal && principal.email.toLowerCase() !== ownerEmail.toLowerCase()) {
    throw new ApiAuthError(
      `ownerEmail is not the signed-in account (${principal.email}); leave ownerEmail out, because a signed-in caller always acts as themselves`,
      403,
    );
  }
}
