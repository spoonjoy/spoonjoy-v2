import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, type Readable } from "node:stream";
import { describe, expect, it } from "vitest";

/** The first whole line that starts a JSON object: a long answer arrives in several chunks. */
async function firstJsonLine(stream: Readable): Promise<string> {
  const lines = createInterface({ input: stream, signal: AbortSignal.timeout(10_000) });
  for await (const line of lines) {
    if (line.trim().startsWith("{")) return line;
  }
  throw new Error("no tools/list response within 10 seconds, or the server ended first");
}

async function listMcpToolsWithEnv(env: NodeJS.ProcessEnv): Promise<string[]> {
  const child = spawn("pnpm", ["exec", "tsx", "scripts/spoonjoy-mcp-server.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);

    const line = await firstJsonLine(child.stdout).catch((error: Error) => {
      throw new Error(`${error.message}\nstderr:\n${stderr}`);
    });

    const response = JSON.parse(line) as {
      result?: { tools?: Array<{ name: string }> };
      error?: { message?: string };
    };
    if (response.error) throw new Error(response.error.message ?? "MCP tools/list failed");
    return response.result?.tools?.map((tool) => tool.name) ?? [];
  } finally {
    child.kill("SIGTERM");
  }
}

describe("spoonjoy MCP stdio server", () => {
  it("waits for the end of an answer that arrives in two chunks", async () => {
    const stdout = new PassThrough();
    const line = firstJsonLine(stdout);
    stdout.write('starting\n{"id":1,');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdout.end('"result":{}}\n');
    expect(JSON.parse(await line)).toEqual({ id: 1, result: {} });
  });

  it("lists tools in local mode when the cached token is stale", async () => {
    const home = await mkdtemp(join(tmpdir(), "spoonjoy-mcp-home-"));
    const tokenFile = join(home, ".config/spoonjoy/mcp-token");
    await mkdir(dirname(tokenFile), { recursive: true });
    await writeFile(tokenFile, "stale-token-from-another-environment\n");

    try {
      const tools = await listMcpToolsWithEnv({
        ...process.env,
        HOME: home,
        SPOONJOY_MCP_API_BASE_URL: "",
        SPOONJOY_MCP_API_TOKEN: "",
        SPOONJOY_MCP_USER_EMAIL: "unused-mcp-user@example.test",
      });

      expect(tools).toContain("upload_recipe_image");
      expect(tools).toContain("list_recipe_covers");
      expect(tools).toContain("generate_recipe_cover_placeholder");
      expect(tools).toContain("regenerate_recipe_cover");
      expect(tools).toContain("set_active_recipe_cover");
      expect(tools).toContain("set_recipe_no_cover");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 15_000);
});
