// The server's page shows its buttons before React can answer them. On a slow phone that takes seconds, and a press in
// that time was dropped without a word (#1845). Here the page's code is held back until the button has been pressed, so
// every press is an early one, on any machine.
import type { Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

test.use({ storageState: personaStorageStatePath("friend") });

/** Opens a page, the recipe unless told another, with its code held back. Returns how to let the code through and wait until the page is ready. */
async function openUnready(page: Page, path = "/recipes/qa-kitchen-recipe-lemon-rice") {
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/assets\/[^/]+\.js(?:\?|$)/, async (route) => {
    await released;
    await route.fallback();
  });
  await page.goto(path, { waitUntil: "commit" });
  return async () => {
    await expect(page.locator("html")).not.toHaveAttribute("data-hydrated");
    release();
    await waitForHydration(page);
  };
}

test("Report, pressed before the page is ready, opens its dialog once it is, even pressed twice", async ({ page }) => {
  const ready = await openUnready(page);
  const report = page.getByTestId("recipe-header-report-action");
  await report.click();
  await report.click();
  await ready();
  await expect(page.getByRole("dialog", { name: "Report this recipe" })).toBeVisible();
});

test("the ⋯ menu, pressed before the page is ready, opens once it is", async ({ page }) => {
  const ready = await openUnready(page);
  await page.getByTestId("recipe-header-more-action").click();
  await ready();
  await expect(page.getByRole("menuitem", { name: "Print and layout", exact: true })).toBeVisible();
});

test("Save, pressed before the page is ready, opens its dialog once it is", async ({ page }) => {
  const ready = await openUnready(page);
  await page.getByTestId("recipe-header-save-action").click();
  await ready();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the scale, pressed before the page is ready, opens once it is", async ({ page }) => {
  const ready = await openUnready(page);
  await page.getByTestId("recipe-serves-trigger").click();
  await ready();
  await expect(page.getByRole("textbox", { name: "Scale", exact: true })).toBeVisible();
});

test("Share, pressed before the page is ready, shares once it is", async ({ page }) => {
  // The browser's own share sheet can't be read from here, so the page is given one that says it was asked.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => { document.title = "Asked to share"; } });
  });
  const ready = await openUnready(page);
  await page.getByTestId("recipe-header-share-action").click();
  await ready();
  await expect(page).toHaveTitle("Asked to share");
});

test("a choice, made before the page is ready, holds once it is and brings its fields", async ({ page }) => {
  const ready = await openUnready(page, "/move-in");
  await page.getByText("From a backup", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "From a backup", exact: true })).toBeChecked();
  await ready();
  await expect(page.getByRole("radio", { name: "From a backup", exact: true })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "Server address" })).toHaveCount(0);
});

test("a choice that comes and goes with another keeps what was chosen last", async ({ page }) => {
  const ready = await openUnready(page, "/move-in");
  await page.getByText("Another Spoonjoy", { exact: true }).click();
  await page.getByText("From a backup", { exact: true }).click();
  await page.getByText("Mealie", { exact: true }).click();
  await ready();
  await expect(page.getByRole("radio", { name: "Mealie", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "From a backup", exact: true })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "Server address" })).toHaveCount(0);
});

test.describe("signed out", () => {
  // Cook mode keeps a signed-in cook's place in their account, and the personas' is left alone.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("Cook, pressed before the page is ready, opens cook mode once it is", async ({ page }) => {
    const ready = await openUnready(page);
    await page.getByTestId("recipe-header-cook-action").click();
    await ready();
    await expect(page.locator("#cook")).toBeVisible();
  });
});
