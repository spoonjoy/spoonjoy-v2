// A connection request with a mistake in it (here a scope Spoonjoy doesn't have). Anyone can register any
// https address, so the person signs in first, then is told where they would go and chooses. Claude's and
// Spoonjoy's own callbacks still get their error answer without that page. (#1720)
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";
import { persona, personaStorageStatePath } from "./support/personas";
import { fillSecret } from "./support/secret";
import { requiredLabel } from "./support/forms";

const APP_CALLBACK = "https://recipe-robot.example/callback";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const SPOONJOY_CALLBACK = "https://spoonjoy.app/oauth/callback";
const STATE = "faulty_request_state_0123";

async function faultyQuery(request: APIRequestContext, name: string, callback: string): Promise<string> {
  const registered = await request.post("/oauth/register", { data: { client_name: name, redirect_uris: [callback] } });
  expect(registered.status()).toBe(201);
  const { client_id: clientId } = await registered.json() as { client_id: string };
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: callback,
    response_type: "code",
    code_challenge: "A".repeat(43),
    code_challenge_method: "S256",
    scope: "kitchen:admin",
    state: STATE,
  }).toString();
}

/** Where the request is sent, without following it. */
async function answer(page: Page, query: string): Promise<URL> {
  const response = await page.request.get(`/oauth/authorize?${query}`, { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  return new URL(response.headers()["location"]!, response.url());
}

test.describe("A faulty connection request, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  // ROADMAP: not something new: closes a way to send people from a Spoonjoy link to any site
  test("signs the person in, then names the site and goes there only when they choose @mutates", async ({ page, verifyAfterReload, expectAccessible }, testInfo) => {
    const query = await faultyQuery(page.request, "Recipe Robot", APP_CALLBACK);
    const visited: string[] = [];
    await page.route("https://recipe-robot.example/**", async (route) => {
      visited.push(route.request().url());
      await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Robot</title><h1>Back at the robot</h1>" });
    });

    await page.goto(`/oauth/authorize?${query}`);
    await expect(page).toHaveURL(/\/login\?redirectTo=%2Foauth%2Fauthorize/);
    await waitForHydration(page);
    const friend = persona("friend");
    await page.getByLabel("Username or email").fill(friend.username);
    await fillSecret(page.getByLabel(requiredLabel("Password"), { exact: true }), friend.password);
    await page.getByRole("main").getByRole("button", { name: "Sign in", exact: true }).click();

    const main = page.getByRole("main");
    const problem = main.getByRole("heading", { level: 1, name: "Connection problem", exact: true });
    // Wait for the sign-in to land here first: a reload before then would cut it off.
    await expect(problem).toBeVisible();
    await verifyAfterReload(async () => {
      await expect(problem).toBeVisible();
      await expect(main.getByRole("alert")).toContainText("https://recipe-robot.example");
    });
    await expectAccessible();
    await testInfo.attach("faulty-request", { body: await page.screenshot(), contentType: "image/png" });
    expect(visited).toEqual([]);

    await main.getByRole("link", { name: "Continue to this site", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Back at the robot", exact: true })).toBeVisible();
    const arrived = new URL(page.url());
    expect(arrived.origin + arrived.pathname).toBe(APP_CALLBACK);
    expect(arrived.searchParams.get("error")).toBe("invalid_scope");
    expect(arrived.searchParams.get("state")).toBe(STATE);
  });

  // ROADMAP: not something new: checks a fix
  test("asks Claude's person to sign in, and answers Spoonjoy's own app at once", async ({ page }) => {
    const claude = await answer(page, await faultyQuery(page.request, "Claude", CLAUDE_CALLBACK));
    expect(claude.pathname).toBe("/login");
    const app = await answer(page, await faultyQuery(page.request, "Spoonjoy Apple", SPOONJOY_CALLBACK));
    expect(app.origin + app.pathname).toBe(SPOONJOY_CALLBACK);
    expect(app.searchParams.get("error")).toBe("invalid_scope");
  });
});

test.describe("A faulty connection request, signed in", () => {
  test.use({ storageState: personaStorageStatePath("chef") });

  // ROADMAP: not something new: checks a fix
  test("answers Claude at once, and shows its own error page for an address the app never registered", async ({ page }) => {
    const query = await faultyQuery(page.request, "Claude", CLAUDE_CALLBACK);
    const claude = await answer(page, query);
    expect(claude.origin + claude.pathname).toBe(CLAUDE_CALLBACK);
    expect(claude.searchParams.get("error")).toBe("invalid_scope");
    expect(claude.searchParams.get("state")).toBe(STATE);

    const elsewhere = new URLSearchParams(query);
    elsewhere.set("redirect_uri", "https://somewhere-else.example/callback");
    await page.goto(`/oauth/authorize?${elsewhere}`);
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("The redirect URI is not registered for this client.");
  });
});
