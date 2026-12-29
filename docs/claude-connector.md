# Spoonjoy Claude Connector

Spoonjoy serves a remote [Model Context Protocol](https://modelcontextprotocol.io) endpoint so agents can use your kitchen for work that is too detailed for ordinary app clicks: creating and revising recipes, importing from messy sources, organizing cookbooks, and making shopping-list changes.

The connector is the **same tool surface** as the [Ouroboros stdio MCP integration](./ouroboros-mcp.md) and the [HTTP API](./api.md): all three route through one shared operation layer (`app/lib/spoonjoy-api.server.ts`). The connector just exposes it over MCP's Streamable-HTTP transport.

For the broader developer platform, including REST API v1 and tiny-device/client guidance, start at [`/api`](https://spoonjoy.app/api) or the OpenAPI document at [`/api/v1/openapi.json`](https://spoonjoy.app/api/v1/openapi.json).

## Endpoint

```
POST https://spoonjoy.app/mcp
```

- Transport: MCP **Streamable HTTP**, `application/json` responses (no SSE). Stateless — every request is a self-contained JSON-RPC message.
- Methods: `initialize`, `tools/list`, `tools/call`, and notifications (acked with `202`).
- `initialize` negotiates the protocol version (it echoes the client's requested `protocolVersion`).
- **No account needed to read:** a request that sends no `Authorization` header may discover, `initialize`, list every tool (so an agent sees what connecting unlocks) and call `search_recipes`, `get_recipe`, `print_recipe`, `health` and `auth_status`, which see only public recipes. A call to any other listed tool gets `401` + `WWW-Authenticate` pointing at the protected-resource metadata, which is how an OAuth client (claude.ai) discovers the authorization server and runs login + consent, and its body says nothing was saved and names `auth_status` for how to connect. A name that is no tool gets a JSON-RPC error that points to `tools/list`. A bearer token that is there but malformed, expired or revoked always gets the `401`, never a signed-out answer. Each authenticated request acts only as its token's owner.
- Rate-limited per token and per IP (shared limiter with the REST API), before any auth work.

## Auth: delegated bearer token

The connector authenticates with an owner-scoped `sj_` API token via the standard `Authorization: Bearer …` header. Tokens are obtained through Spoonjoy's **delegated device-code flow** — you never paste a password into Claude:

1. Start a connection (unauthenticated): call `POST /api/tools/start_agent_connection` with `{ "agentName": "claude", "scopes": "kitchen:read kitchen:write" }` for the full MCP kitchen tool surface, or `shopping_list:read shopping_list:write` for shopping-list-only clients. You get `verificationUri`, `userCode`, and a complete `authorizationUrl`.
2. Open the URL in a browser while signed in to Spoonjoy and approve the connection.
3. Poll `poll_agent_connection`, or `POST /api/tools/poll_agent_connection`, with the returned `deviceCode`; after approval it returns a one-time `sj_…` token.
4. Configure the connector with that token (below). Store it like a password.

You can also create a bearer credential directly from API v1 while signed in: `POST /api/v1/tokens` with `{ "name": "Claude MCP", "scopes": ["kitchen:read", "kitchen:write"] }` for the full MCP kitchen tool surface. For a shopping-list-only connector, use `{ "scopes": ["shopping_list:read", "shopping_list:write"] }`.

## Auth: OAuth 2.1 (claude.ai / Claude Desktop one-click)

For connectors that expect OAuth, Spoonjoy is also a minimal OAuth 2.1 authorization server, so adding the connector in claude.ai runs a normal sign-in + consent instead of pasting a token.

- **Discovery:** `GET /.well-known/oauth-authorization-server` (RFC 8414) and `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728). The root protected-resource metadata path remains available for older clients. A signed-out `tools/call` to a tool that needs an account, or any request with a bad bearer token, returns `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is the client's cue to start the flow.
- **Registration:** `POST /oauth/register` — Dynamic Client Registration (RFC 7591); public client, `token_endpoint_auth_method: none`. Spoonjoy accepts common client metadata from OAuth libraries, but stores only `client_name` and exact `redirect_uris` today. Names are limited to 80 Unicode code points with control and bidirectional formatting characters rejected; redirect URIs must be unique. Reserved integration names require their canonical singleton callback, but all DCR names remain self-asserted. The consent screen says "Unverified app" for every client except Claude's own: the name Claude, with claude.ai's callback as its only return address.
- **Authorize:** `GET /oauth/authorize` — PKCE (S256) only. Signs the user into Spoonjoy if needed, then shows a consent screen for the `kitchen:read` / `kitchen:write` scopes. A faulty request (a bad scope, a short `state`) is answered after sign-in: Claude's callback gets the error at once, and any other address is named on a page where the person chooses whether to go there. Spoonjoy's own callback gets the error without a sign-in.
- **Token:** `POST /oauth/token` — `authorization_code` and rotating `refresh_token` grants. The issued access token is a normal Spoonjoy API credential with an expiry; the response also includes a refresh token in the `refresh_token` field. Refresh-token grants rotate the presented token and reject replay.

The access token is the same kind of bearer token used above, so it flows through the identical per-tool, owner-scoped authorization.

## Install in Claude Code

```bash
TOKEN=sj_your_token_here
claude mcp add --transport http \
  spoonjoy \
  https://spoonjoy.app/mcp \
  --header "Authorization: Bearer $TOKEN"
```

Then `claude mcp list` shows `spoonjoy`, and the Spoonjoy tools become available (`tools/list`). A quick check:

```bash
# authenticated tools/list
curl -s -X POST https://spoonjoy.app/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer sj_your_token_here' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools | length'

# an owner-scoped call (needs the token)
curl -s -X POST https://spoonjoy.app/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer sj_your_token_here' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_shopping_list","arguments":{}}}'
```

## Tools

The connector exposes the same authenticated tools as the [Ouroboros stdio MCP integration](./ouroboros-mcp.md#tools) — health, search, recipe CRUD for authoring/import flows, cookbook organization, shopping-list management, and token lifecycle. Without an account, `/mcp` answers the public read tools; to save anything, connect with OAuth or use `POST /api/tools/start_agent_connection` and `POST /api/tools/poll_agent_connection` first.

To copy the person's private Spoonjoy data, `export_account` needs an OAuth or personal API token with both `account:read` and `kitchen:read`; the device connection cannot grant account access. See the [export and size limits](./ouroboros-mcp.md#authentication-and-authorization), including the download link for exports too large for a chat.

When a search finds nothing that fits, `search_recipes` and `create_recipe` tell the agent to write a new recipe from the person's own past cooks and notes (`list_spoons_by_chef`, `get_recipe`), say why nothing fitted and what it drew on, and save it with `create_recipe`. Signed out it can't read their cooks or save: it writes the recipe from what they say and the cooks and notes on the closest public recipes, gives it to them in the reply, and says it isn't saved; `create_recipe` then asks them to connect.

To add a photo attached in a chat, the chat calls `start_photo_upload`, runs `curl -fsS -T /mnt/user-data/uploads/<name> "<putUrl>"` in its code sandbox, and passes the returned `uploadId` to `upload_spoon_photo`, `upload_recipe_image`, `create_recipe_cover_from_upload` or `set_profile_photo`, so the photo never passes through the conversation as base64 ([Upload links](./ouroboros-mcp.md#upload-links)). The sandbox reaches `spoonjoy.app` only once the domain is added under claude.ai Settings → Capabilities → Code execution and file creation → Additional allowed domains.

## Security posture

- The endpoint is an OAuth-protected resource with a signed-out door: with no `Authorization` header an MCP client can list every tool and call only the public read tools; everything else needs it to authenticate (OAuth or a bearer header) first.
- A bearer-authenticated request can only act for its own owner — passing a different `ownerEmail` is rejected (`403`).
- The endpoint is rate-limited before authentication, so an invalid or leaked token cannot burn database/AI quota.
- Tokens are stored hashed (SHA-256); the secret is shown once.

## Not yet supported

- SSE streaming and JSON-RPC batching (not needed for request/response tool calls).
