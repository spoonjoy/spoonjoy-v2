// The recipes a shopping list's items came from, shown beside the list on a wide window, as spoonjoy-apple shows
// them (ShoppingRecipeSources). An item added from a recipe is the recipe's ingredient (IngredientRef), so an item
// matches a recipe that calls for that ingredient; the Apple app, which keeps ingredient names, matches the same names.

/** One of the chef's recipes calling for one ingredient on the list. */
export interface RecipeIngredientRef {
  recipeId: string;
  ingredientRefId: string;
}

export interface ShoppingRecipeSource {
  id: string;
  title: string;
  /** The recipe's cover as other lists of recipes show it, and its provenance label; null without one. */
  coverImageUrl: string | null;
  coverProvenanceLabel: string | null;
  /** The list's items the recipe calls for. */
  matchedItemIds: string[];
  /** Those still to buy. */
  remainingItemIds: string[];
}

/** Each recipe that calls for an item on the list, most items first, then by title. */
export function shoppingRecipeSources(
  items: ReadonlyArray<{ id: string; ingredientRefId: string; checked: boolean }>,
  recipes: ReadonlyArray<{ id: string; title: string; coverImageUrl?: string | null; coverProvenanceLabel?: string | null }>,
  ingredientRefs: ReadonlyArray<RecipeIngredientRef> = [],
): ShoppingRecipeSource[] {
  const refsByRecipe = new Map<string, Set<string>>();
  for (const { recipeId, ingredientRefId } of ingredientRefs) {
    const refs = refsByRecipe.get(recipeId) ?? new Set<string>();
    refs.add(ingredientRefId);
    refsByRecipe.set(recipeId, refs);
  }

  const sources: ShoppingRecipeSource[] = [];
  for (const recipe of recipes) {
    const refs = refsByRecipe.get(recipe.id);
    if (!refs) continue;
    const matched = items.filter((item) => refs.has(item.ingredientRefId));
    if (matched.length === 0) continue;
    sources.push({
      id: recipe.id,
      title: recipe.title,
      coverImageUrl: recipe.coverImageUrl ?? null,
      coverProvenanceLabel: recipe.coverProvenanceLabel ?? null,
      matchedItemIds: matched.map((item) => item.id),
      remainingItemIds: matched.filter((item) => !item.checked).map((item) => item.id),
    });
  }
  return sources.sort((a, b) => b.matchedItemIds.length - a.matchedItemIds.length || a.title.localeCompare(b.title));
}

/** "2 to buy", "1 to buy · 2 in the basket" or "All in the basket", in the Apple app's words. */
export function shoppingRecipeSourceSummary({ matchedItemIds, remainingItemIds }: ShoppingRecipeSource): string {
  const inBasket = matchedItemIds.length - remainingItemIds.length;
  if (remainingItemIds.length === 0) return "All in the basket";
  if (inBasket === 0) return `${remainingItemIds.length} to buy`;
  return `${remainingItemIds.length} to buy · ${inBasket} in the basket`;
}
