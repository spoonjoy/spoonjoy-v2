// @vitest-environment node
// A cook's tags, categories and tools by tool: list them, set a recipe's, and find recipes by them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

type Named = { name: string; href: string; recipeCount?: number };
type Answer = {
  recipeId: string;
  url: string;
  organizers: { tags: Named[]; categories: Named[]; tools: Named[] };
  tags: Named[];
  recipes: { title: string }[];
  hasMore: boolean;
};

async function signedIn() {
  const user = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, user.id, "Organizer", { scopes: ["recipes:read", "kitchen:write"] });
  const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
  const recipe = (title: string, updatedAt: string) => db.recipe.create({ data: { title, chefId: user.id, updatedAt: new Date(updatedAt) } });
  return { user, call, recipe };
}

const titles = (answer: Answer) => answer.recipes.map((recipe) => recipe.title);

describe("tags, categories and tools by tool", () => {
  beforeEach(cleanupDatabase);
  afterEach(cleanupDatabase);

  it("sets the kinds it is given on a recipe, reusing the names the person has, and lists them with counts", async () => {
    const { call, recipe } = await signedIn();
    const rice = await recipe("Lemon rice", "2026-01-01");
    const soup = await recipe("Bean soup", "2026-01-02");
    const set = await call("organize_recipe", { recipeId: rice.id, tags: ["Quick", "Weeknight"], categories: ["Dinner"] });
    expect(set.url).toContain(`/recipes/${rice.id}`);
    expect(set.organizers).toEqual({
      tags: [{ name: "Quick", href: "/tags/quick" }, { name: "Weeknight", href: "/tags/weeknight" }],
      categories: [{ name: "Dinner", href: "/categories/dinner" }],
      tools: [],
    });
    expect((await call("organize_recipe", { recipeId: soup.id, tags: ["quick"], tools: ["Dutch oven"] })).organizers.tags).toEqual([{ name: "Quick", href: "/tags/quick" }]);
    // A blank name is refused and takes nothing off.
    for (const name of ["", "  "]) {
      await expect(call("organize_recipe", { recipeId: rice.id, categories: ["Lunch"], tags: ["Quick", name] })).rejects.toMatchObject({ message: expect.stringContaining("A name in tags is blank. Nothing changed."), status: 400 });
    }
    // A kind left out stays; an empty list clears it.
    expect((await call("organize_recipe", { recipeId: rice.id, tags: [] })).organizers).toMatchObject({ tags: [], categories: [{ name: "Dinner" }] });
    expect(await call("list_recipe_organizers")).toEqual({
      tags: [{ name: "Quick", recipeCount: 1, href: "/tags/quick" }, { name: "Weeknight", recipeCount: 0, href: "/tags/weeknight" }],
      categories: [{ name: "Dinner", recipeCount: 1, href: "/categories/dinner" }],
      tools: [{ name: "Dutch oven", recipeCount: 1, href: "/tools/dutch-oven" }],
    });
  });

  it("refuses what the Organize page refuses, and someone else's recipe", async () => {
    const { call, recipe } = await signedIn();
    const rice = await recipe("Lemon rice", "2026-01-01");
    const set = (args: Record<string, unknown>) => call("organize_recipe", { recipeId: rice.id, ...args });
    await expect(set({})).rejects.toThrow("Give tags, categories or tools to set");
    await expect(set({ tags: "Quick" })).rejects.toThrow("tags must be a list of names");
    await expect(set({ categories: [1] })).rejects.toThrow("categories must be a list of names");
    await expect(set({ tools: ["x".repeat(61)] })).rejects.toThrow("Keep each tool to 60 characters or fewer.");
    await expect(set({ tags: ["free porn here"] })).rejects.toMatchObject({ status: 400 });
    await expect((await signedIn()).call("organize_recipe", { recipeId: rice.id, tags: ["Quick"] })).rejects.toThrow("Recipe not found");
    expect(await db.organizer.count()).toBe(0);
  });

  it("finds the person's own recipes with and without them, newest change first", async () => {
    const { user, call, recipe } = await signedIn();
    const other = await signedIn();
    const theirs = await other.recipe("Their quick toast", "2026-01-09");
    await other.call("organize_recipe", { recipeId: theirs.id, tags: ["Quick"] });
    for (const [title, day, tags, categories] of [
      ["Lemon rice", "01", ["Quick"], []],
      ["Quick cake", "02", ["Quick"], ["Dessert"]],
      ["Bean soup", "03", ["Quick"], []],
      ["Slow stew", "04", [], []],
    ] as const) {
      const { id } = await recipe(title, `2026-01-${day}`);
      await call("organize_recipe", { recipeId: id, tags, categories });
    }
    const quick = [{ kind: "tag", name: "quick" }];
    const search = (args: Record<string, unknown>) => call("search_recipes", args);
    expect(titles(await search({ with: quick, without: [{ kind: "category", name: "Dessert" }] }))).toEqual(["Bean soup", "Lemon rice"]);
    expect(titles(await search({ without: quick }))).toEqual(["Slow stew"]);
    expect(titles(await search({ with: quick, query: "lemon" }))).toEqual(["Lemon rice"]);
    expect(await search({ with: quick, limit: 1 })).toMatchObject({ hasMore: true, recipes: [{ title: "Bean soup" }] });
    expect(titles(await search({ with: quick, chefUsername: user.username }))).toHaveLength(3);
    expect(await search({ with: quick, chefUsername: other.user.username })).toEqual({ recipes: [], hasMore: false });
    // Nothing matches, and the hint about matching every word isn't about this search.
    expect(await search({ with: quick, query: "no such dish" })).toEqual({ recipes: [], hasMore: false });

    await expect(search({ with: [{ kind: "tag", name: "Fast" }] })).rejects.toThrow('There is no tag named "Fast". Use one of: Quick.');
    await expect(search({ with: Array.from({ length: 11 }, () => quick[0]) })).rejects.toThrow("Give up to 10 in with and in without");
    await expect(search({ without: Array.from({ length: 11 }, () => quick[0]) })).rejects.toThrow("Give up to 10 in with and in without");
    await expect(callSpoonjoyMcpTool("search_recipes", { with: quick }, { db, env: {} } as SpoonjoyMcpContext)).rejects.toMatchObject({ status: 401 });
  });
});
