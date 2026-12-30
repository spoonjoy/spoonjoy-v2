import type { AppLoadContext } from "react-router";
import { captureException, resolvePostHogServerConfig } from "~/lib/analytics-server";
import { getCloudflareEnv } from "~/lib/route-platform.server";

/** How long an answer waits for the page. Its once-only value must not wait on a slow read. */
export const PAGE_READ_MS = 2_000;

/**
 * The page's data as it is now, for a save whose answer holds something the person can't get again, such as a new link.
 * If the reload that follows fails, the page keeps this (`keepOneTimeResult`), so it shows every save the server had
 * accepted, another tab's or an overlapping one's included. The save is already in, so a page that can't be read, or not
 * soon, doesn't fail it: the answer then comes without the page. A read that failed is reported, as a page's own
 * failed load is; a page that refuses the person is an answer, not a failure.
 */
export async function pageAfterSave<T>(
  load: () => Promise<T>,
  { request, context }: { request: Request; context: AppLoadContext },
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PAGE_READ_MS);
  });
  try {
    return await Promise.race([load(), tooLong]);
  } catch (error) {
    const env = getCloudflareEnv(context);
    if (env && !(error instanceof Response)) {
      const report = captureException(resolvePostHogServerConfig(env), {
        error,
        distinctId: "server",
        route: new URL(request.url).pathname,
        method: request.method,
        extras: { stage: "page_after_save" },
      });
      context.cloudflare?.ctx?.waitUntil(report);
    }
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
