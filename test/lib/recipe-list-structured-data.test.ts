import { describe, expect, it } from "vitest";
import { recipeListMeta } from "~/lib/recipe-list-structured-data";

describe("recipeListMeta", () => {
  const page = "https://spoonjoy.app/recipes";

  it("lists a page's recipes in order, with a photo of the dish where there is one", () => {
    expect(recipeListMeta(page, [
      { id: "soup", title: "Soup", coverImageUrl: "/photos/soup.jpg", coverProvenanceLabel: "Original photo" },
      { id: "beans", title: "Beans", coverImageUrl: "/photos/beans.jpg", coverProvenanceLabel: "AI generated" },
      { id: "rice", title: "Rice", coverImageUrl: null },
    ])).toEqual([{
      "script:ld+json": {
        "@context": "https://schema.org",
        "@type": "ItemList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Soup", url: "https://spoonjoy.app/recipes/soup", image: "https://spoonjoy.app/photos/soup.jpg" },
          { "@type": "ListItem", position: 2, name: "Beans", url: "https://spoonjoy.app/recipes/beans" },
          { "@type": "ListItem", position: 3, name: "Rice", url: "https://spoonjoy.app/recipes/rice" },
        ],
      },
    }]);
  });

  it("says nothing for a page with no recipes", () => {
    expect(recipeListMeta(page, [])).toEqual([]);
  });
});
