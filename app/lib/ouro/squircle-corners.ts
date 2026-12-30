import { squircleCorner, splitCornerRadii } from "./squircle-curve.ts";

export { squircleCorners };
export { squircleCornersDedupe };
export default squircleCorners;

interface Node {
  type: string;
  name?: string;
  params?: string;
  selector?: string;
  selectors?: string[];
  prop?: string;
  value?: string;
  important?: boolean;
  parent?: Node;
  nodes?: Node[];
  walkDecls?: (cb: (decl: Node) => void) => void;
  append: (node: object) => unknown;
  insertAfter?: (old: Node, node: object) => unknown;
  insertBefore?: (old: Node, node: object) => unknown;
  prepend: (node: object) => unknown;
  walkRules: (cb: (rule: Node) => void) => void;
}

const CLIP = "(clip-path: shape(from 0 0, close))";
const MISSING = `(not (corner-shape: squircle)) and ${CLIP}`;
const KEYS = ["tl", "tr", "br", "bl"] as const;
// Read left to right: `cornersOf` swaps each logical corner with its neighbour for right to left.
const LONGHANDS: Record<string, number> = {
  "border-top-left-radius": 0, "border-start-start-radius": 0,
  "border-top-right-radius": 1, "border-start-end-radius": 1,
  "border-bottom-right-radius": 2, "border-end-end-radius": 2,
  "border-bottom-left-radius": 3, "border-end-start-radius": 3,
};

/**
 * A PostCSS plugin that draws Ouro's squircle corners at build time, in engines without `corner-shape` (WebKit's WKWebView).
 * Where `corner-shape` exists it sets `corner-shape: squircle` instead.
 *
 * Use `squircle-stroke()` on the paint pseudo, inheriting the host's four `--sq-*` radii.
 * Set width with `--ouro-squircle-stroke-<side>`: top, right, bottom or left.
 * Stroke widths default to 1px and clamp between zero and half their axis; unset radii use zero.
 * @claim "Stroke widths default to 1px and clamp between zero and half their axis; unset radii use zero." scripts/squircle-stroke.test.mjs verify:testExists(scripts/squircle-stroke.test.mjs::squircle strokes preserve their painted contours)
 *
 * @example
 * // vite.config.ts: css: { postcss: { plugins: [squircleCorners()] } }
 * // CSS:
 * // .edge { position: relative; border-radius: var(--ouro-control-radius); }
 * // @supports not (corner-shape: squircle) {
 * //   .edge::after {
 * //     content: ""; position: absolute; inset: 0; pointer-events: none;
 * //     --sq-tl: inherit; --sq-tr: inherit; --sq-br: inherit; --sq-bl: inherit;
 * //     --ouro-squircle-stroke-bottom: 2px;
 * //     background: var(--border); clip-path: squircle-stroke();
 * //   }
 * // }
 *
 * It is the one way Ouro UI draws squircles where the engine lacks `corner-shape`: it needs no code in the page.
 */
function squircleCorners(): { postcssPlugin: string; OnceExit(root: unknown): void } {
  return {
    postcssPlugin: "ouro-squircle-corners",
    OnceExit(input: unknown) {
      const root = input as Node;
      // The elements whose own rules set an outline the ring's layer redraws: only those hide their native outline.
      const ringed = new Set<string>();
      let stroked = false;
      // The copies whose side depends on the element's direction, by rule: each direction's go in a rule of their own.
      const sided = new Map<Node, Record<Direction, Map<string, string>>>();
      root.walkDecls?.((decl) => {
        if (decl.value?.includes("squircle-stroke()")) {
          stroked = true;
          decl.value = decl.value.replaceAll("squircle-stroke()", strokePath());
          for (const [prop, value] of strokeVars()) decl.parent!.insertBefore!(decl, { prop, value });
        }
        if (decl.parent?.type !== "rule" || skipped(decl.parent)) return;
        const copies = mirrored(decl.prop!, decl.value!);
        const flipped = /^border-inline/.test(decl.prop!) ? new Map(mirrored(decl.prop!, decl.value!, true)) : null;
        let own = sided.get(decl.parent);
        if (flipped && copies.some(([prop, value]) => flipped.get(prop) !== value)) {
          if (!own) sided.set(decl.parent, (own = { ltr: new Map(), rtl: new Map() }));
          for (const [prop, value] of copies) if (flipped.get(prop) !== value) own.ltr.set(prop, value);
          for (const [prop, value] of flipped) if (!copies.some(([p, v]) => p === prop && v === value)) own.rtl.set(prop, value);
        }
        for (const [prop, value] of copies) {
          if (flipped && flipped.get(prop) !== value) continue;
          // A later declaration in the same rule wins, as it does for the border itself.
          own?.ltr.delete(prop);
          own?.rtl.delete(prop);
          decl.parent!.insertAfter!(decl, { prop, value });
          if (prop === "--sq-on" && value !== "0" && value !== "2") for (const s of decl.parent!.selectors ?? [decl.parent!.selector!]) { const subject = subjectOf(s); if (subject !== null) ringed.add(subject); }
        }
      });
      for (const [rule, own] of sided) {
        for (const direction of ["rtl", "ltr"] as const) {
          if (own[direction].size === 0) continue;
          const selector = (rule.selectors ?? [rule.selector!]).map((s) => inDirection(s, direction)).join(",");
          rule.parent!.insertAfter!(rule, { selector, nodes: [...own[direction]].map(([prop, value]) => ({ prop, value })) });
        }
      }
      const selectors = new Set<string>();
      const lone = new Set<string>();
      // Squared rules' selectors, which get only the native corner-shape.
      const native = new Set<string>();
      const nativeLone = new Set<string>();
      const fallbacks: Fallback[] = [];
      root.walkRules((rule) => {
        if (skipped(rule)) return;
        const ltr = cornersOf(rule);
        const rtl = cornersOf(rule, true);
        const corners = [...ltr, ...rtl];
        if (!corners.some((c) => c !== null && !isRound(c.value, rule))) {
          const own = (rule.nodes ?? []).some((d) => d.type === "decl" && d.prop === "corner-shape");
          // A rule that rounds every corner fully draws round in its own layer, so it beats ouro-base's squircle and preflight's alike.
          if (!own && corners.every((c) => c !== null && isRound(c.value, rule))) rule.append!({ prop: "corner-shape", value: "round" });
          return;
        }
        // A corner squared to 0 draws no curve, so only a rule with a squircle corner makes a fallback host: Tailwind's
        // preflight squares every button and input, and a fully round class on one of them must keep its own corners and
        // outline. A native engine still gets corner-shape there, so an element an app rounds inline draws a squircle.
        if (!corners.some((c) => c !== null && !isRound(c.value, rule) && !isSquare(c.value))) {
          for (const s of rule.selectors ?? [rule.selector!]) (vendorOnly(s) ? nativeLone : native).add(s);
          // The radius is written again because an earlier rule's fallback may share this one's block, after this rule.
          fallbacks.push(...fallbacksOf(rule, ltr, rtl));
          return;
        }
        fallbacks.push(...fallbacksOf(rule, ltr, rtl));
        for (const s of rule.selectors ?? [rule.selector!]) (vendorOnly(s) ? lone : selectors).add(s);
      });
      // A sheet that only squares corners writes its fallbacks too: the hosts it squares may be in another sheet of the same bundle.
      insertFallbacks(fallbacks);
      // A host that sets --sq-hold on itself holds its squircle by that share: only its own rule reads the variable, so every other host keeps the literal factor.
      // It also keeps the border layer's overlap at 1px: its held circle already sits closer to a capsule, so a radius-scaled seam would widen a translucent rim.
      const holds = new Map<Node, Set<string>>();
      root.walkRules((rule) => {
        if (skipped(rule) || !(rule.nodes ?? []).some((d) => d.type === "decl" && d.prop === "--sq-hold")) return;
        const set = holds.get(rule.parent!) ?? new Set<string>();
        for (const s of rule.selectors ?? [rule.selector!]) set.add(s);
        holds.set(rule.parent!, set);
      });
      for (const [parent, set] of holds) {
        const radius = ["tl", "tr", "br", "bl"].map((k) => held(`var(--sq-${k})`, "var(--sq-hold)")).join(" ");
        parent.append({ name: "supports", params: MISSING, nodes: [{ selector: [...set].join(","), nodes: [{ prop: "border-radius", value: radius }, { prop: "--sq-seam", value: "1px" }] }] });
      }
      if (selectors.size + lone.size + native.size + nativeLone.size === 0) {
        // A stroke alone still reads --sq-m, so it needs the property's initial value.
        if (stroked) root.prepend({ name: "property", params: "--sq-m", nodes: [{ prop: "syntax", value: '"<length-percentage>"' }, { prop: "inherits", value: "false" }, { prop: "initial-value", value: "50%" }] });
        return;
      }
      // A selector list is dropped whole by an engine that cannot parse one of its selectors (WebKit on ::-moz-color-swatch), so a vendor pseudo-element gets a rule of its own.
      const lists = [...(selectors.size ? [[...selectors].join(",\n")] : []), ...lone];
      const nativeOnly = [...native].filter((s) => !selectors.has(s));
      const nativeLists = [...(selectors.size + nativeOnly.length ? [[...selectors, ...nativeOnly].join(",\n")] : []), ...new Set([...lone, ...nativeLone])];
      const layer = {
        name: "layer",
        params: "squircle-corners",
        nodes: [
          { name: "supports", params: "(corner-shape: squircle)", nodes: nativeLists.map((selector) => ({ selector, nodes: [{ prop: "corner-shape", value: "squircle" }] })) },
          ...(lists.length === 0 ? [] : [{ name: "supports", params: MISSING, nodes: [
            // Opacity 0.9999 makes the host a transparency group, so its clip clips the border and ring layers once, with
            // no edge anti-aliased twice (a mask would also hide everything outside the border box). WebKit then paints
            // nothing a positioned descendant of a transformed element draws outside the host; Chromium does.
            ...lists.map((selector) => ({ selector, nodes: [
              ...KEYS.map((k) => ({ prop: `--sq-d-${k}`, value: held(`var(--sq-${k})`) })),
              { prop: "--sq-d", value: KEYS.map((k) => `var(--sq-d-${k})`).join(" ") },
              { prop: "--sq-clip", value: clipPath() }, { prop: "clip-path", value: "var(--sq-clip)" },
              { prop: "position", value: "relative" }, { prop: "isolation", value: "isolate" }, { prop: "opacity", value: "0.9999" },
            ] })),
            // Only an outline the plugin copied is redrawn by the ring's layer, so only a host that one of those rules selects hides
            // its own: an outline set anywhere else (inline, unprocessed CSS, the browser's focus ring) still draws.
            ...(ringed.size ? guarded(lists, "after", ringed.has("") ? "" : `:where(${[...ringed].join(", ")})`, [{ prop: "outline-color", value: "color-mix(in srgb, var(--sq-oc) calc(var(--sq-oi) * 100%), transparent)", important: true }]) : []),
            { name: "container", params: DRAWS_BORDER, nodes: layered(lists, "before", borderLayer()) },
            { name: "container", params: DRAWS_RING, nodes: layered(lists, "after", ringLayer()) },
            // The hosts' selectors, once, for the runtime that sizes their corners; a state pseudo-class would match a host only while it is in that state.
            ...(selectors.size ? [{ selector: ":root", nodes: [{ prop: "--sq-hosts", value: [...new Set([...selectors].filter(queryable).map((s) => s.replace(/(?<!\\):(?:hover|focus-visible|focus-within|focus|active)(?![\w-])/g, "")))].join(",") }] }] : []),
            ...(selectors.size ? [{ selector: `:is(${[...selectors].join(", ")}):is(${REPLACED}, ${SCROLLER}, ${CLIPPER})`, nodes: replacedHost() }] : []),
            ...(selectors.size ? [{ selector: `:is(${[...selectors].join(", ")}):is(${REPLACED}, ${SCROLLER}, ${CLIPPER}):focus-visible`, nodes: ringHost() }] : []),
          ] }]),
        ],
      };
      root.append(layer);
      if (lists.length === 0) {
        root.prepend({ name: "layer", params: "squircle-corners" });
        return;
      }
      for (const k of KEYS) root.prepend({ name: "property", params: `--sq-${k}`, nodes: [{ prop: "syntax", value: '"<length-percentage>"' }, { prop: "inherits", value: "false" }, { prop: "initial-value", value: "0px" }] });
      for (const [name, syntax, initial] of PROPERTIES) root.prepend({ name: "property", params: name, nodes: [{ prop: "syntax", value: syntax }, { prop: "inherits", value: "false" }, ...(initial ? [{ prop: "initial-value", value: initial }] : [])] });
      root.prepend({ name: "property", params: "--sq-notch", nodes: [{ prop: "syntax", value: '"*"' }, { prop: "inherits", value: "false" }] });
      root.prepend({ name: "layer", params: "squircle-corners" });
    },
  };
}

// The layers draw from the host's border and outline, which their pseudo-elements cannot read, so every rule that sets one also
// sets a copy the layers can: widths, offset, colours, and whether the style draws at all (Tailwind's via --tw-*-style).
const PROPERTIES: [string, string, string | null][] = [
  ["--sq-m", '"<length-percentage>"', "50%"],
  ["--sq-ow", '"<length>"', "0px"], ["--sq-oo", '"<length>"', "0px"], ["--sq-oi", '"<number>"', "0"], ["--sq-on", '"<number>"', "0"], ["--sq-tw-on", '"<number>"', "1"], ["--sq-oc", '"*"', null],
  ["--sq-wt", '"<length>"', "0px"], ["--sq-wr", '"<length>"', "0px"], ["--sq-wb", '"<length>"', "0px"], ["--sq-wl", '"<length>"', "0px"],
  ["--sq-bon", '"<number>"', "0"], ["--sq-tw-bon", '"<number>"', "1"], ["--sq-bc", '"*"', null],
];
const WIDTHS: Record<string, string> = { thin: "1px", medium: "3px", thick: "5px" };
const STYLES = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset|auto)$/;
// 0 draws nothing, 1 is solid, which the layers can draw, and 2 is any other style, which the host draws itself.
const on = (style: string, tw: string) => (/^var\(--tw-(outline|border)-style/.test(style) ? `var(${tw})` : /^(none|hidden)$/.test(style) ? "0" : /^solid$/.test(style) ? "1" : "2");
const sideNames = ["top", "right", "bottom", "left"];
// Each logical side's physical ones, start first, read left to right.
const LOGICAL: Record<string, number[]> = { inline: [3, 1], block: [0, 2], "inline-start": [3], "inline-end": [1], "block-start": [0], "block-end": [2] };

type Direction = "ltr" | "rtl";

/**
 * A selector that matches only in one direction, at the specificity it had. The test goes on the element,
 * before any pseudo-element. The direction is the one `dir` sets; CSS `direction` alone doesn't change it.
 * It's written as `:nth-child(n of :dir())`, which matches what `:dir()` does, because a default Vite build's minifier
 * turns a plain `:dir()` into a test of `lang`, which misses a `dir` that differs from the language.
 */
function inDirection(selector: string, direction: Direction): string {
  let at = selector.length;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === "\\") i++;
    else if (quote) quote = ch === quote ? "" : quote;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === ":" && /^:(?::|(?:before|after|first-line|first-letter)(?![\w-]))/.test(selector.slice(i))) {
      at = i;
      break;
    }
  }
  return `${selector.slice(0, at)}:where(:nth-child(n of :dir(${direction})))${selector.slice(at)}`;
}

// The copies one declaration sets, if it sets an outline or a border, for an element that reads left to right or, with `rtl`, right to left.
function mirrored(prop: string, value: string, rtl = false): [string, string][] {
  const logical = (where: string) => LOGICAL[where]!.map((i) => (rtl && i % 2 ? 4 - i : i));
  const v = value.trim();
  if (prop === "--tw-outline-style") return [["--sq-tw-on", on(v, "")]];
  if (prop === "--tw-border-style") return [["--sq-tw-bon", on(v, "")]];
  if (prop === "outline-width") return [["--sq-ow", WIDTHS[v] ?? v]];
  if (prop === "outline-offset") return [["--sq-oo", v], ["--sq-oi", /^(-|calc\(.*\* *-1\))/.test(v) ? "1" : "0"]];
  if (prop === "outline-color") return [["--sq-oc", v]];
  if (prop === "outline-style") return [["--sq-on", on(v, "--sq-tw-on")]];
  if (prop === "outline") {
    const out: [string, string][] = [];
    const colour: string[] = [];
    for (const token of splitCornerRadii(v)) {
      if (STYLES.test(token) || token.startsWith("var(--tw-outline-style")) out.push(["--sq-on", on(token, "--sq-tw-on")]);
      else if (WIDTHS[token] || /^(-?[\d.]+[a-z%]*|calc\(.*)$/.test(token)) out.push(["--sq-ow", WIDTHS[token] ?? token]);
      else colour.push(token);
    }
    if (!out.some(([p]) => p === "--sq-on")) out.push(["--sq-on", "0"]);
    if (colour.length) out.push(["--sq-oc", colour.join(" ")]);
    return out;
  }
  const side = /^border(?:-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?-(width|style|color)$/.exec(prop);
  if (side) {
    const [, where, what] = side;
    const sides = !where ? [0, 1, 2, 3] : sideNames.includes(where) ? [sideNames.indexOf(where)] : logical(where);
    if (what === "style") return [["--sq-bon", on(v.split(/\s+/)[0]!, "--sq-tw-bon")]];
    if (what === "color") return where ? [] : [["--sq-bc", v]];
    const parts = splitCornerRadii(v).map((w) => WIDTHS[w] ?? w);
    const [a, b = a, c = a, d = b] = parts;
    const all = [a, b, c, d];
    return sides.map((i) => [`--sq-w${"trbl"[i]}`, where && !sideNames.includes(where) && sides.length === 2 ? parts[sides.indexOf(i)] ?? a! : where ? a! : all[i]!]);
  }
  const shorthand = /^border(?:-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?$/.exec(prop);
  if (shorthand) {
    const where = shorthand[1];
    const sides = !where ? [0, 1, 2, 3] : sideNames.includes(where) ? [sideNames.indexOf(where)] : logical(where);
    const out: [string, string][] = [];
    const colour: string[] = [];
    let width = "3px";
    for (const token of splitCornerRadii(v)) {
      if (STYLES.test(token) || token.startsWith("var(--tw-border-style")) out.push(["--sq-bon", on(token, "--sq-tw-bon")]);
      else if (WIDTHS[token] || /^(-?[\d.]+[a-z%]*|calc\(.*)$/.test(token)) width = WIDTHS[token] ?? token;
      else colour.push(token);
    }
    if (!out.length) out.push(["--sq-bon", "0"]);
    // One side's style is that side's alone: a side drawn with none is a side of width 0, and its style leaves the others be.
    if (where) {
      const drawn = out[0]![1] !== "0";
      out.splice(0, out.length, ...(drawn ? [["--sq-bon", out[0]![1]] as [string, string]] : []));
      if (!drawn) width = "0px";
    }
    for (const i of sides) out.push([`--sq-w${"trbl"[i]}`, width]);
    if (colour.length && prop === "border") out.push(["--sq-bc", colour.join(" ")]);
    return out;
  }
  return [];
}

/**
 * A layer's rule on the host selectors' pseudo-element. Its copies of the host's values are important, because this plugin's
 * cascade layer comes first, and Tailwind's preflight, which resets the pseudo-elements' borders, would otherwise win.
 */
function layered(lists: string[], pseudo: "before" | "after", layer: object[]): object[] {
  const nodes = [...["--sq-tl", "--sq-tr", "--sq-br", "--sq-bl", ...PROPERTIES.map(([name]) => name)].map((prop) => ({ prop, value: "inherit", important: true })), ...layer];
  return guarded(lists, pseudo, `::${pseudo}`, nodes);
}

/**
 * A rule on the host selectors whose element leaves `pseudo` to the plugin. An element whose own classes style that
 * pseudo-element (an avatar's initials, a current-page bar, a hit area) keeps it, and keeps its own border or outline too.
 * @claim "An element whose own classes style that pseudo-element (an avatar's initials, a current-page bar, a hit area) keeps it, and keeps its own border or outline too." scripts/squircle-corners.test.mjs verify:testExists(scripts/squircle-corners.test.mjs::squircle corners: a rounded rule gets a sibling that records its radii and shrinks its own, and one --sq-clip shape in the lowest layer, which and the fallback clip)
 */
function guarded(lists: string[], pseudo: "before" | "after", suffix: string, nodes: object[]): object[] {
  return lists.flatMap((list) => {
    const own = splitSelectors(list).filter((s) => !/::|:(before|after|first-line|first-letter|marker|placeholder|selection|backdrop)\b/.test(s));
    // One guard for the whole list, not one a selector, keeps the layer's size close to the list's own.
    // The ring's layer reaches outside the box, where a host that clips its overflow would cut it off.
    const away = pseudo === "after" ? `${SCROLLER}, ${CLIPPER}` : SCROLLER;
    return own.length ? [{ selector: `:where(${own.join(", ")}):not([class*="${pseudo}:"], [class*="::${pseudo}"], ${away})${suffix}`, nodes }] : [];
  });
}

/**
 * The element a selector picks, as its last compound without pseudo-classes (`.a:focus-visible` is `.a`, and a bare
 * `:focus-visible` is ""), or null for a pseudo-element's selector.
 */
// Whether `querySelectorAll` can take the selector: no pseudo-element, and no pseudo-class outside the structural ones. One selector it rejects voids the whole list.
function queryable(selector: string): boolean {
  if (selector.includes("::")) return false;
  const bare = selector.replace(/\\[\s\S]/g, "").replace(/\[[^\]]*\]/g, "");
  return [...bare.matchAll(/:([\w-]+)/g)].every((m) => /^(?:is|where|has|not|first-child|last-child|hover|focus|focus-visible|focus-within|active)$/.test(m[1]!));
}

function subjectOf(selector: string): string | null {
  if (/::|:(before|after|first-line|first-letter|marker|placeholder|selection|backdrop)\b/.test(selector)) return null;
  let start = 0, depth = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch!)) start = i + 1;
  }
  let out = "";
  for (let i = start; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === "\\") { out += ch + (selector[i + 1] ?? ""); i++; continue; }
    if (ch === "[") { const end = matchingClose(selector, i, "[", "]"); if (end < 0) return null; out += selector.slice(i, end + 1); i = end; continue; }
    if (ch === ":") {
      let j = i + 1;
      while (j < selector.length && /[\w-]/.test(selector[j]!)) j++;
      if (selector[j] === "(") { i = matchingClose(selector, j, "(", ")"); if (i < 0) return null; } else i = j - 1;
      continue;
    }
    out += ch;
  }
  return out.trim();
}

interface CssAsset { type: string; fileName: string; source: string | Uint8Array }

/**
 * A Vite plugin that collapses duplicate `squircleCorners()` output within a built CSS file.
 * Vite's PostCSS pipeline runs `squircleCorners()` once per source CSS file, so a chunk that bundles several source
 * files ends up with a `@layer squircle-corners` carrying a separately-computed copy of the shared boilerplate per
 * source file. The copies are identical (`clipPath()` reads just custom properties), so this merges them into one
 * pair of rules per chunk, after Vite has decided chunking, since an earlier merge could not see the final chunks.
 *
 * @example
 * // vite.config.ts: plugins: [squircleCornersDedupe()], css: { postcss: { plugins: [squircleCorners()] } }
 *
 * Add it beside `squircleCorners()` in a Vite build (not Storybook's dev server, which emits no bundle to dedupe).
 */
function squircleCornersDedupe(): { name: string; apply: "build"; generateBundle(options: unknown, bundle: Record<string, CssAsset>): void } {
  return {
    name: "ouro-squircle-corners-dedupe",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== "asset" || !file.fileName.endsWith(".css") || typeof file.source !== "string") continue;
        file.source = dedupeSquircleCss(file.source);
      }
    },
  };
}

// Finds the index of the character that closes the `open` at `openIndex`, honoring backslash escapes, or -1.
function matchingClose(css: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < css.length; i++) {
    const ch = css[i];
    if (ch === "\\") { i++; continue; }
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// Splits a selector list on its top-level commas, skipping escaped characters, quoted strings and the commas inside :is(), [] and similar.
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let quote = "";
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "\\") { i++; continue; }
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) { out.push(list.slice(start, i)); start = i + 1; }
  }
  out.push(list.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

// Merges adjacent `selectors{declBody}` rules that share one exact declBody, within one already-bundled span. A nested
// at-rule (the layers' @container) gathers every block with its prelude into one, deduped the same way.
function dedupeStyleRules(body: string): string {
  const order: string[] = [];
  const bySelectors = new Map<string, string[]>();
  const nested = new Map<string, string>();
  let i = 0;
  while (i < body.length) {
    const open = body.indexOf("{", i);
    if (open === -1) break;
    const close = matchingClose(body, open, "{", "}");
    if (close === -1) break;
    const selectorText = body.slice(i, open);
    const declBody = body.slice(open + 1, close);
    i = close + 1;
    const prelude = selectorText.trim().replace(/\s+/g, " ");
    if (prelude.startsWith("@")) {
      if (!nested.has(prelude)) { nested.set(prelude, ""); order.push(`\0${prelude}`); }
      nested.set(prelude, nested.get(prelude)! + declBody);
      continue;
    }
    let selectors = bySelectors.get(declBody);
    if (!selectors) { bySelectors.set(declBody, (selectors = [])); order.push(declBody); }
    selectors.push(...splitSelectors(selectorText));
  }
  return order.map((declBody) => {
    if (declBody.startsWith("\0")) return `${declBody.slice(1)}{${dedupeStyleRules(nested.get(declBody.slice(1))!)}}`;
    const seen = new Set<string>();
    const merged = bySelectors.get(declBody)!.filter((s) => (seen.has(s) ? false : (seen.add(s), true)));
    const shared = merged.filter((s) => !vendorOnly(s));
    return [...(shared.length ? [shared.join(",")] : []), ...merged.filter(vendorOnly)].map((list) => `${list}{${declBody}}`).join("");
  }).join("");
}

// Merges adjacent `@supports(params){...}` blocks that share one exact, whitespace-normalized params string, within
// one already-bundled span, and dedupes the style rules inside each merged group.
function dedupeSupportsGroups(layerBody: string): string {
  const order: string[] = [];
  const byParams = new Map<string, { raw: string; body: string }>();
  let i = 0;
  const marker = "@supports";
  while (i < layerBody.length) {
    const at = layerBody.indexOf(marker, i);
    if (at === -1) break;
    const open = layerBody.indexOf("{", at);
    if (open === -1) break;
    const raw = layerBody.slice(at + marker.length, open).trim();
    const close = matchingClose(layerBody, open, "{", "}");
    if (close === -1) break;
    const body = layerBody.slice(open + 1, close);
    const key = raw.replace(/\s+/g, " ");
    let group = byParams.get(key);
    if (!group) { byParams.set(key, (group = { raw, body: "" })); order.push(key); }
    group.body += body;
    i = close + 1;
  }
  return order.map((key) => {
    const group = byParams.get(key)!;
    return `@supports ${group.raw}{${dedupeStyleRules(group.body)}}`;
  }).join("");
}

/**
 * Merges `squircleCorners()`'s repeated boilerplate within one CSS string, working inside its own
 * `@layer squircle-corners` blocks, which hold rules from this plugin alone, so the cascade order of the rest of
 * the file stays as it was. A named CSS layer's content accumulates across its `@layer <name>{...}` blocks
 * wherever they sit, so folding the later blocks into the first one's spot keeps the same cascade.
 */
function dedupeSquircleCss(css: string): string {
  const marker = "@layer squircle-corners{";
  const spans: { start: number; end: number; body: string }[] = [];
  let i = 0;
  while (true) {
    const at = css.indexOf(marker, i);
    if (at === -1) break;
    const open = at + marker.length - 1;
    const close = matchingClose(css, open, "{", "}");
    if (close === -1) break;
    spans.push({ start: at, end: close + 1, body: css.slice(open + 1, close) });
    i = close + 1;
  }
  if (spans.length === 0) return css;
  const merged = dedupeSupportsGroups(spans.map((s) => s.body).join(""));
  let out = "";
  let cursor = 0;
  spans.forEach((span, index) => {
    out += css.slice(cursor, span.start);
    out += index === 0 ? `${marker}${merged}}` : "";
    cursor = span.end;
  });
  out += css.slice(cursor);
  return out;
}

// A selector that names one engine's pseudo-element or pseudo-class (::-moz-color-swatch, ::-webkit-slider-thumb,
// :-webkit-autofill), which the other engines cannot parse and so drop the whole list for.
function vendorOnly(selector: string): boolean {
  return /(?<!\\):{1,2}-(?:moz|ms|o|webkit)-/.test(selector);
}

function skipped(rule: Node): boolean {
  for (let p = rule.parent; p; p = p.parent) {
    if (p.type === "rule") return true;
    if (p.type === "atrule" && (/keyframes$/.test(p.name!) || p.name === "property" || p.name === "font-face" || /corner-shape|--corner-shape/.test(p.params ?? ""))) return true;
  }
  return false;
}

interface Fallback { rule: Node; selector: string; nodes: object[] }
interface Corner { value: string; important: boolean }

// A rule's fallback, or one for each direction when a start or end corner lands on a different side in each.
// A vendor selector gets one of its own, so an engine that can't parse it keeps the others.
function fallbacksOf(rule: Node, ltr: (Corner | null)[], rtl: (Corner | null)[]): Fallback[] {
  const all = rule.selectors ?? [rule.selector!];
  const shared = all.filter((s) => !vendorOnly(s));
  const lists = [...(shared.length ? [shared] : []), ...all.filter(vendorOnly).map((s) => [s])];
  if (ltr.every((c, i) => c?.value === rtl[i]?.value && c?.important === rtl[i]?.important)) return lists.map((list) => ({ rule, selector: list.join(","), nodes: cornerDecls(ltr, rule) }));
  return ([[ltr, "ltr"], [rtl, "rtl"]] as const).flatMap(([drawn, direction]) => lists.map((list) => ({
    rule,
    selector: list.map((s) => inDirection(s, direction)).join(","),
    nodes: cornerDecls(drawn, rule),
  })));
}

/**
 * What a fallback sets: only the corners its rule sets, so the others keep an earlier rule's.
 * A radius the corners share goes in --sq-r, to keep the CSS small. The corners still read their own variables, so a
 * later rule can change some and leave the rest. The radii they draw, --sq-d and --sq-d-*, come from the host's rule in the squircle-corners layer.
 * An important corner stays important, so a later ordinary rule can't clear the clip of a radius that still wins.
 * A round or square corner and a CSS-wide keyword such as inherit, which can't go in calc(), are written as they are.
 */
function cornerDecls(drawn: (Corner | null)[], rule: Node): object[] {
  const vars: object[] = [];
  const plain = (c: Corner) => isRound(c.value, rule) || isSquare(c.value);
  const first = drawn[0]!;
  const shared = first !== null && !plain(first) && !isWide(first.value) && drawn.every((c) => c?.value === first.value && c.important === first.important);
  if (shared) vars.push({ prop: "--sq-r", value: first.value, important: first.important });
  const radii = drawn.map((c, i) => {
    if (c === null) return null;
    vars.push({ prop: `--sq-${KEYS[i]}`, value: shared ? "var(--sq-r)" : plain(c) ? "0px" : c.value, important: c.important });
    return plain(c) || isWide(c.value) ? c.value : `var(--sq-d-${KEYS[i]})`;
  });
  const same = new Set(radii).size === 1;
  // A shorthand can't hold a keyword beside other values, leave a corner alone, or make only some corners important.
  if (drawn.every((c) => c !== null && c.important === drawn[0]!.important && (same || !isWide(c.value)))) return [...vars, { prop: "border-radius", value: same ? radii[0]! : radii.every((r, i) => r === `var(--sq-d-${KEYS[i]})`) ? "var(--sq-d)" : radii.join(" "), important: drawn[0]!.important }];
  return [...vars, ...radii.flatMap((value, i) => value === null ? [] : [{ prop: `border-${["top-left", "top-right", "bottom-right", "bottom-left"][i]}-radius`, value, important: drawn[i]!.important }])];
}

const isWide = (value: string) => /^(?:inherit|initial|unset|revert|revert-layer)$/i.test(value);

/**
 * Writes the fallbacks after their rules, so a later rule still wins. Neighbouring fallbacks share one @supports block, which
 * ends before a sibling that sets a corner without a fallback (a fully round class, or a media query holding one), because a
 * block placed after that sibling would beat it.
 *
 * @claim "Neighbouring fallbacks share one @supports block" scripts/squircle-corners.test.mjs verify:testExists(scripts/squircle-corners.test.mjs::squircle corners: neighbouring rules share one fallback block, in source order, after the last of them)
 * @claim "ends before a sibling that sets a corner without a fallback" scripts/squircle-corners.test.mjs verify:testExists(scripts/squircle-corners.test.mjs::squircle corners: a fallback stays ahead of a later rule or media query that sets a corner itself)
 */
function insertFallbacks(fallbacks: Fallback[]) {
  const byRule = new Map<Node, Fallback[]>();
  for (const fallback of fallbacks) byRule.set(fallback.rule, [...(byRule.get(fallback.rule) ?? []), fallback]);
  for (const parent of new Set(fallbacks.map(({ rule }) => rule.parent!))) {
    let block: { selector: string; nodes: object[] }[] = [];
    let last: Node | undefined;
    const flush = () => {
      if (last) parent.insertAfter!(last, { name: "supports", params: MISSING, nodes: block });
      block = [];
      last = undefined;
    };
    for (const child of [...(parent.nodes ?? [])]) {
      const own = byRule.get(child);
      if (own) {
        for (const { selector, nodes } of own) {
          const before = block.at(-1);
          if (before && !vendorOnly(before.selector) && !vendorOnly(selector) && JSON.stringify(before.nodes) === JSON.stringify(nodes)) before.selector += `,${selector}`;
          else block.push({ selector, nodes });
        }
        last = child;
      } else if (last && setsCorner(child)) flush();
    }
    flush();
  }
}

function setsCorner(node: Node): boolean {
  let found = false;
  node.walkDecls?.((decl) => { if (/^(?:border-.*radius|--sq-[tb][lr])$/.test(decl.prop!)) found = true; });
  return found;
}

// The four corners' radii as written (top-left, top-right, bottom-right, bottom-left), or null for a corner the rule leaves alone.
// Within the rule a later declaration wins, unless only the earlier one is important.
function cornersOf(rule: Node, rtl = false): (Corner | null)[] {
  const out: (Corner | null)[] = [null, null, null, null];
  for (const decl of rule.nodes ?? []) {
    if (decl.type !== "decl") continue;
    const value = decl.value!.trim();
    const important = decl.important === true;
    const set = (i: number, radius: string | undefined) => {
      if (important || !out[i]?.important) out[i] = radius === undefined ? null : { value: radius, important };
    };
    if (decl.prop === "border-radius" && !value.includes("/")) {
      const [a, b = a, c = a, d = b] = splitCornerRadii(value);
      [a, b, c, d].forEach((radius, i) => set(i, radius));
    } else if (decl.prop! in LONGHANDS) {
      const corner = LONGHANDS[decl.prop!]!;
      set(rtl && /-(start|end)-radius$/.test(decl.prop!) ? corner ^ 1 : corner, splitCornerRadii(value)[0]);
    }
  }
  return out;
}

const px = (v: string) => (/px$/.test(v) ? parseFloat(v) : /rem$/.test(v) ? parseFloat(v) * 16 : NaN);

/** Whether a radius squares its corner: `0`, `0px`, `0em`, `0rem` or `0%`. */
const isSquare = (value: string) => /^0(?:px|r?em|%)?$/.test(value.trim());

// Round by intent: a pill, a circle, half the box, half a height or width the same rule sets, or corner-shape: round.
function isRound(value: string, rule: Node): boolean {
  if (/infinity/.test(value) || (/%$/.test(value) && parseFloat(value) >= 50) || px(value) >= 999) return true;
  return (rule.nodes ?? []).some((d) => (d.prop === "corner-shape" && d.value === "round") || ((d.prop === "height" || d.prop === "width") && px(value) >= px(d.value!) / 2 - 0.5));
}

/** A length for the top, right, bottom and left sides. */
type Sides = [string, string, string, string];

/**
 * One closed squircle subpath round the host's border box, grown by `out` (a negative length shrinks it), in a box whose
 * edges sit `shift` outside the host's. A corner keeps its curve's centre: its box runs from `out` outside the edge to the
 * radius inside it, as an engine grows a squircle for an outline and shrinks it for a border's inner edge.
 */
function squircle(out: Sides, shift = "0px", start = "move to", reverse = false, stroke = false): string {
  const [top, right, bottom, left] = out;
  // Each corner as [key, its vertical side's growth, its horizontal side's growth, right?, bottom?, the order of its own axes].
  const corners = [["tl", left, top, false, false], ["tr", right, top, true, false], ["br", right, bottom, true, true], ["bl", left, bottom, false, true]] as const;
  // Terms that are zero are left out, which keeps the compiled clip short.
  const zero = (v: string) => v === "0px";
  const at = (offset: string, far: boolean) => {
    const terms = [...(zero(shift) ? [] : [shift]), ...(offset ? [offset] : [])];
    if (far) return `calc(${stroke ? "var(--sq-f)" : "100%"} - ${terms.join(" - ") || "0px"})`;
    return terms.length ? `calc(${terms.join(" + ")})` : "0px";
  };
  const points = corners.flatMap(([k, ex, ey, far, low], i) => {
    // A radius past half the box is drawn at half, as the engines scale radii that overlap (exact for a square box), and one
    // shrunk past zero is a square corner. Keeping 50% (minus shift on an inset layer) beside var(--sq-m) guarantees neither
    // axis ever crosses half the box even when --sq-m is stale or wider than an axis, and stops a host-sized --sq-m from
    // having shift subtracted off it.
    const radius = stroke ? `var(--sq-r-${k})` : `min(var(--sq-${k}, 0px), var(--sq-m), ${zero(shift) ? "50%" : `50% - ${shift}`})`;
    const axis = (grow: string, t: number) => {
      const size = zero(grow) ? radius : `max(0px, ${radius} + ${grow})`;
      const scaled = t === 0 ? "" : t === 1 ? size : `${t} * ${size}`;
      if (zero(grow)) return scaled && `(${scaled})`;
      return scaled ? `(${scaled} - ${grow})` : `(-1 * ${grow})`;
    };
    const corner = squircleCorner.map(([u, v]) => (i % 2 ? [v, u] : [u, v]) as [number, number]);
    return corner.map(([u, v]) => `${at(axis(ex, u), far)} ${at(axis(ey, v), low)}`);
  });
  // points holds four corners of seven points: a start, then two cubic segments of three.
  const order = reverse ? [0, 3, 2, 1] : [0, 1, 2, 3];
  const parts: string[] = [];
  for (const c of order) {
    const p = points.slice(c * 7, c * 7 + 7);
    if (reverse) p.reverse();
    parts.push(parts.length ? `line to ${p[0]}` : `${start} ${p[0]}`, `curve to ${p[3]} with ${p[1]} / ${p[2]}`, `curve to ${p[6]} with ${p[4]} / ${p[5]}`);
  }
  return [...parts, "close"].join(", ");
}

const uniform = (length: string): Sides => [length, length, length, length];
const negate = (sides: Sides): Sides => sides.map((s) => `(-1 * ${s})`) as Sides;
const BIG = "from -9999px -9999px, hline to calc(100% + 9999px), vline to calc(100% + 9999px), hline to -9999px, close";

/** The host's border widths and focus ring, as the mirrored custom properties carry them; a width whose style is unset counts for nothing. */
const BORDER: Sides = (["t", "r", "b", "l"] as const).map((s) => `(var(--sq-w${s}) * min(var(--sq-bon), 1))`) as Sides;
/** The border widths alone, for the border's layer, which shows only while the border's style draws. */
const DRAWN: Sides = (["t", "r", "b", "l"] as const).map((s) => `var(--sq-w${s})`) as Sides;
const RING_WIDTH = "(var(--sq-ow) * var(--sq-on))";
const RING_OUTER = `(var(--sq-oo) + ${RING_WIDTH})`;
/** How far the ring's layer reaches outside the host's border box: room for any ring Ouro draws. */
const REACH = "16px";

// Both contours share the far edge, radii and widths. Without ouro-base the edge stays at the full, unsnapped extent.
function strokeVars(): [string, string][] {
  return [
    ["--sq-f", "var(--ouro-sf, 100%)"],
    ...KEYS.map((k): [string, string] => [`--sq-r-${k}`, `min(var(--sq-${k}, 0px), var(--sq-m), 50%)`]),
    ...sideNames.map((side): [string, string] => [`--sq-s${side[0]}`, `calc(-1 * clamp(0px, var(--ouro-squircle-stroke-${side}, 1px), 50%))`]),
  ];
}

function strokePath(): string {
  const widths = sideNames.map((side) => `var(--sq-s${side[0]})`) as Sides;
  return `shape(evenodd ${squircle(uniform("0px"), "0px", "from", false, true)}, ${squircle(widths, "0px", "move to", false, true)})`;
}

// The host's clip, nonzero: everything outside its box (a shadow, an outline, overflow), the squircle inside it, and the focus
// ring's band, wound so a ring over the fill or outside the box adds rather than cancels. With no ring the band's two edges
// meet and cancel. --sq-notch is one more subpath an element may set (an avatar's presence dot); unset, it is an empty one. The
// caller reads this shape() back through --sq-clip: Chromium 149 to 157 drops every later rule when a shape() segment is a bare
// var(), and --sq-notch's fallback here is exactly that (ourostack/ouro-ui#3491).
function clipPath(): string {
  return [
    `shape(nonzero ${BIG}`, "move to 0 0, vline to 100%, hline to 100%, vline to 0, close",
    squircle(uniform("0px")), squircle(uniform(RING_OUTER)), squircle(uniform("var(--sq-oo)"), "0px", "move to", true),
    "var(--sq-notch, move to 0 0, close))",
  ].join(", ");
}

// A layer takes its pseudo-element only while the host draws what the layer finishes (a pseudo-element queries the element it
// belongs to), so a component's own ::before and ::after (an avatar's initials, a current-page bar) are left alone otherwise.
const DRAWS_BORDER = "style(--sq-bon: 1) and (not (style(--sq-wt: 0px) and style(--sq-wr: 0px) and style(--sq-wb: 0px) and style(--sq-wl: 0px)))";
const DRAWS_RING = "style(--sq-on: 1) and style(--sq-oi: 0) and (not style(--sq-ow: 0px))";

/** Replaced elements and SVG, which cannot carry the border and ring layers in a ::before or ::after. */
const REPLACED = "input, textarea, select, img, video, iframe, canvas, svg";
/**
 * A scroll container's pseudo-elements scroll with its content, and its overflow clips a ring outside its box, so it keeps its
 * own outline and border as a replaced element does. Tailwind's overflow classes name one.
 */
const SCROLLER = ["", "-x", "-y"].flatMap((axis) => ["auto", "scroll"].map((v) => `[class*="overflow${axis}-${v}"]`)).join(", ");
/**
 * A host that clips its overflow (Tailwind's hidden and clip overflow, truncate, line-clamp) would cut off a ring layer outside
 * its box, so it keeps its own outline, as a scroll container does; its border's layer sits inside the box and stays.
 */
const CLIPPER = [...["", "-x", "-y"].flatMap((axis) => ["hidden", "clip"].map((v) => `[class*="overflow${axis}-${v}"]`)), '[class*="truncate"]', '[class*="line-clamp-"]'].join(", ");
/**
 * How much of a squircle's radius a circle needs to hold it. A host is rounded by that circle and clipped to the squircle, so
 * its fill is exact and what follows its radius (a shadow, an inset shadow, a box-shadow ring) stays close to the squircle.
 */
const HOLDING = 0.55;
const held = (radius: string, hold: string = `${HOLDING}`) => `calc(${hold} * min(${radius}, 50%))`;

/**
 * A replaced element keeps its own outline and border, rounded by the circle that holds the squircle, and clips its box to the
 * squircle: its fill is exact, and its ring's and border's inner corners stay close to the squircle.
 */
function replacedHost(): object[] {
  return [
    { prop: "outline-color", value: "var(--sq-oc, currentColor)", important: true },
    { prop: "--sq-clip", value: `shape(nonzero ${BIG}, move to 0 0, vline to 100%, hline to 100%, vline to 0, close, ${squircle(uniform("0px"))}, var(--sq-notch, move to 0 0, close))` },
  ];
}

/**
 * A focused scroll container's, or clipping host's, native outline follows its radius, so the radius becomes half the squircle's: of the factors
 * measured, the circle whose ring sits closest to a squircle ring.
 */
function ringHost(): object[] {
  return [{ prop: "border-radius", value: KEYS.map((k) => `calc(0.5 * min(var(--sq-${k}), 50%))`).join(" "), important: true }];
}

/**
 * The host's padding box, from its rounded border's inner edge: the layer starts where that border stops, overlapping it by
 * seam(k) along the arcs (a host may override it with --sq-seam, as a state wash does so it is not painted twice there) so
 * the background cannot show between them, and stays inside the padding box, which an overflow: hidden host clips to.
 * Shrinking a circle's radius by s shifts its arc outward by (1 - cos θ) * s, which thins as the radius grows; scaling the
 * default seam with the corner radius (at least 1px) closes the subpixel anti-aliasing seam on larger controls such as Select.
 * @claim "Shrinking a circle's radius by s" scripts/squircle-corners.test.mjs verify:testExists(scripts/squircle-corners.test.mjs::squircle corners: the border layer's overlap with the padding box is --sq-seam, scaling with the corner radius by default, and a state wash mixes the state into the layer, and thins the overlap, only for a translucent outline border (bdw))
 */
function paddingBox(): string {
  const [t, r, b, l] = DRAWN;
  const seam = (k: string) => `var(--sq-seam, max(1px, 0.14 * min(var(--sq-${k}), 50%)))`;
  const inner = (k: string, side: string) => `max(0px, ${held(`var(--sq-${k})`)} - ${side} - ${seam(k)})`;
  const x = (offset: string, far: boolean) => (far ? `calc(100% - ${r} - ${offset})` : `calc(${l} + ${offset})`);
  const y = (offset: string, far: boolean) => (far ? `calc(100% - ${b} - ${offset})` : `calc(${t} + ${offset})`);
  const arc = (k: string, w: string, h: string) => `of ${inner(k, w)} ${inner(k, h)} cw`;
  return [
    `from ${x(inner("tl", l), false)} ${y("0px", false)}`,
    `hline to ${x(inner("tr", r), true)}`, `arc to ${x("0px", true)} ${y(inner("tr", t), false)} ${arc("tr", r, t)}`,
    `vline to ${y(inner("br", b), true)}`, `arc to ${x(inner("br", r), true)} ${y("0px", true)} ${arc("br", r, b)}`,
    `hline to ${x(inner("bl", l), false)}`, `arc to ${x("0px", false)} ${y(inner("bl", b), true)} ${arc("bl", l, b)}`,
    `vline to ${y(inner("tl", t), false)}`, `arc to ${x(inner("tl", l), false)} ${y("0px", false)} ${arc("tl", l, t)}`, "close",
  ].join(", ");
}

/** The border's inner corners: the border's colour between the rounded border's inner edge and the inner squircle. */
function borderLayer(): object[] {
  const [t, r, b, l] = DRAWN;
  return [
    { prop: "content", value: '""' }, { prop: "position", value: "absolute" }, { prop: "z-index", value: "-1" }, { prop: "pointer-events", value: "none" },
    { prop: "inset", value: `calc(-1 * ${t}) calc(-1 * ${r}) calc(-1 * ${b}) calc(-1 * ${l})` },
    { prop: "background", value: "var(--sq-bc, currentColor)" },
    { prop: "clip-path", value: `shape(evenodd ${paddingBox()}, ${squircle(negate(DRAWN))})` },
  ];
}

/** The focus ring: its colour between the squircles at its offset and at its outer edge. */
function ringLayer(): object[] {
  const [t, r, b, l] = BORDER;
  return [
    { prop: "content", value: '""' }, { prop: "position", value: "absolute" }, { prop: "pointer-events", value: "none" },
    { prop: "inset", value: `calc(-1 * ${t} - ${REACH}) calc(-1 * ${r} - ${REACH}) calc(-1 * ${b} - ${REACH}) calc(-1 * ${l} - ${REACH})` },
    { prop: "background", value: "var(--sq-oc, currentColor)" },
    { prop: "clip-path", value: `shape(evenodd ${squircle(uniform(RING_OUTER), REACH, "from")}, ${squircle(uniform("var(--sq-oo)"), REACH)})` },
  ];
}
