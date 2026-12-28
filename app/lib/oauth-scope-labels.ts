import { isGrantableAgentConnectionScope } from "~/lib/agent-connection-scopes";

/** What each scope lets an app do, in the words the consent page shows the person. */
export const OAUTH_SCOPE_LABELS: Record<string, string> = {
  "account:read": "Read your profile, notification settings, and blocked chefs; with kitchen access, get a copy of your email, recipes, meal plan, and cooks",
  "account:write": "Update your profile, photo, and notification settings, and block or unblock chefs",
  "cookbooks:read": "Read public cookbook data",
  "kitchen:read": "Read recipes, cookbooks, and your shopping list",
  "kitchen:write": "Add, edit, and remove kitchen data",
  "public:read": "Read public Spoonjoy data",
  "recipes:read": "Read public recipe data",
  "shopping_list:read": "Read your shopping list",
  "shopping_list:write": "Add, check, and remove shopping-list items",
};

const quotedLabels = (scopes: readonly string[]) => scopes.map((scope) => `"${OAUTH_SCOPE_LABELS[scope]}"`).join(" and ");

// No app connection is ever given these scopes; the person manages tokens signed in to Spoonjoy.
const TOKENS_ARE_THE_PERSONS = "Connecting again can't allow this. The person makes and revokes tokens on Spoonjoy's settings page, under API and app access.";

/**
 * How a caller of /mcp gets the scopes it lacks. One that sends a fixed token keeps sending it, so
 * its person must take the token out before connecting can help.
 */
export function mcpScopeFix(missing: readonly string[], signedInWithOAuth: boolean): string {
  if (!missing.every((scope) => scope in OAUTH_SCOPE_LABELS)) return TOKENS_ARE_THE_PERSONS;
  if (!signedInWithOAuth) {
    return `Fix: this connection uses a fixed token. Have the person remove it from your MCP client's settings, connect Spoonjoy there and allow ${quotedLabels(missing)}.`;
  }
  return `Fix: connect Spoonjoy again in your MCP client and have the person allow ${quotedLabels(missing)}.`;
}

/** How an agent connected through an approval link gets the scopes it lacks, keeping the ones it has. */
export function agentConnectionScopeFix(missing: readonly string[], granted: readonly string[]): string {
  if (!missing.every((scope) => scope in OAUTH_SCOPE_LABELS)) return TOKENS_ARE_THE_PERSONS;
  if (!missing.every(isGrantableAgentConnectionScope)) {
    return `An approval link can't allow this. The person sees and changes it on Spoonjoy's settings page, or connects Spoonjoy in an MCP client and allows ${quotedLabels(missing)}.`;
  }
  const scopes = [...granted.filter(isGrantableAgentConnectionScope), ...missing].join(" ");
  return `Fix: call start_agent_connection with scopes "${scopes}" and have the person approve it.`;
}
