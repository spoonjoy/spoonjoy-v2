// What somebody typed and hasn't sent is there when they open the page again after closing it, and the browser asks
// nothing on the way out. Closed the way a tab is, so its "Leave page?" box would show here if a page asked for one.
// Nothing is sent, so the seeded friend's own kitchen stays as it was.
import type { Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/app-ready";
import { personaStorageStatePath } from "./support/personas";

test.use({ storageState: personaStorageStatePath("friend") });

/** Closes the tab and opens the page in a new one, failing if the browser asked before it closed. */
async function closeAndOpenAgain(page: Page, path: string): Promise<Page> {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  // Opened first, because WebKit's browser goes with its last tab.
  const next = await page.context().newPage();
  const closed = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closed;
  expect(asked, "boxes the browser opened").toEqual([]);
  return open(next, path);
}

async function open(page: Page, path: string): Promise<Page> {
  await page.goto(path);
  await waitForHydration(page);
  return page;
}

// ROADMAP: What you typed and hadn't sent is still there when you open the page again.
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

// ROADMAP: What you typed and hadn't sent is still there when you open the page again.
test("a note for one day comes back on that day only", async ({ page }, testInfo) => {
  const path = "/plan?week=2027-03-01";
  const noteFor = async (tab: Page, weekday: string, date: string) => {
    await tab.getByRole("button", { name: `Plan a meal for ${weekday}`, exact: true }).click();
    const sheet = tab.getByRole("dialog", { name: new RegExp(date) });
    await sheet.getByRole("radio", { name: "Note", exact: true }).click();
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
