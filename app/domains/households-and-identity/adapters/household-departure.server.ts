// What goes when the last person leaves a household: the migration's trigger deletes it with its lists and plan.
import type { AppLoadContext } from "react-router";
import { MEAL_TYPES, planTimeZone, todayIn, UNSET_TIME_ZONE, type CookTimeZone } from "~/domains/planning";
import { d1ReadBatch, requestD1, type D1ReadDatabase } from "~/lib/d1-read.server";

/** Everything the person is told about, as one text: the write that deletes the household compares it, so nothing they weren't told about goes. */
export const HOUSEHOLD_DEPARTURE_SNAPSHOT = `(
  SELECT json_object(
    'name', h."name",
    'lists', json((SELECT json_group_array(json_object(
      'id', l."id", 'name', l."name",
      'items', json((SELECT json_group_array(json_array("id", "text"))
        FROM (SELECT "id", "text" FROM "HouseholdListItem" WHERE "listId" = l."id" ORDER BY "id")))
    )) FROM (SELECT "id", "name" FROM "HouseholdList" WHERE "householdId" = h."id" ORDER BY "name", "id") l)),
    'meals', json((SELECT json_group_array(json_object(
      'id', "id", 'date', "date", 'mealType', "mealType", 'title', COALESCE(NULLIF("recipeTitle", ''), "title")
    )) FROM (SELECT e.* FROM "HouseholdPlanEntry" e JOIN "HouseholdPlan" p ON p."id" = e."householdPlanId"
      WHERE p."householdId" = h."id" AND e."deletedAt" IS NULL ORDER BY e."date", e."id")))
  ) FROM "Household" h WHERE h."id" = ?
)`;

type Snapshot = {
  name: string;
  lists: { id: string; name: string; items: [id: string, text: string][] }[];
  meals: { id: string; date: string; mealType: string; title: string }[];
};

/** What the page tells the last person before they leave. */
export type HouseholdDeparture = {
  name: string;
  lists: { id: string; name: string; items: number }[];
  /** Today's meals and later ones, however far ahead. */
  meals: { id: string; day: string; type: string; title: string }[];
  /** How many meals were planned for days that have passed. */
  earlierMeals: number;
  /** Which snapshot this describes; the page sends it back to say what the person agreed to. */
  version: string;
};

const mealLabels = new Map<string, string>(MEAL_TYPES.map(({ id, label }) => [id, label]));
const thisYear = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
const otherYear = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const dayName = (date: string, today: string) =>
  (date.slice(0, 4) === today.slice(0, 4) ? thisYear : otherYear).format(new Date(`${date}T00:00:00Z`));

async function versionOf(snapshot: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What `userId` would delete by leaving, with the snapshot the delete must match; null unless they are the only one in it. */
export async function householdDeparture(
  context: AppLoadContext,
  { householdId, userId, cook, now }: { householdId: string; userId: string; cook: CookTimeZone | null; now: Date },
): Promise<{ departure: HouseholdDeparture; snapshot: string } | null> {
  const [rows] = await d1ReadBatch(requestD1(context) as D1ReadDatabase, [[
    `SELECT ${HOUSEHOLD_DEPARTURE_SNAPSHOT} AS "snapshot",
       (SELECT "timeZone" FROM "HouseholdPlan" WHERE "householdId" = ?) AS "timeZone"
     WHERE EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" = ?)
       AND NOT EXISTS (SELECT 1 FROM "HouseholdMember" WHERE "householdId" = ? AND "userId" <> ?)`,
    householdId, householdId, householdId, userId, householdId, userId,
  ]]);
  const row = rows[0] as { snapshot: string; timeZone: string | null } | undefined;
  if (!row) return null;
  const { name, lists, meals } = JSON.parse(row.snapshot) as Snapshot;
  const today = todayIn(planTimeZone(row.timeZone ?? UNSET_TIME_ZONE, cook), now);
  const ahead = meals.filter(({ date }) => date >= today);
  return {
    snapshot: row.snapshot,
    departure: {
      name,
      lists: lists.map((list) => ({ id: list.id, name: list.name, items: list.items.length })),
      meals: ahead.map(({ id, date, mealType, title }) => ({ id, day: dayName(date, today), type: mealLabels.get(mealType)!, title })),
      earlierMeals: meals.length - ahead.length,
      version: await versionOf(row.snapshot),
    },
  };
}
