import { useCallback, useRef } from "react";
import { isRouteErrorResponse, useLoaderData, useLocation, useRevalidator, type ClientLoaderFunctionArgs, type ShouldRevalidateFunctionArgs } from "react-router";

type QuietReload = { page: string; shown: unknown };

let pending: QuietReload | null = null;

const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

/**
 * Loads this page's data again without the person asking. If that fails, the page stays as it is, with whatever they
 * have open or typed, where `revalidate()` would replace it with the error page. The page's route must export
 * `keepPageWhenReloadFails` as its `clientLoader`.
 */
export function useQuietReload(): () => Promise<void> {
  const { revalidate } = useRevalidator();
  const reload = { page: pageOf(useLocation()), shown: useLoaderData<unknown>() };
  const latest = useRef(reload);
  latest.current = reload;
  return useCallback(async () => {
    const mine = latest.current;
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

/**
 * The clientLoader of a page that uses `useQuietReload`. Only that reload keeps the old data: every other load, such as
 * going to another week or after a save, still shows its failure. A redirect or a refusal (signed out, no longer in the
 * household) is an answer, so it goes through.
 */
export async function keepPageWhenReloadFails({ request, serverLoader }: Pick<ClientLoaderFunctionArgs, "request" | "serverLoader">): Promise<unknown> {
  const quiet = pending?.page === pageOf(new URL(request.url)) ? pending : null;
  if (!quiet) return serverLoader();
  pending = null;
  try {
    return await serverLoader();
  } catch (error) {
    if (error instanceof Response || (isRouteErrorResponse(error) && error.status < 500)) throw error;
    return quiet.shown;
  }
}
