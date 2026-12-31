import { expect, test } from "../ouro-fixtures";
import { openStory } from "./story";

test("a page header is the page's h1 with its actions beside it where they fit and under it, in line with it, where they don't", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openStory(page, "layout-pageheader--in-context");
  const title = page.getByRole("heading", { level: 1, name: "Harbor survey" });
  await expect(title).toBeVisible();
  const share = page.getByRole("button", { name: "Share" });
  const box = async () => ({ title: (await title.boundingBox())!, share: (await share.boundingBox())! });
  const wide = await box();
  expect(wide.share.x).toBeGreaterThan(wide.title.x + wide.title.width - 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => {
    const now = await box();
    return now.share.x - now.title.x - now.title.width;
  }).toBeGreaterThan(-1);
  const phone = await box();
  expect(phone.share.y).toBeLessThan(phone.title.y + phone.title.height);
  await page.setViewportSize({ width: 280, height: 844 });
  await expect.poll(async () => { const now = await box(); return now.share.y - now.title.y - now.title.height; }).toBeGreaterThanOrEqual(0);
  const narrow = await box();
  expect(Math.abs(narrow.share.x - narrow.title.x)).toBeLessThanOrEqual(1);
});
