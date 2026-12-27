// API v1's answers about Saved (docs/api.md, "Saved recipes"): the list the Saved page shows, and keeping a recipe in
// Saved or taking it out. The rules are Kitchen's. api-v1.server.ts routes to it, authorizes the caller and makes each
// write safe to send again.
import type { PrismaClient } from "@prisma/client";
import { saveRecipe, unsaveRecipe } from "~/domains/kitchen/index.server";
import { contentVersion } from "~/domains/platform";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";
import { readSavedRecipesWithPrisma } from "~/lib/collection-reads.server";
import { withoutHidden, type ViewerHides } from "~/lib/moderation.server";

export type SavedRecipesCaller = { db: PrismaClient; ownerId: string };

/** Everything the caller saved, last saved first, or that nothing changed since the version they name. `summariesOf`
 * gives the API's summary of each of those recipes, in any order. */
export async function readSaved<Summary extends { id: string }>(
  { db, ownerId }: SavedRecipesCaller,
  known: string | null,
  hides: ViewerHides,
  summariesOf: (recipeIds: string[]) => Promise<Summary[]>,
) {
  const saved = withoutHidden(hides, await readSavedRecipesWithPrisma(db, ownerId), ({ id, chef }) => ({ type: "recipe", id, chefId: chef.id }));
  const [summaries, kept, filed] = await Promise.all([
    summariesOf(saved.map(({ id }) => id)),
    db.savedRecipe.findMany({ where: { userId: ownerId }, select: { recipeId: true } }),
    db.recipeInCookbook.findMany({
      where: { cookbook: { authorId: ownerId } },
      select: { recipeId: true, cookbook: { select: { id: true, title: true } } },
      orderBy: [{ cookbook: { title: "asc" } }, { cookbookId: "asc" }],
    }),
  ]);
  const place = new Map(saved.map(({ id }, index) => [id, index]));
  const inSaved = new Set(kept.map(({ recipeId }) => recipeId));
  const cookbooksWith = new Map<string, { id: string; title: string }[]>();
  for (const { recipeId, cookbook } of filed) cookbooksWith.set(recipeId, [...(cookbooksWith.get(recipeId) ?? []), cookbook]);
  const recipes = summaries
    .sort((a, b) => place.get(a.id)! - place.get(b.id)!)
    .map((summary) => ({ ...summary, inSaved: inSaved.has(summary.id), cookbooks: cookbooksWith.get(summary.id) ?? [] }));
  const version = await contentVersion(recipes);
  return known === version ? { changed: false as const, version } : { changed: true as const, version, recipes };
}

export const SAVED_RECIPE_FIELDS = ["clientMutationId"] as const;

export async function keepInSaved({ db, ownerId }: SavedRecipesCaller, recipeId: string): Promise<ApiResult<object>> {
  if (await saveRecipe(db, { userId: ownerId, recipeId })) return { ok: true, data: { recipeId, inSaved: true } };
  return { ok: false, code: "not_found", message: "That recipe was deleted or isn't shared with you, so it can't be saved", details: { resource: "recipe", recipeId } };
}

export async function takeOutOfSaved({ db, ownerId }: SavedRecipesCaller, recipeId: string): Promise<ApiResult<object>> {
  await unsaveRecipe(db, { userId: ownerId, recipeId });
  return { ok: true, data: { recipeId, inSaved: false } };
}
