// @vitest-environment node
// Households over the API: an app keeps its own copy, changes it offline and sends the changes later, by the pages' rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { OBJECTIONABLE_TERMS } from "~/lib/objectionable-terms";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { createTestUser, getOrCreateIngredientRef, getOrCreateUnit } from "../utils";

// The fake D1 holds the dates Prisma's own SQLite engine wrote, which its D1 adapter can't read. So Prisma reads the
// test database itself, and the households' own D1 statements run on the fake.
vi.mock("~/lib/route-platform.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/route-platform.server")>();
  const { getLocalDb } = await import("~/lib/db.server");
  return { ...actual, getRequestDb: getLocalDb };
});

const { action, loader } = await import("~/routes/api.v1.$");

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

const BAD_WORD = OBJECTIONABLE_TERMS[0]!;

describe("API v1 households", () => {
  let d1: SqliteD1;
  let sent = 0;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function signedIn(user: { photoUrl?: string } = {}) {
    const cook = await db.user.create({ data: { ...createTestUser(), ...user } });
    const { token } = await createApiCredential(db, cook.id, "Home app", { scopes: ["kitchen:read", "kitchen:write", "shopping_list:write"] });
    const raw = async (method: string, path: string, body?: Json, env: unknown = { DB: d1.binding }) => {
      const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }) as unknown as Request;
      const args = { request, params: { "*": path.split("?")[0] }, context: { cloudflare: { env } } } as never;
      const response = await (method === "GET" ? loader : action)(args);
      const answer = (await response.json()) as Json;
      return { status: response.status, data: answer.data as Json, error: answer.error as Json };
    };
    /** A write with a clientMutationId of its own. */
    const write = (method: string, path: string, body: Json = {}) => {
      sent += 1;
      return raw(method, path, { clientMutationId: `change-${sent}`, ...body });
    };
    const read = async () => (await raw("GET", "households")).data as Json;
    return { cook, raw, write, read };
  }

  /** A household with an owner, someone who joined it by link in `role`, and a list with one item on it. */
  async function sharedHome(role = "member") {
    const owner = await signedIn({ photoUrl: "/photos/owner.jpg" });
    const guest = await signedIn();
    const { data: { household: { id } } } = await owner.write("POST", "households", { name: " Home " });
    const home = `households/${id}`;
    const { data: { invite } } = await owner.write("POST", `${home}/invites`, { role });
    await guest.write("POST", "household-invites/accept", { inviteUrl: invite.url });
    const { data: { listId } } = await owner.write("POST", `${home}/lists`, { name: "Groceries" });
    const list = `${home}/lists/${listId}`;
    const { data: { itemId } } = await owner.write("POST", `${list}/items`, { text: "2 lemons" });
    return { owner, guest, id, home, listId, list, itemId };
  }

  it("answers the whole household at once, to each person as they may see it, and says when nothing changed", async () => {
    const { owner, guest, id, home, listId, itemId } = await sharedHome();
    await owner.write("POST", `${home}/invites`, { role: "viewer" });
    await owner.write("POST", `${home}/lists`, { name: "Party" });
    const first = await owner.read();
    expect(first).toEqual({
      changed: true,
      version: expect.stringMatching(/^[0-9a-f]{16}$/),
      households: [{
        id,
        version: expect.any(String),
        name: "Home",
        myRole: "owner",
        members: [
          { userId: owner.cook.id, version: expect.any(String), username: owner.cook.username, photoUrl: "https://spoonjoy.app/photos/owner.jpg", role: "owner" },
          { userId: guest.cook.id, version: expect.any(String), username: guest.cook.username, photoUrl: null, role: "member" },
        ],
        invites: [{ id: expect.any(String), role: "viewer", email: null, expiresAt: expect.any(String) }],
        lists: [
          { id: listId, version: expect.any(String), name: "Groceries", canDelete: true, items: [{ id: itemId, text: "2 lemons", checked: false, addedBy: owner.cook.username }] },
          { id: expect.any(String), version: expect.any(String), name: "Party", canDelete: true, items: [] },
        ],
      }],
    });
    expect((await guest.read()).households).toMatchObject([{ id, myRole: "member", invites: [], lists: [{ canDelete: false }, { canDelete: false }] }]);
    expect(await (await signedIn()).read()).toMatchObject({ changed: true, households: [] });

    expect((await owner.raw("GET", `households?version=${first.version}`)).data).toEqual({ changed: false, version: first.version });
    await guest.write("PATCH", `${home}/lists/${listId}/items/${itemId}`, { checked: true });
    expect((await owner.raw("GET", `households?version=${first.version}`)).data).toMatchObject({ changed: true });
  });

  it("answers that a server without D1 has no households", async () => {
    const { raw } = await signedIn();
    expect(await raw("GET", "households", undefined, null)).toMatchObject({ status: 503, error: { code: "temporarily_unavailable" } });
  });

  it("starts one household however often the request is sent, and leaves one the cook has left", async () => {
    const { cook, write, raw, read } = await signedIn();
    const started = await write("POST", "households", { name: "Home", clientMutationId: "start" });
    expect(started).toMatchObject({ status: 201, data: { created: true, household: { name: "Home", myRole: "owner" }, mutation: { replayed: false } } });
    expect((await raw("POST", "households", { name: "Home", clientMutationId: "start" })).data.mutation.replayed).toBe(true);
    // The saved answer is kept for a day. A resend after that still finds the household.
    await db.apiIdempotencyKey.deleteMany({ where: { userId: cook.id } });
    expect((await raw("POST", "households", { name: "Home", clientMutationId: "start" })).data.household.id).toBe(started.data.household.id);
    expect((await read()).households).toHaveLength(1);

    for (const name of ["", undefined, BAD_WORD]) {
      expect(await write("POST", "households", { name })).toMatchObject({ status: 400, error: { code: "validation_error" } });
    }
  });

  it("gives an invite link once, and keeps no copy of it", async () => {
    const { owner, home } = await sharedHome();
    const invite = { clientMutationId: "invite" };
    const first = await owner.raw("POST", `${home}/invites`, invite);
    expect(first).toMatchObject({ status: 201, data: { invite: { role: "member", url: expect.stringMatching(/^https:\/\/spoonjoy\.app\/join\/[\w-]{43}$/) } } });
    const again = await owner.raw("POST", `${home}/invites`, invite);
    expect(again.data).toMatchObject({ invite: { id: first.data.invite.id, url: null }, mutation: { replayed: true } });
    const saved = await db.apiIdempotencyKey.findMany({ where: { userId: owner.cook.id } });
    expect(JSON.stringify(saved)).not.toContain(first.data.invite.url.split("/").at(-1));
    expect(await owner.write("POST", `${home}/invites`, { role: "owner" })).toMatchObject({ status: 400 });
  });

  it("lets someone in with a link, once per use, and turns a link off", async () => {
    const { owner, guest, id, home } = await sharedHome();
    const stranger = await signedIn();
    const { data: { invite } } = await owner.write("POST", `${home}/invites`);
    const inviteUrl = ` ${invite.url}/?from=mail#top `;
    expect((await guest.write("POST", "household-invites/accept", { inviteUrl })).data).toMatchObject({ joined: false, household: { id } });
    expect((await stranger.write("POST", "household-invites/accept", { inviteUrl })).data).toMatchObject({ joined: true, household: { id, myRole: "member" } });
    expect(await (await signedIn()).write("POST", "household-invites/accept", { inviteUrl })).toMatchObject({ status: 400, error: { message: "This invite has already been used." } });
    expect(await stranger.write("POST", "household-invites/accept", { inviteUrl: " " })).toMatchObject({ status: 400 });

    const { data: { invite: spare } } = await owner.write("POST", `${home}/invites`);
    const off = `${home}/invites/${spare.id}`;
    expect(await guest.write("DELETE", off)).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    for (const path of [off, off, `${home}/invites/gone`]) {
      expect((await owner.write("DELETE", path)).data).toMatchObject({ removed: true, household: { invites: [] } });
    }
    expect(await (await signedIn()).write("POST", "household-invites/accept", { inviteUrl: spare.url })).toMatchObject({ status: 400 });
  });

  it("renames it and changes a role, unless someone else did first", async () => {
    const { owner, guest, home } = await sharedHome();
    const [{ version, members }] = (await owner.read()).households;
    expect((await owner.write("PATCH", home, { name: "Cabin", baseVersion: version })).data.household.name).toBe("Cabin");
    const late = await owner.write("PATCH", home, { name: "Flat", baseVersion: version });
    expect(late).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { household: { name: "Cabin" } } } });
    // The change is already made, so there is nothing to disagree about.
    expect((await owner.write("PATCH", home, { name: "Cabin", baseVersion: version })).status).toBe(200);
    expect(await owner.write("PATCH", home, { name: BAD_WORD })).toMatchObject({ status: 400 });
    expect(await guest.write("PATCH", home, { name: "Mine" })).toMatchObject({ status: 403, error: { code: "not_allowed" } });

    const them = `${home}/members/${guest.cook.id}`;
    const baseVersion = members[1].version;
    expect((await owner.write("PATCH", them, { role: "viewer", baseVersion })).data.household.members[1].role).toBe("viewer");
    expect(await owner.write("PATCH", them, { role: "owner", baseVersion })).toMatchObject({ status: 409, error: { code: "edit_conflict" } });
    expect((await owner.write("PATCH", them, { role: "viewer", baseVersion })).status).toBe(200);
    expect(await owner.write("PATCH", them, { role: "chef" })).toMatchObject({ status: 400 });
    expect(await owner.write("PATCH", `${home}/members/gone`, { role: "viewer" })).toMatchObject({ status: 404 });
  });

  it("takes someone out and lets someone leave, however often it is sent", async () => {
    const { owner, guest, home } = await sharedHome();
    const them = `${home}/members/${guest.cook.id}`;
    const me = `${home}/members/${owner.cook.id}`;
    expect(await owner.write("DELETE", me)).toMatchObject({ status: 403, error: { message: "Make someone else an owner before you leave." } });
    expect(await guest.write("DELETE", me)).toMatchObject({ status: 403 });
    for (let time = 0; time < 2; time += 1) {
      expect((await guest.write("DELETE", them)).data).toMatchObject({ removed: true, id: guest.cook.id, household: null });
      expect((await owner.write("DELETE", them)).data.household.members).toHaveLength(1);
    }
    // Someone outside can't tell the household exists.
    for (const [method, path, body] of [["DELETE", me, {}], ["PATCH", home, { name: "Mine" }], ["POST", `${home}/lists`, { name: "Mine" }]] as const) {
      expect(await guest.write(method, path, body), path).toMatchObject({ status: 404, error: { code: "not_found" } });
    }
  });

  it("adds, checks off and removes a shared list's items, each once", async () => {
    const { owner, guest, home, list, itemId } = await sharedHome();
    const add = { text: "salt", clientMutationId: "salt" };
    const added = await guest.raw("POST", `${list}/items`, add);
    expect(added).toMatchObject({ status: 201, data: { created: true, itemId: expect.any(String) } });
    await db.apiIdempotencyKey.deleteMany({ where: { userId: guest.cook.id } });
    expect((await guest.raw("POST", `${list}/items`, add)).data.household.lists[0].items).toMatchObject([{ text: "2 lemons" }, { text: "salt", addedBy: guest.cook.username }]);
    expect(await guest.write("POST", `${list}/items`, { text: "" })).toMatchObject({ status: 400 });

    const item = `${list}/items/${itemId}`;
    for (const checked of [true, true, false]) {
      expect((await guest.write("PATCH", item, { checked })).data.household.lists[0].items[0].checked).toBe(checked);
    }
    expect(await guest.write("PATCH", item, { checked: "yes" })).toMatchObject({ status: 400 });
    expect(await guest.write("PATCH", `${list}/items/gone`, { checked: true })).toMatchObject({ status: 404 });
    expect(await guest.write("PATCH", `${home}/lists/gone/items/${itemId}`, { checked: true })).toMatchObject({ status: 404 });
    for (let time = 0; time < 2; time += 1) {
      expect((await owner.write("DELETE", item)).data).toMatchObject({ removed: true, id: itemId, household: { lists: [{ items: [{ text: "salt" }] }] } });
    }
  });

  it("makes a list once, and deletes it for its maker or an owner only as they last saw it", async () => {
    const { owner, guest, home, list, listId } = await sharedHome();
    const made = await guest.raw("POST", `${home}/lists`, { name: "Party", clientMutationId: "party" });
    expect(made).toMatchObject({ status: 201, data: { created: true, household: { lists: [{ canDelete: false }, { name: "Party", canDelete: true }] } } });
    await db.apiIdempotencyKey.deleteMany({ where: { userId: guest.cook.id } });
    expect((await guest.raw("POST", `${home}/lists`, { name: "Party", clientMutationId: "party" })).data.household.lists).toHaveLength(2);
    expect(await guest.write("POST", `${home}/lists`, { name: "" })).toMatchObject({ status: 400 });

    const [{ lists: [{ version }] }] = (await owner.read()).households;
    expect(await guest.write("DELETE", list)).toMatchObject({ status: 403 });
    await guest.write("POST", `${list}/items`, { text: "candles" });
    expect(await owner.write("DELETE", list, { baseVersion: version })).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { household: { lists: [{ id: listId }, {}] } } } });
    for (let time = 0; time < 2; time += 1) {
      expect((await owner.write("DELETE", list)).data).toMatchObject({ removed: true, id: listId, household: { lists: [{ name: "Party" }] } });
    }
  });

  it("lets a view-only person read the lists and change nothing on them", async () => {
    const { guest, home, list, itemId } = await sharedHome("viewer");
    expect((await guest.read()).households[0]).toMatchObject({ myRole: "viewer", lists: [{ canDelete: false, items: [{ text: "2 lemons" }] }] });
    for (const [method, path, body] of [
      ["POST", `${home}/lists`, { name: "Mine" }],
      ["POST", `${list}/items`, { text: "salt" }],
      ["PATCH", `${list}/items/${itemId}`, { checked: true }],
      ["DELETE", `${list}/items/${itemId}`, {}],
      ["DELETE", list, {}],
    ] as const) {
      expect(await guest.write(method, path, body), `${method} ${path}`).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    }
  });

  it("plans meals on the household's plan, apart from each cook's own", async () => {
    const { owner, guest, id } = await sharedHome();
    const recipe = await db.recipe.create({ data: { title: "Lemon rice", chefId: owner.cook.id, visibility: "household" } });
    const days = "from=2026-11-23&to=2026-11-29";
    const on = `household=${id}`;
    const meal = { kind: "recipe", date: "2026-11-25", mealType: "dinner", recipeId: recipe.id, clientMutationId: "dinner" };

    // The owner's household recipe, planned by someone else in the household.
    const added = await guest.raw("POST", `plan/entries?${on}`, meal);
    expect(added).toMatchObject({ status: 201, data: { created: true, entry: { recipe: { title: "Lemon rice", state: "available" }, addedBy: { id: guest.cook.id } } } });
    // The same clientMutationId on another plan is another change, not a resend.
    expect(await guest.raw("POST", "plan/entries", meal)).toMatchObject({ status: 409, error: { code: "idempotency_conflict" } });

    const { data: plan } = await owner.raw("GET", `plan?${on}&${days}`);
    expect(plan.plan).toEqual({ id: expect.any(String), kind: "household", householdId: id });
    expect(plan.entries).toEqual([added.data.entry]);
    expect((await guest.raw("GET", `plan?${days}`)).data).toMatchObject({ plan: { kind: "cook" }, entries: [] });

    const entry = `plan/entries/${added.data.id}?${on}`;
    const moved = await owner.write("PATCH", entry, { mealType: "lunch", baseVersion: added.data.entry.version });
    expect(moved.data.entry.mealType).toBe("lunch");
    expect((await guest.raw("GET", `plan/sync?${on}&cursor=${plan.syncCursor}`)).data).toMatchObject({ changes: [{ action: "upsert", entry: { mealType: "lunch" } }], hasMore: false });
    expect(await guest.write("DELETE", entry, { baseVersion: added.data.entry.version })).toMatchObject({ status: 409, error: { code: "edit_conflict" } });
    expect((await guest.write("DELETE", entry)).data.removed).toBe(true);
    expect((await owner.raw("GET", `plan?${on}&${days}`)).data.entries).toEqual([]);
    expect((await owner.raw("GET", `plan/sync?${on}`)).data.changes).toMatchObject([{ action: "delete", id: added.data.id }]);
  });

  it("shops for the household's plan onto the shared list it names", async () => {
    const { owner, id, listId } = await sharedHome();
    const unit = await getOrCreateUnit(db, "whole");
    const lime = await getOrCreateIngredientRef(db, "lime");
    const recipe = await db.recipe.create({ data: { title: "Lime rice", chefId: owner.cook.id } });
    await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 1, description: "Squeeze" } });
    await db.ingredient.create({ data: { recipeId: recipe.id, stepNum: 1, quantity: 2, unitId: unit.id, ingredientRefId: lime.id } });
    const day = "2026-11-25";
    const shop = `plan/shopping-list?household=${id}`;
    await owner.write("POST", `plan/entries?household=${id}`, { kind: "recipe", date: day, mealType: "dinner", recipeId: recipe.id });

    expect((await owner.write("POST", shop, { from: day, to: day, listId })).data).toMatchObject({ plan: { kind: "household" }, added: 1, missing: 0 });
    expect((await owner.write("POST", shop, { from: day, to: day, listId })).data).toMatchObject({ added: 0 });
    expect((await owner.read()).households[0].lists[0].items.map((item: Json) => item.text)).toEqual(["2 lemons", "2 whole lime"]);

    expect(await owner.write("POST", shop, { from: day, to: "soon", listId })).toMatchObject({ status: 400 });
    expect(await owner.write("POST", shop, { from: day, to: day })).toMatchObject({ status: 400, error: { message: "listId must be one of the household's shopping lists" } });
    expect(await owner.write("POST", shop, { from: day, to: day, listId: "gone" })).toMatchObject({ status: 404 });
    expect(await owner.write("POST", "plan/shopping-list", { from: day, to: day, listId })).toMatchObject({ status: 400, error: { message: "listId is only for a household's plan" } });
  });

  it("lets a view-only person read the household's plan, and nobody outside it", async () => {
    const { owner, guest, id } = await sharedHome("viewer");
    const days = "from=2026-11-23&to=2026-11-29";
    const note = { kind: "note", date: "2026-11-25", mealType: "dinner", title: "Leftovers" };
    await owner.write("POST", `plan/entries?household=${id}`, note);
    expect((await guest.raw("GET", `plan?household=${id}&${days}`)).data.entries).toMatchObject([{ title: "Leftovers" }]);
    expect(await guest.write("POST", `plan/entries?household=${id}`, note)).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    expect(await (await signedIn()).raw("GET", `plan?household=${id}&${days}`)).toMatchObject({ status: 404, error: { code: "not_found" } });
    expect(await owner.raw("GET", `plan/calendar-feed?household=${id}`)).toMatchObject({ status: 400, error: { message: "A household's plan has no calendar link" } });
  });

  it("answers 405 for a method a household path doesn't take", async () => {
    const { owner, home, list } = await sharedHome();
    for (const path of [home, `${home}/lists`, list, "household-invites/accept"]) {
      expect((await owner.write("PUT", path)).status, path).toBe(405);
    }
  });
});
