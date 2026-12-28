import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";

vi.mock("~/lib/analytics-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/analytics-server")>()),
  captureEvent: vi.fn(async () => undefined),
  captureException: vi.fn(async () => undefined),
}));

import { captureEvent, captureException } from "~/lib/analytics-server";
import { authenticateApiToken, createApiCredential, principalFromUserEmail } from "~/lib/api-auth.server";
import * as accountExport from "~/lib/account-export.server";
import { getLocalDb } from "~/lib/db.server";
import { handleMcpHttpRequest } from "~/lib/mcp/http-mcp.server";
import { callSpoonjoyMcpTool, listSpoonjoyMcpTools } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../../helpers/cleanup";
import { createTestRecipe, createTestUser } from "../../utils";

describe("export_account MCP tool", () => {
  beforeEach(async () => {
    await cleanupDatabase();
    vi.clearAllMocks();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupDatabase();
  });

  async function setup(scopes = ["account:read", "kitchen:read"]) {
    const db = await getLocalDb();
    const user = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, user.id, "Export", { scopes });
    return { db, user, token, principal: await authenticateApiToken(db, token) };
  }

  async function http(db: Awaited<ReturnType<typeof getLocalDb>>, token?: string, args = {}) {
    const request = new UndiciRequest("https://spoonjoy.app/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: ["Bearer", token].join(" ") } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "export_account", arguments: args } }),
    }) as unknown as Request;
    return handleMcpHttpRequest({
      request, db, cloudflareEnv: { POSTHOG_KEY: "phc_test" }, waitUntil: () => undefined,
    });
  }

  it("returns the same export as the shared API builder for the authenticated account", async () => {
    const { db, user, principal } = await setup();
    await db.recipe.create({ data: { ...createTestRecipe(user.id), title: "Imaginary soup" } });
    const tool = listSpoonjoyMcpTools().find((item) => item.name === "export_account");
    expect(tool).toMatchObject({ requiredScopes: ["account:read", "kitchen:read"], annotations: { readOnlyHint: true } });
    const result = JSON.parse(await callSpoonjoyMcpTool("export_account", {}, { db, principal }));
    const expected = await accountExport.buildAccountExport(db, user.id, "https://spoonjoy.app", new Date(result.exportedAt));
    expect(result).toEqual(expected);
    expect(result.recipes).toEqual([expect.objectContaining({ title: "Imaginary soup" })]);
  });

  it("requires both scopes and a bearer, including when a local owner is configured", async () => {
    const accountOnly = await setup(["account:read"]);
    await expect(callSpoonjoyMcpTool("export_account", {}, accountOnly)).rejects.toThrow("kitchen:read");
    const kitchenOnly = await setup(["kitchen:read"]);
    await expect(callSpoonjoyMcpTool("export_account", {}, kitchenOnly)).rejects.toThrow("account:read");
    await expect(callSpoonjoyMcpTool("export_account", {}, { db: accountOnly.db, defaultOwnerEmail: accountOnly.user.email })).rejects.toThrow();
    const principal = await principalFromUserEmail(accountOnly.db, accountOnly.user.email);
    await expect(callSpoonjoyMcpTool("export_account", {}, { db: accountOnly.db, principal })).rejects.toThrow();
    expect((await http(accountOnly.db)).status).toBe(401);
    const refused = await http(accountOnly.db, accountOnly.token);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "insufficient_scope", required_scopes: ["kitchen:read"] });
  });

  it("cannot use another person's token to export the first person's data", async () => {
    const first = await setup();
    const second = await setup();
    await first.db.recipe.create({ data: { ...createTestRecipe(first.user.id), title: "Private imaginary soup" } });
    const response = await http(first.db, second.token, { ownerEmail: first.user.email });
    const refusal = await response.json();
    expect(refusal).toMatchObject({ error: { message: expect.stringContaining("ownerEmail is not allowed") } });
    expect(JSON.stringify(refusal)).not.toContain("Private imaginary soup");
    const own = JSON.parse(await callSpoonjoyMcpTool("export_account", {}, second));
    expect(own.account.id).toBe(second.user.id);
    expect(JSON.stringify(own)).not.toContain("Private imaginary soup");
  });

  it("refuses an oversized export without returning any partial data", async () => {
    const context = await setup();
    vi.spyOn(accountExport, "buildAccountExport").mockResolvedValue({ secret: "é".repeat(600_000) } as never);
    await expect(callSpoonjoyMcpTool("export_account", {}, context)).rejects.toThrow(/too large.*https:\/\/spoonjoy\.app\/account\/settings/i);
    const response = await http(context.db, context.token);
    const answer = JSON.stringify(await response.json());
    expect(answer).toMatch(/too large.*https:\/\/spoonjoy\.app\/account\/settings/i);
    expect(answer).not.toContain("é");
  });

  it("accepts an export at the byte budget, and refuses one byte more", async () => {
    const context = await setup();
    const overhead = new TextEncoder().encode(JSON.stringify({ value: "" }, null, 2)).byteLength;
    const builder = vi.spyOn(accountExport, "buildAccountExport");
    builder.mockResolvedValue({ value: "x".repeat(1024 * 1024 - overhead) } as never);
    const result = await callSpoonjoyMcpTool("export_account", {}, context);
    expect(new TextEncoder().encode(result).byteLength).toBe(1024 * 1024);
    builder.mockResolvedValue({ value: "x".repeat(1024 * 1024 - overhead + 1) } as never);
    await expect(callSpoonjoyMcpTool("export_account", {}, context)).rejects.toThrow(/too large/i);
    builder.mockResolvedValue(null);
    await expect(callSpoonjoyMcpTool("export_account", {}, context)).rejects.toThrow(
      "Spoonjoy found no account for this export. Sign in again and retry.",
    );
  });

  it("does not put export data in logs or telemetry, on success or failure", async () => {
    const context = await setup();
    const secret = "Imaginary private note";
    await context.db.recipe.create({ data: { ...createTestRecipe(context.user.id), title: secret } });
    const response = await http(context.db, context.token);
    expect(JSON.stringify(await response.json())).toContain(secret);
    vi.spyOn(accountExport, "buildAccountExport").mockRejectedValue(new Error(secret));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await http(context.db, context.token);
    const failure = await failed.json();
    expect(failure).toMatchObject({
      error: { message: "Spoonjoy's account export failed while preparing your data. Try again later. The person can get the same copy as a file with Download my data at https://spoonjoy.app/account/settings." },
    });
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(logged).toHaveBeenCalledWith("export_account failed", "Error");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);
    const exceptionMessages = vi.mocked(captureException).mock.calls.map(([, input]) => String(input.error));
    expect(JSON.stringify([vi.mocked(captureEvent).mock.calls, exceptionMessages])).not.toContain(secret);
  });

  it("sends the person to their own server's settings", async () => {
    const context = { ...(await setup()), env: { SPOONJOY_BASE_URL: "https://kitchen.example" } };
    vi.spyOn(accountExport, "buildAccountExport").mockResolvedValue({ value: "x".repeat(1024 * 1024) } as never);
    await expect(callSpoonjoyMcpTool("export_account", {}, context)).rejects.toThrow("https://kitchen.example/account/settings");
  });

  it("tells the agent to try again when the database is briefly unavailable", async () => {
    const context = await setup();
    vi.spyOn(accountExport, "buildAccountExport").mockRejectedValue(new Error("D1_ERROR: Network connection lost."));
    const response = await http(context.db, context.token);
    expect(await response.json()).toMatchObject({ error: { data: { retryable: true, status: 503 } } });
  });
});
