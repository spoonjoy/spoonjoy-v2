import { noteTimerCook, readTimerCooks } from "~/lib/cook/timer-cook";
import { OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { cleanup, act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Outlet, redirect, useLocation, useNavigate, useNavigationType, useRevalidator } from "react-router";
import { createTestRoutesStub } from "../utils";
import { db } from "~/lib/db.server";
import { Toaster } from "~/components/ouro/toast/toaster";
import { savedEarlierAnswer } from "~/lib/d1-write-retry.server";

vi.mock("~/lib/ouro/share", async () => {
  const actual = await vi.importActual<typeof import("~/lib/ouro/share")>("~/lib/ouro/share");
  return { ...actual, share: vi.fn(async () => "shared" as const) };
});

import { DockContextProvider, MobileNav } from "~/components/navigation";
import { share } from "~/lib/ouro/share";
import { DELETED_CHEF_USERNAME } from "~/lib/username";
import {
  loader,
  action,
  clientAction,
  meta,
  clientLoader,
  applyCreatedCookbookState,
  shouldRevalidate as recipeShouldRevalidate,
  ErrorBoundary as RecipeDetailErrorBoundary,
} from "~/routes/recipes.$id";
import {
  findRecipeStepsScrollTarget,
  getCookProgressStorageKey,
  parseCookProgressSnapshot,
  readCookProgress,
  readSyncedCookProgress,
  writeCookProgress,
} from "~/hooks/use-route-cook-controller";
import RecipeDetail from "~/routes/recipes.$id";
import { clientAction as shoppingListClientAction } from "~/routes/shopping-list";
import RecipesLayout, * as recipesLayoutRoute from "~/routes/recipes";
import { shouldRevalidate as rootShouldRevalidate } from "~/root";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { HISTORY_TRAIL_KEY } from "~/hooks/use-back-navigation";
import { syncedCookProgressStorageKey, writeSyncedCookCache } from "~/lib/cook-session-sync";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";

/** The scale lives in the "Serves" capsule's popover (one-book meta row): open it unless it is open. */
async function openScale() {
  if (!screen.queryByRole("textbox", { name: "Scale" })) await userEvent.click(await screen.findByTestId("recipe-serves-trigger"));
  await screen.findByRole("textbox", { name: "Scale" });
}

/** Log cook and Edit live in the recipe's ⋯ menu: open it and return the item. */
async function recipeMenuItem(name: string | RegExp) {
  await userEvent.click(await screen.findByRole("button", { name: "Recipe actions" }));
  return screen.findByRole("menuitem", { name });
}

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
const CUTOVER_TRIGGER_NAME = "test_recipe_detail_saved_recipe_cutover_pending";

async function installRecipeDetailAbortTrigger(
  table: "RecipeInCookbook",
  event: "INSERT" | "DELETE",
  message = "saved_recipe_cutover_pending",
) {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${CUTOVER_TRIGGER_NAME}"`);
  // Native Prisma erases RAISE text as P2003; this keeps the token and the
  // same BEFORE-trigger rollback semantics. The Workers suite uses real RAISE.
  const failureStatement = message === "saved_recipe_cutover_pending"
    ? `SELECT * FROM ${message};`
    : `SELECT RAISE(ABORT, '${message}');`;
  await db.$executeRawUnsafe(`
    CREATE TRIGGER "${CUTOVER_TRIGGER_NAME}"
    BEFORE ${event} ON "${table}"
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

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makePngFile(name = "recipe-photo.png"): File {
  return new File([VALID_PNG_BYTES], name, { type: "image/png" });
}

// The work an action left running for the Worker to finish. Clean-up must not delete the recipe under it.
const backgroundWork = (waitUntil: ReturnType<typeof vi.fn>) => Promise.all(waitUntil.mock.calls.map(([work]) => work));

describe("Recipes $id Route", () => {
  let testUserId: string;
  let otherUserId: string;
  let recipeId: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    // Each test is a new tab: it keeps no tab state from the last.
    window.sessionStorage.clear();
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
    window.history.replaceState(null, "", "/");
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${CUTOVER_TRIGGER_NAME}"`);
    await cleanupDatabase();
  });

  describe("findRecipeStepsScrollTarget", () => {
    it("prefers the rendered steps container when a zero-size snapshot exists first", () => {
      const testDocument = document.implementation.createHTMLDocument();
      const snapshot = testDocument.createElement("div");
      const rendered = testDocument.createElement("div");
      snapshot.id = "steps";
      rendered.id = "steps";
      snapshot.getBoundingClientRect = vi.fn(() => ({
        width: 0,
        height: 0,
      }) as DOMRect);
      rendered.getBoundingClientRect = vi.fn(() => ({
        width: 320,
        height: 900,
      }) as DOMRect);
      testDocument.body.append(snapshot, rendered);

      expect(findRecipeStepsScrollTarget(testDocument)).toBe(rendered);
    });

    it("falls back to the first steps container when no rendered candidate has dimensions", () => {
      const testDocument = document.implementation.createHTMLDocument();
      const snapshot = testDocument.createElement("div");
      snapshot.id = "steps";
      snapshot.getBoundingClientRect = vi.fn(() => ({
        width: 0,
        height: 0,
      }) as DOMRect);
      testDocument.body.append(snapshot);

      expect(findRecipeStepsScrollTarget(testDocument)).toBe(snapshot);
    });

    it("returns null when no steps container exists", () => {
      expect(findRecipeStepsScrollTarget(document.implementation.createHTMLDocument())).toBeNull();
    });
  });

  describe("cook progress helpers", () => {
    const bounds = {
      stepIds: ["step-1", "step-2"],
      ingredientIds: new Set(["ing-1"]),
      stepOutputIds: new Set(["use-1"]),
    };

    it("reads a signed-in cook's cached progress from that cook's own key", () => {
      window.localStorage.clear();
      expect(readSyncedCookProgress("user-1", "recipe-1", bounds)).toBeNull();

      writeSyncedCookCache("user-1", "recipe-1", {
        progress: {
          activeStepIndex: 1,
          activeStepId: "step-2",
          scaleFactor: 1.5,
          checkedIngredientIds: ["ing-1", "gone"],
          checkedStepOutputIds: ["use-1"],
        },
        server: null,
      });

      expect(readSyncedCookProgress("user-1", "recipe-1", bounds)).toEqual({
        activeStepIndex: 1,
        activeStepId: "step-2",
        scaleFactor: 1.5,
        checkedIngredientIds: new Set(["ing-1"]),
        checkedStepOutputIds: new Set(["use-1"]),
      });
      expect(readSyncedCookProgress("user-2", "recipe-1", bounds)).toBeNull();

      // Step 2 was moved first since: the cook is still on step 2.
      expect(readSyncedCookProgress("user-1", "recipe-1", { ...bounds, stepIds: ["step-2", "step-1"] })?.activeStepIndex).toBe(0);
      window.localStorage.clear();
    });

    it("keeps the stored step by id, so it survives the steps being reordered", () => {
      const stored = JSON.stringify({
        version: 1,
        activeStepIndex: 0,
        activeStepId: "step-1",
        scaleFactor: 1,
        checkedIngredientIds: [],
        checkedStepOutputIds: [],
      });

      expect(parseCookProgressSnapshot(stored, bounds)?.activeStepIndex).toBe(0);
      expect(parseCookProgressSnapshot(stored, { ...bounds, stepIds: ["step-2", "step-1"] })?.activeStepIndex).toBe(1);
      // A step id the recipe no longer has falls back to the stored index.
      expect(parseCookProgressSnapshot(stored, { ...bounds, stepIds: ["step-2", "step-3"] })?.activeStepIndex).toBe(0);
      // A non-string id is ignored.
      expect(parseCookProgressSnapshot(stored.replace('"step-1"', "7"), { ...bounds, stepIds: ["step-2", "step-1"] })?.activeStepIndex).toBe(0);
    });

    it("builds the recipe-specific cook progress storage key", () => {
      expect(getCookProgressStorageKey("recipe-1")).toBe("spoonjoy-cook-progress:recipe-1");
    });

    it("parses, clamps, and filters stored cook progress", () => {
      const parsed = parseCookProgressSnapshot(
        JSON.stringify({
          version: 1,
          activeStepIndex: 99,
          scaleFactor: 100,
          checkedIngredientIds: ["ing-1", "stale-ing"],
          checkedStepOutputIds: ["use-1", "stale-use"],
          updatedAt: "2026-05-25T00:00:00.000Z",
        }),
        bounds
      );

      expect(parsed?.activeStepIndex).toBe(1);
      expect(parsed?.scaleFactor).toBe(50);
      expect(Array.from(parsed?.checkedIngredientIds ?? [])).toEqual(["ing-1"]);
      expect(Array.from(parsed?.checkedStepOutputIds ?? [])).toEqual(["use-1"]);
    });

    it("defaults malformed cook progress values", () => {
      const parsed = parseCookProgressSnapshot(
        JSON.stringify({
          version: 1,
          activeStepIndex: -3,
          scaleFactor: "not-a-number",
          checkedIngredientIds: "ing-1",
          checkedStepOutputIds: "use-1",
        }),
        bounds
      );

      expect(parsed?.activeStepIndex).toBe(0);
      expect(parsed?.scaleFactor).toBe(1);
      expect(parsed?.checkedIngredientIds.size).toBe(0);
      expect(parsed?.checkedStepOutputIds.size).toBe(0);
    });

    it("treats unavailable cook progress storage as empty", () => {
      const originalWindow = window;
      vi.stubGlobal("window", {
        localStorage: {
          getItem() {
            throw new Error("storage unavailable");
          },
          setItem() {
            throw new Error("storage unavailable");
          },
        },
      });

      try {
        expect(readCookProgress("recipe-1", bounds)).toBeNull();
        expect(() => writeCookProgress("recipe-1", {
          activeStepIndex: 0,
          activeStepId: null,
          scaleFactor: 1,
          checkedIngredientIds: new Set(),
          checkedStepOutputIds: new Set(),
        })).not.toThrow();
      } finally {
        vi.stubGlobal("window", originalWindow);
      }
    });

    it("treats missing window storage as empty", () => {
      const originalWindow = window;
      vi.stubGlobal("window", undefined);

      try {
        expect(readCookProgress("recipe-1", bounds)).toBeNull();
        expect(() => writeCookProgress("recipe-1", {
          activeStepIndex: 0,
          activeStepId: null,
          scaleFactor: 1,
          checkedIngredientIds: new Set(),
          checkedStepOutputIds: new Set(),
        })).not.toThrow();
      } finally {
        vi.stubGlobal("window", originalWindow);
      }
    });

    it("ignores invalid stored cook progress payloads", () => {
      expect(parseCookProgressSnapshot(null, bounds)).toBeNull();
      expect(parseCookProgressSnapshot("{", bounds)).toBeNull();
      expect(parseCookProgressSnapshot(JSON.stringify({ version: 0 }), bounds)).toBeNull();
      expect(parseCookProgressSnapshot(JSON.stringify(null), bounds)).toBeNull();
    });
  });

  describe("meta", () => {
    it("returns recipe share metadata with Spoonjoy's PNG card when the recipe has no photo", () => {
      expect(
        meta({
          data: {
            recipe: {
              title: "Charred Tomato Toast",
              description: "A fast lunch with real crunch.",
              chef: { username: "ari" },
            },
            canonicalUrl: "https://spoonjoy.app/recipes/recipe-1",
            ogImageUrl: "https://spoonjoy.app/og/spoonjoy-home.png",
          },
        } as any),
      ).toEqual([
        { title: "Charred Tomato Toast Recipe - Spoonjoy" },
        { name: "description", content: "A fast lunch with real crunch." },
        { property: "og:site_name", content: "Spoonjoy" },
        { property: "og:type", content: "article" },
        { property: "og:title", content: "Charred Tomato Toast" },
        { property: "og:description", content: "A fast lunch with real crunch." },
        { property: "og:url", content: "https://spoonjoy.app/recipes/recipe-1" },
        { property: "og:image", content: "https://spoonjoy.app/og/spoonjoy-home.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:type", content: "image/png" },
        { name: "twitter:image", content: "https://spoonjoy.app/og/spoonjoy-home.png" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Charred Tomato Toast" },
        { name: "twitter:description", content: "A fast lunch with real crunch." },
        { tagName: "link", rel: "canonical", href: "https://spoonjoy.app/recipes/recipe-1" },
      ]);
    });

    it("emits Recipe JSON-LD when the loader provides it", () => {
      const result = meta({
        data: {
          recipe: {
            title: "Charred Tomato Toast",
            description: "x",
            chef: { username: "ari" },
          },
          canonicalUrl: "https://spoonjoy.app/recipes/recipe-1",
          ogImageUrl: "https://spoonjoy.app/og/recipes/recipe-1.png",
          recipeJsonLd: { "@type": "Recipe", name: "Charred Tomato Toast" },
        },
      } as any);
      expect(result).toContainEqual({
        "script:ld+json": { "@type": "Recipe", name: "Charred Tomato Toast" },
      });
    });

    it("falls back to chef attribution and placeholder metadata", () => {
      expect(
        meta({
          data: {
            recipe: {
              title: "Plain Rice",
              description: "   ",
              chef: { username: "rowan" },
            },
            canonicalUrl: "https://spoonjoy.app/recipes/recipe-2",
            ogImageUrl: "https://spoonjoy.app/og/recipes/recipe-2.png",
          },
        } as any),
      ).toContainEqual({ name: "description", content: "Plain Rice, a recipe by rowan. Cook it step by step on Spoonjoy." });

      expect(meta({ data: undefined } as any)).toEqual([
        { title: "Recipe - Spoonjoy" },
        { name: "description", content: "Open this Spoonjoy recipe." },
      ]);
    });
  });

  describe("loader", () => {
    it("should return public recipe data when not logged in", async () => {
      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.id).toBe(recipeId);
      expect(result.isOwner).toBe(false);
      expect(result.isAuthenticated).toBe(false);
      expect(result.cookbooks).toEqual([]);
      expect(result.savedInCookbookIds).toEqual([]);
      expect(result.hasIngredientsInShoppingList).toBe(false);
      expect(result.canonicalUrl).toBe(`http://localhost:3000/recipes/${recipeId}`);
      expect(result.ogImageUrl).toBe("http://localhost:3000/og/spoonjoy-home.png");
      expect(result.coverImageUrl).toBeNull();
    });

    it("turns on cook-session sync only for a signed-in cook where protocol v1 is enabled", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookie = (await sessionStorage.commitSession(session)).split(";")[0];
      const load = (headers: HeadersInit, env: Record<string, string> | null) => loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env } },
        params: { id: recipeId },
      } as any);

      await expect(load({ Cookie: cookie }, { COOK_SESSION_PROTOCOL: "v1" })).resolves.toMatchObject({ cookSessionUserId: testUserId });
      await expect(load({ Cookie: cookie }, null)).resolves.toMatchObject({ cookSessionUserId: null });
      await expect(load({ Cookie: cookie }, { COOK_SESSION_PROTOCOL: "off" })).resolves.toMatchObject({ cookSessionUserId: null });
      await expect(load({}, { COOK_SESSION_PROTOCOL: "v1" })).resolves.toMatchObject({ cookSessionUserId: null });
    });

    it("returns explicit active cover display data with provenance", async () => {
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-raw.jpg",
          stylizedImageUrl: "/photos/detail-editorial.jpg",
          sourceType: "spoon",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-newer.jpg",
          sourceType: "chef-upload",
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "stylized",
          coverMode: "manual",
        },
      });

      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.coverImageUrl).toBe("/photos/detail-editorial.jpg");
      expect(result.coverProvenanceLabel).toBe("Editorial photo");
      // Link previews show the dish itself, at an absolute URL.
      expect(result.ogImageUrl).toBe("http://localhost:3000/photos/detail-editorial.jpg");
    });

    it("names the dish's photo in Recipe JSON-LD at an absolute URL, and links the chef's kitchen", async () => {
      await db.recipeStep.create({ data: { recipeId, stepNum: 1, description: "Toast the bread." } });
      const cover = await db.recipeCover.create({
        data: { recipeId, imageUrl: "/photos/json-ld.jpg", sourceType: "chef-upload" },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const load = () => loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      const result = await load();
      expect(result.recipeJsonLd).toMatchObject({
        image: "http://localhost:3000/photos/json-ld.jpg",
        author: { url: expect.stringMatching(/^http:\/\/localhost:3000\/users\//) },
      });

      // An AI-made cover still previews in shares but is not offered to Google as a photo of the dish.
      await db.recipeCover.update({ where: { id: cover.id }, data: { sourceType: "ai-placeholder" } });
      const aiResult = await load();
      expect(aiResult.ogImageUrl).toBe("http://localhost:3000/photos/json-ld.jpg");
      expect(aiResult.recipeJsonLd).not.toHaveProperty("image");
    });

    it("links no kitchen in Recipe JSON-LD for a deleted chef's recipe", async () => {
      await db.recipeStep.create({ data: { recipeId, stepNum: 1, description: "Toast the bread." } });
      const { chefId } = await db.recipe.findUniqueOrThrow({ where: { id: recipeId }, select: { chefId: true } });
      await db.user.update({ where: { id: chefId }, data: { username: DELETED_CHEF_USERNAME } });

      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipeJsonLd).toHaveProperty("author");
      expect(result.recipeJsonLd?.author).not.toHaveProperty("url");
    });

    it("returns active-cover processing data while editorialization is pending", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const headers = new Headers({ Cookie: setCookieHeader.split(";")[0] });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-raw.jpg",
          sourceImageUrl: "/photos/detail-raw.jpg",
          sourceType: "spoon",
          status: "processing",
          generationStatus: "processing",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          // Regenerated just now, so it is still a live generation rather than a stuck one.
          generationStartedAt: new Date(),
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "image",
          coverMode: "manual",
        },
      });

      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.coverImageUrl).toBe("/photos/detail-raw.jpg");
      expect(result.coverProvenanceLabel).toBe("Original photo");
      expect(result.activeCoverProcessing).toEqual({
        coverId: activeCover.id,
        activeVariant: "image",
        targetVariant: "stylized",
        status: "processing",
        generationStatus: "processing",
      });
    });

    it("shows an active cover whose generation stopped long ago as failed, not processing", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const headers = new Headers({ Cookie: setCookieHeader.split(";")[0] });
      // Its job's Worker died: the editorial pass started an hour ago and never finished.
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-raw.jpg",
          sourceImageUrl: "/photos/detail-raw.jpg",
          sourceType: "spoon",
          status: "processing",
          generationStatus: "processing",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          generationStartedAt: new Date(Date.now() - 60 * 60_000),
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: activeCover.id, activeCoverVariant: "image", coverMode: "manual" },
      });

      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // The raw photo stays the cover; only the editorial pass failed.
      expect(result.coverImageUrl).toBe("/photos/detail-raw.jpg");
      expect(result.activeCoverProcessing).toBeNull();
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: activeCover.id } })).resolves.toMatchObject({
        status: "ready",
        generationStatus: "failed",
        failureReason: "Generation stopped before it finished.",
      });
    });

    it("tracks generation-status-only processing and omits ready active covers", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const headers = new Headers({ Cookie: setCookieHeader.split(";")[0] });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-raw.jpg",
          sourceImageUrl: "/photos/detail-raw.jpg",
          sourceType: "spoon",
          status: "ready",
          generationStatus: "processing",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          // Regenerated just now, so it is still a live generation rather than a stuck one.
          generationStartedAt: new Date(),
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "image",
          coverMode: "manual",
        },
      });

      const pendingResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(pendingResult.activeCoverProcessing).toEqual({
        coverId: activeCover.id,
        activeVariant: "image",
        targetVariant: "stylized",
        status: "ready",
        generationStatus: "processing",
      });

      await db.recipeCover.update({
        where: { id: activeCover.id },
        data: { generationStatus: "succeeded" },
      });

      const readyResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(readyResult.activeCoverProcessing).toBeNull();
    });

    it("returns owner-only cover history with active variant and provenance labels", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];
      const headers = new Headers({ Cookie: cookieValue });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/detail-raw.jpg",
          stylizedImageUrl: "/photos/detail-editorial.jpg",
          sourceType: "spoon",
          status: "ready",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      const importedCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/imported.jpg",
          sourceType: "import",
          status: "ready",
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      });
      const archivedByTimestampCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/archived-by-timestamp.jpg",
          sourceType: "spoon",
          status: "ready",
          archivedAt: new Date("2026-03-01T00:00:00.000Z"),
          createdAt: new Date("2026-03-01T00:00:00.000Z"),
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "stylized",
          coverMode: "manual",
        },
      });

      const ownerResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(ownerResult.recipe.covers).toBeUndefined();
      expect(ownerResult.recipe.activeCover).toBeUndefined();
      expect(ownerResult.coverHistory).toEqual([
        expect.objectContaining({
          id: archivedByTimestampCover.id,
          archivedAt: "2026-03-01T00:00:00.000Z",
          variants: [
            expect.objectContaining({
              variant: "image",
              imageUrl: "/photos/archived-by-timestamp.jpg",
              provenanceLabel: "Original photo",
              isActive: false,
            }),
          ],
        }),
        expect.objectContaining({
          id: importedCover.id,
          archivedAt: null,
          isActive: false,
          variants: [
            expect.objectContaining({
              variant: "image",
              imageUrl: "/photos/imported.jpg",
              provenanceLabel: "Imported photo",
              isActive: false,
            }),
          ],
        }),
        expect.objectContaining({
          id: activeCover.id,
          archivedAt: null,
          isActive: true,
          activeVariant: "stylized",
          variants: [
            expect.objectContaining({
              variant: "image",
              imageUrl: "/photos/detail-raw.jpg",
              provenanceLabel: "Original photo",
              isActive: false,
            }),
            expect.objectContaining({
              variant: "stylized",
              imageUrl: "/photos/detail-editorial.jpg",
              provenanceLabel: "Editorial photo",
              isActive: true,
            }),
          ],
        }),
      ]);

      const publicResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);
      expect(publicResult.coverHistory).toEqual([]);
      expect(publicResult.recipe.covers).toBeUndefined();
      expect(publicResult.recipe.activeCover).toBeUndefined();
    });

    it("returns owner-only spoon image sources for cover creation", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];
      const headers = new Headers({ Cookie: cookieValue });
      const photoSpoon = await db.recipeSpoon.create({
        data: {
          recipeId,
          chefId: otherUserId,
          photoUrl: "/photos/spoons/keeper.jpg",
          note: "good one",
          cookedAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      });
      await db.recipeSpoon.create({
        data: { recipeId, chefId: otherUserId, note: "no photo" },
      });
      await db.recipeSpoon.create({
        data: {
          recipeId,
          chefId: otherUserId,
          photoUrl: "/photos/spoons/deleted.jpg",
          deletedAt: new Date("2026-02-02T00:00:00.000Z"),
        },
      });

      const ownerResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers }),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(ownerResult.spoonImages).toEqual([
        expect.objectContaining({
          id: photoSpoon.id,
          photoUrl: "/photos/spoons/keeper.jpg",
          chef: expect.objectContaining({ id: otherUserId }),
        }),
      ]);

      const publicResult = await loader({
        request: new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);
      expect(publicResult.spoonImages).toEqual([]);
    });

    it("should return recipe data when logged in as owner", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe).toBeDefined();
      expect(result.recipe.id).toBe(recipeId);
      expect(result.isOwner).toBe(true);
    });

    it("should return isOwner false when logged in as non-owner", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", otherUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe).toBeDefined();
      expect(result.isOwner).toBe(false);
    });

    it("should throw 404 for non-existent recipe", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/recipes/nonexistent-id", { headers });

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

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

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

    it("should include recipe steps and ingredients", async () => {
      const unit = await db.unit.create({ data: { name: "cup_" + faker.string.alphanumeric(6) } });
      const ingredientRef = await db.ingredientRef.create({ data: { name: "flour_" + faker.string.alphanumeric(6) } });

      const step = await db.recipeStep.create({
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

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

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

    it("should include step output uses (usingSteps) in recipe data", async () => {
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Chop vegetables",
          stepTitle: "Prep veggies",
        },
      });

      // Create step 2 that uses step 1's output
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Saute the chopped vegetables",
          stepTitle: "Cook veggies",
        },
      });

      // Create step output use: step 2 uses output of step 1
      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 1,
          inputStepNum: 2,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.steps).toHaveLength(2);

      // Step 1 should have no usingSteps (it doesn't use any previous step)
      expect(result.recipe.steps[0].usingSteps).toHaveLength(0);

      // Step 2 should have one usingSteps entry pointing to step 1
      expect(result.recipe.steps[1].usingSteps).toHaveLength(1);
      expect(result.recipe.steps[1].usingSteps[0].outputStepNum).toBe(1);
      expect(result.recipe.steps[1].usingSteps[0].outputOfStep.stepNum).toBe(1);
      expect(result.recipe.steps[1].usingSteps[0].outputOfStep.stepTitle).toBe("Prep veggies");
    });

    it("should include multiple step output uses when a step depends on multiple previous steps", async () => {
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Cook rice",
          stepTitle: "Rice prep",
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Prepare sauce",
          stepTitle: "Sauce prep",
        },
      });

      // Create step 3 that uses both step 1 and step 2
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 3,
          description: "Combine rice and sauce",
          stepTitle: null,
        },
      });

      // Step 3 uses step 1
      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 1,
          inputStepNum: 3,
        },
      });

      // Step 3 uses step 2
      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 2,
          inputStepNum: 3,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.steps).toHaveLength(3);

      // Steps 1 and 2 have no dependencies
      expect(result.recipe.steps[0].usingSteps).toHaveLength(0);
      expect(result.recipe.steps[1].usingSteps).toHaveLength(0);

      // Step 3 depends on both step 1 and step 2
      expect(result.recipe.steps[2].usingSteps).toHaveLength(2);
      // Should be ordered by outputStepNum ascending
      expect(result.recipe.steps[2].usingSteps[0].outputStepNum).toBe(1);
      expect(result.recipe.steps[2].usingSteps[0].outputOfStep.stepTitle).toBe("Rice prep");
      expect(result.recipe.steps[2].usingSteps[1].outputStepNum).toBe(2);
      expect(result.recipe.steps[2].usingSteps[1].outputOfStep.stepTitle).toBe("Sauce prep");
    });

    it("should include usingSteps with null stepTitle", async () => {
      // Create step 1 with no title
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Do something",
          stepTitle: null,
        },
      });

      // Create step 2 that uses step 1
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 2,
          description: "Use the result",
        },
      });

      await db.stepOutputUse.create({
        data: {
          recipeId,
          outputStepNum: 1,
          inputStepNum: 2,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.recipe.steps[1].usingSteps).toHaveLength(1);
      expect(result.recipe.steps[1].usingSteps[0].outputOfStep.stepNum).toBe(1);
      expect(result.recipe.steps[1].usingSteps[0].outputOfStep.stepTitle).toBeNull();
    });

    it("should handle single-step recipe with empty usingSteps array", async () => {
      // Create a single step (step 1 can never have dependencies)
      await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "The only step in this recipe",
          stepTitle: "Solo Step",
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Single-step recipe should have exactly one step
      expect(result.recipe.steps).toHaveLength(1);
      // Step 1 cannot have any dependencies (no previous steps exist)
      expect(result.recipe.steps[0].usingSteps).toHaveLength(0);
      expect(result.recipe.steps[0].stepNum).toBe(1);
      expect(result.recipe.steps[0].stepTitle).toBe("Solo Step");
    });

    it("should return savedInCookbookIds when recipe is saved in cookbooks", async () => {
      // Create two cookbooks for the user
      const cookbook1 = await db.cookbook.create({
        data: {
          title: "First Cookbook " + faker.string.alphanumeric(6),
          authorId: testUserId,
        },
      });
      const cookbook2 = await db.cookbook.create({
        data: {
          title: "Second Cookbook " + faker.string.alphanumeric(6),
          authorId: testUserId,
        },
      });

      // Add recipe to the first cookbook only
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook1.id,
          recipeId: recipeId,
          addedById: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Should return both cookbooks
      expect(result.cookbooks).toHaveLength(2);

      // Should return the cookbook ID where recipe is saved
      expect(result.savedInCookbookIds).toContain(cookbook1.id);
      expect(result.savedInCookbookIds).not.toContain(cookbook2.id);
    });

    it("should mark hasIngredientsInShoppingList true when all recipe ingredients exist in list", async () => {
      const step = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Mix",
        },
      });
      const unit = await db.unit.create({ data: { name: "cup_match_" + faker.string.alphanumeric(6) } });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "sugar_match_" + faker.string.alphanumeric(6) },
      });
      await db.ingredient.create({
        data: {
          recipeId,
          stepNum: step.stepNum,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 2,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];
      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });
      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.hasIngredientsInShoppingList).toBe(true);
    });

    it("should mark hasIngredientsInShoppingList false when recipe ingredients are missing from list", async () => {
      const step = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Mix",
        },
      });
      const requiredUnit = await db.unit.create({
        data: { name: "cup_missing_" + faker.string.alphanumeric(6) },
      });
      const differentUnit = await db.unit.create({
        data: { name: "tbsp_missing_" + faker.string.alphanumeric(6) },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "flour_missing_" + faker.string.alphanumeric(6) },
      });
      await db.ingredient.create({
        data: {
          recipeId,
          stepNum: step.stepNum,
          quantity: 2,
          unitId: requiredUnit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: differentUnit.id,
          quantity: 2,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];
      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });
      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.hasIngredientsInShoppingList).toBe(false);
    });

    it("should not match shopping list ingredients when only the list item has a null unit", async () => {
      const step = await db.recipeStep.create({
        data: {
          recipeId,
          stepNum: 1,
          description: "Mix",
        },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "vanilla_null_unit_" + faker.string.alphanumeric(6) },
      });
      const unit = await db.unit.create({
        data: { name: "tsp_null_list_" + faker.string.alphanumeric(6) },
      });
      await db.ingredient.create({
        data: {
          recipeId,
          stepNum: step.stepNum,
          quantity: 1,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: null,
          quantity: 1,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];
      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, { headers });
      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result.hasIngredientsInShoppingList).toBe(false);
    });
  });

  describe("action", () => {
    async function createFormRequest(
      formFields: Record<string, string | File>,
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

      return new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, {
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
          params: { id: recipeId },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should throw 403 when non-owner tries to delete", async () => {
      const request = await createFormRequest({ intent: "delete" }, otherUserId);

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

    it("should soft delete recipe and redirect", async () => {
      const request = await createFormRequest({ intent: "delete" }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/recipes");

      // Verify recipe was soft deleted (not hard deleted)
      const recipe = await db.recipe.findUnique({ where: { id: recipeId } });
      expect(recipe).not.toBeNull();
      expect(recipe?.deletedAt).not.toBeNull();
    });

    it("sets the active recipe cover variant for the owner", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          stylizedImageUrl: "/photos/editorial.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      const request = await createFormRequest(
        { intent: "setRecipeCover", coverId: cover.id, variant: "stylized" },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true, intent: "setRecipeCover" });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: cover.id,
        activeCoverVariant: "stylized",
        coverMode: "manual",
      });
    });

    it("sets an explicit no-cover state for the owner", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const request = await createFormRequest(
        { intent: "setRecipeNoCover", confirmNoCover: "true" },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true, intent: "setRecipeNoCover" });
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
    });

    it("creates a Spoon-backed first photo cover and queues editorialization by default", async () => {
      const waitUntil = vi.fn();
      const request = await createFormRequest(
        {
          intent: "createFirstPhotoCover",
          photo: makePngFile("finished-pasta.png"),
          postAsSpoon: "true",
          generateEditorial: "true",
          activateWhenReady: "true",
          note: "Ate this for Tuesday dinner.",
          nextTime: "More lemon.",
          cookedAt: "2026-07-15T02:30:00.000Z",
          promptAddition: "brighter window light",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual(expect.objectContaining({
        success: true,
        intent: "createFirstPhotoCover",
        spoon: expect.objectContaining({ id: expect.any(String) }),
        coverId: expect.any(String),
      }));
      const spoon = await db.recipeSpoon.findUniqueOrThrow({
        where: { id: result.spoon.id },
      });
      expect(spoon).toMatchObject({
        recipeId,
        chefId: testUserId,
        note: "Ate this for Tuesday dinner.",
        nextTime: "More lemon.",
      });
      expect(spoon.cookedAt.toISOString()).toBe("2026-07-15T02:30:00.000Z");
      expect(spoon.photoUrl).toMatch(/^data:image\/png;base64,/);

      const cover = await db.recipeCover.findUniqueOrThrow({
        where: { id: result.coverId },
      });
      expect(cover).toMatchObject({
        recipeId,
        imageUrl: spoon.photoUrl,
        sourceImageUrl: spoon.photoUrl,
        sourceType: "spoon",
        sourceSpoonId: spoon.id,
        createdById: testUserId,
        status: "processing",
        generationStatus: "processing",
        promptAddition: "brighter window light",
      });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: cover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await backgroundWork(waitUntil);
    });

    it("rejects cover activation from non-owners", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      const request = await createFormRequest(
        { intent: "setRecipeCover", coverId: cover.id, variant: "image" },
        otherUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(403);
        return true;
      });
    });

    it("validates owner cover activation and no-cover confirmation fields", async () => {
      for (const form of [
        { intent: "setRecipeCover", variant: "image" },
        { intent: "setRecipeCover", coverId: "cover-1", variant: "poster" },
        { intent: "setRecipeNoCover" },
      ]) {
        const request = await createFormRequest(form, testUserId);
        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: { id: recipeId },
          } as any),
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(400);
          return true;
        });
      }
    });

    it("creates a processing cover candidate from a recipe spoon photo", async () => {
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/active.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "image",
          coverMode: "manual",
        },
      });
      const spoon = await db.recipeSpoon.create({
        data: {
          recipeId,
          chefId: otherUserId,
          photoUrl: "/photos/spoons/source.jpg",
        },
      });
      const waitUntil = vi.fn();
      const request = await createFormRequest(
        {
          intent: "createCoverFromSpoon",
          spoonId: spoon.id,
          activateWhenReady: "true",
          promptAddition: "  brighten   herbs\nand keep the plate  ",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual(expect.objectContaining({ success: true, intent: "createCoverFromSpoon" }));
      const cover = await db.recipeCover.findFirstOrThrow({
        where: { recipeId, sourceSpoonId: spoon.id },
      });
      expect(cover).toMatchObject({
        imageUrl: "/photos/spoons/source.jpg",
        sourceImageUrl: "/photos/spoons/source.jpg",
        sourceType: "spoon",
        sourceSpoonId: spoon.id,
        createdById: testUserId,
        status: "processing",
        generationStatus: "processing",
        promptAddition: "brighten herbs and keep the plate",
      });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: activeCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await backgroundWork(waitUntil);
    });

    it("generates an AI placeholder cover candidate from web Photo Studio controls", async () => {
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/active.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "image",
          coverMode: "manual",
        },
      });
      const waitUntil = vi.fn();
      const request = await createFormRequest(
        {
          intent: "generateRecipeCoverPlaceholder",
          activateWhenReady: "true",
          promptAddition: "  warm   light\nwith crispy edges  ",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual(expect.objectContaining({
        success: true,
        intent: "generateRecipeCoverPlaceholder",
        coverId: expect.any(String),
      }));
      const cover = await db.recipeCover.findUniqueOrThrow({
        where: { id: result.coverId },
      });
      expect(cover).toMatchObject({
        recipeId,
        imageUrl: "",
        sourceImageUrl: null,
        sourceType: "ai-placeholder",
        sourceSpoonId: null,
        createdById: testUserId,
        status: "processing",
        generationStatus: "processing",
        promptAddition: "warm light with crispy edges",
      });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: activeCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await backgroundWork(waitUntil);
    });

    it("runs AI placeholder generation synchronously when waitUntil is unavailable", async () => {
      const request = await createFormRequest(
        {
          intent: "generateRecipeCoverPlaceholder",
          promptAddition: "  moody   marble\ncounter  ",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual(expect.objectContaining({
        success: true,
        intent: "generateRecipeCoverPlaceholder",
        coverId: expect.any(String),
      }));
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: result.coverId } }))
        .resolves.toMatchObject({
          recipeId,
          sourceType: "ai-placeholder",
          status: "failed",
          generationStatus: "failed",
          failureReason: "missing_image_provider_config",
          promptAddition: "moody marble counter",
        });
    });

    it("rejects deleted spoon photos as cover sources", async () => {
      const spoon = await db.recipeSpoon.create({
        data: {
          recipeId,
          chefId: otherUserId,
          photoUrl: "/photos/spoons/deleted-source.jpg",
          deletedAt: new Date("2026-02-02T00:00:00.000Z"),
        },
      });
      const request = await createFormRequest(
        { intent: "createCoverFromSpoon", spoonId: spoon.id },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("requires a spoon id before creating a cover from a spoon photo", async () => {
      const request = await createFormRequest(
        { intent: "createCoverFromSpoon" },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(400);
        return true;
      });
    });

    it("queues regeneration for an existing cover without changing the active cover immediately", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          stylizedImageUrl: "/photos/old-editorial.jpg",
          sourceImageUrl: "/photos/source.jpg",
          sourceType: "chef-upload",
          status: "ready",
          generationStatus: "succeeded",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const waitUntil = vi.fn();
      const request = await createFormRequest(
        {
          intent: "regenerateRecipeCover",
          coverId: cover.id,
          activateWhenReady: "true",
          promptAddition: "  less   shadow\nmore basil  ",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      // The cover has an editorial image, so the regeneration fills a new child cover and the
      // cover keeps "/photos/old-editorial.jpg" (it used to be overwritten).
      const child = await db.recipeCover.findFirstOrThrow({ where: { parentCoverId: cover.id } });
      expect(result).toEqual({ success: true, intent: "regenerateRecipeCover", coverId: child.id });
      expect(child).toMatchObject({
        status: "processing",
        generationStatus: "processing",
        failureReason: null,
        promptAddition: "less shadow more basil",
        sourceImageUrl: "/photos/source.jpg",
      });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }))
        .resolves.toMatchObject({
          stylizedImageUrl: "/photos/old-editorial.jpg",
          status: "ready",
          generationStatus: "succeeded",
          parentCoverId: null,
        });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: cover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await backgroundWork(waitUntil);
    });

    it("requires a cover id before regenerating a cover", async () => {
      const request = await createFormRequest(
        { intent: "regenerateRecipeCover" },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(400);
        return true;
      });
    });

    it("rejects regeneration for a missing cover", async () => {
      const request = await createFormRequest(
        { intent: "regenerateRecipeCover", coverId: "missing-cover" },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("rejects regeneration when a cover has no saved source image", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "",
          sourceType: "spoon",
          status: "ready",
          generationStatus: "failed",
        },
      });
      const request = await createFormRequest(
        { intent: "regenerateRecipeCover", coverId: cover.id },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(400);
        return true;
      });
    });

    it("allows failed cover generation to be retried from the saved source image", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceImageUrl: "/photos/source.jpg",
          sourceType: "spoon",
          status: "ready",
          generationStatus: "failed",
          failureReason: "quota_exhausted",
        },
      });
      const waitUntil = vi.fn();
      const request = await createFormRequest(
        { intent: "regenerateRecipeCover", coverId: cover.id },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null, ctx: { waitUntil } } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true, intent: "regenerateRecipeCover", coverId: cover.id });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }))
        .resolves.toMatchObject({
          status: "processing",
          generationStatus: "processing",
          failureReason: null,
          sourceImageUrl: "/photos/source.jpg",
        });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await backgroundWork(waitUntil);
    });

    it("rejects regeneration for archived covers", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceImageUrl: "/photos/source.jpg",
          sourceType: "spoon",
          status: "archived",
          generationStatus: "succeeded",
          archivedAt: new Date("2026-02-02T00:00:00.000Z"),
        },
      });
      const request = await createFormRequest(
        { intent: "regenerateRecipeCover", coverId: cover.id },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(400);
        return true;
      });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }))
        .resolves.toMatchObject({ status: "archived", archivedAt: expect.any(Date) });
    });

    it("requires an explicit replacement or no-cover confirmation when archiving the active cover", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const request = await createFormRequest(
        { intent: "archiveRecipeCover", coverId: cover.id },
        testUserId,
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: { id: recipeId },
        } as any),
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(400);
        return true;
      });
    });

    it("archives the active cover when no-cover is explicitly confirmed", async () => {
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: cover.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const request = await createFormRequest(
        { intent: "archiveRecipeCover", coverId: cover.id, confirmNoCover: "true" },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true, intent: "archiveRecipeCover" });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: cover.id } }))
        .resolves.toMatchObject({ status: "archived", archivedAt: expect.any(Date) });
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
    });

    it("archives the active cover and activates an explicit replacement", async () => {
      const active = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/active.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });
      const replacement = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/replacement.jpg",
          sourceType: "import",
          status: "ready",
        },
      });
      await db.recipe.update({
        where: { id: recipeId },
        data: { activeCoverId: active.id, activeCoverVariant: "image", coverMode: "manual" },
      });
      const request = await createFormRequest(
        {
          intent: "archiveRecipeCover",
          coverId: active.id,
          replacementCoverId: replacement.id,
          replacementVariant: "image",
        },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true, intent: "archiveRecipeCover" });
      await expect(db.recipeCover.findUniqueOrThrow({ where: { id: active.id } }))
        .resolves.toMatchObject({ status: "archived", archivedAt: expect.any(Date) });
      await expect(
        db.recipe.findUniqueOrThrow({
          where: { id: recipeId },
          select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
        }),
      ).resolves.toEqual({
        activeCoverId: replacement.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      });
    });

    it("requires an archive cover id and validates replacement variants", async () => {
      const replacement = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/replacement.jpg",
          sourceType: "chef-upload",
          status: "ready",
        },
      });

      for (const form of [
        { intent: "archiveRecipeCover" },
        {
          intent: "archiveRecipeCover",
          coverId: replacement.id,
          replacementCoverId: "other-cover",
          replacementVariant: "poster",
        },
      ]) {
        const request = await createFormRequest(form, testUserId);
        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: { id: recipeId },
          } as any),
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(400);
          return true;
        });
      }
    });

    it("rejects cover source, regeneration, and archive actions from non-owners", async () => {
      const spoon = await db.recipeSpoon.create({
        data: {
          recipeId,
          chefId: otherUserId,
          photoUrl: "/photos/spoons/source.jpg",
        },
      });
      const cover = await db.recipeCover.create({
        data: {
          recipeId,
          imageUrl: "/photos/raw.jpg",
          sourceImageUrl: "/photos/source.jpg",
          sourceType: "spoon",
          status: "ready",
        },
      });

      for (const form of [
        { intent: "createCoverFromSpoon", spoonId: spoon.id },
        { intent: "regenerateRecipeCover", coverId: cover.id },
        { intent: "archiveRecipeCover", coverId: cover.id },
      ]) {
        const request = await createFormRequest(form, otherUserId);
        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: { id: recipeId },
          } as any),
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(403);
          return true;
        });
      }
    });

    it("should throw 404 for non-existent recipe", async () => {
      const request = await createFormRequest({ intent: "delete" }, testUserId);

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

    it("should return null for unknown intent", async () => {
      const request = await createFormRequest({ intent: "unknown" }, testUserId);

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(response).toBeNull();
    });

    it("should throw 404 for soft-deleted recipe in action", async () => {
      // Soft delete the recipe
      await db.recipe.update({
        where: { id: recipeId },
        data: { deletedAt: new Date() },
      });

      const request = await createFormRequest({ intent: "delete" }, testUserId);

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

    it("creates cookbook, saves recipe, and returns created cookbook for immediate UI reflection", async () => {
      const request = await createFormRequest(
        { intent: "createCookbookAndSave", title: "Fresh Saves" },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual(
        expect.objectContaining({
          success: true,
          newCookbook: expect.objectContaining({ title: "Fresh Saves" }),
        })
      );

      const cookbookId = (result as { newCookbook: { id: string } }).newCookbook.id;
      const recipeInCookbook = await db.recipeInCookbook.findUnique({
        where: {
          cookbookId_recipeId: {
            cookbookId,
            recipeId,
          },
        },
      });
      expect(recipeInCookbook).not.toBeNull();
    });

    it("maps a cutover trigger while creating and saving and rolls back the new cookbook", async () => {
      const title = "Cutover Cookbook " + faker.string.alphanumeric(6);
      await installRecipeDetailAbortTrigger("RecipeInCookbook", "INSERT");
      const request = await createFormRequest(
        { intent: "createCookbookAndSave", title },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.cookbook.count({ where: { authorId: testUserId, title } }),
      ).resolves.toBe(0);
      await expect(
        db.recipeInCookbook.count({ where: { recipeId } }),
      ).resolves.toBe(0);
    });

    it("rethrows an unrelated failure while creating and saving a cookbook", async () => {
      await installRecipeDetailAbortTrigger(
        "RecipeInCookbook",
        "INSERT",
        "ordinary_create_cookbook_failure",
      );

      await expect(action({
        request: await createFormRequest(
          { intent: "createCookbookAndSave", title: "Ordinary failure cookbook" },
          testUserId,
        ),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any)).rejects.toMatchObject({ code: "P2003" });
    });

    it("answers 400 when a new cookbook's title breaks the community rules", async () => {
      const result = await action({
        request: await createFormRequest({ intent: "createCookbookAndSave", title: "porn picks" }, testUserId),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toMatchObject({
        data: { error: OBJECTIONABLE_CONTENT_MESSAGE, intent: "createCookbookAndSave" },
        init: { status: 400 },
      });
      await expect(db.cookbook.count({ where: { authorId: testUserId } })).resolves.toBe(0);
    });

    it("answers 400 with the error when creating a cookbook with a title the user already has", async () => {
      const title = "Taken Cookbook " + faker.string.alphanumeric(6);
      await db.cookbook.create({ data: { title, authorId: testUserId } });

      const result = await action({
        request: await createFormRequest({ intent: "createCookbookAndSave", title }, testUserId),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toMatchObject({
        type: "DataWithResponseInit",
        data: { error: "You already have a cookbook with this title", intent: "createCookbookAndSave" },
        init: { status: 400 },
      });
      await expect(db.cookbook.count({ where: { authorId: testUserId, title } })).resolves.toBe(1);
      await expect(db.recipeInCookbook.count({ where: { recipeId } })).resolves.toBe(0);
    });

    it.each([
      ["a blank", "   "],
      ["a missing", null],
    ])("answers 400 with the error, instead of throwing, when creating a cookbook with %s title", async (_label, title) => {
      const fields: Record<string, string> = { intent: "createCookbookAndSave" };
      if (title !== null) fields.title = title;
      const cookbooksBefore = await db.cookbook.count({ where: { authorId: testUserId } });

      const result = await action({
        request: await createFormRequest(fields, testUserId),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toMatchObject({
        type: "DataWithResponseInit",
        data: { error: "Title is required", intent: "createCookbookAndSave" },
        init: { status: 400 },
      });
      await expect(db.cookbook.count({ where: { authorId: testUserId } })).resolves.toBe(cookbooksBefore);
      await expect(db.recipeInCookbook.count({ where: { recipeId } })).resolves.toBe(0);
    });
  });

  describe("create cookbook reflection state", () => {
    it("adds new cookbook and marks it as saved immediately in local UI state", () => {
      const state = applyCreatedCookbookState(
        [{ id: "cb-existing", title: "Existing" }],
        new Set<string>(),
        { id: "cb-new", title: "Brand New" }
      );

      expect(state.cookbooks.map((cookbook) => cookbook.id)).toEqual(["cb-new", "cb-existing"]);
      expect(state.savedCookbookIds.has("cb-new")).toBe(true);
    });

    it("does not duplicate an existing cookbook when reflecting created state", () => {
      const existingCookbooks = [{ id: "cb-existing", title: "Existing" }];

      const state = applyCreatedCookbookState(
        existingCookbooks,
        new Set<string>(),
        { id: "cb-existing", title: "Existing" }
      );

      expect(state.cookbooks).toBe(existingCookbooks);
      expect(state.savedCookbookIds.has("cb-existing")).toBe(true);
    });
  });

  describe("component", () => {
    const settleBrowserTasks = async () => {
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      });
    };

    const exitCookMode = async (cookMode: HTMLElement) => {
      await act(async () => {
        fireEvent.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));
      });
    };

    const openSaveModalFromHeader = async () => {
      await act(async () => {
        fireEvent.click(screen.getByTestId("recipe-header-save-action"));
      });
    };

    const closeSaveModal = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Save to cookbook" })).not.toBeInTheDocument();
      });
      await settleBrowserTasks();
    };

    const saveModalMockData = {
      recipe: {
        id: "recipe-1",
        title: "Save Modal Recipe",
        description: null,
        servings: null,
        coverImageUrl: null,
        chef: { id: "user-1", username: "testchef" },
        steps: [],
      },
      isOwner: true,
      cookbooks: [{ id: "cb-1", title: "Weeknights" }],
      savedInCookbookIds: [],
    };

    const renderSaveButton = async (saved: { isOwner?: boolean; isSaved?: boolean; savedInCookbookIds?: string[] }, action?: () => unknown) => {
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => ({ ...saveModalMockData, isOwner: false, isSaved: false, ...saved }),
          action: action ? ({ request, params }) => clientAction({ request, params, serverAction: async () => action() } as never) : undefined },
      ]);
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      return screen.findByTestId("recipe-header-save-action");
    };

    it.each([
      ["a recipe that isn't saved", {}, "Save", "none"],
      ["a recipe kept in Saved", { isSaved: true }, "Saved", "currentColor"],
      ["a recipe in one of your cookbooks", { savedInCookbookIds: ["cb-1"] }, "Saved", "currentColor"],
      ["your own recipe in one of your cookbooks", { isOwner: true, savedInCookbookIds: ["cb-1"] }, "Saved", "currentColor"],
    ])("says on the page whether it is saved: %s", async (_case, saved, name, fill) => {
      const button = await renderSaveButton(saved);

      expect(button).toHaveAccessibleName(name);
      expect(button.querySelector("svg")).toHaveAttribute("fill", fill);
    });

    it("changes Save to Saved and back as cookbooks are ticked in the dialog", async () => {
      const button = await renderSaveButton({}, () => ({ success: true }));
      const user = userEvent.setup();
      await openSaveModalFromHeader();
      await user.click(await screen.findByTestId("cookbook-item-cb-1"));
      await waitFor(() => expect(button).toHaveAccessibleName("Saved"));
      await waitFor(() => expect(screen.getByTestId("cookbook-item-cb-1")).not.toHaveAttribute("aria-disabled"));
      await user.click(screen.getByTestId("cookbook-item-cb-1"));
      await waitFor(() => expect(button).toHaveAccessibleName("Save"));
      await closeSaveModal(user);
    });

    it("says in words why a cookbook change was refused while Spoonjoy is still being set up, and unticks it", async () => {
      const button = await renderSaveButton({}, () => PRODUCT_ACTIVATION_PENDING_RESPONSE);
      render(<Toaster />);
      const user = userEvent.setup();
      await openSaveModalFromHeader();
      await user.click(await screen.findByTestId("cookbook-item-cb-1"));

      expect(await screen.findByText(PRODUCT_ACTIVATION_PENDING_RESPONSE.error.message, { selector: "[data-slot='toaster-title']" })).toBeInTheDocument();
      await waitFor(() => expect(button).toHaveAccessibleName("Save"));
    });

    it("presents the save modal as Ouro UI's centred Dialog on a wide screen, with the cookbooks in its body, Create & Save in its footer, and the scroll kept", async () => {
      const user = userEvent.setup();
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => saveModalMockData,
        },
      ]);

      Object.defineProperty(window, "scrollY", {
        value: 320,
        writable: true,
        configurable: true,
      });
      const scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await openSaveModalFromHeader();

      const dialog = await screen.findByRole("dialog", { name: "Save to cookbook" });
      await settleBrowserTasks();
      // Ouro UI's Dialog: centred from 640px up, with its own title, over a backdrop.
      expect(dialog).toHaveAttribute("data-ouro", "dialog");
      expect(dialog).toHaveAttribute("data-ouro-presentation", "dialog");
      expect(within(dialog).getByRole("heading", { name: "Save to cookbook" })).toBeInTheDocument();
      expect(document.querySelector('[data-ouro="dialog-backdrop"]')).toBeTruthy();

      // The cookbooks sit in Ouro's scrolling body; Create & Save sits in its footer, outside the
      // scroll, so it stays in reach however many cookbooks there are.
      const content = dialog.querySelector("[data-ouro-dialog-content]");
      const modal = screen.getByTestId("save-modal");
      const modalBody = screen.getByTestId("save-modal-body");
      const modalFooter = screen.getByTestId("save-modal-footer");
      expect(content?.contains(modal)).toBe(true);
      expect(modal.contains(modalBody)).toBe(true);
      expect(modalBody.contains(screen.getByTestId("cookbook-item-cb-1"))).toBe(true);
      expect(dialog.contains(modalFooter)).toBe(true);
      expect(content?.contains(modalFooter)).toBe(false);
      expect(modalFooter.contains(screen.getByTestId("create-cookbook-button"))).toBe(true);
      expect(screen.getByLabelText("Create new cookbook")).toBeInTheDocument();

      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(scrollToSpy).not.toHaveBeenCalled();

      await closeSaveModal(user);
      scrollToSpy.mockRestore();
    });

    // On a screen 640px or wider (an iPad, or a phone in landscape) the Save dialog is centred, and
    // Save opens it controlled (open/onOpenChange) for the sign-in redirect in handleOpenSaveModal.
    // Ouro UI v0.3.0 reads the press that opened a controlled Dialog from the document: after a touch
    // or pen tap it focuses the popup, so no software keyboard rises for "Create new cookbook"; after
    // a keyboard press it focuses the first control. (Ouro UI v0.1.0 focused the first control after
    // a tap too; this test pinned that gap until the upgrade.)
    const tapSaveInHeader = async () => {
      const save = screen.getByTestId("recipe-header-save-action");
      await act(async () => {
        fireEvent.pointerDown(save, { pointerType: "touch" });
        fireEvent.click(save, { detail: 1 });
      });
    };
    const pressSaveInHeaderWithKeyboard = async () => {
      const save = screen.getByTestId("recipe-header-save-action");
      await act(async () => {
        fireEvent.keyDown(save, { key: "Enter" });
        fireEvent.click(save, { detail: 0 });
      });
    };

    it.each([
      { cookbooks: [{ id: "cb-1", title: "Weeknights" }], label: "with cookbooks" },
      { cookbooks: [], label: "with no cookbooks" },
    ])("focuses the wide-screen save dialog itself when a tap opens it, $label", async ({ cookbooks }) => {
      const user = userEvent.setup();
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({ ...saveModalMockData, cookbooks }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await tapSaveInHeader();

      const dialog = await screen.findByRole("dialog", { name: "Save to cookbook" });
      await settleBrowserTasks();
      expect(dialog).toHaveAttribute("data-ouro-presentation", "dialog");
      await waitFor(() => {
        expect(document.activeElement).toBe(dialog);
      });

      await closeSaveModal(user);
    });

    it.each([
      { cookbooks: [{ id: "cb-1", title: "Weeknights" }], focused: "cookbook-item-cb-1" },
      // With no cookbooks the content has no control, so HX's Dialog focuses the footer's new-cookbook
      // field, which Return cannot press, before its Close button (Ouro UI v1.3.62).
      { cookbooks: [], focused: "new-cookbook-input" },
    ])("focuses $focused when a keyboard press opens the wide-screen save dialog", async ({ cookbooks, focused }) => {
      const user = userEvent.setup();
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({ ...saveModalMockData, cookbooks }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await pressSaveInHeaderWithKeyboard();

      const dialog = await screen.findByRole("dialog", { name: "Save to cookbook" });
      await settleBrowserTasks();
      expect(dialog).toHaveAttribute("data-ouro-presentation", "dialog");
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId(focused));
      });

      await closeSaveModal(user);
    });

    it("presents the save modal as a bottom sheet on a phone-width screen", async () => {
      const user = userEvent.setup();
      // Below 640px, as on a phone: Ouro UI's Dialog reads (min-width: 640px) through matchMedia.
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }));
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => saveModalMockData,
        },
      ]);

      try {
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Save Modal Recipe" });

        await openSaveModalFromHeader();

        const sheet = await screen.findByRole("dialog", { name: "Save to cookbook" });
        await settleBrowserTasks();
        expect(sheet).toHaveAttribute("data-ouro", "sheet");
        expect(within(sheet).getByTestId("save-modal-body")).toBeInTheDocument();
        expect(within(sheet).getByTestId("save-modal-footer")).toBeInTheDocument();

        await closeSaveModal(user);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("keeps save modal open after creating a cookbook and marks it saved", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Save Modal Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [{ id: "cb-1", title: "Weeknights" }],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: () => ({ success: true, newCookbook: { id: "cb-2", title: "Fresh Saves" } }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await openSaveModalFromHeader();
      await screen.findByRole("dialog", { name: "Save to cookbook" });

      await user.type(screen.getByLabelText("Create new cookbook"), "Fresh Saves");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));

      await waitFor(() => {
        expect(screen.getByRole("dialog", { name: "Save to cookbook" })).toBeInTheDocument();
      });
      const createdCookbook = await screen.findByTestId("cookbook-item-cb-2");
      expect(createdCookbook).toBeInTheDocument();
      expect(createdCookbook).toHaveAttribute("aria-pressed", "true");
      expect(createdCookbook).toHaveFocus();
      await closeSaveModal(user);
    });

    it("does not move focus to a cookbook whose Create & Save answered after the dialog closed", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Save Modal Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [{ id: "cb-1", title: "Weeknights" }],
        savedInCookbookIds: [],
      };
      let answer: (value: unknown) => void = () => {};
      const loader = vi.fn(() => mockData);
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader,
          action: () => new Promise((resolve) => {
            answer = resolve;
          }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });
      await openSaveModalFromHeader();
      await screen.findByRole("dialog", { name: "Save to cookbook" });
      await user.type(screen.getByLabelText("Create new cookbook"), "Zesty Saves");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      await closeSaveModal(user);

      // The answer lands while the dialog is closed: the page reloads its data once it has.
      answer({ success: true, newCookbook: { id: "cb-2", title: "Zesty Saves" } });
      await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
      await settleBrowserTasks();
      await openSaveModalFromHeader();
      // The new cookbook sorts after Weeknights, so the dialog's own first focus is not on it.
      const createdCookbook = await screen.findByTestId("cookbook-item-cb-2");
      await waitFor(() => expect(screen.getByRole("dialog", { name: "Save to cookbook" })).toContainElement(document.activeElement as HTMLElement));
      expect(createdCookbook).not.toHaveFocus();
      await closeSaveModal(user);
    });

    it("closes the save modal from Ouro UI's labelled Close button", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Save Modal Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: false,
        cookbooks: [{ id: "cb-1", title: "Weeknights" }],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await openSaveModalFromHeader();
      const dialog = await screen.findByRole("dialog", { name: "Save recipe" });
      await settleBrowserTasks();

      // Ouro UI's Dialog brings the Close button; on a touch screen it has a 44 px target.
      const closeButton = within(dialog).getByRole("button", { name: "Close", exact: true });
      expect(closeButton).toHaveAttribute("type", "button");

      await user.click(closeButton);
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "Save recipe" })).not.toBeInTheDocument();
      });
      await settleBrowserTasks();
    });

    it("keeps someone else's recipe in Saved without a cookbook, and goes back with a message when it wasn't kept", async () => {
      const user = userEvent.setup();
      const intents: Array<string | null> = [];
      let saved = false;
      let answer: object = { success: true };
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({
            recipe: {
              id: "recipe-1",
              title: "Friend's Soup",
              description: null,
              servings: null,
              coverImageUrl: null,
              chef: { id: "user-2", username: "friend" },
              steps: [],
            },
            isOwner: false,
            cookbooks: [],
            savedInCookbookIds: [],
            isSaved: saved,
          }),
          action: (args) => clientAction({
            ...args,
            serverAction: async () => {
              const intent = (await args.request.formData()).get("intent") as string | null;
              intents.push(intent);
              if ("success" in answer) saved = intent === "saveRecipe";
              return answer;
            },
          } as never) as never,
        },
      ]);

      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "Friend's Soup" });
      await openSaveModalFromHeader();
      const dialog = await screen.findByRole("dialog", { name: "Save recipe" });
      const toggle = within(dialog).getByRole("button", { name: "Saved recipes" });
      expect(toggle).toHaveAttribute("aria-pressed", "false");

      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(intents).toEqual(["saveRecipe"]));
      await settleBrowserTasks();
      expect(toggle).toHaveAttribute("aria-pressed", "true");

      answer = { error: "That didn't save. Try again." };
      await user.click(toggle);
      // One toast; its screen-reader announcement carries the same words.
      expect(await screen.findByText("That didn't save. Try again.", { selector: "[data-slot='toaster-title']" })).toBeInTheDocument();
      expect(intents).toEqual(["saveRecipe", "unsaveRecipe"]);
      await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
      await closeSaveModal(user);
    });

    it.each([
      [false, false], [false, true], [true, false], [true, true],
    ])("reports a refused Saved change (initially saved: %s, leave: %s)", async (saved, leave) => {
      let answer!: (result: object) => void;
      const intents: FormDataEntryValue[] = [];
      const server = vi.fn(() => new Promise<object>((resolve) => { answer = resolve; }));
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: () => <><RecipeDetail /><Link to="/elsewhere">Leave</Link></>,
          loader: () => ({
            recipe: {
              id: "recipe-1", title: "Delayed Save", description: null, servings: null, coverImageUrl: null,
              chef: { id: "user-2", username: "friend" }, steps: [],
            },
            isOwner: false, cookbooks: [], savedInCookbookIds: [], isSaved: saved,
          }),
          action: (args) => clientAction({
            ...args,
            serverAction: async () => {
              intents.push((await args.request.formData()).get("intent")!);
              return server();
            },
          } as never) as never,
        },
        { path: "/elsewhere", Component: () => <p>Another page</p> },
      ]);
      const user = userEvent.setup();
      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "Delayed Save" });
      await openSaveModalFromHeader();
      await user.click(await screen.findByRole("button", { name: "Saved recipes" }));
      await waitFor(() => expect(server).toHaveBeenCalledTimes(1));
      expect(intents).toEqual([saved ? "unsaveRecipe" : "saveRecipe"]);
      if (leave) {
        await closeSaveModal(user);
        await user.click(screen.getByRole("link", { name: "Leave" }));
        await screen.findByText("Another page");
      }
      await act(async () => answer({ error: "That change was refused." }));
      expect(await screen.findAllByText("That change was refused.", { selector: "[data-slot='toaster-title']" })).toHaveLength(1);
    });

    it("keeps the cookbook token after a lost answer and retains a changed title", async () => {
      const user = userEvent.setup();
      const sent: { token: unknown; title: unknown }[] = [];
      const answers = [
        () => Promise.reject(new TypeError("Failed to fetch")),
        async () => ({
          ...savedEarlierAnswer({ id: "new", sameForm: null }, { id: "cb-soups", name: "“Soups”", href: "/cookbooks/cb-soups" }, { intent: "createCookbookAndSave" }).data,
          newCookbook: { id: "cb-soups", title: "Soups" },
        }),
        async () => ({ success: true, newCookbook: { id: "cb-stews", title: "Stews" } }),
      ];
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: () => <><RecipeDetail /><Toaster /></>,
        loader: () => saveModalMockData,
        action: async (args) => {
          const form = await args.request.clone().formData();
          sent.push({ token: form.get("cookbookToken"), title: form.get("title") });
          return clientAction({ ...args, serverAction: answers.shift()! } as never);
        },
      }]);
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });
      await openSaveModalFromHeader();
      const title = await screen.findByLabelText("Create new cookbook");
      const create = screen.getByRole("button", { name: "Create & Save" });
      await user.type(title, "Soups");
      await user.click(create);
      await screen.findAllByText(/No answer from Spoonjoy/);
      await user.clear(title);
      await user.type(title, "Stews");
      await user.click(create);
      expect((await screen.findAllByText(/^“Soups” was saved the first time you sent this\./)).length).toBeGreaterThan(0);
      expect(await screen.findByTestId("cookbook-item-cb-soups")).toHaveAttribute("aria-pressed", "true");
      expect(title).toHaveValue("Stews");
      await user.click(create);
      expect(await screen.findByTestId("cookbook-item-cb-stews")).toHaveAttribute("aria-pressed", "true");
      expect(sent[0].token).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent[1].token).toBe(sent[0].token);
      expect(sent[2].token).not.toBe(sent[1].token);
      await closeSaveModal(user);
    });

    it("shows a failed Create & Save's error in the save modal and clears it when the title changes", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Save Modal Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [{ id: "cb-1", title: "Weeknights" }],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: ({ request, params }) => clientAction({
            request, params,
            serverAction: async () => ({ error: "You already have a cookbook with this title", intent: "createCookbookAndSave" }),
          } as never),
        },
      ]);

      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });

      await openSaveModalFromHeader();
      const dialog = await screen.findByRole("dialog", { name: "Save to cookbook" });

      const titleInput = screen.getByLabelText("Create new cookbook");
      await user.type(titleInput, "Weeknights");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));

      // The message shows under the title field, which is marked invalid and described by it.
      expect(await within(dialog).findByText("You already have a cookbook with this title")).toBeInTheDocument();
      expect(titleInput).toHaveAttribute("aria-invalid", "true");
      expect(titleInput).toHaveAccessibleDescription("You already have a cookbook with this title");
      expect(titleInput).toHaveValue("Weeknights");
      expect(screen.getByTestId("cookbook-item-cb-1")).toHaveAttribute("aria-pressed", "false");

      await user.type(titleInput, " again");
      expect(within(dialog).queryByText("You already have a cookbook with this title")).not.toBeInTheDocument();
      expect(titleInput).not.toHaveAttribute("aria-invalid", "true");

      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      expect(await within(dialog).findByText("You already have a cookbook with this title")).toBeInTheDocument();
      await waitFor(() => expect(titleInput).toHaveFocus());

      // The same refusal again, with the title untouched, is a new answer: focus returns to the field.
      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      await waitFor(() => expect(titleInput).toHaveFocus());
      expect(titleInput).toHaveAccessibleDescription("You already have a cookbook with this title");
      expect(document.querySelector("[data-slot='toaster-title']")).toBeNull();
      await closeSaveModal(user);

      // Reopening starts clean.
      await openSaveModalFromHeader();
      const reopened = await screen.findByRole("dialog", { name: "Save to cookbook" });
      expect(within(reopened).queryByText("You already have a cookbook with this title")).not.toBeInTheDocument();
      expect(within(reopened).getByLabelText("Create new cookbook")).not.toHaveAttribute("aria-invalid", "true");
      await closeSaveModal(user);
    });

    it("keeps a name edited while Create & Save is waiting and reports the earlier refusal", async () => {
      const user = userEvent.setup();
      let finish!: (value: { error: string; intent: string }) => void;
      const pending = new Promise<{ error: string; intent: string }>((resolve) => { finish = resolve; });
      const send = vi.fn(() => pending);
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: RecipeDetail,
        loader: () => ({
          recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
          isOwner: true, cookbooks: [], savedInCookbookIds: [],
        }),
        action: ({ request, params }) => clientAction({ request, params, serverAction: send } as never),
      }]);
      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "Test Recipe" });
      await openSaveModalFromHeader();
      const input = screen.getByLabelText("Create new cookbook");
      await user.type(input, "Weeknights");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      await settleBrowserTasks();
      await act(async () => { fireEvent.change(input, { target: { value: "Weeknights again" } }); });
      await act(async () => { finish({ intent: "createCookbookAndSave", error: "That name is already in use" }); });
      expect(await screen.findByText("That name is already in use", { selector: "[data-slot='toaster-title']" })).toBeInTheDocument();
      expect(input).toHaveValue("Weeknights again");
      expect(input).not.toHaveAttribute("aria-invalid", "true");
      await closeSaveModal(user);
    });

    it("keeps a name typed while Create & Save is waiting when the first cookbook is made, and says nothing", async () => {
      const user = userEvent.setup();
      let made = false;
      let finish!: (value: object) => void;
      const send = vi.fn(() => new Promise<object>((resolve) => { finish = resolve; }));
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: RecipeDetail,
        loader: () => ({
          ...saveModalMockData,
          cookbooks: made ? [{ id: "cb-1", title: "Weeknights" }, { id: "cb-2", title: "Soups" }] : saveModalMockData.cookbooks,
          savedInCookbookIds: made ? ["cb-2"] : [],
        }),
        action: ({ request, params }) => clientAction({ request, params, serverAction: send } as never),
      }]);
      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "Save Modal Recipe" });
      await openSaveModalFromHeader();
      const input = screen.getByLabelText("Create new cookbook");
      await user.type(input, "Soups");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      await settleBrowserTasks();
      await act(async () => { fireEvent.change(input, { target: { value: "Stews" } }); });
      made = true;
      await act(async () => { finish({ success: true, newCookbook: { id: "cb-2", title: "Soups" } }); });

      expect(await screen.findByRole("button", { name: "Soups" })).toHaveAttribute("aria-pressed", "true");
      expect(input).toHaveValue("Stews");
      expect(document.querySelector("[data-slot='toaster-title']")).toBeNull();
      await closeSaveModal(user);
    });

    it.each(["addToCookbook", "removeFromCookbook", "createCookbookAndSave"])(
      "reports a refused %s once after leaving the recipe",
      async (intent) => {
        const user = userEvent.setup();
        let answer!: (value: { error: string; intent: string }) => void;
        const pending = new Promise<{ error: string; intent: string }>((resolve) => { answer = resolve; });
        const started = vi.fn();
        function RecipeWithExit() {
          const navigate = useNavigate();
          return <><button onClick={() => navigate("/elsewhere")}>Leave recipe</button><RecipeDetail /></>;
        }
        const Stub = createTestRoutesStub([
          {
            path: "/recipes/:id",
            Component: RecipeWithExit,
            loader: () => ({
              recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
              isOwner: true,
              cookbooks: [{ id: "cb-1", title: "Weeknights" }],
              savedInCookbookIds: intent === "removeFromCookbook" ? ["cb-1"] : [],
            }),
            action: ({ request, params }) => clientAction({
              request, params,
              serverAction: () => { started(); return pending; },
            } as never),
          },
          { path: "/elsewhere", Component: () => <h1>Elsewhere</h1> },
        ]);
        render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
        await screen.findByRole("heading", { name: "Test Recipe" });
        await openSaveModalFromHeader();
        if (intent === "createCookbookAndSave") {
          await user.type(screen.getByLabelText("Create new cookbook"), "Weeknights");
          await user.click(screen.getByRole("button", { name: "Create & Save" }));
        } else {
          await user.click(screen.getByTestId("cookbook-item-cb-1"));
        }
        await waitFor(() => expect(started).toHaveBeenCalledOnce());
        await closeSaveModal(user);
        await user.click(screen.getByRole("button", { name: "Leave recipe" }));
        await screen.findByRole("heading", { name: "Elsewhere" });
        await act(async () => { answer({ error: "Cookbook change refused", intent }); });
        expect(await screen.findAllByText(/Cookbook change refused/, { selector: "[data-slot='toaster-title'], [data-slot='toaster-description']" })).toHaveLength(1);
      },
    );

    it("reports an earlier recipe's create refusal without marking the next recipe's field invalid", async () => {
      const user = userEvent.setup();
      let finish!: (value: { error: string; intent: string }) => void;
      const pending = new Promise<{ error: string; intent: string }>((resolve) => { finish = resolve; });
      const send = vi.fn(() => pending);
      function RecipeWithNext() {
        const navigate = useNavigate();
        return <><button onClick={() => navigate("/recipes/recipe-2")}>Next recipe</button><RecipeDetail /></>;
      }
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: RecipeWithNext,
        loader: ({ params }) => ({
          recipe: { id: params.id, title: params.id === "recipe-1" ? "First Recipe" : "Next Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
          isOwner: true, cookbooks: [{ id: "cb-1", title: "Weeknights" }],
          savedInCookbookIds: params.id === "recipe-1" ? ["cb-1"] : [],
        }),
        action: ({ request, params }) => clientAction({ request, params, serverAction: send } as never),
      }]);
      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await screen.findByRole("heading", { name: "First Recipe" });
      await openSaveModalFromHeader();
      await user.type(screen.getByLabelText("Create new cookbook"), "Weeknights");
      await user.click(screen.getByRole("button", { name: "Create & Save" }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      await closeSaveModal(user);
      await user.click(screen.getByRole("button", { name: "Next recipe" }));
      await screen.findByRole("heading", { name: "Next Recipe" });
      await openSaveModalFromHeader();
      expect(screen.getByTestId("cookbook-item-cb-1")).toHaveAttribute("aria-pressed", "false");
      await act(async () => { finish({ intent: "createCookbookAndSave", error: "That name is already in use" }); });
      expect(await screen.findByText("That name is already in use", { selector: "[data-slot='toaster-title']" })).toBeInTheDocument();
      expect(screen.getByLabelText("Create new cookbook")).not.toHaveAttribute("aria-invalid", "true");
      await closeSaveModal(user);
    });

    it.each([
      ["addToCookbook", false],
      ["removeFromCookbook", false],
      ["addToCookbook", true],
    ])(
      "restores the toggle after %s fails (network: %s) and allows another try",
      async (intent, networkFailure) => {
        const user = userEvent.setup();
        const saved = intent === "removeFromCookbook";
        let attempts = 0;
        const Stub = createTestRoutesStub([{
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({
            recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
            isOwner: true,
            cookbooks: [{ id: "cb-1", title: "Weeknights" }],
            savedInCookbookIds: saved ? ["cb-1"] : [],
          }),
          action: ({ request, params }) => clientAction({
            request, params,
            serverAction: async () => {
              attempts++;
              if (attempts === 1) {
                if (networkFailure) throw new TypeError("Failed to fetch");
                throw new Response("Unauthorized", { status: 403 });
              }
              return { success: true };
            },
          } as never),
        }]);
        render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
        await screen.findByRole("heading", { name: "Test Recipe" });
        await openSaveModalFromHeader();
        const toggle = screen.getByTestId("cookbook-item-cb-1");
        await user.click(toggle);
        const message = networkFailure
          ? /No answer from Spoonjoy/
          : /the cookbook change may not have been kept/;
        expect(await screen.findByText(message, { selector: "[data-slot='toaster-title']" })).toBeInTheDocument();
        await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", String(saved)));
        await user.click(toggle);
        await waitFor(() => expect(attempts).toBe(2));
        await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", String(!saved)));
        // What was said about the first try goes; a lost connection's message belongs to the whole app.
        if (!networkFailure) await waitFor(() => expect(screen.queryByText(message, { selector: "[data-slot='toaster-title']" })).not.toBeInTheDocument());
        await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
        await closeSaveModal(user);
      },
    );

    it("waits for one cookbook change before accepting another, without losing focus", async () => {
      const user = userEvent.setup();
      let finish!: (value: { success: boolean }) => void;
      const pending = new Promise<{ success: boolean }>((resolve) => { finish = resolve; });
      const send = vi.fn(() => pending);
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: RecipeDetail,
        loader: () => ({
          recipe: { id: "recipe-1", title: "Test Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
          isOwner: true,
          cookbooks: [{ id: "cb-1", title: "Weeknights" }],
          savedInCookbookIds: [],
        }),
        action: ({ request, params }) => clientAction({ request, params, serverAction: send } as never),
      }]);
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Test Recipe" });
      await openSaveModalFromHeader();
      const toggle = screen.getByTestId("cookbook-item-cb-1");
      await user.click(toggle);
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      await waitFor(() => expect(toggle).toHaveAttribute("aria-disabled", "true"));
      expect(toggle).not.toHaveAttribute("disabled");
      expect(toggle).toHaveFocus();
      await user.click(toggle);
      expect(send).toHaveBeenCalledOnce();
      await act(async () => { finish({ success: true }); });
      await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
      await closeSaveModal(user);
    });

    it("optimistically toggles cookbook saves from the save modal", async () => {
      const user = userEvent.setup();
      let answer!: (value: { success: boolean }) => void;
      const answered = new Promise<{ success: boolean }>((resolve) => { answer = resolve; });
      const submittedIntents: Array<{ intent: string | null; cookbookId: string | null }> = [];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Toggle Cookbook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [
          { id: "cb-unsaved", title: "Weeknights" },
          { id: "cb-saved", title: "Favorites" },
        ],
        savedInCookbookIds: ["cb-saved"],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: async ({ request, params }) => {
            const formData = await request.clone().formData();
            submittedIntents.push({
              intent: formData.get("intent")?.toString() ?? null,
              cookbookId: formData.get("cookbookId")?.toString() ?? null,
            });
            return clientAction({ request, params, serverAction: () => answered } as never);
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Toggle Cookbook Recipe" });

      await openSaveModalFromHeader();
      await screen.findByRole("dialog", { name: "Save to cookbook" });

      const unsaved = screen.getByTestId("cookbook-item-cb-unsaved");
      const saved = screen.getByTestId("cookbook-item-cb-saved");
      await user.click(unsaved);
      await waitFor(() => expect(unsaved).toHaveAttribute("aria-pressed", "true"));

      await user.click(saved);
      await waitFor(() => expect(saved).toHaveAttribute("aria-pressed", "false"));

      await waitFor(() => {
        expect(submittedIntents).toEqual([
          { intent: "addToCookbook", cookbookId: "cb-unsaved" },
          { intent: "removeFromCookbook", cookbookId: "cb-saved" },
        ]);
      });
      await act(async () => { answer({ success: true }); });
      await waitFor(() => {
        expect(unsaved).not.toHaveAttribute("aria-disabled");
        expect(saved).not.toHaveAttribute("aria-disabled");
      });
      expect(unsaved).toHaveAttribute("aria-pressed", "true");
      expect(saved).toHaveAttribute("aria-pressed", "false");
      await closeSaveModal(user);
    });

    it("prevents blank cookbook creation submissions in the save modal", async () => {
      const user = userEvent.setup();
      const submittedIntents: string[] = [];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Blank Cookbook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: async ({ request }) => {
            const formData = await request.formData();
            submittedIntents.push(formData.get("intent")?.toString() ?? "");
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Blank Cookbook Recipe" });

      await openSaveModalFromHeader();
      await screen.findByRole("dialog", { name: "Save to cookbook" });

      const form = screen.getByTestId("create-cookbook-button").closest("form");
      expect(form).not.toBeNull();
      fireEvent.submit(form!);

      expect(submittedIntents).toEqual([]);
      await closeSaveModal(user);
    });

    it("shares from the recipe header's Share action", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Shareable Recipe",
          description: "Worth sharing",
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Shareable Recipe" });

      await act(async () => {
        fireEvent.click(screen.getByTestId("recipe-header-share-action"));
      });

      expect(vi.mocked(share)).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Shareable Recipe",
          text: "Worth sharing",
        })
      );
    });

    it("shows add-to-list toast from the recipe header action", async () => {
      let submittedScaleFactor: string | null = null;
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Dock Add Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "prep",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 1,
                  unit: { name: "cup" },
                  ingredientRef: { name: "flour" },
                },
                {
                  id: "ing-2",
                  quantity: 2,
                  unit: { name: "tbsp" },
                  ingredientRef: { name: "oil" },
                },
              ],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
        {
          path: "/shopping-list",
          action: (args) => shoppingListClientAction({
            ...args,
            serverAction: async () => {
              const formData = await args.request.formData();
              submittedScaleFactor = formData.get("scaleFactor")?.toString() ?? null;
              return { success: true };
            },
          } as never) as never,
          Component: () => null,
        },
      ]);

      const user = userEvent.setup();
      render(
        <>
          <Stub initialEntries={["/recipes/recipe-1"]} />
        <Toaster /></>
      );
      await screen.findByRole("heading", { name: "Dock Add Recipe" });
      await openScale();
      await user.click(screen.getByRole("button", { name: "Increase scale" }));
      await user.click(screen.getByTestId("recipe-header-list-action"));

      expect(await screen.findByRole("dialog", { name: "2 items added at 1.25x" })).toBeInTheDocument();
      expect(submittedScaleFactor).toBe("1.25");
    });

    it("says when the list could not be saved, and taps again with the same token until an add succeeds", async () => {
      const message = "Spoonjoy's database is busy and didn't save that. Try again in a moment.";
      const tokens: string[] = [];
      const answers = [
        { intent: "addFromRecipe", error: message, errorCode: "temporarily_unavailable", retryable: true },
        { success: true, intent: "addFromRecipe" },
        // A third, distinct answer: its toast replaces the success toast, so the test can wait for it to render.
        { intent: "addFromRecipe", error: message, errorCode: "temporarily_unavailable", retryable: true },
      ];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Retry Add Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "prep",
              ingredients: [{ id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "flour" } }],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData },
        {
          path: "/shopping-list",
          action: (args) => shoppingListClientAction({
            ...args,
            serverAction: async () => {
              tokens.push((await args.request.formData()).get("writeToken")?.toString() ?? "");
              return answers[tokens.length - 1];
            },
          } as never) as never,
          Component: () => null,
        },
      ]);

      const user = userEvent.setup();
      render(
        <>
          <Stub initialEntries={["/recipes/recipe-1"]} />
        <Toaster /></>
      );
      await screen.findByRole("heading", { name: "Retry Add Recipe" });
      await user.click(screen.getByTestId("recipe-header-list-action"));
      expect(await screen.findByRole("alertdialog", { name: message })).toBeInTheDocument();
      await user.click(screen.getByTestId("recipe-header-list-action"));
      expect(await screen.findByRole("dialog", { name: "1 item added at 1x" })).toBeInTheDocument();
      await user.click(screen.getByTestId("recipe-header-list-action"));
      await waitFor(() => expect(tokens).toHaveLength(3));
      // Let the third answer render before the test ends, so its toast update lands inside act().
      await waitFor(() => expect(screen.getAllByRole("alertdialog", { name: message })).toHaveLength(2));

      expect(tokens[0]).toMatch(/^[\w-]{8,}$/);
      // The tap after the 503 is the same add; the tap after a success is a new one.
      expect(tokens[1]).toBe(tokens[0]);
      expect(tokens[2]).not.toBe(tokens[1]);
    });

    it.each([
      [{ success: true, intent: "addFromRecipe" }, "1 item added at 1x"],
      [{ retryable: true, error: "The list was not saved." }, "The list was not saved."],
    ])("reports an add after leaving the recipe: %s", async (result, message) => {
      let answer!: (result: object) => void;
      const server = vi.fn(() => new Promise<object>((resolve) => { answer = resolve; }));
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: () => <><RecipeDetail /><Link to="/elsewhere">Leave</Link></>,
          loader: () => ({
            recipe: {
              id: "recipe-1", title: "Delayed Add", description: null, servings: null, coverImageUrl: null,
              chef: { id: "user-1", username: "testchef" },
              steps: [{ id: "step-1", stepNum: 1, stepTitle: null, description: "prep",
                ingredients: [{ id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "flour" } }], usingSteps: [] }],
            },
            isOwner: true, cookbooks: [], savedInCookbookIds: [],
          }),
        },
        { path: "/elsewhere", Component: () => <p>Another page</p> },
        {
          path: "/shopping-list",
          action: (args) => shoppingListClientAction({ ...args, serverAction: server } as never) as never,
        },
      ]);
      const user = userEvent.setup();
      render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
      await user.click(await screen.findByTestId("recipe-header-list-action"));
      await waitFor(() => expect(server).toHaveBeenCalledTimes(1));
      await user.click(screen.getByRole("link", { name: "Leave" }));
      await screen.findByText("Another page");
      await act(async () => answer(result));
      expect(await screen.findAllByText(message, { selector: "[data-slot='toaster-title']" })).toHaveLength(1);
    });

    describe("a send that is still on its way", () => {
      type Send = { form: Record<string, FormDataEntryValue>; answer: (result: object) => void; fail: (error: unknown) => void };
      let sends: Send[];
      let keptIn: string[];

      // The recipe page with links away from it, on a server that answers only when the test says so.
      async function openRecipe() {
        sends = [];
        keptIn = [];
        const held = (args: { request: Request }) => async () => {
          const form = Object.fromEntries(await args.request.formData());
          return new Promise<object>((answer, fail) => sends.push({ form, answer, fail }));
        };
        const Stub = createTestRoutesStub([
          {
            path: "/recipes/:id",
            Component: () => <><RecipeDetail /><Link to="/elsewhere">Leave</Link><Link to="/recipes/recipe-2">Next recipe</Link></>,
            ErrorBoundary: RecipeDetailErrorBoundary,
            loader: ({ params }) => ({
              recipe: {
                id: params.id, title: params.id === "recipe-2" ? "Second Soup" : "First Soup", description: null, servings: null, coverImageUrl: null,
                chef: { id: "user-2", username: "friend" },
                steps: [{ id: "step-1", stepNum: 1, stepTitle: null, description: "prep",
                  ingredients: [{ id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "flour" } }], usingSteps: [] }],
              },
              isOwner: false, cookbooks: [{ id: "cb-1", title: "Weeknights" }], savedInCookbookIds: params.id === "recipe-1" ? [...keptIn] : [], isSaved: false,
            }),
            action: (args) => clientAction({ ...args, serverAction: held(args) } as never) as never,
          },
          { path: "/elsewhere", Component: () => <Link to="/recipes/recipe-1">Back to the recipe</Link> },
          { path: "/login", Component: () => <h1>Log in</h1> },
          { path: "/shopping-list", action: (args) => shoppingListClientAction({ ...args, serverAction: held(args) } as never) as never },
        ]);
        render(<><Stub initialEntries={["/recipes/recipe-1"]} /><Toaster /></>);
        await screen.findByRole("heading", { name: "First Soup" });
      }
      const add = async () => {
        const before = sends.length;
        await userEvent.click(screen.getByTestId("recipe-header-list-action"));
        await waitFor(() => expect(sends).toHaveLength(before + 1));
      };
      const leave = async () => {
        await userEvent.click(screen.getByRole("link", { name: "Leave" }));
        await screen.findByRole("link", { name: "Back to the recipe" });
      };
      const comeBack = async () => {
        await userEvent.click(screen.getByRole("link", { name: "Back to the recipe" }));
        await screen.findByRole("heading", { name: "First Soup" });
      };
      const messages = () => Array.from(document.querySelectorAll("[data-slot='toaster-title']"), (title) => title.textContent);
      const ADD_UNCONFIRMED = "Spoonjoy's server answered with an error, so First Soup may not be on your list. Add it again: it won't be added twice.";
      const SAVE_UNCONFIRMED = "Spoonjoy's server answered with an error, or its answer was lost, so your change to First Soup in Saved recipes may not have been kept. Open the recipe to check.";

      it.each([
        ["a missing recipe", () => new Response("Recipe not found", { status: 404 })],
        ["a server error", () => new Error("boom")],
      ])("says an add that ended in %s after they left may not be in", async (_, error) => {
        await openRecipe();
        await add();
        await leave();
        await act(async () => sends[0].fail(error()));
        await waitFor(() => expect(messages()).toEqual([ADD_UNCONFIRMED]));
        // It stays until they add it again.
        await comeBack();
        await add();
        await act(async () => sends[1].answer({ success: true, intent: "addFromRecipe" }));
        await waitFor(() => expect(messages()).toEqual(["1 item added at 1x"]));
      });

      it.each([
        ["a server error", new Error("boom")],
        ["a lost connection", new TypeError("Failed to fetch")],
      ])("says a Saved change that ended in %s after they left may not be in", async (_, error) => {
        await openRecipe();
        await openSaveModalFromHeader();
        await userEvent.click(await screen.findByRole("button", { name: "Saved recipes" }));
        await waitFor(() => expect(sends).toHaveLength(1));
        await closeSaveModal(userEvent.setup());
        await leave();
        await act(async () => sends[0].fail(error));
        await waitFor(() => expect(messages()).toEqual([SAVE_UNCONFIRMED]));
      });

      const tick = async () => {
        await openSaveModalFromHeader();
        await userEvent.click(await screen.findByRole("button", { name: "Weeknights" }));
        await waitFor(() => expect(sends).toHaveLength(1));
        await closeSaveModal(userEvent.setup());
      };

      it("says a cookbook change that ended at the login page after they left may not be in", async () => {
        await openRecipe();
        await tick();
        await leave();
        await act(async () => sends[0].fail(redirect("/login")));
        await waitFor(() => expect(messages()).toEqual(["Your change to First Soup in Weeknights may not have been kept. Open the recipe to check."]));
      });

      it("says so too when they have started cooking since", async () => {
        await openRecipe();
        await tick();
        await userEvent.click(screen.getByTestId("recipe-header-cook-action"));
        await waitFor(() => expect(screen.queryByTestId("recipe-header-save-action")).not.toBeInTheDocument());
        await act(async () => sends[0].fail(redirect("/login")));
        await waitFor(() => expect(messages()).toEqual(["Your change to First Soup in Weeknights may not have been kept. Open the recipe to check."]));
      });

      it("says so too when they have opened and closed cook mode since", async () => {
        await openRecipe();
        await tick();
        await userEvent.click(screen.getByTestId("recipe-header-cook-action"));
        await userEvent.click(within(await screen.findByTestId("cook-mode-panel")).getByRole("button", { name: "Exit cook mode" }));
        await screen.findByTestId("recipe-header-save-action");
        await act(async () => sends[0].fail(redirect("/login")));
        await waitFor(() => expect(messages()).toEqual(["Your change to First Soup in Weeknights may not have been kept. Open the recipe to check."]));
      });

      it("says a new cookbook that ended at the login page after they left may not be there", async () => {
        await openRecipe();
        await openSaveModalFromHeader();
        await userEvent.type(await screen.findByLabelText("Create new cookbook"), "Soups");
        await userEvent.click(screen.getByRole("button", { name: "Create & Save" }));
        await waitFor(() => expect(sends).toHaveLength(1));
        await closeSaveModal(userEvent.setup());
        await leave();
        await act(async () => sends[0].fail(redirect("/login")));
        await waitFor(() => expect(messages()).toEqual(["Soups may not have been created with First Soup in it. Open the recipe to check."]));
      });

      it("takes them to log in, without a message, when they haven't gone anywhere since", async () => {
        await openRecipe();
        await tick();
        await act(async () => sends[0].fail(redirect("/login")));
        expect(await screen.findByRole("heading", { name: "Log in" })).toBeInTheDocument();
        expect(messages()).toEqual([]);
      });

      it("still shows a cookbook change on its way after leaving and coming back, and keeps it once answered", async () => {
        await openRecipe();
        await tick();
        await leave();
        await comeBack();
        expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Saved");
        await openSaveModalFromHeader();
        const toggle = await screen.findByRole("button", { name: "Weeknights" });
        expect(toggle).toHaveAttribute("aria-pressed", "true");
        expect(toggle).toHaveAttribute("aria-disabled", "true");
        await userEvent.click(toggle);
        expect(sends).toHaveLength(1);
        keptIn = ["cb-1"];
        await act(async () => sends[0].answer({ success: true }));
        await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
        expect(toggle).toHaveAttribute("aria-pressed", "true");
        await closeSaveModal(userEvent.setup());
        expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Saved");
        expect(messages()).toEqual([]);
      });

      it("leaves a failure without an answer to the error page while they stay", async () => {
        await openRecipe();
        await add();
        await act(async () => sends[0].fail(new Response("Recipe not found", { status: 404 })));
        expect(await screen.findByRole("heading", { level: 1, name: "We can't find this recipe." })).toBeInTheDocument();
        expect(messages()).toEqual([]);
      });

      it("tells a double tap once, when the later send is answered", async () => {
        await openRecipe();
        await add();
        await add();
        expect(sends[1].form.writeToken).toBe(sends[0].form.writeToken);
        await act(async () => sends[0].fail(new Error("dropped")));
        await act(async () => sends[1].answer({ success: true, intent: "addFromRecipe" }));
        await waitFor(() => expect(messages()).toEqual(["1 item added at 1x"]));
      });

      it("sends an add again as the same one after leaving and coming back, until it is in", async () => {
        await openRecipe();
        await add();
        await leave();
        await act(async () => sends[0].fail(new TypeError("Failed to fetch")));
        await waitFor(() => expect(messages()).toEqual([NETWORK_FAILURE_MESSAGE]));
        await comeBack();
        await add();
        expect(sends[1].form.writeToken).toBe(sends[0].form.writeToken);
        await act(async () => sends[1].answer({ success: true, intent: "addFromRecipe" }));
        await screen.findByText("1 item added at 1x", { selector: "[data-slot='toaster-title']" });
        await add();
        expect(sends[2].form.writeToken).not.toBe(sends[0].form.writeToken);
        await act(async () => sends[2].answer({ success: true, intent: "addFromRecipe" }));
      });

      it("doesn't mark the next recipe as in the list when the last one's add is answered", async () => {
        await openRecipe();
        await add();
        await userEvent.click(screen.getByRole("link", { name: "Next recipe" }));
        await screen.findByRole("heading", { name: "Second Soup" });
        await act(async () => sends[0].answer({ success: true, intent: "addFromRecipe" }));
        await waitFor(() => expect(messages()).toEqual(["1 item added at 1x"]));
        expect(screen.getByTestId("recipe-header-list-action")).toHaveAttribute("aria-pressed", "false");
      });
    });

    it("redirects guest recipe mutations to login from the header actions", async () => {
      const assign = vi.fn();
      const originalAssign = window.location.assign;
      Object.defineProperty(window.location, "assign", {
        configurable: true,
        value: assign,
      });

      try {
        const mockData = {
          recipe: {
            id: "recipe-1",
            title: "Guest Recipe",
            description: null,
            servings: null,
            coverImageUrl: null,
            chef: { id: "user-1", username: "testchef" },
            steps: [],
          },
          isOwner: false,
          isAuthenticated: false,
          cookbooks: [],
          savedInCookbookIds: [],
        };

        const Stub = createTestRoutesStub([
          {
            path: "/recipes/:id",
            Component: RecipeDetail,
            loader: () => mockData,
          },
        ]);

        const user = userEvent.setup();
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Guest Recipe" });

        await user.click(screen.getByTestId("recipe-header-list-action"));
        await user.click(screen.getByTestId("recipe-header-save-action"));

        expect(assign).toHaveBeenCalledTimes(2);
        expect(assign).toHaveBeenCalledWith("/login?redirectTo=%2Frecipes%2Frecipe-1");
      } finally {
        Object.defineProperty(window.location, "assign", {
          configurable: true,
          value: originalAssign,
        });
      }
    });

    it("enters a focused cook mode with one active step and shared checklist progress", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Cookable Recipe",
          description: null,
          servings: "2 servings",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "Chop everything before the pan is hot.",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 1,
                  unit: { name: "cup" },
                  ingredientRef: { name: "tomatoes" },
                },
              ],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Cook",
              description: "Simmer until glossy.",
              ingredients: [
                {
                  id: "ing-2",
                  quantity: 2,
                  unit: { name: "tbsp" },
                  ingredientRef: { name: "olive oil" },
                },
              ],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: "Prep" },
                },
              ],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Cookable Recipe" });

      expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument();
      await user.click(screen.getByTestId("recipe-header-cook-action"));

      const cookMode = await screen.findByTestId("cook-mode-panel");
      expect(screen.queryByTestId("recipe-masthead")).not.toBeInTheDocument();
      expect(within(cookMode).getByTestId("cook-mode-pager")).toBeInTheDocument();
      // Cook mode replaces the whole page, so it needs its own h1 (page-has-heading-one):
      // the recipe title, promoted from a plain <p> in the "Now cooking" masthead.
      expect(within(cookMode).getByRole("heading", { level: 1, name: "Cookable Recipe" })).toBeInTheDocument();
      // The control that opened cook mode is gone with the page: focus is on the recipe's name, so a
      // screen reader says where the cook is, not on the page itself.
      expect(within(cookMode).getByRole("heading", { level: 1, name: "Cookable Recipe" })).toHaveFocus();
      // The ingredient checklist/scale panel is core cook-mode UI, not a complementary
      // landmark nested inside root.tsx's <main> (landmark-complementary-is-top-level).
      expect(within(cookMode).queryByRole("complementary")).not.toBeInTheDocument();
      expect(within(within(cookMode).getByRole("article")).getByText("Step 1 of 2")).toBeInTheDocument();
      expect(within(cookMode).getByRole("heading", { level: 2, name: "Prep" })).toBeInTheDocument();
      expect(within(cookMode).getByText("Chop everything before the pan is hot.")).toBeInTheDocument();

      await user.click(within(cookMode).getByRole("checkbox", { name: "tomatoes" }));
      expect(within(cookMode).getByText("1 of 3 checked")).toBeInTheDocument();

      await user.click(within(cookMode).getByRole("button", { name: "Next step" }));
      expect(within(within(cookMode).getByRole("article")).getByText("Step 2 of 2")).toBeInTheDocument();
      expect(within(cookMode).getByRole("heading", { name: "Cook" })).toBeInTheDocument();
      expect(within(cookMode).getByRole("checkbox", { name: "Step 1: Prep" })).toBeInTheDocument();
      expect(within(cookMode).getByRole("heading", { level: 3, name: "For this step · 0 of 2" })).toBeInTheDocument();
      await user.click(within(cookMode).getByRole("checkbox", { name: "Step 1: Prep" }));
      expect(within(cookMode).getByText("2 of 3 checked")).toBeInTheDocument();

      await user.click(within(cookMode).getByRole("button", { name: "Previous step" }));
      expect(within(cookMode).getByRole("heading", { name: "Prep" })).toBeInTheDocument();

      await user.click(within(cookMode).getByRole("button", { name: "Step 2" }));
      expect(within(cookMode).getByRole("heading", { name: "Cook" })).toBeInTheDocument();

      await user.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));
      expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument();
      expect(await screen.findByTestId("recipe-masthead")).toBeInTheDocument();
      // Leaving puts focus back where the cook left from.
      await waitFor(() => expect(screen.getByTestId("recipe-header-cook-action")).toHaveFocus());
    });

    it("persists focused cook-mode progress across reloads", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Persistent Cook Recipe",
          description: null,
          servings: "2 servings",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "Chop everything before the pan is hot.",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 1,
                  unit: { name: "cup" },
                  ingredientRef: { name: "tomatoes" },
                },
              ],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Cook",
              description: "Simmer until glossy.",
              ingredients: [
                {
                  id: "ing-2",
                  quantity: 2,
                  unit: { name: "tbsp" },
                  ingredientRef: { name: "olive oil" },
                },
              ],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      const { unmount } = render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Persistent Cook Recipe" });
      await user.click(screen.getByTestId("recipe-header-cook-action"));

      const cookMode = await screen.findByTestId("cook-mode-panel");
      await user.click(within(cookMode).getByRole("checkbox", { name: "tomatoes" }));
      await user.click(within(cookMode).getByRole("button", { name: "Increase scale" }));
      await user.click(within(cookMode).getByRole("button", { name: "Next step" }));

      await waitFor(() => {
        const persisted = JSON.parse(window.localStorage.getItem(getCookProgressStorageKey("recipe-1")) ?? "{}");
        expect(persisted.activeStepIndex).toBe(1);
        expect(persisted.activeStepId).toBe("step-2");
        expect(persisted.scaleFactor).toBe(1.25);
        expect(persisted.checkedIngredientIds).toContain("ing-1");
      });

      unmount();
      window.history.replaceState(null, "", "/recipes/recipe-1#cook");
      render(<Stub initialEntries={["/recipes/recipe-1#cook"]} />);

      const restoredCookMode = await screen.findByTestId("cook-mode-panel");
      await waitFor(() => {
        expect(within(within(restoredCookMode).getByRole("article")).getByText("Step 2 of 2")).toBeInTheDocument();
      });
      expect(within(restoredCookMode).getByRole("heading", { name: "Cook" })).toBeInTheDocument();
      expect(within(restoredCookMode).getByText("1 of 2 checked")).toBeInTheDocument();
      expect(within(restoredCookMode).getByRole("textbox", { name: "Scale" })).toHaveValue("1.25");
      await exitCookMode(restoredCookMode);
      await settleBrowserTasks();
    });

    it("syncs a signed-in cook's progress with the server instead of the device-only key", async () => {
      window.localStorage.clear();
      writeSyncedCookCache("user-1", "recipe-1", {
        progress: { activeStepIndex: 0, activeStepId: "step-1", scaleFactor: 1.5, checkedIngredientIds: [], checkedStepOutputIds: [] },
        server: { attemptId: "attempt-1", revision: 1, progress: { activeStepIndex: 0, activeStepId: "step-1", scaleFactor: 1.5, checkedIngredientIds: [], checkedStepOutputIds: [] } },
      });
      const serverProgress = { activeStepIndex: 0, scaleFactor: 1.5, checkedIngredientIds: ["ing-1"], checkedStepOutputIds: [] };
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
        state: { attemptId: "attempt-1", revision: 2, progress: serverProgress },
      })));
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Synced Cook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "Chop.",
              ingredients: [{ id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "tomatoes" } }],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
        cookSessionUserId: "user-1",
      };
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData },
      ]);

      try {
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Synced Cook Recipe" });
        await openScale();
        expect(screen.getByRole("textbox", { name: "Scale" })).toHaveValue("1.5");

        // Another device checked the tomatoes: the server's progress replaces this page's.
        await waitFor(() => {
          expect(screen.getByRole("checkbox", { name: "tomatoes" })).toHaveAttribute("aria-checked", "true");
        });
        expect(screen.getByTestId("cook-sync-status")).toHaveTextContent("Progress synced");
        expect(fetchMock).toHaveBeenCalledWith("/api/cook-sessions/recipe-1", expect.objectContaining({ method: "GET" }));
        expect(JSON.parse(window.localStorage.getItem(syncedCookProgressStorageKey("user-1", "recipe-1")) ?? "{}").server.revision).toBe(2);
        expect(window.localStorage.getItem(getCookProgressStorageKey("recipe-1"))).toBeNull();
      } finally {
        fetchMock.mockRestore();
        window.localStorage.clear();
      }
    });

    it("sends no cook-session request once the cook confirms deleting the recipe, even with a change still unsent", async () => {
      window.localStorage.clear();
      writeSyncedCookCache("user-1", "other-recipe", {
        progress: { activeStepIndex: 0, activeStepId: null, scaleFactor: 3, checkedIngredientIds: [], checkedStepOutputIds: [] },
        server: null,
      });
      const unrelated = window.localStorage.getItem(syncedCookProgressStorageKey("user-1", "other-recipe"));
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ state: null })));
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Deleted While Cooking",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "Chop.",
              ingredients: [{ id: "ing-1", quantity: 1, unit: { name: "cup" }, ingredientRef: { name: "tomatoes" } }],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
        cookSessionUserId: "user-1",
      };
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: ({ request, params }) => clientAction({
            request,
            params,
            serverAction: async () => { throw redirect("/recipes"); },
          } as never),
        },
        { path: "/recipes", Component: () => <h1>My recipes</h1> },
      ]);

      try {
        const user = userEvent.setup();
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Deleted While Cooking" });
        await waitFor(() => expect(screen.getByTestId("cook-sync-status")).toHaveTextContent("Progress synced"));
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // The delete dialog is open; then the page gets a change it has not sent yet (its save waits
        // 300 ms) and the cook confirms at once. The server answers 404 for a deleted recipe's
        // session, so nothing may be sent from the confirm on: no save, no session start.
        const tomatoes = screen.getAllByRole("checkbox", { name: /tomatoes/ })[0]!;
        await user.click(await recipeMenuItem("Delete"));
        const confirm = await screen.findByRole("button", { name: "Delete" });
        // The released modal removes background controls from the accessibility tree.
        // Keep the pre-modal reference: this deliberately injects an unsent state change,
        // rather than claiming a person can activate an inert background control.
        expect(tomatoes.closest('[aria-hidden="true"]')).not.toBeNull();
        fireEvent.click(tomatoes);
        const requestsBeforeConfirm = fetchMock.mock.calls.length;
        expect(window.localStorage.getItem(syncedCookProgressStorageKey("user-1", "recipe-1"))).not.toBeNull();
        fireEvent.click(confirm);
        await screen.findByRole("heading", { name: "My recipes" });
        await new Promise((resolve) => setTimeout(resolve, 400));
        await settleBrowserTasks();

        expect(requestsBeforeConfirm).toBe(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(window.localStorage.getItem(syncedCookProgressStorageKey("user-1", "recipe-1"))).toBeNull();
        expect(window.localStorage.getItem(syncedCookProgressStorageKey("user-1", "other-recipe"))).toBe(unrelated);
      } finally {
        fetchMock.mockRestore();
        window.localStorage.clear();
      }
    });

    it("shows a step timer in focused cook mode when a step has duration", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Timed Cook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Simmer",
              description: "Keep it just below a boil.",
              duration: 5,
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Timed Cook Recipe" });
      await user.click(screen.getByTestId("recipe-header-cook-action"));

      const cookMode = await screen.findByTestId("cook-mode-panel");
      expect(within(cookMode).getByText("5:00")).toBeInTheDocument();
      await user.click(within(cookMode).getByRole("button", { name: "Start" }));
      expect(within(cookMode).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
      expect(within(cookMode).getByText(/· 5 min$/)).toBeInTheDocument();
      await user.click(within(cookMode).getByRole("button", { name: "Pause timer" }));
      expect(within(cookMode).getByRole("button", { name: "Resume timer" })).toBeInTheDocument();
      await user.click(within(cookMode).getByRole("button", { name: "Resume timer" }));
      expect(within(cookMode).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
      await user.click(within(cookMode).getByRole("button", { name: "Cancel timer" }));
      expect(within(cookMode).getByRole("button", { name: "Start" })).toBeInTheDocument();
      expect(within(cookMode).getByText("5:00")).toBeInTheDocument();
      await exitCookMode(cookMode);
      await settleBrowserTasks();
    });

    it("does not show a focused cook-mode timer for a non-positive duration", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Mistimed Cook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Taste",
              description: "Use judgment instead of a timer.",
              duration: -1,
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Mistimed Cook Recipe" });
      await user.click(screen.getByTestId("recipe-header-cook-action"));

      const cookMode = await screen.findByTestId("cook-mode-panel");
      expect(within(cookMode).queryByTestId("cook-mode-timer")).not.toBeInTheDocument();
      await exitCookMode(cookMode);
      await settleBrowserTasks();
    });

    it("lets a focused cook-mode timer finish and restart", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "One Minute Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Rest",
              description: "Let it sit.",
              duration: 1,
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      try {
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "One Minute Recipe" });
        await user.click(screen.getByTestId("recipe-header-cook-action"));

        const cookMode = await screen.findByTestId("cook-mode-panel");
        await settleBrowserTasks();
        vi.useFakeTimers();
        fireEvent.click(within(cookMode).getByRole("button", { name: "Start" }));
        expect(within(cookMode).getByText(/· 1 min$/)).toBeInTheDocument();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });

        expect(within(cookMode).getByText("0:00")).toBeInTheDocument();
        expect(within(cookMode).getByText("Time's up")).toBeInTheDocument();
        expect(within(cookMode).getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
        expect(within(cookMode).getByRole("button", { name: "Restart timer" })).toBeInTheDocument();

        fireEvent.click(within(cookMode).getByRole("button", { name: "Restart timer" }));
        expect(within(cookMode).getByText("1:00")).toBeInTheDocument();
        expect(within(cookMode).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
        await act(async () => {
          fireEvent.click(within(cookMode).getByRole("button", { name: "Pause timer" }));
        });
        await exitCookMode(cookMode);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps a running timer when the cook moves to another step, and lets them cancel it there", async () => {
      const mockData = {
        recipe: {
          id: "recipe-timers",
          title: "Pasta Night",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            { id: "step-1", stepNum: 1, stepTitle: "Boil pasta", description: "Salt the water.", duration: 10, ingredients: [], usingSteps: [] },
            { id: "step-2", stepNum: 2, stepTitle: "Make sauce", description: "Garlic in oil.", duration: null, ingredients: [], usingSteps: [] },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-timers"]} />);
      await screen.findByRole("heading", { name: "Pasta Night" });
      fireEvent.click(screen.getByTestId("recipe-header-cook-action"));
      const cookMode = await screen.findByTestId("cook-mode-panel");
      await settleBrowserTasks();
      try {
        vi.useFakeTimers();
        fireEvent.click(within(cookMode).getByRole("button", { name: "Start" }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_000);
        });
        expect(within(cookMode).getByText("9:57")).toBeInTheDocument();

        fireEvent.click(within(cookMode).getByRole("button", { name: "Next step" }));
        const tray = within(cookMode).getByTestId("cook-timer-tray");
        expect(within(tray).getByText("Step 1 · Boil pasta", { selector: "p" })).toBeInTheDocument();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
        });
        expect(within(tray).getByText("9:55")).toBeInTheDocument();

        fireEvent.click(within(tray).getByRole("link", { name: "Go to Step 1 · Boil pasta" }));
        expect(within(cookMode).getByRole("button", { name: "Pause timer" })).toBeInTheDocument();
        expect(within(cookMode).getByText("9:55")).toBeInTheDocument();
        expect(within(within(cookMode).getByTestId("cook-timer-tray")).queryAllByRole("listitem")).toHaveLength(0);

        fireEvent.click(within(cookMode).getByRole("button", { name: "Next step" }));
        fireEvent.click(within(within(cookMode).getByTestId("cook-timer-tray")).getByRole("button", { name: /^Cancel timer/ }));
        expect(within(within(cookMode).getByTestId("cook-timer-tray")).queryAllByRole("listitem")).toHaveLength(0);
        fireEvent.click(within(cookMode).getByRole("button", { name: "Previous step" }));
        expect(within(cookMode).getByRole("button", { name: "Start" })).toBeInTheDocument();
        expect(within(cookMode).getByText("10:00")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
      await exitCookMode(cookMode);
    });

    it("rings from another step at zero and keeps a running timer on the recipe page after exiting cook mode", async () => {
      const mockData = {
        recipe: {
          id: "recipe-ring",
          title: "Quick Rest",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            { id: "step-1", stepNum: 1, stepTitle: null, description: "Rest the dough.", duration: 1, ingredients: [], usingSteps: [] },
            { id: "step-2", stepNum: 2, stepTitle: "Shape", description: "Shape it.", duration: 2, ingredients: [], usingSteps: [] },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData },
      ]);
      const vibrate = vi.fn(() => true);
      Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });

      render(<Stub initialEntries={["/recipes/recipe-ring"]} />);
      await screen.findByRole("heading", { name: "Quick Rest" });
      fireEvent.click(screen.getByTestId("recipe-header-cook-action"));
      const cookMode = await screen.findByTestId("cook-mode-panel");
      await settleBrowserTasks();
      try {
        vi.useFakeTimers();
        fireEvent.click(within(cookMode).getByRole("button", { name: "Start" }));
        fireEvent.click(within(cookMode).getByRole("button", { name: "Next step" }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(61_000);
        });
        const tray = within(cookMode).getByTestId("cook-timer-tray");
        expect(within(tray).getByText("Time's up")).toBeInTheDocument();
        expect(vibrate).toHaveBeenCalled();
        expect(document.title).toContain("Time's up: Step 1");
        fireEvent.click(within(tray).getByRole("button", { name: /^Dismiss/ }));
        expect(within(tray).queryAllByRole("listitem")).toHaveLength(0);
        expect(document.title).not.toContain("Time's up");

        fireEvent.click(within(cookMode).getByRole("button", { name: "Start" }));
      } finally {
        vi.useRealTimers();
        Reflect.deleteProperty(navigator, "vibrate");
      }
      await exitCookMode(cookMode);
      const pageTray = await screen.findByTestId("cook-timer-tray");
      expect(within(pageTray).getByText("Step 2 · Shape", { selector: "p" })).toBeInTheDocument();
      fireEvent.click(within(pageTray).getByRole("button", { name: /^Cancel timer/ }));
      expect(within(screen.getByTestId("cook-timer-tray")).queryAllByRole("listitem")).toHaveLength(0);
    });

    describe("cook mode history", () => {
      const historyRecipeData = {
        recipe: {
          id: "recipe-1",
          title: "History Cook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Warm the pan",
              description: "Start over medium heat.",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      // Shows the router's location and gives the test a browser Back button.
      function LocationProbe() {
        const location = useLocation();
        const navigationType = useNavigationType();
        const navigate = useNavigate();
        const revalidator = useRevalidator();
        return (
          <>
            <output data-testid="probe-location">{`${location.pathname}${location.search}${location.hash}`}</output>
            <output data-testid="probe-navigation-type">{navigationType}</output>
            <button type="button" onClick={() => void navigate(-1)}>Browser back</button>
            <button type="button" onClick={() => void revalidator.revalidate()}>Revalidate</button>
          </>
        );
      }

      function RecipeWithDock() {
        return (
          <DockContextProvider>
            <RecipeDetail />
            <MobileNav />
            <LocationProbe />
          </DockContextProvider>
        );
      }

      // The route tree the app builds for a recipe (app/routes.ts): the root, the /recipes layout
      // and the recipe, each with its real `shouldRevalidate`. The root and layout loaders are
      // stand-ins that only count their runs; the layout gets one only if its module has a loader.
      const layoutRouteModule = recipesLayoutRoute as {
        loader?: unknown;
        shouldRevalidate?: typeof recipeShouldRevalidate;
      };

      function renderRecipeFromHome(
        recipeEntry = "/recipes/recipe-1",
        loader: () => unknown = () => historyRecipeData,
        shouldRevalidate: typeof recipeShouldRevalidate = recipeShouldRevalidate,
      ) {
        const rootLoader = vi.fn(() => ({ userId: "user-1" }));
        const layoutLoader = vi.fn(() => null);
        const Stub = createTestRoutesStub([
          {
            path: "/",
            Component: () => <Outlet />,
            loader: rootLoader,
            shouldRevalidate: rootShouldRevalidate,
            children: [
              { index: true, Component: () => <><h1>Home page</h1><LocationProbe /></> },
              {
                path: "recipes",
                Component: RecipesLayout,
                loader: layoutRouteModule.loader ? layoutLoader : undefined,
                shouldRevalidate: layoutRouteModule.shouldRevalidate,
                children: [
                  {
                    path: ":id",
                    Component: RecipeWithDock,
                    loader,
                    shouldRevalidate,
                  },
                ],
              },
            ],
          },
        ]);
        render(<Stub initialEntries={["/", recipeEntry]} initialIndex={1} />);
        return { rootLoader, layoutLoader };
      }

      const probeLocation = () => screen.getByTestId("probe-location");
      const probeNavigationType = () => screen.getByTestId("probe-navigation-type");

      it("adds one #cook entry through the router and Exit removes it", async () => {
        const user = userEvent.setup();
        renderRecipeFromHome("/recipes/recipe-1?from=home");
        await screen.findByRole("heading", { name: "History Cook Recipe" });

        await user.click(screen.getByRole("link", { name: "Cook mode" }));

        const cookMode = await screen.findByTestId("cook-mode-panel");
        expect(probeLocation()).toHaveTextContent("/recipes/recipe-1?from=home#cook");
        expect(probeNavigationType()).toHaveTextContent("PUSH");

        await user.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));

        await waitFor(() => expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument());
        expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1\?from=home$/);
        expect(probeNavigationType()).toHaveTextContent("POP");

        // Exit popped the cook entry, so one Back leaves the recipe.
        await user.click(screen.getByRole("button", { name: "Browser back" }));
        expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
      });

      it("keeps Finish cooking's Undo when cook mode closes, and it puts the check back", async () => {
        const user = userEvent.setup();
        const [step] = historyRecipeData.recipe.steps;
        const pan = { id: "pan", quantity: 1, unit: { name: "whole" }, ingredientRef: { name: "onion" } };
        render(<Toaster />);
        renderRecipeFromHome(undefined, () => ({
          ...historyRecipeData,
          recipe: { ...historyRecipeData.recipe, steps: [{ ...step, ingredients: [pan] }] },
        }));
        await user.click(await screen.findByRole("checkbox", { name: "onion" }));
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        await user.click(within(await screen.findByTestId("cook-mode-panel")).getByRole("button", { name: "Finish cooking" }));

        await waitFor(() => expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1$/));
        await settleBrowserTasks();
        expect(screen.getByRole("checkbox", { name: "onion" })).toHaveAttribute("aria-checked", "false");
        await user.click(screen.getByRole("button", { name: "Undo" }));
        expect(screen.getByRole("checkbox", { name: "onion" })).toHaveAttribute("aria-checked", "true");
      });

      it("closes cook mode on browser Back and a second Back leaves the recipe", async () => {
        const user = userEvent.setup();
        renderRecipeFromHome();
        await screen.findByRole("heading", { name: "History Cook Recipe" });
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        await screen.findByTestId("cook-mode-panel");

        await user.click(screen.getByRole("button", { name: "Browser back" }));

        await waitFor(() => expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument());
        expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1$/);
        expect(await screen.findByTestId("recipe-masthead")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Browser back" }));
        expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
      });

      it("opens cook mode from a #cook link and Exit replaces that entry instead of leaving the page", async () => {
        const user = userEvent.setup();
        renderRecipeFromHome("/recipes/recipe-1#cook");

        const cookMode = await screen.findByTestId("cook-mode-panel");
        await user.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));

        await waitFor(() => expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument());
        expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1$/);
        expect(probeNavigationType()).toHaveTextContent("REPLACE");

        await user.click(screen.getByRole("button", { name: "Browser back" }));
        expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
      });

      it("does not reload the recipe or its parent routes when cook mode opens or closes", async () => {
        const user = userEvent.setup();
        const loader = vi.fn(() => historyRecipeData);
        const { rootLoader, layoutLoader } = renderRecipeFromHome("/recipes/recipe-1", loader);
        await screen.findByRole("heading", { name: "History Cook Recipe" });
        const loadsBefore = loader.mock.calls.length;
        const rootLoadsBefore = rootLoader.mock.calls.length;
        const layoutLoadsBefore = layoutLoader.mock.calls.length;

        // Enter, then Exit (pops the entry).
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        await user.click(within(await screen.findByTestId("cook-mode-panel")).getByRole("button", { name: "Exit cook mode" }));
        await waitFor(() => expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1$/));

        // Enter, then browser Back.
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        await screen.findByTestId("cook-mode-panel");
        await user.click(screen.getByRole("button", { name: "Browser back" }));
        await waitFor(() => expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument());
        expect(probeLocation()).toHaveTextContent(/^\/recipes\/recipe-1$/);

        // No loader in the chain (root, /recipes layout, recipe) ran for the hash-only changes.
        expect(loader).toHaveBeenCalledTimes(loadsBefore);
        expect(rootLoader).toHaveBeenCalledTimes(rootLoadsBefore);
        expect(layoutLoader).toHaveBeenCalledTimes(layoutLoadsBefore);
      });

      it("still reloads the recipe on an explicit revalidation in cook mode", async () => {
        const user = userEvent.setup();
        const loader = vi.fn(() => historyRecipeData);
        renderRecipeFromHome("/recipes/recipe-1", loader);
        await screen.findByRole("heading", { name: "History Cook Recipe" });
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        await screen.findByTestId("cook-mode-panel");
        const loadsBefore = loader.mock.calls.length;

        await user.click(screen.getByRole("button", { name: "Revalidate" }));

        await waitFor(() => expect(loader).toHaveBeenCalledTimes(loadsBefore + 1));
        expect(screen.getByTestId("cook-mode-panel")).toBeInTheDocument();
      });

      it("reopens cook mode for a new #cook entry even when the hash has not changed", async () => {
        // Exit hides the panel at once and starts popping the #cook entry. While that pop is still
        // in flight (here: held on a slow reload), a "Cook mode" tap pushes a new #cook entry, so
        // the hash never leaves "#cook"; only the entry's key changes.
        const user = userEvent.setup();
        let releaseReload: (() => void) | null = null;
        let holdReloads = false;
        const loader = () => holdReloads
          ? new Promise((resolve) => { releaseReload = () => resolve(historyRecipeData); })
          : historyRecipeData;
        renderRecipeFromHome("/recipes/recipe-1", loader, () => true);
        await screen.findByRole("heading", { name: "History Cook Recipe" });
        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        const cookMode = await screen.findByTestId("cook-mode-panel");
        holdReloads = true;

        await user.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));
        await user.click(screen.getByRole("link", { name: "Cook mode" }));

        await waitFor(() => expect(probeLocation()).toHaveTextContent("/recipes/recipe-1#cook"));
        expect(await screen.findByTestId("cook-mode-panel")).toBeInTheDocument();
        await act(async () => releaseReload?.());
        await settleBrowserTasks();
      });

      it("hides the dock while cook mode is open so it cannot cover the step controls", async () => {
        const user = userEvent.setup();
        renderRecipeFromHome();
        await screen.findByRole("heading", { name: "History Cook Recipe" });
        expect(screen.getByRole("navigation", { name: "Spoonjoy navigation" })).toBeInTheDocument();

        await user.click(screen.getByRole("link", { name: "Cook mode" }));
        const cookMode = await screen.findByTestId("cook-mode-panel");

        expect(screen.queryByRole("navigation", { name: "Spoonjoy navigation" })).not.toBeInTheDocument();

        await user.click(within(cookMode).getByRole("button", { name: "Exit cook mode" }));
        expect(await screen.findByRole("navigation", { name: "Spoonjoy navigation" })).toBeInTheDocument();
      });
    });

    it("lets the header's Cook mode action enter focused cook mode", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Dock Cook Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "Begin cooking.",
              ingredients: [],
            },
          ],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Dock Cook Recipe" });

      await act(async () => {
        fireEvent.click(screen.getByTestId("recipe-header-cook-action"));
      });

      expect(await screen.findByTestId("cook-mode-panel")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Step 1" })).toBeInTheDocument();
      await exitCookMode(screen.getByTestId("cook-mode-panel"));
      await settleBrowserTasks();
    });

    it("should render recipe with no steps (empty state) as owner", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: "A delicious test dish",
          servings: "4",
          coverImageUrl: "https://example.com/recipe.jpg",
          coverProvenanceLabel: "Editorial photo",
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      const user = userEvent.setup();
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByRole("heading", { name: "Test Recipe" })).toBeInTheDocument();
      expect(screen.getByText(/By/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "By testchef" })).toBeInTheDocument();
      expect(screen.getByText("A delicious test dish")).toBeInTheDocument();
      expect(screen.getByText("Editorial photo")).toBeInTheDocument();
      // Servings display with new component format
      expect(screen.getByText("Serves 4")).toBeInTheDocument();
      expect(screen.getByText("No steps added yet")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Add steps" })).toHaveAttribute("href", "/recipes/recipe-1/edit");
      expect(screen.getByTestId("recipe-masthead")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Recipes" })).toHaveAttribute("href", "/recipes");
      expect(screen.getByTestId("recipe-header-actions")).toBeInTheDocument();
      expect(screen.getByTestId("recipe-header-cook-action")).toHaveAttribute("data-ouro", "button");
      expect(screen.getByRole("link", { name: "Cook mode" })).toHaveAttribute("href", "/recipes/recipe-1#cook");
      expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Save");
      expect(screen.getByTestId("recipe-header-share-action")).toHaveAccessibleName("Share");
      expect(screen.getByRole("button", { name: "Add to list" })).toBeInTheDocument();
      expect(await recipeMenuItem("Log cook")).toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Log the first cook" }));
      expect(await screen.findByRole("dialog", { name: "Log a cook" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Cancel" }));

      const scrollIntoView = vi.fn();
      const originalScrollIntoView = Element.prototype.scrollIntoView;
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: scrollIntoView,
      });
      try {
        await user.click(screen.getByRole("link", { name: "Cook mode" }));

        // A recipe without steps has no cook mode: the link scrolls to the empty steps section.
        expect(screen.queryByTestId("cook-mode-panel")).not.toBeInTheDocument();
        expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      } finally {
        if (originalScrollIntoView) {
          Object.defineProperty(Element.prototype, "scrollIntoView", {
            configurable: true,
            value: originalScrollIntoView,
          });
        } else {
          delete (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView;
        }
        window.history.replaceState(null, "", "/");
      }
      await settleBrowserTasks();
    });

    describe("Recipes link (back means back)", () => {
      const backLinkData = {
        recipe: {
          id: "recipe-1",
          title: "Test Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: false,
      };

      function renderRecipeOpenedFromHome() {
        const Stub = createTestRoutesStub([
          { path: "/", Component: () => <h1>Home page</h1> },
          { path: "/recipes", Component: () => <h1>All recipes page</h1> },
          { path: "/recipes/:id", Component: RecipeDetail, loader: () => backLinkData },
        ]);
        render(<Stub initialEntries={["/", "/recipes/recipe-1"]} initialIndex={1} />);
      }

      afterEach(() => {
        window.sessionStorage.clear();
      });

      it("returns to the previous in-app page when the recipe was reached inside the app", async () => {
        // What the root history recorder would have stored for "/" then this recipe.
        window.sessionStorage.setItem(
          HISTORY_TRAIL_KEY,
          JSON.stringify({ "0": { path: "/", cook: false }, "1": { path: "/recipes/recipe-1", cook: false } }),
        );
        window.history.replaceState({ idx: 1, key: "abc", usr: null }, "", "/");
        renderRecipeOpenedFromHome();

        const recipesLink = await screen.findByRole("link", { name: "Recipes" });
        expect(recipesLink).toHaveAttribute("href", "/recipes");
        fireEvent.click(recipesLink);

        expect(await screen.findByRole("heading", { name: "Home page" })).toBeInTheDocument();
      });

      it("goes to /recipes when the recipe was opened directly", async () => {
        window.history.replaceState({ idx: 0, key: "default", usr: null }, "", "/");
        renderRecipeOpenedFromHome();

        fireEvent.click(await screen.findByRole("link", { name: "Recipes" }));

        expect(await screen.findByRole("heading", { name: "All recipes page" })).toBeInTheDocument();
      });
    });

    it("should render recipe with no steps (empty state) as non-owner", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Someone Elses Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-2", username: "otherchef" },
          steps: [],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("Someone Elses Recipe")).toBeInTheDocument();
      expect(screen.getByText("No steps added yet")).toBeInTheDocument();
      // Non-owner should not see edit/delete buttons
      expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Add steps" })).not.toBeInTheDocument();
      expect(screen.getByTestId("recipe-header-fork-action")).toHaveAccessibleName("Fork");
      expect(screen.queryByTestId("recipe-owner-tools")).not.toBeInTheDocument();
    });

    it("should render recipe with steps and ingredients", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Spaghetti Bolognese",
          description: "Classic Italian pasta",
          servings: "4",
          coverImageUrl: "https://example.com/spaghetti.jpg",
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep the Sauce",
              description: "Heat oil in a pan and sauté the onions",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 2,
                  unit: { name: "tbsp" },
                  ingredientRef: { name: "olive oil" },
                },
                {
                  id: "ing-2",
                  quantity: 1,
                  unit: { name: "medium" },
                  ingredientRef: { name: "onion" },
                },
              ],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: null,
              description: "Cook the pasta according to package instructions",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByRole("heading", { name: "Spaghetti Bolognese" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Prep the Sauce" })).toBeInTheDocument();
      expect(screen.getByText("Heat oil in a pan and sauté the onions")).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: "olive oil" })).toHaveAccessibleDescription(/2 tbsp$/);
      expect(screen.getByRole("checkbox", { name: "onion" })).toHaveAccessibleDescription(/1 medium$/);
      expect(screen.getByText("Cook the pasta according to package instructions")).toBeInTheDocument();
      // Step numbers
      expect(screen.getByText("Step 1")).toBeInTheDocument();
      expect(screen.getAllByText("Step 2").length).toBeGreaterThan(0);
    });

    it("puts every owner action in the header's ⋯ menu, with no disclosure under the actions", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "My Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByRole("heading", { name: "My Recipe" });
      expect(await recipeMenuItem("Edit")).toHaveAttribute("href", "/recipes/recipe-1/edit");
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("link", { name: "Edit recipe" })).not.toBeInTheDocument();
      // Every owner action is in the header's ⋯ menu, as the Apple app's; no disclosure repeats them on the page.
      expect(screen.queryByRole("button", { name: /^Manage recipe/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Recipe actions" }));
      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual(["Edit", "Organize", "Manage covers", "Make a variation", "Log cook", "Plan this meal", "Print and layout", "Delete"]);
      expect(items[7]).toHaveAttribute("data-tone", "destructive");
      // Make a variation opens the same confirmation the page's old button did.
      await userEvent.click(items[3]!);
      expect(await screen.findByRole("dialog", { name: 'Make a variation of "My Recipe"?' })).toBeInTheDocument();
    });

    it("offers its cook an Organize item in the recipe menu", async () => {
      const mockData = {
        recipe: { id: "recipe-1", title: "Tagged Recipe", description: null, servings: null, coverImageUrl: null, chef: { id: "user-1", username: "testchef" }, steps: [] },
        isOwner: true,
      };
      const Stub = createTestRoutesStub([{ path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData }]);
      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Tagged Recipe" });
      expect(await recipeMenuItem("Organize")).toHaveAttribute("href", "/recipes/recipe-1/organize");
    });

    it("renders owner cover history controls and hides them from non-owners", async () => {
      const user = userEvent.setup();
      const submittedIntents: Array<Record<string, string | null>> = [];
      const coverHistory = [
        {
          id: "cover-imported",
          status: "ready",
          generationStatus: "none",
          sourceType: "import",
          createdAt: "2026-02-01T00:00:00.000Z",
          isActive: false,
          activeVariant: null,
          variants: [
            {
              variant: "image",
              imageUrl: "/photos/imported.jpg",
              provenanceLabel: "Imported photo",
              isActive: false,
            },
          ],
        },
        {
          id: "cover-active",
          status: "ready",
          generationStatus: "succeeded",
          sourceType: "spoon",
          createdAt: "2026-01-01T00:00:00.000Z",
          isActive: true,
          activeVariant: "stylized",
          variants: [
            {
              variant: "image",
              imageUrl: "/photos/raw.jpg",
              provenanceLabel: "Original photo",
              isActive: false,
            },
            {
              variant: "stylized",
              imageUrl: "/photos/editorial.jpg",
              provenanceLabel: "Editorial photo",
              isActive: true,
            },
          ],
        },
      ];
      const ownerData = {
        recipe: {
          id: "recipe-1",
          title: "Cover History Recipe",
          description: null,
          servings: null,
          coverImageUrl: "/photos/editorial.jpg",
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        coverImageUrl: "/photos/editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
        isOwner: true,
        coverHistory,
      };

      const OwnerStub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ownerData,
          action: async ({ request }) => {
            const formData = await request.formData();
            submittedIntents.push({
              intent: formData.get("intent")?.toString() ?? null,
              coverId: formData.get("coverId")?.toString() ?? null,
              variant: formData.get("variant")?.toString() ?? null,
              confirmNoCover: formData.get("confirmNoCover")?.toString() ?? null,
            });
            return { success: true };
          },
        },
      ]);

      const ownerRender = render(<OwnerStub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Cover History Recipe" });
      await user.click(await recipeMenuItem("Manage covers"));

      const history = await screen.findByTestId("recipe-cover-history");
      expect(within(history).getByRole("heading", { name: "Recipe covers" })).toBeInTheDocument();
      expect(within(history).getByText("Current")).toBeInTheDocument();
      const savedCovers = within(history).getByRole("group", { name: "Saved covers" });
      expect(within(savedCovers).getByText("Original photo")).toBeInTheDocument();
      expect(within(savedCovers).getByText("Editorial photo")).toBeInTheDocument();
      expect(within(savedCovers).getByText("Imported photo")).toBeInTheDocument();
      const activeCover = within(history).getByRole("group", { name: "Active cover" });
      expect(within(activeCover).getByRole("radio", { name: "Editorial photo" })).toBeChecked();
      expect(screen.getByRole("heading", { name: "Photos" })).toBeInTheDocument();
      expect(screen.getByText("Add cover photo")).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: "Also log this as a cook" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "Make a styled cover" })).toBeChecked();

      await user.click(within(activeCover).getByRole("radio", { name: "Imported photo" }));
      await user.click(within(history).getByRole("button", { name: "Use this cover" }));
      await waitFor(() => {
        expect(submittedIntents).toContainEqual({
          intent: "setRecipeCover",
          coverId: "cover-imported",
          variant: "image",
          confirmNoCover: null,
        });
      });

      await user.click(within(activeCover).getByRole("radio", { name: "No cover" }));
      await user.click(within(history).getByRole("button", { name: "Use this cover" }));
      await waitFor(() => {
        expect(submittedIntents).toContainEqual({
          intent: "setRecipeNoCover",
          coverId: null,
          variant: null,
          confirmNoCover: "true",
        });
      });
      ownerRender.unmount();

      const PublicStub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({ ...ownerData, isOwner: false }),
        },
      ]);

      render(<PublicStub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findAllByRole("heading", { name: "Cover History Recipe" });
      expect(screen.queryByTestId("recipe-cover-history")).toBeNull();
    });

    it("renders processing state over the active original cover and owner photo studio", async () => {
      const user = userEvent.setup();
      const ownerData = {
        recipe: {
          id: "recipe-1",
          title: "Processing Cover Recipe",
          description: null,
          servings: null,
          coverImageUrl: "/photos/raw-spoon.jpg",
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        coverImageUrl: "/photos/raw-spoon.jpg",
        coverProvenanceLabel: "Original photo",
        activeCoverProcessing: {
          coverId: "cover-processing",
          activeVariant: "image",
          targetVariant: "stylized",
          status: "processing",
          generationStatus: "processing",
        },
        isOwner: true,
        coverHistory: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ownerData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Processing Cover Recipe" });
      expect(screen.getByAltText("Photo of Processing Cover Recipe")).toHaveAttribute("src", "/photos/raw-spoon.jpg");
      expect(screen.getByTestId("cover-provenance-badge")).toHaveTextContent("Original photo");
      expect(within(screen.getByTestId("recipe-image")).getByRole("status")).toHaveTextContent("Styling cover");

      await user.click(await recipeMenuItem("Manage covers"));
      expect(await screen.findByRole("heading", { name: "Photos" })).toBeInTheDocument();
      expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Styling cover");
    });

    it("keeps the recipe and an open Delete dialog when a look for the finished cover fails (#1616)", async () => {
      let look = () => {};
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation((callback: TimerHandler, ms) => {
        if (ms === 3000) look = callback as () => void;
        return 1 as unknown as ReturnType<typeof setInterval>;
      });
      try {
        const serverLoader = vi.fn(async (): Promise<unknown> => ({
          recipe: { id: "recipe-1", title: "Waiting Recipe", description: null, servings: null, coverImageUrl: "/photos/raw-spoon.jpg", chef: { id: "user-1", username: "testchef" }, steps: [] },
          coverImageUrl: "/photos/raw-spoon.jpg",
          coverProvenanceLabel: "Original photo",
          activeCoverProcessing: { coverId: "cover-processing", activeVariant: "image", targetVariant: "stylized", status: "processing", generationStatus: "processing" },
          isOwner: true,
          coverHistory: [],
        }));
        const Stub = createTestRoutesStub([{
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: ({ request }) => clientLoader({ request, serverLoader } as never),
        }]);
        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Waiting Recipe" });
        await userEvent.click(await recipeMenuItem("Delete"));
        const dialog = await screen.findByRole("alertdialog");
        const asked = serverLoader.mock.calls.length;
        serverLoader.mockRejectedValue(new Error("Unexpected Server Error"));
        for (const n of [1, 2]) {
          await act(async () => look());
          await waitFor(() => expect(serverLoader).toHaveBeenCalledTimes(asked + n));
        }
        expect(screen.getByRole("alertdialog")).toBe(dialog);
        expect(screen.getByAltText("Photo of Waiting Recipe")).toBeInTheDocument();
      } finally {
        setIntervalSpy.mockRestore();
      }
    });

    it("polls while the active cover is processing and swaps to the editorial variant", async () => {
      const intervalCallbacks: Array<() => void> = [];
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation((callback: TimerHandler) => {
        intervalCallbacks.push(callback as () => void);
        return 1 as unknown as ReturnType<typeof setInterval>;
      });
      const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => undefined);
      const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
      let visibilityState: DocumentVisibilityState = "hidden";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibilityState,
      });
      try {
        let isReady = false;
        const processingData = {
          recipe: {
            id: "recipe-1",
            title: "Autoswap Recipe",
            description: null,
            servings: null,
            coverImageUrl: "/photos/raw-spoon.jpg",
            chef: { id: "user-1", username: "testchef" },
            steps: [],
          },
          coverImageUrl: "/photos/raw-spoon.jpg",
          coverProvenanceLabel: "Original photo",
          activeCoverProcessing: {
            coverId: "cover-processing",
            activeVariant: "image",
            targetVariant: "stylized",
            status: "processing",
            generationStatus: "processing",
          },
          isOwner: true,
          coverHistory: [],
        };
        const readyData = {
          ...processingData,
          coverImageUrl: "/photos/editorial-spoon.jpg",
          coverProvenanceLabel: "Editorial photo",
          activeCoverProcessing: null,
        };
        const loader = vi.fn(() => (isReady ? readyData : processingData));
        const Stub = createTestRoutesStub([
          {
            path: "/recipes/:id",
            Component: RecipeDetail,
            loader,
          },
        ]);

        render(<Stub initialEntries={["/recipes/recipe-1"]} />);
        await screen.findByRole("heading", { name: "Autoswap Recipe" });
        expect(screen.getByAltText("Photo of Autoswap Recipe")).toHaveAttribute("src", "/photos/raw-spoon.jpg");
        const initialLoaderCalls = loader.mock.calls.length;
        expect(intervalCallbacks.length).toBeGreaterThan(0);

        await act(async () => {
          intervalCallbacks.at(-1)!();
          await Promise.resolve();
        });

        // The poll runs while the tab is hidden too, so the cover is ready when the cook returns.
        expect(loader.mock.calls.length).toBeGreaterThan(initialLoaderCalls);
        visibilityState = "visible";
        const visibleLoaderCalls = loader.mock.calls.length;

        isReady = true;
        await act(async () => {
          intervalCallbacks.at(-1)!();
          await Promise.resolve();
        });

        expect(loader.mock.calls.length).toBeGreaterThan(visibleLoaderCalls);
        expect(screen.getByAltText("Photo of Autoswap Recipe")).toHaveAttribute("src", "/photos/editorial-spoon.jpg");
        expect(screen.queryByText("Styling cover")).toBeNull();
      } finally {
        setIntervalSpy.mockRestore();
        clearIntervalSpy.mockRestore();
        if (originalVisibilityDescriptor) {
          Object.defineProperty(document, "visibilityState", originalVisibilityDescriptor);
        } else {
          delete (document as Document & { visibilityState?: DocumentVisibilityState }).visibilityState;
        }
      }
    });

    it("should not render description when null", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "No Desc Recipe",
          description: null,
          servings: "2",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("No Desc Recipe")).toBeInTheDocument();
      // Servings should be rendered (new format without "Servings:" label)
      expect(screen.getByText("Serves 2")).toBeInTheDocument();
    });

    it("should not render servings when null", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "No Servings Recipe",
          description: "Has a description",
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("No Servings Recipe")).toBeInTheDocument();
      expect(screen.getByText("Has a description")).toBeInTheDocument();
      // The scale is still there (for ingredient scaling), with no servings to describe it
      await openScale();
      expect(screen.getByRole("textbox", { name: "Scale" })).not.toHaveAttribute("aria-describedby");
    });

    it("should render step without title", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Simple Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "Just do the thing",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("Simple Recipe")).toBeInTheDocument();
      expect(screen.getByText("Just do the thing")).toBeInTheDocument();
      // No h3 for the step title: the only level-3 heading is the empty Cooks section's.
      expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["No cooks yet."]);
    });

    it("should render step output uses when present", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Dependencies",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Cook rice",
              description: "Boil rice in water",
              ingredients: [],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Make curry",
              description: "Prepare the curry sauce",
              ingredients: [],
              usingSteps: [],
            },
            {
              id: "step-3",
              stepNum: 3,
              stepTitle: "Combine",
              description: "Mix everything together",
              ingredients: [],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: "Cook rice" },
                },
                {
                  id: "use-2",
                  outputStepNum: 2,
                  outputOfStep: { stepNum: 2, stepTitle: "Make curry" },
                },
              ],
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("Recipe with Dependencies")).toBeInTheDocument();
      // Step 3 ticks off the outputs of steps 1 and 2 in its checklist
      expect(screen.getByRole("checkbox", { name: "Step 1: Cook rice" })).toHaveAccessibleDescription("Step output");
      expect(screen.getByRole("checkbox", { name: "Step 2: Make curry" })).toHaveAccessibleDescription("Step output");
    });

    it("should render step output use without title when stepTitle is null", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Untitled Dependency",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: null,
              description: "First step without title",
              ingredients: [],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Second step",
              description: "Uses the first step",
              ingredients: [],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: null },
                },
              ],
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("Recipe with Untitled Dependency")).toBeInTheDocument();
      // An untitled step's output is named by its number alone
      expect(screen.getByRole("checkbox", { name: "Step 1" })).toHaveAccessibleDescription("Step output");
    });

    it("should not render using outputs section when usingSteps is empty", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe without Dependencies",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Only step",
              description: "This step has no dependencies",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      expect(await screen.findByText("Recipe without Dependencies")).toBeInTheDocument();
      // Step output uses section should not be present
      expect(screen.queryByTestId("step-output-uses-section")).not.toBeInTheDocument();
    });

    it("should handle step with undefined usingSteps (nullish coalescing)", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Undefined UsingSteps",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Step with no usingSteps property",
              description: "This step has usingSteps as undefined",
              ingredients: [],
              // Note: usingSteps is intentionally omitted to test the ?? [] fallback
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Recipe should render successfully despite undefined usingSteps
      expect(await screen.findByText("Recipe with Undefined UsingSteps")).toBeInTheDocument();
      expect(screen.getByText("This step has usingSteps as undefined")).toBeInTheDocument();
      // Step output uses section should not be present since usingSteps defaults to []
      expect(screen.queryByTestId("step-output-uses-section")).not.toBeInTheDocument();
    });

    it("should render single-step recipe as owner with edit controls", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Single Step Recipe",
          description: "A simple one-step recipe",
          servings: "2",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "The Only Step",
              description: "Do everything in one step",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: true,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Recipe title and content should render
      expect(await screen.findByRole("heading", { name: "Single Step Recipe" })).toBeInTheDocument();
      expect(screen.getByText("A simple one-step recipe")).toBeInTheDocument();
      expect(screen.getByText("Do everything in one step")).toBeInTheDocument();

      // Single step should render with step number
      expect(screen.getByText("Step 1")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "The Only Step" })).toBeInTheDocument();

      // Owner edit/delete maintenance stays collapsed until explicitly opened.
      expect(await recipeMenuItem("Edit")).toHaveAttribute("href", "/recipes/recipe-1/edit");
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("link", { name: "Edit recipe" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

      // Step output uses section should NOT appear (single step has no dependencies)
      expect(screen.queryByTestId("step-output-uses-section")).not.toBeInTheDocument();
    });

    it("should render step output uses BEFORE description (display order test)", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Display Order",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "First step",
              description: "Prepare ingredients",
              ingredients: [],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Second step",
              description: "This is the step description",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 1,
                  unit: { name: "cup" },
                  ingredientRef: { name: "test ingredient" },
                },
              ],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: "First step" },
                },
              ],
            },
          ],
        },
        isOwner: false,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByText("Recipe with Display Order");

      // Step 2's checklist ticks off step 1's output before its ingredients
      const stepOutput = screen.getByRole("checkbox", { name: "Step 1: First step" });

      // Get the step card containing the checklist
      const stepCard = stepOutput.closest("article");
      expect(stepCard).not.toBeNull();

      // Extract text content to verify order
      const textContent = stepCard!.textContent || "";

      // The display order should be:
      // 1. Step number and title
      // 2. Ingredients (containing step output uses at top)
      // 3. Description

      // Step output uses are now inside the Ingredients section
      // Verify Step 1 appears in the content (from step output uses)
      const stepReferencePosition = textContent.indexOf("Step 1");
      const descriptionPosition = textContent.indexOf("This is the step description");
      const ingredientsPosition = textContent.indexOf("Ingredients");

      expect(stepReferencePosition).toBeGreaterThan(-1);
      expect(descriptionPosition).toBeGreaterThan(-1);
      expect(ingredientsPosition).toBeGreaterThan(-1);

      // Verify order: ingredients (with step outputs) < description
      expect(ingredientsPosition).toBeLessThan(descriptionPosition);
      // Step outputs are inside ingredients section, after the "Ingredients" heading
      expect(stepReferencePosition).toBeGreaterThan(ingredientsPosition);
      expect(stepReferencePosition).toBeLessThan(descriptionPosition);
    });

    it("should open delete confirmation dialog for owners", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe to Delete",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByRole("heading", { name: "Recipe to Delete" });
      expect(screen.queryByRole("alertdialog", { name: /^Delete ".+"\?$/ })).not.toBeInTheDocument();

      await user.click(await recipeMenuItem("Delete"));

      // The dialog names the recipe and what deleting it does, instead of asking the same question twice.
      expect(await screen.findByRole("alertdialog", { name: 'Delete "Recipe to Delete"?' })).toBeInTheDocument();
      expect(screen.getByText("It will be removed from your kitchen and your cookbooks, and links to it will stop working. You can't undo this.")).toBeInTheDocument();
    });

    it("should cancel recipe deletion from the dialog without submitting", async () => {
      const user = userEvent.setup();
      const submittedIntents: string[] = [];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe Delete Actions",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: async ({ request }) => {
            const formData = await request.formData();
            submittedIntents.push(formData.get("intent")?.toString() ?? "");
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Recipe Delete Actions" });

      await user.click(await recipeMenuItem("Delete"));
      await user.click(await screen.findByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog", { name: /^Delete ".+"\?$/ })).not.toBeInTheDocument();
      });
      await settleBrowserTasks();
      expect(submittedIntents).toEqual([]);
    });

    it("should confirm recipe deletion from the dialog", async () => {
      const user = userEvent.setup();
      const submittedIntents: string[] = [];
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe Delete Confirm",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
          action: async ({ request }) => {
            const formData = await request.formData();
            submittedIntents.push(formData.get("intent")?.toString() ?? "");
            return { success: true };
          },
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Recipe Delete Confirm" });
      await user.click(await recipeMenuItem("Delete"));
      await user.click(await screen.findByRole("button", { name: "Delete" }));

      await waitFor(() => {
        expect(submittedIntents).toEqual(["delete"]);
      });
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog", { name: /^Delete ".+"\?$/ })).not.toBeInTheDocument();
      });
      await settleBrowserTasks();
    });

    it("should render a visible share button on the recipe page", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Owner Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByRole("heading", { name: "Owner Recipe" });
      expect(screen.getByTestId("recipe-header-share-action")).toHaveAccessibleName("Share");
    });

    it("should not render owner-only controls for non-owner while keeping save/share available", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Someone Elses Recipe",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-2", username: "otherchef" },
          steps: [],
        },
        isOwner: false,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByRole("heading", { name: "Someone Elses Recipe" });
      expect(screen.getByTestId("recipe-header-share-action")).toHaveAccessibleName("Share");
      expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Save");
      expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    });

    it("should render a visible save button on the recipe page", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe to Save",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [
          { id: "cb-1", title: "My Favorites" },
          { id: "cb-2", title: "Quick Meals" },
        ],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      await screen.findByRole("heading", { name: "Recipe to Save" });
      expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Save");
    });

    it("should toggle step output checkbox when clicked", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Step Outputs",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "First step",
              description: "Prepare base",
              ingredients: [],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Second step",
              description: "Combine with first step output",
              ingredients: [],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: "First step" },
                },
              ],
            },
          ],
        },
        isOwner: false,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Wait for recipe to render
      await screen.findByRole("heading", { name: "Recipe with Step Outputs" });

      // The step output is ticked off in the step's checklist
      expect(screen.getByRole("checkbox", { name: "Step 1: First step" })).toHaveAccessibleDescription("Step output");

      // Find all checkboxes - the first should be the step output
      const checkboxes = screen.getAllByRole("checkbox");
      expect(checkboxes.length).toBeGreaterThan(0);

      // First checkbox is the step output checkbox
      const stepOutputCheckbox = checkboxes[0];
      expect(stepOutputCheckbox).not.toBeChecked();

      // Click to check
      await user.click(stepOutputCheckbox);
      expect(stepOutputCheckbox).toBeChecked();

      // Click again to uncheck (tests the delete branch in handleStepOutputToggle)
      await user.click(stepOutputCheckbox);
      expect(stepOutputCheckbox).not.toBeChecked();
    });

    it("should toggle ingredient checkbox when clicked", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe with Ingredients",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Mix ingredients",
              description: "Combine all ingredients",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 2,
                  unit: { name: "cups" },
                  ingredientRef: { name: "flour" },
                },
                {
                  id: "ing-2",
                  quantity: 1,
                  unit: { name: "tsp" },
                  ingredientRef: { name: "salt" },
                },
              ],
              usingSteps: [],
            },
          ],
        },
        isOwner: false,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Wait for recipe to render
      await screen.findByRole("heading", { name: "Recipe with Ingredients" });

      const checkboxes = screen.getAllByRole("checkbox");
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);

      // Find the flour ingredient checkbox (first one in the list)
      const flourCheckbox = checkboxes[0];
      expect(flourCheckbox).not.toBeChecked();

      // Click to check
      await user.click(flourCheckbox);
      expect(flourCheckbox).toBeChecked();

      // Click again to uncheck (tests the delete branch in handleIngredientToggle)
      await user.click(flourCheckbox);
      expect(flourCheckbox).not.toBeChecked();
    });

    it("should change scale factor when scale buttons are clicked", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Scalable Recipe",
          description: null,
          servings: "4",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "Prepare ingredients",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 2,
                  unit: { name: "cups" },
                  ingredientRef: { name: "flour" },
                },
              ],
              usingSteps: [],
            },
          ],
        },
        isOwner: false,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Wait for recipe to render
      await screen.findByRole("heading", { name: "Scalable Recipe" });
      // The scale is Ouro HX's NumberField, described by the scaled servings.
      await openScale();
      const scale = screen.getByRole("textbox", { name: "Scale" });
      expect(scale).toHaveValue("1");
      expect(scale).toHaveAccessibleDescription("Serves 4");

      // Increase scale a quarter at a time.
      await user.click(screen.getByRole("button", { name: "Increase scale" }));
      expect(scale).toHaveValue("1.25");
      expect(scale).toHaveAccessibleDescription("Serves 5");

      // Decrease scale back to the recipe as written.
      await user.click(screen.getByRole("button", { name: "Decrease scale" }));
      expect(scale).toHaveValue("1");
      expect(scale).toHaveAccessibleDescription("Serves 4");
    });

    it("should clear ingredient and step-output progress when clicking Clear progress", async () => {
      const user = userEvent.setup();
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Progress Recipe",
          description: null,
          servings: "4",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Prep",
              description: "First step",
              ingredients: [
                {
                  id: "ing-1",
                  quantity: 1,
                  unit: { name: "cup" },
                  ingredientRef: { name: "flour" },
                },
              ],
              usingSteps: [],
            },
            {
              id: "step-2",
              stepNum: 2,
              stepTitle: "Combine",
              description: "Use output",
              ingredients: [],
              usingSteps: [
                {
                  id: "use-1",
                  outputStepNum: 1,
                  outputOfStep: { stepNum: 1, stepTitle: "Prep" },
                },
              ],
            },
          ],
        },
        isOwner: false,
        cookbooks: [],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { name: "Progress Recipe" });

      const checkboxes = screen.getAllByRole("checkbox");
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);
      // Nothing is ticked yet, so there is nothing to clear (finding 15): the button keeps its room
      // on the Steps line but is invisible, disabled and hidden from assistive technology.
      expect(screen.queryByRole("button", { name: "Clear progress" })).toBeNull();
      expect(screen.getByTestId("clear-progress-button").closest("[data-state]")).toHaveAttribute("data-state", "reserved");

      await user.click(checkboxes[0]);
      await user.click(checkboxes[1]);
      expect(checkboxes[0]).toBeChecked();
      expect(checkboxes[1]).toBeChecked();

      await user.click(screen.getByRole("button", { name: "Clear progress" }));
      expect(checkboxes[0]).not.toBeChecked();
      expect(checkboxes[1]).not.toBeChecked();
      expect(screen.queryByRole("button", { name: "Clear progress" })).toBeNull();
      expect(screen.getByTestId("clear-progress-button").closest("[data-state]")).toHaveAttribute("data-state", "reserved");
    });

    it("should keep cookbook-save controls out of the recipe page", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Recipe to Save to Cookbook",
          description: null,
          servings: null,
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [],
        },
        isOwner: true,
        cookbooks: [
          { id: "cb-1", title: "My Favorites" },
          { id: "cb-2", title: "Quick Meals" },
        ],
        savedInCookbookIds: [],
      };

      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);

      // Save functionality is tested through the registered recipe actions.
      await screen.findByRole("heading", { name: "Recipe to Save to Cookbook" });
      expect(screen.getByTestId("recipe-header-save-action")).toHaveAccessibleName("Save");
    });
  });

  describe("on paper", () => {
    it("prints where the recipe lives and leaves the cooks log and cook-mode hints off the page", async () => {
      const mockData = {
        recipe: {
          id: "recipe-1",
          title: "Printed Recipe",
          description: null,
          servings: "4 servings",
          coverImageUrl: null,
          chef: { id: "user-1", username: "testchef" },
          steps: [
            {
              id: "step-1",
              stepNum: 1,
              stepTitle: "Boil",
              description: "Boil the water.",
              ingredients: [],
              usingSteps: [],
            },
          ],
        },
        isOwner: false,
        isAuthenticated: false,
        canonicalUrl: "https://spoonjoy.app/recipes/recipe-1",
      };
      const Stub = createTestRoutesStub([
        { path: "/recipes/:id", Component: RecipeDetail, loader: () => mockData },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-1"]} />);
      await screen.findByRole("heading", { level: 1, name: "Printed Recipe" });

      const source = screen.getByTestId("recipe-print-source");
      expect(source).toHaveTextContent("From Spoonjoy: https://spoonjoy.app/recipes/recipe-1");
      expect(source).toHaveClass("hidden", "print:block");
      expect(screen.getByTestId("recipe-cooks")).toHaveClass("print:hidden");
      expect(screen.getByText("Tap ingredients as you go")).toHaveClass("print:hidden");
      // .sj-eyebrow sets display itself, so the eyebrow is hidden by the stylesheet's unlayered rule.
      expect(screen.getByText("Cook mode", { selector: "p" })).toHaveClass("sj-print-hidden");
      expect(document.getElementById("step-1")).toHaveClass("print:break-inside-avoid");
    });

    it("prints no source line when the page has no canonical address", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          loader: () => ({
            recipe: {
              id: "recipe-2",
              title: "Unlisted Recipe",
              description: null,
              servings: null,
              coverImageUrl: null,
              chef: { id: "user-1", username: "testchef" },
              steps: [],
            },
            isOwner: false,
            isAuthenticated: false,
          }),
        },
      ]);

      render(<Stub initialEntries={["/recipes/recipe-2"]} />);
      await screen.findByRole("heading", { level: 1, name: "Unlisted Recipe" });
      expect(screen.queryByTestId("recipe-print-source")).toBeNull();
    });
  });

  describe("when the recipe is gone", () => {
    it("shows a recipe-specific page for a deleted recipe, without its chef", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          ErrorBoundary: RecipeDetailErrorBoundary,
          loader: () => {
            // A stale body from an older build that still names the chef: the page ignores it.
            throw Response.json({ message: "Recipe not found", deleted: true, chefUsername: "ari" }, { status: 404 });
          },
        },
      ]);
      render(<Stub initialEntries={["/recipes/gone"]} />);
      expect(await screen.findByRole("heading", { level: 1, name: "This recipe was deleted." })).toBeInTheDocument();
      expect(screen.queryByText(/ari/)).toBeNull();
      expect(screen.queryByRole("link", { name: /kitchen/ })).toBeNull();
    });

    it("treats a bare 404 as a recipe that never existed", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          ErrorBoundary: RecipeDetailErrorBoundary,
          loader: () => {
            throw new Response("Recipe not found", { status: 404 });
          },
        },
      ]);
      // Someone was cooking it here by its timer when it went.
      const recipe = { id: "never", title: "Gone Soup", coverImageUrl: null };
      window.localStorage.setItem("ouro-timer:spoonjoy-cook-timer:never:1", JSON.stringify({ status: "running", duration: 60, endsAt: Date.now() + 60_000 }));
      noteTimerCook(null, { recipe, activeStepId: null, activeStepIndex: 0, stepCount: 1, checkedCount: 0, totalCount: 0 });
      expect(readTimerCooks(null)).toHaveLength(1);
      render(<Stub initialEntries={["/recipes/never"]} />);
      expect(await screen.findByRole("heading", { level: 1, name: "We can't find this recipe." })).toBeInTheDocument();
      expect(readTimerCooks(null)).toEqual([]);
      window.localStorage.clear();
      expect(screen.queryByRole("link", { name: /kitchen/ })).toBeNull();
    });

    it("shows the usual error screen for other errors", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/recipes/:id",
          Component: RecipeDetail,
          ErrorBoundary: RecipeDetailErrorBoundary,
          loader: () => {
            throw new Response("Not yours", { status: 403 });
          },
        },
      ]);
      render(<Stub initialEntries={["/recipes/private"]} />);
      expect(await screen.findByRole("heading", { level: 1, name: "Not allowed." })).toBeInTheDocument();
    });

    it("titles the page as a missing recipe and keeps it out of search engines", () => {
      const error = { status: 404, statusText: "", internal: false, data: {} };
      expect(meta({ data: undefined, error } as any)).toEqual([
        { title: "Recipe not found - Spoonjoy" },
        { name: "robots", content: "noindex" },
      ]);
    });
  });

  describe("action - addToCookbook", () => {
    let testCookbookId: string;

    beforeEach(async () => {
      // Create a cookbook for the test user
      const cookbook = await db.cookbook.create({
        data: {
          title: "Test Cookbook " + faker.string.alphanumeric(6),
          authorId: testUserId,
        },
      });
      testCookbookId = cookbook.id;
    });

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

      return new UndiciRequest(`http://localhost:3000/recipes/${recipeId}`, {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should add recipe to cookbook successfully", async () => {
      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: testCookbookId },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true });

      // Verify recipe is in cookbook
      const recipeInCookbook = await db.recipeInCookbook.findUnique({
        where: {
          cookbookId_recipeId: {
            cookbookId: testCookbookId,
            recipeId: recipeId,
          },
        },
      });
      expect(recipeInCookbook).not.toBeNull();
      expect(recipeInCookbook?.addedById).toBe(testUserId);
    });

    it("maps a cutover trigger while adding to a cookbook and rolls back membership and cookbook touch", async () => {
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: testCookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      await installRecipeDetailAbortTrigger("RecipeInCookbook", "INSERT");
      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: testCookbookId },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.recipeInCookbook.count({ where: { cookbookId: testCookbookId, recipeId } }),
      ).resolves.toBe(0);
      await expect(
        db.cookbook.findUniqueOrThrow({
          where: { id: testCookbookId },
          select: { updatedAt: true },
        }),
      ).resolves.toEqual({ updatedAt: baselineUpdatedAt });
    });

    it("should return success even if recipe already in cookbook", async () => {
      // First add the recipe
      await db.recipeInCookbook.create({
        data: {
          cookbookId: testCookbookId,
          recipeId: recipeId,
          addedById: testUserId,
        },
      });

      // Try to add again
      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: testCookbookId },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Should still return success (idempotent)
      expect(result).toEqual({ success: true });
    });

    it("should reject direct addToCookbook submissions for a soft-deleted recipe", async () => {
      await db.recipe.update({
        where: { id: recipeId },
        data: { deletedAt: new Date() },
      });

      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: testCookbookId },
        testUserId
      );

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
      await expect(db.recipeInCookbook.count({ where: { cookbookId: testCookbookId, recipeId } })).resolves.toBe(0);
    });

    it("should throw 403 when trying to add to someone elses cookbook", async () => {
      const otherCookbook = await db.cookbook.create({
        data: {
          title: "Other User Cookbook " + faker.string.alphanumeric(6),
          authorId: otherUserId,
        },
      });

      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: otherCookbook.id },
        testUserId // testUser trying to add to otherUser's cookbook
      );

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

    it("should throw 403 when cookbook does not exist", async () => {
      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: "nonexistent-cookbook-id" },
        testUserId
      );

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

    it("should allow non-owner to add recipe to their own cookbook", async () => {
      const otherUserCookbook = await db.cookbook.create({
        data: {
          title: "Other User Own Cookbook " + faker.string.alphanumeric(6),
          authorId: otherUserId,
        },
      });

      // otherUser adding testUser's recipe to otherUser's cookbook (allowed)
      const request = await createFormRequest(
        { intent: "addToCookbook", cookbookId: otherUserCookbook.id },
        otherUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true });
    });

    it("should do nothing when cookbookId is not provided", async () => {
      const request = await createFormRequest(
        { intent: "addToCookbook" }, // No cookbookId
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      // Falls through to return null since no cookbookId
      expect(result).toBeNull();
    });

    it("should remove recipe from cookbook successfully", async () => {
      await db.recipeInCookbook.create({
        data: {
          cookbookId: testCookbookId,
          recipeId,
          addedById: testUserId,
        },
      });

      const request = await createFormRequest(
        { intent: "removeFromCookbook", cookbookId: testCookbookId },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any);

      expect(result).toEqual({ success: true });

      const recipeInCookbook = await db.recipeInCookbook.findUnique({
        where: {
          cookbookId_recipeId: {
            cookbookId: testCookbookId,
            recipeId,
          },
        },
      });
      expect(recipeInCookbook).toBeNull();
    });

    it("maps a cutover trigger while removing from a cookbook and rolls back membership and cookbook touch", async () => {
      const membership = await db.recipeInCookbook.create({
        data: {
          cookbookId: testCookbookId,
          recipeId,
          addedById: testUserId,
        },
      });
      const baselineUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await db.cookbook.update({
        where: { id: testCookbookId },
        data: { updatedAt: baselineUpdatedAt },
      });
      await installRecipeDetailAbortTrigger("RecipeInCookbook", "DELETE");
      const request = await createFormRequest(
        { intent: "removeFromCookbook", cookbookId: testCookbookId },
        testUserId,
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any).catch((error) => error);

      await expectProductActivationPendingResponse(result);
      await expect(
        db.recipeInCookbook.findUnique({ where: { id: membership.id } }),
      ).resolves.toEqual(membership);
      await expect(
        db.cookbook.findUniqueOrThrow({
          where: { id: testCookbookId },
          select: { updatedAt: true },
        }),
      ).resolves.toEqual({ updatedAt: baselineUpdatedAt });
    });

    it("rethrows an unrelated failure while removing from a cookbook", async () => {
      await db.recipeInCookbook.create({
        data: {
          cookbookId: testCookbookId,
          recipeId,
          addedById: testUserId,
        },
      });
      await installRecipeDetailAbortTrigger(
        "RecipeInCookbook",
        "DELETE",
        "ordinary_remove_cookbook_failure",
      );

      await expect(action({
        request: await createFormRequest(
          { intent: "removeFromCookbook", cookbookId: testCookbookId },
          testUserId,
        ),
        context: { cloudflare: { env: null } },
        params: { id: recipeId },
      } as any)).rejects.toMatchObject({ code: "P2003" });
    });

    it("should throw 403 when removing from someone else's cookbook", async () => {
      const otherCookbook = await db.cookbook.create({
        data: {
          title: "Other User Cookbook Remove " + faker.string.alphanumeric(6),
          authorId: otherUserId,
        },
      });

      const request = await createFormRequest(
        { intent: "removeFromCookbook", cookbookId: otherCookbook.id },
        testUserId
      );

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
  });
});
