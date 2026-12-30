// Blocking a chef hides their page at once, and the reload used to take the confirmation with it (#1752).
import { test, expect } from "./support/journey";
import { scratchStorageStateForProject } from "./support/personas";
import { waitForHydration } from "./support/app-ready";

test.use({ storageState: scratchStorageStateForProject(20) });

test("blocking a chef says it worked, and their page says why it is hidden @mutates", async ({ page, expectConsoleError, verifyAfterReload }) => {
  // The hidden page answers 404, both to the reload after blocking and to the fresh document.
  expectConsoleError(/404/, { url: /\/users\/qa_kitchen_friend/ });
  expectConsoleError(/404/, { url: /\/users\/qa_kitchen_friend/ });

  await page.goto("/users/qa_kitchen_friend");
  await waitForHydration(page);
  await page.getByTestId("profile-report-action").click();
  await page.getByRole("button", { name: "Block @qa_kitchen_friend", exact: true }).click();

  const said = page.getByRole("region", { name: "Notifications" });
  await expect(said.getByRole("dialog").filter({ hasText: "You blocked @qa_kitchen_friend." })).toBeVisible();
  const hidden = page.getByRole("heading", { name: "You've hidden this chef.", exact: true });
  await expect(hidden).toBeVisible();

  await verifyAfterReload(async () => {
    await expect(hidden).toBeVisible();
  });
});

test("someone who leaves before the answer still hears that the chef was blocked @mutates", async ({ page, isMobile, expectConsoleError, verifyAfterReload }, testInfo) => {
  // ROADMAP: not something new: checks a fix
  expectConsoleError(/404/, { url: /\/users\/qa_kitchen_newbie/ });
  expectConsoleError(/404/, { url: /\/users\/qa_kitchen_newbie/, optional: true });

  // Hold the server's answer back until they are on another page.
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const sending = (url: URL) => url.pathname === "/moderation.data";
  await page.route(sending, async (route) => {
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });

  await page.goto("/users/qa_kitchen_newbie");
  await waitForHydration(page);
  const dialog = page.getByRole("dialog", { name: /^Report / });
  await page.getByTestId("profile-report-action").click();
  const sent = page.waitForRequest((request) => sending(new URL(request.url())));
  await dialog.getByRole("button", { name: "Block @qa_kitchen_newbie", exact: true }).click();
  await sent;
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();

  // The phone's tab bar, or the desktop's top bar.
  const bar = isMobile ? page.getByRole("navigation", { name: "Spoonjoy navigation" }) : page.locator('header[data-ouro="navbar"]');
  await bar.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Week of / })).toBeVisible();
  const said = page.getByRole("region", { name: "Notifications" }).getByRole("dialog").filter({ hasText: "You blocked @qa_kitchen_newbie." });
  await expect(said).toHaveCount(0);
  release();
  await expect(said).toHaveCount(1);
  await expect(said).toBeVisible();
  await testInfo.attach("blocked-after-leaving", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  await page.unroute(sending);

  await page.goto("/users/qa_kitchen_newbie");
  await verifyAfterReload(async () => {
    await expect(page.getByRole("heading", { name: "You've hidden this chef.", exact: true })).toBeVisible();
  });
});
