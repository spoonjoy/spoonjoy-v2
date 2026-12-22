import { describe, expect, it } from "vitest";
import { shoppingRecipeSources, shoppingRecipeSourceSummary } from "~/lib/shopping-recipe-sources";

const items = [
  { id: "rice", ingredientRefId: "ref-rice", checked: false },
  { id: "lemon", ingredientRefId: "ref-lemon", checked: true },
  { id: "parsley", ingredientRefId: "ref-parsley", checked: false },
  { id: "salt", ingredientRefId: "ref-salt", checked: false },
];

describe("the recipes a shopping list's items came from", () => {
  it("lists each recipe that calls for an item, most items first, then by title", () => {
    const sources = shoppingRecipeSources(
      items,
      [
        { id: "soup", title: "Tomato Soup" },
        { id: "rice-dish", title: "Lemon Herb Rice", coverImageUrl: "/photos/rice.jpg", coverProvenanceLabel: "AI generated" },
        { id: "pasta", title: "Lemon Pasta" },
        { id: "bread", title: "Bread" },
      ],
      [
        { recipeId: "soup", ingredientRefId: "ref-salt" },
        { recipeId: "rice-dish", ingredientRefId: "ref-rice" },
        { recipeId: "rice-dish", ingredientRefId: "ref-lemon" },
        { recipeId: "rice-dish", ingredientRefId: "ref-parsley" },
        { recipeId: "rice-dish", ingredientRefId: "ref-rice" },
        { recipeId: "pasta", ingredientRefId: "ref-lemon" },
      ],
    );

    // Each keeps its recipe's cover, and a recipe without one has none.
    const noCover = { coverImageUrl: null, coverProvenanceLabel: null };
    expect(sources).toEqual([
      { id: "rice-dish", title: "Lemon Herb Rice", coverImageUrl: "/photos/rice.jpg", coverProvenanceLabel: "AI generated", matchedItemIds: ["rice", "lemon", "parsley"], remainingItemIds: ["rice", "parsley"] },
      { id: "pasta", title: "Lemon Pasta", ...noCover, matchedItemIds: ["lemon"], remainingItemIds: [] },
      { id: "soup", title: "Tomato Soup", ...noCover, matchedItemIds: ["salt"], remainingItemIds: ["salt"] },
    ]);
  });

  it("leaves out a recipe whose items are no longer on the list, and lists none without its ingredients", () => {
    const recipes = [{ id: "rice-dish", title: "Lemon Herb Rice" }];
    expect(shoppingRecipeSources([], recipes, [{ recipeId: "rice-dish", ingredientRefId: "ref-rice" }])).toEqual([]);
    expect(shoppingRecipeSources(items, recipes)).toEqual([]);
  });

  it("says how much of each recipe is still to buy, as the Apple app does", () => {
    const source = { id: "r", title: "R", coverImageUrl: null, coverProvenanceLabel: null };
    expect(shoppingRecipeSourceSummary({ ...source, matchedItemIds: ["a", "b"], remainingItemIds: ["a", "b"] })).toBe("2 to buy");
    expect(shoppingRecipeSourceSummary({ ...source, matchedItemIds: ["a", "b", "c"], remainingItemIds: ["a"] })).toBe("1 to buy · 2 in the basket");
    expect(shoppingRecipeSourceSummary({ ...source, matchedItemIds: ["a"], remainingItemIds: [] })).toBe("All in the basket");
  });
});
