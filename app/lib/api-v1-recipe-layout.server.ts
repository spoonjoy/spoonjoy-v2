// API v1's answers about a cook's recipe layout (docs/api.md, "Recipe layout"): the four Print and layout choices, which
// every recipe they print or cook follows. The rules are Cooking's. api-v1.server.ts routes to it and authorizes.
import { RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";
import { readRecipeView, saveRecipeView, type RecipeViewDb } from "~/domains/cooking/index.server";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";
import { parseDateTime } from "~/lib/date-time";

export const RECIPE_LAYOUT_FIELDS = ["changedAt", ...RECIPE_VIEW_CHOICES] as const;

export async function readRecipeLayout(db: RecipeViewDb, userId: string) {
  return { layout: await readRecipeView(db, userId) };
}

/** Changes the choices given, made at `madeAt`, or now. Null counts as left out: agents send it for that. */
export async function changeRecipeLayout(
  db: RecipeViewDb,
  userId: string,
  given: Record<string, unknown>,
  madeAt?: Date,
): Promise<ApiResult<{ layout: RecipeViewChoices }>> {
  const names = RECIPE_VIEW_CHOICES.filter((name) => given[name] !== undefined && given[name] !== null);
  const wrong = names.find((name) => typeof given[name] !== "boolean");
  if (wrong) return { ok: false, code: "validation_error", message: `${wrong} must be true or false` };
  if (names.length === 0) return { ok: false, code: "validation_error", message: `Send at least one of ${RECIPE_VIEW_CHOICES.join(", ")}` };
  const layout = await saveRecipeView(db, userId, Object.fromEntries(names.map((name) => [name, given[name]])), madeAt);
  return layout ? { ok: true, data: { layout } } : { ok: false, code: "temporarily_unavailable", message: "Your layout just changed. Try again." };
}

/** A change from an app. It says when the cook made it, so it can be sent late, or again, without undoing a newer one. */
export async function changeRecipeLayoutFrom(db: RecipeViewDb, userId: string, body: Record<string, unknown>) {
  const changedAt = typeof body.changedAt === "string" ? parseDateTime(body.changedAt) : null;
  if (!changedAt) {
    return { ok: false, code: "validation_error", message: "changedAt must be when the cook made the change, an ISO date-time with a time zone, such as 2026-02-01T19:30:00-08:00" } as const;
  }
  return changeRecipeLayout(db, userId, body, changedAt);
}
