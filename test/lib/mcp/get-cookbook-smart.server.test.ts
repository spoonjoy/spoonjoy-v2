// get_cookbook and smart cookbooks: an agent opens a smart cookbook as its page shows it to the person
// (cookbooks.smart.$id.tsx): its rules, how many of the person's recipes match them, and the newest of those recipes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface CookbookAnswer {
  cookbook: unknown;
  smartCookbook?: {
    id: string;
    title: string;
    href: string;
    rules: unknown[];
    recipeCount: number;
    hasMoreRecipes: boolean;
    recipes: Array<{ id: string; title: string; href: string }>;
  };
}

describe("get_cookbook and smart cookbooks", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("opens a smart cookbook by id or title with the recipes its rules keep", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const other = await db.user.create({ data: createTestUser() });
    const quick = await db.organizer.create({ data: { ownerId: owner.id, kind: "tag", name: "Quick", slug: "quick" } });
    const rice = await db.recipe.create({ data: { title: "Lemon Herb Rice", chefId: owner.id } });
    await db.recipe.create({ data: { title: "Slow Stew", chefId: owner.id } });
    const theirs = await db.recipe.create({ data: { title: "Their Quick Toast", chefId: other.id } });
    await db.recipeOrganizer.create({ data: { recipeId: rice.id, organizerId: quick.id } });
    await db.recipeOrganizer.create({ data: { recipeId: theirs.id, organizerId: quick.id } });
    const weeknight = await db.smartCookbook.create({ data: { ownerId: owner.id, title: "Weeknight wins" } });
    await db.smartCookbookRule.create({ data: { cookbookId: weeknight.id, side: "with", organizerId: quick.id, position: 0 } });

    const { token } = await createApiCredential(db, owner.id, "Cookbook reader", { scopes: ["cookbooks:read"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const open = async (args: Record<string, unknown>) => JSON.parse(await callSpoonjoyMcpTool("get_cookbook", args, context)) as CookbookAnswer;

    const expected = {
      cookbook: null,
      smartCookbook: {
        id: weeknight.id,
        title: "Weeknight wins",
        href: `/cookbooks/smart/${weeknight.id}`,
        rules: [{ side: "with", name: "Quick", kind: "Tag", href: "/tags/quick" }],
        recipeCount: 1,
        hasMoreRecipes: false,
        recipes: [
          { id: rice.id, title: "Lemon Herb Rice", servings: null, coverImageUrl: null, coverProvenanceLabel: null, href: `/recipes/${rice.id}` },
        ],
      },
    };
    expect(await open({ cookbookId: weeknight.id })).toEqual(expected);
    expect(await open({ title: "Weeknight wins" })).toEqual(expected);
    expect(await open({ cookbookTitle: "Weeknight wins" })).toEqual(expected);
    // A name that is neither still reads as no cookbook.
    expect(await open({ title: "Nothing by this name" })).toEqual({ cookbook: null });

    // A rule whose tag is gone leaves nothing to match, and the page shows the cookbook empty.
    const orphaned = await db.smartCookbook.create({ data: { ownerId: owner.id, title: "Gone tag" } });
    await db.smartCookbookRule.create({ data: { cookbookId: orphaned.id, side: "with", organizerId: "gone-organizer", position: 0 } });
    expect(await open({ cookbookId: orphaned.id })).toEqual({
      cookbook: null,
      smartCookbook: {
        id: orphaned.id,
        title: "Gone tag",
        href: `/cookbooks/smart/${orphaned.id}`,
        rules: [{ side: "with", gone: true }],
        recipeCount: 0,
        hasMoreRecipes: false,
        recipes: [],
      },
    });
  });
});
