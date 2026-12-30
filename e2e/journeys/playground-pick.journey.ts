import { test, expect } from "./support/journey";

test.describe("Picking an operation in the API playground", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 393, height: 660 } });

    // The list sits thousands of pixels below the operation it opens, so a tap has to go there itself.
    // ROADMAP: not something new: checks a fix
    test("a tap shows the operation it opened, and arrow keys stay in the list", async ({ page, expectAccessible }) => {
      await page.goto("/developers/playground");
      const operations = page.getByRole("region", { name: "Operations", exact: true });
      const profile = operations.getByRole("radio", { name: "Read the authenticated account profile", exact: true });
      const profileCard = operations.getByText("Read the authenticated account profile", { exact: true });
      const profileHeading = page.getByRole("heading", { level: 2, name: "Read the authenticated account profile", exact: true });

      await profileCard.click();
      await expect(profileHeading).toBeInViewport({ ratio: 1 });
      await expect(profileHeading).toBeFocused();
      await expectAccessible();

      const back = page.getByRole("button", { name: "Back to operations", exact: true });
      await expect(back).toBeInViewport({ ratio: 1 });
      await back.click();
      await expect(profile).toBeFocused();
      await expect(profileCard).toBeInViewport({ ratio: 1 });

      // Tapping the card already chosen goes there again.
      await profileCard.click();
      await expect(profileHeading).toBeInViewport({ ratio: 1 });
      await expect(profileHeading).toBeFocused();
      await back.click();
      await expect(profile).toBeFocused();

      await page.keyboard.press("ArrowDown");
      await expect(profile).not.toBeChecked();
      await expect(operations.locator("input:focus")).toBeChecked();
      const pickedHeading = page.locator("form").filter({ has: operations }).getByRole("heading", { level: 2 }).first();
      await expect(pickedHeading).not.toHaveText("Read the authenticated account profile");
      await expect(pickedHeading).not.toBeInViewport();

      const go = operations.getByRole("button", { name: "Go to this operation", exact: true });
      await go.focus();
      await page.keyboard.press("Enter");
      await expect(pickedHeading).toBeInViewport({ ratio: 1 });
      await expect(pickedHeading).toBeFocused();
    });
  });

  test.describe("on a small laptop", () => {
    test.use({ viewport: { width: 1100, height: 660 } });

    // ROADMAP: not something new: checks a fix
    test("a tap brings the operation's name below the top bar", async ({ page }) => {
      await page.goto("/developers/playground");
      const operations = page.getByRole("region", { name: "Operations", exact: true });
      await operations.getByText("Read the authenticated account profile", { exact: true }).click();
      const heading = page.getByRole("heading", { level: 2, name: "Read the authenticated account profile", exact: true });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
      const barBottom = await page.locator(".sj-desktop-topbar").evaluate((bar) => bar.getBoundingClientRect().bottom);
      expect(barBottom).toBeGreaterThan(0);
      await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThanOrEqual(barBottom);
    });
  });

  test.describe("on a wide screen", () => {
    test.use({ viewport: { width: 1440, height: 660 } });

    // ROADMAP: not something new: checks a fix
    test("a pick beside the operation leaves the focus in the list", async ({ page }) => {
      await page.goto("/developers/playground");
      const operations = page.getByRole("region", { name: "Operations", exact: true });
      const profile = operations.getByRole("radio", { name: "Read the authenticated account profile", exact: true });
      const profileHeading = page.getByRole("heading", { level: 2, name: "Read the authenticated account profile", exact: true });

      await profile.press("Space");
      await expect(profile).toBeChecked();
      await expect(profileHeading).toBeVisible();
      await expect(profile).toBeFocused();
      await expect(operations.getByRole("button", { name: "Go to this operation", exact: true })).toBeHidden();
    });
  });
});
