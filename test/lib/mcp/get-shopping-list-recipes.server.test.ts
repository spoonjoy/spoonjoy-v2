// get_shopping_list: an agent reads which of the person's recipes the list is for, as the shopping list page's "For these
// recipes" panel and the app's ShoppingRecipeSourcesPane show them (shopping-recipe-sources.ts): each of their own
// recipes that calls for an ingredient on the list, the list's items it calls for, and those still to buy.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface ListAnswer {
  shoppingList: {
    items: Array<{ id: string; name: string }>;
    forRecipes: Array<{ id: string; title: string; itemIds: string[]; toBuyItemIds: string[] }>;
  };
}

describe("get_shopping_list forRecipes", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("names the person's recipes that call for what is on the list, with the items each still needs", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const other = await db.user.create({ data: createTestUser() });
    const unit = await db.unit.create({ data: { name: "cup" } });
    const refs = Object.fromEntries(
      await Promise.all(["lemon", "jasmine rice", "basil", "parchment paper"].map(async (name) => [name, await db.ingredientRef.create({ data: { name } })] as const)),
    );
    const recipe = async (chefId: string, title: string, ingredients: string[], deletedAt: Date | null = null) => {
      const created = await db.recipe.create({ data: { chefId, title, deletedAt } });
      await db.recipeStep.create({ data: { recipeId: created.id, stepNum: 1, description: "Cook" } });
      for (const name of ingredients) {
        await db.ingredient.create({ data: { recipeId: created.id, stepNum: 1, quantity: 1, unitId: unit.id, ingredientRefId: refs[name]!.id } });
      }
      return created;
    };
    const rice = await recipe(owner.id, "Lemon Herb Rice", ["lemon", "jasmine rice"]);
    const pesto = await recipe(owner.id, "Basil Pesto", ["basil", "lemon"]);
    // Another chef's recipe and the person's deleted one call for the list's things too, and the page leaves them out.
    await recipe(other.id, "Someone else's lemonade", ["lemon"]);
    await recipe(owner.id, "Deleted lemon bars", ["lemon"], new Date());

    const list = await db.shoppingList.create({ data: { authorId: owner.id } });
    const item = (name: string, sortIndex: number, checked: boolean) =>
      db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: refs[name]!.id, sortIndex, checked } });
    const lemon = await item("lemon", 0, true);
    const jasmine = await item("jasmine rice", 1, false);
    await item("parchment paper", 2, false);

    const { token } = await createApiCredential(db, owner.id, "List reader", { scopes: ["shopping_list:read"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const answer = JSON.parse(await callSpoonjoyMcpTool("get_shopping_list", {}, context)) as ListAnswer;

    // Most items first, then by title, as the page lists them.
    expect(answer.shoppingList.forRecipes).toEqual([
      { id: rice.id, title: "Lemon Herb Rice", itemIds: [lemon.id, jasmine.id], toBuyItemIds: [jasmine.id] },
      { id: pesto.id, title: "Basil Pesto", itemIds: [lemon.id], toBuyItemIds: [] },
    ]);
  });
});
