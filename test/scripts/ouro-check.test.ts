import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";
import { get, main, readFindings, routeOf, SERVED, SITE } from "../../scripts/ouro-check.mjs";

const finding = (page: string, gated = true) => ({ rule: "overlap", page, gated });
const gh = vi.fn();
const log = vi.fn();
const liveSites = { findPages: vi.fn(), configFor: vi.fn(), report: vi.fn() };
let folder: string;

beforeEach(() => {
  vi.resetAllMocks();
  folder = mkdtempSync(join(tmpdir(), "ouro-check-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

describe("the daily Ouro check of a local build", () => {
  it.each([
    ["no waivers", undefined],
    ["the repository's waivers", '{"waive":{}}'],
  ])("prints the served app's pages and writes the config, with %s", async (_, waivers) => {
    const [waiversFile, config] = [join(folder, "ouro-check.json"), join(folder, "config.json")];
    if (waivers) writeFileSync(waiversFile, waivers);
    liveSites.findPages.mockResolvedValue(["http://localhost:8787/", "http://localhost:8787/recipes"]);
    liveSites.configFor.mockReturnValue({ waive: { "/missing": {} } });

    await main(["pages", config], { liveSites, gh, waiversFile, log });

    expect(liveSites.findPages).toHaveBeenCalledWith(SERVED, { get, others: [] });
    expect(liveSites.configFor).toHaveBeenCalledWith(SERVED, waivers);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ waive: { "/missing": {} } });
    expect(log).toHaveBeenCalledWith("http://localhost:8787/ http://localhost:8787/recipes");
  });

  it("reports the gated findings by route, so a seeded row's new id is not a new finding", async () => {
    const file = join(folder, "report.json");
    writeFileSync(file, JSON.stringify({ findings: [finding("/recipes/cm1"), finding("/", false)] }));
    liveSites.report.mockReturnValue("issue #1");

    await main(["report", file, "https://example.com/run"], { liveSites, gh, log });

    expect(liveSites.report).toHaveBeenCalledWith(SITE, [finding("/recipes/:id")], "https://example.com/run", gh);
    expect(log).toHaveBeenCalledWith("issue #1");
  });

  it("fails without a report, so a check that could not run never closes the issue", async () => {
    await expect(main(["report", join(folder, "none.json"), "https://example.com/run"], { liveSites, gh, log })).rejects.toThrow("ENOENT");
    expect(liveSites.report).not.toHaveBeenCalled();
  });

  it.each([[[]], [["pages"]], [["report", "report.json"]]])("refuses %j", async (argv) => {
    await expect(main(argv, { liveSites, gh })).rejects.toThrow("usage: ouro-check.mjs");
  });

  it("names a seeded row by its route and leaves other pages alone", () => {
    expect(["/recipes/cm1", "/cookbooks/cm2", "http://localhost:8787/users/chef", "/recipes", "/terms"].map(routeOf))
      .toEqual(["/recipes/:id", "/cookbooks/:id", "/users/:id", "/recipes", "/terms"]);
    expect(readFindings(JSON.stringify({ findings: [] }))).toEqual([]);
  });

  it("reads a page's address and HTML, and nothing from one that isn't found", async () => {
    const answer = new Response("<p>Hi</p>");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer).mockResolvedValueOnce(new Response("", { status: 404 })));
    expect(await get("http://localhost:8787/")).toEqual({ url: answer.url, html: "<p>Hi</p>" });
    expect(await get("http://localhost:8787/none")).toBeNull();
  });
});

describe("the Ouro Check workflow", () => {
  const source = readFileSync(".github/workflows/ouro-check.yml", "utf8");
  const workflow = parseDocument(source).toJS() as { on: Record<string, unknown>; jobs: { check: { steps: { env?: Record<string, string> }[] } } };

  it("runs daily and by hand", () => {
    expect(Object.keys(workflow.on)).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("checks only the build it serves, never the live site, and gives the token to the issue step alone", () => {
    expect(source.replace(/^#.*$/gm, "")).not.toContain("spoonjoy.app");
    expect(SERVED.url).toBe("http://localhost:8787/");
    expect(workflow.jobs.check.steps.filter((step) => step.env?.GH_TOKEN)).toHaveLength(1);
  });
});
