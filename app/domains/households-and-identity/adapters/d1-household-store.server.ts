// The HouseholdStore port on D1 (migrations/0042_households.sql). Joining is one batch: a guard that the invite still
// works, spending a use and adding the member, so two people racing for the last use can't both get in.

import { d1DateTime, d1NullableDateTime, d1ReadBatch, type D1Query, type D1ReadDatabase, type D1Row } from "~/lib/d1-read.server";
import { d1Guard, d1Timestamp, d1WriteBatch, isD1GuardFailure } from "~/lib/d1-write.server";
import type { HouseholdStore, HouseholdMemberView, StoredInvite } from "../application/household-store";
import type { HouseholdRole } from "../model/household";
import type { HouseholdInvite } from "../model/invite";
import { HOUSEHOLD_DEPARTURE_SNAPSHOT } from "./household-departure.server";

const INVITE_COLUMNS = `i."id", i."householdId", i."role", i."usesLeft", i."email", i."expiresAt", i."revokedAt", i."createdAt"`;

const IS_OWNER = `EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" = ? AND "role" = 'owner')`;
const DELETE_MEMBER = `DELETE FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" = ?`;

function invite(row: D1Row): StoredInvite {
  return {
    id: String(row.id),
    householdId: String(row.householdId),
    role: row.role as HouseholdInvite["role"],
    usesLeft: Number(row.usesLeft),
    email: row.email as string | null,
    expiresAt: d1DateTime(row.expiresAt, "expiresAt"),
    revokedAt: d1NullableDateTime(row.revokedAt, "revokedAt"),
    createdAt: d1DateTime(row.createdAt, "createdAt"),
  };
}

function member(row: D1Row): HouseholdMemberView {
  return {
    householdId: String(row.householdId),
    userId: String(row.userId),
    role: row.role as HouseholdRole,
    username: String(row.username),
    photoUrl: row.photoUrl as string | null,
    joinedAt: d1DateTime(row.joinedAt, "joinedAt"),
  };
}

/** chefIdsSharingWith as one statement, for a reader that sends it in a batch with its other reads. */
export function chefIdsSharingWithD1Query(userId: string): D1Query {
  return [
    `SELECT DISTINCT o."userId" FROM "HouseholdMember" m
     JOIN "HouseholdMember" o ON o."householdId" = m."householdId"
     WHERE m."userId" = ? AND o."userId" <> ? ORDER BY o."userId"`,
    userId,
    userId,
  ];
}

/** The ids chefIdsSharingWithD1Query returned. */
export function chefIdsFromD1Rows(rows: readonly D1Row[]): string[] {
  return rows.map((row) => String(row.userId));
}

export function d1HouseholdStore(db: D1ReadDatabase): HouseholdStore {
  const read = async (sql: string, ...values: unknown[]) => (await d1ReadBatch(db, [[sql, ...values]]))[0] as D1Row[];
  const write = (sql: string, ...values: unknown[]) => d1WriteBatch(db, [[sql, ...values]]);
  /** Runs the writes only if the guard holds as they run; false when it doesn't, with nothing written. */
  const writeIf = async (guard: D1Query, ...writes: D1Query[]) => {
    try {
      await d1WriteBatch(db, [guard, ...writes]);
      return true;
    } catch (error) {
      if (isD1GuardFailure(error)) return false;
      throw error;
    }
  };

  return {
    async insertHousehold({ id, sameForm, name, ownerId, now }) {
      const at = d1Timestamp(now);
      await d1WriteBatch(db, [
        // The owner goes in only with a new household: someone who has left theirs isn't put back by a late resend.
        // One the owner has left doesn't stop a new one from the same form.
        [
          `INSERT INTO "Household" ("id", "name", "createdById", "createdAt", "updatedAt")
           SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS
             (SELECT 1 FROM "HouseholdMember" WHERE "userId" = ? AND "householdId" >= ? AND "householdId" < ?)
           ON CONFLICT ("id") DO NOTHING`,
          id, name, ownerId, at, at, ownerId, sameForm?.gte ?? null, sameForm?.lt ?? null,
        ],
        [
          `INSERT INTO "HouseholdMember" ("householdId", "userId", "role", "joinedAt")
           SELECT h."id", ?, 'owner', ? FROM "Household" h
           WHERE h."id" = ? AND NOT EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = h."id")`,
          ownerId, at, id,
        ],
      ]);
    },

    async householdsFor(userId) {
      const rows = await read(
        `SELECT h."id", h."name", m."role",
           (SELECT COUNT(*) FROM "HouseholdMember" c WHERE c."householdId" = h."id") AS "memberCount"
         FROM "HouseholdMember" m JOIN "Household" h ON h."id" = m."householdId"
         WHERE m."userId" = ? ORDER BY h."name", h."id"`,
        userId,
      );
      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        role: row.role as HouseholdRole,
        memberCount: Number(row.memberCount),
      }));
    },

    async household(id) {
      const [row] = await read(`SELECT "id", "name" FROM "Household" WHERE "id" = ?`, id);
      return row ? { id: String(row.id), name: String(row.name) } : null;
    },

    async members(householdId) {
      const rows = await read(
        `SELECT m."householdId", m."userId", m."role", m."joinedAt", u."username", u."photoUrl"
         FROM "HouseholdMember" m JOIN "User" u ON u."id" = m."userId"
         WHERE m."householdId" = ? ORDER BY m."joinedAt", m."userId"`,
        householdId,
      );
      return rows.map(member);
    },

    async invites(householdId) {
      const rows = await read(
        `SELECT ${INVITE_COLUMNS} FROM "HouseholdInvite" i WHERE i."householdId" = ? ORDER BY i."createdAt" DESC, i."id"`,
        householdId,
      );
      return rows.map(invite);
    },

    async inviteByTokenHash(tokenHash) {
      const [row] = await read(
        `SELECT ${INVITE_COLUMNS}, h."name" AS "householdName"
         FROM "HouseholdInvite" i JOIN "Household" h ON h."id" = i."householdId" WHERE i."tokenHash" = ?`,
        tokenHash,
      );
      return row ? { ...invite(row), householdName: String(row.householdName) } : null;
    },

    async insertInvite(value, { createdById, tokenHash, now }) {
      const [written] = await d1WriteBatch(db, [
        [
          `INSERT INTO "HouseholdInvite" ("id", "householdId", "createdById", "tokenHash", "role", "usesLeft", "email", "expiresAt", "createdAt")
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT ("id") DO UPDATE SET
             "tokenHash" = excluded."tokenHash", "usesLeft" = excluded."usesLeft", "expiresAt" = excluded."expiresAt",
             "createdAt" = excluded."createdAt", "revokedAt" = NULL
           WHERE excluded."email" IS NULL OR "revokedAt" IS NOT NULL
             OR ("HouseholdInvite"."usesLeft" > 0 AND "HouseholdInvite"."expiresAt" <= excluded."createdAt")`,
          value.id,
          value.householdId,
          createdById,
          tokenHash,
          value.role,
          value.usesLeft,
          value.email,
          d1Timestamp(value.expiresAt),
          d1Timestamp(now),
        ],
        [`UPDATE "HouseholdInvite" SET "role" = ? WHERE "id" = ?`, value.role, value.id],
      ]);
      return written.changes !== 0;
    },

    async join({ inviteId, householdId, userId, role, now }) {
      const at = d1Timestamp(now);
      return writeIf(
        d1Guard(
          `EXISTS (SELECT 1 FROM "HouseholdInvite" WHERE "id" = ? AND "usesLeft" > 0 AND "revokedAt" IS NULL AND "expiresAt" > ?)`,
          inviteId,
          at,
        ),
        [`UPDATE "HouseholdInvite" SET "usesLeft" = "usesLeft" - 1 WHERE "id" = ?`, inviteId],
        [`INSERT INTO "HouseholdMember" ("householdId", "userId", "role", "joinedAt") VALUES (?, ?, ?, ?)`, householdId, userId, role, at],
      );
    },

    async renameHousehold(id, name, now, from) {
      await write(`UPDATE "Household" SET "name" = ?, "updatedAt" = ? WHERE "id" = ? AND "name" = COALESCE(?, "name")`, name, d1Timestamp(now), id, from ?? null);
    },

    setRole: ({ householdId, actorId, userId, role, from }) =>
      writeIf(d1Guard(IS_OWNER, householdId, actorId), [
        `UPDATE "HouseholdMember" SET "role" = ? WHERE "householdId" = ? AND "userId" = ? AND "role" = COALESCE(?, "role")`,
        role, householdId, userId, from ?? null,
      ]),

    removeMember: ({ householdId, actorId, userId }) =>
      writeIf(d1Guard(`${IS_OWNER} AND NOT ${IS_OWNER}`, householdId, actorId, householdId, userId), [DELETE_MEMBER, householdId, userId]),

    leave: (householdId, userId, deletes) =>
      writeIf(
        d1Guard(
          `(NOT ${IS_OWNER}
           OR EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" <> ? AND "role" = 'owner')
           OR NOT EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" <> ?))
           ${deletes === undefined ? "" : `AND (
             EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" <> ?)
             OR ${HOUSEHOLD_DEPARTURE_SNAPSHOT} = ?
           )`}`,
          householdId, userId, householdId, userId, householdId, userId,
          ...(deletes === undefined ? [] : [householdId, userId, householdId, deletes]),
        ),
        [DELETE_MEMBER, householdId, userId],
      ),

    async revokeInvite(householdId, inviteId, now) {
      await write(
        `UPDATE "HouseholdInvite" SET "revokedAt" = ? WHERE "id" = ? AND "householdId" = ? AND "revokedAt" IS NULL`,
        d1Timestamp(now),
        inviteId,
        householdId,
      );
    },

    async emailOf(userId) {
      const [row] = await read(`SELECT lower("email") AS "email" FROM "User" WHERE "id" = ?`, userId);
      return row ? String(row.email) : null;
    },

    async chefIdsSharingWith(userId) {
      return chefIdsFromD1Rows(await read(...chefIdsSharingWithD1Query(userId)));
    },
  };
}
