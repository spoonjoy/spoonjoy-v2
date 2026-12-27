// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { migratedSqliteD1 } from "../helpers/migrated-sqlite";

type Step = { env?: Record<string, string>; run?: string };
type Job = { needs?: string; environment?: string; steps: Step[] };
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };

const workflow = parseDocument(readFileSync(".github/workflows/household-owners.yml", "utf8")).toJS() as Workflow;
const { guard, count } = workflow.jobs;

describe("Household Owners workflow", () => {
  it("runs only by hand and only from main's code, with the credentials in one step", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(count.needs).toBe("guard");
    expect(count.environment).toBe("production");
    expect(guard.steps[0].run).toContain('"$GITHUB_REF" != "refs/heads/main"');
    expect(count.steps.filter(({ env }) => env?.CLOUDFLARE_API_TOKEN !== undefined)).toEqual([count.steps.at(-1)]);
  });

  it("counts the households with people in them and no owner, and only reads", () => {
    // The shell takes the quotes apart as the runner's does; the SQL is wrangler's last argument.
    const sql = execFileSync("bash", ["-c", `pnpm() { printf %s "\${@: -1}"; }\n${count.steps.at(-1)!.run}`], { encoding: "utf8" });
    const { sqlite, close } = migratedSqliteD1();
    const statement = sqlite.prepare(sql);
    expect(statement.readonly).toBe(true);
    expect(statement.get()).toEqual({ withoutOwner: 0 });
    for (const id of ["ann", "ben"]) sqlite.prepare(`INSERT INTO "User" ("id", "email", "username") VALUES (?, ?, ?)`).run(id, `${id}@example.com`, id);
    for (const [household, annRole] of [["owned", "owner"], ["ownerless", "member"]]) {
      sqlite.prepare(`INSERT INTO "Household" ("id", "name") VALUES (?, ?)`).run(household, household);
      const join = sqlite.prepare(`INSERT INTO "HouseholdMember" ("householdId", "userId", "role") VALUES (?, ?, ?)`);
      join.run(household, "ann", annRole);
      join.run(household, "ben", "viewer");
    }
    expect(statement.get()).toEqual({ withoutOwner: 1 });
    close();
  });
});
