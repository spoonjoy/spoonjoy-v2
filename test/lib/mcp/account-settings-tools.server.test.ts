// @vitest-environment node
// A person's own account settings, for their agent: which notifications they get, their username and profile photo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { receivePhotoUpload } from "~/lib/photo-upload-link.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

const SECRET = "account-settings-tools-secret";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const BASE64 = { imageBase64: Buffer.from(PNG).toString("base64"), mimeType: "image/png", filename: "me.png" };
const ALL_ON = { cooks: true, forks: true, cookbookSaves: true, fellowChefFirstCooks: true };

function memoryBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    put: vi.fn(async (key: string, value: Blob | ArrayBuffer | Uint8Array) => {
      objects.set(key, value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new Uint8Array(value));
    }),
    get: vi.fn(async (key: string) => objects.has(key) ? { body: new Blob([objects.get(key)! as BlobPart]).stream() } : null),
    delete: vi.fn(async (key: string) => { objects.delete(key); }),
  };
}

describe("account settings tools", () => {
  beforeEach(cleanupDatabase);
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  async function chef({ scopes = ["account:read", "account:write"], env = {} as object | null } = {}) {
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Settings", { scopes });
    const bucket = memoryBucket();
    const context = {
      db,
      principal: await authenticateApiToken(db, token),
      env: env && { SPOONJOY_BASE_URL: "https://spoonjoy.test", SESSION_SECRET: SECRET, ...env },
      bucket: bucket as unknown as R2Bucket,
    } as SpoonjoyMcpContext;
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callSpoonjoyMcpTool(name, args, context));
    const upload = async () => {
      const { uploadId, putUrl } = await call("start_photo_upload") as { uploadId: string; putUrl: string };
      const sent = await receivePhotoUpload(db, { request: new Request(putUrl, { method: "PUT", body: PNG }), uploadId, secret: SECRET, bucket: context.bucket });
      expect(sent.status).toBe(200);
      return uploadId;
    };
    const photoUrl = async () => (await db.user.findUniqueOrThrow({ where: { id: user.id } })).photoUrl;
    return { user, bucket, call, upload, photoUrl };
  }

  describe("notifications", () => {
    it("changes only the kinds named, for the caller alone", async () => {
      const [ann, ben] = [await chef(), await chef()];
      const note = expect.stringContaining("https://spoonjoy.test/account/settings");
      expect(await ann.call("get_notification_settings")).toEqual({ settings: ALL_ON, registeredDevices: 0, note });

      expect(await ann.call("update_notification_settings", { forks: false })).toEqual({ settings: { ...ALL_ON, forks: false }, registeredDevices: 0, note });
      await ann.call("update_notification_settings", { fellowChefFirstCooks: false, cooks: true });

      expect((await ann.call("get_notification_settings")).settings).toEqual({ ...ALL_ON, forks: false, fellowChefFirstCooks: false });
      expect((await ben.call("get_notification_settings")).settings).toEqual(ALL_ON);
    });

    it("refuses a call that names no kind, or gives one something other than true or false", async () => {
      const ann = await chef();
      await expect(ann.call("update_notification_settings")).rejects.toMatchObject({ status: 400, message: expect.stringContaining("cooks, forks, cookbookSaves, fellowChefFirstCooks") });
      await expect(ann.call("update_notification_settings", { cooks: "off" })).rejects.toMatchObject({ status: 400, message: "cooks must be a boolean" });
      expect(await db.notificationPreference.count()).toBe(0);
    });

    it("counts Apple devices only when they can be sent to", async () => {
      async function withDevices(env: object) {
        const ann = await chef({ env });
        await db.pushSubscription.create({ data: { userId: ann.user.id, endpoint: `https://push.test/${ann.user.id}`, p256dh: "p", authSecret: "a" } });
        const device = { userId: ann.user.id, platform: "ios", environment: "production", tokenPrefix: "t" };
        await db.nativePushDevice.create({ data: { ...device, deviceId: "phone", tokenHash: "1", sealedToken: "sealed" } });
        await db.nativePushDevice.create({ data: { ...device, deviceId: "signed-out", tokenHash: "2", sealedToken: "sealed", revokedAt: "2026-12-01T00:00:00.000Z" } });
        await db.nativePushDevice.create({ data: { ...device, deviceId: "no-token", tokenHash: "3" } });
        return ann.call("get_notification_settings");
      }
      expect(await withDevices({})).toEqual({ settings: ALL_ON, registeredDevices: 1 });
      expect(await withDevices({ SPOONJOY_PUSH_RELAY_KEY: "relay-key" })).toEqual({ settings: ALL_ON, registeredDevices: 2 });
    });

    it("reads the defaults for an owner email with no account, and makes none", async () => {
      const answer = JSON.parse(await callSpoonjoyMcpTool("get_notification_settings", { ownerEmail: "nobody@example.com" }, { db, env: null } as SpoonjoyMcpContext));
      expect(answer).toMatchObject({ settings: ALL_ON, registeredDevices: 0 });
      expect(await db.user.count()).toBe(0);
    });
  });

  describe("username", () => {
    it("changes it, and says so again without changing anything", async () => {
      const ann = await chef();
      const answer = await ann.call("change_username", { username: " ann.cooks " });
      expect(answer).toEqual({
        changed: true,
        username: "ann.cooks",
        previousUsername: ann.user.username,
        profileUrl: "https://spoonjoy.test/users/ann.cooks",
        note: expect.stringContaining(`/users/${ann.user.username} no longer`),
      });
      expect(await db.user.findUniqueOrThrow({ where: { id: ann.user.id } })).toMatchObject({ username: "ann.cooks", email: ann.user.email });
      expect(await ann.call("change_username", { username: "ann.cooks" })).toMatchObject({ changed: false, username: "ann.cooks" });
    });

    it("refuses a taken or malformed name and keeps the old one", async () => {
      const [ann, ben] = [await chef(), await chef()];
      await expect(ann.call("change_username", { username: ben.user.username.toUpperCase() })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("is taken. Nothing changed.") });
      await expect(ann.call("change_username", { username: "ann cooks" })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Nothing changed.") });
      expect((await db.user.findUniqueOrThrow({ where: { id: ann.user.id } })).username).toBe(ann.user.username);
    });
  });

  describe("profile photo", () => {
    it("takes an uploaded photo from a connection that may only change the account, and deletes the one it replaces", async () => {
      const ann = await chef();
      const answer = await ann.call("set_profile_photo", { uploadId: await ann.upload() });
      const first = await ann.photoUrl();
      expect(first).toMatch(new RegExp(`^/photos/profiles/${ann.user.id}/uploads/.+\\.png$`));
      expect(answer).toEqual({ photoUrl: `https://spoonjoy.test${first}`, replacedPrevious: false, profileUrl: `https://spoonjoy.test/users/${ann.user.username}` });

      expect(await ann.call("set_profile_photo", BASE64)).toMatchObject({ replacedPrevious: true });
      const second = await ann.photoUrl();
      expect([...ann.bucket.objects.keys()]).toEqual([second!.replace("/photos/", "")]);

      await expect(ann.call("upload_recipe_image", BASE64)).rejects.toMatchObject({ status: 403 });
    });

    it("keeps the photo they had, and the upload, when saving the account fails", async () => {
      const ann = await chef();
      await ann.call("set_profile_photo", BASE64);
      const before = await ann.photoUrl();
      const kept = before!.replace("/photos/", "");
      const uploadId = await ann.upload();

      vi.spyOn(db.user, "update").mockRejectedValueOnce(new Error("D1 is away")).mockRejectedValueOnce(new Error("D1 is away"));
      await expect(ann.call("set_profile_photo", { uploadId })).rejects.toThrow("D1 is away");
      await expect(ann.call("remove_profile_photo")).rejects.toThrow("D1 is away");
      expect(await ann.photoUrl()).toBe(before);
      expect(ann.bucket.objects.has(kept)).toBe(true);

      expect(await ann.call("set_profile_photo", { uploadId })).toMatchObject({ replacedPrevious: true });
      expect(ann.bucket.objects.has(kept)).toBe(false);
    });

    it("removes the photo once", async () => {
      const ann = await chef({ env: null });
      await ann.call("set_profile_photo", BASE64);
      expect(await ann.call("remove_profile_photo")).toEqual({ removed: true });
      expect(await ann.photoUrl()).toBeNull();
      expect(ann.bucket.objects.size).toBe(0);
      expect(await ann.call("remove_profile_photo")).toEqual({ removed: false });
    });
  });
});
