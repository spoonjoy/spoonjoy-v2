// Opening the "Download my data" address signed out and making an account. It runs on iPhone only,
// to keep the run's sign-ins under QA's limit; account-export.journey.ts signs in on both devices.
import { test, expect } from "./support/journey";
import { expectAccountFile, expectSettled } from "./support/account-export";
import { waitForHydration } from "./support/navigation";
import { createDisposableJourneyUser } from "./support/secret";
import { enterMailedCode, submitSignUp } from "./support/sign-up";

test.describe("Opening the account download without an account", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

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
