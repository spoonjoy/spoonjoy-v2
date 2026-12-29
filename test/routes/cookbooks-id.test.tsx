import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { createTestRoutesStub, queryShownAlert } from "../utils";
import { db } from "~/lib/db.server";
import { loader, action, meta, clientAction, shouldRevalidate } from "~/routes/cookbooks.$id";
import CookbookDetail from "~/routes/cookbooks.$id";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";
import { data as routerData, redirect } from "react-router";
import { useDockSuppressed } from "~/components/navigation";
import { clearLostRequest } from "~/lib/lost-request";
import { NETWORK_RESEND_DELAY_MS } from "~/lib/network-failure";
import { watchPressedControls } from "~/lib/pressed-controls";
import { share } from "~/lib/ouro/share";
import { Toaster } from "~/components/ouro/toast/toaster";

vi.mock("~/components/navigation", () => ({
  useDockSuppressed: vi.fn(),
}));
vi.mock("~/lib/ouro/share", async () => {
  const actual = await vi.importActual<typeof import("~/lib/ouro/share")>("~/lib/ouro/share");
  return { ...actual, share: vi.fn(async () => "shared" as const) };
});

// Helper to extract data from React Router's data() response
function extractResponseData(response: any): { data: any; status: number } {
  if (response && typeof response === "object" && response.type === "DataWithResponseInit") {
    return { data: response.data, status: response.init?.status || 200 };
  }
  if (response instanceof Response) {
    return { data: null, status: response.status };
  }
  return { data: response, status: 200 };
}

const PRODUCT_ACTIVATION_PENDING_RESPONSE = {
  error: {
    code: "product_activation_pending",
    message: "Spoonjoy product activation is still completing. Retry shortly.",
    retryable: true,
  },
};
const CUTOVER_TRIGGER_NAME = "test_cookbook_saved_recipe_cutover_pending";

async function installCookbookAbortTrigger(
  event: "INSERT" | "DELETE",
  message = "saved_recipe_cutover_pending",
) {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${CUTOVER_TRIGGER_NAME}"`);
  // Native Prisma erases RAISE text as P2003; the missing relation preserves
  // the requested token while retaining BEFORE-trigger rollback semantics.
  const failureStatement = message === "saved_recipe_cutover_pending"
    ? `SELECT * FROM "${message}";`
    : `SELECT RAISE(ABORT, '${message}');`;
  await db.$executeRawUnsafe(`
    CREATE TRIGGER "${CUTOVER_TRIGGER_NAME}"
    BEFORE ${event} ON "RecipeInCookbook"
    BEGIN
      ${failureStatement}
    END
  `);
}

async function expectProductActivationPendingResponse(result: unknown) {
  let status: number | undefined;
  let body: unknown;
  let headers = new Headers();

  if (result instanceof Response) {
    status = result.status;
    const text = await result.clone().text();
    body = text ? JSON.parse(text) : undefined;
    headers = result.headers;
  } else {
    const dataResult = result as {
      data?: unknown;
      init?: { status?: number; headers?: HeadersInit } | null;
    };
    status = dataResult?.init?.status;
    body = dataResult?.data;
    headers = new Headers(dataResult?.init?.headers);
  }

  expect.soft(status).toBe(503);
  expect.soft(body).toEqual(PRODUCT_ACTIVATION_PENDING_RESPONSE);
  expect.soft(headers.get("Retry-After")).toBe("1");
  expect.soft(headers.get("Cache-Control")).toBe("private, no-store");
}

describe("Cookbooks $id Route", () => {
  let testUserId: string;
  let otherUserId: string;
  let cookbookId: string;

  beforeEach(async () => {
    vi.mocked(share).mockClear();
    vi.mocked(useDockSuppressed).mockClear();
    await cleanupDatabase();
    const email = faker.internet.email();
    const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
    const user = await createUser(db, email, username, "testPassword123");
    testUserId = user.id;

    // Create another user for permission tests
    const otherEmail = faker.internet.email();
    const otherUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
    const otherUser = await createUser(db, otherEmail, otherUsername, "testPassword123");
    otherUserId = otherUser.id;

    const cookbook = await db.cookbook.create({
      data: {
        title: "Test Cookbook " + faker.string.alphanumeric(6),
        authorId: testUserId,
      },
    });
    cookbookId = cookbook.id;
  });

  afterEach(async () => {
    cleanup();
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${CUTOVER_TRIGGER_NAME}"`);
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("should return public cookbook data when not logged in", async () => {
      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.cookbook).toBeDefined();
      expect(result.cookbook.id).toBe(cookbookId);
      expect(result.isOwner).toBe(false);
      expect(result.availableRecipes).toEqual([]);
      // No recipe photo to show, so link previews get Spoonjoy's PNG card, not the SVG /og/ card.
      expect(result.ogImageUrl).toBe("http://localhost:3000/og/spoonjoy-home.png");
    });

    it("should return cookbook data when logged in as owner", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.cookbook).toBeDefined();
      expect(result.cookbook.id).toBe(cookbookId);
      expect(result.isOwner).toBe(true);
    });

    it("should not return soft-deleted recipes saved in the cookbook", async () => {
      const activeRecipe = await db.recipe.create({
        data: {
          title: "Active Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const deletedRecipe = await db.recipe.create({
        data: {
          title: "Deleted Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
          deletedAt: new Date(),
        },
      });
      await db.recipeInCookbook.createMany({
        data: [
          { cookbookId, recipeId: activeRecipe.id, addedById: testUserId },
          { cookbookId, recipeId: deletedRecipe.id, addedById: testUserId },
        ],
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];
      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, {
        headers: { Cookie: cookieValue },
      });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.cookbook.recipes.map((item: { recipe: { id: string } }) => item.recipe.id)).toEqual([activeRecipe.id]);
    });

    it("should return isOwner false when logged in as non-owner", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", otherUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.cookbook).toBeDefined();
      expect(result.isOwner).toBe(false);
    });

    it("should throw 404 for non-existent cookbook", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/cookbooks/nonexistent-id", { headers });

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: { id: "nonexistent-id" },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });
  });

  describe("action", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should redirect when not logged in", async () => {
      const request = await createFormRequest({ intent: "delete" });

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: cookbookId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should throw 403 when non-owner tries to modify", async () => {
      const request = await createFormRequest({ intent: "delete" }, otherUserId);

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: cookbookId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(403);
        return true;
      });
    });

    it("should update title successfully", async () => {
      const newTitle = "Updated Cookbook Title " + faker.string.alphanumeric(6);
      const request = await createFormRequest(
        { intent: "updateTitle", title: newTitle },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data).toEqual({ success: true, intent: "updateTitle" });

      // Verify title was updated
      const cookbook = await db.cookbook.findUnique({ where: { id: cookbookId } });
      expect(cookbook?.title).toBe(newTitle);
    });

    it("should return error for empty title", async () => {
      const request = await createFormRequest(
        { intent: "updateTitle", title: "" },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data).toEqual({ error: "Title is required", intent: "updateTitle" });
    });

    it("should return error when updating to duplicate title", async () => {
      // Create another cookbook with a known title
      const existingTitle = "Existing Cookbook " + faker.string.alphanumeric(6);
      await db.cookbook.create({
        data: {
          title: existingTitle,
          authorId: testUserId,
        },
      });

      // Try to update the test cookbook to have the same title
      const request = await createFormRequest(
        { intent: "updateTitle", title: existingTitle },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data).toEqual({ error: "You already have a cookbook with this title", intent: "updateTitle" });
    });

    it("should delete cookbook and redirect", async () => {
      const existingCookbook = await db.cookbook.findUniqueOrThrow({ where: { id: cookbookId } });
      const request = await createFormRequest({ intent: "delete" }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/cookbooks");

      // Verify cookbook was deleted
      const cookbook = await db.cookbook.findUnique({ where: { id: cookbookId } });
      expect(cookbook).toBeNull();
      await expect(db.nativeSyncTombstone.findUnique({
        where: {
          accountId_resourceType_resourceId: {
            accountId: testUserId,
            resourceType: "cookbook",
            resourceId: cookbookId,
          },
        },
      })).resolves.toEqual(expect.objectContaining({
        title: existingCookbook.title,
        deletedAt: expect.any(Date),
        updatedAt: expect.any(Date),
      }));
    });

    it("maps a cutover trigger during cookbook deletion and rolls back the tombstone and delete", async () => {
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      const baseline = await db.cookbook.findUniqueOrThrow({
        where: { id: cookbookId },
        select: { title: true, updatedAt: true },
      });
      await installCookbookAbortTrigger("DELETE");
      const request = await createFormRequest({ intent: "delete" }, testUserId);

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.cookbook.findUnique({
          where: { id: cookbookId },
          select: { title: true, updatedAt: true },
        }),
      ).resolves.toEqual(baseline);
      await expect(
        db.nativeSyncTombstone.findUnique({
          where: {
            accountId_resourceType_resourceId: {
              accountId: testUserId,
              resourceType: "cookbook",
              resourceId: cookbookId,
            },
          },
        }),
      ).resolves.toBeNull();
    });

    it("rethrows an unrelated failure during cookbook deletion", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Ordinary Delete Failure Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      await db.recipeInCookbook.create({
        data: { cookbookId, recipeId: recipe.id, addedById: testUserId },
      });
      await installCookbookAbortTrigger("DELETE", "ordinary_cookbook_delete_failure");

      await expect(action({
        request: await createFormRequest({ intent: "delete" }, testUserId),
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any)).rejects.toMatchObject({ code: "P2003" });
    });

    it("should add recipe to cookbook", async () => {
      // Create a recipe to add
      const recipe = await db.recipe.create({
        data: {
          title: "Test Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: new Date("2000-01-01T00:00:00.000Z") },
      });

      const request = await createFormRequest(
        { intent: "addRecipe", recipeId: recipe.id },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);

      // Verify recipe was added
      const recipeInCookbook = await db.recipeInCookbook.findFirst({
        where: { cookbookId, recipeId: recipe.id },
      });
      expect(recipeInCookbook).not.toBeNull();
      const touchedCookbook = await db.cookbook.findUnique({ where: { id: cookbookId }, select: { updatedAt: true } });
      expect(touchedCookbook!.updatedAt.getTime()).toBeGreaterThan(new Date("2000-01-01T00:00:00.000Z").getTime());
    });

    it("maps a cutover trigger while adding a recipe and rolls back membership and cookbook touch", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Cutover Add Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      await installCookbookAbortTrigger("INSERT");
      const request = await createFormRequest(
        { intent: "addRecipe", recipeId: recipe.id },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.recipeInCookbook.count({ where: { cookbookId, recipeId: recipe.id } }),
      ).resolves.toBe(0);
      await expect(
        db.cookbook.findUniqueOrThrow({ where: { id: cookbookId }, select: { updatedAt: true } }),
      ).resolves.toEqual({ updatedAt: baselineUpdatedAt });
    });

    it("answers another cook's private recipe as not found and adds nothing", async () => {
      const other = await db.user.create({ data: { email: `private_${faker.string.alphanumeric(6)}@example.com`, username: `private_${faker.string.alphanumeric(6)}` } });
      const recipe = await db.recipe.create({ data: { title: "Private Add Recipe", chefId: other.id, visibility: "private" } });
      const result = await action({
        request: await createFormRequest({ intent: "addRecipe", recipeId: recipe.id }, testUserId),
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as unknown as Parameters<typeof action>[0]).catch((error: unknown) => error);
      expect(result).toBeInstanceOf(Response);
      expect((result as Response).status).toBe(404);
      await expect(db.recipeInCookbook.count({ where: { cookbookId, recipeId: recipe.id } })).resolves.toBe(0);
    });

    it("should reject direct attempts to add a soft-deleted recipe", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Deleted Add Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
          deletedAt: new Date(),
        },
      });

      const request = await createFormRequest(
        { intent: "addRecipe", recipeId: recipe.id },
        testUserId
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: cookbookId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
      await expect(db.recipeInCookbook.count({ where: { cookbookId, recipeId: recipe.id } })).resolves.toBe(0);
    });

    it("should remove recipe from cookbook", async () => {
      // Create a recipe and add it to cookbook
      const recipe = await db.recipe.create({
        data: {
          title: "Test Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      const recipeInCookbook = await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: new Date("2000-01-01T00:00:00.000Z") },
      });

      const request = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: recipeInCookbook.id },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);

      // Verify recipe was removed
      const removed = await db.recipeInCookbook.findUnique({
        where: { id: recipeInCookbook.id },
      });
      expect(removed).toBeNull();
      const touchedCookbook = await db.cookbook.findUnique({ where: { id: cookbookId }, select: { updatedAt: true } });
      expect(touchedCookbook!.updatedAt.getTime()).toBeGreaterThan(new Date("2000-01-01T00:00:00.000Z").getTime());
    });

    it("maps a cutover trigger while removing a recipe and rolls back membership and cookbook touch", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Cutover Remove Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const membership = await db.recipeInCookbook.create({
        data: { cookbookId, recipeId: recipe.id, addedById: testUserId },
      });
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      await installCookbookAbortTrigger("DELETE");
      const request = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: membership.id },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.recipeInCookbook.findUnique({ where: { id: membership.id } }),
      ).resolves.toEqual(membership);
      await expect(
        db.cookbook.findUniqueOrThrow({ where: { id: cookbookId }, select: { updatedAt: true } }),
      ).resolves.toEqual({ updatedAt: baselineUpdatedAt });
    });

    it("rethrows an unrelated failure while removing a recipe", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Ordinary Remove Failure Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const membership = await db.recipeInCookbook.create({
        data: { cookbookId, recipeId: recipe.id, addedById: testUserId },
      });
      await installCookbookAbortTrigger("DELETE", "ordinary_cookbook_remove_failure");

      await expect(action({
        request: await createFormRequest(
          { intent: "removeRecipe", recipeInCookbookId: membership.id },
          testUserId,
        ),
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any)).rejects.toMatchObject({ code: "P2003" });
    });

    it("leaves an unrelated SQLite membership failure unmapped", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Ordinary Failure Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      await installCookbookAbortTrigger("INSERT", "ordinary_membership_failure");
      const request = await createFormRequest(
        { intent: "addRecipe", recipeId: recipe.id },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: cookbookId },
        } as any),
      ).rejects.toSatisfy((error: unknown) => {
        expect(error).not.toBeInstanceOf(Response);
        expect(error).toMatchObject({ code: "P2003" });
        expect(String(error)).toContain("Foreign key constraint violated");
        return true;
      });
      await expect(
        db.recipeInCookbook.count({ where: { cookbookId, recipeId: recipe.id } }),
      ).resolves.toBe(0);
      await expect(
        db.cookbook.findUniqueOrThrow({ where: { id: cookbookId }, select: { updatedAt: true } }),
      ).resolves.toEqual({ updatedAt: baselineUpdatedAt });
    });

    it("should throw 404 for non-existent cookbook in action", async () => {
      const request = await createFormRequest(
        { intent: "delete" },
        testUserId
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: "nonexistent-cookbook-id" },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("should return success when adding duplicate recipe to cookbook", async () => {
      // Create a recipe and add it to cookbook
      const recipe = await db.recipe.create({
        data: {
          title: "Test Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });

      // Try to add same recipe again
      const request = await createFormRequest(
        { intent: "addRecipe", recipeId: recipe.id },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(200);
      expect(data.success).toBe(true);
      await expect(db.recipeInCookbook.count({ where: { cookbookId, recipeId: recipe.id } })).resolves.toBe(1);
    });

    it("should do nothing when addRecipe without recipeId", async () => {
      const request = await createFormRequest(
        { intent: "addRecipe" },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(response).toBeNull();
    });

    it("should do nothing when removeRecipe without recipeInCookbookId", async () => {
      const request = await createFormRequest(
        { intent: "removeRecipe" },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(response).toBeNull();
    });

    it("should treat repeated removeRecipe submissions as idempotent", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Repeat Remove Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const recipeInCookbook = await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });

      const firstRequest = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: recipeInCookbook.id },
        testUserId
      );
      const secondRequest = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: recipeInCookbook.id },
        testUserId
      );

      const firstResponse = await action({
        request: firstRequest,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);
      const secondResponse = await action({
        request: secondRequest,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(extractResponseData(firstResponse).data.success).toBe(true);
      expect(extractResponseData(secondResponse).data.success).toBe(true);
      await expect(db.recipeInCookbook.findUnique({ where: { id: recipeInCookbook.id } })).resolves.toBeNull();
    });

    it("should not remove a relation that belongs to another user's cookbook", async () => {
      const otherCookbook = await db.cookbook.create({
        data: {
          title: "Other User Cookbook " + faker.string.alphanumeric(6),
          authorId: otherUserId,
        },
      });
      const otherRecipe = await db.recipe.create({
        data: {
          title: "Other User Recipe " + faker.string.alphanumeric(6),
          chefId: otherUserId,
        },
      });
      const otherRelation = await db.recipeInCookbook.create({
        data: {
          cookbookId: otherCookbook.id,
          recipeId: otherRecipe.id,
          addedById: otherUserId,
        },
      });

      const request = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: otherRelation.id },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);
      await expect(db.recipeInCookbook.findUnique({ where: { id: otherRelation.id } })).resolves.not.toBeNull();
    });

    it("should not remove a relation from a different cookbook owned by the same user", async () => {
      const secondCookbook = await db.cookbook.create({
        data: {
          title: "Second Cookbook " + faker.string.alphanumeric(6),
          authorId: testUserId,
        },
      });
      const recipe = await db.recipe.create({
        data: {
          title: "Second Cookbook Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const otherRelation = await db.recipeInCookbook.create({
        data: {
          cookbookId: secondCookbook.id,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });

      const request = await createFormRequest(
        { intent: "removeRecipe", recipeInCookbookId: otherRelation.id },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);
      await expect(db.recipeInCookbook.findUnique({ where: { id: otherRelation.id } })).resolves.not.toBeNull();
    });

    it("should return null for unknown intent", async () => {
      const request = await createFormRequest(
        { intent: "unknownIntent" },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(response).toBeNull();
    });

    it("should return error for whitespace-only title", async () => {
      const request = await createFormRequest(
        { intent: "updateTitle", title: "   " },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.error).toBe("Title is required");
    });

    it("should re-throw non-P2002 errors when updating title", async () => {
      // Mock db.cookbook.update to throw a non-P2002 error
      const originalUpdate = db.cookbook.update;
      db.cookbook.update = vi.fn().mockRejectedValue({ code: "OTHER_ERROR", message: "Database error" });

      try {
        const request = await createFormRequest(
          { intent: "updateTitle", title: "New Title" },
          testUserId
        );

        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: { id: cookbookId },
          } as any)
        ).rejects.toMatchObject({ code: "OTHER_ERROR" });
      } finally {
        db.cookbook.update = originalUpdate;
      }
    });

    it("should re-throw non-P2002 errors when adding recipe", async () => {
      // Create a recipe to add
      const recipe = await db.recipe.create({
        data: {
          title: "Test Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      // Mock the transactional membership write to throw a non-P2002 error.
      const originalTransaction = db.$transaction;
      db.$transaction = vi.fn().mockRejectedValue({ code: "OTHER_ERROR", message: "Database error" }) as unknown as typeof db.$transaction;

      try {
        const request = await createFormRequest(
          { intent: "addRecipe", recipeId: recipe.id },
          testUserId
        );

        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: { id: cookbookId },
          } as any)
        ).rejects.toMatchObject({ code: "OTHER_ERROR" });
      } finally {
        db.$transaction = originalTransaction;
      }
    });
  });

  describe("loader - availableRecipes", () => {
    it("should return available recipes when owner has recipes not in cookbook", async () => {
      // Create a recipe not in the cookbook
      const recipe = await db.recipe.create({
        data: {
          title: "Available Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.availableRecipes).toHaveLength(1);
      expect(result.availableRecipes[0].id).toBe(recipe.id);
    });

    it("should not include deleted recipes in available recipes", async () => {
      // Create a soft-deleted recipe
      await db.recipe.create({
        data: {
          title: "Deleted Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
          deletedAt: new Date(),
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.availableRecipes).toHaveLength(0);
    });

    it("should not include recipes already in cookbook", async () => {
      // Create a recipe and add it to cookbook
      const recipe = await db.recipe.create({
        data: {
          title: "In Cookbook Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.availableRecipes).toHaveLength(0);
    });

    it("should return empty availableRecipes for non-owner", async () => {
      await db.recipe.create({
        data: {
          title: "Owner Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", otherUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.isOwner).toBe(false);
      expect(result.availableRecipes).toHaveLength(0);
    });

    it("should include cookbook recipes in response", async () => {
      // Create a recipe and add it to cookbook
      const recipe = await db.recipe.create({
        data: {
          title: "Cookbook Recipe " + faker.string.alphanumeric(6),
          description: "Test description",
          chefId: testUserId,
        },
      });

      await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.cookbook.recipes).toHaveLength(1);
      expect(result.cookbook.recipes[0].recipe.id).toBe(recipe.id);
      expect(result.cookbook.recipes[0].recipe.title).toBe(recipe.title);
    });

    it("should include cover image urls for cookbook art and OG metadata", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Covered Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const noCoverRecipe = await db.recipe.create({
        data: {
          title: "No Cover Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/covered.jpg",
          stylizedImageUrl: "/photos/covered-editorial.jpg",
          sourceType: "chef-upload",
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/newer-covered.jpg",
          sourceType: "spoon",
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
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
      await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: recipe.id,
          addedById: testUserId,
        },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId,
          recipeId: noCoverRecipe.id,
          addedById: testUserId,
        },
      });

      const request = new UndiciRequest(`http://localhost:3000/cookbooks/${cookbookId}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: cookbookId },
      } as any);

      expect(result.coverImageUrls).toContain("/photos/covered-editorial.jpg");
      expect(result.coverImageUrls).toContain(null);
      expect(result.cookbook.recipes[0].recipe.coverProvenanceLabel).toBe("Editorial photo");
      expect(result.canonicalUrl).toBe(`http://localhost:3000/cookbooks/${cookbookId}`);
      expect(result.ogImageUrl).toBe("http://localhost:3000/photos/covered-editorial.jpg");
    });
  });

  describe("meta", () => {
    it("returns cookbook share metadata with a recipe photo link previews can show", () => {
      expect(
        meta({
          data: {
            cookbook: {
              title: "Weeknight Book",
              author: { username: "ari" },
              recipes: [{ id: "join-1", recipe: { id: "soup", title: "Soup", coverImageUrl: "/photos/soup.jpg" } }],
            },
            canonicalUrl: "https://spoonjoy.app/cookbooks/cb-1",
            ogImageUrl: "https://spoonjoy.app/photos/covered-editorial.jpg",
          },
        } as any),
      ).toEqual([
        { title: "Weeknight Book - Spoonjoy" },
        { name: "description", content: "Weeknight Book: 1 recipe gathered by ari on Spoonjoy." },
        { property: "og:site_name", content: "Spoonjoy" },
        { property: "og:type", content: "article" },
        { property: "og:title", content: "Weeknight Book" },
        { property: "og:description", content: "Weeknight Book: 1 recipe gathered by ari on Spoonjoy." },
        { property: "og:url", content: "https://spoonjoy.app/cookbooks/cb-1" },
        { property: "og:image", content: "https://spoonjoy.app/photos/covered-editorial.jpg" },
        { name: "twitter:image", content: "https://spoonjoy.app/photos/covered-editorial.jpg" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Weeknight Book" },
        { name: "twitter:description", content: "Weeknight Book: 1 recipe gathered by ari on Spoonjoy." },
        { tagName: "link", rel: "canonical", href: "https://spoonjoy.app/cookbooks/cb-1" },
        {
          "script:ld+json": expect.objectContaining({
            "@type": "ItemList",
            itemListElement: [{ "@type": "ListItem", position: 1, name: "Soup", url: "https://spoonjoy.app/recipes/soup", image: "https://spoonjoy.app/photos/soup.jpg" }],
          }),
        },
      ]);
    });

    it("uses plural recipe copy in cookbook share metadata", () => {
      expect(
        meta({
          data: {
            cookbook: {
              title: "Dinner Book",
              author: { username: "ari" },
              recipes: ["soup", "beans"].map((id) => ({ id, recipe: { id, title: id, coverImageUrl: null } })),
            },
            canonicalUrl: "https://spoonjoy.app/cookbooks/cb-2",
            ogImageUrl: "https://spoonjoy.app/og/cookbooks/cb-2.png",
          },
        } as any),
      ).toContainEqual({
        name: "description",
        content: "Dinner Book: 2 recipes gathered by ari on Spoonjoy.",
      });
    });

    it("returns fallback metadata before loader data is available", () => {
      expect(meta({ data: undefined } as any)).toEqual([
        { title: "Cookbook - Spoonjoy" },
        { name: "description", content: "Open this cookbook on Spoonjoy." },
      ]);
    });
  });

  describe("component", () => {
    async function openOwnerTools() {
      fireEvent.click(await screen.findByText("Owner tools"));
    }

    it("should render cookbook with no recipes (empty state) as owner", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "My Test Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        canonicalUrl: "https://spoonjoy.app/cookbooks/cookbook-1",
        ogImageUrl: "https://spoonjoy.app/og/cookbooks/cookbook-1.png",
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      expect(await screen.findByRole("heading", { name: "My Test Cookbook", level: 1 })).toBeInTheDocument();
      expect(screen.getByText(/By/)).toBeInTheDocument();
      expect(screen.getByText("testchef")).toBeInTheDocument();
      expect(screen.getAllByText("0 recipes").length).toBeGreaterThan(0);
      expect(screen.getByText("No recipes yet")).toBeInTheDocument();
      expect(screen.getByText("Add recipes to your cookbook using the owner tools below.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "← Back to cookbooks" })).toHaveAttribute("href", "/cookbooks");
      fireEvent.click(screen.getByRole("button", { name: "Share cookbook" }));
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith({
          title: "My Test Cookbook",
          text: "My Test Cookbook by testchef on Spoonjoy.",
          url: "https://spoonjoy.app/cookbooks/cookbook-1",
        });
      });
    });

    it("should render cookbook with no recipes (empty state) as non-owner", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Someone Elses Cookbook",
          author: { id: "user-2", username: "otherchef" },
          recipes: [],
        },
        isOwner: false,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      expect(await screen.findByRole("heading", { name: "Someone Elses Cookbook", level: 1 })).toBeInTheDocument();
      expect(screen.getByText("This cookbook is empty.")).toBeInTheDocument();
      // Non-owner should not see edit/delete buttons
      expect(screen.queryByText("Edit title")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete cookbook" })).not.toBeInTheDocument();
    });

    it("should render cookbook with recipes", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Recipe Collection",
          author: { id: "user-1", username: "testchef" },
          recipes: [
            {
              id: "ric-1",
              recipe: {
                id: "recipe-1",
                title: "Spaghetti",
                description: "Classic pasta",
                servings: "2",
                coverImageUrl: "https://example.com/spaghetti.jpg",
                coverProvenanceLabel: "Editorial photo",
                chef: { username: "testchef" },
              },
            },
            {
              id: "ric-2",
              recipe: {
                id: "recipe-2",
                title: "Salad",
                description: null,
                servings: "4 servings",
                coverImageUrl: null,
                chef: { username: "testchef" },
              },
            },
          ],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      expect(await screen.findByRole("heading", { name: "Recipe Collection", level: 1 })).toBeInTheDocument();
      expect(screen.getAllByText("2 recipes").length).toBeGreaterThan(0);
      expect(within(screen.getByLabelText("Recipe Collection cover photos")).getByText("Editorial photo")).toBeInTheDocument();
      // The cover art caption repeats the cookbook title visually (still present as text)
      // but must not add a second heading: the page's h1 already is this title, and a
      // duplicate/second heading there would appear before the "Contents" h2 and skip a
      // level (heading-order).
      expect(screen.getAllByText("Recipe Collection").length).toBeGreaterThan(1);
      expect(screen.getAllByRole("heading").map((heading) => heading.tagName)).toEqual(["H1", "H2"]);
      // Contents as the Apple app sets them: a section header, then numbered rows of tile, title
      // and servings; the row carries no description.
      const recipesSection = screen.getByRole("region", { name: "Contents" });
      expect(within(recipesSection).getByRole("heading", { level: 2, name: "Contents" })).toBeInTheDocument();
      expect(within(recipesSection).getByRole("list", { name: "Contents" }).tagName).toBe("OL");
      expect(within(recipesSection).getByText("Editorial photo")).toBeInTheDocument();
      expect(within(recipesSection).getByRole("link", { name: "Spaghetti" })).toHaveAttribute(
        "href",
        "/recipes/recipe-1"
      );
      expect(screen.queryByText("Classic pasta")).not.toBeInTheDocument();
      expect(screen.getByText("Serves 2")).toBeInTheDocument();
      expect(within(recipesSection).getByRole("link", { name: "Salad" })).toHaveAttribute(
        "href",
        "/recipes/recipe-2"
      );
      expect(screen.getByText("4 servings")).toBeInTheDocument();
      expect(screen.queryByText("Serves 4 servings")).not.toBeInTheDocument();
      // A recipe with no cover shows native's initial tile at the photo's size, not an icon.
      const placeholder = screen.getByTestId("cookbook-recipe-cover-placeholder-recipe-2");
      expect(placeholder).toHaveAttribute("data-ouro", "cover");
      expect(placeholder).toHaveAttribute("data-shape", "square");
      expect(placeholder).not.toHaveAttribute("role");
      expect(placeholder).toHaveTextContent(/^S$/);
      expect(placeholder.querySelector("svg")).toBeNull();
      // The tile is the media of Salad's row; test/ouro/ouro-parts-in-spoonjoy-theme.test.tsx measures it at 64px.
      expect(placeholder.closest('[data-ouro="item"]')).toContainElement(within(recipesSection).getByRole("link", { name: "Salad" }));
      expect(placeholder.parentElement?.className).not.toMatch(/\bborder\b|bg-muted/);
      expect(within(recipesSection).queryByText("COOK")).not.toBeInTheDocument();
      expect(within(recipesSection).queryByRole("button", { name: /^Remove .* from cookbook$/ })).not.toBeInTheDocument();
    });

    it("should render singular recipe count", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Single Recipe Book",
          author: { id: "user-1", username: "testchef" },
          recipes: [
            {
              id: "ric-1",
              recipe: {
                id: "recipe-1",
                title: "One Recipe",
                description: null,
                coverImageUrl: null,
                chef: { username: "testchef" },
              },
            },
          ],
        },
        isOwner: false,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      expect((await screen.findAllByText("1 recipe")).length).toBeGreaterThan(0);
    });

    it("should show add recipe form when owner has available recipes", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "My Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [
          { id: "recipe-1", title: "Available Recipe 1" },
          { id: "recipe-2", title: "Available Recipe 2" },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      expect(await screen.findByText("Add recipe to cookbook")).toBeInTheDocument();
      // The select is labelled, so assistive tech and journeys can find it by name.
      expect(screen.getByRole("combobox", { name: "Recipe" })).toBeInTheDocument();
      expect(screen.getByText("Select a recipe...")).toBeInTheDocument();
      expect(screen.getByText("Available Recipe 1")).toBeInTheDocument();
      expect(screen.getByText("Available Recipe 2")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add recipe" })).toBeInTheDocument();
    });

    it("should show owner controls (edit title, delete cookbook, remove recipe)", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Editable Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [
            {
              id: "ric-1",
              recipe: {
                id: "recipe-1",
                title: "Recipe in Book",
                description: null,
                coverImageUrl: null,
                chef: { username: "testchef" },
              },
            },
          ],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      const ownerToolsToggle = await screen.findByRole("button", { name: "Owner tools" });
      expect(ownerToolsToggle).toBeInTheDocument();
      expect(ownerToolsToggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("button", { name: "Edit title" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete cookbook" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Remove Recipe in Book from cookbook" })).not.toBeInTheDocument();

      await openOwnerTools();

      expect(screen.getByRole("button", { name: "Owner tools" })).toHaveAttribute("aria-expanded", "true");
      expect(await screen.findByRole("button", { name: "Edit title" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete cookbook" })).toBeInTheDocument();
      // Each row's button names its recipe, so rows are told apart by name.
      expect(screen.getByRole("button", { name: "Remove Recipe in Book from cookbook" })).toBeInTheDocument();
    });

    it("should show edit title form when clicking edit title button", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Original Title",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      const editButton = await screen.findByRole("button", { name: "Edit title" });
      fireEvent.click(editButton);

      // Now editing mode should show the labelled input and Save/Cancel buttons
      expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveValue("Original Title");
      expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    });

    it("should cancel edit title and return to view mode", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Original Title",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      // Enter edit mode
      const editButton = await screen.findByRole("button", { name: "Edit title" });
      fireEvent.click(editButton);

      // Cancel edit
      const cancelButton = screen.getByRole("button", { name: "Cancel" });
      fireEvent.click(cancelButton);

      // Should be back to view mode
      expect(screen.getByRole("button", { name: "Edit title" })).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    });

    it("should not show edit title form when not editing as owner", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "My Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      // Should show title as heading, not in input
      expect(await screen.findByRole("heading", { name: "My Cookbook", level: 1 })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit title" })).not.toBeInTheDocument();
    });

    it("should open delete cookbook dialog and allow confirmation", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Delete Me",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const submittedIntents: Array<string | null> = [];
      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
          action: async ({ request }) => {
            const formData = await request.formData();
            submittedIntents.push(formData.get("intent")?.toString() ?? null);
            return redirect("/cookbooks");
          },
        },
        {
          path: "/cookbooks",
          Component: () => <div>Cookbooks List</div>,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      // Click delete button
      const deleteButton = await screen.findByRole("button", { name: "Delete cookbook" });
      fireEvent.click(deleteButton);

      // Dialog should be open
      expect(await screen.findByText("Delete this cookbook?")).toBeInTheDocument();
      expect(screen.getByText(/This will permanently delete/)).toBeInTheDocument();

      // Confirming submits through the router, which follows the action's redirect to the list.
      const confirmButton = screen.getByRole("button", { name: "Delete it" });
      fireEvent.click(confirmButton);

      expect(await screen.findByText("Cookbooks List")).toBeInTheDocument();
      expect(submittedIntents).toEqual(["delete"]);
      expect(screen.queryByText("Delete this cookbook?")).not.toBeInTheDocument();
    });

    it("should close delete dialog when clicking cancel", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "Keep Me",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      // Click delete button
      const deleteButton = await screen.findByRole("button", { name: "Delete cookbook" });
      fireEvent.click(deleteButton);

      // Click cancel
      const cancelButton = screen.getByRole("button", { name: "Keep it" });
      fireEvent.click(cancelButton);

      // Dialog should close (may need to wait for animation)
      await waitFor(() => {
        expect(screen.queryByText("Delete this cookbook?")).not.toBeInTheDocument();
      });
    });

    it("should open remove recipe dialog and allow confirmation", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "My Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [
            {
              id: "ric-1",
              recipe: {
                id: "recipe-1",
                title: "Recipe to Remove",
                description: null,
                coverImageUrl: null,
                chef: { username: "testchef" },
              },
            },
          ],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
          action: () => ({ success: true }),
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      // Click remove button
      const removeButton = await screen.findByRole("button", { name: "Remove Recipe to Remove from cookbook" });
      fireEvent.click(removeButton);

      // Dialog should be open
      expect(await screen.findByText("Remove from cookbook?")).toBeInTheDocument();

      // Click confirm button
      const confirmButton = screen.getByRole("button", { name: "Remove it" });
      fireEvent.click(confirmButton);

      // Dialog should close after submission (may need to wait for animation)
      await waitFor(() => {
        expect(screen.queryByText("Remove from cookbook?")).not.toBeInTheDocument();
      });
    });

    it("should close remove recipe dialog when clicking cancel", async () => {
      const mockData = {
        cookbook: {
          id: "cookbook-1",
          title: "My Cookbook",
          author: { id: "user-1", username: "testchef" },
          recipes: [
            {
              id: "ric-1",
              recipe: {
                id: "recipe-1",
                title: "Recipe to Keep",
                description: null,
                coverImageUrl: null,
                chef: { username: "testchef" },
              },
            },
          ],
        },
        isOwner: true,
        availableRecipes: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/cookbooks/:id",
          Component: CookbookDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/cookbooks/cookbook-1"]} />);

      await openOwnerTools();

      // Click remove button
      const removeButton = await screen.findByRole("button", { name: "Remove Recipe to Keep from cookbook" });
      fireEvent.click(removeButton);

      // Click cancel
      const cancelButton = screen.getByRole("button", { name: "Keep it" });
      fireEvent.click(cancelButton);

      // Dialog should close (may need to wait for animation)
      await waitFor(() => {
        expect(screen.queryByText("Remove from cookbook?")).not.toBeInTheDocument();
      });
    });

    describe("renaming", () => {
      const renameData = {
        cookbook: {
          id: "cookbook-1",
          title: "Original Title",
          author: { id: "user-1", username: "testchef" },
          recipes: [],
        },
        isOwner: true,
        availableRecipes: [],
      };

      function renderRenameStub(action: (args: { request: Request }) => unknown) {
        const Stub = createTestRoutesStub([
          {
            path: "/cookbooks/:id",
            Component: CookbookDetail,
            loader: () => renameData,
            action: action as never,
          },
        ]);

        render(
          <>
            <Stub initialEntries={["/cookbooks/cookbook-1"]} />
          <Toaster /></>,
        );
      }

      async function openTitleEditor() {
        await openOwnerTools();
        fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
        return screen.getByRole("textbox", { name: "Cookbook title" });
      }

      it("hides the dock only while the title editor is open", async () => {
        renderRenameStub(() => null);

        await screen.findByRole("heading", { name: "Original Title", level: 1 });
        expect(useDockSuppressed).toHaveBeenLastCalledWith(false);

        await openTitleEditor();
        expect(useDockSuppressed).toHaveBeenLastCalledWith(true);

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(useDockSuppressed).toHaveBeenLastCalledWith(false);
      });

      it("closes the editor and confirms after a successful rename (R-M3-3)", async () => {
        const submitted: Array<string | null> = [];
        renderRenameStub(async ({ request }) => {
          const formData = await request.formData();
          submitted.push(formData.get("title")?.toString() ?? null);
          return { success: true, intent: "updateTitle" };
        });

        const input = await openTitleEditor();
        fireEvent.change(input, { target: { value: "Renamed Title" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        expect(await screen.findByRole("dialog", { name: "Cookbook renamed." })).toHaveTextContent("Cookbook renamed.");
        expect(screen.queryByRole("textbox", { name: "Cookbook title" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Edit title" })).toBeInTheDocument();
        expect(submitted).toEqual(["Renamed Title"]);
        expect(useDockSuppressed).toHaveBeenLastCalledWith(false);
      });

      it("shows a failed rename's error and keeps the editor open, then clears it when reopened", async () => {
        renderRenameStub(() =>
          routerData({ error: "You already have a cookbook with this title", intent: "updateTitle" }, { status: 400 }),
        );

        const input = await openTitleEditor();
        fireEvent.change(input, { target: { value: "Taken Title" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        // The message shows under the title field, which is marked invalid and described by it.
        expect(await screen.findByText("You already have a cookbook with this title")).toBeInTheDocument();
        const rejected = screen.getByRole("textbox", { name: "Cookbook title" });
        expect(rejected).toHaveAttribute("aria-invalid", "true");
        expect(rejected).toHaveAccessibleDescription("You already have a cookbook with this title");
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("dialog")).not.toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("alertdialog")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByText("You already have a cookbook with this title")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
        expect(screen.getByRole("textbox", { name: "Cookbook title" })).not.toHaveAttribute("aria-invalid", "true");
        expect(screen.queryByText("You already have a cookbook with this title")).not.toBeInTheDocument();
      });

      it("shows the error again when a second rename is refused for the same reason", async () => {
        let attempts = 0;
        renderRenameStub(() => {
          attempts += 1;
          return routerData({ error: "You already have a cookbook with this title", intent: "updateTitle" }, { status: 400 });
        });

        const input = await openTitleEditor();
        fireEvent.change(input, { target: { value: "Taken Title" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(await screen.findByText("You already have a cookbook with this title")).toBeInTheDocument();

        // Changing the field drops its message; the next refusal must bring it back.
        fireEvent.change(input, { target: { value: "Another Taken Title" } });
        await waitFor(() => {
          expect(screen.queryByText("You already have a cookbook with this title")).not.toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        await waitFor(() => expect(attempts).toBe(2));
        expect(await screen.findByText("You already have a cookbook with this title")).toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveAttribute("aria-invalid", "true");
      });

      it("keeps the editor open with the new title when the database was briefly unavailable", async () => {
        renderRenameStub(() =>
          routerData(
            { intent: "updateTitle", error: "Spoonjoy's database is busy and didn't save that. Try again in a moment.", errorCode: "temporarily_unavailable", retryable: true },
            { status: 503 },
          ),
        );

        const input = await openTitleEditor();
        fireEvent.change(input, { target: { value: "Renamed Title" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        await waitFor(() => expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveAccessibleDescription(/Spoonjoy's database is busy and didn't save that\./));
        expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveValue("Renamed Title");
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("dialog")).not.toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("alertdialog")).not.toBeInTheDocument();
      });

      // Journeys run 39838941793: the second Save's request got no answer (WebKit's TLS handshake
      // to the server was reset), and the whole page became the root error boundary, so the title
      // field and what the cook typed were gone.
      describe("when a submission gets no answer", () => {
        const noAnswer = () => new TypeError("Peer failed to perform TLS handshake: Error receiving data: Connection reset by peer");

        // serverAction as React Router runs it: it reads the submission's request body (single
        // fetch's createRequestInit), so a second call on the same request finds the body used.
        // `respond` sees each body that was sent and answers or loses it.
        function renderWithClientAction(respond: (body: string) => Promise<unknown>, availableRecipes: { id: string; title: string }[] = []) {
          let loads = 0;
          const sent: string[] = [];
          const Stub = createTestRoutesStub([
            {
              path: "/cookbooks/:id",
              Component: CookbookDetail,
              loader: () => {
                loads += 1;
                return { ...renameData, availableRecipes };
              },
              action: ((args: { request: Request; params: Record<string, string> }) =>
                clientAction({
                  ...args,
                  serverAction: async () => {
                    const body = await args.request.text();
                    sent.push(body);
                    return respond(body);
                  },
                } as never)) as never,
              shouldRevalidate: shouldRevalidate as never,
            },
          ]);
          render(
            <>
              <Stub initialEntries={["/cookbooks/cookbook-1"]} />
              <Toaster />
            </>,
          );
          return { loads: () => loads, sent };
        }

        // It outlives the page, and so the test.
        afterEach(() => { act(clearLostRequest); });

        // The message that stays until the next send, and that confirm boxes and buttons are kept clear of (pressed-controls.ts).
        const lastingMessage = () => document.querySelector('[data-ouro-toast-id="lost-request"]');

        it("sends the same rename once more, as a new request, and closes the editor when that one is answered", async () => {
          const respond = vi.fn()
            .mockRejectedValueOnce(noAnswer())
            .mockResolvedValueOnce({ success: true, intent: "updateTitle" });
          const { sent } = renderWithClientAction(respond);

          const input = await openTitleEditor();
          fireEvent.change(input, { target: { value: "Renamed Title" } });
          fireEvent.click(screen.getByRole("button", { name: "Save" }));

          expect(await screen.findByRole("dialog", { name: "Cookbook renamed." })).toBeInTheDocument();
          // Byte for byte the same body, so the journeys' console gate pairs the two requests.
          expect(sent).toEqual(["intent=updateTitle&title=Renamed+Title", "intent=updateTitle&title=Renamed+Title"]);
          expect(screen.queryByRole("heading", { name: "That's on our side." })).not.toBeInTheDocument();
          expect(screen.queryByText(/No answer from Spoonjoy/)).not.toBeInTheDocument();
        });

        it("keeps the editor open, with what the cook typed and the field described by the reason, when no try is answered", async () => {
          const respond = vi.fn().mockRejectedValue(noAnswer());
          const { loads, sent } = renderWithClientAction(respond);

          const input = await openTitleEditor();
          const loadsBeforeSave = loads();
          fireEvent.change(input, { target: { value: "Renamed Title" } });
          fireEvent.click(screen.getByRole("button", { name: "Save" }));

          const reason = "No answer from Spoonjoy: the connection dropped before a response came back. Check your connection and try again.";
          expect(await screen.findByText(reason)).toBeInTheDocument();
          const field = screen.getByRole("textbox", { name: "Cookbook title" });
          expect(field).toHaveValue("Renamed Title");
          expect(field).toHaveAttribute("aria-invalid", "true");
          expect(field).toHaveAccessibleDescription(reason);
          expect(sent).toHaveLength(2);
          // Reloading the page's data would fail the same way, so it is not reloaded.
          expect(loads()).toBe(loadsBeforeSave);
        });

        it("sends a later Save again after one that was lost twice", async () => {
          const respond = vi.fn()
            .mockRejectedValueOnce(noAnswer())
            .mockRejectedValueOnce(noAnswer())
            .mockRejectedValueOnce(noAnswer())
            .mockResolvedValueOnce({ success: true, intent: "updateTitle" });
          const { sent } = renderWithClientAction(respond);

          const input = await openTitleEditor();
          fireEvent.change(input, { target: { value: "Renamed Title" } });
          fireEvent.click(screen.getByRole("button", { name: "Save" }));
          await waitFor(() => expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveAccessibleDescription(/No answer from Spoonjoy/));

          fireEvent.click(screen.getByRole("button", { name: "Save" }));
          expect(await screen.findByRole("dialog", { name: "Cookbook renamed." })).toBeInTheDocument();
          expect(sent).toHaveLength(4);
        });

        // Pins IDEMPOTENT_INTENTS: adding a recipe that is already in the cookbook keeps one copy,
        // so it is offered for sending again, as is a rename.
        it.each([
          ["addRecipe", { intent: "addRecipe", recipeId: "recipe-1" }],
          ["updateTitle", { intent: "updateTitle", title: "Renamed" }],
        ])("answers a lost %s with %j to send again", async (intent, resend) => {
          const body = new URLSearchParams({ intent, ...(intent === "addRecipe" ? { recipeId: "recipe-1" } : {}), ...(intent === "updateTitle" ? { title: "Renamed" } : {}) });
          const request = new Request("https://spoonjoy.test/cookbooks/cookbook-1", { method: "POST", body });
          const serverAction = vi.fn().mockRejectedValue(noAnswer());
          await expect(clientAction({ request, params: { id: "cookbook-1" }, serverAction } as never)).resolves.toEqual({
            intent,
            error: "No answer from Spoonjoy: the connection dropped before a response came back. Check your connection and try again.",
            errorCode: "network_failure",
            retryable: true,
            resend,
            pressed: [],
          });
          expect(serverAction).toHaveBeenCalledTimes(1);
        });

        it.each([["removeRecipe"], ["delete"], [undefined]])("offers nothing to send again for a lost %s", async (intent) => {
          const serverAction = vi.fn().mockRejectedValue(noAnswer());
          const request = new Request("https://spoonjoy.test/cookbooks/cookbook-1", { method: "POST", body: new URLSearchParams(intent ? { intent } : {}) });
          render(<Toaster />);
          const answer = await act(() => clientAction({ request, params: { id: "cookbook-1" }, serverAction } as never));
          expect(extractResponseData(answer)).toEqual({ data: null, status: 503 });
          expect(serverAction).toHaveBeenCalledTimes(1);
        });

        it("says an add got no answer once its second try is lost too", async () => {
          const respond = vi.fn().mockRejectedValue(noAnswer());
          const { sent } = renderWithClientAction(respond, [{ id: "recipe-1", title: "Lemon rice" }]);

          await openOwnerTools();
          fireEvent.change(await screen.findByRole("combobox", { name: "Recipe" }), { target: { value: "recipe-1" } });
          fireEvent.click(screen.getByRole("button", { name: "Add recipe" }));

          await waitFor(() => expect(lastingMessage()).toHaveTextContent("No answer from Spoonjoy"));
          expect(sent).toEqual(["intent=addRecipe&recipeId=recipe-1", "intent=addRecipe&recipeId=recipe-1"]);
        });

        const available = [{ id: "recipe-1", title: "Lemon rice" }];

        async function pressAdd() {
          await openOwnerTools();
          fireEvent.change(await screen.findByRole("combobox", { name: "Recipe" }), { target: { value: "recipe-1" } });
          fireEvent.click(screen.getByRole("button", { name: "Add recipe" }));
        }

        it("keeps Add recipe clear of the message, whatever is pressed while it is sent again", async () => {
          const watched: (string | null)[] = [];
          vi.stubGlobal("IntersectionObserver", class {
            observe(control: Element) { watched.push(control.textContent); }
            disconnect() {}
          });
          const stopWatching = watchPressedControls();
          onTestFinished(() => {
            stopWatching();
            vi.unstubAllGlobals();
          });
          let drop = () => {};
          const respond = vi.fn()
            .mockRejectedValueOnce(noAnswer())
            .mockImplementationOnce(() => new Promise((_, reject) => { drop = () => reject(noAnswer()); }));
          renderWithClientAction(respond, available);
          await pressAdd();
          await waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
          fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
          await act(async () => drop());
          await waitFor(() => expect(lastingMessage()).toBeInTheDocument());
          expect(new Set(watched)).toEqual(new Set(["Add recipe"]));
        });

        it.each([
          ["Add recipe is pressed again", "intent=addRecipe&recipeId=recipe-1", () => fireEvent.click(screen.getByRole("button", { name: "Add recipe" }))],
          ["the cookbook is deleted", "intent=delete", async () => {
            fireEvent.click(screen.getByRole("button", { name: "Delete cookbook" }));
            fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));
          }],
        ])("doesn't say an add got no answer once %s before it is sent again", async (_, body, press) => {
          // The wait before the resend never ends here, however long the press takes.
          const { setTimeout: startTimer } = globalThis;
          const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
            startTimer(delay === NETWORK_RESEND_DELAY_MS ? () => {} : callback, delay)) as typeof setTimeout);
          onTestFinished(() => timers.mockRestore());
          let answer: (value: unknown) => void = () => {};
          const respond = vi.fn()
            .mockRejectedValueOnce(noAnswer())
            .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
          const { sent } = renderWithClientAction(respond, available);
          await pressAdd();
          await waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), NETWORK_RESEND_DELAY_MS));
          const shown: string[] = [];
          const watch = new MutationObserver(() => { if (lastingMessage()) shown.push(lastingMessage()!.textContent!); });
          watch.observe(document.body, { childList: true, subtree: true });
          await press();
          await waitFor(() => expect(sent).toHaveLength(2));
          await act(async () => answer({ success: true }));
          await waitFor(() => expect(screen.queryByRole("button", { name: "Delete it" })).toBeNull());
          expect(sent[1]).toBe(body);
          expect(shown).toEqual([]);
          expect(lastingMessage()).toBeNull();
          watch.disconnect();
        });

        it("never sends a delete twice, and says why it did not happen while the page stays", async () => {
          const respond = vi.fn().mockRejectedValue(noAnswer());
          const { loads, sent } = renderWithClientAction(respond);

          await openOwnerTools();
          const loadsBeforeDelete = loads();
          fireEvent.click(await screen.findByRole("button", { name: "Delete cookbook" }));
          fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));

          expect(await screen.findByRole("alertdialog", { name: "No answer from Spoonjoy: the connection dropped before a response came back. Check your connection and try again." })).toBeInTheDocument();
          expect(lastingMessage()).toBeInTheDocument();
          expect(sent).toEqual(["intent=delete"]);
          expect(loads()).toBe(loadsBeforeDelete);
          await waitFor(() => {
            expect(screen.queryByText("Delete this cookbook?")).not.toBeInTheDocument();
          });
          expect(screen.getByRole("heading", { name: "Original Title", level: 1 })).toBeInTheDocument();

          // The next send takes the message off, whatever it sends.
          respond.mockResolvedValue({ success: true, intent: "updateTitle" });
          fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
          fireEvent.change(screen.getByRole("textbox", { name: "Cookbook title" }), { target: { value: "Renamed Title" } });
          fireEvent.click(screen.getByRole("button", { name: "Save" }));
          await waitFor(() => expect(lastingMessage()).toBeNull());
        });
      });

      it("says so when deleting could not be saved because the database was briefly unavailable", async () => {
        renderRenameStub(() =>
          routerData(
            { intent: "delete", error: "Spoonjoy's database is busy and didn't save that. Try again in a moment.", errorCode: "temporarily_unavailable", retryable: true },
            { status: 503 },
          ),
        );

        await openOwnerTools();
        fireEvent.click(await screen.findByRole("button", { name: "Delete cookbook" }));
        fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));

        expect(await screen.findByRole("alertdialog", { name: "Spoonjoy's database is busy and didn't save that. Try again in a moment." })).toBeInTheDocument();
        // The page stays, and the dialog finishes closing before the test ends.
        await waitFor(() => {
          expect(screen.queryByText("Delete this cookbook?")).not.toBeInTheDocument();
        });
        expect(screen.getByRole("heading", { name: "Original Title", level: 1 })).toBeInTheDocument();
      });

      it("ignores other intents' results", async () => {
        renderRenameStub(() => ({ success: true }));

        const input = await openTitleEditor();
        fireEvent.change(input, { target: { value: "Renamed Title" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        await waitFor(() => {
          expect(screen.getByRole("textbox", { name: "Cookbook title" })).toHaveValue("Renamed Title");
        });
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("dialog")).not.toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(queryShownAlert()).toBeNull();
      });
    });
  });
});
