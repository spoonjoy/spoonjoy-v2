import Database from "better-sqlite3";
import { searchTriggerInstallStatements } from "~/lib/search-triggers.server";
import { workerDbPath } from "../support/worker-db";

// A fake D1 binding over the real unit-test database (prisma/test.db), so raw D1 read
// paths run their exact SQL against the real schema without Prisma. It implements the
// slice of D1 the app uses: prepare/bind, first/all/run/raw, and batch, so Prisma's D1 adapter runs on it too. Every
// executed statement is recorded so tests can assert round trips and that Prisma was not used.

export interface RecordedStatement {
  sql: string;
  params: unknown[];
}

interface FakeStatement {
  sql: string;
  params: unknown[];
  bind(...values: unknown[]): FakeStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[]; success: true; meta: { changes: number } }>;
  run(): Promise<{ results: unknown[]; success: true; meta: { changes: number } }>;
  /** Rows as arrays, led by the column names when asked: what Prisma's D1 adapter reads a query's answer with. */
  raw(options?: { columnNames?: boolean }): Promise<unknown[][]>;
}

export interface SqliteD1 {
  binding: {
    prepare(sql: string): FakeStatement;
    batch(statements: FakeStatement[]): Promise<Array<{ results: unknown[]; success: true; meta: { changes: number } }>>;
  };
  /** Every statement run, in order. */
  statements: RecordedStatement[];
  /** Number of round trips: one per `first`/`all`/`run`/`raw`, one per `batch`. */
  roundTrips: () => number;
  close(): void;
}

/**
 * The values as better-sqlite3 takes them. D1 binds `?1`, `?2` by position and lets one be used twice;
 * better-sqlite3 wants numbered parameters as an object keyed by number.
 */
function bound(sql: string, params: unknown[]): unknown[] {
  return /\?\d/.test(sql) ? [Object.fromEntries(params.map((value, index) => [index + 1, value]))] : params;
}

export function sqliteD1(source: string | Database.Database = workerDbPath()): SqliteD1 {
  const sqlite = typeof source === "string" ? new Database(source) : source;
  // Production D1 has the search triggers, whose writes its change counts include. (Those the migrations make are
  // only in migratedSqliteD1.)
  if (sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'Recipe'`).get()) {
    sqlite.transaction(() => searchTriggerInstallStatements().forEach((sql) => sqlite.exec(sql)))();
  }
  const statements: RecordedStatement[] = [];
  let roundTrips = 0;

  const totalChanges = sqlite.prepare("SELECT total_changes()").pluck();

  /** D1 reports `sqlite3_total_changes()`, so `changes` also counts the rows triggers and cascades wrote. */
  function executeWithChanges(statement: FakeStatement): { rows: unknown[]; changes: number } {
    statements.push({ sql: statement.sql, params: statement.params });
    const prepared = sqlite.prepare(statement.sql);
    const values = bound(statement.sql, statement.params);
    const before = totalChanges.get() as number;
    const rows = prepared.reader ? prepared.all(...values) : (prepared.run(...values), []);
    return { rows, changes: (totalChanges.get() as number) - before };
  }

  function execute(statement: FakeStatement): unknown[] {
    return executeWithChanges(statement).rows;
  }

  function makeStatement(sql: string, params: unknown[] = []): FakeStatement {
    const statement: FakeStatement = {
      sql,
      params,
      bind: (...values: unknown[]) => makeStatement(sql, values),
      first: async <T>() => {
        roundTrips += 1;
        return ((execute(statement)[0] as T | undefined) ?? null);
      },
      all: async <T>() => {
        roundTrips += 1;
        const { rows, changes } = executeWithChanges(statement);
        return { results: rows as T[], success: true as const, meta: { changes } };
      },
      run: () => statement.all(),
      raw: async (options?: { columnNames?: boolean }) => {
        roundTrips += 1;
        statements.push({ sql, params });
        const prepared = sqlite.prepare(sql);
        if (!prepared.reader) {
          prepared.run(...bound(sql, params));
          return options?.columnNames ? [[]] : [];
        }
        const rows = prepared.raw(true).all(...bound(sql, params)) as unknown[][];
        return options?.columnNames ? [prepared.columns().map((column) => column.name), ...rows] : rows;
      },
    };
    return statement;
  }

  const binding = {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (batchStatements: FakeStatement[]) => {
      roundTrips += 1;
      // One SQLite transaction, as a D1 batch is: a failing statement rolls back the rest.
      return sqlite.transaction(() =>
        batchStatements.map((statement) => {
          const { rows, changes } = executeWithChanges(statement);
          return { results: rows, success: true as const, meta: { changes } };
        }),
      )();
    },
  };

  return { binding, statements, roundTrips: () => roundTrips, close: () => sqlite.close() };
}
