import type { Prisma, PrismaClient, Recipe } from "@prisma/client";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import type { SpoonCoverCreationDecision } from "~/lib/spoon-cover-decision.server";

type CreatingSpoonCoverDecision = Extract<
  SpoonCoverCreationDecision,
  { shouldCreateCover: true }
>;

/** A recipe's cover choice at one moment. `updatedAt` tells apart a choice that was changed and then changed back. */
export type SpoonCoverChoice = Pick<Recipe, "activeCoverId" | "activeCoverVariant" | "coverMode" | "updatedAt">;

/** The ApiMutationTombstone resource type that holds a saved SpoonCoverChoice as JSON, under the recipe's id. */
export const SAVED_COVER_CHOICE_RESOURCE = "recipe_cover_choice";

/**
 * Makes a cook's cover the recipe's cover, and answers whether it is. An automatic choice only fills a gap. A choice the
 * cook asked for replaces any cover, unless `onlyFrom` is given: then the recipe must still be as it was at that moment,
 * and null, when that moment is not known, changes nothing.
 */
export async function activateSpoonCoverForDecision(
  db: PrismaClient,
  input: {
    recipeId: string;
    coverId: string;
    decision: CreatingSpoonCoverDecision;
    previousActiveCoverId: string | null;
    onlyFrom?: SpoonCoverChoice | null;
  },
): Promise<boolean> {
  const activeCoverVariant = activeCoverVariantFor(input.decision);
  const data = { activeCoverId: input.coverId, activeCoverVariant, coverMode: input.decision.coverMode };
  const manual = input.decision.reason === "manual-opt-in";
  if (manual && input.onlyFrom === null) return false;
  if (manual && input.onlyFrom === undefined) {
    // Sets fixed values, so running it again after a transient D1 error leaves the same recipe.
    await retryD1Write({ scope: "cover.activate_spoon" }, () => db.recipe.update({ where: { id: input.recipeId }, data }));
    return true;
  }

  // The automatic choice fills a gap only while it is still open, and `onlyFrom` needs an unchanged recipe, so the answer
  // depends on rows changed. After a lost answer, the retry finds its own earlier try's change: the recipe pointing at
  // this cover (whose id is new to this request) says that try committed.
  const from = manual && input.onlyFrom
    ? unchangedSince(input.onlyFrom)
    : { coverMode: "auto", activeCoverId: input.previousActiveCoverId, ...withoutRealActiveCover(input.recipeId) };
  const madeActive = async () =>
    (await db.recipe.findFirst({ where: { id: input.recipeId, activeCoverId: input.coverId }, select: { id: true } })) !== null;
  let tries = 0;
  return retryD1Write(
    { scope: manual ? "cover.activate_spoon" : "cover.auto_seed_spoon", applied: async () => ((await madeActive()) ? true : null) },
    async () => {
      tries += 1;
      const result = await db.recipe.updateMany({
        where: { id: input.recipeId, ...from },
        data,
      });
      if (result.count > 0) return true;
      return tries > 1 && (await madeActive());
    },
  );
}

function unchangedSince(choice: SpoonCoverChoice): Prisma.RecipeWhereInput {
  return {
    activeCoverId: choice.activeCoverId,
    activeCoverVariant: choice.activeCoverVariant,
    coverMode: choice.coverMode,
    // D1 holds this as text ending in `Z` or `+00:00` (see d1Timestamp), so equality would miss one of them. Both fall
    // within the millisecond.
    updatedAt: { gte: choice.updatedAt, lt: new Date(choice.updatedAt.getTime() + 1) },
  };
}

function activeCoverVariantFor(
  decision: CreatingSpoonCoverDecision,
): "image" | "stylized" | null {
  if (decision.reason === "auto-seed") return "image";
  return decision.activeCoverVariant;
}

function withoutRealActiveCover(recipeId: string): Prisma.RecipeWhereInput {
  return {
    OR: [
      { activeCoverId: null },
      { activeCover: null },
      { activeCover: { is: { recipeId: { not: recipeId } } } },
      { activeCover: { is: { status: { not: "ready" } } } },
      { activeCover: { is: { archivedAt: { not: null } } } },
      { activeCover: { is: { sourceType: "ai-placeholder" } } },
      {
        AND: [
          { activeCoverVariant: "image" },
          { activeCover: { is: { imageUrl: "" } } },
        ],
      },
      {
        AND: [
          { activeCoverVariant: "stylized" },
          {
            activeCover: {
              is: {
                OR: [{ stylizedImageUrl: null }, { stylizedImageUrl: "" }],
              },
            },
          },
        ],
      },
      {
        AND: [
          { activeCoverVariant: null },
          { activeCover: { is: { imageUrl: "" } } },
          {
            activeCover: {
              is: {
                OR: [{ stylizedImageUrl: null }, { stylizedImageUrl: "" }],
              },
            },
          },
        ],
      },
    ],
  };
}
