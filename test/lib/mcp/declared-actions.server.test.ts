import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionsReport, checkGenerated, compareMcp, renderActions } from "../../../tools/ouro-actions/ouro-actions.mts";
import spoonjoyActions from "../../../actions/spoonjoy.actions.mts";
import actionClaims from "../../../tools/ouro-actions/actions.claims.json";
import inputsBefore from "../../fixtures/mcp/tool-inputs-before-declarations.json";
import { declaredMcpTool, personOnlyMcpResult } from "~/lib/mcp/declared-actions.server";
import { listSpoonjoyMcpTools, refuseSpoonjoyMcpTool } from "~/lib/mcp/spoonjoy-tools.server";

// Vitest runs from the repository root.
const root = process.cwd();
/**
 * A JSON Schema with what doesn't change the inputs it accepts taken out: descriptions, and equivalent spellings
 * (anyOf [T, null] is type [T, null]; const: true is a boolean; a oneOf's option order; the order of required).
 * "Above 0" is taken out too: the handlers refused 0 before the schemas could say so.
 */
type Schema = unknown;
function accepted(s: Schema): Schema {
  if (Array.isArray(s)) return s.map(accepted);
  if (typeof s !== "object" || s === null) return s;
  const out: Record<string, Schema> = Object.fromEntries(Object.entries(s).filter(([k]) => k !== "description").map(([k, v]) => [k, accepted(v)]));
  for (const key of ["anyOf", "oneOf"]) {
    if (!(key in out)) continue;
    const options = out[key] as Record<string, Schema>[];
    delete out[key];
    const types = options.map((o) => o.type);
    if (options.length === 2 && options.every((o) => Object.keys(o).length === 1) && types.includes("null")) out.type = types.filter((t) => t !== "null").concat("null");
    else out.oneOf = [...options].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (out.exclusiveMinimum === 0) delete out.exclusiveMinimum;
  if (Array.isArray(out.type)) out.type = [...(out.type as string[])].sort();
  if (out.const === true && !("type" in out)) out.type = "boolean";
  if (Array.isArray(out.required)) out.required = [...(out.required as string[])].sort();
  if (Array.isArray(out.required) && out.required.length === 0) delete out.required;
  return out;
}
const canonical = (s: Schema): string => JSON.stringify(s, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

const sha256 = async (path: string) => createHash("sha256").update(await readFile(join(root, path))).digest("hex");

describe("Spoonjoy's declared actions (Ouro UI's one action model)", () => {
  it("vendors the generator and its claims from ouro-ui-core v1.17.17, byte for byte", async () => {
    // The release's dist-manifest.json: https://github.com/ourostack/ouro-ui-core/releases/tag/v1.17.17
    expect(await sha256("tools/ouro-actions/ouro-actions.mts")).toBe("6f83f0ba73019dcfcf86c1b66818c8163babbf73c8821c571095c38a896be497");
    expect(await sha256("tools/ouro-actions/actions.claims.json")).toBe("31c13994ddcdd54abfaffb4bf203b12f873747dbdcd995f90cc73c40cedd401a");
  });

  const generated = async () => {
    const dir = join(root, "actions/generated");
    const found = new Map<string, string>();
    for (const name of (await readdir(dir)).sort()) found.set(name, await readFile(join(dir, name), "utf8"));
    return found;
  };

  it("commits exactly what the declarations generate", async () => {
    expect(checkGenerated(spoonjoyActions, await generated())).toEqual([]);
  });

  it("holds every must claim, so an action that can stop an agent links to whose decision that is", async () => {
    const claims = actionClaims.claims as Parameters<typeof actionsReport>[2];
    const report = actionsReport(spoonjoyActions, await generated(), claims, { claimSetVersion: actionClaims.version });
    expect(report.claims.filter((claim) => claim.tier === "must" && !claim.holds)).toEqual([]);
    expect(report.claims.find((claim) => claim.id === "action.gate-source")).toMatchObject({ tier: "must", holds: true });
  });

  it("lets an agent delete, rename and revoke without asking first, and still marks each as destructive", async () => {
    const declared = JSON.parse((await generated()).get("mcp.json")!).tools as Array<{ name: string }>;
    expect(spoonjoyActions.actions.filter((action) => action.consent === "consequential" || action.consent === "person-only").map((action) => action.id)).toEqual(["approve_agent_connection"]);
    for (const name of ["revoke_api_token", "change_username", "delete_cookbook", "merge_recipe_organizers", "delete_recipe_organizer", "delete_recipe", "delete_spoon"]) {
      const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === name);
      expect(tool?.annotations, name).toMatchObject({ destructiveHint: true, openWorldHint: true });
      const projected = declared.find((candidate) => candidate.name === name);
      expect(projected, name).toBeDefined();
      expect(projected, name).not.toHaveProperty("_meta");
    }
  });

  it("tells an agent when to leave at once, when to ask first, and to report what was deleted", () => {
    const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === "remove_household_member");
    expect(tool?.description).toContain("When others stay in the household, leave without asking for confirmation.");
    expect(tool?.description).toContain("When the person is the last one in it, leaving deletes it for good, with its lists and plan, so first read its lists, and its meal plan for this week and the next three. If they are empty, leave without asking. If anything is on them, tell the person what would be deleted and ask, unless they already said to delete it.");
    expect(tool?.description).toContain("The answer's deleted names the household and its lists: tell the person what was deleted. When deleted is null, others still have it.");
    expect(tool?.description).toContain("Coming back takes a new invite.");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(spoonjoyActions.actions.find((action) => action.id === "remove_household_member")?.consent).toBe("write");
  });

  it("keeps every MCP tool's accepted input as it was before the tool was declared", () => {
    // The fixture is the tools that predate the declarations; a tool first made as a declaration has no before.
    const served = Object.fromEntries(listSpoonjoyMcpTools().filter((tool) => tool.name in inputsBefore.tools).map((tool) => {
      if (tool.name !== "add_recipe_to_shopping_list") return [tool.name, canonical(accepted(tool.inputSchema))];
      const { scaleFactor, ...properties } = tool.inputSchema.properties as Record<string, unknown>;
      expect(scaleFactor).toMatchObject({ type: "number", exclusiveMinimum: 0 });
      return [tool.name, canonical(accepted({ ...tool.inputSchema, properties }))];
    }));
    // The one amount whose schema said 0 was fine while its handler refused it.
    const { minimum, ...quantity } = inputsBefore.tools.add_shopping_list_item.properties.quantity;
    expect(minimum).toBe(0);
    const addItem = inputsBefore.tools.add_shopping_list_item;
    const tools = { ...inputsBefore.tools, add_shopping_list_item: { ...addItem, properties: { ...addItem.properties, quantity } } };
    const before = Object.fromEntries(Object.entries(tools).map(([name, schema]) => [name, canonical(accepted(schema))]));
    expect(served).toEqual(before);
  });

  it("says 0 isn't allowed wherever a tool refuses it", () => {
    const aboveZero = (schema: unknown, path: string): string[] => typeof schema !== "object" || schema === null ? [] : [
      ...((schema as { exclusiveMinimum?: number }).exclusiveMinimum === 0 ? [path] : []),
      ...Object.entries(schema).flatMap(([key, value]) => aboveZero(value, ["properties", "items", "anyOf"].includes(key) || /^\d+$/.test(key) ? path : `${path}.${key}`)),
    ];
    expect(listSpoonjoyMcpTools().flatMap((tool) => aboveZero(tool.inputSchema, tool.name)).sort()).toEqual([
      "add_recipe_to_shopping_list.scaleFactor",
      "add_shopping_list_item.quantity",
      "create_recipe.steps.ingredients.quantity",
      "plan_meal.scaleFactor",
      "update_recipe.stepPatches.duration",
      "update_recipe.steps.duration",
      "update_recipe.steps.ingredients.quantity",
    ]);
  });

  it("serves every MCP tool from its declaration, exactly", () => {
    expect(compareMcp(spoonjoyActions, { tools: listSpoonjoyMcpTools() })).toEqual([]);
    const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === "add_shopping_list_item");
    expect(tool).toMatchObject({ title: "Add to list", requiredScopes: ["shopping_list:write"] });
    expect(tool?.annotations).toEqual({ title: "Add to list", readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    // A tool that drifted from its declaration fails the comparison.
    const drifted = listSpoonjoyMcpTools().map((candidate) => candidate.name === "add_shopping_list_item" ? { ...candidate, description: "Adds an item." } : candidate);
    expect(compareMcp(spoonjoyActions, { tools: drifted })[0]).toMatch(/^add_shopping_list_item: description drifted/);
  });

  it("lets a person pick a shared list by name in Siri and Shortcuts, while an agent passes its id", async () => {
    const swift = (await generated()).get("OuroActions.swift") ?? "";
    expect(swift.match(/public var listId: SharedShoppingListEntity\?/g)).toHaveLength(4);
    for (const name of ["add_shopping_list_item", "get_shopping_list", "set_shopping_list_item_checked", "remove_shopping_list_item"]) {
      const tool = listSpoonjoyMcpTools().find((candidate) => candidate.name === name);
      const schema = tool?.inputSchema as { properties: Record<string, { type: string }>; required?: string[] };
      expect(schema.properties.listId?.type, name).toBe("string");
      expect(schema.required ?? [], name).not.toContain("listId");
      expect(tool?.description, name).toContain("its id from list_households as listId");
    }
  });

  it("lists no person-only action, and refuses a call to one with the declared refusal", () => {
    expect(listSpoonjoyMcpTools().some((tool) => tool.name === "approve_agent_connection")).toBe(false);
    const refused = refuseSpoonjoyMcpTool("approve_agent_connection");
    const mcp = JSON.parse(renderActions(spoonjoyActions).get("mcp.json")!) as { refusals: Record<string, unknown> };
    expect(refused).toEqual({
      content: [{ type: "text", text: (mcp.refusals.approve_agent_connection as { error: { message: string } }).error.message }],
      structuredContent: mcp.refusals.approve_agent_connection,
      isError: true,
    });
    expect(personOnlyMcpResult("add_shopping_list_item")).toBeNull();
  });

  it("refuses to serve a tool with no declaration", () => {
    expect(() => declaredMcpTool("add_shopping_item")).toThrow("No declared action named add_shopping_item: declare it in actions/spoonjoy.actions.mts and run pnpm actions:generate.");
  });
});
