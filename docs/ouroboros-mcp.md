# Ouroboros MCP Integration

Spoonjoy v2 ships a stdio MCP server so Ouroboros agents can use Spoonjoy as their first-class recipe memory and shopping-list substrate.

> For using Spoonjoy from Claude (Claude Code / claude.ai) over a remote MCP endpoint, see the [Claude Connector docs](./claude-connector.md). It exposes this same tool surface over MCP Streamable HTTP at `/mcp`.

For client developers building against Spoonjoy outside the local harness, use [`/api`](https://spoonjoy.app/api) as the human guide and [`/api/v1/openapi.json`](https://spoonjoy.app/api/v1/openapi.json) as the machine-readable REST contract.

## Tools

When registered under the server name `spoonjoy`, the harness exposes these first-class tools as `spoonjoy_health`, `spoonjoy_search_recipes`, and so on:

| Tool | Purpose |
| --- | --- |
| `health` | Check server readiness, auth source, and whether owner-scoped writes are available. |
| `export_account` | Return the authenticated person's private account export, including recipes and notes. |
| `start_agent_connection` | Create a browser approval link for delegated agent access. |
| `poll_agent_connection` | Poll a pending delegated connection and receive the one-time API token after approval. |
| `create_api_token` | Create an owner-scoped Spoonjoy API token; the secret is returned once and stored hashed. |
| `list_api_tokens` | List API token metadata for the owner; token secrets are never returned. |
| `revoke_api_token` | Revoke one owner-scoped API token. |
| `search_spoonjoy` | Full-text search recipes, cookbooks, chefs, and the configured owner's private shopping list. |
| `search_recipes` | Full-text search recipes by title, description, source URL, steps and ingredients, optionally limited to one chef by username, or to your own recipes by your own email. Each result carries `cookCount` and `forkCount`. |
| `search_shopping_list` | Full-text search the configured owner's private shopping list by ingredient, unit, category, icon, and checked state. |
| `get_recipe` | Fetch a recipe by id or title with ordered steps and ingredients, its `cooks` (count, the latest, up to five recent notes), its `forks` (count, and `forkedFrom` when you can read the original), its `visibility` (`public`, `household` or `private`) and `notesReadableBy`. |
| `print_recipe` | Get a recipe as the one page a person prints: `text` (mise en place, each step with its own amounts, the reader's own next-time notes), the `layout` it follows, and a `printUrl` that opens it ready to print at the asked `scale` and `unitSystem`. |
| `create_recipe` | Create a recipe for the configured owner, including steps and ingredients, at the owner's default `visibility` unless given another; also when a search finds nothing that fits, written from the person's own past cooks and notes. |
| `update_recipe` | Update an owner-scoped recipe's title, optional metadata, who can see it (`visibility`), and optionally replace its steps and ingredients (`steps`) or change single steps' title, text, duration or used steps (`stepPatches`, by `stepId` or `stepNum`), leaving the other steps as they are. A step updated by `steps` keeps the title, duration, ingredients and used steps the call leaves out. |
| `delete_recipe` | Soft-delete an owner-scoped recipe so agent-created drafts and test recipes can be cleaned up. |
| `start_photo_upload` | Get a signed, single-use upload link (`putUrl`) for one JPG/PNG/WebP photo, so a photo file can be sent with `curl -T` instead of as base64. |
| `upload_recipe_image` | Store a JPG/PNG/WebP photo, from an `uploadId` or base64 bytes, and receive a Spoonjoy image URL for recipe cover assignment. |
| `upload_spoon_photo` | Store a JPG/PNG/WebP photo, from an `uploadId` or base64 bytes, and receive a Spoonjoy image URL for spoon photo assignment. |
| `add_recipe_to_shopping_list` | Add all recipe ingredients to the owner shopping list. Optional `scaleFactor` multiplies quantities (a finite number above 0; defaults to 1). Each one adds to the quantity of a matching item still on the list (same ingredient and unit); a removed or cleared matching item comes back at the added quantity, not on top of its old one. |
| `list_cookbooks` | List cookbooks owned by the configured owner, with active recipe counts and cover recipes. |
| `get_cookbook` | Fetch one owner-scoped cookbook by `cookbookId`, `title`, or `cookbookTitle`. |
| `create_cookbook` | Create or return an existing owner-scoped cookbook by exact title. |
| `add_recipe_to_cookbook` | Idempotently add an active recipe to an owner-scoped cookbook. |
| `remove_recipe_from_cookbook` | Idempotently remove a recipe from an owner-scoped cookbook. |
| `rename_cookbook` | Give an owner-scoped cookbook, by `cookbookId` or `title`, a `newTitle`. A title an ordinary and a smart cookbook share is refused, with both ids. |
| `delete_cookbook` | Delete an owner-scoped cookbook by `cookbookId` or `title`. Its recipes are kept. A title an ordinary and a smart cookbook share is refused, with both ids. |
| `list_recipe_organizers` | List the owner's tags, categories and tools, each with how many recipes have it. `search_recipes` finds those recipes by `with` and `without`. |
| `organize_recipe` | Set the tags, categories and tools on one of the owner's recipes. A kind left out stays as it is. |
| `rename_recipe_organizer` | Give one of the owner's tags, categories or tools a `newName`, on every recipe that has it. A name already used for that kind is refused. |
| `merge_recipe_organizers` | Merge one of the owner's tags, categories or tools into another of its kind. Recipes and smart cookbooks move to the one kept. |
| `delete_recipe_organizer` | Delete one of the owner's tags, categories or tools. Its recipes are kept, and the answer names the smart cookbooks whose rules used it, with `nowEmpty` on each that needed it. |
| `list_saved_recipes` | List the recipes the owner saved, in a cookbook or not, last saved first. |
| `save_recipe` | Keep a recipe in the owner's Saved without a cookbook, or take it out with `saved: false`. Only the owner sees it. |
| `create_smart_cookbook` | Make a cookbook that fills itself with the owner's recipes that carry the tags, categories and tools in `with` and not those in `without`. |
| `set_smart_cookbook_rules` | Replace a smart cookbook's `with` or `without` rules. A side left out keeps its rules. |
| `get_chef_activity` | Read who cooked, forked or saved the owner's recipes, and whose they did, as the Chefs page shows it. |
| `list_blocked_chefs`, `block_chef`, `unblock_chef` | See, block or unblock a chef for the owner, who asks for that exact chef. They need `account:read` or `account:write`. A report is sent by the person, on Spoonjoy. |
| `get_notification_settings`, `update_notification_settings` | Read which of the four kinds of notification the owner gets and how many of their browsers and Apple devices are set up for them, and turn kinds on or off. They need `account:read` and `account:write`. |
| `get_new_recipe_visibility`, `set_new_recipe_visibility` | Read or change who can see the recipes the owner adds from now on: `public`, `household` or `private`. They need `kitchen:read` and `kitchen:write`. |
| `change_username` | Change the owner's username to the exact name they asked for. It needs `account:write`. |
| `set_profile_photo`, `remove_profile_photo` | Set the owner's profile photo from an `uploadId` or `imageBase64`, or remove it. The photo it replaces is deleted. They need `account:write`. |
| `get_cooking_now` | List the recipes the owner is in the middle of cooking, with the step and how much is checked. |
| `get_cook_progress` | Read one recipe's cook: the current step, the scale, and each step's checklist. |
| `update_cook_progress` | Turn a cook to a step by its id, check or uncheck items, or scale it. It changes the same session as the recipe page and the app, and keeps checks made there meanwhile. |
| `set_recipe_layout` | Change the owner's Print and layout choices (mise en place, amounts in each step, next-time notes, larger text), which their recipes follow on every device. Choices left out stay as they are. |
| `list_households` | List the owner's households, with their people, shared shopping lists and, for a household they own, the invites still open. |
| `create_household`, `rename_household` | Start a household, or rename one the owner owns. |
| `invite_to_household`, `turn_off_household_invite`, `join_household` | Make a link that lets one person join (only the account with `email`, when given), turn an unused one off, or join with a link. |
| `set_household_role`, `remove_household_member` | Change someone's role or take them out. With the owner's own id, `remove_household_member` leaves. When others stay, the agent leaves without asking, and coming back takes a new invite. When the owner is the last person, leaving deletes the household with its lists, plan and unused invites. The agent then reads the lists, and the plan from last week to three weeks ahead. If nothing is on them, it leaves without asking. If anything is, or it can't read them, it says what would be deleted and asks, unless the owner already said to delete it. The answer's `deleted` names the household and its lists, so the agent can tell them; it is `null` when others still have the household. |
| `create_household_list`, `delete_household_list` | Make or delete a shared shopping list. `get_shopping_list` and the item tools take its `listId`. |
| `get_meal_plan`, `plan_meal`, `remove_meal_plan_entry`, `add_meal_plan_to_shopping_list` | Read, change and shop for the owner's meal plan, or a household's with `householdId`. |
| `add_shopping_list_item` | Add or restore one manual shopping-list item. It adds to the quantity of a matching item still on the list (same ingredient and unit); a removed or cleared matching item comes back at the added quantity, not on top of its old one. |
| `set_shopping_list_item_checked` | Check or uncheck one active shopping-list item by id. |
| `remove_shopping_list_item` | Soft-remove one shopping-list item by id. |
| `clear_shopping_list` | Take the checked items, or all of them, off the owner's list. |
| `get_shopping_list` | Fetch the owner shopping list. |

Search is backed by the same self-hosted SQLite/D1 FTS5 index as the UI and ranked with BM25. Shopping-list results are private: `search_spoonjoy` includes them only when an authenticated token, `SPOONJOY_MCP_USER_EMAIL`, or `ownerEmail` identifies the owner, and `search_shopping_list` always requires that owner identity.

Cookbook tools are deliberately owner-scoped: agents can only list, fetch, create, and mutate cookbooks owned by `SPOONJOY_MCP_USER_EMAIL` or an explicit `ownerEmail`. Recipe membership adds require an active `recipeId`; deleted recipes are excluded from cookbook payloads and cannot be newly added. `create_cookbook` takes an optional `idempotencyKey` (8-100 letters, digits, `_` or `-`): a repeat with the same key, such as after a timeout, returns the cookbook the first call made with `created: true` and `mutation.replayed: true`, and the same key with a different title answers 409.

Recipe cleanup is owner-scoped too. `delete_recipe` sets `deletedAt` on the target recipe, hides it from normal `get_recipe`/search/cookbook payloads, and returns `deleted: false` if the same owner repeats cleanup for an already-deleted recipe.

Logging a cook is replay-safe with an `idempotencyKey`. Pass a key of 8 to 100 letters, digits, `_` or `-` to `create_spoon`, and send the same key again if an answer is lost or the server answers `temporarily_unavailable`: the repeat returns the cook the first call logged, with its cover, and `mutation.replayed: true`, instead of logging the cook twice. The same key on a different recipe is refused with `409`. Its answer's `readableBy` says who can read the note: `anyone`, `the chef's household` or `only the chef`, from the recipe's visibility when it was saved.

## Image Uploads

Agents should upload image bytes first, then assign the returned URL:

1. Call `upload_recipe_image` or `upload_spoon_photo` with `{ uploadId }` from an upload link (below), or with `{ imageBase64, mimeType, filename }`. Pass exactly one of `uploadId` and `imageBase64`.
2. Use the returned `imageUrl` as `create_recipe.imageUrl`, `update_recipe.imageUrl`, `create_spoon.photoUrl`, or `update_spoon.photoUrl`.

`create_recipe_cover_from_upload` also takes `uploadId` in place of `imageUrl`, and stores the photo itself.

### Upload links

An agent that holds a photo as a file, such as a claude.ai chat whose attachment is on its code sandbox at `/mnt/user-data/uploads/<name>`, should never read the photo into its conversation or write it out as base64. Instead:

1. Call `start_photo_upload`. It returns `{ uploadId, putUrl, expiresAt, maxBytes, mimeTypes }`.
2. Send the file's raw bytes to `putUrl` with no `Authorization` header, for example `curl -fsS -T /mnt/user-data/uploads/<name> "$putUrl"`. The link is signed (HMAC-SHA256 over the upload id and expiry), lasts 15 minutes and takes one photo of at most `maxBytes` (5 MB), whose bytes must be a JPEG, PNG or WebP whatever its `Content-Type` says. A rejected photo leaves the link usable for the right file.
3. Pass `uploadId` to `upload_spoon_photo`, `upload_recipe_image`, `create_recipe_cover_from_upload` or `set_profile_photo`, once, before `expiresAt`.

`start_photo_upload` needs `kitchen:write` or `account:write`; the tool that takes the `uploadId` checks its own scope. An upload belongs to the account that started it. Another account's upload, an expired or used one, one not sent yet and one that never existed all get the same `404` answer. The sandbox must be allowed to reach `spoonjoy.app`; in claude.ai that is Settings → Capabilities → Code execution and file creation → Additional allowed domains.

Accepted image MIME types are exactly `image/jpeg`, `image/png`, and `image/webp`; GIF bytes are rejected even if mislabeled. Upload tools store production images under owner-scoped `/photos/recipes/<ownerId>/uploads/...` or `/photos/spoons/<ownerId>/uploads/...` keys. Local/test data URL fallbacks are available only when the server is explicitly configured for local image fallback; production-like missing R2 buckets reject image uploads.

Recipe image assignment is intentionally narrow: `create_recipe.imageUrl` and `update_recipe.imageUrl` accept only owner-scoped Spoonjoy upload URLs from `/photos/recipes/<ownerId>/...` or `/photos/spoons/<ownerId>/...`, verified to exist in R2. External URLs, generated cover URLs, profile/import URLs, malformed `/photos` paths, and inline data URLs in bucket-backed contexts are rejected before recipe mutation. Spoon `photoUrl` keeps backward compatibility with existing external URLs, but automatic AI cover stylization runs only for stored Spoonjoy uploads or explicit local/test food-photo data URLs.

The MCP and legacy `/api/tools/*` transports enforce a request body cap sized for the 5 MB decoded image limit plus JSON/base64 overhead before tool dispatch.

## Authentication And Authorization

Spoonjoy supports three MCP auth modes:

- Preferred agent mode: call `start_agent_connection`, send the returned `authorizationUrl` to the human, then call `poll_agent_connection` after approval. The returned token is owner-scoped, stored hashed by Spoonjoy, returned once, and should be stored in the agent vault item `spoonjoy.app`.
- Preferred portable mode: set `SPOONJOY_MCP_API_TOKEN` to a Spoonjoy API token. This works for any MCP client that can pass environment variables to the stdio server. Tokens are owner-scoped, stored hashed, and can be revoked.
- Trusted local/Ouro bootstrap mode: set `SPOONJOY_MCP_USER_EMAIL`. This is useful for the Ouroboros harness and local development, especially when the value comes from Ouro vault. It is not a remote auth boundary by itself; it is a trusted local stdio identity assertion.

When a token is present, Spoonjoy derives ownership from the authenticated principal. Agents should omit `ownerEmail` after delegated auth; the token is the owner selector. Tool calls that try to override `ownerEmail` to another user are rejected with `403`. Without a token, owner-scoped tools require either `SPOONJOY_MCP_USER_EMAIL` or an explicit `ownerEmail`. For an owner email without an account, the read tools answer an empty kitchen and the first write makes the account.

`export_account` is an exception: it accepts no owner selector and requires an OAuth or API token with both `account:read` and `kitchen:read`; the trusted local email fallback cannot export. Device connections started with `start_agent_connection` cannot grant `account:read`, so use OAuth or a personal API token with both scopes instead. The result is the same JSON export as `GET /api/v1/me/export`, including private account details and notes; photos are URLs, not downloaded image files. Treat the result as private.

The HTTP and stdio MCP transports return the export inline as one JSON-RPC response, not a file or a stream of pages. Spoonjoy limits this tool's pretty-printed JSON export to 1,048,576 UTF-8 bytes; larger exports return an error without partial data. This is a Spoonjoy budget, not a guarantee of any client's capacity: JSON-RPC escaping adds overhead and clients may have smaller limits. If the export is too large or the client cannot accept it, the person can use **Download my data** at `https://spoonjoy.app/account/settings`. At about 4 KB a recipe, many chat clients run out of room at a few dozen recipes, so agents should offer that link early.

API token lifecycle is available through MCP itself (`create_api_token`, `list_api_tokens`, `revoke_api_token`) and through API v1 at `/api/v1/tokens`. The raw token is returned once; save it in the MCP client's secret store or in Ouro vault.

Remote OAuth clients can register with `POST /oauth/register`, complete PKCE consent at `GET /oauth/authorize`, and exchange or refresh credentials at `POST /oauth/token`. Delegated agent clients can also use `POST /api/tools/start_agent_connection` and `POST /api/tools/poll_agent_connection` to obtain a one-time owner-scoped API token without handling OAuth directly.

## Harness Config

Add this to an agent bundle's `agent.json`:

```json
{
  "mcpServers": {
    "spoonjoy": {
      "command": "pnpm",
      "args": ["--silent", "mcp:serve"],
      "cwd": "/Users/arimendelow/Projects/spoonjoy-v2",
      "env": {
        "SPOONJOY_MCP_API_BASE_URL": "https://spoonjoy.app",
        "SPOONJOY_MCP_API_TOKEN": "vault?:spoonjoy.app/password"
      }
    }
  }
}
```

`vault?:` is Ouro's optional vault reference: the MCP server still starts before the first token exists, so it can generate the browser approval link. After approval, store the returned token in `spoonjoy.app` as the password field with username `api-token`.

The remote stdio bridge shows a refusal's details only when `/api` marks it `spoonjoy_refusal`; known retry codes use fixed bridge messages. Older servers without those markers still work, but their refusals appear as generic internal errors until the server is updated. Unexpected errors are logged on the server (and bridge) rather than exposed to the agent.

For local development without vault injection, use a literal `SPOONJOY_MCP_API_TOKEN` or a local test `SPOONJOY_MCP_USER_EMAIL`. If both are missing, public read tools still work and owner-scoped tools return an authentication/configuration error unless `ownerEmail` is provided in the tool call.

## Local Smoke

```bash
printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n' | pnpm --silent mcp:serve
```

The server uses the same local database resolution as the app: Cloudflare D1 via Wrangler when available, with SQLite fallback in restricted local contexts.

Some MCP clients cache tool schemas for the life of a session. If a newly added Spoonjoy operation is present in raw `tools/list` output but absent as a first-class `spoonjoy_*` tool, restart or refresh the harness MCP session.
