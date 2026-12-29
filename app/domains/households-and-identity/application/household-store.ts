// The port the households use cases store through. adapters/d1-household-store.server.ts is the D1 adapter.

import type { IdRange } from "~/lib/d1-write.server";
import type { HouseholdMember, HouseholdRole } from "../model/household";
import type { HouseholdInvite } from "../model/invite";

export type HouseholdSummary = { id: string; name: string; role: HouseholdRole; memberCount: number };

export type HouseholdMemberView = HouseholdMember & { username: string; photoUrl: string | null; joinedAt: Date };

export type StoredInvite = HouseholdInvite & { createdAt: Date };

export interface HouseholdStore {
  /** Adds the household with its owner; an id that is there already changes nothing. */
  insertHousehold(row: { id: string; sameForm?: IdRange | null; name: string; ownerId: string; now: Date }): Promise<void>;
  householdsFor(userId: string): Promise<HouseholdSummary[]>;
  household(id: string): Promise<{ id: string; name: string } | null>;
  /** Sets the name; given a `from`, only if that is still its name. */
  renameHousehold(id: string, name: string, now: Date, from?: string): Promise<void>;
  /** Members in the order they joined. */
  members(householdId: string): Promise<HouseholdMemberView[]>;
  /** Newest first. */
  invites(householdId: string): Promise<StoredInvite[]>;
  inviteByTokenHash(tokenHash: string): Promise<(HouseholdInvite & { householdName: string }) | null>;
  /**
   * Adds an invite. When one with this id is already there (the same form sent again), a link's invite takes the new
   * token and role, so the link shown last is the one that works. An invite sent to an address that still works keeps
   * the token that was mailed and takes the role; the answer is then false, as there is nothing to mail.
   */
  insertInvite(invite: HouseholdInvite, row: { createdById: string; tokenHash: string; now: Date }): Promise<boolean>;
  /** Spends one use of the invite and adds the member, atomically; false when the invite stopped working meanwhile. */
  join(row: { inviteId: string; householdId: string; userId: string; role: HouseholdRole; now: Date }): Promise<boolean>;
  /** Sets the role; given a `from`, only if that is still their role. False, changing nothing, when `actorId` is no longer an owner. */
  setRole(row: { householdId: string; actorId: string; userId: string; role: HouseholdRole; from?: HouseholdRole }): Promise<boolean>;
  /** Takes someone out; false, changing nothing, when `actorId` is no longer an owner or `userId` has become one. */
  removeMember(row: { householdId: string; actorId: string; userId: string }): Promise<boolean>;
  /**
   * Ends `userId`'s own membership; false, changing nothing, when that would leave the others without an owner.
   * `deletes` is what the person was told goes when the last one leaves (`householdDeparture`): false, changing nothing,
   * when that is no longer so, or when it is null and nobody else is left. Without it, the last one leaves unasked.
   */
  leave(householdId: string, userId: string, deletes?: string | null): Promise<boolean>;
  revokeInvite(householdId: string, inviteId: string, now: Date): Promise<void>;
  /** The account's email address, lowercased, or null when it has none. */
  emailOf(userId: string): Promise<string | null>;
  /** The other users who share at least one household with this one. */
  chefIdsSharingWith(userId: string): Promise<string[]>;
}
