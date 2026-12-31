import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { db } from "~/lib/db.server";
import { loader, action, meta, parseShoppingItemFallback, __internal__ } from "~/routes/shopping-list";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";

async function installActiveIdentityIndex() {
  await db.$executeRawUnsafe(
    'DROP INDEX IF EXISTS "ShoppingListItem_shoppingListId_unitId_ingredientRefId_key"'
  );
  await db.$executeRawUnsafe(`
    CREATE UNIQUE INDEX "ShoppingListItem_active_identity_key"
    ON "ShoppingListItem" (
      "shoppingListId",
      "ingredientRefId",
      COALESCE('u:' || "unitId", 'n:')
    )
    WHERE "deletedAt" IS NULL
  `);
}

async function restoreFullIdentityIndex() {
  await db.shoppingListItem.deleteMany({});
  await db.$executeRawUnsafe(
    'DROP INDEX IF EXISTS "ShoppingListItem_active_identity_key"'
  );
  await db.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      "ShoppingListItem_shoppingListId_unitId_ingredientRefId_key"
    ON "ShoppingListItem" ("shoppingListId", "unitId", "ingredientRefId")
  `);
}

describe("Shopping List Route", () => {
  let testUserId: string;

  it("returns the shopping list document title", () => {
    expect(meta({} as any)).toEqual([
      { title: "Shopping list - Spoonjoy" },
      { name: "description", content: "Your Spoonjoy shopping list." },
    ]);
  });

  beforeEach(async () => {
    await cleanupDatabase();
    const email = faker.internet.email();
    const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
    const user = await createUser(db, email, username, "testPassword123");
    testUserId = user.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("should redirect when not logged in", async () => {
      const request = new UndiciRequest("http://localhost:3000/shopping-list");

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should create shopping list if not exists and return empty items", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/shopping-list", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.shoppingList).toBeDefined();
      expect(result.shoppingList.authorId).toBe(testUserId);
      expect(result.shoppingList.items).toEqual([]);
      expect(result.recipes).toEqual([]);
    });

    it("should return existing shopping list with items", async () => {
      // Create shopping list with items
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "apples" },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 5,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/shopping-list", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.shoppingList.items).toHaveLength(1);
      expect(result.shoppingList.items[0].quantity).toBe(5);
      expect(result.shoppingList.items[0].ingredientRef.name).toBe("apples");
    });

    it("should return user recipes for adding to shopping list", async () => {
      await db.recipe.create({
        data: {
          title: "Test Recipe",
          chefId: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/shopping-list", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.recipes).toHaveLength(1);
      expect(result.recipes[0].title).toBe("Test Recipe");
    });
  });

  describe("re-adding an item after it was cleared (shopping list journey, run 36310125579)", () => {
    async function post(fields: Record<string, string>) {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(fields)) formData.append(key, value);
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const headers = new Headers({ Cookie: (await sessionStorage.commitSession(session)).split(";")[0] });
      const request = new UndiciRequest("http://localhost:3000/shopping-list", { method: "POST", body: formData, headers });
      return action({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    }

    async function activeItems() {
      const list = await db.shoppingList.findUniqueOrThrow({
        where: { authorId: testUserId },
        include: { items: { where: { deletedAt: null }, include: { ingredientRef: true, unit: true } } },
      });
      return list.items.map((item) => ({ name: item.ingredientRef.name, quantity: item.quantity, unit: item.unit?.name ?? null }));
    }

    it("adds a cleared item back at the amount just typed, not on top of the cleared amount", async () => {
      const name = `lemon_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `1 ${name}` });
      await post({ intent: "clearAll" });
      expect(await activeItems()).toEqual([]);

      await post({ intent: "addItem", ingredientText: `1 ${name}` });

      expect(await activeItems()).toEqual([{ name, quantity: 1, unit: "whole" }]);
    });

    it("adds a removed item back at the amount just typed", async () => {
      const name = `onion_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `2 ${name}` });
      const [item] = await db.shoppingListItem.findMany({ where: { ingredientRef: { name } } });
      await post({ intent: "removeItem", itemId: item.id });

      await post({ intent: "addItem", ingredientText: `3 ${name}` });

      expect(await activeItems()).toEqual([{ name, quantity: 3, unit: "whole" }]);
    });

    it("adds a cleared-checked item back from a recipe at the recipe's amount", async () => {
      const name = `garlic_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `4 clove ${name}` });
      const [item] = await db.shoppingListItem.findMany({ where: { ingredientRef: { name } } });
      await post({ intent: "toggleCheck", itemId: item.id, nextChecked: "true" });
      await post({ intent: "clearCompleted" });
      const recipe = await db.recipe.create({ data: { title: `Garlic ${faker.string.numeric(10)}`, chefId: testUserId } });
      await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 1, description: "Peel" } });
      await db.ingredient.create({
        data: { recipeId: recipe.id, stepNum: 1, quantity: 2, unitId: item.unitId, ingredientRefId: item.ingredientRefId },
      });

      await post({ intent: "addFromRecipe", recipeId: recipe.id, scaleFactor: "2" });

      expect(await activeItems()).toEqual([{ name, quantity: 4, unit: "clove" }]);
    });

    // Two adds of the same item that both read the row before either writes (two devices, or a
    // double tap). The gate holds each request's lookup until both have made it, so the writes
    // always race; both amounts must still land.
    async function raceTwoAdds(name: string, lookup: "active" | "removed", first: string, second: string) {
      const findFirst = db.shoppingListItem.findFirst.bind(db.shoppingListItem);
      let arrived = 0;
      let release!: () => void;
      const bothArrived = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spy = vi.spyOn(db.shoppingListItem, "findFirst").mockImplementation((async (args: any) => {
        const result = await findFirst(args);
        const where = args?.where ?? {};
        const isGatedLookup = lookup === "active" ? where.deletedAt === null : Boolean(where.deletedAt?.not === null);
        if (where.ingredientRefId && isGatedLookup) {
          arrived += 1;
          if (arrived === 2) release();
          await bothArrived;
        }
        return result;
      }) as any);
      try {
        await Promise.all([
          post({ intent: "addItem", ingredientText: `${first} ${name}` }),
          post({ intent: "addItem", ingredientText: `${second} ${name}` }),
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(arrived).toBe(2);
    }

    it("keeps both amounts when two adds race on an item that is on the list", async () => {
      const name = `pear_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `1 ${name}` });

      await raceTwoAdds(name, "active", "3", "2");

      expect(await activeItems()).toEqual([{ name, quantity: 6, unit: "whole" }]);
    });

    it("keeps both amounts when two adds race to bring back a cleared item", async () => {
      const name = `plum_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `5 ${name}` });
      await post({ intent: "clearAll" });

      await raceTwoAdds(name, "removed", "3", "2");

      expect(await activeItems()).toEqual([{ name, quantity: 5, unit: "whole" }]);
    });

    it("still adds to an item that is on the list, checked or not", async () => {
      const name = `carrot_${faker.string.numeric(10).toLowerCase()}`;
      await post({ intent: "addItem", ingredientText: `3 ${name}` });
      const [item] = await db.shoppingListItem.findMany({ where: { ingredientRef: { name } } });
      await post({ intent: "toggleCheck", itemId: item.id, nextChecked: "true" });

      await post({ intent: "addItem", ingredientText: `2 ${name}` });

      expect(await activeItems()).toEqual([{ name, quantity: 5, unit: "whole" }]);
    });
  });

  describe("action - addItem", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should add new item to shopping list", async () => {
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "bananas",
          quantity: "3",
          unitName: "pieces",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].ingredientRef.name).toBe("bananas");
      expect(shoppingList?.items[0].quantity).toBe(3);
      expect(shoppingList?.items[0].sortIndex).toBe(0);
      expect(shoppingList?.items[0].deletedAt).toBeNull();
    });

    it("stores only validated category and icon affordances", async () => {
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "bananas",
          quantity: "3",
          categoryKey: "arbitrary-category",
          iconKey: "arbitrary-icon",
        },
        testUserId,
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const item = await db.shoppingListItem.findFirstOrThrow({
        where: { shoppingList: { authorId: testUserId } },
      });
      expect(item.categoryKey).toBe("produce");
      expect(item.iconKey).toBe("apple");
    });

    it("should add item with unit", async () => {
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "milk",
          quantity: "2",
          unitName: "cups",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].ingredientRef.name).toBe("milk");
      expect(shoppingList?.items[0].unit?.name).toBe("cups");
      expect(shoppingList?.items[0].quantity).toBe(2);
    });

    it("should update quantity if item already exists", async () => {
      // Create initial shopping list and item with unit
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "oranges" },
      });

      const unit = await db.unit.findFirst({ where: { name: "pieces" } }) ||
        await db.unit.create({ data: { name: "pieces" } });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 5,
        },
      });

      // Add more of the same item
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "oranges",
          unitName: "pieces",
          quantity: "3",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const updatedList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true },
          },
        },
      });

      expect(updatedList?.items).toHaveLength(1);
      expect(updatedList?.items[0].quantity).toBe(8); // 5 + 3
    });

    it("should parse free-text item into structured fields", async () => {
      delete process.env.OPENAI_API_KEY;

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientText: "2 lbs chicken breast",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].quantity).toBe(2);
      expect(shoppingList?.items[0].unit?.name).toBe("lbs");
      expect(shoppingList?.items[0].ingredientRef.name).toBe("chicken breast");
    });

    it("should parse dozen phrasing from free-text item", async () => {
      delete process.env.OPENAI_API_KEY;

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientText: "a dozen eggs",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].quantity).toBe(12);
      expect(shoppingList?.items[0].unit?.name).toBe("whole");
      expect(shoppingList?.items[0].ingredientRef.name).toBe("eggs");
    });

    it("should return parse draft for ambiguous free-text", async () => {
      delete process.env.OPENAI_API_KEY;

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientText: "fresh basil",
        },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result).toMatchObject({
        type: "DataWithResponseInit",
        init: { status: 400 },
        data: {
          errors: {
            parse: "Spoonjoy isn't sure how to read this item. Review and correct before adding.",
          },
          parseDraft: {
            quantity: "",
            unitName: "",
            ingredientName: "fresh basil",
            isAmbiguous: true,
          },
        },
      });
    });

    it("compatibility: prefers the earliest active unitless identity by sortIndex and id", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      const ingredientName = `compat_manual_active_${faker.string.numeric(10)}`.toLowerCase();
      const ingredientRef = await db.ingredientRef.create({
        data: { name: ingredientName },
      });

      const tombstone = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-active-deleted",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 100,
          sortIndex: -10,
          deletedAt: new Date(),
        },
      });
      const laterBySort = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-active-a-later-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 10,
          sortIndex: 2,
        },
      });
      const laterById = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-active-a-same-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 20,
          sortIndex: 1,
        },
      });
      const expectedActive = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-active-A-same-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 30,
          sortIndex: 1,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName,
          quantity: "2",
        },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);
      const [selected, sameSortLater, laterSort, stillDeleted] = await Promise.all([
        db.shoppingListItem.findUnique({ where: { id: expectedActive.id } }),
        db.shoppingListItem.findUnique({ where: { id: laterById.id } }),
        db.shoppingListItem.findUnique({ where: { id: laterBySort.id } }),
        db.shoppingListItem.findUnique({ where: { id: tombstone.id } }),
      ]);

      expect(result).toEqual({
        data: { success: true, intent: "addItem" },
        init: null,
        type: "DataWithResponseInit",
      });
      expect(selected?.quantity).toBe(32);
      expect(sameSortLater?.quantity).toBe(20);
      expect(laterSort?.quantity).toBe(10);
      expect(stillDeleted?.quantity).toBe(100);
      expect(stillDeleted?.deletedAt).not.toBeNull();
    });

    it("compatibility: uses the migrated active unitless survivor before its tombstone", async () => {
      try {
        await installActiveIdentityIndex();
        const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
        const ingredientName = `compat_manual_migrated_${faker.string.numeric(10)}`.toLowerCase();
        const ingredientRef = await db.ingredientRef.create({ data: { name: ingredientName } });
        const tombstone = await db.shoppingListItem.create({
          data: {
            id: "compat-manual-migrated-tombstone",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            quantity: 100,
            sortIndex: -1,
            deletedAt: new Date(),
          },
        });
        const active = await db.shoppingListItem.create({
          data: {
            id: "compat-manual-migrated-active",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            quantity: 4,
            sortIndex: 1,
          },
        });

        await action({
          request: await createFormRequest(
            { intent: "addItem", ingredientName, quantity: "3" },
            testUserId,
          ),
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        await expect(db.shoppingListItem.findUniqueOrThrow({ where: { id: active.id } }))
          .resolves.toMatchObject({ quantity: 7, deletedAt: null });
        await expect(db.shoppingListItem.findUniqueOrThrow({ where: { id: tombstone.id } }))
          .resolves.toMatchObject({ quantity: 100, deletedAt: expect.any(Date) });
      } finally {
        await restoreFullIdentityIndex();
      }
    });

    it("compatibility: restores only the earliest unitless tombstone by sortIndex and id", async () => {
      try {
        await installActiveIdentityIndex();
        const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
        });
        const anchorRef = await db.ingredientRef.create({
        data: { name: `compat_manual_anchor_${faker.string.numeric(10)}`.toLowerCase() },
        });
        await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: anchorRef.id,
          sortIndex: 4,
        },
      });

        const ingredientName = `compat_manual_tombstone_${faker.string.numeric(10)}`.toLowerCase();
        const ingredientRef = await db.ingredientRef.create({
        data: { name: ingredientName },
      });
        const laterBySort = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-tombstone-a-later-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 10,
          sortIndex: 3,
          deletedAt: new Date(),
        },
      });
        const laterById = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-tombstone-a-same-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 20,
          sortIndex: 1,
          deletedAt: new Date(),
        },
      });
        const expectedTombstone = await db.shoppingListItem.create({
        data: {
          id: "compat-manual-tombstone-A-same-sort",
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          quantity: 30,
          sortIndex: 1,
          deletedAt: new Date(),
        },
      });

        const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName,
          quantity: "1",
        },
        testUserId
      );

        await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);
        const [restored, sameSortLater, laterSort] = await Promise.all([
        db.shoppingListItem.findUnique({ where: { id: expectedTombstone.id } }),
        db.shoppingListItem.findUnique({ where: { id: laterById.id } }),
        db.shoppingListItem.findUnique({ where: { id: laterBySort.id } }),
      ]);

        // A removed row restarts from the added amount; its old quantity doesn't come back (mergedShoppingItemQuantity).
        expect(restored?.quantity).toBe(1);
        expect(restored?.deletedAt).toBeNull();
        expect(restored?.sortIndex).toBe(5);
        expect(sameSortLater?.quantity).toBe(20);
        expect(sameSortLater?.deletedAt).not.toBeNull();
        expect(laterSort?.quantity).toBe(10);
        expect(laterSort?.deletedAt).not.toBeNull();
      } finally {
        await restoreFullIdentityIndex();
      }
    });

    it("answers not found when the shopping list is deleted during the add", async () => {
      const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
      const client = db as any;
      const originalExecuteRaw = client.$executeRaw.bind(client);
      vi.spyOn(client, "$executeRaw").mockImplementationOnce(async (...args: unknown[]) => {
        await db.shoppingList.delete({ where: { id: shoppingList.id } });
        return originalExecuteRaw(...args);
      }).mockImplementation(originalExecuteRaw);

      const outcome = await action({
        request: await createFormRequest(
          { intent: "addItem", ingredientName: `vanished_list_${faker.string.numeric(10)}`, unitName: "cup", quantity: "1" },
          testUserId,
        ),
        context: { cloudflare: { env: null } },
        params: {},
      } as any).then(() => null, (thrown: unknown) => thrown);

      expect(outcome).toBeInstanceOf(Response);
      expect((outcome as Response).status).toBe(404);
      await expect(db.shoppingListItem.count({ where: { shoppingListId: shoppingList.id } })).resolves.toBe(0);
    });

    it("adds to the item another request creates between the read and the conditional insert", async () => {
      const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
      const ingredientName = `compat_manual_race_${faker.string.numeric(10)}`.toLowerCase();
      const unitName = `compat_manual_race_unit_${faker.string.numeric(10)}`.toLowerCase();
      const ingredientRef = await db.ingredientRef.create({ data: { name: ingredientName } });
      const unit = await db.unit.create({ data: { name: unitName } });
      // Another request creates the item between this one's read and its conditional
      // insert, so the insert writes nothing and the add goes to the winner instead.
      const client = db as any;
      const originalExecuteRaw = client.$executeRaw.bind(client);
      const executeRawSpy = vi.spyOn(client, "$executeRaw").mockImplementationOnce(async (...args: unknown[]) => {
        await db.shoppingListItem.create({
          data: {
            id: "compat-web-manual-race-winner",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 4,
            sortIndex: 0,
            categoryKey: "winner-category",
          },
        });
        return originalExecuteRaw(...args);
      });
      executeRawSpy.mockImplementation(originalExecuteRaw);
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName,
          unitName,
          quantity: "3",
          iconKey: "incoming-icon",
        },
        testUserId
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(response).toEqual({ data: { success: true, intent: "addItem" }, init: null, type: "DataWithResponseInit" });
      await expect(
        db.shoppingListItem.findUnique({ where: { id: "compat-web-manual-race-winner" } })
      ).resolves.toMatchObject({
        quantity: 7,
        categoryKey: expect.any(String),
        iconKey: "package",
      });
      // The insert that found the item taken, then the addition.
      expect(executeRawSpy).toHaveBeenCalledTimes(2);
      await expect(
        db.shoppingListItem.count({
          where: { shoppingListId: shoppingList.id, ingredientRefId: ingredientRef.id, unitId: unit.id },
        })
      ).resolves.toBe(1);
    });

    it("compatibility: rereads the migrated active identity after a restore uniqueness conflict", async () => {
      try {
        await installActiveIdentityIndex();
        const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
        const ingredientName = `compat_manual_restore_race_${faker.string.numeric(10)}`.toLowerCase();
        const unitName = `compat_manual_restore_unit_${faker.string.numeric(10)}`.toLowerCase();
        const ingredientRef = await db.ingredientRef.create({ data: { name: ingredientName } });
        const unit = await db.unit.create({ data: { name: unitName } });
        const tombstone = await db.shoppingListItem.create({
          data: {
            id: "compat-web-manual-restore-loser",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 20,
            sortIndex: 0,
            deletedAt: new Date(),
          },
        });
        // Another request restores the item first, so this request's restore of the
        // tombstone hits the active-identity index and must add to the winner instead.
        const client = db as any;
        const originalExecuteRaw = client.$executeRaw.bind(client);
        const executeRawSpy = vi.spyOn(client, "$executeRaw").mockImplementationOnce(async (...args: unknown[]) => {
          await db.shoppingListItem.create({
            data: {
              id: "compat-web-manual-restore-winner",
              shoppingListId: shoppingList.id,
              ingredientRefId: ingredientRef.id,
              unitId: unit.id,
              quantity: 4,
              sortIndex: 1,
              categoryKey: "winner-category",
            },
          });
          return originalExecuteRaw(...args);
        });
        executeRawSpy.mockImplementation(originalExecuteRaw);

        const response = await action({
          request: await createFormRequest(
            {
              intent: "addItem",
              ingredientName,
              unitName,
              quantity: "3",
              iconKey: "incoming-icon",
            },
            testUserId,
          ),
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(response).toEqual({ data: { success: true, intent: "addItem" }, init: null, type: "DataWithResponseInit" });
        await expect(db.shoppingListItem.findUniqueOrThrow({ where: { id: "compat-web-manual-restore-winner" } }))
          .resolves.toMatchObject({ quantity: 7, deletedAt: null, iconKey: "package" });
        await expect(db.shoppingListItem.findUniqueOrThrow({ where: { id: tombstone.id } }))
          .resolves.toMatchObject({ quantity: 20, deletedAt: expect.any(Date) });
        expect(executeRawSpy).toHaveBeenCalledTimes(2);
      } finally {
        await restoreFullIdentityIndex();
      }
    });
  });

  describe("action - toggleCheck", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should toggle item checked status", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "bread" },
      });

      const item = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          checked: false,
        },
      });

      const request = await createFormRequest(
        {
          intent: "toggleCheck",
          itemId: item.id,
          nextChecked: "true",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const updatedItem = await db.shoppingListItem.findUnique({
        where: { id: item.id },
      });

      expect(updatedItem?.checked).toBe(true);
      expect(updatedItem?.checkedAt).not.toBeNull();
    });

    it("should keep a checked item in its persisted position", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const [a, b, c] = await Promise.all([
        db.ingredientRef.create({ data: { name: `item_a_${faker.string.numeric(10)}` } }),
        db.ingredientRef.create({ data: { name: `item_b_${faker.string.numeric(10)}` } }),
        db.ingredientRef.create({ data: { name: `item_c_${faker.string.numeric(10)}` } }),
      ]);

      const [itemA, itemB, itemC] = await Promise.all([
        db.shoppingListItem.create({ data: { shoppingListId: shoppingList.id, ingredientRefId: a.id, sortIndex: 0 } }),
        db.shoppingListItem.create({ data: { shoppingListId: shoppingList.id, ingredientRefId: b.id, sortIndex: 1 } }),
        db.shoppingListItem.create({ data: { shoppingListId: shoppingList.id, ingredientRefId: c.id, sortIndex: 2 } }),
      ]);

      const request = await createFormRequest(
        {
          intent: "toggleCheck",
          itemId: itemB.id,
          nextChecked: "true",
        },
        testUserId
      );

      await action({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      const ordered = await db.shoppingListItem.findMany({
        where: { shoppingListId: shoppingList.id, deletedAt: null },
        orderBy: { sortIndex: "asc" },
      });

      expect(ordered.map((item) => item.id)).toEqual([itemA.id, itemB.id, itemC.id]);
      expect(ordered[1].checkedAt).not.toBeNull();
    });
  });

  // Shopping list journey, run 37920386776: two rows unchecked back to back both answered 200, but
  // after reload one was still checked. Each toggle used to renumber the whole list, rewriting
  // every row's `checked` from the `checkedAt` it had read; a toggle that read the other row before
  // that row's own toggle landed wrote the old state back over it.
  describe("concurrent writes keep every toggle (shopping list journey, run 37920386776)", () => {
    async function post(fields: Record<string, string>) {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(fields)) formData.append(key, value);
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const headers = new Headers({ Cookie: (await sessionStorage.commitSession(session)).split(";")[0] });
      const request = new UndiciRequest("http://localhost:3000/shopping-list", { method: "POST", body: formData, headers });
      return action({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    }

    async function listWithItems(count: number, checked: boolean) {
      const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
      const items = [];
      for (let index = 0; index < count; index += 1) {
        const ref = await db.ingredientRef.create({ data: { name: `row_${index}_${faker.string.alphanumeric(6).toLowerCase()}` } });
        items.push(await db.shoppingListItem.create({
          data: {
            shoppingListId: shoppingList.id,
            ingredientRefId: ref.id,
            sortIndex: index,
            checked,
            checkedAt: checked ? new Date() : null,
          },
        }));
      }
      return { shoppingList, items };
    }

    // Runs `first`; the moment it reads the whole list, runs `second` to completion before the
    // read returns, so `first` acts on what it read before `second` wrote. If `first` never reads
    // the whole list, `second` runs after it.
    async function interleave(first: () => Promise<unknown>, second: () => Promise<unknown>) {
      const findMany = db.shoppingListItem.findMany.bind(db.shoppingListItem);
      let secondRun: Promise<unknown> | null = null;
      const spy = vi.spyOn(db.shoppingListItem, "findMany").mockImplementation((async (args: any) => {
        const rows = await findMany(args);
        if (!secondRun) {
          spy.mockRestore();
          secondRun = second();
          await secondRun;
        }
        return rows;
      }) as any);
      await first();
      spy.mockRestore();
      if (!secondRun) await second();
    }

    async function rows(ids: string[]) {
      const found = await db.shoppingListItem.findMany({ where: { id: { in: ids } } });
      return ids.map((id) => {
        const row = found.find((item) => item.id === id)!;
        return { checked: row.checked, hasCheckedAt: row.checkedAt !== null, deleted: row.deletedAt !== null };
      });
    }

    it("keeps both rows unchecked when two unchecks land back to back", async () => {
      const { items: [carrots, onions] } = await listWithItems(2, true);

      await interleave(
        () => post({ intent: "toggleCheck", itemId: onions.id, nextChecked: "false" }),
        () => post({ intent: "toggleCheck", itemId: carrots.id, nextChecked: "false" }),
      );

      expect(await rows([carrots.id, onions.id])).toEqual([
        { checked: false, hasCheckedAt: false, deleted: false },
        { checked: false, hasCheckedAt: false, deleted: false },
      ]);
    });

    it("keeps both rows checked when two checks land back to back", async () => {
      const { items: [carrots, onions] } = await listWithItems(2, false);

      await interleave(
        () => post({ intent: "toggleCheck", itemId: onions.id, nextChecked: "true" }),
        () => post({ intent: "toggleCheck", itemId: carrots.id, nextChecked: "true" }),
      );

      expect(await rows([carrots.id, onions.id])).toEqual([
        { checked: true, hasCheckedAt: true, deleted: false },
        { checked: true, hasCheckedAt: true, deleted: false },
      ]);
    });

    it.each([
      ["removing a row", (id: string) => ({ intent: "removeItem", itemId: id })],
      ["clearing checked rows", (_id: string) => ({ intent: "clearCompleted" })],
    ])("keeps a toggle that lands while %s renumbers the list", async (_name, renumber) => {
      const { items: [first, carrots, onions] } = await listWithItems(3, false);
      await db.shoppingListItem.update({ where: { id: first.id }, data: { checked: true, checkedAt: new Date() } });

      await interleave(
        () => post(renumber(first.id)),
        () => post({ intent: "toggleCheck", itemId: carrots.id, nextChecked: "true" }),
      );

      const [, carrotsRow, onionsRow] = await rows([first.id, carrots.id, onions.id]);
      expect(carrotsRow).toEqual({ checked: true, hasCheckedAt: true, deleted: false });
      expect(onionsRow).toEqual({ checked: false, hasCheckedAt: false, deleted: false });
    });

    it("renumbers only rows whose position changed, and writes nothing but the position", async () => {
      const { shoppingList, items: [first, second, third] } = await listWithItems(3, false);
      const update = vi.spyOn(db.shoppingListItem, "update");

      await post({ intent: "removeItem", itemId: first.id });

      expect(update.mock.calls.map(([args]) => args)).toEqual([
        { where: { id: second.id }, data: { sortIndex: 0 } },
        { where: { id: third.id }, data: { sortIndex: 1 } },
      ]);
      update.mockClear();
      await post({ intent: "removeItem", itemId: third.id });
      expect(update).not.toHaveBeenCalled();
      const remaining = await db.shoppingListItem.findMany({ where: { shoppingListId: shoppingList.id, deletedAt: null } });
      expect(remaining.map((item) => [item.id, item.sortIndex])).toEqual([[second.id, 0]]);
    });
  });

  describe("action - clearCompleted", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should delete only checked items", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef1 = await db.ingredientRef.create({
        data: { name: "item1_" + faker.string.numeric(10) },
      });

      const ingredientRef2 = await db.ingredientRef.create({
        data: { name: "item2_" + faker.string.numeric(10) },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef1.id,
          checked: true,
          checkedAt: new Date(),
        },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef2.id,
          checked: false,
        },
      });

      const request = await createFormRequest(
        { intent: "clearCompleted" },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const items = await db.shoppingListItem.findMany({
        where: { shoppingListId: shoppingList.id, deletedAt: null },
      });

      expect(items).toHaveLength(1);
      expect(items[0].checked).toBe(false);
    });

    it("should clear legacy checked rows even when checkedAt is missing", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "legacy_checked_" + faker.string.numeric(10) },
      });

      const legacyItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          checked: true,
          checkedAt: null,
        },
      });

      const request = await createFormRequest(
        { intent: "clearCompleted" },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const clearedItem = await db.shoppingListItem.findUnique({
        where: { id: legacyItem.id },
      });

      expect(clearedItem?.deletedAt).not.toBeNull();
    });
  });

  describe("action - removeItem", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should remove item from shopping list", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "removable_" + faker.string.numeric(10) },
      });

      const item = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "removeItem",
          itemId: item.id,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const deletedItem = await db.shoppingListItem.findUnique({
        where: { id: item.id },
      });

      expect(deletedItem?.deletedAt).not.toBeNull();
    });

    it("should not remove another user's shopping-list item", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      const otherUser = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.numeric(10),
        "testPassword123"
      );
      const otherShoppingList = await db.shoppingList.create({
        data: { authorId: otherUser.id },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "other_remove_" + faker.string.numeric(10) },
      });
      const otherItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: otherShoppingList.id,
          ingredientRefId: ingredientRef.id,
          deletedAt: null,
        },
      });

      const request = await createFormRequest(
        {
          intent: "removeItem",
          itemId: otherItem.id,
        },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const unchangedItem = await db.shoppingListItem.findUnique({
        where: { id: otherItem.id },
      });
      expect(result).toEqual({ data: { success: true }, init: null, type: "DataWithResponseInit" });
      expect(unchangedItem?.deletedAt).toBeNull();
    });

    it("should do nothing when itemId is not provided", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        { intent: "removeItem" },
        testUserId
      );

      // Should not throw - returns success even when no action taken
      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result).toEqual({ data: { success: true }, init: null, type: "DataWithResponseInit" });
    });
  });

  describe("action - clearAll", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should delete all items from shopping list", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef1 = await db.ingredientRef.create({
        data: { name: "clearall1_" + faker.string.numeric(10) },
      });

      const ingredientRef2 = await db.ingredientRef.create({
        data: { name: "clearall2_" + faker.string.numeric(10) },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef1.id,
          checked: true,
          checkedAt: new Date(),
        },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef2.id,
          checked: false,
        },
      });

      const request = await createFormRequest(
        { intent: "clearAll" },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const items = await db.shoppingListItem.findMany({
        where: { shoppingListId: shoppingList.id, deletedAt: null },
      });

      expect(items).toHaveLength(0);
    });
  });

  describe("action - addFromRecipe", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should add all ingredients from a recipe", async () => {
      // Create recipe with steps and ingredients
      const recipe = await db.recipe.create({
        data: {
          title: "Test Recipe for Shopping",
          chefId: testUserId,
        },
      });

      const step = await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          description: "Mix ingredients",
        },
      });

      const unit = await db.unit.create({
        data: { name: "cup_" + faker.string.numeric(10) },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "flour_" + faker.string.numeric(10) },
      });

      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: step.stepNum,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: recipe.id,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].ingredientRef.name).toBe(ingredientRef.name);
      expect(shoppingList?.items[0].quantity).toBe(2);
      expect(shoppingList?.items[0].unit?.name).toBe(unit.name);
    });

    it("should multiply quantities by submitted scaleFactor when adding from recipe", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Scaled Shopping Recipe",
          chefId: testUserId,
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          description: "Scale me",
        },
      });

      const unit = await db.unit.create({
        data: { name: "cup_scaled_" + faker.string.numeric(10) },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "milk_scaled_" + faker.string.numeric(10) },
      });

      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1.5,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: recipe.id,
          scaleFactor: "2",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].ingredientRef.name).toBe(ingredientRef.name);
      expect(shoppingList?.items[0].quantity).toBe(3);
      expect(shoppingList?.items[0].unit?.name).toBe(unit.name);
    });

    it("should add ingredients from multiple steps", async () => {
      // Create recipe with multiple steps
      const recipe = await db.recipe.create({
        data: {
          title: "Multi Step Recipe",
          chefId: testUserId,
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          description: "Step 1",
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 2,
          description: "Step 2",
        },
      });

      const unit1 = await db.unit.create({
        data: { name: "tsp_" + faker.string.numeric(10) },
      });

      const unit2 = await db.unit.create({
        data: { name: "tbsp_" + faker.string.numeric(10) },
      });

      const ingredientRef1 = await db.ingredientRef.create({
        data: { name: "salt_" + faker.string.numeric(10) },
      });

      const ingredientRef2 = await db.ingredientRef.create({
        data: { name: "pepper_" + faker.string.numeric(10) },
      });

      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1,
          unitId: unit1.id,
          ingredientRefId: ingredientRef1.id,
        },
      });

      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 2,
          quantity: 0.5,
          unitId: unit2.id,
          ingredientRefId: ingredientRef2.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: recipe.id,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: { items: true },
      });

      expect(shoppingList?.items).toHaveLength(2);
    });

    it("should update quantity when ingredient already exists in shopping list", async () => {
      // Create shopping list with existing item
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const unit = await db.unit.create({
        data: { name: "cup_existing_" + faker.string.numeric(10) },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "sugar_existing_" + faker.string.numeric(10) },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          quantity: 1,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
          checked: true,
          checkedAt: new Date(),
        },
      });

      // Create recipe with same ingredient
      const recipe = await db.recipe.create({
        data: {
          title: "Recipe with existing ingredient",
          chefId: testUserId,
        },
      });

      await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          description: "Mix",
        },
      });

      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: recipe.id,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const updatedList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: { items: true },
      });

      expect(updatedList?.items).toHaveLength(1);
      expect(updatedList?.items[0].quantity).toBe(3); // 1 + 2
      expect(updatedList?.items[0].checked).toBe(false);
      expect(updatedList?.items[0].checkedAt).toBeNull();
    });

    it("keeps the existing category but refreshes the icon from the recipe ingredient", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      const unit = await db.unit.create({
        data: { name: "piece_icon_refresh_" + faker.string.numeric(10) },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "bananas_icon_refresh_" + faker.string.numeric(10) },
      });
      const existing = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 1,
          categoryKey: "bakery",
          iconKey: "beef",
        },
      });
      const recipe = await db.recipe.create({
        data: { title: "Recipe icon refresh", chefId: testUserId },
      });
      await db.recipeStep.create({
        data: { recipeId: recipe.id, stepNum: 1, description: "Refresh icon" },
      });
      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      await action({
        request: await createFormRequest(
          { intent: "addFromRecipe", recipeId: recipe.id },
          testUserId,
        ),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      await expect(db.shoppingListItem.findUniqueOrThrow({ where: { id: existing.id } }))
        .resolves.toMatchObject({
          quantity: 3,
          categoryKey: "bakery",
          iconKey: "apple",
        });
    });

    it("should restore a soft-deleted recipe ingredient as unchecked at the end", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const activeRef = await db.ingredientRef.create({
        data: { name: "recipe_restore_anchor_" + faker.string.numeric(10) },
      });
      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: activeRef.id,
          sortIndex: 0,
        },
      });

      const unit = await db.unit.create({
        data: { name: "cup_recipe_restore_" + faker.string.numeric(10) },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "beans_recipe_restore_" + faker.string.numeric(10) },
      });
      const deletedItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          quantity: 1,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
          checked: true,
          checkedAt: new Date(),
          deletedAt: new Date(),
          sortIndex: 0,
        },
      });

      const recipe = await db.recipe.create({
        data: {
          title: "Recipe restoring deleted shopping item",
          chefId: testUserId,
        },
      });
      await db.recipeStep.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          description: "Restore",
        },
      });
      await db.ingredient.create({
        data: {
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 2,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: recipe.id,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const restored = await db.shoppingListItem.findUnique({
        where: { id: deletedItem.id },
      });

      // A removed row restarts from the added amount; its old quantity doesn't come back (mergedShoppingItemQuantity).
      expect(restored?.quantity).toBe(2);
      expect(restored?.checked).toBe(false);
      expect(restored?.checkedAt).toBeNull();
      expect(restored?.deletedAt).toBeNull();
      expect(restored?.sortIndex).toBe(1);
    });

    it("compatibility: updates the active recipe identity instead of an earlier tombstone", async () => {
      try {
        await installActiveIdentityIndex();
        const shoppingList = await db.shoppingList.create({
          data: { authorId: testUserId },
        });
        const unit = await db.unit.create({
          data: { name: `compat_recipe_active_unit_${faker.string.numeric(10)}` },
        });
        const ingredientRef = await db.ingredientRef.create({
          data: { name: `compat_recipe_active_ref_${faker.string.numeric(10)}` },
        });
        const tombstone = await db.shoppingListItem.create({
          data: {
            id: "compat-recipe-active-deleted",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 100,
            sortIndex: 0,
            deletedAt: new Date(),
          },
        });
        const active = await db.shoppingListItem.create({
          data: {
            id: "compat-recipe-active-survivor",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 5,
            sortIndex: 1,
          },
        });
        const recipe = await db.recipe.create({
          data: {
            title: "Compatibility active-first recipe",
            chefId: testUserId,
          },
        });
        await db.recipeStep.create({
          data: {
            recipeId: recipe.id,
            stepNum: 1,
            description: "Use the active identity",
          },
        });
        await db.ingredient.create({
          data: {
            recipeId: recipe.id,
            stepNum: 1,
            quantity: 2,
            unitId: unit.id,
            ingredientRefId: ingredientRef.id,
          },
        });

        const request = await createFormRequest(
          { intent: "addFromRecipe", recipeId: recipe.id },
          testUserId
        );
        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);
        const [updatedActive, untouchedTombstone] = await Promise.all([
          db.shoppingListItem.findUnique({ where: { id: active.id } }),
          db.shoppingListItem.findUnique({ where: { id: tombstone.id } }),
        ]);

        expect(result).toEqual({
          data: { success: true, intent: "addFromRecipe" },
          init: null,
          type: "DataWithResponseInit",
        });
        expect(updatedActive?.quantity).toBe(7);
        expect(updatedActive?.deletedAt).toBeNull();
        expect(untouchedTombstone?.quantity).toBe(100);
        expect(untouchedTombstone?.deletedAt).not.toBeNull();
      } finally {
        await restoreFullIdentityIndex();
      }
    });

    it("compatibility: restores the earliest recipe tombstone by sortIndex and id", async () => {
      try {
        await installActiveIdentityIndex();
        const shoppingList = await db.shoppingList.create({
          data: { authorId: testUserId },
        });
        const unit = await db.unit.create({
          data: { name: `compat_recipe_tombstone_unit_${faker.string.numeric(10)}` },
        });
        const ingredientRef = await db.ingredientRef.create({
          data: { name: `compat_recipe_tombstone_ref_${faker.string.numeric(10)}` },
        });
        const laterBySort = await db.shoppingListItem.create({
          data: {
            id: "compat-recipe-tombstone-a-later-sort",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 10,
            sortIndex: 3,
            deletedAt: new Date(),
          },
        });
        const laterById = await db.shoppingListItem.create({
          data: {
            id: "compat-recipe-tombstone-a-same-sort",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 20,
            sortIndex: 1,
            deletedAt: new Date(),
          },
        });
        const expectedTombstone = await db.shoppingListItem.create({
          data: {
            id: "compat-recipe-tombstone-A-same-sort",
            shoppingListId: shoppingList.id,
            ingredientRefId: ingredientRef.id,
            unitId: unit.id,
            quantity: 30,
            sortIndex: 1,
            deletedAt: new Date(),
          },
        });
        const recipe = await db.recipe.create({
          data: {
            title: "Compatibility tombstone-order recipe",
            chefId: testUserId,
          },
        });
        await db.recipeStep.create({
          data: {
            recipeId: recipe.id,
            stepNum: 1,
            description: "Restore the deterministic tombstone",
          },
        });
        await db.ingredient.create({
          data: {
            recipeId: recipe.id,
            stepNum: 1,
            quantity: 1,
            unitId: unit.id,
            ingredientRefId: ingredientRef.id,
          },
        });

        const request = await createFormRequest(
          { intent: "addFromRecipe", recipeId: recipe.id },
          testUserId
        );
        await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);
        const [restored, sameSortLater, laterSort] = await Promise.all([
          db.shoppingListItem.findUnique({ where: { id: expectedTombstone.id } }),
          db.shoppingListItem.findUnique({ where: { id: laterById.id } }),
          db.shoppingListItem.findUnique({ where: { id: laterBySort.id } }),
        ]);

        // A removed row restarts from the added amount; its old quantity doesn't come back (mergedShoppingItemQuantity).
        expect(restored?.quantity).toBe(1);
        expect(restored?.deletedAt).toBeNull();
        expect(restored?.sortIndex).toBe(0);
        expect(sameSortLater?.quantity).toBe(20);
        expect(sameSortLater?.deletedAt).not.toBeNull();
        expect(laterSort?.quantity).toBe(10);
        expect(laterSort?.deletedAt).not.toBeNull();
      } finally {
        await restoreFullIdentityIndex();
      }
    });

    it("compatibility: coalesces recipe identities once in stepNum and ingredient id order", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Compatibility coalescing recipe",
          chefId: testUserId,
        },
      });
      await db.recipeStep.create({
        data: {
          id: "compat-coalesce-step-a-created-first",
          recipeId: recipe.id,
          stepNum: 2,
          description: "Created first but traversed second",
        },
      });
      await db.recipeStep.create({
        data: {
          id: "compat-coalesce-step-z-created-second",
          recipeId: recipe.id,
          stepNum: 1,
          description: "Created second but traversed first",
        },
      });

      const repeatedUnit = await db.unit.create({
        data: { name: `compat_coalesce_repeated_unit_${faker.string.numeric(10)}` },
      });
      const secondUnit = await db.unit.create({
        data: { name: `compat_coalesce_second_unit_${faker.string.numeric(10)}` },
      });
      const thirdUnit = await db.unit.create({
        data: { name: `compat_coalesce_third_unit_${faker.string.numeric(10)}` },
      });
      const repeatedRef = await db.ingredientRef.create({
        data: { name: `compat_coalesce_repeated_ref_${faker.string.numeric(10)}` },
      });
      const secondRef = await db.ingredientRef.create({
        data: { name: `compat_coalesce_second_ref_${faker.string.numeric(10)}` },
      });
      const thirdRef = await db.ingredientRef.create({
        data: { name: `compat_coalesce_third_ref_${faker.string.numeric(10)}` },
      });

      await db.ingredient.create({
        data: {
          id: "compat-coalesce-step2-a-repeat",
          recipeId: recipe.id,
          stepNum: 2,
          quantity: 4,
          unitId: repeatedUnit.id,
          ingredientRefId: repeatedRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-coalesce-step2-b-third",
          recipeId: recipe.id,
          stepNum: 2,
          quantity: 3,
          unitId: thirdUnit.id,
          ingredientRefId: thirdRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-coalesce-step1-a-second-created-first",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 2,
          unitId: secondUnit.id,
          ingredientRefId: secondRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-coalesce-step1-A-repeat-created-second",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1,
          unitId: repeatedUnit.id,
          ingredientRefId: repeatedRef.id,
        },
      });

      let result: Awaited<ReturnType<typeof action>> | undefined;
      let items: Awaited<ReturnType<typeof db.shoppingListItem.findMany>> = [];
      let repeatedMutationCount = 0;

      try {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "__ShoppingCompatMutationAudit_update"'
        );
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "__ShoppingCompatMutationAudit_insert"'
        );
        await db.$executeRawUnsafe('DROP TABLE IF EXISTS "__ShoppingCompatMutationAudit"');
        await db.$executeRawUnsafe(`
          CREATE TABLE "__ShoppingCompatMutationAudit" (
            "itemId" TEXT NOT NULL
          )
        `);
        await db.$executeRawUnsafe(`
          CREATE TRIGGER "__ShoppingCompatMutationAudit_insert"
          AFTER INSERT ON "ShoppingListItem"
          WHEN NEW."ingredientRefId" = '${repeatedRef.id}'
          BEGIN
            INSERT INTO "__ShoppingCompatMutationAudit" ("itemId") VALUES (NEW."id");
          END
        `);
        await db.$executeRawUnsafe(`
          CREATE TRIGGER "__ShoppingCompatMutationAudit_update"
          AFTER UPDATE ON "ShoppingListItem"
          WHEN NEW."ingredientRefId" = '${repeatedRef.id}'
          BEGIN
            INSERT INTO "__ShoppingCompatMutationAudit" ("itemId") VALUES (NEW."id");
          END
        `);
        const request = await createFormRequest(
          { intent: "addFromRecipe", recipeId: recipe.id },
          testUserId
        );
        result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);
        const shoppingList = await db.shoppingList.findUniqueOrThrow({
          where: { authorId: testUserId },
        });
        items = await db.shoppingListItem.findMany({
          where: { shoppingListId: shoppingList.id },
        });
        const auditRows = await db.$queryRawUnsafe<Array<{ mutationCount: bigint | number }>>(
          'SELECT COUNT(*) AS "mutationCount" FROM "__ShoppingCompatMutationAudit"'
        );
        repeatedMutationCount = Number(auditRows[0]?.mutationCount ?? 0);
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "__ShoppingCompatMutationAudit_update"'
        );
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "__ShoppingCompatMutationAudit_insert"'
        );
        await db.$executeRawUnsafe('DROP TABLE IF EXISTS "__ShoppingCompatMutationAudit"');
      }

      const byIngredient = new Map(items.map((item) => [item.ingredientRefId, item]));

      expect(result).toEqual({
        data: { success: true, intent: "addFromRecipe" },
        init: null,
        type: "DataWithResponseInit",
      });
      expect(items).toHaveLength(3);
      expect.soft(byIngredient.get(repeatedRef.id)).toMatchObject({ quantity: 5, sortIndex: 0 });
      expect.soft(byIngredient.get(secondRef.id)).toMatchObject({ quantity: 2, sortIndex: 1 });
      expect.soft(byIngredient.get(thirdRef.id)).toMatchObject({ quantity: 3, sortIndex: 2 });
      expect.soft(repeatedMutationCount).toBe(1);
    });

    it("compatibility: rejects a non-finite scaled product without partial writes", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Compatibility product overflow recipe",
          chefId: testUserId,
        },
      });
      await db.recipeStep.create({
        data: { recipeId: recipe.id, stepNum: 1, description: "Overflow product" },
      });
      const finiteUnit = await db.unit.create({
        data: { name: `compat_product_finite_unit_${faker.string.numeric(10)}` },
      });
      const overflowUnit = await db.unit.create({
        data: { name: `compat_product_overflow_unit_${faker.string.numeric(10)}` },
      });
      const finiteRef = await db.ingredientRef.create({
        data: { name: `compat_product_finite_ref_${faker.string.numeric(10)}` },
      });
      const overflowRef = await db.ingredientRef.create({
        data: { name: `compat_product_overflow_ref_${faker.string.numeric(10)}` },
      });
      await db.ingredient.create({
        data: {
          id: "compat-product-a-finite",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1,
          unitId: finiteUnit.id,
          ingredientRefId: finiteRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-product-z-overflow",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1e308,
          unitId: overflowUnit.id,
          ingredientRefId: overflowRef.id,
        },
      });

      const request = await createFormRequest(
        { intent: "addFromRecipe", recipeId: recipe.id, scaleFactor: "10" },
        testUserId
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toThrow();
      const shoppingList = await db.shoppingList.findUniqueOrThrow({
        where: { authorId: testUserId },
      });
      const items = await db.shoppingListItem.findMany({
        where: { shoppingListId: shoppingList.id },
      });

      expect(items).toHaveLength(0);
    });

    it("compatibility: rejects a non-finite coalesced sum without partial writes", async () => {
      const recipe = await db.recipe.create({
        data: {
          title: "Compatibility sum overflow recipe",
          chefId: testUserId,
        },
      });
      await db.recipeStep.create({
        data: { recipeId: recipe.id, stepNum: 1, description: "Overflow sum" },
      });
      const unit = await db.unit.create({
        data: { name: `compat_sum_unit_${faker.string.numeric(10)}` },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: `compat_sum_ref_${faker.string.numeric(10)}` },
      });
      await db.ingredient.create({
        data: {
          id: "compat-sum-a",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1e308,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-sum-b",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1e308,
          unitId: unit.id,
          ingredientRefId: ingredientRef.id,
        },
      });

      const request = await createFormRequest(
        { intent: "addFromRecipe", recipeId: recipe.id },
        testUserId
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toThrow();
      const shoppingList = await db.shoppingList.findUniqueOrThrow({
        where: { authorId: testUserId },
      });
      const items = await db.shoppingListItem.findMany({
        where: { shoppingListId: shoppingList.id },
      });

      expect(items).toHaveLength(0);
    });

    it("compatibility: rolls back the complete recipe add when a database write fails", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      const recipe = await db.recipe.create({
        data: {
          title: "Compatibility injected failure recipe",
          chefId: testUserId,
        },
      });
      await db.recipeStep.create({
        data: { recipeId: recipe.id, stepNum: 1, description: "Fail atomically" },
      });
      const firstUnit = await db.unit.create({
        data: { name: `compat_failure_first_unit_${faker.string.numeric(10)}` },
      });
      const secondUnit = await db.unit.create({
        data: { name: `compat_failure_second_unit_${faker.string.numeric(10)}` },
      });
      const firstRef = await db.ingredientRef.create({
        data: { name: `compat_failure_first_ref_${faker.string.numeric(10)}` },
      });
      const secondRef = await db.ingredientRef.create({
        data: { name: `compat_failure_second_ref_${faker.string.numeric(10)}` },
      });
      await db.ingredient.create({
        data: {
          id: "compat-failure-a",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 1,
          unitId: firstUnit.id,
          ingredientRefId: firstRef.id,
        },
      });
      await db.ingredient.create({
        data: {
          id: "compat-failure-b",
          recipeId: recipe.id,
          stepNum: 1,
          quantity: 2,
          unitId: secondUnit.id,
          ingredientRefId: secondRef.id,
        },
      });

      await db.$executeRawUnsafe(`
        CREATE TRIGGER "__ShoppingCompatInjectedFailure"
        BEFORE INSERT ON "ShoppingListItem"
        WHEN NEW."shoppingListId" = '${shoppingList.id}'
          AND (
            SELECT COUNT(*)
            FROM "ShoppingListItem"
            WHERE "shoppingListId" = NEW."shoppingListId"
          ) >= 1
        BEGIN
          SELECT RAISE(ABORT, 'compatibility-injected-shopping-write-failure');
        END
      `);

      let itemsAfterFailure: Awaited<ReturnType<typeof db.shoppingListItem.findMany>> = [];

      try {
        const request = await createFormRequest(
          { intent: "addFromRecipe", recipeId: recipe.id },
          testUserId
        );
        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: {},
          } as any)
        ).rejects.toThrow();
        itemsAfterFailure = await db.shoppingListItem.findMany({
          where: { shoppingListId: shoppingList.id },
        });
      } finally {
        await db.$executeRawUnsafe(
          'DROP TRIGGER IF EXISTS "__ShoppingCompatInjectedFailure"'
        );
      }

      expect(itemsAfterFailure).toHaveLength(0);
    });

    it("compatibility: rebuilds and retries the complete recipe transaction once after a uniqueness race", async () => {
      const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
      const recipe = await db.recipe.create({
        data: { title: "Compatibility web race recipe", chefId: testUserId },
      });
      await db.recipeStep.create({
        data: { recipeId: recipe.id, stepNum: 1, description: "Race atomically" },
      });
      const firstUnit = await db.unit.create({
        data: { name: `compat_web_race_first_unit_${faker.string.numeric(10)}` },
      });
      const secondUnit = await db.unit.create({
        data: { name: `compat_web_race_second_unit_${faker.string.numeric(10)}` },
      });
      const firstRef = await db.ingredientRef.create({
        data: { name: `compat_web_race_first_ref_${faker.string.numeric(10)}` },
      });
      const secondRef = await db.ingredientRef.create({
        data: { name: `compat_web_race_second_ref_${faker.string.numeric(10)}` },
      });
      await db.ingredient.createMany({
        data: [
          {
            id: "compat-web-race-a",
            recipeId: recipe.id,
            stepNum: 1,
            quantity: 2,
            unitId: firstUnit.id,
            ingredientRefId: firstRef.id,
          },
          {
            id: "compat-web-race-b",
            recipeId: recipe.id,
            stepNum: 1,
            quantity: 3,
            unitId: secondUnit.id,
            ingredientRefId: secondRef.id,
          },
        ],
      });

      const client = db as any;
      const originalTransaction = client.$transaction.bind(client);
      const transactionOperationSets: unknown[][] = [];
      vi.spyOn(client, "$transaction").mockImplementation(async (input: unknown, ...rest: unknown[]) => {
        if (!Array.isArray(input)) {
          throw new Error("Expected an operation-array transaction");
        }
        transactionOperationSets.push(input);
        if (transactionOperationSets.length === 1) {
          await db.shoppingListItem.create({
            data: {
              id: "compat-web-race-winner",
              shoppingListId: shoppingList.id,
              ingredientRefId: firstRef.id,
              unitId: firstUnit.id,
              quantity: 4,
              sortIndex: 0,
            },
          });
        }
        return originalTransaction(input, ...rest);
      });

      const request = await createFormRequest(
        { intent: "addFromRecipe", recipeId: recipe.id },
        testUserId
      );
      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(response).toEqual({ data: { success: true, intent: "addFromRecipe" }, init: null, type: "DataWithResponseInit" });
      expect(transactionOperationSets.map((operations) => operations.length)).toEqual([2, 2]);
      expect(transactionOperationSets[1]).not.toBe(transactionOperationSets[0]);
      expect(transactionOperationSets[1][0]).not.toBe(transactionOperationSets[0][0]);
      expect(transactionOperationSets[1][1]).not.toBe(transactionOperationSets[0][1]);
      await expect(
        db.shoppingListItem.findMany({
          where: { shoppingListId: shoppingList.id },
          orderBy: [{ sortIndex: "asc" }, { id: "asc" }],
        })
      ).resolves.toEqual([
        expect.objectContaining({
          id: "compat-web-race-winner",
          ingredientRefId: firstRef.id,
          quantity: 6,
        }),
        expect.objectContaining({
          ingredientRefId: secondRef.id,
          quantity: 3,
        }),
      ]);
    });

    it("should do nothing when recipeId is not provided", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        { intent: "addFromRecipe" },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      // Returns success even when no action taken (no recipeId provided)
      expect(result).toEqual({ data: { success: true, intent: "addFromRecipe" }, init: null, type: "DataWithResponseInit" });
    });

    it("should throw 404 when recipe does not exist", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        {
          intent: "addFromRecipe",
          recipeId: "nonexistent-recipe-id",
        },
        testUserId
      );

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });
  });

  describe("action - addItem edge cases", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should add item with unit", async () => {
      const ingredientName = "eggs_" + faker.string.numeric(10);
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: ingredientName,
          quantity: "12",
          unitName: "pieces_" + faker.string.numeric(10),
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true, unit: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].quantity).toBe(12);
      expect(shoppingList?.items[0].unitId).not.toBeNull();
    });

    it("should add item without quantity (but with unit)", async () => {
      const ingredientName = "avocados_" + faker.string.numeric(10);
      const unitName = "whole_" + faker.string.numeric(10);
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: ingredientName,
          unitName: unitName,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: {
          items: {
            include: { ingredientRef: true },
          },
        },
      });

      expect(shoppingList?.items).toHaveLength(1);
      expect(shoppingList?.items[0].quantity).toBeNull();
      expect(shoppingList?.items[0].ingredientRef.name).toBe(ingredientName.toLowerCase());
    });

    it("should do nothing when ingredientName is empty", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "",
          quantity: "5",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: { items: true },
      });

      expect(shoppingList?.items).toHaveLength(0);
    });

    it("should update existing item quantity when quantity is not provided for new add", async () => {
      // Create initial shopping list and item
      // Note: names must be lowercase to match how the action normalizes them
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientName = ("tomatoes_" + faker.string.numeric(10)).toLowerCase();
      const unitName = ("lbs_" + faker.string.numeric(10)).toLowerCase();

      const ingredientRef = await db.ingredientRef.create({
        data: { name: ingredientName },
      });

      const unit = await db.unit.create({
        data: { name: unitName },
      });

      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 5,
        },
      });

      // Add same item again without quantity (same unit - action normalizes to lowercase)
      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: ingredientName,
          unitName: unitName,
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const updatedList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: { items: true },
      });

      // Should still be 1 item with same quantity (no quantity added)
      expect(updatedList?.items).toHaveLength(1);
      expect(updatedList?.items[0].quantity).toBe(5);
    });

    it("should reactivate a checked manual item as unchecked when adding it again", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientName = ("checked_restore_" + faker.string.numeric(10)).toLowerCase();
      const unitName = ("bunch_" + faker.string.numeric(10)).toLowerCase();
      const ingredientRef = await db.ingredientRef.create({ data: { name: ingredientName } });
      const unit = await db.unit.create({ data: { name: unitName } });

      const existingItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 1,
          checked: true,
          checkedAt: new Date(),
          sortIndex: 0,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName,
          unitName,
          quantity: "2",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const restored = await db.shoppingListItem.findUnique({
        where: { id: existingItem.id },
      });

      expect(restored?.quantity).toBe(3);
      expect(restored?.checked).toBe(false);
      expect(restored?.checkedAt).toBeNull();
      expect(restored?.deletedAt).toBeNull();
      expect(restored?.sortIndex).toBe(1);
    });

    it("should restore a soft-deleted manual item at the end of the active list", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const activeRef = await db.ingredientRef.create({
        data: { name: "active_restore_anchor_" + faker.string.numeric(10) },
      });
      await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: activeRef.id,
          sortIndex: 0,
        },
      });

      const ingredientName = ("deleted_restore_" + faker.string.numeric(10)).toLowerCase();
      const unitName = ("bag_" + faker.string.numeric(10)).toLowerCase();
      const ingredientRef = await db.ingredientRef.create({ data: { name: ingredientName } });
      const unit = await db.unit.create({ data: { name: unitName } });

      const deletedItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          unitId: unit.id,
          quantity: 4,
          checked: true,
          checkedAt: new Date(),
          deletedAt: new Date(),
          sortIndex: 0,
        },
      });

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName,
          unitName,
          quantity: "1",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const restored = await db.shoppingListItem.findUnique({
        where: { id: deletedItem.id },
      });

      // A removed row restarts from the added amount; its old quantity doesn't come back (mergedShoppingItemQuantity).
      expect(restored?.quantity).toBe(1);
      expect(restored?.checked).toBe(false);
      expect(restored?.checkedAt).toBeNull();
      expect(restored?.deletedAt).toBeNull();
      expect(restored?.sortIndex).toBe(1);
    });
  });

  describe("action - toggleCheck edge cases", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should do nothing when itemId is not provided", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        { intent: "toggleCheck" },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      // Returns success even when no action taken (no itemId provided)
      expect(result).toEqual({ data: { success: true }, init: null, type: "DataWithResponseInit" });
    });

    it("should do nothing when item does not exist", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        {
          intent: "toggleCheck",
          itemId: "nonexistent-item-id",
          nextChecked: "true",
        },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      // Returns success even when no action taken (item not found)
      expect(result).toEqual({ data: { success: true }, init: null, type: "DataWithResponseInit" });
    });

    it("should not toggle another user's shopping-list item", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });
      const otherUser = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.numeric(10),
        "testPassword123"
      );
      const otherShoppingList = await db.shoppingList.create({
        data: { authorId: otherUser.id },
      });
      const ingredientRef = await db.ingredientRef.create({
        data: { name: "other_toggle_" + faker.string.numeric(10) },
      });
      const otherItem = await db.shoppingListItem.create({
        data: {
          shoppingListId: otherShoppingList.id,
          ingredientRefId: ingredientRef.id,
          checked: false,
          checkedAt: null,
        },
      });

      const request = await createFormRequest(
        {
          intent: "toggleCheck",
          itemId: otherItem.id,
          nextChecked: "true",
        },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const unchangedItem = await db.shoppingListItem.findUnique({
        where: { id: otherItem.id },
      });
      expect(result).toEqual({ data: { success: true }, init: null, type: "DataWithResponseInit" });
      expect(unchangedItem?.checked).toBe(false);
      expect(unchangedItem?.checkedAt).toBeNull();
    });

    it("should toggle checked item back to unchecked", async () => {
      const shoppingList = await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const ingredientRef = await db.ingredientRef.create({
        data: { name: "toggle_back_" + faker.string.numeric(10) },
      });

      const item = await db.shoppingListItem.create({
        data: {
          shoppingListId: shoppingList.id,
          ingredientRefId: ingredientRef.id,
          checked: true,
          checkedAt: new Date(),
        },
      });

      const request = await createFormRequest(
        {
          intent: "toggleCheck",
          itemId: item.id,
          nextChecked: "false",
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const updatedItem = await db.shoppingListItem.findUnique({
        where: { id: item.id },
      });

      expect(updatedItem?.checked).toBe(false);
      expect(updatedItem?.checkedAt).toBeNull();
    });

    // A flip with no target state, run twice after a lost answer, would undo itself; the page
    // always says which state it sets, so a request that does not is refused and writes nothing.
    it.each([[undefined], ["yes"]])("refuses a toggle whose target state is %s, leaving the item as it was", async (nextChecked) => {
      const shoppingList = await db.shoppingList.create({ data: { authorId: testUserId } });
      const ingredientRef = await db.ingredientRef.create({ data: { name: "no_target_" + faker.string.numeric(10) } });
      const item = await db.shoppingListItem.create({
        data: { shoppingListId: shoppingList.id, ingredientRefId: ingredientRef.id, checked: false },
      });

      const request = await createFormRequest(
        { intent: "toggleCheck", itemId: item.id, ...(nextChecked ? { nextChecked } : {}) },
        testUserId
      );
      const result = await action({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result).toMatchObject({ data: { errors: { toggle: "Say whether the item is checked." } }, init: { status: 400 } });
      expect(await db.shoppingListItem.findUnique({ where: { id: item.id } })).toMatchObject({ checked: false, checkedAt: null });
    });
  });

  describe("action - unknown intent", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should return null for unknown intent", async () => {
      await db.shoppingList.create({
        data: { authorId: testUserId },
      });

      const request = await createFormRequest(
        { intent: "unknownIntent" },
        testUserId
      );

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result).toBeNull();
    });
  });

  describe("action - creates shopping list if not exists", () => {
    async function createFormRequest(
      formFields: Record<string, string>,
      userId?: string
    ): Promise<UndiciRequest> {
      const formData = new UndiciFormData();
      for (const [key, value] of Object.entries(formFields)) {
        formData.append(key, value);
      }

      const headers = new Headers();

      if (userId) {
        const session = await sessionStorage.getSession();
        session.set("userId", userId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];
        headers.set("Cookie", cookieValue);
      }

      return new UndiciRequest("http://localhost:3000/shopping-list", {
        method: "POST",
        body: formData,
        headers,
      });
    }

    it("should create shopping list when adding item if none exists", async () => {
      // Ensure no shopping list exists
      const existingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
      });
      expect(existingList).toBeNull();

      const request = await createFormRequest(
        {
          intent: "addItem",
          ingredientName: "new_list_item_" + faker.string.numeric(10),
          quantity: "1",
          unitName: "unit_" + faker.string.numeric(10),
        },
        testUserId
      );

      await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const shoppingList = await db.shoppingList.findUnique({
        where: { authorId: testUserId },
        include: { items: true },
      });

      expect(shoppingList).not.toBeNull();
      expect(shoppingList?.items).toHaveLength(1);
    });
  });

  describe("parseShoppingItemFallback", () => {
    it("parses quantity/unit/ingredient from standard text", () => {
      expect(parseShoppingItemFallback("2 lbs chicken breast")).toMatchObject({
        quantity: "2",
        unitName: "lbs",
        ingredientName: "chicken breast",
        isAmbiguous: false,
      });
    });

    it("parses dozen phrasing", () => {
      expect(parseShoppingItemFallback("a dozen eggs")).toMatchObject({
        quantity: "12",
        unitName: "whole",
        ingredientName: "eggs",
        isAmbiguous: false,
      });
    });

    it.each(["2% milk", "00 flour", "12 grain bread", "93/7 ground beef", "15 bean soup mix"])("asks how much when the number names the food: %j", (text) => {
      expect(parseShoppingItemFallback(text)).toMatchObject({ quantity: "", ingredientName: text, isAmbiguous: true });
    });

    it("flags ambiguous text without quantity", () => {
      expect(parseShoppingItemFallback("olive oil")).toMatchObject({
        quantity: "",
        unitName: "",
        ingredientName: "olive oil",
        isAmbiguous: true,
      });
    });

    it("should parse mixed fractions, simple fractions, and whole-count items", () => {
      expect(parseShoppingItemFallback("1 1/2 cups oats")).toMatchObject({
        quantity: "1.5",
        unitName: "cups",
        ingredientName: "oats",
        isAmbiguous: false,
      });
      expect(parseShoppingItemFallback("1/2 tsp salt")).toMatchObject({
        quantity: "0.5",
        unitName: "tsp",
        ingredientName: "salt",
        isAmbiguous: false,
      });
      expect(parseShoppingItemFallback("2 apples")).toMatchObject({
        quantity: "2",
        unitName: "whole",
        ingredientName: "apples",
        isAmbiguous: false,
      });
    });

    it.each([
      ["6 whole granny smith apples", "6", "granny smith apples"],
      ["1 whole egg", "1", "egg"],
      ["a dozen whole eggs", "12", "eggs"],
    ])('does not repeat a counting "whole" in the name: %j', (text, quantity, ingredientName) => {
      expect(parseShoppingItemFallback(text)).toMatchObject({ quantity, unitName: "whole", ingredientName, isAmbiguous: false });
    });

    it.each(["2 whole", "a dozen whole"])("asks about an amount with no food: %j", (text) => {
      expect(parseShoppingItemFallback(text)).toMatchObject({ quantity: "", ingredientName: text, isAmbiguous: true });
    });

    it.each([
      ["1 bell pepper", "1", "whole", "bell pepper"],
      ["1 red onion", "1", "whole", "red onion"],
      ["1 green chile", "1", "whole", "green chile"],
      ["2 cloves garlic", "2", "cloves", "garlic"],
      ["3 large eggs", "3", "large", "eggs"],
      ["1 pinch of salt", "1", "pinch", "salt"],
      ["2 Tbsp. olive oil", "2", "Tbsp", "olive oil"],
      ["1 can of chickpeas", "1", "can", "chickpeas"],
      ["4 sweet potatoes", "4", "whole", "sweet potatoes"],
      ["2 whole wheat tortillas", "2", "whole", "whole wheat tortillas"],
      ["1 whole bean coffee", "1", "whole", "whole bean coffee"],
      ["5 whole cloves", "5", "whole", "whole cloves"],
      ["2 whole cloves garlic", "2", "cloves", "garlic"],
      ["3 whole large eggs", "3", "large", "eggs"],
      ["1 pound cake", "1", "whole", "pound cake"],
      ["2 pound cake flour", "2", "pound", "cake flour"],
      ["2 cups 2% milk", "2", "cups", "2% milk"],
    ])("keeps a word that isn't a unit in the name: %j", (text, quantity, unitName, ingredientName) => {
      expect(parseShoppingItemFallback(text)).toMatchObject({ quantity, unitName, ingredientName, isAmbiguous: false });
    });

    it("leaves a unit with nothing after it as the name", () => {
      expect(parseShoppingItemFallback("2 cups")).toMatchObject({
        quantity: "2",
        unitName: "whole",
        ingredientName: "cups",
        isAmbiguous: false,
      });
    });

    it("should flag empty and invalid quantity text as ambiguous", () => {
      expect(parseShoppingItemFallback("   ")).toMatchObject({
        quantity: "",
        unitName: "",
        ingredientName: "",
        isAmbiguous: true,
        originalText: "   ",
      });
      expect(parseShoppingItemFallback("1/0 cup flour")).toMatchObject({
        quantity: "",
        unitName: "",
        ingredientName: "1/0 cup flour",
        isAmbiguous: true,
      });
      expect(parseShoppingItemFallback("1 1/0 cup flour")).toMatchObject({
        quantity: "",
        unitName: "",
        ingredientName: "1 1/0 cup flour",
        isAmbiguous: true,
      });
      expect(__internal__.parseFractionToken("not-a-number")).toBeNull();
    });
  });
});
