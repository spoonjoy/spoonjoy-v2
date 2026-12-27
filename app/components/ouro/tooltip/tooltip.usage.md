# Tooltip

Generated from the source beside it and installed with it, so the two match.

A short label that appears beside its trigger on hover and keyboard focus, for an icon button's purpose or a control's shortcut. It never opens on touch, and screen readers don't read it, so it only repeats or adds to what the page already says. Inside `OuroProvider`, tooltips share one delay: once one shows, its neighbours open instantly. One shows at a time: a tooltip that opens closes any other at once, with no exit, one still fading out too. A press on the trigger closes it, and it stays closed while the trigger's menu or popover is open.

```tsx
import { Tooltip } from "@/components/ouro/tooltip/tooltip";

<Tooltip content="Add to cookbook">
  <Button aria-label="Save" variant="plain"><BookmarkIcon /></Button>
</Tooltip>
<Popover
  title="Share recipe"
  trigger={<Tooltip content="Share recipe"><Button aria-label="Share"><ShareIcon /></Button></Tooltip>}
>
  <TextField label="Link" defaultValue={url} readOnly />
</Popover>
```

- Use `Popover` instead for anything the user needs or can act on (it opens on tap and holds controls), `HoverCard` for a preview of a link, and plain text on the page for essential information.

It stacks above the page at `--ouro-layer`, a z-index of 50 by default (from ouro-base.css), like Dialog and Sheet. Opened from inside a Dialog or a Sheet, it shows above it.

Props (* is required):
- align: "start" | "center" | "end" = "center". How the tooltip lines up with the trigger along that side.
- children*: ReactElement. The trigger: one element that can take focus, usually a Button. It needs a name of its own; give an icon-only button `aria-label`.
- content*: ReactNode. A short label for the trigger, a few words: "Add to cookbook". It shows on hover and keyboard focus, never on touch, and screen readers don't read it, so it must never hold anything the user needs.
- side: "top" | "bottom" | "left" | "right" = "top". The side of the trigger the tooltip sits on; it flips when there is no room.
