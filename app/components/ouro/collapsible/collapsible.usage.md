# Collapsible

Generated from the source beside it and installed with it, so the two match.

One section that opens and closes under its title, such as nutrition facts under a recipe. The content grows to its measured height with CSS, the closed content is in the server HTML and found by the page search of browsers that support `hidden="until-found"`, and the title is a 44px row on touch screens.

```tsx
import { Collapsible } from "@/components/ouro/collapsible/collapsible";

<Collapsible title="Nutrition facts">
  <NutritionTable />
</Collapsible>
```

- Use `Accordion` instead for a stack of such sections.
- Use `ShowMore` instead to cut a long list or text short behind a "Show more" button.
- Use `Dialog` or `Sheet` instead when the content is a task of its own.

Props (* is required):
- children*: ReactNode. What shows while it is open.
- className: string. Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development.
- compact: boolean. A quiet row for a title that wraps over several lines: smaller muted text, a button that fits its title, and an opened panel flush with its content. Off: the full-size button.
- defaultOpen: boolean. Opens it first, when the component keeps its own state.
- disabled: boolean. Keeps it from opening or closing.
- fill: boolean. Stretches the title button across the row, so a title that fills it (`flex-1`) keeps a trailing time or count at the same edge in every row, and the chevron at the end. Off: the button is as wide as its title.
- onOpenChange: ((open: boolean) => void). Called with the new state when the person opens or closes it.
- open: boolean. Whether it is open, when you control it. Pair it with `onOpenChange`.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- title*: ReactNode. The title, in view whether open or closed. It is the button that opens and closes the content.
