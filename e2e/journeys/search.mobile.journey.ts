// Search on a phone (read-only, as the chef): below the sm breakpoint Ouro UI's Tabs puts Search's scopes in one row
// that scrolls sideways, with no heading or description above it, as the app's scope bar. The page has to keep that row
// inside the window, so the last scope is reached by scrolling the row.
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

    await scopes.scrollIntoViewIfNeeded();
    await expect(scopes, "the scope row fits the window").toBeInViewport({ ratio: 1 });

    await scopes.getByRole("link", { name: "Shopping List", exact: true }).click();
    await expect(page).toHaveURL(/[?&]scope=shopping-list(?:&|$)/);
    await expect(scopes.getByRole("link", { name: "Shopping List", exact: true }), "the chosen scope").toHaveAttribute("aria-current", "page");
    await scopes.scrollIntoViewIfNeeded();
    // The row scrolls by whole pixels, so up to a pixel of the chosen link can sit past its end (iPhone run 50745193443: 0.9992).
    await expect(scopes.getByRole("link", { name: "Shopping List", exact: true }), "the chosen scope shows in its row").toBeInViewport({ ratio: 0.99 });
    await expectAccessible();
  });

  // The app's scope bar shows all five scopes at once on an iPhone. The web's row scrolled, and its last scope sat past the
  // window's edge behind the row's fade, so a phone showed four.
  test("every scope shows in the row without scrolling it, as the app's scope bar does", async ({ page }) => {
    await page.goto("/search?q=lemon");
    await waitForHydration(page);
    const scopes = page.getByRole("main").getByRole("navigation", { name: "Search scope" });
    await scopes.scrollIntoViewIfNeeded();
    const links = scopes.getByRole("link");
    await expect(links).toHaveCount(5);
    for (const index of [0, 1, 2, 3, 4]) {
      await expect(links.nth(index), `scope ${index + 1} of 5 shows whole in its row`).toBeInViewport({ ratio: 1 });
    }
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
