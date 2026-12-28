import { readFile } from "node:fs/promises";
import { test, expect } from "./support/journey";
import { requiredLabel } from "./support/forms";
import { waitForHydration } from "./support/navigation";
import { persona } from "./support/personas";
import { createDisposableJourneyUser, fillSecret } from "./support/secret";

test.describe("Account export after authentication", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("signing in downloads the account file @mutates", async ({ page, verifyAfterReload }) => {
    const user = persona("newbie");
    await page.goto("/account/export");
    await expect(page).toHaveURL(/\/login\?redirectTo=%2Faccount%2Fexport$/);
    await waitForHydration(page);
    await page.getByLabel("Username or email").fill(user.username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), user.password);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^spoonjoy-.+-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
    expect(exported.account.username).toBe(user.username);

    await page.goto("/account/settings");
    await verifyAfterReload(async () => {
      await expect(page).toHaveURL(/\/account\/settings$/);
    });
  });

  test("signing up downloads the new account file @mutates", async ({ page, verifyAfterReload }) => {
    const user = createDisposableJourneyUser();
    await page.goto("/account/export");
    await expect(page).toHaveURL(/\/login\?redirectTo=%2Faccount%2Fexport$/);
    await page.getByRole("main").getByRole("link", { name: "Sign up", exact: true }).click();
    await expect(page).toHaveURL(/\/signup\?redirectTo=%2Faccount%2Fexport$/);
    await waitForHydration(page);
    await page.getByLabel(requiredLabel("Email"), { exact: true }).fill(user.email);
    await page.getByLabel(requiredLabel("Username"), { exact: true }).fill(user.username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), user.password);
    await fillSecret(page.getByLabel(requiredLabel("Confirm password"), { exact: true }), user.password);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("main").getByRole("button", { name: "Sign up", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^spoonjoy-.+-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
    expect(exported.account.username).toBe(user.username);

    await page.goto("/account/settings");
    await verifyAfterReload(async () => {
      await expect(page).toHaveURL(/\/account\/settings$/);
    });
  });
});
