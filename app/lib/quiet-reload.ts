import { useCallback, useEffect, useRef } from "react";
import { isRouteErrorResponse, useFetchers, useLoaderData, useLocation, useNavigation, useRevalidator, type ShouldRevalidateFunctionArgs } from "react-router";

type QuietReload = { page: string; shown: unknown };

let pending: QuietReload | null = null;

const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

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

/** True while a quiet reload of the page is starting: the root's data isn't what it is for, and failing to load it would show the error page. */
export function isQuietReload({ nextUrl, formMethod }: Pick<ShouldRevalidateFunctionArgs, "nextUrl" | "formMethod">): boolean {
  return !formMethod && pending?.page === pageOf(nextUrl);
}

// Timed out (408) and too many requests (429) pass with time, like a server failure.
const isRefusal = (status: number) => status < 500 && status !== 408 && status !== 429;

/**
 * The clientLoader of a page that uses `useQuietReload`. Only that reload keeps the old data: every other load, such as
 * going to another week or after a save, still shows its failure. A redirect or a refusal (signed out, no longer in the
 * household) is an answer, so it goes through.
 */
export async function keepPageWhenReloadFails<T>({ request, serverLoader }: { request: Request; serverLoader: () => Promise<T> }): Promise<T> {
  const quiet = pending?.page === pageOf(new URL(request.url)) ? pending : null;
  if (!quiet) return serverLoader();
  pending = null;
  try {
    return await serverLoader();
  } catch (error) {
    if (error instanceof Response || (isRouteErrorResponse(error) && isRefusal(error.status))) throw error;
    return quiet.shown as T;
  }
}
