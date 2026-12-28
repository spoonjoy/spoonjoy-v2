# Text

Generated from the source beside it and installed with it, so the two match.

Body text in the theme's type scale and colors. Renders a `<p>` by default. It wraps with `text-wrap: pretty`, and holds a long last word to the word before it, so a paragraph does not end on one stranded word.

```tsx
import { Text } from "@/components/ouro/text/text";

<Text>Braise for three hours.</Text>
<Text size="sm" tone="muted">Updated 2 days ago</Text>
<Text tone="destructive">Recipe not saved: the server is offline.</Text>
<Text lines={2}>{recipe.description}</Text>
```

- Use `Heading` instead for titles (it renders `<h1>`–`<h6>`).

Inside a `Button`, pass plain text as children; the button styles it.

Props (* is required):
- align: "start" | "center" | "end" = inherited. Alignment in writing direction.
- as: "p" | "span" | "div" = "p". The element to render. Use `span` inside other text, `div` around block content.
- children*: ReactNode. The text. Inline elements such as `<strong>` and `<a>` are fine inside.
- className: string. Layout only: margins, width, grid placement (`mt-2`, `max-w-prose`). Appearance classes warn in development; use `size`, `tone` and `align`.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- size: "sm" | "md" | "lg" = "md". Type size from the theme.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning" | "default" | "muted" = "default". Text color: `default` foreground, `muted` for secondary text, or a tone for status text (`destructive` for an error). `secondary` is the same as `muted`, because shadcn's `--secondary` is a surface color, not a text color.

And the props of at most one of these; mixing them is a type error.

With lines:
- lines: number. Clamps the text to this many lines with an ellipsis. Use `truncate` for one line.

With truncate:
- truncate: boolean. Cuts the text to one line with an ellipsis. Use `lines` for more than one line.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
