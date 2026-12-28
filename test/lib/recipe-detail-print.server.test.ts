// @vitest-environment node
// The recipe page's one-page recipe: the loader reads the view a person keeps and their own next-time
// notes, and the saveRecipeView action keeps a new view, on D1 and on Prisma.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FormData as UndiciFormData, Request as UndiciRequest } from "undici";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { handleRecipeDetailAction, loadRecipeDetail } from "~/lib/recipe-detail.server";
import { DEFAULT_RECIPE_VIEW } from "~/domains/cooking";
import { readRecipeView, saveRecipeView } from "~/domains/cooking/index.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";

const LARGER = { ...DEFAULT_RECIPE_VIEW, largeText: true };

async function cookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0]!;
}

async function makeUser() {
  return db.user.create({
    data: { email: faker.internet.email(), username: `cook_${faker.string.alphanumeric(10).toLowerCase()}` },
  });
}

function context(env: Record<string, unknown> | null) {
  return { cloudflare: { env } } as never;
}

describe("the recipe page's view and notes", () => {
  let d1: SqliteD1;
  let cookId: string;
  let otherId: string;
  let recipeId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
    const chef = await makeUser();
    cookId = (await makeUser()).id;
    otherId = (await makeUser()).id;
    recipeId = (await db.recipe.create({ data: { title: "Dal", chefId: chef.id } })).id;
    await db.recipeSpoon.create({ data: { chefId: cookId, recipeId, nextTime: "  More cumin.  ", cookedAt: new Date("2026-01-02") } });
    await db.recipeSpoon.create({ data: { chefId: cookId, recipeId, nextTime: null, cookedAt: new Date("2026-01-03") } });
    await db.recipeSpoon.create({ data: { chefId: otherId, recipeId, nextTime: "Less salt.", cookedAt: new Date("2026-01-04") } });
    await saveRecipeView(db, cookId, LARGER);
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function load(userId: string | null, env: Record<string, unknown> | null, { query = "", cookieHeader = "" } = {}) {
    const headers = new Headers();
    const cookies = [userId ? await cookie(userId) : "", cookieHeader].filter(Boolean).join("; ");
    if (cookies) headers.set("Cookie", cookies);
    return loadRecipeDetail({
      request: new UndiciRequest(`http://localhost/recipes/${recipeId}${query}`, { headers }) as unknown as Request,
      params: { id: recipeId },
      context: context(env),
    });
  }

  it("reads the view a signed-in person keeps, on D1 and on Prisma, and the defaults signed out", async () => {
    expect((await load(cookId, { DB: d1.binding })).recipeView).toEqual(LARGER);
    expect((await load(cookId, null)).recipeView).toEqual(LARGER);
    expect((await load(otherId, null)).recipeView).toEqual(DEFAULT_RECIPE_VIEW);
    expect((await load(null, null)).recipeView).toEqual(DEFAULT_RECIPE_VIEW);
  });

  it("writes amounts in the units a print link names, over the cook's own", async () => {
    expect((await load(null, null, { query: "?print=1&units=metric", cookieHeader: "sj_units=us" })).unitSystem).toBe("metric");
    expect((await load(null, null, { query: "?print=1" })).unitSystem).toBe("original");
  });

  it("carries only the reader's own next-time notes, trimmed, and none signed out", async () => {
    expect((await load(cookId, null)).nextTimeNotes).toEqual(["More cumin."]);
    expect((await load(otherId, null)).nextTimeNotes).toEqual(["Less salt."]);
    expect((await load(null, null)).nextTimeNotes).toEqual([]);
  });
});

describe("saving the view from the recipe page", () => {
  let d1: SqliteD1;
  let cookId: string;
  let recipeId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    d1 = sqliteD1();
    cookId = (await makeUser()).id;
    recipeId = (await db.recipe.create({ data: { title: "Dal", chefId: cookId } })).id;
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  async function save(fields: Record<string, string>, env: Record<string, unknown> | null) {
    const body = new UndiciFormData();
    body.append("intent", "saveRecipeView");
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    return handleRecipeDetailAction({
      request: new UndiciRequest(`http://localhost/recipes/${recipeId}`, {
        method: "POST",
        headers: { cookie: await cookie(cookId) },
        body,
      }) as unknown as Request,
      params: { id: recipeId },
      context: context(env),
    });
  }

  it("keeps the posted choices for every recipe and answers with them, on D1", async () => {
    const answer = await save({ miseEnPlace: "true", stepAmounts: "false", notes: "true", largeText: "true" }, { DB: d1.binding });
    const kept = { miseEnPlace: true, stepAmounts: false, notes: true, largeText: true };
    expect(answer).toEqual({ success: true, intent: "saveRecipeView", recipeView: kept });
    expect(await readRecipeView(db, cookId)).toEqual(kept);
  });

  it("changes only the choices posted, so one made on another device since stays, on Prisma", async () => {
    await saveRecipeView(db, cookId, { notes: false });
    const answer = await save({ largeText: "true" }, null);
    expect(answer).toMatchObject({ recipeView: { ...DEFAULT_RECIPE_VIEW, notes: false, largeText: true } });
  });

  it("answers 503 when other changes land under every try", async () => {
    let turn = true;
    const busy = {
      ...d1.binding,
      batch: async (statements: Parameters<SqliteD1["binding"]["batch"]>[0]) => {
        if (statements.length > 1) await saveRecipeView(d1.binding as never, cookId, { notes: (turn = !turn) });
        return d1.binding.batch(statements);
      },
    };
    const answer = (await save({ largeText: "true" }, { DB: busy })) as { init?: { status?: number } };
    expect(answer.init?.status).toBe(503);
    expect((await readRecipeView(db, cookId)).largeText).toBe(false);
  });

  // A D1 binding that answers the session check and throws on anything else, as a failing save sees it.
  const failingSaves = (thrown: unknown) => ({
    prepare: (sql: string) => {
      if (sql.includes('"sessionVersion"')) return d1.binding.prepare(sql);
      throw thrown;
    },
    batch: async () => [],
  });

  it("answers 503 and keeps nothing when the save fails", async () => {
    const broken = failingSaves(new Error("boom"));
    const answer = (await save({ largeText: "true" }, { DB: broken })) as { init?: { status?: number }; data?: unknown };
    expect(answer.init?.status).toBe(503);
    expect(answer.data).toEqual({ success: false, intent: "saveRecipeView", error: 'Your layout wasn\'t saved: the database answered "boom".' });
    expect(await readRecipeView(db, cookId)).toEqual(DEFAULT_RECIPE_VIEW);
  });

  it("quotes what came back when the database throws something other than an Error", async () => {
    const broken = failingSaves("D1 is read-only");
    const answer = (await save({ largeText: "true" }, { DB: broken })) as { data?: unknown };
    expect(answer.data).toMatchObject({ error: 'Your layout wasn\'t saved: the database answered "D1 is read-only".' });
  });
});
