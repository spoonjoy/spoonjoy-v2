import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function readProjectFile(path: string) {
  return readFileSync(resolve(__dirname, "..", "..", path), "utf8");
}

describe("kitchen navigation design language", () => {
  it("documents the signed-in kitchen drawers and search posture", () => {
    const designLanguage = readProjectFile("docs/design-language.md");

    for (const marker of [
      "Main Kitchen Navigation",
      "`Kitchen` -> `/`",
      "`Recipes` -> `/recipes`",
      "The phone tab bar is navigation only and the same on every page",
      "Back means back",
      "`My Recipes` -> `/my-recipes`",
      "`Saved Recipes` -> `/saved-recipes`",
      "`Cookbooks` -> `/cookbooks`",
      "`Shopping List` -> `/shopping-list`",
      "`Chefs` -> `/chefs`",
      "`Search` -> `/search`",
      "Saved Recipes are recipes saved through cookbooks owned by the signed-in cook",
      "Global search stays at `/search`",
      "personal drawer filters are local filters",
      "`Mine`, `Saved` and `Everyone`",
      "table of contents"
    ]) {
      expect(designLanguage).toContain(marker);
    }

    expect(designLanguage).not.toContain("Recently Updated\" lead");
    expect(designLanguage).not.toContain("RecipeLead");
    expect(designLanguage).not.toContain("Latest from the kitchen");
    expect(designLanguage).not.toContain("On the Counter");
    expect(designLanguage).not.toContain("Pantry drawer");
  });

  // The Apple app copies this list and checks its own navigation names against it, so it follows the links people see.
  it("lists every place the signed-in desktop bar and phone tab bar link to", () => {
    const designLanguage = readProjectFile("docs/design-language.md");
    const section = designLanguage.split("### Main Kitchen Navigation")[1]?.split(/\n### /)[0] ?? "";
    const documented = new Map(
      [...section.matchAll(/^- `([^`]+)` -> `(\/[^`]*)`/gm)].map(([, name, route]): [string, string] => [route, name]),
    );
    const links = (path: string, list: string) => {
      const source = readProjectFile(path);
      const items = source.slice(source.indexOf(`const ${list}`)).split("];")[0];
      return [...items.matchAll(/\{ label: "([^"]+)", href: "([^"]+)"/g)].map(([, label, href]) => ({ label, href }));
    };
    const bar = links("app/components/navigation/app-navbar.tsx", "signedInLinks");
    const tabs = links("app/components/navigation/mobile-nav.tsx", "signedInTabs");
    expect(bar.length).toBeGreaterThan(0);
    expect(tabs.length).toBeGreaterThan(0);

    for (const { label, href } of bar) {
      const name = documented.get(href);
      expect(name, `the desktop bar links to ${href}, which Main Kitchen Navigation doesn't list`).toBeDefined();
      if (name !== label) {
        expect(section, `the desktop bar calls ${name} ${label} without saying so`).toContain(`\`${label}\` for ${name}`);
      }
    }

    const names = tabs.map(({ label }) => `\`${label}\``);
    const count = ["no", "one", "two", "three", "four", "five", "six", "seven"][names.length];
    expect(section).toContain(`Signed in it holds ${count} equal tabs, ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]},`);
  });
});
