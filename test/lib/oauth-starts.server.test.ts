// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCookie, type AppLoadContext } from "react-router";

// A browser that leaves for a provider and comes back to the real callbacks, however long after and from however many
// tabs. Only the provider's own answers are stubbed.
const verify = vi.hoisted(() => ({ apple: vi.fn(), github: vi.fn(), google: vi.fn(), oidc: vi.fn() }));
vi.mock("~/lib/apple-oauth.server", () => ({ verifyAppleCallback: verify.apple }));
vi.mock("~/lib/github-oauth.server", () => ({ verifyGitHubCallback: verify.github }));
vi.mock("~/lib/google-oauth.server", () => ({ verifyGoogleCallback: verify.google }));
vi.mock("~/lib/oidc.server", async (importOriginal) => ({ ...(await importOriginal<typeof import("~/lib/oidc.server")>()), verifyOidcCallback: verify.oidc }));
vi.mock("~/lib/env.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/env.server")>()),
  getAppleOAuthConfig: () => ({ clientId: "apple" }),
  getGitHubOAuthConfig: () => ({ clientId: "github" }),
  getGoogleOAuthConfig: () => ({ clientId: "google" }),
  getOidcConfig: () => ({ issuer: "https://auth.example.test", clientId: "spoonjoy", clientSecret: "test-only", label: "Kitchen sign-in", scopes: ["openid"] }),
}));

import { createUser } from "~/lib/auth.server";
import { db } from "~/lib/db.server";
import { handleAppleCallback, handleGitHubCallback, handleGoogleCallback, handleOidcCallback } from "~/lib/oauth-callback-route.server";
import { assertCanStartOAuthLinking, commitOAuthStartSession, COOKIE_HEADER_CHARACTERS, generateOAuthState, OAUTH_START_MS, redirectToProvider, resolveOAuthStartSessionData, type OAuthProvider } from "~/lib/oauth-route.server";
import { createUserSession, getUserId } from "~/lib/session.server";
import { loader as appleReturnedByLink } from "~/routes/auth.apple.callback";
import { cleanupDatabase } from "../helpers/cleanup";

const PROVIDERS = ["apple", "github", "google", "oidc"] as const satisfies OAuthProvider[];
const callbacks = { apple: handleAppleCallback, github: handleGitHubCallback, google: handleGoogleCallback, oidc: handleOidcCallback };
const env = { SESSION_SECRET: "oauth-starts-test-secret" };
const context = { cloudflare: { env, ctx: { waitUntil: () => {} } } } as unknown as AppLoadContext;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const start = new Date("2026-12-29T08:00:00Z");
const at = (ms: number) => vi.setSystemTime(new Date(start.getTime() + ms));

/** A browser, which keeps cookies until they expire and leaves its Lax ones out of Apple's cross-site post. */
class Browser {
  jar = new Map<string, { value: string; ends: number }>();
  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      this.jar.set(name, { value: pair, ends: Date.now() + Number(/Max-Age=(\d+)/.exec(line)![1]) * 1000 });
    }
    return response;
  }
  cookies(crossSite = false) {
    return [...this.jar].filter(([name, { ends }]) => ends > Date.now() && (!crossSite || name.startsWith("__oauth"))).map(([, { value }]) => value).join("; ");
  }
  request(path: string, crossSite = false, init: RequestInit = {}) {
    return new Request(`https://spoonjoy.app${path}`, { ...init, headers: { Cookie: this.cookies(crossSite) } });
  }
  async signIn(userId: string) {
    this.take(await createUserSession(userId, "/", env, this.request("/login")));
  }
  signOut() {
    this.jar.delete("__session");
  }
  /** Leaves for a provider in a new tab, and says how that tab comes back. */
  async leaveFor(provider: OAuthProvider, query: Record<string, string>) {
    const request = this.request(`/auth/${provider}?${new URLSearchParams(query)}`);
    const state = generateOAuthState();
    const data = resolveOAuthStartSessionData(request, state, { codeVerifier: "v".repeat(43), nonce: "n".repeat(43) });
    data.redirectUri = `https://spoonjoy.app/auth/${provider}/callback`;
    expect(await assertCanStartOAuthLinking(request, data, env)).toBeNull();
    const response = this.take(await redirectToProvider(request, provider, new URL(`https://${provider}.example/authorize`), data, env));
    expect(response.headers.get("Location")).toBe(`https://${provider}.example/authorize`);
    const back = async (answer: Record<string, string>) => {
      const params = new URLSearchParams(answer);
      const returned = provider === "apple"
        ? new Request("https://spoonjoy.app/auth/apple/callback", { method: "POST", body: params, headers: { Cookie: this.cookies(true) } })
        : this.request(`/auth/${provider}/callback?${params}`);
      return this.take(await callbacks[provider](returned, context)).headers.get("Location");
    };
    return {
      cancel: () => back({ error: "access_denied", state }),
      cancelWithoutState: () => back({ error: "access_denied" }),
      finish: () => back({ code: "code", state }),
    };
  }
  who = () => getUserId(this.request("/"), env);
}

const login = (page: string, error: string) => `/login?${new URLSearchParams({ redirectTo: page, oauthError: error })}`;

beforeEach(async () => {
  await cleanupDatabase();
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const person = { id: "provider-user", email: "back@example.com", emailVerified: true, name: "Back Again" };
  verify.apple.mockResolvedValue({ success: true, appleUser: { ...person, isPrivateEmail: false, firstName: null, lastName: null, fullName: null } });
  verify.github.mockResolvedValue({ success: true, githubUser: { ...person, login: "backagain", avatarUrl: null } });
  verify.google.mockResolvedValue({ success: true, googleUser: { ...person, givenName: null, familyName: null, picture: null } });
  verify.oidc.mockResolvedValue({ success: true, oidcUser: { ...person, username: "backagain" } });
});

afterEach(async () => {
  vi.useRealTimers();
  await cleanupDatabase();
});

describe.each(PROVIDERS)("coming back from %s", (provider) => {
  it.each([["at once", 0], ["11 minutes later", 11 * MINUTE], ["29 days later", 29 * DAY]])("%s without signing in leads to the sign-in page for the page they came for", async (_when, away) => {
    const tab = await new Browser().leaveFor(provider, { redirectTo: "/shopping-list" });
    at(away);
    expect(await tab.cancel()).toBe(login("/shopping-list", "access_denied"));
  });

  it("signed in within the 10 minutes opens the page they came for", async () => {
    const browser = new Browser();
    const tab = await browser.leaveFor(provider, { redirectTo: "/shopping-list" });
    at(OAUTH_START_MS);
    expect(await tab.finish()).toBe("/shopping-list");
    expect(await browser.who()).not.toBeNull();
  });

  it("signed in after the 10 minutes is refused, and the page is kept for the next try", async () => {
    const browser = new Browser();
    const tab = await browser.leaveFor(provider, { redirectTo: "/shopping-list" });
    at(OAUTH_START_MS + 1);
    expect(await tab.finish()).toBe(login("/shopping-list", "invalid_state"));
    expect(await browser.who()).toBeNull();
    expect(await db.user.count()).toBe(0);
  });

  it("late from an invite leads back to the invite", async () => {
    const tab = await new Browser().leaveFor(provider, { redirectTo: "/shopping-list", invite: "once", failureRedirect: "/signup?invite=once" });
    at(DAY);
    expect(await tab.cancel()).toBe("/signup?invite=once&redirectTo=%2Fshopping-list&oauthError=access_denied");
  });

  it.each([["within the 10 minutes links it", OAUTH_START_MS, 1], ["after them links nothing", OAUTH_START_MS + 1, 0]])("to link it, %s, though they signed out and someone else began a sign-in since", async (_when, away, linked) => {
    const ana = await createUser(db, "ana@example.com", "ana_links", "testPassword123");
    const browser = new Browser();
    await browser.signIn(ana.id);
    const tab = await browser.leaveFor(provider, { linking: "true" });
    browser.signOut();
    at(9 * MINUTE);
    await browser.leaveFor("github", {});
    at(away);
    expect(await tab.finish()).toBe(linked ? "/account/settings" : "/account/settings?oauthError=invalid_state");
    expect(await db.oAuth.count({ where: { userId: ana.id } })).toBe(linked);
    expect(await browser.who()).toBe(linked ? ana.id : null);
  });
});

describe("two tabs", () => {
  const pairs = [["google", "google"], ["google", "github"], ["apple", "oidc"]] as const;

  it.each(pairs.flatMap(([a, b]) => [[a, b, "first", 0], [a, b, "second", 0], [a, b, "first", 20], [a, b, "second", 20]] as const))("at %s and %s, the %s back first, begun %s minutes apart, each get their own page", async (a, b, first, apart) => {
    const browser = new Browser();
    const one = await browser.leaveFor(a, { redirectTo: "/shopping-list" });
    at(apart * MINUTE);
    const two = await browser.leaveFor(b, { redirectTo: "/recipes/r1" });
    const returns = [async () => expect(await one.cancel()).toBe(login("/shopping-list", "access_denied")), async () => expect(await two.finish()).toBe("/recipes/r1")];
    for (const come of first === "first" ? returns : returns.reverse()) await come();
  });

  it("lead to the latest one's page when the provider doesn't say which came back", async () => {
    const browser = new Browser();
    await browser.leaveFor("google", { redirectTo: "/shopping-list" });
    at(MINUTE);
    const two = await browser.leaveFor("google", { redirectTo: "/recipes/r1" });
    expect(await two.cancelWithoutState()).toBe(login("/recipes/r1", "access_denied"));
  });

  it("aren't told apart wrongly: a return nobody here started has no page, and leaves theirs alone", async () => {
    const browser = new Browser();
    const mine = await browser.leaveFor("google", { redirectTo: "/shopping-list" });
    const theirs = await new Browser().leaveFor("google", { redirectTo: "/recipes/r1" });
    const url = new URL("https://spoonjoy.app/auth/google/callback?state=unknown&code=code");
    const refused = await handleGoogleCallback(browser.request(url.pathname + url.search), context);
    expect(refused.headers.get("Location")).toBe("/login?oauthError=invalid_state");
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(await theirs.cancel()).toBe(login("/recipes/r1", "access_denied"));
    expect(await mine.finish()).toBe("/shopping-list");
  });
});

describe("a long address", () => {
  const long = (letter: string, length = 2_000) => `/oauth/authorize?state=${letter.repeat(length)}`;
  const longest = { apple: 2_575, github: 2_574, google: 2_574, oidc: 2_576 };

  // 2,626 characters fitted with most random states and not with others, so signing in with these two sometimes ended on /recipes.
  it.each(["github", "google"] as const)("that only some random states left room for never comes back from %s", async (provider) => {
    const request = new Request(`https://spoonjoy.app/auth/${provider}`);
    const destination = long("b", 2_626 - "/oauth/authorize?state=".length);
    const destinations = new Set<string>();
    for (let i = 0; i < 1_000; i++) {
      const state = generateOAuthState();
      const data = resolveOAuthStartSessionData(request, state, { codeVerifier: "v".repeat(43), nonce: "n".repeat(43) });
      data.redirectTo = destination;
      data.redirectUri = `https://spoonjoy.app/auth/${provider}/callback`;
      const line = await commitOAuthStartSession(request, provider, data, env);
      const name = line.slice(0, line.indexOf("="));
      const stored = await createCookie(name, { secrets: [env.SESSION_SECRET] }).parse(line);
      destinations.add(stored.redirectTo);
    }
    expect([...destinations]).toEqual(["/recipes"]);
  }, 30_000);

  it.each(PROVIDERS)("the longest address guaranteed to fit starts %s beside another", async (provider) => {
    const browser = new Browser();
    await browser.leaveFor(provider, { redirectTo: long("a") });
    const destination = long("b", longest[provider] - "/oauth/authorize?state=".length);
    expect(await (await browser.leaveFor(provider, { redirectTo: destination })).finish()).toBe(destination);
    const tooLong = long("b", longest[provider] + 1 - "/oauth/authorize?state=".length);
    expect(await (await browser.leaveFor(provider, { redirectTo: tooLong })).finish()).toBe("/recipes");
  });

  it.each(PROVIDERS)("the %s boundary holds for many random starts and a worst-case signature", async (provider) => {
    for (const length of [longest[provider], longest[provider] + 1]) {
      const destination = long("b", length - "/oauth/authorize?state=".length);
      const request = new Request(`https://spoonjoy.app/auth/${provider}?${new URLSearchParams({ redirectTo: destination })}`);
      for (let i = 0; i < 256; i++) {
        const state = generateOAuthState();
        const codeVerifier = generateOAuthState();
        const nonce = generateOAuthState();
        const data = resolveOAuthStartSessionData(request, state, { codeVerifier, nonce });
        data.redirectUri = `https://spoonjoy.app/auth/${provider}/callback`;
        const line = await commitOAuthStartSession(request, provider, data, env);
        const name = line.slice(0, line.indexOf("="));
        const stored = await createCookie(name, { secrets: [env.SESSION_SECRET] }).parse(line);
        expect(line.length).toBeLessThanOrEqual(4096);
        expect(stored.redirectTo).toBe(length === longest[provider] ? destination : "/recipes");
        expect([stored.state, stored.codeVerifier, stored.nonce]).toEqual([state, codeVerifier, nonce]);
      }

      const state = "a".repeat(43);
      const data = resolveOAuthStartSessionData(request, state, { codeVerifier: "a".repeat(43), nonce: "a".repeat(43) });
      data.redirectUri = `https://spoonjoy.app/auth/${provider}/callback`;
      const { failureRedirect: _failureRedirect, ...rest } = data;
      const cookie = createCookie(`__oauth_${provider}_${state.slice(0, 12)}`, {
        secrets: [env.SESSION_SECRET], sameSite: "none", path: "/", httpOnly: true, secure: true, maxAge: 30 * 24 * 60 * 60,
      });
      const line = await cookie.serialize({ ...rest, failure: "/login", failureKeepsDestination: true, startedAt: start.getTime() });
      const end = line.indexOf(";");
      const worstCaseLength = line.length - (end - line.lastIndexOf(".", end) - 1) + 127;
      if (length === longest[provider]) expect(worstCaseLength).toBeLessThanOrEqual(4096);
      else expect(worstCaseLength).toBeGreaterThan(4096);
    }
  }, 30_000);

  it.each(PROVIDERS)("can start %s twice at once, and both come back to theirs", async (provider) => {
    const browser = new Browser();
    const one = await browser.leaveFor(provider, { redirectTo: long("a") });
    const two = await browser.leaveFor(provider, { redirectTo: long("b") });
    expect(await one.cancel()).toBe(login(long("a"), "access_denied"));
    expect(await two.finish()).toBe(long("b"));
  });

  it("makes way for later starts, oldest first", async () => {
    const browser = new Browser();
    const one = await browser.leaveFor("google", { redirectTo: long("a") });
    at(MINUTE);
    const two = await browser.leaveFor("github", { redirectTo: long("b") });
    at(2 * MINUTE);
    const three = await browser.leaveFor("apple", { redirectTo: long("c") });
    expect(await one.cancel()).toBe("/login?oauthError=access_denied");
    expect(await two.cancel()).toBe(login(long("b"), "access_denied"));
    expect(await three.cancel()).toBe(login(long("c"), "access_denied"));
  });

  it.each([["short", 20], ["ordinary", 40], ["long", 2_000], ["the longest", longest.github - "/oauth/authorize?state=".length]])("%s, however many starts are left unfinished, leaves room in the Cookie header for the rest", async (_name, length) => {
    const ana = await createUser(db, "ana@example.com", "ana_links", "testPassword123");
    const browser = new Browser();
    await browser.signIn(ana.id);
    for (let day = 0; day < 25; day++) {
      at(day * DAY);
      await browser.leaveFor(PROVIDERS[day % 4], { redirectTo: long("a", length) });
      expect(browser.cookies().length).toBeLessThanOrEqual(COOKIE_HEADER_CHARACTERS);
    }
  });

  it("too long to remember still signs them in, and keeps their invite", async () => {
    const browser = new Browser();
    const query = { redirectTo: `/search?q=${"a".repeat(5_000)}`, invite: "once", failureRedirect: "/signup?invite=once" };
    expect(await (await browser.leaveFor("google", query)).cancel()).toBe("/signup?invite=once&oauthError=access_denied");
    expect(await (await browser.leaveFor("google", query)).finish()).toBe("/recipes");
  });

  it("too long for the page a failure returns to still signs them in", async () => {
    const browser = new Browser();
    const query = { failureRedirect: `/login?from=${"a".repeat(5_000)}` };
    expect(await (await browser.leaveFor("google", query)).cancel()).toBe("/login?oauthError=access_denied");
    expect(await (await browser.leaveFor("google", query)).finish()).toBe("/recipes");
  });

  it("too long to remember still links an account", async () => {
    const ana = await createUser(db, "ana@example.com", "ana_links", "testPassword123");
    const browser = new Browser();
    await browser.signIn(ana.id);
    const tab = await browser.leaveFor("google", { linking: "true", redirectTo: `/search?q=${"a".repeat(5_000)}` });
    expect(await tab.finish()).toBe("/account/settings");
    expect(await db.oAuth.count({ where: { userId: ana.id } })).toBe(1);
  });
});

describe("a start from when all starts shared one cookie", () => {
  /** A browser that left for Google to link it, just before each start got its own cookie. */
  async function leftBefore(userId: string) {
    const browser = new Browser();
    const key = (name: string) => `oauth:google:${name}`;
    const shared = createCookie("__oauth", { secrets: [env.SESSION_SECRET], maxAge: 600 });
    const line = await shared.serialize({
      [key("state")]: "old-state", [key("codeVerifier")]: "verifier", [key("redirectUri")]: "https://spoonjoy.app/auth/google/callback",
      [key("redirectTo")]: "/account/settings", [key("failureRedirect")]: "/account/settings", [key("linking")]: "true", [key("linkingUserId")]: userId, [key("linkingSessionVersion")]: 0,
    });
    browser.take(new Response(null, { headers: { "Set-Cookie": line } }));
    const back = async (query: string) => browser.take(await handleGoogleCallback(browser.request(`/auth/google/callback?${query}`), context)).headers.get("Location");
    return { browser, back };
  }

  it.each([["still finishes within its 10 minutes", 9 * MINUTE, 1], ["can't be finished after them", 11 * MINUTE, 0], ["can't be finished a day later", DAY, 0]])("%s, whatever else was started since", async (_when, away, linked) => {
    const ana = await createUser(db, "ana@example.com", "ana_links", "testPassword123");
    const { browser, back } = await leftBefore(ana.id);
    at(8 * MINUTE);
    await browser.leaveFor("github", {});
    at(away);
    expect(await back("state=old-state&code=code")).toBe(linked ? "/account/settings" : "/login?oauthError=invalid_state");
    expect(await db.oAuth.count({ where: { userId: ana.id } })).toBe(linked);
    expect(browser.cookies()).not.toContain("__oauth=");
  });

  it("still knows its page when they cancel, and is no other provider's", async () => {
    const { browser, back } = await leftBefore("ana");
    const github = await handleGitHubCallback(browser.request("/auth/github/callback?error=access_denied"), context);
    expect(github.headers.get("Location")).toBe("/login?oauthError=access_denied");
    expect(await back("error=access_denied&state=old-state")).toBe("/account/settings?oauthError=access_denied");
  });
});

describe("Apple's callback opened as a link", () => {
  it("goes back to the sign-in page for the page they came for", async () => {
    const browser = new Browser();
    await browser.leaveFor("apple", { redirectTo: "/shopping-list" });
    const response = await appleReturnedByLink({ request: browser.request("/auth/apple/callback"), context, params: {} } as never);
    expect(response.headers.get("Location")).toBe(login("/shopping-list", "invalid_request"));
  });
});
