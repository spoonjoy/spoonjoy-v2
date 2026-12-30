// @vitest-environment node
// Households over the API: an app keeps its own copy, changes it offline and sends the changes later, by the pages' rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { OBJECTIONABLE_TERMS } from "~/lib/objectionable-terms";
import { neverStill } from "../helpers/changing-household";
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

  async function signedIn(user: { photoUrl?: string } = {}, scopes = ["kitchen:read", "kitchen:write", "shopping_list:write"]) {
    const cook = await db.user.create({ data: { ...createTestUser(), ...user } });
    const { token } = await createApiCredential(db, cook.id, "Home app", { scopes });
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

  /** The database, where the first write whose SQL holds `sql` has something happen just before it, or loses its answer after it. */
  function meddledWith(sql: string, { before, loseAnswer = false }: { before?: () => Promise<unknown>; loseAnswer?: boolean }) {
    let done = false;
    type Batch = Parameters<SqliteD1["binding"]["batch"]>[0];
    return {
      DB: {
        ...d1.binding,
        batch: async (statements: Batch) => {
          const now = !done && statements.some((statement) => statement.sql.includes(sql));
          if (now) done = true;
          if (now) await before?.();
          const results = await d1.binding.batch(statements);
          if (now && loseAnswer) throw new Error("D1_ERROR: Network connection lost.");
          return results;
        },
      },
    };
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

  it("makes a link only one address's account can use, and refuses an address it can't bind to", async () => {
    const owner = await signedIn();
    const guest = await signedIn();
    const stranger = await signedIn();
    const { data: { household } } = await owner.write("POST", "households", { name: "Home" });
    const path = `households/${household.id}/invites`;
    const body = { clientMutationId: "bound-invite", email: ` ${guest.cook.email.toUpperCase()} `, role: "viewer" };
    const first = await owner.raw("POST", path, body);
    expect(first).toMatchObject({ status: 201, data: { invite: { role: "viewer", email: guest.cook.email.toLowerCase(), url: expect.stringContaining("/join/") } } });
    expect((await owner.raw("POST", path, body)).data.invite).toEqual({ ...first.data.invite, url: null });
    expect(await stranger.write("POST", "household-invites/accept", { inviteUrl: first.data.invite.url })).toMatchObject({ status: 400 });
    expect(await guest.write("POST", "household-invites/accept", { inviteUrl: first.data.invite.url })).toMatchObject({ status: 200, data: { joined: true } });
    for (const email of ["", "not-an-address", null, 42]) {
      expect(await owner.raw("POST", path, { clientMutationId: `refused-${email}`, email }), `an email of ${JSON.stringify(email)}`).toMatchObject({ status: 400, error: { code: "validation_error" } });
    }
    expect((await owner.raw("GET", "households")).data.households[0].invites).toEqual([]);
  });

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

  describe("looking at an invite", () => {
    const look = "household-invites/preview";
    const hidden = { householdName: null, role: null, householdId: null };

    it("says whose household it is and how you'd join, without using the invite", async () => {
      const { owner, guest, id, home } = await sharedHome();
      const stranger = await signedIn();
      const { data: { invite } } = await owner.write("POST", `${home}/invites`, { role: "viewer" });
      const usable = { status: "usable", householdName: "Home", role: "viewer" };
      for (const inviteUrl of [invite.url, ` ${invite.url}/?from=mail#top `, invite.url.split("/").at(-1)]) {
        expect(await stranger.raw("POST", look, { inviteUrl })).toEqual({ status: 200, data: { invite: { ...usable, householdId: null } }, error: undefined });
      }
      expect((await guest.raw("POST", look, { inviteUrl: invite.url })).data).toEqual({ invite: { ...usable, householdId: id } });
      expect((await stranger.read()).households).toEqual([]);
      expect((await stranger.write("POST", "household-invites/accept", { inviteUrl: invite.url })).data).toMatchObject({ joined: true, household: { myRole: "viewer" } });
    });

    it("says why one can't be used, and whose it was only to someone in the household", async () => {
      const { owner, guest, id, home } = await sharedHome();
      const stranger = await signedIn();
      const invites = [];
      for (let made = 0; made < 3; made += 1) invites.push((await owner.write("POST", `${home}/invites`)).data.invite);
      const [used, off, old] = invites;
      await (await signedIn()).write("POST", "household-invites/accept", { inviteUrl: used.url });
      await owner.write("DELETE", `${home}/invites/${off.id}`);
      await db.householdInvite.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      for (const [{ url: inviteUrl }, status] of [[used, "used"], [off, "revoked"], [old, "expired"]] as const) {
        expect((await stranger.raw("POST", look, { inviteUrl })).data).toEqual({ invite: { ...hidden, status } });
        expect((await guest.raw("POST", look, { inviteUrl })).data).toEqual({ invite: { status, householdName: "Home", role: "member", householdId: id } });
      }
    });

    it("says an invite is for a different address, without giving the address, only to someone it can't let in", async () => {
      const { owner, guest, id, home } = await sharedHome();
      const stranger = await signedIn();
      const invited = await signedIn();
      const { email } = await db.user.findUniqueOrThrow({ where: { id: invited.cook.id } });
      const { data: { invite } } = await owner.write("POST", `${home}/invites`, { email });
      const usable = { status: "usable", householdName: "Home", role: "member", householdId: null };
      const seen = await stranger.raw("POST", look, { inviteUrl: invite.url });
      expect(seen.data).toEqual({ invite: { ...usable, forDifferentAddress: true } });
      expect(JSON.stringify(seen)).not.toContain(email);
      const seenByInvited = await invited.raw("POST", look, { inviteUrl: invite.url });
      expect(seenByInvited.data).toEqual({ invite: usable });
      expect(JSON.stringify(seenByInvited)).not.toContain(email);
      expect((await guest.raw("POST", look, { inviteUrl: invite.url })).data).toEqual({ invite: { ...usable, householdId: id } });
      expect(await stranger.write("POST", "household-invites/accept", { inviteUrl: invite.url })).toMatchObject({ status: 400, error: { message: "This invite is for a different email address." } });
    });

    it("refuses what isn't an invite link, and never repeats what was sent", async () => {
      const { raw } = await signedIn();
      const unknown = await raw("POST", look, { inviteUrl: "https://spoonjoy.app/join/not-an-invite" });
      expect(unknown).toMatchObject({ status: 400, error: { code: "validation_error", message: "This invite link doesn't work. Ask for a new one." } });
      expect(JSON.stringify(unknown)).not.toContain("not-an-invite");
      for (const body of [{}, { inviteUrl: " " }, { inviteUrl: 7 }]) {
        expect(await raw("POST", look, body)).toMatchObject({ status: 400, error: { message: "inviteUrl must be the invite link" } });
      }
      expect(await raw("POST", look, { inviteUrl: "x", token: "y" })).toMatchObject({ status: 400, error: { details: { fields: ["token"] } } });
    });

    it("takes the scope joining takes, and only a POST, so no link is ever in an address", async () => {
      const reader = await signedIn({}, ["kitchen:read"]);
      expect(await reader.raw("POST", look, { inviteUrl: "x" })).toMatchObject({ status: 403, error: { code: "insufficient_scope" } });
      expect(await (await signedIn()).raw("GET", look)).toMatchObject({ status: 405 });
    });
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

  it("says to try again, not that the request was wrong, when the household changes under every try", async () => {
    const { owner, guest, home } = await sharedHome();
    const them = `${home}/members/${guest.cook.id}`;
    const busy = { status: 503, error: { code: "temporarily_unavailable", message: "The household just changed. Try again.", details: { retryAfterSeconds: 1 } } };
    const changing = { DB: neverStill(d1.binding) };
    const promote = { clientMutationId: "promote", role: "owner" };
    expect(await owner.raw("PATCH", them, promote, changing)).toMatchObject(busy);
    expect(await owner.raw("DELETE", them, { clientMutationId: "out" }, changing)).toMatchObject(busy);
    // The same request goes through once the household is still.
    expect(await owner.raw("PATCH", them, promote)).toMatchObject({ status: 200, data: { household: { members: [{}, { role: "owner" }] } } });
  });

  it("answers a removal as done when the database made it and its answer was lost", async () => {
    const { owner, guest, home, list, listId } = await sharedHome();
    const third = await signedIn();
    const { data: { invite } } = await owner.write("POST", `${home}/invites`);
    await third.write("POST", "household-invites/accept", { inviteUrl: invite.url });
    const lost = (table: string) => meddledWith(`DELETE FROM "${table}"`, { loseAnswer: true });

    const gone = await owner.raw("DELETE", list, { clientMutationId: "list" }, lost("HouseholdList"));
    expect(gone).toMatchObject({ status: 200, data: { removed: true, id: listId, household: { lists: [] } } });
    const out = await owner.raw("DELETE", `${home}/members/${third.cook.id}`, { clientMutationId: "third" }, lost("HouseholdMember"));
    expect(out).toMatchObject({ status: 200, data: { removed: true, household: { members: [{}, {}] } } });
    const left = await guest.raw("DELETE", `${home}/members/${guest.cook.id}`, { clientMutationId: "me" }, lost("HouseholdMember"));
    expect(left).toMatchObject({ status: 200, data: { removed: true, household: null } });
    expect((await owner.read()).households[0].members).toHaveLength(1);
  });

  it("answers a resend with the household as it is by then, and keeps no copy of it", async () => {
    const { owner, guest, home, list, itemId } = await sharedHome();
    const check = { checked: true, clientMutationId: "check" };
    const item = `${list}/items/${itemId}`;
    await guest.raw("PATCH", item, check);
    await owner.write("POST", `${list}/items`, { text: "salt" });
    expect((await guest.raw("PATCH", item, check)).data).toMatchObject({
      household: { myRole: "member", lists: [{ items: [{ text: "2 lemons", checked: true }, { text: "salt" }] }] },
      mutation: { replayed: true },
    });
    const saved = await db.apiIdempotencyKey.findMany({ where: { userId: guest.cook.id } });
    expect(JSON.stringify(saved)).not.toContain("lemons");

    await owner.write("DELETE", `${home}/members/${guest.cook.id}`);
    expect(await guest.raw("PATCH", item, check)).toMatchObject({ status: 200, data: { household: null, mutation: { replayed: true } } });
    const leave = { clientMutationId: "leave" };
    for (const replayed of [false, true]) {
      expect((await guest.raw("DELETE", `${home}/members/${guest.cook.id}`, leave)).data).toMatchObject({ removed: true, household: null, mutation: { replayed } });
    }
  });

  it("keeps what someone else changes at the same moment, for a client that names the version it saw", async () => {
    const { owner, guest, home, list, listId } = await sharedHome();
    const seen = async () => (await owner.read()).households[0];

    const adding = meddledWith(`DELETE FROM "HouseholdList"`, { before: () => guest.write("POST", `${list}/items`, { text: "salt" }) });
    const cut = await owner.raw("DELETE", list, { clientMutationId: "cut", baseVersion: (await seen()).lists[0].version }, adding);
    expect(cut).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { household: { lists: [{ id: listId, items: [{}, { text: "salt" }] }] } } } });
    expect(await owner.write("DELETE", `${home}/lists/gone`, { baseVersion: "old" })).toMatchObject({ status: 200, data: { removed: true } });

    const naming = meddledWith(`UPDATE "Household" `, { before: () => owner.write("PATCH", home, { name: "Cabin" }) });
    const named = await owner.raw("PATCH", home, { clientMutationId: "name", name: "Flat", baseVersion: (await seen()).version }, naming);
    expect(named).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { household: { name: "Cabin" } } } });

    const them = `${home}/members/${guest.cook.id}`;
    const promoting = meddledWith(`UPDATE "HouseholdMember"`, { before: () => owner.write("PATCH", them, { role: "owner" }) });
    const demoted = await owner.raw("PATCH", them, { clientMutationId: "role", role: "viewer", baseVersion: (await seen()).members[1].version }, promoting);
    expect(demoted).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { household: { members: [{}, { role: "owner" }] } } } });

    expect((await owner.write("DELETE", list, { baseVersion: (await seen()).lists[0].version })).data.household.lists).toEqual([]);
  });

  it("answers no household to someone taken out while their change was being made", async () => {
    const { owner, guest, home } = await sharedHome("viewer");
    const me = `${home}/members/${owner.cook.id}`;
    const them = `${home}/members/${guest.cook.id}`;
    const { version, members } = (await owner.read()).households[0];
    const takenOut = (sql: string, userId: string) =>
      meddledWith(sql, { before: () => db.householdMember.deleteMany({ where: { userId } }) });

    const gone = await owner.raw("PATCH", them, { clientMutationId: "role", role: "member", baseVersion: members[1].version }, takenOut(`UPDATE "HouseholdMember"`, guest.cook.id));
    expect(gone).toMatchObject({ status: 200, data: { household: { members: [{}] } } });
    const renamed = await owner.raw("PATCH", home, { clientMutationId: "name", name: "Flat", baseVersion: version }, takenOut(`UPDATE "Household" `, owner.cook.id));
    expect(renamed).toMatchObject({ status: 200, data: { household: null } });
    expect((await owner.write("DELETE", me)).data).toMatchObject({ removed: true, household: null });
  });

  it("changes nothing with an id from another of the caller's households", async () => {
    const { owner, home, list, itemId } = await sharedHome();
    const other = await sharedHome();
    const { data: { invite } } = await other.owner.write("POST", `${other.home}/invites`, { role: "member" });
    await owner.write("POST", "household-invites/accept", { inviteUrl: invite.url });
    const before = await owner.read();
    for (const [method, path, body] of [
      ["DELETE", `${home}/lists/${other.listId}`, {}],
      ["POST", `${home}/lists/${other.listId}/items`, { text: "salt" }],
      ["PATCH", `${list}/items/${other.itemId}`, { checked: true }],
      ["DELETE", `${list}/items/${other.itemId}`, {}],
      ["DELETE", `${other.list}/items/${itemId}`, {}],
      ["PATCH", `${home}/members/${other.guest.cook.id}`, { role: "viewer" }],
      ["DELETE", `${home}/members/${other.guest.cook.id}`, {}],
    ] as const) {
      await owner.write(method, path, body);
      expect((await owner.read()).version, `${method} ${path}`).toBe(before.version);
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

  it("keeps a token for the cook's own shopping list off a household's", async () => {
    const shopper = await signedIn({}, ["kitchen:read", "shopping_list:write"]);
    const { id, listId } = await sharedHome();
    await db.householdMember.create({ data: { householdId: id, userId: shopper.cook.id, role: "member" } });
    const days = { from: "2026-11-25", to: "2026-11-25" };
    expect(await shopper.write("POST", `plan/shopping-list?household=${id}`, { ...days, listId })).toMatchObject({ status: 403, error: { code: "insufficient_scope" } });
    expect((await shopper.write("POST", "plan/shopping-list", days)).status).toBe(200);
  });

  it("lets a view-only person read the household's plan, and nobody outside it", async () => {
    const { owner, guest, id, listId } = await sharedHome("viewer");
    const days = "from=2026-11-23&to=2026-11-29";
    const note = { kind: "note", date: "2026-11-25", mealType: "dinner", title: "Leftovers" };
    await owner.write("POST", `plan/entries?household=${id}`, note);
    expect((await guest.raw("GET", `plan?household=${id}&${days}`)).data.entries).toMatchObject([{ title: "Leftovers" }]);
    expect(await guest.write("POST", `plan/entries?household=${id}`, note)).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    expect(await (await signedIn()).raw("GET", `plan?household=${id}&${days}`)).toMatchObject({ status: 404, error: { code: "not_found" } });
    const { data: { entries: [{ id: entryId }] } } = await owner.raw("GET", `plan?household=${id}&${days}`);
    expect(await guest.write("PATCH", `plan/entries/${entryId}?household=${id}`, { mealType: "lunch" })).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    expect(await guest.write("DELETE", `plan/entries/${entryId}?household=${id}`)).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    expect(await guest.write("POST", `plan/shopping-list?household=${id}`, { from: note.date, to: note.date, listId })).toMatchObject({ status: 403, error: { code: "not_allowed" } });
    expect((await owner.raw("GET", `plan?household=${id}&${days}`)).data.entries).toMatchObject([{ title: "Leftovers", mealType: "dinner" }]);
    expect(await owner.raw("GET", `plan/calendar-feed?household=${id}`)).toMatchObject({ status: 400, error: { message: "A household's plan has no calendar link" } });
  });

  it("answers 405 for a method a household path doesn't take", async () => {
    const { owner, home, list } = await sharedHome();
    for (const path of [home, `${home}/lists`, list, "household-invites/accept"]) {
      expect((await owner.write("PUT", path)).status, path).toBe(405);
    }
  });
});
