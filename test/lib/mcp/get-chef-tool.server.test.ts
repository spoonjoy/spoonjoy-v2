// get_chef: an agent sees a chef's kitchen as the chef's page shows it to the person (users.$identifier.tsx): who they
// are, their newest recipes and their cookbooks, and how many fellow chefs and kitchen visitors they have, less what the
// person blocked or reported.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { callSpoonjoyApiOperation } from "~/lib/spoonjoy-api.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface ChefAnswer {
  chef: {
    id: string;
    username: string;
    joinedAt: string;
    href: string;
    recipeCount: number;
    fellowChefsCount: number;
    kitchenVisitorsCount: number;
    recipes: Array<{ id: string; title: string; href: string }>;
    cookbooks: Array<{ id: string; title: string; recipeCount: number; href: string }>;
    fellowChefs?: ChefNetwork;
    kitchenVisitors?: ChefNetwork;
  } | null;
}

interface ChefNetwork {
  href: string;
  total: number;
  hasMore: boolean;
  chefs: Array<{ username: string; href: string; interactionCounts: Record<string, number>; latestInteractionAt: string }>;
}

const at = (minute: number) => new Date(Date.UTC(2026, 8, 1, 12, minute));

async function signedIn(userId: string): Promise<SpoonjoyMcpContext> {
  const db = await getLocalDb();
  const { token } = await createApiCredential(db, userId, "Chef reader", { scopes: ["recipes:read"] });
  return { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
}

async function getChef(args: Record<string, unknown>, context: SpoonjoyMcpContext): Promise<ChefAnswer> {
  return JSON.parse(await callSpoonjoyMcpTool("get_chef", args, context)) as ChefAnswer;
}

describe("get_chef", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  async function kitchen() {
    const chef = await db.user.create({ data: createTestUser() });
    const reader = await db.user.create({ data: createTestUser() });
    const recipes = [];
    for (const [minute, title] of [[1, "Barley Bake"], [2, "Orzo"], [3, "Plum Tart"]] as const) {
      recipes.push(await db.recipe.create({ data: { title, chefId: chef.id, createdAt: at(minute), updatedAt: at(minute) } }));
    }
    await db.recipe.create({ data: { title: "Secret Stew", chefId: chef.id, visibility: "private", createdAt: at(4), updatedAt: at(4) } });
    const book = await db.cookbook.create({ data: { title: "Weeknights", authorId: chef.id } });
    for (const recipe of recipes) {
      await db.recipeInCookbook.create({ data: { cookbookId: book.id, recipeId: recipe.id, addedById: chef.id } });
    }
    // The reader saves the chef's Orzo (a kitchen visitor), and the chef cooks the reader's recipe (a fellow chef).
    const readersBook = await db.cookbook.create({ data: { title: "Saved", authorId: reader.id } });
    await db.recipeInCookbook.create({ data: { cookbookId: readersBook.id, recipeId: recipes[1]!.id, addedById: reader.id } });
    const readersRecipe = await db.recipe.create({ data: { title: "Reader's Rice", chefId: reader.id } });
    await db.recipeSpoon.create({ data: { recipeId: readersRecipe.id, chefId: chef.id, cookedAt: at(5) } });
    return { chef, reader, recipes, book };
  }

  it("lists get_chef as a read-only tool that needs recipes:read", () => {
    const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === "get_chef");
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.requiredScopes).toEqual(["recipes:read"]);
  });

  it("answers what the chef's page shows the person, found by username or id", async () => {
    const { chef, reader, recipes, book } = await kitchen();
    const context = await signedIn(reader.id);

    for (const chefIdOrUsername of [chef.username, chef.id]) {
      const { chef: answer } = await getChef({ chefIdOrUsername, limit: 2 }, context);
      expect(answer).toMatchObject({
        id: chef.id,
        username: chef.username,
        joinedAt: chef.createdAt.toISOString(),
        href: `/users/${chef.username}`,
        recipeCount: 3,
        fellowChefsCount: 1,
        kitchenVisitorsCount: 1,
      });
      // Newest first, private recipes left out, up to the limit.
      expect(answer!.recipes.map((recipe) => recipe.title)).toEqual(["Plum Tart", "Orzo"]);
      expect(answer!.recipes[0]).toMatchObject({ id: recipes[2]!.id, href: `/recipes/${recipes[2]!.id}` });
      expect(answer!.cookbooks).toEqual([{ id: book.id, title: "Weeknights", recipeCount: 3, href: `/cookbooks/${book.id}` }]);
    }
  });

  it("lists the chef's fellow chefs and kitchen visitors, as the pages their counts open do", async () => {
    const { chef, reader } = await kitchen();
    const viewer = await db.user.create({ data: createTestUser() });
    const { chef: answer } = await getChef({ chefIdOrUsername: chef.username }, await signedIn(viewer.id));
    const readerRow = { username: reader.username, href: `/users/${reader.username}` };

    // The chef cooked the reader's rice: the reader is a fellow chef.
    expect(answer!.fellowChefs).toEqual({
      href: `/users/${chef.username}/fellow-chefs`,
      total: 1,
      hasMore: false,
      chefs: [expect.objectContaining({ ...readerRow, interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 0 }, latestInteractionAt: at(5).toISOString() })],
    });
    // The reader saved the chef's Orzo: the reader is a kitchen visitor.
    expect(answer!.kitchenVisitors).toEqual({
      href: `/users/${chef.username}/kitchen-visitors`,
      total: 1,
      hasMore: false,
      chefs: [expect.objectContaining({ ...readerRow, interactionCounts: { spoons: 0, forks: 0, cookbookSaves: 1 } })],
    });

    // A chef the person blocked is left out of both lists, as the pages leave them out.
    await db.chefBlock.create({ data: { blockerId: viewer.id, blockedId: reader.id } });
    const { chef: blocked } = await getChef({ chefIdOrUsername: chef.username }, await signedIn(viewer.id));
    expect(blocked!.fellowChefs!.chefs).toEqual([]);
    expect(blocked!.kitchenVisitors!.chefs).toEqual([]);
  });

  it("answers chef: null for a chef that does not exist or that the person blocked", async () => {
    const { chef, reader } = await kitchen();
    const context = await signedIn(reader.id);
    expect(await getChef({ chefIdOrUsername: "nobody_cooks_here" }, context)).toEqual({ chef: null });

    await db.chefBlock.create({ data: { blockerId: reader.id, blockedId: chef.id } });
    expect(await getChef({ chefIdOrUsername: chef.username }, context)).toEqual({ chef: null });
  });

  it("leaves out a recipe and a cookbook the person reported", async () => {
    const { chef, reader, recipes, book } = await kitchen();
    const report = (targetType: string, targetId: string) =>
      db.contentReport.create({ data: { reporterId: reader.id, targetType, targetId, targetChefId: chef.id, reason: "spam" } });
    await report("recipe", recipes[2]!.id);
    await report("cookbook", book.id);

    const { chef: answer } = await getChef({ chefIdOrUsername: chef.username }, await signedIn(reader.id));
    expect(answer!.recipes.map((recipe) => recipe.title)).toEqual(["Orzo", "Barley Bake"]);
    expect(answer!.cookbooks).toEqual([]);
  });

  it("reads a chef's public page for someone signed out", async () => {
    const { chef } = await kitchen();
    const answer = await callSpoonjoyApiOperation("get_chef", { chefIdOrUsername: chef.username }, { db, principal: null, env: null }) as ChefAnswer;
    expect(answer.chef?.recipes.map((recipe) => recipe.title)).toEqual(["Plum Tart", "Orzo", "Barley Bake"]);
  });
});
