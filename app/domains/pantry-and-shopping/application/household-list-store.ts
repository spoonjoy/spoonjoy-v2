// The port the household list use cases store through. adapters/d1-household-list-store.server.ts is the D1 adapter.

import type { HouseholdRole } from "~/domains/households-and-identity";
import type { IdRange } from "~/lib/d1-write.server";
import type { HouseholdListInFull, HouseholdListItem, HouseholdListSummary } from "../model/household-list";

export interface HouseholdListStore {
  /** The person's role in the household, or null when they aren't in it. */
  roleIn(householdId: string, userId: string): Promise<HouseholdRole | null>;
  /** The household a list belongs to, or null when there is no such list. */
  householdOf(listId: string): Promise<string | null>;
  /** Oldest first. */
  lists(householdId: string): Promise<HouseholdListSummary[]>;
  /** The same lists with their items, in one read. */
  listsInFull(householdId: string): Promise<HouseholdListInFull[]>;
  /** The list when it belongs to this household, otherwise null. `createdById` is null once its maker's account is gone. */
  list(householdId: string, listId: string): Promise<{ id: string; name: string; createdById: string | null } | null>;
  /** In the order they were added. */
  items(listId: string): Promise<HouseholdListItem[]>;
  /** Adds the list; when its id, or one in the range `sameForm`, is there already, it changes nothing. */
  insertList(row: { id: string; sameForm?: IdRange | null; householdId: string; name: string; createdById: string; now: Date }): Promise<void>;
  /** Adds the item at the end of the list; an id the list has already changes nothing. */
  insertItem(row: { id: string; listId: string; text: string; addedById: string; now: Date }): Promise<void>;
  setChecked(listId: string, itemId: string, checked: boolean, now: Date): Promise<void>;
  deleteItem(listId: string, itemId: string): Promise<void>;
  /** The list's name and items as one string that differs whenever they do, or null when there is no such list. */
  listState(listId: string): Promise<string | null>;
  /** Deletes the list with its items; given a `state`, only if that is still its `listState`. */
  deleteList(listId: string, state?: string): Promise<void>;
}
