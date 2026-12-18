import type { TextAreaHighlight } from "~/components/ouro/text-field/text-area";
import type { DevWarning } from "~/lib/ouro/use-dev-messages";
import { renamedTones } from "~/lib/ouro/tones";

export {
  autoGrowBounds,
  autoGrowClass,
  clearFit,
  describeHighlights,
  fitHeight,
  supportsFieldSizing,
  canFieldSize,
  highlightLayerClass,
  highlightRuns,
  highlightTone,
  highlightTones,
  calmTones,
  highlightWarnings,
  highlightsKey,
  mirroredStyles,
  moveHighlights,
  normalizeHighlights,
  textAreaClass,
  textAreaSizes,
  textAreaVariants,
};
export type { HighlightEdit, HighlightRun };

// Class strings and the autoGrow measurement for TextArea, apart from the component so its
// file exports only components (React Fast Refresh). Class strings are literal so the app's
// Tailwind finds them when it compiles.

/**
 * The textarea, whatever its variant and size. The user can drag its height unless it grows
 * by itself.
 *
 * @internal
 */
const textAreaClass =
  "m-0 box-border block w-full min-w-0 rounded-ouro-md text-foreground " +
  "font-[inherit] placeholder:text-muted-foreground " +
  "ouro-field-cue outline-ring outline-offset-2 focus-visible:outline-2 focus-visible:outline-solid " +
  "disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The textarea's frame. `outline` is Field's control look. `plain` draws no border,
 * background or padding, for a textarea inside a frame the app draws (a chat composer); it
 * keeps the corner radius, which only the focus outline shows. The vertical padding is
 * `--ouro-text-area-py`, and `--ouro-text-area-frame` that padding and the border, which
 * `autoGrowBounds` adds to its lines: set the variable, not a `py-*` class, to change it
 * (`[&_textarea]:[--ouro-text-area-py:12px]`).
 *
 * @internal
 * @claim "`plain` draws no border, background or" registry/ouro/components/ouro/text-field/text-area.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea variant and size > draws no frame of its own with variant plain, and still outlines on keyboard focus)
 */
const textAreaVariants = {
  outline:
    "px-3 py-(--ouro-text-area-py) [--ouro-text-area-py:calc(var(--spacing)*2)] " +
    "[--ouro-text-area-frame:calc(var(--ouro-text-area-py)*2_+_2px)] border border-solid border-input bg-transparent " +
    "transition-[border-color] duration-(--ouro-duration-fast) ease-[ease] " +
    "aria-invalid:border-destructive dark:bg-input/30",
  plain:
    "px-0 py-(--ouro-text-area-py) [--ouro-text-area-py:0px] [--ouro-text-area-frame:calc(var(--ouro-text-area-py)*2)] " +
    "border-0 bg-transparent",
} as const;

/**
 * The textarea's font size. `md` is a 16px font on 24px lines on phones (iOS zooms into
 * smaller text on focus), stepping down to 14px on 20px lines from the `sm` breakpoint with a
 * fine pointer, so a landscape phone keeps the phone size. `lg` is 20px on 28px lines at
 * every width.
 *
 * @internal
 * @claim "`lg` is 20px on 28px lines" registry/ouro/components/ouro/text-field/text-area.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea variant and size > sets 20px text on 28px lines with size lg, at phone and desktop widths)
 * @claim "`md` is a 16px font on" registry/ouro/components/ouro/text-field/text-area.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea > uses a 16px font on phones, so iOS does not zoom on focus)
 */
const textAreaSizes = {
  md: "text-base leading-6 sm:pointer-fine:text-sm sm:pointer-fine:leading-5",
  lg: "text-xl leading-7",
} as const;

/**
 * Whether the browser sizes a textarea to its content itself (`field-sizing: content`). WebKit
 * answers yes but leaves a wrapped textarea at its old height when its width changes, so it measures.
 *
 * @internal
 */
function supportsFieldSizing(): boolean {
  // Stryker disable next-line ConditionalExpression,OptionalChaining: a server render has no CSS or navigator.supports to ask, and every browser that runs the effect has both.
  return canFieldSize(navigator.userAgent, globalThis.CSS?.supports?.("field-sizing", "content") === true);
}

/**
 * The decision behind `supportsFieldSizing`, from the user agent and whether the browser parses the property.
 *
 * @internal
 */
function canFieldSize(userAgent: string, parses: boolean): boolean {
  const webkit = /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Edg/.test(userAgent);
  return !webkit && parses;
}

/**
 * An `autoGrow` textarea's bounds, rendered with it so its first frame has them: `rows` and
 * `maxRows` lines in `lh` units, plus the padding and border its variant sets in
 * `--ouro-text-area-frame`. Where the browser grows the textarea itself (`field-sizing: content`,
 * in `autoGrowClass`), they are all it needs, and nothing is measured at mount or as the text or
 * the width changes; the browser scrolls it once it passes the cap.
 *
 * @internal
 * @claim "Where the browser grows the textarea" registry/ouro/components/ouro/text-field/text-area.test.tsx verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea autoGrow > forces no layout as the text changes where the browser grows it, and one measure per edit elsewhere) verify:testExists(registry/ouro/components/ouro/text-field/text-area.test.tsx::TextArea autoGrow > grows with the content and stops at maxRows, then scrolls) verify:fileLine(test/mount-reads.test.tsx, /"text-area": "WebKit cannot size a text box/)
 */
function autoGrowBounds(rows: number, maxRows: number | undefined): { minHeight: string; maxHeight?: string } {
  const bounds: { minHeight: string; maxHeight?: string } = { minHeight: `calc(${rows}lh + var(--ouro-text-area-frame))` };
  if (maxRows !== undefined) bounds.maxHeight = `calc(${Math.max(rows, maxRows)}lh + var(--ouro-text-area-frame))`;
  return bounds;
}

/**
 * An `autoGrow` textarea's class: it grows with its content where the browser can, and the user
 * cannot drag its height.
 *
 * @internal
 */
const autoGrowClass = "resize-none [field-sizing:content]";

/**
 * Clears the inline height, overflow and sizing `fitHeight` set, so the browser grows the
 * textarea again, or `rows` and the resize handle apply when `autoGrow` turns off.
 *
 * @internal
 */
function clearFit(textarea: HTMLTextAreaElement): void {
  textarea.style.height = "";
  textarea.style.overflowY = "";
  textarea.style.removeProperty("field-sizing");
}

/**
 * Sizes a textarea to its content, between `rows` lines and its max-height (`maxRows` lines, which
 * `autoGrowBounds` sets, or a smaller cap of the page's own), and lets it scroll only once it is
 * capped, where the browser cannot grow it itself. What scrolls around it stays where it was while it measures. Only an `autoGrow` TextArea calls it; without `autoGrow` the
 * inline height belongs to the user's resize handle.
 *
 * @internal
 */
function fitHeight(textarea: HTMLTextAreaElement, rows: number): void {
  // The height is measured here, so the browser's own sizing (autoGrowClass) stays off.
  textarea.style.setProperty("field-sizing", "fixed");
  const style = getComputedStyle(textarea);
  const line = parseFloat(style.lineHeight);
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  const min = rows * line + padding + border;
  // The cap is the textarea's max-height, as where the browser grows it: maxRows (autoGrowBounds), or a page's own, smaller one (a Composer's share of the window).
  const max = Math.max(min, parseFloat(style.maxHeight.replace("none", "Infinity")));
  // Collapse first so scrollHeight measures the content, not the current height. Collapsing can
  // pull up the end of what scrolls around it (a conversation it sits at the end of), and the
  // browser then scrolls that back into range, so each of those is put back where it was.
  const scrolled: [Element, number][] = [];
  // Stryker disable next-line EqualityOperator,ConditionalExpression: at 0 nothing can pull it further up, and putting 0 back changes nothing.
  for (let around = textarea.parentElement; around !== null; around = around.parentElement) if (around.scrollTop > 0) scrolled.push([around, around.scrollTop]);
  textarea.style.height = `${min}px`;
  const needed = textarea.scrollHeight + border;
  textarea.style.height = `${Math.min(Math.max(needed, min), max)}px`;
  textarea.style.overflowY = needed > max + 0.5 ? "auto" : "hidden";
  for (const [around, top] of scrolled) around.scrollTop = top;
}

/**
 * The layer that draws the marks: the textarea's text again, transparent, in the same box,
 * so a mark wraps as its words do. It sits over the textarea, and the pointer passes through
 * it. Its text keeps the textarea's colour, so contrast checkers read it as they read the
 * textarea's, but is filled transparent. Forced colours leave it alone, so its text stays
 * transparent and the underlines show, in the system's text colour.
 *
 * @internal
 */
const highlightLayerClass =
  "pointer-events-none absolute inset-0 box-border overflow-hidden border-solid border-transparent " +
  "[-webkit-text-fill-color:transparent] whitespace-pre-wrap break-words select-none forced-color-adjust-none";

/**
 * The marks' looks, by tone. `destructive` and `warning` draw a wavy underline, as spelling and
 * grammar checkers do; the others a dotted underline on a faint tint of the tone. The line's
 * style says it is a mark, so colour is not the only sign of it.
 *
 * @internal
 */
const highlightTones = {
  primary: "bg-primary/10 underline decoration-primary decoration-dotted decoration-2 underline-offset-4",
  secondary: "bg-muted underline decoration-muted-foreground decoration-dotted decoration-2 underline-offset-4",
  success: "bg-success/10 underline decoration-success decoration-dotted decoration-2 underline-offset-4",
  destructive: "underline decoration-destructive decoration-wavy decoration-[1.5px] underline-offset-4",
  warning: "underline decoration-warning decoration-wavy decoration-[1.5px] underline-offset-4",
} as const;

/**
 * The marks' looks with `highlightStyle="calm"`: a soft rounded tint without a line, except under
 * forced colours and increased contrast, which draw the underline. `destructive` and `warning` keep
 * their wavy underline.
 *
 * @internal
 */
const calmTones = {
  primary: "rounded-[3px] bg-primary/10 dark:bg-primary/20 forced-colors:underline contrast-more:underline decoration-primary decoration-dotted decoration-2 underline-offset-4",
  secondary: "rounded-[3px] bg-muted dark:bg-muted-foreground/25 forced-colors:underline contrast-more:underline decoration-muted-foreground decoration-dotted decoration-2 underline-offset-4",
  success: "rounded-[3px] bg-success/10 dark:bg-success/20 forced-colors:underline contrast-more:underline decoration-success decoration-dotted decoration-2 underline-offset-4",
  destructive: highlightTones.destructive,
  warning: highlightTones.warning,
} as const;

/**
 * The textarea's computed styles the layer copies, so its text sits exactly on the
 * textarea's. Paddings and border widths place it; the rest lay the text out.
 *
 * @internal
 */
const mirroredStyles = [
  "color",
  "boxSizing",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontStretch",
  "fontVariant",
  "fontFeatureSettings",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textIndent",
  "textTransform",
  "textAlign",
  "tabSize",
  "direction",
  "wordBreak",
  "overflowWrap",
  "hyphens",
] as const;

/** Where an edit happened: the selection when it began, and the caret after it. @internal */
interface HighlightEdit {
  before: { start: number; end: number };
  caret: number;
}

/** A run of the text, marked by the highlight at index `mark`, or unmarked. @internal */
interface HighlightRun {
  text: string;
  mark: number | undefined;
}

/**
 * The highlights that fit the text, in order, clamped into it, without the ones that end up
 * empty or are not numbers.
 *
 * @internal
 */
function normalizeHighlights(highlights: readonly TextAreaHighlight[] | undefined, length: number): TextAreaHighlight[] {
  const kept: TextAreaHighlight[] = [];
  // Stryker disable next-line ArrayDeclaration: anything in the fallback has no start or end, so it is left out as a mark that is not a number.
  for (const highlight of highlights ?? []) {
    const start = Math.max(0, Math.min(length, Math.trunc(highlight.start)));
    const end = Math.max(0, Math.min(length, Math.trunc(highlight.end)));
    if (end > start) kept.push({ ...highlight, start, end });
  }
  return kept;
}

/** A string that changes exactly when the highlights do, whatever array holds them. @internal */
function highlightsKey(highlights: readonly TextAreaHighlight[] | undefined): string {
  // Stryker disable next-line ArrayDeclaration: no highlights need only a key of their own, whatever it reads.
  return JSON.stringify((highlights ?? []).map(({ start, end, tone, label, id }) => [start, end, tone, label, id]));
}

/**
 * The lengths of the unchanged start and end around an edit: the longest unchanged start,
 * then the longest unchanged end. When the new text matches its neighbours, the change could
 * sit in more than one place; the selection says where the person made it.
 */
function unchanged(before: string, after: string, edit: HighlightEdit | null): [number, number] {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  // Past the shorter text's end its character reads undefined, unequal to the other's, since the texts differ: the bound only stops the scan sooner.
  // Stryker disable next-line ConditionalExpression,EqualityOperator: as above.
  while (start < shortest && before[start] === after[start]) start++;
  let end = 0;
  while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (edit) {
    const at = Math.min(edit.before.start, edit.caret);
    const rest = after.length - edit.caret;
    if (at + rest === start + end && before.slice(0, at) === after.slice(0, at) && before.endsWith(after.slice(edit.caret))) return [at, rest];
  }
  return [start, end];
}

/**
 * The highlights after the text changes from `before` to `after`. A mark keeps the characters
 * it marked: typed or pasted text is left unmarked, a mark the edit falls inside splits around
 * it, and a mark whose characters are gone is dropped.
 *
 * @internal
 */
function moveHighlights(highlights: readonly TextAreaHighlight[], before: string, after: string, edit: HighlightEdit | null): TextAreaHighlight[] {
  const [head, tail] = unchanged(before, after, edit);
  const removedEnd = before.length - tail;
  const shift = after.length - before.length;
  const moved: TextAreaHighlight[] = [];
  for (const highlight of highlights) {
    // The part before the edit stays where it was, and the part after it moves with the text.
    const before = Math.min(highlight.end, head);
    if (highlight.start < before) moved.push({ ...highlight, end: before });
    const after = Math.max(highlight.start, removedEnd);
    if (after < highlight.end) moved.push({ ...highlight, start: after + shift, end: highlight.end + shift });
  }
  return moved;
}

/**
 * The text cut where a mark starts or ends, with the mark that shows on a run: where marks
 * overlap, the later one in the array.
 *
 * @internal
 */
function highlightRuns(text: string, highlights: readonly TextAreaHighlight[]): HighlightRun[] {
  const points = [...new Set([0, text.length, ...highlights.flatMap((highlight) => [highlight.start, highlight.end])])].sort((a, b) => a - b);
  const runs: HighlightRun[] = [];
  points.slice(1).forEach((to, index) => {
    const from = points[index]!;
    let mark: number | undefined;
    highlights.forEach((highlight, at) => {
      if (highlight.start <= from && highlight.end >= to) mark = at;
    });
    // A mark split only by another mark's edge stays one run, so its tint has no seam.
    const last = runs.at(-1);
    if (last && last.mark === mark) last.text += text.slice(from, to);
    else runs.push({ text: text.slice(from, to), mark });
  });
  return runs;
}

/** How many words the description quotes from a mark before it shortens it. */
const quotedWords = 8;

/** A mark's text as the description quotes it: spaces folded, and long ones shortened. */
function quote(text: string): string {
  const words = text.trim().split(/\s+/);
  return `\u201c${words.length > quotedWords ? `${words.slice(0, quotedWords).join(" ")}\u2026` : words.join(" ")}\u201d`;
}

/**
 * What screen readers hear about the marks, after the field's own description: the labels in
 * the order they first appear, with the words they mark. "Suggested by your assistant: “Thanks
 * for the notes”, “see you Tuesday”."
 *
 * @internal
 */
function describeHighlights(text: string, highlights: readonly TextAreaHighlight[]): string {
  const byLabel = new Map<string, string[]>();
  for (const highlight of highlights) {
    const words = text.slice(highlight.start, highlight.end);
    if (words.trim() === "") continue;
    const quotes = byLabel.get(highlight.label) ?? [];
    quotes.push(quote(words));
    byLabel.set(highlight.label, quotes);
  }
  return [...byLabel].map(([label, quotes]) => `${label}: ${quotes.join(", ")}.`).join(" ");
}

/** A highlight's tone, or `primary` for one that is not a tone. @internal */
function highlightTone(highlight: TextAreaHighlight): keyof typeof highlightTones {
  // Stryker disable next-line StringLiteral: a tone that is not one renders primary anyway.
  const tone = highlight.tone ?? "primary";
  return Object.hasOwn(highlightTones, tone) ? (tone as keyof typeof highlightTones) : "primary";
}

/**
 * The dev messages for `highlights`: the first unlabelled mark, the first that marks
 * nothing and the first with an unknown tone. Development only.
 *
 * @internal
 */
function highlightWarnings(highlights: readonly TextAreaHighlight[] | undefined): DevWarning[] {
  const list = highlights ?? [];
  const unlabeled = list.findIndex((highlight) => typeof highlight.label !== "string" || highlight.label.trim() === "");
  const empty = list.findIndex((highlight) => !(highlight.end > highlight.start));
  const untoned = list.findIndex((highlight) => highlightTone(highlight) !== (highlight.tone ?? "primary"));
  const tone = String(list[untoned]?.tone);
  const renamed = Object.hasOwn(renamedTones, tone) ? renamedTones[tone] : undefined;
  return [
    unlabeled >= 0 && [
      `highlights[${unlabeled}] has no label, so screen readers cannot say what it marks`,
      '<TextArea highlights={[{ start: 0, end: 5, label: "Suggested by your assistant" }]}>',
    ],
    empty >= 0 && [
      `highlights[${empty}] ends where it starts or before, so it marks nothing`,
      "<TextArea highlights={[{ start: 0, end: 5, label }]}> with end after start",
    ],
    untoned >= 0 && [
      `highlights[${untoned}] has tone="${tone}", which is not a tone${renamed ? "" : `; use ${Object.keys(highlightTones).map((name) => `"${name}"`).join(", ")}`}`,
      `<TextArea highlights={[{ start: 0, end: 5, label: "Possible spelling mistake", tone: "${renamed ?? "destructive"}" }]}>`,
    ],
  ];
}
