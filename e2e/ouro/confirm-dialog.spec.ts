import { expect, test } from "../ouro-fixtures";
import { holdClock, openStory } from "./story";

test("Cancel has focus first; confirming shows the busy state, then closes", async ({ page }) => {
  await page.clock.install();
  await openStory(page, "overlays-confirmdialog--destructive");
  await page.getByRole("button", { name: "Delete recipe" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete recipe?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

  const confirm = dialog.getByRole("button", { name: "Delete" });
  // The story's action takes 1.2s of the page's clock, which stands still while the spec reads the busy state.
  await holdClock(page);
  await confirm.click();
 
  await expect(confirm).toHaveAttribute("aria-busy", "true");
  await page.clock.resume();
  await expect(dialog).toBeHidden({ timeout: 5000 });
});

test("stays open when the Enter that opened it is held down, and a fresh Enter presses Cancel", async ({ page }) => {
  await openStory(page, "overlays-confirmdialog--destructive");
  const trigger = page.getByRole("button", { name: "Delete recipe", includeHidden: true }).first();
  await trigger.focus();
  await page.keyboard.down("Enter");
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(cancel).toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("an outside press does not dismiss it", async ({ page }) => {
  await openStory(page, "overlays-confirmdialog--destructive");
  await page.getByRole("button", { name: "Delete recipe" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete recipe?" });
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();
});

test("a failing action keeps it open with the error", async ({ page }) => {
  await openStory(page, "overlays-confirmdialog--failing-action");
  await page.getByRole("button", { name: "Leave cookbook" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Leave cookbook?" });
  await dialog.getByRole("button", { name: "Leave" }).click();
  await expect(dialog.getByText("You're offline. Try again.")).toBeVisible();
  await expect(dialog).toBeVisible();
});
