// @vitest-environment node
import type { PrismaClient } from "@prisma/client";
import { Request as UndiciRequest } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeNamedOrganizers, mergeOrganizers, organizerPageAction, type OrganizerMergeDb } from "~/domains/kitchen/index.server";
import { mergeIntoOrganizer } from "~/lib/api-v1-organizers.server";
import { db } from "~/lib/db.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../../helpers/sqlite-d1";
import { createDrawerRecipe, createDrawerUser, sessionHeaders } from "../../routes/kitchen-drawer-test-utils";

const platform = vi.hoisted(() => ({ getRequestDb: vi.fn() }));
vi.mock("~/lib/route-platform.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
  getRequestDb: platform.getRequestDb,
}));

/** A cook with a recipe in each of these tags, and a tool called Wok. */
async function kitchen(...names: string[]) {
  const cook = await createDrawerUser("organizer-merge");
  const make = (kind: string, name: string) => db.organizer.create({ data: { ownerId: cook.id, kind, name, slug: name.toLowerCase() } });
  const tags = await Promise.all(names.map((name) => make("tag", name)));
  const recipes = [];
  for (const [index, tag] of tags.entries()) {
    const recipe = await createDrawerRecipe({ chefId: cook.id, title: `Recipe ${index}` });
    await db.recipeOrganizer.create({ data: { recipeId: recipe.id, organizerId: tag.id } });
    recipes.push(recipe.id);
  }
  return { ownerId: cook.id, tags: tags.map(({ id }) => id), recipes, wok: (await make("tool", "Wok")).id };
}

/** Each tag the cook has, with the recipes in it. */
async function sorted(ownerId: string) {
  const tags = await db.organizer.findMany({ where: { ownerId, kind: "tag" }, select: { name: true, recipes: { select: { recipeId: true } } }, orderBy: { name: "asc" } });
  return Object.fromEntries(tags.map(({ name, recipes }) => [name, recipes.map(({ recipeId }) => recipeId).sort()]));
}

async function cookbook(ownerId: string, title: string, rules: [side: string, organizerId: string][]) {
  const { id } = await db.smartCookbook.create({ data: { ownerId, title } });
  await db.smartCookbookRule.createMany({ data: rules.map(([side, organizerId], position) => ({ cookbookId: id, side, organizerId, position })) });
  return async () => (await db.smartCookbookRule.findMany({ where: { cookbookId: id }, orderBy: { position: "asc" } })).map(({ side, organizerId }) => [side, organizerId]);
}

describe("merging organizers", () => {
  let d1: SqliteD1;

  beforeEach(async () => {
    await cleanupDatabase();
    platform.getRequestDb.mockReset();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  describe.each(["D1", "Prisma"])("on %s", (where) => {
    const on = (): OrganizerMergeDb => ({ db, d1: where === "D1" ? d1.binding : null });

    it("moves every recipe to the one that stays, once each, and deletes the others", async () => {
      const { ownerId, tags: [veggie, meatless, greens], recipes } = await kitchen("Veggie", "Meatless", "Greens", "Soup");
      // One recipe is in both that merge, and another is already in the one that stays.
      await db.recipeOrganizer.createMany({ data: [{ recipeId: recipes[1]!, organizerId: greens! }, { recipeId: recipes[1]!, organizerId: veggie! }] });

      expect(await mergeOrganizers(on(), ownerId, veggie!, [meatless!, greens!])).toEqual({ kept: true, merged: true });

      expect(await sorted(ownerId)).toEqual({ Veggie: recipes.slice(0, 3).sort(), Soup: [recipes[3]] });
      const [link] = await db.recipeOrganizer.findMany({ where: { recipeId: recipes[2]! } });
      expect(Math.abs(Date.now() - link!.createdAt.getTime())).toBeLessThan(60_000);
      expect(await mergeOrganizers(on(), ownerId, veggie!, [meatless!])).toEqual({ kept: true, merged: false });
    });

    it("moves smart cookbook rules in place, and keeps the one rule a cookbook already has for it", async () => {
      const { ownerId, tags: [quick, fast, speedy, soup], wok } = await kitchen("Quick", "Fast", "Speedy", "Soup");
      const moved = await cookbook(ownerId, "Fast soups", [["with", fast!], ["with", soup!], ["without", wok]]);
      const first = await cookbook(ownerId, "Fast, not speedy", [["without", fast!], ["with", speedy!]]);
      const had = await cookbook(ownerId, "Quick, not speedy", [["without", speedy!], ["with", quick!]]);
      const other = await cookbook(ownerId, "Soups", [["with", soup!]]);

      await mergeOrganizers(on(), ownerId, quick!, [fast!, speedy!]);

      expect(await moved()).toEqual([["with", quick], ["with", soup], ["without", wok]]);
      expect(await first()).toEqual([["without", quick]]);
      expect(await had()).toEqual([["with", quick]]);
      expect(await other()).toEqual([["with", soup]]);
    });

    it("changes nothing for one that is gone, another cook's, another kind or itself", async () => {
      const { ownerId, tags: [quick, fast], wok } = await kitchen("Quick", "Fast");
      const theirs = await kitchen("Theirs", "Also theirs");
      const before = [await sorted(ownerId), await sorted(theirs.ownerId)];

      expect(await mergeOrganizers(on(), ownerId, "gone", [quick!, fast!])).toEqual({ kept: false, merged: false });
      expect(await mergeOrganizers(on(), ownerId, theirs.tags[0]!, [quick!, theirs.tags[1]!])).toEqual({ kept: false, merged: false });
      expect(await mergeOrganizers(on(), ownerId, quick!, [quick!, wok, theirs.tags[0]!, "gone"])).toEqual({ kept: true, merged: false });

      expect([await sorted(ownerId), await sorted(theirs.ownerId)]).toEqual(before);
      expect(await db.organizer.count({ where: { id: wok } })).toBe(1);
    });
  });

  it("tells an agent it merged when the write landed and only its answer was lost", async () => {
    const { ownerId, recipes } = await kitchen("Quick", "Fast");
    let batches = 0;
    const binding = {
      ...d1.binding,
      batch: async (statements: Parameters<typeof d1.binding.batch>[0]) => {
        const answer = await d1.binding.batch(statements);
        if (++batches === 1) throw new Error("D1_ERROR: Network connection lost.");
        return answer;
      },
    };

    expect(await mergeNamedOrganizers({ db, d1: binding }, ownerId, { kind: "tag", name: "Quick", into: "Fast" }))
      .toMatchObject({ ok: true, merged: true, organizer: { name: "Fast", recipeCount: 2 } });
    expect(batches).toBe(2);
    expect(await sorted(ownerId)).toEqual({ Fast: [...recipes].sort() });
  });

  describe("when another change lands just before the merge is written", () => {
    /** A database that runs `change` once, just before the first group of writes. */
    const interrupted = (change: () => Promise<unknown>): PrismaClient => {
      let ran = false;
      return new Proxy(db, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (key !== "$transaction" || ran) return value;
          return async (...args: unknown[]) => {
            ran = true;
            await change();
            return (value as (...writes: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    };
    const into = (ownerId: string, name: string, keep: string, client: PrismaClient = db) =>
      mergeNamedOrganizers({ db: client, d1: null }, ownerId, { kind: "tag", name, into: keep });

    it("keeps every recipe in the tag that stayed when an agent merges two into each other at once", async () => {
      const { ownerId, recipes } = await kitchen("Quick", "Fast");
      const fills = await cookbook(ownerId, "Quick ones", [["with", (await db.organizer.findFirstOrThrow({ where: { ownerId, name: "Quick" } })).id]]);

      const answer = await into(ownerId, "Quick", "Fast", interrupted(() => into(ownerId, "Fast", "Quick")));

      expect(answer).toMatchObject({ ok: false, status: 400, message: 'There is no tag named "Fast". Use one of: Quick.' });
      expect(await sorted(ownerId)).toEqual({ Quick: [...recipes].sort() });
      expect(await fills()).toHaveLength(1);
    });

    it("keeps an agent's recipes where they are when the tag to merge into was deleted, and says so when the other was", async () => {
      const { ownerId, recipes } = await kitchen("Quick", "Fast", "Soup");
      const remove = (name: string) => () => db.organizer.deleteMany({ where: { ownerId, name } });

      expect(await into(ownerId, "Quick", "Fast", interrupted(remove("Fast")))).toMatchObject({ ok: false, message: expect.stringContaining('There is no tag named "Fast".') });
      expect(await sorted(ownerId)).toEqual({ Quick: [recipes[0]], Soup: [recipes[2]] });
      expect(await into(ownerId, "Quick", "Soup", interrupted(remove("Quick")))).toMatchObject({ ok: true, merged: false, message: 'There is no tag named "Quick". Use one of: Soup.' });
    });

    it("answers not found through the API, and keeps every recipe in the tag that stayed", async () => {
      const { ownerId, tags: [quick, fast], recipes } = await kitchen("Quick", "Fast");
      const merge = (keep: string, organizerIds: string[], client: PrismaClient = db) => mergeIntoOrganizer({ db: client, d1: null, ownerId }, keep, { organizerIds });

      const racing = interrupted(() => merge(quick!, [fast!]));

      expect(await merge(fast!, [quick!], racing)).toMatchObject({ ok: false, code: "not_found", details: { organizerId: fast } });
      expect(await sorted(ownerId)).toEqual({ Quick: [...recipes].sort() });
    });

    it("asks for another tag on the website, on its D1 binding, and keeps every recipe in the tag that stayed", async () => {
      const { ownerId, tags: [quick, fast], recipes } = await kitchen("Quick", "Fast");
      platform.getRequestDb.mockResolvedValue(db);
      const binding = {
        ...d1.binding,
        batch: async (statements: Parameters<typeof d1.binding.batch>[0]) => {
          if (statements.some(({ sql }) => sql.startsWith('DELETE FROM "Organizer"'))) await mergeOrganizers({ db, d1: null }, ownerId, quick!, [fast!]);
          return d1.binding.batch(statements);
        },
      };
      const request = new UndiciRequest("http://localhost:3000/tags/quick", {
        method: "POST",
        body: new URLSearchParams({ intent: "merge", into: "fast" }),
        headers: await sessionHeaders(ownerId),
      }) as unknown as Request;

      expect(await organizerPageAction("tag", { request, context: { cloudflare: { env: { DB: binding } } } as never, slug: "quick" }))
        .toMatchObject({ data: { error: "Choose another tag to merge into." }, init: { status: 400 } });
      expect(await sorted(ownerId)).toEqual({ Quick: [...recipes].sort() });
    });
  });
});
