// @vitest-environment node
// What the privacy page says about tokens and about what stays private, checked against the code that keeps it so.
// The page's claims cite these tests, so changing what they check means changing the page.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Request as UndiciRequest } from "undici";
import { authenticateApiToken, createApiCredential, hashApiToken } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { sessionStorage } from "~/lib/session.server";
import { loader as api } from "~/routes/api.v1.$";
import { loader as chefPage } from "~/routes/users.$identifier";
import { loader as fellowChefs } from "~/routes/users.$identifier.fellow-chefs";
import { loader as recipePage } from "~/routes/recipes.$id";
import { loader as search } from "~/routes/search";
import { loader as shoppingList } from "~/routes/shopping-list";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser, getOrCreateIngredientRef } from "../utils";

const context = { cloudflare: { env: { NODE_ENV: "production", SPOONJOY_BASE_URL: "https://spoonjoy.app" } } };

describe("what the privacy page says", () => {
  beforeEach(cleanupDatabase);
  afterEach(cleanupDatabase);

  it("stores a token's secret only as a hash, and never shows it again after making it", async () => {
    const user = await db.user.create({ data: createTestUser() });
    const { token, credential } = await createApiCredential(db, user.id, "Kitchen helper", { scopes: ["tokens:read"] });

    const stored = await db.apiCredential.findUniqueOrThrow({ where: { id: credential.id } });
    expect(stored.tokenHash).toBe(await hashApiToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);

    const caller = { db, principal: await authenticateApiToken(db, token), env: {} } as SpoonjoyMcpContext;
    const listed = await callSpoonjoyMcpTool("list_api_tokens", {}, caller);
    expect(listed).toContain("Kitchen helper");
    expect(listed).not.toContain(token);
  });

  it("shows nobody else a person's email address, shopping list, sign-in methods or API tokens", async () => {
    const owner = await db.user.create({ data: { ...createTestUser(), email: "private-address@example.com" } });
    const other = await db.user.create({ data: createTestUser() });
    const recipe = await db.recipe.create({ data: { title: "Open soup", chefId: owner.id } });
    const list = await db.shoppingList.create({ data: { authorId: owner.id } });
    const ingredient = await getOrCreateIngredientRef(db, "private quince");
    await db.shoppingListItem.create({ data: { shoppingListId: list.id, ingredientRefId: ingredient.id } });
    await db.userCredential.create({ data: { id: "private-passkey-id", userId: owner.id, publicKey: new Uint8Array([1]), counter: 0n, name: "Private passkey" } });
    await db.oAuth.create({ data: { provider: "google", providerUserId: "private-google-id", providerUsername: "private-google-name", userId: owner.id } });
    const { token } = await createApiCredential(db, owner.id, "Private token name");

    const cookie = async (userId: string) => {
      const session = await sessionStorage.getSession();
      session.set("userId", userId);
      return (await sessionStorage.commitSession(session)).split(";")[0];
    };
    const username = encodeURIComponent(owner.username);
    const pages: [string, (args: never) => unknown, Record<string, string>][] = [
      [`/users/${username}`, chefPage, { identifier: owner.username }],
      [`/users/${username}/fellow-chefs`, fellowChefs, { identifier: owner.username }],
      [`/recipes/${recipe.id}`, recipePage, { id: recipe.id }],
      ["/search?q=quince", search, {}],
      ["/search?q=private", search, {}],
      ["/shopping-list", shoppingList, {}],
      [`/api/v1/recipes/${recipe.id}`, api, { "*": `recipes/${recipe.id}` }],
      ["/api/v1/search?q=quince", api, { "*": "search" }],
    ];
    const answer = async (path: string, loader: (args: never) => unknown, params: Record<string, string>, headers: Record<string, string>) => {
      const request = new UndiciRequest(`https://spoonjoy.app${path}`, { headers });
      // A page that sends a signed-out visitor to sign in throws its answer.
      const result = await Promise.resolve(loader({ request, params, context } as never)).catch((thrown: unknown) => {
        if (thrown instanceof Response) return thrown;
        throw thrown;
      });
      return result instanceof Response ? `${await result.text()} ${JSON.stringify([...result.headers])}` : JSON.stringify(result);
    };

    const secrets = [owner.email, "private quince", "private-passkey-id", "Private passkey", "private-google-id", "private-google-name", "Private token name", token];
    for (const headers of [{}, { Cookie: await cookie(other.id) }] as Record<string, string>[]) {
      for (const [path, loader, params] of pages) {
        const body = await answer(path, loader, params, headers);
        for (const secret of secrets) expect(body, `${path} ${headers.Cookie ? "to another cook" : "signed out"}`).not.toContain(secret);
      }
    }

    // The same pages do answer, and the owner's own list shows the item, so the check above looks in the right place.
    expect(await answer(...pages[0], {})).toContain("Open soup");
    expect(await answer(...pages[2], {})).toContain("Open soup");
    expect(await answer("/shopping-list", shoppingList, {}, { Cookie: await cookie(owner.id) })).toContain("private quince");
  });
});
