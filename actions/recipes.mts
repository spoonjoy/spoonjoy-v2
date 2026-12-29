// The recipes' actions and Spoonjoy's search, each declared once with Ouro UI's action model. The MCP tools keep the
// names and inputs agents already call.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { idempotencyKey, organizerList, ownerEmail, PHOTO_UPLOAD_STEPS, photoFilename, photoImageBase64, photoMimeType, photoUploadId, RECIPE_VISIBILITIES, RECIPE_VISIBILITY_MEANING, searchLimit } from "./fields.mts";

const query = field.string({ label: "Search", description: "The words to search for. Every word must match; commas separate alternatives, any of which may match.", optional: true });
const recipeId = field.string({ label: "Recipe", description: "The recipe's id." });

const visibility = (leftOut: string) => field.enum({
  label: "Who can see it",
  description: `Who can see the recipe: ${RECIPE_VISIBILITY_MEANING}. ${leftOut}`,
  values: RECIPE_VISIBILITIES,
  optional: true,
});

const ingredient = field.group({
  label: "Ingredient",
  description: "One ingredient of a step.",
  fields: {
    name: field.string({ label: "Name", description: "What it is, such as flour." }),
    quantity: field.number({ label: "Quantity", description: "How much, as a number above 0.", exclusiveMinimum: 0 }),
    unit: field.string({ label: "Unit", description: "The unit for the quantity, such as grams or cups." }),
  },
});
const stepFields = {
  title: field.string({ label: "Title", description: "The step's short title.", optional: true }),
  description: field.string({ label: "Description", description: "What to do in this step." }),
  duration: field.number({ label: "Duration", description: "How long the step takes, in minutes.", optional: true }),
  ingredients: field.list({ label: "Ingredients", description: "The ingredients this step uses.", optional: true, of: ingredient }),
};
const outputStepNums = (description: string) => field.list({
  label: "Uses output of",
  description,
  optional: true,
  of: field.integer({ label: "Step number", description: "An earlier step's number, from 1.", min: 1 }),
});
const newSteps = field.list({
  label: "Steps",
  description: "The recipe's steps, in order, each with its ingredients.",
  optional: true,
  protocolOnly: true,
  of: field.group({
    label: "Step",
    description: "One step.",
    fields: { ...stepFields, outputStepNums: outputStepNums("Earlier step numbers whose output this step uses, such as [1] when it folds in the rice step 1 cooks.") },
  }),
});
const updatedSteps = field.list({
  label: "Steps",
  description: "The recipe's steps, in order; steps left out are removed.",
  optional: true,
  protocolOnly: true,
  of: field.group({
    label: "Step",
    description: "One step.",
    fields: {
      id: field.string({ label: "Step", description: "The id of the step this one updates.", optional: true }),
      ...stepFields,
      title: field.string({ label: "Title", description: "The step's short title. Left out, an updated step keeps its title; null clears it.", optional: true, nullable: true }),
      duration: field.number({ label: "Duration", description: "How long the step takes, in minutes. Left out, an updated step keeps its duration; null clears it.", optional: true, nullable: true, exclusiveMinimum: 0 }),
      ingredients: field.list({ label: "Ingredients", description: "The ingredients this step uses, in place of the ones it has. Left out, an updated step keeps its ingredients; an empty list clears them.", optional: true, of: ingredient }),
      outputStepNums: outputStepNums("Earlier step numbers, in this list's order, whose output this step uses. Left out, an updated step keeps the ones it uses; an empty list clears them."),
    },
  }),
});
const stepPatches = field.list({
  label: "Step changes",
  description: "Changes to single steps, leaving every other step as it is. Use this or steps, not both.",
  optional: true,
  protocolOnly: true,
  of: field.group({
    label: "Step change",
    description: "A change to one step's own fields; fields left out stay as they are.",
    fields: {
      stepId: field.string({ label: "Step", description: "The id of the step to change. Use this or stepNum.", optional: true }),
      stepNum: field.integer({ label: "Step number", description: "The number of the step to change, from 1. Use this or stepId.", optional: true, min: 1 }),
      title: field.string({ label: "Title", description: "The step's new short title, or null to clear it.", optional: true, nullable: true }),
      description: field.string({ label: "Description", description: "The step's new text: what to do in this step.", optional: true }),
      duration: field.number({ label: "Duration", description: "How long the step takes, in minutes, or null to clear it.", optional: true, nullable: true, exclusiveMinimum: 0 }),
      outputStepNums: outputStepNums("The earlier step numbers whose output this step uses, in place of the ones it uses now; an empty list clears them."),
    },
  }),
});
const clearable = (label: string, description: string) => field.string({ label, description: `${description}, or null to clear it.`, optional: true, nullable: true });

export const searchSpoonjoy = defineAction({
  id: "search_spoonjoy",
  consent: "read",
  label: "Search Spoonjoy",
  description: "Search recipes, cookbooks, chefs and your shopping list.",
  agent: "Full-text search Spoonjoy recipes, cookbooks, chefs, and the configured owner's private shopping list. Without commas every query word must match; commas separate alternatives, so a result matching any of them is returned, ordered by how many alternatives it matches, and at most 12 alternatives are used.",
  input: {
    query,
    scope: field.enum({ label: "Where", description: "What to search: all, or one kind of result.", optional: true, values: ["all", "recipes", "cookbooks", "chefs", "shopping-list", "shopping"] }),
    ownerEmail,
    limit: searchLimit,
  },
  output: {},
});

export const searchRecipes = defineAction({
  id: "search_recipes",
  consent: "read",
  label: "Search recipes",
  description: "Find recipes.",
  agent: "Full-text search Spoonjoy recipes by title, description, source URL, steps and ingredients, optionally limited to one chef by username, or to your own recipes by your own chefEmail. Each result carries cookCount and forkCount; when suggesting what to cook, favour recipes people have cooked and forked, and say so. When nothing found fits what the person asked for, don't stretch a poor match: write them a new recipe from their own past cooks and notes, tell them why nothing fitted and which cooks and notes it draws on, and save it with create_recipe. Signed in, find their cooks with list_spoons_by_chef (their username is in auth_status) and the notes on those recipes with get_recipe. Signed out you can't read their cooks or save anything: write it from what they tell you and the cooks and notes on the closest public recipes (get_recipe), give it to them in your reply, say it isn't saved, and that create_recipe will ask them to connect Spoonjoy to save it. Without commas every query word must match; commas separate alternatives, so a result matching any of them is returned, ordered by how many alternatives it matches, and at most 12 alternatives are used. Without a query it lists the latest recipes. To find the person's own recipes by their tags, categories and tools, give with or without; the query then matches as one phrase. hasMore says others match too: narrow the query, or raise limit (25 at most). Give the person a recipe's url to open it.",
  input: {
    query,
    chefUsername: field.string({ label: "Chef", description: "Only recipes by the chef with this username.", optional: true }),
    chefEmail: field.string({ label: "Your email", description: "Only your own recipes: must be your own email. Any other address returns no recipes.", optional: true, protocolOnly: true }),
    with: organizerList("With", "Only the person's own recipes that have all of these."),
    without: organizerList("Without", "Only the person's own recipes that have none of these."),
    limit: searchLimit,
  },
  output: {},
});

const organizerNames = (label: string) => field.list({
  label,
  description: `The recipe's ${label.toLowerCase()}, by name, in place of the ones it has. An empty list takes them all off; leave this out to keep them.`,
  optional: true,
  protocolOnly: true,
  of: field.string({ label: "Name", description: "A name of up to 60 characters.", maxLength: 60 }),
});

export const listRecipeOrganizers = defineAction({
  id: "list_recipe_organizers",
  consent: "read",
  label: "List tags, categories and tools",
  description: "See the tags, categories and tools you sort your recipes by.",
  agent: "List the tags, categories and tools the person sorts their recipes by, each with how many recipes have it (recipeCount) and the page that lists them. To find those recipes, give one to search_recipes in with.",
  input: { ownerEmail },
  output: {},
});

export const organizeRecipe = defineAction({
  id: "organize_recipe",
  consent: "write",
  label: "Organize recipe",
  description: "Set the tags, categories and tools on one of your recipes.",
  agent: "Set the tags, categories and tools on one of the person's own recipes. A list you give becomes all the recipe has of that kind, so to add one, send the ones it has too (get_recipe's organizers). A name the person has no tag, category or tool for is made. Reuse the ones they have when one fits (list_recipe_organizers).",
  input: { ownerEmail, recipeId, tags: organizerNames("Tags"), categories: organizerNames("Categories"), tools: organizerNames("Tools") },
  output: {},
  destructive: true,
  idempotent: true,
});

const organizerKind = field.enum({ label: "Kind", description: "Whether it is a tag, a category or a tool.", values: ["tag", "category", "tool"] });

export const renameRecipeOrganizer = defineAction({
  id: "rename_recipe_organizer",
  consent: "write",
  label: "Rename tag, category or tool",
  description: "Give one of your tags, categories or tools a new name, on every recipe that has it.",
  agent: "Rename one of the person's own tags, categories or tools, on every recipe that has it; smart cookbooks that use it keep working. To change only one recipe, use organize_recipe. A name they already use for that kind is refused: use merge_recipe_organizers to make the two one.",
  input: {
    ownerEmail,
    kind: organizerKind,
    name: field.string({ label: "Name", description: "Its name now, from list_recipe_organizers." }),
    newName: field.string({ label: "New name", description: "The name it gets, up to 60 characters." }),
  },
  output: {},
  idempotent: true,
});

export const mergeRecipeOrganizers = defineAction({
  id: "merge_recipe_organizers",
  consent: "write",
  reaches: "others",
  label: "Merge tags, categories or tools",
  description: "Move every recipe from one tag, category or tool to another, then delete the first.",
  agent: "Merge one of the person's own tags, categories or tools into another of the same kind, for good, such as Weeknights into Weeknight: every recipe and smart cookbook that uses the first uses the second, and the first is deleted. It can't be undone.",
  input: {
    ownerEmail,
    kind: organizerKind,
    name: field.string({ label: "Merge", description: "The one that goes, by its name from list_recipe_organizers." }),
    into: field.string({ label: "Into", description: "The one that stays, by its name." }),
  },
  output: {},
  idempotent: true,
});

export const deleteRecipeOrganizer = defineAction({
  id: "delete_recipe_organizer",
  consent: "write",
  reaches: "others",
  label: "Delete tag, category or tool",
  description: "Delete one of your tags, categories or tools. Its recipes are kept.",
  agent: "Delete one of the person's own tags, categories or tools, for good. Every recipe that has it is kept, without it. The answer's smartCookbooks names the smart cookbooks with a rule that used it: one marked nowEmpty needed it, and fills with nothing until set_smart_cookbook_rules changes its rules, so tell the person. To take it off one recipe, use organize_recipe; to replace it with another, use merge_recipe_organizers.",
  input: { ownerEmail, kind: organizerKind, name: field.string({ label: "Name", description: "Its name, from list_recipe_organizers." }) },
  output: {},
  idempotent: true,
});

export const listSavedRecipes = defineAction({
  id: "list_saved_recipes",
  consent: "read",
  label: "List saved recipes",
  description: "See the recipes you saved.",
  agent: "List the recipes the person saved, last saved first, as their Saved page shows them: each with its cook, its url and the person's cookbooks it is in (none when they only keep it in Saved). hasMore says others match too: narrow the query, or raise limit.",
  input: {
    ownerEmail,
    query: field.string({ label: "Search", description: "Only recipes whose title, description, cook or cookbook has these words.", optional: true }),
    limit: searchLimit,
  },
  output: {},
});

export const saveRecipe = defineAction({
  id: "save_recipe",
  consent: "write",
  label: "Save recipe",
  description: "Keep a recipe in your Saved, or take it out.",
  agent: "Keep someone's recipe in the person's Saved without choosing a cookbook, or take it out with saved: false. Only the person sees it, and its cook isn't told. To file it in a cookbook, use add_recipe_to_cookbook instead; a recipe taken out of Saved stays in the cookbooks it is in.",
  input: { ownerEmail, recipeId, saved: field.boolean({ label: "Saved", description: "false takes it out of Saved. Left out, it is saved.", optional: true }) },
  output: {},
  idempotent: true,
});

export const getRecipe = defineAction({
  id: "get_recipe",
  consent: "read",
  label: "Get recipe",
  description: "Open a recipe.",
  agent: "Fetch a Spoonjoy recipe by id or exact title with ordered steps and ingredients, and what is recorded about it: cooks (how many cooks were logged, the latest, and up to five recent notes with what to do next time), forks (how many you can read, and forkedFrom, the original you can read it was forked from), visibility (who can see it: public, household or private) and notesReadableBy (who can read a note logged on it). Amounts are as the recipe is written: for another number of servings or other units, print_recipe works them out. Each step lists in usesSteps the earlier steps it folds in, as the recipe page shows them with its ingredients. For the recipe's own cook, organizers gives its tags, categories and tools, each with the page that lists its recipes; anyone else gets organizers: null. Answer \"is this any good?\" from these, quoting the notes. When cooks.count is 0, say \"Nobody has logged cooking this on Spoonjoy yet.\" and don't rate it.",
  input: {
    id: field.string({ label: "Recipe", description: "The recipe's id. Give this or its title.", optional: true }),
    title: field.string({ label: "Title", description: "The recipe's exact title, when you don't have its id.", optional: true }),
  },
  output: {},
});

export const printRecipe = defineAction({
  id: "print_recipe",
  consent: "read",
  label: "Print recipe",
  description: "Get a recipe as one page to print.",
  agent: "Get a Spoonjoy recipe as the one page a person prints: text is the page in reading order (title, mise en place with every ingredient scaled and combined, each step with its own amounts and method, the reader's own next-time notes when they are signed in, and where it lives); layout is the Print and layout choices it follows, the reader's own or the defaults; printUrl opens the same recipe ready to print at this scale and unit system, and carries no notes or credentials. Use it when someone wants to print, cook away from a screen or keep a recipe on paper.",
  input: {
    recipeId,
    scale: field.number({ label: "Scale", description: "How many times the recipe to make, 0.25 to 50. 1 when left out.", optional: true, min: 0.25, max: 50 }),
    unitSystem: field.enum({
      label: "Units",
      description: "original keeps the recipe's own units; metric, us or imperial converts them. original when left out.",
      values: ["original", "metric", "us", "imperial"],
      optional: true,
    }),
  },
  output: {},
});

export const createRecipe = defineAction({
  id: "create_recipe",
  consent: "write",
  label: "Create recipe",
  description: "Add a new recipe to your kitchen.",
  agent: "Create a Spoonjoy recipe for the configured owner, including steps and ingredients. When a step uses what an earlier one made, name that step in its outputStepNums instead of listing the ingredients again. Use it too when search_recipes found nothing that fits: write the recipe from the person's own past cooks and notes (list_spoons_by_chef, get_recipe), and tell them why it's new and which cooks and notes it draws on. The answer's visibility is who can see it: the person's default for new recipes unless you give another they asked for. It needs their account: signed out it saves nothing and asks them to connect Spoonjoy, so give them the recipe in your reply first.",
  input: {
    ownerEmail,
    title: field.string({ label: "Title", description: "The recipe's title." }),
    description: field.string({ label: "Description", description: "A short description of the recipe.", optional: true }),
    servings: field.string({ label: "Servings", description: "How many it serves, such as 4 or 4-6.", optional: true }),
    sourceUrl: field.string({ label: "Source", description: "Where the recipe came from, as a URL.", optional: true }),
    imageUrl: field.string({ label: "Photo", description: "A Spoonjoy image URL from upload_recipe_image.", optional: true }),
    visibility: visibility("Left out, the person's default for new recipes decides (get_new_recipe_visibility)."),
    steps: newSteps,
  },
  output: {},
});

export const updateRecipe = defineAction({
  id: "update_recipe",
  consent: "write",
  label: "Update recipe",
  description: "Change one of your recipes.",
  agent: "Update a recipe owned by the configured owner. With steps, the recipe's steps become the given list, in order: a step with an id updates that step, a step without one updates the step at its position or is added, and steps left out are removed. An updated step keeps its id, and keeps its title, duration, ingredients and the steps whose output it uses when you leave them out; null clears a title or duration, and an empty list clears the others. Each ingredient appears in one step only, so listing it in another step moves it there. To change one step's text without sending the rest, pass stepPatches instead of steps: each names a step by stepId or stepNum (from 1) and gives only the fields to change (title, description, duration, outputStepNums); the other steps and every ingredient stay as they are. Pass steps or stepPatches, not both. visibility changes who can see the recipe; let more people see it only when the person asked for that.",
  input: {
    ownerEmail,
    id: recipeId,
    title: field.string({ label: "Title", description: "The recipe's new title.", optional: true }),
    description: clearable("Description", "A short description of the recipe"),
    servings: clearable("Servings", "How many it serves"),
    sourceUrl: clearable("Source", "Where the recipe came from, as a URL"),
    imageUrl: clearable("Photo", "A Spoonjoy image URL from upload_recipe_image"),
    visibility: visibility("Left out, it stays as it is."),
    steps: updatedSteps,
    stepPatches,
  },
  output: {},
  // With steps, the steps left out are removed.
  destructive: true,
});

export const deleteRecipe = defineAction({
  id: "delete_recipe",
  consent: "write",
  reaches: "others",
  label: "Delete recipe",
  description: "Delete one of your recipes.",
  agent: "Soft-delete a recipe owned by the configured owner.",
  input: { ownerEmail, id: recipeId },
  output: {},
  idempotent: true,
});

export const uploadRecipeImage = defineAction({
  id: "upload_recipe_image",
  consent: "write",
  label: "Upload recipe image",
  description: "Add a photo for a recipe.",
  agent: `Store a recipe photo and return a Spoonjoy image URL for recipe cover assignment. Pass exactly one of uploadId (from start_photo_upload) or imageBase64. ${PHOTO_UPLOAD_STEPS}`,
  input: {
    ownerEmail,
    uploadId: photoUploadId,
    imageBase64: photoImageBase64,
    mimeType: photoMimeType,
    filename: photoFilename("lasagna.jpg"),
  },
  output: {},
});

export const forkRecipe = defineAction({
  id: "fork_recipe",
  consent: "write",
  label: "Fork recipe",
  description: "Make your own copy of a recipe.",
  agent: "Fork an existing Spoonjoy recipe into the authenticated principal's kitchen. Clones title, description, servings, steps, ingredients, and step-output uses; snapshots the source's latest cover; sets sourceRecipeId on the new recipe. Retrying the same fork (the same idempotencyKey, or the same source and title without a key) within 24 hours returns the first fork instead of creating another, unless that fork was deleted.",
  input: {
    sourceRecipeId: field.string({ label: "Recipe", description: "The recipe to fork, by id." }),
    title: field.string({ label: "Title", description: "Optional title override. Subject to the same `(chefId, title)` collision suffixing as the default title.", optional: true }),
    idempotencyKey: idempotencyKey("Stable key for a replay-safe fork; reuse it when retrying."),
  },
  output: {},
});

export const recipes = [searchSpoonjoy, searchRecipes, getRecipe, printRecipe, createRecipe, updateRecipe, deleteRecipe, uploadRecipeImage, forkRecipe, listRecipeOrganizers, organizeRecipe, renameRecipeOrganizer, mergeRecipeOrganizers, deleteRecipeOrganizer, listSavedRecipes, saveRecipe];
