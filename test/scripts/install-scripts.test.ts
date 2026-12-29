import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const PREBUILDS = join(dirname(createRequire(import.meta.url).resolve("better-sqlite3")), "..", "prebuilds");
const ELF = "7f454c46";
const MACH_O = "cffaedfe";

// better-sqlite3's install script downloads Node's headers from nodejs.org and then compiles nothing,
// because the package ships its binaries. A dropped download failed the whole install (#1744).
describe("the packages' install scripts", () => {
  it("are all off, so nodejs.org can't fail an install", () => {
    const { allowBuilds } = parse(readFileSync("pnpm-workspace.yaml", "utf8")) as { allowBuilds: Record<string, boolean> };

    expect(allowBuilds).toHaveProperty("better-sqlite3", false);
    expect(Object.entries(allowBuilds).filter(([, allowed]) => allowed)).toEqual([]);
  });

  it("leave better-sqlite3 a binary that opens a database here", () => {
    const db = new Database(":memory:");

    expect(db.prepare("select 1 + 1 as two").get()).toEqual({ two: 2 });
    db.close();
  });

  // Each binary's header names its system and its processor.
  it.each([
    ["linux-x64", ELF, 18, 0x3e],
    ["linux-arm64", ELF, 18, 0xb7],
    ["darwin-x64", MACH_O, 4, 0x07],
    ["darwin-arm64", MACH_O, 4, 0x0c],
  ] as const)("leave better-sqlite3 a binary built for %s", (host, format, at, processor) => {
    const binary = readFileSync(join(PREBUILDS, `${host}.node`));

    expect(binary.toString("hex", 0, 4)).toBe(format);
    expect(binary[at]).toBe(processor);
  });
});
