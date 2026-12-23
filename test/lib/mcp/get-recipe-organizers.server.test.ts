// get_recipe and a recipe's tags, categories and tools: the cook who files a recipe reads them as its Organize page
// shows them (recipes.$id.organize.tsx), each with the page that lists its recipes. Only that cook files a recipe, so
// anyone else reads none.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface RecipeAnswer {
  recipe: { id: string; organizers?: unknown } | null;
}

describe("get_recipe and a recipe's tags, categories and tools", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function reader(userId: string) {
    const { token } = await createApiCredential(db, userId, "Recipe reader", { scopes: ["recipes:read"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    return async (id: string) => JSON.parse(await callSpoonjoyMcpTool("get_recipe", { id }, context)) as RecipeAnswer;
  }

  it("gives the recipe's own cook its tags, categories and tools, by name, with their pages", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    const rice = await db.recipe.create({ data: { title: "Lemon Herb Rice", chefId: cook.id } });
    const organizers = await Promise.all([
      db.organizer.create({ data: { ownerId: cook.id, kind: "tag", name: "Weeknight", slug: "weeknight" } }),
      db.organizer.create({ data: { ownerId: cook.id, kind: "tag", name: "Quick", slug: "quick" } }),
      db.organizer.create({ data: { ownerId: cook.id, kind: "category", name: "Sides", slug: "sides" } }),
      db.organizer.create({ data: { ownerId: cook.id, kind: "tool", name: "Rice cooker", slug: "rice-cooker" } }),
    ]);
    // A tag the cook has but hasn't put on this recipe.
    await db.organizer.create({ data: { ownerId: cook.id, kind: "tag", name: "Holidays", slug: "holidays" } });
    for (const organizer of organizers) {
      await db.recipeOrganizer.create({ data: { recipeId: rice.id, organizerId: organizer.id } });
    }

    const answer = await (await reader(cook.id))(rice.id);

    expect(answer.recipe?.organizers).toEqual({
      tags: [
        { name: "Quick", href: "/tags/quick" },
        { name: "Weeknight", href: "/tags/weeknight" },
      ],
      categories: [{ name: "Sides", href: "/categories/sides" }],
      tools: [{ name: "Rice cooker", href: "/tools/rice-cooker" }],
    });
  });

  it("gives empty lists for the cook's recipe with none, and none to another reader", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    const friend = await db.user.create({ data: createTestUser() });
    const toast = await db.recipe.create({ data: { title: "Plain Toast", chefId: cook.id } });
    const soup = await db.recipe.create({ data: { title: "Tomato Soup", chefId: cook.id } });
    const quick = await db.organizer.create({ data: { ownerId: cook.id, kind: "tag", name: "Quick", slug: "quick" } });
    await db.recipeOrganizer.create({ data: { recipeId: soup.id, organizerId: quick.id } });

    expect((await (await reader(cook.id))(toast.id)).recipe?.organizers).toEqual({ tags: [], categories: [], tools: [] });
    const friendAnswer = await (await reader(friend.id))(soup.id);
    expect(friendAnswer.recipe?.id).toBe(soup.id);
    expect(friendAnswer.recipe?.organizers).toBeNull();
  });

  it("gives none to a signed-out reader of a public recipe", async () => {
    const cook = await db.user.create({ data: createTestUser() });
    const soup = await db.recipe.create({ data: { title: "Tomato Soup", chefId: cook.id } });
    const context = { db, principal: null, env: {} } as unknown as SpoonjoyMcpContext;
    const answer = JSON.parse(await callSpoonjoyMcpTool("get_recipe", { id: soup.id }, context)) as RecipeAnswer;
    expect(answer.recipe?.id).toBe(soup.id);
    expect(answer.recipe?.organizers).toBeNull();
  });
});
