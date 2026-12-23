// get_shopping_list: an agent reads each item's aisle as the shopping list shows it to the person. The web
// (shopping-list.tsx) and the app (IngredientAisleRules) file an item under its stored category, or under the aisle its
// name falls in when it has none, which is what an item an agent added by name has.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface ListAnswer {
  shoppingList: {
    items: Array<{ name: string; categoryKey: string | null; aisle: { key: string; label: string } }>;
  };
}

describe("get_shopping_list aisles", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("files each item under the aisle the person's list shows it in", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const list = await db.shoppingList.create({ data: { authorId: owner.id } });
    const item = async (name: string, sortIndex: number, categoryKey: string | null) => {
      const ref = await db.ingredientRef.create({ data: { name } });
      await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: ref.id, sortIndex, categoryKey } });
    };
    // Added by name, as add_shopping_list_item and add_recipe_to_shopping_list store them: no category.
    await item("lemon", 0, null);
    await item("jasmine rice", 1, null);
    // A category the person chose stays.
    await item("peas", 2, "frozen");
    // A name no aisle claims.
    await item("parchment paper", 3, null);

    const { token } = await createApiCredential(db, owner.id, "List reader", { scopes: ["shopping_list:read"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const answer = JSON.parse(await callSpoonjoyMcpTool("get_shopping_list", {}, context)) as ListAnswer;

    expect(answer.shoppingList.items.map(({ name, categoryKey, aisle }) => ({ name, categoryKey, aisle }))).toEqual([
      { name: "lemon", categoryKey: null, aisle: { key: "produce", label: "Produce" } },
      { name: "jasmine rice", categoryKey: null, aisle: { key: "pantry", label: "Pantry" } },
      { name: "peas", categoryKey: "frozen", aisle: { key: "frozen", label: "Frozen" } },
      { name: "parchment paper", categoryKey: null, aisle: { key: "other", label: "Other" } },
    ]);
  });
});
