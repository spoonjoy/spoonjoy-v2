# Popover

Generated from the source beside it and installed with it, so the two match.

A small panel beside its trigger, for a short form or a few choices: a share link, filters, a quick edit. It is named by its title, closes on Escape and outside presses, returns focus to the trigger, and flips to the other side when there is no room. While it is open it holds the page, as a menu does: a click outside only closes it, and never also presses what is under it (`modal={false}` lets the click through). With `presentation="auto"` it is a bottom sheet on phones (below 640px).

```tsx
import { Popover } from "@/components/ouro/popover/popover";

<Popover title="Share recipe" trigger={<Button>Share</Button>}>
  <TextField label="Link" defaultValue={url} readOnly />
</Popover>
<Popover title="Filters" presentation="auto" open={open} onOpenChange={setOpen} anchor={filtersRef}>
  <FilterForm />
</Popover>
```

- Use `Tooltip` instead for a short label on hover or focus, `HoverCard` for a preview of a link, and `Dialog` when the task needs the user's full attention.

Use `trigger` for a popover a button opens, or `open` with `onOpenChange` and `anchor` to control it. To give the trigger a tooltip too, put the Tooltip inside `trigger`: `trigger={<Tooltip content="Share recipe"><Button aria-label="Share">…</Button></Tooltip>}`.

Props (* is required):
- align: "start" | "center" | "end" = "center". How the popover lines up with the trigger along that side.
- children*: ReactNode. The body. It scrolls when the popover is taller than the space beside the trigger. Its focus ring is drawn over the content, so a header that sticks to the top never hides an edge of it.
- className: string. Layout only, applied to the popover panel: width (18rem, `w-ouro-72`, by default) and margins. Your classes win over Ouro UI's, except the popover keeps a top inset for its focus ring. The sheet keeps its full width. Appearance classes warn in development.
- closeLabel: string = "Close". The label of the close button, the last control in the popover. It is hidden until it has keyboard focus, so screen-reader users on phones (who have no Escape key) can always close the popover.
- description: ReactNode. A short line under the title, read out when the popover opens.
- glass: boolean = false. Draws the popover as glass: the theme's glass tint over what is behind it, blurred, with the glass rim as its edge, for a popover that floats over rich content such as a picture or a calendar. It turns solid, with a defined edge, under reduced transparency or more contrast. The bottom sheet keeps its solid fill.
- hideTitle: boolean. Hides the title visually. It still names the popover for screen readers.
- modal: boolean = true. Whether the open popover holds the page: it locks the page's scroll, and a click outside only closes it, as a right-click there does. `modal={false}` leaves the page scrolling and its controls live, so a click outside closes the popover and reaches what is under it too. The sheet always holds the page.
- presentation: "popover" | "auto" | "sheet" = "popover". `popover` stays beside the trigger at every width. `auto` is a popover from the `sm` breakpoint (640px) up and a bottom sheet below it, for a popover with controls that would be fiddly on a phone. `sheet` is always a bottom sheet. The server renders the popover form and corrects it on hydration.
- side: "top" | "bottom" | "left" | "right" = "bottom". The side of the trigger the popover sits on; it flips when there is no room.
- title*: string. Names the popover for screen readers and shows at its top. Always required; hide it with `hideTitle`.

And the props of exactly one of these; mixing them is a type error.

Controlled. A controlled Popover: you own `open`, update it in `onOpenChange`, and say what it points at with `anchor`.
- anchor*: RefObject<HTMLElement | null>. The element the popover points at, usually the button that toggles it: `anchor={buttonRef}`. While the popover holds the page, a press on it only closes the popover, as any press outside does. With `modal={false}` a press on it never counts as an outside press, so its own `onClick` can toggle `open`.
- finalFocus: RefObject<HTMLElement | null>. Where focus goes when the popover closes, when that is not the anchor: `finalFocus={gridRef}`. Use it when the element the popover pointed at is gone by then, such as a deleted row. The ref is read as the popover closes, so it can name an element drawn after `open` became false.
- onOpenChange*: (open: boolean) => void. Called with `false` when the user dismisses the popover (Escape, outside press, the close button).
- open*: boolean. Whether the popover is open. After a touch or pen tap the popover focuses itself rather than its first input, so no software keyboard pops up; after a key press it focuses the first control.

With trigger. An uncontrolled Popover: `trigger` opens and closes it, and it sits beside the trigger.
- trigger*: ReactElement. The element that opens and closes the popover, usually a Button: `trigger={<Button>Share</Button>}`.

For a layout these props can't express, see the parts in `popover-parts.tsx`.
