import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { Request as UndiciRequest } from "undici";
import { getLocalDb } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import {
  ApiAuthError,
  assertCanUseOwnerEmail,
  authenticateApiRequest,
  authenticateApiToken as authenticateApiTokenRaw,
  createApiCredential,
  expandCredentialScopes,
  extractBearerToken,
  normalizeCredentialScopes,
  generateApiToken,
  hashApiToken,
  LAST_USED_AT_WRITE_INTERVAL_MS,
  principalFromUserEmail,
  requireApiPrincipal,
} from "~/lib/api-auth.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1 } from "../helpers/sqlite-d1";
import { expectConsoleWarning } from "../warning-policy";

const authenticateApiToken = (db: any, token: string, issuer = "https://spoonjoy.app") => (
  authenticateApiTokenRaw(db, token, issuer)
);

function uniqueEmail(prefix = "api-auth") {
  return `${prefix}-${faker.string.alphanumeric(8).toLowerCase()}@example.com`;
}

async function sessionCookie(userId: string, sessionVersion?: number) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  if (sessionVersion !== undefined) session.set("sessionVersion", sessionVersion);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

describe("API authentication helpers", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("stops OAuth access tokens issued without an expiry at the 2027-01-07 cutover, but not personal tokens", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail("legacy"), username: faker.internet.username() } });
    await db.oAuthClient.create({ data: { id: "legacy-client", clientName: "Claude", redirectUris: "https://claude.ai/api/mcp/auth_callback" } });
    const oauth = await createApiCredential(db, user.id, "Claude (OAuth)", { oauthClientId: "legacy-client", oauthIssuer: "https://spoonjoy.app" });
    const personal = await createApiCredential(db, user.id, "Script", { expiresAt: null });
    expect(oauth.credential.expiresAt).toBeNull();

    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-06T23:59:00.000Z"));
      await expect(authenticateApiToken(db, oauth.token)).resolves.toMatchObject({ id: user.id });

      vi.setSystemTime(new Date("2027-01-07T00:00:00.000Z"));
      await expect(authenticateApiToken(db, oauth.token)).rejects.toMatchObject({ status: 401 });
      await expect(authenticateApiToken(db, personal.token)).resolves.toMatchObject({ id: user.id });
    } finally {
      vi.useRealTimers();
    }
  });

  it("extracts bearer tokens and reports malformed authorization headers", () => {
    expect(extractBearerToken(new UndiciRequest("http://localhost/api"))).toBeNull();
    expect(extractBearerToken(new UndiciRequest("http://localhost/api", {
      headers: { Authorization: "Bearer sj_test" },
    }))).toBe("sj_test");

    expect(() => extractBearerToken(new UndiciRequest("http://localhost/api", {
      headers: { Authorization: "Basic sj_test" },
    }))).toThrow(ApiAuthError);
    expect(() => extractBearerToken(new UndiciRequest("http://localhost/api", {
      headers: { Authorization: "Bearer" },
    }))).toThrow("Malformed Authorization header");
    expect(() => extractBearerToken(new UndiciRequest("http://localhost/api", {
      headers: { Authorization: "Bearer one two" },
    }))).toThrow("Malformed Authorization header");
  });

  it("generates, hashes, authenticates, updates, and rejects API tokens", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const token = generateApiToken();
    expect(token).toMatch(/^sj_/);
    await expect(hashApiToken(token)).resolves.toMatch(/^[a-f0-9]{64}$/);

    const created = await createApiCredential(db, user.id, "  Harness token  ");
    expect(created.token).toMatch(/^sj_/);
    expect(created.credential).toMatchObject({
      userId: user.id,
      name: "Harness token",
      tokenPrefix: created.token.slice(0, 12),
      scopes: "account:read account:write cookbooks:read public:read recipes:read shopping_list:read shopping_list:write tokens:read tokens:write",
      lastUsedAt: null,
      revokedAt: null,
    });

    const authenticated = await authenticateApiToken(db, created.token);
    expect(authenticated).toMatchObject({
      id: user.id,
      email: user.email,
      username: user.username,
      source: "bearer",
      credentialId: created.credential.id,
      scopes: [
        "account:read",
        "account:write",
        "cookbooks:read",
        "public:read",
        "recipes:read",
        "shopping_list:read",
        "shopping_list:write",
        "tokens:read",
        "tokens:write",
      ],
    });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: expect.any(Date) });

    await db.apiCredential.update({ where: { id: created.credential.id }, data: { revokedAt: new Date() } });
    await expect(authenticateApiToken(db, created.token)).rejects.toMatchObject({ status: 401 });
    await expect(authenticateApiToken(db, "sj_missing")).rejects.toThrow("Invalid API token");
  });

  it("normalizes and expands credential scopes", async () => {
    expect(normalizeCredentialScopes(["recipes:read", "recipes:read", "public:read"]))
      .toBe("public:read recipes:read");
    expect(normalizeCredentialScopes(" kitchen:write   shopping_list:read ")).toBe("kitchen:write shopping_list:read");
    expect(normalizeCredentialScopes("")).toBe("");
    expect(normalizeCredentialScopes([])).toBe("");
    expect(() => normalizeCredentialScopes(["recipes:read", "recipes:delete"])).toThrow("Unknown API credential scope");
    expect(expandCredentialScopes("kitchen:write recipes:read")).toEqual([
      "kitchen:write",
      "recipes:read",
      "shopping_list:write",
    ]);
    expect(expandCredentialScopes(null)).toEqual([]);
    expect(expandCredentialScopes(undefined)).toEqual([]);
    expect(() => expandCredentialScopes("recipes:delete")).toThrow("Unknown API credential scope");

    const user = await db.user.create({ data: { email: uniqueEmail("scopes"), username: faker.internet.username() } });
    const legacy = await createApiCredential(db, user.id, "Legacy", {
      scopes: ["kitchen:read", "kitchen:write"],
    });
    const principal = await authenticateApiToken(db, legacy.token);
    expect(principal.scopes).toEqual([
      "cookbooks:read",
      "kitchen:read",
      "kitchen:write",
      "public:read",
      "recipes:read",
      "shopping_list:read",
      "shopping_list:write",
    ]);

    const empty = await createApiCredential(db, user.id, "Empty", { scopes: [] });
    expect(empty.credential.scopes).toBe("");
    await expect(authenticateApiToken(db, empty.token)).resolves.toMatchObject({ scopes: [] });
  });

  it("honors an optional expiry on a credential", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });

    // A future expiry still authenticates...
    const future = await createApiCredential(db, user.id, "OAuth token", {
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ["kitchen:read"],
    });
    expect(future.credential.expiresAt).toBeInstanceOf(Date);
    await expect(authenticateApiToken(db, future.token)).resolves.toMatchObject({
      id: user.id,
      scopes: ["cookbooks:read", "kitchen:read", "public:read", "recipes:read", "shopping_list:read"],
    });

    // ...but a past expiry is rejected as invalid.
    const expired = await createApiCredential(db, user.id, "Expired token", {
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(authenticateApiToken(db, expired.token)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects an OAuth-backed credential after its client is revoked", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Example App", redirectUris: "https://example.com/cb" },
    });
    const created = await createApiCredential(db, user.id, "OAuth token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ["kitchen:read"],
    });

    await expect(authenticateApiToken(db, created.token)).resolves.toMatchObject({ id: user.id });
    await db.apiCredential.update({ where: { id: created.credential.id }, data: { lastUsedAt: null } });
    await db.oAuthClient.update({ where: { id: client.id }, data: { revokedAt: new Date() } });
    await expect(authenticateApiToken(db, created.token)).rejects.toMatchObject({ status: 401 });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: null });

    const lateCredential = await createApiCredential(db, user.id, "Late OAuth token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ["kitchen:read"],
    });
    await expect(authenticateApiToken(db, lateCredential.token)).rejects.toMatchObject({ status: 401 });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: lateCredential.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: null });
  });

  it("rejects an OAuth-backed credential whose client row is missing", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Example App", redirectUris: "https://example.com/cb" },
    });
    const created = await createApiCredential(db, user.id, "Orphaned OAuth token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ["kitchen:read"],
    });
    await db.oAuthClient.delete({ where: { id: client.id } });

    await expect(authenticateApiToken(db, created.token)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects an OAuth credential whose grant is no longer active, found by grant id or connection key", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Example App", redirectUris: "https://example.com/cb" },
    });
    const grant = await db.oAuthGrant.create({
      data: {
        userId: user.id,
        clientId: client.id,
        issuer: "http://localhost",
        scope: "kitchen:read",
        connectionKey: `key-${faker.string.alphanumeric(12)}`,
        status: "active",
        statusChangedAt: new Date(),
      },
    });
    const mint = async (link: { oauthGrantId?: string; oauthConnectionKey?: string }) => {
      const created = await createApiCredential(db, user.id, "OAuth token", {
        oauthClientId: client.id,
        expiresAt: new Date(Date.now() + 60_000),
        scopes: ["kitchen:read"],
      });
      await db.apiCredential.update({ where: { id: created.credential.id }, data: link });
      return created.token;
    };
    const byId = await mint({ oauthGrantId: grant.id });
    const byKey = await mint({ oauthConnectionKey: grant.connectionKey });
    const unlinked = await mint({});

    await expect(authenticateApiToken(db, byId)).resolves.toMatchObject({ id: user.id });
    await expect(authenticateApiToken(db, byKey)).resolves.toMatchObject({ id: user.id });

    await db.oAuthGrant.update({
      where: { id: grant.id },
      data: { status: "revoked", statusReason: "security_event", statusChangedAt: new Date() },
    });

    await expect(authenticateApiToken(db, byId)).rejects.toMatchObject({ status: 401 });
    await expect(authenticateApiToken(db, byKey)).rejects.toMatchObject({ status: 401 });
    // A credential with no grant link (issued before grants existed) is judged by its own row.
    await expect(authenticateApiToken(db, unlinked)).resolves.toMatchObject({ id: user.id });
  });

  it("binds legacy OAuth credentials once and rejects a different issuer before usage mutation", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Legacy App", redirectUris: "https://example.com/cb", issuer: null },
    });
    const legacy = await createApiCredential(db, user.id, "Legacy OAuth token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      oauthIssuer: null,
      scopes: ["kitchen:read"],
    });

    await expect(authenticateApiToken(db, legacy.token, "https://issuer-a.example"))
      .resolves.toMatchObject({ oauthIssuer: "https://issuer-a.example" });
    await expect(db.oAuthClient.findUniqueOrThrow({ where: { id: client.id } }))
      .resolves.toMatchObject({ issuer: "https://issuer-a.example" });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: legacy.credential.id } }))
      .resolves.toMatchObject({ oauthIssuer: "https://issuer-a.example" });

    await db.apiCredential.update({ where: { id: legacy.credential.id }, data: { lastUsedAt: null } });
    await expect(authenticateApiToken(db, legacy.token, "https://issuer-b.example"))
      .rejects.toMatchObject({ status: 401 });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: legacy.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: null, oauthIssuer: "https://issuer-a.example" });
  });

  it("does not poison a legacy client when its issuer-bound credential reaches the wrong issuer", async () => {
    const issuer = "https://issuer-a.example";
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Partially migrated app", redirectUris: "https://example.com/cb", issuer: null },
    });
    const credential = await createApiCredential(db, user.id, "Partially migrated token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      oauthIssuer: issuer,
      scopes: ["kitchen:read"],
    });

    await expect(authenticateApiToken(db, credential.token, "https://issuer-b.example"))
      .rejects.toMatchObject({ status: 401 });
    await expect(db.oAuthClient.findUniqueOrThrow({ where: { id: client.id } }))
      .resolves.toMatchObject({ issuer: null });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: credential.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: null, oauthIssuer: issuer });

    await expect(authenticateApiToken(db, credential.token, issuer))
      .resolves.toMatchObject({ oauthIssuer: issuer });
  });

  it("rejects a competing issuer that wins legacy credential promotion", async () => {
    const updateLastUsed = vi.fn();
    const stub = {
      apiCredential: {
        findUnique: async () => ({
          id: "credential-race",
          revokedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          oauthClientId: "client-race",
          oauthIssuer: null,
          oauthResource: null,
          scopes: "kitchen:read",
          user: { id: "user-race", email: "race@example.com", username: "race" },
        }),
        updateMany: updateLastUsed.mockResolvedValue({ count: 0 }),
        findUniqueOrThrow: async () => ({ oauthIssuer: "https://issuer-b.example" }),
      },
      oAuthClient: {
        updateMany: async () => ({ count: 1 }),
        findFirst: async () => ({ id: "client-race", issuer: "https://issuer-a.example" }),
      },
    } as never;

    await expect(authenticateApiTokenRaw(stub, "sj_race", "https://issuer-a.example"))
      .rejects.toMatchObject({ status: 401 });
    // Only the issuer-promotion write ran; usage was never recorded.
    expect(updateLastUsed).toHaveBeenCalledTimes(1);
    expect(updateLastUsed).toHaveBeenCalledWith({
      where: { id: "credential-race", oauthIssuer: null },
      data: { oauthIssuer: "https://issuer-a.example" },
    });
  });

  it("does no issuer write on the request path once a client is bound", async () => {
    const issuer = "https://spoonjoy.app";
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const client = await db.oAuthClient.create({
      data: { clientName: "Bound App", redirectUris: "https://example.com/cb", issuer },
    });
    const created = await createApiCredential(db, user.id, "Bound token", {
      oauthClientId: client.id,
      expiresAt: new Date(Date.now() + 60_000),
      oauthIssuer: issuer,
      scopes: ["kitchen:read"],
    });
    const clientWrites = vi.spyOn(db.oAuthClient, "updateMany");
    try {
      await expect(authenticateApiToken(db, created.token, issuer)).resolves.toMatchObject({ oauthIssuer: issuer });
      expect(clientWrites).not.toHaveBeenCalled();
    } finally {
      clientWrites.mockRestore();
    }
  });

  it("writes lastUsedAt at most once every five minutes per credential", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "Busy native client");
    const writes = vi.spyOn(db.apiCredential, "update");
    try {
      await authenticateApiToken(db, created.token);
      const first = (await db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } })).lastUsedAt;
      expect(first).toBeInstanceOf(Date);
      expect(writes).toHaveBeenCalledTimes(1);

      await authenticateApiToken(db, created.token);
      await authenticateApiToken(db, created.token);
      expect(writes).toHaveBeenCalledTimes(1);
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } }))
        .resolves.toMatchObject({ lastUsedAt: first });

      const stale = new Date(Date.now() - LAST_USED_AT_WRITE_INTERVAL_MS - 1_000);
      await db.apiCredential.update({ where: { id: created.credential.id }, data: { lastUsedAt: stale } });
      // Count only the writes authentication makes, not the setup write above.
      writes.mockClear();
      await authenticateApiToken(db, created.token);
      expect(writes).toHaveBeenCalledTimes(1);
      const refreshed = (await db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } })).lastUsedAt;
      expect(refreshed!.getTime()).toBeGreaterThan(stale.getTime());
    } finally {
      writes.mockRestore();
    }
  });

  it("hands the lastUsedAt write to waitUntil instead of awaiting it", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "Background usage");
    const deferred: Promise<unknown>[] = [];

    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Authorization: `Bearer ${created.token}` },
    }) as unknown as Request, null, { waitUntil: (promise) => deferred.push(promise) }))
      .resolves.toMatchObject({ source: "bearer" });

    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } }))
      .resolves.toMatchObject({ lastUsedAt: expect.any(Date) });
  });

  it("logs instead of failing the request when the background lastUsedAt write fails", async () => {
    const deferred: Promise<unknown>[] = [];
    const failure = new Error("D1 write failed");
    expectConsoleWarning("[api-auth] lastUsedAt update failed", failure);
    const stub = {
      apiCredential: {
        findUnique: async () => ({
          id: "credential-bg",
          revokedAt: null,
          expiresAt: null,
          lastUsedAt: null,
          oauthClientId: null,
          oauthIssuer: null,
          oauthResource: null,
          scopes: "kitchen:read",
          user: { id: "user-bg", email: "bg@example.com", username: "bg" },
        }),
        update: async () => { throw failure; },
      },
    } as never;
    await expect(authenticateApiTokenRaw(stub, "sj_bg", "https://spoonjoy.app", { waitUntil: (p) => deferred.push(p) }))
      .resolves.toMatchObject({ credentialId: "credential-bg" });
    // The warning policy fails the test unless exactly this warning was logged.
    await Promise.all(deferred);
  });

  it("still authenticates when the credential is deleted before the awaited lastUsedAt write", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "Deleted mid-request");
    const realFindUnique = db.apiCredential.findUnique.bind(db.apiCredential);
    const read = vi.spyOn(db.apiCredential, "findUnique").mockImplementationOnce((async (args: never) => {
      const found = await realFindUnique(args);
      // Another request revokes and deletes the credential between our read and our write.
      await db.apiCredential.delete({ where: { id: created.credential.id } });
      return found;
    }) as never);
    try {
      await expect(authenticateApiToken(db, created.token)).resolves.toMatchObject({ credentialId: created.credential.id });
      await expect(db.apiCredential.findUnique({ where: { id: created.credential.id } })).resolves.toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  it("fails the request when the awaited lastUsedAt write fails for any other reason", async () => {
    const failure = Object.assign(new Error("D1 write failed"), { code: "P1001" });
    const stub = {
      apiCredential: {
        findUnique: async () => ({
          id: "credential-fg",
          revokedAt: null,
          expiresAt: null,
          lastUsedAt: null,
          oauthClientId: null,
          oauthIssuer: null,
          oauthResource: null,
          scopes: "kitchen:read",
          user: { id: "user-fg", email: "fg@example.com", username: "fg" },
        }),
        update: async () => { throw failure; },
      },
    } as never;
    await expect(authenticateApiTokenRaw(stub, "sj_fg", "https://spoonjoy.app")).rejects.toBe(failure);
  });

  it("rejects issuer metadata on a credential that has no OAuth client", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const inconsistent = await createApiCredential(db, user.id, "Inconsistent token", {
      oauthIssuer: "https://issuer-a.example",
    });

    await expect(authenticateApiToken(db, inconsistent.token, "https://issuer-a.example"))
      .rejects.toMatchObject({ status: 401 });
  });

  it("authenticates bearer requests, session requests, and lowercased environment users", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "REST client");

    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Authorization: `Bearer ${created.token}` },
    }))).resolves.toMatchObject({ source: "bearer", credentialId: created.credential.id });

    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: await sessionCookie(user.id) },
    }))).resolves.toMatchObject({ source: "session", id: user.id });

    await expect(principalFromUserEmail(db, user.email.toUpperCase())).resolves.toMatchObject({
      source: "environment",
      id: user.id,
    });
  });

  it("rejects browser sessions that were revoked or belong to a deleted user, with one user read", async () => {
    const user = await db.user.create({
      data: { email: uniqueEmail(), username: faker.internet.username(), sessionVersion: 2 },
    });
    const sessionRequest = async (cookie: string) => authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: cookie },
    }));
    const findUnique = vi.spyOn(db.user, "findUnique");

    try {
      await expect(sessionRequest(await sessionCookie(user.id, 2))).resolves.toMatchObject({ source: "session", id: user.id });
      expect(findUnique).toHaveBeenCalledTimes(1);
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: user.id },
        select: { id: true, email: true, username: true, sessionVersion: true },
      });
    } finally {
      findUnique.mockRestore();
    }

    await expect(sessionRequest(await sessionCookie(user.id, 1))).resolves.toBeNull();
    await expect(sessionRequest(await sessionCookie(user.id))).resolves.toBeNull();
    await expect(sessionRequest(await sessionCookie(user.id, -1))).resolves.toBeNull();

    await db.user.delete({ where: { id: user.id } });
    await expect(sessionRequest(await sessionCookie(user.id, 2))).resolves.toBeNull();
  });

  it("checks a browser session on D1 without building a Prisma client, as the Prisma read does", async () => {
    const user = await db.user.create({
      data: { email: uniqueEmail("d1"), username: faker.internet.username(), sessionVersion: 2 },
    });
    const d1 = sqliteD1();
    const getPrisma = vi.fn(async () => db);
    const sessionRequest = async (cookie: string) => authenticateApiRequest(getPrisma, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: cookie },
    }), null, { d1: d1.binding });

    try {
      const current = await sessionCookie(user.id, 2);
      const before = d1.roundTrips();
      const principal = await sessionRequest(current);
      expect(d1.roundTrips() - before).toBe(1);
      expect(principal).toEqual(await authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
        headers: { Cookie: current },
      })));
      expect(principal).toMatchObject({ source: "session", id: user.id, email: user.email, username: user.username });

      await expect(sessionRequest(await sessionCookie(user.id, 1))).resolves.toBeNull();
      await expect(sessionRequest(await sessionCookie(user.id))).resolves.toBeNull();
      await db.user.delete({ where: { id: user.id } });
      await expect(sessionRequest(current)).resolves.toBeNull();
      expect(getPrisma).not.toHaveBeenCalled();
    } finally {
      d1.close();
    }
  });

  it("builds the Prisma client from the getter only for a bearer token", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail("lazy"), username: faker.internet.username() } });
    const created = await createApiCredential(db, user.id, "Script");
    const getPrisma = vi.fn(async () => db);

    await expect(authenticateApiRequest(getPrisma, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: "other=1" },
    }))).resolves.toBeNull();
    expect(getPrisma).not.toHaveBeenCalled();

    await expect(authenticateApiRequest(getPrisma, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: await sessionCookie(user.id) },
    }))).resolves.toMatchObject({ source: "session", id: user.id });
    expect(getPrisma).toHaveBeenCalledTimes(1);

    await expect(authenticateApiRequest(getPrisma, new UndiciRequest("http://localhost/api", {
      headers: { Authorization: `Bearer ${created.token}` },
    }), null, { d1: null })).resolves.toMatchObject({ source: "bearer", id: user.id });
    expect(getPrisma).toHaveBeenCalledTimes(2);
  });

  it("fails closed on a D1 user row missing a field", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail("bad"), username: faker.internet.username() } });
    const cookie = await sessionCookie(user.id);
    for (const field of ["id", "email", "username", "sessionVersion"]) {
      const d1 = sqliteD1();
      const corrupt = {
        prepare: d1.binding.prepare.bind(d1.binding),
        batch: async (statements: never) => (await d1.binding.batch(statements)).map((result) => ({
          ...result,
          results: (result.results as Array<Record<string, unknown>>).map((row) => ({ ...row, [field]: null })),
        })),
      };
      try {
        await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
          headers: { Cookie: cookie },
        }), null, { d1: corrupt as never })).rejects.toThrow("D1 user row is missing its id, email, username or session version");
      } finally {
        d1.close();
      }
    }
  });

  it("accepts a browser session cookie issued before session versions existed as version 0", async () => {
    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });

    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: await sessionCookie(user.id) },
    }))).resolves.toMatchObject({ source: "session", id: user.id });
  });

  it("handles absent users and owner authorization checks", async () => {
    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api"))).resolves.toBeNull();
    await expect(authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: "__session=not-a-valid-signed-session" },
    }))).resolves.toBeNull();
    await expect(authenticateApiRequest(
      db,
      new UndiciRequest("http://localhost/api"),
      { NODE_ENV: "production" },
    )).resolves.toBeNull();
    await expect(principalFromUserEmail(db, "missing@example.com")).resolves.toBeNull();

    expect(() => requireApiPrincipal(null)).toThrow("Authentication required");
    expect(() => assertCanUseOwnerEmail(null, "anyone@example.com")).not.toThrow();

    const user = await db.user.create({ data: { email: uniqueEmail(), username: faker.internet.username() } });
    const principal = await authenticateApiRequest(db, new UndiciRequest("http://localhost/api", {
      headers: { Cookie: await sessionCookie(user.id) },
    }));
    expect(requireApiPrincipal(principal)).toMatchObject({ source: "session", id: user.id });
    expect(() => assertCanUseOwnerEmail(principal, user.email.toUpperCase())).not.toThrow();
    expect(() => assertCanUseOwnerEmail(principal, "other@example.com")).toThrow(
      `ownerEmail is not the signed-in account (${user.email}); leave ownerEmail out`,
    );
  });
});
