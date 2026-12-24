import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { ColorSchemeProvider } from "~/lib/ouro/color-scheme";
import type { OAuthProvider } from "~/lib/env.server";
import { AppNavbar } from "~/components/navigation/app-navbar";

function renderNavbar(userId: string | null = null, path = "/", oauthProviders: OAuthProvider[] = [], cookingNowCount?: number, oidcLabel?: string) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <ColorSchemeProvider storageKey="spoonjoy-theme">
            <AppNavbar userId={userId} oauthProviders={oauthProviders} oidcLabel={oidcLabel} cookingNowCount={cookingNowCount} />
          </ColorSchemeProvider>
        ),
      },
    ],
    { initialEntries: [path] },
  );

  return render(
    <RouterProvider router={router} />,
  );
}

function renderNavbarWithFlags(flags: string[], userId: string | null, path: string) {
  const router = createMemoryRouter(
    [
      {
        id: "root",
        path: "*",
        loader: () => ({ flags }),
        element: (
          <ColorSchemeProvider storageKey="spoonjoy-theme">
            <AppNavbar userId={userId} />
          </ColorSchemeProvider>
        ),
      },
    ],
    { initialEntries: [path], hydrationData: { loaderData: { root: { flags } } } },
  );
  return render(<RouterProvider router={router} />);
}

describe("AppNavbar", () => {
  it("clears cached cook progress when the cook logs out", async () => {
    window.localStorage.setItem("spoonjoy-cook-progress:user:user-1:recipe-1", "{}");
    window.localStorage.setItem("spoonjoy-cook-progress:recipe-1", "{}");
    window.localStorage.setItem("spoonjoy-theme", "dark");
    const router = createMemoryRouter(
      [
        {
          path: "/logout",
          action: () => null,
          element: <p>Signed out</p>,
        },
        {
          path: "*",
          element: (
            <ColorSchemeProvider storageKey="spoonjoy-theme">
              <AppNavbar userId="user-1" />
            </ColorSchemeProvider>
          ),
        },
      ],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => {
      expect(router.state.navigation.state).toBe("idle");
    });
    expect(window.localStorage.getItem("spoonjoy-cook-progress:user:user-1:recipe-1")).toBeNull();
    expect(window.localStorage.getItem("spoonjoy-cook-progress:recipe-1")).toBeNull();
    expect(window.localStorage.getItem("spoonjoy-theme")).toBe("dark");
    window.localStorage.clear();
  });

  it("uses the real Spoonjoy mark for the desktop brand", () => {
    const { container } = renderNavbar("chef-1");

    const brandLink = screen.getByRole("link", { name: /spoonjoy/i });
    expect(brandLink).toHaveAttribute("href", "/");
    expect(within(brandLink).getByText("SPOONJOY")).toBeInTheDocument();
    expect(brandLink.closest('[data-ouro="navbar"]')).not.toBeNull();

    const mark = brandLink.querySelector("svg");
    expect(mark).toBeInTheDocument();
    expect(mark).toHaveAttribute("data-slot", "icon");
    expect(mark).toHaveAttribute("viewBox", "0 0 500 300");

    expect(container.querySelector(".sj-nav-mark")).not.toBeInTheDocument();
  });

  it("keeps the unauthenticated desktop brand on the same real mark", () => {
    const { container } = renderNavbar();

    expect(screen.getByRole("link", { name: /spoonjoy/i })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: /spoonjoy/i }).querySelector('svg[viewBox="0 0 500 300"]')).toBeInTheDocument();
    expect(container.querySelector(".sj-nav-mark")).not.toBeInTheDocument();
  });

  it("offers login as a desktop menu instead of a page-only nav link", async () => {
    renderNavbar();

    const loginButton = screen.getByRole("button", { name: "Log in" });
    expect(loginButton).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Log in" })).not.toBeInTheDocument();
  });

  it("signs in from an HX Popover with the password and signup ways in", async () => {
    renderNavbar();

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    const popover = await screen.findByRole("dialog", { name: "Sign in to SPOONJOY" });
    expect(within(popover).getByText(/OAuth is not configured here/)).toBeInTheDocument();
    expect(within(popover).getByRole("link", { name: "Use Password" })).toHaveAttribute("href", "/login");
    expect(within(popover).getByRole("link", { name: "Create Account" })).toHaveAttribute("href", "/signup");
  });

  it("keeps where a signed-out person was going in every way in", async () => {
    renderNavbar(null, "/login?redirectTo=%2Foauth%2Fauthorize%3Fclient_id%3Dc1", ["github"]);
    const query = "redirectTo=%2Foauth%2Fauthorize%3Fclient_id%3Dc1";
    expect(screen.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", `/signup?${query}`);

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    const popover = await screen.findByRole("dialog", { name: "Sign in to SPOONJOY" });
    expect(within(popover).getByRole("link", { name: "Use Password" })).toHaveAttribute("href", `/login?${query}`);
    expect(within(popover).getByRole("link", { name: "Create Account" })).toHaveAttribute("href", `/signup?${query}`);
    expect(within(popover).getByRole("link", { name: /GitHub/ })).toHaveAttribute("href", `/auth/github?${query}`);
  });

  it("labels the server's own OpenID Connect button in the sign-in popover as its owner named it", async () => {
    renderNavbar(null, "/", ["oidc"], undefined, "Sign in with Keycloak");

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    const popover = await screen.findByRole("dialog", { name: "Sign in to SPOONJOY" });
    expect(within(popover).getByRole("link", { name: "Sign in with Keycloak" })).toHaveAttribute("href", "/auth/oidc");
  });

  it("offers the configured providers in the sign-in popover", async () => {
    renderNavbar(null, "/", ["github"]);

    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    const popover = await screen.findByRole("dialog", { name: "Sign in to SPOONJOY" });
    expect(within(popover).queryByText(/OAuth is not configured here/)).not.toBeInTheDocument();
    expect(within(popover).getByRole("link", { name: /GitHub/i })).toHaveAttribute("href", expect.stringContaining("github"));
  });

  it("marks Account as the current page in account settings", () => {
    renderNavbar("chef-1", "/account/settings");

    expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute("aria-current", "page");
  });

  it("marks each link, and only it, on a page under it", () => {
    renderNavbar("chef-1", "/");
    const links = within(screen.getByRole("navigation", { name: "Main navigation" })).getAllByRole("link");
    // Kitchen's page is the home page itself; every other link's section has pages under it.
    const pages = links.map((link) => ({ label: link.textContent, path: link.getAttribute("href") === "/" ? "/" : `${link.getAttribute("href")}/page` }));
    cleanup();

    for (const { label, path } of pages) {
      const { unmount } = renderNavbar("chef-1", path);
      const nav = screen.getByRole("navigation", { name: "Main navigation" });
      const current = within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
      expect(current.map((link) => link.textContent), path).toEqual([label]);
      unmount();
    }
    expect(pages).toHaveLength(9);
  });

  it("marks no link on a page outside the bar", () => {
    renderNavbar("chef-1", "/privacy");

    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"))).toEqual([]);
    expect(screen.getByRole("link", { name: "Account" })).not.toHaveAttribute("aria-current");
  });

  it("uses clear signed-in kitchen drawer navigation", () => {
    renderNavbar("chef-1");

    expect(screen.getByRole("link", { name: "Kitchen" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "My Recipes" })).toHaveAttribute("href", "/my-recipes");
    expect(screen.getByRole("link", { name: "Saved" })).toHaveAttribute("href", "/saved-recipes");
    expect(screen.getByRole("link", { name: "Cookbooks" })).toHaveAttribute("href", "/cookbooks");
    expect(screen.getByRole("link", { name: "Plan" })).toHaveAttribute("href", "/plan");
    expect(screen.getByRole("link", { name: "Shopping List" })).toHaveAttribute("href", "/shopping-list");
    expect(screen.getByRole("link", { name: "Chefs" })).toHaveAttribute("href", "/chefs");
    expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/search");
    expect(screen.queryByRole("link", { name: "List" })).not.toBeInTheDocument();
  });

  it("lets signed-in cooks reach every public recipe from the desktop navigation", () => {
    renderNavbar("chef-1", "/recipes");

    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const recipes = within(nav).getByRole("link", { name: "Recipes", exact: true });
    expect(recipes).toHaveAttribute("href", "/recipes");
    expect(recipes).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Kitchen" })).not.toHaveAttribute("aria-current");
    expect(within(nav).getByRole("link", { name: "My Recipes" })).not.toHaveAttribute("aria-current");

    const centerLinks = within(nav).getAllByRole("link").map((link) => link.textContent);
    expect(centerLinks.slice(0, 2)).toEqual(["Kitchen", "Recipes"]);
  });

  it("puts Households beside Account, outside the page links, for every signed-in cook", () => {
    renderNavbarWithFlags([], "chef-1", "/households/household-1");

    const households = screen.getByRole("link", { name: "Households" });
    expect(households).toHaveAttribute("href", "/households");
    expect(households).toHaveAttribute("aria-current", "page");
    // An action, so the page links keep the room they fit in at 1280px.
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).queryByRole("link", { name: "Households" })).not.toBeInTheDocument();
    const account = screen.getByRole("link", { name: "Account" });
    expect(households.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The same Ouro button as Account, squared for its icon, with the base's squircle corner and none of its own.
    expect(households.getAttribute("data-ouro")).toBe(account.getAttribute("data-ouro"));
    expect(households).toHaveClass("rounded-ouro-control");
    expect(households.className).not.toMatch(/(^|\s)rounded-(full|\[)/);
  });

  it("labels the Households icon with a Households tooltip when a pointer rests on it", async () => {
    renderNavbarWithFlags([], "chef-1", "/");
    const households = screen.getByRole("link", { name: "Households" });
    fireEvent.pointerEnter(households, { pointerType: "mouse" });
    const tooltip = await waitFor(() => {
      const found = document.querySelector('[data-ouro="tooltip"]');
      expect(found).not.toBeNull();
      return found!;
    }, { timeout: 2000 });
    expect(tooltip).toHaveTextContent("Households");
  });

  it("leaves Households out of the bar for signed-out visitors", () => {
    renderNavbarWithFlags([], null, "/");
    expect(screen.queryByRole("link", { name: "Households" })).not.toBeInTheDocument();
  });

  it("keeps Recipes unmarked on the kitchen home page", () => {
    renderNavbar("chef-1", "/");

    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("link", { name: "Recipes", exact: true })).not.toHaveAttribute("aria-current");
    expect(within(nav).getByRole("link", { name: "Kitchen" })).toHaveAttribute("aria-current", "page");
  });

  it("shows the Cooking pill, signed in or out, only with something in progress", () => {
    const { unmount } = renderNavbar("user-1", "/recipes", [], 3);
    expect(screen.getByRole("link", { name: "Cooking · 3" })).toHaveAttribute("href", "/#cooking-now");
    unmount();

    const signedOut = renderNavbar(null, "/", [], 1);
    expect(screen.getByRole("link", { name: "Cooking · 1" })).toBeInTheDocument();
    signedOut.unmount();

    renderNavbar("user-1");
    expect(screen.queryByTestId("cooking-now-pill")).toBeNull();
  });
});
