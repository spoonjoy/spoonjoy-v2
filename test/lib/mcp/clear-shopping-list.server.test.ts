// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../../helpers/sqlite-d1";
import { createTestUser } from "../../utils";

type List = { items: { id: string; name: string }[] };

describe("clear_shopping_list", () => {
  let d1: SqliteD1;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function shopper(DB: unknown) {
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Shop", { scopes: ["shopping_list:read", "shopping_list:write"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: { DB } } as unknown as SpoonjoyMcpContext;
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as { removed: number; shoppingList: List };
    for (const name of ["lemons", "salt", "rice"]) await call("add_shopping_list_item", { name });
    const [first] = (await call("get_shopping_list")).shoppingList.items;
    await call("set_shopping_list_item_checked", { itemId: first.id, checked: true });
    return { call, checked: first };
  }

  it.each([["on D1", true], ["without D1", false]])("takes off the checked items, then everything, from the caller's list alone, %s", async (_name, onD1) => {
    const mine = await shopper(onD1 ? d1.binding : undefined);
    const theirs = await shopper(onD1 ? d1.binding : undefined);

    const some = await mine.call("clear_shopping_list", { items: "checked" });
    expect(some.removed).toBe(1);
    expect(some.shoppingList.items).toHaveLength(2);
    expect(some.shoppingList.items.map((item) => item.id)).not.toContain(mine.checked.id);
    expect(await mine.call("clear_shopping_list", { items: "checked" })).toMatchObject({ removed: 0 });

    expect(await mine.call("clear_shopping_list", { items: "all" })).toMatchObject({ removed: 2, shoppingList: { items: [] } });
    expect((await mine.call("get_shopping_list")).shoppingList.items).toEqual([]);
    expect((await theirs.call("get_shopping_list")).shoppingList.items).toHaveLength(3);
  });

  it("needs to be told which items, and is marked destructive", async () => {
    const { call } = await shopper(d1.binding);
    for (const args of [{}, { items: "some" }]) await expect(call("clear_shopping_list", args)).rejects.toThrow("items");
    expect((await call("get_shopping_list")).shoppingList.items).toHaveLength(3);
    expect(listSpoonjoyMcpTools().find((tool) => tool.name === "clear_shopping_list")!.annotations.destructiveHint).toBe(true);
  });
});
