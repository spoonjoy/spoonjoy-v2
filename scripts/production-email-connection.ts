// Gives production the Azure connection string its account mail goes through (docs/deployment.md).
// The Production Email Connection workflow runs it from main. The value goes to wrangler on stdin
// and is never printed; storeProductionSecrets keeps production's code and source tag.
import { canSendAccountEmail } from "../app/lib/transactional-email.server";
import { createWranglerRunner, storeProductionSecrets, waitMs, wranglerEnv, type WranglerRunner } from "./production-image-key";

export const EMAIL_CONNECTION_SECRET = "SPOONJOY_AZURE_EMAIL_CONNECTION";

export interface EmailConnectionDeps {
  run: WranglerRunner;
  env: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export async function main({ run, env, log = console.log, sleep = waitMs }: EmailConnectionDeps): Promise<void> {
  const { [EMAIL_CONNECTION_SECRET]: secret, ...rest } = env;
  const connection = secret?.trim() ?? "";
  // The app treats a string it can't read as no mail at all, so refuse one here, where someone sees it.
  if (!canSendAccountEmail({ SPOONJOY_AZURE_EMAIL_CONNECTION: connection, SPOONJOY_EMAIL_FROM: "check@example.com" })) {
    throw new Error(`${EMAIL_CONNECTION_SECRET} is not an Azure connection string: set the GitHub production environment secret first.`);
  }
  await storeProductionSecrets({ run, workersEnv: wranglerEnv(rest, "CLOUDFLARE_WORKERS_API_TOKEN"), log, sleep }, { [EMAIL_CONNECTION_SECRET]: connection });
}

/* istanbul ignore if -- @preserve the CLI boundary delegates to the tested main above. */
if (import.meta.url === `file://${process.argv[1]}`) {
  main({ run: createWranglerRunner(), env: process.env }).catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
