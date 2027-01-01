# Spoonjoy API

Spoonjoy's public developer surface starts at `/api`, with compatibility aliases at `/developers`, `/api/docs`, and `/api/developers`. The generated playground lives at `/api/playground`, and the machine-readable contract lives at `/api/v1/openapi.json`. API v1 is designed for small devices, mobile apps, scripts, browser clients, and agent clients that need to build on the public-by-default Chef graph while keeping private shopping-list data owner-scoped.

## Base URLs

- Production docs: `https://spoonjoy.app/api`
- Playground: `https://spoonjoy.app/api/playground`
- API discovery: `https://spoonjoy.app/api/v1`
- OpenAPI 3.1: `https://spoonjoy.app/api/v1/openapi.json`
- SDK OpenAPI 3.1: `https://spoonjoy.app/api/v1/openapi.sdk.json`
- No-code connector OpenAPI 3.0: `https://spoonjoy.app/api/v1/openapi.connector.json`
- Remote MCP: `https://spoonjoy.app/mcp`
- OAuth authorization-server metadata: `https://spoonjoy.app/.well-known/oauth-authorization-server`
- OAuth protected-resource metadata: `https://spoonjoy.app/.well-known/oauth-protected-resource/mcp`

## Current API Boundary

Available now:

- Public recipe and cookbook reads
- Cross-product API search across public recipes, public cookbooks, chefs, and authorized shopping-list items
- Authenticated recipe create, update, delete, fork, step editing, and import from URL, video URL, text, or JSON-LD
- Public recipe spoon history plus authenticated recipe spoon create, update, and delete
- Owner-scoped recipe cover candidate management for the authenticated chef's recipes
- Owner-scoped shopping-list read, sync, add, recipe-add, check, clear, and remove
- Owner-scoped meal plan read, sync, entry changes, shopping-list adds, and calendar link
- Full account export: the same file as Download my data
- Native account profile, profile-photo, notification-preference, APNs device, token, and OAuth app connection settings
- Native Apple app sign-in token exchange
- Session-created and bearer-created API tokens
- OAuth/PKCE delegated access
- Delegated agent/device approval links
- Remote MCP endpoint

Not in API v1 yet:

- Recipe export endpoints beyond the current create, edit, delete, fork, import, step, spoon, and cover surfaces
- Private recipe-library endpoints
- Inventory or pantry stock APIs
- Canonical unit registry or density-based ingredient conversion
- webhooks, REST Hooks, SSE, and event subscriptions
- Arbitrary bulk shopping-list import or batch mutation endpoints
- Corporate tenant, admin, employee, or org-export APIs

If something is not in API v1 yet, treat it as future API surface rather than a hidden endpoint. New external clients should use `/api/v1`, `/api`, `/api/playground`, and the OpenAPI document; legacy app-only `/api/*` routes are not the external contract and reject OAuth access tokens that are audience-bound to `/mcp`.

No-code connector builders that need an OpenAPI 3.0 REST-only import should use `/api/v1/openapi.connector.json`; it omits OAuth redirect screens, delegated approval helpers, and MCP JSON-RPC operations that connector importers often misclassify as normal actions.

Generated SDKs should use `/api/v1/openapi.sdk.json`; it keeps REST v1 resources, OAuth register/authorize/token/revoke operations, delegated approval helpers, and bearer/OAuth security metadata while omitting MCP JSON-RPC, same-origin cookie auth, and raw spec endpoints.

| Surface | Build with it | Current boundary |
| --- | --- | --- |
| REST API v1 | Public catalog clients, global search, shopping-list sync, native recipe create/edit/delete/fork/import/step editing, native recipe spoon and recipe-cover management, bearer-token scripts, generated SDKs | No recipe export or private library endpoints yet. |
| No-code connector profile | Zapier/Make/n8n-style searches, actions, and polling triggers | No webhooks, REST Hooks, SSE, event subscriptions, or DELETE request bodies. |
| OAuth/PKCE | Third-party mobile, SaaS, extension, and connector account linking | Public clients only; no client secret, password grant, token-management scopes, or custom schemes. |
| Delegated approval | CLIs, appliances, voice clients, and agents without a callback URL | Custom Spoonjoy approval flow, not OAuth Device Authorization Grant. |
| Remote MCP | Assistant runtimes using Spoonjoy tools | Uses raw kitchen scopes for the MCP tool surface and may expose private kitchen data; it is not the REST v1 SDK surface. |

## Terminal Quickstart

This quickstart uses curl + jq.

Anonymous public reads work immediately:

```bash
export SJ_BASE='https://spoonjoy.app'
umask 077
state_dir="$(mktemp -d "${TMPDIR:-/tmp}/spoonjoy.XXXXXX")"
trap 'rm -rf "$state_dir"' EXIT

curl -fsS "$SJ_BASE/api/v1/health" | jq
curl -fsS "$SJ_BASE/api/v1/recipes?query=pasta&limit=5" \
  | jq -r '.data.recipes[] | [.id, .title] | @tsv'
curl -fsS "$SJ_BASE/api/v1/search?q=pasta&scope=all&limit=5" \
  | jq -r '.data.results[] | [.type, .id, .title] | @tsv'
```

For your first CLI, keep that split: public recipe/cookbook calls omit `Authorization`; private shopping-list calls use a shopping-list token. If you send a narrow shopping-list token to public recipe/cookbook endpoints, Spoonjoy validates it and can return `403 insufficient_scope` instead of falling back to anonymous.

For the first external shopping-list token without browser cookies, use delegated approval. A client shows the approval URL, the chef signs into Spoonjoy, and polling returns a one-time-display `sj_...` bearer token.

```bash
curl -fsS "$SJ_BASE/api/tools/start_agent_connection" \
  -H 'Content-Type: application/json' \
  --data '{"agentName":"Kitchen CLI","scopes":"shopping_list:read shopping_list:write"}' \
  > "$state_dir/start.json"

jq -r '.data.authorizationUrl' "$state_dir/start.json"
jq -r '.data.verificationUri' "$state_dir/start.json"
jq -r '.data.userCode' "$state_dir/start.json"
jq -r '.data.deviceCode' "$state_dir/start.json"

while :; do
  curl -fsS "$SJ_BASE/api/tools/poll_agent_connection" \
    -H 'Content-Type: application/json' \
    --data "{\"deviceCode\":\"$(jq -r '.data.deviceCode' "$state_dir/start.json")\"}" \
    > "$state_dir/poll.json"
  status="$(jq -r '.data.status' "$state_dir/poll.json")"
  test "$status" = approved && break
  if test "$status" != pending; then
    jq . "$state_dir/poll.json" >&2
    echo "Connection status is $status; start a new delegated approval request if you still need access." >&2
    exit 1
  fi
  sleep "$(jq -r '.data.interval // 2' "$state_dir/start.json")"
done

export SPOONJOY_TOKEN="$(jq -r '.data.token' "$state_dir/poll.json")"
```

The delegated approval files contain `deviceCode` and, once approved, a bearer token. Keep them in a private temp directory, delete them after export, and never commit them. Check the returned `expiresAt`: a delegated token from approval expires 90 days after it is issued, and stops working once that time passes. (Personal tokens you create yourself also default to 90 days; pass `expiresInDays` from 1 to 365, or `null` or `"never"` for one that never expires.) Rerun approval or create a new token when a stored token starts returning `401 invalid_token`. Signing out everywhere, or changing the password with the default box ticked, revokes every personal, delegated and OAuth token on the account.

## API v1 REST Response Shape

API v1 REST resources under `/api/v1/*` return this envelope except for raw OpenAPI documents:

```json
{
  "ok": true,
  "requestId": "req_example",
  "data": {}
}
```

API v1 REST errors include a stable code, message, HTTP status, and request id:

```json
{
  "ok": false,
  "requestId": "req_example",
  "error": {
    "code": "authentication_required",
    "message": "Authentication required",
    "status": 401
  }
}
```

Other bootstrapping protocols intentionally use their own wire formats:

- OAuth endpoints use standard OAuth JSON errors and token responses, except rate limits: `429` returns Spoonjoy's generic `{ "error": "rate_limited", "message": "...", "retryAfterSeconds": N }` shape with `Retry-After`.
- Delegated approval helper endpoints under `/api/tools/*` return the legacy `{ "ok": true, "data": ... }` helper envelope and may omit `requestId`.
- `/mcp` is JSON-RPC over HTTP and returns JSON-RPC result/error objects.

## Authentication

Spoonjoy accepts the normal signed-in Spoonjoy session for same-origin browser requests. In the playground, leave auth on Session and private endpoints will treat the logged-in chef as the authenticated owner. There is no token to mint or paste for playground calls.

External clients that run outside the Spoonjoy browser session use bearer credentials through `Authorization: Bearer sj_...`. Public recipe and cookbook reads work without a token, but authenticated external requests can use scoped tokens to read private resources, mutate the owner shopping list, manage owner recipe covers, or manage token metadata.

Supported entry points:

- Native account settings and bootstrap sync: `GET /api/v1/me`, `GET /api/v1/me/sync`, `GET /api/v1/me/chefs`, `GET /api/v1/me/export`, `PATCH /api/v1/me`, `DELETE /api/v1/me`, `POST /api/v1/me/photo`, `DELETE /api/v1/me/photo`, `GET /api/v1/me/notification-preferences`, `PATCH /api/v1/me/notification-preferences`, `POST /api/v1/me/apns-devices`, `DELETE /api/v1/me/apns-devices/{deviceId}`, `GET /api/v1/me/connections`, and `DELETE /api/v1/me/connections/{connectionId}`
- Cooking now, the recipes the signed-in cook has in progress: `GET /api/v1/cooking-now` (see Cooking now below)
- Households: `GET` and `POST /api/v1/households`, and the writes to their people, invites and shared shopping lists (see Households below)
- Tags, categories, tools and smart cookbooks: `GET /api/v1/organizers`, `PATCH` and `DELETE /api/v1/organizers/{organizerId}`, `POST /api/v1/organizers/{organizerId}/merge`, `PUT /api/v1/recipes/{id}/organizers`, `POST /api/v1/smart-cookbooks`, and `PATCH` and `DELETE /api/v1/smart-cookbooks/{smartCookbookId}` (see their section below)
- Recipe layout, what the cook's recipes show when they print or cook from them: `GET` and `PATCH /api/v1/me/recipe-layout` (see Recipe layout below)
- Who can see a cook's new recipes: `GET` and `PATCH /api/v1/me/new-recipe-visibility` (see Who can see a recipe below)
- Saved recipes: `GET /api/v1/saved-recipes`, and `PUT` and `DELETE /api/v1/saved-recipes/{id}` (see Saved recipes below)
- The meal plan: `GET /api/v1/plan`, `GET /api/v1/plan/sync`, `POST /api/v1/plan/entries`, `PATCH` and `DELETE /api/v1/plan/entries/{entryId}`, `POST /api/v1/plan/shopping-list`, and `GET`, `POST` and `DELETE /api/v1/plan/calendar-feed` (see Meal plan below)
- Reporting and blocking: `POST /api/v1/reports`, `GET /api/v1/blocks`, `POST /api/v1/blocks`, and `DELETE /api/v1/blocks/{chefId}` (see Reports and blocks below)
- Native Apple app sign-in: `POST /api/v1/auth/apple/native` and `POST /api/v1/auth/password/native`
- Bearer credentials: `GET /api/v1/tokens`, `POST /api/v1/tokens`, and `DELETE /api/v1/tokens/{credentialId}`
- OAuth/DCR clients: `POST /oauth/register`, `GET /oauth/authorize`, `POST /oauth/token`, and `POST /oauth/revoke`
- Delegated agent connection: `POST /api/tools/start_agent_connection` and `POST /api/tools/poll_agent_connection`
- MCP clients: `POST /mcp`

Generic OAuth access tokens last 15 minutes. MCP-bound OAuth access tokens last 90 days, so remote assistants rarely need to refresh. OAuth token responses also include a rotating `refresh_token`, accepted for 180 days after it was issued; each refresh-token grant rotates the presented token and issues a fresh 180-day one. Presenting a refresh token that was already rotated is refused; if it comes back more than 60 seconds after its rotation (15 minutes for Spoonjoy's own iPhone app), Spoonjoy treats it as stolen and revokes the whole connection, so the client must sign in again. Rotation does not revoke the access token issued with the old refresh token: it stays valid until its own expiry, so requests already in flight from another process of the same client do not fail. A client that has several processes should share one refresh at a time. Native apps, browser extensions, and other OAuth clients disconnect by revoking their stored refresh token with `POST /oauth/revoke`.

Signed-in chefs can also open Account settings to see active personal/delegated bearer credentials and OAuth app connections, then revoke or disconnect them without seeing token secrets again.

## Token Acquisition

Token acquisition is separate from token usage. `Authorization: Bearer sj_...` is how an external request authenticates after a token exists; the sections below are where that token comes from.

### No token: signed-in browser

A same-origin browser client does not fetch or store a bearer token. The chef signs into Spoonjoy with password, passkey, or any configured Google, GitHub, or Apple provider, and private API calls use the resulting session cookie.

```ts
await fetch("/api/v1/shopping-list", {
  credentials: "same-origin",
});
```

### Personal token: signed-in chef creates one

For a script, tiny device, or developer-owned client, the chef signs in first and runs `POST /api/v1/tokens` from Session auth, such as through the generated playground. An existing bearer credential with `tokens:write` can also create another token, but never with broader scopes than it already has. Spoonjoy returns the raw `sj_...` secret once; save it outside browser bundles.

```http
POST /api/v1/tokens
Auth: Session cookie or Bearer sj_... with tokens:write
Content-Type: application/json

{
  "name": "Kitchen script",
  "scopes": ["recipes:read", "cookbooks:read", "shopping_list:read", "shopping_list:write"]
}

Response:
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "token": "sj_...",
    "credential": {
      "id": "cred_...",
      "name": "Kitchen script",
      "tokenPrefix": "sj_abc123456",
      "scopes": ["recipes:read", "cookbooks:read", "shopping_list:read", "shopping_list:write"]
    }
  }
}
```

### Delegated token: OAuth/PKCE

For a third-party app, use OAuth/PKCE. The client registers with `POST /oauth/register`, redirects the chef to `GET /oauth/authorize`, then exchanges the authorization code with `POST /oauth/token`.

If the chef is not signed in, Spoonjoy redirects to `/login?redirectTo=...`. That full login surface supports password, passkeys, and any configured Google, GitHub, or Apple provider; each path returns to the original OAuth consent request. Those provider buttons are Spoonjoy sign-in methods, not external token grants. The client never handles the chef's password.

If the authorize request itself is faulty (an unsupported scope, a `state` under 16 characters, no S256 challenge), the chef signs in first, then sees a page that names your site and chooses whether to continue. Continuing sends the usual `error`, `state` and `iss` to your `redirect_uri`. An unknown client or an unregistered `redirect_uri` gets Spoonjoy's own error page.

```text
POST /oauth/register
Response: { "client_id": "cm_client_id_from_register" }
GET /oauth/authorize?client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&response_type=code&scope=shopping_list%3Aread+shopping_list%3Awrite&state=...&code_challenge=...&code_challenge_method=S256
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&client_id=...&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&code=...&code_verifier=...
```

For generic OAuth clients, the token response contains `access_token: "sj_..."`, `token_type: "Bearer"`, `expires_in: 900`, `scope`, and a rotating `refresh_token`. MCP-bound token responses carry `expires_in: 7776000` (90 days).

Registration can validate optional `scope` metadata, but it does not grant or remember that scope. Always send the requested scope on `/oauth/authorize`. Blank OAuth authorize scope defaults to kitchen:read.

### First-party native token: Spoonjoy Apple app sign-in

Spoonjoy's own native Apple app can exchange either a native Sign in with Apple credential or a Spoonjoy username/password credential for the app's rotating token session. This is a first-party app bootstrap path, not OAuth `grant_type=password`, and native clients must never persist the password after the request completes.

```http
POST /api/v1/auth/password/native
Content-Type: application/json

{
  "emailOrUsername": "ari@spoonjoy.app",
  "password": "correct horse battery staple"
}
```

Response:

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "action": "user_logged_in",
    "userId": "chef_...",
    "access_token": "sj_...",
    "refresh_token": "ort_...",
    "token_type": "Bearer",
    "expires_in": 900,
    "scope": "kitchen:read kitchen:write shopping_list:read shopping_list:write account:read account:write"
  }
}
```

The password endpoint is online-only, rate limited with Spoonjoy's dedicated auth limiter, returns no session cookie, and intentionally does not publish wildcard browser CORS headers. Local and production native clients use the returned access token for API calls, store the rotating refresh token in Keychain, and refresh through the existing OAuth refresh-token path.

### Delegated token: approval link

For agents, CLIs, appliances, or devices that cannot run a browser-based OAuth callback, use the delegated approval link. Call `POST /api/tools/start_agent_connection`, show the returned `authorizationUrl` and, separately, the `userCode` to the chef, then poll `POST /api/tools/poll_agent_connection` with the returned `deviceCode` no faster than the returned `interval`. The link never carries the code: the chef opens it, signs in, and types the code before Approve works, so a link on its own (for example one someone else sent) cannot approve a connection.

Delegated approval grants only kitchen and shopping-list scopes (`public:read`, `recipes:read`, `cookbooks:read`, `kitchen:read`, `kitchen:write`, `shopping_list:read`, `shopping_list:write`). Requests for `account:*` or `tokens:*` fail with 400; account changes stay with the chef's own signed-in session. The approved token expires after 90 days (`credential.expiresAt`). The approval page shows the chef the client's self-declared name, when the request was made, and the IP address and country it came from, and warns about every write scope.

Pass `scopes` to `start_agent_connection` for least privilege, for example `shopping_list:read shopping_list:write` for a tiny grocery sync client. Omitted delegated approval scopes default to shopping_list:read shopping_list:write, but production clients should still send explicit scopes so consent is predictable.

The device code expires after 10 minutes. Pending polls return `status: "pending"`. Approved polls return the `sj_...` token once plus credential metadata, including the credential `id`. Denied, expired, and already-claimed requests return those statuses. The token is a normal bearer credential. A least-privilege device can disconnect itself with `DELETE /api/v1/tokens/{credentialId}` when `{credentialId}` is its own returned credential id; revoking any other credential still requires `tokens:write`.

For a screenless device, speak or display the short `userCode` first and tell the chef to open the stable `verificationUri`, currently `https://spoonjoy.app/agent/connect`. Devices that can show or send a direct link can use `authorizationUrl` (`verificationUriComplete` is the same link); it includes the request id but not the code, so still show the code. The current delegated approval link is custom Spoonjoy API, not the OAuth Device Authorization Grant; its machine-readable contract is in OpenAPI as `/api/tools/start_agent_connection` and `/api/tools/poll_agent_connection`.

```text
POST /api/tools/start_agent_connection -> verificationUri + verificationUriComplete + authorizationUrl + userCode + deviceCode + expiresIn: 600
POST /api/tools/poll_agent_connection -> status: pending | approved | denied | expired | claimed
Approved response -> token: sj_... + credential metadata, including scopes and expiresAt
```

### No third-party password-token API

Spoonjoy does not support an OAuth password grant or third-party API endpoint where an external client trades a chef's password for a token. Browser email/password login creates a session cookie, not an API token. External clients should use OAuth/PKCE or delegated approval so Spoonjoy, not the client, handles password, passkey, and provider login. The only password-to-token exception is Spoonjoy's own native Apple app endpoint described above.

```text
Do not implement: grant_type=password
Use instead for third parties: OAuth/PKCE or delegated approval link
```

## Auth Implementation

Choose one credential mode per request. Same-origin browser code should use the signed-in Spoonjoy session; external clients should use `Authorization: Bearer ...`; delegated browser or mobile apps should use OAuth/PKCE. If an Authorization header is present, bearer auth wins over the session.

### Same-origin browser session

After a chef signs in, your logged-in Spoonjoy session is the credential. Call relative `/api/v1` URLs with `credentials: "same-origin"`. Do not send Authorization from same-origin browser code.

```ts
const response = await fetch("/api/v1/shopping-list", {
  credentials: "same-origin",
  headers: { "X-Request-Id": "web-shopping-list" },
});
```

This is the default mode for the generated playground. There is no token to mint or paste for playground calls; private endpoints use the chef represented by the existing session cookie.

### External REST client

Use bearer credentials only when a client cannot share the logged-in Spoonjoy session, such as a CLI, server job, tiny device, or Bearer-mode test. In the playground, leave auth on Session and run the generated `POST /api/v1/tokens` operation, then store the `sj_...` secret outside browser bundles.

```bash
curl 'https://spoonjoy.app/api/v1/shopping-list' \
  -H 'Authorization: Bearer sj_client_token' \
  -H 'X-Request-Id: client-shopping-list'
```

When a signed-in session creates a token and omits `scopes`, Spoonjoy uses the default personal REST scopes. When a bearer credential creates another token and omits `scopes`, the new token inherits the caller's scopes except `offline_access`. Bearer callers cannot create a token with broader scopes than they already have.

### OAuth/PKCE app

Use OAuth/PKCE when a third-party app needs the chef to consent without embedding a long-lived secret. Register a public client with `token_endpoint_auth_method: none`; there is no client secret. Redirect URIs must be unique HTTPS values, with HTTP allowed only for `localhost` and `127.0.0.1`. Redirect URIs with fragments, embedded credentials, wildcards, custom schemes, duplicates, or plain remote HTTP are rejected. `client_name` is limited to 80 Unicode code points and cannot contain Unicode control characters or bidirectional formatting controls. Reserved integration names must use their canonical singleton callback. Spoonjoy accepts common RFC 7591/OIDC client metadata such as `client_uri`, `contacts`, `policy_uri`, `software_id`, and `software_version`, but only stores `client_name` and exact `redirect_uris` today. Client names are self-asserted: the consent screen labels dynamically registered apps unverified, apart from Claude's own client, and shows the callback origin before the name.

OAuth accepts delegated `kitchen:read` and `kitchen:write` scopes plus least-privilege REST read/write scopes such as `account:read`, `account:write`, `shopping_list:read`, `shopping_list:write`, `recipes:read`, `cookbooks:read`, and `public:read`. Grocery-style apps should request `shopping_list:read shopping_list:write`, not broad kitchen scopes. Native Spoonjoy clients that create, update, delete, fork, import, spoon, or cover recipes need `kitchen:write`; clients that manage profile, profile photo, notification settings, or APNs device registration need explicit `account:*` scopes. Do not request `offline_access`; OAuth returns refresh tokens with the authorization-code flow. Blank OAuth authorize scope defaults to kitchen:read.

Generate a 43-128 character high-entropy `code_verifier` from unreserved PKCE characters, then send `code_challenge = BASE64URL(SHA256(code_verifier))` without padding and `code_challenge_method=S256`. The `plain` method is rejected. Always send and verify `state`.

Redirect the chef through consent, then exchange the single-use 60-second code with a form-encoded `POST /oauth/token` request. If the chef is not signed in, Spoonjoy routes them through `/login` first, where password, passkey, and configured Google, GitHub, or Apple sign-in all return to consent. Those provider buttons are Spoonjoy sign-in methods; external clients still use the `/oauth/*` endpoints.

```text
POST /oauth/register
Response: { "client_id": "cm_client_id_from_register" }
GET /oauth/authorize?client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&response_type=code&scope=shopping_list%3Aread+shopping_list%3Awrite&state=...&code_challenge=...&code_challenge_method=S256
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&client_id=...&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&code=...&code_verifier=...
```

For generic OAuth clients, the returned `access_token` is a normal `sj_...` Bearer credential that expires after 15 minutes (`expires_in: 900`). For MCP-bound clients, the returned `access_token` is a `sj_...` Bearer credential that expires after 90 days (`expires_in: 7776000`). The returned refresh_token rotates on every refresh grant as an `ort_...` token and is accepted for 180 days after it was issued. A replayed refresh token is rejected, and a replay more than 60 seconds after its rotation revokes the whole connection. Refresh tokens are stored server-side only as hashes. Disconnect by revoking the stored refresh token with `POST /oauth/revoke`; Spoonjoy revokes live OAuth access credentials for that client/resource at the same time. A server-revoked OAuth client cannot authorize, exchange or rotate grants, or authenticate an OAuth-backed access credential. OAuth never grants `tokens:read` or `tokens:write`; token management is for signed-in sessions or personal bearer credentials with explicit token scopes. OAuth kitchen scopes do not grant tokens:read or tokens:write.

`client_id` is recommended on `/oauth/revoke` and Spoonjoy checks it when present. Possession of the refresh token is sufficient to revoke it, so a client can still disconnect if its local `client_id` storage was lost.

Refresh with:

```text
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&client_id=...&refresh_token=ort_...

POST /oauth/revoke
Content-Type: application/x-www-form-urlencoded

token=ort_...&client_id=cm_client_id_from_register&token_type_hint=refresh_token
```

Browser clients may call `/oauth/register`, `/oauth/token`, and `/oauth/revoke` cross-origin; these endpoints answer `OPTIONS` with `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`, and no `Access-Control-Allow-Credentials`. Cookie-authenticated API mutations are same-origin only and are protected by the Spoonjoy session boundary: use relative URLs, `credentials: "same-origin"`, JSON requests, and no copied cookies. CORS does not make a copied session cookie safe for an external client. OAuth consent form submissions are same-origin POSTs.

If an OAuth client sends the optional `resource` parameter, Spoonjoy currently accepts only the advertised MCP protected resource and binds the issued access credential to that audience. Use resource=https://spoonjoy.app/mcp only for MCP OAuth. Omit resource for REST OAuth apps; resource-bound MCP tokens are rejected by REST API v1. `POST /oauth/revoke` revokes the presented refresh token and live OAuth access credentials for that client/resource.

### Auth failures

Public recipe and cookbook endpoints can be called anonymously. If you send credentials to an optional public endpoint, Spoonjoy validates them and checks the matching read scope. Private endpoints require the authenticated chef plus the listed scopes.

Omit `Authorization` on public calls unless you require authenticated behavior. A stale bearer token on an optional public endpoint returns `401 invalid_token`; Spoonjoy does not silently ignore a bad credential and fall back to anonymous.

Treat `authentication_required` and `invalid_token` as `401` responses. Treat `insufficient_scope` as `403`. `PATCH /api/v1/me` never changes the email: a request that changes only the email returns `403 email_change_requires_web` (send the person to Account settings on the website), and a request that also changes the username saves the username and ignores the email. A malformed `Authorization` header returns `validation_error`. Send your own `X-Request-Id` when you have one, and log the response `requestId` so failures can be traced.

## OAuth And Delegated Flows

The OpenAPI document includes the REST v1 endpoints plus the auth entry points external clients need to bootstrap access: `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, `/api/tools/start_agent_connection`, `/api/tools/poll_agent_connection`, and `/mcp`.

### OAuth/PKCE delegated app

Use this for mobile apps, SaaS integrations, and browser extensions that can receive a redirect callback.

```text
POST /oauth/register
{ "client_name": "Example client", "redirect_uris": ["https://example.com/oauth/callback"], "token_endpoint_auth_method": "none" }

Response: { "client_id": "cm_client_id_from_register", "grant_types": ["authorization_code", "refresh_token"] }

GET /oauth/authorize?client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fexample.com%2Foauth%2Fcallback&response_type=code&scope=shopping_list%3Aread+shopping_list%3Awrite&state=...&code_challenge=...&code_challenge_method=S256

POST /oauth/token
grant_type=authorization_code&client_id=...&redirect_uri=...&code=...&code_verifier=...
```

Redirect URIs must be HTTPS, with HTTP allowed only for `localhost` and `127.0.0.1`. Native apps should use HTTPS universal/app links or a localhost loopback during development; custom schemes are rejected.

iOS apps should use `ASWebAuthenticationSession` or AppAuth with an HTTPS universal-link redirect such as `https://example.com/spoonjoy/oauth/callback`, then configure Associated Domains for that host so the callback returns to the app. Store `access_token` and `refresh_token` in Keychain, keep the PKCE verifier only until the code exchange succeeds, and never embed a client secret.

Android apps should use Chrome Custom Tabs or AppAuth with an HTTPS App Link redirect such as `https://example.com/spoonjoy/oauth/callback`, then configure Digital Asset Links for that host. Store tokens in EncryptedSharedPreferences or another Android Keystore-backed store, keep the PKCE verifier only until the code exchange succeeds, and use localhost loopback only for development tooling.

### Delegated approval link

Use this for agents, CLIs, appliances, and devices that can show a chef an approval URL but cannot run an OAuth callback.

```bash
curl -fsS 'https://spoonjoy.app/api/tools/start_agent_connection' \
  -H 'Content-Type: application/json' \
  --data '{"agentName":"Kitchen display","scopes":"shopping_list:read shopping_list:write"}'

curl -fsS 'https://spoonjoy.app/api/tools/poll_agent_connection' \
  -H 'Content-Type: application/json' \
  --data '{"deviceCode":"sjdc_..."}'
```

Poll no faster than the returned `interval`. Never ask for a chef's Spoonjoy password; the chef signs into Spoonjoy directly on the approval page.

For screenless or voice clients, read the `userCode` as grouped characters and prefer a short phrase such as "Open Spoonjoy and enter code A B C D, two three four five." Public recipe text is user-generated; filter or sanitize instructions before text-to-speech when your product requires family-safe speech. Cooking-session state, timers, "next step", "repeat step", and "add all missing ingredients" are client-local in API v1 unless represented as shopping-list mutations.

### Remote MCP client

Use the remote MCP endpoint when an assistant runtime wants Spoonjoy tools:

```text
POST /mcp
Authorization: Bearer sj_...

{ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }
```

With no `Authorization` header, `/mcp` lists every tool and answers `search_recipes`, `get_recipe`, `print_recipe`, `health` and `auth_status` for public recipes; a signed-out call to any other listed tool, or any call with a bad bearer token, challenges with OAuth protected-resource metadata at `/.well-known/oauth-protected-resource/mcp`. MCP delegated scopes use raw `kitchen:read` and `kitchen:write` for the full MCP kitchen tool surface: `kitchen:read` covers read tools, and `kitchen:write` unlocks write tools such as recipe/cookbook/spoon mutations plus shopping-list writes. Least-privilege shopping-list-only delegated tokens can use `shopping_list:read shopping_list:write`, but those tokens will not unlock recipe/cookbook/spoon MCP writes. Token-management MCP tools require personal `tokens:read` or `tokens:write` scopes; OAuth kitchen scopes do not grant token management.

`auth_status` answers `signInEndsAt`, the time a connection made through an approval link or a personal token stops working, so an agent can ask its person first. To replace an approval-link connection, start another with the same scopes: `start_agent_connection` asks only for shopping-list scopes when `scopes` is left out. A personal token, or one kept in an MCP client's settings, has to be replaced where it is kept. `signInEndsAt` is `null` when the token has no end, and left out for OAuth connections, whose client refreshes them, and for callers without a token.

## OAuth Scope Mapping

OAuth/MCP consent can use broad `kitchen:read` and `kitchen:write` scopes or least-privilege REST scopes. Account identity settings are intentionally separate: `kitchen:*` does not unlock `account:*`. The API maps delegated credentials onto owner-scoped operations while preventing cross-owner access. OAuth credentials do not receive token-management scopes.

| OAuth scope | REST scopes unlocked |
| --- | --- |
| `account:read` | `account:read` |
| `account:write` | `account:write` |
| `kitchen:read` | `cookbooks:read`, `public:read`, `recipes:read`, `shopping_list:read` |
| `kitchen:write` | `kitchen:write`, `shopping_list:write` |
| `shopping_list:read` | `shopping_list:read` |
| `shopping_list:write` | `shopping_list:write` |
| `recipes:read` | `recipes:read` |
| `cookbooks:read` | `cookbooks:read` |
| `public:read` | public recipe and cookbook reads |

## Scopes

Fine-grained REST scopes are attached to bearer tokens and OAuth-issued API credentials. A signed-in Spoonjoy session already represents the current chef for same-origin playground requests.

| Scope | Purpose |
| --- | --- |
| `account:read` | Read the authenticated owner's account profile and notification preference settings. With `kitchen:read`, download their account export (`GET /api/v1/me/export`, or `export_account` over MCP). |
| `account:write` | Update the authenticated owner's profile, profile photo, notification preference settings, and APNs device registrations. |
| `kitchen:read` | Read the authenticated owner's broad kitchen state, including public recipes, public cookbooks, and shopping-list reads. |
| `kitchen:write` | Create, update, delete, fork, import, spoon, and cover owner recipes, and write the authenticated owner's shopping list when granted through OAuth kitchen consent. |
| `public:read` | Read public recipe and cookbook data with a bearer or OAuth credential. Anonymous reads do not need it. |
| `recipes:read` | Read public recipes and recipe detail. |
| `cookbooks:read` | Read public cookbook lists and cookbook detail. |
| `shopping_list:read` | Read the authenticated owner's active shopping list and sync feed. |
| `shopping_list:write` | Add, check, or remove items from the authenticated owner's shopping list. |
| `tokens:read` | List token metadata and OAuth app connection metadata for the authenticated owner. |
| `tokens:write` | Create or revoke scoped bearer credentials and disconnect OAuth app connections for the authenticated owner. |
| `offline_access` | Internal refresh-capable credential marker. Do not request it in OAuth authorize; OAuth returns refresh tokens from the code grant. |

## Rate Limiting

API v1 is rate limited by IP and credential before authentication work. Anonymous requests are keyed by IP; bearer requests pass through an IP guard and, when a bearer token is present, a credential-hash bucket. This prevents clients from rotating fake bearer strings to bypass IP limiting before auth rejects the token. Current production bindings are configured for 60 anonymous/IP requests per 60 seconds and 120 bearer-token requests per 60 seconds, but Cloudflare rate-limit bindings are enforced locally at the edge and should be treated as abuse protection, not a globally precise quota meter. Rate-limited responses return HTTP `429`, a `Retry-After` header, and an error envelope with code `rate_limited`; API v1 does not currently emit `RateLimit-*` remaining/reset counters.

## Endpoints

| Method | Path | Auth | Required scopes |
| --- | --- | --- | --- |
| `GET` | `/api/v1` | Optional | none |
| `GET` | `/api/v1/health` | Optional | none |
| `GET` | `/api/v1/openapi.json` | Optional | none |
| `GET` | `/api/v1/openapi.sdk.json` | Optional | none |
| `GET` | `/api/v1/openapi.connector.json` | Optional | none |
| `POST` | `/api/v1/auth/apple/native` | Spoonjoy Apple app only | none |
| `POST` | `/api/v1/auth/password/native` | Spoonjoy Apple app only | none |
| `POST` | `/api/v1/native/telemetry` | Authenticated chef | `account:read` |
| `POST` | `/api/v1/native/diagnostics` | Optional (Spoonjoy Apple app) | none |
| `GET` | `/api/v1/native/config` | None (public) | none |
| `POST` | `/api/v1/native/app-challenge` | None (Spoonjoy Apple app) | none |
| `POST` | `/api/v1/native/app-key` | None (Spoonjoy Apple app) | none |
| `GET` | `/api/v1/search` | Optional | `shopping_list:read` only for private shopping-list results |
| `GET` | `/api/v1/recipes` | Optional | `recipes:read` when authenticated |
| `POST` | `/api/v1/recipes` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/recipes/{id}` | Optional | `recipes:read` when authenticated |
| `PATCH` | `/api/v1/recipes/{id}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/recipes/{id}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/fork` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/import` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/steps` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/recipes/{id}/steps/{stepId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/recipes/{id}/steps/{stepId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/steps/reorder` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/steps/{stepId}/ingredients` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/recipes/{id}/steps/{stepId}/ingredients/{ingredientId}` | Authenticated chef | `kitchen:write` |
| `PUT` | `/api/v1/recipes/{id}/step-output-uses` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/recipes/{id}/spoons` | Optional | `recipes:read` when authenticated |
| `POST` | `/api/v1/recipes/{id}/spoons` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/recipes/{id}/spoons/{spoonId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/recipes/{id}/spoons/{spoonId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/image` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/recipes/{id}/covers` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/covers` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/recipes/{id}/covers` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/recipes/{id}/covers/{coverId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/recipes/{id}/covers/{coverId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/covers/generate` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/covers/regenerate` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/recipes/{id}/covers/from-spoon/{spoonId}` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/cookbooks` | Optional | `cookbooks:read` when authenticated |
| `POST` | `/api/v1/cookbooks` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/cookbooks/{id}` | Optional | `cookbooks:read` when authenticated |
| `PATCH` | `/api/v1/cookbooks/{id}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/cookbooks/{id}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/cookbooks/{id}/recipes/{recipeId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/cookbooks/{id}/recipes/{recipeId}` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/users/{identifier}` | Optional | None |
| `GET` | `/api/v1/users/{identifier}/fellow-chefs` | Optional | None |
| `GET` | `/api/v1/users/{identifier}/kitchen-visitors` | Optional | None |
| `GET` | `/api/v1/me` | Authenticated chef | `account:read` |
| `GET` | `/api/v1/me/sync` | Authenticated chef | `account:read kitchen:read` |
| `PATCH` | `/api/v1/me` | Authenticated chef | `account:write` |
| `DELETE` | `/api/v1/me` | Authenticated chef, re-authenticated | `account:write` |
| `GET` | `/api/v1/me/export` | Authenticated chef | `account:read kitchen:read` |
| `POST` | `/api/v1/me/photo` | Authenticated chef | `account:write` |
| `DELETE` | `/api/v1/me/photo` | Authenticated chef | `account:write` |
| `GET` | `/api/v1/me/chefs` | Authenticated chef | `kitchen:read` |
| `GET` | `/api/v1/me/notification-preferences` | Authenticated chef | `account:read` |
| `PATCH` | `/api/v1/me/notification-preferences` | Authenticated chef | `account:write` |
| `POST` | `/api/v1/me/apns-devices` | Authenticated chef | `account:write` |
| `DELETE` | `/api/v1/me/apns-devices/{deviceId}` | Authenticated chef | `account:write` |
| `GET` | `/api/v1/me/connections` | Authenticated chef | `tokens:read` |
| `DELETE` | `/api/v1/me/connections/{connectionId}` | Authenticated chef | `tokens:write` |
| `GET` | `/api/v1/cooking-now` | Authenticated chef | `kitchen:read` |
| `POST` | `/api/v1/reports` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/blocks` | Authenticated chef | `account:read` |
| `POST` | `/api/v1/blocks` | Authenticated chef | `account:write` |
| `DELETE` | `/api/v1/blocks/{chefId}` | Authenticated chef | `account:write` |
| `GET` | `/api/v1/shopping-list` | Authenticated chef | `shopping_list:read` |
| `GET` | `/api/v1/shopping-list/sync` | Authenticated chef | `shopping_list:read` |
| `POST` | `/api/v1/shopping-list/items` | Authenticated chef | `shopping_list:write` |
| `PATCH` | `/api/v1/shopping-list/items/{itemId}` | Authenticated chef | `shopping_list:write` |
| `DELETE` | `/api/v1/shopping-list/items/{itemId}` | Authenticated chef | `shopping_list:write` |
| `POST` | `/api/v1/shopping-list/add-from-recipe` | Authenticated chef | `shopping_list:write` |
| `POST` | `/api/v1/shopping-list/clear-completed` | Authenticated chef | `shopping_list:write` |
| `POST` | `/api/v1/shopping-list/clear-all` | Authenticated chef | `shopping_list:write` |
| `GET` | `/api/v1/plan` | Authenticated chef | `kitchen:read` |
| `GET` | `/api/v1/plan/sync` | Authenticated chef | `kitchen:read` |
| `POST` | `/api/v1/plan/entries` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/plan/entries/{entryId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/plan/entries/{entryId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/plan/shopping-list` | Authenticated chef | `kitchen:read` and `shopping_list:write` |
| `GET` | `/api/v1/plan/calendar-feed` | Authenticated chef | `kitchen:read` |
| `POST` | `/api/v1/plan/calendar-feed` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/plan/calendar-feed` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/organizers` | Authenticated chef | `kitchen:read` |
| `PATCH` | `/api/v1/organizers/{organizerId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/organizers/{organizerId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/organizers/{organizerId}/merge` | Authenticated chef | `kitchen:write` |
| `PUT` | `/api/v1/recipes/{id}/organizers` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/smart-cookbooks` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/smart-cookbooks/{smartCookbookId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/smart-cookbooks/{smartCookbookId}` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/me/recipe-layout` | Authenticated chef | `kitchen:read` |
| `PATCH` | `/api/v1/me/recipe-layout` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/me/new-recipe-visibility` | Authenticated chef | `kitchen:read` |
| `PATCH` | `/api/v1/me/new-recipe-visibility` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/saved-recipes` | Authenticated chef | `kitchen:read` |
| `PUT` | `/api/v1/saved-recipes/{id}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/saved-recipes/{id}` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/households` | Authenticated chef | `kitchen:read` |
| `POST` | `/api/v1/households` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/households/{householdId}` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/households/{householdId}/members/{userId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/households/{householdId}/members/{userId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/households/{householdId}/invites` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/households/{householdId}/invites/{inviteId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/household-invites/preview` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/household-invites/accept` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/households/{householdId}/lists` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/households/{householdId}/lists/{listId}` | Authenticated chef | `kitchen:write` |
| `POST` | `/api/v1/households/{householdId}/lists/{listId}/items` | Authenticated chef | `kitchen:write` |
| `PATCH` | `/api/v1/households/{householdId}/lists/{listId}/items/{itemId}` | Authenticated chef | `kitchen:write` |
| `DELETE` | `/api/v1/households/{householdId}/lists/{listId}/items/{itemId}` | Authenticated chef | `kitchen:write` |
| `GET` | `/api/v1/tokens` | Authenticated chef | `tokens:read` |
| `POST` | `/api/v1/tokens` | Authenticated chef | `tokens:write` |
| `DELETE` | `/api/v1/tokens/{credentialId}` | Authenticated chef | `tokens:write` |

## App Attest

The Spoonjoy Apple app can prove that a sign-in comes from the real app on a real device, with Apple's [App Attest](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server). Spoonjoy only counts the answer. It refuses nobody, and other clients can ignore all of this.

1. `POST /api/v1/native/app-challenge` answers `201` with `{ "challenge": "...", "expiresInSeconds": 600 }`. Each challenge works once.
2. `POST /api/v1/native/app-key` takes `{ "key", "challenge", "attestation" }` once per key and answers `201` with `{ "kept": true }`, or `false` when Apple's certificate doesn't show that the Spoonjoy app made the key. The key is kept without an account, with only the day it was last used, and is dropped after 90 days unused.
3. `POST /api/v1/auth/apple/native`, `POST /api/v1/auth/password/native` and the `authorization_code` exchange at `POST /oauth/token` read an `X-App-Proof` header: base64 JSON of `{ "key", "challenge", "assertion" }`. The assertion signs the challenge, method, path and the body's SHA-256 in hex, joined by newlines. An app with no proof sends why instead: `unsupported`, `unavailable`, `failed` or `late`. It can add how far it got and what stopped it, such as `failed attest_invalid_key`.

The answer carries `X-App-Proof: unknown` when Spoonjoy no longer has the key, so the app makes another. What each proof said is the `app_proof` property, with the reason in `app_proof_reason`, described in [`analytics-privacy.md`](analytics-privacy.md). A server with no valid `APPLE_TEAM_ID`, such as a self-hosted one, answers `404` to the first two and checks nothing.

## Native kill switches

`GET /api/v1/native/config` tells the Spoonjoy Apple app which of its feature paths the server has switched off, so an operator can stop a misbehaving feature without a new app build or App Review. It is public: it ignores credentials, so an expired token never hides a switch, and answers with `Cache-Control: public, max-age=60`.

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "killSwitches": { "cook-session-sync": { "off": true, "reason": "Cook sessions are being repaired" } },
    "features": ["cook-session-sync", "spotlight-indexing"]
  }
}
```

- A feature named in `killSwitches` is off; every other feature is on. `features` lists every name the server knows.
- The feature names are shared with spoonjoy-apple's `NativeFeature` and kept in `app/lib/native-kill-switches.server.ts`:
  - `cook-session-sync`: cross-device cook progress, the app's calls to `/api/cook-sessions/{recipeId}`. Off, cook progress stays on the device.
  - `spotlight-indexing`: the app's Spotlight and App Entity index refresh. Off, the index keeps what it already holds.
- The app reads the switches it saved last time when it launches, and refreshes them in the background at launch and whenever it comes to the foreground, at most once every 15 minutes, giving each refresh 5 seconds in all. It never waits for this call before showing the kitchen. A feature switched off stops from the next time it starts; a feature switched back on waits for the next launch.
- A failed refresh keeps the saved switches. Saved switches older than 7 days are dropped, so a device that cannot reach the server never keeps a feature off for good. A value the server cannot read switches nothing off.
- Operators set the switches with the Worker secret `SPOONJOY_NATIVE_KILL_SWITCHES`; see "Native kill switches" in [`deployment.md`](deployment.md).

## Cooking now

`GET /api/v1/cooking-now` lists the recipes the signed-in cook has in progress, most recently touched first, at most 50. It takes a browser session or a bearer token with `kitchen:read`, so the web Kitchen and the native app read the same list.

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "recipes": [{
      "recipe": { "id": "recipe_1", "title": "Lemon Pasta", "coverImageUrl": null, "href": "/recipes/recipe_1", "canonicalUrl": "https://spoonjoy.app/recipes/recipe_1" },
      "activeStepId": "step_3",
      "activeStepIndex": 2,
      "stepCount": 7,
      "checkedCount": 5,
      "totalCount": 12,
      "allCheckedAt": null,
      "touchedAt": "2026-10-24T18:00:00.000Z",
      "expiresAt": "2026-10-27T18:00:00.000Z"
    }]
  }
}
```

- A card reads "Step `activeStepIndex + 1` of `stepCount`" and shows `checkedCount` of `totalCount` (checked ingredients plus checked step outputs). `activeStepId` names the step so a client can open cook mode on it even after the steps were reordered; it is null for progress saved before steps were kept by id. `activeStepIndex` and `stepCount` come from the recipe's steps as they are when the list is read, so the card names the step cook mode opens: where `activeStepId` is now, or, when the recipe no longer has that step or the progress has no step id, the saved index kept within the steps left.
- The list is written by the cook-session endpoints, never by clients: every accepted `POST /api/cook-sessions/{recipeId}/start` and `PATCH /api/cook-sessions/{recipeId}` updates the cook's row for that recipe. A recipe is listed while something is checked or its current step is past the first.
- A recipe leaves the list when the cook finishes (a write that leaves nothing checked at the first step, which is all Finish cooking sends; it comes back with the next check or step), when the cook clears progress (a write that takes the checked count from some to none; it comes back when the cook checks something or moves to another step), when the cook logs a cook of it (`POST /api/v1/recipes/{id}/spoons`, the web cook dialog or MCP; a later cook-session write lists it again), 30 minutes after everything is checked (`allCheckedAt`), 3 days after its last touch, or when the recipe is deleted. `expiresAt` is when it leaves unless it is touched again.
- Timers are not part of the list: cook sessions do not store them.

## Meal plan

A cook's meal plan holds recipes and notes on calendar days. These routes let a client keep its own copy, change it offline and send the changes later.

`timeZone` is where the cook last opened their plan on the website, and `UTC` until they have. An app on the cook's own device should take today's date from the device.

`GET /api/v1/plan?from=2026-06-01&to=2026-06-28` answers the planned meals from one day to another, both included, at most 92 days:

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "plan": { "id": "...", "kind": "cook" },
    "timeZone": "America/Los_Angeles",
    "firstDayOfWeek": 1,
    "entries": [
      {
        "id": "...",
        "version": "9f2c41d07ab35e18",
        "date": "2026-06-02",
        "mealType": "dinner",
        "position": 0,
        "kind": "recipe",
        "recipe": { "id": "...", "title": "Lemon Pasta", "coverImageUrl": "https://...", "state": "available" },
        "title": "",
        "note": "",
        "scaleFactor": 1,
        "onShoppingList": false,
        "addedBy": { "id": "...", "username": "ari" },
        "updatedAt": "2026-06-01T12:00:00.000Z"
      }
    ],
    "syncCursor": "v1..."
  }
}
```

- `date` is a day with no time zone. `mealType` is `breakfast`, `lunch`, `dinner`, `side`, `snack`, `drink` or `dessert`. A `note` entry has `recipe: null` and says what it says in `title` and `note`.
- `recipe.state` is `available`, `deleted`, or `unavailable` when its cook no longer shares it with the caller. For the last two, `title` is the one it was planned with and `coverImageUrl` is null. `recipe.id` is null once the recipe went with its cook's account.
- `syncCursor` is opaque: send it back unchanged. For a plan that never had an entry it is a plain timestamp, `1970-01-01T00:00:00.000Z`, not a `v1...` one.
- Each route takes an optional `plan` query parameter, a plan's `id`. Leave it out for the caller's own plan; another id is `not_found`.
- A household has a plan too. Add `household={householdId}` to any of these routes but the calendar link's to use it: `plan` is then `{ "id", "kind": "household", "householdId" }`. Everyone in the household reads it. A view-only member's change answers `403 not_allowed`, and a household the caller isn't in answers `404`.

**Keeping a copy.** `GET /api/v1/plan/sync?cursor=...&limit=20` answers what changed anywhere in the plan since the cursor, oldest first: `changes: [{ action: "upsert" | "delete", id, changedAt, entry }]`, `nextCursor` and `hasMore`. Start from the `syncCursor` of your first `GET /api/v1/plan`, and keep that cursor when you read more days later, so changes to the days you already have aren't missed. A recipe that is renamed, deleted, made private or given a new cover changes the entries that use it. Leaving a household can also make a recipe `unavailable`, and sync does not report that; reading the days again shows it. Cursors and `limit` follow the same rules as `GET /api/v1/shopping-list/sync`, `invalid_cursor` included.

**Adding.** `POST /api/v1/plan/entries` takes `{ clientMutationId, kind, date, mealType, position?, recipeId?, title?, note?, scaleFactor? }`. Without `position` the meal goes last. The answer is `201` with `created: true`, the entry's `id` and the whole `entry`. The id comes from the cook and the `clientMutationId`, so sending the same add again finds the same entry even after the 24 hours a recorded answer is kept (`200`, `created: false`). An entry that has been removed since isn't added back. Within those 24 hours the answer repeats the first one, entry and all, with `mutation.replayed: true`, so let the next sync say whether the entry is still there. After that it is `200` with `removed: true` and `entry: null`. A recipe that was deleted or isn't shared with the caller answers `409 recipe_unavailable`: don't send it again.

**Moving.** `PATCH /api/v1/plan/entries/{entryId}` takes `{ clientMutationId, date?, mealType?, position?, baseVersion? }`. What you leave out stays; a meal sent to another day or meal type without a `position` goes last there. `position` is its place among that meal's other entries, 0 first.

**Removing.** `DELETE /api/v1/plan/entries/{entryId}` takes `{ clientMutationId, baseVersion? }` as a JSON body, or both as query parameters. An entry that is already gone answers `removed: true`, whatever `baseVersion` says.

**When someone else changed it first.** Send the `version` you last saw as `baseVersion`. If the entry has changed since, it stays as it is and the answer is `409 edit_conflict` with the current one in `error.details.entry`; a move of a removed entry answers `409 edit_conflict` with `entry: null`. A move that is already made is done, not a conflict. Moving one meal renumbers its neighbours, which show up in sync, but `version` leaves `position` out, so that doesn't make a queued change fail. For several queued changes to one entry, use the `version` from each answer as the next `baseVersion`.

**Shopping for planned days.** `POST /api/v1/plan/shopping-list` takes `{ clientMutationId, from, to }`, at most 7 days, and adds what those meals need to the caller's shopping list. It answers `added`, how many meals went on the list, and `missing`, how many had a recipe that is gone, which stay off the list and count again the next time. Each meal remembers how much of it is already on the list, so sending the same days again, or from two devices, adds only what isn't there yet. Those entries change to `onShoppingList: true`, which sync reports. A household's plan goes on one of the household's shared lists instead: send its `listId`, with a token that also has `kitchen:write`.

**The calendar link.** A calendar app can follow the plan at a private address. `POST /api/v1/plan/calendar-feed` makes one and answers `201` with `link: { createdAt, url, webcalUrl }`; open `webcalUrl` to subscribe on the device. Anyone who has the address can read the plan. Spoonjoy keeps only a hash of it, so this is the one time it is shown, and making another turns off the one before (`replaced: true`). It takes no `clientMutationId`: if the answer gets lost, make another. `GET` answers `link: { createdAt }`, or `link: null` when there is none, and `DELETE` turns the link off.

## Tags, categories, tools and smart cookbooks

A cook sorts their own recipes with tags, categories and tools. The API calls all three organizers. A smart cookbook is a title and rules over them, and fills itself. They are private to the cook.

`GET /api/v1/organizers` answers all of it at once:

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "changed": true,
    "version": "189f2c41d07ab35e",
    "organizers": [{ "id": "org_1", "version": "41d07ab35e189f2c", "kind": "tag", "name": "Weeknight", "slug": "weeknight" }],
    "recipes": [{ "recipeId": "recipe_1", "version": "7ab35e189f2c41d0", "organizerIds": ["org_1"] }],
    "smartCookbooks": [{ "id": "smart_1", "version": "5e189f2c41d07ab3", "title": "Quick dinners", "rules": [{ "side": "with", "organizerId": "org_1" }] }]
  }
}
```

- `kind` is `tag`, `category` or `tool`. Names that differ only in case, accents or punctuation are one organizer.
- `recipes` lists the cook's recipes that carry an organizer. One that isn't there carries none.
- To list recipes by organizer, or fill a smart cookbook, match `organizerIds` on the device, which works with no network. A recipe belongs in a smart cookbook when it carries every `with` organizer and none of the `without` ones. A `with` rule on an organizer that has been deleted matches no recipe; a `without` rule on one changes nothing.

**Keeping a copy.** Send the last `version` back as `GET /api/v1/organizers?version=...`. If nothing changed the answer is only `{ "changed": false, "version" }`. Otherwise replace the copy with the new answer: whatever is missing from it is gone.

**A recipe's organizers.** `PUT /api/v1/recipes/{id}/organizers` takes `{ clientMutationId, tags?, categories?, tools?, baseVersion? }`. Each kind you send is the whole list of names: a new name makes an organizer, and one you leave off comes off the recipe but stays in the cook's list. A kind you leave out stays as it is, and `[]` clears one. The answer has the recipe's new `organizerIds` and `version`, and the `organizers` themselves, so the ids of new ones are there. For a recipe that carries none, `baseVersion` is `none`.

**Renaming, merging, deleting.** `PATCH /api/v1/organizers/{organizerId}` takes `{ clientMutationId, name, baseVersion? }`. A name another of that kind already has answers `409 name_taken` with that one's `error.details.organizerId`: merge them instead. `POST /api/v1/organizers/{organizerId}/merge` takes `{ clientMutationId, organizerIds }` and moves those organizers' recipes and smart cookbook rules onto the one in the address, then deletes them. `DELETE /api/v1/organizers/{organizerId}` takes it off every recipe; the recipes stay. Read the organizers again after a merge or a delete.

**Smart cookbooks.** `POST /api/v1/smart-cookbooks` takes `{ clientMutationId, title, rules }`. The answer is `201`, or `200` with `created: false` when the cook already has one with that title and those rules. Another one with the same title answers `409 name_taken`. `PATCH /api/v1/smart-cookbooks/{smartCookbookId}` takes `{ clientMutationId, title?, rules?, baseVersion? }`, where `rules` replaces the whole list, and `DELETE` deletes the cookbook and leaves its recipes.

**When something else changed it first.** Send the `version` you last saw as `baseVersion`. If it has changed since, it stays as it is and the answer is `409 edit_conflict` with the current one in `error.details`. A change that is already made is done, not a conflict, and deleting what is already gone answers `removed: true`. Both deletes take `clientMutationId` and `baseVersion` in a JSON body or in the address.

## Recipe layout

The four choices a cook makes under Print and layout. Each recipe they print or cook from follows them, on whichever device they use, so an app that follows them shows the recipe the way the website does.

`GET /api/v1/me/recipe-layout` answers `{ layout }`, with the defaults for a cook who never changed them:

| Choice | What it shows | Default |
| --- | --- | --- |
| `miseEnPlace` | Everything to get out, scaled and combined, above the steps | `true` |
| `stepAmounts` | Each step's own amounts | `true` |
| `notes` | The next-time notes from the cook's own cooks of the recipe | `true` |
| `largeText` | Larger text, to read from across the counter | `false` |

`PATCH /api/v1/me/recipe-layout` takes the choices to change, at least one, and answers `{ layout }` with all four as they now stand. The ones left out stay as they are.

**Changes made offline.** Send `changedSecondsAgo`, how long ago the cook made the change. For each choice Spoonjoy keeps the one the cook made last, whichever device sends first, so a late change is still a `200`, and `layout` shows what stands. Give each change its own time and only what the cook changed then. If they changed the same choice more than once, send only the last. Left out or less than 0, `changedSecondsAgo` is 0. Choices made within five seconds of each other count as made together, and the one that arrives last is kept.

**Sending again.** This write takes no `clientMutationId`. If the answer is lost, or is `temporarily_unavailable`, send the change again with `changedSecondsAgo` worked out for the new moment: a change that is already saved changes nothing, and one made more than five seconds later stays.

## Who can see a recipe

`visibility` on a recipe is one of three levels:

| Level | Who can see it |
| --- | --- |
| `public` | Anyone, signed in or not |
| `household` | Its cook and the people in their household |
| `private` | Only its cook |

Every full recipe carries it, as `GET /api/v1/recipes/{id}` and the recipe writes answer it. The summaries in lists don't. `PATCH /api/v1/recipes/{id}` with `visibility` changes it, and `POST /api/v1/recipes` with `visibility` sets it for a new recipe. Any other value, null included, is a `validation_error` on `visibility`. To anyone who can't see a recipe it answers `404 not_found`. Someone signed out may still get their cached copy of a recipe for about six minutes after it stops being public.

**New recipes.** Left out of `POST /api/v1/recipes`, `visibility` is the cook's default, which `GET /api/v1/me/new-recipe-visibility` answers as `{ visibility }`: `public` until they choose another. `PATCH` on the same address takes `{ visibility }` and answers it as saved. It takes no `clientMutationId`, since sending it again changes nothing, and the recipes the cook already has stay as they are.

## Saved recipes

What a cook saved, as their Saved page lists it: each recipe they keep in Saved or in one of their cookbooks, last saved first. It is private to the cook, and nobody is told when they keep a recipe in Saved.

`GET /api/v1/saved-recipes` answers the whole list. Each recipe is the summary `GET /api/v1/recipes` gives, plus:

- `inSaved`: true when the cook keeps it in Saved itself, false when it is here only because a cookbook has it.
- `cookbooks`: the cook's cookbooks it is in, as `[{ id, title }]`.

A recipe is left out when it is deleted, when the cook can no longer read it, or when they reported it, or blocked or reported its chef. Saving a recipe they reported or blocked this way still succeeds, but the list leaves it out.

**Keeping a copy.** Send the last `version` back as `GET /api/v1/saved-recipes?version=...`. If nothing changed the answer is only `{ "changed": false, "version" }`. Otherwise replace the copy with the new answer: whatever is missing from it is gone.

**Saving.** `PUT /api/v1/saved-recipes/{id}` keeps a recipe in Saved and `DELETE` takes it out. Both take `{ clientMutationId }`, which `DELETE` also reads from the address, and answer `{ recipeId, inSaved }`. Saving what is already saved, or taking out what isn't there, succeeds. A recipe taken out of Saved stays in the cookbooks it is in; to change those, use the cookbook endpoints. Saving a recipe that is gone or that the cook can't read answers `not_found`.

## Households

A household is people who cook together and share shopping lists. `GET /api/v1/households` answers every household the cook is in at once, by the rules the website uses:

```json
{
  "ok": true,
  "requestId": "req_...",
  "data": {
    "changed": true,
    "version": "2c41d07ab35e189f",
    "households": [{
      "id": "household_1",
      "version": "d07ab35e189f2c41",
      "name": "Home",
      "myRole": "owner",
      "members": [{ "userId": "chef_1", "version": "b35e189f2c41d07a", "username": "jules", "photoUrl": null, "role": "owner" }],
      "invites": [{ "id": "invite_1", "role": "member", "email": null, "expiresAt": "2027-01-09T12:00:00.000Z" }],
      "lists": [{ "id": "list_1", "version": "9f2c41d07ab35e18", "name": "Groceries", "canDelete": true, "items": [{ "id": "item_1", "text": "2 lemons", "checked": false, "addedBy": "jules" }] }]
    }]
  }
}
```

- An `owner` does everything. A `member` changes the shared lists. A `viewer` only reads. A write the caller's role doesn't allow answers `403 not_allowed` with the reason to show them.
- `invites` holds the ones that still work, for an owner; it is empty for everyone else.
- A household the caller isn't in answers `404`, whether or not it exists.

**Keeping a copy.** Send the last `version` back as `GET /api/v1/households?version=...`. If nothing changed the answer is only `{ "changed": false, "version" }`. Otherwise replace the copy with the new answer: a household, person, list or item missing from it is gone.

**Changing things.** Each write takes a `clientMutationId` and answers with the `household` as it is now, so the app can replace its copy of that household. `household` is `null` when the caller is no longer in it, so the app drops its copy. Sending a write again doesn't make a second household, list or item, and it also answers with the household as it is by then. Saved answers last 24 hours: a resend after that still finds what the first one made, but makes it again if it was removed in the meantime. Removing what is already gone answers `removed: true`. The deletes take their fields in a JSON body or in the address.

| Request | Takes | Does |
| --- | --- | --- |
| `POST /api/v1/households` | `name` | Starts a household with the caller as its owner |
| `PATCH /api/v1/households/{householdId}` | `name`, `baseVersion?` | Renames it |
| `PATCH .../members/{userId}` | `role`, `baseVersion?` | Changes someone's role |
| `DELETE .../members/{userId}` | | Takes someone out. With the caller's own id, leaves, and `household` is `null`. The last owner can't leave while others are in it |
| `POST .../invites` | `role?` (`member` or `viewer`), `email?` | Makes a link that lets one person in, for 14 days. With `email`, only the account with that address |
| `DELETE .../invites/{inviteId}` | | Turns the link off |
| `POST /api/v1/household-invites/preview` | `inviteUrl`, and no `clientMutationId` | Says what a link joins and changes nothing ("Looking at an invite", below) |
| `POST /api/v1/household-invites/accept` | `inviteUrl` | Joins with a link; `joined` is `false` when the caller was in it already |
| `POST .../lists` | `name` | Makes a shared list; its id is `listId` |
| `DELETE .../lists/{listId}` | `baseVersion?` | Deletes the list and its items |
| `POST .../lists/{listId}/items` | `text` | Adds an item; its id is `itemId` |
| `PATCH .../lists/{listId}/items/{itemId}` | `checked` | Checks it on or off |
| `DELETE .../lists/{listId}/items/{itemId}` | | Takes it off the list |

**An invite for one person.** Send `email` and the link works only for the account with that address; `invite.email` in the answer is the address it was made for, or `null` for a link anyone holding it can use. Spoonjoy doesn't mail the link: the person who asked for it sends it. An `email` that is empty, `null` or isn't an address is refused; leave it out for a link without one.

**An invite's link is shown once.** `invite.url` is only in the first answer, and Spoonjoy doesn't store it. If that answer was lost, a resend has `url: null`: turn that invite off and make another with a new `clientMutationId`.

**Looking at an invite.** `POST /api/v1/household-invites/preview` answers what a link joins without using it. It is a `POST` so that the link, which lets anyone in, stays out of addresses and logs.

```json
{ "invite": { "status": "usable", "householdName": "Home", "role": "member", "householdId": null } }
```

- `status` is `usable`, `expired`, `used` or `revoked` (an owner turned it off).
- `role` is what the invite lets someone join as: `member` or `viewer`.
- `householdId` is set only when the caller is in the household already, whatever the `status`: open that household instead of offering to join.
- `householdName` and `role` are `null` when the invite can't be used, unless the caller is in the household.
- A link that matches no invite answers `400 validation_error`.
- `forDifferentAddress` is `true` when a `usable` invite was made for an address that isn't the caller's, and left out otherwise. The invite works for that address's account but not for the caller: say so instead of offering to join. The answer never gives the address. Someone already in the household gets `householdId` instead.

**The meal plan.** The routes under Meal plan work on the household's plan when their address has `household={householdId}`.

**When someone else changed it first.** Send the `version` you last saw of the household, person or list as `baseVersion`. If it has changed since, it stays as it is and the answer is `409 edit_conflict` with the household in `error.details`. A list's version changes with its items, so a delete can't take away something added since. Checking an item sets it to the value sent, so it needs no version.

## Download everything

`GET /api/v1/me/export` answers one JSON document with what the cook put into Spoonjoy: `account`, `recipes`, `cookbooks`, `organizers` (every tag, category and tool), `smartCookbooks` with their rules, `savedRecipes`, `mealPlan` (their own, or `null` when they have none), `shoppingList` and `cooks`. It is the same file as Download my data in account settings.

Another cook's recipe that has since gone private or been deleted is left out of `cookbooks` and `savedRecipes`. In `mealPlan` and `cooks` a private one's title reads "A private recipe", and the cook's own notes stay. A rule whose tag, category or tool was deleted has `kind` and `name` set to `null`. A household's lists and plan are not in the file.

## Reports and blocks

Chefs report objectionable content to Spoonjoy's moderators and block chefs. Both hide content from the caller at once: every public read the caller makes (search, recipe and cookbook lists and pages, cook logs, profiles and chef lists) leaves out what they reported and everything by a chef they blocked or reported, and a hidden recipe, cookbook or profile answers `not_found`. A blocked chef's forks, saves and cooks no longer notify the blocker.

`POST /api/v1/reports` takes `{ "targetType": "recipe" | "cookbook" | "spoon" | "chef", "targetId": "...", "reason": "spam" | "offensive" | "harassment" | "copyright" | "other", "details"?: "at most 1000 characters" }` and answers `201` with `data.report: { id, status }` (status `open`). Reporting the same target again while that report is open answers `200` with the same report. An unknown or deleted target is `not_found`; your own content is a `validation_error`. Moderators review every report within 24 hours.

`GET /api/v1/blocks` answers `data.blocks: [{ chef: { id, username, photoUrl }, createdAt }]`, newest first. `POST /api/v1/blocks` takes `{ "chefId": "..." }` and answers `data.block` in the same shape; blocking again is fine, blocking yourself is a `validation_error` and an unknown chef is `not_found`. `DELETE /api/v1/blocks/{chefId}` answers `data: { unblocked: true }`, whether or not the chef was blocked.

## Sync And Mutations

### Bootstrap the native offline cache

`GET /api/v1/me/sync?cursor=...&limit=20` is the first-party native Apple bootstrap feed. It returns account freshness metadata plus cursor-ordered entries for the signed-in chef's profile, owned recipes, owned cookbooks, and shopping-list items. Entries are typed by `kind`, use `action: "upsert"` or `action: "delete"`, and deletion entries include tombstones so the native offline cache can remove stale private rows. Store `data.nextCursor` only after applying every entry in that page inside the account/environment/schema cache boundary.

`GET /api/v1/shopping-list/sync?cursor=...&limit=20` returns owner-scoped shopping-list changes after the supplied cursor. New clients should treat cursors as opaque strings and pass back the returned `nextCursor` unchanged; old ISO timestamp cursors are still accepted as a bootstrap convenience. Sync responses include active rows and tombstone records so offline or tiny-device clients can remove locally cached items after server-side deletion.

Store the returned `nextCursor` for a page only after applying every item in that response durably. Use `limit` from 1 to 50 for small payloads; `hasMore: true` means continue immediately with that checkpoint to drain the backlog. It is okay for crash-prone clients to checkpoint after each fully applied page, as long as local apply is idempotent and no cursor is persisted before all rows in that page are durable. Poll conservatively because webhooks, REST Hooks, SSE, and event subscriptions are not in v1 yet.

Idempotent owner mutations use `clientMutationId`. This applies to profile display-field updates, profile photo upload/remove, notification preference updates, APNs device registration/revocation after a system token exists, recipe create/update/delete/fork/import, recipe step and ingredient edits, cookbook writes, shopping-list writes, meal plan writes, organizer and smart cookbook writes, writes to Saved, household writes, recipe spoon writes, and recipe-cover writes. The idempotency key is scoped to the chef, retained for 24 hours (90 days for a change that makes something, below), and bound to method, path, and a canonicalized parsed JSON body; multipart profile-photo and recipe-image uploads are bound to the mutation id plus uploaded file digest, size, type, and field values. Persist the same request values for each mutation id before sending it; whitespace and object key order are ignored, while changed method, path, or body values return a conflict. A write retried after an OAuth access-token refresh still replays instead of duplicating because both credentials resolve to the same chef. Reusing the same mutation id with the same completed request body returns the recorded response with `mutation.replayed: true`; a concurrent retry can return `409 idempotency_in_progress` with `Retry-After: 2` and `error.details.retryAfterSeconds`. Wait at least that long, then retry the same request. Reusing a mutation id with a different method, path, or body returns `409 idempotency_conflict`.

**How long a change can wait.** A change that makes something can be sent again for 90 days after it was first sent, with the same `clientMutationId` and body, and is made once. That covers creating, importing or forking a recipe, adding a step or an ingredient, logging a cook, uploading, creating, generating or regenerating a cover, creating a cookbook, adding a shopping-list item, and adding a recipe's ingredients to the shopping list. An offline queue can rely on it: send whatever is less than 90 days old, and ask the person before sending anything older. For these the server keeps ids rather than a copy of the answer, so a replay has the first answer's status and ids and shows each thing as it is now. Something deleted since, or a recipe no longer shared with the caller, is `null` with its id beside it (`recipeId`, `cookbookId`, `stepId`, `ingredientId`, `spoonId` or `itemId`), and it isn't made again. The exception is a change whose first answer was lost inside Spoonjoy too, before it could be recorded. A step or ingredient deleted since is then added back. A cover, or a recipe's ingredients added to the list, can be refused (`404 not_found` or `400 validation_error`) when what it came from is gone, archived or no longer shared with the caller. A replayed fork's `fork` is `null` when either recipe is gone. An import that made nothing (a dry run, or a missing provider) is kept for 24 hours. An import whose connection was lost answers `409 idempotency_in_progress` while it may still be running, at most 10 minutes from when it started. Sent again after that, it answers with the recipe it made, or runs again. Every other write is kept for 24 hours too. Sending an edit, a deletion or a setting again after that makes no second one, but it can undo a change made since. Meal plan and household writes have their own rules, given with them above.

Any operation can return `503 temporarily_unavailable` with `Retry-After: 1` and `error.details.retryAfterSeconds` when Spoonjoy's database stops answering for a moment and the server's own retries run out. Wait at least `Retry-After` seconds, then send the same request again; for a write, keep the same `clientMutationId` and body. Changing the mutation id on retry can apply the write twice. The legacy tools API (`/api/*`) returns the same status, header and `error.code`, and MCP tool calls return a JSON-RPC error `-32002` whose `data` is `{ "code": "temporarily_unavailable", "status": 503, "retryable": true, "retryAfterSeconds": 1 }`, with a `Retry-After` header on the HTTP 200 response. The tools API and MCP have no mutation id, so they answer this only when a second call cannot apply a write twice: the tool reads only or is idempotent, or Spoonjoy's own retries showed the write did not apply. Otherwise the call fails as an internal error, and you should read the current state before calling it again.

Mutation responses return the changed item or changed items plus mutation metadata, not the entire shopping list. Fetch `/api/v1/me/sync`, `/api/v1/shopping-list`, or `/api/v1/shopping-list/sync` when you need current private read state.

Retry network timeouts, `429`, and `5xx` responses with the same mutation id. Refresh or reconnect on `401`. Do not retry validation, scope, or idempotency-conflict errors unchanged.

Recipe and cookbook list endpoints are public catalog search endpoints today. They accept `limit`, `cursor`, and `query`/`q`; when both query aliases are supplied, `query` wins. Responses include `cursor`, `nextCursor`, and `hasMore`, plus `coverImageUrl` on recipe summaries and `coverImageUrls` on cookbook summaries. They do not provide private owner export or public deletion tombstones. Use first-party `/api/v1/me/sync` for native owner data, including owned recipe/cookbook delete tombstones.

Public chef profiles mirror the web profile pages. `GET /api/v1/users/{identifier}` takes a username or a user id and returns the chef's profile, up to 24 recipes (`recipesNextCursor` is passed back as `after` for the next 24), cookbooks with up to four recipe previews each, the 10 most recent cooks, and the fellow chef and kitchen visitor counts. `isOwner` is true when the request's credentials belong to that chef. `GET /api/v1/users/{identifier}/fellow-chefs` lists the chefs whose recipes this chef has cooked, forked, or saved, and `GET /api/v1/users/{identifier}/kitchen-visitors` lists the chefs who have done that to this chef's recipes. Both take `page` (from 1) and `limit` (1 to 100, default 50) and return `nextCursor` as the next page number, or null on the last page. An unknown chef returns `not_found`.

Cookbook write endpoints are owner-scoped native and automation surfaces. `POST /api/v1/cookbooks` creates an owned cookbook from `title`. `PATCH /api/v1/cookbooks/{id}` renames an owned cookbook. `DELETE /api/v1/cookbooks/{id}` deletes only the cookbook and its recipe links, never the recipes themselves. `POST /api/v1/cookbooks/{id}/recipes/{recipeId}` adds an active recipe to an owned cookbook and returns `added: false` as a successful no-op when the recipe is already present. `DELETE /api/v1/cookbooks/{id}/recipes/{recipeId}` removes the link and returns `removed: false` when the link is already absent. Delete endpoints accept `clientMutationId` in the JSON body, query string, or `X-Client-Mutation-Id` header.

`GET /api/v1/search` is the native/global search endpoint. It accepts `query` or `q`, `scope` (`all`, `recipes`, `cookbooks`, `chefs`, or `shopping-list`), and `limit` from 1 to 50. Anonymous callers receive public recipe, cookbook, and chef result rows. Authenticated callers with `shopping_list:read` can also receive owner-scoped shopping-list item rows; explicit `scope=shopping-list` requires authentication and that scope. Results return mixed rows with `type`, `id`, owner fields, display text, `href`, `canonicalUrl`, optional `imageUrl`, score, and type-specific `metadata`.

Public catalog cursors page by `createdAt` plus `id` for deterministic catalog walks. They are not repeatable snapshot guarantees, not `updatedAt` incremental feeds, and do not include deletion tombstones. New public records can appear during a long crawl. Restart a full crawl when you need to catch public recipe/cookbook edits or removals. Anonymous public recipe/cookbook responses expose `Cache-Control: public, max-age=60, stale-while-revalidate=300`; authenticated public reads are validated and returned with private/no-store cache headers. API v1 does not provide `ETag`, `Last-Modified`, or conditional request support yet.

Recipe write endpoints are owner-scoped native and automation surfaces. `POST /api/v1/recipes` creates an owned recipe from title, optional description, servings, `visibility` (see Who can see a recipe above), and steps. Each step may carry `outputStepNums`, the step numbers of earlier steps in the same request whose output it uses (step numbers are 1-based positions in `steps`); they follow the step endpoints' rules, so each must be a positive integer lower than the step's own number, and an invalid reference fails the whole request with a `validation_error` on `steps.{index}.outputStepNums`. The recipe, its steps, ingredients and output uses are written together. `PATCH /api/v1/recipes/{id}` updates an owned recipe's title, description, servings and `visibility`. To avoid overwriting someone else's edit, send `expectedUpdatedAt`, the recipe's `updatedAt` as you last read it: if the recipe has changed since, nothing is updated and the answer is `409 edit_conflict` with `error.details.currentUpdatedAt` and the current recipe in `error.details.recipe`; merge, then retry with a new `clientMutationId` and the new `updatedAt`. Without `expectedUpdatedAt` the update applies whatever changed in between, as before. `DELETE /api/v1/recipes/{id}` soft-deletes an owned recipe and accepts `clientMutationId` in the JSON body, query string, or `X-Client-Mutation-Id` header. `POST /api/v1/recipes/{id}/fork` forks an active public source recipe into the authenticated chef's kitchen, copies the source graph, and returns fork metadata plus the new recipe detail.

Recipe step endpoints expose the granular editor operations the native app needs without inventing a separate recipe model. `POST /api/v1/recipes/{id}/steps` appends or inserts a step with ingredients and output dependencies. `PATCH /api/v1/recipes/{id}/steps/{stepId}` updates step title, description, duration, and output dependencies. `DELETE /api/v1/recipes/{id}/steps/{stepId}` removes a step only when doing so preserves valid dependency graph rules. `POST /api/v1/recipes/{id}/steps/reorder` moves one step to a new step number. `POST /api/v1/recipes/{id}/steps/{stepId}/ingredients` and `DELETE /api/v1/recipes/{id}/steps/{stepId}/ingredients/{ingredientId}` edit step ingredients. `PUT /api/v1/recipes/{id}/step-output-uses` replaces one step's output-use links. All require `kitchen:write` and `clientMutationId`.

Recipe import is an authenticated native app and automation surface. `POST /api/v1/recipes/import` requires `kitchen:write`, accepts a `clientMutationId`, and can import from a recipe URL, video URL, plain recipe text, or JSON-LD object. Native capture metadata is optional and currently records where a text import came from, such as camera OCR or photo-library OCR. Import responses include the created or existing recipe detail, `importCode`, `confidence`, normalized `source`, `coverPending`, optional `existingRecipeId`, and idempotency metadata. When the import provider is not configured, the endpoint returns `ok: true` with `data.recipe: null`, `importCode: "provider_secret_required"`, and a `blockers` entry so native clients can show a durable setup blocker instead of retrying in the background.

Recipe import is idempotent with `clientMutationId`. Persist and retry the exact same parsed JSON body for network timeouts, `429`, `502 upstream_error`, `503 temporarily_unavailable`, `504 upstream_timeout`, other `5xx`, and `idempotency_in_progress`. The import source is part of the conflict contract; changing source text, URL, JSON-LD, capture metadata, or `dryRun` while reusing the same mutation id returns `409 idempotency_conflict`.

Recipe ingredient quantities, units, servings, temperatures, and timers are original author data in API v1. Units are free-form display strings, not a canonical conversion model. API v1 does not expose a `/api/v1/units` registry, density tables, structured yields, locale-aware unit names, or volume-to-mass conversion rules; clients that convert measurements must treat unsupported ingredients or units as non-convertible and preserve the original text.

Recipe spoon endpoints expose first-class cook-event history for native clients. `GET /api/v1/recipes/{id}/spoons` is a public, auth-optional recipe read: anonymous callers can read recent non-deleted spoons, and authenticated callers must have `recipes:read` or `public:read`. Responses page by opaque `cursor` plus `limit`, ordered by `cookedAt` descending and `id` descending, and include native-friendly spoon fields: `id`, `chefId`, `recipeId`, `cookedAt`, `photoUrl`, `note`, `nextTime`, `deletedAt`, `createdAt`, `updatedAt`, and `chef`.

Recipe spoon mutations require `kitchen:write` and are idempotent with `clientMutationId`. `POST /api/v1/recipes/{id}/spoons` creates a cook event from `note`, `nextTime`, `cookedAt`, `photoUrl`, and `useAsRecipeCover`; it reuses Spoonjoy's web spoon creation rules and can create or activate a recipe cover from a spoon photo when the existing cover-decision logic allows it. `PATCH /api/v1/recipes/{id}/spoons/{spoonId}` updates owned spoon fields through the same owner-only domain service as the web product. `DELETE /api/v1/recipes/{id}/spoons/{spoonId}` soft-deletes an owned spoon and accepts the mutation id in the JSON body, query string, or `X-Client-Mutation-Id` header. Path recipe ids are validated so a spoon cannot be mutated through a different recipe URL.

`POST /api/v1/recipes/{id}/image` is the minimal-click first-photo path for recipe management clients. It accepts `multipart/form-data` with required `clientMutationId` and `photo`, defaults `activateWhenReady=true` and `generateEditorial=true`, and can also set optional `promptAddition` plus `postAsSpoon=true` with optional `note`, `nextTime`, and `cookedAt` fields. When `postAsSpoon` is true, Spoonjoy preserves the original upload on the created Spoon while the cover candidate can be editorialized for the recipe cover. The response returns the optional `spoon`, `activeCover`, `previousActiveCover`, `createdCover`, `generationStatus`, and replay metadata.

Recipe cover management endpoints are owner-scoped native app surface, not public catalog writes. They require the authenticated chef to own the recipe and to have `kitchen:write`. `GET /api/v1/recipes/{id}/covers` returns cover candidates, the current `activeCover`, spoon photo sources in `spoonImages`, and offset pagination. Pass `includeArchived=true` only for management UIs that need archived candidates.

Recipe-cover mutations are idempotent with `clientMutationId` and return `activeCover`, `previousActiveCover`, optional `createdCover` or `archivedCover`, optional `generationStatus`, warnings, and replay metadata. `POST /api/v1/recipes/{id}/covers` creates a cover candidate from a Spoonjoy uploaded image URL and can activate the original immediately while editorialization runs; pass optional `promptAddition` to steer that initial editorialization. `POST /api/v1/recipes/{id}/covers/generate` creates an AI placeholder cover candidate and accepts optional `promptAddition` plus `activateWhenReady`. `PATCH /api/v1/recipes/{id}/covers` sets an explicit no-cover state and requires `confirmNoCover: true`. `PATCH /api/v1/recipes/{id}/covers/{coverId}` activates an existing candidate variant. `DELETE /api/v1/recipes/{id}/covers/{coverId}` archives a candidate and can either promote a replacement variant or confirm that the recipe should have no active cover. `POST /api/v1/recipes/{id}/covers/regenerate` schedules a new editorial image for an existing candidate and accepts optional `promptAddition` plus `activateWhenReady`. When the candidate already has an editorial image, the new image goes into a new candidate whose `parentCoverId` is the regenerated cover, returned as `createdCover`, and the regenerated cover keeps its images; otherwise the candidate itself is regenerated and returned as `createdCover`. Poll `createdCover.id` for the result. `POST /api/v1/recipes/{id}/covers/from-spoon/{spoonId}` creates a candidate from one of the recipe's spoon photos and can request editorial generation.

The full OpenAPI document, SDK profile, and playground include cookbook write and recipe-cover operations. The no-code connector profile includes cookbook JSON actions but omits recipe-cover operations because owner-scoped visual management does not import cleanly into connector action builders.

```bash
curl -fsS -X POST 'https://spoonjoy.app/api/v1/shopping-list/items' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"device-uuid-1","name":"Eggs","quantity":12,"unit":"Each"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/shopping-list/add-from-recipe' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"recipe-add:recipe_1:1","recipeId":"recipe_1","scaleFactor":1}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/shopping-list/clear-completed' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"clear-completed:2026-06-01"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/cookbooks' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cookbook:create:weeknight","title":"Weeknight Favorites"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/cookbooks/cookbook_1/recipes/recipe_1' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cookbook:add:recipe_1"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/shopping-list/clear-all' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"clear-all:2026-06-01"}'

curl -fsS 'https://spoonjoy.app/api/v1/recipes/recipe_1/spoons?limit=20'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/import' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"import:camera:2026-06-01T12:00:00Z","source":{"type":"text","text":"Grandma pasta\nServes 4\nIngredients:\n1 lb spaghetti\nInstructions:\nBoil pasta and toss with sauce.","capture":{"source":"camera","assetIdentifier":"local-capture-1"}}}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/spoons' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"spoon-create:recipe_1:2026-06-01","photoUrl":"/photos/spoons/chef_1/uploads/cover-raw.jpg","note":"Added more lemon","useAsRecipeCover":true}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/image' \
  -H 'Authorization: Bearer sj_...' \
  -F 'clientMutationId=recipe-image:recipe_1:2026-06-01' \
  -F 'photo=@./dinner.jpg;type=image/jpeg' \
  -F 'activateWhenReady=true' \
  -F 'postAsSpoon=true' \
  -F 'note=Added more lemon' \
  -F 'generateEditorial=true'

curl -fsS -X PATCH 'https://spoonjoy.app/api/v1/recipes/recipe_1/spoons/spoon_1' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"spoon-update:spoon_1:1","nextTime":"Less salt"}'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/recipes/recipe_1/spoons/spoon_1?clientMutationId=spoon-delete%3Aspoon_1%3A1' \
  -H 'Authorization: Bearer sj_...'

curl -fsS 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers' \
  -H 'Authorization: Bearer sj_...'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-create:recipe_1","imageUrl":"https://spoonjoy.app/photos/uploads/cover-raw.jpg","activate":true,"generateEditorial":true,"promptAddition":"brighter herbs and tighter crop"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers/generate' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-generate:recipe_1","promptAddition":"brighter herbs and tighter crop","activateWhenReady":true}'

curl -fsS -X PATCH 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers/cover_1' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-active:recipe_1:cover_1:stylized","variant":"stylized"}'

curl -fsS -X PATCH 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-none:recipe_1","confirmNoCover":true}'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers/cover_1' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-archive:recipe_1:cover_1","replacementCoverId":"cover_2","replacementVariant":"image"}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers/regenerate' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-regenerate:recipe_1:cover_1","coverId":"cover_1","promptAddition":"keep the plating but brighten the background","activateWhenReady":true}'

curl -fsS -X POST 'https://spoonjoy.app/api/v1/recipes/recipe_1/covers/from-spoon/spoon_1' \
  -H 'Authorization: Bearer sj_...' \
  -H 'Content-Type: application/json' \
  -d '{"clientMutationId":"cover-from-spoon:recipe_1:spoon_1","activate":true,"generateEditorial":true}'
```

## External Client Guide

These starting points fit different client shapes without changing the underlying API:

- Tiny-device clients: use cursor sync, compact responses, and idempotent writes so a device can recover from interrupted network calls.
- Mobile apps: read the public Chef graph before sign-in, then request least-privilege shopping-list scopes or `kitchen:write` for recipe-cover management after the chef connects their account.
- CLI/script clients: use bearer credentials, curl, and the OpenAPI contract only when the script cannot share a Spoonjoy session.
- Browser clients: use same-origin Session only inside spoonjoy.app; extensions and third-party browser apps use OAuth/PKCE.
- Agent clients: use MCP with a bearer token, or delegated connection endpoints when a chef needs to approve an external runtime.
- Enterprise clients: API v1 is individual delegated access today; there are no tenant, admin, employee, or org-export APIs yet.

### Read the public Chef graph

Public recipe and cookbook reads work without credentials. Add bearer auth later only when a client needs private state. Anonymous public recipe and cookbook responses may be cached for 60 seconds and return `Cache-Control: public, max-age=60, stale-while-revalidate=300`. Store and follow `nextCursor` for catalog pagination.

```bash
curl 'https://spoonjoy.app/api/v1/recipes?query=pasta&limit=20'
curl 'https://spoonjoy.app/api/v1/cookbooks?limit=20'
curl 'https://spoonjoy.app/api/v1/recipes?cursor=v1.cursor_from_nextCursor&limit=20'
```

Public payloads include `href`, absolute `canonicalUrl`, `coverImageUrl` or `coverImageUrls`, and an `attribution` object. Use `attribution.creditText` with a link to `attribution.canonicalUrl` when displaying Spoonjoy content outside Spoonjoy.

### Public data rights and attribution

Public API data is public-by-default Spoonjoy chef content, not anonymous stock data. In API v1, public recipe and cookbook endpoints intentionally expose non-deleted public recipe/cookbook pages without requiring credentials. That means lightweight embeds, public catalog search, crawl-based internal analytics, and personal or operational uses are supported when they preserve attribution and respect removal. It does not grant permission to commercially republish complete recipes or datasets, copy or redistribute Spoonjoy/source-site photos as your own assets, bypass later removals, or ignore Spoonjoy terms and source-owner rights. See `https://spoonjoy.app/terms`.

Display only the fields returned by API v1, preserve `attribution.creditText`, and link it to `attribution.canonicalUrl` when you show a recipe or cookbook outside Spoonjoy. If `attribution.sourceUrl` or `attribution.sourceRecipe` is present, treat it as user-provided provenance: validate `sourceUrl` as `http` or `https` before linking, do not assume Spoonjoy has verified the external page, and handle `sourceRecipe.deleted: true` as unavailable source content.

Use `coverImageUrl` and `coverImageUrls` only for transient display in contexts where you can honor removals. API v1 does not provide image alt text, image ownership metadata, or a license to copy, store, transform, or redistribute photos outside Spoonjoy; write your own alt text if your embed needs it.

Never put authenticated shopping-list, bearer-token, OAuth, or MCP responses in public caches. Public recipe/cookbook responses can become unavailable if a chef removes them; hide or remove mirrored content when a later fetch returns `404 not_found`. Public catalog endpoints do not emit recipe/cookbook deletion tombstones in v1, so restart full crawls periodically when you need to catch edits or removals. Crawl politely: follow cursors, avoid aggressive parallelism, respect `Retry-After`, and account for the 60-second public cache window.

### Use your Spoonjoy session

Sign into Spoonjoy, open the playground, and leave auth on Session. There is no token to mint or paste for playground calls; the browser sends your normal Spoonjoy session cookie, and private endpoints treat that as the authenticated chef.

```text
https://spoonjoy.app/api/playground
```

### Use bearer only outside the session

Bearer mode is for clients that cannot use the logged-in Spoonjoy browser session. The generated `POST /api/v1/tokens` operation is available in the playground because it is part of API v1, not because private playground calls need a separate token.

```json
{
  "name": "External client",
  "scopes": ["recipes:read", "cookbooks:read", "shopping_list:read", "shopping_list:write"]
}
```

### Native mobile OAuth

iOS production apps should register an HTTPS universal-link redirect URI such as Spoonjoy Apple's `https://spoonjoy.app/oauth/callback`, enable Associated Domains for that host, and run the browser step with `ASWebAuthenticationSession` or AppAuth. Android apps should register the same HTTPS shape, add an intent filter for the exact callback path, publish Digital Asset Links (`assetlinks.json`) for the package name plus SHA-256 signing cert, and run the browser step with Chrome Custom Tabs or AppAuth. Local development can use `http://localhost` or `http://127.0.0.1` loopback; custom schemes are rejected.

```json
{
  "client_name": "Spoonjoy Apple",
  "redirect_uris": ["https://spoonjoy.app/oauth/callback"],
  "token_endpoint_auth_method": "none"
}
```

Generate a PKCE verifier in the app, store it only until the code exchange succeeds, and store `access_token` plus `refresh_token` in Keychain on iOS or Android Keystore-backed storage on Android. Refresh tokens rotate; replace the stored refresh token atomically after every successful refresh. If two requests hit `401` concurrently, run a single-flight refresh and have the other requests wait. Treat `invalid_grant` on refresh as a reconnect-required signal. When the chef ended the session on purpose (sign out everywhere, a password change, or a disconnect in Account settings or from the app), the refusal also carries `"reason": "revoked_by_user"`, for example `{"error":"invalid_grant","error_description":"Session revoked","reason":"revoked_by_user"}`; sign out quietly instead of showing an error. A code exchange that sign out everywhere or a password change interrupts is refused the same way; start the sign-in again. Other refusals (expired, unknown, already rotated, wrong client or a reuse-detected compromise) carry no `reason`.

```text
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&client_id=cm_client_id_from_register&redirect_uri=https%3A%2F%2Fspoonjoy.app%2Foauth%2Fcallback&code=oac_...&code_verifier=pkce_verifier_...

POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&client_id=cm_client_id_from_register&refresh_token=ort_...

POST /oauth/revoke
token=ort_...&client_id=cm_client_id_from_register&token_type_hint=refresh_token
```

### Native Apple app quickstart

Spoonjoy Apple native dogfood quickstart: use the first-party native auth APIs, not an OAuth web bounce. Local dogfood drives `POST /api/v1/auth/password/native`; production-shaped Sign in with Apple drives `POST /api/v1/auth/apple/native`. Both return Spoonjoy app tokens for the signed-in chef without setting a session cookie or publishing broad browser CORS.

When Apple's identity token carries no email that Apple marks verified (an `email` in the request body is ignored) and the Apple ID is linked to no Spoonjoy account, `POST /api/v1/auth/apple/native` answers `400 validation_error` with `providerCode: "apple_email_unavailable"`, `pendingAppleLinkToken` and `pendingAppleLinkExpiresAt`. Keep the token in memory and send it with the chef's next sign-in on that device: as `pendingAppleLinkToken` in `POST /api/v1/auth/password/native`, or as the form field `pending_apple_link_token` in the `authorization_code` exchange at `POST /oauth/token` after a Google, GitHub or passkey sign-in in the web authentication session (honored only for Spoonjoy's own app client). That sign-in's response reports `appleLink` (`apple_link` from `/oauth/token`); `linked` means Apple signs that account in from then on. The token works once, for thirty minutes, and never moves an Apple ID already linked to another account. On the web, the same pending link rides in an HttpOnly cookie and the next sign-in in that browser connects it.

For unsigned local Apple dogfood, run the first-party verifier API with `pnpm native:dogfood:api` against a disposable SQLite database and set `SPOONJOY_FORCE_SQLITE_LOCAL_DB=1`. The Apple repo verifier passes `SPOONJOY_WEB_REPO` or `--web-repo`, clones the prepared local test DB, seeds a disposable username/password account, proves bad credentials return `401`, then drives the Swift native password client through the real `/api/v1/auth/password/native` and `/api/v1/me/sync` dispatcher path. This harness calls the same `/api/v1` dispatcher and native auth/sync helpers as production, but avoids the React Router/Cloudflare local dev runtime path where DB-backed Prisma requests can hang before the native app receives a response.

Enable the Associated Domains entitlement `applinks:spoonjoy.app` so `spoonjoy.app` recipe, cookbook, search, and account links open in the app and route to the correct native surface. Also list `webcredentials:spoonjoy.app`: `ASWebAuthenticationSession` returns the `https://spoonjoy.app/oauth/callback` redirect to the app only through that service, and the site's apple-app-site-association lists every app under `webcredentials` for it. The custom `spoonjoy://` URL scheme is for app navigation/deep links only. Native clients persist access_token and refresh_token in Keychain, never persist the password, replace the stored refresh token atomically every time refresh succeeds, use single-flight refresh so concurrent `401` responses do not replay an old refresh token, and decode Spoonjoy REST envelopes before mutating cache state.

```swift
struct NativeTokenSet: Decodable {
  let accessToken: String
  let refreshToken: String
  let expiresIn: Int
  let tokenType: String
}

struct NativeSignInEnvelope: Decodable {
  struct DataBody: Decodable {
    let action: String
    let userId: String
    let tokens: NativeTokenSet
  }
  let ok: Bool
  let requestId: String
  let data: DataBody
}

func signIn(emailOrUsername: String, password: String) async throws -> NativeTokenSet {
  var request = URLRequest(url: URL(string: "https://spoonjoy.app/api/v1/auth/password/native")!)
  request.httpMethod = "POST"
  request.setValue("application/json", forHTTPHeaderField: "Content-Type")
  request.httpBody = try JSONEncoder().encode([
    "emailOrUsername": emailOrUsername,
    "password": password,
  ])
  let (data, _) = try await URLSession.shared.data(for: request)
  return try JSONDecoder().decode(NativeSignInEnvelope.self, from: data).data.tokens
}

struct NativeSyncEnvelope: Decodable {
  struct Entry: Decodable {
    let action: String
    let kind: String
    let resourceId: String
    let updatedAt: String
  }
  struct DataBody: Decodable {
    let entries: [Entry]
    let nextCursor: String?
    let hasMore: Bool
  }
  let ok: Bool
  let requestId: String
  let data: DataBody
}

func syncNativeAccount(accessToken: String, cursor: String?) async throws -> String? {
  var components = URLComponents(string: "https://spoonjoy.app/api/v1/me/sync")!
  components.queryItems = [URLQueryItem(name: "limit", value: "50")]
  if let cursor { components.queryItems?.append(URLQueryItem(name: "cursor", value: cursor)) }
  var request = URLRequest(url: components.url!)
  request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
  let (data, _) = try await URLSession.shared.data(for: request)
  // Decode Spoonjoy REST envelopes before mutating cache state.
  let page = try JSONDecoder().decode(NativeSyncEnvelope.self, from: data)
  applyProfileRecipesCookbooksShoppingItemsAndTombstones(page.data.entries)
  return page.data.hasMore ? try await syncNativeAccount(accessToken: accessToken, cursor: page.data.nextCursor) : page.data.nextCursor
}
```

### Profile photo upload/remove

Native settings dogfoods `POST /api/v1/me/photo` and `DELETE /api/v1/me/photo` with `account:write`. Uploads are `multipart/form-data`. Do not set the Content-Type header manually for multipart uploads because the client runtime must add the generated boundary. Queue profile photo upload/remove only after local media staging has succeeded, and keep the staged media until the direct request or queued drain has proven completion.

```bash
curl -fsS -X POST 'https://spoonjoy.app/api/v1/me/photo' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -F 'clientMutationId=profile-photo:local-media-123' \
  -F 'photo=@profile.jpg;type=image/jpeg'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/me/photo' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'X-Client-Mutation-Id: profile-photo-remove:local-media-123'
```

### DELETE idempotency

X-Client-Mutation-Id is recommended for DELETE retries because many intermediaries and SDKs treat DELETE bodies inconsistently. API v1 also accepts JSON body `clientMutationId` where the endpoint declares a delete body, and idempotent DELETE endpoints accept query string `clientMutationId` for clients that cannot send custom headers. Reuse the same id only with the same method, path, and body shape; conflicts return `409 idempotency_conflict`.

```bash
curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/shopping-list/items/item_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'X-Client-Mutation-Id: shopping-delete:item_123'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/shopping-list/items/item_123?clientMutationId=shopping-delete%3Aitem_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN"

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/recipes/recipe_123/spoons/spoon_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"clientMutationId":"spoon-delete:spoon_123"}'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/cookbooks/cookbook_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'X-Client-Mutation-Id: cookbook-delete:cookbook_123'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/me/apns-devices/device-main' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'X-Client-Mutation-Id: apns-revoke:device-main'
```

DELETE examples to mirror in native request builders: DELETE /api/v1/shopping-list/items/{itemId}, DELETE /api/v1/recipes/{id}/spoons/{spoonId}, DELETE /api/v1/cookbooks/{id}, DELETE /api/v1/me/photo, and DELETE /api/v1/me/apns-devices/{deviceId}.

## Offline Product Contract

Native clients treat offline support as product behavior, not a cache optimization. Every cached record must carry accountId, environment, schemaVersion, fetchedAt, lastValidatedAt, sourceEndpoint, and a server revision marker when available, such as cursor, etag, updatedAt, deletedAt, or an endpoint-specific tombstone token. Cache keys must include the full private visibility boundary so one account, environment, query, or scope cannot restore another account's private rows.

Freshness thresholds are fixed for native cache and docs drift tests. Signed-in bootstrap, account, settings, and shopping data is fresh for 15 minutes after lastValidatedAt. Recipe detail, cookbook detail, spoon lists, profile/chef graph, and active cook-mode backing data is fresh for 6 hours. Catalog and search result pages are fresh for 24 hours. Local cook progress, capture/import drafts, queued mutations, and staged media are locally authoritative until synced, discarded, or conflicted.

Profile display-field updates, profile photo upload/remove after local media staging, notification preference updates, and APNs device registration/revocation after a system device token exists are queueable. Creating or revoking API tokens, disconnecting OAuth connections, logging out, revoking sessions, and changing passkeys, passwords or provider links are online-only actions and must never be queued by native UI, Siri, or Shortcuts. APNs permission prompts and device-token acquisition are online-only.

Queued mutations must include stable clientMutationId, endpoint path, method, idempotency key, payload schema version, created-at time, dependency ordering key, retry count, and last error. Queue replay is FIFO within an object dependency key and may run independent keys concurrently only after tests prove no ordering conflict. Retry with the same clientMutationId for timeouts, 429, and 5xx. Auth failure pauses the queue until reauth, validation conflict marks only that mutation conflicted, and server tombstones remove or conflict local records according to endpoint-specific tests.

Do not store bearer tokens, refresh tokens, one-time token values, provider secrets, passkey material, or raw credential values in general cache storage. Use Keychain or session-owned storage for auth material. Cached API responses must filter or purge private rows on logout, account switch, environment switch, cache deletion, and tombstone/delete replay before rendering, donating App Intents entities, or indexing Spotlight content.

Dismissal may hide only informational offline/stale states until connectivity, freshness, or account state changes. It must never hide queued work, sync failure, conflict, blocker, or destructive confirmation states. Feature-owned error states must distinguish true offline transport from backend/auth/application failures so a validation error or provider-secret blocker is not mislabeled as offline.

### Browser extension OAuth

Browser extensions should use OAuth/PKCE from the background script or service worker, store `client_id`, `state`, and `code_verifier` in extension storage until callback, verify `state` before exchanging the code, and request only the scopes needed for the feature. A full recipe clipper can request `kitchen:write` and call `/api/v1/recipes/import`; a "save ingredients" extension normally only needs `shopping_list:read shopping_list:write`; a public recipe overlay can stay anonymous. Chrome-style `chrome.identity.getRedirectURL()` / `launchWebAuthFlow` callbacks are HTTPS URLs and can be registered exactly; custom extension schemes are not accepted.

Use single-flight refresh in the background worker, atomically replace the stored refresh token after every refresh, then retry queued mutations with the same `clientMutationId`. On disconnect, call `/oauth/revoke` with the stored refresh token and clear extension storage.

Bearer calls from extension background code to `/api/v1` are CORS-enabled. Do not run bearer calls from a content script where page scripts can observe them; pass scraped data to the extension background and call Spoonjoy from there.

```js
const item = { sourceRowId: "row-42", name: "Eggs", quantity: 12, unit: "Each" };
await fetch("https://spoonjoy.app/api/v1/shopping-list/items", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    clientMutationId: `extension:${await sha256(recipeUrl)}:${item.sourceRowId}:${await sha256(JSON.stringify(item))}`,
    ...item,
  }),
});
```

There is no arbitrary batch import endpoint in v1. Post one ingredient per scraped row, or use `/api/v1/shopping-list/add-from-recipe` when the source is an existing Spoonjoy recipe. Spoonjoy normalizes names and units to the existing ingredient/unit references, restores a matching deleted item at the quantity you send (its old quantity does not come back), and adds quantity to a matching item that is still on the list instead of creating a duplicate. Preserve unknown quantity/unit strings in your own UI when Spoonjoy cannot represent them as positive numeric `quantity` plus display `unit`.

### Cron shopping-list export/import

Shopping-list sync requires `shopping_list:read`. Omit `cursor` on the first request, then pass back the returned opaque `nextCursor` exactly. Apply all rows, including rows with `deletedAt`, before persisting the cursor.

```bash
curl -fsS 'https://spoonjoy.app/api/v1/shopping-list/sync?limit=20' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN"

state="$HOME/.spoonjoy-shopping-state.json"
umask 077
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/spoonjoy-sync.XXXXXX")"
lock_dir="$state.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  echo "Another Spoonjoy sync is running" >&2
  exit 1
fi
trap 'rm -rf "$tmp_dir" "$lock_dir"' EXIT
cursor="$(jq -r '.cursor // empty' "$state" 2>/dev/null || true)"
url="https://spoonjoy.app/api/v1/shopping-list/sync?limit=20"
test -n "$cursor" && url="$url&cursor=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$cursor")"

next_cursor="$cursor"
while :; do
  url="https://spoonjoy.app/api/v1/shopping-list/sync?limit=20"
  test -n "$next_cursor" && url="$url&cursor=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$next_cursor")"
  curl -fsS "$url" -H "Authorization: Bearer $SPOONJOY_TOKEN" > "$tmp_dir/sync.json"
  # Apply both active rows and tombstones before advancing durable state.
  jq -r '.data.items[] | [.name, .quantity, .unit, .deletedAt] | @tsv' "$tmp_dir/sync.json"
  next_cursor="$(jq -r '.data.nextCursor' "$tmp_dir/sync.json")"
  test "$(jq -r '.data.hasMore' "$tmp_dir/sync.json")" = true || break
done
state_tmp="$tmp_dir/state.json"
jq -n --arg cursor "$next_cursor" '{cursor:$cursor}' > "$state_tmp"
mv "$state_tmp" "$state"
```

For imports, generate chef-wide deterministic `clientMutationId` values such as `shopping-import:<source-system>:<source-row-id>:<body-hash>`. Retry timeouts, `429`, and `5xx` with the same mutation id and body; honor `Retry-After` on `429` and `503 temporarily_unavailable`. Do not retry validation, scope, or idempotency-conflict errors unchanged. Import is not a durable set-desired-state API: a POST's idempotency row expires after 90 days, and after that POST can add quantity to an existing matching item. PATCH and DELETE use server write order and do not accept client timestamps or version preconditions in v1.

```bash
curl -fsS -X PATCH 'https://spoonjoy.app/api/v1/shopping-list/items/item_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"clientMutationId":"shopping-check:item_123:true","checked":true}'

curl -fsS -X DELETE 'https://spoonjoy.app/api/v1/shopping-list/items/item_123' \
  -H "Authorization: Bearer $SPOONJOY_TOKEN" \
  -H 'X-Client-Mutation-Id: shopping-delete:item_123'
```

### Cloudflare Worker sync bridge

For a Worker, store `access_token`, rotating `refresh_token`, and the shopping-list `nextCursor` behind a Durable Object, queue-level serializer, or D1 row lock. KV is useful for read-through state after the lock, but it is not a safe compare-and-set primitive for OAuth refresh-token rotation. Replace the stored refresh token atomically after every successful refresh before releasing the per-chef lock.

Do not store authenticated bearer responses in `caches.default`. Cache only anonymous public recipe/cookbook JSON, and only if your bridge can tolerate the public cache window. OAuth token endpoints are form-encoded and do not use bearer/session auth headers; API v1 calls use `Authorization: Bearer sj_...`.

```js
export default {
  async queue(batch, env) {
    for (const message of batch.messages) {
      const id = env.SPOONJOY_CHEF_SYNC.idFromName(message.body.chefId);
      await env.SPOONJOY_CHEF_SYNC.get(id).fetch("https://sync/run", {
        method: "POST",
        body: JSON.stringify(message.body),
      });
      message.ack();
    }
  },
};

export class SpoonjoyChefSync {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const job = await request.json();
    const state = await this.readState(job.chefId);
    const next = await this.syncShoppingList(state);
    await this.writeState(job.chefId, next);
    return new Response("ok");
  }

  async readState(chefId) {
    const state = await this.env.SPOONJOY_STATE.get(`chef:${chefId}`, "json");
    if (!state?.access_token || !state?.refresh_token) {
      throw new Error("Missing Spoonjoy OAuth token state; reconnect this chef.");
    }
    return state;
  }

  async writeState(chefId, state) {
    await this.env.SPOONJOY_STATE.put(`chef:${chefId}`, JSON.stringify(state));
  }

  async refresh(state) {
    const res = await fetch("https://spoonjoy.app/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: this.env.SPOONJOY_CLIENT_ID,
        refresh_token: state.refresh_token,
      }),
    });
    if (!res.ok) throw new Error(`Spoonjoy refresh failed: ${res.status}`);
    const tokens = await res.json();
    return { ...state, access_token: tokens.access_token, refresh_token: tokens.refresh_token };
  }

  async spoonjoyFetch(state, path, init = {}) {
    const request = (tokenState) => fetch(`https://spoonjoy.app${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${tokenState.access_token}`, ...(init.headers || {}) },
    });
    let res = await request(state);
    if (res.status === 401) {
      state = await this.refresh(state);
      res = await request(state);
    }
    return { res, state };
  }

  async syncShoppingList(state) {
    let nextCursor = state.cursor ?? "";
    while (true) {
      const cursor = nextCursor ? `&cursor=${encodeURIComponent(nextCursor)}` : "";
      const { res, state: refreshedState } = await this.spoonjoyFetch(state, `/api/v1/shopping-list/sync?limit=50${cursor}`);
      state = refreshedState;
      if (res.status === 429) throw new Error(`Retry after ${res.headers.get("Retry-After") ?? "later"}`);
      if (!res.ok) throw new Error(`Spoonjoy sync failed: ${res.status}`);
      const body = await res.json();
      if (body.ok !== true) throw new Error(`Spoonjoy sync error: ${body.error?.code ?? "unknown"}`);
      await this.applyItems(body.data.items);
      nextCursor = body.data.nextCursor;
      state = { ...state, cursor: nextCursor };
      if (!body.data.hasMore) break;
    }
    return state;
  }

  async applyItems(items) {
    console.log(`Apply ${items.length} Spoonjoy shopping-list changes before saving the cursor.`);
  }
}
```

Bind `SPOONJOY_CHEF_SYNC` as a Durable Object. If you use D1 instead, hold a per-chef row lock across refresh, sync, cursor update, and queued mutation retry. KV alone is fine for read-through snapshots after the lock, but not for refresh-token rotation.

### No-code connector profile

Use `https://spoonjoy.app/api/v1/openapi.connector.json` for Zapier, Make, and other importers that expect an OpenAPI 3.0 REST action/search profile. The full `/api/v1/openapi.json` remains the richer source of truth for the playground and modern SDKs, but it intentionally includes OAuth redirect, delegated approval, and MCP operations that no-code importers should not expose as normal actions.

API v1 does not have webhooks, REST Hooks, SSE, or event subscriptions yet. The connector-ready trigger today is polling shopping-list sync:

Configure OAuth in no-code builders as a public client: no client secret, PKCE S256 required, authorization URL `https://spoonjoy.app/oauth/authorize`, token URL `https://spoonjoy.app/oauth/token`, refresh URL `https://spoonjoy.app/oauth/token`, revoke URL `https://spoonjoy.app/oauth/revoke`, and scopes such as `shopping_list:read shopping_list:write`. Register the callback URL supplied by the builder exactly with `POST /oauth/register`.

```text
Trigger: New, updated, or removed shopping-list item
1. GET /api/v1/shopping-list/sync?limit=50 with Authorization: Bearer sj_...
2. Sort returned items by updatedAt descending before handing them to Zapier/Make, and dedupe trigger events by `id:updatedAt` so later changes to the same item are not suppressed.
3. Include deletedAt rows as removals or filtered tombstones, depending on the platform.
4. Persist data.nextCursor only after the trigger run succeeds.
```

Public recipe/cookbook lists are usable as catalog searches and cursor walks, not instant triggers or owner export feeds. They do not emit private data, updatedAt deltas, repeatable snapshot guarantees, or deletion tombstones in v1.

### Public BI snapshot export

For BI/reporting over public catalog data, walk recipe and cookbook pages until `hasMore` is false. Treat the result as a best-effort crawl, not a repeatable snapshot or incremental export.

```bash
fetch_page() {
  url="$1"
  for attempt in 1 2 3; do
    status="$(curl -sS -w '%{http_code}' -D headers.txt "$url" -o page.json)"
    test "$status" = 200 && return 0
    test "$status" = 429 && sleep "$(awk 'tolower($1)==\"retry-after:\" {print $2+0}' headers.txt || echo 5)" && continue
    test "$status" -ge 500 && sleep "$attempt" && continue
    cat page.json >&2
    return 1
  done
  return 1
}

snapshot_resource() {
  path="$1"
  array_key="$2"
  out="$3"
  cursor=""
  : > "$out"
  while true; do
    url="https://spoonjoy.app/api/v1/$path?limit=50"
    test -n "$cursor" && url="$url&cursor=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$cursor")"
    fetch_page "$url"
    jq -c ".data.$array_key[]" page.json >> "$out"
    test "$(jq -r '.data.hasMore' page.json)" = true || break
    cursor="$(jq -r '.data.nextCursor' page.json)"
  done
}

snapshot_resource recipes recipes recipes.ndjson
snapshot_resource cookbooks cookbooks cookbooks.ndjson
```

Use `/api/v1/me/sync` when you need first-party native owner bootstrap data across profile, recipes, cookbooks, shopping-list items, and owned recipe/cookbook deletion tombstones. Use shopping-list sync when you only need owner-scoped shopping-list deltas.

Public data is still chef-controlled content. API availability is not a copyright, trademark, photo, or commercial-republishing license. Preserve `attribution.creditText` and `attribution.canonicalUrl`, link back to Spoonjoy, comply with Spoonjoy terms and the source owner's rights, and do not assume full recipe/photo republication is allowed just because JSON is readable. Keep authenticated shopping-list/OAuth data out of any public catalog cache, and remove or hide mirrored public content when a later fetch returns `404 not_found`.

Public cookbook endpoints in API v1 expose public cookbook pages and their currently public, non-deleted recipe entries. They are not private library exports and do not provide public cookbook deletion tombstones. First-party native owner sync receives owned cookbook delete tombstones through `/api/v1/me/sync`. When a recipe fork points back to a source recipe that has since been deleted, `attribution.sourceRecipe.deleted` is true and title/chef/link fields are redacted.

### REST-powered embeds only

Spoonjoy supports REST-powered embeds, not iframe embeds. Spoonjoy pages intentionally send frame-denial security headers; build your embed by fetching public JSON, rendering your own HTML, and linking back to `canonicalUrl`.

Treat recipe titles, descriptions, steps, ingredient names, units, and `attribution.sourceUrl` as user-provided content. Render text with DOM text APIs, validate `sourceUrl` before linking, and avoid copying Spoonjoy images or source-site URLs into contexts where you cannot honor removal requests.

Recipe detail responses return `steps` in ascending `stepNum` order. Each step includes attached ingredients and `usingSteps`, the prior step outputs this step depends on. Ingredient `unit` values are free-form display strings, `duration` is minutes when present, and API v1 does not expose ingredient display-text, image alt text, or unit conversion metadata.

```html
<article id="spoonjoy-recipe"></article>
<script type="module">
  const appendText = (parent, tag, text) => {
    if (!text) return null;
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };

  const res = await fetch("https://spoonjoy.app/api/v1/recipes/recipe_1");
  if (res.status === 404) {
    document.querySelector("#spoonjoy-recipe").hidden = true;
    throw new Error("Spoonjoy recipe is no longer public.");
  }
  if (!res.ok) throw new Error(`Spoonjoy recipe fetch failed: ${res.status}`);
  const body = await res.json();
  if (body.ok !== true) throw new Error(body.error?.code ?? "spoonjoy_error");

  const { data } = body;
  const recipe = data.recipe;
  const host = document.querySelector("#spoonjoy-recipe");
  host.replaceChildren();

  appendText(host, "h2", recipe.title);
  appendText(host, "p", recipe.servings ? `Serves ${recipe.servings}` : "");

  if (recipe.coverImageUrl) {
    const image = document.createElement("img");
    image.src = new URL(recipe.coverImageUrl).toString();
    image.alt = "";
    host.append(image);
  }

  const ingredients = document.createElement("ul");
  const seenIngredients = new Set();
  for (const step of recipe.steps) {
    for (const item of step.ingredients) {
      const key = item.id || `${item.quantity}:${item.unit}:${item.name}`;
      if (seenIngredients.has(key)) continue;
      seenIngredients.add(key);
      const row = document.createElement("li");
      row.textContent = [item.quantity, item.unit, item.name].filter(Boolean).join(" ");
      ingredients.append(row);
    }
  }
  if (ingredients.children.length) {
    appendText(host, "h3", "Ingredients");
    host.append(ingredients);
  }

  const steps = document.createElement("ol");
  for (const step of recipe.steps) {
    const row = document.createElement("li");
    appendText(row, "strong", step.stepTitle || `Step ${step.stepNum}`);
    if (step.usingSteps?.length) {
      appendText(row, "small", `Uses output from step ${step.usingSteps.map((use) => use.outputStepNum).join(", ")}`);
    }
    appendText(row, "p", step.description);
    appendText(row, "small", step.duration == null ? "" : `${step.duration} min`);
    steps.append(row);
  }
  if (steps.children.length) {
    appendText(host, "h3", "Steps");
    host.append(steps);
  }

  const credit = document.createElement("a");
  credit.href = new URL(recipe.attribution.canonicalUrl).toString();
  credit.rel = "noopener";
  credit.textContent = recipe.attribution.creditText;
  host.append(credit);

  if (recipe.attribution.sourceUrl) {
    try {
      const sourceUrl = new URL(recipe.attribution.sourceUrl);
      if (sourceUrl.protocol === "http:" || sourceUrl.protocol === "https:") {
        const source = document.createElement("a");
        source.href = sourceUrl.toString();
        source.rel = "noopener nofollow";
        source.textContent = recipe.attribution.sourceHost || "Original source";
        host.append(source);
      }
    } catch {
      // Ignore malformed user-provided provenance URLs.
    }
  }
</script>
```

Display `attribution.creditText`, link it to `attribution.canonicalUrl`, and use `sourceUrl` or `sourceRecipe` attribution when present. Handle `404 not_found` by hiding or replacing the embed; public recipes and cookbooks can become unavailable if removed by their chef. CORS is enabled for public API JSON, but Spoonjoy does not provide an oEmbed or hosted widget endpoint in API v1.

### Start delegated agent auth

```bash
curl -fsS -X POST 'https://spoonjoy.app/api/tools/start_agent_connection' \
  -H 'Content-Type: application/json' \
  -d '{"agentName":"client","scopes":"shopping_list:read shopping_list:write"}'
```

Remote `/mcp` itself is bearer-only. Unauthenticated remote clients must start with `POST /api/tools/start_agent_connection` or OAuth/PKCE; only local stdio bridges can expose bootstrap helpers without an existing remote bearer token.

The legacy app-only `/api/*` routes still exist for the Spoonjoy application and existing integrations, but new external clients should target `/api/v1`, `/api`, `/api/playground`, and the OpenAPI document.
