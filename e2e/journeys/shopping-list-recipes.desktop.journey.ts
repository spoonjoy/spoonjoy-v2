// The shopping list on a wide window lists, beside the list, the chef's recipes its items came from, with how much of
// each is left to buy, as spoonjoy-apple shows them on an iPad (ShoppingWithRecipeSources, its parity-shopping-ipad
// shots). The seeded chef's list holds Lemon Herb Rice's jasmine rice, lemon and parsley. Read-only, as the chef.
// Desktop Chrome only: each describe sets its own window. A phone-width window shows the list alone.
import { test, expect } from "./support/journey";
import type { Page } from "@playwright/test";
import { waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

const SHOPPING_LIST = "/shopping-list";

function recipeSources(page: Page) {
  return page.getByRole("complementary", { name: "For these recipes", exact: true });
}

async function openShoppingList(page: Page) {
  await page.goto(SHOPPING_LIST);
  await waitForHydration(page);
  await expect(page.getByRole("checkbox", { name: "jasmine rice", exact: true })).toBeVisible();
}

async function expectLemonRiceBesideTheList(page: Page) {
  await openShoppingList(page);
  const lemonRice = recipeSources(page).getByRole("link", { name: "Lemon Herb Rice", exact: true });
  await expect(lemonRice).toBeInViewport();
  await expect(lemonRice).toHaveAccessibleDescription(/^(\d+ to buy|\d+ to buy · \d+ in the basket|All in the basket)$/);
  // Beside its cover, or the lettered tile a recipe without one shows, as on the app.
  const row = recipeSources(page).getByRole("listitem").filter({ has: lemonRice });
  await expect(row.getByTestId("shopping-recipe-source-cover-qa-kitchen-recipe-lemon-rice")).toBeVisible();

  await lemonRice.click();
  await expect(page.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true })).toBeVisible();
}

test.describe("The shopping list on a desktop window, 1440 x 900", () => {
  test.use({ viewport: { width: 1440, height: 900 }, storageState: personaStorageStatePath("chef") });

  test("lists Lemon Herb Rice beside the list, and opens it", async ({ page }) => {
    await expectLemonRiceBesideTheList(page);
  });
});

test.describe("The shopping list on an upright iPad, 1032 x 1376", () => {
  test.use({
    viewport: { width: 1032, height: 1376 },
    screen: { width: 1032, height: 1376 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    storageState: personaStorageStatePath("chef"),
  });

  test("lists Lemon Herb Rice beside the list, and opens it", async ({ page }) => {
    await expectLemonRiceBesideTheList(page);
  });
});

test.describe("The shopping list on a phone-width window, 420 x 912", () => {
  test.use({ viewport: { width: 420, height: 912 }, storageState: personaStorageStatePath("chef") });

  test("shows the list alone", async ({ page }) => {
    await openShoppingList(page);
    // On the page, but not shown.
    const pane = page.getByTestId("shopping-recipe-sources");
    await expect(pane).toBeAttached();
    await expect(pane).toBeHidden();
  });
});
