// The app's ready signal for the journeys: <html data-hydrated>, which app/hooks/use-hydrated-mark.ts
// sets in an effect, so only after React has hydrated the whole page and attached its event
// handlers. React Router's window.__reactRouterDataRouter is not enough: it appears when hydration
// starts, and the app hydrates in a transition that can pause, so a tap in between can be lost
// (run 40239273524: an iPhone tap on search's Recipes scope link 1.3 s into the load started no
// navigation).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, APIResponse, Page, Route } from "@playwright/test";

/** Waits until React has finished hydrating the page's current document. */
export async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-hydrated"));
}

// After the load event every inline script has run, so a document without React Router's context
// is not an app page (a JSON route, /offline.html) and has nothing to wait for.
async function waitForHydrationIfApp(page: Page): Promise<void> {
  await page.waitForFunction(() => !("__reactRouterContext" in window) || document.documentElement.hasAttribute("data-hydrated"));
}

// A document load that never got an HTTP answer because the connection between the runner and
// Cloudflare's edge was cut: the TCP connection or its TLS handshake was reset (Journeys runs
// 40588634127 and 40592921397, while the run's Worker tail dropped too). Chrome words it
// net::ERR_CONNECTION_RESET or _CLOSED, WebKit "Connection reset by peer". An answer of any status,
// and a timeout, are not transport failures. Playwright itself crashes with "Cannot read properties
// of null (reading 'valid_from')" when the connection drops before the TLS peer certificate arrives
// (valid_from is a certificate field the app never reads; #666, Journeys runs 43057324617 and
// 43081308988), so that is a cut connection too. WebKit gives up on a connection that stays silent for
// 10 s with "Operation was cancelled" (#1124: Journeys run 49785352333, whose Worker never saw the
// load). A Worker that did hold a page that long fails the run (heldRequests in
// scripts/summarize-worker-tail.jq), so loading again hides no slow Worker.
const CERTIFICATE_LOST = String.raw`Cannot read properties of null \(reading 'valid_from'\)`;
const TRANSPORT_FAILURE = new RegExp(
  String.raw`Connection reset by peer|Operation was cancelled; maybe frame was detached\?|Peer failed to perform TLS handshake|net::ERR_(?:CONNECTION_(?:RESET|CLOSED)|SSL_PROTOCOL_ERROR)\b|` + CERTIFICATE_LOST,
);

/**
 * True when a page.goto or page.reload failed because its connection was reset before any answer.
 * Playwright puts the failure on the message's first line; later lines are its call log.
 */
export function isTransportFailure(error: unknown): boolean {
  return error instanceof Error && !error.name.includes("Timeout") && TRANSPORT_FAILURE.test(error.message.split("\n")[0]);
}

export const TRANSPORT_RETRY_DELAY_MS = 1_000;

/**
 * Loads once more, after a second, when the first load's connection was reset before any answer.
 * A document load is a GET, so loading it again repeats nothing, and a person would reload too.
 * The second failure, and every other failure, is thrown. The console gate excuses the first
 * load's "Failed to load resource" log only because the same URL was then answered
 * (support/recovered-requests.ts).
 */
export async function loadAgainAfterTransportFailure<T>(
  load: () => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry: (error: Error) => void = () => undefined,
  isReset: (error: unknown) => boolean = isTransportFailure,
): Promise<T> {
  const first = await load().then(
    (answer) => ({ answer }),
    (error: unknown) => {
      if (!isReset(error)) throw error;
      return { reset: error as Error };
    },
  );
  if (!("reset" in first)) return first.answer;
  onRetry(first.reset);
  await wait(TRANSPORT_RETRY_DELAY_MS);
  try {
    return await load();
  } catch (error) {
    // Keep the first reset with the second failure, so the report shows both.
    if (error instanceof Error && error.cause === undefined) error.cause = first.reset;
    throw error;
  }
}

// Printed in the test's output, so a load that needed a second try is on record in the report.
// scripts/warning-gate.ts lets these notes through (JOURNEYS_RETRY_NOTE_PATTERN): a retry that
// worked must not fail the step.
export function loadRetryNote(error: Error): string {
  return `Journeys: loading the page again after its connection was reset (${error.message.split("\n")[0]})`;
}

function reportLoadAgain(error: Error): void {
  console.warn(loadRetryNote(error));
}

// Right after a run's Worker is deployed, one Cloudflare machine can serve it while another still
// answers the hostname with Cloudflare's workers.dev placeholder: a 404 page that says "There is
// nothing here yet" and holds none of the app (Journeys run 45436206706, a persona's /login). That
// Worker is not ready there yet, so the page is loaded once more after a wait. The app's own 404 is
// never loaded again: it is a page React Router rendered, and it carries the app.
export const WORKERS_DEV_PLACEHOLDER = "There is nothing here yet";
export const PLACEHOLDER_RETRY_DELAY_MS = 5_000;
const APP_PAGE_MARKER = "__reactRouterContext";

interface DocumentAnswer {
  status(): number;
  text(): Promise<string>;
  url(): string;
}

/** True for Cloudflare's workers.dev placeholder page, and false for anything the app answered. */
export async function isWorkersDevPlaceholder(response: DocumentAnswer | null): Promise<boolean> {
  if (!response || response.status() !== 404) return false;
  const body = await response.text().catch(() => "");
  return body.includes(WORKERS_DEV_PLACEHOLDER) && !body.includes(APP_PAGE_MARKER);
}

const placeholderLoads = new WeakMap<object, Map<string, number>>();

/** How many loads of `url` on `page` got the placeholder and were loaded again; the console gate excuses their 404 logs. */
export function placeholderLoadCount(page: object, url: string): number {
  return placeholderLoads.get(page)?.get(url) ?? 0;
}

/** Loads once more, after a wait, when the first load got Cloudflare's workers.dev placeholder. */
export async function loadAgainAfterPlaceholder<T extends DocumentAnswer | null>(
  page: object,
  load: () => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry: (url: string) => void = (url) => console.warn(placeholderRetryNote(url)),
): Promise<T> {
  const first = await load();
  if (!(await isWorkersDevPlaceholder(first))) return first;
  const url = first!.url();
  const loads = placeholderLoads.get(page) ?? new Map<string, number>();
  loads.set(url, (loads.get(url) ?? 0) + 1);
  placeholderLoads.set(page, loads);
  onRetry(url);
  await wait(PLACEHOLDER_RETRY_DELAY_MS);
  return load();
}

// scripts/warning-gate.ts lets these notes through (JOURNEYS_RETRY_NOTE_PATTERN).
export function placeholderRetryNote(url: string): string {
  return `Journeys: loading the page again after Cloudflare answered with its workers.dev placeholder (404 ${new URL(url).pathname})`;
}

// Cloudflare's own static file serving, in front of the Worker, sometimes answers a built file
// under /assets/ with 502, 503 or 504 while the Worker's complete log shows no server error
// (Journeys runs 39850143035, 40362557353 and 40379638056). The file then never loads, so the page
// does not hydrate. These files are immutable and named by their content, so asking again repeats
// nothing. Other statuses, and the last try's answer, reach the page unchanged.
const RETRYABLE_ASSET_STATUSES = new Set([502, 503, 504]);
export const STATIC_ASSET_RETRY_DELAYS_MS: readonly number[] = [250, 1_000];
// What Cloudflare's file serving has answered for a file that was live moments before: 404 (#668),
// 500 (#1031) and 409 (Journeys runs 48648839817, 48657400916, 49577658114 and 50075934976).
const BUILT_FILE_FAULTS = new Set([404, 409, 500]);
// A built file's 404 has lasted about a minute (#668, run 43071931597 attempt 2: 18:03:06Z to
// 18:04:00Z), so it is asked again for longer, about 50 s in all. A CI ruling recorded on #668.
export const BUILT_FILE_404_RETRY_DELAYS_MS: readonly number[] = [250, 1_000, 4_000, 15_000, 30_000];

// It has also answered 404 for a built file it had served a minute before: in Journeys run
// 43071931597 (#668), qa-run-scope.mjs verify saw all 239 built files answer 200, and then
// /assets/button-CXqvcQew.js and /assets/last-input-Di7bn0GT.js answered 404 to the first page.
// A file this run built cannot really be missing, so a 404 for one is asked again like a 502. A 404
// for any other file is a real missing file and reaches the page at once.
// It has also answered 500 for a built file verify had seen served (#1031: Journeys run
// 45441839001's persona setup, /assets/useControlled-C35sufZN.js), so a built file's 500 is asked
// again on the same schedule. The Worker serves no file under /assets/, so a 500 there is never
// the app's.
// The same folder, and the same file names, scripts/qa-run-scope.mjs verify checked were served,
// found from this file (e2e/journeys/support/), so a suite started from another folder still finds
// the build.
export const CLIENT_ASSETS_DIR = `${path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")}/build/client/assets/`;
const BUILT_FILE_NAME = /^[^/]+\.[A-Za-z0-9]+$/;

let builtFiles: Set<string> | undefined;
let sampleCovers: Set<string> | undefined;

/** True for a sample cover uploaded by this run, not an arbitrary photo. */
export function isSampleCover(pathname: string): boolean {
  if (!sampleCovers) {
    try {
      const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../assets/sample-covers");
      sampleCovers = new Set(readdirSync(dir).filter((name) => !name.startsWith(".") && /\.(?:jpe?g|png|webp)$/i.test(name))
        .map((name) => `/photos/samples/covers/${name}`));
    } catch {
      sampleCovers = new Set();
    }
  }
  return sampleCovers.has(pathname);
}

/** True when this run's build has `pathname` (an /assets/ path); without a build, never. */
export function isBuiltAsset(pathname: string, list: (dir: string) => string[] = (dir) => readdirSync(dir)): boolean {
  if (!builtFiles) {
    try {
      builtFiles = new Set(list(CLIENT_ASSETS_DIR).filter((name) => BUILT_FILE_NAME.test(name)).map((name) => `/assets/${name}`));
    } catch {
      builtFiles = new Set();
    }
  }
  return builtFiles.has(pathname);
}

/** Forgets the build's file list, so a test can give isBuiltAsset another. */
export function resetBuiltAssets(): void {
  builtFiles = undefined;
}

/**
 * How long a routed request waits for an answer. Without a limit, a request whose connection hangs
 * waits for as long as the test runs, as in Journeys run 43070915438 (#666), where a built file
 * and a /recipes.data each waited until their test ended while the run's Worker logged nothing
 * stalled. The run's slowest Worker answer took 4.9 s. A data request with no answer twice takes
 * twice this plus a second, under the 15 s a journey's URL and visibility checks wait.
 */
export const ROUTED_FETCH_TIMEOUT_MS = 6_000;

type AssetRoute = Pick<Route, "fetch" | "fulfill" | "continue" | "request">;

/**
 * Answers a static file request, asking Cloudflare again, at most twice, while it answers 502, 503
 * or 504, and at most five times, over about 50 s, while it answers 404, 409 or 500 for a file this run
 * built, or a 404 for a sample cover this run uploaded.
 * When the request itself fails, the browser makes it as if nothing were routed.
 */
export async function answerStaticAsset(
  route: AssetRoute,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry: (path: string, status: number, attempt: number, ray: string, tries: number) => void = reportAssetAgain,
  isBuilt: (pathname: string) => boolean = (pathname) => isBuiltAsset(pathname),
  onRecovered: (path: string, status: number, attempt: number, ray: string, tries: number) => void = reportAssetRecovered,
): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  // How many tries the latest retried answer allowed, for the notes.
  let tries = STATIC_ASSET_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 0; ; attempt += 1) {
    let response: APIResponse;
    try {
      response = await route.fetch({ timeout: ROUTED_FETCH_TIMEOUT_MS });
    } catch {
      await route.continue().catch(() => undefined);
      return;
    }
    const status = response.status();
    const ray = cfRay(response);
    const builtFileMissing = (BUILT_FILE_FAULTS.has(status) && isBuilt(pathname)) || (status === 404 && isSampleCover(pathname));
    const delays = builtFileMissing ? BUILT_FILE_404_RETRY_DELAYS_MS : STATIC_ASSET_RETRY_DELAYS_MS;
    const retryable = (pathname.startsWith("/assets/") && RETRYABLE_ASSET_STATUSES.has(status)) || builtFileMissing;
    if (!retryable || attempt >= delays.length) {
      if (attempt > 0) onRecovered(pathname, status, attempt + 1, ray, tries);
      // After a long wait the test may have ended and closed the page; the answer then has nowhere to go.
      await route.fulfill({ response }).catch(() => undefined);
      return;
    }
    tries = delays.length + 1;
    onRetry(pathname, status, attempt + 2, ray, tries);
    await wait(delays[attempt]);
  }
}

// What Cloudflare said about the answer: its request id, which a report to Cloudflare names, and
// whether its cache served it (cf-cache-status) and how old that copy was (age), which say whether
// the edge is replaying a 404.
function cfRay(response: APIResponse): string {
  const headers = response.headers();
  return [
    headers["cf-ray"] || "none",
    headers["cf-cache-status"] ? `cf-cache-status ${headers["cf-cache-status"]}` : "",
    headers.age ? `age ${headers.age}` : "",
  ].filter(Boolean).join(", ");
}

export function assetRetryNote(path: string, status: number, attempt: number, ray = "none", tries = STATIC_ASSET_RETRY_DELAYS_MS.length + 1): string {
  return `Journeys: static file ${path} answered ${status}; asking again (try ${attempt} of ${tries}, cf-ray ${ray})`;
}

// The answer to the last try, so the log says how a retried file ended, not only that it was retried.
export function assetRecoveredNote(path: string, status: number, attempt: number, ray = "none", tries = STATIC_ASSET_RETRY_DELAYS_MS.length + 1): string {
  return `Journeys: static file ${path} answered ${status} on try ${attempt} of ${tries} (cf-ray ${ray})`;
}

function reportAssetAgain(path: string, status: number, attempt: number, ray: string, tries: number): void {
  console.warn(assetRetryNote(path, status, attempt, ray, tries));
}

function reportAssetRecovered(path: string, status: number, attempt: number, ray: string, tries: number): void {
  console.warn(assetRecoveredNote(path, status, attempt, ray, tries));
}

// A React Router data request (a form submission's action, or a navigation's loaders: the
// `.data` URLs) that lost its connection before any answer, as in Journeys runs 43057324617 and
// 43063219006 (#666): the runner's connection to Cloudflare's edge was reset while the run's Worker
// answered every request it finished, with no server error. The browser then logs "Failed to load
// resource" and the journey fails on a page that did nothing wrong. Routed through Playwright, the
// request is made by Node, which words a dropped connection like this. An answer of any status is
// not one, and neither is any other error.
const FETCH_TRANSPORT_FAILURE = new RegExp(
  String.raw`\b(?:ECONNRESET|EPIPE)\b|socket hang up|Client network socket disconnected before secure TLS connection was established|` + CERTIFICATE_LOST,
);

/** True when route.fetch had no answer within its timeout. */
export function isFetchTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError" && /^route\.fetch: Timeout \d+ms exceeded\.$/.test(error.message.split("\n")[0]);
}

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/** True when route.fetch failed because its connection dropped before any answer. */
export function isFetchTransportFailure(error: unknown): boolean {
  return error instanceof Error && !error.name.includes("Timeout") && FETCH_TRANSPORT_FAILURE.test(error.message.split("\n")[0]);
}

export const DATA_REQUEST_RETRY_DELAY_MS = 1_000;

// Cloudflare's edge, in front of the Worker, sometimes answers a data request with its own 502 or 504: in Journeys
// run 51043173238 the chef profile's next page got a 502 while the Worker's complete log had only 200s for it. An edge
// machine a new Worker hasn't reached yet answers 404 (run 51384374626's /cooking-now.json, #653). The
// Worker puts a Content-Security-Policy on every answer (withSecurityHeaders in workers/app.ts), so one without it didn't
// come from the app. A 503 without it is left alone, since Cloudflare also answers for a Worker that ran out of CPU or
// memory (error 1102), which is the app's fault.
const EDGE_FAULT_STATUSES = new Set([404, 502, 504]);

/** True for a 404, 502 or 504 that Cloudflare's edge answered itself, and false for anything the app answered. */
export function isEdgeFault(response: Pick<APIResponse, "status" | "headers">): boolean {
  if (!EDGE_FAULT_STATUSES.has(response.status())) return false;
  const headers = response.headers();
  return !("content-security-policy" in headers) && !("content-security-policy-report-only" in headers);
}

type DataRoute = Pick<Route, "fetch" | "fulfill" | "continue" | "abort" | "request">;

/**
 * How long a journey waits for the answer to a form that carries a file. The Worker reads the whole upload before it answers, so a
 * backup of a few MB on a CI runner can take longer than ROUTED_FETCH_TIMEOUT_MS: in Journeys run 45429963778 the Move
 * in page's upload got no answer within it and the page saw a reset connection. A journey that uploads waits as long
 * for what comes next (move-in.ts's dropBackup). Starting a move-in from a server waits as long: the Worker asks that
 * server first, and gives it 10 s to start answering (app/domains/move-in/adapters/sources/server-api/client.ts).
 */
export const UPLOAD_FETCH_TIMEOUT_MS = 60_000;

/**
 * True for a submission whose multipart body carries a file part, or whose body Playwright can't show, as with some
 * file uploads, or which starts a move-in from a server. A multipart form of other plain fields, such as a progress
 * check, is not one and keeps its resend.
 */
export function isSlowSubmission(request: { method(): string; headers(): Record<string, string>; postDataBuffer(): Buffer | null }): boolean {
  if (SAFE_METHODS.has(request.method()) || !/^multipart\/form-data\b/i.test(request.headers()["content-type"] ?? "")) return false;
  const body = request.postDataBuffer();
  return body === null || body.includes('filename="') || body.includes('name="from"\r\n\r\nserver\r\n');
}

/**
 * Answers a data request, sending it once more, a second later, when its connection dropped
 * before any answer, as a person on a flaky connection would submit again. It is sent at most
 * twice. One with no answer within ROUTED_FETCH_TIMEOUT_MS is sent once more too: the network loses
 * some without a reset, and none of the five submissions lost that way since 2026-12-14 (#614) is in
 * its run's complete Worker log. A submission the Worker did receive and held that long fails the run
 * (heldRequests in scripts/summarize-worker-tail.jq), so sending it again hides no slow Worker, and
 * a journey checks what the page shows next, so a submission applied twice still fails it. A slow one (isSlowSubmission) is left to the
 * browser and never sent again: a second copy would make a second recipe, photo or move-in, and WebKit leaves a file's
 * bytes out of the body it shows Playwright, so sending it from here posts an empty file (Journeys run 51734985786).
 * A GET or HEAD that Cloudflare's edge answered with a fault of its own (isEdgeFault) is sent once more as well;
 * a submission is sent again only for an edge 404 with Cloudflare's workers.dev placeholder, not a
 * different 404, 502 or 504 that may follow execution.
 * Every other answer, and the second one, reaches the page unchanged, redirects included, though whole rather than
 * streamed: the app has no deferred loader data, and one that streams would need this revisited.
 * When both tries fail, or the request fails any other way, the page's fetch fails as a lost request ("Failed to
 * fetch" in Chromium, "Load failed" in WebKit, both app/lib/network-failure.ts's), so the app's own
 * handling runs. Unlike answerStaticAsset, it never falls back to route.continue() after a try of its own, which
 * would send a submission a hidden third time. Playwright's own route.fetch({ maxRetries }) retries only
 * ECONNRESET, and silently, so it is not used.
 */
export async function answerDataRequest(
  route: DataRoute,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry: (method: string, path: string, error: Error) => void = reportDataRequestAgain,
  onEdgeFault: (method: string, path: string, status: number, ray: string) => void = reportEdgeFault,
): Promise<void> {
  const request = route.request();
  const pathname = new URL(request.url()).pathname;
  if (isSlowSubmission(request)) {
    await route.continue().catch(() => undefined);
    return;
  }
  const options = { maxRedirects: 0, timeout: ROUTED_FETCH_TIMEOUT_MS };
  const safe = SAFE_METHODS.has(request.method());
  let checkedResponse: APIResponse | undefined;
  let checkedPlaceholder = false;
  const isPlaceholder = async (answer: APIResponse): Promise<boolean> => {
    if (answer !== checkedResponse) {
      checkedPlaceholder = await isWorkersDevPlaceholder(answer);
      checkedResponse = answer;
    }
    return checkedPlaceholder;
  };
  let response: APIResponse;
  try {
    response = await route.fetch(options);
    if (isEdgeFault(response)) {
      const placeholder = !safe && response.status() === 404 && await isPlaceholder(response);
      if (safe || placeholder) {
        onEdgeFault(request.method(), pathname, response.status(), cfRay(response));
        await wait(DATA_REQUEST_RETRY_DELAY_MS);
        // A second send that gets no answer leaves the page the first one's.
        response = await route.fetch(options).catch(() => response);
      }
    }
  } catch (error) {
    if (!isFetchTimeout(error) && !isFetchTransportFailure(error)) {
      await route.abort("connectionreset").catch(() => undefined);
      return;
    }
    onRetry(request.method(), pathname, error as Error);
    await wait(DATA_REQUEST_RETRY_DELAY_MS);
    try {
      response = await route.fetch(options);
    } catch {
      await route.abort("connectionreset").catch(() => undefined);
      return;
    }
  }
  if (!safe && response.status() === 404 && isEdgeFault(response) && !(await isPlaceholder(response))) {
    console.log(`Journeys: ${request.method()} ${pathname} answered 404 without a policy header; body was not recognized as Cloudflare's workers.dev placeholder (cf-ray ${cfRay(response)})`);
  }
  try {
    await route.fulfill({ response });
  } catch (error) {
    // The test ended while a page's background poll was being answered, so the answer has nowhere to go
    // (Journeys run 51724340932). Any other error still fails the test.
    if (!TEST_ENDED.test(String(error))) throw error;
  }
}

const TEST_ENDED = /Fetch response has been disposed|Target page, context or browser has been closed/;

export function dataRequestRetryNote(method: string, path: string, error: Error): string {
  const why = isFetchTimeout(error) ? "it had no answer" : "its connection was reset";
  return `Journeys: sending ${method} ${path} again after ${why} (${error.message.split("\n")[0]})`;
}

// scripts/warning-gate.ts lets these notes through (JOURNEYS_RETRY_NOTE_PATTERN).
export function edgeFaultRetryNote(method: string, path: string, status: number, ray = "none"): string {
  return `Journeys: sending ${method} ${path} again after Cloudflare answered ${status} (cf-ray ${ray})`;
}

function reportEdgeFault(method: string, path: string, status: number, ray: string): void {
  console.warn(edgeFaultRetryNote(method, path, status, ray));
}

function reportDataRequestAgain(method: string, path: string, error: Error): void {
  console.warn(dataRequestRetryNote(method, path, error));
}

const requestsSentAgain = new WeakSet<APIRequestContext>();

/**
 * Makes every GET a journey sends through this API request context (page.request, or its browser
 * context's request) send once more, after a second, when its connection dropped before any answer,
 * like a page load (Journeys run 45383802562: "apiRequestContext.get: read ECONNRESET" on
 * /sitemap.xml). A GET changes nothing, so sending it again repeats nothing. Other methods are left
 * alone. A context's pages share one request context, so it is wrapped once.
 */
export function getAgainAfterReset(request: APIRequestContext): void {
  if (requestsSentAgain.has(request)) return;
  requestsSentAgain.add(request);
  const get = request.get.bind(request);
  request.get = (url, options) =>
    loadAgainAfterTransportFailure(
      () => get(url, options),
      undefined,
      (error) => console.warn(apiGetRetryNote(url, error)),
      isFetchTransportFailure,
    );
}

// scripts/warning-gate.ts lets these notes through (JOURNEYS_RETRY_NOTE_PATTERN).
export function apiGetRetryNote(url: string, error: Error): string {
  return `Journeys: sending GET ${new URL(url, "https://journeys.invalid").pathname} again after its connection was reset (${error.message.split("\n")[0]})`;
}

/** The app's data requests on `origin`: every path ending in `.data` or `.json`, with any query. */
export function dataRequestPattern(origin: string): RegExp {
  return new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^?#]*\\.(?:data|json)(?:[?#]|$)`);
}

/**
 * Runs in the page: keeps each file a fetch submits until its answer arrives. A request that
 * answerDataRequest is holding doesn't keep them itself, so when WebKit cleared its memory during
 * the hold, a photo the page had handed over whole reached the server empty (#1781).
 */
function keepUploadedFiles(): void {
  const send = window.fetch;
  const kept = new Set<FormDataEntryValue[]>();
  window.fetch = (input, init) => {
    const sent = send.call(window, input, init);
    if (!(init?.body instanceof FormData)) return sent;
    const files = [...init.body.values()].filter((value) => value instanceof File);
    kept.add(files);
    return sent.finally(() => kept.delete(files));
  };
}

/**
 * Makes every page.goto and page.reload on this page wait for hydration as well as the load, so a
 * journey's first tap reaches the app, and load once more after a reset connection
 * (loadAgainAfterTransportFailure), and routes the app's static files through answerStaticAsset and
 * its data requests through answerDataRequest, which turns off the browser's HTTP cache for this
 * page, keeps the files the page submits until they are answered (keepUploadedFiles), and sends its
 * request context's GETs again after a dropped connection (getAgainAfterReset), and loads once more after Cloudflare's workers.dev placeholder (loadAgainAfterPlaceholder).
 * A load with waitUntil "commit" is not
 * waited on: it is how a journey types into the server's markup before hydration on purpose.
 * support/journey.ts applies this to the fixture's page; a journey that opens its own page applies
 * it there.
 */
export function waitForHydrationOnLoad(page: Page): void {
  const goto = page.goto.bind(page);
  const reload = page.reload.bind(page);
  getAgainAfterReset(page.request);
  // A glob, not a function: Playwright pauses every request a function matcher might match.
  const base = process.env.SPOONJOY_JOURNEYS_BASE_URL;
  const assetsRouted = base
    ? Promise.all([
        page.route(`${new URL(base).origin}/assets/**`, (route) => answerStaticAsset(route)),
        page.route(`${new URL(base).origin}/photos/samples/covers/**`, (route) => answerStaticAsset(route)),
        // A RegExp, like a glob, is handed to Playwright to match, so other requests are not paused.
        page.route(dataRequestPattern(new URL(base).origin), (route) => answerDataRequest(route)),
        page.addInitScript(keepUploadedFiles),
      ])
    : Promise.resolve();
  // Awaited by the first load; a page closed before any load must not leave it unhandled.
  assetsRouted.catch(() => undefined);
  page.goto = async (url, options) => {
    await assetsRouted;
    const response = await loadAgainAfterPlaceholder(page, () => loadAgainAfterTransportFailure(() => goto(url, options), undefined, reportLoadAgain));
    if (options?.waitUntil !== "commit") await waitForHydrationIfApp(page);
    return response;
  };
  page.reload = async (options) => {
    await assetsRouted;
    const response = await loadAgainAfterPlaceholder(page, () => loadAgainAfterTransportFailure(() => reload(options), undefined, reportLoadAgain));
    if (options?.waitUntil !== "commit") await waitForHydrationIfApp(page);
    return response;
  };
}
