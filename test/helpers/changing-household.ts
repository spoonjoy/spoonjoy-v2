import type { SqliteD1 } from "./sqlite-d1";

type Batch = Parameters<SqliteD1["binding"]["batch"]>[0];

/** The database, where every guarded change to a household's people finds that the household just changed. */
export function neverStill(binding: SqliteD1["binding"]): SqliteD1["binding"] {
  return {
    ...binding,
    batch: async (statements: Batch) => {
      if (statements.length > 1 && statements.some(({ sql }) => /^(UPDATE|DELETE FROM) "HouseholdMember"/.test(sql))) {
        throw new Error("D1_ERROR: malformed JSON: SQLITE_ERROR");
      }
      return binding.batch(statements);
    },
  };
}
