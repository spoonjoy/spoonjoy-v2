import type {} from "@vitest/browser-playwright";
import type { BrowserContext, CDPSession, Frame, Page } from "playwright";
import type { BrowserCommand } from "vitest/node";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { hrtime } from "node:process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

export interface EmulateMediaOptions {
  reducedMotion?: "reduce" | "no-preference";
  colorScheme?: "light" | "dark";
  forcedColors?: "active" | "none";
  contrast?: "more" | "no-preference";
}

/** The media features `emulateMedia` sets, with their values. */
export type MediaState = Required<EmulateMediaOptions>;

/** A page's media before any emulation, which Playwright's `emulateMedia` documents as its defaults for these features. */
const DEFAULT_MEDIA: MediaState = { reducedMotion: "no-preference", colorScheme: "light", forcedColors: "none", contrast: "no-preference" };

/** The value the kit last emulated for a page's features; a feature not yet emulated has the browser's default. */
const emulatedMedia = new WeakMap<object, MediaState>();

const currentMedia = (page: object): MediaState => emulatedMedia.get(page) ?? DEFAULT_MEDIA;

/** The top-level page's real viewport size, in CSS pixels. */
export interface ViewportSize {
  width: number;
  height: number;
}

/**
 * A fallback for a headed run whose context has an unfixed viewport (Playwright's
 * `page.viewportSize()` reads `null` there, since the page adopts the real window). CI runs
 * headless, where a context has one, so this path is a headed-only edge case.
 */
const NO_FIXED_VIEWPORT_FALLBACK: ViewportSize = { width: 1280, height: 720 };

/** The value this kit last set for a page's real viewport; a page not yet resized has its project's configured default. */
const resizedViewport = new WeakMap<object, ViewportSize>();

/**
 * The page's own size before this kit resized it: the Playwright context's viewport (the `page`
 * option of `ouroTestProjects`, or Playwright's default). This reads the page's real size the first
 * time a file in its worker asks for it, before this kit has resized it, and keeps that reading as
 * the default for a later file sharing the same page. Vitest's `browser.viewport` is not it: Vitest
 * always resolves one (414x896 when unset), and it sizes the test frame, not the page.
 *
 * @claim "This reads the page's real size the first time a file in its worker asks for it" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::projectDefaultViewport reads the page's own unconfigured viewport instead of a hardcoded guess)
 * @claim "Vitest's `browser.viewport` is not it" scripts/reset-viewport-page.test.mjs verify:testExists(scripts/reset-viewport-page.test.mjs::a test that resizes the page is put back to the context's size, not the frame's)
 */
const originalViewport = new WeakMap<object, ViewportSize>();

function projectDefaultViewport(ctx: Parameters<BrowserCommand<[]>>[0]): ViewportSize {
  let original = originalViewport.get(ctx.page);
  if (!original) {
    original = ctx.page.viewportSize() ?? NO_FIXED_VIEWPORT_FALLBACK;
    originalViewport.set(ctx.page, original);
  }
  return original;
}

const currentViewport = (ctx: Parameters<BrowserCommand<[]>>[0]): ViewportSize => resizedViewport.get(ctx.page) ?? projectDefaultViewport(ctx);

export interface DragOptions {
  /** Viewport coordinates of the pointer-down point. */
  from: [number, number];
  /** Viewport coordinates of the pointer-up point. */
  to: [number, number];
  /** Number of intermediate mouse moves. */
  steps: number;
  /** Total time the drag takes, in milliseconds. */
  durationMs: number;
  /**
   * Keep the button pressed after the last move, so a test can inspect the
   * mid-drag state. Release with `commands.pointerPress({ action: "up" })`.
   */
  hold?: boolean;
}

/**
 * Wraps Playwright's `page.emulateMedia` for motion, color, contrast and forced-color preferences.
 * This returns once the test frame's `matchMedia` matches every preference passed, so a test reads the
 * new styles on its next line.
 * A forced-colours switch restyles the page at once, and a colour with a transition (the `press`
 * utility's) then eases to its new value, so this also returns once those transitions have finished:
 * a test reads where each colour lands, not a colour between the two. The kit keeps the value it
 * set, so `mediaState` and `restoreMedia` can put them back.
 * The 10 s wait for the frame to match leaves out Node's own stalls, up to 20 s in real time.
 *
 * @claim "This returns once the test frame's `matchMedia` matches every preference passed" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::emulateMedia returns once the frame matches the preference, so the next line reads its styles)
 * @claim "The 10 s wait for the frame to match leaves out Node's own stalls, up to 20 s in real time" scripts/media-kit-clock.test.mjs verify:testExists(scripts/media-kit-clock.test.mjs::emulateMedia waits out Node's own stalls, which do not count against its 10 s wait) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const MEDIA_WAIT_MS = 10_000;/) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const CEILING_FACTOR = 2;/)
 * @claim "this also returns once those transitions have finished" registry/ouro/lib/ouro/testing/commands.test.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.test.ts, /emulateMedia returns once forced colours have settled, past any transition the switch started/)
 */
export const emulateMedia: BrowserCommand<[EmulateMediaOptions]> = async (ctx, options) => {
  await applyMedia(ctx, options);
};

/**
 * The page's media as the kit last emulated it; a feature not yet emulated reads as the browser's
 * default. A test or setup reads it before a change, to put it back with `restoreMedia`.
 */
export const mediaState: BrowserCommand<[]> = async (ctx) => ({ ...currentMedia(ctx.page) });

/**
 * Puts back the media a `mediaState` read. It emulates only the features that differ from the
 * page's current media, so a restore after a test that changed a feature's value is a single call.
 */
export const restoreMedia: BrowserCommand<[MediaState]> = async (ctx, state) => {
  const current = currentMedia(ctx.page);
  const changed: EmulateMediaOptions = {};
  for (const feature of Object.keys(DEFAULT_MEDIA) as (keyof MediaState)[]) {
    if (current[feature] !== state[feature]) Object.assign(changed, { [feature]: state[feature] });
  }
  if (Object.keys(changed).length > 0) await applyMedia(ctx, changed);
};

/** Puts the browser's defaults back, for the start of a test file. */
export const resetMedia: BrowserCommand<[]> = async (ctx) => {
  await restoreMedia(ctx, DEFAULT_MEDIA);
};

/**
 * Sets the top-level page's real viewport size (Playwright's `setViewportSize`), independent of
 * `vitest/browser`'s own `page.viewport()` client channel. A direct set like this (a custom
 * command, a CDP call, anything that does not go through that channel) leaves no trace for
 * `vitest/browser`'s own per-file reset to see, so it carries over into the next file in the
 * same browser session unless this kit's own `resetViewport` puts it back.
 *
 * @claim "A direct set like this (a custom command, a CDP call, anything that does not go through that channel) leaves no trace for `vitest/browser`'s own per-file reset to see, so it carries over into the next file in the same browser session unless this kit's own `resetViewport` puts it back." scripts/reset-order.test.mjs verify:testExists(scripts/reset-order.test.mjs::the kit resets the real viewport and media between files sharing a worker, not just between tests)
 */
export const setViewport: BrowserCommand<[ViewportSize]> = async (ctx, size) => {
  await ctx.page.setViewportSize(size);
  resizedViewport.set(ctx.page, size);
};

/**
 * The page's real viewport size, read directly from Playwright. A test or setup reads it before
 * a change, to put it back with `restoreViewport`.
 */
export const viewportState: BrowserCommand<[]> = async (ctx) => ({ ...currentViewport(ctx) });

/** Puts back a viewport size `viewportState` read, only if the page's real size has since changed. */
export const restoreViewport: BrowserCommand<[ViewportSize]> = async (ctx, size) => {
  const current = currentViewport(ctx);
  if (current.width !== size.width || current.height !== size.height) await setViewport(ctx, size);
};

/** Puts the project's configured viewport size back, for the start of a test file. */
export const resetViewport: BrowserCommand<[]> = async (ctx) => {
  await restoreViewport(ctx, projectDefaultViewport(ctx));
};

/** What `mediaState` and `viewportState` read together, in one round trip. */
export interface EnvironmentState {
  media: MediaState;
  viewport: ViewportSize;
}

/**
 * `mediaState` and `viewportState` together, in one round trip, for `beforeEach` to read before a
 * change this kit's cross-file reset (ourostack/ouro-ui#3300, #3319) added. Put both back with
 * `restoreEnvironment`.
 */
export const snapshotEnvironment: BrowserCommand<[PageWatch?]> = async (ctx, watch) => {
  await startTrace(ctx);
  if (watch) watchPage(ctx, watch);
  return { media: currentMedia(ctx.page), viewport: currentViewport(ctx) };
};

/** Which test a trace chunk belongs to, and whether to keep it. */
export interface TraceEnd {
  id: string;
  title: string;
  file: string;
  keep: boolean;
}

const traced = new WeakSet<object>();

/** The test a page is running, and its own timeout in milliseconds. A test without a positive timeout is not watched. */
export interface PageWatch extends Omit<TraceEnd, "keep"> {
  timeout: number;
}

/** How long past its timeout a test may keep its page before the page is closed. The timeout counts inside the page, so a frozen page cannot end it. */
function watchdogMargin(): number {
  const set = Number(process.env.OURO_PAGE_WATCHDOG_MARGIN_MS);
  return set > 0 ? set : 15_000;
}

const watchdogs = new WeakMap<object, NodeJS.Timeout>();

/** Stops the watchdog a test armed, because its page answered. */
function disarmWatchdog(ctx: Parameters<BrowserCommand<[]>>[0]): void {
  clearTimeout(watchdogs.get(ctx.context));
  watchdogs.delete(ctx.context);
}

/**
 * Arms a Node-side watchdog for the test that is about to run. Vitest's test timeout runs inside
 * the page, so a page whose main thread is frozen cannot end it, and the shard waits for its step
 * limit. When the test's page has not reached its `afterEach` within the timeout plus a margin, the
 * running script is stopped from Node so the page can hand over the test's trace, the trace is kept,
 * the page is closed, and the run fails naming the test, instead of waiting for the step limit.
 */
function watchPage(ctx: Parameters<BrowserCommand<[]>>[0], watch: PageWatch): void {
  disarmWatchdog(ctx);
  if (!(watch.timeout > 0)) return;
  const waited = watch.timeout + watchdogMargin();
  // Attached now, while the page answers: a frozen page cannot finish attaching a session.
  const session = chromiumSession(ctx).catch(() => undefined);
  const timer = setTimeout(() => {
    watchdogs.delete(ctx.context);
    void closeFrozenPage(ctx, watch, waited, session);
  }, waited);
  timer.unref();
  watchdogs.set(ctx.context, timer);
}

/** Stops the frozen page's script so its trace can be read, keeps the trace, reports the test by name, and closes the page. The steps are bounded, since the page may not answer them. */
async function closeFrozenPage(ctx: Parameters<BrowserCommand<[]>>[0], watch: PageWatch, waited: number, session: Promise<CDPSession | undefined>): Promise<void> {
  const bound = <T>(work: Promise<T>) => Promise.race([work.catch(() => undefined), sleep(5_000).then(() => undefined)]);
  const error = new Error(
    `The page stopped answering during "${watch.title}" (${watch.file}). Its ${watch.timeout}ms timeout runs inside the page, which did not end the test within ${waited}ms, so the page was closed.`,
  );
  await bound(session.then((attached) => attached?.send("Runtime.terminateExecution")));
  await bound(endTrace(ctx, { ...watch, keep: true }));
  ctx.project.vitest.state.catchError(error, "Frozen browser page");
  await bound(ctx.page.close({ runBeforeUnload: false }));
}

/**
 * Starts a Playwright trace chunk for the test that is about to run. The kit traces by itself
 * and names the file by the test's short id (see `endTrace`), because Vitest's own `trace` option
 * names the file after the title, and a long title then fails with ENAMETOOLONG. The trace leaves
 * out screencast frames, which slow WebKit tests down a great deal, and keeps DOM snapshots only when
 * CI runs a job again (`GITHUB_RUN_ATTEMPT` past 1), the run that looks into a failure, or when the run
 * sets `OURO_TRACE_SNAPSHOTS=1`, since a snapshot around each action slows a test down, passing or not.
 * @claim "keeps DOM snapshots only when" scripts/failure-evidence.test.mjs verify:testExists(scripts/failure-evidence.test.mjs::a failing browser test's trace keeps DOM snapshots when CI runs its job again) verify:testExists(scripts/failure-evidence.test.mjs::a failing browser test's trace keeps DOM snapshots when the run sets OURO_TRACE_SNAPSHOTS=1) verify:fileLine(scripts/failure-evidence.test.mjs, /a first attempt's trace has no DOM snapshots/)
 */
async function startTrace(ctx: Parameters<BrowserCommand<[]>>[0]): Promise<void> {
  const tracing = (ctx as unknown as { context?: BrowserContext }).context?.tracing;
  if (!tracing) return;
  if (!traced.has(ctx.context)) {
    traced.add(ctx.context);
    await tracing.start({ screenshots: false, snapshots: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1) > 1 || process.env.OURO_TRACE_SNAPSHOTS === "1" });
  }
  await tracing.startChunk();
}

/**
 * Ends the test's trace chunk: kept as `.vitest/traces/<project>-<id>.zip` for a failed test, with
 * `<project>-<id>.json` beside it naming the test in full, and dropped for a passed one.
 */
async function endTrace(ctx: Parameters<BrowserCommand<[]>>[0], end: TraceEnd): Promise<void> {
  const tracing = (ctx as unknown as { context?: BrowserContext }).context?.tracing;
  if (!tracing || !traced.has(ctx.context)) return;
  if (!end.keep) return tracing.stopChunk();
  const name = `${ctx.project.name.replace(/[^\w-]+/g, "-")}-${end.id.replace(/[^\w-]+/g, "")}`;
  await mkdir(".vitest/traces", { recursive: true });
  await tracing.stopChunk({ path: `.vitest/traces/${name}.zip` });
  await writeFile(`.vitest/traces/${name}.json`, JSON.stringify({ project: ctx.project.name, file: end.file, title: end.title }, null, 1));
}

/**
 * `restoreMedia` and `restoreViewport` together, in one round trip; only the feature that actually
 * changed is touched. Passed the test's `TraceEnd`, it also ends the test's trace chunk first.
 */
export const restoreEnvironment: BrowserCommand<[EnvironmentState, TraceEnd?]> = async (ctx, state, end) => {
  disarmWatchdog(ctx);
  if (end) await endTrace(ctx, end);
  await Promise.all([restoreMedia(ctx, state.media), restoreViewport(ctx, state.viewport)]);
};

/**
 * Writes a failed test's performance timeline to `.vitest/timelines/`, which CI uploads with the
 * trace and the screenshot. Vitest refuses an annotation once a test has failed, so the file is
 * written here instead.
 */
export const saveTimeline: BrowserCommand<[name: string, json: string]> = async (_ctx, name, json) => {
  await mkdir(".vitest/timelines", { recursive: true });
  await writeFile(`.vitest/timelines/${name.replace(/[^\w.-]+/g, "-").slice(0, 150)}.json`, json);
};

/** `resetMedia` and `resetViewport` together, in one round trip, for the start of a test file. */
export const resetEnvironment: BrowserCommand<[]> = async (ctx) => {
  await restoreEnvironment(ctx, { media: DEFAULT_MEDIA, viewport: projectDefaultViewport(ctx) });
};

async function applyMedia(ctx: Parameters<BrowserCommand<[]>>[0], options: EmulateMediaOptions): Promise<void> {
  await ctx.page.emulateMedia(options);
  emulatedMedia.set(ctx.page, { ...currentMedia(ctx.page), ...options });
  const frame = await ctx.frame();
  const queries = mediaQueries(options);
  if (queries.length > 0) await awaitMedia(frame, queries);
  if (!("forcedColors" in options)) return;
  await within(frame.evaluate(SETTLE_TRANSITIONS), 3000, "transitions did not settle within 3s").catch(() => undefined);
}

const MEDIA_FEATURES: Record<keyof EmulateMediaOptions, string> = {
  reducedMotion: "prefers-reduced-motion",
  colorScheme: "prefers-color-scheme",
  forcedColors: "forced-colors",
  contrast: "prefers-contrast",
};

/** The media queries a set of preferences makes true, one per preference passed. */
function mediaQueries(options: EmulateMediaOptions): string[] {
  return (Object.keys(MEDIA_FEATURES) as (keyof EmulateMediaOptions)[]).flatMap((key) => (options[key] === undefined ? [] : [`(${MEDIA_FEATURES[key]}: ${options[key]})`]));
}

/** How long `emulateMedia` waits for the test frame to match: as long as a poll waits. */
const MEDIA_WAIT_MS = 10_000;

/** How long `emulateMedia` gives the frame to answer one read of its media, however close the deadline. */
const MEDIA_ANSWER_MS = 3000;

/**
 * Polls the frame's `matchMedia` from Node until the queries match. The poll runs here, not in the
 * frame, because a test's fake timers in the frame would stall a wait that the frame's own timers drive.
 * The 10 s wait is counted on the kit's clock (`kitNow`), which leaves out Node's own stalls, up to 20 s in real time: a stall of this process holds the poll, not the frame, so it must not use up the wait.
 * @claim "Polls the frame's `matchMedia` from Node until the queries match" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::emulateMedia returns while the test's fake timers are on)
 * @claim "The 10 s wait is counted on the kit's clock (`kitNow`), which leaves out Node's own stalls, up to 20 s in real time" scripts/media-kit-clock.test.mjs verify:testExists(scripts/media-kit-clock.test.mjs::emulateMedia waits out Node's own stalls, which do not count against its 10 s wait) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const MEDIA_WAIT_MS = 10_000;/) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const CEILING_FACTOR = 2;/)
 */
async function awaitMedia(frame: Frame, queries: string[]): Promise<void> {
  const stopCounting = countStalls();
  try {
    // As long as a poll waits (the projects' 10 s), since a loaded runner can be slow to answer.
    const wait = limitOf(MEDIA_WAIT_MS);
    const waitOver = () => kitNow() > wait.kit || performance.now() > wait.real;
    const unmatched = `${JSON.stringify(queries)}.find((query) => !matchMedia(query).matches)`;
    // The query the frame last said it does not match.
    let unmatchedBefore: string | undefined;
    for (;;) {
      // Each read gets at least MEDIA_ANSWER_MS on the kit's clock, so a read begun just before the deadline can
      // still answer and the failure names the query that does not match, not a frame that did not answer. No
      // read outlasts the wait's ceiling in real time.
      const ms = Math.max(wait.kit - kitNow(), MEDIA_ANSWER_MS);
      const read: Limit = { kit: kitNow() + ms, real: wait.real };
      let missing: string | undefined;
      try {
        missing = await within(frame.evaluate<string | undefined>(unmatched), read, `the test frame did not answer for ${queries.join(" and ")} within ${Math.round(ms)}ms`);
      } catch (problem) {
        // A frame that said what it does not match, then stalled on the last read (a loaded runner), still does not match it.
        if (unmatchedBefore !== undefined && waitOver()) {
          throw new Error(`the test frame does not match ${unmatchedBefore} within ${MEDIA_WAIT_MS / 1000}s (and its last read did not answer within ${Math.round(ms)}ms)`, { cause: problem });
        }
        throw problem;
      }
      if (missing === undefined) return;
      unmatchedBefore = missing;
      if (waitOver()) throw new Error(`the test frame does not match ${missing} within ${MEDIA_WAIT_MS / 1000}s`);
      await sleep(10);
    }
  } finally {
    stopCounting();
  }
}

/** Waits for the running transitions in a frame (`getAnimations` restyles first, starting them). */
const SETTLE_TRANSITIONS = `Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === "running").map((animation) => animation.finished.catch(() => undefined))).then(() => undefined)`;

/** How much longer than its `durationMs` a mouse drag runs before it logs where it is waiting. */
export const DRAG_SLOW_MS = 3000;

/**
 * Prints a mouse drag's trace as information, and only when `OURO_TOUCH_TRACE=1` is set: the same
 * switch as the touch commands' trace, so an app has one switch for the kit's pointer traces.
 */
function dragTrace(message: string) {
  if (process.env.OURO_TOUCH_TRACE === "1") console.info(message);
}

/**
 * Drags with real mouse events through Playwright's `page.mouse`, spreading the
 * moves over `durationMs` so velocity-based gestures see a realistic speed.
 * Coordinates are relative to the top-level page (Vitest renders tests in an
 * iframe, so add the iframe offset when starting from an element's rect).
 * A drag still running `DRAG_SLOW_MS` past its `durationMs` logs the step the browser
 * has not answered yet and how long each step before it took, so a test that then hits
 * its time limit says where the drag stalled; if the drag finishes after all, it logs
 * every step's time. Those lines print only with `OURO_TOUCH_TRACE=1`, as information; without
 * it a slow drag prints nothing. A drag that finishes in time logs nothing, and a slow one is not refused.
 * @claim "logs the step the browser" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::with OURO_TOUCH_TRACE set, a mouse drag the browser stops answering logs the move it is stuck on and each earlier move's time as information, and is not refused)
 * @claim "Those lines print only with" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /process\.env\.OURO_TOUCH_TRACE === "1"\) console\.info\(message\)/)
 * @claim "without it a slow drag prints nothing" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::without OURO_TOUCH_TRACE, a mouse drag the browser stops answering prints nothing, and is not refused) verify:testExists(scripts/touch-kit-frames.test.mjs::without OURO_TOUCH_TRACE, a slow mouse drag that finishes prints nothing)
 * @claim "if the drag finishes after all" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::with OURO_TOUCH_TRACE set, a slow mouse drag that finishes logs where it waited and every step's time as information once it ends)
 * @claim "A drag that finishes in time logs nothing" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a mouse drag that finishes in time logs nothing, even with OURO_TOUCH_TRACE set)
 */
export const drag: BrowserCommand<[DragOptions]> = async (ctx, { from, to, steps, durationMs, hold }) => {
  const { page } = ctx;
  const pause = steps > 0 ? durationMs / steps : 0;
  const slow = durationMs + DRAG_SLOW_MS;
  const start = performance.now();
  const times: string[] = [];
  const since = (mark: number) => Math.round(performance.now() - mark);
  const about = () => `a ${durationMs}ms drag of ${steps} moves (logged at ${slow}ms)`;
  const timesText = () => times.join(", ") || "none";
  let waiting = "";
  let begun = start;
  let logged = false;
  const cancel = after({ kit: kitNow() + slow, real: start + slow }, () => {
    logged = true;
    dragTrace(`drag: still waiting on ${waiting} after ${since(begun)}ms, ${since(start)}ms into ${about()}. Each step before it, pauses between moves left out: ${timesText()}.`);
  });
  const timed = async (name: string, run: () => Promise<unknown>) => {
    waiting = name;
    begun = performance.now();
    await run();
    times.push(`${name} ${since(begun)}ms`);
  };
  try {
    await timed("the move to the start", () => page.mouse.move(from[0], from[1]));
    await timed("the press", () => page.mouse.down());
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      await timed(`move ${step}`, () => page.mouse.move(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t));
      if (pause > 0) {
        waiting = `the pause after move ${step}`;
        begun = performance.now();
        await page.waitForTimeout(pause);
      }
    }
    if (!hold) await timed("the release", () => page.mouse.up());
  } finally {
    cancel();
  }
  if (logged) dragTrace(`drag: finished after ${since(start)}ms, in ${about()}. Each step, pauses between moves left out: ${timesText()}.`);
};

export interface FlickOptions {
  /** Viewport coordinates of the pointer-down point. */
  from: [number, number];
  /** Viewport coordinates of the pointer-up point. */
  to: [number, number];
  /** Number of intermediate mouse moves. */
  steps: number;
  /** Time from press to release, as the page's event timestamps report it, in milliseconds. */
  durationMs: number;
}

/** One CDP session per page, reused across flicks. */
const cdpSessions = new WeakMap<object, CDPSession>();

/**
 * A mouse gesture with exact timing, for velocity tests (Chromium only). It
 * dispatches through CDP `Input.dispatchMouseEvent` with explicit timestamps,
 * so `event.timeStamp` in the page spans exactly `durationMs`, however busy the
 * machine is. `drag` instead spends a round trip and a wait per step, so a quick
 * flick takes longer in the page than asked, and longer still on a loaded CI runner,
 * which a velocity check then reads as a slow drag. Use `drag` for slow drags.
 */
export const flick: BrowserCommand<[FlickOptions]> = async (ctx, { from, to, steps, durationMs }) => {
  const { page } = ctx;
  if (ctx.provider.name !== "playwright" || page.context().browser()?.browserType().name() !== "chromium") {
    throw new Error("flick: CDP input is Chromium only; use drag elsewhere");
  }
  let session = cdpSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    cdpSessions.set(page, session);
  }
  const start = Date.now() / 1000;
  const send = (type: "mouseMoved" | "mousePressed" | "mouseReleased", [x, y]: [number, number], atMs: number, buttons: number) =>
    session.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1, timestamp: start + atMs / 1000 });
  await send("mouseMoved", from, 0, 0);
  await send("mousePressed", from, 0, 1);
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    const point: [number, number] = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    await send("mouseMoved", point, durationMs * t, 1);
  }
  await send("mouseReleased", to, durationMs, 0);
};

/** How long a touch command waits for the page to handle an event before it throws. */
const TOUCH_HANDLED_TIMEOUT_MS = 5000;

/**
 * A touch command's ceiling in real time: its limits count only the kit's own time (`kitNow`),
 * which leaves out Node's stalls, but never past this from the command's start, so a refusal
 * comes before Vitest's 15-second test timeout in browser mode and a command does not go on into
 * the next test.
 * @claim "A touch command's ceiling in real" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touch the page never handles is refused within the command's ceiling in real time, however long Node is starved) verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a frame that never answers is refused at the command's ceiling in real time, however long Node is starved)
 * @claim "A touch command's ceiling in real" https://vitest.dev/config/testtimeout verify:urlOk(https://vitest.dev/config/testtimeout)
 */
const TOUCH_CEILING_MS = 2 * TOUCH_HANDLED_TIMEOUT_MS;

/**
 * Runs in every frame of the page, as source text because an app's config for this file may
 * lack DOM types. It keeps `__ouroTouch` on the frame's window while a gesture is under way:
 * passive listeners that record the touch events the frame handles, and at most one expected
 * event. The listeners capture on `window` and, from touchstart on, also sit on the touch's
 * target, because a touch's later events go to that target even after it has left the
 * document, where they no longer reach `window`. A settle from an earlier command, which arrives
 * late, leaves the event that a later command expects in place.
 * @claim "A settle from an earlier command" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a lift's late tidying of a frame never clears the watch the next gesture armed there)
 * @claim "Runs in every frame of the" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::on a page zoomed and panned by touch, the kit waits for the frame where the touch lands)
 * @claim "The listeners capture on `window` and" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::on a page zoomed and panned by touch, the kit waits for the frame where the touch lands)
 */
const TOUCH_WATCH = `(action, expected) => {
  const view = window;
  let state = view.__ouroTouch;
  if (action === "inspect") return { href: view.location.href, readyState: view.document.readyState, watching: Boolean(state && state.document === view.document) };
  // A frame that navigated keeps its window but loses the listeners: watch its new document afresh.
  if (state && state.document !== view.document) {
    state.remove();
    state = undefined;
  }
  if (!state) {
    if (action !== "expect") return { seen: false, active: false, moved: false, saw: [] };
    const types = ["touchstart", "touchmove", "touchend", "touchcancel"];
    const options = { capture: true, passive: true };
    state = view.__ouroTouch = { document: view.document, saw: [], handled: new WeakSet(), targets: new Set(), expected: null, seen: false, resolve: null, moved: false, active: false };
    // Where this frame's top left is in the top-level page's visual viewport, in CSS pixels, or null if a parent is cross-origin.
    const origin = () => {
      let x = 0, y = 0;
      try {
        let frame = view;
        for (; frame !== frame.parent; frame = frame.parent) {
          const box = frame.frameElement.getBoundingClientRect();
          x += box.left + frame.frameElement.clientLeft;
          y += box.top + frame.frameElement.clientTop;
        }
        // CDP names a point in the visual viewport, which a pinch-zoomed page can pan across the layout viewport.
        const visual = frame.visualViewport;
        return visual ? { x: x - visual.offsetLeft, y: y - visual.offsetTop } : { x, y };
      } catch {
        return null;
      }
    };
    state.listener = (event) => {
      if (state.handled.has(event)) return;
      state.handled.add(event);
      const at = origin();
      // Each changed touch as the point CDP names for it, also on a zoomed page.
      const points = [...event.changedTouches].map((touch) => (at ? [touch.clientX + at.x, touch.clientY + at.y] : null));
      state.saw.push(event.type + points.map((point) => (point ? "(" + Math.round(point[0]) + ", " + Math.round(point[1]) + ")" : "(?)")).join(""));
      if (event.type === "touchstart") {
        state.active = true;
        state.moved = false;
      }
      if (event.type === "touchend" || event.type === "touchcancel") state.active = false;
      if (event.type === "touchmove") state.moved = true;
      if (event.type === "touchstart" && !state.targets.has(event.target)) {
        state.targets.add(event.target);
        for (const type of types.slice(1)) event.target.addEventListener(type, state.listener, { passive: true });
      }
      const want = state.expected;
      if (!want) return;
      if ((event.type === "touchcancel" ? "touchend" : event.type) !== want.type) return;
      if (!points.some((point) => !point || (Math.abs(point[0] - want.x) <= 1 && Math.abs(point[1] - want.y) <= 1))) return;
      state.expected = null;
      state.seen = true;
      if (state.resolve) state.resolve();
    };
    state.remove = () => {
      for (const type of types) view.removeEventListener(type, state.listener, options);
      for (const target of state.targets) for (const type of types.slice(1)) target.removeEventListener(type, state.listener, { passive: true });
      delete view.__ouroTouch;
    };
    for (const type of types) view.addEventListener(type, state.listener, options);
  }
  if (action === "expect") {
    state.expected = expected;
    state.seq = expected.seq;
    state.seen = false;
    state.saw = [];
    return { children: view.length };
  }
  if (action === "wait") {
    const result = () => ({ seen: state.seen, active: state.active, moved: state.moved, saw: state.saw });
    // A touchmove within touch slop before the gesture's first one in this frame is not on its way: see sendTouch.
    if (state.seen || !state.expected || (state.expected.type === "touchmove" && state.expected.slop && !state.moved)) return result();
    return new Promise((resolve) => {
      const timer = setTimeout(() => state.resolve(), ${TOUCH_HANDLED_TIMEOUT_MS});
      state.resolve = () => {
        clearTimeout(timer);
        state.resolve = null;
        resolve(result());
      };
    });
  }
  // "settle": stop waiting in this frame, and stop watching once the finger is up. A settle from an
  // earlier command than the watch armed here is late: that watch is a later command's, so it stays.
  if (state.seq !== undefined && expected.seq !== undefined && expected.seq < state.seq) return null;
  state.expected = null;
  if (state.resolve) state.resolve();
  if (expected.type === "touchend") state.remove();
  return null;
}`;

interface TouchPoint {
  type: "touchStart" | "touchMove" | "touchEnd";
  x: number;
  y: number;
  /** True when a touchMove stays within Chromium's touch-slop distance of its touchStart. */
  slop?: boolean;
}
interface TouchSeen {
  /** The frame handled the expected event. */
  seen: boolean;
  /** This document has handled the gesture's touchstart but not its end. */
  active: boolean;
  /** The frame has handled a touchmove in this gesture. */
  moved: boolean;
  /** The touch events the frame handled while it waited. */
  saw: string[];
}

type TouchWatchAction = "expect" | "wait" | "settle" | "inspect";
/**
 * The frame at a touch's point: watched (armed for this touch) or not, "frame" when the point is on
 * a frame in another process, which the hit test stops at (`url` is the address it was given, and
 * `frameId` Chromium's id for the frame), or "unknown" when the kit can't place the point in a frame.
 */
interface FrameAt {
  watched: boolean | "unknown" | "frame";
  /** Chromium had not answered by the time limit. */
  unanswered?: boolean;
  /** The frame there navigated while Chromium was being asked, so the answer is about a document that is gone. */
  stale?: boolean;
  where: string;
  url?: string;
  frameId?: string | undefined;
  /** Chromium's id for the frame's element, when the point is on a frame in another process. */
  node?: number;
}
/** What Chromium says of a node or a world whose document was replaced after the hit test found it. */
const STALE_NODE = /Cannot find context with specified id|Node with given id does not belong to the document|No node with given id found|No node found for given backend id/;
/** One frame's answer to a `TOUCH_WATCH` call, or why the call failed. */
interface FrameAnswer<T> {
  frame: Frame;
  url: string;
  action: TouchWatchAction;
  value?: T;
  error?: string;
}
interface FrameState {
  href: string;
  readyState: string;
  watching: boolean;
}

/** How often the kit's clock looks at Node's event loop, and how late a look must be to count as a stall, in ms. */
const STALL_TICK_MS = 10;
const STALL_MS = 50;
const stalls = { holders: 0, ticker: undefined as ReturnType<typeof setInterval> | undefined, last: 0, lost: 0 };

/**
 * The machine's monotonic clock, in ms, for telling stalls: a test that mocks `performance.now()`
 * and moves it on by hand has not held Node up.
 */
const machineNow = () => Number(hrtime.bigint()) / 1e6;

/** The time Node's event loop has been held up while a touch command ran, in ms, a stall still under way included. */
function stalledFor(): number {
  if (!stalls.ticker) return stalls.lost;
  const late = machineNow() - stalls.last - STALL_TICK_MS;
  return stalls.lost + (late > STALL_MS ? late : 0);
}

/**
 * The kit's clock: `performance.now()` less the time Node's event loop was held up while a touch
 * command ran. Other work in the same process, as Vitest's own for other test files, can hold it
 * up for seconds; the browser goes on meanwhile, and its answers wait in the socket. The kit's
 * limits are for the browser, so they count only the time the kit could run.
 * @claim "The kit's limits are for the browser" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a busy frame in another process waits out Node's own stalls, which do not count against the time limit) verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a frame that never answers is still refused once the kit has waited the time limit, Node's stalls left out, and the refusal says what it waited on)
 */
function kitNow(): number {
  return performance.now() - stalledFor();
}

/** Counts Node's stalls until the returned function is called; commands that overlap share one count. */
function countStalls(): () => void {
  if (stalls.holders++ === 0) {
    stalls.last = machineNow();
    stalls.ticker = setInterval(() => {
      const now = machineNow();
      const late = now - stalls.last - STALL_TICK_MS;
      if (late > STALL_MS) stalls.lost += late;
      stalls.last = now;
    }, STALL_TICK_MS);
    stalls.ticker.unref?.();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--stalls.holders > 0) return;
    stalls.lost = stalledFor();
    clearInterval(stalls.ticker);
    stalls.ticker = undefined;
  };
}

/**
 * A time limit: `kit`, when it ends on the kit's clock (`kitNow`), and `real`, its ceiling on
 * `performance.now()`, so Node's stalls can stretch it only so far. `onCeiling` runs when the
 * ceiling ends it first.
 */
interface Limit {
  kit: number;
  real: number;
  onCeiling?: () => void;
}

/** How far Node's stalls may stretch a time limit in real time: to twice its length. */
const CEILING_FACTOR = 2;

/** A limit `ms` long on the kit's clock, with a ceiling of twice that in real time. */
const limitOf = (ms: number): Limit => ({ kit: kitNow() + ms, real: performance.now() + CEILING_FACTOR * ms });

/**
 * Runs `run` once `limit` (a `Limit`, or `ms` from now) has passed, and returns a function that
 * cancels it. A Node timer counts whole milliseconds of the event loop's cached time, so it can
 * fire before its delay on a precise clock, and after a stall it fires before the answers that
 * came in meanwhile are read; this one sets another timer for whatever is left.
 */
function after(limit: number | Limit, run: () => void): () => void {
  const end = typeof limit === "number" ? limitOf(limit) : limit;
  const left = () => Math.min(end.kit - kitNow(), end.real - performance.now());
  let timer: ReturnType<typeof setTimeout>;
  const check = () => {
    const now = left();
    if (now > 0) timer = setTimeout(check, Math.ceil(now));
    else {
      if (end.kit - kitNow() > 0) end.onCeiling?.();
      run();
    }
  };
  timer = setTimeout(check, Math.max(0, Math.ceil(left())));
  return () => clearTimeout(timer);
}

/** Rejects with `message` once `limit` (a `Limit`, or `ms` from now) has passed, and stops its timer once `promise` settles. */
function within<T>(promise: Promise<T>, limit: number | Limit, message: string): Promise<T> {
  let cancel = () => {};
  const expired = new Promise<never>((_, reject) => (cancel = after(limit, () => reject(new Error(message)))));
  return Promise.race([promise, expired]).finally(() => cancel());
}

/**
 * Each command's expectation is numbered when its first watch starts, in order, so that TOUCH_WATCH
 * can tell a settle from an earlier command, one that is late, from the watch a later command armed.
 * @claim "Each command's expectation is numbered" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a lift's late tidying of a frame never clears the watch the next gesture armed there)
 */
let watchSeq = 0;
const watchSeqs = new WeakMap<TouchPoint, number>();
function seqOf(point: TouchPoint): number {
  let seq = watchSeqs.get(point);
  if (seq === undefined) {
    seq = ++watchSeq;
    watchSeqs.set(point, seq);
  }
  return seq;
}

/**
 * Calls `TOUCH_WATCH` in one frame. A failed call is kept, with its reason, and so is a call
 * still unanswered after `limit` (`ms`, or a command's `Limit`, so the call ends by the command's
 * ceiling): Playwright waits for a frame's document before it evaluates there, and a frame whose
 * document never arrives never answers.
 * @claim "A failed call is kept, with" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touch into an iframe that never loads does not hang)
 */
function callWatch<T>(frame: Frame, action: TouchWatchAction, point: TouchPoint, limit: number | Limit): Promise<FrameAnswer<T>> {
  const call = `(${TOUCH_WATCH})(${JSON.stringify(action)}, ${JSON.stringify({ ...point, type: point.type.toLowerCase(), seq: seqOf(point) })})`;
  const url = () => frame.url() || "a frame with no URL yet";
  const ms = typeof limit === "number" ? limit : limit.kit - kitNow();
  return within(frame.evaluate<T>(call), limit, `did not answer within ${Math.round(ms)}ms`).then(
    (value) => ({ frame, url: url(), action, value }),
    (error: unknown) => ({ frame, url: url(), action, error: (error instanceof Error ? error.message : String(error)).split("\n")[0]! }),
  );
}

/**
 * Calls `TOUCH_WATCH` in each of `frames`, by default every frame of the page Playwright lists.
 *
 * @claim "Calls `TOUCH_WATCH` in each of `frames`" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::on a page zoomed and panned by touch, the kit waits for the frame where the touch lands)
 */
function watchTouch<T>(page: Page, action: TouchWatchAction, point: TouchPoint, ms: number, frames: Frame[] = page.frames()): Promise<FrameAnswer<T>>[] {
  return frames.map((frame) => callWatch<T>(frame, action, point, ms));
}

/**
 * How long a "settle" or "inspect" call may take, so tidying up never holds up a command.
 *
 * @claim "call may take, so tidying up never holds" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touch into an iframe that never loads does not hang)
 * @claim "call may take, so tidying up never holds" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_TIDY_MS\s=\s1000;/)
 */
const TOUCH_TIDY_MS = 1000;

/**
 * Whether the frame that receives a touch at (x, y) is watched for `expected`, asked of Chromium
 * directly: a watcher left from an earlier event, whose tidying has not run yet, does not count.
 * `DOM.getNodeForLocation` hit-tests the way input does, through every frame and every shadow
 * root, open or closed, and past `pointer-events: none`, so it finds the frame a touch there
 * goes to, even one Playwright does not list yet. It takes a point in the top-level document,
 * and a touch a point in the visual viewport, so where that viewport is in the page is added: the
 * top-level page's scroll, and the pan of a pinch-zoomed page. "unknown" means
 * the hit test gave the kit nothing to place: Chromium found nothing there, as for a point
 * outside the viewport, or the node there lacks a window.
 * @claim "`DOM.getNodeForLocation` hit-tests the way input does" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::the kit waits for the frame under a pointer-events: none overlay, where the touch lands)
 * @claim "`DOM.getNodeForLocation` hit-tests the way input does" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::the kit does not wait for a pointer-events: none iframe, which the touch passes through)
 * @claim "`DOM.getNodeForLocation` hit-tests the way input does" https://chromedevtools.github.io/devtools-protocol/tot/DOM/#method-getNodeForLocation verify:urlOk(https://chromedevtools.github.io/devtools-protocol/tot/DOM/#method-getNodeForLocation)
 */
async function frameAtPoint(session: CDPSession, { x, y }: { x: number; y: number }, expected: TouchPoint, trace?: TouchTrace): Promise<FrameAt> {
  // How long each of Chromium's answers took, for a slow touch's log.
  let last = Date.now();
  const took: string[] = [];
  const lap = (step: string) => {
    took.push(`${step} ${Date.now() - last}ms`);
    last = Date.now();
  };
  try {
    const { cssVisualViewport } = await session.send("Page.getLayoutMetrics");
    lap("layout");
    const { backendNodeId } = await session.send("DOM.getNodeForLocation", {
      x: Math.round(x + cssVisualViewport.pageX),
      y: Math.round(y + cssVisualViewport.pageY),
      // Hit-test as input does: an element with `pointer-events: none` is not the target.
      ignorePointerEventsNone: false,
    });
    lap("hit test");
    const { object } = await session.send("DOM.resolveNode", { backendNodeId });
    lap("node");
    try {
      const { result } = await session.send("Runtime.callFunctionOn", {
        objectId: object.objectId!,
        returnByValue: true,
        arguments: [{ value: { type: expected.type.toLowerCase(), x: expected.x, y: expected.y } }],
        // Runs in the node's frame, in the same world as TOUCH_WATCH.
        functionDeclaration: `function (want) {
          // The hit can be a ::before or ::after box, whose element is \`element\`.
          const node = this.nodeType ? this : this.element;
          // A frame in another process: the hit test stops at its element, whose document this side can't reach.
          if (node && (node.localName === "iframe" || node.localName === "frame")) {
            let inside = null;
            try {
              inside = node.contentDocument;
            } catch {}
            if (!inside) {
              const url = node.hasAttribute("srcdoc") ? "about:srcdoc" : node.src || "about:blank";
              return { watched: "frame", where: "a frame in another process, at " + url, url };
            }
          }
          const document = node ? node.ownerDocument || node : null;
          const view = document && document.defaultView;
          const state = view && view.__ouroTouch;
          let where = view ? view.location.href : "a node with no window (" + String(this) + ")";
          try {
            const source = view.frameElement && view.frameElement.getAttribute("src");
            if (source) where += ", in an iframe whose src is " + source;
          } catch {}
          // A hit the kit can't place in a frame is "unknown": the kit then waits for every frame Playwright lists.
          const armed = Boolean(state && state.document === document && state.expected && state.expected.type === want.type && state.expected.x === want.x && state.expected.y === want.y);
          return { watched: view ? armed : "unknown", where };
        }`,
      });
      lap("watcher");
      const at = result.value as FrameAt;
      if (at.watched === "frame") {
        at.frameId = (await session.send("DOM.describeNode", { backendNodeId })).node.frameId;
        at.node = backendNodeId;
      }
      lap("frame id");
      return at;
    } finally {
      // Nothing waits on Chromium letting go of the node: under load each answer can take a second.
      void session.send("Runtime.releaseObject", { objectId: object.objectId! }).catch(() => {});
    }
  } catch (error) {
    lap("failed");
    const where = (error instanceof Error ? error.message : String(error)).split("\n")[0]!;
    return STALE_NODE.test(where) ? { watched: false, stale: true, where: `navigating (${where})` } : { watched: "unknown", where };
  } finally {
    if (trace) traceStep(trace, `asked Chromium: ${took.join(", ")}`);
  }
}

/** Waits for a frame to draw, as page code: the kit itself is type-checked without the DOM's types. */
const TWO_FRAMES = "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))";

/** Cached: a frame's own session, when it runs in another process, with Chromium's id for the frame. */
const frameSessions = new WeakMap<Frame, Promise<{ session: CDPSession; id: string } | undefined>>();

/**
 * A session of `frame`'s own, with Chromium's id for it, when it runs in another process.
 * Playwright can list such a frame under an address other than its element's, or under none, as
 * for a sandboxed `srcdoc` frame, so the kit finds the frame at a touch's point by this id. A frame
 * in its parent's process has no session of its own and resolves undefined: the hit test reaches
 * its document directly. That answer is not kept, since such a frame can move to a process of its own.
 * @claim "Playwright can list such a frame" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a frame in another process is found by Chromium's id for it, whatever address Playwright lists it with) verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart on a frame in another process that Playwright lists late waits for that frame's watcher, then reaches it)
 * @claim "A frame in its parent's process" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart on a frame in another process that Playwright lists late waits for that frame's watcher, then reaches it)
 * @claim "That answer is not kept" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a frame with no session of its own when first asked is found once Playwright has one for it)
 */
function frameSession(page: Page, frame: Frame): Promise<{ session: CDPSession; id: string } | undefined> {
  let found = frameSessions.get(frame);
  if (!found) {
    found = page
      .context()
      .newCDPSession(frame)
      .then(async (session) => ({ session, id: (await session.send("Page.getFrameTree")).frameTree.frame.id }))
      .catch(() => {
        // A frame still in its parent's process can move to its own later: ask again next time.
        frameSessions.delete(frame);
        return undefined;
      });
    frameSessions.set(frame, found);
  }
  return found;
}

/** Whether `frame` is `ancestor` or a frame inside it. */
function isWithin(frame: Frame, ancestor: Frame): boolean {
  for (let at: Frame | null = frame; at; at = at.parentFrame()) if (at === ancestor) return true;
  return false;
}

/** How often the kit asks again whether a touch at a point reaches inside a frame in another process. */
const TOUCH_POLL_MS = 50;

/**
 * Whether Chromium's hit test at `point` reaches a node inside the frame in another process whose
 * element `at` found, asked through that frame's own session: the point in the frame's coordinates,
 * from where its element's content box is on the page.
 */
async function hitsInside(session: CDPSession, inside: CDPSession, at: FrameAt, point: { x: number; y: number }): Promise<boolean> {
  try {
    const { quads } = await session.send("DOM.getContentQuads", { backendNodeId: at.node! });
    const quad = quads[0];
    if (!quad) return false;
    const { cssVisualViewport } = await inside.send("Page.getLayoutMetrics");
    const { backendNodeId } = await inside.send("DOM.getNodeForLocation", {
      x: Math.round(point.x - Math.min(quad[0]!, quad[6]!) + cssVisualViewport.pageX),
      y: Math.round(point.y - Math.min(quad[1]!, quad[3]!) + cssVisualViewport.pageY),
      ignorePointerEventsNone: false,
    });
    return backendNodeId > 0;
  } catch {
    return false;
  }
}

/** A touch command that succeeds but takes longer than this logs what it waited for (`TouchTrace`). */
const TOUCH_SLOW_MS = 1000;

/**
 * What one touch command waited for, logged when it succeeds but is slow: its steps with their
 * times, when each frame's watch answered, and how late Node's event loop ran meanwhile. A refused
 * touch logs nothing; its error says why.
 * @claim "What one touch command waited for" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::with OURO_TOUCH_TRACE set, a touch command that takes longer than a second logs its steps as information, when each frame's watch answered and how late Node ran) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_SLOW_MS\s=\s1000;/)
 * @claim "A refused touch logs nothing" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a refused touch logs no trace: its error says why)
 */
interface TouchTrace {
  start: number;
  /** The command's limit of `ms` on the kit's clock, under its ceiling in real time (`TOUCH_CEILING_MS` from its start). */
  limit: (ms: number) => Limit;
  /** Whether a limit ended at the command's ceiling. */
  ceilingReached: boolean;
  /** `stalledFor()` when the command started. */
  stalled: number;
  steps: string[];
  answered: Map<Frame, number>;
  /** Vitest's Node process, which runs the kit and Playwright: how late its event loop ran callbacks. */
  loop: ReturnType<typeof monitorEventLoopDelay>;
}

const traceStep = (trace: TouchTrace, step: string) => trace.steps.push(`+${Date.now() - trace.start}ms ${step}`);

/** How many of a long trace's first and last steps are kept: a kit that keeps asking Chromium repeats them. */
const TRACE_HEAD = 8;
const TRACE_TAIL = 16;

/** The trace's steps, the middle of a long run of them left out. */
function stepsText(trace: TouchTrace): string {
  const { steps } = trace;
  if (steps.length <= TRACE_HEAD + TRACE_TAIL + 1) return steps.join("; ");
  return [...steps.slice(0, TRACE_HEAD), `… ${steps.length - TRACE_HEAD - TRACE_TAIL} steps left out …`, ...steps.slice(-TRACE_TAIL)].join("; ");
}

/** Prints `trace` as information, not a warning, when the command took longer than TOUCH_SLOW_MS and `OURO_TOUCH_TRACE=1`. Only a command that succeeded prints: a refusal's error says why. */
function logIfSlow(command: string, expected: TouchPoint, trace: TouchTrace, frames: Iterable<Frame>) {
  const took = Date.now() - trace.start;
  trace.loop.disable();
  if (took <= TOUCH_SLOW_MS || process.env.OURO_TOUCH_TRACE !== "1") return;
  const watches = [...frames].map((frame) => {
    const at = trace.answered.get(frame);
    return `${frame.url() || "a frame with no URL yet"} ${at === undefined ? "had not answered" : `answered at +${at}ms`}`;
  });
  console.info(
    `${command}: the ${expected.type} at (${Math.round(expected.x)}, ${Math.round(expected.y)}) took ${took}ms. ` +
      `Steps: ${stepsText(trace)}. Watches: ${watches.join("; ")}. ` +
      `Node's event loop ran up to ${Math.round(trace.loop.max / 1e6)}ms late.`,
  );
}

/** The frame a touch goes to: the one at the touchstart's point, or the one that handled the gesture's touchstart. */
type TouchTarget = { point: { x: number; y: number } } | { frame: Frame };

/**
 * Starts the watch for `expected` in every frame of the page, and resolves once the frame that
 * receives the touch is watched. It never waits for the other frames, so a frame elsewhere that
 * is slow, never loads, or is in another process holds nothing up. On a frame in another process,
 * where Chromium's hit test stops at the frame's element, it waits until Playwright lists that
 * frame, found by Chromium's id for it, then for that frame's own watcher, armed for this touch,
 * until Chromium's hit test at the point reaches inside the frame, asked through the frame's own
 * session, and until the frame has drawn, then the page around it, then the frame again: a touch
 * Chromium sends to such a frame while it is busy is lost, and one sent before the frame takes
 * input goes to the page around it, as does one sent after the page around it embeds the frame
 * afresh and before the frame draws again. A touchstart
 * that a frame outside it still handles throws, naming both: it never passes as handled.
 *
 * Playwright learns of a new frame, and of a frame's new document, from Chromium on its own
 * connection, which can lag the page: a test that adds an iframe, awaits its `load` and
 * touches it can get here before Playwright lists the frame (CI probe run 38385210551). So
 * for a touchstart this asks Chromium which frame is at the point, and checks again each time
 * Playwright lists a frame or a document, or a frame's watch starts, until that frame is
 * watched. It throws after 5 seconds, naming the frame and the steps it took: seconds of the kit's
 * own time (`kitNow`), which leaves out Node's stalls, up to the command's ceiling of 10 seconds
 * in real time (`TOUCH_CEILING_MS`). Later events of a gesture go to the
 * frame its touchstart went to, so for them it waits for that frame's watch only.
 * @claim "So for a touchstart this asks" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touchstart into a frame the kit cannot watch is refused after the time limit, and the next touch works)
 * @claim "Playwright learns of a new frame" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touch into an iframe added just before it is handled)
 * @claim "Starts the watch for `expected` in" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "Playwright learns of a new frame" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "It never waits for the other" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a cross-origin frame that never answers its watch holds up no touch elsewhere)
 * @claim "It never waits for the other" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touch into an iframe that never loads does not hang)
 * @claim "It never waits for the other" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a cross-origin frame that never answers its tidying up holds up no touch elsewhere)
 * @claim "until Chromium's hit test at the" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a frame in another process that is armed and drawn waits until Chromium's hit test there reaches inside it)
 * @claim "A touchstart that a frame outside" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart that Chromium sends to the page around a frame in another process throws, and never passes as handled)
 * @claim "On a frame in another process" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touchstart into a busy cross-origin frame is sent only once that frame's watcher is armed for it)
 * @claim "it waits until Playwright lists that" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart on a frame in another process that Playwright lists late waits for that frame's watcher, then reaches it) verify:testExists(scripts/touch-kit-frames.test.mjs::a frame in another process is found by Chromium's id for it, whatever address Playwright lists it with)
 * @claim "as does one sent after the page" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a frame in another process waits until that frame has drawn after the page around it has)
 * @claim "and one sent before the frame" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touch into a cross-origin iframe added just before it is handled)
 * @claim "It throws after 5 seconds, naming" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touchstart into a frame the kit cannot watch is refused after the time limit, and the next touch works)
 * @claim "It throws after 5 seconds, naming" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 */
async function watchTarget(
  command: string,
  page: Page,
  session: CDPSession,
  expected: TouchPoint,
  target: TouchTarget,
  trace: TouchTrace,
): Promise<{ calls: Map<Frame, Promise<FrameAnswer<null>>>; gone?: string; inside?: Frame }> {
  const deadline = trace.limit(TOUCH_HANDLED_TIMEOUT_MS);
  const calls = new Map<Frame, Promise<FrameAnswer<null>>>();
  let changed = () => {};
  const watch = (frame: Frame) => {
    const call = callWatch<null>(frame, "expect", expected, trace.limit(TOUCH_HANDLED_TIMEOUT_MS));
    calls.set(frame, call);
    trace.answered.delete(frame);
    void call.then(() => {
      trace.answered.set(frame, Date.now() - trace.start);
      changed();
    });
  };
  page.on("frameattached", watch).on("framenavigated", watch).on("framedetached", watch);
  const answered = () => Promise.all([...calls.values()]);
  try {
    for (const frame of page.frames()) watch(frame);
    if ("frame" in target) {
      const answer = await (calls.get(target.frame) ?? callWatch<null>(target.frame, "expect", expected, trace.limit(TOUCH_HANDLED_TIMEOUT_MS)));
      traceStep(trace, `the gesture's frame answered: ${answer.url}`);
      if (answer.error === undefined) return { calls };
      // A lift is sent all the same, so the finger is not left down.
      const gone = `${command}: the watch for the ${expected.type} did not start in ${answer.url}, the frame the gesture's touchstart went to: ${answer.error}.`;
      if (expected.type === "touchEnd") return { calls, gone: `${gone} The touchEnd was sent, but no watcher saw it.` };
      throw new Error(`${gone} The ${expected.type} was not sent.`);
    }
    // Whether the frame at the point is armed but the hit test there does not reach inside it yet, which no change announces.
    let inside: boolean | undefined;
    // Chromium's last answer, kept when a later question is still out at the limit.
    let known: FrameAt | undefined;
    for (;;) {
      // Listen before asking, so a change during the question is not missed.
      const change = new Promise<void>((resolve) => (changed = resolve));
      inside = undefined;
      const asked = await within(frameAtPoint(session, target.point, expected, trace), deadline, "Chromium did not say which frame is there").catch(
        (error: Error): FrameAt => ({ watched: false, where: `unknown (${error.message})`, unanswered: true }),
      );
      const at = asked.unanswered && known ? { ...known, where: `${known.where} (Chromium had not answered the kit's next question there)` } : asked;
      if (!asked.unanswered) known = asked;
      traceStep(trace, `the frame at the point: ${String(at.watched)}, ${at.where}`);
      if (at.watched === true) return { calls };
      if (at.watched === "frame") {
        // The frame is in another process, so only its own watcher can say it is armed: its answer to
        // this touch's watch. Until Playwright lists that frame, wait for a change: other frames, such
        // as the test's own, are already armed, and a touch Chromium sends to a frame before its
        // watcher is armed is lost, not queued.
        const children = [...calls.keys()].filter((frame) => frame.parentFrame() !== null);
        const found = await Promise.all(children.map((frame) => within(frameSession(page, frame), deadline, "").catch(() => undefined)));
        const index = at.frameId === undefined ? -1 : found.findIndex((frame) => frame?.id === at.frameId);
        const there = children[index];
        if (there && (await within(calls.get(there)!, 0, "").then((answer) => answer.error === undefined, () => false))) {
          // Armed is not enough: Chromium sends a touch at a point inside such a frame only once its hit
          // test there reaches the frame's own document, and after the frame has drawn; until then the
          // page around it gets the touch. Ask again shortly until it does, as far as the bound allows.
          // A frame busy running its scripts may not answer its hit test: that probe counts as "not
          // inside", and the next one, a poll later, may answer. No probe outlasts the bound.
          const probe = { ...deadline, kit: Math.min(deadline.kit, kitNow() + TOUCH_TIDY_MS) };
          inside = await within(hitsInside(session, found[index]!.session, at, target.point), probe, "unanswered").catch(() => {
            traceStep(trace, `the frame's hit test did not answer within ${TOUCH_TIDY_MS}ms`);
            return false;
          });
          traceStep(trace, `the hit test ${inside ? "reaches" : "does not reach"} inside the frame`);
          if (inside) {
            // When the page around the frame embeds it afresh, as when the frame's visual properties
            // change, Chromium sends the frame touches only once it has drawn again. So the frame
            // draws, then the page around it, then the frame once more.
            const draw = (frame: Frame | null) => (frame ? within(frame.evaluate(TWO_FRAMES), deadline, "").catch(() => {}) : undefined);
            await draw(there);
            await draw(there.parentFrame());
            await draw(there);
            traceStep(trace, "the frame drew after the page around it");
            return { calls, inside: there };
          }
        }
      }
      if (at.watched === "unknown") {
        // Chromium could not say: wait for every frame Playwright lists, as far as the bound allows.
        await within(answered(), deadline, "expired").catch(() => {});
        traceStep(trace, "waited for every frame's watch");
        return { calls };
      }
      // A frame that navigated during the question may have announced its change before the kit listened for it.
      const soon = inside === false || at.stale ? new Promise<void>((resolve) => setTimeout(resolve, TOUCH_POLL_MS)) : change;
      const expired = await within(Promise.race([change, soon]), deadline, "expired").then(
        () => false,
        () => true,
      );
      if (expired) {
        const failed = await Promise.all(
          [...calls].map(([frame, call]) =>
            within(call, 0, "").then(
              (answer) => (answer.error === undefined ? undefined : `${answer.url}: ${answer.error}`),
              () => `${frame.url() || "a frame with no URL yet"}: has not answered`,
            ),
          ),
        ).then((notes) => notes.filter((note) => note !== undefined));
        throw new Error(
          `${command}: the frame at (${Math.round(target.point.x)}, ${Math.round(target.point.y)}) was not ready for the ${expected.type} within ${TOUCH_HANDLED_TIMEOUT_MS}ms, so it was not sent. ` +
            (inside === false
              ? `The frame there is ${at.where}: its watcher is armed, but Chromium's hit test at that point does not reach inside it yet`
              : `The frame there is ${at.where}, and it has no watcher`) +
            (at.watched === "frame" ? `. Playwright lists ${[...calls.keys()].map((frame) => frame.url() || "a frame with no URL yet").join(", ")}` : "") +
            (failed.length > 0 ? `. Frames whose watch did not start: ${failed.join("; ")}.` : "."),
        );
      }
    }
  } catch (error) {
    // Leave no watcher behind in a frame whose watch did start.
    for (const frame of calls.keys()) void callWatch(frame, "settle", expected, TOUCH_TIDY_MS);
    throw error;
  } finally {
    page.off("frameattached", watch).off("framenavigated", watch).off("framedetached", watch);
  }
}

/**
 * Sends touch input and resolves once the page has handled the `expected` event, the last
 * one sent, with the frame that handled it. CDP resolves a touch event when Chromium's renderer
 * has queued it for the page.
 * For an event the page can cancel, that is after the page has handled it. Once a swipe
 * scrolls, the page can't cancel the rest of it, and CDP resolves first
 * (`MainThreadEventQueue::HandleEvent` in Chromium's main_thread_event_queue.cc runs the reply
 * right after `QueueEvent`). The page then handles a touchend up to a frame later and a
 * touchmove up to 200ms later: at the start of each frame `DispatchRafAlignedInput` dispatches
 * what is queued, except a touchmove that is alone in the queue less than 200ms after the
 * last one (`kAsyncTouchMoveInterval`).
 *
 * So this watches for the event itself in the frames of the page, matched by the point it was
 * sent to, and throws if the page does not handle it. One event is never on its way: a
 * touchmove that stays within Chromium's slop distance of the touchstart, which Chromium
 * keeps from the page. The page can still cancel such a move, so CDP has already waited for
 * it; it is told apart as a touchmove sent before the page has handled any in this gesture.
 *
 * Each wait is bounded: up to 5 seconds for the frame's watch (`watchTarget`), then up to 5
 * for the page to handle the event, both on the kit's own clock (`kitNow`), and never past 10
 * seconds of real time from the command's start (`TOUCH_CEILING_MS`). Reading the frames for its
 * error and tidying them up take at most 2 seconds more, so a command throws within 12 seconds.
 * @claim "The page then handles a touchend" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::touchStep resolves once the page has handled its event, also a move during a scroll)
 * @claim "One event is never on its" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::touchStep resolves once the page has handled its event, also a move during a scroll)
 * @claim "Each wait is bounded: up to" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::touchStep resolves once the page has handled its event, also a move during a scroll)
 * @claim "One event is never on its" https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc verify:urlOk(https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc)
 * @claim "The page then handles a touchend" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "Each wait is bounded: up to" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a missing touch event remains bounded while the page clock is frozen)
 * @claim "Reading the frames for its error" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touch the page never handles is refused within the command's ceiling in real time, however long Node is starved) verify:testExists(scripts/touch-kit-frames.test.mjs::a touch into a frame that turns busy once it is sent is refused within the command's ceiling in real time, its wait for the frame included, however long Node is starved) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_CEILING_MS\s=\s2\s\*\sTOUCH_HANDLED_TIMEOUT_MS;/)
 */
async function sendTouch(
  command: string,
  page: Page,
  session: CDPSession,
  expected: TouchPoint,
  target: TouchTarget,
  send: () => Promise<unknown>,
): Promise<Frame | undefined> {
  const none: TouchSeen = { seen: false, active: false, moved: false, saw: [] };
  const stopCounting = countStalls();
  const ceiling = performance.now() + TOUCH_CEILING_MS;
  const trace: TouchTrace = {
    start: Date.now(),
    limit: (ms) => ({ kit: kitNow() + ms, real: ceiling, onCeiling: () => (trace.ceilingReached = true) }),
    ceilingReached: false,
    stalled: stalledFor(),
    steps: [],
    answered: new Map(),
    loop: monitorEventLoopDelay({ resolution: 10 }),
  };
  trace.loop.enable();
  try {
    const handler = await sendTraced(command, page, session, expected, target, send, none, trace);
    logIfSlow(command, expected, trace, page.frames());
    return handler;
  } catch (error) {
    // A refusal says what the kit was waiting on, and since when, and how long Node was held up.
    if (error instanceof Error && error.message.startsWith(`${command}:`)) {
      const held = stalledFor() - trace.stalled;
      if (held >= STALL_MS)
        error.message +=
          ` Node's event loop was held up for ${Math.round(held)}ms meanwhile, which the kit's limits leave out` +
          (trace.ceilingReached ? `, up to their ceiling of ${TOUCH_CEILING_MS}ms in all, which this command reached.` : ".");
      error.message += ` Steps: ${stepsText(trace)}.`;
    }
    throw error;
  } finally {
    stopCounting();
    trace.loop.disable();
  }
}

async function sendTraced(
  command: string,
  page: Page,
  session: CDPSession,
  expected: TouchPoint,
  target: TouchTarget,
  send: () => Promise<unknown>,
  none: TouchSeen,
  trace: TouchTrace,
): Promise<Frame | undefined> {
  const { calls, gone, inside } = await watchTarget(command, page, session, expected, target, trace);
  traceStep(trace, "watched");
  const now = <T>(call: Promise<T>) => within(call, 0, "").catch(() => undefined);
  // Tidies every frame whose watch started; a frame whose call is still out is tidied when it answers, without waiting.
  // Once a frame has handled the event, only its tidying is waited for: a busy frame elsewhere, as a
  // cross-origin page still running its scripts, would hold the command up to TOUCH_TIDY_MS. A tidying
  // that a frame answers late, after a later command has armed it, does nothing: TOUCH_WATCH ignores a
  // settle older than the watch it would clear, and the next touchstart waits for a watcher armed for
  // itself (frameAtPoint). The frame that handled a touchstart or touchmove has nothing to tidy: seeing
  // the event ended its wait and cleared what it expected (TOUCH_WATCH), so it is not asked, which saves
  // a round trip into the page on each step of a gesture. A lift is tidied and waited for: it ends the
  // frame's watch.
  const tidy = async (handled?: Frame) => {
    const answered = (await Promise.all([...calls.values()].map(now))).flatMap((answer) => (answer && answer.error === undefined ? [answer.frame] : []));
    for (const [frame, call] of calls) if (!answered.includes(frame)) void call.then(() => callWatch(frame, "settle", expected, TOUCH_TIDY_MS));
    const done = handled && expected.type !== "touchEnd" ? handled : undefined;
    const tidied = answered.filter((frame) => frame !== done);
    const settled = watchTouch(page, "settle", expected, TOUCH_TIDY_MS, tidied);
    const waited = handled ? tidied.filter((frame) => frame === handled) : tidied;
    await Promise.all(handled ? settled.filter((_, index) => tidied[index] === handled) : settled);
    traceStep(trace, `tidied, waiting for ${waited.map((frame) => frame.url() || "a frame with no URL yet").join(", ") || "no frame"}`);
  };
  let waits: Promise<FrameAnswer<TouchSeen> | undefined>[];
  let handler: Frame | undefined;
  let watchdog = () => {};
  try {
    await acknowledged(command, expected, send, trace.limit(TOUCH_HANDLED_TIMEOUT_MS));
    traceStep(trace, "sent");
    if (gone) throw new Error(gone);
    // Each frame waits once its watch has started, and stops after the bound on its own; a frame that
    // never answers is let go a little later, and by the command's ceiling in real time at the latest.
    waits = [...calls].map(([frame, call]) =>
      call.then((answer) => (answer.error === undefined ? callWatch<TouchSeen>(frame, "wait", expected, trace.limit(TOUCH_HANDLED_TIMEOUT_MS + TOUCH_TIDY_MS)) : undefined)),
    );
    // Page timers may be frozen by a test; keep the acknowledgement deadline on the provider.
    const deadline = new Promise<undefined>((resolve) => {
      watchdog = after(trace.limit(TOUCH_HANDLED_TIMEOUT_MS), () => resolve(undefined));
    });
    // The first frame to see it ends the wait in the others.
    const firstSeen = waits.map((wait) => wait.then((answer) => (answer?.value?.seen ? answer.frame : new Promise<never>(() => {}))));
    handler = await Promise.race([Promise.all(waits).then(() => undefined), deadline, ...firstSeen]);
    traceStep(trace, `handled by ${handler ? handler.url() || "a frame with no URL yet" : "no frame"}`);
  } catch (error) {
    await tidy();
    throw error;
  } finally {
    watchdog();
  }
  // Capture failure-time diagnostics, then settle frozen waits before collecting their observations.
  const states = handler ? Promise.resolve([]) : Promise.all(watchTouch<FrameState>(page, "inspect", expected, TOUCH_TIDY_MS));
  await tidy(handler);
  // A touch aimed inside a frame in another process that a frame outside it handled went astray:
  // Chromium sent it to the page around that frame. Never let it pass as handled.
  if (handler && inside && !isWithin(handler, inside)) {
    throw new Error(
      `${command}: Chromium sent the ${expected.type} at (${Math.round(expected.x)}, ${Math.round(expected.y)}) to ${handler.url() || "a frame with no URL yet"}, ` +
        `not to the frame in another process there (${inside.url() || "a frame with no URL yet"}), though that frame's watcher was armed, its hit test there reached inside it and it had drawn after the page around it. ` +
        `The frame never saw the touch; the finger is lifted before the next gesture.`,
    );
  }
  if (handler) return handler;
  const answers = (await Promise.all(waits)).filter((answer): answer is FrameAnswer<TouchSeen> => answer !== undefined);
  const results = answers.map((answer) => answer.value ?? none);
  const targetFrame = "frame" in target ? target.frame : undefined;
  const targetObservation = answers.find((answer) => answer.frame === targetFrame && answer.error === undefined)?.value;
  // Slop needs a move within TOUCH_SLOP_PX of touchStart, an active gesture in this document and no contradictory event, not a missing-data fallback.
  if (
    expected.type === "touchMove" &&
    expected.slop === true &&
    !results.some((result) => result.moved) &&
    targetObservation?.active === true &&
    targetObservation.moved === false &&
    targetObservation.saw.length === 0
  ) return undefined;
  const inspected = await states;
  const saw = results.flatMap((result) => result.saw);
  // What was watched: every frame, and every call into one that failed, with its reason.
  const started = await Promise.all([...calls.values()].map(now));
  const failed = [...started, ...answers, ...inspected].flatMap((answer) => (answer?.error !== undefined ? [answer] : []));
  const frames = inspected.map(({ url, value }) => (value ? `${url} (${value.watching ? "watching" : "no watcher"}, ${value.readyState})` : `${url} (not reachable)`));
  throw new Error(
    `${command}: the page did not handle the ${expected.type} at (${Math.round(expected.x)}, ${Math.round(expected.y)}) within ${TOUCH_HANDLED_TIMEOUT_MS}ms. ` +
      `It handled: ${saw.length > 0 ? saw.join(" ") : "no touch events"}. Is the page visible and rendering, and is the point inside it? ` +
      (expected.type === "touchMove" && targetObservation?.active === false ? "The target document did not report an active touchstart. " : "") +
      `Watched ${answers.length} ${answers.length === 1 ? "frame" : "frames"}; at the end: ${frames.join("; ")}. ` +
      `Failed calls: ${failed.length > 0 ? failed.map((answer) => `${answer.action} in ${answer.url}: ${answer.error}`).join("; ") : "none"}.`,
  );
}

export interface TouchDragOptions {
  /** Viewport coordinates where the finger touches down. */
  from: [number, number];
  /** Viewport coordinates where the finger lifts. */
  to: [number, number];
  /** Number of intermediate moves. */
  steps: number;
  /**
   * Time from touch down to lift, as the page's event timestamps report it, in milliseconds.
   * Set it when the gesture's speed matters, as for a swipe over scroll snap points: the
   * browser flings on from the speed at lift. Without it the speed is however fast the test
   * machine sends the moves, which differs from run to run.
   */
  durationMs?: number;
}

/**
 * A one-finger drag with real touch input (Chromium only, through CDP
 * `Input.dispatchTouchEvent`), so the page sees `pointerType: "touch"` pointer events
 * and touch events, as from a phone: a swipe to dismiss. Needs a context with
 * `hasTouch`, as in the `touch` project. Coordinates are relative to the top-level page.
 * It resolves once the page has handled the whole gesture, touchend included.
 * A slow gesture's trace prints as information only when `OURO_TOUCH_TRACE=1` is set in the test run's environment.
 * With `durationMs`, it queues the whole timed path before waiting for protocol replies:
 * delayed acknowledgments must not turn its first small moves into a long press.
 * Use `touchStep` when the finger should actually stay down between commands.
 *
 * Before the touch it waits until the frame at `from` has the kit's watcher, up to 5 seconds,
 * and throws naming that frame if it never does. Then it waits up to 5 seconds for the page to
 * handle the touchend, and throws naming the events the page did handle. Those are seconds of
 * the kit's own time, which leaves out Node's stalls, under a ceiling of 10 seconds of real time
 * for the touch. So it can take up to 12 seconds to throw, tidying included, and two failing
 * touches can outlast Vitest's default 15 second test timeout in browser mode, which then
 * reports the timeout instead of the kit's message.
 * @claim "Before the touch it waits until" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::on a page zoomed and panned by touch, the kit waits for the frame where the touch lands)
 * @claim "So it can take up to" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "Those are seconds of the kit's" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touch the page never handles is refused within the command's ceiling in real time, however long Node is starved) verify:testExists(scripts/touch-kit-frames.test.mjs::a touchstart into a frame that never answers is refused at the command's ceiling in real time, however long Node is starved) verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_CEILING_MS\s=\s2\s\*\sTOUCH_HANDLED_TIMEOUT_MS;/)
 * @claim "Before the touch it waits until" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a touchstart into a frame the kit cannot watch is refused after the time limit, and the next touch works)
 * @claim "So it can take up to" https://vitest.dev/config/testtimeout verify:urlOk(https://vitest.dev/config/testtimeout)
 * @claim "Then it waits up to 5" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a missing touch event remains bounded while the page clock is frozen)
 * @claim "Then it waits up to 5" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 */
export const touchDrag: BrowserCommand<[TouchDragOptions]> = async (ctx, { from, to, steps, durationMs }) => {
  const { page } = ctx;
  if (ctx.provider.name !== "playwright" || page.context().browser()?.browserType().name() !== "chromium") {
    throw new Error("touchDrag: CDP input is Chromium only");
  }
  let session = cdpSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    cdpSessions.set(page, session);
  }
  const start = Date.now() / 1000;
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", [x, y]: [number, number], t: number) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }],
      ...(durationMs === undefined ? {} : { timestamp: start + (durationMs * t) / 1000 }),
    });
  await releaseFinger("touchDrag", page, session);
  // Set once the kit refuses the drag: Chromium may still let go of a held touch later, and the
  // drag then sends nothing more. The finger is kept down (fingersDown) until its touchEnd is
  // sent, so a refused drag's finger is lifted before the next gesture.
  let refused = false;
  const drag = async () => {
    const deliveries: Promise<unknown>[] = [];
    const send = async (type: "touchStart" | "touchMove" | "touchEnd", point: [number, number], t: number) => {
      if (refused) return;
      if (type === "touchEnd") fingersDown.delete(page);
      else fingersDown.set(page, { x: point[0], y: point[1], startX: from[0], startY: from[1], frame: undefined });
      const delivery = touch(type, point, t);
      if (durationMs === undefined) await delivery;
      else deliveries.push(delivery);
    };
    await send("touchStart", from, 0);
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      await send("touchMove", [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t], t);
    }
    await send("touchEnd", to, 1);
    await Promise.all(deliveries);
  };
  try {
    await sendTouch("touchDrag", page, session, { type: "touchEnd", x: to[0], y: to[1] }, { point: { x: from[0], y: from[1] } }, drag);
  } catch (error) {
    refused = true;
    throw error;
  }
};

export interface DoubleTapOptions {
  /** Viewport coordinates of both taps. */
  at: [number, number];
  /**
   * Time from the first tap's lift to the second tap's touch down, as the page's event timestamps
   * report it, in milliseconds. @default 100
   */
  gapMs?: number;
}

/**
 * Two one-finger taps at the same point, in one command, with real touch input (Chromium only,
 * through CDP `Input.dispatchTouchEvent`), so the page sees `pointerType: "touch"` pointer events
 * and touch events, as from a phone: a double-tap to zoom. The events carry the gesture's own
 * timestamps, each tap 50ms down and `gapMs` apart, so a busy test machine can't stretch the gap
 * the page measures past a double-tap's window. Needs a context with `hasTouch`, as in the `touch` project.
 * Coordinates are relative to the top-level page. It resolves once the page has handled the second
 * touchend, and waits and throws as `touchDrag` does.
 *
 * @claim "Two one-finger taps at the same" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::doubleTap taps twice at one point, the gap it is given apart in the page's event timestamps)
 * @claim "The events carry the gesture's own" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::doubleTap taps twice at one point, the gap it is given apart in the page's event timestamps)
 * @claim "The events carry the gesture's own" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::doubleTap keeps its gap in the page's timestamps when the page is busy between the taps)
 */
export const doubleTap: BrowserCommand<[DoubleTapOptions]> = async (ctx, { at, gapMs = 100 }) => {
  const { page } = ctx;
  if (ctx.provider.name !== "playwright" || page.context().browser()?.browserType().name() !== "chromium") {
    throw new Error("doubleTap: CDP input is Chromium only");
  }
  let session = cdpSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    cdpSessions.set(page, session);
  }
  const [x, y] = at;
  const start = Date.now() / 1000;
  const down = 50;
  await releaseFinger("doubleTap", page, session);
  // Each tap is its own touch, queued whole and waited for in the page. Its events carry the
  // timestamps of the gesture, not of their delivery, so however late the second tap arrives, the
  // page measures the gap asked for.
  for (const offset of [0, down + gapMs]) {
    let refused = false;
    const tap = async () => {
      const deliveries: Promise<unknown>[] = [];
      for (const [type, ms] of [["touchStart", offset], ["touchEnd", offset + down]] as const) {
        if (refused) return;
        if (type === "touchEnd") fingersDown.delete(page);
        else fingersDown.set(page, { x, y, startX: x, startY: y, frame: undefined });
        deliveries.push(session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }], timestamp: start + ms / 1000 }));
      }
      await Promise.all(deliveries);
    };
    try {
      await sendTouch("doubleTap", page, session, { type: "touchEnd", x, y }, { point: { x, y } }, tap);
    } catch (error) {
      refused = true;
      throw error;
    }
  }
};

export interface PointerPressOptions {
  /** CSS selector of the element to press, inside the test iframe. Not needed for `up`. */
  selector?: string;
  /**
   * `down` moves to the element's center and presses; `up` releases; `click` moves there,
   * presses and releases in one command, so the release follows the press however loaded the
   * runner is, and, unlike `userEvent.click`, nothing scrolls the element into view first.
   *
   * @claim "presses and releases in one command" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::pointerPress click presses and releases in one command, leaving the page's scroll alone)
   */
  action: "down" | "up" | "click";
  /** The button to press and release; the primary one unless `right`, which opens a context menu, or `middle`. */
  button?: "left" | "right" | "middle";
}

/**
 * Presses or releases the real mouse over an element, so `:active` styles apply.
 * Coordinates come from Playwright, so the iframe offset is already included.
 */
export const pointerPress: BrowserCommand<[PointerPressOptions]> = async (ctx, { selector, action, button = "left" }) => {
  const { page } = ctx;
  if (action === "up") {
    await page.mouse.up({ button });
    return;
  }
  if (!selector) throw new Error(`pointerPress: ${action} needs a selector`);
  const box = await ctx.iframe.locator(selector).boundingBox();
  if (!box) throw new Error(`pointerPress: ${selector} is not visible`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button });
  if (action === "click") await page.mouse.up({ button });
};

/**
 * Moves the real mouse off the test frame, so a test starts with no hover from an earlier one.
 * The browser re-checks hover after layout (WebKit late), and a button under the pointer then
 * fades to its hover colour. The point is outside the viewport, which the test frame fills, so the
 * move leaves the page's own pointer listeners quiet: a point inside it would count as the person's input.
 * The mouse projects call this before each test (testing/pointer-setup.ts), and so does `ouro-touch` (testing/touch-setup.ts).
 * @claim "Moves the real mouse off the test frame, so a test starts with no hover from an earlier one." registry/ouro/components/ouro/button/button.test.tsx verify:testExists(registry/ouro/components/ouro/button/button.test.tsx::the pointer between tests > renders a button under the old pointer without hovering it, under a theme with a hover colour)
 * @claim "The mouse projects call this before each test" registry/ouro/lib/ouro/testing/pointer-setup.ts verify:fileLine(registry/ouro/lib/ouro/testing/pointer-setup.ts, /commands\.parkPointer/)
 * @claim "and so does `ouro-touch`" registry/ouro/lib/ouro/testing/touch-setup.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/touch-setup.touch.test.ts::the next test renders under the old pointer without hovering it)
 * @claim "leaves the page's own pointer listeners quiet" registry/ouro/lib/ouro/use-mounted-open.test.tsx verify:testExists(registry/ouro/lib/ouro/use-mounted-open.test.tsx::useMountedOpen > does not count an overlay open before anything was pressed)
 */
export const parkPointer: BrowserCommand<[]> = async (ctx) => {
  await ctx.page.mouse.move(-1, -1);
};

/**
 * Ends whatever an earlier test left the mouse doing: a button still down, or a native drag. While a drag is open, Chromium
 * drops the moves and clicks Playwright sends, and Playwright still reports each click as done. The mouse projects call this before each test
 * (testing/pointer-setup.ts), and so does `ouro-touch` (testing/touch-setup.ts). It would end a press or drag a test is
 * holding, so a test that only wants the mouse out of the way calls `parkPointer`.
 * When nothing was left, the page gets no press, release, click or drag event; a hover ends, as with `parkPointer`.
 * It cannot stop a test that timed out: a command it left waiting or running, or one its code sends later, may still move the
 * mouse, press, release a button or open a drag in the next test.
 * @claim "Ends whatever an earlier test left the mouse doing: a button still down, or a native drag." registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::resetPointer releases a button left down on a draggable, and no drag opens after it) verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::resetPointer releases the right and middle buttons too, alone or with another) verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::resetPointer ends a drag the mouse still holds, with no drop, so the next presses arrive)
 * @claim "While a drag is open, Chromium drops the moves and clicks Playwright sends" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::resetPointer ends a native drag Playwright does not know of, so the next presses arrive)
 * @claim "The mouse projects call this before each test" registry/ouro/lib/ouro/testing/pointer-setup.ts verify:fileLine(registry/ouro/lib/ouro/testing/pointer-setup.ts, /commands\.resetPointer/) verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::the next test's presses arrive after a drag was left open)
 * @claim "and so does `ouro-touch`" registry/ouro/lib/ouro/testing/touch-setup.ts verify:fileLine(registry/ouro/lib/ouro/testing/touch-setup.ts, /commands\.resetPointer/)
 * @claim "When nothing was left, the page gets no press, release, click or drag event" registry/ouro/lib/ouro/testing/commands.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.test.ts::resetPointer sends the page no press, click or drag when nothing was left)
 */
export const resetPointer: BrowserCommand<[]> = async (ctx) => {
  const session = await chromiumSession(ctx);
  // A move's return and a page's next frame may never come, so each gets a limit and the clean-up goes on.
  const atMost = (ms: number, work: Promise<unknown>) => {
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  };
  // Off the page first, so a drag Playwright holds drops on nothing. Playwright's move may never return when another of its moves runs beside it.
  const release = async () => {
    await atMost(1000, ctx.page.mouse.move(-1, -1));
    for (const button of ["left", "right", "middle"] as const) await ctx.page.mouse.up({ button });
  };
  const cancel = () => session?.send("Input.dispatchDragEvent", { type: "dragCancel", x: -1, y: -1, data: { items: [], dragOperationsMask: 65535 } });
  await release();
  // Chromium crashes, and takes every open page with it, when the cancel arrives after a page has started a drag and before the
  // browser has registered it. With the buttons up no new drag opens, and two frames let one already on its way arrive.
  if (session) await atMost(5000, ctx.page.evaluate(TWO_FRAMES).catch(() => {}));
  await cancel();
  // The open drag may have swallowed the first release, or a WebKit drag kept its button down.
  await release();
  await cancel();
};

/**
 * Taps an element inside the test iframe with real touch input (Playwright's
 * `locator.tap`), so the page sees `pointerType: "touch"`. Needs a context with
 * `hasTouch`, as in the `touch` project.
 */
export const tap: BrowserCommand<[selector: string]> = async (ctx, selector) => {
  await ctx.iframe.locator(selector).tap();
};

/**
 * The top-level page's zoom (`visualViewport.scale`): 1 unless something zoomed the page.
 *
 * @claim "The top-level page's zoom (`visualViewport.scale`): 1" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::rotate names the test that had the page zoomed)
 */
export const pageZoom: BrowserCommand<[]> = async (ctx) =>
  // Runs in the page; written without DOM types, which an app's config for this file may lack.
  ctx.page.evaluate(() => (globalThis as { visualViewport?: { scale: number } | null }).visualViewport?.scale ?? 1);

/** One CDP session for a Chromium page, or undefined in another browser. */
async function chromiumSession(ctx: Parameters<BrowserCommand<[]>>[0]): Promise<CDPSession | undefined> {
  const { page } = ctx;
  if (ctx.provider.name !== "playwright" || page.context().browser()?.browserType().name() !== "chromium") return undefined;
  let session = cdpSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    cdpSessions.set(page, session);
  }
  return session;
}

/**
 * Sets the top-level page's zoom back to 1 (Chromium, through CDP; elsewhere it does nothing).
 * In a phone context (`isMobile`), Chromium can zoom the page when the viewport rotates, and
 * rotating back does not undo it; `rotate` in testing/rotate.ts calls this after each resize.
 * @claim "In a phone context (`isMobile`), Chromium" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::rotate names the test that had the page zoomed)
 * @claim "Sets the top-level page's zoom back" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.touch.test.ts, /await\scommands\.resetPageZoom\(\);/)
 */
export const resetPageZoom: BrowserCommand<[]> = async (ctx) => {
  await (await chromiumSession(ctx))?.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
};

/** Zooms the top-level page to `scale` (Chromium only), for testing code that checks the zoom. */
export const setPageZoom: BrowserCommand<[scale: number]> = async (ctx, scale) => {
  const session = await chromiumSession(ctx);
  if (!session) throw new Error("setPageZoom: CDP is Chromium only");
  await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
};

/**
 * Turns the page's touch emulation back on (Chromium, through CDP; elsewhere it does nothing).
 * Chromium drops it, for the rest of the page's life, after a screenshot that reaches beyond
 * the viewport, such as the one Vitest takes when a test fails on a tall page: the page then
 * reports a fine pointer that can hover. The `ouro-touch` project calls this before every test.
 * @claim "The `ouro-touch` project calls this before" registry/ouro/lib/ouro/testing/touch-setup.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/touch-setup.touch.test.ts::restoreTouch turns touch emulation back on after a screenshot taller than the phone)
 * @claim "The `ouro-touch` project calls this before" registry/ouro/lib/ouro/testing/touch-setup.ts verify:fileLine(registry/ouro/lib/ouro/testing/touch-setup.ts, /beforeEach\(\(\)\s=>\scommands\.restoreTouch\(\)\)/)
 */
export const restoreTouch: BrowserCommand<[]> = async (ctx) => {
  await (await chromiumSession(ctx))?.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
};

/** A layer Chromium's compositor draws on its own, and the element it draws. */
export interface CompositedLayer {
  /** The element, as `TAG[data-ouro="…"][data-ouro-part="…"]` (with the attributes it has), or null for a layer of the page's own. */
  element: string | null;
  width: number;
  height: number;
}

/**
 * The page's composited layers now, from Chromium's compositor (CDP `LayerTree`), with the
 * element that each draws. An element gets one while it has `will-change: transform` or a running
 * transform animation, or when it overlaps one; compare the count at rest, during motion and once
 * it has settled. Chromium only: it throws elsewhere.
 *
 * @example
 * const before = await commands.compositedLayers();
 * // … scroll, then wait for the motion to settle …
 * expect(await commands.compositedLayers()).toHaveLength(before.length);
 * @claim "with the element that each draws" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /DOM\.describeNode/)
 * @claim "An element gets one while it has `will-change: transform`" registry/ouro/lib/ouro/testing/commands.test.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.test.ts, /compositedLayers lists a layer for an element only while it has will-change: transform/)
 * @claim "Chromium only: it throws elsewhere" registry/ouro/lib/ouro/testing/commands.test.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.test.ts, /compositedLayers throws outside Chromium/)
 */
export const compositedLayers: BrowserCommand<[]> = async (ctx) => {
  const session = await chromiumSession(ctx);
  if (!session) throw new Error("compositedLayers: CDP is Chromium only");
  type Layer = { backendNodeId?: number; width: number; height: number };
  const trees: Layer[][] = [];
  const changed = (event: { layers?: Layer[] }) => {
    if (event.layers) trees.push(event.layers);
  };
  // Chromium reports the tree only when it changes, so a probe of its own changes it: a layer off the page's top
  // start, painted last, which overlaps nothing and so moves nothing else onto a layer. The tree that has it is the
  // page's, less the probe.
  // Runs in the page; written without DOM types, which an app's config for this file may lack.
  type Page = {
    document: { getElementById: (id: string) => { remove: () => void } | null; createElement: (tag: string) => { id: string; style: { cssText: string } }; body: { append: (node: object) => void } };
    requestAnimationFrame: (callback: () => void) => number;
  };
  const frames = () =>
    ctx.page.evaluate(() => {
      const page = globalThis as unknown as Page;
      return new Promise<void>((resolve) => page.requestAnimationFrame(() => page.requestAnimationFrame(resolve)));
    });
  const probe = (add: boolean) =>
    ctx.page.evaluate((add) => {
      const page = globalThis as unknown as Page;
      page.document.getElementById("ouro-compositor-probe")?.remove();
      if (!add) return;
      const node = page.document.createElement("div");
      node.id = "ouro-compositor-probe";
      node.style.cssText = "position:fixed;top:-8px;left:-8px;width:1px;height:1px;will-change:transform;pointer-events:none";
      page.document.body.append(node);
    }, add);
  session.on("LayerTree.layerTreeDidChange", changed);
  let tree: Layer[] | undefined;
  let probeId: number | undefined;
  try {
    await session.send("LayerTree.enable");
    await probe(true);
    const { result } = await session.send("Runtime.evaluate", { expression: 'document.getElementById("ouro-compositor-probe")' });
    probeId = (await session.send("DOM.describeNode", { objectId: result.objectId! })).node.backendNodeId;
    const probed = () => trees.filter((layers) => layers.some((layer) => layer.backendNodeId === probeId)).at(-1);
    for (let attempt = 0; attempt < 30 && probed() === undefined; attempt++) await frames();
    // Two frames more, so a change the page made just before the call is in the tree too.
    await frames();
    tree = probed();
  } finally {
    session.off("LayerTree.layerTreeDidChange", changed);
    await session.send("LayerTree.disable");
    await probe(false);
  }
  if (tree === undefined) throw new Error("compositedLayers: Chromium sent no layer tree");
  return Promise.all(
    tree
      .filter((layer) => layer.backendNodeId !== probeId)
      .map(async ({ backendNodeId, width, height }): Promise<CompositedLayer> => {
        if (backendNodeId === undefined) return { element: null, width, height };
        const { node } = await session.send("DOM.describeNode", { backendNodeId });
        const attributes = node.attributes ?? [];
        const named = ["data-ouro", "data-ouro-part"].flatMap((name) => {
          const at = attributes.indexOf(name);
          return at % 2 === 0 ? [`[${name}="${attributes[at + 1]}"]`] : [];
        });
        return { element: `${node.nodeName}${named.join("")}`, width, height };
      }),
  );
};

export type TouchStepOptions =
  | {
      /** `touchStart` puts the finger down and `touchMove` moves it. */
      type: "touchStart" | "touchMove";
      /** Where the finger is, relative to the top-level page. */
      x: number;
      y: number;
    }
  | { /** Lifts the finger. */ type: "touchEnd"; x?: number; y?: number };

/**
 * Where the finger `touchStep` left down is, for each page that has one, and the frame that handled its touchstart.
 *
 * @claim "Where the finger `touchStep` left down" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::touchStep resolves once the page has handled its event, also a move during a scroll)
 * @claim "Where the finger `touchStep` left down" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::lifts a finger a test left down before the next gesture starts)
 */
const TOUCH_SLOP_PX = 16;

const fingersDown = new WeakMap<object, { x: number; y: number; startX: number; startY: number; frame: Frame | undefined }>();

/**
 * Sends a touch event (`send`, Input.dispatchTouchEvent) and waits for Chromium to acknowledge it,
 * up to `limit`. Chromium answers once the page has run the listeners that can cancel the event, so
 * a page busy in one never answers; the command is refused then, saying so, rather than waiting on.
 * @claim "the command is refused then, saying so" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a touch Chromium never acknowledges is refused at the time limit, saying so)
 */
function acknowledged(command: string, point: TouchPoint, send: () => Promise<unknown>, limit: number | Limit): Promise<unknown> {
  const ms = typeof limit === "number" ? limit : limit.kit - kitNow();
  const at = `(${Math.round(point.x)}, ${Math.round(point.y)})`;
  const what = command === "touchDrag" && point.type === "touchEnd" ? `the drag's touches, ending at ${at},` : `the ${point.type} at ${at}`;
  return within(
    send(),
    limit,
    `${command}: Chromium had not acknowledged ${what} within ${Math.round(ms)}ms: a listener in the page that can cancel it may be busy. The kit sends nothing more for this gesture, and a finger it left down is lifted before the next one.`,
  );
}

/**
 * Whether Chromium refused a touch event because it holds no finger to move or lift, as when a
 * timed-out test's body moves a finger its afterEach has already lifted.
 * @claim "Whether Chromium refused a touch event" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a move sent after a timed-out test's finger was lifted leaves no finger behind, so a later gesture in the tab works)
 */
function noFingerDown(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Must send a TouchStart first");
}

/**
 * Lifts a finger `touchStep` left down, so the next gesture starts clean. A finger Chromium no
 * longer holds is already lifted: the kit forgets it rather than refusing every later gesture.
 * @claim "A finger Chromium no longer holds" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a lift Chromium refuses because it holds no finger forgets that finger, so every later gesture starts clean)
 */
async function releaseFinger(command: string, page: Page, session: CDPSession) {
  const finger = fingersDown.get(page);
  if (!finger) return;
  fingersDown.delete(page);
  const send = () => session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const end = { type: "touchEnd" as const, x: finger.x, y: finger.y };
  try {
    if (finger.frame) {
      await sendTouch(command, page, session, end, { frame: finger.frame }, send);
      return;
    }
    // A page that never handled the touchstart gets no touchend to wait for. A lift Chromium does not
    // acknowledge keeps the finger down, to lift before the next gesture.
    await acknowledged(command, end, send, TOUCH_HANDLED_TIMEOUT_MS).catch((error: unknown) => {
      if (!noFingerDown(error)) fingersDown.set(page, finger);
      throw error;
    });
    await Promise.all(watchTouch(page, "settle", end, TOUCH_TIDY_MS));
  } catch (error) {
    if (!noFingerDown(error)) throw error;
  }
}

/**
 * One step of a one-finger gesture with real touch input (Chromium only, through CDP), for
 * gestures `touchDrag` can't make: a finger that stops and stays down mid-swipe. The same
 * finger stays down between calls until `touchEnd`. Lift it in a `finally`, so a failed
 * assertion mid-gesture doesn't leave it down; a finger left down anyway is lifted before
 * the next `touchStart` or `touchDrag`. A step Chromium refuses leaves the finger where it was,
 * or none when Chromium holds no finger, so a later gesture in the tab still starts clean.
 *
 * Each step resolves once the page has handled its event. A `touchStart` first waits until
 * the frame at its point has the kit's watcher, up to 5 seconds, and throws naming that frame
 * if it never does; any step then waits up to 5 seconds for the page to handle the event. So a
 * step can take up to 12 seconds to throw, its ceiling in real time and tidying up included (see `touchDrag`). Once the gesture scrolls the page, Chromium
 * hands the page at most one touchmove every 200ms, so a `touchMove` step can take that long.
 * @claim "Each step resolves once the page" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::touchStep resolves once the page has handled its event, also a move during a scroll)
 * @claim "Each step resolves once the page" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "Each step resolves once the page" https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc verify:urlOk(https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc)
 * @claim "A `touchStart` first waits until the" https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc verify:urlOk(https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc)
 * @claim "Once the gesture scrolls the page" https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc verify:urlOk(https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc)
 * @claim "So a step can take up" registry/ouro/lib/ouro/testing/commands.ts verify:fileLine(registry/ouro/lib/ouro/testing/commands.ts, /const\sTOUCH_HANDLED_TIMEOUT_MS\s=\s5000;/)
 * @claim "So a step can take up" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a lift into a frame that has gone is sent all the same, and throws naming the frame)
 * @claim "A step Chromium refuses leaves" registry/ouro/lib/ouro/testing/commands.touch.test.ts verify:testExists(registry/ouro/lib/ouro/testing/commands.touch.test.ts::a move sent after a timed-out test's finger was lifted leaves no finger behind, so a later gesture in the tab works)
 * @claim "A step Chromium refuses leaves" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a move Chromium refuses because it holds no finger records none, as after a timed-out test's afterEach lifted it, so later gestures go on)
 * @claim "A step Chromium refuses leaves" scripts/touch-kit-frames.test.mjs verify:testExists(scripts/touch-kit-frames.test.mjs::a lift Chromium refuses because it holds no finger forgets that finger, so every later gesture starts clean)
 */
export const touchStep: BrowserCommand<[TouchStepOptions]> = async (ctx, step) => {
  const session = await chromiumSession(ctx);
  if (!session) throw new Error("touchStep: CDP input is Chromium only");
  const { page } = ctx;
  if (step.type === "touchEnd") return releaseFinger("touchStep", page, session);
  if (step.type === "touchStart") await releaseFinger("touchStep", page, session);
  const { type, x, y } = step;
  const last = fingersDown.get(page);
  const startX = type === "touchMove" && last ? last.startX : x;
  const startY = type === "touchMove" && last ? last.startY : y;
  const finger: { x: number; y: number; startX: number; startY: number; frame: Frame | undefined } = {
    x,
    y,
    startX,
    startY,
    frame: type === "touchMove" ? last?.frame : undefined,
  };
  // The finger is down once the event is sent, and not before: a touch the kit refuses to send leaves none to lift.
  // One Chromium refuses leaves the finger where it was, or none when Chromium holds no finger.
  const send = async () => {
    fingersDown.set(page, finger);
    try {
      await session.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x, y, id: 1 }] });
    } catch (error) {
      if (fingersDown.get(page) === finger) {
        if (last && !noFingerDown(error)) fingersDown.set(page, last);
        else fingersDown.delete(page);
      }
      throw error;
    }
  };
  // Chromium sends the page nothing for a move to where the finger already is.
  if (type === "touchMove" && last?.x === x && last.y === y) await acknowledged("touchStep", { type, x, y }, send, TOUCH_HANDLED_TIMEOUT_MS);
  else {
    // A move goes to the frame that handled the touchstart; a touchstart, or a move with no finger down, to the frame at the point.
    const slop = type === "touchMove" && last !== undefined && Math.hypot(x - startX, y - startY) <= TOUCH_SLOP_PX;
    const handler = await sendTouch("touchStep", page, session, { type, x, y, ...(slop ? { slop: true } : {}) }, finger.frame ? { frame: finger.frame } : { point: { x, y } }, send);
    if (type === "touchStart") finger.frame = handler;
  }
};

/** Slows the page's CPU by a factor, and a factor of one puts it back (Chromium only; another browser ignores it). */
export const throttleCpu: BrowserCommand<[number]> = async (ctx, rate) => {
  const session = await chromiumSession(ctx);
  await session?.send("Emulation.setCPUThrottlingRate", { rate });
};

let silent: Promise<string> | undefined;

/**
 * The address of a server on this machine that accepts a connection and holds it open without replying, for a test of
 * a page or frame that is still loading. Use it instead of an outside address, which a network can refuse at once.
 */
export const silentAddress: BrowserCommand<[]> = () =>
  (silent ??= new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      // Read and drop what the browser sends, so the socket closes when the browser lets go of it.
      socket.on("error", () => {}).resume().unref();
    });
    server.once("error", reject).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`));
    server.unref();
  }));

export const commands = {
  saveTimeline,
  compositedLayers,
  emulateMedia,
  mediaState,
  restoreMedia,
  resetMedia,
  setViewport,
  viewportState,
  restoreViewport,
  resetViewport,
  snapshotEnvironment,
  restoreEnvironment,
  resetEnvironment,
  doubleTap,
  drag,
  flick,
  pageZoom,
  parkPointer,
  pointerPress,
  resetPageZoom,
  resetPointer,
  restoreTouch,
  setPageZoom,
  silentAddress,
  tap,
  throttleCpu,
  touchDrag,
  touchStep,
};

declare module "vitest/browser" {
  interface BrowserCommands {
    emulateMedia: (options: EmulateMediaOptions) => Promise<void>;
    mediaState: () => Promise<MediaState>;
    restoreMedia: (state: MediaState) => Promise<void>;
    resetMedia: () => Promise<void>;
    setViewport: (size: ViewportSize) => Promise<void>;
    viewportState: () => Promise<ViewportSize>;
    restoreViewport: (size: ViewportSize) => Promise<void>;
    resetViewport: () => Promise<void>;
    snapshotEnvironment: (watch?: PageWatch) => Promise<EnvironmentState>;
    saveTimeline: (name: string, json: string) => Promise<void>;
    restoreEnvironment: (state: EnvironmentState, end?: TraceEnd) => Promise<void>;
    resetEnvironment: () => Promise<void>;
    parkPointer: () => Promise<void>;
    resetPointer: () => Promise<void>;
    drag: (options: DragOptions) => Promise<void>;
    flick: (options: FlickOptions) => Promise<void>;
    tap: (selector: string) => Promise<void>;
    doubleTap: (options: DoubleTapOptions) => Promise<void>;
    touchDrag: (options: TouchDragOptions) => Promise<void>;
    touchStep: (options: TouchStepOptions) => Promise<void>;
    pointerPress: (options: PointerPressOptions) => Promise<void>;
    pageZoom: () => Promise<number>;
    resetPageZoom: () => Promise<void>;
    restoreTouch: () => Promise<void>;
    setPageZoom: (scale: number) => Promise<void>;
    silentAddress: () => Promise<string>;
    throttleCpu: (rate: number) => Promise<void>;
    compositedLayers: () => Promise<CompositedLayer[]>;
  }
}
