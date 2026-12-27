// @vitest-environment node
// A cook's tags, categories and tools by tool: list them, set a recipe's, and find recipes by them.
import type { PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renameNamedOrganizer } from "~/domains/kitchen/adapters/organizer-tools.server";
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

  it("renames one everywhere it is used, and says when the name is taken, too long or not one they have", async () => {
    const { call, recipe } = await signedIn();
    const rice = await recipe("Lemon rice", "2026-01-01");
    await call("organize_recipe", { recipeId: rice.id, tags: ["Weeknights", "Quick"] });
    const rename = (args: Record<string, unknown>) => call("rename_recipe_organizer", { kind: "tag", name: "weeknights", newName: "School  nights", ...args });
    const organizer = { kind: "tag", name: "School nights", recipeCount: 1, href: "/tags/school-nights" };
    expect(await rename({})).toEqual({ renamed: true, organizer });
    // Sent again after a lost answer, it finds the work done, and says it changed nothing in case the name was mistyped.
    expect(await rename({})).toEqual({ renamed: false, message: 'There is no tag named "weeknights". Use one of: Quick, School nights.', organizer });
    expect((await call("list_recipe_organizers")).tags.map(({ name }) => name).sort()).toEqual(["Quick", "School nights"]);

    await expect(rename({ name: "School nights", newName: "quick" })).rejects.toThrow("There is already a tag named that. Use merge_recipe_organizers to make the two one.");
    await expect(rename({ name: "Quick", newName: "x".repeat(61) })).rejects.toThrow("Give the tag a name of 1 to 60 characters.");
    await expect(rename({ name: "Quick", newName: "free porn here" })).rejects.toMatchObject({ status: 400 });
    await expect(rename({ name: "Fast", newName: "Speedy" })).rejects.toThrow('There is no tag named "Fast". Use one of: Quick, School nights.');
    await expect(rename({ kind: "colour" })).rejects.toMatchObject({ status: 400 });
    await expect((await signedIn()).call("rename_recipe_organizer", { kind: "tag", name: "Quick", newName: "Mine" })).rejects.toThrow("The person has no tag yet.");
  });

  describe("when another change lands just before a rename is written", () => {
    /** The database, with `change` run once, just before (or after) the first rename is written. */
    const interrupted = (change: () => Promise<unknown>, when: "before" | "after" = "before") => {
      let ran = false;
      return db.$extends({
        query: {
          organizer: {
            async $allOperations({ operation, args, query }) {
              if (ran || !operation.startsWith("update")) return query(args);
              ran = true;
              if (when === "before") await change();
              const result = await query(args);
              if (when === "after") await change();
              return result;
            },
          },
        },
      }) as unknown as PrismaClient;
    };
    const kitchen = async (...tags: string[]) => {
      const { user, call, recipe } = await signedIn();
      await call("organize_recipe", { recipeId: (await recipe("Lemon rice", "2026-01-01")).id, tags });
      const names = async () => (await call("list_recipe_organizers")).tags.map(({ name }) => name).sort();
      return { ownerId: user.id, names, rename: (name: string, newName: string) => call("rename_recipe_organizer", { kind: "tag", name, newName }) };
    };

    it("leaves the other agent's new name, and says which names there are now", async () => {
      const { ownerId, names, rename } = await kitchen("Quick", "Cosy");
      const racing = interrupted(() => rename("Quick", "Fast"));
      const answer = await renameNamedOrganizer(racing, ownerId, { kind: "tag", name: "Quick", newName: "Speedy" });
      expect(answer).toMatchObject({ ok: false, status: 400, message: expect.stringContaining('There is no tag named "Quick". Use one of: ') });
      expect(answer).toMatchObject({ message: expect.stringContaining("Fast") });
      expect(await names()).toEqual(["Cosy", "Fast"]);
    });

    it("says the name is taken when another one just got it", async () => {
      const { ownerId, names, rename } = await kitchen("Quick", "Cosy");
      const racing = interrupted(() => rename("Cosy", "Speedy"));
      expect(await renameNamedOrganizer(racing, ownerId, { kind: "tag", name: "Quick", newName: "Speedy" })).toEqual({
        ok: false, status: 400, message: "There is already a tag named that. Use merge_recipe_organizers to make the two one.",
      });
      expect(await names()).toEqual(["Quick", "Speedy"]);
    });

    it("counts it as done when both asked for the same name, and refuses when it was deleted", async () => {
      const { ownerId, names, rename } = await kitchen("Quick", "Cosy");
      const same = interrupted(() => rename("Quick", "Speedy"));
      const organizer = { kind: "tag", name: "Speedy", recipeCount: 1, href: "/tags/speedy" };
      expect(await renameNamedOrganizer(same, ownerId, { kind: "tag", name: "Quick", newName: "Speedy" })).toMatchObject({ ok: true, organizer });
      const gone = interrupted(() => db.organizer.deleteMany({ where: { ownerId, name: "Speedy" } }));
      expect(await renameNamedOrganizer(gone, ownerId, { kind: "tag", name: "Speedy", newName: "Fast" })).toMatchObject({
        ok: false, message: 'There is no tag named "Speedy". Use one of: Cosy.',
      });
      expect(await names()).toEqual(["Cosy"]);
    });

    it("answers what it did when the tag is renamed again straight after, on no recipe", async () => {
      const { ownerId } = await kitchen("Quick");
      await db.recipeOrganizer.deleteMany();
      const after = interrupted(() => db.organizer.updateMany({ where: { ownerId }, data: { name: "Later", slug: "later" } }), "after");
      expect(await renameNamedOrganizer(after, ownerId, { kind: "tag", name: "Quick", newName: "Speedy" })).toEqual({
        ok: true, renamed: true, organizer: { kind: "tag", name: "Speedy", recipeCount: 0, href: "/tags/speedy" },
      });
    });
  });

  it("merges one into another of its kind, with its recipes and smart cookbooks", async () => {
    const { call, recipe } = await signedIn();
    const rice = await recipe("Lemon rice", "2026-01-01");
    const soup = await recipe("Bean soup", "2026-01-02");
    await call("organize_recipe", { recipeId: rice.id, tags: ["Weeknight"], tools: ["Dutch oven"] });
    await call("organize_recipe", { recipeId: soup.id, tags: ["Weeknights"] });
    await call("create_smart_cookbook", { title: "Midweek", with: [{ kind: "tag", name: "Weeknights" }] });
    const merge = (args: Record<string, unknown> = {}) => call("merge_recipe_organizers", { kind: "tag", name: "Weeknights", into: "Weeknight", ...args });
    const organizer = { kind: "tag", name: "Weeknight", recipeCount: 2, href: "/tags/weeknight" };
    expect(await merge()).toEqual({ merged: true, organizer });
    expect(await merge()).toEqual({ merged: false, message: 'There is no tag named "Weeknights". Use one of: Weeknight.', organizer });
    expect(await db.smartCookbookRule.findMany({ select: { organizerId: true } })).toEqual([
      { organizerId: (await db.organizer.findFirstOrThrow({ where: { name: "Weeknight" } })).id },
    ]);

    await expect(merge({ name: "weeknight" })).rejects.toThrow("Those are the same tag. Give two different ones.");
    // Only one of the same kind will do.
    await expect(merge({ name: "Weeknight", into: "Dutch oven" })).rejects.toThrow('There is no tag named "Dutch oven".');
  });

  it("deletes one, keeps its recipes, and names the smart cookbooks that used it", async () => {
    const { call, recipe } = await signedIn();
    const other = await signedIn();
    for (const { call: theirs, recipe: make } of [{ call, recipe }, other]) {
      await theirs("organize_recipe", { recipeId: (await make("Lemon rice", "2026-01-01")).id, tags: ["Quick", "Weeknight"] });
    }
    const quick = { kind: "tag", name: "Quick" };
    await call("create_smart_cookbook", { title: "Fast food", with: [quick] });
    await call("create_smart_cookbook", { title: "Slow food", with: [{ kind: "tag", name: "Weeknight" }], without: [quick] });
    await call("create_smart_cookbook", { title: "Midweek", with: [{ kind: "tag", name: "Weeknight" }] });
    const deleted = await call("delete_recipe_organizer", quick) as unknown as { smartCookbooks: { title: string }[] };
    expect(deleted).toMatchObject({ deleted: true, organizer: quick });
    expect(deleted.smartCookbooks.sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { id: expect.any(String), title: "Fast food", nowEmpty: true },
      { id: expect.any(String), title: "Slow food", nowEmpty: false },
    ]);
    expect(await call("delete_recipe_organizer", quick)).toEqual({ deleted: false, message: 'There is no tag named "Quick". Use one of: Weeknight.' });
    expect((await call("list_recipe_organizers")).tags).toEqual([{ name: "Weeknight", recipeCount: 1, href: "/tags/weeknight" }]);
    expect(await db.recipe.count({ where: { deletedAt: null } })).toBe(2);
    expect((await other.call("list_recipe_organizers")).tags).toHaveLength(2);
    await expect(call("delete_recipe_organizer", { kind: "colour", name: "Red" })).rejects.toMatchObject({ status: 400 });
  });
});
