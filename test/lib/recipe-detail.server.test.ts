import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { loadRecipeDetail, handleRecipeDetailAction } from "~/lib/recipe-detail.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1 } from "../helpers/sqlite-d1";
import { idForWriteToken, sentForm } from "~/lib/d1-write-retry.server";
import { OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 1, 2, 3]);

async function makeAuthedRequest(userId: string, recipeId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  const setCookie = await sessionStorage.commitSession(session);
  const cookie = setCookie.split(";")[0];
  const headers = new Headers();
  headers.set("Cookie", cookie);
  return new UndiciRequest(`http://localhost/recipes/${recipeId}`, { headers });
}

async function makeAuthedPostRequest(userId: string, recipeId: string, formData: UndiciFormData) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  const setCookie = await sessionStorage.commitSession(session);
  const cookie = setCookie.split(";")[0];
  const headers = new Headers();
  headers.set("Cookie", cookie);
  return new UndiciRequest(`http://localhost/recipes/${recipeId}`, {
    method: "POST",
    headers,
    body: formData,
  });
}

async function makeUser() {
  return db.user.create({
    data: {
      email: faker.internet.email(),
      username: faker.internet.username() + "_" + faker.string.alphanumeric(8),
    },
  });
}

function photoFile(name = "recipe-photo.png", bytes: Uint8Array = PNG_BYTES, type = "image/png") {
  return new File([bytes], name, { type });
}

function mockPhotoBucket() {
  return {
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  } as unknown as R2Bucket;
}

describe("loadRecipeDetail sourceRecipe", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("returns recipe.sourceRecipe === null when the recipe is not a fork", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Standalone", chefId: chef.id },
    });

    const request = await makeAuthedRequest(chef.id, recipe.id) as unknown as Request;
    const result = await loadRecipeDetail({
      request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    });

    expect((result.recipe as { sourceRecipe?: unknown }).sourceRecipe).toBeNull();
  });

  it("returns sourceRecipe with chef.username when forked from a live source", async () => {
    const chefA = await makeUser();
    const chefB = await makeUser();
    const source = await db.recipe.create({
      data: { title: "Original", chefId: chefA.id },
    });
    const fork = await db.recipe.create({
      data: { title: "Forked", chefId: chefB.id, sourceRecipeId: source.id },
    });

    const request = await makeAuthedRequest(chefB.id, fork.id) as unknown as Request;
    const result = await loadRecipeDetail({
      request,
      params: { id: fork.id },
      context: { cloudflare: { env: null } } as any,
    });

    const sourceRecipe = (result.recipe as {
      sourceRecipe: { id: string; title: string; deletedAt: Date | null; chef: { username: string } } | null;
    }).sourceRecipe;
    expect(sourceRecipe).not.toBeNull();
    expect(sourceRecipe!.id).toBe(source.id);
    expect(sourceRecipe!.title).toBe("Original");
    expect(sourceRecipe!.deletedAt).toBeNull();
    expect(sourceRecipe!.chef.username).toBe(chefA.username);
  });

  it("returns sourceRecipe with deletedAt set when the source was soft-deleted", async () => {
    const chefA = await makeUser();
    const chefB = await makeUser();
    const source = await db.recipe.create({
      data: { title: "GhostOriginal", chefId: chefA.id },
    });
    const fork = await db.recipe.create({
      data: { title: "ForkOfGhost", chefId: chefB.id, sourceRecipeId: source.id },
    });
    const deletedAt = new Date("2026-04-01T00:00:00Z");
    await db.recipe.update({
      where: { id: source.id },
      data: { deletedAt },
    });

    const request = await makeAuthedRequest(chefB.id, fork.id) as unknown as Request;
    const result = await loadRecipeDetail({
      request,
      params: { id: fork.id },
      context: { cloudflare: { env: null } } as any,
    });

    const sourceRecipe = (result.recipe as {
      sourceRecipe: { id: string; title: string; deletedAt: Date | null; chef: { username: string } } | null;
    }).sourceRecipe;
    expect(sourceRecipe).not.toBeNull();
    expect(sourceRecipe!.deletedAt).not.toBeNull();
    expect(sourceRecipe!.chef.username).toBe(chefA.username);
  });
});

describe("handleRecipeDetailAction cover generation actions", () => {
  beforeEach(async () => { await cleanupDatabase(); });
  afterEach(async () => { await cleanupDatabase(); });

  it("queues spoon-photo cover creation with an activation guard when requested", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Guarded Spoon Cover", chefId: chef.id },
    });
    const spoon = await db.recipeSpoon.create({
      data: {
        recipeId: recipe.id,
        chefId: chef.id,
        photoUrl: "/photos/spoons/guarded.jpg",
      },
    });
    const formData = new UndiciFormData();
    formData.append("intent", "createCoverFromSpoon");
    formData.append("spoonId", spoon.id);
    formData.append("activateWhenReady", "true");
    const captured: Promise<unknown>[] = [];

    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: {
        cloudflare: {
          env: null,
          ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
        },
      } as any,
    });

    expect(result).toMatchObject({ success: true, intent: "createCoverFromSpoon" });
    expect(captured).toHaveLength(1);
    const cover = await db.recipeCover.findFirstOrThrow({
      where: { recipeId: recipe.id, sourceSpoonId: spoon.id },
    });
    expect(cover).toMatchObject({
      imageUrl: spoon.photoUrl,
      sourceImageUrl: spoon.photoUrl,
      sourceType: "spoon",
      generationStatus: "processing",
    });
    await Promise.all(captured);
  });

  it("preserves an existing source image while queuing guarded cover regeneration", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Guarded Regeneration", chefId: chef.id },
    });
    const cover = await db.recipeCover.create({
      data: {
        recipeId: recipe.id,
        imageUrl: "/photos/covers/display.jpg",
        sourceImageUrl: "/photos/covers/original-source.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipe.id },
      data: {
        activeCoverId: cover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const formData = new UndiciFormData();
    formData.append("intent", "regenerateRecipeCover");
    formData.append("coverId", cover.id);
    formData.append("activateWhenReady", "true");
    const captured: Promise<unknown>[] = [];

    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: {
        cloudflare: {
          env: null,
          ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
        },
      } as any,
    });

    expect(result).toEqual({ success: true, intent: "regenerateRecipeCover", coverId: cover.id });
    expect(captured).toHaveLength(1);
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: cover.id },
      select: { sourceImageUrl: true, generationStatus: true },
    })).resolves.toEqual({
      sourceImageUrl: "/photos/covers/original-source.jpg",
      generationStatus: "processing",
    });
    await Promise.all(captured);
  });

  it("uses the display image as the regeneration source when no source image is stored", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Fallback Regeneration", chefId: chef.id },
    });
    const cover = await db.recipeCover.create({
      data: {
        recipeId: recipe.id,
        imageUrl: "/photos/covers/display-only.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    const formData = new UndiciFormData();
    formData.append("intent", "regenerateRecipeCover");
    formData.append("coverId", cover.id);
    const captured: Promise<unknown>[] = [];

    await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: {
        cloudflare: {
          env: null,
          ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
        },
      } as any,
    });

    expect(captured).toHaveLength(1);
    await expect(db.recipeCover.findUniqueOrThrow({
      where: { id: cover.id },
      select: { sourceImageUrl: true, generationStatus: true },
    })).resolves.toEqual({
      sourceImageUrl: "/photos/covers/display-only.jpg",
      generationStatus: "processing",
    });
    await Promise.all(captured);
  });

  it("creates a direct first-photo cover without posting a Spoon or generating editorial art", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Direct First Photo", chefId: chef.id },
    });
    const formData = new UndiciFormData();
    formData.append("intent", "createFirstPhotoCover");
    formData.append("photo", photoFile("direct.png"));
    formData.append("postAsSpoon", "false");
    formData.append("generateEditorial", "false");
    formData.append("activateWhenReady", "false");

    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    });

    expect(result).toMatchObject({
      success: true,
      intent: "createFirstPhotoCover",
      spoon: null,
      coverId: expect.any(String),
    });
    const cover = await db.recipeCover.findUniqueOrThrow({
      where: { id: (result as { coverId: string }).coverId },
    });
    expect(cover).toMatchObject({
      recipeId: recipe.id,
      sourceType: "chef-upload",
      sourceSpoonId: null,
      status: "ready",
      generationStatus: "none",
    });
    await expect(db.recipeSpoon.count({ where: { recipeId: recipe.id } })).resolves.toBe(0);
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
  });

  it("rejects missing photos, invalid cookedAt values, and unsupported direct upload images", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "First Photo Rejections", chefId: chef.id },
    });
    const noPhoto = new UndiciFormData();
    noPhoto.append("intent", "createFirstPhotoCover");

    await expect(handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, noPhoto) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).rejects.toMatchObject({ status: 400 });

    const invalidCookedAt = new UndiciFormData();
    invalidCookedAt.append("intent", "createFirstPhotoCover");
    invalidCookedAt.append("photo", photoFile("invalid-cooked-at.png"));
    invalidCookedAt.append("cookedAt", "not-a-date");
    await expect(handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, invalidCookedAt) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).rejects.toMatchObject({ status: 400 });

    // A bare wall-clock time from a datetime-local field has no timezone; the Worker runs in UTC,
    // so reading it as UTC would shift the cook by the cook's own offset (ui-map bug 17).
    const zonelessCookedAt = new UndiciFormData();
    zonelessCookedAt.append("intent", "createFirstPhotoCover");
    zonelessCookedAt.append("photo", photoFile("zoneless-cooked-at.png"));
    zonelessCookedAt.append("postAsSpoon", "true");
    zonelessCookedAt.append("cookedAt", "2026-07-14T19:30");
    await expect(handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, zonelessCookedAt) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).rejects.toMatchObject({ status: 400 });
    expect(await db.recipeSpoon.count({ where: { recipeId: recipe.id } })).toBe(0);

    const gif = new UndiciFormData();
    gif.append("intent", "createFirstPhotoCover");
    gif.append("photo", photoFile("animated.gif", GIF_BYTES, "image/gif"));
    gif.append("postAsSpoon", "false");
    await expect(handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, gif) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).resolves.toMatchObject({ init: { status: 400 }, data: { intent: "createFirstPhotoCover", error: expect.any(String) } });
  });

  it("rejects first-photo Spoon preservation when the saved Spoon has no photo URL", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Null Spoon Photo", chefId: chef.id },
    });
    const originalCreate = db.recipeSpoon.create;
    db.recipeSpoon.create = vi.fn(async ({ data }: Parameters<typeof db.recipeSpoon.create>[0]) => ({
      id: "spoon_without_photo",
      recipeId: data.recipeId as string,
      chefId: data.chefId as string,
      note: null,
      nextTime: null,
      photoUrl: null,
      cookedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })) as unknown as typeof db.recipeSpoon.create;
    const formData = new UndiciFormData();
    formData.append("intent", "createFirstPhotoCover");
    formData.append("photo", photoFile("null-spoon-photo.png"));
    formData.append("postAsSpoon", "true");
    formData.append("generateEditorial", "false");

    try {
      await expect(handleRecipeDetailAction({
        request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
        params: { id: recipe.id },
        context: { cloudflare: { env: null } } as any,
      })).rejects.toMatchObject({ status: 400 });
    } finally {
      db.recipeSpoon.create = originalCreate;
    }
  });

  it("queues direct first-photo editorialization without activation when requested", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Inactive Editorial First Photo", chefId: chef.id },
    });
    const captured: Promise<unknown>[] = [];
    const formData = new UndiciFormData();
    formData.append("intent", "createFirstPhotoCover");
    formData.append("photo", photoFile("inactive-editorial.png"));
    formData.append("postAsSpoon", "false");
    formData.append("generateEditorial", "true");
    formData.append("activateWhenReady", "false");

    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: {
        cloudflare: {
          env: null,
          ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
        },
      } as any,
    });

    expect(result).toMatchObject({
      success: true,
      intent: "createFirstPhotoCover",
      spoon: null,
      coverId: expect.any(String),
    });
    expect(captured).toHaveLength(1);
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
    await Promise.all(captured);
  });

  it("queues spoon-photo cover creation without an activation guard by default", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Unguarded Spoon Cover", chefId: chef.id },
    });
    const spoon = await db.recipeSpoon.create({
      data: {
        recipeId: recipe.id,
        chefId: chef.id,
        photoUrl: "/photos/spoons/unguarded.jpg",
      },
    });
    const formData = new UndiciFormData();
    formData.append("intent", "createCoverFromSpoon");
    formData.append("spoonId", spoon.id);
    const captured: Promise<unknown>[] = [];

    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: {
        cloudflare: {
          env: null,
          ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
        },
      } as any,
    });

    expect(result).toMatchObject({ success: true, intent: "createCoverFromSpoon" });
    expect(captured).toHaveLength(1);
    await expect(db.recipe.findUniqueOrThrow({
      where: { id: recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
    await Promise.all(captured);
  });

  it("keeps the original first-photo failure when best-effort cleanup also fails", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Cleanup Failure", chefId: chef.id },
    });
    const bucket = mockPhotoBucket();
    vi.mocked(bucket.delete).mockRejectedValue(new Error("delete failed"));
    const originalTransaction = db.$transaction;
    const originalCoverDeleteMany = db.recipeCover.deleteMany;
    const originalSpoonDeleteMany = db.recipeSpoon.deleteMany;
    db.$transaction = vi.fn().mockRejectedValue(new Error("activation failed")) as unknown as typeof db.$transaction;
    db.recipeCover.deleteMany = vi.fn().mockRejectedValue(new Error("cover cleanup failed")) as unknown as typeof db.recipeCover.deleteMany;
    db.recipeSpoon.deleteMany = vi.fn().mockRejectedValue(new Error("spoon cleanup failed")) as unknown as typeof db.recipeSpoon.deleteMany;
    const formData = new UndiciFormData();
    formData.append("intent", "createFirstPhotoCover");
    formData.append("photo", photoFile("cleanup.png"));
    formData.append("postAsSpoon", "true");
    formData.append("generateEditorial", "false");
    formData.append("activateWhenReady", "true");

    try {
      await expect(handleRecipeDetailAction({
        request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
        params: { id: recipe.id },
        context: { cloudflare: { env: { PHOTOS: bucket } } } as any,
      })).rejects.toThrow("activation failed");
      expect(db.recipeCover.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ recipeId: recipe.id }),
      }));
      expect(db.recipeSpoon.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ recipeId: recipe.id }),
      }));
      expect(bucket.delete).toHaveBeenCalled();
    } finally {
      db.$transaction = originalTransaction;
      db.recipeCover.deleteMany = originalCoverDeleteMany;
      db.recipeSpoon.deleteMany = originalSpoonDeleteMany;
    }
  });

  it("touches containing cookbooks when explicitly setting a recipe to no cover", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({
      data: { title: "Coverless Cookbook Sync", chefId: chef.id },
    });
    const cover = await db.recipeCover.create({
      data: {
        recipeId: recipe.id,
        imageUrl: "/photos/covers/coverless-sync.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    const cookbook = await db.cookbook.create({ data: { title: "Cover Sync Box", authorId: chef.id } });
    await db.recipeInCookbook.create({
      data: {
        cookbookId: cookbook.id,
        recipeId: recipe.id,
        addedById: chef.id,
      },
    });
    await db.recipe.update({
      where: { id: recipe.id },
      data: {
        activeCoverId: cover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const oldUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
    await db.cookbook.update({
      where: { id: cookbook.id },
      data: { updatedAt: oldUpdatedAt },
    });

    const formData = new UndiciFormData();
    formData.append("intent", "setRecipeNoCover");
    formData.append("confirmNoCover", "true");

    await expect(handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).resolves.toMatchObject({ success: true, intent: "setRecipeNoCover" });

    await expect(db.recipe.findUniqueOrThrow({
      where: { id: recipe.id },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    })).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "none",
    });
    const touchedCookbook = await db.cookbook.findUniqueOrThrow({
      where: { id: cookbook.id },
      select: { updatedAt: true },
    });
    expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime());
  });
});

describe("handleRecipeDetailAction cover jobs with a form's cover token, without a D1 binding", () => {
  beforeEach(async () => { await cleanupDatabase(); });
  afterEach(async () => { await cleanupDatabase(); });

  const TOKEN = "prisma-cover-token";

  async function postJob(chefId: string, recipeId: string, fields: Record<string, string | File>) {
    const formData = new UndiciFormData();
    for (const [key, value] of Object.entries(fields)) formData.append(key, value);
    const captured: Promise<unknown>[] = [];
    const result = await handleRecipeDetailAction({
      request: await makeAuthedPostRequest(chefId, recipeId, formData) as unknown as Request,
      params: { id: recipeId },
      context: {
        cloudflare: { env: null, ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) } },
      } as any,
    });
    // Each started job finishes (with no image provider, as failed) before the test sets the cover's state.
    await Promise.all(captured);
    return { result, jobs: captured.length };
  }

  async function chefAndRecipe() {
    const chef = await makeUser();
    const recipe = await db.recipe.create({ data: { title: `Token ${faker.string.alphanumeric(6)}`, chefId: chef.id } });
    return { chef, recipe };
  }

  /** The id of the cover that a post of `fields` makes. */
  async function tokenCoverId(recipeId: string, chefId: string, fields: Record<string, string | File>, target = "") {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    return (await sentForm(`cover:${recipeId}:${fields.intent as string}:${target}`, chefId, form, "coverToken")).id;
  }

  /** The answer to a job sent again with other words than the ones its first send saved. */
  function savedEarlier(intent: string, recipeId: string, coverId: string) {
    return {
      result: {
        init: { status: 409 },
        data: { intent, savedEarlier: { href: `/recipes/${recipeId}?cover=${coverId}` } },
      },
      jobs: 0,
    };
  }

  it("makes one cover from a cook's photo per token, and restarts its job only while it never started", async () => {
    const { chef, recipe } = await chefAndRecipe();
    const spoon = await db.recipeSpoon.create({ data: { recipeId: recipe.id, chefId: chef.id, photoUrl: "/photos/spoons/t.jpg" } });
    const fields = { intent: "createCoverFromSpoon", spoonId: spoon.id, coverToken: TOKEN };
    const coverId = await tokenCoverId(recipe.id, chef.id, fields, spoon.id);

    const first = await postJob(chef.id, recipe.id, fields);
    expect(first).toEqual({ result: { success: true, intent: "createCoverFromSpoon", coverId }, jobs: 1 });
    // Its job has not marked its start, so a resubmit starts it (as after a 503).
    await db.recipeCover.update({ where: { id: coverId }, data: { generationStatus: "processing", generationStartedAt: null } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 1 });
    await db.recipeCover.update({ where: { id: coverId }, data: { generationStartedAt: new Date() } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 0 });
    await expect(postJob(chef.id, recipe.id, { ...fields, promptAddition: "blue light" }))
      .resolves.toMatchObject(savedEarlier("createCoverFromSpoon", recipe.id, coverId));
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(1);
  });

  it("makes one AI placeholder cover per token, and restarts its job only while it never started", async () => {
    const { chef, recipe } = await chefAndRecipe();
    const fields = { intent: "generateRecipeCoverPlaceholder", coverToken: TOKEN };
    const coverId = await tokenCoverId(recipe.id, chef.id, fields);

    const first = await postJob(chef.id, recipe.id, fields);
    expect(first).toEqual({ result: { success: true, intent: "generateRecipeCoverPlaceholder", coverId }, jobs: 1 });
    await db.recipeCover.update({ where: { id: coverId }, data: { status: "processing", generationStatus: "processing", generationStartedAt: null } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 1 });
    // The job marks its start, so a resubmit while it runs starts no second one.
    await db.recipeCover.update({ where: { id: coverId }, data: { status: "processing", generationStatus: "processing" } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 0 });
    await db.recipeCover.update({ where: { id: coverId }, data: { status: "ready", generationStatus: "succeeded" } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 0 });
    await expect(postJob(chef.id, recipe.id, { ...fields, promptAddition: "blue light" }))
      .resolves.toMatchObject(savedEarlier("generateRecipeCoverPlaceholder", recipe.id, coverId));
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(1);
  });

  it("makes one child of a stylized cover per token, and regenerates a plain cover in place", async () => {
    const { chef, recipe } = await chefAndRecipe();
    const stylized = await db.recipeCover.create({
      data: { recipeId: recipe.id, imageUrl: "/s.jpg", stylizedImageUrl: "/st.jpg", sourceType: "spoon", status: "ready" },
    });
    const fields = { intent: "regenerateRecipeCover", coverId: stylized.id, coverToken: TOKEN };
    const childId = await tokenCoverId(recipe.id, chef.id, fields, stylized.id);

    const first = await postJob(chef.id, recipe.id, fields);
    expect(first).toEqual({ result: { success: true, intent: "regenerateRecipeCover", coverId: childId }, jobs: 1 });
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: childId } })).resolves.toMatchObject({ parentCoverId: stylized.id });
    await db.recipeCover.update({ where: { id: childId }, data: { status: "processing", generationStatus: "processing", generationStartedAt: null } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 1 });
    await db.recipeCover.update({ where: { id: childId }, data: { generationStartedAt: new Date() } });
    await expect(postJob(chef.id, recipe.id, fields)).resolves.toEqual({ result: first.result, jobs: 0 });
    await expect(postJob(chef.id, recipe.id, { ...fields, promptAddition: "blue light" }))
      .resolves.toMatchObject(savedEarlier("regenerateRecipeCover", recipe.id, childId));
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(2);

    const plain = await db.recipeCover.create({ data: { recipeId: recipe.id, imageUrl: "/p.jpg", sourceType: "chef-upload", status: "failed" } });
    const inPlace = { intent: "regenerateRecipeCover", coverId: plain.id, coverToken: TOKEN };
    const answer = { success: true, intent: "regenerateRecipeCover", coverId: plain.id };
    await expect(postJob(chef.id, recipe.id, inPlace)).resolves.toEqual({ result: answer, jobs: 1 });
    await expect(postJob(chef.id, recipe.id, inPlace)).resolves.toEqual({ result: answer, jobs: 0 });
    await expect(postJob(chef.id, recipe.id, { ...inPlace, promptAddition: "blue light" }))
      .resolves.toMatchObject(savedEarlier("regenerateRecipeCover", recipe.id, plain.id));
    // A job that never marked its start still has the regeneration's own start time, so a resubmit starts it.
    const { createdAt } = await db.apiIdempotencyKey.findFirstOrThrow({ where: { userId: chef.id, operation: "cover.regenerate" } });
    await db.recipeCover.update({
      where: { id: plain.id }, data: { status: "processing", generationStatus: "processing", generationStartedAt: createdAt },
    });
    await expect(postJob(chef.id, recipe.id, inPlace)).resolves.toEqual({ result: answer, jobs: 1 });
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(3);
  });

  it("posts one first-photo cook and cover per token, starting the editorial job only while it never started", async () => {
    const { chef, recipe } = await chefAndRecipe();
    const fields = () => ({ intent: "createFirstPhotoCover", photo: photoFile("token.png"), postAsSpoon: "true", coverToken: TOKEN });
    const coverId = await tokenCoverId(recipe.id, chef.id, fields());
    const spoonId = await idForWriteToken(`cover:${recipe.id}:createFirstPhotoCover::spoon`, chef.id, coverId);

    const first = await postJob(chef.id, recipe.id, fields());
    expect(first).toEqual({ result: { success: true, intent: "createFirstPhotoCover", spoon: { id: spoonId }, coverId }, jobs: 1 });
    await db.recipeCover.update({ where: { id: coverId }, data: { status: "processing", generationStatus: "processing", generationStartedAt: null } });
    await expect(postJob(chef.id, recipe.id, fields())).resolves.toEqual({ result: first.result, jobs: 1 });
    await expect(postJob(chef.id, recipe.id, { ...fields(), note: "Changed since" }))
      .resolves.toMatchObject(savedEarlier("createFirstPhotoCover", recipe.id, coverId));
    await db.recipeCover.update({ where: { id: coverId }, data: { generationStartedAt: new Date() } });
    await expect(postJob(chef.id, recipe.id, fields())).resolves.toEqual({ result: first.result, jobs: 0 });
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(1);
    await expect(db.recipeSpoon.count({ where: { recipeId: recipe.id } })).resolves.toBe(1);

    // A direct photo replays with no cook.
    const direct = { intent: "createFirstPhotoCover", photo: photoFile("direct.png"), postAsSpoon: "false", generateEditorial: "false", coverToken: "prisma-direct-token" };
    const directFirst = await postJob(chef.id, recipe.id, direct);
    await expect(postJob(chef.id, recipe.id, { ...direct, photo: photoFile("direct.png") })).resolves.toEqual(directFirst);
    expect(directFirst.result).toMatchObject({ spoon: null });
    // A direct photo's editorial job that never started is started by its resubmit.
    const styled = { ...direct, generateEditorial: "true", coverToken: "prisma-styled-token" };
    const styledFirst = await postJob(chef.id, recipe.id, styled);
    await db.recipeCover.update({
      where: { id: (styledFirst.result as { coverId: string }).coverId },
      data: { status: "processing", generationStatus: "processing", generationStartedAt: null },
    });
    await expect(postJob(chef.id, recipe.id, { ...styled, photo: photoFile("direct.png") }))
      .resolves.toEqual({ result: styledFirst.result, jobs: 1 });
  });

  it("answers a first photo refused for its note's wording to the form, and writes nothing", async () => {
    const { chef, recipe } = await chefAndRecipe();

    await expect(postJob(chef.id, recipe.id, {
      intent: "createFirstPhotoCover", photo: photoFile("refused.png"), postAsSpoon: "true", note: "burnt porn", coverToken: TOKEN,
    })).resolves.toMatchObject({
      result: { init: { status: 400 }, data: { intent: "createFirstPhotoCover", error: OBJECTIONABLE_CONTENT_MESSAGE } },
      jobs: 0,
    });
    await expect(db.recipeCover.count({ where: { recipeId: recipe.id } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId: recipe.id } })).resolves.toBe(0);
  });
});

describe("handleRecipeDetailAction addToCookbook error surfacing", () => {
  beforeEach(async () => { await cleanupDatabase(); });
  afterEach(async () => { await cleanupDatabase(); });

  it("touches cookbook freshness when removing a missing recipe relation", async () => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({ data: { title: "Greens", chefId: chef.id } });
    const cookbook = await db.cookbook.create({ data: { title: "Box", authorId: chef.id } });
    const oldUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
    await db.cookbook.update({
      where: { id: cookbook.id },
      data: { updatedAt: oldUpdatedAt },
    });

    const formData = new UndiciFormData();
    formData.append("intent", "removeFromCookbook");
    formData.append("cookbookId", cookbook.id);
    const request = await makeAuthedPostRequest(chef.id, recipe.id, formData) as unknown as Request;

    await expect(handleRecipeDetailAction({
      request,
      params: { id: recipe.id },
      context: { cloudflare: { env: null } } as any,
    })).resolves.toEqual({ success: true });

    const touchedCookbook = await db.cookbook.findUniqueOrThrow({
      where: { id: cookbook.id },
      select: { updatedAt: true },
    });
    expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime());
  });

  it("re-throws non-P2002 errors instead of returning success (audit-fix regression)", async () => {
    // The old catch swallowed every error as { success: true }, hiding real
    // failures behind a "saved" UI. The fix narrows to P2002 only and
    // re-throws everything else. Mocking the transactional write is the only
    // deterministic way to exercise that branch now that membership creation
    // and native sync invalidation commit together.
    const chef = await makeUser();
    const recipe = await db.recipe.create({ data: { title: "Greens", chefId: chef.id } });
    const cookbook = await db.cookbook.create({ data: { title: "Box", authorId: chef.id } });

    const originalTransaction = db.$transaction;
    db.$transaction = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Database error"), { code: "P2003" })) as unknown as typeof db.$transaction;

    try {
      const formData = new UndiciFormData();
      formData.append("intent", "addToCookbook");
      formData.append("cookbookId", cookbook.id);

      const session = await sessionStorage.getSession();
      session.set("userId", chef.id);
      const cookie = (await sessionStorage.commitSession(session)).split(";")[0];
      const headers = new Headers();
      headers.set("Cookie", cookie);

      const request = new UndiciRequest(`http://localhost/recipes/${recipe.id}`, {
        method: "POST",
        headers,
        body: formData,
      }) as unknown as Request;

      await expect(
        handleRecipeDetailAction({
          request,
          params: { id: recipe.id },
          context: { cloudflare: { env: null } } as any,
        }),
      ).rejects.toMatchObject({ message: "Database error", code: "P2003" });
    } finally {
      db.$transaction = originalTransaction;
    }
  });
});

describe("loadRecipeDetail when the recipe is gone", () => {
  let d1: ReturnType<typeof sqliteD1>;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function notFoundBody(id: string, withD1: boolean) {
    const request = new UndiciRequest(`http://localhost/recipes/${id}`) as unknown as Request;
    const context = { cloudflare: { env: withD1 ? { DB: d1.binding } : null } } as any;
    const thrown = await loadRecipeDetail({ request, params: { id }, context }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Response);
    const response = thrown as Response;
    expect(response.status).toBe(404);
    return response.json();
  }

  it.each([["Prisma", false], ["D1", true]])("says a deleted recipe was deleted and never names its chef (%s)", async (_reads, withD1) => {
    const chef = await makeUser();
    const recipe = await db.recipe.create({ data: { title: "Gone Soup", chefId: chef.id, deletedAt: new Date() } });

    expect(await notFoundBody(recipe.id, withD1 as boolean)).toEqual({
      message: "Recipe not found",
      deleted: true,
    });
  });

  it.each([["Prisma", false], ["D1", true]])("says nothing more about an id that never existed (%s)", async (_reads, withD1) => {
    expect(await notFoundBody("never-a-recipe", withD1 as boolean)).toEqual({
      message: "Recipe not found",
      deleted: false,
    });
  });
});

describe("loadRecipeDetail unitSystem", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function loadWith(env: null) {
    const chef = await makeUser();
    const recipe = await db.recipe.create({ data: { title: "Pancakes", chefId: chef.id } });
    const request = new UndiciRequest(`http://localhost/recipes/${recipe.id}`, {
      headers: { Cookie: "theme=dark; sj_units=metric" },
    }) as unknown as Request;
    return loadRecipeDetail({ request, params: { id: recipe.id }, context: { cloudflare: { env } } as unknown as Parameters<typeof loadRecipeDetail>[0]["context"] });
  }

  it("is the cook's system from their cookie", async () => {
    expect((await loadWith(null)).unitSystem).toBe("metric");
  });
});
