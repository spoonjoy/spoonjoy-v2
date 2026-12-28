import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import {
  FOOD_IMAGE_SIZE_MESSAGE,
  FOOD_IMAGE_TYPE_MESSAGE,
  IMAGE_MAX_FILE_SIZE,
} from "~/lib/recipe-image";
import * as recipeCoverModule from "~/lib/recipe-cover.server";
import * as recipeCoverServiceModule from "~/lib/recipe-cover-service.server";
import * as backgroundTaskModule from "~/lib/background-task.server";
import * as recipeSpoonModule from "~/lib/recipe-spoon.server";
import { SpoonValidationError } from "~/lib/recipe-spoon.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../utils";
import { expectConsoleError } from "../warning-policy";

function routeArgs(request: Request, splat: string, context = { cloudflare: { env: null } }) {
  return { request, params: { "*": splat }, context } as any;
}

function backgroundContext(env: Record<string, unknown> | null = null) {
  return {
    cloudflare: {
      env,
      ctx: {
        waitUntil: (promise: Promise<unknown>) => {
          void promise.catch(() => undefined);
        },
      },
    },
  };
}

function holdCoverJobs() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const jobs: Promise<unknown>[] = [];
  const deferred = vi.spyOn(backgroundTaskModule, "deferBackgroundTask").mockImplementation((task) => {
    const job = gate.then(task);
    jobs.push(job);
    return job;
  });
  return {
    deferred,
    async release() {
      deferred.mockRestore();
      release();
      await Promise.allSettled(jobs);
    },
  };
}

async function readJson(response: Response) {
  return await response.json() as any;
}

function bearer(token: string, requestId: string, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${token}`, "X-Request-Id": requestId, ...extra };
}

function jsonRequest(url: string, method: string, token: string, requestId: string, body: Record<string, unknown>) {
  return new UndiciRequest(url, {
    method,
    headers: bearer(token, requestId, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  }) as unknown as Request;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const HEIC_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
]);
const HEIF_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31,
]);

function photoFile(name = "dish.png", bytes: Uint8Array = PNG_BYTES, type = "image/png") {
  return new File([bytes], name, { type });
}

function jpegFileAtSize(name: string, size: number) {
  const bytes = new Uint8Array(size);
  bytes.set(JPEG_BYTES);
  bytes.set([0xff, 0xd9], size - 2);
  return photoFile(name, bytes, "image/jpeg");
}

function appendMultipartValue(formData: UndiciFormData, name: string, value: string | boolean | File | undefined) {
  if (value === undefined) return;
  formData.append(name, value instanceof File ? value : String(value));
}

function recipeImageForm(input: {
  clientMutationId?: string;
  photo?: File;
  activate?: boolean;
  activateWhenReady?: boolean;
  generateEditorial?: boolean;
  promptAddition?: string;
  postAsSpoon?: boolean;
  note?: string;
  nextTime?: string;
  cookedAt?: string;
  extraField?: string;
}) {
  const formData = new UndiciFormData();
  appendMultipartValue(formData, "clientMutationId", input.clientMutationId);
  appendMultipartValue(formData, "photo", input.photo);
  appendMultipartValue(formData, "activate", input.activate);
  appendMultipartValue(formData, "activateWhenReady", input.activateWhenReady);
  appendMultipartValue(formData, "generateEditorial", input.generateEditorial);
  appendMultipartValue(formData, "promptAddition", input.promptAddition);
  appendMultipartValue(formData, "postAsSpoon", input.postAsSpoon);
  appendMultipartValue(formData, "note", input.note);
  appendMultipartValue(formData, "nextTime", input.nextTime);
  appendMultipartValue(formData, "cookedAt", input.cookedAt);
  appendMultipartValue(formData, "unexpected", input.extraField);
  return formData;
}

function recipeImageUploadRequest(recipeId: string, token: string, requestId: string, formData: UndiciFormData) {
  return new UndiciRequest(`http://localhost/api/v1/recipes/${recipeId}/image`, {
    method: "POST",
    headers: bearer(token, requestId),
    body: formData,
    duplex: "half",
  }) as unknown as Request;
}

function mockPhotoBucket() {
  const keys = new Set<string>();
  return {
    keys,
    bucket: {
      put: vi.fn(async (key: string) => {
        keys.add(key);
      }),
      get: vi.fn(async (key: string) => keys.has(key) ? ({ key }) : null),
      delete: vi.fn(async (key: string) => {
        keys.delete(key);
      }),
    } as unknown as R2Bucket,
  };
}

async function createFirstPhotoFixture(db: Awaited<ReturnType<typeof getLocalDb>>) {
  const owner = await db.user.create({ data: createTestUser() });
  const outsider = await db.user.create({ data: createTestUser() });
  const recipe = await db.recipe.create({
    data: {
      ...createTestRecipe(owner.id),
      title: `API v1 first photo ${faker.string.alphanumeric(8)}`,
    },
  });

  return {
    owner,
    outsider,
    recipe,
    ownerKitchenWrite: await createApiCredential(db, owner.id, "First photo owner", { scopes: ["kitchen:write"] }),
    ownerShoppingWrite: await createApiCredential(db, owner.id, "First photo shopping only", { scopes: ["shopping_list:write"] }),
    outsiderKitchenWrite: await createApiCredential(db, outsider.id, "First photo outsider", { scopes: ["kitchen:write"] }),
  };
}

async function createCoverFixture(db: Awaited<ReturnType<typeof getLocalDb>>) {
  const owner = await db.user.create({ data: createTestUser() });
  const outsider = await db.user.create({ data: createTestUser() });
  const recipe = await db.recipe.create({
    data: {
      ...createTestRecipe(owner.id),
      title: `API v1 cover ${faker.string.alphanumeric(8)}`,
    },
  });
  const activeCover = await db.recipeCover.create({
    data: {
      recipeId: recipe.id,
      imageUrl: "/photos/covers/cover-active-raw.jpg",
      stylizedImageUrl: "/photos/covers/cover-active-editorial.jpg",
      sourceType: "chef-upload",
      status: "ready",
      sourceImageUrl: "/photos/uploads/cover-active-source.jpg",
      generationStatus: "succeeded",
      createdById: owner.id,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  const replacementCover = await db.recipeCover.create({
    data: {
      recipeId: recipe.id,
      imageUrl: "/photos/covers/cover-replacement-raw.jpg",
      stylizedImageUrl: "/photos/covers/cover-replacement-editorial.jpg",
      sourceType: "spoon",
      status: "ready",
      sourceImageUrl: "/photos/spoons/cover-replacement-source.jpg",
      generationStatus: "succeeded",
      createdById: owner.id,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    },
  });
  const archivedCover = await db.recipeCover.create({
    data: {
      recipeId: recipe.id,
      imageUrl: "/photos/covers/cover-archived.jpg",
      sourceType: "import",
      status: "archived",
      archivedAt: new Date("2026-01-03T00:00:00.000Z"),
      createdAt: new Date("2026-01-03T00:00:00.000Z"),
    },
  });
  await db.recipe.update({
    where: { id: recipe.id },
    data: {
      activeCoverId: activeCover.id,
      activeCoverVariant: "stylized",
      coverMode: "manual",
    },
  });
  const spoon = await db.recipeSpoon.create({
    data: {
      chefId: owner.id,
      recipeId: recipe.id,
      photoUrl: "/photos/spoons/cover-source-spoon.jpg",
      note: "Photo available for cover creation",
      cookedAt: new Date("2026-01-04T00:00:00.000Z"),
    },
  });
  await db.recipeSpoon.create({
    data: {
      chefId: owner.id,
      recipeId: recipe.id,
      photoUrl: "",
      note: "Empty photo should not be listed",
      cookedAt: new Date("2026-01-05T00:00:00.000Z"),
    },
  });

  const ownerKitchenWrite = await createApiCredential(db, owner.id, "Cover owner", { scopes: ["kitchen:write"] });
  const ownerShoppingWrite = await createApiCredential(db, owner.id, "Cover shopping only", { scopes: ["shopping_list:write"] });
  const outsiderKitchenWrite = await createApiCredential(db, outsider.id, "Cover outsider", { scopes: ["kitchen:write"] });

  return {
    owner,
    outsider,
    recipe,
    activeCover,
    replacementCover,
    archivedCover,
    spoon,
    ownerKitchenWrite,
    ownerShoppingWrite,
    outsiderKitchenWrite,
  };
}

describe("API v1 recipe cover management", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let heldJobs: ReturnType<typeof holdCoverJobs> | undefined;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await heldJobs?.release();
    heldJobs = undefined;
    vi.restoreAllMocks();
    vi.doUnmock("~/lib/recipe-cover.server");
    await cleanupDatabase();
  });

  it("requires kitchen write scope and owner access for cover management", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const splat = `recipes/${fixture.recipe.id}/covers`;

    const missing = await loader(routeArgs(new UndiciRequest(url, {
      headers: { "X-Request-Id": "req_cover_missing" },
    }) as unknown as Request, splat));
    expect(missing.status).toBe(401);
    expect(await readJson(missing)).toMatchObject({
      ok: false,
      requestId: "req_cover_missing",
      error: { code: "authentication_required", status: 401 },
    });

    const wrongScope = await loader(routeArgs(new UndiciRequest(url, {
      headers: bearer(fixture.ownerShoppingWrite.token, "req_cover_wrong_scope"),
    }) as unknown as Request, splat));
    expect(wrongScope.status).toBe(403);
    expect(await readJson(wrongScope)).toMatchObject({
      ok: false,
      requestId: "req_cover_wrong_scope",
      error: { code: "insufficient_scope", status: 403 },
    });

    const wrongOwner = await loader(routeArgs(new UndiciRequest(url, {
      headers: bearer(fixture.outsiderKitchenWrite.token, "req_cover_wrong_owner"),
    }) as unknown as Request, splat));
    expect(wrongOwner.status).toBe(403);
    expect(await readJson(wrongOwner)).toMatchObject({
      ok: false,
      requestId: "req_cover_wrong_owner",
      error: { code: "insufficient_scope", status: 403 },
    });
  });

  it("uploads a first recipe photo, preserves the original on a Spoon, and starts editorial cover generation by default", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    heldJobs = holdCoverJobs();
    const formData = recipeImageForm({
      clientMutationId: "first-photo-spoon-editorial",
      photo: photoFile("first-photo.png"),
      activateWhenReady: true,
      promptAddition: "  moodier   window\nlight  ",
      postAsSpoon: true,
      note: "  Weeknight version  ",
      nextTime: "Use more lemon",
      cookedAt: "2026-02-03T04:05:06.000Z",
    });

    const response = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_first_photo", formData),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    const payload = await readJson(response);

    expect(heldJobs.deferred).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(201);
    expect(photoBucket.bucket.put).toHaveBeenCalledTimes(1);
    const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
    expect(uploadedKey).toMatch(new RegExp(`^spoons/${fixture.owner.id}/${fixture.recipe.id}/\\d+-.*\\.png$`));
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_recipe_image_first_photo",
      data: {
        spoon: expect.objectContaining({
          chefId: fixture.owner.id,
          recipeId: fixture.recipe.id,
          photoUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          note: "Weeknight version",
          nextTime: "Use more lemon",
          cookedAt: "2026-02-03T04:05:06.000Z",
        }),
        activeCover: expect.objectContaining({
          activeVariant: "image",
          displayUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          generationStatus: "processing",
          provenanceLabel: "Original photo",
          sourceType: "spoon",
        }),
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          sourceImageUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          sourceType: "spoon",
          status: "processing",
          generationStatus: "processing",
          sourceSpoonId: expect.any(String),
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "first-photo-spoon-editorial", replayed: false },
      },
    });
    expect(payload.data.createdCover.sourceSpoonId).toBe(payload.data.spoon.id);
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: payload.data.createdCover.id },
      select: { promptAddition: true },
    })).resolves.toEqual({
      promptAddition: "moodier window light",
    });
    await expect(db.recipeSpoon.findMany({ where: { chefId: fixture.owner.id, recipeId: fixture.recipe.id } }))
      .resolves.toMatchObject([{
        photoUrl: `/photos/${uploadedKey}`,
        note: "Weeknight version",
        nextTime: "Use more lemon",
        cookedAt: new Date("2026-02-03T04:05:06.000Z"),
      }]);
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: fixture.recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toMatchObject({
      activeCoverId: payload.data.createdCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("reports a completed cover job when it finishes before the upload reads the cover", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    let job!: Promise<unknown>;
    const context = backgroundContext({ PHOTOS: photoBucket.bucket });
    context.cloudflare.ctx.waitUntil = (promise) => { job = promise; };
    const schedule = recipeCoverServiceModule.scheduleRecipeCoverStylization;
    vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockImplementation(async (...args) => {
      await schedule(...args);
      await job;
    });

    const response = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_finished", recipeImageForm({
        clientMutationId: "first-photo-finished",
        photo: photoFile(),
      })),
      `recipes/${fixture.recipe.id}/image`,
      context,
    ));

    expect(response.status).toBe(201);
    expect(await readJson(response)).toMatchObject({
      data: {
        activeCover: { generationStatus: "failed", failureReason: "missing_image_provider_config" },
        createdCover: { generationStatus: "failed", failureReason: "missing_image_provider_config" },
        generationStatus: "failed",
      },
    });
  });

  it("uploads a direct recipe cover without creating a Spoon when postAsSpoon and editorial generation are disabled", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const formData = recipeImageForm({
      clientMutationId: "first-photo-direct-cover",
      photo: photoFile("direct-cover.webp", WEBP_BYTES, "image/webp"),
      activate: true,
      generateEditorial: false,
      postAsSpoon: false,
    });

    const response = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_direct_cover", formData),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    const payload = await readJson(response);

    expect(response.status).toBe(201);
    const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
    expect(uploadedKey).toMatch(new RegExp(`^recipes/${fixture.owner.id}/${fixture.recipe.id}/\\d+-.*\\.webp$`));
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_recipe_image_direct_cover",
      data: {
        spoon: null,
        activeCover: expect.objectContaining({
          activeVariant: "image",
          displayUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          generationStatus: "none",
          provenanceLabel: "Original photo",
          sourceType: "chef-upload",
        }),
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          sourceImageUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          sourceType: "chef-upload",
          status: "ready",
          generationStatus: "none",
          sourceSpoonId: null,
        }),
        generationStatus: "none",
        mutation: { clientMutationId: "first-photo-direct-cover", replayed: false },
      },
    });
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
  });

  it.each([
    { boundary: "one byte below", size: IMAGE_MAX_FILE_SIZE - 1 },
    { boundary: "at", size: IMAGE_MAX_FILE_SIZE },
  ])("accepts normalized native JPEG covers $boundary the authoritative 5 MiB ceiling", async ({ size }) => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const normalizedNativeCover = jpegFileAtSize("native-cover.jpg", size);

    expect(normalizedNativeCover.type).toBe("image/jpeg");
    expect(normalizedNativeCover.size).toBe(size);
    expect(normalizedNativeCover.size).toBeLessThanOrEqual(IMAGE_MAX_FILE_SIZE);

    const response = await action(routeArgs(
      recipeImageUploadRequest(
        fixture.recipe.id,
        fixture.ownerKitchenWrite.token,
        `req_native_cover_${size}`,
        recipeImageForm({
          clientMutationId: `native-cover-${size}`,
          photo: normalizedNativeCover,
          activate: true,
          generateEditorial: false,
          postAsSpoon: false,
        }),
      ),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    expect(response.status).toBe(201);
    expect(photoBucket.bucket.put).toHaveBeenCalledTimes(1);
    const [storedKey, storedFile, storedOptions] = vi.mocked(photoBucket.bucket.put).mock.calls[0];
    expect(storedKey).toMatch(new RegExp(`^recipes/${fixture.owner.id}/${fixture.recipe.id}/\\d+-.*\\.jpg$`));
    expect(storedFile).toBeInstanceOf(File);
    expect((storedFile as File).type).toBe("image/jpeg");
    expect((storedFile as File).size).toBe(size);
    expect((storedFile as File).size).toBeLessThanOrEqual(IMAGE_MAX_FILE_SIZE);
    expect(new Uint8Array(await (storedFile as File).arrayBuffer()).slice(0, JPEG_BYTES.length))
      .toEqual(JPEG_BYTES);
    expect(storedOptions).toMatchObject({ httpMetadata: { contentType: "image/jpeg" } });
  });

  it("rejects a normalized JPEG cover above the authoritative 5 MiB ceiling", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const oversizedNativeCover = jpegFileAtSize("native-cover.jpg", IMAGE_MAX_FILE_SIZE + 1);

    const response = await action(routeArgs(
      recipeImageUploadRequest(
        fixture.recipe.id,
        fixture.ownerKitchenWrite.token,
        "req_native_cover_oversized",
        recipeImageForm({
          clientMutationId: "native-cover-oversized",
          photo: oversizedNativeCover,
        }),
      ),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_native_cover_oversized",
      error: {
        code: "validation_error",
        status: 400,
        message: FOOD_IMAGE_SIZE_MESSAGE,
        details: { field: "photo" },
      },
    });
    expect(photoBucket.bucket.put).not.toHaveBeenCalled();
  });

  it.each([
    { format: "HEIC", extension: "heic", type: "image/heic", bytes: HEIC_BYTES },
    { format: "HEIF", extension: "heif", type: "image/heif", bytes: HEIF_BYTES },
  ])("rejects raw native $format covers before storage", async ({ format, extension, type, bytes }) => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const rawNativeCover = photoFile(`native-cover.${extension}`, bytes, type);

    const response = await action(routeArgs(
      recipeImageUploadRequest(
        fixture.recipe.id,
        fixture.ownerKitchenWrite.token,
        `req_native_cover_raw_${format.toLowerCase()}`,
        recipeImageForm({
          clientMutationId: `native-cover-raw-${format.toLowerCase()}`,
          photo: rawNativeCover,
        }),
      ),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: `req_native_cover_raw_${format.toLowerCase()}`,
      error: {
        code: "validation_error",
        status: 400,
        message: FOOD_IMAGE_TYPE_MESSAGE,
        details: { field: "photo" },
      },
    });
    expect(photoBucket.bucket.put).not.toHaveBeenCalled();
  });

  it("can queue editorial generation for an uploaded photo without activating the cover", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    heldJobs = holdCoverJobs();
    const formData = recipeImageForm({
      clientMutationId: "first-photo-editorial-inactive",
      photo: photoFile("inactive-editorial.png"),
      activate: false,
      generateEditorial: true,
      postAsSpoon: false,
    });

    const response = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_editorial_inactive", formData),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    const payload = await readJson(response);

    expect(heldJobs.deferred).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(201);
    const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_recipe_image_editorial_inactive",
      data: {
        spoon: null,
        activeCover: null,
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${uploadedKey}`,
          activeVariant: null,
          sourceType: "chef-upload",
          status: "processing",
          generationStatus: "processing",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "first-photo-editorial-inactive", replayed: false },
      },
    });
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: fixture.recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true },
    })).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
    });
  });

  it("validates first-photo upload auth, multipart fields, and image files before writing storage or database rows", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const cases = [
      {
        requestId: "req_recipe_image_missing_photo",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-missing-photo", activate: true }),
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_bad_type",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({
          clientMutationId: "first-photo-bad-type",
          photo: photoFile("notes.txt", new TextEncoder().encode("hello"), "text/plain"),
        }),
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_duplicate_photo",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-duplicate-photo", photo: photoFile() }),
        mutate(formData: UndiciFormData) {
          formData.append("photo", photoFile("second.png"));
        },
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_bad_boolean",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-bad-boolean", photo: photoFile(), activate: true }),
        mutate(formData: UndiciFormData) {
          formData.set("activate", "absolutely");
        },
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_note_file",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-note-file", photo: photoFile() }),
        mutate(formData: UndiciFormData) {
          formData.append("note", photoFile("note.png"));
        },
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_prompt_file",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-prompt-file", photo: photoFile() }),
        mutate(formData: UndiciFormData) {
          formData.append("promptAddition", photoFile("prompt.png"));
        },
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_cooked_at_file",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-cooked-at-file", photo: photoFile() }),
        mutate(formData: UndiciFormData) {
          formData.append("cookedAt", photoFile("date.png"));
        },
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_extra_field",
        token: fixture.ownerKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-extra-field", photo: photoFile(), extraField: "nope" }),
        status: 400,
        code: "validation_error",
      },
      {
        requestId: "req_recipe_image_wrong_scope",
        token: fixture.ownerShoppingWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-wrong-scope", photo: photoFile() }),
        status: 403,
        code: "insufficient_scope",
      },
      {
        requestId: "req_recipe_image_wrong_owner",
        token: fixture.outsiderKitchenWrite.token,
        formData: recipeImageForm({ clientMutationId: "first-photo-wrong-owner", photo: photoFile() }),
        status: 403,
        code: "insufficient_scope",
      },
    ];

    for (const testCase of cases) {
      const photoBucket = mockPhotoBucket();
      testCase.mutate?.(testCase.formData);
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, testCase.token, testCase.requestId, testCase.formData),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));
      expect(response.status).toBe(testCase.status);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: testCase.requestId,
        error: { code: testCase.code, status: testCase.status },
      });
      expect(photoBucket.bucket.put).not.toHaveBeenCalled();
    }
    await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
  });

  it("replays first-photo uploads idempotently and rejects conflicting multipart bodies", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const body = {
      clientMutationId: "first-photo-replay",
      photo: photoFile("replay.png"),
      activate: true,
      generateEditorial: true,
      postAsSpoon: true,
      note: "Replayable dinner",
    };

    const first = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_replay_first", recipeImageForm(body)),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    const firstPayload = await readJson(first);
    expect(first.status).toBe(201);

    const replay = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_replay_second", recipeImageForm({
        ...body,
        photo: photoFile("renamed-replay.png"),
      })),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_recipe_image_replay_second",
      data: {
        spoon: { id: firstPayload.data.spoon.id },
        createdCover: { id: firstPayload.data.createdCover.id },
        mutation: { clientMutationId: "first-photo-replay", replayed: true },
      },
    });
    expect(photoBucket.bucket.put).toHaveBeenCalledTimes(1);

    const conflict = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_replay_conflict", recipeImageForm({
        ...body,
        note: "Different note",
      })),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_recipe_image_replay_conflict",
      error: { code: "idempotency_conflict", status: 409 },
    });
  });

  it("recovers a committed first-photo upload when idempotency completion fails", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalUpdate = db.apiIdempotencyKey.update;
    const updateSpy = vi.fn()
      .mockRejectedValueOnce(new Error("idempotency completion failed after upload"))
      .mockRejectedValueOnce(new Error("idempotency completion retry failed after upload"));
    db.apiIdempotencyKey.update = updateSpy as unknown as typeof db.apiIdempotencyKey.update;
    const body = {
      clientMutationId: "first-photo-recover-after-commit",
      photo: photoFile("recover-after-commit.png"),
      activate: true,
      generateEditorial: true,
      postAsSpoon: true,
      note: "Recoverable dinner",
    };

    try {
      expectConsoleError("[api-v1] idempotency_completion_failed", {
        requestId: "req_recipe_image_recover_first",
        operation: "recipes.image.upload",
        error: "idempotency completion retry failed after upload",
      });
      const first = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_recover_first", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));
      expect(first.status).toBe(201);
      const firstPayload = await readJson(first);
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-recover-after-commit",
        },
      })).resolves.toMatchObject({
        responseStatus: null,
        responseBody: null,
      });

      db.apiIdempotencyKey.update = originalUpdate;
      const replay = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_recover_second", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));
      expect(replay.status).toBe(201);
      await expect(replay.json()).resolves.toMatchObject({
        ok: true,
        requestId: "req_recipe_image_recover_second",
        data: {
          spoon: { id: firstPayload.data.spoon.id },
          activeCover: { id: firstPayload.data.activeCover.id },
          createdCover: { id: firstPayload.data.createdCover.id },
          mutation: { clientMutationId: "first-photo-recover-after-commit", replayed: true },
        },
      });
      expect(photoBucket.bucket.put).toHaveBeenCalledTimes(1);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(1);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(1);
    } finally {
      db.apiIdempotencyKey.update = originalUpdate;
    }
  });

  // An upload writes its cover row first, then the spoon, the activation and the stylization
  // job as separate steps. Recovery used to answer "uploaded" as soon as the cover row existed,
  // so a retry could be told a spoon was posted and a cover activated when neither happened.
  it("answers a retry as in progress, not uploaded, while the first upload has only saved its cover", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const realCreateSpoon = recipeSpoonModule.createSpoon;
    let releaseSpoon!: () => void;
    const spoonGate = new Promise<void>((resolve) => { releaseSpoon = resolve; });
    vi.spyOn(recipeSpoonModule, "createSpoon").mockImplementation(async (...args) => {
      await spoonGate;
      return await realCreateSpoon(...args);
    });
    const body = {
      clientMutationId: "upload-retry-before-spoon",
      photo: photoFile("retry-before-spoon.png"),
      activate: true,
      generateEditorial: false,
      postAsSpoon: true,
      note: "Posted dinner",
    };
    const upload = (requestId: string) => action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, requestId, recipeImageForm(body)),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    const first = upload("req_upload_retry_first");
    await vi.waitFor(async () => expect(await db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).toBe(1));

    const retry = await upload("req_upload_retry_second");
    expect(retry.status).toBe(409);
    await expect(readJson(retry)).resolves.toMatchObject({ error: { code: "idempotency_in_progress" } });
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);

    releaseSpoon();
    const firstResponse = await first;
    expect(firstResponse.status).toBe(201);
    const firstPayload = await readJson(firstResponse);
    expect(firstPayload.data).toMatchObject({ spoon: { id: expect.any(String) }, activeCover: { id: firstPayload.data.createdCover.id } });
  });

  it("does not answer an upload as committed when a later step fails and its cleanup fails too", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const spoonError = new Error("spoon insert failed");
    vi.spyOn(recipeSpoonModule, "createSpoon").mockRejectedValue(spoonError);
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_upload_cleanup_fails",
      method: "POST",
      path: `/api/v1/recipes/${fixture.recipe.id}/image`,
      error: { name: spoonError.name, message: spoonError.message, stack: spoonError.stack },
    });
    const originalDeleteMany = db.recipeCover.deleteMany;
    db.recipeCover.deleteMany = vi.fn().mockRejectedValue(new Error("cleanup failed")) as unknown as typeof db.recipeCover.deleteMany;
    const body = {
      clientMutationId: "upload-step-fails-cleanup-fails",
      photo: photoFile("step-fails.png"),
      activate: true,
      generateEditorial: false,
      postAsSpoon: true,
    };

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_upload_cleanup_fails", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(500);
      await expect(readJson(response)).resolves.toMatchObject({ ok: false, error: { code: "internal_error" } });
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    } finally {
      db.recipeCover.deleteMany = originalDeleteMany;
    }
  });

  // A Worker that dies mid-upload never cleans up and never releases its key, so every retry
  // used to wait out the key's 24-hour lifetime. Past the abandonment cutoff, a retry undoes
  // what the dead upload left and releases the key; the next retry uploads afresh.
  it.each([
    ["storing the photo", "photo"],
    ["posting the spoon", "spoon"],
    ["activating the cover", "activation"],
  ] as const)("releases an upload abandoned while %s, so a later retry uploads afresh", async (_step, deathPoint) => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    // The first upload's Worker "dies" at this step: it never continues.
    let reached = false;
    const hang = () => {
      reached = true;
      return new Promise<never>(() => undefined);
    };
    if (deathPoint === "photo") vi.mocked(photoBucket.bucket.put).mockImplementationOnce(hang);
    if (deathPoint === "spoon") vi.spyOn(recipeSpoonModule, "createSpoon").mockImplementationOnce(hang);
    if (deathPoint === "activation") vi.spyOn(recipeCoverModule, "setActiveRecipeCover").mockImplementationOnce(hang);
    const body = {
      clientMutationId: `upload-abandoned-at-${deathPoint}`,
      photo: photoFile(`abandoned-${deathPoint}.png`),
      activate: true,
      generateEditorial: false,
      postAsSpoon: true,
      note: "Posted dinner",
    };
    const upload = (requestId: string) => action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, requestId, recipeImageForm(body)),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    void upload(`req_upload_abandoned_${deathPoint}_first`);
    await vi.waitFor(() => expect(reached).toBe(true));
    const leftCovers = await db.recipeCover.findMany({ where: { recipeId: fixture.recipe.id }, select: { id: true } });
    expect(leftCovers).toHaveLength(deathPoint === "photo" ? 0 : 1);
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(deathPoint === "activation" ? 1 : 0);

    // Still young: the retry waits.
    const young = await upload(`req_upload_abandoned_${deathPoint}_young`);
    expect(young.status).toBe(409);

    await db.apiIdempotencyKey.updateMany({
      where: { key: body.clientMutationId },
      data: { updatedAt: new Date(Date.now() - 6 * 60_000) },
    });
    const release = await upload(`req_upload_abandoned_${deathPoint}_release`);
    expect(release.status).toBe(409);
    await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    await expect(db.apiIdempotencyKey.count({ where: { key: body.clientMutationId } })).resolves.toBe(0);
    // The dead upload's stored photo is deleted too.
    await vi.waitFor(() => expect(photoBucket.keys.size).toBe(0));

    const fresh = await upload(`req_upload_abandoned_${deathPoint}_fresh`);
    expect(fresh.status).toBe(201);
    const payload = await readJson(fresh);
    expect(payload.data).toMatchObject({ spoon: { id: expect.any(String) }, activeCover: { id: payload.data.createdCover.id } });
    expect(leftCovers.map((cover) => cover.id)).not.toContain(payload.data.createdCover.id);
  });

  it("keeps an abandoned upload's key when undoing it fails partway, and finishes the undo on the next retry", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    let reached = false;
    vi.spyOn(recipeCoverModule, "setActiveRecipeCover").mockImplementationOnce(() => {
      reached = true;
      return new Promise<never>(() => undefined);
    });
    const body = {
      clientMutationId: "upload-abandoned-undo-fails",
      photo: photoFile("abandoned-undo-fails.png"),
      activate: true,
      generateEditorial: false,
      postAsSpoon: true,
      note: "Posted dinner",
    };
    const upload = (requestId: string) => action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, requestId, recipeImageForm(body)),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    void upload("req_upload_undo_fails_first");
    await vi.waitFor(() => expect(reached).toBe(true));
    await db.apiIdempotencyKey.updateMany({
      where: { key: body.clientMutationId },
      data: { updatedAt: new Date(Date.now() - 6 * 60_000) },
    });

    const coverDeleteError = new Error("cover delete failed");
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_upload_undo_fails_release",
      method: "POST",
      path: `/api/v1/recipes/${fixture.recipe.id}/image`,
      error: { name: coverDeleteError.name, message: coverDeleteError.message, stack: coverDeleteError.stack },
    });
    const originalDeleteMany = db.recipeCover.deleteMany;
    db.recipeCover.deleteMany = vi.fn().mockRejectedValueOnce(coverDeleteError)
      .mockImplementation((...args: Parameters<typeof originalDeleteMany>) => originalDeleteMany(...args)) as unknown as typeof db.recipeCover.deleteMany;
    try {
      const failed = await upload("req_upload_undo_fails_release");
      expect(failed.status).toBe(500);
      // The spoon went first; the cover, its photo and the key are all still there.
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(1);
      expect(photoBucket.keys.size).toBe(1);
      await expect(db.apiIdempotencyKey.count({ where: { key: body.clientMutationId } })).resolves.toBe(1);

      const finished = await upload("req_upload_undo_fails_retry");
      expect(finished.status).toBe(409);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.apiIdempotencyKey.count({ where: { key: body.clientMutationId } })).resolves.toBe(0);
      await vi.waitFor(() => expect(photoBucket.keys.size).toBe(0));
    } finally {
      db.recipeCover.deleteMany = originalDeleteMany;
    }

    const fresh = await upload("req_upload_undo_fails_fresh");
    expect(fresh.status).toBe(201);
  });

  it("keeps a finished upload's retry waiting when its cover is gone", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const body = {
      clientMutationId: "upload-finished-cover-gone",
      photo: photoFile("finished-cover-gone.png"),
      activate: false,
      generateEditorial: false,
      postAsSpoon: false,
    };
    const upload = (requestId: string) => action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, requestId, recipeImageForm(body)),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    const first = await upload("req_upload_cover_gone_first");
    expect(first.status).toBe(201);
    const { data } = await readJson(first);
    // The upload finished (its marker is written) but its response was never saved, and its
    // cover has since gone: there is nothing to answer with, so the retry is told to wait.
    await db.apiIdempotencyKey.updateMany({
      where: { key: body.clientMutationId },
      data: { responseStatus: null, responseBody: null },
    });
    await db.recipeCover.deleteMany({ where: { id: data.createdCover.id } });

    const retry = await upload("req_upload_cover_gone_retry");
    expect(retry.status).toBe(409);
    await expect(readJson(retry)).resolves.toMatchObject({ ok: false, error: { code: "idempotency_in_progress" } });
  });

  it("does not answer an upload as committed when a step after its marker fails and its cleanup fails too", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const queueError = new Error("queue failed");
    vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockRejectedValue(queueError);
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_upload_after_marker_fails",
      method: "POST",
      path: `/api/v1/recipes/${fixture.recipe.id}/image`,
      error: { name: queueError.name, message: queueError.message, stack: queueError.stack },
    });
    const originalDeleteMany = db.recipeCover.deleteMany;
    db.recipeCover.deleteMany = vi.fn().mockRejectedValue(new Error("cleanup failed")) as unknown as typeof db.recipeCover.deleteMany;
    const body = {
      clientMutationId: "upload-after-marker-fails",
      photo: photoFile("after-marker.png"),
      activate: true,
      generateEditorial: true,
      postAsSpoon: true,
    };

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_upload_after_marker_fails", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(500);
      await expect(db.apiMutationTombstone.count()).resolves.toBe(0);
    } finally {
      db.recipeCover.deleteMany = originalDeleteMany;
    }
  });

  it("keeps the upload whole, and answers it as done, when a step after its marker fails and the marker cannot be removed", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockRejectedValue(new Error("queue failed"));
    expectConsoleError("[api-v1] write_finished_unmark_failed", { operation: "recipes.image.upload", error: "unmark failed" });
    const originalDeleteMany = db.apiMutationTombstone.deleteMany;
    db.apiMutationTombstone.deleteMany = vi.fn().mockRejectedValue(new Error("unmark failed")) as unknown as typeof db.apiMutationTombstone.deleteMany;
    const body = {
      clientMutationId: "upload-unmark-fails",
      photo: photoFile("unmark-fails.png"),
      activate: true,
      generateEditorial: true,
      postAsSpoon: true,
    };

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_upload_unmark_fails", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(201);
      const payload = await readJson(response);
      expect(payload.data).toMatchObject({ spoon: { id: expect.any(String) }, activeCover: { id: payload.data.createdCover.id } });
      await expect(db.recipeCover.count({ where: { id: payload.data.createdCover.id } })).resolves.toBe(1);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(1);
    } finally {
      db.apiMutationTombstone.deleteMany = originalDeleteMany;
    }
  });

  it("persists the exact first-photo response when idempotency completion retry succeeds", async () => {
    const fixture = await createCoverFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalUpdate = db.apiIdempotencyKey.update;
    const updateSpy = vi.fn()
      .mockRejectedValueOnce(new Error("idempotency completion failed once"))
      .mockImplementation((...args: Parameters<typeof db.apiIdempotencyKey.update>) => originalUpdate.apply(db.apiIdempotencyKey, args));
    db.apiIdempotencyKey.update = updateSpy as unknown as typeof db.apiIdempotencyKey.update;
    const body = {
      clientMutationId: "first-photo-completion-retry",
      photo: photoFile("completion-retry.png"),
      activate: true,
      generateEditorial: false,
      postAsSpoon: false,
    };

    try {
      const first = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_completion_retry_first", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));
      const firstPayload = await readJson(first);
      expect(first.status).toBe(201);
      expect(firstPayload).toMatchObject({
        ok: true,
        requestId: "req_recipe_image_completion_retry_first",
        data: {
          previousActiveCover: {
            id: fixture.activeCover.id,
            activeVariant: "stylized",
          },
          mutation: { clientMutationId: "first-photo-completion-retry", replayed: false },
        },
      });
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-completion-retry",
        },
      })).resolves.toMatchObject({
        responseStatus: 201,
        responseBody: expect.stringContaining(fixture.activeCover.id),
      });

      db.apiIdempotencyKey.update = originalUpdate;
      const replay = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_completion_retry_second", recipeImageForm(body)),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));
      expect(replay.status).toBe(201);
      await expect(replay.json()).resolves.toMatchObject({
        ok: true,
        requestId: "req_recipe_image_completion_retry_second",
        data: {
          previousActiveCover: {
            id: fixture.activeCover.id,
            activeVariant: "stylized",
          },
          mutation: { clientMutationId: "first-photo-completion-retry", replayed: true },
        },
      });
      expect(photoBucket.bucket.put).toHaveBeenCalledTimes(1);
    } finally {
      db.apiIdempotencyKey.update = originalUpdate;
    }
  });

  it("deletes an uploaded first-photo object when a later database write fails", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalCreate = db.recipeCover.create;
    const createError = new Error("cover write failed after upload");
    const createSpy = vi.fn().mockRejectedValueOnce(createError);
    db.recipeCover.create = createSpy as unknown as typeof db.recipeCover.create;

    try {
      expectConsoleError("[api-v1] internal_error", {
        requestId: "req_recipe_image_orphan_cleanup",
        method: "POST",
        path: `/api/v1/recipes/${fixture.recipe.id}/image`,
        error: {
          name: createError.name,
          message: createError.message,
          stack: createError.stack,
        },
      });
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_orphan_cleanup", recipeImageForm({
          clientMutationId: "first-photo-orphan-cleanup",
          photo: photoFile("orphan.png"),
          activate: true,
          postAsSpoon: true,
          generateEditorial: true,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_orphan_cleanup",
        error: { code: "internal_error", status: 500 },
      });
      const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
      expect(photoBucket.bucket.delete).toHaveBeenCalledWith(uploadedKey);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-orphan-cleanup",
        },
      })).resolves.toBeNull();
    } finally {
      db.recipeCover.create = originalCreate;
    }
  });

  it("cleans uploaded photo, cover, and Spoon rows when Spoon cover linking fails", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalUpdate = db.recipeCover.update;
    const updateError = new Error("cover link failed after spoon write");
    const updateSpy = vi.fn().mockRejectedValueOnce(updateError);
    db.recipeCover.update = updateSpy as unknown as typeof db.recipeCover.update;

    try {
      expectConsoleError("[api-v1] internal_error", {
        requestId: "req_recipe_image_link_cleanup",
        method: "POST",
        path: `/api/v1/recipes/${fixture.recipe.id}/image`,
        error: {
          name: updateError.name,
          message: updateError.message,
          stack: updateError.stack,
        },
      });
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_link_cleanup", recipeImageForm({
          clientMutationId: "first-photo-link-cleanup",
          photo: photoFile("link-cleanup.png"),
          activate: true,
          postAsSpoon: true,
          generateEditorial: false,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_link_cleanup",
        error: { code: "internal_error", status: 500 },
      });
      const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
      expect(photoBucket.bucket.delete).toHaveBeenCalledWith(uploadedKey);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-link-cleanup",
        },
      })).resolves.toBeNull();
    } finally {
      db.recipeCover.update = originalUpdate;
    }
  });

  it("maps Spoon validation failures during first-photo preservation and cleans the uploaded object", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalCreate = db.recipeSpoon.create;
    const createSpy = vi.fn().mockRejectedValueOnce(new SpoonValidationError("Spoon preservation failed"));
    db.recipeSpoon.create = createSpy as unknown as typeof db.recipeSpoon.create;

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_spoon_validation_cleanup", recipeImageForm({
          clientMutationId: "first-photo-spoon-validation-cleanup",
          photo: photoFile("spoon-validation-cleanup.png"),
          activate: true,
          postAsSpoon: true,
          generateEditorial: false,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_spoon_validation_cleanup",
        error: { code: "validation_error", status: 400, message: "Spoon preservation failed" },
      });
      const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
      expect(photoBucket.bucket.delete).toHaveBeenCalledWith(uploadedKey);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-spoon-validation-cleanup",
        },
      })).resolves.toBeNull();
    } finally {
      db.recipeSpoon.create = originalCreate;
    }
  });

  it("maps cover activation failures during first-photo upload and cleans the uploaded object", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalTransaction = db.$transaction;
    const transactionSpy = vi.fn().mockRejectedValueOnce(new Error("activation failed after cover write"));
    db.$transaction = transactionSpy as unknown as typeof db.$transaction;

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_activation_cleanup", recipeImageForm({
          clientMutationId: "first-photo-activation-cleanup",
          photo: photoFile("activation-cleanup.png"),
          activate: true,
          postAsSpoon: false,
          generateEditorial: false,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_activation_cleanup",
        error: { code: "validation_error", status: 400, message: "activation failed after cover write" },
      });
      const uploadedKey = vi.mocked(photoBucket.bucket.put).mock.calls[0][0] as string;
      expect(photoBucket.bucket.delete).toHaveBeenCalledWith(uploadedKey);
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipe.findUniqueOrThrow({
        where: { id: fixture.recipe.id },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      })).resolves.toEqual({
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: fixture.recipe.coverMode,
      });
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-activation-cleanup",
        },
      })).resolves.toBeNull();
    } finally {
      db.$transaction = originalTransaction;
    }
  });

  it("keeps first-photo activation failures when best-effort row cleanup also fails", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const originalTransaction = db.$transaction;
    const originalCoverDeleteMany = db.recipeCover.deleteMany;
    const originalSpoonDeleteMany = db.recipeSpoon.deleteMany;
    const originalRecipeUpdate = db.recipe.update;
    const transactionSpy = vi.fn().mockRejectedValueOnce(new Error("activation failed before cleanup"));
    db.$transaction = transactionSpy as unknown as typeof db.$transaction;
    db.recipeCover.deleteMany = vi.fn().mockRejectedValue(new Error("cover cleanup failed")) as unknown as typeof db.recipeCover.deleteMany;
    db.recipeSpoon.deleteMany = vi.fn().mockRejectedValue(new Error("spoon cleanup failed")) as unknown as typeof db.recipeSpoon.deleteMany;
    db.recipe.update = vi.fn().mockRejectedValue(new Error("recipe restore failed")) as unknown as typeof db.recipe.update;

    try {
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_cleanup_failure_mask", recipeImageForm({
          clientMutationId: "first-photo-cleanup-failure-mask",
          photo: photoFile("cleanup-failure-mask.png"),
          activateWhenReady: true,
          postAsSpoon: true,
          generateEditorial: false,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext({ PHOTOS: photoBucket.bucket }),
      ));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_cleanup_failure_mask",
        error: { code: "validation_error", status: 400, message: "activation failed before cleanup" },
      });
      expect(db.recipeCover.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ recipeId: fixture.recipe.id }),
      }));
      expect(db.recipeSpoon.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ recipeId: fixture.recipe.id }),
      }));
      expect(db.recipe.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: fixture.recipe.id },
      }));
      expect(photoBucket.bucket.delete).toHaveBeenCalled();
    } finally {
      db.$transaction = originalTransaction;
      db.recipeCover.deleteMany = originalCoverDeleteMany;
      db.recipeSpoon.deleteMany = originalSpoonDeleteMany;
      db.recipe.update = originalRecipeUpdate;
    }
  });

  it("does not attempt orphan cleanup when storage fails before an object URL exists", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const photoBucket = mockPhotoBucket();
    const storageError = new Error("R2 unavailable before URL");
    vi.mocked(photoBucket.bucket.put).mockRejectedValueOnce(storageError);

    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_recipe_image_storage_failure",
      method: "POST",
      path: `/api/v1/recipes/${fixture.recipe.id}/image`,
      error: {
        name: storageError.name,
        message: storageError.message,
        stack: storageError.stack,
      },
    });
    const response = await action(routeArgs(
      recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_storage_failure", recipeImageForm({
        clientMutationId: "first-photo-storage-failure",
        photo: photoFile("storage-failure.png"),
        activate: true,
      })),
      `recipes/${fixture.recipe.id}/image`,
      backgroundContext({ PHOTOS: photoBucket.bucket }),
    ));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_recipe_image_storage_failure",
      error: { code: "internal_error", status: 500 },
    });
    expect(photoBucket.bucket.delete).not.toHaveBeenCalled();
    await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
    await expect(db.apiIdempotencyKey.findFirst({
      where: {
        userId: fixture.owner.id,
        key: "first-photo-storage-failure",
      },
    })).resolves.toBeNull();
  });

  it("rolls back rows after a data-URL upload write failure without a Cloudflare environment", async () => {
    const fixture = await createFirstPhotoFixture(db);
    const originalCreate = db.recipeCover.create;
    const createError = new Error("cover write failed after data URL upload");
    const createSpy = vi.fn().mockRejectedValueOnce(createError);
    db.recipeCover.create = createSpy as unknown as typeof db.recipeCover.create;

    try {
      expectConsoleError("[api-v1] internal_error", {
        requestId: "req_recipe_image_data_url_cleanup",
        method: "POST",
        path: `/api/v1/recipes/${fixture.recipe.id}/image`,
        error: {
          name: createError.name,
          message: createError.message,
          stack: createError.stack,
        },
      });
      const response = await action(routeArgs(
        recipeImageUploadRequest(fixture.recipe.id, fixture.ownerKitchenWrite.token, "req_recipe_image_data_url_cleanup", recipeImageForm({
          clientMutationId: "first-photo-data-url-cleanup",
          photo: photoFile("data-url.png"),
          activate: true,
        })),
        `recipes/${fixture.recipe.id}/image`,
        backgroundContext(),
      ));

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: "req_recipe_image_data_url_cleanup",
        error: { code: "internal_error", status: 500 },
      });
      await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(0);
      await expect(db.apiIdempotencyKey.findFirst({
        where: {
          userId: fixture.owner.id,
          key: "first-photo-data-url-cleanup",
        },
      })).resolves.toBeNull();
    } finally {
      db.recipeCover.create = originalCreate;
    }
  });

  it("validates recipe existence and cover list pagination", async () => {
    const fixture = await createCoverFixture(db);
    const missingRecipeId = "recipe_missing";
    const missing = await loader(routeArgs(new UndiciRequest(`http://localhost/api/v1/recipes/${missingRecipeId}/covers`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_missing_recipe"),
    }) as unknown as Request, `recipes/${missingRecipeId}/covers`));
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_missing_recipe",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe", recipeId: missingRecipeId },
      },
    });

    const invalidOffset = await loader(routeArgs(new UndiciRequest(`http://localhost/api/v1/recipes/${fixture.recipe.id}/covers?offset=-1`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_invalid_offset"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    expect(invalidOffset.status).toBe(400);
    await expect(invalidOffset.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_invalid_offset",
      error: {
        code: "validation_error",
        status: 400,
        message: "offset must be an integer greater than or equal to 0",
      },
    });

    const emptyDisplayCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "",
        sourceType: "import",
        status: "ready",
        generationStatus: "none",
        createdAt: new Date("2026-01-06T00:00:00.000Z"),
      },
    });
    const emptyDisplay = await loader(routeArgs(new UndiciRequest(`http://localhost/api/v1/recipes/${fixture.recipe.id}/covers?limit=1`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_empty_display"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    expect(emptyDisplay.status).toBe(200);
    await expect(emptyDisplay.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_empty_display",
      data: {
        covers: [
          expect.objectContaining({
            id: emptyDisplayCover.id,
            activeVariant: null,
            displayUrl: null,
            provenanceLabel: null,
          }),
        ],
      },
    });

    const positiveOffset = await loader(routeArgs(new UndiciRequest(`http://localhost/api/v1/recipes/${fixture.recipe.id}/covers?limit=1&offset=1`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_positive_offset"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    expect(positiveOffset.status).toBe(200);
    await expect(positiveOffset.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_positive_offset",
      data: {
        pagination: { limit: 1, offset: 1, hasMore: true },
      },
    });
  });

  it("lists active cover candidates and spoon photo sources for the owner", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers?limit=10`;
    const response = await loader(routeArgs(new UndiciRequest(url, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_list"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_list",
      data: {
        covers: [
          expect.objectContaining({
            id: fixture.replacementCover.id,
            imageUrl: "https://spoonjoy.app/photos/covers/cover-replacement-raw.jpg",
            stylizedImageUrl: "https://spoonjoy.app/photos/covers/cover-replacement-editorial.jpg",
            displayUrl: "https://spoonjoy.app/photos/covers/cover-replacement-editorial.jpg",
            activeVariant: null,
            provenanceLabel: "Editorial photo",
            sourceType: "spoon",
          }),
          expect.objectContaining({
            id: fixture.activeCover.id,
            displayUrl: "https://spoonjoy.app/photos/covers/cover-active-editorial.jpg",
            activeVariant: "stylized",
            provenanceLabel: "Editorial photo",
            sourceImageUrl: "https://spoonjoy.app/photos/uploads/cover-active-source.jpg",
          }),
        ],
        activeCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        spoonImages: [
          expect.objectContaining({
            id: fixture.spoon.id,
            photoUrl: "https://spoonjoy.app/photos/spoons/cover-source-spoon.jpg",
            chef: expect.objectContaining({ id: fixture.owner.id, username: fixture.owner.username }),
          }),
        ],
        pagination: { limit: 10, offset: 0, nextOffset: null, hasMore: false },
      },
    });
    expect(payload.data.covers.map((cover: { id: string }) => cover.id)).not.toContain(fixture.archivedCover.id);

    const archivedResponse = await loader(routeArgs(new UndiciRequest(`${url}&includeArchived=true`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_list_archived"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    const archivedPayload = await readJson(archivedResponse);
    expect(archivedResponse.status).toBe(200);
    expect(archivedPayload.data.covers.map((cover: { id: string }) => cover.id)).toContain(fixture.archivedCover.id);
  });

  it("lists a cover whose generation stopped long ago as failed, and leaves a live one processing", async () => {
    const fixture = await createCoverFixture(db);
    // Its job's Worker died: created processing an hour ago, never finished.
    const stuck = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "",
        sourceType: "ai-placeholder",
        status: "processing",
        generationStatus: "processing",
        createdById: fixture.owner.id,
        createdAt: new Date(Date.now() - 60 * 60_000),
      },
    });
    // Created as long ago, but regenerated a minute ago: still running.
    const live = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "/photos/covers/live-raw.jpg",
        sourceType: "spoon",
        status: "processing",
        generationStatus: "processing",
        createdById: fixture.owner.id,
        createdAt: new Date(Date.now() - 60 * 60_000),
        generationStartedAt: new Date(Date.now() - 60_000),
      },
    });
    await db.recipe.update({ where: { id: fixture.recipe.id }, data: { activeCoverId: stuck.id, activeCoverVariant: "image" } });

    const response = await loader(routeArgs(new UndiciRequest(`http://localhost/api/v1/recipes/${fixture.recipe.id}/covers?limit=10`, {
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_list_stuck"),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers`));
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    const byId = new Map(payload.data.covers.map((cover: { id: string }) => [cover.id, cover]));
    expect(byId.get(stuck.id)).toMatchObject({
      status: "failed",
      generationStatus: "failed",
      failureReason: "Generation stopped before it finished.",
    });
    expect(byId.get(live.id)).toMatchObject({ status: "processing", generationStatus: "processing" });
    expect(payload.data.activeCover).toMatchObject({ id: stuck.id, status: "failed", generationStatus: "failed" });
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: stuck.id } })).resolves.toMatchObject({ status: "failed" });
  });

  it("creates cover candidates from JSON image URLs without creating a Spoon", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const splat = `recipes/${fixture.recipe.id}/covers`;
    const photoBucket = mockPhotoBucket();
    const imageKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/json-url-cover.jpg`;
    photoBucket.keys.add(imageKey);
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_create_url", {
      clientMutationId: "cover-create-url",
      imageUrl: `/photos/${imageKey}`,
      activate: true,
      generateEditorial: false,
    }), splat, backgroundContext({ PHOTOS: photoBucket.bucket })));
    const payload = await readJson(response);

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_create_url",
      data: {
        activeCover: expect.objectContaining({
          activeVariant: "image",
          displayUrl: `https://spoonjoy.app/photos/${imageKey}`,
          generationStatus: "none",
          provenanceLabel: "Original photo",
          sourceType: "chef-upload",
        }),
        previousActiveCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${imageKey}`,
          sourceImageUrl: `https://spoonjoy.app/photos/${imageKey}`,
          sourceType: "chef-upload",
          status: "ready",
          generationStatus: "none",
          sourceSpoonId: null,
        }),
        generationStatus: "none",
        mutation: { clientMutationId: "cover-create-url", replayed: false },
      },
    });
    expect(payload.data.activeCover.id).toBe(payload.data.createdCover.id);
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: payload.data.createdCover.id },
      select: {
        imageUrl: true,
        sourceImageUrl: true,
        sourceType: true,
        status: true,
        generationStatus: true,
      },
    })).resolves.toEqual({
      imageUrl: `/photos/${imageKey}`,
      sourceImageUrl: `/photos/${imageKey}`,
      sourceType: "chef-upload",
      status: "ready",
      generationStatus: "none",
    });
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: fixture.recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toMatchObject({
      activeCoverId: payload.data.createdCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("creates inactive editorial cover candidates from absolute Spoonjoy image URLs", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const splat = `recipes/${fixture.recipe.id}/covers`;
    const photoBucket = mockPhotoBucket();
    const inactiveImageKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/json-url-editorial.jpg`;
    const activatingImageKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/json-url-editorial-activate.jpg`;
    photoBucket.keys.add(inactiveImageKey);
    photoBucket.keys.add(activatingImageKey);
    const immediatePhotoContext = { cloudflare: { env: { PHOTOS: photoBucket.bucket } } };
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_create_url_editorial", {
      clientMutationId: "cover-create-url-editorial",
      imageUrl: `https://spoonjoy.app/photos/${inactiveImageKey}`,
      activate: false,
      generateEditorial: true,
      promptAddition: "  soft   morning\nsteam  ",
    }), splat, immediatePhotoContext));
    const payload = await readJson(response);

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_create_url_editorial",
      data: {
        activeCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${inactiveImageKey}`,
          sourceImageUrl: `https://spoonjoy.app/photos/${inactiveImageKey}`,
          sourceType: "chef-upload",
          status: "ready",
          generationStatus: "failed",
          failureReason: expect.stringContaining("missing_image_provider_config"),
        }),
        generationStatus: "failed",
        mutation: { clientMutationId: "cover-create-url-editorial", replayed: false },
      },
    });
    expect(payload.data.createdCover.activeVariant).toBeNull();
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: payload.data.createdCover.id },
      select: { promptAddition: true },
    })).resolves.toEqual({
      promptAddition: "soft morning steam",
    });
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: fixture.recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toMatchObject({
      activeCoverId: fixture.activeCover.id,
      activeCoverVariant: "stylized",
      coverMode: "manual",
    });

    const activatingResponse = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_create_url_editorial_activate", {
      clientMutationId: "cover-create-url-editorial-activate",
      imageUrl: `https://spoonjoy.app/photos/${activatingImageKey}`,
      activate: true,
      generateEditorial: true,
      promptAddition: "brighter herbs",
    }), splat, immediatePhotoContext));
    const activatingPayload = await readJson(activatingResponse);

    expect(activatingResponse.status).toBe(201);
    expect(activatingPayload).toMatchObject({
      ok: true,
      requestId: "req_cover_create_url_editorial_activate",
      data: {
        activeCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${activatingImageKey}`,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          imageUrl: `https://spoonjoy.app/photos/${activatingImageKey}`,
          status: "ready",
          generationStatus: "failed",
          failureReason: expect.stringContaining("missing_image_provider_config"),
        }),
        generationStatus: "failed",
        mutation: { clientMutationId: "cover-create-url-editorial-activate", replayed: false },
      },
    });
  });

  it("validates JSON cover URLs and prompt additions before writing cover rows", async () => {
    const fixture = await createCoverFixture(db);
    const createUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const generateUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/generate`;
    const initialCoverCount = await db.recipeCover.count({ where: { recipeId: fixture.recipe.id } });
    const photoBucket = mockPhotoBucket();
    const foreignOwnerKey = `recipes/${fixture.outsider.id}/${fixture.recipe.id}/foreign-cover.jpg`;
    const generatedCoverKey = `covers/generated-cover.jpg`;
    const missingOwnerKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/missing-cover.jpg`;
    photoBucket.keys.add(foreignOwnerKey);
    photoBucket.keys.add(generatedCoverKey);
    const coverUrlContext = backgroundContext({ PHOTOS: photoBucket.bucket });
    const cases: Array<{
      requestId: string;
      url: string;
      splat: string;
      body: Record<string, unknown>;
      message: string;
      context?: ReturnType<typeof backgroundContext>;
    }> = [
      {
        requestId: "req_cover_create_bad_host",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-bad-host",
          imageUrl: "https://example.com/photos/uploads/bad-host.jpg",
        },
        message: "imageUrl must be a Spoonjoy uploaded image URL",
      },
      {
        requestId: "req_cover_create_query",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-query",
          imageUrl: "https://spoonjoy.app/photos/uploads/has-query.jpg?download=1",
        },
        message: "imageUrl must not include query parameters or fragments",
      },
      {
        requestId: "req_cover_create_non_photo",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-non-photo",
          imageUrl: "/avatars/not-a-photo.jpg",
        },
        message: "imageUrl must be a Spoonjoy uploaded image URL",
      },
      {
        requestId: "req_cover_create_encoded_path",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-encoded-path",
          imageUrl: "/photos/uploads/%2E%2E/not-clean.jpg",
        },
        message: "imageUrl must be a clean Spoonjoy uploaded image URL",
      },
      {
        requestId: "req_cover_create_malformed_encoding",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-malformed-encoding",
          imageUrl: "/photos/uploads/%E0%A4%A.jpg",
        },
        message: "imageUrl must be a clean Spoonjoy uploaded image URL",
      },
      {
        requestId: "req_cover_create_empty_segment",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-empty-segment",
          imageUrl: "/photos/uploads//not-clean.jpg",
        },
        message: "imageUrl must be a clean Spoonjoy uploaded image URL",
      },
      {
        requestId: "req_cover_create_foreign_owner",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-foreign-owner",
          imageUrl: `/photos/${foreignOwnerKey}`,
        },
        message: "Recipe imageUrl must belong to the recipe owner.",
        context: coverUrlContext,
      },
      {
        requestId: "req_cover_create_generated_cover_namespace",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-generated-cover-namespace",
          imageUrl: `/photos/${generatedCoverKey}`,
        },
        message: "Recipe imageUrl must belong to the recipe owner.",
        context: coverUrlContext,
      },
      {
        requestId: "req_cover_create_missing_object",
        url: createUrl,
        splat: `recipes/${fixture.recipe.id}/covers`,
        body: {
          clientMutationId: "cover-create-missing-object",
          imageUrl: `/photos/${missingOwnerKey}`,
        },
        message: "Recipe imageUrl does not exist in storage.",
        context: coverUrlContext,
      },
      {
        requestId: "req_cover_generate_bad_prompt",
        url: generateUrl,
        splat: `recipes/${fixture.recipe.id}/covers/generate`,
        body: {
          clientMutationId: "cover-generate-bad-prompt",
          promptAddition: { nope: true },
        },
        message: "promptAddition must be a string",
      },
    ];

    for (const testCase of cases) {
      const response = await action(routeArgs(jsonRequest(
        testCase.url,
        "POST",
          fixture.ownerKitchenWrite.token,
          testCase.requestId,
          testCase.body,
      ), testCase.splat, testCase.context));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        requestId: testCase.requestId,
        error: {
          code: "validation_error",
          status: 400,
          message: testCase.message,
        },
      });
    }

    const missingBucketKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/no-bucket-cover.jpg`;
    const missingBucketResponse = await action(routeArgs(jsonRequest(
      createUrl,
      "POST",
      fixture.ownerKitchenWrite.token,
      "req_cover_create_missing_bucket",
      {
        clientMutationId: "cover-create-missing-bucket",
        imageUrl: `/photos/${missingBucketKey}`,
      },
    ), `recipes/${fixture.recipe.id}/covers`));
    expect(missingBucketResponse.status).toBe(500);
    await expect(missingBucketResponse.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_create_missing_bucket",
      error: {
        code: "internal_error",
        status: 500,
        message: "Stored recipe image assignment requires the PHOTOS bucket.",
      },
    });

    const storageFailureKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/storage-failure-cover.jpg`;
    const storageError = new Error("R2 read failed");
    const throwingBucket = {
      get: vi.fn(async () => {
        throw storageError;
      }),
    } as unknown as R2Bucket;
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_cover_create_storage_failure",
      method: "POST",
      path: `/api/v1/recipes/${fixture.recipe.id}/covers`,
      error: {
        name: storageError.name,
        message: storageError.message,
        stack: storageError.stack,
      },
    });
    const storageFailureResponse = await action(routeArgs(jsonRequest(
      createUrl,
      "POST",
      fixture.ownerKitchenWrite.token,
      "req_cover_create_storage_failure",
      {
        clientMutationId: "cover-create-storage-failure",
        imageUrl: `/photos/${storageFailureKey}`,
      },
    ), `recipes/${fixture.recipe.id}/covers`, backgroundContext({ PHOTOS: throwingBucket })));
    expect(storageFailureResponse.status).toBe(500);
    await expect(storageFailureResponse.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_create_storage_failure",
      error: {
        code: "internal_error",
        status: 500,
        message: "Internal error: Spoonjoy's server hit an unexpected fault",
      },
    });

    await expect(db.recipeCover.count({ where: { recipeId: fixture.recipe.id } })).resolves.toBe(initialCoverCount);
  });

  it("generates AI placeholder cover candidates and returns provider-blocker status for polling", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/generate`;
    const splat = `recipes/${fixture.recipe.id}/covers/generate`;
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_generate_placeholder", {
      clientMutationId: "cover-generate-placeholder",
      promptAddition: "  brighter   herbs\nand tighter crop  ",
      activateWhenReady: true,
    }), splat));
    const payload = await readJson(response);

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_generate_placeholder",
      data: {
        activeCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        previousActiveCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        createdCover: expect.objectContaining({
          sourceType: "ai-placeholder",
          status: "failed",
          generationStatus: "failed",
          failureReason: expect.stringContaining("missing_image_provider_config"),
          sourceSpoonId: null,
        }),
        generationStatus: "failed",
        mutation: { clientMutationId: "cover-generate-placeholder", replayed: false },
      },
    });
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: payload.data.createdCover.id },
      select: {
        imageUrl: true,
        sourceType: true,
        status: true,
        generationStatus: true,
        failureReason: true,
        promptAddition: true,
      },
    })).resolves.toMatchObject({
      imageUrl: "",
      sourceType: "ai-placeholder",
      status: "failed",
      generationStatus: "failed",
      failureReason: expect.stringContaining("missing_image_provider_config"),
      promptAddition: "brighter herbs and tighter crop",
    });
  });

  it("queues AI placeholder generation through waitUntil for polling", async () => {
    const fixture = await createCoverFixture(db);
    heldJobs = holdCoverJobs();
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/generate`;
    const imageGenRunner = {
      textToImage: vi.fn(async () => ({ bytes: PNG_BYTES, contentType: "image/png" })),
      imageToImage: vi.fn(),
    };
    const { bucket } = mockPhotoBucket();
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_generate_placeholder_wait_until", {
      clientMutationId: "cover-generate-placeholder-wait-until",
      activateWhenReady: false,
    }), `recipes/${fixture.recipe.id}/covers/generate`, { ...backgroundContext({ PHOTOS: bucket }), imageGenRunner }));
    const payload = await readJson(response);

    expect(heldJobs.deferred).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_generate_placeholder_wait_until",
      data: {
        activeCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        createdCover: expect.objectContaining({
          sourceType: "ai-placeholder",
          status: "processing",
          generationStatus: "processing",
          failureReason: null,
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-generate-placeholder-wait-until", replayed: false },
      },
    });
  });

  it("activates cover variants idempotently and rejects conflicting replays", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${fixture.replacementCover.id}`;
    const splat = `recipes/${fixture.recipe.id}/covers/${fixture.replacementCover.id}`;
    const body = { clientMutationId: "activate-replacement-cover", variant: "image" };

    const response = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_activate", body), splat));
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_activate",
      data: {
        activeCover: expect.objectContaining({
          id: fixture.replacementCover.id,
          activeVariant: "image",
          displayUrl: "https://spoonjoy.app/photos/covers/cover-replacement-raw.jpg",
        }),
        previousActiveCover: expect.objectContaining({ id: fixture.activeCover.id, activeVariant: "stylized" }),
        mutation: { clientMutationId: "activate-replacement-cover", replayed: false },
      },
    });

    const replay = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_activate_replay", body), splat));
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_activate_replay",
      data: { mutation: { clientMutationId: "activate-replacement-cover", replayed: true } },
    });

    const conflict = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_activate_conflict", {
      clientMutationId: "activate-replacement-cover",
      variant: "stylized",
    }), splat));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_activate_conflict",
      error: { code: "idempotency_conflict", status: 409 },
    });

    const invalidVariant = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_activate_invalid_variant", {
      clientMutationId: "activate-replacement-cover-invalid-variant",
      variant: "thumbnail",
    }), splat));
    expect(invalidVariant.status).toBe(400);
    await expect(invalidVariant.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_activate_invalid_variant",
      error: {
        code: "validation_error",
        status: 400,
        message: "variant must be image or stylized",
      },
    });
  });

  it("returns not_found for stale cover activate and archive ids", async () => {
    const fixture = await createCoverFixture(db);
    const missingCoverID = "cover_missing";
    const missingUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${missingCoverID}`;
    const missingSplat = `recipes/${fixture.recipe.id}/covers/${missingCoverID}`;

    const activate = await action(routeArgs(jsonRequest(missingUrl, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_activate_missing", {
      clientMutationId: "activate-missing-cover",
      variant: "image",
    }), missingSplat));
    expect(activate.status).toBe(404);
    await expect(activate.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_activate_missing",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe_cover", coverId: missingCoverID },
      },
    });

    const archive = await action(routeArgs(jsonRequest(missingUrl, "DELETE", fixture.ownerKitchenWrite.token, "req_cover_archive_missing", {
      clientMutationId: "archive-missing-cover",
      confirmNoCover: true,
    }), missingSplat));
    expect(archive.status).toBe(404);
    await expect(archive.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_archive_missing",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe_cover", coverId: missingCoverID },
      },
    });
  });

  it("rejects regenerating covers that have no source image", async () => {
    const fixture = await createCoverFixture(db);
    heldJobs = holdCoverJobs();
    const emptySourceCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "",
        sourceImageUrl: "",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    const fallbackSourceCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "/photos/covers/cover-fallback-source.jpg",
        sourceType: "import",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/regenerate`;
    const missingResponse = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_missing", {
      clientMutationId: "cover-regenerate-missing",
      coverId: "cover_missing",
    }), `recipes/${fixture.recipe.id}/covers/regenerate`));
    expect(missingResponse.status).toBe(404);
    await expect(missingResponse.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_regenerate_missing",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe_cover", coverId: "cover_missing" },
      },
    });

    const archivedResponse = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_archived", {
      clientMutationId: "cover-regenerate-archived",
      coverId: fixture.archivedCover.id,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`));
    expect(archivedResponse.status).toBe(400);
    await expect(archivedResponse.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_regenerate_archived",
      error: {
        code: "validation_error",
        status: 400,
        message: "Archived covers cannot be regenerated",
      },
    });

    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_empty_source", {
      clientMutationId: "cover-regenerate-empty-source",
      coverId: emptySourceCover.id,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_regenerate_empty_source",
      error: {
        code: "validation_error",
        status: 400,
        message: "Cover has no source image",
      },
    });

    const fallbackSourceResponse = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_fallback_source", {
      clientMutationId: "cover-regenerate-fallback-source",
      coverId: fallbackSourceCover.id,
      activateWhenReady: false,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`, backgroundContext()));
    const fallbackSourcePayload = await readJson(fallbackSourceResponse);
    const updatedFallbackCover = await db.recipeCover.findUniqueOrThrow({ where: { id: fallbackSourceCover.id } });

    expect(heldJobs.deferred).toHaveBeenCalledTimes(1);
    expect(fallbackSourceResponse.status).toBe(200);
    expect(fallbackSourcePayload).toMatchObject({
      ok: true,
      requestId: "req_cover_regenerate_fallback_source",
      data: {
        activeCover: expect.objectContaining({ id: fixture.activeCover.id }),
        createdCover: expect.objectContaining({
          id: fallbackSourceCover.id,
          sourceType: "import",
          status: "processing",
          generationStatus: "processing",
          sourceImageUrl: "https://spoonjoy.app/photos/covers/cover-fallback-source.jpg",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-regenerate-fallback-source", replayed: false },
      },
    });
    expect(updatedFallbackCover.sourceImageUrl).toBe("/photos/covers/cover-fallback-source.jpg");
  });

  it("passes bounded prompt additions through cover regeneration", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/regenerate`;
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_prompt_addition", {
      clientMutationId: "cover-regenerate-prompt-addition",
      coverId: fixture.replacementCover.id,
      promptAddition: `  keep   same\nplate ${"x".repeat(260)}  `,
      activateWhenReady: true,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`));
    const payload = await readJson(response);

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_regenerate_prompt_addition",
      data: {
        activeCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        previousActiveCover: expect.objectContaining({
          id: fixture.activeCover.id,
          activeVariant: "stylized",
        }),
        // The replacement cover already has a stylized image, so regenerating it adds a child
        // cover rather than overwriting that image. No provider is configured, so the child fails.
        createdCover: expect.objectContaining({
          id: expect.not.stringMatching(`^${fixture.replacementCover.id}$`),
          status: "failed",
          generationStatus: "failed",
          failureReason: expect.stringContaining("missing_image_provider_config"),
        }),
        generationStatus: "failed",
        mutation: { clientMutationId: "cover-regenerate-prompt-addition", replayed: false },
      },
    });
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: payload.data.createdCover.id },
      select: { promptAddition: true, parentCoverId: true },
    })).resolves.toEqual({
      promptAddition: `keep same plate ${"x".repeat(224)}`,
      parentCoverId: fixture.replacementCover.id,
    });
    // The child is new, so the stuck-generation check times it from its own createdAt.
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: fixture.replacementCover.id },
      select: { stylizedImageUrl: true, status: true, promptAddition: true, parentCoverId: true },
    })).resolves.toEqual({
      stylizedImageUrl: fixture.replacementCover.stylizedImageUrl,
      status: fixture.replacementCover.status,
      promptAddition: null,
      parentCoverId: null,
    });
  });

  it("sets an explicit no-cover state only after destructive confirmation", async () => {
    const fixture = await createCoverFixture(db);
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const splat = `recipes/${fixture.recipe.id}/covers`;

    const rejected = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_none_reject", {
      clientMutationId: "set-no-cover-reject",
      confirmNoCover: false,
    }), splat));
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_none_reject",
      error: { code: "validation_error", status: 400 },
    });

    const response = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_none", {
      clientMutationId: "set-no-cover",
      confirmNoCover: true,
    }), splat));
    const payload = await readJson(response);
    const recipe = await db.recipe.findUniqueOrThrow({ where: { id: fixture.recipe.id } });

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_none",
      data: {
        activeCover: null,
        previousActiveCover: expect.objectContaining({ id: fixture.activeCover.id }),
        mutation: { clientMutationId: "set-no-cover", replayed: false },
      },
    });
    expect(recipe).toMatchObject({ activeCoverId: null, activeCoverVariant: null, coverMode: "none" });
  });

  it("answers a committed cover mutation without recovery, and retries saving its response once", async () => {
    // The response save after a committed write used to be tried once, and its failure was
    // answered as a 500 even though the cover had already been cleared.
    const fixture = await createCoverFixture(db);
    const originalUpdate = db.apiIdempotencyKey.update;
    const updateSpy = vi.fn(originalUpdate).mockRejectedValueOnce(new Error("idempotency completion unavailable"));
    db.apiIdempotencyKey.update = updateSpy as unknown as typeof db.apiIdempotencyKey.update;
    const clearCover = (requestId: string) => action(routeArgs(jsonRequest(
      `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`,
      "PATCH",
      fixture.ownerKitchenWrite.token,
      requestId,
      { clientMutationId: "cover-none-completion-failure", confirmNoCover: true },
    ), `recipes/${fixture.recipe.id}/covers`));

    try {
      const response = await clearCover("req_cover_completion_failure_no_recovery");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        ok: true,
        requestId: "req_cover_completion_failure_no_recovery",
        data: { mutation: { clientMutationId: "cover-none-completion-failure", replayed: false } },
      });
      expect(updateSpy).toHaveBeenCalledTimes(2);
      await expect(db.recipe.findUniqueOrThrow({ where: { id: fixture.recipe.id } })).resolves.toMatchObject({
        activeCoverId: null,
        coverMode: "none",
      });
      await expect(db.apiIdempotencyKey.findFirstOrThrow({
        where: { userId: fixture.owner.id, key: "cover-none-completion-failure" },
      })).resolves.toMatchObject({ responseStatus: 200 });

      const replay = await clearCover("req_cover_completion_failure_replay");
      expect(replay.status).toBe(200);
      await expect(replay.json()).resolves.toMatchObject({
        requestId: "req_cover_completion_failure_replay",
        data: { mutation: { clientMutationId: "cover-none-completion-failure", replayed: true } },
      });
    } finally {
      db.apiIdempotencyKey.update = originalUpdate;
    }
  });

  it("handles stale active cover pointers when clearing covers", async () => {
    const fixture = await createCoverFixture(db);
    const otherRecipe = await db.recipe.create({
      data: {
        ...createTestRecipe(fixture.owner.id),
        title: `Other cover recipe ${faker.string.alphanumeric(8)}`,
      },
    });
    const otherCover = await db.recipeCover.create({
      data: {
        recipeId: otherRecipe.id,
        imageUrl: "/photos/covers/other-recipe-cover.jpg",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    await db.recipe.update({
      where: { id: fixture.recipe.id },
      data: {
        activeCoverId: otherCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });

    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const response = await action(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_none_stale_active", {
      clientMutationId: "set-no-cover-stale-active",
      confirmNoCover: true,
    }), `recipes/${fixture.recipe.id}/covers`));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_none_stale_active",
      data: {
        activeCover: null,
        previousActiveCover: null,
        mutation: { clientMutationId: "set-no-cover-stale-active", replayed: false },
      },
    });
  });

  it("archives active covers with replacement or no-cover confirmation", async () => {
    const fixture = await createCoverFixture(db);
    const inactiveCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "/photos/covers/cover-inactive-archive.jpg",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    const inactiveUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${inactiveCover.id}`;
    const inactiveSplat = `recipes/${fixture.recipe.id}/covers/${inactiveCover.id}`;
    const inactiveResponse = await action(routeArgs(jsonRequest(inactiveUrl, "DELETE", fixture.ownerKitchenWrite.token, "req_cover_archive_inactive", {
      clientMutationId: "archive-inactive",
      deleteSafeObjects: false,
    }), inactiveSplat));
    const inactivePayload = await readJson(inactiveResponse);

    expect(inactiveResponse.status).toBe(200);
    expect(inactivePayload).toMatchObject({
      ok: true,
      requestId: "req_cover_archive_inactive",
      data: {
        activeCover: expect.objectContaining({ id: fixture.activeCover.id }),
        archivedCover: expect.objectContaining({ id: inactiveCover.id, status: "archived" }),
        warnings: [],
        mutation: { clientMutationId: "archive-inactive", replayed: false },
      },
    });

    const headerMutationCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "/photos/covers/cover-header-mutation.jpg",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    const headerMutationUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${headerMutationCover.id}`;
    const headerMutationResponse = await action(routeArgs(new UndiciRequest(headerMutationUrl, {
      method: "DELETE",
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_archive_header_mutation", {
        "Content-Type": "application/json",
        "X-Client-Mutation-Id": "archive-inactive-header",
      }),
      body: JSON.stringify({ deleteSafeObjects: false }),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers/${headerMutationCover.id}`));
    expect(headerMutationResponse.status).toBe(200);
    await expect(headerMutationResponse.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_archive_header_mutation",
      data: {
        archivedCover: expect.objectContaining({ id: headerMutationCover.id, status: "archived" }),
        warnings: [],
        mutation: { clientMutationId: "archive-inactive-header", replayed: false },
      },
    });

    const queryMutationCover = await db.recipeCover.create({
      data: {
        recipeId: fixture.recipe.id,
        imageUrl: "/photos/covers/cover-query-mutation.jpg",
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "none",
        createdById: fixture.owner.id,
      },
    });
    const queryMutationUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${queryMutationCover.id}?clientMutationId=archive-inactive-query`;
    const queryMutationResponse = await action(routeArgs(new UndiciRequest(queryMutationUrl, {
      method: "DELETE",
      headers: bearer(fixture.ownerKitchenWrite.token, "req_cover_archive_query_mutation", {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ deleteSafeObjects: false }),
    }) as unknown as Request, `recipes/${fixture.recipe.id}/covers/${queryMutationCover.id}`));
    expect(queryMutationResponse.status).toBe(200);
    await expect(queryMutationResponse.json()).resolves.toMatchObject({
      ok: true,
      requestId: "req_cover_archive_query_mutation",
      data: {
        archivedCover: expect.objectContaining({ id: queryMutationCover.id, status: "archived" }),
        warnings: [],
        mutation: { clientMutationId: "archive-inactive-query", replayed: false },
      },
    });

    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${fixture.activeCover.id}`;
    const splat = `recipes/${fixture.recipe.id}/covers/${fixture.activeCover.id}`;

    const rejected = await action(routeArgs(jsonRequest(url, "DELETE", fixture.ownerKitchenWrite.token, "req_cover_archive_reject", {
      clientMutationId: "archive-active-reject",
    }), splat));
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_archive_reject",
      error: { code: "validation_error", status: 400 },
    });

    const response = await action(routeArgs(jsonRequest(url, "DELETE", fixture.ownerKitchenWrite.token, "req_cover_archive", {
      clientMutationId: "archive-active",
      replacementCoverId: fixture.replacementCover.id,
      replacementVariant: "image",
      deleteSafeObjects: true,
    }), splat));
    const payload = await readJson(response);
    const archived = await db.recipeCover.findUniqueOrThrow({ where: { id: fixture.activeCover.id } });
    const recipe = await db.recipe.findUniqueOrThrow({ where: { id: fixture.recipe.id } });

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      requestId: "req_cover_archive",
      data: {
        activeCover: expect.objectContaining({ id: fixture.replacementCover.id, activeVariant: "image" }),
        previousActiveCover: expect.objectContaining({ id: fixture.activeCover.id, activeVariant: "stylized" }),
        archivedCover: expect.objectContaining({ id: fixture.activeCover.id, status: "archived" }),
        warnings: ["deleteSafeObjects is not implemented; the cover record was archived without deleting image objects."],
        mutation: { clientMutationId: "archive-active", replayed: false },
      },
    });
    expect(archived.status).toBe("archived");
    expect(archived.archivedAt).toBeTruthy();
    expect(recipe).toMatchObject({
      activeCoverId: fixture.replacementCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("creates covers from spoon photos and regenerates editorial variants through waitUntil", async () => {
    const fixture = await createCoverFixture(db);
    heldJobs = holdCoverJobs();
    const createUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/from-spoon/${fixture.spoon.id}`;
    const createSplat = `recipes/${fixture.recipe.id}/covers/from-spoon/${fixture.spoon.id}`;

    const createResponse = await action(routeArgs(jsonRequest(createUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_spoon", {
      clientMutationId: "cover-from-spoon",
      activate: true,
      generateEditorial: false,
    }), createSplat));
    const createPayload = await readJson(createResponse);

    expect(createResponse.status).toBe(201);
    expect(createPayload).toMatchObject({
      ok: true,
      requestId: "req_cover_from_spoon",
      data: {
        activeCover: expect.objectContaining({
          sourceType: "spoon",
          activeVariant: "image",
          imageUrl: "https://spoonjoy.app/photos/spoons/cover-source-spoon.jpg",
        }),
        createdCover: expect.objectContaining({
          sourceType: "spoon",
          sourceSpoonId: fixture.spoon.id,
          generationStatus: "none",
        }),
        generationStatus: "none",
        mutation: { clientMutationId: "cover-from-spoon", replayed: false },
      },
    });

    const createdCoverId = createPayload.data.createdCover.id as string;
    const regenerateUrl = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/regenerate`;
    const regenerateResponse = await action(routeArgs(jsonRequest(regenerateUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate", {
      clientMutationId: "cover-regenerate",
      coverId: createdCoverId,
      activateWhenReady: true,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`, backgroundContext()));
    const regeneratePayload = await readJson(regenerateResponse);

    expect(regenerateResponse.status).toBe(200);
    expect(regeneratePayload).toMatchObject({
      ok: true,
      requestId: "req_cover_regenerate",
      data: {
        createdCover: expect.objectContaining({
          id: createdCoverId,
          status: "processing",
          generationStatus: "processing",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-regenerate", replayed: false },
      },
    });

    const inactiveCreateResponse = await action(routeArgs(jsonRequest(createUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_spoon_inactive", {
      clientMutationId: "cover-from-spoon-inactive",
      activate: false,
      generateEditorial: false,
    }), createSplat));
    const inactiveCreatePayload = await readJson(inactiveCreateResponse);

    expect(inactiveCreateResponse.status).toBe(201);
    expect(inactiveCreatePayload).toMatchObject({
      ok: true,
      requestId: "req_cover_from_spoon_inactive",
      data: {
        activeCover: expect.objectContaining({
          id: createdCoverId,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          sourceType: "spoon",
          sourceSpoonId: fixture.spoon.id,
          generationStatus: "none",
        }),
        generationStatus: "none",
        mutation: { clientMutationId: "cover-from-spoon-inactive", replayed: false },
      },
    });

    const inactiveCoverId = inactiveCreatePayload.data.createdCover.id as string;
    const regenerateInactiveResponse = await action(routeArgs(jsonRequest(regenerateUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_regenerate_inactive", {
      clientMutationId: "cover-regenerate-inactive",
      coverId: inactiveCoverId,
      activateWhenReady: false,
    }), `recipes/${fixture.recipe.id}/covers/regenerate`, backgroundContext()));
    const regenerateInactivePayload = await readJson(regenerateInactiveResponse);

    expect(regenerateInactiveResponse.status).toBe(200);
    expect(regenerateInactivePayload).toMatchObject({
      ok: true,
      requestId: "req_cover_regenerate_inactive",
      data: {
        activeCover: expect.objectContaining({
          id: createdCoverId,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          id: inactiveCoverId,
          status: "processing",
          generationStatus: "processing",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-regenerate-inactive", replayed: false },
      },
    });

    const editorialResponse = await action(routeArgs(jsonRequest(createUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_spoon_editorial", {
      clientMutationId: "cover-from-spoon-editorial",
      activate: false,
      generateEditorial: true,
    }), createSplat, backgroundContext()));
    const editorialPayload = await readJson(editorialResponse);

    expect(editorialResponse.status).toBe(201);
    expect(editorialPayload).toMatchObject({
      ok: true,
      requestId: "req_cover_from_spoon_editorial",
      data: {
        activeCover: expect.objectContaining({
          id: createdCoverId,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          sourceType: "spoon",
          sourceSpoonId: fixture.spoon.id,
          status: "processing",
          generationStatus: "processing",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-from-spoon-editorial", replayed: false },
      },
    });

    const activatingEditorialResponse = await action(routeArgs(jsonRequest(createUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_spoon_editorial_activate", {
      clientMutationId: "cover-from-spoon-editorial-activate",
      activate: true,
      generateEditorial: true,
    }), createSplat, backgroundContext()));
    const activatingEditorialPayload = await readJson(activatingEditorialResponse);

    expect(activatingEditorialResponse.status).toBe(201);
    expect(activatingEditorialPayload).toMatchObject({
      ok: true,
      requestId: "req_cover_from_spoon_editorial_activate",
      data: {
        activeCover: expect.objectContaining({
          id: createdCoverId,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          sourceType: "spoon",
          sourceSpoonId: fixture.spoon.id,
          status: "processing",
          generationStatus: "processing",
        }),
        generationStatus: "processing",
        mutation: { clientMutationId: "cover-from-spoon-editorial-activate", replayed: false },
      },
    });

    expect(heldJobs.deferred).toHaveBeenCalledTimes(4);
    await heldJobs.release();
    heldJobs = undefined;
    const syncResponse = await action(routeArgs(jsonRequest(createUrl, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_spoon_sync_editorial", {
      clientMutationId: "cover-from-spoon-sync-editorial",
      activate: false,
      generateEditorial: true,
    }), createSplat));
    const syncPayload = await readJson(syncResponse);

    expect(syncResponse.status).toBe(201);
    expect(syncPayload).toMatchObject({
      ok: true,
      requestId: "req_cover_from_spoon_sync_editorial",
      data: {
        activeCover: expect.objectContaining({
          id: createdCoverId,
          activeVariant: "image",
        }),
        createdCover: expect.objectContaining({
          sourceType: "spoon",
          sourceSpoonId: fixture.spoon.id,
          status: "ready",
          generationStatus: "failed",
          failureReason: "missing_image_provider_config",
        }),
        generationStatus: "failed",
        mutation: { clientMutationId: "cover-from-spoon-sync-editorial", replayed: false },
      },
    });
  });

  it("returns not_found when creating covers from missing spoon photos", async () => {
    const fixture = await createCoverFixture(db);
    const missingSpoonId = "spoon_missing";
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/from-spoon/${missingSpoonId}`;
    const response = await action(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_from_missing_spoon", {
      clientMutationId: "cover-from-missing-spoon",
    }), `recipes/${fixture.recipe.id}/covers/from-spoon/${missingSpoonId}`));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_from_missing_spoon",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe_spoon", spoonId: missingSpoonId },
      },
    });
  });

  it("normalizes non-error cover mutation failures", async () => {
    const fixture = await createCoverFixture(db);
    vi.resetModules();
    vi.doMock("~/lib/recipe-cover.server", async (importOriginal) => ({
      ...(await importOriginal<typeof import("~/lib/recipe-cover.server")>()),
      setActiveRecipeCover: vi.fn(async () => {
        throw "plain cover failure";
      }),
    }));
    const { action: mockedAction } = await import("~/routes/api.v1.$");
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers/${fixture.replacementCover.id}`;
    const response = await mockedAction(routeArgs(jsonRequest(url, "PATCH", fixture.ownerKitchenWrite.token, "req_cover_plain_failure", {
      clientMutationId: "activate-plain-failure",
      variant: "image",
    }), `recipes/${fixture.recipe.id}/covers/${fixture.replacementCover.id}`));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_plain_failure",
      error: {
        code: "validation_error",
        status: 400,
        message: "The cover change threw a value that is not an Error",
      },
    });
  });

  it("maps activation failures during JSON cover creation", async () => {
    const fixture = await createCoverFixture(db);
    vi.resetModules();
    vi.doMock("~/lib/recipe-cover.server", async (importOriginal) => ({
      ...(await importOriginal<typeof import("~/lib/recipe-cover.server")>()),
      setActiveRecipeCover: vi.fn(async () => {
        throw new Error("Cover was not found");
      }),
    }));
    const { action: mockedAction } = await import("~/routes/api.v1.$");
    const url = `http://localhost/api/v1/recipes/${fixture.recipe.id}/covers`;
    const photoBucket = mockPhotoBucket();
    const imageKey = `recipes/${fixture.owner.id}/${fixture.recipe.id}/activation-failure.jpg`;
    photoBucket.keys.add(imageKey);
    const response = await mockedAction(routeArgs(jsonRequest(url, "POST", fixture.ownerKitchenWrite.token, "req_cover_create_activation_failure", {
      clientMutationId: "cover-create-activation-failure",
      imageUrl: `/photos/${imageKey}`,
      activate: true,
      generateEditorial: false,
    }), `recipes/${fixture.recipe.id}/covers`, backgroundContext({ PHOTOS: photoBucket.bucket })));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requestId: "req_cover_create_activation_failure",
      error: {
        code: "not_found",
        status: 404,
        details: { resource: "recipe_cover" },
      },
    });
  });
});
