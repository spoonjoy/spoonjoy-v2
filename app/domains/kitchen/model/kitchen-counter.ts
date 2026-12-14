// On the counter: the one recipe the kitchen page leads with, on the web and in the native app alike
// (test/fixtures/native-contracts/kitchen-counter.json).

/**
 * The recipe a kitchen puts On the counter. Only its owner gets one: the recipe of their unfinished cook they touched
 * last, counting only cooks on the kitchen's own recipes, else the kitchen's first recipe. `recipes` are the kitchen's,
 * newest update first; `cookingNow` is the owner's Cooking now list, most recently touched first. Null for a visitor and
 * for an empty kitchen.
 */
export function kitchenCounterRecipeId(
  recipes: readonly { id: string }[],
  cookingNow: readonly { recipe: { id: string } }[],
  isOwner: boolean,
): string | null {
  if (!isOwner) return null;
  const listed = new Set(recipes.map((recipe) => recipe.id));
  return cookingNow.find((row) => listed.has(row.recipe.id))?.recipe.id ?? recipes[0]?.id ?? null;
}
