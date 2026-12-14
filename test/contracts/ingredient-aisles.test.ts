// The ingredient aisle rules as data, for clients that can't run this TypeScript.
//
// spoonjoy-apple keeps a copy of test/fixtures/native-contracts/ingredient-aisles.json and checks
// its own classifier against every case in it, so a cook sees the same aisle for an ingredient on
// the web and in the app ("chicken stock" is Pantry on both). The cases are what
// inferIngredientAffordance answers here, so a rule change here fails this test until the fixture
// is refreshed, and then fails spoonjoy-apple's copy check until the app follows:
//
//   SPOONJOY_WRITE_NATIVE_CONTRACTS=1 pnpm vitest run test/contracts/ingredient-aisles.test.ts
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CATEGORY_LABELS,
  FROZEN_RULE,
  ICON_LABELS,
  KEYWORD_RULES,
  inferIngredientAffordance,
} from "~/lib/ingredient-affordances";

const FIXTURE = path.join(__dirname, "..", "fixtures", "native-contracts", "ingredient-aisles.json");

// Names a cook writes that each test one part of the matching: the head noun wins, plurals on the
// last word, whole words only, case, notes in parentheses and after a comma, and Frozen first.
const EXTRA_CASES = [
  "chicken stock",
  "chicken stock, low sodium",
  "Lemon (zested)",
  "garlic powder",
  "unsalted butter",
  "extra-virgin olive oil",
  "jasmine rice",
  "red bell pepper",
  "black peppercorns",
  "lemons",
  "tomatoes",
  "berries",
  "eggs",
  "eggplants",
  "pecans",
  "frozen peas",
  "vanilla ice cream",
  "  Black Beans  ",
  "crème fraîche",
  "dragon fruit",
  "",
];

function contract() {
  const names = [...new Set([...KEYWORD_RULES.flatMap((rule) => rule.keywords), ...FROZEN_RULE.keywords, ...EXTRA_CASES])];
  return {
    $comment: "Spoonjoy's ingredient aisles, from spoonjoy-v2 app/lib/ingredient-affordances.ts. Lower-case the name, drop notes in parentheses and anything after the first comma, and split it into words of letters, digits, apostrophes and hyphens. A name with the word frozen, or ice cream, is Frozen. Otherwise each keyword matches whole words, its last word also as a plural (s, es, or y to ies); a match that ends on the name's last word beats one that doesn't, then the longer keyword (in characters) wins, then the earlier rule. No match is Other with the package icon. Every case is what the web answers.",
    categories: CATEGORY_LABELS,
    icons: ICON_LABELS,
    frozen: FROZEN_RULE,
    rules: KEYWORD_RULES,
    cases: names.map((name) => {
      const { categoryKey, iconKey } = inferIngredientAffordance(name);
      return { name, categoryKey, iconKey };
    }),
  };
}

describe("ingredient aisle contract", () => {
  it("matches the committed copy spoonjoy-apple checks its aisles against", () => {
    const actual = `${JSON.stringify(contract(), null, 2)}\n`;
    if (process.env.SPOONJOY_WRITE_NATIVE_CONTRACTS === "1") fs.writeFileSync(FIXTURE, actual);

    expect(fs.readFileSync(FIXTURE, "utf8"), "Run SPOONJOY_WRITE_NATIVE_CONTRACTS=1 pnpm vitest run test/contracts/ingredient-aisles.test.ts").toBe(actual);
  });

  it("puts chicken stock in the pantry, by its head noun", () => {
    expect(contract().cases).toContainEqual({ name: "chicken stock", categoryKey: "pantry", iconKey: "droplets" });
  });
});
