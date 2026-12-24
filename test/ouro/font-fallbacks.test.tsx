// Text is drawn in a system font until its web font arrives. When the two differ in width, lines wrap differently and
// the page jumps: a cookbook's title and photo did, on some loads (#1206). So each web font has a stand-in scaled to it.
import "~/styles/fonts.css";
import { afterEach, describe, expect, it } from "vitest";

// The stand-ins are fitted in Chromium on macOS. Letter widths differ by up to 6% on Linux, most in WebKit; a stand-in
// whose system font is missing falls to monospace, which is far wider than that.
const WORDS = "Italian Favorites Quick Weeknight Dinners Party Appetizers Classic Margherita Pizza Preheat the oven and stir gently until the rice is creamy";
const FONTS = [
  ["--font-sj-display", "Fraunces", [400, 600, 700], 40],
  ["--font-sj-body", "Source Serif 4", [400, 600, 700], 16],
  ["--font-sj-ui", "IBM Plex Sans Condensed", [300, 400, 500, 600, 700], 16],
] as const;

afterEach(() => document.body.replaceChildren());

function box(family: string, weight: number, size: number) {
  const span = document.createElement("span");
  span.style.cssText = `position:absolute;white-space:pre;line-height:normal;font:${weight} ${size}px ${family}`;
  span.textContent = WORDS;
  document.body.append(span);
  return span.getBoundingClientRect();
}

describe("a web font's stand-in", () => {
  for (const [token, family, weights, size] of FONTS) {
    it(`comes right after ${family}, and takes the same room at every weight`, async () => {
      expect(getComputedStyle(document.documentElement).getPropertyValue(token)).toContain(`"${family}", "${family} Fallback",`);
      for (const weight of weights) {
        await document.fonts.load(`${weight} ${size}px "${family}"`, WORDS);
        await document.fonts.load(`${weight} ${size}px "${family} Fallback"`, WORDS);
        const web = box(`"${family}"`, weight, size);
        const standIn = box(`"${family} Fallback", monospace`, weight, size);
        expect(Math.abs(standIn.width / web.width - 1), `${family} ${weight}: ${standIn.width}px against ${web.width}px`).toBeLessThan(0.07);
        expect(Math.abs(standIn.height - web.height), `${family} ${weight}: height`).toBeLessThanOrEqual(1);
      }
    });
  }
});
