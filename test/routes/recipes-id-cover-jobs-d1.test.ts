// @vitest-environment node
// The recipe owner's cover jobs with a D1 binding: a cover from a cook's photo, an AI placeholder
// cover, and regenerating a cover. The cover row is written from D1 even when the request's Prisma
// client never answers (as in a poisoned isolate); the stylization or placeholder job waits for
// waitUntil and builds the Prisma client only when it starts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { coverRegenerationStatement, readOwnedRecipeForCoverJobOnD1 } from "~/lib/recipe-cover-jobs-d1.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { flakyD1, type FlakyOutcome } from "../helpers/flaky-d1";
import { sentForm } from "~/lib/d1-write-retry.server";

const platform = vi.hoisted(() => ({ getRequestDb: vi.fn() }));
vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
  getRequestDb: platform.getRequestDb,
}));

import { action } from "~/routes/recipes.$id";

async function sessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

async function makeChef(prefix: string) {
  const handle = faker.string.alphanumeric(8).toLowerCase();
  return createUser(db, `${prefix}-${handle}@example.com`, `${prefix}_${handle}`, "testPassword123");
}

type ActionResult = Record<string, unknown>;

describe("the recipe owner's cover jobs on a D1 binding", () => {
  let d1: SqliteD1;
  let ownerId: string;
  let otherId: string;
  let recipeId: string;
  let background: Promise<unknown>[];

  beforeEach(async () => {
    await cleanupDatabase();
    platform.getRequestDb.mockReset();
    // A Prisma client that never answers: the request must not wait on it.
    platform.getRequestDb.mockImplementation(() => new Promise(() => {}));
    d1 = sqliteD1();
    background = [];
    ownerId = (await makeChef("owner")).id;
    otherId = (await makeChef("other")).id;
    recipeId = (
      await db.recipe.create({ data: { title: "Bread", description: "Crusty", chefId: ownerId, coverMode: "manual" } })
    ).id;
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function post(
    fields: Record<string, string>,
    options: { userId?: string; id?: string; waitUntil?: boolean; binding?: unknown } = {},
  ): Promise<ActionResult> {
    const id = options.id ?? recipeId;
    const body = new UndiciFormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    const ctx = options.waitUntil === false ? undefined : { waitUntil: (task: Promise<unknown>) => background.push(task) };
    return action({
      request: new UndiciRequest(`http://localhost/recipes/${id}`, {
        method: "POST",
        headers: { cookie: await sessionCookie(options.userId ?? ownerId) },
        body,
      }) as unknown as Request,
      params: { id },
      context: { cloudflare: { env: { DB: options.binding ?? d1.binding }, ctx } } as never,
    } as never) as Promise<ActionResult>;
  }

  async function status(promise: Promise<unknown>): Promise<number> {
    return promise.then(
      () => 200,
      (error: unknown) => (error instanceof Response ? error.status : Promise.reject(error)),
    );
  }

  async function spoonWithPhoto() {
    return db.recipeSpoon.create({ data: { chefId: otherId, recipeId, photoUrl: "/photos/spoons/dinner.jpg" } });
  }

  it("makes a cover from a cook's photo with one read and one write, and stylizes it after the answer", async () => {
    const spoon = await spoonWithPhoto();
    const before = d1.roundTrips();

    const answer = await post({ intent: "createCoverFromSpoon", spoonId: spoon.id, promptAddition: "golden light" });
    // Answered before the background job asks for a Prisma client (which never answers here).
    expect(platform.getRequestDb).not.toHaveBeenCalled();

    expect(answer).toEqual({ success: true, intent: "createCoverFromSpoon", coverId: expect.any(String) });
    // The session check, then one read batch and one write batch.
    expect(d1.roundTrips() - before).toBe(3);
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: answer.coverId as string } });
    expect(cover).toMatchObject({
      recipeId,
      imageUrl: "/photos/spoons/dinner.jpg",
      sourceImageUrl: "/photos/spoons/dinner.jpg",
      sourceType: "spoon",
      sourceSpoonId: spoon.id,
      status: "processing",
      generationStatus: "processing",
      createdById: ownerId,
      promptAddition: "golden light",
    });
    expect(background).toHaveLength(1);
  });

  it("starts an AI placeholder cover from D1", async () => {
    const answer = await post({ intent: "generateRecipeCoverPlaceholder", activateWhenReady: "true" });
    expect(platform.getRequestDb).not.toHaveBeenCalled();

    expect(answer).toEqual({ success: true, intent: "generateRecipeCoverPlaceholder", coverId: expect.any(String) });
    const cover = await db.recipeCover.findUniqueOrThrow({ where: { id: answer.coverId as string } });
    expect(cover).toMatchObject({
      imageUrl: "",
      sourceType: "ai-placeholder",
      sourceSpoonId: null,
      sourceImageUrl: null,
      status: "processing",
      generationStatus: "processing",
    });
    expect(background).toHaveLength(1);
  });

  it("regenerates a plain cover in place and a stylized one as a child, keeping its image", async () => {
    const plain = await db.recipeCover.create({
      data: { recipeId, imageUrl: "/photos/covers/plain.jpg", sourceType: "chef-upload", status: "failed", failureReason: "timeout" },
    });
    const inPlace = await post({ intent: "regenerateRecipeCover", coverId: plain.id });
    expect(platform.getRequestDb).not.toHaveBeenCalled();
    expect(inPlace).toEqual({ success: true, intent: "regenerateRecipeCover", coverId: plain.id });
    const restarted = await db.recipeCover.findUniqueOrThrow({ where: { id: plain.id } });
    expect(restarted).toMatchObject({
      status: "processing",
      generationStatus: "processing",
      failureReason: null,
      sourceImageUrl: "/photos/covers/plain.jpg",
    });
    expect(restarted.generationStartedAt).toBeInstanceOf(Date);

    const stylized = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "/photos/covers/source.jpg",
        stylizedImageUrl: "/photos/covers/stylized.jpg",
        sourceType: "spoon",
        status: "ready",
      },
    });
    const child = await post({ intent: "regenerateRecipeCover", coverId: stylized.id, promptAddition: "brighter" });
    expect(child.coverId).not.toBe(stylized.id);
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: child.coverId as string } })).resolves.toMatchObject({
      parentCoverId: stylized.id,
      imageUrl: "/photos/covers/source.jpg",
      stylizedImageUrl: null,
      sourceType: "spoon",
      sourceImageUrl: "/photos/covers/source.jpg",
      promptAddition: "brighter",
      status: "processing",
    });
    await expect(db.recipeCover.findUniqueOrThrow({ where: { id: stylized.id } })).resolves.toMatchObject({
      stylizedImageUrl: "/photos/covers/stylized.jpg",
      status: "ready",
    });
    expect(background).toHaveLength(2);
  });

  it("answers 404 and 403 for the recipe before the job's own checks, and writes nothing", async () => {
    const spoon = await spoonWithPhoto();
    expect(await status(post({ intent: "createCoverFromSpoon" }, { id: "missing" }))).toBe(404);
    expect(await status(post({ intent: "generateRecipeCoverPlaceholder" }, { userId: otherId }))).toBe(403);
    expect(await status(post({ intent: "createCoverFromSpoon", spoonId: spoon.id }, { userId: otherId }))).toBe(403);
    expect(await status(post({ intent: "regenerateRecipeCover" }, { userId: otherId }))).toBe(403);
    const trashed = (await db.recipe.create({ data: { title: "Gone", chefId: ownerId, deletedAt: new Date() } })).id;
    expect(await status(post({ intent: "generateRecipeCoverPlaceholder" }, { id: trashed }))).toBe(404);
    expect(await db.recipeCover.count()).toBe(0);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
  });

  it("answers each job's 400 and 404 as the Prisma path does", async () => {
    const photoless = await db.recipeSpoon.create({ data: { chefId: otherId, recipeId } });
    expect(await status(post({ intent: "createCoverFromSpoon" }))).toBe(400);
    expect(await status(post({ intent: "createCoverFromSpoon", spoonId: photoless.id }))).toBe(404);
    expect(await status(post({ intent: "createCoverFromSpoon", spoonId: "missing" }))).toBe(404);

    const otherRecipe = (await db.recipe.create({ data: { title: "Other", chefId: ownerId } })).id;
    const elsewhere = await db.recipeCover.create({ data: { recipeId: otherRecipe, imageUrl: "/x.jpg", sourceType: "chef-upload" } });
    const archived = await db.recipeCover.create({
      data: { recipeId, imageUrl: "/a.jpg", sourceType: "chef-upload", status: "archived", archivedAt: new Date() },
    });
    const archivedReady = await db.recipeCover.create({
      data: { recipeId, imageUrl: "/b.jpg", sourceType: "chef-upload", status: "ready", archivedAt: new Date() },
    });
    const blank = await db.recipeCover.create({ data: { recipeId, imageUrl: "  ", sourceType: "chef-upload" } });
    expect(await status(post({ intent: "regenerateRecipeCover" }))).toBe(400);
    expect(await status(post({ intent: "regenerateRecipeCover", coverId: "missing" }))).toBe(404);
    expect(await status(post({ intent: "regenerateRecipeCover", coverId: elsewhere.id }))).toBe(404);
    expect(await status(post({ intent: "regenerateRecipeCover", coverId: archived.id }))).toBe(400);
    expect(await status(post({ intent: "regenerateRecipeCover", coverId: archivedReady.id }))).toBe(400);
    expect(await status(post({ intent: "regenerateRecipeCover", coverId: blank.id }))).toBe(400);

    expect(await db.recipeCover.count({ where: { status: "processing" } })).toBe(0);
    expect(background).toHaveLength(0);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
  });

  it("builds the Prisma client only when the background job starts, or before the answer without waitUntil", async () => {
    platform.getRequestDb.mockResolvedValue(db);
    const spoon = await spoonWithPhoto();
    await post({ intent: "createCoverFromSpoon", spoonId: spoon.id });
    expect(platform.getRequestDb).not.toHaveBeenCalled();
    await Promise.all(background);
    expect(platform.getRequestDb).toHaveBeenCalledTimes(1);

    const answer = await post({ intent: "generateRecipeCoverPlaceholder" }, { waitUntil: false });
    expect(answer).toMatchObject({ success: true, intent: "generateRecipeCoverPlaceholder" });
    expect(platform.getRequestDb).toHaveBeenCalledTimes(2);

    // A regeneration's job runs too, for a cook's photo and for a chef's upload; with no image
    // provider configured it records the generation as failed.
    for (const sourceType of ["spoon", "chef-upload"]) {
      const cover = await db.recipeCover.create({ data: { recipeId, imageUrl: `/photos/${sourceType}.jpg`, sourceType } });
      await post({ intent: "regenerateRecipeCover", coverId: cover.id }, { waitUntil: false });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } })).resolves.toMatchObject({ generationStatus: "failed" });
    }
    expect(platform.getRequestDb).toHaveBeenCalledTimes(4);
  });

  describe("with the form's cover token", () => {
    type Unavailable = { data: Record<string, unknown>; init: { status: number } };
    const TOKEN = "cover-token-0001";

    /** Each job's form, and the target its token's cover id is derived with. */
    const tokenJobs: Array<[string, () => Promise<{ form: Record<string, string>; target: string }>]> = [
      ["a cover from a cook's photo", async () => {
        const spoon = await spoonWithPhoto();
        return { form: { intent: "createCoverFromSpoon", spoonId: spoon.id }, target: spoon.id };
      }],
      ["an AI placeholder cover", async () => ({ form: { intent: "generateRecipeCoverPlaceholder" }, target: "" })],
      ["a child of a stylized cover", async () => {
        const parent = await db.recipeCover.create({
          data: { recipeId, imageUrl: "/s.jpg", stylizedImageUrl: "/st.jpg", sourceType: "spoon", status: "ready" },
        });
        return { form: { intent: "regenerateRecipeCover", coverId: parent.id }, target: parent.id };
      }],
    ];

    /** The id of the cover that a post of `form` with a token makes. */
    async function tokenCoverId(form: Record<string, string>, target: string, token = TOKEN) {
      const sent = new FormData();
      for (const [key, value] of Object.entries({ ...form, coverToken: token })) sent.append(key, value);
      return (await sentForm(`cover:${recipeId}:${form.intent}:${target}`, ownerId, sent, "coverToken")).id;
    }

    async function newCovers(before: Array<{ id: string }>) {
      return (await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } }))
        .filter((cover) => !before.some((old) => old.id === cover.id));
    }

    it.each(tokenJobs)("makes %s once when a resubmit follows a 503 whose last try committed late", async (_label, job) => {
      const { form, target } = await job();
      const before = await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } });
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "late");

      const unavailable = await post({ ...form, coverToken: TOKEN }, { binding: flaky.binding }) as unknown as Unavailable;
      expect(unavailable.init.status).toBe(503);
      expect(background).toHaveLength(0);

      // The late try lands just before the resubmit's write, so the resubmit finds the cover taken.
      const answer = await post({ ...form, coverToken: TOKEN }, { binding: flaky.binding });

      const coverId = await tokenCoverId(form, target);
      expect(answer).toEqual({ success: true, intent: form.intent, coverId });
      await expect(newCovers(before)).resolves.toEqual([{ id: coverId }]);
      // The first request answered a 503 before starting its job, so the resubmit starts it.
      expect(background).toHaveLength(1);
    });

    it.each(tokenJobs)("answers a double submit of %s with the first cover and starts one job", async (_label, job) => {
      const { form, target } = await job();
      const before = await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } });

      const first = await post({ ...form, coverToken: TOKEN });
      // The first job marks its start before the resubmit arrives.
      await db.recipeCover.update({ where: { id: first.coverId as string }, data: { generationStartedAt: new Date() } });
      const second = await post({ ...form, coverToken: TOKEN });

      const coverId = await tokenCoverId(form, target);
      expect(first).toEqual({ success: true, intent: form.intent, coverId });
      expect(second).toEqual(first);
      await expect(newCovers(before)).resolves.toEqual([{ id: coverId }]);
      expect(background).toHaveLength(1);
    });

    it("starts a job on a resubmit only for a cover whose job never started", async () => {
      const states = [
        { label: "succeeded", data: { status: "ready", generationStatus: "succeeded" }, starts: false },
        { label: "started", data: { status: "processing", generationStatus: "processing", generationStartedAt: new Date() }, starts: false },
        { label: "archived", data: { status: "archived", generationStatus: "processing", archivedAt: new Date() }, starts: false },
        { label: "waiting", data: { status: "processing", generationStatus: "processing" }, starts: true },
      ];
      for (const state of states) {
        const token = `cover-token-${state.label}`;
        const id = await tokenCoverId({ intent: "generateRecipeCoverPlaceholder" }, "", token);
        await db.recipeCover.create({ data: { id, recipeId, imageUrl: "", sourceType: "ai-placeholder", ...state.data } });
        const jobsBefore = background.length;

        const answer = await post({ intent: "generateRecipeCoverPlaceholder", coverToken: token });

        expect(answer).toEqual({ success: true, intent: "generateRecipeCoverPlaceholder", coverId: id });
        expect(background.length - jobsBefore).toBe(state.starts ? 1 : 0);
      }
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(states.length);
    });

    it.each(tokenJobs)("answers %s that an earlier submission's late write made between this request's check and its write", async (_label, job) => {
      const { form, target } = await job();
      const coverId = await tokenCoverId(form, target);
      const landing = {
        ...d1.binding,
        prepare: (sql: string) => d1.binding.prepare(sql),
        batch: async (statements: never[]) => {
          const sql = statements.map((statement) => String((statement as { sql?: unknown }).sql)).join("\n");
          if (/INSERT INTO "RecipeCover"/.test(sql) && !(await db.recipeCover.findUnique({ where: { id: coverId } }))) {
            // Its job has already finished the cover.
            await db.recipeCover.create({
              data: { id: coverId, recipeId, imageUrl: "/landed.jpg", sourceType: "spoon", status: "ready", generationStatus: "succeeded" },
            });
          }
          return d1.binding.batch(statements);
        },
      };

      const answer = await post({ ...form, coverToken: TOKEN }, { binding: landing });

      expect(answer).toEqual({ success: true, intent: form.intent, coverId });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: coverId } })).resolves.toMatchObject({ imageUrl: "/landed.jpg" });
      // Its job already finished the cover, so no second job starts.
      expect(background).toHaveLength(0);
    });

    it.each(tokenJobs)("starts the job on a resubmit of %s whose first request never started it", async (_label, job) => {
      const { form, target } = await job();
      const coverId = await tokenCoverId(form, target);
      await db.recipeCover.create({
        data: { id: coverId, recipeId, imageUrl: "/waiting.jpg", sourceType: "spoon", status: "processing", generationStatus: "processing" },
      });
      const count = await db.recipeCover.count({ where: { recipeId } });

      await expect(post({ ...form, coverToken: TOKEN })).resolves.toEqual({ success: true, intent: form.intent, coverId });

      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(count);
      expect(background).toHaveLength(1);
    });

    it("still fails a write that breaks for another reason, with or without a token", async () => {
      const failing = {
        ...d1.binding,
        prepare: (sql: string) => d1.binding.prepare(sql),
        batch: async (statements: never[]) => {
          const sql = statements.map((statement) => String((statement as { sql?: unknown }).sql)).join("\n");
          if (/INSERT INTO "RecipeCover"|UPDATE "RecipeCover"/.test(sql)) throw new Error("D1_ERROR: CHECK constraint failed");
          return d1.binding.batch(statements);
        },
      };
      const plain = await db.recipeCover.create({ data: { recipeId, imageUrl: "/plain.jpg", sourceType: "chef-upload", status: "failed" } });

      await expect(post({ intent: "generateRecipeCoverPlaceholder", coverToken: TOKEN }, { binding: failing })).rejects.toThrow("CHECK constraint failed");
      await expect(post({ intent: "generateRecipeCoverPlaceholder" }, { binding: failing })).rejects.toThrow("CHECK constraint failed");
      await expect(post({ intent: "regenerateRecipeCover", coverId: plain.id, coverToken: TOKEN }, { binding: failing }))
        .rejects.toThrow("CHECK constraint failed");
      expect(background).toHaveLength(0);
    });

    it("answers a retryable 503 with a token when every try fails, and writes no cover", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "lost");

      const answer = await post({ intent: "generateRecipeCoverPlaceholder", coverToken: TOKEN }, { binding: flaky.binding }) as unknown as Unavailable;

      expect(answer.init.status).toBe(503);
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
    });

    it.each(tokenJobs)("says %s was saved when it is sent again with another direction, and starts no job", async (_label, job) => {
      const { form } = await job();
      const first = await post({ ...form, promptAddition: "golden light", coverToken: TOKEN });
      const count = await db.recipeCover.count({ where: { recipeId } });

      const second = await post({ ...form, promptAddition: "blue light", coverToken: TOKEN }) as unknown as Unavailable;

      expect(second.init.status).toBe(409);
      expect(second.data).toMatchObject({
        intent: form.intent,
        savedEarlier: {
          message: "This cover was saved the first time you sent this. What you changed since then isn't in it. Sending this again makes a new one.",
          href: `/recipes/${recipeId}?cover=${first.coverId as string}`,
        },
      });
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(count);
      expect(background).toHaveLength(1);
    });

    describe("regenerating a plain cover in place", () => {
      const regenerate = (coverId: string, promptAddition: string, options: Parameters<typeof post>[1] = {}) =>
        post({ intent: "regenerateRecipeCover", coverId, promptAddition, coverToken: TOKEN }, options);
      const plainCover = () => db.recipeCover.create({ data: { recipeId, imageUrl: "/plain.jpg", sourceType: "chef-upload", status: "failed" } });

      it("starts one job when it is sent again unchanged, while the first runs and after it finished", async () => {
        const plain = await plainCover();
        const first = await regenerate(plain.id, "golden light");
        expect(first).toEqual({ success: true, intent: "regenerateRecipeCover", coverId: plain.id });
        await db.recipeCover.update({ where: { id: plain.id }, data: { generationStartedAt: new Date(Date.now() + 5) } });
        await expect(regenerate(plain.id, "golden light")).resolves.toEqual(first);
        await db.recipeCover.update({
          where: { id: plain.id }, data: { stylizedImageUrl: "/styled.jpg", status: "ready", generationStatus: "succeeded" },
        });
        await expect(regenerate(plain.id, "golden light")).resolves.toEqual(first);

        await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
        expect(background).toHaveLength(1);
      });

      it("says it was saved when it is sent again with another direction, and keeps the first direction", async () => {
        const plain = await plainCover();
        await regenerate(plain.id, "golden light");

        const second = await regenerate(plain.id, "blue light") as unknown as Unavailable;

        expect(second.init.status).toBe(409);
        expect(second.data).toMatchObject({ savedEarlier: { href: `/recipes/${recipeId}?cover=${plain.id}` } });
        await expect(db.recipeCover.findUniqueOrThrow({ where: { id: plain.id } })).resolves.toMatchObject({ promptAddition: "golden light" });
        expect(background).toHaveLength(1);
      });

      it.each<FlakyOutcome>(["lost", "lost-answer", "late"])("starts one job when D1's connection drops (%s)", async (outcome) => {
        const plain = await plainCover();
        const flaky = flakyD1(d1.binding);
        flaky.failNext(/UPDATE "RecipeCover"/, outcome);

        await expect(regenerate(plain.id, "golden light", { binding: flaky.binding }))
          .resolves.toEqual({ success: true, intent: "regenerateRecipeCover", coverId: plain.id });

        expect(flaky.failures()).toBe(1);
        expect(background).toHaveLength(1);
      });

      it("starts the job on a resubmit after a 503 whose last try committed late", async () => {
        const plain = await plainCover();
        const flaky = flakyD1(d1.binding);
        flaky.failNext(/UPDATE "RecipeCover"/, "lost", "lost", "lost", "late");
        const unavailable = await regenerate(plain.id, "golden light", { binding: flaky.binding }) as unknown as Unavailable;
        expect(unavailable.init.status).toBe(503);
        expect(background).toHaveLength(0);

        await expect(regenerate(plain.id, "golden light", { binding: flaky.binding })).resolves.toMatchObject({ success: true });

        expect(background).toHaveLength(1);
      });
    });

    it("makes a new cover for each submission without a token, as before", async () => {
      const first = await post({ intent: "generateRecipeCoverPlaceholder" });
      const second = await post({ intent: "generateRecipeCoverPlaceholder" });

      expect(first.coverId).not.toBe(second.coverId);
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(2);
      expect(background).toHaveLength(2);
    });
  });

  describe("when D1's connection drops", () => {
    type Unavailable = { data: Record<string, unknown>; init: { status: number } };

    const jobs: Array<[string, () => Promise<Record<string, string>>]> = [
      ["a cover from a cook's photo", async () => ({ intent: "createCoverFromSpoon", spoonId: (await spoonWithPhoto()).id })],
      ["an AI placeholder cover", async () => ({ intent: "generateRecipeCoverPlaceholder" })],
      ["a child of a stylized cover", async () => ({
        intent: "regenerateRecipeCover",
        coverId: (await db.recipeCover.create({
          data: { recipeId, imageUrl: "/s.jpg", stylizedImageUrl: "/st.jpg", sourceType: "spoon", status: "ready" },
        })).id,
      })],
    ];
    const cases = jobs.flatMap(([label, fields]) =>
      (["lost", "lost-answer", "late"] as FlakyOutcome[]).map((outcome) => [label, fields, outcome] as const));

    it.each(cases)("starts %s once and answers its cover (%s)", async (_label, fields, outcome) => {
      const form = await fields();
      const before = await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } });
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, outcome);

      const answer = await post(form, { binding: flaky.binding });

      expect(flaky.failures()).toBe(1);
      const created = (await db.recipeCover.findMany({ where: { recipeId }, select: { id: true } }))
        .filter((cover) => !before.some((old) => old.id === cover.id));
      expect(created).toEqual([{ id: answer.coverId }]);
      expect(background).toHaveLength(1);
    });

    it("regenerates a cover in place after a lost answer", async () => {
      const plain = await db.recipeCover.create({
        data: { recipeId, imageUrl: "/plain.jpg", sourceType: "chef-upload", status: "failed", failureReason: "timeout" },
      });
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/UPDATE "RecipeCover"/, "lost-answer");

      await expect(post({ intent: "regenerateRecipeCover", coverId: plain.id }, { binding: flaky.binding }))
        .resolves.toEqual({ success: true, intent: "regenerateRecipeCover", coverId: plain.id });
      expect(flaky.failures()).toBe(1);
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: plain.id } })).resolves.toMatchObject({
        status: "processing",
        failureReason: null,
      });
    });

    it("answers a retryable 503 and starts no job when every try fails", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/INSERT INTO "RecipeCover"/, "lost", "lost", "lost", "lost");

      const answer = await post({ intent: "generateRecipeCoverPlaceholder" }, { binding: flaky.binding }) as unknown as Unavailable;

      expect(answer.init.status).toBe(503);
      expect(answer.data).toMatchObject({ errorCode: "temporarily_unavailable" });
      expect(await db.recipeCover.count()).toBe(0);
      expect(background).toHaveLength(0);
    });

    it.each<FlakyOutcome>(["lost", "lost-answer", "late"])("chooses a cover, no cover, and archives one as one run would (%s)", async (outcome) => {
      const [first, second] = [
        await db.recipeCover.create({ data: { recipeId, imageUrl: "/1.jpg", sourceType: "chef-upload" } }),
        await db.recipeCover.create({ data: { recipeId, imageUrl: "/2.jpg", sourceType: "chef-upload" } }),
      ];
      const flaky = flakyD1(d1.binding);
      const recipe = () => db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { activeCoverId: true, coverMode: true } });

      flaky.failNext(/UPDATE "Recipe"/, outcome);
      await post({ intent: "setRecipeCover", coverId: first.id, variant: "image" }, { binding: flaky.binding });
      await expect(recipe()).resolves.toEqual({ activeCoverId: first.id, coverMode: "manual" });

      flaky.failNext(/UPDATE "Recipe"/, outcome);
      await post({ intent: "setRecipeNoCover", confirmNoCover: "true" }, { binding: flaky.binding });
      await expect(recipe()).resolves.toEqual({ activeCoverId: null, coverMode: "none" });

      await db.recipe.update({ where: { id: recipeId }, data: { activeCoverId: first.id, coverMode: "manual" } });
      flaky.failNext(/UPDATE "Recipe"/, outcome);
      await post(
        { intent: "archiveRecipeCover", coverId: first.id, replacementCoverId: second.id, replacementVariant: "image" },
        { binding: flaky.binding },
      );
      await expect(recipe()).resolves.toEqual({ activeCoverId: second.id, coverMode: "manual" });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: first.id } })).resolves.toMatchObject({ status: "archived" });
      expect(flaky.failures()).toBe(3);
    });

    it("answers an archive the database could not take with a retryable 503, not a 400", async () => {
      const cover = await db.recipeCover.create({ data: { recipeId, imageUrl: "/1.jpg", sourceType: "chef-upload" } });
      const flaky = flakyD1(d1.binding);
      flaky.failNext(/UPDATE "RecipeCover"/, "lost", "lost", "lost", "lost");

      const answer = await post({ intent: "archiveRecipeCover", coverId: cover.id }, { binding: flaky.binding }) as unknown as Unavailable;

      expect(answer.init.status).toBe(503);
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } })).resolves.toMatchObject({ archivedAt: null });
    });
  });
});

describe("cover job D1 helpers", () => {
  it("refuses a recipe or cover row whose text column is not text", async () => {
    const statement = { bind: () => statement };
    const fake = (rows: Record<string, unknown>[][]) =>
      ({ prepare: () => statement, batch: async () => rows.map((results) => ({ results })) }) as never;
    const recipe = { chefId: "chef", deletedAt: null, title: 7, description: null, activeCoverId: null, activeCoverVariant: null, coverMode: "auto" };
    await expect(readOwnedRecipeForCoverJobOnD1(fake([[recipe]]), { recipeId: "r", userId: "chef" })).rejects.toThrow(
      "D1 column title is not text",
    );
    await expect(
      readOwnedRecipeForCoverJobOnD1(fake([[{ ...recipe, title: "Soup" }], [{ id: "s", photoUrl: 3 }]]), {
        recipeId: "r",
        userId: "chef",
        spoonId: "s",
      }),
    ).rejects.toThrow("D1 column photoUrl is not text");
  });

  it("regenerates in place from the given photo when the cover recorded no source image", () => {
    const now = new Date("2026-10-10T12:00:00.000Z");
    const cover = {
      id: "c",
      recipeId: "r",
      imageUrl: "/display.jpg",
      stylizedImageUrl: null,
      sourceImageUrl: null,
      sourceType: "chef-upload",
      sourceSpoonId: null,
      status: "failed",
      archivedAt: null,
    };
    const { coverId, parentCoverId, statement } = coverRegenerationStatement(
      cover,
      { createdById: "chef", rawPhotoUrl: "/display.jpg", promptAddition: null, childCoverId: "unused" },
      now,
    );
    expect({ coverId, parentCoverId }).toEqual({ coverId: "c", parentCoverId: undefined });
    expect(statement.slice(1)).toEqual([now.toISOString(), "/display.jpg", null, "c"]);
  });
});
