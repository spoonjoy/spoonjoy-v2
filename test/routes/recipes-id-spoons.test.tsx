import { readTimerCooks } from "~/lib/cook/timer-cook";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { faker } from "@faker-js/faker";
import { createTestRoutesStub, findShownAlert, getShownAlert, queryShownAlert } from "../utils";
import { db } from "~/lib/db.server";
import { Toaster } from "~/components/ouro/toast/toaster";
import { data } from "react-router";
import { D1_WRITE_UNAVAILABLE_MESSAGE, savedEarlierAnswer } from "~/lib/d1-write-retry.server";

vi.mock("~/lib/ouro/share", async () => {
  const actual = await vi.importActual<typeof import("~/lib/ouro/share")>("~/lib/ouro/share");
  return { ...actual, share: vi.fn(async () => "shared" as const) };
});

import { loader, action, clientAction } from "~/routes/recipes.$id";
import RecipeDetail from "~/routes/recipes.$id";
import { createUser } from "~/lib/auth.server";
import { sessionStorage } from "~/lib/session.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { oversizedMultipartUpload } from "../helpers/oversized-upload";
import { FOOD_IMAGE_SIZE_MESSAGE } from "~/lib/recipe-image";
import { OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";

/** Log cook and Edit live in the recipe's ⋯ menu: open it and return the item. */
async function recipeMenuItem(name: string | RegExp) {
  await userEvent.click(await screen.findByRole("button", { name: "Recipe actions" }));
  return screen.findByRole("menuitem", { name });
}

function extractResponseData(response: any): { data: any; status: number } {
  if (response && typeof response === "object" && response.type === "DataWithResponseInit") {
    return { data: response.data, status: response.init?.status || 200 };
  }
  if (response instanceof Response) {
    return { data: null, status: response.status };
  }
  return { data: response, status: 200 };
}

function uniqueEmail(prefix = "spoon") {
  return `${prefix}-${faker.string.alphanumeric(8).toLowerCase()}@example.com`;
}

function validImageFile(name: string, type: "image/png" | "image/jpeg" | "image/webp" = "image/png"): File {
  const bytes =
    type === "image/png"
      ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
      : type === "image/jpeg"
        ? new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xda])
        : new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  return new File([bytes], name, { type });
}

async function createSessionCookie(userId: string): Promise<string> {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  const setCookie = await sessionStorage.commitSession(session);
  return setCookie.split(";")[0];
}

describe("Recipes $id route — spoons + provenance", () => {
  let chefUserId: string;
  let cookUserId: string;
  let recipeId: string;
  let chefSessionCookie: string;
  let cookSessionCookie: string;

  beforeEach(async () => {
    await cleanupDatabase();
    const chef = await createUser(
      db,
      uniqueEmail("chef"),
      `chef_${faker.string.alphanumeric(8).toLowerCase()}`,
      "testPassword123",
    );
    const cook = await createUser(
      db,
      uniqueEmail("cook"),
      `cook_${faker.string.alphanumeric(8).toLowerCase()}`,
      "testPassword123",
    );
    chefUserId = chef.id;
    cookUserId = cook.id;
    const recipe = await db.recipe.create({
      data: {
        title: `Spoon Detail ${faker.string.alphanumeric(6)}`,
        chefId: chefUserId,
        sourceUrl: "https://nyt.com/recipes/spoon-detail",
      },
    });
    recipeId = recipe.id;
    chefSessionCookie = await createSessionCookie(chefUserId);
    cookSessionCookie = await createSessionCookie(cookUserId);
  });

  afterEach(async () => {
    cleanup();
    await cleanupDatabase();
  });

  it("loader returns spoons (recent 10), isOriginCookCandidate, and coverImageUrl", async () => {
    await db.recipeSpoon.create({
      data: { chefId: cookUserId, recipeId, note: "first" },
    });
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "GET",
      headers: { cookie: chefSessionCookie },
    }) as unknown as Request;
    const response = await loader({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
    const { data } = extractResponseData(response);
    expect(data.spoons).toHaveLength(1);
    expect(data.spoons[0].note).toBe("first");
    expect(data.isOriginCookCandidate).toBe(true);
    expect(data.coverImageUrl).toBeNull();
  });

  it("loader returns isOriginCookCandidate=false when the chef already has a spoon", async () => {
    await db.recipeSpoon.create({
      data: {
        chefId: chefUserId,
        recipeId,
        photoUrl: "/photos/x.png",
      },
    });
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "GET",
      headers: { cookie: chefSessionCookie },
    }) as unknown as Request;
    const response = await loader({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
    const { data } = extractResponseData(response);
    expect(data.isOriginCookCandidate).toBe(false);
  });

  it("renders RecipeProvenance when sourceUrl is set", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: "https://nyt.com/recipes/spoon-detail",
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await waitFor(() => {
      expect(screen.getByText(/originally from/i)).toBeInTheDocument();
    });
    expect(
      screen.getByRole("link", { name: /nyt\.com/i }),
    ).toHaveAttribute("href", "https://nyt.com/recipes/spoon-detail");
  });

  it("renders RecipeProvenance in the header when sourceRecipe is set without sourceUrl", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Fork",
        description: null,
        servings: null,
        sourceUrl: null,
        sourceRecipe: {
          id: "source-1",
          title: "Original Stew",
          deletedAt: null,
          chef: { username: "originchef" },
        },
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await waitFor(() => {
      expect(screen.getByTestId("recipe-header-provenance")).toHaveTextContent("forked from");
    });
    expect(screen.getByRole("link", { name: /originchef/i })).toHaveAttribute("href", "/recipes/source-1");
  });

  it("renders SpoonsStrip with non-deleted spoons from the loader", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [
        {
          id: "s1",
          cookedAt: new Date().toISOString(),
          photoUrl: null,
          note: "fan note",
          nextTime: null,
          chef: { id: "c2", username: "cook", photoUrl: null },
        },
      ],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await waitFor(() => {
      expect(screen.getByText("fan note")).toBeInTheDocument();
    });
  });

  it("says how long ago each cook was, in a <time> carrying the exact instant", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2025-05-01T15:00:30Z"));
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [
        {
          id: "s1",
          cookedAt: "2025-05-01T12:00:00.000Z",
          photoUrl: null,
          note: "three hours back",
          nextTime: null,
          chef: { id: "c2", username: "cook", photoUrl: null },
        },
      ],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await waitFor(() => {
      expect(screen.getByText("three hours back")).toBeInTheDocument();
    });
    const cookedAt = screen.getByText("3 hours ago");
    clock.mockRestore();
    expect(cookedAt.tagName).toBe("TIME");
    expect(cookedAt).toHaveAttribute("datetime", "2025-05-01T12:00:00.000Z");
  });

  it("clicking 'Log cook' opens then closes the SpoonDialog via Cancel", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    const open = await recipeMenuItem(/log cook/i);
    await userEvent.click(open);
    expect(await screen.findByRole("heading", { name: /log a cook/i })).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: /cancel/i });
    await userEvent.click(cancel);
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /log a cook/i })).toBeNull();
    });
  });

  it("clicking 'Log cook' opens the SpoonDialog", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    const open = await recipeMenuItem(/log cook/i);
    await userEvent.click(open);
    expect(await screen.findByRole("heading", { name: /log a cook/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^note/i)).toBeInTheDocument();
  });

  it("closes the SpoonDialog and shows a status toast after a successful cook log", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    let actionCalls = 0;
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
        action: async ({ request }: { request: Request }) => {
          actionCalls += 1;
          await request.formData();
          return { success: true, intent: "createSpoon", spoon: { id: "spoon-1" } };
        },
      },
    ]);

    // The cook's one start was a timer, which has rung (#1508).
    window.localStorage.setItem("ouro-timer:spoonjoy-cook-timer:r1:1", JSON.stringify({ status: "done", duration: 60, endedAt: Date.now() }));
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await userEvent.click(await recipeMenuItem(/log cook/i));
    await waitFor(() => expect(readTimerCooks(null)).toHaveLength(1));
    await userEvent.type(await screen.findByLabelText(/^note/i), "saved once");
    await userEvent.click(screen.getByRole("button", { name: /^log cook$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /log a cook/i })).toBeNull();
    });
    expect(actionCalls).toBe(1);
    expect(screen.getByRole("dialog", { name: "Cook logged." })).toHaveTextContent("Cook logged.");
    expect(readTimerCooks(null)).toEqual([]);
    window.localStorage.clear();
  });

  it("keeps the SpoonDialog open with the note and a retryable message when the cook could not be saved", async () => {
    const mockData = {
      recipe: {
        id: "r1",
        title: "Mock Recipe",
        description: null,
        servings: null,
        sourceUrl: null,
        chef: { id: "c1", username: "testchef", photoUrl: null },
        steps: [],
      },
      coverImageUrl: "/p.png",
      isOwner: false,
      cookbooks: [],
      savedInCookbookIds: [],
      hasIngredientsInShoppingList: false,
      spoons: [],
      isOriginCookCandidate: false,
    };
    const tokens: unknown[] = [];
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => mockData,
        action: async ({ request }: { request: Request }) => {
          tokens.push((await request.formData()).get("spoonToken"));
          return data(
            { intent: "createSpoon", error: D1_WRITE_UNAVAILABLE_MESSAGE, errorCode: "temporarily_unavailable", retryable: true },
            { status: 503 },
          );
        },
      },
    ]);

    render(<Stub initialEntries={["/recipes/r1"]} />);
    await userEvent.click(await recipeMenuItem(/log cook/i));
    await userEvent.type(await screen.findByLabelText(/^note/i), "saved once");
    await userEvent.click(screen.getByRole("button", { name: /^log cook$/i }));

    expect(await findShownAlert()).toHaveTextContent(D1_WRITE_UNAVAILABLE_MESSAGE);
    expect(screen.getByLabelText(/^note/i)).toHaveValue("saved once");
    expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("dialog")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Notifications" })).queryByRole("alertdialog")).toBeNull();

    // Trying again sends the same cook token, so the server logs it at most once.
    await waitFor(() => expect(screen.getByRole("button", { name: /^log cook$/i })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: /^log cook$/i }));
    await waitFor(() => expect(tokens).toHaveLength(2));
    expect(tokens[1]).toBe(tokens[0]);
    // The same refusal a second time is a new answer: focus goes back to the message.
    await waitFor(() => expect(getShownAlert()).toHaveFocus());
    expect(tokens[0]).toMatch(/^[0-9a-f-]{36}$/);

    // A fresh opening starts without the old message. Cancel is disabled while the second submit
    // is in flight, so wait for its answer first: a click on the disabled button closes nothing.
    await waitFor(() => expect(screen.getByRole("button", { name: /cancel/i })).toBeEnabled());
    // The dialog closes with an animation, which can outlast the default second under the
    // coverage run.
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: /log a cook/i })).toBeNull(), { timeout: 5000 });
    await userEvent.click(await recipeMenuItem(/log cook/i));
    await screen.findByRole("heading", { name: /log a cook/i });
    expect(queryShownAlert()).toBeNull();
  });

  it("keeps the SpoonDialog open with its note and photo when the cook gets no answer, and logs it with the same token next time", async () => {
    const sent: { token: unknown; note: unknown; photo?: string }[] = [];
    const answers = [
      async () => data({ intent: "createSpoon", error: D1_WRITE_UNAVAILABLE_MESSAGE }, { status: 503 }),
      () => Promise.reject(new TypeError("Failed to fetch")),
      async () => ({ success: true, intent: "createSpoon", spoon: { id: "spoon-1" } }),
    ];
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => (
          <>
            <RecipeDetail />
          <Toaster /></>
        ),
        loader: () => ({
          recipe: { id: "r1", title: "Mock Recipe", description: null, servings: null, sourceUrl: null, chef: { id: "c1", username: "testchef", photoUrl: null }, steps: [] },
          coverImageUrl: "/p.png",
          isOwner: false,
          cookbooks: [],
          savedInCookbookIds: [],
          hasIngredientsInShoppingList: false,
          spoons: [],
          isOriginCookCandidate: false,
        }),
        action: async (args) => {
          const form = await args.request.clone().formData();
          sent.push({ token: form.get("spoonToken"), note: form.get("note"), photo: (form.get("photo") as File | null)?.name });
          return clientAction({ ...args, serverAction: answers.shift()! } as never);
        },
      },
    ]);

    render(<Stub initialEntries={["/recipes/r1"]} />);
    await userEvent.click(await recipeMenuItem(/log cook/i));
    await userEvent.type(await screen.findByLabelText(/^note/i), "saved once");
    // HX FileField writes its files back into its input, which user-event's upload stub does not allow.
    const chosen = new DataTransfer();
    chosen.items.add(validImageFile("cook.png"));
    const photoInput = screen.getByLabelText<HTMLInputElement>(/^photo/i);
    photoInput.files = chosen.files;
    fireEvent.change(photoInput);
    const logCook = screen.getByRole("button", { name: /^log cook$/i });
    await userEvent.click(logCook);
    expect(await findShownAlert()).toHaveTextContent(D1_WRITE_UNAVAILABLE_MESSAGE);
    await waitFor(() => expect(logCook).toBeEnabled());
    await userEvent.click(logCook);

    const notifications = screen.getByRole("region", { name: "Notifications" });
    expect(await within(notifications).findByRole("alertdialog", { name: /^No answer from Spoonjoy/ })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Log a cook" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^note/i)).toHaveValue("saved once");
    expect(screen.getByText("cook.png")).toBeInTheDocument();
    // The earlier refusal no longer says what happened.
    await waitFor(() => expect(screen.queryByText(D1_WRITE_UNAVAILABLE_MESSAGE)).toBeNull());

    await waitFor(() => expect(logCook).toBeEnabled());
    await userEvent.click(logCook);
    expect(await within(notifications).findByRole("dialog", { name: "Cook logged." })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: /log a cook/i })).toBeNull(), { timeout: 5000 });
    expect(within(notifications).queryByRole("alertdialog")).toBeNull();
    expect(sent).toEqual(Array(3).fill({ token: sent[0]!.token, note: "saved once", photo: "cook.png" }));
  });

  it("keeps changed words when an earlier send had logged the cook, offers that cook, and logs a new one only when pressed again", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const sent: { token: unknown; note: unknown }[] = [];
    const form = { id: "new", sameForm: null, wordlessId: "old" };
    const answers = [
      async () => data({ intent: "createSpoon", error: D1_WRITE_UNAVAILABLE_MESSAGE }, { status: 503 }),
      async () => savedEarlierAnswer(form, { id: "first", name: "This cook", href: "/recipes/r1?cook=first#cooks" }, { intent: "createSpoon" }).data,
      () => Promise.reject(new TypeError("Failed to fetch")),
      async () => ({ success: true, intent: "createSpoon", spoon: { id: "second" } }),
    ];
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => <><RecipeDetail /><Toaster /></>,
        loader: () => ({
          recipe: { id: "r1", title: "Mock Recipe", description: null, servings: null, sourceUrl: null, chef: { id: "c1", username: "testchef", photoUrl: null }, steps: [] },
          coverImageUrl: "/p.png",
          isOwner: false,
          cookbooks: [],
          savedInCookbookIds: [],
          hasIngredientsInShoppingList: false,
          spoons: [],
          isOriginCookCandidate: false,
        }),
        action: async (args) => {
          const posted = await args.request.clone().formData();
          sent.push({ token: posted.get("spoonToken"), note: posted.get("note") });
          return clientAction({ ...args, serverAction: answers.shift()! } as never);
        },
      },
    ]);
    render(<Stub initialEntries={["/recipes/r1"]} />);
    await userEvent.click(await recipeMenuItem(/log cook/i));
    const note = await screen.findByLabelText(/^note/i);
    await userEvent.type(note, "crusty");
    const logCook = screen.getByRole("button", { name: /^log cook$/i });
    const press = async () => {
      await waitFor(() => expect(logCook).toBeEnabled());
      await userEvent.click(logCook);
    };
    await press();
    expect(await findShownAlert()).toHaveTextContent(D1_WRITE_UNAVAILABLE_MESSAGE);

    await waitFor(() => expect(note).toBeEnabled());
    await userEvent.type(note, ", and burnt");
    await press();
    const notifications = screen.getByRole("region", { name: "Notifications" });
    expect(await within(notifications).findByRole("dialog", { name: /^This cook was saved the first time you sent this\. What you changed since then isn't in it\. Sending this again makes a new one\.$/ })).toBeInTheDocument();
    expect(screen.queryByText("Cook logged.")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Log a cook" })).toBeInTheDocument();
    expect(note).toHaveValue("crusty, and burnt");
    await waitFor(() => expect(screen.queryByText(D1_WRITE_UNAVAILABLE_MESSAGE)).toBeNull());
    await userEvent.click(within(notifications).getByRole("button", { name: "Open it" }));
    expect(assign).toHaveBeenCalledWith("/recipes/r1?cook=first#cooks");
    assign.mockRestore();

    await press();
    await within(notifications).findByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    await press();
    expect(await within(notifications).findByRole("dialog", { name: "Cook logged." })).toBeInTheDocument();
    // The new cook has a token of its own, which its lost answer keeps.
    const tokens = sent.map(({ token }) => token);
    expect(tokens).toEqual([tokens[0], tokens[0], tokens[2], tokens[2]]);
    expect(tokens[2]).not.toBe(tokens[0]);
    expect(sent.slice(1).map((form) => form.note)).toEqual(Array(3).fill("crusty, and burnt"));
  });

  it("shows why a cook was refused in the dialog with its note and photo, and keeps its token when closed until an answer settles it", async () => {
    const sent: { token: unknown; note: unknown; photo?: string }[] = [];
    const lost = () => Promise.reject(new TypeError("Failed to fetch"));
    const logged = (id: string) => async () => ({ success: true, intent: "createSpoon", spoon: { id } });
    const answers = [
      async (args: Parameters<typeof action>[0]) => {
        const refused = await action(args) as unknown as { data: unknown; init: ResponseInit };
        return data(refused.data, refused.init);
      },
      lost,
      logged("spoon-1"),
      logged("spoon-2"),
    ];
    const Stub = createTestRoutesStub([
      {
        path: "/recipes/:id",
        Component: () => <><RecipeDetail /><Toaster /></>,
        loader: () => ({
          recipe: { id: recipeId, title: "Mock Recipe", description: null, servings: null, sourceUrl: null, chef: { id: "c1", username: "testchef", photoUrl: null }, steps: [] },
          coverImageUrl: "/p.png",
          isOwner: false,
          cookbooks: [],
          savedInCookbookIds: [],
          hasIngredientsInShoppingList: false,
          spoons: [],
          isOriginCookCandidate: false,
        }),
        action: async (args) => {
          const form = await args.request.clone().formData();
          sent.push({ token: form.get("spoonToken"), note: form.get("note"), photo: (form.get("photo") as File | null)?.name });
          const answer = answers.shift()!;
          const body = new UndiciFormData();
          for (const [name, value] of form.entries()) if (typeof value === "string") body.append(name, value);
          const request = new UndiciRequest(`http://localhost/recipes/${recipeId}`, { method: "POST", headers: { cookie: cookSessionCookie }, body }) as unknown as Request;
          const serverAction = () => answer({ request, params: { id: recipeId }, context: { cloudflare: { env: null } } } as never);
          return clientAction({ ...args, serverAction } as never);
        },
      },
    ]);
    render(<Stub initialEntries={[`/recipes/${recipeId}`]} />);
    const open = async (note: string) => {
      await userEvent.click(await recipeMenuItem(/log cook/i));
      await userEvent.type(await screen.findByLabelText(/^note/i), note);
    };
    const press = async () => {
      const logCook = screen.getByRole("button", { name: /^log cook$/i });
      await waitFor(() => expect(logCook).toBeEnabled());
      await userEvent.click(logCook);
    };
    const closed = () => waitFor(() => expect(screen.queryByRole("dialog", { name: "Log a cook" })).toBeNull(), { timeout: 5000 });

    await open("porn bread");
    const chosen = new DataTransfer();
    chosen.items.add(validImageFile("cook.png"));
    const photoInput = screen.getByLabelText<HTMLInputElement>(/^photo/i);
    photoInput.files = chosen.files;
    fireEvent.change(photoInput);
    await press();
    expect(await findShownAlert()).toHaveTextContent(OBJECTIONABLE_CONTENT_MESSAGE);
    expect(screen.getByLabelText(/^note/i)).toHaveValue("porn bread");
    expect(screen.getByText("cook.png")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await closed();

    await open("crusty");
    await press();
    const notifications = screen.getByRole("region", { name: "Notifications" });
    await within(notifications).findByRole("alertdialog", { name: /^No answer from Spoonjoy/ });
    await waitFor(() => expect(screen.getByRole("button", { name: /^log cook$/i })).toBeEnabled());
    await userEvent.click(within(screen.getByRole("dialog", { name: "Log a cook" })).getByRole("button", { name: "Close" }));
    await closed();

    await open("crusty");
    await press();
    await closed();
    await open("crusty");
    await press();
    await closed();

    const tokens = sent.map(({ token }) => token);
    expect(tokens[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(tokens.slice(1, 3)).toEqual([tokens[0], tokens[0]]);
    expect(tokens[3]).not.toBe(tokens[0]);
    expect(sent.map(({ note }) => note)).toEqual(["porn bread", "crusty", "crusty", "crusty"]);
  });

  it("refuses an oversized spoon upload with 413 before buffering the whole body", async () => {
    const upload = oversizedMultipartUpload("http://localhost/recipes/x", cookSessionCookie);

    const thrown = await action({
      request: upload.request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(413);
    expect(await (thrown as Response).text()).toBe(FOOD_IMAGE_SIZE_MESSAGE);
    expect(upload.pulled()).toBeLessThanOrEqual(upload.readLimit);
    expect(await db.recipeSpoon.count({ where: { recipeId } })).toBe(0);
  });

  it("action with intent=createSpoon creates a RecipeSpoon as the requesting user", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "delicious");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    const stored = await db.recipeSpoon.findMany({
      where: { recipeId, chefId: cookUserId },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0].note).toBe("delicious");
  });

  it("action with intent=createSpoon answers 404 for a recipe in the trash and writes nothing", async () => {
    await db.recipe.update({ where: { id: recipeId }, data: { deletedAt: new Date() } });
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "too late");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;

    await expect(
      action({ request, params: { id: recipeId }, context: { cloudflare: { env: null } } as any }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(db.recipeSpoon.count({ where: { recipeId } })).resolves.toBe(0);
  });

  it("action with intent=createSpoon ignores forged cover opt-in from non-owners", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", validImageFile("guest-spoon.png"));
    fd.append("useAsRecipeCover", "true");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;

    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });

    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    await expect(db.recipeSpoon.findMany({ where: { recipeId, chefId: cookUserId } }))
      .resolves.toMatchObject([{ photoUrl: expect.any(String) }]);
    await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: null,
      activeCoverVariant: null,
      coverMode: "auto",
    });
  });

  it("action with intent=createSpoon lets the recipe chef log an origin cook without a photo", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "first cook, no camera");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;

    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });

    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    expect(data?.isOriginCook).toBe(true);
    await expect(db.recipeSpoon.findMany({ where: { recipeId, chefId: chefUserId } }))
      .resolves.toMatchObject([{ note: "first cook, no camera", photoUrl: null }]);
    await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(0);
  });

  it("action with intent=createSpoon as the origin cook writes a RecipeCover row and attempts stylization inline", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", validImageFile("spoon.png"));
    const captured: Promise<unknown>[] = [];
    const waitUntil = vi.fn((promise: Promise<unknown>) => {
      captured.push(promise);
    });
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;
    const response = await action({
      request,
      params: { id: recipeId },
      context: {
        cloudflare: { env: null, ctx: { waitUntil } as any },
      } as any,
    });
    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    const covers = await db.recipeCover.findMany({ where: { recipeId } });
    expect(covers).toHaveLength(1);
    expect(covers[0].sourceType).toBe("spoon");
    expect(covers[0].sourceSpoonId).not.toBeNull();
    expect(covers[0]).toMatchObject({
      status: "processing",
      generationStatus: "processing",
      createdById: chefUserId,
    });
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: covers[0].id,
      activeCoverVariant: "image",
      coverMode: "auto",
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
    await expect(captured[0]).resolves.toBeUndefined();
  });

  it("action with intent=createSpoon as the origin cook does not seed a cover when a real active cover exists", async () => {
    const activeCover = await db.recipeCover.create({
      data: {
        recipeId,
        imageUrl: "/photos/recipes/existing.jpg",
        sourceType: "chef-upload",
        status: "ready",
      },
    });
    await db.recipe.update({
      where: { id: recipeId },
      data: {
        activeCoverId: activeCover.id,
        activeCoverVariant: "image",
        coverMode: "manual",
      },
    });
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", validImageFile("spoon.png"));
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;

    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });

    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    await expect(db.recipeCover.count({ where: { recipeId } })).resolves.toBe(1);
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: activeCover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
  });

  it("action with intent=createSpoon lets a later chef spoon explicitly replace the cover", async () => {
    await db.recipeSpoon.create({
      data: { chefId: chefUserId, recipeId, note: "first cook" },
    });
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", validImageFile("second-spoon.png"));
    fd.append("useAsRecipeCover", "true");
    const captured: Promise<unknown>[] = [];
    const waitUntil = vi.fn((promise: Promise<unknown>) => {
      captured.push(promise);
    });
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;

    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null, ctx: { waitUntil } as any } } as any,
    });

    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    expect(data?.isOriginCook).toBe(false);
    const cover = await db.recipeCover.findFirstOrThrow({ where: { recipeId } });
    expect(cover).toMatchObject({
      sourceType: "spoon",
      status: "processing",
      generationStatus: "processing",
      createdById: chefUserId,
    });
    expect(cover.sourceSpoonId).not.toBeNull();
    await expect(
      db.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { activeCoverId: true, activeCoverVariant: true, coverMode: true },
      }),
    ).resolves.toEqual({
      activeCoverId: cover.id,
      activeCoverVariant: "image",
      coverMode: "manual",
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(1);
  });

  it("action with intent=createSpoon rejects a GIF spoon photo with 400", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", new File([new TextEncoder().encode("GIF89a")], "animated.gif", { type: "image/gif" }));
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;

    const refused = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });

    expect(refused).toMatchObject({ data: { intent: "createSpoon", error: "Photos must be JPG, PNG, or WebP." }, init: { status: 400 } });
  });

  it("action with intent=createSpoon rejects an empty payload with 400", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    const refused = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });

    expect(refused).toMatchObject({ data: { intent: "createSpoon", error: expect.stringContaining("at least one of") }, init: { status: 400 } });
  });

  it("action with intent=deleteSpoon soft-deletes a spoon owned by the requester", async () => {
    const spoon = await db.recipeSpoon.create({
      data: { chefId: cookUserId, recipeId, note: "to delete" },
    });
    const fd = new UndiciFormData();
    fd.append("intent", "deleteSpoon");
    fd.append("spoonId", spoon.id);
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    const reloaded = await db.recipeSpoon.findUniqueOrThrow({
      where: { id: spoon.id },
    });
    expect(reloaded.deletedAt).not.toBeNull();
  });

  it("action with intent=createSpoon stores a nextTime field when supplied", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("nextTime", "more thyme");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    const response = await action({
      request,
      params: { id: recipeId },
      context: {
        cloudflare: { env: { OPENAI_API_KEY: "test-key" } },
      } as any,
    });
    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    const spoons = await db.recipeSpoon.findMany({
      where: { recipeId, chefId: cookUserId },
    });
    expect(spoons).toHaveLength(1);
    expect(spoons[0].nextTime).toBe("more thyme");
  });

  async function postCookedAt(cookedAt: string) {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "ok");
    fd.append("cookedAt", cookedAt);
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    return action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
  }

  it("action with intent=createSpoon stores a cookedAt instant exactly as sent", async () => {
    const { data } = extractResponseData(await postCookedAt("2025-08-15T17:30:00.000Z"));
    expect(data?.success).toBe(true);
    const spoons = await db.recipeSpoon.findMany({
      where: { recipeId, chefId: cookUserId },
    });
    expect(spoons).toHaveLength(1);
    expect(spoons[0].cookedAt.toISOString()).toBe("2025-08-15T17:30:00.000Z");
  });

  it("action with intent=createSpoon accepts a cookedAt with a UTC offset", async () => {
    const { data } = extractResponseData(await postCookedAt("2025-08-15T10:30-07:00"));
    expect(data?.success).toBe(true);
    const spoons = await db.recipeSpoon.findMany({
      where: { recipeId, chefId: cookUserId },
    });
    expect(spoons[0].cookedAt.toISOString()).toBe("2025-08-15T17:30:00.000Z");
  });

  it("action with intent=createSpoon rejects a cookedAt with no timezone with 400 instead of reading it as UTC", async () => {
    let caught: unknown = null;
    try {
      await postCookedAt("2025-08-15T10:30");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Response);
    expect((caught as Response).status).toBe(400);
    expect(await (caught as Response).text()).toBe("Invalid cookedAt: send an ISO 8601 instant with a timezone");
    expect(await db.recipeSpoon.count({ where: { recipeId, chefId: cookUserId } })).toBe(0);
  });

  it("action with intent=createSpoon rejects an instant-shaped cookedAt that is not a real time with 400", async () => {
    await expect(postCookedAt("2025-13-45T25:99:00Z")).rejects.toMatchObject({ status: 400 });
    expect(await db.recipeSpoon.count({ where: { recipeId, chefId: cookUserId } })).toBe(0);
  });

  it("action with intent=createSpoon rejects an invalid cookedAt with 400", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "ok");
    fd.append("cookedAt", "not a date");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    let caught: unknown = null;
    try {
      await action({
        request,
        params: { id: recipeId },
        context: { cloudflare: { env: null } } as any,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Response);
    expect((caught as Response).status).toBe(400);
  });

  it("action with intent=createSpoon as the origin cook runs stylization inline when no waitUntil is present", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("photo", validImageFile("spoon.png"));
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: chefSessionCookie },
      body: fd,
    }) as unknown as Request;
    const response = await action({
      request,
      params: { id: recipeId },
      context: { cloudflare: { env: null } } as any,
    });
    const { data } = extractResponseData(response);
    expect(data?.success).toBe(true);
    const covers = await db.recipeCover.findMany({ where: { recipeId } });
    expect(covers).toHaveLength(1);
  });

  it("action with intent=deleteSpoon requires a spoonId (400)", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "deleteSpoon");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    let caught: unknown = null;
    try {
      await action({
        request,
        params: { id: recipeId },
        context: { cloudflare: { env: null } } as any,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Response);
    expect((caught as Response).status).toBe(400);
  });

  it("action with intent=createSpoon rethrows non-spoon errors (e.g. missing recipe FK)", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "createSpoon");
    fd.append("note", "ok");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    await expect(
      action({
        request,
        params: { id: "missing-recipe-fk" },
        context: { cloudflare: { env: null } } as any,
      }),
    ).rejects.toThrowError();
  });

  it("action with intent=deleteSpoon returns 404 for an unknown spoonId", async () => {
    const fd = new UndiciFormData();
    fd.append("intent", "deleteSpoon");
    fd.append("spoonId", "does-not-exist");
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    let caught: unknown = null;
    try {
      await action({
        request,
        params: { id: recipeId },
        context: { cloudflare: { env: null } } as any,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Response);
    expect((caught as Response).status).toBe(404);
  });

  it("action with intent=deleteSpoon refuses to delete another user's spoon", async () => {
    const spoon = await db.recipeSpoon.create({
      data: { chefId: chefUserId, recipeId, photoUrl: "/x" },
    });
    const fd = new UndiciFormData();
    fd.append("intent", "deleteSpoon");
    fd.append("spoonId", spoon.id);
    const request = new UndiciRequest("http://localhost/recipes/x", {
      method: "POST",
      headers: { cookie: cookSessionCookie },
      body: fd,
    }) as unknown as Request;
    let caught: unknown = null;
    try {
      await action({
        request,
        params: { id: recipeId },
        context: { cloudflare: { env: null } } as any,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Response);
    expect((caught as Response).status).toBe(403);
  });
});
