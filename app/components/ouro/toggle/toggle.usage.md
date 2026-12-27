# Toggle

Generated from the source beside it and installed with it, so the two match.

A button that stays pressed until it is pressed again, such as Bold in a text toolbar. It keeps one name (`label`) and reports its state with `aria-pressed`; a pressed toggle gets the primary tint. Pass `icon` with `hideLabel` for an icon-only toggle; it has a 44px touch target on phones.

```tsx
import { Toggle } from "@/components/ouro/toggle/toggle";

<Toggle label="Bold" icon={BoldIcon} hideLabel pressed={bold} onPressedChange={setBold} />
<Toggle label="Show completed" variant="outline" defaultPressed />
<Toggle label="Unread" variant="outline" shape="pill" size="xs" />
```

- Use `ToggleGroup` instead for a row of related toggles with arrow-key focus.
- Use `Switch` instead for a setting that takes effect at once, and `Checkbox` for a form value.

Props (* is required):
- className: string. Layout only: margins, grid placement (`mt-4`). Appearance classes warn in development; use `variant`, `size` and `shape` instead.
- defaultPressed: boolean = false. Whether the toggle starts on, when it keeps its own state.
- disabled: boolean. Keeps the toggle from being pressed, and fades it.
- disabledReason: string. Why the toggle can't be pressed now. Passing a reason turns the toggle off without taking it out of the tab order: it gets `aria-disabled`, pressing does nothing, focus still reaches it, and the reason shows as its tooltip on hover and focus and is read through `aria-describedby`. Pass `undefined` while it can be pressed: the toggle keeps its place and focus as it turns off and on. It wins over `disabled`. Use `disabled` alone when no reason is needed.
- hideLabel: boolean. Shows only the icon; the label stays the toggle's name for screen readers. Pass `icon` with it.
- icon: ToggleIcon. Icon before the label, or alone with `hideLabel`. Pass the component, not an element: `icon={BoldIcon}`.
- label*: string. What the toggle turns on, such as "Bold". It is the button's name and stays the same while pressed: `aria-pressed` says whether it is on. Required: every toggle needs a name.
- onPressedChange: ((pressed: boolean) => void). Called with the new state when the person presses the toggle.
- pressed: boolean. Whether the toggle is on, when you control it. Pair it with `onPressedChange`.
- ref: Ref<HTMLButtonElement>. The button element.
- shape: "rect" | "pill" = "rect". `rect` has the theme's corners and medium text; `pill` is fully rounded with regular-weight text, for filter chips. With `hideLabel` a pill is a circle.
- size: "sm" | "md" | "lg" | "xs" = "md". Control size, as Button's, plus `xs` for dense rows of filter chips: each is taller on phones and steps down to desktop density from the `sm` breakpoint with a fine pointer. `xs` is 24px there and keeps a 44px touch target on phones. shadcn's `default` is `md`.
- variant: "outline" | "plain" = "plain". `plain` has no border until pressed; `outline` always has one. Either way a pressed toggle gets the primary tint. shadcn's `default` is `plain`.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type ToggleIcon = ComponentType<SVGProps<SVGSVGElement>>;
```
