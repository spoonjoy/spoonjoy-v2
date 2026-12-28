// @vitest-environment node
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { D1_WRITE_UNAVAILABLE_CODE, D1_WRITE_UNAVAILABLE_MESSAGE } from "~/lib/d1-write-retry.server";
import { PRODUCT_ACTIVATION_PENDING_CODE, PRODUCT_ACTIVATION_PENDING_MESSAGE } from "~/lib/saved-recipe-cutover.server";

describe("remote stdio MCP errors", () => {
  it("preserves marked refusals but hides old unmarked and server error bodies", async () => {
    const server = createServer((request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/api/tools") {
        response.end(JSON.stringify({ ok: true, data: { operations: [] } }));
      } else if (request.url?.endsWith("/refused")) {
        response.writeHead(400).end(JSON.stringify({ ok: false, error: { code: "spoonjoy_refusal", message: "Choose another username." } }));
      } else if (request.url?.endsWith("/old")) {
        response.writeHead(404).end(JSON.stringify({ ok: false, error: { message: "database table not found: secret" } }));
      } else if (request.url?.endsWith("/retry")) {
        response.writeHead(503).end(JSON.stringify({ ok: false, error: { code: D1_WRITE_UNAVAILABLE_CODE, message: "do not trust this text" } }));
      } else if (request.url?.endsWith("/busy")) {
        response.writeHead(429).end(JSON.stringify({ error: "rate_limited", message: "do not trust this text" }));
      } else if (request.url?.endsWith("/activation")) {
        response.setHeader("X-Spoonjoy-Error-Code", PRODUCT_ACTIVATION_PENDING_CODE);
        response.writeHead(503).end(JSON.stringify({ ok: false, error: { message: "do not trust this text" } }));
      } else {
        response.writeHead(500).end(JSON.stringify({ ok: false, error: { message: "database secret" } }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not start");
    const child = spawn("pnpm", ["exec", "tsx", "scripts/spoonjoy-mcp-server.ts"], {
      env: { ...process.env, SPOONJOY_MCP_API_BASE_URL: `http://127.0.0.1:${address.port}`, SPOONJOY_MCP_API_TOKEN: "test-token" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(50_000) })[Symbol.asyncIterator]();
    async function call(name: string) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name } })}\n`);
      const line = await lines.next();
      return JSON.parse(line.value as string) as { error: { code: number; message: string } };
    }
    try {
      expect((await call("refused")).error).toEqual({ code: -32602, message: "Choose another username." });
      expect((await call("retry")).error).toEqual({ code: -32602, message: D1_WRITE_UNAVAILABLE_MESSAGE });
      expect((await call("activation")).error).toEqual({ code: -32602, message: PRODUCT_ACTIVATION_PENDING_MESSAGE });
      expect((await call("busy")).error).toEqual({ code: -32602, message: "Too many requests. Try again later." });
      for (const name of ["old", "failed"]) {
        const answer = await call(name);
        expect(answer.error).toEqual({
          code: -32603,
          message: "Spoonjoy hit a problem it didn't expect and may not have finished. Check whether the change happened before trying again.",
        });
      }
      expect(stderr).toContain("database table not found: secret");
      expect(stderr).toContain("database secret");
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);
});
