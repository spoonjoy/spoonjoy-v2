# Card

Generated from the source beside it and installed with it, so the two match.

A surface that groups one thing's content: a media slot across the top, a title with a description and an action, a body, and a footer. With `href` the whole card is one link, named by its title, with one tab stop, and its action and footer controls stay their own.

```tsx
import { Card } from "@/components/ouro/card/card";

<Card title="Pantry" description="What you have on hand" action={<Button variant="plain">Edit</Button>}>
  <Text>Flour, rice, black beans.</Text>
</Card>
<Card
  href="/cookbooks/weeknight"
  media={<AspectRatio ratio={4 / 3}><img src={cover} alt="" /></AspectRatio>}
  title="Weeknight dinners"
  description="12 recipes"
/>
<Card
  href="/guides/braising"
  media={<AspectRatio ratio={4 / 3}><img src={cover} alt="" /></AspectRatio>}
  title="Braising"
  description="Low heat, a lid, and time"
  zoomMedia
  revealDescription
/>
<Card
  href="/guides/searing"
  media={<AspectRatio ratio={4 / 3}><img src={cover} alt="" /></AspectRatio>}
  title="Searing"
  description="A dry pan and patience"
  revealDescription="rise"
/>
<Card href="/recipes/1" title="Weeknight dinners" variant="plain" size="sm" titleSize="inherit" />
```

- A linked card can answer the pointer and the keyboard: `zoomMedia` grows its pictures a little inside their frame, and `revealDescription` keeps its description back until the card is hovered or focused, on a screen with a mouse; `revealDescription="rise"` lays the title on the media and raises the description over it instead, from folded away.
- Use `Item` instead for a compact row in a list (media, title, description and actions side by side), and `Stack` when the group needs no surface.

Both honour reduced motion. A click anywhere on a linked card opens it, whatever the app's own layout does to its parts, and a middle or Cmd/Ctrl click opens it in a new tab.

Props (* is required):
- action: ReactNode. One control beside the title, at the end: a menu or a share button. With `href` it stays its own tab stop, above the link.
- as: "div" | "article" | "li" | "section" = "div". The element to render: `li` in a list of cards, `article` for a self-contained item.
- backdrop: ReactNode. A picture behind the whole card, edge to edge, with the title, body and footer over it: usually an `<img alt="" />` (it fills the card, cropped to cover), and a shade of your own where the text needs it. Only the picture is clipped to the card's squircle, so its title, text and controls repaint without a clip.
- children: ReactNode. The card's body, under the title.
- className: string. Layout only: margins, width, grid placement (`col-span-2`). Appearance classes warn in development; use `variant`.
- description: ReactNode. A sentence or a count under the title: "12 recipes".
- external: boolean. With `href`: opens the link in a new tab, safely, and tells screen readers so.
- footer: ReactNode. A row at the bottom for buttons or a timestamp. With `href`, controls here stay their own tab stops.
- headingLevel: 2 | 3 | 4 | 5 | 6 = 3. The title's heading level. Pick the level below the section the card sits in.
- href: string. Makes the whole card one link, with one tab stop, named by its `title`. Internal paths go through `OuroProvider`'s `linkComponent`, as with `Link`. Controls in any slot (a share button over the `media`, a link in the body, a button in `action` or `footer`) stay their own tab stops and take their own clicks and taps.
- linkRef: Ref<HTMLAnchorElement>. With `href`: a ref to the link's `<a>`, to move focus to it (as a "Show more" does for the first new card).
- media: ReactNode. An image or video across the top, edge to edge: usually an `AspectRatio` around an `<img>`, so the card keeps its shape while the image loads.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- revealDescription: boolean | "rise". With `href` and `description`: on a screen with a mouse the description waits, transparent and keeping its room, until the pointer rests on the card or keyboard focus is in it, then fades in. On a touch screen it shows from the start. Screen readers read it while it is transparent too, and the link names it as its description, so a person who tabs to the card hears it. With `"rise"`, and `media` too, the title sits on the bottom of the media, and the description stays folded away until the pointer rests on the card or keyboard focus is in it, then rises over the media, while the card's box stays the same. On a touch screen a rising description shows from the start. With reduced motion a rising description fades in place.
- size: "sm" | "md" = "md". Padding: `md` is 24px, `sm` 16px for dense grids.
- stackBelow: "sm" | "md". Below this breakpoint the `action` drops under the title and description, as in a settings panel on a phone. Without it the action stays beside the title at every width.
- title: ReactNode. The card's title, as a heading. With `href` it is the link's text, so a linked card needs one.
- titleSize: "inherit" = sized from Card's own `size`. `inherit` sizes the title from the surrounding text instead of `size`'s own type-scale step, at semibold: a link preview drawn as a card inside a chat bubble, at the bubble's own text size, reads as heavy as the messages around it otherwise.
- variant: "outline" | "plain" = "outline". `outline` is a bordered surface in the theme's card colors; `plain` has no frame or padding, for a card's structure inside a surface of your own.
- zoomMedia: boolean. With `href` and `media`: the media's pictures (`img` and `video`) grow by 3% while the pointer rests on the card or keyboard focus is in it, over `--ouro-duration-fast` on `--ouro-ease-out`, inside the media's frame, so the card's shape and size never change. With reduced motion they hold still. Nothing fades.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
