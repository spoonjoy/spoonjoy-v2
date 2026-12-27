import { useEffect } from "react";
import { useRevalidator } from "react-router";
import { timeZoneCookie } from "~/domains/planning";

/**
 * Tells the server the browser's time zone, so the plan's "today" is the cook's own. When the page was made for another
 * one (`shown`), as a first visit's can be, it loads the plan again, and answers true while that load is under way.
 */
export function usePlanTimeZone(shown: string): boolean {
  const { revalidate, state } = useRevalidator();
  useEffect(() => {
    const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
    document.cookie = timeZoneCookie(timeZone);
    if (timeZone !== shown) void revalidate();
    // Once a visit: with cookies off, the next answer would be made for the same other time zone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return state === "loading";
}
