// The tab bar on iPhone (chef session). It is navigation only and the same on every page: Kitchen,
// Recipes, Cookbooks and Shopping as four equal tabs, each an icon over its label, and Search in its
// own circle. The tab that owns the page is marked current. The bar is solid, so no page text shows
// through, every target is at least 44 px, and HX TabBar's room at the end of the page clears it,
// so the last control on a page never sits under it (R-M3-4). What the old dock's drawer held now lives on the
// pages: the Recipes switch (Mine, Saved, Everyone), Chefs on the Kitchen page, and Log out in
// Account settings.
//
// Read-only, except that Log out drops this test's own copy of the chef's stored session cookie.
// Logging out ends only the session in this browser context (sessions are cookies; logging out
// revokes nothing on the server), so the stored chef session other journeys start from keeps
// working.
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { pathUrl, waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";

const MIN_TARGET_PX = 44;

// Every page that shows the tab bar, with the tab that owns it. A cookbook's own page keeps the
// tab bar (R-M3-2).
const TAB_PAGES: ReadonlyArray<readonly [path: string, currentTab: string]> = [
  ["/", "Kitchen"],
  ["/account/settings", "Kitchen"],
  ["/chefs", "Kitchen"],
  ["/households", "Kitchen"],
  ["/users/qa_kitchen_friend", "Kitchen"],
  ["/my-recipes", "Recipes"],
  ["/saved-recipes", "Recipes"],
  ["/recipes", "Recipes"],
  ["/recipes/qa-kitchen-recipe-lemon-rice", "Recipes"],
  // My Recipes' "Browse my recipes by" leads to these lists, and each list to its own pages.
  ["/tags", "Recipes"],
  ["/tags/weeknight", "Recipes"],
  ["/categories", "Recipes"],
  ["/tools/saucepan", "Recipes"],
  ["/cookbooks", "Cookbooks"],
  ["/cookbooks/qa-kitchen-cookbook-weeknight", "Cookbooks"],
  ["/plan", "Plan"],
  ["/shopping-list", "Shopping"],
  ["/search", "Search"],
];


// Anything a keyboard or a tap can reach.
const FOCUSABLE = "a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])";

async function boxOf(locator: Locator, what: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${what} has no bounding box (not rendered).`);
  return box;
}

async function expectTargetsAtLeast44(targets: Locator, what: string): Promise<void> {
  const count = await targets.count();
  expect(count, `${what}: number of targets`).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const box = await boxOf(targets.nth(index), `${what} target ${index + 1}`);
    expect(box.width, `${what} target ${index + 1} width`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(box.height, `${what} target ${index + 1} height`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  }
}

// The fill of an element's background, as alpha 0-255. The probe starts transparent, so a color the
// canvas cannot parse reads as 0 and fails.
async function backgroundAlpha(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const probe = document.createElement("canvas").getContext("2d");
    if (!probe) throw new Error("No 2D canvas context.");
    probe.fillStyle = "rgba(0, 0, 0, 0)";
    probe.fillStyle = getComputedStyle(element).backgroundColor;
    probe.fillRect(0, 0, 1, 1);
    return probe.getImageData(0, 0, 1, 1).data[3];
  });
}

// Scrolled to the very bottom, the tab bar's room at the end of the page covers everything from the
// bar's top edge to the bottom of the screen, and the last focusable thing in main ends above it.
async function expectDockClearsMain(page: Page, path: string): Promise<void> {
  const dock = page.getByRole("navigation", { name: "Spoonjoy navigation" });
  const main = page.locator("main#main");

  await page.goto(path);
  await waitForHydration(page);
  await expect(dock, `${path}: dock`).toBeVisible();
  await expectTargetsAtLeast44(dock.locator("a, button"), `${path} dock`);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The iPhone project always sets a viewport.");
  const dockBox = await boxOf(dock, `${path} dock`);
  const room = await boxOf(page.locator('[data-ouro="tab-bar"]'), `${path} tab bar's room`);
  expect(room.y, `${path}: top of the tab bar's room against the dock's top edge`).toBeLessThanOrEqual(dockBox.y);
  expect(room.y + room.height, `${path}: the tab bar's room reaches the bottom of the screen`).toBeGreaterThanOrEqual(viewport.height - 1);

  // The plan loads again once the browser says what day it is for the cook, and early on a Monday that swaps the whole
  // week, buttons and all. So each try scrolls to the end and finds the last control afresh.
  const last = main.locator(FOCUSABLE).filter({ visible: true }).last();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const box = await last.boundingBox();
      return box ? box.y + box.height : Number.POSITIVE_INFINITY;
    }, `${path}: bottom edge of the last focusable element in main`)
    .toBeLessThanOrEqual(dockBox.y);
}

test.describe("Tab bar on iPhone", () => {
  // The stored session path, not persona("chef").storageState: persona() reads the per-run
  // credentials file, which `playwright test --list` must not need.
  test.use({ storageState: personaStorageStatePath("chef") });

  test("every page shows the same solid tab bar, evenly spaced, with the owning tab current", async ({ page }) => {
    const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });
    const tabList = tabBar.getByRole("list");
    const tabs = tabList.getByRole("link");
    const search = tabBar.getByRole("link", { name: "Search", exact: true });

    await page.goto("/");

    for (const [path, currentTab] of TAB_PAGES) {
      await page.goto(path);
      await waitForHydration(page);
      await expect(tabBar, `${path}: tab bar`).toBeVisible();
      await expect(tabBar.getByRole("link"), `${path}: the tabs, in order`).toHaveText(["Kitchen", "Recipes", "Cookbooks", "Plan", "Shopping", "Search"]);
      await expect(tabBar.getByRole("button"), `${path}: no page actions in the tab bar`).toHaveCount(0);
      await expect(page.getByTestId("phone-brand-bar"), `${path}: no sign-up bar for a signed-in chef`).toHaveCount(0);
      await expect(tabBar.locator('[aria-current="page"]'), `${path}: one current tab`).toHaveCount(1);
      await expect(tabBar.getByRole("link", { name: currentTab, exact: true }), `${path}: current tab`).toHaveAttribute("aria-current", "page");
      await expectTargetsAtLeast44(tabBar.getByRole("link"), `${path} tab bar`);

      // Page text must not show through: the bar and the search circle are fully opaque.
      expect(await backgroundAlpha(tabList), `${path}: tab bar background alpha (0-255)`).toBe(255);
      expect(await backgroundAlpha(search), `${path}: search circle background alpha (0-255)`).toBe(255);

      // The five tabs share the bar evenly.
      const widths: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        widths.push((await boxOf(tabs.nth(index), `${path} tab ${index + 1}`)).width);
      }
      expect(Math.max(...widths) - Math.min(...widths), `${path}: widest tab minus narrowest tab (px)`).toBeLessThanOrEqual(1);
    }
  });

  test("the Recipes switch moves between Mine, Saved and Everyone under the Recipes tab", async ({ page, expectAccessible }) => {
    const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });
    const recipeLists = page.getByRole("navigation", { name: "Recipe lists" });

    await page.goto("/");
    await waitForHydration(page);
    await tabBar.getByRole("link", { name: "Recipes", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/my-recipes"));
    await expect(page.getByRole("heading", { level: 1, name: "My Recipes", exact: true })).toBeVisible();
    await expect(recipeLists.getByRole("link", { name: "Mine", exact: true })).toHaveAttribute("aria-current", "page");
    await expectTargetsAtLeast44(recipeLists.getByRole("link"), "Recipes switch");
    await expectAccessible();

    await recipeLists.getByRole("link", { name: "Saved", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/saved-recipes"));
    await expect(page.getByRole("heading", { level: 1, name: "Saved Recipes", exact: true })).toBeVisible();
    await expect(recipeLists.getByRole("link", { name: "Saved", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(tabBar.getByRole("link", { name: "Recipes", exact: true })).toHaveAttribute("aria-current", "page");

    await recipeLists.getByRole("link", { name: "Everyone", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
    await expect(recipeLists.getByRole("link", { name: "Everyone", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(tabBar.getByRole("link", { name: "Recipes", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("the Kitchen page reaches Chefs and Account settings", async ({ page }) => {
    const main = page.getByRole("main");

    await page.goto("/");
    await waitForHydration(page);
    // The kitchen's actions sit in one row on the phone, as the Apple app's kitchen toolbar does:
    // Add a recipe, Chefs, then Settings as a circle with its gear.
    const actions = ["Add a recipe", "Chefs", "Kitchen settings"].map((name) => main.getByRole("link", { name, exact: true }));
    const boxes = await Promise.all(actions.map(async (action) => (await action.boundingBox())!));
    expect(boxes.map((box) => Math.round(box.y)), "the kitchen's actions share one row").toEqual(Array(3).fill(Math.round(boxes[0]!.y)));
    expect(Math.round(boxes[2]!.width), "Settings is a circle").toBe(Math.round(boxes[2]!.height));
    await main.getByRole("link", { name: "Chefs", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/chefs"));
    await expect(page.getByRole("heading", { level: 1, name: "Chefs", exact: true })).toBeVisible();

    await page.goto("/");
    await waitForHydration(page);
    await main.getByRole("link", { name: "Kitchen settings", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/account/settings"));
    await expect(page.getByRole("heading", { level: 1, name: "Account settings", exact: true })).toBeVisible();
  });

  test("Kitchen settings reaches Households, under the Kitchen tab", async ({ page }, testInfo) => {
    const main = page.getByRole("main");
    const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });

    // The narrowest phone the page is laid out for.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await waitForHydration(page);
    await main.getByRole("link", { name: "Kitchen settings", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/account/settings"));
    const households = main.getByRole("link", { name: "Households", exact: true });
    const logOut = main.getByRole("button", { name: "Log out", exact: true });
    await expect(households).toBeVisible();
    // Households and Log out share the header's row.
    const [householdsBox, logOutBox] = [await boxOf(households, "Households"), await boxOf(logOut, "Log out")];
    expect(Math.round(householdsBox.y), "Households and Log out share one row").toBe(Math.round(logOutBox.y));
    await testInfo.attach("account-settings-households-390", {
      body: await households.locator("xpath=..").screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    await households.click();
    await expect(page).toHaveURL(pathUrl("/households"));
    await expect(page.getByRole("heading", { level: 1, name: "Cook together", exact: true })).toBeVisible();
    await expect(tabBar.getByRole("link", { name: "Kitchen", exact: true })).toHaveAttribute("aria-current", "page");
    await testInfo.attach("households-from-kitchen-settings-390", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  });

  test("Log out in Account settings signs the phone out", async ({ page }, testInfo) => {
    const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });

    await page.goto("/account/settings");
    await waitForHydration(page);
    await page.getByRole("main").getByRole("button", { name: "Log out", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/login"));
    await expect(page.getByRole("heading", { level: 1, name: "Sign in", exact: true })).toBeVisible();

    // The session is gone, not just this page: a signed-in page sends the phone to log in, and the
    // home page shows the signed-out tabs.
    await page.goto("/account/settings");
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/");
    await expect(tabBar.getByRole("link")).toHaveText(["Home", "Recipes", "Log in", "Search"]);
    await expect(tabBar.getByRole("link", { name: "Log in", exact: true })).toHaveAttribute("href", "/login");

    // Signed out, a slim bar names Spoonjoy and offers sign-up above the page, so someone who
    // arrives from a shared recipe link sees whose site this is (product audit finding 18).
    await page.goto("/recipes/qa-kitchen-recipe-lemon-rice");
    const brandBar = page.getByTestId("phone-brand-bar");
    await expect(brandBar).toBeVisible();
    await expect(brandBar.getByRole("link", { name: "Spoonjoy" })).toHaveAttribute("href", "/");
    await expect(brandBar.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", "/signup");
    // The first screen someone sees from a shared link, for visual review.
    await testInfo.attach("signed-out-shared-recipe", { body: await page.screenshot(), contentType: "image/png" });

    // The public list: its first recipe shows on the first screen.
    await page.goto("/recipes");
    await expect(page.getByRole("heading", { level: 1, name: "Recipes worth opening." })).toBeVisible();
    await expect(brandBar).toBeVisible();
    await testInfo.attach("signed-out-recipes", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("the page's bottom padding clears the tab bar on every page (R-M3-4)", async ({ page }) => {
    await page.goto("/");
    // iOS applies the safe-area insets the tab bar and the padding use only with viewport-fit=cover.
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /(?:^|,)\s*viewport-fit=cover\s*(?:,|$)/);

    for (const [path] of TAB_PAGES) {
      await expectDockClearsMain(page, path);
    }
  });
});

test.describe("Signed-out bar on iPhone", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the signed-out bar fits narrow phones at a large text size", async ({ page }, testInfo) => {
    await page.goto("/recipes");
    await waitForHydration(page);
    const brandBar = page.getByTestId("phone-brand-bar");
    await expect(brandBar).toBeVisible();
    const signUp = brandBar.getByRole("link", { name: "Sign up" });
    // Text at 150% and 200%, as a browser set to larger text shows it.
    for (const rootPx of [24, 32]) {
      await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => brandBar.evaluate((bar) => bar.scrollWidth - bar.clientWidth), `sideways overflow at ${width}px, text ${rootPx}px`).toBeLessThanOrEqual(0);
        const button = await boxOf(signUp, `Sign up at ${width}px, text ${rootPx}px`);
        expect(button.x + button.width, `Sign up's right edge at ${width}px, text ${rootPx}px`).toBeLessThanOrEqual(width);
        await testInfo.attach(`signed-out-bar-${width}-text-${rootPx}`, { body: await page.screenshot(), contentType: "image/png" });
      }
    }
  });
});
