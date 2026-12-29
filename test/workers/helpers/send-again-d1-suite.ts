import { env } from "cloudflare:test";
import type { PrismaClient } from "@prisma/client";
import { beforeAll, describe, expect, it } from "vitest";

import { d1HouseholdStore } from "../../../app/domains/households-and-identity";
import { d1SmartCookbookStore } from "../../../app/domains/kitchen/adapters/d1-smart-cookbook-store";
import { d1HouseholdListStore } from "../../../app/domains/pantry-and-shopping";
import { getDb } from "../../../app/lib/db.server";
import { sentForm } from "../../../app/lib/d1-write-retry.server";
import { createRecipeDraft } from "../../../app/lib/recipe-create.server";
import { createServerInvite, serverInviteStatus } from "../../../app/lib/server-access.server";
import { applyRepositoryMigrations } from "./repository-migrations";

// Forms sent twice, against Wrangler's real D1 (workerd): the create's own SQL lets one send of a form write, and an
// invite made again keeps its one row.

const COOK = "send-again-cook";
const NOW = new Date("2026-01-01T00:00:00.000Z");

let prisma: PrismaClient;

function database(): D1Database {
  return env.DB as D1Database;
}

async function ids(table: string, column: string): Promise<string[]> {
  const { results } = await database().prepare(`SELECT "id" FROM "${table}" WHERE "${column}" = ?`).bind(COOK).all<{ id: string }>();
  return results.map((row) => row.id);
}

/** One form sent twice with a word changed in between. */
async function sentTwice(kind: string) {
  const form = (title: string) => {
    const body = new FormData();
    body.set("token", `send-again-token-${kind}`);
    body.set("title", title);
    return sentForm(kind, COOK, body, "token");
  };
  return [await form("First"), await form("Second")] as const;
}

describe("a form sent again on Wrangler D1", () => {
  beforeAll(async () => {
    await applyRepositoryMigrations(database());
    prisma = await getDb({ DB: database() });
    await prisma.user.create({ data: { id: COOK, email: `${COOK}@example.com`, username: "send_again_cook" } });
  });

  it("writes one recipe when the words changed", async () => {
    const [first, second] = await sentTwice("recipe");
    const draft = { description: null, servings: null, chefId: COOK, steps: [] };

    await createRecipeDraft(prisma, { ...draft, ...first, title: "Send Again First" }, database());
    await expect(createRecipeDraft(prisma, { ...draft, ...second, title: "Send Again Second" }, database())).rejects.toThrow();

    expect(await ids("Recipe", "chefId")).toEqual([first.id]);
  });

  it("writes one smart cookbook when the words changed", async () => {
    const [first, second] = await sentTwice("smart-cookbook");
    const store = d1SmartCookbookStore(database());

    expect(await store.create(COOK, "Send Again First", [], first)).toMatchObject({ ok: true });
    expect(await store.create(COOK, "Send Again Second", [], second)).toEqual({ ok: false, reason: "taken" });

    expect(await ids("SmartCookbook", "ownerId")).toEqual([first.id]);
  });

  it("writes one household and one list when the words changed", async () => {
    const [household, changedHousehold] = await sentTwice("household");
    const households = d1HouseholdStore(database());
    await households.insertHousehold({ ...household, name: "First", ownerId: COOK, now: NOW });
    await households.insertHousehold({ ...changedHousehold, name: "Second", ownerId: COOK, now: NOW });

    const [list, changedList] = await sentTwice("household-list");
    const lists = d1HouseholdListStore(database());
    await lists.insertList({ ...list, householdId: household.id, name: "First", createdById: COOK, now: NOW });
    await lists.insertList({ ...changedList, householdId: household.id, name: "Second", createdById: COOK, now: NOW });

    expect(await ids("Household", "createdById")).toEqual([household.id]);
    expect(await households.householdsFor(COOK)).toHaveLength(1);
    expect(await ids("HouseholdList", "createdById")).toEqual([list.id]);
  });

  it("gives a household link made again a new token, and leaves a mailed invite its own", async () => {
    const [{ id: householdId }] = await sentTwice("household");
    const households = d1HouseholdStore(database());
    const expiresAt = new Date(NOW.getTime() + 60_000);
    const link = { id: "send-again-link", householdId, role: "member" as const, usesLeft: 1, email: null, expiresAt };
    const mailed = { ...link, id: "send-again-mailed", email: "guest@example.com" };
    const hash = async (id: string) =>
      (await database().prepare(`SELECT "tokenHash" FROM "HouseholdInvite" WHERE "id" = ?`).bind(id).first<{ tokenHash: string }>())!.tokenHash;

    expect(await households.insertInvite(link, { createdById: COOK, tokenHash: "send-again-link-1", now: NOW })).toBe(true);
    expect(await households.insertInvite(link, { createdById: COOK, tokenHash: "send-again-link-2", now: NOW })).toBe(true);
    expect(await households.insertInvite(mailed, { createdById: COOK, tokenHash: "send-again-mail-1", now: NOW })).toBe(true);
    expect(await households.insertInvite(mailed, { createdById: COOK, tokenHash: "send-again-mail-2", now: NOW })).toBe(false);

    expect(await hash(link.id)).toBe("send-again-link-2");
    expect(await hash(mailed.id)).toBe("send-again-mail-1");
  });

  it("makes one server invite, whose last link is the one that works", async () => {
    const first = await createServerInvite(prisma, COOK, NOW, "send-again-invite");
    const second = await createServerInvite(prisma, COOK, NOW, "send-again-invite");

    expect(await ids("ServerInvite", "createdById")).toEqual(["send-again-invite"]);
    expect(await serverInviteStatus(prisma, first.token, NOW)).toBe("unknown");
    expect(await serverInviteStatus(prisma, second.token, NOW)).toBe("valid");
  });
});
