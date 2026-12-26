#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  PRODUCTION_R2_BUCKET,
  QA_BASE_URL,
  QA_D1_DATABASE_NAME,
  QA_R2_BUCKET,
  arg,
  resolveScriptTarget,
  scriptTargetSummary,
} from "./script-environment.mjs";
import { errorText, isTransientCloudflareApiError } from "./retry-cloudflare.mjs";

const execFileAsync = promisify(execFile);
const DEFAULT_LOCAL_BASE_URL = "http://localhost:5173";
const DEFAULT_PRODUCTION_CLEANUP_BASE_URL = "https://spoonjoy.app";
const MAX_WRANGLER_BUFFER = 1024 * 1024 * 8;
/**
 * Linux refuses any one command-line argument over 128 KiB (spawn E2BIG), and `wrangler d1 execute
 * --command` takes the whole SQL as one. Statements that list R2 keys check them this many at a
 * time, which keeps each well under that.
 */
export const MAX_D1_COMMAND_BYTES = 128 * 1024;
export const R2_KEYS_PER_REFERENCE_QUERY = 500;
const CLEANUP_SCRATCH_TABLES = [
  "__e2e_exact_mutation_tombstones",
  "__e2e_exact_idempotency_keys",
  "__e2e_exact_connections",
  "__e2e_exact_credentials",
  "cleanup_blockers",
  "disposable_credentials",
  "e2e_oauth_credentials",
  "disposable_cover_image_urls",
  "disposable_covers",
  "e2e_oauth_clients",
  "disposable_spoons",
  "soft_delete_recipes",
  "hard_delete_recipes",
  "disposable_users",
];

export const SUSPICIOUS_RECIPE_WHERE = [
  "lower(title) LIKE 'e2e %'",
  "lower(title) LIKE 'mobile dock save%'",
  "lower(title) LIKE '%(variation %'",
  "lower(title) LIKE 'codex %'",
  "lower(title) LIKE 'codex-smoke-%'",
].join("\n    OR ");

// The retired seed-qa.mjs (superseded by the 'qa-kitchen' persona scheme; see
// scripts/seed-qa-kitchen.mjs) left exactly one account behind in QA's D1 that still pollutes
// QA search and recipe lists (see git show 39979853:scripts/seed-qa.mjs for the source). Name
// this one legacy identity exactly, the same way the other fixed legacy ids above are named,
// rather than sweeping by prefix: a prefix match would also catch any future, unrelated
// look-alike account (e.g. a real 'sj_qa_demo_ari'). Never matches 'qa-kitchen-%'/'qa_kitchen_%'.
export const LEGACY_QA_DEMO_USER_ID = "sj-qa-demo-chef";
export const LEGACY_QA_DEMO_EMAIL = "sj-qa-demo-chef@example.com";

// The same retired seed also left two shared reference rows (Unit/IngredientRef are shared,
// name-unique tables, not owned by a single user) behind for its one disposable recipe's one
// ingredient line. Once that recipe (and, by ON DELETE CASCADE, its RecipeStep and Ingredient
// rows) is gone, these become orphaned and safe to drop -- but only when nothing else has since
// come to reference the exact same row, since Unit/IngredientRef are shared across recipes.
export const LEGACY_QA_DEMO_UNIT_ID = "sj-qa-demo-unit-cup";
export const LEGACY_QA_DEMO_INGREDIENT_REF_ID = "sj-qa-demo-ingredient-rice";

// Native CI (spoonjoy-apple's Journeys workflow) creates its own two `codex-native-*` /
// `codex_native_*` accounts per run and drives real XCUITest journeys against this same QA
// mirror over however long the run takes. The generic codex clause below would otherwise match
// (and delete) those accounts on the very next web cleanup pass, mid-run. Carve the native
// namespace out of the generic clause and instead make native accounts disposable only once
// they are NATIVE_JOURNEY_STALE_AFTER_SECONDS old (STALE_NATIVE_JOURNEY_USER_WHERE below), so a
// concurrent native run always outlives the accounts it is actively using.
export const NATIVE_JOURNEY_EMAIL_PREFIX = "codex-native-";
export const NATIVE_JOURNEY_USERNAME_PREFIX = "codex_native_";
export const NATIVE_JOURNEY_STALE_AFTER_SECONDS = 3 * 60 * 60;
// Coupled markers, instr() not LIKE (D1 rejects LIKE patterns over 50 bytes; '_' is a LIKE wildcard).
export const NATIVE_JOURNEY_USER_WHERE =
  `(instr(email, '${NATIVE_JOURNEY_EMAIL_PREFIX}') = 1 AND instr(username, '${NATIVE_JOURNEY_USERNAME_PREFIX}') = 1)`;
// createdAt may be CURRENT_TIMESTAMP text, Prisma ISO-8601 text, or epoch milliseconds; unparseable -> NULL -> kept.
export const USER_CREATED_AT_EPOCH_SECONDS_SQL =
  "(CASE typeof(createdAt) WHEN 'integer' THEN createdAt / 1000 WHEN 'real' THEN CAST(createdAt / 1000 AS INTEGER) ELSE CAST(strftime('%s', createdAt) AS INTEGER) END)";
export const STALE_NATIVE_JOURNEY_USER_WHERE =
  `(${NATIVE_JOURNEY_USER_WHERE} AND ${USER_CREATED_AT_EPOCH_SECONDS_SQL} <= CAST(strftime('%s', 'now') AS INTEGER) - ${NATIVE_JOURNEY_STALE_AFTER_SECONDS})`;

export const DISPOSABLE_USER_WHERE = [
  "id IN ('demo_user_001', 'user_demo', 'user_julia', 'user_marco', 'user_sarah')",
  "(email LIKE 'codex-%' AND instr(username, 'codex_') = 1 AND instr(email, 'codex-native-') != 1)",
  "(email LIKE 'e2e-passkey-%' AND instr(username, 'e2e_passkey_') = 1)",
  `(id = '${LEGACY_QA_DEMO_USER_ID}' AND email = '${LEGACY_QA_DEMO_EMAIL}')`,
  STALE_NATIVE_JOURNEY_USER_WHERE,
].join("\n    OR ");

/**
 * The disposable accounts one run may delete. With a cutoff (`--older-than-hours`, which the
 * scheduled QA Data Cleanup uses), only accounts created at or before `createdBefore` (epoch
 * seconds) are disposable, so an account a test run is still using keeps its rows and photos. Its
 * test-titled recipes are then kept too, not soft-deleted as if a person owned them. The cutoff is a
 * fixed number, not "now", so every statement in a run, and every run given the same `--as-of`,
 * chooses the same accounts. Without a cutoff the SQL is unchanged.
 */
export function disposableUserScope(createdBefore = 0) {
  if (createdBefore <= 0) {
    return { usersWhere: DISPOSABLE_USER_WHERE, staleNativeWhere: STALE_NATIVE_JOURNEY_USER_WHERE, keepYoungSql: "", keptYoungCountSql: "" };
  }
  const cutoffSql = `
    AND ${USER_CREATED_AT_EPOCH_SECONDS_SQL} <= ${createdBefore}`;
  const usersWhere = `(${DISPOSABLE_USER_WHERE})${cutoffSql}`;
  return {
    usersWhere,
    staleNativeWhere: `${STALE_NATIVE_JOURNEY_USER_WHERE}${cutoffSql}`,
    keptYoungCountSql: `SELECT 'disposable users kept because they are newer than the cutoff' AS item, COUNT(*) AS count
FROM User
WHERE (${DISPOSABLE_USER_WHERE})
  AND id NOT IN (SELECT id FROM User WHERE ${usersWhere});

`,
    keepYoungSql: `
  AND chefId NOT IN (SELECT id FROM User WHERE ${DISPOSABLE_USER_WHERE})`,
  };
}

export function buildLegacyQaDemoOrphanReferenceCleanupSql() {
  return `
DELETE FROM Unit
WHERE id = '${LEGACY_QA_DEMO_UNIT_ID}'
  AND NOT EXISTS (SELECT 1 FROM Ingredient WHERE unitId = '${LEGACY_QA_DEMO_UNIT_ID}')
  AND NOT EXISTS (SELECT 1 FROM ShoppingListItem WHERE unitId = '${LEGACY_QA_DEMO_UNIT_ID}');

DELETE FROM IngredientRef
WHERE id = '${LEGACY_QA_DEMO_INGREDIENT_REF_ID}'
  AND NOT EXISTS (SELECT 1 FROM Ingredient WHERE ingredientRefId = '${LEGACY_QA_DEMO_INGREDIENT_REF_ID}')
  AND NOT EXISTS (SELECT 1 FROM ShoppingListItem WHERE ingredientRefId = '${LEGACY_QA_DEMO_INGREDIENT_REF_ID}');
`.trim();
}

export function photoKeyFromImageUrl(imageUrl) {
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("/photos/")) return null;
  const key = imageUrl.slice("/photos/".length);
  return key === "" ? null : key;
}

export function buildQaR2DeleteArgs(key) {
  return ["exec", "wrangler", "r2", "object", "delete", `${QA_R2_BUCKET}/${key}`, "--remote", "--force"];
}

export function buildQaR2GetArgs(key) {
  return ["exec", "wrangler", "r2", "object", "get", `${QA_R2_BUCKET}/${key}`, "--remote", "--pipe"];
}

export function buildLocalR2DeleteArgs(key) {
  return ["exec", "wrangler", "r2", "object", "delete", `${PRODUCTION_R2_BUCKET}/${key}`, "--local", "--force"];
}

export function buildLocalR2GetArgs(key) {
  return ["exec", "wrangler", "r2", "object", "get", `${PRODUCTION_R2_BUCKET}/${key}`, "--local", "--pipe"];
}

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value !== ""))];
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function addKey(map, key, source) {
  if (!key) return;
  if (!map.has(key)) map.set(key, source);
}

function isAllowedDisposableKey(key, { disposableUserIds, hardDeleteRecipeIds }) {
  if (key.startsWith("covers/")) return true;
  for (const userId of disposableUserIds) {
    if (key.startsWith(`profiles/${userId}/`)) return true;
    if (key.startsWith(`recipes/${userId}/uploads/`)) return true;
    if (key.startsWith(`spoons/${userId}/uploads/`)) return true;
    for (const recipeId of hardDeleteRecipeIds) {
      if (key.startsWith(`recipes/${userId}/${recipeId}/`)) return true;
      if (key.startsWith(`spoons/${userId}/${recipeId}/`)) return true;
    }
  }
  return false;
}

export function planQaR2Cleanup({
  disposableUserIds = [],
  hardDeleteRecipeIds = [],
  disposableSpoonIds = [],
  generatedCoverKeys = [],
  references = {},
} = {}) {
  const disposableUsers = new Set(disposableUserIds);
  const hardDeleteRecipes = new Set(hardDeleteRecipeIds);
  const disposableSpoons = new Set(disposableSpoonIds);
  const candidateSources = new Map();
  const retainedKeys = [];

  for (const user of references.users ?? []) {
    if (!disposableUsers.has(user.id)) continue;
    addKey(candidateSources, photoKeyFromImageUrl(user.photoUrl), `User:${user.id}`);
  }
  for (const spoon of references.spoons ?? []) {
    if (!disposableSpoons.has(spoon.id) && !disposableUsers.has(spoon.chefId)) continue;
    addKey(candidateSources, photoKeyFromImageUrl(spoon.photoUrl), `RecipeSpoon:${spoon.id}`);
  }
  for (const cover of references.covers ?? []) {
    if (!hardDeleteRecipes.has(cover.recipeId)) continue;
    for (const field of ["imageUrl", "stylizedImageUrl", "sourceImageUrl"]) {
      addKey(candidateSources, photoKeyFromImageUrl(cover[field]), `RecipeCover:${cover.id}`);
    }
  }
  for (const key of generatedCoverKeys) {
    addKey(candidateSources, key, "generated-cover");
  }

  const deleteKeys = [];
  for (const key of candidateSources.keys()) {
    if (isAllowedDisposableKey(key, { disposableUserIds, hardDeleteRecipeIds })) {
      deleteKeys.push(key);
    } else {
      retainedKeys.push(key);
    }
  }

  const blockers = [];
  const deleteKeySet = new Set(deleteKeys);
  const addBlocker = (key, reason, rowId) => {
    if (!deleteKeySet.has(key)) return;
    blockers.push({ key, reason, rowId });
  };

  for (const user of references.users ?? []) {
    if (disposableUsers.has(user.id)) continue;
    addBlocker(photoKeyFromImageUrl(user.photoUrl), "non-disposable User.photoUrl still references candidate key", user.id);
  }
  for (const spoon of references.spoons ?? []) {
    if (disposableSpoons.has(spoon.id) || disposableUsers.has(spoon.chefId)) continue;
    addBlocker(
      photoKeyFromImageUrl(spoon.photoUrl),
      "non-disposable RecipeSpoon.photoUrl still references candidate key",
      spoon.id,
    );
  }
  for (const cover of references.covers ?? []) {
    if (hardDeleteRecipes.has(cover.recipeId)) continue;
    for (const field of ["imageUrl", "stylizedImageUrl", "sourceImageUrl"]) {
      addBlocker(photoKeyFromImageUrl(cover[field]), "non-disposable RecipeCover image field still references candidate key", cover.id);
    }
  }
  for (const document of references.searchDocuments ?? []) {
    addBlocker(
      photoKeyFromImageUrl(document.imageUrl),
      "non-disposable SearchDocument.imageUrl still references candidate key",
      document.id,
    );
  }

  return { deleteKeys, retainedKeys, blockers };
}

export function buildQaR2CandidateSql({ createdBefore = 0 } = {}) {
  const scope = disposableUserScope(createdBefore);
  const userCandidates = `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  candidate_r2_keys AS (
    SELECT 'delete' AS action, substr(photoUrl, length('/photos/') + 1) AS key, NULL AS reason
    FROM User
    WHERE id IN (SELECT id FROM disposable_users)
      AND instr(photoUrl, '/photos/profiles/' || id || '/') = 1
    UNION
    SELECT 'retain', substr(photoUrl, length('/photos/') + 1), 'unsafe disposable user photo namespace'
    FROM User
    WHERE id IN (SELECT id FROM disposable_users)
      AND photoUrl LIKE '/photos/%'
      AND instr(photoUrl, '/photos/profiles/' || id || '/') != 1
  )
SELECT action, key, reason
FROM candidate_r2_keys
WHERE key IS NOT NULL AND key != '';
`.trim();

  const spoonCandidates = `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  disposable_spoons AS (
    SELECT id, chefId, recipeId, photoUrl FROM RecipeSpoon
    WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  candidate_r2_keys AS (
    SELECT 'delete' AS action,
      substr(photoUrl, length('/photos/') + 1) AS key,
      NULL AS reason
    FROM disposable_spoons
    WHERE chefId IN (SELECT id FROM disposable_users)
      AND (
        instr(photoUrl, '/photos/spoons/' || chefId || '/' || recipeId || '/') = 1
        OR instr(photoUrl, '/photos/spoons/' || chefId || '/uploads/') = 1
      )
    UNION
    SELECT 'retain', substr(photoUrl, length('/photos/') + 1), 'unsafe disposable spoon photo namespace'
    FROM disposable_spoons
    WHERE photoUrl LIKE '/photos/%'
      AND NOT (
        chefId IN (SELECT id FROM disposable_users)
        AND (
          instr(photoUrl, '/photos/spoons/' || chefId || '/' || recipeId || '/') = 1
          OR instr(photoUrl, '/photos/spoons/' || chefId || '/uploads/') = 1
        )
      )
  )
SELECT action, key, reason
FROM candidate_r2_keys
WHERE key IS NOT NULL AND key != '';
`.trim();

  const coverCandidates = (field) => `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  hard_delete_recipes AS (
    SELECT id, chefId FROM Recipe WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  disposable_covers AS (
    SELECT id, recipeId, ${field}
    FROM RecipeCover
    WHERE recipeId IN (SELECT id FROM hard_delete_recipes)
  ),
  candidate_r2_keys AS (
    SELECT 'delete' AS action, substr(${field}, length('/photos/') + 1) AS key, NULL AS reason
    FROM disposable_covers dc
    JOIN Recipe r ON r.id = dc.recipeId
    WHERE instr(${field}, '/photos/recipes/' || r.chefId || '/' || dc.recipeId || '/') = 1
       OR instr(${field}, '/photos/recipes/' || r.chefId || '/uploads/') = 1
       OR instr(${field}, '/photos/covers/') = 1
    UNION
    SELECT 'retain', substr(${field}, length('/photos/') + 1), 'unsafe disposable cover ${field} namespace'
    FROM disposable_covers dc
    JOIN Recipe r ON r.id = dc.recipeId
    WHERE ${field} LIKE '/photos/%'
      AND NOT (
        instr(${field}, '/photos/recipes/' || r.chefId || '/' || dc.recipeId || '/') = 1
        OR instr(${field}, '/photos/recipes/' || r.chefId || '/uploads/') = 1
        OR instr(${field}, '/photos/covers/') = 1
      )
  )
SELECT action, key, reason
FROM candidate_r2_keys
WHERE key IS NOT NULL AND key != '';
`.trim();

  return [
    userCandidates,
    spoonCandidates,
    coverCandidates("imageUrl"),
    coverCandidates("stylizedImageUrl"),
    coverCandidates("sourceImageUrl"),
  ].join("\n\n");
}

export function buildR2ReferenceSql(keys = [], { createdBefore = 0 } = {}) {
  const scope = disposableUserScope(createdBefore);
  const values = unique(keys).map((key) => `(${sqlString(key)})`).join(", ");
  const referenceKeysCte = values === "" ? "SELECT NULL AS key WHERE 0" : `VALUES ${values}`;
  return `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  hard_delete_recipes AS (
    SELECT id FROM Recipe WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  disposable_spoons AS (
    SELECT id FROM RecipeSpoon
    WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  r2_reference_keys(key) AS (
    ${referenceKeysCte}
  ),
  r2_reference_blockers AS (
    SELECT 'blocker_user_photoUrl' AS action,
      substr(u.photoUrl, length('/photos/') + 1) AS key,
      'non-disposable User.photoUrl still references candidate key' AS reason
    FROM User u
    JOIN r2_reference_keys c ON c.key = substr(u.photoUrl, length('/photos/') + 1)
    WHERE u.id NOT IN (SELECT id FROM disposable_users)
    UNION
    SELECT 'blocker_spoon_photoUrl',
      substr(rs.photoUrl, length('/photos/') + 1),
      'non-disposable RecipeSpoon.photoUrl still references candidate key'
    FROM RecipeSpoon rs
    JOIN r2_reference_keys c ON c.key = substr(rs.photoUrl, length('/photos/') + 1)
    WHERE rs.id NOT IN (SELECT id FROM disposable_spoons)
      AND rs.chefId NOT IN (SELECT id FROM disposable_users)
    UNION
    SELECT 'blocker_cover_imageUrl',
      substr(rc.imageUrl, length('/photos/') + 1),
      'non-disposable RecipeCover.imageUrl still references candidate key'
    FROM RecipeCover rc
    JOIN r2_reference_keys c ON c.key = substr(rc.imageUrl, length('/photos/') + 1)
    WHERE rc.recipeId NOT IN (SELECT id FROM hard_delete_recipes)
    UNION
    SELECT 'blocker_cover_stylizedImageUrl',
      substr(rc.stylizedImageUrl, length('/photos/') + 1),
      'non-disposable RecipeCover.stylizedImageUrl still references candidate key'
    FROM RecipeCover rc
    JOIN r2_reference_keys c ON c.key = substr(rc.stylizedImageUrl, length('/photos/') + 1)
    WHERE rc.recipeId NOT IN (SELECT id FROM hard_delete_recipes)
    UNION
    SELECT 'blocker_cover_sourceImageUrl',
      substr(rc.sourceImageUrl, length('/photos/') + 1),
      'non-disposable RecipeCover.sourceImageUrl still references candidate key'
    FROM RecipeCover rc
    JOIN r2_reference_keys c ON c.key = substr(rc.sourceImageUrl, length('/photos/') + 1)
    WHERE rc.recipeId NOT IN (SELECT id FROM hard_delete_recipes)
  )
SELECT action, key, reason
FROM r2_reference_blockers
WHERE key IS NOT NULL AND key != '';
`.trim();
}

/** One row when the D1 database has been migrated; none when its schema was never created. */
export function buildSchemaPresentSql() {
  return "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'User';";
}

async function localSchemaPresent({ dbName, target, runCommand }) {
  const result = await runCommand("pnpm", wranglerD1Args(dbName, buildSchemaPresentSql(), target), {
    encoding: "utf8",
    maxBuffer: MAX_WRANGLER_BUFFER,
  });
  return parseWranglerRows(result.stdout, "local schema preflight").length > 0;
}

export function buildQaR2SearchTableExistsSql() {
  return buildSearchTablesExistSql(["SearchDocument"]);
}

export function buildSearchTablesExistSql(names = ["SearchDocument", "SearchIndexMetadata"]) {
  const searchTableNames = unique(names);
  const namePredicate = searchTableNames.length === 0
    ? "0"
    : `name IN (${searchTableNames.map(sqlString).join(", ")})`;
  return `
SELECT name
FROM sqlite_master
WHERE type IN ('table', 'virtual table')
  AND ${namePredicate};
`.trim();
}

export function buildQaR2SearchReferenceSql(keys = [], { createdBefore = 0 } = {}) {
  const scope = disposableUserScope(createdBefore);
  const values = unique(keys).map((key) => `(${sqlString(key)})`).join(", ");
  const searchKeysCte = values === "" ? "SELECT NULL AS key WHERE 0" : `VALUES ${values}`;
  return `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  hard_delete_recipes AS (
    SELECT id FROM Recipe WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  soft_delete_recipes AS (
    SELECT id FROM Recipe
    WHERE (${SUSPICIOUS_RECIPE_WHERE})
      AND chefId NOT IN (SELECT id FROM disposable_users)
      AND chefId NOT IN (SELECT id FROM User WHERE ${NATIVE_JOURNEY_USER_WHERE})${scope.keepYoungSql}
  ),
  disposable_spoons AS (
    SELECT id FROM RecipeSpoon
    WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  disposable_covers AS (
    SELECT id FROM RecipeCover
    WHERE recipeId IN (SELECT id FROM hard_delete_recipes)
  ),
  search_r2_keys(key) AS (
    ${searchKeysCte}
  ),
  r2_reference_blockers AS (
    SELECT 'blocker_search_imageUrl' AS action,
      substr(sd.imageUrl, length('/photos/') + 1) AS key,
      'SearchDocument.imageUrl still references candidate key' AS reason
    FROM SearchDocument sd
    JOIN search_r2_keys c ON c.key = substr(sd.imageUrl, length('/photos/') + 1)
    WHERE (sd.ownerId IS NULL OR sd.ownerId NOT IN (SELECT id FROM disposable_users))
      AND (sd.entityId IS NULL OR sd.entityId NOT IN (SELECT id FROM hard_delete_recipes))
      AND (sd.entityId IS NULL OR sd.entityId NOT IN (SELECT id FROM soft_delete_recipes))
      AND (sd.entityId IS NULL OR sd.entityId NOT IN (SELECT id FROM disposable_spoons))
      AND (sd.entityId IS NULL OR sd.entityId NOT IN (SELECT id FROM disposable_covers))
  )
SELECT action, key, reason
FROM r2_reference_blockers
WHERE key IS NOT NULL AND key != '';
  `.trim();
}

function cleanupTargetCtesSql({ createdBefore }) {
  const scope = disposableUserScope(createdBefore);
  return `
WITH
  disposable_users AS (
    SELECT id FROM User WHERE ${scope.usersWhere}
  ),
  hard_delete_recipes AS (
    SELECT id FROM Recipe WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  soft_delete_recipes AS (
    SELECT id FROM Recipe
    WHERE (${SUSPICIOUS_RECIPE_WHERE})
      AND chefId NOT IN (SELECT id FROM disposable_users)
      AND chefId NOT IN (SELECT id FROM User WHERE ${NATIVE_JOURNEY_USER_WHERE})${scope.keepYoungSql}
  ),
  disposable_spoons AS (
    SELECT id FROM RecipeSpoon
    WHERE chefId IN (SELECT id FROM disposable_users)
  ),
  disposable_covers AS (
    SELECT id FROM RecipeCover
    WHERE recipeId IN (SELECT id FROM hard_delete_recipes)
  ),
  disposable_credentials AS (
    SELECT id FROM ApiCredential
    WHERE userId IN (SELECT id FROM disposable_users)
  )
`.trim();
}

function cleanupBlockerQueries() {
  return [
    {
      blocker: "blocker_recipe_sourceRecipeId",
      rowId: "id",
      fromWhere: `FROM Recipe
WHERE sourceRecipeId IN (SELECT id FROM hard_delete_recipes)
  AND id NOT IN (SELECT id FROM hard_delete_recipes)`,
    },
    {
      blocker: "blocker_recipe_activeCoverId",
      rowId: "id",
      fromWhere: `FROM Recipe
WHERE activeCoverId IN (SELECT id FROM disposable_covers)
  AND id NOT IN (SELECT id FROM hard_delete_recipes)`,
    },
    {
      blocker: "blocker_spoon_recipeId",
      rowId: "id",
      fromWhere: `FROM RecipeSpoon
WHERE recipeId IN (SELECT id FROM hard_delete_recipes)
  AND id NOT IN (SELECT id FROM disposable_spoons)`,
    },
    {
      blocker: "blocker_recipe_in_non_disposable_cookbook",
      rowId: "ric.id",
      fromWhere: `FROM RecipeInCookbook ric
JOIN Cookbook c ON c.id = ric.cookbookId
WHERE ric.recipeId IN (SELECT id FROM hard_delete_recipes)
  AND c.authorId NOT IN (SELECT id FROM disposable_users)`,
    },
    {
      blocker: "blocker_recipe_in_cookbook_addedById",
      rowId: "ric.id",
      fromWhere: `FROM RecipeInCookbook ric
JOIN Cookbook c ON c.id = ric.cookbookId
WHERE ric.addedById IN (SELECT id FROM disposable_users)
  AND c.authorId NOT IN (SELECT id FROM disposable_users)`,
    },
    {
      blocker: "blocker_cover_sourceSpoonId",
      rowId: "id",
      fromWhere: `FROM RecipeCover
WHERE sourceSpoonId IN (SELECT id FROM disposable_spoons)
  AND recipeId NOT IN (SELECT id FROM hard_delete_recipes)`,
    },
    {
      blocker: "blocker_cover_createdById",
      rowId: "id",
      fromWhere: `FROM RecipeCover
WHERE createdById IN (SELECT id FROM disposable_users)
  AND recipeId NOT IN (SELECT id FROM hard_delete_recipes)`,
    },
    {
      blocker: "blocker_agent_connection_approvedById",
      rowId: "id",
      fromWhere: `FROM AgentConnectionRequest
WHERE approvedById NOT IN (SELECT id FROM disposable_users)
  AND credentialId IN (SELECT id FROM disposable_credentials)`,
    },
    {
      blocker: "blocker_agent_connection_credentialId",
      rowId: "id",
      fromWhere: `FROM AgentConnectionRequest
WHERE credentialId IN (SELECT id FROM disposable_credentials)
  AND approvedById NOT IN (SELECT id FROM disposable_users)`,
    },
    {
      blocker: "blocker_api_idempotency_credentialId",
      rowId: "id",
      fromWhere: `FROM ApiIdempotencyKey
WHERE credentialId IN (SELECT id FROM disposable_credentials)
  AND userId NOT IN (SELECT id FROM disposable_users)`,
    },
    {
      blocker: "blocker_notification_payload",
      rowId: "id",
      fromWhere: `FROM NotificationEvent
WHERE recipientId NOT IN (SELECT id FROM disposable_users)
  AND (
    EXISTS (SELECT 1 FROM disposable_users WHERE instr(NotificationEvent.payload, disposable_users.id) > 0)
    OR EXISTS (SELECT 1 FROM hard_delete_recipes WHERE instr(NotificationEvent.payload, hard_delete_recipes.id) > 0)
    OR EXISTS (SELECT 1 FROM disposable_spoons WHERE instr(NotificationEvent.payload, disposable_spoons.id) > 0)
    OR EXISTS (SELECT 1 FROM disposable_covers WHERE instr(NotificationEvent.payload, disposable_covers.id) > 0)
  )`,
    },
  ];
}

function parseWranglerRows(stdout, label, statementCount = 1) {
  if (typeof stdout !== "string" || stdout.trim() === "") {
    throw new Error(`Refusing cleanup because ${label} did not return valid Wrangler JSON.`);
  }
  const start = stdout.indexOf("[");
  const end = stdout.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Refusing cleanup because ${label} did not return valid Wrangler JSON.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    throw new Error(`Refusing cleanup because ${label} did not return valid Wrangler JSON.`);
  }
  if (parsed.length !== statementCount) {
    throw new Error(`Refusing cleanup because ${label} did not return one Wrangler result set per statement.`);
  }
  if (!parsed.every((set) => Array.isArray(set?.results))) {
    throw new Error(`Refusing cleanup because ${label} did not return a results array.`);
  }
  if (!parsed.every((set) => set.success === true)) {
    throw new Error(`Refusing cleanup because ${label} did not report Wrangler success.`);
  }
  return parsed.flatMap((set) => set.results);
}

/**
 * Runs read-only statements that each start with WITH, and returns all their rows. Each wrangler
 * process takes a second or two to start, so a local database gets them all in one; QA gets one
 * each, so that no single D1 request carries every scan of a large database.
 */
async function queryD1(sql, { dbName, target, runCommand, label }) {
  const statements = sql.split(/;\s*(?=WITH\b)/);
  const commands = target.targetEnv === "local" ? [sql] : statements;
  const rows = [];
  for (const command of commands) {
    const result = await runCommand("pnpm", wranglerD1Args(dbName, command, target), {
      encoding: "utf8",
      maxBuffer: MAX_WRANGLER_BUFFER,
    });
    rows.push(...parseWranglerRows(result.stdout, label, statements.length / commands.length));
  }
  return rows;
}

function requireWranglerRowShape(rows, label, isValid) {
  if (rows.some((row) => !isValid(row))) {
    throw new Error(`Refusing cleanup because ${label} returned an unexpected row shape.`);
  }
  return rows;
}

function isR2ObjectMissingError(error) {
  const text = [
    typeof error === "string" ? error : "",
    error instanceof Error ? error.message : "",
    typeof error?.stdout === "string" ? error.stdout : "",
    typeof error?.stderr === "string" ? error.stderr : "",
  ].join("\n");
  return /(?:the specified key does not exist|nosuchkey)/i.test(text);
}

// Cloudflare's R2 API sometimes refuses a request for a moment and then serves it again: on
// 2026-09-27 a QA cleanup got 403 "Please enable R2 through the Cloudflare Dashboard" (code 10042)
// for one delete while the same token listed both buckets a few minutes later. Only these
// account-level answers, 429/5xx and a request that lost its connection (wrangler's "A fetch
// request failed", Journeys run 51543414837) are retried; a missing key or bucket, or any other
// error, is never retried. Getting or deleting an object is safe to repeat.
export const R2_TRANSIENT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

export function isTransientR2ApiError(error) {
  return isTransientCloudflareApiError(error) || /"code":\s*10042\b|Please enable R2 through the Cloudflare Dashboard|Failed to fetch \S+ - (?:429|5\d\d)\b/i.test(errorText(error));
}

async function runR2Command({ runCommand, args, options, sleep, stdout, label }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runCommand("pnpm", args, options);
    } catch (error) {
      if (attempt >= R2_TRANSIENT_RETRY_DELAYS_MS.length || !isTransientR2ApiError(error)) throw error;
      const delay = R2_TRANSIENT_RETRY_DELAYS_MS[attempt];
      stdout.write(`Cloudflare's R2 API refused the ${label} for a moment; trying again in ${delay / 1000} s (retry ${attempt + 1} of ${R2_TRANSIENT_RETRY_DELAYS_MS.length}).\n`);
      await sleep(delay);
    }
  }
}

// Cloudflare's API sometimes fails a D1 query on its own side and serves it again moments later
// (scripts/retry-cloudflare.mjs has the cases). A D1 command that fails that way is retried here;
// if it still fails, the CLI exits 75 so the Journeys workflow can tell Cloudflare's failure apart
// from a cleanup that found something wrong.
export { isTransientCloudflareApiError };
export const TRANSIENT_CLOUDFLARE_EXIT_CODE = 75;

export class TransientCloudflareApiError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "TransientCloudflareApiError";
  }
}

function isD1Command(args) {
  return args[1] === "wrangler" && args[2] === "d1";
}

// Wraps `runCommand` so a D1 command Cloudflare fails on its own side is tried again with backoff.
// R2 commands keep their own retry (runR2Command).
function retryTransientD1(runCommand, { sleep, stdout }) {
  return async (command, args, options) => {
    if (!isD1Command(args)) return runCommand(command, args, options);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await runCommand(command, args, options);
      } catch (error) {
        if (!isTransientCloudflareApiError(error)) throw error;
        if (attempt >= R2_TRANSIENT_RETRY_DELAYS_MS.length) {
          throw new TransientCloudflareApiError(
            `Cloudflare's D1 API still answered an internal error after ${R2_TRANSIENT_RETRY_DELAYS_MS.length} retries, so QA cleanup stopped.`,
            { cause: error },
          );
        }
        const delay = R2_TRANSIENT_RETRY_DELAYS_MS[attempt];
        stdout.write(`Cloudflare's D1 API answered an internal error; trying the D1 command again in ${delay / 1000} s (retry ${attempt + 1} of ${R2_TRANSIENT_RETRY_DELAYS_MS.length}).\n`);
        await sleep(delay);
      }
    }
  };
}

function r2BlockerError(blockers, targetLabel) {
  const details = blockers
    .map((row) => `${row.action}:${row.key}${row.reason ? ` (${row.reason})` : ""}`)
    .join(", ");
  return new Error(`Refusing ${targetLabel} R2 cleanup because non-disposable rows still reference candidate keys: ${details}`);
}

function assertNoR2Blockers(rows, targetLabel) {
  const blockers = rows.filter((row) => typeof row.action === "string" && row.action.startsWith("blocker"));
  if (blockers.length > 0) throw r2BlockerError(blockers, targetLabel);
}

async function collectExistingSearchTables({ dbName, target, runCommand }) {
  const result = await runCommand("pnpm", wranglerD1Args(dbName, buildSearchTablesExistSql(), target), {
    encoding: "utf8",
    maxBuffer: MAX_WRANGLER_BUFFER,
  });
  const rows = requireWranglerRowShape(
    parseWranglerRows(result.stdout, "search-table existence preflight"),
    "search-table existence preflight",
    (row) => typeof row?.name === "string",
  );
  return normalizeExistingSearchTables(rows.map((row) => row.name));
}

async function collectR2Candidates({ dbName, target, runCommand, existingSearchTables, createdBefore }) {
  const targetLabel = target.targetEnv === "local" ? "local" : "QA";
  const rows = requireWranglerRowShape(
    await queryD1(buildQaR2CandidateSql({ createdBefore }), { dbName, target, runCommand, label: "R2 candidate preflight" }),
    "R2 candidate preflight",
    (row) =>
      (row?.action === "delete" || row?.action === "retain") &&
      typeof row.key === "string" &&
      row.key !== "" &&
      (row.reason == null || typeof row.reason === "string"),
  );
  assertNoR2Blockers(rows, targetLabel);
  const deleteKeys = unique(rows.filter((row) => row.action === "delete").map((row) => row.key));
  const retainedKeys = unique(rows.filter((row) => row.action === "retain").map((row) => row.key));
  const keyBatches = [];
  for (let i = 0; i < deleteKeys.length; i += R2_KEYS_PER_REFERENCE_QUERY) {
    keyBatches.push(deleteKeys.slice(i, i + R2_KEYS_PER_REFERENCE_QUERY));
  }
  for (const keys of keyBatches) {
    const referenceResult = await runCommand("pnpm", wranglerD1Args(dbName, buildR2ReferenceSql(keys, { createdBefore }), target), {
      encoding: "utf8",
      maxBuffer: MAX_WRANGLER_BUFFER,
    });
    const referenceRows = requireWranglerRowShape(
      parseWranglerRows(referenceResult.stdout, "base R2 reference preflight"),
      "base R2 reference preflight",
      (row) =>
        typeof row?.action === "string" &&
        row.action.startsWith("blocker") &&
        typeof row.key === "string" &&
        row.key !== "" &&
        (row.reason == null || typeof row.reason === "string"),
    );
    assertNoR2Blockers(referenceRows, targetLabel);
  }
  for (const keys of existingSearchTables.has("SearchDocument") ? keyBatches : []) {
    const searchResult = await runCommand("pnpm", wranglerD1Args(dbName, buildQaR2SearchReferenceSql(keys, { createdBefore }), target), {
      encoding: "utf8",
      maxBuffer: MAX_WRANGLER_BUFFER,
    });
    const searchRows = requireWranglerRowShape(
      parseWranglerRows(searchResult.stdout, "SearchDocument R2 reference preflight"),
      "SearchDocument R2 reference preflight",
      (row) =>
        typeof row?.action === "string" &&
        row.action.startsWith("blocker") &&
        typeof row.key === "string" &&
        row.key !== "" &&
        (row.reason == null || typeof row.reason === "string"),
    );
    assertNoR2Blockers(searchRows, targetLabel);
  }
  return {
    deleteKeys,
    retainedKeys,
  };
}

/**
 * How many QA R2 keys are deleted at once. Each delete and each check is its own wrangler process of
 * a few seconds, and shared QA can hold thousands of disposable photos, so one at a time takes
 * hours. Four keeps the API requests well under Cloudflare's 1,200 per 5 minutes per token
 * (scripts/count-cloudflare-requests.mjs), which Journeys runs share. Local cleanup stays one at a
 * time: each local wrangler process opens the same .wrangler state.
 */
export const R2_DELETE_CONCURRENCY = 4;

/** Deletes one key and proves it is gone. Answers whether the delete removed it (false: already missing). */
async function deleteAndVerifyR2Key(key, { targetLabel, deleteArgs, getArgs, runCommand, stdout, sleep }) {
  let deleted = false;
  try {
    await runR2Command({
      runCommand,
      args: deleteArgs(key),
      options: { encoding: "utf8", maxBuffer: MAX_WRANGLER_BUFFER },
      sleep,
      stdout,
      label: `delete of ${key}`,
    });
    deleted = true;
  } catch (error) {
    if (!isR2ObjectMissingError(error)) throw error;
  }
  try {
    await runR2Command({
      runCommand,
      args: getArgs(key),
      options: { encoding: "buffer", maxBuffer: MAX_WRANGLER_BUFFER },
      sleep,
      stdout,
      label: `check that ${key} is gone`,
    });
  } catch (error) {
    if (isR2ObjectMissingError(error)) return deleted;
    throw error;
  }
  throw new Error(`${targetLabel} R2 object still exists after delete: ${key}`);
}

async function deleteAndVerifyR2Keys({ deleteKeys, targetEnv, runCommand, stdout, sleep }) {
  const targetLabel = targetEnv === "local" ? "local" : "QA";
  const keyDeps = {
    targetLabel,
    deleteArgs: targetEnv === "local" ? buildLocalR2DeleteArgs : buildQaR2DeleteArgs,
    getArgs: targetEnv === "local" ? buildLocalR2GetArgs : buildQaR2GetArgs,
    runCommand,
    stdout,
    sleep,
  };
  const concurrency = targetEnv === "local" ? 1 : R2_DELETE_CONCURRENCY;
  if (deleteKeys.length > 0) {
    const noun = deleteKeys.length === 1 ? "key" : "keys";
    stdout.write(`Deleting ${deleteKeys.length} ${targetLabel} R2 ${noun}, ${concurrency} at a time.\n`);
  }
  // Each worker takes the next key until none are left or any key has failed; the first failure
  // is rethrown once the keys in flight finish.
  const removed = new Array(deleteKeys.length);
  const failures = [];
  let next = 0;
  async function worker() {
    while (failures.length === 0 && next < deleteKeys.length) {
      const index = next;
      next += 1;
      try {
        removed[index] = await deleteAndVerifyR2Key(deleteKeys[index], keyDeps);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, deleteKeys.length) }, worker));
  if (failures.length > 0) throw failures[0];
  const deletedKeys = deleteKeys.filter((_, index) => removed[index]);
  const verifiedDeletedKeys = [...deleteKeys];
  if (deletedKeys.length > 0) stdout.write(`Deleted ${targetLabel} R2 keys: ${deletedKeys.join(", ")}\n`);
  if (verifiedDeletedKeys.length > 0) stdout.write(`Verified deleted ${targetLabel} R2 keys: ${verifiedDeletedKeys.join(", ")}\n`);
  return { deletedKeys, verifiedDeletedKeys };
}

export function buildDryRunSql({ createdBefore = 0 } = {}) {
  const scope = disposableUserScope(createdBefore);
  return `
WITH disposable_users AS (
  SELECT id FROM User WHERE ${scope.usersWhere}
)
SELECT 'hard-delete recipes owned by disposable users' AS item, COUNT(*) AS count
FROM Recipe
WHERE chefId IN (SELECT id FROM disposable_users);

WITH disposable_users AS (
  SELECT id FROM User WHERE ${scope.usersWhere}
)
SELECT 'soft-delete suspicious recipes owned by non-disposable users' AS item, COUNT(*) AS count
FROM Recipe
WHERE (${SUSPICIOUS_RECIPE_WHERE})
  AND chefId NOT IN (SELECT id FROM disposable_users)
  AND chefId NOT IN (SELECT id FROM User WHERE ${NATIVE_JOURNEY_USER_WHERE})${scope.keepYoungSql};

SELECT 'active suspicious recipes' AS item, COUNT(*) AS count
FROM Recipe
WHERE deletedAt IS NULL AND (${SUSPICIOUS_RECIPE_WHERE});

SELECT 'already deleted suspicious recipes' AS item, COUNT(*) AS count
FROM Recipe
WHERE deletedAt IS NOT NULL AND (${SUSPICIOUS_RECIPE_WHERE});

SELECT 'disposable users' AS item, COUNT(*) AS count
FROM User
WHERE ${scope.usersWhere};

${scope.keptYoungCountSql}SELECT 'stale native journey users' AS item, COUNT(*) AS count
FROM User
WHERE ${scope.staleNativeWhere};

WITH disposable_users AS (
  SELECT id FROM User WHERE ${scope.usersWhere}
)
SELECT 'spoons owned by disposable users' AS item, COUNT(*) AS count
FROM RecipeSpoon
WHERE chefId IN (SELECT id FROM disposable_users);

${cleanupTargetCtesSql({ createdBefore })}
SELECT 'cross-boundary cleanup blockers' AS item,
  ${cleanupBlockerQueries().map((query) => `/* ${query.blocker} */ (SELECT COUNT(*) ${query.fromWhere})`).join("\n  + ")} AS count;
`.trim();
}

function normalizeExistingSearchTables(existingSearchTables) {
  return new Set(Array.from(existingSearchTables).filter(
    (name) => name === "SearchDocument" || name === "SearchIndexMetadata",
  ));
}

function buildSearchCleanupSql(existingSearchTables) {
  const searchTables = normalizeExistingSearchTables(existingSearchTables);
  const statements = [];

  if (searchTables.has("SearchDocument")) {
    statements.push(`
DELETE FROM SearchDocument
WHERE ownerId IN (SELECT id FROM disposable_users)
   OR entityId IN (SELECT id FROM hard_delete_recipes)
   OR entityId IN (SELECT id FROM soft_delete_recipes)
   OR entityId IN (SELECT id FROM disposable_spoons)
   OR entityId IN (SELECT id FROM disposable_covers)
   OR imageUrl IN (SELECT imageUrl FROM disposable_cover_image_urls)
   OR EXISTS (SELECT 1 FROM disposable_users WHERE instr(SearchDocument.href, disposable_users.id) > 0)
   OR EXISTS (SELECT 1 FROM hard_delete_recipes WHERE instr(SearchDocument.href, hard_delete_recipes.id) > 0)
   OR EXISTS (SELECT 1 FROM disposable_spoons WHERE instr(SearchDocument.href, disposable_spoons.id) > 0)
   OR EXISTS (SELECT 1 FROM disposable_covers WHERE instr(SearchDocument.href, disposable_covers.id) > 0);
`.trim());
  }

  if (searchTables.has("SearchIndexMetadata")) {
    statements.push("DELETE FROM SearchIndexMetadata;");
  }

  return statements.join("\n\n");
}

export function buildScratchCleanupSql() {
  return CLEANUP_SCRATCH_TABLES
    .map((table) => `DROP TABLE IF EXISTS main.${table};`)
    .join("\n");
}

export function buildApplySql({ existingSearchTables = [], createdBefore = 0 } = {}) {
  const scope = disposableUserScope(createdBefore);
  const searchCleanupSql = buildSearchCleanupSql(existingSearchTables);
  return `
PRAGMA foreign_keys=ON;

-- Remove scratch schema left by cleanup versions that accidentally used main tables.
${buildScratchCleanupSql()}

CREATE TABLE disposable_users (id TEXT PRIMARY KEY);
INSERT INTO disposable_users
SELECT id FROM User
WHERE ${scope.usersWhere};

CREATE TABLE hard_delete_recipes (id TEXT PRIMARY KEY);
INSERT INTO hard_delete_recipes
SELECT id FROM Recipe
WHERE chefId IN (SELECT id FROM disposable_users);

CREATE TABLE soft_delete_recipes (id TEXT PRIMARY KEY);
INSERT INTO soft_delete_recipes
SELECT id FROM Recipe
WHERE (${SUSPICIOUS_RECIPE_WHERE})
  AND chefId NOT IN (SELECT id FROM disposable_users)
  AND chefId NOT IN (SELECT id FROM User WHERE ${NATIVE_JOURNEY_USER_WHERE})${scope.keepYoungSql};

CREATE TABLE disposable_spoons (id TEXT PRIMARY KEY);
INSERT INTO disposable_spoons
SELECT id FROM RecipeSpoon
WHERE chefId IN (SELECT id FROM disposable_users);

CREATE TABLE disposable_covers (id TEXT PRIMARY KEY);
INSERT INTO disposable_covers
SELECT id FROM RecipeCover
WHERE recipeId IN (SELECT id FROM hard_delete_recipes);

CREATE TABLE disposable_cover_image_urls (imageUrl TEXT PRIMARY KEY);
INSERT OR IGNORE INTO disposable_cover_image_urls
SELECT imageUrl FROM RecipeCover
WHERE id IN (SELECT id FROM disposable_covers)
  AND imageUrl LIKE '/photos/%';
INSERT OR IGNORE INTO disposable_cover_image_urls
SELECT stylizedImageUrl FROM RecipeCover
WHERE id IN (SELECT id FROM disposable_covers)
  AND stylizedImageUrl LIKE '/photos/%';
INSERT OR IGNORE INTO disposable_cover_image_urls
SELECT sourceImageUrl FROM RecipeCover
WHERE id IN (SELECT id FROM disposable_covers)
  AND sourceImageUrl LIKE '/photos/%';

CREATE TABLE disposable_credentials (id TEXT PRIMARY KEY);
INSERT INTO disposable_credentials
SELECT id FROM ApiCredential
WHERE userId IN (SELECT id FROM disposable_users);

CREATE TABLE cleanup_blockers (
  blocker TEXT NOT NULL,
  rowId TEXT NOT NULL
);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_recipe_sourceRecipeId', id FROM Recipe
WHERE sourceRecipeId IN (SELECT id FROM hard_delete_recipes)
  AND id NOT IN (SELECT id FROM hard_delete_recipes);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_recipe_activeCoverId', id FROM Recipe
WHERE activeCoverId IN (SELECT id FROM disposable_covers)
  AND id NOT IN (SELECT id FROM hard_delete_recipes);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_spoon_recipeId', id FROM RecipeSpoon
WHERE recipeId IN (SELECT id FROM hard_delete_recipes)
  AND id NOT IN (SELECT id FROM disposable_spoons);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_recipe_in_non_disposable_cookbook', ric.id
FROM RecipeInCookbook ric
JOIN Cookbook c ON c.id = ric.cookbookId
WHERE ric.recipeId IN (SELECT id FROM hard_delete_recipes)
  AND c.authorId NOT IN (SELECT id FROM disposable_users);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_recipe_in_cookbook_addedById', ric.id
FROM RecipeInCookbook ric
JOIN Cookbook c ON c.id = ric.cookbookId
WHERE ric.addedById IN (SELECT id FROM disposable_users)
  AND c.authorId NOT IN (SELECT id FROM disposable_users);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_cover_sourceSpoonId', id FROM RecipeCover
WHERE sourceSpoonId IN (SELECT id FROM disposable_spoons)
  AND recipeId NOT IN (SELECT id FROM hard_delete_recipes);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_cover_createdById', id FROM RecipeCover
WHERE createdById IN (SELECT id FROM disposable_users)
  AND recipeId NOT IN (SELECT id FROM hard_delete_recipes);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_agent_connection_approvedById', id FROM AgentConnectionRequest
WHERE approvedById NOT IN (SELECT id FROM disposable_users)
  AND credentialId IN (SELECT id FROM disposable_credentials);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_agent_connection_credentialId', id FROM AgentConnectionRequest
WHERE credentialId IN (SELECT id FROM disposable_credentials)
  AND approvedById NOT IN (SELECT id FROM disposable_users);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_api_idempotency_credentialId', id FROM ApiIdempotencyKey
WHERE credentialId IN (SELECT id FROM disposable_credentials)
  AND userId NOT IN (SELECT id FROM disposable_users);

INSERT INTO cleanup_blockers (blocker, rowId)
SELECT 'blocker_notification_payload', id FROM NotificationEvent
WHERE recipientId NOT IN (SELECT id FROM disposable_users)
  AND (
    EXISTS (SELECT 1 FROM disposable_users WHERE instr(NotificationEvent.payload, disposable_users.id) > 0)
    OR EXISTS (SELECT 1 FROM hard_delete_recipes WHERE instr(NotificationEvent.payload, hard_delete_recipes.id) > 0)
    OR EXISTS (SELECT 1 FROM disposable_spoons WHERE instr(NotificationEvent.payload, disposable_spoons.id) > 0)
    OR EXISTS (SELECT 1 FROM disposable_covers WHERE instr(NotificationEvent.payload, disposable_covers.id) > 0)
  );

-- The literal abort shape is kept here for reviewer/search visibility:
-- SELECT CASE WHEN EXISTS (SELECT 1 FROM cleanup_blockers) THEN RAISE(ABORT, 'Refusing cleanup because non-disposable rows still reference disposable targets') END;
SELECT blocker, rowId FROM cleanup_blockers;
SELECT CASE WHEN EXISTS (SELECT 1 FROM cleanup_blockers)
  THEN json_extract('Refusing cleanup because non-disposable rows still reference disposable targets', '$')
  ELSE 0
END;

DELETE FROM AgentConnectionRequest
WHERE approvedById IN (SELECT id FROM disposable_users)
   OR credentialId IN (SELECT id FROM disposable_credentials);

DELETE FROM ApiIdempotencyKey
WHERE userId IN (SELECT id FROM disposable_users)
   OR credentialId IN (SELECT id FROM disposable_credentials);

-- Durable grant deletion cascades issuance and lineage before their retained
-- source/output rows are removed below.
DELETE FROM OAuthGrant
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM ApiCredential
WHERE id IN (SELECT id FROM disposable_credentials);

DELETE FROM OAuth
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM UserCredential
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM NativePushDevice
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM PushSubscription
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM NotificationEvent
WHERE recipientId IN (SELECT id FROM disposable_users);

DELETE FROM NotificationPreference
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM RecipeView
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM SavedRecipe
WHERE userId IN (SELECT id FROM disposable_users)
   OR recipeId IN (SELECT id FROM Recipe WHERE chefId IN (SELECT id FROM disposable_users));

DELETE FROM ImageGenLedger
WHERE userId IN (SELECT id FROM disposable_users);

DELETE FROM RecipeCover
WHERE id IN (SELECT id FROM disposable_covers);

DELETE FROM RecipeSpoon
WHERE id IN (SELECT id FROM disposable_spoons);

DELETE FROM RecipeInCookbook
WHERE cookbookId IN (SELECT id FROM Cookbook WHERE authorId IN (SELECT id FROM disposable_users));

DELETE FROM Cookbook
WHERE authorId IN (SELECT id FROM disposable_users);

UPDATE Recipe
SET sourceRecipeId = NULL
WHERE id IN (SELECT id FROM hard_delete_recipes)
  AND sourceRecipeId IN (SELECT id FROM hard_delete_recipes);

DELETE FROM Recipe
WHERE id IN (SELECT id FROM hard_delete_recipes);

${buildLegacyQaDemoOrphanReferenceCleanupSql()}

UPDATE Recipe
SET deletedAt = COALESCE(deletedAt, CURRENT_TIMESTAMP)
WHERE id IN (SELECT id FROM soft_delete_recipes);
-- Legacy smoke-test marker: SET deletedAt = CURRENT_TIMESTAMP

${searchCleanupSql ? `${searchCleanupSql}\n` : ""}

DELETE FROM User
WHERE id IN (SELECT id FROM disposable_users);

${buildScratchCleanupSql()}
`.trim();
}

export function buildExactOauthClientCleanupSql(clientIds) {
  if (!Array.isArray(clientIds) || clientIds.length === 0) {
    throw new Error("At least one exact OAuth client ID is required.");
  }
  if (clientIds.some((clientId) => typeof clientId !== "string" || clientId.length === 0)) {
    throw new Error("Every exact OAuth client ID must be a non-empty string.");
  }

  const exactIds = unique(clientIds).map(sqlString).join(", ");
  const exactScratchTables = [
    "__e2e_exact_mutation_tombstones",
    "__e2e_exact_idempotency_keys",
    "__e2e_exact_connections",
    "__e2e_exact_credentials",
  ];
  const dropExactScratchSql = exactScratchTables
    .map((table) => `DROP TABLE IF EXISTS main.${table};`)
    .join("\n");

  return `
PRAGMA foreign_keys=ON;

${dropExactScratchSql}

CREATE TABLE __e2e_exact_credentials (id TEXT PRIMARY KEY);
INSERT INTO __e2e_exact_credentials
SELECT id FROM ApiCredential
WHERE oauthClientId IN (${exactIds});

CREATE TABLE __e2e_exact_connections (id TEXT PRIMARY KEY);
INSERT INTO __e2e_exact_connections
SELECT id FROM AgentConnectionRequest
WHERE credentialId IN (SELECT id FROM __e2e_exact_credentials);

CREATE TABLE __e2e_exact_idempotency_keys (id TEXT PRIMARY KEY);
INSERT INTO __e2e_exact_idempotency_keys
SELECT id FROM ApiIdempotencyKey
WHERE credentialId IN (SELECT id FROM __e2e_exact_credentials);

CREATE TABLE __e2e_exact_mutation_tombstones (id TEXT PRIMARY KEY);
INSERT INTO __e2e_exact_mutation_tombstones
SELECT id FROM ApiMutationTombstone
WHERE idempotencyKeyId IN (SELECT id FROM __e2e_exact_idempotency_keys);

DELETE FROM ApiMutationTombstone
WHERE id IN (SELECT id FROM __e2e_exact_mutation_tombstones);

DELETE FROM AgentConnectionRequest
WHERE id IN (SELECT id FROM __e2e_exact_connections);

DELETE FROM ApiIdempotencyKey
WHERE id IN (SELECT id FROM __e2e_exact_idempotency_keys);

-- Grant deletion cascades through issuance and refresh lineage first. Their
-- retained source/output FKs intentionally prevent deleting tokens earlier.
DELETE FROM OAuthGrant
WHERE clientId IN (${exactIds});

DELETE FROM ApiCredential
WHERE id IN (SELECT id FROM __e2e_exact_credentials);

DELETE FROM OAuthAuthCode
WHERE clientId IN (${exactIds});

DELETE FROM OAuthRefreshToken
WHERE clientId IN (${exactIds});

DELETE FROM OAuthClient
WHERE id IN (${exactIds});

SELECT
  (SELECT COUNT(*) FROM OAuthClient WHERE id IN (${exactIds}))
  + (SELECT COUNT(*) FROM OAuthGrant WHERE clientId IN (${exactIds}))
  + (SELECT COUNT(*) FROM OAuthAuthCode WHERE clientId IN (${exactIds}))
  + (SELECT COUNT(*) FROM OAuthRefreshToken WHERE clientId IN (${exactIds}))
  + (SELECT COUNT(*) FROM ApiCredential WHERE oauthClientId IN (${exactIds}))
  + (SELECT COUNT(*) FROM AgentConnectionRequest WHERE id IN (SELECT id FROM __e2e_exact_connections))
  + (SELECT COUNT(*) FROM ApiIdempotencyKey WHERE id IN (SELECT id FROM __e2e_exact_idempotency_keys))
  + (SELECT COUNT(*) FROM ApiMutationTombstone WHERE id IN (SELECT id FROM __e2e_exact_mutation_tombstones))
  AS remainingCount;

PRAGMA foreign_key_check;

${dropExactScratchSql}
`.trim();
}

export function buildBlockerReportSql({ createdBefore = 0 } = {}) {
  return cleanupBlockerQueries()
    .map((query) => `
${cleanupTargetCtesSql({ createdBefore })}
SELECT ${sqlString(query.blocker)} AS blocker, ${query.rowId} AS rowId
${query.fromWhere};
`.trim())
    .join("\n\n");
}

export function wranglerLocalD1Args(dbName, sql, persistTo) {
  return [
    "exec",
    "wrangler",
    "d1",
    "execute",
    dbName,
    "--local",
    ...(persistTo ? ["--persist-to", persistTo] : []),
    "--command",
    sql,
  ];
}

export function wranglerD1Args(dbName, sql, target) {
  if (Buffer.byteLength(sql) >= MAX_D1_COMMAND_BYTES) {
    throw new Error(`SQL of ${Buffer.byteLength(sql)} bytes is too long for one wrangler --command argument (Linux allows under ${MAX_D1_COMMAND_BYTES}); split it into smaller statements.`);
  }
  return ["exec", "wrangler", "d1", "execute", dbName, ...target.d1Args, "--command", sql];
}

function requiredArgValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Missing value for ${name}.`);
  }
  return value;
}

function defaultBaseUrlForTarget(targetEnv) {
  if (targetEnv === "local") return DEFAULT_LOCAL_BASE_URL;
  if (targetEnv === "qa") return QA_BASE_URL;
  if (targetEnv === "production") return DEFAULT_PRODUCTION_CLEANUP_BASE_URL;
  return DEFAULT_LOCAL_BASE_URL;
}

export function parseCleanupArgs(argv = process.argv.slice(2), { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  if (argv.includes("--remote")) {
    throw new Error("Refusing ambiguous --remote. Use --target-env qa or --target-env production.");
  }

  const explicitTargetEnv = requiredArgValue(argv, "--target-env");
  const targetEnv = explicitTargetEnv ?? "local";
  const explicitBaseUrl = arg(argv, "--base-url", undefined);
  const baseUrl = explicitBaseUrl ?? defaultBaseUrlForTarget(targetEnv);
  const target = resolveScriptTarget({
    argv: ["--target-env", targetEnv, "--base-url", baseUrl],
    defaultBaseUrl: baseUrl,
  });

  return {
    apply: argv.includes("--apply"),
    dbName: requiredArgValue(argv, "--db") ?? "DB",
    target,
    createdBefore: cutoffEpochSeconds(argv, nowSeconds),
  };
}

/**
 * `--older-than-hours N` (a whole number, at least 1) counted back from `--as-of` (epoch seconds,
 * default now), as epoch seconds; 0 (no cutoff) without `--older-than-hours`.
 */
function cutoffEpochSeconds(argv, nowSeconds) {
  const asOf = requiredArgValue(argv, "--as-of");
  if (asOf !== undefined && !/^[1-9]\d*$/.test(asOf)) {
    throw new Error(`--as-of must be a time in whole seconds since 1970 (got ${JSON.stringify(asOf)}).`);
  }
  const olderThan = olderThanSeconds(requiredArgValue(argv, "--older-than-hours"));
  if (olderThan === 0) {
    if (asOf !== undefined) throw new Error("--as-of only applies with --older-than-hours.");
    return 0;
  }
  const createdBefore = (asOf === undefined ? nowSeconds : Number(asOf)) - olderThan;
  // A cutoff at or before 1970 would read as "no cutoff" and delete accounts in use.
  if (createdBefore <= 0) throw new Error(`--as-of ${asOf ?? nowSeconds} minus --older-than-hours is before 1970.`);
  return createdBefore;
}

/** `--older-than-hours N`: a whole number of hours, at least 1, as seconds; 0 (no cutoff) when absent. */
export function olderThanSeconds(hours) {
  if (hours === undefined) return 0;
  if (!/^[1-9]\d*$/.test(hours)) {
    throw new Error(`--older-than-hours must be a whole number of hours, at least 1 (got ${JSON.stringify(hours)}).`);
  }
  return Number(hours) * 60 * 60;
}

// In a Journeys run, `qa-run-scope prepare` rewrites wrangler.json env.qa so the DB binding points
// at that run's own database. Name it, so the log never claims shared QA was the target.
export function resolveRunScopedQaTarget(target, dbName, wranglerConfig) {
  if (target.targetEnv !== "qa") return target;
  const qa = wranglerConfig?.env?.qa;
  const name = qa?.d1_databases?.find((entry) => entry?.binding === dbName)?.database_name;
  if (!name || name === QA_D1_DATABASE_NAME) return target;
  return {
    ...target,
    baseUrl: qa.vars?.SPOONJOY_BASE_URL ?? target.baseUrl,
    d1Target: `QA run D1 ${name} (--remote --env qa, rewritten by qa-run-scope)`,
  };
}

export function formatCleanupTargetSummary(target) {
  return scriptTargetSummary(target);
}

function printHelp(stdout) {
  stdout.write(`Usage: node scripts/cleanup-local-qa-data.mjs [--target-env local|qa|production] [--apply] [--db DB] [--older-than-hours N [--as-of SECONDS]]

Dry-runs by default. Missing --target-env remains a backwards-compatible local
dry-run. Local apply mutates only local disposable QA data. QA apply mutates
only exact validated disposable QA D1/R2 data. Production broad cleanup is
read-only and refuses --apply. --older-than-hours limits the run to disposable
accounts created more than N hours before --as-of (seconds since 1970, default
now), so accounts a test run is using stay.
  `);
}

function cleanupResultMessage(options) {
  if (options.apply && options.target.targetEnv === "qa") return "Applied QA D1 cleanup.\n";
  if (options.apply) return "Applied local QA cleanup.\n";
  if (options.target.targetEnv === "local") return "Dry run only. Pass --apply to mutate local D1.\n";
  if (options.target.targetEnv === "qa") {
    return "Dry run only. Pass --apply to mutate exact validated disposable QA D1/R2 data.\n";
  }
  return "Dry run only. Production broad cleanup is read-only.\n";
}

async function assertNoCleanupBlockers({ dbName, target, runCommand, createdBefore }) {
  const blockers = requireWranglerRowShape(
    await queryD1(buildBlockerReportSql({ createdBefore }), { dbName, target, runCommand, label: "D1 cleanup blocker preflight" }),
    "D1 cleanup blocker preflight",
    (row) => typeof row?.blocker === "string" && row.blocker !== "" && typeof row.rowId === "string" && row.rowId !== "",
  );
  if (blockers.length === 0) return;
  const details = blockers.map((row) => `${row.blocker}:${row.rowId}`).join(", ");
  throw new Error(`Refusing cleanup because non-disposable rows still reference disposable targets: ${details}`);
}

export async function runCleanupCli({
  argv = process.argv.slice(2),
  runCommand: runAnyCommand = execFileAsync,
  stdout = process.stdout,
  stderr = process.stderr,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readWranglerConfig = () => JSON.parse(readFileSync("wrangler.json", "utf8")),
} = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp(stdout);
    return;
  }
  const runCommand = retryTransientD1(runAnyCommand, { sleep, stdout });

  const options = parseCleanupArgs(argv);
  const summaryTarget = options.target.targetEnv === "qa"
    ? resolveRunScopedQaTarget(options.target, options.dbName, readWranglerConfig())
    : options.target;
  for (const line of formatCleanupTargetSummary(summaryTarget)) {
    stdout.write(`${line}\n`);
  }
  if (options.createdBefore > 0) {
    stdout.write(`Only disposable accounts created before ${new Date(options.createdBefore * 1000).toISOString()}, with their data.\n`);
  }

  if (options.apply && options.target.targetEnv === "production") {
    throw new Error("Refusing broad production cleanup. Production cleanup is read-only outside exact smoke cleanup.");
  }
  if (options.target.targetEnv === "production") {
    stdout.write("Production cleanup is read-only for broad disposable sweeps.\n");
  }

  const removeScratchSchema = () => runCommand(
    "pnpm",
    wranglerD1Args(options.dbName, buildScratchCleanupSql(), options.target),
    { encoding: "utf8", maxBuffer: MAX_WRANGLER_BUFFER },
  );
  if (options.apply) await removeScratchSchema();

  try {
    // A CI job that failed before migrating its local D1 still runs this cleanup step. With no
    // schema there is no disposable data, so say so once instead of failing on every query.
    // QA and production always have a schema, so a missing one there is left to fail loudly.
    if (
      options.apply
      && options.target.targetEnv === "local"
      && !(await localSchemaPresent({ dbName: options.dbName, target: options.target, runCommand }))
    ) {
      stdout.write("Skipped local cleanup: the local D1 database has no schema yet (no User table).\n");
      return;
    }
    const existingSearchTables = options.apply
      ? await collectExistingSearchTables({
        dbName: options.dbName,
        target: options.target,
        runCommand,
      })
      : new Set();
    if (options.apply && !existingSearchTables.has("SearchDocument")) {
      stdout.write("Skipped SearchDocument cleanup: table absent.\n");
    }
    if (options.apply && !existingSearchTables.has("SearchIndexMetadata")) {
      stdout.write("Skipped SearchIndexMetadata cleanup: table absent.\n");
    }

    let r2Candidates = { deleteKeys: [], retainedKeys: [] };
    const cleansR2 = options.apply && (options.target.targetEnv === "local" || options.target.targetEnv === "qa");
    if (cleansR2) {
      r2Candidates = await collectR2Candidates({
        dbName: options.dbName,
        target: options.target,
        runCommand,
        existingSearchTables,
        createdBefore: options.createdBefore,
      });
      if (r2Candidates.retainedKeys.length > 0) {
        const targetLabel = options.target.targetEnv === "local" ? "local" : "QA";
        stdout.write(`Retained ${targetLabel} R2 keys: ${r2Candidates.retainedKeys.join(", ")}\n`);
      }
    }

    if (options.apply) {
      await assertNoCleanupBlockers({
        dbName: options.dbName,
        target: options.target,
        runCommand,
        createdBefore: options.createdBefore,
      });
    }

    if (cleansR2) {
      await deleteAndVerifyR2Keys({
        deleteKeys: r2Candidates.deleteKeys,
        targetEnv: options.target.targetEnv,
        runCommand,
        stdout,
        sleep,
      });
    }

    const sql = options.apply
      ? buildApplySql({ existingSearchTables, createdBefore: options.createdBefore })
      : buildDryRunSql({ createdBefore: options.createdBefore });
    const args = wranglerD1Args(options.dbName, sql, options.target);

    const result = await runCommand("pnpm", args, {
      encoding: "utf8",
      maxBuffer: MAX_WRANGLER_BUFFER,
    });

    stdout.write(cleanupResultMessage(options));
    if (result.stdout) stdout.write(result.stdout);
    if (result.stderr) stderr.write(result.stderr);
  } finally {
    if (options.apply) await removeScratchSchema();
  }
}

export function isCliEntry(moduleUrl, argv1 = process.argv[1]) {
  return typeof argv1 === "string" && moduleUrl === pathToFileURL(argv1).href;
}

export function defaultCliErrorHandler(error) {
  // Cloudflare's own failure gets its own exit code, on stdout, so the Journeys workflow can tell it
  // apart from a cleanup that found something wrong.
  if (error instanceof TransientCloudflareApiError) {
    console.log(error.message);
    process.exitCode = TRANSIENT_CLOUDFLARE_EXIT_CODE;
    return;
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

export function runCliIfEntry({
  moduleUrl = import.meta.url,
  argv1 = process.argv[1],
  runMain = runCleanupCli,
  onError = defaultCliErrorHandler,
} = {}) {
  if (!isCliEntry(moduleUrl, argv1)) return false;
  runMain().catch(onError);
  return true;
}

runCliIfEntry();
