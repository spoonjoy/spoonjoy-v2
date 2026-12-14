// The kitchen counter contract (test/fixtures/native-contracts/kitchen-counter.json): which recipe a kitchen puts On
// the counter, and the order it lists its recipes in. spoonjoy-apple keeps a copy and runs every scenario through its
// own kitchen layout, so a cook sees the same counter and the same order on the web and in the app.
//
// Each scenario runs through the kitchen page's loader on both of its readers (D1, and Prisma where there is no
// binding), then through the page that loader's answer renders.
import { cleanup, render, screen, within } from "@testing-library/react";
import type { PrismaClient } from "@prisma/client";
import { Request as UndiciRequest } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLocalDb } from "~/lib/db.server";
import { createUserSessionCookie } from "~/lib/session.server";
import Index, { loader } from "~/routes/_index";
import contract from "../fixtures/native-contracts/kitchen-counter.json";
import { cleanupDatabase } from "../helpers/cleanup";
import { sqliteD1, type SqliteD1 } from "../helpers/sqlite-d1";
import { createTestRoutesStub, createTestUser } from "../utils";

interface ContractScenario {
  name: string;
  viewer: "owner" | "visitor";
  recipes: { id: string; createdAt: string; updatedAt: string }[];
  elsewhere: { id: string; why: "deleted" | "another chef's" }[];
  cooks: { recipe: string; touchedAt: string; finished: boolean }[];
  expected: { order: string[]; counter: string | null; index: string[] };
}

const SCENARIOS = contract.scenarios as unknown as ContractScenario[];

let db: PrismaClient;
let d1: SqliteD1;

const READERS = {
  d1: () => ({ cloudflare: { env: { DB: d1.binding } } }),
  prisma: () => ({ cloudflare: { env: null } }),
};

/** Seeds the scenario's kitchen, its times moved so that the contract's `now` is this moment. */
async function seed(scenario: ContractScenario) {
  const shift = Date.now() - Date.parse(contract.now);
  const at = (time: string) => Date.parse(time) + shift;
  const owner = await db.user.create({ data: createTestUser() });
  const visitor = await db.user.create({ data: createTestUser() });
  const friend = await db.user.create({ data: createTestUser() });
  for (const recipe of scenario.recipes) {
    await db.recipe.create({
      data: { id: recipe.id, title: recipe.id, chefId: owner.id, createdAt: new Date(at(recipe.createdAt)), updatedAt: new Date(at(recipe.updatedAt)) },
    });
  }
  for (const { id, why } of scenario.elsewhere) {
    await db.recipe.create({
      data: why === "deleted" ? { id, title: id, chefId: owner.id, deletedAt: new Date() } : { id, title: id, chefId: friend.id },
    });
  }
  for (const cook of scenario.cooks) {
    const touchedAt = at(cook.touchedAt);
    await db.cookingNow.create({
      data: {
        userId: owner.id, recipeId: cook.recipe, attemptId: "contract", revision: 1, listed: true,
        activeStepIndex: 1, stepCount: 3, checkedCount: 1, totalCount: 4, touchedAt: BigInt(touchedAt),
      },
    });
    // A cook logged after its last touch is over.
    if (cook.finished) {
      const logged = new Date(touchedAt + 60_000);
      await db.recipeSpoon.create({ data: { chefId: owner.id, recipeId: cook.recipe, cookedAt: logged, createdAt: logged } });
    }
  }
  return { owner, visitor };
}

/** The kitchen page as the scenario's viewer opens it: the owner at `/`, a visitor at `/?chefId=`. */
async function openKitchen(scenario: ContractScenario, people: Awaited<ReturnType<typeof seed>>, context: object) {
  const viewer = scenario.viewer === "owner" ? people.owner : people.visitor;
  const cookie = (await createUserSessionCookie(viewer.id)).split(";")[0]!;
  const url = scenario.viewer === "owner" ? "http://localhost:3000/" : `http://localhost:3000/?chefId=${people.owner.id}`;
  return loader({ request: new UndiciRequest(url, { headers: { Cookie: cookie } }), context, params: {} } as never);
}

const recipeId = (link: Element) => link.getAttribute("href")!.replace(/^\/recipes\//, "");

/** What the page shows for the loader's answer: the counter's recipe, the index's recipes and the Cooking now row's. */
async function renderKitchen(data: Awaited<ReturnType<typeof loader>>) {
  const Stub = createTestRoutesStub([{ path: "/", Component: Index, loader: () => data }]);
  render(<Stub initialEntries={["/"]} />);
  await screen.findByRole("heading", { level: 1 });
  const counter = screen.queryByRole("region", { name: "On the counter" });
  const index = screen.queryByRole("list", { name: /^(Your recipes|Recipes)$/ });
  const cookingNow = screen.queryByRole("region", { name: "Cooking now" });
  const page = {
    counter: counter ? within(counter).getByRole("heading", { level: 2 }).textContent : null,
    index: index ? within(index).getAllByRole("article").map((row) => recipeId(row.querySelector('a[href^="/recipes/"]')!)) : [],
    cookingNow: cookingNow ? [...new Set([...cookingNow.querySelectorAll('a[href^="/recipes/"]')].map(recipeId))] : [],
  };
  cleanup();
  return page;
}

describe("kitchen counter contract", () => {
  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    d1 = sqliteD1();
  });

  afterEach(async () => {
    d1.close();
    await cleanupDatabase();
  });

  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const people = await seed(scenario);
      const { order, counter, index } = scenario.expected;
      for (const [reader, context] of Object.entries(READERS)) {
        const data = await openKitchen(scenario, people, context());
        expect((data.recipes as { id: string }[]).map((recipe) => recipe.id), `${reader}: the kitchen's order`).toEqual(order);

        const page = await renderKitchen(data);
        expect(page.counter, `${reader}: the recipe on the counter`).toBe(counter);
        expect(page.index, `${reader}: the recipe index`).toEqual(index);
        // The Cooking now row never repeats the counter's recipe, and a visitor sees none of the owner's cooks.
        expect(page.cookingNow, `${reader}: the Cooking now row`).not.toContain(counter);
        if (scenario.viewer === "visitor") expect(page.cookingNow, `${reader}: a visitor's Cooking now row`).toEqual([]);
      }
    });
  }
});
