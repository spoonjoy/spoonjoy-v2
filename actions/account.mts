// The person's own account settings, each declared once with Ouro UI's action model: which notifications they get,
// who can see their new recipes, their username, their profile photo and a copy of their data. Passwords, sign-in methods, email, connected apps and deleting the account
// stay on Spoonjoy's settings page, where the person proves who they are.
import { defineAction, field } from "../tools/ouro-actions/ouro-actions.mts";
import { ownerEmail, photoFilename, photoImageBase64, photoMimeType, photoUploadId, PHOTO_UPLOAD_STEPS, RECIPE_VISIBILITIES, RECIPE_VISIBILITY_MEANING } from "./fields.mts";

const FELLOW_CHEFS = "a chef whose recipes the person has cooked, forked or saved to a cookbook cooks a new recipe of their own for the first time, if the person can see that recipe";

const setting = (label: string, when: string) => field.boolean({ label, description: `Whether to notify the person when ${when}. Leave it out to keep it as it is.`, optional: true });

export const getNotificationSettings = defineAction({
  id: "get_notification_settings",
  consent: "read",
  label: "Notification settings",
  description: "See which notifications you get.",
  agent: `See which notifications the person gets, each true or false: cooks (someone cooks their recipe), forks (someone forks their recipe), cookbookSaves (someone saves their recipe to a cookbook) and fellowChefFirstCooks (${FELLOW_CHEFS}). On Spoonjoy's settings page the switches are named, in that order, "Someone cooks my recipe", "Someone forks my recipe", "Someone saves my recipe to a cookbook" and "A fellow chef cooks a new recipe of their own": use those names with the person. registeredDevices is how many of their browsers and Apple devices are set up to get them; with none, nothing arrives, and note says what the person does about it.`,
  input: { ownerEmail },
  output: {},
});

export const updateNotificationSettings = defineAction({
  id: "update_notification_settings",
  consent: "write",
  label: "Change notifications",
  description: "Turn kinds of notification on or off.",
  agent: `Turn one or more kinds of notification on or off for the person; a kind you leave out stays as it is. These four are the only kinds, so when the person asks for another, such as every cook by anyone they know, say Spoonjoy doesn't offer it rather than turning on the nearest one. It can't set a browser or phone up to receive notifications: the person does that there. Answers what get_notification_settings answers.`,
  input: {
    cooks: setting("Someone cooks my recipe", "someone cooks their recipe"),
    forks: setting("Someone forks my recipe", "someone forks their recipe"),
    cookbookSaves: setting("Someone saves my recipe to a cookbook", "someone saves their recipe to a cookbook"),
    fellowChefFirstCooks: setting("A fellow chef cooks a new recipe of their own", FELLOW_CHEFS),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

export const getNewRecipeVisibility = defineAction({
  id: "get_new_recipe_visibility",
  consent: "read",
  label: "Who can see your new recipes",
  description: "See who can see the recipes you add from now on.",
  agent: `See who can see the person's new recipes unless they choose otherwise for one: ${RECIPE_VISIBILITY_MEANING}. Who can see a recipe they already have is get_recipe's visibility.`,
  input: { ownerEmail },
  output: {},
});

export const setNewRecipeVisibility = defineAction({
  id: "set_new_recipe_visibility",
  consent: "write",
  label: "Change who can see your new recipes",
  description: "Choose who can see the recipes you add from now on.",
  agent: "Change who can see the recipes the person adds from now on; let more people see them only when the person asked for that. Recipes they already have stay as they are: update_recipe's visibility changes one of those.",
  input: {
    visibility: field.enum({ label: "Who can see them", description: `Who can see new recipes: ${RECIPE_VISIBILITY_MEANING}.`, values: RECIPE_VISIBILITIES }),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

export const changeUsername = defineAction({
  id: "change_username",
  consent: "consequential",
  label: "Change username",
  description: "Change the name other chefs see and your profile's address.",
  agent: "Change the person's username to the exact name they asked for: never pick one, or a variation of a taken one, for them. Before you call it, tell them that other chefs see the new name, that links to their old profile address stop working, and that it is the username they sign in with from then on (their email still works). Answers the new and the previous username and the profile's new address. A taken or malformed name is refused and nothing changes.",
  input: {
    username: field.string({ label: "Username", description: "The new username: 3 to 50 letters, numbers, periods, underscores or hyphens." }),
    ownerEmail,
  },
  output: {},
  idempotent: true,
});

const OLD_PHOTO_LINK = "A deleted photo's direct link can still open for about a day, and for up to a year in the browser of someone who already viewed it. If the person wants the photo gone for privacy, tell them this before you act.";

export const setProfilePhoto = defineAction({
  id: "set_profile_photo",
  consent: "write",
  label: "Set profile photo",
  description: "Add or replace your profile photo.",
  agent: `Set the person's profile photo, which other chefs see, to a photo they gave you; it replaces and deletes the one they had. ${OLD_PHOTO_LINK} It takes a JPEG, PNG or WebP of at most 5 MB. Pass exactly one of uploadId (from start_photo_upload) or imageBase64. ${PHOTO_UPLOAD_STEPS}`,
  input: {
    uploadId: photoUploadId,
    imageBase64: photoImageBase64,
    mimeType: photoMimeType,
    filename: photoFilename("me.jpg"),
    ownerEmail,
  },
  output: {},
  destructive: true,
});

export const removeProfilePhoto = defineAction({
  id: "remove_profile_photo",
  consent: "write",
  label: "Remove profile photo",
  description: "Go back to having no profile photo.",
  agent: `Remove and delete the person's profile photo. ${OLD_PHOTO_LINK} Use it only when they ask for no photo; to change it, set_profile_photo replaces it. Answers removed: false when they had none.`,
  input: { ownerEmail },
  output: {},
  destructive: true,
  idempotent: true,
});

export const exportAccount = defineAction({
  id: "export_account",
  consent: "read",
  label: "Download my data",
  description: "Get a copy of your own recipes, plans, lists and cooks.",
  agent: "Get a copy of what the signed-in person put into Spoonjoy, as one JSON document: profile and email, their own recipes, cookbooks, saved recipes, their own meal plan and shopping list, and cooks with their notes. It leaves out a household's plan and lists, which get_meal_plan and get_shopping_list read. A recipe with a deletedAt date is one they deleted. It is private: save it only where the person asked. Photos are links, not files. The whole copy comes back in this answer, about 4 KB a recipe, so when they have more than a few dozen recipes, or only want the file, send them to Download my data in Account settings on their Spoonjoy site instead (/account/settings): it saves the same copy as a file. A copy over 1 MB is refused. Needs account:read and kitchen:read.",
  input: {},
  output: {},
});

export const account = [getNotificationSettings, updateNotificationSettings, getNewRecipeVisibility, setNewRecipeVisibility, changeUsername, setProfilePhoto, removeProfilePhoto, exportAccount];
