// Saved over the API: an app keeps its own copy of the list the Saved page shows, and saves or takes out a recipe.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { action, loader } from "~/routes/api.v1.$";
import { createApiCredential } from "~/lib/api-auth.server";
import { readSavedRecipesWithPrisma } from "~/lib/collection-reads.server";
import { getLocalDb } from "~/lib/db.server";
import { blockChef, createContentReport } from "~/lib/moderation.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../utils";

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

let db: Awaited<ReturnType<typeof getLocalDb>>;
let sent = 0;

async function cookWithToken(scopes: string[] = ["kitchen:read", "kitchen:write"]) {
  const cook = await db.user.create({ data: createTestUser() });
  const { token } = await createApiCredential(db, cook.id, "Saved app", { scopes });
  const raw = async (method: string, path: string, body?: Json) => {
    const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) as unknown as Request;
    const args = { request, params: { "*": path.split("?")[0] }, context: { cloudflare: { env: null } } } as never;
    const response = await (method === "GET" ? loader : action)(args);
    const answer = (await response.json()) as Json;
    return { status: response.status, data: answer.data as Json, error: answer.error as Json };
  };
  const write = (method: string, recipeId: string) => {
    sent += 1;
    return raw(method, `saved-recipes/${recipeId}`, { clientMutationId: `change-${sent}` });
  };
  const read = async () => (await raw("GET", "saved-recipes")).data as Json;
  const recipe = (title: string, more: object = {}) => db.recipe.create({ data: { ...createTestRecipe(cook.id), title, ...more } });
  const cookbook = (title: string) => db.cookbook.create({ data: { title, authorId: cook.id } });
  const file = (cookbookId: string, recipeId: string, updatedAt: string) =>
    db.recipeInCookbook.create({ data: { cookbookId, recipeId, addedById: cook.id, updatedAt: new Date(updatedAt) } });
  return { cook, raw, write, read, recipe, cookbook, file };
}

const titles = (list: Json) => list.recipes.map((recipe: Json) => recipe.title);

describe("API v1 saved recipes", () => {
  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("lists what the Saved page lists, last saved first, saying where each is kept", async () => {
    const me = await cookWithToken();
    const friend = await cookWithToken();
    const [filed, both, kept] = [await friend.recipe("Filed"), await friend.recipe("Both"), await friend.recipe("Kept")];
    const weeknight = await me.cookbook("Weeknight");
    await me.file(weeknight.id, filed.id, "2026-01-01T00:00:00.000Z");
    await me.file(weeknight.id, both.id, "2026-01-02T00:00:00.000Z");
    await me.write("PUT", both.id);
    await me.write("PUT", kept.id);

    const list = await me.read();
    expect(list).toMatchObject({ changed: true, version: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(list.recipes.map(({ title, inSaved, cookbooks }: Json) => ({ title, inSaved, cookbooks }))).toEqual([
      { title: "Kept", inSaved: true, cookbooks: [] },
      { title: "Both", inSaved: true, cookbooks: [{ id: weeknight.id, title: "Weeknight" }] },
      { title: "Filed", inSaved: false, cookbooks: [{ id: weeknight.id, title: "Weeknight" }] },
    ]);
    expect(titles(list)).toEqual((await readSavedRecipesWithPrisma(db, me.cook.id)).map(({ title }) => title));
    // The rest is the summary the recipe list gives.
    const { inSaved: _inSaved, cookbooks: _cookbooks, ...summary } = list.recipes[0];
    expect(summary).toEqual((await me.raw("GET", "recipes?query=Kept")).data.recipes[0]);
    expect((await friend.read()).recipes).toEqual([]);
  });

  it("lists the cook's own recipe when one of their cookbooks has it, private or not", async () => {
    const me = await cookWithToken();
    const mine = await me.recipe("Mine", { visibility: "private" });
    await me.recipe("Not in a cookbook");
    await me.file((await me.cookbook("Weeknight")).id, mine.id, "2026-01-01T00:00:00.000Z");
    expect(titles(await me.read())).toEqual(["Mine"]);
  });

  it("says when nothing changed since the version asked about", async () => {
    const me = await cookWithToken();
    const recipe = await (await cookWithToken()).recipe("Kept");
    const { version } = await me.read();
    expect((await me.raw("GET", `saved-recipes?version=${version}`)).data).toEqual({ changed: false, version });
    await me.write("PUT", recipe.id);
    const later = (await me.raw("GET", `saved-recipes?version=${version}`)).data;
    expect(titles(later)).toEqual(["Kept"]);
    expect(later.version).not.toBe(version);
  });

  it("saves and takes out, and either is safe to send twice", async () => {
    const me = await cookWithToken();
    const recipe = await (await cookWithToken()).recipe("Kept");
    const body = { clientMutationId: "once" };
    const saved = await me.raw("PUT", `saved-recipes/${recipe.id}`, body);
    expect(saved).toMatchObject({ status: 200, data: { recipeId: recipe.id, inSaved: true, mutation: { clientMutationId: "once", replayed: false } } });
    expect((await me.raw("PUT", `saved-recipes/${recipe.id}`, body)).data.mutation.replayed).toBe(true);
    expect((await me.write("PUT", recipe.id)).status).toBe(200);
    expect(titles(await me.read())).toEqual(["Kept"]);

    const removed = await me.raw("DELETE", `saved-recipes/${recipe.id}?clientMutationId=out`);
    expect(removed).toMatchObject({ status: 200, data: { recipeId: recipe.id, inSaved: false, mutation: { clientMutationId: "out" } } });
    expect((await me.write("DELETE", recipe.id)).status).toBe(200);
    expect((await me.read()).recipes).toEqual([]);
  });

  it("leaves a recipe taken out of Saved in the cookbooks it is in", async () => {
    const me = await cookWithToken();
    const recipe = await (await cookWithToken()).recipe("Both");
    const cookbook = await me.cookbook("Weeknight");
    await me.file(cookbook.id, recipe.id, "2026-01-02T00:00:00.000Z");
    await me.write("PUT", recipe.id);
    await me.write("DELETE", recipe.id);
    expect((await me.read()).recipes).toMatchObject([{ title: "Both", inSaved: false, cookbooks: [{ id: cookbook.id }] }]);
  });

  it("won't save a recipe that's gone or private, and drops one that becomes so or whose cook is blocked", async () => {
    const me = await cookWithToken();
    const friend = await cookWithToken();
    const [secret, gone] = [await friend.recipe("Secret", { visibility: "private" }), await friend.recipe("Gone", { deletedAt: new Date() })];
    for (const id of [secret.id, gone.id, "missing"]) {
      expect(await me.write("PUT", id)).toMatchObject({ status: 404, error: { code: "not_found", details: { resource: "recipe", recipeId: id } } });
    }
    expect(await db.savedRecipe.count()).toBe(0);

    const [hides, stays, blocked] = [await friend.recipe("Hides"), await friend.recipe("Stays"), await (await cookWithToken()).recipe("Blocked")];
    for (const { id } of [hides, stays, blocked]) await me.write("PUT", id);
    await db.recipe.update({ where: { id: hides.id }, data: { visibility: "private" } });
    await blockChef(db, me.cook.id, blocked.chefId);
    expect(titles(await me.read())).toEqual(["Stays"]);
    await createContentReport(db, { reporterId: me.cook.id, targetType: "recipe", targetId: stays.id, reason: "spam" });
    const deleted = await friend.recipe("Deleted");
    await me.write("PUT", deleted.id);
    await db.recipe.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
    expect(titles(await me.read())).toEqual([]);
  });

  it("asks for a clientMutationId, and for the right to read or write the kitchen", async () => {
    const me = await cookWithToken();
    expect((await me.raw("PUT", "saved-recipes/any", {})).error).toMatchObject({ code: "validation_error" });
    expect((await me.raw("PUT", "saved-recipes/any", { clientMutationId: "a", note: "x" })).error).toMatchObject({ code: "validation_error" });
    const reader = await cookWithToken(["kitchen:read"]);
    expect((await reader.raw("GET", "saved-recipes")).status).toBe(200);
    expect((await reader.write("PUT", "any")).error).toMatchObject({ code: "insufficient_scope" });
    expect((await (await cookWithToken(["recipes:read"])).raw("GET", "saved-recipes")).error).toMatchObject({ code: "insufficient_scope" });
    expect((await me.raw("POST", "saved-recipes", {})).status).toBe(405);
  });
});
