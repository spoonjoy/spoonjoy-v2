// Chefs' actions, each declared once with Ouro UI's action model: a chef's page, as the person sees it.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { ownerEmail, searchLimit } from "./fields.mts";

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

export const getChefActivity = defineAction({
  id: "get_chef_activity",
  consent: "read",
  label: "Chef activity",
  description: "See who cooked or forked your recipes or saved them to a cookbook, and whose you did.",
  agent: "Read the person's own recent activity with other chefs, newest first, as their Chefs page shows it: who cooked or forked their recipes or saved them to a cookbook (direction inbound), and whose recipes they did the same with (direction outbound). It is private to them. A recipe someone keeps in Saved without a cookbook is private to that person, so it is not here: do not say nobody saved a recipe. The chefs themselves, with how often each engaged, are in get_chef on the person's own username.",
  input: { limit: searchLimit, ownerEmail },
  output: {},
});

export const listBlockedChefs = defineAction({
  id: "list_blocked_chefs",
  consent: "read",
  label: "Blocked chefs",
  description: "See the chefs you have blocked.",
  agent: "List the chefs the person has blocked, newest first. A blocked chef's kitchen, recipes and activity are left out of what the other tools answer.",
  input: { ownerEmail },
  output: {},
});

const chefId = (description: string) => field.string({ label: "Chef", description });

export const blockChef = defineAction({
  id: "block_chef",
  consent: "write",
  label: "Block chef",
  description: "Stop seeing a chef anywhere in Spoonjoy.",
  agent: "Block one chef for the person, who then stops seeing that chef's recipes, kitchen and activity. The chef isn't told, and unblock_chef undoes it. Use it only when the person asks to block this exact chef, never on your own judgement. It isn't a report: to tell Spoonjoy's moderators about something, the person opens its page on Spoonjoy and picks Report there.",
  input: { chefId: chefId("The chef's id, from get_chef."), ownerEmail },
  output: {},
  idempotent: true,
});

export const unblockChef = defineAction({
  id: "unblock_chef",
  consent: "write",
  label: "Unblock chef",
  description: "See a chef you blocked again.",
  agent: "Unblock one chef, only when the person asks to unblock this exact chef.",
  input: { chefId: chefId("The chef's id, from list_blocked_chefs."), ownerEmail },
  output: {},
  idempotent: true,
});

export const chefs = [getChef, getChefActivity, listBlockedChefs, blockChef, unblockChef];
