// @vitest-environment node
// The chef's first photo as the recipe's cover, with a D1 binding. The cook, the cover and its
// activation are one guarded D1 batch written even when the request's Prisma client never answers
// (as in a poisoned isolate); the editorial job waits for waitUntil and builds its own client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { flakyD1, writesAtOnce, type FlakyOutcome } from "../helpers/flaky-d1";
import { idForWriteToken, sentForm } from "~/lib/d1-write-retry.server";
import { OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

const platform = vi.hoisted(() => ({ getRequestDb: vi.fn() }));
vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
  getRequestDb: platform.getRequestDb,
}));

import { action } from "~/routes/recipes.$id";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 1, 2, 3]);

async function sessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

async function makeChef(prefix: string) {
  const handle = faker.string.alphanumeric(8).toLowerCase();
  return createUser(db, `${prefix}-${handle}@example.com`, `${prefix}_${handle}`, "testPassword123");
}

function photo(name = "first.png", bytes: Uint8Array = PNG_BYTES, type = "image/png") {
  return new File([bytes], name, { type });
}

type ActionResult = Record<string, unknown>;

describe("the first photo as the recipe's cover on a D1 binding", () => {
  let d1: SqliteD1;
  let ownerId: string;
  let otherId: string;
  let recipeId: string;
  let background: Promise<unknown>[];
  let bucket: { put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    await cleanupDatabase();
    platform.getRequestDb.mockReset();
    // A Prisma client that never answers: the request must not wait on it.
    platform.getRequestDb.mockImplementation(() => new Promise(() => {}));
    d1 = sqliteD1();
    background = [];
    bucket = { put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
    ownerId = (await makeChef("owner")).id;
    otherId = (await makeChef("other")).id;
    recipeId = (await db.recipe.create({ data: { title: "Bread", chefId: ownerId } })).id;
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function post(
    fields: Record<string, string | File>,
    options: { userId?: string; id?: string; binding?: unknown } = {},
  ): Promise<ActionResult> {
    const id = options.id ?? recipeId;
    const body = new UndiciFormData();
    body.append("intent", "createFirstPhotoCover");
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    return action({
      request: new UndiciRequest(`http://localhost/recipes/${id}`, {
        method: "POST",
        headers: { cookie: await sessionCookie(options.userId ?? ownerId) },
        body,
      }) as unknown as Request,
      params: { id },
      context: {
        cloudflare: {
          env: { DB: options.binding ?? d1.binding, PHOTOS: bucket },
          ctx: { waitUntil: (task: Promise<unknown>) => background.push(task) },
        },
      } as never,
    } as never) as Promise<ActionResult>;
  }

  async function status(promise: Promise<unknown>): Promise<number> {
    return promise.then(
      () => 200,
      (error: unknown) => (error instanceof Response ? error.status : Promise.reject(error)),
    );
  }

  async function recipeCover() {
    return db.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
    });
  }

  it("stores a direct photo as a ready cover with one read and one write, leaving the recipe's cover alone", async () => {
    const before = d1.roundTrips();

    const answer = await post({ photo: photo(), postAsSpoon: "false", generateEditorial: "false", activateWhenReady: "false" });

    expect(answer).toEqual({ success: true, intent: "createFirstPhotoCover", spoon: null, coverId: expect.any(String) });
    // The session check, then one read batch and one write batch.
    expect(d1.roundTrips() - before).toBe(3);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
    expect(background).toHaveLength(0);
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: answer.coverId as string } });
    expect(cover).toMatchObject({
      recipeId,
      sourceType: "chef-upload",
      sourceSpoonId: null,
      status: "ready",
      generationStatus: "none",
      createdById: ownerId,
    });
    expect(cover.imageUrl).toMatch(new RegExp(`^/photos/recipes/${ownerId}/${recipeId}/`));
    expect(cover.sourceImageUrl).toBe(cover.imageUrl);
    expect(bucket.put).toHaveBeenCalledTimes(1);
    await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(0);
    await expect(recipeCover()).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "auto" });
  });

  it("posts the photo as a cook, makes it the active cover, touches its cookbooks and stylizes it after the answer", async () => {
    const cookbook = await db.cookbook.create({
      data: { title: "Weeknights", authorId: ownerId, updatedAt: new Date("2026-01-01T00:00:00Z") },
    });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId, addedById: ownerId } });
    await db.cookbook.update({ where: { id: cookbook.id }, data: { updatedAt: new Date("2026-01-01T00:00:00Z") } });
    platform.getRequestDb.mockResolvedValue(db);

    const answer = await post({
      photo: photo("cook.png"),
      postAsSpoon: "true",
      note: "  Crisp crust  ",
      nextTime: "More salt",
      cookedAt: "2026-07-14T19:30:00Z",
      promptAddition: "morning light",
    });
    // Answered before the editorial job asks for a Prisma client.
    expect(platform.getRequestDb).not.toHaveBeenCalled();

    const spoonId = (answer.spoon as { id: string }).id;
    expect(answer).toEqual({ success: true, intent: "createFirstPhotoCover", spoon: { id: spoonId }, coverId: expect.any(String) });
    const spoon = await db.recipeSpoon.findUniqueOrThrow({ where: { id: spoonId } });
    expect(spoon).toMatchObject({
      chefId: ownerId,
      recipeId,
      note: "Crisp crust",
      nextTime: "More salt",
      cookedAt: new Date("2026-07-14T19:30:00Z"),
    });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: answer.coverId as string } });
    expect(cover).toMatchObject({
      imageUrl: spoon.photoUrl,
      sourceImageUrl: spoon.photoUrl,
      sourceType: "spoon",
      sourceSpoonId: spoonId,
      promptAddition: "morning light",
    });
    await expect(recipeCover()).resolves.toEqual({ activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" });
    const touched = await db.cookbook.findUniqueOrThrow({ where: { id: cookbook.id } });
    expect(touched.updatedAt.getTime()).toBeGreaterThan(new Date("2026-01-01T00:00:00Z").getTime());

    // The editorial job builds its client when it starts; with no image provider it records the
    // failure and keeps the cook's photo as a ready cover. (Under load the job can settle before
    // the reads above, so the cover's state is checked only once it has finished.)
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(platform.getRequestDb).toHaveBeenCalledTimes(1);
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } })).resolves.toMatchObject({
      status: "ready",
      generationStatus: "failed",
    });
  });

  it("stylizes a direct photo without making it the active cover when the chef keeps the current one", async () => {
    platform.getRequestDb.mockResolvedValue(db);

    const answer = await post({ photo: photo(), postAsSpoon: "false", activateWhenReady: "false" });

    expect(answer).toMatchObject({ success: true, spoon: null });
    await expect(recipeCover()).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "auto" });
    expect(background).toHaveLength(1);
    await Promise.all(background);
    // With no image provider the job records the failure; the recipe's cover stays as it was.
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: answer.coverId as string } })).resolves.toMatchObject({
      sourceType: "chef-upload",
      generationStatus: "failed",
    });
    await expect(recipeCover()).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "auto" });
  });

  it("answers 404 and 403 before looking at the photo, then the photo's own 400s, writing nothing", async () => {
    await expect(status(post({}, { id: "no-such-recipe" }))).resolves.toBe(404);
    await expect(status(post({}, { userId: otherId }))).resolves.toBe(403);
    await db.recipe.update({ where: { id: recipeId }, data: { deletedAt: new Date() } });
    await expect(status(post({ photo: photo() }))).resolves.toBe(404);
    await db.recipe.update({ where: { id: recipeId }, data: { deletedAt: null } });

    await expect(status(post({}))).resolves.toBe(400);
    await expect(status(post({ photo: photo(), cookedAt: "2026-07-14T19:30" }))).resolves.toBe(400);
    // A photo it can't take is refused as data, so the form keeps the words sent with it.
    for (const postAsSpoon of ["false", "true"]) {
      await expect(post({ photo: photo("a.gif", GIF_BYTES, "image/gif"), postAsSpoon })).resolves.toMatchObject({
        init: { status: 400 },
        data: { intent: "createFirstPhotoCover", error: expect.any(String) },
      });
    }

    expect(bucket.put).not.toHaveBeenCalled();
    await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(0);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
  });

  it("removes the stored photo and writes nothing when the recipe is trashed while the photo uploads", async () => {
    bucket.put.mockImplementation(async () => {
      await db.recipe.update({ where: { id: recipeId }, data: { deletedAt: new Date() } });
    });
    // Removing the photo is best effort: its own failure does not replace the answer.
    bucket.delete.mockRejectedValue(new Error("delete failed"));

    await expect(status(post({ photo: photo(), postAsSpoon: "true" }))).resolves.toBe(404);

    expect(bucket.delete).toHaveBeenCalledWith(expect.stringMatching(/^spoons\//));
    await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
    await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(0);
    await expect(recipeCover()).resolves.toEqual({ activeCoverId: null, activeCoverVariant: null, coverMode: "auto" });
    expect(background).toHaveLength(0);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
  });

  describe("with the form's cover token", () => {
    const TOKEN = "first-photo-token-1";
    type Unavailable = { data: Record<string, unknown>; init: { status: number } };

    /** The ids of the cover and the cook that a post of `fields` makes. */
    async function tokenIds(fields: Record<string, string | File>) {
      const kind = `cover:${recipeId}:createFirstPhotoCover:`;
      const form = new FormData();
      form.append("intent", "createFirstPhotoCover");
      for (const [key, value] of Object.entries(fields)) form.append(key, value);
      const { id } = await sentForm(kind, ownerId, form, "coverToken");
      return { coverId: id, spoonId: await idForWriteToken(`${kind}:spoon`, ownerId, id) };
    }

    it("posts one cook and one cover when a resubmit follows a 503 whose last try committed late, and drops the resubmit's photo", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "late");
      const fields = () => ({ photo: photo(), postAsSpoon: "true", activateWhenReady: "true", coverToken: TOKEN });
      // Removing the unused copy is best effort: its own failure does not replace the answer.
      bucket.delete.mockRejectedValue(new Error("delete failed"));

      const unavailable = await post(fields(), { binding: flaky.binding }) as unknown as Unavailable;
      expect(unavailable.init.status).toBe(503);
      expect(background).toHaveLength(0);

      const answer = await post(fields(), { binding: flaky.binding });

      const { coverId, spoonId } = await tokenIds(fields());
      expect(answer).toEqual({ success: true, intent: "createFirstPhotoCover", spoon: { id: spoonId }, coverId });
      await expect(db.recipeCover.findMany({ where: { recipeId }, select: { id: true } })).resolves.toEqual([{ id: coverId }]);
      const spoons = await db.recipeSpoon.findMany({ where: { recipeId }, select: { id: true, photoUrl: true } });
      expect(spoons.map((spoon) => spoon.id)).toEqual([spoonId]);
      await expect(recipeCover()).resolves.toMatchObject({ activeCoverId: coverId, coverMode: "manual" });
      // Two copies were stored; the resubmit's, which no row uses, is removed.
      expect(bucket.put).toHaveBeenCalledTimes(2);
      const [[storedFirst], [storedSecond]] = bucket.put.mock.calls as unknown as Array<[string]>;
      expect(spoons[0].photoUrl).toContain(storedFirst);
      // The photo's key, then its size variants.
      expect(bucket.delete.mock.calls[0]).toEqual([storedSecond]);
      expect(bucket.delete).not.toHaveBeenCalledWith(storedFirst);
      // The first request answered a 503 before starting the editorial job, so the resubmit starts it.
      expect(background).toHaveLength(1);
    });

    it("answers a resubmit of a saved first photo without storing it again or starting a second job", async () => {
      const fields = () => ({ photo: photo(), postAsSpoon: "false", generateEditorial: "true", coverToken: TOKEN });

      const first = await post(fields());
      const { coverId } = await tokenIds(fields());
      // The first job marks its start before the resubmit arrives.
      await db.recipeCover.update({ where: { id: coverId }, data: { generationStartedAt: new Date() } });
      const second = await post(fields());

      expect(first).toEqual({ success: true, intent: "createFirstPhotoCover", spoon: null, coverId });
      expect(second).toEqual(first);
      expect(bucket.put).toHaveBeenCalledTimes(1);
      expect(bucket.delete).not.toHaveBeenCalled();
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
      expect(background).toHaveLength(1);
    });

    it("starts the editorial job on a resubmit whose first request never started it", async () => {
      const fields = () => ({ photo: photo(), postAsSpoon: "true", coverToken: TOKEN });
      const { coverId, spoonId } = await tokenIds(fields());
      await db.recipeSpoon.create({ data: { id: spoonId, chefId: ownerId, recipeId, photoUrl: "/photos/spoons/first.png" } });
      await db.recipeCover.create({
        data: { id: coverId, recipeId, imageUrl: "/photos/spoons/first.png", sourceType: "spoon", sourceSpoonId: spoonId, status: "processing", generationStatus: "processing" },
      });

      const answer = await post(fields());

      expect(answer).toEqual({ success: true, intent: "createFirstPhotoCover", spoon: { id: spoonId }, coverId });
      expect(bucket.put).not.toHaveBeenCalled();
      expect(background).toHaveLength(1);
    });

    it.each<[string, Record<string, string | File>]>([
      ["note", { note: "Better the second time" }],
      ["photo", { photo: photo("retake.png", new Uint8Array([...PNG_BYTES, 1, 2])) }],
      ["editorial direction", { promptAddition: "brighter" }],
    ])("says the first photo was saved when it is sent again with another %s, and writes nothing", async (_label, change) => {
      const fields = { photo: photo(), postAsSpoon: "true", note: "First note", coverToken: TOKEN };
      const first = await post(fields);

      const second = await post({ ...fields, ...change }) as unknown as Unavailable;

      expect(second.init.status).toBe(409);
      expect(second.data).toMatchObject({
        intent: "createFirstPhotoCover",
        savedEarlier: {
          message: "This photo was saved the first time you sent this. What you changed since then isn't in it. Sending this again makes a new one.",
          href: `/recipes/${recipeId}?cover=${first.coverId as string}`,
        },
      });
      expect(second.data).not.toHaveProperty("success");
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
      await expect(db.recipeSpoon.findMany({ where: { recipeId }, select: { note: true } })).resolves.toEqual([{ note: "First note" }]);
      expect(bucket.put).toHaveBeenCalledTimes(1);
      expect(background).toHaveLength(1);

      // The form then takes a new token, so sending it once more saves what it says now.
      await expect(post({ ...fields, ...change, coverToken: "first-photo-token-2" })).resolves.toMatchObject({ success: true });
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(2);
      await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(2);
    });

    it("saves one of two sends that say different things at once, and removes the other's photo", async () => {
      const binding = writesAtOnce(d1.binding, /INSERT INTO "RecipeCover"/);
      const fields = { photo: photo(), postAsSpoon: "true", coverToken: TOKEN };

      const answers = await Promise.all([post({ ...fields, note: "One" }, { binding }), post({ ...fields, note: "Two" }, { binding })]);

      expect(answers.filter((answer) => answer.success)).toHaveLength(1);
      expect(answers.filter((answer) => (answer as unknown as Unavailable).init?.status === 409)).toHaveLength(1);
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
      await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(1);
      expect(bucket.delete.mock.calls.length).toBeGreaterThan(0);
    });

    it("answers a note refused for its wording to the form, and stores nothing", async () => {
      const answer = await post({ photo: photo(), postAsSpoon: "true", note: "burnt porn", coverToken: TOKEN }) as unknown as Unavailable;

      expect(answer.init.status).toBe(400);
      expect(answer.data).toEqual({ intent: "createFirstPhotoCover", error: OBJECTIONABLE_CONTENT_MESSAGE });
      expect(bucket.put).not.toHaveBeenCalled();
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
      await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(0);
    });

    it("keeps the photo and answers a 503 when every try fails with a token", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "lost");

      const answer = await post({ photo: photo(), postAsSpoon: "false", coverToken: TOKEN }, { binding: flaky.binding }) as unknown as Unavailable;

      expect(answer.init.status).toBe(503);
      expect(bucket.delete).not.toHaveBeenCalled();
    });
  });

  describe("when D1's connection drops", () => {
    it.each<FlakyOutcome>(["lost", "lost-answer", "late"])("posts the cook and makes one cover from its photo (%s)", async (outcome) => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeSpoon"/, outcome);

      const answer = await post({ photo: photo(), postAsSpoon: "true", activateWhenReady: "true" }, { binding: flaky.binding });

      expect(flaky.failures()).toBe(1);
      expect(answer).toMatchObject({ success: true, intent: "createFirstPhotoCover", coverId: expect.any(String) });
      const covers = await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } });
      expect(covers).toEqual([{ id: answer.coverId }]);
      await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(1);
      await expect(recipeCover()).resolves.toMatchObject({ activeCoverId: answer.coverId, coverMode: "manual" });
      expect(background).toHaveLength(1);
      expect(bucket.delete).not.toHaveBeenCalled();
    });

    it("answers a retryable 503 when every try fails, and keeps the stored photo a late try may still use", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "lost");

      const answer = await post({ photo: photo(), postAsSpoon: "false" }, { binding: flaky.binding }) as unknown as {
        data: Record<string, unknown>;
        init: { status: number };
      };

      expect(answer.init.status).toBe(503);
      expect(answer.data).toMatchObject({ errorCode: "temporarily_unavailable", retryable: true });
      expect(bucket.delete).not.toHaveBeenCalled();
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
      expect(background).toHaveLength(0);
    });
  });
});
