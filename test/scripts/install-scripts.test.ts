import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// better-sqlite3's install script downloads Node's headers from nodejs.org and then compiles nothing,
// because the package ships its binaries. A dropped download failed the whole install (#1744).
describe("the packages' install scripts", () => {
  it("are all off, so an install needs nothing but the package registry", () => {
    const { allowBuilds } = parse(readFileSync("pnpm-workspace.yaml", "utf8")) as { allowBuilds: Record<string, boolean> };

    expect(allowBuilds).toHaveProperty("better-sqlite3", false);
    expect(Object.entries(allowBuilds).filter(([, allowed]) => allowed)).toEqual([]);
  });

  it.each(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"])("leave better-sqlite3 its own binary on %s", (host) => {
    const main = createRequire(import.meta.url).resolve("better-sqlite3");

    expect(existsSync(join(dirname(main), "..", "prebuilds", `${host}.node`))).toBe(true);
  });
});
