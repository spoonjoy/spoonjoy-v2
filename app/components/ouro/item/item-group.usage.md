# ItemGroup

Generated from the source beside it and installed with it, so the two match.

A list of `Item` rows, with an optional label that names it, lines between the rows, and what to show when it is empty. It wraps each Item in an `<li>`, so screen readers count the rows.

```tsx
import { ItemGroup } from "@/components/ouro/item/item-group";

<ItemGroup label="Bearer credentials" empty="No active bearer credentials.">
  {credentials.map((credential) => (
    <Item key={credential.id} title={credential.name} description={credential.scopes} actions={<Button>Revoke</Button>} />
  ))}
</ItemGroup>
```

- Use `Stack` instead to space out content that is not a list of rows, and a grid of `Card`s for larger tiles.

Props (* is required):
- children: ReactNode. The rows: `Item`s. Each one becomes a list item.
- className: string. Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development; use `variant`.
- columns: | ItemGroupColumnCount | ItemGroupResponsiveColumns = 1. How many items sit side by side: `1`, `2` or `3`, or a responsive map by viewport breakpoint (`{ sm: 2, lg: 3 }`). Defaults to a single column; multi-column layouts switch to a CSS grid with row hairlines and no dangling borders on short last rows.
- empty: ReactNode. What to show in place of the list when there are no rows: a sentence, or an `Empty`.
- label: string. A short label above the list that also names it for screen readers: "Bearer credentials". Without one, name the list with `aria-label`.
- ordered: boolean. Renders an ordered list (`<ol>`), for rows whose order means something, such as steps.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- variant: "outline" | "plain" | "divided" = "divided". `divided` draws a line between rows; `outline` frames them in a bordered surface and pads them, as in a settings screen; `plain` has neither.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type ItemGroupColumnCount = 1 | 2 | 3;
interface ItemGroupResponsiveColumns {
  /** Column count below `sm`. @default 1 */
  base?: ItemGroupColumnCount | undefined;
  /** Column count from `sm` up. */
  sm?: ItemGroupColumnCount | undefined;
  /** Column count from `md` up. */
  md?: ItemGroupColumnCount | undefined;
  /** Column count from `lg` up. */
  lg?: ItemGroupColumnCount | undefined;
}
```
