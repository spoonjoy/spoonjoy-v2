// The recipe-page program, compiled with Ouro HX's Fluid core and run for a person's choices. The page draws the run
// with FluidSurface; agents and tests read the same tree (recipePageTree).
import {
  carryRun,
  compileFluid,
  COMPONENTS,
  loadCatalog,
  renderFluid,
  type ComposedNode,
  type FluidRun,
  type Json,
} from "~/lib/ouro/a2ui-core";
import {
  choicesFromValues,
  DEFAULT_RECIPE_VIEW,
  RECIPE_PAGE_PROGRAM,
  RECIPE_PAGE_VIEW,
  type RecipePageData,
  type RecipeViewChoices,
} from "../model/recipe-page";

/**
 * The page's A2UI catalog: HX's own components and no actions, so the page can show the recipe and nothing on it can
 * act for the person.
 */
export const RECIPE_PAGE_CATALOG = {
  catalogId: "https://spoonjoy.app/a2ui/recipe-page.json",
  components: Object.fromEntries(Object.keys(COMPONENTS).map((name) => [name, {}])),
};

/** The program, lowered against the page's catalog; throws with core's problems for one that doesn't lower. */
export function compileRecipePage(program: unknown) {
  const lowered = compileFluid(loadCatalog(RECIPE_PAGE_CATALOG), program);
  if ("problems" in lowered) {
    throw new Error(`The recipe-page program doesn't lower: ${lowered.problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  }
  return lowered.fluid;
}

const RECIPE_PAGE_FLUID = compileRecipePage(RECIPE_PAGE_PROGRAM);

/** The run that shows these choices: the program's one view, with each choice as its flag. */
export function recipeViewRun(choices: RecipeViewChoices): FluidRun {
  return carryRun(RECIPE_PAGE_FLUID, { values: { ...choices }, stack: [{ view: RECIPE_PAGE_VIEW }] });
}

/**
 * The choices a stored run holds. Text that isn't JSON, or a run from an older program, is read as far as it can be
 * (core's carryRun mends what it can); anything left over is the default.
 */
export function recipeViewFromStored(stored: string | null | undefined): RecipeViewChoices {
  if (!stored) return { ...DEFAULT_RECIPE_VIEW };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { ...DEFAULT_RECIPE_VIEW };
  }
  return choicesFromValues(carryRun(RECIPE_PAGE_FLUID, parsed).values);
}

/** The run as it is stored: plain JSON. */
export function storedRecipeView(choices: RecipeViewChoices): string {
  return JSON.stringify(recipeViewRun(choices));
}

/** The composed tree the page draws for this recipe and these choices. */
export function recipePageTree(data: RecipePageData, choices: RecipeViewChoices): ComposedNode {
  const shown = renderFluid(RECIPE_PAGE_FLUID, data as unknown as Json, recipeViewRun(choices), 0);
  /* istanbul ignore if -- @preserve the program lowered against this catalog and recipePageData gives every pointer it reads */
  if ("problems" in shown) {
    throw new Error(`The recipe page can't be drawn: ${shown.problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  }
  return shown.tree;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * The drawn page as plain text, in reading order: headings marked as Markdown (#, ##, ###), each list item on its
 * own line as "- item", and each paragraph as it is. What an agent reads, says or prints for the person.
 */
export function recipePageText(tree: ComposedNode): string {
  const blocks: string[] = [];
  const walk = (node: ComposedNode) => {
    if (node.component === "Heading") {
      const level = typeof node.props.level === "number" ? node.props.level : 1;
      blocks.push(`${"#".repeat(level)} ${textOf(node.props.text)}`);
    } else if (node.component === "Text") {
      const text = textOf(node.props.text);
      if (text) blocks.push(text);
    } else if (node.component === "List") {
      const items = Array.isArray(node.props.items) ? node.props.items.map(textOf) : [];
      if (items.length) blocks.push(items.map((item) => `- ${item}`).join("\n"));
    }
    node.children.forEach(walk);
  };
  walk(tree);
  return blocks.join("\n\n");
}