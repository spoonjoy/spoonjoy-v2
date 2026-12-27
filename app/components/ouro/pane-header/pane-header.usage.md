# PaneHeader

Generated from the source beside it and installed with it, so the two match.

The one header at the top of a pane (a chat, a folder's list, a calendar, a feed, a side pane): a title, the pane's own controls and its actions on one row, with the actions pinned to the end.

```tsx
import { PaneHeader } from "@/components/ouro/pane-header/pane-header";

<PaneHeader title={<Heading level={2}>Calendar</Heading>} controls={<Button variant="plain">Today</Button>} actions={<Button>New event</Button>} />
```

- Use `PageHeader` instead for the top of a whole page, `ChatHeader` for an open chat's people, and `Toolbar` for a row of controls with no title.

Props (* is required):
- actions: ReactNode. What a person does here, such as a call or a menu button, pinned to the end.
- children: ReactNode. More in the row, after the controls and before the actions.
- className: string. Layout only: margins, padding, width (`px-4 py-2`). Appearance classes warn in development.
- controls: ReactNode. The pane's own controls, such as a filter or a view switch, after the title.
- floating: boolean. Float the title (with the controls) and the actions as glass pills inset from the edge, the title's at the start and the actions' at the end, as a chat's header does. Off, the row is flat.
- flush: boolean. Sit flush on the pane's surface as one row 52px tall, with neither pills nor an edge, so the header reads as part of the pane until its content scrolls under it. Pass `floating` or `flush`, not both.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- scrolled: boolean. With `flush`: the pane's content has scrolled under the header, so the row turns to glass with a hairline under it, or to a solid surface when the person asks for less transparency or more contrast. Inside a `ScrollArea`'s `header` it follows that area's scroll by itself; pass it only to say otherwise, or for a scroller of your own, with its state such as `scrollTop > 0`.
- title: ReactNode. What the pane is: its name, at the start.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
