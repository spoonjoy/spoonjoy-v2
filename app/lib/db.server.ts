import { PrismaD1 } from "@prisma/adapter-d1";

// Type import only - doesn't cause runtime bundling issues
import type { PrismaClient as PrismaClientType } from "@prisma/client";

// Cloudflare D1 for all environments (local + production)
export async function getDb(env: { DB: D1Database }): Promise<PrismaClientType> {
  const { PrismaClient } = await import("@prisma/client");
  const adapter = new PrismaD1(env.DB as never);
  return new PrismaClient({ adapter });
}

async function createLocalSqliteDb(): Promise<PrismaClientType> {
  const { PrismaClient } = await import("@prisma/client");
  return new PrismaClient();
}

async function loadWranglerPlatformProxy(): Promise<Pick<typeof import("wrangler"), "getPlatformProxy">> {
  const moduleName = "wrangler";
  return import(/* @vite-ignore */ moduleName);
}

export function shouldUseDirectLocalSqlite(): boolean {
  const forced = process.env.SPOONJOY_FORCE_SQLITE_LOCAL_DB;
  const dogfoodHarness = process.env.SPOONJOY_NATIVE_DOGFOOD_API;
  const isTruthy = (value: string | undefined) =>
    typeof value === "string" && /^(1|true|yes)$/i.test(value.trim());
  return isTruthy(forced) && isTruthy(dogfoodHarness);
}

let localDbPromise: Promise<PrismaClientType> | null = null;
let localD1: D1Database | null = null;
export let db: PrismaClientType | null = null;

// Backwards-compatible API for tests/scripts; now uses local D1, not SQLite.
export async function getLocalDb(): Promise<PrismaClientType> {
  if (!localDbPromise) {
    localDbPromise = (async () => {
      if (process.env.VITEST) {
        return createLocalSqliteDb();
      }

      if (shouldUseDirectLocalSqlite()) {
        return createLocalSqliteDb();
      }

      try {
        const { getPlatformProxy } = await loadWranglerPlatformProxy();
        const platform = await getPlatformProxy<{ DB: D1Database }>();
        if (platform.env?.DB) {
          localD1 = platform.env.DB;
          return getDb({ DB: localD1 });
        }
      } catch {
        // Fallback for restricted test sandboxes where workerd cannot bind loopback ports.
      }

      return createLocalSqliteDb();
    })();
  }

  db = await localDbPromise;
  return db;
}

/**
 * The D1 binding under getLocalDb()'s client, or null when that is plain SQLite. Give it to code that writes in atomic
 * D1 batches, because Prisma's D1 adapter runs a `$transaction` as separate statements.
 */
export async function getLocalD1(): Promise<D1Database | null> {
  await getLocalDb();
  return localD1;
}
