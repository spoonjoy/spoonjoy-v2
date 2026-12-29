// Household shopping lists: everyone in the household reads them, and members and owners change them
// (can(membership, "edit-shared") in households-and-identity). Deleting a whole list is for the person who made it
// or a household owner. A list is only ever reached through its household.

import { can, type HouseholdRole } from "~/domains/households-and-identity";
import type { IdRange } from "~/lib/d1-write.server";
import {
  validateHouseholdListItem,
  validateHouseholdListName,
  type Checked,
  type HouseholdListItem,
  type HouseholdListSummary,
} from "../model/household-list";
import type { HouseholdListStore } from "./household-list-store";

const NOT_YOURS = "That household isn't one of yours.";
const VIEW_ONLY = "View-only members can't change shared lists.";
const NOT_HERE = "That list isn't in this household.";
const NOT_YOUR_LIST = "Only the person who made this list or a household owner can delete it.";

type InHousehold = { householdId: string; userId: string };
type OnList = InHousehold & { listId: string };

const allows = (householdId: string, userId: string, role: HouseholdRole) => can({ householdId, userId, role }, "edit-shared");

/** Whether this person may delete the whole list: its maker while they can still edit, or an owner. */
const mayDelete = (householdId: string, userId: string, role: HouseholdRole, list: { createdById: string | null }) =>
  can({ householdId, userId, role }, "manage-members") || (list.createdById === userId && allows(householdId, userId, role));

async function editable(store: HouseholdListStore, { householdId, userId }: InHousehold): Promise<Checked<null>> {
  const role = await store.roleIn(householdId, userId);
  if (!role) return { ok: false, error: NOT_YOURS, forbidden: true };
  if (!allows(householdId, userId, role)) return { ok: false, error: VIEW_ONLY, forbidden: true };
  return { ok: true, value: null };
}

async function editableList(store: HouseholdListStore, input: OnList): Promise<Checked<null>> {
  const allowed = await editable(store, input);
  if (!allowed.ok) return allowed;
  return (await store.list(input.householdId, input.listId)) ? allowed : { ok: false, error: NOT_HERE };
}

/** The household's lists as `userId` sees them, or null when they aren't in it. */
export async function listHouseholdLists(
  store: HouseholdListStore,
  { householdId, userId }: InHousehold,
): Promise<{ canEdit: boolean; lists: HouseholdListSummary[] } | null> {
  const role = await store.roleIn(householdId, userId);
  if (!role) return null;
  return { canEdit: allows(householdId, userId, role), lists: await store.lists(householdId) };
}

/** Every list of the household with its items, as `userId` sees them; none when they aren't in it. */
export async function householdListsInFull(
  store: HouseholdListStore,
  { householdId, userId }: InHousehold,
): Promise<{ id: string; name: string; canDelete: boolean; items: HouseholdListItem[] }[]> {
  const [role, lists] = await Promise.all([store.roleIn(householdId, userId), store.listsInFull(householdId)]);
  if (!role) return [];
  return lists.map((list) => ({ id: list.id, name: list.name, canDelete: mayDelete(householdId, userId, role, list), items: list.items }));
}

/**
 * Makes a list. A caller that may send the same list twice gives its `id`, and it is made once. With `sameForm`, it
 * isn't made when there is a list with an id in that range; the caller then looks for that one.
 */
export async function createHouseholdList(
  store: HouseholdListStore,
  input: InHousehold & { id?: string; sameForm?: IdRange | null; name: unknown; now: Date },
): Promise<Checked<{ id: string; name: string }>> {
  const allowed = await editable(store, input);
  if (!allowed.ok) return allowed;
  const name = validateHouseholdListName(input.name);
  if (!name.ok) return name;
  const id = input.id ?? crypto.randomUUID();
  await store.insertList({ id, sameForm: input.sameForm, householdId: input.householdId, name: name.value, createdById: input.userId, now: input.now });
  return { ok: true, value: { id, name: name.value } };
}

/** The list and its items as `userId` sees them, or null when it isn't in a household of theirs. */
export async function getHouseholdList(
  store: HouseholdListStore,
  { householdId, listId, userId }: OnList,
): Promise<{ id: string; name: string; canEdit: boolean; canDelete: boolean; items: HouseholdListItem[] } | null> {
  const [role, list] = await Promise.all([store.roleIn(householdId, userId), store.list(householdId, listId)]);
  if (!role || !list) return null;
  return {
    id: list.id,
    name: list.name,
    canEdit: allows(householdId, userId, role),
    canDelete: mayDelete(householdId, userId, role, list),
    items: await store.items(listId),
  };
}

/** Adds an item. A caller that may send the same item twice gives its `id`, and it is added once. */
export async function addHouseholdListItem(
  store: HouseholdListStore,
  input: OnList & { id?: string; text: unknown; now: Date },
): Promise<Checked<{ id: string }>> {
  const allowed = await editableList(store, input);
  if (!allowed.ok) return allowed;
  const text = validateHouseholdListItem(input.text);
  if (!text.ok) return text;
  const id = input.id ?? crypto.randomUUID();
  await store.insertItem({ id, listId: input.listId, text: text.value, addedById: input.userId, now: input.now });
  return { ok: true, value: { id } };
}

export async function setHouseholdListItemChecked(
  store: HouseholdListStore,
  input: OnList & { itemId: string; checked: boolean; now: Date },
): Promise<Checked<null>> {
  const allowed = await editableList(store, input);
  if (allowed.ok) await store.setChecked(input.listId, input.itemId, input.checked, input.now);
  return allowed;
}

export async function removeHouseholdListItem(store: HouseholdListStore, input: OnList & { itemId: string }): Promise<Checked<null>> {
  const allowed = await editableList(store, input);
  if (allowed.ok) await store.deleteItem(input.listId, input.itemId);
  return allowed;
}

/** Deletes a list. Given a `state` (the store's `listState`), a list that has changed since stays as it is. */
export async function deleteHouseholdList(store: HouseholdListStore, input: OnList & { state?: string }): Promise<Checked<null>> {
  const allowed = await editable(store, input);
  if (!allowed.ok) return allowed;
  const [role, list] = await Promise.all([store.roleIn(input.householdId, input.userId), store.list(input.householdId, input.listId)]);
  if (!list) return { ok: false, error: NOT_HERE };
  if (!role || !mayDelete(input.householdId, input.userId, role, list)) return { ok: false, error: NOT_YOUR_LIST, forbidden: true };
  await store.deleteList(input.listId, input.state);
  return allowed;
}
