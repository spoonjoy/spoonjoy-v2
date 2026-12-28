import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { createTestRoutesStub } from "../utils";
import { db } from "~/lib/db.server";
import { HOMEPAGE_JSON_LD, absoluteKitchenUrl, loader, meta } from "~/routes/_index";
import Index from "~/routes/_index";
import { createUser } from "~/lib/auth.server";
import { getUserId, sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { faker } from "@faker-js/faker";
import { cookTimerIdPrefix, cookTimerScope } from "~/lib/cook-timers";
import { noteTimerCook } from "~/lib/cook/timer-cook";
import { share } from "~/lib/ouro/share";
import userEvent from "@testing-library/user-event";

/** Share lives in each row's ⋯ menu (one-book G6): open the menu for `title`, then press Share. */
async function shareFromMenu(title: string) {
  await userEvent.click(screen.getByRole("button", { name: `More for ${title}` }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Share" }));
}

vi.mock("~/lib/ouro/share", async () => {
  const actual = await vi.importActual<typeof import("~/lib/ouro/share")>("~/lib/ouro/share");
  return { ...actual, share: vi.fn(async () => "shared" as const) };
});

describe("Kitchen Index Route", () => {
  beforeEach(async () => {
    vi.mocked(share).mockClear();
    await cleanupDatabase();
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  describe("loader", () => {
    it("returns guest payload when no session and no requested kitchen", async () => {
      const request = new UndiciRequest("http://localhost:3000/");

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.tab).toBe("recipes");
      expect(result.kitchenUser).toBeNull();
      expect(result.viewer).toBeNull();
      expect(result.isOwner).toBe(false);
      expect(result.recipes).toEqual([]);
      expect(result.cookbooks).toEqual([]);
    });

    it("falls back to recipes tab for unknown tab query", async () => {
      const email = faker.internet.email();
      const username = faker.internet.username() + "_" + faker.string.alphanumeric(8);
      const user = await createUser(db, email, username, "testPassword123");

      const session = await sessionStorage.getSession();
      session.set("userId", user.id);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/?tab=invalid", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.tab).toBe("recipes");
      expect(result.isOwner).toBe(true);
      expect(result.kitchenUser?.id).toBe(user.id);
    });

    it("returns owner kitchen with recipes and cookbooks", async () => {
      const owner = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.alphanumeric(8),
        "testPassword123"
      );
      await db.user.update({
        where: { id: owner.id },
        data: { photoUrl: "https://example.com/owner.jpg" },
      });

      const recipe = await db.recipe.create({
        data: {
          title: "Alpine Tart",
          description: "Buttery crust",
          servings: "6",
          chefId: owner.id,
        },
      });

      const cookbook = await db.cookbook.create({
        data: {
          title: "Mountain Suppers",
          authorId: owner.id,
        },
      });

      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId: recipe.id,
          addedById: owner.id,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", owner.id);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/?tab=cookbooks", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.tab).toBe("cookbooks");
      expect(result.isOwner).toBe(true);
      expect(result.kitchenUser?.username).toBe(owner.username);
      expect(result.viewer?.id).toBe(owner.id);
      expect(result.recipes).toHaveLength(1);
      expect(result.recipes[0].coverImageUrl).toBeNull();
      expect(result.cookbooks).toHaveLength(1);
      expect(result.cookbooks[0]._count.recipes).toBe(1);
      expect(result.cookbooks[0].recipes[0].recipe.coverImageUrl).toBeNull();
      // No households flag here, so no Cook together section.
      expect(result.households).toBeNull();
    });

    it("uses explicit active cover display data for kitchen recipes and cookbook previews", async () => {
      const owner = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.alphanumeric(8),
        "testPassword123"
      );
      const recipe = await db.recipe.create({
        data: {
          title: "Kitchen Active Cover",
          description: "Active cover fixture",
          servings: "2",
          chefId: owner.id,
        },
      });
      const activeCover = await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/kitchen-raw.jpg",
          stylizedImageUrl: "/photos/kitchen-editorial.jpg",
          sourceType: "spoon",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      await db.recipeCover.create({
        data: {
          recipeId: recipe.id,
          imageUrl: "/photos/kitchen-newer.jpg",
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
          title: "Active Cover Book",
          authorId: owner.id,
        },
      });
      await db.recipeInCookbook.create({
        data: {
          cookbookId: cookbook.id,
          recipeId: recipe.id,
          addedById: owner.id,
        },
      });
      const headers = new Headers({ Cookie: await (async () => {
        const session = await sessionStorage.getSession();
        session.set("userId", owner.id);
        return (await sessionStorage.commitSession(session)).split(";")[0];
      })() });

      const result = await loader({
        request: new UndiciRequest("http://localhost:3000/", { headers }),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.recipes[0]).toMatchObject({
        id: recipe.id,
        coverImageUrl: "/photos/kitchen-editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
      });
      expect(result.cookbooks[0].recipes[0].recipe).toMatchObject({
        title: recipe.title,
        coverImageUrl: "/photos/kitchen-editorial.jpg",
        coverProvenanceLabel: "Editorial photo",
      });
    });

    it("returns visitor kitchen by username in read-only framing", async () => {
      const viewer = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.alphanumeric(8),
        "testPassword123"
      );
      const chef = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.alphanumeric(8),
        "testPassword123"
      );

      await db.recipe.create({
        data: {
          title: "Guest View Dish",
          chefId: chef.id,
        },
      });

      const session = await sessionStorage.getSession();
      session.set("userId", viewer.id);
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest(`http://localhost:3000/?chef=${chef.username}`, { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.isOwner).toBe(false);
      expect(result.viewer?.id).toBe(viewer.id);
      expect(result.kitchenUser?.id).toBe(chef.id);
      expect(result.recipes).toHaveLength(1);
    });

    it("supports unauthenticated visitor kitchen by chefId", async () => {
      const chef = await createUser(
        db,
        faker.internet.email(),
        faker.internet.username() + "_" + faker.string.alphanumeric(8),
        "testPassword123"
      );

      const request = new UndiciRequest(`http://localhost:3000/?chefId=${chef.id}`);

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.viewer).toBeNull();
      expect(result.kitchenUser?.id).toBe(chef.id);
      expect(result.isOwner).toBe(false);
    });

    it("throws 404 when explicit chef target is not found", async () => {
      const request = new UndiciRequest("http://localhost:3000/?chef=missing-chef");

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

    it("treats a session whose user no longer exists as signed out", async () => {
      const session = await sessionStorage.getSession();
      session.set("userId", "missing-user-id");
      const cookieValue = (await sessionStorage.commitSession(session)).split(";")[0];

      const headers = new Headers();
      headers.set("Cookie", cookieValue);

      const request = new UndiciRequest("http://localhost:3000/?tab=cookbooks", { headers });

      const result = await loader({
        request,
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result).toEqual({
        tab: "cookbooks",
        isOwner: false,
        viewer: null,
        kitchenUser: null,
        recipes: [],
        counterRecipeId: null,
        counterCook: null,
        cookbooks: [],
        cookingNow: [],
        households: null,
        renderedAt: expect.any(Number),
      });
    });
    it("returns an empty kitchen when the signed-in user is deleted after the session check", async () => {
      const user = await createUser(db!, faker.internet.email(), `chef_${faker.string.alphanumeric(8)}`, "testPassword123");
      const session = await sessionStorage.getSession();
      session.set("userId", user.id);
      const request = new UndiciRequest("http://localhost:3000/", {
        headers: { Cookie: (await sessionStorage.commitSession(session)).split(";")[0] },
      }) as unknown as Request;
      // The root loader checks the session first; the account is deleted before this loader reads it.
      await expect(getUserId(request, null)).resolves.toBe(user.id);
      await db!.user.delete({ where: { id: user.id } });

      const result = await loader({ request, context: { cloudflare: { env: null } }, params: {} } as any);

      expect(result).toEqual({
        tab: "recipes",
        isOwner: false,
        viewer: null,
        kitchenUser: null,
        recipes: [],
        counterRecipeId: null,
        counterCook: null,
        cookbooks: [],
        cookingNow: [],
        households: null,
        renderedAt: expect.any(Number),
      });
    });
  });

  describe("meta", () => {
    it("returns kitchen metadata", () => {
      const result = meta({} as any);

      expect(result).toEqual([
        { title: "Spoonjoy Recipe App: Save Recipes, Cook Step by Step" },
        { name: "description", content: "Save recipes from any site or type up your own, then cook them one big step at a time. Copy a friend's recipe and their name stays on it." },
        { property: "og:site_name", content: "Spoonjoy" },
        { property: "og:type", content: "website" },
        { property: "og:title", content: "Spoonjoy Recipe App: Save Recipes, Cook Step by Step" },
        { property: "og:description", content: "Save recipes from any site or type up your own, then cook them one big step at a time. Copy a friend's recipe and their name stays on it." },
        { property: "og:url", content: "https://spoonjoy.app/" },
        { property: "og:image", content: "https://spoonjoy.app/og/spoonjoy-home.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:type", content: "image/png" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Spoonjoy Recipe App: Save Recipes, Cook Step by Step" },
        { name: "twitter:description", content: "Save recipes from any site or type up your own, then cook them one big step at a time. Copy a friend's recipe and their name stays on it." },
        { name: "twitter:image", content: "https://spoonjoy.app/og/spoonjoy-home.png" },
        { tagName: "link", rel: "canonical", href: "https://spoonjoy.app/" },
        { "script:ld+json": HOMEPAGE_JSON_LD },
      ]);
    });

    it("names the site and links its iPhone and iPad app for search engines", () => {
      expect(HOMEPAGE_JSON_LD["@graph"]).toEqual([
        expect.objectContaining({ "@type": "WebSite", name: "Spoonjoy", url: "https://spoonjoy.app/" }),
        expect.objectContaining({
          "@type": "MobileApplication",
          name: "Spoonjoy: Recipes & Cookbooks",
          installUrl: "https://apps.apple.com/app/id6787505444",
          offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        }),
      ]);
    });

    it("ships a real 1200 by 630 PNG for social previews", () => {
      const socialCardPath = resolve(process.cwd(), "public/og/spoonjoy-home.png");
      const socialCardExists = existsSync(socialCardPath);

      expect(socialCardExists).toBe(true);
      if (!socialCardExists) return;

      const png = readFileSync(socialCardPath);

      expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
      expect(png.readUInt32BE(16)).toBe(1200);
      expect(png.readUInt32BE(20)).toBe(630);
    });
  });

  describe("absoluteKitchenUrl", () => {
    it("returns the relative path when no browser origin exists", () => {
      const originalWindow = window;
      vi.stubGlobal("window", undefined);

      try {
        expect(absoluteKitchenUrl("/recipes/recipe-1")).toBe("/recipes/recipe-1");
      } finally {
        vi.stubGlobal("window", originalWindow);
      }
    });
  });

  describe("component", () => {
    it("renders guest landing page with product framing and auth actions", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: false,
            viewer: null,
            kitchenUser: null,
            recipes: [],
            cookbooks: [
              {
                id: "cookbook-owner",
                title: "Cheese Night",
                _count: { recipes: 1 },
                recipes: [],
              },
            ],
          }),
        },
      ]);

      render(<Stub initialEntries={["/"]} />);

      expect(await screen.findByRole("heading", { name: /cook any recipe one step at a time/i })).toBeInTheDocument();
      expect(screen.getByText("For home cooks")).toBeInTheDocument();
      expect(screen.getByText(/skip the life story/i)).toBeInTheDocument();
      expect(screen.getByText("Save")).toBeInTheDocument();
      expect(screen.getByText("Cook")).toBeInTheDocument();
      expect(screen.getByText("Fork")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Start Your Kitchen" })).toHaveAttribute("href", "/signup");
      expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
      expect(screen.getByRole("link", { name: "Search Recipes" })).toHaveAttribute("href", "/search");
      expect(screen.getByRole("link", { name: "See the roadmap" })).toHaveAttribute("href", "/roadmap");
      expect(screen.getByRole("region", { name: "What's next" })).toHaveTextContent(/^See the roadmap$/);
      expect(screen.getByRole("link", { name: "The only way to cook" })).toHaveAttribute("href", "https://theonlywaytocook.com");
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    });

    it("keeps the guest landing hero discoverable without regressing image, copy, or type tokens", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: false,
            viewer: null,
            kitchenUser: null,
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      const { container } = render(<Stub initialEntries={["/"]} />);

      const heading = await screen.findByRole("heading", { name: /cook any recipe one step at a time/i });
      const hero = heading.closest("section");
      expect(hero).not.toBeNull();
      expect(hero?.className).not.toMatch(/(?:^|\s)min-h-\[(?:9[0-9]|100)(?:s|d|l)?vh\](?:\s|$)/);

      const heroContent = heading.closest("div");
      expect(heroContent?.className).not.toMatch(/(?:^|\s)min-h-\[(?:9[0-9]|100)(?:s|d|l)?vh\](?:\s|$)/);

      const heroImage = container.querySelector<HTMLImageElement>('img[alt="Dinner table with shared dishes"]');
      expect(heroImage).not.toBeNull();
      // A phone takes a small file and a large window a sharp one.
      expect(heroImage!.srcset).toMatch(/table-day-640[^ ]*\.webp 640w, .*table-day-2400[^ ]*\.webp 2400w$/);
      // The dark theme's evening photo waits until it is shown, so a light page never fetches it.
      const eveningImage = heroImage!.nextElementSibling;
      expect(eveningImage).toHaveAttribute("loading", "lazy");
      expect(eveningImage).toHaveAttribute("srcset", expect.stringContaining("table-night-640"));
      expect(screen.getByText("For home cooks")).toBeInTheDocument();
      expect(screen.getByText(/Paste a link and skip the life story above the recipe/i)).toBeInTheDocument();
      expect(screen.getByText("Save")).toBeInTheDocument();
      // The words sit on solid charcoal beside the photo, never over it, and the outline buttons take photo-white tokens.
      expect(hero).toHaveClass("bg-[var(--sj-photo-charcoal)]");
      expect(heroImage!.parentElement).not.toContainElement(heading);
      expect(screen.getByRole("link", { name: "Log in" }).closest(".sj-on-charcoal")).not.toBeNull();
      expect(screen.getByRole("link", { name: "Search Recipes" }).closest(".sj-on-charcoal")).not.toBeNull();
      // Every action's edge shows on the charcoal: a light amber main action and a stronger photo line.
      for (const name of ["Start Your Kitchen", "Log in", "Search Recipes"]) {
        expect(screen.getByRole("link", { name }).closest(".sj-landing-hero-actions")).not.toBeNull();
      }

      const classTokens = Array.from(hero!.querySelectorAll<HTMLElement>("*"))
        .flatMap((element) => Array.from(element.classList));
      expect(classTokens).not.toEqual(expect.arrayContaining([
        expect.stringMatching(/^text-\[[^\]]*(?:vw|vh|svw|svh|dvw|dvh|lvw|lvh)[^\]]*\]$/),
      ]));
    });

    it("fills the counter card with the newest recipe's photo under a full-size shade", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            recipes: [{ id: "recipe-photo", title: "Squash Soup", description: null, servings: null, coverImageUrl: "https://example.com/soup.jpg" }],
            counterRecipeId: "recipe-photo",
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/"]} />);

      const counter = await screen.findByRole("region", { name: "On the counter" });
      const backdrop = counter.querySelector<HTMLElement>("[data-card-backdrop]");
      expect(backdrop).not.toBeNull();
      // Card positions only a single backdrop element, so the photo and its shade each fill the card
      // themselves; a shade with no size leaves the text on the bare photo.
      expect(backdrop!.querySelector('img[src="https://example.com/soup.jpg"]')).toHaveClass("absolute", "inset-0", "size-full", "object-cover");
      expect(backdrop!.querySelector(".sj-counter-shade")).toHaveClass("absolute", "inset-0");
      expect(counter.querySelector('[data-ouro="cover"]')).toBeNull();
      // Its only recipe is on the counter, so the kitchen has no index to list it in again.
      expect(screen.queryByRole("region", { name: "Your recipes" })).not.toBeInTheDocument();
    });

    it("lists the kitchen's other recipes in the index in the loader's order, and the counter's recipe once", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            // The loader orders by updatedAt, newest first; the newest has no cover.
            recipes: [
              { id: "recipe-new", title: "Newest Without Cover", description: null, servings: null, coverImageUrl: null },
              { id: "recipe-mid", title: "Middle Without Cover", description: null, servings: null, coverImageUrl: null },
              { id: "recipe-old", title: "Older With Cover", description: null, servings: null, coverImageUrl: "https://example.com/old.jpg" },
            ],
            counterRecipeId: "recipe-new",
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/"]} />);

      const index = await screen.findByRole("region", { name: "Your recipes" });
      const rows = within(index).getAllByRole("article");
      expect(rows.map((row) => row.textContent)).toEqual([
        expect.stringContaining("Middle Without Cover"),
        expect.stringContaining("Older With Cover"),
      ]);
      expect(within(index).getByText("3 recipes · 0 cookbooks")).toBeInTheDocument();
      expect(within(index).getByRole("list", { name: "Your recipes" }).tagName).toBe("OL");
      expect(screen.queryByRole("region", { name: "Recently Updated" })).not.toBeInTheDocument();
      expect(screen.queryByText("Recently Updated")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Open Recipe" })).not.toBeInTheDocument();
      // The newest recipe leads the page on the counter, and only there.
      const counter = screen.getByRole("region", { name: "On the counter" });
      expect(within(counter).getByRole("heading", { level: 2, name: "Newest Without Cover" })).toBeInTheDocument();
      expect(within(counter).getByRole("link", { name: "Start cooking" })).toHaveAttribute("href", "/recipes/recipe-new#cook");
      expect(within(counter).getByRole("link", { name: "Recipe: Newest Without Cover" })).toHaveAttribute("href", "/recipes/recipe-new");
      // One card, as the Apple app's: with no photo, Ouro UI's Card is charcoal itself, with no backdrop to
      // clip, Ouro UI's Cover sits above the text, and the text and capsules take the on-photo colours, clear
      // of the cover's letter.
      expect(counter).toHaveClass("sj-counter-card", "sj-on-charcoal", "[--card:var(--sj-photo-charcoal)]");
      expect(counter).toHaveAttribute("data-ouro", "card");
      expect(counter.querySelector("[data-card-backdrop]")).toBeNull();
      expect(counter.querySelector('[data-ouro="cover"]')).toBeInTheDocument();
      expect(counter.querySelector(".sj-counter-shade")).toBeNull();
      expect(within(counter).getByRole("heading", { level: 2 })).toHaveClass("text-[var(--sj-on-photo)]");
      expect(within(index).queryByText("Newest Without Cover")).not.toBeInTheDocument();
      expect(screen.getAllByText("Newest Without Cover")).toHaveLength(1);
    });

    it("renders owner kitchen as a cookbook spread with settings and admin controls", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            recipes: [
              { id: "recipe-0", title: "Toast", description: null, servings: "6", coverImageUrl: null },
              {
                id: "recipe-1",
                title: "Fondue",
                description: "Cheese and wine",
                servings: "4",
                coverImageUrl: "https://example.com/fondue.jpg",
                coverProvenanceLabel: "Original photo",
              },
              {
                id: "recipe-2",
                title: "Rosti",
                description: "Crisp potatoes",
                servings: "2",
                coverImageUrl: "https://example.com/rosti.jpg",
              },
              {
                id: "recipe-3",
                title: "Broth",
                description: null,
                servings: null,
                coverImageUrl: null,
              },
            ],
            counterRecipeId: "recipe-0",
            cookbooks: [
              {
                id: "cookbook-owner",
                title: "Cheese Night",
                _count: { recipes: 1 },
                recipes: [],
              },
            ],
          }),
        },
      ]);

      const { container } = render(<Stub initialEntries={["/"]} />);

      expect(await screen.findByText("My Kitchen")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Add a recipe" })).toHaveAttribute("href", "/recipes/new");
      expect(screen.getByRole("link", { name: "Chefs" })).toHaveAttribute("href", "/chefs");
      expect(screen.getByRole("link", { name: "Kitchen settings" })).toHaveAttribute("href", "/account/settings");
      expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "New Recipe" })).not.toBeInTheDocument();
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Recently Updated" })).not.toBeInTheDocument();
      expect(screen.queryByText("Latest from the kitchen")).not.toBeInTheDocument();
      expect(screen.getByText("On the counter")).toBeInTheDocument();
      expect(within(screen.getByRole("region", { name: "On the counter" })).getByText("Serves 6")).toBeInTheDocument();
      // The recipe index sits inside root.tsx's <main>, so it's a labelled region rather than
      // a complementary landmark (which must be top level) — see
      // landmark-complementary-is-top-level.
      expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
      const recipeIndex = screen.getByRole("region", { name: "Your recipes" });
      expect(within(recipeIndex).getByRole("heading", { name: "Your recipes" })).toBeInTheDocument();
      expect(within(recipeIndex).getByText("4 recipes · 1 cookbook")).toBeInTheDocument();
      expect(within(recipeIndex).getByRole("link", { name: "See all" })).toHaveAttribute("href", "/recipes");
      expect(screen.getByRole("region", { name: "Cookbook shelf" })).toBeInTheDocument();
      expect(screen.getByText("4 recipes and 1 cookbook")).toBeInTheDocument();
      expect(screen.getAllByText("Cheese Night").length).toBeGreaterThan(0);
      expect(screen.getByText("Original photo")).toBeInTheDocument();
      expect(within(recipeIndex).getByRole("link", { name: /Fondue/ })).toHaveAttribute("href", "/recipes/recipe-1");
      expect(screen.queryByRole("button", { name: "Share Fondue" })).not.toBeInTheDocument();
      await shareFromMenu("Fondue");
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith(expect.objectContaining({
          title: "Fondue",
          url: expect.stringContaining("/recipes/recipe-1"),
        }));
      });
      expect(screen.getByRole("link", { name: /Rosti/ })).toHaveAttribute("href", "/recipes/recipe-2");
      expect(container.querySelector('img[src="https://example.com/rosti.jpg"]')).not.toBeNull();
      await shareFromMenu("Rosti");
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith(expect.objectContaining({
          title: "Rosti",
          url: expect.stringContaining("/recipes/recipe-2"),
        }));
      });
      expect(screen.getByText("Crisp potatoes")).toBeInTheDocument();
      expect(screen.getByText("Serves 2")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Broth/ })).toHaveAttribute("href", "/recipes/recipe-3");
      await shareFromMenu("Broth");
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith(expect.objectContaining({
          text: "Open this Spoonjoy recipe: Broth",
          title: "Broth",
          url: expect.stringContaining("/recipes/recipe-3"),
        }));
      });

      // HX components set their own inline styles (Text's line clamp, a Card backdrop's inset); the app sets none.
      const styles = container.querySelectorAll("[style]:not([data-ouro]):not([data-card-backdrop])");
      expect(styles.length).toBe(0);
    });

    it("renders owner empty states and recipe image fallback branches", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/"]} />);

      expect(await screen.findByText("0 recipes and 0 cookbooks")).toBeInTheDocument();
      // An empty kitchen is the Apple app's "The table is set", with Add a recipe and Import.
      const table = screen.getByRole("region", { name: "The table is set" });
      expect(within(table).getByRole("heading", { level: 2, name: "The table is set" })).toBeInTheDocument();
      expect(within(table).getByRole("link", { name: "Add a recipe" })).toHaveAttribute("href", "/recipes/new");
      expect(within(table).getByRole("link", { name: "Import" })).toHaveAttribute("href", "/recipes/new#import");
      expect(screen.queryByText("Create your first recipe")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Your recipes" })).not.toBeInTheDocument();
    });

    it("renders recipe images when recipes have displayable image URLs", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: false,
            viewer: null,
            kitchenUser: { id: "chef-1", username: "chef", photoUrl: "https://example.com/avatar.jpg" },
            recipes: [
              {
                id: "recipe-with-image",
                title: "Image Dish",
                description: null,
                servings: null,
                coverImageUrl: "https://example.com/dish.jpg",
              },
            ],
            cookbooks: [],
          }),
        },
      ]);

      const { container } = render(<Stub initialEntries={["/?chef=chef"]} />);

      await screen.findByText("Image Dish");
      expect(container.querySelector('img[src="https://example.com/dish.jpg"]')).not.toBeNull();
      expect(screen.queryByText(/Serves/)).not.toBeInTheDocument();
    });

    it("shows the owner's households under Cook together, or a way to start one, only when the loader passes them", async () => {
      const ownerKitchen = (households: { id: string; name: string }[] | null) => () => ({
        tab: "recipes",
        isOwner: true,
        viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
        kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
        recipes: [],
        cookbooks: [],
        households,
      });
      const kitchen = (households: { id: string; name: string }[] | null) =>
        createTestRoutesStub([{ path: "/", Component: Index, loader: ownerKitchen(households) }]);

      const Two = kitchen([
        { id: "h1", name: "The Lee kitchen" },
        { id: "h2", name: "Cabin weekends" },
      ]);
      const { unmount } = render(<Two initialEntries={["/"]} />);
      const section = await screen.findByRole("region", { name: "Cook together" });
      expect(within(section).getByRole("heading", { name: "Cook together" })).toBeInTheDocument();
      const list = within(section).getByRole("list", { name: "Your households" });
      expect(within(list).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        [expect.stringContaining("The Lee kitchen"), "/households/h1"],
        [expect.stringContaining("Cabin weekends"), "/households/h2"],
      ]);
      // The house sits in Item's small muted icon tile, as on /households, so the name leads the row.
      for (const row of within(list).getAllByRole("listitem")) {
        expect(row.querySelector("svg")?.parentElement).toHaveAttribute("aria-hidden", "true");
      }
      expect(within(section).queryByRole("link", { name: "Start a household" })).not.toBeInTheDocument();
      // Below the action row: the section follows the kitchen's header.
      const header = screen.getByRole("link", { name: "Kitchen settings" }).closest("header")!;
      expect(header.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      unmount();

      const None = kitchen([]);
      const { unmount: unmountNone } = render(<None initialEntries={["/"]} />);
      const empty = await screen.findByRole("region", { name: "Cook together" });
      expect(within(empty).getByText("Share shopping lists with the people you cook with.")).toBeInTheDocument();
      expect(within(empty).getByRole("link", { name: "Start a household" })).toHaveAttribute("href", "/households");
      expect(within(empty).queryByRole("list")).not.toBeInTheDocument();
      unmountNone();

      const Off = kitchen(null);
      render(<Off initialEntries={["/"]} />);
      expect(await screen.findByRole("link", { name: "Kitchen settings" })).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Cook together" })).not.toBeInTheDocument();
    });

    it("renders visitor kitchen with read-only controls hidden", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: false,
            viewer: { id: "viewer-1", username: "viewer", email: "viewer@example.com", photoUrl: null },
            kitchenUser: { id: "chef-2", username: "alpinechef", photoUrl: null },
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/?chef=alpinechef"]} />);

      expect(await screen.findByText("alpinechef's Kitchen")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Search recipes" })).toHaveAttribute("href", "/search");
      expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "New Recipe" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Create first recipe" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Create first cookbook", hidden: true })).not.toBeInTheDocument();
      expect(screen.getAllByText("No public recipes yet.").length).toBeGreaterThan(0);
      expect(screen.getByText("No public cookbooks yet.")).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "On the counter" })).not.toBeInTheDocument();
    });

    it("renders recipes and cookbooks together instead of hiding content behind tabs", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "cookbooks",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            recipes: [{ id: "recipe-1", title: "Visible Recipe", description: null, servings: null, coverImageUrl: null }],
            cookbooks: [
              {
                id: "cookbook-1",
                title: "Swiss Weeknight",
                _count: { recipes: 1 },
                recipes: [
                  {
                    recipe: {
                      coverImageUrl: "https://example.com/cookbook-recipe.jpg",
                      title: "Rosti",
                    },
                  },
                ],
              },
              {
                id: "cookbook-2",
                title: "No Photo Book",
                _count: { recipes: 2 },
                recipes: [
                  {
                    recipe: {
                      coverImageUrl: null,
                      title: "Plain Soup",
                    },
                  },
                ],
              },
            ],
          }),
        },
      ]);

      render(<Stub initialEntries={["/?tab=cookbooks"]} />);

      expect((await screen.findAllByText("Visible Recipe")).length).toBeGreaterThan(0);
      expect(screen.getByRole("link", { name: "New cookbook" })).toHaveAttribute("href", "/cookbooks/new");
      expect(screen.getAllByText("Swiss Weeknight").length).toBeGreaterThan(0);
      expect(screen.getAllByText("No Photo Book").length).toBeGreaterThan(0);
      await shareFromMenu("Swiss Weeknight");
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith(expect.objectContaining({
          title: "Swiss Weeknight",
          url: expect.stringContaining("/cookbooks/cookbook-1"),
        }));
      });
      await shareFromMenu("No Photo Book");
      await waitFor(() => {
        expect(vi.mocked(share)).toHaveBeenCalledWith(expect.objectContaining({
          text: "No Photo Book has 2 recipes on Spoonjoy.",
          title: "No Photo Book",
          url: expect.stringContaining("/cookbooks/cookbook-2"),
        }));
      });
      expect(screen.getAllByText("2 recipes").length).toBeGreaterThan(0);
      expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
    });

    it("does not render tab navigation for visitor kitchens", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: false,
            viewer: { id: "viewer-1", username: "viewer", email: "viewer@example.com", photoUrl: null },
            kitchenUser: { id: "chef-2", username: "alpinechef", photoUrl: null },
            recipes: [],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/?chef=alpinechef&tab=recipes"]} />);

      expect(await screen.findByText("alpinechef's Kitchen")).toBeInTheDocument();
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Cookbook shelf" })).toBeInTheDocument();
    });

    it("does not hide QA-looking recipe titles in the production kitchen UI", async () => {
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "viewer-1", username: "chef", email: "chef@example.com", photoUrl: null },
            kitchenUser: { id: "viewer-1", username: "chef", photoUrl: null },
            recipes: [
              {
                id: "recipe-qa-title",
                title: "e2e Chocolate Cake",
                description: "A real recipe with an unfortunate title.",
                servings: null,
                coverImageUrl: null,
              },
              {
                id: "recipe-variation",
                title: "Pasta (variation 2)",
                description: null,
                servings: null,
                coverImageUrl: null,
              },
            ],
            cookbooks: [],
          }),
        },
      ]);

      render(<Stub initialEntries={["/"]} />);

      const index = await screen.findByRole("region", { name: "Your recipes" });
      expect(within(index).getByRole("link", { name: /e2e Chocolate Cake/ })).toHaveAttribute("href", "/recipes/recipe-qa-title");
      expect(screen.getByRole("link", { name: /Pasta \(variation 2\)/ })).toHaveAttribute("href", "/recipes/recipe-variation");
    });
  });

  describe("Cooking now", () => {
    async function signedInAs(userId: string) {
      const session = await sessionStorage.getSession();
      session.set("userId", userId);
      const headers = new Headers();
      headers.set("Cookie", (await sessionStorage.commitSession(session)).split(";")[0]);
      return headers;
    }

    async function cookWithRecipes() {
      const cook = await createUser(db, faker.internet.email(), `cook_${faker.string.alphanumeric(8)}`, "testPassword123");
      const plain = await db.recipe.create({ data: { title: "Plain Soup", chefId: cook.id } });
      const pictured = await db.recipe.create({ data: { title: "Pictured Bread", chefId: cook.id } });
      const cover = await db.recipeCover.create({
        data: { recipeId: pictured.id, imageUrl: "/photos/bread.jpg", sourceType: "chef-upload" },
      });
      await db.recipe.update({ where: { id: pictured.id }, data: { activeCoverId: cover.id } });
      for (const stepNum of [1, 3]) {
        await db.recipeStep.create({ data: { recipeId: pictured.id, stepNum, description: `Step ${stepNum}` } });
      }
      const breadStep = await db.recipeStep.create({ data: { recipeId: pictured.id, stepNum: 2, description: "Step 2" } });
      const now = Date.now();
      const row = { userId: cook.id, attemptId: "a", revision: 1, listed: true, activeStepIndex: 1, stepCount: 3, checkedCount: 1, totalCount: 4 };
      await db.cookingNow.create({ data: { ...row, recipeId: plain.id, touchedAt: BigInt(now - 60_000) } });
      await db.cookingNow.create({ data: { ...row, recipeId: pictured.id, activeStepId: breadStep.id, touchedAt: BigInt(now - 30_000), allCheckedAt: BigInt(now) } });
      // The one touched last goes On the counter instead.
      const stew = await db.recipe.create({ data: { title: "Counter Stew", chefId: cook.id } });
      await db.cookingNow.create({ data: { ...row, recipeId: stew.id, touchedAt: BigInt(now) } });
      return { cook, plain, pictured, breadStepId: breadStep.id, stew };
    }

    it("lists the owner's recipes in progress, newest first, with their covers, less the one on the counter", async () => {
      const { cook, plain, pictured, breadStepId, stew } = await cookWithRecipes();
      const result = await loader({
        request: new UndiciRequest("http://localhost:3000/", { headers: await signedInAs(cook.id) }),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.counterRecipeId).toBe(stew.id);
      expect(result.counterCook?.recipe.id).toBe(stew.id);
      expect(result.cookingNow.map((entry) => entry.recipe.id)).toEqual([pictured.id, plain.id]);
      expect(result.cookingNow[0]).toMatchObject({
        recipe: { title: "Pictured Bread", coverImageUrl: expect.stringContaining("bread"), href: `/recipes/${pictured.id}` },
        activeStepId: breadStepId,
        activeStepIndex: 1,
        allCheckedAt: expect.any(String),
      });
      expect(result.cookingNow[1].recipe.coverImageUrl).toBeNull();
      expect(result.cookingNow[1].allCheckedAt).toBeNull();
    });

    it("never shows a visitor the kitchen owner's list", async () => {
      const { cook } = await cookWithRecipes();
      const visitor = await createUser(db, faker.internet.email(), `visitor_${faker.string.alphanumeric(8)}`, "testPassword123");
      const result = await loader({
        request: new UndiciRequest(`http://localhost:3000/?chefId=${cook.id}`, { headers: await signedInAs(visitor.id) }),
        context: { cloudflare: { env: null } },
        params: {},
      } as any);

      expect(result.isOwner).toBe(false);
      expect(result.counterRecipeId).toBeNull();
      expect(result.cookingNow).toEqual([]);
    });

    it("puts the Back to banner and the strip above the owner's kitchen", async () => {
      const now = Date.now();
      const entry = {
        recipe: { id: "r1", title: "Lemon Herb Rice", coverImageUrl: null, href: "/recipes/r1" },
        activeStepId: null,
        activeStepIndex: 1,
        stepCount: 3,
        checkedCount: 1,
        totalCount: 4,
        allCheckedAt: null,
        touchedAt: new Date(now - 60_000).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
      };
      const Stub = createTestRoutesStub([
        {
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes",
            isOwner: true,
            viewer: { id: "u1" },
            kitchenUser: { id: "u1", username: "cook", photoUrl: null },
            recipes: [],
            cookbooks: [],
            cookingNow: [entry],
            renderedAt: now,
          }),
        },
      ]);
      render(<Stub initialEntries={["/"]} />);

      expect(await screen.findByRole("region", { name: "Cooking now" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Back to Lemon Herb Rice" })).toHaveAttribute("href", "/recipes/r1");
    });

    // The account isn't told about timers, so the page adds these itself (#1508).
    describe("a cook begun by its timer alone", () => {
      const ownRecipe = (id: string, title: string) => ({
        id, title, description: null, servings: null, coverImageUrl: null, coverProvenanceLabel: null,
      });
      const cook = (id: string, title: string, touchedAt: number) => ({
        recipe: { id, title, coverImageUrl: null, href: `/recipes/${id}` },
        activeStepId: null, activeStepIndex: 1, stepCount: 3, checkedCount: 1, totalCount: 4, allCheckedAt: null,
        touchedAt: new Date(touchedAt).toISOString(), expiresAt: new Date(touchedAt + 60_000).toISOString(),
      });

      function openKitchen(startedRecipe: { id: string; title: string }, data: Record<string, unknown>, isOwner = true) {
        const now = Date.now();
        window.localStorage.setItem(
          `ouro-timer:${cookTimerIdPrefix(cookTimerScope("u1", startedRecipe.id))}1`,
          JSON.stringify({ status: "running", duration: 900, endsAt: now + 900_000 }),
        );
        noteTimerCook("u1", {
          recipe: { ...startedRecipe, coverImageUrl: null },
          activeStepId: "s1", activeStepIndex: 0, stepCount: 3, checkedCount: 0, totalCount: 4,
        });
        const Stub = createTestRoutesStub([{
          path: "/",
          Component: Index,
          loader: () => ({
            tab: "recipes", isOwner, viewer: { id: "u1" }, kitchenUser: { id: "u1", username: "cook", photoUrl: null },
            recipes: [ownRecipe("new", "Newest Pie"), ownRecipe("old", "Old Stew")],
            counterRecipeId: "new", counterCook: null, cookbooks: [], cookingNow: [], renderedAt: now, ...data,
          }),
        }]);
        render(<Stub initialEntries={["/"]} />);
      }

      afterEach(() => window.localStorage.clear());

      it("puts the cook's own recipe on the counter, ahead of their newest", async () => {
        openKitchen({ id: "old", title: "Old Stew" }, {});
        expect(await within(await screen.findByRole("region", { name: "On the counter" })).findByRole("heading", { name: "Old Stew" })).toBeInTheDocument();
        expect(await within(screen.getByRole("region", { name: "On the counter" })).findByTestId("cooking-now-timer")).toHaveTextContent(/Timer 1[45]:/);
        expect(screen.queryByRole("region", { name: "Cooking now" })).toBeNull();
      });

      it("lists the cook it takes the counter from", async () => {
        openKitchen({ id: "old", title: "Old Stew" }, { counterCook: cook("new", "Newest Pie", Date.now() - 60_000) });
        expect(await within(await screen.findByRole("region", { name: "Cooking now" })).findByRole("heading", { name: "Newest Pie" })).toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "On the counter" })).getByRole("heading", { name: "Old Stew" })).toBeInTheDocument();
      });

      it("lists another chef's recipe on its step, with its timer counting down", async () => {
        openKitchen({ id: "friend", title: "Friend's Rice" }, {});
        const strip = within(await screen.findByRole("region", { name: "Cooking now" }));
        expect(strip.getByRole("link", { name: "Back to Friend's Rice" })).toHaveAttribute("href", "/recipes/friend");
        expect(strip.getByTestId("cooking-now-step")).toHaveTextContent("Step 1 of 3");
        expect(await strip.findByTestId("cooking-now-timer")).toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "On the counter" })).getByRole("heading", { name: "Newest Pie" })).toBeInTheDocument();
      });

      it("is not shown in a kitchen that isn't the cook's own", async () => {
        openKitchen({ id: "old", title: "Old Stew" }, { isOwner: false, counterRecipeId: null }, false);
        expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
        expect(screen.queryByRole("region", { name: "Cooking now" })).toBeNull();
        expect(screen.queryByRole("region", { name: "On the counter" })).toBeNull();
      });
    });

    it("shows a signed-out cook the recipes in progress in this browser", async () => {
      window.localStorage.setItem("spoonjoy-cooking-now:v1", JSON.stringify({
        r1: {
          recipe: { id: "r1", title: "Lemon Herb Rice", coverImageUrl: null },
          listed: true,
          activeStepId: null,
          activeStepIndex: 1,
          stepCount: 3,
          checkedCount: 1,
          totalCount: 4,
          allCheckedAt: null,
          touchedAt: Date.now(),
          progressKey: "k",
        },
      }));
      try {
        const Stub = createTestRoutesStub([
          {
            path: "/",
            Component: Index,
            loader: () => ({ tab: "recipes", isOwner: false, viewer: null, kitchenUser: null, recipes: [], cookbooks: [], cookingNow: [], renderedAt: Date.now() }),
          },
        ]);
        render(<Stub initialEntries={["/"]} />);

        expect(await screen.findByRole("region", { name: "Cooking now" })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Back to Lemon Herb Rice" })).toBeInTheDocument();
      } finally {
        window.localStorage.clear();
      }
    });
  });
});
