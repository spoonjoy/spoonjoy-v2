// The recipes a person keeps in Saved without a cookbook, one row each in SavedRecipe. Private: nobody is told, and only
// they see it. On the Worker it writes D1 directly, as the recipe page's other writes do; Prisma is for agents' tools
// and where there is no binding.
import type { PrismaClient } from "@prisma/client";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { recipeViewerFor } from "~/lib/recipe-viewer.server";
import { readableRecipeSqlForViewerId, readableRecipeWhere } from "./readable-recipes";

type Save = { userId: string; recipeId: string };

/** Keeps the recipe in the person's Saved. False when it's gone or they can't read it; saving it again changes nothing. */
export async function saveRecipe(db: D1ReadDatabase | PrismaClient, { userId, recipeId }: Save): Promise<boolean> {
  return retryD1Write({ scope: "recipe.save" }, async () => {
    const savedAt = new Date();
    if ("prepare" in db) {
      const readable = readableRecipeSqlForViewerId("r", userId);
      const found = `FROM "Recipe" r WHERE r."id" = ? AND r."deletedAt" IS NULL AND ${readable.sql}`;
      const [recipe] = await d1WriteBatch(db, [
        [`SELECT r."id" ${found}`, recipeId, ...readable.params],
        [
          `INSERT INTO "SavedRecipe" ("userId", "recipeId", "savedAt") SELECT ?, r."id", ? ${found} ON CONFLICT ("userId", "recipeId") DO NOTHING`,
          userId, d1Timestamp(savedAt), recipeId, ...readable.params,
        ],
      ]);
      return recipe!.rows.length > 0;
    }
    const recipe = await db.recipe.findFirst({
      where: { id: recipeId, deletedAt: null, ...readableRecipeWhere(await recipeViewerFor(userId, { db })) },
      select: { id: true },
    });
    if (!recipe) return false;
    await db.savedRecipe.upsert({ where: { userId_recipeId: { userId, recipeId } }, create: { userId, recipeId, savedAt }, update: {} });
    return true;
  });
}

/** Takes the recipe out of Saved, a deleted one too. Any cookbook it is in keeps it. */
export async function unsaveRecipe(db: D1ReadDatabase | PrismaClient, { userId, recipeId }: Save): Promise<void> {
  await retryD1Write({ scope: "recipe.unsave" }, async () => {
    if ("prepare" in db) {
      await d1WriteBatch(db, [[`DELETE FROM "SavedRecipe" WHERE "userId" = ? AND "recipeId" = ?`, userId, recipeId]]);
    } else {
      await db.savedRecipe.deleteMany({ where: { userId, recipeId } });
    }
  });
}
