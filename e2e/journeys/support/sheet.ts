import type { Locator } from "@playwright/test";

/** Clicks `target` in `sheet` once. */
export async function clickInSheet(sheet: Locator, target: Locator) {
  void sheet;
  await target.click();
}
