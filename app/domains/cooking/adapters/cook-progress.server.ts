// One recipe's cook, for the tools an agent calls: where the person is, what they've checked, and moving it along. It goes
// through the cook-session protocol (workers/cook-session-api.ts), so the web page, the Apple app and an agent all change
// the same session by the same rules, and a write from one never overwrites another's.
import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import type { PrismaClient } from "@prisma/client";
import { ApiAuthError } from "~/lib/api-auth.server";
import { handleCookSessionProtocolRequest, type CookProtocolOperation } from "../../../../workers/cook-session-api";
import {
  COOK_INTERNAL_ORIGIN,
  COOK_SESSION_PREFIX,
  MAX_COOK_SCALE,
  MIN_COOK_SCALE,
  type CookPatchBody,
  type CookProgressChanges,
  type CookState,
} from "../../../../workers/cook-session-protocol";

/** What the cook-session protocol needs from the environment. */
export interface CookProgressEnv {
  DB?: unknown;
  COOK_SESSIONS?: unknown;
  COOK_SESSION_PROTOCOL?: string;
}

export interface CookProgressChange {
  stepId?: string;
  scaleFactor?: number;
  check?: readonly string[];
  uncheck?: readonly string[];
}

/** How often a change is worked out again on newer progress before the person is asked to try later. */
const TRIES = 4;

interface SessionAnswer {
  status: number;
  message: string;
  /** The session as it is; on a conflict, the newer one. Null when this recipe has no cook. */
  state: CookState | null;
}

async function callCookSession(
  env: CookProgressEnv | null | undefined,
  userId: string,
  recipeId: string,
  operation: CookProtocolOperation,
  patch?: CookPatchBody,
): Promise<SessionAnswer> {
  if (!env?.COOK_SESSIONS || !env.DB || env.COOK_SESSION_PROTOCOL !== "v1") {
    throw new SpoonjoyRefusal("This server doesn't keep cook progress.", 503);
  }
  const method = { detail: "GET", start: "POST", patch: "PATCH" }[operation];
  const response = await handleCookSessionProtocolRequest(
    new Request(`${COOK_INTERNAL_ORIGIN}${COOK_SESSION_PREFIX}/${recipeId}${operation === "start" ? "/start" : ""}`, {
      method,
      body: patch && JSON.stringify(patch),
    }),
    env as CloudflareEnvironment,
    userId,
    operation,
    // Only a browser's cookie can belong to someone else by the time it is used; the tool's caller is already known.
    { requireExpectedUser: false },
  );
  const { state = null, error } = await response.json() as { state?: CookState | null; error?: { message: string; state?: CookState } };
  if (!response.ok && response.status !== 409) {
    if (response.status >= 500) throw new Error(`Cook session failed (${response.status}): ${JSON.stringify(error)}`);
    throw new ApiAuthError(error!.message, response.status);
  }
  return { status: response.status, message: error?.message ?? "", state: error?.state ?? state };
}

type ChecklistItem = { itemId: string; checked: boolean } & (
  | { kind: "ingredient"; name: string; quantity: number; unit: string }
  | { kind: "earlierStep"; stepNum: number; title: string | null }
);

async function recipeSteps(db: PrismaClient, recipeId: string) {
  return db.recipeStep.findMany({
    where: { recipeId },
    orderBy: { stepNum: "asc" },
    select: {
      id: true,
      stepNum: true,
      stepTitle: true,
      description: true,
      ingredients: { orderBy: { id: "asc" }, select: { id: true, quantity: true, unit: { select: { name: true } }, ingredientRef: { select: { name: true } } } },
      usingSteps: { orderBy: { outputStepNum: "asc" }, select: { id: true, outputOfStep: { select: { stepNum: true, stepTitle: true } } } },
    },
  });
}

type RecipeSteps = Awaited<ReturnType<typeof recipeSteps>>;

/** The cook as cook mode shows it: the step it is on and each step's checklist, with amounts at the cook's scale. */
function formatCook(steps: RecipeSteps, state: CookState | null) {
  const progress = state?.progress;
  const checked = new Set([...(progress?.checkedIngredientIds ?? []), ...(progress?.checkedStepOutputIds ?? [])]);
  const scaleFactor = progress?.scaleFactor ?? 1;
  // The step is kept by id; an older session, or a step an edit removed, falls back to its place in the recipe.
  const current = progress && (
    steps.find((step) => step.id === progress.activeStepId) ?? steps[Math.min(progress.activeStepIndex, steps.length - 1)]
  );
  return {
    cooking: state !== null,
    startedAt: state?.startedAt ?? null,
    updatedAt: state?.updatedAt ?? null,
    scaleFactor,
    currentStepId: current?.id ?? null,
    steps: steps.map((step) => ({
      stepId: step.id,
      stepNum: step.stepNum,
      title: step.stepTitle,
      description: step.description,
      checklist: [
        ...step.usingSteps.map((use): ChecklistItem => ({
          itemId: use.id,
          kind: "earlierStep",
          stepNum: use.outputOfStep.stepNum,
          title: use.outputOfStep.stepTitle,
          checked: checked.has(use.id),
        })),
        ...step.ingredients.map((ingredient): ChecklistItem => ({
          itemId: ingredient.id,
          kind: "ingredient",
          name: ingredient.ingredientRef.name,
          quantity: Number((ingredient.quantity * scaleFactor).toFixed(3)),
          unit: ingredient.unit.name,
          checked: checked.has(ingredient.id),
        })),
      ],
    })),
  };
}

/** Reads the cook. Reading starts nothing: a recipe the person isn't cooking answers `cooking: false`. */
export async function readCookProgress(db: PrismaClient, env: CookProgressEnv | null | undefined, userId: string, recipeId: string) {
  const { state } = await callCookSession(env, userId, recipeId, "detail");
  return formatCook(await recipeSteps(db, recipeId), state);
}

function refuseUnfitChange(steps: RecipeSteps, change: CookProgressChange) {
  const { stepId, scaleFactor, check = [], uncheck = [] } = change;
  if (stepId === undefined && scaleFactor === undefined && check.length + uncheck.length === 0) {
    throw new ApiAuthError("Give a stepId, a scaleFactor, or items to check or uncheck", 400);
  }
  if (stepId !== undefined && !steps.some((step) => step.id === stepId)) {
    throw new ApiAuthError("stepId isn't one of this recipe's steps. get_cook_progress lists them.", 400);
  }
  if (scaleFactor !== undefined && !(scaleFactor >= MIN_COOK_SCALE && scaleFactor <= MAX_COOK_SCALE)) {
    throw new ApiAuthError(`scaleFactor must be a number from ${MIN_COOK_SCALE} to ${MAX_COOK_SCALE}`, 400);
  }
  const items = new Set(steps.flatMap((step) => [...step.ingredients, ...step.usingSteps].map(({ id }) => id)));
  if ([...check, ...uncheck].some((id) => !items.has(id))) {
    throw new ApiAuthError("check and uncheck take itemIds from this recipe's checklist. get_cook_progress lists them.", 400);
  }
  if (check.some((id) => uncheck.includes(id))) throw new ApiAuthError("An item can't be in both check and uncheck", 400);
}

/** The change on top of this progress: only the items it names change, so checks made meanwhile elsewhere stay. */
function changesOn(state: CookState, steps: RecipeSteps, change: CookProgressChange): CookProgressChanges {
  const { stepId, scaleFactor, check = [], uncheck = [] } = change;
  const apply = (held: readonly string[], kind: ReadonlySet<string>) =>
    [...new Set([...held, ...check.filter((id) => kind.has(id))])].filter((id) => !uncheck.includes(id));
  return {
    ...(stepId === undefined ? {} : { activeStepId: stepId }),
    ...(scaleFactor === undefined ? {} : { scaleFactor }),
    ...(check.length + uncheck.length === 0 ? {} : {
      checkedIngredientIds: apply(state.progress.checkedIngredientIds, new Set(steps.flatMap((step) => step.ingredients.map(({ id }) => id)))),
      checkedStepOutputIds: apply(state.progress.checkedStepOutputIds, new Set(steps.flatMap((step) => step.usingSteps.map(({ id }) => id)))),
    }),
  };
}

/** Moves the cook along, starting it when the person isn't cooking this recipe yet. */
export async function changeCookProgress(
  db: PrismaClient,
  env: CookProgressEnv | null | undefined,
  userId: string,
  recipeId: string,
  change: CookProgressChange,
) {
  const steps = await recipeSteps(db, recipeId);
  refuseUnfitChange(steps, change);
  let answer = await callCookSession(env, userId, recipeId, "start");
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const state = answer.state!;
    answer = await callCookSession(env, userId, recipeId, "patch", {
      attemptId: state.attemptId,
      expectedRevision: state.revision,
      mutationId: crypto.randomUUID(),
      changes: changesOn(state, steps, change),
    });
    if (answer.status !== 409) return formatCook(steps, answer.state);
  }
  throw new ApiAuthError("The cook is changing on another device right now. Try again.", 409);
}
