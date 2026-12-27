import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { FluidSurface } from "~/components/ouro/fluid-surface/fluid-surface";
import {
  DEFAULT_RECIPE_VIEW,
  INGREDIENTS_HIDDEN,
  miseEnPlaceLines,
  RECIPE_PAGE_CATALOG,
  RECIPE_PAGE_PROGRAM,
  recipePageData,
  recipePageText,
  recipePageTree,
  recipeViewFromStored,
  recipeViewRun,
  type RecipePageInput,
  type RecipePageStep,
} from "~/domains/cooking";
import { choicesFromValues, webSourceHost } from "~/domains/cooking/model/recipe-page";
import { compileRecipePage } from "~/domains/cooking/adapters/recipe-page-surface";
import { LONG_RECIPE, MEDIUM_RECIPE } from "../../../scripts/fixtures/cookable-recipes.mjs";
import type { ComposedNode } from "~/lib/ouro/a2ui-core";

type Fixture = typeof LONG_RECIPE;
const ORIGINAL = { scale: 1, unitSystem: "original" as const };

function pageInput(recipe: Fixture, overrides: Partial<RecipePageInput> = {}): RecipePageInput {
  return {
    title: recipe.title,
    servings: recipe.servings,
    chefUsername: "qa_kitchen_chef",
    forkedFrom: null,
    webSource: null,
    steps: recipe.steps.map((step) => ({
      stepNum: step.stepNum,
      title: step.stepTitle,
      description: step.description,
      duration: step.duration,
      ingredients: step.ingredients,
      usesSteps: (step.usesSteps ?? []).map((stepNum) => ({ stepNum, title: recipe.steps[stepNum - 1]!.stepTitle })),
    })),
    nextTimeNotes: [],
    source: `spoonjoy.app/recipes/${recipe.id}`,
    ...overrides,
  };
}

/** The page's words in reading order: each heading and text, and each list item. */
function lines(node: ComposedNode, out: string[] = []): string[] {
  const props = node.props as { text?: unknown; items?: unknown };
  if (typeof props.text === "string") out.push(props.text);
  if (Array.isArray(props.items)) for (const item of props.items) out.push(`- ${String(item)}`);
  for (const child of node.children) lines(child, out);
  return out;
}

function count(node: ComposedNode): number {
  return 1 + node.children.reduce((sum, child) => sum + count(child), 0);
}

describe("the recipe page", () => {
  it("prints a long recipe as everything to get out, then every step with its own amounts", () => {
    const page = lines(recipePageTree(recipePageData(pageInput(LONG_RECIPE), ORIGINAL), DEFAULT_RECIPE_VIEW));
    expect(page.slice(0, 4)).toEqual(["Sunday Beef and Pork Lasagne", "Serves 8", "By qa_kitchen_chef", "Mise en place"]);
    const steps = page.indexOf("Steps");
    // The same food in units that add up is one line: 75 g + 30 g + 10 g of butter, 1 l + 150 ml of milk.
    expect(page.slice(4, steps)).toContain("- 115 g butter");
    expect(page.slice(4, steps)).toContain("- 1150 ml whole milk");
    expect(page.slice(4, steps)).toContain("- 2 bay leaves");
    for (const step of LONG_RECIPE.steps) {
      const at = page.findIndex((line) => line.startsWith(`${step.stepNum}. ${step.stepTitle}`));
      expect(at, step.stepTitle).toBeGreaterThan(steps);
      const next = page.indexOf(step.description);
      // Between a step's heading and its method: the earlier steps it uses, then its own amounts.
      expect(page.slice(at + 1, next)).toEqual([
        ...(step.usesSteps ?? []).map((n) => `- From Step ${n}, ${LONG_RECIPE.steps[n - 1]!.stepTitle}`),
        ...step.ingredients.map((ingredient) => expect.stringContaining(ingredient.name)),
      ]);
    }
    expect(page.at(-1)).toBe("spoonjoy.app/recipes/qa-kitchen-recipe-lasagne");
  });

  it("stays well inside Fluid's limit on a long recipe", () => {
    expect(count(recipePageTree(recipePageData(pageInput(LONG_RECIPE), ORIGINAL), DEFAULT_RECIPE_VIEW))).toBeLessThan(500);
  });

  it("follows each choice: no mise en place, no step amounts, no notes", () => {
    const data = recipePageData(pageInput(MEDIUM_RECIPE, { nextTimeNotes: ["More lime."] }), ORIGINAL);
    const all = lines(recipePageTree(data, DEFAULT_RECIPE_VIEW));
    expect(all).toContain("Mise en place");
    expect(all).toContain("- 1 lime");
    expect(all.slice(all.indexOf("Next time"))).toEqual(["Next time", "- More lime.", "spoonjoy.app/recipes/qa-kitchen-recipe-chickpea-curry"]);

    const none = lines(recipePageTree(data, { miseEnPlace: false, stepAmounts: false, notes: false, largeText: true }));
    expect(none).not.toContain("Mise en place");
    expect(none).not.toContain("Next time");
    expect(none.filter((line) => line.startsWith("- "))).toEqual([]);
    // Nothing on the page lists an ingredient, so it says they're hidden rather than reading as a recipe without any.
    expect(none).toContain(INGREDIENTS_HIDDEN);
    for (const oneList of [{ miseEnPlace: false }, { stepAmounts: false }]) {
      expect(lines(recipePageTree(data, { ...DEFAULT_RECIPE_VIEW, ...oneList }))).not.toContain(INGREDIENTS_HIDDEN);
    }
    const noIngredients = recipePageData(pageInput(MEDIUM_RECIPE, { steps: [] }), ORIGINAL);
    expect(lines(recipePageTree(noIngredients, { miseEnPlace: false, stepAmounts: false, notes: true, largeText: false }))).not.toContain(INGREDIENTS_HIDDEN);
    expect(none).toContain(MEDIUM_RECIPE.steps[0]!.description);
  });

  it("says so in a line for a recipe with no steps, and leaves out an empty mise en place and notes", () => {
    const page = lines(recipePageTree(recipePageData(pageInput(MEDIUM_RECIPE, { steps: [], servings: null, chefUsername: null }), ORIGINAL), DEFAULT_RECIPE_VIEW));
    expect(page).toEqual(["Weeknight Chickpea Curry", "Steps", "No steps yet.", "spoonjoy.app/recipes/qa-kitchen-recipe-chickpea-curry"]);
  });

  it("scales the yield and every amount, in the cook's units", () => {
    const data = recipePageData(pageInput(MEDIUM_RECIPE), { scale: 2, unitSystem: "metric" });
    expect(data.recipe.byline[0]).toEqual({ text: "Serves 8" });
    expect(data.recipe.ingredients[0]).toEqual({ line: "600 g basmati rice" });
    expect(data.recipe.ingredients).toContainEqual({ line: "60 ml vegetable oil" });
  });

  it("names the original of a fork, with or without its chef", () => {
    const named = recipePageData(pageInput(MEDIUM_RECIPE, { forkedFrom: { title: "Chana Masala", chefUsername: "qa_kitchen_friend" } }), ORIGINAL);
    expect(named.recipe.byline.at(-1)).toEqual({ text: "Forked from Chana Masala by qa_kitchen_friend" });
    const unnamed = recipePageData(pageInput(MEDIUM_RECIPE, { forkedFrom: { title: "Chana Masala", chefUsername: null } }), ORIGINAL);
    expect(unnamed.recipe.byline.at(-1)).toEqual({ text: "Forked from Chana Masala" });
  });

  it("says which site a recipe first came from, after its original", () => {
    const forkedFrom = { title: "Chana Masala", chefUsername: "qa_kitchen_friend" };
    const data = recipePageData(pageInput(MEDIUM_RECIPE, { forkedFrom, webSource: "https://www.seriouseats.com/chana-masala" }), ORIGINAL);
    expect(data.recipe.byline.slice(-2)).toEqual([{ text: "Forked from Chana Masala by qa_kitchen_friend" }, { text: "Originally from seriouseats.com" }]);
    expect(webSourceHost("http://cooking.nytimes.com/recipes/1")).toBe("cooking.nytimes.com");
    for (const unread of [null, "", "not a link", "javascript:alert(1)"]) expect(webSourceHost(unread), String(unread)).toBeNull();
  });

  it("titles a step without a title by its number, and gives no time when it has none", () => {
    const step: RecipePageStep = { stepNum: 3, title: null, description: "Stir.", duration: null, ingredients: [], usesSteps: [{ stepNum: 1, title: null }] };
    const data = recipePageData(pageInput(MEDIUM_RECIPE, { steps: [step] }), ORIGINAL);
    expect(data.recipe.steps[0]).toMatchObject({ heading: "3. Step 3", ingredients: [{ line: "From Step 1" }] });
  });

  it("keeps the newest next-time notes, at most three", () => {
    const data = recipePageData(pageInput(MEDIUM_RECIPE, { nextTimeNotes: ["d", "c", "b", "a"] }), ORIGINAL);
    expect(data.recipe.notes).toEqual([{ line: "d" }, { line: "c" }, { line: "b" }]);
  });
});

describe("the recipe page as text", () => {
  it("reads in page order, headings marked by level and list items one to a line", () => {
    const input = pageInput(MEDIUM_RECIPE, { nextTimeNotes: ["Less salt."] });
    const text = recipePageText(recipePageTree(recipePageData(input, ORIGINAL), DEFAULT_RECIPE_VIEW));
    const blocks = text.split("\n\n");
    expect(blocks[0]).toBe(`# ${MEDIUM_RECIPE.title}`);
    expect(blocks.indexOf("## Mise en place")).toBeLessThan(blocks.indexOf("## Steps"));
    const first = MEDIUM_RECIPE.steps[0]!;
    const heading = blocks.findIndex((block) => block.startsWith(`### 1. ${first.stepTitle}`));
    expect(blocks[heading + 1]!.split("\n").every((line) => line.startsWith("- "))).toBe(true);
    expect(blocks[heading + 2]).toBe(first.description);
    expect(blocks.slice(-3)).toEqual(["## Next time", "- Less salt.", `spoonjoy.app/recipes/${MEDIUM_RECIPE.id}`]);
  });

  it("leaves out what has no words, and reads a heading with no level as level 1", () => {
    const node = (component: string, props: Record<string, unknown>, children: ComposedNode[] = []): ComposedNode => ({ id: component, component, props: props as ComposedNode["props"], children });
    const tree = node("Column", {}, [
      node("Heading", { text: "Soup" }),
      node("Text", { text: "" }),
      node("Text", { text: 3 }),
      node("List", { items: [] }),
      node("List", { items: "not a list" }),
      node("List", { items: ["salt", 2] }),
    ]);
    expect(recipePageText(tree)).toBe("# Soup\n\n- salt\n- ");
  });
});

describe("mise en place", () => {
  const step = (ingredients: RecipePageStep["ingredients"]): RecipePageStep => ({ stepNum: 1, title: null, description: "", duration: null, ingredients, usesSteps: [] });

  it("keeps amounts that can't be added apart, and an ingredient with no amount as its name", () => {
    expect(miseEnPlaceLines([
      step([{ quantity: 1, unit: "cup", name: "Flour" }, { quantity: null, unit: "", name: "salt" }]),
      step([{ quantity: 100, unit: "g", name: "flour" }, { quantity: 1, unit: "cup", name: "flour" }]),
    ], ORIGINAL)).toEqual(["2 cups Flour", "100 g flour", "salt"]);
  });

  // Mushroom Risotto as stored on spoonjoy.app: the parser kept "to taste" as a unit with a quantity of 1.
  const risotto = [
    step([{ quantity: 1, unit: "to taste", name: "salt" }, { quantity: 1, unit: "to taste", name: "pepper" }]),
    step([{ quantity: 1, unit: "to taste", name: "parmesan cheese" }, { quantity: 50, unit: "g", name: "parmesan cheese" }]),
    step([{ quantity: null, unit: "to taste", name: "Parmesan cheese" }, { quantity: 1, unit: "", name: "olive oil, as needed" }]),
  ];

  it("writes an amount the cook judges after the name, once, with no number at any scale", () => {
    const expected = ["salt, to taste", "pepper, to taste", "parmesan cheese, to taste", "50 g parmesan cheese", "olive oil, as needed"];
    expect(miseEnPlaceLines(risotto, ORIGINAL)).toEqual(expected);
    expect(miseEnPlaceLines(risotto, { scale: 2, unitSystem: "us" })).toEqual([...expected.slice(0, 3), "3 ½ oz parmesan cheese", expected[4]]);
    expect(miseEnPlaceLines([step([{ quantity: 1, unit: "tsp", name: "salt" }, { quantity: 1, unit: "to taste", name: "salt" }])], ORIGINAL)).toEqual(["1 tsp salt", "salt, to taste"]);
  });

  it("writes it the same way in each step and in the printed text", () => {
    const data = recipePageData(pageInput(MEDIUM_RECIPE, { steps: risotto }), { scale: 3, unitSystem: "metric" });
    expect(data.recipe.steps[0]!.ingredients).toEqual([{ line: "salt, to taste" }, { line: "pepper, to taste" }]);
    const text = recipePageText(recipePageTree(data, DEFAULT_RECIPE_VIEW));
    expect(text).toContain("- salt, to taste\n");
    expect(text).not.toMatch(/\d+ to taste|\d+ olive oil/);
  });
});

describe("the saved view", () => {
  it("is the program's run, and reads back as the same choices", () => {
    const choices = { miseEnPlace: false, stepAmounts: true, notes: false, largeText: true };
    expect(recipeViewRun(choices)).toEqual({ values: choices, stack: [{ view: "page" }] });
    expect(recipeViewFromStored(JSON.stringify(recipeViewRun(choices)))).toEqual(choices);
  });

  it("reads as the defaults when nothing is stored, the text isn't JSON, or the run isn't one", () => {
    for (const stored of [null, undefined, "", "{not json", "42", "[]", JSON.stringify({ values: { miseEnPlace: "no" }, stack: [] })]) {
      expect(recipeViewFromStored(stored), String(stored)).toEqual(DEFAULT_RECIPE_VIEW);
    }
  });

  it("keeps what a run from an older program still holds, and drops what it no longer has", () => {
    const older = { values: { miseEnPlace: false, photo: true }, stack: [{ view: "page" }] };
    expect(recipeViewFromStored(JSON.stringify(older))).toEqual({ ...DEFAULT_RECIPE_VIEW, miseEnPlace: false });
  });

  it("takes a flag only when it is true or false", () => {
    expect(choicesFromValues(null)).toEqual(DEFAULT_RECIPE_VIEW);
    expect(choicesFromValues([true])).toEqual(DEFAULT_RECIPE_VIEW);
    expect(choicesFromValues({ notes: false, largeText: "yes" })).toEqual({ ...DEFAULT_RECIPE_VIEW, notes: false });
  });

  it("refuses a program that doesn't lower, naming why", () => {
    expect(() => compileRecipePage({ fluid: 1 })).toThrow(/The recipe-page program doesn't lower: .*views/);
  });
});

describe("the recipe page through FluidSurface", () => {
  it("is in the server's HTML, so the page prints without waiting for scripts", () => {
    const data = recipePageData(pageInput(LONG_RECIPE), ORIGINAL);
    const html = renderToString(
      <FluidSurface
        catalog={RECIPE_PAGE_CATALOG}
        program={RECIPE_PAGE_PROGRAM}
        data={data}
        run={recipeViewRun(DEFAULT_RECIPE_VIEW)}
        onPress={() => undefined}
        onHandoff={() => undefined}
      />,
    );
    expect(html).toContain("Sunday Beef and Pork Lasagne");
    expect(html).toContain("Mise en place");
    for (const step of LONG_RECIPE.steps) expect(html).toContain(step.stepTitle);
    expect(html).toContain("fresh lasagne sheets");
    expect(html).not.toContain("This view can&#x27;t be shown");
  });
});
