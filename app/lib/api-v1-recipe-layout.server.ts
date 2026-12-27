// API v1's answers about a cook's recipe layout (docs/api.md, "Recipe layout"): the four Print and layout choices, which
// every recipe they print or cook follows. The rules are Cooking's. api-v1.server.ts routes to it, authorizes the caller
// and makes a change safe to send again.
import { RECIPE_VIEW_CHOICES, type RecipeViewChoices } from "~/domains/cooking";
import { changeRecipeView, readSavedRecipeView, type RecipeViewDb, type SavedRecipeView } from "~/domains/cooking/index.server";
import { contentVersion } from "~/domains/platform";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";
import type { D1ReadDatabase } from "~/lib/d1-read.server";

export const RECIPE_LAYOUT_FIELDS = ["clientMutationId", "baseVersion", ...RECIPE_VIEW_CHOICES] as const;

const versionOf = ({ choices }: SavedRecipeView) => contentVersion(RECIPE_VIEW_CHOICES.map((name) => choices[name]));

async function layoutPayload(view: SavedRecipeView) {
  return { version: await versionOf(view), updatedAt: view.updatedAt?.toISOString() ?? null, layout: view.choices };
}

export async function readRecipeLayout(db: RecipeViewDb, userId: string) {
  return layoutPayload(await readSavedRecipeView(db, userId));
}

/** Changes the choices the body names. With a `baseVersion`, only while they are still as the client last saw them. */
export async function changeRecipeLayout(
  { d1, ownerId }: { d1: D1ReadDatabase | null; ownerId: string },
  body: Record<string, unknown>,
): Promise<ApiResult<Awaited<ReturnType<typeof layoutPayload>>>> {
  if (!d1) return { ok: false, code: "temporarily_unavailable", message: "This server can't change a layout" };
  const given = RECIPE_VIEW_CHOICES.filter((name) => body[name] !== undefined);
  const wrong = given.find((name) => typeof body[name] !== "boolean");
  if (wrong) return { ok: false, code: "validation_error", message: `${wrong} must be true or false` };
  if (given.length === 0) return { ok: false, code: "validation_error", message: `Send at least one of ${RECIPE_VIEW_CHOICES.join(", ")}` };
  const change = Object.fromEntries(given.map((name) => [name, body[name]])) as Partial<RecipeViewChoices>;
  const { baseVersion } = body;
  const { applied, view } = await changeRecipeView(d1, ownerId, change, async (saved) => baseVersion === undefined || baseVersion === await versionOf(saved));
  const current = await layoutPayload(view);
  if (applied) return { ok: true, data: current };
  // With no version to be out of date, the write only ever lost to other changes landing at the same moment.
  if (baseVersion === undefined) return { ok: false, code: "temporarily_unavailable", message: "Your layout just changed. Try again." };
  return { ok: false, code: "edit_conflict", message: "Your layout changed after the version you sent, so it stays as it is now", details: current };
}
