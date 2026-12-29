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
