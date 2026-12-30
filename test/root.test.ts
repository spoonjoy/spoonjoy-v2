import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { links, meta } from "~/root";

// Layout and App need React Router's framework context to render, so these read the source. The
// iPhone dock journey (e2e/journeys/dock.mobile.journey.ts) checks the rendered page on QA.
describe("root.tsx safe area and dock clearance", () => {
  const source = readFileSync("app/root.tsx", "utf8");

  it("shows Safari's Smart App Banner, opening the app on the page being read where it can", () => {
    // test/lib/app-store.test.ts covers which pages get which banner.
    expect(source).toContain("const appBanner = smartAppBannerContent(location.pathname, location.search);");
    expect(source).toContain('{appBanner ? <meta name="apple-itunes-app" content={appBanner} /> : null}');
  });

  it("sets viewport-fit=cover so iOS reports its safe-area insets", () => {
    expect(source).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />');
  });

  it("leaves the phone tab bar's clearance to HX TabBar, which reserves it below the page", () => {
    expect(source).not.toMatch(/<main[^>]*pb-\[/);
  });

  it("marks the document hydrated from Layout, which wraps App and the error boundary alike", () => {
    expect(source).toMatch(/export function Layout\([^)]*\) \{[^}]*\n  useHydratedMark\(\);\n  return \(\n    <html/);
  });

  it("holds early presses before the first thing on the page that can be pressed", () => {
    const body = source.slice(source.indexOf("<body"));
    expect(body.indexOf("(${EARLY_PRESSES_BOOTSTRAP})(window);")).toBeGreaterThan(0);
    expect(body.indexOf("(${EARLY_PRESSES_BOOTSTRAP})(window);")).toBeLessThan(body.indexOf("<SkipLink />"));
  });

  it("renders Ouro UI's popups last in <main>, in App and the error boundary alike", () => {
    expect(source).toContain("<OuroProvider linkComponent={OuroRouterLink} portalContainer={popups}>");
    expect(source).toContain("<PopupLayerContext.Provider value={popups}>");
    expect(source.match(/<PopupLayer \/>\n\s*<\/main>/g)).toHaveLength(2);
    expect(source.match(/^\s*<main\b/gm)).toHaveLength(2);
  });

  it("puts no stacking context or vertical clip around the popups, so they show whole over the bars", () => {
    expect(source).not.toMatch(/sj-app-shell[^"]*\bisolate\b/);
    const css = readFileSync("app/styles/tailwind.css", "utf8");
    const main = css.match(/\.sj-desktop-surface,\n\.sj-mobile-surface \{([^}]*)\}/)?.[1];
    expect(main).toContain("overflow-x: clip;");
    expect(main).toContain("display: flow-root;");
    expect(main).not.toMatch(/isolation|overflow:|overflow-y|transform|filter|contain/);
  });
});

describe("root.tsx site footer and X-ray", () => {
  const source = readFileSync("app/root.tsx", "utf8");

  it("puts the footer after <main>, before the phone tab bar and its room at the end of the page", () => {
    const shell = source.slice(source.indexOf('<div className="sj-app-shell'));
    expect(shell).toMatch(/<\/main>\n\s*<SiteFooter \/>\n\s*<\/div>\n\s*<MobileNav /);
  });

  it("wraps the whole app in one X-ray, at the running commit, so every page can open it", () => {
    expect(source).toContain("<XrayProvider sourceSha={sourceSha}>");
    expect(source.match(/<Inspector\b/g)).toBeNull();
  });

  it("hides the footer in cook mode, the full-screen view", () => {
    const css = readFileSync("app/styles/tailwind.css", "utf8");
    expect(css).toMatch(/body:has\(#cook\) \.sj-site-footer[^{]*\{\s*display: none;/);
  });
});

describe("root.tsx meta()", () => {
  it("returns the plain brand title as the document default", () => {
    expect(meta()).toEqual([{ title: "Spoonjoy" }]);
  });
});

describe("root.tsx links()", () => {
  it("includes the manifest.webmanifest link", () => {
    const result = links();
    expect(result).toContainEqual(
      expect.objectContaining({ rel: "manifest", href: "/manifest.webmanifest" }),
    );
  });

  it("preloads the fonts pages draw first, so text doesn't move when they arrive", () => {
    const fonts = links().filter((link) => link.rel === "preload");
    expect(fonts).toHaveLength(5);
    for (const font of fonts) {
      expect(font).toMatchObject({ as: "font", type: "font/woff2", crossOrigin: "anonymous", href: expect.stringMatching(/-latin.*\.woff2/) });
    }
  });

  it("loads every Fraunces weight the type roles set, down to sj-type-instruction's 400", () => {
    // Fraunces is one variable face per unicode range, each covering the same weight range.
    const range = /font-family: 'Fraunces';\s*font-style: normal;\s*font-weight: (\d+) (\d+);/.exec(
      readFileSync("app/styles/fonts.css", "utf8"),
    );
    expect(range).not.toBeNull();
    const [min, max] = [Number(range![1]), Number(range![2])];
    const css = readFileSync("app/styles/tailwind.css", "utf8");
    const weights = Array.from(
      css.matchAll(/@utility sj-type-[a-z]+ \{[^}]*font-family: var\(--font-sj-display\);[^}]*font-weight: (\d+);/g),
      (match) => Number(match[1]),
    );
    expect(weights).toContain(400);
    for (const weight of weights) {
      expect(weight).toBeGreaterThanOrEqual(min);
      expect(weight).toBeLessThanOrEqual(max);
    }
  });

  it("uses a square favicon, so services that force a square don't squash the mark", () => {
    const result = links();
    expect(result).toContainEqual(expect.objectContaining({ rel: "icon", href: "/favicon.svg" }));
    expect(result).not.toContainEqual(expect.objectContaining({ rel: "icon", href: "/logos/sj_black.svg" }));
    const svg = readFileSync("public/favicon.svg", "utf8");
    const [, , w, h] = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg)!.slice(1).map(Number);
    expect(w).toBe(h);
    const ico = readFileSync("public/favicon.ico");
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
  });

  it("gives iOS a PNG touch icon, the app's own, since it ignores an SVG one", () => {
    const result = links();
    expect(result).toContainEqual({ rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" });
    const png = readFileSync("public/apple-touch-icon.png");
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([180, 180]);
  });
});
