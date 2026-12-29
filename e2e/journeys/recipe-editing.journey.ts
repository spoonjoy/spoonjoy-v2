// Recipe create and edit on both devices (spec journey 7), as per-run scratch user 1: build a new
// recipe with two steps and their ingredients, rename it, add a third step on the Add Step page,
// change a step's ingredient, reorder the steps, delete a step and finally delete the recipe.
//
// Both device projects run this at the same time as the same scratch user, so each run's recipe
// title carries the project name and a timestamp; everything else the test touches belongs to that
// recipe. AI ingredient parsing is switched off in favour of manual entry (QA may have no OpenAI
// key), except for one deliberate parse on the Add Step page, which must not take the page down.
import { test as journeyTest, expect } from "./support/journey";
import type { Locator, Page } from "@playwright/test";
import { waitForHydrationOnLoad } from "./support/app-ready";
import { pathUrl, waitForHydration } from "./support/navigation";
import { chooseMenuItem } from "./support/menu";
import { personaStorageStatePath, scratchDesktop, scratchDesktopStorageStatePath, scratchStorageStatePath } from "./support/personas";
import { requiredLabel } from "./support/forms";
import { recordCookSyncRequests } from "./support/cook-sync-evidence";

const test = journeyTest.extend<{ cookSyncEvidence: void }>({
  cookSyncEvidence: [async ({ page }, use, testInfo) => {
    const recording = recordCookSyncRequests(page);
    try {
      await use();
    } finally {
      recording.stop();
      if (testInfo.status !== testInfo.expectedStatus) {
        const browser = await page.evaluate(() => ({
          visibility: document.visibilityState,
          online: navigator.onLine,
          readyState: document.readyState,
          syncStatus: document.querySelector('[data-testid="cook-sync-status"]')?.getAttribute("data-status") ?? null,
        })).catch(() => ({ unavailable: true }));
        await testInfo.attach("cook-sync-request-phases", {
          body: JSON.stringify({ ...recording.snapshot(), browser }, null, 2),
          contentType: "application/json",
        });
      }
    }
  }, { auto: true }],
});

// A 1×1 PNG: enough to be a real photo file for the import form.
const RECIPE_CARD_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

// A recipe page, not /recipes/new.
const RECIPE_URL = /\/recipes\/(?!new$)[^/?#]+$/;

// A step on the recipe page (StepCard articles, named "Step N").
function recipeStep(page: Page, stepNum: number) {
  return page.locator("#steps").getByRole("article", { name: `Step ${stepNum}`, exact: true });
}

// A step on the recipe's edit page (articles named "Step N").
function editPageStep(page: Page, stepNum: number) {
  return page.getByRole("region", { name: "Recipe steps" }).getByRole("article", { name: `Step ${stepNum}`, exact: true });
}

function ingredient(page: Page, name: string) {
  return page.getByRole("checkbox", { name, exact: true });
}

// Establish the initial synced state before checking deletion and its cache cleanup.
async function expectCookProgressSynced(page: Page) {
  await expect(page.getByTestId("cook-sync-status").locator("p:not([aria-hidden])")).toHaveText("Progress synced");
}

// The owner's recipe actions are in the header's ⋯ menu, as the Apple app's.
function chooseRecipeAction(page: Page, name: string) {
  return chooseMenuItem(page, page.getByTestId("recipe-header-more-action"), name);
}

// The message has stopped moving, all of it shows, and none of it is over this part of the page.
async function expectClear(message: Locator, part: Locator) {
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const moving = await message.evaluateAll((elements) => elements.some((element) => element.getAnimations().some((animation) => animation.playState === "running")));
      if (moving) return "still moving";
      const [over, under] = [await message.boundingBox(), await part.boundingBox()];
      if (!over || !under) return "not on the page";
      const apart = over.y + over.height <= under.y || under.y + under.height <= over.y || over.x + over.width <= under.x || under.x + under.width <= over.x;
      return apart ? "clear" : "covered";
    })
    .toBe("clear");
}

// Presses the middle of the button where it is. A locator's click would first scroll the button clear of what covers it.
async function pressInPlace(page: Page, button: Locator, isMobile: boolean) {
  const box = (await button.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
}

// A new recipe with one step, "Toast the bread", and its bread. Ends on the recipe's page.
async function createToastRecipe(page: Page, title: string) {
  await page.goto("/recipes/new");
  await waitForHydration(page);
  await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  const card = page.getByRole("article", { name: "Step 1", exact: true });
  await card.getByLabel("Instructions").fill("Toast the bread");
  await card.getByRole("switch", { name: "AI Parse" }).setChecked(false);
  await card.getByLabel("Quantity").fill("2");
  await card.getByLabel("Unit").fill("slice");
  await card.getByLabel("Ingredient", { exact: true }).fill("bread");
  await card.getByRole("button", { name: "Add ingredient" }).click();
  await expect(card.getByRole("button", { name: "Remove bread" })).toBeVisible();
  await page.getByRole("button", { name: "Create recipe", exact: true }).click();
  await expect(page).toHaveURL(RECIPE_URL);
}

test.describe("Recipe create and edit", () => {
  test.use({ storageState: scratchStorageStatePath(1) });

  test("a chef builds, renames, extends, reorders and deletes a recipe @mutates", async ({
    page,
    verifyAfterReload,
    expectAccessible,
    expectConsoleError,
  }, testInfo) => {
    // Many round trips to QA in one story; the default 60 s is too tight.
    test.setTimeout(180_000);
    const suffix = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const title = `Journey Toast ${suffix}`;
    const renamed = `Journey French Toast ${suffix}`;
    const recipeHeading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });

    // --- Build the recipe. The title is typed straight after the server markup arrives, before
    // hydration, so a controlled field that hydration resets would lose it (milestone 1's bug).
    await page.goto("/recipes/new", { waitUntil: "commit" });
    const titleField = page.getByLabel(requiredLabel("Title"), { exact: true });
    await titleField.fill(title);
    await waitForHydration(page);
    await page.getByLabel("Description", { exact: true }).fill("Crisp outside, soft inside.");
    await page.getByLabel("Servings", { exact: true }).fill("2 servings");
    await expect(titleField).toHaveValue(title);

    // Two steps with manual ingredients. Neither card's own "Save" is pressed (R-M3-1).
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    const firstCard = page.getByRole("article", { name: "Step 1", exact: true });
    await firstCard.getByLabel("Instructions").fill("Toast the bread");
    await firstCard.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await firstCard.getByLabel("Quantity").fill("2");
    await firstCard.getByLabel("Unit").fill("slice");
    await firstCard.getByLabel("Ingredient", { exact: true }).fill("bread");
    await firstCard.getByRole("button", { name: "Add ingredient" }).click();
    await expect(firstCard.getByRole("button", { name: "Remove bread" })).toBeVisible();

    await page.getByRole("button", { name: "Add step", exact: true }).click();
    const secondCard = page.getByRole("article", { name: "Step 2", exact: true });
    await secondCard.getByLabel("Instructions").fill("Butter the toast");
    await secondCard.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await secondCard.getByLabel("Quantity").fill("1");
    await secondCard.getByLabel("Unit").fill("tbsp");
    await secondCard.getByLabel("Ingredient", { exact: true }).fill("butter");
    await secondCard.getByRole("button", { name: "Add ingredient" }).click();
    await expect(secondCard.getByRole("button", { name: "Remove butter" })).toBeVisible();
    // Both cards' manual forms are on the page at once; their labels must not collide.
    await expectAccessible();

    await page.getByRole("button", { name: "Create recipe", exact: true }).click();
    await expect(page).toHaveURL(RECIPE_URL);
    const recipePath = new URL(page.url()).pathname;
    await expect(recipeHeading(title)).toBeVisible();
    await expect(recipeStep(page, 1)).toContainText("Toast the bread");
    await expect(recipeStep(page, 1).getByRole("checkbox", { name: "bread", exact: true })).toBeVisible();
    await expect(recipeStep(page, 2)).toContainText("Butter the toast");
    await expect(recipeStep(page, 2).getByRole("checkbox", { name: "butter", exact: true })).toBeVisible();
    await expectAccessible();

    await verifyAfterReload(async () => {
      await expect(recipeHeading(title)).toBeVisible();
      await expect(recipeStep(page, 1)).toContainText("Toast the bread");
      await expect(recipeStep(page, 1).getByRole("checkbox", { name: "bread", exact: true })).toBeVisible();
      await expect(recipeStep(page, 2)).toContainText("Butter the toast");
      await expect(recipeStep(page, 2).getByRole("checkbox", { name: "butter", exact: true })).toBeVisible();
    });

    // --- Rename it.
    await waitForHydration(page);
    await chooseRecipeAction(page, "Edit");
    await expect(page).toHaveURL(pathUrl(`${recipePath}/edit`));
    await expect(titleField).toHaveValue(title);
    await titleField.fill(renamed);
    await page.getByRole("button", { name: "Save recipe", exact: true }).click();
    await expect(page).toHaveURL(pathUrl(recipePath));
    await expect(recipeHeading(renamed)).toBeVisible();

    await verifyAfterReload(async () => {
      await expect(recipeHeading(renamed)).toBeVisible();
    });

    // --- Add a third step on the Add Step page. The AI box's text is typed straight after the
    // server markup arrives, before hydration: it has to survive hydration (bug 5) and then be
    // parsed through the page's own action (bug 1), which answers 200 whether or not QA can
    // parse, and the page stays.
    const parseResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname.startsWith(`${recipePath}/steps/new`),
    );
    await page.goto(`${recipePath}/steps/new`, { waitUntil: "commit" });
    const ingredientText = page.getByRole("textbox", { name: "Ingredient text" });
    await ingredientText.fill("2 tbsp honey");
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: "Add Step", exact: true })).toBeVisible();
    // Typing elsewhere moves focus, which re-renders the fields after hydration.
    await page.getByRole("textbox", { name: "Description", exact: true }).fill("Drizzle with honey");
    await expect(ingredientText).toHaveValue("2 tbsp honey");
    const parsed = await parseResponse;
    expect(new URL(parsed.url()).pathname).toBe(`${recipePath}/steps/new.data`);
    expect(parsed.status()).toBe(200);
    // Parsed, or a message that AI parsing is unavailable with the manual path; never "Page not found".
    await expect(page.getByRole("heading", { name: /^Ingredients \(\d+\)$/ }).or(page.getByRole("alert").filter({ hasText: /\S/ }))).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Add Step", exact: true })).toBeVisible();
    await expectAccessible();

    await page.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await page.getByLabel("Quantity").fill("2");
    await page.getByLabel("Unit").fill("tbsp");
    await page.getByLabel("Ingredient", { exact: true }).fill("honey");
    await page.getByRole("button", { name: "Add ingredient" }).click();
    await expect(page.getByRole("button", { name: "Remove honey" })).toBeVisible();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page).toHaveURL(/\/steps\/[^/?#]+\/edit(?:\?.*)?$/);
    await expect(page.getByRole("region", { name: "Notifications" }).getByRole("dialog", { name: "Step created successfully.", exact: true })).toBeVisible();

    // --- Change step 1's ingredient: bread becomes brioche.
    await page.getByRole("link", { name: "← Back to recipe" }).click();
    await expect(page).toHaveURL(pathUrl(`${recipePath}/edit`));
    await expect(page.getByRole("link", { name: "+ Add step" })).toHaveAttribute("href", `${recipePath}/steps/new`);
    await expect(editPageStep(page, 3)).toContainText("Drizzle with honey");
    await expect(editPageStep(page, 3)).toContainText("1 ingredient");
    await editPageStep(page, 1).getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Edit Step", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "+ Add ingredient" }).click();
    await page.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await page.getByLabel("Quantity").fill("2");
    await page.getByLabel("Unit").fill("slice");
    await page.getByLabel("Ingredient", { exact: true }).fill("brioche");
    await page.getByRole("button", { name: "Add ingredient" }).click();
    await expect(page.getByRole("button", { name: "Remove brioche" })).toBeVisible();

    await page.getByRole("button", { name: "Remove bread" }).click();
    const removeDialog = page.getByRole("alertdialog", { name: "Remove this ingredient?" });
    await removeDialog.getByRole("button", { name: "Remove it" }).click();
    await expect(page.getByRole("button", { name: "Remove bread" })).toHaveCount(0);

    await page.getByRole("button", { name: "Update", exact: true }).click();
    await expect(page).toHaveURL(pathUrl(`${recipePath}/edit`));

    // --- Reorder: "Butter the toast" moves up to step 1.
    await editPageStep(page, 2).getByRole("button", { name: "Move up" }).click();
    await expect(editPageStep(page, 1)).toContainText("Butter the toast");
    await expect(editPageStep(page, 2)).toContainText("Toast the bread");

    // --- Delete step 3 through its dialog.
    await editPageStep(page, 3).getByRole("button", { name: "Delete", exact: true }).click();
    const deleteStepDialog = page.getByRole("alertdialog", { name: "Delete step" });
    await deleteStepDialog.getByRole("button", { name: "Confirm" }).click();
    await expect(editPageStep(page, 3)).toHaveCount(0);

    // The recipe page shows the new order, the changed ingredient and no third step.
    await page.goto(recipePath);
    await expect(recipeHeading(renamed)).toBeVisible();
    await verifyAfterReload(async () => {
      await expect(recipeStep(page, 1)).toContainText("Butter the toast");
      await expect(recipeStep(page, 1).getByRole("checkbox", { name: "butter", exact: true })).toBeVisible();
      await expect(recipeStep(page, 2)).toContainText("Toast the bread");
      await expect(recipeStep(page, 2).getByRole("checkbox", { name: "brioche", exact: true })).toBeVisible();
      await expect(ingredient(page, "bread")).toHaveCount(0);
      await expect(recipeStep(page, 3)).toHaveCount(0);
      await expect(ingredient(page, "honey")).toHaveCount(0);
    });

    // --- Delete the recipe.
    await waitForHydration(page);
    await expectCookProgressSynced(page);
    const cachedProgressKeys = await page.evaluate((path) => Object.keys(localStorage).filter((key) =>
      key.startsWith("spoonjoy-cook-progress:") && key.endsWith(`:${path.split("/").at(-1)}`)), recipePath);
    expect(cachedProgressKeys).toHaveLength(1);
    await chooseRecipeAction(page, "Delete");
    const deleteRecipeDialog = page.getByRole("alertdialog", { name: /^Delete ".+"\?$/ });
    await deleteRecipeDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
    await verifyAfterReload(async () => {
      expect(await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), cachedProgressKeys)).toEqual([null]);
    });

    // Its page is gone. The browser logs the document's 404 as a console error; that one is
    // expected, and scoped to this recipe's URL.
    expectConsoleError(/Failed to load resource: the server responded with a status of 404/, {
      url: new RegExp(`${recipePath}$`),
    });
    await page.goto(recipePath);
    // The link says the recipe was deleted, rather than calling it a missing page.
    await expect(page.getByRole("heading", { level: 1, name: "This recipe was deleted." })).toBeVisible();
    await testInfo.attach("deleted-recipe-page", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });

  test("typed ingredients are kept when AI parsing is unavailable @mutates", async ({
    page,
    verifyAfterReload,
  }, testInfo) => {
    // QA has no OpenAI key, so the AI parse is unavailable there and the rule-based parser must
    // turn the typed lines into ingredients. Before, they were dropped on Create with no warning.
    test.setTimeout(120_000);
    const title = `Journey Pasta ${testInfo.project.name} ${Date.now().toString(36)}`;

    await page.goto("/recipes/new");
    await waitForHydration(page);
    await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    const card = page.getByRole("article", { name: "Step 1", exact: true });
    await card.getByLabel("Instructions").fill("Boil the pasta in salted water");
    await expect(card.getByRole("switch", { name: "AI Parse" })).toBeChecked();
    const parseResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname.startsWith("/recipes/new"),
    );
    await card.getByRole("textbox", { name: "Ingredient text" }).fill("1 lb spaghetti\n2 tbsp kosher salt");
    expect((await parseResponse).status()).toBe(200);
    await expect(card.getByRole("button", { name: "Remove spaghetti" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Remove kosher salt" })).toBeVisible();
    await testInfo.attach("rule-parsed-ingredients", { body: await card.screenshot(), contentType: "image/png" });

    await page.getByRole("button", { name: "Create recipe", exact: true }).click();
    await expect(page).toHaveURL(RECIPE_URL);
    await verifyAfterReload(async () => {
      await expect(recipeStep(page, 1).getByRole("checkbox", { name: "spaghetti", exact: true })).toBeVisible();
      await expect(recipeStep(page, 1).getByRole("checkbox", { name: "kosher salt", exact: true })).toBeVisible();
    });

    // --- Delete the recipe.
    await waitForHydration(page);
    await expectCookProgressSynced(page);
    await chooseRecipeAction(page, "Delete");
    const deleteRecipeDialog = page.getByRole("alertdialog", { name: /^Delete ".+"\?$/ });
    await deleteRecipeDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
  });

  test("a new recipe whose save gets no answer can be sent again with the message still up @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const title = `Journey Lost Save ${testInfo.project.name} ${Date.now().toString(36)}`;
    const createButton = page.getByRole("button", { name: "Create recipe", exact: true });
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const saveRequest = (url: URL) => url.pathname === "/recipes/new.data";

    // In a window this size the page ends with Create recipe in the corner where messages show.
    if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/recipes/new");
    await waitForHydration(page);
    await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);

    // No save reaches the server while the connection is down. Two are lost, and each may log an error.
    const lostSave = /^Failed to load resource: (?!the server responded)/;
    expectConsoleError(lostSave, { url: /\/recipes\/new\.data/, optional: true });
    expectConsoleError(lostSave, { url: /\/recipes\/new\.data/, optional: true });
    let lost = 0;
    await page.route(saveRequest, async (route) => {
      lost += 1;
      await route.abort("connectionreset");
    });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(createButton).toBeInViewport({ ratio: 1 });
    await pressInPlace(page, createButton, isMobile);
    await expect(lostMessage).toBeVisible();
    await expectClear(lostMessage, createButton);
    await testInfo.attach("lost-save-message", { body: await page.screenshot(), contentType: "image/png" });

    // The page's last line can be scrolled out from under it too.
    const lastLine = page.getByRole("contentinfo");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(lastLine).toBeInViewport({ ratio: 1 });
    await expectClear(lostMessage, lastLine);

    // Again from the keyboard, and it is lost again.
    await expect(createButton).toBeEnabled();
    await createButton.press("Enter");
    await expect.poll(() => lost).toBe(2);
    await expect(createButton).toBeEnabled();
    await expect(lostMessage).toBeVisible();
    await expectClear(lostMessage, createButton);

    // The connection is back: the same button, where it is, saves the recipe.
    await page.unroute(saveRequest);
    await pressInPlace(page, createButton, isMobile);
    await expect(page).toHaveURL(RECIPE_URL);
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    });
  });

  // ROADMAP: not something new: deleting a step again after a lost answer already worked, but the message covered its buttons.
  test("a step whose delete gets no answer can be deleted again with the message still up @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const title = `Journey Lost Delete ${testInfo.project.name} ${Date.now().toString(36)}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const deleteDialog = page.getByRole("alertdialog", { name: "Delete step" });
    const deleteStep = editPageStep(page, 1).getByRole("button", { name: "Delete", exact: true });

    await page.goto("/recipes/new");
    await waitForHydration(page);
    await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    const card = page.getByRole("article", { name: "Step 1", exact: true });
    await card.getByLabel("Instructions").fill("Toast the bread");
    await card.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await card.getByLabel("Quantity").fill("2");
    await card.getByLabel("Unit").fill("slice");
    await card.getByLabel("Ingredient", { exact: true }).fill("bread");
    await card.getByRole("button", { name: "Add ingredient" }).click();
    await expect(card.getByRole("button", { name: "Remove bread" })).toBeVisible();
    await page.getByRole("button", { name: "Create recipe", exact: true }).click();
    await expect(page).toHaveURL(RECIPE_URL);
    await page.goto(`${new URL(page.url()).pathname}/edit`);
    await waitForHydration(page);
    await expect(editPageStep(page, 1)).toContainText("Toast the bread");

    // The phone is on its side, where the box and the message have the least room.
    if (isMobile) await page.setViewportSize({ width: 734, height: 343 });
    const editRequest = (url: URL) => url.pathname.endsWith("/edit.data");
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/edit\.data/, optional: true });
    await page.route(editRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.abort("connectionreset");
    });
    await deleteStep.click();
    await deleteDialog.getByRole("button", { name: "Confirm" }).click();
    await expect(lostMessage).toBeVisible();
    await expect(deleteDialog).toHaveCount(0);

    // Asked again, the whole box is clear of the message, and Confirm works where it is.
    await page.unroute(editRequest);
    await deleteStep.click();
    await expectClear(lostMessage, deleteDialog);
    await testInfo.attach("lost-delete-message", { body: await page.screenshot(), contentType: "image/png" });
    await pressInPlace(page, deleteDialog.getByRole("button", { name: "Confirm" }), isMobile);
    await expect(editPageStep(page, 1)).toHaveCount(0);
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(page.getByRole("heading", { level: 1, name: "Edit Recipe", exact: true })).toBeVisible();
      await expect(editPageStep(page, 1)).toHaveCount(0);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("an ingredient whose save gets no answer keeps its words, and adding it again adds one @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    await createToastRecipe(page, `Journey Lost Ingredient ${testInfo.project.name} ${Date.now().toString(36)}`);
    await page.goto(`${new URL(page.url()).pathname}/edit`);
    await waitForHydration(page);
    await editPageStep(page, 1).getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Edit Step", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "+ Add ingredient" }).click();
    await page.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    const boxes = [page.getByLabel("Quantity"), page.getByLabel("Unit"), page.getByLabel("Ingredient", { exact: true })] as const;
    await boxes[0].fill("2");
    await boxes[1].fill("slice");
    await boxes[2].fill("brioche");

    // The server saves the ingredient, and the connection drops before its answer comes back.
    const stepRequest = (url: URL) => url.pathname.endsWith("/edit.data");
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/edit\.data/, optional: true });
    await page.route(stepRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    const addButton = page.getByRole("button", { name: "Add ingredient", exact: true });
    await addButton.click();
    await expect(lostMessage).toBeVisible();
    await expectClear(lostMessage, addButton);
    await expect(boxes[0]).toHaveValue("2");
    await expect(boxes[1]).toHaveValue("slice");
    await expect(boxes[2]).toHaveValue("brioche");
    await testInfo.attach("lost-ingredient-message", { body: await page.screenshot(), contentType: "image/png" });

    await page.unroute(stepRequest);
    await pressInPlace(page, addButton, isMobile);
    await expect(boxes[2]).toHaveValue("");
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(page.getByRole("button", { name: "Remove brioche" })).toHaveCount(1);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("a cook whose save gets no answer keeps its note, and logging it again logs one @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const suffix = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const note = `Journey lost cook ${suffix}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    await createToastRecipe(page, `Journey Lost Cook ${suffix}`);
    await waitForHydration(page);
    await chooseRecipeAction(page, "Log cook");
    const dialog = page.getByRole("dialog", { name: "Log a cook" });
    const noteField = dialog.getByLabel("Note", { exact: true });
    await noteField.fill(note);

    // The server logs the cook, and the connection drops before its answer comes back.
    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    await page.route(recipeRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    const logCook = dialog.getByRole("button", { name: "Log cook", exact: true });
    await logCook.click();
    await expect(lostMessage).toBeVisible();
    await expect(noteField).toHaveValue(note);
    await expect(logCook).toBeEnabled();
    await expectClear(lostMessage, logCook);
    await testInfo.attach("lost-cook-message", { body: await page.screenshot(), contentType: "image/png" });

    await page.unroute(recipeRequest);
    await pressInPlace(page, logCook, isMobile);
    await expect(dialog).toBeHidden();
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(page.getByRole("listitem").filter({ hasText: note })).toHaveCount(1);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("a cook changed after its answer was lost says the first was saved, opens it, and logs a second only when pressed again @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const suffix = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const notifications = page.getByRole("region", { name: "Notifications" });
    const lostMessage = notifications.getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const savedMessage = notifications.getByRole("dialog", { name: /^This cook was saved the first time you sent this\./ });
    const dialog = page.getByRole("dialog", { name: "Log a cook" });
    const noteField = dialog.getByLabel("Note", { exact: true });
    const logCook = dialog.getByRole("button", { name: "Log cook", exact: true });
    const cook = (note: string) => page.getByRole("listitem").filter({ hasText: note });
    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    await createToastRecipe(page, `Journey Changed Cook ${suffix}`);
    await waitForHydration(page);

    const logLostThenChanged = async (first: string, changed: string) => {
      expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
      expectConsoleError(/^Failed to load resource: the server responded with a status of 409/, { url: /\/recipes\/[^/]+\.data/, optional: true });
      await chooseRecipeAction(page, "Log cook");
      await noteField.fill(first);
      await page.route(recipeRequest, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        await route.fetch({ maxRedirects: 0 });
        await route.abort("connectionreset");
      });
      await logCook.click();
      await expect(lostMessage).toBeVisible();
      await page.unroute(recipeRequest);
      await noteField.fill(changed);
      await pressInPlace(page, logCook, isMobile);
      await expect(savedMessage).toBeVisible();
      await expect(noteField).toHaveValue(changed);
      await expect(logCook).toBeEnabled();
      await expectClear(savedMessage, logCook);
    };

    const opened = `Journey opened cook ${suffix}`;
    const dropped = `Journey dropped words ${suffix}`;
    await logLostThenChanged(opened, dropped);
    await testInfo.attach("saved-earlier-cook-message", { body: await page.screenshot(), contentType: "image/png" });
    await savedMessage.getByRole("button", { name: "Open it" }).click();
    await expect(page).toHaveURL(/\/recipes\/[^/?]+\?cook=[^#]+#cooks$/);
    await waitForHydration(page);
    await expect(dialog).toBeHidden();
    await expect(cook(opened)).toBeInViewport();

    const first = `Journey first cook ${suffix}`;
    const second = `Journey second cook ${suffix}`;
    await logLostThenChanged(first, second);
    await pressInPlace(page, logCook, isMobile);
    await expect(dialog).toBeHidden();
    await verifyAfterReload(async () => {
      await expect(cook(opened)).toHaveCount(1);
      await expect(cook(dropped)).toHaveCount(0);
      await expect(cook(first)).toHaveCount(1);
      await expect(cook(second)).toHaveCount(1);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("a cover photo changed after its answer was lost says the first was saved, and saves a second only when pressed again @mutates", async ({
    page,
    isMobile,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const suffix = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const first = `Journey first photo ${suffix}`;
    const second = `Journey second photo ${suffix}`;
    const notifications = page.getByRole("region", { name: "Notifications" });
    const lostMessage = notifications.getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const savedMessage = notifications.getByRole("dialog", { name: /^This photo was saved the first time you sent this\./ });
    const dialog = page.getByRole("dialog", { name: "Manage covers" });
    const noteField = dialog.getByLabel("Note", { exact: true });
    const save = dialog.getByRole("button", { name: "Save Spoon photo", exact: true });
    const savedCovers = dialog.getByRole("group", { name: "Saved covers" }).getByRole("article");
    const cook = (note: string) => page.getByRole("listitem").filter({ hasText: note });
    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    await createToastRecipe(page, `Journey Changed Photo ${suffix}`);
    await waitForHydration(page);

    await chooseRecipeAction(page, "Manage covers");
    await dialog.getByRole("checkbox", { name: "Make a styled cover" }).uncheck();
    await dialog.getByLabel("Recipe photo").setInputFiles({ name: "toast.png", mimeType: "image/png", buffer: RECIPE_CARD_PNG });
    await dialog.getByRole("button", { name: "Optional Spoon details" }).click();
    await noteField.fill(first);
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    expectConsoleError(/^Failed to load resource: the server responded with a status of 409/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    await page.route(recipeRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    await save.click();
    await expect(lostMessage).toBeVisible();
    await page.unroute(recipeRequest);

    await noteField.fill(second);
    await pressInPlace(page, save, isMobile);
    await expect(savedMessage).toBeVisible();
    await expect(noteField).toHaveValue(second);
    await expect(save).toBeEnabled();
    await expectClear(savedMessage, save);
    await testInfo.attach("saved-earlier-photo-message", { body: await page.screenshot(), contentType: "image/png" });

    await pressInPlace(page, save, isMobile);
    await expect(savedMessage).toHaveCount(0);
    await expect(savedCovers).toHaveCount(2);
    await verifyAfterReload(async () => {
      await expect(cook(first)).toHaveCount(1);
      await expect(cook(second)).toHaveCount(1);
      await chooseRecipeAction(page, "Manage covers");
      await expect(savedCovers).toHaveCount(2);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("deleting a recipe with the connection off keeps its page, and deleting it again removes it @mutates", async ({
    page,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const title = `Journey Lost Delete ${testInfo.project.name} ${Date.now().toString(36)}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const heading = page.getByRole("heading", { level: 1, name: title, exact: true });
    const confirmDelete = page.getByRole("alertdialog", { name: `Delete "${title}"?`, exact: true }).getByRole("button", { name: "Delete", exact: true });
    await createToastRecipe(page, title);
    await waitForHydration(page);

    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    await page.route(recipeRequest, (route) => (route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback()));
    await chooseRecipeAction(page, "Delete");
    await confirmDelete.click();
    await expect(lostMessage).toBeVisible();
    await expect(heading).toBeVisible();

    await page.unroute(recipeRequest);
    await chooseRecipeAction(page, "Delete");
    await confirmDelete.click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
    await expect(lostMessage).toHaveCount(0);
    await verifyAfterReload(async () => {
      await expect(page.getByRole("link", { name: title })).toHaveCount(0);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("deleting a recipe again after its delete landed without an answer goes to the recipes @mutates", async ({
    page,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const title = `Journey Landed Delete ${testInfo.project.name} ${Date.now().toString(36)}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const confirmDelete = page.getByRole("alertdialog", { name: `Delete "${title}"?`, exact: true }).getByRole("button", { name: "Delete", exact: true });
    await createToastRecipe(page, title);
    await waitForHydration(page);

    // The server deletes the recipe, and the connection drops before its answer comes back.
    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    await page.route(recipeRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    await chooseRecipeAction(page, "Delete");
    await confirmDelete.click();
    await expect(lostMessage).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();

    await page.unroute(recipeRequest);
    await chooseRecipeAction(page, "Delete");
    await confirmDelete.click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
    await verifyAfterReload(async () => {
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: title })).toHaveCount(0);
    });
  });

  // ROADMAP: not something new: checks a fix
  test("a cookbook made from the Save dialog without an answer is listed when it is sent again @mutates", async ({
    page,
    verifyAfterReload,
    expectConsoleError,
  }, testInfo) => {
    const suffix = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const cookbook = `Journey Lost Cookbook ${suffix}`;
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    const saveDialog = page.getByRole("dialog", { name: "Save to cookbook" });
    const cookbookToggle = saveDialog.getByRole("button", { name: cookbook, exact: true });
    const titleField = saveDialog.getByRole("textbox", { name: "Create new cookbook", exact: true });
    const createAndSave = saveDialog.getByRole("button", { name: "Create & Save", exact: true });
    await createToastRecipe(page, `Journey Lost Save ${suffix}`);
    await waitForHydration(page);
    await page.getByTestId("recipe-header-save-action").click();
    await titleField.fill(cookbook);

    // The server makes the cookbook, and the connection drops before its answer comes back.
    const recipeRequest = (url: URL) => /\/recipes\/[^/]+\.data$/.test(url.pathname);
    expectConsoleError(/^Failed to load resource: (?!the server responded)/, { url: /\/recipes\/[^/]+\.data/, optional: true });
    await page.route(recipeRequest, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch({ maxRedirects: 0 });
      await route.abort("connectionreset");
    });
    await createAndSave.click();
    await expect(lostMessage).toBeVisible();
    await expect(titleField).toHaveValue(cookbook);

    await page.unroute(recipeRequest);
    await createAndSave.click();
    await expect(cookbookToggle).toHaveAttribute("aria-pressed", "true");
    await expect(titleField).toHaveValue("");
    await verifyAfterReload(async () => {
      await waitForHydration(page);
      await page.getByTestId("recipe-header-save-action").click();
      await expect(cookbookToggle).toHaveCount(1);
      await expect(cookbookToggle).toHaveAttribute("aria-pressed", "true");
    });
  });

  test("a planned note that gets no answer leaves its sheet's fields and button clear of the message", async ({ page, isMobile, expectConsoleError }, testInfo) => {
    const lostMessage = page.getByRole("region", { name: "Notifications" }).getByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    await page.goto("/plan?week=2027-03-01");
    await waitForHydration(page);
    await page.getByRole("button", { name: "Plan a meal for Thursday", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Add to Thursday, Mar 4", exact: true });
    await sheet.getByRole("radio", { name: "Note", exact: true }).click();
    await sheet.getByRole("textbox", { name: "Title", exact: true }).fill("Eat out");
    const note = sheet.getByRole("textbox", { name: "Note", exact: true });
    await note.fill("Tacos on Main Street");

    // Neither press reaches the server, so the plan stays as it was.
    const lostSave = /^Failed to load resource: (?!the server responded)/;
    expectConsoleError(lostSave, { url: /\/plan\.data/, optional: true });
    expectConsoleError(lostSave, { url: /\/plan\.data/, optional: true });
    let lost = 0;
    await page.route((url) => url.pathname === "/plan.data", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      lost += 1;
      await route.abort("connectionreset");
    });
    const addNote = sheet.getByRole("button", { name: "Add note", exact: true });
    await addNote.click();
    await expect(lostMessage).toBeVisible();
    await expectClear(lostMessage, addNote);
    await expectClear(lostMessage, note);
    await testInfo.attach("lost-note-message", { body: await page.screenshot(), contentType: "image/png" });

    // The button takes a second press where it is, with the message still up.
    await expect(addNote).toBeEnabled();
    await pressInPlace(page, addNote, isMobile);
    await expect.poll(() => lost).toBe(2);
    await expect(lostMessage).toBeVisible();
    await expect(note).toHaveValue("Tacos on Main Street");
  });

  // Every cook chooses who can see each recipe. A recipe the cook
  // keeps to Only me stays theirs after a reload, while a signed-out visitor and another cook get
  // a 404 for its page and its API record, and find it in neither search nor the sitemap.
  test("a recipe kept to Only me is missing for everyone else, on every surface @mutates", async ({
    page,
    browser,
    verifyAfterReload,
  }, testInfo) => {
    test.setTimeout(120_000);
    const title = `Journey Secret Stew ${testInfo.project.name} ${Date.now().toString(36)}`;

    await page.goto("/recipes/new");
    await waitForHydration(page);
    await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);
    const choice = page.getByRole("radiogroup", { name: "Who can see this recipe" });
    await choice.getByRole("radio", { name: /^Only me/ }).check();
    // A step, because the sitemap lists only recipes with steps: without one its absence below would prove nothing.
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    const step = page.getByRole("article", { name: "Step 1", exact: true });
    await step.getByLabel("Instructions").fill("Simmer the stew");
    await step.getByRole("switch", { name: "AI Parse" }).setChecked(false);
    await page.getByRole("button", { name: "Create recipe", exact: true }).click();
    await expect(page).toHaveURL(RECIPE_URL);
    const recipePath = new URL(page.url()).pathname;
    const recipeId = recipePath.split("/").pop()!;
    await verifyAfterReload(async () => {
      await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    });
    await testInfo.attach("private-recipe-owner-view", { body: await page.screenshot(), contentType: "image/png" });

    // The editor shows the choice the cook made, after a reload.
    await page.goto(`${recipePath}/edit`);
    await waitForHydration(page);
    const saved = page.getByRole("radiogroup", { name: "Who can see this recipe" });
    await verifyAfterReload(async () => {
      await expect(saved.getByRole("radio", { name: /^Only me/ })).toBeChecked();
      await expect(saved.getByRole("radio", { name: /^Public/ })).not.toBeChecked();
    });
    await testInfo.attach("private-recipe-choice-after-reload", { body: await saved.screenshot({ animations: "disabled" }), contentType: "image/png" });
    await page.goto(recipePath);

    // The cook reads it over the API and finds it in their own search, so its absence below means something.
    expect((await page.request.get(`/api/v1/recipes/${recipeId}`)).status(), "its cook: API").toBe(200);
    await page.goto(`/search?q=${encodeURIComponent(title)}`);
    await expect(page.getByRole("region", { name: "Search results" }).getByRole("link", { name: new RegExp(title) })).toBeVisible();

    const others: Array<{ who: string; storageState: string | { cookies: []; origins: [] } }> = [
      { who: "signed out", storageState: { cookies: [], origins: [] } },
      { who: "another cook", storageState: personaStorageStatePath("friend") },
    ];
    for (const { who, storageState } of others) {
      const other = await browser.newContext({ storageState });
      try {
        const otherPage = await other.newPage();
        waitForHydrationOnLoad(otherPage);
        const response = await otherPage.goto(recipePath);
        expect(response?.status(), `${who}: recipe page`).toBe(404);
        await testInfo.attach(`private-recipe-${who.replace(" ", "-")}-view`, { body: await otherPage.screenshot(), contentType: "image/png" });

        await otherPage.goto(`/search?q=${encodeURIComponent(title)}`);
        await expect(otherPage.getByRole("heading", { name: `Results for "${title}"`, exact: true })).toBeVisible();
        await expect(otherPage.getByRole("link", { name: new RegExp(title) }), `${who}: search`).toHaveCount(0);

        expect((await other.request.get(`/api/v1/recipes/${recipeId}`)).status(), `${who}: API`).toBe(404);
        const sitemap = await other.request.get("/sitemap.xml");
        expect(sitemap.ok()).toBe(true);
        expect(await sitemap.text(), `${who}: sitemap`).not.toContain(recipeId);
      } finally {
        await other.close();
      }
    }

    // --- Delete the recipe.
    await page.goto(recipePath);
    await waitForHydration(page);
    await expectCookProgressSynced(page);
    await chooseRecipeAction(page, "Delete");
    const deleteRecipeDialog = page.getByRole("alertdialog", { name: /^Delete ".+"\?$/ });
    await deleteRecipeDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveURL(pathUrl("/recipes"));
  });

  // The cook (scratch 1) makes a household and its desktop twin joins through the invite link, so the twin is the
  // household member; the friend persona is the cook outside it. Both device projects run this at once, each with its
  // own household and recipe, but the same two people, so the member's leaving below is tidying, not a check: they may
  // still share the other run's household. The member and then the cook leave at the end, so the household is gone.
  test("a recipe kept to Household reads for a household member after a reload, and is missing for another cook @mutates", async ({
    page,
    browser,
    verifyAfterReload,
  }, testInfo) => {
    test.setTimeout(120_000);
    const stamp = `${testInfo.project.name} ${Date.now().toString(36)}`;
    const title = `Journey Household Stew ${stamp}`;
    const householdName = `Journey Household ${stamp}`;

    // --- The cook makes a household and an invite link, and the twin joins it.
    await page.goto("/households");
    await waitForHydration(page);
    await page.getByLabel("Household name").fill(householdName);
    await page.getByRole("button", { name: "Create household", exact: true }).click();
    await expect(page).toHaveURL(/\/households\/[0-9a-f-]{36}$/);
    const householdPath = new URL(page.url()).pathname;
    let recipePath = "";
    const member = await browser.newContext({ storageState: scratchDesktopStorageStatePath(1) });
    try {
      await page.getByRole("button", { name: "Copy invite link", exact: true }).click();
      const linkField = page.getByLabel("Invite link");
      await expect(linkField).toHaveValue(/\/join\/[A-Za-z0-9_-]{43}$/);
      const invitePath = new URL(await linkField.inputValue()).pathname;

      const memberPage = await member.newPage();
      waitForHydrationOnLoad(memberPage);
      await memberPage.goto(invitePath);
      await waitForHydration(memberPage);
      await memberPage.getByRole("button", { name: "Join household", exact: true }).click();
      await expect(memberPage).toHaveURL(pathUrl(householdPath));
      // This run's own join, not the other device project's: the cook sees the member in this household's People.
      await page.reload({ waitUntil: "load" });
      await expect(page.getByRole("list", { name: "People" }).getByText(scratchDesktop(1).username, { exact: true })).toBeVisible();

      // --- The cook saves a recipe as Household.
      await page.goto("/recipes/new");
      await waitForHydration(page);
      await page.getByLabel(requiredLabel("Title"), { exact: true }).fill(title);
      const choice = page.getByRole("radiogroup", { name: "Who can see this recipe" });
      await choice.getByRole("radio", { name: /^Household/ }).check();
      await page.getByRole("button", { name: "Create recipe", exact: true }).click();
      await expect(page).toHaveURL(RECIPE_URL);
      recipePath = new URL(page.url()).pathname;
      const recipeId = recipePath.split("/").pop()!;
      await verifyAfterReload(async () => {
        await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      });

      // --- The member reads it, after a reload too, and over the API.
      expect((await memberPage.goto(recipePath))?.status(), "household member: recipe page").toBe(200);
      await memberPage.reload({ waitUntil: "load" });
      await expect(memberPage.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      await testInfo.attach("household-recipe-member-view", { body: await memberPage.screenshot(), contentType: "image/png" });
      expect((await member.request.get(`/api/v1/recipes/${recipeId}`)).status(), "household member: API").toBe(200);

      // --- Another signed-in cook, outside the household, finds nothing.
      const stranger = await browser.newContext({ storageState: personaStorageStatePath("friend") });
      try {
        const strangerPage = await stranger.newPage();
        waitForHydrationOnLoad(strangerPage);
        expect((await strangerPage.goto(recipePath))?.status(), "another cook: recipe page").toBe(404);
        await testInfo.attach("household-recipe-another-cook-view", { body: await strangerPage.screenshot(), contentType: "image/png" });
        expect((await stranger.request.get(`/api/v1/recipes/${recipeId}`)).status(), "another cook: API").toBe(404);
      } finally {
        await stranger.close();
      }
    } finally {
      // --- Tidy up, even after a failure: the member leaves, the recipe goes, and the cook leaves, which ends it.
      const memberPage = member.pages()[0];
      if (memberPage) {
        await memberPage.goto(householdPath);
        await waitForHydration(memberPage);
        const leave = memberPage.getByRole("button", { name: "Leave household", exact: true });
        if (await leave.isVisible()) {
          await leave.click();
          await memberPage.waitForURL(pathUrl("/households"));
        }
      }
      await member.close();
      if (recipePath) {
        await page.goto(recipePath);
        await waitForHydration(page);
        await expectCookProgressSynced(page);
        await chooseRecipeAction(page, "Delete");
        await page.getByRole("alertdialog", { name: /^Delete ".+"\?$/ }).getByRole("button", { name: "Delete", exact: true }).click();
        await page.waitForURL(pathUrl("/recipes"));
      }
      await page.goto(householdPath);
      await waitForHydration(page);
      await page.getByRole("button", { name: "Leave household", exact: true }).click();
      await expect(page).toHaveURL(pathUrl("/households"));
    }
  });

  // QA has no OpenAI key (see AGENTS.md), so import answers that it isn't switched on rather than
  // reading the page; if that secret is ever added to QA, this test must import a seeded page
  // instead. It writes nothing, so it is not tagged @mutates.
  test("a chef is offered import first on New Recipe, by link, text or photo, and gets a plain answer when it is unavailable", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto("/recipes/new");
    await waitForHydration(page);
    const importHeading = page.getByRole("heading", { name: "Start from a recipe you already have." });
    await expect(importHeading).toBeVisible();
    await expect(page.getByRole("radio", { name: "From a link", exact: true })).toHaveAttribute("aria-checked", "true");
    // The answer shows under the field it is about, as that field's error.
    const importAnswer = page.getByText("Importing isn't switched on here yet. You can still write the recipe below.", { exact: true });

    await page.getByLabel(requiredLabel("Recipe link"), { exact: true }).fill("https://example.com/recipes/weeknight-soup");
    await page.getByRole("button", { name: "Import recipe", exact: true }).click();
    await expect(importAnswer).toBeVisible();
    await expect(page).toHaveURL(pathUrl("/recipes/new"));
    const linkField = page.getByLabel(requiredLabel("Recipe link"), { exact: true });
    await linkField.fill("https://example.com/recipes/another-soup");
    await expect(linkField).not.toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: "Import recipe", exact: true }).click();
    await expect(importAnswer).toBeVisible();
    await expect(linkField).toHaveAttribute("aria-invalid", "true");
    await expect(linkField).toBeFocused();

    await page.getByRole("radio", { name: "Paste text", exact: true }).click();
    await expect(page.getByLabel(requiredLabel("Recipe text"), { exact: true })).toBeVisible();
    await expect(importAnswer).toHaveCount(0);
    await expectAccessible();

    // A photo reaches the server: one that went missing on the way would be answered with
    // "Choose a photo of the recipe." instead.
    await page.getByRole("radio", { name: "From a photo", exact: true }).click();
    await page.getByLabel(requiredLabel("Recipe photo"), { exact: true }).setInputFiles({
      name: "recipe-card.png",
      mimeType: "image/png",
      buffer: RECIPE_CARD_PNG,
    });
    await page.getByRole("button", { name: "Import recipe", exact: true }).click();
    await expect(importAnswer).toBeVisible();
    await expect(page.getByRole("radio", { name: "From a photo", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page).toHaveURL(pathUrl("/recipes/new"));
    await expectAccessible();
  });
});
