// Planning use cases. They take a PlanStore port, so the same rules run against D1 in the Worker, SQLite in tests
// and the local adapter a self-hosted server uses.
import { parseLocalDate, startOfWeek, todayIn, type LocalDate } from "../model/local-date";
import { planTimeZone, type CookTimeZone } from "../model/time-zone";
import { parseMealType, type MealType } from "../model/meal-type";
import { compareEntries, entryVersion, planWeek, validateEntryInput, type PlanDay, type PlanEntry, type Validated } from "../model/plan-entry";

/**
 * Whose plan a use case works on: a cook's own, or a household's, changed by one of its cooks. The acting cook is who
 * adds entries, whose cooks count as last made and whose read rights decide which recipes may be planned. On a
 * household's plan, `householdChefIds` are the cooks who share a household with the acting cook (Households works them
 * out; Planning never asks it): their recipes are offered too, and their household recipes become readable.
 */
export type PlanScope = { cook: string } | { household: string; actingCook: string; householdChefIds?: ReadonlySet<string> };

export function actingCookOf(scope: PlanScope): string {
  return "cook" in scope ? scope.cook : scope.actingCook;
}

/** A plan as its store hands it out. The store's other methods take it back, so they know which plan it is. */
export type PlanSettings = { id: string; scope: PlanScope; firstDayOfWeek: number; timeZone: string };

export type StoredEntry = { entry: PlanEntry; removed: boolean };

export interface PlanStore {
  /** The scope's plan, made on first use. */
  planFor(scope: PlanScope): Promise<PlanSettings>;

  /** Moves the cook's own plan to a time zone. */
  setTimeZone(cookId: string, timeZone: string): Promise<void>;
  /** The plan's live entries from `from` to `to`, both days included. */
  entriesBetween(plan: PlanSettings, from: LocalDate, to: LocalDate): Promise<PlanEntry[]>;
  /** The title of a recipe the scope's acting cook may plan (one they can read that isn't deleted), or null. */
  plannableRecipeTitle(scope: PlanScope, recipeId: string): Promise<string | null>;
  /**
   * The recipes the acting cook may plan that are theirs, saved in their cookbooks or, on a household's plan, by the
   * household's cooks, by title, at most `limit`.
   */
  listPlannableRecipes(scope: PlanScope, limit: number): Promise<PlannableRecipe[]>;
  /** The entry with this id in this plan, removed ones included. */
  findEntry(plan: PlanSettings, entryId: string): Promise<StoredEntry | null>;
  // Each change below is one step: the store checks what it depends on as it writes, so of two changes at the same
  // moment the second sees the first.
  /**
   * Adds an entry at `index` among its meal's entries, or last without one or past the end, and numbers them in their
   * order. Answers its place, or null, with nothing changed, when an entry already has its id.
   */
  insertEntry(plan: PlanSettings, addedById: string, entry: Omit<PlanEntry, "position" | "listedScale">, index?: number): Promise<number | null>;
  /**
   * Marks a live entry of this plan removed; false when there was none, or when `seen` is given and the entry no longer
   * says what it did then (its day, meal, text and servings).
   */
  removeEntry(plan: PlanSettings, entryId: string, seen?: PlanEntry): Promise<boolean>;
  /** Moves a live entry of this plan, placing it as insertEntry does. Answers its place, or null as removeEntry answers false. */
  moveEntry(plan: PlanSettings, entryId: string, to: EntryPlace, seen?: PlanEntry): Promise<number | null>;
  /** When the cook last logged a live cook of each of these recipes; a recipe they never cooked is left out. */
  lastCooked(chefId: string, recipeIds: readonly string[]): Promise<Array<{ recipeId: string; cookedAt: Date }>>;
}

/** A day and meal type, and a place among that meal's other entries: last without an index. */
export type EntryPlace = { date: LocalDate; mealType: MealType; index?: number };

export type PlannableRecipe = { id: string; title: string };

export type PlanWeek = {
  today: LocalDate;
  start: LocalDate;
  firstDayOfWeek: number;
  timeZone: string;
  days: PlanDay[];
  /** The day, in the plan's time zone, the cook last made each recipe planned this week, by recipe id. */
  lastMade: Record<string, LocalDate>;
};

/**
 * The week holding `date`, or this week where the plan lives when `date` is null. `from` is the time zone the cook is
 * asking from, when it is known. Their own plan keeps it, so an agent and the calendar feed count the same days; a
 * household's plan is shown in it and keeps none, since its cooks can be in different places.
 */
export async function getWeek(store: PlanStore, scope: PlanScope, date: LocalDate | null, now: Date = new Date(), from: CookTimeZone | null = null): Promise<PlanWeek> {
  const plan = await store.planFor(scope);
  const timeZone = planTimeZone(plan.timeZone, from);
  if ("cook" in scope && timeZone !== plan.timeZone) await store.setTimeZone(scope.cook, timeZone);
  const today = todayIn(timeZone, now);
  const start = startOfWeek(date ?? today, plan.firstDayOfWeek);
  const days = planWeek(await store.entriesBetween(plan, start, planWeek([], start)[6].date), start);
  const recipeIds = [...new Set(days.flatMap((day) => day.entries.flatMap((entry) => (entry.recipeId ? [entry.recipeId] : []))))];
  const cooked = recipeIds.length ? await store.lastCooked(actingCookOf(scope), recipeIds) : [];
  const lastMade = Object.fromEntries(cooked.map(({ recipeId, cookedAt }) => [recipeId, todayIn(timeZone, cookedAt)]));
  return { today, start, firstDayOfWeek: plan.firstDayOfWeek, timeZone, days, lastMade };
}

/** What became of an add: the entry (`added` false when an earlier send of the same add made it), or why there is none. */
export type PlannedMeal =
  | { status: "planned"; added: boolean; entry: PlanEntry }
  | { status: "removed" }
  | { status: "recipe-unavailable" }
  | { status: "invalid"; error: string };

export class PlanEntryConflictError extends Error {
  constructor() {
    super("Another plan has an entry with this id.");
    this.name = "PlanEntryConflictError";
  }
}

/** The meal's other entries that day, in the order the plan shows them. */
async function slotOthers(store: PlanStore, plan: PlanSettings, slot: Pick<PlanEntry, "date" | "mealType">, entryId: string): Promise<PlanEntry[]> {
  const day = planWeek(await store.entriesBetween(plan, slot.date, slot.date), slot.date)[0];
  return day.entries.filter((entry) => entry.mealType === slot.mealType && entry.id !== entryId);
}

/**
 * Plans a recipe or a note at `index` among its meal's entries, or last without one. `entryId` comes from the caller
 * (a form token, an idempotency key), so sending the same add again returns the entry the first one made instead of
 * planning the meal twice, and never brings back one that has been removed since.
 */
export async function planMeal(store: PlanStore, scope: PlanScope, entryId: string, raw: Record<string, unknown>, index?: number): Promise<PlannedMeal> {
  const plan = await store.planFor(scope);
  const existing = await store.findEntry(plan, entryId);
  if (existing) return existing.removed ? { status: "removed" } : { status: "planned", added: false, entry: existing.entry };
  const input = validateEntryInput(raw);
  if (!input.ok) return { status: "invalid", error: input.error };
  const recipeTitle = input.value.recipeId ? await store.plannableRecipeTitle(scope, input.value.recipeId) : null;
  if (input.value.recipeId && recipeTitle === null) return { status: "recipe-unavailable" };
  const entry = { id: entryId, ...input.value, recipeTitle };
  const position = await store.insertEntry(plan, actingCookOf(scope), entry, index);
  if (position !== null) return { status: "planned", added: true, entry: { ...entry, position, listedScale: 0 } };
  // The same add, sent twice at once: the other one made the entry.
  const made = await store.findEntry(plan, entryId);
  if (!made) throw new PlanEntryConflictError();
  return made.removed ? { status: "removed" } : { status: "planned", added: false, entry: made.entry };
}

const PLAN_REFUSALS = { removed: "That meal was removed from the plan.", "recipe-unavailable": "That recipe isn't available to plan." } as const;

/** planMeal at the end of its meal, with a sentence for a person when there is no entry. */
export async function addEntry(store: PlanStore, scope: PlanScope, entryId: string, raw: Record<string, unknown>): Promise<Validated<PlanEntry>> {
  const planned = await planMeal(store, scope, entryId, raw);
  if (planned.status === "planned") return { ok: true, value: planned.entry };
  return { ok: false, error: planned.status === "invalid" ? planned.error : PLAN_REFUSALS[planned.status] };
}

export async function removeEntry(store: PlanStore, scope: PlanScope, entryId: string): Promise<boolean> {
  const plan = await store.planFor(scope);
  return store.removeEntry(plan, entryId);
}

/**
 * Moves an entry to a day and meal type, at `index` among that slot's entries (clamped to the slot), and numbers the
 * slot's entries in their new order. Drag and drop on the plan page calls it; the slot it left keeps its order.
 */
export async function moveEntry(
  store: PlanStore,
  scope: PlanScope,
  entryId: string,
  to: { date: unknown; mealType: unknown; index: number },
): Promise<Validated<PlanEntry>> {
  const plan = await store.planFor(scope);
  const found = await store.findEntry(plan, entryId);
  if (!found || found.removed) return { ok: false, error: "That meal isn't on your plan." };
  const date = parseLocalDate(to.date);
  if (!date) return { ok: false, error: "Choose a day for this meal." };
  const mealType = parseMealType(to.mealType);
  if (!mealType) return { ok: false, error: "Choose a meal type." };

  const position = await store.moveEntry(plan, entryId, { date, mealType, index: Math.max(Math.trunc(to.index) || 0, 0) });
  if (position === null) return { ok: false, error: "That meal isn't on your plan." };
  return { ok: true, value: { ...found.entry, date, mealType, position } };
}

/** What became of a change to one entry: done, or refused because the entry changed first, was removed or was never there. */
export type EntryChange = { status: "done" | "changed" | "removed" | "missing" };

export type EntryDestination = { date?: LocalDate; mealType?: MealType; index?: number };

/**
 * moveEntry for a client that may have queued the move offline. `baseVersion` is the entry's version (entryVersion)
 * when the client last saw it: if someone has changed the entry since, it stays as they left it. Whatever `to` leaves
 * out stays as it is; an entry sent to another meal without an index goes last there. A move already made is done, so
 * sending it again is safe.
 */
export async function moveEntryIfUnchanged(
  store: PlanStore,
  scope: PlanScope,
  entryId: string,
  to: EntryDestination,
  baseVersion?: string,
): Promise<EntryChange> {
  const plan = await store.planFor(scope);
  const goesTo = (entry: PlanEntry): EntryPlace => ({ date: to.date ?? entry.date, mealType: to.mealType ?? entry.mealType, index: to.index });
  const isThere = async (entry: PlanEntry) => {
    const { date, mealType, index } = goesTo(entry);
    if (date !== entry.date || mealType !== entry.mealType) return false;
    if (index === undefined) return true;
    const others = await slotOthers(store, plan, entry, entryId);
    return Math.min(index, others.length) === [entry, ...others].sort(compareEntries).indexOf(entry);
  };
  return changeIfUnchanged(store, plan, entryId, baseVersion, isThere, async (entry, seen) =>
    (await store.moveEntry(plan, entryId, goesTo(entry), seen)) !== null);
}

/**
 * Makes one change to an entry, unless it is already made or the entry has left `baseVersion`. `write` is given the
 * entry as `seen` when there is a version to hold it to, and answers false when the entry changed or went as it wrote:
 * then what the entry is by now says what to answer.
 */
async function changeIfUnchanged(
  store: PlanStore,
  plan: PlanSettings,
  entryId: string,
  baseVersion: string | undefined,
  isDone: (entry: PlanEntry) => Promise<boolean>,
  write: (entry: PlanEntry, seen?: PlanEntry) => Promise<boolean>,
): Promise<EntryChange> {
  const look = async (): Promise<EntryChange | PlanEntry> => {
    const found = await store.findEntry(plan, entryId);
    if (!found) return { status: "missing" };
    if (found.removed) return { status: "removed" };
    if (await isDone(found.entry)) return { status: "done" };
    if (baseVersion !== undefined && baseVersion !== (await entryVersion(found.entry))) return { status: "changed" };
    return found.entry;
  };
  const before = await look();
  if ("status" in before) return before;
  if (await write(before, baseVersion === undefined ? undefined : before)) return { status: "done" };
  const after = await look();
  return "status" in after ? after : { status: "changed" };
}

/** removeEntry for a client that may have queued it offline. An entry that is already gone is done, whatever its version was. */
export async function removeEntryIfUnchanged(store: PlanStore, scope: PlanScope, entryId: string, baseVersion?: string): Promise<EntryChange> {
  const plan = await store.planFor(scope);
  const change = await changeIfUnchanged(store, plan, entryId, baseVersion, async () => false, (_entry, seen) => store.removeEntry(plan, entryId, seen));
  return change.status === "done" ? { status: "removed" } : change;
}

/** How many recipes the plan page offers to pick from. */
export const PLANNABLE_RECIPE_LIMIT = 500;

/**
 * The recipes the plan page offers: the acting cook's own, those saved in their cookbooks and, on a household's plan,
 * the household's cooks' recipes they can read, by title. A recipe asked for by link (`?recipe=`) goes first when the
 * cook may plan it, and is ignored when they may not.
 */
export async function plannableRecipes(
  store: PlanStore,
  scope: PlanScope,
  chosenId: string | null,
): Promise<{ recipes: PlannableRecipe[]; chosenRecipeId: string | null }> {
  const [listed, chosenTitle] = await Promise.all([
    store.listPlannableRecipes(scope, PLANNABLE_RECIPE_LIMIT),
    chosenId ? store.plannableRecipeTitle(scope, chosenId) : null,
  ]);
  if (!chosenId || chosenTitle === null) return { recipes: listed, chosenRecipeId: null };
  return { recipes: [{ id: chosenId, title: chosenTitle }, ...listed.filter((recipe) => recipe.id !== chosenId)], chosenRecipeId: chosenId };
}
