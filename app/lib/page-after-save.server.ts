/** How long an answer waits for the page. Its once-only value must not wait on a slow read. */
export const PAGE_READ_MS = 2_000;

/**
 * The page's data as it is now, for a save whose answer holds something the person can't get again, such as a new link.
 * If the reload that follows fails, the page keeps this (`keepOneTimeResult`), so it shows every save the server had
 * accepted, another tab's or an overlapping one's included. The save is already in, so a page that can't be read, or not
 * soon, doesn't fail it: the answer then comes without the page.
 */
export async function pageAfterSave<T>(load: () => Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PAGE_READ_MS);
  });
  try {
    return await Promise.race([load(), tooLong]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
