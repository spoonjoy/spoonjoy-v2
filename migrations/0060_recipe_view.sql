-- A person's saved recipe view (docs/superpowers/specs/2026-12-22-cook-print-agents-design.md): the recipe-page
-- program's run as JSON, one row per person, read by the recipe page, its printed page and print_recipe.
--
-- Additive, in its own table so no existing query selects it: a Worker from before this never names it, and the new
-- Worker reads a missing table as the default view. Reversible:
--   DROP TABLE "RecipeView";
CREATE TABLE IF NOT EXISTS "RecipeView" (
  "userId"    TEXT NOT NULL PRIMARY KEY,
  "run"       TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RecipeView_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
