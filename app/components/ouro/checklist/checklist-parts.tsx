"use client";

import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { createContext, useContext, useEffect, useId, useState, type JSX, type ReactNode, type Ref } from "react";
import { boxClass, indicatorClass, tickClass } from "~/components/ouro/checkbox/checkbox-styles";
import {
  actionClass,
  descriptionClass,
  groupDescriptionClass,
  groupLabelClass,
  headerClass,
  hitClass,
  hitOutlineClass,
  hitPlainClass,
  hitPlainStyle,
  labelClass,
  mediaClass,
  noteClass,
  noteFadeClass,
  outOfOrderBoxClass,
  outlineCardClass,
  outlineRowInnerClass,
  rootClass,
  roundBoxClass,
  rowClass,
  rowInnerClass,
  rowsClass,
  strikeClass,
  textClass,
  textOutlineClass,
  textPlainClass,
  valueClass,
} from "~/components/ouro/checklist/checklist-styles";
import { useAppearanceClassNameCheck } from "~/lib/ouro/class-name-check";
// Parts can be installed and rendered without the Checklist component.
import "~/lib/ouro/last-input";
import { cn } from "~/lib/ouro/cn";
import { controlRef } from "~/lib/ouro/control-ref";
import { devThrow } from "~/lib/ouro/dev";
import { holdLastWords } from "~/lib/ouro/hold-last-words";

/** How a checklist's rows look: `ChecklistRoot`'s `variant`, or null outside a root. */
const ChecklistContext = createContext<ChecklistVariant | null>(null);

/** How a checklist's rows look. */
export type ChecklistVariant = "plain" | "outline";

/** Marks the hidden input that Base UI submits a box with. */
const markInput = controlRef("checklist", "hidden-input");

/** The className hint for the parts: their look comes from the theme. */
const ownLook = (part: string) => `<${part}>, styled through your theme's tokens; className takes layout only`;

/** Props for {@link ChecklistRoot}. */
export interface ChecklistRootProps {
  /** What the list is, shown above the rows and read as the group's name. Required: a group needs a name. */
  label: string;
  /** Hides the label visually; screen readers still read it as the group's name. */
  hideLabel?: boolean | undefined;
  /** Supporting text under the label, read after it through `aria-describedby`. */
  description?: ReactNode | undefined;
  /** Controls at the end of the header, such as a "Clear checked" button. */
  actions?: ReactNode | undefined;
  /** How the rows look: `plain` rows, or `outline` cards with a round tick at their end. @default "plain" */
  variant?: ChecklistVariant | undefined;
  /** The rows: `ChecklistItem`s. */
  children?: ReactNode;
  /** Layout only: margins, width, grid placement (`mt-4`). */
  className?: string | undefined;
  /** The group element, a `<div role="group">`. */
  ref?: Ref<HTMLDivElement> | undefined;
}

/**
 * Part: the group a checklist built from parts renders its rows in, named by `label`. Use the
 * `Checklist` component instead unless its `items` cannot express your rows; a row removed from
 * a ChecklistRoot goes at once, while `Checklist` lets it leave.
 *
 * @example
 * <ChecklistRoot label="Steps">
 *   <ChecklistItem label="Preheat the oven" checked={done.oven} onCheckedChange={(checked) => mark("oven", checked)} />
 * </ChecklistRoot>
 */
export function ChecklistRoot(props: ChecklistRootProps): JSX.Element {
  useAppearanceClassNameCheck("ChecklistRoot", props.className, process.env.NODE_ENV !== "production" ? ownLook("ChecklistRoot") : /* istanbul ignore next @preserve -- production only */ "");
  return <ChecklistRootUnchecked {...props} />;
}

/**
 * The root without its own className check, for `Checklist`, which checks its own. `reserve`
 * keeps the header's height for actions that come and go.
 *
 * @internal
 */
export function ChecklistRootUnchecked({ label, hideLabel, description, actions, variant = "plain", children, className, ref, reserve }: ChecklistRootProps & { reserve?: boolean | undefined }): JSX.Element {
  const id = useId();
  const labelNode = (
    <div
      data-slot="checklist-heading"
      id={`${id}-label`}
      data-ouro-checklist-label=""
      className={hideLabel ? "sr-only" : groupLabelClass}
    >
      {label}
    </div>
  );
  const header = !hideLabel || description !== undefined || actions || reserve;
  return (
    <ChecklistContext.Provider value={variant}>
      <div
        data-slot="checklist"
        ref={ref}
        role="group"
        // Focus falls back here when the focused row leaves and none is left.
        tabIndex={-1}
        data-ouro="checklist"
        aria-labelledby={`${id}-label`}
        aria-describedby={description !== undefined ? `${id}-description` : undefined}
        className={cn(rootClass, className)}
        // A key checks a row at once; only a pointer animates the tick and the strike.
        onKeyDownCapture={(event) => quietForKeys(event.currentTarget, true)}
        onPointerDownCapture={(event) => quietForKeys(event.currentTarget, false)}
      >
        {header ? (
          <div data-slot="checklist-header" className={headerClass}>
            <div data-slot="checklist-header-text" className="grid min-w-0 gap-0.5">
              {labelNode}
              {description !== undefined && (
                <div data-slot="checklist-group-description" id={`${id}-description`} className={groupDescriptionClass}>
                  {holdLastWords(description)}
                </div>
              )}
            </div>
            {actions}
          </div>
        ) : (
          labelNode
        )}
        <div data-slot="checklist-rows" data-ouro-checklist-rows="" className={rowsClass}>
          {children}
        </div>
      </div>
    </ChecklistContext.Provider>
  );
}

/** Props for {@link ChecklistItem}. */
export interface ChecklistItemProps {
  /** What to tick off, read as the row's checkbox name. */
  label: string;
  /** Supporting text under the label: a note, a substitution. */
  description?: ReactNode | undefined;
  /** Trailing text at the end of the row, such as an amount (`1 cup`) or a time. */
  value?: ReactNode | undefined;
  /** Whether the row is checked. */
  checked: boolean;
  /** Called with the new state when the row is checked or unchecked. */
  onCheckedChange: (checked: boolean) => void;
  /** Disables the row's box and fades it. */
  disabled?: boolean | undefined;
  /** An icon at the start of the row, in a soft tile; screen readers skip it, since the label names the row. */
  media?: ReactNode | undefined;
  /** A control of the row's own beside it (a button, a menu), its own tab stop outside the row's label. */
  action?: ReactNode | undefined;
}

/**
 * Part: one row of a `ChecklistRoot`. The whole row but its `action` toggles it: a label holding
 * the box, the text and the value, with the action beside it. Use the `Checklist` component
 * instead unless its `items` cannot express your rows.
 *
 * @example
 * <ChecklistItem label="rolled oats" value="1 cup" checked={oats} onCheckedChange={setOats} />
 */
export function ChecklistItem(props: ChecklistItemProps): JSX.Element {
  return <ChecklistRow {...props} />;
}

/**
 * A row with its phase, for `Checklist`, which lets rows enter and leave; `ChecklistItem` stays
 * put.
 *
 * @internal
 */
export function ChecklistRow({
  label,
  description,
  value,
  checked,
  onCheckedChange,
  disabled,
  media,
  action,
  phase = "present",
  rowRef,
  outOfOrder,
}: ChecklistItemProps & {
  phase?: "entering" | "present" | "leaving" | undefined;
  rowRef?: Ref<HTMLDivElement> | undefined;
  /** The note a checked row shows while a step before it is still unticked: `Checklist`'s `ordered`. */
  outOfOrder?: string | undefined;
}): JSX.Element {
  const variant = useContext(ChecklistContext);
  if (!variant) {
    devThrow(
      "ChecklistItem",
      "must be rendered inside <ChecklistRoot>",
      process.env.NODE_ENV !== "production"
        ? '<ChecklistRoot label="…"><ChecklistItem label="…" checked={…} onCheckedChange={…} /></ChecklistRoot>'
        : /* istanbul ignore next @preserve -- production only */ "",
    );
  }
  const id = useId();
  const leaving = phase === "leaving";
  const outline = variant === "outline";
  const held = checked && outOfOrder !== undefined;
  // A note there at mount is drawn at once; the fade is for a note that comes after.
  const [mounted, setMounted] = useState(false);
  useEffect(
    () => {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMounted(true);
    },
    // Stryker disable next-line ArrayDeclaration: an effect that only sets a flag to true runs the same whatever its list holds.
    [],
  );
  const describedBy = [held && `${id}-note`, description !== undefined && `${id}-description`, value !== undefined && `${id}-value`].filter(Boolean).join(" ") || undefined;
  const box = (
    <BaseCheckbox.Root
      data-slot="checklist-box"
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      disabled={disabled}
      inputRef={markInput}
      data-ouro-control="checklist"
      data-ouro-part="box"
      data-out-of-order={held ? "" : undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={describedBy}
      className={cn(boxClass, outOfOrderBoxClass, outline && roundBoxClass)}
    >
      <BaseCheckbox.Indicator data-slot="checklist-indicator" keepMounted className={indicatorClass}>
        <svg data-slot="checklist-tick-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-full">
          <path data-slot="checklist-tick" d="M3.5 8.5 6.5 11.5 12.5 4.5" pathLength={1} data-ouro-part="tick" className={tickClass} />
        </svg>
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  const content = (
    <>
      <label
        data-slot="checklist-hit"
        className={cn(hitClass, outline ? hitOutlineClass : hitPlainClass)}
        style={outline ? undefined : hitPlainStyle}
      >
        {!outline && box}
        {media !== undefined && (
          <span data-slot="checklist-media" aria-hidden="true" data-ouro-checklist-media="" className={mediaClass}>
            {media}
          </span>
        )}
        <span data-slot="checklist-text" className={cn(textClass, outline ? textOutlineClass : textPlainClass)}>
          <span data-slot="checklist-label" id={`${id}-label`} data-ouro-part="label" className={labelClass}>
            {label}
            <span data-slot="checklist-strike" aria-hidden="true" data-ouro-part="strike" className={strikeClass} />
          </span>
          {held && (
            <span
              data-slot="checklist-note"
              id={`${id}-note`}
              data-ouro-part="note"
              className={cn(noteClass, mounted && noteFadeClass)}
            >
              {outOfOrder}
            </span>
          )}
          {description !== undefined && (
            <span data-slot="checklist-description" id={`${id}-description`} data-ouro-checklist-description="" className={descriptionClass}>
              {holdLastWords(description)}
            </span>
          )}
        </span>
        {value !== undefined && (
          <span data-slot="checklist-value" id={`${id}-value`} data-ouro-part="value" className={valueClass}>
            {value}
          </span>
        )}
        {outline && box}
      </label>
      {action !== undefined && <div data-slot="checklist-action" className={actionClass}>{action}</div>}
    </>
  );
  return (
    <div
      ref={rowRef}
      data-slot="checklist-row"
      data-ouro-part="row"
      data-checked={checked && !held ? "" : undefined}
      data-unchecked={checked ? undefined : ""}
      data-out-of-order={held ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      data-starting-style={phase === "entering" ? "" : undefined}
      data-ending-style={leaving ? "" : undefined}
      inert={leaving || undefined}
      aria-hidden={leaving || undefined}
      className={rowClass}
    >
      <div
        data-slot="checklist-row-inner"
        className={outline ? outlineRowInnerClass : rowInnerClass}
      >
        {outline ? <div data-slot="checklist-card" className={outlineCardClass}>{content}</div> : content}
      </div>
    </div>
  );
}

/** Under a key, the parts inside change at once: their transitions read these durations, which a key makes instant. A pointer brings the motion back. */
function quietForKeys(element: HTMLElement, keys: boolean): void {
  element.toggleAttribute("data-ouro-keyboard", keys);
  for (const name of ["--ouro-duration-fast", "--ouro-duration-draw"]) {
    if (keys) element.style.setProperty(name, "0s");
    else element.style.removeProperty(name);
  }
}
