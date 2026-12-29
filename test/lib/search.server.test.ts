import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import {
  normalizeSearchLimit,
  normalizeSearchScope,
  ensureSearchIndexFresh,
  rebuildSearchIndex,
  searchSpoonjoy,
  tokenizeSearchQuery,
  toFtsQuery,
  toSearchTerms,
} from "~/lib/search.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser, getOrCreateIngredientRef, getOrCreateUnit, shareHousehold } from "../utils";

async function createChef(usernamePrefix: string) {
  return db.user.create({
    data: {
      ...createTestUser(),
      username: `${usernamePrefix}_${faker.string.alphanumeric(8).toLowerCase()}`,
    },
  });
}

async function createSearchableRecipe(chefId: string, title: string, ingredientName: string) {
  const recipe = await db.recipe.create({
    data: {
      title,
      description: "Bright breakfast with a quiet robot pantry note",
      servings: "4",
      chefId,
    },
  });
  await db.recipeStep.create({
    data: {
      recipeId: recipe.id,
      stepNum: 1,
      stepTitle: "Mix the batter",
      description: `Fold in ${ingredientName} and rest the bowl`,
    },
  });
  const unit = await getOrCreateUnit(db, `cup_${faker.string.alphanumeric(5).toLowerCase()}`);
  const ingredientRef = await getOrCreateIngredientRef(db, ingredientName);
  await db.ingredient.create({
    data: {
      recipeId: recipe.id,
      stepNum: 1,
      quantity: 2,
      unitId: unit.id,
      ingredientRefId: ingredientRef.id,
    },
  });
  return recipe;
}

async function addIngredient(recipeId: string, ingredientName: string, unitName = `tsp_${faker.string.alphanumeric(5).toLowerCase()}`) {
  const unit = await getOrCreateUnit(db, unitName);
  const ingredientRef = await getOrCreateIngredientRef(db, ingredientName);
  await db.ingredient.create({
    data: { recipeId, stepNum: 1, quantity: 1, unitId: unit.id, ingredientRefId: ingredientRef.id },
  });
}

async function createShoppingItem(ownerId: string, name: string, checked: boolean, quantity: number | null) {
  const shoppingList = await db.shoppingList.upsert({
    where: { authorId: ownerId },
    update: {},
    create: { authorId: ownerId },
  });
  const ingredientRef = await getOrCreateIngredientRef(db, name);
  const unit = quantity === null ? null : await getOrCreateUnit(db, `bag_${faker.string.alphanumeric(5).toLowerCase()}`);

  return db.shoppingListItem.create({
    data: {
      shoppingListId: shoppingList.id,
      ingredientRefId: ingredientRef.id,
      unitId: unit?.id ?? null,
      quantity,
      checked,
      checkedAt: checked ? new Date() : null,
      categoryKey: checked ? "bakery" : "dairy",
      iconKey: checked ? "bread" : "milk",
    },
  });
}

describe("search.server", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("normalizes search inputs for UI and MCP callers", () => {
    expect(normalizeSearchScope("recipes")).toBe("recipes");
    expect(normalizeSearchScope("cookbooks")).toBe("cookbooks");
    expect(normalizeSearchScope("chefs")).toBe("chefs");
    expect(normalizeSearchScope("shopping-list")).toBe("shopping-list");
    expect(normalizeSearchScope("shopping")).toBe("shopping-list");
    expect(normalizeSearchScope("unknown")).toBe("all");
    expect(normalizeSearchScope(null)).toBe("all");

    expect(normalizeSearchLimit(undefined)).toBe(20);
    expect(normalizeSearchLimit(null)).toBe(20);
    expect(normalizeSearchLimit(Number.NaN)).toBe(20);
    expect(normalizeSearchLimit(0)).toBe(1);
    expect(normalizeSearchLimit(2.8)).toBe(2);
    expect(normalizeSearchLimit(999)).toBe(50);

    expect(tokenizeSearchQuery("Creme brulee, beans-2!")).toEqual(["creme", "brulee", "beans", "2"]);
    expect(toFtsQuery("Creme brulee")).toBe("creme* AND brulee*");
    expect(toFtsQuery("!!!")).toBeNull();
  });

  it('says "whole" once in the search text of a recipe with a food whose own name starts with it', async () => {
    const chef = await createChef("clovechef");
    const recipe = await createSearchableRecipe(chef.id, "Pilaf", "rice");
    await addIngredient(recipe.id, "whole cloves", "whole");
    await addIngredient(recipe.id, "eggs", "whole");
    await rebuildSearchIndex(db);

    for (const query of ["cloves", "whole cloves"]) {
      expect(await searchSpoonjoy(db, { query, scope: "recipes" }), query).toMatchObject([{ id: recipe.id }]);
    }
    const [{ body }] = await db.$queryRaw<Array<{ body: string }>>`SELECT "body" FROM "SearchDocument" WHERE "entityType" = 'recipe'`;
    expect(body).toContain("1 whole cloves");
    expect(body).toContain("1 whole eggs");
  });

  it("indexes recipes, cookbooks, chefs, and active cookbook recipes for full-text search", async () => {
    const chef = await createChef("citruschef");
    const recipe = await createSearchableRecipe(chef.id, "Citrus Robot Pancakes", "meyer lemon");
    const extraUnit = await getOrCreateUnit(db, `pinch_${faker.string.alphanumeric(5).toLowerCase()}`);
    const extraIngredientRef = await getOrCreateIngredientRef(db, "zesty orange");
    await db.ingredient.create({
      data: {
        recipeId: recipe.id,
        stepNum: 1,
        quantity: 1,
        unitId: extraUnit.id,
        ingredientRefId: extraIngredientRef.id,
      },
    });
    const activeCover = await db.recipeCover.create({
      data: {
        recipeId: recipe.id,
        imageUrl: "https://images.example/citrus-robot-pancakes-raw.jpg",
        stylizedImageUrl: "https://images.example/citrus-robot-pancakes-editorial.jpg",
        sourceType: "spoon",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    });
    await db.recipeCover.create({
      data: {
        recipeId: recipe.id,
        imageUrl: "",
        sourceType: "ai-placeholder",
        createdAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    });
    await db.recipe.update({
      where: { id: recipe.id },
      data: {
        activeCoverId: activeCover.id,
        activeCoverVariant: "stylized",
        coverMode: "manual",
      },
    });
    const cookbook = await db.cookbook.create({ data: { title: "Citrus Brunch", authorId: chef.id } });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: recipe.id, addedById: chef.id } });
    const emptyCookbook = await db.cookbook.create({ data: { title: "Empty Shelf", authorId: chef.id } });
    const noteOnlyRecipe = await db.recipe.create({
      data: {
        title: "Ingredient-Free Tomato Notes",
        description: "A holding recipe before the pantry is measured",
        chefId: chef.id,
      },
    });
    await db.recipeStep.create({
      data: {
        recipeId: noteOnlyRecipe.id,
        stepNum: 1,
        stepTitle: "Warm the pan",
        description: "No ingredients yet, just listen for the sizzle",
      },
    });

    const deletedRecipe = await db.recipe.create({
      data: { title: "Deleted Citrus Ghost", chefId: chef.id, deletedAt: new Date() },
    });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: deletedRecipe.id, addedById: chef.id } });

    await expect(rebuildSearchIndex(db)).resolves.toBe(5);

    const citrusResults = await searchSpoonjoy(db, { query: "citrus", scope: "all" });
    expect(citrusResults.map((result) => result.type)).toEqual(expect.arrayContaining(["chef", "cookbook", "recipe"]));
    expect(citrusResults.find((result) => result.type === "cookbook")?.metadata).toMatchObject({
      recipeCount: 1,
      recipeTitles: ["Citrus Robot Pancakes"],
    });

    const ingredientResults = await searchSpoonjoy(db, { query: "meyer lemon", scope: "recipes" });
    expect(ingredientResults).toHaveLength(1);
    expect(ingredientResults[0]).toMatchObject({
      type: "recipe",
      id: recipe.id,
      title: "Citrus Robot Pancakes",
      href: `/recipes/${recipe.id}`,
      imageUrl: "https://images.example/citrus-robot-pancakes-editorial.jpg",
    });
    expect(ingredientResults[0].metadata).toMatchObject({
      servings: "4",
      chefUsername: chef.username,
      ingredientNames: ["meyer lemon", "zesty orange"],
      stepCount: 1,
      cookbookTitles: ["Citrus Brunch"],
      coverProvenanceLabel: "Editorial photo",
      coverSourceType: "spoon",
      coverVariant: "stylized",
    });

    const noteOnlyResults = await searchSpoonjoy(db, { query: "sizzle", scope: "recipes" });
    expect(noteOnlyResults).toHaveLength(1);
    expect(noteOnlyResults[0]).toMatchObject({
      id: noteOnlyRecipe.id,
      title: "Ingredient-Free Tomato Notes",
      metadata: { ingredientNames: [], stepCount: 1 },
    });

    const emptyCookbookResults = await searchSpoonjoy(db, { query: "empty shelf", scope: "cookbooks" });
    expect(emptyCookbookResults).toHaveLength(1);
    expect(emptyCookbookResults[0]).toMatchObject({
      id: emptyCookbook.id,
      metadata: { recipeCount: 0, recipeTitles: [] },
    });
  });

  it("uses recent public results, owner filters, and safe empty-query handling", async () => {
    const firstChef = await createChef("firstchef");
    const secondChef = await createChef("secondchef");
    const firstRecipe = await createSearchableRecipe(firstChef.id, "Tuesday Tomato Toast", "tomato");
    await createSearchableRecipe(secondChef.id, "Wednesday Tomato Toast", "tomato");

    const defaultResults = await searchSpoonjoy(db);
    expect(defaultResults.map((result) => result.type)).toEqual(expect.arrayContaining(["chef", "recipe"]));

    const ownerResults = await searchSpoonjoy(db, {
      query: "",
      scope: "recipes",
      ownerId: firstChef.id,
      limit: 10,
    });
    expect(ownerResults).toHaveLength(1);
    expect(ownerResults[0]).toMatchObject({ id: firstRecipe.id, score: 0 });

    const limitedResults = await searchSpoonjoy(db, { query: "tomato", scope: "recipes", limit: 1 });
    expect(limitedResults).toHaveLength(1);

    await expect(searchSpoonjoy(db, { query: "!!!", scope: "all" })).resolves.toEqual([]);
  });

  it("rebuilds recipe documents in small D1-safe batches", async () => {
    const chef = await createChef("batchchef");

    for (let index = 0; index < 12; index += 1) {
      await db.recipe.create({
        data: {
          title: `Batchable Lentil Stew ${index}`,
          description: "Batch search coverage",
          chefId: chef.id,
        },
      });
    }

    await expect(rebuildSearchIndex(db)).resolves.toBe(13);

    const results = await searchSpoonjoy(db, { query: "batchable", scope: "recipes", limit: 20 });
    expect(results).toHaveLength(12);
    expect(results.every((result) => result.type === "recipe")).toBe(true);
  });

  it("reuses a fresh search index and rebuilds after source data changes", async () => {
    const chef = await createChef("freshchef");
    const recipe = await createSearchableRecipe(chef.id, "Quiet Pear Toast", "pear");

    await expect(ensureSearchIndexFresh(db)).resolves.toBe(2);
    await db.$executeRawUnsafe(
      `UPDATE "SearchDocument" SET "title" = ? WHERE "entityType" = 'recipe' AND "entityId" = ?`,
      "Cached Marker Toast",
      recipe.id
    );

    const cachedResults = await searchSpoonjoy(db, { query: "cached marker", scope: "recipes" });
    expect(cachedResults).toHaveLength(1);
    expect(cachedResults[0]).toMatchObject({ id: recipe.id, title: "Cached Marker Toast" });

    await db.recipe.update({
      where: { id: recipe.id },
      data: { title: "Bright Plum Toast", description: "Plum notes for a fresh index" },
    });

    const freshResults = await searchSpoonjoy(db, { query: "plum", scope: "recipes" });
    expect(freshResults).toHaveLength(1);
    expect(freshResults[0]).toMatchObject({ id: recipe.id, title: "Bright Plum Toast" });

    const staleMarkerResults = await searchSpoonjoy(db, { query: "cached marker", scope: "recipes" });
    expect(staleMarkerResults).toEqual([]);
  });

  it("refreshes recipe search image URLs when cover URL fields change in place", async () => {
    const chef = await createChef("coverfreshchef");
    const noCoverRecipe = await db.recipe.create({
      data: {
        title: "Bare Cover Freshness Salad",
        description: "Search cover freshness for recipes without cover rows",
        chefId: chef.id,
      },
    });
    const maskedRecipe = await db.recipe.create({
      data: {
        title: "Masked Cover Freshness Gratin",
        description: "Search cover freshness for latest empty covers",
        chefId: chef.id,
      },
    });
    const maskedCover = await db.recipeCover.create({
      data: {
        recipeId: maskedRecipe.id,
        imageUrl: "/photos/recipes/chef/older-gratin.jpg",
        sourceType: "chef-upload",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    });
    await db.recipeCover.create({
      data: {
        recipeId: maskedRecipe.id,
        imageUrl: "",
        sourceType: "ai-placeholder",
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
    });
    await db.recipe.update({
      where: { id: maskedRecipe.id },
      data: {
        activeCoverId: maskedCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const pendingRecipe = await db.recipe.create({
      data: {
        title: "Pending Cover Freshness Tart",
        description: "Search cover freshness for generated placeholders",
        chefId: chef.id,
      },
    });
    const pendingCover = await db.recipeCover.create({
      data: {
        recipeId: pendingRecipe.id,
        imageUrl: "",
        sourceType: "ai-placeholder",
      },
    });
    await db.recipe.update({
      where: { id: pendingRecipe.id },
      data: {
        activeCoverId: pendingCover.id,
        activeCoverVariant: "image",
        coverMode: "auto",
      },
    });
    const stylizedRecipe = await db.recipe.create({
      data: {
        title: "Stylized Cover Freshness Toast",
        description: "Search cover freshness for stylized uploads",
        chefId: chef.id,
      },
    });
    const stylizedCover = await db.recipeCover.create({
      data: {
        recipeId: stylizedRecipe.id,
        imageUrl: "/photos/recipes/chef/raw-toast.jpg",
        sourceType: "chef-upload",
      },
    });
    await db.recipe.update({
      where: { id: stylizedRecipe.id },
      data: {
        activeCoverId: stylizedCover.id,
        activeCoverVariant: "stylized",
        coverMode: "manual",
      },
    });
    const provenanceRecipe = await db.recipe.create({
      data: {
        title: "Provenance Cover Freshness Beans",
        description: "Search cover freshness for provenance-only updates",
        chefId: chef.id,
      },
    });
    const provenanceCover = await db.recipeCover.create({
      data: {
        recipeId: provenanceRecipe.id,
        imageUrl: "/photos/covers/provenance-beans.jpg",
        sourceType: "chef-upload",
      },
    });
    await db.recipe.update({
      where: { id: provenanceRecipe.id },
      data: {
        activeCoverId: provenanceCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const variantRecipe = await db.recipe.create({
      data: {
        title: "Variant Cover Freshness Soup",
        description: "Search cover freshness for active variant updates",
        chefId: chef.id,
      },
    });
    const variantCover = await db.recipeCover.create({
      data: {
        recipeId: variantRecipe.id,
        imageUrl: "/photos/covers/variant-soup-raw.jpg",
        stylizedImageUrl: "/photos/covers/variant-soup-editorial.jpg",
        sourceType: "spoon",
      },
    });
    await db.recipe.update({
      where: { id: variantRecipe.id },
      data: {
        activeCoverId: variantCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });

    await expect(rebuildSearchIndex(db)).resolves.toBe(7);

    await expect(searchSpoonjoy(db, { query: "bare cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{ id: noCoverRecipe.id, imageUrl: null }]);
    await expect(searchSpoonjoy(db, { query: "masked cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: maskedRecipe.id,
        imageUrl: "/photos/recipes/chef/older-gratin.jpg",
        metadata: { coverProvenanceLabel: "Original photo", coverSourceType: "chef-upload", coverVariant: "image" },
      }]);
    await expect(searchSpoonjoy(db, { query: "pending cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{ id: pendingRecipe.id, imageUrl: null }]);
    await expect(searchSpoonjoy(db, { query: "stylized cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{ id: stylizedRecipe.id, imageUrl: null }]);
    await expect(searchSpoonjoy(db, { query: "provenance cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: provenanceRecipe.id,
        imageUrl: "/photos/covers/provenance-beans.jpg",
        metadata: { coverProvenanceLabel: "Original photo", coverSourceType: "chef-upload", coverVariant: "image" },
      }]);
    await expect(searchSpoonjoy(db, { query: "variant cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: variantRecipe.id,
        imageUrl: "/photos/covers/variant-soup-raw.jpg",
        metadata: { coverProvenanceLabel: "Original photo", coverSourceType: "spoon", coverVariant: "image" },
      }]);

    await db.recipeCover.update({
      where: { id: pendingCover.id },
      data: { imageUrl: "/photos/covers/generated-tart.png" },
    });
    await db.recipeCover.update({
      where: { id: stylizedCover.id },
      data: { stylizedImageUrl: "/photos/covers/stylized-toast.png" },
    });

    await expect(searchSpoonjoy(db, { query: "pending cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: pendingRecipe.id,
        imageUrl: "/photos/covers/generated-tart.png",
        metadata: { coverProvenanceLabel: "AI generated", coverSourceType: "ai-placeholder", coverVariant: "image" },
      }]);
    await expect(searchSpoonjoy(db, { query: "stylized cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: stylizedRecipe.id,
        imageUrl: "/photos/covers/stylized-toast.png",
        metadata: { coverProvenanceLabel: "Editorial photo", coverSourceType: "chef-upload", coverVariant: "stylized" },
      }]);
    await db.recipeCover.update({
      where: { id: provenanceCover.id },
      data: { sourceType: "import" },
    });
    await expect(searchSpoonjoy(db, { query: "provenance cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: provenanceRecipe.id,
        imageUrl: "/photos/covers/provenance-beans.jpg",
        metadata: { coverProvenanceLabel: "Imported photo", coverSourceType: "import", coverVariant: "image" },
      }]);
    await db.recipeCover.update({
      where: { id: provenanceCover.id },
      data: { status: "archived", archivedAt: new Date("2026-03-01T00:00:00.000Z") },
    });
    await expect(searchSpoonjoy(db, { query: "provenance cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: provenanceRecipe.id,
        imageUrl: null,
        metadata: { coverProvenanceLabel: null, coverSourceType: null, coverVariant: null },
      }]);
    await db.$executeRawUnsafe(
      `UPDATE "Recipe" SET "activeCoverVariant" = ? WHERE "id" = ?`,
      "stylized",
      variantRecipe.id,
    );
    await expect(searchSpoonjoy(db, { query: "variant cover freshness", scope: "recipes" }))
      .resolves.toMatchObject([{
        id: variantRecipe.id,
        imageUrl: "/photos/covers/variant-soup-editorial.jpg",
        metadata: { coverProvenanceLabel: "Editorial photo", coverSourceType: "spoon", coverVariant: "stylized" },
      }]);

    const metadataRows = await db.$queryRawUnsafe<Array<{ sourceFingerprint: string }>>(
      `SELECT "sourceFingerprint" FROM "SearchIndexMetadata" WHERE "id" = 'current' LIMIT 1`,
    );
    // The metadata row only marks the maintenance scheme; it holds no recipe or cover data.
    expect(metadataRows[0]!.sourceFingerprint).toBe("per-entity-triggers-v4");
  });

  it("finds a private recipe only for its cook, and keeps its title out of cookbook results", async () => {
    const chef = await createChef("privcook");
    const stranger = await createChef("privstranger");
    const hidden = await createSearchableRecipe(chef.id, "Secret Saffron Buns", "saffron");
    const cookbook = await db.cookbook.create({ data: { title: "Bun Book", authorId: chef.id } });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: hidden.id, addedById: chef.id } });
    await rebuildSearchIndex(db);

    // Made private after it was indexed: search honours it before the index catches up.
    await db.recipe.update({ where: { id: hidden.id }, data: { visibility: "private" } });

    for (const viewerId of [stranger.id, null]) {
      const results = await searchSpoonjoy(db, { query: "saffron", scope: "recipes", viewerId });
      expect(results.map((result) => result.id), String(viewerId)).not.toContain(hidden.id);
    }
    const own = await searchSpoonjoy(db, { query: "saffron", scope: "recipes", viewerId: chef.id });
    expect(own.map((result) => result.id)).toContain(hidden.id);

    const cookbooks = await searchSpoonjoy(db, { query: "bun book", scope: "cookbooks", viewerId: stranger.id });
    const bunBook = cookbooks.find((result) => result.id === cookbook.id);
    expect(bunBook?.metadata).toMatchObject({ recipeCount: 0, recipeTitles: [] });
    expect(await searchSpoonjoy(db, { query: "secret saffron", scope: "cookbooks", viewerId: stranger.id })).toEqual([]);
  });

  it("finds a household recipe for its cook and their household, and for no one else", async () => {
    const chef = await createChef("homecook");
    const housemate = await createChef("homemate");
    const stranger = await createChef("homestranger");
    await shareHousehold(db, chef.id, housemate.id);
    const kept = await createSearchableRecipe(chef.id, "Household Quince Paste", "quince");
    await rebuildSearchIndex(db);
    await db.recipe.update({ where: { id: kept.id }, data: { visibility: "household" } });

    for (const viewerId of [chef.id, housemate.id]) {
      const results = await searchSpoonjoy(db, { query: "quince", scope: "recipes", viewerId });
      expect(results.map((result) => result.id), viewerId).toContain(kept.id);
    }
    for (const viewerId of [stranger.id, null]) {
      const results = await searchSpoonjoy(db, { query: "quince", scope: "recipes", viewerId });
      expect(results.map((result) => result.id), String(viewerId)).not.toContain(kept.id);
    }
  });

  it("counts only a chef's public recipes, and recounts when one goes private", async () => {
    const chef = await createChef("countcook");
    const open = await createSearchableRecipe(chef.id, "Open Fennel Salad", "fennel");
    await createSearchableRecipe(chef.id, "Closed Fennel Salad", "fennel");
    await db.recipe.updateMany({ where: { chefId: chef.id, id: { not: open.id } }, data: { visibility: "private" } });
    await rebuildSearchIndex(db);
    const count = async () => (await searchSpoonjoy(db, { query: "countcook", scope: "chefs" }))
      .find((result) => result.id === chef.id)?.metadata;

    expect(await count()).toMatchObject({ recipeCount: 1 });
    await db.recipe.update({ where: { id: open.id }, data: { visibility: "private" } });
    expect(await count()).toMatchObject({ recipeCount: 0 });
  });

  it("fills another cook's page to its limit with recipes they may read, however many private ones would rank first", async () => {
    const chef = await createChef("fillcook");
    const stranger = await createChef("fillstranger");
    // The private recipes sort first by title and are newest, so a filter after the limit would leave the page short.
    const open: string[] = [];
    for (const title of ["Zesty Quince Loaf", "Zany Quince Cake", "Zippy Quince Tart"]) {
      open.push((await createSearchableRecipe(chef.id, title, "quince")).id);
    }
    const kept: string[] = [];
    for (const title of ["Aged Quince Paste", "Amber Quince Jam", "Apple Quince Crumble", "Autumn Quince Pie"]) {
      const recipe = await createSearchableRecipe(chef.id, title, "quince");
      await db.recipe.update({ where: { id: recipe.id }, data: { visibility: "private" } });
      kept.push(recipe.id);
    }
    await rebuildSearchIndex(db);

    // One word, several words (a pantry search) and no words at all each take a different query.
    for (const query of ["quince", "quince batter", ""]) {
      const found = await searchSpoonjoy(db, { query, scope: "recipes", ownerId: chef.id, viewerId: stranger.id, limit: 3 });
      expect(found.map((result) => result.id).sort(), `stranger, "${query}"`).toEqual([...open].sort());
      const own = await searchSpoonjoy(db, { query, scope: "recipes", ownerId: chef.id, viewerId: chef.id, limit: 3 });
      expect(own, `cook, "${query}"`).toHaveLength(3);
      expect(own.every((result) => kept.includes(result.id)), `cook, "${query}"`).toBe(true);
    }
  });

  it("keeps shopping-list search private to the signed-in owner", async () => {
    const owner = await createChef("shopper");
    const otherOwner = await createChef("other_shopper");
    const ownerItem = await createShoppingItem(owner.id, "oat milk", false, 2);
    await createShoppingItem(owner.id, "sourdough loaf", true, null);
    await createShoppingItem(otherOwner.id, "oat milk", false, 1);

    const publicResults = await searchSpoonjoy(db, { query: "oat milk", scope: "all" });
    expect(publicResults.some((result) => result.type === "shopping-list-item")).toBe(false);

    const privateResults = await searchSpoonjoy(db, {
      query: "oat milk",
      scope: "all",
      viewerId: owner.id,
    });
    expect(privateResults.filter((result) => result.type === "shopping-list-item")).toHaveLength(1);
    expect(privateResults.find((result) => result.type === "shopping-list-item")).toMatchObject({
      id: ownerItem.id,
      ownerId: owner.id,
      title: "oat milk",
      href: "/shopping-list",
      metadata: {
        quantity: 2,
        checked: false,
        categoryKey: "dairy",
        iconKey: "milk",
      },
    });

    const ownerOnlyResults = await searchSpoonjoy(db, {
      query: "sourdough",
      scope: "shopping-list",
      viewerId: owner.id,
      ownerId: owner.id,
    });
    expect(ownerOnlyResults).toHaveLength(1);
    expect(ownerOnlyResults[0].metadata).toMatchObject({
      quantity: null,
      unit: null,
      checked: true,
      categoryKey: "bakery",
      iconKey: "bread",
    });

    await expect(searchSpoonjoy(db, { query: "oat milk", scope: "shopping-list" })).resolves.toEqual([]);
  });

  describe("pantry queries (comma-separated terms)", () => {
    it("splits comma queries into independently matched terms and drops empty or punctuation-only terms", () => {
      expect(toSearchTerms("")).toEqual([]);
      expect(toSearchTerms("   ")).toEqual([]);
      expect(toSearchTerms("Creme brulee")).toEqual(["creme* AND brulee*"]);
      expect(toSearchTerms("tomato, Olive Oil,, !!! , ;")).toEqual(["tomato*", "olive* AND oil*"]);
      expect(toSearchTerms("Tomato, tomato ,TOMATO")).toEqual(["tomato*"]);
      expect(toSearchTerms(", ; %%, !!!")).toEqual([]);
      expect(toSearchTerms('tomato" OR NEAR(x, lemon*) NOT')).toEqual(["tomato* AND or* AND near* AND x*", "lemon* AND not*"]);
    });

    it("keeps at most twelve pantry terms so the query stays within D1's bound-parameter budget", () => {
      const terms = Array.from({ length: 20 }, (_, index) => `item${index}`).join(", ");
      expect(toSearchTerms(terms)).toHaveLength(12);
      expect(toSearchTerms(terms)[11]).toBe("item11*");
    });

    it("returns recipes matching any term, ranked by matched-term count and then by relevance", async () => {
      const chef = await createChef("pantrychef");
      const both = await createSearchableRecipe(chef.id, "Weeknight Pasta", "cherry tomato");
      await addIngredient(both.id, "meyer lemon");
      const tomatoTitle = await createSearchableRecipe(chef.id, "Tomato Soup", "tomato");
      const lemonBody = await createSearchableRecipe(chef.id, "Glazed Tart", "lemon");
      const neither = await createSearchableRecipe(chef.id, "Plain Bread", "flour");

      const results = await searchSpoonjoy(db, { query: "tomato, lemon", scope: "recipes" });
      const ids = results.map((result) => result.id);

      expect(ids).toHaveLength(3);
      expect(ids[0]).toBe(both.id);
      expect(ids.slice(1)).toEqual([tomatoTitle.id, lemonBody.id]);
      expect(ids).not.toContain(neither.id);
      expect(results[0]).toMatchObject({ type: "recipe", title: "Weeknight Pasta", href: `/recipes/${both.id}` });
      expect(typeof results[0].score).toBe("number");
    });

    it("ANDs the words inside one term and respects the limit", async () => {
      const chef = await createChef("pantrywords");
      const oliveOil = await createSearchableRecipe(chef.id, "Dressed Greens", "olive oil");
      const oliveOnly = await createSearchableRecipe(chef.id, "Olive Tapenade", "kalamata olive");
      const basil = await createSearchableRecipe(chef.id, "Basil Pesto", "basil");

      const results = await searchSpoonjoy(db, { query: "olive oil, basil", scope: "recipes" });
      expect(results.map((result) => result.id).sort()).toEqual([oliveOil.id, basil.id].sort());
      expect(results.map((result) => result.id)).not.toContain(oliveOnly.id);

      const limited = await searchSpoonjoy(db, { query: "olive oil, basil", scope: "recipes", limit: 1 });
      expect(limited).toHaveLength(1);
    });

    it("keeps all-words semantics for queries without commas and ignores empty pantry terms", async () => {
      const chef = await createChef("plainchef");
      const both = await createSearchableRecipe(chef.id, "Tomato Lemon Salad", "parsley");
      await createSearchableRecipe(chef.id, "Tomato Soup", "tomato");
      await createSearchableRecipe(chef.id, "Lemon Tart", "lemon");

      const plain = await searchSpoonjoy(db, { query: "tomato lemon", scope: "recipes" });
      expect(plain.map((result) => result.id)).toEqual([both.id]);

      const singleTerm = await searchSpoonjoy(db, { query: "tomato lemon, , !!!", scope: "recipes" });
      expect(singleTerm).toEqual(plain);

      await expect(searchSpoonjoy(db, { query: ", ;, %%", scope: "recipes" })).resolves.toEqual([]);
    });

    it("applies pantry queries across scopes and privacy filters", async () => {
      const owner = await createChef("pantryshopper");
      const recipe = await createSearchableRecipe(owner.id, "Tomato Toast", "tomato");
      const item = await createShoppingItem(owner.id, "lemon curd", false, 1);

      const signedOut = await searchSpoonjoy(db, { query: "tomato, lemon", scope: "all" });
      expect(signedOut.map((result) => result.id)).toContain(recipe.id);
      expect(signedOut.map((result) => result.id)).not.toContain(item.id);

      const signedIn = await searchSpoonjoy(db, { query: "tomato, lemon", scope: "all", viewerId: owner.id });
      expect(signedIn.map((result) => result.id)).toEqual(expect.arrayContaining([recipe.id, item.id]));
    });
  });
});
