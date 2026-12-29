import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub } from "../utils";
import AccountSettings from "~/routes/account.settings";

describe("Account settings - a self-hosted server's single sign-on", () => {
  it("shows the account's OpenID Connect link among the connected accounts", async () => {
    const loaderData = {
      user: {
        id: "u1",
        email: "owner@example.test",
        username: "owner",
        hasPassword: false,
        oauthAccounts: [{ provider: "oidc:https://auth.example.test/realms/kitchen", providerUsername: "owner-at-keycloak" }],
        photoUrl: null,
        passkeys: [],
      },
      notifications: { pushSubscribed: false, preferences: {} },
    };
    const Stub = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: () => loaderData }]);
    render(<Stub initialEntries={["/account/settings"]} />);

    const section = await screen.findByTestId("oauth-providers-section");
    const row = within(section).getByTestId("single-sign-on-account");
    expect(within(row).getByText("Single sign-on")).toBeInTheDocument();
    expect(within(row).getByText("owner-at-keycloak")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Link Google" })).toBeInTheDocument();
  });

  it.each([
    { providers: ["oidc:https://auth.example.test/realms/kitchen"], passkeys: [], left: "single sign-on" },
    { providers: ["oidc:https://auth.example.test/realms/kitchen", "google"], passkeys: [], left: "Google or single sign-on" },
    { providers: [], passkeys: [{ id: "p1", name: "Phone", transports: null, createdAt: "2026-11-20T10:00:00.000Z" }], left: "a passkey" },
  ])("says removing the password leaves $left", async ({ providers, passkeys, left }) => {
    const loaderData = {
      user: {
        id: "u1",
        email: "owner@example.test",
        username: "owner",
        hasPassword: true,
        oauthAccounts: providers.map((provider) => ({ provider, providerUsername: "owner" })),
        photoUrl: null,
        passkeys,
      },
      notifications: { pushSubscribed: false, preferences: {} },
    };
    const Stub = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: () => loaderData }]);
    render(<Stub initialEntries={["/account/settings"]} />);

    await userEvent.click(await screen.findByRole("button", { name: /remove password/i }));
    expect(await screen.findByText(/are you sure you want to remove your password/i)).toHaveTextContent(`You will only be able to sign in with ${left}.`);
  });
});
