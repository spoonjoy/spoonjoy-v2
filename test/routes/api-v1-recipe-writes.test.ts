import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faker } from "@faker-js/faker";
import { Request as UndiciRequest } from "undici";
import { action } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import {
  hashIdempotencyRequest,
  reserveIdempotencyKey,
} from "~/lib/api-idempotency.server";
import { resolveApiV1ScopeRequirement } from "~/lib/api-v1.server";
import { ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } from "~/lib/recipe-title-uniqueness.server";
import * as placeholderCoverModule from "~/lib/ai-placeholder-cover.server";
import * as recipeReadsModule from "~/lib/api-recipe-reads.server";
import * as recipeWritesModule from "~/lib/api-v1-recipe-writes.server";
import { getLocalDb } from "~/lib/db.server";
import { expectConsoleError } from "../warning-policy";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser, getOrCreateIngredientRef, getOrCreateUnit } from "../utils";

type LocalDb = Awaited<ReturnType<typeof getLocalDb>>;
type MutationMethod = "POST" | "PATCH" | "DELETE";

const VAPID_ENV = {
  VAPID_PUBLIC_KEY: "pub",
  VAPID_PRIVATE_KEY: "priv",
  VAPID_SUBJECT: "mailto:test@example.com",
};

function routeArgs(request: Request, splat: string, context: Record<string, unknown> = {}) {
  return {
    request,
    params: { "*": splat },
    context: { cloudflare: { env: null, ...context } },
  } as never;
}

function mutationRequest(
  method: MutationMethod,
  path: string,
  token: string,
  requestId: string,
  body: unknown,
) {
  return new UndiciRequest(`http://localhost/api/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Request-Id": requestId,
    },
    body: JSON.stringify(body),
  }) as unknown as Request;
}

async function readJson(response: Response) {
  return await response.json() as Record<string, any>;
}

function expectExactKeys(value: Record<string, unknown>, keys: string[]) {
  expect(Object.keys(value).sort()).toEqual([...keys].sort());
}

function expectPrivateEnvelopeHeaders(response: Response, requestId: string) {
  expect(response.headers.get("Content-Type")).toContain("application/json");
  expect(response.headers.get("X-Request-Id")).toBe(requestId);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Pragma")).toBe("no-cache");
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type, X-Request-Id, X-Client-Mutation-Id");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, PATCH, PUT, DELETE, OPTIONS");
  expect(response.headers.get("Access-Control-Expose-Headers")).toBe("X-Request-Id, Retry-After");
}

function expectSuccessEnvelope(payload: Record<string, any>, requestId: string) {
  expectExactKeys(payload, ["ok", "requestId", "data"]);
  expect(payload.ok).toBe(true);
  expect(payload.requestId).toBe(requestId);
}

function expectErrorEnvelope(payload: Record<string, any>, requestId: string, code: string, status: number) {
  expectExactKeys(payload, ["ok", "requestId", "error"]);
  expect(payload).toMatchObject({
    ok: false,
    requestId,
    error: { code, status, message: expect.any(String) },
  });
}

function expectMutationShape(mutation: Record<string, unknown>, clientMutationId: string, replayed: boolean) {
  expectExactKeys(mutation, ["clientMutationId", "replayed"]);
  expect(mutation).toEqual({ clientMutationId, replayed });
}

async function expectInProgress(response: Response, requestId: string) {
  expect(response.status).toBe(409);
  expectErrorEnvelope(await readJson(response), requestId, "idempotency_in_progress", 409);
}

function expectChefShape(chef: Record<string, unknown>) {
  expectExactKeys(chef, ["id", "username"]);
  expect(typeof chef.id).toBe("string");
  expect(typeof chef.username).toBe("string");
}

function expectAttributionShape(attribution: Record<string, any>) {
  expectExactKeys(attribution, ["canonicalUrl", "creditText", "sourceHost", "sourceRecipe", "sourceUrl"]);
  expect(attribution.canonicalUrl).toMatch(/^https:\/\/spoonjoy\.app\/recipes\//);
  expect(typeof attribution.creditText).toBe("string");
  expect(attribution.sourceHost === null || typeof attribution.sourceHost === "string").toBe(true);
  expect(attribution.sourceUrl === null || typeof attribution.sourceUrl === "string").toBe(true);
  if (attribution.sourceRecipe) {
    expectExactKeys(attribution.sourceRecipe, ["canonicalUrl", "chef", "deleted", "href", "id", "title"]);
    expect(typeof attribution.sourceRecipe.id).toBe("string");
    expect(typeof attribution.sourceRecipe.deleted).toBe("boolean");
    if (attribution.sourceRecipe.chef) {
      expectChefShape(attribution.sourceRecipe.chef);
    }
  }
}

function expectRecipeDetailShape(recipe: Record<string, any>) {
  expectExactKeys(recipe, [
    "attribution",
    "canonicalUrl",
    "chef",
    "cookbooks",
    "coverImageUrl",
    "coverProvenanceLabel",
    "coverSourceType",
    "coverVariant",
    "createdAt",
    "description",
    "href",
    "id",
    "servings",
    "steps",
    "title",
    "updatedAt",
    "visibility",
  ]);
  expect(typeof recipe.id).toBe("string");
  expect(typeof recipe.title).toBe("string");
  expect(recipe.description === null || typeof recipe.description === "string").toBe(true);
  expect(recipe.servings === null || typeof recipe.servings === "string").toBe(true);
  expectChefShape(recipe.chef);
  expect(recipe.href).toBe(`/recipes/${recipe.id}`);
  expect(recipe.canonicalUrl).toBe(`https://spoonjoy.app/recipes/${recipe.id}`);
  expect(typeof recipe.createdAt).toBe("string");
  expect(typeof recipe.updatedAt).toBe("string");
  expectAttributionShape(recipe.attribution);
  expect(Array.isArray(recipe.steps)).toBe(true);
  expect(Array.isArray(recipe.cookbooks)).toBe(true);
  for (const step of recipe.steps) {
    expectExactKeys(step, ["description", "duration", "id", "ingredients", "stepNum", "stepTitle", "usingSteps"]);
    expect(typeof step.id).toBe("string");
    expect(typeof step.stepNum).toBe("number");
    expect(step.stepTitle === null || typeof step.stepTitle === "string").toBe(true);
    expect(typeof step.description).toBe("string");
    expect(step.duration === null || typeof step.duration === "number").toBe(true);
    expect(Array.isArray(step.ingredients)).toBe(true);
    expect(Array.isArray(step.usingSteps)).toBe(true);
    for (const ingredient of step.ingredients) {
      expectExactKeys(ingredient, ["id", "name", "quantity", "unit"]);
      expect(typeof ingredient.id).toBe("string");
      expect(typeof ingredient.name).toBe("string");
      expect(typeof ingredient.quantity).toBe("number");
      expect(typeof ingredient.unit).toBe("string");
    }
  }
}

async function createRecipeWriteFixture(db: LocalDb) {
  const chef = await db.user.create({ data: createTestUser() });
  const otherChef = await db.user.create({ data: createTestUser() });
  const writer = await createApiCredential(db, chef.id, "Recipe writer", { scopes: ["kitchen:write"] });
  const reader = await createApiCredential(db, chef.id, "Recipe reader", { scopes: ["recipes:read"] });
  const otherWriter = await createApiCredential(db, otherChef.id, "Other recipe writer", { scopes: ["kitchen:write"] });
  return { chef, otherChef, writer, reader, otherWriter };
}

async function createRecipeGraph(
  db: LocalDb,
  chefId: string,
  options: {
    title?: string;
    description?: string | null;
    servings?: string | null;
    deletedAt?: Date | null;
    sourceUrl?: string | null;
  } = {},
) {
  const recipe = await db.recipe.create({
    data: {
      ...createTestRecipe(chefId),
      title: options.title ?? `API Recipe ${faker.string.alphanumeric(8)}`,
      description: options.description ?? "Existing recipe for API mutation tests",
      servings: options.servings ?? "4",
      deletedAt: options.deletedAt ?? null,
      sourceUrl: options.sourceUrl ?? null,
    },
  });
  const firstStep = await db.recipeStep.create({
    data: {
      recipeId: recipe.id,
      stepNum: 1,
      stepTitle: "Prep",
      description: "Prep the ingredients.",
      duration: 5,
    },
  });
  await db.recipeStep.create({
    data: {
      recipeId: recipe.id,
      stepNum: 2,
      stepTitle: "Finish",
      description: "Finish the dish.",
      duration: 10,
    },
  });
  const unit = await getOrCreateUnit(db, `cup-${faker.string.alphanumeric(6)}`.toLowerCase());
  const ingredientRef = await getOrCreateIngredientRef(db, `flour-${faker.string.alphanumeric(6)}`.toLowerCase());
  await db.ingredient.create({
    data: {
      recipeId: recipe.id,
      stepNum: firstStep.stepNum,
      quantity: 2,
      unitId: unit.id,
      ingredientRefId: ingredientRef.id,
    },
  });
  await db.stepOutputUse.create({
    data: { recipeId: recipe.id, outputStepNum: 1, inputStepNum: 2 },
  });
  return recipe;
}

async function reserveMutation(
  db: LocalDb,
  input: {
    body: { clientMutationId: string };
    credentialId: string;
    method: MutationMethod;
    operation: string;
    path: string;
    userId: string;
  },
) {
  const reservation = await reserveIdempotencyKey(db, {
    userId: input.userId,
    credentialId: input.credentialId,
    clientKey: `chef:${input.userId}`,
    key: input.body.clientMutationId,
    operation: input.operation,
    requestHash: await hashIdempotencyRequest({
      method: input.method,
      path: `/api/v1/${input.path}`,
      body: input.body,
    }),
  });
  if (reservation.status !== "reserved") throw new Error("expected idempotency reservation");
  return reservation.record;
}

describe("API v1 recipe write mutations", () => {
  let db: LocalDb;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("declares native recipe write scope rows", () => {
    expect(resolveApiV1ScopeRequirement("POST", "recipes")).toEqual({
      auth: "bearer",
      scopes: ["kitchen:write"],
    });
    expect(resolveApiV1ScopeRequirement("PATCH", "recipes/recipe-1")).toEqual({
      auth: "bearer",
      scopes: ["kitchen:write"],
    });
    expect(resolveApiV1ScopeRequirement("DELETE", "recipes/recipe-1")).toEqual({
      auth: "bearer",
      scopes: ["kitchen:write"],
    });
    expect(resolveApiV1ScopeRequirement("POST", "recipes/recipe-1/fork")).toEqual({
      auth: "bearer",
      scopes: ["kitchen:write"],
    });
  });

  it("creates a recipe graph with exact mutation envelope and replay semantics", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const body = {
      clientMutationId: "recipe-create-graph",
      title: `  Native Pancakes ${faker.string.alphanumeric(8)}  `,
      description: "  Breakfast for the native app  ",
      servings: " 4 ",
      steps: [
        {
          stepTitle: " Mix ",
          description: " Mix dry ingredients ",
          duration: 5,
          ingredients: [{ quantity: 2, unit: " Cup ", name: " Flour " }],
        },
        {
          stepTitle: null,
          description: "Cook until golden",
          duration: null,
          ingredients: [],
        },
      ],
    };

    const first = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_create", body),
      "recipes",
    ));
    const firstPayload = await readJson(first);

    expect(first.status).toBe(201);
    expectPrivateEnvelopeHeaders(first, "req_recipe_create");
    expectSuccessEnvelope(firstPayload, "req_recipe_create");
    expectExactKeys(firstPayload.data, ["created", "mutation", "recipe"]);
    expect(firstPayload.data.created).toBe(true);
    expectMutationShape(firstPayload.data.mutation, "recipe-create-graph", false);
    expectRecipeDetailShape(firstPayload.data.recipe);
    expect(firstPayload.data.recipe).toMatchObject({
      title: expect.stringMatching(/^Native Pancakes /),
      description: "Breakfast for the native app",
      servings: "4",
      chef: { id: fixture.chef.id, username: fixture.chef.username },
      coverImageUrl: null,
      coverProvenanceLabel: null,
      coverSourceType: null,
      coverVariant: null,
      steps: [
        {
          stepNum: 1,
          stepTitle: "Mix",
          description: "Mix dry ingredients",
          duration: 5,
          ingredients: [{ name: "flour", quantity: 2, unit: "cup" }],
        },
        {
          stepNum: 2,
          stepTitle: null,
          description: "Cook until golden",
          duration: null,
          ingredients: [],
        },
      ],
    });

    const persisted = await db.recipe.findUniqueOrThrow({
      where: { id: firstPayload.data.recipe.id },
      include: { steps: { include: { ingredients: { include: { unit: true, ingredientRef: true } } } } },
    });
    expect(persisted.chefId).toBe(fixture.chef.id);
    expect(persisted.deletedAt).toBeNull();
    expect(persisted.steps).toHaveLength(2);

    const replay = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_create_replay", body),
      "recipes",
    ));
    const replayPayload = await readJson(replay);
    const expectedReplay = structuredClone(firstPayload);
    expectedReplay.requestId = "req_recipe_create_replay";
    expectedReplay.data.mutation.replayed = true;

    expect(replay.status).toBe(201);
    expectPrivateEnvelopeHeaders(replay, "req_recipe_create_replay");
    expect(replayPayload).toEqual(expectedReplay);
  });

  describe("placeholder cover on create", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function createBody(clientMutationId: string, extra: Record<string, unknown> = {}) {
      return {
        clientMutationId,
        title: `Placeholder Soup ${faker.string.alphanumeric(8)}`,
        description: "  A soup  ",
        steps: [{ stepTitle: null, description: "Simmer", duration: null, ingredients: [] }],
        ...extra,
      };
    }

    it("schedules an AI placeholder cover for a new recipe, as the website does", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const waitUntil = vi.fn((promise: Promise<unknown>) => { void promise.catch(() => undefined); });
      const body = createBody("recipe-create-placeholder");

      const response = await action(routeArgs(
        mutationRequest("POST", "recipes", fixture.writer.token, "req_placeholder", body),
        "recipes",
        { env: null, ctx: { waitUntil } },
      ));
      const payload = await readJson(response);

      expect(response.status).toBe(201);
      // The deferred tasks: the bearer credential's lastUsedAt write, the recipe write itself and the placeholder.
      expect(waitUntil).toHaveBeenCalledTimes(3);
      await vi.waitFor(() => expect(placeholder).toHaveBeenCalledTimes(1));
      const cover = await db.recipeCover.findFirstOrThrow({ where: { recipeId: payload.data.recipe.id } });
      expect(cover).toMatchObject({ sourceType: "ai-placeholder", status: "processing", generationStatus: "processing", imageUrl: "", createdById: fixture.chef.id });
      expect(placeholder).toHaveBeenCalledWith(expect.objectContaining({
        userId: fixture.chef.id,
        recipeId: payload.data.recipe.id,
        coverId: cover.id,
        title: body.title,
        description: "A soup",
        suppressAutoActivation: false,
      }));
      // The response contract is unchanged: the web redirect carries no generation status either.
      expectExactKeys(payload.data, ["created", "mutation", "recipe"]);
    });

    it("runs the scheduling inline when there is no waitUntil", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);

      const response = await action(routeArgs(
        mutationRequest("POST", "recipes", fixture.writer.token, "req_placeholder_inline", createBody("recipe-create-placeholder-inline")),
        "recipes",
      ));

      expect(response.status).toBe(201);
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("does not schedule a placeholder when the request tries to set a cover", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);

      const response = await action(routeArgs(
        mutationRequest("POST", "recipes", fixture.writer.token, "req_placeholder_cover", createBody("recipe-create-with-cover", { coverImageUrl: "https://example.com/x.jpg" })),
        "recipes",
      ));

      // Create has no cover field, so a cover is rejected before anything is written or scheduled.
      expect(response.status).toBe(400);
      expect(placeholder).not.toHaveBeenCalled();
      expect(await db.recipeCover.count()).toBe(0);
    });

    it("does not schedule again when a create is replayed", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const body = createBody("recipe-create-placeholder-replay");
      for (const id of ["req_a", "req_b"]) {
        const response = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, id, body), "recipes"));
        expect(response.status).toBe(201);
      }
      expect(placeholder).toHaveBeenCalledTimes(1);
      expect(await db.recipeCover.count()).toBe(1);
    });

    // A create commits the recipe with its placeholder cover, then schedules the placeholder's
    // generation. Recovery used to answer "created" from the recipe row alone, so a retry after
    // the first attempt stopped in between was told a placeholder was on its way when none was.
    async function committedCreateWithoutSchedule(
      fixture: Awaited<ReturnType<typeof createRecipeWriteFixture>>,
      clientMutationId: string,
      { withPlaceholder = true }: { withPlaceholder?: boolean } = {},
    ) {
      const body = createBody(clientMutationId);
      const reservation = await reserveMutation(db, {
        body,
        credentialId: fixture.writer.credential.id,
        method: "POST",
        operation: "recipes.create",
        path: "recipes",
        userId: fixture.chef.id,
      });
      const placeholderCoverId = crypto.randomUUID();
      await db.recipe.create({ data: { id: reservation.id, chefId: fixture.chef.id, title: body.title, description: "A soup" } });
      if (withPlaceholder) {
        await db.recipeCover.create({
          data: { id: placeholderCoverId, recipeId: reservation.id, imageUrl: "", sourceType: "ai-placeholder", status: "processing", generationStatus: "processing", createdById: fixture.chef.id },
        });
      }
      return { body, reservation, placeholderCoverId };
    }

    it("answers a retry as in progress, not created, while the first attempt may still schedule the placeholder", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const { body } = await committedCreateWithoutSchedule(fixture, "recipe-create-retry-before-schedule");

      const retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_retry_before_schedule", body), "recipes"));

      expect(retry.status).toBe(409);
      expect((await readJson(retry)).error).toMatchObject({ code: "idempotency_in_progress" });
      expect(placeholder).not.toHaveBeenCalled();
    });

    it("schedules the placeholder from recovery when the first attempt stopped before scheduling it", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const { body, reservation, placeholderCoverId } = await committedCreateWithoutSchedule(fixture, "recipe-create-stopped-before-schedule");
      // Long enough ago that the first attempt, which schedules right after its commit, has stopped.
      await db.apiIdempotencyKey.update({ where: { id: reservation.id }, data: { updatedAt: new Date(Date.now() - 60_000) } });

      const retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_retry_after_stop", body), "recipes"));

      expect(retry.status).toBe(201);
      expect((await readJson(retry)).data).toMatchObject({
        created: true,
        recipe: { id: reservation.id },
        mutation: { clientMutationId: body.clientMutationId, replayed: true },
      });
      expect(placeholder).toHaveBeenCalledTimes(1);
      expect(placeholder).toHaveBeenCalledWith(expect.objectContaining({ recipeId: reservation.id, coverId: placeholderCoverId, title: body.title }));

      const replay = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_retry_after_stop_again", body), "recipes"));
      expect(replay.status).toBe(201);
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("schedules the placeholder once when two retries recover the same stopped create at the same time", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const { body, reservation } = await committedCreateWithoutSchedule(fixture, "recipe-create-two-recoveries");
      await db.apiIdempotencyKey.update({ where: { id: reservation.id }, data: { updatedAt: new Date(Date.now() - 60_000) } });

      const [one, two] = await Promise.all([
        action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_two_recoveries_one", body), "recipes")),
        action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_two_recoveries_two", body), "recipes")),
      ]);

      expect([one.status, two.status]).toEqual([201, 201]);
      // Each run spends a quota unit and a provider call, so only one recovery may schedule.
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("leaves the placeholder to the retry that claimed the stopped create first", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const { body, reservation } = await committedCreateWithoutSchedule(fixture, "recipe-create-claim-lost");
      await db.apiIdempotencyKey.update({ where: { id: reservation.id }, data: { updatedAt: new Date(Date.now() - 60_000) } });
      // Another retry claims the finished marker between this retry's check and its own claim, so
      // this claim meets the marker's unique key (P2002). The race test above reaches that only
      // when the two requests happen to interleave; this pins it.
      const originalCreate = db.apiMutationTombstone.create;
      const claim = vi.fn(async (args: Parameters<typeof originalCreate>[0]) => {
        await originalCreate(args);
        return originalCreate(args);
      });
      db.apiMutationTombstone.create = claim as unknown as typeof originalCreate;
      let retry: Response;
      try {
        retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_claim_lost", body), "recipes"));
      } finally {
        db.apiMutationTombstone.create = originalCreate;
      }

      expect(claim).toHaveBeenCalledTimes(1);
      expect(retry.status).toBe(201);
      expect(placeholder).not.toHaveBeenCalled();
    });

    it("recovers a finished create without scheduling its placeholder again", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const body = createBody("recipe-create-finished-recover");
      const originalUpdate = db.apiIdempotencyKey.update;
      db.apiIdempotencyKey.update = vi.fn()
        .mockRejectedValueOnce(new Error("save failed"))
        .mockRejectedValueOnce(new Error("save failed again")) as unknown as typeof db.apiIdempotencyKey.update;
      // The committed create is still answered 201; the unsaved key is reported once.
      expectConsoleError("[api-v1] idempotency_completion_failed", {
        requestId: "req_finished_first",
        operation: "recipes.create",
        error: "save failed again",
      });
      try {
        const first = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_finished_first", body), "recipes"));
        expect(first.status).toBe(201);
      } finally {
        db.apiIdempotencyKey.update = originalUpdate;
      }

      const retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_finished_retry", body), "recipes"));

      expect(retry.status).toBe(201);
      expect((await readJson(retry)).data.mutation).toMatchObject({ replayed: true });
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("recovers a stopped create that has no placeholder cover without scheduling one", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const { body, reservation } = await committedCreateWithoutSchedule(fixture, "recipe-create-stopped-no-placeholder", { withPlaceholder: false });
      await db.apiIdempotencyKey.update({ where: { id: reservation.id }, data: { updatedAt: new Date(Date.now() - 60_000) } });

      const retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_stopped_no_placeholder", body), "recipes"));

      expect(retry.status).toBe(201);
      expect(placeholder).not.toHaveBeenCalled();
    });

    it("schedules the placeholder from recovery when the write throws after its commit", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const realCreate = recipeWritesModule.createNativeRecipe;
      vi.spyOn(recipeWritesModule, "createNativeRecipe").mockImplementation(async (...args) => {
        await realCreate(...args);
        throw new Error("failed after commit");
      });
      const body = createBody("recipe-create-throws-after-commit");

      const response = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_throws_after_commit", body), "recipes"));

      expect(response.status).toBe(201);
      expect((await readJson(response)).data).toMatchObject({ created: true, recipe: { title: body.title } });
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("still answers created when the finish marker cannot be saved", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const originalCreate = db.apiMutationTombstone.create;
      db.apiMutationTombstone.create = vi.fn().mockRejectedValue(new Error("marker failed\nwith detail")) as unknown as typeof db.apiMutationTombstone.create;
      expectConsoleError("[api-v1] write_finished_mark_failed", { operation: "recipes.create", error: "marker failed" });

      try {
        const response = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_marker_fails", createBody("recipe-create-marker-fails")), "recipes"));
        expect(response.status).toBe(201);
        expect(placeholder).toHaveBeenCalledTimes(1);
      } finally {
        db.apiMutationTombstone.create = originalCreate;
      }
    });

    it("does not schedule the placeholder twice when the marker and the response read both fail", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      vi.spyOn(recipeReadsModule, "loadApiRecipeWithPrisma").mockRejectedValueOnce(new Error("read failed"));
      const originalCreate = db.apiMutationTombstone.create;
      db.apiMutationTombstone.create = vi.fn().mockRejectedValue("marker failed") as unknown as typeof db.apiMutationTombstone.create;
      expectConsoleError("[api-v1] write_finished_mark_failed", { operation: "recipes.create", error: "marker failed" });
      expectConsoleError("[api-v1] write_finished_mark_failed", { operation: "recipes.create", error: "marker failed" });
      const body = createBody("recipe-create-marker-and-read-fail");

      try {
        const response = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_marker_read_fail", body), "recipes"));
        expect(response.status).toBe(201);
        expect((await readJson(response)).data).toMatchObject({ created: true, recipe: { title: body.title } });
        expect(placeholder).toHaveBeenCalledTimes(1);
      } finally {
        db.apiMutationTombstone.create = originalCreate;
      }
    });

    it("still creates the recipe when scheduling the placeholder fails", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const error = new Error("scheduler down");
      vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockRejectedValue(error);
      expectConsoleError("recipe save follow-up failed", { surface: "recipe_create", error });

      const response = await action(routeArgs(
        mutationRequest("POST", "recipes", fixture.writer.token, "req_placeholder_fail", createBody("recipe-create-placeholder-fail")),
        "recipes",
      ));
      const payload = await readJson(response);

      expect(response.status).toBe(201);
      expect(await db.recipe.findUnique({ where: { id: payload.data.recipe.id } })).not.toBeNull();
    });
  });

  describe("when D1 is briefly unavailable", () => {
    const NETWORK_LOST = "D1_ERROR: Network connection lost.";

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function createBody(clientMutationId: string) {
      return {
        clientMutationId,
        title: `Unavailable Soup ${faker.string.alphanumeric(8)}`,
        steps: [{ stepTitle: null, description: "Simmer", duration: null, ingredients: [] }],
      };
    }

    async function expectTemporarilyUnavailable(response: Response, requestId: string) {
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expectPrivateEnvelopeHeaders(response, requestId);
      const payload = await readJson(response);
      expectErrorEnvelope(payload, requestId, "temporarily_unavailable", 503);
      expect(payload.error.details).toEqual({ retryAfterSeconds: 1 });
    }

    it.each([
      ["never reached the database", "lost"],
      ["committed late, after the first request had answered", "late"],
    ] as const)("answers 503 when the create %s, and the retry with the same clientMutationId creates one recipe", async (_case, outcome) => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const realCreate = recipeWritesModule.createNativeRecipe;
      let lateWrite: (() => Promise<unknown>) | null = null;
      vi.spyOn(recipeWritesModule, "createNativeRecipe").mockImplementationOnce(async (...args) => {
        if (outcome === "late") lateWrite = () => realCreate(...args);
        throw new Error(NETWORK_LOST);
      });
      const body = createBody(`recipe-create-unavailable-${outcome}`);

      const first = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_unavailable_first", body), "recipes"));
      await expectTemporarilyUnavailable(first, "req_unavailable_first");
      const key = await db.apiIdempotencyKey.findFirstOrThrow({ where: { key: body.clientMutationId } });
      expect(key).toMatchObject({ responseStatus: 503, responseBody: null });
      await (lateWrite as (() => Promise<unknown>) | null)?.();

      const retry = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_unavailable_retry", body), "recipes"));
      expect(retry.status).toBe(201);
      const payload = await readJson(retry);
      expect(payload.data).toMatchObject({ recipe: { id: key.id, title: body.title } });
      expect(await db.recipe.count({ where: { chefId: fixture.chef.id, title: body.title } })).toBe(1);
      expect(placeholder).toHaveBeenCalledTimes(1);

      const replay = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_unavailable_replay", body), "recipes"));
      expect(replay.status).toBe(201);
      expect((await readJson(replay)).data.mutation).toEqual({ clientMutationId: body.clientMutationId, replayed: true });
    });

    it("answers the recipe a create committed when only its answer was lost, without a 503", async () => {
      const fixture = await createRecipeWriteFixture(db);
      const placeholder = vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      const realCreate = recipeWritesModule.createNativeRecipe;
      vi.spyOn(recipeWritesModule, "createNativeRecipe").mockImplementationOnce(async (...args) => {
        await realCreate(...args);
        throw new Error(NETWORK_LOST);
      });
      const body = createBody("recipe-create-unavailable-lost-answer");

      const first = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_lost_answer", body), "recipes"));
      expect(first.status).toBe(201);
      const key = await db.apiIdempotencyKey.findFirstOrThrow({ where: { key: body.clientMutationId } });
      expect((await readJson(first)).data).toMatchObject({ recipe: { id: key.id, title: body.title } });
      expect(key.responseStatus).toBe(201);
      expect(await db.recipe.count({ where: { chefId: fixture.chef.id, title: body.title } })).toBe(1);
      expect(placeholder).toHaveBeenCalledTimes(1);
    });

    it("answers 503 when D1 also refuses the check for a committed create", async () => {
      const fixture = await createRecipeWriteFixture(db);
      vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      vi.spyOn(recipeWritesModule, "createNativeRecipe").mockRejectedValueOnce(new Error(NETWORK_LOST));
      const originalFindFirst = db.recipe.findFirst;
      db.recipe.findFirst = vi.fn().mockRejectedValue(new Error(NETWORK_LOST)) as unknown as typeof db.recipe.findFirst;
      const body = createBody("recipe-create-recovery-unavailable");

      try {
        const first = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_recovery_unavailable", body), "recipes"));
        await expectTemporarilyUnavailable(first, "req_recovery_unavailable");
      } finally {
        db.recipe.findFirst = originalFindFirst;
      }
      await expect(db.apiIdempotencyKey.findFirstOrThrow({ where: { key: body.clientMutationId } }))
        .resolves.toMatchObject({ responseStatus: 503, responseBody: null });
    });

    it("keeps the key in flight when D1 is still down to release it", async () => {
      const fixture = await createRecipeWriteFixture(db);
      vi.spyOn(placeholderCoverModule, "scheduleAiPlaceholderCover").mockResolvedValue(undefined);
      vi.spyOn(recipeWritesModule, "createNativeRecipe").mockRejectedValueOnce(new Error(NETWORK_LOST));
      const originalUpdateMany = db.apiIdempotencyKey.updateMany;
      db.apiIdempotencyKey.updateMany = vi.fn().mockRejectedValue(new Error(NETWORK_LOST)) as unknown as typeof db.apiIdempotencyKey.updateMany;
      const body = createBody("recipe-create-release-fails");

      try {
        const first = await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_release_fails", body), "recipes"));
        await expectTemporarilyUnavailable(first, "req_release_fails");
      } finally {
        db.apiIdempotencyKey.updateMany = originalUpdateMany;
      }
      await expectInProgress(
        await action(routeArgs(mutationRequest("POST", "recipes", fixture.writer.token, "req_release_fails_retry", body), "recipes")),
        "req_release_fails_retry",
      );
    });
  });

  it("creates steps that use earlier steps' outputs, as the native app sends them on every step", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const body = {
      clientMutationId: "recipe-create-output-uses",
      title: `Layered Lasagna ${faker.string.alphanumeric(8)}`,
      steps: [
        { description: "Make the sauce", ingredients: [{ quantity: 1, unit: "can", name: "tomatoes" }], outputStepNums: [] },
        { description: "Make the bechamel", ingredients: [{ quantity: 2, unit: "cup", name: "milk" }], outputStepNums: [] },
        { description: "Layer and bake", ingredients: [], outputStepNums: [2, 1, 2] },
      ],
    };

    const response = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_create_output_uses", body),
      "recipes",
    ));
    const payload = await readJson(response);

    expect(response.status).toBe(201);
    expectSuccessEnvelope(payload, "req_recipe_create_output_uses");
    const steps = payload.data.recipe.steps as Array<{ stepNum: number; usingSteps: Array<{ inputStepNum: number; outputStepNum: number }> }>;
    expect(steps.map((step) => ({
      stepNum: step.stepNum,
      uses: step.usingSteps.map((use) => `${use.outputStepNum}->${use.inputStepNum}`),
    }))).toEqual([
      { stepNum: 1, uses: [] },
      { stepNum: 2, uses: [] },
      { stepNum: 3, uses: ["1->3", "2->3"] },
    ]);
    const uses = await db.stepOutputUse.findMany({ where: { recipeId: payload.data.recipe.id } });
    expect(uses.map((use) => `${use.outputStepNum}->${use.inputStepNum}`).sort()).toEqual(["1->3", "2->3"]);
  });

  it.each([
    ["a forward reference", [{ description: "Mix", outputStepNums: [2] }, { description: "Bake" }], "steps.0.outputStepNums", "Can only reference previous steps"],
    ["a self reference", [{ description: "Mix" }, { description: "Bake", outputStepNums: [2] }], "steps.1.outputStepNums", "Cannot reference the current step"],
    ["a reference past the request's steps", [{ description: "Mix" }, { description: "Bake", outputStepNums: [7] }], "steps.1.outputStepNums", "Can only reference previous steps"],
    ["a fractional step number", [{ description: "Mix" }, { description: "Bake", outputStepNums: [1.5] }], "steps.1.outputStepNums.0", "steps.1.outputStepNums.0 must be a positive integer"],
    ["step zero", [{ description: "Mix" }, { description: "Bake", outputStepNums: [0] }], "steps.1.outputStepNums.0", "steps.1.outputStepNums.0 must be a positive integer"],
    ["a non-array", [{ description: "Mix" }, { description: "Bake", outputStepNums: 1 }], "steps.1.outputStepNums", "steps.1.outputStepNums must be an array"],
  ])("rejects a recipe create whose step output uses have %s, writing nothing", async (_label, steps, field, message) => {
    const fixture = await createRecipeWriteFixture(db);
    const title = `Rejected Uses ${faker.string.alphanumeric(8)}`;

    const response = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_create_bad_output_use", {
        clientMutationId: `bad-output-use-${faker.string.alphanumeric(8)}`,
        title,
        steps,
      }),
      "recipes",
    ));
    const payload = await readJson(response);

    expect(response.status).toBe(400);
    expectErrorEnvelope(payload, "req_recipe_create_bad_output_use", "validation_error", 400);
    expect(payload.error.details).toEqual({ fieldErrors: { [field]: message } });
    await expect(db.recipe.count({ where: { title } })).resolves.toBe(0);
  });

  it("updates owned recipe metadata and rejects duplicate or cross-owner updates", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const recipe = await createRecipeGraph(db, fixture.chef.id, { title: "Before API Update" });
    const cookbook = await db.cookbook.create({
      data: { title: `Patch Sync ${faker.string.alphanumeric(6)}`, authorId: fixture.chef.id },
    });
    await db.recipeInCookbook.create({
      data: {
        cookbookId: cookbook.id,
        recipeId: recipe.id,
        addedById: fixture.chef.id,
      },
    });
    const oldCookbookUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
    await db.cookbook.update({
      where: { id: cookbook.id },
      data: { updatedAt: oldCookbookUpdatedAt },
    });
    await db.recipe.create({
      data: {
        ...createTestRecipe(fixture.chef.id),
        title: "Already Taken",
      },
    });

    const duplicate = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${recipe.id}`, fixture.writer.token, "req_recipe_patch_duplicate", {
        clientMutationId: "recipe-update-duplicate",
        title: "  Already Taken  ",
      }),
      `recipes/${recipe.id}`,
    ));
    expect(duplicate.status).toBe(400);
    expectPrivateEnvelopeHeaders(duplicate, "req_recipe_patch_duplicate");
    await expect(readJson(duplicate)).resolves.toMatchObject({
      ok: false,
      requestId: "req_recipe_patch_duplicate",
      error: {
        code: "validation_error",
        status: 400,
        details: { fieldErrors: { title: ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } },
      },
    });

    const updateBody = {
      clientMutationId: "recipe-update-metadata",
      title: "  After API Update  ",
      description: null,
      servings: " 6 ",
    };
    const update = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${recipe.id}`, fixture.writer.token, "req_recipe_patch", updateBody),
      `recipes/${recipe.id}`,
    ));
    const updatePayload = await readJson(update);

    expect(update.status).toBe(200);
    expectPrivateEnvelopeHeaders(update, "req_recipe_patch");
    expectSuccessEnvelope(updatePayload, "req_recipe_patch");
    expectExactKeys(updatePayload.data, ["mutation", "recipe", "updated"]);
    expect(updatePayload.data.updated).toBe(true);
    expectMutationShape(updatePayload.data.mutation, "recipe-update-metadata", false);
    expectRecipeDetailShape(updatePayload.data.recipe);
    expect(updatePayload.data.recipe).toMatchObject({
      id: recipe.id,
      title: "After API Update",
      description: null,
      servings: "6",
      steps: expect.any(Array),
    });
    const touchedCookbook = await db.cookbook.findUniqueOrThrow({
      where: { id: cookbook.id },
      select: { updatedAt: true },
    });
    expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldCookbookUpdatedAt.getTime());

    const updateReplay = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${recipe.id}`, fixture.writer.token, "req_recipe_patch_replay", updateBody),
      `recipes/${recipe.id}`,
    ));
    const updateReplayPayload = await readJson(updateReplay);
    const expectedUpdateReplay = structuredClone(updatePayload);
    expectedUpdateReplay.requestId = "req_recipe_patch_replay";
    expectedUpdateReplay.data.mutation.replayed = true;

    expect(updateReplay.status).toBe(200);
    expectPrivateEnvelopeHeaders(updateReplay, "req_recipe_patch_replay");
    expect(updateReplayPayload).toEqual(expectedUpdateReplay);

    const crossOwner = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${recipe.id}`, fixture.otherWriter.token, "req_recipe_patch_cross_owner", {
        clientMutationId: "recipe-update-cross-owner",
        title: "Cross-owner update",
      }),
      `recipes/${recipe.id}`,
    ));
    expect(crossOwner.status).toBe(403);
    expectPrivateEnvelopeHeaders(crossOwner, "req_recipe_patch_cross_owner");
    expectErrorEnvelope(await readJson(crossOwner), "req_recipe_patch_cross_owner", "insufficient_scope", 403);

    const missing = await action(routeArgs(
      mutationRequest("PATCH", "recipes/missing-recipe", fixture.writer.token, "req_recipe_patch_missing", {
        clientMutationId: "recipe-update-missing",
        title: "Missing",
      }),
      "recipes/missing-recipe",
    ));
    expect(missing.status).toBe(404);
    expectPrivateEnvelopeHeaders(missing, "req_recipe_patch_missing");
    expectErrorEnvelope(await readJson(missing), "req_recipe_patch_missing", "not_found", 404);
  });

  it("soft deletes owned recipes with tombstone response, owner checks, and idempotent replay", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const recipe = await createRecipeGraph(db, fixture.chef.id, { title: "Delete Through API" });
    const otherRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Delete Cross Owner" });
    const cookbook = await db.cookbook.create({
      data: { title: `Delete Sync ${faker.string.alphanumeric(6)}`, authorId: fixture.chef.id },
    });
    await db.recipeInCookbook.create({
      data: {
        cookbookId: cookbook.id,
        recipeId: recipe.id,
        addedById: fixture.chef.id,
      },
    });
    const oldCookbookUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
    await db.cookbook.update({
      where: { id: cookbook.id },
      data: { updatedAt: oldCookbookUpdatedAt },
    });
    const body = { clientMutationId: "recipe-delete-owned" };

    const crossOwner = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${otherRecipe.id}`, fixture.otherWriter.token, "req_recipe_delete_cross_owner", {
        clientMutationId: "recipe-delete-cross-owner",
      }),
      `recipes/${otherRecipe.id}`,
    ));
    expect(crossOwner.status).toBe(403);
    expectPrivateEnvelopeHeaders(crossOwner, "req_recipe_delete_cross_owner");
    expectErrorEnvelope(await readJson(crossOwner), "req_recipe_delete_cross_owner", "insufficient_scope", 403);

    const first = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${recipe.id}`, fixture.writer.token, "req_recipe_delete", body),
      `recipes/${recipe.id}`,
    ));
    const firstPayload = await readJson(first);

    expect(first.status).toBe(200);
    expectPrivateEnvelopeHeaders(first, "req_recipe_delete");
    expectSuccessEnvelope(firstPayload, "req_recipe_delete");
    expectExactKeys(firstPayload.data, ["deleted", "mutation", "recipe"]);
    expect(firstPayload.data.deleted).toBe(true);
    expectMutationShape(firstPayload.data.mutation, "recipe-delete-owned", false);
    expectExactKeys(firstPayload.data.recipe, ["deletedAt", "id", "updatedAt"]);
    expect(firstPayload.data.recipe).toMatchObject({
      id: recipe.id,
      deletedAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    await expect(db.recipe.findUniqueOrThrow({ where: { id: recipe.id } }))
      .resolves.toMatchObject({ deletedAt: expect.any(Date) });
    await expect(db.nativeSyncTombstone.findUniqueOrThrow({
      where: {
        accountId_resourceType_resourceId: {
          accountId: fixture.chef.id,
          resourceType: "recipe",
          resourceId: recipe.id,
        },
      },
    })).resolves.toMatchObject({
      accountId: fixture.chef.id,
      resourceType: "recipe",
      resourceId: recipe.id,
      title: recipe.title,
      deletedAt: new Date(firstPayload.data.recipe.deletedAt),
      updatedAt: new Date(firstPayload.data.recipe.updatedAt),
    });
    const touchedCookbook = await db.cookbook.findUniqueOrThrow({
      where: { id: cookbook.id },
      select: { updatedAt: true },
    });
    expect(touchedCookbook.updatedAt.getTime()).toBeGreaterThan(oldCookbookUpdatedAt.getTime());

    const replay = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${recipe.id}`, fixture.writer.token, "req_recipe_delete_replay", body),
      `recipes/${recipe.id}`,
    ));
    const replayPayload = await readJson(replay);
    const expectedReplay = structuredClone(firstPayload);
    expectedReplay.requestId = "req_recipe_delete_replay";
    expectedReplay.data.mutation.replayed = true;

    expect(replay.status).toBe(200);
    expectPrivateEnvelopeHeaders(replay, "req_recipe_delete_replay");
    expect(replayPayload).toEqual(expectedReplay);
  });

  it("does not recover deletes for recipes deleted before the idempotency attempt", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const deletedRecipe = await createRecipeGraph(db, fixture.chef.id, {
      title: "Already Deleted Through API",
      deletedAt: new Date(Date.now() - 60_000),
    });

    const response = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${deletedRecipe.id}`, fixture.writer.token, "req_recipe_delete_already_deleted", {
        clientMutationId: "recipe-delete-already-deleted",
      }),
      `recipes/${deletedRecipe.id}`,
    ));

    expect(response.status).toBe(404);
    expectPrivateEnvelopeHeaders(response, "req_recipe_delete_already_deleted");
    expectErrorEnvelope(await readJson(response), "req_recipe_delete_already_deleted", "not_found", 404);
  });

  it("replays a fork by clientMutationId without forking twice", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const forker = await db.user.create({ data: createTestUser() });
    const source = await createRecipeGraph(db, owner.id, { title: "Replayed Fork Source" });
    const token = await createApiCredential(db, forker.id, "Fork replay writer", { scopes: ["kitchen:write"] });
    const body = { clientMutationId: "recipe-fork-replay", title: "Replayed Fork" };
    const fork = (requestId: string) => action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, token.token, requestId, body),
      `recipes/${source.id}/fork`,
    ));

    const first = await fork("req_recipe_fork_first");
    const firstPayload = await readJson(first);
    const replay = await fork("req_recipe_fork_replay");
    const replayPayload = await readJson(replay);

    expect(first.status).toBe(201);
    expectMutationShape(firstPayload.data.mutation, "recipe-fork-replay", false);
    expect(replay.status).toBe(201);
    expectMutationShape(replayPayload.data.mutation, "recipe-fork-replay", true);
    expect(replayPayload.data.recipe.id).toBe(firstPayload.data.recipe.id);
    await expect(db.recipe.count({ where: { chefId: forker.id, sourceRecipeId: source.id } })).resolves.toBe(1);
  });

  it("forks recipes with source graph, title suffixing, cover copy, and notification side effects", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const forker = await db.user.create({ data: createTestUser() });
    const source = await createRecipeGraph(db, owner.id, {
      title: "Forkable Pasta",
      description: "Copy me",
      servings: "3",
      sourceUrl: "https://example.com/pasta",
    });
    const activeCover = await db.recipeCover.create({
      data: {
        recipeId: source.id,
        imageUrl: "/photos/covers/fork-source.jpg",
        stylizedImageUrl: "/photos/covers/fork-source-stylized.jpg",
        sourceType: "import",
        status: "ready",
        sourceImageUrl: "https://example.com/source.jpg",
        generationStatus: "succeeded",
      },
    });
    await db.recipe.update({
      where: { id: source.id },
      data: { activeCoverId: activeCover.id, activeCoverVariant: "stylized", coverMode: "manual" },
    });
    await db.recipe.create({
      data: {
        ...createTestRecipe(forker.id),
        title: "My Pasta",
      },
    });
    const token = await createApiCredential(db, forker.id, "Fork writer", { scopes: ["kitchen:write"] });
    const captured: Promise<unknown>[] = [];
    const body = { clientMutationId: "recipe-fork-pasta", title: " My Pasta " };

    const response = await action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, token.token, "req_recipe_fork", body),
      `recipes/${source.id}/fork`,
      {
        env: VAPID_ENV,
        ctx: { waitUntil: (promise: Promise<unknown>) => captured.push(promise) },
      },
    ));
    const payload = await readJson(response);
    await Promise.all(captured);

    expect(response.status).toBe(201);
    expectPrivateEnvelopeHeaders(response, "req_recipe_fork");
    expectSuccessEnvelope(payload, "req_recipe_fork");
    expectExactKeys(payload.data, ["fork", "mutation", "recipe"]);
    expectMutationShape(payload.data.mutation, "recipe-fork-pasta", false);
    expectExactKeys(payload.data.fork, ["appliedTitle", "sourceChef", "sourceRecipeId", "titleWasSuffixed"]);
    expect(payload.data.fork).toMatchObject({
      sourceRecipeId: source.id,
      sourceChef: { id: owner.id, username: owner.username },
      appliedTitle: "My Pasta (variation 2)",
      titleWasSuffixed: true,
    });
    expectRecipeDetailShape(payload.data.recipe);
    expect(payload.data.recipe).toMatchObject({
      title: "My Pasta (variation 2)",
      description: "Copy me",
      servings: "3",
      chef: { id: forker.id, username: forker.username },
      coverImageUrl: "https://spoonjoy.app/photos/covers/fork-source-stylized.jpg",
      coverSourceType: "import",
      coverVariant: "stylized",
      attribution: {
        // A fork keeps the web page its original came from.
        sourceUrl: "https://example.com/pasta",
        sourceRecipe: {
          id: source.id,
          title: "Forkable Pasta",
          deleted: false,
          chef: { id: owner.id, username: owner.username },
        },
      },
    });
    expect(payload.data.recipe.steps).toHaveLength(2);
    await expect(db.stepOutputUse.count({ where: { recipeId: payload.data.recipe.id } })).resolves.toBe(1);
    await expect(db.recipeCover.count({ where: { recipeId: payload.data.recipe.id } })).resolves.toBe(1);
    const events = await db.notificationEvent.findMany({
      where: { recipientId: owner.id, kind: "fork_of_my_recipe" },
    });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].payload)).toMatchObject({
      sourceRecipeId: source.id,
      forkedRecipeId: payload.data.recipe.id,
      recipeTitle: "My Pasta (variation 2)",
      forkerUsername: forker.username,
    });

    const replayCaptured: Promise<unknown>[] = [];
    const replay = await action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, token.token, "req_recipe_fork_replay", body),
      `recipes/${source.id}/fork`,
      {
        env: VAPID_ENV,
        ctx: { waitUntil: (promise: Promise<unknown>) => replayCaptured.push(promise) },
      },
    ));
    const replayPayload = await readJson(replay);
    const expectedReplay = structuredClone(payload);
    expectedReplay.requestId = "req_recipe_fork_replay";
    expectedReplay.data.mutation.replayed = true;

    expect(replay.status).toBe(201);
    expectPrivateEnvelopeHeaders(replay, "req_recipe_fork_replay");
    expect(replayPayload).toEqual(expectedReplay);
    // The request itself, and no notification.
    expect(replayCaptured).toHaveLength(1);
    await expect(db.recipe.count({ where: { chefId: forker.id, sourceRecipeId: source.id } })).resolves.toBe(1);
    await expect(db.notificationEvent.count({
      where: { recipientId: owner.id, kind: "fork_of_my_recipe" },
    })).resolves.toBe(1);

    const syncNotificationBody = { clientMutationId: "recipe-fork-sync-notify", title: "My Pasta Sync" };
    const syncNotification = await action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, token.token, "req_recipe_fork_sync_notify", syncNotificationBody),
      `recipes/${source.id}/fork`,
      { env: VAPID_ENV },
    ));

    expect(syncNotification.status).toBe(201);
    expectPrivateEnvelopeHeaders(syncNotification, "req_recipe_fork_sync_notify");
    await expect(db.notificationEvent.count({
      where: { recipientId: owner.id, kind: "fork_of_my_recipe" },
    })).resolves.toBe(2);
  });

  it("recovers committed in-flight recipe mutations through the real route callbacks", async () => {
    const fixture = await createRecipeWriteFixture(db);

    const createBody = { clientMutationId: "recover-route-create", title: "Recovered Route Create" };
    const createReservation = await reserveMutation(db, {
      body: createBody,
      credentialId: fixture.writer.credential.id,
      method: "POST",
      operation: "recipes.create",
      path: "recipes",
      userId: fixture.chef.id,
    });
    await db.recipe.create({
      data: { id: createReservation.id, chefId: fixture.chef.id, title: createBody.title },
    });
    // A finished create: its follow-up ran and left the marker (unfinished creates are covered
    // under "placeholder cover on create").
    await db.apiMutationTombstone.create({
      data: { idempotencyKeyId: createReservation.id, operation: "recipes.create", resourceType: "recipe", resourceId: createReservation.id },
    });
    const recoveredCreate = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recover_route_create", createBody),
      "recipes",
    ));
    const createPayload = await readJson(recoveredCreate);
    expect(recoveredCreate.status).toBe(201);
    expect(createPayload.data).toMatchObject({
      created: true,
      recipe: { id: createReservation.id, title: createBody.title },
      mutation: { clientMutationId: createBody.clientMutationId, replayed: true },
    });

    const updateRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Recover Route Update Source" });
    const updateBody = {
      clientMutationId: "recover-route-update",
      title: "Recover Route Updated",
      description: null,
      servings: "8",
    };
    await reserveMutation(db, {
      body: updateBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${updateRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: updateRecipe.id },
      data: { title: updateBody.title, description: updateBody.description, servings: updateBody.servings },
    });
    const recoveredUpdate = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${updateRecipe.id}`, fixture.writer.token, "req_recover_route_update", updateBody),
      `recipes/${updateRecipe.id}`,
    ));
    const updatePayload = await readJson(recoveredUpdate);
    expect(recoveredUpdate.status).toBe(200);
    expect(updatePayload.data).toMatchObject({
      updated: true,
      recipe: { id: updateRecipe.id, title: updateBody.title, description: null, servings: "8" },
      mutation: { clientMutationId: updateBody.clientMutationId, replayed: true },
    });

    const descriptionMismatchBody = {
      clientMutationId: "recover-route-update-description-mismatch",
      title: "Description Match Title",
      description: "Expected description",
      servings: "3",
    };
    const descriptionMismatchRecipe = await createRecipeGraph(db, fixture.chef.id, {
      title: "Description Mismatch Source",
    });
    await reserveMutation(db, {
      body: descriptionMismatchBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${descriptionMismatchRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: descriptionMismatchRecipe.id },
      data: {
        title: descriptionMismatchBody.title,
        description: "Different description",
        servings: descriptionMismatchBody.servings,
      },
    });
    const descriptionMismatch = await action(routeArgs(
      mutationRequest(
        "PATCH",
        `recipes/${descriptionMismatchRecipe.id}`,
        fixture.writer.token,
        "req_recover_route_update_description_mismatch",
        descriptionMismatchBody,
      ),
      `recipes/${descriptionMismatchRecipe.id}`,
    ));
    expect(descriptionMismatch.status).toBe(409);
    expectErrorEnvelope(
      await readJson(descriptionMismatch),
      "req_recover_route_update_description_mismatch",
      "idempotency_in_progress",
      409,
    );

    const servingsMismatchBody = {
      clientMutationId: "recover-route-update-servings-mismatch",
      title: "Servings Match Title",
      description: "Matching description",
      servings: "12",
    };
    const servingsMismatchRecipe = await createRecipeGraph(db, fixture.chef.id, {
      title: "Servings Mismatch Source",
    });
    await reserveMutation(db, {
      body: servingsMismatchBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${servingsMismatchRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: servingsMismatchRecipe.id },
      data: {
        title: servingsMismatchBody.title,
        description: servingsMismatchBody.description,
        servings: "Different servings",
      },
    });
    const servingsMismatch = await action(routeArgs(
      mutationRequest(
        "PATCH",
        `recipes/${servingsMismatchRecipe.id}`,
        fixture.writer.token,
        "req_recover_route_update_servings_mismatch",
        servingsMismatchBody,
      ),
      `recipes/${servingsMismatchRecipe.id}`,
    ));
    expect(servingsMismatch.status).toBe(409);
    expectErrorEnvelope(
      await readJson(servingsMismatch),
      "req_recover_route_update_servings_mismatch",
      "idempotency_in_progress",
      409,
    );

    const deleteRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Recover Route Delete Source" });
    const deleteBody = { clientMutationId: "recover-route-delete" };
    await reserveMutation(db, {
      body: deleteBody,
      credentialId: fixture.writer.credential.id,
      method: "DELETE",
      operation: "recipes.delete",
      path: `recipes/${deleteRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({ where: { id: deleteRecipe.id }, data: { deletedAt: new Date() } });
    const recoveredDelete = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${deleteRecipe.id}`, fixture.writer.token, "req_recover_route_delete", deleteBody),
      `recipes/${deleteRecipe.id}`,
    ));
    const deletePayload = await readJson(recoveredDelete);
    expect(recoveredDelete.status).toBe(200);
    expect(deletePayload.data).toMatchObject({
      deleted: true,
      recipe: { id: deleteRecipe.id, deletedAt: expect.any(String), updatedAt: expect.any(String) },
      mutation: { clientMutationId: deleteBody.clientMutationId, replayed: true },
    });

    const source = await createRecipeGraph(db, fixture.otherChef.id, { title: "Recover Fork Source" });
    const forkBody = { clientMutationId: "recover-route-fork", title: "Recover Forked" };
    const forkReservation = await reserveMutation(db, {
      body: forkBody,
      credentialId: fixture.writer.credential.id,
      method: "POST",
      operation: "recipes.fork",
      path: `recipes/${source.id}/fork`,
      userId: fixture.chef.id,
    });
    await db.recipe.create({
      data: {
        id: forkReservation.id,
        chefId: fixture.chef.id,
        sourceRecipeId: source.id,
        title: forkBody.title,
      },
    });
    const recoveredFork = await action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, fixture.writer.token, "req_recover_route_fork", forkBody),
      `recipes/${source.id}/fork`,
    ));
    const forkPayload = await readJson(recoveredFork);
    expect(recoveredFork.status).toBe(201);
    expect(forkPayload.data).toMatchObject({
      fork: {
        appliedTitle: forkBody.title,
        sourceChef: { id: fixture.otherChef.id, username: fixture.otherChef.username },
        sourceRecipeId: source.id,
        titleWasSuffixed: false,
      },
      recipe: { id: forkReservation.id, title: forkBody.title },
      mutation: { clientMutationId: forkBody.clientMutationId, replayed: true },
    });

    const sourceTitleForkBody = { clientMutationId: "recover-route-fork-source-title" };
    const sourceTitleForkReservation = await reserveMutation(db, {
      body: sourceTitleForkBody,
      credentialId: fixture.writer.credential.id,
      method: "POST",
      operation: "recipes.fork",
      path: `recipes/${source.id}/fork`,
      userId: fixture.chef.id,
    });
    await db.recipe.create({
      data: {
        id: sourceTitleForkReservation.id,
        chefId: fixture.chef.id,
        sourceRecipeId: source.id,
        title: source.title,
      },
    });
    const recoveredSourceTitleFork = await action(routeArgs(
      mutationRequest(
        "POST",
        `recipes/${source.id}/fork`,
        fixture.writer.token,
        "req_recover_route_fork_source_title",
        sourceTitleForkBody,
      ),
      `recipes/${source.id}/fork`,
    ));
    const sourceTitleForkPayload = await readJson(recoveredSourceTitleFork);
    expect(recoveredSourceTitleFork.status).toBe(201);
    expect(sourceTitleForkPayload.data).toMatchObject({
      fork: { appliedTitle: source.title, titleWasSuffixed: false },
      recipe: { id: sourceTitleForkReservation.id, title: source.title },
      mutation: { clientMutationId: sourceTitleForkBody.clientMutationId, replayed: true },
    });

    const noCloudflareForkBody = { clientMutationId: "recover-route-fork-no-cloudflare", title: "No Cloudflare Fork" };
    const noCloudflareFork = await action({
      request: mutationRequest(
        "POST",
        `recipes/${source.id}/fork`,
        fixture.writer.token,
        "req_recover_route_fork_no_cloudflare",
        noCloudflareForkBody,
      ),
      params: { "*": `recipes/${source.id}/fork` },
      context: {},
    } as never);
    expect(noCloudflareFork.status).toBe(201);
  });

  it("rejects incomplete recipe recovery when committed state is missing or mismatched", async () => {
    const fixture = await createRecipeWriteFixture(db);

    const createWrongOwnerBody = { clientMutationId: "recover-create-wrong-owner", title: "Wrong Owner Create" };
    const createWrongOwnerReservation = await reserveMutation(db, {
      body: createWrongOwnerBody,
      credentialId: fixture.writer.credential.id,
      method: "POST",
      operation: "recipes.create",
      path: "recipes",
      userId: fixture.chef.id,
    });
    await db.recipe.create({
      data: { id: createWrongOwnerReservation.id, chefId: fixture.otherChef.id, title: createWrongOwnerBody.title },
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recover_create_wrong_owner", createWrongOwnerBody),
      "recipes",
    )), "req_recover_create_wrong_owner");

    const updateWrongOwnerRecipe = await createRecipeGraph(db, fixture.otherChef.id, { title: "Wrong Owner Update Source" });
    const updateWrongOwnerBody = { clientMutationId: "recover-update-wrong-owner", title: "Wrong Owner Update" };
    await reserveMutation(db, {
      body: updateWrongOwnerBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${updateWrongOwnerRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: updateWrongOwnerRecipe.id },
      data: { title: updateWrongOwnerBody.title },
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("PATCH", `recipes/${updateWrongOwnerRecipe.id}`, fixture.writer.token, "req_recover_update_wrong_owner", updateWrongOwnerBody),
      `recipes/${updateWrongOwnerRecipe.id}`,
    )), "req_recover_update_wrong_owner");

    const titleMismatchRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Title Mismatch Source" });
    const titleMismatchBody = { clientMutationId: "recover-update-title-mismatch", title: "Expected Recovered Title" };
    await reserveMutation(db, {
      body: titleMismatchBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${titleMismatchRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: titleMismatchRecipe.id },
      data: { title: "Different recovered title" },
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("PATCH", `recipes/${titleMismatchRecipe.id}`, fixture.writer.token, "req_recover_update_title_mismatch", titleMismatchBody),
      `recipes/${titleMismatchRecipe.id}`,
    )), "req_recover_update_title_mismatch");

    const visibilityMismatchRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Visibility Mismatch Source" });
    const visibilityMismatchBody = { clientMutationId: "recover-update-visibility-mismatch", visibility: "private" };
    await reserveMutation(db, {
      body: visibilityMismatchBody,
      credentialId: fixture.writer.credential.id,
      method: "PATCH",
      operation: "recipes.update",
      path: `recipes/${visibilityMismatchRecipe.id}`,
      userId: fixture.chef.id,
    });
    await db.recipe.update({
      where: { id: visibilityMismatchRecipe.id },
      data: { visibility: "household" },
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("PATCH", `recipes/${visibilityMismatchRecipe.id}`, fixture.writer.token, "req_recover_update_visibility_mismatch", visibilityMismatchBody),
      `recipes/${visibilityMismatchRecipe.id}`,
    )), "req_recover_update_visibility_mismatch");

    const notDeletedRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Not Deleted Recovery Source" });
    const notDeletedBody = { clientMutationId: "recover-delete-not-deleted" };
    await reserveMutation(db, {
      body: notDeletedBody,
      credentialId: fixture.writer.credential.id,
      method: "DELETE",
      operation: "recipes.delete",
      path: `recipes/${notDeletedRecipe.id}`,
      userId: fixture.chef.id,
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("DELETE", `recipes/${notDeletedRecipe.id}`, fixture.writer.token, "req_recover_delete_not_deleted", notDeletedBody),
      `recipes/${notDeletedRecipe.id}`,
    )), "req_recover_delete_not_deleted");

    const staleDeletedRecipe = await createRecipeGraph(db, fixture.chef.id, {
      title: "Stale Deleted Recovery Source",
      deletedAt: new Date(Date.now() - 60_000),
    });
    const staleDeletedBody = { clientMutationId: "recover-delete-stale" };
    await reserveMutation(db, {
      body: staleDeletedBody,
      credentialId: fixture.writer.credential.id,
      method: "DELETE",
      operation: "recipes.delete",
      path: `recipes/${staleDeletedRecipe.id}`,
      userId: fixture.chef.id,
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("DELETE", `recipes/${staleDeletedRecipe.id}`, fixture.writer.token, "req_recover_delete_stale", staleDeletedBody),
      `recipes/${staleDeletedRecipe.id}`,
    )), "req_recover_delete_stale");

    const source = await createRecipeGraph(db, fixture.otherChef.id, { title: "Missing Fork Recovery Source" });
    const forkMissingBody = { clientMutationId: "recover-fork-missing", title: "Missing Fork" };
    await reserveMutation(db, {
      body: forkMissingBody,
      credentialId: fixture.writer.credential.id,
      method: "POST",
      operation: "recipes.fork",
      path: `recipes/${source.id}/fork`,
      userId: fixture.chef.id,
    });
    await expectInProgress(await action(routeArgs(
      mutationRequest("POST", `recipes/${source.id}/fork`, fixture.writer.token, "req_recover_fork_missing", forkMissingBody),
      `recipes/${source.id}/fork`,
    )), "req_recover_fork_missing");
  });

  it("validates mutation bodies, duplicate titles, deleted fork sources, auth, and scope before writes", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const recipe = await createRecipeGraph(db, fixture.chef.id, { title: "Validation Target" });

    const missingAuth = await action(routeArgs(new UndiciRequest("http://localhost/api/v1/recipes", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-Id": "req_recipe_missing_auth" },
      body: JSON.stringify({ clientMutationId: "missing-auth", unexpected: true }),
    }) as unknown as Request, "recipes"));
    expect(missingAuth.status).toBe(401);
    expectPrivateEnvelopeHeaders(missingAuth, "req_recipe_missing_auth");
    expectErrorEnvelope(await readJson(missingAuth), "req_recipe_missing_auth", "authentication_required", 401);

    const insufficient = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.reader.token, "req_recipe_missing_write_scope", {
        clientMutationId: "missing-scope",
        unexpected: true,
      }),
      "recipes",
    ));
    expect(insufficient.status).toBe(403);
    expectPrivateEnvelopeHeaders(insufficient, "req_recipe_missing_write_scope");
    expectErrorEnvelope(await readJson(insufficient), "req_recipe_missing_write_scope", "insufficient_scope", 403);

    const validationCases = [
      {
        method: "POST" as const,
        path: "recipes",
        requestId: "req_recipe_create_unknown_field",
        body: { clientMutationId: "bad-create-extra", title: "Soup", extra: true },
      },
      {
        method: "POST" as const,
        path: "recipes",
        requestId: "req_recipe_create_missing_client_mutation",
        body: { title: "Soup" },
      },
      {
        method: "POST" as const,
        path: "recipes",
        requestId: "req_recipe_create_blank_title",
        body: { clientMutationId: "blank-title", title: " " },
      },
      {
        method: "POST" as const,
        path: "recipes",
        requestId: "req_recipe_create_bad_step",
        body: {
          clientMutationId: "bad-step",
          title: "Soup",
          steps: [{ description: "Mix", duration: 0 }],
        },
      },
      {
        method: "PATCH" as const,
        path: `recipes/${recipe.id}`,
        requestId: "req_recipe_patch_unknown_field",
        body: { clientMutationId: "bad-patch-extra", title: "Soup", extra: true },
      },
      {
        method: "DELETE" as const,
        path: `recipes/${recipe.id}`,
        requestId: "req_recipe_delete_unknown_field",
        body: { clientMutationId: "bad-delete-extra", extra: true },
      },
      {
        method: "POST" as const,
        path: `recipes/${recipe.id}/fork`,
        requestId: "req_recipe_fork_blank_client_mutation",
        body: { clientMutationId: " ", title: "Fork" },
      },
    ];

    for (const testCase of validationCases) {
      const response = await action(routeArgs(
        mutationRequest(testCase.method, testCase.path, fixture.writer.token, testCase.requestId, testCase.body),
        testCase.path,
      ));
      expect(response.status).toBe(400);
      expectPrivateEnvelopeHeaders(response, testCase.requestId);
      expectErrorEnvelope(await readJson(response), testCase.requestId, "validation_error", 400);
    }

    await db.recipe.create({
      data: {
        ...createTestRecipe(fixture.chef.id),
        title: "Duplicate API Dinner",
      },
    });
    const duplicate = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_create_duplicate_title", {
        clientMutationId: "duplicate-title",
        title: " Duplicate API Dinner ",
      }),
      "recipes",
    ));
    expect(duplicate.status).toBe(400);
    expectPrivateEnvelopeHeaders(duplicate, "req_recipe_create_duplicate_title");
    await expect(readJson(duplicate)).resolves.toMatchObject({
      ok: false,
      requestId: "req_recipe_create_duplicate_title",
      error: {
        code: "validation_error",
        status: 400,
        details: { fieldErrors: { title: ACTIVE_RECIPE_TITLE_CONFLICT_ERROR } },
      },
    });

    const deletedSource = await createRecipeGraph(db, fixture.otherChef.id, {
      title: "Deleted Fork Source",
      deletedAt: new Date(),
    });
    const deletedFork = await action(routeArgs(
      mutationRequest("POST", `recipes/${deletedSource.id}/fork`, fixture.writer.token, "req_recipe_fork_deleted_source", {
        clientMutationId: "fork-deleted-source",
      }),
      `recipes/${deletedSource.id}/fork`,
    ));
    expect(deletedFork.status).toBe(404);
    expectPrivateEnvelopeHeaders(deletedFork, "req_recipe_fork_deleted_source");
    expectErrorEnvelope(await readJson(deletedFork), "req_recipe_fork_deleted_source", "not_found", 404);
  });

  it("rejects recipe idempotency conflicts across bodies, paths, and operations", async () => {
    const fixture = await createRecipeWriteFixture(db);
    const firstRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Idempotency One" });
    const secondRecipe = await createRecipeGraph(db, fixture.chef.id, { title: "Idempotency Two" });
    const createBody = {
      clientMutationId: "recipe-idem-create",
      title: `Idempotent Create ${faker.string.alphanumeric(8)}`,
    };

    const create = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_idem_create", createBody),
      "recipes",
    ));
    expect(create.status).toBe(201);

    const differentCreateBody = await action(routeArgs(
      mutationRequest("POST", "recipes", fixture.writer.token, "req_recipe_idem_create_body_conflict", {
        ...createBody,
        title: `Different ${faker.string.alphanumeric(8)}`,
      }),
      "recipes",
    ));
    expect(differentCreateBody.status).toBe(409);
    expectPrivateEnvelopeHeaders(differentCreateBody, "req_recipe_idem_create_body_conflict");
    expectErrorEnvelope(await readJson(differentCreateBody), "req_recipe_idem_create_body_conflict", "idempotency_conflict", 409);

    const patchBody = { clientMutationId: "recipe-idem-patch", title: "Patched Once" };
    const patch = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${firstRecipe.id}`, fixture.writer.token, "req_recipe_idem_patch", patchBody),
      `recipes/${firstRecipe.id}`,
    ));
    expect(patch.status).toBe(200);

    const differentPath = await action(routeArgs(
      mutationRequest("PATCH", `recipes/${secondRecipe.id}`, fixture.writer.token, "req_recipe_idem_patch_path_conflict", patchBody),
      `recipes/${secondRecipe.id}`,
    ));
    expect(differentPath.status).toBe(409);
    expectPrivateEnvelopeHeaders(differentPath, "req_recipe_idem_patch_path_conflict");
    expectErrorEnvelope(await readJson(differentPath), "req_recipe_idem_patch_path_conflict", "idempotency_conflict", 409);

    const differentOperation = await action(routeArgs(
      mutationRequest("DELETE", `recipes/${firstRecipe.id}`, fixture.writer.token, "req_recipe_idem_operation_conflict", {
        clientMutationId: "recipe-idem-patch",
      }),
      `recipes/${firstRecipe.id}`,
    ));
    expect(differentOperation.status).toBe(409);
    expectPrivateEnvelopeHeaders(differentOperation, "req_recipe_idem_operation_conflict");
    expectErrorEnvelope(await readJson(differentOperation), "req_recipe_idem_operation_conflict", "idempotency_conflict", 409);
  });
});
