// "No Android app yet" (/android): the page an Android phone lands on while there is no Android app. It leads with
// the web app and keeps a list of people to email or text once when the app is out.
//
// Signed out, a link sent to one person can carry their email address or phone number after the #: the page fills the field in and
// takes the address out of the address bar. A visitor is never told whether an address is listed, so the write is
// proved signed in: the chef's own address is filled in, and after joining the page says so on every later load.
// Scratch index 18, the base account on iPhone and its desktop twin on desktop Chrome, because the two devices run
// at the same time and each must start unlisted. Scratch accounts are new each run, so each run starts unlisted too.
import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "./support/journey";
import { expectNoHydrationErrors } from "./support/hydration";
import { waitForHydration } from "./support/navigation";
import { scratchForProject, scratchStorageStateForProject } from "./support/personas";

const SCRATCH_INDEX = 18;
const INVITED = "invited.cook@example.com";
// 555-0100 to 555-0199 are kept for made-up numbers: they belong to nobody.
const INVITED_NUMBER = "+14155550123";
const FROM_LINK = "This came with your invite. Not yours? Change it. We only get it when you press the button.";

const contactField = (page: Page) => page.getByRole("textbox", { name: "Phone or email" });
const joinButton = (page: Page) => page.getByRole("button", { name: "Tell me when it's out", exact: true });

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(`${name}-${testInfo.project.name}`, {
    body: await page.screenshot({ fullPage: true, animations: "disabled" }),
    contentType: "image/png",
  });
}

test.describe("Android list, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a link's email address fills the field and leaves the address bar, and the web app is one press away", async ({ page, expectAccessible }, testInfo) => {
    await page.goto(`/android#${Buffer.from(INVITED).toString("base64url")}`);
    await waitForHydration(page);
    await expectNoHydrationErrors(page);
    await expect(page.getByRole("heading", { level: 1, name: "No Android app yet", exact: true })).toBeVisible();
    await expect(contactField(page)).toHaveValue(INVITED);
    await expect(page.getByText(FROM_LINK, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/android$/);
    await expectAccessible();
    await attachScreenshot(page, testInfo, "android-from-link");

    // Passing the page on shares nothing: a reload has no address to fill in.
    await page.reload();
    await waitForHydration(page);
    await expect(contactField(page)).toHaveValue("");
    await expect(page.getByText(FROM_LINK, { exact: true })).toHaveCount(0);
    await attachScreenshot(page, testInfo, "android-empty");

    await page.getByRole("link", { name: "Open Spoonjoy", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  // ROADMAP: not something new: the same waiting list, which took only email addresses
  test("a link's phone number fills the field, and joining says it will be texted @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
    await page.goto(`/android#${Buffer.from(INVITED_NUMBER).toString("base64url")}`);
    await waitForHydration(page);
    await expect(contactField(page)).toHaveValue(INVITED_NUMBER);
    await expect(page.getByText(FROM_LINK, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/android$/);
    await attachScreenshot(page, testInfo, "android-number-from-link");
    await joinButton(page).click();
    await expect(page.getByText(`We'll text ${INVITED_NUMBER} once, when Spoonjoy is on Android. Then we delete your number.`, { exact: true })).toBeVisible();
    await expectAccessible();
    await attachScreenshot(page, testInfo, "android-number-on-the-list");

    // A visitor is never told who is listed, so a reload shows the empty form. test/routes/android.test.tsx reads the row.
    await verifyAfterReload(async () => {
      await waitForHydration(page);
      await expect(contactField(page)).toHaveValue("");
      await expect(page.getByText(INVITED_NUMBER)).toHaveCount(0);
    });
  });
});

test.describe("Android list, signed in", () => {
  test.use({ storageState: scratchStorageStateForProject(SCRATCH_INDEX) });

  test("a chef joins with their own address, and the page still says so after a reload @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
    const { email } = scratchForProject(SCRATCH_INDEX, testInfo.project.name);
    const onTheList = async () => {
      await expect(page.getByText("You're on the list", { exact: true })).toBeVisible();
      await expect(page.getByText(`We'll email ${email} once, when Spoonjoy is on Android. Then we delete your address.`, { exact: true })).toBeVisible();
      await expect(joinButton(page)).toHaveCount(0);
    };

    await page.goto("/android");
    await waitForHydration(page);
    await expectNoHydrationErrors(page);
    await expect(contactField(page)).toHaveValue(email);
    await joinButton(page).click();
    await onTheList();
    await expectAccessible();
    await attachScreenshot(page, testInfo, "android-on-the-list");

    await verifyAfterReload(async () => {
      await waitForHydration(page);
      await onTheList();
    });
  });
});
