// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyApiOperation, type SpoonjoyApiContext } from "~/lib/spoonjoy-api.server";
import type { ApiPrincipal } from "~/lib/api-auth.server";
import { saveRecipeView } from "~/domains/cooking/index.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { getOrCreateIngredientRef, getOrCreateUnit } from "../utils";

// print_recipe: the one page a person prints, as text an agent can read or print, in the reader's own layout.

let db: PrismaClient;

interface Printed {
  title: string;
  printUrl: string;
  layout: Record<string, boolean>;
  text: string;
}

async function makeChef(name: string) {
  const user = await db.user.create({ data: { email: `${name}@example.com`, username: name } });
  const principal: ApiPrincipal = { id: user.id, email: user.email, username: user.username, source: "bearer", scopes: ["recipes:read"] };
  return { user, context: { db, principal, env: null } satisfies SpoonjoyApiContext };
}

async function makeRecipe(chefId: string, data: { title: string; visibility?: string; sourceRecipeId?: string; sourceUrl?: string }) {
  const recipe = await db.recipe.create({ data: { ...data, chefId, servings: "2" } });
  await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 1, stepTitle: "Toast", description: "Toast the rice.", duration: 3 } });
  await db.recipeStep.create({ data: { recipeId: recipe.id, stepNum: 2, description: "Simmer until tender." } });
  const grams = await getOrCreateUnit(db, "g");
  await db.ingredient.create({
    data: { recipeId: recipe.id, stepNum: 1, quantity: 200, unitId: grams.id, ingredientRefId: (await getOrCreateIngredientRef(db, "rice")).id },
  });
  await db.ingredient.create({
    data: { recipeId: recipe.id, stepNum: 2, quantity: 5, unitId: grams.id, ingredientRefId: (await getOrCreateIngredientRef(db, "salt")).id },
  });
  return recipe;
}

const anonymous = (): SpoonjoyApiContext => ({ db, principal: null, env: null });

const print = (args: Record<string, unknown>, context: SpoonjoyApiContext) =>
  callSpoonjoyApiOperation("print_recipe", args, context) as Promise<Printed>;

describe("print_recipe", () => {
  let cook: Awaited<ReturnType<typeof makeChef>>;
  let reader: Awaited<ReturnType<typeof makeChef>>;
  let recipeId: string;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
    cook = await makeChef("print_cook");
    reader = await makeChef("print_reader");
    recipeId = (await makeRecipe(cook.user.id, { title: "Plain Rice", visibility: "public" })).id;
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("prints a public recipe with no account: mise en place, each step with its own amounts, and where it lives", async () => {
    const printed = await print({ recipeId }, anonymous());
    expect(printed.title).toBe("Plain Rice");
    expect(printed.printUrl).toBe(`https://spoonjoy.app/recipes/${recipeId}?print=1`);
    expect(printed.layout).toEqual({ miseEnPlace: true, stepAmounts: true, notes: true, largeText: false });
    expect(printed.text.split("\n\n")).toEqual([
      "# Plain Rice",
      "Serves 2",
      "By print_cook",
      "## Mise en place",
      "- 200 g rice\n- 5 g salt",
      "## Steps",
      "### 1. Toast · 3 min",
      "- 200 g rice",
      "Toast the rice.",
      "### 2. Step 2",
      "- 5 g salt",
      "Simmer until tender.",
      `spoonjoy.app/recipes/${recipeId}`,
    ]);
  });

  it("names the earlier step a step uses, above that step's own amounts", async () => {
    await db.stepOutputUse.create({ data: { recipeId, outputStepNum: 1, inputStepNum: 2 } });
    const printed = await print({ recipeId }, anonymous());
    expect(printed.text).toContain("### 2. Step 2\n\n- From Step 1, Toast\n- 5 g salt\n\nSimmer until tender.");
  });

  it("follows the reader's saved layout and adds their own next-time notes, never another cook's", async () => {
    await saveRecipeView(db, reader.user.id, { miseEnPlace: true, stepAmounts: false, notes: true, largeText: true });
    await db.recipeSpoon.create({ data: { recipeId, chefId: reader.user.id, cookedAt: new Date("2026-12-01"), nextTime: "Less salt." } });
    await db.recipeSpoon.create({ data: { recipeId, chefId: reader.user.id, cookedAt: new Date("2026-12-02"), nextTime: "  " } });
    await db.recipeSpoon.create({ data: { recipeId, chefId: cook.user.id, cookedAt: new Date("2026-12-03"), nextTime: "Cook's own note." } });

    const printed = await print({ recipeId }, reader.context);
    expect(printed.layout).toEqual({ miseEnPlace: true, stepAmounts: false, notes: true, largeText: true });
    expect(printed.text).toContain("## Next time\n\n- Less salt.");
    expect(printed.text).not.toContain("Cook's own note.");
    // With amounts in each step off, mise en place is the page's only list of amounts.
    expect(printed.text.match(/- 200 g rice/g)).toHaveLength(1);
  });

  it("links to the page at the asked scale and units, and scales the amounts it prints", async () => {
    const env = { SPOONJOY_BASE_URL: "https://qa.example.test/" } as SpoonjoyApiContext["env"];
    const printed = await print({ recipeId, scale: 2, unitSystem: "metric" }, { ...anonymous(), env });
    expect(printed.printUrl).toBe(`https://qa.example.test/recipes/${recipeId}?print=1&scale=2&units=metric`);
    expect(printed.text).toContain("- 400 g rice");
    expect(printed.text).toContain("Serves 4");
    expect(printed.text.endsWith(`qa.example.test/recipes/${recipeId}`)).toBe(true);
  });

  it("names the original of a fork only when the reader can read it, and the site it first came from either way", async () => {
    const web = "https://www.seriouseats.com/rice";
    const original = await makeRecipe(cook.user.id, { title: "Grandma's Rice", visibility: "public", sourceUrl: web });
    const fork = await makeRecipe(reader.user.id, { title: "My Rice", visibility: "public", sourceRecipeId: original.id, sourceUrl: web });
    expect((await print({ recipeId: fork.id }, anonymous())).text).toContain("Forked from Grandma's Rice by print_cook\n\nOriginally from seriouseats.com");

    await db.recipe.update({ where: { id: original.id }, data: { visibility: "private" } });
    const printed = (await print({ recipeId: fork.id }, anonymous())).text;
    expect(printed).not.toContain("Forked from");
    expect(printed).toContain("Originally from seriouseats.com");
  });

  it("answers not found for a recipe the reader can't read or has hidden", async () => {
    await db.recipe.update({ where: { id: recipeId }, data: { visibility: "private" } });
    await expect(print({ recipeId }, anonymous())).rejects.toThrow("Recipe not found");
    await expect(print({ recipeId }, reader.context)).rejects.toThrow("Recipe not found");
    expect((await print({ recipeId }, cook.context)).title).toBe("Plain Rice");

    await db.recipe.update({ where: { id: recipeId }, data: { visibility: "public" } });
    await db.chefBlock.create({ data: { blockerId: reader.user.id, blockedId: cook.user.id } });
    await expect(print({ recipeId }, reader.context)).rejects.toThrow("Recipe not found");
    await expect(print({ recipeId: "missing" }, anonymous())).rejects.toThrow("Recipe not found");
  });

  it("refuses a scale or unit system it can't print, saying what it takes", async () => {
    for (const scale of [0.1, 51, "2", Number.NaN]) {
      await expect(print({ recipeId, scale }, anonymous())).rejects.toThrow("scale must be a number from 0.25 to 50");
    }
    await expect(print({ recipeId, unitSystem: "cups" }, anonymous())).rejects.toThrow("unitSystem must be original, metric, us or imperial");
    expect((await print({ recipeId, scale: null, unitSystem: null }, anonymous())).printUrl).toBe(`https://spoonjoy.app/recipes/${recipeId}?print=1`);
  });
});
