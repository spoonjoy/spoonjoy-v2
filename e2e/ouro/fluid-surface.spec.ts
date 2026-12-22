import { expect, test } from "../ouro-fixtures";
import { openStory } from "./story";

test("cook mode peeks at the ingredients and comes back to the same step, focus on what opened the peek", async ({ page }) => {
  await openStory(page, "display-fluidsurface--cook-mode");
  const surface = page.locator('[data-ouro="fluid-surface"]');
  await surface.getByRole("button", { name: "Next step" }).click();
  await surface.getByRole("button", { name: "Next step" }).click();
  await expect(surface.getByText("Step 3 of 5")).toBeVisible();
  await surface.getByRole("button", { name: "Start 10:00 timer" }).click();
  await expect(surface.getByText(/left$/)).toBeVisible();
  await surface.getByRole("button", { name: "Ingredients" }).click();
  await expect(surface.getByRole("heading", { level: 1, name: "Ingredients" })).toBeVisible();
  await surface.getByRole("textbox", { name: "Find an ingredient" }).fill("lem");
  await expect(surface.locator("[data-fluid-id^='pick.']")).toHaveText(["Lemon, 2", "Lemon thyme, 4 sprigs"]);
  await surface.getByRole("button", { name: "Lemon, 2" }).click();
  await expect(surface.getByRole("heading", { level: 1, name: "Lemon" })).toBeVisible();
  await surface.getByRole("button", { name: "Back to ingredients" }).click();
  await surface.getByRole("button", { name: "Back to step 3" }).click();
  await expect(surface.getByText("Step 3 of 5")).toBeVisible();
  await expect(surface.getByText(/left$/)).toBeVisible();
  await expect(surface.getByRole("button", { name: "Ingredients" })).toBeFocused();
});

test("a program core can't lower shows a short alert and no buttons", async ({ page }) => {
  await openStory(page, "display-fluidsurface--invalid");
  const surface = page.locator('[data-ouro="fluid-surface"]');
  await expect(surface.getByText("This view can't be shown")).toBeVisible();
  await expect(surface.getByRole("button")).toHaveCount(0);
});
