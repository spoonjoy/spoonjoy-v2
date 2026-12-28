// @vitest-environment node
// Who can see a recipe, and the default for new ones, over the API and by tool.
// Who may read a recipe at each level is api-v1-recipe-visibility.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici";
import { authenticateApiToken, createApiCredential } from "~/lib/api-auth.server";
import { db } from "~/lib/db.server";
import { callSpoonjoyMcpTool, type SpoonjoyMcpContext } from "~/lib/mcp/spoonjoy-tools.server";
import { cleanupDatabase } from "../helpers/cleanup";
import { createTestUser } from "../utils";

vi.mock("~/lib/route-platform.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/route-platform.server")>();
  const { getLocalDb } = await import("~/lib/db.server");
  return { ...actual, getRequestDb: getLocalDb };
});

const { action, loader } = await import("~/routes/api.v1.$");

// A parsed answer, read by name in the checks below.
type Json = ReturnType<typeof JSON.parse>;

const DEFAULT_PATH = "me/new-recipe-visibility";
const INVALID = "visibility must be public, household or private";

describe("who can see a recipe, over the API and by tool", () => {
  beforeEach(cleanupDatabase);
  afterEach(cleanupDatabase);

  async function signedIn(scopes = ["kitchen:read", "kitchen:write"]) {
    const cook = await db.user.create({ data: createTestUser() });
    const { token } = await createApiCredential(db, cook.id, "Visibility app", { scopes });
    const send = async (method: "GET" | "POST" | "PATCH", path: string, body?: Json) => {
      const request = new UndiciRequest(`http://localhost/api/v1/${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }) as unknown as Request;
      const args = { request, params: { "*": path }, context: { cloudflare: { env: null } } } as never;
      const response = await (method === "GET" ? loader : action)(args);
      const answer = (await response.json()) as Json;
      return { status: response.status, data: answer.data as Json, error: answer.error as Json };
    };
    const tool = async (name: string, args: Json = {}) => {
      const context = { db, principal: await authenticateApiToken(db, token), env: null } as unknown as SpoonjoyMcpContext;
      return JSON.parse(await callSpoonjoyMcpTool(name, args, context)) as Json;
    };
    const stored = async (id: string) => (await db.recipe.findUniqueOrThrow({ where: { id } })).visibility;
    return { cook, send, tool, stored };
  }

  describe("REST", () => {
    it("creates a recipe at the level asked for, else at the cook's default, and says which", async () => {
      const { send, stored } = await signedIn();
      expect((await send("GET", DEFAULT_PATH)).data).toEqual({ visibility: "public" });
      const first = await send("POST", "recipes", { clientMutationId: "first", title: "Open soup" });
      expect(first).toMatchObject({ status: 201, data: { recipe: { visibility: "public" } } });

      expect(await send("PATCH", DEFAULT_PATH, { visibility: "household" })).toMatchObject({ status: 200, data: { visibility: "household" } });
      expect((await send("GET", DEFAULT_PATH)).data).toEqual({ visibility: "household" });
      const second = await send("POST", "recipes", { clientMutationId: "second", title: "Home soup" });
      expect(second.data.recipe.visibility).toBe("household");
      const third = await send("POST", "recipes", { clientMutationId: "third", title: "Secret soup", visibility: "private" });
      expect(third.data.recipe.visibility).toBe("private");
      expect(await stored(third.data.recipe.id)).toBe("private");
      // The recipes already there stay as they were.
      expect(await stored(first.data.recipe.id)).toBe("public");
    });

    it("changes one recipe's level, and leaves it alone when a change doesn't name it", async () => {
      const { send, stored } = await signedIn();
      const { id } = (await send("POST", "recipes", { clientMutationId: "new", title: "Soup" })).data.recipe;
      expect(await send("PATCH", `recipes/${id}`, { clientMutationId: "hide", visibility: "private" })).toMatchObject({ status: 200, data: { recipe: { title: "Soup", visibility: "private" } } });
      await send("PATCH", `recipes/${id}`, { clientMutationId: "rename", title: "Better soup" });
      expect((await send("GET", `recipes/${id}`)).data.recipe).toMatchObject({ title: "Better soup", visibility: "private" });
      await send("PATCH", `recipes/${id}`, { clientMutationId: "share", visibility: "public" });
      expect(await stored(id)).toBe("public");
    });

    it("refuses a level that isn't one, null included, and changes nothing", async () => {
      const { cook, send, stored } = await signedIn();
      const { id } = (await send("POST", "recipes", { clientMutationId: "new", title: "Soup" })).data.recipe;
      for (const [index, visibility] of ["friends", null].entries()) {
        const refused = { status: 400, error: { code: "validation_error", details: { fieldErrors: { visibility: INVALID } } } };
        expect(await send("POST", "recipes", { clientMutationId: `create-${index}`, title: "Other", visibility })).toMatchObject(refused);
        expect(await send("PATCH", `recipes/${id}`, { clientMutationId: `patch-${index}`, visibility })).toMatchObject(refused);
        expect(await send("PATCH", DEFAULT_PATH, { visibility })).toMatchObject({ status: 400, error: { code: "validation_error", message: INVALID } });
      }
      expect(await send("PATCH", DEFAULT_PATH, { visibility: "private", everyone: true })).toMatchObject({ status: 400 });
      expect(await stored(id)).toBe("public");
      expect(await db.recipe.count({ where: { chefId: cook.id } })).toBe(1);
      expect((await send("GET", DEFAULT_PATH)).data).toEqual({ visibility: "public" });
    });

    it("lets a token that may only read see the default and not change it", async () => {
      const { send } = await signedIn(["kitchen:read"]);
      expect(await send("GET", DEFAULT_PATH)).toMatchObject({ status: 200 });
      expect(await send("PATCH", DEFAULT_PATH, { visibility: "private" })).toMatchObject({ status: 403, error: { code: "insufficient_scope" } });
    });
  });

  it("shows a stored level it doesn't know as private, which is how it is read", async () => {
    const { cook, send, tool } = await signedIn();
    const { id } = await db.recipe.create({ data: { title: "Odd soup", chefId: cook.id, visibility: "friends" } });
    expect((await send("GET", `recipes/${id}`)).data.recipe.visibility).toBe("private");
    expect((await tool("get_recipe", { id })).recipe.visibility).toBe("private");
  });

  describe("MCP", () => {
    it("creates and updates at the level asked for, and treats null as left out", async () => {
      const { tool, stored } = await signedIn();
      const made = (await tool("create_recipe", { title: "Secret soup", visibility: "private" })).recipe;
      expect(made.visibility).toBe("private");
      expect((await tool("update_recipe", { id: made.id, title: "Still secret", visibility: null })).recipe).toMatchObject({ title: "Still secret", visibility: "private" });
      expect((await tool("update_recipe", { id: made.id, visibility: "household" })).recipe.visibility).toBe("household");
      expect((await tool("get_recipe", { id: made.id })).recipe.visibility).toBe("household");
      await expect(tool("update_recipe", { id: made.id, visibility: "friends" })).rejects.toMatchObject({ status: 400, message: INVALID });
      expect(await stored(made.id)).toBe("household");
    });

    it("shows and changes the default, which new recipes then follow", async () => {
      const { tool } = await signedIn();
      const other = await signedIn();
      expect(await tool("get_new_recipe_visibility")).toEqual({ visibility: "public" });
      expect(await tool("set_new_recipe_visibility", { visibility: "private" })).toEqual({ visibility: "private" });
      expect(await tool("get_new_recipe_visibility")).toEqual({ visibility: "private" });
      expect((await tool("create_recipe", { title: "Soup", visibility: null })).recipe.visibility).toBe("private");
      expect(await other.tool("get_new_recipe_visibility")).toEqual({ visibility: "public" });
      await expect(tool("set_new_recipe_visibility", { visibility: null })).rejects.toMatchObject({ status: 400, message: INVALID });
      expect(await tool("get_new_recipe_visibility")).toEqual({ visibility: "private" });
    });

    it("answers public for an owner a local server hasn't met, and makes no account for them", async () => {
      const context = { db, defaultOwnerEmail: "nobody-yet@example.com" } as unknown as SpoonjoyMcpContext;
      expect(JSON.parse(await callSpoonjoyMcpTool("get_new_recipe_visibility", {}, context))).toEqual({ visibility: "public" });
      expect(await db.user.count()).toBe(0);
    });
  });
});
