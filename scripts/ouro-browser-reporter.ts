import { freemem, totalmem } from "node:os";
import type { Reporter, TestCase, TestModule } from "vitest/node";

type Entry = { project: string; file: string; test?: string; state?: "running" | "finished" };

function isPageLoss(error: unknown): boolean {
  const seen = new Set<object>();
  while (typeof error === "object" && error !== null && !seen.has(error)) {
    seen.add(error);
    const current = error as { code?: unknown; message?: unknown; cause?: unknown };
    if (current.code === "VITEST_BROWSER_CONNECTION_CLOSED" ||
        (typeof current.message === "string" && current.message.includes("Browser connection was closed while running tests"))) return true;
    error = current.cause;
  }
  return false;
}

export default class OuroBrowserReporter implements Reporter {
  private active = new Map<string, Entry>();
  private last = new Map<string, Entry>();
  private least = { free: 0, at: 0 };
  private timer?: ReturnType<typeof setInterval>;

  onTestRunStart() {
    this.active.clear();
    this.last.clear();
    this.least = { free: freemem(), at: Date.now() };
    this.timer = setInterval(() => {
      const free = freemem();
      if (free < this.least.free) this.least = { free, at: Date.now() };
    }, 1000);
    this.timer.unref();
  }

  private key(testModule: TestModule) {
    return `${testModule.project.name}\0${testModule.relativeModuleId}`;
  }

  onTestModuleStart(testModule: TestModule) {
    const entry = { project: testModule.project.name, file: testModule.relativeModuleId };
    this.active.set(this.key(testModule), entry);
    this.last.set(entry.project, entry);
  }

  onTestModuleEnd(testModule: TestModule) {
    this.active.delete(this.key(testModule));
  }

  private record(testCase: TestCase, state: "running" | "finished") {
    const entry = {
      project: testCase.module.project.name,
      file: testCase.module.relativeModuleId,
      test: testCase.fullName,
      state,
    };
    this.active.set(this.key(testCase.module), entry);
    this.last.set(entry.project, entry);
  }

  onTestCaseReady(testCase: TestCase) {
    this.record(testCase, "running");
  }

  onTestCaseResult(testCase: TestCase) {
    this.record(testCase, "finished");
  }

  onTestRunEnd(_modules: ReadonlyArray<TestModule>, errors: ReadonlyArray<unknown>) {
    clearInterval(this.timer);
    if (!errors.some(isPageLoss)) return;
    const entries = [...this.active.values()];
    const projects = new Set(entries.map(({ project }) => project));
    for (const [project, entry] of this.last) if (!projects.has(project)) entries.push(entry);
    const details = entries.map(({ project, file, test, state }) =>
      `${project}: ${file}${test ? ` > ${test} (last reported ${state})` : " (no test reported)"}`,
    );
    const memory = (this.least.free / 1024 ** 3).toFixed(1);
    const total = (totalmem() / 1024 ** 3).toFixed(1);
    process.stderr.write(
      `[ouro] Browser connection lost. Last reported: ${details.join("; ") || "no file or test"}. ` +
      `A test may have started without being reported. Lowest sampled host free memory: ${memory} of ${total} GiB at ${new Date(this.least.at).toISOString()}.\n`,
    );
  }
}
