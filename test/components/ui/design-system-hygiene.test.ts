import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createElement } from "react";
import type { Root } from "postcss";
import { render, screen } from "@testing-library/react";
import { Button } from "~/components/ouro/button/button";
import { APP_CSS } from "../../styles/theme-css";

const APP_AND_STORY_FILES = [
  "app/components",
  "app/routes",
  "stories",
];

function readSourceFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf-8");
}

const NATIVE_SQUIRCLE = "(corner-shape: squircle)";
const SQUIRCLE_FALLBACK = "(not (corner-shape: squircle)) and (clip-path: shape(from 0 0, close))";
const CARD_CORNERS = ["--sq-tl", "--sq-tr", "--sq-br", "--sq-bl"];
const NO_NATIVE_SQUIRCLE = "the card has no corner-shape: squircle where the engine draws one";
const CORNERS_MISS_RADIUS = "the card's four fallback corners don't take its radius";
const NO_CURVED_CLIP = "the fallback card isn't clipped by its own curved --sq-clip";

/**
 * What keeps the counter card from being a squircle, read from the parsed CSS rather than its text, so the order Ouro
 * writes its declarations in doesn't matter. Only the card's own rule directly in each @supports branch counts, not a
 * pseudo-element, an :is() or :where() form, or a rule nested in a container query.
 */
function counterCardSquircleProblems(root: Root): string[] {
  const native: Map<string, string>[] = [];
  const fallback: Map<string, string>[] = [];
  root.walkAtRules("supports", (supports) => {
    const branch = supports.params === NATIVE_SQUIRCLE ? native : supports.params === SQUIRCLE_FALLBACK ? fallback : null;
    supports.each((node) => {
      if (!branch || node.type !== "rule" || node.selector !== ".sj-counter-card") return;
      const declarations = new Map<string, string>();
      node.each((child) => {
        if (child.type === "decl") declarations.set(child.prop, child.value);
      });
      branch.push(declarations);
    });
  });
  // A corner takes the card's radius directly, or through an --sq-r the same rule sets to it.
  const takesRadius = (rule: Map<string, string>, corner: string) =>
    rule.get(corner) === "var(--ouro-sq-r)" || (rule.get(corner) === "var(--sq-r)" && rule.get("--sq-r") === "var(--ouro-sq-r)");
  // Its corners are cubic curves, placed from the last point (curve by) or in the box (curve to); without them the clip is a rectangle.
  const clipsWithCurves = (rule: Map<string, string>) =>
    /^shape\(nonzero from -9999px -9999px\b.*\bcurve (?:by|to) /.test(rule.get("--sq-clip") ?? "") && rule.get("clip-path") === "var(--sq-clip)";

  const problems: string[] = [];
  if (!native.some((rule) => rule.get("corner-shape") === "squircle")) problems.push(NO_NATIVE_SQUIRCLE);
  if (!fallback.some((rule) => CARD_CORNERS.every((corner) => takesRadius(rule, corner)))) problems.push(CORNERS_MISS_RADIUS);
  if (!fallback.some(clipsWithCurves)) problems.push(NO_CURVED_CLIP);
  return problems;
}

function listTextFiles(dirs: string[]): string[] {
  const found: string[] = [];

  function walk(relativeDir: string) {
    for (const entry of readdirSync(resolve(process.cwd(), relativeDir))) {
      const relativePath = `${relativeDir}/${entry}`;
      const stat = statSync(resolve(process.cwd(), relativePath));
      if (stat.isDirectory()) {
        walk(relativePath);
      } else if (/\.(tsx?|jsx?)$/.test(entry)) {
        found.push(relativePath);
      }
    }
  }

  dirs.forEach(walk);
  return found;
}

// Every file the HX CLI installs from the release the record names, whatever its extension or folder:
// components, lib modules, specs, the census and source-rule kits and the claims checker.
const installed = JSON.parse(readSourceFile(".github/ouro-hx-installed.json")) as {
  tag: string;
  tagCommit: string;
  files: Record<string, string>;
};
const installedFiles = Object.keys(installed.files).sort();
// Spoonjoy's own files inside the folders HX installs into.
const SPOONJOY_FILES_IN_HX_FOLDERS = ["e2e/ouro-census/census.baseline.json"];
const HX_FOLDERS = ["app/components/ouro", "app/lib/ouro", "e2e/ouro", "e2e/ouro-census"];
const publishedPaths = new Set(installedFiles);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
// The CLI rewrites HX's registry aliases to the app's in quoted module paths; this reverses only that, so a comment
// that names an alias in prose keeps its words.
const normalizedRegistrySource = (source: string) => source
  .replace(/(["'`])~\/(components|lib)\/ouro\//g, "$1@/registry/ouro/$2/ouro/");
function listAllFiles(dirs: string[]): string[] {
  const found: string[] = [];
  function walk(relativeDir: string) {
    for (const entry of readdirSync(resolve(process.cwd(), relativeDir))) {
      const relativePath = `${relativeDir}/${entry}`;
      if (statSync(resolve(process.cwd(), relativePath)).isDirectory()) walk(relativePath);
      else found.push(relativePath);
    }
  }
  dirs.forEach(walk);
  return found;
}
function hasAppTrackingViolation(file: string, source: string) {
  return !publishedPaths.has(file) && source.includes("tracking-[-");
}

describe("Spoonjoy UI design-system hygiene", () => {
  it("does not ship or hide the retired Catalyst source directory", () => {
    expect(existsSync(resolve(process.cwd(), "app/components/ui"))).toBe(false);
  });
  it("does not ship an app-owned Button wrapper", () => {
    expect(existsSync(resolve(process.cwd(), "app/components/button.tsx"))).toBe(false);
  });
  it("pins every file the HX CLI installed, in every folder and of every type, to the tag's bytes", () => {
    // Any release: Ouro Current moves the record and the files together, so the test checks the record's shape and
    // that every file still has the bytes the record names, not one tag.
    expect(installed.tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(installed.tagCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(installedFiles.length).toBeGreaterThan(0);
    const actual = Object.fromEntries(installedFiles.map((file) => [
      file,
      existsSync(resolve(process.cwd(), file)) ? sha256(normalizedRegistrySource(readSourceFile(file))) : null,
    ]));
    expect(actual).toEqual(installed.files);
  });

  it("keeps no unpinned file in the folders HX installs into", () => {
    const unpinned = listAllFiles(HX_FOLDERS)
      .filter((file) => !publishedPaths.has(file) && !SPOONJOY_FILES_IN_HX_FOLDERS.includes(file));
    expect(unpinned).toEqual([]);
  });

  it("rejects prohibited app-authored tracking even under a registry-looking prefix", () => {
    const source = '<h1 className="tracking-[-0.5em]">App copy</h1>';
    expect(hasAppTrackingViolation("app/components/heading.tsx", source)).toBe(true);
    expect(hasAppTrackingViolation("stories/App.stories.tsx", source)).toBe(true);
    expect(hasAppTrackingViolation("app/components/ouro/unpublished-app-copy.tsx", source)).toBe(true);
    expect(hasAppTrackingViolation("app/routes/recipes.tsx", '<h1 className="tracking-normal">Copy</h1>')).toBe(false);
  });
  it("uses one text link, Ouro UI's, outside the exact published inventory", () => {
    // The retired TextLink looked different: tomato and semibold rather than the
    // released Link's primary colour and normal weight.
    const offenders = listTextFiles(APP_AND_STORY_FILES)
      .filter((file) => !publishedPaths.has(file))
      .filter((file) => /\bTextLink\b/.test(readSourceFile(file)));

    expect(offenders).toEqual([]);
  });

  it("spaces an Ouro UI field from its siblings with a gap, not a margin", () => {
    // Stopgap for the Ouro UI defect "a field's root sets m-0, which beats the margin space-y and
    // space-x put on children": the field touches what follows it. Remove with the fix (v0.8.0).
    const field = /^<(TextField|TextArea|Field|Select|Fieldset)\b/;
    const indentOf = (line: string) => line.length - line.trimStart().length;
    const offenders: string[] = [];

    for (const file of listTextFiles(APP_AND_STORY_FILES)) {
      if (publishedPaths.has(file)) continue;
      const lines = readSourceFile(file).split("\n");
      lines.forEach((line, index) => {
        if (!/className=.*\bspace-[xy]-\d/.test(line)) return;
        // The element's direct children are the lines one step deeper, up to its closing tag.
        for (let next = index + 1; next < lines.length; next += 1) {
          const child = lines[next];
          if (child.trim() === "") continue;
          if (indentOf(child) <= indentOf(line)) break;
          if (indentOf(child) === indentOf(line) + 2 && field.test(child.trim())) {
            offenders.push(`${file}:${next + 1}`);
          }
        }
      });
    }

    expect(offenders).toEqual([]);
  });

  it("keeps button chrome flat enough to avoid doubled-button artifacts", () => {
    render(createElement(Button, { children: "Flat action" }));
    const button = screen.getByRole("button", { name: "Flat action" });
    expect(button).toHaveAttribute("data-ouro", "button");
    expect(button.className).not.toMatch(/0_10px_24px|linear-gradient|(?:^|\s)shadow(?:-|\s)/);
  });

  it("does not use negative letter spacing in app or story UI", () => {
    // App-authored typography keeps its rule. Published Heading's tighter large
    // type is intentional (design-feel Type rule16), with exact provenance checked above.
    const offenders = listTextFiles(APP_AND_STORY_FILES)
      .filter((filePath) => hasAppTrackingViolation(filePath, readSourceFile(filePath)));

    expect(offenders).toEqual([]);
  });

  it("does not use stale large-radius utility classes in app or story UI", () => {
    const staleRadiusPattern =
      /rounded-(?:lg|xl|2xl|3xl|md)|rounded-\[(?:1rem|1\.25rem|1\.6rem|2rem)\]|calc\(var\(--radius/;
    // Ouro UI (app/components/ouro) is installed from its registry and keeps Tailwind's radius
    // names; tailwind.css derives those radii from Spoonjoy's control radius instead.
    const offenders = listTextFiles(APP_AND_STORY_FILES)
      .filter((filePath) => !publishedPaths.has(filePath))
      .filter((filePath) => staleRadiusPattern.test(readSourceFile(filePath)));

    expect(offenders).toEqual([]);
  });

  it("derives Ouro UI's radii from Spoonjoy's control radius", () => {
    // ouro-base's rules, in tailwind.css or in the file it imports (test/styles/theme-css.ts).
    const css = APP_CSS;

    expect(css).toContain("--radius: var(--sj-radius-control);");
    expect(css).toContain("--radius-xl: calc(var(--radius) * var(--ouro-radius-scale, 1) * 1.4);");
    // Ouro UI v1.3.506 retired the Safari factor: a corner is its full radius in every engine, and
    // squircleCorners() draws the squircle where the engine has no corner-shape.
    expect(css).not.toContain("--ouro-corner-fallback");
  });

  it("draws every squircle in the build, with Ouro UI's squircleCorners() after Tailwind in the PostCSS plugins", async () => {
    // Without it, an engine with no corner-shape (WebKit, Safari) gets plain round corners
    // (Ouro UI UPGRADING, "After v1.3.506 (squircles)"). postcss.config.js is the one PostCSS config
    // every Vite build here reads: the app, Storybook and the Storybook tests.
    const { default: config } = (await import("../../../postcss.config.js")) as {
      default: { plugins: { postcssPlugin?: string }[] };
    };
    const names = config.plugins.map((plugin) => plugin.postcssPlugin);
    expect(names).toEqual(["@tailwindcss/postcss", "autoprefixer", "ouro-squircle-corners"]);
    expect(readSourceFile("vite.config.ts")).not.toMatch(/\bpostcss\s*:/);
    expect(readSourceFile(".storybook/vite.config.ts")).not.toMatch(/\bpostcss\s*:/);
  });

  it("gives the counter card corner-shape: squircle, and a squircle clip-path where the engine has none", async () => {
    const { default: postcss } = await import("postcss");
    const { squircleCorners } = await import("~/lib/ouro/squircle-corners");
    const card = /\.sj-counter-card \{[^}]*\}/.exec(readSourceFile("app/styles/tailwind.css"))?.[0];
    expect(card).toBeDefined();
    const out = postcss([squircleCorners()]).process(card!, { from: undefined }).css;
    const problems = (css: string) => counterCardSquircleProblems(postcss.parse(css));

    expect(problems(out)).toEqual([]);
    // Each check fails when what it reads breaks: the radius wiring, the curves, or the clip's tie to the card.
    expect(problems(out.replaceAll("var(--ouro-sq-r)", "var(--sq-unset)"))).toEqual([CORNERS_MISS_RADIUS]);
    expect(problems(out.replace(/curve (?:by|to) /g, "line to "))).toEqual([NO_CURVED_CLIP]);
    expect(problems(out.replaceAll("clip-path: var(--sq-clip)", "clip-path: var(--sq-elsewhere)"))).toEqual([NO_CURVED_CLIP]);
    const clipOnPseudo = postcss.parse(out);
    clipOnPseudo.walkRules(".sj-counter-card", (rule) => {
      if (rule.some((child) => child.type === "decl" && child.prop === "--sq-clip")) rule.selector = ".sj-counter-card::before";
    });
    expect(counterCardSquircleProblems(clipOnPseudo)).toEqual([NO_CURVED_CLIP]);
  });

  it("keeps page mastheads from stacking a top rule under the desktop nav", () => {
    const css = readSourceFile("app/styles/tailwind.css");
    const kitchenRoute = readSourceFile("app/routes/_index.tsx");

    expect(css).not.toContain("border-block:");
    expect(css).toContain("border-bottom: 1px solid var(--sj-border-strong)");
    expect(kitchenRoute).not.toContain("border-y border-[var(--sj-border-strong)] py-7");
  });

  it("keeps Tailwind source discovery scoped to product UI files", () => {
    const css = readSourceFile("app/styles/tailwind.css");

    expect(css).toContain('@import "tailwindcss" source(none);');
    expect(css).toContain('@source "../**/*.{js,jsx,ts,tsx}";');
    expect(css).toContain('@source "../../stories/**/*.{js,jsx,ts,tsx,mdx}";');
    expect(css).not.toContain('@source "../../stories";');
  });

  it("keeps form and settings sections from echoing adjacent header rules", () => {
    const css = readSourceFile("app/styles/tailwind.css");
    const cookbookPage = readSourceFile("app/components/cookbook/page.tsx");
    const shoppingList = readSourceFile("app/routes/shopping-list.tsx");
    const stepNew = readSourceFile("app/routes/recipes.$id.steps.new.tsx");

    expect(css).not.toContain(".sj-form-section {\n  border");
    expect(cookbookPage).not.toMatch(/\bborder(?:-[\w[\]()-]+)?\b/);
    expect(cookbookPage).not.toContain("SettingsPanel");
    expect(shoppingList).not.toContain('<header className="border-b border-[var(--sj-border-strong)] pb-6">');
    expect(stepNew).not.toContain("Step Number:");
  });

  it("does not duplicate row dividers inside sj-list-ruled containers", () => {
    const offenders = listTextFiles(["app"]).flatMap((filePath) => {
      const content = readSourceFile(filePath);
      const findings: string[] = [];
      let searchFrom = 0;

      while (true) {
        const index = content.indexOf("sj-list-ruled", searchFrom);
        if (index === -1) break;
        const nearbyMarkup = content.slice(index, index + 900);
        if (nearbyMarkup.includes("border-b border-[var(--sj-border)]")) {
          findings.push(filePath);
        }
        searchFrom = index + "sj-list-ruled".length;
      }

      return findings;
    });

    expect([...new Set(offenders)]).toEqual([]);
  });
});
