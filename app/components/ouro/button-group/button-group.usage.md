# ButtonGroup

Generated from the source beside it and installed with it, so the two match.

Related buttons joined into one control, such as Previous, a page number and Next, or a split button. Only the outer corners are round, borders are shared, and buttons without a border get a separator. Each child keeps its own `variant`, `tone` and `size`, and the group has a name for screen readers. `glass` draws it as one Liquid Glass capsule.

```tsx
import { ButtonGroup } from "@/components/ouro/button-group/button-group";

<ButtonGroup label="Pagination">
  <Button variant="outline" tone="secondary">Previous</Button>
  <Button variant="outline" tone="secondary">Next</Button>
</ButtonGroup>
```

- Use `ToggleGroup` instead when the buttons stay pressed and share one value, and a plain row (`<div className="flex gap-2">`) for buttons that are not one control.

Props (* is required):
- children*: ReactNode. The buttons, in order: `Button`s or `Toggle`s, each with its own `variant`, `tone` and `size`.
- className: string. Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development.
- fullWidth: boolean. Stretches the group to the width of its container, with the buttons sharing it equally.
- glass: boolean | "sm". Draws the group as one Liquid Glass capsule: the theme's glass behind blur, a rim, a soft shadow, and a hairline divider between the buttons, which sit flat inside it. Use it for a window toolbar's back and forward. Solid under reduced transparency or more contrast. Put `variant="plain"` buttons in it. `glass="sm"` makes it as tall as a `size="sm"` glass Button.
- label*: string. Names the group for screen readers ("Pagination", "Text alignment"). It is not shown.
- ref: Ref<HTMLDivElement>. The group element (`role="group"`).
