// Households, each action declared once with Ouro UI's action model: the people a person cooks with, and the shopping lists
// they share. The shopping-list and meal-plan tools take a listId or householdId to use what a household shares.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { ownerEmail } from "./fields.mts";

const householdId = field.string({ label: "Household", description: "The household's id, from list_households." });
const userId = (description: string) => field.string({ label: "Person", description });
const householdName = field.string({ label: "Name", description: "The household's name, up to 80 characters.", maxLength: 80 });

export const listHouseholds = defineAction({
  id: "list_households",
  consent: "read",
  label: "Households",
  description: "See the households you share with the people you cook with.",
  agent: "List the person's households: each one's people and their roles, its shared shopping lists, and, when the person owns it, the invites still waiting to be used. An owner manages people, a member changes the shared lists and meal plan, and a viewer reads them. Read a shared list with get_shopping_list's listId, and the shared meal plan with get_meal_plan's householdId.",
  input: { ownerEmail },
  output: {},
});

export const createHousehold = defineAction({
  id: "create_household",
  consent: "write",
  label: "Start a household",
  description: "Start a household to share shopping lists and a meal plan.",
  agent: "Start a household with the person as its owner. Bring others in with invite_to_household.",
  input: { name: householdName, ownerEmail },
  output: {},
});

export const renameHousehold = defineAction({
  id: "rename_household",
  consent: "write",
  label: "Rename household",
  description: "Rename a household you own.",
  agent: "Rename a household the person owns.",
  input: { householdId, name: householdName, ownerEmail },
  output: {},
  idempotent: true,
});

export const inviteToHousehold = defineAction({
  id: "invite_to_household",
  consent: "write",
  label: "Invite to household",
  description: "Make a link that lets one person join your household.",
  agent: "Make an invite link to a household the person owns. It lets one person join, once, within 14 days. With email, the link works only for the account with that address, so give it when you know the address they use for Spoonjoy; without it, whoever has the link can use it. From then on they see the recipes and lists the household shares, so give it only to the person you are acting for, to send on themselves. It is in this answer only.",
  input: {
    householdId,
    role: field.enum({ label: "Role", description: "What the person who joins may do: a member changes the shared lists and plan (the default), a viewer reads them.", values: ["member", "viewer"], optional: true }),
    email: field.string({ label: "Email", description: "The address of the person invited: the link then works only for the account with it. Spoonjoy doesn't mail them.", optional: true }),
    ownerEmail,
  },
  output: {},
});

export const turnOffHouseholdInvite = defineAction({
  id: "turn_off_household_invite",
  consent: "write",
  label: "Turn off invite",
  description: "Stop a household invite from working.",
  agent: "Turn off an invite that hasn't been used yet, by its id from list_households.",
  input: { householdId, inviteId: field.string({ label: "Invite", description: "The invite's id, from list_households." }), ownerEmail },
  output: {},
  destructive: true,
  idempotent: true,
});

export const joinHousehold = defineAction({
  id: "join_household",
  consent: "write",
  label: "Join a household",
  description: "Join a household with an invite link someone sent you.",
  agent: "Join the household an invite link is for. The people in it can then see the recipes the person shares with their household. Use it only when the person gives you the link and asks to join.",
  input: { inviteUrl: field.string({ label: "Invite link", description: "The link they were sent, such as https://spoonjoy.app/join/…" }), ownerEmail },
  output: {},
  idempotent: true,
});

export const setHouseholdRole = defineAction({
  id: "set_household_role",
  consent: "write",
  label: "Change role",
  description: "Change what someone in your household may do.",
  agent: "Change the role of someone else in a household the person owns.",
  input: {
    householdId,
    userId: userId("Whose role to change: their userId, from list_households."),
    role: field.enum({ label: "Role", description: "owner manages the household, member changes its lists and plan, viewer reads them.", values: ["owner", "member", "viewer"] }),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

export const removeHouseholdMember = defineAction({
  id: "remove_household_member",
  consent: "write",
  label: "Remove from household",
  description: "Take someone out of your household, or leave it yourself.",
  agent: "Take someone out of a household the person owns, or, with the person's own userId, leave it. Check list_households first for who is in it now. When others stay, leave without asking for confirmation; coming back takes a new invite. When the person is the last one in it, leaving deletes it for good, with its lists, plan and unused invites, so first read its lists, and its meal plan from last week to three weeks ahead. If nothing is on them, leave without asking. If anything is, or you can't read them, tell the person what would be deleted and ask, unless they already said to delete it. The answer's deleted names the household and its lists: tell the person what was deleted. When deleted is null, others still have it.",
  input: { householdId, userId: userId("Who goes: their userId, from list_households. The person's own userId leaves the household."), ownerEmail },
  output: {},
  destructive: true,
});

export const createHouseholdList = defineAction({
  id: "create_household_list",
  consent: "write",
  label: "New shared list",
  description: "Make a shopping list your household shares.",
  agent: "Make a shopping list for a household. Add to it with add_shopping_list_item's listId.",
  input: { householdId, name: field.string({ label: "Name", description: "The list's name, up to 80 characters.", maxLength: 80 }), ownerEmail },
  output: {},
});

export const deleteHouseholdList = defineAction({
  id: "delete_household_list",
  consent: "write",
  label: "Delete shared list",
  description: "Delete a shopping list your household shares.",
  agent: "Delete a household's shopping list and what is on it, for everyone in the household. Only the person who made it or an owner may. It can't be undone, so read it with get_shopping_list first, and tell the person what was on it.",
  input: { listId: field.string({ label: "List", description: "The list's id, from list_households." }), ownerEmail },
  output: {},
  destructive: true,
});

export const households = [
  listHouseholds,
  createHousehold,
  renameHousehold,
  inviteToHousehold,
  turnOffHouseholdInvite,
  joinHousehold,
  setHouseholdRole,
  removeHouseholdMember,
  createHouseholdList,
  deleteHouseholdList,
];
