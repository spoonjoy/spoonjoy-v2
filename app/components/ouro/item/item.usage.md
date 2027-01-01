# Item

Generated from the source beside it and installed with it, so the two match.

One row of a list: leading media, a title with a description, and trailing actions. With `href` the whole row is one link, named by its title, with one tab stop, and the actions stay their own; with `onSelect` it is one button the same way, for a list beside its detail, and `selected` marks the row shown. Put rows in an `ItemGroup`, which makes them a list.

```tsx
import { Item } from "@/components/ouro/item/item";

<Item
  href="/recipes/short-ribs"
  media={<img src={photo} alt="" />}
  mediaSize="md"
  title="Braised short ribs"
  description="Four hours, mostly hands-off"
/>
<Item title="Passkey on iPhone" description="Added May 2" actions={<Button variant="plain">Remove</Button>} stackBelow="sm" />
{recipes.map((recipe) => (
  <Item key={recipe.id} title={recipe.title} selected={recipe.id === openId} onSelect={() => setOpenId(recipe.id)} />
))}
```

- Use `Card` instead for a larger tile with a cover image and a body, and `Row` for a plain horizontal layout with no list semantics.

Props (* is required):
- actions: ReactNode. Trailing content at the end of the row: buttons, a switch, a badge or a timestamp. With `href`, controls here stay their own tab stops, above the link.
- as: "div" | "article" | "li" = "div". The element to render. `ItemGroup` already wraps each Item in an `<li>`.
- className: string. Layout only: margins, grid placement (`mt-2`). Appearance classes warn in development; use `variant`.
- content: ReactNode. More under the description, lined up with the words: badges, a quote, a card, reactions. The actions stay level with the title and description, however tall the content. Controls here are their own tab stops, after the row and before its actions, and take their own presses; a press anywhere else in the content is the row's. In a row too narrow for its text size, the content takes the whole row and the actions go under it.
- description: ReactNode. A short line under the title. Pass `<Text lines={2}>` to clamp a long one. With `href`, it also describes the link (`aria-describedby`), so a screen reader that lands on the row hears its title and then this line: a result's byline and snippet, a recipe's time.
- media: ReactNode. Leading media: an `<img>` (cropped square), an `Avatar`, or an icon with `mediaSize="icon"`. Give an image `alt=""` when the title already names it. Beside a description, it lines up with the title and the description's first line, so it stays level with the title however long the description runs; beside a title alone, it is centered.
- mediaAbove: "sm" | "md" | "always". Below this breakpoint the media leaves the row and runs full width above the text, at 4:3, as a recipe list shows its photos on a phone; above it, it sits beside the text at `mediaSize`. `always` keeps it above at every width.
- mediaSize: "sm" | "md" | "lg" | "icon" = "sm". The media's size: `icon` puts an icon in a muted 40px tile (and hides it from screen readers); `sm` is 40px, `md` 64px, `lg` 112px for a recipe photo.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- revealActions: boolean. With `actions`: on a screen with a mouse the actions wait, transparent and keeping their room, until the pointer rests on the row, focus is anywhere in it, or one of them has its menu open, then fade in, as in a list whose rows show Edit and Delete on hover. On a touch screen they show from the start, and screen readers reach them either way.
- size: "sm" | "md" = "md". Row height: `md` has 12px above and below, `sm` 8px for dense lists.
- stackBelow: "sm" | "md". Below this breakpoint the actions drop under the text, lined up with the title, as in a settings row on a phone. Without it they stay at the end at every width.
- title*: ReactNode. What the row is: a name, a recipe title, a setting. It is the link's text with `href`.
- variant: "outline" | "plain" = "plain". `plain` has no frame, for rows in an `ItemGroup`; `outline` is a bordered, padded box for a row on its own.

And the props of at most one of these; mixing them is a type error.

With :

With href, external, linkRef, chevron, selected:
- chevron: boolean. A trailing chevron, so a navigable row reads as tappable, as a settings list shows before the page it opens. Decorative (`aria-hidden`, never a tab stop); it shares the row's trailing edge with `actions`, after them.
- external: boolean. Opens the link in a new tab, safely, and tells screen readers so.
- href*: string. Makes the whole row one link, with one tab stop, named by its title. Internal paths go through `OuroProvider`'s `linkComponent`, as with `Link`. Controls anywhere in the row (a link in the description, a button in the media or the actions) stay their own tab stops and take their own clicks and taps. On a touch screen the row is at least 44px tall.
- linkRef: Ref<HTMLAnchorElement>. A ref to the link's `<a>`, to move focus to it.
- selected: boolean. Marks the row as the page shown, as in a list of sections beside their content: the link reads as the current page (`aria-current="page"`) and the row takes the selected colour. Pass it on every row, `false` on the others, so the rows line up.

With onSelect and selected and buttonRef:
- buttonRef: Ref<HTMLButtonElement>. A ref to the row's `<button>`, to move focus to it.
- onSelect*: (event: MouseEvent<HTMLButtonElement>) => void. Makes the whole row one button, with one tab stop, named by its title: for a list beside its detail, where pressing a row shows it. Controls anywhere in the row stay their own tab stops and take their own presses. On a touch screen the row is at least 44px tall. Use `href` instead when the row opens a page of its own.
- selected: boolean. Marks the row as the one shown: the button reads as current (`aria-current="true"`) and the row takes the selected colour. Pass it on every row, `false` on the others.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
