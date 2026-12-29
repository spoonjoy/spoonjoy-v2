import { test, expect, appendConsoleIssues, assertNoConsoleIssues, watchConsole } from "./support/journey";
import { waitForHydration, waitForHydrationOnLoad } from "./support/app-ready";
import { persona } from "./support/personas";
import { signInThroughForm } from "./support/sign-in";
import { Secret, fillSecret } from "./support/secret";
import { requiredLabel } from "./support/forms";

test.describe("Sign-in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("signs in with a username and stays signed in after reload @mutates", async ({ page, verifyAfterReload, expectAccessible }) => {
    const chef = persona("chef");
    await page.goto("/login");
    await expectAccessible();
    await page.getByLabel("Username or email").fill(chef.username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), chef.password);
    await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/recipes(?:[?#].*)?$/);
    await expectAccessible();
    await verifyAfterReload(async () => {
      await expect(page).toHaveURL(/\/recipes(?:[?#].*)?$/);
      await page.goto("/login");
      await expect(page).not.toHaveURL(/\/login/);
    });
  });

  // A press that starts before the page has started up and ends after it is lost if the button moves between.
  // ROADMAP: not something new: checks a fix
  test("nothing on the page moves when it finishes starting up", async ({ page }) => {
    let start = () => {};
    const held = new Promise<void>((resolve) => { start = resolve; });
    await page.route(/\/assets\/.*\.js$/, async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto("/login", { waitUntil: "commit" });
    const signIn = page.getByRole("main").getByRole("button", { name: "Sign in", exact: true });
    const privacy = page.getByRole("main").getByRole("link", { name: "Privacy", exact: true });
    await expect(signIn).toBeVisible();
    await expect(privacy).toBeVisible();
    // Not fonts.ready: WebKit settles that only after the load event, which the held scripts keep back.
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const before = [await signIn.boundingBox(), await privacy.boundingBox()];
    await expect(page.locator("html")).not.toHaveAttribute("data-hydrated");
    start();
    await waitForHydration(page);
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
    expect([await signIn.boundingBox(), await privacy.boundingBox()]).toEqual(before);
  });

  // Someone Claude's connector sends here to make an account must still return to it.
  test("the top bar's Sign up keeps the page a new person was going to", async ({ page }) => {
    await page.goto("/account/settings");
    await expect(page).toHaveURL(/\/login\?redirectTo=/);
    await page.getByRole("banner").getByRole("link", { name: "Sign up", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign up", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/signup\?redirectTo=%2Faccount%2Fsettings$/);
  });

  test("signs in with an email address", async ({ page }) => {
    const chef = persona("chef");
    await page.goto("/login");
    await page.getByLabel("Username or email").fill(chef.email.toUpperCase());
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), chef.password);
    await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/recipes(?:[?#].*)?$/);
  });

  test("a wrong password shows an error and stays on the login page", async ({ page, expectConsoleError }) => {
    // The login action correctly answers bad credentials with a 401, and browsers log any
    // failed resource load (including a same-origin fetch's non-2xx response) as a console
    // error regardless of whether the app handled it — this one is expected, not an app bug.
    // Scoped to the login action's own request so an unrelated 401 elsewhere on the page can't
    // be credited instead: the <Form method="post"> submits via React Router's single-fetch
    // action call, which always targets "<pathname>.data" (react-router's singleFetchUrl, in
    // node_modules/react-router/dist/development/chunk-HHGH3NKS.js) — "/login.data" here, since
    // "/login" has no trailing slash either branch of that helper appends ".data" the same way.
    expectConsoleError(/Failed to load resource: the server responded with a status of 401/, {
      url: /\/login\.data$/,
    });
    await page.goto("/login");
    await page.getByLabel("Username or email").fill(persona("friend").username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), new Secret("definitely-not-the-password"));
    await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Invalid username, email, or password")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test("opening /logout keeps the session; the Log out button ends it", async ({ browser }) => {
    // A fresh context signed in through the real form, not the stored newbie storage state,
    // so this test owns the session it logs out and neither depends on nor disturbs the
    // stored persona sessions that signed-in journeys start from.
    const context = await browser.newContext();
    const page = await context.newPage();
    waitForHydrationOnLoad(page);
    // This page isn't the fixture-provided `page`, so the auto-used consoleGate fixture in
    // support/journey.ts never sees it; watch it the same way by hand instead. try/finally
    // keeps dispose()/context.close() running even if an assertion below fails (instead of
    // leaking the context and skipping the console check), and a failing assertion still
    // surfaces any console issues alongside it rather than the console check masking it.
    const consoleWatcher = watchConsole(page);
    try {
      await signInThroughForm(page, "newbie");
      // Opening /logout (as a link or an image tag on another site would) must not sign out.
      // A signed-in visitor sees a confirm page instead.
      await page.goto("/logout");
      await expect(page.getByRole("heading", { name: "Log out of Spoonjoy?" })).toBeVisible();
      await page.goto("/account/settings");
      await expect(page).toHaveURL(/\/account\/settings/);
      // The Log out button posts the sign-out: the top navigation on desktop, the settings
      // header on a phone. Only the one for this viewport is visible.
      await page.getByRole("button", { name: "Log out" }).click();
      await expect(page).toHaveURL(/\/login/);
      await page.goto("/account/settings");
      await expect(page).toHaveURL(/\/login/);
    } catch (error) {
      throw appendConsoleIssues(error, consoleWatcher.issues);
    } finally {
      consoleWatcher.dispose();
      await context.close();
    }
    assertNoConsoleIssues(consoleWatcher.issues);
  });
});
