// Cooking's actions, each declared once with Ouro UI's action model: what the person is cooking now, as the app's
// Cooking now card shows it.
import { defineAction } from "../tools/ouro-actions/ouro-actions.mts";
import { ownerEmail } from "./fields.mts";

export const getCookingNow = defineAction({
  id: "get_cooking_now",
  consent: "read",
  label: "Cooking now",
  description: "See the recipes you're in the middle of cooking.",
  agent: "List the recipes the person is in the middle of cooking, most recently touched first, as the app's Cooking now card shows them: each recipe's id, title and link, the step they're on (activeStepIndex counts from 0, out of stepCount), how many of its checklist items they've checked (checkedCount of totalCount), when everything became checked, and when the recipe leaves the list unless they cook it again. Use it to help them pick up where they left off; open a recipe with get_recipe.",
  input: { ownerEmail },
  output: {},
});

export const cooking = [getCookingNow];
