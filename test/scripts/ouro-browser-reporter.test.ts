import { describe, expect, it, vi } from "vitest";
import OuroBrowserReporter from "../../scripts/ouro-browser-reporter";

function module(project: string, file: string) {
  return { project: { name: project }, relativeModuleId: file } as never;
}

function testCase(project: string, file: string, name: string) {
  return { module: module(project, file), fullName: name } as never;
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
    reporter.onTestRunEnd([], [{ code: "VITEST_BROWSER_CONNECTION_CLOSED", message: "page crashed" }] as never);
    expect(write.mock.calls[0][0]).toContain("ouro-touch: input.touch.test.tsx (no test reported)");
    write.mockRestore();
  });
});
