// list_cookbooks: an agent sees the cookbooks the person's Cookbooks page lists (cookbooks._index.tsx), smart ones
// included: each with its title, its rules as the page words them, and the page that shows its recipes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiCredential, authenticateApiToken } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface ListAnswer {
  cookbooks: Array<{ title: string }>;
  smartCookbooks: Array<{ id: string; title: string; href: string; rules: unknown[] }>;
}

describe("list_cookbooks and smart cookbooks", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("lists the person's smart cookbooks with their rules, beside their cookbooks", async () => {
    const owner = await db.user.create({ data: createTestUser() });
    const other = await db.user.create({ data: createTestUser() });
    await db.cookbook.create({ data: { title: "Soups", authorId: owner.id } });
    const quick = await db.organizer.create({ data: { ownerId: owner.id, kind: "tag", name: "Quick", slug: "quick" } });
    const dutchOven = await db.organizer.create({ data: { ownerId: owner.id, kind: "tool", name: "Dutch oven", slug: "dutch-oven" } });
    const weeknight = await db.smartCookbook.create({ data: { ownerId: owner.id, title: "Weeknight wins" } });
    await db.smartCookbookRule.create({ data: { cookbookId: weeknight.id, side: "with", organizerId: quick.id, position: 0 } });
    await db.smartCookbookRule.create({ data: { cookbookId: weeknight.id, side: "without", organizerId: dutchOven.id, position: 1 } });
    // Another cook's smart cookbook stays theirs.
    await db.smartCookbook.create({ data: { ownerId: other.id, title: "Not mine" } });

    const { token } = await createApiCredential(db, owner.id, "Cookbook reader", { scopes: ["cookbooks:read"] });
    const context = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const answer = JSON.parse(await callSpoonjoyMcpTool("list_cookbooks", {}, context)) as ListAnswer;

    expect(answer.cookbooks.map((cookbook) => cookbook.title)).toEqual(["Soups"]);
    expect(answer.smartCookbooks).toEqual([
      {
        id: weeknight.id,
        title: "Weeknight wins",
        href: `/cookbooks/smart/${weeknight.id}`,
        rules: [
          { side: "with", name: "Quick", kind: "Tag", href: "/tags/quick" },
          { side: "without", name: "Dutch oven", kind: "Tool", href: "/tools/dutch-oven" },
        ],
      },
    ]);
  });
});
