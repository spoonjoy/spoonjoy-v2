// Opening the "Download my data" address signed out, on both devices: signing in, or making an
// account, brings the file and leaves the person on Account settings, where the same download is.
import { readFile } from "node:fs/promises";
import type { Download, Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { requiredLabel } from "./support/forms";
import { waitForHydration } from "./support/navigation";
import { persona } from "./support/personas";
import { createDisposableJourneyUser, fillSecret } from "./support/secret";
import { enterMailedCode, submitSignUp } from "./support/sign-up";

async function expectAccountFile(download: Download, username: string) {
  expect(download.suggestedFilename()).toMatch(/^spoonjoy-.+-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(exported.account.username).toBe(username);
}

async function expectSettled(page: Page) {
  await expect(page).toHaveURL(/\/account\/settings\?section=your-data&download=[0-9a-f-]+#your-data$/);
  await expect(page.getByRole("heading", { level: 1, name: "Account settings", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download my data", exact: true })).toBeVisible();
}

test.describe("Opening the account download signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("signing in brings the file, once, and ends on Account settings", async ({ page, expectAccessible }) => {
    const user = persona("newbie");
    const downloads: Download[] = [];
    page.on("download", (download) => downloads.push(download));

    await page.goto("/account/export");
    await expect(page).toHaveURL(/\/login\?redirectTo=/);
    await waitForHydration(page);
    await page.getByLabel("Username or email").fill(user.username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), user.password);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click(),
    ]);
    await expectAccountFile(download, user.username);
    await expectSettled(page);
    // Keyboard and screen-reader users start where the page scrolled to.
    await expect(page.locator("#your-data")).toBeFocused();
    await expectAccessible();

    // The page before is the sign-in page, which sends somebody signed in straight on: the same request, so no second file.
    await page.goBack();
    await expectSettled(page);
    await waitForHydration(page);

    // Leaving and coming back doesn't download the file again.
    await page.goto("/recipes");
    await page.goBack();
    await waitForHydration(page);
    await expectSettled(page);

    // Reloading the page they ended on doesn't download the file again.
    await page.reload();
    await waitForHydration(page);
    await expectSettled(page);
    expect(downloads).toHaveLength(1);
  });

  test("making an account brings its file and ends on Account settings @mutates", async ({ page, verifyAfterReload }) => {
    const user = createDisposableJourneyUser();
    await page.goto("/account/export");
    await expect(page).toHaveURL(/\/login\?redirectTo=/);
    await waitForHydration(page);
    await page.getByRole("main").getByRole("link", { name: "Sign up", exact: true }).click();
    await expect(page).toHaveURL(/\/signup\?redirectTo=/);
    await submitSignUp(page, user);
    const [download] = await Promise.all([page.waitForEvent("download"), enterMailedCode(page, user.email)]);
    await expectAccountFile(download, user.username);
    await verifyAfterReload(async () => {
      await expectSettled(page);
    });
  });
});
