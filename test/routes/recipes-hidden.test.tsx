import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen } from "@testing-library/react";
import { getLocalDb } from "~/lib/db.server";
import { unblockChef } from "~/lib/moderation.server";
import { createUserSessionCookie } from "~/lib/session.server";
import RecipeDetail, { ErrorBoundary, loader } from "~/routes/recipes.$id";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRecipe, createTestRoutesStub, createTestUser } from "../utils";

describe("opening a hidden recipe", () => {
  beforeEach(cleanupDatabase);

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  it.each([
    ["only its chef is blocked", null, "Hidden Stew"],
    ["its chef is also reported", "chef", "You've hidden this recipe."],
    ["it is also reported", "recipe", "You've hidden this recipe."],
  ])("comes back after unblocking its chef only as the page says: when %s", async (_when, targetType, heading) => {
    const db = await getLocalDb();
    const viewer = await db.user.create({ data: createTestUser() });
    const chef = await db.user.create({ data: createTestUser() });
    const recipe = await db.recipe.create({ data: { ...createTestRecipe(chef.id), title: "Hidden Stew" } });
    const cookie = (await createUserSessionCookie(viewer.id)).split(";")[0]!;
    await db.chefBlock.create({ data: { blockerId: viewer.id, blockedId: chef.id } });
    if (targetType) {
      await db.contentReport.create({ data: {
        reporterId: viewer.id, targetType, targetId: targetType === "chef" ? chef.id : recipe.id, targetChefId: chef.id, reason: "offensive",
      } });
    }
    const open = () => {
      const Stub = createTestRoutesStub([{
        path: "/recipes/:id",
        Component: RecipeDetail,
        ErrorBoundary,
        loader: ({ request, params }) => loader({
          request: new UndiciRequest(request.url, { headers: { Cookie: cookie } }),
          params,
          context: { cloudflare: { env: null } },
        } as never),
      }]);
      render(<Stub initialEntries={[`/recipes/${recipe.id}`]} />);
    };

    open();
    expect(await screen.findByRole("heading", { name: "You've hidden this recipe." })).toBeInTheDocument();
    expect(screen.getByText("You reported it, or blocked or reported its chef, so Spoonjoy keeps it out of your kitchen. If you only blocked its chef, unblock them in Settings to see it again.")).toBeInTheDocument();
    expect(screen.queryByText("Hidden Stew")).not.toBeInTheDocument();
    cleanup();
    await unblockChef(db, viewer.id, chef.id);
    open();
    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
  });
});
