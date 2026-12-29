import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the refusals agents' tools give", () => {
  // A plain error, or an ApiAuthError with a 5xx status, reaches an agent as INTERNAL_ERROR_MESSAGE (app/lib/mcp/json-rpc.server.ts), so a refusal thrown as
  // one never tells the agent what to change. The tools' helpers throw plain errors too, so this reads only the tools.
  it("are SpoonjoyRefusals, never plain errors, wherever the tools are written", () => {
    const plain = readFileSync("app/lib/spoonjoy-api.server.ts", "utf8").split("\n")
      .flatMap((line, index) => /throw new (?:(?:Range|Type)?Error\(|ApiAuthError\(.*, 5\d\d\))/.test(line) ? [`${index + 1}: ${line.trim()}`] : []);
    expect(plain, "throw a SpoonjoyRefusal for anything the agent should be told").toEqual([]);
  });
});
