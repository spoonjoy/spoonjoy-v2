// @vitest-environment node
// A recipe image upload's own writes when D1's connection drops: linking the cover to the cook
// it was posted as, the upload's finished marker, removing that marker and undoing the upload
// when a later step fails, and releasing an upload whose Worker died. After each outcome (the
// write never ran, it committed but its answer was lost, or it committed late) the rows are the
// ones a single clean run leaves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import type { PrismaClient } from "@prisma/client";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { hashIdempotencyRequest, reserveIdempotencyKey } from "~/lib/api-idempotency.server";
import * as placeholderCoverModule from "~/lib/ai-placeholder-cover.server";
import { getLocalDb } from "~/lib/db.server";
import * as recipeCoverModule from "~/lib/recipe-cover.server";
import * as recipeCoverServiceModule from "~/lib/recipe-cover-service.server";
import * as recipeSpoonModule from "~/lib/recipe-spoon.server";
import * as recipeWritesModule from "~/lib/api-v1-recipe-writes.server";
import * as activationModule from "~/lib/spoon-cover-activation.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { NETWORK_LOST_MESSAGE, type FlakyOutcome } from "../helpers/flaky-d1";
import { createTestRecipe, createTestUser } from "../utils";
import { expectConsoleError } from "../warning-policy";

const OUTCOMES: FlakyOutcome[] = ["lost", "lost-answer", "late"];
const GIVE_UP: FlakyOutcome[] = ["lost", "lost", "lost", "lost"];
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Delegate = Record<string, (...args: unknown[]) => Promise<unknown>>;
const restores: Array<() => void> = [];

/**
 * Fails the next calls of `model.method` whose argument `matches`, one outcome each, as
 * test/helpers/flaky-prisma.ts does for every call: before the call ran ("lost"), after it
 * committed ("lost-answer"), or committing just before the next call of the method ("late"). The
 * argument check tells the upload's own write apart from the idempotency runner's calls of the
 * same method.
 */
function failNext(db: PrismaClient, model: string, method: string, matches: (args: any) => boolean, ...outcomes: FlakyOutcome[]) {
  const delegate = (db as unknown as Record<string, Delegate>)[model]!;
  const original = delegate[method]!;
  const call = (args: unknown[]) => original.apply(delegate, args);
  let late: (() => Promise<unknown>) | null = null;
  let failed = 0;
  delegate[method] = async (...args: unknown[]) => {
    if (late) {
      const landing = late;
      late = null;
      await landing();
    }
    if (outcomes.length === 0 || !matches(args[0])) return call(args);
    const outcome = outcomes.shift()!;
    failed += 1;
    if (outcome === "lost-answer") await call(args);
    if (outcome === "late") late = () => call(args);
    throw new Error(NETWORK_LOST_MESSAGE);
  };
  restores.push(() => {
    delegate[method] = original;
  });
  return { failures: () => failed };
}

const any = () => true;

function signal() {
  let give!: () => void;
  const given = new Promise<void>((resolve) => { give = resolve; });
  return { given, give };
}

/**
 * Two retries that both read a released key before either claims it: the first claim waits for the second retry's, and
 * the second, which loses, runs once `running` says the first retry is part way through its write.
 */
function claimTogether(db: PrismaClient, running: Promise<void>) {
  const delegate = (db as unknown as Record<string, Delegate>).apiIdempotencyKey!;
  const original = delegate.updateMany!;
  let claims = 0;
  const second = signal();
  delegate.updateMany = async (...args: unknown[]) => {
    const claim = (args[0] as { data?: { responseStatus?: unknown } }).data?.responseStatus === null;
    if (!claim) return original.apply(delegate, args);
    claims += 1;
    if (claims === 2) second.give();
    await (claims === 1 ? second.given : running);
    return original.apply(delegate, args);
  };
  restores.push(() => {
    delegate.updateMany = original;
  });
  return { claims: () => claims };
}

/** The key as a retry finds it when the request before it was that long ago. */
async function ageKey(key: string, ms: number) {
  const then = new Date(Date.now() - ms);
  await db.apiIdempotencyKey.updateMany({ where: { key }, data: { createdAt: then, updatedAt: then } });
}

function photoBucket() {
  const keys = new Set<string>();
  return {
    keys,
    bucket: {
      put: vi.fn(async (key: string) => {
        keys.add(key);
      }),
      get: vi.fn(async (key: string) => (keys.has(key) ? { key } : null)),
      delete: vi.fn(async (key: string) => {
        keys.delete(key);
      }),
    } as unknown as R2Bucket,
  };
}

let db: PrismaClient;
let recipeId: string;
let token: string;

function upload(requestId: string, clientMutationId: string, bucket: R2Bucket, fields: Record<string, string> = {}) {
  const formData = new UndiciFormData();
  formData.append("clientMutationId", clientMutationId);
  formData.append("photo", new File([PNG_BYTES], "dish.png", { type: "image/png" }));
  formData.append("postAsSpoon", "true");
  formData.append("note", "Posted dinner");
  formData.append("activate", "false");
  formData.append("generateEditorial", "false");
  for (const [name, value] of Object.entries(fields)) formData.set(name, value);
  const request = new UndiciRequest(`http://localhost/api/v1/recipes/${recipeId}/image`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Request-Id": requestId },
    body: formData,
    duplex: "half",
  }) as unknown as Request;
  const context = {
    cloudflare: {
      env: { PHOTOS: bucket },
      ctx: { waitUntil: (promise: Promise<unknown>) => void promise.catch(() => undefined) },
    },
  };
  return action({ request, params: { "*": `recipes/${recipeId}/image` }, context } as any);
}

async function rows() {
  return {
    covers: await db.recipeCover.findMany({ where: { recipeId }, select: { id: true, sourceSpoonId: true } }),
    spoons: await db.recipeSpoon.findMany({ where: { recipeId }, select: { id: true } }),
    markers: await db.apiMutationTombstone.count(),
  };
}

beforeEach(async () => {
  await cleanupDatabase();
  db = await getLocalDb();
  const owner = await db.user.create({ data: createTestUser() });
  recipeId = (await db.recipe.create({
    data: { ...createTestRecipe(owner.id), title: `Upload retry ${faker.string.alphanumeric(8)}` },
  })).id;
  token = (await createApiCredential(db, owner.id, "Upload retry", { scopes: ["kitchen:write"] })).token;
});

afterEach(async () => {
  while (restores.length > 0) restores.pop()!();
  vi.restoreAllMocks();
  await cleanupDatabase();
});

describe("recipe image upload writes after a transient D1 error", () => {
  it.each(OUTCOMES)("links the cover to its cook once (%s)", async (outcome) => {
    const flaky = failNext(db, "recipeCover", "update", (args) => args?.data?.sourceSpoonId !== undefined, outcome);
    const response = await upload(`req_link_${outcome}`, `link-${outcome}`, photoBucket().bucket);

    expect(response.status).toBe(201);
    expect(flaky.failures()).toBe(1);
    const { covers, spoons } = await rows();
    expect(spoons).toHaveLength(1);
    expect(covers).toEqual([{ id: expect.any(String), sourceSpoonId: spoons[0]!.id }]);
  });

  it.each(OUTCOMES)("writes the upload's finished marker once (%s)", async (outcome) => {
    const flaky = failNext(db, "apiMutationTombstone", "create", any, outcome);
    const response = await upload(`req_mark_${outcome}`, `mark-${outcome}`, photoBucket().bucket);

    expect(response.status).toBe(201);
    expect(flaky.failures()).toBe(1);
    await expect(rows()).resolves.toMatchObject({ markers: 1, covers: [expect.anything()], spoons: [expect.anything()] });
  });

  it("still answers the upload when its marker cannot be written, and logs it", async () => {
    expectConsoleError("[api-v1] write_finished_mark_failed", {
      operation: "recipes.image.upload",
      error: "The database was briefly unavailable, so api_marker.finish was not saved",
    });
    failNext(db, "apiMutationTombstone", "create", any, ...GIVE_UP);
    const response = await upload("req_mark_give_up", "mark-give-up", photoBucket().bucket);

    expect(response.status).toBe(201);
    await expect(rows()).resolves.toMatchObject({ markers: 0, covers: [expect.anything()], spoons: [expect.anything()] });
  });

  it.each(OUTCOMES)("removes the marker and undoes the upload when a later step fails (%s)", async (outcome) => {
    const queueError = new Error("queue failed");
    vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockRejectedValue(queueError);
    expectConsoleError("[api-v1] internal_error", {
      requestId: `req_undo_${outcome}`,
      method: "POST",
      path: `/api/v1/recipes/${recipeId}/image`,
      error: { name: queueError.name, message: queueError.message, stack: queueError.stack },
    });
    const recipeBefore = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { activeCoverId: true, coverMode: true } });
    const unmark = failNext(db, "apiMutationTombstone", "deleteMany", any, outcome);
    const coverDelete = failNext(db, "recipeCover", "deleteMany", any, outcome);
    const spoonDelete = failNext(db, "recipeSpoon", "deleteMany", any, outcome);
    const restore = failNext(db, "recipe", "update", (args) => "coverMode" in (args?.data ?? {}), outcome);
    const photos = photoBucket();

    const response = await upload(`req_undo_${outcome}`, `undo-${outcome}`, photos.bucket, { generateEditorial: "true" });

    expect(response.status).toBe(500);
    expect([unmark.failures(), coverDelete.failures(), spoonDelete.failures(), restore.failures()]).toEqual([1, 1, 1, 1]);
    await expect(rows()).resolves.toEqual({ covers: [], spoons: [], markers: 0 });
    await expect(db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { activeCoverId: true, coverMode: true } }))
      .resolves.toEqual(recipeBefore);
    expect(photos.keys.size).toBe(0);
  });

  it("keeps the upload whole when the marker cannot be removed, and still answers a failed undo", async () => {
    vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockRejectedValue(new Error("queue failed"));
    expectConsoleError("[api-v1] write_finished_unmark_failed", {
      operation: "recipes.image.upload",
      error: "The database was briefly unavailable, so api_marker.unmark was not saved",
    });
    failNext(db, "apiMutationTombstone", "deleteMany", any, ...GIVE_UP);

    const response = await upload("req_unmark_give_up", "unmark-give-up", photoBucket().bucket, { generateEditorial: "true" });

    expect(response.status).toBe(201);
    await expect(rows()).resolves.toMatchObject({ markers: 1, covers: [expect.anything()], spoons: [expect.anything()] });
  });

  it.each(OUTCOMES)("releases an upload whose Worker died, once (%s)", async (outcome) => {
    const reached = signal();
    vi.spyOn(recipeCoverModule, "setActiveRecipeCover").mockImplementationOnce(() => {
      reached.give();
      return new Promise<never>(() => undefined);
    });
    const photos = photoBucket();
    const clientMutationId = `release-${outcome}`;
    void upload(`req_release_${outcome}_first`, clientMutationId, photos.bucket, { activate: "true" });
    await reached.given;
    await db.apiIdempotencyKey.updateMany({ where: { key: clientMutationId }, data: { updatedAt: new Date(Date.now() - 6 * 60_000) } });
    const spoonDelete = failNext(db, "recipeSpoon", "deleteMany", any, outcome);
    const coverDelete = failNext(db, "recipeCover", "deleteMany", any, outcome);
    const keyDelete = failNext(db, "apiIdempotencyKey", "deleteMany", (args) => args?.where?.responseStatus === null, outcome);

    const release = await upload(`req_release_${outcome}_release`, clientMutationId, photos.bucket, { activate: "true" });

    expect(release.status).toBe(409);
    expect([spoonDelete.failures(), coverDelete.failures(), keyDelete.failures()]).toEqual([1, 1, 1]);
    await expect(rows()).resolves.toMatchObject({ covers: [], spoons: [] });
    await expect(db.apiIdempotencyKey.count({ where: { key: clientMutationId } })).resolves.toBe(0);
  });

  it("answers a cook link the database never takes as retryable, and undoes the upload", async () => {
    failNext(db, "recipeCover", "update", (args) => args?.data?.sourceSpoonId !== undefined, ...GIVE_UP);
    const photos = photoBucket();

    const response = await upload("req_link_give_up", "link-give-up", photos.bucket);

    // A D1 outage is answered as retryable, so the client sends the same upload again.
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    await expect(response.json()).resolves.toMatchObject({ error: { code: "temporarily_unavailable" } });
    await expect(rows()).resolves.toEqual({ covers: [], spoons: [], markers: 0 });
    expect(photos.keys.size).toBe(0);
  });
});

describe("an upload sent again after its own clean-up failed", () => {
  const once = async (requestId: string, key: string, photos: ReturnType<typeof photoBucket>) => {
    const again = await upload(`${requestId}_again`, key, photos.bucket);
    const last = await upload(`${requestId}_last`, key, photos.bucket);
    const { covers, spoons } = await rows();
    expect({ covers: covers.length, spoons: spoons.length }).toEqual({ covers: 1, spoons: 1 });
    expect([again.status, last.status]).toEqual([201, 201]);
    expect(covers[0]!.sourceSpoonId).toBe(spoons[0]!.id);
    // Only the photo the cover shows is still stored.
    expect(photos.keys.size).toBe(1);
  };

  it("makes one cover and one cook when neither row could be removed", async () => {
    const link = failNext(db, "recipeCover", "update", (args) => args?.data?.sourceSpoonId !== undefined, ...GIVE_UP);
    const coverDelete = failNext(db, "recipeCover", "deleteMany", any, ...GIVE_UP);
    const spoonDelete = failNext(db, "recipeSpoon", "deleteMany", any, ...GIVE_UP);
    const photos = photoBucket();

    const first = await upload("req_left", "left", photos.bucket);

    expect(first.status).toBe(503);
    expect([link.failures(), coverDelete.failures(), spoonDelete.failures()]).toEqual([4, 4, 4]);
    await expect(rows()).resolves.toMatchObject({ covers: [{ sourceSpoonId: null }], spoons: [expect.anything()] });
    await once("req_left", "left", photos);
  });

  it("logs the cook once when only its row could not be removed", async () => {
    failNext(db, "recipeCover", "update", (args) => args?.data?.sourceSpoonId !== undefined, ...GIVE_UP);
    failNext(db, "recipeSpoon", "deleteMany", any, ...GIVE_UP);
    const photos = photoBucket();

    expect((await upload("req_left_spoon", "left-spoon", photos.bucket)).status).toBe(503);

    await expect(rows()).resolves.toMatchObject({ covers: [], spoons: [expect.anything()] });
    await once("req_left_spoon", "left-spoon", photos);
  });

  it("logs the cook once when it was saved but the database never said so", async () => {
    failNext(db, "recipeSpoon", "create", any, "lost-answer");
    failNext(db, "recipeSpoon", "findFirst", (args) => args?.where?.id !== undefined, "lost");
    const photos = photoBucket();

    expect((await upload("req_unsaid_spoon", "unsaid-spoon", photos.bucket)).status).toBe(503);

    await expect(rows()).resolves.toMatchObject({ covers: [], spoons: [expect.anything()] });
    await once("req_unsaid_spoon", "unsaid-spoon", photos);
  });

  it("keeps the key of an upload that failed for another reason, until what it left is removed", async () => {
    const spoonError = new Error("spoon insert failed");
    vi.spyOn(recipeSpoonModule, "createSpoon").mockRejectedValueOnce(spoonError);
    expectConsoleError("[api-v1] internal_error", {
      requestId: "req_left_500",
      method: "POST",
      path: `/api/v1/recipes/${recipeId}/image`,
      error: { name: spoonError.name, message: spoonError.message, stack: spoonError.stack },
    });
    failNext(db, "recipeCover", "deleteMany", any, ...GIVE_UP);
    const photos = photoBucket();

    expect((await upload("req_left_500", "left-500", photos.bucket)).status).toBe(500);
    const soon = await upload("req_left_500_soon", "left-500", photos.bucket);
    expect((await rows()).covers).toHaveLength(1);
    expect(soon.status).toBe(409);
    await ageKey("left-500", 6 * 60_000);
    expect((await upload("req_left_500_undone", "left-500", photos.bucket)).status).toBe(409);

    await once("req_left_500", "left-500", photos);
  });

  it("leaves a running upload alone when two retries take its key over at the same moment", async () => {
    failNext(db, "recipeCover", "create", any, ...GIVE_UP);
    const photos = photoBucket();
    expect((await upload("req_pair", "pair", photos.bucket)).status).toBe(503);
    await ageKey("pair", 6 * 60_000);
    const running = signal();
    const loserAnswered = signal();
    const claims = claimTogether(db, running.given);
    const createSpoon = recipeSpoonModule.createSpoon;
    vi.spyOn(recipeSpoonModule, "createSpoon").mockImplementationOnce(async (...args) => {
      running.give();
      await loserAnswered.given;
      return createSpoon(...args);
    });

    const pair = [upload("req_pair_one", "pair", photos.bucket), upload("req_pair_two", "pair", photos.bucket)];
    await Promise.race(pair);
    loserAnswered.give();
    const statuses = (await Promise.all(pair)).map(({ status }) => status);

    expect(claims.claims()).toBe(2);
    expect(statuses.sort()).toEqual([201, 409]);
    await once("req_pair", "pair", photos);
  });
});

describe("a cook's photo that becomes the recipe's cover, sent again", () => {
  const cookWithPhoto = (bucket: R2Bucket, useAsRecipeCover = "true") => async (requestId: string) => {
    const formData = new UndiciFormData();
    formData.append("clientMutationId", "cook-cover");
    formData.append("photo", new File([PNG_BYTES], "dish.png", { type: "image/png" }));
    formData.append("useAsRecipeCover", useAsRecipeCover);
    const path = `recipes/${recipeId}/spoons`;
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "X-Request-Id": requestId },
      body: formData,
      duplex: "half",
    }) as unknown as Request;
    const response = await action({ request, params: { "*": path }, context: { cloudflare: { env: { PHOTOS: bucket } } } } as never);
    return { status: response.status, body: await response.json() as { data: { createdCover: { id: string }; activeCover: { id: string } | null } } };
  };

  it("makes one cover, and asks for one drawing, while the first try is still making it", async () => {
    const drawing = vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockResolvedValue(undefined as never);
    const running = signal();
    const otherAnswered = signal();
    const createCover = recipeCoverModule.createCover;
    vi.spyOn(recipeCoverModule, "createCover").mockImplementationOnce(async (...args) => {
      running.give();
      await otherAnswered.given;
      return createCover(...args);
    });
    const photos = photoBucket();
    const cook = cookWithPhoto(photos.bucket);

    const first = cook("req_cook_cover_first");
    await running.given;
    const other = await cook("req_cook_cover_other");
    otherAnswered.give();
    const answers = [await first, other];

    const { covers, spoons } = await rows();
    expect(covers).toEqual([{ id: expect.any(String), sourceSpoonId: spoons[0]!.id }]);
    expect(drawing).toHaveBeenCalledTimes(1);
    expect(answers.map(({ status, body }) => [status, body.data.createdCover.id])).toEqual([[201, covers[0]!.id], [201, covers[0]!.id]]);
  });

  /** One cover, the recipe's cover and still being drawn, and one drawing asked for: what a single clean run leaves. */
  async function expectOneFinishedCover(drawing: { mock: { calls: unknown[][] } }) {
    const spoons = await db.recipeSpoon.findMany({ where: { recipeId } });
    expect(spoons).toHaveLength(1);
    const covers = await db.recipeCover.findMany({ where: { recipeId } });
    expect(covers).toEqual([expect.objectContaining({ id: spoons[0]!.id, sourceSpoonId: spoons[0]!.id, generationStatus: "processing" })]);
    await expect(db.recipe.findUniqueOrThrow({ where: { id: recipeId } })).resolves.toMatchObject({ activeCoverId: covers[0]!.id });
    expect(drawing.mock.calls).toHaveLength(1);
  }

  function spyOnDrawing() {
    return vi.spyOn(recipeCoverServiceModule, "scheduleRecipeCoverStylization").mockResolvedValue(undefined as never);
  }

  /** A first try whose Worker stops as it makes its new cover active. `carryOn` lets it run on after all. */
  async function stoppedBeforeActivation(cook: ReturnType<typeof cookWithPhoto>) {
    const stopped = signal();
    const resumed = signal();
    const activate = activationModule.activateSpoonCoverForDecision;
    vi.spyOn(activationModule, "activateSpoonCoverForDecision").mockImplementationOnce(async (...args) => {
      stopped.give();
      await resumed.given;
      return activate(...args);
    });
    const first = cook("req_cook_cover_stopped");
    await stopped.given;
    return { carryOn: () => { resumed.give(); return first; } };
  }

  it("finishes a cover whose lost insert lands as the same request makes it again", async () => {
    const drawing = spyOnDrawing();
    const flaky = failNext(db, "recipeCover", "create", any, "lost", "lost", "lost", "late");
    const cook = cookWithPhoto(photoBucket().bucket);

    const answer = await cook("req_cook_cover_late");

    expect(flaky.failures()).toBe(4);
    expect(answer.status).toBe(201);
    expect(answer.body.data.activeCover?.id).toBe(answer.body.data.createdCover.id);
    await expectOneFinishedCover(drawing);
    expect((await cook("req_cook_cover_late_again")).status).toBe(201);
    await expectOneFinishedCover(drawing);
  });

  it.each([
    { mode: "auto", method: "updateMany" },
    { mode: "manual", method: "update" },
  ])("finishes a cover that could not be made active ($mode)", async ({ mode, method }) => {
    const drawing = spyOnDrawing();
    await db.recipe.update({ where: { id: recipeId }, data: { coverMode: mode } });
    const flaky = failNext(db, "recipe", method, (args) => Boolean(args.data?.activeCoverId), ...GIVE_UP);
    const cook = cookWithPhoto(photoBucket().bucket);

    const answer = await cook("req_cook_cover_inactive");

    expect(flaky.failures()).toBe(4);
    expect(answer.status).toBe(201);
    expect(answer.body.data.activeCover?.id).toBe(answer.body.data.createdCover.id);
    await expectOneFinishedCover(drawing);
    expect((await cook("req_cook_cover_inactive_again")).status).toBe(201);
    await expectOneFinishedCover(drawing);
  });

  it("finishes a cover whose Worker stopped, and asks for no second drawing if that Worker runs on", async () => {
    const drawing = spyOnDrawing();
    const cook = cookWithPhoto(photoBucket().bucket);
    const { carryOn } = await stoppedBeforeActivation(cook);

    const resent = await cook("req_cook_cover_resent");

    expect(resent.status).toBe(201);
    await expectOneFinishedCover(drawing);
    expect((await carryOn()).status).toBe(201);
    await expectOneFinishedCover(drawing);
  });

  it("gives the drawing its full time when the cover is finished long after it was made", async () => {
    const drawing = spyOnDrawing();
    const cook = cookWithPhoto(photoBucket().bucket);
    const { carryOn } = await stoppedBeforeActivation(cook);
    await db.recipeCover.updateMany({ where: { recipeId }, data: { createdAt: new Date(Date.now() - 60 * 60_000) } });
    await ageKey("cook-cover", 60 * 60_000);

    expect((await cook("req_cook_cover_hour")).status).toBe(201);

    const cover = await db.recipeCover.findFirstOrThrow({ where: { recipeId } });
    expect(cover.generationStartedAt!.getTime()).toBeGreaterThan(Date.now() - 5 * 60_000);
    await expectOneFinishedCover(drawing);
    await carryOn();
    await expectOneFinishedCover(drawing);
  });

  it("asks for no drawing it could not record, and asks once when the cook is sent again", async () => {
    const drawing = spyOnDrawing();
    failNext(db, "apiMutationTombstone", "create", (args) => args.data.operation === "recipes.covers", ...GIVE_UP, ...GIVE_UP);
    const cook = cookWithPhoto(photoBucket().bucket);

    expect((await cook("req_cook_cover_unmarked")).status).toBe(503);
    expect(drawing).not.toHaveBeenCalled();

    expect((await cook("req_cook_cover_marked")).status).toBe(201);
    await expectOneFinishedCover(drawing);
  });

  it("still draws the photo, but keeps the cover chosen since, when the cook is sent again", async () => {
    const drawing = spyOnDrawing();
    await db.recipe.update({ where: { id: recipeId }, data: { coverMode: "auto" } });
    const cook = cookWithPhoto(photoBucket().bucket, "false");
    const { carryOn } = await stoppedBeforeActivation(cook);
    const chosen = await db.recipeCover.create({ data: { recipeId, imageUrl: "/photos/chosen.png", sourceType: "chef-upload", status: "ready" } });
    await db.recipe.update({ where: { id: recipeId }, data: { activeCoverId: chosen.id, activeCoverVariant: "image", coverMode: "manual" } });

    const resent = await cook("req_cook_cover_chosen");

    expect(resent.body.data.activeCover?.id).toBe(chosen.id);
    expect(drawing).toHaveBeenCalledTimes(1);
    await carryOn();
    expect(drawing).toHaveBeenCalledTimes(1);
    await expect(db.recipe.findUniqueOrThrow({ where: { id: recipeId } })).resolves.toMatchObject({ activeCoverId: chosen.id });
  });

  async function readyCover(name: string) {
    return db.recipeCover.create({ data: { recipeId, imageUrl: `/photos/${name}.png`, sourceType: "chef-upload", status: "ready" } });
  }

  async function choose(coverId: string | null) {
    const choice = { activeCoverId: coverId, activeCoverVariant: coverId ? "image" : null, coverMode: coverId ? "manual" : "none" };
    await db.recipe.update({ where: { id: recipeId }, data: choice });
    return choice;
  }

  async function currentChoice() {
    return db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { activeCoverId: true, activeCoverVariant: true, coverMode: true } });
  }

  it.each(["another cover", "no cover", "the cover it had before, again"])(
    "keeps the cook's newer choice when a photo sent as the cover is sent again (%s)",
    async (newer) => {
      const drawing = spyOnDrawing();
      const before = await readyCover("before");
      await choose(before.id);
      const cook = cookWithPhoto(photoBucket().bucket);
      await stoppedBeforeActivation(cook);
      if (newer === "the cover it had before, again") await choose(null);
      const chosen = await choose(newer === "no cover" ? null : newer === "another cover" ? (await readyCover("newer")).id : before.id);

      const resent = await cook("req_cook_cover_newer");

      expect(resent.status).toBe(201);
      expect(resent.body.data.activeCover?.id ?? null).toBe(chosen.activeCoverId);
      await expect(currentChoice()).resolves.toEqual(chosen);
      expect(drawing).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["another cover", "no cover"])("keeps a choice the cook makes while the photo sent again is being finished (%s)", async (newer) => {
    const drawing = spyOnDrawing();
    await choose((await readyCover("before")).id);
    const cook = cookWithPhoto(photoBucket().bucket);
    await stoppedBeforeActivation(cook);
    const newerId = newer === "no cover" ? null : (await readyCover("newer")).id;
    let chosen: Awaited<ReturnType<typeof choose>> | undefined;
    const activate = activationModule.activateSpoonCoverForDecision;
    vi.spyOn(activationModule, "activateSpoonCoverForDecision").mockImplementationOnce(async (...args) => {
      chosen = await choose(newerId);
      return activate(...args);
    });

    expect((await cook("req_cook_cover_meanwhile")).status).toBe(201);

    expect(chosen).toBeDefined();
    await expect(currentChoice()).resolves.toEqual(chosen);
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  it("logs no cook and makes no cover until the recipe's cover choice is saved, and one when the cook is sent again", async () => {
    const drawing = spyOnDrawing();
    failNext(db, "apiMutationTombstone", "create", (args) => args.data.resourceType === "recipe_cover_choice", ...GIVE_UP);
    const cook = cookWithPhoto(photoBucket().bucket);

    expect((await cook("req_cook_cover_choice_unsaved")).status).toBe(503);
    await expect(rows()).resolves.toMatchObject({ covers: [], spoons: [], markers: 0 });

    expect((await cook("req_cook_cover_choice_saved")).status).toBe(201);
    await expectOneFinishedCover(drawing);
  });

  it("makes the photo the cover when the first try saved the recipe's cover choice but could not log the cook", async () => {
    const drawing = spyOnDrawing();
    const flaky = failNext(db, "recipeSpoon", "create", any, ...GIVE_UP);
    const cook = cookWithPhoto(photoBucket().bucket);
    expect((await cook("req_cook_cover_unlogged")).status).toBe(503);
    expect(flaky.failures()).toBe(4);
    await expect(rows()).resolves.toMatchObject({ covers: [], spoons: [] });
    const saved = { where: { resourceType: "recipe_cover_choice" } };
    const choices = await db.apiMutationTombstone.findMany(saved);
    expect(choices).toHaveLength(1);

    const resent = await cook("req_cook_cover_unlogged_again");

    expect(resent.status).toBe(201);
    expect(resent.body.data.activeCover?.id).toBe(resent.body.data.createdCover.id);
    await expectOneFinishedCover(drawing);
    await expect(db.apiMutationTombstone.findMany(saved)).resolves.toEqual(choices);
  });

  it("keeps the cook's newer choice when the first try could not save the one before it", async () => {
    const drawing = spyOnDrawing();
    await choose((await readyCover("before")).id);
    failNext(db, "apiMutationTombstone", "create", (args) => args.data.resourceType === "recipe_cover_choice", ...GIVE_UP, ...GIVE_UP);
    const cook = cookWithPhoto(photoBucket().bucket);
    expect((await cook("req_cook_cover_choice_refused")).status).toBe(503);
    const chosen = await choose((await readyCover("newer")).id);

    expect((await cook("req_cook_cover_choice_since")).status).toBe(201);

    await expect(currentChoice()).resolves.toEqual(chosen);
    await expect(rows()).resolves.toMatchObject({ spoons: [expect.anything()] });
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  /** A cook logged as JSON, whose photo was uploaded before it. */
  async function cookWithPhotoUrl() {
    const { chefId } = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { chefId: true } });
    const photos = photoBucket();
    photos.keys.add(`spoons/${chefId}/dish.png`);
    const path = `recipes/${recipeId}/spoons`;
    return async (requestId: string) => {
      const request = new Request(`http://localhost/api/v1/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Request-Id": requestId },
        body: JSON.stringify({ clientMutationId: "cook-cover", photoUrl: `/photos/spoons/${chefId}/dish.png`, useAsRecipeCover: true }),
      });
      const response = await action({ request, params: { "*": path }, context: { cloudflare: { env: { PHOTOS: photos.bucket } } } } as never);
      return { status: response.status, body: await response.json() as { data: { createdCover: { id: string } } } };
    };
  }

  it.each([
    { since: "another cover", sent: "file" },
    { since: "no cover", sent: "file" },
    { since: "nothing", sent: "file" },
    { since: "another cover", sent: "url" },
    { since: "nothing", sent: "url" },
  ])("compares with the choice before the cook was logged when the first try stopped there (photo $sent, cook chose since: $since)", async ({ since, sent }) => {
    const drawing = spyOnDrawing();
    await choose((await readyCover("before")).id);
    const stopped = signal();
    const createSpoon = recipeSpoonModule.createSpoon;
    vi.spyOn(recipeSpoonModule, "createSpoon").mockImplementationOnce(async (...args) => {
      await createSpoon(...args);
      stopped.give();
      return new Promise<never>(() => undefined);
    });
    const cook = sent === "file" ? cookWithPhoto(photoBucket().bucket) : await cookWithPhotoUrl();
    void cook("req_cook_cover_logged");
    await stopped.given;
    await expect(rows()).resolves.toMatchObject({ spoons: [expect.anything()] });
    const chosen = since === "nothing" ? null : await choose(since === "no cover" ? null : (await readyCover("newer")).id);

    const resent = await cook("req_cook_cover_logged_again");

    expect(resent.status).toBe(201);
    await expect(currentChoice()).resolves.toEqual(
      chosen ?? { activeCoverId: resent.body.data.createdCover.id, activeCoverVariant: "image", coverMode: "manual" },
    );
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("does not take a look at the covers, which marks the stopped one failed, for a cover choice (cook chose since: %s)", async (choseSince) => {
    const drawing = spyOnDrawing();
    await choose((await readyCover("before")).id);
    const cook = cookWithPhoto(photoBucket().bucket);
    await stoppedBeforeActivation(cook);
    const own = { recipeId, sourceSpoonId: { not: null } };
    await db.recipeCover.updateMany({ where: own, data: { createdAt: new Date(Date.now() - 60 * 60_000) } });
    const chosen = choseSince ? await choose(null) : null;
    const path = `recipes/${recipeId}/covers`;
    const listed = await loader({
      request: new Request(`http://localhost/api/v1/${path}`, { headers: { Authorization: `Bearer ${token}` } }),
      params: { "*": path },
      context: { cloudflare: { env: null } },
    } as never);
    expect(listed.status).toBe(200);
    await expect(db.recipeCover.findFirstOrThrow({ where: own })).resolves.toMatchObject({ generationStatus: "failed" });

    const resent = await cook("req_cook_cover_looked_at");

    expect(resent.status).toBe(201);
    await expect(currentChoice()).resolves.toEqual(
      chosen ?? { activeCoverId: resent.body.data.createdCover.id, activeCoverVariant: "image", coverMode: "manual" },
    );
    await expect(db.recipeCover.findFirstOrThrow({ where: own })).resolves.toMatchObject({ generationStatus: "processing" });
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  it("leaves the recipe's cover alone when the first try saved no choice to compare with", async () => {
    const drawing = spyOnDrawing();
    const chosen = await choose((await readyCover("before")).id);
    const cook = cookWithPhoto(photoBucket().bucket);
    await stoppedBeforeActivation(cook);
    await db.apiMutationTombstone.deleteMany({});

    expect((await cook("req_cook_cover_unsaved")).status).toBe(201);

    await expect(currentChoice()).resolves.toEqual(chosen);
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("makes the cover a first try saved its choice for but never made (cook chose since: %s)", async (choseSince) => {
    const drawing = spyOnDrawing();
    await choose((await readyCover("before")).id);
    const stopped = signal();
    vi.spyOn(recipeCoverModule, "createCover").mockImplementationOnce(() => {
      stopped.give();
      return new Promise<never>(() => undefined);
    });
    const cook = cookWithPhoto(photoBucket().bucket);
    void cook("req_cook_cover_unmade");
    await stopped.given;
    const chosen = choseSince ? await choose(null) : null;

    const resent = await cook("req_cook_cover_made");

    expect(resent.status).toBe(201);
    await expect(currentChoice()).resolves.toEqual(
      chosen ?? { activeCoverId: resent.body.data.createdCover.id, activeCoverVariant: "image", coverMode: "manual" },
    );
    expect(drawing).toHaveBeenCalledTimes(1);
  });

  it("leaves an unfinished cover alone once the cook has archived it", async () => {
    const drawing = spyOnDrawing();
    const cook = cookWithPhoto(photoBucket().bucket);
    await stoppedBeforeActivation(cook);
    await db.recipeCover.updateMany({ where: { recipeId }, data: { archivedAt: new Date() } });

    expect((await cook("req_cook_cover_archived")).status).toBe(201);

    expect(drawing).not.toHaveBeenCalled();
    await expect(db.recipe.findUniqueOrThrow({ where: { id: recipeId } })).resolves.toMatchObject({ activeCoverId: null });
  });
});

describe("recovering a stopped recipe create after a transient D1 error", () => {
  // A create whose recipe committed but whose Worker stopped before it scheduled the placeholder
  // and wrote its finished marker; a retry past the cutoff claims the marker and schedules it.
  async function stoppedCreate(clientMutationId: string) {
    const owner = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { chefId: true } });
    const credential = await db.apiCredential.findFirstOrThrow({ where: { userId: owner.chefId } });
    const body = {
      clientMutationId,
      title: `Placeholder Soup ${faker.string.alphanumeric(8)}`,
      description: "A soup",
      steps: [{ stepTitle: null, description: "Simmer", duration: null, ingredients: [] }],
    };
    const reserved = await reserveIdempotencyKey(db, {
      userId: owner.chefId,
      credentialId: credential.id,
      clientKey: `chef:${owner.chefId}`,
      key: clientMutationId,
      operation: "recipes.create",
      requestHash: await hashIdempotencyRequest({ method: "POST", path: "/api/v1/recipes", body }),
    });
    if (reserved.status !== "reserved") throw new Error("expected idempotency reservation");
    const id = reserved.record.id;
    await db.recipe.create({ data: { id, chefId: owner.chefId, title: body.title, description: body.description } });
    await db.recipeCover.create({
      data: { recipeId: id, imageUrl: "", sourceType: "ai-placeholder", status: "processing", generationStatus: "processing", createdById: owner.chefId },
    });
    await db.apiIdempotencyKey.update({ where: { id }, data: { updatedAt: new Date(Date.now() - 60_000) } });
    return { body, id };
  }

  function retryCreate(requestId: string, body: unknown) {
    const request = new UndiciRequest("http://localhost/api/v1/recipes", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Request-Id": requestId },
      body: JSON.stringify(body),
    }) as unknown as Request;
    return action({ request, params: { "*": "recipes" }, context: { cloudflare: { env: null } } } as any);
  }

  it.each(OUTCOMES)("claims the marker once and schedules the placeholder once (%s)", async (outcome) => {
    const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
    const { body, id } = await stoppedCreate(`claim-${outcome}`);
    const flaky = failNext(db, "apiMutationTombstone", "create", any, outcome);

    const retry = await retryCreate(`req_claim_${outcome}`, body);

    expect(retry.status).toBe(201);
    expect(flaky.failures()).toBe(1);
    expect(placeholder).toHaveBeenCalledTimes(1);
    await expect(db.apiMutationTombstone.count({ where: { idempotencyKeyId: id } })).resolves.toBe(1);
  });

  it("schedules the placeholder without the marker when the claim cannot be written, and logs it", async () => {
    const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
    expectConsoleError("[api-v1] write_finished_mark_failed", {
      operation: "recipes.create",
      error: "The database was briefly unavailable, so api_marker.claim was not saved",
    });
    const { body, id } = await stoppedCreate("claim-give-up");
    failNext(db, "apiMutationTombstone", "create", any, ...GIVE_UP);

    const retry = await retryCreate("req_claim_give_up", body);

    expect(retry.status).toBe(201);
    expect(placeholder).toHaveBeenCalledTimes(1);
    await expect(db.apiMutationTombstone.count({ where: { idempotencyKeyId: id } })).resolves.toBe(0);
  });

  // The first try never reached the database, so the key is released with nothing made under it.
  async function releasedCreate(clientMutationId: string) {
    vi.spyOn(recipeWritesModule, "createNativeRecipe").mockRejectedValueOnce(new Error(NETWORK_LOST_MESSAGE));
    const body = {
      clientMutationId,
      title: `Released Soup ${faker.string.alphanumeric(8)}`,
      steps: [{ stepTitle: null, description: "Simmer", duration: null, ingredients: [] }],
    };
    expect((await retryCreate(`req_${clientMutationId}`, body)).status).toBe(503);
    await ageKey(clientMutationId, 60_000);
    // The retry that takes the key over has saved its recipe, and is still asking for the picture when the other answers.
    const running = signal();
    const otherAnswered = signal();
    const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover")
      .mockResolvedValue(undefined)
      .mockImplementationOnce(() => {
        running.give();
        return otherAnswered.given;
      });
    return { body, placeholder, running, otherAnswered };
  }

  it("asks for one picture when a second retry arrives while the one that took the key over is running", async () => {
    const { body, placeholder, running, otherAnswered } = await releasedCreate("second-retry");
    const taker = retryCreate("req_second_retry_taker", body);
    await running.given;

    const other = await retryCreate("req_second_retry_other", body);
    otherAnswered.give();

    expect((await taker).status).toBe(201);
    expect(placeholder).toHaveBeenCalledTimes(1);
    expect(other.status).toBe(409);
    expect((await retryCreate("req_second_retry_last", body)).status).toBe(201);
    expect(placeholder).toHaveBeenCalledTimes(1);
  });

  it("asks for one picture when two retries take the key over at the same moment", async () => {
    const { body, placeholder, running, otherAnswered } = await releasedCreate("same-moment");
    const claims = claimTogether(db, running.given);
    const pair = [retryCreate("req_same_moment_one", body), retryCreate("req_same_moment_two", body)];
    await Promise.race(pair);
    otherAnswered.give();
    const statuses = (await Promise.all(pair)).map(({ status }) => status);

    expect(claims.claims()).toBe(2);
    expect(statuses.sort()).toEqual([201, 409]);
    expect(placeholder).toHaveBeenCalledTimes(1);
  });
});
