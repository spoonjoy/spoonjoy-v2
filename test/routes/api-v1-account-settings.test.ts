import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativePushTokenSecret, openNativePushToken } from "~/lib/native-push-token.server";
import { faker } from "@faker-js/faker";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { issueConnectorTokens } from "~/lib/oauth-server.server";
import { createUser } from "~/lib/auth.server";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";
import { expectConsoleError } from "../warning-policy";

function routeArgs(request: Request, splat: string, context: Record<string, unknown> = {}) {
  return {
    request,
    params: { "*": splat },
    context: { cloudflare: { env: null }, ...context },
  } as any;
}

async function readJson(response: Response) {
  return await response.json() as any;
}

async function sessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

function expectEnvelopeHeaders(response: Response, requestId: string) {
  expect(response.headers.get("Content-Type")).toContain("application/json");
  expect(response.headers.get("X-Request-Id")).toBe(requestId);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Pragma")).toBe("no-cache");
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
}

function jsonRequest(path: string, method: "GET" | "POST" | "PATCH" | "DELETE", headers: HeadersInit, body?: unknown) {
  return new UndiciRequest(`http://localhost/api/v1/${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as unknown as Request;
}

async function apiGet(path: string, headers: HeadersInit, requestId: string) {
  return await loader(routeArgs(jsonRequest(path, "GET", { "X-Request-Id": requestId, ...headers }), path));
}

async function apiPatch(path: string, headers: HeadersInit, requestId: string, body: unknown) {
  return await action(routeArgs(jsonRequest(path, "PATCH", { "X-Request-Id": requestId, ...headers }, body), path));
}

async function apiPost(path: string, headers: HeadersInit, requestId: string, body: unknown) {
  return await action(routeArgs(jsonRequest(path, "POST", { "X-Request-Id": requestId, ...headers }, body), path));
}

async function apiDelete(path: string, headers: HeadersInit, requestId: string, body?: unknown) {
  return await action(routeArgs(jsonRequest(path, "DELETE", { "X-Request-Id": requestId, ...headers }, body), path.split("?")[0]));
}

async function uploadProfilePhoto(cookie: string, file: File, requestId: string, clientMutationId = `cm_${requestId}`) {
  const formData = new UndiciFormData();
  formData.append("clientMutationId", clientMutationId);
  formData.append("photo", file);
  return await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
    method: "POST",
    headers: { Cookie: cookie, "X-Request-Id": requestId },
    body: formData,
    duplex: "half",
  }) as unknown as Request, "me/photo"));
}

function oauthConnectionFixture(
  userId: string,
  clientId: string,
  resource: string | null,
  scope: string,
  createdAt: Date,
  connectionKey?: string | null,
) {
  return db.oAuthRefreshToken.create({
    data: {
      tokenHash: `refresh-${faker.string.alphanumeric(18)}`,
      userId,
      clientId,
      resource,
      scope,
      createdAt,
      connectionKey,
    },
  });
}

describe("API v1 native account settings", () => {
  let userId: string;
  let email: string;
  let username: string;

  beforeEach(async () => {
    await cleanupDatabase();
    email = faker.internet.email();
    username = `${faker.internet.username()}_${faker.string.alphanumeric(8)}`;
    const user = await createUser(db, email, username, "testPassword123");
    userId = user.id;
  });

  it("persists an explicit disconnect on the durable OAuth grant", async () => {
    const issuer = "http://localhost";
    const admin = await createApiCredential(db, userId, "Connection admin", { scopes: ["tokens:read", "tokens:write"] });
    const client = await db.oAuthClient.create({
      data: { clientName: "Durable connector", redirectUris: "https://client.example/callback", issuer },
    });
    await issueConnectorTokens(db, {
      sessionVersion: 0,
      userId,
      clientId: client.id,
      issuer,
      scope: "kitchen:read",
      resource: "https://spoonjoy.app/mcp",
      persistentMcpResource: "https://spoonjoy.app/mcp",
    });
    const listed = await apiGet("me/connections", { Authorization: `Bearer ${admin.token}` }, "req_durable_connection_list");
    const listedPayload = await readJson(listed);
    const connectionId = listedPayload.data.connections[0].id as string;

    const response = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${admin.token}`,
    }, "req_durable_connection_disconnect");

    expect(response.status).toBe(200);
    await expect(db.oAuthGrant.findFirstOrThrow({ where: { userId, clientId: client.id } }))
      .resolves.toMatchObject({ status: "revoked", statusReason: "disconnect" });
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("serves the signed-in account profile with native-decoded auth methods", async () => {
    await db.user.update({
      where: { id: userId },
      data: { photoUrl: "/photos/profiles/chef/avatar.jpg" },
    });
    await db.oAuth.create({
      data: {
        provider: "google",
        providerUserId: `google-${faker.string.alphanumeric(8)}`,
        providerUsername: "chef@example.com",
        userId,
      },
    });
    await db.userCredential.create({
      data: {
        id: "pk_native_account",
        userId,
        publicKey: new Uint8Array([1, 2, 3]),
        counter: 0n,
        name: "Kitchen Mac",
        transports: "internal",
        createdAt: new Date("2026-06-20T10:00:00.000Z"),
      },
    });
    await db.userCredential.create({
      data: {
        id: "pk_legacy_native_account",
        userId,
        publicKey: new Uint8Array([4, 5, 6]),
        counter: 0n,
        name: null,
        transports: null,
      },
    });
    const cookie = await sessionCookie(userId);

    const response = await apiGet("me", { Cookie: cookie }, "req_me_profile");
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expectEnvelopeHeaders(response, "req_me_profile");
    expect(payload.data).toMatchObject({
      id: userId,
      email: email.toLowerCase(),
      username,
      photoUrl: "https://spoonjoy.app/photos/profiles/chef/avatar.jpg",
      hasPassword: true,
      oauthAccounts: [{ provider: "google", providerUsername: "chef@example.com" }],
    });
    expect(payload.data.passkeys).toEqual(expect.arrayContaining([{
        id: "pk_native_account",
        name: "Kitchen Mac",
        transports: "internal",
        createdAt: "2026-06-20T10:00:00.000Z",
      },
      {
        id: "pk_legacy_native_account",
        name: "Passkey",
        transports: null,
        createdAt: null,
      },
    ]));
  });

  it("reports a self-hosted server's OpenID Connect sign-in as the oidc provider without its issuer", async () => {
    await db.oAuth.create({
      data: {
        provider: "oidc:https://auth.example.test/application/o/spoonjoy/",
        providerUserId: `oidc-${faker.string.alphanumeric(8)}`,
        providerUsername: "chef",
        userId,
      },
    });
    const cookie = await sessionCookie(userId);

    const payload = await readJson(await apiGet("me", { Cookie: cookie }, "req_me_oidc"));

    expect(payload.data.oauthAccounts).toEqual([{ provider: "oidc", providerUsername: "chef" }]);
  });

  it("updates the username with account-write bearer auth, refuses email changes, and rejects collisions", async () => {
    const bearer = await createApiCredential(db, userId, "Native settings writer", { scopes: ["account:write"] });
    const other = await createUser(
      db,
      faker.internet.email(),
      `${faker.internet.username()}_${faker.string.alphanumeric(8)}`,
      "testPassword123",
    );
    const currentEmail = email.toLowerCase();
    const newUsername = `native_${faker.string.alphanumeric(8)}`;

	    // The native app sends the email it shows; an unchanged address (in any case) is accepted.
	    const response = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_profile_update", { clientMutationId: "cm_me_profile_update", email: currentEmail.toUpperCase(), username: newUsername });
	    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expectEnvelopeHeaders(response, "req_me_profile_update");
    expect(payload.data).toMatchObject({
	      id: userId,
	      email: currentEmail,
	      username: newUsername,
	      mutation: { clientMutationId: "cm_me_profile_update", replayed: false },
	    });
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ email: currentEmail, username: newUsername });

	    const noChange = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_profile_no_change", { clientMutationId: "cm_me_profile_no_change", email: currentEmail, username: newUsername });

    expect(noChange.status).toBe(200);

	    // Audit 2026-10-09 finding 2: a token that could change the email could hand the account to
	    // whoever controls the new address. The API refuses any different address, free or taken.
	    const emailChange = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_email_change", { clientMutationId: "cm_me_email_change", email: faker.internet.email(), username: newUsername });
    const emailChangePayload = await readJson(emailChange);

    expect(emailChange.status).toBe(403);
    expect(emailChangePayload).toMatchObject({
      ok: false,
      requestId: "req_me_email_change",
      error: {
        code: "email_change_requires_web",
        message: "Your email can only be changed in Account settings on the Spoonjoy website.",
        details: { field: "email" },
      },
    });

	    const emailConflict = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_email_conflict", { clientMutationId: "cm_me_email_conflict", email: other.email.toUpperCase(), username: newUsername });

    expect(emailConflict.status).toBe(403);
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ email: currentEmail, username: newUsername });

    // A queued username edit can carry an email cached before a change on the web. The username
    // saves and the stale email is ignored, never written.
    const renamed = `${newUsername}x`.slice(0, 30);
    const staleEmail = await apiPatch("me", {
      Authorization: `Bearer ${bearer.token}`,
    }, "req_me_stale_email", { clientMutationId: "cm_me_stale_email", email: faker.internet.email(), username: renamed });
    expect(staleEmail.status).toBe(200);
    expect((await readJson(staleEmail)).data).toMatchObject({ email: currentEmail, username: renamed });
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ email: currentEmail, username: renamed });
    const restored = await apiPatch("me", {
      Authorization: `Bearer ${bearer.token}`,
    }, "req_me_restore_username", { clientMutationId: "cm_me_restore_username", email: currentEmail, username: newUsername });
    expect(restored.status).toBe(200);

	    const usernameConflict = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_username_conflict", { clientMutationId: "cm_me_username_conflict", email: currentEmail, username: other.username });
    const usernameConflictPayload = await readJson(usernameConflict);

    expect(usernameConflict.status).toBe(400);
    expect(usernameConflictPayload).toMatchObject({
      ok: false,
      requestId: "req_me_username_conflict",
      error: { code: "validation_error", details: { field: "username" } },
    });

	    const invalid = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_profile_invalid", { clientMutationId: "cm_me_profile_invalid", email: "not-an-email", username: "" });
    const invalidPayload = await readJson(invalid);

    expect(invalid.status).toBe(400);
    expect(invalidPayload.error).toMatchObject({
      code: "validation_error",
      details: { fields: expect.arrayContaining(["email", "username"]) },
    });

	    const nonStringInvalid = await apiPatch("me", {
	      Authorization: `Bearer ${bearer.token}`,
	    }, "req_me_profile_non_string_invalid", { clientMutationId: "cm_me_profile_non_string_invalid", email: 123, username: 456 });
    const nonStringInvalidPayload = await readJson(nonStringInvalid);

    expect(nonStringInvalid.status).toBe(400);
    expect(nonStringInvalidPayload.error).toMatchObject({
      code: "validation_error",
      details: { fields: expect.arrayContaining(["email", "username"]) },
    });
  });

  it("applies the shared username rule and trims the email on profile updates", async () => {
    const bearer = await createApiCredential(db, userId, "Username rule writer", { scopes: ["account:write"] });
    const auth = { Authorization: `Bearer ${bearer.token}` };
    await createUser(db, `case-${faker.string.alphanumeric(10).toLowerCase()}@example.com`, "Alice_Chef", "testPassword123");
    const idOwner = await db.user.create({
      data: { id: "qa-seeded-chef", email: `seeded-${faker.string.alphanumeric(10).toLowerCase()}@example.com`, username: "qa_seeded" },
    });

    const trimmed = await apiPatch("me", auth, "req_me_rule_trimmed", {
      clientMutationId: "cm_me_rule_trimmed",
      email: `  ${email.toUpperCase()}  `,
      username: "  api_renamed  ",
    });
    expect(trimmed.status).toBe(200);
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ email: email.toLowerCase(), username: "api_renamed" });

    const rejections = [
      { username: "admin/x", message: "Username can only use letters, numbers, periods, underscores and hyphens" },
      { username: "a".repeat(51), message: "Username must be at most 50 characters" },
      { username: "ab", message: "Username must be at least 3 characters" },
      { username: "...", message: "Username must include a letter or a number" },
      { username: "cmg1a2b3c0000d4e5f6g7h8i9", message: "Username can't look like an account ID" },
      { username: "alice_chef", message: "This username is already taken" },
      { username: idOwner.id, message: "This username is already taken" },
    ];
    for (const [index, { username: candidate, message }] of rejections.entries()) {
      const response = await apiPatch("me", auth, `req_me_rule_${index}`, {
        clientMutationId: `cm_me_rule_${index}`,
        email: email.toLowerCase(),
        username: candidate,
      });
      const payload = await readJson(response);
      expect(response.status).toBe(400);
      expect(payload.error).toMatchObject({ code: "validation_error", message, details: { field: "username" } });
    }
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ username: "api_renamed" });

    // An older username that predates the rule can still be sent back unchanged.
    await db.user.update({ where: { id: userId }, data: { username: "legacy chef!" } });
    const legacy = await apiPatch("me", auth, "req_me_rule_legacy", {
      clientMutationId: "cm_me_rule_legacy",
      email: email.toLowerCase(),
      username: " legacy chef! ",
    });
    expect(legacy.status).toBe(200);
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ email: email.toLowerCase(), username: "legacy chef!" });
  });

  it("deletes the replaced profile photo's stored file on a native upload", async () => {
    const cookie = await sessionCookie(userId);
    await db.user.update({ where: { id: userId }, data: { photoUrl: `/photos/profiles/${userId}/1-old.png` } });
    const bucket = { put: async () => undefined, delete: vi.fn(async () => undefined) };
    const formData = new UndiciFormData();
    formData.append("clientMutationId", "cm_me_photo_replace");
    formData.append("photo", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])], "profile.png", { type: "image/png" }));

    const response = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: { Cookie: cookie, "X-Request-Id": "req_me_photo_replace" },
      body: formData,
      duplex: "half",
    }) as unknown as Request, "me/photo", { cloudflare: { env: { PHOTOS: bucket } } }));

    expect(response.status).toBe(200);
    expect(bucket.delete).toHaveBeenCalledWith(`profiles/${userId}/1-old.png`);
    const saved = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(saved.photoUrl).toMatch(new RegExp(`^/photos/profiles/${userId}/`));
  });

  it("reads and updates native notification preferences", async () => {
    const cookie = await sessionCookie(userId);

    const defaults = await apiGet("me/notification-preferences", { Cookie: cookie }, "req_me_notifications_default");
    const defaultsPayload = await readJson(defaults);

    expect(defaults.status).toBe(200);
    expect(defaultsPayload.data).toEqual({
      notifySpoonOnMyRecipe: true,
      notifyForkOfMyRecipe: true,
      notifyCookbookSaveOfMine: true,
      notifyFellowChefOriginCook: true,
    });

	    const update = await apiPatch("me/notification-preferences", { Cookie: cookie }, "req_me_notifications_update", {
	      clientMutationId: "cm_me_notifications_update",
	      notifySpoonOnMyRecipe: false,
	      notifyForkOfMyRecipe: true,
	      notifyCookbookSaveOfMine: false,
      notifyFellowChefOriginCook: true,
    });
    const updatePayload = await readJson(update);

    expect(update.status).toBe(200);
    expectEnvelopeHeaders(update, "req_me_notifications_update");
    expect(updatePayload.data).toEqual({
	      notifySpoonOnMyRecipe: false,
	      notifyForkOfMyRecipe: true,
	      notifyCookbookSaveOfMine: false,
	      notifyFellowChefOriginCook: true,
	      mutation: { clientMutationId: "cm_me_notifications_update", replayed: false },
	    });
    await expect(db.notificationPreference.findUniqueOrThrow({ where: { userId } }))
      .resolves.toMatchObject({
        notifySpoonOnMyRecipe: false,
        notifyForkOfMyRecipe: true,
        notifyCookbookSaveOfMine: false,
        notifyFellowChefOriginCook: true,
      });

	    const persisted = await apiGet("me/notification-preferences", { Cookie: cookie }, "req_me_notifications_persisted");
	    const persistedPayload = await readJson(persisted);

	    expect(persisted.status).toBe(200);
	    expect(persistedPayload.data).toEqual({
	      notifySpoonOnMyRecipe: false,
	      notifyForkOfMyRecipe: true,
	      notifyCookbookSaveOfMine: false,
	      notifyFellowChefOriginCook: true,
	    });

	    const invalid = await apiPatch("me/notification-preferences", { Cookie: cookie }, "req_me_notifications_invalid_boolean", {
	      clientMutationId: "cm_me_notifications_invalid_boolean",
	      notifySpoonOnMyRecipe: "false",
	      notifyForkOfMyRecipe: true,
      notifyCookbookSaveOfMine: false,
      notifyFellowChefOriginCook: true,
    });
    const invalidPayload = await readJson(invalid);

    expect(invalid.status).toBe(400);
    expect(invalidPayload.error).toMatchObject({
      code: "validation_error",
      details: { field: "notifySpoonOnMyRecipe" },
    });
  });

  it("registers, refreshes, and revokes native APNs device registrations", async () => {
    const token = await createApiCredential(db, userId, "Native APNs writer", { scopes: ["account:write"] });
    const auth = { Authorization: `Bearer ${token.token}` };

	    const development = await apiPost("me/apns-devices", auth, "req_me_apns_register_dev", {
	      clientMutationId: "cm_me_apns_register_dev",
	      deviceId: "device-main",
	      platform: "ios",
      environment: "development",
      token: "apns-token-development-secret",
      deviceName: "Kitchen iPhone",
      appVersion: "1.0.0",
    });
    const developmentPayload = await readJson(development);

    expect(development.status).toBe(201);
    expectEnvelopeHeaders(development, "req_me_apns_register_dev");
    expect(developmentPayload.data).toMatchObject({
      created: true,
      device: {
        deviceId: "device-main",
        platform: "ios",
        environment: "development",
        tokenPrefix: "apns-token-d",
        deviceName: "Kitchen iPhone",
        appVersion: "1.0.0",
        revokedAt: null,
	      },
	      mutation: { clientMutationId: "cm_me_apns_register_dev", replayed: false },
	    });
    expect(JSON.stringify(developmentPayload)).not.toContain("development-secret");
    expect(JSON.stringify(developmentPayload)).not.toContain("tokenHash");
    expect(JSON.stringify(developmentPayload)).not.toContain("sealedToken");
    const sealedFor = async (environment: string) => {
      const row = await db.nativePushDevice.findFirstOrThrow({ where: { userId, deviceId: "device-main", environment } });
      return openNativePushToken(nativePushTokenSecret(null), { userId, deviceId: "device-main", platform: "ios", environment }, row.sealedToken);
    };
    await expect(sealedFor("development")).resolves.toBe("apns-token-development-secret");

	    const production = await apiPost("me/apns-devices", auth, "req_me_apns_register_prod", {
	      clientMutationId: "cm_me_apns_register_prod",
	      deviceId: "device-main",
      platform: "ios",
      environment: "production",
      token: "apns-token-production-secret",
    });
    expect(production.status).toBe(201);

	    const refreshed = await apiPost("me/apns-devices", auth, "req_me_apns_refresh_dev", {
	      clientMutationId: "cm_me_apns_refresh_dev",
	      deviceId: "device-main",
      platform: "ios",
      environment: "development",
      token: "apns-token-development-rotated",
      deviceName: "Ari's iPhone",
      appVersion: "1.0.1",
    });
    const refreshedPayload = await readJson(refreshed);

    expect(refreshed.status).toBe(200);
    expect(refreshedPayload.data).toMatchObject({
      created: false,
      device: {
        deviceId: "device-main",
        environment: "development",
        tokenPrefix: "apns-token-d",
        deviceName: "Ari's iPhone",
        appVersion: "1.0.1",
        revokedAt: null,
	      },
	      mutation: { clientMutationId: "cm_me_apns_refresh_dev", replayed: false },
    });
    await expect(db.nativePushDevice.count({ where: { userId, deviceId: "device-main" } })).resolves.toBe(2);
    await expect(sealedFor("development")).resolves.toBe("apns-token-development-rotated");
    await expect(sealedFor("production")).resolves.toBe("apns-token-production-secret");

    const otherUser = await db.user.create({ data: createTestUser() });
    const otherToken = await createApiCredential(db, otherUser.id, "Native APNs transfer writer", { scopes: ["account:write"] });
    const transferred = await apiPost("me/apns-devices", { Authorization: `Bearer ${otherToken.token}` }, "req_me_apns_transfer", {
      clientMutationId: "cm_me_apns_transfer",
      deviceId: "device-other-account",
      platform: "ios",
      environment: "development",
      token: "apns-token-development-rotated",
    });
    const transferredPayload = await readJson(transferred);

    expect(transferred.status).toBe(201);
    expect(transferredPayload.data).toMatchObject({
      created: true,
      device: { deviceId: "device-other-account", revokedAt: null },
    });
    await expect(db.nativePushDevice.count({
      where: {
        userId,
        platform: "ios",
        environment: "development",
        tokenPrefix: "apns-token-d",
        revokedAt: null,
      },
    })).resolves.toBe(0);
    await expect(db.nativePushDevice.findFirstOrThrow({ where: { userId, deviceId: "device-main", environment: "development" } }))
      .resolves.toMatchObject({ revokedAt: expect.any(String), sealedToken: null });
    await expect(db.nativePushDevice.count({
      where: {
        userId: otherUser.id,
        platform: "ios",
        environment: "development",
        tokenPrefix: "apns-token-d",
        revokedAt: null,
      },
    })).resolves.toBe(1);

	    const revoke = await apiDelete("me/apns-devices/device-main?clientMutationId=cm_me_apns_revoke", auth, "req_me_apns_revoke");
    const revokePayload = await readJson(revoke);

    expect(revoke.status).toBe(200);
    expectEnvelopeHeaders(revoke, "req_me_apns_revoke");
    expect(revokePayload.data).toMatchObject({
	      revoked: true,
	      revokedCount: 1,
	      device: { deviceId: "device-main" },
	      mutation: { clientMutationId: "cm_me_apns_revoke", replayed: false },
	    });
    expect(revokePayload.data.devices).toHaveLength(2);
    expect(revokePayload.data.devices.every((device: { revokedAt: string | null }) => device.revokedAt !== null)).toBe(true);
    await expect(db.nativePushDevice.count({ where: { userId, deviceId: "device-main", sealedToken: { not: null } } })).resolves.toBe(0);

	    const alreadyRevoked = await apiDelete("me/apns-devices/device-main", {
	      ...auth,
	      "X-Client-Mutation-Id": "cm_me_apns_revoke_again",
	    }, "req_me_apns_revoke_again");
    const alreadyRevokedPayload = await readJson(alreadyRevoked);
    expect(alreadyRevoked.status).toBe(200);
    expect(alreadyRevokedPayload.data).toMatchObject({ revoked: false, revokedCount: 0 });

	    const invalid = await apiPost("me/apns-devices", auth, "req_me_apns_invalid", {
	      clientMutationId: "cm_me_apns_invalid",
	      deviceId: "device-main",
      platform: "watchos",
      environment: "staging",
      token: "",
      unexpected: true,
    });
    const invalidPayload = await readJson(invalid);
    expect(invalid.status).toBe(400);
    expect(invalidPayload.error).toMatchObject({
      code: "validation_error",
      details: {
        fieldErrors: {
          platform: "platform must be ios, ipados, or macos",
          environment: "environment must be development or production",
          token: "token must be a nonblank string",
          unexpected: "Unknown field",
        },
      },
    });

    const missingRevoke = await apiDelete("me/apns-devices/device-missing", {
      ...auth,
      "X-Client-Mutation-Id": "cm_me_apns_revoke_missing",
    }, "req_me_apns_revoke_missing");
    expect(missingRevoke.status).toBe(404);
    expectEnvelopeHeaders(missingRevoke, "req_me_apns_revoke_missing");
    await expect(readJson(missingRevoke)).resolves.toMatchObject({
      ok: false,
      requestId: "req_me_apns_revoke_missing",
      error: { code: "not_found", status: 404 },
    });
  });

  it("uploads, rejects, and removes native profile photos", async () => {
    const cookie = await sessionCookie(userId);
    const validPhotos = [
      { requestId: "req_me_photo_gif", file: new File([new TextEncoder().encode("GIF89a")], "profile.gif", { type: "image/gif" }), prefix: /^data:image\/gif;base64,/ },
      { requestId: "req_me_photo_gif87a", file: new File([new TextEncoder().encode("GIF87a")], "profile.gif", { type: "image/gif" }), prefix: /^data:image\/gif;base64,/ },
      { requestId: "req_me_photo_png", file: new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])], "profile.png", { type: "image/png" }), prefix: /^data:image\/png;base64,/ },
      { requestId: "req_me_photo_jpeg", file: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])], "profile.jpeg", { type: "image/jpeg" }), prefix: /^data:image\/jpeg;base64,/ },
      { requestId: "req_me_photo_webp", file: new File([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])], "profile.webp", { type: "image/webp" }), prefix: /^data:image\/webp;base64,/ },
    ];

    for (const { requestId, file, prefix } of validPhotos) {
      const upload = await uploadProfilePhoto(cookie, file, requestId);
      const uploadPayload = await readJson(upload);

      expect(upload.status).toBe(200);
      expectEnvelopeHeaders(upload, requestId);
      expect(uploadPayload.data.photoUrl).toMatch(prefix);
      await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
        .resolves.toMatchObject({ photoUrl: uploadPayload.data.photoUrl });
    }

	    const invalidFormData = new UndiciFormData();
	    invalidFormData.append("clientMutationId", "cm_me_photo_invalid");
	    invalidFormData.append("photo", new File(["hello"], "notes.txt", { type: "text/plain" }));
    const invalid = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: { Cookie: cookie, "X-Request-Id": "req_me_photo_invalid" },
      body: invalidFormData,
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const invalidPayload = await readJson(invalid);

    expect(invalid.status).toBe(400);
    expect(invalidPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

	    const missingFormData = new UndiciFormData();
	    missingFormData.append("clientMutationId", "cm_me_photo_missing");
    const missing = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: { Cookie: cookie, "X-Request-Id": "req_me_photo_missing" },
      body: missingFormData,
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const missingPayload = await readJson(missing);

    expect(missing.status).toBe(400);
    expect(missingPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo", reason: "missing" } });

    const noBody = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
	      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded", "X-Client-Mutation-Id": "cm_me_photo_no_body", "X-Request-Id": "req_me_photo_no_body" },
    }) as unknown as Request, "me/photo"));
    const noBodyPayload = await readJson(noBody);

    expect(noBody.status).toBe(400);
    expect(noBodyPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo", reason: "missing" } });

	    const urlEncodedBytes = new TextEncoder().encode("clientMutationId=cm_me_photo_streamed_with_length&photo=");
    const streamedWithLength = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(urlEncodedBytes.byteLength),
        "X-Request-Id": "req_me_photo_streamed_with_length",
      },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(urlEncodedBytes);
          controller.close();
        },
      }),
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const streamedWithLengthPayload = await readJson(streamedWithLength);

    expect(streamedWithLength.status).toBe(400);
    expect(streamedWithLengthPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo", reason: "missing" } });

    const spoofed = await uploadProfilePhoto(
      cookie,
      new File(["hello"], "fake.png", { type: "image/png" }),
      "req_me_photo_spoofed",
    );
    const spoofedPayload = await readJson(spoofed);

    expect(spoofed.status).toBe(400);
    expect(spoofedPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

    // "GIF8" alone is not a GIF header: the full GIF87a or GIF89a signature is required.
    const truncatedGif = await uploadProfilePhoto(
      cookie,
      new File([new TextEncoder().encode("GIF8<html>")], "fake.gif", { type: "image/gif" }),
      "req_me_photo_truncated_gif",
    );
    const truncatedGifPayload = await readJson(truncatedGif);

    expect(truncatedGif.status).toBe(400);
    expect(truncatedGifPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

    const unknownTypeUpload = await uploadProfilePhoto(
      cookie,
      new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])], "profile.bin", { type: "application/octet-stream" }),
      "req_me_photo_octet",
    );
    const unknownTypePayload = await readJson(unknownTypeUpload);

    expect(unknownTypeUpload.status).toBe(200);
    expect(unknownTypePayload.data.photoUrl).toMatch(/^data:image\/jpeg;base64,/);

    const wrongDeclaredType = await uploadProfilePhoto(
      cookie,
      new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])], "profile.png", { type: "image/png" }),
      "req_me_photo_wrong_declared_type",
    );
    const wrongDeclaredPayload = await readJson(wrongDeclaredType);

    expect(wrongDeclaredType.status).toBe(400);
    expect(wrongDeclaredPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

    const oversized = await uploadProfilePhoto(
      cookie,
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" }),
      "req_me_photo_oversized",
    );
    const oversizedPayload = await readJson(oversized);

    expect(oversized.status).toBe(400);
    expect(oversizedPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

	    const oversizedDeclared = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
	      method: "POST",
	      headers: { Cookie: cookie, "Content-Length": String(6 * 1024 * 1024), "X-Client-Mutation-Id": "cm_me_photo_declared_oversized", "X-Request-Id": "req_me_photo_declared_oversized" },
	      body: new UndiciFormData(),
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const oversizedDeclaredPayload = await readJson(oversizedDeclared);

    expect(oversizedDeclared.status).toBe(400);
    expect(oversizedDeclaredPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

    const oversizedChunked = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: {
	        Cookie: cookie,
	        "Content-Type": "multipart/form-data; boundary=spoonjoy-native-boundary",
	        "X-Client-Mutation-Id": "cm_me_photo_chunked_oversized",
	        "X-Request-Id": "req_me_photo_chunked_oversized",
      },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(6 * 1024 * 1024));
          controller.close();
        },
      }),
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const oversizedChunkedPayload = await readJson(oversizedChunked);

    expect(oversizedChunked.status).toBe(400);
    expect(oversizedChunkedPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

    const cancelRejectingOversized = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/me/photo", {
      method: "POST",
      headers: {
	        Cookie: cookie,
	        "Content-Type": "multipart/form-data; boundary=spoonjoy-native-boundary",
	        "X-Client-Mutation-Id": "cm_me_photo_cancel_rejecting_oversized",
	        "X-Request-Id": "req_me_photo_cancel_rejecting_oversized",
      },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(6 * 1024 * 1024));
        },
        cancel() {
          return Promise.reject(new Error("cancel rejected"));
        },
      }),
      duplex: "half",
    }) as unknown as Request, "me/photo"));
    const cancelRejectingPayload = await readJson(cancelRejectingOversized);

    expect(cancelRejectingOversized.status).toBe(400);
    expect(cancelRejectingPayload.error).toMatchObject({ code: "validation_error", details: { field: "photo" } });

	    const remove = await apiDelete("me/photo?clientMutationId=cm_me_photo_remove", { Cookie: cookie }, "req_me_photo_remove");
    const removePayload = await readJson(remove);

    expect(remove.status).toBe(200);
	    expect(removePayload.data).toMatchObject({
	      photoUrl: null,
	      mutation: { clientMutationId: "cm_me_photo_remove", replayed: false },
	    });
    await expect(db.user.findUniqueOrThrow({ where: { id: userId } }))
      .resolves.toMatchObject({ photoUrl: null });

    await db.user.update({
      where: { id: userId },
      data: { photoUrl: `/photos/profiles/${userId}/avatar.jpg` },
    });
    const deleteCalls: (string | string[])[] = [];
	    const removeWithEnv = await action(routeArgs(jsonRequest("me/photo", "DELETE", {
	      Cookie: cookie,
	      "X-Request-Id": "req_me_photo_remove_with_env",
	    }, { clientMutationId: "cm_me_photo_remove_with_env" }), "me/photo", {
      cloudflare: {
        env: {
          POSTHOG_KEY: "ph_test",
          PHOTOS: { delete: async (key: string | string[]) => { deleteCalls.push(key); } },
        },
      },
    }));
    const removeWithEnvPayload = await readJson(removeWithEnv);

    expect(removeWithEnv.status).toBe(200);
	    expect(removeWithEnvPayload.data).toMatchObject({
	      photoUrl: null,
	      mutation: { clientMutationId: "cm_me_photo_remove_with_env", replayed: false },
	    });
	    // The removed photo's size variants go with it.
	    expect(deleteCalls).toEqual([
	      `profiles/${userId}/avatar.jpg`,
	      [256, 512, 1024, 1536].map((width) => `variants/w${width}/profiles/${userId}/avatar.jpg.webp`),
	    ]);
	  });

	  it("replays idempotent native account mutations and rejects body conflicts", async () => {
	    const bearer = await createApiCredential(db, userId, "Native account idempotency", { scopes: ["account:write"] });
	    const auth = { Authorization: `Bearer ${bearer.token}` };
	    const cookie = await sessionCookie(userId);
	    const profileBody = {
	      clientMutationId: "cm_account_profile_replay",
	      email: email.toUpperCase(),
	      username: `native_replay_${faker.string.alphanumeric(8)}`,
	    };

	    const profile = await apiPatch("me", auth, "req_account_profile_first", profileBody);
	    const profileReplay = await apiPatch("me", auth, "req_account_profile_replay", profileBody);
	    const profileConflict = await apiPatch("me", auth, "req_account_profile_conflict", {
	      ...profileBody,
	      username: `native_conflict_${faker.string.alphanumeric(8)}`,
	    });
	    const profilePayload = await readJson(profile);
	    const profileReplayPayload = await readJson(profileReplay);
	    const profileConflictPayload = await readJson(profileConflict);

	    expect(profile.status).toBe(200);
	    expect(profilePayload.data.mutation).toEqual({ clientMutationId: "cm_account_profile_replay", replayed: false });
	    expect(profileReplay.status).toBe(200);
	    expect(profileReplayPayload).toMatchObject({
	      requestId: "req_account_profile_replay",
	      data: {
	        email: profileBody.email.toLowerCase(),
	        username: profileBody.username,
	        mutation: { clientMutationId: "cm_account_profile_replay", replayed: true },
	      },
	    });
	    expect(profileConflict.status).toBe(409);
	    expect(profileConflictPayload.error.code).toBe("idempotency_conflict");

	    const preferencesBody = {
	      clientMutationId: "cm_account_preferences_replay",
	      notifySpoonOnMyRecipe: false,
	      notifyForkOfMyRecipe: false,
	      notifyCookbookSaveOfMine: true,
	      notifyFellowChefOriginCook: false,
	    };
	    const preferences = await apiPatch("me/notification-preferences", { Cookie: cookie }, "req_account_preferences_first", preferencesBody);
	    const preferencesReplay = await apiPatch("me/notification-preferences", { Cookie: cookie }, "req_account_preferences_replay", preferencesBody);
	    const preferencesPayload = await readJson(preferences);
	    const preferencesReplayPayload = await readJson(preferencesReplay);

	    expect(preferences.status).toBe(200);
	    expect(preferencesPayload.data.mutation).toEqual({ clientMutationId: "cm_account_preferences_replay", replayed: false });
	    expect(preferencesReplay.status).toBe(200);
	    expect(preferencesReplayPayload.data.mutation).toEqual({ clientMutationId: "cm_account_preferences_replay", replayed: true });

    const photoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const photoFile = (name = "profile.png") => new File([photoBytes], name, { type: "image/png" });
    const photo = await uploadProfilePhoto(cookie, photoFile(), "req_account_photo_first", "cm_account_photo_replay");
    const photoReplay = await uploadProfilePhoto(cookie, photoFile("renamed-staged-profile.png"), "req_account_photo_replay", "cm_account_photo_replay");
	    const photoPayload = await readJson(photo);
	    const photoReplayPayload = await readJson(photoReplay);

	    expect(photo.status).toBe(200);
	    expect(photoPayload.data.mutation).toEqual({ clientMutationId: "cm_account_photo_replay", replayed: false });
	    expect(photoReplay.status).toBe(200);
	    expect(photoReplayPayload.data).toMatchObject({
	      photoUrl: photoPayload.data.photoUrl,
	      mutation: { clientMutationId: "cm_account_photo_replay", replayed: true },
	    });

	    const photoRemove = await apiDelete("me/photo?clientMutationId=cm_account_photo_remove_replay", { Cookie: cookie }, "req_account_photo_remove_first");
	    const photoRemoveReplay = await apiDelete("me/photo?clientMutationId=cm_account_photo_remove_replay", { Cookie: cookie }, "req_account_photo_remove_replay");
	    const photoRemovePayload = await readJson(photoRemove);
	    const photoRemoveReplayPayload = await readJson(photoRemoveReplay);

	    expect(photoRemove.status).toBe(200);
	    expect(photoRemovePayload.data.mutation).toEqual({ clientMutationId: "cm_account_photo_remove_replay", replayed: false });
	    expect(photoRemoveReplay.status).toBe(200);
	    expect(photoRemoveReplayPayload.data.mutation).toEqual({ clientMutationId: "cm_account_photo_remove_replay", replayed: true });

	    const apnsBody = {
	      clientMutationId: "cm_account_apns_replay",
	      deviceId: "device-replay",
	      platform: "ios",
	      environment: "development",
	      token: "apns-token-replay-secret",
	      deviceName: "Replay iPhone",
	    };
	    const apns = await apiPost("me/apns-devices", auth, "req_account_apns_first", apnsBody);
	    const apnsReplay = await apiPost("me/apns-devices", auth, "req_account_apns_replay", apnsBody);
	    const apnsPayload = await readJson(apns);
	    const apnsReplayPayload = await readJson(apnsReplay);

	    expect(apns.status).toBe(201);
	    expect(apnsPayload.data.mutation).toEqual({ clientMutationId: "cm_account_apns_replay", replayed: false });
	    expect(apnsReplay.status).toBe(201);
	    expect(apnsReplayPayload.data).toMatchObject({
	      created: true,
	      device: { deviceId: "device-replay", deviceName: "Replay iPhone" },
	      mutation: { clientMutationId: "cm_account_apns_replay", replayed: true },
	    });
	    await expect(db.nativePushDevice.count({ where: { userId, deviceId: "device-replay" } })).resolves.toBe(1);

	    const apnsRevoke = await apiDelete("me/apns-devices/device-replay", {
	      ...auth,
	      "X-Client-Mutation-Id": "cm_account_apns_revoke_replay",
	    }, "req_account_apns_revoke_first");
	    const apnsRevokeReplay = await apiDelete("me/apns-devices/device-replay", {
	      ...auth,
	      "X-Client-Mutation-Id": "cm_account_apns_revoke_replay",
	    }, "req_account_apns_revoke_replay");
	    const apnsRevokePayload = await readJson(apnsRevoke);
	    const apnsRevokeReplayPayload = await readJson(apnsRevokeReplay);

	    expect(apnsRevoke.status).toBe(200);
	    expect(apnsRevokePayload.data.mutation).toEqual({ clientMutationId: "cm_account_apns_revoke_replay", replayed: false });
	    expect(apnsRevokeReplay.status).toBe(200);
	    expect(apnsRevokeReplayPayload.data.mutation).toEqual({ clientMutationId: "cm_account_apns_revoke_replay", replayed: true });
	  });

  it("lists and disconnects OAuth app connections with opaque native IDs", async () => {
    const issuer = "http://localhost";
    const otherIssuer = "https://other.example";
    const token = await createApiCredential(db, userId, "Native token admin", { scopes: ["tokens:read", "tokens:write"] });
    const client = await db.oAuthClient.create({
      data: {
        clientName: "Meal\u202e\u0000 planner",
        redirectUris: JSON.stringify(["https://client.example/callback"]),
      },
    });
    await oauthConnectionFixture(userId, client.id, "https://spoonjoy.app/mcp", "shopping_list:read", new Date("2026-06-22T10:00:00.000Z"));
    await oauthConnectionFixture(userId, client.id, "https://spoonjoy.app/mcp", "cookbooks:read", new Date("2026-06-22T10:00:00.000Z"));
    await oauthConnectionFixture(userId, client.id, "https://spoonjoy.app/mcp", "recipes:read shopping_list:write", new Date("2026-06-21T10:00:00.000Z"));
    const access = await createApiCredential(db, userId, "Meal planner access", {
      scopes: ["shopping_list:read"],
      oauthClientId: client.id,
      oauthIssuer: issuer,
      oauthResource: "https://spoonjoy.app/mcp",
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.oAuthRefreshToken.create({
      data: {
        tokenHash: `refresh-${faker.string.alphanumeric(18)}`,
        userId,
        clientId: client.id,
        issuer: otherIssuer,
        resource: "https://spoonjoy.app/mcp",
        scope: "account:read",
        createdAt: new Date("2026-06-20T12:00:00.000Z"),
      },
    });
    const otherAccess = await createApiCredential(db, userId, "Meal planner other issuer", {
      scopes: ["account:read"],
      oauthClientId: client.id,
      oauthIssuer: otherIssuer,
      oauthResource: "https://spoonjoy.app/mcp",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const missingClientId = `cm_missing_${faker.string.alphanumeric(8)}`;
    await oauthConnectionFixture(userId, missingClientId, null, "account:read", new Date("2026-06-20T10:00:00.000Z"));
    await createApiCredential(db, userId, "Missing client access", {
      scopes: ["account:read"],
      oauthClientId: missingClientId,
      oauthResource: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const unnamedClient = await db.oAuthClient.create({
      data: { clientName: null, redirectUris: "https://unnamed.example/callback" },
    });
    await oauthConnectionFixture(
      userId,
      unnamedClient.id,
      null,
      "recipes:read",
      new Date("2026-06-19T10:00:00.000Z"),
    );

    const response = await apiGet("me/connections", {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connections");
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expectEnvelopeHeaders(response, "req_me_connections");
    expect(payload.data.connections).toEqual([expect.objectContaining({
      id: expect.stringMatching(/^conn_[A-Za-z0-9_-]+$/),
      clientId: client.id,
      clientName: "Meal planner",
      issuer,
      resource: "https://spoonjoy.app/mcp",
      scopes: ["cookbooks:read", "recipes:read", "shopping_list:read", "shopping_list:write"],
      createdAt: "2026-06-21T10:00:00.000Z",
      refreshTokenCount: 3,
      accessTokenCount: 1,
    }), expect.objectContaining({
      clientId: client.id,
      clientName: "Meal planner",
      issuer: otherIssuer,
      resource: "https://spoonjoy.app/mcp",
      scopes: ["account:read"],
      refreshTokenCount: 1,
      accessTokenCount: 1,
    }), expect.objectContaining({
      clientId: unnamedClient.id,
      clientName: unnamedClient.id,
      issuer: "http://localhost",
      resource: null,
      scopes: ["recipes:read"],
      refreshTokenCount: 1,
      accessTokenCount: 0,
    })]);

    type NativeConnectionSummary = {
      id: string;
      clientId: string;
      issuer: string;
      resource: string | null;
    };
    const connections = payload.data.connections as NativeConnectionSummary[];
    const primaryConnection = connections.find((connection) =>
      connection.clientId === client.id
      && connection.issuer === issuer
      && connection.resource === "https://spoonjoy.app/mcp");
    const otherConnection = connections.find((connection) =>
      connection.clientId === client.id
      && connection.issuer === otherIssuer
      && connection.resource === "https://spoonjoy.app/mcp");

    expect(primaryConnection).toBeDefined();
    expect(otherConnection).toBeDefined();
    expect(otherConnection!.id).not.toBe(primaryConnection!.id);
    const connectionId = primaryConnection!.id;
    const malformedPrefix = await apiDelete("me/connections/not-a-connection", {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_bad_prefix");

    expect(malformedPrefix.status).toBe(404);

    const wrongShapeId = `conn_${Buffer.from(JSON.stringify({
      clientId: 123,
      resource: null,
      connectionKey: "bad",
    })).toString("base64url")}`;
    const wrongShape = await apiDelete(`me/connections/${wrongShapeId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_wrong_shape");

    expect(wrongShape.status).toBe(404);

    const invalidResourceId = `conn_${Buffer.from(JSON.stringify({
      clientId: "client-with-invalid-resource",
      issuer,
      resource: 123,
      connectionKey: "bad-resource",
    })).toString("base64url")}`;
    const invalidResource = await apiDelete(`me/connections/${invalidResourceId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_invalid_resource");

    expect(invalidResource.status).toBe(404);

    const oversizedId = `conn_${Buffer.from(JSON.stringify({
      clientId: client.id,
      issuer,
      resource: null,
      connectionKeys: Array.from({ length: 33 }, (_, index) => `ocn_${index}`),
    })).toString("base64url")}`;
    const oversized = await apiDelete(`me/connections/${oversizedId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_oversized");

    expect(oversized.status).toBe(404);

    const missingSnapshotId = `conn_${Buffer.from(JSON.stringify({
      clientId: client.id,
      issuer,
      resource: "https://spoonjoy.app/mcp",
      connectionKeys: ["ocn_missing"],
    })).toString("base64url")}`;
    const missingSnapshot = await apiDelete(`me/connections/${missingSnapshotId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_missing_snapshot");
    expect(missingSnapshot.status).toBe(404);

    const missingKeysId = `conn_${Buffer.from(JSON.stringify({
      clientId: client.id,
      issuer,
      resource: null,
    })).toString("base64url")}`;
    const missingKeys = await apiDelete(`me/connections/${missingKeysId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_missing_keys");
    expect(missingKeys.status).toBe(404);

    const accessRevokeError = new Error("access revoke failed");
    const accessRevoke = vi.spyOn(db.apiCredential, "updateMany")
      .mockRejectedValueOnce(accessRevokeError);
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_me_connection_partial_disconnect",
      method: "DELETE",
      path: `/api/v1/me/connections/${connectionId}`,
      error: {
        name: accessRevokeError.name,
        message: accessRevokeError.message,
        stack: accessRevokeError.stack,
      },
    });
    const partialDisconnect = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_partial_disconnect");

    expect(partialDisconnect.status).toBe(500);
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, issuer, revokedAt: null } })).resolves.toBe(0);
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: access.credential.id } }))
      .resolves.toMatchObject({ revokedAt: null });
    const revokedRefresh = await db.oAuthRefreshToken.findFirstOrThrow({
      where: { userId, clientId: client.id, issuer, revokedAt: { not: null } },
      orderBy: { revokedAt: "desc" },
    });
    const laterConnectionKey = `ocn_${faker.string.alphanumeric(16)}`;
    const laterRefresh = await oauthConnectionFixture(
      userId,
      client.id,
      "https://spoonjoy.app/mcp",
      "shopping_list:read",
      new Date(),
      laterConnectionKey,
    );
    await db.oAuthRefreshToken.update({ where: { id: laterRefresh.id }, data: { issuer } });
    const laterAccess = await createApiCredential(db, userId, "Meal planner reconnect", {
      scopes: ["shopping_list:read"],
      oauthClientId: client.id,
      oauthIssuer: issuer,
      oauthResource: "https://spoonjoy.app/mcp",
      oauthConnectionKey: laterConnectionKey,
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    });
    const sameSecond = new Date(Math.floor(revokedRefresh.revokedAt!.getTime() / 1_000) * 1_000);
    await db.apiCredential.update({
      where: { id: laterAccess.credential.id },
      data: { createdAt: sameSecond },
    });
    accessRevoke.mockRestore();

    const disconnect = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_disconnect");
    const disconnectPayload = await readJson(disconnect);

    expect(disconnect.status).toBe(200);
    expect(disconnectPayload.data).toMatchObject({ disconnected: true, connectionId });
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, issuer, revokedAt: null } })).resolves.toBe(1);
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, issuer: otherIssuer, revokedAt: null } })).resolves.toBe(1);
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: access.credential.id } }))
      .resolves.toMatchObject({ revokedAt: expect.any(Date) });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: laterAccess.credential.id } }))
      .resolves.toMatchObject({ revokedAt: null });
    await expect(db.oAuthRefreshToken.findUniqueOrThrow({ where: { id: laterRefresh.id } }))
      .resolves.toMatchObject({ revokedAt: null });
    await expect(db.apiCredential.findUniqueOrThrow({ where: { id: otherAccess.credential.id } }))
      .resolves.toMatchObject({ revokedAt: null });

    const repeated = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_repeat");

    expect(repeated.status).toBe(200);

    const newestRefresh = await oauthConnectionFixture(userId, client.id, "https://spoonjoy.app/mcp", "shopping_list:read", new Date("2026-06-23T10:00:00.000Z"));
    await db.oAuthRefreshToken.update({ where: { id: newestRefresh.id }, data: { issuer } });
    const staleDisconnect = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_stale");

    expect(staleDisconnect.status).toBe(200);
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, issuer, revokedAt: null } })).resolves.toBe(2);
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, issuer: otherIssuer, revokedAt: null } })).resolves.toBe(1);
  });

  it("keeps OAuth app connection IDs stable across refresh rotation", async () => {
    const token = await createApiCredential(db, userId, "Native token admin", { scopes: ["tokens:read", "tokens:write"] });
    const client = await db.oAuthClient.create({
      data: {
        clientName: "Meal planner",
        redirectUris: JSON.stringify(["https://client.example/callback"]),
      },
    });
    const original = await oauthConnectionFixture(userId, client.id, null, "account:read", new Date("2026-06-21T10:00:00.000Z"));

    const response = await apiGet("me/connections", {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_before_rotation");
    const payload = await readJson(response);
    const connectionId = payload.data.connections[0].id;

    await db.oAuthRefreshToken.update({
      where: { id: original.id },
      data: { revokedAt: new Date("2026-06-22T10:00:00.000Z") },
    });
    await oauthConnectionFixture(userId, client.id, null, "account:read", new Date("2026-06-22T10:00:01.000Z"), original.id);
    await db.oAuthRefreshToken.updateMany({
      where: { userId, clientId: client.id, revokedAt: null },
      data: { issuer: "http://localhost" },
    });

    const disconnect = await apiDelete(`me/connections/${connectionId}`, {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_after_rotation");
    const disconnectPayload = await readJson(disconnect);

    expect(disconnect.status).toBe(200);
    expect(disconnectPayload.data).toMatchObject({ disconnected: true, connectionId });
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, revokedAt: null } })).resolves.toBe(0);
  });

  it("partitions and disconnects OAuth groups larger than one safe query batch", async () => {
    const issuer = "http://localhost";
    const token = await createApiCredential(db, userId, "Native token admin", { scopes: ["tokens:read", "tokens:write"] });
    const client = await db.oAuthClient.create({
      data: {
        clientName: "Many grants",
        redirectUris: JSON.stringify(["https://client.example/callback"]),
        issuer,
      },
    });
    await db.oAuthRefreshToken.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        tokenHash: `refresh-api-batch-${index}-${faker.string.alphanumeric(8)}`,
        userId,
        clientId: client.id,
        issuer,
        scope: "shopping_list:read",
        resource: null,
        connectionKey: `ocn_api_batch_${String(index).padStart(3, "0")}`,
      })),
    });
    const listed = await apiGet("me/connections", {
      Authorization: `Bearer ${token.token}`,
    }, "req_me_connection_batches");
    const payload = await readJson(listed);
    const batches = (payload.data.connections as Array<{ id: string; clientId: string; refreshTokenCount: number }>)
      .filter((connection) => connection.clientId === client.id);

    expect(batches.map((batch) => batch.refreshTokenCount)).toEqual([32, 32, 32, 5]);
    const laterConnectionKey = "ocn_api_batch_000_extra";
    const laterRefresh = await db.oAuthRefreshToken.create({
      data: {
        tokenHash: `refresh-api-later-${faker.string.alphanumeric(8)}`,
        userId,
        clientId: client.id,
        issuer,
        scope: "shopping_list:read",
        resource: null,
        connectionKey: laterConnectionKey,
      },
    });
    for (const [index, batch] of batches.entries()) {
      const disconnected = await apiDelete(`me/connections/${batch.id}`, {
        Authorization: `Bearer ${token.token}`,
      }, `req_me_connection_batch_${index}`);
      expect(disconnected.status).toBe(200);
    }
    await expect(db.oAuthRefreshToken.findUniqueOrThrow({ where: { id: laterRefresh.id } }))
      .resolves.toMatchObject({ revokedAt: null });
    await expect(db.oAuthRefreshToken.count({ where: { userId, clientId: client.id, revokedAt: null } }))
      .resolves.toBe(1);
  });

  it("enforces authentication and native settings scopes", async () => {
    const noAuth = await apiGet("me", {}, "req_me_no_auth");
    const narrow = await createApiCredential(db, userId, "Recipe reader", { scopes: ["recipes:read"] });
    const wrongScope = await apiGet("me", {
      Authorization: `Bearer ${narrow.token}`,
    }, "req_me_wrong_scope");
    const kitchen = await createApiCredential(db, userId, "Kitchen-only native client", { scopes: ["kitchen:read", "kitchen:write"] });
    const kitchenWrongScope = await apiGet("me", {
      Authorization: `Bearer ${kitchen.token}`,
    }, "req_me_kitchen_wrong_scope");
    const account = await createApiCredential(db, userId, "Account reader", { scopes: ["account:read"] });
    const accountRead = await apiGet("me", {
      Authorization: `Bearer ${account.token}`,
    }, "req_me_account_read");
    const connectionWrongScope = await apiGet("me/connections", {
      Authorization: `Bearer ${narrow.token}`,
    }, "req_me_connections_wrong_scope");

    expect(noAuth.status).toBe(401);
    await expect(readJson(noAuth)).resolves.toMatchObject({
      ok: false,
      error: { code: "authentication_required" },
    });
    expect(wrongScope.status).toBe(403);
    await expect(readJson(wrongScope)).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_scope", message: "Missing required scope: account:read" },
    });
    expect(kitchenWrongScope.status).toBe(403);
    await expect(readJson(kitchenWrongScope)).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_scope", message: "Missing required scope: account:read" },
    });
    expect(accountRead.status).toBe(200);
    expect(connectionWrongScope.status).toBe(403);
    await expect(readJson(connectionWrongScope)).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_scope", message: "Missing required scope: tokens:read" },
    });
  });
});
