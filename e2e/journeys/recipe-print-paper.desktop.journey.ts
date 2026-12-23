// The printed recipe on paper, in desktop Chrome (the browser that saves a page as PDF), signed out so it is the
// default layout: qa_kitchen_friend's seeded weeknight curry (8 steps) prints on one Letter sheet and one A4 sheet, and
// the long lasagne (14 steps) flows onto more sheets with every step kept whole, its heading with its amounts. Each PDF
// is attached for review. Read-only.
import { test, expect } from "./support/journey";
import type { Page } from "@playwright/test";
import { waitForHydration } from "./support/navigation";

const CURRY = "/recipes/qa-kitchen-recipe-chickpea-curry";
const LASAGNE = "/recipes/qa-kitchen-recipe-lasagne";

// Chrome writes one "/Type /Page" object per sheet (and one "/Type /Pages" tree, which this skips).
function sheetCount(pdf: Buffer): number {
  return pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-z])/g)?.length ?? 0;
}

async function printed(page: Page, path: string) {
  await page.goto(path);
  await waitForHydration(page);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("recipe-print-page").getByRole("heading", { level: 2, name: "Mise en place", exact: true, includeHidden: true })).toBeVisible();
}

test.describe("The printed recipe on paper", () => {
  test("a weeknight recipe prints on one Letter sheet and one A4 sheet", async ({ page }, testInfo) => {
    await printed(page, CURRY);
    const letter = await page.pdf({ format: "Letter", preferCSSPageSize: true });
    const a4 = await page.pdf({ format: "A4", preferCSSPageSize: true });
    await testInfo.attach("curry-letter.pdf", { body: letter, contentType: "application/pdf" });
    await testInfo.attach("curry-a4.pdf", { body: a4, contentType: "application/pdf" });
    expect(sheetCount(letter)).toBe(1);
    expect(sheetCount(a4)).toBe(1);
  });

  test("a long recipe flows onto more sheets and keeps each step whole", async ({ page }, testInfo) => {
    await printed(page, LASAGNE);
    const steps = page.getByTestId("recipe-print-page").getByRole("heading", { level: 3, includeHidden: true });
    await expect(steps).toHaveCount(14);
    // Every step block (its heading, amounts and method) avoids a sheet break inside it.
    const breaks = await page.getByTestId("recipe-print-page").evaluate((root) =>
      [...root.querySelectorAll("h3")].map((heading) => getComputedStyle(heading.parentElement!).breakInside),
    );
    expect(breaks).toEqual(Array(14).fill("avoid"));
    const letter = await page.pdf({ format: "Letter", preferCSSPageSize: true });
    const a4 = await page.pdf({ format: "A4", preferCSSPageSize: true });
    await testInfo.attach("lasagne-letter.pdf", { body: letter, contentType: "application/pdf" });
    await testInfo.attach("lasagne-a4.pdf", { body: a4, contentType: "application/pdf" });
    expect(sheetCount(letter)).toBeGreaterThan(1);
    expect(sheetCount(a4)).toBeGreaterThan(1);
  });
});
