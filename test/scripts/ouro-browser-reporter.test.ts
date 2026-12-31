import { describe, expect, it, vi } from "vitest";
import OuroBrowserReporter from "../../scripts/ouro-browser-reporter";

function module(project: string, file: string) {
  return { project: { name: project }, relativeModuleId: file, moduleId: `/work/${file}` } as never;
}

function testCase(project: string, file: string, name: string) {
  return { module: module(project, file), fullName: name, result: () => ({ state: "passed" }) } as never;
}

describe("Ouro browser disconnect reporter", () => {
  it("reports each browser's last reported test when the connection error names no browser", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    reporter.onTestRunStart();
    reporter.onTestModuleStart(module("ouro-chromium", "badge.test.tsx"));
    reporter.onTestCaseReady(testCase("ouro-chromium", "badge.test.tsx", "badge > opens"));
    reporter.onTestModuleStart(module("ouro-webkit", "button.test.tsx"));
    reporter.onTestCaseResult(testCase("ouro-webkit", "button.test.tsx", "button > closes"));
    reporter.onTestRunEnd([], [{ cause: { message: "[vitest] Browser connection was closed while running tests. Was the page closed unexpectedly?" } }] as never);

    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0][0]).toContain("ouro-chromium: badge.test.tsx > badge > opens (last reported running)");
    expect(write.mock.calls[0][0]).toContain("ouro-webkit: button.test.tsx > button > closes (last reported finished)");
    expect(write.mock.calls[0][0]).toContain("may have started without being reported");
    expect(write.mock.calls[0][0]).toContain("host free memory");
    write.mockRestore();
  });

  it("reports a file when a test has not yet been reported, and ignores unrelated errors", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    reporter.onTestRunStart();
    reporter.onTestModuleStart(module("ouro-touch", "input.touch.test.tsx"));
    reporter.onTestRunEnd([], [{ message: "ordinary failure" }] as never);
    expect(write).not.toHaveBeenCalled();

    reporter.onTestRunStart();
    reporter.onTestModuleStart(module("ouro-touch", "input.touch.test.tsx"));
    reporter.onTestRunEnd([], [{ message: "[vitest] Browser connection was closed while running tests." }] as never);
    expect(write.mock.calls[0][0]).toContain("ouro-touch: input.touch.test.tsx (no test reported)");
    write.mockRestore();
  });

  it("does not describe a skipped test as having finished running", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    const skipped = { module: module("ouro-webkit", "commands.test.ts"), fullName: "Chromium only", result: () => ({ state: "skipped" }) } as never;
    reporter.onTestRunStart();
    reporter.onTestCaseReady(skipped);
    reporter.onTestCaseResult(skipped);
    reporter.onTestRunEnd([], [{ message: "[vitest] Browser connection was closed while running tests." }] as never);

    expect(write.mock.calls[0][0]).toContain("Chromium only (last reported skipped)");
    write.mockRestore();
  });

  it("keeps all active files and the last result of a project that has finished", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    reporter.onTestRunStart();
    reporter.onTestCaseReady(testCase("ouro-chromium", "one.test.tsx", "one"));
    reporter.onTestCaseReady(testCase("ouro-chromium", "two.test.tsx", "two"));
    reporter.onTestCaseResult(testCase("ouro-webkit", "done.test.tsx", "done"));
    reporter.onTestModuleEnd(module("ouro-webkit", "done.test.tsx"));
    reporter.onTestRunEnd([], [{ message: "ordinary failure" }, { message: "[vitest] Browser connection was closed while running tests." }] as never);

    expect(write.mock.calls[0][0]).toContain("one.test.tsx > one (last reported running)");
    expect(write.mock.calls[0][0]).toContain("two.test.tsx > two (last reported running)");
    expect(write.mock.calls[0][0]).toContain("done.test.tsx > done (last reported finished)");
    write.mockRestore();
  });

  it("handles cyclic error causes and a disconnect before any file reports", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    const error: { cause?: unknown } = {};
    error.cause = error;
    reporter.onTestRunStart();
    reporter.onTestRunEnd([], [error]);
    expect(write).not.toHaveBeenCalled();

    reporter.onTestRunStart();
    reporter.onTestRunEnd([], [{ message: "[vitest] Browser connection was closed while running tests." }] as never);
    expect(write.mock.calls[0][0]).toContain("no file or test");
    write.mockRestore();
  });

  it("retains the named file's last test even if another file in that project is running", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const reporter = new OuroBrowserReporter();
    reporter.onTestRunStart();
    reporter.onTestCaseReady(testCase("ouro-chromium", "app/badge.test.tsx", "badge"));
    reporter.onTestModuleEnd(module("ouro-chromium", "app/badge.test.tsx"));
    reporter.onTestCaseReady(testCase("ouro-chromium", "badge.test.tsx", "other badge"));
    reporter.onTestModuleEnd(module("ouro-chromium", "badge.test.tsx"));
    reporter.onTestCaseReady(testCase("ouro-chromium", "app/button.test.tsx", "button"));
    reporter.onTestRunEnd([], [{
      message: "Failed to run the test /work/app/badge.test.tsx.",
      cause: { message: "[vitest] Browser connection was closed while running tests." },
    }] as never);

    expect(write.mock.calls[0][0]).toContain("app/badge.test.tsx > badge");
    expect(write.mock.calls[0][0]).toContain("app/button.test.tsx > button");
    expect(write.mock.calls[0][0]).not.toContain("other badge");
    write.mockRestore();
  });

  it("reports the lowest sampled host free memory and its time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const free = vi.fn().mockReturnValueOnce(4 * 1024 ** 3).mockReturnValueOnce(2 * 1024 ** 3).mockReturnValue(3 * 1024 ** 3);
    const reporter = new OuroBrowserReporter(free);
    reporter.onTestRunStart();
    vi.advanceTimersByTime(2000);
    reporter.onTestRunEnd([], [{ message: "[vitest] Browser connection was closed while running tests." }] as never);
    expect(write.mock.calls[0][0]).toContain("Lowest sampled host free memory: 2.0");
    expect(write.mock.calls[0][0]).toContain("2026-01-01T00:00:01.000Z");
    write.mockRestore();
    vi.useRealTimers();
  });
});
