# Cook from one page, print it your way, agents without an account: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** One saved recipe view that the cook view and the one-page print both follow, a `print_recipe` MCP tool, signed-out MCP reads, and agents that log cooks and answer "is this any good?" from what Spoonjoy already records.

**Architecture:** The view is an Ouro Fluid program (`recipe-page`) rendered by HX `FluidSurface`; a person's saved view is that program's run, stored in its own `RecipeView` table. Print is the recipe page in print media, showing the program's tree. MCP opens a fixed set of read tools without a bearer.

**Tech Stack:** React Router 7, Cloudflare Workers + D1 (Prisma), Ouro HX v1.3.1305 (pinned) with core's Fluid, Vitest, Playwright journeys on QA.

**Spec:** [`docs/superpowers/specs/2026-12-22-cook-print-agents-design.md`](../specs/2026-12-22-cook-print-agents-design.md)

## What shipped

The tasks below are the plan as written; the code landed in these pull requests, with the program and the saved view under `app/domains/cooking/` (`model/recipe-page.ts`, `adapters/recipe-page-surface.ts`, `adapters/recipe-view-store.server.ts`) rather than the `recipe-page/` folder first planned.

| Task | Pull request |
|------|--------------|
| 1. Install FluidSurface | #1195 |
| 2. The recipe-page program and the saved view | #1199 |
| 3. Print sheet, print media and the cook view | #1248 (in place of #1201) |
| 4. `print_recipe` | #1250 (in place of #1224) |
| 5. Signed-out MCP reads | #1255 (in place of #1226) |
| 6. Agents log cooks and answer "is this any good?", with predicted picks | #1227 |
| 6b. Forks keep their web source | #1225 |
| 6c. "To taste" reads as words, with no number | #1274 |
| 6d. When no recipe fits, the agent writes one | #1275 |
| 7. Ship: the `cook_print` flag removed | #1256 |
| Search on long recipes stays under D1's bound-value limit, found by the live check | #1265 |

## Global Constraints

- One pull request per task, each green on GitHub's runners and merged through the normal checks (`gh ouro-pr`).
- Unfinished UI ships behind the flag `cook_print` (`app/domains/platform/flags/flags/cook_print.ts`); Task 7 deletes it.
- HX items come from the HX CLI at the pinned tag (`npx shadcn@4.21.1 add ourostack/ouro-ui/<item>#<tag>`), never copied by hand.
- No new social mechanism: no rating, no "make again", no "untested", no per-friend sharing, no spoon visibility.
- Words for an uncooked recipe: "Nobody has logged cooking this on Spoonjoy yet."
- Coverage stays at 100%; `pnpm lint`, `pnpm hx:source-rules` and the census may only fall.
- A pull request that changes a page carries screenshots from its journeys run.

## Review Focus

1. A recipe with no steps or no ingredients: the page and `print_recipe` say so in a line, and mise en place is omitted rather than empty. (Task 2 and 4 tests.)
2. A stored `recipeView` from an older program or hand-edited JSON: `carryRun` mends it; a malformed one falls back to the defaults and never breaks the page. (Task 2 test.)
3. A signed-out MCP call to a private or household recipe: answers as not found, exactly as a signed-out REST read; a signed-out call to a write tool saves nothing. (Task 5 test.)
4. A bearer that is present but expired or malformed on `/mcp`: still the 401 challenge, never a signed-out answer. (Task 5 test.)
5. A long step (several paragraphs) on paper: never split from its own amounts (`break-inside: avoid` on the step block). (Task 3 journey.)

---

### Task 0: Design and plan (this pull request)

**Files:** Create `docs/superpowers/specs/2026-12-22-cook-print-agents-design.md`, `docs/superpowers/plans/2026-12-22-cook-print-agents.md`.

- [x] Fresh-agent check of the design against the bar; fix findings.
- [x] Open as a draft pull request; mark ready once checks pass.

### Task 1: Install FluidSurface

**Files:** HX CLI output under `app/components/ouro/fluid-surface/`, `app/components/ouro/composed-surface/`, `app/lib/ouro/a2ui-core*` and any item they declare; `.github/ouro-hx-installed.json`.

**Interfaces:** Produces `FluidSurface` (`~/components/ouro/fluid-surface/fluid-surface`) and core's `compileFluid`, `startRun`, `carryRun`, `runProblems`, `renderFluid` (from the installed `a2ui-core` lib).

- [x] Run `npx shadcn@4.21.1 add ourostack/ouro-ui/fluid-surface#v1.3.1305` on a GitHub runner (this host can't reach the npm registry), and commit its output unchanged.
- [x] Add each new file's SHA-256 to `.github/ouro-hx-installed.json`; `pnpm test -- --run test/components/ui/design-system-hygiene.test.ts` passes.
- [x] If the install adds an npm dependency, dispatch `lockfile-refresh.yml` for the branch.

### Task 2: The recipe-page program and the saved view

**Files:**
- Create: `app/domains/platform/flags/flags/cook_print.ts`
- Create: `app/domains/cooking/recipe-page/program.ts` (the program as a typed constant), `app/domains/cooking/recipe-page/page-data.ts`, `app/domains/cooking/recipe-page/saved-view.server.ts`
- Create: `migrations/0059_recipe_view.sql`; modify `prisma/schema.prisma` (`model RecipeView { userId String @id; run String; updatedAt DateTime @updatedAt; user User @relation(onDelete: Cascade) }`)
- Create: `test/fixtures/long-recipe.ts` (14 steps, 25+ ingredients, written for Spoonjoy)
- Test: `test/domains/cooking/recipe-page.test.ts`, `test/domains/cooking/saved-view.server.test.ts`

**Interfaces:**
- Produces: `RECIPE_PAGE_PROGRAM` (Fluid program, `start: "page"`, flags `miseEnPlace`, `stepAmounts`, `notes`, `largeText`); `RECIPE_PAGE_CATALOG`.
- Produces: `recipePageData(recipe, { scale, unitSystem, nextTimeNotes, origin }): { recipe: { title, servings, ingredients[{id, amount, name}], steps[{n, title, text, time, ingredients[]}], notes[], source, forkedFrom } }`. Mise en place combines the same ingredient and unit across steps.
- Produces: `RecipeViewChoices = { miseEnPlace: boolean; stepAmounts: boolean; notes: boolean; largeText: boolean }`, `DEFAULT_RECIPE_VIEW`, `readRecipeView(db, userId | null): Promise<{ run: FluidRun; view: RecipeViewChoices }>` (defaults for no user, no row, a missing table or a malformed run), `saveRecipeView(db, userId, view): Promise<{ run, view }>`.

- [x] Test: `compileFluid(RECIPE_PAGE_CATALOG, RECIPE_PAGE_PROGRAM)` has no problems; rendering the long recipe with defaults shows "Mise en place" first, then 14 step headings each followed by its own amounts; with `stepAmounts` off no step lists amounts; node count < 2000.
- [x] Test: `readRecipeView` gives defaults for null user, null column, malformed JSON and a run with unknown values; a run from an older program is mended by `carryRun`; `saveRecipeView` round-trips.
- [x] Test: `renderToString(<FluidSurface …>)` of the long recipe contains the title, "Mise en place" and every step's text (the server HTML gap).
- [x] Implement, migrate, flag file; commit; PR.

### Task 3: Print sheet, print media and the cook view

**Files:**
- Create: `app/domains/cooking/recipe-page/RecipePage.tsx` (`FluidSurface` with the program, data and run), `app/domains/cooking/recipe-page/PrintSheet.tsx`
- Modify: `app/routes/recipes.$id.tsx` (loader reads the view; action `intent=save-recipe-view`; menu item "Print and layout" behind `cook_print`; print-only `RecipePage` mounted in both the page and cook-mode branches), `app/components/cook/RecipeCookView.tsx` (mise en place, notes and larger text per view; "Print and layout" in cook mode's header), `app/styles/tailwind.css` (print: hide screen content when the print page is present; page breaks on step blocks)
- Modify: `scripts/seed-qa-kitchen.mjs` (seed the long and the medium recipe for `qa_kitchen_chef`, public)
- Modify: `e2e/journeys/recipe-print.journey.ts`, `e2e/journeys/support/hx-census.ts` (Print sheet state), `e2e/ouro-census/census.baseline.json` via `pnpm census:update <run>`
- Test: route and component unit tests beside the existing ones.

- [x] Journey (first, failing): on the long recipe, open Print and layout (from the menu and from cook mode), turn larger text on and notes off, reload: still so (`verifyAfterReload`, `@mutates`, a new scratch index); print media shows "Mise en place" before step 1 and each step's amounts, from the page and from cook mode; desktop Chrome `page.pdf()` in Letter and A4: the medium recipe is one page, the long recipe keeps every step heading on the page of its first amount; screenshots and page counts attached.
- [x] Unit: action saves only for the signed-in user and returns the saved view; signed out the sheet says "Sign in to keep this layout".
- [x] Implement; census baseline from the run; screenshots into the PR.

### Task 4: `print_recipe`

**Files:** Modify `actions/recipes.mts` (declare `print_recipe`, consent `read`, input `recipeId`, `scale?`), `actions/generated/*` (`pnpm actions:generate`), `app/lib/spoonjoy-api.server.ts`; create `app/domains/cooking/recipe-page/page-text.ts` (`pageText(tree): string`, the composed tree as plain lines).
**Interfaces:** Input `recipeId`, `scale?`, `unitSystem?`. Returns `{ title, printUrl, layout: RecipeViewChoices, text }`; `printUrl` is absolute, `<origin>/recipes/<id>?print=1&scale=<s>&units=<u>` (opens the print dialog once loaded, with no notes or credentials in it); `text` uses the page's amount formatter.

- [x] Test: for the long recipe the text starts with the title, then "Mise en place", and each step's lines include its amounts; a caller with a saved view gets it; a recipe the caller can't read is not found.
- [x] Implement; `pnpm actions:check`; declared-actions test passes.

### Task 5: Signed-out MCP reads

**Files:** Modify `app/lib/mcp/http-mcp.server.ts`, `actions/access.mts` (`auth_status` signed-out text), `app/routes/llms[.]txt.ts`, `docs/claude-connector.md`.
**Interfaces:** `MCP_SIGNED_OUT_TOOLS = new Set(["search_recipes", "get_recipe", "print_recipe", "health", "auth_status"])`, applied only when no `Authorization` header is sent.

- [x] Tests (`test/lib/mcp/http-mcp.server.test.ts`), in both protocol eras: no `Authorization` → `server/discover`, `initialize` and `tools/list` 200 (every tool listed), `search_recipes` 200 with public recipes only, private recipe via `get_recipe` → `recipe: null`, every other tool 401 with `WWW-Authenticate` and "nothing was saved", no user rows created; malformed or expired bearer → 401 for `tools/list`; another audience → 403; rate limit and body limit unchanged.
- [x] Implement; docs and `llms.txt` with claims that verify.

### Task 6: Agents log cooks and answer "is this any good?"

**Files:** Modify `actions/recipes.mts`, `actions/spoons.mts` (agent text), `actions/generated/*`, `app/lib/spoonjoy-api.server.ts` (`get_recipe` adds `cooks` and `forks`; `create_spoon` adds `readableBy`).

- [x] Tests: uncooked recipe → `cooks.count === 0`, `notes: []`; deleted spoons and a blocked chef's spoons change neither the count nor `lastCookedAt`, and are filtered before the five-note limit; `forks.count` counts only forks the caller can read; a fork's `forkedFrom` names the original's chef and title, and is null (with `sourceRecipeId` null) once the original turns private; `notesReadableBy` and `create_spoon`'s `readableBy` are `"only the chef"`, `"the chef's household"` and `"anyone"` for private, household and public.
- [x] Implement; regenerate actions.

- [x] Predicted picks: `search_recipes` results carry `cookCount` and `forkCount`, filtered as `get_recipe` filters; its agent text says to suggest from them. Test: a blocked chef's cooks and forks and a deleted cook change neither count.

### Task 6b: Forks keep their web source

**Files:** Modify `app/lib/recipe-fork.server.ts`; create `scripts/backfill-fork-sources.mjs`, `test/scripts/backfill-fork-sources.test.ts`, `.github/workflows/fork-source-backfill.yml`; modify `app/domains/cooking/model/recipe-page.ts` and `print_recipe` ("Originally from <site>").

- [x] Tests: an import, its fork and a fork of that fork keep the import's `sourceUrl`, and still do once the import turns private; a fork with no web source up its chain stays empty.
- [x] Backfill: walk `sourceRecipeId` up the chain with cycle protection, fill only an empty `sourceUrl`, dry run unless `--apply`; the workflow reports on QA for a pull request, and on dispatch runs QA then production. Run it to report, then to write, and record the counts in the pull request.
- [x] The printed page and `print_recipe` say "Originally from <site>" after the fork line.

### Task 6c: "To taste" reads as words

**Files:** Modify `app/domains/food-knowledge/model/quantity.ts` (`judgedAmount`, `ingredientLine`; `formatAmount` writes a judged unit's words alone), `app/domains/cooking/model/recipe-page.ts` (step lines, and one mise en place line for a judged amount of one food), `app/components/recipe/IngredientList.tsx`, `app/components/recipe/StepCard.tsx`, `app/lib/recipe-structured-data.server.ts`, `app/domains/pantry-and-shopping/adapters/d1-household-list-recipes.server.ts`.

- [x] Tests first, seen failing on GitHub's runners: Mushroom Risotto's stored amounts (1 "to taste" of salt, pepper and parmesan, a judged amount with no quantity, and a name that carries "as needed") read "salt, to taste" in the mise en place, once, and in each step, at any scale and unit system; cook mode's checklist shows "to taste" with no number; the printed step list, the structured data and the household list say "salt, to taste".
- [x] Implement; before and after screenshots of the web page and the printed page from the live site.

### Task 6d: When no recipe fits, the agent writes one

**Files:** Modify `actions/recipes.mts` (`search_recipes`, `create_recipe` agent text), `actions/generated/*`, `app/lib/spoonjoy-api.server.ts` (`auth_status` signed-out guidance), `docs/claude-connector.md`, `docs/ouroboros-mcp.md`.

- [x] Test (`test/lib/mcp/http-mcp.server.test.ts`): signed out, a search for a dish Spoonjoy lacks returns nothing; `tools/list` and `auth_status` tell the agent to write a recipe from past cooks and notes, say why, and save it with `create_recipe`; the tools the advice names are ones Spoonjoy serves, and the signed-out advice names only tools that answer signed out, apart from `create_recipe`; `create_recipe` signed out gets the 401 and saves nothing.

### Task 7: Ship

- [x] A fresh agent with no account does the agent jobs of the design's Proof section on spoonjoy.app, its requests sent from a GitHub runner; nothing to fix. The record of what each was asked, called and gave back: https://github.com/spoonjoy/spoonjoy-v2/pull/1194#issuecomment-8005417242
- [x] Delete `app/domains/platform/flags/flags/cook_print.ts` and its checks; journeys green on QA; production deploy and smoke green (#1256).
