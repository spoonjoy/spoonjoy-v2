import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { onActionReport, reportAction, startActionReport, type ActionReport } from "~/lib/ouro/action-reports";
import { devWarn } from "~/lib/ouro/dev";

// A warning is printed once per page, so the test that reads them all reads the calls.
vi.mock(import("~/lib/ouro/dev"), { spy: true });

describe("action reports", () => {
  let stops: (() => void)[] = [];
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const stop of stops) stop();
    stops = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function plugIn(sink?: (report: ActionReport) => void) {
    const reports: ActionReport[] = [];
    const stop = onActionReport(sink ?? ((report) => reports.push(report)));
    stops.push(stop);
    return { reports, stop };
  }

  // Holds the clock, and returns the function that moves it on.
  function holdClock() {
    let now = performance.now() + 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    return (ms: number) => {
      now += ms;
    };
  }

  it("nothing leaves an app that plugged nothing in", async () => {
    const send = vi.fn();
    const Sender = class {
      constructor(...args: unknown[]) {
        send(...args);
      }
    };
    vi.stubGlobal("fetch", send);
    for (const name of ["WebSocket", "EventSource", "Image", "XMLHttpRequest"]) vi.stubGlobal(name, Sender);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { sendBeacon: send }));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(send);
    vi.spyOn(document, "cookie", "set").mockImplementation(send);

    reportAction("recipe-save", () => 1);
    await reportAction("recipe-save", async () => 1);
    startActionReport("recipe-save")("failed");
    expect(send).not.toHaveBeenCalled();

    // A place plugged in later gets nothing from before.
    const { reports } = plugIn();
    expect(reports).toEqual([]);
  });

  it("reports what was done, whether it worked and how long it took, and nothing else", async () => {
    const { reports } = plugIn();
    const pass = holdClock();
    await reportAction("recipe-save", async () => pass(1234.4));
    expect(reports).toEqual([{ action: "recipe-save", outcome: "worked", ms: 1234 }]);
  });

  it("says which version the person saw", () => {
    const { reports } = plugIn();
    holdClock();
    reportAction("recipe-save", () => {}, { experiment: "save-words", version: "short" });
    startActionReport("recipe-save", { experiment: "save-words", version: "long" })("cancelled");
    expect(reports).toEqual([
      { action: "recipe-save", outcome: "worked", ms: 0, experiment: "save-words", version: "short" },
      { action: "recipe-save", outcome: "cancelled", ms: 0, experiment: "save-words", version: "long" },
    ]);
  });

  it.each<[string, () => unknown, ActionReport["outcome"]]>([
    ["it returns", () => undefined, "worked"],
    ["it returns null", () => null, "worked"],
    ["its promise resolves", () => Promise.resolve("saved"), "worked"],
    ["it throws", () => { throw new Error("no"); }, "failed"],
    ["its promise rejects", () => Promise.reject(new Error("no")), "failed"],
    ["it rejects with nothing", () => Promise.reject(undefined), "failed"],
    ["a server refuses", () => Promise.resolve(new Response("", { status: 500 })), "failed"],
    ["a server accepts", () => Promise.resolve(new Response("")), "worked"],
    ["it says no", () => Promise.resolve(false), "failed"],
    ["it runs out of time", () => Promise.reject(new DOMException("too slow", "TimeoutError")), "failed"],
    ["the person stops it", () => Promise.reject(new DOMException("stopped", "AbortError")), "cancelled"],
  ])("says how an action ended: %s", async (_, run, outcome) => {
    const { reports } = plugIn();
    try {
      await reportAction("recipe-save", run);
    } catch {
      // The report is what this test reads.
    }
    expect(reports.map((report) => report.outcome)).toEqual([outcome]);
  });

  it.each<[string, ActionReport["outcome"][]]>([
    ["done", ["worked"]],
    ["failed", ["failed"]],
    ["refused", ["failed"]],
    ["uncertain", ["failed"]],
    ["queued", []],
    ["planned", []],
    ["needs-human", []],
    ["cancelled", ["cancelled"]],
    ["declined", ["cancelled"]],
    ["a-newer-state", ["failed"]],
  ])("reads an Ouro Action's outcome by its state: %s", async (state, outcomes) => {
    const { reports } = plugIn();
    const outcome = { ax: "outcome/1", state };
    expect(reportAction("recipe-save", () => outcome)).toBe(outcome);
    await expect(reportAction("recipe-save", async () => outcome)).resolves.toBe(outcome);
    expect(reports.map((report) => report.outcome)).toEqual([...outcomes, ...outcomes]);
  });

  it("takes only an Ouro Action's outcome for one, not an app's own answer with a state", () => {
    const { reports } = plugIn();
    reportAction("recipe-save", () => ({ state: "queued" }));
    reportAction("recipe-save", () => ({ ax: "wait/1", state: "failed" }));
    expect(reports.map((report) => report.outcome)).toEqual(["worked", "worked"]);
  });

  it("lets the app's worked decide for an Ouro Action's outcome too", () => {
    const { reports } = plugIn();
    reportAction("recipe-save", () => ({ ax: "outcome/1", state: "queued" }), { worked: () => true });
    reportAction("recipe-save", () => ({ ax: "outcome/1", state: "done" }), { worked: () => false });
    expect(reports.map((report) => report.outcome)).toEqual(["worked", "failed"]);
  });

  it("lets the app say whether a result worked", async () => {
    const { reports } = plugIn();
    const worked = (answer: { errors?: string[] }) => !answer.errors;
    await reportAction("recipe-save", async () => ({ errors: ["Name it"] }), { worked });
    reportAction("recipe-save", () => ({}), { worked });
    reportAction("recipe-save", () => ({ ok: false }), { worked: () => true });
    expect(reports.map((report) => report.outcome)).toEqual(["failed", "worked", "worked"]);
  });

  it.each<[string, Record<string, string> | undefined, ActionReport["outcome"]]>([
    ["nothing", undefined, "worked"],
    ["an empty object", {}, "worked"],
    ["what is wrong", { name: "Taken" }, "failed"],
  ])("reads a form's answer as the guide shows: %s", async (_, answer, outcome) => {
    const { reports } = plugIn();
    await reportAction("recipe-save", async () => answer, { worked: (wrong) => Object.keys(wrong ?? {}).length === 0 });
    expect(reports.map((report) => report.outcome)).toEqual([outcome]);
  });

  it("never breaks the action when the app's worked throws", async () => {
    const { reports } = plugIn();
    const worked = () => { throw new Error("bug"); };
    expect(reportAction("recipe-save", () => "saved", { worked })).toBe("saved");
    await expect(reportAction("recipe-save", async () => "saved", { worked })).resolves.toBe("saved");
    expect(reports.map((report) => report.outcome)).toEqual(["failed", "failed"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("worked"));
  });

  it("hands back the function's own result and error", async () => {
    plugIn();
    const error = new Error("no");
    expect(reportAction("recipe-save", () => "saved")).toBe("saved");
    await expect(reportAction("recipe-save", () => Promise.resolve("saved"))).resolves.toBe("saved");
    expect(() => reportAction("recipe-save", () => { throw error; })).toThrow(error);
    await expect(reportAction("recipe-save", () => Promise.reject(error))).rejects.toBe(error);
  });

  it("runs a query that starts on each then only once", async () => {
    const { reports } = plugIn();
    const start = vi.fn((done: (value: string) => void) => done("saved"));
    const query = { then: start } as unknown as PromiseLike<string>;
    expect(await reportAction("recipe-save", () => query)).toBe("saved");
    expect(start).toHaveBeenCalledOnce();
    expect(reports.map((report) => report.outcome)).toEqual(["worked"]);
  });

  it("leaves a rejection nobody handles for the page's error reporting, once", async () => {
    plugIn();
    const unhandled = vi.fn((event: PromiseRejectionEvent) => event.preventDefault());
    // Vitest prints an unhandled rejection that a page listener also sees.
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.addEventListener("unhandledrejection", unhandled);
    try {
      reportAction("recipe-save", () => Promise.reject(new Error("handled"))).catch(() => {});
      void reportAction("recipe-save", () => {
        const saving = Promise.reject(new Error("handled only inside"));
        saving.catch(() => {});
        return saving;
      });
      void reportAction("recipe-save", () => Promise.reject(new Error("nobody's")));
      await expect.poll(() => unhandled.mock.calls.map(([event]) => (event.reason as Error).message)).toEqual(["handled only inside", "nobody's"]);
    } finally {
      window.removeEventListener("unhandledrejection", unhandled);
    }
  });

  it("sends nothing for an action that has not finished", () => {
    const { reports } = plugIn();
    void reportAction("recipe-save", () => new Promise(() => {}));
    startActionReport("recipe-save");
    expect(reports).toEqual([]);
  });

  it("counts only the first finish", () => {
    const { reports } = plugIn();
    const finish = startActionReport("recipe-save");
    finish("failed");
    finish("worked");
    expect(reports.map((report) => report.outcome)).toEqual(["failed"]);
  });

  it.each(["pointerdown", "pointerup", "touchend", "mousedown", "mouseup", "click", "keydown", "keyup", "submit", "change", "drop"])("times from the press, not from when the handler got round to it: %s", (type) => {
    const { reports } = plugIn();
    const pass = holdClock();
    const button = document.createElement("button");
    button.addEventListener(type, () => {
      pass(300);
      reportAction("recipe-save", () => pass(50));
    });
    const press = new Event(type);
    Object.defineProperty(press, "timeStamp", { value: performance.now() });
    button.dispatchEvent(press);
    expect(reports[0]!.ms).toBe(350);
  });

  it.each([
    ["click", 0],
    ["click", Number.MAX_SAFE_INTEGER],
    ["message", 1],
  ])("times from the call when the event is no press, or its time is no use: %s at %s", (type, timeStamp) => {
    const { reports } = plugIn();
    const pass = holdClock();
    const button = document.createElement("button");
    button.addEventListener(type, () => reportAction("recipe-save", () => pass(50)));
    const press = new Event(type);
    Object.defineProperty(press, "timeStamp", { value: timeStamp });
    button.dispatchEvent(press);
    expect(reports[0]!.ms).toBe(50);
  });

  it.each(["Grandma's soup", "ari@example.com", "555-0100", "recipe-1234", "https://example.com/r", "", "save-", "a".repeat(41)])(
    "never passes on text that looks typed: %s",
    (typed) => {
      const { reports } = plugIn();
      holdClock();
      startActionReport(typed as "typed", { experiment: typed, version: typed })("worked");
      expect(reports).toEqual([{ action: "other", outcome: "worked", ms: 0, experiment: "other", version: "other" }]);
      if (typed) expect(warn.mock.calls.flat().join(" ")).not.toContain(typed);
    },
  );

  it.each(["add_recipe", "step-2", "top-10"] as const)("takes an Ouro Action's id, or a name with a small number: %s", (name) => {
    const { reports } = plugIn();
    reportAction(name, () => {});
    expect(reports[0]!.action).toBe(name);
  });

  it.each([undefined, null])("reports a missing name as other, not as the word %s", (missing) => {
    const { reports } = plugIn();
    startActionReport(missing as unknown as "missing")("worked");
    expect(reports[0]!.action).toBe("other");
  });

  it("refuses a name that is any string, so typed text is a type error", () => {
    const typed: string = "recipe-save";
    // @ts-expect-error -- a plain string may be what a person typed
    reportAction(typed, () => {});
    // @ts-expect-error -- a plain string may be what a person typed
    startActionReport(typed);
    // @ts-expect-error -- a template may hold what a person typed
    startActionReport(`search-${typed}`);
    // @ts-expect-error -- a version needs its experiment
    startActionReport("recipe-save", { version: "short" });
    expectTypeOf(reportAction("recipe-save", () => Promise.resolve(1))).toEqualTypeOf<Promise<number>>();
  });

  it("a sink that fails breaks neither the action nor the other sinks", async () => {
    plugIn(() => { throw new Error("down"); });
    plugIn(() => Promise.reject(new Error("down")));
    const { reports } = plugIn();
    expect(reportAction("recipe-save", () => "saved")).toBe("saved");
    expect(reports).toHaveLength(1);
    await expect.poll(() => warn.mock.calls.flat().join(" ")).toContain("your function failed");
  });

  it("tells the developer what went wrong and what to write instead", () => {
    plugIn(() => { throw new Error("down"); });
    vi.mocked(devWarn).mockClear();
    startActionReport("Save!", { experiment: "Words!", version: "Short!" })("worked");
    reportAction("recipe-save", () => "saved", { worked: () => { throw new Error("bug"); } });
    const name = (what: string) => [
      "reportAction",
      `the ${what} is not a short code name (lower-case words joined by - or _, starting with a letter, up to 40 characters, no three digits together), so it is reported as "other"`,
      'reportAction("recipe-save", () => save())',
    ];
    const lost = ["onActionReport", "your function failed, so this report is lost. The action itself is unaffected", "onActionReport((report) => { /* catch your own errors here */ })"];
    expect(vi.mocked(devWarn).mock.calls).toEqual([
      name("action"),
      name("experiment"),
      name("version"),
      lost,
      ["reportAction", "your worked function failed, so the action is reported as failed", "worked: (answer) => answer?.saved === true"],
      lost,
    ]);
  });

  it("a sink that edits its report changes no other sink's", () => {
    plugIn((report) => { report.action = "edited"; });
    const { reports } = plugIn();
    reportAction("recipe-save", () => {});
    expect(reports[0]!.action).toBe("recipe-save");
  });

  it("stops at once when unplugged, even for an action already under way", () => {
    const { reports, stop } = plugIn();
    const finish = startActionReport("recipe-save");
    stop();
    finish("worked");
    expect(reports).toEqual([]);
  });
});
