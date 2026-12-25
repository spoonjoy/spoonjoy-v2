import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.SPOONJOY_JOURNEYS_BASE_URL;
if (!baseURL) throw new Error("SPOONJOY_JOURNEYS_BASE_URL is required; journeys run only against QA in CI.");

// The HX census runs alone before the other journeys (AGENTS.md, "The HX census"), as its own
// Playwright run, so it writes its report and results to its own directories.
const reportFolder = process.env.SPOONJOY_JOURNEYS_REPORT_DIR || "journeys-report";
const outputDir = process.env.SPOONJOY_JOURNEYS_RESULTS_DIR || "test-results";

export default defineConfig({
  testDir: "./e2e/journeys",
  outputDir,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  failOnFlakyTests: true,
  workers: 2,
  timeout: 60_000,
  // An expectation waits up to 15 s, not Playwright's 5 s default. A run's QA stack is a fresh
  // Cloudflare D1 database and cook-session Durable Object, and their storage sometimes holds
  // every call for 4 to 13 s on no CPU (issue #575; slowCalls in worker-tail-summary.json), so a
  // page waiting on one of those answers was failed at 5 s although it arrived. A journey checks
  // what the app does, not how fast Cloudflare answers, and the Journeys log still warns on every
  // request over 5 s (the "Stop QA Worker tail and summarise it" step).
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: reportFolder }]],
  use: {
    baseURL,
    // Once the app's service worker controls a page, WebKit sends the page's requests past
    // Playwright's routes, so support/app-ready.ts never saw the ones Cloudflare lost and could not
    // send them again (Journeys run 51730173241, #774). service-worker.journey.ts keeps it on.
    serviceWorkers: "block",
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "personas", testMatch: /(personas|scratch\/\d+-[a-z0-9-]+)\.setup\.ts/, use: { ...devices["Desktop Chrome"] } },
    // A plain *.journey.ts runs on both devices. *.desktop.journey.ts / *.mobile.journey.ts
    // route to one device only; check:journeys still scans them (they end in .journey.ts).
    {
      name: "iphone-webkit",
      testMatch: /\.journey\.ts/,
      testIgnore: /\.desktop\.journey\.ts$/,
      dependencies: ["personas"],
      use: { ...devices["iPhone 15"] },
    },
    {
      name: "desktop-chrome",
      testMatch: /\.journey\.ts/,
      testIgnore: /\.mobile\.journey\.ts$/,
      dependencies: ["personas"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
