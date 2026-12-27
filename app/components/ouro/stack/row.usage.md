# Row

Generated from the source beside it and installed with it, so the two match.

Lays its children out side by side with an even gap, centered up and down. It is layout only: it replaces the `flex items-center gap-2` an agent would otherwise write by hand. `stackBelow="sm"` stacks the children on a phone.

```tsx
import { Row } from "@/components/ouro/stack/row";

<Row justify="between">
  <Heading level={2}>Recipes</Heading>
  <Button href="/recipes/new">New recipe</Button>
</Row>
<Row gap="xs" wrap>{tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}</Row>
```

- Use `Stack` instead for a vertical layout, and `Item` for a row with media, a title, a description and actions.

Props (* is required):
- align: "start" | "center" | "end" | "stretch" | "baseline" = "center". Where the children sit up and down the Row. `baseline` lines up their text.
- as: "aside" | "form" | "div" | "fieldset" | "footer" | "header" | "main" | "nav" | "ol" | "section" | "ul" = "div". The element to render. A `ul` or `ol` loses its bullets and indent, a `fieldset` its border.
- children: ReactNode. The children, laid out side by side in writing direction.
- className: string. Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development: a Row has no look; use `Card` for a surface. So do the flex classes the props own: use `gap`, `align`, `justify`, `wrap` and `stackBelow`, not `gap-*`, `items-*`, `justify-*`, `flex-wrap` or `max-sm:flex-col`.
- gap: "sm" | "md" | "lg" | "xs" | "xl" | "none" = "sm". Space between the children: `xs` 4px, `sm` 8px, `md` 16px, `lg` 24px, `xl` 32px.
- justify: "start" | "center" | "end" | "between" = "start". Where the children sit along the Row. `between` puts the first at the start and the last at the end, as in a toolbar with a title and actions.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- stackBelow: "sm" | "md". Below this breakpoint the children stack top to bottom at full width, as a settings row whose actions drop under its text on a phone. `sm` is 640px, `md` 768px.
- wrap: boolean. Lets the children wrap onto more lines when they don't fit.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
