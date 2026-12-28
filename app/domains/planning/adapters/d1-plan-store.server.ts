// The PlanStore the Worker uses: Prisma's, with each change to an entry as one D1 batch. A batch is one SQLite transaction and
// what it depends on is read inside it, so of two changes at the same moment the second sees the first.
import type { PrismaClient } from "@prisma/client";
import type { D1Query, D1ReadDatabase } from "~/lib/d1-read.server";
import { d1Guard, d1Timestamp, d1WriteBatch, isD1GuardFailure, LATER_UPDATED_AT } from "~/lib/d1-write.server";
import type { EntryPlace, PlanSettings, PlanStore } from "../application/plan";
import type { PlanEntry } from "../model/plan-entry";
import { isHousehold, prismaPlanStore } from "./prisma-plan-store";

/** The tables a plan's scope keeps it in, as SQL names (migration 0052 says why there are two). */
export function entryTableOf(plan: PlanSettings) {
  return isHousehold(plan)
    ? { entries: `"HouseholdPlanEntry"`, planId: `"householdPlanId"` }
    : { entries: `"PlanEntry"`, planId: `"mealPlanId"` };
}

/** Numbers the meal's other live entries in their order, leaving `index` free, and touches only those that shift. */
function makeRoom(plan: PlanSettings, entryId: string, { date, mealType, index }: EntryPlace, at: string): D1Query {
  const { entries, planId } = entryTableOf(plan);
  const free = index ?? Number.MAX_SAFE_INTEGER;
  return [
    `UPDATE ${entries} SET "position" = "slot"."place" + ("slot"."place" >= ?), "updatedAt" = ${LATER_UPDATED_AT}
     FROM (
       SELECT "id", ROW_NUMBER() OVER (ORDER BY "position", "id") - 1 AS "place" FROM ${entries}
       WHERE ${planId} = ? AND "date" = ? AND "mealType" = ? AND "deletedAt" IS NULL AND "id" <> ?
     ) AS "slot"
     WHERE ${entries}."id" = "slot"."id" AND ${entries}."position" <> "slot"."place" + ("slot"."place" >= ?)`,
    free, at, plan.id, date, mealType, entryId, free,
  ];
}

/** The place makeRoom left free: `index`, or after the last entry. */
function freePlace(plan: PlanSettings, entryId: string, { date, mealType, index }: EntryPlace): { sql: string; values: unknown[] } {
  const { entries, planId } = entryTableOf(plan);
  return {
    sql: `(SELECT MIN(?, COUNT(*)) FROM ${entries} WHERE ${planId} = ? AND "date" = ? AND "mealType" = ? AND "deletedAt" IS NULL AND "id" <> ?)`,
    values: [index ?? Number.MAX_SAFE_INTEGER, plan.id, date, mealType, entryId],
  };
}

/** That the entry is live on this plan and, given `seen`, still says what it did then. */
function isLive(plan: PlanSettings, entryId: string, seen?: PlanEntry): { sql: string; values: unknown[] } {
  const said = seen ? ` AND "date" = ? AND "mealType" = ? AND "title" = ? AND "note" = ? AND "scaleFactor" = ?` : "";
  return {
    sql: `"id" = ? AND ${entryTableOf(plan).planId} = ? AND "deletedAt" IS NULL${said}`,
    values: [entryId, plan.id, ...(seen ? [seen.date, seen.mealType, seen.title, seen.note, seen.scaleFactor] : [])],
  };
}

function d1PlanChanges(db: D1ReadDatabase): Pick<PlanStore, "insertEntry" | "removeEntry" | "moveEntry"> {
  /** Runs the batch and answers the place its last statement returns, or null when its guard stopped it. */
  const place = async (...statements: D1Query[]) => {
    try {
      return Number((await d1WriteBatch(db, statements)).at(-1)!.rows[0]!.position);
    } catch (error) {
      if (isD1GuardFailure(error)) return null;
      throw error;
    }
  };
  return {
    async insertEntry(plan, addedById, entry, index) {
      const { entries, planId } = entryTableOf(plan);
      const { id, date, mealType, kind, recipeId, recipeTitle, title, note, scaleFactor } = entry;
      const at = d1Timestamp(new Date());
      const free = freePlace(plan, id, { date, mealType, index });
      return place(
        d1Guard(`NOT EXISTS (SELECT 1 FROM ${entries} WHERE "id" = ?)`, id),
        makeRoom(plan, id, { date, mealType, index }, at),
        [
          `INSERT INTO ${entries} ("id", ${planId}, "addedById", "date", "mealType", "position", "kind", "recipeId", "recipeTitle", "title", "note", "scaleFactor", "createdAt", "updatedAt")
           VALUES (?, ?, ?, ?, ?, ${free.sql}, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING "position"`,
          id, plan.id, addedById, date, mealType, ...free.values, kind, recipeId, recipeTitle, title, note, scaleFactor, at, at,
        ],
      );
    },

    async removeEntry(plan, entryId, seen) {
      const live = isLive(plan, entryId, seen);
      const at = d1Timestamp(new Date());
      const [removed] = await d1WriteBatch(db, [
        [`UPDATE ${entryTableOf(plan).entries} SET "deletedAt" = ?, "updatedAt" = ${LATER_UPDATED_AT} WHERE ${live.sql} RETURNING "id"`, at, at, ...live.values],
      ]);
      return removed!.rows.length > 0;
    },

    async moveEntry(plan, entryId, to, seen) {
      const { entries } = entryTableOf(plan);
      const live = isLive(plan, entryId, seen);
      const free = freePlace(plan, entryId, to);
      const at = d1Timestamp(new Date());
      return place(
        d1Guard(`EXISTS (SELECT 1 FROM ${entries} WHERE ${live.sql})`, ...live.values),
        makeRoom(plan, entryId, to, at),
        [
          `UPDATE ${entries} SET "date" = ?, "mealType" = ?, "position" = ${free.sql}, "updatedAt" = ${LATER_UPDATED_AT} WHERE "id" = ? RETURNING "position"`,
          to.date, to.mealType, ...free.values, at, entryId,
        ],
      );
    },
  };
}

/** The plan store for a request: its changes go to the D1 binding, or to Prisma where there is none. */
export function planStoreOn(d1: D1ReadDatabase | null, db: PrismaClient): PlanStore {
  const store = prismaPlanStore(db);
  return d1 ? { ...store, ...d1PlanChanges(d1) } : store;
}
