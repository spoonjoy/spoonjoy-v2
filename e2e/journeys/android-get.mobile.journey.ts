// /get on an Android phone (signed out, read-only): the one "get Spoonjoy" link sends a phone with no app to
// install to "No Android app yet", and the email address after the link's # arrives with it, fills the field and
// leaves the address bar. iPhone project only (the .mobile suffix): WebKit sends no platform hint of its own, so the
// Android user agent set here is all the server sees. android-list.journey.ts covers the page itself on both devices.
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const INVITED = "invited.cook@example.com";

test.describe("Get Spoonjoy on an Android phone", () => {
  test.use({ storageState: { cookies: [], origins: [] }, userAgent: ANDROID });

  test("the get link lands on the Android page with the link's address filled in, and the same after a reload without it", async ({ page }) => {
    await page.goto(`/get#${Buffer.from(INVITED).toString("base64url")}`);
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: "No Android app yet", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Phone or email" })).toHaveValue(INVITED);
    await expect(page).toHaveURL(/\/android$/);

    await page.reload();
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: "No Android app yet", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Phone or email" })).toHaveValue("");
  });

  test("the footer's app link leads there too", async ({ page }) => {
    await page.goto("/roadmap");
    await waitForHydration(page);
    await page.getByRole("contentinfo").getByRole("link", { name: "Spoonjoy for iPhone and iPad", exact: true }).click();
    await expect(page).toHaveURL(/\/android$/);
    await expect(page.getByRole("heading", { level: 1, name: "No Android app yet", exact: true })).toBeVisible();
  });
});
