/**
 * The page's data as it is now, for a save whose answer holds something the person can't get again, such as a new link.
 * If the reload that follows fails, the page keeps this (`keepOneTimeResult`), so it shows every save the server had
 * accepted, another tab's or an overlapping one's included. The save is already in, so failing to read the page doesn't
 * fail it: the answer then comes without the page.
 */
export async function pageAfterSave<T>(load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch {
    return undefined;
  }
}
