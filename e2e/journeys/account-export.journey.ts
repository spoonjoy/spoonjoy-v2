// Opening the "Download my data" address signed out, on both devices: signing in brings the file
// and leaves the person on Account settings, where the same download is. Making an account is in
// account-export.mobile.journey.ts.
import type { Download } from "@playwright/test";
import { test, expect } from "./support/journey";
import { expectAccountFile, expectSettled } from "./support/account-export";
import { requiredLabel } from "./support/forms";
import { waitForHydration } from "./support/navigation";
import { persona } from "./support/personas";
import { fillSecret } from "./support/secret";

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
});
