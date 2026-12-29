// Cook mode on narrow phones, signed out, at the usual text size and at twice it, as a browser set to larger text
// shows it: the step's words, its ingredients, their amounts, the scale and the unit choices stay on screen, and no word breaks.
import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

const CURRY = "/recipes/qa-kitchen-recipe-chickpea-curry";
const PHONE_WIDTHS = [320, 360, 375, 390];

/** What runs past the side of the step or its ingredients card, which words break, and whether the scale shows. */
function misfits(page: Page) {
  return page.getByTestId("cook-mode-pager").evaluate((pager) => {
    // The recipe's name may end in an ellipsis, but its words and the count keep a line of their own when the buttons crowd them.
    const header = pager.parentElement!.querySelector("header")!;
    const buttons = [...header.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
    const found = pager.scrollWidth > pager.clientWidth ? [`the page scrolls sideways by ${pager.scrollWidth - pager.clientWidth}px`] : [];
    for (const line of header.querySelectorAll("h1, p")) {
      const range = document.createRange();
      range.selectNodeContents(line);
      const [words, box] = [range.getBoundingClientRect(), line.getBoundingClientRect()];
      const name = line.textContent;
      if (line.tagName === "P" && words.height > box.width) found.push(`"${name}" is a column of words`);
      if (box.width < header.clientWidth / 3) found.push(`"${name}" has under a third of the header`);
      if (line.tagName === "P" && buttons.some((button) => words.right > button.left && words.left < button.right && words.bottom > button.top && words.top < button.bottom)) found.push(`"${name}" runs under a button`);
    }
    const parts = [...pager.querySelectorAll("article p:not([role]), [data-slot='checklist-label'], [data-slot='checklist-value'], [role='radiogroup'] label, [role='radiogroup'] [role='radio']")];
    for (const part of parts) {
      const card = part.closest("[data-testid='cook-mode-pager'] > *")!.getBoundingClientRect();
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
    const scale = pager.querySelector("input[inputmode]");
    if (!scale || scale.clientWidth < 1 || scale.scrollWidth > scale.clientWidth) found.push("the scale's number has no room");
    return found;
  });
}

async function expectToFitEachPhone(page: Page, testInfo: TestInfo, rootPx: number) {
  await page.goto(CURRY);
  await waitForHydration(page);
  await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });
  // Taller than a phone, so the screenshots show the whole step.
  await page.setViewportSize({ width: 320, height: 3200 });
  await page.getByTestId("recipe-header-cook-action").click();
  const panel = page.getByTestId("cook-mode-panel");
  // Step 2 has a timer, and the longest ingredient word that fits a 320px phone at twice the text size: "vegetable".
  await panel.getByRole("button", { name: "Next step" }).click();
  await expect(panel.getByRole("checkbox", { name: "vegetable oil", exact: true })).toBeVisible();
  // The last of the unit choices was the one off the screen.
  await panel.getByRole("radio", { name: "Imperial", exact: true }).click();
  await expect(panel.getByRole("radio", { name: "Imperial", exact: true })).toBeChecked();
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
