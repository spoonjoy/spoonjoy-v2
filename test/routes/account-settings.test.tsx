import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider, UNSAFE_ErrorResponseImpl as ErrorResponse } from "react-router";
import * as accountRoute from "~/routes/account.settings";
import { Toaster } from "~/components/ouro/toast/toaster";
import { PAGE_MAY_BE_OLD_MESSAGE, keepPageWhenReloadFails } from "~/lib/quiet-reload";
import { shouldRevalidate } from "~/root";
import { createTestRoutesStub } from "../utils";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { createApiCredential, hashApiToken } from "~/lib/api-auth.server";
import { issueConnectorTokens } from "~/lib/oauth-server.server";
import * as sessions from "~/lib/session.server";
import * as passwordChangedNotice from "~/lib/password-changed-notice.server";
import { createUserSessionCookie, sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";

// Import loader and component from the route
import AccountSettings, { loader, action, meta } from "~/routes/account.settings";
import type { AccountSettingsLoaderData } from "~/lib/account-settings.server";

const JPEG_PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_PHOTO_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("Account Settings Route", () => {
  let testUserId: string;
  let testUserEmail: string;
  let testUsername: string;

  it("returns the account settings document title", () => {
    expect(meta({} as any)).toEqual([
      { title: "Account settings - Spoonjoy" },
      { name: "description", content: "Manage your Spoonjoy account settings." },
    ]);
  });

  beforeEach(async () => {
    await cleanupDatabase();
    testUserEmail = faker.internet.email();
    testUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
    const user = await createUser(db, testUserEmail, testUsername, "testPassword123");
    testUserId = user.id;
  });

  afterEach(async () => {
    // Cancel mounted component frames before asynchronous database teardown yields.
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("should redirect to login when user is not logged in", async () => {
      const request = new UndiciRequest("http://localhost:3000/account/settings");

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should return user data when logged in", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user).toBeDefined();
      expect(result.viewerId).toBe(testUserId);
      expect(result.user.id).toBe(testUserId);
      expect(result.user.email).toBe(testUserEmail.toLowerCase());
      expect(result.user.username).toBe(testUsername);
    });

    it("should return user OAuth accounts when logged in", async () => {
      // Create an OAuth account for the user
      await db.oAuth.create({
        data: {
          provider: "google",
          providerUserId: "google-123",
          providerUsername: "testuser@gmail.com",
          userId: testUserId,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user.oauthAccounts).toBeDefined();
      expect(result.user.oauthAccounts).toHaveLength(1);
      expect(result.user.oauthAccounts[0].provider).toBe("google");
      expect(result.user.oauthAccounts[0].providerUsername).toBe("testuser@gmail.com");
    });

    it("returns active API credentials and OAuth app connections", async () => {
      const personal = await createApiCredential(db, testUserId, "Kitchen CLI", {
        scopes: ["shopping_list:read", "shopping_list:write"],
      });
      const noDates = await createApiCredential(db, testUserId, "No dates CLI", {
        scopes: ["recipes:read"],
      });
      const lastUsedAt = new Date("2026-06-01T10:00:00.000Z");
      const expiresAt = new Date("2026-07-01T10:00:00.000Z");
      await db.apiCredential.update({
        where: { id: personal.credential.id },
        data: { lastUsedAt, expiresAt },
      });
      const revoked = await createApiCredential(db, testUserId, "Old script", {
        scopes: ["recipes:read"],
      });
      await db.apiCredential.update({
        where: { id: revoked.credential.id },
        data: { revokedAt: new Date() },
      });
      const client = await db.oAuthClient.create({
        data: {
          clientName: "Grocery\u202e\u0000 helper",
          redirectUris: JSON.stringify(["https://example.com/callback"]),
        },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          scope: "shopping_list:read shopping_list:write",
          resource: null,
          createdAt: new Date("2026-06-02T10:00:00.000Z"),
        },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          scope: "recipes:read",
          resource: null,
          createdAt: new Date("2026-06-01T10:00:00.000Z"),
        },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          scope: "cookbooks:read",
          resource: null,
          createdAt: new Date("2026-06-01T10:00:00.000Z"),
        },
      });
      await createApiCredential(db, testUserId, "Grocery helper (OAuth)", {
        scopes: ["shopping_list:read", "shopping_list:write"],
        oauthClientId: client.id,
        oauthResource: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: "missing-client-id",
          scope: " ",
          resource: "https://spoonjoy.app/mcp",
        },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: "no-access-client-id",
          scope: "recipes:read",
          resource: null,
        },
      });
      const unnamedClient = await db.oAuthClient.create({
        data: { clientName: null, redirectUris: "https://unnamed.example/callback" },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: unnamedClient.id,
          scope: "recipes:read",
          resource: null,
        },
      });
      await createApiCredential(db, testUserId, "Missing helper (OAuth)", {
        scopes: ["recipes:read"],
        oauthClientId: "missing-client-id",
        oauthResource: "https://spoonjoy.app/mcp",
        expiresAt: new Date(Date.now() + 60_000),
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];
      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        headers: { Cookie: cookieValue },
      });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user.apiCredentials).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: personal.credential.id,
          name: "Kitchen CLI",
          scopes: ["shopping_list:read", "shopping_list:write"],
          lastUsedAt: lastUsedAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        }),
        expect.objectContaining({
          id: noDates.credential.id,
          name: "No dates CLI",
          scopes: ["recipes:read"],
          lastUsedAt: null,
          expiresAt: null,
        }),
      ]));
      expect(result.user.oauthConnections).toHaveLength(2);
      expect(result.user.oauthConnections).toEqual(expect.arrayContaining([
        expect.objectContaining({
          clientId: client.id,
          clientName: "Grocery helper",
          issuer: "http://localhost:3000",
          scopes: ["cookbooks:read", "recipes:read", "shopping_list:read", "shopping_list:write"],
          createdAt: "2026-06-01T10:00:00.000Z",
          refreshTokenCount: 3,
          accessTokenCount: 1,
        }),
        expect.objectContaining({
          clientId: unnamedClient.id,
          clientName: null,
          issuer: "http://localhost:3000",
          scopes: ["recipes:read"],
        }),
      ]));
    });

    it("keeps identical OAuth connections separate by issuer", async () => {
      const client = await db.oAuthClient.create({
        data: {
          clientName: "Kitchen bridge",
          redirectUris: "https://client.example/callback",
          issuer: "http://localhost:3000",
        },
      });
      for (const issuer of ["http://localhost:3000", "https://other.example"]) {
        await db.oAuthRefreshToken.create({
          data: {
            tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
            userId: testUserId,
            clientId: client.id,
            issuer,
            scope: "recipes:read",
            resource: "https://spoonjoy.app/mcp",
          },
        });
        await createApiCredential(db, testUserId, `Kitchen bridge ${issuer}`, {
          scopes: ["recipes:read"],
          oauthClientId: client.id,
          oauthIssuer: issuer,
          oauthResource: "https://spoonjoy.app/mcp",
          expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        });
      }
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

      const result = await loader({
        request: new UndiciRequest("http://localhost:3000/account/settings", {
          headers: { Cookie: cookieValue },
        }),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user.oauthConnections).toHaveLength(2);
      expect(result.user.oauthConnections).toEqual(expect.arrayContaining([
        expect.objectContaining({ clientId: client.id, issuer: "http://localhost:3000", refreshTokenCount: 1, accessTokenCount: 1 }),
        expect.objectContaining({ clientId: client.id, issuer: "https://other.example", refreshTokenCount: 1, accessTokenCount: 1 }),
      ]));
    });

    it("should indicate if user has a password set", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user.hasPassword).toBe(true);
    });

    it("returns default-true notification preferences when no row exists", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.notifications.preferences).toEqual({
        notifySpoonOnMyRecipe: true,
        notifyForkOfMyRecipe: true,
        notifyCookbookSaveOfMine: true,
        notifyFellowChefOriginCook: true,
      });
    });

    it("returns persisted notification preferences when a row exists", async () => {
      await db.notificationPreference.create({
        data: {
          userId: testUserId,
          notifySpoonOnMyRecipe: false,
          notifyForkOfMyRecipe: true,
          notifyCookbookSaveOfMine: false,
          notifyFellowChefOriginCook: true,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.notifications.preferences).toEqual({
        notifySpoonOnMyRecipe: false,
        notifyForkOfMyRecipe: true,
        notifyCookbookSaveOfMine: false,
        notifyFellowChefOriginCook: true,
      });
    });

    it("should indicate if OAuth-only user has no password", async () => {
      // Create an OAuth-only user (no password)
      const oauthEmail = faker.internet.email();
      const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const oauthUser = await db.user.create({
        data: {
          email: oauthEmail.toLowerCase(),
          username: oauthUsername,
          hashedPassword: null,
          salt: null,
        },
      });

      await db.oAuth.create({
        data: {
          provider: "apple",
          providerUserId: "apple-456",
          providerUsername: "Apple User",
          userId: oauthUser.id,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", oauthUser.id);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.user.hasPassword).toBe(false);
    });
  });

  describe("a self-hosted server's admin", () => {
    const loadAs = async (env: Record<string, string> | null, alsoSent = "") => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const headers = new Headers({ Cookie: (await sessionStorage.commitSession(session)).split(";")[0] + alsoSent });
      return loader({ request: new UndiciRequest("http://localhost:3000/account/settings", { headers }), context: { cloudflare: { env } }, params: {} } as never);
    };

    it("is told so in the loader, which nobody is on spoonjoy.app", async () => {
      expect((await loadAs({ SPOONJOY_SELF_HOSTED: "true" })).serverAdmin).toBe(true);
      expect((await loadAs(null)).serverAdmin).toBe(false);
    });

    it("has no switch for usage reports to offer, and spoonjoy.app's loader says what this browser chose", async () => {
      expect((await loadAs({ SPOONJOY_SELF_HOSTED: "true" })).usageCountsOn).toBeNull();
      expect((await loadAs(null)).usageCountsOn).toBe(true);
      expect((await loadAs(null, "; sj_usage_counts=off")).usageCountsOn).toBe(false);
    });

    it("sees a link to the server's settings, which others don't", async () => {
      const mockData = (serverAdmin: boolean) => ({
        user: { id: testUserId, email: testUserEmail.toLowerCase(), username: testUsername, hasPassword: true, oauthAccounts: [], passkeys: [] },
        notifications: { pushSubscribed: false },
        serverAdmin,
      });
      const Stub = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: () => mockData(true) }]);
      render(<Stub initialEntries={["/account/settings"]} />);
      const section = await screen.findByTestId("server-settings-section");
      expect(within(section).getByRole("link", { name: "Server settings" })).toHaveAttribute("href", "/account/server");
      cleanup();
      const Plain = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: () => mockData(false) }]);
      render(<Plain initialEntries={["/account/settings"]} />);
      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.queryByTestId("server-settings-section")).not.toBeInTheDocument();
    });
  });

  it("ends with the switch for this browser's usage reports, which a self-hosted server leaves out", async () => {
    const page = (usageCountsOn: boolean | null) => createTestRoutesStub([{
      path: "/account/settings",
      Component: AccountSettings,
      loader: () => ({
        user: { id: testUserId, email: testUserEmail.toLowerCase(), username: testUsername, hasPassword: true, oauthAccounts: [], passkeys: [] },
        notifications: { pushSubscribed: false },
        usageCountsOn,
      }),
    }]);
    const On = page(true);
    render(<On initialEntries={["/account/settings"]} />);
    const reports = await screen.findByRole("switch", { name: "Send usage and error reports from this browser" });
    expect(reports).toBeChecked();
    expect(screen.getAllByRole("switch").at(-1)).toBe(reports);

    fireEvent.click(reports);
    expect(reports).not.toBeChecked();
    expect(document.cookie).toContain("sj_usage_counts=off");

    fireEvent.click(reports);
    expect(reports).toBeChecked();
    expect(document.cookie).not.toContain("sj_usage_counts");
    cleanup();

    const SelfHosted = page(null);
    render(<SelfHosted initialEntries={["/account/settings"]} />);
    await screen.findByRole("heading", { name: /account settings/i });
    expect(screen.queryByRole("switch", { name: /usage and error reports/ })).not.toBeInTheDocument();
  });

  it("keeps the page when it can't load again after the switch for usage reports is turned off", async () => {
    let loads = 0;
    const load = async () => {
      loads += 1;
      if (loads > 1) throw new TypeError("Failed to fetch");
      return {
        user: { id: testUserId, email: testUserEmail.toLowerCase(), username: testUsername, hasPassword: true, oauthAccounts: [], passkeys: [] },
        notifications: { pushSubscribed: false },
        usageCountsOn: true,
      };
    };
    const Stub = createTestRoutesStub([{
      path: "/account/settings",
      Component: AccountSettings,
      loader: ({ request }) => keepPageWhenReloadFails({ request, serverLoader: load }),
      ErrorBoundary: () => <p>Error page</p>,
    }]);
    render(<Stub initialEntries={["/account/settings"]} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Send usage and error reports from this browser" }));
    await waitFor(() => expect(loads).toBe(2));
    await act(async () => {});
    expect(screen.queryByText("Error page")).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Send usage and error reports from this browser" })).not.toBeChecked();
    document.cookie = "sj_usage_counts=; Max-Age=0; Path=/";
  });

  it("shows the cook's default for new recipes, offering public, household and only me", async () => {
    const mockData = () => ({
      user: { id: testUserId, email: testUserEmail.toLowerCase(), username: testUsername, hasPassword: true, oauthAccounts: [], passkeys: [] },
      notifications: { pushSubscribed: false },
      recipeVisibilityDefault: "private",
    });
    const Stub = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: mockData }]);
    render(<Stub initialEntries={["/account/settings"]} />);
    const section = await screen.findByTestId("recipe-visibility-section");
    expect(within(section).getByRole("radio", { name: /^Only me/ })).toBeChecked();
    expect(within(section).getByRole("radio", { name: /^Household/ })).toBeInTheDocument();
  });

  describe("component", () => {
    it("should render account settings page with heading", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      expect(await screen.findByRole("heading", { name: /account settings/i })).toBeInTheDocument();
    });

    it("links a phone to its households beside Log out", async () => {
      const settings = () => ({
        user: { id: testUserId, email: testUserEmail.toLowerCase(), username: testUsername, hasPassword: true, oauthAccounts: [], photoUrl: null, passkeys: [] },
        notifications: { pushSubscribed: false },
      });
      const settingsWithFlags = (flags: string[]) =>
        createTestRoutesStub([
          { id: "root", path: "/", loader: () => ({ flags }), children: [{ path: "account/settings", Component: AccountSettings, loader: settings }] },
        ]);

      const Page = settingsWithFlags([]);
      render(<Page initialEntries={["/account/settings"]} />);
      const households = await screen.findByRole("link", { name: "Households" });
      expect(households).toHaveAttribute("href", "/households");
      // Phone only, as Log out is here: the desktop top bar has its own Households.
      const logOut = screen.getByRole("button", { name: "Log out" });
      expect(households.closest(".lg\\:hidden")).not.toBeNull();
      expect(households.closest(".lg\\:hidden")).toBe(logOut.closest("form")?.parentElement?.closest(".lg\\:hidden") ?? null);
    });

    it("renders API credential and OAuth app revocation controls", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          photoUrl: null,
          passkeys: [],
          apiCredentials: [{
            id: "cred-1",
            name: "Kitchen CLI",
            tokenPrefix: "sj_abc123456",
            scopes: ["shopping_list:read", "shopping_list:write"],
            createdAt: "2026-06-01T00:00:00.000Z",
            lastUsedAt: null,
            expiresAt: null,
          }],
          oauthConnections: [{
            clientId: "client-1",
            clientName: "Grocery helper",
            issuer: "https://spoonjoy.app",
            resource: null,
            scopes: ["shopping_list:read"],
            createdAt: "2026-06-01T00:00:00.000Z",
            refreshTokenCount: 1,
            accessTokenCount: 1,
            connectionKeys: ["ocn_client_1"],
          }],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      const section = await screen.findByTestId("api-access-section");
      expect(section).toHaveTextContent("Kitchen CLI");
      expect(section).toHaveTextContent("Grocery helper");
      expect(section).toHaveTextContent("Issued by https://spoonjoy.app");
      expect(screen.getByRole("button", { name: /revoke kitchen cli/i })).toBeInTheDocument();
      expect(screen.getByRole("button", {
        name: "Disconnect Grocery helper from https://spoonjoy.app",
      })).toBeInTheDocument();
    });

    it("should render user info section", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      // User info section should show email and username
      expect(screen.getByTestId("user-info-section")).toBeInTheDocument();
      expect(screen.getByText(testUserEmail.toLowerCase())).toBeInTheDocument();
      expect(screen.getByText(testUsername)).toBeInTheDocument();
    });

    it("should render profile photo section", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByTestId("profile-photo-section")).toBeInTheDocument();
    });

    it("should render OAuth providers section", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByTestId("oauth-providers-section")).toBeInTheDocument();
    });

    it("should render password section", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByTestId("password-section")).toBeInTheDocument();
    });

    it("should display linked OAuth accounts", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [
            { provider: "google", providerUsername: "testuser@gmail.com" },
            { provider: "apple", providerUsername: "Apple User" },
          ],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      // Should show both linked accounts
      expect(screen.getByText(/google/i)).toBeInTheDocument();
      expect(screen.getByText("testuser@gmail.com")).toBeInTheDocument();
      expect(screen.getByText(/apple/i)).toBeInTheDocument();
      expect(screen.getByText("Apple User")).toBeInTheDocument();
    });

    it("should show option to link OAuth providers when not linked", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      // Should show buttons to link every supported OAuth provider
      expect(screen.getByRole("button", { name: /link google/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /link github/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /link apple/i })).toBeInTheDocument();
    });

    it("should show option to unlink OAuth provider when linked", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      // Should show unlink button for linked Google account
      expect(screen.getByRole("button", { name: /unlink google/i })).toBeInTheDocument();
    });

    it("should show password change option when user has password", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByRole("button", { name: /change password/i })).toBeInTheDocument();
    });

    it("should show option to set password when OAuth-only user has no password", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: false,
          oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByRole("button", { name: /set password/i })).toBeInTheDocument();
    });

    it("should show mixed link/unlink buttons when one provider is linked and one is not", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      // Google is linked - should show Unlink
      expect(screen.getByRole("button", { name: /unlink google/i })).toBeInTheDocument();
      // GitHub and Apple are not linked - should show Link
      expect(screen.getByRole("button", { name: /link github/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /link apple/i })).toBeInTheDocument();
    });

    it("should have accessible button labels for screen readers", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });

      // Verify aria-labels are set correctly
      const unlinkButton = screen.getByRole("button", { name: /unlink google/i });
      expect(unlinkButton).toHaveAttribute("aria-label", "Unlink Google");

      const linkButton = screen.getByRole("button", { name: /link apple/i });
      expect(linkButton).toHaveAttribute("aria-label", "Link Apple");
    });

    it("should render all sections with proper semantic headings", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });

      expect(screen.getByRole("heading", { name: /user information/i })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /profile photo/i })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /connected accounts/i })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: /password/i })).toBeInTheDocument();
    });

    it("should render edit button in user info section", async () => {
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByRole("button", { name: /edit/i })).toBeInTheDocument();
    });

    it("should show edit form when edit button is clicked", async () => {
      const user = userEvent.setup();
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      const editButton = screen.getByRole("button", { name: /edit/i });
      await user.click(editButton);

      // Edit form should now be visible with input fields
      expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
      expect(within(screen.getByTestId("user-info-section")).getByRole("button", { name: /save/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
    });

    it("should pre-fill edit form with current user data", async () => {
      const user = userEvent.setup();
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      const editButton = screen.getByRole("button", { name: /edit/i });
      await user.click(editButton);

      const emailInput = screen.getByLabelText(/email/i) as HTMLInputElement;
      const usernameInput = screen.getByLabelText(/username/i) as HTMLInputElement;

      expect(emailInput.value).toBe(testUserEmail.toLowerCase());
      expect(usernameInput.value).toBe(testUsername);
    });

    it("should hide edit form when cancel button is clicked", async () => {
      const user = userEvent.setup();
      const mockData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          passkeys: [],
        },
        notifications: { pushSubscribed: false },
      };

      const Stub = createTestRoutesStub([
        {
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      const editButton = screen.getByRole("button", { name: /edit/i });
      await user.click(editButton);

      // Cancel should return to view mode
      const cancelButton = screen.getByRole("button", { name: /cancel/i });
      await user.click(cancelButton);

      // Should be back to view mode - edit button visible again
      expect(screen.getByRole("button", { name: /edit/i })).toBeInTheDocument();
      expect(within(screen.getByTestId("user-info-section")).queryByRole("button", { name: /save/i })).not.toBeInTheDocument();
    });
  });

  describe("action - user info editing", () => {
    it("should successfully update email", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const newEmail = faker.internet.email();
      const formData = new FormData();
      formData.append("email", newEmail);
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");
      // Changing the email needs the current password.
      formData.append("currentPassword", "testPassword123");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(true);

      // Verify email was updated in database
      const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
      expect(updatedUser?.email).toBe(newEmail.toLowerCase());
    });

    it("should successfully update username", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const newUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const formData = new FormData();
      formData.append("email", testUserEmail);
      formData.append("username", newUsername);
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(true);

      // Verify username was updated in database
      const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
      expect(updatedUser?.username).toBe(newUsername);
    });

    it("should successfully update both email and username", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const newEmail = faker.internet.email();
      const newUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const formData = new FormData();
      formData.append("email", newEmail);
      formData.append("username", newUsername);
      formData.append("intent", "updateUserInfo");
      // Changing the email needs the current password.
      formData.append("currentPassword", "testPassword123");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(true);

      // Verify both fields were updated in database
      const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
      expect(updatedUser?.email).toBe(newEmail.toLowerCase());
      expect(updatedUser?.username).toBe(newUsername);
    });

    it("should return error when email is already taken", async () => {
      // Create another user with a different email
      const existingEmail = faker.internet.email();
      const existingUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      await createUser(db, existingEmail, existingUsername, "testPassword123");

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", existingEmail); // Try to use existing email
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");
      // Changing the email needs the current password.
      formData.append("currentPassword", "testPassword123");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("email_taken");
      expect(result.message).toContain("email");
    });

    it("should return error when username is already taken", async () => {
      // Create another user with a different username
      const existingEmail = faker.internet.email();
      const existingUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      await createUser(db, existingEmail, existingUsername, "testPassword123");

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", testUserEmail);
      formData.append("username", existingUsername); // Try to use existing username
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("username_taken");
      expect(result.message).toContain("username");
    });

    it("should perform case-insensitive email uniqueness check", async () => {
      // Create another user with email in different case
      const existingEmail = faker.internet.email().toUpperCase();
      const existingUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      await createUser(db, existingEmail, existingUsername, "testPassword123");

      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", existingEmail.toLowerCase()); // Same email, different case
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");
      // Changing the email needs the current password.
      formData.append("currentPassword", "testPassword123");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("email_taken");
    });

    it("should allow updating to same email (no change)", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", testUserEmail); // Same email
      formData.append("username", testUsername); // Same username
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(true);
    });

    it("should return error when email is empty", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", "");
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("validation_error");
      expect(result.fieldErrors?.email).toBeDefined();
    });

    it("should return error when username is empty", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", testUserEmail);
      formData.append("username", "");
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("validation_error");
      expect(result.fieldErrors?.username).toBeDefined();
    });

    it("should return error when email format is invalid", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("email", "not-a-valid-email");
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
      expect(result.error).toBe("validation_error");
      expect(result.fieldErrors?.email).toBeDefined();
    });

    it("should redirect to login when not authenticated", async () => {
      const formData = new FormData();
      formData.append("email", faker.internet.email());
      formData.append("username", faker.internet.username());
      formData.append("intent", "updateUserInfo");

      const headers = new Headers();
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      await expect(
        action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("should normalize email to lowercase", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const newEmail = "TEST.USER@EXAMPLE.COM";
      const formData = new FormData();
      formData.append("email", newEmail);
      formData.append("username", testUsername);
      formData.append("intent", "updateUserInfo");
      // Changing the email needs the current password.
      formData.append("currentPassword", "testPassword123");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(true);

      // Verify email was normalized to lowercase
      const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
      expect(updatedUser?.email).toBe(newEmail.toLowerCase());
    });

    it("should return success false for unknown intent", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const formData = new FormData();
      formData.append("intent", "unknownIntent");

      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");

      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });

      const result = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.success).toBe(false);
    });
  });

  describe("action - API and app access", () => {
    async function authenticatedPost(formData: FormData) {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];
      const headers = new Headers();
      headers.set("Cookie", cookieValue);
      headers.set("Content-Type", "application/x-www-form-urlencoded");
      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(formData as any).toString(),
      });
      return action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);
    }

    it("revokes an active API credential owned by the signed-in chef", async () => {
      const created = await createApiCredential(db, testUserId, "Script token", {
        scopes: ["shopping_list:read"],
      });
      const formData = new FormData();
      formData.append("intent", "revokeApiCredential");
      formData.append("credentialId", created.credential.id);

      const result = await authenticatedPost(formData);

      expect(result).toMatchObject({ success: true });
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: created.credential.id } }))
        .resolves.toMatchObject({ revokedAt: expect.any(Date) });
    });

    it("makes a read-only token for moving the kitchen, for a week, and answers its secret once", async () => {
      const formData = new FormData();
      formData.append("intent", "createApiToken");
      formData.append("purpose", "move");
      const before = Date.now();

      const answer = (await authenticatedPost(formData)) as unknown as { data: { token: { secret: string }; credential: NonNullable<AccountSettingsLoaderData["user"]["apiCredentials"]>[number] }; init: ResponseInit };
      const result = answer.data;

      expect(new Headers(answer.init.headers).get("Cache-Control")).toBe("private, no-store");
      expect(result).toMatchObject({
        success: true,
        intent: "createApiToken",
        message: "Moving my kitchen is ready. Copy it now: Spoonjoy won't show it again.",
        token: { name: "Moving my kitchen", secret: expect.stringMatching(/^sj_/) },
        viewerId: testUserId,
      });
      const stored = await db.apiCredential.findFirstOrThrow({ where: { userId: testUserId } });
      expect(stored).toMatchObject({ name: "Moving my kitchen", scopes: "account:read kitchen:read", revokedAt: null });
      expect(result.credential).toEqual({
        id: stored.id, name: stored.name, tokenPrefix: stored.tokenPrefix,
        scopes: stored.scopes.split(" "), createdAt: stored.createdAt.toISOString(),
        lastUsedAt: null, expiresAt: stored.expiresAt!.toISOString(),
      });
      expect(stored.tokenHash).toBe(await hashApiToken(result.token.secret));
      const days = (stored.expiresAt!.getTime() - before) / 86_400_000;
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThan(7.01);
    });

    it("makes a program token that reads the kitchen and changes only the shopping list, for 90 days, named as the cook asks", async () => {
      const formData = new FormData();
      formData.append("intent", "createApiToken");
      formData.append("purpose", "program");
      formData.append("name", `  ${"Kitchen display ".repeat(10)}  `);

      const result = ((await authenticatedPost(formData)) as unknown as { data: { token: { secret: string } } }).data;

      const name = "Kitchen display ".repeat(10).trim().slice(0, 100);
      expect(result).toMatchObject({ success: true, token: { name } });
      const stored = await db.apiCredential.findFirstOrThrow({ where: { userId: testUserId } });
      expect(stored.name).toBe(name);
      expect(stored.scopes.split(" ").sort()).toEqual(
        ["account:read", "cookbooks:read", "public:read", "recipes:read", "shopping_list:read", "shopping_list:write"],
      );
      const days = (stored.expiresAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(89.99);
      expect(days).toBeLessThan(90.01);
    });

    it("leaves one token that works, the one it shows, when the same form is sent again after a lost answer", async () => {
      const make = async (token: string, fields: Record<string, string> = {}) => {
        const formData = new FormData();
        for (const [name, value] of Object.entries({ intent: "createApiToken", token, ...fields })) formData.append(name, value);
        return ((await authenticatedPost(formData)) as unknown as { data: { token: { id: string; secret: string } } }).data.token;
      };
      await make("form-opened-once");
      // They changed the name and the kind before sending again: the token is what they asked for last.
      const shown = await make("form-opened-once", { name: "Kitchen display", purpose: "program" });

      const [stored, ...others] = await db.apiCredential.findMany({ where: { userId: testUserId } });
      expect(others).toEqual([]);
      expect(stored).toMatchObject({
        id: shown.id,
        name: "Kitchen display",
        scopes: expect.stringContaining("shopping_list:write"),
        tokenHash: await hashApiToken(shown.secret),
        tokenPrefix: shown.secret.slice(0, 12),
        revokedAt: null,
      });
      expect((stored!.expiresAt!.getTime() - Date.now()) / 86_400_000).toBeGreaterThan(89);

      await make("form-opened-again");
      await expect(db.apiCredential.count({ where: { userId: testUserId } })).resolves.toBe(2);
    });

    it("makes the narrowest token, for moving the kitchen, for a purpose it doesn't know", async () => {
      const formData = new FormData();
      formData.append("intent", "createApiToken");
      formData.append("purpose", "everything");

      await authenticatedPost(formData);

      const stored = await db.apiCredential.findFirstOrThrow({ where: { userId: testUserId } });
      expect(stored).toMatchObject({ name: "Moving my kitchen", scopes: "account:read kitchen:read" });
    });

    it("makes no token when the cook signs out everywhere while it is being made", async () => {
      // Signed out everywhere after the page checked the session but before the insert: the
      // insert is fenced on the session's version, so it writes nothing and says why.
      const insert = db.$executeRawUnsafe.bind(db);
      const spy = vi.spyOn(db, "$executeRawUnsafe").mockImplementationOnce(async (sql: string, ...values: unknown[]) => {
        await db.user.update({ where: { id: testUserId }, data: { sessionVersion: { increment: 1 } } });
        return insert(sql, ...values);
      });
      const formData = new FormData();
      formData.append("intent", "createApiToken");

      const answer = await authenticatedPost(formData);

      spy.mockRestore();
      expect(answer).toMatchObject({
        success: false,
        intent: "createApiToken",
        error: "signed_out",
        message: "Your session was signed out. Sign in again to create a token.",
      });
      await expect(db.apiCredential.count({ where: { userId: testUserId } })).resolves.toBe(0);
    });

    it("lets an unexpected failure making a token reach the error page", async () => {
      const spy = vi.spyOn(db, "$executeRawUnsafe").mockRejectedValueOnce(new Error("disk on fire"));
      const formData = new FormData();
      formData.append("intent", "createApiToken");

      await expect(authenticatedPost(formData)).rejects.toThrow("disk on fire");
      spy.mockRestore();
    });

    it("rejects missing, unknown, or already revoked API credential revocations", async () => {
      const created = await createApiCredential(db, testUserId, "Already revoked script", {
        scopes: ["recipes:read"],
      });
      await db.apiCredential.update({
        where: { id: created.credential.id },
        data: { revokedAt: new Date() },
      });
      const missingForm = new FormData();
      missingForm.append("intent", "revokeApiCredential");
      const unknownForm = new FormData();
      unknownForm.append("intent", "revokeApiCredential");
      unknownForm.append("credentialId", "cred_missing");
      const revokedForm = new FormData();
      revokedForm.append("intent", "revokeApiCredential");
      revokedForm.append("credentialId", created.credential.id);

      await expect(authenticatedPost(missingForm)).resolves.toMatchObject({
        success: false,
        error: "credential_not_found",
        message: "API credential not found",
      });
      await expect(authenticatedPost(unknownForm)).resolves.toMatchObject({
        success: false,
        error: "credential_not_found",
        message: "API credential not found or already revoked",
      });
      await expect(authenticatedPost(revokedForm)).resolves.toMatchObject({
        success: false,
        error: "credential_not_found",
        message: "API credential not found or already revoked",
      });
    });

    it("disconnects an OAuth app by revoking refresh and live access credentials", async () => {
      const issuer = "http://localhost:3000";
      const otherIssuer = "https://other.example";
      const client = await db.oAuthClient.create({
        data: {
          clientName: "Grocery helper",
          redirectUris: JSON.stringify(["https://example.com/callback"]),
          issuer,
        },
      });
      const originalRefresh = await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          issuer,
          scope: "shopping_list:read",
          resource: null,
        },
      });
      await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          issuer: otherIssuer,
          scope: "shopping_list:read",
          resource: null,
        },
      });
      const access = await createApiCredential(db, testUserId, "Grocery helper (OAuth)", {
        scopes: ["shopping_list:read"],
        oauthClientId: client.id,
        oauthIssuer: issuer,
        oauthResource: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const otherAccess = await createApiCredential(db, testUserId, "Grocery helper other issuer", {
        scopes: ["shopping_list:read"],
        oauthClientId: client.id,
        oauthIssuer: otherIssuer,
        oauthResource: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const formData = new FormData();
      formData.append("intent", "disconnectOAuthClient");
      formData.append("clientId", client.id);
      formData.append("issuer", issuer);
      formData.append("resource", "");
      formData.append("connectionKey", originalRefresh.id);

      const accessRevoke = vi.spyOn(db.apiCredential, "updateMany")
        .mockRejectedValueOnce(new Error("access revoke failed"));
      await expect(authenticatedPost(formData)).rejects.toThrow("access revoke failed");
      const revokedRefresh = await db.oAuthRefreshToken.findFirstOrThrow({ where: { clientId: client.id, issuer } });
      expect(revokedRefresh.revokedAt).toBeInstanceOf(Date);
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: access.credential.id } }))
        .resolves.toMatchObject({ revokedAt: null });
      const laterConnectionKey = `ocn_${faker.string.alphanumeric(16)}`;
      const laterRefresh = await db.oAuthRefreshToken.create({
        data: {
          tokenHash: `refresh-${faker.string.alphanumeric(12)}`,
          userId: testUserId,
          clientId: client.id,
          issuer,
          scope: "shopping_list:read",
          resource: null,
          connectionKey: laterConnectionKey,
        },
      });
      const laterAccess = await createApiCredential(db, testUserId, "Grocery helper reconnect", {
        scopes: ["shopping_list:read"],
        oauthClientId: client.id,
        oauthIssuer: issuer,
        oauthResource: null,
        oauthConnectionKey: laterConnectionKey,
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      const sameSecond = new Date(Math.floor(revokedRefresh.revokedAt!.getTime() / 1_000) * 1_000);
      await db.apiCredential.update({
        where: { id: laterAccess.credential.id },
        data: { createdAt: sameSecond },
      });
      accessRevoke.mockRestore();

      const result = await authenticatedPost(formData);

      expect(result).toMatchObject({ success: true });
      await expect(authenticatedPost(formData)).resolves.toMatchObject({ success: true });
      await expect(db.oAuthRefreshToken.findFirstOrThrow({ where: { clientId: client.id, issuer } }))
        .resolves.toMatchObject({ revokedAt: expect.any(Date) });
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: access.credential.id } }))
        .resolves.toMatchObject({ revokedAt: expect.any(Date) });
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: laterAccess.credential.id } }))
        .resolves.toMatchObject({ revokedAt: null });
      await expect(db.oAuthRefreshToken.findUniqueOrThrow({ where: { id: laterRefresh.id } }))
        .resolves.toMatchObject({ revokedAt: null });
      await expect(db.oAuthRefreshToken.findFirstOrThrow({ where: { clientId: client.id, issuer: otherIssuer } }))
        .resolves.toMatchObject({ revokedAt: null });
      await expect(db.apiCredential.findUniqueOrThrow({ where: { id: otherAccess.credential.id } }))
        .resolves.toMatchObject({ revokedAt: null });
    });

    it("persists web-form disconnects on only the selected durable OAuth grant", async () => {
      const issuer = "http://localhost:3000";
      const client = await db.oAuthClient.create({
        data: { clientName: "Durable web connector", redirectUris: "https://example.com/callback", issuer },
      });
      await issueConnectorTokens(db, {
        sessionVersion: 0,
        userId: testUserId,
        clientId: client.id,
        issuer,
        scope: "kitchen:read",
        resource: null,
      });
      await issueConnectorTokens(db, {
        sessionVersion: 0,
        userId: testUserId,
        clientId: client.id,
        issuer,
        scope: "account:read",
        resource: null,
      });
      const selected = await db.oAuthRefreshToken.findFirstOrThrow({
        where: { userId: testUserId, clientId: client.id, scope: "kitchen:read" },
      });
      const unrelated = await db.oAuthRefreshToken.findFirstOrThrow({
        where: { userId: testUserId, clientId: client.id, scope: "account:read" },
      });
      const formData = new FormData();
      formData.append("intent", "disconnectOAuthClient");
      formData.append("clientId", client.id);
      formData.append("issuer", issuer);
      formData.append("resource", "");
      formData.append("connectionKey", selected.connectionKey!);

      await expect(authenticatedPost(formData)).resolves.toMatchObject({ success: true });

      await expect(db.oAuthGrant.findUniqueOrThrow({ where: { id: selected.grantId! } }))
        .resolves.toMatchObject({ status: "revoked", statusReason: "disconnect" });
      await expect(db.oAuthGrant.findUniqueOrThrow({ where: { id: unrelated.grantId! } }))
        .resolves.toMatchObject({ status: "active", statusReason: null });
      await expect(db.oAuthRefreshToken.findUniqueOrThrow({ where: { id: unrelated.id } }))
        .resolves.toMatchObject({ revokedAt: null });
    });

    it("partitions and disconnects OAuth groups larger than one safe query batch", async () => {
      const issuer = "http://localhost:3000";
      const client = await db.oAuthClient.create({
        data: {
          clientName: "Many grants",
          redirectUris: JSON.stringify(["https://example.com/callback"]),
          issuer,
        },
      });
      await db.oAuthRefreshToken.createMany({
        data: Array.from({ length: 101 }, (_, index) => ({
          tokenHash: `refresh-batch-${index}-${faker.string.alphanumeric(8)}`,
          userId: testUserId,
          clientId: client.id,
          issuer,
          scope: "shopping_list:read",
          resource: null,
          connectionKey: `ocn_batch_${String(index).padStart(3, "0")}`,
        })),
      });
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];
      const loaded = await loader({
        request: new UndiciRequest("http://localhost:3000/account/settings", { headers: { Cookie: cookieValue } }),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);
      const batches = loaded.user.oauthConnections!.filter((connection) => connection.clientId === client.id);

      expect(batches.map((batch) => batch.connectionKeys.length)).toEqual([32, 32, 32, 5]);
      for (const batch of batches) {
        const formData = new FormData();
        formData.append("intent", "disconnectOAuthClient");
        formData.append("clientId", batch.clientId);
        formData.append("issuer", batch.issuer);
        formData.append("resource", batch.resource ?? "");
        for (const connectionKey of batch.connectionKeys) formData.append("connectionKey", connectionKey);
        await expect(authenticatedPost(formData)).resolves.toMatchObject({ success: true });
      }
      await expect(db.oAuthRefreshToken.count({ where: { userId: testUserId, clientId: client.id, revokedAt: null } }))
        .resolves.toBe(0);
    });

    it("rejects missing or unknown OAuth app disconnects", async () => {
      const missingForm = new FormData();
      missingForm.append("intent", "disconnectOAuthClient");
      const unknownForm = new FormData();
      unknownForm.append("intent", "disconnectOAuthClient");
      unknownForm.append("clientId", "client_missing");
      unknownForm.append("issuer", "http://localhost:3000");
      unknownForm.append("resource", "");
      unknownForm.append("connectionKey", "ocn_missing");
      const malformedForm = new FormData();
      malformedForm.append("intent", "disconnectOAuthClient");
      malformedForm.append("clientId", "client_missing");
      malformedForm.append("issuer", "http://localhost:3000");
      malformedForm.append("connectionKey", "not a key");
      const oversizedForm = new FormData();
      oversizedForm.append("intent", "disconnectOAuthClient");
      oversizedForm.append("clientId", "client_missing");
      oversizedForm.append("issuer", "http://localhost:3000");
      for (let index = 0; index < 33; index += 1) oversizedForm.append("connectionKey", `ocn_${index}`);

      await expect(authenticatedPost(missingForm)).resolves.toMatchObject({
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found",
      });
      await expect(authenticatedPost(unknownForm)).resolves.toMatchObject({
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found or already disconnected",
      });
      await expect(authenticatedPost(malformedForm)).resolves.toMatchObject({
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found",
      });
      await expect(authenticatedPost(oversizedForm)).resolves.toMatchObject({
        success: false,
        error: "oauth_connection_not_found",
        message: "OAuth connection not found",
      });
    });
  });

  describe("component - API and app access", () => {
    async function renderWithFailedTokenReload({ pageRead = true, before = async () => {} } = {}) {
      // The root loads once until the token shows: in an outage, loading it again would show the error page too.
      const rootLoader = vi.fn<() => null>(() => { throw new ErrorResponse(500, "Internal Server Error", null); }).mockReturnValueOnce(null);
      let cookie = (await createUserSessionCookie(testUserId)).split(";")[0]!;
      const pageLoader = vi.fn(() => loader({
        request: new UndiciRequest("http://localhost:3000/account/settings", { headers: { Cookie: cookie } }),
        context: { cloudflare: { env: null } }, params: {},
      } as never));
      const router = createMemoryRouter([{
        path: "/", Component: Outlet, loader: rootLoader, shouldRevalidate, hydrateFallbackElement: <p>Loading</p>, errorElement: <p>Error page</p>,
        children: [{
          path: "account/settings", Component: AccountSettings,
          loader: ({ request }) => ("clientLoader" in accountRoute
            ? (accountRoute.clientLoader as (args: unknown) => unknown)({ request, serverLoader: pageLoader })
            : pageLoader()),
          action: ({ request }) => accountRoute.clientAction({
            request,
            serverAction: async () => {
              const fields = new URLSearchParams(await request.formData() as never);
              const result = await action({
                request: new UndiciRequest("http://localhost:3000/account/settings", {
                  method: "POST", headers: { Cookie: cookie }, body: fields,
                }),
                context: { cloudflare: { env: null } }, params: {},
              } as never);
              if ("data" in result) {
                const setCookie = new Headers(result.init?.headers).get("Set-Cookie");
                if (setCookie) cookie = setCookie.split(";")[0]!;
                return pageRead ? result.data : { ...result.data, page: undefined };
              }
              return result;
            },
          } as never),
        }],
      }], { initialEntries: ["/account/settings"] });
      const user = userEvent.setup();
      render(<><RouterProvider router={router} /><Toaster /></>);
      await screen.findByTestId("make-api-token");
      // Inside act(), as the Toaster may settle meanwhile.
      await act(before);
      pageLoader.mockRejectedValueOnce(new ErrorResponse(500, "Internal Server Error", null));
      await user.click(within(screen.getByTestId("make-api-token")).getByRole("button", { name: "Make token" }));
      await waitFor(() => expect(pageLoader).toHaveBeenCalledTimes(2));
      expect(await screen.findByText(/^sj_/, { selector: "code" })).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: "Copy token" })).toBeInTheDocument();
      expect(rootLoader).toHaveBeenCalledTimes(1);
      rootLoader.mockReturnValue(null);
      return { user, pageLoader };
    }

    it("doesn't list a token revoked since the page loaded, on the page kept with a new one", async () => {
      const older = await db.apiCredential.create({
        data: { userId: testUserId, name: "Older program", tokenHash: "older-hash", tokenPrefix: "sj_older", scopes: "kitchen:read" },
      });
      await renderWithFailedTokenReload({
        before: async () => {
          expect(screen.getByRole("button", { name: "Revoke Older program" })).toBeInTheDocument();
          await db.apiCredential.update({ where: { id: older.id }, data: { revokedAt: new Date() } });
        },
      });
      expect(await screen.findByRole("button", { name: "Revoke Moving my kitchen" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Revoke Older program" })).not.toBeInTheDocument();
    });

    it.each([true, false])("keeps a new token after a failed reload, above the ones there were, and removes it when revoked (page read with the answer: %s)", async (pageRead) => {
      await db.apiCredential.create({
        data: { userId: testUserId, name: "Older program", tokenHash: "older-hash", tokenPrefix: "sj_older", scopes: "kitchen:read", createdAt: new Date("2026-01-01T00:00:00Z") },
      });
      const { user } = await renderWithFailedTokenReload({ pageRead });
      await waitFor(() => expect(screen.getAllByRole("button", { name: /^Revoke (Moving my kitchen|Older program)$/ }).map((button) => button.getAttribute("aria-label")))
        .toEqual(["Revoke Moving my kitchen", "Revoke Older program"]));
      await waitFor(() => expect(screen.queryAllByText(PAGE_MAY_BE_OLD_MESSAGE).length > 0).toBe(!pageRead));
      await user.click(screen.getByRole("button", { name: "Revoke Moving my kitchen" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Copy token" })).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: "Revoke Older program" })).toBeInTheDocument();
    });

    it("removes a token shown after a failed reload when signing out everywhere", async () => {
      const { user } = await renderWithFailedTokenReload();
      await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
      await user.click(screen.getByRole("button", { name: "Confirm sign out everywhere" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Copy token" })).not.toBeInTheDocument());
      expect(await screen.findByText("No active bearer credentials.")).toBeInTheDocument();
    });

    it("still shows an ordinary save's failed reload after making a token", async () => {
      const { user, pageLoader } = await renderWithFailedTokenReload();
      pageLoader.mockRejectedValueOnce(new ErrorResponse(500, "Internal Server Error", null));
      await user.click(await screen.findByRole("button", { name: "Revoke Moving my kitchen" }));
      expect(await screen.findByText("Error page")).toBeInTheDocument();
    });

    const MOVE_TOKEN = {
      id: "cred_move",
      name: "Moving my kitchen",
      tokenPrefix: "sj_secret_on",
      scopes: ["account:read", "kitchen:read"],
      createdAt: "2026-06-01T00:00:00.000Z",
      lastUsedAt: null,
      expiresAt: "2026-06-08T00:00:00.000Z",
    };

    // The page as the real action leaves it: making a token adds it to the list, revoking takes it off.
    function tokenPage(answer: () => unknown, options: { hydrated?: unknown } = {}) {
      const submitted: FormData[] = [];
      const credentials: (typeof MOVE_TOKEN)[] = options.hydrated ? [MOVE_TOKEN] : [];
      const loaderData = () => ({
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          photoUrl: null,
          passkeys: [],
          apiCredentials: [...credentials],
        },
        notifications: { pushSubscribed: false },
      });
      const Stub = createTestRoutesStub([
        {
          id: "account-settings",
          path: "/account/settings",
          Component: AccountSettings,
          loader: ({ request }: { request: Request }) => accountRoute.clientLoader({ request, serverLoader: async () => loaderData() } as never),
          action: ({ request }: { request: Request }) => accountRoute.clientAction({
            request,
            serverAction: async () => {
              const form = await request.formData();
              submitted.push(form);
              if (form.get("intent") === "revokeApiCredential") {
                credentials.splice(0, credentials.length);
                return { success: true, message: "API credential revoked" };
              }
              const result = answer() as { token?: unknown } | null;
              if (result?.token) credentials.push(MOVE_TOKEN);
              return result;
            },
          } as never),
        },
      ]);
      render(
        <Stub
          initialEntries={["/account/settings"]}
          hydrationData={options.hydrated
            ? { loaderData: { "account-settings": loaderData() }, actionData: { "account-settings": options.hydrated } }
            : undefined}
        />,
      );
      return submitted;
    }

    const MADE = {
      success: true,
      intent: "createApiToken",
      message: "Moving my kitchen is ready. Copy it now: Spoonjoy won't show it again.",
      token: { id: "cred_move", name: "Moving my kitchen", secret: "sj_secret_once" },
      credential: MOVE_TOKEN,
    };

    it("makes a moving token by default, shows its secret once with a way to copy it, and empties the form", async () => {
      const user = userEvent.setup();
      const submitted = tokenPage(() => MADE);
      const form = await screen.findByTestId("make-api-token");
      expect(within(form).getByRole("radio", { name: /Moving my kitchen to another Spoonjoy/ })).toBeChecked();
      await user.type(within(form).getByRole("textbox", { name: /Name/ }), "Moving my kitchen");

      await user.click(within(form).getByRole("button", { name: "Make token" }));

      expect(await screen.findByText("Moving my kitchen is ready")).toBeInTheDocument();
      expect(screen.getByText("Copy it now: Spoonjoy won't show it again.")).toBeInTheDocument();
      expect(screen.getByText("sj_secret_once")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy token" })).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: "Revoke Moving my kitchen" })).toBeInTheDocument();
      expect(within(screen.getByTestId("make-api-token")).getByRole("textbox", { name: /Name/ })).toHaveValue("");
      // The answer shows by the form, not again in the page's banner.
      expect(screen.queryByText("Moving my kitchen is ready. Copy it now: Spoonjoy won't show it again.")).not.toBeInTheDocument();
      expect(submitted).toHaveLength(1);
      expect(submitted[0].get("intent")).toBe("createApiToken");
      expect(submitted[0].get("purpose")).toBe("move");
      expect(within(form).getByRole("button", { name: "Make token" })).toHaveAttribute("data-ax-action", "create-api-token");
    });

    it("takes a new token's secret off the screen once the token is revoked", async () => {
      const user = userEvent.setup();
      tokenPage(() => MADE);
      await user.click(within(await screen.findByTestId("make-api-token")).getByRole("button", { name: "Make token" }));
      expect(await screen.findByText("sj_secret_once")).toBeInTheDocument();

      await user.click(await screen.findByRole("button", { name: "Revoke Moving my kitchen" }));

      expect(await screen.findByText("No active bearer credentials.")).toBeInTheDocument();
      expect(screen.queryByText("sj_secret_once")).not.toBeInTheDocument();
      expect(screen.queryByText("Moving my kitchen is ready")).not.toBeInTheDocument();
    });

    it("keeps a new token's secret on the screen when making another gets no answer", async () => {
      const user = userEvent.setup();
      const submitted = tokenPage(() => (submitted.length === 1 ? MADE : null) as never);
      await user.click(within(await screen.findByTestId("make-api-token")).getByRole("button", { name: "Make token" }));
      expect(await screen.findByText("sj_secret_once")).toBeInTheDocument();
      await user.type(within(screen.getByTestId("make-api-token")).getByRole("textbox", { name: /Name/ }), "Second");

      await user.click(within(screen.getByTestId("make-api-token")).getByRole("button", { name: "Make token" }));

      await waitFor(() => expect(submitted).toHaveLength(2));
      expect(screen.getByText("sj_secret_once")).toBeInTheDocument();
      expect(within(screen.getByTestId("make-api-token")).getByRole("textbox", { name: /Name/ })).toHaveValue("Second");
    });

    it("shows the secret of a token made without JavaScript, from the page's own answer", async () => {
      tokenPage(() => MADE, { hydrated: { ...MADE } });

      expect(await screen.findByText("sj_secret_once")).toBeInTheDocument();
      expect(screen.getByText("Moving my kitchen is ready")).toBeInTheDocument();
    });

    it("sends a program token's name, and says why when no token was made, with a way to sign in again", async () => {
      const user = userEvent.setup();
      const submitted = tokenPage(() => ({
        success: false,
        intent: "createApiToken",
        error: "signed_out",
        message: "Your session was signed out. Sign in again to create a token.",
      }));
      const form = await screen.findByTestId("make-api-token");

      await user.click(within(form).getByRole("radio", { name: /A program or agent using my kitchen/ }));
      await user.type(within(form).getByRole("textbox", { name: /Name/ }), "Kitchen display");
      await user.click(within(form).getByRole("button", { name: "Make token" }));

      expect(await screen.findByText("No token made")).toBeInTheDocument();
      expect(screen.getByText("Your session was signed out. Sign in again to create a token.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login?redirectTo=%2Faccount%2Fsettings");
      expect(submitted[0].get("purpose")).toBe("program");
      expect(submitted[0].get("name")).toBe("Kitchen display");
    });

    it("says why no token was made when the database was busy, with no sign-in link", async () => {
      const user = userEvent.setup();
      tokenPage(() => ({ success: false, error: "d1_unavailable", message: "Spoonjoy's database is busy. Try again in a moment." }));

      await user.click(within(await screen.findByTestId("make-api-token")).getByRole("button", { name: "Make token" }));

      expect(await screen.findByText("No token made")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Sign in again" })).not.toBeInTheDocument();
    });

    it("renders bearer credentials and OAuth app connections with fallback labels", async () => {
      const mockData: AccountSettingsLoaderData = {
        user: {
          id: testUserId,
          email: testUserEmail.toLowerCase(),
          username: testUsername,
          hasPassword: true,
          oauthAccounts: [],
          photoUrl: null,
          passkeys: [],
          apiCredentials: [
            {
              id: "cred_empty",
              name: "Empty scope token",
              tokenPrefix: "sj_empty",
              scopes: [],
              createdAt: "2026-06-01T00:00:00.000Z",
              lastUsedAt: "2026-06-02T00:00:00.000Z",
              expiresAt: "2026-07-01T00:00:00.000Z",
            },
          ],
          oauthConnections: [
            {
              clientId: "client_fallback",
              clientName: null,
              issuer: "https://spoonjoy.app",
              resource: null,
              scopes: [],
              createdAt: "2026-06-03T00:00:00.000Z",
              refreshTokenCount: 1,
              accessTokenCount: 1,
              connectionKeys: ["ocn_fallback"],
            },
            {
              clientId: "client_plural",
              clientName: "Plural app",
              issuer: "https://spoonjoy.app",
              resource: "https://spoonjoy.app/mcp",
              scopes: ["kitchen:read"],
              createdAt: "2026-06-04T00:00:00.000Z",
              refreshTokenCount: 2,
              accessTokenCount: 3,
              connectionKeys: ["ocn_plural_a", "ocn_plural_b"],
            },
          ],
        },
        notifications: {
          pushSubscribed: false,
          preferences: {
            notifySpoonOnMyRecipe: true,
            notifyForkOfMyRecipe: true,
            notifyCookbookSaveOfMine: true,
            notifyFellowChefOriginCook: true,
          },
        },
      };
      const Stub = createTestRoutesStub([
        {
          id: "account-settings",
          path: "/account/settings",
          Component: AccountSettings,
          loader: () => mockData,
        },
      ]);

      render(<Stub initialEntries={["/account/settings"]} />);

      await screen.findByRole("heading", { name: /account settings/i });
      expect(screen.getByText("Empty scope token")).toBeInTheDocument();
      expect(screen.getByText(/sj_empty\.\.\. · No scopes/)).toBeInTheDocument();
      expect(screen.getByText(/Last used Jun 2, 2026/)).toBeInTheDocument();
      expect(screen.getByText(/Expires Jul 1, 2026/)).toBeInTheDocument();
      expect(screen.getByText("client_fallback")).toBeInTheDocument();
      expect(screen.getByText(/REST API · No scopes/)).toBeInTheDocument();
      expect(screen.getByText(/1 refresh token · 1 live access token/)).toBeInTheDocument();
      expect(screen.getByText("Plural app")).toBeInTheDocument();
      expect(screen.getByText(/https:\/\/spoonjoy\.app\/mcp · kitchen:read/)).toBeInTheDocument();
      expect(screen.getByText(/2 refresh tokens · 3 live access tokens/)).toBeInTheDocument();
    });
  });

  describe("profile photo", () => {
    // Default avatar URL - chef RJ from spoonjoy v1
    const DEFAULT_AVATAR_URL = "/images/chef-rj.png";

    describe("loader - photo data", () => {
      it("should return user photoUrl when user has a custom photo", async () => {
        const customPhotoUrl = "https://example.com/custom-photo.jpg";
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: customPhotoUrl },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

        const result = await loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.user.photoUrl).toBe(customPhotoUrl);
      });

      it("should return null photoUrl when user has no custom photo", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

        const result = await loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.user.photoUrl).toBeNull();
      });
    });

    describe("component - default avatar display", () => {
      beforeEach(() => {
        // Image transport is unavailable in happy-dom; exercise the real loaded
        // Avatar using the browser's cached-image boundary.
        vi.spyOn(window, "Image").mockImplementation(function () {
          const image = document.createElement("img");
          Object.defineProperty(image, "complete", { value: true });
          Object.defineProperty(image, "naturalWidth", { value: 64 });
          return image;
        });
      });
      afterEach(() => vi.restoreAllMocks());

      it("should display default avatar (chef RJ) when user has no photo", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const profilePhotoSection = screen.getByTestId("profile-photo-section");

        // Should display the Avatar component with default chef RJ image
        const avatarImg = profilePhotoSection.querySelector("img");
        expect(avatarImg).toBeInTheDocument();
        expect(avatarImg).toHaveAttribute("src", DEFAULT_AVATAR_URL);
        expect(screen.getByRole("img", { name: "Profile photo" })).toContainElement(avatarImg);
      });

      it("should display user's custom photo when they have one", async () => {
        const customPhotoUrl = "https://example.com/my-photo.jpg";
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: customPhotoUrl,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const profilePhotoSection = screen.getByTestId("profile-photo-section");

        // Should display the custom photo
        const avatarImg = profilePhotoSection.querySelector("img");
        expect(avatarImg).toBeInTheDocument();
        expect(avatarImg).toHaveAttribute("src", customPhotoUrl);
      });

      it("should use Avatar component from UI library for displaying photo", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const profilePhotoSection = screen.getByTestId("profile-photo-section");

        const avatar = within(profilePhotoSection).getByRole("img", { name: "Profile photo" });
        expect(avatar).toBeInTheDocument();
      });
    });

    describe("component - photo upload UI", () => {
      it("should display upload button in profile photo section", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.getByRole("button", { name: /upload photo/i })).toBeInTheDocument();
      });

      it("should display change photo button when user already has a photo", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: "https://example.com/existing-photo.jpg",
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.getByRole("button", { name: /change photo/i })).toBeInTheDocument();
      });

      it("should display remove photo button when user has a custom photo", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: "https://example.com/existing-photo.jpg",
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.getByRole("button", { name: /remove photo/i })).toBeInTheDocument();
      });

      it("should not display remove photo button when user has default avatar", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.queryByRole("button", { name: /remove photo/i })).not.toBeInTheDocument();
      });

      it("should have file input for photo upload (hidden, triggered by button)", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const profilePhotoSection = screen.getByTestId("profile-photo-section");

        // File input should exist (may be hidden)
        const fileInput = profilePhotoSection.querySelector('input[type="file"]');
        expect(fileInput).toBeInTheDocument();
        expect(fileInput).toHaveAttribute("accept", "image/jpeg,image/png,image/gif,image/webp");
      });

      it("should not open the cropper when file selection is cancelled (no file selected)", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        let actionCalled = false;
        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: async () => {
              actionCalled = true;
              return { success: true, photoUrl: "https://example.com/new-photo.jpg" };
            },
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        const profilePhotoSection = screen.getByTestId("profile-photo-section");
        const fileInput = profilePhotoSection.querySelector(
          'input[type="file"]'
        ) as HTMLInputElement;

        // Simulate a change event with no file selected (e.g., user cancelled the file dialog)
        // We directly dispatch a change event with empty files
        const changeEvent = new Event("change", { bubbles: true });
        Object.defineProperty(changeEvent, "currentTarget", {
          value: fileInput,
          writable: false,
        });
        // Files is already empty by default on the input
        fileInput.dispatchEvent(changeEvent);

        // No file selected → no cropper, no submit.
        expect(actionCalled).toBe(false);
        expect(screen.queryByRole("button", { name: /save photo/i })).not.toBeInTheDocument();
      });
    });

    describe("action - photo upload", () => {
      it("should successfully upload a photo", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        // Simulate file upload with a mock file
        const mockFile = new File([JPEG_PHOTO_BYTES], "test-photo.jpg", { type: "image/jpeg" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.photoUrl).toBeDefined();
        expect(typeof result.photoUrl).toBe("string");
      });

      it("should keep GIF profile photos on an explicit profile-photo allow-list", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        formData.append("photo", new File([new TextEncoder().encode("GIF89a")], "profile.gif", { type: "image/gif" }));

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.photoUrl).toMatch(/^data:image\/gif;base64,/);
      });

      it("should return error when no photo file is provided", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "uploadPhoto");
        // No photo file attached

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("no_file");
        expect(result.message).toContain("photo");
      });

      it("should return error when file is not an image", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        // Simulate non-image file
        const mockFile = new File(["fake text data"], "test-file.txt", { type: "text/plain" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_file_type");
        expect(result.message).toContain("image");
      });

      it.each([
        {
          label: "an SVG script disguised as a JPEG",
          bytes: new TextEncoder().encode("<svg><script>alert(1)</script></svg>"),
          name: "avatar.jpg",
          type: "image/jpeg",
        },
        {
          label: "PNG bytes declared as a JPEG",
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          name: "avatar.jpg",
          type: "image/jpeg",
        },
        {
          label: "GIF bytes declared as a WebP",
          bytes: new TextEncoder().encode("GIF89a"),
          name: "avatar.webp",
          type: "image/webp",
        },
      ])("should sniff the bytes and reject $label", async ({ bytes, name, type }) => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        formData.append("photo", new File([bytes], name, { type }));

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result).toEqual({
          success: false,
          intent: "uploadPhoto",
          error: "invalid_file_type",
          message: "Please upload an image file",
        });
        const user = await db.user.findUnique({ where: { id: testUserId }, select: { photoUrl: true } });
        expect(user?.photoUrl ?? null).toBeNull();
      });

      it("should reject SVG profile photos even though they are image files", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        formData.append(
          "photo",
          new File(["<svg><script>alert(1)</script></svg>"], "avatar.svg", { type: "image/svg+xml" })
        );

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_file_type");
        expect(result.message).toContain("image");
      });

      it("should return error when file is too large", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        // Just over the 5MB photo limit, but within the multipart body limit, so the photo check
        // (not the body reader) answers.
        const largeFileData = new Uint8Array(5 * 1024 * 1024 + 1);
        const mockFile = new File([largeFileData], "large-photo.jpg", { type: "image/jpeg" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("file_too_large");
        expect(result.message).toContain("5MB");
      });

      it("refuses an oversized photo body before buffering it whole", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

        // A 20MB streamed multipart body with no declared length: reading must stop just past
        // the upload limit instead of buffering the whole body.
        const chunk = new Uint8Array(1024 * 1024);
        let pulled = 0;
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulls++ === 20) {
              controller.close();
              return;
            }
            pulled += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }, { highWaterMark: 0 });
        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers: { Cookie: cookieValue, "Content-Type": "multipart/form-data; boundary=spoonjoy" },
          body,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result).toEqual({ success: false, intent: "uploadPhoto", error: "file_too_large", message: "Photo must be less than 5MB" });
        expect(pulled).toBeLessThan(8 * 1024 * 1024);
      });

      it("still fails a settings post whose body is not valid form data", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];
        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers: { Cookie: cookieValue, "Content-Type": "multipart/form-data; boundary=spoonjoy" },
          body: "not a multipart body",
        });

        await expect(action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)).rejects.toThrow();
      });

      it("should update user photoUrl in database after successful upload", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        const mockFile = new File([JPEG_PHOTO_BYTES], "test-photo.jpg", { type: "image/jpeg" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify photoUrl was updated in database
        const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
        expect(updatedUser?.photoUrl).toBe(result.photoUrl);
      });
    });

    describe("action - photo removal", () => {
      it("should successfully remove photo and reset to default", async () => {
        // First, set a custom photo
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: "https://example.com/custom-photo.jpg" },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify photoUrl was reset to null in database
        const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
        expect(updatedUser?.photoUrl).toBeNull();
      });

      it("should return success even if user already has no photo", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
      });

      it("captures the avatar R2 delete failure and still removes the photo", async () => {
        // A served-photo key so deleteStoredImage actually hits the bucket.
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: `/photos/profiles/${testUserId}/avatar.png` },
        });

        const phCalls: Array<Record<string, unknown>> = [];
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
          phCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(null, { status: 200 });
        });
        const mockR2Bucket = {
          delete: vi.fn().mockRejectedValue(new Error("R2 avatar delete unavailable")),
        };
        const scheduled: Promise<unknown>[] = [];
        const waitUntil = vi.fn((p: Promise<unknown>) => {
          scheduled.push(p);
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        try {
          const result = await action({
            request,
            context: {
              cloudflare: {
                env: { PHOTOS: mockR2Bucket, POSTHOG_KEY: "ph_test" },
                ctx: { waitUntil },
              },
            },
            params: {},
          } as any);

          // R2 delete threw, but the action still succeeds and clears the DB.
          expect(result.success).toBe(true);
          expect(mockR2Bucket.delete).toHaveBeenCalledWith(`profiles/${testUserId}/avatar.png`);
          const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
          expect(updatedUser?.photoUrl).toBeNull();

          await Promise.all(scheduled);
          expect(phCalls.some((c) => c.event === "spoonjoy.storage.avatar_delete_failed")).toBe(true);
          const exceptionCall = phCalls.find((c) => c.event === "$exception");
          expect((exceptionCall?.properties as Record<string, unknown>)?.$exception_message).toBe(
            "R2 avatar delete unavailable",
          );
          expect(exceptionCall?.distinct_id).toBe(testUserId);
        } finally {
          fetchMock.mockRestore();
        }
      });
    });

    describe("action - photo change (replace existing)", () => {
      it("should successfully replace existing photo with new one", async () => {
        // First, set a custom photo
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: "https://example.com/old-photo.jpg" },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        const mockFile = new File([PNG_PHOTO_BYTES], "new-photo.png", { type: "image/png" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify photoUrl was changed to a new URL
        const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
        expect(updatedUser?.photoUrl).not.toBe("https://example.com/old-photo.jpg");
        expect(updatedUser?.photoUrl).toBe(result.photoUrl);
      });
    });

    describe("action - photo upload with R2", () => {
      it("should upload photo to R2 when bucket is available", async () => {
        const mockR2Bucket = {
          put: vi.fn().mockResolvedValue(undefined),
        };

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        const mockFile = new File([JPEG_PHOTO_BYTES], "test-photo.jpg", { type: "image/jpeg" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.photoUrl).toMatch(/^\/photos\/profiles\//);
        expect(result.photoUrl).toMatch(/\.jpg$/);
        expect(mockR2Bucket.put).toHaveBeenCalled();

        // Verify R2 put was called with correct params
        const putCallArgs = mockR2Bucket.put.mock.calls[0];
        expect(putCallArgs[0]).toMatch(/^profiles\/[^/]+\/\d+-[a-f0-9-]+\.jpg$/);
        expect(putCallArgs[2]).toEqual({ httpMetadata: { contentType: "image/jpeg" } });
      });

      it("should extract correct extension from filename", async () => {
        const mockR2Bucket = {
          put: vi.fn().mockResolvedValue(undefined),
        };

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        const mockFile = new File([PNG_PHOTO_BYTES], "test-photo.png", { type: "image/png" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.photoUrl).toMatch(/\.png$/);
      });

      it("should default to jpg when file extension is empty", async () => {
        const mockR2Bucket = {
          put: vi.fn().mockResolvedValue(undefined),
        };

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new UndiciFormData();
        formData.append("intent", "uploadPhoto");
        // File ending with a dot - split('.').pop() returns empty string, triggering 'jpg' fallback
        const mockFile = new File([JPEG_PHOTO_BYTES], "photo.", { type: "image/jpeg" });
        formData.append("photo", mockFile);

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: formData,
          duplex: "half",
        });

        const result = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        // Should fall back to 'jpg' since split('.').pop() returns empty string
        expect(result.photoUrl).toMatch(/\.jpg$/);
      });
    });

    describe("action - photo removal with R2", () => {
      it("should delete photo from R2 when removing an R2-stored photo", async () => {
        const mockR2Bucket = {
          delete: vi.fn().mockResolvedValue(undefined),
        };

        // Set up user with an R2 photo URL
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: "/photos/profiles/user123/1234567890.jpg" },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(mockR2Bucket.delete).toHaveBeenCalledWith("profiles/user123/1234567890.jpg");

        // Verify photoUrl was reset to null in database
        const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
        expect(updatedUser?.photoUrl).toBeNull();
      });

      it("should not attempt R2 delete when photo URL is not an R2 path", async () => {
        const mockR2Bucket = {
          delete: vi.fn().mockResolvedValue(undefined),
        };

        // Set up user with a non-R2 photo URL (base64 or external URL)
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: "https://example.com/external-photo.jpg" },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: { PHOTOS: mockR2Bucket } } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        // Should NOT have called R2 delete since it's not an R2 path
        expect(mockR2Bucket.delete).not.toHaveBeenCalled();
      });

      it("should skip R2 delete when bucket is not available but photo URL is R2 path", async () => {
        // Set up user with an R2 photo URL
        await db.user.update({
          where: { id: testUserId },
          data: { photoUrl: "/photos/profiles/user123/1234567890.jpg" },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePhoto");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        // Call without R2 bucket (simulating local dev)
        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify photoUrl was reset to null in database (even though R2 delete didn't happen)
        const updatedUser = await db.user.findUnique({ where: { id: testUserId } });
        expect(updatedUser?.photoUrl).toBeNull();
      });
    });
  });

  describe("OAuth management", () => {
    describe("action - unlink OAuth account", () => {
      it("should successfully unlink OAuth account when user has password", async () => {
        // User already has password from beforeEach setup
        // Add an OAuth account to unlink
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        formData.append("provider", "google");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify OAuth account was deleted
        const oauthAccounts = await db.oAuth.findMany({ where: { userId: testUserId } });
        expect(oauthAccounts).toHaveLength(0);
      });

      it("should successfully unlink OAuth account when user has another OAuth provider linked", async () => {
        // Create OAuth-only user (no password)
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        // Add two OAuth accounts
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });
        await db.oAuth.create({
          data: {
            provider: "apple",
            providerUserId: "apple-" + faker.string.alphanumeric(10),
            providerUsername: "Apple User",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        formData.append("provider", "google");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);

        // Verify only Google was unlinked, Apple remains
        const oauthAccounts = await db.oAuth.findMany({ where: { userId: oauthUser.id } });
        expect(oauthAccounts).toHaveLength(1);
        expect(oauthAccounts[0].provider).toBe("apple");
      });

      it("should block unlink when OAuth is the only auth method (no password)", async () => {
        // Create OAuth-only user (no password)
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        // Add only one OAuth account - this is their only way to log in
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        formData.append("provider", "google");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("last_auth_method");
        expect(result.message).toContain("last");

        // Verify OAuth account was NOT deleted
        const oauthAccounts = await db.oAuth.findMany({ where: { userId: oauthUser.id } });
        expect(oauthAccounts).toHaveLength(1);
      });

      it("should return error when trying to unlink non-existent OAuth provider", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        formData.append("provider", "google"); // User doesn't have Google linked

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("provider_not_linked");
      });

      it("should return error when provider name is invalid", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        formData.append("provider", "invalid_provider");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_provider");
      });

      it("should return error when provider is not specified", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "unlinkOAuth");
        // provider not specified

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_provider");
      });
    });

    describe("action - link OAuth account", () => {
      it("should redirect to OAuth provider for linking", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "linkOAuth");
        formData.append("provider", "google");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: {},
          } as any)
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(302);
          // Should redirect to OAuth initiation endpoint
          expect(error.headers.get("Location")).toContain("/auth/google");
          return true;
        });
      });

      it("should redirect to Apple OAuth for Apple provider", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "linkOAuth");
        formData.append("provider", "apple");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: {},
          } as any)
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(302);
          expect(error.headers.get("Location")).toContain("/auth/apple");
          return true;
        });
      });

      it("should redirect to GitHub OAuth for GitHub provider", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "linkOAuth");
        formData.append("provider", "github");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        await expect(
          action({
            request,
            context: { cloudflare: { env: null } },
            params: {},
          } as any)
        ).rejects.toSatisfy((error: any) => {
          expect(error).toBeInstanceOf(Response);
          expect(error.status).toBe(302);
          expect(error.headers.get("Location")).toContain("/auth/github");
          return true;
        });
      });

      it("should return error when trying to link already linked provider", async () => {
        // Add Google OAuth account to user
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "linkOAuth");
        formData.append("provider", "google");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("provider_already_linked");
      });

      it("should return error for invalid provider when linking", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "linkOAuth");
        formData.append("provider", "facebook"); // Not a valid provider

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_provider");
      });
    });

    describe("component - OAuth interaction", () => {
      it("should show confirmation dialog when unlink button is clicked", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const unlinkButton = screen.getByRole("button", { name: /unlink google/i });
        await user.click(unlinkButton);

        // Should show confirmation dialog
        expect(await screen.findByText(/are you sure/i)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /confirm/i })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
      });

      it("should close confirmation dialog when cancel is clicked", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const unlinkButton = screen.getByRole("button", { name: /unlink google/i });
        await user.click(unlinkButton);

        // Confirmation dialog appears
        expect(await screen.findByText(/are you sure/i)).toBeInTheDocument();

        // Click cancel
        const cancelButton = screen.getByRole("button", { name: /cancel/i });
        await user.click(cancelButton);

        // Dialog should be closed
        expect(screen.queryByText(/are you sure/i)).not.toBeInTheDocument();
      });

      it("should display warning when OAuth is the last auth method", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: false, // No password
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }], // Only one OAuth
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Should show warning or disable unlink button
        const unlinkButton = screen.getByRole("button", { name: /unlink google/i });
        expect(unlinkButton).toBeDisabled();
      });

      it("should display warning message explaining why unlink is disabled", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: false, // No password
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }], // Only one OAuth
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Should show explanation text about needing at least one auth method
        expect(
          screen.getByText(/at least one|cannot unlink|set a password first/i)
        ).toBeInTheDocument();
      });

      it("should display error message after failed unlink attempt", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        let actionResult = {
          success: false,
          error: "last_auth_method" as const,
          message: "Cannot unlink your last authentication method",
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Error message should be displayed (using getAllByText since hydrationData provides it twice)
        const errorMessages = screen.getAllByText(/cannot unlink your last authentication method/i);
        expect(errorMessages.length).toBeGreaterThan(0);
      });

      it("should show success message after successful unlink", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [], // After unlink, no OAuth accounts
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        let actionResult = {
          success: true,
          message: "Google account unlinked successfully",
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Success message should be displayed
        expect(screen.getByText(/unlinked successfully/i)).toBeInTheDocument();
      });
    });

    describe("loader - OAuth available providers info", () => {
      it("should return list of available providers that can be linked", async () => {
        // User has Google linked
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

        const result = await loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        // Should include info about which providers are available
        expect(result.user.oauthAccounts).toHaveLength(1);
        expect(result.user.oauthAccounts[0].provider).toBe("google");
      });

      it("should indicate whether user can unlink each provider safely", async () => {
        // OAuth-only user with single provider
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const headers = new Headers();
        headers.set("Cookie", cookieValue);

        const request = new UndiciRequest("http://localhost:3000/account/settings", { headers });

        const result = await loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        // Loader should provide info to determine if unlink is allowed
        // hasPassword: false, oauthAccounts.length: 1 means can't unlink
        expect(result.user.hasPassword).toBe(false);
        expect(result.user.oauthAccounts).toHaveLength(1);
      });
    });
  });

  describe("Password management", () => {
    describe("action - change password", () => {
      it("should successfully change password with valid current and new password", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        // A password change re-issues this browser's session cookie at the bumped version.
        expect((result as any).data.success).toBe(true);
        expect((result as any).data.message).toContain("password");
        expect((result as any).init.headers["Set-Cookie"]).toContain("__session=");
      });

      it("should return error when current password is incorrect", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "wrongPassword123");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_current_password");
        expect(result.message).toContain("current password");
      });

      it("should return error when new password confirmation does not match", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "differentPassword789!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_mismatch");
        expect(result.message).toContain("match");
      });

      it("should return error when new password is too short (less than 8 characters)", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "short");
        formData.append("confirmPassword", "short");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_too_short");
        expect(result.message).toContain("8");
      });

      it("should return error when new password is empty", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "");
        formData.append("confirmPassword", "");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_required");
      });

      it("should return error when current password is empty", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("current_password_required");
      });

      describe("sent again after a lost answer", () => {
        const change = (cookieHeader: string, newPassword: string, env: Record<string, unknown> | null = null) => action({
          request: new UndiciRequest("http://localhost:3000/account/settings", {
            method: "POST",
            headers: { Cookie: cookieHeader, "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ intent: "changePassword", currentPassword: "testPassword123", newPassword, confirmPassword: newPassword }).toString(),
          }),
          context: { cloudflare: { env } },
          params: {},
        } as never).catch((thrown: unknown) => {
          if (thrown instanceof Response) return thrown;
          throw thrown;
        });
        const cookieFor = async () => (await createUserSessionCookie(testUserId)).split(";")[0]!;

        it("says the password was changed on the way to log in, only when the new password is the account's", async () => {
          const stale = await cookieFor();
          expect((await change(stale, "newSecurePassword456!") as { data: { success: boolean } }).data.success).toBe(true);

          const endSession = vi.spyOn(sessions, "destroyUserSession");
          const startSession = vi.spyOn(sessions, "createUserSessionCookie");
          const remember = vi.spyOn(passwordChangedNotice, "rememberPasswordChanged");
          const addHeader = vi.spyOn(Headers.prototype, "append");
          const again = await change(stale, "newSecurePassword456!") as Response;
          expect(again.status).toBe(302);
          expect(again.headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          // Log-in says so to this browser, and to no one else.
          expect(remember).toHaveBeenCalledTimes(1);
          expect(addHeader).toHaveBeenCalledWith("Set-Cookie", await remember.mock.results[0]!.value);
          // Signed out as before: the old session gets no new one.
          expect(endSession).toHaveBeenCalledTimes(1);
          expect(startSession).not.toHaveBeenCalled();

          const guess = await change(stale, "someOtherPassword789!") as Response;
          expect(guess.headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          const limiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
          const limited = await change(stale, "newSecurePassword456!", { AUTH_IP_RATE_LIMITER: limiter }) as Response;
          expect(limiter.limit).toHaveBeenCalledTimes(1);
          expect(limited.headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          const signOut = await action({
            request: new UndiciRequest("http://localhost:3000/account/settings", {
              method: "POST", headers: { Cookie: stale }, body: new URLSearchParams({ intent: "signOutEverywhere" }),
            }),
            context: { cloudflare: { env: null } },
            params: {},
          } as never).catch((thrown: Response) => thrown) as Response;
          expect(signOut.headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          const stranger = await change("", "newSecurePassword456!") as Response;
          expect(stranger.headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          await db.user.update({ where: { id: testUserId }, data: { hashedPassword: null, salt: null } });
          expect((await change(stale, "newSecurePassword456!") as Response).headers.get("Location")).toBe("/login?redirectTo=%2Faccount%2Fsettings");
          expect(remember).toHaveBeenCalledTimes(1);
        });

        it("says the password is already the new one when the new sign-in did arrive", async () => {
          expect((await change(await cookieFor(), "newSecurePassword456!") as { data: { success: boolean } }).data.success).toBe(true);
          const fresh = await cookieFor();
          expect(await change(fresh, "newSecurePassword456!")).toEqual({
            success: true, intent: "changePassword", message: "Your password was already changed to this one.", alreadyChanged: true,
          });
          expect(await change(fresh, "someOtherPassword789!")).toMatchObject({ success: false, error: "invalid_current_password" });
        });
      });

      it("should return error when trying to change password for OAuth-only user (no password set)", async () => {
        // Create OAuth-only user (no password)
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "somePassword123");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("no_password_set");
        expect(result.message).toContain("set a password");
      });

      it("should update hashed password in database after successful change", async () => {
        // Get the user's current hashed password
        const userBefore = await db.user.findUnique({
          where: { id: testUserId },
          select: { hashedPassword: true },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect((result as any).data.success).toBe(true);

        // Verify password hash changed in database
        const userAfter = await db.user.findUnique({
          where: { id: testUserId },
          select: { hashedPassword: true },
        });

        expect(userAfter?.hashedPassword).not.toBe(userBefore?.hashedPassword);
      });

      it("should return error when new password is the same as current password", async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "changePassword");
        formData.append("currentPassword", "testPassword123");
        formData.append("newPassword", "testPassword123");
        formData.append("confirmPassword", "testPassword123");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("same_password");
        expect(result.message).toContain("different");
      });
    });

    describe("action - set password (for OAuth-only users)", () => {
      it("should successfully set password for OAuth-only user", async () => {
        // Create OAuth-only user (no password)
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "setPassword");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.message).toContain("password");

        // Verify password was set in database
        const updatedUser = await db.user.findUnique({
          where: { id: oauthUser.id },
          select: { hashedPassword: true, salt: true },
        });

        expect(updatedUser?.hashedPassword).not.toBeNull();
        expect(updatedUser?.salt).not.toBeNull();
      });

      it("should return error when user already has a password set", async () => {
        // testUser already has a password from beforeEach
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "setPassword");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "newSecurePassword456!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_already_set");
        expect(result.message).toContain("already");
      });

      it("should return error when password confirmation does not match", async () => {
        // Create OAuth-only user
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "apple",
            providerUserId: "apple-" + faker.string.alphanumeric(10),
            providerUsername: "Apple User",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "setPassword");
        formData.append("newPassword", "newSecurePassword456!");
        formData.append("confirmPassword", "differentPassword789!");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_mismatch");
      });

      it("should return error when password is too short", async () => {
        // Create OAuth-only user
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "setPassword");
        formData.append("newPassword", "short");
        formData.append("confirmPassword", "short");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_too_short");
      });

      it("should return error when password is empty", async () => {
        // Create OAuth-only user
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "setPassword");
        formData.append("newPassword", "");
        formData.append("confirmPassword", "");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("password_required");
      });
    });

    describe("action - remove password", () => {
      it("should successfully remove password when user has OAuth linked", async () => {
        // Add an OAuth account to the test user (who has a password)
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        // A blank current password needs a recent sign-in (issue #683).
        session.set("authenticatedAt", Date.now());
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        expect(result.message).toContain("removed");

        // Verify password was removed in database
        const updatedUser = await db.user.findUnique({
          where: { id: testUserId },
          select: { hashedPassword: true, salt: true },
        });

        expect(updatedUser?.hashedPassword).toBeNull();
        expect(updatedUser?.salt).toBeNull();
      });

      it("should block password removal when password is the only auth method (no OAuth)", async () => {
        // testUser only has password, no OAuth
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("last_auth_method");
        expect(result.message).toContain("at least one");

        // Verify password was NOT removed
        const user = await db.user.findUnique({
          where: { id: testUserId },
          select: { hashedPassword: true },
        });

        expect(user?.hashedPassword).not.toBeNull();
      });

      it("should allow password removal when a passkey remains (no OAuth)", async () => {
        // testUser has a password and no OAuth; an enrolled passkey is enough.
        await db.userCredential.create({
          data: { id: "pk_pwdrop", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        // A blank current password needs a recent sign-in (issue #683).
        session.set("authenticatedAt", Date.now());
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
        const updatedUser = await db.user.findUnique({
          where: { id: testUserId },
          select: { hashedPassword: true },
        });
        expect(updatedUser?.hashedPassword).toBeNull();
      });

      it("should return error when user has no password to remove", async () => {
        // Create OAuth-only user (no password)
        const oauthEmail = faker.internet.email();
        const oauthUsername = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const oauthUser = await db.user.create({
          data: {
            email: oauthEmail.toLowerCase(),
            username: oauthUsername,
            hashedPassword: null,
            salt: null,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: oauthUser.id,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", oauthUser.id);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("no_password_to_remove");
      });

      it("should require current password confirmation before removing password", async () => {
        // Add an OAuth account to the test user
        await db.oAuth.create({
          data: {
            provider: "apple",
            providerUserId: "apple-" + faker.string.alphanumeric(10),
            providerUsername: "Apple User",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");
        formData.append("currentPassword", "wrongPassword");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("invalid_current_password");
      });
    });

    describe("component - password section UI", () => {
      it("should show change password form when user has password", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click change password button
        const changePasswordBtn = screen.getByRole("button", { name: /change password/i });
        await user.click(changePasswordBtn);

        // Should show the password change form
        expect(screen.getByLabelText(/current password/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/confirm.*password/i)).toBeInTheDocument();
      });

      it("should show set password form when OAuth-only user clicks set password", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: false,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click set password button
        const setPasswordBtn = screen.getByRole("button", { name: /set password/i });
        await user.click(setPasswordBtn);

        // Should show the password set form (no current password field)
        expect(screen.queryByLabelText(/current password/i)).not.toBeInTheDocument();
        expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/confirm.*password/i)).toBeInTheDocument();
      });

      it("should show remove password button when user has both password and OAuth", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.getByRole("button", { name: /remove password/i })).toBeInTheDocument();
      });

      it("should not show remove password button when password is only auth method", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        expect(screen.queryByRole("button", { name: /remove password/i })).not.toBeInTheDocument();
      });

      it("should display password validation errors inline", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          error: "password_too_short" as const,
          message: "Password must be at least 8 characters",
          fieldErrors: {
            newPassword: "Password must be at least 8 characters",
          },
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Error message should be displayed (may appear multiple times due to field error + hint)
        const errorMessages = screen.getAllByText(/at least 8 characters/i);
        expect(errorMessages.length).toBeGreaterThanOrEqual(1);
      });

      it("should show success message after password change", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: true,
          message: "Password changed successfully",
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Success message should be displayed
        expect(screen.getByText(/password changed successfully/i)).toBeInTheDocument();
      });

      it("should close password form when cancel is clicked", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Open password change form
        const changePasswordBtn = screen.getByRole("button", { name: /change password/i });
        await user.click(changePasswordBtn);

        // Form should be visible
        expect(screen.getByLabelText(/current password/i)).toBeInTheDocument();

        // Click cancel
        const cancelBtn = screen.getByRole("button", { name: /cancel/i });
        await user.click(cancelBtn);

        // Form should be closed
        expect(screen.queryByLabelText(/current password/i)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /change password/i })).toBeInTheDocument();
      });

      it("should show confirmation dialog before removing password", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click remove password button
        const removePasswordBtn = screen.getByRole("button", { name: /remove password/i });
        await user.click(removePasswordBtn);

        // Should show confirmation dialog, naming the way back in
        expect(await screen.findByText(/are you sure/i)).toHaveTextContent(
          "Are you sure you want to remove your password? You will only be able to sign in with Google.",
        );
        expect(screen.getByRole("button", { name: /confirm/i })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
      });

      it("should close remove password confirmation when cancel is clicked", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click remove password button
        const removePasswordBtn = screen.getByRole("button", { name: /remove password/i });
        await user.click(removePasswordBtn);

        // Confirmation dialog should be visible
        expect(await screen.findByText(/are you sure/i)).toBeInTheDocument();

        // Click cancel
        const cancelBtn = screen.getByRole("button", { name: /cancel/i });
        await user.click(cancelBtn);

        // Confirmation dialog should be closed, back to normal view
        expect(screen.queryByText(/are you sure/i)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /remove password/i })).toBeInTheDocument();
      });

      it("should close set password form when cancel is clicked (OAuth-only user)", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: false,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click set password button
        const setPasswordBtn = screen.getByRole("button", { name: /set password/i });
        await user.click(setPasswordBtn);

        // Form should be visible
        expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();

        // Click cancel
        const cancelBtn = screen.getByRole("button", { name: /cancel/i });
        await user.click(cancelBtn);

        // Form should be closed, back to "Set Password" button
        expect(screen.queryByLabelText(/new password/i)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /set password/i })).toBeInTheDocument();
      });

      it("should display password strength indicator for new password", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Open password change form
        const changePasswordBtn = screen.getByRole("button", { name: /change password/i });
        await user.click(changePasswordBtn);

        // Should show password requirements hint
        expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
      });
    });

    describe("at least one auth method rule", () => {
      it("should prevent both password removal and OAuth unlink if it would leave user with no auth", async () => {
        // User with only password (no OAuth) - cannot remove password
        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");
        formData.append("currentPassword", "testPassword123");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(false);
        expect(result.error).toBe("last_auth_method");
      });

      it("should allow password removal if user has multiple OAuth providers", async () => {
        // Add two OAuth providers to user
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "google-" + faker.string.alphanumeric(10),
            providerUsername: "testuser@gmail.com",
            userId: testUserId,
          },
        });

        await db.oAuth.create({
          data: {
            provider: "apple",
            providerUserId: "apple-" + faker.string.alphanumeric(10),
            providerUsername: "Apple User",
            userId: testUserId,
          },
        });

        const session = await sessionStorage.getSession();
        session.set("userId", testUserId);
        const setCookieHeader = await sessionStorage.commitSession(session);
        const cookieValue = setCookieHeader.split(";")[0];

        const formData = new FormData();
        formData.append("intent", "removePassword");
        formData.append("currentPassword", "testPassword123");

        const headers = new Headers();
        headers.set("Cookie", cookieValue);
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const request = new UndiciRequest("http://localhost:3000/account/settings", {
          method: "POST",
          headers,
          body: new URLSearchParams(formData as any).toString(),
        });

        const result = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.success).toBe(true);
      });

      it("should display appropriate UI warning when user has only one auth method", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const Stub = createTestRoutesStub([
          {
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Should not show remove password option
        expect(screen.queryByRole("button", { name: /remove password/i })).not.toBeInTheDocument();
      });
    });

    describe("field error display in forms", () => {
      it("should display email field error when editing user info with validation error", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          error: "email_taken" as const,
          message: "Email is already in use",
          intent: "updateUserInfo",
          fieldErrors: {
            email: "This email is already taken",
          },
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click edit to enter edit mode
        const editButton = screen.getByRole("button", { name: /edit/i });
        await user.click(editButton);

        // Submit the form to trigger validation error
        const saveButton = within(screen.getByTestId("user-info-section")).getByRole("button", { name: /save/i });
        await user.click(saveButton);

        // Error should be displayed inline for email field
        await waitFor(() => expect(screen.getByRole("textbox", { name: /^email/i })).toHaveAccessibleDescription(/this email is already taken/i));
      });

      it("should display username field error when editing user info with validation error", async () => {
        const user = userEvent.setup();
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          error: "username_taken" as const,
          message: "Username is already in use",
          intent: "updateUserInfo",
          fieldErrors: {
            username: "This username is already taken",
          },
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });

        // Click edit to enter edit mode
        const editButton = screen.getByRole("button", { name: /edit/i });
        await user.click(editButton);

        // Submit the form to trigger validation error
        const saveButton = within(screen.getByTestId("user-info-section")).getByRole("button", { name: /save/i });
        await user.click(saveButton);

        // Error should be displayed inline for username field
        await waitFor(() => expect(screen.getByRole("textbox", { name: /^username/i })).toHaveAccessibleDescription(/this username is already taken/i));
      });

      it("should display newPassword field error in change password form", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          error: "password_too_short" as const,
          message: "Password must be at least 8 characters",
          fieldErrors: {
            newPassword: "Password must be at least 8 characters",
          },
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        // Render with hydrationData to simulate state after form submission with error
        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Due to useEffect, form should automatically open when there are newPassword field errors
        // The form should be visible with the inline error
        expect(await screen.findByLabelText(/current password/i)).toBeInTheDocument();

        // Error should be displayed inline for newPassword field (in ErrorMessage component)
        const errorMessages = await screen.findAllByText(/password must be at least 8 characters/i);
        // There should be at least one - the field error, plus potentially the hint text
        expect(errorMessages.length).toBeGreaterThanOrEqual(1);
      });

      it("should display newPassword field error in set password form (OAuth-only user)", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: false,
            oauthAccounts: [{ provider: "google", providerUsername: "testuser@gmail.com" }],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          error: "password_too_short" as const,
          message: "Password must be at least 8 characters",
          fieldErrors: {
            newPassword: "Password must be at least 8 characters",
          },
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        // Render with hydrationData to simulate state after form submission with error
        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // Due to useEffect, form should automatically open when there are newPassword field errors
        // For OAuth-only user (hasPassword=false), form should be in "set" mode (no current password)
        expect(await screen.findByLabelText(/new password/i)).toBeInTheDocument();
        // Set password form doesn't have "current password" field
        expect(screen.queryByLabelText(/current password/i)).not.toBeInTheDocument();

        // Error should be displayed inline for newPassword field
        const errorMessages = await screen.findAllByText(/password must be at least 8 characters/i);
        expect(errorMessages.length).toBeGreaterThanOrEqual(1);
      });

      it("should display photo upload error message in ProfilePhotoUpload", async () => {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
          },
          notifications: { pushSubscribed: false },
      };

        const actionResult = {
          success: false,
          intent: "uploadPhoto" as const,
          error: "file_too_large" as const,
          message: "File size exceeds 5MB limit",
        };

        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: () => actionResult,
          },
        ]);

        render(
          <Stub
            initialEntries={["/account/settings"]}
            hydrationData={{
              loaderData: { "account-settings": mockData },
              actionData: { "account-settings": actionResult },
            }}
          />
        );

        await screen.findByRole("heading", { name: /account settings/i });

        // An upload error appears once, in the photo section, not in the page banner too
        const errorMessages = screen.getAllByText(/file size exceeds 5mb limit/i);
        expect(errorMessages).toHaveLength(1);

        // Verify the error appears in the profile photo section specifically
        const photoSection = screen.getByTestId("profile-photo-section");
        expect(photoSection).toHaveTextContent(/file size exceeds 5mb limit/i);
      });
    });
  });

  describe("Passkey management", () => {
    async function authedCookie() {
      const session = await sessionStorage.getSession();
      session.set("userId", testUserId);
      const setCookieHeader = await sessionStorage.commitSession(session);
      return setCookieHeader.split(";")[0];
    }

    function loaderRequest(cookie: string) {
      const headers = new Headers();
      headers.set("Cookie", cookie);
      return new UndiciRequest("http://localhost:3000/account/settings", { headers });
    }

    async function runAction(cookie: string, fields: Record<string, string>) {
      const headers = new Headers();
      headers.set("Cookie", cookie);
      headers.set("Content-Type", "application/x-www-form-urlencoded");
      const request = new UndiciRequest("http://localhost:3000/account/settings", {
        method: "POST",
        headers,
        body: new URLSearchParams(fields).toString(),
      });
      return action({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    }

    describe("loader - passkeys", () => {
      it("returns enrolled passkeys with ISO timestamps, newest first", async () => {
        await db.userCredential.create({
          data: {
            id: "pk_named",
            userId: testUserId,
            publicKey: new Uint8Array([1]),
            counter: 0n,
            transports: "internal",
            name: "MacBook Touch ID",
            createdAt: new Date("2026-05-01T12:00:00.000Z"),
          },
        });
        await db.userCredential.create({
          data: { id: "pk_legacy", userId: testUserId, publicKey: new Uint8Array([2]), counter: 0n },
        });

        const result = await loader({
          request: loaderRequest(await authedCookie()),
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(result.user.passkeys).toEqual([
          {
            id: "pk_named",
            name: "MacBook Touch ID",
            transports: "internal",
            createdAt: "2026-05-01T12:00:00.000Z",
          },
          { id: "pk_legacy", name: null, transports: null, createdAt: null },
        ]);
      });

      it("returns an empty passkey list when none are enrolled", async () => {
        const result = await loader({
          request: loaderRequest(await authedCookie()),
          context: { cloudflare: { env: null } },
          params: {},
        } as any);
        expect(result.user.passkeys).toEqual([]);
      });
    });

    describe("action - remove passkey", () => {
      it("returns validation_error when no credential id is supplied", async () => {
        const result = await runAction(await authedCookie(), { intent: "removePasskey" });
        expect(result).toMatchObject({ success: false, error: "validation_error" });
      });

      it("removes a passkey when the user keeps their password", async () => {
        await db.userCredential.create({
          data: { id: "pk_pw", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n },
        });

        const result = await runAction(await authedCookie(), {
          intent: "removePasskey",
          credentialId: "pk_pw",
        });

        expect(result).toMatchObject({ success: true });
        expect(await db.userCredential.findUnique({ where: { id: "pk_pw" } })).toBeNull();
      });

      it("removes a passkey when the user keeps a linked OAuth account", async () => {
        await db.user.update({ where: { id: testUserId }, data: { hashedPassword: null, salt: null } });
        await db.oAuth.create({
          data: {
            provider: "google",
            providerUserId: "g-1",
            providerUsername: "chef@gmail.com",
            userId: testUserId,
          },
        });
        await db.userCredential.create({
          data: { id: "pk_oauth", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n },
        });

        const result = await runAction(await authedCookie(), {
          intent: "removePasskey",
          credentialId: "pk_oauth",
        });

        expect(result).toMatchObject({ success: true });
        expect(await db.userCredential.findUnique({ where: { id: "pk_oauth" } })).toBeNull();
      });

      it("removes a passkey when the user keeps another passkey", async () => {
        await db.user.update({ where: { id: testUserId }, data: { hashedPassword: null, salt: null } });
        await db.userCredential.create({
          data: { id: "pk_a", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n },
        });
        await db.userCredential.create({
          data: { id: "pk_b", userId: testUserId, publicKey: new Uint8Array([2]), counter: 0n },
        });

        const result = await runAction(await authedCookie(), {
          intent: "removePasskey",
          credentialId: "pk_a",
        });

        expect(result).toMatchObject({ success: true });
        const remaining = await db.userCredential.findMany({ where: { userId: testUserId } });
        expect(remaining.map((c) => c.id)).toEqual(["pk_b"]);
      });

      it("refuses to remove the only remaining sign-in method", async () => {
        await db.user.update({ where: { id: testUserId }, data: { hashedPassword: null, salt: null } });
        await db.userCredential.create({
          data: { id: "pk_last", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n },
        });

        const result = await runAction(await authedCookie(), {
          intent: "removePasskey",
          credentialId: "pk_last",
        });

        expect(result).toMatchObject({ success: false, error: "last_auth_method" });
        // the passkey is untouched
        expect(await db.userCredential.findUnique({ where: { id: "pk_last" } })).not.toBeNull();
      });

      it("returns passkey_not_found for an unknown credential id", async () => {
        const result = await runAction(await authedCookie(), {
          intent: "removePasskey",
          credentialId: "does_not_exist",
        });
        expect(result).toMatchObject({ success: false, error: "passkey_not_found" });
      });
    });

    describe("action - rename passkey", () => {
      it("returns validation_error when no credential id is supplied", async () => {
        const result = await runAction(await authedCookie(), { intent: "renamePasskey", name: "x" });
        expect(result).toMatchObject({ success: false, error: "validation_error" });
      });

      it("renames a passkey the user owns", async () => {
        await db.userCredential.create({
          data: { id: "pk_ren", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n, name: "Old" },
        });

        const result = await runAction(await authedCookie(), {
          intent: "renamePasskey",
          credentialId: "pk_ren",
          name: "Kitchen iPad",
        });

        expect(result).toMatchObject({ success: true });
        const stored = await db.userCredential.findUnique({ where: { id: "pk_ren" } });
        expect(stored?.name).toBe("Kitchen iPad");
      });

      it("clears the name when the label is left blank", async () => {
        await db.userCredential.create({
          data: { id: "pk_clear", userId: testUserId, publicKey: new Uint8Array([1]), counter: 0n, name: "Old" },
        });

        const result = await runAction(await authedCookie(), {
          intent: "renamePasskey",
          credentialId: "pk_clear",
          name: "",
        });

        expect(result).toMatchObject({ success: true });
        const stored = await db.userCredential.findUnique({ where: { id: "pk_clear" } });
        expect(stored?.name).toBeNull();
      });

      it("returns passkey_not_found for an unknown credential id", async () => {
        const result = await runAction(await authedCookie(), {
          intent: "renamePasskey",
          credentialId: "does_not_exist",
          name: "whatever",
        });
        expect(result).toMatchObject({ success: false, error: "passkey_not_found" });
      });
    });

    describe("component - passkey list", () => {
      function renderWithPasskeys(overrides: Partial<AccountSettingsLoaderData["user"]>) {
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [],
            ...overrides,
          },
          notifications: { pushSubscribed: false },
        };
        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
          },
        ]);
        render(<Stub initialEntries={["/account/settings"]} />);
        return mockData;
      }

      it("renders enrolled passkeys with names and formatted dates", async () => {
        renderWithPasskeys({
          passkeys: [
            { id: "pk1", name: "MacBook Touch ID", transports: "internal", createdAt: "2026-05-01T12:00:00.000Z" },
            { id: "pk2", name: null, transports: null, createdAt: null },
          ],
        });

        await screen.findByRole("heading", { name: /account settings/i });
        const section = screen.getByTestId("passkeys-section");
        expect(section).toHaveTextContent("MacBook Touch ID");
        expect(section).toHaveTextContent("Added May 1, 2026");
        // unnamed, undated passkey falls back to a generic label with no "Added" line
        expect(section).toHaveTextContent("Passkey");
      });

      it("walks through the remove-confirm flow", async () => {
        renderWithPasskeys({
          passkeys: [{ id: "pk1", name: "MacBook", transports: null, createdAt: null }],
        });

        await screen.findByRole("heading", { name: /account settings/i });
        const user = userEvent.setup();

        await user.click(screen.getByRole("button", { name: /remove macbook/i }));
        expect(screen.getByRole("button", { name: /confirm remove macbook/i })).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: /cancel/i }));
        expect(screen.queryByRole("button", { name: /confirm remove macbook/i })).not.toBeInTheDocument();
      });

      it("disables removal and warns when a passkey is the only sign-in method", async () => {
        renderWithPasskeys({
          hasPassword: false,
          oauthAccounts: [],
          passkeys: [{ id: "pk1", name: "Only key", transports: null, createdAt: null }],
        });

        await screen.findByRole("heading", { name: /account settings/i });
        const section = screen.getByTestId("passkeys-section");
        expect(section).toHaveTextContent(/only way to sign in/i);
        expect(screen.getByRole("button", { name: /remove only key/i })).toBeDisabled();
      });

      it("opens a prefilled rename form and cancels back", async () => {
        renderWithPasskeys({
          passkeys: [{ id: "pk1", name: "MacBook", transports: null, createdAt: null }],
        });

        await screen.findByRole("heading", { name: /account settings/i });
        const user = userEvent.setup();

        await user.click(screen.getByRole("button", { name: /rename macbook/i }));
        const input = screen.getByLabelText(/passkey name/i);
        expect(input).toHaveValue("MacBook");

        await user.click(screen.getByRole("button", { name: /cancel/i }));
        expect(screen.queryByLabelText(/passkey name/i)).not.toBeInTheDocument();
      });

      it("prefills an empty rename field for an unnamed passkey", async () => {
        renderWithPasskeys({
          passkeys: [{ id: "pk1", name: null, transports: null, createdAt: null }],
        });

        await screen.findByRole("heading", { name: /account settings/i });
        const user = userEvent.setup();

        await user.click(screen.getByRole("button", { name: /rename passkey/i }));
        expect(screen.getByLabelText(/passkey name/i)).toHaveValue("");
      });

      it("submits a rename with the new name", async () => {
        const submitted: Record<string, unknown>[] = [];
        const mockData = {
          user: {
            id: testUserId,
            email: testUserEmail.toLowerCase(),
            username: testUsername,
            hasPassword: true,
            oauthAccounts: [],
            photoUrl: null,
            passkeys: [{ id: "pk1", name: "MacBook", transports: null, createdAt: null }],
          },
          notifications: { pushSubscribed: false },
        };
        const Stub = createTestRoutesStub([
          {
            id: "account-settings",
            path: "/account/settings",
            Component: AccountSettings,
            loader: () => mockData,
            action: async ({ request }: { request: Request }) => {
              const fd = await request.formData();
              submitted.push(Object.fromEntries(fd));
              return { success: true, message: "Passkey renamed successfully" };
            },
          },
        ]);
        render(<Stub initialEntries={["/account/settings"]} />);

        await screen.findByRole("heading", { name: /account settings/i });
        const user = userEvent.setup();

        await user.click(screen.getByRole("button", { name: /rename macbook/i }));
        const input = screen.getByLabelText(/passkey name/i);
        await user.clear(input);
        await user.type(input, "Kitchen iPad");
        await user.click(within(screen.getByTestId("passkeys-section")).getByRole("button", { name: /^save$/i }));

        await screen.findByText(/passkey renamed successfully/i);
        expect(submitted).toContainEqual(
          expect.objectContaining({ intent: "renamePasskey", credentialId: "pk1", name: "Kitchen iPad" }),
        );
      });
    });
  });
});
