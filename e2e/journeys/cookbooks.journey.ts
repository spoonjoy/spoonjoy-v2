// Cookbooks on both devices, as scratch user 2 (AGENTS.md's scratch index table): create a
// cookbook, save another chef's seeded recipe into it from the recipe's Save dialog, see it listed
// on the cookbook, remove it, rename the cookbook, and delete it. The user also forks a seeded
// recipe and adds its own fork from the cookbook page's "Recipe" select. On a phone the tab bar stays on the
// cookbook list and a cookbook's page, and hides on the new-cookbook form and the title editor
// (R-M3-2); a rename closes the editor with a short confirmation (R-M3-3). A new cookbook whose answer is
// lost keeps the page and its title, and creating it again makes one cookbook (#1534). A
// delete whose answer is lost can be confirmed again with the message still up (#1562).
//
// Both device projects run this file at the same time as the same scratch user, so every cookbook
// here has a name unique to this device and run, and the tests assert only on their own cookbooks,
// never on how many cookbooks the user has. The saved recipe is qa_kitchen_friend's seeded Miso
// Glazed Salmon, matched by name and seeded href; saving it touches only this user's cookbook.
// Each device forks a different seeded recipe, so the two concurrent runs never race for the same
// fork title, and the fork is picked and checked by its own recipe id.
import { test, expect } from "./support/journey";
import type { Page } from "@playwright/test";
import { expectClear, pressInPlace } from "./support/message-clear";
import { openDisclosure, pathUrl, seededRecipeLink, waitForHydration } from "./support/navigation";
import { scratchStorageStatePath } from "./support/personas";
import { expectLastRowClearsTabBar } from "./support/tab-bar-clearance";

const SALMON = "/recipes/qa-kitchen-recipe-salmon";
const SALMON_TITLE = "Miso Glazed Salmon";
// The recipe each device forks: the friend's Saffron Risotto on a phone, the chef's Roasted Tomato
// Soup on desktop.
const RISOTTO = { path: "/recipes/qa-kitchen-recipe-risotto", title: "Saffron Risotto" };
const TOMATO_SOUP = { path: "/recipes/qa-kitchen-recipe-tomato-soup", title: "Roasted Tomato Soup" };
// A cookbook's page: /cookbooks/<id>, never /cookbooks/new.
const COOKBOOK_URL = /^https?:\/\/[^/]+\/cookbooks\/(?!new(?:[?#]|$))[^/?#]+(?:[?#].*)?$/;

// Lowercase letters, digits and hyphens only, so a title built from it needs no escaping in a
// RegExp and one device's titles never contain the other's.
function uniqueSuffix(): string {
  return `${test.info().project.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function dock(page: Page) {
  return page.getByRole("navigation", { name: "Spoonjoy navigation" });
}

function cookbookHeading(page: Page, title: string) {
  return page.getByRole("heading", { level: 1, name: title, exact: true });
}

function cookbooksHeading(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Cookbooks", exact: true });
}

// A row on /cookbooks. Its name is the title followed by the "N recipes" subtitle.
function cookbookLink(page: Page, title: string) {
  return page.getByRole("main").getByRole("link", { name: new RegExp(`^${title}`) });
}

// The cookbook's row in the list: its link, and the recipe count beside it. (A filter's `has`
// is looked up inside each row, so it names the link without the main landmark.)
function cookbookRow(page: Page, title: string) {
  return page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: new RegExp(`^${title}`) }) });
}

function ownerToolsToggle(page: Page) {
  return page.getByRole("button", { name: /^Owner tools/ });
}

// Opens the owner tools and waits until the panel has finished opening, so a tap on a tool lands
// on the tool and not on a panel still sliding into place.
async function openOwnerTools(page: Page) {
  await openDisclosure(ownerToolsToggle(page));
}

test.describe("Cookbooks", () => {
  // The stored session path, not scratch(2).storageState: scratch() reads the per-run credentials
  // file, which `playwright test --list` must not need.
  test.use({ storageState: scratchStorageStatePath(2) });

  test("a recipe saved from its page is listed in the cookbook, and removing it empties the cookbook @mutates", async ({ page, isMobile, verifyAfterReload, expectAccessible, expectConsoleError }) => {
    const title = `Journey shelf ${uniqueSuffix()}`;
    const main = page.getByRole("main");

    // The list keeps the tab bar on a phone (R-M3-2).
    await page.goto("/cookbooks");
    await waitForHydration(page);
    await expect(cookbooksHeading(page)).toBeVisible();
    await expect(dock(page)).toBeVisible({ visible: isMobile });
    await expectAccessible();

    await main.getByRole("link", { name: "New cookbook", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/cookbooks/new"));
    await page.getByRole("textbox", { name: /Cookbook Title/ }).fill(title);
    await page.getByRole("button", { name: "Create cookbook", exact: true }).click();
    await expect(page).toHaveURL(COOKBOOK_URL);
    await expect(cookbookHeading(page, title)).toBeVisible();
    const cookbookPath = new URL(page.url()).pathname;
    await expect(main.getByRole("heading", { name: "No recipes yet", exact: true })).toBeVisible();
    // A cookbook's page is not a form, so the tab bar stays too (R-M3-2).
    await expect(dock(page)).toBeVisible({ visible: isMobile });

    // Save the friend's recipe into the new cookbook from the recipe's Save dialog, opened by the
    // masthead's Save on a phone and on desktop alike.
    const saveButton = page.getByTestId("recipe-header-save-action");
    const saveDialog = page.getByRole("dialog", { name: "Save recipe" });
    const cookbookToggle = saveDialog.getByRole("button", { name: title, exact: true });

    await page.goto(SALMON);
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: SALMON_TITLE, exact: true })).toBeVisible();
    await saveButton.click();
    await expect(saveDialog).toBeVisible();
    await expect(cookbookToggle).toHaveAttribute("aria-pressed", "false");

    // "Create & Save" with a title this user already has is refused inside the dialog instead of
    // crashing the page. Browsers log that request's 400 as a console error even though the
    // dialog handles it.
    expectConsoleError(/Failed to load resource: the server responded with a status of 400/, {
      url: /\/recipes\/qa-kitchen-recipe-salmon\.data$/,
    });
    await saveDialog.getByRole("textbox", { name: "Create new cookbook", exact: true }).fill(title);
    await saveDialog.getByRole("button", { name: "Create & Save", exact: true }).click();
    await expect(saveDialog.getByText("You already have a cookbook with this title", { exact: true })).toBeVisible();
    await expect(cookbookToggle).toHaveAttribute("aria-pressed", "false");
    const createTitle = saveDialog.getByRole("textbox", { name: "Create new cookbook", exact: true });
    await createTitle.fill(`${title} changed`);
    await expect(createTitle).not.toHaveAttribute("aria-invalid", "true");
    await createTitle.fill(title);
    expectConsoleError(/Failed to load resource: the server responded with a status of 400/, {
      url: /\/recipes\/qa-kitchen-recipe-salmon\.data$/,
    });
    await saveDialog.getByRole("button", { name: "Create & Save", exact: true }).click();
    await expect(createTitle).toHaveAccessibleDescription("You already have a cookbook with this title");
    await expect(createTitle).toBeFocused();
    await expect(cookbookToggle).toHaveAttribute("aria-pressed", "false");

    // The toggle flips optimistically, so wait for the save itself before leaving the page.
    const saved = page.waitForResponse(
      (response) => new URL(response.url()).pathname === `${SALMON}.data` && response.request().method() === "POST",
    );
    await (isMobile ? cookbookToggle.tap() : cookbookToggle.click());
    expect((await saved).status()).toBe(200);
    await expect(cookbookToggle).toHaveAttribute("aria-pressed", "true");
    await expectAccessible();

    // The Save dialog is Ouro UI's Dialog: on a phone a bottom sheet resting on the bottom edge of
    // the screen, on desktop a dialog centred on it. On a phone a tap above the sheet closes it; on
    // desktop the labelled Close button in its corner does.
    const viewport = page.viewportSize()!;
    await expect
      .poll(async () => {
        const box = (await saveDialog.boundingBox())!;
        return isMobile ? Math.round(box.y + box.height) : Math.round(box.x + box.width / 2);
      })
      .toBe(isMobile ? viewport.height : Math.round(viewport.width / 2));
    await (isMobile
      ? page.touchscreen.tap(viewport.width / 2, 8)
      : saveDialog.getByRole("button", { name: "Close", exact: true }).click());
    await expect(saveDialog).toBeHidden();

    await verifyAfterReload(async () => {
      await waitForHydration(page);
      await saveButton.click();
      await expect(saveDialog).toBeVisible();
      await expect(cookbookToggle).toHaveAttribute("aria-pressed", "true");
    });

    // The cookbook, found from the list, shows the recipe.
    await page.goto("/cookbooks");
    await waitForHydration(page);
    await expect(cookbookRow(page, title)).toContainText("1 recipe");
    await cookbookLink(page, title).click();
    await expect(page).toHaveURL(pathUrl(cookbookPath));
    await expect(cookbookHeading(page, title)).toBeVisible();
    await expect(seededRecipeLink(main, SALMON_TITLE, SALMON)).toBeVisible();

    // Remove it through the owner tools' confirmation dialog.
    await openOwnerTools(page);
    await expect(ownerToolsToggle(page)).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: `Remove ${SALMON_TITLE} from cookbook`, exact: true }).click();
    const removeDialog = page.getByRole("alertdialog", { name: "Remove from cookbook?" });
    await expect(removeDialog).toBeVisible();
    await removeDialog.getByRole("button", { name: "Remove it", exact: true }).click();
    await expect(removeDialog).toBeHidden();
    await expect(seededRecipeLink(main, SALMON_TITLE, SALMON)).toHaveCount(0);
    await expect(main.getByRole("heading", { name: "No recipes yet", exact: true })).toBeVisible();
    await expectAccessible();

    await verifyAfterReload(async () => {
      await expect(cookbookHeading(page, title)).toBeVisible();
      await expect(main.getByRole("heading", { name: "No recipes yet", exact: true })).toBeVisible();
      await expect(seededRecipeLink(main, SALMON_TITLE, SALMON)).toHaveCount(0);
    });
  });

  test("renaming closes the editor with a confirmation, and deleting takes the cookbook off the list @mutates", async ({ page, isMobile, verifyAfterReload, expectAccessible, expectConsoleError }) => {
    const suffix = uniqueSuffix();
    const originalTitle = `Journey shelf ${suffix}`;
    const renamedTitle = `Renamed shelf ${suffix}`;
    const titleField = page.getByRole("textbox", { name: "Cookbook title", exact: true });
    const renamedToast = page.getByRole("region", { name: "Notifications" }).getByRole("dialog", { name: "Cookbook renamed.", exact: true });

    // Typed before hydration on purpose: server-rendered inputs have lost typed text on a phone
    // before (milestone 1), and this proves the new-cookbook title keeps it.
    await page.goto("/cookbooks/new");
    const newTitleField = page.getByRole("textbox", { name: /Cookbook Title/ });
    await newTitleField.fill(originalTitle);
    await waitForHydration(page);
    await expect(newTitleField).toHaveValue(originalTitle);
    // The new-cookbook form hides the tab bar (R-M3-2).
    await expect(dock(page)).toBeHidden();
    await expectAccessible();
    await page.getByRole("button", { name: "Create cookbook", exact: true }).click();
    await expect(page).toHaveURL(COOKBOOK_URL);
    await expect(cookbookHeading(page, originalTitle)).toBeVisible();
    const cookbookPath = new URL(page.url()).pathname;

    await openOwnerTools(page);
    await page.getByRole("button", { name: "Edit title", exact: true }).click();
    await expect(titleField).toHaveValue(originalTitle);
    // The title editor is an edit form, so it hides the tab bar too (R-M3-2).
    await expect(dock(page)).toBeHidden();

    // A blank title is refused with a 400, and the editor shows why and stays open. Browsers log
    // the rename request's 400 as a console error even though the page handles it.
    expectConsoleError(/Failed to load resource: the server responded with a status of 400/, {
      url: /\/cookbooks\/[^/]+\.data$/,
    });
    await titleField.fill("   ");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Title is required", { exact: true })).toBeVisible();
    await expect(titleField).toBeVisible();
    await expectAccessible();
    await titleField.fill("  ");
    await expect(titleField).not.toHaveAttribute("aria-invalid", "true");
    expectConsoleError(/Failed to load resource: the server responded with a status of 400/, {
      url: /\/cookbooks\/[^/]+\.data$/,
    });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(titleField).toHaveAccessibleDescription("Title is required");
    await expect(titleField).toBeFocused();

    // A good title closes the editor with a short confirmation (R-M3-3) and brings the tab bar back.
    await titleField.fill(renamedTitle);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(renamedToast).toHaveText("Cookbook renamed.");
    await expect(titleField).toBeHidden();
    await expect(cookbookHeading(page, renamedTitle)).toBeVisible();
    await expect(dock(page)).toBeVisible({ visible: isMobile });

    await verifyAfterReload(async () => {
      await expect(cookbookHeading(page, renamedTitle)).toBeVisible();
    });

    // The list shows the new name only.
    await page.getByRole("link", { name: "← Back to cookbooks", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/cookbooks"));
    await expect(cookbookRow(page, renamedTitle)).toBeVisible();
    await expect(cookbookRow(page, originalTitle)).toHaveCount(0);

    // Delete it through the owner tools' confirmation dialog.
    await cookbookLink(page, renamedTitle).click();
    await expect(page).toHaveURL(pathUrl(cookbookPath));
    await waitForHydration(page);
    await openOwnerTools(page);
    await page.getByRole("button", { name: "Delete cookbook", exact: true }).click();
    const deleteDialog = page.getByRole("alertdialog", { name: "Delete this cookbook?" });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole("button", { name: "Delete it", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/cookbooks"));
    await expect(cookbooksHeading(page)).toBeVisible();
    await expect(cookbookRow(page, renamedTitle)).toHaveCount(0);
    await expectAccessible();

    await verifyAfterReload(async () => {
      await expect(cookbooksHeading(page)).toBeVisible();
      await expect(cookbookRow(page, renamedTitle)).toHaveCount(0);
    });
  });

  test("a recipe the user forks is added to a cookbook from the cookbook page and stays listed @mutates", async ({ page, isMobile, verifyAfterReload, expectAccessible }, testInfo) => {
    const source = isMobile ? RISOTTO : TOMATO_SOUP;
    const title = `Fork shelf ${uniqueSuffix()}`;
    const main = page.getByRole("main");

    // Fork the seeded recipe, so the user owns a copy with its own id.
    await page.goto(source.path);
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: source.title, exact: true })).toBeVisible();
    await page.getByTestId("recipe-header-fork-action").click();
    const forkDialog = page.getByRole("dialog", { name: `Fork "${source.title}"?` });
    await expect(forkDialog).toBeVisible();
    await forkDialog.getByRole("button", { name: "Fork", exact: true }).click();
    await expect(page).not.toHaveURL(pathUrl(source.path));
    await expect(page).toHaveURL(/\/recipes\/[^/?#]+$/);
    await expect(page.getByRole("heading", { level: 1, name: source.title, exact: true })).toBeVisible();
    const forkPath = new URL(page.url()).pathname;
    const forkId = forkPath.slice("/recipes/".length);
    const forkLink = main.getByRole("link", { name: source.title, exact: true }).and(page.locator(`[href="${forkPath}"]`));

    // A new cookbook, then the fork added from the owner tools' labelled "Recipe" select (bug 19).
    await page.goto("/cookbooks/new");
    await waitForHydration(page);
    await page.getByRole("textbox", { name: /Cookbook Title/ }).fill(title);
    await page.getByRole("button", { name: "Create cookbook", exact: true }).click();
    await expect(page).toHaveURL(COOKBOOK_URL);
    await expect(cookbookHeading(page, title)).toBeVisible();
    await expect(forkLink).toHaveCount(0);

    await openOwnerTools(page);
    const recipeSelect = page.getByRole("combobox", { name: "Recipe", exact: true });
    await recipeSelect.selectOption({ value: forkId });
    await expect(recipeSelect).toHaveValue(forkId);
    await page.getByRole("button", { name: "Add recipe", exact: true }).click();
    await expect(forkLink).toBeVisible();
    // Once added, the fork is no longer offered in the select.
    await expect(recipeSelect.locator(`option[value="${forkId}"]`)).toHaveCount(0);
    await expectAccessible();

    await verifyAfterReload(async () => {
      await expect(cookbookHeading(page, title)).toBeVisible();
      await expect(forkLink).toBeVisible();
    });
    // Scrolled to the end, the last recipe in its Contents clears the phone's tab bar; the shot is the visible screen.
    await expectLastRowClearsTabBar(page, page.getByRole("list", { name: "Contents", exact: true }).getByRole("listitem").last(), testInfo, "cookbook-end-of-page");

    // The list counts it too.
    await page.goto("/cookbooks");
    await expect(cookbookRow(page, title)).toContainText("1 recipe");
  });

  test("a new cookbook whose answer is lost keeps its title, and creating it again makes one @mutates", async ({ page, verifyAfterReload, expectAccessible, expectConsoleError }) => {
    const title = `Journey lost answer ${uniqueSuffix()}`;
    const titleField = page.getByRole("textbox", { name: /Cookbook Title/ });
    const createButton = page.getByRole("button", { name: "Create cookbook", exact: true });
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const formRequest = (url: URL) => url.pathname === "/cookbooks/new.data";

    await page.goto("/cookbooks/new");
    await waitForHydration(page);
    await titleField.fill(title);

    // The server makes the cookbook, and the connection drops before its answer comes back.
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/cookbooks\/new\.data/, optional: true });
    await page.route(formRequest, async (route) => {
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    await createButton.click();
    await expect(lostMessage).toBeVisible();
    await expect(titleField).toHaveValue(title);
    await expectAccessible();

    await page.unroute(formRequest);
    await createButton.click();
    await expect(page).toHaveURL(COOKBOOK_URL);
    await expect(cookbookHeading(page, title)).toBeVisible();
    await expect(lostMessage).toHaveCount(0);

    await page.goto("/cookbooks");
    await expect(cookbookLink(page, title)).toHaveCount(1);
    await verifyAfterReload(async () => {
      await expect(cookbookLink(page, title)).toHaveCount(1);
    });
  });

  test("a cookbook whose delete gets no answer can be deleted again with the message still up @mutates", async ({ page, isMobile, verifyAfterReload, expectConsoleError }, testInfo) => {
    const title = `Journey lost delete ${uniqueSuffix()}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const deleteCookbook = page.getByRole("button", { name: "Delete cookbook", exact: true });
    const deleteDialog = page.getByRole("alertdialog", { name: "Delete this cookbook?" });

    await page.goto("/cookbooks/new");
    await waitForHydration(page);
    await page.getByRole("textbox", { name: /Cookbook Title/ }).fill(title);
    await page.getByRole("button", { name: "Create cookbook", exact: true }).click();
    await expect(page).toHaveURL(COOKBOOK_URL);
    await expect(cookbookHeading(page, title)).toBeVisible();

    // The phone is on its side, where the box and the message have the least room.
    if (isMobile) await page.setViewportSize({ width: 734, height: 343 });
    const cookbookRequest = `${new URL(page.url()).pathname}.data`;
    const deleteRequest = (url: URL) => url.pathname === cookbookRequest;
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/cookbooks\/[^/]+\.data/, optional: true });
    await page.route(deleteRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.abort("connectionreset");
    });
    await openOwnerTools(page);
    await deleteCookbook.click();
    await deleteDialog.getByRole("button", { name: "Delete it", exact: true }).click();
    await expect(lostMessage).toBeVisible();
    await expect(deleteDialog).toHaveCount(0);

    // Asked again, the whole box is clear of the message, and "Delete it" works where it is.
    await page.unroute(deleteRequest);
    await deleteCookbook.click();
    await expectClear(lostMessage, deleteDialog);
    await testInfo.attach("lost-cookbook-delete-message", { body: await page.screenshot(), contentType: "image/png" });
    await pressInPlace(page, deleteDialog.getByRole("button", { name: "Delete it", exact: true }), isMobile);
    await expect(page).toHaveURL(pathUrl("/cookbooks"));
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(cookbooksHeading(page)).toBeVisible();
      await expect(cookbookRow(page, title)).toHaveCount(0);
    });
  });
});
