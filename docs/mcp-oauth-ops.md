# MCP OAuth Operations

Spoonjoy's Claude connector depends on the remote MCP endpoint at `https://spoonjoy.app/mcp`, OAuth dynamic client registration, the `/oauth/authorize` consent UI, `/oauth/token`, and resource-bound refresh/access credentials.

## Health Signals

- **Post-deploy gate**: `.github/workflows/production-deploy.yml` deploys to Cloudflare, then runs the MCP OAuth canary before the deploy workflow can finish green.
- **Scheduled canary**: `.github/workflows/mcp-oauth-canary.yml` runs the live canary hourly and writes `mcp-oauth-canary-results.json` plus screenshots.
- **D1 invariant audit**: `.github/workflows/mcp-oauth-d1-audit.yml` hourly dry-runs the grant backfill, runs the readonly D1 audit, and writes both `oauth-grant-backfill-report.json` and `mcp-oauth-d1-audit-results.json`.
- **Missing runs**: the uptime monitor Worker (`workers/uptime-monitor`) starts the canary at :23 and the audit at :53, and tries again every five minutes when a start didn't happen. Its [`/checks` page](https://spoonjoy-uptime-monitor.mendelow-studio.workers.dev/checks) shows each check's last start and what GitHub answered to the last one it refused, and who the Worker signed in to GitHub as: its own app, or the shared token and why. `.github/workflows/hourly-checks-alarm.yml` opens the issue **Hourly production checks have stopped starting** when either hasn't been started for three hours, and closes it when both are again.
- **Audits beside a deploy or canary**: the audit reads production while a deploy or canary is only queued, and looks again afterwards: if one started during the read, it throws the read away and tries again. While one is running it waits up to 20 minutes, then skips, with a notice and a summary on the run, which ends green. A run asked to apply the grant backfill waits for queued runs too.
- **Missing audit results**: `.github/workflows/hourly-checks-alarm.yml` opens **Production MCP OAuth D1 audit has no recent results** when no audit started in the last three hours has uploaded results, and closes it when one does, including one that found invariant failures. Read the audit runs, then start one with `gh workflow run mcp-oauth-d1-audit.yml`.
- **Telemetry**: PostHog events `spoonjoy.oauth.authorize`, `spoonjoy.oauth.token`, and `spoonjoy.mcp.request` expose status/error, client/resource metadata, and latency buckets without raw tokens or request bodies.

## Canary Failure Issue

The canonical GitHub issue title is **MCP OAuth canary failing**. The scheduled canary and production-deploy canary use `scripts/report-mcp-oauth-canary.mjs` to:

- write a GitHub job summary
- scan text artifacts for leaked `sj_`, `ort_`, `oac_`, `Bearer`, `Authorization`, `code=`, and `client_secret` values
- open or comment on the canonical failure issue
- close/comment recovery only when a production deploy supplies a validated `production-release.json` and a matching complete canary result

Scheduled canaries may open or update the failure issue, but they do not close it. They do not yet carry an independently observed deployed source-SHA/Worker-version tuple, so treating scheduled success as recovery would recreate the false-green path this gate prevents. A later exact-SHA production deploy with matching canary evidence is the current recovery authority.

Start with the workflow run linked in the issue body. The summary tells which check failed, cleanup status, target environment, resource URL, and commit SHA.

## Triage Flow

1. Open the latest failed workflow run linked from the issue.
2. Read the job summary before downloading artifacts.
3. Download the canary artifact only if the summary is insufficient. The scheduled canary uploads `mcp-oauth-canary-artifacts`; a Production Deploy attempt uploads `mcp-oauth-canary-artifacts-attempt-<n>`, so after a rerun take the highest `<n>`.
4. Inspect `mcp-oauth-canary-results.json`.
   - `restarts` lists each time the canary started over because another Worker version answered a request pinned to the candidate. It runs again from the start with a new disposable account, at most three attempts in all, and passes only on a complete attempt the candidate alone answered. A failure of the candidate's own is never tried again.
5. Check whether cleanup succeeded. If cleanup failed, look for `codex-mcp-canary-*` data before rerunning.
6. Compare the failed check against the likely surface:
   - `protected-resource metadata`: `/.well-known/oauth-protected-resource/mcp`
   - `dynamic client registration`: `/oauth/register`
   - `authorize consent UI and approve redirect`: `/oauth/authorize` page, form action, or redirect handling
   - `authorization_code token exchange`: `/oauth/token` authorization-code grant
   - `refresh rotation and replay rejection`: refresh-token grant and replay protection
   - `mcp initialize and tools/list`: `/mcp` auth/resource binding or JSON-RPC handling, or a deployed tool list that differs from what its commit declares. The canary reads the Worker's commit from the Cloudflare deploy tag in `GET /api/v1/health`, which a production deploy sets to the commit it built, and compares `tools/list` with that commit's `actions/generated/mcp.json`, from the checkout when it is that commit and from GitHub otherwise. It ignores `sourceSha`, which can name another commit of main in a version deployed before #1514 was fixed, and leaves an untagged Worker unverified. The results file's `mcpToolInventory` says which tools were missing or unexpected, or why the inventory couldn't be checked (`status: "unverified"`, which doesn't fail the canary).
   - `legacy Claude refresh token promotion`: null-resource legacy refresh-token compatibility

## Support References

Claude may show support references such as `ofid_...` when connector authorization fails. Treat that reference as the user's handle for the incident:

- Search PostHog for nearby `spoonjoy.oauth.authorize`, `spoonjoy.oauth.token`, and `spoonjoy.mcp.request` failures.
- Match by time, client/resource class, status/error code, and route.
- Do not ask the user for raw OAuth codes, bearer tokens, refresh tokens, or callback URLs.
- If the reference cannot be correlated, preserve it in the incident issue/comment and add any available workflow run links.

## Token Lifetimes

- MCP-bound access tokens (the Claude connector) expire after 90 days, and token responses carry `expires_in: 7776000`. Ones issued before migration `0031_oauth_token_expiry` have `expiresAt` NULL in D1 and stop working on 2027-01-07 (`LEGACY_OAUTH_ACCESS_EXPIRES_AT`); refresh tokens from then are accepted until 2027-04-07 (`LEGACY_OAUTH_REFRESH_EXPIRES_AT`). Claude Code and claude.ai have both been seen to refresh after Spoonjoy's `401`, with no new sign-in ([evidence and its limits](https://github.com/spoonjoy/spoonjoy-v2/issues/430)).
- Generic OAuth access tokens, including the iPhone app's, expire after 15 minutes.
- Every refresh token is accepted for 180 days after it was issued. Rotation issues a fresh 180-day one, so a client that refreshes at least every 180 days stays connected. An expired refresh token is refused with `invalid_grant` ("Refresh token expired") and its grant moves to `revoked` / `inactivity_expiry`.
- A refresh token that was already rotated is refused with `invalid_grant` once its successor pair has been used, rotated or revoked. Inside the reuse window, an untouched successor pair can be returned again to the same token holder, so a lost rotation response does not strand the client; this returns the existing pair rather than minting another. The production canary uses and rotates the successor before checking rejection of the original refresh token, then checks that the latest access token remains usable. Rotation gives the check a committed boundary without waiting for the deferred access-use timestamp. The intermediate refresh token can still recover its own untouched successor; the canary does not falsely require that retry to fail. If the old token arrives more than 60 seconds after its rotation (15 minutes for the iPhone app's own clients) while the connection is still active, every refresh and access token on that connection is revoked, including access tokens from before connection keys (migration 0026) that this client holds for the chef, and the grant moves to `compromised` / `refresh_reuse`. Inside the window a refused replay does not revoke the connection. The iPhone app gets 15 minutes because its main app, root view and App Intents each refresh on their own, and a suspended App Intent can send the token it read minutes earlier. Accepted risk until the app shares one refresh across processes (spoonjoy/spoonjoy-apple#113): if a thief redeems a stolen current iPhone refresh token first, the app's own replay inside 15 minutes revokes nothing.
- Token telemetry (`spoonjoy.oauth.token`) carries `client_id` and, on a refused refresh, `refresh_refusal`: `grace_replay`, `reuse_revoked` or `expired`. A connection revoked as compromised also emits `spoonjoy.oauth.grant_compromised` with its `client_id`.
- Rotation leaves the access token issued with the old refresh token valid until its own expiry (15 minutes for generic clients, 90 days for MCP), so in-flight requests from another process of the same client keep working. Reuse detection, disconnect, sign-out-everywhere and expiry revoke it.
- A chef who reports being signed out of Claude or the app with a `compromised` grant had a copy of an old refresh token replayed: treat it as either a possible token leak or a client refresh race. Check the refresh telemetry timing: two refreshes from the same client minutes apart point to a race in the client, not a leak.

## D1 Audit Interpretation

`mcp-oauth-d1-audit-results.json` contains normalized invariant rows:

- `active_refresh_missing_resource`: active Claude MCP refresh tokens without the MCP resource. Non-MCP OAuth clients, such as native app flows, can legitimately have `resource = NULL`.
- `duplicate_active_connection_keys`: more than one active refresh token for a connection key. Refresh rotation should leave only one active row.
- `access_refresh_resource_mismatch`: live OAuth access credentials with no active refresh token for the same user/client/resource. Expired access credentials are ignored.
- `canary_user_residue`: disposable canary users left behind.
- `canary_refresh_residue`: disposable canary refresh-token rows left behind.
- `foreign_key_violations`: rows reported by SQLite/D1 `foreign_key_check`.
- `active_refresh_without_grant`: active refresh tokens that are not linked to an existing durable grant.
- `active_access_without_grant`: live OAuth access credentials that are not linked to an existing durable grant.
- `active_grant_without_active_refresh`: active grants without an active linked refresh token.
- `grant_identity_mismatch`: linked refresh/access rows whose user, client, issuer, resource, connection, or canonical access scope disagrees with the grant.
- `latest_connector_refresh_refused_at`: informational Unix time of the latest connector connection ended by a refused refresh (`refresh_reuse` or `inactivity_expiry`) in the last seven days, or 0. One later than the last close opens the issue **Connector token refresh refused**. A connection without a grant, and other refusals such as an unknown token, leave nothing here and show only in PostHog as `spoonjoy.oauth.token` errors.
- `oauth_grant_count`: informational count of durable grants.
- `claude_redirect_client_count`: informational count of registered Claude redirect clients.

The audit script and scheduled workflow are readonly. The workflow's manual `apply_oauth_grant_backfill` input is the only mutation path: first run a dry-run, review its stable issue categories and counts, then rerun with the exact `planSha256` as `oauth_grant_plan_sha256`. The command re-reads D1, refuses a changed digest, uses guarded idempotent writes, and requires a post-apply scan with zero remaining planned mutations. Ambiguous connections remain visible and unmodified. Never guess lineage or ownership from timestamps.

Connector issue, rotation, promotion, and disconnect state is authoritative only after its D1 write completes; no Worker memory, cache, or queue is a persistence boundary. Legacy resource promotion recognizes only its exact null-to-canonical intermediate states, so a new Worker process can safely retry after any individual committed write. Any other grant/token identity mismatch fails closed and must be investigated through the invariant audit.

Do not use broad production cleanup. Any production cleanup must be exact, reviewed against the artifact, and limited to disposable canary identifiers.

## PostHog Monitor Guidance

Recommended monitors:

- `spoonjoy.oauth.authorize` error-rate spike by `error_code`, `decision`, and `resource`.
- `spoonjoy.oauth.token` error-rate spike by `grant_type`, `error_code`, and returned resource class.
- Missing `spoonjoy.oauth.token` success events for production MCP over a canary interval.
- `spoonjoy.mcp.request` 401/403 spike, especially wrong-resource or missing-resource auth challenges. When the token check itself fails, `/mcp` answers 503 with `error_code: temporarily_unavailable`, so watch for those too.
- Latency spike on `/oauth/token` or `/mcp` request events.

PostHog payloads must remain controlled enum/id/count data. Never add request bodies, response bodies, raw URLs, authorization headers, bearer tokens, OAuth codes, code verifiers, refresh tokens, or free text.

## Real-Claude Manual Smoke

CI emulates Claude's MCP OAuth shape, but a real hosted Claude session remains a manual smoke:

1. Open Claude's connector UI.
2. Add `https://spoonjoy.app/mcp`.
3. Confirm Spoonjoy opens the simplified consent page.
4. Click **Approve access**.
5. Confirm Claude returns to a connected state.
6. Ask Claude to list available Spoonjoy tools or read the shopping list.
7. Disconnect from Spoonjoy account settings and confirm Claude no longer has access.

Capture screenshots of the connector state and Spoonjoy consent page when filing a failure. Do not capture OAuth callback URLs or token-bearing network details.

## Local Commands

```bash
pnpm run smoke:mcp:oauth -- --out mcp-oauth-canary-artifacts
pnpm run audit:mcp:oauth -- --out mcp-oauth-d1-audit-artifacts
pnpm run backfill:oauth:grants -- --out oauth-grant-backfill-report.json
node scripts/report-mcp-oauth-canary.mjs --artifact-dir mcp-oauth-canary-artifacts --status failure
```
