import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  COOKING_NOW_CHANGED_EVENT,
  COOKING_NOW_LOCAL_STORAGE_KEY,
  readLocalCookingNow,
  type CookingNowEntry,
} from "~/lib/cooking-now";
import { readTimerCooks, TIMER_COOKS_CHANGED_EVENT, withTimerCooks } from "~/lib/cook/timer-cook";
import { isCookTimerStorageKey } from "~/lib/cook-timers";
import { accountCookingNowStorageKey, timerCooksStorageKey } from "~/lib/cook-session-sync";

export interface CookingNowState {
  entries: CookingNowEntry[];
  /** When the list was read, for the "touched in the last two hours" banner. */
  now: number;
}

function isEntryList(value: unknown): value is CookingNowEntry[] {
  return Array.isArray(value) && value.every((entry) =>
    typeof entry === "object" && entry !== null &&
    typeof (entry as CookingNowEntry).recipe?.id === "string" &&
    typeof (entry as CookingNowEntry).touchedAt === "string");
}

/** The signed-in cook's list, from the account; an empty list when it cannot be read. */
export async function fetchCookingNow(fetcher: typeof fetch = fetch): Promise<CookingNowEntry[]> {
  try {
    const response = await fetcher("/cooking-now.json", { headers: { Accept: "application/json" }, credentials: "same-origin" });
    if (!response.ok) return [];
    const body = (await response.json()) as { data?: { recipes?: unknown } };
    return isEntryList(body.data?.recipes) ? body.data.recipes : [];
  } catch {
    return [];
  }
}

const NO_ENTRIES: CookingNowEntry[] = [];

/**
 * The recipes this cook (null when signed out) is cooking by a timer started in this browser and nothing else, read
 * again when a timer changes here or in another tab, and for a new `refreshKey`. Empty until hydration, and read before
 * the browser paints, so a page reached inside the app never shows without them first.
 */
export function useTimerCooks(userId: string | null, refreshKey: string = ""): CookingNowEntry[] {
  const [entries, setEntries] = useState(NO_ENTRIES);

  useLayoutEffect(() => {
    const read = () => {
      const next = readTimerCooks(userId);
      setEntries(next.length === 0 ? NO_ENTRIES : next);
    };
    const onStorage = ({ key }: StorageEvent) => {
      if (
        key === null || key === timerCooksStorageKey(userId) ||
        (userId !== null && key === accountCookingNowStorageKey(userId)) || isCookTimerStorageKey(key)
      ) read();
    };
    read();
    window.addEventListener("storage", onStorage);
    window.addEventListener(TIMER_COOKS_CHANGED_EVENT, read);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(TIMER_COOKS_CHANGED_EVENT, read);
    };
  }, [userId, refreshKey]);

  return entries;
}

/**
 * The cook's Cooking now list in the browser: the account's when signed in (read again whenever the
 * page becomes visible again), this browser's when signed out (read again whenever it changes here or in
 * another tab), with the cooks this browser knows by a timer alone. `userId` is the signed-in cook, or null. A new `refreshKey` (such as the page's path) reads it again. Empty until
 * hydration, since the server render has no browser to read.
 */
export function useCookingNow(userId: string | null, refreshKey: string = ""): CookingNowState {
  const signedIn = userId !== null;
  const timerCooks = useTimerCooks(userId, refreshKey);
  const [state, setState] = useState<CookingNowState>({ entries: [], now: 0 });

  useEffect(() => {
    let cancelled = false;
    const read = signedIn
      ? async () => {
        const entries = await fetchCookingNow();
        if (!cancelled) setState({ entries, now: Date.now() });
      }
      : async () => {
        const now = Date.now();
        setState({ entries: readLocalCookingNow(now), now });
      };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === COOKING_NOW_LOCAL_STORAGE_KEY) void read();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void read();
    };

    void read();
    document.addEventListener("visibilitychange", onVisible);
    if (!signedIn) {
      window.addEventListener("storage", onStorage);
      window.addEventListener(COOKING_NOW_CHANGED_EVENT, read);
    }
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(COOKING_NOW_CHANGED_EVENT, read);
    };
  }, [signedIn, refreshKey]);

  return useMemo(() => ({ entries: withTimerCooks(state.entries, timerCooks), now: state.now }), [state, timerCooks]);
}
