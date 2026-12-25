// The tools an agent may call without asking (readOnlyHint) never write, so in the trusted local mode a read for an
// owner email with no account answers as an empty kitchen instead of making one, as get_cooking_now already does. On an
// invite-only server such a read answers too, instead of refusing to make an account nobody asked for.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";

const READS: Array<[string, Record<string, unknown>, Record<string, unknown> | null]> = [
  ["list_cookbooks", {}, { cookbooks: [], smartCookbooks: [] }],
  ["get_cookbook", { cookbookId: "no-such-cookbook" }, { cookbook: null }],
  ["get_shopping_list", {}, { shoppingList: null }],
  ["search_shopping_list", { query: "rice" }, { query: "rice", items: [] }],
  ["search_spoonjoy", { query: "rice" }, null],
  ["get_meal_plan", {}, { mealPlan: null }],
  ["list_recipe_organizers", {}, { tags: [], categories: [], tools: [] }],
];

describe("read tools and an owner email with no account", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  for (const [name, args, answer] of READS) {
    it(`${name} answers without making an account`, async () => {
      const context = { db, defaultOwnerEmail: "new-cook@example.test" } as SpoonjoyMcpContext;
      const result = JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Record<string, unknown>;
      if (answer) expect(result).toEqual(answer);
      await expect(db.user.count()).resolves.toBe(0);
    });
  }

  it("answers on an invite-only server instead of refusing to make the account", async () => {
    await db.user.create({ data: { email: "admin@example.test", username: "server-admin" } });
    const context = { db, defaultOwnerEmail: "new-cook@example.test", env: { SPOONJOY_SELF_HOSTED: "true" } } as SpoonjoyMcpContext;
    const result = JSON.parse(await callSpoonjoyMcpTool("list_cookbooks", {}, context)) as Record<string, unknown>;
    expect(result).toEqual({ cookbooks: [], smartCookbooks: [] });
    await expect(db.user.count()).resolves.toBe(1);
  });
});
