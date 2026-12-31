// Print and layout on both devices, as scratch user 19 (each device its own account, since the layout is kept per
// person): on qa_kitchen_friend's long seeded lasagne, open Print and layout from the recipe's menu, turn larger text
// on and the amounts in each step off, and see it saved; after a reload the sheet still shows that layout, and the
// printed page follows it: the recipe's title, mise en place above the first step, and no step amounts. Cook mode
// opens the same sheet from its header, and prints the same page. The recipe page and cook mode follow the same layout
// on screen, and a signed-out visitor's choices hold for the visit. A refused layout save, or a refused save of who can see
// their new recipes, is said once on the page they left for (#1851).
import { test, expect } from "./support/journey";
import type { Page, Request } from "@playwright/test";
import { waitForHydration } from "./support/navigation";
import { scratchStorageStateForProject } from "./support/personas";

const LASAGNE = "/recipes/qa-kitchen-recipe-lasagne";
const LASAGNE_TITLE = "Sunday Beef and Pork Lasagne";

function layoutSheet(page: Page) {
  return page.getByRole("dialog", { name: "Print and layout" });
}

async function openLayoutFromMenu(page: Page) {
  await page.getByRole("button", { name: "Recipe actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Print and layout", exact: true }).click();
  await expect(layoutSheet(page)).toBeVisible();
}

/** Sends the save `isSave` picks as `spoiled` changes it, so the server refuses it, and holds its answer until `release`. */
async function holdRefusal(page: Page, isSave: (request: Request) => boolean, spoiled: (request: Request) => { headers?: Record<string, string>; postData?: string }) {
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname.endsWith(".data"), async (route) => {
    if (!isSave(route.request())) return route.fallback();
    const response = await route.fetch({ ...spoiled(route.request()), maxRedirects: 0 });
    await released;
    await route.fulfill({ response });
  });
  return release;
}

/** Leaves for the week's plan by the phone's tab bar or the desktop's top bar. */
async function leaveForPlan(page: Page, isMobile: boolean) {
  const bar = isMobile ? page.getByRole("navigation", { name: "Spoonjoy navigation" }) : page.locator('header[data-ouro="navbar"]');
  await bar.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Week of / })).toBeVisible();
}

/** Nothing on the page, or in cook mode's own scroller, is wider than its room. */
async function expectNoSidewaysScroll(page: Page) {
  const wider = await page.evaluate(() =>
    [document.scrollingElement!, ...document.querySelectorAll('[data-testid="cook-mode-pager"]')].map((box) => box.scrollWidth - box.clientWidth),
  );
  expect(Math.max(...wider)).toBeLessThanOrEqual(0);
}

test.describe("Print and layout", () => {
  test.use({ storageState: scratchStorageStateForProject(19) });

  test("a layout chosen once is kept, and the printed page follows it from the page and from cook mode @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
    // Its accessibility checks and printed page run on the longest seeded recipe: passing runs took
    // 31 to 58 s of the default 60 s, and a slower one ran out (run 51815709434).
    test.setTimeout(120_000);
    await page.goto(LASAGNE);
    await waitForHydration(page);
    await openLayoutFromMenu(page);
    const sheet = layoutSheet(page);

    // A new account starts from the default layout.
    await expect(sheet.getByRole("checkbox", { name: "Mise en place at the top", exact: true })).toBeChecked();
    await expect(sheet.getByRole("checkbox", { name: "Amounts in each step", exact: true })).toBeChecked();
    await expect(sheet.getByRole("checkbox", { name: "Your next-time notes", exact: true })).toBeChecked();
    await expect(sheet.getByRole("checkbox", { name: "Larger text", exact: true })).not.toBeChecked();
    await expectAccessible();

    await sheet.getByRole("checkbox", { name: "Larger text", exact: true }).click();
    await expect(sheet.getByTestId("recipe-layout-status")).toHaveText("Saved for every recipe");
    await sheet.getByRole("checkbox", { name: "Amounts in each step", exact: true }).click();
    await expect(sheet.getByTestId("recipe-layout-status")).toHaveText("Saved for every recipe");
    await testInfo.attach("print-and-layout-sheet", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    await verifyAfterReload(async () => {
      await waitForHydration(page);
      await openLayoutFromMenu(page);
      await expect(layoutSheet(page).getByRole("checkbox", { name: "Larger text", exact: true })).toBeChecked();
      await expect(layoutSheet(page).getByRole("checkbox", { name: "Amounts in each step", exact: true })).not.toBeChecked();
      await expect(layoutSheet(page).getByRole("checkbox", { name: "Mise en place at the top", exact: true })).toBeChecked();
    });
    await page.keyboard.press("Escape");
    await expect(layoutSheet(page)).toBeHidden();

    // On screen, the recipe page follows the kept layout: one list of everything, none in the steps, larger words.
    await expect(page.getByTestId("cook-mise-en-place").getByText("1150 ml whole milk", { exact: true })).toBeVisible();
    await expect(page.getByTestId("step-ingredients-block")).toHaveCount(0);
    await expect(page.locator("#steps .sj-step-method").first()).toHaveCSS("zoom", "1.25");
    await expectNoSidewaysScroll(page);
    await expectAccessible();
    await testInfo.attach("recipe-page-in-the-layout", {
      body: await page.screenshot({ fullPage: true, animations: "disabled" }),
      contentType: "image/png",
    });

    // On paper: the one page, in the kept layout, and nothing of the screen.
    await page.emulateMedia({ media: "print" });
    const printed = page.getByTestId("recipe-print-page");
    await expect(printed.getByRole("heading", { includeHidden: true, level: 1, name: LASAGNE_TITLE, exact: true })).toBeVisible();
    const miseEnPlace = printed.getByRole("heading", { includeHidden: true, level: 2, name: "Mise en place", exact: true });
    const firstStep = printed.getByRole("heading", { includeHidden: true, level: 3, name: /^1\. Prepare the soffritto/ });
    await expect(miseEnPlace).toBeVisible();
    await expect(firstStep).toBeVisible();
    expect((await miseEnPlace.boundingBox())!.y).toBeLessThan((await firstStep.boundingBox())!.y);
    // The whole recipe's milk is one line: 150 ml in the ragù and a litre in the béchamel.
    await expect(printed.getByText("1150 ml whole milk", { exact: true })).toBeVisible();
    // With amounts in each step off, mise en place is the page's only list.
    await expect(printed.getByRole("list", { includeHidden: true })).toHaveCount(1);
    await expect(page.getByTestId("recipe-header-controls")).toBeHidden();
    await expect(page.getByTestId("recipe-cooks")).toBeHidden();
    await testInfo.attach("printed-lasagne-larger-text", {
      body: await page.screenshot({ fullPage: true, animations: "disabled" }),
      contentType: "image/png",
    });

    // Cook mode opens the same sheet from its header, and prints the same page.
    await page.emulateMedia({ media: "screen" });
    await page.getByTestId("recipe-header-cook-action").click();
    const cookMode = page.getByTestId("cook-mode-panel");
    await expect(cookMode).toBeVisible();
    // Cook mode follows it too, and keeps mise en place on every step, the only place this layout lists amounts.
    await expect(cookMode.getByText(/^For this step/)).toHaveCount(0);
    await expect(cookMode.getByTestId("cook-mise-en-place").getByText("1150 ml whole milk", { exact: true })).toBeVisible();
    await cookMode.getByRole("button", { name: "Next step", exact: true }).click();
    await expect(cookMode.getByTestId("cook-mise-en-place").getByText("1150 ml whole milk", { exact: true })).toBeVisible();
    await expectNoSidewaysScroll(page);
    await testInfo.attach("cook-mode-in-the-layout", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await page.getByTestId("cook-mode-panel").getByRole("button", { name: "Print and layout", exact: true }).click();
    await expect(layoutSheet(page).getByRole("checkbox", { name: "Larger text", exact: true })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(layoutSheet(page)).toBeHidden();
    await page.emulateMedia({ media: "print" });
    await expect(printed.getByRole("heading", { includeHidden: true, level: 1, name: LASAGNE_TITLE, exact: true })).toBeVisible();
    await expect(page.getByTestId("cook-mode-panel")).toBeHidden();
  });

  test("a layout save refused after they left is said once, on the page they went to", async ({ page, isMobile }, testInfo) => {
    // ROADMAP: not something new: checks a fix
    const isSave = (request: Request) => request.method() === "POST" && (request.postData() ?? "").includes("saveRecipeView");
    // As when they signed out in another tab.
    const release = await holdRefusal(page, isSave, (request) => ({ headers: { ...request.headers(), cookie: "" } }));

    await page.goto(LASAGNE);
    await waitForHydration(page);
    await openLayoutFromMenu(page);
    const sent = page.waitForRequest(isSave);
    await layoutSheet(page).getByRole("checkbox", { name: "Your next-time notes", exact: true }).click();
    await sent;
    await page.keyboard.press("Escape");
    await expect(layoutSheet(page)).toBeHidden();
    await leaveForPlan(page, isMobile);

    const said = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog");
    await expect(said).toHaveCount(0);
    release();
    await expect(said).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: /^Week of / })).toBeVisible();
    await expect(said).toContainText("Your layout wasn't saved: you were signed out.");
    await expect(said).toContainText("“Your next-time notes”");
    await testInfo.attach("layout-refused-after-leaving", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  });

  test("a save of who can see new recipes refused after they left is said once, on the page they went to", async ({ page, isMobile }, testInfo) => {
    // ROADMAP: not something new: checks a fix
    const isSave = (request: Request) => request.method() === "POST" && (request.postData() ?? "").includes("setRecipeVisibilityDefault");
    // A choice the server doesn't know.
    const release = await holdRefusal(page, isSave, (request) => ({ postData: request.postData()!.replace("visibility=private", "visibility=nothing") }));

    await page.goto("/account/settings");
    await waitForHydration(page);
    const section = page.getByTestId("recipe-visibility-section");
    await section.getByRole("radio", { name: /^Only me/ }).click();
    const sent = page.waitForRequest(isSave);
    await section.getByRole("button", { name: "Save", exact: true }).click();
    await sent;
    await leaveForPlan(page, isMobile);

    const said = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog");
    await expect(said).toHaveCount(0);
    release();
    await expect(said).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: /^Week of / })).toBeVisible();
    await expect(said).toContainText("Who can see your new recipes wasn't saved.");
    await expect(said).toContainText("Choose public, household or only me.");
    await testInfo.attach("new-recipe-privacy-refused-after-leaving", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });

    await page.goto("/account/settings");
    await expect(section.getByRole("radio", { name: /^Public/ })).toBeChecked();
  });
});

test("signed out, a layout changes the recipe page and cook mode for this visit", async ({ page }) => {
  await page.goto(LASAGNE);
  await waitForHydration(page);
  await expect(page.getByTestId("cook-mise-en-place")).toBeVisible();
  await expect(page.getByTestId("step-ingredients-block").first()).toBeVisible();

  await openLayoutFromMenu(page);
  const sheet = layoutSheet(page);
  await sheet.getByRole("checkbox", { name: "Mise en place at the top", exact: true }).click();
  await sheet.getByRole("checkbox", { name: "Amounts in each step", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("cook-mise-en-place")).toHaveCount(0);
  await expect(page.getByTestId("step-ingredients-block")).toHaveCount(0);

  // With both lists off the page says so, in cook mode too, and one button brings them back.
  await expect(page.getByTestId("cook-ingredients-hidden")).toBeVisible();
  await page.getByTestId("recipe-header-cook-action").click();
  const cookMode = page.getByTestId("cook-mode-panel");
  await cookMode.getByRole("button", { name: "Show ingredients", exact: true }).click();
  await expect(cookMode.getByTestId("cook-mise-en-place")).toBeVisible();
  await expect(cookMode.getByText(/^For this step/)).toBeVisible();
});
