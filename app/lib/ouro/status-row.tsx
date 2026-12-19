"use client";

import type { ComponentType, JSX, ReactNode, SVGProps } from "react";
import { cn } from "~/lib/ouro/cn";
import type { ToneName } from "~/lib/ouro/tones";

/** A tone's text color on its own tint, the tone mixed toward the foreground as `variant="soft"` mixes it. Secondary keeps the surface's own text color. */
const accents: Partial<Record<ToneName, string>> = {
  primary: "text-[color-mix(in_oklab,var(--primary)_80%,var(--foreground))]",
  destructive: "text-[color-mix(in_oklab,var(--destructive)_80%,var(--foreground))]",
  success: "text-[color-mix(in_oklab,var(--success)_80%,var(--foreground))]",
  warning: "text-[color-mix(in_oklab,var(--warning)_80%,var(--foreground))]",
};

/**
 * The row Alert and UpdateSurface's prominent band share: a marker, a title, an optional quiet
 * detail and trailing actions, on one line where they fit and stacked where they don't. The marker is `icon`, or a
 * small tone dot when `icon` is undefined, or nothing when it is `null`. Render it inside the surface's own flex row, before any dismiss button.
 * @internal
 *
 * @example
 * <div className="flex items-start gap-3 p-4"><StatusRow slot="alert" tone="success" title="Saved" /></div>
 */
export function StatusRow({
  slot,
  tone,
  icon: Icon,
  title,
  description,
  action,
}: {
  /** The surface's name, the prefix of its parts' `data-slot`: `alert` gives `alert-title`. */
  slot: string;
  tone: ToneName;
  icon?: ComponentType<SVGProps<SVGSVGElement>> | null | undefined;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}): JSX.Element {
  const accent = accents[tone];
  // A band (title, description and an action) sets its text on one line when it fits, and keeps its action level with it.
  const band = description !== undefined && action !== undefined;
  const text = "text-base/6 sm:pointer-fine:text-sm/5";
  const marker = cn("mt-0.5 size-ouro-5 shrink-0", band && "sm:mt-0", accent);
  return (
    <>
      {Icon === undefined ? (
        // The dot sits centred in an icon's box, so its title shares an icon's left edge and line.
        <span aria-hidden="true" data-slot={`${slot}-icon`} className={cn("flex items-center justify-center", marker)}>
          <span data-slot={`${slot}-dot`} data-ouro-dot="" className="size-ouro-1_5 rounded-full bg-current forced-colors:bg-[CanvasText]" />
        </span>
      ) : (
        Icon && <Icon aria-hidden="true" data-slot={`${slot}-icon`} className={marker} />
      )}
      {/* A long word (an address in an error) wraps anywhere, so it stays inside the surface, however narrow. */}
      {/* With no description, the title and the action share a line where they fit: the title keeps its whole line
          before the action wraps under it. The action overhangs its line as the dismiss button does, so the line stays the
          title's, level with the marker and the dismiss button; the body's foot and the row gap give the overhang back, so a
          wrapped action sits 12px under the title and 16px over the surface's edge. The action shrinks to the row,
          so a row of buttons in it wraps or scrolls inside the surface. */}
      <div data-slot={`${slot}-body`} className={cn("flex min-w-0 flex-1 [overflow-wrap:anywhere]", action === undefined ? "flex-col gap-1" : description === undefined ? "flex-row flex-wrap items-center gap-x-3 gap-y-[18px] pb-1.5" : "flex-row flex-wrap items-center gap-x-4 gap-y-3")}>
        <div data-slot={`${slot}-text`} className={band ? "flex min-w-0 flex-[1_1_14rem] flex-wrap items-baseline gap-x-1.5 gap-y-1" : "contents"}>
          <div data-slot={`${slot}-title`} data-ouro-text="" className={cn("max-w-full font-medium", text, accent)}>
            {title}
          </div>
          {description !== undefined && (
            <div data-slot={`${slot}-description`} data-ouro-text="" className={cn(text, band && "min-w-0 text-[color-mix(in_oklab,var(--muted-foreground)_80%,var(--foreground))]")}>
              {description}
            </div>
          )}
        </div>
        {action !== undefined && (
          <div data-slot={`${slot}-action`} className={cn("flex flex-wrap gap-2", description === undefined ? "-my-1.5 min-w-0" : "max-w-full shrink-0")}>
            {action}
          </div>
        )}
      </div>
    </>
  );
}
