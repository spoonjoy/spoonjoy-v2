import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/analytics-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/analytics-server")>()),
  captureException: vi.fn(() => Promise.resolve()),
}));

import { Request as UndiciRequest, FormData as UndiciFormData } from "undici";
import { renderToString } from "react-dom/server";
import { redirect, useLoaderData, useNavigate } from "react-router";
import { act as reactAct, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestRoutesStub, createTestRecipe, createTestUser } from "../utils";
import { db } from "~/lib/db.server";
import { sessionStorage } from "~/lib/session.server";
import { D1WriteUnavailableError, D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import { OBJECTIONABLE_CONTENT_MESSAGE } from "~/lib/objectionable-terms";
import PlanPage, { action, clientLoader, loader, meta } from "~/routes/plan";
import { WeekListAnswer } from "~/components/plan/week-plan";
import { errorsFor } from "~/domains/planning";
import { keepPageWhenLost } from "~/lib/lost-request";
import { toast } from "~/lib/ouro/toast";
import { Toaster } from "~/components/ouro/toast/toaster";
import { cleanupDatabase } from "../helpers/cleanup";
import { captureException } from "~/lib/analytics-server";

const ENV: Record<string, string> = {};
let chefId: string;
let cookie: string;

function context(env: Record<string, string> | null = ENV) {
  return { cloudflare: { env } } as never;
}

async function signIn(userId: string) {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return (await sessionStorage.commitSession(session)).split(";")[0];
}

function get(path: string, withCookie = true) {
  return new UndiciRequest(`http://localhost:3000${path}`, { headers: withCookie ? { Cookie: cookie } : {} }) as unknown as Request;
}

function post(fields: Record<string, string>) {
  const form = new UndiciFormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return new UndiciRequest("http://localhost:3000/plan", { method: "POST", headers: { Cookie: cookie }, body: form }) as unknown as Request;
}

async function load(path = "/plan?week=2026-11-25", env?: Record<string, string> | null) {
  return loader({ request: get(path), context: context(env), params: {} } as never);
}

async function act(fields: Record<string, string>) {
  return action({ request: post(fields), context: context(), params: {} } as never) as Promise<{ data?: unknown; init?: ResponseInit | null } | Response>;
}

function answer(result: unknown): { data: unknown; status: number } {
  const value = result as { type?: string; data?: unknown; init?: { status?: number } | null };
  return value?.type === "DataWithResponseInit" ? { data: value.data, status: value.init?.status ?? 200 } : { data: value, status: 200 };
}

describe("meal plan route", () => {
  beforeEach(async () => {
    // A fixed clock, outside the week of Nov 23 most tests plan, so "today" never lands in it by chance.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    await cleanupDatabase();
    const chef = await db.user.create({ data: createTestUser() });
    chefId = chef.id;
    cookie = await signIn(chefId);
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await cleanupDatabase();
  });

  it("names the page", () => {
    expect(meta({} as never)).toEqual([
      { title: "Meal plan - Spoonjoy" },
      { name: "description", content: "Plan the week's meals: recipes and notes, day by day." },
    ]);
  });

  describe("loader", () => {
    it("sends a signed-out visitor to sign in", async () => {
      await expect(loader({ request: get("/plan", false), context: context(), params: {} } as never)).rejects.toSatisfy((error: Response) => {
        expect(error.status).toBe(302);
        expect(error.headers.get("Location")).toContain("/login");
        return true;
      });
    });

    it("opens for a signed-in cook with no flag set", async () => {
      await expect(load("/plan", null)).resolves.toMatchObject({ week: { days: expect.any(Array) } });
    });

    it("loads the asked week and the cook's own live recipes to plan, by title", async () => {
      const other = await db.user.create({ data: createTestUser() });
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Zucchini bread" } });
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } });
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Gone soup", deletedAt: new Date() } });
      await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Not mine" } });

      const result = await load();
      expect(result.week.start).toBe("2026-11-23");
      expect(result.week.days).toHaveLength(7);
      expect(result.recipes.map((recipe) => recipe.title)).toEqual(["Apple pie", "Zucchini bread"]);
    });

    it("offers another chef's recipe the page was opened to plan, first and chosen", async () => {
      const other = await db.user.create({ data: createTestUser() });
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } });
      const salmon = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Miso Glazed Salmon" } });
      const gone = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Gone", deletedAt: new Date() } });

      const result = await load(`/plan?week=2026-11-25&recipe=${salmon.id}`);
      expect(result.recipes.map((recipe) => recipe.title)).toEqual(["Miso Glazed Salmon", "Apple pie"]);
      expect(result.chosenRecipeId).toBe(salmon.id);
      expect((await load(`/plan?recipe=${gone.id}`)).chosenRecipeId).toBeNull();
      expect((await load("/plan")).chosenRecipeId).toBeNull();
    });

    it("offers recipes the cook saved to a cookbook, and never shows another cook's private recipe asked for by link", async () => {
      const other = await db.user.create({ data: createTestUser() });
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } });
      const saved = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Borscht", visibility: "public" } });
      const hidden = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Secret Stew", visibility: "private" } });
      const book = await db.cookbook.create({ data: { title: "Soups", authorId: chefId } });
      await db.recipeInCookbook.create({ data: { cookbookId: book.id, recipeId: saved.id, addedById: chefId } });

      const result = await load(`/plan?recipe=${hidden.id}`);
      expect(result.recipes.map((recipe) => recipe.title)).toEqual(["Apple pie", "Borscht"]);
      expect(result.chosenRecipeId).toBeNull();
    });

    it("doesn't list a recipe twice when the cook opens the page to plan their own", async () => {
      const pie = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } });
      const result = await load(`/plan?recipe=${pie.id}`);
      expect(result.recipes.map((recipe) => recipe.title)).toEqual(["Apple pie"]);
      expect(result.chosenRecipeId).toBe(pie.id);
    });

    it("opens on this week when the week asked for is not a day", async () => {
      const result = await load("/plan?week=soon");
      expect(result.week).toMatchObject({ today: "2026-12-16", start: "2026-12-14" });
    });
  });

  describe("adding the week to the shopping list", () => {
    async function recipeWith(title: string, ingredients: Array<[number, string, string]>) {
      return db.recipe.create({
        data: {
          ...createTestRecipe(chefId),
          title,
          steps: {
            create: [{
              stepNum: 1,
              description: "Cook it",
              ingredients: {
                create: ingredients.map(([quantity, unit, name]) => ({
                  quantity,
                  unit: { connectOrCreate: { where: { name: unit }, create: { name: unit } } },
                  ingredientRef: { connectOrCreate: { where: { name }, create: { name } } },
                })),
              },
            }],
          },
        },
      });
    }

    async function listItems() {
      const items = await db.shoppingListItem.findMany({ where: { deletedAt: null }, include: { ingredientRef: true, unit: true } });
      return items.map((item) => ({ name: item.ingredientRef.name, quantity: item.quantity, unit: item.unit?.name ?? null })).sort((a, b) => a.name.localeCompare(b.name));
    }

    it("puts the week's meals on the list at their planned servings, merging the same ingredient, and records them on the meals", async () => {
      const rice = await recipeWith("Lemon Herb Rice", [[200, "g", "rice"], [1, "whole", "lemon"]]);
      const salmon = await recipeWith("Miso Salmon", [[2, "whole", "lemon"], [300, "g", "salmon"]]);
      await act({ intent: "add-recipe", entryToken: "t-1", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: "2" });
      await act({ intent: "add-recipe", entryToken: "t-2", date: "2026-11-25", mealType: "lunch", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-recipe", entryToken: "t-3", date: "2026-11-26", mealType: "dinner", recipeId: salmon.id, scaleFactor: "1" });
      await act({ intent: "add-recipe", entryToken: "t-4", date: "2026-11-30", mealType: "dinner", recipeId: salmon.id, scaleFactor: "1" });

      const result = answer(await act({ intent: "add-week-to-list", week: "2026-11-23" }));

      expect(result.data).toEqual({ intent: "add-week-to-list", added: { meals: 3, missing: 0, planned: 3, gone: 0 } });
      expect(await listItems()).toEqual([
        { name: "lemon", quantity: 5, unit: "whole" },
        { name: "rice", quantity: 600, unit: "g" },
        { name: "salmon", quantity: 300, unit: "g" },
      ]);
      const listed = await db.planEntry.findMany({ select: { date: true, listedScale: true }, orderBy: { date: "asc" } });
      expect(listed).toEqual([
        { date: "2026-11-23", listedScale: 2 },
        { date: "2026-11-25", listedScale: 1 },
        { date: "2026-11-26", listedScale: 1 },
        { date: "2026-11-30", listedScale: 0 },
      ]);
    });

    it("adds nothing more when sent again, and only a meal planned since when sent after it", async () => {
      const rice = await recipeWith("Lemon Herb Rice", [[200, "g", "rice"]]);
      const salmon = await recipeWith("Miso Salmon", [[300, "g", "salmon"]]);
      await act({ intent: "add-recipe", entryToken: "t-1", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-week-to-list", week: "2026-11-23" });

      expect(answer(await act({ intent: "add-week-to-list", week: "2026-11-23" })).data).toEqual({ intent: "add-week-to-list", added: { meals: 0, missing: 0, planned: 1, gone: 0 } });
      await act({ intent: "add-recipe", entryToken: "t-2", date: "2026-11-24", mealType: "dinner", recipeId: salmon.id, scaleFactor: "1" });
      expect(answer(await act({ intent: "add-week-to-list", week: "2026-11-23" })).data).toEqual({ intent: "add-week-to-list", added: { meals: 1, missing: 0, planned: 2, gone: 0 } });
      expect(await listItems()).toEqual([
        { name: "rice", quantity: 200, unit: "g" },
        { name: "salmon", quantity: 300, unit: "g" },
      ]);
    });

    it("adds nothing when the week has no recipes, and refuses a week that isn't a day", async () => {
      expect(answer(await act({ intent: "add-week-to-list", week: "2026-11-23" })).data).toEqual({ intent: "add-week-to-list", added: { meals: 0, missing: 0, planned: 0, gone: 0 } });
      expect(await listItems()).toEqual([]);
      const refused = answer(await act({ intent: "add-week-to-list", week: "soon" }));
      expect(refused).toMatchObject({ status: 400, data: { intent: "add-week-to-list", errors: { general: "Choose a week to shop for." } } });
    });
  });

  describe("action", () => {
    it("plans a recipe at a scale and sends the cook to the week it landed in", async () => {
      const recipe = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      const result = await act({ intent: "add-recipe", entryToken: "token-recipe-1", date: "2026-11-24", mealType: "dinner", recipeId: recipe.id, scaleFactor: "2" });
      expect(result).toBeInstanceOf(Response);
      expect((result as Response).headers.get("Location")).toBe("/plan?week=2026-11-24");
      const [entry] = await db.planEntry.findMany();
      expect(entry).toMatchObject({ kind: "recipe", recipeId: recipe.id, recipeTitle: "Lemon Herb Rice", scaleFactor: 2, date: "2026-11-24", mealType: "dinner" });
    });

    it("adds a note once when the same form is sent twice", async () => {
      const fields = { intent: "add-note", entryToken: "token-note-1", date: "2026-11-26", mealType: "lunch", title: "Eat out", note: "Tacos" };
      await act(fields);
      await act(fields);
      expect(await db.planEntry.findMany({ select: { kind: true, title: true, note: true } })).toEqual([{ kind: "note", title: "Eat out", note: "Tacos" }]);
    });

    it("plans an edited meal sent again before the first answer arrived, instead of dropping the edit", async () => {
      const fields = { intent: "add-note", entryToken: "token-note-1", date: "2026-11-26", mealType: "dinner", title: "Pizza" };
      await act(fields);
      await act({ ...fields, title: "Tacos" });
      expect((await db.planEntry.findMany({ select: { title: true } })).map((entry) => entry.title).sort()).toEqual(["Pizza", "Tacos"]);
    });

    it("adds a note without a token too", async () => {
      await act({ intent: "add-note", date: "2026-11-26", mealType: "lunch", title: "Leftovers" });
      expect(await db.planEntry.count()).toBe(1);
    });

    it("answers a refused entry with its reason, on the form it came from", async () => {
      expect(answer(await act({ intent: "add-note", date: "2026-11-26", mealType: "lunch", title: " " }))).toEqual({
        status: 400,
        data: { intent: "add-note", errors: { general: "Give the note a title." } },
      });
      expect(answer(await act({ intent: "add-recipe", date: "2026-11-26", mealType: "lunch", recipeId: "missing", scaleFactor: "x" }))).toEqual({
        status: 400,
        data: { intent: "add-recipe", errors: { general: "Servings must be more than none and at most 50 times the recipe." } },
      });
      expect(answer(await act({ intent: "add-note", date: "2026-11-26", mealType: "lunch", title: "porn night" }))).toEqual({
        status: 400,
        data: { intent: "add-note", errors: { general: OBJECTIONABLE_CONTENT_MESSAGE } },
      });
    });

    it("removes an entry from the cook's plan", async () => {
      await act({ intent: "add-note", entryToken: "token-note-2", date: "2026-11-26", mealType: "lunch", title: "Eat out" });
      const [entry] = await db.planEntry.findMany();
      const result = await act({ intent: "remove", entryId: entry.id });
      expect(answer(result)).toEqual({ status: 200, data: { intent: "remove", removed: true } });
      expect((await load("/plan?week=2026-11-26")).week.days[3].entries).toEqual([]);
    });

    it("removes nothing when no entry is named", async () => {
      expect(answer(await act({ intent: "remove" }))).toEqual({ status: 200, data: { intent: "remove", removed: false } });
    });

    it("refuses an intent it doesn't know", async () => {
      expect(answer(await act({ intent: "explode" }))).toEqual({ status: 400, data: { intent: "explode", errors: { general: "That isn't something the plan can do." } } });
      expect(answer(await act({}))).toEqual({ status: 400, data: { errors: { general: "That isn't something the plan can do." } } });
    });

    it("keeps the form as it was and says so when the database is busy", async () => {
      vi.spyOn(db.planEntry, "create").mockRejectedValueOnce(new D1WriteUnavailableError("plan_entry.add", new Error("busy")));
      const result = answer(await act({ intent: "add-note", entryToken: "token-note-3", date: "2026-11-26", mealType: "lunch", title: "Eat out" }));
      expect(result.status).toBe(503);
      expect(result.data).toMatchObject({ intent: "add-note", error: D1_WRITE_UNAVAILABLE_MESSAGE, retryable: true });
    });

    it("lets any other failure through", async () => {
      vi.spyOn(db.planEntry, "updateMany").mockRejectedValueOnce(new Error("boom"));
      await expect(act({ intent: "remove", entryId: "x" })).rejects.toThrow("boom");
    });

    it("reports an unexpected failure with the plan action that hit it", async () => {
      const waitUntil = vi.fn();
      const failure = new Error("boom");
      vi.spyOn(db.planEntry, "updateMany").mockRejectedValueOnce(failure);
      const withTelemetry = { cloudflare: { env: { ...ENV, POSTHOG_KEY: "phc_test" }, ctx: { waitUntil } } } as never;
      await expect(action({ request: post({ intent: "remove", entryId: "x" }), context: withTelemetry, params: {} } as never)).rejects.toBe(failure);
      expect(captureException).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true }),
        expect.objectContaining({ error: failure, distinctId: chefId, route: "/plan", method: "POST", extras: { action: "plan_remove" } }),
      );
      expect(waitUntil).toHaveBeenCalledTimes(1);
    });
  });

  describe("page", () => {
    async function renderPage(actionData?: unknown) {
      const data = await load();
      const Stub = createTestRoutesStub([{ path: "/plan", Component: PlanPage, loader: () => data, action: () => actionData ?? null }]);
      render(<Stub initialEntries={["/plan"]} />);
      await screen.findByRole("heading", { level: 1 });
      return data;
    }

    it("shows each day of the week with its meals, recipes linking to themselves", async () => {
      const recipe = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      await act({ intent: "add-recipe", entryToken: "token-recipe-2", date: "2026-11-24", mealType: "dinner", recipeId: recipe.id, scaleFactor: "2" });
      await act({ intent: "add-note", entryToken: "token-note-4", date: "2026-11-24", mealType: "lunch", title: "Eat out", note: "Tacos" });
      await act({ intent: "add-note", entryToken: "token-note-5", date: "2026-11-25", mealType: "snack", title: "Fruit" });
      await renderPage();

      expect(screen.getByRole("heading", { level: 1, name: "Week of Nov 23" })).toBeTruthy();
      const tuesday = screen.getByRole("region", { name: "Tuesday, Nov 24" });
      expect(within(tuesday).getByRole("link", { name: /Lemon Herb Rice/ }).getAttribute("href")).toBe(`/recipes/${recipe.id}?scale=2`);
      expect(within(tuesday).getByText("Dinner · 2× the recipe")).toBeTruthy();
      expect(within(tuesday).getByText("Eat out")).toBeTruthy();
      expect(within(tuesday).getByText("Lunch · Tacos")).toBeTruthy();
      expect(within(tuesday).getByRole("button", { name: "Remove Eat out from Tuesday" })).toBeTruthy();
      expect(within(screen.getByRole("region", { name: "Wednesday, Nov 25" })).getByText("Snack")).toBeTruthy();
      expect(within(tuesday).queryByRole("button", { name: "Plan a meal for Tuesday" })).toBeNull();
      expect(screen.getByRole("link", { name: "Previous week" }).getAttribute("href")).toBe("/plan?week=2026-11-16");
      expect(screen.getByRole("link", { name: "Next week" }).getAttribute("href")).toBe("/plan?week=2026-11-30");
      expect(screen.getByRole("link", { name: "This week" }).getAttribute("href")).toBe("/plan");
    });

    it("says when the cook last made a planned recipe, with the year when it wasn't this one", async () => {
      const rice = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Rice" } });
      const stew = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Old Stew" } });
      await db.recipeSpoon.createMany({
        data: [
          { chefId, recipeId: rice.id, cookedAt: new Date("2026-11-02T18:00:00Z") },
          { chefId, recipeId: stew.id, cookedAt: new Date("2025-06-09T18:00:00Z") },
        ],
      });
      await act({ intent: "add-recipe", entryToken: "token-last-1", date: "2026-11-24", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-recipe", entryToken: "token-last-2", date: "2026-11-25", mealType: "lunch", recipeId: stew.id, scaleFactor: "2" });
      await renderPage();
      expect(within(screen.getByRole("region", { name: "Tuesday, Nov 24" })).getByText("Dinner · Last made Nov 2")).toBeTruthy();
      expect(within(screen.getByRole("region", { name: "Wednesday, Nov 25" })).getByText("Lunch · 2× the recipe · Last made Jun 9, 2025")).toBeTruthy();
    });

    it("links a meal planned at another scale to the recipe at those servings", async () => {
      const rice = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Scaled Rice" } });
      await act({ intent: "add-recipe", entryToken: "token-scale-1", date: "2026-11-24", mealType: "dinner", recipeId: rice.id, scaleFactor: "1.5" });
      await act({ intent: "add-recipe", entryToken: "token-scale-2", date: "2026-11-25", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await renderPage();
      expect(within(screen.getByRole("region", { name: "Tuesday, Nov 24" })).getByRole("link", { name: /Scaled Rice/ })).toHaveAttribute("href", `/recipes/${rice.id}?scale=1.5`);
      expect(within(screen.getByRole("region", { name: "Wednesday, Nov 25" })).getByRole("link", { name: /Scaled Rice/ })).toHaveAttribute("href", `/recipes/${rice.id}`);
    });

    it("keeps a deleted recipe's meal readable without a link", async () => {
      const recipe = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Gone Soup" } });
      await act({ intent: "add-recipe", entryToken: "token-recipe-3", date: "2026-11-24", mealType: "dinner", recipeId: recipe.id, scaleFactor: "1" });
      await db.recipe.delete({ where: { id: recipe.id } });
      await renderPage();
      const tuesday = screen.getByRole("region", { name: "Tuesday, Nov 24" });
      expect(within(tuesday).getByText("Gone Soup")).toBeTruthy();
      expect(within(tuesday).queryByRole("link", { name: /Gone Soup/ })).toBeNull();
      expect(within(tuesday).getByText("Dinner")).toBeTruthy();
    });

    /** The page on a stub whose loader and action are the route's own, so an add lands and the week reloads. */
    function renderLive(path = "/plan?week=2026-11-25") {
      const Stub = createTestRoutesStub([{
        path: "/plan",
        Component: PlanPage,
        loader: () => load(path),
        action: async ({ request }: { request: Request }) => {
          const fields = Object.fromEntries(await request.formData()) as Record<string, string>;
          const result = await act(fields);
          // The route redirects to the week it added to; the stub stays on this week.
          return result instanceof Response ? redirect("/plan") : result;
        },
      }]);
      render(<Stub initialEntries={["/plan"]} />);
      // A sheet open from the start hides the page from the accessibility tree.
      return screen.findByRole("heading", { level: 1, hidden: true });
    }

    it("gives a day with meals an Add that opens the recipe-or-note sheet with that day chosen, and an empty day only its own button", async () => {
      const user = userEvent.setup();
      await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      await act({ intent: "add-note", entryToken: "token-note-add-1", date: "2026-11-24", mealType: "dinner", title: "Leftovers" });
      await renderLive();

      // One control for one action: an empty day is planned from its own button, with no Add in its header.
      const monday = screen.getByRole("region", { name: "Monday, Nov 23" });
      expect(within(monday).queryByRole("button", { name: "Add to Monday" })).toBeNull();
      expect(within(monday).getByRole("button", { name: "Plan a meal for Monday" })).toBeTruthy();
      const tuesday = screen.getByRole("region", { name: "Tuesday, Nov 24" });
      await user.click(within(tuesday).getByRole("button", { name: "Add to Tuesday" }));
      const sheet = await screen.findByRole("dialog", { name: "Add to Tuesday, Nov 24" });
      expect((within(sheet).getByRole("combobox", { name: "Recipe" }) as HTMLSelectElement).value).toBeTruthy();
      expect(within(sheet).queryByRole("combobox", { name: "Day" })).toBeNull();
      expect(within(sheet).queryByRole("textbox", { name: "Title" })).toBeNull();

      await user.click(within(sheet).getByRole("radio", { name: "Note" }));
      await user.type(within(sheet).getByRole("textbox", { name: "Title" }), "Eat out");
      await user.click(within(sheet).getByRole("button", { name: "Add note" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(within(screen.getByRole("region", { name: "Tuesday, Nov 24" })).getByText("Eat out")).toBeTruthy();
      expect(await db.planEntry.findMany({ where: { title: "Eat out" }, select: { date: true, mealType: true, title: true } })).toEqual([{ date: "2026-11-24", mealType: "dinner", title: "Eat out" }]);
    });

    it("plans a recipe from a day's sheet on that day, at the scale chosen", async () => {
      const user = userEvent.setup();
      const recipe = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      await renderLive();

      await user.click(within(screen.getByRole("region", { name: "Thursday, Nov 26" })).getByRole("button", { name: "Plan a meal for Thursday" }));
      const sheet = await screen.findByRole("dialog", { name: "Add to Thursday, Nov 26" });
      await user.selectOptions(within(sheet).getByRole("combobox", { name: "Meal" }), "lunch");
      const scale = within(sheet).getByRole("textbox", { name: "Scale" });
      await user.clear(scale);
      await user.type(scale, "2");
      await user.click(within(sheet).getByRole("button", { name: "Add to plan" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(within(screen.getByRole("region", { name: "Thursday, Nov 26" })).getByRole("link", { name: /Lemon Herb Rice/ })).toBeTruthy();
      expect(await db.planEntry.findMany({ select: { date: true, mealType: true, recipeId: true, scaleFactor: true } })).toEqual([
        { date: "2026-11-26", mealType: "lunch", recipeId: recipe.id, scaleFactor: 2 },
      ]);
    });

    it("makes an empty day the add target, in place of saying nothing is planned", async () => {
      const user = userEvent.setup();
      await renderLive();

      expect(screen.queryByText("Nothing planned yet.")).toBeNull();
      const monday = screen.getByRole("region", { name: "Monday, Nov 23" });
      await user.click(within(monday).getByRole("button", { name: "Plan a meal for Monday" }));
      const sheet = await screen.findByRole("dialog", { name: "Add to Monday, Nov 23" });
      await user.click(within(sheet).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("keeps the sheet open with the error on the form that sent it", async () => {
      const user = userEvent.setup();
      await renderLive();

      await user.click(within(screen.getByRole("region", { name: "Monday, Nov 23" })).getByRole("button", { name: "Plan a meal for Monday" }));
      const sheet = await screen.findByRole("dialog", { name: "Add to Monday, Nov 23" });
      // No recipes yet: the sheet opens on the note, and the recipe side offers to write one.
      await user.click(within(sheet).getByRole("radio", { name: "Recipe" }));
      expect(within(sheet).getByRole("link", { name: "Write a recipe" }).getAttribute("href")).toBe("/recipes/new");
      await user.click(within(sheet).getByRole("radio", { name: "Note" }));
      await user.type(within(sheet).getByRole("textbox", { name: "Title" }), "   ");
      await user.click(within(sheet).getByRole("button", { name: "Add note" }));

      expect(await within(screen.getByRole("dialog", { name: "Add to Monday, Nov 23" })).findByText("Give the note a title.")).toBeTruthy();
      expect(await db.planEntry.count()).toBe(0);
    });

    it("opens the sheet on the recipe a recipe's page sent the cook to plan", async () => {
      const other = await db.user.create({ data: createTestUser() });
      const salmon = await db.recipe.create({ data: { ...createTestRecipe(other.id), title: "Miso Glazed Salmon" } });
      await renderLive(`/plan?week=2026-11-25&recipe=${salmon.id}`);
      const sheet = await screen.findByRole("dialog", { name: "Add to Monday, Nov 23" });
      expect((within(sheet).getByRole("combobox", { name: "Recipe" }) as HTMLSelectElement).value).toBe(salmon.id);
    });

    it("shows a moved-in recipe meal that came without its title by its own title", async () => {
      const plan = await db.mealPlan.upsert({ where: { ownerId: chefId }, create: { ownerId: chefId }, update: {} });
      await db.planEntry.create({ data: { mealPlanId: plan.id, date: "2026-11-24", mealType: "dinner", kind: "recipe", title: "Grandma's stew" } });
      await renderPage();
      expect(within(screen.getByRole("region", { name: "Tuesday, Nov 24" })).getByText("Grandma's stew")).toBeTruthy();
    });

    it("puts an answer's errors on the form that sent it, a busy database's message included", () => {
      expect(errorsFor(undefined, "add-note")).toBeUndefined();
      expect(errorsFor({ intent: "add-recipe", errors: { general: "Choose a recipe." } }, "add-note")).toBeUndefined();
      expect(errorsFor({ intent: "add-note", errors: { general: "Give the note a title." } }, "add-note")).toEqual({ general: "Give the note a title." });
      expect(errorsFor({ intent: "add-note", error: D1_WRITE_UNAVAILABLE_MESSAGE }, "add-note")).toEqual({ general: D1_WRITE_UNAVAILABLE_MESSAGE });
    });

    it("offers to add the week's meals not on the list yet, counting them, and says once they all are", async () => {
      await renderPage();
      expect(screen.queryByRole("button", { name: /to the list|on your list/ })).toBeNull();

      const rice = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      const salmon = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Miso Salmon" } });
      await act({ intent: "add-recipe", entryToken: "t-list-1", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-note", entryToken: "t-list-2", date: "2026-11-24", mealType: "dinner", title: "Eat out" });
      cleanup();
      await renderPage();
      const form = screen.getByRole("button", { name: "Add 1 meal to the list" }).closest("form")!;
      expect(form.querySelector<HTMLInputElement>('input[name="intent"]')!.value).toBe("add-week-to-list");
      expect(form.querySelector<HTMLInputElement>('input[name="week"]')!.value).toBe("2026-11-23");
      expect(screen.queryByText(/On your list/)).toBeNull();

      await act({ intent: "add-week-to-list", week: "2026-11-23" });
      cleanup();
      await renderPage();
      expect(screen.getByRole("button", { name: "This week is on your list" })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByText("Dinner · On your list")).toBeInTheDocument();

      await act({ intent: "add-recipe", entryToken: "t-list-3", date: "2026-11-25", mealType: "lunch", recipeId: salmon.id, scaleFactor: "1" });
      cleanup();
      await renderPage();
      expect(screen.getByRole("button", { name: "Add 1 meal to the list" })).not.toHaveAttribute("aria-disabled");
    });

    /** Sends the form of the page's button `name`, as last rendered, and reads what the page then says. */
    async function press(name: string) {
      const form = screen.getByRole("button", { name }).closest("form")!;
      const fields = Object.fromEntries([...form.querySelectorAll("input")].map((input) => [input.name, input.value]));
      const { data: said } = answer(await act(fields));
      const { container } = render(<WeekListAnswer answer={said as never} />);
      return within(container).getByRole("status").textContent;
    }

    it("says so when another device removed the meals this page still shows, instead of that they were on the list", async () => {
      const rice = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      const salmon = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Miso Salmon" } });
      await act({ intent: "add-recipe", entryToken: "t-gone-1", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-recipe", entryToken: "t-gone-2", date: "2026-11-24", mealType: "dinner", recipeId: salmon.id, scaleFactor: "1" });
      const removeOne = async (title: string) => {
        const { id } = await db.planEntry.findFirstOrThrow({ where: { recipeTitle: title } });
        await act({ intent: "remove", entryId: id });
      };
      await renderPage();
      await removeOne("Miso Salmon");
      expect(await press("Add 2 meals to the list")).toBe("Added 1 meal to your shopping list; 1 meal is no longer in this week's plan. Open the list");
      expect(await press("Add 2 meals to the list")).toBe("1 meal is no longer in this week's plan. The rest were already on the list, so nothing more went on it.");
      await removeOne("Lemon Herb Rice");
      expect(await press("Add 2 meals to the list")).toBe("This week no longer has any meals to shop for, so nothing was added to the list.");
    });

    it.each(["deleted", "gone with its cook's account"])("says each time that a planned recipe is no longer available once it is %s, never that it was on the list", async (how) => {
      const rice = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Lemon Herb Rice" } });
      const salmon = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Miso Salmon" } });
      await act({ intent: "add-recipe", entryToken: "t-lost-1", date: "2026-11-23", mealType: "dinner", recipeId: rice.id, scaleFactor: "1" });
      await act({ intent: "add-recipe", entryToken: "t-lost-2", date: "2026-11-24", mealType: "dinner", recipeId: salmon.id, scaleFactor: "1" });
      await renderPage();
      if (how === "deleted") await db.recipe.update({ where: { id: salmon.id }, data: { deletedAt: new Date() } });
      else await db.recipe.delete({ where: { id: salmon.id } });

      expect(await press("Add 2 meals to the list")).toBe("Added 1 meal to your shopping list; 1 recipe is no longer available. Open the list");
      expect(await press("Add 2 meals to the list")).toBe("Added 0 meals to your shopping list; 1 recipe is no longer available. Open the list");
      expect(await db.planEntry.findFirstOrThrow({ where: { recipeTitle: "Miso Salmon" } })).toMatchObject({ listedScale: 0 });
    });

    it("says what went on the list, and what couldn't", () => {
      const { container, rerender } = render(<WeekListAnswer answer={undefined} />);
      // Only what this shows: HX's announcer for busy buttons is a status too, and stays on the page.
      const shown = within(container);
      expect(shown.queryByRole("status")).toBeNull();
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 2, missing: 0, planned: 2, gone: 0 } }} />);
      expect(shown.getByRole("status").textContent).toBe("Added 2 meals to your shopping list. Open the list");
      expect(shown.getByRole("link", { name: "Open the list" }).getAttribute("href")).toBe("/shopping-list");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 1, missing: 1, planned: 2, gone: 0 } }} />);
      expect(shown.getByRole("status").textContent).toBe("Added 1 meal to your shopping list; 1 recipe is no longer available. Open the list");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 0, missing: 2, planned: 2, gone: 0 } }} />);
      expect(shown.getByRole("status").textContent).toBe("Added 0 meals to your shopping list; 2 recipes are no longer available. Open the list");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 0, missing: 0, planned: 2, gone: 0 } }} />);
      expect(shown.getByRole("status").textContent).toBe("This week's meals were already on the list, so nothing more went on it.");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 1, missing: 1, planned: 2, gone: 2 } }} />);
      expect(shown.getByRole("status").textContent).toBe("Added 1 meal to your shopping list; 1 recipe is no longer available; 2 meals are no longer in this week's plan. Open the list");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", added: { meals: 0, missing: 0, planned: 1, gone: 1 } }} />);
      expect(shown.getByRole("status").textContent).toBe("1 meal is no longer in this week's plan. The rest were already on the list, so nothing more went on it.");
      rerender(<WeekListAnswer answer={{ intent: "add-note", errors: { general: "Give the note a title." } }} />);
      expect(shown.queryByRole("status")).toBeNull();
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", errors: { general: "Choose a week to shop for." } }} />);
      expect(shown.getByRole("alert")).toHaveTextContent("Choose a week to shop for.");
      rerender(<WeekListAnswer answer={{ intent: "add-week-to-list", error: "busy" }} />);
      expect(shown.queryByRole("alert")).toBeNull();
      expect(shown.queryByRole("status")).toBeNull();
    });

    it("opens on the cook's own day, and tells the server when the browser is somewhere else", async () => {
      vi.setSystemTime(new Date("2026-12-17T02:00:00Z"));
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "America/Los_Angeles" } as Intl.ResolvedDateTimeFormatOptions);
      document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
      const open = () => {
        const request = new UndiciRequest("http://localhost:3000/plan", { headers: { Cookie: `${cookie}; ${document.cookie}` } }) as unknown as Request;
        // The network says Tokyo, where it is already Thursday.
        return loader({ request, context: { cloudflare: { env: ENV, timeZone: "Asia/Tokyo" } }, params: {} } as never);
      };
      const loads = vi.fn(open);
      const Stub = createTestRoutesStub([{ path: "/plan", Component: PlanPage, loader: loads }]);
      const page = render(<Stub initialEntries={["/plan"]} />);
      const wednesday = await screen.findByRole("region", { name: "Wednesday, Dec 16" });
      expect(await within(wednesday).findByText("Today")).toBeTruthy();
      expect(loads).toHaveBeenCalledTimes(2);

      // The browser is known from now on, so the next visit is right the first time.
      page.unmount();
      render(<Stub initialEntries={["/plan"]} />);
      expect(within(await screen.findByRole("region", { name: "Wednesday, Dec 16" })).getByText("Today")).toBeTruthy();
      expect(loads).toHaveBeenCalledTimes(3);
      document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
    });

    describe.each([
      { case: "in the same week", at: "2026-12-17T02:00:00Z", guessed: "Thursday, Dec 17", own: "Wednesday, Dec 16", date: "2026-12-16" },
      { case: "in another week", at: "2026-12-21T02:00:00Z", guessed: "Monday, Dec 21", own: "Sunday, Dec 20", date: "2026-12-20" },
    ])("a recipe's link when the server guesses another day, $case", ({ at, guessed, own, date }) => {
      let pie: string;
      let tart: string;

      beforeEach(async () => {
        vi.setSystemTime(new Date(at));
        vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "America/Los_Angeles" } as Intl.ResolvedDateTimeFormatOptions);
        document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
        pie = (await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } })).id;
        tart = (await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Plum tart" } })).id;
      });

      afterEach(() => {
        document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
      });

      /** Opens the link's sheet, holding the page's second load, the one made for the cook's own day, until `answerSecond`. */
      async function linkedSheet({ cookies = true } = {}) {
        const second = gate();
        const asked = (url: string, init: { method?: string; body?: URLSearchParams } = {}) =>
          ({ request: new UndiciRequest(url, { ...init, headers: { Cookie: cookies ? `${cookie}; ${document.cookie}` : cookie } }) as unknown as Request, context: { cloudflare: { env: ENV, timeZone: "Asia/Tokyo" } }, params: {} }) as never;
        const loads = vi.fn(async ({ request }: { request: Request }) => {
          if (loads.mock.calls.length === 2) await second.opened;
          return { ...(await loader(asked(request.url))), load: loads.mock.calls.length };
        });
        const Stub = createTestRoutesStub([{
          path: "/plan",
          Component: () => <><p>Load {useLoaderData<{ load: number }>().load}</p><PlanPage /></>,
          loader: loads,
          action: async ({ request }: { request: Request }) =>
            action(asked(request.url, { method: "POST", body: new URLSearchParams([...(await request.formData())].map(([name, value]) => [name, String(value)])) })),
        }]);
        const titles = new Set<string>();
        const watcher = new MutationObserver(() => {
          for (const heading of document.querySelectorAll("[role=dialog] h2")) titles.add(heading.textContent!);
        });
        watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
        render(<Stub initialEntries={[`/plan?recipe=${pie}`]} />);
        const sheet = await screen.findByRole("dialog");
        watcher.disconnect();
        const answerSecond = async () => {
          second.open();
          await screen.findByText("Load 2");
          expect(screen.getByRole("region", { name: cookies ? own : guessed, hidden: true })).toBeInTheDocument();
        };
        return { sheet, titles: [...titles], answerSecond };
      }

      it.each(["Recipe", "Note"])("adds a %s on the cook's own day from the sheet's first frame, before the page loads again (#1501)", async (kind) => {
        const { sheet, titles } = await linkedSheet();
        expect(titles).toEqual([`Add to ${own}`]);
        await userEvent.click(within(sheet).getByRole("radio", { name: kind }));
        if (kind === "Note") await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");
        await userEvent.click(within(sheet).getByRole("button", { name: kind === "Recipe" ? "Add to plan" : "Add note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect((await db.planEntry.findMany()).map((entry) => entry.date)).toEqual([date]);
      });

      it("adds on the cook's own day with cookies off, when the server never learns it (#1501)", async () => {
        const { sheet, answerSecond } = await linkedSheet({ cookies: false });
        await answerSecond();
        expect(screen.getByRole("dialog", { name: `Add to ${own}` })).toBe(sheet);
        await userEvent.click(within(sheet).getByRole("button", { name: "Add to plan" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        const planned = await screen.findByRole("region", { name: own });
        expect(within(planned).getByText("Today")).toBeInTheDocument();
        expect((await db.planEntry.findMany()).map((entry) => entry.date)).toEqual([date]);
      });

      it("keeps the sheet open, with the meal, recipe and scale already chosen, when the page loads again", async () => {
        const { sheet, answerSecond } = await linkedSheet();
        await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "Meal" }), "lunch");
        await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "Recipe" }), tart);
        await userEvent.clear(within(sheet).getByRole("textbox", { name: "Scale" }));
        await userEvent.type(within(sheet).getByRole("textbox", { name: "Scale" }), "3");
        await answerSecond();
        await userEvent.click(within(sheet).getByRole("button", { name: "Add to plan" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(await db.planEntry.findMany({ select: { date: true, mealType: true, recipeId: true, scaleFactor: true } })).toEqual([{ date, mealType: "lunch", recipeId: tart, scaleFactor: 3 }]);
      });

      it("keeps a note's meal, title and text already typed when the page loads again", async () => {
        const { sheet, answerSecond } = await linkedSheet();
        await userEvent.click(within(sheet).getByRole("radio", { name: "Note" }));
        await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "Meal" }), "lunch");
        await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");
        await userEvent.type(within(sheet).getByRole("textbox", { name: "Note" }), "Bring salad");
        await answerSecond();
        await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(await db.planEntry.findMany({ select: { date: true, mealType: true, title: true, note: true } })).toEqual([{ date, mealType: "lunch", title: "Pizza night", note: "Bring salad" }]);
      });

      it("keeps the sheet and its words on the cook's own day when loading again fails (#1603)", async () => {
        const asked = (request: Request, body?: URLSearchParams) =>
          ({ request: new UndiciRequest(request.url, { ...(body ? { method: "POST", body } : {}), headers: { Cookie: cookie } }), context: { cloudflare: { env: ENV, timeZone: "Asia/Tokyo" } }, params: {} }) as never;
        const failed = gate();
        const loads = vi.fn(async (request: Request) => {
          if (loads.mock.calls.length !== 2) return loader(asked(request));
          await failed.opened;
          throw new Error("Unexpected Server Error");
        });
        const Stub = createTestRoutesStub([{
          path: "/plan",
          Component: PlanPage,
          loader: (args) => clientLoader({ request: args.request, serverLoader: (() => loads(args.request)) as never }),
          action: async ({ request }: { request: Request }) =>
            action(asked(request, new URLSearchParams([...(await request.formData())].map(([name, value]) => [name, String(value)])))),
        }]);
        render(<Stub initialEntries={[`/plan?recipe=${pie}`]} />);
        const sheet = await screen.findByRole("dialog", { name: `Add to ${own}` });
        await userEvent.click(within(sheet).getByRole("radio", { name: "Note" }));
        await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");
        await waitFor(() => expect(loads).toHaveBeenCalledTimes(2));
        await reactAct(async () => failed.open());
        expect(screen.getByRole("dialog", { name: `Add to ${own}` })).toBe(sheet);
        expect(within(sheet).getByRole("textbox", { name: "Title" })).toHaveValue("Pizza night");
        await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(await db.planEntry.findMany({ select: { date: true, title: true } })).toEqual([{ date, title: "Pizza night" }]);
      });

      it("opens the sheet only once a page the server drew knows the cook's own day", async () => {
        const url = `/plan?recipe=${pie}`;
        const request = new UndiciRequest(`http://localhost:3000${url}`, { headers: { Cookie: cookie } }) as unknown as Request;
        const loaded = await loader({ request, context: { cloudflare: { env: ENV, timeZone: "Asia/Tokyo" } }, params: {} } as never);
        const Stub = createTestRoutesStub([{ id: "plan", path: "/plan", Component: PlanPage, loader: () => loaded }]);
        const page = <Stub initialEntries={[url]} hydrationData={{ loaderData: { plan: loaded } }} />;
        const container = document.body.appendChild(document.createElement("div"));
        container.innerHTML = renderToString(page);
        expect(within(within(container).getByRole("region", { name: guessed })).getByText("Today")).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).toBeNull();
        render(page, { container, hydrate: true });
        expect(await screen.findByRole("dialog")).toHaveAccessibleName(`Add to ${own}`);
      });
    });

    it.each([
      { case: "the cook's own day when that week has it", server: "Asia/Tokyo", browser: "America/Los_Angeles", day: "Sunday, Dec 20" },
      { case: "the week's first day when the cook's own is in another", server: "America/Los_Angeles", browser: "Asia/Tokyo", day: "Monday, Dec 14" },
    ])("opens a link that names a week on $case, whatever the server guesses (#1501)", async ({ server, browser, day }) => {
      vi.setSystemTime(new Date("2026-12-21T02:00:00Z"));
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: browser } as Intl.ResolvedDateTimeFormatOptions);
      const pie = await db.recipe.create({ data: createTestRecipe(chefId) });
      const Stub = createTestRoutesStub([{
        path: "/plan",
        Component: PlanPage,
        loader: async ({ request }: { request: Request }) =>
          loader({ request: new UndiciRequest(request.url, { headers: { Cookie: cookie } }), context: { cloudflare: { env: ENV, timeZone: server } }, params: {} } as never),
      }]);
      render(<Stub initialEntries={[`/plan?week=2026-12-16&recipe=${pie.id}`]} />);
      expect(await screen.findByRole("dialog")).toHaveAccessibleName(`Add to ${day}`);
      document.cookie = "sj_time_zone=; Path=/; Max-Age=0";
    });

    it("plans on the server's day when the browser names no real time zone", async () => {
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Etc/Unknown" } as Intl.ResolvedDateTimeFormatOptions);
      const pie = await db.recipe.create({ data: createTestRecipe(chefId) });
      const Stub = livePlan();
      render(<Stub initialEntries={[`/plan?recipe=${pie.id}`]} />);
      expect(await screen.findByRole("dialog")).toHaveAccessibleName("Add to Wednesday, Dec 16");
    });

    /** The page on its real loader and action, for the signed-in cook. A removal is saved at once; `answerRemove` holds back its answer. */
    function livePlan(answerRemove: Promise<unknown> = Promise.resolve(), answerAdd: Promise<unknown> = Promise.resolve(), Component = PlanPage) {
      const signedIn = (request: Request, form?: FormData) => {
        const body = form ? { body: new URLSearchParams([...form].map(([name, value]) => [name, String(value)])) } : {};
        return { request: new UndiciRequest(request.url, { method: request.method, headers: { Cookie: cookie }, ...body }) as unknown as Request, context: { cloudflare: { env: ENV } }, params: {} } as never;
      };
      return createTestRoutesStub([{
        path: "/plan",
        Component,
        loader: async ({ request }: { request: Request }) => loader(signedIn(request)),
        action: async ({ request }: { request: Request }) => {
          const form = await request.formData();
          const answer = await action(signedIn(request, form));
          await (form.get("intent") === "remove" ? answerRemove : answerAdd);
          return answer;
        },
      }]);
    }

    /** Opens the first empty day's sheet on its note form. */
    async function openNoteSheet() {
      await userEvent.click((await screen.findAllByRole("button", { name: /^Plan a meal for / }))[0]!);
      return screen.findByRole("dialog");
    }

    function gate() {
      let open = () => {};
      return { opened: new Promise<void>((resolve) => { open = resolve; }), open: () => open() };
    }

    async function planLeftovers() {
      const { data } = answer(await load("/plan"));
      await act({ intent: "add-note", date: (data as { week: { start: string } }).week.start, mealType: "dinner", title: "Leftovers" });
    }

    it("keeps an open sheet and what's typed in it when an earlier removal is saved", async () => {
      await planLeftovers();
      const removal = gate();
      const Stub = livePlan(removal.opened);
      render(<Stub initialEntries={["/plan"]} />);
      await userEvent.click(await screen.findByRole("button", { name: /^Remove Leftovers from / }));
      const sheet = await openNoteSheet();
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");

      removal.open();

      await waitFor(() => expect(screen.queryByText("Leftovers")).toBeNull());
      expect(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Title" })).toHaveValue("Pizza night");
    });

    it("closes the sheet once its meal is added, when a removal lands with it and the week has as many meals as before", async () => {
      await planLeftovers();
      const Stub = livePlan(new Promise(() => {}));
      render(<Stub initialEntries={["/plan"]} />);
      await userEvent.click(await screen.findByRole("button", { name: /^Remove Leftovers from / }));
      const sheet = await openNoteSheet();
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));

      expect(await screen.findByRole("button", { name: /^Remove Pizza night from / })).toBeInTheDocument();
      expect(screen.queryByText("Leftovers")).toBeNull();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("keeps a sheet opened while the last one's meal was still being added", async () => {
      const adding = gate();
      const Stub = livePlan(undefined, adding.opened);
      render(<Stub initialEntries={["/plan"]} />);
      const first = await openNoteSheet();
      await userEvent.type(within(first).getByRole("textbox", { name: "Title" }), "Leftovers");
      await userEvent.click(within(first).getByRole("button", { name: "Add note" }));
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const second = await openNoteSheet();
      await userEvent.type(within(second).getByRole("textbox", { name: "Title" }), "Pizza night");

      adding.open();

      await screen.findByRole("button", { name: /^Remove Leftovers from /, hidden: true });
      expect(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Title" })).toHaveValue("Pizza night");
    });

    it("shows the add is being saved, and keeps the sheet on its form with the reason when it's refused, whatever is pressed meanwhile", async () => {
      const adding = gate();
      const Stub = livePlan(undefined, adding.opened);
      render(<Stub initialEntries={["/plan"]} />);
      const sheet = await openNoteSheet();
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "   ");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
      await waitFor(() => expect(within(sheet).getByRole("button", { name: "Add note" })).toHaveAttribute("aria-busy", "true"));
      await userEvent.click(within(sheet).getByRole("radio", { name: "Recipe" }));
      // Words typed now would go when the saved meal closes the sheet, so the fields don't take any.
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Tacos");
      expect(within(sheet).getByRole("textbox", { name: "Title" })).toHaveValue("   ");

      adding.open();

      expect(await within(sheet).findByText("Give the note a title.")).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toBe(sheet);
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Tacos");
      expect(within(sheet).getByRole("textbox", { name: "Title" })).toHaveValue("   Tacos");
    });

    it("keeps the sheet and its words when the add's answer is lost, and adding again plans the meal once", async () => {
      let lost = 0;
      const signedIn = (request: Request, form?: FormData) => {
        const body = form ? { body: new URLSearchParams([...form].map(([name, value]) => [name, String(value)])) } : {};
        return { request: new UndiciRequest(request.url, { method: request.method, headers: { Cookie: cookie }, ...body }) as unknown as Request, context: { cloudflare: { env: ENV } }, params: {} } as never;
      };
      const Stub = createTestRoutesStub([{
        path: "/plan",
        Component: () => <><PlanPage /><Toaster /></>,
        loader: async ({ request }: { request: Request }) => loader(signedIn(request)),
        action: async (args) => {
          const form = await args.request.formData();
          const serverAction = async () => {
            const saved = await action(signedIn(args.request, form));
            // The server saves the meal, and the connection drops before its answer arrives.
            if (lost++ === 0) throw new TypeError("Failed to fetch");
            return saved;
          };
          return keepPageWhenLost({ ...args, serverAction } as never);
        },
      }]);
      render(<Stub initialEntries={["/plan"]} />);
      const sheet = await openNoteSheet();
      await userEvent.type(within(sheet).getByRole("textbox", { name: "Title" }), "Pizza night");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
      await waitFor(() => expect(lost).toBe(1));
      await waitFor(() => expect(within(sheet).getByRole("button", { name: "Add note" })).not.toHaveAttribute("aria-busy", "true"));
      expect(screen.getByRole("dialog")).toBe(sheet);
      expect(within(sheet).getByRole("textbox", { name: "Title" })).toHaveValue("Pizza night");

      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));

      expect(await screen.findAllByRole("button", { name: /^Remove Pizza night from / })).toHaveLength(1);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(await db.planEntry.count()).toBe(1);
      reactAct(() => toast.dismiss());
    });

    it("closes the sheet when the browser's Back goes to another week", async () => {
      function PlanWithBack() {
        const navigate = useNavigate();
        return <><button type="button" onClick={() => void navigate(-1)}>Back</button><PlanPage /></>;
      }
      const Stub = livePlan(undefined, undefined, PlanWithBack);
      render(<Stub initialEntries={["/plan?week=2026-11-25", "/plan"]} />);
      await screen.findByRole("heading", { name: "Week of Dec 14" });
      await userEvent.click((await screen.findAllByRole("button", { name: /^Plan a meal for / }))[0]!);
      await screen.findByRole("dialog");

      // The open sheet covers the page, so a pointer can't reach the stand-in for the browser's Back button.
      fireEvent.click(screen.getByText("Back"));

      expect(await screen.findByRole("heading", { name: "Week of Nov 23" })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("keeps the sheet open while its meal is refused, and closes it once the corrected one is added", async () => {
      const Stub = livePlan();
      render(<Stub initialEntries={["/plan"]} />);
      const sheet = await openNoteSheet();
      const title = within(sheet).getByRole("textbox", { name: "Title" });
      await userEvent.type(title, "   ");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
      expect(await within(sheet).findByRole("alert")).toBeInTheDocument();

      await userEvent.type(title, "Pizza night");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add note" }));

      expect(await screen.findByRole("button", { name: /^Remove Pizza night from / })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it.each([
      { from: "a day's own button", linked: false },
      { from: "a recipe's link", linked: true },
    ])("keeps the sheet closed when a meal added from $from is removed again", async ({ linked }) => {
      // The plan's own time zone, so the page loads once on any machine.
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "UTC" } as Intl.ResolvedDateTimeFormatOptions);
      const pie = await db.recipe.create({ data: { ...createTestRecipe(chefId), title: "Apple pie" } });
      const Stub = livePlan();
      render(<Stub initialEntries={[linked ? `/plan?recipe=${pie.id}` : "/plan"]} />);
      if (!linked) await userEvent.click((await screen.findAllByRole("button", { name: /^Plan a meal for / }))[0]!);
      const sheet = await screen.findByRole("dialog");
      await userEvent.click(within(sheet).getByRole("button", { name: "Add to plan" }));
      const remove = await screen.findByRole("button", { name: /^Remove Apple pie from / });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await userEvent.click(remove);

      await waitFor(() => expect(screen.queryByRole("button", { name: /^Remove Apple pie from / })).toBeNull());
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("marks today when it falls in the week shown", async () => {
      const data = await load("/plan");
      const Stub = createTestRoutesStub([{ path: "/plan", Component: PlanPage, loader: () => data }]);
      render(<Stub initialEntries={["/plan"]} />);
      expect(await screen.findByText("Today")).toBeTruthy();
    });
  });
});
