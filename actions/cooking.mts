// Cooking's actions, each declared once with Ouro UI's action model: what the person is cooking now, as the app's
// Cooking now card shows it.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { ownerEmail } from "./fields.mts";

export const getCookingNow = defineAction({
  id: "get_cooking_now",
  consent: "read",
  label: "Cooking now",
  description: "See the recipes you're in the middle of cooking.",
  agent: "List the recipes the person is in the middle of cooking, most recently touched first, as the app's Cooking now card shows them: each recipe's id, title and link, the step they're on (activeStepIndex counts from 0, out of stepCount), how many of its checklist items they've checked (checkedCount of totalCount), when everything became checked, and when the recipe leaves the list unless they cook it again. Use it to help them pick up where they left off; see its steps and checklist with get_cook_progress.",
  input: { ownerEmail },
  output: {},
});

const recipeId = field.string({ label: "Recipe", description: "The recipe's id, from get_cooking_now or search_recipes." });
const itemIds = (label: string, description: string) => field.list({
  label,
  description,
  optional: true,
  protocolOnly: true,
  of: field.string({ label: "Item", description: "A checklist item's itemId, from get_cook_progress." }),
});

export const getCookProgress = defineAction({
  id: "get_cook_progress",
  consent: "read",
  label: "Cook progress",
  description: "See where you are in cooking a recipe.",
  agent: "Read one recipe's cook as cook mode shows it: currentStepId, scaleFactor, and each step's text and checklist, with what's checked and amounts at that scale. An earlierStep item is what an earlier step made. cooking is false when the person has no cook of this recipe under way.",
  input: { recipeId, ownerEmail },
  output: {},
});

export const updateCookProgress = defineAction({
  id: "update_cook_progress",
  consent: "write",
  label: "Move a cook along",
  description: "Turn to a step, check off ingredients or scale the recipe you're cooking.",
  agent: "Move the person's cook of a recipe along, starting it if it isn't under way. Give what changes: the step to turn to, items to check or uncheck, or the scale. The rest stays, including what they check on their own phone meanwhile. A recipe page they have open shows the change when they next come back to it or reload it. Answers with the whole cook, like get_cook_progress. When they've finished cooking, log it with create_spoon.",
  input: {
    recipeId,
    stepId: field.string({ label: "Step", description: "The step to turn to: a stepId from get_cook_progress.", optional: true }),
    scaleFactor: field.number({ label: "Scale", description: "How much to make, as a multiple of the recipe: 2 doubles it.", optional: true, min: 0.25, max: 50 }),
    check: itemIds("Check", "The checklist items to check."),
    uncheck: itemIds("Uncheck", "The checklist items to uncheck."),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

const layoutChoice = (label: string, description: string) => field.boolean({ label, description, optional: true });

export const setRecipeLayout = defineAction({
  id: "set_recipe_layout",
  consent: "write",
  label: "Print and layout",
  description: "Choose what your recipes show when you print or cook from them.",
  agent: "Change the person's Print and layout choices, which every recipe they print or cook from follows, on every device. Give only the choices to change; the rest stay. Use it when they ask for larger text, or to hide or show the mise en place, each step's amounts or their own next-time notes. Answers with all four as they now are; print_recipe's layout shows them without changing any.",
  input: {
    miseEnPlace: layoutChoice("Mise en place at the top", "Everything to get out, scaled and combined, above the steps."),
    stepAmounts: layoutChoice("Amounts in each step", "Each step lists its own amounts."),
    notes: layoutChoice("Your next-time notes", "The next-time notes from the person's own cooks of the recipe."),
    largeText: layoutChoice("Larger text", "Larger text, to read from across the counter."),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

export const cooking = [getCookingNow, getCookProgress, updateCookProgress, setRecipeLayout];
