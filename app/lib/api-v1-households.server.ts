// API v1's answers about the households a cook is in (docs/api.md, "Households"): reading them all at once, starting,
// naming and leaving one, inviting and managing its people, and the shopping lists they share. The rules are the pages'
// own (~/domains/households-and-identity and ~/domains/pantry-and-shopping); this file turns them into what a client that
// works offline needs. api-v1.server.ts routes to it, authorizes the caller and makes each write safe to send again.
import {
  acceptInvite,
  can,
  changeMemberRole,
  createHousehold,
  createInvite,
  d1HouseholdStore,
  getHousehold,
  inviteStatus,
  leave,
  previewInvite,
  removeFromHousehold,
  renameHousehold,
  revokeInvite,
  UNKNOWN_INVITE,
  type HouseholdStore,
  type HouseholdView,
} from "~/domains/households-and-identity";
import {
  addHouseholdListItem,
  createHouseholdList,
  d1HouseholdListRecipes,
  d1HouseholdListStore,
  deleteHouseholdList,
  householdListsInFull,
  removeHouseholdListItem,
  setHouseholdListItemChecked,
  type HouseholdListStore,
} from "~/domains/pantry-and-shopping";
import type { ShoppingListPort } from "~/domains/planning";
import { contentVersion } from "~/domains/platform";
import type { ApiV1ErrorCode } from "~/lib/api-v1-contract.server";
import type { PlanApiResult as ApiResult } from "~/lib/api-v1-plan.server";
import type { D1ReadDatabase } from "~/lib/d1-read.server";
import { D1_WRITE_RETRY_AFTER_SECONDS, idForWriteToken, retryD1Write } from "~/lib/d1-write-retry.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

export type HouseholdApiCaller = {
  d1: D1ReadDatabase;
  userId: string;
  /** This server's address, for invite links. */
  origin: string;
  /** A stored photo's address as a client loads it. */
  photoUrl: (stored: string | null) => string | null;
};
type Body = Record<string, unknown>;

function refused(code: ApiV1ErrorCode, message: string, details?: unknown) {
  return { ok: false as const, code, message, details };
}

const missing = (resource: string, id: string) => refused("not_found", `You have no ${resource.replaceAll("_", " ")} with that id`, { resource, id });

/** The household rules' own refusal, in this API's terms. */
function refusal({ error, forbidden, unavailable }: { error: string; forbidden?: true; unavailable?: true }) {
  if (unavailable) return refused("temporarily_unavailable", error, { retryAfterSeconds: D1_WRITE_RETRY_AFTER_SECONDS });
  return refused(forbidden ? "not_allowed" : "validation_error", error);
}

function stores({ d1 }: HouseholdApiCaller): { households: HouseholdStore; lists: HouseholdListStore } {
  return { households: d1HouseholdStore(d1), lists: d1HouseholdListStore(d1) };
}

async function householdPayload(caller: HouseholdApiCaller, view: HouseholdView, now: Date) {
  const lists = await householdListsInFull(stores(caller).lists, { householdId: view.id, userId: caller.userId });
  return {
    id: view.id,
    version: await contentVersion([view.name]),
    name: view.name,
    myRole: view.me.role,
    members: await Promise.all(view.members.map(async ({ userId, username, photoUrl, role }) => ({
      userId,
      version: await contentVersion([role]),
      username,
      photoUrl: caller.photoUrl(photoUrl),
      role,
    }))),
    invites: view.invites
      .filter((invite) => inviteStatus(invite, now) === "usable")
      .map(({ id, role, email, expiresAt }) => ({ id, role, email, expiresAt: expiresAt.toISOString() })),
    lists: await Promise.all(lists.map(async (list) => ({ ...list, version: await contentVersion([list.name, list.items]) }))),
  };
}

/** Everything about the caller's households, or that nothing changed since the version they name. */
export async function readHouseholdsInFull(caller: HouseholdApiCaller, known: string | null) {
  const { households: store } = stores(caller);
  const now = new Date();
  const views = await Promise.all((await store.householdsFor(caller.userId)).map(({ id }) => getHousehold(store, id, caller.userId)));
  const households = await Promise.all(views.filter((view) => view !== null).map((view) => householdPayload(caller, view, now)));
  const version = await contentVersion(households);
  return { ok: true as const, data: known === version ? { changed: false as const, version } : { changed: true as const, version, households } };
}

/** What a write answers with: the household as it is now, or null when the caller is no longer in it. */
async function answer<T extends object>(caller: HouseholdApiCaller, householdId: string, more: T) {
  const view = await getHousehold(stores(caller).households, householdId, caller.userId);
  return { ok: true as const, data: { ...more, household: view && await householdPayload(caller, view, new Date()) } };
}

/** The version the client last saw, when it sent one: a string that isn't the current version means someone changed it. */
function isStale(body: Body, current: string): boolean {
  return body.baseVersion !== undefined && body.baseVersion !== current;
}

function overtaken(household: Awaited<ReturnType<typeof householdPayload>>, what: string) {
  return refused("edit_conflict", `${what} changed after the version you sent, so it stays as it is now`, { household });
}

async function conflict(caller: HouseholdApiCaller, view: HouseholdView, what: string) {
  return overtaken(await householdPayload(caller, view, new Date()), what);
}

/**
 * A removal's result, where a refusal counts as done once `isGone`: a try whose answer was lost, or someone else's
 * removal a moment earlier, leaves nothing to remove, and the rules then refuse for want of it.
 */
async function orAlreadyGone<T extends { ok: boolean }>(result: T, isGone: () => Promise<boolean>): Promise<T | { ok: true }> {
  return !result.ok && await isGone() ? { ok: true } : result;
}

/** The household a saved answer to one of these writes names, as it is now; null once the caller isn't in it. */
export async function householdNow(caller: HouseholdApiCaller, householdId: string) {
  return (await answer(caller, householdId, {})).data.household;
}

/** Runs `write` on a household of the caller's; not found when they aren't in it. */
async function inHousehold<T>(
  caller: HouseholdApiCaller,
  householdId: string,
  write: (view: HouseholdView) => Promise<ApiResult<T>>,
): Promise<ApiResult<T>> {
  const view = await getHousehold(stores(caller).households, householdId, caller.userId);
  return view ? write(view) : missing("household", householdId);
}

export const HOUSEHOLD_CREATE_FIELDS = ["clientMutationId", "name"] as const;

export async function startHousehold(caller: HouseholdApiCaller, body: Body, clientMutationId: string) {
  if (containsObjectionableContent(String(body.name))) return refused("validation_error", OBJECTIONABLE_CONTENT_MESSAGE);
  // The id comes from the cook and the clientMutationId, so the same request sent again finds the household it started.
  const id = await idForWriteToken("household", caller.userId, clientMutationId);
  const made = await retryD1Write({ scope: "household.create" }, () =>
    createHousehold(stores(caller).households, { id, userId: caller.userId, name: body.name, now: new Date() }));
  return made.ok ? answer(caller, id, { created: true as const }) : refusal(made);
}

export const HOUSEHOLD_RENAME_FIELDS = ["clientMutationId", "name", "baseVersion"] as const;

export function changeHouseholdName(caller: HouseholdApiCaller, householdId: string, body: Body) {
  return inHousehold(caller, householdId, async (view) => {
    if (containsObjectionableContent(String(body.name))) return refused("validation_error", OBJECTIONABLE_CONTENT_MESSAGE);
    if (body.name !== view.name && isStale(body, await contentVersion([view.name]))) return conflict(caller, view, "The household's name");
    const from = body.baseVersion === undefined || body.name === view.name ? undefined : view.name;
    const named = await retryD1Write({ scope: "household.rename" }, () =>
      renameHousehold(stores(caller).households, { householdId, userId: caller.userId, name: body.name, now: new Date(), from }));
    if (!named.ok) return refusal(named);
    const after = await answer(caller, householdId, {});
    // The rename only replaces the name it was checked against, so another name here is one set in between.
    if (from !== undefined && after.data.household && after.data.household.name !== named.value.name) return overtaken(after.data.household, "The household's name");
    return after;
  });
}

export const HOUSEHOLD_ROLE_FIELDS = ["clientMutationId", "role", "baseVersion"] as const;

export function changeHouseholdRole(caller: HouseholdApiCaller, householdId: string, targetId: string, body: Body) {
  return inHousehold(caller, householdId, async (view) => {
    const target = view.members.find(({ userId }) => userId === targetId);
    if (!target) return missing("household_member", targetId);
    if (body.role !== target.role && isStale(body, await contentVersion([target.role]))) return conflict(caller, view, "Their role");
    const from = body.baseVersion === undefined || body.role === target.role ? undefined : target.role;
    const changed = await retryD1Write({ scope: "household.role" }, () =>
      changeMemberRole(stores(caller).households, { householdId, userId: caller.userId, targetId, role: body.role, from }));
    if (!changed.ok) return refusal(changed);
    const after = await answer(caller, householdId, {});
    const now = after.data.household?.members.find(({ userId }) => userId === targetId);
    if (from !== undefined && now && now.role !== body.role) return overtaken(after.data.household!, "Their role");
    return after;
  });
}

export const HOUSEHOLD_DELETE_FIELDS = ["clientMutationId"] as const;

/** Takes someone out, or leaves when it is the caller. Someone who is already out leaves nothing to do. */
export async function removeHouseholdMember(caller: HouseholdApiCaller, householdId: string, targetId: string) {
  const { households: store } = stores(caller);
  const { userId } = caller;
  const removed = { removed: true as const, id: targetId };
  const view = await getHousehold(store, householdId, userId);
  if (!view) return targetId === userId ? { ok: true as const, data: { ...removed, household: null } } : missing("household", householdId);
  if (!view.members.some((member) => member.userId === targetId)) return answer(caller, householdId, removed);
  const out = await retryD1Write({ scope: "household.remove_member" }, async () =>
    orAlreadyGone(
      await (targetId === userId ? leave(store, { householdId, userId }) : removeFromHousehold(store, { householdId, userId, targetId })),
      async () => !(await store.members(householdId)).some((member) => member.userId === targetId),
    ));
  return out.ok ? answer(caller, householdId, removed) : refusal(out);
}

export const HOUSEHOLD_INVITE_FIELDS = ["clientMutationId", "role", "email"] as const;

/** An invite link, which only this answer holds: the token's hash is all that is stored. */
export function inviteToHousehold(caller: HouseholdApiCaller, householdId: string, body: Body) {
  return inHousehold(caller, householdId, async () => {
    const made = await createInvite(stores(caller).households, { householdId, userId: caller.userId, input: { role: body.role, email: body.email }, now: new Date() });
    if (!made.ok) return refusal(made);
    const { invite: { id, role, email, expiresAt }, token } = made.value;
    const url: string | null = `${caller.origin}/join/${token}`;
    return answer(caller, householdId, { created: true as const, invite: { id, url, role, email, expiresAt: expiresAt.toISOString() } });
  });
}

/** Turns an invite off. One that is already off, or never was, leaves nothing to do. */
export function turnOffHouseholdInvite(caller: HouseholdApiCaller, householdId: string, inviteId: string) {
  return inHousehold(caller, householdId, async (view) => {
    if (view.me.role !== "owner" || view.invites.some(({ id }) => id === inviteId)) {
      const off = await retryD1Write({ scope: "household.revoke_invite" }, () =>
        revokeInvite(stores(caller).households, { householdId, userId: caller.userId, inviteId, now: new Date() }));
      if (!off.ok) return refusal(off);
    }
    return answer(caller, householdId, { removed: true as const, id: inviteId });
  });
}

/** The token in a whole invite link, or in its last part alone; null when there is none. */
function inviteToken({ inviteUrl }: Body): string | null {
  if (typeof inviteUrl !== "string" || !inviteUrl.trim()) return null;
  return inviteUrl.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").at(-1)!;
}

const noInviteUrl = () => refused("validation_error", "inviteUrl must be the invite link");

export const HOUSEHOLD_INVITE_PREVIEW_FIELDS = ["inviteUrl"] as const;

/**
 * What an invite joins, without using it. As on the join page, one that can't be used doesn't say whose it was, and one
 * for a different address says so without giving the address.
 */
export async function previewHouseholdInvite(caller: HouseholdApiCaller, body: Body) {
  const token = inviteToken(body);
  if (token === null) return noInviteUrl();
  const invite = await previewInvite(stores(caller).households, token, new Date(), caller.userId);
  if (!invite) return refused("validation_error", UNKNOWN_INVITE);
  const { status, householdName, role, householdId = null, emailMismatch } = invite;
  const shown = status === "usable" || householdId !== null;
  return { ok: true as const, data: { invite: { status, householdName: shown ? householdName : null, role: shown ? role : null, householdId, ...(emailMismatch ? { forDifferentAddress: true as const } : {}) } } };
}

export const HOUSEHOLD_ACCEPT_FIELDS = ["clientMutationId", "inviteUrl"] as const;

/** Joins with a whole invite link, or its last part alone. */
export async function acceptHouseholdInvite(caller: HouseholdApiCaller, body: Body) {
  const token = inviteToken(body);
  if (token === null) return noInviteUrl();
  const { households: store } = stores(caller);
  const userEmail = await store.emailOf(caller.userId);
  // Someone who is in the household already is let through without spending a use, so a second try is safe.
  const accepted = await retryD1Write({ scope: "household.join" }, () => acceptInvite(store, { token, userId: caller.userId, userEmail, now: new Date() }));
  return accepted.ok ? answer(caller, accepted.value.householdId, { joined: accepted.value.joined }) : refusal(accepted);
}

export const HOUSEHOLD_LIST_FIELDS = ["clientMutationId", "name"] as const;

export function addHouseholdList(caller: HouseholdApiCaller, householdId: string, body: Body, clientMutationId: string) {
  return inHousehold(caller, householdId, async () => {
    const id = await idForWriteToken("household-list", caller.userId, `${householdId}:${clientMutationId}`);
    const made = await retryD1Write({ scope: "household_list.create" }, () =>
      createHouseholdList(stores(caller).lists, { id, householdId, userId: caller.userId, name: body.name, now: new Date() }));
    return made.ok ? answer(caller, householdId, { created: true as const, listId: id }) : refusal(made);
  });
}

export const HOUSEHOLD_LIST_DELETE_FIELDS = ["clientMutationId", "baseVersion"] as const;

/** Deletes a shared list with its items. One that is already gone leaves nothing to do. */
export function removeHouseholdList(caller: HouseholdApiCaller, householdId: string, listId: string, body: Body) {
  return inHousehold(caller, householdId, async (view) => {
    const { lists } = stores(caller);
    // Read before the version is checked, so a change after this read either fails that check or stops the delete.
    const state = body.baseVersion === undefined ? undefined : (await lists.listState(listId)) ?? undefined;
    const list = (await householdPayload(caller, view, new Date())).lists.find(({ id }) => id === listId);
    if (list) {
      if (isStale(body, list.version)) return conflict(caller, view, "The list");
      const isGone = async () => !(await lists.list(householdId, listId));
      const gone = await retryD1Write({ scope: "household_list.delete" }, async () =>
        orAlreadyGone(await deleteHouseholdList(lists, { householdId, listId, userId: caller.userId, state }), isGone));
      if (!gone.ok) return refusal(gone);
      if (state !== undefined && !(await isGone())) return conflict(caller, view, "The list");
    }
    return answer(caller, householdId, { removed: true as const, id: listId });
  });
}

/** Runs `write` on a shared list of the caller's; not found when the household has no such list. */
function onList<T>(caller: HouseholdApiCaller, householdId: string, listId: string, write: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  return inHousehold(caller, householdId, async () =>
    (await stores(caller).lists.list(householdId, listId)) ? write() : missing("household_list", listId));
}

export const HOUSEHOLD_ITEM_FIELDS = ["clientMutationId", "text"] as const;

export function addHouseholdItem(caller: HouseholdApiCaller, householdId: string, listId: string, body: Body, clientMutationId: string) {
  return onList(caller, householdId, listId, async () => {
    const id = await idForWriteToken("household-list-item", caller.userId, `${listId}:${clientMutationId}`);
    const added = await retryD1Write({ scope: "household_list_item.add" }, () =>
      addHouseholdListItem(stores(caller).lists, { id, householdId, listId, userId: caller.userId, text: body.text, now: new Date() }));
    return added.ok ? answer(caller, householdId, { created: true as const, itemId: id }) : refusal(added);
  });
}

export const HOUSEHOLD_ITEM_CHECK_FIELDS = ["clientMutationId", "checked"] as const;

export function checkHouseholdItem(caller: HouseholdApiCaller, householdId: string, listId: string, itemId: string, body: Body) {
  return onList(caller, householdId, listId, async () => {
    const { checked } = body;
    if (typeof checked !== "boolean") return refused("validation_error", "checked must be true or false");
    const { lists } = stores(caller);
    if (!(await lists.items(listId)).some(({ id }) => id === itemId)) return missing("household_list_item", itemId);
    const set = await retryD1Write({ scope: "household_list_item.check" }, () =>
      setHouseholdListItemChecked(lists, { householdId, listId, itemId, userId: caller.userId, checked, now: new Date() }));
    return set.ok ? answer(caller, householdId, {}) : refusal(set);
  });
}

/** Takes an item off a shared list. One that is already gone leaves nothing to do. */
export function removeHouseholdItem(caller: HouseholdApiCaller, householdId: string, listId: string, itemId: string) {
  return onList(caller, householdId, listId, async () => {
    const gone = await retryD1Write({ scope: "household_list_item.remove" }, () =>
      removeHouseholdListItem(stores(caller).lists, { householdId, listId, itemId, userId: caller.userId }));
    return gone.ok ? answer(caller, householdId, { removed: true as const, id: itemId }) : refusal(gone);
  });
}

/** The household whose meal plan the caller names, and whether they may change it. Everyone in it reads the plan. */
export function householdForPlan(caller: HouseholdApiCaller, householdId: string) {
  return inHousehold(caller, householdId, async ({ id, me }) => ({ ok: true as const, data: { id, canEdit: can(me, "edit-shared") } }));
}

/** One of the household's lists, for its planned meals to go on, or null when it has no such list. */
export async function sharedListForPlanDays(caller: HouseholdApiCaller, householdId: string, listId: string): Promise<ShoppingListPort | null> {
  const list = await stores(caller).lists.list(householdId, listId);
  return list && d1HouseholdListRecipes(caller.d1, { listId: list.id, userId: caller.userId });
}
