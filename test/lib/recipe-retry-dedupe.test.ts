// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import type { ApiPrincipal } from "~/lib/api-auth.server";
import { hashIdempotencyRequest, reserveIdempotencyKey } from "~/lib/api-idempotency.server";
import { D1WriteUnavailableError } from "~/lib/d1-write-retry.server";
import { getLocalDb } from "~/lib/db.server";
import * as recipeImport from "~/lib/recipe-import.server";
import { createUserSessionCookie } from "~/lib/session.server";
import { callSpoonjoyApiOperation } from "~/lib/spoonjoy-api.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";

// A retried import or fork used to make another recipe each time: an agent whose
// import_recipe_from_url or fork_recipe call timed out and was retried, or a fork dialog
// submitted twice. Now a repeat answers with the first recipe.

const mocked = vi.hoisted(() => ({ db: null as PrismaClient | null }));

vi.mock("~/lib/route-platform.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/route-platform.server")>();
  return {
    ...actual,
    getRequestDb: vi.fn(async () => {
      if (!mocked.db) throw new Error("test db was not configured");
      return mocked.db;
    }),
  };
});

const { action: forkAction } = await import("~/routes/recipes.$id.fork");

let db: PrismaClient;
let principal: ApiPrincipal;
let sourceId: string;

async function forkCount() {
  return db.recipe.count({ where: { chefId: principal.id, sourceRecipeId: sourceId, deletedAt: null } });
}

describe("retried imports and forks", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    mocked.db = db;
    await cleanupDatabase();
    const chef = await db.user.create({ data: createTestUser() });
    const author = await db.user.create({ data: createTestUser() });
    principal = { id: chef.id, email: chef.email, username: chef.username, source: "bearer", scopes: ["kitchen:read", "kitchen:write"] };
    const source = await db.recipe.create({ data: { title: "Grandma's Stew", chefId: author.id } });
    await db.recipeStep.create({ data: { recipeId: source.id, stepNum: 1, description: "Simmer" } });
    sourceId = source.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    mocked.db = null;
    await cleanupDatabase();
  });

  describe("fork_recipe", () => {
    const fork = (args: Record<string, unknown>) => callSpoonjoyApiOperation("fork_recipe", { sourceRecipeId: sourceId, ...args }, { db, principal }) as Promise<{
      recipeId: string;
      mutation: { idempotencyKey: string | null; replayed: boolean };
    }>;

    it("makes one fork for a retried call with the same idempotencyKey", async () => {
      const first = await fork({ idempotencyKey: "agent-fork-1" });
      const retry = await fork({ idempotencyKey: "agent-fork-1" });

      expect(first.mutation).toEqual({ idempotencyKey: "agent-fork-1", replayed: false });
      expect(retry).toEqual({ ...first, mutation: { idempotencyKey: "agent-fork-1", replayed: true } });
      expect(await forkCount()).toBe(1);
    });

    it("makes one fork for an identical retried call without a key, and a new one for a new title or after a delete", async () => {
      const first = await fork({});
      const retry = await fork({});
      expect(retry.recipeId).toBe(first.recipeId);
      expect(await forkCount()).toBe(1);

      const titled = await fork({ title: "My Stew" });
      expect(titled.recipeId).not.toBe(first.recipeId);

      await db.recipe.update({ where: { id: first.recipeId }, data: { deletedAt: new Date() } });
      const afterDelete = await fork({});
      expect(afterDelete.mutation.replayed).toBe(false);
      expect(afterDelete.recipeId).not.toBe(first.recipeId);
      expect(await forkCount()).toBe(2);
    });

    it("answers 409 for a key reused for another fork", async () => {
      await fork({ idempotencyKey: "agent-fork-2" });
      await expect(fork({ idempotencyKey: "agent-fork-2", title: "Different" }))
        .rejects.toMatchObject({ status: 409, message: "idempotencyKey was already used for a different request" });
    });
  });

  describe("import_recipe_from_url", () => {
    const url = "https://example.com/stew";
    const key = "stopped-import";
    const importIt = () => callSpoonjoyApiOperation("import_recipe_from_url", { url, idempotencyKey: key }, { db, principal }) as Promise<{
      recipeId: string;
      mutation: { replayed: boolean };
    }>;

    async function unansweredImport(ageMs: number) {
      const reservation = await reserveIdempotencyKey(db, {
        userId: principal.id,
        clientKey: `chef:${principal.id}`,
        key: `mcp.import_recipe_from_url:key:${key}`,
        operation: "mcp.import_recipe_from_url",
        requestHash: await hashIdempotencyRequest({ method: "WRITE", path: "mcp.import_recipe_from_url", body: { url } }),
      });
      await db.apiIdempotencyKey.update({ where: { id: reservation.record.id }, data: { updatedAt: new Date(Date.now() - ageMs) } });
      return reservation.record.id;
    }

    async function saveRecipe(options: { recipeId?: string }, title = "Imported stew") {
      const recipe = await db.recipe.create({ data: { id: options.recipeId, title, chefId: principal.id } });
      return { recipeId: recipe.id, recipe, confidence: "high" as const, source: "json-ld" as const, existingRecipeId: null, coverPending: false };
    }

    it("runs an unanswered import again after ten minutes", async () => {
      const id = await unansweredImport(10 * 60_000 + 1_000);
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async (options) => {
        const recipe = await db.recipe.create({ data: { id: options.recipeId, title: "Imported stew", chefId: principal.id } });
        return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
      });
      const answer = await importIt();
      expect(answer.recipeId).toBe(id);
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect((await importIt()).recipeId).toBe(id);
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("keeps a recent unanswered import in progress", async () => {
      await unansweredImport(9 * 60_000);
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl");
      await expect(importIt()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("in progress") });
      expect(importSpy).not.toHaveBeenCalled();
    });

    it("recovers a saved recipe whose answer was never recorded", async () => {
      const id = await unansweredImport(10 * 60_000 + 1_000);
      await db.recipe.create({ data: { id, title: "Already imported", chefId: principal.id } });
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl");
      expect(await importIt()).toMatchObject({ recipeId: id, recipe: { id, title: "Already imported" } });
      expect((await importIt()).recipeId).toBe(id);
      expect(importSpy).not.toHaveBeenCalled();
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("imports again when the unanswered recipe was deleted", async () => {
      const id = await unansweredImport(11 * 60_000);
      await db.recipe.create({ data: { id, title: "Deleted import", chefId: principal.id, deletedAt: new Date() } });
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async (options) => {
        const recipe = await db.recipe.create({ data: { id: options.recipeId, title: "Imported again", chefId: principal.id } });
        return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
      });
      const answer = await importIt();
      expect(answer.recipeId).not.toBe(id);
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect((await importIt()).recipeId).toBe(answer.recipeId);
      expect(await db.recipe.count({ where: { chefId: principal.id, deletedAt: null } })).toBe(1);
    });

    it("lets only one of two simultaneous resends take over", async () => {
      const id = await unansweredImport(10 * 60_000 + 1_000);
      let finish!: () => void;
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async (options) => {
        await new Promise<void>((resolve) => { finish = resolve; });
        const recipe = await db.recipe.create({ data: { id: options.recipeId, title: "Imported stew", chefId: principal.id } });
        return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
      });
      const results = [importIt(), importIt()].map((promise) => promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ));
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
      expect(await Promise.race(results)).toMatchObject({ error: { status: 409 } });
      finish();
      const answers = await Promise.all(results);
      expect(answers.filter((answer) => "value" in answer)).toHaveLength(1);
      expect(answers.filter((answer) => "error" in answer)).toHaveLength(1);
      expect((await importIt()).recipeId).toBe(id);
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("keeps the resend's reservation if the original fails late", async () => {
      let failFirst!: (error: Error) => void;
      let finishRetry!: () => void;
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl")
        .mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirst = reject; }))
        .mockImplementationOnce(async (options) => {
          await new Promise<void>((resolve) => { finishRetry = resolve; });
          const recipe = await db.recipe.create({ data: { id: options.recipeId, title: "Imported stew", chefId: principal.id } });
          return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
        });
      const first = importIt().catch((error: unknown) => error);
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
      await db.apiIdempotencyKey.updateMany({ data: { updatedAt: new Date(Date.now() - 11 * 60_000) } });
      const retry = importIt();
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(2));
      failFirst(new Error("first import failed"));
      await expect(first).resolves.toMatchObject({ message: "first import failed" });
      await expect(importIt()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("in progress") });
      finishRetry();
      const answer = await retry;
      expect((await importIt()).recipeId).toBe(answer.recipeId);
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("uses one recipe id even if the original finishes after a takeover", async () => {
      let finishFirst!: () => void;
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async (options) => {
        if (importSpy.mock.calls.length === 1) await new Promise<void>((resolve) => { finishFirst = resolve; });
        const recipe = await db.recipe.create({ data: { id: options.recipeId, title: "Imported stew", chefId: principal.id } });
        return { recipeId: recipe.id, recipe, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
      });
      const first = importIt().catch((error: unknown) => error);
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
      await db.apiIdempotencyKey.updateMany({ data: { updatedAt: new Date(Date.now() - 11 * 60_000) } });
      const retry = await importIt();
      finishFirst();
      expect(await first).toMatchObject({ recipeId: retry.recipeId });
      expect((await importIt()).recipeId).toBe(retry.recipeId);
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("doesn't import twice when the key's day ends while a resend is still importing", async () => {
      const id = await unansweredImport(11 * 60_000);
      // Prisma sets updatedAt on any update that doesn't, which would make the import look recent.
      await db.apiIdempotencyKey.update({
        where: { id },
        data: { expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date(Date.now() - 11 * 60_000) },
      });
      let finish!: () => void;
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async (options) => {
        await new Promise<void>((resolve) => { finish = resolve; });
        return saveRecipe(options);
      });
      const resend = importIt();
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
      const later = Date.now() + 2 * 60_000;
      vi.useFakeTimers({ toFake: ["Date"], now: later });
      const { expiresAt } = await db.apiIdempotencyKey.findUniqueOrThrow({ where: { id } });
      expect(expiresAt.getTime()).toBeGreaterThan(later + 23 * 60 * 60_000);
      await expect(importIt()).rejects.toMatchObject({ status: 409 });
      vi.useRealTimers();
      finish();
      expect((await resend).recipeId).toBe(id);
      expect(importSpy).toHaveBeenCalledTimes(1);
    });

    it("recovers an import sent without a key", async () => {
      const send = () => callSpoonjoyApiOperation("import_recipe_from_url", { url }, { db, principal }) as Promise<{ recipeId: string }>;
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl")
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce((options) => saveRecipe(options));
      void send();
      await vi.waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
      await expect(send()).rejects.toMatchObject({ status: 409 });
      await db.apiIdempotencyKey.updateMany({ data: { updatedAt: new Date(Date.now() - 11 * 60_000) } });
      const answer = await send();
      expect((await send()).recipeId).toBe(answer.recipeId);
      expect(importSpy).toHaveBeenCalledTimes(2);
    });

    it("answers a recent import that saved its recipe but not its answer", async () => {
      const id = await unansweredImport(1_000);
      await saveRecipe({ recipeId: id });
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl");
      expect(await importIt()).toMatchObject({ recipeId: id, mutation: { replayed: true } });
      expect(await importIt()).toMatchObject({ recipeId: id, mutation: { replayed: true } });
      expect(importSpy).not.toHaveBeenCalled();
    });

    it("imports again at once, under the same recipe id, after the database was briefly unavailable", async () => {
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl")
        .mockRejectedValueOnce(new D1WriteUnavailableError("import", new Error("lost answer")))
        .mockImplementationOnce((options) => saveRecipe(options));
      await expect(importIt()).rejects.toBeInstanceOf(D1WriteUnavailableError);
      const row = await db.apiIdempotencyKey.findFirstOrThrow();
      expect((await importIt()).recipeId).toBe(row.id);
      expect(importSpy).toHaveBeenCalledTimes(2);
    });

    it("imports again at once after a failure that saved nothing", async () => {
      vi.spyOn(recipeImport, "importRecipeFromUrl")
        .mockRejectedValueOnce(new Error("page unavailable"))
        .mockImplementationOnce((options) => saveRecipe(options));
      await expect(importIt()).rejects.toThrow("page unavailable");
      expect(await importIt()).toMatchObject({ mutation: { replayed: false } });
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("answers with the saved recipe when the import fails after saving it", async () => {
      vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementationOnce(async (options) => {
        await saveRecipe(options);
        throw new Error("answer lost");
      });
      const answer = await importIt();
      expect(answer).toMatchObject({ mutation: { replayed: false } });
      expect(await importIt()).toMatchObject({ recipeId: answer.recipeId, mutation: { replayed: true } });
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it.each([
      ["a failed import", async () => {
        vi.spyOn(recipeImport, "importRecipeFromUrl")
          .mockRejectedValueOnce(new Error("lost"))
          .mockImplementationOnce((options) => saveRecipe(options));
      }],
      ["a stopped import", async () => {
        await unansweredImport(11 * 60_000);
        vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementationOnce((options) => saveRecipe(options));
      }],
    ])("lets the next resend import at once when what %s saved couldn't be checked", async (_name, arrange) => {
      await arrange();
      vi.spyOn(recipeImport, "recoverImportedRecipe").mockRejectedValueOnce(new Error("lost"));
      await expect(importIt()).rejects.toThrow("lost");
      const row = await db.apiIdempotencyKey.findFirstOrThrow();
      expect((await importIt()).recipeId).toBe(row.id);
      expect(await db.recipe.count({ where: { chefId: principal.id } })).toBe(1);
    });

    it("makes one recipe for a retried import, and imports again once that recipe is deleted", async () => {
      const importSpy = vi.spyOn(recipeImport, "importRecipeFromUrl").mockImplementation(async () => {
        const recipe = await db.recipe.create({ data: { title: `Imported ${crypto.randomUUID()}`, chefId: principal.id } });
        return { recipeId: recipe.id, recipe: { id: recipe.id, title: recipe.title }, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false };
      });
      const importIt = () => callSpoonjoyApiOperation("import_recipe_from_url", { url: "https://example.com/stew", idempotencyKey: "agent-import-1" }, { db, principal }) as Promise<{
        recipeId: string;
        mutation: { replayed: boolean };
      }>;

      const first = await importIt();
      const retry = await importIt();
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(retry).toEqual({ ...first, mutation: { idempotencyKey: "agent-import-1", replayed: true } });

      await db.recipe.update({ where: { id: first.recipeId }, data: { deletedAt: new Date() } });
      const again = await importIt();
      expect(importSpy).toHaveBeenCalledTimes(2);
      expect(again.recipeId).not.toBe(first.recipeId);
    });

    it("does not record dry runs", async () => {
      vi.spyOn(recipeImport, "importRecipeFromUrl").mockResolvedValue({
        recipeId: null, recipe: { title: "draft" }, confidence: "high", source: "json-ld", existingRecipeId: null, coverPending: false,
      } as never);

      const answer = await callSpoonjoyApiOperation("import_recipe_from_url", { url: "https://example.com/stew", dryRun: true }, { db, principal });

      expect(answer).not.toHaveProperty("mutation");
      expect(await db.apiIdempotencyKey.count()).toBe(0);
    });
  });

  describe("the web fork dialog", () => {
    async function submitFork(token?: string) {
      const cookie = (await createUserSessionCookie(principal.id)).split(";")[0]!;
      const body = new UndiciFormData();
      if (token !== undefined) body.append("forkToken", token);
      const response = await forkAction({
        request: new UndiciRequest(`http://localhost/recipes/${sourceId}/fork`, { method: "POST", headers: { Cookie: cookie }, body }) as never,
        params: { id: sourceId },
        context: {},
      } as never).catch((error: unknown) => error);
      return response as Response;
    }

    it("makes one fork when the dialog is submitted twice at once, and sends both to it", async () => {
      const token = crypto.randomUUID();
      const [first, second] = await Promise.all([submitFork(token), submitFork(token)]);

      expect([first.status, second.status]).toEqual([302, 302]);
      expect(second.headers.get("Location")).toBe(first.headers.get("Location"));
      expect(await forkCount()).toBe(1);

      const resubmitted = await submitFork(token);
      expect(resubmitted.headers.get("Location")).toBe(first.headers.get("Location"));
      expect(await forkCount()).toBe(1);
    });

    it("builds one Prisma client for a fork's key and its write", async () => {
      const { getRequestDb } = await import("~/lib/route-platform.server");
      vi.mocked(getRequestDb).mockClear();

      expect((await submitFork(crypto.randomUUID())).status).toBe(302);
      expect(getRequestDb).toHaveBeenCalledTimes(1);
    });

    it("forks every time for posts without a usable token, as before", async () => {
      await submitFork();
      await submitFork("short");
      expect(await forkCount()).toBe(2);
    });

    it("answers 409 when a token is reused for another recipe", async () => {
      const token = crypto.randomUUID();
      await submitFork(token);
      const other = await db.recipe.create({ data: { title: "Other Stew", chefId: (await db.user.create({ data: createTestUser() })).id } });
      await db.recipeStep.create({ data: { recipeId: other.id, stepNum: 1, description: "Stir" } });
      sourceId = other.id;

      const answer = await submitFork(token);
      expect(answer.status).toBe(409);
    });
  });
});
