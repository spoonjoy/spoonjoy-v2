// Who can see a cook's new recipes: the default saved on their account, which the settings page, the REST API and the
// MCP tools all change here. cookRecipeVisibilityDefault (app/lib/recipe-create.server.ts) reads it.
import type { PrismaClient } from "@prisma/client";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import type { RecipeVisibility } from "../model/recipe-visibility";

export async function saveNewRecipeVisibility(
  db: Pick<PrismaClient, "user">,
  userId: string,
  visibility: RecipeVisibility,
): Promise<void> {
  await retryD1Write({ scope: "account.recipe_visibility_default" }, () => db.user.update({
    where: { id: userId },
    data: { defaultRecipeVisibility: visibility },
  }));
}
