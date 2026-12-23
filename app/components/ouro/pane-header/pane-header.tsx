"use client";

import type { HTMLAttributes, JSX, ReactNode, Ref } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { useScrolledUnder } from "~/lib/ouro/scroll-header";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";

const pillClass =
  "flex h-11 shrink-0 items-center gap-1 rounded-full border border-(--ouro-glass-rim) p-1.5 shadow-(--ouro-shadow-float) backdrop-blur-xl " +
  "bg-[color-mix(in_oklab,var(--ouro-glass)_var(--ouro-glass-tint),transparent)] " +
  "[@media(prefers-reduced-transparency:reduce)]:bg-(--ouro-glass-solid) [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none " +
  "contrast-more:bg-(--ouro-glass-solid) contrast-more:border-current contrast-more:backdrop-blur-none";

// The flush row sits on the pane's own surface with a transparent edge, and while `scrolled` turns to glass: the
// page's surface, translucent and blurred, with a hairline under it, solid with reduced transparency or more contrast.
// Ouro's glass tint is for controls: in dark mode its light lens would drop a header's muted text under 4.5:1, and its
// solid fill is light. These are the classes StackedLayout's sticky bar and the floating pills already use, so they
// add no rules to an app's stylesheet. Only colours transition, so the change reads the same with reduced motion.
// Being part of the pane, not something arriving on it, the row draws at full opacity from its first frame.
const flushClass =
  "box-border flex min-h-13 min-w-0 items-center gap-2 border-b border-solid border-transparent px-4 py-2 transition-colors duration-(--ouro-duration-fast) ease-(--ouro-ease-out)";
const flushScrolledClass =
  "border-border/60 bg-background/80 backdrop-blur-xl [@media(prefers-reduced-transparency:reduce)]:bg-background [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none " +
  "contrast-more:bg-background contrast-more:border-current contrast-more:backdrop-blur-none";

/** The props PaneHeader adds to the `<header>` attributes it passes through. */
export interface PaneHeaderOwnProps {
  /** What the pane is: its name, at the start. */
  title?: ReactNode;
  /** The pane's own controls, such as a filter or a view switch, after the title. */
  controls?: ReactNode;
  /** What a person does here, such as a call or a menu button, pinned to the end. */
  actions?: ReactNode;
  /** More in the row, after the controls and before the actions. */
  children?: ReactNode;
  /** Float the title (with the controls) and the actions as glass pills inset from the edge, the title's at the start and the actions' at the end, as a chat's header does. Off, the row is flat. */
  floating?: boolean | undefined;
  /**
   * Sit flush on the pane's surface as one row 52px tall, with neither pills nor an edge, so the header reads as part of
   * the pane until its content scrolls under it. Pass `floating` or `flush`, not both.
   *
   * @claim "one row 52px tall" registry/ouro/components/ouro/pane-header/pane-header.test.tsx verify:testExists(registry/ouro/components/ouro/pane-header/pane-header.test.tsx::PaneHeader flush > is one row 52px tall on the pane's surface, with neither pills nor an edge)
   */
  flush?: boolean | undefined;
  /**
   * With `flush`: the pane's content has scrolled under the header, so the row turns to glass with a hairline under it,
   * or to a solid surface when the person asks for less transparency or more contrast. Inside a
   * `ScrollArea`'s `header` it follows that area's scroll by itself; pass it only to say otherwise, or for a scroller
   * of your own, with its state such as `scrollTop > 0`.
   *
   * @claim "the row turns to glass" registry/ouro/components/ouro/pane-header/pane-header.test.tsx verify:testExists(registry/ouro/components/ouro/pane-header/pane-header.test.tsx::PaneHeader flush > turns to glass with a hairline under it when scrolled, over the fast duration)
   * @claim "a solid surface when the person asks" registry/ouro/components/ouro/pane-header/pane-header.test.tsx verify:testExists(registry/ouro/components/ouro/pane-header/pane-header.test.tsx::PaneHeader flush > is a solid surface when scrolled with reduced transparency or more contrast)
   */
  scrolled?: boolean | undefined;
  /** Layout only: margins, padding, width (`px-4 py-2`). Appearance classes warn in development. */
  className?: string | undefined;
  ref?: Ref<HTMLElement> | undefined;

  /** Not a prop. The pane's name is `title`: `<PaneHeader title="Calendar" />`. */
  heading?: { 'Use <PaneHeader title="Calendar" />': never };
  /** Not a prop. The buttons at the end are `actions`: `<PaneHeader actions={<Button>New</Button>} />`. */
  action?: { 'Use actions={<Button>New</Button>}': never };
}

/** Props for {@link PaneHeader}: its own props and the `<header>` attributes it passes through. */
export type PaneHeaderProps = Omit<HTMLAttributes<HTMLElement>, keyof PaneHeaderOwnProps | "title"> & PaneHeaderOwnProps;

/**
 * The one header at the top of a pane (a chat, a folder's list, a calendar, a feed, a side pane): a title, the
 * pane's own controls and its actions on one row, with the actions pinned to the end.
 *
 * Use `PageHeader` instead for the top of a whole page, `ChatHeader` for an open chat's people, and `Toolbar` for a
 * row of controls with no title.
 *
 * @group Layout
 * @see https://ui.ouroboros.bot/docs/pane-header
 *
 * @example
 * <PaneHeader title={<Heading level={2}>Calendar</Heading>} controls={<Button variant="plain">Today</Button>} actions={<Button>New event</Button>} />
 */
export function PaneHeader(props: PaneHeaderProps): JSX.Element {
  const {
    title,
    controls,
    actions,
    children,
    className,
    floating,
    flush,
    scrolled: scrolledProp,
    // Guard props (hint types), dropped here so they never reach the DOM.
    heading,
    action,
    ...rest
  } = props;
  const scrolledUnder = useScrolledUnder();
  const scrolled = scrolledProp ?? scrolledUnder;
  useAppearanceClassNameCheck(
    "PaneHeader",
    className,
    process.env.NODE_ENV !== "production"
      ? (token: string) => `remove "${token}"; PaneHeader sets its own look from the theme`
      : // Stryker disable next-line StringLiteral: production only; the check never runs there.
        /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "PaneHeader",
    process.env.NODE_ENV !== "production"
      ? () => [
          heading !== undefined && ["heading is not a prop", '<PaneHeader title="Calendar" />'],
          action !== undefined && ["action is not a prop", "<PaneHeader actions={<Button>New</Button>} />"],
          floating && flush && ["floating and flush are two looks, so it rendered floating", "<PaneHeader flush scrolled={scrolled} />"],
          scrolledProp && !flush && !floating && ["scrolled changes only a flush header", "<PaneHeader flush scrolled={scrolled} />"],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  if (floating) {
    return (
      <header data-slot="pane-header" {...rest} data-ouro="pane-header" data-floating="" className={cn("flex min-w-0 items-center gap-3 p-3 ouro-arrive", className)}>
        {title != null || controls != null || children != null ? (
          <div data-slot="pane-header-pill" className={cn(pillClass, "min-w-0 shrink-[20] overflow-hidden")}>
            {title}
            {controls}
            {children}
          </div>
        ) : null}
        {actions != null ? (
          <div data-slot="pane-header-actions" className={cn(pillClass, "ms-auto min-w-0 shrink")}>
            {actions}
          </div>
        ) : null}
      </header>
    );
  }
  if (flush) {
    return (
      <header data-slot="pane-header" {...rest} data-ouro="pane-header" data-flush="" data-scrolled={scrolled ? "" : undefined} className={cn(flushClass, scrolled && flushScrolledClass, className)}>
        {title}
        {controls}
        {children}
        {actions != null ? (
          <span data-slot="pane-header-actions" className="ms-auto flex shrink-0 items-center gap-1">
            {actions}
          </span>
        ) : null}
      </header>
    );
  }
  return (
    <header data-slot="pane-header" {...rest} data-ouro="pane-header" className={cn("flex min-w-0 items-center gap-2 ouro-arrive", className)}>
      {title}
      {controls}
      {children}
      {actions != null ? (
        <span data-slot="pane-header-actions" className="ms-auto flex shrink-0 items-center gap-1">
          {actions}
        </span>
      ) : null}
    </header>
  );
}
