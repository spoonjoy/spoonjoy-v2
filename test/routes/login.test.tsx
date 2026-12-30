import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub, createTestUser, requiredLabel } from "../utils";
import { db } from "~/lib/db.server";
import { loader, action, meta } from "~/routes/login";
import Login from "~/routes/login";
import { createUser } from "~/lib/auth.server";
import { rememberPasswordChanged } from "~/lib/password-changed-notice.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";
import { authenticatePasskey, browserSupportsPasskeys } from "~/lib/webauthn-client";

// The passkey button stays hidden (as in a browser without WebAuthn) unless a
// test turns support on; the ceremony itself is stubbed.
vi.mock("~/lib/webauthn-client", () => ({
  authenticatePasskey: vi.fn(),
  browserSupportsPasskeys: vi.fn(() => false),
}));

// Helper to extract data from React Router's data() response
function extractResponseData(response: any): { data: any; status: number } {
  // React Router v7 data() returns DataWithResponseInit object with type, data, and init properties
  if (response && typeof response === "object" && response.type === "DataWithResponseInit") {
    return { data: response.data, status: response.init?.status || 200 };
  }
  // For regular Response objects (redirects)
  if (response instanceof Response) {
    return { data: null, status: response.status };
  }
  return { data: response, status: 200 };
}

describe("Login Route", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  it("returns the login document title", () => {
    expect(meta({} as any)).toEqual([
      { title: "Log in - Spoonjoy" },
      { name: "description", content: "Log in to your Spoonjoy kitchen." },
    ]);
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("says a password change landed when it sent the person here, once, and to no one who just has the address", async () => {
      const load = (search: string, cookie?: string) => loader({
        request: new UndiciRequest(`http://localhost:3000/login${search}`, cookie ? { headers: { Cookie: cookie } } : {}),
        context: { cloudflare: { env: null } },
        params: {},
      } as unknown as Parameters<typeof loader>[0]);
      expect(await load("")).not.toHaveProperty("passwordChanged");
      expect(await load("?passwordChanged=1")).not.toHaveProperty("passwordChanged");
      expect(await load("", "__password_changed=dHJ1ZQ==")).not.toHaveProperty("passwordChanged");

      const setCookie = await rememberPasswordChanged(null, new Request("http://localhost:3000/account/settings"));
      expect(setCookie).toMatch(/Max-Age=60;.*HttpOnly/);
      const result = await load("", setCookie.split(";")[0]) as unknown as { data: Record<string, unknown>; init: { headers: Record<string, string> } };
      expect(result.data).toMatchObject({ passwordChanged: true, passwordReset: false });
      expect(result.init.headers["Set-Cookie"]).toMatch(/^__password_changed=.*Max-Age=0/);
      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => result.data }]);
      render(<Stub initialEntries={["/login"]} />);
      expect(await screen.findByText("Your password was changed.")).toBeInTheDocument();
      expect(screen.getByText("Log in with the new one.")).toBeInTheDocument();
    });

    it("shows the server owner's OpenID Connect button, with its label, only when it is configured", async () => {
      const env = {
        SPOONJOY_OIDC_ISSUER: "https://auth.example.test/application/o/spoonjoy/",
        SPOONJOY_OIDC_CLIENT_ID: "spoonjoy",
        SPOONJOY_OIDC_CLIENT_SECRET: "test-only-secret",
        SPOONJOY_OIDC_NAME: "Sign in with Authentik",
      };
      const result = await loader({ request: new UndiciRequest("http://localhost:3000/login"), context: { cloudflare: { env } }, params: {} } as unknown as Parameters<typeof loader>[0]);
      expect(result).toEqual({ oauthProviders: ["oidc"], oidcLabel: "Sign in with Authentik", passwordReset: false });

      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => result }]);
      render(<Stub initialEntries={["/login"]} />);
      expect(await screen.findByRole("link", { name: "Sign in with Authentik" })).toHaveAttribute("href", "/auth/oidc");
    });

    it("should return configured OAuth providers when user is not logged in", async () => {
      const request = new UndiciRequest("http://localhost:3000/login");

      const result = await loader({
        request,
        context: {
          cloudflare: {
            env: {
              GOOGLE_CLIENT_ID: "google-client",
              GOOGLE_CLIENT_SECRET: "google-secret",
            },
          },
        },
        params: {},
      } as any);

      expect(result).toEqual({ oauthProviders: ["google"], passwordReset: false });
    });

    it.each([["", "/"], ["?redirectTo=%2Fshopping-list&oauthError=access_denied", "/shopping-list"], ["?redirectTo=%2F%2Fevil.example", "/"]])("should send somebody already logged in to the page they came for (%s)", async (search, page) => {
      const session = await sessionStorage.getSession();
      const user = await db.user.create({ data: createTestUser() });
      session.set("userId", user.id);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/login${search}`, { headers });

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toBe(page);
        return true;
      });
    });

    it("should return oauthError when present in URL search params", async () => {
      const request = new UndiciRequest("http://localhost:3000/login?oauthError=account_exists");

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result).toEqual({ oauthError: "account_exists", oauthProviders: [], passwordReset: false });
    });
  });

  describe("action", () => {
    it("returns 429 when the auth rate limiter is exhausted", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("password", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
        headers: { "CF-Connecting-IP": "203.0.113.7" },
      });

      const response = await action({
        request,
        context: {
          cloudflare: {
            env: { AUTH_IP_RATE_LIMITER: { limit: async () => ({ success: false }) } },
          },
        },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(429);
      expect(data.errors.general).toMatch(/too many attempts/i);
    });

    it("should return validation errors for missing password", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("password", "");

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.password).toBe("Password is required");
    });

    it("should return error for invalid credentials", async () => {
      const formData = new FormData();
      formData.set("email", "nonexistent@example.com");
      formData.set("password", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(401);
      expect(data.errors.general).toBe("Invalid username, email, or password");
    });

    it("should return error for wrong password", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const password = "correctPassword123";

      await createUser(db, email, username, password);

      const formData = new FormData();
      formData.set("email", email);
      formData.set("password", "wrongPassword");

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(401);
      expect(data.errors.general).toBe("Invalid username, email, or password");
    });

    it("should redirect on successful login", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const password = "testPassword123";

      await createUser(db, email, username, password);

      const formData = new FormData();
      formData.set("email", email);
      formData.set("password", password);

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/recipes");
      expect(response.headers.get("Set-Cookie")).toBeDefined();
    });

    it("should redirect to custom redirectTo URL", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const password = "testPassword123";

      await createUser(db, email, username, password);

      const formData = new FormData();
      formData.set("email", email);
      formData.set("password", password);

      const request = new Request("http://localhost:3000/login?redirectTo=/cookbooks", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/cookbooks");
      expect(response.headers.get("X-Remix-Reload-Document")).toBeNull();
    });

    it("forces a full document load when password login continues OAuth consent", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const password = "testPassword123";
      await createUser(db, email, username, password);

      const formData = new FormData();
      formData.set("email", email);
      formData.set("password", password);
      const redirectTo = "/oauth/authorize?client_id=client&redirect_uri=https%3A%2F%2Fclient.example%2Fcallback";
      const request = new Request(
        `http://localhost:3000/login?redirectTo=${encodeURIComponent(redirectTo)}`,
        { method: "POST", body: formData },
      );

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.headers.get("Location")).toBe(redirectTo);
      expect(response.headers.get("X-Remix-Reload-Document")).toBe("true");
      expect(response.headers.get("Set-Cookie")).toBeDefined();
    });

    it.each(["https://evil.example/phish", "//evil.example/phish"])(
      "should ignore unsafe redirectTo URL %s",
      async (redirectTo) => {
        const email = faker.internet.email();
        const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
        const password = "testPassword123";

        await createUser(db, email, username, password);

        const formData = new FormData();
        formData.set("email", email);
        formData.set("password", password);

        const request = new Request(`http://localhost:3000/login?redirectTo=${encodeURIComponent(redirectTo)}`, {
          method: "POST",
          body: formData,
        });

        const response = await action({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
        expect(response.headers.get("Location")).toBe("/recipes");
      }
    );

    it("should handle missing identifier and password", async () => {
      const formData = new FormData();

      const request = new Request("http://localhost:3000/login", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.identifier).toBe("Enter your username or email");
      expect(data.errors.password).toBe("Password is required");
    });
  });

  describe("action: username or email", () => {
    async function submit(fields: Record<string, string>) {
      const form = new UndiciFormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      const request = new UndiciRequest("http://localhost:3000/login", { method: "POST", body: form });
      return action({ request, context: { cloudflare: { env: null } }, params: {} } as any);
    }

    it("signs in with the username", async () => {
      const username = `chef_${faker.string.alphanumeric(8).toLowerCase()}`;
      await createUser(db, `${username}@example.com`, username, "correct-horse-1");
      const response = await submit({ identifier: username, password: "correct-horse-1" });
      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(302);
    });

    it("signs in with the email, case-insensitively", async () => {
      const username = `chef_${faker.string.alphanumeric(8).toLowerCase()}`;
      await createUser(db, `${username}@example.com`, username, "correct-horse-1");
      const response = await submit({ identifier: `${username.toUpperCase()}@EXAMPLE.COM`, password: "correct-horse-1" });
      expect((response as Response).status).toBe(302);
    });

    it("still accepts the legacy email field", async () => {
      const username = `chef_${faker.string.alphanumeric(8).toLowerCase()}`;
      await createUser(db, `${username}@example.com`, username, "correct-horse-1");
      const response = await submit({ email: `${username}@example.com`, password: "correct-horse-1" });
      expect((response as Response).status).toBe(302);
    });

    it("links this browser's pending Apple ID to the account a password sign-in lands on", async () => {
      const { createPendingAppleLink, rememberPendingAppleLink } = await import("~/lib/pending-apple-link.server");
      const username = `chef_${faker.string.alphanumeric(8).toLowerCase()}`;
      const chef = await createUser(db, `${username}@example.com`, username, "correct-horse-1");
      const link = await createPendingAppleLink(db, { appleSub: "apple-sub-pending-login", providerUsername: null });
      const pendingCookie = (await rememberPendingAppleLink(null, new Request("http://localhost:3000/login"), link)).split(";")[0];
      const form = new UndiciFormData();
      form.set("identifier", username);
      form.set("password", "correct-horse-1");
      const request = new UndiciRequest("http://localhost:3000/login", { method: "POST", body: form, headers: { Cookie: pendingCookie } });

      const response = await action({ request, context: { cloudflare: { env: null } }, params: {} } as any) as Response;

      expect(response.status).toBe(302);
      expect(response.headers.get("Set-Cookie")).toContain("__apple_pending=;");
      await expect(db.oAuth.findUnique({
        where: { provider_providerUserId: { provider: "apple", providerUserId: "apple-sub-pending-login" } },
      })).resolves.toMatchObject({ userId: chef.id });
    });

    it("rejects a blank identifier", async () => {
      const { data, status } = extractResponseData(await submit({ identifier: "   ", password: "x" }));
      expect(status).toBe(400);
      expect(data.errors.identifier).toBe("Enter your username or email");
    });

    it("rejects a wrong password without saying which part was wrong", async () => {
      const username = `chef_${faker.string.alphanumeric(8).toLowerCase()}`;
      await createUser(db, `${username}@example.com`, username, "correct-horse-1");
      const { data, status } = extractResponseData(await submit({ identifier: username, password: "nope" }));
      expect(status).toBe(401);
      expect(data.errors.general).toBe("Invalid username, email, or password");
    });
  });

  describe("forgot password", () => {
    it("keeps the original destination on the reset link", async () => {
      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => ({ oauthProviders: [], passwordReset: true }) }]);
      render(<Stub initialEntries={["/login?redirectTo=%2Fshopping-list"]} />);
      expect(await screen.findByRole("link", { name: "Forgot password?" }))
        .toHaveAttribute("href", "/forgot-password?redirectTo=%2Fshopping-list");
    });
    it("offers the reset link where account mail can be sent", async () => {
      const result = await loader({
        request: new UndiciRequest("http://localhost:3000/login"),
        context: { cloudflare: { env: { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "http://localhost:3000" } } },
        params: {},
      } as any);
      expect(result).toEqual({ oauthProviders: [], passwordReset: true });

      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => ({ oauthProviders: [], passwordReset: true }) }]);
      render(<Stub initialEntries={["/login"]} />);
      expect(await screen.findByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
    });

    it("hides it where no mail can be sent", async () => {
      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => ({ oauthProviders: [], passwordReset: false }) }]);
      render(<Stub initialEntries={["/login"]} />);
      expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Forgot password?" })).toBeNull();
    });
  });

  describe("form hints", () => {
    it("names the password for autofill and keeps the way back when switching to sign up", async () => {
      const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => ({ oauthProviders: [] }) }]);
      render(<Stub initialEntries={["/login?redirectTo=%2Frecipes%2Fabc"]} />);

      expect(await screen.findByLabelText(requiredLabel("Password"))).toHaveAttribute("autocomplete", "current-password");
      expect(screen.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", "/signup?redirectTo=%2Frecipes%2Fabc");
    });
  });

  describe("component", () => {
    it("should render login form", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/login"]} />);

      expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Username or email"))).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Password"))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByText("Don't have an account?")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", "/signup");
    });

    it("should have identifier input with correct attributes and no Email field", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/login"]} />);

      const identifierInput = await screen.findByLabelText(requiredLabel("Username or email"));
      expect(identifierInput).toHaveAttribute("type", "text");
      expect(identifierInput).toHaveAttribute("name", "identifier");
      expect(identifierInput).toHaveAttribute("autocomplete", "username webauthn");
      expect(identifierInput).toHaveAttribute("autocapitalize", "none");
      expect(identifierInput).toHaveAttribute("required");
      expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
    });

    it("keeps what the user types in the uncontrolled identifier field", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/login"]} />);

      const identifierInput = await screen.findByLabelText(requiredLabel("Username or email"));
      const user = userEvent.setup();
      await user.type(identifierInput, "chef@example.com");
      expect(identifierInput).toHaveValue("chef@example.com");
    });

    it("signs in with a passkey using an identifier filled without an input event", async () => {
      // iOS Keychain and password managers can fill the field without firing
      // an event React sees; the passkey button must still use the value.
      vi.mocked(browserSupportsPasskeys).mockReturnValue(true);
      vi.mocked(authenticatePasskey).mockResolvedValue({ ok: false, error: "No passkey for this account" });
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      try {
        render(<Stub initialEntries={["/login?redirectTo=/cookbooks"]} />);

        const passkeyButton = await screen.findByRole("button", { name: "Sign in with a passkey" });
        (screen.getByLabelText(requiredLabel("Username or email")) as HTMLInputElement).value = "keychain_chef";
        await userEvent.setup().click(passkeyButton);

        expect(authenticatePasskey).toHaveBeenCalledWith("keychain_chef", "/cookbooks");
        expect(await screen.findByText("No passkey for this account")).toBeInTheDocument();
        expect(screen.queryByText(/enter your username or email above/i)).not.toBeInTheDocument();
      } finally {
        vi.mocked(browserSupportsPasskeys).mockReturnValue(false);
      }
    });

    it("should have password input with correct attributes", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/login"]} />);

      const passwordInput = await screen.findByLabelText(requiredLabel("Password"));
      expect(passwordInput).toHaveAttribute("type", "password");
      expect(passwordInput).toHaveAttribute("name", "password");
      expect(passwordInput).toHaveAttribute("required");
    });

    it("should have form with post method", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/login",
          Component: Login,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/login"]} />);

      const form = (await screen.findByRole("button", { name: "Sign in" })).closest("form");
      expect(form).toHaveAttribute("method", "post");
    });

    describe("OAuth buttons", () => {
      it("should render Google sign-in button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["google"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByRole("link", { name: /continue with google/i })).toBeInTheDocument();
      });

      it("should render Apple sign-in button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByRole("link", { name: /continue with apple/i })).toBeInTheDocument();
      });

      it("should render GitHub sign-in button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["github"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByRole("link", { name: /continue with github/i })).toBeInTheDocument();
      });

      it("should have Google button that links to Google OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["google"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        const googleLink = screen.getByRole("link", { name: /continue with google/i });
        expect(googleLink).toHaveAttribute("href", "/auth/google");
        expect(googleLink.closest("form")).toBeNull();
      });

      it("should have Apple button that links to Apple OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        const appleLink = screen.getByRole("link", { name: /continue with apple/i });
        expect(appleLink).toHaveAttribute("href", "/auth/apple");
        expect(appleLink.closest("form")).toBeNull();
      });

      it("should have GitHub button that links to GitHub OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["github"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        const githubLink = screen.getByRole("link", { name: /continue with github/i });
        expect(githubLink).toHaveAttribute("href", "/auth/github");
        expect(githubLink.closest("form")).toBeNull();
      });

      it("carries redirectTo in each OAuth link so login returns to the connector", async () => {
        const returnTo = "/oauth/authorize?client_id=abc&response_type=code&provider=google";
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["google", "github"] }),
          },
        ]);

        render(<Stub initialEntries={[`/login?redirectTo=${encodeURIComponent(returnTo)}`]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByRole("link", { name: /continue with google/i })).toHaveAttribute(
          "href",
          `/auth/google?redirectTo=${encodeURIComponent(returnTo)}`,
        );
        expect(screen.getByRole("link", { name: /continue with github/i })).toHaveAttribute(
          "href",
          `/auth/github?redirectTo=${encodeURIComponent(returnTo)}`,
        );
      });

      it("treats an explicit empty redirectTo like an absent value", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["google", "github", "apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/login?redirectTo="]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByRole("link", { name: /continue with google/i })).toHaveAttribute("href", "/auth/google");
        expect(screen.getByRole("link", { name: /continue with github/i })).toHaveAttribute("href", "/auth/github");
        expect(screen.getByRole("link", { name: /continue with apple/i })).toHaveAttribute("href", "/auth/apple");
      });

      it("should display OAuth separator between password form and OAuth buttons", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: ["google", "apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        // Look for a separator element or text that says "or" as a standalone element
        expect(screen.getByTestId("oauth-separator")).toBeInTheDocument();
        // HX Separator with its label, not a hand-rolled rule.
        expect(screen.getByTestId("oauth-separator")).toHaveAttribute("data-ouro", "separator");
        expect(screen.getByTestId("oauth-separator")).toHaveTextContent("or");
      });

      it("should hide OAuth separator and buttons when no providers are configured", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.queryByTestId("oauth-separator")).not.toBeInTheDocument();
        expect(screen.queryByRole("link", { name: /continue with google/i })).not.toBeInTheDocument();
        expect(screen.queryByRole("link", { name: /continue with apple/i })).not.toBeInTheDocument();
      });
    });

    describe("OAuth error messages", () => {
      it("should display email collision error message", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthError: "account_exists" }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByText(/an account with this email already exists/i)).toBeInTheDocument();
        expect(screen.getByText(/log in.*to link/i)).toBeInTheDocument();
      });

      it.each(["access_denied", "user_cancelled_authorize"])("says a provider sign-in was cancelled or refused: %s", async (oauthError) => {
        const Stub = createTestRoutesStub([{ path: "/login", Component: Login, loader: () => ({ oauthError }) }]);
        render(<Stub initialEntries={["/login"]} />);
        expect(await screen.findByText("That was cancelled, or the provider refused it. Nothing has changed, and you can try again.")).toBeInTheDocument();
      });

      it("should display generic OAuth error message", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthError: "oauth_error" }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });
        expect(screen.getByText(/Sign-in stopped with an answer Spoonjoy doesn't recognise/)).toBeInTheDocument();
      });
    });

    describe("component structure", () => {
      it("should use a level-one heading for the page title", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        const heading = await screen.findByRole("heading", { level: 1, name: "Sign in" });
        expect(heading).toBeInTheDocument();
        expect(heading).toHaveTextContent("Sign in");
      });

      it("should leave inline styles off the form fields", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        const { container } = render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });

        // Inputs should not have inline styles
        const inputs = container.querySelectorAll('input');
        inputs.forEach((input) => {
          expect(input).not.toHaveAttribute("style");
        });
      });

      it("should leave inline styles off the buttons", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        const { container } = render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });

        // Buttons should not have inline styles
        const buttons = container.querySelectorAll('button');
        buttons.forEach((button) => {
          expect(button).not.toHaveAttribute("style");
        });
      });

      it("should have accessible form labels", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await screen.findByRole("heading", { name: "Sign in" });

        expect(screen.getByLabelText(requiredLabel("Username or email"))).toBeInTheDocument();
        expect(screen.getByLabelText(requiredLabel("Password"))).toBeInTheDocument();
      });

      it("should display the general error returned by the action", async () => {
        const user = userEvent.setup();
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
            action: () => ({ errors: { general: "Invalid username, email, or password" } }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        await user.type(await screen.findByLabelText(requiredLabel("Username or email")), "chef_test");
        await user.type(screen.getByLabelText(requiredLabel("Password")), "wrong-password");
        await user.click(screen.getByRole("button", { name: "Sign in" }));

        // A message about the whole form shows in the alert at the top of the form.
        expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username, email, or password");
      });

      it("should display the identifier field error returned by the action", async () => {
        const user = userEvent.setup();
        const Stub = createTestRoutesStub([
          {
            path: "/login",
            Component: Login,
            loader: () => ({ oauthProviders: [] }),
            action: () => ({ errors: { identifier: "Enter your username or email" } }),
          },
        ]);

        render(<Stub initialEntries={["/login"]} />);

        const identifierInput = await screen.findByLabelText(requiredLabel("Username or email"));
        await user.type(identifierInput, "  ");
        await user.type(screen.getByLabelText(requiredLabel("Password")), "some-password");
        await user.click(screen.getByRole("button", { name: "Sign in" }));

        expect(await screen.findByText("Enter your username or email")).toBeInTheDocument();
        expect(identifierInput).toHaveAttribute("aria-invalid", "true");
        expect(identifierInput).toHaveAccessibleDescription("Enter your username or email");
        // Ouro UI's Form moves focus to the first field the action rejected.
        await waitFor(() => expect(identifierInput).toHaveFocus());
      });
    });
  });
});
