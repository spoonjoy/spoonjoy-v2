// Public recipe list (read-only, signed out): browsing reaches every public recipe, not only the 48
// newest (2026-10-09: the seeded risotto fell off the capped list and could not be reached). QA
// holds many unrelated recipes from other journeys and legacy data, well past one page, so "Show
// more" is there; nothing asserts counts or positions beyond that.
import { test, expect } from "./support/journey";
import { expectNoHydrationErrors } from "./support/hydration";
import { pathUrl, seededRecipeLink, waitForHydration } from "./support/navigation";
import { PAGER_OLDEST_RECIPE } from "../../scripts/seed-qa-kitchen.mjs";

const MAX_PAGES = 40;

test.describe("Public recipes", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("Show more appends the next recipes in place and moves focus to the first new one", async ({ page, expectAccessible }) => {
    const main = page.getByRole("main");
    const showMore = main.getByRole("link", { name: "Show more recipes", exact: true });
    const rows = main.getByRole("listitem");

    await page.goto("/recipes");
    await waitForHydration(page);
    await expect(page.getByRole("heading", { name: "All public recipes", exact: true })).toBeVisible();
    await expectNoHydrationErrors(page);
    // Without JavaScript it is a link to the page after a cursor.
    await expect(showMore).toHaveAttribute("href", /^\/recipes\?after=[A-Za-z0-9_-]+$/);
    const firstPage = await rows.count();
    await expectAccessible();

    await showMore.click();
    await expect.poll(() => rows.count()).toBeGreaterThan(firstPage);
    await expect(rows.nth(firstPage).getByRole("link")).toBeFocused();
    await expect(page.locator("[data-ouro-show-more-status]")).toHaveText(`Showing ${await rows.count()} recipes`);
    // Appending stays on /recipes, so Back leaves the list rather than undoing a page.
    await expect(page).toHaveURL(/\/recipes$/);
    await expectAccessible();
  });

  // The view switch shows for every signed-in cook; the pick is a cookie in this browser (`sj_recipe_view`).
  test("List shows a compact line per recipe and keeps the pick across a reload", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
    const main = page.getByRole("main");
    const views = main.getByRole("radiogroup", { name: "Recipe view", exact: true });
    const firstRow = main.getByRole("listitem").first();

    await page.goto("/recipes");
    await waitForHydration(page);
    await expect(views.getByRole("radio", { name: "Pictures", exact: true })).toBeChecked();
    const picturesHeight = (await firstRow.boundingBox())!.height;

    await views.getByRole("radio", { name: "List", exact: true }).click();
    await expect(views.getByRole("radio", { name: "List", exact: true })).toBeChecked();
    // A line is shorter than a row with its picture and description.
    await expect.poll(async () => (await firstRow.boundingBox())!.height).toBeLessThan(picturesHeight);
    await expectAccessible();

    await verifyAfterReload(async () => {
      await expect(views.getByRole("radio", { name: "List", exact: true })).toBeChecked();
    });
    await expectNoHydrationErrors(page);
    // The first screen: the switch on List and the first lines under it.
    await views.scrollIntoViewIfNeeded();
    await testInfo.attach("recipes-list-view", { body: await page.screenshot(), contentType: "image/png" });
  });

  // Forking is only a button on the recipe page, so its address opened as a link shows the recipe
  // (it answered a bare 400 before).
  // ROADMAP: not something new: checks a fix
  test("a fork address opened as a link shows the recipe", async ({ page }) => {
    await page.goto(`/recipes/${PAGER_OLDEST_RECIPE.id}/fork`);
    await expect(page).toHaveURL(pathUrl(`/recipes/${PAGER_OLDEST_RECIPE.id}`));
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: PAGER_OLDEST_RECIPE.title, exact: true })).toBeVisible();
    await expectNoHydrationErrors(page);
  });

  test("following the next-page links reaches the oldest seeded recipe", async ({ page }) => {
    test.setTimeout(180_000);
    const main = page.getByRole("main");
    // The paging fixture's recipes are dated 2020, older than anything else on QA, so its oldest
    // one is the last row the newest-first list reaches.
    const oldest = seededRecipeLink(main, PAGER_OLDEST_RECIPE.title, `/recipes/${PAGER_OLDEST_RECIPE.id}`);
    const showMore = main.getByRole("link", { name: "Show more recipes", exact: true });

    await page.goto("/recipes");

    let path: string | null = "/recipes";
    let pages = 0;
    while (path && pages < MAX_PAGES) {
      if (pages > 0) await page.goto(path);
      pages += 1;
      if (await oldest.isVisible()) break;
      path = (await showMore.count()) > 0 ? await showMore.getAttribute("href") : null;
    }

    await expect(oldest).toBeVisible();

    // The recipe itself, server-rendered for a signed-out visitor, hydrates without a mismatch.
    await page.goto(`/recipes/${PAGER_OLDEST_RECIPE.id}`);
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: PAGER_OLDEST_RECIPE.title, exact: true })).toBeVisible();
    await expectNoHydrationErrors(page);
  });
});
