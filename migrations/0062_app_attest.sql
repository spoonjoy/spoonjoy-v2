-- App Attest (app/lib/app-attest.server.ts): is a sign-in from the real Spoonjoy app on a real device? It is only
-- counted, and nobody is refused.
--
-- AppAttestKey:       public keys the app made on a device, which Apple says belong to the real app. Not tied to an
--                     account. usedOn is only a day, because a time would match the sign-in made in the same moment.
-- AppAttestChallenge: random text a device signs, each good once and for ten minutes.
--
-- Additive, and only that file reads or writes them. Reversible:
--   DROP TABLE "AppAttestKey";
--   DROP TABLE "AppAttestChallenge";
CREATE TABLE IF NOT EXISTS "AppAttestKey" (
  "keyId"     TEXT NOT NULL PRIMARY KEY,
  "publicKey" TEXT NOT NULL,
  "usedOn"    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "AppAttestKey_usedOn_idx" ON "AppAttestKey" ("usedOn");

CREATE TABLE IF NOT EXISTS "AppAttestChallenge" (
  "challenge" TEXT NOT NULL PRIMARY KEY,
  "expiresAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "AppAttestChallenge_expiresAt_idx" ON "AppAttestChallenge" ("expiresAt");
