// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { createUserSessionCookie } from "~/lib/session.server";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { readShoppingListFromD1, readShoppingListWithPrisma } from "~/lib/shopping-list-reads.server";
import { clearShoppingListOf } from "~/lib/shopping-list.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { flakyD1, type FlakyOutcome } from "../helpers/flaky-d1";
import { D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import { createTestRecipe, createTestUser } from "../utils";

let db: PrismaClient;
let d1: SqliteD1;

async function seedList() {
  const user = await db.user.create({ data: createTestUser() });
  const other = await db.user.create({ data: createTestUser() });
  const cups = await db.unit.create({ data: { name: `cups ${user.id}` } });
  const [apple, basil, carrot, dill] = await Promise.all(
    ["apple", "basil", "carrot", "dill"].map((name) => db.ingredientRef.create({ data: { name: `${name} ${user.id}` } })),
  );
  const list = await db.shoppingList.create({ data: { authorId: user.id } });
  // Two rows share sortIndex 1, so the ingredient name breaks the tie.
  await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: carrot.id, unitId: cups.id, quantity: 2.5, sortIndex: 1, categoryKey: "produce", iconKey: "carrot" } });
  await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: basil.id, sortIndex: 1 } });
  await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: apple.id, sortIndex: 0, checked: true, checkedAt: new Date("2026-10-01T10:00:00Z") } });
  await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: dill.id, sortIndex: 2, deletedAt: new Date() } });
  const otherList = await db.shoppingList.create({ data: { authorId: other.id } });
  await db.shoppingListItem.create({ data: { shoppingListId: otherList.id, ingredientRefId: dill.id } });

  const zucchini = await db.recipe.create({ data: { ...createTestRecipe(user.id), title: "Zucchini bread" } });
  const pie = await db.recipe.create({ data: { ...createTestRecipe(user.id), title: "Apple pie" } });
  const gone = await db.recipe.create({ data: { ...createTestRecipe(user.id), title: "Gone soup", deletedAt: new Date() } });
  const notMine = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Not mine" } });
  // What each recipe calls for: the pie twice over for apple, the bread a carrot and the removed dill, and two recipes
  // that are not the chef's to list (deleted, another chef's) the list's apple.
  const ingredients = [
    [pie, 1, apple], [pie, 2, apple], [pie, 2, basil], [zucchini, 1, carrot], [zucchini, 1, dill], [gone, 1, apple], [notMine, 1, apple],
  ] as const;
  for (const [recipe, stepNum, ref] of ingredients) {
    await db.recipeStep.upsert({
      where: { recipeId_stepNum: { recipeId: recipe.id, stepNum } },
      update: {},
      create: { recipeId: recipe.id, stepNum, description: `Step ${stepNum}` },
    });
    await db.ingredient.create({ data: { recipeId: recipe.id, stepNum, quantity: 1, unitId: cups.id, ingredientRefId: ref.id } });
  }
  // The pie has a cover the shopping list shows beside it; the bread has none.
  const cover = await db.recipeCover.create({ data: { recipeId: pie.id, imageUrl: "/photos/recipes/pie.jpg", sourceType: "upload" } });
  await db.recipe.update({ where: { id: pie.id }, data: { activeCoverId: cover.id } });
  return { user, other, pie, zucchini, refs: { apple, basil, carrot } };
}

async function withConcurrentMissingListLookups<T>(userId: string, operation: () => Promise<T>): Promise<T> {
  const findUnique = db.shoppingList.findUnique.bind(db.shoppingList);
  let arrived = 0;
  let release!: () => void;
  const bothLookedUp = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = vi.spyOn(db.shoppingList, "findUnique").mockImplementation((async (
    args: Parameters<typeof db.shoppingList.findUnique>[0],
  ) => {
    const found = await findUnique(args);
    if (args?.where?.authorId === userId && found === null && arrived < 2) {
      arrived += 1;
      if (arrived === 2) release();
      await bothLookedUp;
    }
    return found;
  }) as typeof db.shoppingList.findUnique);

  try {
    const result = await operation();
    expect(arrived).toBe(2);
    return result;
  } finally {
    spy.mockRestore();
  }
}

describe("shopping list page reads", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  it("returns what the Prisma reads return, in one D1 batch, scoped to the chef", async () => {
    const { user, other } = await seedList();

    for (const userId of [user.id, other.id]) {
      const before = d1.roundTrips();
      const fromD1 = await readShoppingListFromD1(d1.binding, userId);
      expect(d1.roundTrips() - before).toBe(1);
      expect(fromD1).toEqual(await readShoppingListWithPrisma(db, userId));
    }

    const reads = await readShoppingListFromD1(d1.binding, user.id);
    expect(reads.shoppingList.items.map((item) => item.ingredientRef.name.split(" ")[0])).toEqual(["apple", "basil", "carrot"]);
    expect(reads.shoppingList.items[0]).toMatchObject({ checked: true, checkedAt: new Date("2026-10-01T10:00:00Z"), unit: null });
    expect(reads.shoppingList.items[2]).toMatchObject({ quantity: 2.5, categoryKey: "produce", unit: { name: `cups ${user.id}` } });
    expect(reads.recipes.map((recipe) => recipe.title)).toEqual(["Apple pie", "Zucchini bread"]);
    // Each recipe's cover, as a list of recipes shows it elsewhere, read the same on D1 as through Prisma above.
    expect(reads.recipes[0]).toMatchObject({ coverImageUrl: expect.any(String), coverProvenanceLabel: expect.any(String) });
    expect(reads.recipes[1]).toMatchObject({ coverImageUrl: null, coverProvenanceLabel: null });
  });

  it("names each of the chef's recipes that calls for an item on the list, once per ingredient", async () => {
    const { user, other, pie, zucchini, refs } = await seedList();

    const reads = await readShoppingListFromD1(d1.binding, user.id);
    const pairs = (refsOf: typeof reads) => refsOf.recipeIngredientRefs.map(({ recipeId, ingredientRefId }) => `${recipeId} ${ingredientRefId}`).sort();
    expect(pairs(reads)).toEqual([
      `${pie.id} ${refs.apple.id}`,
      `${pie.id} ${refs.basil.id}`,
      `${zucchini.id} ${refs.carrot.id}`,
    ].sort());
    expect(pairs(await readShoppingListWithPrisma(db, user.id))).toEqual(pairs(reads));
    // The other chef's list has only the dill, which no recipe of theirs calls for.
    expect((await readShoppingListFromD1(d1.binding, other.id)).recipeIngredientRefs).toEqual([]);
  });

  it("creates the list on a chef's first visit, once, and matches the Prisma reader's new list", async () => {
    const user = await db.user.create({ data: createTestUser() });

    const first = await readShoppingListFromD1(d1.binding, user.id, () => new Date("2026-10-10T08:00:00Z"));
    expect(first.shoppingList).toMatchObject({
      authorId: user.id,
      items: [],
      createdAt: new Date("2026-10-10T08:00:00Z"),
      updatedAt: new Date("2026-10-10T08:00:00Z"),
    });
    expect(first.recipes).toEqual([]);
    expect(first.recipeIngredientRefs).toEqual([]);

    const writesBefore = d1.statements.filter(({ sql }) => sql.startsWith("INSERT")).length;
    const again = await readShoppingListFromD1(d1.binding, user.id);
    expect(again.shoppingList.id).toBe(first.shoppingList.id);
    expect(d1.statements.filter(({ sql }) => sql.startsWith("INSERT")).length).toBe(writesBefore);
    expect(again).toEqual(await readShoppingListWithPrisma(db, user.id));
    await expect(db.shoppingList.count({ where: { authorId: user.id } })).resolves.toBe(1);

    // The Prisma reader creates a list the same way.
    const viaPrisma = await db.user.create({ data: createTestUser() });
    await expect(readShoppingListWithPrisma(db, viaPrisma.id)).resolves.toMatchObject({
      shoppingList: { authorId: viaPrisma.id, items: [] },
      recipes: [],
    });
  });

  it("returns one list to concurrent first Prisma page reads", async () => {
    const user = await db.user.create({ data: createTestUser() });

    const reads = await withConcurrentMissingListLookups(user.id, () => Promise.all([
      readShoppingListWithPrisma(db, user.id),
      readShoppingListWithPrisma(db, user.id),
    ]));

    expect(reads[0].shoppingList.id).toBe(reads[1].shoppingList.id);
    await expect(db.shoppingList.count({ where: { authorId: user.id } })).resolves.toBe(1);
  });

  it("uses the same list when concurrent first Prisma writes race", async () => {
    const user = await db.user.create({ data: createTestUser() });
    const listIds: string[] = [];
    const updateMany = db.shoppingListItem.updateMany.bind(db.shoppingListItem);
    const spy = vi.spyOn(db.shoppingListItem, "updateMany").mockImplementation((async (
      args: Parameters<typeof db.shoppingListItem.updateMany>[0],
    ) => {
      const shoppingListId = args.where.shoppingListId;
      if (typeof shoppingListId === "string") listIds.push(shoppingListId);
      return updateMany(args);
    }) as typeof db.shoppingListItem.updateMany);

    try {
      await withConcurrentMissingListLookups(user.id, () => Promise.all([
        clearShoppingListOf(null, db, user.id, "all"),
        clearShoppingListOf(null, db, user.id, "all"),
      ]));
    } finally {
      spy.mockRestore();
    }

    expect(listIds).toHaveLength(2);
    expect(new Set(listIds).size).toBe(1);
    await expect(db.shoppingList.count({ where: { authorId: user.id } })).resolves.toBe(1);
  });

  it("keeps the list a concurrent first visit created", async () => {
    const user = await db.user.create({ data: createTestUser() });
    let raced = false;
    const racing: D1ReadDatabase = {
      prepare: (sql) => d1.binding.prepare(sql),
      async batch(statements) {
        const isInsert = (statements as unknown as Array<{ sql: string }>)[0]!.sql.startsWith("INSERT");
        if (isInsert && !raced) {
          raced = true;
          await db.shoppingList.create({ data: { id: "list-from-the-other-request", authorId: user.id } });
        }
        return d1.binding.batch(statements as never);
      },
    };

    const reads = await readShoppingListFromD1(racing, user.id);

    expect(raced).toBe(true);
    expect(reads.shoppingList.id).toBe("list-from-the-other-request");
    await expect(db.shoppingList.count({ where: { authorId: user.id } })).resolves.toBe(1);
  });

  it("fails closed on a recipe row without an id or title", async () => {
    const user = await db.user.create({ data: createTestUser() });
    await db.shoppingList.create({ data: { authorId: user.id } });
    for (const bad of [{ id: null, title: "Soup" }, { id: "recipe-1", title: 7 }]) {
      const corrupt: D1ReadDatabase = {
        prepare: (sql) => d1.binding.prepare(sql),
        async batch(statements) {
          const results = await d1.binding.batch(statements as never);
          return results.map((result, index) => (index === 2 ? { ...result, results: [bad] } : result));
        },
      };

      await expect(readShoppingListFromD1(corrupt, user.id)).rejects.toThrow("D1 recipe row is missing its id or title");
    }
  });

  it("fails closed on a recipe ingredient row without its recipe or ingredient", async () => {
    const user = await db.user.create({ data: createTestUser() });
    await db.shoppingList.create({ data: { authorId: user.id } });
    for (const bad of [{ recipeId: null, ingredientRefId: "ref-1" }, { recipeId: "recipe-1", ingredientRefId: 7 }]) {
      const corrupt: D1ReadDatabase = {
        prepare: (sql) => d1.binding.prepare(sql),
        async batch(statements) {
          const results = await d1.binding.batch(statements as never);
          return results.map((result, index) => (index === 3 ? { ...result, results: [bad] } : result));
        },
      };

      await expect(readShoppingListFromD1(corrupt, user.id)).rejects.toThrow("D1 recipe ingredient row is missing its recipe or ingredient");
    }
  });
});

describe("shopping list loader on a D1 binding", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    vi.doUnmock("~/lib/route-platform.server");
    vi.resetModules();
    await cleanupDatabase();
  });

  it("reads the page from D1 in two round trips and never constructs a Prisma client", async () => {
    const { user } = await seedList();
    vi.resetModules();
    const getRequestDb = vi.fn();
    vi.doMock("~/lib/route-platform.server", async (importOriginal) => ({
      ...(await importOriginal<typeof import("~/lib/route-platform.server")>()),
      getRequestDb,
    }));
    const { loader } = await import("~/routes/shopping-list");
    const cookie = (await createUserSessionCookie(user.id)).split(";")[0]!;

    const result = await loader({
      request: new UndiciRequest("http://localhost:3000/shopping-list", { headers: { Cookie: cookie } }),
      context: { cloudflare: { env: { DB: d1.binding } } },
      params: {},
    } as never);

    expect(getRequestDb).not.toHaveBeenCalled();
    // The session version check, then one batch for the page.
    expect(d1.roundTrips()).toBe(2);
    // The page also carries the cook's units, from a cookie this request does not have.
    expect(result).toEqual({ ...(await readShoppingListWithPrisma(db, user.id)), unitSystem: "original" });
  });
});

describe("shopping list first visit when D1's connection drops", () => {
  const CREATE_LIST = /INSERT INTO "ShoppingList"/;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    vi.doUnmock("~/lib/route-platform.server");
    vi.resetModules();
    await cleanupDatabase();
  });

  it.each<FlakyOutcome>(["lost", "lost-answer", "late"])("creates the chef's one list when the insert is %s", async (outcome) => {
    const user = await db.user.create({ data: createTestUser() });
    const flaky = flakyD1(d1.binding);
    flaky.failNext(CREATE_LIST, outcome);

    const reads = await readShoppingListFromD1(flaky.binding, user.id);

    expect(flaky.failures()).toBe(1);
    await expect(db.shoppingList.findMany({ where: { authorId: user.id } })).resolves.toHaveLength(1);
    expect(reads.shoppingList).toMatchObject({ authorId: user.id, items: [] });
  });

  it("answers the page with a retryable 503 when D1 stays unavailable", async () => {
    const user = await db.user.create({ data: createTestUser() });
    const flaky = flakyD1(d1.binding);
    flaky.failNext(CREATE_LIST, "lost", "lost", "lost", "lost");
    const { loader } = await import("~/routes/shopping-list");
    const cookie = (await createUserSessionCookie(user.id)).split(";")[0]!;

    const thrown = await loader({
      request: new UndiciRequest("http://localhost:3000/shopping-list", { headers: { Cookie: cookie } }),
      context: { cloudflare: { env: { DB: flaky.binding } } },
      params: {},
    } as never).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Response);
    const response = thrown as Response;
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    await expect(response.text()).resolves.toBe(D1_WRITE_UNAVAILABLE_MESSAGE);
    await expect(db.shoppingList.count({ where: { authorId: user.id } })).resolves.toBe(0);
  });

  it("still fails a page whose read fails for another reason", async () => {
    const user = await db.user.create({ data: createTestUser() });
    const { loader } = await import("~/routes/shopping-list");
    const cookie = (await createUserSessionCookie(user.id)).split(";")[0]!;
    const failing: D1ReadDatabase = {
      prepare: (sql) => d1.binding.prepare(sql),
      async batch(statements) {
        const sql = (statements as Array<{ sql?: string }>).map((statement) => statement.sql ?? "").join("\n");
        if (/"ShoppingListItem"/.test(sql)) throw new Error("D1 is down for good");
        return d1.binding.batch(statements as never);
      },
    };

    await expect(loader({
      request: new UndiciRequest("http://localhost:3000/shopping-list", { headers: { Cookie: cookie } }),
      context: { cloudflare: { env: { DB: failing } } },
      params: {},
    } as never)).rejects.toThrow("D1 is down for good");
  });
});
