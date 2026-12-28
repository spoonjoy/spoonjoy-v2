// The port the households use cases store through. adapters/d1-household-store.server.ts is the D1 adapter.

import type { HouseholdMember, HouseholdRole } from "../model/household";
import type { HouseholdInvite } from "../model/invite";

export type HouseholdSummary = { id: string; name: string; role: HouseholdRole; memberCount: number };

export type HouseholdMemberView = HouseholdMember & { username: string; photoUrl: string | null; joinedAt: Date };

export type StoredInvite = HouseholdInvite & { createdAt: Date };

export interface HouseholdStore {
  /** Adds the household with its owner; an id that is there already changes nothing. */
  insertHousehold(row: { id: string; name: string; ownerId: string; now: Date }): Promise<void>;
  householdsFor(userId: string): Promise<HouseholdSummary[]>;
  household(id: string): Promise<{ id: string; name: string } | null>;
  /** Sets the name; given a `from`, only if that is still its name. */
  renameHousehold(id: string, name: string, now: Date, from?: string): Promise<void>;
  /** Members in the order they joined. */
  members(householdId: string): Promise<HouseholdMemberView[]>;
  /** Newest first. */
  invites(householdId: string): Promise<StoredInvite[]>;
  inviteByTokenHash(tokenHash: string): Promise<(HouseholdInvite & { householdName: string }) | null>;
  insertInvite(invite: HouseholdInvite, row: { createdById: string; tokenHash: string; now: Date }): Promise<void>;
  /** Spends one use of the invite and adds the member, atomically; false when the invite stopped working meanwhile. */
  join(row: { inviteId: string; householdId: string; userId: string; role: HouseholdRole; now: Date }): Promise<boolean>;
  /** Sets the role; given a `from`, only if that is still their role. False, changing nothing, when `actorId` is no longer an owner. */
  setRole(row: { householdId: string; actorId: string; userId: string; role: HouseholdRole; from?: HouseholdRole }): Promise<boolean>;
  /** Takes someone out; false, changing nothing, when `actorId` is no longer an owner or `userId` has become one. */
  removeMember(row: { householdId: string; actorId: string; userId: string }): Promise<boolean>;
  /** Ends `userId`'s own membership; false, changing nothing, when that would leave the others without an owner. */
  leave(householdId: string, userId: string): Promise<boolean>;
  revokeInvite(householdId: string, inviteId: string, now: Date): Promise<void>;
  /** The account's email address, lowercased, or null when it has none. */
  emailOf(userId: string): Promise<string | null>;
  /** The other users who share at least one household with this one. */
  chefIdsSharingWith(userId: string): Promise<string[]>;
}
