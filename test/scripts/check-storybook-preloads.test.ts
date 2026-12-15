import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entryPreloaders, main, storybookEntry } from "../../scripts/check-storybook-preloads.mjs";

const ENTRY = "iframe-B_m-7N7f.js";
const dirs: string[] = [];

/** A built Storybook: iframe.html running the entry, and assets/ holding `chunks`. */
function built(chunks: Record<string, string>, iframe = `<script type="module" crossorigin src="./assets/${ENTRY}"></script>`) {
  const dir = mkdtempSync(join(tmpdir(), "storybook-preloads-"));
  dirs.push(dir);
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "iframe.html"), `<!doctype html><head>${iframe}<link rel="modulepreload" crossorigin href="./assets/preload-helper-PPVm8Dsz.js"></head>`);
  for (const [name, text] of Object.entries(chunks)) writeFileSync(join(dir, "assets", name), text);
  return dir;
}

/** A chunk whose dynamic imports preload `deps`, as Vite writes them. */
const chunk = (...lists: string[][]) =>
  lists.map((deps) => `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[${deps.map((d) => `"${d}"`).join(",")}])))=>i.map(i=>d[i]);`).join("\n");

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("scripts/check-storybook-preloads.mjs", () => {
  it("reads the entry from the module script iframe.html runs", () => {
    expect(storybookEntry(built({}))).toBe(ENTRY);
    expect(() => storybookEntry(built({}, '<script src="./assets/other.js"></script>'))).toThrow("loads no ./assets/iframe-*.js module script");
  });

  it("finds each chunk whose preload list names the entry, in any of its lists, and only those", () => {
    const dir = built({
      [ENTRY]: chunk(["./Introduction-D7fQBXjI.js", "./blocks-CdAT8soD.js"]),
      "blocks-CdAT8soD.js": chunk(["./syntaxhighlighter-ED5Y7EFY.js"], [`./${ENTRY}`, "./preload-helper-PPVm8Dsz.js", "./iframe-BgUhOg8g.css"]),
      "sheet-lazy-Cq3x9Kd1.js": chunk([`assets/${ENTRY}`]),
      "dialog.stories-CIHY6jQS.js": chunk(["./sheet-lazy-Cq3x9Kd1.js", "./iframe-other1.js"]),
      "plain-Ab12Cd34.js": "export const plain = 1;",
      "iframe-BgUhOg8g.css": `m.f=["./${ENTRY}"]`,
    });
    expect(entryPreloaders(dir)).toEqual({ entry: ENTRY, chunks: ["blocks-CdAT8soD.js", "sheet-lazy-Cq3x9Kd1.js"] });
  });

  it("fails a build with chunks that preload the entry, passes one without, and asks for the directory", () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    expect(main([built({ "a-11111111.js": chunk([`./${ENTRY}`]) })], { log })).toBe(1);
    expect(lines.splice(0)).toEqual([
      expect.stringMatching(/\/assets\/a-11111111\.js preloads the entry iframe-B_m-7N7f\.js, which iframe\.html already runs\.$/),
      "Storybook preloads: 1 chunk preloads the entry iframe-B_m-7N7f.js.",
    ]);
    expect(main([built({ "a-11111111.js": chunk([`./${ENTRY}`]), "b-22222222.js": chunk([`./${ENTRY}`]) })], { log })).toBe(1);
    expect(lines.splice(0).at(-1)).toBe("Storybook preloads: 2 chunks preload the entry iframe-B_m-7N7f.js.");
    expect(main([built({ "a-11111111.js": chunk(["./b-22222222.js"]) })], { log })).toBe(0);
    expect(lines.splice(0)).toEqual(["Storybook preloads: 0 chunks preload the entry iframe-B_m-7N7f.js."]);
    expect(main([], { log })).toBe(2);
    expect(lines).toEqual(["usage: node scripts/check-storybook-preloads.mjs <built Storybook directory>"]);
  });

  it("prints to the console when no log is given", () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(main([])).toBe(2);
      expect(print).toHaveBeenCalledWith("usage: node scripts/check-storybook-preloads.mjs <built Storybook directory>");
    } finally {
      print.mockRestore();
    }
  });
});
