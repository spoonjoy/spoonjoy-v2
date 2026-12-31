import { expect, test } from "../ouro-fixtures";
import { closesWithHeldKey, openStory, settledBox, slowDrag } from "./story";

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("stays closed when the Enter that pressed Close is held down, and opens at a fresh press", async ({ page }) => {
    await openStory(page, "overlays-dialog--playground");
    const trigger = page.getByRole("button", { name: "Edit", includeHidden: true }).first();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Edit recipe" });
    await dialog.getByRole("button", { name: "Close" }).focus();
    await closesWithHeldKey(page, "Enter", dialog, trigger);
  });

  test("an app's own button leaves it closed when the Enter that pressed Close is held down, and opens it at a fresh press", async ({ page }) => {
    await openStory(page, "overlays-dialog--controlled");
    const opener = page.getByRole("button", { name: "Open", includeHidden: true });
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Controlled" });
    await dialog.getByRole("button", { name: "Close" }).focus();
    await closesWithHeldKey(page, "Enter", dialog, opener);
  });

  test("opens centered, edits a field, and closes with Escape", async ({ page }) => {
    await openStory(page, "overlays-dialog--playground");
    const trigger = page.getByRole("button", { name: "Edit" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Edit recipe" });
    await expect(dialog).toBeVisible();
    const name = dialog.getByRole("textbox", { name: "Name" });
    await name.fill("Green shakshuka");
    await expect(name).toHaveValue("Green shakshuka");
    const box = (await dialog.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("presents as a bottom sheet", async ({ page }) => {
    await openStory(page, "overlays-dialog--playground");
    await page.getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit recipe" });
    await expect(dialog).toBeVisible();
    await expect.poll(async () => Math.round((await dialog.boundingBox())!.y + (await dialog.boundingBox())!.height)).toBe(844);
  });

  test("drags down to dismiss, and focus returns to the trigger", async ({ page }) => {
    await openStory(page, "overlays-dialog--playground");
    const trigger = page.getByRole("button", { name: "Edit" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Edit recipe" });
    const box = await settledBox(dialog);
    const x = box.x + box.width / 2;
    await slowDrag(page, x, box.y + 12, box.y + 12 + box.height * 0.8);
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
