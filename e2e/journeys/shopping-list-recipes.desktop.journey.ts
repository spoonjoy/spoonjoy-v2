// The shopping list on a wide window lists, beside the list, the chef's recipes its items came from, with how much of
// each is left to buy, as spoonjoy-apple shows them on an iPad (ShoppingWithRecipeSources, its parity-shopping-ipad
// shots). The seeded chef's list holds Lemon Herb Rice's jasmine rice, lemon and parsley. Read-only, as the chef.
// Desktop Chrome only: each describe sets its own window. A phone-width window shows the list alone.
import { test, expect } from "./support/journey";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test as streamingTest, type Page } from "@playwright/test";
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
  await expect(recipeSources(page).getByTestId("shopping-recipe-source-cover-qa-kitchen-recipe-lemon-rice")).toBeVisible();

  await lemonRice.click();
  await expect(page.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true })).toBeVisible();
}

streamingTest.describe("The shopping list while its HTML arrives", () => {
  streamingTest.use({ storageState: personaStorageStatePath("chef"), javaScriptEnabled: false });

  for (const width of [390, 1024, 1440]) {
    streamingTest(`keeps the header and list still at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const answer = await page.request.get(SHOPPING_LIST);
      expect(answer.status()).toBe(200);
      const html = await answer.text();
      const split = html.indexOf('<aside class="sj-shopping-sources"');
      expect(split).toBeGreaterThan(0);
      const base = new URL(answer.url()).origin;
      const first = html.slice(0, split).replace("<head>", `<head><base href="${base}/">`);
      let finish: (() => void) | undefined;
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.write(first);
        finish = () => response.end(html.slice(split));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address() as AddressInfo;
        await page.goto(`http://127.0.0.1:${address.port}/shopping-list`, { waitUntil: "commit" });
        const header = page.getByTestId("shopping-list-page-header");
        const board = page.getByTestId("shopping-list-checklist-board");
        await expect(board).toBeVisible();
        await expect(page.getByTestId("shopping-recipe-sources")).toHaveCount(0);
        await expect.poll(() => page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).every((link) => link.sheet !== null)
        )).toBe(true);
        await page.evaluate(() => document.fonts.ready);
        const beforeHeader = await header.boundingBox();
        const beforeBoard = await board.boundingBox();
        expect(beforeHeader).not.toBeNull();
        expect(beforeBoard).not.toBeNull();

        finish!();
        await expect(page.getByTestId("shopping-recipe-sources")).toBeAttached();
        const afterHeader = await header.boundingBox();
        const afterBoard = await board.boundingBox();
        expect(afterHeader?.x).toBeCloseTo(beforeHeader!.x, 1);
        expect(afterHeader?.y).toBeCloseTo(beforeHeader!.y, 1);
        expect(afterHeader?.width).toBeCloseTo(beforeHeader!.width, 1);
        expect(afterHeader?.height).toBeCloseTo(beforeHeader!.height, 1);
        expect(afterBoard?.x).toBeCloseTo(beforeBoard!.x, 1);
        expect(afterBoard?.y).toBeCloseTo(beforeBoard!.y, 1);
        expect(afterBoard?.width).toBeCloseTo(beforeBoard!.width, 1);
        expect(afterBoard?.height).toBeCloseTo(beforeBoard!.height, 1);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });
  }
});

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
