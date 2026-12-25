// The app's service worker, on both devices: once it runs, a page opened with no connection is
// Spoonjoy's offline page rather than the browser's error. Every other journey blocks service
// workers (playwright.journeys.config.ts says why), so this one turns them on.
import { test, expect } from "./support/journey";

test.use({ serviceWorkers: "allow", storageState: { cookies: [], origins: [] } });

test("a page opened offline is Spoonjoy's offline page", async ({ page, context }) => {
  await page.goto("/login");
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await context.setOffline(true);
  await page.goto("/recipes");

  await expect(page.getByRole("heading", { level: 1, name: "You're offline", exact: true })).toBeVisible();
});
