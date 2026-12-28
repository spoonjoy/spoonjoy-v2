import { parseRecipeVisibility, RECIPE_VISIBILITY_INVALID, type RecipeVisibility } from "~/domains/kitchen";
import type { PrismaClient as PrismaClientType } from "@prisma/client";
import type { ApiV1ErrorCode } from "~/lib/api-v1-contract.server";
import {
  createRecipeDraft,
  type RecipeStepDraft,
} from "~/lib/recipe-create.server";
import {
  forkRecipe,
  ForkSourceNotFoundError,
  ForkTitleExhaustedError,
} from "~/lib/recipe-fork.server";
import {
  ActiveRecipeTitleConflictError,
  validateActiveRecipeTitleUnique,
} from "~/lib/recipe-title-uniqueness.server";
import { d1DateTime, d1EpochMsSql, d1ReadBatch, type D1ReadDatabase, type D1Row } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch, retryOnD1GuardFailure } from "~/lib/d1-write.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import {
  activeRecipeTitleFreeGuard,
  cookbooksForRecipeTouchStatement,
  recipeActiveGuard,
  recipeUpdatedAtGuard,
  recipeUpdateStatement,
} from "~/lib/recipe-d1-writes.server";
import {
  validateDescription,
  validateIngredientName,
  validateQuantity,
  validateServings,
  validateStepDescription,
  validateStepReference,
  validateStepTitle,
  validateTitle,
  validateUnitName,
} from "~/lib/validation";
import { parseOutputStepNums } from "~/lib/api-v1-recipe-steps.server";
import {
  nativeSyncTombstoneUpsertOperation,
  nativeSyncTombstoneUpsertStatement,
  touchNativeSyncCookbooksForRecipeOperation,
} from "~/lib/native-sync-invalidation.server";

type Database = PrismaClientType;
type MutableRecipeFields = {
  title?: string;
  description?: string | null;
  servings?: string | null;
  visibility?: RecipeVisibility;
};

export type ApiV1RecipeWriteResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; code: ApiV1ErrorCode; message: string; details?: unknown };

export interface NativeRecipeCreateInput {
  clientMutationId: string;
  title: string;
  description: string | null;
  servings: string | null;
  /** Who can see it. Left out, the cook's default for new recipes decides. */
  visibility?: RecipeVisibility;
  steps: RecipeStepDraft[];
}

export interface NativeRecipePatchInput {
  clientMutationId: string;
  fields: MutableRecipeFields;
  /**
   * The recipe's `updatedAt` as the client last read it. When given, the update applies only
   * if the recipe has not changed since; otherwise it fails with `edit_conflict`. Omitted, the
   * update applies whatever changed in between, as it always has.
   */
  expectedUpdatedAt?: Date;
}

/** The message of an `edit_conflict` failure. */
export const RECIPE_EDIT_CONFLICT_MESSAGE = "The recipe changed after expectedUpdatedAt; nothing was updated";

export interface NativeRecipeDeleteInput {
  clientMutationId: string;
}

export interface NativeRecipeForkInput {
  clientMutationId: string;
  titleOverride: string | null;
}

function success<T>(data: T, status = 200): ApiV1RecipeWriteResult<T> {
  return { ok: true, status, data };
}

function failure<T>(
  code: ApiV1ErrorCode,
  message: string,
  details?: unknown,
): ApiV1RecipeWriteResult<T> {
  return { ok: false, code, message, details };
}

function fieldFailure<T>(field: string, message: string): ApiV1RecipeWriteResult<T> {
  return failure("validation_error", "Invalid recipe fields", { fieldErrors: { [field]: message } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function hasOwn(body: Record<string, unknown>, field: string) {
  return Object.prototype.hasOwnProperty.call(body, field);
}

function assertKnownFields<T>(
  body: Record<string, unknown>,
  allowed: readonly string[],
): ApiV1RecipeWriteResult<T> | null {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(body).filter((field) => !allowedSet.has(field));
  return unknown.length > 0
    ? failure("validation_error", "Unknown request body fields", { fields: unknown })
    : null;
}

function requiredText(
  value: unknown,
  field: string,
  validate: (value: string) => { valid: true } | { valid: false; error: string },
): ApiV1RecipeWriteResult<string> {
  if (typeof value !== "string") {
    return fieldFailure(field, `${field} must be a string`);
  }
  const validation = validate(value);
  if (!validation.valid) return fieldFailure(field, validation.error);
  return success(value.trim());
}

function optionalText(
  value: unknown,
  field: string,
  validate: (value: string | null) => { valid: true } | { valid: false; error: string },
): ApiV1RecipeWriteResult<string | null> {
  if (value === undefined || value === null) return success(null);
  if (typeof value !== "string") {
    return fieldFailure(field, `${field} must be a string or null`);
  }
  const trimmed = value.trim();
  const normalized = trimmed === "" ? null : trimmed;
  const validation = validate(normalized);
  if (!validation.valid) return fieldFailure(field, validation.error);
  return success(normalized);
}

function optionalPatchText(
  body: Record<string, unknown>,
  field: string,
  validate: (value: string | null) => { valid: true } | { valid: false; error: string },
): ApiV1RecipeWriteResult<string | null | undefined> {
  if (!hasOwn(body, field)) return success(undefined);
  return optionalText(body[field], field, validate);
}

function parseDuration(value: unknown, field: string): ApiV1RecipeWriteResult<number | null> {
  if (value === undefined || value === null || value === "") return success(null);
  const duration = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(duration) || duration <= 0) {
    return fieldFailure(field, "Duration must be a positive whole number");
  }
  return success(duration);
}

function parseQuantity(value: unknown, field: string): ApiV1RecipeWriteResult<number> {
  const quantity = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  const validation = validateQuantity(quantity);
  if (!validation.valid) return fieldFailure(field, validation.error);
  return success(quantity);
}

function parseIngredient(value: unknown, stepIndex: number, ingredientIndex: number): ApiV1RecipeWriteResult<RecipeStepDraft["ingredients"][number]> {
  const fieldPrefix = `steps.${stepIndex}.ingredients.${ingredientIndex}`;
  if (!isRecord(value)) {
    return fieldFailure(fieldPrefix, "Ingredient must be an object");
  }
  const unknown = assertKnownFields<RecipeStepDraft["ingredients"][number]>(value, ["quantity", "unit", "name"]);
  if (unknown) return unknown;

  const quantity = parseQuantity(value.quantity, `${fieldPrefix}.quantity`);
  if (!quantity.ok) return quantity;

  const unit = requiredText(value.unit, `${fieldPrefix}.unit`, validateUnitName);
  if (!unit.ok) return unit;

  const name = requiredText(value.name, `${fieldPrefix}.name`, validateIngredientName);
  if (!name.ok) return name;

  return success({
    quantity: quantity.data,
    unit: unit.data,
    ingredientName: name.data,
  });
}

function parseIngredients(value: unknown, stepIndex: number): ApiV1RecipeWriteResult<RecipeStepDraft["ingredients"]> {
  if (value === undefined || value === null) return success([]);
  if (!Array.isArray(value)) {
    return fieldFailure(`steps.${stepIndex}.ingredients`, "Ingredients must be an array");
  }

  const ingredients: RecipeStepDraft["ingredients"] = [];
  for (const [ingredientIndex, ingredient] of value.entries()) {
    const parsed = parseIngredient(ingredient, stepIndex, ingredientIndex);
    if (!parsed.ok) return parsed;
    ingredients.push(parsed.data);
  }
  return success(ingredients);
}

function parseStep(value: unknown, stepIndex: number): ApiV1RecipeWriteResult<RecipeStepDraft> {
  const fieldPrefix = `steps.${stepIndex}`;
  if (!isRecord(value)) {
    return fieldFailure(fieldPrefix, "Step must be an object");
  }
  const unknown = assertKnownFields<RecipeStepDraft>(value, ["stepTitle", "description", "duration", "ingredients", "outputStepNums"]);
  if (unknown) return unknown;

  const stepTitle = optionalText(value.stepTitle, `${fieldPrefix}.stepTitle`, validateStepTitle);
  if (!stepTitle.ok) return stepTitle;

  const description = requiredText(value.description, `${fieldPrefix}.description`, validateStepDescription);
  if (!description.ok) return description;

  const duration = parseDuration(value.duration, `${fieldPrefix}.duration`);
  if (!duration.ok) return duration;

  const ingredients = parseIngredients(value.ingredients, stepIndex);
  if (!ingredients.ok) return ingredients;

  // The same rules as the step endpoints: positive integers, each an earlier step. Here the
  // earlier steps are the ones before this one in the same request, so each exists.
  const outputField = `${fieldPrefix}.outputStepNums`;
  const outputStepNums = parseOutputStepNums(value.outputStepNums, outputField);
  if (!outputStepNums.ok) return outputStepNums;
  for (const outputStepNum of outputStepNums.data) {
    const reference = validateStepReference(outputStepNum, stepIndex + 1);
    if (!reference.valid) return fieldFailure(outputField, reference.error);
  }

  return success({
    stepTitle: stepTitle.data,
    description: description.data,
    duration: duration.data,
    ingredients: ingredients.data,
    outputStepNums: outputStepNums.data,
  });
}

function parseSteps(value: unknown): ApiV1RecipeWriteResult<RecipeStepDraft[]> {
  if (value === undefined || value === null) return success([]);
  if (!Array.isArray(value)) {
    return fieldFailure("steps", "Steps must be an array");
  }

  const steps: RecipeStepDraft[] = [];
  for (const [stepIndex, step] of value.entries()) {
    const parsed = parseStep(step, stepIndex);
    if (!parsed.ok) return parsed;
    steps.push(parsed.data);
  }
  return success(steps);
}

function clientMutationIdFrom(value: unknown): ApiV1RecipeWriteResult<string> {
  return requiredText(value, "clientMutationId", (candidate) => (
    candidate.trim() ? { valid: true } : { valid: false, error: "clientMutationId must be a nonblank string" }
  ));
}

export function parseNativeRecipeCreateBody(body: Record<string, unknown>): ApiV1RecipeWriteResult<NativeRecipeCreateInput> {
  const unknown = assertKnownFields<NativeRecipeCreateInput>(body, ["clientMutationId", "title", "description", "servings", "visibility", "steps"]);
  if (unknown) return unknown;

  const clientMutationId = clientMutationIdFrom(body.clientMutationId);
  if (!clientMutationId.ok) return clientMutationId;

  const title = requiredText(body.title, "title", validateTitle);
  if (!title.ok) return title;

  const description = optionalText(body.description, "description", validateDescription);
  if (!description.ok) return description;

  const servings = optionalText(body.servings, "servings", validateServings);
  if (!servings.ok) return servings;

  const visibility = parseVisibility(body);
  if (!visibility.ok) return visibility;

  const steps = parseSteps(body.steps);
  if (!steps.ok) return steps;

  return success({
    clientMutationId: clientMutationId.data,
    title: title.data,
    description: description.data,
    servings: servings.data,
    ...(visibility.data ? { visibility: visibility.data } : {}),
    steps: steps.data,
  });
}

export function parseNativeRecipePatchBody(body: Record<string, unknown>): ApiV1RecipeWriteResult<NativeRecipePatchInput> {
  const unknown = assertKnownFields<NativeRecipePatchInput>(
    body,
    ["clientMutationId", "title", "description", "servings", "visibility", "expectedUpdatedAt"],
  );
  if (unknown) return unknown;

  const clientMutationId = clientMutationIdFrom(body.clientMutationId);
  if (!clientMutationId.ok) return clientMutationId;

  const expectedUpdatedAt = parseExpectedUpdatedAt(body);
  if (!expectedUpdatedAt.ok) return expectedUpdatedAt;

  const fields: MutableRecipeFields = {};
  if (hasOwn(body, "title")) {
    const title = requiredText(body.title, "title", validateTitle);
    if (!title.ok) return title;
    fields.title = title.data;
  }

  const description = optionalPatchText(body, "description", validateDescription);
  if (!description.ok) return description;
  if (description.data !== undefined) fields.description = description.data;

  const servings = optionalPatchText(body, "servings", validateServings);
  if (!servings.ok) return servings;
  if (servings.data !== undefined) fields.servings = servings.data;

  const visibility = parseVisibility(body);
  if (!visibility.ok) return visibility;
  if (visibility.data) fields.visibility = visibility.data;

  return success({
    clientMutationId: clientMutationId.data,
    fields,
    ...(expectedUpdatedAt.data ? { expectedUpdatedAt: expectedUpdatedAt.data } : {}),
  });
}

function parseVisibility(body: Record<string, unknown>): ApiV1RecipeWriteResult<RecipeVisibility | undefined> {
  if (!hasOwn(body, "visibility")) return success(undefined);
  const visibility = parseRecipeVisibility(body.visibility);
  return visibility ? success(visibility) : fieldFailure("visibility", RECIPE_VISIBILITY_INVALID);
}

function parseExpectedUpdatedAt(body: Record<string, unknown>): ApiV1RecipeWriteResult<Date | undefined> {
  if (!hasOwn(body, "expectedUpdatedAt")) return success(undefined);
  const value = body.expectedUpdatedAt;
  const parsed = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return fieldFailure("expectedUpdatedAt", "expectedUpdatedAt must be the recipe's updatedAt, an ISO 8601 date-time");
  }
  return success(parsed);
}

export function parseNativeRecipeDeleteBody(
  body: Record<string, unknown>,
  fallbackClientMutationId: unknown,
): ApiV1RecipeWriteResult<NativeRecipeDeleteInput> {
  const unknown = assertKnownFields<NativeRecipeDeleteInput>(body, ["clientMutationId"]);
  if (unknown) return unknown;
  const clientMutationId = clientMutationIdFrom(body.clientMutationId ?? fallbackClientMutationId);
  if (!clientMutationId.ok) return clientMutationId;
  return success({ clientMutationId: clientMutationId.data });
}

export function parseNativeRecipeForkBody(body: Record<string, unknown>): ApiV1RecipeWriteResult<NativeRecipeForkInput> {
  const unknown = assertKnownFields<NativeRecipeForkInput>(body, ["clientMutationId", "title"]);
  if (unknown) return unknown;

  const clientMutationId = clientMutationIdFrom(body.clientMutationId);
  if (!clientMutationId.ok) return clientMutationId;

  const title = optionalPatchText(body, "title", (value) => (
    value === null ? { valid: true } : validateTitle(value)
  ));
  if (!title.ok) return title;

  return success({
    clientMutationId: clientMutationId.data,
    titleOverride: title.data ?? null,
  });
}

export async function createNativeRecipe(
  db: Database,
  chefId: string,
  input: NativeRecipeCreateInput,
  options: { recipeId?: string; d1?: D1ReadDatabase | null; placeholderCoverId?: string; visibility?: RecipeVisibility } = {},
): Promise<ApiV1RecipeWriteResult<{ recipeId: string }>> {
  const uniqueTitle = await validateActiveRecipeTitleUnique(db, {
    chefId,
    title: input.title,
  });
  if (!uniqueTitle.valid) {
    return fieldFailure("title", uniqueTitle.error);
  }

  let recipe: { id: string };
  try {
    recipe = await createRecipeDraft(db, {
      id: options.recipeId ?? crypto.randomUUID(),
      title: input.title,
      description: input.description,
      servings: input.servings,
      chefId,
      visibility: options.visibility,
      steps: input.steps,
      // The same processing placeholder the website writes with a new recipe; generation fills it in.
      cover: options.placeholderCoverId
        ? {
          id: options.placeholderCoverId,
          imageUrl: "",
          sourceType: "ai-placeholder",
          status: "processing",
          createdById: chefId,
          generationStatus: "processing",
        }
        : undefined,
    }, options.d1 ?? null);
  } catch (error) {
    // The D1 batch re-checks the title as it writes; a recipe created in between loses.
    if (error instanceof ActiveRecipeTitleConflictError) return fieldFailure("title", error.message);
    throw error;
  }

  return success({ recipeId: recipe.id }, 201);
}

/** The answer when a write lost a race with another change every time it was retried. */
function concurrentChangeFailure<T>(): ApiV1RecipeWriteResult<T> {
  return failure("validation_error", "This recipe changed while you were editing it; reload and try again.", { reason: "concurrent_change" });
}

/**
 * Runs a REST write whose D1 batch re-checks what it read. When another request changed
 * those rows in between, the batch applies nothing and the write runs again, so the caller
 * gets the answer the checks now give (not found, a title conflict) rather than a 500.
 */
function withRaceRetry<T>(
  d1: D1ReadDatabase | null,
  attempt: () => Promise<ApiV1RecipeWriteResult<T>>,
): Promise<ApiV1RecipeWriteResult<T>> {
  return d1 ? retryOnD1GuardFailure(attempt, () => concurrentChangeFailure<T>()) : attempt();
}

export async function updateNativeRecipe(
  db: Database,
  chefId: string,
  recipeId: string,
  input: NativeRecipePatchInput,
  d1: D1ReadDatabase | null = null,
): Promise<ApiV1RecipeWriteResult<{ recipeId: string; updated: boolean }>> {
  return withRaceRetry(d1, () => updateNativeRecipeOnce(db, chefId, recipeId, input, d1));
}

async function updateNativeRecipeOnce(
  db: Database,
  chefId: string,
  recipeId: string,
  input: NativeRecipePatchInput,
  d1: D1ReadDatabase | null,
): Promise<ApiV1RecipeWriteResult<{ recipeId: string; updated: boolean }>> {
  const existing = await db.recipe.findUnique({
    where: { id: recipeId },
    select: { id: true, chefId: true, deletedAt: true, updatedAt: true },
  });
  if (!existing || existing.deletedAt) {
    return failure("not_found", "Recipe not found");
  }
  if (existing.chefId !== chefId) {
    return failure("insufficient_scope", "Recipe does not belong to the authenticated chef");
  }
  const { expectedUpdatedAt } = input;
  if (expectedUpdatedAt && existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    return failure("edit_conflict", RECIPE_EDIT_CONFLICT_MESSAGE, {
      reason: "recipe_changed",
      expectedUpdatedAt: expectedUpdatedAt.toISOString(),
      currentUpdatedAt: existing.updatedAt.toISOString(),
    });
  }

  if (input.fields.title !== undefined) {
    const uniqueTitle = await validateActiveRecipeTitleUnique(db, {
      chefId,
      title: input.fields.title,
      excludeRecipeId: recipeId,
    });
    if (!uniqueTitle.valid) {
      return fieldFailure("title", uniqueTitle.error);
    }
  }

  const updated = Object.keys(input.fields).length > 0;
  if (updated && d1) {
    const updatedAt = new Date();
    // The guards re-check that the recipe is still active, the new title still free and, when
    // the client gave one, the recipe still unchanged since expectedUpdatedAt.
    // After a transient D1 error it runs again. A retry after the earlier try committed fails its
    // expectedUpdatedAt guard: the recipe at this update's time says the earlier try committed.
    await retryD1Write(
      {
        scope: "recipe.update",
        applied: async () => {
          const [rows] = await d1ReadBatch(d1, [[
            `SELECT 1 FROM "Recipe" WHERE "id" = ? AND ${d1EpochMsSql('"updatedAt"')} = ?`,
            recipeId,
            updatedAt.getTime(),
          ]]);
          return rows.length > 0 ? true : null;
        },
      },
      () => d1WriteBatch(d1, [
        recipeActiveGuard(recipeId),
        ...(input.fields.title === undefined ? [] : [activeRecipeTitleFreeGuard(chefId, input.fields.title, recipeId)]),
        ...(expectedUpdatedAt ? [recipeUpdatedAtGuard(recipeId, expectedUpdatedAt)] : []),
        recipeUpdateStatement(recipeId, input.fields, updatedAt),
        cookbooksForRecipeTouchStatement(recipeId, updatedAt),
      ]).then(() => true as const),
    );
  } else if (updated) {
    const updatedAt = new Date();
    await db.$transaction([
      db.recipe.update({
        where: { id: recipeId },
        data: { ...input.fields, updatedAt },
      }),
      touchNativeSyncCookbooksForRecipeOperation(db, recipeId, updatedAt),
    ]);
  }

  return success({ recipeId, updated });
}

type DeletedRecipe = { recipe: { id: string; title: string; deletedAt: Date; updatedAt: Date } };

export async function deleteNativeRecipe(
  db: Database,
  chefId: string,
  recipeId: string,
  d1: D1ReadDatabase | null = null,
): Promise<ApiV1RecipeWriteResult<DeletedRecipe>> {
  return withRaceRetry(d1, () => deleteNativeRecipeOnce(db, chefId, recipeId, d1));
}

async function deleteNativeRecipeOnce(
  db: Database,
  chefId: string,
  recipeId: string,
  d1: D1ReadDatabase | null,
): Promise<ApiV1RecipeWriteResult<DeletedRecipe>> {
  const existing = await db.recipe.findUnique({
    where: { id: recipeId },
    select: { id: true, chefId: true, title: true, deletedAt: true },
  });
  if (!existing || existing.deletedAt) {
    return failure("not_found", "Recipe not found");
  }
  if (existing.chefId !== chefId) {
    return failure("insufficient_scope", "Recipe does not belong to the authenticated chef");
  }

  const deletedAt = new Date();
  if (d1) {
    // The guard re-checks that the recipe is still active; a delete that lost the race to
    // another delete runs again and answers not_found. After a transient D1 error it runs again;
    // a retry after the earlier try committed fails that guard, and the recipe deleted at this
    // delete's time says the earlier try committed.
    const returned = `"id", "title", "deletedAt", "updatedAt"`;
    const row: D1Row = await retryD1Write(
      {
        scope: "recipe.delete",
        applied: async () => {
          const [rows] = await d1ReadBatch(d1, [[
            `SELECT ${returned} FROM "Recipe" WHERE "id" = ? AND ${d1EpochMsSql('"deletedAt"')} = ?`,
            recipeId,
            deletedAt.getTime(),
          ]]);
          return rows[0] ?? null;
        },
      },
      async () => {
        const results = await d1WriteBatch(d1, [
          recipeActiveGuard(recipeId),
          [
            `UPDATE "Recipe" SET "deletedAt" = ?, "updatedAt" = ? WHERE "id" = ?
             RETURNING ${returned}`,
            d1Timestamp(deletedAt),
            d1Timestamp(deletedAt),
            recipeId,
          ],
          cookbooksForRecipeTouchStatement(recipeId, deletedAt),
          nativeSyncTombstoneUpsertStatement({
            accountId: chefId,
            resourceType: "recipe",
            resourceId: existing.id,
            title: existing.title,
            deletedAt,
            updatedAt: deletedAt,
          }),
        ]);
        return results[1]!.rows[0]!;
      },
    );
    return success({
      recipe: {
        id: String(row.id),
        title: String(row.title),
        deletedAt: d1DateTime(row.deletedAt, "Recipe.deletedAt"),
        updatedAt: d1DateTime(row.updatedAt, "Recipe.updatedAt"),
      },
    });
  }
  const [recipe] = await db.$transaction([
    db.recipe.update({
      where: { id: recipeId },
      data: { deletedAt, updatedAt: deletedAt },
      select: { id: true, title: true, deletedAt: true, updatedAt: true },
    }),
    touchNativeSyncCookbooksForRecipeOperation(db, recipeId, deletedAt),
    nativeSyncTombstoneUpsertOperation(db, {
      accountId: chefId,
      resourceType: "recipe",
      resourceId: existing.id,
      title: existing.title,
      deletedAt,
      updatedAt: deletedAt,
    }),
  ]);

  return success({ recipe: { id: recipe.id, title: recipe.title, deletedAt: recipe.deletedAt!, updatedAt: recipe.updatedAt } });
}

export async function forkNativeRecipe(
  db: Database,
  chefId: string,
  sourceRecipeId: string,
  input: NativeRecipeForkInput,
  options: { recipeId?: string; d1?: D1ReadDatabase | null } = {},
): Promise<ApiV1RecipeWriteResult<{
  recipeId: string;
  fork: {
    appliedTitle: string;
    sourceChef: { id: string; username: string };
    sourceRecipeId: string;
    titleWasSuffixed: boolean;
  };
}>> {
  try {
    const result = await forkRecipe(db, {
      sourceRecipeId,
      viewerId: chefId,
      titleOverride: input.titleOverride,
      recipeId: options.recipeId,
    }, options.d1 ?? null);

    return success({
      recipeId: result.recipe.id,
      fork: {
        appliedTitle: result.appliedTitle,
        sourceChef: result.attribution.sourceChef,
        sourceRecipeId: result.attribution.sourceRecipeId,
        titleWasSuffixed: result.titleWasSuffixed,
      },
    }, 201);
  } catch (error) {
    if (error instanceof ForkSourceNotFoundError) {
      return failure("not_found", "Source recipe not found");
    }
    if (error instanceof ForkTitleExhaustedError) {
      return failure("validation_error", "Every title for this fork is already taken: rename the recipe, then fork it again");
    }
    throw error;
  }
}
