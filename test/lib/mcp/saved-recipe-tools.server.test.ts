// @vitest-environment node
// A person's Saved by tool: keep a recipe without a cookbook, list what is kept, and take it out.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

type Answer = { saved: boolean; url: string; recipes: { title: string; chef: string; cookbooks: string[]; url: string }[]; hasMore: boolean };

async function signedIn() {
  const user = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, user.id, "Saved", { scopes: ["kitchen:read", "kitchen:write"] });
  const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
  return { user, call };
}

describe("a person's Saved by tool", () => {
  beforeEach(cleanupDatabase);
  afterEach(cleanupDatabase);

  it("keeps a recipe, lists it for that person only, and takes it out", async () => {
    const [me, friend] = [await signedIn(), await signedIn()];
    const recipe = (title: string, visibility = "public") => db.recipe.create({ data: { title, chefId: friend.user.id, visibility } });
    const soup = await recipe("Bean soup");
    const rice = await recipe("Lemon rice");
    const secret = await recipe("Secret stew", "private");

    expect(await me.call("save_recipe", { recipeId: soup.id })).toEqual({ recipeId: soup.id, saved: true, url: expect.stringContaining(`/recipes/${soup.id}`) });
    await me.call("save_recipe", { recipeId: rice.id, saved: true });
    const book = await db.cookbook.create({ data: { title: "Weeknights", authorId: me.user.id } });
    await db.recipeInCookbook.create({ data: { cookbookId: book.id, recipeId: rice.id, addedById: me.user.id } });
    for (const recipeId of [secret.id, "no-such-recipe"]) await expect(me.call("save_recipe", { recipeId })).rejects.toThrow("Recipe not found");

    const listed = await me.call("list_saved_recipes");
    expect(listed.hasMore).toBe(false);
    expect(Object.fromEntries(listed.recipes.map(({ title, chef, cookbooks }) => [title, { chef, cookbooks }]))).toEqual({
      "Lemon rice": { chef: friend.user.username, cookbooks: ["Weeknights"] },
      "Bean soup": { chef: friend.user.username, cookbooks: [] },
    });
    expect(await me.call("list_saved_recipes", { limit: 1 })).toMatchObject({ recipes: [expect.anything()], hasMore: true });
    expect((await me.call("list_saved_recipes", { query: "weeknight" })).recipes.map((found) => found.title)).toEqual(["Lemon rice"]);
    expect((await friend.call("list_saved_recipes")).recipes).toEqual([]);
    expect(await db.notificationEvent.count()).toBe(0);

    // Taken out of Saved, it stays in its cookbook.
    expect(await me.call("save_recipe", { recipeId: rice.id, saved: false })).toMatchObject({ saved: false });
    await me.call("save_recipe", { recipeId: soup.id, saved: false });
    expect((await me.call("list_saved_recipes")).recipes.map((found) => found.title)).toEqual(["Lemon rice"]);

    // A chef they block leaves the list, as they leave the Saved page.
    await db.chefBlock.create({ data: { blockerId: me.user.id, blockedId: friend.user.id } });
    expect(await me.call("list_saved_recipes")).toEqual({ recipes: [], hasMore: false });
  });

  it("lists nothing for an owner Spoonjoy doesn't know yet", async () => {
    const context = { db, defaultOwnerEmail: "nobody-yet@example.com" } as SpoonjoyMcpContext;
    expect(JSON.parse(await callSpoonjoyMcpTool("list_saved_recipes", {}, context))).toEqual({ recipes: [], hasMore: false });
  });
});
