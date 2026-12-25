// A release replaces the site's files, so a page that was already open can't load code it hasn't
// used yet. React Router answers by reloading the page, which would drop what somebody typed. The
// report dialog posts to /moderation, whose code a recipe page doesn't hold, so refusing that file
// is what a release looks like from here. No report is ever sent.
import type { Page } from "@playwright/test";
import { test, expect, type ExpectConsoleError } from "./support/journey";
import { personaStorageStatePath } from "./support/personas";

test.use({ storageState: personaStorageStatePath("friend") });

const CODE = /\/assets\/moderation-[^/]*\.js/;
const TYPED = "Links to a shop in every step";

/** Types a report on a recipe page and sends it, with the code it needs gone. */
async function reportAfterARelease(page: Page, expectConsoleError: ExpectConsoleError) {
  await page.route(CODE, (route) => route.fulfill({ status: 404, body: "" }));
  expectConsoleError(/Error loading route module/);
  expectConsoleError(/dynamically imported module|Importing a module script failed/);
  expectConsoleError(/404/, { url: CODE, optional: true });

  await page.goto("/recipes/qa-kitchen-recipe-lemon-rice");
  await page.getByTestId("recipe-header-report-action").click();
  const report = page.getByRole("dialog", { name: "Report this recipe" });
  await report.getByRole("radio", { name: "Spam" }).click();
  const details = report.getByLabel("Anything else (optional)");
  await details.fill(TYPED);
  const refused = page.waitForRequest(CODE);
  await report.getByRole("button", { name: "Send report" }).click();
  await refused;
  return { report, details };
}

test("a report typed before a release is still there after it, with a button to reload", async ({ page, expectConsoleError }, testInfo) => {
  const { report, details } = await reportAfterARelease(page, expectConsoleError);
  await expect(page.getByText("Spoonjoy was updated", { exact: true })).toBeVisible();
  await expect(details).toHaveValue(TYPED);
  await testInfo.attach("release-while-typing", { body: await page.screenshot(), contentType: "image/png" });

  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(report).toBeHidden();
});

test("without that offer, the page reloads by itself and the report is gone", async ({ page, expectConsoleError }) => {
  await page.addInitScript(() => window.addEventListener("spoonjoy:reload-needed", (event) => event.stopImmediatePropagation()));
  const { report } = await reportAfterARelease(page, expectConsoleError);
  await expect(report).toBeHidden();
  await expect(page.getByText("Spoonjoy was updated", { exact: true })).toBeHidden();
});
