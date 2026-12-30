// What the MCP tools do in the households a person is in: the people, the shopping lists they share, and the shared meal
// plan's scope. The rules are the pages' own (~/domains/households-and-identity and ~/domains/pantry-and-shopping).
import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import { formatQuantity, unitBesideName } from "~/domains/food-knowledge";
import {
  acceptInvite,
  can,
  changeMemberRole,
  createHousehold,
  createInvite,
  d1HouseholdStore,
  getHousehold,
  householdChefIdsFor,
  inviteStatus,
  leave,
  removeFromHousehold,
  renameHousehold,
  revokeInvite,
} from "~/domains/households-and-identity";
import {
  addHouseholdListItem,
  createHouseholdList,
  d1HouseholdListRecipes,
  d1HouseholdListStore,
  deleteHouseholdList,
  getHouseholdList,
  removeHouseholdListItem,
  setHouseholdListItemChecked,
} from "~/domains/pantry-and-shopping";
import type { PlanScope, ShoppingListPort } from "~/domains/planning";
import { ApiAuthError } from "~/lib/api-auth.server";
import { d1Binding, type D1ReadDatabase } from "~/lib/d1-read.server";
import { idForWriteToken } from "~/lib/d1-write-retry.server";
import { containsObjectionableContent, OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

export interface HouseholdCaller {
  d1: D1ReadDatabase;
  userId: string;
  /** This server's address, for links. */
  origin: string;
}

/** Households are stored through D1, which a local stdio server may not have. */
export function householdCaller(DB: unknown, userId: string, origin: string): HouseholdCaller {
  const d1 = d1Binding(DB);
  if (!d1) throw new SpoonjoyRefusal("This server has no households.", 503);
  return { d1, userId, origin };
}

type Refusal = { ok: false; error: string; forbidden?: true; unavailable?: true };

/** The value, or the rule's own words as the tool's refusal. */
function allowed<T>(result: { ok: true; value: T } | Refusal): T {
  if (!result.ok) throw new SpoonjoyRefusal(result.error, result.forbidden ? 403 : result.unavailable ? 503 : 400);
  return result.value;
}

function decentName(name: unknown): unknown {
  if (typeof name === "string" && containsObjectionableContent(name)) throw new ApiAuthError(OBJECTIONABLE_CONTENT_MESSAGE, 400);
  return name;
}

async function household({ d1, userId, origin }: HouseholdCaller, householdId: string) {
  const [view, lists] = await Promise.all([getHousehold(d1HouseholdStore(d1), householdId, userId), d1HouseholdListStore(d1).lists(householdId)]);
  if (!view) throw new ApiAuthError("Household not found", 404);
  const now = new Date();
  return {
    id: view.id,
    name: view.name,
    url: `${origin}/households/${view.id}`,
    myRole: view.me.role,
    people: view.members.map((member) => ({ userId: member.userId, username: member.username, role: member.role, me: member.userId === userId })),
    shoppingLists: lists,
    invites: view.invites
      .filter((invite) => inviteStatus(invite, now) === "usable")
      .map((invite) => ({ id: invite.id, role: invite.role, email: invite.email, expiresAt: invite.expiresAt.toISOString() })),
  };
}

export async function readHouseholds(caller: HouseholdCaller) {
  const mine = await d1HouseholdStore(caller.d1).householdsFor(caller.userId);
  return Promise.all(mine.map(({ id }) => household(caller, id)));
}

export async function startHousehold(caller: HouseholdCaller, name: unknown) {
  const made = allowed(await createHousehold(d1HouseholdStore(caller.d1), { userId: caller.userId, name: decentName(name), now: new Date() }));
  return household(caller, made.id);
}

export async function nameHousehold(caller: HouseholdCaller, householdId: string, name: unknown) {
  allowed(await renameHousehold(d1HouseholdStore(caller.d1), { householdId, userId: caller.userId, name: decentName(name), now: new Date() }));
  return household(caller, householdId);
}

export async function inviteLink(caller: HouseholdCaller, householdId: string, role: unknown, email: unknown) {
  const { invite, token } = allowed(await createInvite(d1HouseholdStore(caller.d1), { householdId, userId: caller.userId, input: { role, email }, now: new Date() }));
  return { id: invite.id, url: `${caller.origin}/join/${token}`, role: invite.role, email: invite.email, expiresAt: invite.expiresAt.toISOString() };
}

export async function turnOffInvite(caller: HouseholdCaller, householdId: string, inviteId: string) {
  allowed(await revokeInvite(d1HouseholdStore(caller.d1), { householdId, userId: caller.userId, inviteId, now: new Date() }));
  return household(caller, householdId);
}

/** Joins with a whole invite link, or its last part alone. */
export async function joinByLink(caller: HouseholdCaller, inviteUrl: string) {
  const store = d1HouseholdStore(caller.d1);
  const token = inviteUrl.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").at(-1)!;
  const { householdId, joined } = allowed(
    await acceptInvite(store, { token, userId: caller.userId, userEmail: await store.emailOf(caller.userId), now: new Date() }),
  );
  return { joined, household: await household(caller, householdId) };
}

export async function setRole(caller: HouseholdCaller, householdId: string, targetId: string, role: unknown) {
  allowed(await changeMemberRole(d1HouseholdStore(caller.d1), { householdId, userId: caller.userId, targetId, role }));
  return household(caller, householdId);
}

/**
 * Takes someone out, or leaves when it is the caller: then there is no household left to show them. When that deletes
 * the household, `deleted` is what it was, because nothing can read it afterwards.
 */
export async function removeMember(caller: HouseholdCaller, householdId: string, targetId: string) {
  const { userId } = caller;
  const store = d1HouseholdStore(caller.d1);
  if (targetId === userId) {
    const { name, shoppingLists } = await household(caller, householdId);
    allowed(await leave(store, { householdId, userId }));
    // Asked after leaving: someone may have joined or left since the person's agent last looked.
    const others = await store.members(householdId);
    return { household: null, deleted: others.length === 0 ? { name, shoppingLists } : null };
  }
  allowed(await removeFromHousehold(store, { householdId, userId, targetId }));
  return { household: await household(caller, householdId), deleted: null };
}

/** The shared list `listId`, with who is asking: not found unless it is in a household of theirs. */
async function sharedList({ d1, userId }: HouseholdCaller, listId: string) {
  const store = d1HouseholdListStore(d1);
  const householdId = await store.householdOf(listId);
  const on = householdId === null ? null : { householdId, listId, userId };
  const list = on && await getHouseholdList(store, on);
  if (!on || !list) throw new ApiAuthError("Shopping list not found", 404);
  return { store, on, list };
}

export async function readSharedList(caller: HouseholdCaller, listId: string) {
  const { on: { householdId }, list: { id, name, canEdit, items } } = await sharedList(caller, listId);
  return { id, householdId, name, url: `${caller.origin}/households/${householdId}/lists/${id}`, canEdit, items };
}

export async function makeSharedList(caller: HouseholdCaller, householdId: string, name: unknown) {
  const made = allowed(await createHouseholdList(d1HouseholdListStore(caller.d1), { householdId, userId: caller.userId, name, now: new Date() }));
  return readSharedList(caller, made.id);
}

export async function deleteSharedList(caller: HouseholdCaller, listId: string) {
  const { store, on } = await sharedList(caller, listId);
  allowed(await deleteHouseholdList(store, on));
}

/** A shared list's item is a line of text, so the amount goes in front, as someone would write it: "2 cans tomatoes". */
export async function addToSharedList(
  caller: HouseholdCaller,
  listId: string,
  { name, quantity, unit, key }: { name: string; quantity: number | null; unit: string | undefined; key: string | null },
) {
  const { store, on } = await sharedList(caller, listId);
  const text = [quantity === null ? null : formatQuantity(quantity), unitBesideName(unit, name), name].filter(Boolean).join(" ");
  // A retry key names the item, so the same call sent again finds the one the first call added.
  const id = key === null ? undefined : await idForWriteToken("household-list-item", caller.userId, `${listId}:${key}`);
  allowed(await addHouseholdListItem(store, { ...on, id, text, now: new Date() }));
  return readSharedList(caller, listId);
}

export async function checkOnSharedList(caller: HouseholdCaller, listId: string, itemId: string, checked: boolean) {
  const { store, on, list } = await sharedList(caller, listId);
  if (!list.items.some((item) => item.id === itemId)) throw new ApiAuthError("Shopping list item not found", 404);
  allowed(await setHouseholdListItemChecked(store, { ...on, itemId, checked, now: new Date() }));
  return readSharedList(caller, listId);
}

export async function removeFromSharedList(caller: HouseholdCaller, listId: string, itemId: string) {
  const { store, on } = await sharedList(caller, listId);
  allowed(await removeHouseholdListItem(store, { ...on, itemId }));
  return readSharedList(caller, listId);
}

/** The household's plan as the caller may use it: everyone in the household reads it, and viewers don't change it. */
export async function householdPlanScope({ d1, userId }: HouseholdCaller, householdId: string, use: "read" | "edit-shared"): Promise<PlanScope> {
  const store = d1HouseholdStore(d1);
  const [view, householdChefIds] = await Promise.all([getHousehold(store, householdId, userId), householdChefIdsFor(store, userId)]);
  if (!view) throw new ApiAuthError("Household not found", 404);
  if (!can(view.me, use)) throw new ApiAuthError("View-only members read the household's plan but can't change it.", 403);
  return { household: householdId, actingCook: userId, householdChefIds };
}

/** Where a household's planned meals go to be shopped for: one of that household's own lists. */
export async function sharedListForPlan(caller: HouseholdCaller, householdId: string, listId: string | undefined): Promise<ShoppingListPort> {
  const list = listId && await getHouseholdList(d1HouseholdListStore(caller.d1), { householdId, listId, userId: caller.userId });
  if (!list) throw new ApiAuthError("Give listId, one of the household's shopping lists from list_households", 400);
  return d1HouseholdListRecipes(caller.d1, { listId: list.id, userId: caller.userId });
}
