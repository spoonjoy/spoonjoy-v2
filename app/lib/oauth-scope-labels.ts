/** What each scope lets an app do, in the words the consent page shows the person. */
export const OAUTH_SCOPE_LABELS: Record<string, string> = {
  "account:read": "Read your profile, notification settings, and blocked chefs",
  "account:write": "Update your profile, photo, and notification settings, and block or unblock chefs",
  "cookbooks:read": "Read public cookbook data",
  "kitchen:read": "Read recipes, cookbooks, and your shopping list",
  "kitchen:write": "Add, edit, and remove kitchen data",
  "public:read": "Read public Spoonjoy data",
  "recipes:read": "Read public recipe data",
  "shopping_list:read": "Read your shopping list",
  "shopping_list:write": "Add, check, and remove shopping-list items",
};
