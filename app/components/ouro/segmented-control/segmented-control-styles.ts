import type { CSSProperties } from "react";

export {
  countClass,
  glassGroupClass,
  groupClass,
  iconClass,
  labelClass,
  ownLook,
  revealClass,
  rootClass,
  segmentClass,
  thumbClass,
  thumbClip,
  rowsGroupStyle,
  wrapGroupClass,
  wrapSegmentClass,
};

// Class strings for SegmentedControl, apart from the component so its file exports only
// components (React Fast Refresh). Class strings are literal so the app's Tailwind finds
// them when it compiles.

/**
 * The `Fix:` for an appearance class: the control draws its own look.
 *
 * @internal
 */
function ownLook(component: string): (token: string) => string {
  return (token) => `remove "${token}"; ${component} sets its own look`;
}

/**
 * The label above the track, and the track.
 *
 * @internal
 */
const rootClass = "box-border grid min-w-0 content-start justify-items-start gap-2";

// revealOnHover: with a mouse, transparent until the pointer rests on the control or focus is in it.
const revealClass = "transition-opacity duration-(--ouro-duration-fast) ease-[ease] pointer-fine:[&:not(:hover,:focus-within)]:opacity-0";

/**
 * The label, as Field draws it.
 *
 * @internal
 */
const labelClass = "m-0 block text-sm leading-5 font-medium text-foreground select-none";

/**
 * The track: one column per segment, each at least as wide as its label, so no label is cut. The
 * columns are equal when every label fits an equal share, as Apple's segmented control does; when
 * one doesn't, it keeps its width and the others share the rest equally. 44px tall on a coarse pointer, stepping down to
 * 36px from `sm` with a fine pointer.
 * @claim "so no label is cut" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > shows every label whole: equal segments when they fit, and a long label keeps its width when they don't)
 * @claim "The columns are equal when every label fits" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > shows every label whole: equal segments when they fit, and a long label keeps its width when they don't)
 *
 * @internal
 * @claim "44px tall on a coarse pointer" registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx::keeps 44px segments with 16px text on a phone, also in landscape)
 */
const groupClass =
  "relative isolate m-0 box-border inline-grid max-w-full grid-flow-col auto-cols-[minmax(max-content,1fr)] p-0.5 [anchor-scope:--ouro-segment] " +
  "min-h-(--ouro-segmented-h) [--ouro-segmented-h:calc(var(--spacing)*11)] sm:pointer-fine:[--ouro-segmented-h:calc(var(--spacing)*9)] " +
  "rounded-ouro-control [--ouro-fi:calc(var(--spacing)*0.5)] bg-muted forced-colors:border forced-colors:border-solid";

/**
 * The track while its segments may take more rows (see the component's `wraps`). One row stretches to the
 * track's height. More are spaced apart for a finger, and a glass track then has the plain one's
 * corners, because a capsule that tall would cut the thumb's.
 *
 * @internal
 */
const wrapGroupClass = "flex h-auto flex-wrap gap-y-2";

/**
 * The track once its segments are on more rows. Its corners stop at half of `--ouro-control-h`, so that is now one
 * row's height with the track's inset, a step under `--ouro-segmented-h`: a theme of capsules would otherwise round the
 * track past the thumb in its corner.
 *
 * @internal
 */
const rowsGroupStyle = { "--ouro-control-h": "calc(var(--ouro-segmented-h) - var(--spacing))" } as CSSProperties;

/** A segment there: its row's height, and room for its label. @internal */
const wrapSegmentClass = "min-h-9 pointer-coarse:min-w-max sm:pointer-fine:min-h-7";

/**
 * The raised thumb behind the pressed segment. Its corner, like the segment's, is the track's less the inset. Server HTML places it by CSS anchor positioning
 * (the pressed segment is the anchor, Baseline since January 2026), so it is right before any
 * script runs. When the choice changes it slides as a transform from the old segment's layout box
 * to the new one's, on the ease-out token, and only transform and opacity animate; with reduced motion, or on an arrow key, it moves at once.
 *
 * @internal
 * @claim "so it is right before any script runs" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > slides the thumb under the pressed segment with a transition)
 * @claim "so it is right before any script runs" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > keeps the label id and pressed state in server HTML and hydrates without a mismatch)
 */
const thumbClass =
  "pointer-events-none absolute -z-1 " +
  // The track's corner less its p-0.5 inset, so the curves run parallel.
  "rounded-ouro-inner [--ouro-fr:var(--ouro-control-r)] [--ouro-fi:calc(var(--spacing)*0.5)] " +
  "[position-anchor:--ouro-segment] inset-[anchor(inside)] " +
  "bg-background dark:bg-[color-mix(in_oklab,var(--foreground)_16%,var(--muted))] " +
  // Comes after dark:, so under forced colours the fill is Highlight in either theme: the dark fill
  // would otherwise win the cascade and be forced to Canvas, leaving HighlightText unreadable on it.
  "forced-colors:bg-[Highlight] forced-colors:dark:bg-[Highlight] " +
  "shadow-(--shadow-sm) " +
  "[transition:transform_var(--ouro-duration-base)_var(--ouro-ease-out),opacity_var(--ouro-duration-fast)_ease] " +
  "motion-reduce:[transition:opacity_var(--ouro-duration-fast)_ease] in-data-ouro-keyboard:[transition:none]";

/**
 * Ends the thumb's shadow `2px` out, the track's inset, so it stays off the page beside the track. clip-path rounds by a circle,
 * and `0.55` of a squircle's radius is the circle that holds it. It also replaces the clip squircleCorners() writes, which would
 * cut the shadow away between the thumb's curve and its box. A style, because a class would add a rule to the page's CSS too.
 *
 * @internal
 */
const thumbClip = "inset(calc(var(--spacing)*-.5) round calc(var(--ouro-control-r)*var(--sq-hold,.55)))";

/**
 * A segment: muted text, the foreground when pressed. The muted text is mixed 20% toward the
 * foreground, for more contrast on the muted track than plain `text-muted-foreground` has.
 * Under forced colours the pressed segment is lettered in HighlightText on the thumb's Highlight.
 * Hover lifts only the other segments' text, so the pointer resting on the pressed segment never
 * turns its letters back to the page's text colour. The pressed segment opts out of forced-colours
 * adjustment, or the browser's own override can draw its label in the same colour as the thumb
 * behind it instead of the HighlightText the segment asks for.
 *
 * @internal
 * @claim "Hover lifts only the other segments'" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > keeps HighlightText on the pressed segment under forced colours while the pointer rests on it)
 * @claim "The muted text is mixed 20%" registry/ouro/components/ouro/segmented-control/segmented-control-styles.ts verify:fileLine(registry/ouro/components/ouro/segmented-control/segmented-control-styles.ts, /text-\[color-mix\(in_oklab,var\(--muted-foreground\)_80%,var\(--foreground\)\)\]/)
 * @claim "opts out of forced-colours adjustment" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > draws the pressed label in HighlightText under forced colours at rest, not the thumb's own colour)
 */
const segmentClass =
  "press relative m-0 box-border flex cursor-pointer items-center justify-center px-3 pointer-coarse:min-w-ouro-11 " +
  // Where the track wraps: a new row when the label doesn't fit on this one, and a row's segments share it. A grid ignores these.
  "grow basis-0 pointer-coarse:basis-ouro-11 " +
  "rounded-ouro-inner border-0 bg-transparent text-base font-medium whitespace-nowrap text-[color-mix(in_oklab,var(--muted-foreground)_80%,var(--foreground))] sm:pointer-fine:text-sm " +
  "select-none touch-manipulation [-webkit-tap-highlight-color:transparent] " +
  "not-data-disabled:not-data-pressed:pointer-fine:hover:text-foreground data-pressed:text-foreground " +
  "forced-colors:data-pressed:forced-color-adjust-none forced-colors:data-pressed:text-[HighlightText] " +
  "motion-safe:not-data-disabled:active:scale-(--ouro-press-scale) data-pressed:[anchor-name:--ouro-segment] " +
  "outline-ring outline-offset-1 focus-visible:outline-2 focus-visible:outline-solid " +
  "data-disabled:cursor-not-allowed data-disabled:opacity-50";

/** A segment's icon, before its label. @internal */
const iconClass = "me-1.5 flex [&:only-child]:me-0 [&_svg]:size-[1.25em]";

/** A count pill inside the segment, after its label. @internal */
const countClass =
  "ms-1.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-foreground/15 px-1 text-[10px] leading-none tabular-nums";

/**
 * Liquid Glass for a window toolbar: a capsule of the theme's glass with a rim, and a glass thumb. An app fills the
 * capsule with `--ouro-glass-segmented-bg`.
 *
 * @internal
 */
const glassGroupClass =
  // ButtonGroup's glass height class, so the docs CSS carries it once.
  "h-(--ouro-glass-h,calc(var(--spacing)*10)) " +
  "min-h-ouro-8 [--sq-hold:0.90] [corner-shape:superellipse(1.05)] border border-(--ouro-glass-rim) " +
  "bg-(--ouro-glass-segmented-bg,color-mix(in_oklab,var(--ouro-glass)_var(--ouro-glass-tint),transparent)) shadow-(--shadow-sm) backdrop-blur-xl " +
  "[&_[data-ouro-segment-thumb]]:rounded-full [&_[data-ouro-segment-thumb]]:bg-foreground/10 " +
  // Stryker disable next-line StringLiteral: a test cannot emulate reduced transparency (Playwright has no option for it)
  "[@media(prefers-reduced-transparency:reduce)]:bg-(--ouro-glass-solid) [@media(prefers-reduced-transparency:reduce)]:border-(--ouro-glass-edge) " +
  "[@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none " +
  "contrast-more:bg-(--ouro-glass-solid) contrast-more:border-current contrast-more:backdrop-blur-none";
