"use client";

import { type HTMLAttributes, type JSX, type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { devWarn } from "~/lib/ouro/dev";
import { ScrollHeaderContext } from "~/lib/ouro/scroll-header";
import { drawScrollThumbs } from "~/lib/ouro/scroll-thumb";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";

/** Which way a ScrollArea scrolls. */
export type ScrollAreaOrientation = "vertical" | "horizontal" | "both";

/** The props ScrollArea adds to the div attributes it passes through. */
export interface ScrollAreaOwnProps {
  /** The content that scrolls. */
  children: ReactNode;
  /**
   * Which way the content scrolls. `horizontal` keeps a row of tags or cards on one line.
   * @default "vertical"
   */
  orientation?: ScrollAreaOrientation | (string & { 'Use "vertical", "horizontal" or "both"': never }) | undefined;
  /**
   * Names the scrolling region for screen readers ("Method", "Order history"). A keyboard
   * user can focus the region to scroll it, so give it a name when nothing else inside can
   * take focus.
   */
  label?: string | undefined;
  /**
   * A header that stays at the top while the content scrolls under it, such as `<PaneHeader flush title="Inbox" />`
   * or `<PaneHeader floating title="Inbox" />`. The area keeps it sticky inside the scroller, so nothing is measured
   * or padded to clear it, and a flush `PaneHeader` turns to glass by itself once content passes under. Keyboard focus
   * scrolls clear of it. Use this instead of a strip above the area, which cuts the content off at a hard edge.
   * Vertical areas only.
   */
  header?: ReactNode;
  /**
   * Keeps a scroll that reaches the area's end from scrolling the page behind it, for a
   * chat thread or a list inside a dialog. Off by default, so a finger that runs out of a
   * recipe's method keeps scrolling the page.
   * @default false
   */
  contain?: boolean | undefined;
  /**
   * Layout: the area's height or maximum height, which it scrolls inside (`h-72`,
   * `max-h-80`), and its width and margins. Appearance classes warn in development.
   */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;

  /**
   * Not a prop. The scrollbar is the browser's own, thin and in the theme's color, with a mouse or a finger.
   */
  type?: { "Use <ScrollArea>; the scrollbar is the browser's own": never };
  /** Not a prop. Set the height with a class: `<ScrollArea className="max-h-80">`. */
  maxHeight?: { 'Use <ScrollArea className="max-h-80">': never };
  /** Not a prop. Set the height with a class: `<ScrollArea className="h-72">`. */
  height?: { 'Use <ScrollArea className="h-72">': never };
}

/** Props for {@link ScrollArea}: its own props and the div attributes it passes through to the root. */
export type ScrollAreaProps = Omit<HTMLAttributes<HTMLDivElement>, keyof ScrollAreaOwnProps> & ScrollAreaOwnProps;

const orientations = ["vertical", "horizontal", "both"] as const;

/**
 * The browser's own scrollbar, thin and in the theme's muted color, so nothing measures the page to draw one:
 * a custom scrollbar needs a layout read at mount. A mouse drags it, a finger pans past it and the keyboard scrolls the viewport.
 */
const scrollbar =
  "[scrollbar-width:thin] [scrollbar-color:color-mix(in_oklab,var(--muted-foreground)_40%,transparent)_transparent] " +
  // Stryker disable next-line StringLiteral: a pointer-hover-only colour, which no test pointer state reaches
  "pointer-fine:hover:[scrollbar-color:color-mix(in_oklab,var(--muted-foreground)_60%,transparent)_transparent]";
const viewports = {
  vertical: "overflow-x-hidden overflow-y-auto",
  horizontal: "overflow-x-auto overflow-y-hidden",
  both: "overflow-auto",
} as const;

const focusable =
  "a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex='-1']),[contenteditable='true']";

const fadeWidth = 32;
// Fades the edge that hides content sideways with a mask, so nothing lies over the content (a contrast check sees its own
// background) and nothing takes focus or a ring. Set inline only while content is hidden sideways, so a region that fits stays
// unmasked and no page's stylesheet carries it.
const fade =
  "linear-gradient(to right,transparent,#000 var(--scroll-area-fade-left),#000 calc(100% - var(--scroll-area-fade-right)),transparent)"; // fade-ok: fades the edge of scrolled content, not a picture; gradient-ok: a mask that says more content is cut off past its edge

/**
 * Makes the viewport a tab stop while its content overflows, so a keyboard user can scroll it, and
 * says how far it hides content above and below: `data-overflow-y-start` and `data-overflow-y-end`
 * while that side hides more, with `--scroll-area-overflow-y-start` and `--scroll-area-overflow-y-end`
 * in pixels, and the same sideways with `data-overflow-x-start`, `data-overflow-x-end` and `--scroll-area-overflow-x-*`. Reads sizes when the browser reports a resize or a scroll, after layout, not while React commits.
 */
function useScrollTabStop(viewportRef: { current: HTMLDivElement | null }, vertical: boolean, sideways: boolean): void {
  // Whether the viewport scrolls up and down, from its orientation, which sets its overflow: an update reads no style to know.
  const scrollsY = useRef(vertical);
  const scrollsX = useRef(sideways);
  useLayoutEffect(() => {
    scrollsY.current = vertical;
    scrollsX.current = sideways;
  });
  // Watching starts in the commit, not after paint: the resize observer's first report comes before the first frame is drawn,
  // so the overflow is already marked there. It reads no size itself, so the commit still forces no layout.
  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    let hasFocusable: boolean | null = null;
    let prev = "";
    // Each property is seeded from the inline style on its first write; the style outlives an Activity's hide and show, so a return at the same size writes nothing.
    const written: Record<string, string> = {};
    const write = (name: string, value: string) => {
      written[name] ??= viewport.style.getPropertyValue(name);
      if (written[name] !== value) viewport.style.setProperty(name, (written[name] = value));
    };
    let pauseWatch: MutationObserver | null = null;
    // Stryker disable next-line BooleanLiteral: initial mount's unpaused update() always resets deferredCheck to false before any pause can read it
    let deferredCheck = false;
    let frame = 0;
    let frameCheck = false;
    const stopPauseWatch = () => {
      pauseWatch?.disconnect();
      pauseWatch = null;
    };
    const schedule = (check = true) => {
      frameCheck ||= check;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        const c = frameCheck;
        frameCheck = false;
        update(c);
      });
    };
    const watchHost = (host: Element) => {
      stopPauseWatch();
      pauseWatch = new MutationObserver(() => {
        const still = viewport.closest("[inert], [data-ouro-resizing]");
        if (still) return void (still !== host && watchHost(still));
        const wantCheck = deferredCheck;
        deferredCheck = false;
        stopPauseWatch();
        schedule(wantCheck);
      });
      pauseWatch.observe(host, { attributes: true, attributeFilter: ["inert", "data-ouro-resizing"] });
    };
    const update = (check = true) => {
      const pausedHost = prev ? viewport.closest("[inert], [data-ouro-resizing]") : null;
      if (pausedHost) {
        deferredCheck ||= check;
        if (!pauseWatch) watchHost(pausedHost);
        return;
      }
      const checkFocusable = check || deferredCheck;
      deferredCheck = false;
      const { clientHeight, clientWidth, scrollHeight, scrollWidth } = viewport;
      // A box collapsed to nothing (display: none) has no overflow to report, so the markers set before stay.
      if (prev && !clientHeight && !clientWidth && !scrollHeight && !scrollWidth) return;
      const hidden = scrollHeight - clientHeight;
      const scrollsAtAll = hidden > 0 || scrollWidth > clientWidth;
      const start = Math.max(0, viewport.scrollTop);
      const end = Math.max(0, hidden - start);
      // A one pixel threshold only absorbs rounding.
      const scrolls = hidden > 1 && scrollsY.current;
      // Stryker disable next-line ConditionalExpression: initial ResizeObserver calls update(true) so hasFocusable is populated before scroll can call update(false)
      if (scrollsAtAll && (checkFocusable || hasFocusable === null)) hasFocusable = viewport.querySelector(focusable) !== null;
      // Content inside can already take focus and scroll the viewport to it, so the viewport itself
      // needs no extra tab stop; axe's scrollable-region-focusable is satisfied either way. Writing
      // tabIndex is itself a tabindex mutation the observer below watches, so skip the write once the
      // value already holds, or setting it would retrigger the observer without end.
      const stop = scrollsAtAll && !hasFocusable ? 0 : -1;
      if (viewport.tabIndex !== stop) viewport.tabIndex = stop;
      const s = scrolls ? start : 0;
      const e = scrolls ? end : 0;
      const hiddenX = viewport.scrollWidth - viewport.clientWidth;
      const sidewaysOn = hiddenX > 1 && scrollsX.current;
      // The direction is asked of the viewport, not read from its style, so an update still reads no style.
      const rtl = viewport.matches(":dir(rtl)");
      const left = !sidewaysOn ? 0 : Math.max(0, rtl ? hiddenX - Math.abs(viewport.scrollLeft) : viewport.scrollLeft);
      const right = sidewaysOn ? Math.max(0, hiddenX - left) : 0;
      const [xs, xe] = sidewaysOn ? (rtl ? [right, left] : [left, right]) : [0, 0];
      const next = `${scrolls ? 1 : 0}|${s}|${e}|${xs}|${xe}|${left}|${right}`;
      if (next === prev) return;
      prev = next;
      // Stryker disable next-line EqualityOperator: a one pixel threshold only absorbs rounding; no test can place a scroll offset at exactly one pixel
      const sOn = scrolls && start > 1;
      // Stryker disable next-line EqualityOperator: a one pixel threshold only absorbs rounding; no test can place a scroll offset at exactly one pixel
      const eOn = scrolls && end > 1;
      if (viewport.hasAttribute("data-overflow-y-start") !== sOn) viewport.toggleAttribute("data-overflow-y-start", sOn);
      if (viewport.hasAttribute("data-overflow-y-end") !== eOn) viewport.toggleAttribute("data-overflow-y-end", eOn);
      write("--scroll-area-overflow-y-start", `${s}px`);
      write("--scroll-area-overflow-y-end", `${e}px`);
      // Stryker disable next-line EqualityOperator: a one pixel threshold only absorbs rounding; no test can place a scroll offset at exactly one pixel
      const xsOn = xs > 1;
      // Stryker disable next-line EqualityOperator: a one pixel threshold only absorbs rounding; no test can place a scroll offset at exactly one pixel
      const xeOn = xe > 1;
      if (viewport.hasAttribute("data-overflow-x-start") !== xsOn) viewport.toggleAttribute("data-overflow-x-start", xsOn);
      if (viewport.hasAttribute("data-overflow-x-end") !== xeOn) viewport.toggleAttribute("data-overflow-x-end", xeOn);
      write("--scroll-area-overflow-x-start", `${xs}px`);
      write("--scroll-area-overflow-x-end", `${xe}px`);
      // The edge fade grows with the hidden distance up to its full width, so it is gone at the end and never animates.
      write("--scroll-area-fade-left", `${sidewaysOn ? Math.min(fadeWidth, left) : 0}px`);
      write("--scroll-area-fade-right", `${sidewaysOn ? Math.min(fadeWidth, right) : 0}px`);
      viewport.style.maskImage = xsOn || xeOn ? fade : "";
    };
    const onScroll = () => update(false);
    const observer = new ResizeObserver(() => update());
    // Stryker disable next-line CallExpression: the observer fires for the first child's resize too, so a height change reaches update either way
    observer.observe(viewport);
    observer.observe(viewport.firstElementChild!);
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: passive scroll listener only hints the browser compositor and changes no observable DOM behaviour
    viewport.addEventListener("scroll", onScroll, { passive: true });
    // Content can gain or lose focusable elements with no resize (a disabled button turning
    // enabled), which changes whether the viewport itself still needs the tab stop.
    // A burst of changes (a list mounting its rows) reads sizes once, in the next frame, not after each commit.
    // A tabindex move that leaves its element focusable (a roving tabindex) changes nothing an update reads, so it schedules none.
    const content = new MutationObserver((records) => {
      if (!records.every((r) => r.attributeName === "tabindex" && (r.target === viewport || (hasFocusable && (r.target as Element).matches(focusable))))) schedule();
    });
    content.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ["tabindex", "disabled", "href"] });
    const stopThumbs = drawScrollThumbs(viewport);
    // Stryker disable next-line BlockStatement,CallExpression,StringLiteral: cleanup only releases listeners on an element that is going away, which nothing can observe
    return () => {
      // Stryker disable next-line CallExpression: cleanup only releases an observer on an element that is going away, which nothing can observe
      observer.disconnect();
      // Stryker disable next-line CallExpression: cleanup only releases an observer on an element that is going away, which nothing can observe
      content.disconnect();
      // Stryker disable next-line CallExpression: cleanup only disconnects a pause watcher on an element that is going away
      stopPauseWatch();
      // Stryker disable next-line CallExpression: cleanup only drops a read queued for an element that is going away, which nothing can observe
      cancelAnimationFrame(frame);
      // Stryker disable next-line CallExpression,StringLiteral: cleanup only releases a listener on an element that is going away, which nothing can observe
      viewport.removeEventListener("scroll", onScroll);
      // Stryker disable next-line CallExpression: cleanup only takes away thumbs beside a viewport that is going away with its root, which nothing can observe
      stopThumbs();
    };
  },
  // Stryker disable next-line ArrayDeclaration: the ref object never changes, so the effect runs once either way
  [viewportRef]);
}

/**
 * Warns when the viewport takes keyboard focus to scroll (it is a tab stop once
 * the content overflows) but has no name and nothing inside that could take focus instead.
 * Development only.
 * @claim "Warns when the viewport takes keyboard" registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx::ScrollArea development messages > warns when the area takes keyboard focus to scroll but has no name)
 */
function useUnnamedRegionCheck(viewportRef: { current: HTMLDivElement | null }, label: string | undefined): void {
  const key = useRef({});
  useEffect(() => {
    /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
    if (process.env.NODE_ENV !== "production") {
      const viewport = viewportRef.current;
      if (!viewport || label) return;
      const check = () => {
        if (viewport.tabIndex === 0 && !viewport.querySelector(focusable)) {
          devWarn("ScrollArea", "the area takes keyboard focus to scroll, and has no name", '<ScrollArea label="Method">', key.current);
        }
      };
      check();
      const observer = new MutationObserver(check);
      observer.observe(viewport, { attributes: true, attributeFilter: ["tabindex"] });
      return () => observer.disconnect();
    }
  }, [viewportRef, label]);
}

/**
 * Follows the scroll for a header the area holds: whether content has scrolled under it, and its height as the
 * viewport's `scroll-padding-top`, so focus and anchors scroll clear of it.
 */
function useHeaderSync(viewportRef: { current: HTMLDivElement | null }, headerRef: { current: HTMLDivElement | null }, held: boolean): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const viewport = viewportRef.current!;
    const header = headerRef.current;
    if (!header) return;
    const read = () => setScrolled(viewport.scrollTop > 0);
    read();
    viewport.addEventListener("scroll", read, { passive: true });
    const observer = new ResizeObserver(() => {
      viewport.style.scrollPaddingTop = `${header.offsetHeight}px`;
    });
    observer.observe(header);
    return () => {
      viewport.removeEventListener("scroll", read);
      observer.disconnect();
      viewport.style.removeProperty("scroll-padding-top");
      setScrolled(false);
    };
  }, [viewportRef, headerRef, held]);
  return scrolled;
}

/**
 * Warns when an opaque, borderless strip sits right above the area in a column, so content cuts off at its edge
 * where a `header` would let it scroll under glass. Development only.
 */
function useOpaqueStripCheck(viewportRef: { current: HTMLDivElement | null }, held: boolean): void {
  const key = useRef({});
  useEffect(() => {
    /* istanbul ignore else @preserve -- the else path exists only in production bundles; scripts/dev-strip.test.mjs covers it */
    if (process.env.NODE_ENV !== "production") {
      const root = viewportRef.current!.parentElement!;
      if (held) return;
      // Read after the frame that draws the area, so the check adds no layout read to the mount.
      const frame = requestAnimationFrame(() => {
        const strip = root.previousElementSibling;
        if (!strip) return;
        const column = getComputedStyle(root.parentElement!);
        const look = getComputedStyle(strip);
        // A computed colour is rgb() when opaque and rgba() or "/ alpha" when not.
        const shelf =
          column.display.endsWith("flex") && column.flexDirection === "column" &&
          !/rgba|\//.test(look.backgroundColor) && look.backdropFilter === "none" && look.borderBottomWidth === "0px" &&
          strip.getBoundingClientRect().height > 0 && strip.getBoundingClientRect().height <= 120;
        if (shelf) {
          devWarn("ScrollArea", "an opaque strip above the area cuts its content off at a hard edge", "<ScrollArea header={<PaneHeader flush title=\"Inbox\" />}>", key.current);
        }
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [viewportRef, held]);
}

/**
 * A scrolling region with a thin scrollbar in the theme's color, inside a height you set.
 * It keeps the browser's own scrolling, so touch, the mouse wheel, the keyboard and
 * momentum come with it. Where that scrollbar shows nothing at rest (an overlay scrollbar, as on
 * macOS and phones), the area draws Ouro's scroll thumb beside the content while it overflows. Content
 * that goes on past an edge is cut off there.
 * A vertical area also marks the viewport with `data-overflow-y-start` and `data-overflow-y-end`
 * while that edge hides content, and sets `--scroll-area-overflow-y-start` and `--scroll-area-overflow-y-end`
 * (pixels hidden), so a parent can draw a hairline once it is scrolled from the start. A horizontal or
 * both-ways area does the same sideways (`data-overflow-x-start`, `data-overflow-x-end`) and fades the edge that hides
 * content until it is scrolled to the end. The fade is static, so reduced motion sees the same. Its focus ring
 * is drawn over the content, so a header that sticks to the top never hides an edge of it.
 *
 * The viewport paints `--ouro-scroller-surface`, falling back to its local `--muted`; Card, Popover,
 * Menu, Select, Combobox, Dialog and Sheet set their own. The default is opaque because
 * Chromium on Windows keeps a see-through scroller off the compositor where LCD text is on, and repaints
 * it on every scroll frame (ourostack/ouro-ui#2891). Set the token to another theme surface when
 * needed (`[--ouro-scroller-surface:var(--card)]`); on glass, set it to `transparent`.
 *
 * Use plain page scrolling instead for a page's main content, and `Dialog` or `Sheet`,
 * which scroll their own bodies, for long content in an overlay.
 *
 * @group Layout
 * @see https://ui.ouroboros.bot/docs/scroll-area
 *
 * @example
 * <ScrollArea className="h-72" label="Method">
 *   {steps.map((step) => <Text key={step.id}>{step.text}</Text>)}
 * </ScrollArea>
 * <ScrollArea orientation="horizontal" label="Tags">
 *   <Row gap="sm">{tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}</Row>
 * </ScrollArea>
 * @claim "the area draws Ouro's scroll thumb beside the content while it overflows" registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx::ScrollArea > draws Ouro's scroll thumb beside the content while it overflows, down a vertical area and across a horizontal one)
 * @claim "The viewport paints `--ouro-scroller-surface`" registry/ouro/components/ouro/scroll-area/scroll-area.surface.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.surface.test.tsx::ScrollArea surface > follows the token an app sets on the surface behind it)
 * @claim "The default is opaque because" registry/ouro/components/ouro/scroll-area/scroll-area.surface.test.tsx verify:fileLine(registry/ouro/components/ouro/scroll-area/scroll-area.surface.test.tsx, /commands\.compositedLayers\(\)/)
 * @claim "Its focus ring is drawn over the content" registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx::ScrollArea > draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content)
 * @claim "It keeps the browser's own scrolling" registry/ouro/components/ouro/scroll-area/scroll-area.touch.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.touch.test.tsx::leaves touch scrolling to the browser: the viewport is a native scroll container)
 * @claim "It keeps the browser's own scrolling" registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx verify:testExists(registry/ouro/components/ouro/scroll-area/scroll-area.test.tsx::ScrollArea > draws a thin native scrollbar in the theme's muted color, and scrolls only the way it is asked to)
 */
export function ScrollArea(props: ScrollAreaProps): JSX.Element {
  const { children, header, orientation: orientationProp = "vertical", label, contain, className, type, maxHeight, height, ...rest } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const held = header != null && header !== false;
  const scrolledUnder = useHeaderSync(viewportRef, headerRef, held);
  useOpaqueStripCheck(viewportRef, held);
  useUnnamedRegionCheck(viewportRef, label);
  const orientation = (orientations as readonly string[]).includes(orientationProp) ? (orientationProp as ScrollAreaOrientation) : "vertical";
  useScrollTabStop(viewportRef, orientation !== "horizontal", orientation !== "vertical");
  useAppearanceClassNameCheck(
    "ScrollArea",
    className,
    process.env.NODE_ENV !== "production" ? "put the ScrollArea inside a <Card> for a frame" : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "ScrollArea",
    process.env.NODE_ENV !== "production"
      ? () => [
          orientation !== orientationProp && [
            `orientation="${String(orientationProp)}" is not an orientation; use "vertical", "horizontal", "both"`,
            `<ScrollArea orientation="${String(orientationProp).toLowerCase().startsWith("x") ? "horizontal" : "vertical"}">`,
          ],
          type !== undefined && ["type is not a prop; the scrollbar is the browser's own", "<ScrollArea>"],
          maxHeight !== undefined && ["maxHeight is not a prop", '<ScrollArea className="max-h-80">'],
          height !== undefined && ["height is not a prop", '<ScrollArea className="h-72">'],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  return (
    <div
      data-slot="scroll-area"
      {...rest}
      data-ouro="scroll-area"
      className={cn(
        "group/scroll-area relative flex min-h-0 min-w-0 flex-col overflow-hidden",
        className,
      )}
    >
      <div
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        data-scroll-viewport=""
        // Stryker disable next-line UnaryOperator: the observer sets the real value as soon as it starts, before any read
        tabIndex={-1}
        data-ouro-control="scroll-area"
        data-ouro-part="viewport"
        role={label ? "region" : undefined}
        aria-label={label}
        // While focused, isolate keeps the content's own stacking (a sticky header's z-index) inside the viewport, under the
        // focus ring. Only then: at rest the content stacks with the page, as it always has.
        className={cn(
          "peer min-h-0 bg-[color:var(--ouro-scroller-surface,var(--muted))] focus-visible:isolate flex-1 rounded-[inherit] outline-none",
          "[&_[data-ouro=button][data-tone=primary][data-variant=plain]]:text-[color-mix(in_oklab,var(--primary)_80%,var(--foreground))]",
          viewports[orientation], scrollbar, contain && "overscroll-contain",
        )}
      >
        <div data-slot="scroll-area-content" className={orientation === "vertical" ? "min-w-0" : "min-w-fit"}>
          {held ? (
            <div ref={headerRef} data-slot="scroll-area-header" data-ouro-allow={scrolledUnder ? "overlap" : undefined} data-ouro-allow-why={scrolledUnder ? "scrolls under" : undefined} className="sticky top-0 z-10">
              <ScrollHeaderContext.Provider value={scrolledUnder}>{header}</ScrollHeaderContext.Provider>
            </div>
          ) : null}
          {children}
        </div>
      </div>
      {/* The viewport's focus ring, drawn over it, so content that sticks to an edge never covers it. It is
          there only while the viewport has focus: at rest nothing lies over the content, so a contrast check sees the text's own background. */}
      <span
        aria-hidden="true"
        data-slot="scroll-area-focus-ring"
        data-scroll-focus-ring=""
        className="pointer-events-none absolute inset-0 hidden rounded-[inherit] outline-ring -outline-offset-2 peer-focus-visible:block peer-focus-visible:outline-2 peer-focus-visible:outline-solid"
      />
    </div>
  );
}
