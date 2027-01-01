// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { saveRecipeOrganizers } from "~/domains/kitchen/adapters/organizer-pages.server";
import { prismaOrganizerStore } from "~/domains/kitchen/adapters/prisma-organizer-store";
import {
  deleteOrganizer,
  listOrganizers,
  organizerPage,
  organizersOnRecipe,
  renameOrganizerById,
  setRecipeOrganizers,
  type OrganizerStore,
} from "~/domains/kitchen/application/organizers";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../../utils";

let db: PrismaClient;
let store: OrganizerStore;

async function cook() {
  return db.user.create({ data: createTestUser() });
}

async function recipeOf(chefId: string) {
  return db.recipe.create({ data: createTestRecipe(chefId) });
}

const names = (organizers: { name: string }[]) => organizers.map((organizer) => organizer.name);

describe("saving a recipe's tags, categories and tools on a slow database", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for six answers in a row, however many it saves", async () => {
    vi.useFakeTimers();
    const ANSWER_MS = 200;
    const answers = <T,>(value: (args: never) => T) => vi.fn(async (args: never) => {
      await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
      return value(args);
    });
    const made: Record<string, string>[] = [];
    const slow = {
      recipe: { findFirst: answers(() => ({ chefId: "chef" })) },
      organizer: {
        findMany: answers(({ where }: { where: { kind: string } }) => made.filter(({ kind }) => kind === where.kind)),
        create: answers(({ data }: { data: Record<string, string> }) => { made.push({ id: `${data.kind}-${data.slug}`, ...data }); }),
      },
      recipeOrganizer: {
        findMany: answers(({ where }: { where: { organizer: { kind: string } } }) => [{ organizer: { id: `old-${where.organizer.kind}`, ownerId: "chef", name: "Old", slug: "old", ...where.organizer } }]),
        create: answers(() => undefined),
      },
      $executeRaw: answers(() => undefined),
    };
    const names = ["One", "Two", "Three", "Four"];
    const startedAt = Date.now();
    const saving = saveRecipeOrganizers(prismaOrganizerStore(slow as never), "chef", "recipe", [["tag", names], ["category", names], ["tool", names]]);
    await vi.runAllTimersAsync();
    expect(await saving).toBeNull();
    // Whose it is and what they have, the new ones, those read back, what is on the recipe, their links, then the old ones off.
    expect(Date.now() - startedAt).toBe(6 * ANSWER_MS);
    expect(slow.recipeOrganizer.create).toHaveBeenCalledTimes(12);
    expect(slow.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it("waits for every link addition before removing any links", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const db = {
      recipeOrganizer: { create: vi.fn(() => pending) },
      $executeRaw: vi.fn(async () => 0),
    };
    const replacing = prismaOrganizerStore(db as never).replaceOnRecipe("recipe", "tag", ["one", "two"]);
    expect(db.recipeOrganizer.create).toHaveBeenCalledTimes(2);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    finish();
    await replacing;
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe("organizers, stored", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    store = prismaOrganizerStore(db);
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("tags a recipe by name, creating each new tag once and reusing the cook's own", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    const first = await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Quick", "Vegetarian", "quick"]);
    expect(first.ok && names(first.organizers)).toEqual(["Quick", "Vegetarian"]);
    const other = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, other.id, "tag", ["vegetarian"]);
    expect(await db.organizer.count({ where: { ownerId: chef.id } })).toBe(2);
    expect(names(await organizersOnRecipe(store, other.id, "tag"))).toEqual(["Vegetarian"]);
  });

  it.each(["tag", "category", "tool"] as const)("lets two saves of the same new %ss both succeed, with one organizer and link each", async (kind) => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    const results = await Promise.all([
      setRecipeOrganizers(store, chef.id, recipe.id, kind, ["Cozy", "Quick"]),
      setRecipeOrganizers(store, chef.id, recipe.id, kind, ["Cozy", "Quick"]),
    ]);
    expect(results.map((result) => result.ok && names(result.organizers))).toEqual([["Cozy", "Quick"], ["Cozy", "Quick"]]);
    expect(await db.organizer.count({ where: { ownerId: chef.id } })).toBe(2);
    expect(await db.recipeOrganizer.count({ where: { recipeId: recipe.id } })).toBe(2);
    expect(names(await organizersOnRecipe(store, recipe.id, kind))).toEqual(["Cozy", "Quick"]);
  });

  it.each(
    (["tag", "category", "tool"] as const).flatMap((kind) => [
      { kind, before: ["Kept"], other: [], saved: ["Kept"], change: "removes a wanted organizer" },
      { kind, before: [], other: ["Stray"], saved: ["New"], change: "adds an unwanted organizer" },
    ]),
  )("saves exactly the requested $kind names when another save $change after its read", async ({ kind, before, other, saved }) => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, recipe.id, kind, before);
    let interrupted = false;
    const overtaken: OrganizerStore = {
      ...store,
      async organizersOnRecipe(...args) {
        const current = await store.organizersOnRecipe(...args);
        interrupted = true;
        expect((await setRecipeOrganizers(store, chef.id, recipe.id, kind, other)).ok).toBe(true);
        return current;
      },
    };
    expect((await setRecipeOrganizers(overtaken, chef.id, recipe.id, kind, saved)).ok).toBe(true);
    expect(interrupted).toBe(true);
    expect(names(await organizersOnRecipe(store, recipe.id, kind))).toEqual(saved);
  });

  it.each([
    { meanwhile: "takes off a tag it keeps", before: ["Kept"], other: [], saved: ["Kept", "New"] },
    { meanwhile: "adds a tag it leaves off", before: [], other: ["Stray"], saved: ["New"] },
  ])("leaves exactly its own tags when another save $meanwhile while it creates a new one", async ({ before, other, saved }) => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", before);
    const overtaken: OrganizerStore = {
      ...store,
      async create(...args) {
        await setRecipeOrganizers(store, chef.id, recipe.id, "tag", other);
        return store.create(...args);
      },
    };
    await setRecipeOrganizers(overtaken, chef.id, recipe.id, "tag", saved);
    expect(names(await organizersOnRecipe(store, recipe.id, "tag"))).toEqual(saved);
  });

  it("still fails a write that breaks something other than uniqueness", async () => {
    await expect(store.create("no-such-cook", "tag", [{ name: "Orphan", slug: "orphan" }])).rejects.toMatchObject({ code: "P2003" });
  });

  it("replaces a recipe's tags with the new set, and leaves its categories and tools alone", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Quick", "Spicy"]);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tool", ["Dutch oven"]);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Spicy", "Date night"]);
    expect(names(await organizersOnRecipe(store, recipe.id, "tag"))).toEqual(["Date night", "Spicy"]);
    expect(names(await organizersOnRecipe(store, recipe.id, "tool"))).toEqual(["Dutch oven"]);
  });

  it("replaces a large set and clears it without touching other kinds or recipes", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    const other = await recipeOf(chef.id);
    const many = Array.from({ length: 120 }, (_, index) => `Tag ${index}`);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Old"]);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tool", ["Oven"]);
    await setRecipeOrganizers(store, chef.id, other.id, "tag", ["Old"]);
    expect((await setRecipeOrganizers(store, chef.id, recipe.id, "tag", many)).ok).toBe(true);
    expect(new Set(names(await organizersOnRecipe(store, recipe.id, "tag")))).toEqual(new Set(many));
    expect((await setRecipeOrganizers(store, chef.id, recipe.id, "tag", [])).ok).toBe(true);
    expect(await organizersOnRecipe(store, recipe.id, "tag")).toEqual([]);
    expect(names(await organizersOnRecipe(store, recipe.id, "tool"))).toEqual(["Oven"]);
    expect(names(await organizersOnRecipe(store, other.id, "tag"))).toEqual(["Old"]);
  });

  it("refuses to organize a recipe the cook does not own, or one that is deleted", async () => {
    const chef = await cook();
    const stranger = await cook();
    const theirs = await recipeOf(stranger.id);
    expect(await setRecipeOrganizers(store, chef.id, theirs.id, "tag", ["Mine"])).toEqual({ ok: false, error: "not-found" });
    const gone = await db.recipe.create({ data: { ...createTestRecipe(chef.id), deletedAt: new Date() } });
    expect(await setRecipeOrganizers(store, chef.id, gone.id, "tag", ["Mine"])).toEqual({ ok: false, error: "not-found" });
    expect(await db.organizer.count()).toBe(0);
  });

  it("lists a cook's organizers of one kind by name with how many live recipes carry each, unused ones included", async () => {
    const chef = await cook();
    const a = await recipeOf(chef.id);
    const b = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, a.id, "tag", ["vegetarian", "Quick"]);
    await setRecipeOrganizers(store, chef.id, b.id, "tag", ["Quick", "Unused for now"]);
    await setRecipeOrganizers(store, chef.id, b.id, "tag", ["Quick"]);
    await db.recipe.update({ where: { id: a.id }, data: { deletedAt: new Date() } });
    const listed = await listOrganizers(store, chef.id, "tag");
    expect(listed.map((entry) => [entry.organizer.name, entry.recipeCount])).toEqual([
      ["Quick", 1],
      ["Unused for now", 0],
      ["vegetarian", 0],
    ]);
    expect(await listOrganizers(store, chef.id, "category")).toEqual([]);
  });

  it("renames an organizer, and refuses a name the cook already has with the one to merge into", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    const set = await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Quick", "Fast"]);
    if (!set.ok) throw new Error("setup");
    const [quick, fast] = set.organizers.sort((x, y) => x.name.localeCompare(y.name)).reverse();
    expect(await renameOrganizerById(store, chef.id, quick.id, "Speedy")).toMatchObject({ ok: true, organizer: { name: "Speedy", slug: "speedy" } });
    expect((await db.organizer.findUniqueOrThrow({ where: { id: quick.id } })).slug).toBe("speedy");
    expect(await renameOrganizerById(store, chef.id, quick.id, "fast")).toEqual({ ok: false, reason: "taken", conflictId: fast.id });
    expect(await renameOrganizerById(store, chef.id, "missing", "Anything")).toEqual({ ok: false, reason: "not-found" });
  });

  it("finds a name taken since it looked, for the website's form and the API, and passes other database errors on", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Quick", "Cosy"]);
    const quick = await db.organizer.findFirstOrThrow({ where: { slug: "quick" } });
    const cosy = await db.organizer.findFirstOrThrow({ where: { slug: "cosy" } });
    let looks = 0;
    const racing: OrganizerStore = {
      ...store,
      async organizersOf(ownerId, kind) {
        const seen = await store.organizersOf(ownerId, kind);
        if (++looks === 1) await renameOrganizerById(store, chef.id, cosy.id, "Speedy");
        return seen;
      },
    };
    expect(await renameOrganizerById(racing, chef.id, quick.id, "speedy")).toEqual({ ok: false, reason: "taken", conflictId: cosy.id });
    const failing = prismaOrganizerStore({ ...db, organizer: { ...db.organizer, updateMany: () => Promise.reject(new Error("disk full")) } } as unknown as PrismaClient);
    await expect(failing.rename({ ...quick, kind: "tag" }, { ...quick, kind: "tag" })).rejects.toThrow("disk full");
  });

  it("does not let one cook rename or delete another cook's organizer", async () => {
    const chef = await cook();
    const stranger = await cook();
    const theirs = await recipeOf(stranger.id);
    const set = await setRecipeOrganizers(store, stranger.id, theirs.id, "tag", ["Theirs", "Also theirs"]);
    if (!set.ok) throw new Error("setup");
    const [one] = set.organizers;
    expect(await renameOrganizerById(store, chef.id, one.id, "Mine")).toEqual({ ok: false, reason: "not-found" });
    expect(await deleteOrganizer(store, chef.id, one.id)).toBe(false);
    expect(await db.organizer.count({ where: { ownerId: stranger.id } })).toBe(2);
  });

  it("deletes an organizer and takes it off its recipes, leaving the recipes", async () => {
    const chef = await cook();
    const recipe = await recipeOf(chef.id);
    await setRecipeOrganizers(store, chef.id, recipe.id, "tag", ["Gone soon"]);
    const [entry] = await listOrganizers(store, chef.id, "tag");
    expect(await deleteOrganizer(store, chef.id, entry.organizer.id)).toBe(true);
    expect(await organizersOnRecipe(store, recipe.id, "tag")).toEqual([]);
    expect(await db.recipe.count({ where: { id: recipe.id } })).toBe(1);
  });

  it("opens an organizer's page by slug with its live recipes, newest first", async () => {
    const chef = await cook();
    const older = await db.recipe.create({ data: { ...createTestRecipe(chef.id), updatedAt: new Date("2026-01-01") } });
    const newer = await db.recipe.create({ data: { ...createTestRecipe(chef.id), updatedAt: new Date("2026-06-01") } });
    const gone = await recipeOf(chef.id);
    for (const recipe of [older, newer, gone]) await setRecipeOrganizers(store, chef.id, recipe.id, "category", ["Soups"]);
    await db.recipe.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const page = await organizerPage(store, chef.id, "category", "soups");
    expect(page?.organizer.name).toBe("Soups");
    expect(page?.recipeIds).toEqual([newer.id, older.id]);
    expect(await organizerPage(store, chef.id, "tag", "soups")).toBeNull();
  });
});
