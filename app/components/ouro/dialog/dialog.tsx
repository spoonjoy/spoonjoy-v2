"use client";

import {
  cloneElement,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { holdLastWords } from "~/lib/ouro/hold-last-words";
import { checkOpenMode, type TriggerOrOpen } from "~/lib/ouro/open-mode";
import { useMergedRef } from "~/lib/ouro/refs";
import { serverElement } from "~/lib/ouro/server-element";
import { TouchTarget } from "~/lib/ouro/touch-target";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { lastInput } from "~/lib/ouro/last-input";
import { holdPageAtPress } from "~/lib/ouro/page-scroll-hold";
import { returnFocusTo } from "~/lib/ouro/return-focus";
import { useMountedOpen } from "~/lib/ouro/use-mounted-open";
import { useSheetPresentation } from "~/lib/ouro/use-sheet-presentation";
import type { SheetOpenChangeReason } from "~/components/ouro/sheet/sheet";
import { sheetHint } from "~/components/ouro/sheet/sheet-styles";
import { useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import {
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogPopupUnchecked,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogViewport,
} from "~/components/ouro/dialog/dialog-parts";
import { dialogSizes, dialogSizeWarning, type DialogSize } from "~/components/ouro/dialog/dialog-styles";

export type { DialogSize } from "~/components/ouro/dialog/dialog-parts";

/**
 * How a Dialog presents: `auto` is a centered dialog from 640px up and a bottom sheet below.
 *
 * @claim "How a Dialog presents: `auto` is" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders a centered dialog at 1280px)
 * @claim "How a Dialog presents: `auto` is" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders the bottom sheet at 390px)
 */
export type DialogPresentation = "auto" | "dialog" | "sheet";

/** What changed the dialog's open state, as `onOpenChange`'s second argument: an Escape press, a press outside, the close button, a swipe or something else. */
export type DialogOpenChangeReason = SheetOpenChangeReason;

const presentations: readonly DialogPresentation[] = ["auto", "dialog", "sheet"];

/** Props shared by both ways of opening a Dialog. */
export interface DialogBaseProps {
  /**
   * Names the dialog for screen readers and shows at its top. Always required; hide it with `hideTitle`.
   *
   * @claim "Always required; hide it with `hideTitle`" registry/ouro/components/ouro/dialog/dialog.test-d.ts verify:fileLine(registry/ouro/components/ouro/dialog/dialog.test-d.ts, /\{\strigger:\sReactElement;\schildren:\s"Body"\s\}>\(\)\.not\.toExtend<DialogProps>/)
   */
  title: string;
  /** Hides the title visually. It still names the dialog for screen readers. */
  hideTitle?: boolean | undefined;
  /**
   * The label of the close button, an icon button in the top corner, centered or as a sheet.
   * Screen-reader users on phones (who have no Escape key) can always reach it.
   * @default "Close"
   * @claim "Screen-reader users on phones (who have" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > shows the sheet's close icon button in the top corner in sheet presentation too)
   */
  closeLabel?: string | undefined;
  /**
   * Whether a press outside the dialog, on its backdrop, closes it. `false` keeps it open, for a
   * dialog holding work a stray press would lose; Escape and the close button still close it, and focus
   * still returns to the trigger. It names the same thing as `Sheet`'s `closeOnOutsidePress`.
   * @default true
   * @claim "Whether a press outside the dialog, on" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::closeOnOutsidePress > closes on a press on the backdrop by default, at %ipx)
   * @claim "Whether a press outside the dialog, on" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::closeOnOutsidePress > false keeps it open on a backdrop press, yet Escape closes it and focus returns to the trigger, centered and as a sheet, at %ipx)
   */
  closeOnOutsidePress?: boolean | undefined;
  /** A short line under the title, read out when the dialog opens. */
  description?: ReactNode;
  /**
   * Controls in the header beside the close button, separate from the footer.
   * They remain available when the title is hidden, in both presentations.
   * @claim "They remain available when the title is hidden, in both presentations" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::header actions > shows actions with a hidden title and a separate footer in %s presentation)
   */
  actions?: ReactNode;
  /**
   * `auto` renders a centered dialog from the `sm` breakpoint (640px) up and a
   * bottom sheet you can drag away below it. The server renders the dialog form
   * and corrects it on hydration. A dialog that is closed at load shows nothing until
   * it opens, so nothing shifts; one that is open at load (a route such as `?edit=1`)
   * shows as the centered dialog on a phone until hydration swaps it to the sheet.
   * @default "auto"
   * @claim "`auto` renders a centered dialog from" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders a centered dialog at 1280px)
   * @claim "`auto` renders a centered dialog from" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders the bottom sheet at 390px)
   */
  presentation?: DialogPresentation | (string & { 'Use "auto", "dialog" or "sheet"': never }) | undefined;
  /**
   * The centered dialog's width. By default (`auto`) it fits its content and the screen: at least 32rem, so a form or a short
   * question keeps a comfortable width, and at most 70% of the screen, from 40rem up to 56rem, so a gallery or a table grows
   * on a big screen. Running text (paragraphs, headings, list items, labels, `Text`) counts as at most a readable 65ch, so
   * text alone does not widen the dialog. Beside a table or a gallery that does, stacked text fills the dialog's width; text in
   * a row, and text with a width or side margin of its own, keeps its measure. Bare text in a `div` measures as one long
   * line, so put prose in a `<p>`. `xl` (56rem), `2xl` (72rem) and
   * `full` (the viewport) raise the cap for wide content. `sm` (24rem), `md` (32rem) and `lg` (40rem) pin a fixed width
   * whatever the content. Every size narrows to the viewport less its 1rem margins (or the safe area). @default "auto"
   *
   * @claim "By default (`auto`) it fits" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > fits size %s to its content, from 32rem up to %ipx)
   * @claim "By default (`auto`) it fits" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > follows the screen by default: a wide table makes it %ipx wide on a %ipx screen)
   * @claim "Running text (paragraphs, headings, list" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps running text at a readable 65ch in size %s, so text alone does not widen it)
   * @claim "Running text (paragraphs, headings, list" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > lets the app's own max-width class on a paragraph win over the 65ch measure)
   * @claim "Beside a table or a gallery that" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > fills the dialog's width with running text beside a wide table in size %s)
   * @claim "Beside a table or a gallery that" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps text in a row, and text with its own width or side margin, at its measure beside a wide table)
   * @claim "`xl` (56rem), `2xl` (72rem) and" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > caps size %s at %ipx wide)
   * @claim "`sm` (24rem), `md` (32rem) and" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps size %s at %ipx whatever the content)
   * @claim "Every size narrows to the viewport" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > keeps size %s inside a 390px phone's 16px margins when presentation is dialog)
   */
  size?: DialogSize | (string & { 'Use "auto", "sm", "md", "lg", "xl", "2xl" or "full"': never }) | undefined;
  /**
   * The actions row: a row at the end on wider screens, stacked full width on
   * phones. Put the primary action last, so it sits on the right on wider
   * screens and at the bottom, nearest the thumb, on phones:
   * `footer={<><Button variant="outline" tone="secondary">Cancel</Button><Button>Save</Button></>}`.
   * Mark the primary action `default` (`<Button default onClick={save}>Save</Button>`) and Return
   * presses it from the dialog's fields, as a Mac dialog's default button does.
   * @claim "Mark the primary action `default`" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::footer > presses the footer's default action on Return from a field, in a dialog and in a sheet)
   */
  footer?: ReactNode;
  /** The body. It scrolls when the dialog is taller than the screen. */
  children: ReactNode;
  /**
   * Layout only, applied to the panel: margins (`mt-4`). Use `size` for width.
   * Your classes win over Ouro UI's. Appearance classes warn in development.
   */
  className?: string | undefined;
  /**
   * Called with `true` once the open has finished and with `false` once the close has finished, its exit transition
   * included, centered or as a sheet. Use it to unmount a dialog the app keeps mounted while it leaves: render it with
   * `open={show}` and drop it in `onOpenChangeComplete={(open) => !open && setMounted(false)}`.
   * @claim "Called with `true` once the open" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::onOpenChangeComplete > tells once an open and a close have finished, centered and as a sheet)
   */
  onOpenChangeComplete?: ((open: boolean) => void) | undefined;

  /** Not a prop. Ouro UI uses `open` with `onOpenChange`: `<Dialog open={open} onOpenChange={setOpen}>`. */
  isOpen?: { 'Use <Dialog open={open} onOpenChange={setOpen}>': never };
  /** Not a prop. `onOpenChange(false)` fires on close: `<Dialog open={open} onOpenChange={setOpen}>`. */
  onClose?: { 'Use <Dialog open={open} onOpenChange={setOpen}>': never };
  /** Not a prop. A Dialog is centered, or a bottom sheet on phones. For another edge use `<Sheet side="…">`. */
  position?: { 'Use <Sheet side="right">': never };
  /** Not a prop. A Dialog is centered, or a bottom sheet on phones. For another edge use `<Sheet side="…">`. */
  side?: { 'Use <Sheet side="right">': never };
  /** Not a prop. A Dialog fits its content. For snap points use `<Sheet snapPoints={[0.5, 1]}>`. */
  snapPoints?: { 'Use <Sheet snapPoints={[0.5, 1]}>': never };
}

/** An uncontrolled Dialog: `trigger` opens it. */
export type DialogWithTriggerProps = DialogBaseProps & {
  /** The element that opens the dialog, usually a Button: `trigger={<Button>Edit</Button>}`. */
  trigger: ReactElement;
  /** Not with `trigger`. Remove `trigger` to control the dialog with `open` and `onOpenChange`. */
  open?: TriggerOrOpen;
  /** Not with `trigger`. Remove `trigger` to control the dialog with `open` and `onOpenChange`. */
  onOpenChange?: never;
};

/** A controlled Dialog: you own `open` and update it in `onOpenChange`. */
export type DialogControlledProps = DialogBaseProps & {
  /**
   * Whether the dialog is open. When a touch or pen tap opened it (on your own
   * button, say), the centered dialog focuses itself rather than its first input,
   * so no software keyboard pops up; after a key press it focuses the first control.
   * Keep the Dialog mounted and change `open`: one that mounts already open after a press or a key
   * (`{editing && <Dialog open … />}`) appears and leaves without its transitions, and says so in development.
   * @claim "Keep the Dialog mounted and change" registry/ouro/components/ouro/dialog/dialog.first-mount.touch.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.first-mount.touch.test.tsx::Dialog mounted by the tap that opens it > says once in development that its open and close transitions don't run)
   * @claim "When a touch or pen tap" registry/ouro/components/ouro/dialog/dialog.touch.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.touch.test.tsx::initial focus in a controlled dialog opened from the app's own button > focuses the centered popup, not its first input, after a tap)
   * @claim "When a touch or pen tap" registry/ouro/components/ouro/dialog/dialog.touch.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.touch.test.tsx::initial focus in a controlled dialog opened from the app's own button > focuses the centered popup's first input after a keyboard open)
   */
  open: boolean;
  /**
   * Called with `false` when the user dismisses the dialog, and with why as a second argument:
   * `"close-press"` for the close button, `"escape-key"`, `"outside-press"` or `"swipe"`.
   */
  onOpenChange: (open: boolean, reason?: DialogOpenChangeReason) => void;
  /** Not with `open`. Remove `open` and `onOpenChange` to let a trigger open the dialog. */
  trigger?: never;
};

/** Props for {@link Dialog}: either `trigger`, or `open` with `onOpenChange`. */
export type DialogProps = DialogWithTriggerProps | DialogControlledProps;

/** The props Dialog reads from, and adds to, its trigger element. */
type TriggerProps = {
  ref?: Ref<HTMLElement> | undefined;
  onClick?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
  onPointerDown?: ((event: PointerEvent<HTMLElement>) => void) | undefined;
  onKeyDown?: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
  "aria-haspopup"?: string;
  "aria-expanded"?: boolean;
  "aria-busy"?: boolean | undefined;
};

/**
 * A compact icon button in the top corner: a centered dialog has no swipe to dismiss.
 * The header's end padding keeps the title clear of it, even when the title is hidden.
 * @claim "A compact icon button in the" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > has a visible, compact close button in the top corner, labelled by closeLabel)
 */
const closeClass =
  "absolute top-3 end-3 box-border inline-flex size-ouro-8 items-center justify-center m-0 p-0 border-0 rounded-ouro-lg " +
  "forced-colors:border forced-colors:border-solid " +
  "press bg-transparent text-muted-foreground cursor-pointer [-webkit-tap-highlight-color:transparent] " +
  "not-disabled:pointer-fine:hover:bg-accent not-disabled:pointer-fine:hover:text-accent-foreground " +
  "not-disabled:active:bg-accent not-disabled:active:text-accent-foreground motion-safe:not-disabled:active:scale-(--ouro-press-scale) " +
  "disabled:cursor-not-allowed disabled:opacity-50 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid [&>svg]:size-ouro-4";

/**
 * The close button's icon: a 16px cross in the text color.
 *
 * @claim "The close button's icon: a 16px" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::centered dialog > has a visible, compact close button in the top corner, labelled by closeLabel)
 * @claim "The close button's icon: a 16px" registry/ouro/components/ouro/dialog/dialog.tsx verify:fileLine(registry/ouro/components/ouro/dialog/dialog.tsx, /\[&>svg\]:size-ouro-4/)
 */
function CloseIcon(): JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** The controls a person can focus; a disabled one is left out. */
const FOCUSABLE =
  "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/** The fields a person types into or picks from. A footer's buttons are left out, so first focus is not on one that Return would press. */
const TEXT_ENTRY =
  "input:not(:disabled):not([type='hidden'], [type='button'], [type='submit'], [type='reset'], [type='image'], [type='checkbox'], [type='radio'], [type='range'], [type='color'], [type='file']), select:not(:disabled), textarea:not(:disabled)";

/**
 * The element a dialog gives first focus: the first control in its body that can be seen, else a
 * field in its footer, else its close button, else the popup itself. The body is skipped: while it
 * scrolls it is a tab stop, and Base UI would focus it first.
 */
function firstFocus(popup: HTMLElement): HTMLElement {
  const candidates = [
    ...popup.querySelectorAll<HTMLElement>(`:is([data-ouro-dialog-content], [data-ouro-sheet-content]) :is(${FOCUSABLE}), [data-ouro-footer] :is(${TEXT_ENTRY}), [data-ouro-dialog-close]`),
    popup,
  ];
  return candidates.find((element) => element.getClientRects().length > 0)!;
}

/**
 * A dialog that presents itself for the screen: a centered dialog on wider
 * screens and a bottom sheet you can drag away on phones (below 640px). It
 * handles focus, Escape, outside presses, scroll locking and a close button.
 * Once open, a centered dialog keeps its top edge where it opened while its
 * content grows or shrinks, as a macOS sheet does, and moves up only as far as
 * it must to stay on the screen.
 *
 * Use `trigger` for a dialog a button opens, or `open` with `onOpenChange` to
 * control it. Use `ConfirmDialog` instead to confirm an action, and `Sheet`
 * instead when the panel should slide in from an edge at every width.
 *
 * Use the page itself (`AuthLayout`) instead for a step the person must take, such as
 * signing in or a first run's setup: a person can always put a Dialog away, and what
 * they find behind it must hold the way forward. Ouro check's `dismissable-step` fails
 * a modal dialog over a blank page, or over a signed-out page with no way to sign in.
 *
 * It stacks above the page at `--ouro-layer`, a z-index of 50 by default (from
 * ouro-base.css). If your app has fixed bars above z-50, raise it in a `:root` rule
 * of your own after the Ouro tokens, outside any `@layer`: `:root { --ouro-layer: 60; }`.
 * Don't edit the `--ouro-layer: 50` line shadcn wrote; `shadcn add` resets it.
 * Opened from inside a Sheet, it shows above it.
 * An app that draws its own bar across the window's top sets `--ouro-inset-top` to that bar's height, and a centered dialog, its backdrop and a full-screen Lightbox open below it.
 *
 * Testing accessibility: in WebKit, Base UI's focus guards take `role="button"`
 * without a name so VoiceOver's cursor stays trapped. Exclude them:
 * `new AxeBuilder({ page }).exclude("[data-base-ui-focus-guard]")`.
 *
 * @claim "Ouro check's `dismissable-step` fails" test/check-first-run-in-page.test.ts verify:testExists(test/check-first-run-in-page.test.ts::findFirstRunIssues: dismissable-step > finds a modal dialog that Escape or its close button puts away onto a blank page) verify:testExists(test/check-first-run-in-page.test.ts::findFirstRunIssues: dismissable-step > finds one that puts a signed-out person onto a page with no way to sign in, and passes one with a way in or progress)
 * @group Overlays
 * @see https://ui.ouroboros.bot/docs/dialog
 *
 * @example
 * <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
 *   <RecipeForm />
 * </Dialog>
 * <Dialog
 *   title="Save to cookbook"
 *   open={open}
 *   onOpenChange={setOpen}
 *   footer={<Button onClick={() => setOpen(false)}>Done</Button>}
 * >
 *   <CookbookList />
 * </Dialog>
 * @claim "A dialog that presents itself for" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders a centered dialog at 1280px)
 * @claim "A dialog that presents itself for" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::automatic presentation > renders the bottom sheet at 390px)
 * @claim "Once open, a centered dialog" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog's top edge while its content changes > opens centred, then keeps its top edge where it opened as its content grows)
 * @claim "Once open, a centered dialog" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog's top edge while its content changes > moves up only as far as it must when it grows past the screen's bottom margin)
 * @claim "It stacks above the page at" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog stacking above the app's fixed bars > puts the portal on the --ouro-layer level, as its own stacking context)
 * @claim "Opened from inside a Sheet, it shows above it" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog stacking above the app's fixed bars > shows above a Sheet it is opened from, modal %s)
 * @claim "It stacks above the page at" registry/ouro/theme/ouro-base.css verify:fileLine(registry/ouro/theme/ouro-base.css, /^\s+--ouro-layer:\s50;/)
 * @claim "a centered dialog, its backdrop and a full-screen Lightbox open below it" registry/ouro/components/ouro/dialog/dialog.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.test.tsx::Dialog below an app's own bar > starts the backdrop and the centered viewport below --ouro-inset-top, and centres in the space under it)
 * @claim "a centered dialog, its backdrop and a full-screen Lightbox open below it" registry/ouro/components/ouro/lightbox/lightbox.mosaic.test.tsx verify:testExists(registry/ouro/components/ouro/lightbox/lightbox.mosaic.test.tsx::Lightbox full screen > starts below --ouro-inset-top and fills the rest of the window)
 * @claim "Testing accessibility: in WebKit, Base UI's" test/axe-exclude.test.tsx verify:testExists(test/axe-exclude.test.tsx::matches the open dialog's focus guards, and with them excluded the accessibility gate finds nothing)
 */
export function Dialog(props: DialogProps): JSX.Element {
  const {
    title,
    hideTitle,
    closeLabel = "Close",
    description,
    actions,
    closeOnOutsidePress,
    presentation: presentationProp = "auto",
    size: sizeProp = "auto",
    footer,
    children,
    className,
    onOpenChangeComplete,
    trigger,
    open,
    onOpenChange,
    // Guard props (hint types), dropped here so they never reach the DOM.
    isOpen,
    onClose,
    position,
    side,
    snapPoints,
  } = props as DialogBaseProps & {
    trigger?: ReactElement;
    open?: boolean;
    onOpenChange?: (open: boolean, reason?: DialogOpenChangeReason) => void;
  };

  checkOpenMode("Dialog", "dialog", trigger !== undefined, open, onOpenChange);
  const mountedOpen = useMountedOpen(open);

  // A size or presentation that is not one of Ouro UI's (a type error) warns and renders the default.
  const size = dialogSizes.includes(sizeProp as DialogSize) ? (sizeProp as DialogSize) : "auto";
  const presentation = presentations.includes(presentationProp as DialogPresentation)
    ? (presentationProp as DialogPresentation)
    : "auto";

  useAppearanceClassNameCheck(
    "Dialog",
    className,
    process.env.NODE_ENV !== "production"
      ? sheetHint('<Dialog title="…">', "</Dialog>")
      : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "Dialog",
    process.env.NODE_ENV !== "production"
      ? () => {
          const where = "a Dialog is centered, or a bottom sheet on phones";
          const list = (values: readonly string[]) => values.map((name) => `"${name}"`).join(", ");
          return [
            !title && ["title is required; it names the dialog for screen readers", '<Dialog title="Edit recipe">'],
            mountedOpen && [
              "mounted already open, so its open and close transitions don't run; mount it closed and change open",
              "<Dialog open={open} onOpenChange={setOpen}>",
            ],
            size !== sizeProp && dialogSizeWarning(String(sizeProp), '<Dialog size="md">'),
            presentation !== presentationProp && [
              `presentation="${String(presentationProp)}" is not a presentation; use ${list(presentations)}`,
              '<Dialog presentation="auto">',
            ],
            isOpen !== undefined && ["isOpen is not a prop", "<Dialog open={open} onOpenChange={setOpen}>"],
            onClose !== undefined && ["onClose is not a prop", "<Dialog open={open} onOpenChange={setOpen}>"],
            position !== undefined && [`position is not a prop; ${where}`, '<Sheet side="bottom">'],
            side !== undefined && [`side is not a prop; ${where}`, `<Sheet side="${String(side)}">`],
            snapPoints !== undefined && [
              "snapPoints is not a prop; a Dialog fits its content",
              "<Sheet snapPoints={[0.5, 1]}>",
            ],
          ];
        }
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );

  return (
    <DialogFrame
      title={title}
      hideTitle={hideTitle}
      closeLabel={closeLabel}
      description={description}
      actions={actions}
      closeOnOutsidePress={closeOnOutsidePress}
      presentation={presentation}
      size={size}
      footer={footer}
      className={className}
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      {children}
    </DialogFrame>
  );
}

/** Props for {@link DialogFrame}: a Dialog's props after its checks, with `trigger` and `open` allowed together. */
export interface DialogFrameProps {
  title: string;
  hideTitle?: boolean | undefined;
  closeLabel: string;
  description?: ReactNode;
  /** Controls in the header beside the close button (`Dialog`'s `actions`). */
  actions?: ReactNode;
  /** Whether a press on the backdrop closes the dialog (`Dialog`'s `closeOnOutsidePress`). @default true */
  closeOnOutsidePress?: boolean | undefined;
  presentation: DialogPresentation;
  size: DialogSize;
  footer?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
  /** The opening element. May come with `open`, when a pattern such as `EditSheet` owns the state. */
  trigger?: ReactElement | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean, reason?: DialogOpenChangeReason) => void) | undefined;
  /** Called once an open or a close has finished, its transition included (`Dialog`'s `onOpenChangeComplete`). */
  onOpenChangeComplete?: ((open: boolean) => void) | undefined;
  /** Disables the close button, as `EditSheet` does while a save is pending. */
  closeDisabled?: boolean | undefined;
}

/**
 * The dialog's markup and behavior, without prop checks: `Dialog` renders it after its own
 * checks, and `EditSheet` renders it with a trigger and its own open state, so it can close
 * the dialog when a save succeeds and still return focus to the trigger.
 *
 * @internal Shared with `EditSheet`; apps use `Dialog`.
 */
export function DialogFrame({
  title,
  hideTitle,
  closeLabel,
  description,
  actions,
  closeOnOutsidePress = true,
  presentation,
  size,
  footer,
  children,
  className,
  trigger,
  open,
  onOpenChange,
  onOpenChangeComplete,
  closeDisabled,
}: DialogFrameProps): JSX.Element {
  // The Dialog owns the open state even with a trigger, so the dialog stays open
  // when a resize across 640px swaps the centered dialog for the sheet.
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = open !== undefined;
  const isOpenNow = controlled ? open : ownOpen;
  const setOpen: (open: boolean, reason?: DialogOpenChangeReason) => void = controlled ? onOpenChange! : setOwnOpen;

  // The trigger is rendered once, outside both presentations, so its DOM node (and
  // its focus, and the server-rendered node after hydration) survives a switch
  // between the centered dialog and the sheet.
  const triggerRef = useRef<HTMLElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  // How the trigger last opened the dialog. Base UI's own trigger records this so a
  // tap focuses the popup instead of the first input (which would raise the
  // software keyboard); the cloned trigger records it here instead.
  const [lastPointer, setLastPointer] = useState<string>();
  const [tapOpened, setTapOpened] = useState(false);
  const { sheet, asSheet, waiting, entering } = useLatchedSheet(useSheetPresentation(presentation), isOpenNow);
  // A Server Component's trigger can arrive as a lazy wrapper; resolve it before cloning.
  const triggerElement = serverElement(trigger);
  const triggerProps = (triggerElement?.props ?? {}) as TriggerProps;
  const mergedTriggerRef = useMergedRef(triggerProps.ref, triggerRef);
  const triggerNode =
    trigger !== undefined &&
    cloneElement(triggerElement as ReactElement<TriggerProps>, {
      ref: mergedTriggerRef,
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        triggerProps.onPointerDown?.(event);
        setLastPointer(event.pointerType);
        holdPageAtPress.dialog.onPointerDown(event);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        triggerProps.onKeyDown?.(event);
        holdPageAtPress.dialog.onKeyDown(event);
      },
      onClick: (event: MouseEvent<HTMLElement>) => {
        triggerProps.onClick?.(event);
        if (event.defaultPrevented) return;
        // A click with no pointer behind it (detail 0) came from the keyboard.
        const pointer = event.detail === 0 ? "keyboard" : lastPointer;
        setTapOpened(pointer === "touch" || pointer === "pen");
        setOpen(true);
      },
      "aria-haspopup": "dialog",
      "aria-expanded": isOpenNow,
      // A tap that beat the sheet's code shows busy until the sheet opens.
      "aria-busy": waiting || undefined,
    });
  // Focus returns to the trigger on close, in either presentation, unless a dialog opened since has it. The
  // sheet's frame makes that check for its own popup; the centered popup makes it here.
  const finalFocus = trigger !== undefined ? { finalFocus: triggerRef } : {};
  // Stryker disable next-line ConditionalExpression: a dialog with no trigger differs from Base UI's own return only when focus sits outside it at close, which its modal focus trap prevents.
  const centeredFinalFocus = trigger !== undefined ? { finalFocus: () => returnFocusTo(triggerRef.current) } : {};
  // Focus goes where firstFocus picks, never on a scrolling body. The centered dialog focuses
  // itself after a touch or pen open. A dialog without a trigger decides when it opens, from the
  // last press on the page. (The sheet focuses the same first control.)
  const initialFocus = {
    initialFocus: () => {
      const touch = trigger === undefined ? lastInput() === "touch" || lastInput() === "pen" : tapOpened;
      return touch ? popupRef.current : firstFocus(popupRef.current!);
    },
  };

  // The server and hydration render the dialog form; the client corrects it after.
  const SheetFrame = sheet?.SheetFrame;
  const descriptionNode = description !== undefined && <DialogDescription>{holdLastWords(description)}</DialogDescription>;
  const presented = asSheet && SheetFrame ? (
    <SheetFrame
      title={title}
      hideTitle={hideTitle}
      closeLabel={closeLabel}
      description={description}
      actions={actions}
      side="bottom"
      closeOnOutsidePress={closeOnOutsidePress}
      className={className}
      open={isOpenNow && !entering}
      onOpenChange={setOpen}
      footer={footer}
      presentation="sheet"
      closeDisabled={closeDisabled}
      onOpenChangeComplete={onOpenChangeComplete}
      initialFocus={() => {
        const sheet = [...document.querySelectorAll<HTMLElement>("[data-ouro-presentation='sheet']")].pop()!;
        const touch = trigger === undefined ? lastInput() === "touch" || lastInput() === "pen" : tapOpened;
        return touch ? sheet : firstFocus(sheet);
      }}
      {...finalFocus}
    >
      {children}
    </SheetFrame>
  ) : (
    <DialogRoot
      open={isOpenNow && !waiting}
      onOpenChange={(next, details) => setOpen(next, details.reason)}
      onOpenChangeComplete={onOpenChangeComplete}
      disablePointerDismissal={!closeOnOutsidePress}
    >
      <DialogPortal>
        <DialogBackdrop />
        <DialogViewport>
          <DialogPopupUnchecked
            ref={popupRef}
            className={className}
            size={size}
            {...centeredFinalFocus}
            {...initialFocus}
          >
            {/* Always rendered: with a hidden title it still keeps the body clear of the close button. */}
            <div data-slot="dialog-header" data-ouro-dialog-header="" className={`box-border min-h-13 shrink-0 pt-5 pe-13 pb-2 ps-5 ${actions !== undefined ? "flex items-center gap-3" : "grid gap-1"}`}>
              {actions !== undefined ? (
                <>
                  <div data-slot="dialog-heading" title={title} className="grid min-w-0 flex-1 gap-1">
                    <DialogTitle visuallyHidden={hideTitle} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</DialogTitle>
                    {descriptionNode}
                  </div>
                  <div data-slot="dialog-actions" className="flex min-w-0 flex-wrap items-center justify-end gap-2 *:max-w-full">
                    {actions}
                  </div>
                </>
              ) : (
                <>
                  <DialogTitle visuallyHidden={hideTitle}>{title}</DialogTitle>
                  {descriptionNode}
                </>
              )}
            </div>
            <DialogContent>{children}</DialogContent>
            {footer !== undefined && <DialogFooter>{footer}</DialogFooter>}
            <DialogClose data-ouro-dialog-close="" aria-label={closeLabel} disabled={closeDisabled} className={closeClass}>
              <TouchTarget />
              <CloseIcon />
            </DialogClose>
          </DialogPopupUnchecked>
        </DialogViewport>
      </DialogPortal>
    </DialogRoot>
  );

  return (
    <>
      {triggerNode}
      {presented}
    </>
  );
}
