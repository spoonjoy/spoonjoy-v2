// New user journey: what someone with a brand-new account meets first. The
// empty shopping list uses the permanent qa_kitchen_newbie persona, whose list the seed leaves
// empty and no other journey writes to. The signup test submits /signup with a username that is too
// short, so no account is created, and the one after it makes a throwaway account with a mailed code
// (see AGENTS.md's Validation section). Each submit counts against QA's auth rate limit
// (support/scratch-budget.ts).
import { test, expect } from "./support/journey";
import { createDisposableJourneyUser, fillSecret } from "./support/secret";
import { pathUrl, waitForHydration } from "./support/navigation";
import { personaStorageStatePath } from "./support/personas";
import { requiredLabel } from "./support/forms";
import { enterMailedCode, submitSignUp } from "./support/sign-up";

test.describe("New user", () => {
  test.describe("with an empty shopping list", () => {
    // The stored session path, not persona("newbie").storageState: persona() reads the per-run
    // credentials file, which `playwright test --list` must not need.
    test.use({ storageState: personaStorageStatePath("newbie") });

    test("Explore recipes on the empty list leads to the public recipes", async ({ page, expectAccessible }) => {
      await page.goto("/shopping-list");
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: "Your shopping list is empty", exact: true })).toBeVisible();
      await expectAccessible();

      await main.getByRole("link", { name: "Explore recipes", exact: true }).click();
      await expect(page).toHaveURL(pathUrl("/recipes"));
      await expect(page.getByRole("heading", { name: "All public recipes", exact: true })).toBeVisible();
      await expectAccessible();
    });
  });

  test.describe("signing up", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("a two-letter username shows the app's message and creates no account", async ({ page, expectAccessible, expectConsoleError }) => {
      // The signup action answers invalid fields with a 400, and browsers log any non-2xx
      // response as a console error even though the app handles it. Scoped to the action's own
      // single-fetch request ("/signup.data"), as sign-in.journey.ts does for the login 401.
      expectConsoleError(/Failed to load resource: the server responded with a status of 400/, {
        url: /\/signup\.data$/,
      });
      // A unique address in the disposable codex-e2e namespace, so the email is valid and not
      // taken and the username is the only field the action rejects.
      // The password is filled in too: an empty required field would be stopped in the browser,
      // before the app's own message about the username.
      const { email, password } = createDisposableJourneyUser();
      await page.goto("/signup");
      // Submit through the app, so the answer comes back without a page load and focus is
      // moved by the page, not by a fresh document.
      await waitForHydration(page);
      const username = page.getByLabel(requiredLabel("Username"), { exact: true });
      await page.getByLabel(requiredLabel("Email"), { exact: true }).fill(email);
      await username.fill("ab");
      await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), password);
      await fillSecret(page.getByLabel(requiredLabel("Confirm password"), { exact: true }), password);
      await page.getByRole("button", { name: "Sign up", exact: true }).click();

      await expect(page.getByText("Username must be at least 3 characters", { exact: true })).toBeVisible();
      await expect(page).toHaveURL(pathUrl("/signup"));
      await expect(username).toHaveAttribute("aria-invalid", "true");
      await expect(username).toBeFocused();
      await expect(username).toHaveValue("ab");
      await expect(page.getByLabel(requiredLabel("Email"), { exact: true })).toHaveValue(email);
      await expectAccessible();

      // No account and no session: a signed-in page still sends this browser to the login page.
      await page.goto("/account/settings");
      await expect(page).toHaveURL(/\/login/);
    });

    test("no account is made until the mailed code is typed, and then it opens where they were going @mutates", async ({ page, expectAccessible, expectConsoleError, verifyAfterReload }) => {
      // A wrong code is answered with a 400, as above.
      expectConsoleError(/Failed to load resource: the server responded with a status of 400/, { url: /\/signup\.data/ });
      const user = createDisposableJourneyUser();
      await page.goto("/signup?redirectTo=%2Faccount%2Fsettings");
      await waitForHydration(page);
      await submitSignUp(page, user);
      await expect(page.getByText(`We sent a 6-digit code to ${user.email}.`)).toBeVisible();
      await expectAccessible();

      // Going to the mail app and back can reload the page: the code is still asked for.
      await page.reload();
      await waitForHydration(page);
      const code = page.getByLabel(requiredLabel("Code"), { exact: true });
      // Shorter than any code, so never the right one.
      await code.fill("12345");
      await page.getByRole("button", { name: "Create account", exact: true }).click();
      await expect(page.getByText("That code isn't right. Check the newest email from Spoonjoy.", { exact: true })).toBeVisible();
      await expect(code).toHaveAttribute("aria-invalid", "true");
      await expectAccessible();

      await enterMailedCode(page, user.email);
      const signedInAs = page.getByText(user.email, { exact: true }).first();
      await expect(page).toHaveURL(pathUrl("/account/settings"));
      await expect(signedInAs).toBeVisible();
      await verifyAfterReload(async () => {
        await expect(signedInAs).toBeVisible();
      });
    });
  });
});
