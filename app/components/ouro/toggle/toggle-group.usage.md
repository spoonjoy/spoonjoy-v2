# ToggleGroup

Generated from the source beside it and installed with it, so the two match.

A row of related toggles that share one value, such as text alignment or bold, italic and underline in a toolbar. One toggle is pressed at a time unless `multiple` is set, which makes the value a list. The arrow keys move between toggles, and each keeps its name with `aria-pressed` for its state.

```tsx
import { ToggleGroup } from "@/components/ouro/toggle/toggle-group";

<ToggleGroup
  label="Text style"
  hideLabel
  multiple
  items={[
    { value: "bold", label: "Bold", icon: BoldIcon, hideLabel: true },
    { value: "italic", label: "Italic", icon: ItalicIcon, hideLabel: true },
  ]}
  value={styles}
  onValueChange={setStyles}
/>
<ToggleGroup
  label="Show"
  hideLabel
  variant="outline"
  shape="pill"
  size="xs"
  items={[
    { value: "all", label: "All" },
    { value: "unread", label: "Unread" },
  ]}
  value={filter}
  onValueChange={(next) => setFilter(next ?? "all")}
/>
```

- Use `SegmentedControl` instead when exactly one choice is always selected and switches a view.
- Use `RadioGroup` or `CheckboxGroup` instead for a form value that is submitted, and one `Toggle` for a single on/off button.

Props (* is required):
- className: string. Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development.
- disabled: boolean. Disables every toggle.
- hideLabel: boolean. Hides the group's label visually; it still names the group. Set it on a toolbar whose toggles say what it is.
- items*: readonly ToggleGroupItem[]. The toggles, in order.
- label*: string. Names the group ("Text style"). Shown above it unless `hideLabel` is set; screen readers always hear it.
- overflow: "wrap" | "scroll" = "wrap". `wrap`, the default, lets the row of toggles move onto more lines at the width they need. `scroll` keeps the row one line tall and scrolls it sideways instead, with its scrollbar hidden. The roving tab stop still moves with the arrow keys, Home and End, and brings the toggle it focuses fully into view; the pressed toggle scrolls into view too when the value changes. A touch pans the row, and a fine pointer's wheel scrolls it too. Use it for a row of filter chips in a place too narrow for them all.
- ref: Ref<HTMLDivElement>. Reaches the group element (`role="group"`).
- shape: "rect" | "pill" = "rect". Every toggle's shape: `rect` has the theme's corners and medium text; `pill` is fully rounded with regular-weight text, for filter chips such as All, Unread and Mentions.
- size: "sm" | "md" | "lg" | "xs" = "md". Every toggle's size, as Button's, plus `xs` for a row of filter chips: 24px with a fine pointer, with a 44px touch target on phones. shadcn's `default` is `md`.
- variant: "outline" | "plain" = "plain". `plain` toggles have no border until pressed; `outline` ones always have one. shadcn's `default` is `plain`.

And the props of at most one of these; mixing them is a type error.

Multiple. With `multiple`, any number of toggles pressed: the value is a list of item values.
- defaultValue: readonly string[] = []. The toggles pressed first, when the group keeps its own state.
- multiple*: true. Allows several toggles pressed at once, and makes the value a list.
- onValueChange: ((value: string[]) => void). Called with the pressed toggles' values, in item order.
- value: readonly string[]. The pressed toggles' values, when you control them. Pair it with `onValueChange`.

Single. One toggle pressed at a time, the default: the value is one item's value, or `null` for none.
- defaultValue: string | null = null. The toggle pressed first, when the group keeps its own state.
- multiple: false. Allows several toggles pressed at once, and makes the value a list.
- onValueChange: ((value: string | null) => void). Called with the pressed toggle's value, or `null` when the pressed one is pressed again.
- value: string | null. The pressed toggle's value, or `null` for none, when you control it. Pair it with `onValueChange`.

```ts
interface ToggleGroupItem {
  /** Identifies the toggle: `value`, `defaultValue` and `onValueChange` use it. Unique within the group. */
  value: string;
  /** The toggle's name, shown unless `hideLabel` is set. It stays the same while pressed. */
  label: string;
  /** Icon before the label, or alone with `hideLabel`. Pass the component: `icon: BoldIcon`. */
  icon?: ToggleIcon | undefined;
  /** Shows only the icon; the label stays the toggle's name for screen readers. */
  hideLabel?: boolean | undefined;
  /** Shows the toggle but keeps it from being pressed. */
  disabled?: boolean | undefined;
  /** Why this toggle can't be pressed now. It stays in the tab order with `aria-disabled`, pressing does nothing, and the reason shows as its tooltip on hover and focus. */
  disabledReason?: string | undefined;
  /** `data-*` attributes for the item's button (`"data-testid": "bold"`), for an app's own hooks. The markers Ouro UI sets itself (`data-ouro-control`, `data-ouro-part`) keep their values. */
  [attribute: `data-${string}`]: string | number | boolean | undefined;
}
type ToggleIcon = ComponentType<SVGProps<SVGSVGElement>>;
```
