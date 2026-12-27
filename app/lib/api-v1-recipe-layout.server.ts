// API v1's answers about a cook's recipe layout (docs/api.md, "Recipe layout"): the four Print and layout choices, which
// every recipe they print or cook follows. The rules are Cooking's. api-v1.server.ts routes to it and authorizes.
import { RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";
import { readRecipeView, saveRecipeView, type RecipeViewDb } from "~/domains/cooking/index.server";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";

export const RECIPE_LAYOUT_FIELDS = ["changedSecondsAgo", ...RECIPE_VIEW_CHOICES] as const;

export async function readRecipeLayout(db: RecipeViewDb, userId: string) {
  return { layout: await readRecipeView(db, userId) };
}

/** Changes the choices given, made `msAgo`. Null counts as left out: agents send it for that. */
export async function changeRecipeLayout(
  db: RecipeViewDb,
  userId: string,
  given: Record<string, unknown>,
  msAgo = 0,
): Promise<ApiResult<{ layout: RecipeViewChoices }>> {
  const names = RECIPE_VIEW_CHOICES.filter((name) => given[name] !== undefined && given[name] !== null);
  const wrong = names.find((name) => typeof given[name] !== "boolean");
  if (wrong) return { ok: false, code: "validation_error", message: `${wrong} must be true or false` };
  if (names.length === 0) return { ok: false, code: "validation_error", message: `Send at least one of ${RECIPE_VIEW_CHOICES.join(", ")}` };
  const layout = await saveRecipeView(db, userId, Object.fromEntries(names.map((name) => [name, given[name]])), msAgo);
  return layout ? { ok: true, data: { layout } } : { ok: false, code: "temporarily_unavailable", message: "Your layout just changed. Try again." };
}

/** A change from an app. It says how long ago the cook made it, so one sent late doesn't undo a newer one. */
export async function changeRecipeLayoutFrom(db: RecipeViewDb, userId: string, { changedSecondsAgo = 0, ...body }: Record<string, unknown>) {
  if (typeof changedSecondsAgo !== "number") {
    return { ok: false, code: "validation_error", message: "changedSecondsAgo must be a number of seconds" } as const;
  }
  // A device whose clock was set back since the change works out less than nothing: it was just now.
  return changeRecipeLayout(db, userId, body, Math.max(0, changedSecondsAgo) * 1000);
}
