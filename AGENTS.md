# AGENTS.md: Spoonjoy

Spoonjoy is Ari's recipe app, built with React Router 7 on Cloudflare.[^stack]

**Start here:** run unit tests with `pnpm test --run`, validate app behaviour through the `Journeys` workflow in CI ([Validation](#validation)), and publish with `gh ouro-pr` ([Merging pull requests](#merging-pull-requests)).

## Merging pull requests

Follow ourostack's shared [PR merge rule](https://github.com/ourostack/.github/blob/main/agents/prs-merge-within-30-minutes.md). Finish, review and validate on your branch first, then publish with `gh ouro-pr`, which turns auto-merge on so green means merged. When a PR here shows on the [PR clock](https://github.com/ourostack/.github/issues?q=is%3Aissue+is%3Aopen+label%3Apr-clock), act on it now: merge it if green, fix the cause if red (file an issue before any rerun), rebase it if conflicted, or close it with a reason if it isn't going anywhere.

**Unfinished features ship behind a flag**, each in its own file `app/domains/platform/flags/flags/<name>.ts`: off in production, on in QA (`SPOONJOY_FLAGS`), on for chosen users (`SPOONJOY_FLAG_USERS`); deleting that file is the feature's last step.[^flags]

## Interfaces follow Ouro UI

**[Interfaces follow Ouro UI](https://github.com/ourostack/.github/blob/main/agents/interfaces-follow-ouro-ui.md).** Build screens from Ouro HX, declare agent doors once with `ouro-actions` and check them with the Ouro AX X-ray in CI, take Ouro from its release tags (never copied by hand; enforced: the design-system hygiene test) and stay within a day of them, and fix what Ouro lacks in Ouro first.

**[Privacy notices and terms](https://github.com/ourostack/.github/blob/main/agents/privacy-and-terms.md).** Read it before you write or change a policy: lasting promises and kinds of data, short, and never more privacy than there is, so people rarely have to hear that it changed.

<!-- ouro-ui:bar -->
**The bar, for people and agents alike** ([design craft](https://ui.ouroboros.bot/docs/design-craft/#the-bar)): would the people who made the Mac and the iPhone ship it? Whenever you scope or design something a person or an agent meets (a screen, a menu, a setting, a command, an action, a tool, a line of output):

1. Start from the jobs people do, in their words. Read a reference product's items, a service's functions or an API's fields as evidence of jobs, never as the list to build.
2. Make the first cut restraint: for each thing, name the job it serves and ask what breaks if it goes; if nothing does, leave it out and say why. Give each job one way in, not one per item or function, and extend the one that exists before adding another.
3. Build what is left well, the basics people use daily among it, for the person and for agents, with a result that says what it did.
4. Write how fresh people or fresh agents doing a real job will prove it, and rerun them after each small change.
5. Before you show a scope or design, follow the [`the-bar` skill](.agents/skills/the-bar/SKILL.md): a fresh agent that didn't write it checks every item against these steps, and you fix what it finds.
6. Never write a page's own layout: start from [Ouro UI's start](https://ui.ouroboros.bot/docs/installing/#start-a-new-app), whose page brings its column, margins and type, and give it your brand through tokens. Before you open a pull request, run [Ouro check](https://ui.ouroboros.bot/docs/guardrails/#the-screen-check) on every page you touched, at a phone's sizes first, and fix what it finds instead of waiving it.

**Asked to create a new app, site or service, separate from this repository's own?** Open [what a new app starts with](https://github.com/ourostack/.github/blob/main/agents/new-app-stack.md) before you answer. In your first reply, name the choices it lists and say which of them, if any, it marks as still open, even if you also have to ask what the app does or where it goes; leave out only the parts you know it won't have. A new app doesn't take this repository's stack by default. Running, changing or splitting up what is already here isn't a new app.
<!-- /ouro-ui:bar -->

## Backlog

Check [`BACKLOG.md`](BACKLOG.md) for known issues and planned work before making changes.

## Stack

- **Framework**: React Router 7, with routes listed in `app/routes.ts`[^stack]; add a new route, and its `WEB_ROUTE_MANIFEST` entry, in its context's `app/route-config/<context>/routes.ts` and `web-routes.ts`, which those spread in[^route-config]
- **Platform**: Cloudflare Workers and D1
- **Database**: Cloudflare D1 locally (through the Cloudflare Vite plugin, stored in `.wrangler/`) and in production (via Prisma)
- **Language**: TypeScript
- **Styling**: Tailwind CSS 4[^stack]
- **Testing**: Vitest, Testing Library and `@faker-js/faker`
- **Icons**: Lucide React

Prefer Cloudflare services when possible.

## Validation

Spoonjoy is built for agentic developers end to end, and so is its validation.

- **Validate app behaviour in CI, against QA.** The `Journeys` workflow (`.github/workflows/journeys.yml`) gives each run its own QA stack (`scripts/qa-run-scope.mjs`): a Worker `spoonjoy-v2-qa-run-<run>-<attempt>` at its own workers.dev URL, with its own cook-session Durable Object, and its own D1 `spoonjoy-qa-run-<run>-<attempt>`, created empty and migrated from the branch's `migrations/`, in production mode.[^qa-run] Runs share only QA's R2 bucket (`spoonjoy-photos-qa`) and rate-limit namespaces, so runs go side by side. A run's database starts empty rather than as a copy of shared QA (D1 can't export the FTS5 search table), so a branch's migrations reach shared QA only after they merge.[^qa-run] Each run deploys there, seeds it, runs the journeys in `e2e/journeys/` on iPhone WebKit and desktop Chrome, and deletes its stack before it ends; each run's start and the hourly `QA Run Sweep` workflow delete any run stack older than three hours, and fail when more than 100 run Workers exist.[^qa-sweep] Each run's job summary counts its Cloudflare API requests.[^cf-requests] A newer push cancels its pull request's run in progress; other runs finish.[^journeys-concurrency] On a pull request, `scripts/journeys-scope.mjs` sizes the run: no suite for Dependabot, or when only documentation, unit tests or other workflows change; only the affected journey specs, a sign-in and round-trip smoke set and, when app code changed, the HX census, when only app code (`app/`, `stories/`, `public/`) or journey specs change, and none of it is app-wide (`app/root.tsx`, `app/routes.ts`, `app/entry.*`, `app/styles/`); otherwise, or with the `visual` label, the full suite.[^journeys-scope] The merge queue runs every part of the full suite; a pull request runs only part 1 unless it changes a journey spec or is labelled `journeys-full` (then re-run).[^journeys-parts] The shared QA Worker `spoonjoy-v2-qa` (D1 `spoonjoy-qa-2`) mirrors main: the workflow deploys main there after main's journeys pass, if that commit is still main's tip, and native journeys and the QA Image Cover Smoke workflow run against it.[^shared-qa] QA, a run's Worker included, makes AI covers from sample images in QA's photo bucket instead of a paid generation call (`IMAGE_PROVIDER_PRIMARY=sample` in `wrangler.json`'s `env.qa`), and no journey asserts on one.[^sample-covers] Don't run the app, `wrangler dev` or Playwright locally to check behaviour: it isn't the real stack. Run unit tests locally for a fast red/green loop.
- **Test outcomes, not renders.** A step passes only when its result survives a reload or shows up on another page. Tag a test that changes data `@mutates`, and call `verifyAfterReload` in it. `pnpm run check:journeys` enforces this and also forbids retries, clicks inside loops, array callbacks or `toPass`, assertions inside `if`, and skipped, `fixme`, `fail` or `only` journeys.[^journey-rules] Treat a flaky journey as a failing one, and a skipped journey as a hidden failure. A journey's expectation waits up to 15 s, because a run's fresh D1 database and cook-session object sometimes hold a call for several seconds, and a page load whose connection was reset before any answer is loaded once more; neither lets an error answer or a wrong page pass.[^journey-waits]
- **Use QA's permanent personas**, seeded by `scripts/seed-qa-kitchen.mjs`: `qa_kitchen_chef` (recipes, cookbooks, shopping list), `qa_kitchen_friend` (public recipes to search, save and fork) and `qa_kitchen_newbie` (empty). Their passwords are regenerated on each run and never stored; CI signs in with them.[^persona-passwords] Add the data a journey needs to the seed rather than creating it ad hoc. QA (`spoonjoy-v2-qa`) has no `OPENAI_API_KEY`, so shopping-list items are parsed by the built-in fallback parser, and `shopping-list.journey.ts` asserts that parser's exact output ("2 lemons" is 2 whole, "salt" needs review).[^qa-parser] If that secret is ever added to QA, update those expected values.
- **Give a data-changing journey a per-run scratch user's stored session, not `/signup`.** QA's `AUTH_IP_RATE_LIMITER` (`wrangler.json`'s `env.qa`) allows 100 sign-in/sign-up attempts a minute per IP, shared across the whole run (and across concurrent runs on the same runner IP), raised from production's 20 for CI's shared GitHub-hosted runner IPs (see `docs/deployment.md`'s Dedicated QA Environment section).[^auth-limit] `scripts/seed-qa-kitchen.mjs` also creates one scratch index per file in `e2e/journeys/scratch/`, each as two throwaway accounts: a base account (`codex_e2e_s_<token>_<n>`) and a desktop twin (`codex_e2e_s_<token>_<n>d`), in the `codex-e2e-*` / `codex_e2e_*` disposable namespace that `scripts/cleanup-local-qa-data.mjs` removes and `--rotate` invalidates.[^scratch-users] Names are unique per run, so runs never collide.[^scratch-users] Each index's file, `e2e/journeys/scratch/<n>-<area>.setup.ts`, signs its two accounts in once and stores their sessions; a data-changing journey uses `scratchStorageStatePath(n)` from `support/personas.ts` for `test.use({ storageState: ... })`.[^scratch-sessions] The iPhone and desktop projects run at the same time, so a journey whose two devices must not share one account uses `test.use({ storageState: scratchStorageStateForProject(n) })` instead: the base account on iPhone, the desktop twin on desktop Chrome.[^scratch-sessions] Give each journey area its own scratch index, so two journeys never race on the same account. The files in `e2e/journeys/scratch/` are the assignment table: a file's name and first line name its area and journey files. A new journey file takes its area's index; a new area adds the next numbered file, and the seed counts the files.[^scratch-files]

  Cook progress is data too: on QA a signed-in cook's checklist, scale and step live in their account (cook-session sync, `COOK_SESSION_PROTOCOL=v1`).[^cook-sync] So a journey that changes progress uses its own scratch cook, resets that cook's progress with `support/cook-progress.ts` first (passing the cook's user id from `scratchForProject(n, testInfo.project.name)`, because cookie callers must name their user in `X-Spoonjoy-Cook-User`), and leaves the personas' progress alone. The reset's request shapes (`support/cook-progress-requests.ts`) also run against the real Worker in the Workers test lane.

  The New user journey (`new-user.journey.ts`) signs up through `/signup`, and so does `cooking.mobile.journey.ts`'s throwaway user (`support/sign-up.ts`).[^signup-journeys] A test keeps the run's sign-ins (3 personas, 2 per scratch file and the journeys' own, counted in `e2e/journeys/support/scratch-budget.ts`) within three quarters of QA's limit of 100 a minute.[^sign-in-budget]
- **Type passwords in journeys only as `Secret` values, with `fillSecret(locator, secret)`** (`e2e/journeys/support/secret.ts`). Playwright titles `fill()`/`type()` steps with the typed value and prints a failed `toHaveValue()`'s expected value, and the journeys report and job log are public. A `Secret` is not a string, so those calls don't typecheck (`tsc -p tsconfig.e2e.json`, part of `pnpm run typecheck` and also run by the Journeys workflow before it touches QA), and it prints as `[redacted]`.[^secret] Credentials come in as Secrets through `parseCredentialsJson`, throwaway users through `createDisposableJourneyUser`, new passwords from `Secret.generate()`; `pnpm run check:journeys` fails any other raw password source (rule `secret-boundary`) and any `fill()`/`type()`/`pressSequentially()` into a password field (rule `no-password-field-fill`).[^secret-rules] `scripts/sanitize-journey-traces.mjs` redacts password values from trace DOM snapshots and page snapshots (`error-context.md`) before upload.[^sanitize]
- **Turn a bug into a failing journey step first**, then fix it. Read failures from the workflow's `journeys-report` artifact (traces, video, screenshots).
- **Coverage is not validation.** The unit-coverage rule below still applies, but green coverage says nothing about whether a user can use the app.

### The HX census

The census measures, page by page and state by state, how many of the controls a person can reach are not yet Ouro HX controls. It is HX's own kit, `ouro-census`, installed from the release tag under `e2e/ouro-census/` like any HX item and pinned to the tag's bytes by the design-system hygiene test, which the coverage job runs on every pull request; Spoonjoy owns the list of journeys and the baseline.[^census-kit]

- **What it is.** `e2e/journeys/support/hx-census.ts` lists the routes in `app/routes.ts` that render a page on a GET, as the persona who sees it (`signed-out`, `chef`, `friend` or `newbie`; dynamic segments use the QA kitchen seed: Lemon Herb Rice, its steps, the Weeknight Dinners cookbook, `qa_kitchen_chef`), plus a state for each dialog, menu, sheet, popover and disclosure on it; `pnpm run check:journeys` fails when a journey visits a page the list lacks.[^census-coverage] Page entries skip the shared shell; the `shell-*` journeys count it.[^census-shell] A state's `action` only opens things. Routes whose GET renders nothing (OAuth redirects and callbacks, probes, images, feeds, APIs, layouts) are not pages.
- **What it measures.** `hx-census.journey.ts` hands the list to the kit's `censusTests`, which loads each state fresh on both device projects, fails unless the page stayed at the journey's `path` (path and query; a redirect, such as a signed-out visit to a signed-in page landing on `/login`, would measure some other page), waits for hydration and finite animations, and records the exact multiset of visible controls.[^census-page] A control's identity is its role, normalized accessible name, `data-ouro-control` and `data-ouro-part` (or `-`) and context: the nearest landmark, dialog or named group or region, else the nearest `data-testid`, never its position (`button "Save" [-/-] in dialog "Save to cookbook"`).[^census-identity] A relative time ("2 minutes ago") or a calendar date in a name becomes `<relative time>` or `<date>`, since those depend on when the run happened.[^census-identity]
- **The baseline.** A state's multiset must equal `e2e/ouro-census/census.baseline.json` exactly: an added, removed, renamed, re-marked or duplicated control fails with a diff, and a state missing from the baseline fails with "no baseline".[^census-baseline] The Journeys workflow uploads the merged census of each run that ran the census as the `ouro-census-actual` artifact, pass or fail.[^census-upload] To accept a change, run `pnpm census:update <run-id>` (it downloads that artifact with `gh run download`; a local `census-actual.json` path works too) and commit the baseline, so each change is a reviewed diff. Keep the census deterministic, so that two runs of the same commit record the same multisets: measure a page that lists run-specific data (this run's scratch users, whose names carry the run's token, or anything another journey creates) in a state that cannot show it, as the census measures `/search?q=hxcensusnomatch` rather than the empty `/search` that browses the newest recipes. Before baselining new journeys, compare two runs of the same commit with `pnpm census:compare <run-id> <run-id>`; it names each project, journey and state whose multisets differ.
- **Enrolment and the ratchet.** An enrolled journey fails on a control without a marker, or with a marker naming a component not installed under `app/components/ouro/`.[^census-enrolled] An unenrolled journey's unmarked count may only fall, state by state on each project, so a fall in one state never pays for a rise in another: `pnpm census:update` refuses a rise unless you pass `--allow-regression "<reason>"`, which the baseline records under `$allowedRegressions` until the next update that raises nothing.[^census-ratchet] Review treats an allowed regression as a finding. A journey or state new to the baseline is measurement, not a rise. The update refuses to drop a project, journey or state the baseline has unless `--remove <journey>` or `--remove <project/journey/state>` names it and `--remove-reason "<reason>"` says why (a renamed journey or state is a drop plus a new one), and records each removal under `$removed`.[^census-remove] A renamed journey carries its count: the new one may not hold more unmarked controls than the one it replaces without `--allow-regression`.[^census-rename]
- **It runs first.** The census reads the seeded kitchen before the other journeys change QA data, so the workflow runs `pnpm run test:journeys:census` alone (report in `hx-census-report/`, results in `hx-census-test-results/`, both in the `journeys-report` artifact), then `pnpm run test:journeys:after-census`.[^census-first] Each census worker writes `hx-census/census-expected.json` (each journey and state in the census list, which each project must record) and `hx-census/census-actual.<project>.<worker>.json`, and the kit's `census-merge.mjs` merges them, failing, and writing nothing, on a journey or state recorded twice or on a project that does not record exactly the expected states.[^census-merge]
- **New pages join it.** `pnpm run check:journeys` fails (rule `census-missing-page`) when a `*.journey.ts` visits a page the census lacks. It reads each `.goto(...)` whose argument is a string, a template or a `const` declared once in the file, starting with a literal `/` (other interpolations are wildcards), matches it to `app/routes.ts` as React Router ranks routes, and requires that route among the census's `path:` routes.[^census-coverage] It does not read pages reached by clicking, so add their states by hand.

## Project Structure

```
app/
├── domains/         # Bounded contexts; new code goes here (docs/domains.md, checked by pnpm lint)
├── routes/          # Route modules (loaders, actions, components)
│   ├── api.v1.$.ts  # REST API (/api/v1)
│   └── mcp.tsx      # MCP server endpoint (/mcp)
├── components/      # Shared React components
├── lib/             # Utilities and database client
│   ├── mcp/         # MCP protocol, auth and tools
│   ├── db.server.ts # Prisma client setup (D1 adapter)
│   └── session.server.ts
├── styles/          # Tailwind CSS entry
└── root.tsx         # Root layout

e2e/
└── journeys/        # Journeys that validate the app in CI (see Validation)

test/
├── utils.ts         # Test helpers (faker-based data generators)
├── setup.ts         # Vitest setup
└── *.test.ts        # Test files

prisma/
└── schema.prisma    # Database schema
```

The API is documented in [`docs/api.md`](docs/api.md), and the MCP server and its connector in [`docs/claude-connector.md`](docs/claude-connector.md).

## Development Commands

```bash
pnpm test --run    # Run unit tests once (plain `pnpm test` watches and never exits)
pnpm run test:ui      # Vitest UI mode
pnpm run test:coverage # Unit test coverage report
pnpm run typecheck    # Type-check the code
pnpm lint             # oxlint; hits may only fall (oxlint.baseline.json)
pnpm run build        # Production build, to check the app compiles
```

## Work Suite Autopilot

### Default Planning/Execution Workflow
- Plan before coding: with the work-suite skills, `$work-planner` writes the planning doc and turns it into a doing doc, and `$work-doer` carries the doing doc out unit by unit. Without them, write the plan in the task's doc first.
- Call `$work-planner`/`$work-doer` again on each turn where that behavior is required.

### Human Gates Are Waived By Default
- Do not stop for human approval at planning or doing gates unless the user explicitly asks for a human review checkpoint.
- Do not self-approve. When planner/doer needs approval, use unbiased sub-agent reviewers as the approval gate.
- Use harsh reviewer sub-agents by default for plans, doing docs, implementation review, design review, test review, and merge readiness.
- Ask the human only for true human-only blockers: credentials, billing/subscription changes, private account actions, unavailable hardware, secrets, destructive production operations with no safe staged path, or product decisions the user has not already delegated.

### Full-Moon Completion Standard
- When a task scope is accepted, carry it through to complete, validated implementation. Do not defer known required work just because it is large, cross-cutting, or would require multiple PRs.
- Prefer many atomic PRs over a partial finish. Keep working until every required follow-up is either completed or blocked by a true human-only blocker.
- Use stay-in-turn/autopilot patterns for long-running work such as CI, deploys, multi-PR chains, audits, and validation loops.
- Use sub-agents as implementors and reviewers where parallelism improves completeness or quality.
- If an autopilot/support skill needed for this workflow is unavailable, install or update it from `ouroboros-skills` before falling back.

### Final Response Gate
- Never send a final completion response while an implementation PR is merely open. Keep an accepted coding task open until every required PR is merged or an explicit human-only blocker prevents merging.
- Before final response, verify the merged commit's required checks, deployment workflow, and production/QA smoke path appropriate to the change. If deployment is not required for the change, say why in the final response.
- Before final response, clean task-owned remote branches, local branches, worktrees, temporary smoke artifacts, and disposable smoke data. Leave unrelated user or other-agent work untouched.
- If a repository disables the preferred merge strategy, use the next enabled PR merge strategy and continue through the same post-merge verification and cleanup gate.
- If any part of merge, deploy, smoke, or cleanup is blocked by a true human-only blocker, state the exact blocker and leave clear continuation instructions. Do not treat an open PR as a completed handoff.

## Code Style

### File Naming
- Route files: `kebab-case.tsx` (e.g., `recipes.$id.edit.tsx`)
- Components: `PascalCase.tsx`
- Utilities: `camelCase.ts` with `.server.ts` suffix for server-only code

### Building with Ouro HX
- Spoonjoy is the reference app for Ouro HX: read [`docs/building-with-ouro-hx.md`](docs/building-with-ouro-hx.md) before changing UI. It covers installing HX from a release tag, theming through tokens, composing HX directly rather than through local wrappers, and what to do when HX lacks a component (add it to HX first; mark app code waiting on an unreleased item with `TODO(ouro-hx: <item>)`).
- Install, typecheck and test write `app/generated/ouro-provenance.json`, as does each CI job that installs without scripts, (served at `/ouro-provenance.json`, read by X-ray's Source links); Git ignores it, so pull requests don't carry it.[^provenance-install] After changing which files a page imports, run `pnpm provenance:generate`.

### Declared actions
- `actions/spoonjoy.actions.mts` declares Spoonjoy's actions once with Ouro UI's one action model (`defineAction`, vendored under `tools/ouro-actions/`). `actions/generated/` holds what it generates: the MCP and WebMCP tools, the web control's props, and the App Intent and Reins Swift that spoonjoy-apple vendors. Change the declaration, run `pnpm actions:generate`, and commit the folder; never edit a generated file. CI's generated-contract check (`pnpm run verify:clean:generated-contract`) runs `pnpm actions:check`, and a unit test fails when the MCP server's tools differ from the declarations.[^actions]
- Every MCP tool is declared, in its area's file beside `actions/spoonjoy.actions.mts` (`shopping.mts`, `recipes.mts`, `access.mts` and so on), and its operation in `app/lib/spoonjoy-api.server.ts` spreads `declaredOperation("<id>")`.[^actions] A new tool is declared first; the unit test fails on any tool the declarations don't serve.[^actions]
- A person-only action such as `approve_agent_connection` has no agent door: MCP doesn't list it, and a call to it gets its typed refusal.[^actions-refusal]

### The HX source rule
- Anything reusable in Spoonjoy is an Ouro HX component, installed under `app/components/ouro/**` (grow HX when it lacks one). The rule is HX's own kit, `ouro-source-rules`, installed from the release tag like any HX item as `scripts/ouro-source-rules.mjs` and pinned to the tag's bytes.[^source-rules-kit] It reads app code with the TypeScript compiler API and the app's stylesheets with PostCSS, and finds the controls still built by hand: raw `<button>`, `<a>` (and React Router's `Link`), visible `<input>`/`<select>`/`<textarea>`, `<details>`/`<summary>`, `contentEditable`, positive `tabIndex`, interactive `role=`, click/key/pointer/touch handlers on plain elements, any `data-ouro*` attribute, elements from other UI-control libraries, and control-state styling (`focus:`, `active:`, `aria-pressed:`, `data-[state=open]:` and the like in a `className`, or such selectors on `.sj-*` classes and `[data-sj-*]` hooks in `app/**/*.css`). Hidden inputs, HX calls, the anchor HX `Link` renders through `OuroProvider` and hover-only decoration are exempt. Read the kit's header comment in `scripts/ouro-source-rules.mjs` for the categories.
- Hand-rolled controls are counted where they are used too: each JSX use of an imported app component that is offending is a `uses-hand-rolled-control` at the call site, followed to a fixed point across files, so a wrapper cannot launder a control.[^source-rules-wrapper]
- Spoonjoy's settings are `ouro-source-rules.json`: it reads `app/`, skips the HX installs and `app/lib/generated/`, and its stylesheet hooks are `sj`. Each offender is a fingerprint (`file::component::category::tag::type,name,aria-label,role`, no line numbers), and the scan must equal `ouro-source-rules.baseline.json` exactly.[^source-rules-baseline] `pnpm hx:source-rules` checks. A new offender fails: use an HX component instead. A fixed one fails until you run `pnpm hx:source-rules --write-baseline`.
- **The ratchet.** On every pull request CI runs `pnpm hx:source-rules --base <base commit>`: no fingerprint may rise against the base's baseline unless the new baseline lists it under `allowedRegressions` with a reason and the `count` it permits, and the settings may only widen the scan (the base's own `ouro-source-rules.json` names its baseline).[^source-rules-ratchet] An entry belongs to the pull request that adds it: one already on the base is stale and allows nothing.[^source-rules-stale] Record a real rise with `pnpm hx:source-rules --write-baseline --base origin/main --allow-regression "<reason>"`; review treats it as a finding. When the base has no baseline yet, the ratchet is skipped.[^source-rules-first]

### Claims
- A factual sentence on a Spoonjoy surface is a claim: it carries the primary source it comes from and a check that it still holds, so the next agent can trust it without rebuilding the proof. The checker is HX's `lib-claims` (`app/lib/ouro/claims-check.mjs`, with `claim()` in `app/lib/ouro/claims.ts`), installed from the release tag like any HX item, and `claims.config.json` names the surfaces: this file, `README.md`, `docs/building-with-ouro-hx.md`, `/llms.txt` and the Test Kitchen and provenance pages.[^claims-surfaces]
- In Markdown, cite with a footnote (`[^id]` and `[^id]: <source> verify:<check>`) or a source link titled with its check. In app copy, wrap the text in `claim(text, { source, verify })`. Read [HX's claims guide](https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/docs/guides/claims.md "verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/docs/guides/claims.md)") for the sources and checks it takes. When a sentence cannot be sourced, correct it or remove it; don't reword a claim only to get past the check.
- `pnpm run claims:check` lints the surfaces and runs the claims' checks. The merge queue's coverage job runs it, and on a pull request `pnpm run claims:pr` (in unit-changed) also runs the ratchet against the base commit and lints the title and body: an entry `claims.config.json` adds (an allowed sentence, a surface, a required test) needs a reason and a mention in the pull request's description.[^claims-ci] After citing a new address, run `node app/lib/ouro/claims-check.mjs lint --network <file>` and commit `claims-urls.json`.

## Testing

### Philosophy
- **Cover every line, branch, function and statement.** The coverage job fails below 100% of each.[^coverage] Test every edge case: valid, invalid, boundary, null, empty and error paths.
- **Treat warnings as errors.** CI runs its commands through a warning gate that fails a command when it prints a warning.[^warnings] Fix each warning before committing.

### Conventions
- Test files live alongside or in `test/` directory
- Use faker-based helpers from `test/utils.ts` for test data
- Use `getOrCreateUnit()` and `getOrCreateIngredientRef()` for idempotent data setup
- Clean up test data properly to avoid constraint violations

### Test Helpers (test/utils.ts)
```typescript
createTestUser()        // Unique user data
createTestRecipe(chefId) // Unique recipe data
createUnitName()        // Unique unit name
getOrCreateUnit(db, name)       // Idempotent unit
getOrCreateIngredientRef(db, name) // Idempotent ingredient
```

### Running Tests
```bash
pnpm test --run    # Run once and exit
pnpm test             # Watch mode, for a person at a terminal
pnpm run test:coverage # With coverage
```

### Disposable Data Hygiene
- Don't leave agent-created recipes, users or cookbooks in QA or production outside the `qa-kitchen` personas. Throwaway users use the `codex-e2e-*` / `codex_e2e_*` naming so cleanup can find them.
- The native (spoonjoy-apple) Journeys workflow creates its own `codex-native-*` / `codex_native_*` accounts per run; `scripts/cleanup-local-qa-data.mjs` leaves those alone while young so a concurrent native run is not swept mid-flight, then removes an account and everything it owns once it is at least 3 hours old.[^native-accounts]
- The `Journeys` workflow runs `pnpm run cleanup:remote:qa:apply` after its journeys.[^qa-cleanup]
- The `QA Data Cleanup` workflow sweeps shared QA daily, removing only disposable accounts (native ones included) created more than 6 hours before the run started (`--older-than-hours 6 --as-of <start>`), so an account a run is still using stays.[^qa-daily-cleanup]
- `scripts/smoke-live.mjs` cleans its disposable user by default; pass `--keep-smoke-data` only when the human explicitly asks to preserve debugging data, and remove that data before the task is done.

## Git Workflow

### Agent Branch Setup
- Work should happen on an agent-scoped branch whose first path segment identifies the active agent (for example, `<agent>/<task-slug>`).
- If the current branch is `main`, detached, or otherwise not agent-scoped, the agent has authority to create or switch to an appropriate agent-scoped branch without human approval.
- Choose the branch from the active agent identity and current task context. Ask the human only if automatic branch setup fails or if multiple valid agent identities are genuinely ambiguous.

### Atomic Commits
- **One commit per file** (or logical unit of work)
- **Keep GitHub in sync**: run `git push` after every commit
- **Clear commit messages**: `"[action] [what] in [filename]"`
  - Example: `"Replace db.unit.create with getOrCreateUnit in recipe.test.ts"`

### Commit Message Format
```
feat: add shopping list checkoff functionality
fix: resolve unique constraint in user tests
refactor: extract ingredient helper to utils
test: add coverage for cookbook CRUD operations
```

## When You're Done

Tell Slugger (the Ouroboros agent):

```bash
ouro msg --to slugger "Done: [brief summary of what was accomplished]"
```

Include this only after the Final Response Gate is satisfied.

## Common Gotchas

1. **Databases**: The app uses D1 through `@prisma/adapter-d1`; unit tests use SQLite (`test.db`).

2. **Foreign key constraints**: When deleting test data, delete in correct order (children before parents).

3. **Unique constraints**: use unique suffixes (faker alphanumeric) for test data to avoid collisions.

4. **Canonical domain**: Spoonjoy's canonical domain is `spoonjoy.app`; do not assume ownership of `spoonjoy.com`.

5. **Whose account is it?** Run the [account lookup](docs/analytics-privacy.md#account-activity) before you ask a person.

## Key Files to Know

- `app/lib/db.server.ts` — Database client setup
- `app/lib/session.server.ts` — Auth session handling
- `prisma/schema.prisma` — Data models
- `test/utils.ts` — Test data helpers
- `vitest.config.ts` — Test configuration
- `wrangler.json` — Cloudflare deployment config

[^qa-run]: scripts/qa-run-scope.mjs verify:fileLine(scripts/qa-run-scope.mjs, /export const RUN_WORKER_PREFIX = "spoonjoy-v2-qa-run-";/) verify:fileLine(scripts/qa-run-scope.mjs, /export const RUN_DATABASE_PREFIX = "spoonjoy-qa-run-";/) verify:fileLine(scripts/qa-run-scope.mjs, /its own D1 database, `spoonjoy-qa-run-<run id>-<attempt>`, created empty and migrated from/)
[^qa-sweep]: scripts/qa-run-scope.mjs; .github/workflows/qa-run-sweep.yml verify:fileLine(scripts/qa-run-scope.mjs, /export const STALE_AFTER_MS = 3 \* 60 \* 60_000;/) verify:fileLine(scripts/qa-run-scope.mjs, /export const MAX_RUN_WORKERS = 100;/) verify:fileLine(.github/workflows/qa-run-sweep.yml, /cron: "41 \* \* \* \*"/)
[^cf-requests]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /count-cloudflare-requests\.mjs summary .* \| tee -a "\$GITHUB_STEP_SUMMARY"/)
[^journeys-concurrency]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/)
[^journeys-scope]: scripts/journeys-scope.mjs verify:fileLine(scripts/journeys-scope.mjs, /export const SMOKE_SPECS = Object\.freeze\(\["e2e\/journeys\/sign-in\.journey\.ts", "e2e\/journeys\/round-trips\.journey\.ts"\]\);/) verify:fileLine(scripts/journeys-scope.mjs, /export const AFFECTED_PATHS = Object\.freeze\(\[\/\^app/)
[^journeys-parts]: scripts/journeys-scope.mjs verify:fileLine(scripts/journeys-scope.mjs, /export const BOTH_PARTS_LABEL = "journeys-full";/)
[^shared-qa]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /name: deploy main to shared QA/) verify:fileLine(.github/workflows/journeys.yml, /The shared QA Worker \(spoonjoy-v2-qa, D1 spoonjoy-qa-2\) mirrors main/)
[^sample-covers]: wrangler.json; scripts/qa-run-scope.mjs verify:fileLine(wrangler.json, /"IMAGE_PROVIDER_PRIMARY": "sample"/) verify:fileLine(scripts/qa-run-scope.mjs, /QA makes covers from the sample images in QA's photo/)
[^journey-rules]: scripts/check-journey-rules.mjs verify:fileLine(scripts/check-journey-rules.mjs, /"no-retry-config" \| "no-click-in-loop" \| "no-assertion-in-if" \| "no-skipped-journeys" \| "mutation-needs-reload-check"/)
[^journey-waits]: playwright.journeys.config.ts; e2e/journeys/support/app-ready.ts verify:fileLine(playwright.journeys.config.ts, /expect: \{ timeout: 15_000 \},/) verify:fileLine(e2e/journeys/support/app-ready.ts, /export async function loadAgainAfterTransportFailure/)
[^persona-passwords]: scripts/seed-qa-kitchen.mjs verify:fileLine(scripts/seed-qa-kitchen.mjs, /with a fresh, per-run password for each persona/)
[^qa-parser]: docs/deployment.md; e2e/journeys/shopping-list.journey.ts verify:fileLine(docs/deployment.md, /QA has no `OPENAI_API_KEY`/) verify:fileLine(e2e/journeys/shopping-list.journey.ts, /"2 lemons" is 2 \/ whole \/ lemons, and "salt" \(no amount\) is ambiguous and needs review/)
[^auth-limit]: wrangler.json; docs/deployment.md verify:equals(wrangler.json#env.qa.ratelimits.2.simple.limit)=100 verify:equals(wrangler.json#ratelimits.2.simple.limit)=20 verify:fileLine(docs/deployment.md, /`AUTH_IP_RATE_LIMITER` \(namespace `2003`\) is 100\/minute in QA, vs\. production's 20\/minute/)
[^route-config]: test:test/scripts/route-sources.test.ts::app/routes.ts > lists no more routes of its own than it did when the context files arrived verify:testExists(test/scripts/route-sources.test.ts::app/routes.ts > lists no more routes of its own than it did when the context files arrived)
[^provenance-install]: package.json; .gitignore verify:fileLine(package.json, /"postinstall": ".*generate-ouro-provenance.mjs"/) verify:fileLine(package.json, /"typecheck": "pnpm run provenance:generate && /) verify:fileLine(.gitignore, /^app\/generated\/ouro-provenance.json$/)
[^scratch-users]: scripts/seed-qa-kitchen.mjs verify:fileLine(scripts/seed-qa-kitchen.mjs, /export const SCRATCH_USER_COUNT = scratchIndexCount\(readdirSync\(SCRATCH_SETUP_DIR\)\);/) verify:fileLine(scripts/seed-qa-kitchen.mjs, /codex_e2e_s_\$\{runToken\}_\$\{n\}\$\{suffix\}/)
[^scratch-sessions]: e2e/journeys/support/scratch-setup.ts verify:fileLine(e2e/journeys/support/scratch-setup.ts, /storageState\(\{ path: scratchStorageStatePath\(n\) \}\)/) verify:fileLine(e2e/journeys/support/scratch-setup.ts, /storageState\(\{ path: scratchDesktopStorageStatePath\(n\) \}\)/)
[^scratch-files]: test:test/scripts/journey-sign-in-budget.test.ts::the journeys' sign-in budget > signs in each scratch index's two accounts from its own file, and nothing else; test:test/scripts/seed-qa-kitchen.test.ts::scratchIndexCount > fails when two files take the same index or one is skipped, naming what it found verify:testExists(test/scripts/journey-sign-in-budget.test.ts::the journeys' sign-in budget > signs in each scratch index's two accounts from its own file, and nothing else) verify:testExists(test/scripts/seed-qa-kitchen.test.ts::scratchIndexCount > fails when two files take the same index or one is skipped, naming what it found)
[^cook-sync]: wrangler.json verify:fileLine(wrangler.json, /"COOK_SESSION_PROTOCOL": "v1"/)
[^signup-journeys]: e2e/journeys/new-user.journey.ts; e2e/journeys/cooking.mobile.journey.ts verify:fileLine(e2e/journeys/new-user.journey.ts, /The signup test submits \/signup/) verify:fileLine(e2e/journeys/cooking.mobile.journey.ts, /page\.goto\("\/signup"\)/)
[^sign-in-budget]: test:test/scripts/journey-sign-in-budget.test.ts::the journeys' sign-in budget > keeps a full run's sign-ins under three quarters of QA's limit a minute verify:testExists(test/scripts/journey-sign-in-budget.test.ts::the journeys' sign-in budget > keeps a full run's sign-ins under three quarters of QA's limit a minute)
[^secret]: e2e/journeys/support/secret.ts verify:fileLine(e2e/journeys/support/secret.ts, /export const REDACTED = "\[redacted\]";/) verify:fileLine(package.json, /"typecheck": ".*tsc -p tsconfig\.e2e\.json"/)
[^secret-rules]: scripts/check-journey-rules.mjs verify:fileLine(scripts/check-journey-rules.mjs, /"secret-boundary" \| "no-password-field-fill"/)
[^sanitize]: scripts/sanitize-journey-traces.mjs verify:fileLine(scripts/sanitize-journey-traces.mjs, /Typed passwords\./)
[^census-kit]: test:test/components/ui/design-system-hygiene.test.ts::Spoonjoy UI design-system hygiene > pins every file the HX CLI installed, in every folder and of every type, to the tag's bytes verify:testExists(test/components/ui/design-system-hygiene.test.ts::Spoonjoy UI design-system hygiene > pins every file the HX CLI installed, in every folder and of every type, to the tag's bytes) verify:fileLine(.github/ouro-hx-installed.json, /"e2e\/ouro-census\/census-page\.mjs": "[0-9a-f]{64}"/) verify:fileLine(e2e/journeys/hx-census.journey.ts, /import \{ censusTests \} from "\.\.\/ouro-census\/census-page\.mjs";/)
[^census-shell]: e2e/journeys/hx-census.journey.ts verify:fileLine(e2e/journeys/hx-census.journey.ts, /await hideShell\(page\)/)
[^census-coverage]: scripts/check-journey-rules.mjs; test/scripts/check-journey-rules.test.ts verify:fileLine(scripts/check-journey-rules.mjs, /rule: "census-missing-page"/) verify:fileLine(package.json, /"check:journeys": "node scripts\/check-journey-rules\.mjs e2e\/journeys --census e2e\/journeys\/support\/hx-census\.ts --routes app\/routes\.ts"/)
[^census-page]: e2e/ouro-census/census-page.mjs verify:fileLine(e2e/ouro-census/census-page.mjs, /a journey's path is where its page is/) verify:fileLine(e2e/journeys/hx-census.journey.ts, /await waitForHydration\(page\)/)
[^census-identity]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L75 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L75) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L31) verify:fileLine(e2e/ouro-census/census.mjs, /export const RELATIVE_TIME = "<relative time>";/)
[^census-baseline]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L147 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L147) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L138) verify:fileLine(e2e/ouro-census/census.mjs, /export const BASELINE_PATH = "e2e\/ouro-census\/census\.baseline\.json";/)
[^census-upload]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /name: ouro-census-actual/) verify:fileLine(.github/workflows/journeys.yml, /if: always\(\) && env\.SUITE == 'journeys' && steps\.suite\.outputs\.census_ran == 'true'/)
[^census-enrolled]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L162 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L162)
[^census-ratchet]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L331 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L331) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L365)
[^census-remove]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L457 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L457) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L395)
[^census-rename]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L422 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L422)
[^census-first]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /pnpm run test:journeys:census \|\| census=\$\?/) verify:fileLine(package.json, /"test:journeys:after-census": ".*--grep-invert.*@ouro-census/)
[^census-merge]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L297 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L297) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/census-update.test.mjs#L682) verify:fileLine(.github/workflows/journeys.yml, /node e2e\/ouro-census\/census-merge\.mjs hx-census census-actual\.json/)
[^stack]: package.json verify:fileLine(package.json, /"react-router": "7\./) verify:fileLine(package.json, /"tailwindcss": "\^4\./)
[^source-rules-kit]: test:test/components/ui/design-system-hygiene.test.ts::Spoonjoy UI design-system hygiene > pins every file the HX CLI installed, in every folder and of every type, to the tag's bytes verify:testExists(test/components/ui/design-system-hygiene.test.ts::Spoonjoy UI design-system hygiene > pins every file the HX CLI installed, in every folder and of every type, to the tag's bytes) verify:fileLine(.github/ouro-hx-installed.json, /"scripts\/ouro-source-rules\.mjs": "[0-9a-f]{64}"/) verify:fileLine(package.json, /"hx:source-rules": "node scripts\/ouro-source-rules\.mjs"/)
[^source-rules-wrapper]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L737 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L737)
[^source-rules-baseline]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1271 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1271) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1285) verify:fileLine(ouro-source-rules.json, /"hookPrefix": "sj"/)
[^source-rules-ratchet]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1401 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1401) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1408) verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1469) verify:fileLine(.github/workflows/ci.yml, /pnpm run hx:source-rules --base "\$\(git rev-parse HEAD\^1\)"/)
[^source-rules-stale]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1428 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1428)
[^source-rules-first]: https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1449 verify:urlOk(https://github.com/ourostack/ouro-ui/blob/96542d72b60b436dd6a60447d888a4c9e9d5edf7/scripts/kits/source-rules.test.mjs#L1449)
[^coverage]: vitest.config.ts verify:fileLine(vitest.config.ts, /statements: 100,/) verify:fileLine(vitest.config.ts, /branches: 100,/)
[^warnings]: scripts/warning-gate.ts; test/scripts/warning-gate.test.ts verify:fileLine(scripts/warning-gate.ts, /export function findUnexpectedDiagnosticOutput/) verify:fileLine(.github/workflows/ci.yml, /run: pnpm run verify.clean.test.coverage/)
[^native-accounts]: scripts/cleanup-local-qa-data.mjs verify:fileLine(scripts/cleanup-local-qa-data.mjs, /export const NATIVE_JOURNEY_STALE_AFTER_SECONDS = 3 \* 60 \* 60;/)
[^qa-cleanup]: .github/workflows/journeys.yml verify:fileLine(.github/workflows/journeys.yml, /pnpm run cleanup:remote:qa:apply/)
[^qa-daily-cleanup]: .github/workflows/qa-data-cleanup.yml verify:fileLine(.github/workflows/qa-data-cleanup.yml, /cron: "23 7 \* \* \*"/)
[^claims-surfaces]: claims.config.json verify:fileLine(claims.config.json, /"match": "\^\(README\|AGENTS\)\\\\\.md\$"/) verify:fileLine(claims.config.json, /building-with-ouro-hx/) verify:fileLine(claims.config.json, /llms-txt/)
[^claims-ci]: .github/workflows/ci.yml; scripts/claims-pr.mjs verify:fileLine(.github/workflows/ci.yml, /run: node scripts\/warning-gate\.ts -- pnpm run claims:check/) verify:fileLine(.github/workflows/ci.yml, /run: node scripts\/warning-gate\.ts -- pnpm run claims:pr/) verify:testExists(test/scripts/claims-pr.test.ts::main > runs the ratchet, the title and body lint and the full check against the base commit)
[^actions]: test:test/lib/mcp/declared-actions.server.test.ts::Spoonjoy's declared actions (Ouro UI's one action model) > serves every MCP tool from its declaration, exactly verify:testExists(test/lib/mcp/declared-actions.server.test.ts::Spoonjoy's declared actions (Ouro UI's one action model) > serves every MCP tool from its declaration, exactly) verify:fileLine(package.json, /verify:clean:generated-contract.*pnpm run actions:check/)
[^actions-refusal]: test:test/lib/mcp/declared-actions.server.test.ts::Spoonjoy's declared actions (Ouro UI's one action model) > lists no person-only action, and refuses a call to one with the declared refusal verify:testExists(test/lib/mcp/declared-actions.server.test.ts::Spoonjoy's declared actions (Ouro UI's one action model) > lists no person-only action, and refuses a call to one with the declared refusal)
[^flags]: app/domains/platform/flags/flags.ts verify:fileLine(wrangler.json, /"SPOONJOY_FLAGS": "all"/) verify:testExists(test/domains/platform/flags.test.tsx::feature flags > are all off when the environment names none, as in production) verify:testExists(test/domains/platform/flag-files.test.ts::flag files > declare exactly one flag each, named after the file)
