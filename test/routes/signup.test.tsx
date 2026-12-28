import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub, createTestUser, requiredLabel } from "../utils";
import { db } from "~/lib/db.server";
import { loader, action, meta } from "~/routes/signup";
import Signup from "~/routes/signup";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";
import { INVITE_ONLY_MESSAGE, createServerInvite, serverAdminId, setSignupMode } from "~/lib/server-access.server";
import { D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import { SIGN_UP_MESSAGES } from "~/domains/households-and-identity";
import { NETWORK_LOST_MESSAGE } from "../helpers/flaky-d1";
import { held } from "../helpers/held";

// Local development without mail, where a password sign-up makes its account at once.
const LOCAL = { NODE_ENV: "development" };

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

describe("Signup Route", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  it("returns the signup document title", () => {
    expect(meta({} as any)).toEqual([
      { title: "Sign up - Spoonjoy" },
      { name: "description", content: "Start a free Spoonjoy kitchen and save your first recipe from a link." },
    ]);
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("shows the server owner's OpenID Connect button, with its label, only when it is configured", async () => {
      const env = {
        SPOONJOY_OIDC_ISSUER: "https://auth.example.test/application/o/spoonjoy/",
        SPOONJOY_OIDC_CLIENT_ID: "spoonjoy",
        SPOONJOY_OIDC_CLIENT_SECRET: "test-only-secret",
        SPOONJOY_OIDC_NAME: "Sign in with Authentik",
      };
      const result = await loader({ request: new UndiciRequest("http://localhost:3000/signup"), context: { cloudflare: { env } }, params: {} } as unknown as Parameters<typeof loader>[0]);
      expect(result).toEqual({ oauthProviders: ["oidc"], oidcLabel: "Sign in with Authentik" });

      const Stub = createTestRoutesStub([{ path: "/signup", Component: Signup, loader: () => result }]);
      render(<Stub initialEntries={["/signup"]} />);
      expect(await screen.findByRole("link", { name: "Sign in with Authentik" })).toHaveAttribute("href", "/auth/oidc");
    });

    it("should return configured OAuth providers when user is not logged in", async () => {
      const request = new UndiciRequest("http://localhost:3000/signup");

      const result = await loader({
        request,
        context: {
          cloudflare: {
            env: {
              APPLE_CLIENT_ID: "apple-client",
              APPLE_TEAM_ID: "team",
              APPLE_KEY_ID: "key",
              APPLE_PRIVATE_KEY: "private-key",
            },
          },
        },
        params: {},
      } as any);

      expect(result).toEqual({ oauthProviders: ["apple"] });
    });

    it("should redirect when user is already logged in", async () => {
      const session = await sessionStorage.getSession();
      const user = await db.user.create({ data: createTestUser() });
      session.set("userId", user.id);
      const setCookieHeader = await sessionStorage.commitSession(session);
      const cookieValue = setCookieHeader.split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/signup", { headers });

      await expect(
        loader({
          request,
          context: { cloudflare: { env: LOCAL } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toBe("/");
        return true;
      });
    });

    it("should return oauthError when present in URL search params", async () => {
      const request = new UndiciRequest("http://localhost:3000/signup?oauthError=account_exists");

      const result = await loader({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      expect(result).toEqual({ oauthError: "account_exists", oauthProviders: [] });
    });
  });

  describe("action", () => {
    it("returns 429 when the auth rate limiter is exhausted", async () => {
      const formData = new FormData();
      formData.set("email", "new@example.com");
      formData.set("username", "newuser");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
        headers: { "CF-Connecting-IP": "203.0.113.9" },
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

    it("should return validation errors for invalid email", async () => {
      const formData = new FormData();
      formData.set("email", "invalid-email");
      formData.set("username", "testuser");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.email).toBe("Valid email is required");
    });

    it("should return validation errors for short username", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "ab");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.username).toBe("Username must be at least 3 characters");
      // The form is filled back in from these; the password is never sent back.
      expect(data.values).toEqual({ email: "test@example.com", username: "ab" });
      expect(JSON.stringify(data)).not.toContain("Valid-Test-Password-42!");
    });

    it("should return validation errors for short password", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "testuser");
      formData.set("password", "short");
      formData.set("confirmPassword", "short");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.password).toBe("Password must be at least 8 characters");
    });

    it("refuses a 7-character password and creates the account with an 8-character one", async () => {
      const signUp = async (password: string) => {
        const formData = new FormData();
        formData.set("email", `${faker.string.alphanumeric(10)}@example.com`);
        formData.set("username", `chef_${faker.string.alphanumeric(10)}`);
        formData.set("password", password);
        formData.set("confirmPassword", password);
        return action({
          request: new Request("http://localhost:3000/signup", { method: "POST", body: formData }),
          context: { cloudflare: { env: LOCAL } },
          params: {},
        } as unknown as Parameters<typeof action>[0]);
      };

      const { data, status } = extractResponseData(await signUp("1234567"));
      expect(status).toBe(400);
      expect(data.errors.password).toBe("Password must be at least 8 characters");

      const accepted = await signUp("12345678");
      expect(accepted).toBeInstanceOf(Response);
      expect(accepted.status).toBe(302);
    });

    it("should return validation errors for mismatched passwords", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "testuser");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "different123");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.confirmPassword).toBe("Passwords do not match");
    });

    it("should return error if email already exists", async () => {
      const existingEmail = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      await createUser(db, existingEmail, username, "Valid-Test-Password-42!");

      const formData = new FormData();
      formData.set("email", existingEmail);
      formData.set("username", "newuser_" + faker.string.alphanumeric(8));
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.email).toBe("An account with this email already exists");
    });

    it("should return error if username already exists", async () => {
      const existingUsername = "existinguser_" + faker.string.alphanumeric(8);
      await createUser(db, faker.internet.email(), existingUsername, "Valid-Test-Password-42!");

      const formData = new FormData();
      formData.set("email", faker.internet.email());
      formData.set("username", existingUsername);
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.username).toBe("This username is already taken");
    });

    it("should create user and redirect on successful signup", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);

      const formData = new FormData();
      formData.set("email", email);
      formData.set("username", username);
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      // A new account with nowhere to return to lands in its own Kitchen, not the public recipe box.
      expect(response.headers.get("Location")).toBe("/");
      expect(response.headers.get("Set-Cookie")).toBeDefined();

      // Verify user was created
      const user = await db.user.findUnique({
        where: { email: email.toLowerCase() },
      });
      expect(user).not.toBeNull();
      expect(user?.username).toBe(username);
    });

    describe("username trimming and format (ui-map bug 18)", () => {
      async function signUpWithUsername(username: string) {
        const formData = new FormData();
        formData.set("email", `trim-${faker.string.alphanumeric(10)}@example.com`);
        formData.set("username", username);
        formData.set("password", "Valid-Test-Password-42!");
        formData.set("confirmPassword", "Valid-Test-Password-42!");
        return action({
          request: new Request("http://localhost:3000/signup", { method: "POST", body: formData }),
          context: { cloudflare: { env: LOCAL } },
          params: {},
        } as any);
      }

      it("stores a username typed with surrounding spaces without them", async () => {
        const username = `trimmed_${faker.string.alphanumeric(8)}`;

        const response = await signUpWithUsername(`  ${username}  `);

        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(302);
        const user = await db.user.findUnique({ where: { username } });
        expect(user?.username).toBe(username);
      });

      it("counts the length after trimming, so spaces can't pad a short username", async () => {
        const { data, status } = extractResponseData(await signUpWithUsername("  ab  "));
        expect(status).toBe(400);
        expect(data.errors.username).toBe("Username must be at least 3 characters");
      });

      it("finds a taken username even when it is typed with surrounding spaces", async () => {
        const existing = createTestUser();
        await createUser(db, existing.email, existing.username, "Valid-Test-Password-42!");

        const { data, status } = extractResponseData(await signUpWithUsername(` ${existing.username} `));
        expect(status).toBe(400);
        expect(data.errors.username).toBe("This username is already taken");
      });

      it("rejects a username with a space or a slash inside it", async () => {
        const spaced = extractResponseData(await signUpWithUsername("chef rj"));
        expect(spaced.status).toBe(400);
        expect(spaced.data.errors.username).toBe(
          "Username can only use letters, numbers, periods, underscores and hyphens",
        );

        const slashed = extractResponseData(await signUpWithUsername("chef/rj"));
        expect(slashed.status).toBe(400);
        expect(slashed.data.errors.username).toBe(
          "Username can only use letters, numbers, periods, underscores and hyphens",
        );
        expect(await db.user.count()).toBe(0);
      });

      it("finds a taken username in a different letter case", async () => {
        await createUser(db, `case-${faker.string.alphanumeric(10)}@example.com`, "Alice_Chef", "Valid-Test-Password-42!");

        const { data, status } = extractResponseData(await signUpWithUsername("alice_chef"));
        expect(status).toBe(400);
        expect(data.errors.username).toBe("This username is already taken");
      });

      it("refuses another account's ID, and any username shaped like an ID", async () => {
        const other = await db.user.create({
          data: { id: "qa-seeded-chef", email: `seeded-${faker.string.alphanumeric(10)}@example.com`, username: "qa_seeded" },
        });

        const taken = extractResponseData(await signUpWithUsername(other.id));
        expect(taken.status).toBe(400);
        expect(taken.data.errors.username).toBe("This username is already taken");

        const idShaped = extractResponseData(await signUpWithUsername("cmg1a2b3c0000d4e5f6g7h8i9"));
        expect(idShaped.status).toBe(400);
        expect(idShaped.data.errors.username).toBe("Username can't look like an account ID");
      });

      it("trims the email before checking and storing it", async () => {
        const username = `email_trim_${faker.string.alphanumeric(8)}`;
        const formData = new FormData();
        formData.set("email", "  Spaced.Chef@Example.com  ");
        formData.set("username", username);
        formData.set("password", "Valid-Test-Password-42!");
        formData.set("confirmPassword", "Valid-Test-Password-42!");

        const response = await action({
          request: new Request("http://localhost:3000/signup", { method: "POST", body: formData }),
          context: { cloudflare: { env: LOCAL } },
          params: {},
        } as any);

        expect((response as Response).status).toBe(302);
        const user = await db.user.findUnique({ where: { username } });
        expect(user?.email).toBe("spaced.chef@example.com");
      });

      it("rejects a username longer than 50 characters", async () => {
        const { data, status } = extractResponseData(await signUpWithUsername("a".repeat(51)));
        expect(status).toBe(400);
        expect(data.errors.username).toBe("Username must be at most 50 characters");
      });
    });

    it("should handle multiple validation errors at once", async () => {
      const formData = new FormData();
      formData.set("email", "");
      formData.set("username", "");
      formData.set("password", "");
      formData.set("confirmPassword", "different");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.email).toBeDefined();
      expect(data.errors.username).toBeDefined();
      expect(data.errors.password).toBeDefined();
      expect(data.errors.confirmPassword).toBeDefined();
    });

    it("should skip email existence check when email format is invalid", async () => {
      // When email is invalid, we shouldn't check database for existing email
      const formData = new FormData();
      formData.set("email", "not-an-email");
      formData.set("username", "validuser");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.email).toBe("Valid email is required");
      // No "already exists" error because we didn't check database
      expect(data.errors.email).not.toBe("An account with this email already exists");
    });

    it("should skip username existence check when username is too short", async () => {
      // When username is too short, we shouldn't check database for existing username
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "ab");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.username).toBe("Username must be at least 3 characters");
      // No "already taken" error because we didn't check database
      expect(data.errors.username).not.toBe("This username is already taken");
    });

    it("should return error for missing email", async () => {
      const formData = new FormData();
      formData.set("email", "");
      formData.set("username", "testuser");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.email).toBe("Valid email is required");
    });

    it("should return error for missing username", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.username).toBe("Username must be at least 3 characters");
    });

    it("should return error for missing password", async () => {
      const formData = new FormData();
      formData.set("email", "test@example.com");
      formData.set("username", "testuser");
      formData.set("password", "");
      formData.set("confirmPassword", "");

      const request = new Request("http://localhost:3000/signup", {
        method: "POST",
        body: formData,
      });

      const response = await action({
        request,
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any);

      const { data, status } = extractResponseData(response);
      expect(status).toBe(400);
      expect(data.errors.password).toBe("Password must be at least 8 characters");
    });
  });

  describe("form hints for people and password managers", () => {
    it("shows the username and password rules before the first submit, and names each field for autofill", async () => {
      const Stub = createTestRoutesStub([{ path: "/signup", Component: Signup, loader: () => ({ oauthProviders: [] }) }]);
      render(<Stub initialEntries={["/signup?redirectTo=%2Frecipes%2Fabc"]} />);

      const username = await screen.findByLabelText(requiredLabel("Username"));
      expect(username).toHaveAccessibleDescription(held("3 to 50 letters, numbers, periods, underscores or\u00a0hyphens."));
      expect(screen.getByLabelText(requiredLabel("Password"))).toHaveAccessibleDescription("At least 8 characters.");
      expect(screen.getByLabelText(requiredLabel("Email"))).toHaveAttribute("autocomplete", "email");
      expect(username).toHaveAttribute("autocomplete", "username");
      expect(screen.getByLabelText(requiredLabel("Password"))).toHaveAttribute("autocomplete", "new-password");
      expect(screen.getByLabelText(requiredLabel("Confirm password"))).toHaveAttribute("autocomplete", "new-password");
      // Switching to log in keeps the way back.
      expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login?redirectTo=%2Frecipes%2Fabc");
    });
  });

  describe("where a new account lands", () => {
    async function signUpAt(url: string) {
      const formData = new FormData();
      formData.set("email", `landing-${Math.random().toString(36).slice(2)}@example.com`);
      formData.set("username", `landing_${Math.random().toString(36).slice(2, 10)}`);
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");
      return action({
        request: new Request(url, { method: "POST", body: formData }),
        context: { cloudflare: { env: LOCAL } },
        params: {},
      } as any) as Promise<Response>;
    }

    it("returns to the page that sent them to sign up", async () => {
      const response = await signUpAt("http://localhost:3000/signup?redirectTo=%2Frecipes%2Fabc%3Ftab%3Dsteps");
      expect(response.headers.get("Location")).toBe("/recipes/abc?tab=steps");
      expect(response.headers.get("X-Remix-Reload-Document")).toBeNull();
    });

    it("reloads the document when returning to the connector consent screen", async () => {
      const response = await signUpAt("http://localhost:3000/signup?redirectTo=%2Foauth%2Fauthorize%3Fclient_id%3Dx");
      expect(response.headers.get("Location")).toBe("/oauth/authorize?client_id=x");
      expect(response.headers.get("X-Remix-Reload-Document")).toBe("true");
    });

    it.each(["https://evil.example/", "//evil.example/", "/\\evil.example", "recipes"])(
      "ignores an unsafe return path %s and lands in the Kitchen",
      async (redirectTo) => {
        const response = await signUpAt(`http://localhost:3000/signup?redirectTo=${encodeURIComponent(redirectTo)}`);
        expect(response.headers.get("Location")).toBe("/");
      },
    );
  });

  describe("on a self-hosted server", () => {
    const env = { SPOONJOY_SELF_HOSTED: "true" };

    async function signUpOn(serverEnv: Record<string, string> | null, query = "", invite?: string) {
      const formData = new FormData();
      formData.set("email", `chef-${faker.string.alphanumeric(10)}@example.com`.toLowerCase());
      formData.set("username", `chef_${faker.string.alphanumeric(10)}`);
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");
      if (invite) formData.set("invite", invite);
      return action({
        request: new Request(`http://localhost:3000/signup${query}`, { method: "POST", body: formData }),
        context: { cloudflare: { env: serverEnv } },
        params: {},
      } as never);
    }

    const loadSignup = (serverEnv: Record<string, string> | null, query = "") =>
      loader({ request: new UndiciRequest(`http://localhost:3000/signup${query}`), context: { cloudflare: { env: serverEnv } }, params: {} } as never);

    it("makes its first account the admin and lets it in", async () => {
      expect(await loadSignup(env)).toEqual({ oauthProviders: [] });
      const response = (await signUpOn(env)) as Response;
      expect(response.status).toBe(302);
      const [user] = await db.user.findMany();
      expect(await serverAdminId(db, env)).toBe(user.id);
    });

    it("refuses a stranger once it is invite-only, and says so before they type anything", async () => {
      await signUpOn(env);
      expect(await loadSignup(env)).toEqual({ oauthProviders: [], signupsClosed: INVITE_ONLY_MESSAGE });
      const { data: body, status } = extractResponseData(await signUpOn(env));
      expect(status).toBe(403);
      expect(body.errors.general).toBe(INVITE_ONLY_MESSAGE);
      expect(await db.user.count()).toBe(1);
    });

    it("lets one person in with an invite link, and refuses the link the second time", async () => {
      await signUpOn(env);
      const [admin] = await db.user.findMany();
      const { token } = await createServerInvite(db, admin.id);
      expect(await loadSignup(env, `?invite=${token}`)).toEqual({ oauthProviders: [], invite: token });
      expect(((await signUpOn(env, `?invite=${token}`)) as Response).status).toBe(302);
      expect(await db.user.count()).toBe(2);
      expect(await loadSignup(env, `?invite=${token}`)).toEqual({
        oauthProviders: [],
        signupsClosed: "This invite link has already been used. " + INVITE_ONLY_MESSAGE,
      });
      expect(extractResponseData(await signUpOn(env, "", token)).status).toBe(403);
    });

    it("lists the configured providers on a valid invite link, and none for a stranger", async () => {
      const oidcEnv = { ...env, SPOONJOY_OIDC_ISSUER: "https://auth.example.test", SPOONJOY_OIDC_CLIENT_ID: "spoonjoy", SPOONJOY_OIDC_CLIENT_SECRET: "test-only" };
      await signUpOn(oidcEnv);
      const [admin] = await db.user.findMany();
      const { token } = await createServerInvite(db, admin.id);
      expect(await loadSignup(oidcEnv, `?invite=${token}`)).toMatchObject({ oauthProviders: ["oidc"], invite: token });
      expect(await loadSignup(oidcEnv)).toMatchObject({ oauthProviders: [] });
    });

    it("keeps the invite when the sign-up it was for fails on a taken email", async () => {
      await signUpOn(env);
      const [admin] = await db.user.findMany();
      const { token } = await createServerInvite(db, admin.id);
      const formData = new FormData();
      formData.set("email", admin.email);
      formData.set("username", "fresh_name_123");
      formData.set("password", "Valid-Test-Password-42!");
      formData.set("confirmPassword", "Valid-Test-Password-42!");
      formData.set("invite", token);
      const result = await action({ request: new Request("http://localhost:3000/signup", { method: "POST", body: formData }), context: { cloudflare: { env } }, params: {} } as never);
      expect(extractResponseData(result).status).toBe(400);
      expect(((await signUpOn(env, "", token)) as Response).status).toBe(302);
    });

    it("lets anyone in while the admin has sign-ups open", async () => {
      await signUpOn(env);
      await setSignupMode(db, env, "open");
      expect(await loadSignup(env)).toEqual({ oauthProviders: [] });
      expect(((await signUpOn(env)) as Response).status).toBe(302);
    });
  });

  describe("on a hosted server", () => {
    const HOSTED = { SPOONJOY_EMAIL_MODE: "capture", SPOONJOY_BASE_URL: "http://localhost:3000", SPOONJOY_SIGNUPS: "invite" };
    const EMAIL = "new-cook@example.com";

    afterEach(async () => {
      vi.restoreAllMocks();
      await db.emailOutbox.deleteMany({});
    });

    function post(fields: Record<string, string>, { cookie = "", query = "", env = HOSTED as Record<string, string> | null } = {}) {
      return action({
        request: new UndiciRequest(`http://localhost:3000/signup${query}`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields).toString(),
        }),
        context: { cloudflare: { env } },
        params: {},
      } as never);
    }

    const DETAILS = { email: EMAIL, username: "new_cook", password: "Valid-Test-Password-42!", confirmPassword: "Valid-Test-Password-42!" };
    const cookieFrom = (headers: HeadersInit | undefined) => new Headers(headers).getSetCookie().find((cookie) => cookie.startsWith("__sj_sign_up="))!.split(";")[0]!;
    const problemOf = (response: unknown) => {
      const { data: body, status } = extractResponseData(response);
      return { status, errors: body.errors };
    };

    /** Submits the form, and answers the browser's cookie. */
    async function askForCode(options: Parameters<typeof post>[1] = {}) {
      const response = (await post(DETAILS, options)) as Response;
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(`/signup${options.query ?? ""}`);
      return cookieFrom(response.headers);
    }

    async function mailedCode() {
      const mail = await db.emailOutbox.findFirstOrThrow({ where: { toAddress: EMAIL }, orderBy: { createdAt: "desc" } });
      return mail.subject.slice(0, 6);
    }

    const load = (cookie: string, query = "") =>
      loader({ request: new UndiciRequest(`http://localhost:3000/signup${query}`, { headers: { Cookie: cookie } }), context: { cloudflare: { env: HOSTED } }, params: {} } as never);

    it("makes no account without the code mailed to the address", async () => {
      const cookie = await askForCode();
      expect(await db.user.count()).toBe(0);
      expect(await load(cookie)).toEqual({ oauthProviders: [], codeSentTo: EMAIL });

      const code = await mailedCode();
      const wrong = code === "000000" ? "000001" : "000000";
      expect(problemOf(await post({ step: "code", code: wrong }, { cookie }))).toEqual({ status: 400, errors: { code: SIGN_UP_MESSAGES.wrong } });
      // The right code from a browser that didn't ask for it.
      expect(problemOf(await post({ step: "code", code }))).toEqual({ status: 400, errors: { general: SIGN_UP_MESSAGES.expired } });
      expect(await db.user.count()).toBe(0);

      const response = (await post({ step: "code", code: `${code.slice(0, 3)} ${code.slice(3)}` }, { cookie })) as Response;
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/");
      expect(response.headers.getSetCookie().some((value) => value.startsWith("__sj_sign_up=;"))).toBe(true);
      const [user] = await db.user.findMany();
      expect(user).toMatchObject({ email: EMAIL, username: "new_cook" });
      expect(user!.emailVerifiedAt).toBeInstanceOf(Date);
      expect(await db.serverSetting.count()).toBe(0);
      expect(await load(cookie)).toEqual({ oauthProviders: [] });
    });

    it("returns to the assistant's consent screen once the code is typed", async () => {
      const query = "?redirectTo=%2Foauth%2Fauthorize%3Fclient_id%3Dx";
      const cookie = await askForCode({ query });
      const response = (await post({ step: "code", code: await mailedCode() }, { cookie, query })) as Response;
      expect(response.headers.get("Location")).toBe("/oauth/authorize?client_id=x");
      expect(response.headers.get("X-Remix-Reload-Document")).toBe("true");
    });

    it("sends a new code when asked, and says when it can't", async () => {
      const cookie = await askForCode();
      const first = await mailedCode();
      await db.emailOutbox.deleteMany({});
      const resent = (await post({ step: "resend" }, { cookie })) as unknown as { data: unknown; init: ResponseInit };
      expect(resent.data).toEqual({ codeSent: true });
      expect(cookieFrom(resent.init.headers)).toBe(cookie);
      const second = await mailedCode();
      if (first !== second) expect(problemOf(await post({ step: "code", code: first }, { cookie })).errors.code).toBe(SIGN_UP_MESSAGES.wrong);
      expect(((await post({ step: "code", code: second }, { cookie })) as Response).status).toBe(302);
      expect(problemOf(await post({ step: "resend" }, { cookie }))).toEqual({ status: 400, errors: { general: SIGN_UP_MESSAGES.expired } });
    });

    it("goes back to the form with what was typed, or an empty one when the code had expired", async () => {
      const cookie = await askForCode();
      const changed = (await post({ step: "change" }, { cookie })) as unknown as { data: unknown; init: ResponseInit };
      expect(changed.data).toEqual({ values: { email: EMAIL, username: "new_cook" } });
      expect(cookieFrom(changed.init.headers)).toBe("__sj_sign_up=");
      expect(await load(cookie)).toEqual({ oauthProviders: [] });
      expect(((await post({ step: "change" }, { cookie })) as unknown as { data: unknown }).data).toEqual({ values: undefined });
    });

    it("says so when mail isn't set up, or an address has had its codes for the day", async () => {
      expect(problemOf(await post(DETAILS, { env: null }))).toEqual({ status: 503, errors: { general: SIGN_UP_MESSAGES.unavailable } });
      for (let sent = 0; sent < 5; sent++) await askForCode();
      expect(problemOf(await post(DETAILS))).toEqual({ status: 429, errors: { general: SIGN_UP_MESSAGES.address } });
      expect(await db.user.count()).toBe(0);
    });

    it("answers a retryable 503 at either step while the database is unavailable, and passes on any other failure", async () => {
      const lost = () => Promise.reject(new Error(NETWORK_LOST_MESSAGE));
      const create = vi.spyOn(db.signUpCode, "create").mockImplementation(lost as never);
      const busy = (await post(DETAILS)) as unknown as { data: { errors: { general: string }; values: unknown }; init: ResponseInit };
      expect(busy.init.status).toBe(503);
      expect(new Headers(busy.init.headers).get("Retry-After")).toBe("1");
      expect(busy.data).toEqual({ errors: { general: D1_WRITE_UNAVAILABLE_MESSAGE }, values: { email: EMAIL, username: "new_cook" } });
      create.mockRejectedValue(new Error("disk full"));
      await expect(post(DETAILS)).rejects.toThrow("disk full");
      create.mockRestore();

      const cookie = await askForCode();
      const code = await mailedCode();
      const createUserRow = vi.spyOn(db.user, "create").mockImplementation(lost as never);
      expect(problemOf(await post({ step: "code", code }, { cookie }))).toEqual({ status: 503, errors: { general: D1_WRITE_UNAVAILABLE_MESSAGE } });
      createUserRow.mockRejectedValue(new Error("disk full"));
      await expect(post({ step: "code", code }, { cookie })).rejects.toThrow("disk full");
      createUserRow.mockRestore();
      expect(((await post({ step: "code", code }, { cookie })) as Response).status).toBe(302);
    });
  });

  describe("the code step", () => {
    const steps: Array<Record<string, FormDataEntryValue>> = [];
    function renderStep(answer: unknown) {
      steps.length = 0;
      const Stub = createTestRoutesStub([{
        path: "/signup",
        Component: Signup,
        loader: () => ({ oauthProviders: ["google"], codeSentTo: "new-cook@example.com" }),
        action: async ({ request }: { request: Request }) => {
          steps.push(Object.fromEntries(await request.formData()));
          return answer;
        },
      }]);
      render(<Stub initialEntries={["/signup"]} />);
    }

    it("asks for the code in place of the form, and shows a wrong one under its field", async () => {
      renderStep({ errors: { code: SIGN_UP_MESSAGES.wrong } });
      expect(await screen.findByRole("heading", { level: 1, name: "Check your email" })).toBeInTheDocument();
      expect(screen.getByText(/We sent a 6-digit code to new-cook@example.com/)).toBeInTheDocument();
      expect(screen.queryByLabelText(requiredLabel("Email"))).not.toBeInTheDocument();
      const field = screen.getByLabelText(requiredLabel("Code"));
      expect(field).toHaveAttribute("autocomplete", "one-time-code");
      await userEvent.type(field, "123456");
      await userEvent.click(screen.getByRole("button", { name: "Create account" }));
      expect(await screen.findByText(SIGN_UP_MESSAGES.wrong)).toBeInTheDocument();
      expect(steps).toEqual([{ step: "code", code: "123456" }]);
    });

    it("sends a new code, and goes back to change the details", async () => {
      renderStep({ codeSent: true });
      await userEvent.click(await screen.findByRole("button", { name: "Send a new code" }));
      expect(await screen.findByText("A new code is on its way.")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Change my details" }));
      await waitFor(() => expect(steps).toEqual([{ step: "resend" }, { step: "change" }]));
    });
  });

  describe("component", () => {
    it("shows an invite-only server's message in place of the form", async () => {
      const Stub = createTestRoutesStub([
        { path: "/signup", Component: Signup, loader: () => ({ oauthProviders: [], signupsClosed: INVITE_ONLY_MESSAGE }) },
      ]);
      render(<Stub initialEntries={["/signup"]} />);
      expect(await screen.findByText(INVITE_ONLY_MESSAGE)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Sign up" })).not.toBeInTheDocument();
    });

    it("explains an invite-only server when a provider's sign-in comes back refused", async () => {
      const Stub = createTestRoutesStub([
        { path: "/signup", Component: Signup, loader: () => ({ oauthProviders: [], oauthError: "signups_closed" }) },
      ]);
      render(<Stub initialEntries={["/signup?oauthError=signups_closed"]} />);
      expect(await screen.findByText(INVITE_ONLY_MESSAGE)).toBeInTheDocument();
    });

    it("offers the server's sign-in providers on an invite link, carrying the invite to them", async () => {
      const Stub = createTestRoutesStub([
        { path: "/signup", Component: Signup, loader: () => ({ oauthProviders: ["oidc"], oidcLabel: "Kitchen sign-in", invite: "invite-token" }) },
      ]);
      render(<Stub initialEntries={["/signup?invite=invite-token"]} />);
      const href = new URL((await screen.findByRole("link", { name: "Kitchen sign-in" })).getAttribute("href")!, "http://localhost");
      expect(href.pathname).toBe("/auth/oidc");
      expect(href.searchParams.get("invite")).toBe("invite-token");
      expect(href.searchParams.get("failureRedirect")).toBe("/signup?invite=invite-token");
    });

    it("sends the invite with the form when opened from an invite link", async () => {
      const Stub = createTestRoutesStub([
        { path: "/signup", Component: Signup, loader: () => ({ oauthProviders: [], invite: "invite-token" }) },
      ]);
      const { container } = render(<Stub initialEntries={["/signup?invite=invite-token"]} />);
      expect(await screen.findByText("You're invited to this Spoonjoy server.")).toBeInTheDocument();
      expect(container.querySelector('input[name="invite"]')).toHaveValue("invite-token");
    });

    it("should render signup form", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      expect(await screen.findByRole("heading", { name: "Sign up" })).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Email"))).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Username"))).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Password"))).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Confirm password"))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Sign up" })).toBeInTheDocument();
      // Sign-up uses its own marketing voice, not the /login "Kitchen sign-in" copy.
      expect(screen.getByText("New kitchen")).toBeInTheDocument();
      expect(screen.queryByText("Kitchen sign-in")).not.toBeInTheDocument();
    });

    it("should have correct form field attributes", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      const emailInput = await screen.findByLabelText(requiredLabel("Email"));
      expect(emailInput).toHaveAttribute("type", "email");
      expect(emailInput).toHaveAttribute("name", "email");
      expect(emailInput).toBeRequired();

      const usernameInput = screen.getByLabelText(requiredLabel("Username"));
      expect(usernameInput).toHaveAttribute("type", "text");
      expect(usernameInput).toHaveAttribute("name", "username");
      expect(usernameInput).toBeRequired();
      // No minLength: a short username reaches the action, which answers with the app's message.
      expect(usernameInput).not.toHaveAttribute("minLength");

      const passwordInput = screen.getByLabelText(requiredLabel("Password"));
      expect(passwordInput).toHaveAttribute("type", "password");
      expect(passwordInput).toHaveAttribute("name", "password");
      expect(passwordInput).toBeRequired();
      expect(passwordInput).not.toHaveAttribute("minLength");

      const confirmPasswordInput = screen.getByLabelText(requiredLabel("Confirm password"));
      expect(confirmPasswordInput).toHaveAttribute("type", "password");
      expect(confirmPasswordInput).toHaveAttribute("name", "confirmPassword");
      expect(confirmPasswordInput).toBeRequired();
    });

    it("sends a short username, a short password or a mismatched confirmation to the server and shows its messages", async () => {
      // The fields carry no minlength, so the browser lets a short username or password through
      // and the action's own messages show under the fields.
      const user = userEvent.setup();
      let submissions = 0;
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
          action: () => {
            submissions += 1;
            return {
              errors: {
                username: "Username must be at least 3 characters",
                password: "Password must be at least 8 characters",
                confirmPassword: "Passwords do not match",
              },
            };
          },
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      const form = (await screen.findByRole("button", { name: "Sign up" })).closest("form");
      expect(form).toHaveAttribute("novalidate");

      await user.type(screen.getByLabelText(requiredLabel("Email")), "new-cook@example.com");
      await user.type(screen.getByLabelText(requiredLabel("Username")), "ab");
      await user.type(screen.getByLabelText(requiredLabel("Password")), "short");
      await user.type(screen.getByLabelText(requiredLabel("Confirm password")), "other");
      await user.click(screen.getByRole("button", { name: "Sign up" }));

      expect(await screen.findByText("Username must be at least 3 characters")).toBeInTheDocument();
      expect(screen.getByText("Password must be at least 8 characters")).toBeInTheDocument();
      expect(screen.getByText("Passwords do not match")).toBeInTheDocument();
      expect(submissions).toBe(1);
      // Screen readers get the same message: each field is marked invalid and described by it.
      expect(screen.getByLabelText(requiredLabel("Username"))).toHaveAttribute("aria-invalid", "true");
      // The rule shown up front stays in the description, followed by what went wrong.
      expect(screen.getByLabelText(requiredLabel("Username"))).toHaveAccessibleDescription(
        held("3 to 50 letters, numbers, periods, underscores or\u00a0hyphens. Username must be at least 3 characters"),
      );
      expect(screen.getByLabelText(requiredLabel("Password"))).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText(requiredLabel("Password"))).toHaveAccessibleDescription(
        "At least 8 characters. Password must be at least 8 characters",
      );
      expect(screen.getByLabelText(requiredLabel("Confirm password"))).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText(requiredLabel("Confirm password"))).toHaveAccessibleDescription("Passwords do not match");
      expect(screen.getByLabelText(requiredLabel("Email"))).not.toHaveAttribute("aria-invalid", "true");
      // The fields keep what was typed, so the user corrects them instead of starting over.
      expect(screen.getByLabelText(requiredLabel("Email"))).toHaveValue("new-cook@example.com");
      expect(screen.getByLabelText(requiredLabel("Username"))).toHaveValue("ab");
      // Focus moves to the first field the server rejected, as the browser's own check does.
      await waitFor(() => expect(screen.getByLabelText(requiredLabel("Username"))).toHaveFocus());
    });

    it("stops an empty required field in the browser, with the message under the field", async () => {
      const user = userEvent.setup();
      let submissions = 0;
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
          action: () => {
            submissions += 1;
            return null;
          },
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      await user.type(await screen.findByLabelText(requiredLabel("Email")), "new-cook@example.com");
      await user.click(screen.getByRole("button", { name: "Sign up" }));

      const username = screen.getByLabelText(requiredLabel("Username"));
      await waitFor(() => expect(username).toHaveAttribute("aria-invalid", "true"));
      expect(username).toHaveFocus();
      expect(submissions).toBe(0);
    });

    it("marks a rejected email and moves focus to it, ahead of the other fields", async () => {
      const user = userEvent.setup();
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
          action: () => ({
            errors: {
              email: "Valid email is required",
              username: "Username must be at least 3 characters",
            },
            values: { email: "cook@nowhere", username: "ab" },
          }),
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      // An address the browser accepts and the action rejects.
      await user.type(await screen.findByLabelText(requiredLabel("Email")), "cook@nowhere");
      await user.type(screen.getByLabelText(requiredLabel("Username")), "ab");
      await user.type(screen.getByLabelText(requiredLabel("Password")), "Valid-Test-Password-42!");
      await user.type(screen.getByLabelText(requiredLabel("Confirm password")), "Valid-Test-Password-42!");
      await user.click(screen.getByRole("button", { name: "Sign up" }));

      expect(await screen.findByText("Valid email is required")).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Email"))).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByLabelText(requiredLabel("Email"))).toHaveAccessibleDescription("Valid email is required");
      await waitFor(() => expect(screen.getByLabelText(requiredLabel("Email"))).toHaveFocus());
    });

    it("fills in the email and username the server sent back after a full-page submit", async () => {
      // Before hydration the form posts natively and the page is rendered afresh from the
      // action's answer; the typed email and username come back as default values.
      const Stub = createTestRoutesStub([
        {
          id: "signup",
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(
        <Stub
          initialEntries={["/signup"]}
          hydrationData={{
            loaderData: { signup: { oauthProviders: [] } },
            actionData: {
              signup: {
                errors: { username: "Username must be at least 3 characters" },
                values: { email: "new-cook@example.com", username: "ab" },
              },
            },
          }}
        />,
      );

      expect(await screen.findByText("Username must be at least 3 characters")).toBeInTheDocument();
      expect(screen.getByLabelText(requiredLabel("Email"))).toHaveValue("new-cook@example.com");
      expect(screen.getByLabelText(requiredLabel("Username"))).toHaveValue("ab");
      expect(screen.getByLabelText(requiredLabel("Password"))).toHaveValue("");
      // A page that loads with errors leaves focus where the browser put it; Ouro UI's Form moves
      // focus only when an answer arrives on a page already open.
      expect(screen.getByLabelText(requiredLabel("Username"))).not.toHaveFocus();
    });

    it("should have login link", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/signup",
          Component: Signup,
          loader: () => ({ oauthProviders: [] }),
        },
      ]);

      render(<Stub initialEntries={["/signup"]} />);

      await screen.findByRole("heading", { name: "Sign up" });
      expect(screen.getByText("Already have an account?")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
    });

    describe("OAuth buttons", () => {
      it("should render Google sign-up button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["google"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByRole("link", { name: /continue with google/i })).toBeInTheDocument();
      });

      it("should render Apple sign-up button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByRole("link", { name: /continue with apple/i })).toBeInTheDocument();
      });

      it("should render GitHub sign-up button", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["github"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByRole("link", { name: /continue with github/i })).toBeInTheDocument();
      });

      it("should have Google button that links to Google OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["google"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        const googleLink = screen.getByRole("link", { name: /continue with google/i });
        expect(googleLink).toHaveAttribute("href", "/auth/google");
        expect(googleLink.closest("form")).toBeNull();
      });

      it("should have Apple button that links to Apple OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        const appleLink = screen.getByRole("link", { name: /continue with apple/i });
        expect(appleLink).toHaveAttribute("href", "/auth/apple");
        expect(appleLink.closest("form")).toBeNull();
      });

      it("should have GitHub button that links to GitHub OAuth initiation route", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["github"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        const githubLink = screen.getByRole("link", { name: /continue with github/i });
        expect(githubLink).toHaveAttribute("href", "/auth/github");
        expect(githubLink.closest("form")).toBeNull();
      });

      it("carries redirectTo in the OAuth link so signup returns to the connector", async () => {
        const returnTo = "/oauth/authorize?client_id=abc&response_type=code";
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["apple"] }),
          },
        ]);

        render(<Stub initialEntries={[`/signup?redirectTo=${encodeURIComponent(returnTo)}`]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByRole("link", { name: /continue with apple/i })).toHaveAttribute(
          "href",
          `/auth/apple?redirectTo=${encodeURIComponent(returnTo)}`,
        );
      });

      it("treats an explicit empty redirectTo like an absent value", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["google", "github", "apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup?redirectTo="]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByRole("link", { name: /continue with google/i })).toHaveAttribute("href", "/auth/google");
        expect(screen.getByRole("link", { name: /continue with github/i })).toHaveAttribute("href", "/auth/github");
        expect(screen.getByRole("link", { name: /continue with apple/i })).toHaveAttribute("href", "/auth/apple");
      });

      it("should display OAuth separator between password form and OAuth buttons", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: ["google", "apple"] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        // Look for a separator element that says "or" as a standalone element
        expect(screen.getByTestId("oauth-separator")).toBeInTheDocument();
        // HX Separator with its label, not a hand-rolled rule.
        expect(screen.getByTestId("oauth-separator")).toHaveAttribute("data-ouro", "separator");
        expect(screen.getByTestId("oauth-separator")).toHaveTextContent("or");
      });

      it("should hide OAuth separator and buttons when no providers are configured", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.queryByTestId("oauth-separator")).not.toBeInTheDocument();
        expect(screen.queryByRole("link", { name: /continue with google/i })).not.toBeInTheDocument();
        expect(screen.queryByRole("link", { name: /continue with apple/i })).not.toBeInTheDocument();
      });
    });

    describe("OAuth error messages", () => {
      it("should display email collision error message when redirected from OAuth", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthError: "account_exists" }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByText(/an account with this email already exists/i)).toBeInTheDocument();
        expect(screen.getByText(/log in.*to link/i)).toBeInTheDocument();
      });

      it("should display generic OAuth error message", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthError: "oauth_error" }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });
        expect(screen.getByText(/Sign-in stopped with an answer Spoonjoy doesn't recognise/)).toBeInTheDocument();
      });
    });

    describe("component structure", () => {
      it("should use a level-one heading for the page title", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        const heading = await screen.findByRole("heading", { level: 1, name: "Sign up" });
        expect(heading).toBeInTheDocument();
        expect(heading).toHaveTextContent("Sign up");
      });

      it("should leave inline styles off the form fields", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        const { container } = render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });

        // Inputs should not have inline styles
        const inputs = container.querySelectorAll('input');
        inputs.forEach((input) => {
          expect(input).not.toHaveAttribute("style");
        });
      });

      it("should leave inline styles off the buttons", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        const { container } = render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });

        // Buttons should not have inline styles
        const buttons = container.querySelectorAll('button');
        buttons.forEach((button) => {
          expect(button).not.toHaveAttribute("style");
        });
      });

      it("should have accessible form labels", async () => {
        const Stub = createTestRoutesStub([
          {
            path: "/signup",
            Component: Signup,
            loader: () => ({ oauthProviders: [] }),
          },
        ]);

        render(<Stub initialEntries={["/signup"]} />);

        await screen.findByRole("heading", { name: "Sign up" });

        expect(screen.getByLabelText(requiredLabel("Email"))).toBeInTheDocument();
        expect(screen.getByLabelText(requiredLabel("Username"))).toBeInTheDocument();
        expect(screen.getByLabelText(requiredLabel("Password"))).toBeInTheDocument();
        expect(screen.getByLabelText(requiredLabel("Confirm password"))).toBeInTheDocument();
      });
    });
  });
});
