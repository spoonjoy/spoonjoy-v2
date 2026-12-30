// Reporting or blocking takes the content off the page, so the word that it worked must outlast the page's reload (#1752).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet } from "react-router";
import { Toaster } from "~/components/ouro/toast/toaster";
import { getLocalDb } from "~/lib/db.server";
import { toast } from "~/lib/ouro/toast";
import { createUserSessionCookie } from "~/lib/session.server";
import { ErrorBoundary as RootErrorBoundary } from "~/root";
import Kitchen, { ErrorBoundary as KitchenErrorBoundary, loader as kitchenLoader } from "~/routes/_index";
import { action as moderationAction, clientAction as moderationClientAction } from "~/routes/moderation";
import RecipeRoute, { ErrorBoundary as RecipeErrorBoundary, loader as recipeLoader } from "~/routes/recipes.$id";
import UserProfile, { ErrorBoundary as ProfileErrorBoundary, loader as profileLoader } from "~/routes/users.$identifier";
import FellowChefs, { ErrorBoundary as FellowChefsErrorBoundary, loader as fellowChefsLoader } from "~/routes/users.$identifier.fellow-chefs";
import KitchenVisitors, { ErrorBoundary as KitchenVisitorsErrorBoundary, loader as visitorsLoader } from "~/routes/users.$identifier.kitchen-visitors";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestRoutesStub, createTestUser } from "../utils";

const THANKS = "Thanks. Spoonjoy reviews every report within 24 hours, and you won't see this again.";

// A reload takes a moment over a network; it must not matter how long.
describe.each([20, 0])("what a chef sees after reporting or blocking, when the reload takes %i ms", (reloadMs) => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let cookie: string;
  let viewerId: string;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    const viewer = await db.user.create({ data: createTestUser() });
    viewerId = viewer.id;
    cookie = (await createUserSessionCookie(viewer.id)).split(";")[0]!;
  });

  afterEach(async () => {
    act(() => { toast.dismiss(); });
    cleanup();
    await cleanupDatabase();
  });

  // The app's own pages, loaders and action. As in root.tsx, the toaster goes when the root's error page takes over.
  function open(path: string) {
    const run = async (handler: (args: never) => unknown, request: Request, params: unknown) => {
      const headers: Record<string, string> = { Cookie: cookie };
      let body: string | undefined;
      if (request.method === "POST") {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        body = new URLSearchParams([...(await request.formData())] as [string, string][]).toString();
      }
      const asked = new UndiciRequest(request.url, { method: request.method, headers, body });
      return (await handler({ request: asked, params, context: { cloudflare: { env: null } } } as never)) as never;
    };
    const page = (loader: (args: never) => unknown) => async ({ request, params }: { request: Request; params: unknown }) => {
      if (reloadMs > 0) await new Promise((resolve) => setTimeout(resolve, reloadMs));
      return run(loader, request, params);
    };
    const Stub = createTestRoutesStub([
      {
        path: "/",
        Component: () => <><Outlet /><Toaster /></>,
        ErrorBoundary: RootErrorBoundary,
        children: [
          { index: true, Component: Kitchen, ErrorBoundary: KitchenErrorBoundary, loader: page(kitchenLoader) },
          { path: "users/:identifier", Component: UserProfile, ErrorBoundary: ProfileErrorBoundary, loader: page(profileLoader) },
          { path: "users/:identifier/fellow-chefs", Component: FellowChefs, ErrorBoundary: FellowChefsErrorBoundary, loader: page(fellowChefsLoader) },
          { path: "users/:identifier/kitchen-visitors", Component: KitchenVisitors, ErrorBoundary: KitchenVisitorsErrorBoundary, loader: page(visitorsLoader) },
          { path: "recipes/:id", Component: RecipeRoute, ErrorBoundary: RecipeErrorBoundary, loader: page(recipeLoader) },
          { path: "moderation", action: ({ request, params }) => moderationClientAction({ request, params, serverAction: () => run(moderationAction, request, params) } as never) as never },
        ],
      },
    ]);
    render(<Stub initialEntries={[path]} />);
  }

  async function otherChef() {
    return db.user.create({ data: createTestUser() });
  }

  async function sendReport(testId: string) {
    await userEvent.click(await screen.findByTestId(testId));
    await userEvent.click(await screen.findByRole("radio", { name: "Spam" }));
    await userEvent.click(screen.getByRole("button", { name: "Send report" }));
  }

  const toasted = async (text: string) => expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);

  async function expectHiddenChef() {
    expect(await screen.findByRole("heading", { name: "You've hidden this chef." })).toBeInTheDocument();
    expect(screen.getByText("You reported or blocked them, so Spoonjoy keeps them out of your kitchen. If you only blocked them, unblock them in Settings to see them again.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse recipes" })).toHaveAttribute("href", "/recipes");
    expect(screen.queryByText("Page not found.")).toBeNull();
  }

  it("thanks them for reporting a chef, and says the chef's page is hidden", async () => {
    const chef = await otherChef();
    open(`/users/${chef.username}`);
    await sendReport("profile-report-action");
    await toasted(THANKS);
    await expectHiddenChef();
    await toasted(THANKS);
  });

  it("says a chef was blocked, and that their page is hidden", async () => {
    const chef = await otherChef();
    open(`/users/${chef.username}`);
    await userEvent.click(await screen.findByTestId("profile-report-action"));
    await userEvent.click(await screen.findByRole("button", { name: `Block @${chef.username}` }));
    await toasted(`You blocked @${chef.username}. You won't see their recipes, cookbooks or cooks.`);
    await expectHiddenChef();
    await toasted(`You blocked @${chef.username}. You won't see their recipes, cookbooks or cooks.`);
  });

  it("thanks them for reporting a recipe, which the page then says is hidden", async () => {
    const chef = await otherChef();
    const recipe = await db.recipe.create({ data: createTestRecipe(chef.id) });
    open(`/recipes/${recipe.id}`);
    await sendReport("recipe-header-report-action");
    await toasted(THANKS);
    expect(await screen.findByRole("heading", { name: "You've hidden this recipe." })).toBeInTheDocument();
    await toasted(THANKS);
  });

  // Every page about one chef, for a chef's username.
  const CHEF_PAGES = [
    (username: string) => `/users/${username}`,
    (username: string) => `/users/${username}/fellow-chefs`,
    (username: string) => `/users/${username}/kitchen-visitors`,
    (username: string) => `/?chef=${username}`,
  ];

  it.each(CHEF_PAGES)("says a blocked chef is hidden on each of their pages (%#)", async (pathFor) => {
    const chef = await otherChef();
    await db.chefBlock.create({ data: { blockerId: viewerId, blockedId: chef.id } });
    open(pathFor(chef.username));
    await expectHiddenChef();
  });

  it.each(CHEF_PAGES)("still says Page not found for a chef who doesn't exist (%#)", async (pathFor) => {
    open(pathFor("nobody_by_this_name"));
    expect(await screen.findByRole("heading", { name: "Page not found." })).toBeInTheDocument();
    expect(screen.queryByText("You've hidden this chef.")).toBeNull();
  });
});
