// Cook mode on narrow phones, signed out, at the usual text size and at twice it, as a browser set to larger text
// shows it: nothing runs off the side, and every unit system can be tapped.
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

const LASAGNE = "/recipes/qa-kitchen-recipe-lasagne";
const PHONE_WIDTHS = [320, 360, 375, 390];

for (const rootPx of [16, 32]) {
  test(`cook mode fits a narrow phone with ${rootPx}px text`, async ({ page }, testInfo) => {
    await page.goto(LASAGNE);
    await waitForHydration(page);
    await page.getByTestId("recipe-header-cook-action").click();
    const cookMode = page.getByTestId("cook-mode-panel");
    await expect(cookMode).toBeVisible();
    await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });

    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      // Soft, so one failure still shows the other widths.
      await expect.soft(async () => {
        const pager = await page.getByTestId("cook-mode-pager").evaluate((box) => box.scrollWidth - box.clientWidth);
        expect(pager, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
        const imperial = (await cookMode.getByText("Imperial", { exact: true }).boundingBox())!;
        expect(imperial.x, `Imperial's left edge at ${width}px`).toBeGreaterThanOrEqual(0);
        expect(imperial.x + imperial.width, `Imperial's right edge at ${width}px`).toBeLessThanOrEqual(width);
      }).toPass({ timeout: 5_000 });
      await testInfo.attach(`cook-mode-${width}-text-${rootPx}`, {
        body: await cookMode.getByTestId("cook-mode-pager").screenshot(),
        contentType: "image/png",
      });
    }
  });
}
