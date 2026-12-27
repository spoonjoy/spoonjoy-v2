# Stack

Generated from the source beside it and installed with it, so the two match.

Lays its children out top to bottom with an even gap. It is layout only: it replaces the `flex flex-col gap-4` an agent would otherwise write by hand.

```tsx
import { Stack } from "@/components/ouro/stack/stack";

<Stack gap="sm">
  <Heading level={2}>Ingredients</Heading>
  <Text>Two pounds of short ribs.</Text>
</Stack>
<Stack as="ul" gap="xs">{items.map((item) => <li key={item.id}>{item.name}</li>)}</Stack>
```

- Use `Row` instead for a horizontal layout, `Card` when the group needs a surface, and `ItemGroup` for a list of rows with media, titles and actions.

Props (* is required):
- align: "start" | "center" | "end" | "stretch" = "stretch". Where the children sit across the Stack. `stretch` makes each child full width.
- as: "aside" | "form" | "div" | "fieldset" | "footer" | "header" | "main" | "nav" | "ol" | "section" | "ul" = "div". The element to render. A `ul` or `ol` loses its bullets and indent, a `fieldset` its border.
- children: ReactNode. The children, laid out top to bottom.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `max-w-md`). Appearance classes warn in development: a Stack has no look; use `Card` for a surface. So do the flex classes the props own: use `gap`, `align` and `justify`, not `gap-*`, `items-*` or `justify-*`, and `<Row>`, not `flex-row`.
- gap: "sm" | "md" | "lg" | "xs" | "xl" | "none" = "md". Space between the children: `xs` 4px, `sm` 8px, `md` 16px, `lg` 24px, `xl` 32px.
- justify: "start" | "center" | "end" | "between" = "start". Where the children sit down the Stack, when it is taller than they are.
- ref: Ref<HTMLElement>. Reaches the rendered element.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
