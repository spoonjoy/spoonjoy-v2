import { describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createTestRoutesStub } from "../utils";
import AccountSettings from "~/routes/account.settings";

describe("Account settings - installing Spoonjoy", () => {
  it("offers the install in the page once the browser can install it, and floats over nothing", async () => {
    const loaderData = {
      user: { id: "u1", email: "chef@example.test", username: "chef", hasPassword: true, oauthAccounts: [], photoUrl: null, passkeys: [] },
      notifications: { pushSubscribed: false, preferences: {} },
    };
    const Stub = createTestRoutesStub([{ path: "/account/settings", Component: AccountSettings, loader: () => loaderData }]);
    render(<Stub initialEntries={["/account/settings"]} />);
    await screen.findByRole("heading", { name: "Account settings" });
    expect(screen.queryByRole("heading", { name: "Install Spoonjoy" })).toBeNull();

    act(() => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve({ outcome: "dismissed" }),
      }));
    });
    const offer = screen.getByRole("heading", { name: "Install Spoonjoy" });
    expect(offer.closest(".fixed")).toBeNull();
  });
});
