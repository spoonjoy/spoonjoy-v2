// Cooking Lemon Herb Rice on both devices: the ingredient checklist, step outputs and scale persist
// across reloads and visits, cook mode walks the steps with scaled quantities and resumes at the
// step it was left on, and cook mode adds exactly one history entry that Exit or Back removes
// (R-M2-4), so leaving the recipe afterwards takes one Back.
//
// On QA a signed-in cook's progress lives in their account (cook-session sync, bug 16), not in the
// browser, so it outlasts a test's browser context. The tests that change progress therefore run
// as scratch index 7 with per-device twins — the base account on iPhone WebKit, its desktop twin
// on desktop Chrome (AGENTS.md's scratch table) — so the two device projects never race on one
// account, reset that cook's Lemon Herb Rice progress through the cook-session API before they
// start, and wait for the account's answer to the saving PATCH before a reload, so the reload
// proves the account kept the change. The history tests
// open the recipe from the chef's kitchen home (a scratch cook's home lists no recipes) and change
// no progress, so the chef's progress on Lemon Herb Rice stays untouched.
import { test, expect, appendConsoleIssues, assertNoConsoleIssues, watchConsole } from "./support/journey";
import { waitForHydrationOnLoad } from "./support/app-ready";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { cookProgressSaved, resetCookProgress } from "./support/cook-progress";
import { expectNoHydrationErrors } from "./support/hydration";
import { pathUrl, recipeLink, seededRecipeLink, waitForHydration } from "./support/navigation";
import { personaStorageStatePath, scratchForProject, scratchStorageStateForProject } from "./support/personas";
import { expectScale, stepScaleUp } from "./support/recipe-scale";

const LEMON_RICE_ID = "qa-kitchen-recipe-lemon-rice";
const LEMON_RICE = `/recipes/${LEMON_RICE_ID}`;
// The seeded ingredient id (scripts/seed-qa-kitchen.mjs: <recipe id>-ingredient-<step>-<slug>).
const JASMINE_RICE_ID = `${LEMON_RICE_ID}-ingredient-1-jasmine-rice`;
const CHICKEN_STOCK_ID = `${LEMON_RICE_ID}-ingredient-1-chicken-stock`;
// A checklist row's amount is the end of its checkbox's description (its aisle comes first).
function amount(text: string) {
  return new RegExp(`(^| )${text}$`);
}
// The recipe with no hash: cook mode closed.
const LEMON_RICE_URL = new RegExp(`^https?://[^/]+${LEMON_RICE}$`);
const LEMON_RICE_COOK_URL = new RegExp(`^https?://[^/]+${LEMON_RICE}#cook$`);
const SCRATCH_INDEX = 7;
const TOMATO_SOUP_ID = "qa-kitchen-recipe-tomato-soup";
const TOMATO_SOUP = `/recipes/${TOMATO_SOUP_ID}`;

// Whole on screen and on top where it is, so a tap at its centre reaches it: nothing, the top bar included, covers it.
async function expectInViewAndUncovered(locator: Locator, what: string) {
  await expect(locator, `${what} is whole on screen`).toBeInViewport({ ratio: 1 });
  await expect.poll(() => locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = element.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && (hit === element || element.contains(hit));
  }), { message: `a tap at the centre of ${what} reaches it` }).toBe(true);
}

function recipeHeading(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true });
}

function kitchenHeading(page: Page) {
  return page.getByRole("heading", { level: 1, name: "My Kitchen", exact: true });
}

function syncStatus(page: Page) {
  return page.getByTestId("cook-sync-status").locator("p:not([aria-hidden])");
}

// Home, then Lemon Herb Rice through its link, so the recipe has an in-app page before it.
async function openLemonRiceFromHome(page: Page) {
  await page.goto("/");
  await waitForHydration(page);
  await expect(kitchenHeading(page)).toBeVisible();
  await recipeLink(page.getByRole("main"), "Lemon Herb Rice", LEMON_RICE).click();
  await expect(page).toHaveURL(pathUrl(LEMON_RICE));
  await expect(recipeHeading(page)).toBeVisible();
  await expectNoHydrationErrors(page);
}

// Opens the recipe and waits until the page has read the cook's progress from their account. The
// server renders it with no progress; the progress arrives after hydration, which must not mismatch.
async function openLemonRiceDirectly(page: Page) {
  await page.goto(LEMON_RICE);
  await waitForHydration(page);
  await expect(recipeHeading(page)).toBeVisible();
  await expect(syncStatus(page)).toHaveText("Progress synced");
  await expectNoHydrationErrors(page);
}

// Search, then Lemon Herb Rice through its result link: an in-app navigation, so the recipe page
// mounts on the client (not a full document load) and still shows the account's progress.
async function openLemonRiceFromSearch(page: Page) {
  await page.goto("/search?q=lemon");
  await waitForHydration(page);
  const results = page.getByRole("region", { name: "Search results" });
  await seededRecipeLink(results, "Lemon Herb Rice", LEMON_RICE).click();
  await expect(page).toHaveURL(pathUrl(LEMON_RICE));
  await expect(recipeHeading(page)).toBeVisible();
  await expect(syncStatus(page)).toHaveText("Progress synced");
}

// A point on the page, not in the viewport: the click that checks an ingredient may scroll it into
// view, and only a shift of the page's own layout counts.
function pageTop(locator: Locator) {
  return locator.evaluate(async (element) => {
    await document.fonts.ready;
    return Math.round(element.getBoundingClientRect().top + window.scrollY);
  });
}

/**
 * Whether every checked row of the checklist holding `box` sits below every unchecked one, in
 * the DOM and on screen once rows stop moving (Ari: a ticked ingredient sinks to the bottom).
 */
function checkedRowsSunk(box: Locator) {
  return box.evaluate(async (element) => {
    const list = element.closest('[data-ouro="checklist"]')!;
    const rows = [...list.querySelectorAll<HTMLElement>('[data-slot="checklist-row"]')];
    await Promise.allSettled(rows.flatMap((row) => row.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const states = rows.map((row) => ({
      checked: row.querySelector('[role="checkbox"]')!.getAttribute("aria-checked") === "true",
      top: row.getBoundingClientRect().top,
    }));
    const unchecked = states.filter((state) => !state.checked);
    const checked = states.filter((state) => state.checked);
    const domOrder = states.every((state, index) => !state.checked || states.slice(index).every((later) => later.checked));
    return checked.length > 0 && domOrder && checked.every((row) => unchecked.every((other) => row.top > other.top));
  });
}

// The whole page as the cook sees it, saved under test-results/ (the journeys-report artifact).
async function savePageScreenshot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

// Two presses of "Increase scale": 1× -> 1.25× -> 1.5×.
async function scaleToOneAndAHalf(page: Page) {
  await stepScaleUp(page, "1.25");
  await stepScaleUp(page, "1.5");
}

test.describe("Cooking Lemon Herb Rice", () => {
  test.describe("progress", () => {
    // Scratch 7's base account on iPhone, its desktop twin on desktop Chrome. A stored session
    // path, never the credentials file, which `playwright test --list` must not need.
    test.use({ storageState: scratchStorageStateForProject(SCRATCH_INDEX) });

    test.beforeEach(async ({ page }, testInfo) => {
      await resetCookProgress(page, LEMON_RICE_ID, scratchForProject(SCRATCH_INDEX, testInfo.project.name).id);
    });

    test("the checklist and scale persist across a reload and a visit elsewhere @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
      const jasmineRice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });

      await openLemonRiceDirectly(page);
      await expect(jasmineRice).toHaveAttribute("aria-checked", "false");
      await expect(jasmineRice).toHaveAccessibleDescription(amount("1 cup"));

      const saved = cookProgressSaved(page, LEMON_RICE_ID, (progress) =>
        progress.scaleFactor === 1.5 && progress.checkedIngredientIds.includes(JASMINE_RICE_ID));
      await jasmineRice.click();
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await scaleToOneAndAHalf(page);
      await expect(jasmineRice).toHaveAccessibleDescription(amount("1 ½ cups"));
      await saved;

      await verifyAfterReload(async () => {
        await expectScale(page, "1.5");
        await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
        await expect(jasmineRice).toHaveAccessibleDescription(amount("1 ½ cups"));
      });

      // Somewhere else and back to the recipe through the app: the progress is still there.
      await openLemonRiceFromSearch(page);
      await expectScale(page, "1.5");
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await expect(jasmineRice).toHaveAccessibleDescription(amount("1 ½ cups"));
      await expectAccessible();
    });

    test("checking the first ingredient moves nothing on the page @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
      const jasmineRice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });
      const stepsHeading = page.getByRole("heading", { level: 2, name: "Steps", exact: true });
      const stepOneTitle = page.getByRole("heading", { level: 3, name: "Cook the rice", exact: true });
      const clearProgress = page.getByTestId("clear-progress-button");

      await openLemonRiceDirectly(page);
      await expect(jasmineRice).toHaveAttribute("aria-checked", "false");
      await expect(clearProgress).toBeHidden();
      const stepsHeadingBefore = await pageTop(stepsHeading);
      const stepOneTitleBefore = await pageTop(stepOneTitle);
      await savePageScreenshot(page, testInfo, "recipe-before-first-check");

      const saved = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.checkedIngredientIds.includes(JASMINE_RICE_ID));
      await jasmineRice.click();
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await saved;
      await expect(syncStatus(page)).toHaveText("Progress synced");
      await expect(clearProgress).toBeVisible();
      await savePageScreenshot(page, testInfo, "recipe-after-first-check");
      await expect.poll(() => checkedRowsSunk(jasmineRice)).toBe(true);

      // Clear progress and the sync line already had their room, so the first check (Ari's report:
      // the page jumped down) shifts neither the Steps heading nor step 1.
      expect(await pageTop(stepsHeading)).toBe(stepsHeadingBefore);
      expect(await pageTop(stepOneTitle)).toBe(stepOneTitleBefore);

      // A reload that opens with the check already made lays the page out the same way.
      await verifyAfterReload(async () => {
        await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
        await expect(syncStatus(page)).toHaveText("Progress synced");
        await expect(clearProgress).toBeVisible();
        expect(await pageTop(stepsHeading)).toBe(stepsHeadingBefore);
        expect(await pageTop(stepOneTitle)).toBe(stepOneTitleBefore);
        await expect.poll(() => checkedRowsSunk(jasmineRice)).toBe(true);
      });
      await expectAccessible();
    });

    test("a step output checks off and stays checked after a reload @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
      // Step 3 ("Combine") uses step 1's output.
      const cookedRice = page.getByRole("checkbox", { name: "Step 1: Cook the rice", exact: true });

      await openLemonRiceDirectly(page);
      await expect(cookedRice).toHaveAttribute("aria-checked", "false");
      const saved = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.checkedStepOutputIds.length === 1);
      await cookedRice.click();
      await expect(cookedRice).toHaveAttribute("aria-checked", "true");
      await saved;

      await verifyAfterReload(async () => {
        await expect(cookedRice).toHaveAttribute("aria-checked", "true");
      });
      await expectAccessible();
    });

    test("cook mode walks every step with scaled quantities and resumes at the step it was left on @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");
      const nextStep = panel.getByRole("button", { name: "Next step" });
      const jasmineRice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });

      await openLemonRiceDirectly(page);
      // Only the final state matches: rice checked, 1.5×, and step 3 (index 2) current.
      const saved = cookProgressSaved(page, LEMON_RICE_ID, (progress) =>
        progress.activeStepIndex === 2 && progress.scaleFactor === 1.5 && progress.checkedIngredientIds.includes(JASMINE_RICE_ID));
      await jasmineRice.click();
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await scaleToOneAndAHalf(page);

      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toBeVisible();
      await expect(page).toHaveURL(LEMON_RICE_COOK_URL);
      await expect(panel).toContainText("Step 1 of 3");
      await expect(page.getByRole("region", { name: "Cook the rice", exact: true })).toBeVisible();
      // Step 1's quantities follow the scale, and the checklist carries over.
      await expect(panel.getByRole("checkbox", { name: "jasmine rice", exact: true })).toHaveAccessibleDescription(amount("1 ½ cups"));
      await expect(panel.getByRole("checkbox", { name: "jasmine rice", exact: true })).toHaveAttribute("aria-checked", "true");
      // Nothing covers the step controls on a phone (R-M2-5): the tab bar is hidden in cook mode.
      await expect(page.getByRole("navigation", { name: "Spoonjoy navigation" })).toBeHidden();
      await expectAccessible();

      // From down at step 1's ingredients, the next step still opens at its instructions.
      await page.getByTestId("cook-mode-pager").evaluate((pager) => pager.scrollTo(0, pager.scrollHeight));
      await nextStep.click();
      await expect(panel.getByRole("heading", { name: "Make the dressing", exact: true })).toBeInViewport();
      await expect(panel).toContainText("Step 2 of 3");
      await expect(page.getByRole("region", { name: "Make the dressing", exact: true })).toBeVisible();

      await nextStep.click();
      await expect(panel).toContainText("Step 3 of 3");
      await expect(page.getByRole("region", { name: "Combine", exact: true })).toBeVisible();
      await expect(nextStep).toBeDisabled();

      await panel.getByRole("button", { name: "Exit cook mode", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(page).toHaveURL(LEMON_RICE_URL);
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await expectScale(page, "1.5");
      // The account keeps the current step by its id, so it survives the steps being reordered.
      expect((await saved).activeStepId).toBe(`${LEMON_RICE_ID}-step-3`);

      await verifyAfterReload(async () => {
        await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
        await expectScale(page, "1.5");
      });

      // The current step is part of the saved progress: cook mode reopens on step 3.
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("Step 3 of 3");
      await expect(page.getByRole("region", { name: "Combine", exact: true })).toBeVisible();
      await expectAccessible();
    });

    test("a cook-mode timer keeps running on another step, survives a reload, and can be cancelled @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");
      const stepTimer = panel.getByTestId("cook-mode-timer");
      const tray = panel.getByRole("region", { name: "Running timers" });
      const riceTimer = tray.getByRole("listitem").filter({ hasText: "Step 1 · Cook the rice" });

      await openLemonRiceDirectly(page);
      // The reload below must find cook mode on step 2, so wait for the account to save that step.
      const onStepTwo = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 1);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      // Step 1 ("Cook the rice") is seeded with a 15 minute timer and two ingredients, which start it too once both
      // are checked. The ring says so until it runs, with "Tap" for a touch screen, as the Apple app does.
      const touch = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
      await expect(stepTimer).toContainText(`${touch ? "Tap" : "Click"} to start or check both`);
      await stepTimer.getByRole("button", { name: "Start", exact: true }).click();
      await expect(stepTimer.getByRole("button", { name: "Pause timer", exact: true })).toBeVisible();
      await expect(stepTimer).toContainText("Step 1 · Cook the rice · 15 min");
      await expect(stepTimer).toContainText("14:5");

      // Moving on to the dressing keeps the rice timer counting, in the tray.
      await panel.getByRole("button", { name: "Next step" }).click();
      await expect(panel).toContainText("Step 2 of 3");
      await expect(riceTimer).toContainText("Step 1 · Cook the rice");
      await expect(riceTimer).toContainText("14:");
      // Previous has just changed from disabled to enabled. Measure its actual
      // settled enabled ink, not the released opacity transition in between.
      const previous = panel.getByRole("button", { name: "Previous step", exact: true });
      await expect(previous).toBeEnabled();
      await expect.poll(() => previous.evaluate((element) =>
        getComputedStyle(element).opacity === "1" &&
        element.getAnimations({ subtree: true }).every((animation) =>
          animation.playState === "finished" || animation.playState === "idle"),
      )).toBe(true);
      await expectAccessible();
      expect((await onStepTwo).activeStepId).toBe(`${LEMON_RICE_ID}-step-2`);

      // The timer is anchored to its end time, so a reload keeps it running.
      await verifyAfterReload(async () => {
        await expect(panel).toContainText("Step 2 of 3");
        await expect(riceTimer).toContainText("14:");
      });

      await riceTimer.getByRole("link", { name: "Go to Step 1 · Cook the rice", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      await expect(stepTimer.getByRole("button", { name: "Pause timer", exact: true })).toBeVisible();
      await stepTimer.getByRole("button", { name: "Cancel timer", exact: true }).click();
      await expect(stepTimer.getByRole("button", { name: "Start", exact: true })).toBeVisible();
      await expect(stepTimer).toContainText("15:00");
      await expect(tray).toBeHidden();
    });

    test("checking a timed step on the recipe page starts its timer, which the page shows and stops, once a cook @mutates", async ({ page, verifyAfterReload }, testInfo) => {
      const rice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });
      const stock = page.getByRole("checkbox", { name: "chicken stock", exact: true });
      const tray = page.getByRole("region", { name: "Running timers" });
      const riceTimer = tray.getByRole("listitem").filter({ hasText: "Step 1 · Cook the rice" });

      await openLemonRiceDirectly(page);
      await expect(tray).toBeHidden();

      // Checking step 1's last ingredient on the page, outside cook mode, starts its 15 minute timer, as in cook mode.
      await rice.click();
      await stock.click();
      const countdown = riceTimer.getByRole("timer");
      const cancel = riceTimer.getByRole("button", { name: /^Cancel/ });
      await expect(countdown).toContainText("14:5");

      // The cook sees it where they are, without scrolling: the countdown and its Cancel are whole on screen and
      // uncovered, under the desktop top bar rather than beneath it, and the ingredient just checked stays uncovered.
      await expectInViewAndUncovered(countdown, "the running timer's countdown");
      await expectInViewAndUncovered(cancel, "the running timer's Cancel");
      await expectInViewAndUncovered(stock, "the ingredient just checked");
      await testInfo.attach("recipe-page-timer", { body: await page.screenshot(), contentType: "image/png" });

      // The page stops it from there: its row goes, and the steps stay where they are on screen. (The tray keeps focus
      // once its last timer stops, so it stays until focus moves.)
      const before = await stock.boundingBox();
      await cancel.click();
      await expect(tray.getByRole("listitem")).toHaveCount(0);
      const after = await stock.boundingBox();
      expect(Math.abs(after!.y - before!.y), "stopping the timer moved the steps on screen").toBeLessThanOrEqual(1);

      // Unchecking and rechecking starts nothing: checks start a step's timer once a cook. The account's save comes
      // 300 ms after the recheck, past the 250 ms pause, so a start would show by then. The uncheck is saved first: a
      // recheck within those 300 ms leaves nothing changed, so the page rightly sends no save to wait for.
      const unchecked = cookProgressSaved(page, LEMON_RICE_ID, (progress) => !progress.checkedIngredientIds.includes(CHICKEN_STOCK_ID));
      await stock.click();
      await expect(stock).toHaveAttribute("aria-checked", "false");
      await unchecked;
      const rechecked = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.checkedIngredientIds.includes(CHICKEN_STOCK_ID));
      await stock.click();
      await rechecked;
      await expect(tray.getByRole("listitem")).toHaveCount(0);
      await expect(tray).toBeHidden();
      await verifyAfterReload(async () => {
        await expect(stock).toHaveAttribute("aria-checked", "true");
        await expect(tray).toBeHidden();
      });
    });

    test("Clear progress unchecks everything and stays cleared after a reload @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
      const jasmineRice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });
      const cookedRice = page.getByRole("checkbox", { name: "Step 1: Cook the rice", exact: true });
      const checkedRows = page.locator('[role="checkbox"][aria-checked="true"]');

      await openLemonRiceDirectly(page);
      // Only the final state matches: nothing checked at 1.25× (the scale changes after the checks).
      const saved = cookProgressSaved(page, LEMON_RICE_ID, (progress) =>
        progress.scaleFactor === 1.25 && progress.checkedIngredientIds.length === 0 && progress.checkedStepOutputIds.length === 0);
      await jasmineRice.click();
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await cookedRice.click();
      await expect(cookedRice).toHaveAttribute("aria-checked", "true");
      // Clear progress keeps the scale; 1.25× after the reload shows the saved progress was read.
      await stepScaleUp(page, "1.25");

      await page.getByTestId("clear-progress-button").click();
      await expect(checkedRows).toHaveCount(0);
      await expect(jasmineRice).toHaveAttribute("aria-checked", "false");
      await expect(cookedRice).toHaveAttribute("aria-checked", "false");
      await saved;

      await verifyAfterReload(async () => {
        await expectScale(page, "1.25");
        await expect(jasmineRice).toHaveAttribute("aria-checked", "false");
        await expect(cookedRice).toHaveAttribute("aria-checked", "false");
        await expect(checkedRows).toHaveCount(0);
      });
      await expectAccessible();
    });

    test("Finish cooking ends the cook, takes the recipe out of Cooking now, and can be undone @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
      const panel = page.getByTestId("cook-mode-panel");
      const checkedRows = page.locator('[role="checkbox"][aria-checked="true"]');
      const lemonCard = page.getByRole("region", { name: "Cooking now" }).getByRole("article", { name: "Lemon Herb Rice" });

      await openLemonRiceDirectly(page);
      await page.getByRole("checkbox", { name: "jasmine rice", exact: true }).click();
      const onLastStep = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 2);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      // A phone's pager has no numbered steps, so both devices go on one at a time.
      await panel.getByRole("button", { name: "Next step" }).click();
      await expect(panel).toContainText("Step 2 of 3");
      await panel.getByRole("button", { name: "Next step" }).click();
      await onLastStep;
      await expect(panel.getByRole("button", { name: "Finish cooking", exact: true })).toBeInViewport();
      await expectAccessible();
      await savePageScreenshot(page, testInfo, "cook-mode-last-step");

      await panel.getByRole("button", { name: "Finish cooking", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(checkedRows).toHaveCount(0);
      await savePageScreenshot(page, testInfo, "finished-cooking");
      const putBack = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 2 && progress.checkedIngredientIds.length === 1);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(checkedRows).toHaveCount(1);
      await putBack;

      const finished = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 0 && progress.checkedIngredientIds.length === 0);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await panel.getByRole("button", { name: "Finish cooking", exact: true }).click();
      await finished;
      await page.goto("/");
      await waitForHydration(page);
      await expect(lemonCard).toBeHidden();
      await verifyAfterReload(async () => {
        await waitForHydration(page);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(lemonCard).toBeHidden();
      });
    });

    // A phone on kitchen wifi: the save reaches the server, then the connection drops before the
    // answer comes back. The page sends the same save again; the server answers it with the saved
    // progress instead of a conflict, and the check is still there after a reload. The drop is made
    // in the page's fetch: the save goes out and lands, then the page sees the error WebKit gives a
    // lost connection. (page.route did not see this save on iPhone WebKit, PR #1049's first run.)
    test("a check survives a connection that drops after the save landed @mutates", async ({ page, verifyAfterReload }) => {
      const jasmineRice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });
      const sessionPath = `/api/cook-sessions/${LEMON_RICE_ID}`;
      const savedStatuses: number[] = [];
      page.on("response", (response) => {
        if (response.request().method() === "PATCH" && new URL(response.url()).pathname === sessionPath) savedStatuses.push(response.status());
      });

      await openLemonRiceDirectly(page);
      await page.evaluate((path) => {
        const realFetch = window.fetch.bind(window);
        const dropped = document.documentElement;
        window.fetch = async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
          if (!dropped.dataset.journeyDroppedSave && init?.method === "PATCH" && url.pathname === path) {
            dropped.dataset.journeyDroppedSave = "true";
            await realFetch(input, init);
            throw new TypeError("Load failed");
          }
          return realFetch(input, init);
        };
      }, sessionPath);
      await jasmineRice.click();
      await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("html")).toHaveAttribute("data-journey-dropped-save", "true");
      // The save landed but its answer was lost. The page tries again (reading first, or sending
      // the same save, which the server answers with the saved progress) and settles; no save is
      // ever refused as a conflict.
      await expect(syncStatus(page)).toHaveText("Progress synced", { timeout: 15_000 });
      expect(savedStatuses[0]).toBe(200);
      expect(savedStatuses).not.toContain(409);

      await verifyAfterReload(async () => {
        await expect(jasmineRice).toHaveAttribute("aria-checked", "true");
      });
    });
  });

  // Cooking now: each tab keeps its own recipe, mode and step, and the Kitchen lists every recipe
  // in progress. Same scratch cook as the progress tests, so they never race on one account.
  test.describe("Cooking now", () => {
    test.use({ storageState: scratchStorageStateForProject(SCRATCH_INDEX) });

    test.beforeEach(async ({ page }, testInfo) => {
      const cookId = scratchForProject(SCRATCH_INDEX, testInfo.project.name).id;
      await resetCookProgress(page, LEMON_RICE_ID, cookId);
      await resetCookProgress(page, TOMATO_SOUP_ID, cookId);
    });

    test("two tabs on one recipe keep their own steps, and each comes back to its own after a reload @mutates", async ({ page, verifyAfterReload, expectAccessible, expectConsoleError }, testInfo) => {
      const panel = page.getByTestId("cook-mode-panel");
      // Two tabs save one cook session, so a save can carry a revision the other tab already
      // replaced. The server answers 409 with its state and the tab replays its change on top
      // (app/lib/cook-session-sync.ts); the steps asserted below are the contract. Some browsers log
      // that 409, so accept exactly that diagnostic for this session's URL, in either tab. WebKit has logged
      // it twice in tab one, and each allowance covers one copy, so allow up to two.
      const conflict = /^Failed to load resource: the server responded with a status of 409(?: \((?:Conflict)?\))?$/;
      const sessionUrl = /\/api\/cook-sessions\/qa-kitchen-recipe-lemon-rice$/;
      expectConsoleError(conflict, { url: sessionUrl, optional: true });
      expectConsoleError(conflict, { url: sessionUrl, optional: true });
      const isReplayedConflict = (issue: { text: string; location?: string }) => conflict.test(issue.text) && sessionUrl.test(issue.location ?? "");

      // Tab one opens cook mode and moves to step 2; the account saves step 2.
      await openLemonRiceDirectly(page);
      const onStepTwo = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 1);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      await panel.getByRole("button", { name: "Next step" }).click();
      await expect(panel).toContainText("Step 2 of 3");
      await onStepTwo;

      // Tab two: the same cook (same browser context), its own sessionStorage. A fresh tab starts
      // at the account's step, then moves on to step 3 without moving tab one.
      const second = await page.context().newPage();
      waitForHydrationOnLoad(second);
      const secondConsole = watchConsole(second);
      try {
        const secondPanel = second.getByTestId("cook-mode-panel");
        await openLemonRiceDirectly(second);
        const onStepThree = cookProgressSaved(second, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 2);
        await second.getByRole("link", { name: "Cook mode", exact: true }).click();
        await expect(secondPanel).toContainText("Step 2 of 3");
        await secondPanel.getByRole("button", { name: "Next step" }).click();
        await expect(secondPanel).toContainText("Step 3 of 3");
        await onStepThree;
        await savePageScreenshot(second, testInfo, "cooking-now-second-tab");

        // Tab two comes back to step 3 in cook mode after a reload.
        await second.reload();
        // Cook mode has no sync status; the step comes from this tab's own state.
        await waitForHydration(second);
        await expect(second).toHaveURL(LEMON_RICE_COOK_URL);
        await expect(secondPanel).toContainText("Step 3 of 3");
      } catch (error) {
        throw appendConsoleIssues(error, secondConsole.issues);
      } finally {
        secondConsole.dispose();
        await second.close();
      }
      assertNoConsoleIssues(secondConsole.issues.filter((issue) => !isReplayedConflict(issue)));

      // Tab one is still on its own step 2, and still is after a reload.
      await page.bringToFront();
      await expect(panel).toContainText("Step 2 of 3");
      await savePageScreenshot(page, testInfo, "cooking-now-first-tab");
      await verifyAfterReload(async () => {
        await expect(page).toHaveURL(LEMON_RICE_COOK_URL);
        await expect(panel).toContainText("Step 2 of 3");
      });
      await savePageScreenshot(page, testInfo, "cooking-now-after-reload");
      await expectAccessible();

      // Leaving for the Kitchen and going back to the recipe from its card reopens cook mode on step 2.
      await page.goto("/");
      await waitForHydration(page);
      const strip = page.getByRole("region", { name: "Cooking now" });
      // Reloading tab one didn't save its step over the later one tab two moved the cook on to.
      await expect(strip.getByTestId("cooking-now-step")).toHaveText("Step 3 of 3");
      await strip.getByRole("link", { name: "Back to Lemon Herb Rice", exact: true }).click();
      await expect(page).toHaveURL(LEMON_RICE_COOK_URL);
      await expect(panel).toContainText("Step 2 of 3");
    });

    test("the Kitchen lists every recipe in progress and offers Back to the one just cooked @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
      const strip = page.getByRole("region", { name: "Cooking now" });
      // The one recipe just cooked leads the strip as its Back to card.
      const hero = strip.getByTestId("cooking-now-hero");
      // The navbar pill on a wide window, the Kitchen tab's badge on a phone.
      const count = page.getByTestId("cooking-now-pill").or(page.getByTestId("tab-cooking-now-count")).filter({ visible: true });
      const lemonCard = strip.getByRole("article", { name: "Lemon Herb Rice" });

      // One recipe in progress: the strip shows it once, as the card that offers Back to it.
      await openLemonRiceDirectly(page);
      const riceChecked = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.checkedIngredientIds.includes(JASMINE_RICE_ID));
      await page.getByRole("checkbox", { name: "jasmine rice", exact: true }).click();
      await riceChecked;

      await page.goto("/");
      await waitForHydration(page);
      await expect(kitchenHeading(page)).toBeVisible();
      await expect(hero.getByRole("link", { name: "Back to Lemon Herb Rice", exact: true })).toHaveAttribute("href", LEMON_RICE);
      await expect(strip.getByRole("article")).toHaveCount(1);
      await expect(hero).toHaveAccessibleName("Lemon Herb Rice");
      await expect(lemonCard.getByTestId("cooking-now-step")).toHaveText("Step 1 of 3");
      await expect(lemonCard.getByTestId("cooking-now-checked")).toHaveText("1 of 5 checked");
      await expect(count).toContainText("1");
      await savePageScreenshot(page, testInfo, "cooking-now-banner");
      await expectAccessible();

      // A second recipe in progress: both are listed as cards, newest first, and neither leads
      // as Back to because there is no single recipe to go back to.
      await page.goto(TOMATO_SOUP);
      await waitForHydration(page);
      await expect(syncStatus(page)).toHaveText("Progress synced");
      const soupChecked = cookProgressSaved(page, TOMATO_SOUP_ID, (progress) => progress.checkedIngredientIds.length === 1);
      await page.getByRole("checkbox", { name: "tomato", exact: true }).click();
      await soupChecked;

      await page.goto("/");
      await waitForHydration(page);
      await verifyAfterReload(async () => {
        await expect(strip.getByRole("article")).toHaveCount(2);
        await expect(strip.getByRole("article").first()).toHaveAccessibleName("Roasted Tomato Soup");
        await expect(hero).toBeHidden();
        await expect(count).toContainText("2");
      });
      const newWindow = lemonCard.getByRole("link", { name: "Open in new window: Lemon Herb Rice", exact: true });
      await expect(newWindow).toHaveAttribute("href", LEMON_RICE);
      await expect(newWindow).toHaveAttribute("target", "_blank");
      await savePageScreenshot(page, testInfo, "cooking-now-strip");
      await expectAccessible();

      // Open goes straight back to the recipe with its progress.
      await lemonCard.getByRole("link", { name: "Open Lemon Herb Rice", exact: true }).click();
      await expect(page).toHaveURL(pathUrl(LEMON_RICE));
      await expect(syncStatus(page)).toHaveText("Progress synced");
      await expect(page.getByRole("checkbox", { name: "jasmine rice", exact: true })).toHaveAttribute("aria-checked", "true");
    });

    // Starting a timer is a start like checking an ingredient (#1508), but only this browser knows of it.
    test("starting a step's timer puts the recipe in the Kitchen until it is cancelled @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
      const stepTimer = page.getByTestId("cook-mode-panel").getByTestId("cook-mode-timer");
      const strip = page.getByRole("region", { name: "Cooking now" });
      const count = page.getByTestId("cooking-now-pill").or(page.getByTestId("tab-cooking-now-count")).filter({ visible: true });

      await openLemonRiceDirectly(page);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await stepTimer.getByRole("button", { name: "Start", exact: true }).click();
      await expect(stepTimer.getByRole("button", { name: "Pause timer", exact: true })).toBeVisible();

      await page.goto("/");
      await waitForHydration(page);
      await verifyAfterReload(async () => {
        await expect(strip.getByRole("article")).toHaveCount(1);
        await expect(strip.getByRole("article")).toHaveAccessibleName("Lemon Herb Rice");
        await expect(strip.getByTestId("cooking-now-step")).toHaveText("Step 1 of 3");
        await expect(strip.getByTestId("cooking-now-timer")).toContainText("14:");
        await expect(count).toContainText("1");
      });
      await savePageScreenshot(page, testInfo, "cooking-now-timer-only");
      await expectAccessible();

      await strip.getByRole("link", { name: "Back to Lemon Herb Rice", exact: true }).click();
      await expect(page).toHaveURL(LEMON_RICE_COOK_URL);
      await stepTimer.getByRole("button", { name: "Cancel timer", exact: true }).click();
      await expect(stepTimer.getByRole("button", { name: "Start", exact: true })).toBeVisible();
      await page.goto("/");
      await waitForHydration(page);
      await verifyAfterReload(async () => {
        await waitForHydration(page);
        await expect(kitchenHeading(page)).toBeVisible();
        await expect(strip).toBeHidden();
        await expect(count).toBeHidden();
      });
    });
  });

  test.describe("history", () => {
    // The stored session path, not persona("chef").storageState: persona() reads the per-run
    // credentials file, which `playwright test --list` must not need.
    test.use({ storageState: personaStorageStatePath("chef") });

    test("Exit leaves one Back to the page before the recipe", async ({ page, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");

      await openLemonRiceFromHome(page);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toBeVisible();
      await expect(page).toHaveURL(LEMON_RICE_COOK_URL);

      await panel.getByRole("button", { name: "Exit cook mode", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(page).toHaveURL(LEMON_RICE_URL);
      await expect(recipeHeading(page)).toBeVisible();

      // Exit removed cook mode's history entry, so one Back leaves the recipe (R-M2-4).
      await page.goBack();
      await expect(page).toHaveURL(pathUrl("/"));
      await expect(kitchenHeading(page)).toBeVisible();
      await expectAccessible();
    });

    test("cook mode takes focus to the recipe's name, and Exit gives it back to Cook mode", async ({ page, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");
      const cookMode = page.getByRole("link", { name: "Cook mode", exact: true });

      await openLemonRiceFromHome(page);
      await cookMode.focus();
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      // The page that held focus is gone: a screen reader hears where the cook is, not nothing.
      await expect(panel.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true })).toBeFocused();

      await panel.getByRole("button", { name: "Exit cook mode", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(panel).toBeHidden();
      await expect(cookMode).toBeFocused();
      await expectAccessible();
    });

    test("browser Back closes cook mode, and a second Back leaves the recipe", async ({ page, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");

      await openLemonRiceFromHome(page);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toBeVisible();
      await expect(page).toHaveURL(LEMON_RICE_COOK_URL);

      await page.goBack();
      await expect(panel).toBeHidden();
      await expect(page).toHaveURL(LEMON_RICE_URL);
      await expect(recipeHeading(page)).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(pathUrl("/"));
      await expect(kitchenHeading(page)).toBeVisible();
      await expectAccessible();
    });

    test("after cook mode, the recipe's Back control returns to the page before the recipe", async ({ page, expectAccessible }) => {
      const panel = page.getByTestId("cook-mode-panel");
      // The page's own "Recipes" link at the top, on a phone and on desktop alike. It keeps an
      // /recipes href for a recipe opened directly (R-M2-2).
      const backControl = page.getByRole("main").getByRole("link", { name: "Recipes", exact: true });

      await openLemonRiceFromHome(page);
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: "Exit cook mode", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(page).toHaveURL(LEMON_RICE_URL);
      await expect(backControl).toHaveAttribute("href", "/recipes");

      await backControl.click();
      await expect(page).toHaveURL(pathUrl("/"));
      await expect(kitchenHeading(page)).toBeVisible();
      await expectAccessible();
    });
  });
});
