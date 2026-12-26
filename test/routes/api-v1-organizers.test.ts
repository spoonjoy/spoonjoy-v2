// Tags, categories, tools and smart cookbooks over the API: an app keeps its own copy, changes it offline and sends the
// changes later.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { OBJECTIONABLE_TERMS } from "~/lib/objectionable-terms";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../utils";

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

let db: Awaited<ReturnType<typeof getLocalDb>>;
let sent = 0;

async function cookWithToken(scopes: string[] = ["kitchen:read", "kitchen:write"]) {
  const cook = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, cook.id, "Organizer app", { scopes });
  const raw = async (method: string, path: string, body?: Json, headers: Record<string, string> = {}) => {
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) as unknown as Request;
    const args = { request, params: { "*": path.split("?")[0] }, context: { cloudflare: { env: null } } } as never;
    const response = await (method === "GET" ? loader : action)(args);
    const answer = (await response.json()) as Json;
    return { status: response.status, data: answer.data as Json, error: answer.error as Json };
  };
  /** A write with a clientMutationId of its own. */
  const write = (method: string, path: string, body: Json = {}) => {
    sent += 1;
    return raw(method, path, { clientMutationId: `change-${sent}`, ...body });
  };
  const read = async () => (await raw("GET", "organizers")).data as Json;
  const recipe = (title: string) => db.recipe.create({ data: { ...createTestRecipe(cook.id), title } });
  return { cook, raw, write, read, recipe };
}

/** A cook with one recipe tagged Weeknight and Quick, made with a wok. */
async function sortedKitchen() {
  const kitchen = await cookWithToken();
  const rice = await kitchen.recipe("Lemon rice");
  const { data } = await kitchen.write("PUT", `recipes/${rice.id}/organizers`, { tags: ["Weeknight", "Quick"], tools: ["Wok"] });
  const named = (name: string) => data.organizers.find((organizer: Json) => organizer.name === name) as Json;
  return { ...kitchen, rice, set: data, weeknight: named("Weeknight"), quick: named("Quick"), wok: named("Wok") };
}

const BAD_WORD = OBJECTIONABLE_TERMS[0]!;

describe("API v1 organizers and smart cookbooks", () => {
  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  it("answers everything the cook sorts with at once, and says when nothing changed", async () => {
    const { cook, raw, read, recipe, write, rice, set, weeknight, quick, wok } = await sortedKitchen();
    await recipe("Nothing on it");
    const gone = await recipe("Deleted");
    await write("PUT", `recipes/${gone.id}/organizers`, { tags: ["Quick"] });
    await db.recipe.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const stranger = await sortedKitchen();
    const made = await write("POST", "smart-cookbooks", { title: "Quick dinners", rules: [{ side: "with", organizerId: quick.id }, { side: "without", organizerId: wok.id }] });

    const first = await read();
    expect(first).toEqual({
      changed: true,
      version: expect.stringMatching(/^[0-9a-f]{16}$/),
      organizers: expect.arrayContaining([weeknight, quick, wok]),
      recipes: [set.recipe],
      smartCookbooks: [made.data.smartCookbook],
    });
    expect(first.organizers).toHaveLength(3);
    expect(quick).toEqual({ id: expect.any(String), version: expect.any(String), kind: "tag", name: "Quick", slug: "quick" });
    expect(set.recipe).toEqual({ recipeId: rice.id, version: expect.any(String), organizerIds: [weeknight.id, quick.id, wok.id].sort() });
    expect(JSON.stringify(first)).not.toContain(stranger.rice.id);

    expect((await raw("GET", `organizers?version=${first.version}`)).data).toEqual({ changed: false, version: first.version });
    await write("PATCH", `organizers/${quick.id}`, { name: "Fast" });
    expect((await raw("GET", `organizers?version=${first.version}`)).data).toMatchObject({ changed: true });
    expect(await db.organizer.count({ where: { ownerId: cook.id } })).toBe(3);
  });

  it("sets the kinds it is sent, makes new names, and leaves the other kinds alone", async () => {
    const { write, read, rice, weeknight, wok } = await sortedKitchen();
    const changed = await write("PUT", `recipes/${rice.id}/organizers`, { tags: ["weeknight!", "New"], categories: [] });
    expect(changed.status).toBe(200);
    const made = changed.data.organizers.find((organizer: Json) => organizer.name === "New");
    expect(changed.data.recipe.organizerIds).toEqual([weeknight.id, wok.id, made.id].sort());
    expect((await read()).organizers.map((organizer: Json) => organizer.name).sort()).toEqual(["New", "Quick", "Weeknight", "Wok"]);

    const cleared = await write("PUT", `recipes/${rice.id}/organizers`, { tags: [], tools: [] });
    expect(cleared.data).toMatchObject({ recipe: { version: "none", organizerIds: [] }, organizers: [] });
    expect((await read()).recipes).toEqual([]);
    // A recipe that carries none has a version to change from too.
    expect((await write("PUT", `recipes/${rice.id}/organizers`, { tags: ["Quick"], baseVersion: "none" })).status).toBe(200);
  });

  it("keeps a recipe's organizers as they are when something else changed them first", async () => {
    const { write, raw, rice, set } = await sortedKitchen();
    const newer = await write("PUT", `recipes/${rice.id}/organizers`, { tags: ["Weeknight"] });
    const late = await write("PUT", `recipes/${rice.id}/organizers`, { tags: ["Quick"], baseVersion: set.recipe.version });
    expect(late).toMatchObject({ status: 409, error: { code: "edit_conflict", details: { recipe: newer.data.recipe } } });
    // The same change again is already made, whatever it was made from.
    expect((await write("PUT", `recipes/${rice.id}/organizers`, { tags: ["Weeknight"], baseVersion: set.recipe.version })).data.recipe).toEqual(newer.data.recipe);

    const body = { clientMutationId: "once", tags: ["Sunday"] };
    const once = await raw("PUT", `recipes/${rice.id}/organizers`, body);
    const again = await raw("PUT", `recipes/${rice.id}/organizers`, body);
    expect(again.data).toEqual({ ...once.data, mutation: { clientMutationId: "once", replayed: true } });
  });

  it("refuses names, versions and recipes it can't use", async () => {
    const { write, rice } = await sortedKitchen();
    const { recipe } = await cookWithToken();
    const theirs = await recipe("Not mine");
    for (const body of [{}, { tags: "Quick" }, { tags: [""] }, { tags: [7] }, { tags: ["x".repeat(61)] }, { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, { tags: [BAD_WORD] }, { tags: ["a"], baseVersion: 3 }, { tags: ["a"], colours: [] }]) {
      expect((await write("PUT", `recipes/${rice.id}/organizers`, body)).error, JSON.stringify(body).slice(0, 80)).toMatchObject({ code: "validation_error" });
    }
    for (const id of [theirs.id, "missing"]) {
      expect(await write("PUT", `recipes/${id}/organizers`, { tags: ["Quick"] })).toMatchObject({ status: 404, error: { details: { resource: "recipe", recipeId: id } } });
    }
  });

  it("renames one, points to the one that has the name already, and catches a rename it didn't know of", async () => {
    const { write, weeknight, quick } = await sortedKitchen();
    const renamed = await write("PATCH", `organizers/${quick.id}`, { name: "  Fast  food ", baseVersion: quick.version });
    expect(renamed.data.organizer).toMatchObject({ id: quick.id, name: "Fast food", slug: "fast-food" });
    expect(renamed.data.organizer.version).not.toBe(quick.version);

    expect(await write("PATCH", `organizers/${quick.id}`, { name: "Speedy", baseVersion: quick.version }))
      .toMatchObject({ status: 409, error: { code: "edit_conflict", details: { organizer: renamed.data.organizer } } });
    expect((await write("PATCH", `organizers/${quick.id}`, { name: "Fast food", baseVersion: quick.version })).status).toBe(200);
    expect(await write("PATCH", `organizers/${quick.id}`, { name: "WEEKNIGHT" }))
      .toMatchObject({ status: 409, error: { code: "name_taken", details: { organizerId: weeknight.id } } });
    for (const body of [{ name: " " }, { name: BAD_WORD }, { name: "Ok", baseVersion: " " }]) {
      expect((await write("PATCH", `organizers/${quick.id}`, body)).error).toMatchObject({ code: "validation_error" });
    }
  });

  it("opens only the caller's own organizers and smart cookbooks", async () => {
    const mine = await sortedKitchen();
    const other = await sortedKitchen();
    const { data } = await other.write("POST", "smart-cookbooks", { title: "Theirs", rules: [{ side: "with", organizerId: other.quick.id }] });
    expect((await mine.write("PATCH", `organizers/${other.quick.id}`, { name: "Mine" })).status).toBe(404);
    expect((await mine.write("POST", `organizers/${other.quick.id}/merge`, { organizerIds: [mine.quick.id] })).status).toBe(404);
    expect((await mine.write("PATCH", `smart-cookbooks/${data.smartCookbook.id}`, { title: "Mine" })).status).toBe(404);
    expect((await mine.write("POST", "smart-cookbooks", { title: "Peek", rules: [{ side: "with", organizerId: other.quick.id }] })).status).toBe(400);
    const before = await other.read();
    await mine.write("POST", `organizers/${mine.quick.id}/merge`, { organizerIds: [other.quick.id] });
    await mine.write("DELETE", `organizers/${other.quick.id}`);
    await mine.write("DELETE", `smart-cookbooks/${data.smartCookbook.id}`);
    expect(await other.read()).toEqual(before);

    const reader = await cookWithToken(["kitchen:read"]);
    expect((await reader.write("PATCH", "organizers/any", { name: "No" })).error).toMatchObject({ code: "insufficient_scope" });
  });

  it("merges tags with their recipes and smart cookbooks, and is fine sent again", async () => {
    const { write, read, rice, weeknight, quick, wok } = await sortedKitchen();
    const { data } = await write("POST", "smart-cookbooks", { title: "Quick dinners", rules: [{ side: "with", organizerId: quick.id }] });
    for (let i = 0; i < 2; i += 1) {
      const merged = await write("POST", `organizers/${weeknight.id}/merge`, { organizerIds: [quick.id, quick.id] });
      expect(merged.data).toMatchObject({ organizer: weeknight, mergedIds: [quick.id] });
    }
    const after = await read();
    expect(after.organizers.map((organizer: Json) => organizer.id).sort()).toEqual([weeknight.id, wok.id].sort());
    expect(after.recipes).toMatchObject([{ recipeId: rice.id, organizerIds: [weeknight.id, wok.id].sort() }]);
    expect(after.smartCookbooks).toMatchObject([{ id: data.smartCookbook.id, rules: [{ side: "with", organizerId: weeknight.id }] }]);

    for (const organizerIds of [undefined, [], [7], [""], [weeknight.id], [wok.id], Array.from({ length: 51 }, (_, i) => `t${i}`)]) {
      expect((await write("POST", `organizers/${weeknight.id}/merge`, { organizerIds })).error, String(organizerIds).slice(0, 40)).toMatchObject({ code: "validation_error" });
    }
  });

  it("deletes one off its recipes, from a body or an address, unless it was renamed since", async () => {
    const { write, raw, read, quick, weeknight, wok } = await sortedKitchen();
    const { data } = await write("PATCH", `organizers/${quick.id}`, { name: "Fast" });
    expect(await write("DELETE", `organizers/${quick.id}`, { baseVersion: quick.version }))
      .toMatchObject({ status: 409, error: { code: "edit_conflict", details: { organizer: data.organizer } } });
    expect((await write("DELETE", `organizers/${quick.id}`, { baseVersion: data.organizer.version })).data).toMatchObject({ removed: true, id: quick.id });
    expect((await write("DELETE", `organizers/${quick.id}`, { baseVersion: "long-gone" })).data).toMatchObject({ removed: true });
    expect((await write("DELETE", `organizers/${wok.id}`, { baseVersion: 1 })).error).toMatchObject({ code: "validation_error" });

    expect((await raw("DELETE", `organizers/${wok.id}?clientMutationId=in-address&baseVersion=old&other=1`)).status).toBe(409);
    expect((await raw("DELETE", `organizers/${wok.id}`, undefined, { "X-Client-Mutation-Id": "in-header" })).data).toMatchObject({ removed: true });
    expect((await raw("DELETE", `organizers/${weeknight.id}`)).error).toMatchObject({ code: "validation_error" });
    expect((await read()).recipes).toMatchObject([{ organizerIds: [weeknight.id] }]);
  });

  it("makes a smart cookbook once, however often it is sent", async () => {
    const { write, quick, wok } = await sortedKitchen();
    const rules = [{ side: "with", organizerId: quick.id }];
    const made = await write("POST", "smart-cookbooks", { title: " Quick  dinners ", rules });
    expect(made).toMatchObject({ status: 201, data: { created: true, smartCookbook: { title: "Quick dinners", rules } } });
    expect(await write("POST", "smart-cookbooks", { title: "Quick dinners", rules }))
      .toMatchObject({ status: 200, data: { created: false, smartCookbook: made.data.smartCookbook } });
    expect(await write("POST", "smart-cookbooks", { title: "Quick dinners", rules: [{ side: "without", organizerId: wok.id }] }))
      .toMatchObject({ status: 409, error: { code: "name_taken", details: { smartCookbookId: made.data.smartCookbook.id } } });

    for (const body of [
      { title: "", rules },
      { title: BAD_WORD, rules },
      { title: "No rules", rules: [] },
      { title: "Not a list", rules: "with" },
      { title: "Not rules", rules: [null] },
      { title: "Unknown", rules: [{ side: "with", organizerId: "nope" }] },
      { title: "Both", rules: [...rules, { side: "without", organizerId: quick.id }] },
    ]) {
      expect((await write("POST", "smart-cookbooks", body)).error, body.title).toMatchObject({ code: "validation_error" });
    }

    // Another request takes the title between the look and the write.
    vi.spyOn(db.smartCookbook, "findMany").mockResolvedValueOnce([]);
    expect((await write("POST", "smart-cookbooks", { title: "Quick dinners", rules })).error).toMatchObject({ code: "name_taken" });
  });

  it("changes a smart cookbook's title and rules, and deletes it, unless it changed first", async () => {
    const { write, read, quick, weeknight, rice } = await sortedKitchen();
    const make = async (title: string) =>
      (await write("POST", "smart-cookbooks", { title, rules: [{ side: "with", organizerId: quick.id }] })).data.smartCookbook as Json;
    const book = await make("Quick dinners");
    await make("Taken");
    const path = `smart-cookbooks/${book.id}`;

    const rules = [{ side: "with", organizerId: weeknight.id }, { side: "without", organizerId: quick.id }];
    const changed = await write("PATCH", path, { title: "Slow dinners", rules, baseVersion: book.version });
    expect(changed.data.smartCookbook).toMatchObject({ id: book.id, title: "Slow dinners", rules });
    expect((await read()).smartCookbooks).toContainEqual(changed.data.smartCookbook);

    const conflict = { status: 409, error: { code: "edit_conflict", details: { smartCookbook: changed.data.smartCookbook } } };
    expect(await write("PATCH", path, { title: "Late", baseVersion: book.version })).toMatchObject(conflict);
    expect(await write("DELETE", path, { baseVersion: book.version })).toMatchObject(conflict);
    expect((await write("PATCH", path, { title: "Slow dinners", rules, baseVersion: book.version })).data.smartCookbook).toEqual(changed.data.smartCookbook);
    // A title on its own leaves the rules as they are.
    expect((await write("PATCH", path, { title: "Slower dinners" })).data.smartCookbook).toMatchObject({ title: "Slower dinners", rules });
    expect((await write("PATCH", path, { title: "Slow dinners" })).data.smartCookbook).toEqual(changed.data.smartCookbook);
    expect((await write("PATCH", path, { title: "Taken", rules: [rules[0]] })).error).toMatchObject({ code: "name_taken" });
    expect((await read()).smartCookbooks).toContainEqual(changed.data.smartCookbook);
    for (const body of [{}, { title: " " }, { rules: "none" }, { rules: [] }, { title: "Ok", baseVersion: "" }]) {
      expect((await write("PATCH", path, body)).error, JSON.stringify(body)).toMatchObject({ code: "validation_error" });
    }

    expect((await write("DELETE", path, { baseVersion: 1 })).error).toMatchObject({ code: "validation_error" });
    for (let i = 0; i < 2; i += 1) expect((await write("DELETE", path)).data).toMatchObject({ removed: true, id: book.id });
    expect(await db.recipe.findUnique({ where: { id: rice.id }, select: { deletedAt: true } })).toEqual({ deletedAt: null });
  });

  it("says so when one is deleted while it is being renamed", async () => {
    const { write, quick } = await sortedKitchen();
    const { data } = await write("POST", "smart-cookbooks", { title: "Quick dinners", rules: [{ side: "with", organizerId: quick.id }] });
    const cookbook = await db.smartCookbook.findUnique({ where: { id: data.smartCookbook.id }, include: { rules: true } });
    vi.spyOn(db.smartCookbook, "findUnique").mockResolvedValueOnce(cookbook).mockResolvedValueOnce(null);
    expect((await write("PATCH", `smart-cookbooks/${data.smartCookbook.id}`, { title: "Too late" })).status).toBe(404);
    const organizer = await db.organizer.findUnique({ where: { id: quick.id } });
    vi.spyOn(db.organizer, "findUnique").mockResolvedValueOnce(organizer).mockResolvedValueOnce(null);
    expect((await write("PATCH", `organizers/${quick.id}`, { name: "Too late" })).status).toBe(404);
  });
});
