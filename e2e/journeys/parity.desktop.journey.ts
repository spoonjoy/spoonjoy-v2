// The parity capture: Spoonjoy's canonical screens on web, saved as parity-<screen>-<device>-<scheme>.png
// so scripts/parity-sheet.rb in spoonjoy-apple can set each one beside the native app's shot of the
// same screen (desk task spoonjoy/web-native-visual-parity, plan Task 4). The names match the native
// ParityJourneys exactly.
//
// Screens: kitchen, recipes, cookbooks, plan, shopping, search (the tab bar's pages), everyone-recipes, saved-recipes,
// chefs (the desktop bar's other pages), recipe, recipe-checked, cook-step, cook-finish, cookbook, chef, sign-in,
// kitchen-empty, tags, households, recipe-edit, settings.
// The native app's sheet-add-to-list has no web counterpart (Add to list is one tap here), and the app has no tags or
// households pages yet, so the sheet shows those sides as labelled gaps. Devices, each the size in points of the
// simulator the native capture shoots, so a pair can be compared shape for shape (spoonjoy-apple's parity sheet
// fails a pair whose two sides differ in points): iphone (420 x 912), duo-open (the iPhone Duo open
// and held like a book, 951 x 669; app/lib/fold.ts), ipad (iPad Pro 13-inch, 1032 x 1376),
// ipad-landscape (the same iPad on its side, 1376 x 1032) and desktop (1440 x 900). Schemes: light
// and dark.
//
// It runs alone, before any journey that writes, so the pictures show the seed and nothing another journey made, and
// two runs' pictures show the same recipes in the same order (.github/workflows/journeys.yml, "Run test suite"). For as
// long as it runs, the chef's one cook is out of the kitchen: the app's parity kitchen has no cooks.
//
// Read-only: the chef's seeded kitchen and the newbie's empty one, opened in a fresh browser context
// per device and scheme. Chefs is the newbie's, whose fellow chefs, visitors and activity are empty, as the
// app's capture shows them. Opening cook mode
// changes no saved progress (cooking.journey.ts's history tests do the same as the chef). The exceptions,
// recipe-checked, cook-finish and the cook journey, change cook progress as a scratch cook (COOK_SCRATCH). Desktop
// Chrome only, because each test builds its own devices, as cooking-now-postures.desktop.journey.ts does. The shots go
// up as the parity-shots artifact.
import { test, expect, appendConsoleIssues, assertNoConsoleIssues, watchConsole } from "./support/journey";
import { waitForHydrationOnLoad } from "./support/app-ready";
import type { Browser, BrowserContextOptions, Locator, Page, TestInfo } from "@playwright/test";
import { pathUrl, seededRecipeLink, waitForHydration } from "./support/navigation";
import { cookProgressSaved, resetCookProgress } from "./support/cook-progress";
import { personaStorageStatePath, scratchForProject, scratchStorageStateForProject } from "./support/personas";
import { KITCHEN, RISOTTO_COOK } from "../../scripts/seed-qa-kitchen.mjs";

const LEMON_RICE_ID = "qa-kitchen-recipe-lemon-rice";
const LEMON_RICE = `/recipes/${LEMON_RICE_ID}`;
// The cook journey and recipe-checked change cook progress, so they cook the chef's recipe as scratch index 17, never
// as the chef.
const COOK_SCRATCH = 17;
const WEEKNIGHT = "/cookbooks/qa-kitchen-cookbook-weeknight";
const CHEF_PROFILE = "/users/qa_kitchen_chef";
// The chef's tags (the seed's Weeknight) and households (none: the household journeys use scratch accounts).
const TAGS = "/tags";
const HOUSEHOLDS = "/households";
const SETTINGS = "/account/settings";
// The native capture opens spoonjoy://search?q=lemon, the same search.
const SEARCH_LEMON = "/search?q=lemon";

interface TabScreen {
  screen: string;
  path: string;
  heading?: string;
  ready?: (page: Page) => Promise<void>;
}

// The page behind each link in the signed-in tab bar, and the screen that shoots it. A tab with no screen here is one
// the sheet never pairs, so "the tab bar's pages" below fails on it.
const TAB_SCREENS: TabScreen[] = [
  { screen: "kitchen", path: "/", heading: "My Kitchen" },
  { screen: "recipes", path: "/my-recipes", heading: "My Recipes" },
  { screen: "cookbooks", path: "/cookbooks", heading: "Cookbooks" },
  // Its heading names the week, so any level-one heading will do. A first visit makes the chef's empty plan (an
  // upsert, as meal-planner.journey.ts's chef test also does); no meal is planned.
  { screen: "plan", path: "/plan" },
  { screen: "shopping", path: "/shopping-list", heading: "Shopping list" },
  {
    screen: "search",
    path: SEARCH_LEMON,
    heading: "Find the thing you meant to cook.",
    ready: (page) => expect(seededRecipeLink(page.getByRole("region", { name: "Search results" }), "Lemon Herb Rice", LEMON_RICE)).toBeVisible(),
  },
];

// Everyone's recipes lists the newest first, and the seed makes each of these a second newer than the one before it.
const EVERYONES_FIRST = Object.values(KITCHEN.recipes).map((recipe) => `/recipes/${recipe.id}`).reverse();

// The pages the desktop bar links to beyond the tab bar's, each with its own screen in the app (everyoneRecipes,
// savedRecipes and chefs), so "the desktop bar's pages" below fails on a bar link with no screen here. Chefs is shot
// as the newbie (newbieScreens).
const BAR_SCREENS: TabScreen[] = [
  {
    screen: "everyone-recipes",
    path: "/recipes",
    heading: "Recipes worth opening.",
    ready: async (page) => {
      const links = page.locator('#main a[href^="/recipes/"]:not([href="/recipes/new"])');
      await expect.poll(async () => {
        const paths = await links.evaluateAll((anchors) => anchors.map((anchor) => (anchor as HTMLAnchorElement).pathname));
        return [...new Set(paths)].slice(0, EVERYONES_FIRST.length);
      }, { message: "the first recipes on Everyone's recipes" }).toEqual(EVERYONES_FIRST);
    },
  },
  { screen: "saved-recipes", path: "/saved-recipes", heading: "Saved Recipes" },
];
const CHEFS = "/chefs";

type Scheme = "light" | "dark";

interface Device {
  name: "iphone" | "duo-open" | "ipad" | "ipad-landscape" | "desktop";
  context: BrowserContextOptions;
}

function touch(width: number, height: number): BrowserContextOptions {
  return { viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
}

const IPHONE: Device = { name: "iphone", context: touch(420, 912) };
const DUO_OPEN: Device = { name: "duo-open", context: touch(951, 669) };
const IPAD: Device = { name: "ipad", context: touch(1032, 1376) };
const IPAD_LANDSCAPE: Device = { name: "ipad-landscape", context: touch(1376, 1032) };
const DESKTOP: Device = { name: "desktop", context: { viewport: { width: 1440, height: 900 } } };

/** The file name scripts/parity-sheet.rb pairs on. */
export function parityShotName(screen: string, device: Device["name"], scheme: Scheme): string {
  return `parity-${screen}-${device}-${scheme}`;
}

async function settle(page: Page) {
  await waitForHydration(page);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/**
 * The pictures in view that a shot would show as an empty tile or a stand-in: the paths of the page's images still
 * loading or failed, and "avatar <name> <state>" for an avatar still fetching its picture, or whose picture failed,
 * which shows its initials meanwhile (Ouro's Avatar fetches off the page and marks its root's data-image). The loaded
 * images are decoded first, so they are painted by the time the list comes back empty.
 */
async function imagesNotShown(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0
        && box.top < window.innerHeight && box.left < window.innerWidth;
    };
    const inView = [...document.images].filter(shown);
    const loaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
    await Promise.all(inView.filter(loaded).map((image) => image.decode().catch(() => undefined)));
    const images = inView.filter((image) => !loaded(image))
      .map((image) => new URL(image.currentSrc || image.src, window.location.href).pathname);
    const avatars = [...document.querySelectorAll('[data-ouro="avatar"][data-image="loading"], [data-ouro="avatar"][data-image="error"]')]
      .filter(shown)
      .map((avatar) => `avatar ${avatar.getAttribute("aria-label") ?? ""} ${avatar.getAttribute("data-image")}`);
    return [...images, ...avatars];
  });
}

async function shoot(page: Page, testInfo: TestInfo, screen: string, device: Device, scheme: Scheme) {
  await capture(page, testInfo, parityShotName(screen, device.name, scheme));
}

// The viewport as <name>.png, attached to the test. Only a parity-* name goes up in the parity-shots artifact, where
// spoonjoy-apple's sheet fails on a screen it doesn't list, so a picture of anything but a screen takes another name.
async function capture(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  // A lazy cover still on its way, or one that failed, would go up as an empty tile beside the app's photo, so the
  // shot waits for the images in view and fails naming any that never arrive.
  await expect.poll(() => imagesNotShown(page), { message: "images in view that have not loaded" }).toEqual([]);
  // Viewport only: a full-page screenshot resizes the window, which turns the book-held Duo tall.
  await page.screenshot({ path, animations: "disabled" });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

// heading: the page's exact h1, or undefined where the page's own h1 is not what this capture is
// about (the signed-out login form, the newbie's empty kitchen), so only an h1 is required.
async function open(page: Page, path: string, heading?: string) {
  await page.goto(path);
  await settle(page);
  await expect(page).toHaveURL(pathUrl(path));
  const h1 = heading === undefined
    ? page.getByRole("heading", { level: 1 }).first()
    : page.getByRole("heading", { level: 1, name: heading, exact: true });
  await expect(h1).toBeVisible();
}

async function withContext(
  browser: Browser,
  device: Device,
  scheme: Scheme,
  storageState: BrowserContextOptions["storageState"],
  body: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext({ ...device.context, colorScheme: scheme, storageState });
  const page = await context.newPage();
  waitForHydrationOnLoad(page);
  const watcher = watchConsole(page);
  try {
    await body(page);
  } catch (error) {
    throw appendConsoleIssues(error, watcher.issues);
  } finally {
    watcher.dispose();
    await context.close();
  }
  assertNoConsoleIssues(watcher.issues);
}

async function chefScreens(page: Page, testInfo: TestInfo, device: Device, scheme: Scheme) {
  for (const { screen, path, heading, ready } of [...TAB_SCREENS, ...BAR_SCREENS]) {
    await open(page, path, heading);
    await ready?.(page);
    await shoot(page, testInfo, screen, device, scheme);
  }

  await open(page, LEMON_RICE, "Lemon Herb Rice");
  await shoot(page, testInfo, "recipe", device, scheme);

  await page.getByRole("link", { name: "Cook mode", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${LEMON_RICE}#cook$`));
  await expect(page.getByRole("button", { name: "Exit cook mode", exact: true })).toBeVisible();
  await shoot(page, testInfo, "cook-step", device, scheme);

  await open(page, WEEKNIGHT, "Weeknight Dinners");
  await shoot(page, testInfo, "cookbook", device, scheme);

  await open(page, CHEF_PROFILE, "qa_kitchen_chef");
  await expect(page.getByText(RISOTTO_COOK.note)).toHaveCount(0);
  await shoot(page, testInfo, "chef", device, scheme);

  // The app has neither page yet, so the sheet shows each beside its product gap.
  await open(page, TAGS, "Your tags");
  await shoot(page, testInfo, "tags", device, scheme);
  await open(page, HOUSEHOLDS, "Cook together");
  await shoot(page, testInfo, "households", device, scheme);

  // Read-only: the editor saves nothing until its Save is pressed.
  await open(page, `${LEMON_RICE}/edit`, "Edit Recipe");
  await shoot(page, testInfo, "recipe-edit", device, scheme);
  await open(page, SETTINGS, "Account settings");
  await shoot(page, testInfo, "settings", device, scheme);
}

/**
 * The newbie's Chefs page with nobody on it, so the shot pairs with the app's empty one. A chef in any list fails here
 * rather than going up beside the app's empty page. social.journey.ts covers the page with chefs on it.
 */
async function expectNoChefs(page: Page) {
  const fellowChefs = page.getByRole("region", { name: "Fellow Chefs", exact: true });
  await expect(fellowChefs.getByText("No fellow chefs yet.", { exact: true })).toBeVisible();
  await expect(fellowChefs.getByRole("listitem")).toHaveCount(0);
  const visitors = page.getByRole("region", { name: "Chefs Using My Recipes", exact: true });
  await expect(visitors.getByText("No one has used your recipes yet.", { exact: true })).toBeVisible();
  await expect(visitors.getByRole("listitem")).toHaveCount(0);
  const activity = page.getByRole("region", { name: "Chef activity", exact: true });
  await expect(activity.getByRole("heading", { name: "No chef activity yet", exact: true })).toBeVisible();
  await expect(activity.getByRole("article")).toHaveCount(0);
}

async function newbieScreens(page: Page, testInfo: TestInfo, device: Device, scheme: Scheme) {
  await open(page, "/");
  await shoot(page, testInfo, "kitchen-empty", device, scheme);

  await open(page, CHEFS, "Chefs");
  await expectNoChefs(page);
  await shoot(page, testInfo, "chefs", device, scheme);
}

async function captureAll(browser: Browser, testInfo: TestInfo, device: Device, scheme: Scheme) {
  await withContext(browser, device, scheme, personaStorageStatePath("chef"), (page) => chefScreens(page, testInfo, device, scheme));

  await withContext(browser, device, scheme, personaStorageStatePath("newbie"), (page) => newbieScreens(page, testInfo, device, scheme));

  await withContext(browser, device, scheme, { cookies: [], origins: [] }, async (page) => {
    await open(page, "/login");
    await expect(page.locator("#main").getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await shoot(page, testInfo, "sign-in", device, scheme);
  });
}

test.describe("Parity capture", () => {
  // Read-only, so the devices may be shot at once.
  test.describe.configure({ mode: "parallel", timeout: 240_000 });

  test("iPhone, light and dark", async ({ browser }, testInfo) => {
    await captureAll(browser, testInfo, IPHONE, "light");
    await captureAll(browser, testInfo, IPHONE, "dark");
  });

  test("the Duo open like a book, light and dark", async ({ browser }, testInfo) => {
    await captureAll(browser, testInfo, DUO_OPEN, "light");
    await captureAll(browser, testInfo, DUO_OPEN, "dark");
  });

  test("iPad, light and dark", async ({ browser }, testInfo) => {
    await captureAll(browser, testInfo, IPAD, "light");
    await captureAll(browser, testInfo, IPAD, "dark");
  });

  test("iPad on its side, light and dark", async ({ browser }, testInfo) => {
    await captureAll(browser, testInfo, IPAD_LANDSCAPE, "light");
    await captureAll(browser, testInfo, IPAD_LANDSCAPE, "dark");
  });

  test("desktop, light and dark", async ({ browser }, testInfo) => {
    await captureAll(browser, testInfo, DESKTOP, "light");
    await captureAll(browser, testInfo, DESKTOP, "dark");
  });
});

// Every link in the signed-in tab bar opens a page the capture shoots, so each tab is paired from the capture that
// first has it. Recipes and Plan went unshot, and the sheet never showed the app's missing Plan tab
// (spoonjoy/spoonjoy-apple#534).
test.describe("Parity capture: the tab bar's pages", () => {
  test.use({ ...IPHONE.context, storageState: personaStorageStatePath("chef") });

  test("shoots the page behind each tab", async ({ page }) => {
    await open(page, "/", "My Kitchen");
    const links = page.getByRole("navigation", { name: "Spoonjoy navigation", exact: true }).getByRole("link");
    await expect(links.first()).toBeVisible();
    const tabs = await links.evaluateAll((anchors) => anchors.map((anchor) => new URL((anchor as HTMLAnchorElement).href).pathname));
    const shot = new Set(TAB_SCREENS.map(({ path }) => new URL(path, "https://spoonjoy.test").pathname));
    expect(tabs.filter((tab) => !shot.has(tab)), "tabs whose page the capture never shoots").toEqual([]);
  });
});

// The desktop bar links to more pages than the phone's tab bar, and a link with no screen here is a page the sheet never
// pairs. Households and Settings are shot in chefScreens, and Chefs in newbieScreens.
test.describe("Parity capture: the desktop bar's pages", () => {
  test.use({ ...DESKTOP.context, storageState: personaStorageStatePath("chef") });

  test("shoots the page behind each link in the bar", async ({ page }) => {
    await open(page, "/", "My Kitchen");
    const links = page.getByRole("navigation", { name: "Main navigation", exact: true }).getByRole("link");
    await expect(links.first()).toBeVisible();
    const bar = await links.evaluateAll((anchors) => anchors.map((anchor) => new URL((anchor as HTMLAnchorElement).href).pathname));
    const shot = new Set([...TAB_SCREENS, ...BAR_SCREENS].map(({ path }) => path).concat(CHEFS, HOUSEHOLDS, SETTINGS).map((path) => new URL(path, "https://spoonjoy.test").pathname));
    expect([...new Set(bar)].filter((path) => !shot.has(path)), "bar links whose page the capture never shoots").toEqual([]);
  });
});

// The Cookbooks shelf loads its covers lazily, and a cover still on its way when the shot is taken shows as an empty
// tile under its "AI generated" badge, which the sheet then pairs with the app's photo (Journeys run 50642594670,
// desktop dark; run 50517969285, iPad on its side, dark). Here every image arrives three seconds late, and none may
// still be missing once capture() has its shot. The shelf is the cookbooks screen, so this picture isn't a parity shot.
test.describe("Parity capture: images in view", () => {
  test.use({ ...DESKTOP.context, storageState: personaStorageStatePath("chef") });

  test("shoots the Cookbooks shelf only once its covers have loaded", async ({ page }, testInfo) => {
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() === "image") await new Promise((resolve) => setTimeout(resolve, 3_000));
      await route.fallback();
    });
    await open(page, "/cookbooks", "Cookbooks");
    await capture(page, testInfo, "slow-covers-desktop-light");
    expect(await imagesNotShown(page)).toEqual([]);
  });
});

/**
 * What a shot of a book-held page would show as one part drawn over another: a part that starts before the part above
 * it ends, or sits on the left page, given the parts in the order they run down the right page.
 */
async function rightPageClashes(page: Page, parts: Array<[string, Locator]>): Promise<string[]> {
  const half = (page.viewportSize()?.width ?? 0) / 2;
  const boxes = await Promise.all(parts.map(([, part]) => part.boundingBox()));
  return parts.flatMap(([name], index) => {
    const box = boxes[index];
    const above = index > 0 ? boxes[index - 1] : null;
    if (!box) return [`${name} is not on the page`];
    return [
      ...(box.x < half ? [`${name} is on the left page`] : []),
      ...(above && box.y < above.y + above.height ? [`${name} starts inside ${parts[index - 1][0]}`] : []),
    ];
  });
}

// Held like a book, the Kitchen sets its name and shelf on the left page and the rest down the right. Each right-page
// part used to take the whole right column from its top, so they were drawn over one another: Your recipes' first row
// across the counter's photo with Cook together hidden under it, and Cook together across The table is set in an
// empty kitchen (Journeys run 50648861173, parity-kitchen-duo-open and parity-kitchen-empty-duo-open).
test.describe("Parity capture: the Kitchen held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("runs Cook together, On the counter and Your recipes down the right page, one under another", async ({ page }) => {
    await open(page, "/", "My Kitchen");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await rightPageClashes(page, [
      ["Cook together", page.getByRole("region", { name: "Cook together", exact: true })],
      ["On the counter", page.getByRole("region", { name: "On the counter", exact: true })],
      ["Your recipes", page.getByRole("region", { name: "Your recipes", exact: true })],
    ])).toEqual([]);
  });
});

test.describe("Parity capture: the empty Kitchen held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("newbie") });

  test("runs Cook together and The table is set down the right page, one under another", async ({ page }) => {
    await open(page, "/");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await rightPageClashes(page, [
      ["Cook together", page.getByRole("region", { name: "Cook together", exact: true })],
      ["The table is set", page.getByRole("region", { name: "The table is set", exact: true })],
    ])).toEqual([]);
  });
});

// Held like a book, the tab bar sits on the right-hand page, so the fold never runs through its tabs (fold.css). It
// ran across the fold once the phone dock became HX's TabBar, whose bar fold.css no longer named (Journeys run
// 51236614501, parity-kitchen-duo-open and parity-recipe-duo-open).
test.describe("Parity capture: the tab bar held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("sits on the right page instead of across the fold", async ({ page }) => {
    await open(page, "/", "My Kitchen");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await rightPageClashes(page, [
      ["The tab bar", page.getByRole("navigation", { name: "Spoonjoy navigation", exact: true })],
    ])).toEqual([]);
  });
});

// Held like a book, cook mode turns its pages the way the app's spread does: Previous step on the left page, the steps
// and Next step on the right. Its pager sat centred across the fold, with step 2 on the fold (Journeys run
// 51236614501, parity-cook-step-duo-open).
test.describe("Parity capture: cook mode's pager held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("keeps Previous step on the left page and the steps and Next step on the right", async ({ page }) => {
    await open(page, LEMON_RICE, "Lemon Herb Rice");
    await page.getByRole("link", { name: "Cook mode", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    const pager = page.getByRole("navigation", { name: "Cook steps", exact: true });
    await expect(pager.getByRole("button", { name: "Next step", exact: true })).toBeVisible();
    const half = (page.viewportSize()?.width ?? 0) / 2;
    const names = ["Previous step", "Step 1", "Step 2", "Step 3", "Next step"];
    const sides = await Promise.all(names.map(async (name) => {
      const box = await pager.getByRole("button", { name, exact: true }).boundingBox();
      if (!box) return `${name} is not on the page`;
      if (box.x + box.width <= half) return `${name} on the left page`;
      return box.x >= half ? `${name} on the right page` : `${name} runs across the fold`;
    }));
    expect(sides).toEqual([
      "Previous step on the left page",
      "Step 1 on the right page",
      "Step 2 on the right page",
      "Step 3 on the right page",
      "Next step on the right page",
    ]);
  });
});

// A shot waits for the pictures in view, an avatar's among them. An avatar fetches its picture off the page and shows
// its initials until the picture arrives, so a check of the page's images alone let a shot of the open Duo's recipe go
// up with the chef's initials where the app shows a picture (Journeys run 51855741822, parity-recipe-duo-open-light).
test.describe("Parity capture: a shot waits for avatars' pictures", () => {
  test.use({ ...IPHONE.context, storageState: personaStorageStatePath("chef") });

  test("names an avatar whose picture has not arrived", async ({ page }) => {
    // The chef's picture is held: its request never answers, so the avatar keeps its initials.
    await page.route("**/images/chef-rj.png", () => undefined);
    await open(page, LEMON_RICE, "Lemon Herb Rice");
    await expect.poll(() => imagesNotShown(page), { message: "the chef's avatar, its picture held" })
      .toContainEqual(expect.stringMatching(/^avatar /));
  });
});

// Held like a book, the shopping list sets its header, view filter and add-item forms on the left page and its aisles
// down the right (app/styles/fold.css). The aisles stayed on the left under the forms, with the right page blank, since
// the checklist became one HX checklist per aisle and lost the ruled list fold.css moved (Journeys run 51005339479,
// parity-shopping-duo-open).
test.describe("Parity capture: the shopping list held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("runs its aisles down the right page, one under another", async ({ page }) => {
    await open(page, "/shopping-list", "Shopping list");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await rightPageClashes(page, [
      ["Produce", page.getByRole("group", { name: "Produce", exact: true })],
      ["Pantry", page.getByRole("group", { name: "Pantry", exact: true })],
    ])).toEqual([]);
  });

  // The app shows the recipes the list is for beside it on the open Duo (ShoppingWithRecipeSources, its
  // parity-shopping-duo-open-*-inner shots); the web hid them on the fold. They go under Add from recipe on the left
  // page, and the aisles keep the right page from its top.
  test("lists the recipes it is for under Add from recipe on the left page, and opens one", async ({ page }) => {
    await open(page, "/shopping-list", "Shopping list");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    const sources = page.getByRole("complementary", { name: "For these recipes", exact: true });
    const lemonRice = sources.getByRole("link", { name: "Lemon Herb Rice", exact: true });
    const addFromRecipe = page.getByRole("button", { name: "Add ingredients", exact: true });
    const view = page.getByRole("radiogroup", { name: "View", exact: true });
    await expect(sources, "For these recipes shows on the open Duo").toBeVisible();
    expect(await foldStraddlers(page, [["For these recipes", sources], ["Lemon Herb Rice", lemonRice]])).toEqual([]);
    const half = page.viewportSize()!.width / 2;
    const [sourcesBox, addBox, viewBox, produceBox] = await Promise.all([sources, addFromRecipe, view, page.getByRole("group", { name: "Produce", exact: true })].map((part) => part.boundingBox()));
    expect(sourcesBox!.x + sourcesBox!.width, "For these recipes runs onto the right page").toBeLessThanOrEqual(half);
    expect(sourcesBox!.y, "For these recipes is not under Add from recipe").toBeGreaterThanOrEqual(addBox!.y + addBox!.height);
    expect(produceBox!.y, "the aisles start lower than the left page's view filter").toBeLessThanOrEqual(viewBox!.y);
    await expect(view).toBeVisible();
    await expect(addFromRecipe).toBeVisible();
    // The first recipe and the count under it show on the first screen, before any scroll, as on the app's open Duo.
    const count = page.locator(`[id="${await lemonRice.getAttribute("aria-describedby")}"]`);
    await expect(count).toHaveText(/^(\d+ to buy|\d+ to buy · \d+ in the basket|All in the basket)$/);
    expect(await page.evaluate(() => window.scrollY), "the page scrolled before the check").toBe(0);
    const firstScreen = page.viewportSize()!.height;
    for (const [name, part] of [["Lemon Herb Rice", lemonRice], ["Its count", count]] as const) {
      const box = (await part.boundingBox())!;
      expect(Math.ceil(box.y + box.height), `${name} ends below the first screen's ${firstScreen}px`).toBeLessThanOrEqual(firstScreen);
    }
    await expect(lemonRice).toBeInViewport({ ratio: 1 });
    await expect(count).toBeInViewport({ ratio: 1 });
    await expect(lemonRice).toHaveAccessibleDescription(/^(\d+ to buy|\d+ to buy · \d+ in the basket|All in the basket)$/);
    await lemonRice.click();
    await expect(page.getByRole("heading", { level: 1, name: "Lemon Herb Rice", exact: true })).toBeVisible();
  });
});

// Held like a book, the meal plan sets its week, its links and Add to calendar on the left page and the days down the
// right, one under another. Its description ran across the fold and its days ran two by two across it, Monday on the
// left page and Tuesday on the right (Journeys run 51467785965, parity-plan-duo-open).
test.describe("Parity capture: the meal plan held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("keeps its header on the left page and runs its days down the right, one under another", async ({ page }) => {
    await open(page, "/plan");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await foldStraddlers(page, [
      ["The description", page.getByText("Plan the week's meals: a recipe to cook, or a note like eating out.", { exact: true })],
      ["Add to calendar", page.getByRole("button", { name: "Add to calendar", exact: true })],
    ])).toEqual([]);
    const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    expect(await rightPageClashes(page, weekdays.map((weekday): [string, Locator] => [
      weekday,
      page.getByRole("region", { name: new RegExp(`^${weekday},`) }),
    ]))).toEqual([]);
  });
});

/** The words of a part's text that break across two lines instead of moving whole to the next. */
async function splitWords(part: Locator): Promise<string[]> {
  return part.evaluate((element) => {
    const split: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      const words = /\S+/g;
      for (let word = words.exec(text); word; word = words.exec(text)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) split.push(word[0]);
      }
    }
    return split;
  });
}

/** The parts of a book-held page that run across the fold, where fold.css keeps nothing. */
async function foldStraddlers(page: Page, parts: Array<[string, Locator]>): Promise<string[]> {
  const half = (page.viewportSize()?.width ?? 0) / 2;
  const boxes = await Promise.all(parts.map(([, part]) => part.boundingBox()));
  return parts.flatMap(([name], index) => {
    const box = boxes[index];
    if (!box) return [`${name} is not on the page`];
    return box.x < half && box.x + box.width > half ? [`${name} runs across the fold`] : [];
  });
}

// Held like a book, Cookbooks sets its header and search on the left page and its shelf and smart cookbooks down the
// right, and a cookbook's title keeps its words whole on its left page. Cookbooks ran one column across the fold, and
// a header's action beside a large title left the title too narrow for a word: "Weeknigh" over "t Dinners", and
// "Cookbook" over "s" when Cookbooks was first split (Journeys runs 51525293220 and 51065198154; ourostack/ouro-ui#6895).
test.describe("Parity capture: Cookbooks and a cookbook held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("Cookbooks keeps its header and search on the left page and its shelf down the right", async ({ page }) => {
    await open(page, "/cookbooks", "Cookbooks");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await foldStraddlers(page, [
      ["The search field", page.getByRole("searchbox", { name: "Search cookbooks", exact: true })],
    ])).toEqual([]);
    expect(await rightPageClashes(page, [
      ["The shelf", page.getByRole("list", { name: "Cookbooks", exact: true })],
      ["Smart cookbooks", page.getByRole("region", { name: "Smart cookbooks", exact: true })],
    ])).toEqual([]);
    expect(await splitWords(page.getByRole("heading", { level: 1, name: "Cookbooks", exact: true }))).toEqual([]);
  });

  test("a cookbook keeps its title's words whole on the left page", async ({ page }) => {
    await open(page, WEEKNIGHT, "Weeknight Dinners");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await splitWords(page.getByRole("heading", { level: 1, name: "Weeknight Dinners", exact: true }))).toEqual([]);
  });
});

// Held like a book, these pages set their header (and its search field) on the left page and their contents down the
// right, as the Kitchen and the shopping list do. They ran one column straight across the fold (Journeys run
// 51048976037, parity-chef-duo-open and parity-search-duo-open).
test.describe("Parity capture: the chef profile and Search held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  test("the chef profile keeps its header on the left page and its recipes and cookbooks down the right", async ({ page }) => {
    await open(page, CHEF_PROFILE, "qa_kitchen_chef");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await foldStraddlers(page, [
      ["The chef's header", page.locator("header", { has: page.getByTestId("chef-profile-name") })],
    ])).toEqual([]);
    // The name keeps one line on the narrower page instead of breaking into a column of letters ("qa_ki", "tchen",
    // "_chef" when tried, Journeys run 51065198154).
    const name = page.getByTestId("chef-profile-name");
    const lineHeight = await name.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
    expect((await name.boundingBox())?.height ?? Infinity, "the chef's name runs over more than one line").toBeLessThan(lineHeight * 1.5);
    // The three stats share one row, as on a phone, instead of the last wrapping under the first (Journeys run
    // 51070053211).
    const statTops = await page.getByRole("navigation", { name: /kitchen relationships$/ }).locator(":scope > *")
      .evaluateAll((stats) => stats.map((stat) => Math.round(stat.getBoundingClientRect().top)));
    expect(statTops, "the chef's stats wrap onto a second row").toHaveLength(3);
    expect(new Set(statTops).size, "the chef's stats wrap onto a second row").toBe(1);
    expect(await rightPageClashes(page, [
      ["Recipes", page.getByRole("region", { name: "Recipes", exact: true })],
      ["Cookbooks", page.getByRole("region", { name: "Cookbooks", exact: true })],
    ])).toEqual([]);
  });

  test("Search keeps its heading and field on the left page and its results down the right", async ({ page }) => {
    await open(page, SEARCH_LEMON, "Find the thing you meant to cook.");
    await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
    expect(await foldStraddlers(page, [
      ["The heading", page.getByRole("heading", { level: 1, name: "Find the thing you meant to cook.", exact: true })],
      ["Search terms", page.getByRole("searchbox", { name: "Search terms", exact: true })],
    ])).toEqual([]);
    expect(await rightPageClashes(page, [
      ["Search results", page.getByRole("region", { name: "Search results", exact: true })],
    ])).toEqual([]);
  });
});

// After a search the app shows its results under the field and its scope bar. The web showed none on the first screen
// of the phone or the open Duo: the phone's Quick filters, and the Duo's column of scope tabs on its right page, pushed
// them under the tab bar (Journeys run 51587741922, parity-search-iphone and parity-search-duo-open).
for (const device of [IPHONE, DUO_OPEN, IPAD, IPAD_LANDSCAPE, DESKTOP]) {
  test.describe(`Parity capture: Search's first screen on the ${device.name}`, () => {
    test.use({ ...device.context, storageState: personaStorageStatePath("chef") });

    test("a search shows its first result without scrolling, clear of the tab bar", async ({ page }) => {
      await open(page, SEARCH_LEMON, "Find the thing you meant to cook.");
      const first = page.getByRole("region", { name: "Search results", exact: true }).getByRole("link").first();
      await expect(first).toBeVisible();
      expect(await page.evaluate(() => window.scrollY), "the page opened scrolled").toBe(0);
      const tabBar = page.getByRole("navigation", { name: "Spoonjoy navigation" });
      const screenEnd = (await tabBar.isVisible()) ? (await tabBar.boundingBox())!.y : page.viewportSize()!.height;
      const box = (await first.boundingBox())!;
      expect(box.y + box.height, "the first result ends above the tab bar, or the screen's end").toBeLessThanOrEqual(screenEnd);
    });
  });
}

// The app sets each of a chef's counts as its number over its name, both at the leading edge (ProfileFigure, topLeading).
// On a touch screen the web centred the two that open a list over their names, so beside the recipe count the row read
// as three different alignments (Journeys run 51648622226, parity-chef-iphone and parity-chef-ipad-landscape).
for (const device of [IPHONE, DUO_OPEN, IPAD, IPAD_LANDSCAPE, DESKTOP]) {
  test.describe(`Parity capture: the chef's counts on the ${device.name}`, () => {
    test.use({ ...device.context, storageState: personaStorageStatePath("chef") });

    test("each count sets its number over its name at the same leading edge", async ({ page }) => {
      await open(page, CHEF_PROFILE, "qa_kitchen_chef");
      const counts = page.getByRole("navigation", { name: /kitchen relationships$/ }).locator(":scope > *");
      await expect(counts).toHaveCount(3);
      const lefts = await counts.evaluateAll((items) =>
        items.map((item) => [...item.querySelectorAll(":scope > span")].map((part) => Math.round(part.getBoundingClientRect().left))));
      expect(lefts, "a count's number and name start at different edges").toEqual(lefts.map(([number]) => [number, number]));
    });
  });
}

// Search's Quick filters set each kind's count at the panel's right edge. On a touch screen the rows that link to their
// kind shrank to their words, so their counts sat beside the name while the kind without results kept its count at the
// edge (Journeys run 51726664889, parity-search-duo-open and parity-search-ipad-landscape). A phone hides the panel.
for (const device of [DUO_OPEN, IPAD, IPAD_LANDSCAPE, DESKTOP]) {
  test.describe(`Parity capture: Search's quick filters on the ${device.name}`, () => {
    test.use({ ...device.context, storageState: personaStorageStatePath("chef") });

    test("each kind's count sits at the panel's right edge, linked or not", async ({ page }) => {
      await open(page, SEARCH_LEMON, "Find the thing you meant to cook.");
      const counts = page.getByText("Quick filters", { exact: true }).locator("xpath=following-sibling::ul[1]/li").locator("strong");
      await expect(counts).toHaveCount(4);
      const rights = await counts.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().right)));
      expect(rights, "the counts end at different edges").toEqual(rights.map(() => Math.max(...rights)));
    });
  });
}

// Held like a book, Search, the chef profile and a cookbook keep their left page in place while the right one scrolls
// (fold.css). A left page taller than the screen hides its end until the right page runs out: a long cookbook's cover
// stayed cut off at the screen's edge (Journeys run 51726664889, parity-cookbook-duo-open).
test.describe("Parity capture: a left page that stays put fits the open Duo's screen", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  for (const [path, heading] of [[SEARCH_LEMON, "Find the thing you meant to cook."], [CHEF_PROFILE, "qa_kitchen_chef"], [WEEKNIGHT, "Weeknight Dinners"]]) {
    test(`${path} keeps its left page within the screen`, async ({ page }) => {
      await open(page, path, heading);
      await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
      const left = page.locator('[data-fold-book=""] > [data-fold-page="left"]');
      const { height, room } = await left.evaluate((element) => ({
        height: Math.ceil(element.getBoundingClientRect().height),
        room: Math.floor(window.innerHeight - Number.parseFloat(getComputedStyle(element).top)),
      }));
      expect(height, `the left page is taller than the ${room}px below its sticky top`).toBeLessThanOrEqual(room);
    });
  }
});

// Held like a book, My Recipes and Saved set their tabs, header, search and filters on the left page and their recipes
// down the right, as Search does. They ran one column straight across the fold, the search field and each recipe's row
// with it (Journeys run 51467785965, parity-recipes-duo-open).
test.describe("Parity capture: My Recipes and Saved held like a book", () => {
  test.use({ ...DUO_OPEN.context, storageState: personaStorageStatePath("chef") });

  const drawers = [
    { path: "/my-recipes", heading: "My Recipes", search: "Search my recipes", list: "My recipes" },
    { path: "/saved-recipes", heading: "Saved Recipes", search: "Search saved recipes", list: "Saved recipes" },
  ];
  for (const { path, heading, search, list } of drawers) {
    test(`${heading} keeps its search on the left page and its recipes down the right`, async ({ page }) => {
      await open(page, path, heading);
      await expect(page.locator("html")).toHaveAttribute("data-fold", "vertical");
      expect(await foldStraddlers(page, [
        ["The search field", page.getByRole("searchbox", { name: search, exact: true })],
      ])).toEqual([]);
      expect(await rightPageClashes(page, [
        ["The recipes", page.getByRole("list", { name: list, exact: true })],
      ])).toEqual([]);
    });
  }
});

// On an upright iPad the top bar folds its links behind Menu, so My Recipes' own switch is how Saved and Everyone stay one
// tap away, as the app's iPad sidebar keeps them. The switch hid from 1024px up, where the bar was meant to show those
// links, and the bar only shows them on a wider screen (Journeys run 51479448658, parity-recipes-ipad).
test.describe("Parity capture: the recipe lists on an upright iPad", () => {
  test.use({ ...IPAD.context, storageState: personaStorageStatePath("chef") });

  test("keeps Saved and Everyone one tap from My Recipes", async ({ page }) => {
    await open(page, "/my-recipes", "My Recipes");
    await expect(page.getByRole("button", { name: "Menu", exact: true }), "the top bar folded behind Menu").toBeVisible();
    for (const href of ["/saved-recipes", "/recipes"]) {
      await expect(page.locator(`a[href="${href}"]:visible`).first(), `a link to ${href} in view`).toBeVisible();
    }
  });
});

// The cook journey both apps walk on matched screens (spoonjoy-apple's ParityCapture.cookJourney walks it in the app):
// open Lemon Herb Rice in cook mode, check both of step 1's ingredients, which starts the step's timer after a moment,
// turn to step 2, and turn back to step 1, where both are still checked and the timer still runs. Shot as
// cook-checked, cook-next and cook-back on the iPhone, the size in points of the app's simulator.
function describeCookJourney(scheme: Scheme) {
  test.describe(`Parity capture: the cook journey on the iPhone, ${scheme}`, () => {
    test.use({ ...IPHONE.context, colorScheme: scheme, storageState: scratchStorageStateForProject(COOK_SCRATCH) });

    test.beforeEach(async ({ page }, testInfo) => {
      await resetCookProgress(page, LEMON_RICE_ID, scratchForProject(COOK_SCRATCH, testInfo.project.name).id);
    });

    test("checks step 1, turns to step 2 and back @mutates", async ({ page, verifyAfterReload }, testInfo) => {
      const panel = page.getByTestId("cook-mode-panel");
      const rice = panel.getByRole("checkbox", { name: "jasmine rice", exact: true });
      const stock = panel.getByRole("checkbox", { name: "chicken stock", exact: true });
      const running = panel.getByTestId("cook-mode-timer").getByRole("button", { name: "Pause timer", exact: true });

      await open(page, LEMON_RICE, "Lemon Herb Rice");
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      await rice.click();
      await stock.click();
      await expect(panel).toContainText("For this step · 2 of 2");
      await expect(running).toBeVisible();
      await shoot(page, testInfo, "cook-checked", IPHONE, scheme);

      await panel.getByRole("button", { name: "Next step", exact: true }).click();
      await expect(panel).toContainText("Step 2 of 3");
      await shoot(page, testInfo, "cook-next", IPHONE, scheme);

      await panel.getByRole("button", { name: "Previous step", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      await expect(rice).toHaveAttribute("aria-checked", "true");
      await expect(stock).toHaveAttribute("aria-checked", "true");
      await expect(running).toBeVisible();
      await shoot(page, testInfo, "cook-back", IPHONE, scheme);

      await verifyAfterReload(async () => {
        await expect(rice).toHaveAttribute("aria-checked", "true");
        await expect(stock).toHaveAttribute("aria-checked", "true");
      });
    });
  });
}

describeCookJourney("light");
describeCookJourney("dark");

// The recipe page with jasmine rice checked, the checked row both apps draw (spoonjoy-apple's
// ParityCapture.recipeChecked brings the row into view, checks it and shoots). Checking changes cook progress, so it
// cooks the chef's recipe as COOK_SCRATCH, as the cook journey does, from progress reset first. Every
// test that cooks as COOK_SCRATCH must stay out of a parallel group: those run one after another, so no two reset or
// change its progress at once. The captures may run beside them, as they only read the chef's own pages.
function describeRecipeChecked(device: Device, scheme: Scheme) {
  test.describe(`Parity capture: the recipe with an ingredient checked, ${device.name}, ${scheme}`, () => {
    test.use({ ...device.context, colorScheme: scheme, storageState: scratchStorageStateForProject(COOK_SCRATCH) });

    test.beforeEach(async ({ page }, testInfo) => {
      await resetCookProgress(page, LEMON_RICE_ID, scratchForProject(COOK_SCRATCH, testInfo.project.name).id);
    });

    test("checks jasmine rice on the recipe page @mutates", async ({ page, verifyAfterReload }, testInfo) => {
      const rice = page.getByRole("checkbox", { name: "jasmine rice", exact: true });

      await open(page, LEMON_RICE, "Lemon Herb Rice");
      await rice.scrollIntoViewIfNeeded();
      await rice.click();
      await expect(rice).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("clear-progress-button")).toBeVisible();
      // The pointer rests on the Steps heading, which has no hover state: left on the row, it shaded it on the desktop,
      // which the app never draws.
      await page.getByRole("heading", { level: 2, name: "Steps", exact: true }).hover();
      await expect(rice).toBeInViewport();
      await shoot(page, testInfo, "recipe-checked", device, scheme);

      await verifyAfterReload(async () => {
        await expect(rice).toHaveAttribute("aria-checked", "true");
      });
    });
  });
}

describeRecipeChecked(IPHONE, "light");
describeRecipeChecked(IPHONE, "dark");
describeRecipeChecked(DUO_OPEN, "light");
describeRecipeChecked(DUO_OPEN, "dark");
describeRecipeChecked(IPAD, "light");
describeRecipeChecked(IPAD, "dark");
describeRecipeChecked(IPAD_LANDSCAPE, "light");
describeRecipeChecked(IPAD_LANDSCAPE, "dark");
describeRecipeChecked(DESKTOP, "light");
describeRecipeChecked(DESKTOP, "dark");

// Cook mode's last step with Finish cooking in view, as spoonjoy-apple's ParityCapture.cookFinish turns to it and shoots
// it. Turning a step changes cook progress, so it cooks the chef's recipe as COOK_SCRATCH, from progress reset first, as
// recipe-checked does. It stops short of finishing.
function describeCookFinish(device: Device, scheme: Scheme) {
  test.describe(`Parity capture: cook mode's last step, ${device.name}, ${scheme}`, () => {
    test.use({ ...device.context, colorScheme: scheme, storageState: scratchStorageStateForProject(COOK_SCRATCH) });

    test.beforeEach(async ({ page }, testInfo) => {
      await resetCookProgress(page, LEMON_RICE_ID, scratchForProject(COOK_SCRATCH, testInfo.project.name).id);
    });

    test("turns to the last step, where Finish cooking is @mutates", async ({ page, verifyAfterReload }, testInfo) => {
      const panel = page.getByTestId("cook-mode-panel");
      const finish = panel.getByRole("button", { name: "Finish cooking", exact: true });
      // Held like a book, Finish cooking sits on the right page, where Next step was (RecipeCookView's footer).
      const onTheRightPage: Array<[string, Locator]> = device.name === "duo-open" ? [["Finish cooking", finish]] : [];

      await open(page, LEMON_RICE, "Lemon Herb Rice");
      await page.getByRole("link", { name: "Cook mode", exact: true }).click();
      await expect(panel).toContainText("Step 1 of 3");
      await panel.getByRole("button", { name: "Next step", exact: true }).click();
      await expect(panel).toContainText("Step 2 of 3");
      const onLastStep = cookProgressSaved(page, LEMON_RICE_ID, (progress) => progress.activeStepIndex === 2);
      await panel.getByRole("button", { name: "Next step", exact: true }).click();
      await onLastStep;
      await expect(panel).toContainText("Step 3 of 3");
      await expect(finish).toBeInViewport({ ratio: 1 });
      expect(await rightPageClashes(page, onTheRightPage)).toEqual([]);
      await shoot(page, testInfo, "cook-finish", device, scheme);

      await verifyAfterReload(async () => {
        await expect(panel).toContainText("Step 3 of 3");
        await expect(finish).toBeVisible();
      });
    });
  });
}

describeCookFinish(IPHONE, "light");
describeCookFinish(IPHONE, "dark");
describeCookFinish(DUO_OPEN, "light");
describeCookFinish(DUO_OPEN, "dark");
describeCookFinish(IPAD, "light");
describeCookFinish(IPAD, "dark");
describeCookFinish(IPAD_LANDSCAPE, "light");
describeCookFinish(IPAD_LANDSCAPE, "dark");
describeCookFinish(DESKTOP, "light");
describeCookFinish(DESKTOP, "dark");
