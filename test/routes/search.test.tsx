import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useNavigate } from "react-router";
import { renderToString } from "react-dom/server";
import { faker } from "@faker-js/faker";
import { db } from "~/lib/db.server";
import Search, { loader, meta } from "~/routes/search";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRoutesStub, createTestUser, getOrCreateIngredientRef } from "../utils";

async function createSessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

async function createSearchUser(usernamePrefix: string) {
  return db.user.create({
    data: {
      ...createTestUser(),
      username: `${usernamePrefix}_${faker.string.alphanumeric(8).toLowerCase()}`,
    },
  });
}

describe("Search Route", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("returns full-text results with private shopping-list items for the signed-in owner", async () => {
      const user = await createSearchUser("tomato_searcher");
      const recipe = await db.recipe.create({
        data: {
          title: "Tomato Table Sauce",
          description: "A searchable sauce",
          chefId: user.id,
        },
      });
      const cookbook = await db.cookbook.create({ data: { title: "Tomato Nights", authorId: user.id } });
      await db.recipeInCookbook.create({ data: { cookbookId: cookbook.id, recipeId: recipe.id, addedById: user.id } });
      const list = await db.shoppingList.create({ data: { authorId: user.id } });
      const ingredientRef = await getOrCreateIngredientRef(db, "tomato paste");
      const item = await db.shoppingListItem.create({
        data: {
          shoppingListId: list.id,
          ingredientRefId: ingredientRef.id,
          categoryKey: "pantry",
        },
      });

      const headers = new Headers({ Cookie: await createSessionCookie(user.id) });
      const request = new UndiciRequest("http://localhost:3000/search?q=tomato&scope=all", { headers });
      const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result).toMatchObject({ query: "tomato", scope: "all", isAuthenticated: true });
      expect(result.results.map((searchResult) => searchResult.id)).toEqual(
        expect.arrayContaining([recipe.id, cookbook.id, user.id, item.id])
      );
      expect(result.results.find((searchResult) => searchResult.id === item.id)).toMatchObject({
        type: "shopping-list-item",
        title: "tomato paste",
      });
    });

    it("normalizes unauthenticated shopping-list searches to an empty private result set", async () => {
      const user = await createSearchUser("private_searcher");
      const list = await db.shoppingList.create({ data: { authorId: user.id } });
      const ingredientRef = await getOrCreateIngredientRef(db, "milk");
      await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: ingredientRef.id } });

      const request = new UndiciRequest("http://localhost:3000/search?q=milk&scope=shopping");
      const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result).toEqual({
        query: "milk",
        scope: "shopping-list",
        isAuthenticated: false,
        results: [],
      });
    });

    it("treats a comma query as a pantry query: any term matches, more matched terms rank first", async () => {
      const user = await createSearchUser("pantry_searcher");
      const soup = await db.recipe.create({ data: { title: "Roasted Tomato Soup", chefId: user.id } });
      const rice = await db.recipe.create({ data: { title: "Lemon Herb Rice", chefId: user.id } });
      const both = await db.recipe.create({ data: { title: "Tomato Lemon Salad", chefId: user.id } });
      await db.recipe.create({ data: { title: "Miso Glazed Salmon", chefId: user.id } });

      const request = new UndiciRequest("http://localhost:3000/search?q=tomato%2C+lemon&scope=recipes");
      const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result.query).toBe("tomato, lemon");
      const ids = result.results.map((searchResult) => searchResult.id);
      expect(ids[0]).toBe(both.id);
      expect(ids.slice(1).sort()).toEqual([soup.id, rice.id].sort());
    });

    it("defaults empty query and scope parameters", async () => {
      const request = new UndiciRequest("http://localhost:3000/search");
      const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result).toMatchObject({
        query: "",
        scope: "all",
        isAuthenticated: false,
      });
    });
  });

  describe("meta", () => {
    it("returns search metadata", () => {
      expect(meta({} as any)).toEqual([
        { title: "Search Spoonjoy" },
        { name: "description", content: "Search Spoonjoy recipes, cookbooks, chefs, and private shopping list items." },
      ]);
    });
  });

  describe("component", () => {
    it("renders search chrome, scope navigation, and the empty starting state", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: Search,
          loader: () => ({ query: "", scope: "all", isAuthenticated: false, results: [] }),
        },
      ]);

      render(<Stub initialEntries={["/search"]} />);

      expect(await screen.findByRole("heading", { name: /find the thing you meant to cook/i })).toBeInTheDocument();
      expect(screen.getByRole("searchbox")).toHaveAttribute("name", "q");
      expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
      expect(screen.getByText("Recently searchable")).toBeInTheDocument();
      expect(screen.getByText("0 results")).toBeInTheDocument();
      expect(screen.getByText(/Shopping List results are private/i)).toBeInTheDocument();
      expect(screen.getByText(/Try searching by ingredient/i)).toBeInTheDocument();
      expect(screen.getByText("No matches yet")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Recipes" })).toHaveAttribute("href", "/search?scope=recipes");
      // Quick filters sits inside root.tsx's <main>, so it can't be an <aside>
      // (complementary landmark) without nesting inside another landmark
      // (landmark-complementary-is-top-level); it renders as a plain container instead.
      expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
      expect(screen.getByText("Quick filters")).toBeInTheDocument();
      // The scope switcher is in-page navigation, so it's a labelled <nav> rather than an
      // <aside> or a bare <div>.
      const scopeNav = screen.getByRole("navigation", { name: "Search scope" });
      expect(screen.getByRole("heading", { name: "Everything" })).toBeInTheDocument();
      for (const link of within(scopeNav).getAllByRole("link")) {
        expect(link).toHaveAttribute("data-ouro-control", "tabs");
      }
      expect(within(scopeNav).getByRole("link", { name: "Recipes" })).toHaveAttribute(
        "href",
        "/search?scope=recipes",
      );
    });

    it("runs the scopes in a row above the results on a screen too narrow to set them beside", async () => {
      // 640px wide or more, where Ouro UI's Tabs would stand a column of tabs, and under 64rem, where Search stacks its
      // scopes above its results (an iPad mini held upright, or the right page of an open Duo).
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(min-width: 640px)",
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }));
      try {
        const Stub = createTestRoutesStub([
          {
            path: "/search",
            Component: Search,
            loader: () => ({ query: "lemon", scope: "all", isAuthenticated: true, results: [] }),
          },
        ]);

        render(<Stub initialEntries={["/search?q=lemon"]} />);

        const scopeNav = await screen.findByRole("navigation", { name: "Search scope" });
        expect(scopeNav.closest('[data-slot="tabs"]')).toHaveAttribute("data-orientation", "horizontal");
        // The row takes the app's scope bar labels, so all five fit a phone's width or a Duo's page.
        expect(within(scopeNav).getAllByRole("link").map((link) => link.textContent)).toEqual(["All", "Recipes", "Books", "Chefs", "Shopping"]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("keeps the search box in step with the results across Back and Forward", async () => {
      function SearchWithHistory() {
        const navigate = useNavigate();
        return (
          <>
            <button type="button" onClick={() => navigate(-1)}>History back</button>
            <button type="button" onClick={() => navigate(1)}>History forward</button>
            <Search />
          </>
        );
      }
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: SearchWithHistory,
          loader: ({ request }: { request: Request }) => ({
            query: new URL(request.url).searchParams.get("q") ?? "",
            scope: "all",
            isAuthenticated: false,
            results: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/search?q=lemon"]} />);

      expect(await screen.findByRole("heading", { name: 'Results for "lemon"' })).toBeInTheDocument();
      const box = screen.getByLabelText("Search terms") as HTMLInputElement;
      expect(box.value).toBe("lemon");
      expect(box).toHaveAttribute("autocomplete", "off");

      fireEvent.change(box, { target: { value: "saffron" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      expect(await screen.findByRole("heading", { name: 'Results for "saffron"' })).toBeInTheDocument();
      expect((screen.getByLabelText("Search terms") as HTMLInputElement).value).toBe("saffron");

      fireEvent.click(screen.getByRole("button", { name: "History back" }));
      expect(await screen.findByRole("heading", { name: 'Results for "lemon"' })).toBeInTheDocument();
      expect((screen.getByLabelText("Search terms") as HTMLInputElement).value).toBe("lemon");

      fireEvent.click(screen.getByRole("button", { name: "History forward" }));
      expect(await screen.findByRole("heading", { name: 'Results for "saffron"' })).toBeInTheDocument();
      expect((screen.getByLabelText("Search terms") as HTMLInputElement).value).toBe("saffron");
    });

    it("leaves text typed into the box alone until the page navigates", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: Search,
          loader: () => ({ query: "lemon", scope: "all", isAuthenticated: false, results: [] }),
        },
      ]);

      const { rerender } = render(<Stub initialEntries={["/search?q=lemon"]} />);
      const box = (await screen.findByLabelText("Search terms")) as HTMLInputElement;
      fireEvent.change(box, { target: { value: "half typed" } });
      rerender(<Stub initialEntries={["/search?q=lemon"]} />);

      expect((screen.getByLabelText("Search terms") as HTMLInputElement).value).toBe("half typed");
    });

    it("describes a recipe result in server HTML before refs run", () => {
      const data = {
        query: "tomato", scope: "all", isAuthenticated: true,
        results: [{
          type: "recipe", id: "recipe-1", ownerId: "user-1", ownerUsername: "chef-ari",
          title: "Tomato Sauce", subtitle: "Recipe by chef-ari", snippet: "tomato basil simmer",
          href: "/recipes/recipe-1", imageUrl: "https://example.com/tomato.jpg", score: -1,
          metadata: { coverProvenanceLabel: "Editorial photo" },
        }],
      };
      const Stub = createTestRoutesStub([
        { id: "search", path: "/search", Component: Search, loader: () => data },
      ]);
      const html = renderToString(<Stub initialEntries={["/search?q=tomato"]}
        hydrationData={{ loaderData: { search: data } }} />);
      const document = new DOMParser().parseFromString(html, "text/html");
      const link = within(document.body).getByRole("link", { name: "Recipe Tomato Sauce Recipe by chef-ari" });
      expect(link).toHaveAccessibleDescription("Editorial photo tomato basil simmer");
    });

    it("renders recipe, cookbook, chef, and private shopping-list result cards", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: Search,
          loader: () => ({
            query: "tomato",
            scope: "all",
            isAuthenticated: true,
            results: [
              {
                type: "recipe",
                id: "recipe-1",
                ownerId: "user-1",
                ownerUsername: "chef-ari",
                title: "Tomato Sauce",
                subtitle: "Recipe by chef-ari",
                snippet: "tomato basil simmer",
                href: "/recipes/recipe-1",
                imageUrl: "https://example.com/tomato.jpg",
                score: -1,
                metadata: { coverProvenanceLabel: "Editorial photo" },
              },
              {
                type: "cookbook",
                id: "cookbook-1",
                ownerId: "user-1",
                ownerUsername: "chef-ari",
                title: "Sunday Sauces",
                subtitle: "Cookbook by chef-ari",
                snippet: "Tomato Sauce",
                href: "/cookbooks/cookbook-1",
                imageUrl: "",
                score: -0.5,
                metadata: {},
              },
              {
                type: "chef",
                id: "user-1",
                ownerId: "user-1",
                ownerUsername: "chef-ari",
                title: "chef-ari",
                subtitle: "Chef kitchen",
                snippet: "recipes 1 cookbooks 1",
                href: "/users/chef-ari",
                imageUrl: "https://example.com/avatar.jpg",
                score: -0.3,
                metadata: {},
              },
              {
                type: "shopping-list-item",
                id: "item-1",
                ownerId: "user-1",
                ownerUsername: "chef-ari",
                title: "tomato paste",
                subtitle: "Shopping list item for chef-ari",
                snippet: "tomato paste pantry unchecked",
                href: "/shopping-list",
                imageUrl: null,
                score: -0.1,
                metadata: { checked: false },
              },
            ],
          }),
        },
      ]);

      const { container } = render(<Stub initialEntries={["/search?q=tomato"]} />);

      expect(await screen.findByText('Results for "tomato"')).toBeInTheDocument();
      expect(screen.getByText("4 results")).toBeInTheDocument();
      expect(screen.getByText("Editorial photo")).toBeInTheDocument();
      expect(container.querySelector('img[src="https://example.com/tomato.jpg"]')).toBeInTheDocument();
      // Each result link is named by the card's type, title and byline (finding 19), and described
      // by its cover note and matching text.
      const recipeLink = screen.getByRole("link", { name: "Recipe Tomato Sauce Recipe by chef-ari" });
      expect(recipeLink).toHaveAttribute("href", "/recipes/recipe-1");
      expect(recipeLink).not.toHaveAttribute("aria-label");
      expect(recipeLink).toHaveAccessibleDescription("Editorial photo tomato basil simmer");
      expect(screen.getByRole("list", { name: "Results" })).toContainElement(recipeLink);
      // The title is the result's heading, as before.
      expect(screen.getByRole("heading", { level: 2, name: "Tomato Sauce" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /^Cookbook Sunday Sauces Cookbook by chef-ari$/ })).toHaveAttribute("href", "/cookbooks/cookbook-1");
      expect(screen.getByRole("link", { name: /^Chef chef-ari Chef kitchen/ })).toHaveAttribute("href", "/users/chef-ari");
      expect(screen.getByRole("link", { name: /^Shopping List Private tomato paste Shopping list item for[ \u00a0]chef-ari/ })).toHaveAttribute("href", "/shopping-list");
    });

    it("renders the unauthenticated private-shopping prompt", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: Search,
          loader: () => ({ query: "milk", scope: "shopping-list", isAuthenticated: false, results: [] }),
        },
      ]);

      render(<Stub initialEntries={["/search?q=milk&scope=shopping-list"]} />);

      expect(await screen.findByText('Results for "milk"')).toBeInTheDocument();
      expect(screen.getByText("Log in to search your private shopping list.")).toBeInTheDocument();
      expect(screen.getByText("No matches yet")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Everything" })).toHaveAttribute("href", "/search?scope=all&q=milk");
    });

    it("uses the singular result label for one search result", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/search",
          Component: Search,
          loader: () => ({
            query: "chef",
            scope: "chefs",
            isAuthenticated: true,
            results: [
              {
                type: "chef",
                id: "user-1",
                ownerId: "user-1",
                ownerUsername: "chef-one",
                title: "chef-one",
                subtitle: "Chef kitchen",
                snippet: "recipes 0 cookbooks 0",
                href: "/users/chef-one",
                imageUrl: null,
                score: 0,
                metadata: {},
              },
            ],
          }),
        },
      ]);

      render(<Stub initialEntries={["/search?q=chef&scope=chefs"]} />);

      expect(await screen.findByText("1 result")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Chef chef-one/i })).toHaveAttribute("href", "/users/chef-one");
    });
  });
});
