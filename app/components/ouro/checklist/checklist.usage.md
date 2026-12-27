# Checklist

Generated from the source beside it and installed with it, so the two match.

A list of things to tick off, such as a recipe's ingredients or a shopping list: each row a checkbox the whole row toggles, with an optional value and action. Checking a row fills its box, draws its tick and then a strike through its label, and softens its text; rows enter and leave as `items` changes, and "Clear checked" shows while something is checked. With `ordered`, the rows are steps: one ticked before an earlier step reads as not yet done and names the step that comes first, until that step is ticked.

```tsx
import { Checklist } from "@/components/ouro/checklist/checklist";

<Checklist
  label="Ingredients"
  items={[{ id: "oats", label: "rolled oats", value: "1 cup", checked: checked.has("oats") }]}
  onCheckedChange={(id, isChecked) => toggle(id, isChecked)}
  onClearChecked={clearAll}
/>
```

- Use `CheckboxGroup` instead when the choices submit with a form; use `Checklist` for progress a person ticks off.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style checklists in your theme.
- clearLabel: string = "Clear checked". The clear button's text. Translate it here.
- description: ReactNode. Supporting text under the label, read after it through `aria-describedby`.
- empty: ReactNode. What shows when there are no rows: text, or an `Empty`.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the group's name.
- items*: readonly ChecklistItemData[]. The rows, in order. Adding one brings it in; removing one lets it leave before it goes, and an id added back while its row leaves returns that row in place.
- label*: string. What the list is ("Ingredients"), shown above the rows and read as the group's name. Required: a group needs a name. To hide it visually, keep it and add `hideLabel`.
- onCheckedChange*: (id: string, checked: boolean) => void. Called with a row's id and its new state when it is checked or unchecked. Required: a checklist without it never changes.
- onClearChecked: (() => void). Shows a "Clear checked" button while something is checked, and is called when it is pressed.
- ordered: boolean | readonly string[]. Says the rows are steps to do in order. `true`: the rows' own order. An array of ids: that order, for steps shown in another (shuffled, sorted). A row ticked while a step before it is still unticked is out of order: its box turns the warning tone instead of the primary, it is not struck through, a note under it names the step that comes first, and that note is announced. Once the steps before it are ticked it reads as done on its own. Disabled rows and ids left out of the array never hold a row back.
- outOfOrderLabel: ((first: string) => string) = (first) => `${first} comes first`. The note an out-of-order row shows and announces, from the label of the step that comes first. Translate it here.
- ref: Ref<HTMLDivElement>. The group element, a `<div role="group">`.
- variant: "outline" | "plain" = "plain". How the rows look. `plain`: open rows, the box at their start. `outline`: each row a card with a hairline border, and its tick a circle at the row's end that fills with the primary tone when ticked and the warning tone while out of order, for steps with their own icons (`media`). Another value renders `plain` and warns in development.

```ts
interface ChecklistItemData {
  /** Identifies the row: `onCheckedChange` gets it, and a row keeps its place and motion by it. */
  id: string;
  /** What to tick off, read as the row's checkbox name. */
  label: string;
  /** Supporting text under the label: a note, a substitution. */
  description?: ReactNode | undefined;
  /** Trailing text at the end of the row, such as an amount (`1 cup`) or a time; screen readers hear it after the label. */
  value?: ReactNode | undefined;
  /** Whether the row is checked. */
  checked: boolean;
  /** Disables the row's box and fades it. */
  disabled?: boolean | undefined;
  /** An icon at the start of the row, in a soft tile, such as a step's picture. Screen readers skip it, since the label names the row. */
  media?: ReactNode | undefined;
  /** A control of the row's own beside it (a button, a menu), its own tab stop; clicking it does not toggle the row. */
  action?: ReactNode | undefined;
}
```

For a layout these props can't express, see the parts in `checklist-parts.tsx`.
