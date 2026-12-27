// Cook mode on narrow phones, signed out, at the usual text size and at twice it, as a browser set to larger text
// shows it: the step's ingredients, their amounts and the unit choices stay on screen, and no name breaks inside a word.
import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

const LASAGNE = "/recipes/qa-kitchen-recipe-lasagne";
const PHONE_WIDTHS = [320, 360, 375, 390];

/** What runs past the side of the step's ingredients card, and which ingredient names break inside a word. */
function misfits(page: Page) {
  return page.getByTestId("cook-mode-pager").evaluate((pager) => {
    const found = pager.scrollWidth > pager.clientWidth ? [`the page scrolls sideways by ${pager.scrollWidth - pager.clientWidth}px`] : [];
    const parts = [...pager.querySelectorAll("[data-slot='checklist-label'], [data-slot='checklist-value'], [role='radiogroup'] label, [role='radiogroup'] [role='radio']")];
    for (const part of parts) {
      const card = part.closest("[data-testid='cook-mode-pager'] > div")!.getBoundingClientRect();
      const text = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while (text.nextNode()) {
        const node = text.currentNode as Text;
        for (const word of node.data.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const boxes = [...range.getClientRects()].filter((box) => box.width > 1);
          if (boxes.some((box) => box.left < card.left || box.right > card.right)) found.push(`"${word[0]}" runs past the card`);
          if (new Set(boxes.map((box) => Math.round(box.top))).size > 1) found.push(`"${word[0]}" breaks inside the word`);
        }
      }
    }
    return found;
  });
}

async function expectToFitEachPhone(page: Page, testInfo: TestInfo, rootPx: number) {
  await page.goto(LASAGNE);
  await waitForHydration(page);
  await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });
  // Taller than a phone, so the screenshots show the whole step.
  await page.setViewportSize({ width: 320, height: 3200 });
  await page.getByTestId("recipe-header-cook-action").click();
  const panel = page.getByTestId("cook-mode-panel");
  const next = panel.getByRole("button", { name: "Next step" });
  // Step 6 has the longest names, "chopped tomatoes" among them.
  await next.click();
  await next.click();
  await next.click();
  await next.click();
  await next.click();
  await expect(panel.getByRole("heading", { name: "Simmer the ragù" })).toBeVisible();
  // The last of the unit choices was the one off the screen; its amounts are the longest too.
  await panel.getByRole("radio", { name: "Imperial", exact: true }).click();
  await expect(panel.getByRole("radio", { name: "Imperial", exact: true })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "chopped tomatoes", exact: true })).toBeVisible();
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 3200 });
    await testInfo.attach(`cook-mode-${width}-text-${rootPx}`, { body: await panel.screenshot(), contentType: "image/png" });
    // Soft, so one failure still shows the other widths.
    await expect.soft.poll(() => misfits(page), `what doesn't fit at ${width}px`).toEqual([]);
  }
}

test("cook mode fits narrow phones at the usual text size", async ({ page }, testInfo) => {
  await expectToFitEachPhone(page, testInfo, 16);
});

test("cook mode fits narrow phones at twice the text size", async ({ page }, testInfo) => {
  await expectToFitEachPhone(page, testInfo, 32);
});
