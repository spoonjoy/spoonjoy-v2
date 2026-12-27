// Cook mode on narrow phones, signed out, at the usual text size and at twice it, as a browser set to larger text
// shows it: nothing runs off the side, and every unit system can be tapped.
import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

const LASAGNE = "/recipes/qa-kitchen-recipe-lasagne";
const PHONE_WIDTHS = [320, 360, 375, 390];

async function openCookMode(page: Page) {
  await page.goto(LASAGNE);
  await waitForHydration(page);
  await page.getByTestId("recipe-header-cook-action").click();
  await expect(page.getByTestId("cook-mode-panel")).toBeVisible();
}

async function expectToFitEachPhone(page: Page, testInfo: TestInfo, rootPx: number) {
  await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });
  const pager = page.getByTestId("cook-mode-pager");
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => pager.evaluate((box) => box.scrollWidth - box.clientWidth), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    const imperial = (await pager.getByText("Imperial", { exact: true }).boundingBox())!;
    // Soft, so one failure still shows the other widths.
    expect.soft(imperial.x, `Imperial's left edge at ${width}px`).toBeGreaterThanOrEqual(0);
    expect.soft(imperial.x + imperial.width, `Imperial's right edge at ${width}px`).toBeLessThanOrEqual(width);
    await testInfo.attach(`cook-mode-${width}-text-${rootPx}`, { body: await pager.screenshot(), contentType: "image/png" });
  }
}

test("cook mode fits narrow phones at the usual text size", async ({ page }, testInfo) => {
  await openCookMode(page);
  await expectToFitEachPhone(page, testInfo, 16);
});

test("cook mode fits narrow phones at twice the text size", async ({ page }, testInfo) => {
  await openCookMode(page);
  await expectToFitEachPhone(page, testInfo, 32);
});
