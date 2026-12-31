# Account deletion and export

A person can download everything they put into Spoonjoy, and can permanently delete their account. The web account settings page and the iPhone account screen use the same server code: `app/lib/account-export.server.ts` and `app/lib/account-deletion.server.ts`.

## Export

Opening `/account/export` signed out leads to the sign-in page, then to Your data in account settings, which starts the download.

`GET /api/v1/me/export`, and Download my data in account settings (`/account/export`), return one JSON document, format `spoonjoy.account-export.v1`:

- the account: id, username, email, profile photo URL, creation time and sign-in methods;
- every recipe the person owns, including deleted ones, with who can see it, steps, ingredients, which steps use another step's output, its tags, categories and tools by name, where it moved in from (the app, that app's server address, its id there and a fingerprint of it as it came in), and every cover (active or archived);
- their cookbooks and the recipes saved in each;
- every tag, category and tool they have, those on no recipe too;
- their smart cookbooks, each with its rules (the tags, categories and tools a recipe must or must not have);
- the recipes they saved;
- their own meal plan, with its notes and its rules for random picks;
- their shopping list;
- their cooks (spoons), with notes and photos.

Photos are listed as absolute `https://spoonjoy.app/photos/...` URLs. Password hashes, tokens and passkey keys are never included.

A recipe another cook has since made private is left out of cookbooks and saved recipes, and so is one that cook deleted. A meal planned with it, or a cook of it, stays in the file as "A private recipe". A household's shared lists and plan belong to the household, so they aren't in any one person's file.

`test/lib/account-export-coverage.test.ts` lists every table and says whether the file has it, or why not. It fails when a new table isn't listed.

Another Spoonjoy's Move in page reads this export to move a kitchen over (docs/self-hosting.md, Moving your kitchen).

## Who can delete

On the web, Delete account in account settings posts the `deleteAccount` intent; a passwordless chef whose sign-in is too old gets Sign in again, which signs out and returns to the form. After deletion the browser is signed out and lands on `/account/deleted`.

Deleting needs the username typed back, plus proof that the person is the owner right now (`app/lib/account-reauthentication.server.ts`):

| Account | Proof |
| --- | --- |
| Has a password | The current password, on the web and in the app. |
| No password, on the web | A sign-in within the last 10 minutes. The session cookie records when the person signed in; re-issuing the cookie (signing out other sessions, linking another sign-in method) keeps the original time. |
| No password, in the iPhone app | A fresh Sign in with Apple credential for the Apple ID linked to the account. |

`DELETE /api/v1/me` takes `confirmUsername` plus `password`, or `appleIdentityToken` and `appleRawNonce`. It is rate limited like sign-in, so a stolen token cannot be used to guess the password.

## What happens to the data

Deletion is one atomic D1 batch: every step applies, or none does.

**Recipes that other cooks built on stay public, under the "deleted chef" account.** A recipe counts as built on when another cook forked it, saved it (in Saved or one of their cookbooks), or logged a cook of it. Its chef becomes the `deleted-chef` account (profile `/users/deleted-chef`), which bylines show as "Deleted chef" (`chefDisplayName` in `app/lib/username.ts`). Nobody can sign in to that account, and the username `deleted-chef` is reserved.

**A kept recipe goes once nobody uses it.** Each account deletion also deletes the recipes "deleted chef" keeps that no remaining cook has forked, saved or cooked, so when the last cook using one deletes their account, it goes in the same batch. Planning a meal with a recipe, or being part-way through cooking it, doesn't count as using it: the planned meal keeps its title and loses its link, and the cook under way loses the recipe.

**Forks stay with the cook who forked them.** A fork keeps pointing at the recipe it came from. If that recipe was one of the deleted person's own forks of their own recipe, the link is cleared.

**Everything else is deleted:**

- the person's other recipes, with their steps, ingredients and covers;
- their cookbooks and shopping list, and anything they saved into a cookbook;
- their cooks (spoons) on any recipe, and covers made from those cooks' photos, including copies a fork made and stylized versions;
- their profile photo;
- every way to act as them: passkeys, linked sign-in providers, API tokens, OAuth grants, refresh tokens, authorization codes and their issuance history, unclaimed agent connections, push subscriptions and app devices;
- notifications to them, and notifications to other cooks that name them;
- the account itself. Browser sessions stop working because the account is gone.

Covers no longer record the person as their creator.

**Photos** of the account are queued for the photo sweep (`docs/photo-lifecycle.md`) in the same batch. The sweep removes each one once nothing references it, so a photo a fork still shows is kept.

## Not covered yet

- Cook-session progress kept in Durable Objects is not cleared. It is keyed by account and recipe and becomes unreachable with the account.
- Analytics events already sent to PostHog stay there until PostHog's retention removes them.
- Sign in with Apple refresh tokens are not stored, so there is nothing to revoke at Apple. The person can remove Spoonjoy from their Apple ID settings.
