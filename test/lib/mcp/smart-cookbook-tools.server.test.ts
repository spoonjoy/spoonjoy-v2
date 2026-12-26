// @vitest-environment node
// Making and changing smart cookbooks by tool: the web form's rules, with tags, categories and tools given by name.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { sqliteD1 } from "../../helpers/sqlite-d1";
import { createTestUser } from "../../utils";

type SmartCookbook = { id: string; title: string; href: string; rules: { side: string; name?: string; kind?: string; href?: string; gone?: true }[] };
type Answer = { created?: boolean; deleted?: boolean; cookbook?: unknown; smartCookbook: SmartCookbook };

async function signedIn(scopes = ["kitchen:write"], env: object = {}) {
  const user = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, user.id, "Cookbooks", { scopes });
  const context = { db, principal: await authenticateApiToken(db, token), env } as SpoonjoyMcpContext;
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
  const organizer = (kind: string, name: string) =>
    db.organizer.create({ data: { ownerId: user.id, kind, name, slug: name.toLowerCase().replaceAll(" ", "-") } });
  return { userId: user.id, call, organizer };
}

const quick = { side: "with", name: "Quick", kind: "Tag", href: "/tags/quick" };
const dessert = { side: "without", name: "Dessert", kind: "Category", href: "/categories/dessert" };
const oven = { side: "with", name: "Dutch oven", kind: "Tool", href: "/tools/dutch-oven" };

async function withOrganizers(env?: object) {
  const cook = await signedIn(undefined, env);
  await cook.organizer("tag", "Quick");
  await cook.organizer("category", "Dessert");
  await cook.organizer("tool", "Dutch oven");
  return cook;
}

describe("smart cookbook tools", () => {
  beforeEach(cleanupDatabase);

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  it("makes one from names, and answers the same one when asked again", async () => {
    const { call } = await withOrganizers();
    const asked = { title: "Weeknights", with: [{ kind: "tag", name: "quick" }], without: [{ kind: "category", name: " Dessert " }] };
    const made = await call("create_smart_cookbook", asked);
    expect(made).toEqual({
      created: true,
      smartCookbook: { id: made.smartCookbook.id, title: "Weeknights", href: `/cookbooks/smart/${made.smartCookbook.id}`, rules: [quick, dessert] },
    });
    expect(await call("create_smart_cookbook", asked)).toEqual({ ...made, created: false });
    await expect(call("create_smart_cookbook", { title: "Weeknights", with: asked.with })).rejects.toMatchObject({ message: "You already have a smart cookbook with this title.", status: 409 });
    expect(await db.smartCookbook.count()).toBe(1);

    // The one with that title went between the refusal and the look for it.
    vi.spyOn(db.smartCookbook, "findMany").mockResolvedValueOnce([]);
    await expect(call("create_smart_cookbook", asked)).rejects.toMatchObject({ status: 409 });
  });

  it("says what is wrong with a rule, with the names the person has", async () => {
    const { call, organizer } = await withOrganizers();
    const make = (rules: Record<string, unknown>) => call("create_smart_cookbook", { title: "Weeknights", ...rules });
    await expect(make({ with: [{ kind: "tag", name: "Fast" }] })).rejects.toMatchObject({ message: 'There is no tag named "Fast". Use one of: Quick.', status: 400 });
    await expect(make({ with: "Quick" })).rejects.toThrow("with must be a list, each item with a kind and a name");
    for (const item of [null, { name: "Quick" }, { kind: "tag" }, { kind: "tag", name: " " }]) {
      await expect(make({ without: [item] })).rejects.toThrow("Each item in without needs a kind (tag, category, tool) and a name");
    }
    await expect(make({})).rejects.toThrow("Pick at least one tag, category or tool");
    await expect(make({ with: [{ kind: "tag", name: "Quick" }], without: [{ kind: "tag", name: "Quick" }] })).rejects.toThrow("can't be both in and out");
    await expect(call("create_smart_cookbook", { title: "free porn here", with: [{ kind: "tag", name: "Quick" }] })).rejects.toThrow();
    for (let n = 0; n < 40; n += 1) await organizer("tag", `Tag ${n}`);
    await expect(make({ with: [{ kind: "tag", name: "Fast" }] })).rejects.toThrow(", and more.");
    expect(await db.smartCookbook.count()).toBe(0);

    const bare = await signedIn();
    await expect(bare.call("create_smart_cookbook", { title: "Tools", with: [{ kind: "tool", name: "Wok" }] })).rejects.toThrow('There is no tool named "Wok". The person has no tool yet.');
  });

  it("changes the side it is given and keeps the other, by id or title", async () => {
    const { call } = await withOrganizers();
    const { smartCookbook } = await call("create_smart_cookbook", { title: "Weeknights", with: [{ kind: "tag", name: "Quick" }], without: [{ kind: "category", name: "Dessert" }] });
    const swapped = await call("set_smart_cookbook_rules", { cookbookId: smartCookbook.id, with: [{ kind: "tool", name: "Dutch oven" }] });
    expect(swapped.smartCookbook.rules).toEqual([dessert, oven]);
    const cleared = await call("set_smart_cookbook_rules", { title: "Weeknights", without: [] });
    expect(cleared.smartCookbook.rules).toEqual([oven]);
    expect(await db.smartCookbookRule.count()).toBe(1);

    const change = (args: Record<string, unknown>) => call("set_smart_cookbook_rules", args);
    await expect(change({ title: "Weeknights", with: [] })).rejects.toThrow("Pick at least one tag, category or tool");
    await expect(change({ title: "Weeknights", with: [{ kind: "tag", name: "Fast" }] })).rejects.toThrow('There is no tag named "Fast"');
    await expect(change({ title: "Sundays", with: [] })).rejects.toThrow("Cookbook not found");
    await expect(change({ with: [] })).rejects.toThrow("cookbookId or title is required");
    expect(await db.smartCookbookRule.count()).toBe(1);
  });

  it("renames and deletes one with the tools for any cookbook, and leaves other people's alone", async () => {
    const { call } = await withOrganizers();
    const rules = { with: [{ kind: "tag", name: "Quick" }] };
    const { smartCookbook } = await call("create_smart_cookbook", { title: "Weeknites", ...rules });
    await call("create_smart_cookbook", { title: "Sundays", ...rules });
    const stranger = await signedIn();
    await expect(stranger.call("rename_cookbook", { cookbookId: smartCookbook.id, newTitle: "Mine" })).rejects.toThrow("Cookbook not found");
    await expect(stranger.call("delete_cookbook", { cookbookId: smartCookbook.id })).rejects.toThrow("Cookbook not found");

    expect(await call("rename_cookbook", { title: "Weeknites", newTitle: "Weeknights" })).toEqual({
      cookbook: null,
      smartCookbook: { ...smartCookbook, title: "Weeknights" },
    });
    await expect(call("rename_cookbook", { title: "Weeknights", newTitle: "Sundays" })).rejects.toMatchObject({ status: 409 });
    await expect(call("rename_cookbook", { title: "Weeknights", newTitle: "x".repeat(81) })).rejects.toThrow("80 characters or fewer");
    expect(await call("delete_cookbook", { title: "Weeknights" })).toEqual({ deleted: true, cookbook: { id: smartCookbook.id, title: "Weeknights" } });
    await expect(call("delete_cookbook", { cookbookId: smartCookbook.id })).rejects.toThrow("Cookbook not found");
    expect((await db.smartCookbook.findMany()).map((cookbook) => cookbook.title)).toEqual(["Sundays"]);
  });

  it("asks for the id when an ordinary cookbook and a smart one share the title", async () => {
    const { call, userId } = await withOrganizers();
    const picked = await db.cookbook.create({ data: { title: "Weeknights", authorId: userId } });
    const { smartCookbook } = await call("create_smart_cookbook", { title: "Weeknights", with: [{ kind: "tag", name: "Quick" }] });
    for (const change of [() => call("delete_cookbook", { title: "Weeknights" }), () => call("rename_cookbook", { title: "Weeknights", newTitle: "Sundays" })]) {
      await expect(change()).rejects.toMatchObject({
        message: `Two cookbooks have the title "Weeknights": ${picked.id}, which they add recipes to, and ${smartCookbook.id}, a smart cookbook that fills itself. Nothing changed. Ask again with the cookbookId of the one you mean.`,
        status: 409,
      });
    }
    expect([await db.cookbook.count({ where: { title: "Weeknights" } }), await db.smartCookbook.count({ where: { title: "Weeknights" } })]).toEqual([1, 1]);

    expect(await call("delete_cookbook", { cookbookId: picked.id })).toMatchObject({ deleted: true, cookbook: { id: picked.id } });
    expect(await call("delete_cookbook", { title: "Weeknights" })).toMatchObject({ deleted: true, cookbook: { id: smartCookbook.id } });
  });

  it("says so when the cookbook goes while it is being changed", async () => {
    const { call, userId } = await withOrganizers();
    const { smartCookbook } = await call("create_smart_cookbook", { title: "Weeknights", with: [{ kind: "tag", name: "Quick" }] });
    const row = { id: smartCookbook.id, ownerId: userId, title: "Weeknights", rules: [] };
    const goes = () => vi.spyOn(db.smartCookbook, "findUnique").mockResolvedValueOnce(row as never).mockResolvedValueOnce(null);
    goes();
    await expect(call("set_smart_cookbook_rules", { cookbookId: smartCookbook.id, with: [{ kind: "tag", name: "Quick" }] })).rejects.toMatchObject({ message: "Cookbook not found", status: 404 });
    vi.restoreAllMocks();
    goes();
    await expect(call("rename_cookbook", { cookbookId: smartCookbook.id, newTitle: "Later" })).rejects.toMatchObject({ message: "Cookbook not found", status: 404 });
  });

  it("writes to the Worker's D1 binding when there is one", async () => {
    const d1 = sqliteD1();
    try {
      const { call } = await withOrganizers({ DB: d1.binding });
      const { smartCookbook } = await call("create_smart_cookbook", { title: "Weeknights", with: [{ kind: "tag", name: "Quick" }] });
      expect(smartCookbook.rules).toEqual([quick]);
      expect(await db.smartCookbook.findUnique({ where: { id: smartCookbook.id } })).toMatchObject({ title: "Weeknights" });
    } finally {
      d1.close();
    }
  });
});
