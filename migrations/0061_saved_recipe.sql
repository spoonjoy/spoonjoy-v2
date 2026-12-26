-- A recipe a person keeps in Saved without putting it in a cookbook. Only they see it.
--
-- Additive, in its own table so no existing query selects it. Reversible:
--   DROP TABLE "SavedRecipe";
CREATE TABLE IF NOT EXISTS "SavedRecipe" (
  "userId"   TEXT NOT NULL,
  "recipeId" TEXT NOT NULL,
  "savedAt"  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId", "recipeId"),
  CONSTRAINT "SavedRecipe_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SavedRecipe_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Recipe" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "SavedRecipe_recipeId_idx" ON "SavedRecipe" ("recipeId");
