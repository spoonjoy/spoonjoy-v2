import { useEffect, useMemo, useSyncExternalStore } from "react";
import { isTimeZone, timeZoneCookie, todayIn, type PlanWeek } from "~/domains/planning";
import { useQuietReload } from "~/lib/quiet-reload";

const neverChanges = () => () => {};
const browserTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
const unknownOnServer = () => null;

/**
 * The cook's own today, by their browser, or null until the page has hydrated. The server may have made `week` for
 * another time zone, as on a first visit or with cookies off, so this also tells it the browser's and loads the plan
 * again when they differ. If that load fails the page stays: today is right without it.
 */
export function usePlanToday(week: Pick<PlanWeek, "today" | "timeZone">): string | null {
  const reload = useQuietReload();
  const timeZone = useSyncExternalStore(neverChanges, browserTimeZone, unknownOnServer);
  useEffect(() => {
    const told = browserTimeZone();
    document.cookie = timeZoneCookie(told);
    if (told !== week.timeZone) void reload();
    // Once a visit: with cookies off, the next answer would be made for the same other time zone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Worked out once per answer, like the server's, so an open sheet doesn't change day at midnight.
  return useMemo(() => {
    if (timeZone === null) return null;
    return timeZone === week.timeZone || !isTimeZone(timeZone) ? week.today : todayIn(timeZone, new Date());
  }, [timeZone, week]);
}
