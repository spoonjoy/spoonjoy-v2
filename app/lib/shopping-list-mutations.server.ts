import type {
  Prisma,
  PrismaClient,
  ShoppingListItem,
} from "@prisma/client";
import { d1Binding, type D1Query, type D1ReadDatabase } from "~/lib/d1-read.server";
import { retryD1Write } from "~/lib/d1-write-retry.server";
import { SpoonjoyRefusal } from "~/lib/spoonjoy-refusal.server";
import { d1WriteOnceClaim, type D1WriteOnceClaim, type D1WriteOnceKey } from "~/lib/d1-write-once.server";
import {
  d1Guard,
  d1Timestamp,
  d1WriteBatch,
  isD1GuardFailure,
  type D1WriteResult,
} from "~/lib/d1-write.server";

type Database = PrismaClient | Prisma.TransactionClient;

// The quantity a shopping-list row ends up with when an amount is added to an existing row with
// the same ingredient and unit. A live row (checked or not) merges: the added amount goes on top
// of what is already there. A removed or cleared row is kept only as a record to reuse (the
// identity is unique), so it restarts from the added amount; otherwise a cleared "1 lemon" would
// come back as 2 when "1 lemon" is added again. `added` is null when no amount was given.
export function mergedShoppingItemQuantity(
  existing: { quantity: number | null; deletedAt: Date | null },
  added: number | null,
): number | null {
  if (existing.deletedAt) return added;
  if (added === null) return existing.quantity;
  return (existing.quantity ?? 0) + added;
}

export interface ShoppingListItemIdentity {
  shoppingListId: string;
  ingredientRefId: string;
  unitId: string | null;
}

export interface ShoppingRecipeIngredientCandidate {
  stepNum: number;
  ingredientId: string;
  ingredientRefId: string;
  unitId: string | null;
  quantity: number;
  categoryKey: string | null;
  iconKey: string | null;
}

export interface CoalescedShoppingRecipeIngredient {
  ingredientRefId: string;
  unitId: string | null;
  quantity: number;
  categoryKey: string | null;
  iconKey: string | null;
}

interface CompatibleMutationInput<T> {
  database: PrismaClient;
  identity: ShoppingListItemIdentity;
  update: (existing: ShoppingListItem) => Promise<T>;
  create: () => Promise<T>;
}

interface CompatibleBatch<T, Metadata> {
  operations: Array<Prisma.PrismaPromise<T>>;
  metadata: Metadata;
  native?: CompatibleShoppingListD1Batch<T>;
  /**
   * On D1, makes the batch write once under this key: each try claims it in the batch and writes
   * only under its own claim, so a retry after a transient D1 error, or a resubmit with the same
   * key, adds nothing more and answers `replay` (the answer rebuilt from the rows as they are).
   */
  writeOnce?: { key: D1WriteOnceKey; replay: (createdIds: string[]) => Promise<{ items: T[]; metadata: Metadata }> };
}

/** A shopping-list write as one atomic D1 batch, and how to read its items from the results. */
export interface CompatibleShoppingListD1Batch<T> {
  database: D1ReadDatabase;
  queries: D1Query[];
  /** The same writes, each applying only under `claim` (for a write-once batch). */
  claimedQueries?: (claim: D1WriteOnceClaim) => D1Query[];
  /** The ids of the items the batch creates, which a write-once claim notes. */
  createdIds?: string[];
  items: (results: D1WriteResult[]) => T[];
}

interface ShoppingListItemWriteFields {
  id: string;
  shoppingListId: string;
  ingredientRefId: string;
  unitId: string | null;
  /** The quantity the row is expected to hold after the write (what the Prisma path stores). */
  quantity: number | null;
  checked: boolean;
  checkedAt: Date | null;
  deletedAt: Date | null;
  sortIndex: number;
  categoryKey: string | null;
  iconKey: string | null;
  updatedAt: Date;
}

export type ShoppingListItemWritePlan =
  | (ShoppingListItemWriteFields & { mode: "create" })
  | (ShoppingListItemWriteFields & {
    mode: "update";
    /**
     * The amount to add to the stored quantity, in SQL, so a concurrent add to the same item
     * is not lost; null keeps the stored quantity. `quantity` is only what the read predicted.
     */
    quantityDelta: number | null;
  });

function compareBinary(left: string, right: string): number {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const sharedLength = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = leftBytes[index] - rightBytes[index];
    if (difference !== 0) return difference;
  }
  return leftBytes.length - rightBytes.length;
}

function identityKey(ingredientRefId: string, unitId: string | null): string {
  return JSON.stringify([ingredientRefId, unitId]);
}

export function isShoppingListUniqueConflict(error: unknown): boolean {
  if (error && typeof error === "object" && "code" in error) {
    const candidate = error as {
      code?: unknown;
      meta?: { target?: unknown } | null;
    };
    if (candidate.code === "P2002") {
      const target = candidate.meta?.target;
      if (Array.isArray(target)) {
        return (
          target.length === 3 &&
          target[0] === "shoppingListId" &&
          target[1] === "unitId" &&
          target[2] === "ingredientRefId"
        ) || (
          target.length === 1 &&
          target[0] === "index 'ShoppingListItem_active_identity_key'"
        );
      }
      return target === "ShoppingListItem_active_identity_key";
    }
  }

  const message = error && typeof error === "object" && "message" in error
    ? (error as { message?: unknown }).message
    : null;
  return typeof message === "string" &&
    /UNIQUE constraint failed: (?:ShoppingListItem\.shoppingListId, ShoppingListItem\.unitId, ShoppingListItem\.ingredientRefId(?![A-Za-z0-9_.]|\s*,)|index ['"]ShoppingListItem_active_identity_key['"](?![A-Za-z0-9_]))/.test(message);
}

/** The request's D1 binding, or null without one (unit tests, scripts): then Prisma writes. */
export function asCompatibleD1Database(value: unknown): D1ReadDatabase | null {
  return d1Binding(value);
}

function d1Date(value: Date | null): string | null {
  return value ? d1Timestamp(value) : null;
}

/**
 * The statements for one planned write. Each one first re-checks, inside the batch, what the
 * plan was read from: a create needs the identity still free (the unique index does not cover
 * a null unit), an update needs the row still on this list. If either changed, the guard stops
 * the whole batch and `runCompatibleShoppingListBatch` reads again. The write itself returns
 * the quantity it stored. An update follows mergedShoppingItemQuantity in SQL, against the row
 * as it is when the statement runs: a removed or cleared row restarts from the added amount,
 * and a live row adds on top. SQLite evaluates every SET expression against the row before the
 * update, so the CASE sees the old "deletedAt".
 */
export function shoppingListItemWriteStatements(plan: ShoppingListItemWritePlan, claim?: D1WriteOnceClaim): D1Query[] {
  const updatedAt = d1Timestamp(plan.updatedAt);
  // Under a write-once claim, a try that does not hold the claim writes nothing, and its guards
  // pass, so the batch commits only the (empty) claim attempt.
  const guard = (condition: string, ...values: unknown[]): D1Query => claim
    ? d1Guard(`(NOT ${claim.guard}) OR (${condition})`, ...claim.guardValues, ...values)
    : d1Guard(condition, ...values);
  const onlyUnderClaim = claim ? ` AND ${claim.guard}` : "";
  const claimValues = claim ? claim.guardValues : [];
  if (plan.mode === "create") {
    return [
      guard(
        `NOT EXISTS (SELECT 1 FROM "ShoppingListItem"
          WHERE "shoppingListId" = ? AND "ingredientRefId" = ? AND "unitId" IS ?)`,
        plan.shoppingListId,
        plan.ingredientRefId,
        plan.unitId,
      ),
      [
        `INSERT INTO "ShoppingListItem" (
          "id", "shoppingListId", "quantity", "unitId", "ingredientRefId",
          "checked", "checkedAt", "deletedAt", "sortIndex", "categoryKey",
          "iconKey", "updatedAt"
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE 1${onlyUnderClaim}
        RETURNING "quantity"`,
        plan.id,
        plan.shoppingListId,
        plan.quantity,
        plan.unitId,
        plan.ingredientRefId,
        plan.checked ? 1 : 0,
        d1Date(plan.checkedAt),
        d1Date(plan.deletedAt),
        plan.sortIndex,
        plan.categoryKey,
        plan.iconKey,
        updatedAt,
        ...claimValues,
      ],
    ];
  }

  return [
    guard(
      `EXISTS (SELECT 1 FROM "ShoppingListItem" WHERE "id" = ? AND "shoppingListId" = ?)`,
      plan.id,
      plan.shoppingListId,
    ),
    [
      `UPDATE "ShoppingListItem"
      SET "quantity" = CASE
            WHEN "deletedAt" IS NOT NULL THEN ?
            WHEN ? IS NULL THEN "quantity"
            ELSE COALESCE("quantity", 0) + ?
          END,
          "checked" = ?, "checkedAt" = ?, "deletedAt" = ?,
          "sortIndex" = ?, "categoryKey" = ?, "iconKey" = ?, "updatedAt" = ?
      WHERE "id" = ? AND "shoppingListId" = ?${onlyUnderClaim}
      RETURNING "quantity"`,
      plan.quantityDelta,
      plan.quantityDelta,
      plan.quantityDelta,
      plan.checked ? 1 : 0,
      d1Date(plan.checkedAt),
      d1Date(plan.deletedAt),
      plan.sortIndex,
      plan.categoryKey,
      plan.iconKey,
      updatedAt,
      plan.id,
      plan.shoppingListId,
      ...claimValues,
    ],
  ];
}

// D1 allows at most 100 bound parameters per statement.
const REMOVE_IDS_PER_STATEMENT = 90;

/**
 * Soft-deletes the given items of one list: an update per chunk of ids, for one batch. The
 * list filter keeps another account's item ids out.
 */
export function shoppingListItemsRemoveStatements(
  shoppingListId: string,
  itemIds: string[],
  deletedAt: Date,
): D1Query[] {
  const stored = d1Timestamp(deletedAt);
  const queries: D1Query[] = [];
  for (let start = 0; start < itemIds.length; start += REMOVE_IDS_PER_STATEMENT) {
    const ids = itemIds.slice(start, start + REMOVE_IDS_PER_STATEMENT);
    queries.push([
      `UPDATE "ShoppingListItem" SET "deletedAt" = ?, "updatedAt" = ?
      WHERE "shoppingListId" = ? AND "id" IN (${ids.map(() => "?").join(", ")})`,
      stored,
      stored,
      shoppingListId,
      ...ids,
    ]);
  }
  return queries;
}

/**
 * The planned writes as one D1 batch, or undefined without a binding. `toItem` builds each
 * response item from its plan and the quantity the row now stores.
 */
export function createCompatibleShoppingListD1Batch<T = never>(
  database: D1ReadDatabase | null,
  writePlans: ShoppingListItemWritePlan[],
  toItem?: (plan: ShoppingListItemWritePlan, storedQuantity: number | null) => T,
): CompatibleShoppingListD1Batch<T> | undefined {
  if (!database) return undefined;
  const queries: D1Query[] = [];
  const writeIndexes: number[] = [];
  for (const plan of writePlans) {
    const statements = shoppingListItemWriteStatements(plan);
    queries.push(...statements);
    writeIndexes.push(queries.length - 1);
  }
  return {
    database,
    queries,
    claimedQueries: (claim) => writePlans.flatMap((plan) => shoppingListItemWriteStatements(plan, claim)),
    createdIds: writePlans.filter((plan) => plan.mode === "create").map((plan) => plan.id),
    items: (results) => toItem
      ? writePlans.map((plan, index) => toItem(
        plan,
        results[writeIndexes[index]].rows[0].quantity as number | null,
      ))
      : [],
  };
}

export async function findActiveShoppingListItem(
  database: Database,
  identity: ShoppingListItemIdentity,
): Promise<ShoppingListItem | null> {
  return database.shoppingListItem.findFirst({
    where: { ...identity, deletedAt: null },
    orderBy: [{ sortIndex: "asc" }, { id: "asc" }],
  });
}

export async function findCompatibleShoppingListItem(
  database: Database,
  identity: ShoppingListItemIdentity,
): Promise<ShoppingListItem | null> {
  const active = await findActiveShoppingListItem(database, identity);
  if (active) return active;

  return database.shoppingListItem.findFirst({
    where: { ...identity, deletedAt: { not: null } },
    orderBy: [{ sortIndex: "asc" }, { id: "asc" }],
  });
}

export interface ShoppingListItemAddition {
  id: string;
  shoppingListId: string;
  /** Added to the stored quantity in SQL (null keeps it), so a concurrent add is not lost. */
  quantityDelta: number | null;
  sortIndex: number;
  categoryKey: string | null;
  iconKey: string | null;
}

/**
 * Adds to an existing item in one statement: the new quantity is computed from the row as it
 * is when the statement runs, not from an earlier read, and the item is unchecked and
 * restored. It follows mergedShoppingItemQuantity: a removed or cleared row restarts from the
 * added amount (a cleared "1 lemon" added again is 1, not 2), and a live row adds on top.
 * SQLite evaluates every SET expression against the row before the update, so the CASE sees
 * the old "deletedAt". Returns 0 when the row is no longer on the list, else more (D1 also
 * counts the rows the search triggers write).
 */
export async function addToShoppingListItem(
  database: Database,
  addition: ShoppingListItemAddition,
): Promise<number> {
  const updatedAt = d1Timestamp(new Date());
  return database.$executeRaw`
    UPDATE "ShoppingListItem"
    SET "quantity" = CASE
          WHEN "deletedAt" IS NOT NULL THEN ${addition.quantityDelta}
          WHEN ${addition.quantityDelta} IS NULL THEN "quantity"
          ELSE COALESCE("quantity", 0) + ${addition.quantityDelta}
        END,
        "checked" = 0, "checkedAt" = NULL, "deletedAt" = NULL,
        "sortIndex" = ${addition.sortIndex}, "categoryKey" = ${addition.categoryKey},
        "iconKey" = ${addition.iconKey}, "updatedAt" = ${updatedAt}
    WHERE "id" = ${addition.id} AND "shoppingListId" = ${addition.shoppingListId}
  `;
}

/**
 * Creates the item in one statement, only while no row on the list has its identity (the
 * unit compared null-safely, which the unique index does not do) and the list still exists.
 * Returns the number of rows inserted: 0 when a concurrent add created the item first or
 * the list is gone.
 */
async function insertShoppingListItemIfAbsent(
  database: Database,
  item: ShoppingListItemIdentity & {
    id: string;
    quantity: number | null;
    sortIndex: number;
    categoryKey: string | null;
    iconKey: string | null;
  },
): Promise<number> {
  const updatedAt = d1Timestamp(new Date());
  return database.$executeRaw`
    INSERT INTO "ShoppingListItem" (
      "id", "shoppingListId", "quantity", "unitId", "ingredientRefId",
      "checked", "sortIndex", "categoryKey", "iconKey", "updatedAt"
    )
    SELECT ${item.id}, ${item.shoppingListId}, ${item.quantity}, ${item.unitId}, ${item.ingredientRefId},
      0, ${item.sortIndex}, ${item.categoryKey}, ${item.iconKey}, ${updatedAt}
    WHERE EXISTS (SELECT 1 FROM "ShoppingList" WHERE "id" = ${item.shoppingListId})
      AND NOT EXISTS (
        SELECT 1 FROM "ShoppingListItem"
        WHERE "shoppingListId" = ${item.shoppingListId}
          AND "ingredientRefId" = ${item.ingredientRefId}
          AND "unitId" IS ${item.unitId}
      )
  `;
}

export interface ShoppingListItemAdd {
  identity: ShoppingListItemIdentity;
  /** The amount to add; null adds none (a new item has no quantity). */
  quantity: number | null;
  /** Set on a new item; on an existing one, a null key keeps the item's own. */
  categoryKey: string | null;
  iconKey: string | null;
  /** The sort index after the list's active items. */
  nextSortIndex: () => Promise<number>;
}

const SHOPPING_LIST_ITEM_ADD_ATTEMPTS = 3;

/**
 * Adds one item to a list the way the web, REST and MCP single-item adds do: an existing
 * item with the same identity (active first, else removed) gets the amount added and is
 * unchecked and restored; otherwise a new item is created. Each write is one conditional
 * statement, so a lost race writes nothing: a create that finds the identity taken (a
 * concurrent add created it), an addition that finds the item gone, or a restore that
 * conflicts with an item a concurrent add made active reads again and takes the path the
 * fresh read gives. Returns the item written, or null when the list itself no longer exists.
 */
export async function addShoppingListItem(
  database: Database,
  add: ShoppingListItemAdd,
): Promise<{ created: boolean; id: string } | null> {
  for (let attempt = 1; attempt <= SHOPPING_LIST_ITEM_ADD_ATTEMPTS; attempt += 1) {
    const existing = await findCompatibleShoppingListItem(database, add.identity);
    if (existing) {
      const moveToEnd = Boolean(existing.checked || existing.checkedAt || existing.deletedAt);
      const sortIndex = moveToEnd ? await add.nextSortIndex() : existing.sortIndex;
      try {
        const changed = await addToShoppingListItem(database, {
          id: existing.id,
          shoppingListId: add.identity.shoppingListId,
          quantityDelta: add.quantity,
          sortIndex,
          categoryKey: add.categoryKey ?? existing.categoryKey,
          iconKey: add.iconKey ?? existing.iconKey,
        });
        if (changed > 0) return { created: false, id: existing.id };
      } catch (error) {
        // Restoring a removed item conflicts where an active-identity index exists and a
        // concurrent add already made an active item: read again and add to that one.
        if (!isShoppingListUniqueConflict(error)) throw error;
      }
      continue;
    }

    const id = crypto.randomUUID();
    const inserted = await insertShoppingListItemIfAbsent(database, {
      ...add.identity,
      id,
      quantity: add.quantity,
      sortIndex: await add.nextSortIndex(),
      categoryKey: add.categoryKey,
      iconKey: add.iconKey,
    });
    if (inserted > 0) return { created: true, id };
    const list = await database.shoppingList.findUnique({
      where: { id: add.identity.shoppingListId },
      select: { id: true },
    });
    if (!list) return null;
  }
  throw new SpoonjoyRefusal("The list kept changing while this was added, so it was not added. Try again.", 409);
}

export async function mutateCompatibleShoppingListItem<T>(
  input: CompatibleMutationInput<T>,
): Promise<{ created: boolean; item: T }> {
  const existing = await findCompatibleShoppingListItem(
    input.database,
    input.identity,
  );

  try {
    return existing
      ? { created: false, item: await input.update(existing) }
      : { created: true, item: await input.create() };
  } catch (error) {
    if (!isShoppingListUniqueConflict(error)) throw error;
    const active = await findActiveShoppingListItem(
      input.database,
      input.identity,
    );
    if (!active) throw error;
    return { created: false, item: await input.update(active) };
  }
}

const TOO_MUCH = "At that scale an amount is too large for a shopping list. Send a smaller scaleFactor.";

export function coalesceShoppingRecipeIngredients(
  candidates: ShoppingRecipeIngredientCandidate[],
  scaleFactor: number,
): CoalescedShoppingRecipeIngredient[] {
  if (!Number.isFinite(scaleFactor)) {
    throw new RangeError("Shopping-list recipe scale must be finite");
  }

  const sorted = [...candidates].sort((left, right) => (
    left.stepNum - right.stepNum ||
    compareBinary(left.ingredientId, right.ingredientId)
  ));
  const coalesced = new Map<string, CoalescedShoppingRecipeIngredient>();

  for (const candidate of sorted) {
    const scaledQuantity = candidate.quantity * scaleFactor;
    if (!Number.isFinite(scaledQuantity)) {
      throw new SpoonjoyRefusal(TOO_MUCH);
    }

    const key = identityKey(candidate.ingredientRefId, candidate.unitId);
    const existing = coalesced.get(key);
    if (!existing) {
      coalesced.set(key, {
        ingredientRefId: candidate.ingredientRefId,
        unitId: candidate.unitId,
        quantity: scaledQuantity,
        categoryKey: candidate.categoryKey,
        iconKey: candidate.iconKey,
      });
      continue;
    }

    const quantity = existing.quantity + scaledQuantity;
    if (!Number.isFinite(quantity)) {
      throw new SpoonjoyRefusal(TOO_MUCH);
    }
    existing.quantity = quantity;
    existing.categoryKey ??= candidate.categoryKey;
    existing.iconKey ??= candidate.iconKey;
  }

  return [...coalesced.values()];
}

const SHOPPING_LIST_BATCH_ATTEMPTS = 3;

/** Runs the writes as one transaction: the caller's, when `database` is already one, else a new one. */
async function runTogether<T>(database: Database, operations: Array<Prisma.PrismaPromise<T>>): Promise<T[]> {
  if ("$transaction" in database) return database.$transaction(operations);
  const items: T[] = [];
  for (const operation of operations) items.push(await operation);
  return items;
}

/**
 * Builds and runs a shopping-list batch: one D1 batch on the Worker, one Prisma
 * `$transaction` without a binding. When the batch loses a race (a guard found the rows it
 * was planned from changed, or a concurrent create took the identity), nothing in it applied,
 * so it is built again from fresh reads, up to three times in all.
 */
export async function runCompatibleShoppingListBatch<T, Metadata>(
  database: Database,
  build: () => Promise<CompatibleBatch<T, Metadata>>,
): Promise<{ items: T[]; metadata: Metadata }> {
  const execute = async () => {
    const batch = await build();
    let items: T[];
    if (batch.native && batch.writeOnce) {
      const { key, replay } = batch.writeOnce;
      const native = batch.native;
      const claimedQueries = native.claimedQueries!;
      const results = await retryD1Write({ scope: key.operation }, () => {
        const claim = d1WriteOnceClaim(key, new Date(), JSON.stringify(native.createdIds!));
        return d1WriteBatch(native.database, [
          ...claim.statements,
          [`SELECT ${claim.guard} AS "claimed"`, ...claim.guardValues],
          ...claimedQueries(claim),
          claim.readNote,
        ]);
      });
      // Another try, or an earlier submission, holds the key: this one wrote nothing, and the
      // winning try's note says which items it created.
      if (!results[2]!.rows[0]!.claimed) return replay(JSON.parse(results.at(-1)!.rows[0]!.note as string) as string[]);
      items = native.items(results.slice(3, -1));
    } else if (batch.native) {
      // Not retried: a transient failure here could add quantities twice. Every production caller
      // on D1 passes `writeOnce` (both are set together from the binding), so only tests reach this;
      // a new D1 caller must pass a write key too (docs/d1-write-retry.md).
      const results = batch.native.queries.length > 0
        ? await d1WriteBatch(batch.native.database, batch.native.queries)
        : [];
      items = batch.native.items(results);
    } else {
      items = batch.operations.length > 0
        ? await runTogether(database, batch.operations)
        : [];
    }
    return { items, metadata: batch.metadata };
  };

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await execute();
    } catch (error) {
      const lostRace = isShoppingListUniqueConflict(error) || isD1GuardFailure(error);
      if (!lostRace || attempt >= SHOPPING_LIST_BATCH_ATTEMPTS) throw error;
    }
  }
}
