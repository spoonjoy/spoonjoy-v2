// The meal plan's actions, each declared once with Ouro UI's action model. Behind the meal-planner flag: a call from
// someone it is off for is refused as not found.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { idempotencyKey, ownerEmail, planHouseholdId } from "./fields.mts";

export const getMealPlan = defineAction({
  id: "get_meal_plan",
  consent: "read",
  label: "Get meal plan",
  description: "See a week of your meal plan.",
  agent: "Fetch one week of the person's meal plan: seven days from the plan's first day of the week, each with its planned meals in meal order, and calendarLinkMadeAt, when the plan's private calendar link was made (null when it has none). A meal is a recipe at a servings scale (scaleFactor multiplies the recipe's servings) or a note. As the plan page labels them, a meal's lastMade is the day the person last cooked that recipe (null for a recipe they haven't cooked and for a note), and onList is true once the recipe is on their shopping list at its whole scale. Leave week out for this week in the plan's own time zone.",
  input: {
    ownerEmail,
    householdId: planHouseholdId,
    week: field.string({ label: "Week", description: "Optional. Any day of the week to fetch, as YYYY-MM-DD.", optional: true, format: "date" }),
  },
  output: {},
});

export const planMeal = defineAction({
  id: "plan_meal",
  consent: "write",
  label: "Plan a meal",
  description: "Put a recipe or a note on your meal plan.",
  agent: "Plan one meal on the person's meal plan: a recipe (give recipeId, from search_recipes or get_recipe, of any recipe they can see) or a note (give title, such as Eating out). It goes after the meals already planned for that day and meal type.",
  input: {
    ownerEmail,
    householdId: planHouseholdId,
    date: field.string({ label: "Day", description: "The day, as YYYY-MM-DD.", format: "date" }),
    mealType: field.string({ label: "Meal", description: "The meal type: breakfast, lunch, dinner, side, snack, drink or dessert." }),
    recipeId: field.string({ label: "Recipe", description: "Optional. The recipe to plan; leave it out to plan a note.", optional: true }),
    title: field.string({ label: "Title", description: "Optional. A note's title, up to 200 characters; required for a note.", optional: true, maxLength: 200 }),
    note: field.string({ label: "Note", description: "Optional. More about the meal, up to 2000 characters.", optional: true, maxLength: 2000, multiline: true }),
    scaleFactor: field.number({ label: "Servings scale", description: "Optional. Multiplies the recipe's servings for this meal only, above 0 and up to 50. Defaults to 1.", optional: true, exclusiveMinimum: 0, max: 50 }),
    idempotencyKey: idempotencyKey("Optional. Send the same key again when retrying this exact call, such as after a timeout, and the meal is planned once."),
  },
  output: {},
});

export const removeMealPlanEntry = defineAction({
  id: "remove_meal_plan_entry",
  consent: "write",
  label: "Remove planned meal",
  description: "Take a meal off your meal plan.",
  agent: "Remove one planned meal from the person's meal plan by its id, from get_meal_plan. Removing it again answers removed: false.",
  input: {
    ownerEmail,
    householdId: planHouseholdId,
    entryId: field.string({ label: "Meal", description: "The planned meal's id, from get_meal_plan." }),
  },
  output: {},
  destructive: true,
  idempotent: true,
});

export const shopForMealPlan = defineAction({
  id: "add_meal_plan_to_shopping_list",
  consent: "write",
  label: "Shop for planned meals",
  description: "Put what your planned meals need on your shopping list.",
  agent: "Add the ingredients of the recipes planned from one day to another, at most 7 days, to the person's shopping list, each at its planned servings. Use this for a planned week instead of add_recipe_to_shopping_list: each meal remembers what is already on the list, so calling it again adds only what isn't there yet. Answers added, how many meals went on the list, and missing, how many had a recipe that is gone.",
  input: {
    ownerEmail,
    householdId: planHouseholdId,
    listId: field.string({ label: "Shared list", description: "The household's shopping list to add to, by its id from list_households. Required with householdId.", optional: true }),
    from: field.string({ label: "First day", description: "The first day to shop for, as YYYY-MM-DD.", format: "date" }),
    to: field.string({ label: "Last day", description: "The last day to shop for, as YYYY-MM-DD; the same day as from, or up to 6 days later.", format: "date" }),
  },
  output: {},
  idempotent: true,
});

export const makeMealPlanCalendarLink = defineAction({
  id: "make_meal_plan_calendar_link",
  consent: "write",
  label: "Make calendar link",
  description: "Make a private link that shows your meal plan in a calendar app.",
  agent: "Make the private address a calendar app follows to show the person's meal plan. The answer's link has url, and webcalUrl, which opens their calendar app. Anyone who has the address can read the plan, so give it only to the person, and tell them it is shown this once. A plan has one link: making another stops the one before, and the calendars that follow it. When get_meal_plan's calendarLinkMadeAt wasn't null, tell them their old link has stopped, so any calendar that followed it needs this one.",
  input: { ownerEmail },
  output: {},
  destructive: true,
});

export const removeMealPlanCalendarLink = defineAction({
  id: "remove_meal_plan_calendar_link",
  consent: "write",
  label: "Turn off calendar link",
  description: "Stop your meal plan's calendar link from working.",
  agent: "Turn off the meal plan's calendar link, so calendars that follow it stop getting the plan. Turning it off again changes nothing.",
  input: { ownerEmail },
  output: {},
  destructive: true,
  idempotent: true,
});

export const planning = [getMealPlan, planMeal, removeMealPlanEntry, shopForMealPlan, makeMealPlanCalendarLink, removeMealPlanCalendarLink];
