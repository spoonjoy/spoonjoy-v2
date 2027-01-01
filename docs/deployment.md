# Cloudflare Deployment Checklist

Spoonjoy v2 deploys to Cloudflare Workers with D1 for data and R2 for uploaded profile/recipe photos. This checklist is intentionally explicit so agents can verify deploy readiness without relying on tribal memory.

## Required Bindings

`wrangler.json` must define these bindings:

| Binding | Type | Purpose |
| --- | --- | --- |
| `DB` | D1 database | Prisma-backed application data |
| `COOK_SESSIONS` | Durable Object namespace | SQLite-backed cook sessions: one object per signed-in cook and recipe holds that cook's checklist, scale, and current step (protocol v1); bootstrap releases expose only the bounded verification probe |
| `PHOTOS` | R2 bucket | Profile and recipe image uploads served through `/photos/*` |
| `LAUNCH_WATCH` | Service (`spoonjoy-uptime-monitor`) | Hears when a released Apple app opens or can't, and opens one GitHub issue for each build that can't (`workers/uptime-monitor/launches.ts`). QA is bound to it because Wrangler wants the same bindings in both; only reports marked `production` are passed on |

The top-level and QA `migrations` arrays must retain the `v1_cook_session` tag with `new_sqlite_classes: ["CookSession"]`. The bootstrap release enabled its public probe only long enough to verify the new namespace; the product-activation release removed `COOK_SESSION_BOOTSTRAP_MODE` from production, so that public route now answers 404 there while the binding and migration stay in place. Bootstrap requests require an empty body, a Cloudflare client IP, and the configured auth IP rate limiter.

`COOK_SESSION_PROTOCOL` switches cook-session protocol v1 on for an environment. With it set to `v1`, a signed-in cook's recipe-page progress syncs across devices through `GET /api/cook-sessions/:recipeId`, `POST /api/cook-sessions/:recipeId/start`, and revision-checked `PATCH /api/cook-sessions/:recipeId`; the list, socket, complete, abandon, restart, and purge routes still answer the retryable `503 cook_session_protocol_unavailable`. Without it, every cook-session route keeps that 503 and the recipe page keeps progress in the browser only. QA sets it in `env.qa.vars`, and production sets it in the top-level `vars`. Production turned it on in one reviewed product-activation PR that set `COOK_SESSION_PROTOCOL: "v1"`, removed `COOK_SESSION_BOOTSTRAP_MODE`, added the `workers/cook-session-protocol-v1-boundary` marker and changed `production-deploy.yml`'s `SPOONJOY_RELEASE_MODE` to `atomic-product-activation`; a later reviewed change moved it to `protocol-v1-canary` (see Production Deploy Flow below); `test/config/cook-session-binding.test.ts` refuses the flag under `atomic-bootstrap` and requires production to keep it on with the probe retired. Turning it off again is not a supported rollback: the inert bootstrap Worker is never a valid target once protocol state can exist, so fix forward. No Durable Object migration is needed: the `CookSession` class and its `v1_cook_session` migration already exist in both environments. Each session keeps its current step by step id (`activeStepId`) as well as by index, so the step survives the recipe's steps being reordered; the Worker fills in whichever one a client leaves out, so the native app and older pages that send only the index keep working. A session table created before that has no `active_step_id` or `active_step_id_index` column; the `CookSession` object adds both (`ALTER TABLE session ADD COLUMN active_step_id TEXT` and `ALTER TABLE session ADD COLUMN active_step_id_index INTEGER`) at that session's next write, never at a read. Both are nullable and code from before them names its columns, so rolling the Worker back needs no change to stored data. `active_step_id_index` is the index the id was stored with: code from before the id moves only the index, so after a rollback and a roll forward a stale id is read as null and the index is used. `ALTER TABLE session DROP COLUMN active_step_id_index` and `ALTER TABLE session DROP COLUMN active_step_id` remove them if ever needed. A PATCH whose checked lists name ids the recipe no longer has is accepted with those ids dropped, not refused: a device keeps checks another device made on another version of the recipe and sends them back with its own, and one id an edit removed must not cost the rest. Idle sessions delete themselves 30 days after their last change.

QA differs from production in one knowingly accepted way: it runs `COOK_SESSION_BOOTSTRAP_MODE=1` and `COOK_SESSION_PROTOCOL=v1` together, so its public bootstrap probe route stays up alongside the protocol. Production never runs that combination, because the product-activation release retired the probe. The config test only reads `wrangler.json`; setting `COOK_SESSION_PROTOCOL` as a production secret would bypass it, so do not set it with `wrangler secret put`.

The web client sends `X-Spoonjoy-Cook-User` with every cook-session request. The Worker requires it from cookie-session (browser) callers and answers `428 user_header_required` without it, which the current page answers by asking for a reload; Bearer callers may omit it, because a token belongs to one user and is not shared between signed-in identities the way a browser's cookies are. When the header names someone other than the authenticated user (for example after signing in as someone else in another tab), the Worker answers `412 user_mismatch`; the tab then clears its unsent changes, stops without saving, and asks for a reload.

When a cook-session read throws an error that Cloudflare marks `retryable: true`, the Worker waits 100 ms and makes one more GET with a fresh Durable Object stub. A reset can leave the first stub broken. It never replays an overloaded request, an unmarked error, an ordinary HTTP error response, or a start/PATCH write, whose changes might already have committed. A failed second read still reaches the normal error handler; the Worker never invents empty progress to hide a storage failure.

The client retries only transient failures (network errors, `429`, and `5xx` other than `503 cook_session_protocol_unavailable`), at most five times and only while the page is visible. `401` shows "Signed out" and stops. `403`, `400`, `404` from start, and the protocol-unavailable `503` stop syncing for that page view only, and nothing is stored, so the next load of the recipe tries again (this matters during a gradual `protocol-v1-canary` rollout).

Leaving a recipe inside the app lets a save in flight finish, then sends whatever is still pending, replaying conflicts and starting the session if needed. It stops after 10 seconds, and only while the page is visible. That work belongs to the recipe it started on: it keeps that recipe's ids and never changes the page, which may already show another recipe. If a new page opens the same recipe for the same cook, the old one stops at once. Hiding or closing the tab sends pending progress once with `keepalive`, but only when no save is in flight and the session already exists. Ordinary unmount lets an outstanding keepalive save finish within the same 10-second leave budget rather than aborting it immediately. Otherwise, or if that request is lost, the unsent change stays in `localStorage` and the next visit sends it. Deleting the recipe is different: submitting the confirmed delete aborts outstanding owned fetches, including keepalive saves, ignores obsolete completions, and sends no further sync work. This cannot undo requests already processed by the server or guarantee that a browser never receives a 404. Only the delete action's successful redirect clears that cook/recipe's cached progress (and that recipe's device-only progress); unconfirmed errors retain it for recovery. Failures for live recipes are not broadly suppressed.

Signing out through the app clears every cached cook progress entry in the browser, including changes that never reached the server (for example, when signing out while offline). That is intended: cached progress never outlives its account on a shared browser.

Create first-time production resources with the commands below. R2 must first be enabled in Cloudflare Dashboard > R2 Object Storage; if it is not enabled, Wrangler returns `10042: Please enable R2 through the Cloudflare Dashboard`.

```bash
wrangler d1 create spoonjoy
wrangler r2 bucket create spoonjoy-photos
wrangler r2 bucket list
```

After creating D1, copy the returned `database_id` into `wrangler.json` under the `DB` binding. Verify both D1 and R2 resources live in the same Cloudflare account used by `CLOUDFLARE_ACCOUNT_ID`/Wrangler deploy credentials.

## Dedicated QA Environment

Spoonjoy has a separate QA Worker and separate Cloudflare state for live/manual/e2e verification. Use QA for disposable smoke data, image upload checks, and agent-driven flows before trying anything risky in production.

QA resources:

- Worker URL: `https://spoonjoy-v2-qa.mendelow-studio.workers.dev`
- D1 database: `spoonjoy-qa-2`
- R2 bucket: `spoonjoy-photos-qa`
- Rate-limit namespaces: `2001`, `2002`, `2003`, `2004`
- `AUTH_IP_RATE_LIMITER` (namespace `2003`) is 100/minute in QA, vs. production's 20/minute (namespace `1003`): CI's Journeys workflow exercises QA from shared GitHub-hosted runner IPs (personas + per-run scratch users signing in, plus the journeys' own sign-ins), so QA needs headroom a single real client would never need. It was 60 until the run's own sign-ins reached the whole budget `test/scripts/journey-sign-in-budget.test.ts` allows (three quarters of the limit). Production is deliberately left tighter; do not raise it to match QA.
- `INGREDIENT_PARSE_RATE_LIMITER` (namespace `2004` in QA, `1004` in production) allows 20 AI ingredient parses per user per minute. QA has no `OPENAI_API_KEY`, so it never spends this limit. Over the limit, the recipe editor, the shopping list and imports fall back to the rule-based parser instead of failing.
- `wrangler.json`'s `env.qa` adds the `global_fetch_strictly_public` compatibility flag, which production doesn't have. It is the one place QA's runtime differs from production's. The Move in journeys move a kitchen in from a stand-in server, `workers/move-in-stand-in`, which each Journeys run deploys as `<the run's QA Worker>-stand-in` on the same account's workers.dev (`node scripts/qa-run-scope.mjs stand-in`). Cloudflare supports a Worker fetching another Worker on the same zone only with this flag or a service binding ([Fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/)), and a service binding would skip the network path the journey is there to prove. Production only fetches cook servers in other accounts, where the flag makes no difference (`test/config/qa-worker-fetch.test.ts`).
- Disposable seed namespace: `codex-qa-seed-`
- Disposable smoke users: `codex-smoke-...@example.com`
- Test accounts on the live site use `codex-...@example.com`. `/signup` there mails a code that nobody can read at those addresses, so write the account to D1 instead, as the smoke runs do (`buildDisposableUserInsertD1Args`, `scripts/smoke-disposable-user.mjs`), then log in. With such an address OpenAI is never paid for a cover nobody will see: their recipes keep the plain placeholder (`isTestAccountEmail`, `app/domains/platform/model/test-account.ts`). Make every live test account that way. For a test of covers themselves, use `codex-cover-...@example.com`, which gets real, paid covers. Moderators get no email about what a test account reports, but the report still joins their queue. For a test of that email, report from `codex-report-...@example.com`.

First-time QA resource creation:

```bash
wrangler d1 create spoonjoy-qa-2
wrangler r2 bucket create spoonjoy-photos-qa
```

Set or verify QA runtime secrets separately from production:

```bash
wrangler secret list --env qa
wrangler secret put SESSION_SECRET --env qa
wrangler secret put VAPID_PUBLIC_KEY --env qa
wrangler secret put VAPID_PRIVATE_KEY --env qa
wrangler secret put VAPID_SUBJECT --env qa
```

Optional QA secrets and vars:

- Set `POSTHOG_DISABLED=true` in QA unless you are intentionally testing server telemetry and PostHog alerts.
- QA never pays for an image: `wrangler.json`'s `env.qa` sets `IMAGE_PROVIDER_PRIMARY=sample`, so the shared QA Worker and every Journeys run's Worker make AI covers and editorial covers from the sample images under `samples/covers/` in `spoonjoy-photos-qa` (from `assets/sample-covers/`, put there by `node scripts/qa-sample-covers.mjs`, which the QA Image Cover Smoke and Journeys workflows run). The sample is chosen by recipe id, and storage, the cover record and the UI run as for a generated image. Sample mode never falls back to a paid provider, even when QA has a provider key.
- Keep `SPOONJOY_CSP_MODE=enforce` in QA. QA is the proof environment for the blocking `Content-Security-Policy` header before the same exact source SHA is released to production.
- OAuth callback URLs must include the QA origin for Google/GitHub providers when those providers are enabled in QA. Apple OAuth callback verification remains production-only because the Apple Service ID is registered to the production return URL.
- WebAuthn uses the request origin as RP origin, so QA passkey testing must happen on `https://spoonjoy-v2-qa.mendelow-studio.workers.dev`.

QA verification flow:

```bash
pnpm run qa:preflight
pnpm run qa:migrate
pnpm run qa:seed
CLOUDFLARE_ENV=qa pnpm run build
SPOONJOY_QA_PREFLIGHT_EXPECT_BUILD_CONFIG=1 pnpm run qa:preflight
pnpm run deploy:qa
pnpm run smoke:qa
```

`pnpm run qa:seed` creates a per-run `codex-qa-seed-` user and tears it down by default. `pnpm run smoke:qa` passes `--target-env qa`, creates a `codex-smoke-` user, cleans it from QA D1 with `--env qa`, and verifies the user count returns to zero. Do not run broad production cleanup. Production smoke cleanup must stay narrow to the one disposable `codex-smoke-` account created by that smoke run.

## Cleanup Target Contract

Cleanup commands are dry-run unless their script name ends in `:apply`, and every command pins an explicit script target:

```bash
pnpm run cleanup:local
pnpm run cleanup:local:apply
pnpm run cleanup:remote:qa
pnpm run cleanup:remote:qa:apply
pnpm run cleanup:production
```

Target mapping:

| Command | Target | Mutation scope |
| --- | --- | --- |
| `pnpm run cleanup:local` | `--target-env local` | Read-only local D1 dry-run |
| `pnpm run cleanup:local:apply` | `--target-env local --apply` | Local disposable D1 rows only |
| `pnpm run cleanup:remote:qa` | `--target-env qa` | Read-only QA D1/R2 dry-run |
| `pnpm run cleanup:remote:qa:apply` | `--target-env qa --apply` | Exact validated disposable QA D1 rows and QA R2 objects, after blocker checks |
| `pnpm run cleanup:production` | `--target-env production` | Read-only broad production inspection |

The legacy `pnpm run cleanup:qa` script is a backwards-compatible local alias for `pnpm run cleanup:local`; it still passes `--target-env local`. Production broad cleanup is read-only and `--target-env production --apply` is refused. Production smoke cleanup must remain exact-run cleanup for the one `codex-smoke-` user created by that smoke run.

## Photo Storage

Spoonjoy v2 is hosted on Cloudflare Workers and stores recipe, spoon, and profile photos in the R2 bucket bound as `PHOTOS`. App-facing image URLs should be Spoonjoy `/photos/...` paths served by `app/routes/photos.$.tsx`.

New import, upload, and generated-cover flows must write directly to R2-backed `/photos/...` URLs. Do not add a recurring migration path for retired v1 image-host data; verify production image references with read-only D1 checks before any future cutover-style operation.

## Required Secrets

Set production secrets with `wrangler secret put`:

```bash
wrangler secret put SESSION_SECRET
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put GITHUB_CLIENT_ID
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put APPLE_CLIENT_ID
wrangler secret put APPLE_NATIVE_CLIENT_IDS
wrangler secret put APPLE_TEAM_ID
wrangler secret put APPLE_KEY_ID
wrangler secret put APPLE_PRIVATE_KEY
wrangler secret put OPENAI_API_KEY
wrangler secret put GOOGLE_API_KEY
wrangler secret put VAPID_PUBLIC_KEY
wrangler secret put VAPID_PRIVATE_KEY
wrangler secret put VAPID_SUBJECT
```

Notes:

- `SESSION_SECRET` protects auth sessions and must be high entropy in production.
- Google, GitHub, and Apple OAuth secrets are required for the corresponding OAuth login/account-linking provider. Native Sign in with Apple also needs `APPLE_NATIVE_CLIENT_IDS`, currently `app.spoonjoy,app.spoonjoy.mac,app.spoonjoy.Spoonjoy,app.spoonjoy.Spoonjoy.mac`, so the backend accepts iOS and macOS identity-token audiences after the Apple App IDs are registered. Keep the canonical bundle IDs first; the `.Spoonjoy` IDs are legacy internal-build aliases.
- `OPENAI_API_KEY` enables ingredient parsing and the OpenAI recipe-image provider. Missing local keys fall back to deterministic parsing paths where supported, but production should set the secret before enabling AI-assisted flows.
- To set production's `OPENAI_API_KEY` without a Cloudflare login, set the GitHub `production` environment secret `OPENAI_API_KEY` and run the `Production Image Key` workflow from main. It stores the key, `IMAGE_PROVIDER_PRIMARY=openai` and `IMAGE_PROVIDER_FALLBACKS=gemini` in one new Worker version tagged with the source commit production already runs, deploys that version only if no other version appeared meanwhile, and reports the Worker's secret names and the last 45 days of AI cover outcomes. Its default `report` mode reads the report without changing anything. A plain `wrangler secret put` would deploy an untagged version, which the next Production Deploy refuses.
- `GOOGLE_API_KEY` or `GEMINI_API_KEY` enables Gemini recipe-image fallback. Prefer `GOOGLE_API_KEY` for production unless a provider-specific alias is needed.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` are required for `/api/push/public-key` and web-push subscription flows.
- `SPOONJOY_PUSH_RELAY_KEY` lets the Worker send notifications to the Spoonjoy iPhone, iPad and Mac app through the push relay at `https://spoonjoy-push-relay.mendelow-studio.workers.dev` (`SPOONJOY_PUSH_RELAY_URL` names another, or `off`). Production gets it from the Production Push Relay Key workflow, which stores it in a version tagged like production's own; without it, notifications go to browsers only. See [`push-relay.md`](push-relay.md).
- `SPOONJOY_AZURE_EMAIL_CONNECTION` sends production's account mail (password resets, household invites, report notices, and word that a move-in ended once production has a jobs queue) from `SPOONJOY_EMAIL_FROM`. Without it, the login page has no reset link, households offer invite links but no email invites, and reports reach moderators only through `/moderation`. It is the connection string of `spoonjoy-communication` in the Azure resource group `rg-spoonjoy`, whose verified domain is `mail.spoonjoy.app`: Azure requires a strict (`-all`) SPF record, so mail has its own subdomain and the root domain's records stay as they are. That subdomain has no mailbox, but [mail can fail to arrive when its domain lacks MX records](https://learn.microsoft.com/en-us/azure/communication-services/concepts/email/email-authentication-best-practice), so it has some: they name Cloudflare's mail servers, where only the zone's owner can turn on mail for it.
  - To set or replace it: `az communication list-key -n spoonjoy-communication -g rg-spoonjoy --query primaryConnectionString -o tsv | gh secret set SPOONJOY_AZURE_EMAIL_CONNECTION --env production --repo spoonjoy/spoonjoy-v2`, then run the Production Email Connection workflow, which stores it in a version tagged like production's own. Never use a plain `wrangler secret put`, which would deploy an untagged version.
  - Azure takes [30 messages a minute and 100 an hour](https://learn.microsoft.com/en-us/azure/communication-services/concepts/service-limits#rate-limits-for-email) from the subscription. A refused send is recorded in PostHog as `spoonjoy.email.delivery_failed`. Each cook gets at most five move-in mails an hour, so cap them across all cooks before the `move_in` flag opens to everyone, or 20 accounts could use up the hour that password resets share.
  - Microsoft [retires this service on September 30, 2028](https://learn.microsoft.com/en-us/azure/communication-services/acs-retirement-and-breaking-changes-guide) and may limit it sooner, so mail has to move before then (`BACKLOG.md`). An `EMAIL` `send_email` binding takes over from it once `spoonjoy.app` is a zone in production's Cloudflare account.
- `TWILIO_ACCOUNT`, `TWILIO_KEY`, `TWILIO_SECRET` and `TWILIO_FROM` send the one text that phone numbers on the Android list get ([below](#when-the-android-app-is-out)). None is set yet.
- `POSTHOG_KEY` is optional. When set, it enables server lifecycle telemetry for API v1, legacy API, MCP, OAuth, and Worker error capture. Leave it unset, or set `POSTHOG_DISABLED=true`, to keep server telemetry off.
- Client analytics is built into the Vite bundle only when `VITE_POSTHOG_KEY` is present during `pnpm run build`. Use `VITE_POSTHOG_HOST` for the ingestion host and `VITE_POSTHOG_DISABLED=true` for an explicit client kill switch. These `VITE_` values are public build-time configuration, not secrets. Production Deploy takes the key and the kill switch from the GitHub `production` environment variables of the same names, and stops before changing anything when it has neither.
- Optional ingredient parsing runtime knobs are `INGREDIENT_PARSE_PROVIDER`, `INGREDIENT_PARSE_MODEL`, `INGREDIENT_PARSE_TIMEOUT_MS`, and `INGREDIENT_PARSE_MAX_RETRIES`. The safe default is OpenAI with `gpt-4o-mini`, an 8000ms timeout, and 1 retry.
- Optional recipe-image provider runtime knobs are `IMAGE_PROVIDER_PRIMARY`, `IMAGE_PROVIDER_FALLBACKS`, `GEMINI_IMAGE_MODEL`, and `GEMINI_IMAGE_TIMEOUT_MS`. The safe default is configured providers in `openai,gemini` order with a 30000ms Gemini request timeout; set `IMAGE_PROVIDER_PRIMARY=gemini`, `IMAGE_PROVIDER_FALLBACKS=openai`, and `GEMINI_IMAGE_MODEL=gemini-3.1-flash-image` to route image stylization through Gemini first.

### When the Android app is out

People who asked on `/android` hear once, by email or text. To tell them:

1. If anyone left a phone number, get a number that can send texts and set the four `TWILIO_` secrets: the account's SID, an API key's SID and secret, and the number (`+1...`) or messaging service (`MG...`) that sends. Production's secrets go in on a tagged version, never with a plain `wrangler secret put` (see `SPOONJOY_AZURE_EMAIL_CONNECTION` above). Do this well before, because in the US a number has to be registered first, which can take weeks. Without it, people who left a number stay on the list, each run logs how many there are, and they hear once the secrets are set. A Twilio Verify key can't do this: it only sends sign-in codes.
2. Name Twilio on the privacy page before the secrets go in.
3. In the same pull request as the next step, send `/android` to Google Play, and change the words around its link in household invites (`app/routes/households.$id.tsx` and the invite mail). Until then they say there's no Android app yet.
4. Set `play` in `SPOONJOY_APP` (`app/lib/app-store.ts`) to the Google Play package and deploy. `/get` sends Android phones to the store from then on, and the cron tells 40 people each time it runs, every six hours. It waits three seconds between mails, so password resets still get their share of Azure's 30 a minute.

A mail or text that is turned down is tried again on the next run. One that may have gone out isn't, so nobody hears twice. An address nobody can be reached at is deleted.

### Native kill switches

The Spoonjoy Apple app reads `GET /api/v1/native/config` and leaves alone each feature path the server switches off, so a misbehaving feature can be stopped without a new app build or App Review ([`api.md`](api.md#native-kill-switches)). The switches live in the Worker secret `SPOONJOY_NATIVE_KILL_SWITCHES`, read on every request:

- `none` (or unset): every feature is on.
- A comma-separated list: `cook-session-sync,spotlight-indexing`.
- JSON, to record why: `{"cook-session-sync":"Cook sessions are being repaired"}`.

The features are `cook-session-sync` (cross-device cook progress) and `spotlight-indexing` (the app's Spotlight and App Entity index refresh), listed in `app/lib/native-kill-switches.server.ts` and in spoonjoy-apple's `NativeFeature`. A value the Worker cannot read switches nothing off.

To flip a switch in production, run the `Native Kill Switches` workflow from main. It refuses an unknown feature before changing anything, stores the value in one new Worker version tagged with the source commit production already runs (a plain `wrangler secret put` would deploy an untagged version, which the next Production Deploy refuses), deploys it, and checks that production answers the new switches:

```bash
gh workflow run native-kill-switches.yml --ref main -f mode=set -f switches=cook-session-sync
gh workflow run native-kill-switches.yml --ref main -f mode=set -f switches='{"spotlight-indexing":"Indexing crash in 1.3 (1234)"}'
gh workflow run native-kill-switches.yml --ref main -f mode=set -f switches=none   # everything back on
gh workflow run native-kill-switches.yml --ref main -f mode=report               # read only
curl -s https://spoonjoy.app/api/v1/native/config                               # or read it yourself
```

On QA, set the secret directly: `pnpm exec wrangler secret put SPOONJOY_NATIVE_KILL_SWITCHES -c wrangler.json --env qa --name spoonjoy-v2-qa`.

The answer carries `Cache-Control: public, max-age=60`. The app fetches it in the background at launch and when it comes to the foreground, at most once every 15 minutes. A switch turned off stops the feature in a running app from the next time the feature starts, so it reaches an active device within about 15 minutes of the deploy; a switch turned back on waits for the app's next launch. Saved switches older than 7 days are dropped on the device, so a device that cannot reach the server never keeps a feature off for good.

Every Worker version carries its own secrets, so a rollback to an older version also restores the switches that version was deployed with. After any rollback, in a Production Deploy or by hand, check the switches and set them again if they changed:

```bash
gh workflow run native-kill-switches.yml --ref main -f mode=report   # compare with what you expect
gh workflow run native-kill-switches.yml --ref main -f mode=set -f switches='<the switches you want>'
```

### Feature flags

Unfinished features land on main behind a flag declared in its own file, `app/domains/platform/flags/flags/<name>.ts` (copy one that is there); servers read one with `isFlagOn`, components with `useFlag` (the root loader hands each visitor the flags that are on for them). Every flag is off unless a Worker variable turns it on:

- `SPOONJOY_FLAGS` turns flags on for everyone: `all`, or names separated by commas or spaces. `wrangler.json`'s `env.qa` sets `all`, so shared QA and every Journeys run stack have every flag on; production leaves it unset, so production has every flag off.
- `SPOONJOY_FLAG_USERS` turns flags on for chosen users, for dogfooding: JSON from user id to a list of names or `"all"`, for example `{"<user id>":["meal-planner"]}`. Set it in `wrangler.json`'s `vars` in a pull request, so Production Deploy ships it in a tagged version like any other change.

Names nobody declared are ignored, and a value the Worker cannot read turns nothing on. Removing a flag (its declaration and every read of it) is the last step of its feature.

### CSP Enforcement And Rollback

`SPOONJOY_CSP_MODE=enforce` emits the blocking `Content-Security-Policy` header. QA and production source config intentionally set that value so release owners can prove the exact SHA in QA first, then release the same SHA to production. The policy keeps required runtime sources for fonts, the configured HTTPS `VITE_POSTHOG_HOST` ingestion origin and matching PostHog assets origin, legacy/imported HTTPS images, `data:`/`blob:` images, and the `/csp-report` violation sink.

After deployment, verify public pages, authenticated Photo Studio, OAuth provider starts/callbacks, MCP, and API surfaces return `Content-Security-Policy`, `Reporting-Endpoints: csp-endpoint="/csp-report"`, and `X-Spoonjoy-Worker-Version` for the expected exact SHA. They should not return `Content-Security-Policy-Report-Only` during an enforcing release.

The one-commit rollback changes `SPOONJOY_CSP_MODE` from `enforce` to `report-only` in the affected `wrangler.json` environment. Ordinary push and pull-request CI intentionally remain fail-closed and do not receive break-glass state. An authorized operator must dispatch the CI workflow against the exact rollback branch head; GitHub records the actor, run ID, ref, SHA, and acknowledgement, and every CI job rejects a checkout that differs from that SHA. Dispatch jobs are named `report-only-coverage`, `report-only-workers-coverage`, `report-only-e2e`, and `report-only-advisory`, so they cannot satisfy canonical required checks:

```bash
ROLLBACK_REF=worker/report-only-csp
ROLLBACK_SHA="$(git rev-parse "$ROLLBACK_REF")"
gh workflow run ci.yml --ref "$ROLLBACK_REF" \
  -f source_sha="$ROLLBACK_SHA" \
  -f csp_report_only_break_glass=ACK_REPORT_ONLY_CSP_ROLLBACK
```

After the reviewed rollback commit reaches `main`, run the same exact-SHA authorization on `main`; this is the successful report-only CI run consumed by the production release validator:

```bash
ROLLBACK_SHA="$(git rev-parse origin/main)"
gh workflow run ci.yml --ref main \
  -f source_sha="$ROLLBACK_SHA" \
  -f csp_report_only_break_glass=ACK_REPORT_ONLY_CSP_ROLLBACK
```

Only after that run's `report-only-coverage`, `report-only-workers-coverage`, `report-only-e2e`, and `report-only-advisory` jobs and the exact-SHA Storybook run pass, dispatch the protected production workflow:

```bash
gh workflow run production-deploy.yml --ref main \
  -f source_sha="$ROLLBACK_SHA" \
  -f csp_report_only_break_glass=ACK_REPORT_ONLY_CSP_ROLLBACK
```

The production workflow independently checks the audited CI dispatch before release. Local preflight/deploy commands that inspect the same rollback commit must also run with `SPOONJOY_CSP_REPORT_ONLY_BREAK_GLASS=ACK_REPORT_ONLY_CSP_ROLLBACK`. This path restores `Content-Security-Policy-Report-Only` while preserving nonce behavior and violation telemetry. Remove the break-glass input/env and restore `SPOONJOY_CSP_MODE=enforce` in the follow-up commit.

### Optional PostHog Telemetry

To enable server lifecycle telemetry and error capture:

```bash
wrangler secret put POSTHOG_KEY
```

Configure image-generation email alerts in PostHog, not in Spoonjoy code. Recommended filters:

- `$exception` where `feature = recipe_image_generation`
- `$exception` where `feature = recipe_image_generation` and `provider`, `model`, `errorCode`, `requestId`, or `fallbackAttempted` match the provider failure you want to page on
- `spoonjoy.image_generation.provider_fallback` where `provider`, `model`, `errorCode`, `fallbackProvider`, or `fallbackModel` match recovered provider failures that should still alert
- `spoonjoy.image_generation.skipped` where `reason` is `missing_image_provider_config`, `missing_runner`, or `quota_exhausted` (not `test_account`: a live test's covers are skipped on purpose)

Production Deploy reads `VITE_POSTHOG_KEY` and `VITE_POSTHOG_DISABLED` from the GitHub `production` environment variables and the host from `wrangler.json`. To enable client analytics in a bundle you build yourself, provide these public values without committing the key:

```bash
VITE_POSTHOG_KEY=...
VITE_POSTHOG_HOST=https://us.i.posthog.com
VITE_POSTHOG_DISABLED=
```

## Local `.dev.vars`

For local OAuth or AI testing, mirror the same names in `.dev.vars`:

```bash
SESSION_SECRET=local-dev-secret-change-me
NODE_ENV=development
GOOGLE_CLIENT_ID=your-google-client-id
GOOGLE_CLIENT_SECRET=your-google-client-secret
GITHUB_CLIENT_ID=your-github-client-id
GITHUB_CLIENT_SECRET=your-github-client-secret
APPLE_CLIENT_ID=your-apple-client-id
APPLE_NATIVE_CLIENT_IDS=app.spoonjoy,app.spoonjoy.mac,app.spoonjoy.Spoonjoy,app.spoonjoy.Spoonjoy.mac
APPLE_TEAM_ID=your-apple-team-id
APPLE_KEY_ID=your-apple-key-id
APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----..."
OPENAI_API_KEY=sk-...
GOOGLE_API_KEY=...
GEMINI_API_KEY=
GEMINI_IMAGE_MODEL=gemini-3.1-flash-image
GEMINI_IMAGE_TIMEOUT_MS=30000
IMAGE_PROVIDER_PRIMARY=gemini
IMAGE_PROVIDER_FALLBACKS=openai
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com
POSTHOG_KEY=
POSTHOG_HOST=https://us.i.posthog.com
POSTHOG_DISABLED=
VITE_POSTHOG_KEY=
VITE_POSTHOG_HOST=https://us.i.posthog.com
VITE_POSTHOG_DISABLED=
INGREDIENT_PARSE_PROVIDER=openai
INGREDIENT_PARSE_MODEL=gpt-4o-mini
INGREDIENT_PARSE_TIMEOUT_MS=8000
INGREDIENT_PARSE_MAX_RETRIES=1
```

Basic local app development does not require these values. The app uses safe local fallbacks for sessions and stores uploaded images as data URLs when the `PHOTOS` binding is unavailable.

## Preflight

The locked test toolchain uses `@cloudflare/vitest-plugin` (the supported name for the former
Workers pool), with its Wrangler kept at the existing `4.90.0` pin. Zod is pinned and overridden
to `4.6.6` for GHSA-mrhx-c7xc-m3w5. `patches/zod@4.6.6.patch` removes two annotation tokens from
explanatory comments that Rollup otherwise mistakes for misplaced optimization annotations.
It changes no JavaScript statements or real optimization annotations; the normal build warning
gate remains unchanged. Recheck whether this packaging patch is needed when upgrading Zod.

Run the machine-checkable preflight before production deploys:

```bash
pnpm run deploy:preflight
```

The preflight verifies:

- `wrangler.json` has the Worker entry, `nodejs_compat`, D1 `DB`, and R2 `PHOTOS`.
- `package.json` exposes the expected build, test, e2e, deploy, `deploy:auto`, and preflight scripts.
- `package.json` exposes `smoke:api` for live third-party API/docs/playground drift checks.
- `app/cloudflare-env.d.ts` types the Cloudflare bindings and documented secrets.
- README/deployment docs mention required bindings, secrets, and deploy commands.
- README/deployment docs mention optional PostHog client setup, server lifecycle telemetry, `POSTHOG_KEY`, `POSTHOG_DISABLED`, `VITE_POSTHOG_KEY`, and `VITE_POSTHOG_DISABLED`.
- README/deployment docs mention `SPOONJOY_CSP_MODE`, `Content-Security-Policy-Report-Only`, the one-commit rollback, `SPOONJOY_CSP_REPORT_ONLY_BREAK_GLASS`, and `ACK_REPORT_ONLY_CSP_ROLLBACK`.
- Numbered SQL migrations exist in `migrations/`.
- **Remote D1 migrations**: the preflight invokes `pnpm exec wrangler d1 migrations list DB --remote` and FAILS if any migrations are pending against the remote database. This guards against deploying application code that depends on a schema the remote database has not yet applied (the failure mode that caused the 2026-05-10 `/search` 500 incident).

### Remote check outcomes

| State | Result |
| --- | --- |
| Remote D1 reports no pending migrations | PASS |
| Remote D1 reports one or more pending migrations | FAIL — names of pending migrations are printed |
| Wrangler exits with an auth-keyed stderr (missing login, missing API token, code 10000, etc.) | WARN — preflight does not fail the deploy on missing auth, but the operator must verify manually |
| Wrangler exits non-zero for any other reason | FAIL |
| Wrangler stdout is not parseable as migration status | FAIL |
| Wrangler binary cannot be spawned (`ENOENT`, etc.) | FAIL |

### Skipping the remote check

Set `SPOONJOY_PREFLIGHT_SKIP_REMOTE=1` to skip the remote D1 migration check. The preflight will still emit a WARN line so the skip is visible in CI logs. Use this in:

- CI runs that do not have wrangler credentials.
- Local dev machines without `wrangler login`.
- Smoke runs of `pnpm run deploy:preflight` from sandboxes.

Do not set this in production deploy workflows — the whole point of the check is to catch unapplied migrations before they reach users.

## Production Deploy Flow

`.github/workflows/production-deploy.yml` releases the exact SHA from a successful canonical `main` CI run and also supports an exact-SHA manual `workflow_dispatch`. GitHub Actions releases share one non-cancellable `production-deploy` concurrency group, so those workflow jobs do not mutate Worker traffic or D1 concurrently. Local `deploy:auto`, direct Wrangler, and dashboard operations are outside that lock and are unsupported for production. Main should never sit ahead of production; after merging, verify the GitHub Actions run for the exact merge commit and then smoke the production URL.

The release strategy is source controlled through exactly one top-level `SPOONJOY_RELEASE_MODE` value:

- `atomic-bootstrap` was the initial mode. It deploys the inert CookSession namespace atomically, verifies public convergence, and probes the bootstrap contract. It never creates a 0%/100% split and does not permit manual Worker rollback.
- `atomic-product-activation` was the one-way product activation step (#358, 2026-10-07). It atomically deploys the product-enabled Worker and verifies convergence without the bootstrap probe. A manual rollback dispatch reads the protocol boundary from the first commit that added `workers/cook-session-protocol-v1-boundary` and refuses any target, or current version, that does not descend from it.
- `protocol-v1-canary` is the current checked-in mode, set by the reviewed follow-up to product activation. `SPOONJOY_PROTOCOL_V1_BOUNDARY_SHA` is `7e115e4a6f8d7971f391b8167e42c1e8be350836` and must equal the first Git commit that introduced `workers/cook-session-protocol-v1-boundary`, so the inert bootstrap Worker can never become a rollback target. This mode alone stages a forward release at 0%, smokes the exact candidate, and then promotes it to 100%. Rollback dispatches work in every mode.

Changing phase is a code review event, not a workflow input or shell override. Atomic modes require an empty protocol boundary. Canary mode derives the marker's unique introduction commit from Git history, requires the configured lowercase 40-character SHA to match it exactly, and verifies that both the release and active Worker descend from it before any deploy command runs.

The GitHub workflow requires repository secrets:

- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account that owns D1 `spoonjoy`, R2 `spoonjoy-photos`, and Worker `spoonjoy-v2`.
- `CLOUDFLARE_D1_API_TOKEN`: a dashboard-created account token with only D1 write access. The orchestrator exposes it only to D1 migration, remote-preflight, and production smoke commands that create and remove disposable D1 state.
- `CLOUDFLARE_WORKERS_API_TOKEN`: a dashboard-created account token with only Workers Scripts write and Workers R2 Storage write access. The orchestrator exposes it only to Worker version commands; after a successful release, the deploy job's last step also uses it to keep the rule that aborts unfinished move-in uploads in `spoonjoy-photos` after a day (`scripts/ensure-r2-upload-lifecycle.mjs`).

Build, Playwright, and Git commands receive none of the Cloudflare credentials. Production smoke receives only the D1 token it needs for disposable smoke data; it never receives the Workers token. Do not use a local Wrangler OAuth token for either secret because it is interactive user-session auth, not durable CI auth.

Dispatch production with the exact 40-character lowercase source SHA:

```bash
gh workflow run production-deploy.yml --ref main -f source_sha="$(git rev-parse HEAD)"
```

The workflow runs `scripts/deploy-production-canary.ts` using its checked-in lifecycle environment. Across all modes it:

1. Verifies that `HEAD` is exactly `SOURCE_SHA`, the tracked tree is clean, and records the immutable Git tree hash.
2. Runs local deploy preflight checks while skipping only the remote-migration check, builds without Cloudflare credentials, and rejects tracked build-output changes.
3. Lists every pending remote D1 migration, reads the matching bytes from the immutable release Git tree, records their content hashes, and refuses destructive or non-additive statements.
4. Revalidates the exact pending-name set, tracked tree, and reviewed bytes immediately around apply, then submits all reviewed in-memory SQL values and their migration-ledger inserts as one ordered D1 batch transaction through the Cloudflare query API. Wrangler never reopens a worktree migration file for the mutation. If any statement fails, D1 rolls back the whole batch; an indeterminate network response is still classified as requiring forward repair. After apply, the release requires no pending migration before rerunning the full preflight.
5. Resolves the current production deployment UUID and uses exact `wrangler versions view <id> --json` lookups for source/version provenance before mutation. Recent-version listings are used only to identify the just-uploaded candidate. Outside `atomic-bootstrap`, the release then reads the active production version's source tag and refuses, before any D1 or Worker mutation, unless that commit is the release commit or one of its ancestors, so an automatic release never moves production backwards. An untagged or malformed active tag, or an active commit missing from the release checkout, also refuses. A manual run with an older `source_sha` is therefore refused too; to move production back on purpose, run the workflow with `rollback_version_id`. `atomic-bootstrap` is exempt because the Worker it replaces may predate source tagging.
6. In an atomic mode, deploys once, resolves the source-tagged candidate version, verifies 100% public convergence, and runs the bootstrap probe only for `atomic-bootstrap`.
7. In `protocol-v1-canary`, verifies both current and candidate versions descend from the protocol boundary. It then copies every hashed `build/client/assets/` file into the `PHOTOS` R2 bucket under `release-assets/` with `wrangler r2 object put --remote` (the Workers token's R2 write access), so a tab still running an earlier build can load its chunks after promotion: the Worker serves an `/assets/` miss from that prefix. It then uploads the version, stages the candidate at 0%, and captures the new deployment UUID. While the candidate serves no public traffic, it runs the MCP OAuth smoke against the exact candidate version. It then fetches `/`, `/login`, `/recipes`, `/search`, `/privacy`, `/health` and `/.well-known/oauth-authorization-server` through the `Cloudflare-Workers-Version-Overrides` header, requiring HTTP 200 from the candidate itself, and fetches one hashed `/assets/` file referenced by the candidate's HTML. Last, it checks the candidate CSP. It requires the staged deployment UUID before promotion, then verifies the promoted deployment and public convergence.
8. Restores and verifies the prior version after a canary failure only while the failed deployment UUID is still owned by this release. A restore command error is reconciled against control-plane and public state before it is classified as failed. Atomic post-deploy failures require forward repair because the prior inert/pre-boundary Worker is not a valid rollback target.

The command writes a sanitized `production-release.json` under `mcp-oauth-canary-artifacts/` on success or failure. It records the release mode and strategy, Git tree, exact known Worker identities, reviewed migration names, migration-apply state, and the fact that database rollback is unsupported; it never contains environment values, command output, access tokens, or stack traces. The workflow validates the complete phase/status/provenance tuple before preserving the artifact. A missing, malformed, contradictory, or unexpected artifact is atomically replaced with a sanitized unknown-state artifact rather than being uploaded as evidence.

Each deploy attempt uploads its evidence as its own artifact, `mcp-oauth-canary-artifacts-attempt-<n>` for run attempt `<n>`, and exposes that name as the deploy job's `release_artifact` output. `report-canary` downloads exactly that name, so a rerun after a failed promotion is judged on the attempt that actually ran, not on an earlier attempt's `rolled_back` evidence. A rerun of only `report-canary` reuses the deploy job's output and judges the deploy that ran. A rerun never reuses an earlier attempt's canary: every attempt uploads a new Worker version, stages it, and runs the canary against that exact version before promoting it. The release-target job's superseded check reads the highest-numbered attempt artifact of each successful run, and accepts the older bare `mcp-oauth-canary-artifacts` name only from a run that had a single attempt.

For an intentional Worker rollback in any release mode, manually dispatch the production workflow with the historical `source_sha` and its exact source-tagged `rollback_version_id`. Current `main` tooling resolves both known IDs with exact version lookups, (in `protocol-v1-canary` and `atomic-product-activation`) confirms that both sources descend from the protocol-v1 boundary, stages it at 0% beside the current version at 100%, and inspects the exact rollback candidate CSP through Cloudflare's version override before promotion. A valid enforcing CSP needs no break-glass acknowledgement. A report-only, absent, or weakened CSP requires the exact `ACK_REPORT_ONLY_CSP_ROLLBACK` workflow acknowledgement; unavailable or inconclusive inspection fails closed, restores the prior 100% deployment, and verifies convergence. The workflow never executes scripts from the historical commit, never crosses the protocol boundary once product activation has introduced it, and does not attempt to roll D1 back. In the atomic modes the operator must pick a version whose code still works with the current D1 schema (see the rollback runbook in `DEPLOY.md`). The target must remain within Cloudflare's most recent 100 uploaded versions.

D1 migrations are not Worker-versioned and cannot be rolled back by a Worker traffic change. Automatic releases therefore accept only additive SQL that remains compatible with the prior Worker version. Destructive schema/data migrations require a separately reviewed maintenance plan and must not be sent through `deploy:auto`.

For full deploys with the longer test/typecheck gate:

```bash
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm run deploy:preflight
pnpm typecheck
pnpm test:coverage
pnpm test:e2e
gh workflow run production-deploy.yml --ref main -f source_sha="$(git rev-parse HEAD)"
```

Production release modes and protocol boundaries come only from the checked-in workflow environment; `deploy:auto` does not accept lifecycle arguments. Use the exact-SHA GitHub workflow for production release or rollback. Direct production D1 migration, `pnpm run deploy`, Wrangler deploy, and dashboard traffic changes bypass lifecycle checks and are unsupported. Cloudflare deployment creation has no expected-current compare-and-swap input, so an out-of-band traffic writer can race the supported workflow between an ownership check and mutation; detected UUID changes fail closed, but operationally preventing those writers is part of the release lock. `pnpm run deploy:qa` remains the supported direct QA path.

## Failure Modes

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| OAuth buttons redirect back with `oauthError` | Missing or mismatched OAuth secret/callback config | Re-check provider callback URLs and `wrangler secret put` values |
| Uploaded images work locally but not in production | Missing `PHOTOS` R2 bucket/binding or R2 is not enabled for the deploy account | Enable R2 in the Dashboard, create `spoonjoy-photos`, and verify `wrangler.json` binding |
| Ingredient parsing returns fallback/manual review | Missing or invalid `OPENAI_API_KEY` | Set the secret or keep deterministic fallback behavior |
| Production schema is stale | D1 migrations not applied remotely | Review the pending SQL, then dispatch the exact-SHA production workflow for additive migrations |
| `pnpm run deploy:preflight` fails with "Remote D1 has N pending migration(s)" | Local code references a schema change that has not been applied to remote D1 | Dispatch the exact-SHA production workflow for additive migrations; use a separately reviewed maintenance plan for destructive migrations |
| `deploy:auto` rejects a migration as non-additive | Pending SQL could make the prior Worker incompatible, so automatic rollback would be unsafe | Stop the release and design a staged expand/migrate/contract sequence |
| Candidate smoke or promotion fails | The candidate did not pass the exact-version gate | Confirm `production-release.json` in that attempt's `mcp-oauth-canary-artifacts-attempt-<n>` artifact reports `rolled_back`, then inspect the MCP OAuth smoke artifacts |
| Intermittent 1102 / "Worker exceeded CPU time limit" on SSR routes | Worker Free CPU headroom is too close to React Router SSR + Prisma/D1 render cost | Reproduce with `wrangler tail`, then either reduce the hot route's server work or move the Worker to a paid plan before setting `limits.cpu_ms` |
| Sessions reset across deploys | Missing/rotating `SESSION_SECRET` | Set a stable high-entropy production secret |
