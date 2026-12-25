// An agent that calls a tool without a required argument is refused, and the error names the argument, so it can fix
// the call: the MCP X-ray's mcp.bad-call-teaches claim. The X-ray runs it on the read tools only, because it can't prove
// the stdio server's local database is a mock before calling a tool that writes (ourostack/ouro-ui#7143), so this test
// asks the same of every declared tool, through the call the stdio server makes, as the X-ray's synthetic chef.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { principalFromUserEmail } from "~/lib/api-auth.server";
import { getLocalDb } from "~/lib/db.server";
import { callSpoonjoyMcpTool } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestUser } from "../../utils";

interface DeclaredTool {
  name: string;
  inputSchema: { required?: string[] };
}

const declared = (JSON.parse(readFileSync("actions/generated/mcp.json", "utf8")) as { tools: DeclaredTool[] }).tools
  .filter((tool) => (tool.inputSchema.required ?? []).length > 0);

describe("a tool called without its required arguments", () => {
  let db: Awaited<ReturnType<typeof getLocalDb>>;

  beforeEach(async () => {
    db = await getLocalDb();
    await cleanupDatabase();
  });

  afterEach(async () => {
    await cleanupDatabase();
  });

  it("is refused with an error that names a missing argument", async () => {
    // A signed-in chef, as the X-ray's synthetic one is: the server looks the email up in lower case.
    const chef = await db.user.create({ data: { ...createTestUser(), email: "bad-call-chef@example.test" } });
    const context = { db, principal: await principalFromUserEmail(db, chef.email), defaultOwnerEmail: chef.email, env: {} };
    const untaught: string[] = [];
    for (const tool of declared) {
      const required = tool.inputSchema.required!;
      const answer = await callSpoonjoyMcpTool(tool.name, {}, context).then(
        (text) => `ran: ${text.slice(0, 120)}`,
        (error: unknown) => (required.some((name) => String((error as Error).message).includes(name)) ? null : `refused: ${(error as Error).message}`),
      );
      if (answer !== null) untaught.push(`${tool.name} (needs ${required.join(", ")}): ${answer}`);
    }
    expect(declared.length).toBeGreaterThan(0);
    expect(untaught).toEqual([]);
  });
});
