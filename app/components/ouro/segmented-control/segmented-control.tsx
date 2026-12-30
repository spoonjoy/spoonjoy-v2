"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import { useDisabledReason } from "~/lib/ouro/disabled-reason";
import { NativeButton } from "~/lib/ouro/native-button";
import { TouchTarget } from "~/lib/ouro/touch-target";
import { devThrow, devWarn } from "~/lib/ouro/dev";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import {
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
  rowsGroupStyle,
  wrapGroupClass,
  wrapSegmentClass,
} from "~/components/ouro/segmented-control/segmented-control-styles";

/** One segment. */
export interface SegmentedControlItem {
  /** Identifies the segment: `value`, `defaultValue` and `onValueChange` use it. Unique within the control. */
  value: string;
  /** The segment's text. Keep it to one short word; every segment gets the width of the longest. */
  label: string;
  /** An icon before the label. With `glass`, an unchecked segment shows only this, and the label stays for screen readers. */
  icon?: ReactNode | undefined;
  /** A count shown in a small pill after the label (unread messages, matches). Large counts are compact in the reader's locale; screen readers hear the full count. */
  count?: number | undefined;
  /**
   * Called when the person right-clicks the segment, presses the context-menu key or ⇧F10 on it. `at` is the pointer's
   * position, or the segment itself for a key. The browser's own menu is replaced only when this is set.
   */
  onContextMenu?: ((at: { x: number; y: number } | HTMLElement) => void) | undefined;
  /** Called when the person double-clicks the segment. */
  onDoubleClick?: (() => void) | undefined;
  /** Shows the segment but keeps it from being pressed. */
  disabled?: boolean | undefined;
  /**
   * Why this segment can't be checked now. Turns it off with `aria-disabled`: it stays
   * focusable and the arrow keys land on it without checking it, pressing it does nothing,
   * and the reason shows as its tooltip on hover and keyboard focus and is read as its
   * description. It wins over `disabled`. Pass `undefined` while the segment is available.
   * @example
   * { value: "map", label: "Map", disabledReason: offline ? "Reconnect to see the map" : undefined }
   */
  disabledReason?: string | undefined;
  /** Not a prop. A segment switches a view in place; to go to another page, use `Tabs` or links in a `<nav>`. */
  href?: { 'A segment switches a view in place. To navigate, use links in a <nav>': never };
}

/** Props for {@link SegmentedControl}. */
export interface SegmentedControlProps {
  /**
   * Names the choice ("View"). Shown above the control unless `hideLabel` is set; screen readers always hear it.
   *
   * @claim "Shown above the control unless `hideLabel`" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > hides the label visually with hideLabel, and still names the group)
   */
  label: string;
  /** Hides the label visually; it still names the control for screen readers. Set it on a view switcher whose segments say what it is. */
  hideLabel?: boolean | undefined;
  /** The segments, in order. Keep to two to five. */
  items: readonly SegmentedControlItem[];
  /** The pressed segment's value, when you control it. Pair it with `onValueChange`. */
  value?: string | undefined;
  /**
   * The segment pressed first, when the component keeps its own state. If the app later takes the pressed segment
   * away, the first one that can be pressed takes its place, and stays pressed if the old one comes back.
   * @default the first item with neither `disabled` nor a `disabledReason`
   * @claim "the first one that can be pressed" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > chooses the first enabled segment, submits it and tells the app once)
   * @claim "stays pressed if the old one" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > keeps the new choice when the old segment comes back)
   */
  defaultValue?: string | undefined;
  /**
   * Called with the new segment's value when the person presses a segment. Pressing the pressed one does nothing.
   * Without `value`, also called when the pressed segment goes away and another is pressed in its place, and, without
   * `defaultValue` too, when a control that started with nothing to press gets a segment. The segment pressed on mount
   * is not reported, nor is a `defaultValue` whose segment comes later.
   * @claim "also called when the pressed segment" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > chooses the first enabled segment, submits it and tells the app once)
   * @claim "control that started with nothing to press" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > chooses once one can be pressed when it starts with %s)
   * @claim "nor is a `defaultValue` whose segment" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > waits for a default that starts with no segments, telling the app nothing when it comes)
   * @claim "The segment pressed on mount" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > when the app takes away the segment the control chose itself > starts on the first segment that can be pressed, telling the app nothing)
   */
  onValueChange?: ((value: string) => void) | undefined;
  /**
   * Disables every segment.
   *
   * @claim "Disables every segment" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > disables one segment, or the whole control)
   */
  disabled?: boolean | undefined;
  /** Stretches the control to the width of its container, with the segments sharing it equally. */
  fullWidth?: boolean | undefined;
  /**
   * Draws the control as a Liquid Glass capsule for a window toolbar, in the theme's glass behind blur, with a glass
   * thumb. The checked segment shows its label and count while the others show their `icon`, so give the segments an
   * `icon`. It turns solid under reduced transparency or more contrast.
   */
  glass?: boolean | undefined;
  /**
   * For a secondary control laid over content, such as a switch on a slide: on a screen with a
   * mouse the control stays transparent, keeping its room, until the pointer rests on it or focus
   * is in it, then fades in. On a touch screen it shows from the start. Screen readers reach it
   * while it is transparent too, and keyboard focus shows it. Pass `false` to show it again, as
   * when the page's controls are turned on.
   * @claim "on a screen with a mouse the" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl revealOnHover > stays transparent, keeping its room, until the pointer rests on it or focus is in it)
   * @claim "On a touch screen it shows" registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx::shows a revealOnHover control from the start on a touch screen)
   */
  revealOnHover?: boolean | undefined;
  /** Submits the checked segment's value under this name with the form it sits in, unless the control is `disabled`. */
  name?: string | undefined;
  /** Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development. */
  className?: string | undefined;
  /** Reaches the group element (`role="radiogroup"`). */
  ref?: Ref<HTMLDivElement> | undefined;

  /** Not a prop. Ouro UI uses `items`: `<SegmentedControl items={[{ value, label }]}>`. */
  options?: { 'Use <SegmentedControl items={[{ value, label }]}>': never };
  /** Not a prop. Ouro UI uses `onValueChange`, which gets the value: `<SegmentedControl onValueChange={(value) => …}>`. */
  onChange?: { 'Use <SegmentedControl onValueChange={(value) => ...}>': never };
}

/** One segment: a radio-like toggle, soft-disabled with a Tooltip when the item has a `disabledReason`. */
function Segment(props: {
  item: SegmentedControlItem;
  selected: boolean;
  tabStop: boolean;
  disabled: boolean | undefined;
  arrowedRef: { current: boolean };
  choose: (value: string) => void;
  glass: boolean | undefined;
  wraps: boolean | undefined;
  locale: string | undefined;
}): JSX.Element {
  const { item, selected, tabStop, disabled, arrowedRef, choose, glass, wraps, locale } = props;
  const reason = useDisabledReason(item);
  const fullCount = item.count?.toString();
  // Stryker disable next-line OptionalChaining: an absent count cannot pass the magnitude check and is not rendered.
  const compactCount = Math.abs(item.count ?? 0) < 1000 ? fullCount : item.count?.toLocaleString(locale, { notation: "compact", useGrouping: "always", maximumFractionDigits: 1 });
  const segment = (
    <NativeButton
      data-slot="segmented-control-segment"
      role="radio"
      aria-checked={selected}
      data-pressed={selected ? "" : undefined}
      // Pressing the checked segment would leave none checked. Keep it.
      onClick={() => {
        if (!selected && !reason.off) choose(item.value);
      }}
      disabled={disabled || (item.disabled && !reason.off)}
      {...(reason.off ? { "data-disabled": "" } : {})}
      data-ouro-segment=""
      data-ouro-control="segmented-control"
      data-ouro-part="segment"
      className={cn(segmentClass, wraps && wrapSegmentClass)}
      aria-describedby={reason.describedBy}
      aria-disabled={reason.off || undefined}
      // The checked segment is the one Tab lands on, as in a radio group.
      tabIndex={tabStop ? 0 : -1}
      onContextMenu={
        item.onContextMenu
          ? (e) => {
              e.preventDefault();
              item.onContextMenu!({ x: e.clientX, y: e.clientY });
            }
          : undefined
      }
      onDoubleClick={item.onDoubleClick ? () => item.onDoubleClick!() : undefined}
      onKeyDown={
        item.onContextMenu
          ? (e) => {
              if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                e.preventDefault();
                item.onContextMenu!(e.currentTarget);
              }
            }
          : undefined
      }
      onFocus={() => {
        if (!arrowedRef.current) return;
        arrowedRef.current = false;
        if (!reason.off) choose(item.value);
      }}
    >
      <TouchTarget />
      {item.icon !== undefined && (
        <span aria-hidden="true" data-slot="segmented-control-icon" className={cn(iconClass, glass && !selected && "me-0")}>
          {item.icon}
        </span>
      )}
      {/* sr-only alone: beside relative, which sets position too, the hidden label could stay in the row and push the icon aside. */}
      <span data-slot="segmented-control-label" className={glass && !selected && item.icon !== undefined ? "sr-only" : "relative min-w-0 truncate"}>{item.label}</span>
      {item.count !== undefined && (glass ? selected : true) && (
        <span data-slot="segmented-control-count" className={countClass}>
          <span data-ouro-feel-count="" aria-hidden={compactCount !== fullCount || undefined}>{compactCount}</span>
          {compactCount !== fullCount && <span data-slot="segmented-control-count-full" className="sr-only">{fullCount}</span>}
        </span>
      )}
      {reason.note}
    </NativeButton>
  );
  return reason.wrapped ? <Tooltip content={reason.reason}>{segment}</Tooltip> : segment;
}

// Stryker disable next-line ArrowFunction: React treats no unsubscribe as no cleanup, and this store subscribes to nothing.
const noSubscription = () => () => {};
const inBrowser = () => undefined;
const onServer = () => "en-US";

/** The first value that appears twice, or undefined. */
function duplicateValue(items: readonly SegmentedControlItem[]): string | undefined {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.value)) return item.value;
    seen.add(item.value);
  }
  return undefined;
}

/**
 * An iOS-style segmented control: a row of equal segments (more rows when the labels need them)
 * with a raised thumb that slides to the checked one, for switching how one view shows its content in place, such as list
 * or grid. Exactly one segment is checked. Screen readers hear a radio group, and the arrow
 * keys check the next segment as they do for radio buttons. Segments are 44px tall on touch
 * screens, and `name` submits the value with a form. Keyboard focus stays on the checked
 * segment: when the app checks another one while a segment has focus, focus moves to it, so
 * the ring and the thumb never mark two segments.
 *
 * A switch laid over content can keep out of the way with `revealOnHover`: with a mouse it shows
 * only while the pointer rests on it or focus is in it.
 *
 * Use `Tabs` instead when each choice shows different content with its own panel. Use links
 * in a `<nav>` instead when each choice is its own page. Use a `RadioGroup` instead for a
 * form value that is submitted.
 *
 * @group Navigation
 * @see https://ui.ouroboros.bot/docs/segmented-control
 *
 * @example
 * <SegmentedControl
 *   label="View"
 *   hideLabel
 *   items={[
 *     { value: "list", label: "List" },
 *     { value: "grid", label: "Grid" },
 *   ]}
 *   value={view}
 *   onValueChange={setView}
 * />
 * @claim "Keyboard focus stays on the checked" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > moves focus to the segment the app checks, so the ring and the thumb mark one segment)
 * @claim "Segments are 44px tall on touch" registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.test.tsx::SegmentedControl > submits the checked value with a form when given a name)
 * @claim "Segments are 44px tall on touch" registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx verify:testExists(registry/ouro/components/ouro/segmented-control/segmented-control.touch.test.tsx::keeps 44px segments with 16px text on a phone, also in landscape)
 */
export function SegmentedControl(props: SegmentedControlProps): JSX.Element {
  const {
    label,
    hideLabel,
    items,
    value,
    defaultValue,
    onValueChange,
    disabled,
    fullWidth,
    glass,
    revealOnHover,
    name,
    className,
    ref,
    // Guard props (hint types), dropped here so they never reach the DOM.
    options,
    onChange,
  } = props;
  useAppearanceClassNameCheck(
    "SegmentedControl",
    className,
    process.env.NODE_ENV !== "production" ? ownLook("SegmentedControl") : /* istanbul ignore next @preserve -- production only */ "",
  );
  const duplicate = duplicateValue(items);
  if (duplicate !== undefined) {
    devThrow(
      "SegmentedControl",
      `two items have the value "${duplicate}"`,
      process.env.NODE_ENV !== "production" ? "give each item its own value" : /* istanbul ignore next @preserve -- production only */ "",
    );
  }
  // The first segment a person can press.
  const first = items.find((item) => !item.disabled && !item.disabledReason)?.value;
  // The control's own choice. `had`: it has had a segment, or there was none to choose, so another may take its place; a
  // default still waiting for its segment is kept. `stood`: the control chose it itself, for one that went away.
  const [own, setOwn] = useState(() => {
    const chosen = defaultValue ?? first;
    return {
      value: chosen,
      had:
        chosen === undefined ||
        // Stryker disable next-line ArrowFunction,ConditionalExpression: a `had` left false here is set just below, in the same render, once the segment is there
        items.some((item) => item.value === chosen),
      stood: false,
    };
  });
  const here = items.some((item) => item.value === own.value);
  if (here && !own.had) setOwn({ ...own, had: true });
  if (value === undefined && !here && own.had && first !== undefined)
    setOwn({
      value: first,
      // Stryker disable next-line BooleanLiteral: a `had` left false here is set just above, in the same render, since the new choice has its segment
      had: true,
      stood: true,
    });
  useDevWarnings(
    "SegmentedControl",
    process.env.NODE_ENV !== "production"
      ? () => {
          const known = (candidate: string | undefined) => candidate === undefined || items.some((item) => item.value === candidate);
          const first = items[0]?.value ?? "…";
          return [
            options !== undefined && ["options is not a prop", "<SegmentedControl items={[{ value, label }]}>"],
            onChange !== undefined && ["onChange is not a prop", "<SegmentedControl onValueChange={(value) => …}>"],
            !known(value) && [`value="${value}" matches no item`, `<SegmentedControl value="${first}">`],
            !own.had && !known(defaultValue) && [
              `defaultValue="${defaultValue}" matches no item`,
              `<SegmentedControl defaultValue="${first}">`,
            ],
            items.some((item) => item.href !== undefined) && [
              "a segment switches a view in place, so it has no href",
              "<Tabs> or links in a <nav>",
            ],
          ];
        }
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  const selected = value !== undefined ? value : own.value;
  const index = items.findIndex((item) => item.value === selected);
  const shown = items[index]?.value;
  const tabStop = index === -1 ? (first ?? items.find((item) => item.disabledReason)?.value) : selected;
  const labelId = useId();
  const locale = useSyncExternalStore<string | undefined>(noSubscription, inBrowser, onServer);
  // Set while an arrow, Home or End key moves focus, so the segment it lands on gets checked,
  // as a radio button does. Tab and pointer focus leave the value alone.
  const arrowed = useRef(false);
  // The values this control asked for since focus came in and has not seen checked yet, oldest first,
  // so one the app checks late, after a quicker key, still counts as the person's own and does not
  // pull focus back.
  // Stryker disable next-line ArrayDeclaration: the mutant's entry is no segment's value, so nothing checked ever matches it
  const asked = useRef<(string | undefined)[]>([]);
  // The last choice of the control's own that the app has heard of, or that a press has already replaced.
  const told = useRef(own);
  const choose = (pressed: string) => {
    // Never report the value that is already checked.
    if (pressed === selected) return;
    asked.current.push(pressed);
    told.current = own;
    setOwn({ value: pressed, had: true, stood: false });
    onValueChange?.(pressed);
  };
  // The app last heard of a segment that is gone, so it hears of the one chosen in its place, in the
  // commit that shows it: a press can't come in between and be followed by the older choice.
  useLayoutEffect(() => {
    if (!own.stood || told.current === own) return;
    told.current = own;
    onValueChange?.(own.value!);
  });
  const thumbRef = useRef<HTMLSpanElement>(null);
  // The segment that has focus. When the app takes it away, focus falls to the page, and it comes
  // back to the segment Tab would reach.
  const focused = useRef<Element | undefined>(undefined);
  // In a shadow root, the document's active element is only the root's host.
  const active = () => (thumbRef.current!.getRootNode() as Document | ShadowRoot).activeElement;
  useEffect(() => {
    if (focused.current?.isConnected !== false || document.activeElement !== document.body) return;
    arrowed.current = false;
    // Stryker disable next-line ArrayDeclaration: the mutant's entry is no segment's value, so nothing checked ever matches it
    asked.current = [];
    thumbRef.current!.parentElement!.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  });
  useEffect(() => {
    // The app checked another segment (a setting changed elsewhere) while a segment has focus:
    // focus follows the check, so the ring is never on a segment beside the thumb's.
    const group = thumbRef.current!.parentElement!;
    const answered = asked.current.indexOf(selected);
    asked.current = asked.current.slice(answered + 1);
    const checked = group.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!group.contains(active()) || answered !== -1 || !checked) return;
    // What was asked for before this is over: one the app refused must not pass for an answer later.
    // Stryker disable next-line ArrayDeclaration: the mutant's entry is no segment's value, so nothing checked ever matches it
    asked.current = [];
    checked.focus();
  }, [selected]);
  useEffect(() => {
    // Read from the page, since a window in the back sends no event for the moves above.
    focused.current = Array.from(thumbRef.current!.parentElement!.children).find((child) => child === active());
  });
  // Whether the segments may take more rows. A full-width track always may, so server HTML fits a phone, and so does a
  // track in a parent that grows with it. One as wide as its labels has equal columns, which CSS can't wrap, so it is
  // measured once laid out: its segments wrap when it is wider than its room (by more than the pixel two rounded widths
  // can differ), and stay so while the last is on another row.
  const [tight, setTight] = useState(false);
  const wraps = tight || (fullWidth && !glass);
  useEffect(
    () => {
      const group = thumbRef.current!.parentElement!;
      const root = group.parentElement!;
      const observer = new ResizeObserver(() => {
        const last = group.lastElementChild as HTMLElement;
        // Stryker disable next-line EqualityOperator: a first row starts nearer the track's top than its own height, and a later one further
        const below = last.offsetTop > last.offsetHeight;
        // A hidden control keeps what it had, and is measured again when it shows.
        if (root.clientWidth) setTight(below || group.offsetWidth - root.clientWidth > 1);
      });
      // The room is the root's width: a group just as wide as its labels keeps its size when the room changes.
      observer.observe(root);
      // The group's size changes with its labels.
      observer.observe(group);
      // Stryker disable next-line ArrowFunction: an observer left on a group that is gone reports nothing more
      return () => observer.disconnect();
    },
    // Stryker disable next-line ArrayDeclaration: equivalent; any constant dependency list runs this effect once, on mount.
    [],
  );
  // Each label shows whole; one wider than the control has nowhere to go and spills out of it, and development says so.
  useEffect(() => {
    /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
    if (process.env.NODE_ENV !== "production") {
      const group = thumbRef.current!.parentElement!;
      const observer = new ResizeObserver(() => {
        // The group grows to its labels' width; the component's root is the room it has. A root 0px wide has not been
        // laid out yet (or is hidden), so nothing spills from it: the next observation, with real room, decides.
        const [need, room] = [group.offsetWidth, group.parentElement!.clientWidth];
        if (!wraps || room === 0 || need <= room) return;
        // Stryker disable next-line EqualityOperator: of two labels as long as each other, either makes the example
        const longest = items.reduce((a, b) => (b.label.length > a.label.length ? b : a));
        devWarn(
          "SegmentedControl",
          `its longest label needs ${need}px and it has ${room}px, so it spills out`,
          `{ value: "${longest.value}", label: "${longest.label.split(" ")[0]}" }`,
          thumbRef,
        );
      });
      // The room is the root's width; new labels run this effect again.
      observer.observe(group.parentElement!);
      // Stryker disable next-line ArrowFunction: an observer left on a root that is gone reports nothing more
      return () => observer.disconnect();
    }
  }, [items, wraps]);
  // Roving focus is the control's own, not Base UI's composite, whose mount reads computed style.
  // The arrow keys wrap and follow the way the text runs; Home and End go to the ends.
  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    const segments = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-ouro-segment]:not(:disabled)"));
    const at = segments.indexOf(event.target as HTMLElement);
    // A key from a segment disabled while it had focus moves nothing.
    if (at === -1) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // The nearest `dir`, as PageDirection reads it.
    const next = (event.currentTarget.closest("[dir]") ?? document.documentElement).matches('[dir="rtl" i]') ? -1 : 1;
    const target = { Home: 0, End: -1, ArrowLeft: at - next, ArrowRight: at + next }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    segments.at(target % segments.length)!.focus();
  };
  const order = JSON.stringify(items.map((item) => item.value));
  const before = useRef<string | undefined>(undefined);
  // When the choice changes, the thumb slides from the old segment's layout box to the new one's as
  // a transform (a layout box, unlike the drawn one, ignores a press's shrink). The first commit
  // reads nothing: anchor positioning already places the thumb. The old choice is kept by value,
  // since the app can take segments away or reorder them. With its segment gone, or the choice
  // still the same, the thumb just appears where it belongs, ending a slide measured on the old
  // segments or, once they wrap, on the old rows.
  useLayoutEffect(() => {
    const old = before.current;
    before.current = shown;
    if (old === undefined || shown === undefined) return;
    const thumb = thumbRef.current!;
    const segments = thumb.parentElement!.querySelectorAll<HTMLElement>("[data-ouro-segment]");
    const values = JSON.parse(order) as string[];
    const [a, b] = [segments[values.indexOf(old)], segments[values.indexOf(shown)]!];
    if (!b.offsetWidth) return;
    thumb.style.transition = "none";
    if (a && a !== b) thumb.style.transform = `translate(${a.offsetLeft - b.offsetLeft + (a.offsetWidth - b.offsetWidth) / 2}px, ${a.offsetTop - b.offsetTop}px) scaleX(${a.offsetWidth / b.offsetWidth})`;
    void thumb.offsetWidth;
    thumb.style.transition = "";
    thumb.style.transform = "";
  }, [shown, order, tight]);
  const thumbStyle: CSSProperties = { opacity: index === -1 ? 0 : undefined };
  return (
    <div data-slot="segmented-control" data-ouro="segmented-control" className={cn(rootClass, fullWidth && "justify-items-stretch", revealOnHover && revealClass, className)}>
      <span id={labelId} data-slot="segmented-control-group-label" className={cn(labelClass, hideLabel && "sr-only")}>
        {label}
      </span>
      <div
        ref={ref}
        role="radiogroup"
        aria-labelledby={labelId}
        data-slot="segmented-control-group"
        data-orientation="horizontal"
        data-disabled={disabled ? "" : undefined}
        onKeyDown={move}
        onKeyDownCapture={(event) => {
          arrowed.current = /^(Arrow|Home$|End$)/.test(event.key);
          // A key moves the thumb at once; only a pointer slides it.
          event.currentTarget.toggleAttribute("data-ouro-keyboard", true);
        }}
        onPointerDownCapture={(event) => {
          // A pointer press focuses the segment it lands on; that focus is not an arrow key's.
          arrowed.current = false;
          event.currentTarget.toggleAttribute("data-ouro-keyboard", false);
        }}
        onFocusCapture={(event) => {
          focused.current = event.target;
        }}
        onBlurCapture={(event) => {
          // Focus leaving the group (by pointer, say) ends the arrow key's move.
          if (event.currentTarget.contains(event.relatedTarget)) return;
          arrowed.current = false;
          // A window that goes to the back blurs its focused segment too, and the page still counts it as focused.
          if (active() !== event.target) focused.current = undefined;
          // It also ends what the person asked for here: a check the app makes after this is its own.
          // Stryker disable next-line ArrayDeclaration: the mutant's entry is no segment's value, so nothing checked ever matches it
          asked.current = [];
        }}
        data-glass={glass ? "" : undefined}
        // Stryker disable next-line ConditionalExpression,LogicalOperator: fullWidth is tested on the plain group; the glass class sets its own look
        className={cn(groupClass, glass && [glassGroupClass, !tight && "rounded-full"], wraps && wrapGroupClass, fullWidth && "w-full")}
        style={tight ? rowsGroupStyle : undefined}
      >
        <span ref={thumbRef} aria-hidden="true" data-slot="segmented-control-thumb" data-ouro-segment-thumb="" className={thumbClass} style={thumbStyle} />
        {items.map((item) => (
          <Segment
            key={item.value}
            item={item}
            selected={item.value === selected}
            tabStop={item.value === tabStop}
            disabled={disabled}
            arrowedRef={arrowed}
            choose={choose}
            glass={glass}
            wraps={wraps}
            locale={locale}
          />
        ))}
      </div>
      {name !== undefined && <input type="hidden" name={name} value={shown ?? ""} disabled={disabled} />}
    </div>
  );
}
