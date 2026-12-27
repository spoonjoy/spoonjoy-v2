// The one-page recipe, as an Ouro Fluid program (docs/superpowers/specs/2026-12-22-cook-print-agents-design.md):
// what the printed page and the cook view show, and in what order. A person's saved view is this program's run, whose
// values are the four choices below. Pure: the host compiles and draws it (adapters/recipe-page-surface.ts).
import { combineAmounts, formatAmountIn, formatServingsLabel, ingredientLine, judgedAmount, scaleQuantity, scaleServingsText, type UnitSystem } from "~/domains/food-knowledge";

/** The four choices a person makes about the page, each a flag in the program's state. */
export interface RecipeViewChoices {
  /** Everything to get out, scaled and combined, above the steps. */
  miseEnPlace: boolean;
  /** Each step lists its own amounts. */
  stepAmounts: boolean;
  /** The next-time notes from your own cooks of this recipe. */
  notes: boolean;
  /** Larger type, to read from across the counter. */
  largeText: boolean;
}

export const RECIPE_VIEW_CHOICES = ["miseEnPlace", "stepAmounts", "notes", "largeText"] as const satisfies readonly (keyof RecipeViewChoices)[];

export const DEFAULT_RECIPE_VIEW: Readonly<RecipeViewChoices> = Object.freeze({
  miseEnPlace: true,
  stepAmounts: true,
  notes: true,
  largeText: false,
});

/** How each choice reads where a person makes it. */
export const RECIPE_VIEW_CHOICE_LABELS: Readonly<Record<keyof RecipeViewChoices, string>> = Object.freeze({
  miseEnPlace: "Mise en place at the top",
  stepAmounts: "Amounts in each step",
  notes: "Your next-time notes",
  largeText: "Larger text",
});

/** What the page says when neither mise en place nor the steps list the ingredients. */
export const INGREDIENTS_HIDDEN = "Ingredients are hidden in this layout.";

/** The view the program starts on, and the only one it has. */
export const RECIPE_PAGE_VIEW = "page";

/** The recipe page as a Fluid program: its data is `recipePageData`'s, under /recipe. */
export const RECIPE_PAGE_PROGRAM = {
  fluid: 1,
  start: RECIPE_PAGE_VIEW,
  state: {
    miseEnPlace: { flag: DEFAULT_RECIPE_VIEW.miseEnPlace },
    stepAmounts: { flag: DEFAULT_RECIPE_VIEW.stepAmounts },
    notes: { flag: DEFAULT_RECIPE_VIEW.notes },
    largeText: { flag: DEFAULT_RECIPE_VIEW.largeText },
  },
  views: {
    [RECIPE_PAGE_VIEW]: [
      { heading: "{/recipe/title}", level: 1, id: "title" },
      { for: "/recipe/byline", key: "./text", id: "byline", each: [{ text: "{./text}", muted: true }] },
      {
        column: [
          { heading: "Mise en place", level: 2 },
          { list: "/recipe/ingredients", item: "{./line}" },
        ],
        id: "mise-en-place",
        when: { all: ["@miseEnPlace", { eq: ["/recipe/hasIngredients", true] }] },
      },
      {
        text: INGREDIENTS_HIDDEN,
        muted: true,
        id: "ingredients-hidden",
        when: { all: ["!@miseEnPlace", "!@stepAmounts", { eq: ["/recipe/hasIngredients", true] }] },
      },
      {
        column: [
          { heading: "Steps", level: 2 },
          {
            for: "/recipe/steps",
            key: "./n",
            empty: [{ text: "No steps yet.", muted: true }],
            each: [
              {
                column: [
                  { heading: "{./heading}", level: 3 },
                  { list: "./ingredients", item: "{./line}", when: { all: ["@stepAmounts", { eq: ["./hasIngredients", true] }] } },
                  { text: "{./text}" },
                ],
              },
            ],
          },
        ],
        id: "steps",
      },
      {
        column: [
          { heading: "Next time", level: 2 },
          { list: "/recipe/notes", item: "{./line}" },
        ],
        id: "notes",
        when: { all: ["@notes", { eq: ["/recipe/hasNotes", true] }] },
      },
      { text: "{/recipe/source}", muted: true, id: "source" },
    ],
  },
  on: {},
};

/** One ingredient as the recipe holds it. */
export interface RecipePageIngredient {
  quantity: number | null;
  unit: string;
  name: string;
}

/** One step as the recipe holds it, with the earlier steps whose output it uses. */
export interface RecipePageStep {
  stepNum: number;
  title: string | null;
  description: string;
  duration: number | null;
  ingredients: readonly RecipePageIngredient[];
  usesSteps: readonly { stepNum: number; title: string | null }[];
}

export interface RecipePageInput {
  title: string;
  servings: string | null;
  chefUsername: string | null;
  /** The original of a fork, when the reader can read it; null otherwise. */
  forkedFrom: { title: string; chefUsername: string | null } | null;
  /** The web page the recipe first came from; a fork keeps its original's. Null when it has none. */
  webSource: string | null;
  steps: readonly RecipePageStep[];
  /** The reader's own next-time notes for this recipe, newest first. */
  nextTimeNotes: readonly string[];
  /** Where the recipe lives, as printed at the foot of the page: spoonjoy.app/recipes/… */
  source: string;
}

export interface RecipePageOptions {
  scale: number;
  unitSystem: UnitSystem;
}

type Line = { line: string };

/** The most next-time notes the page shows, newest first. */
export const RECIPE_PAGE_MAX_NOTES = 3;

function amountLine(ingredient: RecipePageIngredient, { scale, unitSystem }: RecipePageOptions): string {
  const quantity = ingredient.quantity == null ? null : scaleQuantity(ingredient.quantity, scale);
  return ingredientLine(formatAmountIn(unitSystem, quantity, ingredient.unit), ingredient);
}

/** Two of one food that make one line: amounts that add up, or the same amount a cook judges ("to taste"). */
function addsUp(group: readonly RecipePageIngredient[], ingredient: RecipePageIngredient): boolean {
  const judged = judgedAmount(ingredient);
  if (judged !== null) return judgedAmount(group[0]!)?.toLowerCase() === judged.toLowerCase();
  return combineAmounts([...group, ingredient]) !== null;
}

function stepLabel(step: { stepNum: number; title: string | null }): string {
  return step.title ? `Step ${step.stepNum}, ${step.title}` : `Step ${step.stepNum}`;
}

/**
 * Everything the recipe uses, once each: the same food in units that add up is one line (100 ml and 1 cup of milk),
 * and amounts that can't be added stay apart. In the order the recipe first uses each.
 */
export function miseEnPlaceLines(steps: readonly RecipePageStep[], options: RecipePageOptions): string[] {
  const groups = new Map<string, RecipePageIngredient[][]>();
  for (const step of steps) {
    for (const ingredient of step.ingredients) {
      const key = ingredient.name.trim().toLowerCase();
      const parts = groups.get(key) ?? [];
      const joined = parts.find((group) => addsUp(group, ingredient));
      if (joined) joined.push(ingredient);
      else parts.push([ingredient]);
      groups.set(key, parts);
    }
  }
  return [...groups.values()].flat().map((group) => {
    if (group.length === 1 || judgedAmount(group[0]!) !== null) return amountLine(group[0]!, options);
    // combineAmounts adds up in the first amount's unit.
    const total = combineAmounts(group)!;
    return amountLine({ quantity: total.quantity, unit: group[0]!.unit, name: group[0]!.name }, options);
  });
}

/** A web page's site as a cook names it: seriouseats.com for https://www.seriouseats.com/…; null for anything else. */
export function webSourceHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return null;
    return hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The program's data for one recipe at one scale and unit system: what every block reads. */
export function recipePageData(input: RecipePageInput, options: RecipePageOptions) {
  const servings = input.servings ? formatServingsLabel(options.scale === 1 ? input.servings : scaleServingsText(input.servings, options.scale)) : "";
  const byline: { text: string }[] = [];
  if (servings) byline.push({ text: servings });
  if (input.chefUsername) byline.push({ text: `By ${input.chefUsername}` });
  if (input.forkedFrom) {
    byline.push({
      text: input.forkedFrom.chefUsername ? `Forked from ${input.forkedFrom.title} by ${input.forkedFrom.chefUsername}` : `Forked from ${input.forkedFrom.title}`,
    });
  }
  const webHost = webSourceHost(input.webSource);
  if (webHost) byline.push({ text: `Originally from ${webHost}` });
  const ingredients = miseEnPlaceLines(input.steps, options).map((line) => ({ line }));
  const notes = input.nextTimeNotes.slice(0, RECIPE_PAGE_MAX_NOTES).map((line) => ({ line }));
  return {
    recipe: {
      title: input.title,
      byline,
      hasIngredients: ingredients.length > 0,
      ingredients,
      steps: input.steps.map((step) => {
        const lines: Line[] = [
          ...step.usesSteps.map((used) => ({ line: `From ${stepLabel(used)}` })),
          ...step.ingredients.map((ingredient) => ({ line: amountLine(ingredient, options) })),
        ];
        const heading = `${step.stepNum}. ${step.title ?? `Step ${step.stepNum}`}`;
        return {
          n: step.stepNum,
          heading: step.duration ? `${heading} · ${step.duration} min` : heading,
          text: step.description,
          hasIngredients: lines.length > 0,
          ingredients: lines,
        };
      }),
      hasNotes: notes.length > 0,
      notes,
      source: input.source,
    },
  };
}

export type RecipePageData = ReturnType<typeof recipePageData>;

/** The choices a stored run holds: a flag the run gives as true or false, else the default. */
export function choicesFromValues(values: unknown): RecipeViewChoices {
  const given = values !== null && typeof values === "object" && !Array.isArray(values) ? (values as Record<string, unknown>) : {};
  return Object.fromEntries(
    RECIPE_VIEW_CHOICES.map((name) => [name, typeof given[name] === "boolean" ? given[name] : DEFAULT_RECIPE_VIEW[name]]),
  ) as unknown as RecipeViewChoices;
}
