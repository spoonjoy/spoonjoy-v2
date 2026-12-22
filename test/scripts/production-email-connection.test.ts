import { describe, expect, it, vi } from "vitest";
import { EMAIL_CONNECTION_SECRET, main } from "../../scripts/production-email-connection";
import type { WranglerRunner } from "../../scripts/production-image-key";

const ACTIVE = "11111111-1111-4111-8111-111111111111";
const NEXT = "22222222-2222-4222-8222-222222222222";
const SOURCE_SHA = "a".repeat(40);
const CONNECTION = "endpoint=https://mail.example.communication.azure.com/;accesskey=c2VjcmV0LWtleQ==";
const ENV = { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_WORKERS_API_TOKEN: "workers-token", [EMAIL_CONNECTION_SECRET]: `${CONNECTION}\n` };

/** Production's Worker as wrangler sees it: one running version, then the one holding the secret. */
function fakeWrangler() {
  let made = false;
  let deployed = false;
  const calls: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv; input?: string }> = [];
  const run: WranglerRunner = async (args, { env, input }) => {
    calls.push({ args, env, input });
    const command = args.join(" ");
    if (command.startsWith("secret list")) return JSON.stringify(deployed ? [{ name: EMAIL_CONNECTION_SECRET }] : []);
    if (command.startsWith("deployments list")) {
      return JSON.stringify([{ id: "44444444-4444-4444-8444-444444444444", created_on: "2026-12-22T00:00:00Z", versions: [{ version_id: deployed ? NEXT : ACTIVE, percentage: 100 }] }]);
    }
    if (command.startsWith("versions list")) {
      return JSON.stringify([
        { id: ACTIVE, metadata: { created_on: "2026-12-21T00:00:00Z" } },
        ...(made ? [{ id: NEXT, metadata: { created_on: "2026-12-22T00:00:00Z" } }] : []),
      ]);
    }
    if (command.startsWith("versions view")) {
      return JSON.stringify({ id: args[2], number: 7, annotations: { "workers/tag": SOURCE_SHA }, metadata: { created_on: "2026-12-21T00:00:00Z", source: "wrangler" } });
    }
    if (command.startsWith("versions secret bulk")) {
      made = true;
      return `Created version ${NEXT} with 1 secret.`;
    }
    deployed = true;
    return "Deployed";
  };
  return { run, calls };
}

describe("scripts/production-email-connection", () => {
  it("stores the connection in a tagged production version, on stdin, never printing it or passing it in the environment", async () => {
    const { run, calls } = fakeWrangler();
    const log = vi.fn();

    await main({ run, env: ENV, log, sleep: async () => undefined });

    const bulk = calls.find((call) => call.args.includes("bulk"));
    expect(bulk?.args).toEqual(["versions", "secret", "bulk", "--tag", SOURCE_SHA]);
    expect(JSON.parse(bulk!.input!)).toEqual({ [EMAIL_CONNECTION_SECRET]: CONNECTION });
    expect(calls.map((call) => call.args.join(" "))).toContain(`versions deploy ${NEXT}@100% -y`);
    expect(JSON.stringify([log.mock.calls, calls.map(({ args, env }) => ({ args, env }))])).not.toContain("accesskey");
  });

  it.each([undefined, "", "not a connection string"])("refuses %j before it touches production", async (value) => {
    const { run, calls } = fakeWrangler();
    await expect(main({ run, env: { ...ENV, [EMAIL_CONNECTION_SECRET]: value } })).rejects.toThrow("is not an Azure connection string");
    expect(calls).toEqual([]);
  });
});
