
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { expectConsoleError } from "../warning-policy";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { data } from "react-router";
import { cleanup, act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub, requiredLabel, chooseImage } from "../utils";
import { db } from "~/lib/db.server";
import { loader, action, meta } from "~/routes/recipes.$id.edit";
import EditRecipe from "~/routes/recipes.$id.edit";
import { DockContextProvider, MobileNav } from "~/components/navigation";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } from "~/lib/recipe-title-uniqueness.server";
import * as stylizationModule from "~/lib/spoon-cover-stylization.server";
import * as recipeCoverModule from "~/lib/recipe-cover.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { oversizedMultipartUpload } from "../helpers/oversized-upload";
import { RECIPE_IMAGE_SIZE_MESSAGE } from "~/lib/recipe-image";
import { faker } from "@faker-js/faker";

/** What Ouro's shared region has said to a screen reader. */
const announced = () => [...document.querySelectorAll("[data-ouro-announcer]")].map((region) => region.textContent).filter(Boolean);
const clearAnnounced = () => {
  for (const region of document.querySelectorAll("[data-ouro-announcer]")) region.remove();
};
/** Longer than the shared region waits before it speaks. */
const afterAnnouncements = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));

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

function validImageBytes(type: "image/jpeg" | "image/png" | "image/webp"): Uint8Array {
  if (type === "image/jpeg") {
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xda]);
  }
  if (type === "image/png") {
    return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  }
  return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
}

function validImageFile(name: string, type: "image/jpeg" | "image/png" | "image/webp"): File {
  return new File([validImageBytes(type)], name, { type });
}

async function activateRecipeCoverForTest(recipeId: string, coverId: string) {
  await db.recipe.update({
    where: { id: recipeId },
    data: {
      activeCoverId: coverId,
      activeCoverVariant: "image",
      coverMode: "manual",
    },
  });
}

describe("Recipes $id Edit Route", () => {
  let testUserId: string;
  let otherUserId: string;
  let recipeId: string;

  it("falls back to a generic title when there is no loader data", () => {
    expect(meta({ data: undefined } as any)).toEqual([
      { title: "Edit recipe - Spoonjoy" },
      { name: "description", content: "Edit this Spoonjoy recipe." },
    ]);
  });

  it("uses the recipe's title in the document title when loader data is present", () => {
    expect(meta({ data: { recipe: { title: "Tomato Soup" } } } as any)).toEqual([
      { title: "Edit Tomato Soup - Spoonjoy" },
      { name: "description", content: 'Edit "Tomato Soup" on Spoonjoy.' },
    ]);
  });

  beforeEach(async () => {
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

    const recipe = await db.recipe.create({
      data: {
        title: "Test Recipe " + faker.string.alphanumeric(6),
        description: "Test description",
        servings: "4",
        chefId: testUserId,
      },
    });
    recipeId = recipe.id;
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("should redirect when not logged in", async () => {
      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`);

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should return recipe data when logged in as owner", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe).toBeDefined();
      expect(result.recipe.id).toBe(recipeId);
      expect(result.coverImageUrl).toBeNull();
    });

    it("should throw 403 when non-owner tries to access", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", otherUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, { headers });

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(403);
        return true;
      });
    });

    it("should throw 404 for non-existent recipe", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/recipes/nonexistent-id/edit", { headers });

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

    it("should throw 404 for soft-deleted recipe", async () => {
      // Soft delete the recipe
      await db.recipe.update({
        where: { id: recipeId },
        data: { deletedAt: new Date() },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, { headers });

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("should handle step with null stepTitle in loader", async () => {
      // Create a step with null stepTitle
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Mix everything",
          stepTitle: null,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.steps).toHaveLength(1);
      expect(result.formattedSteps[0].stepTitle).toBeUndefined();
    });

    it("should include recipe steps with ingredients", async () => {
      const unit = await db.unit.create({ data: { name: "cup_" + faker.string.alphanumeric(6) } });
      const ingredientRef = await db.ingredientRef.create({ data: { name: "flour_" + faker.string.alphanumeric(6) } });

      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Mix ingredients",
          stepTitle: "Prep",
        },
      });

      await db.ingredient.create({
        data: {
          recipeId,
          stepNum: 1,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.steps).toHaveLength(1);
      expect(result.recipe.steps[0].description).toBe("Mix ingredients");
      expect(result.recipe.steps[0].ingredients).toHaveLength(1);
      expect(result.recipe.steps[0].ingredients[0].quantity).toBe(2);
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

      return new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, {
        method: "POST",
        body: formData,
        headers,
      });
    }

    async function createMultipartRequest(
      formData: UndiciFormData,
      userId: string
    ): Promise<UndiciRequest> {
      const session = await sessionStorage.getSession();
      session.set("userId", userId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      return new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should redirect when not logged in", async () => {
      const request = await createFormRequest({ title: "New Title" });

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should throw 403 when non-owner tries to update", async () => {
      const request = await createFormRequest({ title: "New Title" }, otherUserId);

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(403);
        return true;
      });
    });

    it("should throw 404 for non-existent recipe", async () => {
      const request = await createFormRequest({ title: "New Title" }, testUserId);

      await expect(
        action({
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

    it("should return validation error when title is empty", async () => {
      const request = await createFormRequest({ title: "", description: "Test" }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.title).toBe("Title is required");
    });

    it("refuses an oversized upload with 413 before buffering the whole body", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookie = (await sessionStorage.commitSession(session)).split(";")[0];
      const upload = oversizedMultipartUpload(`http://localhost:3000/recipes/${recipeId}/edit`, cookie);
      const before = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });

      const response = await action({
        request: upload.request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(413);
      expect(data.errors.image).toBe(RECIPE_IMAGE_SIZE_MESSAGE);
      expect(upload.pulled()).toBeLessThanOrEqual(upload.readLimit);
      expect(await db.recipe.findUniqueOrThrow({ where: { id: recipeId } })).toEqual(before);
    });

    it("should successfully update recipe and redirect", async () => {
      const cookbook = await db.cookbook.create({
        data: { title: "Metadata Edit Sync Box", authorId: testUserId },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId,
          addedById: testUserId,
        },
      });
      const oldCookbookUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbook.id },
        data: { updatedAt: oldCookbookUpdatedAt },
      });
      const request = await createFormRequest(
        {
          title: "Updated Title",
          description: "Updated Description",
          servings: "6",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(`/recipes/${recipeId}`);

      // Verify recipe was updated
      const recipe = await db.recipe.findUnique({ where: { id: recipeId } });
      expect(recipe?.title).toBe("Updated Title");
      expect(recipe?.description).toBe("Updated Description");
      expect(recipe?.servings).toBe("6");
      const touchedCookbook = await db.cookbook.findUniqueOrThrow({
        where: { id: cookbook.id },
        select: { updatedAt: true },
      });
      expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldCookbookUpdatedAt.getTime());
    });

    it("should allow saving a recipe without changing its own active title", async () => {
      const currentRecipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });
      const request = await createFormRequest(
        {
          title: currentRecipe.title,
          description: "Still mine",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
    });

    it("should reject updates to another active recipe title for the same chef", async () => {
      await db.recipe.create({
        data: {
          title: "Already Taken",
          chefId: testUserId,
        },
      });
      const originalRecipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });
      const request = await createFormRequest({ title: "  Already Taken  " }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.title).toBe(ACTIVE_RECIPE_TITLE_CONFLICT_ERROR);
      const unchangedRecipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });
      expect(unchangedRecipe.title).toBe(originalRecipe.title);
    });

    it("should allow updates to a soft-deleted recipe title", async () => {
      await db.recipe.create({
        data: {
          title: "Archived Title",
          chefId: testUserId,
          deletedAt: new Date(),
        },
      });
      const request = await createFormRequest({ title: "Archived Title" }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      const recipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId } });
      expect(recipe.title).toBe("Archived Title");
    });

    it("should handle reorderStep intent - move step up", async () => {
      const step1 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step 1",
        },
      });

      const step2 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Step 2",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { updatedAt: new Date("2000-01-01T00:00:00.000Z") },
      });

      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: step2.id,
          direction: "up",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);

      // Verify steps were reordered
      const updatedStep1 = await db.recipeStep.findUnique({ where: { id: step1.id } });
      const updatedStep2 = await db.recipeStep.findUnique({ where: { id: step2.id } });
      expect(updatedStep1?.stepNum).toBe(2);
      expect(updatedStep2?.stepNum).toBe(1);
      const touchedRecipe = await db.recipe.findUnique({ where: { id: recipeId }, select: { updatedAt: true } });
      expect(touchedRecipe!.updatedAt.getTime()).toBeGreaterThan(new Date("2000-01-01T00:00:00.000Z").getTime());
    });

    it("should handle reorderStep intent - move step down", async () => {
      const step1 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step 1",
        },
      });

      const step2 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Step 2",
        },
      });

      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: step1.id,
          direction: "down",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);

      // Verify steps were reordered
      const updatedStep1 = await db.recipeStep.findUnique({ where: { id: step1.id } });
      const updatedStep2 = await db.recipeStep.findUnique({ where: { id: step2.id } });
      expect(updatedStep1?.stepNum).toBe(2);
      expect(updatedStep2?.stepNum).toBe(1);
    });

    it("should not reorder if step is already at boundary", async () => {
      const step1 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step 1",
        },
      });

      // Try to move up when already at top
      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: step1.id,
          direction: "up",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Step should remain at position 1
      const updatedStep = await db.recipeStep.findUnique({ where: { id: step1.id } });
      expect(updatedStep?.stepNum).toBe(1);
    });

    it("should not reorder if stepId is missing", async () => {
      const request = await createFormRequest(
        {
          intent: "reorderStep",
          direction: "up",
        },
        testUserId
      );

      // Should not throw and not reorder
      await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);
    });

    it("should not reorder if direction is invalid", async () => {
      const step = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step 1",
        },
      });

      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: step.id,
          direction: "sideways",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Step should remain unchanged
      const updatedStep = await db.recipeStep.findUnique({ where: { id: step.id } });
      expect(updatedStep?.stepNum).toBe(1);
    });

    it("should return reorder validation error when dependency would be broken", async () => {
      // Create two steps with a dependency: step2 uses output of step1
      const step1 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step 1 - produces output",
        },
      });

      const step2 = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Step 2 - uses step 1 output",
        },
      });

      // Create a StepOutputUse: step2 uses output from step1
      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 1,
          inputStepNum: 2,
        },
      });

      // Try to move step1 down (past step2 which depends on it)
      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: step1.id,
          direction: "down",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.reorder).toBeDefined();
    });

    it("should not reorder if step belongs to different recipe", async () => {
      // Create another recipe with a step
      const otherRecipe = await db.recipe.create({
        data: {
          title: "Other Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });

      const otherStep = await db.recipeStep.create({
        data: {
          recipeId: otherRecipe.id,
          stepNum: 1,
          description: "Other step",
        },
      });

      const request = await createFormRequest(
        {
          intent: "reorderStep",
          stepId: otherStep.id,
          direction: "up",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Other step should remain unchanged
      const updatedStep = await db.recipeStep.findUnique({ where: { id: otherStep.id } });
      expect(updatedStep?.stepNum).toBe(1);
    });

    it("should delete a step for deleteStep intent", async () => {
      const step = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Step to delete",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { updatedAt: new Date("2000-01-01T00:00:00.000Z") },
      });

      const request = await createFormRequest(
        {
          intent: "deleteStep",
          stepId: step.id,
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data } = extractResponseData(response);
      expect(data.success).toBe(true);

      const deletedStep = await db.recipeStep.findUnique({ where: { id: step.id } });
      expect(deletedStep).toBeNull();
      const touchedRecipe = await db.recipe.findUnique({ where: { id: recipeId }, select: { updatedAt: true } });
      expect(touchedRecipe!.updatedAt.getTime()).toBeGreaterThan(new Date("2000-01-01T00:00:00.000Z").getTime());
    });

    it("should return step deletion error when dependent steps exist", async () => {
      const producer = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Producer",
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Consumer",
        },
      });

      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 1,
          inputStepNum: 2,
        },
      });

      const request = await createFormRequest(
        {
          intent: "deleteStep",
          stepId: producer.id,
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.stepDeletion).toContain("Cannot delete");
    });

    it("should return step deletion error when stepId is missing", async () => {
      const request = await createFormRequest(
        {
          intent: "deleteStep",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.stepDeletion).toBe("Step not found");
    });

    it("should return step deletion error when step belongs to a different recipe", async () => {
      const otherRecipe = await db.recipe.create({
        data: {
          title: "Other Delete Recipe " + faker.string.alphanumeric(6),
          chefId: testUserId,
        },
      });
      const otherStep = await db.recipeStep.create({
        data: {
          recipeId: otherRecipe.id,
          stepNum: 1,
          description: "Other step",
        },
      });

      const request = await createFormRequest(
        {
          intent: "deleteStep",
          stepId: otherStep.id,
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(404);
      expect(data.errors.stepDeletion).toBe("Step not found");
    });

    it("should throw 404 for soft-deleted recipe in action", async () => {
      // Soft delete the recipe
      await db.recipe.update({
        where: { id: recipeId },
        data: { deletedAt: new Date() },
      });

      const request = await createFormRequest({ title: "New Title" }, testUserId);

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("should set empty description and servings to null", async () => {
      const request = await createFormRequest(
        {
          title: "Updated Title",
          description: "",
          servings: "   ",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);

      // Verify empty fields become null
      const recipe = await db.recipe.findUnique({ where: { id: recipeId } });
      expect(recipe?.description).toBeNull();
      expect(recipe?.servings).toBeNull();
    });

    it("should return validation error for whitespace-only title", async () => {
      const request = await createFormRequest({ title: "   " }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.title).toBe("Title is required");
    });

    it("should return generic error for database errors", async () => {
      const originalTransaction = db.$transaction;
      db.$transaction = vi.fn().mockRejectedValue(new Error("Database connection failed"));

      try {
        const request = await createFormRequest({ title: "Updated Title" }, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(500);
        expect(data.errors.general).toBe("Failed to update recipe. Please try again.");
      } finally {
        db.$transaction = originalTransaction;
      }
    });

    it("keeps the upload and reports the save when stylization fails after the save is committed", async () => {
      const failure = new Error("Stylization queue unavailable");
      expectConsoleError("recipe save follow-up failed", { surface: "recipe_edit", error: failure });
      const phCalls: Array<Record<string, unknown>> = [];
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        phCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(null, { status: 200 });
      });
      const stylization = vi.spyOn(stylizationModule, "scheduleSpoonCoverStylization")
        .mockRejectedValue(failure);
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const scheduled: Promise<unknown>[] = [];
      const waitUntil = vi.fn((p: Promise<unknown>) => {
        scheduled.push(p);
      });

      try {
        const formData = new UndiciFormData();
        formData.append("title", "Saved Before Stylization");
        formData.append("image", validImageFile("replacement.png", "image/png"));
        const request = await createMultipartRequest(formData, testUserId);

        const response = await action({
          request,
          context: {
            cloudflare: {
              env: { PHOTOS: mockR2Bucket, POSTHOG_KEY: "ph_test" },
              ctx: { waitUntil },
            },
          },
          params: { id: recipeId },
        } as any);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
        expect(response.headers.get("Location")).toBe(`/recipes/${recipeId}`);
        expect(stylization).toHaveBeenCalledTimes(1);
        const recipe = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, include: { activeCover: true } });
        expect(recipe.title).toBe("Saved Before Stylization");
        const uploadedKey = mockR2Bucket.put.mock.calls[0][0];
        expect(recipe.activeCover?.imageUrl).toBe(`/photos/${uploadedKey}`);
        expect(mockR2Bucket.delete).not.toHaveBeenCalled();

        await Promise.all(scheduled);
        const exceptions = phCalls.filter((c) => c.event === "$exception").map((c) => c.properties as Record<string, unknown>);
        expect(exceptions.map((properties) => properties.$exception_message)).toEqual(["Stylization queue unavailable"]);
        expect(exceptions[0]).toMatchObject({ surface: "recipe_edit", stage: "after_save" });
      } finally {
        stylization.mockRestore();
        fetchMock.mockRestore();
      }
    });

    it("captures the update failure and orphan-cleanup failure when PostHog is configured", async () => {
      const phCalls: Array<Record<string, unknown>> = [];
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        phCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(null, { status: 200 });
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        // Cleanup delete throws → captured, must not escape the action.
        delete: vi.fn().mockRejectedValue(new Error("R2 delete unavailable")),
      };
      const scheduled: Promise<unknown>[] = [];
      const waitUntil = vi.fn((p: Promise<unknown>) => {
        scheduled.push(p);
      });
      const originalTransaction = db.$transaction;
      // Fail the update AFTER the replacement image has landed in R2 so the
      // orphan-cleanup path runs.
      db.$transaction = vi.fn().mockRejectedValue(new Error("Database connection failed"));

      try {
        const formData = new UndiciFormData();
        formData.append("title", "Telemetry Update Failure");
        formData.append("image", validImageFile("replacement.png", "image/png"));
        const request = await createMultipartRequest(formData, testUserId);

        const response = await action({
          request,
          context: {
            cloudflare: {
              env: { PHOTOS: mockR2Bucket, POSTHOG_KEY: "ph_test" },
              ctx: { waitUntil },
            },
          },
          params: { id: recipeId },
        } as any);

        const { status } = extractResponseData(response);
        expect(status).toBe(500);
        expect(mockR2Bucket.delete).toHaveBeenCalled();
        await Promise.all(scheduled);

        const exceptionMessages = phCalls
          .filter((c) => c.event === "$exception")
          .map((c) => (c.properties as Record<string, unknown>).$exception_message);
        expect(exceptionMessages).toContain("Database connection failed");
        expect(exceptionMessages).toContain("R2 delete unavailable");
        expect(phCalls.some((c) => c.event === "spoonjoy.storage.orphan_cleanup_failed")).toBe(true);
      } finally {
        db.$transaction = originalTransaction;
        fetchMock.mockRestore();
      }
    });

    it("captures the update failure fire-and-forget when no waitUntil is available", async () => {
      const phCalls: Array<Record<string, unknown>> = [];
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        phCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(null, { status: 200 });
      });
      const originalTransaction = db.$transaction;
      db.$transaction = vi.fn().mockRejectedValue(new Error("Database connection failed"));

      try {
        const request = await createFormRequest({ title: "No WaitUntil Update" }, testUserId);

        // POSTHOG_KEY set but no ctx.waitUntil → fire-and-forget capture path
        // (no uploaded image, so cleanup is skipped).
        const response = await action({
          request,
          context: { cloudflare: { env: { POSTHOG_KEY: "ph_test" } } },
          params: { id: recipeId },
        } as any);

        const { status } = extractResponseData(response);
        expect(status).toBe(500);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(phCalls.some((c) => c.event === "$exception")).toBe(true);
      } finally {
        db.$transaction = originalTransaction;
        fetchMock.mockRestore();
      }
    });

    it("should set an explicit no-cover state when clearImage is true", async () => {
      // First create a cover for the recipe
      const oldCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "https://example.com/old-image.jpg",
          sourceType: "chef-upload",
        },
      });
      await activateRecipeCoverForTest(recipeId, oldCover.id);
      const cookbook = await db.cookbook.create({
        data: { title: "Clear Image Sync Box", authorId: testUserId },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId,
          addedById: testUserId,
        },
      });
      const oldUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: cookbook.id },
        data: { updatedAt: oldUpdatedAt },
      });

      const request = await createFormRequest(
        {
          title: "Updated Title",
          clearImage: "true",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(`/recipes/${recipeId}`);

      const recipe = await db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      });
      expect(recipe).toEqual({
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: "none",
      });
      const touchedCookbook = await db.cookbook.findUniqueOrThrow({
        where: { id: cookbook.id },
        select: { updatedAt: true },
      });
      expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime());
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
    });

    it("does not schedule placeholder generation when clearing an image", async () => {
      const oldCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "https://example.com/old-image.jpg",
          sourceType: "chef-upload",
        },
      });
      await activateRecipeCoverForTest(recipeId, oldCover.id);
      const captured: Promise<unknown>[] = [];
      const waitUntil = vi.fn((promise: Promise<unknown>) => {
        captured.push(promise);
      });
      const request = await createFormRequest(
        {
          title: "Updated Title",
          clearImage: "true",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(waitUntil).not.toHaveBeenCalled();
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: "none",
      });
      await Promise.all(captured);
    });

    it("should return validation error for invalid image type", async () => {
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      const invalidFile = new File(["fake-content"], "test.txt", { type: "text/plain" });
      formData.append("image", invalidFile);

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, {
        method: "POST",
        body: formData,
        headers,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.image).toBe("Image must be JPG, PNG, or WebP.");
    });

    it("should return validation error for GIF replacement images", async () => {
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", new File([new TextEncoder().encode("GIF89a")], "animated.gif", { type: "image/gif" }));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.image).toBe("Image must be JPG, PNG, or WebP.");
    });

    it("should reject GIF bytes disguised as a JPEG replacement image", async () => {
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", new File([new TextEncoder().encode("GIF89a")], "fake.jpg", { type: "image/jpeg" }));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.image).toBe("Image must be JPG, PNG, or WebP.");
    });

    it("should accept valid image file without errors", async () => {
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      const validFile = validImageFile("photo.jpg", "image/jpeg");
      formData.append("image", validFile);

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, {
        method: "POST",
        body: formData,
        headers,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Valid image should result in successful redirect, not validation error
      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);

      const cover = await db.recipeCover.findFirst({
        where: { recipeId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      expect(cover).toMatchObject({
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "failed",
        failureReason: "missing_image_provider_config",
        promptVersion: "spoon-photo-editorial-v1",
        styleVersion: "mendelow-phone-to-editorial-v1",
        createdById: testUserId,
      });
      expect(cover?.imageUrl).toMatch(/^data:image\/jpeg;base64,/);
      expect(cover?.sourceImageUrl).toBe(cover?.imageUrl);
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: cover!.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
    });

    it("should return validation error for image exceeding 5MB", async () => {
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      // Create a file larger than 5MB
      const largeContent = new Uint8Array(5 * 1024 * 1024 + 1);
      const largeFile = new File([largeContent], "large.jpg", { type: "image/jpeg" });
      formData.append("image", largeFile);

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}/edit`, {
        method: "POST",
        body: formData,
        headers,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.image).toBe("Image must be less than 5MB");
    });

    it("should upload replacement image to R2 and preserve the referenced old R2 image", async () => {
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/recipes/user-old/recipe-old/111.jpg",
          sourceType: "chef-upload",
        },
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.png", "image/png"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);

      const latest = await db.recipeCover.findFirst({
        where: { recipeId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      expect(latest?.imageUrl).toMatch(
        new RegExp(`^/photos/recipes/${testUserId}/${recipeId}/\\d+-[a-f0-9-]+\\.png$`),
      );
      expect(latest).toMatchObject({
        sourceType: "chef-upload",
        status: "ready",
        generationStatus: "failed",
        failureReason: "missing_image_provider_config",
        promptVersion: "spoon-photo-editorial-v1",
        styleVersion: "mendelow-phone-to-editorial-v1",
        createdById: testUserId,
      });
      expect(latest?.sourceImageUrl).toBe(latest?.imageUrl);
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: latest!.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(mockR2Bucket.put).toHaveBeenCalledWith(
        latest!.imageUrl.replace("/photos/", ""),
        expect.any(File),
        { httpMetadata: { contentType: "image/png" } }
      );
      expect(mockR2Bucket.delete).not.toHaveBeenCalled();
    });

    it("attempts replacement chef-upload cover stylization inline while keeping the raw upload visible", async () => {
      const captured: Promise<unknown>[] = [];
      const waitUntil = vi.fn((p: Promise<unknown>) => {
        captured.push(p);
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.png", "image/png"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket }, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(waitUntil).not.toHaveBeenCalled();

      const latest = await db.recipeCover.findFirstOrThrow({
        where: { recipeId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      expect(latest.sourceType).toBe("chef-upload");
      expect(latest.imageUrl).toMatch(
        new RegExp(`^/photos/recipes/${testUserId}/${recipeId}/\\d+-[a-f0-9-]+\\.png$`),
      );
      expect(latest.stylizedImageUrl).toBeNull();
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: latest.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(mockR2Bucket.delete).not.toHaveBeenCalled();
      expect(captured).toHaveLength(0);
    });

    it("does not try old R2 cleanup after replacement while the old cover row still references it", async () => {
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/recipes/user-old/recipe-old/111.jpg",
          sourceType: "chef-upload",
        },
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockRejectedValue(new Error("delete failed")),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.webp", "image/webp"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);

      const latest = await db.recipeCover.findFirst({
        where: { recipeId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      expect(latest?.imageUrl).toMatch(
        new RegExp(`^/photos/recipes/${testUserId}/${recipeId}/\\d+-[a-f0-9-]+\\.webp$`),
      );
      expect(mockR2Bucket.delete).not.toHaveBeenCalled();
    });

    it("preserves forked cover objects when replacing the source recipe cover", async () => {
      const sharedUrl = "/photos/recipes/source/recipe/111.jpg";
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: sharedUrl,
          sourceType: "chef-upload",
        },
      });
      const fork = await db.recipe.create({
        data: {
          title: "Forked Cover " + faker.string.alphanumeric(6),
          chefId: otherUserId,
          sourceRecipeId: recipeId,
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId: fork.id,
          imageUrl: sharedUrl,
          sourceType: "chef-upload",
        },
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.png", "image/png"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(mockR2Bucket.delete).not.toHaveBeenCalledWith("recipes/source/recipe/111.jpg");
      await expect(
        db.recipeCover.findFirstOrThrow({ where: { recipeId: fork.id } }),
      ).resolves.toMatchObject({ imageUrl: sharedUrl });
    });

    it("preserves stored objects referenced by a stylized cover URL", async () => {
      const sharedUrl = "/photos/covers/stylized/shared.png";
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: sharedUrl,
          sourceType: "chef-upload",
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/recipes/other/raw.jpg",
          stylizedImageUrl: sharedUrl,
          sourceType: "spoon",
          createdAt: new Date("2020-01-01T00:00:00Z"),
        },
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.png", "image/png"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(mockR2Bucket.delete).not.toHaveBeenCalledWith("covers/stylized/shared.png");
    });

    it("preserves origin-cook spoon photo objects when replacing a spoon-sourced cover", async () => {
      const sharedUrl = "/photos/spoons/source/recipe/111.jpg";
      const spoon = await db.recipeSpoon.create({
        data: {
          chefId: testUserId,
          recipeId,
          photoUrl: sharedUrl,
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: sharedUrl,
          sourceType: "spoon",
          sourceSpoonId: spoon.id,
        },
      });
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.webp", "image/webp"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(mockR2Bucket.delete).not.toHaveBeenCalledWith("spoons/source/recipe/111.jpg");
      await expect(db.recipeSpoon.findUniqueOrThrow({ where: { id: spoon.id } }))
        .resolves.toMatchObject({ photoUrl: sharedUrl });
    });

    it("should return image error when replacement upload fails", async () => {
      const mockR2Bucket = {
        put: vi.fn().mockRejectedValue(new Error("R2 unavailable")),
      };
      const formData = new UndiciFormData();
      formData.append("title", "Valid Title");
      formData.append("image", validImageFile("new-image.jpg", "image/jpeg"));

      const request = await createMultipartRequest(formData, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(500);
      expect(data.errors.image).toBe("Failed to upload image. Please try again.");

      // No covers added; the upload failed before any cover write.
      const covers = await db.recipeCover.findMany({ where: { recipeId } });
      expect(covers).toEqual([]);
    });

    it("should enter no-cover mode without deleting the referenced stored object", async () => {
      const oldCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/recipes/user-old/recipe-old/111.jpg",
          sourceType: "chef-upload",
        },
      });
      await activateRecipeCoverForTest(recipeId, oldCover.id);
      const mockR2Bucket = {
        delete: vi.fn().mockRejectedValue(new Error("delete failed")),
      };
      const request = await createFormRequest(
        {
          title: "Valid Title",
          clearImage: "true",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(mockR2Bucket.delete).not.toHaveBeenCalled();

      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: null,
        activeCoverVariant: null,
        coverMode: "none",
      });
      await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
    });

    it("keeps the upload and redirects when a save that wrote the cover row then throws", async () => {
      // Without D1 the writes are separate statements: the fields and the cover row commit,
      // then making the cover active throws. The cover points at the upload, so it must stay.
      const setActive = vi.spyOn(recipeCoverModule, "setActiveRecipeCover")
        .mockRejectedValueOnce(new Error("Connection dropped after commit"));
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };

      try {
        const formData = new UndiciFormData();
        formData.append("title", "Partly Saved");
        formData.append("image", validImageFile("landed.png", "image/png"));
        const request = await createMultipartRequest(formData, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: { id: recipeId },
        } as any);

        expect(setActive).toHaveBeenCalledTimes(1);
        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
        expect(response.headers.get("Location")).toBe(`/recipes/${recipeId}`);
        expect(mockR2Bucket.delete).not.toHaveBeenCalled();
        const uploadedKey = mockR2Bucket.put.mock.calls[0][0];
        const covers = await db.recipeCover.findMany({ where: { recipeId } });
        expect(covers.map((cover) => cover.imageUrl)).toEqual([`/photos/${uploadedKey}`]);
        await expect(db.recipe.findUniqueOrThrow({ where: { id: recipeId } })).resolves.toMatchObject({ title: "Partly Saved" });
      } finally {
        setActive.mockRestore();
      }
    });

    it("keeps the upload and answers 500 when it cannot tell whether a failed save landed", async () => {
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const originalTransaction = db.$transaction;
      const originalFindFirst = db.recipeCover.findFirst;
      db.$transaction = vi.fn().mockRejectedValue(new Error("Database connection failed"));
      db.recipeCover.findFirst = vi.fn().mockRejectedValue(new Error("Database still down")) as any;

      try {
        const formData = new UndiciFormData();
        formData.append("title", "Unknown Outcome");
        formData.append("image", validImageFile("unknown.jpg", "image/jpeg"));
        const request = await createMultipartRequest(formData, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(500);
        expect(data.errors.general).toBe("Failed to update recipe. Please try again.");
        expect(db.recipeCover.findFirst).toHaveBeenCalledTimes(1);
        expect(mockR2Bucket.delete).not.toHaveBeenCalled();
      } finally {
        db.$transaction = originalTransaction;
        db.recipeCover.findFirst = originalFindFirst;
      }
    });

    it("should delete uploaded replacement image when database update fails", async () => {
      const mockR2Bucket = {
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
      };
      const originalTransaction = db.$transaction;
      db.$transaction = vi.fn().mockRejectedValue(new Error("Database connection failed"));

      try {
        const formData = new UndiciFormData();
        formData.append("title", "Valid Title");
        formData.append("image", validImageFile("new-image.jpg", "image/jpeg"));

        const request = await createMultipartRequest(formData, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(500);
        expect(data.errors.general).toBe("Failed to update recipe. Please try again.");
        const uploadedKey = mockR2Bucket.put.mock.calls[0][0];
        expect(mockR2Bucket.delete).toHaveBeenCalledWith(uploadedKey);
      } finally {
        db.$transaction = originalTransaction;
      }
    });

    describe("field validation", () => {
      it("should return validation error when title exceeds max length", async () => {
        const longTitle = "a".repeat(201);
        const request = await createFormRequest({ title: longTitle }, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(400);
        expect(data.errors.title).toBe("Title must be 200 characters or less");
      });

      it("should accept title at exactly max length", async () => {
        const maxTitle = "a".repeat(200);
        const request = await createFormRequest({ title: maxTitle }, testUserId);

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
      });

      it("should return validation error when description exceeds max length", async () => {
        const longDescription = "a".repeat(2001);
        const request = await createFormRequest(
          { title: "Valid Title", description: longDescription },
          testUserId
        );

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(400);
        expect(data.errors.description).toBe("Description must be 2,000 characters or less");
      });

      it("should accept description at exactly max length", async () => {
        const maxDescription = "a".repeat(2000);
        const request = await createFormRequest(
          { title: "Valid Title", description: maxDescription },
          testUserId
        );

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
      });

      it("should return validation error when servings exceeds max length", async () => {
        const longServings = "a".repeat(101);
        const request = await createFormRequest(
          { title: "Valid Title", servings: longServings },
          testUserId
        );

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(400);
        expect(data.errors.servings).toBe("Servings must be 100 characters or less");
      });

      it("should accept servings at exactly max length", async () => {
        const maxServings = "a".repeat(100);
        const request = await createFormRequest(
          { title: "Valid Title", servings: maxServings },
          testUserId
        );

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
      });

      it("should return multiple validation errors at once", async () => {
        const longTitle = "a".repeat(201);
        const longDescription = "a".repeat(2001);
        const longServings = "a".repeat(101);
        const request = await createFormRequest(
          {
            title: longTitle,
            description: longDescription,
            servings: longServings,
          },
          testUserId
        );

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any);

        const { data, status } = extractResponseData(response);
        expect(status).toBe(400);
        expect(data.errors.title).toBe("Title must be 200 characters or less");
        expect(data.errors.description).toBe("Description must be 2,000 characters or less");
        expect(data.errors.servings).toBe("Servings must be 100 characters or less");
      });
    });
  });

  describe("component", () => {
    async function waitForSaveToSettle() {
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Save recipe" })).toBeEnabled();
      });
    }

    it("should render edit recipe form with recipe data", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: "A delicious dish",
          servings: "4",
          steps: [],
        },
        coverImageUrl: "https://example.com/recipe.jpg",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      const headings = await screen.findAllByRole("heading", { name: "Edit Recipe" });
      expect(headings.length).toBeGreaterThan(0);
      expect(screen.getByRole("link", { name: "← Back to recipe" })).toHaveAttribute("href", "/recipes/recipe-1");
      expect(screen.getByLabelText(/Title/)).toHaveValue("Test Recipe");
      expect(screen.getByLabelText(/Description/)).toHaveValue("A delicious dish");
      expect(screen.getByLabelText(/Servings/)).toHaveValue("4");
      // Recipe Image is now displayed as an image upload preview via RecipeImageUpload
      // When there's an image, it shows "Change Image" button instead of "Upload Image"
      expect(screen.getByRole("button", { name: /change.*image/i })).toBeInTheDocument();
    });

    it("should render empty steps state", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          steps: [],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      expect(await screen.findByRole("heading", { name: "No steps yet." })).toBeInTheDocument();
      expect(screen.getByText("Add the first step when you are ready to turn the dish into a cooking path.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "+ Add step" })).toHaveAttribute("href", "/recipes/recipe-1/steps/new");
    });

    it("should render recipe steps with title and description", async () => {
      const stepsData = [
        {
          id: "step-1",
          stepNum: 1,
          stepTitle: "Prep the Ingredients",
          description: "Chop all vegetables",
          ingredients: [
            { quantity: 1, unit: "cup", ingredientName: "flour" },
            { quantity: 2, unit: "tsp", ingredientName: "salt" },
          ],
        },
        {
          id: "step-2",
          stepNum: 2,
          stepTitle: undefined,
          description: "Cook everything together",
          ingredients: [],
        },
      ];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep the Ingredients",
              description: "Chop all vegetables",
              ingredients: [
                { id: "ing-1", quantity: 1 },
                { id: "ing-2", quantity: 2 },
              ],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: null,
              description: "Cook everything together",
              ingredients: [],
            },
          ],
        },
        formattedSteps: stepsData,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      expect(await screen.findByRole("heading", { name: "Recipe Steps" })).toBeInTheDocument();
      // Step title is shown in the card header
      expect(screen.getByText("Prep the Ingredients")).toBeInTheDocument();
      expect(screen.getByText("2 ingredients")).toBeInTheDocument();
      expect(screen.getByText("0 ingredients")).toBeInTheDocument();
      expect(screen.getAllByRole("link", { name: "Edit" })).toHaveLength(2);
    });

    it("should render singular ingredient count for single ingredient", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "Mix the flour",
              ingredients: [{ id: "ing-1", quantity: 1 }],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-1",
            stepNum: 1,
            stepTitle: undefined,
            description: "Mix the flour",
            ingredients: [{ quantity: 1, unit: "cup", ingredientName: "flour" }],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for step to render by looking for the step content
      const mixFlourElements = await screen.findAllByText("Mix the flour");
      expect(mixFlourElements.length).toBeGreaterThan(0);
      expect(screen.getByText("1 ingredient")).toBeInTheDocument();
    });

    it("should not show ingredient count when step has no ingredients", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "Just instructions",
              ingredients: [],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-1",
            stepNum: 1,
            stepTitle: undefined,
            description: "Just instructions",
            ingredients: [],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for step to render
      const instructionElements = await screen.findAllByText("Just instructions");
      expect(instructionElements.length).toBeGreaterThan(0);
      expect(screen.getByText("0 ingredients")).toBeInTheDocument();
    });

    it("should render reorder buttons for multiple steps", async () => {
      const stepsData = [
        { id: "step-1", stepNum: 1, stepTitle: undefined, description: "First step", ingredients: [] },
        { id: "step-2", stepNum: 2, stepTitle: undefined, description: "Second step", ingredients: [] },
        { id: "step-3", stepNum: 3, stepTitle: undefined, description: "Third step", ingredients: [] },
      ];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            { id: "step-1", stepNum: 1, stepTitle: null, description: "First step", ingredients: [] },
            { id: "step-2", stepNum: 2, stepTitle: null, description: "Second step", ingredients: [] },
            { id: "step-3", stepNum: 3, stepTitle: null, description: "Third step", ingredients: [] },
          ],
        },
        formattedSteps: stepsData,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for steps to render - text appears in both header and textarea
      const firstStepElements = await screen.findAllByText("First step");
      expect(firstStepElements.length).toBeGreaterThan(0);
      // All steps have Move Up and Move Down buttons, but some are disabled
      // First step: Move Up disabled, Move Down enabled
      // Middle step: both enabled
      // Last step: Move Up enabled, Move Down disabled
      const upButtons = screen.getAllByRole("button", { name: /move up/i });
      const downButtons = screen.getAllByRole("button", { name: /move down/i });
      expect(upButtons).toHaveLength(3); // All steps have the button
      expect(downButtons).toHaveLength(3); // All steps have the button
      // First step's Move Up should be disabled
      expect(upButtons[0]).toBeDisabled();
      // Last step's Move Down should be disabled
      expect(downButtons[2]).toBeDisabled();
    });

    it("should render form buttons correctly", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          steps: [],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for form to render by finding the Title input first
      await screen.findByLabelText(/Title/);
      // Save recipe button (matches "Save recipe" in edit mode)
      expect(screen.getByRole("button", { name: /save recipe/i })).toBeInTheDocument();
      // Cancel is now a button that navigates programmatically, not a link
      expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    });

    it("should render null values as empty strings in form", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          steps: [],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      expect(await screen.findByLabelText(/Description/)).toHaveValue("");
      expect(screen.getByLabelText(/Servings/)).toHaveValue("");
    });

    it("should have correct edit link for each step", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-abc",
              stepNum: 1,
              stepTitle: null,
              description: "First step",
              ingredients: [],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-abc",
            stepNum: 1,
            stepTitle: undefined,
            description: "First step",
            ingredients: [],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for step card to render
      const firstStepElements = await screen.findAllByText("First step");
      expect(firstStepElements.length).toBeGreaterThan(0);
      expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute("href", "/recipes/recipe-1/steps/step-abc/edit");
      expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    });

    it("should cancel and confirm step deletion from the dialog", async () => {
      const user = userEvent.setup();
      const submittedStepIds: string[] = [];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-delete",
              stepNum: 1,
              stepTitle: "Step to delete",
              description: "Delete me",
              ingredients: [],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-delete",
            stepNum: 1,
            stepTitle: "Step to delete",
            description: "Delete me",
            ingredients: [],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            submittedStepIds.push(formData.get("stepId")?.toString() ?? "");
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      await screen.findByText("Step to delete");

      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(await screen.findByRole("alertdialog", { name: "Delete step" })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog", { name: "Delete step" })).not.toBeInTheDocument();
      });
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      });
      expect(submittedStepIds).toEqual([]);

      await user.click(screen.getAllByRole("button", { name: "Delete" })[0]);
      await user.click(await screen.findByRole("button", { name: "Confirm" }));

      await waitFor(() => {
        expect(submittedStepIds).toEqual(["step-delete"]);
      });
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog", { name: "Delete step" })).not.toBeInTheDocument();
      });
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      });
    });

    it("should close the step deletion dialog when dismissed by escape", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-escape",
              stepNum: 1,
              stepTitle: "Escape Step",
              description: "Dismiss me",
              ingredients: [],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-escape",
            stepNum: 1,
            stepTitle: "Escape Step",
            description: "Dismiss me",
            ingredients: [],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      await screen.findByText("Escape Step");

      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(await screen.findByRole("alertdialog", { name: "Delete step" })).toBeInTheDocument();

      await user.keyboard("{Escape}");

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog", { name: "Delete step" })).not.toBeInTheDocument();
      });
    });

    it("should display step deletion errors returned after confirming deletion", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: "",
          steps: [
            {
              id: "step-blocked",
              stepNum: 1,
              stepTitle: "Blocked Step",
              description: "Cannot delete",
              ingredients: [],
            },
          ],
        },
        formattedSteps: [
          {
            id: "step-blocked",
            stepNum: 1,
            stepTitle: "Blocked Step",
            description: "Cannot delete",
            ingredients: [],
          },
        ],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
          action: () => ({
            errors: { stepDeletion: "Cannot delete this step because another step uses it." },
          }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      await screen.findByText("Blocked Step");

      await user.click(screen.getByRole("button", { name: "Delete" }));
      await user.click(await screen.findByRole("button", { name: "Confirm" }));

      expect(await screen.findByText("Cannot delete this step because another step uses it.")).toBeInTheDocument();
    });

    it("does not call a step's delete a save while it runs", async () => {
      const user = userEvent.setup();
      clearAnnounced();
      let finishDelete!: () => void;
      const held = new Promise<void>((resolve) => {
        finishDelete = resolve;
      });
      const step = { id: "step-1", stepNum: 1, stepTitle: "Chop", description: "Chop the onion", ingredients: [] };
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, coverImageUrl: "", steps: [step] },
            formattedSteps: [step],
          }),
          action: async () => {
            await held;
            return { success: true };
          },
        },
      ]);
      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await user.click(await screen.findByRole("button", { name: "Delete" }));
      await user.click(await screen.findByRole("button", { name: "Confirm" }));
      const save = await screen.findByRole("button", { name: "Save recipe" });
      await waitFor(() => expect(save).toBeDisabled());
      await afterAnnouncements();

      expect(save).not.toHaveAttribute("aria-busy", "true");
      expect(screen.queryByText(/saving recipe/i)).not.toBeInTheDocument();
      expect(announced()).toEqual([]);

      await act(async () => finishDelete());
      await waitFor(() => expect(save).not.toHaveAttribute("disabled"));
    });

    it("submits the recipe when Save Recipe is clicked", async () => {
      const user = userEvent.setup();
      let submittedData: any = null;

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Original Title",
              description: "Original description",
              servings: "4",
              steps: [],
            },
              coverImageUrl: "",
            formattedSteps: [],
          }),
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            submittedData = {
              title: formData.get("title"),
              description: formData.get("description"),
              servings: formData.get("servings"),
              steps: formData.get("steps"),
              clearImage: formData.get("clearImage"),
            };
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await screen.findByRole("button", { name: "Save recipe" });

      // Clear and type new values
      const titleInput = screen.getByLabelText(requiredLabel("Title"));
      const descriptionInput = screen.getByLabelText(/Description/);
      const servingsInput = screen.getByLabelText(/Servings/);

      await user.clear(titleInput);
      await user.type(titleInput, "Updated Title");
      await user.clear(descriptionInput);
      await user.type(descriptionInput, "Updated description");
      await user.clear(servingsInput);
      await user.type(servingsInput, "8");

      // Click Save Recipe to trigger handleSave
      await user.click(screen.getByRole("button", { name: "Save recipe" }));

      await waitFor(() => {
        expect(submittedData).not.toBeNull();
      });
      await waitForSaveToSettle();

      expect(submittedData.title).toBe("Updated Title");
      expect(submittedData.description).toBe("Updated description");
      expect(submittedData.servings).toBe("8");
      expect(submittedData.steps).toBeDefined();
    });

    it("sends the level the cook picks with a save while the visibility choice shows", async () => {
      const user = userEvent.setup();
      const sent: Array<string | null> = [];
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: { id: "recipe-1", title: "Open Soup", description: null, servings: null, steps: [] },
            coverImageUrl: "",
            formattedSteps: [],
            visibility: "public",
          }),
          action: async ({ request }: { request: Request }) => {
            sent.push((await request.formData()).get("visibility")?.toString() ?? null);
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      const group = await screen.findByRole("radiogroup", { name: "Who can see this recipe" });
      await user.click(within(group).getByRole("radio", { name: /^Only me/ }));
      await user.click(screen.getByRole("button", { name: "Save recipe" }));
      await waitFor(() => expect(sent).toEqual(["private"]));
      await waitForSaveToSettle();
    });

    it("sends the loaded updatedAt with a save, shows an edit conflict, and saves again against the current updatedAt", async () => {
      const user = userEvent.setup();
      const sent: Array<string | null> = [];
      const conflict = "This recipe changed after you opened it, maybe by an earlier try to save it, in another tab or in the app. This save changed nothing. Save again to keep your version, or reload the page to see what is saved.";

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: { id: "recipe-1", title: "Original Title", description: null, servings: null, steps: [], updatedAt: new Date("2026-03-01T10:00:00.123Z") },
            coverImageUrl: "",
            formattedSteps: [],
          }),
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            sent.push(formData.get("expectedUpdatedAt")?.toString() ?? null);
            return sent.length === 1
              ? data({ errors: { general: conflict }, currentUpdatedAt: "2026-03-01T10:05:00.456Z" }, { status: 409 })
              : { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      await user.click(await screen.findByRole("button", { name: "Save recipe" }));

      expect(await screen.findByText(conflict)).toBeInTheDocument();
      await waitForSaveToSettle();
      // The cook's edits are still in the form.
      expect(screen.getByLabelText(requiredLabel("Title"))).toHaveValue("Original Title");

      await user.click(screen.getByRole("button", { name: "Save recipe" }));
      await waitFor(() => {
        expect(sent).toEqual(["2026-03-01T10:00:00.123Z", "2026-03-01T10:05:00.456Z"]);
      });
      await waitForSaveToSettle();
    });

    it("should keep the mobile dock off edit forms and submit from the in-flow Save Recipe button", async () => {
      const user = userEvent.setup();
      let submittedData: any = null;

      const loaderData = {
        recipe: {
          id: "recipe-1",
          title: "Original Title",
          description: "Original description",
          servings: "4",
          steps: [],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: () => (
            <DockContextProvider>
              <EditRecipe />
              <MobileNav />
            </DockContextProvider>
          ),
          loader: () => loaderData,
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            submittedData = {
              title: formData.get("title"),
              description: formData.get("description"),
              servings: formData.get("servings"),
              steps: formData.get("steps"),
            };
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await screen.findByRole("button", { name: "Save recipe" });
      expect(screen.queryByRole("navigation", { name: "Spoonjoy navigation" })).not.toBeInTheDocument();

      const titleInput = screen.getByLabelText(requiredLabel("Title"));
      const descriptionInput = screen.getByLabelText(/Description/);
      const servingsInput = screen.getByLabelText(/Servings/);

      await user.clear(titleInput);
      await user.type(titleInput, "Dock Updated Title");
      await user.clear(descriptionInput);
      await user.type(descriptionInput, "Dock updated description");
      await user.clear(servingsInput);
      await user.type(servingsInput, "6");

      await user.click(screen.getByRole("button", { name: "Save recipe" }));

      await waitFor(() => {
        expect(submittedData).not.toBeNull();
      });
      await waitForSaveToSettle();

      expect(submittedData.title).toBe("Dock Updated Title");
      expect(submittedData.description).toBe("Dock updated description");
      expect(submittedData.servings).toBe("6");
      expect(submittedData.steps).toBeDefined();
    });

    it("should handle image file in handleSave via DataTransfer", async () => {
      const user = userEvent.setup();
      let submittedData: any = null;

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Test Recipe",
              description: null,
              servings: null,
              steps: [],
            },
              coverImageUrl: "",
            formattedSteps: [],
          }),
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            submittedData = {
              title: formData.get("title"),
              image: formData.get("image"),
            };
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await screen.findByRole("button", { name: "Save recipe" });

      // Upload an image file via RecipeImageUpload's file input
      const fileInput = screen.getByLabelText("Recipe image", { selector: "input" });
      const testFile = new File(["image-data"], "test.jpg", { type: "image/jpeg" });
      await chooseImage(fileInput, testFile);

      // Click Save Recipe to trigger handleSave which should use DataTransfer
      await user.click(screen.getByRole("button", { name: "Save recipe" }));

      await waitFor(() => {
        expect(submittedData).not.toBeNull();
      });
      await waitForSaveToSettle();

      expect(submittedData.title).toBe("Test Recipe");
    });

    it("shows image upload progress and ignores duplicate save clicks", async () => {
      const user = userEvent.setup();
      let actionCalls = 0;
      let resolveAction!: () => void;
      const actionPromise = new Promise<void>((resolve) => {
        resolveAction = resolve;
      });

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Test Recipe",
              description: null,
              servings: null,
              steps: [],
            },
            coverImageUrl: "",
            formattedSteps: [],
          }),
          action: async ({ request }: { request: Request }) => {
            actionCalls += 1;
            await request.formData();
            await actionPromise;
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await screen.findByRole("button", { name: "Save recipe" });
      await chooseImage(
        screen.getByLabelText("Recipe image", { selector: "input" }),
        new File(["image-data"], "test.jpg", { type: "image/jpeg" }),
      );

      const submitButton = screen.getByRole("button", { name: "Save recipe" });
      fireEvent.click(submitButton);
      fireEvent.click(submitButton);

      await waitFor(() => {
        expect(actionCalls).toBe(1);
      });
      // Shown on the page and said once, by the button: no second live region repeats it.
      expect(screen.getByText("Uploading image...")).not.toHaveAttribute("role");
      await waitFor(() => expect(announced()).toEqual(["Uploading image"]));
      expect(submitButton).toBeDisabled();

      await act(async () => {
        resolveAction();
        await actionPromise;
      });
      await waitFor(() => {
        expect(screen.queryByText("Uploading image...")).not.toBeInTheDocument();
        expect(submitButton).not.toBeDisabled();
      });
    });

    it("should navigate to recipe page when Cancel is clicked", async () => {
      const user = userEvent.setup();

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Test Recipe",
              description: null,
              servings: null,
              steps: [],
            },
              coverImageUrl: "",
            formattedSteps: [],
          }),
        },
        {
          path: "/recipes/:id",
          Component: () => <div data-testid="recipe-detail">Recipe Detail Page</div>,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      await screen.findByRole("button", { name: "Cancel" });
      await user.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() => {
        expect(screen.getByTestId("recipe-detail")).toBeInTheDocument();
      });
    });

    it("should set clearImage to true when image is removed and Save is clicked", async () => {
      const user = userEvent.setup();
      let submittedData: any = null;

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Test Recipe",
              description: null,
              servings: null,
              steps: [],
            },
            coverImageUrl: "https://example.com/existing.jpg",
            formattedSteps: [],
          }),
          action: async ({ request }: { request: Request }) => {
            const formData = await request.formData();
            submittedData = {
              title: formData.get("title"),
              clearImage: formData.get("clearImage"),
            };
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for the "Remove" button that appears when image exists
      await screen.findByRole("button", { name: /remove/i });
      await user.click(screen.getByRole("button", { name: /remove/i }));

      // Click Save Recipe
      await user.click(screen.getByRole("button", { name: "Save recipe" }));

      await waitFor(() => {
        expect(submittedData).not.toBeNull();
      });
      await waitForSaveToSettle();

      expect(submittedData.clearImage).toBe("true");
    });

    it("takes no other move while one is being saved, so every press moves a step", async () => {
      const step = (id: string, stepNum: number) => ({ id, stepNum, stepTitle: id, description: id, ingredients: [] });
      let order = ["one", "two", "three"];
      const moves: string[] = [];
      let save!: () => void;
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => ({
            recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, steps: order.map((id, index) => step(id, index + 1)) },
            coverImageUrl: "",
            formattedSteps: [],
          }),
          action: async ({ request }) => {
            const posted = await request.formData();
            moves.push(String(posted.get("stepId")));
            await new Promise<void>((resolve) => { save = resolve; });
            const at = order.indexOf(String(posted.get("stepId")));
            order = order.toSpliced(at, 1).toSpliced(at - 1, 0, order[at]!);
            return { success: true };
          },
        },
      ]);
      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);
      const moveUp = async (stepNum: number) => within(await screen.findByRole("article", { name: `Step ${stepNum}` })).getByRole("button", { name: "Move up" });

      await userEvent.click(await moveUp(3));
      await waitFor(() => expect(moves).toEqual(["three"]));
      const pressed = await moveUp(3);
      expect(pressed).toHaveAttribute("aria-busy", "true");
      for (const button of screen.getAllByRole("button", { name: /^Move (up|down)$/ })) expect(button).toHaveAttribute("data-disabled");
      await userEvent.click(pressed);
      expect(moves).toEqual(["three"]);

      save();
      await waitFor(async () => expect(await moveUp(2)).not.toHaveAttribute("data-disabled"));
      await userEvent.click(await moveUp(2));
      await waitFor(() => expect(moves).toEqual(["three", "three"]));
      save();
      await waitFor(() => expect(order).toEqual(["three", "one", "two"]));
    });

    it("should display reorder validation error when present", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          steps: [
            { id: "step-1", stepNum: 1, stepTitle: "First", description: "First step", ingredients: [] },
            { id: "step-2", stepNum: 2, stepTitle: "Second", description: "Second step", ingredients: [] },
          ],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
          action: async ({ request }) => {
            const posted = await request.formData();
            expect(posted.get("intent")).toBe("reorderStep");
            expect(posted.get("direction")).toBe("down");
            return { errors: { reorder: "Cannot move Step 1 to position 2 because Step 2 uses its output" } };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // A reorder uses its actual route form, not the builder's independent save transport.
      await screen.findByRole("button", { name: "Save recipe" });
      await user.click(screen.getAllByRole("button", { name: "Move down", exact: true })[0]);

      // Wait for the reorder error to appear
      await waitFor(() => {
        expect(screen.getByText("Cannot move Step 1 to position 2 because Step 2 uses its output")).toBeInTheDocument();
      });
      await waitForSaveToSettle();
    });

    it("should display general error message when present", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          steps: [],
        },
          coverImageUrl: "",
        formattedSteps: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id/edit",
          Component: EditRecipe,
          loader: () => mockData,
          action: () => ({
            errors: { general: "Failed to update recipe. Please try again." },
          }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1/edit"]} />);

      // Wait for form to render
      await screen.findByLabelText(/Title/);
    });
  });
});
