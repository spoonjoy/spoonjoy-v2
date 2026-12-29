export { audit, axeExclude, describeFindings, gateRunOptions, keptPassMiss, measureTextContrast };
export type { GateFinding, Verdict };

import axe from "axe-core";
import { page } from "vitest/browser";
import { requireAxe } from "./axe-version";
import { pressTab } from "./tab";

// The export list comes first because the shadcn CLI drops comments before a file's
// first statement, which would take the JSDoc below with it.

/**
 * What an axe scan leaves out while a popup that holds focus is open, such as an Ouro UI Dialog or
 * Menu: Base UI's focus guards, which Base UI puts around the popup and which are visually hidden.
 *
 * On Apple platforms' WebKit they take `role="button"` without a name on purpose, so VoiceOver's
 * virtual cursor stays trapped in the popup, and axe reports `aria-command-name` on them. Elsewhere
 * they are `aria-hidden` and axe reports `aria-hidden-focus`, in Chromium as an undecided
 * (`incomplete`) result, since axe cannot tell whether a guard is tabbable while a modal popup is open.
 *
 * @example
 * // Playwright
 * new AxeBuilder({ page }).exclude(axeExclude)
 * // axe-core
 * axe.run({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) })
 * @claim "Base UI's focus guards, which Base UI puts around the popup" registry/ouro/components/ouro/menu/menu.test.tsx verify:testExists(registry/ouro/components/ouro/menu/menu.test.tsx::Menu focus guards > reports a context menu's focus guards to plain axe, and the gate passes with them left out)
 * @claim "they are `aria-hidden` and axe reports `aria-hidden-focus`" registry/ouro/components/ouro/menu/menu.test.tsx verify:testExists(registry/ouro/components/ouro/menu/menu.test.tsx::Menu focus guards > reports a trigger menu's focus guards to plain axe, and the gate passes with them left out)
 */
const axeExclude: string[] = ["[data-base-ui-focus-guard]"];

/**
 * One node {@link audit} fails: a violation, or a check axe could not decide that no measurement passed.
 *
 * @claim "One node audit fails" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a violation whatever its impact: content outside every landmark is only moderate)
 * @claim "One node audit fails" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails text a tag covers, which axe cannot judge)
 */
interface GateFinding {
  /** The axe rule. */
  rule: string;
  /** axe's impact, if it gave one, else null. */
  impact: string | null;
  /** axe's one-line help for the rule, or the kit's for a placeholder, which axe does not check. */
  help: string;
  /** The node's selector. */
  target: string;
  /** Why it fails: axe's own summary, or what the measurement found. */
  summary: string;
  /** True when a measurement failed it: one axe left undecided (`incomplete`), or a placeholder, which axe does not check. */
  undecided: boolean;
}

/** A measurement's verdict on one node axe could not decide. */
type Verdict = { pass: true } | { pass: false; reason: string };

/**
 * axe's options for {@link audit}: every rule as axe ships it, with every node of the violations
 * and of the undecided checks (axe keeps one node of a result type `resultTypes` leaves out).
 *
 * @claim "axe's options for audit" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails text a tag covers, which axe cannot judge)
 */
const gateRunOptions: axe.RunOptions = { resultTypes: ["violations", "incomplete"], elementRef: true };

/**
 * {@link audit}'s findings as readable lines: the rule, its impact and help, and each node with why it fails.
 *
 * @claim "audit 's findings as readable lines" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > describes findings as one line per rule, with its impact and help, and one per node with why it fails)
 */
function describeFindings(findings: GateFinding[]): string {
  const byRule = new Map<string, GateFinding[]>();
  for (const finding of findings) {
    const head = `${finding.undecided ? "undecided " : ""}${finding.rule} (${finding.impact}): ${finding.help}`;
    byRule.set(head, [...(byRule.get(head) ?? []), finding]);
  }
  return [...byRule].map(([head, nodes]) => `${head}\n${nodes.map((node) => `  ${node.target}: ${node.summary}`).join("\n")}`).join("\n");
}

let auditIdle: Promise<void> = Promise.resolve();

/**
 * An accessibility scan that fails closed: once the page has painted and running transitions finish, runs axe over
 * `context` with every rule, and returns every violation whatever its impact, and every check
 * axe could not decide unless a measurement passes it:
 *
 * - text contrast, only when the worst pixel behind the text meets WCAG 1.4.3 ({@link measureTextContrast});
 * - a link in a block of text, only when, measured from a screenshot, its text color or its
 *   background stands out 3:1 from its block's, or neither differs at all, as axe itself allows;
 * - a popup trigger's `aria-controls`, only when every element it names is on the page or the trigger is collapsed;
 * - focusable content hidden from assistive technology, only when Tab never focuses it while it is still hidden;
 * - an ARIA toggle inside a `<label>`, only when its name and description hold every word of the label;
 * - a field with two labels, only when `aria-labelledby` names it.
 *
 * It also measures the placeholder of each field that shows one, which axe leaves out, as it
 * measures text, and fails one below WCAG 1.4.3 as `color-contrast`. Like axe's contrast rule, it
 * leaves out a disabled or inert field and one that does not show.
 *
 * Anything else axe could not decide fails with axe's own message. A node that leaves the page
 * while it is measured means the page changed under the scan, so it scans the page again, and on
 * the third scan such a node fails. Concurrent audits wait for the preceding audit, including its
 * measurements, to finish. It throws on an axe-core older than the kit's minimum (axe-version.ts),
 * naming the version it found.
 *
 * With `{ keepPasses: true }`, a text it measured keeps its pass for the next audit that asks for it too, while nothing
 * painted where the text is drawn changes, so a page scanned again with a popup open takes no new picture of it. A pass
 * measured while a popup's layer covered the text, or while the page was held still, is not kept. Without the option an
 * audit keeps nothing and measures every text again.
 *
 * It leaves the page as it found it: focus where it was, with a focus ring only if it had one, the
 * selection, and every scroll position, in an open shadow root too. It throws, naming the change,
 * when its Tab walk changes what is open on the page (an `aria-expanded`, a <dialog>, <details> or
 * popover) and it does not change back within a second, as it cannot change it back itself.
 *
 * @example
 * const findings = await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) });
 * expect(describeFindings(findings)).toBe("");
 * @claim "An accessibility scan that fails closed" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a violation whatever its impact: content outside every landmark is only moderate)
 * @claim "An accessibility scan that fails closed" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > measures text once its color transitions finish, as after a switch to dark)
 * @claim "once the page has painted" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > scans the page as first painted: a scrolling region a resize report makes a tab stop passes, one that never becomes one fails)
 * @claim "text contrast, only when the worst" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes text over a gradient when every pixel behind it meets 4.5:1, and fails faint text over the same gradient)
 * @claim "a link in a block of text," registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > settles a link in running text whose block's background axe cannot read, as under an open list, by measuring the link against the text around it)
 * @claim "a popup trigger's `aria-controls`, only when" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a popup trigger whose expanded popup is missing, and passes it once the popup is there)
 * @claim "focusable content hidden from assistive technology," registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a control hidden from assistive technology under a modal when Tab still reaches it, and passes it when the page is inert)
 * @claim "focusable content hidden from assistive technology," registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes a control hidden at rest that shows itself in the event that focuses it, as a toast's dismiss button does)
 * @claim "an ARIA toggle inside a `<label>`, only" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes a toggle inside a <label> whose text is its name and description, and fails one whose label says more)
 * @claim "Like axe's contrast rule, it" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves out a placeholder axe leaves out: aria-disabled, inert under a modal dialog, off the page or clipped away)
 * @claim "It also measures the placeholder of" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a faint placeholder, as Tailwind's base styles draw one at half the text color, and passes one that meets 4.5:1)
 * @claim "Anything else axe could not decide" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails what axe could not decide and the kit does not measure, with axe's own message)
 * @claim "It throws on an axe-core older than the kit's minimum" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > refuses an axe-core older than the kit's minimum, naming the version it needs and the version it found)
 * @claim "A node that leaves the page" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > scans the page again when a node it found leaves the page while it is measured, as a Searching… line does)
 * @claim "A node that leaves the page" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a node that leaves the page each time it is measured, three scans running)
 * @claim "Concurrent audits wait for the preceding audit" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > holds the next audit until a preceding screenshot has finished)
 * @claim "text it measured keeps its pass" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > holds while a popup's layer opens over the text, so the scan takes no picture of it again)
 * @claim "text it measured keeps its pass" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > is measured again once a shadow from beside the text reaches it) verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > is measured again once a pseudo-element, which paints past its element's box, appears over the text)
 * @claim "Without the option an audit keeps nothing" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > is never kept by a plain audit, which measures the text again each time)
 * @claim "A pass measured while a popup's layer covered the text" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > is not kept from a scan with a popup over the text, which left the covered part out: it fails once the popup closes)
 * @claim "a field with two labels, only when" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes a field with two labels when aria-labelledby names it, and fails it when nothing settles which label names it)
 * @claim "It leaves the page as it found it: focus" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves focus where its Tab walk found it: nothing focused stays so, and a focus ring shows after only if it showed before)
 * @claim "It leaves the page as it found it: focus" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > puts back a field's caret and selected text, which Tab into a field selects whole, and the page's selection)
 * @claim "It throws, naming the change, when its Tab walk" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes a page whose content arrives during its Tab walk, as that is no change the walk made)
 * @claim "and every scroll position" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > puts back every scroll position it moves to measure text, the page's and a scrolled box's)
 * @claim "in an open shadow root too" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > puts back the scroll position of a scrolled box inside a shadow root)
 * @claim "It throws, naming the change, when its Tab walk" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails, naming what changed, when its Tab walk closes a popup that focus leaving closes, which it cannot open again)
 */
async function audit(context: axe.ElementContext, options: { keepPasses?: boolean | undefined } = {}): Promise<GateFinding[]> {
  // The registry names axe-core without a version, so an app keeps the one it has; an older one
  // decides some checks differently (link-in-text-block among them), so it must not pass quietly.
  requireAxe(axe.version, "audit");
  const before = auditIdle;
  let release!: () => void;
  auditIdle = new Promise<void>((resolve) => { release = resolve; });
  await before;
  try {
    const kept: Keeping = { on: options.keepPasses === true, passed: [], changes: new Map(), missed: new Set() };
    const findings = await keepingScroll(async () => {
      // A node that leaves the page while it is measured (a "Searching…" line once results come) means
      // the page changed under the scan: scan the page as it is now, and fail once it never holds still.
      for (let attempt = 1; ; attempt++) {
        try {
          kept.passed = [];
          kept.before = undefined;
          kept.changes.clear();
          return await auditOnce(context, attempt === 3, kept);
        } catch (error) {
          if (!(error instanceof PageChanged)) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
      }
    });
    keepPasses(kept);
    return findings;
  } finally {
    dropMeasuringRules();
    release();
  }
}

// Every element in `root` and in the open shadow roots within it. A closed shadow root cannot be
// reached from the page.
function elementsWithin(root: Document | ShadowRoot): Element[] {
  return [...root.querySelectorAll("*")].flatMap((element) => (element.shadowRoot ? [element, ...elementsWithin(element.shadowRoot)] : [element]));
}

// Runs `work`, which scrolls the page to measure it, and puts every scroll position back after:
// the page's and each scrolled box's, in an open shadow root too.
async function keepingScroll<T>(work: () => Promise<T>): Promise<T> {
  const scrolled = elementsWithin(document).filter((element) => element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth);
  const positions = scrolled.map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  try {
    return await work();
  } finally {
    const settling: Promise<void>[] = [];
    for (const { element, top, left } of positions) {
      // "instant", or a page that scrolls smoothly would still be on its way back.
      if (!element.isConnected || (element.scrollTop === top && element.scrollLeft === left)) continue;
      const target = element === document.scrollingElement ? window : element;
      settling.push(
        new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            target.removeEventListener("scrollend", done);
            resolve();
          };
          const timer = setTimeout(done, 100);
          target.addEventListener("scrollend", done, { once: true });
        }),
      );
      element.scrollTo({ top, left, behavior: "instant" });
    }
    if (settling.length > 0) {
      await Promise.all(settling);
      await painted();
      await settleTransitions();
    }
  }
}

/** Thrown when a node the scan found has left the page by the time it is measured. */
class PageChanged extends Error {}

const keptChanging = "it left the page while it was measured, three scans running: the page never held still";

// A text's measured pass, kept for the next audit that asks to keep passes (the story check does; an app's plain audit
// never does): a page scanned again with a popup open shows the same text against the same pixels, and measuring it
// again costs a screenshot or more each time. The pass holds only while nothing that can paint where the text is drawn
// has changed.
//
// The snapshot reads, for every element near a text it checks (each ancestor of the text, each element whose paint
// reaches the text's box, and each behind a backdrop filter over the text as far as its blur samples), every computed property but the few that paint nothing (paintIgnores), its pseudo-elements,
// its box and what it shows. For every other element it reads a cheap key: its box, how far its shadow and outline reach,
// the properties whose change reaches everything inside it (insideProperties) and whether it can paint anywhere. A far
// element that moves over the text changes its box, so it counts as a change. An element with no box (display: none, or
// inside such an element) is keyed by that alone, so gaining a box is a change. ::before and ::after are read for every
// element, as a pseudo-element can paint anywhere.
//
// Where an element paints, and where a text is drawn, is cut to the boxes around it that clip their overflow (a list that
// scrolls), as CSS clips it: one placed out of the flow by what holds it. A box around both the change and the text is
// left uncut, as scrolling it to show the text brings what lies behind the text along: a row far down a list it hides
// is still behind a text beside it in that list, and nothing outside the list is. Both are kept on the page, not the
// screen, so a scroll of the window moves nothing.
//
// A change reaches everything inside the element too, unless it is one that paints only the element's own box and text
// (paintsOwnBox), and one to a pseudo-element, a filter or an SVG marker can reach anywhere. A change behind a box with a
// backdrop filter, or as far past it as the filter samples, reaches that whole box. An open popup's own layer is
// left out, as the measuring leaves out what a popup paints over page text. Only a pass measured over the whole page is
// kept: with no popup layer showing and the page not held.

/** What an element paints, for {@link paintSnapshot}. */
interface Paint {
  /** Whether it has a box. Without one it paints nothing, and the rest is left empty. */
  boxed: boolean;
  /** Its box on the page, its scroll (but not the window's, which moves the page, not the element) and how far its shadow and outline reach past it. */
  place: string;
  /** The values of {@link insideProperties}, and whether it can paint anywhere, joined. */
  cheap: string;
  /** Its ::before and ::after, which lack a box to read, so a change to them can paint anywhere. */
  pseudo: string;
  /** Near a text the snapshot checks: its full computed style and what it shows beyond its properties. */
  full?: { names: string[]; values: string; content: string } | undefined;
  box: DOMRect;
  /** Where it paints: its box and its own text, grown by its shadow and outline. Null: past them by an amount the page does not give. */
  reach: Reached[] | null;
  /** The boxes that clip what it holds, its own text among it: itself when it clips its overflow, and those around it. */
  inside: Clip[];
  /** With a backdrop filter: how far past its box the filter reads what lies behind it. */
  samples?: number | undefined;
  /** An SVG resource (a gradient, a clip path, a symbol), which paints nothing where it is, and wherever it is used. */
  usedElsewhere: boolean;
}

/** A box that clips what overflows it, and where it is on the page. */
interface Clip {
  element: Element;
  box: DOMRect;
}

/** Where on the page a change paints, before the boxes that clip it (nearest first) cut it. */
interface Reached {
  rect: DOMRect;
  clips: Clip[];
}

/** The page's paint, element by element, and what decides the whole page at once (the window's size, a selection). */
interface PaintSnapshot {
  page: string;
  elements: Map<Element, Paint>;
}

/** Whether this audit keeps passes, the passes to keep, the page's paint before it measured them, where the page changed since a kept pass, and the texts it has given a reason to measure. */
interface Keeping {
  on: boolean;
  before?: PaintSnapshot | undefined;
  passed: { element: Element; required: number }[];
  changes: Map<PaintSnapshot, Reached[] | null>;
  missed: Set<Element>;
}

const keptPasses = new WeakMap<Element, { required: number; paint: PaintSnapshot }>();
// Why the latest audit that read each text had to measure it.
const keptPassMisses = new WeakMap<Element, string>();
// Why the latest audit that measured each text kept no pass of it, which the next audit gives as its reason to measure.
const unkeptPasses = new WeakMap<Element, string>();

/**
 * Why the latest audit that keeps passes had to measure `element`: why its kept pass did not hold, or why none was kept.
 * Undefined when a kept pass held.
 *
 * @claim "Why the latest audit that keeps passes" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > a kept pass > says why a scan measured the text again, whether or not that scan kept the new pass)
 * @internal
 */
function keptPassMiss(element: Element): string | undefined {
  return keptPassMisses.get(element);
}

// A compact summary of what differed between two paint snapshots, for diagnostics when a kept pass misses.
function describeSnapshotDiff(before: PaintSnapshot, after: PaintSnapshot): string {
  if (before.page !== after.page) return `page (${before.page} -> ${after.page})`;
  const notes: string[] = [];
  for (const element of new Set([...before.elements.keys(), ...after.elements.keys()])) {
    const was = before.elements.get(element);
    const is = after.elements.get(element);
    if (!was || !is) notes.push(`${describe(element)}: ${!was ? "added" : "removed"}`);
    else if (was.boxed !== is.boxed) notes.push(`${describe(element)}: boxed ${was.boxed}->${is.boxed}`);
    else if (was.pseudo !== is.pseudo) notes.push(`${describe(element)}: pseudo`);
    else {
      const parts = changedParts(was, is);
      if (parts.length > 0) notes.push(`${describe(element)}: ${parts.slice(0, 4).join(", ")}`);
    }
    if (notes.length >= 4) break;
  }
  return notes.length > 0 ? notes.join("; ") : "unknown";
}

// The computed properties that paint nothing, so the snapshot leaves them out. Every other computed property is read, so
// a property the browser adds later is read too.
const paintIgnores = [
  // How a change eases or a keyframe runs, not what is drawn: a running animation marks its element unreadable instead.
  /^transition(?:-|$)/, /^animation(?:-|$)/,
  // What a scroll or a scroll-driven timeline does, not what a page at rest draws.
  /^scroll-behavior$/, /^overscroll-behavior/, /^scroll-snap-/, /^scroll-margin/, /^scroll-padding/, /^scroll-timeline/, /^view-timeline/, /^timeline-scope$/,
  // How the page answers a pointer or a touch: the cursor and the tap highlight are drawn by no screenshot of a page at rest.
  /^cursor$/, /^pointer-events$/, /^touch-action$/, /^(?:-webkit-)?user-select$/, /^-webkit-user-drag$/, /^-webkit-tap-highlight-color$/,
  // The caret is hidden while text is measured.
  /^caret-color$/,
  // A custom property paints nothing itself: whatever reads it through var() resolves into a property read here.
  /^--/,
  // Only a view transition, which no measurement runs during, reads these.
  /^view-transition-/,
];
const ignoredPaint = new Map<string, boolean>();
const ignoresPaint = (name: string) => {
  let hit = ignoredPaint.get(name);
  if (hit === undefined) {
    hit = paintIgnores.some((pattern) => pattern.test(name));
    ignoredPaint.set(name, hit);
  }
  return hit;
};
// will-change stays read: will-change: transform or opacity makes a stacking context, which changes what paints over what.

// The properties whose change paints only the element's own box and its own text, so it reaches nothing inside it: its
// backgrounds, borders, corners, shadow, outline, scrollbars and text colour. A change to any other property reaches the
// paint of everything inside it, as an opacity, a clip, a transform or a stacking change does though no child's own
// properties change. The list names what stays in the box, so a property not on it is taken to reach inside.
const paintsOwnBox = (name: string) =>
  /^(?:background-|border-(?:top|right|bottom|left)-(?:color|style|width)$|border-(?:top|bottom)-(?:left|right)-radius$|corner-|box-shadow$|outline-|scrollbar-|color$|-webkit-text-fill-color$|-webkit-text-stroke-color$|text-decoration-|text-emphasis-color$|accent-color$)/.test(name);

// What a far element's cheap key reads: the properties through which its change can reach the paint of what is inside it
// (where a child near the text can be) without any child's own properties changing. Its own paint cannot reach the text
// unless its box moves, which its place records, or it paints anywhere, which the key records too.
const insideProperties = [
  "display", "visibility", "content-visibility", "position", "z-index", "isolation", "opacity", "filter", "backdrop-filter", "-webkit-backdrop-filter",
  "mix-blend-mode", "transform", "translate", "rotate", "scale", "perspective", "transform-style", "clip", "clip-path", "mask-image", "-webkit-mask-image",
  "overflow-x", "overflow-y", "contain", "will-change", "zoom", "-webkit-box-reflect",
];

// One list of property names for every element whose computed style lists the same, so a snapshot holds it once.
const nameLists = new Map<string, string[]>();

// An element's computed properties but those that paint nothing, read by index. `blank` empties the ones that paint
// nothing on this element.
function computedPaint(style: CSSStyleDeclaration, blank: (name: string) => boolean = () => false): { names: string[]; values: string } {
  const names: string[] = [];
  const values: string[] = [];
  for (let index = 0; index < style.length; index++) {
    const name = style.item(index);
    if (ignoresPaint(name)) continue;
    names.push(name);
    values.push(blank(name) ? "" : style.getPropertyValue(name));
  }
  const listed = names.join(" ");
  if (!nameLists.has(listed)) nameLists.set(listed, names);
  return { names: nameLists.get(listed)!, values: values.join("\u0001") };
}

// Bumped for each paint the page cannot show in its properties (a canvas, a video, an image a style loads), so it never matches.
let unreadable = 0;

// Whether two boxes overlap.
const overlapping = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
// Whether two boxes share an area: one with no size, as a box cut away whole, shares none.
const shareArea = (a: DOMRect, b: DOMRect) => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && overlapping(a, b);

// The page's paint now: every element outside <head> and outside an open popup's layer, read in full near `texts`.
function paintSnapshot(texts: Element[]): PaintSnapshot {
  const moving = new Set<Element>();
  const pseudoMoving = new Set<Element>();
  for (const animation of document.getAnimations()) {
    const effect = animation.effect as KeyframeEffect | null;
    if (!effect?.target || animation.playState === "finished") continue;
    moving.add(effect.target);
    if (effect.pseudoElement) pseudoMoving.add(effect.target);
  }
  // Each text, and every ancestor of it, across shadow roots.
  const lineage = new Set<Element>();
  for (const text of texts) {
    for (let node: Element | null = text; node && !lineage.has(node); node = node.parentElement ?? (node.getRootNode() instanceof ShadowRoot ? (node.getRootNode() as ShadowRoot).host : null)) lineage.add(node);
  }
  const targets = texts.flatMap((text) => [text.getBoundingClientRect(), ...textBoxes(text)]);
  const elements = new Map<Element, Paint>();
  const clips = new Map<Element, Clip[]>();
  for (const element of elementsWithin(document)) {
    if (element.closest("head")) continue;
    const layer = closestAcross(element, "[data-base-ui-portal]");
    if (layer && !layer.closest(hiddenFromAt)) continue;
    elements.set(element, paintOf(element, lineage, targets, moving.has(element), pseudoMoving.has(element), clips));
  }
  // Behind a box with a backdrop filter over a text, as far as the filter samples, what an element paints reaches the text
  // through the blur: each element there is read in full too. What the box holds is drawn over its backdrop, not in it.
  const frosted = [...elements].flatMap(([element, paint]) => {
    if (!paint.boxed || paint.samples === undefined) return [];
    const box = element.getBoundingClientRect();
    const sampled = new DOMRect(box.x - paint.samples, box.y - paint.samples, box.width + 2 * paint.samples, box.height + 2 * paint.samples);
    return targets.some((target) => overlapping(target, sampled)) ? [{ element, sampled, onPage: onPage(sampled), inside: paint.inside }] : [];
  });
  if (frosted.length > 0) {
    const near = [...targets, ...frosted.map(({ sampled }) => sampled)];
    for (const [element, paint] of elements) {
      if (paint.full || !paint.boxed) continue;
      const behind = frosted.filter((box) => !box.element.contains(element));
      if (behind.length === 0 || (paint.reach && !paint.reach.some(({ rect, clips }) => behind.some((box) => shareArea(cutBy(rect, clips, box.inside), box.onPage))))) continue;
      elements.set(element, paintOf(element, lineage, near, moving.has(element), pseudoMoving.has(element), clips));
    }
  }
  const selection = document.getSelection();
  // Web fonts that finish loading move text without any property changing.
  const fonts = [...document.fonts].filter((face) => face.status === "loaded").length;
  return { page: [innerWidth, innerHeight, devicePixelRatio, fonts, selection && !selection.isCollapsed ? `selection ${++unreadable}` : ""].join(), elements };
}

// The sum of every length in a filter value (backdrop-filter blur sample radius).
function filterReach(value: string): number {
  return [...value.matchAll(/-?\d*\.?\d+(?:e-?\d+)?px/g)].reduce((sum, [length]) => sum + Math.abs(Number.parseFloat(length)), 0);
}

// Per-side outward paint reach of a computed box-shadow value: each comma-separated layer outside
// color functions is evaluated with its signed offsets, blur and spread, inset layers paint inside
// the box only, and the union across layers is the max per side.
function boxShadowReach(value: string): [top: number, right: number, bottom: number, left: number] {
  if (!value || value === "none") return [0, 0, 0, 0];
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      layers.push(value.slice(start, i));
      start = i + 1;
    }
  }
  layers.push(value.slice(start));
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  for (const layer of layers) {
    if (/\binset\b/.test(layer)) continue;
    const clean = layer.replace(/\([^)]*\)/g, "");
    const nums = [...clean.matchAll(/-?\d*\.?\d+(?:e-?\d+)?px/g)].map(([m]) => Number.parseFloat(m));
    const [ox = 0, oy = 0, blur = 0, spread = 0] = nums;
    const pad = Math.max(0, blur) + spread;
    top = Math.max(top, -oy + pad);
    bottom = Math.max(bottom, oy + pad);
    left = Math.max(left, -ox + pad);
    right = Math.max(right, ox + pad);
  }
  return [top, right, bottom, left];
}

// The boxes that clip an element's paint, nearest first: those around it that clip what overflows them (one that scrolls,
// or hides its overflow). A box placed out of the flow is clipped as the box that holds it clips its content: for
// absolute, the nearest box around it that is positioned or transformed; for fixed, the nearest transformed one, or else
// the viewport, which clips nothing here. A box that holds one in a way not read here (a filter, containment) lies inside
// the one found, so reading it would only clip more. `clips` holds, for each box read before, what clips its content.
function clipOf(element: Element, style: CSSStyleDeclaration, box: DOMRect, clips: Map<Element, Clip[]>): Clip[] {
  const parentOf = (node: Element) => node.parentElement ?? (node.getRootNode() instanceof ShadowRoot ? (node.getRootNode() as ShadowRoot).host : null);
  let holder = parentOf(element);
  if (style.position === "absolute" || style.position === "fixed") {
    const holds = (around: CSSStyleDeclaration) => (style.position === "absolute" && around.position !== "static") || around.transform !== "none" || around.perspective !== "none";
    while (holder && !holds(getComputedStyle(holder))) holder = parentOf(holder);
  }
  const around = holder ? (clips.get(holder) ?? []) : [];
  // The overflow of <html> and <body> is the viewport's, which clips nothing a measurement shows.
  const clipping = element !== document.documentElement && element !== document.body && [style.overflowX, style.overflowY].every((overflow) => /^(?:hidden|auto|scroll)$/.test(overflow));
  clips.set(element, clipping ? [{ element, box: onPage(box) }, ...around] : around);
  return around;
}

// Where two boxes overlap: a box with no size where they do not.
function meet(a: DOMRect, b: DOMRect): DOMRect {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return new DOMRect(left, top, Math.max(0, Math.min(a.right, b.right) - left), Math.max(0, Math.min(a.bottom, b.bottom) - top));
}

function paintOf(element: Element, lineage: Set<Element>, targets: DOMRect[], moving: boolean, pseudoMoving: boolean, clips: Map<Element, Clip[]>): Paint {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  const clip = clipOf(element, style, box, clips);
  const resource = element instanceof SVGElement && (!(element instanceof SVGGraphicsElement) || element.closest("defs, symbol, clipPath, mask, pattern, marker") !== null);
  // No box, so nothing painted: display: none, or inside it. display: contents draws its children and pseudo-elements.
  if (!resource && element.getClientRects().length === 0 && style.display !== "contents") {
    return { boxed: false, place: "none", cheap: "", pseudo: "", box, reach: [], inside: [], usedElsewhere: false };
  }
  const pseudo: string[] = [];
  for (const which of ["::before", "::after"]) {
    const own = getComputedStyle(element, which);
    if (own.content === "none" || own.content === "normal" || !pseudoPaints(own)) continue;
    const read = computedPaint(own);
    pseudo.push(which, read.names.join(" "), read.values);
  }
  // A pseudo-element's box, a filter's, a reflection's, a border image's, an SVG marker's, a list marker's, and a dialog's
  // or a popover's backdrop in the top layer reach past the element by an amount the page does not give. A backdrop filter
  // paints only inside the element's own border box, but from what lies behind it as far out as its blur samples, so a
  // change there reaches the whole box (changedReach); one that reads an SVG filter samples by an amount the page does not give.
  const set = (property: string) => !["", "none"].includes(style.getPropertyValue(property));
  const backdrop = ["backdrop-filter", "-webkit-backdrop-filter"].map((property) => style.getPropertyValue(property)).find((value) => !["", "none"].includes(value));
  const anywhere =
    pseudo.length > 0 || pseudoMoving || backdrop?.includes("url(") === true ||
    ["filter", "-webkit-box-reflect", "border-image-source", "marker-start", "marker-mid", "marker-end"].some(set) ||
    (style.display.includes("list-item") && set("list-style-type")) || element.matches("dialog, [popover]");
  const outline = style.outlineStyle === "none" ? 0 : Number.parseFloat(style.outlineWidth) + Math.abs(Number.parseFloat(style.outlineOffset) || 0);
  const stroke = element instanceof SVGElement ? Number.parseFloat(style.strokeWidth) || 0 : 0;
  const [st, sr, sb, sl] = boxShadowReach(style.boxShadow);
  const edge = outline + stroke;
  const [mt, mr, mb, ml] = [Math.max(st, edge), Math.max(sr, edge), Math.max(sb, edge), Math.max(sl, edge)];
  const grow = (rect: DOMRect) => new DOMRect(rect.x - ml, rect.y - mt, rect.width + ml + mr, rect.height + mt + mb);
  // Where it paints is kept on the page, not the screen, so a scroll of the window moves nothing: the window's scroll is
  // no element's, and an element the scroll does move against the page (a fixed or sticky one) changes its place.
  const near = [box, ...textBoxes(element)].map(grow);
  // What a box around it clips away paints nothing, as a scrolled list's rows paint nothing outside the list.
  const reach = near.map((rect) => ({ rect: onPage(rect), clips: clip }));
  const placed = onPage(box);
  const scroll = element === document.scrollingElement ? [0, 0] : [element.scrollLeft, element.scrollTop];
  const place = [placed.x, placed.y, box.width, box.height, ...scroll, mt, mr, mb, ml].join();
  // The overflow of <html>, and of <body> under an <html> that leaves it visible, is the viewport's: it holds the page
  // still or lets it scroll, and clips nothing a measurement shows.
  const viewports = element === document.documentElement || (element === document.body && getComputedStyle(document.documentElement).overflowX === "visible");
  const viewportOverflow = (property: string) => /^overflow(?:-x|-y|-block|-inline)?$/.test(property) && viewports;
  const cheap = [...insideProperties.map((property) => (viewportOverflow(property) ? "" : style.getPropertyValue(property))), anywhere, moving ? `unreadable ${++unreadable}` : ""].join("\u0001");
  let full: Paint["full"];
  if (resource || lineage.has(element) || near.some((part) => targets.some((target) => overlapping(part, target)))) {
    const scrolls = element === document.documentElement || [style.overflowX, style.overflowY].some((overflow) => overflow === "auto" || overflow === "scroll");
    // Only a box that scrolls draws a scrollbar, and its colors pass down to every child, which draws none.
    const blank = (property: string) => (property.startsWith("scrollbar-") && !scrolls) || viewportOverflow(property);
    const { names, values } = computedPaint(style, blank);
    // Whether it is hidden from assistive technology too: over such text, what an exposed element paints is left out.
    const content = [String(element.closest(hiddenFromAt) === null)];
    content.push([...element.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent).join("\u0000"));
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) content.push(element.value);
    // A field's selected text is painted over its box, and the page's selection does not hold it.
    if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && document.activeElement === element) content.push(`selected ${element.selectionStart}-${element.selectionEnd}`);
    if (element instanceof HTMLImageElement) content.push(element.currentSrc, String(element.complete), String(element.naturalWidth));
    if (element instanceof SVGElement) content.push(...[...element.attributes].map((attribute) => `${attribute.name}=${attribute.value}`));
    if (element.matches("canvas, video, iframe, embed, object") || [values, ...pseudo].some((value) => value.includes("url("))) content.push(`unreadable ${++unreadable}`);
    full = { names, values, content: content.join("\u0001") };
  }
  // A blur's length is its spread's standard deviation, and three of them hold all but a trace of its weight.
  const samples = backdrop === undefined ? undefined : 3 * filterReach(backdrop);
  const paint = { boxed: true, place, cheap, pseudo: pseudo.join("\u0001"), full, box: placed, inside: clips.get(element) ?? [], samples, usedElsewhere: false };
  if (resource) return { ...paint, reach: [], usedElsewhere: true };
  return { ...paint, reach: anywhere ? null : reach };
}

// Whether a pseudo-element paints anything: a hit area (empty, clear, with no edge, shadow or filter) paints nothing.
function pseudoPaints(style: CSSStyleDeclaration): boolean {
  const clear = (color: string) => color === "transparent" || /(?:,|\/)\s*0(?:\.0+)?\)$/.test(color);
  const edged = ["top", "right", "bottom", "left"].some((side) => !["none", "hidden"].includes(style.getPropertyValue(`border-${side}-style`)) && Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0);
  return (
    style.content !== '""' || !clear(style.backgroundColor) || style.backgroundImage !== "none" || edged || style.boxShadow !== "none" || style.outlineStyle !== "none" ||
    !["", "none"].includes(style.getPropertyValue("border-image-source")) ||
    !["", "none"].includes(style.filter) || !["", "none"].includes(style.getPropertyValue("backdrop-filter")) || !["", "none"].includes(style.getPropertyValue("-webkit-backdrop-filter"))
  );
}

// An element, and every element inside it, in its open shadow roots too.
function subtree(element: Element): Element[] {
  return [element, ...(element.shadowRoot ? elementsWithin(element.shadowRoot) : []), ...[...element.querySelectorAll("*")].flatMap((child) => [child, ...(child.shadowRoot ? elementsWithin(child.shadowRoot) : [])])];
}

// Where a box's scrollbars can be drawn: a strip along each of its edges, as wide as any scrollbar.
function scrollbarStrips(box: DOMRect): DOMRect[] {
  const strip = 24;
  return [new DOMRect(box.left, box.top, strip, box.height), new DOMRect(box.right - strip, box.top, strip, box.height), new DOMRect(box.left, box.bottom - strip, box.width, strip)];
}

// What differs between two reads of one element that both have a box: its place, its cheap key's properties, and, when
// both reads are full, every property that differs and what it shows. "(reaches inside)" stands for a change whose
// property the browser did not name the same way twice.
function changedParts(was: Paint, is: Paint): string[] {
  const changed: string[] = [];
  if (was.place !== is.place) changed.push("(place)");
  if (was.cheap !== is.cheap) changed.push("(reaches inside)");
  if (was.full && is.full) {
    if (was.full.content !== is.full.content) changed.push("(content)");
    if (was.full.names !== is.full.names) changed.push("(reaches inside)");
    else if (was.full.values !== is.full.values) {
      const before = was.full.values.split("\u0001");
      const after = is.full.values.split("\u0001");
      changed.push(...was.full.names.filter((_, index) => before[index] !== after[index]));
    }
  }
  return changed;
}

// Where the page's paint differs between two snapshots: where each element that changed, came, went, or gained or lost
// its box paints, and, for a change that reaches inside it, where everything in it paints. Null: anywhere.
function changedReach(before: PaintSnapshot, after: PaintSnapshot): Reached[] | null {
  if (before.page !== after.page) return null;
  const reach: Reached[] = [];
  const add = (paint: Paint | undefined) => {
    if (paint?.reach === null) return false;
    reach.push(...(paint?.reach ?? []));
    return true;
  };
  const scrolled = scrolledBoxes(before, after, reach);
  for (const [box] of scrolled) {
    // What stays put inside a box that scrolled (a sticky header, its own outlines) now lies over other text.
    for (const inside of subtree(box)) {
      const was = before.elements.get(inside);
      const is = after.elements.get(inside);
      if (inside !== box && was?.boxed && is?.boxed && was.place === is.place && !add(is)) return null;
    }
  }
  for (const element of new Set([...before.elements.keys(), ...after.elements.keys()])) {
    const was = before.elements.get(element);
    const is = after.elements.get(element);
    if (was && is && !was.boxed && !is.boxed) continue;
    if (was?.boxed && is?.boxed && carried(element, was, is, scrolled)) continue;
    // A box that only scrolled moves the thumbs of the scrollbars it draws, at either side and its foot, and nothing else;
    // what it scrolls is judged on its own above. Overlay scrollbars, and hidden ones, take no room and draw no thumb at rest.
    if (scrolled.has(element)) {
      const style = getComputedStyle(element);
      const side = (element as HTMLElement).offsetWidth - element.clientWidth - Number.parseFloat(style.borderLeftWidth) - Number.parseFloat(style.borderRightWidth);
      const foot = (element as HTMLElement).offsetHeight - element.clientHeight - Number.parseFloat(style.borderTopWidth) - Number.parseFloat(style.borderBottomWidth);
      for (const { box, reach: drawn } of [was!, is!]) {
        const clips = drawn?.[0]?.clips ?? [];
        if (side > 0) reach.push({ rect: new DOMRect(box.left, box.top, side, box.height), clips }, { rect: new DOMRect(box.right - side, box.top, side, box.height), clips });
        if (foot > 0) reach.push({ rect: new DOMRect(box.left, box.bottom - foot, box.width, foot), clips });
      }
      continue;
    }
    // Came, went, or gained or lost its box: where it paints with one.
    if (!was || !is || was.boxed !== is.boxed) {
      if ((was?.boxed && was.usedElsewhere) || (is?.boxed && is.usedElsewhere) || !add(was) || !add(is)) return null;
      continue;
    }
    if (was.pseudo !== is.pseudo) return null;
    const changed = changedParts(was, is);
    if (changed.length === 0) continue;
    if (was.usedElsewhere || is.usedElsewhere) return null;
    if (changed.some((part) => part === "(reaches inside)" || (!part.startsWith("(") && !paintsOwnBox(part)))) {
      for (const snapshot of [before, after]) for (const inside of subtree(element)) if (!add(snapshot.elements.get(inside))) return null;
    } else if (changed.every((part) => part.startsWith("scrollbar-"))) {
      reach.push(...[...scrollbarStrips(was.box), ...scrollbarStrips(is.box)].map((rect) => ({ rect, clips: was.reach?.[0]?.clips ?? [] })));
    } else if (!add(was) || !add(is)) return null;
  }
  // A box with a backdrop filter draws what lies behind it, blurred: a change behind it, or as far past it as the filter
  // samples, reaches its whole box, and so what is drawn on it.
  const frosted = [after, before].flatMap((snapshot) => [...snapshot.elements.values()].filter((paint) => paint.boxed && paint.samples !== undefined));
  for (let found = true; found; ) {
    found = false;
    for (const [index, paint] of frosted.entries()) {
      const margin = paint.samples!;
      const sampled = new DOMRect(paint.box.x - margin, paint.box.y - margin, paint.box.width + 2 * margin, paint.box.height + 2 * margin);
      if (!reach.some(({ rect, clips }) => shareArea(cutBy(rect, clips, paint.inside), sampled))) continue;
      if (!add(paint)) return null;
      frosted.splice(index, 1);
      found = true;
      break;
    }
  }
  return reach;
}

// An element's place, as its snapshot reads it: its box on the page, its scroll and how far its shadow and outline reach on each side.
function placeOf(paint: Paint): { x: number; y: number; width: number; height: number; left: number; top: number; margins: string } {
  const [x, y, width, height, left, top, ...rest] = paint.place.split(",");
  return { x: Number(x), y: Number(y), width: Number(width), height: Number(height), left: Number(left), top: Number(top), margins: rest.join(",") };
}

// The boxes that only scrolled between two snapshots, each with how far it moved what it scrolls, when it scrolls its
// content over a plain background, its own and every box's around it. Text that scrolls with everything behind it is still
// drawn against the same pixels, as a box that scrolls under the pointer to open a popover leaves it (#5831). What stays
// put over it, another element's paint reaching into the box, now lies over other text, so `still` gathers where it paints.
function scrolledBoxes(before: PaintSnapshot, after: PaintSnapshot, still: Reached[]): Map<Element, { x: number; y: number }> {
  const scrolled = new Map<Element, { x: number; y: number }>();
  for (const [element, is] of after.elements) {
    const was = before.elements.get(element);
    if (!was?.boxed || !is.boxed || was.place === is.place) continue;
    const [a, b] = [placeOf(was), placeOf(is)];
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height || a.margins !== b.margins) continue;
    if (was.pseudo !== is.pseudo || changedParts(was, is).some((part) => part !== "(place)")) continue;
    let plain = true;
    for (let node: Element | null = element; node && plain; node = node.parentElement) {
      const style = getComputedStyle(node);
      plain = style.backgroundImage === "none" && ["", "none"].includes(style.getPropertyValue("backdrop-filter")) && ["", "none"].includes(style.getPropertyValue("-webkit-backdrop-filter"));
    }
    const box = is.box;
    const over: Reached[] = [];
    for (const snapshot of [before, after]) {
      for (const [other, paint] of snapshot.elements) {
        if (!paint.boxed || element.contains(other) || other.contains(element)) continue;
        if (paint.reach === null) plain = false;
        else over.push(...paint.reach.filter((part) => shareArea(cutBy(part.rect, part.clips, is.inside), box)));
      }
    }
    if (!plain) continue;
    scrolled.set(element, { x: a.left - b.left, y: a.top - b.top });
    still.push(...over);
  }
  return scrolled;
}

// Whether an element only moved with the boxes around it that scrolled, by as far as they moved what they scroll.
function carried(element: Element, was: Paint, is: Paint, scrolled: Map<Element, { x: number; y: number }>): boolean {
  let x = 0;
  let y = 0;
  let any = false;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const by = scrolled.get(node);
    if (!by) continue;
    x += by.x;
    y += by.y;
    any = true;
  }
  if (!any || was.pseudo !== is.pseudo || changedParts(was, is).some((part) => part !== "(place)")) return false;
  const [a, b] = [placeOf(was), placeOf(is)];
  return Math.abs(b.x - a.x - x) < 0.01 && Math.abs(b.y - a.y - y) < 0.01 && a.width === b.width && a.height === b.height && a.left === b.left && a.top === b.top && a.margins === b.margins;
}

// A box on the screen, placed on the page.
const onPage = (rect: DOMRect) => new DOMRect(rect.x + window.scrollX, rect.y + window.scrollY, rect.width, rect.height);
// A rect cut by each of `clips` that does not also clip `other`, whose clips are given: a box around both is left uncut.
// What is cut away whole is left with no size, which overlaps nothing.
function cutBy(rect: DOMRect, clips: Clip[], other: Clip[] = []): DOMRect {
  return clips.reduce((part, clip) => (other.some((shared) => shared.element === clip.element) ? part : meet(part, clip.box)), rect);
}

// Whether a change's paint reaches a text, where each is drawn in `snapshot`: see the note above Paint.
function reaches(reach: Reached[], element: Element, snapshot: PaintSnapshot): boolean {
  const inside = snapshot.elements.get(element)?.inside ?? [];
  const lines = textBoxes(element).map(onPage);
  return reach.some(({ rect, clips }) => {
    const part = cutBy(rect, clips, inside);
    return lines.some((line) => shareArea(part, cutBy(line, inside, clips)));
  });
}

// Records why a text is measured again. An older kept pass stays when a later scan measured the text and kept nothing,
// so that scan's reason comes first. A scan that starts over keeps the reason its first try gave.
function missKeptPass(element: Element, why: string, kept: Keeping): void {
  if (kept.missed.has(element)) return;
  kept.missed.add(element);
  const unkept = unkeptPasses.get(element);
  const older = keptPasses.has(element) ? `; against the older kept pass, ${why}` : "";
  keptPassMisses.set(element, unkept === undefined ? why : unkept + older);
}

// Whether a pass kept for this text still holds on the page now: see the note above Paint.
function stillPasses(element: Element, required: number, kept: Keeping): boolean {
  const pass = keptPasses.get(element);
  if (!pass) {
    missKeptPass(element, "stillPasses: no kept pass stored", kept);
    return false;
  }
  if (pass.required !== required || closestAcross(element, "[data-base-ui-portal]") !== null) {
    missKeptPass(element, pass.required !== required ? `stillPasses: required ${pass.required}->${required}` : "stillPasses: inside portal", kept);
    return false;
  }
  if (!kept.changes.has(pass.paint)) kept.changes.set(pass.paint, changedReach(pass.paint, kept.before!));
  const reach = kept.changes.get(pass.paint)!;
  if (reach === null) {
    missKeptPass(element, `stillPasses: whole-page change (${describeSnapshotDiff(pass.paint, kept.before!)})`, kept);
    return false;
  }
  if (reaches(reach, element, kept.before!)) {
    missKeptPass(element, `stillPasses: change reached ${describe(element)} (${describeSnapshotDiff(pass.paint, kept.before!)})`, kept);
    return false;
  }
  if (!kept.missed.has(element)) keptPassMisses.delete(element);
  unkeptPasses.delete(element);
  return true;
}

// Keeps an audit's passes whose texts nothing changed around while they were measured.
function keepPasses(kept: Keeping): void {
  if (!kept.before || kept.passed.length === 0) return;
  const after = paintSnapshot(kept.passed.map(({ element }) => element));
  const reach = changedReach(kept.before, after);
  if (reach === null) {
    const reason = `keepPasses: whole-page change (${describeSnapshotDiff(kept.before, after)})`;
    for (const { element } of kept.passed) unkeptPasses.set(element, reason);
    return;
  }
  for (const { element, required } of kept.passed) {
    if (!element.isConnected) continue;
    if (reaches(reach, element, after)) {
      unkeptPasses.set(element, `keepPasses: change reached ${describe(element)} (${describeSnapshotDiff(kept.before, after)})`);
      continue;
    }
    unkeptPasses.delete(element);
    keptPasses.set(element, { required, paint: after });
  }
}

// Whether an open popup's layer (a Base UI portal exposed to assistive technology) shows anything.
function popupLayerShows(): boolean {
  return [...document.querySelectorAll("[data-base-ui-portal]")].some(
    (layer) => !layer.closest(hiddenFromAt) && [layer, ...layer.querySelectorAll("*")].some((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().width > 0),
  );
}

async function auditOnce(context: axe.ElementContext, last: boolean, kept: Keeping): Promise<GateFinding[]> {
  await painted();
  await settleTransitions();
  const result = await axe.run(context, gateRunOptions);
  const findings: GateFinding[] = [];
  for (const rule of result.violations) {
    for (const node of rule.nodes) {
      findings.push({ rule: rule.id, impact: rule.impact ?? null, help: rule.help, target: node.target.join(" "), summary: node.failureSummary ?? "", undecided: false });
    }
  }
  const undecided = result.incomplete.flatMap((rule) => rule.nodes.map((node) => ({ rule, node })));
  const measured = new Map<axe.NodeResult, Verdict>();
  const gone = (): Verdict => {
    if (!last) throw new PageChanged();
    return { pass: false, reason: keptChanging };
  };
  // Text is measured in groups, one screenshot each: the largest box around it that fits the
  // screen, so a card's or a chart's text shares one picture.
  const byRoot = new Map<Element, Measured[]>();
  // The page's paint, read in full near the texts it may measure, when this audit keeps passes.
  const texts = undecided.filter(({ rule }) => rule.id === "color-contrast").map(({ node }) => elementOf(node)).filter((element): element is HTMLElement => element !== null);
  if (kept.on && texts.length > 0) kept.before = paintSnapshot(texts);
  for (const { rule, node } of undecided) {
    if (rule.id !== "color-contrast") continue;
    const element = elementOf(node);
    if (!element) {
      measured.set(node, gone());
      continue;
    }
    const data = node.any[0]?.data as { expectedContrastRatio?: string } | undefined;
    const required = requiredRatio(element, data?.expectedContrastRatio);
    if (kept.before && stillPasses(element, required, kept)) {
      measured.set(node, { pass: true });
      continue;
    }
    const root = screenRoot(element);
    byRoot.set(root, [...(byRoot.get(root) ?? []), { node, element, required }]);
  }
  // Only a pass measured over the whole page, with nothing an open popup covers left out, holds for a later scan.
  const keepable = kept.before !== undefined && !viewportHeld() && !popupLayerShows();
  // axe does not measure a placeholder, so the kit measures each one that shows.
  for (const field of placeholderFields(context)) {
    const root = screenRoot(field);
    byRoot.set(root, [...(byRoot.get(root) ?? []), { node: null, element: field, required: requiredRatio(field, undefined, "::placeholder"), placeholder: true }]);
  }
  const placeholderFindings: GateFinding[] = [];
  // The pictures keep the still rule on from the first to the last; the Tab walk below runs with transitions, as a page does.
  try {
    for (const [root, items] of sharingPicture(byRoot)) {
      const verdicts = await measureTexts(root, items, last);
      for (const [index, item] of items.entries()) {
        // Scrolled for the group, a sticky part of the page can sit over the text: measured alone,
        // centered on the screen, it shows as a reader scrolls to it.
        const verdict = verdicts[index]!.pass || root === item.element ? verdicts[index]! : (await measureTexts(item.element, [item], last))[0]!;
        if (!item.node) {
          if (!verdict.pass) placeholderFindings.push({ rule: "color-contrast", impact: "serious", help: placeholderHelp, target: selectorOf(item.element), summary: verdict.reason, undecided: true });
          continue;
        }
        measured.set(item.node, verdict);
        if (verdict.pass && keepable) {
          kept.passed.push({ element: item.element, required: item.required });
          // keepPasses clears or replaces this, unless the scan ends first or the text leaves the page.
          unkeptPasses.set(item.element, "auditOnce: it passed, but the scan ended before keeping it");
        } else if (kept.before) unkeptPasses.set(item.element, verdict.pass ? "auditOnce: a popup or a held page left no pass to keep" : "auditOnce: it did not pass");
      }
    }
    // A link in a block of text whose colors axe could not read, as when an open list lies over the
    // block where axe reads its background: measured against the text around it from a screenshot.
    for (const { rule, node } of undecided) {
      const block = checksOf(node).find((check) => check.id === "link-in-text-block")?.relatedNodes?.[0];
      if (rule.id !== "link-in-text-block" || !block) continue;
      const link = elementOf(node);
      const parent = elementOf(block);
      measured.set(node, link && parent ? await measureLinkInText(link, parent) : gone());
    }
  } finally {
    letMove();
  }
  // Focusable content hidden from assistive technology: one Tab walk around the page for all of it.
  // Walks move focus, which can show a tooltip, so they run after every other measurement.
  const hiding = undecided.filter(({ node }) => walks(node));
  if (hiding.length > 0) {
    const targets = new Map<axe.NodeResult, HTMLElement[]>();
    for (const { node } of hiding) {
      const hidden = checksOf(node).flatMap((check) => check.relatedNodes ?? []).map((related) => elementOf(related));
      if (hidden.some((entry) => entry === null)) measured.set(node, gone());
      else targets.set(node, hidden as HTMLElement[]);
    }
    const reached = await tabReaches([...targets.values()].flat());
    for (const [node, hidden] of targets) {
      const first = reached.find((element) => hidden.some((target) => target.contains(element)));
      measured.set(node, first ? { pass: false, reason: `Tab reaches ${describe(first)}, which is hidden from assistive technology` } : { pass: true });
    }
  }
  for (const { rule, node } of undecided) {
    const verdict = measured.get(node) ?? decide(rule.id, node, gone);
    if (verdict.pass) continue;
    findings.push({ rule: rule.id, impact: rule.impact ?? null, help: rule.help, target: node.target.join(" "), summary: verdict.reason, undecided: true });
  }
  return [...findings, ...placeholderFindings];
}

/** Text {@link measureTexts} measures: a node axe could not decide, or the placeholder of a field, which axe leaves out. */
interface Measured {
  node?: axe.NodeResult | null;
  element: Element;
  required: number;
  placeholder?: boolean;
}

const placeholderHelp = "Placeholder text must have sufficient color contrast with the field behind it";

// Where a field's placeholder is drawn: its lines, as wide as the text, in the field's content box
// (centered in an input, from the top in a textarea). Not the whole content box, whose edge can
// touch the field's border.
function placeholderBoxes(field: HTMLInputElement | HTMLTextAreaElement): DOMRect[] {
  const [content] = textBoxes(field);
  const style = getComputedStyle(field, "::placeholder");
  const size = Number.parseFloat(style.fontSize);
  const line = Number.parseFloat(style.lineHeight) || size * 1.2;
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const cased = style.textTransform === "uppercase" ? field.placeholder.toUpperCase() : style.textTransform === "lowercase" ? field.placeholder.toLowerCase() : field.placeholder;
  const spacing = Number.parseFloat(style.letterSpacing) || 0;
  // A textarea shows each line of its placeholder, wrapped to its width; an input shows one line.
  const widths = (field instanceof HTMLTextAreaElement ? cased.split("\n") : [cased.replace(/\n/g, "")]).map((text) => measure.measureText(text).width + spacing * text.length);
  const wide = Math.max(...widths);
  const lines = field instanceof HTMLTextAreaElement ? widths.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / content!.width)), 0) : 1;
  const height = Math.min(content!.height, line * lines);
  const width = Math.min(content!.width, wide);
  const top = field instanceof HTMLTextAreaElement ? content!.top : content!.top + (content!.height - height) / 2;
  const align = style.textAlign;
  const end = align === "right" || align === "-webkit-right" || (align === "end" && style.direction !== "rtl") || (align === "start" && style.direction === "rtl");
  const left = align === "center" || align === "-webkit-center" ? content!.left + (content!.width - width) / 2 : end ? content!.right - width : content!.left;
  return [new DOMRect(left, top, width, height)];
}

// The text fields within `context` that show a placeholder, leaving out those axe's color-contrast
// rule leaves out: a disabled field (`disabled` or `aria-disabled`), whose text need not meet
// WCAG 1.4.3, an inert one (under `inert`, or outside an open modal <dialog>), and one that does
// not show (hidden, off the page, or clipped away).
function placeholderFields(context: axe.ElementContext): HTMLElement[] {
  const spec = context as { include?: unknown; exclude?: unknown };
  const object = typeof spec === "object" && spec !== null && !(spec instanceof Node) && !isList(spec) && ("include" in spec || "exclude" in spec);
  // axe scans the whole page for a missing or empty include.
  const empty = (part: unknown) => isList(part) && Array.from(part).length === 0;
  const whole = object ? spec.include === undefined || empty(spec.include) : empty(context);
  const include = whole ? [document.documentElement] : contextElements(object ? spec.include : context);
  const exclude = object && spec.exclude !== undefined ? contextElements(spec.exclude) : [];
  const modal = topModal();
  return elementsWithin(document).filter(
    (element): element is HTMLElement =>
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
      element.matches(":placeholder-shown:enabled") &&
      element.placeholder.trim() !== "" &&
      !closestAcross(element, '[aria-disabled="true"], [inert]') &&
      (!modal || holds(modal, element)) &&
      shows(element) &&
      include.some((root) => holds(root, element)) &&
      !exclude.some((root) => holds(root, element)),
  );
}

/** Whether a value is a list of nodes or selectors: an array, a NodeList, an HTMLCollection. */
const isList = (value: unknown): value is ArrayLike<unknown> =>
  Array.isArray(value) || value instanceof NodeList || value instanceof HTMLCollection;

// The element or its nearest ancestor matching `selector`, across the shadow roots between them.
function closestAcross(element: Element, selector: string): Element | null {
  for (let node: Element | null = element; node; node = node.parentElement ?? (node.getRootNode() instanceof ShadowRoot ? (node.getRootNode() as ShadowRoot).host : null)) {
    if (node.matches(selector)) return node;
  }
  return null;
}

// The open modal <dialog> on top, which leaves the rest of the page inert, or null. The top layer
// keeps the order dialogs opened in, which the page cannot read, so the one at its own center is it.
function topModal(): Element | null {
  const modals = [...document.querySelectorAll("dialog:modal")];
  const onTop = modals.find((dialog) => {
    const box = dialog.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && dialog.contains(hit);
  });
  return onTop ?? modals.at(-1) ?? null;
}

// Whether an element shows: visible, with a size, on the page and not clipped away by a box around
// it that hides what overflows it. A box that scrolls does not count: the field is scrolled to before
// it is measured. Nor does a box that the element is positioned outside of.
function shows(element: Element): boolean {
  if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  if (box.width <= 1 || box.height <= 1 || box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return false;
  const { position } = getComputedStyle(element);
  if (position === "fixed") return true;
  // An absolutely positioned element escapes the boxes between it and the one it is positioned in.
  const container = position === "absolute" ? (element as HTMLElement).offsetParent : null;
  let escaped = container !== null;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent === container) escaped = false;
    if (escaped) continue;
    const style = getComputedStyle(parent);
    const clips = (value: string) => value === "hidden" || value === "clip";
    if (!clips(style.overflowX) && !clips(style.overflowY)) continue;
    const clip = parent.getBoundingClientRect();
    if (Math.min(box.right, clip.right) - Math.max(box.left, clip.left) <= 1 || Math.min(box.bottom, clip.bottom) - Math.max(box.top, clip.top) <= 1) return false;
  }
  return true;
}

// The elements an axe context names: nodes, selectors, and paths into open shadow roots. A
// selector into a frame names nothing here, as the kit measures only the page itself.
function contextElements(part: unknown): Element[] {
  if (part instanceof Document) return [part.documentElement];
  if (part instanceof ShadowRoot) return [...part.children];
  if (part instanceof Element) return [part];
  if (typeof part === "string") return [...document.querySelectorAll(part)];
  if (part instanceof NodeList || part instanceof HTMLCollection) return [...part].flatMap((node) => contextElements(node));
  if (typeof part === "object" && part !== null && "fromShadowDom" in part) return throughShadow((part as { fromShadowDom: string[] }).fromShadowDom);
  // A path through frames of one step stays on the page.
  if (typeof part === "object" && part !== null && "fromFrames" in part) {
    const steps = (part as { fromFrames: unknown[] }).fromFrames;
    return steps.length === 1 ? (Array.isArray(steps[0]) ? throughShadow(steps[0] as string[]) : contextElements(steps[0])) : [];
  }
  if (!Array.isArray(part)) return [];
  // In a list, an entry that is an array is a path through frames: one step stays on the page.
  return part.flatMap((entry) => (!Array.isArray(entry) ? contextElements(entry) : entry.length !== 1 ? [] : Array.isArray(entry[0]) ? throughShadow(entry[0]) : contextElements(entry[0])));
}

// The elements a path of selectors names, each step inside the open shadow roots of the last.
function throughShadow(path: string[]): Element[] {
  let found: Element[] = [document.documentElement];
  for (const [index, selector] of path.entries()) {
    found = found.flatMap((host) => {
      const scope = index === 0 ? document : host.shadowRoot;
      return scope ? [...scope.querySelectorAll(selector)] : [];
    });
  }
  return found;
}

// Whether `root` holds `element`, across the shadow roots between them.
function holds(root: Element, element: Element): boolean {
  for (let node: Node | null = element; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) if (node === root) return true;
  return false;
}

// A selector for an element, for a finding: its id, or its place under the nearest ancestor with one.
// Inside a shadow root, the host's selector comes first, then the path within the root, as
// Playwright's CSS selectors reach into open shadow roots.
function selectorOf(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  const steps: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.id && root.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
      steps.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    const siblings = node.parentElement ? [...node.parentElement.children] : [...root.children];
    const kin = siblings.filter((sibling) => sibling.localName === node!.localName);
    steps.unshift(kin.length > 1 ? `${node.localName}:nth-of-type(${kin.indexOf(node) + 1})` : node.localName);
  }
  const path = steps.join(" > ");
  return root instanceof ShadowRoot ? `${selectorOf(root.host)} ${path}` : path;
}

/** The checks a node did not pass: in axe's results, an undecided node lists only those. */
const checksOf = (node: axe.NodeResult) => [...node.any, ...node.all, ...node.none];

/** Whether settling a node takes a Tab walk: when the checks it did not pass are about focus under a modal. */
const walks = (node: axe.NodeResult) => checksOf(node).length > 0 && checksOf(node).every((check) => check.id === "focusable-modal-open");

/** Settles one node axe could not decide by what the page holds, where the gate knows how; anything else fails with axe's message. */
function decide(rule: string, node: axe.NodeResult, gone: () => Verdict): Verdict {
  const open = checksOf(node);
  const message = open.map((check) => check.message).join("; ");
  const element = elementOf(node);
  if (!element) return gone();
  if (open.length > 0 && open.every((check) => check.id === "aria-valid-attr-value" && (check.data as { messageKey?: string } | null)?.messageKey === "controlsWithinPopup")) {
    return popupControlsExist(element) ? { pass: true } : { pass: false, reason: message };
  }
  if (open.length > 0 && open.every((check) => check.id === "no-implicit-explicit-label")) {
    return labelSaysNoMore(element) ? { pass: true } : { pass: false, reason: message };
  }
  if (rule === "form-field-multiple-labels") {
    // Which label names the field is settled when aria-labelledby names it, as it outranks every <label>.
    return named(element, "aria-labelledby").length > 0 ? { pass: true } : { pass: false, reason: message };
  }
  return { pass: false, reason: message };
}

/** The element an axe selector names, when it still finds exactly one in the page. */
// The element axe found, while it is still on the page; else the one its selector names.
function elementOf(node: { target: axe.UnlabelledFrameSelector | string[]; element?: HTMLElement }): HTMLElement | null {
  if (node.element?.isConnected) return node.element;
  const { target } = node;
  const selector = target.at(-1);
  if (typeof selector !== "string" || target.length !== 1) return null;
  const found = document.querySelectorAll<HTMLElement>(selector);
  return found.length === 1 ? found[0]! : null;
}

/** An element as a person would find it in a failure: its tag, its id or its text. */
const describe = (element: Element) => `<${element.localName}${element.id ? `#${element.id}` : ""}> "${(element.textContent ?? "").trim().slice(0, 40) || element.getAttribute("aria-label") || ""}"`;

// Whether every element a popup trigger's `aria-controls` names is on the page, or the trigger is
// collapsed (its popup need not exist yet).
function popupControlsExist(element: Element): boolean {
  if (element.getAttribute("aria-expanded") === "false") return true;
  const ids = (element.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean);
  return ids.length > 0 && ids.every((id) => element.ownerDocument.getElementById(id) !== null);
}

// Text as lowercase words.
const words = (text: string | null | undefined) => (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);

// The words of an element's text, each text node apart, as adjacent nodes ("oats" and "1 cup") read as separate words.
function wordsIn(element: Element | null): string[] {
  if (!element) return [];
  const found: string[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(...words(node.textContent));
  return found;
}

// The words of the elements an ID-list attribute (`aria-labelledby`, `aria-describedby`) points at.
const named = (element: Element, attribute: string) => (element.getAttribute(attribute) ?? "").split(/\s+/).flatMap((id) => (id ? wordsIn(element.ownerDocument.getElementById(id)) : []));

// Whether the <label> around an ARIA toggle says nothing its name and description leave out: a
// <label> does not name an ARIA widget, so the words it holds must reach assistive technology another way.
function labelSaysNoMore(element: Element): boolean {
  const conveyed = new Set([...named(element, "aria-labelledby"), ...words(element.getAttribute("aria-label")), ...wordsIn(element), ...named(element, "aria-describedby")]);
  return wordsIn(element.closest("label")).every((word) => conveyed.has(word));
}

// Presses Tab once around the page from where focus is, two frames apart, and returns each element
// inside one of `targets` that Tab focuses while it is still hidden from assistive technology when
// the focus event reaches the document (after the page's own handlers, which may show it). Focus
// goes back where it was, with a focus ring only if it had one, and nothing focused if nothing was,
// and so does the selection or a field's caret. It throws when the walk changed what is open on
// the page, which it cannot change back.
async function tabReaches(targets: HTMLElement[]): Promise<HTMLElement[]> {
  const start = document.activeElement;
  const ring = start?.matches(":focus-visible") ?? false;
  const selection = selectionOf(start);
  const opened = openState();
  const stops = document.querySelectorAll("a[href], button, input, select, textarea, [tabindex], [contenteditable]").length;
  const reached = new Set<HTMLElement>();
  const watch = (event: FocusEvent) => {
    const focused = event.target as HTMLElement;
    if (focused.closest('[aria-hidden="true"]') && targets.some((target) => target.contains(focused))) reached.add(focused);
  };
  document.addEventListener("focusin", watch);
  try {
    const visited = new Set<Element | null>();
    for (let press = 0; press < stops + 2; press++) {
      await pressTab();
      // A person's next press comes frames later, and a focus trap may send focus back on the next
      // frame (Base UI's does in WebKit): pressing sooner would tab past the trap and out of the page.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Focus that lands where it has landed before has been all the way around: the presses
      // that follow would go the same way, so the walk ends there instead of pressing on to the count.
      if (visited.has(document.activeElement)) break;
      visited.add(document.activeElement);
    }
  } finally {
    document.removeEventListener("focusin", watch);
  }
  const active = document.activeElement;
  const back = start !== document.body && (start instanceof HTMLElement || start instanceof SVGElement) && start.isConnected ? start : null;
  // Focused by the last press, the element keeps the ring the key gave it unless it is focused afresh.
  if (active instanceof HTMLElement || active instanceof SVGElement) {
    if (active !== back || active.matches(":focus-visible") !== ring) active.blur();
  }
  // A typed variable, not a literal: TypeScript 5.9's DOM types, which apps still build with, lack focusVisible.
  const again: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: ring };
  if (back && document.activeElement !== back) back.focus(again);
  selection();
  // What the walk's focus showed (a tooltip, a fanned stack) eases back before the page is compared,
  // and what closes or opens on a timer once focus moves gets a second to settle.
  await settleTransitions();
  let changed = changedState(opened, openState());
  for (const deadline = performance.now() + 1000; changed && performance.now() < deadline; changed = changedState(opened, openState())) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  if (changed) {
    throw new Error(
      `audit: its Tab walk changed what is open on the page and cannot change it back: ${changed}. ` +
        "The walk runs when a modal hides the page from assistive technology without making it inert, to learn whether Tab still reaches what it hides. " +
        "Audit the page before that opens, or make what the modal hides inert, so axe decides without the walk.",
    );
  }
  return [...reached];
}

// What is open on the page, as triggers and popups state it: each `aria-expanded`, and each
// <dialog>, <details> and popover.
function openState(): Map<Element, string> {
  const state = new Map<Element, string>();
  for (const element of document.querySelectorAll("[aria-expanded]")) state.set(element, element.getAttribute("aria-expanded") === "true" ? "expanded" : "collapsed");
  for (const element of document.querySelectorAll("dialog, details, [popover]")) state.set(element, element.matches("[open], :popover-open") ? "open" : "closed");
  return state;
}

// The first difference between two `openState`s, in words, or null when there is none. Only what
// was on the page both times counts: content that arrived or left on its own is no change the walk made.
function changedState(before: Map<Element, string>, after: Map<Element, string>): string | null {
  for (const [element, was] of before) {
    const now = after.get(element);
    if (now !== undefined && now !== was) return `${describe(element)} went from ${was} to ${now}`;
  }
  return null;
}

// Puts back, when called, the selection as it is now: a text field's caret or selected text when
// one has focus (Tab into a field selects all of it), else the page's selection.
function selectionOf(focused: Element | null): () => void {
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, selectionDirection } = focused;
    // A field that has no caret (a checkbox, a number field) reports null.
    if (selectionStart === null || selectionEnd === null) return () => undefined;
    return () => focused.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  }
  const page = document.getSelection();
  /* istanbul ignore if @preserve -- a document in a page always has a selection */
  if (!page) return () => undefined;
  const ranges = Array.from({ length: page.rangeCount }, (_, index) => page.getRangeAt(index).cloneRange());
  return () => {
    page.removeAllRanges();
    for (const range of ranges) page.addRange(range);
  };
}

// The contrast WCAG 1.4.3 asks of the element's text: axe's own figure when it gave one, else 3:1
// for large text (24px, or 18.66px bold) and 4.5:1 for the rest.
function requiredRatio(element: Element, expected: string | undefined, pseudo: string | null = null): number {
  const stated = expected ? Number.parseFloat(expected) : Number.NaN;
  if (Number.isFinite(stated)) return stated;
  const style = getComputedStyle(element, pseudo);
  const size = Number.parseFloat(style.fontSize);
  const bold = Number.parseInt(style.fontWeight, 10) >= 700;
  return size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
}

// A color as sRGB channels from 0 to 255 and alpha from 0 to 1.
interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Any color the browser computes (`oklch(…)`, `color(srgb …)`, `rgb(…)`) as sRGB, by painting it on a canvas. */
function toRgba(color: string): Rgba {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  context.canvas.width = 1;
  context.canvas.height = 1;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return { r: r!, g: g!, b: b!, a: a! / 255 };
}

const linear = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ({ r, g, b }: Rgba) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

// WCAG's contrast ratio between two opaque colors.
function contrast(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** `top` painted over an opaque `under`. */
const over = (top: Rgba, under: Rgba): Rgba => ({
  r: top.r * top.a + under.r * (1 - top.a),
  g: top.g * top.a + under.g * (1 - top.a),
  b: top.b * top.a + under.b * (1 - top.a),
  a: 1,
});

/** The boxes of the element's own text on the screen, one per line; for a text field, its content box. */
function textBoxes(element: Element): DOMRect[] {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const inset = (side: "Top" | "Right" | "Bottom" | "Left") => Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) + Number.parseFloat(style.getPropertyValue(`padding-${side.toLowerCase()}`));
    return [new DOMRect(box.left + inset("Left"), box.top + inset("Top"), box.width - inset("Left") - inset("Right"), box.height - inset("Top") - inset("Bottom"))];
  }
  const boxes: DOMRect[] = [];
  const range = document.createRange();
  for (const child of element.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
    range.selectNodeContents(child);
    boxes.push(...[...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0));
  }
  return boxes;
}

/** A letter's cell on the screen: its corners, in order, and the box around them. */
interface Cell {
  box: DOMRect;
  corners: DOMPoint[];
}

// The cells of SVG text's letters, each turned as it is drawn (text set on a curve turns each
// letter), so a letter is measured against what is behind it and not the box around it. Null for
// other text, and for SVG text with markup inside, which textBoxes measures by its lines.
function letterCells(element: Element): Cell[] | null {
  if (!(element instanceof SVGTextContentElement) || [...element.childNodes].some((child) => child.nodeType !== Node.TEXT_NODE)) return null;
  const matrix = element.getScreenCTM();
  if (!matrix) return null;
  const text = element.textContent ?? "";
  const cells: Cell[] = [];
  for (let index = 0; index < element.getNumberOfChars(); index++) {
    if (!text[index]?.trim()) continue;
    const extent = element.getExtentOfChar(index);
    const start = element.getStartPositionOfChar(index);
    const end = element.getEndPositionOfChar(index);
    const angle = (element.getRotationOfChar(index) * Math.PI) / 180;
    const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
    const advance = Math.hypot(end.x - start.x, end.y - start.y);
    // The extent is the box around the turned cell, so the cell's height comes from it.
    const height = cos >= sin ? (extent.height - advance * sin) / cos : (extent.width - advance * cos) / sin;
    const center = { x: extent.x + extent.width / 2, y: extent.y + extent.height / 2 };
    const along = { x: Math.cos(angle), y: Math.sin(angle) };
    const across = { x: -along.y, y: along.x };
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([a, b]) => new DOMPoint(center.x + (a! * advance * along.x + b! * height * across.x) / 2, center.y + (a! * advance * along.y + b! * height * across.y) / 2).matrixTransform(matrix));
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const box = new DOMRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (box.width > 0 && box.height > 0) cells.push({ box, corners });
  }
  return cells;
}

// Whether a point is inside a cell's corners, which go round it in order.
function insideCell(corners: { x: number; y: number }[], x: number, y: number): boolean {
  const sides = corners.map((corner, index) => {
    const next = corners[(index + 1) % corners.length]!;
    return Math.sign((next.x - corner.x) * (y - corner.y) - (next.y - corner.y) * (x - corner.x));
  });
  return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
}

// The opacity the element's text is painted with: its own and every ancestor's, multiplied.
function paintedOpacity(element: Element): number {
  let opacity = 1;
  for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number.parseFloat(getComputedStyle(node).opacity);
  return opacity;
}

// Waits until the page has painted: what the browser reports to a ResizeObserver, in the frame before
// the first paint, sets state a person meets (a scrolling region becomes a tab stop once it overflows),
// and a test that scans as soon as its render returns would otherwise see the page before it. The
// reports come after the frame's animation callbacks, so the second frame is the first after them.
async function painted(): Promise<void> {
  // Pending web fonts move text and bump the loaded-font count in paintSnapshot once they settle.
  const ready = document.fonts?.ready;
  if (ready) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ready.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  for (let frame = 0; frame < 2; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
}

// Waits for the page's running CSS transitions, such as the colors easing after a switch to dark,
// and for a settle with no Animation object, such as the outline a scroll just above moved (X-ray's
// own plain style write, marked data-ouro-settling while it is pending), so text is measured as it
// rests. Gives up after 3 seconds total.
async function settleTransitions(): Promise<void> {
  const deadline = performance.now() + 3000;
  const running = document.getAnimations().filter((animation) => animation instanceof CSSTransition && animation.playState === "running");
  const finished = Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
  await Promise.race([finished, new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - performance.now())))]);
  // A settle with no Animation object marks itself with data-ouro-settling only once its own listener
  // (a 'scroll' handler, say) reacts: give it the frame that takes before checking, so an element that
  // has not yet reacted is not read as settled already (ourostack/ouro-ui#3361).
  await new Promise((resolve) => requestAnimationFrame(resolve));
  while (document.querySelector("[data-ouro-settling]") && performance.now() < deadline) await new Promise((resolve) => requestAnimationFrame(resolve));
}

// Whether an element shows, with an area, and its box stays where it is over a frame. As Playwright
// does, a box hidden with `visibility` does not show.
async function showsAndHoldsStill(element: Element): Promise<boolean> {
  const before = element.getBoundingClientRect();
  if (!element.isConnected || !element.checkVisibility({ visibilityProperty: true }) || before.width === 0 || before.height === 0) return false;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const after = element.getBoundingClientRect();
  return element.isConnected && after.x === before.x && after.y === before.y && after.width === before.width && after.height === before.height;
}

// The element's box as a canvas, two frames after a change to what it shows. Only the element is
// taken: the browser paints a whole long page's screenshot wrongly away from where it is scrolled.
async function screenshot(element: Element): Promise<CanvasRenderingContext2D> {
  await new Promise((resolve) => requestAnimationFrame(resolve));
  // Vitest's Node process, which runs Playwright, can stall for seconds on other work while the page
  // holds still, and the stall counts against the limit. A box that shows and holds still gets one
  // try long enough to wait out the runner (#1668: a shorter first try ran out on each such box on
  // a loaded runner, and spent its seconds for nothing before the longer one); a box with no area,
  // hidden, or moving gets a short one, since Playwright never takes it.
  const timeout = (await showsAndHoldsStill(element)) ? 20_000 : 5000;
  const image = new Image();
  // `caret: "initial"`: hiding the caret, Playwright leaves an empty style attribute on the focused
  // field. The measuring rules hide the caret themselves.
  const data = await page.screenshot({ save: false, element, animations: "disabled", caret: "initial", timeout });
  image.src = `data:image/png;base64,${data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  return context;
}

// The attributes on <html> that switch the measuring rules on.
const stillOn = "data-ouro-measure-still";
const hideOn = "data-ouro-measure-hide";

// A measuring rule: its declarations for each of its selectors, while `switchOn` is set on <html>.
function measuringRule(switchOn: string, selectors: string, declarations: string): string {
  return `${selectors.split(", ").map((selector) => `:where(:root[${switchOn}]) ${selector}`).join(", ")} { ${declarations} } `;
}

/**
 * What keeps the page still while a measuring rule goes on and comes off: no color it changes
 * eases there or back, as a link's underline does over its transition. A document's style sheet
 * does not reach into shadow roots, so an element there can still ease.
 *
 * @claim "no color it changes eases there or back" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves no transition running when it is done, its own text's or a link's elsewhere on the page)
 */
const still = measuringRule(stillOn, "body *, body *::before, body *::after", "transition: none !important;");

/**
 * The rule that hides glyphs while the page behind them is screenshotted: the element's, and all
 * other text on the page too, as a tall heading's descenders reach into the line below, except
 * other text drawn over the element's, which is what it is seen against.
 *
 * @claim "and all other text on the page too" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > measures a heading's second line against the page, not the descenders of the line above)
 * @claim "except other text drawn over the" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails text that other text is drawn over, as a tag without a background over a line)
 */
const hideGlyphs =
  measuringRule(hideOn, "body *", "-webkit-text-fill-color: transparent !important; text-shadow: none !important; text-decoration-color: transparent !important; caret-color: transparent !important;") +
  measuringRule(hideOn, "[data-ouro-measure-keep]", "-webkit-text-fill-color: currentcolor !important;") +
  measuringRule(hideOn, "svg text, svg tspan", "fill: transparent !important; stroke: transparent !important;") +
  measuringRule(
    hideOn,
    "[data-ouro-measure], [data-ouro-measure] *",
    "color: transparent !important; -webkit-text-fill-color: transparent !important; fill: transparent !important; stroke: transparent !important; " +
      "text-shadow: none !important; text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important;",
  ) +
  measuringRule(hideOn, "[data-ouro-measure-layer]", "opacity: 0 !important; transition: none !important;") +
  measuringRule(hideOn, "::placeholder", "color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important;");

// The measuring rules sit in one style sheet that stays on the page while it is measured, each switched on by an
// attribute on <html>. Adding or removing a style sheet makes WebKit collect every rule on the page again, which cost
// each screenshot about half a second in TimeGrid's Locales story, where switching an attribute only restyles the page
// (ourostack/ouro-ui#5780). `:where()` leaves each rule the specificity it has without the switch. The still rule stays on
// from the first picture until the measuring is done ({@link letMove}), as each restyle of a large page costs a tenth of a
// second in WebKit.
let measuringSheet: HTMLStyleElement | undefined;

// Hides the page's glyphs for a screenshot: the measuring rules go on, last in <head>, after the page's own.
function hideText(): void {
  if (!measuringSheet?.isConnected || measuringSheet !== document.head.lastElementChild) {
    measuringSheet ??= document.createElement("style");
    measuringSheet.textContent = still + hideGlyphs;
    document.head.append(measuringSheet);
  }
  document.documentElement.setAttribute(stillOn, "");
  document.documentElement.setAttribute(hideOn, "");
}

// Takes the glyph rule off the page, leaving the still rule on, so the page takes its own colors again while nothing
// eases and nothing is left in motion for the next measurement to wait for.
function lift(): void {
  document.documentElement.removeAttribute(hideOn);
}

// Takes the still rule off once the measuring is done: the page restyles first, so the colors the glyph rule took away
// come back while nothing eases, and only then do transitions run again.
function letMove(): void {
  if (!document.documentElement.hasAttribute(stillOn)) return;
  lift();
  document.documentElement.getBoundingClientRect();
  document.documentElement.removeAttribute(stillOn);
}

// Takes the measuring rules' style sheet off the page once its measuring is done.
function dropMeasuringRules(): void {
  letMove();
  measuringSheet?.remove();
}

/**
 * Measures text contrast that axe left undecided: waits for running transitions, hides the
 * element's glyphs, screenshots the page and finds the worst pixel behind each line of its
 * text. Anything drawn over the text (an outline, a tag, a veil) counts as behind it, since it
 * is what the text is seen against.
 * Passes when the text color, as painted over that pixel, meets `required` (4.5 or 3). Where an open
 * popup covers the text (its shadow too), the covered part is hidden while it is open, and only what
 * still shows is measured. It puts back every scroll position it moves, leaves nothing on the
 * focused field, and leaves no color easing outside shadow roots. Text the page does not scroll onto
 * the screen, as a popup's scroll lock can hold it, is left out: no picture of the screen shows its
 * pixels, no one sees it while the page is held, and a scan with the popup closed measures it.
 * Text taller than the screen is measured part by part, each part scrolled onto the screen in turn,
 * and the worst part decides it.
 *
 * @example
 * const verdict = await measureTextContrast(label, 4.5);
 * expect(verdict).toEqual({ pass: true });
 * @claim "Text taller than the screen is measured part by part" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > fails a tall paragraph whose gradient darkens below the fold, and names the part below the fold that fails)
 * @claim "and the worst part decides it" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes the same tall paragraph over plain white, as every part of its text meets 4.5:1)
 * @claim "Measures text contrast that axe left undecided" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes text over a gradient when every pixel behind it meets 4.5:1, and fails faint text over the same gradient)
 * @claim "Measures text contrast that axe left undecided" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > measures a line drawn over text as what the text is seen against, though axe never sees it)
 * @claim "Measures text contrast that axe left undecided" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > measures text once its color transitions finish, as after a switch to dark)
 * @claim "Passes when the text color, as" registry/ouro/lib/ouro/testing/axe.ts verify:fileLine(registry/ouro/lib/ouro/testing/axe.ts, /\? 3 : 4\.5;/)
 * @claim "Where an open popup covers the" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes text an open popup covers once the popup shuts it off from assistive technology, and measures what still shows)
 * @claim "Where an open popup covers the" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > passes page text a popup's layer covers, which hides it while the popup is open, and measures what still shows)
 * @claim "Where an open popup covers the" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > counts a popup's shadow on the text as the popup's, as it is drawn by the open popup)
 * @claim "It puts back every scroll position it moves" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > puts back every scroll position it moves to measure text, the page's and a scrolled box's)
 * @claim "It puts back every scroll position it moves" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > puts back the scroll position of a scrolled box inside a shadow root)
 * @claim "leaves nothing on the focused field" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves no trace on the focused field when it screenshots the page)
 * @claim "and leaves no color easing" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves no transition running when it is done, its own text's or a link's elsewhere on the page)
 * @claim "Text the page does not scroll onto" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves out text below the fold that a page held still cannot scroll onto the screen, rather than measuring it against the pixels there)
 * @claim "Text the page does not scroll onto" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > leaves out text below the fold under a page held still that shares a box with text on the screen, rather than measuring it against pixels the screen does not show)
 * @claim "Text the page does not scroll onto" registry/ouro/lib/ouro/testing/axe.test.ts verify:testExists(registry/ouro/lib/ouro/testing/axe.test.ts::audit > measures text on the screen under a page held still as it shows)
 */
async function measureTextContrast(element: Element, required: number): Promise<Verdict> {
  try {
    return await keepingScroll(async () => (await measureTexts(element, [{ element, required }], true))[0]!);
  } finally {
    dropMeasuringRules();
  }
}

// The elements whose own text is drawn over the text of `measured` (half a line's height or more,
// so a line's descenders reaching into the next do not count, even in a face with tall lines),
// outside those elements.
function overlappingText(measured: Element[]): Set<Element> {
  const lines = measured.flatMap((element) => textBoxes(element));
  const kept = new Set<Element>();
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || kept.has(parent) || !node.textContent?.trim() || measured.some((element) => element.contains(parent))) continue;
    range.selectNodeContents(node);
    const over = [...range.getClientRects()].some((box) =>
      lines.some((line) => Math.min(box.right, line.right) - Math.max(box.left, line.left) > 0 && Math.min(box.bottom, line.bottom) - Math.max(box.top, line.top) >= line.height / 2),
    );
    if (over) kept.add(parent);
  }
  return kept;
}

// A held page's picture is the screen, whichever box inside it is measured, and its scrolls do not
// stick: the groups in one popup layer (or all outside any) share one measurement, of the box that
// holds them all, so a dialog's separate blocks of text cost one picture, not one each.
function sharingPicture(byRoot: Map<Element, Measured[]>): Map<Element, Measured[]> {
  if (byRoot.size < 2 || !viewportHeld()) return byRoot;
  const layers = new Map<Element | null, Element[]>();
  for (const root of byRoot.keys()) {
    const layer = root.closest("[data-base-ui-portal]");
    layers.set(layer, [...(layers.get(layer) ?? []), root]);
  }
  const merged = new Map<Element, Measured[]>();
  for (const roots of layers.values()) {
    let around: Element = roots[0]!;
    for (const root of roots.slice(1)) while (!around.contains(root)) around = around.parentElement!;
    merged.set(around, roots.flatMap((root) => byRoot.get(root)!));
  }
  return merged;
}

// The element's largest ancestor (or itself) that fits on the screen, below <body> and within the
// popup layer it is in, if any, since the measuring tells a layer's pixels by hiding it.
function screenRoot(element: Element): Element {
  let root = element;
  for (let parent: HTMLElement | null = element.parentElement; parent && parent !== document.body && !root.hasAttribute("data-base-ui-portal"); parent = parent.parentElement) {
    // A box larger than the screen inside a box that scrolls it and fits, such as a long list's
    // group: the box that scrolls holds its text, which is scrolled to there, so its rows share
    // pictures of it instead of one picture each (ourostack/ouro-ui#1520).
    if (!fits(parent)) {
      const scroller = scrollerAround(parent);
      if (!scroller || !fits(scroller)) break;
      parent = scroller;
    }
    root = parent;
  }
  return root;
}

// Whether a box fits on the screen and has a size: a box with no size, such as a popup's container
// around its fixed popup, cannot be screenshotted.
function fits(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.width <= window.innerWidth && box.height <= window.innerHeight && box.width > 0 && box.height > 0;
}

// The nearest box around an element that clips it by scrolling, below <body>, within its popup layer.
function scrollerAround(element: Element): HTMLElement | undefined {
  if (element.hasAttribute("data-base-ui-portal")) return undefined;
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if ([overflowX, overflowY].some((overflow) => overflow === "auto" || overflow === "scroll")) return node;
    if (node.hasAttribute("data-base-ui-portal")) return undefined;
  }
  return undefined;
}

// The part of an element that non-scrollable ancestors (overflow: hidden or clip, such as line-clamp or truncate)
// never scroll into view, up to `root`.
function fixedClip(element: Element, root: Element): DOMRect | null {
  let clip: DOMRect | null = null;
  for (let parent = element.parentElement; parent; parent = parent === root ? null : parent.parentElement) {
    const style = getComputedStyle(parent);
    const clipX = style.overflowX === "hidden" || style.overflowX === "clip";
    const clipY = style.overflowY === "hidden" || style.overflowY === "clip";
    if (!clipX && !clipY) continue;
    const box = parent.getBoundingClientRect();
    const next = new DOMRect(clipX ? box.left : -1e9, clipY ? box.top : -1e9, clipX ? box.width : 2e9, clipY ? box.height : 2e9);
    clip = clip ? meet(clip, next) : next;
  }
  return clip;
}

// Each text line of `element` trimmed to what non-scrollable clips can ever paint; lines permanently
// hidden outside overflow:hidden|clip (such as clamped overflow lines) are left out.
function paintableTextBoxes(element: Element, root: Element): DOMRect[] {
  const boxes = textBoxes(element);
  const fixed = fixedClip(element, root);
  if (!fixed) return boxes;
  return boxes.map((box) => meet(box, fixed)).filter((box) => box.width >= 1 && box.height >= 1);
}

// Whether all of an element's paintable text shows: inside every box that clips it up to `root`, and the screen.
function inView(element: Element, root: Element): boolean {
  const clip = clipAround(element, root);
  const boxes = paintableTextBoxes(element, root);
  return boxes.length > 0 && boxes.every((box) => box.left >= clip.left - 1 && box.right <= clip.right + 1 && box.top >= clip.top - 1 && box.bottom <= clip.bottom + 1);
}

// Whether the page is held: its viewport's overflow hidden or clipped. The viewport takes <html>'s
// overflow when <html> sets one, and <body>'s otherwise, as Base UI's scroll lock reads it.
function viewportHeld(): boolean {
  const html = getComputedStyle(document.documentElement).overflowY;
  return /hidden|clip/.test(html === "visible" ? getComputedStyle(document.body).overflowY : html);
}

// A transparent box over the viewport, which no pointer, hit test or assistive technology meets.
function viewportFrame(): HTMLElement {
  const frame = document.createElement("div");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("data-ouro-measure-frame", "");
  frame.style.cssText = "position:fixed;inset:0;pointer-events:none;background:transparent;z-index:-1";
  return frame;
}

// Whether a box on the screen covers the centre of a screen pixel: a sliver of text at the edge
// of a held page, short of any pixel's centre, shows nothing to measure.
function onScreenBox(left: number, top: number, right: number, bottom: number): boolean {
  const covers = (start: number, end: number, size: number) => Math.ceil(Math.max(0, start) - 0.5) + 0.5 < Math.min(size, end);
  return covers(left, right, window.innerWidth) && covers(top, bottom, window.innerHeight);
}

// Whether any of an element's text is on the screen now. Text the page did not scroll onto the
// screen has no picture to be measured in.
function onScreen(element: Element): boolean {
  return textBoxes(element).some((box) => onScreenBox(box.left, box.top, box.right, box.bottom));
}

// The part of the screen an element's text inside `root` can show through: the screen, cut by every
// box below `root` that clips it.
function clipAround(element: Element, root: Element): DOMRect {
  let clip = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  for (let parent = element.parentElement; parent; parent = parent === root ? null : parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const box = parent.getBoundingClientRect();
    const left = Math.max(clip.left, box.left);
    const top = Math.max(clip.top, box.top);
    clip = new DOMRect(left, top, Math.min(clip.right, box.right) - left, Math.min(clip.bottom, box.bottom) - top);
  }
  return clip;
}

// Whether a box lies within a clip, whole.
const within = (box: DOMRect, clip: DOMRect) => box.left >= clip.left && box.right <= clip.right && box.top >= clip.top && box.bottom <= clip.bottom;

// Scrolls the line `line` returns to the centre of what shows it: each box around `element` that
// scrolls, innermost first, and then the window.
function scrollLineToCentre(element: Element, line: () => DOMRect): void {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (![overflowX, overflowY].some((overflow) => overflow === "auto" || overflow === "scroll")) continue;
    const box = line();
    const frame = node.getBoundingClientRect();
    node.scrollTo({
      left: node.scrollLeft + box.left + box.width / 2 - frame.left - node.clientLeft - node.clientWidth / 2,
      top: node.scrollTop + box.top + box.height / 2 - frame.top - node.clientTop - node.clientHeight / 2,
      behavior: "instant",
    });
  }
  const box = line();
  window.scrollTo({
    left: window.scrollX + box.left + box.width / 2 - window.innerWidth / 2,
    top: window.scrollY + box.top + box.height / 2 - window.innerHeight / 2,
    behavior: "instant",
  });
}

// Where the centre of the screen falls in an element's text: the offset from the element's top of
// the line nearest it.
function centreOffset(element: Element): number {
  const middle = (box: DOMRect) => Math.abs(box.top + box.height / 2 - window.innerHeight / 2);
  const nearest = textBoxes(element).reduce((best, box) => (middle(box) < middle(best) ? box : best));
  return Math.round(nearest.top - element.getBoundingClientRect().top);
}

// The part of the screen a picture of `root` shows an element's text through: the screen, cut by the
// boxes that clip the text below `root`, and by `root`'s own box, which the picture takes.
function regionOf(element: Element, root: Element): DOMRect {
  const clip = clipAround(element, root);
  const rect = root.getBoundingClientRect();
  const left = Math.max(clip.left, rect.left);
  const top = Math.max(clip.top, rect.top);
  return new DOMRect(left, top, Math.min(clip.right, rect.right) - left, Math.min(clip.bottom, rect.bottom) - top);
}

// Whether a box covers at least a pixel of a region, in both directions.
const overlaps = (box: DOMRect, region: DOMRect) => Math.min(box.right, region.right) - Math.max(box.left, region.left) >= 1 && Math.min(box.bottom, region.bottom) - Math.max(box.top, region.top) >= 1;

// Start a screenful at the line just scrolled into view, not at earlier lines behind a sticky header.
function fromLine(region: DOMRect, line: DOMRect): DOMRect {
  const top = Math.max(region.top, line.top);
  return new DOMRect(region.left, top, region.width, Math.max(0, region.bottom - top));
}

// Measures the parts of each passing item's text that the first picture did not show whole, one
// line at a time: the line is scrolled to the centre of the screen and the screen is shot again,
// measuring every item still passing, so a line is measured against the pixels behind it. A part
// that fails replaces the verdict with the line it is centred on. A line no scroll brings whole into
// its region gives up its item's other lines too, as text no scroll reaches stays out. A held page's
// scrolls do not stick (#1965), so there the first picture is the whole measurement.
async function measureParts(root: Element, items: Measured[], verdicts: Map<Measured, Verdict>, last: boolean, anchored?: Element, firstRegion?: DOMRect): Promise<void> {
  if (viewportHeld()) return;
  const tried = new Map<Measured, Set<number>>(items.map((item) => [item, new Set<number>()]));
  let anchoredRegion = firstRegion;
  for (;;) {
    let next: { item: Measured; index: number } | undefined;
    for (const item of items) {
      if (!verdicts.get(item)!.pass) continue;
      const region = item.element === anchored && anchoredRegion ? anchoredRegion : regionOf(item.element, root);
      const seen = tried.get(item)!;
      // A line the last picture showed whole is measured, so a later scroll that takes it off the screen
      // does not bring it back: a screenful of lines costs one picture, not one each. Lines permanently
      // clipped away by overflow:hidden|clip (such as line-clamp) can never be scrolled into view.
      const fixed = fixedClip(item.element, root);
      const boxes = textBoxes(item.element);
      boxes.forEach((box, i) => {
        const shown = fixed ? meet(box, fixed) : box;
        if (shown.width < 1 || shown.height < 1 || within(shown, region)) seen.add(i);
      });
      const index = boxes.findIndex((_, i) => !seen.has(i));
      if (index >= 0) {
        next = { item, index };
        break;
      }
    }
    if (!next) return;
    const { item, index } = next;
    const seen = tried.get(item)!;
    seen.add(index);
    scrollLineToCentre(item.element, () => textBoxes(item.element)[index]!);
    // The scroll lands within two frames, and only then is the line checked.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!textBoxes(item.element).some((box, i) => i === index && within(box, regionOf(item.element, root)))) textBoxes(item.element).forEach((_, i) => seen.add(i));
    // An item is measured only where its text shows: a line a box clips is not on the screen to a
    // reader, whatever the page behind it shows.
    const regions = new Map<Element, DOMRect>(items.map((other) => [other.element, regionOf(other.element, root)]));
    if (item.element === anchored) {
      const region = regions.get(anchored)!;
      const line = textBoxes(anchored)[index];
      if (line && overlaps(line, region)) regions.set(anchored, fromLine(region, line));
      anchoredRegion = regions.get(anchored);
    }
    const group = items.filter((other) => verdicts.get(other)!.pass && textBoxes(other.element).some((box) => overlaps(box, regions.get(other.element)!)));
    const results = await shoot(root, group, last, regions);
    group.forEach((other, i) => {
      const verdict = results[i]!;
      if (!verdict.pass) verdicts.set(other, { pass: false, reason: `${verdict.reason}, in the part of its text centred ${centreOffset(other.element)}px below its top, scrolled onto the screen` });
    });
  }
}


// Measures each element's text against screenshots of `root`, which holds them all: one, as a
// chart's many axis labels share one picture, unless some text is scrolled out of a box inside it
// (a wide table's last columns), which is scrolled to and taken with the text that then shows.
// Unless this is the `last` try, a node gone from the page throws PageChanged, so the scan runs again.
async function measureTexts(root: Element, items: Measured[], last: boolean): Promise<Verdict[]> {
  // Centered, so a sticky header does not sit over text that scrolled to the top edge, and at once: under a page's smooth
  // scrolling the screenshot could catch the page still moving, its pixels offset from the text's cells (ourostack/ouro-ui#535).
  root.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  await settleTransitions();
  const verdicts = new Map<Measured, Verdict>();
  let pending = [...items];
  while (pending.length > 0) {
    const first = pending[0]!;
    let anchored: Element | undefined;
    if (pending.length === 1 && root === first.element && !first.placeholder && !viewportHeld() && root.getBoundingClientRect().height > window.innerHeight && textBoxes(root).length > 0) {
      scrollLineToCentre(root, () => textBoxes(root)[0]!);
      anchored = root;
    } else if (first.element.isConnected && !inView(first.element, root)) {
      first.element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      // In a box inside the root that scrolls, the text goes to its top, so the text after it in a
      // long list shows too and shares the picture (ourostack/ouro-ui#1520).
      const scroller = scrollerAround(first.element);
      if (scroller && root.contains(scroller)) scroller.scrollTop += first.element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
    // A held page can put a scroll back once it lands, so where the text is counts only after that.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    // Text the scroll did not bring onto the screen (a page held still, as a popup's scroll lock can
    // hold it) is in no picture the screen takes: WebKit draws nothing below the fold of a held page.
    // No one sees it while the page is held, and a scan with the popup closed measures it, so it is
    // left out here rather than measured against pixels that are not behind it.
    if (first.element.isConnected && !onScreen(first.element)) {
      verdicts.set(first, { pass: true });
      pending = pending.slice(1);
      continue;
    }
    const batch = [first, ...pending.slice(1).filter(({ element }) => element.isConnected && inView(element, root))];
    const region = anchored ? regionOf(anchored, root) : undefined;
    const line = anchored ? textBoxes(anchored)[0] : undefined;
    const firstRegion = region && line && overlaps(line, region) ? fromLine(region, line) : undefined;
    const results = await shoot(root, batch, last, firstRegion ? new Map([[first.element, firstRegion]]) : undefined);
    for (const [index, item] of batch.entries()) verdicts.set(item, results[index]!);
    // A placeholder is one line, which the first picture measures whole.
    await measureParts(root, batch.filter((item) => !item.placeholder), verdicts, last, firstRegion ? anchored : undefined, firstRegion);
    pending = pending.filter((item) => !batch.includes(item));
  }
  return items.map((item) => verdicts.get(item)!);
}

// Whether an element lays out as a block, as axe counts one: an inline-block is one too.
const isBlock = (element: Element) => {
  const { display } = getComputedStyle(element);
  return ["block", "list-item", "table", "flex", "grid", "inline-block"].includes(display) || display.startsWith("table-");
};

// An element's text color as painted: its own, times its opacity and every ancestor's.
function paintedColor(element: Element): Rgba {
  const color = toRgba(getComputedStyle(element).color);
  return { ...color, a: color.a * paintedOpacity(element) };
}

// The boxes of the lines of text in `container` on the screen, of the elements `keep` lets in.
function lineBoxes(container: Element, keep: (element: Element) => boolean): { element: Element; box: DOMRect }[] {
  const lines: { element: Element; box: DOMRect }[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement!;
    if (!node.textContent!.trim() || !keep(element) || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight) lines.push({ element, box });
    }
  }
  return lines;
}

// A contrast ratio as axe states it: cut to two decimals.
const cut = (ratio: number) => Math.floor(ratio * 100) / 100;

// Settles axe's link-in-text-block check where axe could not read the colors, by axe's rule for
// it with its options (3:1, the same color allowed), on what a screenshot shows: the link's color
// against its block's, each painted over what is behind it, and, where something between the link
// and the block paints a background of its own, the background behind the link's text against the
// one behind the block's text around it (outside other links and inner blocks). A background is
// the mean of the pixels behind those lines, glyphs hidden, that nothing else covers.
async function measureLinkInText(link: Element, block: Element): Promise<Verdict> {
  link.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  await settleTransitions();
  const own = lineBoxes(link, () => true);
  let painted = false;
  for (let element: Element | null = link; element && element !== block; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (toRgba(style.backgroundColor).a > 0 || style.backgroundImage !== "none") painted = true;
  }
  // Without a background of its own, the link's text and the block's are on one surface.
  const around = painted
    ? lineBoxes(block, (element) => {
        if (element.closest('a[href], [role="link"]')) return false;
        for (let parent: Element | null = element; parent && parent !== block; parent = parent.parentElement) if (isBlock(parent)) return false;
        return true;
      })
    : [];
  const unseen = "axe left undecided whether it stands out from the text around it, and no text of it and around it shows to measure";
  if (own.length === 0 || (painted && around.length === 0)) return { pass: false, reason: unseen };
  // A still, transparent box over those lines: its screenshot is the page there.
  const boxes = [...own, ...around].map(({ box }) => box);
  const left = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.left))));
  const top = Math.max(0, Math.floor(Math.min(...boxes.map((box) => box.top))));
  const right = Math.min(innerWidth, Math.ceil(Math.max(...boxes.map((box) => box.right))));
  const bottom = Math.min(innerHeight, Math.ceil(Math.max(...boxes.map((box) => box.bottom))));
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  Object.assign(probe.style, { position: "fixed", left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px`, pointerEvents: "none" });
  hideText();
  document.body.append(probe);
  let context: CanvasRenderingContext2D;
  try {
    // A transformed or filtered page places a fixed box by itself, not by the screen.
    const placed = probe.getBoundingClientRect();
    if (Math.abs(placed.left - left) > 0.5 || Math.abs(placed.top - top) > 0.5) throw new Error("the page moves a fixed box away from where it is placed");
    context = await screenshot(probe);
  } catch (error) {
    return { pass: false, reason: `axe left undecided whether it stands out from the text around it, and the screenshot to measure it threw: ${(error as Error).message.split("\n")[0]}` };
  } finally {
    probe.remove();
    lift();
  }
  const scale = context.canvas.width / (right - left);
  // Whether an element paints nothing of its own, as Base UI's invisible backdrop under a modal
  // menu or list, which lies over the whole screen: no background, border, shadow or own text.
  const bare = new Map<Element, boolean>();
  const paintsNothing = (element: Element) => {
    let known = bare.get(element);
    if (known === undefined) {
      const style = getComputedStyle(element);
      const borders = ["top", "right", "bottom", "left"].some((side) => Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0);
      const text = [...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent!.trim());
      const replaced = /^(img|svg|canvas|video|iframe|input|textarea|select|object|embed)$/.test(element.localName);
      known = toRgba(style.backgroundColor).a === 0 && style.backgroundImage === "none" && !borders && style.boxShadow === "none" && !text && !replaced;
      bare.set(element, known);
    }
    return known;
  };
  // Whether the line's own element, or what holds it, is the first thing that paints at a point.
  const showsAt = (element: Element, x: number, y: number) => {
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.contains(element) || element.contains(hit)) return true;
      if (!paintsNothing(hit)) return false;
    }
    return false;
  };
  // The mean of the pixels behind the lines where the line's own element, or what holds it, shows.
  const behind = (lines: { element: Element; box: DOMRect }[]): Rgba | null => {
    const sum = { r: 0, g: 0, b: 0, count: 0 };
    for (const { element, box } of lines) {
      const x = Math.max(0, Math.floor((box.left - left) * scale));
      const y = Math.max(0, Math.floor((box.top - top) * scale));
      const width = Math.min(context.canvas.width, Math.ceil((box.right - left) * scale)) - x;
      const height = Math.min(context.canvas.height, Math.ceil((box.bottom - top) * scale)) - y;
      if (width <= 0 || height <= 0) continue;
      const pixels = context.getImageData(x, y, width, height).data;
      // Hit-tested once a screen pixel, at its centre.
      const seen = new Map<string, boolean>();
      for (let index = 0; index < pixels.length; index += 4) {
        const pixel = index / 4;
        const pointX = Math.floor(left + (x + (pixel % width) + 0.5) / scale) + 0.5;
        const pointY = Math.floor(top + (y + Math.floor(pixel / width) + 0.5) / scale) + 0.5;
        const key = `${pointX},${pointY}`;
        if (!seen.has(key)) {
          seen.set(key, showsAt(element, pointX, pointY));
        }
        if (!seen.get(key)) continue;
        sum.r += pixels[index]!;
        sum.g += pixels[index + 1]!;
        sum.b += pixels[index + 2]!;
        sum.count++;
      }
    }
    return sum.count > 0 ? { r: sum.r / sum.count, g: sum.g / sum.count, b: sum.b / sum.count, a: 1 } : null;
  };
  const linkBackground = behind(own);
  // Covered wholly, as by an open popup, the link shows nothing to tell apart.
  if (!linkBackground) return { pass: true };
  const blockBackground = painted ? behind(around) : linkBackground;
  if (!blockBackground) return { pass: false, reason: unseen };
  const text = cut(contrast(over(paintedColor(link), linkBackground), over(paintedColor(block), blockBackground)));
  const background = cut(contrast(linkBackground, blockBackground));
  if (text >= 3 || background >= 3 || (text === 1 && background === 1)) return { pass: true };
  return {
    pass: false,
    reason: `measured ${text.toFixed(2)}:1 between its text and its block's text, and ${background.toFixed(2)}:1 between their backgrounds; needs 3:1 for either, or a style that does not rely on color, such as an underline`,
  };
}

/** What hides an element from assistive technology. */
const hiddenFromAt = '[aria-hidden="true"], [inert]';

// Measures each element's text against one screenshot of `root` as it is scrolled now.
async function shoot(root: Element, items: Measured[], last: boolean, regions = new Map<Element, DOMRect>()): Promise<Verdict[]> {
  if (!root.isConnected || items.some(({ element }) => !element.isConnected)) {
    if (!last) throw new PageChanged();
    return items.map(() => ({ pass: false, reason: keptChanging }));
  }
  // The boxes within the root, not on the screen: taking the screenshot can scroll the page.
  const start = root.getBoundingClientRect();
  // A held page (its viewport's overflow hidden, as a popup's scroll lock holds it) can put back a
  // scroll the screenshot makes, so the picture would not be where the root then is. A root that reaches
  // past the screen is pictured beyond it differently by each engine: blank in Chromium, and in WebKit
  // on Linux out of line with its text. In both, the picture is the screen as it shows, of a box over the
  // viewport that the screenshot never scrolls to, and the parts past the screen are measured scrolled on.
  const held = viewportHeld();
  const pastScreen = start.top < 0 || start.left < 0 || start.bottom > window.innerHeight || start.right > window.innerWidth;
  const frame = held || pastScreen ? document.body.appendChild(viewportFrame()) : null;
  // The frame's own box: a gutter the scroll lock keeps for the scrollbar, or a transformed page, can
  // leave it short of the window or away from its corner.
  const base = frame ? frame.getBoundingClientRect() : start;
  const texts = items.map(({ element, required, placeholder }) => {
    // Within the root: each line's box, or each letter's cell for SVG text.
    const boxes = placeholder ? placeholderBoxes(element as HTMLInputElement | HTMLTextAreaElement) : textBoxes(element);
    const cells = (letterCells(element) ?? boxes.map((box) => ({ box, corners: null }))).map(({ box, corners }) => ({
      box: new DOMRect(box.left - base.left, box.top - base.top, box.width, box.height),
      corners: corners?.map((corner) => ({ x: corner.x - base.left, y: corner.y - base.top })) ?? null,
    }));
    // SVG text, such as a chart's axis labels, is painted with its fill; a placeholder with its own
    // color and opacity.
    const style = getComputedStyle(element, placeholder ? "::placeholder" : null);
    const color = toRgba(element instanceof SVGElement ? style.fill : style.color);
    const ownOpacity = element instanceof SVGElement ? Number.parseFloat(style.fillOpacity) : placeholder ? Number.parseFloat(style.opacity) : 1;
    return { element, required, placeholder, cells, region: regions.get(element), text: { ...color, a: color.a * ownOpacity * paintedOpacity(element) } };
  });
  // The open popups' layers (Base UI portals) the text is not in: whatever they paint over the text,
  // shadows included, is theirs. A second screenshot without them shows which pixels those are.
  // Only a layer that paints near the text measured (its shadow too) needs the second screenshot, as no other pixel is read.
  const inks = texts.flatMap(({ cells }) => cells.map(({ box }) => new DOMRect(box.left + base.left, box.top + base.top, box.width, box.height)));
  const near = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && inks.some((ink) => box.right > ink.left - 64 && box.left < ink.right + 64 && box.bottom > ink.top - 64 && box.top < ink.bottom + 64);
  };
  const layers = [...document.querySelectorAll("[data-base-ui-portal]")].filter(
    (layer) => !layer.contains(root) && !layer.closest(hiddenFromAt) && [layer, ...layer.querySelectorAll("*")].some(near),
  );
  const kept = overlappingText(items.map(({ element }) => element));
  for (const { element } of items) element.setAttribute("data-ouro-measure", "");
  for (const element of kept) element.setAttribute("data-ouro-measure-keep", "");
  hideText();
  let context: CanvasRenderingContext2D;
  let bare: CanvasRenderingContext2D | null = null;
  try {
    context = await screenshot(frame ?? root);
    if (layers.length > 0) {
      for (const layer of layers) layer.setAttribute("data-ouro-measure-layer", "");
      bare = await screenshot(frame ?? root);
    }
  } catch (error) {
    // The browser takes a picture only of a box that stays still and shows.
    if (!root.isConnected || items.some(({ element }) => !element.isConnected)) {
      if (!last) throw new PageChanged();
      return items.map(() => ({ pass: false, reason: keptChanging }));
    }
    const reason = `axe left its contrast undecided, and the screenshot to measure it threw: ${(error as Error).message.split("\n")[0]}`;
    return items.map(() => ({ pass: false, reason }));
  } finally {
    for (const { element } of items) element.removeAttribute("data-ouro-measure");
    for (const element of kept) element.removeAttribute("data-ouro-measure-keep");
    for (const layer of layers) layer.removeAttribute("data-ouro-measure-layer");
    frame?.remove();
    lift();
  }
  // A screenshot taken by selector can find a new element in the place of one that left the page.
  if (!root.isConnected || items.some(({ element }) => !element.isConnected)) {
    if (!last) throw new PageChanged();
    return items.map(() => ({ pass: false, reason: keptChanging }));
  }
  const origin = frame ? base : root.getBoundingClientRect();
  const scale = context.canvas.width / origin.width;
  // The page's elements exposed to assistive technology, with their boxes as the page is scrolled now.
  let exposed: { other: Element; box: DOMRect }[] | undefined;
  const exposedBoxes = () =>
    (exposed ??= [...document.body.querySelectorAll("*")].filter((other) => !other.closest(hiddenFromAt)).map((other) => ({ other, box: other.getBoundingClientRect() })));
  return texts.map(({ element, required, placeholder, cells, region, text }) => {
    if (cells.length === 0) return { pass: false, reason: placeholder ? "its placeholder has no box on the screen to measure" : "axe left its contrast undecided, and it has no text of its own to measure" };
    // Where an open popup covers the text, those pixels are the popup's, measured as its own text:
    // what a popup's layer paints, or any exposed layer over text the popup shuts off from assistive
    // technology. What still shows is measured. A layer hidden from assistive technology (an
    // overlay's outlines and tags) covers nothing, and neither does what holds the text. Only a
    // pixel inside an exposed element's box is hit-tested.
    const layered = element.closest(hiddenFromAt) === null ? [] : exposedBoxes().filter(({ other }) => !other.contains(element));
    const coveredAt = (x: number, y: number) => {
      if (!layered.some(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)) return false;
      const top = document.elementFromPoint(x, y);
      return top !== null && !element.contains(top) && !top.contains(element) && !top.closest(hiddenFromAt);
    };
    let worst = Number.POSITIVE_INFINITY;
    let measured = 0;
    let covered = 0;
    let offScreen = 0;
    for (const { box, corners } of cells) {
      const left = Math.max(0, Math.floor(box.left * scale));
      const top = Math.max(0, Math.floor(box.top * scale));
      const right = Math.min(context.canvas.width, Math.ceil(box.right * scale));
      const bottom = Math.min(context.canvas.height, Math.ceil(box.bottom * scale));
      // A cell the picture of the screen does not reach shows nothing.
      // The picture Vitest's frame takes of a box taller than the screen is blank beyond the screen, so
      // only what is on the screen is measured, held page or not.
      if (right <= left || bottom <= top || !onScreenBox(origin.left + box.left, origin.top + box.top, origin.left + box.right, origin.top + box.bottom)) {
        offScreen++;
        continue;
      }
      const width = right - left;
      const pixels = context.getImageData(left, top, width, bottom - top).data;
      const under = bare?.getImageData(left, top, width, bottom - top).data;
      for (let index = 0; index < pixels.length; index += 4) {
        const pixel = index / 4;
        if (corners && !insideCell(corners, (left + (pixel % width) + 0.5) / scale, (top + Math.floor(pixel / width) + 0.5) / scale)) continue;
        // Only what the screen shows: below the fold of a held page WebKit draws nothing at all.
        const screenX = origin.left + (left + (pixel % width) + 0.5) / scale;
        const screenY = origin.top + (top + Math.floor(pixel / width) + 0.5) / scale;
        if (screenX < 0 || screenY < 0 || screenX >= window.innerWidth || screenY >= window.innerHeight) {
          offScreen++;
          continue;
        }
        // WebKit on Linux paints no page at the screen's top-left pixel: the widget behind it shows there,
        // grey, whatever the page is, so that pixel is not measured.
        if (screenX < 1 && screenY < 1) {
          offScreen++;
          continue;
        }
        if (region && !(screenX >= region.left && screenX < region.right && screenY >= region.top && screenY < region.bottom)) {
          offScreen++;
          continue;
        }
        const painted = under !== undefined && [0, 1, 2].some((channel) => Math.abs(pixels[index + channel]! - under[index + channel]!) > 2);
        const behind = { r: pixels[index]!, g: pixels[index + 1]!, b: pixels[index + 2]!, a: 1 };
        const ratio = contrast(over(text, behind), behind);
        // Whether a pixel is covered is asked only of one that would fail: a pixel that meets the ratio passes the text
        // whether it is measured or covered, and the hit test per pixel cost seconds on text hidden from assistive technology.
        if (painted || (ratio < required && coveredAt(screenX, screenY))) {
          covered++;
          continue;
        }
        measured++;
        worst = Math.min(worst, ratio);
      }
    }
    if (measured === 0 && covered > 0) return { pass: true };
    // Text a held page shows none of is left out, as text it cannot scroll to is; on a page that can
    // scroll it fails here, and audit measures it again on its own, scrolled onto the screen.
    if (measured === 0 && offScreen > 0 && held) return { pass: true };
    if (worst === Number.POSITIVE_INFINITY) return { pass: false, reason: "axe left its contrast undecided, and its text is off the screen" };
    if (worst >= required) return { pass: true };
    if (placeholder) return { pass: false, reason: `its placeholder measured ${worst.toFixed(2)}:1 against the worst pixel behind it, needs ${required}:1` };
    return { pass: false, reason: `measured ${worst.toFixed(2)}:1 against the worst pixel behind its text, needs ${required}:1` };
  });
}
