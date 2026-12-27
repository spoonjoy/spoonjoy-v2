// Merges organizers in one transaction: their recipes and the smart cookbook rules that used them move to the one that
// stays, and they are deleted, or nothing changes. Every statement works on the ones that can still merge when it runs,
// which is none once the one that stays is gone, so of two merges into each other sent at once, only the first happens.
import type { PrismaClient } from "@prisma/client";
import type { D1Query, D1ReadDatabase } from "~/lib/d1-read.server";
import { d1Timestamp, d1WriteBatch } from "~/lib/d1-write.server";

/** Where a merge writes: the request's D1 binding, or Prisma where there is none (unit tests, scripts). */
export type OrganizerMergeDb = { db: PrismaClient; d1: D1ReadDatabase | null };

/** `merged`: whether this merged any of them. `kept`: whether the one to keep is there. */
export type OrganizerMergeResult = { kept: boolean; merged: boolean };

/** The cook's organizers among the ids that can merge into the one that stays: of its kind, while it is there. */
const MERGING = `SELECT merging."id" FROM "Organizer" AS merging JOIN "Organizer" AS kept
  ON kept."id" = ? AND kept."ownerId" = ? AND merging."ownerId" = kept."ownerId" AND merging."kind" = kept."kind" AND merging."id" <> kept."id"
  WHERE merging."id" IN (SELECT "value" FROM json_each(?))`;

/** Merges the cook's `mergedIds` into `keepId`. Ones that are gone, of another kind or another cook's are left out. */
export async function mergeOrganizers({ db, d1 }: OrganizerMergeDb, ownerId: string, keepId: string, mergedIds: readonly string[]): Promise<OrganizerMergeResult> {
  const merging = [keepId, ownerId, JSON.stringify(mergedIds)];
  const writes: D1Query[] = [
    [`INSERT OR IGNORE INTO "RecipeOrganizer" ("recipeId", "organizerId", "createdAt")
      SELECT DISTINCT "recipeId", ?, ? FROM "RecipeOrganizer" WHERE "organizerId" IN (${MERGING})`, keepId, d1Timestamp(new Date()), ...merging],
    // A cookbook has the one that stays in one rule: the rule it has, or else its first that used a merged one.
    [`UPDATE "SmartCookbookRule" SET "organizerId" = ? WHERE "organizerId" IN (${MERGING}) AND NOT EXISTS (
        SELECT 1 FROM "SmartCookbookRule" AS other WHERE other."cookbookId" = "SmartCookbookRule"."cookbookId"
        AND (other."organizerId" = ? OR (other."position" < "SmartCookbookRule"."position" AND other."organizerId" IN (${MERGING}))))`,
      keepId, ...merging, keepId, ...merging],
    [`DELETE FROM "SmartCookbookRule" WHERE "organizerId" IN (${MERGING})`, ...merging],
    // Their links to recipes go with them (ON DELETE CASCADE).
    [`DELETE FROM "Organizer" WHERE "id" IN (${MERGING})`, ...merging],
  ];
  const changes = d1
    ? (await d1WriteBatch(d1, writes)).map((result) => result.changes)
    : await db.$transaction(writes.map(([sql, ...values]) => db.$executeRawUnsafe(sql, ...values)));
  const merged = changes.at(-1)! > 0;
  return { kept: merged || (await db.organizer.count({ where: { id: keepId, ownerId } })) > 0, merged };
}
