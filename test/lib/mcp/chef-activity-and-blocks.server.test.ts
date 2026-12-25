// @vitest-environment node
// What the Chefs page and Settings show a person, for their agent: activity with other chefs, and the chefs they blocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

type Chef = { id: string; username: string; href: string };
type Answer = {
  activity: { kind: string; direction: string; at: string; summary: string; chef: Chef; recipe: { id: string; title: string; href: string } }[];
  blockedChefs: (Chef & { blockedAt: string })[];
  blocked: Chef;
};

describe("chef activity and blocks", () => {
  beforeEach(cleanupDatabase);
  afterEach(cleanupDatabase);

  async function chef(scopes = ["kitchen:read", "account:read", "account:write"]) {
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Chefs", { scopes });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Answer;
    return { user, call };
  }

  it("shows each chef their own side of a cook, newest first, and drops a chef they blocked", async () => {
    const [ann, ben, cal] = [await chef(), await chef(), await chef()];
    const recipe = await db.recipe.create({ data: { title: "Lemon rice", chefId: ann.user.id } });
    await db.recipeSpoon.create({ data: { recipeId: recipe.id, chefId: ben.user.id, cookedAt: new Date("2026-12-01T12:00:00Z") } });
    await db.recipeSpoon.create({ data: { recipeId: recipe.id, chefId: cal.user.id, cookedAt: new Date("2026-12-02T12:00:00Z") } });

    const { activity } = await ann.call("get_chef_activity");
    expect(activity.map((row) => row.chef.username)).toEqual([cal.user.username, ben.user.username]);
    expect(activity[1]).toEqual({
      kind: "spooned",
      direction: "inbound",
      at: "2026-12-01T12:00:00.000Z",
      summary: `${ben.user.username} cooked your Lemon rice.`,
      chef: { id: ben.user.id, username: ben.user.username, href: `/users/${ben.user.username}` },
      recipe: { id: recipe.id, title: "Lemon rice", href: `/recipes/${recipe.id}` },
    });
    expect((await ann.call("get_chef_activity", { limit: 1 })).activity).toHaveLength(1);
    expect((await ben.call("get_chef_activity")).activity).toMatchObject([{ direction: "outbound", chef: { id: ann.user.id } }]);

    await ann.call("block_chef", { chefId: cal.user.id });
    expect((await ann.call("get_chef_activity")).activity.map((row) => row.chef.id)).toEqual([ben.user.id]);
  });

  it("blocks and unblocks one chef, for the caller alone, and again is fine", async () => {
    const [ann, ben] = [await chef(), await chef()];
    expect(await ann.call("list_blocked_chefs")).toEqual({ blockedChefs: [] });
    const { blocked } = await ann.call("block_chef", { chefId: ben.user.id });
    expect(blocked).toMatchObject({ id: ben.user.id, username: ben.user.username, href: `/users/${ben.user.username}` });
    await ann.call("block_chef", { chefId: ben.user.id });
    expect((await ann.call("list_blocked_chefs")).blockedChefs).toEqual([blocked]);
    expect(await ben.call("list_blocked_chefs")).toEqual({ blockedChefs: [] });
    for (let i = 0; i < 2; i += 1) expect(await ann.call("unblock_chef", { chefId: ben.user.id })).toEqual({ unblocked: true });
    expect(await ann.call("list_blocked_chefs")).toEqual({ blockedChefs: [] });
  });

  it("refuses to block yourself or an unknown chef, and passes on a database failure", async () => {
    const ann = await chef();
    await expect(ann.call("block_chef", { chefId: ann.user.id })).rejects.toMatchObject({ message: "You can't block yourself", status: 400 });
    await expect(ann.call("block_chef", { chefId: "nobody" })).rejects.toMatchObject({ message: "That chef doesn't exist", status: 404 });
    const failing = vi.spyOn(db.chefBlock, "upsert").mockRejectedValueOnce(new Error("D1 is away"));
    await expect(ann.call("block_chef", { chefId: (await chef()).user.id })).rejects.toThrow("D1 is away");
    failing.mockRestore();
  });

  it("needs account access, which kitchen access doesn't give, and offers no way to report", async () => {
    const kitchenOnly = await chef(["kitchen:read", "kitchen:write"]);
    for (const [name, args] of [["list_blocked_chefs", {}], ["block_chef", { chefId: "any" }], ["unblock_chef", { chefId: "any" }]] as const) {
      await expect(kitchenOnly.call(name, args), name).rejects.toMatchObject({ status: 403 });
    }
    expect(listSpoonjoyMcpTools().filter((tool) => tool.name.includes("report"))).toEqual([]);
  });

  it("answers nothing for an owner email with no account, and makes none", async () => {
    const local = { db, defaultOwnerEmail: "new-cook@example.test", env: {} } as SpoonjoyMcpContext;
    expect(JSON.parse(await callSpoonjoyMcpTool("get_chef_activity", {}, local))).toEqual({ activity: [] });
    expect(JSON.parse(await callSpoonjoyMcpTool("list_blocked_chefs", {}, local))).toEqual({ blockedChefs: [] });
    expect(await db.user.count()).toBe(0);
  });
});
