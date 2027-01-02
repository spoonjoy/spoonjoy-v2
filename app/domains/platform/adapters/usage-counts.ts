// The switch at the bottom of account settings that stops this browser sending usage counts and error reports.
// Off is a cookie the page's own code can read, because the browser entry decides before analytics starts. The Worker
// renews it on each page, because some browsers delete a cookie a page set after a week without a visit, and that
// would turn counting back on.

const OFF_COOKIE = "sj_usage_counts";
const OFF = /(?:^|;\s*)sj_usage_counts=off(?:;|$)/;
// 400 days, the longest a browser keeps a cookie.
const KEPT_SECONDS = 400 * 24 * 60 * 60;

function offCookie(seconds: number, secure: boolean): string {
  return `${OFF_COOKIE}=off; Path=/; Max-Age=${seconds}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** Whether a request's `Cookie` header (or a page's `document.cookie`) lets this browser send usage counts. */
export function usageCountsOnIn(cookies: string | null): boolean {
  return !OFF.test(cookies ?? "");
}

/** Whether this browser sends usage counts. */
export function browserSendsUsageCounts(): boolean {
  return usageCountsOnIn(document.cookie);
}

/** Turns this browser's usage counts on or off. A browser that refuses cookies stays on. */
export function setBrowserUsageCounts(on: boolean): void {
  document.cookie = offCookie(on ? 0 : KEPT_SECONDS, window.location.protocol === "https:");
}

/**
 * Keeps a browser's choice going: a page or page-data answer to a browser with counts off sets its cookie afresh. An
 * answer a shared cache may keep is left alone, because its cookie would turn counts off for other people.
 */
export function renewUsageCountsOff(request: Request, response: Response): void {
  if (usageCountsOnIn(request.headers.get("Cookie"))) return;
  if (!/^text\/(?:html|x-script)\b/.test(response.headers.get("Content-Type") ?? "")) return;
  if (/\bpublic\b|s-maxage/.test(response.headers.get("Cache-Control") ?? "")) return;
  response.headers.append("Set-Cookie", offCookie(KEPT_SECONDS, new URL(request.url).protocol === "https:"));
}
