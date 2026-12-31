// A release replaces the site's files, so a page that was already open can't load code it hasn't
// used yet. React Router answers by reloading the page, which would drop what somebody typed. The
// report dialog posts to /moderation, whose code a recipe page doesn't hold, so refusing that file
// is what a release looks like from here. React Router sends the report only
// once it has that code. The request is held here too, so no report is ever filed: a filed one hides the recipe.
import type { Page } from "@playwright/test";
import { test, expect, type ExpectConsoleError } from "./support/journey";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

test.use({ storageState: personaStorageStatePath("friend") });

const CODE = /\/assets\/moderation-[^/]*\.js/;
const TYPED = "Links to a shop in every step";

const updated = (page: Page) => page.getByRole("region", { name: "Notifications" }).getByRole("dialog", { name: "Spoonjoy was updated", exact: true });

/** Types a report on a recipe page and sends it, with the code it needs gone. */
async function reportAfterARelease(page: Page, expectConsoleError: ExpectConsoleError) {
  await page.route(CODE, (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/moderation.data", () => {});
  expectConsoleError(/Error loading route module/);
  expectConsoleError(/dynamically imported module|Importing a module script failed/);
  // The file is asked for twice: the page checks the connection with it (useSendElsewhere), then React Router loads it.
  expectConsoleError(/404/, { url: CODE, optional: true });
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

test("a report typed before a release is still there after it, and after the reload it offers", async ({ page, expectConsoleError }, testInfo) => {
  const { report, details } = await reportAfterARelease(page, expectConsoleError);
  await expect(updated(page)).toBeVisible();
  await expect(details).toHaveValue(TYPED);
  await testInfo.attach("release-while-typing", { body: await page.screenshot(), contentType: "image/png" });

  await updated(page).getByRole("button", { name: "Reload", exact: true }).click();
  await expect(report).toBeHidden();
  // The page's own reload, unlike page.goto, doesn't wait for the page to be ready for a click.
  await waitForHydration(page);
  await page.getByTestId("recipe-header-report-action").click();
  await expect(details).toHaveValue(TYPED);
});

test("without that offer, the page reloads by itself and closes the report", async ({ page, expectConsoleError }) => {
  await page.addInitScript(() => window.addEventListener("spoonjoy:reload-needed", (event) => event.stopImmediatePropagation()));
  const { report } = await reportAfterARelease(page, expectConsoleError);
  await expect(report).toBeHidden();
  await expect(updated(page)).toBeHidden();
});
