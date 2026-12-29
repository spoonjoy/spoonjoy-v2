import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { cleanup, render, screen } from "@testing-library/react";
import { getLocalDb } from "~/lib/db.server";
import { unblockChef } from "~/lib/moderation.server";
import { createUserSessionCookie } from "~/lib/session.server";
import CookbookDetail, { ErrorBoundary, loader } from "~/routes/cookbooks.$id";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestRoutesStub, createTestUser } from "../utils";

describe("opening a hidden cookbook", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;
  let viewerId: string;
  let chefId: string;
  let cookbookId: string;
  let cookie: string;

  beforeEach(async () => {
    await cleanupDatabase();
    db = await getLocalDb();
    const viewer = await db.user.create({ data: createTestUser() });
    const chef = await db.user.create({ data: createTestUser() });
    viewerId = viewer.id;
    chefId = chef.id;
    const cookbook = await db.cookbook.create({ data: { title: "Hidden Book", authorId: chef.id } });
    cookbookId = cookbook.id;
    cookie = (await createUserSessionCookie(viewer.id)).split(";")[0]!;
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  function open(id = cookbookId, failure?: Response) {
    const Stub = createTestRoutesStub([{
      path: "/cookbooks/:id",
      Component: CookbookDetail,
      ErrorBoundary,
      loader: ({ request, params }) => {
        if (failure) throw failure;
        return loader({
          request: new UndiciRequest(request.url, { headers: { Cookie: cookie } }),
          params,
          context: { cloudflare: { env: null } },
        } as never);
      },
    }]);
    render(<Stub initialEntries={[`/cookbooks/${id}`]} />);
  }

  it.each(["blocked chef", "reported chef", "reported cookbook"])("explains a %s's hidden cookbook", async (reason) => {
    if (reason === "blocked chef") {
      await db.chefBlock.create({ data: { blockerId: viewerId, blockedId: chefId } });
    } else {
      await db.contentReport.create({ data: {
        reporterId: viewerId,
        targetType: reason === "reported chef" ? "chef" : "cookbook",
        targetId: reason === "reported chef" ? chefId : cookbookId,
        targetChefId: chefId,
        reason: "offensive",
      } });
    }
    open();
    expect(await screen.findByRole("heading", { name: "You've hidden this cookbook." })).toBeInTheDocument();
    expect(screen.getByText("You reported it, or blocked or reported its chef, so Spoonjoy keeps it out of your kitchen. If you only blocked its chef, unblock them in Settings to see it again.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse recipes" })).toHaveAttribute("href", "/recipes");
    expect(screen.queryByText("Page not found.")).not.toBeInTheDocument();
    expect(screen.queryByText("Hidden Book")).not.toBeInTheDocument();
  });

  it.each([
    ["only its chef is blocked", null, "Hidden Book"],
    ["its chef is also reported", "chef", "You've hidden this cookbook."],
    ["it is also reported", "cookbook", "You've hidden this cookbook."],
  ])("comes back after unblocking its chef only as the page says: when %s", async (_when, targetType, heading) => {
    await db.chefBlock.create({ data: { blockerId: viewerId, blockedId: chefId } });
    if (targetType) {
      await db.contentReport.create({ data: {
        reporterId: viewerId, targetType, targetId: targetType === "chef" ? chefId : cookbookId, targetChefId: chefId, reason: "offensive",
      } });
    }
    open();
    expect(await screen.findByText(/If you only blocked its chef, unblock them in Settings to see it again\.$/)).toBeInTheDocument();
    cleanup();
    await unblockChef(db, viewerId, chefId);
    open();
    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
  });

  it("still says Page not found for a cookbook that does not exist", async () => {
    open("missing-cookbook");
    expect(await screen.findByRole("heading", { name: "Page not found." })).toBeInTheDocument();
    expect(screen.queryByText("You've hidden this cookbook.")).not.toBeInTheDocument();
  });

  it("still opens a cookbook the viewer has not hidden", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Hidden Book" })).toBeInTheDocument();
    expect(screen.queryByText("You've hidden this cookbook.")).not.toBeInTheDocument();
  });

  it.each([
    [404, null, "Page not found."],
    [404, "Cookbook not found", "Page not found."],
    [404, { hidden: "true" }, "Page not found."],
    [403, { hidden: true }, "Not allowed."],
    [500, { hidden: true }, "That's on our side."],
  ])("preserves the generic error screen for status %i and body %j", async (status, body, title) => {
    open(cookbookId, Response.json(body, { status }));
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.queryByText("You've hidden this cookbook.")).not.toBeInTheDocument();
  });
});
