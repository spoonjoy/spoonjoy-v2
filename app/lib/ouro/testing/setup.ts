import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { commands } from "vitest/browser";
import { loadFonts } from "./fonts.ts";
import { trackUserEventCommands } from "./command-deadline.ts";

// Vitest setup for Ouro UI's browser tests: test output stays clean, so anything a test
// writes to the console fails that test: a React act() warning, a development message from
// Ouro UI or Base UI, a stray console.log. A test that expects a message mocks the method
// (`vi.spyOn(console, "warn").mockImplementation(() => {})`) and asserts on the mock, so
// nothing is printed. Updates happen outside act by design (real browser events), so the act
// environment is off except inside the `act` helper (testing/act.ts). The app's stylesheet
// is a separate setup file (testing/vitest.ts).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

// A userEvent command that never answers fails its test naming the command (command-deadline.ts).
trackUserEventCommands();

// What the page's own performance timeline reported (long tasks and animation frames, slow input
// events, layout shifts, paints), kept for a failed test as an attachment beside its screenshot, so
// a failure on a loaded runner shows where the time went. Each file starts observing at its first test.
const timeline: Record<string, unknown>[] = [];
for (const type of ["longtask", "long-animation-frame", "event", "layout-shift", "paint", "largest-contentful-paint"]) {
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) timeline.push({ ...(entry.toJSON() as Record<string, unknown>), type });
    }).observe({ type, buffered: true, ...(type === "event" ? { durationThreshold: 16 } : {}) });
  } catch {
    // This browser does not report that kind of entry.
  }
}

// Ouro UI stays silent where navigator.webdriver is true, which the automated browser these tests
// run in sets. The tests of sound turn it back to false; they stub the audio they check.
Object.defineProperty(navigator, "webdriver", { value: false, configurable: true });

// Media emulation (reduced motion, forced colours, colour scheme, contrast) and the page's real
// viewport size stay on the page after the test that set them. So each file starts from the
// browser's (or the project's configured) defaults, and each test puts back what it found, which
// keeps a setting its file makes in `beforeAll` for all of its tests. A shard's file order differs
// between a pull request and main, so state a file leaves behind otherwise reads differently next
// to a different neighbour there than it did here (ourostack/ouro-ui#3300, #3319).
// A browser command answers through a WebSocket message, and code that runs on from it runs inside that
// message's dispatch, with `window.event` set. So each hook ends on a real timer's task, which no event
// dispatches, and the test starts as code outside an event handler does (taken before a test can fake it).
const realSetTimeout = globalThis.setTimeout;
const leaveEvent = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));

// A face that finishes loading mid-test moves text, so every face the stylesheets declare loads before
// the file's first test.
beforeAll(async () => {
  // One round trip resets both, rather than two independent ones.
  await commands.resetEnvironment();
  await loadFonts();
  await leaveEvent();
});

/** Which test this is, by its short id, its full title and its file, as the kit's trace and page watchdog name it. */
function testIdentity(task: { id: string; name: string; suite?: { name: string; suite?: unknown } | undefined; file: { name: string } }) {
  const names = [task.name];
  for (let suite = task.suite as { name: string; suite?: unknown } | undefined; suite && suite.name; suite = suite.suite as typeof suite) names.unshift(suite.name);
  return { id: task.id, title: names.join(" > "), file: task.file.name };
}

let environmentBeforeTest: Awaited<ReturnType<typeof commands.snapshotEnvironment>> | undefined;
let testStartedAt = 0;
beforeEach(async (context) => {
  testStartedAt = performance.now();
  // One round trip reads both snapshots, rather than doubling this hook's dispatch per test.
  environmentBeforeTest = await commands.snapshotEnvironment({ ...testIdentity(context.task), timeout: context.task.timeout });
  await leaveEvent();
});
// Runs after the file's own afterEach, so a test that changed media or the viewport in its body or
// a `beforeEach` is put back before the next test.
afterEach(async (context) => {
  if (context.task.result?.state === "fail") {
    const entries = timeline.filter((entry) => (entry["startTime"] as number) + ((entry["duration"] as number) || 0) >= testStartedAt);
    await commands.saveTimeline(`${context.task.name.slice(0, 100)}-${context.task.id}`, JSON.stringify({ testStartedAt, endedAt: performance.now(), entries }, null, 1));
  }
  if (environmentBeforeTest) {
    await commands.restoreEnvironment(environmentBeforeTest, { ...testIdentity(context.task), keep: context.task.result?.state === "fail" });
  }
  environmentBeforeTest = undefined;
  await leaveEvent();
});

/**
 * A browser reports "ResizeObserver loop completed with undelivered notifications" as a window
 * error when a resize callback changes layout, as a measuring component does (Base UI's toast).
 * It is a notice about timing, not a failure. Vitest prints it with
 * `console.error(new Error(message))`; that one call is dropped, so it neither prints nor fails.
 * The cost: these tests cannot catch a component of ours that raises the notice, so a test for
 * one listens for the window's "error" event itself.
 */
const isResizeNotice = (value: unknown) => String((value as { message?: unknown } | null | undefined)?.message ?? "").startsWith("ResizeObserver loop");

// Every method that prints. `assert` prints only when its condition is false.
const methods = ["debug", "log", "info", "warn", "error", "trace", "table", "dir", "dirxml", "group", "groupCollapsed", "assert"] as const;
type Method = (typeof methods)[number];
type Print = (...args: unknown[]) => void;
const target = console as unknown as Record<Method, Print>;
const seen: string[] = [];
const guards = {} as Record<Method, Print>;
for (const method of methods) {
  const original = target[method];
  guards[method] = (...args: unknown[]) => {
    if (isResizeNotice(args[0])) return;
    if (method === "assert" && args[0]) return;
    seen.push(`console.${method}: ${args.map(String).join(" ").split("\n")[0]!}`);
    original.apply(console, args);
  };
  target[method] = guards[method];
}

/** Fails with what was printed since the last check, and with any method a test left mocked. */
function check(when: string): void {
  // A mock left on a console method would switch this guard off for every later test in the
  // file. Vitest runs a setup file's afterEach after the test file's own, so a mock still in
  // place here was never restored: put the guard back and say so.
  const mocked = methods.filter((method) => target[method] !== guards[method]);
  for (const method of mocked) target[method] = guards[method];
  const messages = seen.splice(0);
  if (mocked.length > 0) {
    throw new Error(
      `${mocked.map((method) => `console.${method}`).join(", ")} was still mocked ${when}. Restore it (vi.restoreAllMocks() in afterEach), or the mock hides the console output of later tests.`,
    );
  }
  if (messages.length > 0) {
    throw new Error(
      `Console output ${when} (test output must stay clean; mock the console method if the message is expected):\n${messages.join("\n")}`,
    );
  }
}

// Nothing clears `seen` between tests: output while a file loads, or between two tests, fails
// the next test, and output after the last test fails the file.
afterEach(() => check("in this test"));

// A test that holds the page's clock (`vi.useFakeTimers`, or `pressAndLetGo` from testing/press.ts)
// and times out before giving it back would leave every later test in the file on the fake clock.
// This runs after the test file's own afterEach, so its cleanup still sees the clock it set.
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => check("after this file's last test"));
