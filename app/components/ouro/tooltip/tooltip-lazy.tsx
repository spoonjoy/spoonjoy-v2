"use client";

import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactNode, RefObject } from "react";
import { devWarn } from "~/lib/ouro/dev";
import {
  floatingPortalClass,
  floatingPositionMethod,
  type FloatingAlign,
  type FloatingSide,
} from "~/lib/ouro/floating";
import { PortalScope, type PortalContainerProps } from "~/lib/ouro/portal-container";
import { essential, INTERACTIVE, popupClass } from "~/components/ouro/tooltip/tooltip-styles";

/** What {@link TooltipPopup} draws and how it reaches its trigger. */
interface TooltipPopupProps {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLButtonElement | null>;
  portal: PortalContainerProps;
  side: FloatingSide;
  align: FloatingAlign;
  instant: "delay" | "focus" | undefined;
  onEnter: () => void;
  onLeave: () => void;
  /** Called once it has closed and its exit has finished. */
  onClosed: () => void;
  children: ReactNode;
}

/**
 * Base UI's tooltip popup for {@link Tooltip}, loaded once a trigger is hovered or focused.
 *
 * Internal popup that `Tooltip` loads when a trigger arms.
 */
export default function TooltipPopup({ open, onClose, anchor, portal, side, align, instant, onEnter, onLeave, onClosed, children }: TooltipPopupProps) {
  return (
    <BaseTooltip.Root
      open={open}
      // Base UI asks only to close a tooltip it holds no trigger for: on Escape or a press outside it.
      // Escape closes it and goes on to the focused control or pane, as when it is hovered while focus is in an input: the
      // trigger's own Escape is taken by the trigger, so only an Escape from elsewhere reaches this.
      onOpenChange={(_open, details) => {
        details.allowPropagation();
        onClose();
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onClosed();
      }}
    >
      <BaseTooltip.Portal data-slot="tooltip-portal" {...portal} data-ouro="tooltip-portal" className={floatingPortalClass}>
        <PortalScope>
          <BaseTooltip.Positioner
            anchor={anchor}
            positionMethod={floatingPositionMethod}
            side={side}
            align={align}
            sideOffset={({ side: placed }) => {
              const trigger = anchor.current;
              const marked = trigger && trigger.closest("[data-ouro-tooltip-boundary]");
              if (!marked) return 6;
              const boundary = (marked.getAttribute("data-ouro-tooltip-boundary") === "overlay" &&
                marked.closest("[data-ouro=popover],[data-ouro=sheet]")) || marked;
              const box = trigger.getBoundingClientRect();
              const outer = boundary.getBoundingClientRect();
              // Ouro passes physical sides to the positioner; its collision flips stay physical too.
              const inset = box[placed as FloatingSide] - outer[placed as FloatingSide];
              return 6 + Math.max(0, ["top", "left"].includes(placed) ? inset : -inset);
            }}
            collisionPadding={8}
            data-ouro="tooltip-positioner"
          >
            <BaseTooltip.Popup
              data-slot="tooltip-content"
              // Links and controls in the content show up only once it renders.
              {...(process.env.NODE_ENV !== "production"
                ? {
                    ref: (element: HTMLElement | null) => {
                      if (element?.querySelector(INTERACTIVE)) {
                        const [problem, fix] = essential("content holds a link or control, which no one can reach");
                        devWarn("Tooltip", problem, fix, anchor);
                      }
                    },
                  }
                : /* istanbul ignore next @preserve -- production only */ {})}
              data-ouro="tooltip"
              // An instant one has no entrance, as Base UI does, and no exit, so the next one never draws over it as it fades.
              // Inline, so the docs stylesheet carries no rule for it; the shorthand, as Base UI sets while it mounts.
              data-instant={instant}
              {...(instant ? { style: { transition: "none" } } : {})}
              // The pointer may cross from the trigger onto the tooltip and stay.
              onPointerEnter={onEnter}
              onPointerLeave={onLeave}
              className={popupClass}
            >
              {children}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </PortalScope>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
