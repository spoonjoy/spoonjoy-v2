-- Signing up with a password: what someone typed is kept here, not as an account, until they type the code mailed to
-- their address. The code is kept only as a keyed hash, tied to a secret held by the browser that asked.
--
-- "SignUpCodeSend" counts the codes mailed, per address, per network and for everyone; its rows go after a day.
--
-- Additive, in tables of their own so no existing query selects them. Reversible:
--   DROP TABLE "SignUpCode";
--   DROP TABLE "SignUpCodeSend";
CREATE TABLE IF NOT EXISTS "SignUpCode" (
  "id"             TEXT NOT NULL PRIMARY KEY,
  "email"          TEXT NOT NULL,
  "username"       TEXT NOT NULL,
  "hashedPassword" TEXT NOT NULL,
  "codeHash"       TEXT NOT NULL,
  "tries"          INTEGER NOT NULL DEFAULT 0,
  "expiresAt"      DATETIME NOT NULL,
  "createdAt"      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SignUpCode_expiresAt_idx" ON "SignUpCode" ("expiresAt");
CREATE INDEX IF NOT EXISTS "SignUpCode_email_idx" ON "SignUpCode" ("email");
CREATE TABLE IF NOT EXISTS "SignUpCodeSend" (
  "id"          TEXT NOT NULL PRIMARY KEY,
  "addressHash" TEXT NOT NULL,
  "networkHash" TEXT NOT NULL,
  "createdAt"   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SignUpCodeSend_addressHash_createdAt_idx" ON "SignUpCodeSend" ("addressHash", "createdAt");
CREATE INDEX IF NOT EXISTS "SignUpCodeSend_networkHash_createdAt_idx" ON "SignUpCodeSend" ("networkHash", "createdAt");
CREATE INDEX IF NOT EXISTS "SignUpCodeSend_createdAt_idx" ON "SignUpCodeSend" ("createdAt");
