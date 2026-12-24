// Search on a phone (read-only, as the chef): below the sm breakpoint Ouro UI's Tabs puts Search's scopes in one row
// that scrolls sideways. The page has to keep that row, and the scope's description above it, inside the window, so
// the last scope is reached by scrolling the row.
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

test.describe("Search on a phone", () => {
  // The stored session path, not persona("chef").storageState: persona() reads the per-run
  // credentials file, which `playwright test --list` must not need.
  test.use({ storageState: personaStorageStatePath("chef") });

  test("the scope row scrolls inside the window and keeps Shopping List in view once chosen", async ({ page, expectAccessible }) => {
    await page.goto("/search?q=lemon");
    await waitForHydration(page);
    const main = page.getByRole("main");
    const scopes = main.getByRole("navigation", { name: "Search scope" });
    const description = main.getByText("Recipes, cookbooks, chefs, and your private list when signed in.", { exact: true });

    await description.scrollIntoViewIfNeeded();
    await expect(description, "the scope's description fits the window").toBeInViewport({ ratio: 1 });
    await scopes.scrollIntoViewIfNeeded();
    await expect(scopes, "the scope row fits the window").toBeInViewport({ ratio: 1 });

    await scopes.getByRole("link", { name: "Shopping List", exact: true }).click();
    await expect(page).toHaveURL(/[?&]scope=shopping-list(?:&|$)/);
    await expect(main.getByRole("heading", { name: "Shopping List", exact: true })).toBeVisible();
    await scopes.scrollIntoViewIfNeeded();
    // The row scrolls by whole pixels, so up to a pixel of the chosen link can sit past its end (iPhone run 50745193443: 0.9992).
    await expect(scopes.getByRole("link", { name: "Shopping List", exact: true }), "the chosen scope shows in its row").toBeInViewport({ ratio: 0.99 });
    await expectAccessible();
  });

  // The app shows a search's results under its field and scope bar. In Safari's window on a phone the web showed none
  // on the first screen: the hero, a full-width Search button, two rules and the scope's description came first.
  test("a search shows its first result without scrolling, clear of the tab bar", async ({ page }) => {
    await page.goto("/search?q=lemon");
    await waitForHydration(page);
    const first = page.getByRole("region", { name: "Search results", exact: true }).getByRole("link").first();
    await expect(first).toBeVisible();
    expect(await page.evaluate(() => window.scrollY), "the page opened scrolled").toBe(0);
    const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });
    await expect(tabBar).toBeVisible();
    const barTop = (await tabBar.boundingBox())!.y;
    const box = (await first.boundingBox())!;
    expect(box.y + box.height, `the first result ends above the tab bar (result top ${Math.round(box.y)})`).toBeLessThanOrEqual(barTop);
  });
});
