import { floatingMotionClass } from "~/lib/ouro/floating";

export const popupClass =
  floatingMotionClass +
  " box-border max-w-xs rounded-ouro-md bg-foreground px-2 py-1 has-[kbd]:p-2.5 text-xs leading-4 text-balance text-background [--ouro-floating-duration:var(--ouro-duration-fast)]";

/**
 * A link or control inside the content, which no one can reach: the tooltip closes when the pointer leaves the trigger for it.
 *
 * @claim "A link or control inside the" registry/ouro/components/ouro/tooltip/tooltip.test.tsx verify:testExists(registry/ouro/components/ouro/tooltip/tooltip.test.tsx::Tooltip dev messages > warns when the content holds a link or a control, once it shows)
 */
export const INTERACTIVE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** The dev message for content that holds essential information. Development only. */
export function essential(detail: string): readonly [string, string] {
  return [
    `${detail}; a tooltip never opens on touch, so phone users never see it`,
    'move essential information out of the tooltip, into the page or a <Popover title="…">',
  ];
}
