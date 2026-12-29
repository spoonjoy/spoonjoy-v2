import { redirect } from "react-router";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { withTimeZone } from "../helpers/timezone";
import { faker } from "@faker-js/faker";
import { createTestRoutesStub } from "../utils";
import { db } from "~/lib/db.server";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { loader, meta } from "~/routes/users.$identifier";
import UserProfile from "~/routes/users.$identifier";
import { DEFAULT_CHEF_AVATAR_URL } from "~/lib/chef-avatar";

async function createSessionCookie(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

async function createProfileUser() {
  return createUser(
    db,
    faker.internet.email(),
    `${faker.internet.username()}_${faker.string.alphanumeric(8)}`,
    "testPassword123"
  );
}

// The profile's "Joined …" line. The month is its own <time> element, so the line is matched on
// the whole paragraph's text.
function profileLine(text: string) {
  return screen.getByText((_, element) => element?.tagName === "P" && element.textContent === text);
}

// The stats row under it, as the Apple app sets it ("2 recipes", "7 fellow chefs", "3 kitchen
// visitors"), and the count in the Cookbooks section's header.
function expectCounts(recipes: string, cookbooks: string) {
  expect(screen.getByRole("navigation", { name: /kitchen relationships$/ })).toHaveTextContent(recipes);
  expect(within(screen.getByRole("region", { name: "Cookbooks" })).getByText(cookbooks)).toBeInTheDocument();
}

describe("Users $identifier Route", () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("returns profile data by username for an unauthenticated visitor", async () => {
      const user = await createProfileUser();
      await db.user.update({
        where: { id: user.id },
        data: { photoUrl: "https://example.com/profile.jpg" },
      });
      const recipe = await db.recipe.create({
        data: {
          title: `Profile Recipe ${faker.string.alphanumeric(8)}`,
          description: "A profile route fixture",
          servings: "4",
          chefId: user.id,
        },
      });
      const cookbook = await db.cookbook.create({
        data: {
          title: `Profile Book ${faker.string.alphanumeric(8)}`,
          authorId: user.id,
        },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId: recipe.id,
          addedById: user.id,
        },
      });

      const request = new UndiciRequest(`http://localhost:3000/users/${user.username}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { identifier: user.username },
      } as any);

      expect(result.profile).toMatchObject({
        id: user.id,
        username: user.username,
        photoUrl: "https://example.com/profile.jpg",
      });
      // The raw instant: the page shows the viewer's local month from it (see LocalDate).
      const { createdAt } = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { createdAt: true } });
      expect(result.profile.joinedAt).toBe(createdAt.toISOString());
      expect(result.profile).not.toHaveProperty("joinedLabel");
      expect(result.isOwner).toBe(false);
      expect(result.recipes).toHaveLength(1);
      expect(result.recipes[0]).toMatchObject({ title: recipe.title, servings: "4" });
      expect(result.recipes[0].coverImageUrl).toBeNull();
      expect(result.cookbooks).toHaveLength(1);
      expect(result.cookbooks[0]._count.recipes).toBe(1);
      expect(result.cookbooks[0].recipes[0].recipe.title).toBe(recipe.title);
      expect(result.cookbooks[0].recipes[0].recipe.coverImageUrl).toBeNull();
      expect(result.fellowChefsCount).toBe(0);
      expect(result.kitchenVisitorsCount).toBe(0);
    });

    it("uses explicit active cover display data for profile recipes, cookbook previews, and recent spoons", async () => {
      const user = await createProfileUser();
      const recipe = await db.recipe.create({
        data: {
          title: `Profile Active Cover ${faker.string.alphanumeric(8)}`,
          description: "A profile active cover fixture",
          servings: "4",
          chefId: user.id,
        },
      });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/profile-raw.jpg",
          stylizedImageUrl: "/photos/profile-editorial.jpg",
          sourceType: "spoon",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/profile-newer.jpg",
          sourceType: "chef-upload",
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      });
      await db.recipe.update({
        where: { id: recipe.id },
        data: {
          activeCoverId: activeCover.id,
          activeCoverVariant: "stylized",
          coverMode: "manual",
        },
      });
      const cookbook = await db.cookbook.create({
        data: {
          title: `Profile Active Book ${faker.string.alphanumeric(8)}`,
          authorId: user.id,
        },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId: recipe.id,
          addedById: user.id,
        },
      });
      await db.recipeSpoon.create({
        data: {
          chefId: user.id,
          recipeId: recipe.id,
          note: "profile active cover spoon",
        },
      });

      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/users/${user.username}`),
        context: { cloudflare: { env: null } },
        params: { identifier: user.username },
      } as any);

      expect(result.recipes[0]).toMatchObject({
        id: recipe.id,
        coverImageUrl: "/photos/profile-editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
      });
      expect(result.cookbooks[0].recipes[0].recipe).toMatchObject({
        title: recipe.title,
        coverImageUrl: "/photos/profile-editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
      });
      expect(result.recentSpoons[0]).toMatchObject({
        coverImageUrl: "/photos/profile-editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
      });
    });

    it("computes fellowChefsCount and kitchenVisitorsCount via the new helpers", async () => {
      const owner = await createProfileUser();
      const other = await createProfileUser();
      const otherRecipe = await db.recipe.create({
        data: {
          title: `R ${faker.string.alphanumeric(6)}`,
          chefId: other.id,
        },
      });
      const ownRecipe = await db.recipe.create({
        data: {
          title: `R ${faker.string.alphanumeric(6)}`,
          chefId: owner.id,
        },
      });
      await db.recipeSpoon.create({
        data: {
          chefId: owner.id,
          recipeId: otherRecipe.id,
          cookedAt: new Date("2026-01-01T00:00:00Z"),
        },
      });
      await db.recipeSpoon.create({
        data: {
          chefId: other.id,
          recipeId: ownRecipe.id,
          cookedAt: new Date("2026-02-01T00:00:00Z"),
        },
      });

      const request = new UndiciRequest(
        `http://localhost:3000/users/${owner.username}`,
      );

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { identifier: owner.username },
      } as any);

      expect(result.fellowChefsCount).toBe(1);
      expect(result.kitchenVisitorsCount).toBe(1);
    });

    it("marks the profile as owned when the session user matches", async () => {
      const user = await createProfileUser();
      const headers = new Headers({ Cookie: await createSessionCookie(user.id) });
      const request = new UndiciRequest(`http://localhost:3000/users/${user.username}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { identifier: user.username },
      } as any);

      expect(result.isOwner).toBe(true);
      expect(result.profile.id).toBe(user.id);
    });

    it("redirects id aliases to the canonical username route", async () => {
      const user = await createProfileUser();
      const request = new UndiciRequest(`http://localhost:3000/users/${user.id}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: { identifier: user.id },
      } as any);

      expect(result).toBeInstanceOf(Response);
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(`/users/${user.username}`);
    });

    it("throws 404 when the identifier is missing", async () => {
      const request = new UndiciRequest("http://localhost:3000/users/");

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: {},
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });

    it("throws 404 when no username or id matches", async () => {
      const request = new UndiciRequest("http://localhost:3000/users/missing-chef");

      await expect(
        loader({
          request,
          context: { cloudflare: { env: null } },
          params: { identifier: "missing-chef" },
        } as any)
      ).rejects.toSatisfy((error: any) => {
        expect(error).toBeInstanceOf(Response);
        expect(error.status).toBe(404);
        return true;
      });
    });
  });

  describe("meta", () => {
    it("uses the loaded profile username", () => {
      expect(
        meta({
          data: {
            profile: { username: "chef-rowan" },
            canonicalUrl: "https://spoonjoy.app/users/chef-rowan",
            ogImageUrl: "https://spoonjoy.app/avatars/chef-rowan.png",
          },
        } as any),
      ).toEqual([
        { title: "chef-rowan's Kitchen: Recipes & Cookbooks - Spoonjoy" },
        {
          name: "description",
          content:
            "What chef-rowan cooks: their recipes and cookbooks on Spoonjoy. Fork any recipe into your own kitchen.",
        },
        { property: "og:site_name", content: "Spoonjoy" },
        { property: "og:type", content: "profile" },
        { property: "og:title", content: "chef-rowan on Spoonjoy" },
        {
          property: "og:description",
          content:
            "What chef-rowan cooks: their recipes and cookbooks on Spoonjoy. Fork any recipe into your own kitchen.",
        },
        { property: "og:url", content: "https://spoonjoy.app/users/chef-rowan" },
        {
          property: "og:image",
          content: "https://spoonjoy.app/avatars/chef-rowan.png",
        },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "chef-rowan on Spoonjoy" },
        {
          name: "twitter:description",
          content:
            "What chef-rowan cooks: their recipes and cookbooks on Spoonjoy. Fork any recipe into your own kitchen.",
        },
        {
          tagName: "link",
          rel: "canonical",
          href: "https://spoonjoy.app/users/chef-rowan",
        },
      ]);
    });

    it("falls back when loader data is unavailable", () => {
      expect(meta({ data: undefined } as any)).toEqual([
        { title: "Chef - Spoonjoy" },
        { name: "description", content: "Open this Spoonjoy kitchen." },
      ]);
    });
  });

  describe("component", () => {
    it("lets a long username wrap instead of running off a phone screen", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-1", username: "johnnyappleseed", photoUrl: null, joinedAt: "2026-10-01T12:00:00.000Z" },
            isOwner: false,
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/johnnyappleseed"]} />);
      const heading = await screen.findByTestId("chef-profile-name");
      expect(heading.className).toContain("[overflow-wrap:anywhere]");
      expect(heading.className).not.toContain("text-2xl");
      // At 30px a typical username fits beside the avatar on a 390pt phone; 36px split "johnnyappleseed" mid-word.
      expect(heading.className).toContain("text-3xl/9");
      expect(heading.className).toContain("sm:text-5xl/12");
      // The flex column must be allowed to shrink, or the heading overflows before it can wrap.
      expect(heading.parentElement?.className).toContain("min-w-0");
      expect(heading.parentElement?.parentElement?.className).toContain("min-w-0");
    });

    it("shows the month the chef joined in the viewer's own timezone", async () => {
      // 03:00 UTC on 1 June is still the evening of 31 May in Los Angeles.
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-1", username: "chef-june", photoUrl: null, joinedAt: "2026-06-01T03:00:00.000Z" },
            isOwner: false,
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      await withTimeZone("America/Los_Angeles", async () => {
        render(<Stub initialEntries={["/users/chef-june"]} />);
        expect(await screen.findByText("May 2026")).toHaveAttribute("datetime", "2026-06-01T03:00:00.000Z");
        expect(profileLine("Joined May 2026")).toBeInTheDocument();
        expectCounts("0 recipes", "0 cookbooks");
      });
    });

    it("renders a visitor profile with recipes, cookbooks, and canonical links", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: {
              id: "user-1",
              username: "chef-rowan",
              photoUrl: "https://example.com/profile.jpg",
              joinedAt: "2026-05-15T12:00:00.000Z",
            },
            isOwner: false,
            recipes: [
              {
                id: "recipe-1",
                title: "Miso Soup",
                description: "Comfort in a bowl",
                coverImageUrl: "https://example.com/miso.jpg",
                coverProvenanceLabel: "Original photo",
                servings: "4",
              },
              {
                id: "recipe-2",
                title: "Plain Rice",
                description: null,
                coverImageUrl: "",
                servings: null,
              },
            ],
            cookbooks: [
              {
                id: "cookbook-1",
                title: "Weeknight Pantry",
                _count: { recipes: 1 },
                recipes: [
                  {
                    recipe: {
                      coverImageUrl: "https://example.com/miso.jpg",
                      coverProvenanceLabel: "Original photo",
                      title: "Miso Soup",
                    },
                  },
                ],
              },
            ],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/chef-rowan"]} />);

      expect(await screen.findByRole("heading", { name: "chef-rowan" })).toBeInTheDocument();
      expect(screen.getAllByText("Original photo").length).toBeGreaterThan(0);
      expect(profileLine("Joined May 2026")).toBeInTheDocument();
      expectCounts("2 recipes", "1 cookbook");
      expect(screen.getByRole("link", { name: "Open kitchen view" })).toHaveAttribute("href", "/?chef=chef-rowan");
      expect(screen.queryByText("Canonical profile: /users/chef-rowan")).toBeNull();
      expect(screen.getAllByRole("link", { name: /\bMiso Soup\b/ })[0]).toHaveAttribute("href", "/recipes/recipe-1");
      expect(screen.getByRole("link", { name: /\bPlain Rice\b/ })).toHaveAttribute("href", "/recipes/recipe-2");
      expect(screen.getAllByText("Weeknight Pantry").length).toBeGreaterThan(0);
      expect(screen.queryByRole("link", { name: "Open settings" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
      // The cookbook sidebar is a labelled region, not an <aside>: root.tsx already wraps
      // every route in a <main> landmark, so a complementary landmark here would nest
      // inside it and fail landmark-complementary-is-top-level.
      expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Cookbooks" })).toBeInTheDocument();
    });

    it("shows the total recipe count and appends the next page of recipes in place", async () => {
      const profile = { id: "user-1", username: "chef-rowan", photoUrl: null, joinedAt: "2026-05-15T12:00:00.000Z" };
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: ({ request }: { request: Request }) => {
            const after = new URL(request.url).searchParams.get("after");
            return {
              profile,
              isOwner: false,
              recipes: after
                ? [{ id: "recipe-2", title: "Plain Rice", description: null, coverImageUrl: null, servings: null }]
                : [{ id: "recipe-1", title: "Miso Soup", description: null, coverImageUrl: null, servings: null }],
              recipeCount: 30,
              after,
              nextCursor: after ? null : "recipe-1",
              cookbooks: [],
            };
          },
        },
      ]);

      render(<Stub initialEntries={["/users/chef-rowan"]} />);

      expect(await screen.findByRole("heading", { name: "chef-rowan" })).toBeInTheDocument();
      expect(profileLine("Joined May 2026")).toBeInTheDocument();
      expectCounts("30 recipes", "0 cookbooks");
      expect(screen.getByText("30 recipes")).toBeInTheDocument();
      const more = screen.getByRole("link", { name: "Show more recipes" });
      expect(more).toHaveAttribute("href", "/users/chef-rowan?after=recipe-1");

      fireEvent.click(more);

      const added = await screen.findByRole("link", { name: /\bPlain Rice\b/ });
      expect(screen.getByRole("link", { name: /\bMiso Soup\b/ })).toBeInTheDocument();
      await waitFor(() => expect(added).toHaveFocus());
      expect(document.querySelector("[data-ouro-show-more-status]")).toHaveTextContent("Showing 2 recipes");
      expect(screen.queryByRole("link", { name: "Show more recipes" })).not.toBeInTheDocument();
    });

    it("says the list is finished on a page past the last recipe", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-1", username: "chef-rowan", photoUrl: null, joinedAt: "2026-05-15T12:00:00.000Z" },
            isOwner: true,
            recipes: [],
            recipeCount: 30,
            after: "recipe-0",
            nextCursor: null,
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/chef-rowan?after=recipe-0"]} />);

      expect(await screen.findByText("That's every recipe")).toBeInTheDocument();
      expect(screen.getByText("You've reached chef-rowan's oldest recipe.")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Create Recipe" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Show more recipes" })).not.toBeInTheDocument();
    });

    it("clears cached cook progress when the owner logs out from their profile", async () => {
      window.localStorage.setItem("spoonjoy-cook-progress:user:user-1:recipe-1", "{}");
      window.localStorage.setItem("spoonjoy-cook-progress:recipe-1", "{}");
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-1", username: "chef-logout", photoUrl: null, joinedAt: "2026-05-15T12:00:00.000Z" },
            isOwner: true,
            recipes: [],
            cookbooks: [],
          }),
        },
        { path: "/logout", action: () => redirect("/login") },
        { path: "/login", Component: () => <p>Signed out</p> },
      ]);

      render(<Stub initialEntries={["/users/chef-logout"]} />);
      fireEvent.click(await screen.findByRole("button", { name: "Log out" }));

      await waitFor(() => {
        expect(window.localStorage.getItem("spoonjoy-cook-progress:user:user-1:recipe-1")).toBeNull();
      });
      expect(window.localStorage.getItem("spoonjoy-cook-progress:recipe-1")).toBeNull();
      // Let the logout navigation settle before the test ends (the page holds a fetcher).
      expect(await screen.findByText("Signed out")).toBeInTheDocument();
      window.localStorage.clear();
    });

    it("renders owner actions, default avatar fallback, and empty states", async () => {
      // HX draws a picture on its first frame when the browser already holds it with a width: one with no width is a
      // picture the browser cannot draw. happy-dom holds every picture but fetches none, so none has a width. Here the
      // default picture has one, as in a browser that holds it, and every other picture keeps happy-dom's.
      const images = window.HTMLImageElement.prototype;
      const naturalWidth = Object.getOwnPropertyDescriptor(images, "naturalWidth")!;
      const widthOf = (src: string | null) => {
        const image = new window.Image();
        if (src !== null) image.src = src;
        return image.naturalWidth;
      };
      Object.defineProperty(images, "naturalWidth", {
        ...naturalWidth,
        get(this: HTMLImageElement) {
          return this.getAttribute("src") === DEFAULT_CHEF_AVATAR_URL ? 64 : naturalWidth.get!.call(this);
        },
      });
      try {
        // A missing or different picture stays one the browser cannot draw.
        expect([widthOf(DEFAULT_CHEF_AVATAR_URL), widthOf(null), widthOf("/images/not-the-default.png")]).toEqual([64, 0, 0]);

        const Stub = createTestRoutesStub([
          {
            path: "/users/:identifier",
            Component: UserProfile,
            loader: () => ({
              profile: {
                id: "user-1",
                username: "chef-empty",
                photoUrl: null,
                joinedAt: "2026-05-15T12:00:00.000Z",
              },
              isOwner: true,
              recipes: [],
              cookbooks: [],
            }),
          },
        ]);

        render(<Stub initialEntries={["/users/chef-empty"]} />);

        expect(await screen.findByRole("heading", { name: "chef-empty" })).toBeInTheDocument();
        // A chef with no photo gets the default picture, and it shows rather than the initials.
        expect(screen.getByRole("img", { name: "chef-empty" }).querySelector("img")).toHaveAttribute("src", DEFAULT_CHEF_AVATAR_URL);
        expect(profileLine("Joined May 2026")).toBeInTheDocument();
        expectCounts("0 recipes", "0 cookbooks");
        expect(screen.getByRole("link", { name: "Open settings" })).toHaveAttribute("href", "/account/settings");
        expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
        expect(screen.getByText("No recipes yet")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Create recipe" })).toHaveAttribute("href", "/recipes/new");
        expect(screen.getByText("No cookbooks yet.")).toBeInTheDocument();
      } finally {
        Object.defineProperty(images, "naturalWidth", naturalWidth);
      }
      expect(widthOf(DEFAULT_CHEF_AVATAR_URL)).toBe(0);
    });

    it("renders the singular recipe count when a profile has exactly one recipe", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: {
              id: "user-3",
              username: "chef-one",
              photoUrl: null,
              joinedAt: "2026-05-15T12:00:00.000Z",
            },
            isOwner: false,
            recipes: [
              {
                id: "recipe-3",
                title: "Solo Stew",
                description: null,
                coverImageUrl: "",
                servings: null,
              },
            ],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/chef-one"]} />);

      expect(await screen.findByText("May 2026")).toBeInTheDocument();
      expect(profileLine("Joined May 2026")).toBeInTheDocument();
      expectCounts("1 recipe", "0 cookbooks");
      expect(screen.getByRole("link", { name: /\bSolo Stew\b/ })).toHaveAttribute("href", "/recipes/recipe-3");
    });

    it("sets the avatar beside the eyebrow, name and Joined, and each stat's number over its name, as the Apple app does", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-3", username: "chef-one", photoUrl: null, joinedAt: "2026-05-15T12:00:00.000Z" },
            isOwner: false,
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/chef-one"]} />);

      // desk target.md, Chef: "avatar beside the name". The avatar and the name block share one row.
      const name = await screen.findByTestId("chef-profile-name");
      const row = name.parentElement!.parentElement!;
      expect(row).toHaveClass("flex", "items-center");
      expect(row.querySelector('[data-ouro="avatar"]')).not.toBeNull();
      expect(within(name.parentElement!).getByText("Chef profile")).toBeInTheDocument();
      expect(within(name.parentElement!).getByText(/Joined/)).toBeInTheDocument();
      // Three stats to a row on a phone, each its number over its name.
      const stats = screen.getByRole("navigation", { name: /kitchen relationships/ });
      expect(stats).toHaveClass("grid");
      expect([...stats.children].map((stat) => stat.classList.contains("flex-col"))).toEqual([true, true, true]);
    });

    it("renders Fellow chefs and Kitchen visitors entry-point links with counts (owner view)", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: {
              id: "user-1",
              username: "chef-rowan",
              photoUrl: null,
              joinedAt: "2026-05-15T12:00:00.000Z",
            },
            isOwner: true,
            recipes: [],
            cookbooks: [],
            recentSpoons: [],
            fellowChefsCount: 7,
            kitchenVisitorsCount: 3,
          }),
        },
      ]);
      render(<Stub initialEntries={["/users/chef-rowan"]} />);
      await screen.findByRole("heading", { name: "chef-rowan" });
      expect(
        screen.getByRole("link", { name: /fellow chefs/i }),
      ).toHaveAttribute("href", "/users/chef-rowan/fellow-chefs");
      expect(
        screen.getByRole("link", { name: /kitchen visitors/i }),
      ).toHaveAttribute("href", "/users/chef-rowan/kitchen-visitors");
      expect(screen.getByRole("link", { name: "7 fellow chefs" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "3 kitchen visitors" })).toBeInTheDocument();
    });

    it("renders Fellow chefs and Kitchen visitors entry-point links with counts (visitor view)", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: {
              id: "user-2",
              username: "chef-other",
              photoUrl: null,
              joinedAt: "2026-05-15T12:00:00.000Z",
            },
            isOwner: false,
            recipes: [],
            cookbooks: [],
            recentSpoons: [],
            fellowChefsCount: 0,
            kitchenVisitorsCount: 0,
          }),
        },
      ]);
      render(<Stub initialEntries={["/users/chef-other"]} />);
      await screen.findByRole("heading", { name: "chef-other" });
      expect(
        screen.getByRole("link", { name: /fellow chefs/i }),
      ).toHaveAttribute("href", "/users/chef-other/fellow-chefs");
      expect(
        screen.getByRole("link", { name: /kitchen visitors/i }),
      ).toHaveAttribute("href", "/users/chef-other/kitchen-visitors");
    });

    it("names one fellow chef, one kitchen visitor and a one-recipe cookbook in the singular, two recipes in the plural, and draws a cookbook with no photo as its initial", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: { id: "user-4", username: "chef-single", photoUrl: null, joinedAt: "2026-05-15T12:00:00.000Z" },
            isOwner: false,
            recipes: [],
            cookbooks: [
              { id: "cookbook-9", title: "Lone Loaf", _count: { recipes: 1 }, recipes: [{ recipe: { coverImageUrl: null } }] },
              { id: "cookbook-10", title: "Two Pies", _count: { recipes: 2 }, recipes: [] },
            ],
            recentSpoons: [],
            fellowChefsCount: 1,
            kitchenVisitorsCount: 1,
          }),
        },
      ]);
      render(<Stub initialEntries={["/users/chef-single"]} />);
      await screen.findByRole("heading", { name: "chef-single" });
      expect(screen.getByRole("link", { name: "1 fellow chef" })).toHaveAttribute("href", "/users/chef-single/fellow-chefs");
      expect(screen.getByRole("link", { name: "1 kitchen visitor" })).toHaveAttribute("href", "/users/chef-single/kitchen-visitors");
      const cookbook = screen.getByRole("link", { name: /Lone Loaf/ }).closest("article")!;
      expect(within(cookbook).getByText("1 recipe")).toBeInTheDocument();
      expect(cookbook.querySelector("img")).toBeNull();
      expect(cookbook).toHaveTextContent("L");
      expect(within(screen.getByRole("link", { name: /Two Pies/ }).closest("article")!).getByText("2 recipes")).toBeInTheDocument();
    });

    it("renders visitor empty states without owner calls to action", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/users/:identifier",
          Component: UserProfile,
          loader: () => ({
            profile: {
              id: "user-2",
              username: "chef-quiet",
              photoUrl: null,
              joinedAt: "2026-05-15T12:00:00.000Z",
            },
            isOwner: false,
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/users/chef-quiet"]} />);

      expect(await screen.findByRole("heading", { name: "chef-quiet" })).toBeInTheDocument();
      expect(screen.getByText("No public recipes yet")).toBeInTheDocument();
      expect(screen.getByText("chef-quiet has not shared any recipes yet.")).toBeInTheDocument();
      expect(screen.getByText("chef-quiet has not shared any cookbooks yet.")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Create recipe" })).not.toBeInTheDocument();
    });
  });
});
