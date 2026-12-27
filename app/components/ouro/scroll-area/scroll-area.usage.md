# ScrollArea

Generated from the source beside it and installed with it, so the two match.

A scrolling region with a thin scrollbar in the theme's color, inside a height you set. It keeps the browser's own scrolling, so touch, the mouse wheel, the keyboard and momentum come with it. Where that scrollbar shows nothing at rest (an overlay scrollbar, as on macOS and phones), the area draws Ouro's scroll thumb beside the content while it overflows. Content that goes on past an edge is cut off there.

```tsx
import { ScrollArea } from "@/components/ouro/scroll-area/scroll-area";

<ScrollArea className="h-72" label="Method">
  {steps.map((step) => <Text key={step.id}>{step.text}</Text>)}
</ScrollArea>
<ScrollArea orientation="horizontal" label="Tags">
  <Row gap="sm">{tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}</Row>
</ScrollArea>
```

- Use plain page scrolling instead for a page's main content, and `Dialog` or `Sheet`, which scroll their own bodies, for long content in an overlay.

The viewport paints `--ouro-scroller-surface`, falling back to its local `--muted`; Card, Popover, Menu, Select, Combobox, Dialog and Sheet set their own. The default is opaque because Chromium on Windows keeps a see-through scroller off the compositor where LCD text is on, and repaints it on every scroll frame (ourostack/ouro-ui#2891). Set the token to another theme surface when needed (`[--ouro-scroller-surface:var(--card)]`); on glass, set it to `transparent`.

Props (* is required):
- children*: ReactNode. The content that scrolls.
- className: string. Layout: the area's height or maximum height, which it scrolls inside (`h-72`, `max-h-80`), and its width and margins. Appearance classes warn in development.
- contain: boolean = false. Keeps a scroll that reaches the area's end from scrolling the page behind it, for a chat thread or a list inside a dialog. Off by default, so a finger that runs out of a recipe's method keeps scrolling the page.
- header: ReactNode. A header that stays at the top while the content scrolls under it, such as `<PaneHeader flush title="Inbox" />` or `<PaneHeader floating title="Inbox" />`. The area keeps it sticky inside the scroller, so nothing is measured or padded to clear it, and a flush `PaneHeader` turns to glass by itself once content passes under. Keyboard focus scrolls clear of it. Use this instead of a strip above the area, which cuts the content off at a hard edge. Vertical areas only.
- label: string. Names the scrolling region for screen readers ("Method", "Order history"). A keyboard user can focus the region to scroll it, so give it a name when nothing else inside can take focus.
- orientation: "vertical" | "horizontal" | "both" = "vertical". Which way the content scrolls. `horizontal` keeps a row of tags or cards on one line.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
