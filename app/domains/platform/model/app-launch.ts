/** What the launch watch (workers/uptime-monitor) needs to know about one start of a released Apple app. */
export type AppLaunch = {
  outcome: "opened" | "crash_loop";
  platform: "ios" | "macos";
  version: string;
  build: string;
  /** A made-up report, sent to prove that the alert works. */
  test: boolean;
};

/** The launch a native telemetry report tells of, or null when it's about something else or no released build. */
export function appLaunchFrom(report: {
  native_event: string;
  environment: string;
  platform: string | null;
  app_version: string | null;
  build_number: string | null;
  error_type: string | null;
}): AppLaunch | null {
  const test = report.error_type === "launch_crash_loop_test";
  const outcome =
    report.native_event === "launch_completed"
      ? "opened"
      : report.native_event === "bootstrap_failed" && (test || report.error_type === "launch_crash_loop")
        ? "crash_loop"
        : null;
  const { platform, app_version: version, build_number: build } = report;
  if (!outcome || report.environment !== "production" || !version || !build) return null;
  if (platform !== "ios" && platform !== "macos") return null;
  return { outcome, platform, version, build, test };
}
