// Printing a recipe on both devices (read-only, signed out): with print media the page is the one-page recipe:
// the title, mise en place, each step with its own amounts, and where the recipe lives,
// without the tab bar, the page actions, the scale control, the cook's tick boxes or the cooks log (product audit
// 2026-10-09, finding 14). It prints the seeded Lemon Herb Rice and changes nothing.
import { test, expect } from "./support/journey";
import { expectNoHydrationErrors } from "./support/hydration";
import { waitForHydration } from "./support/navigation";

const LEMON_RICE = "/recipes/qa-kitchen-recipe-lemon-rice";

test.describe("Printing a recipe", () => {
  test("the printed page is the recipe, without the screen controls", async ({ page }, testInfo) => {
    await page.goto(LEMON_RICE);
    await waitForHydration(page);
    await expectNoHydrationErrors(page);
    await page.emulateMedia({ media: "print" });

    const printed = page.getByTestId("recipe-print-page");
    await expect(printed.getByRole("heading", { includeHidden: true, level: 1, name: "Lemon Herb Rice", exact: true })).toBeVisible();
    await expect(printed.getByRole("heading", { includeHidden: true, level: 2, name: "Mise en place", exact: true })).toBeVisible();
    await expect(printed.getByRole("heading", { includeHidden: true, level: 2, name: "Steps", exact: true })).toBeVisible();
    await expect(printed.getByText("Simmer rice in stock until tender.", { exact: true })).toBeVisible();
    // On paper each ingredient is a plain line with its amount, not the cook's checklist: once in mise en place and
    // again under the step that uses it.
    await expect(printed.getByText("1 cup jasmine rice", { exact: true })).toHaveCount(2);
    await expect(printed.getByText(new RegExp(`${LEMON_RICE}$`))).toBeVisible();

    await expect(page.getByRole("navigation", { name: "Spoonjoy navigation" })).toBeHidden();
    await expect(page.getByTestId("recipe-masthead")).toBeHidden();
    await expect(page.getByTestId("recipe-header-controls")).toBeHidden();
    await expect(page.getByTestId("recipe-cooks")).toBeHidden();
    await expect(page.getByText("Tap ingredients as you go", { exact: true })).toBeHidden();
    await expect(page.locator('#steps [data-ouro="checklist"]').first()).toBeHidden();
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeHidden();
    // The printed page, for review: the whole recipe as print media lays it out.
    await testInfo.attach("printed-recipe", {
      body: await page.screenshot({ fullPage: true, animations: "disabled" }),
      contentType: "image/png",
    });

    // Back on screen, everything returns.
    await page.emulateMedia({ media: "screen" });
    await expect(page.getByTestId("recipe-header-controls")).toBeVisible();
    await expect(page.getByTestId("recipe-print-source")).toBeHidden();
    await expect(page.getByTestId("step-print-ingredients").first()).toBeHidden();
    await expect(page.getByRole("checkbox", { name: "jasmine rice", exact: true })).toBeVisible();
  });
});
