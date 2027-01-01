import { devWarn } from "~/lib/ouro/dev";

export { onActionReport, reportAction, startActionReport };
export type { ActionOutcome, ActionReport, ActionReportSink, ActionTry, FixedName, Reported };

/** How an action ended. `cancelled` is one that started and was then stopped, by the person or the app. */
type ActionOutcome = "worked" | "failed" | "cancelled";

/**
 * One finished action.
 *
 * - `action`: the name your code gave it, such as `recipe-save`.
 * - `outcome`: whether it worked.
 * - `ms`: whole milliseconds from the press to the result.
 * - `experiment` and `version`: which version the person saw, when the app is trying more than one.
 */
interface ActionReport {
  action: string;
  outcome: ActionOutcome;
  ms: number;
  experiment?: string;
  version?: string;
}

/** Where `onActionReport` sends reports: your own analytics, a count you keep, or a test's list. */
type ActionReportSink = (report: ActionReport) => void;

/** The version a person saw, when the app is trying more than one. Both names, or neither. */
type ActionTry = { experiment: string; version: string } | { experiment?: undefined; version?: undefined };

/** A name written in your code. A `string`, or a template with one inside, is refused: it could hold what a person typed. */
type FixedName<Name extends string> = Record<never, never> extends Record<Name, 1> ? { "Write the name in your code, such as 'recipe-save'": never } : Name;

// Kebab or snake case, as Ouro Actions name theirs. Three digits together are more likely an id or a number a person typed.
const NAME = /^(?=.{1,40}$)(?!.*\d{3})[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;

const sinks = new Set<ActionReportSink>();

function nameOf(value: unknown, what: string): string {
  if (typeof value === "string" && NAME.test(value)) return value;
  /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
  // Stryker disable next-line ConditionalExpression: tests run in development, where the condition is true anyway; its false branch only strips the message.
  if (process.env.NODE_ENV !== "production") {
    devWarn("reportAction", `the ${what} is not a short code name (lower-case words joined by - or _, starting with a letter, up to 40 characters, no three digits together), so it is reported as "other"`, 'reportAction("recipe-save", () => save())');
  }
  return "other";
}

function sinkFailed() {
  /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
  // Stryker disable next-line ConditionalExpression: tests run in development, where the condition is true anyway; its false branch only strips the message.
  if (process.env.NODE_ENV !== "production") {
    devWarn("onActionReport", "your function failed, so this report is lost. The action itself is unaffected", "onActionReport((report) => { /* catch your own errors here */ })");
  }
}

function send(report: ActionReport) {
  for (const sink of [...sinks]) {
    try {
      // A sink may be async, and its rejection must not become the page's.
      Promise.resolve(sink({ ...report }) as unknown).catch(sinkFailed);
    } catch {
      sinkFailed();
    }
  }
}

// The events a press or a submit arrives as. Any other event, such as a message, isn't when the person acted.
const PRESSES = new Set(["pointerdown", "pointerup", "touchend", "mousedown", "mouseup", "click", "keydown", "keyup", "submit", "change", "drop"]);

// A press being handled now started the action, so any work before this call counts too.
function pressedAt(): number {
  const now = performance.now();
  const press = globalThis.event;
  // Stryker disable next-line EqualityOperator: at the same moment, the press's time and now are one number.
  return press && PRESSES.has(press.type) && press.timeStamp > 0 && press.timeStamp <= now ? press.timeStamp : now;
}

/**
 * Plugs in the one place your app sends its action reports, and returns a function that unplugs it.
 * Until you call it, no report goes anywhere: Ouro UI has no collector and names no service.
 *
 * Call it once where the app starts, after any consent you need. Use `onInteraction` instead when
 * you want how fast the page paints after every press, and `createUseCounts` instead when you want
 * counts of the moments a person got stuck.
 *
 * @example
 * const stop = onActionReport((report) => myAnalytics.send(report));
 * @claim "Until you call it, no report" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > nothing leaves an app that plugged nothing in)
 * @group App setup
 */
function onActionReport(sink: ActionReportSink): () => void {
  sinks.add(sink);
  return () => {
    sinks.delete(sink);
  };
}

/**
 * Starts timing an action whose result arrives somewhere else in your code, and returns the function
 * that finishes it. Only the first finish counts.
 *
 * Call it in the press's own handler, before any `await`, so the time runs from the press.
 *
 * Use `reportAction` instead when the work is one function you can wrap.
 *
 * @example
 * const finish = startActionReport("recipe-save");
 * // later, where the answer arrives: worked only when it says so
 * finish(answer?.saved === true ? "worked" : "failed");
 * @claim "Only the first finish counts" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > counts only the first finish)
 * @group App setup
 */
function startActionReport<const Name extends string>(name: Name & FixedName<Name>, saw: ActionTry = {}): (outcome: ActionOutcome) => void {
  return begin(name, saw);
}

function begin(name: string, saw: ActionTry): (outcome: ActionOutcome) => void {
  const action = nameOf(name, "action");
  const tried = saw.experiment === undefined ? {} : { experiment: nameOf(saw.experiment, "experiment"), version: nameOf(saw.version, "version") };
  const from = pressedAt();
  let finished = false;
  return (outcome) => {
    if (finished) return;
    finished = true;
    send({ action, outcome, ms: Math.round(performance.now() - from), ...tried });
  };
}

/** What `reportAction` returns: a promise for a function that returns one, or else the function's own result. */
type Reported<Result> = Result extends PromiseLike<infer Value> ? Promise<Value> : Result;

/**
 * How a result is reported, or null for an Ouro Action that is still waiting or was a dry run. Only the `ax` field marks an Ouro
 * Action's outcome: an app's own answer can have a `state` too.
 * @claim "Only the `ax` field marks" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > takes only an Ouro Action's outcome for one, not an app's own answer with a state)
 */
function outcomeOf(result: unknown): ActionOutcome | null {
  const { ax, state, ok } = (result ?? {}) as { ax?: unknown; state?: unknown; ok?: unknown };
  if (typeof ax === "string" && ax.startsWith("outcome/")) {
    if (state === "queued" || state === "planned" || state === "needs-human") return null;
    // Other kits' outcomes, which a web app can be sent, also say that the person or the app stopped it.
    if (state === "cancelled" || state === "declined") return "cancelled";
    return state === "done" ? "worked" : "failed";
  }
  return result === false || ok === false ? "failed" : "worked";
}

const isPromise = (value: unknown): value is PromiseLike<unknown> => typeof (value as PromiseLike<unknown> | null | undefined)?.then === "function";

/**
 * Runs an action and reports what it was, whether it worked and how long it took, to whatever
 * `onActionReport` plugged in. It returns your function's result and throws its error.
 * When your function returns a promise, handle an error on the promise you get back.
 *
 * It worked when your function returns or its promise resolves. It failed when that throws or
 * rejects, or when the result is `false` or says `ok: false`, as a refused `fetch` does. An
 * `AbortError` is `cancelled`, so stop a slow request with `AbortSignal.timeout()`, which fails it
 * instead. When your result says it another way, pass `worked`.
 *
 * An Ouro Action's outcome is read by its state: `done` worked; `failed`, `refused` and `uncertain`
 * failed; `queued` and `needs-human` send no report, because they are still waiting, and nor does
 * `planned`, a dry run.
 *
 * Call it once the action really starts, after any check that turns a second press away. Name
 * only the few actions you want to know about. Use `startActionReport` instead when the result arrives
 * somewhere else in your code.
 *
 * @example
 * <Button onClick={() => reportAction("recipe-save", () => saveRecipe(recipe))}>Save</Button>
 * @claim "It returns your function's result and" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > hands back the function's own result and error)
 * @claim "It worked when your function returns" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > says how an action ended: %s)
 * @claim "It failed when that throws or" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > says how an action ended: %s)
 * @claim "An Ouro Action's outcome is read" registry/ouro/lib/ouro/action-reports.test.ts verify:testExists(registry/ouro/lib/ouro/action-reports.test.ts::action reports > reads an Ouro Action's outcome by its state: %s)
 * @group App setup
 */
function reportAction<const Name extends string, Result>(
  name: Name & FixedName<Name>,
  run: () => Result,
  options: ActionTry & { worked?: (result: Awaited<Result>) => boolean } = {},
): Reported<Result> {
  const finish = begin(name, options);
  const ended = (result: unknown) => {
    if (!options.worked) {
      const outcome = outcomeOf(result);
      if (outcome) finish(outcome);
      return;
    }
    let worked = false;
    try {
      worked = options.worked(result as Awaited<Result>);
    } catch {
      /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
      // Stryker disable next-line ConditionalExpression: tests run in development, where the condition is true anyway; its false branch only strips the message.
      if (process.env.NODE_ENV !== "production") {
        devWarn("reportAction", "your worked function failed, so the action is reported as failed", "worked: (answer) => answer?.saved === true");
      }
    }
    finish(worked ? "worked" : "failed");
  };
  const stopped = (error: unknown) => finish((error as { name?: unknown } | null | undefined)?.name === "AbortError" ? "cancelled" : "failed");
  let result: Result;
  try {
    result = run();
  } catch (error) {
    stopped(error);
    throw error;
  }
  if (!isPromise(result)) {
    ended(result);
    return result as Reported<Result>;
  }
  // The app gets this promise, not a second look at its own: a query that starts on each `then` runs
  // once, and a rejection nobody handles still reaches the page's error reporting.
  return Promise.resolve(result).then(
    (value) => {
      ended(value);
      return value;
    },
    (error: unknown) => {
      stopped(error);
      throw error;
    },
  ) as Reported<Result>;
}
