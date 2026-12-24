// Search on a wide screen (read-only, as the chef): beside the field, the Quick filters panel counts the results of each
// kind. Its rows have to filter, as its name says: a row with results narrows the search to that kind and keeps the
// words searched for. Other journeys can add recipes that match while these run, so the counts are matched, not fixed.
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

test.describe("Search's quick filters", () => {
  test.use({ storageState: personaStorageStatePath("chef") });

  test("a quick filter with results narrows the search to its kind", async ({ page, expectAccessible }) => {
    await page.goto("/search?q=lemon");
    await waitForHydration(page);
    const main = page.getByRole("main");

    await main.getByRole("link", { name: /^Recipes \d+$/ }).click();
    await expect(page).toHaveURL(/[?&]scope=recipes(?:&|$)/);
    await expect(page).toHaveURL(/[?&]q=lemon(?:&|$)/);
    await expect(main.getByRole("navigation", { name: "Search scope" }).getByRole("link", { name: "Recipes", exact: true }), "the chosen scope").toHaveAttribute("aria-current", "page");
    await expectAccessible();
  });
});
