import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import DatabaseSync from "better-sqlite3";
type DatabaseSyncType = InstanceType<typeof DatabaseSync>;
import { afterEach, describe, expect, it } from "vitest";

import {
  buildApplySql,
  buildBlockerReportSql,
  buildExactOauthClientCleanupSql,
  buildQaR2CandidateSql,
  buildScratchCleanupSql,
  disposableUserScope,
} from "../../scripts/cleanup-local-qa-data.mjs";
import { buildMcpCanaryCleanupD1Args } from "../../scripts/smoke-live-helpers.mjs";


const SCRATCH_TABLES = [
  "cleanup_blockers",
  "disposable_cover_image_urls",
  "disposable_covers",
  "disposable_credentials",
  "disposable_spoons",
  "disposable_users",
  "hard_delete_recipes",
  "soft_delete_recipes",
] as const;

function createCleanupDatabase(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT NOT NULL, username TEXT NOT NULL, photoUrl TEXT, createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE Recipe (id TEXT PRIMARY KEY, title TEXT NOT NULL, chefId TEXT NOT NULL, sourceRecipeId TEXT, activeCoverId TEXT, deletedAt TEXT);
    CREATE TABLE RecipeSpoon (id TEXT PRIMARY KEY, chefId TEXT NOT NULL, recipeId TEXT NOT NULL, note TEXT, photoUrl TEXT);
    CREATE TABLE OAuthClient (id TEXT PRIMARY KEY, clientName TEXT, redirectUris TEXT NOT NULL);
    CREATE TABLE OAuthGrant (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE,
      clientId TEXT NOT NULL REFERENCES OAuthClient(id) ON DELETE CASCADE,
      connectionKey TEXT NOT NULL
    );
    CREATE TABLE ApiCredential (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE,
      oauthClientId TEXT
    );
    CREATE TABLE RecipeCover (
      id TEXT PRIMARY KEY,
      recipeId TEXT NOT NULL,
      sourceSpoonId TEXT,
      createdById TEXT,
      imageUrl TEXT,
      stylizedImageUrl TEXT,
      sourceImageUrl TEXT
    );
    CREATE TABLE AgentConnectionRequest (
      id TEXT PRIMARY KEY,
      approvedById TEXT REFERENCES User(id) ON DELETE SET NULL,
      credentialId TEXT REFERENCES ApiCredential(id) ON DELETE SET NULL
    );
    CREATE TABLE ApiIdempotencyKey (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE,
      credentialId TEXT REFERENCES ApiCredential(id) ON DELETE SET NULL
    );
    CREATE TABLE ApiMutationTombstone (
      id TEXT PRIMARY KEY,
      idempotencyKeyId TEXT NOT NULL REFERENCES ApiIdempotencyKey(id) ON DELETE CASCADE
    );
    CREATE TABLE OAuthAuthCode (
      id TEXT PRIMARY KEY,
      clientId TEXT NOT NULL,
      userId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE
    );
    CREATE TABLE OAuthRefreshToken (
      id TEXT PRIMARY KEY,
      clientId TEXT NOT NULL,
      userId TEXT NOT NULL REFERENCES User(id) ON DELETE CASCADE,
      connectionKey TEXT
    );
    CREATE TABLE OAuthTokenIssuance (
      id TEXT PRIMARY KEY,
      grantId TEXT NOT NULL REFERENCES OAuthGrant(id) ON DELETE CASCADE,
      authorizationCodeId TEXT REFERENCES OAuthAuthCode(id) ON DELETE NO ACTION,
      accessCredentialId TEXT NOT NULL REFERENCES ApiCredential(id) ON DELETE NO ACTION,
      refreshTokenId TEXT NOT NULL REFERENCES OAuthRefreshToken(id) ON DELETE NO ACTION
    );
    CREATE TABLE OAuthRefreshLineage (
      refreshTokenId TEXT PRIMARY KEY REFERENCES OAuthRefreshToken(id) ON DELETE NO ACTION,
      grantId TEXT NOT NULL REFERENCES OAuthGrant(id) ON DELETE CASCADE,
      issuanceId TEXT NOT NULL REFERENCES OAuthTokenIssuance(id) ON DELETE NO ACTION
    );
    CREATE TABLE NotificationEvent (id TEXT PRIMARY KEY, recipientId TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE Cookbook (id TEXT PRIMARY KEY, authorId TEXT NOT NULL);
    CREATE TABLE RecipeInCookbook (id TEXT PRIMARY KEY, recipeId TEXT NOT NULL, cookbookId TEXT NOT NULL, addedById TEXT NOT NULL);
    CREATE TABLE OAuth (userId TEXT NOT NULL);
    CREATE TABLE UserCredential (userId TEXT NOT NULL);
    CREATE TABLE NativePushDevice (userId TEXT NOT NULL);
    CREATE TABLE PushSubscription (userId TEXT NOT NULL);
    CREATE TABLE NotificationPreference (userId TEXT NOT NULL);
    CREATE TABLE RecipeView (userId TEXT NOT NULL);
    CREATE TABLE SavedRecipe (userId TEXT NOT NULL, recipeId TEXT NOT NULL);
    CREATE TABLE ImageGenLedger (userId TEXT NOT NULL);
    CREATE TABLE Unit (id TEXT PRIMARY KEY);
    CREATE TABLE IngredientRef (id TEXT PRIMARY KEY);
    CREATE TABLE Ingredient (id TEXT PRIMARY KEY, unitId TEXT REFERENCES Unit(id), ingredientRefId TEXT REFERENCES IngredientRef(id));
    CREATE TABLE ShoppingListItem (id TEXT PRIMARY KEY, unitId TEXT REFERENCES Unit(id), ingredientRefId TEXT REFERENCES IngredientRef(id));
  `);
  return db;
}

function blockerRows(db: DatabaseSyncType) {
  return buildBlockerReportSql()
    .split("\n\n")
    .flatMap((statement) => db.prepare(statement).all() as Array<{ blocker: string; rowId: string }>);
}

function ids(db: DatabaseSyncType, table: string) {
  return (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>)
    .map((row) => row.id);
}

function rowCount(db: DatabaseSyncType, table: string) {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function scratchSchemaRows(db: DatabaseSyncType) {
  const placeholders = SCRATCH_TABLES.map(() => "?").join(", ");
  return db.prepare(`
    SELECT name, 'main' AS schemaName FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})
    UNION ALL
    SELECT name, 'temp' AS schemaName FROM sqlite_temp_master WHERE type = 'table' AND name IN (${placeholders})
    ORDER BY name
  `).all(...SCRATCH_TABLES, ...SCRATCH_TABLES);
}

describe("cleanup-local-qa-data executable ownership boundaries", () => {
  let db: DatabaseSyncType | undefined;
  let tempRoot: string | undefined;

  afterEach(() => {
    db?.close();
    db = undefined;
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = undefined;
  });

  it("with a cutoff, deletes only disposable accounts older than it and keeps a run's fresh account, its rows and its photos", () => {
    db = createCleanupDatabase();
    const createdBefore = (db.prepare("SELECT CAST(strftime('%s', 'now', '-6 hours') AS INTEGER) AS cutoff").get() as { cutoff: number }).cutoff;
    db.exec(`
      INSERT INTO User VALUES ('person', 'cook@example.com', 'cook', NULL, datetime('now', '-30 days'));
      INSERT INTO User VALUES ('old-smoke', 'codex-smoke-old@example.com', 'codex_smoke_old', '/photos/profiles/old-smoke/a.jpg', datetime('now', '-7 hours'));
      INSERT INTO User VALUES ('fresh-smoke', 'codex-smoke-fresh@example.com', 'codex_smoke_fresh', '/photos/profiles/fresh-smoke/a.jpg', datetime('now', '-5 minutes'));
      INSERT INTO User VALUES ('old-native', 'codex-native-old-1@example.com', 'codex_native_old_1', NULL, datetime('now', '-7 hours'));
      INSERT INTO User VALUES ('running-native', 'codex-native-run-1@example.com', 'codex_native_run_1', NULL, datetime('now', '-4 hours'));
      INSERT INTO User VALUES ('undated-smoke', 'codex-smoke-undated@example.com', 'codex_smoke_undated', NULL, 'not a date');
      INSERT INTO Recipe (id, title, chefId) VALUES ('old-recipe', 'Codex smoke skillet old', 'old-smoke');
      INSERT INTO Recipe (id, title, chefId) VALUES ('fresh-recipe', 'Codex smoke skillet fresh', 'fresh-smoke');
      INSERT INTO Recipe (id, title, chefId) VALUES ('person-test-recipe', 'Codex leftover', 'person');
      INSERT INTO RecipeSpoon (id, chefId, recipeId, note, photoUrl) VALUES ('old-spoon', 'old-smoke', 'old-recipe', NULL, '/photos/spoons/old-smoke/old-recipe/s.jpg');
      INSERT INTO RecipeSpoon (id, chefId, recipeId, note, photoUrl) VALUES ('fresh-spoon', 'fresh-smoke', 'fresh-recipe', NULL, '/photos/spoons/fresh-smoke/fresh-recipe/s.jpg');
      INSERT INTO Cookbook (id, authorId) VALUES ('fresh-cookbook', 'fresh-smoke');
      INSERT INTO RecipeInCookbook (id, recipeId, cookbookId, addedById) VALUES ('fresh-ric', 'fresh-recipe', 'fresh-cookbook', 'fresh-smoke');
      INSERT INTO ApiCredential (id, userId, oauthClientId) VALUES ('old-credential', 'old-smoke', NULL);
      INSERT INTO ApiCredential (id, userId, oauthClientId) VALUES ('fresh-credential', 'fresh-smoke', NULL);
    `);

    const photoKeys = buildQaR2CandidateSql({ createdBefore })
      .split(/;\s*(?=WITH\b)/)
      .flatMap((statement) => db!.prepare(statement).all() as Array<{ action: string; key: string }>)
      .map((row) => `${row.action} ${row.key}`)
      .sort();
    expect(photoKeys).toEqual(["delete profiles/old-smoke/a.jpg", "delete spoons/old-smoke/old-recipe/s.jpg"]);
    expect(buildBlockerReportSql({ createdBefore })
      .split("\n\n")
      .flatMap((statement) => db!.prepare(statement).all())).toEqual([]);
    expect(db.prepare(disposableUserScope(createdBefore).keptYoungCountSql).get()).toEqual({
      item: "disposable users kept because they are newer than the cutoff",
      count: 3,
    });
    db.exec(buildApplySql({ createdBefore }));

    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(ids(db, "User")).toEqual(["fresh-smoke", "person", "running-native", "undated-smoke"]);
    expect(ids(db, "Recipe")).toEqual(["fresh-recipe", "person-test-recipe"]);
    expect(ids(db, "RecipeSpoon")).toEqual(["fresh-spoon"]);
    expect(ids(db, "Cookbook")).toEqual(["fresh-cookbook"]);
    expect(ids(db, "RecipeInCookbook")).toEqual(["fresh-ric"]);
    expect(ids(db, "ApiCredential")).toEqual(["fresh-credential"]);
    const deletedAt = (id: string) => (db!.prepare("SELECT deletedAt FROM Recipe WHERE id = ?").get(id) as { deletedAt: string | null }).deletedAt;
    expect(deletedAt("fresh-recipe")).toBeNull();
    expect(deletedAt("person-test-recipe")).not.toBeNull();
    expect(scratchSchemaRows(db)).toEqual([]);
  });

  it("deletes populated disposable-user lineage while leaving lookalike OAuth graphs untouched", () => {
    db = createCleanupDatabase();
    db.exec(`
      INSERT INTO User VALUES ('seed-user', 'demo@example.com', 'demo', NULL, datetime('now'));
      INSERT INTO User VALUES ('codex-user', 'codex-broad-cleanup@example.com', 'codex_broad_cleanup', NULL, datetime('now'));
      INSERT INTO OAuthClient VALUES ('lookalike-client', 'E2E OAuth Client', 'http://localhost:5197/privacy');
      INSERT INTO OAuthClient VALUES ('disposable-client', 'E2E OAuth Client', 'http://localhost:5197/privacy');
      INSERT INTO OAuthGrant VALUES ('lookalike-grant', 'seed-user', 'lookalike-client', 'lookalike-connection');
      INSERT INTO OAuthGrant VALUES ('disposable-grant', 'codex-user', 'disposable-client', 'disposable-connection');
      INSERT INTO ApiCredential VALUES ('lookalike-credential', 'seed-user', 'lookalike-client');
      INSERT INTO ApiCredential VALUES ('disposable-credential', 'codex-user', 'disposable-client');
      INSERT INTO OAuthAuthCode VALUES ('lookalike-code', 'lookalike-client', 'seed-user');
      INSERT INTO OAuthAuthCode VALUES ('disposable-code', 'disposable-client', 'codex-user');
      INSERT INTO OAuthRefreshToken VALUES ('lookalike-refresh', 'lookalike-client', 'seed-user', 'lookalike-connection');
      INSERT INTO OAuthRefreshToken VALUES ('disposable-refresh', 'disposable-client', 'codex-user', 'disposable-connection');
      INSERT INTO OAuthTokenIssuance VALUES ('disposable-issuance', 'disposable-grant', 'disposable-code', 'disposable-credential', 'disposable-refresh');
      INSERT INTO OAuthRefreshLineage VALUES ('disposable-refresh', 'disposable-grant', 'disposable-issuance');
    `);

    expect(blockerRows(db)).toEqual([]);
    db.exec(buildApplySql());

    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(ids(db, "User")).toEqual(["seed-user"]);
    expect(ids(db, "OAuthClient")).toEqual(["disposable-client", "lookalike-client"]);
    expect(ids(db, "OAuthGrant")).toEqual(["lookalike-grant"]);
    expect(ids(db, "ApiCredential")).toEqual(["lookalike-credential"]);
    expect(ids(db, "OAuthAuthCode")).toEqual(["lookalike-code"]);
    expect(ids(db, "OAuthRefreshToken")).toEqual(["lookalike-refresh"]);
    expect(rowCount(db, "OAuthTokenIssuance")).toBe(0);
    expect(rowCount(db, "OAuthRefreshLineage")).toBe(0);
    expect(scratchSchemaRows(db)).toEqual([]);
  });

  it("detects a non-disposable NotificationEvent payload blocker even when the disposable id is longer than Cloudflare D1's 50-byte LIKE/GLOB pattern limit", () => {
    // A disposable user id this long broke QA cleanup: this blocker used to build a
    // concatenated LIKE pattern ('%' || id || '%'), which D1 (unlike local SQLite, which has no
    // such cap) rejects past 50 bytes with SQLITE_ERROR 7500 "LIKE or GLOB pattern too complex".
    // This test runs against local SQLite, so it cannot reproduce that D1-specific rejection —
    // what it proves is that instr(...), the replacement, still correctly finds the reference at
    // this length (functional correctness of the fix). The static assertion that the generated
    // SQL never contains a concatenated LIKE pattern again (test/scripts/cleanup-local-qa-data.
    // test.ts) is what actually guards against the D1 limit reappearing.
    db = createCleanupDatabase();
    const longDisposableUserId = `codex-user-${"a".repeat(50)}`;
    expect(longDisposableUserId.length).toBeGreaterThan(50);
    db.exec(`
      INSERT INTO User VALUES ('seed-user', 'demo@example.com', 'demo', NULL, datetime('now'));
      INSERT INTO User VALUES ('${longDisposableUserId}', 'codex-broad-cleanup@example.com', 'codex_broad_cleanup', NULL, datetime('now'));
      INSERT INTO NotificationEvent VALUES ('notif-1', 'seed-user', 'mentions ${longDisposableUserId} in its payload');
    `);

    expect(blockerRows(db)).toEqual([{ blocker: "blocker_notification_payload", rowId: "notif-1" }]);
    expect(() => db!.exec(buildApplySql())).toThrow(/malformed JSON/);
  });

  it("deletes only captured OAuth client IDs, their credential support graph, and no principal", () => {
    db = createCleanupDatabase();
    db.exec(`
      INSERT INTO User VALUES ('seed-user', 'demo@example.com', 'demo', NULL, datetime('now'));
      INSERT INTO OAuthClient VALUES ('captured-client', 'E2E OAuth Client [run-owned]', 'http://localhost:5197/privacy');
      INSERT INTO OAuthClient VALUES ('lookalike-client', 'E2E OAuth Client [run-owned]', 'http://localhost:5197/privacy');
      INSERT INTO OAuthGrant VALUES ('captured-grant', 'seed-user', 'captured-client', 'captured-connection');
      INSERT INTO OAuthGrant VALUES ('lookalike-grant', 'seed-user', 'lookalike-client', 'lookalike-connection');
      INSERT INTO ApiCredential VALUES ('captured-credential', 'seed-user', 'captured-client');
      INSERT INTO ApiCredential VALUES ('lookalike-credential', 'seed-user', 'lookalike-client');
      INSERT INTO AgentConnectionRequest VALUES ('captured-connection', 'seed-user', 'captured-credential');
      INSERT INTO AgentConnectionRequest VALUES ('lookalike-connection', 'seed-user', 'lookalike-credential');
      INSERT INTO ApiIdempotencyKey VALUES ('captured-idempotency', 'seed-user', 'captured-credential');
      INSERT INTO ApiIdempotencyKey VALUES ('lookalike-idempotency', 'seed-user', 'lookalike-credential');
      INSERT INTO ApiMutationTombstone VALUES ('captured-tombstone', 'captured-idempotency');
      INSERT INTO ApiMutationTombstone VALUES ('lookalike-tombstone', 'lookalike-idempotency');
      INSERT INTO OAuthAuthCode VALUES ('captured-code', 'captured-client', 'seed-user');
      INSERT INTO OAuthAuthCode VALUES ('lookalike-code', 'lookalike-client', 'seed-user');
      INSERT INTO OAuthRefreshToken VALUES ('captured-refresh', 'captured-client', 'seed-user', 'captured-connection');
      INSERT INTO OAuthRefreshToken VALUES ('lookalike-refresh', 'lookalike-client', 'seed-user', 'lookalike-connection');
      INSERT INTO OAuthTokenIssuance VALUES ('captured-issuance', 'captured-grant', 'captured-code', 'captured-credential', 'captured-refresh');
      INSERT INTO OAuthTokenIssuance VALUES ('lookalike-issuance', 'lookalike-grant', 'lookalike-code', 'lookalike-credential', 'lookalike-refresh');
      INSERT INTO OAuthRefreshLineage VALUES ('captured-refresh', 'captured-grant', 'captured-issuance');
      INSERT INTO OAuthRefreshLineage VALUES ('lookalike-refresh', 'lookalike-grant', 'lookalike-issuance');
    `);

    db.exec(buildExactOauthClientCleanupSql(["captured-client"]));

    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(ids(db, "User")).toEqual(["seed-user"]);
    expect(ids(db, "OAuthClient")).toEqual(["lookalike-client"]);
    expect(ids(db, "OAuthGrant")).toEqual(["lookalike-grant"]);
    expect(ids(db, "ApiCredential")).toEqual(["lookalike-credential"]);
    expect(ids(db, "AgentConnectionRequest")).toEqual(["lookalike-connection"]);
    expect(ids(db, "ApiIdempotencyKey")).toEqual(["lookalike-idempotency"]);
    expect(ids(db, "ApiMutationTombstone")).toEqual(["lookalike-tombstone"]);
    expect(ids(db, "OAuthAuthCode")).toEqual(["lookalike-code"]);
    expect(ids(db, "OAuthRefreshToken")).toEqual(["lookalike-refresh"]);
    expect(ids(db, "OAuthTokenIssuance")).toEqual(["lookalike-issuance"]);
    expect(rowCount(db, "OAuthRefreshLineage")).toBe(1);
    expect(scratchSchemaRows(db)).toEqual([]);
  });

  it("executes MCP canary cleanup against a populated issuance lineage", () => {
    db = createCleanupDatabase();
    db.exec(`
      INSERT INTO User VALUES ('canary-user', 'canary@example.com', 'canary', NULL, datetime('now'));
      INSERT INTO OAuthClient VALUES ('canary-client', 'Claude', 'https://claude.ai/api/mcp/auth_callback');
      INSERT INTO OAuthGrant VALUES ('canary-grant', 'canary-user', 'canary-client', 'canary-connection');
      INSERT INTO ApiCredential VALUES ('canary-credential', 'canary-user', 'canary-client');
      INSERT INTO OAuthAuthCode VALUES ('canary-code', 'canary-client', 'canary-user');
      INSERT INTO OAuthRefreshToken VALUES ('canary-refresh', 'canary-client', 'canary-user', 'canary-connection');
      INSERT INTO OAuthTokenIssuance VALUES ('canary-issuance', 'canary-grant', 'canary-code', 'canary-credential', 'canary-refresh');
      INSERT INTO OAuthRefreshLineage VALUES ('canary-refresh', 'canary-grant', 'canary-issuance');
    `);

    const command = buildMcpCanaryCleanupD1Args({
      email: "canary@example.com",
      clientId: "canary-client",
      connectionKey: "canary-connection",
    }, { targetEnv: "production" }).at(-1);
    expect(typeof command).toBe("string");
    db.exec(command as string);

    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    for (const table of [
      "User",
      "OAuthClient",
      "OAuthGrant",
      "ApiCredential",
      "OAuthAuthCode",
      "OAuthRefreshToken",
      "OAuthTokenIssuance",
      "OAuthRefreshLineage",
    ]) {
      expect(rowCount(db, table)).toBe(0);
    }
  });

  it("persists no scratch schema when a blocker aborts cleanup", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "spoonjoy-cleanup-abort-"));
    const databasePath = join(tempRoot, "cleanup.sqlite");
    db = createCleanupDatabase(databasePath);
    db.exec(`
      INSERT INTO User VALUES ('codex-user', 'codex-e2e@example.com', 'codex_e2e', NULL, datetime('now'));
      INSERT INTO User VALUES ('seed-user', 'demo@example.com', 'demo', NULL, datetime('now'));
      INSERT INTO Recipe VALUES ('disposable-recipe', 'E2E owned recipe', 'codex-user', NULL, NULL, NULL);
      INSERT INTO Recipe VALUES ('retained-recipe', 'Seed recipe', 'seed-user', 'disposable-recipe', NULL, NULL);
    `);

    db.exec(buildScratchCleanupSql());
    try {
      expect(() => db!.exec(buildApplySql())).toThrow(/malformed JSON/);
    } finally {
      db.exec(buildScratchCleanupSql());
    }
    db.close();
    db = new DatabaseSync(databasePath);

    expect(ids(db, "Recipe")).toEqual(["disposable-recipe", "retained-recipe"]);
    expect(scratchSchemaRows(db)).toEqual([]);
  });

  it("apply removes a stale native user and everything it owns and keeps a young one", () => {
    // createdAt is written in the real @prisma/adapter-d1 format every native account will
    // actually have: `arg.toISOString().replace("Z", "+00:00")`, e.g.
    // '2026-09-27T12:34:56.789+00:00' -- never CURRENT_TIMESTAMP's space form, a 'Z' suffix, or
    // an integer. This is the one storage form that determines whether real rows ever get swept.
    db = createCleanupDatabase();
    db.exec(`
      INSERT INTO User (id, email, username, photoUrl, createdAt)
        VALUES (
          'stale-native-user',
          'codex-native-r9-1@example.com',
          'codex_native_r9_1',
          NULL,
          replace(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 hours'), 'Z', '+00:00')
        );
      INSERT INTO User (id, email, username, photoUrl, createdAt)
        VALUES (
          'young-native-user',
          'codex-native-r9-2@example.com',
          'codex_native_r9_2',
          NULL,
          replace(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'Z', '+00:00')
        );

      INSERT INTO Recipe (id, title, chefId, sourceRecipeId, activeCoverId, deletedAt)
        VALUES ('stale-native-recipe', 'codex stale native recipe', 'stale-native-user', NULL, NULL, NULL);
      INSERT INTO Recipe (id, title, chefId, sourceRecipeId, activeCoverId, deletedAt)
        VALUES ('young-native-recipe', 'codex young native recipe', 'young-native-user', NULL, NULL, NULL);

      INSERT INTO RecipeSpoon (id, chefId, recipeId, note, photoUrl)
        VALUES ('stale-native-spoon', 'stale-native-user', 'stale-native-recipe', NULL, NULL);
      INSERT INTO RecipeSpoon (id, chefId, recipeId, note, photoUrl)
        VALUES ('young-native-spoon', 'young-native-user', 'young-native-recipe', NULL, NULL);

      INSERT INTO Cookbook (id, authorId) VALUES ('stale-native-cookbook', 'stale-native-user');
      INSERT INTO Cookbook (id, authorId) VALUES ('young-native-cookbook', 'young-native-user');

      INSERT INTO RecipeInCookbook (id, recipeId, cookbookId, addedById)
        VALUES ('stale-native-ric', 'stale-native-recipe', 'stale-native-cookbook', 'stale-native-user');
      INSERT INTO RecipeInCookbook (id, recipeId, cookbookId, addedById)
        VALUES ('young-native-ric', 'young-native-recipe', 'young-native-cookbook', 'young-native-user');

      INSERT INTO ApiCredential (id, userId, oauthClientId)
        VALUES ('stale-native-credential', 'stale-native-user', NULL);
      INSERT INTO ApiCredential (id, userId, oauthClientId)
        VALUES ('young-native-credential', 'young-native-user', NULL);
    `);

    expect(blockerRows(db)).toEqual([]);
    db.exec(buildApplySql());

    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(ids(db, "User")).toEqual(["young-native-user"]);
    expect(ids(db, "Recipe")).toEqual(["young-native-recipe"]);
    expect(
      db.prepare("SELECT deletedAt FROM Recipe WHERE id = 'young-native-recipe'").get(),
    ).toEqual({ deletedAt: null });
    expect(ids(db, "RecipeSpoon")).toEqual(["young-native-spoon"]);
    expect(ids(db, "Cookbook")).toEqual(["young-native-cookbook"]);
    expect(ids(db, "RecipeInCookbook")).toEqual(["young-native-ric"]);
    expect(ids(db, "ApiCredential")).toEqual(["young-native-credential"]);
    expect(scratchSchemaRows(db)).toEqual([]);
  });
});
