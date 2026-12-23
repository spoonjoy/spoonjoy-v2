import { absoluteUrlFromRequest, isRasterImageUrl } from "~/lib/og-metadata";

export interface ListedRecipe {
  id: string;
  title: string;
  coverImageUrl: string | null;
  coverProvenanceLabel?: string | null;
}

/**
 * A page's recipes as a schema.org ItemList, one `meta` descriptor, or none for an empty list. As on a recipe's own
 * page, an AI-made cover is no photo of the dish and stays out.
 */
export function recipeListMeta(pageUrl: string, recipes: readonly ListedRecipe[]) {
  if (recipes.length === 0) return [];
  return [{
    "script:ld+json": {
      "@context": "https://schema.org",
      "@type": "ItemList",
      itemListElement: recipes.map((recipe, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: recipe.title,
        url: absoluteUrlFromRequest(pageUrl, `/recipes/${recipe.id}`),
        ...(isRasterImageUrl(recipe.coverImageUrl) && recipe.coverProvenanceLabel !== "AI generated"
          ? { image: absoluteUrlFromRequest(pageUrl, recipe.coverImageUrl) }
          : {}),
      })),
    },
  }];
}
