import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef } from "react";
import { isRouteErrorResponse, useFetchers, useLoaderData, useLocation, useNavigation, useRevalidator, type ShouldRevalidateFunctionArgs } from "react-router";
import { checkAccount, notingWhenItBegan, useOneTimeValueInDoubt, useShowsOneTimeValue } from "~/lib/one-time-value";
import { toast } from "~/lib/ouro/toast";

/** How long after a load that settled nothing the page asks again: this at first, then twice as long each time, up to the most. */
export const SETTLE_AGAIN_MS = 5_000;
const SETTLE_AGAIN_MOST_MS = 300_000;

/** `settles` is for a load the page asked for because a save left a value in doubt. */
type QuietReload = { page: string; shown: unknown; settles?: boolean; action?: { request: Request; result: unknown } };

const PAGE_MAY_BE_OLD = "page-may-be-old";
export const PAGE_MAY_BE_OLD_MESSAGE = "Spoonjoy didn't send this page's latest details, so a change you just made may be missing. Copy your new link or token, then reload the page.";

let pending: QuietReload | null = null;
let shownPage: QuietReload | null = null;
/** Pages kept without the server's word on what they show now. */
const maybeOld = new WeakSet<object>();
/** Pages loaded to settle what a save left in doubt. */
const settling = new WeakSet<object>();

/** Whether `page` was loaded only to settle what a save left in doubt, so that save's words, such as a refusal, still stand. */
export const isSettlingPage = (page: object) => settling.has(page);

const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

/**
 * Keeps the rendered data in reach for an action whose once-only answer must survive its following reload. While the page
 * shown is one kept from before, which may be old, a message says so. A value left in doubt by a save that wasn't
 * followed by a load, as when its answer was lost, has the page load again, until that settles it.
 */
export function usePageForOneTimeResult(): void {
  useShowsOneTimeValue();
  const page = pageOf(useLocation());
  const shown = useLoaderData<unknown>();
  // A layout effect, so the page can be kept from the moment it is on screen, before anybody can press anything.
  useLayoutEffect(() => {
    const mine = { page, shown };
    shownPage = mine;
    return () => {
      if (shownPage === mine) shownPage = null;
      if (pending?.page === mine.page) pending = null;
    };
  }, [page, shown]);
  useEffect(() => {
    if (maybeOld.has(shown as object)) toast(PAGE_MAY_BE_OLD_MESSAGE, { id: PAGE_MAY_BE_OLD, tone: "warning", duration: Infinity });
    else toast.dismiss(PAGE_MAY_BE_OLD);
  }, [shown]);
  useEffect(() => () => toast.dismiss(PAGE_MAY_BE_OLD), []);

  const reload = useQuietReload(true);
  const underWay = useUnderWay();
  // Deferred, since React draws the router's changes later than this one: seen first, the save would look finished.
  const doubt = useDeferredValue(useOneTimeValueInDoubt());
  useEffect(() => {
    if (doubt === null || doubt === Infinity || underWay) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = SETTLE_AGAIN_MS;
    let over = false;
    const settle = async () => {
      clearTimeout(timer);
      await reload();
      // Only now, so a slow load is never cut short by the next one.
      clearTimeout(timer);
      if (over) return;
      timer = setTimeout(settle, wait);
      wait = Math.min(wait * 2, SETTLE_AGAIN_MOST_MS);
    };
    void settle();
    // The connection may be what lost the answer, and this load too. An iPhone may say only that the page is visible again.
    const events = ["online", "focus", "pageshow", "visibilitychange"];
    events.forEach((event) => window.addEventListener(event, settle));
    return () => {
      over = true;
      clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, settle));
    };
  }, [doubt, underWay, reload]);
}

/**
 * Only call after a successful action that returns something the person cannot retrieve again. If the reload fails, the
 * page shows the data the answer brought as `page` (`pageAfterSave`). When the server couldn't read that, it shows
 * `saved(shown)`, the data it had with what the action changed, and says it may be old: another save may be missing.
 */
export function keepOneTimeResult<T extends object>(request: Request, result: unknown, saved: (shown: T) => T): void {
  if (!request.signal.aborted && shownPage?.page === pageOf(new URL(request.url))) {
    const { page } = result as { page?: T };
    // A copy, so the page is seen to change even when `saved` changes nothing.
    const kept = page ?? { ...saved(shownPage.shown as T) };
    if (!page) maybeOld.add(kept);
    pending = { ...shownPage, shown: kept, action: { request, result } };
  }
}

function pendingFor(page: string) {
  return pending?.page === page && !pending.action?.request.signal.aborted ? pending : null;
}

/** Whether something the person started is under way: a navigation, or a save with the load that follows it. */
function useUnderWay(): boolean {
  const navigating = useNavigation().state !== "idle";
  const saving = useFetchers().some(({ state }) => state !== "idle");
  return navigating || saving;
}

/**
 * Loads this page's data again without the person asking. If that fails, the page stays as it is, with whatever they
 * have open or typed, where `revalidate()` would replace it with the error page. The page's route must have
 * a `clientLoader` that returns `keepPageWhenReloadFails`. While something the person started is under way, such as a
 * save, this reload becomes part of the load that follows it, so a failure shows.
 */
export function useQuietReload(settles = false): () => Promise<void> {
  const { revalidate } = useRevalidator();
  const page = pageOf(useLocation());
  const shown = useLoaderData<unknown>();
  const busy = useUnderWay();
  const latest = useRef({ page, shown, busy });
  useEffect(() => {
    latest.current = { page, shown, busy };
  }, [page, shown, busy]);
  return useCallback(async () => {
    if (latest.current.busy) return revalidate();
    const mine = { ...latest.current, settles };
    pending = mine;
    try {
      await revalidate();
    } finally {
      if (pending === mine) pending = null;
    }
  }, [revalidate, settles]);
}

/** True while a protected reload of the page is starting: the root's data isn't what it is for, and failing to load it would show the error page. */
export function isQuietReload({ nextUrl, formMethod, actionResult }: Pick<ShouldRevalidateFunctionArgs, "nextUrl" | "formMethod" | "actionResult">): boolean {
  const reload = pendingFor(pageOf(nextUrl));
  return Boolean(reload && (!formMethod || (reload.action && reload.action.result === actionResult)));
}

// Timed out (408) and too many requests (429) pass with time, like a server failure.
const isRefusal = (status: number) => status < 500 && status !== 408 && status !== 429;

/**
 * The clientLoader of a page that uses `useQuietReload`. Only that reload keeps the old data: every other load, such as
 * going to another week or after an ordinary save, still shows its failure. A successful once-only result can also
 * keep its page through the following reload. A redirect or a refusal (signed out, no longer in the
 * household) is an answer, so it goes through, except to a load that only settles a value in doubt: nobody asked for that
 * one, so it never takes them off the page, with what they typed or a save to send again. A page that shows something once gives `listedIn` (`notingWhenItBegan`).
 */
export async function keepPageWhenReloadFails<T extends object>({ request, serverLoader }: { request: Request; serverLoader: () => Promise<T> }, listedIn?: (page: T) => readonly string[]): Promise<T> {
  const url = new URL(request.url);
  const quiet = pendingFor(pageOf(url));
  if (quiet) pending = null;
  try {
    const page = await notingWhenItBegan(serverLoader, url.pathname, listedIn);
    if (quiet?.settles) settling.add(page);
    return page;
  } catch (error) {
    // The error page may show what the page made, so the tab must still be its account's.
    if (quiet?.settles || !(error instanceof Response)) await checkAccount();
    if (quiet?.settles) return quiet.shown as T;
    if (!quiet || error instanceof Response || (isRouteErrorResponse(error) && isRefusal(error.status))) throw error;
    return quiet.shown as T;
  }
}
