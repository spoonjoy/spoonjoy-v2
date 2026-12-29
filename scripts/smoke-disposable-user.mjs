import { randomUUID } from "node:crypto";

import bcrypt from "bcryptjs";

import { buildD1CommandArgs, sqlString } from "./smoke-live-helpers.mjs";

/**
 * Makes a smoke run's throwaway account. A hosted Spoonjoy makes no account at /signup until a mailed code comes back,
 * and nobody reads mail at example.com, so the run writes its account to the database and signs in to it.
 */
export function buildDisposableUserInsertD1Args({ email, username, password }, { targetEnv }) {
  if (!/^codex-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("A smoke run's account must be codex-…@example.com.");
  const hashedPassword = bcrypt.hashSync(password, 10);
  const values = [randomUUID(), email, username, hashedPassword, hashedPassword.slice(0, 29)].map(sqlString).join(", ");
  return buildD1CommandArgs([
    `INSERT INTO "User" (id, email, username, hashedPassword, salt, createdAt, updatedAt)`,
    `VALUES (${values}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
  ].join(" "), { targetEnv });
}
