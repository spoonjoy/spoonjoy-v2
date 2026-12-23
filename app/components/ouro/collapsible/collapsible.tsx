"use client";

import { useId, useState, type JSX, type ReactNode, type Ref } from "react";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
import { cn } from "~/lib/ouro/cn";
import { CssPanel } from "~/lib/ouro/css-panel";
import { useDevWarnings } from "~/lib/ouro/use-dev-messages";
import { compactTriggerClass, iconClass, ownLook, rootClass, triggerClass } from "~/components/ouro/collapsible/collapsible-styles";

/** Props for {@link Collapsible}. */
export interface CollapsibleProps {
  /** The title, in view whether open or closed. It is the button that opens and closes the content. */
  title: ReactNode;
  /** What shows while it is open. */
  children: ReactNode;
  /** Whether it is open, when you control it. Pair it with `onOpenChange`. */
  open?: boolean | undefined;
  /** Opens it first, when the component keeps its own state. */
  defaultOpen?: boolean | undefined;
  /** Called with the new state when the person opens or closes it. */
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Keeps it from opening or closing. */
  disabled?: boolean | undefined;
  /**
   * Stretches the title button across the row, so a title that fills it (`flex-1`) keeps a trailing time or count at the same edge in every row, and the chevron at the end. Off: the button is as wide as its title.
   * @claim "Stretches the title button across the row" registry/ouro/components/ouro/collapsible/collapsible.test.tsx verify:testExists(registry/ouro/components/ouro/collapsible/collapsible.test.tsx::Collapsible > stretches the title button across the row with fill, so every row's trailing edge lines up)
   */
  fill?: boolean | undefined;
  /** A quiet row for a title that wraps over several lines: smaller muted text, a button that fits its title, and an opened panel flush with its content. Off: the full-size button. */
  compact?: boolean | undefined;
  /** Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development. */
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;

  /** Not a prop. The button is drawn for you from `title`: `<Collapsible title="Nutrition facts">`. */
  trigger?: { 'Use <Collapsible title="Nutrition facts">': never };
  /** Not a prop. Ouro UI uses `title`: `<Collapsible title="Nutrition facts">`. */
  label?: { 'Use <Collapsible title="Nutrition facts">': never };
  /** Not a prop. Ouro UI uses `onOpenChange`: `<Collapsible onOpenChange={(open) => …}>`. */
  onChange?: { 'Use <Collapsible onOpenChange={(open) => ...}>': never };
  /** Not a prop. Ouro UI uses `open`: `<Collapsible open>`. */
  isOpen?: { 'Use <Collapsible open>': never };
}

/**
 * One section that opens and closes under its title, such as nutrition facts under a
 * recipe. The content grows to its measured height with CSS, the closed content is in the
 * server HTML and found by the page search of browsers that support `hidden="until-found"`,
 * and the title is a 44px row on touch screens.
 *
 * Use `Accordion` instead for a stack of such sections. Use `ShowMore` instead to cut a long
 * list or text short behind a "Show more" button. Use `Dialog` or `Sheet` instead when the
 * content is a task of its own.
 *
 * @group Lists
 * @see https://ui.ouroboros.bot/docs/collapsible
 *
 * @example
 * <Collapsible title="Nutrition facts">
 *   <NutritionTable />
 * </Collapsible>
 * @claim "The content grows to its measured" registry/ouro/components/ouro/collapsible/collapsible.test.tsx verify:testExists(registry/ouro/components/ouro/collapsible/collapsible.test.tsx::Collapsible > links the title and panel in server HTML and hydrates without a mismatch)
 * @claim "The content grows to its measured" registry/ouro/components/ouro/collapsible/collapsible.test.tsx verify:testExists(registry/ouro/components/ouro/collapsible/collapsible.test.tsx::Collapsible > lets the browser's page search find and open it, and hides it plainly where until-found is unsupported)
 * @claim "The content grows to its measured" registry/ouro/components/ouro/collapsible/collapsible.test.tsx verify:testExists(registry/ouro/components/ouro/collapsible/collapsible.test.tsx::Collapsible > gives the title a 44px row on a coarse pointer, or 36px otherwise)
 */
export function Collapsible(props: CollapsibleProps): JSX.Element {
  const {
    title,
    children,
    open,
    defaultOpen,
    onOpenChange,
    disabled,
    fill,
    compact,
    className,
    ref,
    // Guard props (hint types), dropped here so they never reach the DOM.
    trigger,
    label,
    onChange,
    isOpen,
  } = props;
  useAppearanceClassNameCheck(
    "Collapsible",
    className,
    process.env.NODE_ENV !== "production" ? ownLook("Collapsible") : /* istanbul ignore next @preserve -- production only */ "",
  );
  useDevWarnings(
    "Collapsible",
    process.env.NODE_ENV !== "production"
      ? () => {
          const named = typeof label === "string" ? (label as string) : "Nutrition facts";
          return [
            trigger !== undefined && ["trigger is not a prop", `<Collapsible title="${named}">`],
            label !== undefined && ["label is not a prop", `<Collapsible title="${named}">`],
            onChange !== undefined && ["onChange is not a prop", "<Collapsible onOpenChange={(open) => …}>"],
            isOpen !== undefined && ["isOpen is not a prop", "<Collapsible open>"],
          ];
        }
      : /* istanbul ignore next @preserve -- production only */ undefined,
  );
  const panelId = useId();
  const [own, setOwn] = useState(defaultOpen === true);
  const expanded = open ?? own;
  const change = (next: boolean) => {
    // Stryker disable next-line ConditionalExpression: a controlled component ignores its own state, so setting it too changes nothing visible.
    if (open === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  return (
    <div data-slot="collapsible" ref={ref} data-ouro="collapsible" className={cn(rootClass, className)}>
      <CssPanel
        id={panelId}
        open={expanded}
        onFound={() => change(true)}
        contentClassName={compact ? "p-0" : "pt-1 pb-2"}
        data-ouro-collapsible-panel=""
        before={(shown) => (
      <button
        key={2}
        type="button"
        data-slot="collapsible-trigger"
        disabled={disabled}
        aria-expanded={expanded}
        aria-controls={shown ? panelId : undefined}
        // Stryker disable next-line StringLiteral: any value of a presence attribute styles the same.
        data-disabled={disabled ? "" : undefined}
        // Stryker disable next-line StringLiteral: any value of a presence attribute styles the same.
        data-panel-open={expanded ? "" : undefined}
        data-ouro-control="collapsible"
        data-ouro-part="trigger"
        className={cn(compact ? compactTriggerClass : triggerClass, fill && "w-full")}
        onClick={() => change(!expanded)}
      >
        {title}
        <svg
          data-slot="collapsible-icon"
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={iconClass}
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
        )}
      >
        {children}
      </CssPanel>
    </div>
  );
}
