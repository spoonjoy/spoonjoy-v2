# Skeleton

Generated from the source beside it and installed with it, so the two match.

A placeholder that breathes after a second in the shape and size of content that is still loading, so the content takes its place without moving anything. Screen readers skip it, so mark the region that is loading with `aria-busy` while it shows. Placeholders on the page breathe in the same step, so one that mounts or remounts later joins the others mid-breath instead of starting over. With reduced motion, or `shimmer={false}`, it holds still.

```tsx
import { Skeleton } from "@/components/ouro/skeleton/skeleton";

<>
  <div aria-busy="true" aria-label="Messages" role="group">
    <Skeleton shape="row" count={6} />
  </div>
  <Skeleton shape="text" size="sm" lines={3} />
  <Skeleton shape="circle" size="lg" />
</>
```

- Use `Button`'s `loading` instead for an action in progress, and `Progress` when you know how far along the work is.

Pick the shape of what is coming: `shape="text"` with `lines` and Text's `size` for a paragraph, `shape="circle"` with Avatar's `size` for an avatar, `shape="row"` with `count` for a list of Items, `shape="card"` for Cards, and `rect` sized with a layout class for an image or a chart. A placeholder stands in for content; a spinner does not, so an app shows a Skeleton wherever content loads.

Props (* is required):
- className: string. Layout only: size, margins and placement (`h-32`, `w-1/2`). The color and corners come from the theme and `shape`.
- ref: Ref<HTMLSpanElement>. Reaches the rendered element.
- shimmer: boolean = true. Whether the placeholder breathes once it has been loading for a second. `false` draws it still, as reduced motion does. Only the first placeholders mounted at once breathe; the rest of a long list hold still, which keeps WebKit's wheel scrolling smooth. Choose it for a long list of pictures loading at once, where animating each may slow scrolling.

And the props of at most one of these; mixing them is a type error.

Circle. Skeleton's props for an avatar.
- shape*: "circle". The outline of what is loading: `rect` (a block), `text` (lines), `circle` (an avatar), `row` (a list row) or `card`.
- size: "sm" | "md" | "lg" | "xs" | "xl" | "2xl" | "3xl" = "md". Avatar's size, so it is the avatar's exact box. A layout class (`size-*`) sizes it instead.

Rect. Skeleton's props for a block.
- shape: "rect" = "rect". The outline of what is loading: `rect` (a block), `text` (lines), `circle` (an avatar), `row` (a list row) or `card`.

Row or card. Skeleton's props for list rows or Cards.
- count: number = 1. How many rows or cards to show. Each is its own element, so they sit in the grid or the `div` the content will fill (not directly in a `ul`: the rows are `span`s with `display: grid`).
- shape*: "row" | "card". The outline of what is loading: `rect` (a block), `text` (lines), `circle` (an avatar), `row` (a list row) or `card`.
- size: "sm" | "md" = "md". Item's or Card's size, so each placeholder is that component's exact height.

Text. Skeleton's props for lines of text.
- lines: number = 1. How many lines of text it stands in for; the last of several is shorter, like a paragraph's.
- shape*: "text". The outline of what is loading: `rect` (a block), `text` (lines), `circle` (an avatar), `row` (a list row) or `card`.
- size: "sm" | "md" | "lg". Text's size, so each line is one line box of that text. Leave it out to inherit the surrounding text's size.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
