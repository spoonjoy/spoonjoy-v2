import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import { pagerRecipes, pagerRecipe, PAGER_OLDEST_RECIPE, PAGER_FORBIDDEN_WORDS,
  KITCHEN,
  QA_KITCHEN_ORGANIZERS,
  SCRATCH_ACCOUNT_COUNT,
  SCRATCH_USER_COUNT,
  scratchIndexCount,
  SCRATCH_VARIANTS,
  RISOTTO_COOK,
  buildKitchenResetSql,
  buildRisottoCookSql,
  buildScratchInvalidationSql,
  buildScratchUsersSql,
  defaultCliErrorHandler,
  PERSONA_SESSION_VERSION_EPOCH_SECONDS,
  personaSessionVersion,
  generatePersonaPasswords,
  generateScratchPasswords,
  generateScratchUsers,
  isCliEntry,
  main,
  parseSeedKitchenArgs,
  runCliIfEntry,
} from "../../scripts/seed-qa-kitchen.mjs";
import { DISPOSABLE_USER_WHERE, buildApplySql } from "../../scripts/cleanup-local-qa-data.mjs";
import { expectConsoleError } from "../warning-policy";

const MIGRATIONS = resolve(__dirname, "../../migrations");
function migratedDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(resolve(MIGRATIONS, file), "utf8"));
  }
  return db;
}
const fastHash = (p: string) => bcrypt.hashSync(p, 4);
// One distinct, predictable password per generated scratch account.
const passwordsFor = (users: unknown[], prefix = "scratch-pw") => users.map((_, index) => `${prefix}-${index + 1}`);
const passwords = { chef: "chef-pw", friend: "friend-pw", newbie: "newbie-pw" };

describe("seed-qa-kitchen", () => {
  it("builds the kitchen on a database created from the real migrations", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    const chef = db.prepare('SELECT username, email, hashedPassword FROM "User" WHERE id = ?').get(KITCHEN.chef.id) as any;
    expect(chef.username).toBe("qa_kitchen_chef");
    expect(bcrypt.compareSync("chef-pw", chef.hashedPassword)).toBe(true);
    expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE chefId = ?").get(KITCHEN.chef.id)).toEqual({ n: 2 });
    // Saffron Risotto and Miso Glazed Salmon, and the real-length lasagne and curry the print journeys use.
    expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE chefId = ?").get(KITCHEN.friend.id)).toEqual({ n: 4 });
    expect(db.prepare("SELECT COUNT(*) n FROM StepOutputUse WHERE recipeId = ?").get(KITCHEN.recipes.lemonRice.id)).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) n FROM RecipeInCookbook WHERE cookbookId = ?").get(KITCHEN.cookbooks.weeknight.id)).toEqual({ n: 2 });
    expect(db.prepare("SELECT COUNT(*) n FROM ShoppingListItem i JOIN ShoppingList l ON l.id = i.shoppingListId WHERE l.authorId = ? AND i.checked = 0").get(KITCHEN.chef.id)).toEqual({ n: 3 });
    expect(db.prepare("SELECT COUNT(*) n FROM RecipeSpoon WHERE chefId = ?").get(KITCHEN.chef.id)).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE chefId = ?").get(KITCHEN.newbie.id)).toEqual({ n: 0 });
  });

  it("gives each cookbook a recipe with a sample photo, as the Apple app's parity kitchen shows them, and leaves Lemon Herb Rice without one", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    const cover = (id: string) => db.prepare(
      "SELECT c.imageUrl, c.status, r.activeCoverVariant FROM Recipe r JOIN RecipeCover c ON c.id = r.activeCoverId WHERE r.id = ?",
    ).get(id);
    expect(cover(KITCHEN.recipes.tomatoSoup.id)).toEqual({ imageUrl: "/photos/samples/covers/squash-soup.jpg", status: "ready", activeCoverVariant: "image" });
    expect(cover(KITCHEN.recipes.risotto.id)).toEqual({ imageUrl: "/photos/samples/covers/penne-ragu.jpg", status: "ready", activeCoverVariant: "image" });
    expect(cover(KITCHEN.recipes.lemonRice.id)).toBeUndefined();
    // A second reset replaces the covers with the recipes rather than failing on them.
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    expect(db.prepare("SELECT COUNT(*) n FROM RecipeCover WHERE recipeId IN (?, ?)").get(KITCHEN.recipes.tomatoSoup.id, KITCHEN.recipes.risotto.id)).toEqual({ n: 2 });
  });

  it("puts recipes and cookbooks in one newest-first order, whatever the time of the run", () => {
    // Two times, the second past midnight: a list that sorts by them must not tie, or wrap.
    for (const now of [Date.UTC(2026, 11, 30, 14, 40, 0, 7), Date.UTC(2027, 0, 1, 0, 0, 2)]) {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash, now: () => now }));
      const newest = (table: string) => (db.prepare(
        `SELECT title FROM ${table} WHERE id LIKE 'qa-kitchen-%' AND id NOT LIKE '%pager%' ORDER BY createdAt DESC`,
      ).all() as { title: string }[]).map((row) => row.title);
      const { lemonRice, tomatoSoup, risotto, salmon, lasagne, curry } = KITCHEN.recipes;
      expect(newest("Recipe").slice(0, 6)).toEqual([curry, lasagne, salmon, risotto, tomatoSoup, lemonRice].map((recipe) => recipe.title));
      expect(newest("Cookbook")).toEqual(["Weeknight Dinners", "Soups"]);
      const times = (table: string) => (db.prepare(`SELECT createdAt, updatedAt FROM ${table} WHERE id LIKE 'qa-kitchen-%'`).all() as { createdAt: string; updatedAt: string }[]);
      for (const row of [...times("Recipe"), ...times("Cookbook")]) {
        expect(row.updatedAt).toBe(row.createdAt);
        expect(Date.parse(row.createdAt)).toBeLessThanOrEqual(now);
      }
    }
  });

  it("takes the chef's one cook out for the parity capture and puts it back as it was", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    const cooks = () => db.prepare("SELECT * FROM RecipeSpoon").all() as Array<{ id: string; deletedAt: string | null }>;
    const seeded = cooks();
    expect(seeded).toEqual([expect.objectContaining({ id: RISOTTO_COOK.id, note: RISOTTO_COOK.note, deletedAt: null })]);
    db.exec(buildRisottoCookSql("out"));
    expect(cooks()).toEqual([{ ...seeded[0], deletedAt: expect.any(String) }]);
    db.exec(buildRisottoCookSql("back"));
    expect(cooks()).toEqual(seeded);
  });

  it("seeds a public chef with more than two profile pages of recipes, and resets it on every run", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    db.exec(`INSERT INTO Recipe (id, title, chefId, updatedAt) VALUES ('journey-made', 'Left by a journey', '${KITCHEN.pager.id}', CURRENT_TIMESTAMP)`);
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));

    const pager = db.prepare('SELECT username, hashedPassword FROM "User" WHERE id = ?').get(KITCHEN.pager.id);
    expect(pager).toEqual({ username: "qa_kitchen_pager", hashedPassword: null });
    const recipes = db.prepare("SELECT id, title FROM Recipe WHERE chefId = ? AND deletedAt IS NULL ORDER BY id").all(KITCHEN.pager.id) as Array<{ id: string; title: string }>;
    // The profile shows 24 a page: 60 makes two full pages and a partial third.
    expect(recipes).toHaveLength(60);
    expect(new Set(recipes.map((recipe) => recipe.title)).size).toBe(60);
    expect(recipes.map((recipe) => recipe.id)).toEqual(pagerRecipes().map((recipe) => recipe.id));
  });

  it("dates the paging fixture before every other seeded recipe, so seeded recipes stay on page one", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    // The order both public lists use: newest updatedAt first, then id.
    const order = db.prepare('SELECT chefId FROM Recipe WHERE deletedAt IS NULL ORDER BY updatedAt DESC, id DESC').all() as Array<{ chefId: string }>;
    const firstPager = order.findIndex((row) => row.chefId === KITCHEN.pager.id);
    expect(firstPager).toBe(order.length - 60);
    const pager = db.prepare("SELECT id, createdAt, coverMode FROM Recipe WHERE chefId = ? ORDER BY createdAt ASC").all(KITCHEN.pager.id) as Array<{ id: string; createdAt: string; coverMode: string }>;
    // Distinct dates fix the newest-first order; the oldest is the last one a list reaches.
    expect(new Set(pager.map((row) => row.createdAt)).size).toBe(60);
    expect(pager[0]!.id).toBe(PAGER_OLDEST_RECIPE.id);
    expect(pager[59]!.id).toBe(pagerRecipe(60).id);
    expect(new Set(pager.map((row) => row.coverMode))).toEqual(new Set(["none"]));
    expect(() => pagerRecipe(61)).toThrow();
    expect(order.slice(0, firstPager).every((row) => row.chefId !== KITCHEN.pager.id)).toBe(true);
  });

  it("keeps the words other journeys search for out of the paging fixture", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    const text = db.prepare("SELECT r.title || ' ' || s.description AS t FROM Recipe r JOIN RecipeStep s ON s.recipeId = r.id WHERE r.chefId = ?")
      .all(KITCHEN.pager.id) as Array<{ t: string }>;
    expect(text).toHaveLength(60);
    for (const word of PAGER_FORBIDDEN_WORDS) {
      expect(text.filter((row) => row.t.toLowerCase().includes(word))).toEqual([]);
    }
  });

  describe("session versions (revoking leftover persona sessions)", () => {
    const personaVersions = (db: InstanceType<typeof Database>) =>
      (db.prepare(`SELECT id, sessionVersion FROM "User" WHERE id IN (?, ?, ?) ORDER BY id`)
        .all(KITCHEN.chef.id, KITCHEN.friend.id, KITCHEN.newbie.id) as Array<{ id: string; sessionVersion: number }>)
        .map((row) => row.sessionVersion);

    it("recreates every persona at the session version for the reset time", () => {
      const db = migratedDb();
      const now = () => Date.UTC(2026, 8, 27, 4, 16, 0);

      db.exec(buildKitchenResetSql({ passwords, hash: fastHash, now }));

      const expected = Math.floor(now() / 1000) - PERSONA_SESSION_VERSION_EPOCH_SECONDS;
      expect(personaSessionVersion(now())).toBe(expected);
      expect(personaVersions(db)).toEqual([expected, expected, expected]);
    });

    it("gives a later reset (the pre-upload --rotate) a newer version, so session cookies minted in between are revoked", () => {
      // A persona is deleted and re-inserted on every reset, so an in-place `+ 1` would be lost.
      // Minting the version from the reset time keeps it increasing across seed and rotate.
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash, now: () => Date.UTC(2026, 8, 27, 4, 0, 0) }));
      const [versionAtSeed] = personaVersions(db);

      db.exec(buildKitchenResetSql({ passwords, hash: fastHash, now: () => Date.UTC(2026, 8, 27, 4, 20, 0) }));

      expect(personaVersions(db).every((version) => version > versionAtSeed)).toBe(true);
    });

    it("keeps persona versions positive and inside Prisma's 32-bit Int for decades", () => {
      expect(personaSessionVersion(0)).toBe(1);
      expect(personaSessionVersion(PERSONA_SESSION_VERSION_EPOCH_SECONDS * 1000 + 999)).toBe(1);
      expect(personaSessionVersion(Date.UTC(2090, 0, 1))).toBeLessThan(2 ** 31 - 1);
    });

    it("defaults the reset time to now", () => {
      const before = personaSessionVersion(Date.now());
      const db = migratedDb();

      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));

      const after = personaSessionVersion(Date.now());
      for (const version of personaVersions(db)) {
        expect(version).toBeGreaterThanOrEqual(before);
        expect(version).toBeLessThanOrEqual(after);
      }
    });
  });

  it("is idempotent and resets drift, including forks and cookbook entries made by other users", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    db.exec(`INSERT INTO "User" (id, email, username, createdAt, updatedAt) VALUES ('codex-e2e-x', 'codex-e2e-x@example.com', 'codex_e2e_x', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`);
    db.exec(`INSERT INTO Recipe (id, title, chefId, sourceRecipeId, coverMode, createdAt, updatedAt) VALUES ('fork-1', 'Saffron Risotto', 'codex-e2e-x', '${KITCHEN.recipes.risotto.id}', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`);
    db.exec(`INSERT INTO Cookbook (id, title, authorId, createdAt, updatedAt) VALUES ('cb-x', 'Mine', 'codex-e2e-x', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`);
    db.exec(`INSERT INTO RecipeInCookbook (id, cookbookId, recipeId, addedById, createdAt, updatedAt) VALUES ('ric-x', 'cb-x', '${KITCHEN.recipes.salmon.id}', 'codex-e2e-x', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`);
    db.exec(`UPDATE ShoppingListItem SET checked = 1 WHERE shoppingListId IN (SELECT id FROM ShoppingList WHERE authorId = '${KITCHEN.chef.id}');`);
    expect(() => db.exec(buildKitchenResetSql({ passwords: { chef: "new", friend: "new", newbie: "new" }, hash: fastHash }))).not.toThrow();
    expect(db.prepare("SELECT sourceRecipeId FROM Recipe WHERE id = 'fork-1'").get()).toEqual({ sourceRecipeId: null });
    expect(db.prepare("SELECT COUNT(*) n FROM ShoppingListItem i JOIN ShoppingList l ON l.id = i.shoppingListId WHERE l.authorId = ? AND i.checked = 0").get(KITCHEN.chef.id)).toEqual({ n: 3 });
    const chef = db.prepare('SELECT hashedPassword FROM "User" WHERE id = ?').get(KITCHEN.chef.id) as any;
    expect(bcrypt.compareSync("new", chef.hashedPassword)).toBe(true);
  });

  it("tags, categorizes and gives a tool to Lemon Herb Rice for chef, and resets organizers a journey added", () => {
    const db = migratedDb();
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    const organized = "SELECT o.kind, o.name, o.slug FROM RecipeOrganizer ro JOIN Organizer o ON o.id = ro.organizerId WHERE ro.recipeId = ? AND o.ownerId = ? ORDER BY o.kind";
    const seeded = [...QA_KITCHEN_ORGANIZERS].map(({ kind, name, slug }) => ({ kind, name, slug })).sort((a, b) => a.kind.localeCompare(b.kind));
    expect(seeded.map((organizer) => organizer.kind)).toEqual(["category", "tag", "tool"]);
    expect(db.prepare(organized).all(KITCHEN.recipes.lemonRice.id, KITCHEN.chef.id)).toEqual(seeded);
    db.exec(`INSERT INTO Organizer (id, ownerId, kind, name, slug) VALUES ('journey-tag', '${KITCHEN.chef.id}', 'tag', 'Drift', 'drift');`);
    db.exec(`INSERT INTO RecipeOrganizer (recipeId, organizerId) VALUES ('${KITCHEN.recipes.lemonRice.id}', 'journey-tag');`);
    expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
    expect(db.prepare(organized).all(KITCHEN.recipes.lemonRice.id, KITCHEN.chef.id)).toEqual(seeded);
  });

  it("reuses existing shared units and ingredient refs by name", () => {
    // Note: the historical seed migrations (0002_seed.sql / 0004_reseed.sql, still
    // active — 0024_remove_legacy_demo_identities.sql only purges User-linked rows,
    // never the shared Unit/IngredientRef tables) already insert a Unit named "cup",
    // so pre-inserting a second "cup" row here would violate Unit's UNIQUE(name)
    // constraint before buildKitchenResetSql even runs. "fillet" is a unit this
    // seed's own content introduces (for Miso Glazed Salmon) and that the historical
    // seed does not, so it exercises the same "someone else already created this
    // shared row under another id" scenario without colliding with fixture data.
    const db = migratedDb();
    db.exec(`INSERT INTO Unit (id, name, updatedAt) VALUES ('someone-else-fillet', 'fillet', CURRENT_TIMESTAMP);`);
    db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
    expect(db.prepare("SELECT COUNT(*) n FROM Unit WHERE name = 'fillet'").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT i.id AS id FROM Ingredient i JOIN Unit u ON u.id = i.unitId WHERE u.name = 'fillet'").get()).toEqual({
      id: `${KITCHEN.recipes.salmon.id}-ingredient-2-salmon`,
    });
  });

  describe("journey drift: persona-owned rows with real (non-'qa-kitchen-%') ids", () => {
    // Journeys sign in as personas and drive the real app, which creates its own rows
    // with real UUID-shaped ids (Recipe.id, Cookbook.id) — not our fixed
    // 'qa-kitchen-recipe-*'/'qa-kitchen-cookbook-*' scheme. The reset must match those
    // rows by ownership (chefId/authorId), not by matching the row's own id against
    // 'qa-kitchen-%', or a second reset run after such drift fails with a foreign key
    // error instead of resetting cleanly.

    it("drift A: detaches a persona's (newbie's) fork of another persona's journey-created recipe", () => {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, coverMode, createdAt, updatedAt) VALUES ('journey-recipe-a', 'Chef Weeknight Special', '${KITCHEN.chef.id}', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, sourceRecipeId, coverMode, createdAt, updatedAt) VALUES ('journey-fork-a', 'Newbie Fork', '${KITCHEN.newbie.id}', 'journey-recipe-a', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      // Both rows are owned by personas being reset, so both are gone (via cascade),
      // not merely detached — the important thing is that resetting didn't throw.
      expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE id IN ('journey-recipe-a', 'journey-fork-a')").get()).toEqual({ n: 0 });
    });

    it("drift B: detaches a throwaway user's fork of a persona's journey-created recipe", () => {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, coverMode, createdAt, updatedAt) VALUES ('journey-recipe-b', 'Chef Another Special', '${KITCHEN.chef.id}', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO "User" (id, email, username, createdAt, updatedAt) VALUES ('codex-e2e-fork', 'codex-e2e-fork@example.com', 'codex_e2e_fork', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, sourceRecipeId, coverMode, createdAt, updatedAt) VALUES ('journey-fork-b', 'Throwaway Fork', 'codex-e2e-fork', 'journey-recipe-b', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE id = 'journey-recipe-b'").get()).toEqual({ n: 0 });
      // The throwaway user and their fork are not part of the reset, so the fork
      // survives — but detached, since its source recipe is gone.
      expect(db.prepare("SELECT sourceRecipeId FROM Recipe WHERE id = 'journey-fork-b'").get()).toEqual({ sourceRecipeId: null });
    });

    it("drift C: clears a throwaway user's cookbook membership pointing at a persona's journey-created recipe", () => {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, coverMode, createdAt, updatedAt) VALUES ('journey-recipe-c', 'Chef Third Special', '${KITCHEN.chef.id}', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO "User" (id, email, username, createdAt, updatedAt) VALUES ('codex-e2e-cb', 'codex-e2e-cb@example.com', 'codex_e2e_cb', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO Cookbook (id, title, authorId, createdAt, updatedAt) VALUES ('throwaway-cookbook', 'Throwaway Cookbook', 'codex-e2e-cb', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO RecipeInCookbook (id, cookbookId, recipeId, addedById, createdAt, updatedAt) VALUES ('ric-throwaway', 'throwaway-cookbook', 'journey-recipe-c', 'codex-e2e-cb', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      expect(db.prepare("SELECT COUNT(*) n FROM Recipe WHERE id = 'journey-recipe-c'").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) n FROM RecipeInCookbook WHERE id = 'ric-throwaway'").get()).toEqual({ n: 0 });
    });

    it("drift D: clears a stray cookbook membership pointing at a persona's own journey-created cookbook", () => {
      // Cookbook.authorId cascades and RecipeInCookbook.cookbookId cascades from
      // Cookbook, so this one is not FK-required the way A/B/C are — but the reset
      // should still match a persona's cookbook by ownership (authorId), not by the
      // cookbook's own id, for the same reason it matches recipes by ownership.
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO Cookbook (id, title, authorId, createdAt, updatedAt) VALUES ('journey-cookbook-d', 'Chef Journey Cookbook', '${KITCHEN.chef.id}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO "User" (id, email, username, createdAt, updatedAt) VALUES ('codex-e2e-cb2', 'codex-e2e-cb2@example.com', 'codex_e2e_cb2', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO Recipe (id, title, chefId, coverMode, createdAt, updatedAt) VALUES ('throwaway-recipe-d', 'Throwaway Recipe', 'codex-e2e-cb2', 'auto', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      db.exec(
        `INSERT INTO RecipeInCookbook (id, cookbookId, recipeId, addedById, createdAt, updatedAt) VALUES ('ric-journey-cookbook', 'journey-cookbook-d', 'throwaway-recipe-d', 'codex-e2e-cb2', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      expect(db.prepare("SELECT COUNT(*) n FROM Cookbook WHERE id = 'journey-cookbook-d'").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) n FROM RecipeInCookbook WHERE id = 'ric-journey-cookbook'").get()).toEqual({ n: 0 });
    });
  });

  describe("FK-completeness: rows referencing a persona that ON DELETE CASCADE doesn't cover", () => {
    it("clears a persona's passkey (UserCredential) before deleting the user", () => {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO UserCredential (id, userId, publicKey, transports, counter) VALUES ('cred-1', '${KITCHEN.chef.id}', x'0102', 'usb', 0);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      expect(db.prepare("SELECT COUNT(*) n FROM UserCredential WHERE userId = ?").get(KITCHEN.chef.id)).toEqual({ n: 0 });
    });

    it("clears a persona's legacy OAuth provider link before deleting the user", () => {
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      db.exec(
        `INSERT INTO OAuth (provider, providerUserId, providerUsername, userId, createdAt) VALUES ('google', 'g-123', 'chefgoogle', '${KITCHEN.chef.id}', CURRENT_TIMESTAMP);`,
      );
      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();
      expect(db.prepare("SELECT COUNT(*) n FROM OAuth WHERE userId = ?").get(KITCHEN.chef.id)).toEqual({ n: 0 });
    });

    it("cascades a persona's full OAuth grant chain (grant, auth code, access credential, refresh token, issuance, and lineage)", () => {
      // Every one of these tables' direct reference to "User" is ON DELETE CASCADE
      // (see migrations/0027_oauth_grants_and_lineage.sql and friends), so the reset
      // needs no extra explicit deletes for this chain — but the internal references
      // between these tables (OAuthTokenIssuance -> ApiCredential/OAuthRefreshToken/
      // OAuthAuthCode, OAuthRefreshLineage -> OAuthRefreshToken) are ON DELETE NO ACTION
      // (SQLite treats this like RESTRICT), so this only works because deleting
      // UserCredential/OAuth first, then "User", lets SQLite's cascade resolve the
      // whole graph in dependency order. This test proves that end-to-end.
      const db = migratedDb();
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      const chef = KITCHEN.chef.id;

      db.exec(
        `INSERT INTO OAuthClient (id, clientName, redirectUris, createdAt) VALUES ('client-1', 'Test Client', '["https://example.com/cb"]', CURRENT_TIMESTAMP);`,
      );
      db.exec(`
        INSERT INTO OAuthGrant (id, userId, clientId, issuer, resource, scope, connectionKey, status, statusReason, statusChangedAt, expiresAt, createdAt, updatedAt)
        VALUES ('grant-1', '${chef}', 'client-1', 'https://issuer.example', 'https://issuer.example/mcp', 'kitchen:read', 'connection-1', 'active', NULL, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      `);
      db.exec(`
        INSERT INTO OAuthAuthCode (id, codeHash, clientId, userId, redirectUri, codeChallenge, scope, resource, issuer, grantId, expiresAt, consumedAt, createdAt)
        VALUES ('code-1', 'code-hash-1', 'client-1', '${chef}', 'https://example.com/cb', 'challenge', 'kitchen:read', 'https://issuer.example/mcp', 'https://issuer.example', 'grant-1', datetime('now', '+1 hour'), NULL, CURRENT_TIMESTAMP);
      `);
      db.exec(`
        INSERT INTO ApiCredential (id, userId, name, tokenHash, tokenPrefix, scopes, oauthClientId, oauthResource, oauthIssuer, oauthConnectionKey, oauthGrantId, lastUsedAt, revokedAt, expiresAt, createdAt, updatedAt)
        VALUES ('access-1', '${chef}', 'Access', 'access-hash-1', 'sj_test', 'kitchen:read', 'client-1', 'https://issuer.example/mcp', 'https://issuer.example', 'connection-1', 'grant-1', NULL, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      `);
      db.exec(`
        INSERT INTO OAuthRefreshToken (id, tokenHash, userId, clientId, scope, resource, connectionKey, issuer, grantId, revokedAt, createdAt)
        VALUES ('refresh-1', 'refresh-hash-1', '${chef}', 'client-1', 'kitchen:read', 'https://issuer.example/mcp', 'connection-1', 'https://issuer.example', 'grant-1', NULL, CURRENT_TIMESTAMP);
      `);
      db.exec(`
        INSERT INTO OAuthTokenIssuance (id, grantId, kind, authorizationCodeId, parentRefreshTokenId, accessCredentialId, refreshTokenId, createdAt)
        VALUES ('issuance-1', 'grant-1', 'authorization_code', 'code-1', NULL, 'access-1', 'refresh-1', CURRENT_TIMESTAMP);
      `);
      db.exec(`
        INSERT INTO OAuthRefreshLineage (refreshTokenId, grantId, issuanceId, issuanceKind, generation, parentRefreshTokenId, parentGeneration, retiredAt, retirementReason, expiresAt, createdAt)
        VALUES ('refresh-1', 'grant-1', 'issuance-1', 'authorization_code', 0, NULL, NULL, NULL, NULL, datetime('now', '+30 days'), CURRENT_TIMESTAMP);
      `);

      expect(() => db.exec(buildKitchenResetSql({ passwords, hash: fastHash }))).not.toThrow();

      for (const table of ["OAuthGrant", "OAuthAuthCode", "ApiCredential", "OAuthRefreshToken", "OAuthTokenIssuance", "OAuthRefreshLineage"]) {
        expect(db.prepare(`SELECT COUNT(*) n FROM "${table}"`).get()).toEqual({ n: 0 });
      }
    });
  });

  it("generates distinct strong passwords per run", () => {
    const a = generatePersonaPasswords();
    const b = generatePersonaPasswords();
    expect(a.chef).not.toBe(b.chef);
    expect(a.chef).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  describe("scratch users", () => {
    it("generates a base account and a desktop twin for each of SCRATCH_USER_COUNT indices by default, each in the codex-e2e-* / codex_e2e_* disposable namespace, no id over 40 characters", () => {
      const users = generateScratchUsers();
      // One index per setup file in e2e/journeys/scratch/.
      expect(SCRATCH_USER_COUNT).toBe(readdirSync("e2e/journeys/scratch").filter((name) => name.endsWith(".setup.ts")).length);
      expect(SCRATCH_ACCOUNT_COUNT).toBe(SCRATCH_USER_COUNT * 2);
      expect(users).toHaveLength(SCRATCH_ACCOUNT_COUNT);
      expect(users.filter((user) => user.variant === "base")).toHaveLength(SCRATCH_USER_COUNT);
      expect(users.filter((user) => user.variant === "desktop")).toHaveLength(SCRATCH_USER_COUNT);
      for (const user of users) {
        expect(user.email).toMatch(/^codex-e2e-s-[a-z0-9-]+@example\.com$/);
        expect(user.username).toMatch(/^codex_e2e_s_[a-z0-9_]+$/);
        expect(user.id).toBe(user.username);
        expect(user.email).toMatch(/^codex-/);
        expect(user.username.startsWith("codex_")).toBe(true);
        expect(user.id.length).toBeLessThanOrEqual(40);
        expect(user.email.length).toBeLessThanOrEqual(40);
      }
      // The longest are index 10's desktop twin: a 24-character id and a 36-character email, as the
      // seed's comment says.
      expect(Math.max(...users.map((user) => user.id.length))).toBe(24);
      expect(Math.max(...users.map((user) => user.email.length))).toBe(36);
    });

    it("honors a custom count, per variant", () => {
      const users = generateScratchUsers(2);
      expect(users).toHaveLength(2 * SCRATCH_VARIANTS.length);
      expect(users.map((user) => [user.n, user.variant])).toEqual([
        [1, "base"],
        [2, "base"],
        [1, "desktop"],
        [2, "desktop"],
      ]);
    });

    it("names each desktop twin after its base account plus a 'd' suffix, under the same run token", () => {
      const users = generateScratchUsers(2);
      const base = users.filter((user) => user.variant === "base");
      const desktop = users.filter((user) => user.variant === "desktop");
      for (const [index, twin] of desktop.entries()) {
        expect(twin.n).toBe(base[index].n);
        expect(twin.username).toBe(`${base[index].username}d`);
        expect(twin.id).toBe(twin.username);
        expect(twin.email).toBe(base[index].email.replace("@example.com", "d@example.com"));
      }
      expect(base[0].username).toMatch(/^codex_e2e_s_[a-z0-9]{8}_1$/);
      expect(desktop[0].username).toMatch(/^codex_e2e_s_[a-z0-9]{8}_1d$/);
      expect(desktop[0].email).toMatch(/^codex-e2e-s-[a-z0-9]{8}-1d@example\.com$/);
    });

    it("falls back to a 'run' token when the injected random source sanitizes down to nothing", () => {
      const random = () => ({ toString: () => "" }) as unknown as Buffer;
      const users = generateScratchUsers(1, { random });
      expect(users[0].username).toMatch(/_run_1$/);
      expect(users[0].email).toMatch(/-run-1@example\.com$/);
      expect(users[1].username).toMatch(/_run_1d$/);
      expect(users[1].email).toMatch(/-run-1d@example\.com$/);
    });

    it("gives every scratch user in a run a distinct id/username/email", () => {
      const users = generateScratchUsers();
      expect(new Set(users.map((u) => u.id)).size).toBe(users.length);
      expect(new Set(users.map((u) => u.username)).size).toBe(users.length);
      expect(new Set(users.map((u) => u.email)).size).toBe(users.length);
    });

    it("never collides across two runs via the random run token", () => {
      const runA = generateScratchUsers(SCRATCH_USER_COUNT);
      const runB = generateScratchUsers(SCRATCH_USER_COUNT);
      const idsA = new Set(runA.map((u) => u.id));
      for (const user of runB) {
        expect(idsA.has(user.id)).toBe(false);
      }
    });

    it("generates SCRATCH_ACCOUNT_COUNT distinct strong passwords by default, one per base account and desktop twin", () => {
      const passwords = generateScratchPasswords();
      expect(passwords).toHaveLength(SCRATCH_ACCOUNT_COUNT);
      expect(new Set(passwords).size).toBe(passwords.length);
      for (const password of passwords) {
        expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/);
      }
    });

    it("honors a custom count for passwords", () => {
      expect(generateScratchPasswords(3)).toHaveLength(3);
    });

    it("throws when the number of passwords doesn't match the number of users", () => {
      const users = generateScratchUsers(2);
      expect(() => buildScratchUsersSql({ users, passwords: ["only-one"] })).toThrow(
        /exactly one password per scratch user/,
      );
    });

    it("inserts scratch users on a database created from the real migrations, each with its own bcrypt-hashed password", () => {
      const db = migratedDb();
      const users = generateScratchUsers(2);
      const passwords = passwordsFor(users);
      db.exec(buildScratchUsersSql({ users, passwords, hash: fastHash }));

      expect(users).toHaveLength(4);
      for (const [index, user] of users.entries()) {
        const row = db.prepare('SELECT username, email, hashedPassword FROM "User" WHERE id = ?').get(user.id) as any;
        expect(row.username).toBe(user.username);
        expect(row.email).toBe(user.email);
        expect(bcrypt.compareSync(passwords[index], row.hashedPassword)).toBe(true);
      }
    });

    it("is idempotent: re-applying the same generated statement never throws", () => {
      const db = migratedDb();
      const users = generateScratchUsers(2);
      const passwords = passwordsFor(users);
      const sql = buildScratchUsersSql({ users, passwords, hash: fastHash });
      db.exec(sql);
      expect(() => db.exec(sql)).not.toThrow();
      expect(db.prepare('SELECT COUNT(*) n FROM "User" WHERE id IN (?, ?)').get(users[0].id, users[1].id)).toEqual({
        n: 2,
      });
    });

    it("does not collide with the qa-kitchen personas' reset logic: a kitchen reset leaves scratch users untouched", () => {
      const db = migratedDb();
      const users = generateScratchUsers(2);
      db.exec(buildScratchUsersSql({ users, passwords: passwordsFor(users), hash: fastHash }));
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      expect(db.prepare('SELECT COUNT(*) n FROM "User" WHERE id IN (?, ?)').get(users[0].id, users[1].id)).toEqual({
        n: 2,
      });
    });

    it("is picked up by cleanup-local-qa-data.mjs's disposable-user rule and removed by its apply SQL, desktop twins included", () => {
      const db = migratedDb();
      const users = generateScratchUsers(SCRATCH_USER_COUNT);
      expect(users.filter((user) => user.variant === "desktop")).toHaveLength(SCRATCH_USER_COUNT);
      const scratchPasswords = generateScratchPasswords(users.length);
      db.exec(buildScratchUsersSql({ users, passwords: scratchPasswords, hash: fastHash }));
      // The shopping list journey leaves scratch 3's base account and desktop twin each with a
      // list and items; cleanup must still remove them.
      db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
      for (const user of users.filter((candidate) => candidate.n === 3)) {
        db.prepare("INSERT INTO ShoppingList (id, authorId, createdAt, updatedAt) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(
          `list-${user.id}`,
          user.id,
        );
        db.prepare(
          "INSERT INTO ShoppingListItem (id, shoppingListId, quantity, unitId, ingredientRefId, checked, updatedAt) VALUES (?, ?, 2, (SELECT id FROM Unit WHERE name = 'whole'), (SELECT id FROM IngredientRef WHERE name = 'lemon'), 1, CURRENT_TIMESTAMP)",
        ).run(`item-${user.id}`, `list-${user.id}`);
      }

      const scratchIds = users.map((u) => u.id);
      const placeholders = scratchIds.map(() => "?").join(", ");
      const disposableRows = db
        .prepare(`SELECT id FROM "User" WHERE id IN (${placeholders}) AND (${DISPOSABLE_USER_WHERE}) ORDER BY id`)
        .all(...scratchIds);
      expect(disposableRows).toEqual(scratchIds.slice().sort().map((id) => ({ id })));

      db.exec(buildApplySql());

      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare(`SELECT COUNT(*) n FROM "User" WHERE id IN (${placeholders})`).get(...scratchIds)).toEqual({
        n: 0,
      });
      expect(db.prepare("SELECT COUNT(*) n FROM ShoppingList WHERE id LIKE 'list-codex_e2e_s_%'").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) n FROM ShoppingListItem WHERE id LIKE 'item-codex_e2e_s_%'").get()).toEqual({ n: 0 });
      // The kitchen personas are not in the disposable namespace.
      expect(db.prepare('SELECT COUNT(*) n FROM "User" WHERE id = ?').get(KITCHEN.chef.id)).toEqual({ n: 1 });
    });

    describe("buildScratchInvalidationSql (--rotate)", () => {
      it("nulls out hashedPassword and salt for every scratch user, regardless of which run created it", () => {
        const db = migratedDb();
        const runA = generateScratchUsers(2);
        const runB = generateScratchUsers(2);
        db.exec(buildScratchUsersSql({ users: runA, passwords: passwordsFor(runA, "pw-a"), hash: fastHash }));
        db.exec(buildScratchUsersSql({ users: runB, passwords: passwordsFor(runB, "pw-b"), hash: fastHash }));

        db.exec(buildScratchInvalidationSql());

        // Base accounts and desktop twins alike.
        expect([...runA, ...runB].filter((user) => user.variant === "desktop")).toHaveLength(4);
        for (const user of [...runA, ...runB]) {
          const row = db.prepare('SELECT hashedPassword, salt FROM "User" WHERE id = ?').get(user.id) as any;
          expect(row.hashedPassword).toBeNull();
          expect(row.salt).toBeNull();
        }
      });

      it("bumps every scratch user's session version, so their leftover session cookies are revoked", () => {
        const db = migratedDb();
        db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
        const users = generateScratchUsers(2);
        db.exec(buildScratchUsersSql({ users, passwords: passwordsFor(users, "pw"), hash: fastHash }));
        db.prepare('UPDATE "User" SET sessionVersion = 3 WHERE id = ?').run(users[1].id);
        const chefBefore = db.prepare('SELECT sessionVersion FROM "User" WHERE id = ?').get(KITCHEN.chef.id);

        db.exec(buildScratchInvalidationSql());

        const version = (id: string) => (db.prepare('SELECT sessionVersion FROM "User" WHERE id = ?').get(id) as any).sessionVersion;
        expect(version(users[0].id)).toBe(1);
        expect(version(users[1].id)).toBe(4);
        expect(db.prepare('SELECT sessionVersion FROM "User" WHERE id = ?').get(KITCHEN.chef.id)).toEqual(chefBefore);
      });

      it("revokes every desktop twin too: password NULLed and session version bumped, for a full run's 16 accounts", () => {
        const db = migratedDb();
        const users = generateScratchUsers();
        db.exec(buildScratchUsersSql({ users, passwords: passwordsFor(users), hash: fastHash }));
        const twins = users.filter((user) => user.variant === "desktop");
        expect(users).toHaveLength(SCRATCH_ACCOUNT_COUNT);
        expect(twins).toHaveLength(SCRATCH_USER_COUNT);
        db.prepare('UPDATE "User" SET sessionVersion = 7 WHERE id = ?').run(twins[2].id);

        db.exec(buildScratchInvalidationSql());

        const row = (id: string) =>
          db.prepare('SELECT hashedPassword, salt, sessionVersion FROM "User" WHERE id = ?').get(id) as {
            hashedPassword: string | null;
            salt: string | null;
            sessionVersion: number;
          };
        for (const user of users) {
          expect(row(user.id).hashedPassword).toBeNull();
          expect(row(user.id).salt).toBeNull();
        }
        for (const twin of twins) {
          expect(row(twin.id).sessionVersion).toBe(twin === twins[2] ? 8 : 1);
        }
        // The one pattern --rotate matches on is a short literal, well inside D1's 50-byte LIKE limit.
        const pattern = /LIKE '([^']*)'/.exec(buildScratchInvalidationSql())![1];
        expect(pattern).toBe("codex-e2e-s%");
        expect(Buffer.byteLength(pattern)).toBeLessThanOrEqual(50);
        for (const twin of twins) expect(twin.email.startsWith("codex-e2e-s")).toBe(true);
      });

      it("also invalidates a legacy scratch user minted under the old, longer 'codex-e2e-scratch-...' email shape", () => {
        // Before scratch ids were shortened to fit under D1's 50-byte LIKE pattern limit, this
        // generator minted 'codex-e2e-scratch-<stamp>-<token>-<n>@example.com' addresses. Some
        // of those are still sitting in QA, and --rotate must keep invalidating them, not just
        // users under the current, shorter 'codex-e2e-s-...' shape.
        const db = migratedDb();
        db.exec(`
          INSERT INTO "User" (id, email, username, hashedPassword, salt, createdAt, updatedAt)
          VALUES (
            'codex_e2e_scratch_legacy_1',
            'codex-e2e-scratch-20260101t000000z-legacytoken1234-1@example.com',
            'codex_e2e_scratch_legacy_1',
            '${fastHash("legacy-pw")}',
            'salt',
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
          );
        `);

        db.exec(buildScratchInvalidationSql());

        const row = db.prepare('SELECT hashedPassword, salt FROM "User" WHERE id = ?').get("codex_e2e_scratch_legacy_1") as any;
        expect(row.hashedPassword).toBeNull();
        expect(row.salt).toBeNull();
      });

      it("never touches the kitchen personas", () => {
        const db = migratedDb();
        db.exec(buildKitchenResetSql({ passwords, hash: fastHash }));
        const users = generateScratchUsers(1);
        db.exec(buildScratchUsersSql({ users, passwords: passwordsFor(users, "pw"), hash: fastHash }));

        db.exec(buildScratchInvalidationSql());

        const chef = db.prepare('SELECT hashedPassword FROM "User" WHERE id = ?').get(KITCHEN.chef.id) as any;
        expect(bcrypt.compareSync(passwords.chef, chef.hashedPassword)).toBe(true);
      });

      it("is a no-op (does not throw) when no scratch user exists yet", () => {
        const db = migratedDb();
        expect(() => db.exec(buildScratchInvalidationSql())).not.toThrow();
      });

      it("makes a login attempt with the old password impossible: authenticatePasswordUser's null-hashedPassword short circuit applies", () => {
        // scripts/seed-qa-kitchen.mjs's buildScratchInvalidationSql comment documents that
        // app/lib/auth.server.ts's authenticatePasswordUser rejects any user row whose
        // hashedPassword is null before ever comparing a password. This test proves the SQL
        // side of that contract: after invalidation, the stored hash is exactly null, which is
        // the value that function's `!user.hashedPassword` check treats as "no password set".
        const db = migratedDb();
        const users = generateScratchUsers(1);
        const password = "scratch-pw-1";
        db.exec(buildScratchUsersSql({ users, passwords: passwordsFor(users), hash: fastHash }));
        const before = db.prepare('SELECT hashedPassword FROM "User" WHERE id = ?').get(users[0].id) as any;
        expect(bcrypt.compareSync(password, before.hashedPassword)).toBe(true);

        db.exec(buildScratchInvalidationSql());

        const after = db.prepare('SELECT hashedPassword FROM "User" WHERE id = ?').get(users[0].id) as any;
        expect(after.hashedPassword).toBeNull();
      });
    });
  });

  it("refuses any target but QA", () => {
    expect(() => parseSeedKitchenArgs([])).toThrow(/--target-env qa/);
    expect(() => parseSeedKitchenArgs(["--target-env", "production"])).toThrow(/--target-env qa/);
    expect(parseSeedKitchenArgs(["--target-env", "qa", "--credentials-out", "/tmp/c.json"])).toEqual({
      targetEnv: "qa",
      dryRun: false,
      credentialsOut: "/tmp/c.json",
      rotate: false,
    });
  });

  it("defaults credentialsOut to null and rotate to false when neither flag is given", () => {
    expect(parseSeedKitchenArgs(["--target-env", "qa"])).toEqual({
      targetEnv: "qa",
      dryRun: false,
      credentialsOut: null,
      rotate: false,
    });
  });

  it("parses --rotate", () => {
    expect(parseSeedKitchenArgs(["--target-env", "qa", "--rotate"])).toEqual({
      targetEnv: "qa",
      dryRun: false,
      credentialsOut: null,
      rotate: true,
    });
  });

  it("throws when --credentials-out is the last argument with no value", () => {
    expect(() => parseSeedKitchenArgs(["--target-env", "qa", "--credentials-out"])).toThrow(
      /--credentials-out requires a path value/,
    );
  });

  it("throws when --credentials-out's value looks like another flag", () => {
    expect(() => parseSeedKitchenArgs(["--target-env", "qa", "--credentials-out", "--dry-run"])).toThrow(
      /--credentials-out requires a path value/,
    );
  });

  it.each([[["--risotto-cook"]], [["--risotto-cook", "away"]], [["--risotto-cook", "--dry-run"]]])("refuses %j, which doesn't say where the cook goes", (args) => {
    expect(() => parseSeedKitchenArgs(["--target-env", "qa", ...args])).toThrow("--risotto-cook requires `out` or `back`.");
  });

  describe("main", () => {
    it.each(["out", "back"])("--risotto-cook %s moves only the cook, without a reset or new passwords", (place) => {
      const [execFile, writeFile, mkdtemp] = [vi.fn(), vi.fn(), vi.fn()];
      main(["--target-env", "qa", "--risotto-cook", place], { execFile, writeFile, mkdtemp });
      expect(execFile.mock.calls).toEqual([
        ["pnpm", ["exec", "wrangler", "d1", "execute", "DB", "--remote", "--env", "qa", "--command", buildRisottoCookSql(place)], { stdio: "inherit" }],
      ]);
      expect(writeFile).not.toHaveBeenCalled();
      expect(mkdtemp).not.toHaveBeenCalled();
    });

    it("--risotto-cook with --dry-run only prints its SQL", () => {
      const execFile = vi.fn();
      const io = { log: vi.fn() };
      main(["--target-env", "qa", "--risotto-cook", "out", "--dry-run"], { execFile, io });
      expect(execFile).not.toHaveBeenCalled();
      expect(io.log.mock.calls).toEqual([[buildRisottoCookSql("out")]]);
    });

    it("writes the reset SQL to a temp file, runs wrangler, removes the temp dir, and writes+restricts credentials", () => {
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-abc123");
      const io = { log: vi.fn() };
      const tmpFile = "/tmp/spoonjoy-qa-kitchen-abc123/kitchen-reset.sql";

      main(["--target-env", "qa", "--credentials-out", "/tmp/creds.json"], {
        execFile,
        writeFile,
        mkdtemp,
        rm,
        chmod,
        hash: fastHash,
        io,
      });

      expect(mkdtemp).toHaveBeenCalledTimes(1);
      expect(writeFile).toHaveBeenCalledTimes(2);
      expect(writeFile.mock.calls[0][0]).toBe(tmpFile);
      expect(writeFile.mock.calls[0][1]).toContain('INSERT INTO "User"');
      expect(writeFile.mock.calls[0][2]).toEqual({ encoding: "utf8", mode: 0o600 });

      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0][0]).toBe("pnpm");
      expect(execFile.mock.calls[0][1]).toEqual([
        "exec",
        "wrangler",
        "d1",
        "execute",
        "DB",
        "--remote",
        "--env",
        "qa",
        "--file",
        tmpFile,
      ]);

      // The whole temp directory is removed, not just the file inside it.
      expect(rm).toHaveBeenCalledWith("/tmp/spoonjoy-qa-kitchen-abc123", { recursive: true, force: true });

      expect(writeFile.mock.calls[1][0]).toBe("/tmp/creds.json");
      const credentials = JSON.parse(writeFile.mock.calls[1][1] as string);
      expect(credentials.chef).toEqual({ username: "qa_kitchen_chef", email: "qa-kitchen-chef@example.com", password: expect.any(String) });
      expect(credentials.friend).toEqual({ username: "qa_kitchen_friend", email: "qa-kitchen-friend@example.com", password: expect.any(String) });
      expect(credentials.newbie).toEqual({ username: "qa_kitchen_newbie", email: "qa-kitchen-newbie@example.com", password: expect.any(String) });
      expect(credentials.scratch).toHaveLength(SCRATCH_USER_COUNT);
      expect(credentials.scratchDesktop).toHaveLength(SCRATCH_USER_COUNT);
      for (const entry of [...credentials.scratch, ...credentials.scratchDesktop]) {
        // The seeded user id, which journeys send as the cook-session X-Spoonjoy-Cook-User header.
        expect(entry.id).toBe(entry.username);
        expect(entry.email).toMatch(/^codex-e2e-s-/);
        expect(entry.username).toMatch(/^codex_e2e_s_/);
        expect(entry.username.length).toBeLessThanOrEqual(40);
        expect(entry.password).toEqual(expect.any(String));
      }
      // scratch[n - 1] is index n's base account; scratchDesktop[n - 1] is its desktop twin, with
      // its own password. Every scratch account in the file was inserted by the wrangler SQL.
      for (const [index, entry] of credentials.scratch.entries()) {
        expect(entry.username).toMatch(new RegExp(`_${index + 1}$`));
        const twin = credentials.scratchDesktop[index];
        expect(twin.username).toBe(`${entry.username}d`);
        expect(twin.password).not.toBe(entry.password);
      }
      for (const entry of [...credentials.scratch, ...credentials.scratchDesktop]) {
        expect(writeFile.mock.calls[0][1]).toContain(`'${entry.email}'`);
      }
      expect(writeFile.mock.calls[1][2]).toEqual({ encoding: "utf8", mode: 0o600 });
      // chmod explicitly restricts the credentials file even if it already existed
      // (writeFile's mode option only applies to a newly created file).
      expect(chmod).toHaveBeenCalledWith("/tmp/creds.json", 0o600);
      expect(io.log).not.toHaveBeenCalled();
    });

    it("--rotate invalidates existing scratch users in place instead of minting a new batch", () => {
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-rotate");
      const io = { log: vi.fn() };
      const generateScratch = vi.fn(generateScratchUsers);
      const generateScratchPasswordsSpy = vi.fn(generateScratchPasswords);

      main(["--target-env", "qa", "--rotate"], {
        execFile,
        writeFile,
        mkdtemp,
        rm,
        chmod,
        hash: fastHash,
        io,
        generateScratch,
        generateScratchPasswords: generateScratchPasswordsSpy,
      });

      // No new scratch batch is generated or inserted: neither generator is called, and the
      // written SQL contains the invalidation UPDATE instead of any scratch INSERT.
      expect(generateScratch).not.toHaveBeenCalled();
      expect(generateScratchPasswordsSpy).not.toHaveBeenCalled();
      const sql = writeFile.mock.calls[0][1] as string;
      expect(sql).toContain('UPDATE "User" SET hashedPassword = NULL, salt = NULL, sessionVersion = sessionVersion + 1');
      expect(sql).not.toContain("INSERT OR IGNORE INTO \"User\"");
      // The kitchen personas are still reset/rotated as before.
      expect(sql).toContain('INSERT INTO "User"');
    });

    it("--rotate with --credentials-out writes an empty scratch array (no new scratch batch exists to record)", () => {
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-rotate-creds");
      const io = { log: vi.fn() };

      main(["--target-env", "qa", "--rotate", "--credentials-out", "/tmp/creds-rotate.json"], {
        execFile,
        writeFile,
        mkdtemp,
        rm,
        chmod,
        hash: fastHash,
        io,
      });

      const credentials = JSON.parse(writeFile.mock.calls[1][1] as string);
      expect(credentials.scratch).toEqual([]);
      expect(credentials.scratchDesktop).toEqual([]);
    });

    it("runs wrangler and writes no credentials file (and never calls chmod) when --credentials-out is not given", () => {
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-noout");
      const io = { log: vi.fn() };

      main(["--target-env", "qa"], { execFile, writeFile, mkdtemp, rm, chmod, hash: fastHash, io });

      expect(execFile).toHaveBeenCalledTimes(1);
      expect(rm).toHaveBeenCalledWith("/tmp/spoonjoy-qa-kitchen-noout", { recursive: true, force: true });
      expect(writeFile).toHaveBeenCalledTimes(1);
      expect(chmod).not.toHaveBeenCalled();
    });

    it("still removes the temp dir and rethrows when wrangler fails, writing no credentials", () => {
      const wranglerError = new Error("wrangler failed");
      const execFile = vi.fn(() => {
        throw wranglerError;
      });
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-def456");
      const io = { log: vi.fn() };

      expect(() =>
        main(["--target-env", "qa", "--credentials-out", "/tmp/creds.json"], {
          execFile,
          writeFile,
          mkdtemp,
          rm,
          chmod,
          hash: fastHash,
          io,
        }),
      ).toThrow(wranglerError);

      expect(rm).toHaveBeenCalledWith("/tmp/spoonjoy-qa-kitchen-def456", { recursive: true, force: true });
      expect(writeFile).toHaveBeenCalledTimes(1);
      expect(chmod).not.toHaveBeenCalled();
    });

    it("rethrows a cleanup failure when wrangler itself succeeds", () => {
      const cleanupError = new Error("rm failed");
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn(() => {
        throw cleanupError;
      });
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-cleanupfail");
      const io = { log: vi.fn() };

      expect(() => main(["--target-env", "qa"], { execFile, writeFile, mkdtemp, rm, chmod, hash: fastHash, io })).toThrow(
        cleanupError,
      );
      expect(execFile).toHaveBeenCalledTimes(1);
      // No credentials write was reached (no --credentials-out here, and even if there
      // were, the thrown cleanup error would still stop execution before it).
      expect(writeFile).toHaveBeenCalledTimes(1);
    });

    it("does not let a cleanup failure hide a wrangler failure", () => {
      const wranglerError = new Error("wrangler failed");
      const cleanupError = new Error("rm also failed");
      const execFile = vi.fn(() => {
        throw wranglerError;
      });
      const writeFile = vi.fn();
      const rm = vi.fn(() => {
        throw cleanupError;
      });
      const chmod = vi.fn();
      const mkdtemp = vi.fn(() => "/tmp/spoonjoy-qa-kitchen-bothfail");
      const io = { log: vi.fn() };

      let thrown: unknown;
      try {
        main(["--target-env", "qa"], { execFile, writeFile, mkdtemp, rm, chmod, hash: fastHash, io });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(wranglerError);
      expect(thrown).not.toBe(cleanupError);
    });

    it("prints redacted SQL and performs no side effects in dry-run mode", () => {
      const execFile = vi.fn();
      const writeFile = vi.fn();
      const rm = vi.fn();
      const chmod = vi.fn();
      const mkdtemp = vi.fn();
      const log = vi.fn();

      main(["--target-env", "qa", "--dry-run", "--credentials-out", "/tmp/creds.json"], {
        execFile,
        writeFile,
        mkdtemp,
        rm,
        chmod,
        hash: fastHash,
        io: { log },
      });

      expect(execFile).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
      expect(mkdtemp).not.toHaveBeenCalled();
      expect(rm).not.toHaveBeenCalled();
      expect(chmod).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
      const printed = log.mock.calls[0][0] as string;
      expect(printed).toContain('INSERT INTO "User"');
      expect(printed).toContain("<hash>");
      expect(printed).not.toMatch(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{22,53}/);
    });

    it("never prints the actual plaintext passwords in dry-run mode, via an injected password generator", () => {
      const knownPasswords = { chef: "chef-plaintext-pw", friend: "friend-plaintext-pw", newbie: "newbie-plaintext-pw" };
      const generatePasswords = vi.fn(() => knownPasswords);
      const log = vi.fn();

      main(["--target-env", "qa", "--dry-run"], { generatePasswords, hash: fastHash, io: { log } });

      expect(generatePasswords).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledTimes(1);
      const printed = log.mock.calls[0][0] as string;
      expect(printed).not.toContain(knownPasswords.chef);
      expect(printed).not.toContain(knownPasswords.friend);
      expect(printed).not.toContain(knownPasswords.newbie);
    });

    it("uses process.argv and real dependencies by default", () => {
      const originalArgv = process.argv;
      process.argv = [originalArgv[0], originalArgv[1], "--target-env", "qa", "--dry-run"];
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const hashed = fastHash("pw");
      const hashSync = vi.spyOn(bcrypt, "hashSync").mockReturnValue(hashed);
      try {
        main();
        expect(log).toHaveBeenCalledTimes(1);
        expect(hashSync.mock.calls.map(([, cost]) => cost)).toEqual(Array(3 + SCRATCH_ACCOUNT_COUNT).fill(10));
      } finally {
        hashSync.mockRestore();
        log.mockRestore();
        process.argv = originalArgv;
      }
    });
  });

  describe("CLI guard", () => {
    it("detects the CLI entrypoint from a module URL and argv[1]", () => {
      expect(isCliEntry("file:///tmp/seed-qa-kitchen.mjs", "/tmp/seed-qa-kitchen.mjs")).toBe(true);
      expect(isCliEntry("file:///tmp/seed-qa-kitchen.mjs", undefined)).toBe(false);
      expect(isCliEntry("file:///tmp/seed-qa-kitchen.mjs", "/tmp/other.mjs")).toBe(false);
    });

    it("runs the injected main only when the module URL matches argv[1], and reports errors via onError", () => {
      const runMain = vi.fn();
      const onError = vi.fn();

      expect(
        runCliIfEntry({
          moduleUrl: "file:///tmp/other.mjs",
          argv1: "/tmp/seed-qa-kitchen.mjs",
          runMain,
          onError,
        }),
      ).toBe(false);
      expect(runMain).not.toHaveBeenCalled();

      expect(
        runCliIfEntry({
          moduleUrl: "file:///tmp/seed-qa-kitchen.mjs",
          argv1: "/tmp/seed-qa-kitchen.mjs",
          runMain,
          onError,
        }),
      ).toBe(true);
      expect(runMain).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();

      const failure = new Error("boom");
      const failingMain = vi.fn(() => {
        throw failure;
      });
      expect(
        runCliIfEntry({
          moduleUrl: "file:///tmp/seed-qa-kitchen.mjs",
          argv1: "/tmp/seed-qa-kitchen.mjs",
          runMain: failingMain,
          onError,
        }),
      ).toBe(true);
      expect(onError).toHaveBeenCalledWith(failure);
    });

    it("uses import.meta.url and process.argv[1] by default, and never runs from a test module", () => {
      expect(runCliIfEntry()).toBe(false);
    });

    it("prints an Error message and sets a failing exit code via the injected io", () => {
      const io = { error: vi.fn() };
      const originalExitCode = process.exitCode;
      try {
        defaultCliErrorHandler(new Error("kaboom"), io);
        expect(io.error).toHaveBeenCalledWith("kaboom");
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = originalExitCode;
      }
    });

    it("stringifies a non-Error thrown value via the injected io", () => {
      const io = { error: vi.fn() };
      const originalExitCode = process.exitCode;
      try {
        defaultCliErrorHandler("plain string failure", io);
        expect(io.error).toHaveBeenCalledWith("plain string failure");
      } finally {
        process.exitCode = originalExitCode;
      }
    });

    it("defaults to console when no io is injected", () => {
      const originalExitCode = process.exitCode;
      try {
        expectConsoleError("kaboom-default");
        defaultCliErrorHandler(new Error("kaboom-default"));
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = originalExitCode;
      }
    });
  });
});

describe("scratchIndexCount", () => {
  it("counts the scratch setup files, numbered 1 to n, and ignores other files", () => {
    expect(scratchIndexCount(["2-cookbooks.setup.ts", "1-recipe-editing.setup.ts", "README.md"])).toBe(2);
    expect(scratchIndexCount([])).toBe(0);
  });

  it("fails when two files take the same index or one is skipped, naming what it found", () => {
    expect(() => scratchIndexCount(["1-a.setup.ts", "2-b.setup.ts", "2-c.setup.ts"])).toThrow(
      "e2e/journeys/scratch/ must number its setup files 1 to 3, each once; found 1, 2, 2. Take the next free index.",
    );
    expect(() => scratchIndexCount(["1-a.setup.ts", "3-c.setup.ts"])).toThrow("found 1, 3.");
  });
});
