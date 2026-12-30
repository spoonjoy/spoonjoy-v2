// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { flakyD1 } from "../helpers/flaky-d1";
import { D1_WRITE_UNAVAILABLE_MESSAGE, idForWriteToken } from "~/lib/d1-write-retry.server";
import { forkRecipeOnD1 } from "~/lib/recipe-fork.server";

// The request's Prisma client, counted: with a D1 binding neither the fork nor its background
// notification builds one.
const platform = vi.hoisted(() => ({ getRequestDb: vi.fn() }));
vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
  getRequestDb: platform.getRequestDb,
}));

import { action } from "~/routes/recipes.$id.fork";

const VAPID_ENV = {
  VAPID_PUBLIC_KEY: "pub",
  VAPID_PRIVATE_KEY: "priv",
  VAPID_SUBJECT: "mailto:test@example.com",
};

async function sessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

async function makeChef(prefix: string) {
  return createUser(db, `${prefix}-${faker.string.alphanumeric(8).toLowerCase()}@example.com`, `${prefix}_${faker.string.alphanumeric(8).toLowerCase()}`, "testPassword123");
}

describe("recipes.$id.fork action on a D1 binding", () => {
  let d1: SqliteD1;
  let ownerId: string;
  let forkerId: string;
  let recipeId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    platform.getRequestDb.mockReset();
    platform.getRequestDb.mockImplementation(async () => db);
    d1 = sqliteD1();
    ownerId = (await makeChef("owner")).id;
    forkerId = (await makeChef("forker")).id;
    recipeId = (await db.recipe.create({ data: { title: "Bread", chefId: ownerId } })).id;
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function fork(userId: string, options: { token?: string; id?: string; scheduled?: Promise<unknown>[]; binding?: unknown; push?: boolean } = {}) {
    const body = new UndiciFormData();
    if (options.token) body.append("forkToken", options.token);
    const id = options.id ?? recipeId;
    return action({
      request: new UndiciRequest(`http://localhost/recipes/${id}/fork`, {
        method: "POST",
        headers: { cookie: await sessionCookie(userId) },
        body,
      }) as unknown as Request,
      params: { id },
      context: {
        cloudflare: {
          env: { ...(options.push === false ? {} : VAPID_ENV), DB: options.binding === undefined ? d1.binding : options.binding },
          ...(options.scheduled ? { ctx: { waitUntil: (p: Promise<unknown>) => options.scheduled!.push(p) } } : {}),
        },
      } as never,
    } as never) as Promise<Response>;
  }

  it("forks once per form token even when Prisma never answers", async () => {
    // A Prisma client stuck as in a hung isolate: the fork must not wait on it.
    platform.getRequestDb.mockImplementation(() => new Promise(() => {}));
    const scheduled: Promise<unknown>[] = [];

    const first = await fork(forkerId, { token: "fork-token-1", scheduled });
    expect(first.status).toBe(302);
    const location = first.headers.get("Location")!;
    expect(location).toMatch(/^\/recipes\/[\w-]+$/);

    const repeat = await fork(forkerId, { token: "fork-token-1", scheduled });
    expect(repeat.headers.get("Location")).toBe(location);
    expect(await db.recipe.count({ where: { chefId: forkerId, sourceRecipeId: recipeId } })).toBe(1);

    // Without a token, each post forks, at the next free title.
    await fork(forkerId, { scheduled });
    const titles = (await db.recipe.findMany({ where: { chefId: forkerId }, select: { title: true } })).map((r) => r.title).sort();
    expect(titles).toEqual(["Bread", "Bread (variation 2)"]);
    // The background notifications run on D1 too: with Prisma stuck they still finish, and log
    // one event per fork for the source chef. Nothing asked for a Prisma client, before or
    // after the answer, so a wedged Prisma engine (merge-group run 45528383350) cannot hang them.
    await Promise.all(scheduled);
    expect(await db.notificationEvent.count({ where: { recipientId: ownerId, kind: "fork_of_my_recipe" } })).toBe(2);
    expect(platform.getRequestDb).not.toHaveBeenCalled();
  });

  it.each([["on the D1 binding", undefined], ["through Prisma", null]])("forks anew when the form's fork was deleted since, %s", async (_name, binding) => {
    const send = async () => (await fork(forkerId, { token: "fork-token-4", binding })).headers.get("Location")!.split("/").pop()!;
    const made: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      const id = await send();
      expect(made).not.toContain(id);
      expect(await send()).toBe(id);
      made.push(id);
      await db.recipe.update({ where: { id }, data: { deletedAt: new Date() } });
    }
    expect(await db.recipe.count({ where: { chefId: forkerId } })).toBe(3);
  });

  it("finishes a fork whose browser went away, so the next submit is sent to it", async () => {
    const scheduled: Promise<unknown>[] = [];
    // Nothing reads the first answer: only the work Cloudflare was asked to keep is waited for. With push off, the
    // source chef's notification isn't among it, so that work can only be the fork.
    void fork(forkerId, { token: "fork-token-gone", scheduled, push: false });
    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    await scheduled[0];

    expect(await db.apiIdempotencyKey.count({ where: { userId: forkerId, responseStatus: 200 } })).toBe(1);
    const [made] = await db.recipe.findMany({ where: { chefId: forkerId, sourceRecipeId: recipeId } });
    const again = await fork(forkerId, { token: "fork-token-gone", scheduled, push: false });
    expect(again.headers.get("Location")).toBe(`/recipes/${made!.id}`);
    await Promise.all(scheduled);
  });

  it("notifies the source chef from the background task", async () => {
    const scheduled: Promise<unknown>[] = [];
    await fork(forkerId, { token: "fork-token-3", scheduled });

    await Promise.all(scheduled);
    const events = await db.notificationEvent.findMany({ where: { recipientId: ownerId, kind: "fork_of_my_recipe" } });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].payload)).toMatchObject({ sourceRecipeId: recipeId, recipeTitle: "Bread" });
  });

  it("awaits the notification inline without waitUntil, and skips it on a self-fork", async () => {
    await fork(forkerId);
    expect(await db.notificationEvent.count({ where: { recipientId: ownerId } })).toBe(1);

    await fork(ownerId);
    expect(await db.notificationEvent.count()).toBe(1);
  });

  it("answers 404 for a missing or deleted source", async () => {
    await expect(fork(forkerId, { id: "missing-recipe", token: "fork-token-2", scheduled: [] })).rejects.toMatchObject({ status: 404 });
    await db.recipe.update({ where: { id: recipeId }, data: { deletedAt: new Date() } });
    await expect(fork(forkerId)).rejects.toMatchObject({ status: 404 });
    expect(platform.getRequestDb).not.toHaveBeenCalled();
    // The failed fork forgot its key, so nothing is left reserved.
    expect(await db.apiIdempotencyKey.count()).toBe(0);
  });

  describe("when D1's connection drops", () => {
    const FORK_WRITE = /INSERT INTO "Recipe" \(/;
    const forks = () => db.recipe.findMany({ where: { chefId: forkerId, sourceRecipeId: recipeId }, select: { id: true, title: true } });
    const notifications = () => db.notificationEvent.count({ where: { recipientId: ownerId } });

    it("makes one fork, and notifies once, when the write committed but its answer was lost", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(FORK_WRITE, "lost-answer");
      const answer = await fork(forkerId, { token: "fork-token-lost", binding: flaky.binding });

      expect(answer.status).toBe(302);
      expect(flaky.failures()).toBe(1);
      const made = await forks();
      expect(made).toEqual([{ id: answer.headers.get("Location")!.split("/").pop(), title: "Bread" }]);
      expect(await notifications()).toBe(1);
    });

    it("answers a retryable 503 the dialog shows when every try fails, and the resubmit makes one fork", async () => {
      const flaky = flakyD1(d1.binding);
      flaky.failNext(FORK_WRITE, "lost", "lost", "lost", "lost");
      const answer = await fork(forkerId, { token: "fork-token-down", binding: flaky.binding }) as unknown as {
        data: unknown;
        init: { status: number };
      };

      expect(answer.init.status).toBe(503);
      expect(answer.data).toEqual({ intent: "fork", error: D1_WRITE_UNAVAILABLE_MESSAGE, errorCode: "temporarily_unavailable", retryable: true });
      expect(await forks()).toEqual([]);
      expect(await notifications()).toBe(0);

      const again = await fork(forkerId, { token: "fork-token-down", binding: flaky.binding });
      expect(again.status).toBe(302);
      expect(await forks()).toHaveLength(1);
      expect(await notifications()).toBe(1);
    });

    it("sends a resubmit to the fork an earlier try committed late, without a second fork or notification", async () => {
      // The earlier try's fork landed after its request gave up and released the form's key.
      const id = await idForWriteToken(`fork:${recipeId}`, forkerId, "fork-token-late");
      await forkRecipeOnD1(d1.binding, { sourceRecipeId: recipeId, viewerId: forkerId, recipeId: id });

      const answer = await fork(forkerId, { token: "fork-token-late" });

      expect(answer.headers.get("Location")).toBe(`/recipes/${id}`);
      expect(await forks()).toEqual([{ id, title: "Bread" }]);
      expect(await notifications()).toBe(0);
    });
  });
});
