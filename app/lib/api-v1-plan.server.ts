// The meal plan's API v1 answers (docs/api.md, "Meal plan"): reading days, syncing what changed, adding, moving and
// removing entries, putting days on the shopping list, and the calendar link. The rules are Planning's; this file turns them into what a client that works offline needs.
// api-v1.server.ts routes to it, authorizes the caller and makes each write safe to send again.
import type { PrismaClient } from "@prisma/client";
import {
  addDays,
  addPlannedMealsToList,
  entryVersion,
  feedLinkMadeAt,
  feedLinkUrl,
  isOnList,
  makeFeedLink,
  moveEntryIfUnchanged,
  parseLocalDate,
  parseMealType,
  planMeal,
  prismaFeedLinkStore,
  prismaPlanReads,
  removeEntryIfUnchanged,
  revokeFeedLink,
  webcalUrl,
  type EntryDestination,
  type LocalDate,
  type PlanEntryDetails,
  type PlannedRecipe,
  type PlanScope,
  type PlanSettings,
  type ShoppingListPort,
} from "~/domains/planning";
import { planStoreOn } from "~/domains/planning/index.server";
import type { ApiV1ErrorCode } from "~/lib/api-v1-contract.server";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { idForWriteToken, retryD1Write } from "~/lib/d1-write-retry.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

/** The most days one read of the plan answers. */
export const MAX_PLAN_DAYS = 92;
/** The most days that go on the shopping list at once. */
export const MAX_SHOPPING_DAYS = 7;

export type PlanApiResult<T> = { ok: true; data: T } | { ok: false; code: ApiV1ErrorCode; message: string; details?: unknown };

/** Who is asking, which plan they named (none is their own), the household whose plan it is, if any, and how a recipe's cover becomes a URL. */
export type PlanApiCaller = {
  db: PrismaClient;
  /** The request's D1 binding, which the plan's changes go to; null where there is none. */
  d1: D1ReadDatabase | null;
  viewer: { id: string; householdChefIds?: ReadonlySet<string> };
  planId: string | null;
  household: { id: string; canEdit: boolean } | null;
  coverUrl: (cover: NonNullable<PlannedRecipe["cover"]>) => string | null;
};

type SyncPoint = { updatedAt: Date; id: string | null };

function refused(code: ApiV1ErrorCode, message: string, details?: unknown) {
  return { ok: false as const, code, message, details };
}

function invalid(message: string) {
  return refused("validation_error", message);
}

async function callersPlan({ db, d1, viewer, planId, household }: PlanApiCaller, use: "read" | "change"): Promise<PlanApiResult<PlanSettings>> {
  if (use === "change" && household && !household.canEdit) {
    return refused("not_allowed", "View-only members read the household's plan but can't change it.");
  }
  const plan = await planStoreOn(d1, db).planFor(
    household ? { household: household.id, actingCook: viewer.id, householdChefIds: viewer.householdChefIds } : { cook: viewer.id },
  );
  if (planId !== null && planId !== plan.id) return refused("not_found", "That meal plan isn't yours to open", { resource: "plan", planId });
  return { ok: true, data: plan };
}

/** The caller's own plan: a household's has no calendar link. */
async function planWithLink(caller: PlanApiCaller): Promise<PlanApiResult<PlanSettings>> {
  return caller.household ? invalid("A household's plan has no calendar link") : callersPlan(caller, "read");
}

function planPayload(plan: PlanSettings) {
  return "household" in plan.scope
    ? { id: plan.id, kind: "household" as const, householdId: plan.scope.household }
    : { id: plan.id, kind: "cook" as const };
}

async function entryPayload({ entry, recipe, addedBy, changedAt }: PlanEntryDetails, coverUrl: PlanApiCaller["coverUrl"]) {
  return {
    id: entry.id,
    version: await entryVersion(entry),
    date: entry.date,
    mealType: entry.mealType,
    position: entry.position,
    kind: entry.kind,
    recipe: recipe && { id: recipe.id, title: recipe.title, coverImageUrl: recipe.cover && coverUrl(recipe.cover), state: recipe.state },
    title: entry.title,
    note: entry.note,
    scaleFactor: entry.scaleFactor,
    onShoppingList: isOnList(entry),
    addedBy,
    updatedAt: changedAt.toISOString(),
  };
}

async function entryPayloadById(caller: PlanApiCaller, plan: PlanSettings, entryId: string) {
  const [details] = await prismaPlanReads(caller.db).entries(plan, caller.viewer, { ids: [entryId] });
  return entryPayload(details!, caller.coverUrl);
}

function daysOf(range: { from?: unknown; to?: unknown }, most: number): PlanApiResult<{ from: LocalDate; to: LocalDate }> {
  const from = parseLocalDate(range.from);
  const to = parseLocalDate(range.to);
  if (!from || !to) return invalid("from and to must each be a day, as YYYY-MM-DD");
  if (to < from) return invalid("to must be the same day as from, or later");
  if (to > addDays(from, most - 1)) return invalid(`from and to can span at most ${most} days`);
  return { ok: true, data: { from, to } };
}

export async function readPlan(caller: PlanApiCaller, range: { from: string | null; to: string | null }) {
  const days = daysOf(range, MAX_PLAN_DAYS);
  if (!days.ok) return days;
  const plan = await callersPlan(caller, "read");
  if (!plan.ok) return plan;
  const reads = prismaPlanReads(caller.db);
  // The last change is read before the entries, so a change made in between is synced again rather than missed.
  const lastChange = (await reads.changes(plan.data)).at(-1) ?? null;
  const entries = await reads.entries(plan.data, caller.viewer, days.data);
  return {
    ok: true as const,
    data: {
      plan: planPayload(plan.data),
      timeZone: plan.data.timeZone,
      firstDayOfWeek: plan.data.firstDayOfWeek,
      entries: await Promise.all(entries.map((entry) => entryPayload(entry, caller.coverUrl))),
      lastChange: lastChange && { updatedAt: lastChange.changedAt, id: lastChange.id },
    },
  };
}

export async function syncPlan(caller: PlanApiCaller, since: SyncPoint | null, limit: number) {
  const plan = await callersPlan(caller, "read");
  if (!plan.ok) return plan;
  const reads = prismaPlanReads(caller.db);
  const waiting = (await reads.changes(plan.data)).filter(({ id, changedAt }) => {
    if (since === null || changedAt > since.updatedAt) return true;
    return since.id !== null && changedAt.getTime() === since.updatedAt.getTime() && id > since.id;
  });
  const page = waiting.slice(0, limit);
  const details = new Map(
    (await reads.entries(plan.data, caller.viewer, { ids: page.map(({ id }) => id) })).map((found) => [found.entry.id, found]),
  );
  const last = page.at(-1);
  return {
    ok: true as const,
    data: {
      plan: planPayload(plan.data),
      changes: await Promise.all(page.map(async ({ id, changedAt }) => {
        // Entries are only ever marked removed, so each one the plan had is still there to read.
        const found = details.get(id)!;
        return {
          action: found.removed ? ("delete" as const) : ("upsert" as const),
          id,
          changedAt: changedAt.toISOString(),
          entry: found.removed ? null : await entryPayload(found, caller.coverUrl),
        };
      })),
      lastChange: last ? { updatedAt: last.changedAt, id: last.id } : null,
      hasMore: waiting.length > limit,
    },
  };
}

function placeOf(value: unknown): PlanApiResult<number | undefined> {
  if (value === undefined || (Number.isInteger(value) && (value as number) >= 0)) return { ok: true, data: value as number | undefined };
  return invalid("position must be a whole number from 0, the meal's first place");
}

export const PLAN_ENTRY_CREATE_FIELDS = ["clientMutationId", "kind", "date", "mealType", "position", "recipeId", "title", "note", "scaleFactor"] as const;

export async function addPlanEntry(caller: PlanApiCaller, clientMutationId: string, body: Record<string, unknown>) {
  const position = placeOf(body.position);
  if (!position.ok) return position;
  for (const field of ["title", "note"]) {
    const value = body[field];
    if (value !== undefined && typeof value !== "string") return invalid(`${field} must be a string`);
    if (containsObjectionableContent(value)) return invalid(`${field}: ${OBJECTIONABLE_CONTENT_MESSAGE}`);
  }
  const plan = await callersPlan(caller, "change");
  if (!plan.ok) return plan;
  // The id comes from the cook and the clientMutationId, so the same add finds its entry however late it is sent again.
  const entryId = await idForWriteToken("plan-entry", caller.viewer.id, caller.household ? `${caller.household.id}:${clientMutationId}` : clientMutationId);
  const planned = await retryD1Write({ scope: "plan_entry.add" }, () =>
    planMeal(planStoreOn(caller.d1, caller.db), plan.data.scope, entryId, body, position.data));
  if (planned.status === "invalid") return invalid(planned.error);
  if (planned.status === "recipe-unavailable") {
    return refused("recipe_unavailable", "That recipe was deleted or is no longer shared with you, so it can't be planned", { recipeId: body.recipeId });
  }
  const removed = planned.status === "removed";
  return {
    ok: true as const,
    data: {
      created: planned.status === "planned" && planned.added,
      removed,
      id: entryId,
      entry: removed ? null : await entryPayloadById(caller, plan.data, entryId),
    },
  };
}

function baseVersionOf(value: unknown): PlanApiResult<string | undefined> {
  if (value === undefined || (typeof value === "string" && value.trim())) return { ok: true, data: value as string | undefined };
  return invalid("baseVersion must be the entry's version");
}

function missingEntry(entryId: string) {
  return refused("not_found", "That meal isn't on this plan", { resource: "plan_entry", entryId });
}

async function changedEntry(caller: PlanApiCaller, plan: PlanSettings, entryId: string) {
  return refused("edit_conflict", "This meal changed after the version you sent, so it stays as it is now", {
    entryId,
    entry: await entryPayloadById(caller, plan, entryId),
  });
}

export const PLAN_ENTRY_MOVE_FIELDS = ["clientMutationId", "date", "mealType", "position", "baseVersion"] as const;

export async function movePlanEntry(caller: PlanApiCaller, entryId: string, body: Record<string, unknown>) {
  const to: EntryDestination = {};
  if (body.date !== undefined) {
    const date = parseLocalDate(body.date);
    if (!date) return invalid("date must be a day, as YYYY-MM-DD");
    to.date = date;
  }
  if (body.mealType !== undefined) {
    const mealType = parseMealType(body.mealType);
    if (!mealType) return invalid("Choose a meal type.");
    to.mealType = mealType;
  }
  const position = placeOf(body.position);
  if (!position.ok) return position;
  to.index = position.data;
  if (Object.values(to).every((value) => value === undefined)) return invalid("Send where the meal goes: date, mealType or position");
  const baseVersion = baseVersionOf(body.baseVersion);
  if (!baseVersion.ok) return baseVersion;
  const plan = await callersPlan(caller, "change");
  if (!plan.ok) return plan;
  const moved = await retryD1Write({ scope: "plan_entry.move" }, () =>
    moveEntryIfUnchanged(planStoreOn(caller.d1, caller.db), plan.data.scope, entryId, to, baseVersion.data));
  if (moved.status === "missing") return missingEntry(entryId);
  if (moved.status === "removed") return refused("edit_conflict", "This meal was removed from the plan, so it can't move", { entryId, entry: null });
  if (moved.status === "changed") return changedEntry(caller, plan.data, entryId);
  return { ok: true as const, data: { entry: await entryPayloadById(caller, plan.data, entryId) } };
}

export async function removePlanEntry(caller: PlanApiCaller, entryId: string, base: unknown) {
  const baseVersion = baseVersionOf(base);
  if (!baseVersion.ok) return baseVersion;
  const plan = await callersPlan(caller, "change");
  if (!plan.ok) return plan;
  const removed = await retryD1Write({ scope: "plan_entry.remove" }, () =>
    removeEntryIfUnchanged(planStoreOn(caller.d1, caller.db), plan.data.scope, entryId, baseVersion.data));
  if (removed.status === "missing") return missingEntry(entryId);
  if (removed.status === "changed") return changedEntry(caller, plan.data, entryId);
  return { ok: true as const, data: { removed: true, id: entryId } };
}

export const PLAN_SHOPPING_FIELDS = ["clientMutationId", "from", "to", "listId"] as const;

/** Puts the meals planned on these days, on any plan the caller may use, on the list `openList` opens. */
export async function shopForDays({ db, d1 }: Pick<PlanApiCaller, "db" | "d1">, scope: PlanScope, openList: () => Promise<ShoppingListPort>, body: Record<string, unknown>) {
  const days = daysOf(body, MAX_SHOPPING_DAYS);
  if (!days.ok) return days;
  const { meals, missing } = await addPlannedMealsToList(planStoreOn(d1, db), await openList(), scope, days.data);
  return { ok: true as const, data: { added: meals, missing } };
}

/**
 * A cook's own plan goes on their own list, which `openOwnList` opens. A household's goes on the one of its lists the
 * request names, which `openSharedList` finds.
 */
export async function shopForPlan(
  caller: PlanApiCaller,
  openOwnList: () => Promise<ShoppingListPort>,
  openSharedList: (householdId: string, listId: string) => Promise<ShoppingListPort | null>,
  body: Record<string, unknown>,
) {
  const { household } = caller;
  if (!household && body.listId !== undefined) return invalid("listId is only for a household's plan");
  if (household && (typeof body.listId !== "string" || !body.listId)) return invalid("listId must be one of the household's shopping lists");
  const plan = await callersPlan(caller, "change");
  if (!plan.ok) return plan;
  const shared = household && await openSharedList(household.id, body.listId as string);
  if (household && !shared) return refused("not_found", "That list isn't in this household.", { resource: "household_list", id: body.listId });
  const shopped = await shopForDays(caller, plan.data.scope, shared ? async () => shared : openOwnList, body);
  return shopped.ok ? { ok: true as const, data: { plan: planPayload(plan.data), ...shopped.data } } : shopped;
}

export async function readCalendarLink(caller: PlanApiCaller) {
  const plan = await planWithLink(caller);
  if (!plan.ok) return plan;
  const madeAt = await feedLinkMadeAt(planStoreOn(caller.d1, caller.db), prismaFeedLinkStore(caller.db), caller.viewer.id);
  return { ok: true as const, data: { plan: planPayload(plan.data), link: madeAt && { createdAt: madeAt.toISOString() } } };
}

/**
 * Makes the caller's calendar link. Only this answer ever holds it: the plan keeps the token's hash, so the answer is
 * not recorded for replay.
 */
export async function makeCalendarLink({ db, d1, viewer }: Pick<PlanApiCaller, "db" | "d1" | "viewer">, origin: string) {
  const links = prismaFeedLinkStore(db);
  const store = planStoreOn(d1, db);
  const replaced = (await feedLinkMadeAt(store, links, viewer.id)) !== null;
  const createdAt = new Date();
  // Each try makes a fresh token and replaces the stored hash, so the token returned is the one that works.
  const token = await retryD1Write({ scope: "calendar_feed.make" }, () => makeFeedLink(store, links, viewer.id, createdAt));
  const url = feedLinkUrl(origin, token);
  return { link: { createdAt: createdAt.toISOString(), url, webcalUrl: webcalUrl(url) }, replaced };
}

/** Turns the caller's calendar link off; false when there was none. */
export async function removeCalendarLink({ db, d1, viewer }: Pick<PlanApiCaller, "db" | "d1" | "viewer">) {
  return retryD1Write({ scope: "calendar_feed.revoke" }, () => revokeFeedLink(planStoreOn(d1, db), prismaFeedLinkStore(db), viewer.id));
}

export async function answerNewCalendarLink(caller: PlanApiCaller, origin: string) {
  const plan = await planWithLink(caller);
  if (!plan.ok) return plan;
  return { ok: true as const, data: { plan: planPayload(plan.data), ...(await makeCalendarLink(caller, origin)) } };
}

export async function answerCalendarLinkOff(caller: PlanApiCaller) {
  const plan = await planWithLink(caller);
  if (!plan.ok) return plan;
  await removeCalendarLink(caller);
  return { ok: true as const, data: { plan: planPayload(plan.data), link: null } };
}
