"use client";

import { useRef, useState, type JSX, type ReactElement, type ReactNode, type RefObject } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { holdLastWords } from "~/lib/ouro/hold-last-words";
import { devThrow } from "~/lib/ouro/dev";
import { floatingAlign, floatingHint, floatingPlacementWarnings, floatingSide, type FloatingAlign, type FloatingSide } from "~/lib/ouro/floating";
import { lastInput } from "~/lib/ouro/last-input";
import { checkOpenMode, type TriggerOrOpen } from "~/lib/ouro/open-mode";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { useKeyboardScrollable } from "~/lib/ouro/use-keyboard-scrollable";
import { useSheetPresentation } from "~/lib/ouro/use-sheet-presentation";
import { useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import {
  PopoverClose,
  PopoverDescription,
  PopoverPopupUnchecked,
  PopoverPortal,
  PopoverPositionerUnchecked,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ouro/popover/popover-parts";
import { popoverCloseClass, popoverGlassClass } from "~/components/ouro/popover/popover-styles";

export type { PopoverAlign, PopoverSide } from "~/components/ouro/popover/popover-parts";

/**
 * How a Popover presents: `auto` is a popover from 640px up and a bottom sheet below.
 *
 * @claim "How a Popover presents: `auto` is" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > is a bottom sheet below 640px with presentation auto, and a popover from 640px up)
 */
export type PopoverPresentation = "auto" | "popover" | "sheet";

const presentations: readonly PopoverPresentation[] = ["auto", "popover", "sheet"];

/**
 * Whether a dialog or sheet that does not hold the popover's anchor is open now, or opening as this popover's own
 * exit transition still runs, so returning focus to the anchor would take it from there. Reads `data-open` (Base
 * UI's own open marker) rather than focus: an overlay opened in the same handler that closes this popover may not
 * yet hold focus when `finalFocus` runs (#3612), as #2675 found for Dialog and Sheet closing into one another.
 */
const otherLayerOpen = (anchor: Element | null | undefined) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-open], [role="alertdialog"][data-open]')].some(
    (layer) => layer.getAttribute("data-ouro-presentation") !== "popover" && !(anchor && layer.contains(anchor)),
  );

const controlFix = "<Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>";

/** Props shared by both ways of opening a Popover. */
export interface PopoverBaseProps {
  /**
   * Names the popover for screen readers and shows at its top. Always required; hide it with `hideTitle`.
   *
   * @claim "Always required; hide it with `hideTitle`" registry/ouro/components/ouro/popover/popover.test-d.ts verify:fileLine(registry/ouro/components/ouro/popover/popover.test-d.ts, /\{\strigger:\sReactElement;\schildren:\s"Body"\s\}>\(\)\.not\.toExtend<PopoverProps>/)
   */
  title: string;
  /** Hides the title visually. It still names the popover for screen readers. */
  hideTitle?: boolean | undefined;
  /** A short line under the title, read out when the popover opens. */
  description?: ReactNode;
  /**
   * The label of the close button, the last control in the popover. It is hidden until
   * it has keyboard focus, so screen-reader users on phones (who have no Escape key)
   * can always close the popover. @default "Close"
   * @claim "It is hidden until it has" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > has a close button for screen readers, hidden until it has keyboard focus, labelled by closeLabel)
   */
  closeLabel?: string | undefined;
  /**
   * The side of the trigger the popover sits on; it flips when there is no room. @default "bottom"
   *
   * @claim "it flips when there is no room" https://base-ui.com/react/components/popover verify:urlOk(https://base-ui.com/react/components/popover)
   */
  side?: FloatingSide | (string & { 'Use "top", "bottom", "left" or "right"': never }) | undefined;
  /** How the popover lines up with the trigger along that side. @default "center" */
  align?: FloatingAlign | (string & { 'Use "start", "center" or "end": left is "start", right is "end"': never }) | undefined;
  /**
   * `popover` stays beside the trigger at every width. `auto` is a popover from the `sm`
   * breakpoint (640px) up and a bottom sheet below it, for a popover with controls that
   * would be fiddly on a phone. `sheet` is always a bottom sheet. The server renders the
   * popover form and corrects it on hydration.
   * @default "popover"
   * @claim "`auto` is a popover from the" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > is a bottom sheet below 640px with presentation auto, and a popover from 640px up)
   * @claim "`auto` is a popover from the" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > stays open, with the same trigger node, when a resize crosses 640px)
   * @claim "`popover` stays beside the trigger at" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > stays a popover on a phone by default)
   * @claim "`auto` is a popover from the" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > stays a popover on a phone by default)
   * @claim "`sheet` is always a bottom sheet" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > is always a sheet with presentation sheet)
   */
  presentation?: PopoverPresentation | (string & { 'Use "auto", "popover" or "sheet"': never }) | undefined;
  /**
   * Whether the open popover holds the page: it locks the page's scroll, and a click outside
   * only closes it, as a right-click there does. `modal={false}` leaves the page scrolling and
   * its controls live, so a click outside closes the popover and reaches what is under it too.
   * The sheet always holds the page.
   * @default true
   * @claim "it locks the page's scroll" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > holds the page while open: its scroll is locked, and a click outside only closes it)
   * @claim "a click outside only closes it" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > holds the page while open: its scroll is locked, and a click outside only closes it)
   * @claim "as a right-click there does" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > closes on a right-click outside, with no menu of the browser's)
   * @claim "The sheet always holds the page" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > keeps the sheet holding the page with modal={false})
   * @claim "`modal={false}` leaves the page scrolling" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > with modal={false}, leaves the page scrolling and its controls live: a click outside reaches them and closes the popover)
   */
  modal?: boolean | undefined;
  /**
   * Draws the popover as glass: the theme's glass tint over what is behind it, blurred, with the glass rim as its edge,
   * for a popover that floats over rich content such as a picture or a calendar. It turns solid, with a defined edge,
   * under reduced transparency or more contrast. The bottom sheet keeps its solid fill.
   * @default false
   */
  glass?: boolean | undefined;
  /**
   * The body. It scrolls when the popover is taller than the space beside the trigger. Its focus ring is drawn over
   * the content, so a header that sticks to the top never hides an edge of it.
   * @claim "Its focus ring is drawn over the content" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content)
   */
  children: ReactNode;
  /**
   * Layout only, applied to the popover panel: width (18rem, `w-ouro-72`, by default) and
   * margins. Your classes win over Ouro UI's, except the popover keeps a top inset for its
   * focus ring. The sheet keeps its full width. Appearance classes warn in development.
   * @claim "Layout only, applied to the popover" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > is 18rem wide by default, and className sets layout)
   * @claim "Your classes win over Ouro UI's, except the popover keeps a top inset for its focus ring" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > keeps the focused close button beside the title and clear of the popup in %s)
   */
  className?: string | undefined;

  /** Not a prop. Ouro UI uses `open` with `onOpenChange`: `<Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>`. */
  isOpen?: { 'Use <Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>': never };
  /** Not a prop. `onOpenChange(false)` fires on close: `<Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>`. */
  onClose?: { 'Use <Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>': never };
  /** Not a prop. Ouro UI splits placement into `side` and `align`: `<Popover side="bottom" align="start">`. */
  placement?: { 'Use side="bottom" align="start"': never };
  /** Not a prop. The body is the children: `<Popover title="…" trigger={…}>…</Popover>`. */
  content?: { 'Use children: <Popover title="..." trigger={...}>...</Popover>': never };
}

/** An uncontrolled Popover: `trigger` opens and closes it, and it sits beside the trigger. */
export type PopoverWithTriggerProps = PopoverBaseProps & {
  /** The element that opens and closes the popover, usually a Button: `trigger={<Button>Share</Button>}`. */
  trigger: ReactElement;
  /** Not with `trigger`. Remove `trigger` to control the popover with `open`, `onOpenChange` and `anchor`. */
  open?: TriggerOrOpen;
  /** Not with `trigger`. Remove `trigger` to control the popover with `open`, `onOpenChange` and `anchor`. */
  onOpenChange?: never;
  /** Not with `trigger`. The popover sits beside its trigger. */
  anchor?: never;
};

/** A controlled Popover: you own `open`, update it in `onOpenChange`, and say what it points at with `anchor`. */
export type PopoverControlledProps = PopoverBaseProps & {
  /**
   * Whether the popover is open. After a touch or pen tap the popover focuses itself
   * rather than its first input, so no software keyboard pops up; after a key press it
   * focuses the first control.
   * @claim "After a touch or pen tap" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::controlled Popover > focuses its first control after a keyboard open, and its popup after a pen tap)
   * @claim "After a touch or pen tap" registry/ouro/components/ouro/popover/popover.touch.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.touch.test.tsx::Popover on a phone > stays a popover beside the trigger by default, and focuses the popup, not its input, after a tap)
   */
  open: boolean;
  /** Called with `false` when the user dismisses the popover (Escape, outside press, the close button). */
  onOpenChange: (open: boolean) => void;
  /**
   * The element the popover points at, usually the button that toggles it:
   * `anchor={buttonRef}`. While the popover holds the page, a press on it only closes the
   * popover, as any press outside does. With `modal={false}` a press on it never counts as an
   * outside press, so its own `onClick` can toggle `open`.
   * @claim "a press on it only closes the" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::controlled Popover > positions against anchor, and a press on the anchor only closes it, without its onClick)
   * @claim "With `modal={false}` a press on" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::controlled Popover > with modal={false}, leaves a press on the anchor to its own onClick, which closes it without reopening)
   */
  anchor: RefObject<HTMLElement | null>;
  /**
   * Where focus goes when the popover closes, when that is not the anchor: `finalFocus={gridRef}`.
   * Use it when the element the popover pointed at is gone by then, such as a deleted row.
   * The ref is read as the popover closes, so it can name an element drawn after `open` became false.
   */
  finalFocus?: RefObject<HTMLElement | null>;
  /** Not with `open`. Remove `open`, `onOpenChange` and `anchor` to let a trigger open the popover. */
  trigger?: never;
};

/** Props for {@link Popover}: either `trigger`, or `open` with `onOpenChange` and `anchor`. */
export type PopoverProps = PopoverWithTriggerProps | PopoverControlledProps;

/**
 * A small panel beside its trigger, for a short form or a few choices: a share link,
 * filters, a quick edit. It is named by its title, closes on Escape and outside presses,
 * returns focus to the trigger, and flips to the other side when there is no room. While
 * it is open it holds the page, as a menu does: a click outside only closes it, and never
 * also presses what is under it (`modal={false}` lets the click through). With
 * `presentation="auto"` it is a bottom sheet on phones (below 640px).
 *
 * Use `trigger` for a popover a button opens, or `open` with `onOpenChange` and `anchor`
 * to control it. To give the trigger a tooltip too, put the Tooltip inside `trigger`:
 * `trigger={<Tooltip content="Share recipe"><Button aria-label="Share">…</Button></Tooltip>}`. Use `Tooltip` instead for a short label on hover or focus, `HoverCard`
 * for a preview of a link, and `Dialog` when the task needs
 * the user's full attention.
 *
 * It stacks above the page at `--ouro-layer`, a z-index of 50 by default (from
 * ouro-base.css), like Dialog and Sheet. Opened from inside a Dialog or a Sheet, it shows
 * above it. Raise it in a `:root` rule of your own after
 * the Ouro tokens, outside any `@layer`: `:root { --ouro-layer: 60; }`.
 *
 * @group Overlays
 * @see https://ui.ouroboros.bot/docs/popover
 *
 * @example
 * <Popover title="Share recipe" trigger={<Button>Share</Button>}>
 *   <TextField label="Link" defaultValue={url} readOnly />
 * </Popover>
 * <Popover title="Filters" presentation="auto" open={open} onOpenChange={setOpen} anchor={filtersRef}>
 *   <FilterForm />
 * </Popover>
 * @claim "` it is a bottom sheet on phones" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover presentation > is a bottom sheet below 640px with presentation auto, and a popover from 640px up)
 * @claim "It stacks above the page at" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover stacking > puts the portal on the --ouro-layer level, as its own stacking context)
 * @claim "Opened from inside a Dialog or a Sheet" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover stacking > shows above a %s it is opened from)
 * @claim "It stacks above the page at" registry/ouro/theme/ouro-base.css verify:fileLine(registry/ouro/theme/ouro-base.css, /^\s+--ouro-layer:\s50;/)
 * @claim "It is named by its title" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > opens below its trigger as a dialog named by its title)
 * @claim "a click outside only closes it" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover modal > holds the page while open: its scroll is locked, and a click outside only closes it)
 * @claim "It is named by its title" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > closes on Escape and returns focus to the trigger)
 * @claim "It is named by its title" registry/ouro/components/ouro/popover/popover.test.tsx verify:testExists(registry/ouro/components/ouro/popover/popover.test.tsx::Popover > closes from an outside press, and the trigger toggles it)
 * @claim "It is named by its title" https://base-ui.com/react/components/popover verify:urlOk(https://base-ui.com/react/components/popover)
 */
export function Popover(props: PopoverProps): JSX.Element {
  const {
    title,
    hideTitle,
    description,
    closeLabel = "Close",
    side: sideProp,
    align: alignProp,
    presentation: presentationProp = "popover",
    modal = true,
    glass = false,
    children,
    className,
    trigger,
    open,
    onOpenChange,
    anchor,
    finalFocus: returnFocus,
    // Guard props (hint types), dropped here so they never reach the DOM.
    isOpen,
    onClose,
    placement,
    content,
  } = props as PopoverBaseProps & {
    trigger?: ReactElement;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    anchor?: RefObject<HTMLElement | null>;
    finalFocus?: RefObject<HTMLElement | null>;
  };

  checkOpenMode("Popover", "popover", trigger !== undefined, open, onOpenChange);
  if (open !== undefined && anchor === undefined) {
    devThrow(
      "Popover",
      "open needs anchor, the element it points at",
      process.env.NODE_ENV !== "production" ? controlFix : /* istanbul ignore next @preserve -- production only */ "",
    );
  }

  // A side, alignment or presentation that is not one of Ouro UI's (a type error) warns and renders the default.
  const side = floatingSide(sideProp, "bottom");
  const align = floatingAlign(alignProp);
  const presentation = presentations.includes(presentationProp as PopoverPresentation)
    ? (presentationProp as PopoverPresentation)
    : "popover";

  useAppearanceClassNameCheck(
    "Popover",
    className,
    process.env.NODE_ENV !== "production"
      ? floatingHint('<Popover title="…">', "</Popover>")
      : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "Popover",
    process.env.NODE_ENV !== "production"
      ? () => [
          !title && ["title is required; it names the popover for screen readers", '<Popover title="Share recipe">'],
          ...floatingPlacementWarnings("<Popover", sideProp, "bottom", alignProp, placement),
          presentation !== presentationProp && [
            `presentation="${String(presentationProp)}" is not a presentation; use ${presentations.map((name) => `"${name}"`).join(", ")}`,
            '<Popover presentation="auto">',
          ],
          isOpen !== undefined && ["isOpen is not a prop", controlFix],
          onClose !== undefined && ["onClose is not a prop", controlFix],
          content !== undefined && ["content is not a prop; the body is children", '<Popover title="…" trigger={…}>…</Popover>'],
        ]
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );

  // The Popover owns the open state even with a trigger, so it stays open when a resize
  // across 640px swaps the popover for the sheet.
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = open !== undefined;
  const isOpenNow = controlled ? open : ownOpen;
  const setOpen = controlled ? onOpenChange! : setOwnOpen;

  const { sheet, asSheet, waiting, entering } = useLatchedSheet(useSheetPresentation(presentation), isOpenNow);
  const SheetFrame = sheet?.SheetFrame;
  const hasHeader = !hideTitle || description !== undefined;
  const hasDescriptionRow = !hideTitle && description !== undefined;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const bodyRef = useKeyboardScrollable<HTMLDivElement>(true);

  // In either presentation the trigger stays a Base UI popover trigger in the same place
  // in the tree, so its DOM node (and its focus, and the server-rendered node after
  // hydration) survives a switch. As a sheet, the popover root stays closed and the press
  // opens the sheet through the same state.

  return (
    <PopoverRoot
      open={isOpenNow && !asSheet && !waiting}
      modal={modal}
      onOpenChange={(next, details) => {
        // Left live (modal={false}), the app's own toggle (the anchor) is not outside: its onClick decides.
        const target = details.event?.target as Node | undefined;
        if (!next && details.reason === "outside-press" && target && anchor?.current?.contains(target)) return;
        setOpen(next);
      }}
    >
      {trigger !== undefined && (
        <PopoverTrigger render={trigger} ref={triggerRef} aria-expanded={isOpenNow} aria-busy={waiting || undefined} />
      )}
      <PopoverPortal
        onContextMenu={(event) => {
          // A right-click on what holds the page (Base UI's backdrop) only closes the popover, as a click there does.
          if (!(event.target as Element).hasAttribute("data-base-ui-inert")) return;
          event.preventDefault();
          setOpen(false);
        }}
      >
        <PopoverPositionerUnchecked side={side} align={align} {...(anchor ? { anchor } : {})}>
          <PopoverPopupUnchecked
            ref={popupRef}
            className={cn(
              hasHeader && "grid grid-cols-[minmax(0,1fr)_fit-content(45%)]",
              hasHeader && (hasDescriptionRow ? "grid-rows-[auto_auto_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]"),
              "pt-[calc(var(--ouro-gap-min)+4px)]!",
              glass && popoverGlassClass,
              className,
            )}
            data-ouro-presentation="popover"
            {...(glass ? { "data-ouro-glass": "" } : {})}
            {...(modal ? { "data-ouro-modal": "" } : {})}
            {...(controlled
              ? {
                  initialFocus: () => (lastInput() === "touch" || lastInput() === "pen" ? popupRef.current : true),
                  // Safari does not focus a button on click, so name where focus goes back.
                  // Stryker disable next-line ConditionalExpression,BooleanLiteral,OptionalChaining: with no layer to stand down for, true (Base UI's own return) and the anchor land on the same element, and anchor is always set in this mode
                  finalFocus: () => (otherLayerOpen(anchor?.current) ? false : ((returnFocus ?? anchor)?.current ?? true)),
                }
              : {})}
          >
            {hasHeader ? (
              <div data-slot="popover-header" data-ouro-popover-header="" className="contents">
                {hideTitle ? <PopoverTitle visuallyHidden>{title}</PopoverTitle> : (
                  <div data-slot="popover-title-wrap" className="col-start-1 row-start-1 min-w-0 self-center wrap-anywhere">
                    <PopoverTitle>{title}</PopoverTitle>
                  </div>
                )}
                {description !== undefined && (
                  <div data-slot="popover-description-wrap" className={cn("min-w-0 wrap-anywhere", hasDescriptionRow ? "col-span-full row-start-2" : "col-start-1 row-start-1 self-center")}>
                    <PopoverDescription>{holdLastWords(description)}</PopoverDescription>
                  </div>
                )}
              </div>
            ) : <PopoverTitle visuallyHidden>{title}</PopoverTitle>}
            <div data-slot="popover-body" className={cn("relative box-border flex min-h-0 flex-auto flex-col", hasHeader && "col-span-full")}>
              <div
                data-slot="popover-scroller"
                ref={bodyRef}
                data-ouro-popover-content=""
                data-ouro-control="popover"
                data-ouro-part="content"
                className="peer -m-[4px] box-border min-h-0 flex-auto overflow-y-auto overscroll-contain p-[4px] text-sm leading-5 outline-none focus-visible:isolate"
              >
                {children}
              </div>
              <span
                aria-hidden="true"
                data-slot="popover-focus-ring"
                data-popover-focus-ring=""
                className="pointer-events-none absolute inset-0 hidden rounded-[inherit] outline-ring outline-offset-2 peer-focus-visible:block peer-focus-visible:outline-2 peer-focus-visible:outline-solid"
              />
            </div>
            <PopoverClose
              data-ouro-popover-close=""
              className={hasHeader
                ? "pointer-events-none col-start-2 row-start-1 box-border min-w-0 max-w-full self-center justify-self-end rounded-ouro-md border-0 bg-muted px-2 py-1 text-xs leading-4 font-medium text-foreground whitespace-normal opacity-0 wrap-anywhere focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
                : cn(popoverCloseClass, "box-border max-w-full")}
            >{closeLabel}</PopoverClose>
          </PopoverPopupUnchecked>
        </PopoverPositionerUnchecked>
      </PopoverPortal>
      {asSheet && SheetFrame && (
        <SheetFrame
          title={title}
          hideTitle={hideTitle}
          closeLabel={closeLabel}
          description={description}
          side="bottom"
          open={isOpenNow && !entering}
          onOpenChange={setOpen}
          presentation="sheet"
          finalFocus={trigger !== undefined ? triggerRef : (returnFocus ?? anchor)}
        >
          {children}
        </SheetFrame>
      )}
    </PopoverRoot>
  );
}
