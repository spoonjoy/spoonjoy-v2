/** The query parameter that has the settings page start "Download my data" when it opens: an ID of the request's own. */
const START_DOWNLOAD_PARAM = "download";
const STARTED_KEY_PREFIX = "account-download-started:";

/** Where someone who opened /account/export signed out lands once they've signed in. Each request gets its own. */
export function downloadAfterSignInPath(): string {
  return `/account/settings?section=your-data&${START_DOWNLOAD_PARAM}=${crypto.randomUUID()}#your-data`;
}

/** Whether this address was meant to start a download. */
export function asksForDownload(search: string): boolean {
  return Boolean(new URLSearchParams(search).get(START_DOWNLOAD_PARAM));
}

/**
 * Whether this address asks for a download that this tab hasn't started, and marks it started. Reloading, or going back
 * through the sign-in page, comes to the same address, and the file has come already.
 */
export function takeDownloadRequest(search: string): boolean {
  const id = new URLSearchParams(search).get(START_DOWNLOAD_PARAM);
  if (!id) return false;
  try {
    if (window.sessionStorage.getItem(STARTED_KEY_PREFIX + id)) return false;
    window.sessionStorage.setItem(STARTED_KEY_PREFIX + id, "1");
  } catch {
    // Nothing could stop a reload from bringing the file again, so the person presses the button beside the notice.
    return false;
  }
  return true;
}
