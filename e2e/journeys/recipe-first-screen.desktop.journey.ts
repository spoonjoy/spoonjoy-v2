// The recipe page's first screen on a wide window lets the cook start: the cover, the title and Cook, with step 1's
// ingredients and its method in view together, as spoonjoy-apple shows the recipe on an iPad held on its side (its
// parity-recipe-ipad-landscape shot). The two windows are the parity capture's desktop and the iPad on its side
// (parity.desktop.journey.ts). Read-only, as the chef, with nothing scrolled. Desktop Chrome only: each describe sets
// its own window. Narrow windows keep the phone layout, which this doesn't touch.
import { test, expect } from "./support/journey";
import type { Page, TestInfo } from "@playwright/test";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

const LEMON_RICE = "/recipes/qa-kitchen-recipe-lemon-rice";

async function expectFirstScreenStartsTheCook(page: Page, testInfo: TestInfo) {
  await page.goto(LEMON_RICE);
  await waitForHydration(page);
  await expect(page.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY), "the page opens at its top").toBe(0);

  const stepOne = page.locator("#step-1");
  const shot = testInfo.outputPath(`recipe-first-screen-${testInfo.titlePath.at(-2)?.replace(/\W+/g, "-")}.png`);
  await page.screenshot({ path: shot });
  await testInfo.attach("first screen", { path: shot, contentType: "image/png" });

  await expect(page.getByTestId("recipe-image").or(page.getByTestId("recipe-image-placeholder")), "the cover").toBeInViewport();
  await expect(page.getByRole("link", { name: "Cook mode", exact: true }), "Cook").toBeInViewport({ ratio: 1 });
  await expect(stepOne.getByRole("heading", { name: "Cook the rice", exact: true }), "step 1's title").toBeInViewport({ ratio: 1 });
  await expect(stepOne.getByRole("checkbox", { name: "jasmine rice", exact: true }), "step 1's first ingredient").toBeInViewport({ ratio: 1 });
  await expect(stepOne.getByText("Simmer rice in stock until tender.", { exact: true }), "step 1's method").toBeInViewport({ ratio: 1 });
}

/**
 * A browser draws the page as it arrives, so the steps section must have its place and width before its steps are there
 * (#1206: it was narrow until they came, then moved). Taking away what comes after mise en place, then the heading,
 * leaves what an earlier paint draws.
 */
async function expectNothingMovesAsTheStepsArrive(page: Page) {
  const places = () => page.evaluate(() => ["#steps", ".sj-steps-opening", "[data-testid=cook-mise-en-place]"].map((selector) => {
    const box = document.querySelector(selector)!.getBoundingClientRect();
    return { selector, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width) };
  }));
  const arrived = await places();
  await page.evaluate(() => {
    const opening = document.querySelector(".sj-steps-opening")!;
    while (opening.nextSibling) opening.nextSibling.remove();
  });
  expect(await places(), "before the steps arrive").toEqual(arrived);
  await page.evaluate(() => document.querySelector(".sj-steps-opening")!.lastElementChild!.remove());
  expect(await places(), "before the Steps heading arrives").toEqual(arrived);
}

test.describe("The recipe page on a desktop window, 1440 x 900", () => {
  test.use({ viewport: { width: 1440, height: 900 }, storageState: personaStorageStatePath("chef") });

  test("opens on the cover and Cook with step 1's ingredients and method in view", async ({ page }, testInfo) => {
    await expectFirstScreenStartsTheCook(page, testInfo);
    await expectNothingMovesAsTheStepsArrive(page);
  });
});

test.describe("The recipe page on an iPad on its side, 1376 x 1032", () => {
  test.use({
    viewport: { width: 1376, height: 1032 },
    screen: { width: 1376, height: 1032 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    storageState: personaStorageStatePath("chef"),
  });

  test("opens on the cover and Cook with step 1's ingredients and method in view", async ({ page }, testInfo) => {
    await expectFirstScreenStartsTheCook(page, testInfo);
    await expectNothingMovesAsTheStepsArrive(page);
  });
});
