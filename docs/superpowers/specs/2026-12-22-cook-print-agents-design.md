# Cook from one page, print it your way, and let agents in without an account

Status: shipped and live on spoonjoy.app. Plan, with the pull request that built each task: [`../plans/2026-12-22-cook-print-agents.md`](../plans/2026-12-22-cook-print-agents.md).

This is interface work on what main already has: recipes and their visibility, spoons (logged cooks with `note` and `nextTime`), forks, cookbook saves, fellow chefs and kitchen visitors. It adds no social mechanism: no per-friend sharing, no rating, no "make again" field and no "untested" label.

## 1. Jobs, in people's words

| # | Job | Who |
|---|-----|-----|
| J1 | "Get everything out first, then work down the page; each step tells me its own amounts." | A cook |
| J2 | "Give me one simple page I can print, because I won't cook beside a screen." | A cook |
| J3 | "Print it the way I like, and remember that next time." | A cook with an account |
| J4 | "Find me a recipe for…", "What's in it?", "Print it for me." Without making an account. | An agent, for anyone |
| J5 | "Save that I made it: too salty, less salt next time." | An agent, for a cook |
| J6 | "Is this any good?" | An agent, for anyone |
| J7 | "Connect to my Spoonjoy so you can save things", in one click. | An agent, for a cook |
| J8 | "Nothing there fits? Make me something from what I've cooked before." | An agent, for a cook |

## 2. Cut first

Every item in the request, one line each.

| Item | Keep or cut |
|------|-------------|
| Mise en place at the top | Keep: J1. One list of the whole recipe's ingredients, scaled, above the steps, on screen and on paper. |
| Each step repeating its own amounts | Keep: J1. Main already lists a step's ingredients under it on screen and on paper (`StepCard`); the saved view can turn them off for someone who reads the mise en place instead. |
| Simplified one-pager | Keep: J2. It is what the recipe prints as, not a second page to find: no hero photo, no page chrome, tight type. |
| Save your print layout | Keep: J3, as one saved view per person, not per recipe. |
| Customize the view | Keep: J1–J3. Four choices, each for a job: mise en place at the top (J1, on), amounts in each step (J1, on), your next-time notes ("what I said I'd change", on), larger text (reading from across the counter, off). |
| A photo on the printed page | Cut: no cooking job needs it on paper, and it costs a page; the screen keeps it. |
| A separate print route or "print mode" page | Cut: the recipe page already prints (`app/styles/tailwind.css` `@media print`, journey `recipe-print`). Printing the recipe page *is* the one-pager, so Ctrl+P and the Print button give the same page. |
| A "compact" or "one page" toggle | Cut: the one-pager is the default print; a toggle would be a second way to the same page. |
| Paper size, margins, fonts | Cut: the browser's print dialog already owns these. |
| MCP op that returns the printable page | Keep: J4, as one tool, `print_recipe` (read). It returns the page as text and an absolute link that opens the same page ready to print, with the scale and unit system in the link and nothing personal. |
| Agents search, read and print with no account | Keep: J4. Signed-out MCP may list tools and call the read tools whose answer depends only on recipe visibility. |
| Signed-out browsing of a recipe's full cook history | Cut: `get_recipe` already answers J6 with the latest notes; `list_spoons_for_recipe` stays signed-in. |
| Agents list tools with no account | Keep: J4, J7. The list shows every tool, so an agent knows what connecting unlocks. |
| Writing asks for a one-click OAuth connect | Keep: J7. A signed-out call to any other tool gets the same 401 challenge as today, which is the client's cue to run the OAuth connect the server already has. |
| Agents log cooks from ordinary talk | Keep: J5, with the tool that exists (`create_spoon`: `note`, `nextTime`, `cookedAt`). Interface work: its agent text and its answer. |
| "Is this any good?" from cooks, notes and forks | Keep: J6, by extending `get_recipe` (one way in to a recipe) with what is already recorded: how many cooks, the latest notes, how many forks and what the recipe was forked from. No score. |
| Suggesting what to cook ("predicted picks") | Keep: J6, from what already exists. `search_recipes` results carry `cookCount` and `forkCount`, counted as `get_recipe` counts them, and its agent text says to favour recipes people have cooked and forked, and to say so. No new field, label or score. |
| Forks keep the original's web source | Keep: J6 and the printed page. Both fork writers in `app/lib/recipe-fork.server.ts` copy `sourceUrl`, so a fork of an imported recipe still says where it came from after its original turns private. Existing forks are backfilled by a script that walks `sourceRecipeId` up the chain and fills only an empty `sourceUrl` (`scripts/backfill-fork-sources.mjs`, run by the `Fork Source Backfill` workflow: a report first, then a write, on QA and then production). |
| When no recipe fits, the agent writes one | Keep: J8, as interface only. `search_recipes` and `create_recipe` tell the agent to write a new recipe from the person's own past cooks and notes (`list_spoons_by_chef`, `get_recipe`), say why nothing fitted and what it draws on, and save it with the existing `create_recipe`. No new field, label or tool. Signed out it can't read their cooks or save, so it writes from what they say and the cooks and notes on the closest public recipes, gives the recipe in its reply and says it isn't saved; `create_recipe` then asks them to connect (J7). |
| Cookbook saves as a signal | Cut: a count of saves into other people's cookbooks says something about private cookbooks, and cooks, notes and forks already answer J6. |
| Spoon visibility | Cut: a spoon has none of its own. Whoever can read the recipe reads its notes; the agent says so before saving one (J5). |
| Easy sign-up through Claude etc. | Keep: J7, through the existing path: authorize → `/login` → "Sign up" keeps `redirectTo` → back to consent. No new sign-up door. |

## 3. What gets built

### 3.1 The saved view is a Fluid run of one recipe-page program

Spoonjoy ships one Ouro Fluid program, `recipe-page`, that says what the one-page recipe shows and in what order: title and yield, *Mise en place* (`for` over the recipe's ingredients, the same ingredient and unit combined), each step with its own amounts, step-output references and time (nested `for` over the step's ingredients) and method, your next-time notes, and where the recipe lives (and, for a fork whose original the reader can read, what it was forked from). Its state is four flags: `miseEnPlace` (on), `stepAmounts` (on), `notes` (on), `largeText` (off). Amounts are formatted by the recipe page's own formatter at the current scale and unit system, so screen, paper and agent text agree. An amount the cook judges rather than measures ("to taste", "as needed", "for garnish") has no number at any scale and reads after the name, once in the mise en place: "salt, to taste". Recipe parsers store "salt, to taste" as 1 "to taste" of salt, so the number is a placeholder; the same rule covers a name that carries the words itself with nothing measured ("salt, to taste" with no unit).

A person's saved view is that program's **run** (`{ "values": {…}, "stack": [{ "view": "page" }] }`), plain JSON that core validates (`runProblems`) and mends after a program change (`carryRun`). It is stored in its own table, `RecipeView` (`userId` primary key, `run` text, `updatedAt`), so no existing query selects it and a Worker that is ahead of or behind the migration still serves every other page (a missing table reads as the defaults). A malformed or unreadable row reads as the defaults. Signed out, the choices apply to this visit and the sheet says that signing in keeps them.

Both surfaces read that one run:

- **Print** renders the program through HX `FluidSurface` in a print-only container mounted on the recipe page in both of its branches (the page and cook mode), so the page prints as the one-pager from either, with Ctrl+P or the Print button. Screen content is hidden in print.
- **The cook view** (the recipe page on screen and cook mode) follows the same values: mise en place above the steps, the step amounts, larger text and your next-time notes.

Choices are made in one place, a **Print and layout** sheet with the four choices (HX `Checkbox`), a live preview of the page (the same `FluidSurface`) and a Print button. It opens from the recipe's actions menu and from cook mode's header, the same sheet from both. A change says "Saving…", then "Saved for every recipe" only once the server has answered, or "Couldn't save. Your choice applies here; try again" with a Retry; signed out it says "Sign in to keep this layout".

**Paper.** A recipe of up to about eight steps prints on one Letter or A4 sheet with the default view (proved on the seeded Lemon Herb Rice, Roasted Tomato Soup and a medium fixture). A longer recipe flows onto more sheets: nothing is clipped or shrunk, a step is kept with its own amounts (`break-inside: avoid` on the step block; a step taller than a sheet breaks inside its method, never between its heading and amounts), and the browser's print preview shows the page count before printing.

### 3.2 Agents with no account

`/mcp` today answers every request without a bearer token with a 401 (`app/lib/mcp/http-mcp.server.ts`, the `extractBearerToken` branch of `handleMcpHttpRequest`). For the modern protocol era, request validation (`validateModernMcpRequest`) runs first and the bearer check second; for the legacy era the bearer check runs before the body is read. Either way no method is answered without a bearer. The change keeps the order and every check before it (Origin, rate limit, body size, protocol validation) and changes only what happens when **no** `Authorization` header is sent:

- `server/discover`, `initialize`, `notifications/initialized`, `ping` and `tools/list` are answered; `tools/list` lists every tool, so an agent sees what connecting unlocks.
- `tools/call` is answered for `search_recipes`, `get_recipe`, `print_recipe`, `health` and `auth_status`, with no principal and no owner fallback (the HTTP context never sets `defaultOwnerEmail`). The allowlist is checked at dispatch, by tool name, before the operation runs.
- Any other tool gets today's 401 with `WWW-Authenticate: Bearer resource_metadata=…`, the client's cue to run the OAuth connect. The 401's body says what to do: "Connect Spoonjoy to use create_cookbook: it needs your account. Nothing was saved."
- A bearer that is present but malformed or expired still gets the 401, and a token for another audience still gets today's 403: a broken credential is never quietly treated as signed out. Scope checks for signed-in calls are unchanged.
- The operations already treat a null principal as a signed-out reader (`apiViewer` in `app/lib/spoonjoy-api.server.ts`), which is how anonymous `GET /api/v1/search` works, so private and household recipes read as not found.
- `auth_status` signed out says what is open and how to connect. `llms.txt` and `docs/claude-connector.md` say the same. Signed-out answers carry `Cache-Control: private, no-store`, as signed-in ones do.

### 3.3 Agents and cooks

- `get_recipe` gains `cooks: { count, lastCookedAt, notes: [{ chef, note, nextTime, cookedAt }] }`, `forks: { count, forkedFrom: { id, title, chef } | null }` and `notesReadableBy`. Deleted spoons and spoons by chefs the reader blocked or reported are removed **before** counting, before `lastCookedAt` and before the five-note limit; `forks.count` counts only forks the reader can read. `forkedFrom` is filled only when the reader can read the original; otherwise null. The raw `sourceRecipeId` the tool already returns follows the same rule, so a private original's id is no longer shown to people who can't read it. Its agent text: answer "is this any good?" from these; when `count` is 0, say plainly that nobody has logged cooking it on Spoonjoy yet, and don't rate it.
- `search_recipes` results carry `cookCount` and `forkCount` (predicted picks), with the same filtering; the agent suggests from them and says why.
- The printed page and `print_recipe` add "Originally from <site>" after the fork line when the recipe has a web source, which a fork now keeps from its original.
- When nothing `search_recipes` finds fits, the agent writes a new recipe (J8). Signed in, it reads the person's cooks with `list_spoons_by_chef` (their username is in `auth_status`) and the notes on those recipes with `get_recipe`, tells them why nothing fitted and which cooks and notes the new recipe draws on, and saves it with `create_recipe`. Signed out, `search_recipes`, `create_recipe` and `auth_status` all say the same: write it from what they say and the cooks and notes on the closest public recipes, give it in the reply, say it isn't saved, and connect to save it.
- `notesReadableBy` is who can read a note on this recipe, from its visibility: `"anyone"` (public), `"the chef's household"` (household) or `"only the chef"` (private). `create_spoon`'s agent text maps ordinary talk ("made it last night, too salty, less salt next time") to `note`, `nextTime` and `cookedAt`, and says to call `get_recipe` first and tell the person who will be able to read the note before saving it. Its answer repeats `readableBy`, read at the moment of writing, so the agent confirms what was saved and who can read it; if it differs from what the person was told, the agent says so.

## 4. Gaps, and what settled each

| Gap | Settled by | Result |
|-----|-----------|--------|
| Does HX print render a Fluid tree? | Ran core v1.15.4's `ouro-fluid.mts` (release asset) locally: replayed `standard/hx/fluid/cases/cook-peek-resume.json` with `recipe.catalog.json`; its first render equals the case's expected tree. Then lowered and rendered a whole-recipe program (mise en place `for`, nested `for` of each step's amounts, flags) against a 16-step, 28-ingredient recipe: 126 nodes (limit 2000); with two flags off, 40; the saved run `{"values":{"miseEnPlace":false,"stepAmounts":false,"notes":true},"stack":[{"view":"page"}]}` passes `runProblems`, and a malformed run is refused. Read `registry/ouro/components/ouro/fluid-surface/fluid-surface.tsx` at HX v1.3.1305 (Spoonjoy's pin) and v1.3.1318: it lowers the program during render and reads a fixed clock on the server, so the tree is in the server HTML; it has no print prop. HX has no print component. | Yes, with no new renderer. Print is CSS: `FluidSurface` in a print-only container, with Spoonjoy's existing `@media print` tokens and page-break rules on its blocks. Two things are proven only in CI, on GitHub's runners: the server HTML (a unit test that `renderToString`s the program) and paper (the print journey, below). |
| MCP `tools/list` returns 401 without an account | Read `http-mcp.server.ts`: for every method the bearer check runs before dispatch (after modern-era validation). The design's host couldn't reach spoonjoy.app, so the live checks ran from GitHub's runners once it shipped. | §3.2: answer discovery and the read tools when no credential is sent; keep the 401 for the rest and for bad tokens, and the 403 for another audience. |
| What an agent says when nobody has cooked a recipe | `get_recipe`'s agent text (§3.3). | "Nobody has logged cooking this on Spoonjoy yet." No label, no score. |
| Printing tested on real long recipes | The QA seed's recipes have 2–3 one-line steps (`scripts/seed-qa-kitchen.mjs`). | Seed one full-length recipe written for Spoonjoy (14 steps, 25+ ingredients, multi-sentence steps) and a medium one (8 steps). The journey prints them with print media on both devices; on desktop Chrome it makes Letter and A4 PDFs with `page.pdf()` and reads them: the medium recipe is one page, the long one has every step heading on the same page as its first amount. Screenshots and page counts go in the PR. |
| Agent sign-up leaves no orphaned accounts | Read `oauth-routes.server.ts` (authorize, no session → 302 `/login?redirectTo=…`, creates nothing), `login.tsx` ("Sign up" keeps `redirectTo`), `signup.tsx` (returns to `/oauth/authorize`). Dynamic client registration stores `OAuthClient` rows, not accounts. Signed-out MCP has no principal and no write. | No account exists that the person didn't make on `/signup` or a sign-in provider. A test pins that a signed-out write call and a signed-out authorize create no user. |
| "To taste" read as a number | The live `print_recipe` for Mushroom Risotto gave "1 to taste salt" and, combined, "2 to taste parmesan cheese". A read of the units on every public recipe on spoonjoy.app (290 recipes, from a GitHub runner) found 11 ingredients stored as 1 "to taste" and one stored as 1 of "salt, to taste" with no unit; the other odd units there ("kosher", "freshly", "splash") carry a real count. | §3.1: the judged amount reads after the name with no number. The rule lives in food-knowledge (`judgedAmount`, `ingredientLine`), so the page, paper, `print_recipe`, cook mode's checklist, the shopping lists and the recipe's structured data agree. |
| Forks keep attribution | `Recipe.sourceRecipeId` with `onDelete: Restrict` (`prisma/schema.prisma`); `RecipeProvenance` and its tests; `fork_recipe` returns the attribution. | Kept, and carried further where the reader can read the original: the printed page and `print_recipe` say "Forked from …", and `get_recipe` returns `forks.forkedFrom`. A test covers a public fork whose original turns private. A fork also keeps the original's `sourceUrl`, so "Originally from <site>" survives the original going private; a test covers an import, its fork and a fork of that fork. |

Facts rechecked from the repository: print CSS (`app/styles/tailwind.css`, `@media print`) and the `recipe-print` journey exist on main; anonymous `GET /api/v1/search` is served without a principal (`handleSearch` in `app/lib/api-v1.server.ts`); the `llms.txt` route exists (`app/routes/llms[.]txt.ts`). The host this was written on couldn't reach spoonjoy.app or the npm registry, so installs and tests ran on GitHub's runners, and the live checks ran from a runner too.

## 5. Proof

- **A fresh cook** opens a long recipe on a phone, sets the view once (larger text on, notes off: both away from the defaults), prints from the desktop, and cooks from paper: the paper starts with everything to get out, and every step carries its own amounts. Watch for: a step heading parted from its amounts, a choice that didn't stick on the other device, "Saved" shown before the server answered. The journey runs this on QA on iPhone WebKit and desktop Chrome; the Print and layout sheet is checked from its first frame with Ouro Feel, as every census state is.
- **A fresh agent with no account** (a new agent given only a real job and the `/mcp` address of spoonjoy.app, choosing its own calls, which a GitHub runner sends on unchanged) lists tools, searches, reads one, prints it, and answers "is this any good?" for a recipe nobody has cooked. Asked for a dish Spoonjoy doesn't have, it writes one, says why, and says it isn't saved (J8). Watch for: a 401 before it can search, a word like "untested", a print link that needs an account for a public recipe, a print text whose amounts differ from the page at the same scale.
- **A fresh agent asked to save a cook** from "made it, too salty, less salt next time": it says who can read the note, then saves `note` and `nextTime`, and confirms. Signed out, its write gets the 401 and "nothing was saved".
- **Not provable from here:** whether claude.ai starts its OAuth connect on a tool-call 401 after a signed-out `initialize` succeeded. That needs a person's Claude account, so it is listed as open in the pull request, with the canary and `auth_status` as the fallback below.
- Floor: unit tests at 100% coverage, the census and source-rule ratchets, and the journeys on QA.

## 6. Risks

- An MCP client that never starts OAuth on a 401 after an unauthenticated `initialize` succeeded would leave writes closed. The spec's 401 is unchanged; the production MCP OAuth canary (`mcp-oauth-canary.yml`) keeps running the connect flow, and `auth_status` names the connect step.
- FluidSurface and its dependencies (`composed-surface`, `a2ui-core`) are new installs; they come through the HX CLI at the pinned tag, never by hand.
