import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLocalDb } from "~/lib/db.server";
import {
  fanoutFellowChefOriginCook,
  type FanoutFellowChefOriginCookDeps,
} from "~/lib/notification-fanout.server";
import type { PostHogServerConfig } from "~/lib/analytics-server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";

const VAPID = {
  publicKey: "pub",
  privateKey: "priv",
  subject: "mailto:test@example.com",
};

const POSTHOG_ENABLED: PostHogServerConfig = {
  enabled: true,
  key: "ph_test",
  host: "https://posthog.example",
};

function postHogFetchSpy() {
  return vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
}

function postHogBodies(
  fetchImpl: typeof fetch,
): Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> {
  return (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([, init]) =>
    JSON.parse((init as RequestInit).body as string),
  );
}

function makeDeps(
  overrides?: Partial<FanoutFellowChefOriginCookDeps>,
): FanoutFellowChefOriginCookDeps {
  return {
    vapid: VAPID,
    waitUntil: vi.fn((p: Promise<unknown>) => {
      void p;
    }),
    sendPush: vi.fn(async () => ({
      status: "delivered" as const,
      httpStatus: 201,
      providerEndpoint: "x",
    })),
    ...overrides,
  };
}

async function createUser() {
  const db = await getLocalDb();
  const t = createTestUser();
  return db.user.create({
    data: {
      email: t.email,
      username: t.username,
      hashedPassword: t.hashedPassword,
      salt: t.salt,
    },
  });
}

describe("fanoutFellowChefOriginCook", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });
  afterEach(async () => {
    await cleanupDatabase();
  });

  type User = Awaited<ReturnType<typeof createUser>>;

  async function originCook(spooner: User, visibility = "public") {
    const db = await getLocalDb();
    const recipe = await db.recipe.create({ data: { title: "New Dish", chefId: spooner.id, visibility } });
    const result = await fanoutFellowChefOriginCook(
      db,
      { spoonerId: spooner.id, recipeId: recipe.id, recipeTitle: "New Dish", spoonerUsername: spooner.username },
      makeDeps(),
    );
    const events = await db.notificationEvent.findMany({ where: { kind: "fellow_chef_origin_cook" } });
    return { recipe, result, events, notified: events.map((event) => event.recipientId).sort() };
  }

  async function cooksFrom(cook: User, chef: User) {
    const db = await getLocalDb();
    const recipe = await db.recipe.create({ data: { title: "Older Dish", chefId: chef.id } });
    await db.recipeSpoon.create({ data: { chefId: cook.id, recipeId: recipe.id, note: "yum" } });
  }

  it("notifies the chefs who have cooked, forked or saved the spooner's recipes", async () => {
    const db = await getLocalDb();
    const [spooner, cooked, forked, saved] = [await createUser(), await createUser(), await createUser(), await createUser()];
    const older = await db.recipe.create({ data: { title: "Older Dish", chefId: spooner.id } });
    await db.recipeSpoon.create({ data: { chefId: cooked.id, recipeId: older.id, note: "yum" } });
    await db.recipe.create({ data: { title: "Fork", chefId: forked.id, sourceRecipeId: older.id } });
    const cookbook = await db.cookbook.create({ data: { title: "Favourites", authorId: saved.id } });
    await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: older.id, addedById: saved.id } });

    const { recipe, result, events, notified } = await originCook(spooner);

    expect(result.recipientsNotified).toBe(3);
    expect(notified).toEqual([cooked.id, forked.id, saved.id].sort());
    for (const event of events) {
      expect(JSON.parse(event.payload)).toEqual(
        expect.objectContaining({ recipeId: recipe.id, recipeTitle: "New Dish", spoonerUsername: spooner.username }),
      );
    }
  });

  it("does not notify a chef only because the spooner cooked their recipe", async () => {
    const [spooner, chef] = [await createUser(), await createUser()];
    await cooksFrom(spooner, chef);

    const { result, notified } = await originCook(spooner);

    expect(result.recipientsNotified).toBe(0);
    expect(notified).toEqual([]);
  });

  it("tells nobody about a private recipe, a housemate included", async () => {
    const db = await getLocalDb();
    const [spooner, housemate] = [await createUser(), await createUser()];
    await cooksFrom(housemate, spooner);
    await db.household.create({
      data: { name: "Our kitchen", members: { create: [{ userId: spooner.id, role: "owner" }, { userId: housemate.id, role: "member" }] } },
    });

    expect((await originCook(spooner, "private")).notified).toEqual([]);
  });

  it("tells only housemates about a household recipe", async () => {
    const db = await getLocalDb();
    const [spooner, housemate, outsider] = [await createUser(), await createUser(), await createUser()];
    await cooksFrom(housemate, spooner);
    await cooksFrom(outsider, spooner);
    await db.household.create({
      data: { name: "Our kitchen", members: { create: [{ userId: spooner.id, role: "owner" }, { userId: housemate.id, role: "member" }] } },
    });

    const { result, notified } = await originCook(spooner, "household");

    expect(result.recipientsNotified).toBe(1);
    expect(notified).toEqual([housemate.id]);
  });

  it("returns recipientsNotified=0 when listKitchenVisitors throws (errors isolated)", async () => {
    const spooner = await createUser();
    const db = await getLocalDb();
    const recipe = await db.recipe.create({
      data: { title: "Boom", chefId: spooner.id },
    });
    const listMock = vi.fn(async () => {
      throw new Error("boom");
    });
    const result = await fanoutFellowChefOriginCook(
      db,
      {
        spoonerId: spooner.id,
        recipeId: recipe.id,
        recipeTitle: "Boom",
        spoonerUsername: "spooner",
      },
      makeDeps({ listKitchenVisitors: listMock }),
    );
    expect(result.recipientsNotified).toBe(0);
    expect(await db.notificationEvent.count()).toBe(0);
  });

  it("caps fan-out at 100 recipients (passes limit:100 to listKitchenVisitors) and skips the spooner", async () => {
    // Verifies the limit param is wired. We assert via a stubbed listKitchenVisitors.
    const spooner = await createUser();
    const fellow1 = await createUser();
    const fellow2 = await createUser();
    const fellow3 = await createUser();
    const db = await getLocalDb();
    const recipe = await db.recipe.create({
      data: { title: "Limited", chefId: spooner.id },
    });
    const listMock = vi.fn(async () => ({
      rows: [
        {
          chefId: spooner.id,
          username: spooner.username,
          photoUrl: null,
          interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 0 },
          latestInteractionAt: new Date(),
        },
        {
          chefId: fellow1.id,
          username: fellow1.username,
          photoUrl: null,
          interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 0 },
          latestInteractionAt: new Date(),
        },
        {
          chefId: fellow2.id,
          username: fellow2.username,
          photoUrl: null,
          interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 0 },
          latestInteractionAt: new Date(),
        },
        {
          chefId: fellow3.id,
          username: fellow3.username,
          photoUrl: null,
          interactionCounts: { spoons: 1, forks: 0, cookbookSaves: 0 },
          latestInteractionAt: new Date(),
        },
      ],
      total: 4,
    }));
    const result = await fanoutFellowChefOriginCook(
      db,
      {
        spoonerId: spooner.id,
        recipeId: recipe.id,
        recipeTitle: "Limited",
        spoonerUsername: "spooner",
      },
      makeDeps({ listKitchenVisitors: listMock }),
    );
    expect(listMock).toHaveBeenCalledTimes(1);
    const call = listMock.mock.calls[0];
    expect(call[1]).toBe(spooner.id);
    expect(call[2]).toEqual({ limit: 100 });
    expect(result.recipientsNotified).toBe(3);
  });
});

describe("fanoutFellowChefOriginCook — telemetry capture (M3)", () => {
  let origFetch: typeof globalThis.fetch;
  let phFetch: ReturnType<typeof postHogFetchSpy>;

  beforeEach(async () => {
    await cleanupDatabase();
    origFetch = globalThis.fetch;
    phFetch = postHogFetchSpy();
    globalThis.fetch = phFetch;
  });
  afterEach(async () => {
    globalThis.fetch = origFetch;
    await cleanupDatabase();
  });

  it("captures the swallowed fan-out failure via waitUntil when postHogConfig is set", async () => {
    const spooner = await createUser();
    const db = await getLocalDb();
    const recipe = await db.recipe.create({ data: { title: "Boom", chefId: spooner.id } });
    const listMock = vi.fn(async () => {
      throw new Error("listKitchenVisitors D1 boom");
    });
    const tasks: Promise<unknown>[] = [];

    const result = await fanoutFellowChefOriginCook(
      db,
      {
        spoonerId: spooner.id,
        recipeId: recipe.id,
        recipeTitle: "Boom",
        spoonerUsername: "spooner",
      },
      {
        vapid: VAPID,
        postHogConfig: POSTHOG_ENABLED,
        waitUntil: (p) => tasks.push(p),
        listKitchenVisitors: listMock,
      },
    );
    expect(result.recipientsNotified).toBe(0);
    await Promise.all(tasks);

    const capture = postHogBodies(phFetch).find(
      (b) => b.event === "$exception" && b.properties.phase === "fanout",
    );
    expect(capture).toBeDefined();
    expect(capture!.distinct_id).toBe(spooner.id);
    expect(capture!.properties.recipeId).toBe(recipe.id);
    expect(capture!.properties.kind).toBe("fellow_chef_origin_cook");
  });

  it("captures inline (no waitUntil) when the fan-out fails", async () => {
    const spooner = await createUser();
    const db = await getLocalDb();
    const recipe = await db.recipe.create({ data: { title: "Boom2", chefId: spooner.id } });
    const listMock = vi.fn(async () => {
      throw new Error("boom2");
    });

    const result = await fanoutFellowChefOriginCook(
      db,
      {
        spoonerId: spooner.id,
        recipeId: recipe.id,
        recipeTitle: "Boom2",
        spoonerUsername: "spooner",
      },
      {
        vapid: VAPID,
        postHogConfig: POSTHOG_ENABLED,
        // no waitUntil — capture is voided inline.
        listKitchenVisitors: listMock,
      },
    );
    expect(result.recipientsNotified).toBe(0);
    await new Promise((r) => setTimeout(r, 0));

    const capture = postHogBodies(phFetch).find(
      (b) => b.event === "$exception" && b.properties.phase === "fanout",
    );
    expect(capture).toBeDefined();
  });

  it("does NOT capture when postHogConfig is absent (no-op, errors still isolated)", async () => {
    const spooner = await createUser();
    const db = await getLocalDb();
    const recipe = await db.recipe.create({ data: { title: "Boom3", chefId: spooner.id } });
    const listMock = vi.fn(async () => {
      throw new Error("boom3");
    });

    const result = await fanoutFellowChefOriginCook(
      db,
      {
        spoonerId: spooner.id,
        recipeId: recipe.id,
        recipeTitle: "Boom3",
        spoonerUsername: "spooner",
      },
      {
        vapid: VAPID,
        // no postHogConfig.
        waitUntil: vi.fn((p: Promise<unknown>) => {
          void p;
        }),
        listKitchenVisitors: listMock,
      },
    );
    expect(result.recipientsNotified).toBe(0);
    expect(phFetch).not.toHaveBeenCalled();
  });
});
