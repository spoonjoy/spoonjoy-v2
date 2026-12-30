// Households use cases: create, list, open and rename a household, invite by link or email, join, leave, remove someone and
// change a role. Each checks the model's rules, then writes through the HouseholdStore port.
//
// Invite tokens are 32 random bytes in base64url, shown once in the link; only their SHA-256 is stored.

import {
  can,
  changeRole,
  leaveHousehold,
  parseHouseholdRole,
  removeMember,
  validateHouseholdName,
  type HouseholdRole,
  type Validated,
} from "../model/household";
import { inviteStatus, validateInviteInput, type HouseholdInvite, type InviteStatus } from "../model/invite";
import type { HouseholdMemberView, HouseholdStore, HouseholdSummary, StoredInvite } from "./household-store";
import { renderAccountEmail, type AccountEmailContent, type Email } from "~/domains/platform";
import type { IdRange } from "~/lib/d1-write.server";

export type HouseholdView = {
  id: string;
  name: string;
  me: HouseholdMemberView;
  members: HouseholdMemberView[];
  /** Only an owner sees the household's invites; empty for everyone else. */
  invites: StoredInvite[];
};

const done: Validated<null> = { ok: true, value: null };
const DAY_MS = 24 * 60 * 60 * 1000;

function fail<T>(error: string): Validated<T> {
  return { ok: false, error };
}

/** A refusal about who is asking, which the routes answer with 403. */
function forbid<T>(error: string): Validated<T> {
  return { ok: false, error, forbidden: true };
}

export function generateInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(digest).toString("hex");
}

/**
 * Starts a household. A caller that may send the same one twice gives its `id`, and it is started once. With `sameForm`,
 * it isn't started when the owner is in one with an id in that range; the caller then looks for that one.
 */
export async function createHousehold(
  store: HouseholdStore,
  { id = crypto.randomUUID(), sameForm, userId, name, now }: { id?: string; sameForm?: IdRange | null; userId: string; name: unknown; now: Date },
): Promise<Validated<{ id: string; name: string }>> {
  const checked = validateHouseholdName(name);
  if (!checked.ok) return checked;
  await store.insertHousehold({ id, sameForm, name: checked.value, ownerId: userId, now });
  return { ok: true, value: { id, name: checked.value } };
}

export function listHouseholds(store: HouseholdStore, userId: string): Promise<HouseholdSummary[]> {
  return store.householdsFor(userId);
}

/** The household as `userId` sees it, or null when it doesn't exist or they aren't in it. */
export async function getHousehold(store: HouseholdStore, householdId: string, userId: string): Promise<HouseholdView | null> {
  const [household, members] = await Promise.all([store.household(householdId), store.members(householdId)]);
  const me = members.find((member) => member.userId === userId);
  if (!household || !me) return null;
  const invites = can(me, "invite") ? await store.invites(householdId) : [];
  return { id: household.id, name: household.name, me, members, invites };
}

/** Renames the household; only an owner may (can(me, "edit-settings")). */
export async function renameHousehold(
  store: HouseholdStore,
  { householdId, userId, name, now, from }: { householdId: string; userId: string; name: unknown; now: Date; from?: string },
): Promise<Validated<{ id: string; name: string }>> {
  const me = (await store.members(householdId)).find((member) => member.userId === userId);
  if (!can(me, "edit-settings")) return forbid("Only an owner can rename the household.");
  const checked = validateHouseholdName(name);
  if (!checked.ok) return checked;
  await store.renameHousehold(householdId, checked.value, now, from);
  return { ok: true, value: { id: householdId, name: checked.value } };
}

/**
 * Makes an invite and answers its token, which is shown or mailed once and never stored. A caller that may send the same
 * form twice gives the invite's `id`, and there is one invite. `fresh` is false when that invite was already there and
 * its mailed link still works or let its person in, so the token answered now opens nothing.
 */
export async function createInvite(
  store: HouseholdStore,
  { id = crypto.randomUUID(), householdId, userId, input, now }: { id?: string; householdId: string; userId: string; input: Record<string, unknown>; now: Date },
): Promise<Validated<{ invite: HouseholdInvite; token: string; fresh: boolean }>> {
  const me = (await store.members(householdId)).find((member) => member.userId === userId);
  if (!can(me, "invite")) return forbid("Only an owner can invite people.");
  const checked = validateInviteInput(input, now);
  if (!checked.ok) return checked;
  const token = generateInviteToken();
  const invite: HouseholdInvite = { id, householdId, revokedAt: null, ...checked.value };
  const fresh = await store.insertInvite(invite, { createdById: userId, tokenHash: await hashInviteToken(token), now });
  return { ok: true, value: { invite, token, fresh } };
}

/**
 * The invite mail's words around its join link. `android` is where someone on an Android phone asks to hear about the
 * app; the mail leaves Android out without it.
 */
export function householdInviteEmail({ inviter, household, viewer, link, days, android }: {
  inviter: string;
  household: string;
  viewer: boolean;
  link: string;
  days: number;
  android?: string;
}): AccountEmailContent {
  const what = viewer ? `to see what ${household} shares` : `to share shopping lists in ${household}`;
  return {
    preview: `${inviter} invited you ${what}.`,
    heading: `Join ${household}`,
    // The person invited may never have heard of Spoonjoy, and may have no account.
    body: [
      `${inviter} invited you ${what}, on Spoonjoy, an app for recipes and shopping lists.`,
      "New to Spoonjoy? Open the invite, then sign up with the email address this was sent to.",
    ],
    action: { label: `Join ${household}`, url: link },
    ...(android
      ? {
          aside: {
            text: "On Android? Spoonjoy has no app there yet, so this invite opens in your phone's browser.",
            action: { label: "Tell me when the Android app is out", url: android },
          },
        }
      : {}),
    footer: [
      `The invite works once, for ${days} days, and only for the Spoonjoy account with this email address.`,
      "Weren't expecting it? You can ignore this email.",
    ],
  };
}

/**
 * Sends an invite to one address: an invite only that address's account can use, mailed with its link, which
 * `joinUrl` makes from the token. When the mail can't be sent the invite is turned off again, so no one holds a link
 * that was never delivered. `androidUrl` makes the mail's link for hearing about the Android app from the invited
 * address: this mail goes to that one address, so it is the only place the address may ride along. A caller that may
 * send the same form twice gives the invite's `id`, and the address is mailed once; `sentBefore` then says the invite was
 * there already, whose mail may still be on its way or be turned down yet.
 */
export async function emailInvite(
  store: HouseholdStore,
  email: Email,
  { id, householdId, userId, input, now, joinUrl, androidUrl }: {
    id?: string;
    householdId: string;
    userId: string;
    input: Record<string, unknown>;
    now: Date;
    joinUrl: (token: string) => string;
    androidUrl?: (email: string) => string;
  },
): Promise<Validated<{ to: string; sentBefore?: true }>> {
  if (typeof input.email !== "string" || !input.email.trim()) return fail("Enter the email address to send the invite to.");
  const made = await createInvite(store, { id, householdId, userId, input, now });
  if (!made.ok) return made;
  const { invite, token, fresh } = made.value;
  const to = invite.email!;
  if (!fresh) return { ok: true, value: { to, sentBefore: true } };
  const [household, members] = await Promise.all([store.household(householdId), store.members(householdId)]);
  const name = household!.name;
  const inviter = members.find((member) => member.userId === userId)!.username;
  const link = joinUrl(token);
  const days = Math.round((invite.expiresAt.getTime() - now.getTime()) / DAY_MS);
  try {
    await email.send({
      to,
      purpose: "household_invite",
      subject: `${inviter} invited you to ${name} on Spoonjoy`,
      ...renderAccountEmail(householdInviteEmail({ inviter, household: name, viewer: invite.role === "viewer", link, days, android: androidUrl?.(to) }), link),
    });
  } catch {
    await store.revokeInvite(householdId, invite.id, now);
    return { ok: false, error: `The mail service turned down the invite to ${to}, so it is turned off. Make an invite link and send it to them yourself.`, unavailable: true };
  }
  return { ok: true, value: { to } };
}

/**
 * What an invite link joins, for whoever offers to join; null when the token matches no invite. Given a `viewerId`, it
 * also has the household's id when they are in it already, or says when a usable invite is for a different address
 * without revealing that address.
 */
export async function previewInvite(
  store: HouseholdStore,
  token: string,
  now: Date,
  viewerId?: string,
): Promise<{ householdName: string; role: HouseholdInvite["role"]; status: InviteStatus; householdId?: string; emailMismatch?: true } | null> {
  const invite = await store.inviteByTokenHash(await hashInviteToken(token));
  if (!invite) return null;
  const { householdName, role, householdId } = invite;
  const isIn = viewerId !== undefined && (await store.members(householdId)).some(({ userId }) => userId === viewerId);
  const status = inviteStatus(invite, now);
  const emailMismatch = viewerId !== undefined && !isIn && status === "usable" && invite.email &&
    invite.email !== (await store.emailOf(viewerId))?.trim().toLowerCase();
  return { householdName, role, status, ...(isIn ? { householdId } : {}), ...(emailMismatch ? { emailMismatch: true } : {}) };
}

export const UNKNOWN_INVITE = "This invite link doesn't work. Ask for a new one.";

const REFUSAL: Record<Exclude<InviteStatus, "usable">, string> = {
  expired: "This invite has expired. Ask for a new one.",
  revoked: "This invite was turned off. Ask for a new one.",
  used: "This invite has already been used.",
};

/** Joins the household an invite is for. Someone already in it is let through without spending a use. */
export async function acceptInvite(
  store: HouseholdStore,
  { token, userId, userEmail, now }: { token: string; userId: string; userEmail: string | null; now: Date },
): Promise<Validated<{ householdId: string; joined: boolean }>> {
  const invite = await store.inviteByTokenHash(await hashInviteToken(token));
  if (!invite) return fail(UNKNOWN_INVITE);
  const members = await store.members(invite.householdId);
  if (members.some((member) => member.userId === userId)) {
    return { ok: true, value: { householdId: invite.householdId, joined: false } };
  }
  const status = inviteStatus(invite, now);
  if (status !== "usable") return fail(REFUSAL[status]);
  if (invite.email && invite.email !== userEmail?.trim().toLowerCase()) {
    return fail("This invite is for a different email address.");
  }
  const joined = await store.join({ inviteId: invite.id, householdId: invite.householdId, userId, role: invite.role, now });
  return joined ? { ok: true, value: { householdId: invite.householdId, joined: true } } : fail(REFUSAL.used);
}

export async function revokeInvite(
  store: HouseholdStore,
  { householdId, userId, inviteId, now }: { householdId: string; userId: string; inviteId: string; now: Date },
): Promise<Validated<null>> {
  const me = (await store.members(householdId)).find((member) => member.userId === userId);
  if (!can(me, "invite")) return forbid("Only an owner can turn off invites.");
  if (!(await store.invites(householdId)).some((invite) => invite.id === inviteId)) {
    return fail("That invite isn't in this household.");
  }
  await store.revokeInvite(householdId, inviteId, now);
  return done;
}

/**
 * Checks the rules, then writes. A write that finds the household changed since the check does nothing and answers
 * false, and the rules are checked again on the household as it is now, so two owners acting at once can't leave it
 * without one.
 */
async function whileItHolds(check: () => Promise<Validated<unknown>>, write: () => Promise<boolean>): Promise<Validated<null>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const allowed = await check();
    if (!allowed.ok) return allowed;
    if (await write()) return done;
  }
  return { ok: false, error: "The household just changed. Try again.", unavailable: true };
}

export async function changeMemberRole(
  store: HouseholdStore,
  { householdId, userId, targetId, role, from }: { householdId: string; userId: string; targetId: string; role: unknown; from?: HouseholdRole },
): Promise<Validated<null>> {
  const parsed = parseHouseholdRole(role);
  if (!parsed) return fail("Choose owner, member or view-only.");
  return whileItHolds(
    async () => changeRole(await store.members(householdId), userId, targetId, parsed),
    () => store.setRole({ householdId, actorId: userId, userId: targetId, role: parsed, from }),
  );
}

export async function removeFromHousehold(
  store: HouseholdStore,
  { householdId, userId, targetId }: { householdId: string; userId: string; targetId: string },
): Promise<Validated<null>> {
  return whileItHolds(
    async () => removeMember(await store.members(householdId), userId, targetId),
    () => store.removeMember({ householdId, actorId: userId, userId: targetId }),
  );
}

/** Leaves a household. The last person to leave deletes it (the migration's trigger). */
export async function leave(
  store: HouseholdStore,
  { householdId, userId, deletes }: { householdId: string; userId: string; deletes?: string | null },
): Promise<Validated<null>> {
  return whileItHolds(
    async () => leaveHousehold(await store.members(householdId), userId),
    () => store.leave(householdId, userId, deletes),
  );
}

/** The cooks who share a household with `userId`: Kitchen's canRead takes this as the viewer's householdChefIds. */
export async function householdChefIdsFor(store: HouseholdStore, userId: string): Promise<Set<string>> {
  return new Set(await store.chefIdsSharingWith(userId));
}
