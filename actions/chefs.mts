// Chefs' actions, each declared once with Ouro UI's action model: a chef's page, as the person sees it.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { searchLimit } from "./fields.mts";

export const getChef = defineAction({
  id: "get_chef",
  consent: "read",
  label: "Chef",
  description: "See a chef's kitchen.",
  agent: "Look up a chef by username or id and see what their page shows the person: who they are and when they joined, how many recipes they have shared, their newest recipes (up to limit, 10 by default), their cookbooks with how many recipes each holds, and how many fellow chefs and kitchen visitors they have, with fellowChefs (chefs whose recipes they cooked, forked or saved) and kitchenVisitors (chefs who did that with theirs): the first page of each list, how each chef engaged (interactionCounts) and when last, with hasMore when the list runs on. Leaves out recipes and cookbooks the person reported or that are by a chef they blocked or reported, and answers chef: null for a chef they blocked or reported or one that does not exist. Find a chef with search_spoonjoy; open a recipe with get_recipe, see their cooks with list_spoons_by_chef, and search more of their recipes with search_recipes and chefUsername.",
  input: {
    chefIdOrUsername: field.string({ label: "Chef", description: "The chef's username or id." }),
    limit: searchLimit,
  },
  output: {},
});

export const chefs = [getChef];
