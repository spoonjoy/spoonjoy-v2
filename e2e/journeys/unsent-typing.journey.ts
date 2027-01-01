// What somebody typed and hasn't sent is there when they open the page again after closing it, and the browser asks
// nothing on the way out.
// Nothing is sent, so the seeded friend's own kitchen stays as it was.
import type { Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration, waitForHydrationOnLoad } from "./support/app-ready";
import { personaStorageStatePath } from "./support/personas";
import { clickInSheet } from "./support/sheet";

test.use({ storageState: personaStorageStatePath("friend") });

/** Closes the tab and opens the page in a new one, failing if the page would have the browser ask first. */
async function closeAndOpenAgain(page: Page, path: string): Promise<Page> {
  // Asked of the page itself: closing with the browser's own box allowed leaves WebKit's next tab unable to load.
  const letsGo = await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(letsGo, "the page closes without a box").toBe(true);
  const context = page.context();
  await page.close();
  const again = await context.newPage();
  waitForHydrationOnLoad(again);
  return open(again, path);
}

async function open(page: Page, path: string): Promise<Page> {
  await page.goto(path);
  await waitForHydration(page);
  return page;
}

// ROADMAP: not something new: replaces the browser's warning about losing typed text by keeping the text
test("a recipe half written comes back after its tab is closed, until Cancel", async ({ page }, testInfo) => {
  const title = (tab: Page) => tab.getByRole("textbox", { name: "Title" });
  const instructions = (tab: Page) => tab.getByRole("article", { name: "Step 1", exact: true }).getByRole("textbox", { name: "Instructions" });

  await open(page, "/recipes/new");
  await title(page).fill("Half-written stew");
  await page.getByRole("button", { name: "Add Step" }).click();
  await instructions(page).fill("Brown the onions slowly.");

  const again = await closeAndOpenAgain(page, "/recipes/new");
  await expect(title(again)).toHaveValue("Half-written stew");
  await expect(instructions(again)).toHaveValue("Brown the onions slowly.");
  await testInfo.attach("unsent-recipe", { body: await again.screenshot(), contentType: "image/png" });

  await again.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(again).not.toHaveURL(/\/recipes\/new/);
  await open(again, "/recipes/new");
  await expect(again.getByRole("button", { name: "Add Step" })).toBeEnabled();
  await expect(title(again)).toHaveValue("");
  await expect(instructions(again)).toHaveCount(0);
});

// ROADMAP: not something new: replaces the browser's warning about losing typed text by keeping the text
test("an unsent change to a step's saved description comes back", async ({ page }, testInfo) => {
  const STEP = "/recipes/qa-kitchen-recipe-risotto/steps/qa-kitchen-recipe-risotto-step-1/edit";
  const description = (tab: Page) => tab.getByRole("textbox", { name: "Description", exact: true });

  await open(page, STEP);
  await expect(description(page)).toHaveValue("Steep saffron in warm stock.");
  await description(page).fill("Steep saffron in warm stock for ten minutes.");

  const again = await closeAndOpenAgain(page, STEP);
  await expect(description(again)).toHaveValue("Steep saffron in warm stock for ten minutes.");
  await testInfo.attach("unsent-step", { body: await again.screenshot(), contentType: "image/png" });
});

// ROADMAP: not something new: keeps words typed while a page is still starting
test("a change typed into a saved description before the page is ready stays", async ({ page }) => {
  const description = page.getByRole("textbox", { name: "Description", exact: true });
  let letCodeLoad = () => {};
  const held = new Promise<void>((resolve) => { letCodeLoad = resolve; });
  await page.route("**/assets/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/recipes/qa-kitchen-recipe-risotto/steps/qa-kitchen-recipe-risotto-step-1/edit", { waitUntil: "commit" });
  await description.fill("Steep saffron before the page is ready.");
  letCodeLoad();
  await waitForHydration(page);
  await expect(description).toHaveValue("Steep saffron before the page is ready.");
});

// ROADMAP: not something new: replaces the browser's warning about losing typed text by keeping the text
test("a note for one day comes back on that day only", async ({ page }, testInfo) => {
  const path = "/plan?week=2027-03-01";
  const noteFor = async (tab: Page, weekday: string, date: string) => {
    await tab.getByRole("button", { name: `Plan a meal for ${weekday}`, exact: true }).click();
    const sheet = tab.getByRole("dialog", { name: new RegExp(date) });
    await clickInSheet(sheet, sheet.getByRole("radio", { name: "Note", exact: true }));
    return sheet;
  };

  await open(page, path);
  const typed = await noteFor(page, "Thursday", "Mar 4");
  await typed.getByRole("textbox", { name: "Title", exact: true }).fill("Eat out");

  const again = await closeAndOpenAgain(page, path);
  const friday = await noteFor(again, "Friday", "Mar 5");
  await expect(friday.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("");
  await friday.getByRole("button", { name: "Close", exact: true }).click();
  await expect(friday).toBeHidden();
  const thursday = await noteFor(again, "Thursday", "Mar 4");
  await expect(thursday.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Eat out");
  await testInfo.attach("unsent-note", { body: await again.screenshot(), contentType: "image/png" });
});
