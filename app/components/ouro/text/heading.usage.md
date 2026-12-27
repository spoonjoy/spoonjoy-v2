# Heading

Generated from the source beside it and installed with it, so the two match.

A section title, `<h1>` to `<h6>`, in the theme's foreground color. `level` sets the tag and a default size; `size` changes only the look.

```tsx
import { Heading } from "@/components/ouro/text/heading";

<Heading level={1}>Recipes</Heading>
<Heading level={2} size="lg">Ingredients</Heading>
<Heading level={1} size="display">Dinner, sorted</Heading>
<Heading level={3} truncate>{thread.subject}</Heading>
```

- Use `Text` instead for body copy, and for a dialog or sheet title use its `title` prop, which also labels it for assistive technology.

Props (* is required):
- align: "start" | "center" | "end" = inherited. Alignment in writing direction.
- children*: ReactNode. The heading text.
- className: string. Layout only: margins, width, grid placement (`mb-2`). Appearance classes warn in development; use `size` and `align`.
- level*: 1 | 2 | 3 | 4 | 5 | 6. Outline level: sets the tag (`level={2}` renders `<h2>`). Required, because the level is about document structure, not looks; use `size` to change how big it looks.
- ref: Ref<HTMLHeadingElement>. Reaches the rendered element.
- size: "sm" | "md" | "lg" | "xl" | "2xl" | "display" | "inherit" = derived from `level` (1 is `2xl`, 2 is `xl`, 3 is `lg`, 4 is `md`, 5 and 6 are `sm`). Visual size, independent of the level. `display` is the hero headline of a landing page, tightly set and larger from the `sm` breakpoint: `<Heading level={1} size="display">`. Each size above `sm` is set tighter than the last. A theme whose `--font-heading` is a serif sets `--ouro-heading-tracking` below its default of `1`, such as `0.5`, to tighten by that share and keep more of the font's own spacing; `0` sets every size at the font's own spacing. `inherit` takes the surrounding text's own size, line height and tracking instead of a type-scale step.
- truncate: boolean = false. Cuts the heading to one line with an ellipsis, as a list row or a title bar needs. A heading otherwise balances its lines, which would wrap it again, so `truncate` drops the balancing.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
