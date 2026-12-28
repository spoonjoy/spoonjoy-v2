// @vitest-environment node
// Changes to a plan's entries, on the D1 store the Worker uses and on Prisma's, which has to behave the same.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { addEntry, entryVersion, moveEntry, moveEntryIfUnchanged, planMeal, prismaPlanStore, removeEntryIfUnchanged, type PlanScope, type PlanStore } from "~/domains/planning";
import { planStoreOn } from "~/domains/planning/index.server";
import { getDb } from "~/lib/db.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { migratedSqliteD1, type MigratedSqlite } from "../../helpers/migrated-sqlite";
import { flakyD1 } from "../../helpers/flaky-d1";

const PRISMA_D1_TRANSACTION_WARNING = "prisma:warn Cloudflare D1 does not support transactions yet.";
const ann: PlanScope = { cook: "ann" };
const home: PlanScope = { household: "h1", actingCook: "ann" };
const DAY = "2026-11-24";

let database: MigratedSqlite;
let db: PrismaClient;

beforeEach(async () => {
  const info = console.info;
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).startsWith(PRISMA_D1_TRANSACTION_WARNING)) Reflect.apply(info, console, args);
  });
  database = migratedSqliteD1();
  db = await getDb({ DB: database.binding as never });
  for (const id of ["ann", "ben"]) database.sqlite.prepare(`INSERT INTO "User" ("id", "email", "username") VALUES (?, ?, ?)`).run(id, `${id}@example.com`, id);
  database.sqlite.prepare(`INSERT INTO "Household" ("id", "name") VALUES ('h1', 'Home')`).run();
});

afterEach(() => {
  vi.restoreAllMocks();
  database.close();
});

const note = (title: string, mealType = "dinner") => ({ kind: "note", date: DAY, mealType, title });

async function meals(store: PlanStore, scope: PlanScope) {
  const entries = await store.entriesBetween(await store.planFor(scope), DAY, DAY);
  return entries.sort((a, b) => a.mealType.localeCompare(b.mealType) || a.position - b.position).map((e) => `${e.mealType} ${e.position} ${e.title}`);
}

describe.each([
  ["D1", "a cook's plan", ann], ["D1", "a household's plan", home],
  ["Prisma", "a cook's plan", ann], ["Prisma", "a household's plan", home],
] as const)("the %s store's entries on %s", (kind, _whose, scope) => {
  const open = () => planStoreOn(kind === "D1" ? database.binding : null, db);

  it("go last or at their place, move and leave, and the others keep their order", async () => {
    const store = open();
    for (const id of ["a", "b", "c"]) await addEntry(store, scope, id, note(id));
    expect(await planMeal(store, scope, "d", note("d"), 1)).toMatchObject({ status: "planned", added: true, entry: { position: 1 } });
    expect(await planMeal(store, scope, "e", note("e"), 99)).toMatchObject({ entry: { position: 4 } });
    expect(await meals(store, scope)).toEqual(["dinner 0 a", "dinner 1 d", "dinner 2 b", "dinner 3 c", "dinner 4 e"]);

    expect(await removeEntryIfUnchanged(store, scope, "a")).toEqual({ status: "removed" });
    expect(await moveEntryIfUnchanged(store, scope, "e", { index: 0 })).toEqual({ status: "done" });
    expect(await moveEntryIfUnchanged(store, scope, "b", { mealType: "lunch" })).toEqual({ status: "done" });
    expect(await meals(store, scope)).toEqual(["dinner 0 e", "dinner 1 d", "dinner 3 c", "lunch 0 b"]);
    // The next add closes the gap b left.
    expect(await planMeal(store, scope, "f", note("f"))).toMatchObject({ entry: { position: 3 } });
    expect(await meals(store, scope)).toEqual(["dinner 0 e", "dinner 1 d", "dinner 2 c", "dinner 3 f", "lunch 0 b"]);
  });

  it("change nothing when the entry isn't as it was seen, or isn't there", async () => {
    const store = open();
    const plan = await store.planFor(scope);
    await addEntry(store, scope, "a", note("a"));
    await addEntry(store, scope, "b", note("b"));
    const seen = { ...(await store.findEntry(plan, "b"))!.entry, title: "something else" };
    const front = { date: DAY, mealType: "dinner", index: 0 } as const;
    expect(await store.moveEntry(plan, "b", front, seen)).toBeNull();
    expect(await store.removeEntry(plan, "b", seen)).toBe(false);
    expect(await store.moveEntry(plan, "gone", front)).toBeNull();
    expect(await store.removeEntry(plan, "gone")).toBe(false);
    if (kind === "D1") expect(await meals(store, scope)).toEqual(["dinner 0 a", "dinner 1 b"]);
    expect(await meals(store, scope)).toHaveLength(2);
  });

  it("answers the entry already made when an add's id is taken as it writes, and refuses another plan's", async () => {
    const store = open();
    const plan = await store.planFor(scope);
    await addEntry(store, scope, "a", note("a"));
    // The first look runs before the other request's add is in.
    const late = (): PlanStore => ({ ...store, findEntry: vi.fn(store.findEntry).mockResolvedValueOnce(null) });
    expect(await planMeal(late(), scope, "a", note("a"))).toMatchObject({ status: "planned", added: false, entry: { title: "a" } });
    await store.removeEntry(plan, "a");
    expect(await planMeal(late(), scope, "a", note("a"))).toEqual({ status: "removed" });
    if ("cook" in scope) {
      await addEntry(store, { cook: "ben" }, "bens", note("ben's"));
      await expect(planMeal(store, scope, "bens", note("mine"))).rejects.toThrow("Another plan has an entry with this id.");
    }
  });
});

describe("a change that lost to another", () => {
  /** A store whose write is refused after `meanwhile` ran. */
  const losing = (store: PlanStore, meanwhile: () => Promise<unknown>): PlanStore => ({
    ...store,
    moveEntry: async () => { await meanwhile(); return null; },
  });

  it("answers what the entry is by then: moved there already, gone, or changed, even if it changed back", async () => {
    const store = planStoreOn(database.binding, db);
    const plan = await store.planFor(ann);
    const { entry } = (await planMeal(store, ann, "a", note("a"))) as Extract<Awaited<ReturnType<typeof planMeal>>, { status: "planned" }>;
    const baseVersion = await entryVersion(entry);
    const move = (meanwhile: () => Promise<unknown>) => moveEntryIfUnchanged(losing(store, meanwhile), ann, "a", { mealType: "lunch" }, baseVersion);
    expect(await move(async () => {})).toEqual({ status: "changed" });
    expect(await move(() => store.moveEntry(plan, "a", { date: DAY, mealType: "snack" }))).toEqual({ status: "changed" });
    await store.moveEntry(plan, "a", { date: DAY, mealType: "dinner" });
    expect(await move(() => store.moveEntry(plan, "a", { date: DAY, mealType: "lunch" }))).toEqual({ status: "done" });
    await store.moveEntry(plan, "a", { date: DAY, mealType: "dinner" });
    const gone = losing(store, () => store.removeEntry(plan, "a"));
    expect(await moveEntry(gone, ann, "a", { date: DAY, mealType: "lunch", index: 0 })).toEqual({ ok: false, error: "That meal isn't on your plan." });
    expect(await move(async () => {})).toEqual({ status: "removed" });
  });

  it("answers removed when the entry was removed as it wrote", async () => {
    const store = planStoreOn(database.binding, db);
    const plan = await store.planFor(ann);
    await addEntry(store, ann, "a", note("a"));
    expect(await moveEntryIfUnchanged(losing(store, () => store.removeEntry(plan, "a")), ann, "a", { mealType: "lunch" })).toEqual({ status: "removed" });
  });
});

describe("when D1's answer goes missing", () => {
  it.each(["lost", "lost-answer", "late"] as const)("a retried add, move and removal each happen once (%s)", async (outcome) => {
    const flaky = flakyD1(database.binding);
    const store = planStoreOn(flaky.binding, db);
    await addEntry(store, ann, "a", note("a"));
    const retry = <T>(write: () => Promise<T>) => retryD1Write({ scope: "test", delaysMs: [0, 0] }, write);
    flaky.failNext(/INSERT INTO "PlanEntry"/, outcome);
    expect(await retry(() => planMeal(store, ann, "b", note("b")))).toMatchObject({ status: "planned", entry: { position: 1 } });
    const baseVersion = await entryVersion((await store.findEntry(await store.planFor(ann), "b"))!.entry);
    flaky.failNext(/UPDATE "PlanEntry" SET "date"/, outcome);
    expect(await retry(() => moveEntryIfUnchanged(store, ann, "b", { mealType: "lunch", index: 0 }, baseVersion))).toEqual({ status: "done" });
    flaky.failNext(/SET "deletedAt"/, outcome);
    expect(await retry(() => removeEntryIfUnchanged(store, ann, "a"))).toEqual({ status: "removed" });
    expect(await meals(store, ann)).toEqual(["lunch 0 b"]);
  });

  it("passes on any other failure", async () => {
    const boom = new Error("boom");
    const store = planStoreOn({ ...database.binding, batch: async () => { throw boom; } }, db);
    await expect(addEntry(store, ann, "a", note("a"))).rejects.toBe(boom);
  });
});

it("passes on a failure to make the plan that isn't another request making it", async () => {
  const boom = new Error("boom");
  const store = prismaPlanStore({ mealPlan: { findUnique: async () => null, create: async () => { throw boom; } } } as never);
  await expect(store.planFor(ann)).rejects.toBe(boom);
});
