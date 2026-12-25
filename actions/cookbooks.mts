// The cookbooks' actions, each declared once with Ouro UI's action model. The MCP tools keep the names and inputs
// agents already call.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { idempotencyKey, ownerEmail, searchLimit } from "./fields.mts";

// A cookbook is named by its id or by its exact title; cookbookTitle is the older name for title.
const cookbookId = field.string({ label: "Cookbook", description: "The cookbook's id. Give this or its title.", optional: true });
const title = field.string({ label: "Title", description: "The cookbook's exact title, when you don't have its id.", optional: true });
const cookbookTitle = field.string({ label: "Cookbook title", description: "The same as title; title wins when both are given.", optional: true, protocolOnly: true });
const recipeId = field.string({ label: "Recipe", description: "The recipe's id." });

export const listCookbooks = defineAction({
  id: "list_cookbooks",
  consent: "read",
  label: "List cookbooks",
  description: "See your cookbooks.",
  agent: "List cookbooks owned by the configured owner, with active recipe counts and covers, and in smartCookbooks the person's smart cookbooks: each one's rules (the tags, categories and tools a recipe needs or must not have) and href. Open one with get_cookbook by its id or title.",
  input: {
    ownerEmail,
    query: field.string({ label: "Search", description: "Only cookbooks whose title has these words.", optional: true }),
    limit: searchLimit,
  },
  output: {},
});

export const getCookbook = defineAction({
  id: "get_cookbook",
  consent: "read",
  label: "Get cookbook",
  description: "Open one of your cookbooks.",
  agent: "Fetch one cookbook owned by the configured owner by cookbookId or exact title. Given a smart cookbook's id or title (from list_cookbooks), it answers cookbook: null and smartCookbook: its rules, how many of the person's recipes match them (recipeCount), and the newest of those recipes, with hasMoreRecipes when there are more.",
  input: { ownerEmail, cookbookId, title, cookbookTitle },
  output: {},
});

export const createCookbook = defineAction({
  id: "create_cookbook",
  consent: "write",
  label: "Create cookbook",
  description: "Start a new cookbook.",
  agent: "Create or return an existing cookbook for the configured owner by exact title.",
  input: {
    ownerEmail,
    title: field.string({ label: "Title", description: "The cookbook's title; an existing cookbook with this exact title is returned instead." }),
    idempotencyKey: idempotencyKey("Stable key (8-100 letters, digits, '_' or '-') for replay-safe creation: a repeat with the same key returns the cookbook the first call made, with created: true and mutation.replayed: true."),
  },
  output: {},
  idempotent: true,
});

export const renameCookbook = defineAction({
  id: "rename_cookbook",
  consent: "write",
  label: "Rename cookbook",
  description: "Give one of your cookbooks a new title.",
  agent: "Give a cookbook owned by the configured owner a new title: one they add recipes to, or a smart cookbook. Its recipes and rules stay as they are.",
  input: {
    ownerEmail,
    cookbookId,
    title: field.string({ label: "Title", description: "The cookbook's exact title now, when you don't have its id.", optional: true }),
    newTitle: field.string({ label: "New title", description: "The title it gets. The owner can't have another cookbook with the same title." }),
  },
  output: {},
  idempotent: true,
});

export const deleteCookbook = defineAction({
  id: "delete_cookbook",
  consent: "consequential",
  label: "Delete cookbook",
  description: "Delete one of your cookbooks. Its recipes are kept.",
  agent: "Delete a cookbook owned by the configured owner, for good: one they add recipes to, or a smart cookbook. The recipes in it are kept; only the cookbook goes.",
  input: { ownerEmail, cookbookId, title },
  output: {},
  idempotent: true,
});

const ruleList = (label: string, description: string) => field.list({
  label,
  description,
  optional: true,
  protocolOnly: true,
  of: field.group({
    label: "Rule",
    description: "One of the person's own tags, categories or tools.",
    fields: {
      kind: field.enum({ label: "Kind", description: "Whether it is a tag, a category or a tool.", values: ["tag", "category", "tool"] }),
      name: field.string({ label: "Name", description: "Its name, such as Weeknight." }),
    },
  }),
});

export const createSmartCookbook = defineAction({
  id: "create_smart_cookbook",
  consent: "write",
  label: "Create smart cookbook",
  description: "Make a cookbook that fills itself by rules.",
  agent: "Make a smart cookbook, which fills itself with the person's own recipes that carry everything in with and nothing in without. Give at least one rule. Rules name tags, categories and tools the person already has; get_recipe's organizers show a recipe's, and a name they don't have is refused with the ones they do. For a cookbook they choose the recipes of, use create_cookbook.",
  input: {
    ownerEmail,
    title: field.string({ label: "Title", description: "The cookbook's title, up to 80 characters. Asking again with the same title and rules answers the cookbook already made.", maxLength: 80 }),
    with: ruleList("With", "What every recipe in it has."),
    without: ruleList("Without", "What no recipe in it has."),
  },
  output: {},
  idempotent: true,
});

export const setSmartCookbookRules = defineAction({
  id: "set_smart_cookbook_rules",
  consent: "write",
  label: "Change smart cookbook rules",
  description: "Change what a smart cookbook fills itself with.",
  agent: "Change a smart cookbook's rules. A list you give replaces that side's rules, an empty list clears that side, and a side you leave out keeps its rules. list_cookbooks shows the rules it has.",
  input: {
    ownerEmail,
    cookbookId: field.string({ label: "Cookbook", description: "The smart cookbook's id. Give this or its title.", optional: true }),
    title,
    with: ruleList("With", "What every recipe in it has."),
    without: ruleList("Without", "What no recipe in it has."),
  },
  output: {},
  idempotent: true,
});

export const addRecipeToCookbook = defineAction({
  id: "add_recipe_to_cookbook",
  consent: "write",
  label: "Add recipe to cookbook",
  description: "Save a recipe in one of your cookbooks.",
  agent: "Idempotently add an active recipe to a cookbook owned by the configured owner.",
  input: { ownerEmail, cookbookId, title, cookbookTitle, recipeId },
  output: {},
  idempotent: true,
});

export const removeRecipeFromCookbook = defineAction({
  id: "remove_recipe_from_cookbook",
  consent: "write",
  label: "Remove recipe from cookbook",
  description: "Take a recipe out of one of your cookbooks.",
  agent: "Idempotently remove a recipe from a cookbook owned by the configured owner.",
  input: { ownerEmail, cookbookId, title, cookbookTitle, recipeId },
  output: {},
  destructive: true,
  idempotent: true,
});

export const cookbooks = [listCookbooks, getCookbook, createCookbook, addRecipeToCookbook, removeRecipeFromCookbook, renameCookbook, deleteCookbook, createSmartCookbook, setSmartCookbookRules];
