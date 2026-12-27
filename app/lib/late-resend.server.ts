// A phone keeps a change it couldn't send, or whose answer it never got, and sends it again when it can, which may be
// weeks later. The server knows a change it has already made by its idempotency key, so for a change that makes
// something the key is kept LATE_RESEND_TTL_MS: without it, the recipe, cook or amount would be made twice.
//
// A key kept that long holds no copy of what was made. It keeps ids, counts and codes, and a resend's answer is read
// again from what is there (answerLateResend in api-v1.server.ts). So a recipe deleted meanwhile leaves none of its
// text behind in the key, and an answer never shows what the cook may no longer read.

/** How long a change that makes something can wait to be sent again and still be made once. docs/api.md promises it. */
export const LATE_RESEND_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The API v1 operations kept that long: sent again without their key, each would make a second one, or be refused
 * because the first has the title or number. Edits, deletions and settings end the same however often they run.
 */
const LATE_RESEND_OPERATIONS: ReadonlySet<string> = new Set([
  "recipes.create",
  "recipes.import",
  "recipes.fork",
  "recipes.steps.create",
  "recipes.steps.ingredients.create",
  "recipes.spoons.create",
  "recipes.image.upload",
  "recipes.covers.create",
  "recipes.covers.generate",
  "recipes.covers.regenerate",
  "recipes.covers.from-spoon",
  "cookbooks.create",
  "shopping-list.items.create",
  "shopping-list.add-from-recipe",
]);

export function isLateResendOperation(operation: string): boolean {
  return LATE_RESEND_OPERATIONS.has(operation);
}

type Kept = { id: string };
type KeptCover = Kept & { activeVariant: string | null };

/** What a long-kept key holds of its answer. Anything the answer didn't have is missing; null is null in the answer. */
export interface LateResendSaved {
  /** Marks a saved answer that holds ids only; `coversOf` is the recipe its covers belong to. */
  idsOnly: { coversOf: string | null };
  /** `summary` when the answer gave only the recipe's id and title. */
  recipe?: (Kept & { summary: boolean }) | null;
  cookbook?: Kept | null;
  step?: Kept | null;
  ingredient?: Kept | null;
  spoon?: Kept | null;
  item?: Kept | null;
  items?: Kept[];
  previousActiveCover?: KeptCover | null;
  createdCover?: Kept | null;
  fork?: { titleWasSuffixed: boolean };
  [fact: string]: unknown;
}

/**
 * The part of an answer a long-kept key holds, or null when the change made nothing (a dry run, or an import the
 * server isn't set up for), which is kept a day in full like any other answer.
 */
export function keptForLateResend(data: Record<string, unknown>): LateResendSaved | null {
  const { recipe, cookbook, step, ingredient, spoon, item, items, previousActiveCover, createdCover, fork, ...facts } = data as {
    [name: string]: unknown;
    recipe?: (Kept & { steps?: unknown }) | null;
    cookbook?: Kept;
    step?: Kept;
    ingredient?: Kept;
    spoon?: (Kept & { recipeId: string }) | null;
    item?: Kept;
    items?: Kept[];
    previousActiveCover?: KeptCover | null;
    createdCover?: (Kept & { recipeId: string }) | null;
    fork?: { titleWasSuffixed: boolean };
  };
  if (![recipe, cookbook, spoon, item, items, createdCover].some(Boolean)) return null;
  // Which cover is active is read again, so a late answer never brings back an old one.
  delete facts.activeCover;
  const idOf = (made: Kept | null) => made && { id: made.id };
  return {
    ...facts,
    idsOnly: { coversOf: createdCover?.recipeId ?? spoon?.recipeId ?? null },
    ...(recipe && { recipe: { id: recipe.id, summary: !recipe.steps } }),
    ...(cookbook && { cookbook: idOf(cookbook) }),
    ...(step && { step: idOf(step) }),
    ...(ingredient && { ingredient: idOf(ingredient) }),
    ...(spoon !== undefined && { spoon: idOf(spoon) }),
    ...(item && { item: idOf(item) }),
    ...(items && { items: items.map(({ id }) => ({ id })) }),
    ...(previousActiveCover !== undefined && {
      previousActiveCover: previousActiveCover && { id: previousActiveCover.id, activeVariant: previousActiveCover.activeVariant },
    }),
    ...(createdCover !== undefined && { createdCover: idOf(createdCover) }),
    ...(fork && { fork: { titleWasSuffixed: fork.titleWasSuffixed } }),
  };
}

/** Whether a saved answer holds ids only. One saved before keys were kept this long holds its whole answer. */
export function isLateResendSaved(saved: Record<string, unknown>): saved is LateResendSaved {
  return "idsOnly" in saved;
}
