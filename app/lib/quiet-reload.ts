import { useCallback, useEffect, useRef } from "react";
import { isRouteErrorResponse, useFetchers, useLoaderData, useLocation, useNavigation, useRevalidator, type ShouldRevalidateFunctionArgs } from "react-router";

type QuietReload = { page: string; shown: unknown; action?: { request: Request; result: unknown } };

let pending: QuietReload | null = null;
let shownPage: QuietReload | null = null;

const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

/** Keeps the rendered data in reach for an action whose once-only answer must survive its following reload. */
export function usePageForOneTimeResult(): void {
  const page = pageOf(useLocation());
  const shown = useLoaderData<unknown>();
  useEffect(() => {
    const mine = { page, shown };
    shownPage = mine;
    return () => {
      if (shownPage === mine) shownPage = null;
      if (pending?.page === mine.page) pending = null;
    };
  }, [page, shown]);
}

/**
 * Only call after a successful action that returns something the person cannot retrieve again. If the reload fails, the
 * page shows `saved(shown)`: the data it had, with what the action changed.
 */
export function keepOneTimeResult<T>(request: Request, result: unknown, saved: (shown: T) => T): void {
  if (!request.signal.aborted && shownPage?.page === pageOf(new URL(request.url))) {
    pending = { ...shownPage, shown: saved(shownPage.shown as T), action: { request, result } };
  }
}

function pendingFor(page: string) {
  return pending?.page === page && !pending.action?.request.signal.aborted ? pending : null;
}

/**
 * Loads this page's data again without the person asking. If that fails, the page stays as it is, with whatever they
 * have open or typed, where `revalidate()` would replace it with the error page. The page's route must have
 * a `clientLoader` that returns `keepPageWhenReloadFails`. While something the person started is under way, such as a
 * save, this reload becomes part of the load that follows it, so a failure shows.
 */
export function useQuietReload(): () => Promise<void> {
  const { revalidate } = useRevalidator();
  const page = pageOf(useLocation());
  const shown = useLoaderData<unknown>();
  const navigating = useNavigation().state !== "idle";
  const saving = useFetchers().some(({ state }) => state !== "idle");
  const busy = navigating || saving;
  const latest = useRef({ page, shown, busy });
  useEffect(() => {
    latest.current = { page, shown, busy };
  }, [page, shown, busy]);
  return useCallback(async () => {
    const mine = latest.current;
    if (mine.busy) return revalidate();
    pending = mine;
    try {
      await revalidate();
    } finally {
      if (pending === mine) pending = null;
    }
  }, [revalidate]);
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
 * household) is an answer, so it goes through.
 */
export async function keepPageWhenReloadFails<T>({ request, serverLoader }: { request: Request; serverLoader: () => Promise<T> }): Promise<T> {
  const quiet = pendingFor(pageOf(new URL(request.url)));
  if (!quiet) return serverLoader();
  pending = null;
  try {
    return await serverLoader();
  } catch (error) {
    if (error instanceof Response || (isRouteErrorResponse(error) && isRefusal(error.status))) throw error;
    return quiet.shown as T;
  }
}
