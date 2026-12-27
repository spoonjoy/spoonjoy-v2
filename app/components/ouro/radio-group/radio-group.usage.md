# RadioGroup

Generated from the source beside it and installed with it, so the two match.

A group of radios under one legend, on the Field contract, for picking exactly one choice: pass `legend`, and `options` (or `Radio` children). The group is one tab stop; the arrow keys move between radios and pick as they go. With `name`, the chosen value submits as `name=value` with its form. `error` and `required` apply to the whole group.

```tsx
import { RadioGroup } from "@/components/ouro/radio-group/radio-group";

<RadioGroup
  legend="Size"
  name="size"
  defaultValue="medium"
  options={[
    { value: "small", label: "Small", description: "Serves 2." },
    { value: "medium", label: "Medium", description: "Serves 4." },
  ]}
/>
```

- Use `CheckboxGroup` instead when several choices may be picked, `Select` for a long list, and `Switch` for on or off.

In a right-to-left page (`dir="rtl"`) a row of radios follows it: ArrowLeft moves to the next.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style radios in your theme.
- defaultValue: string. The value chosen at first, for an uncontrolled group. Unset, nothing is chosen.
- description: ReactNode. Supporting text under the legend, read after it through `aria-describedby`.
- disabled: boolean. Disables every radio and fades the group.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check, shown under the choices; every radio gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLegend: boolean. Hides the legend visually; screen readers still read it as the group's name.
- legend*: string. What is being chosen, shown above the choices and read as the group's name. Required: a group of controls needs a name. To hide it visually, keep it and add `hideLegend`.
- name: string. The form field name the chosen value submits under.
- onValueChange: ((value: string) => void). Called with the chosen value when another radio is picked.
- orientation: "vertical" | "horizontal" = "vertical". `vertical` stacks the choices; `horizontal` puts short ones in a row that wraps.
- ref: Ref<HTMLDivElement>. The group element, a `<div role="radiogroup">`.
- required: boolean. A choice must be picked to submit the form: the group gets `aria-required`, and the legend a marker.
- value: string. The chosen value, for a controlled group; pair it with `onValueChange`.

And the props of exactly one of these; mixing them is a type error.

With children:
- children*: ReactNode. The choices as `Radio` elements, for a layout `options` cannot express.

With options:
- options*: RadioGroupOption[]. The choices, one radio each, in order.

```ts
type ErrorMessage = string | ReactElement;
interface RadioGroupOption {
  /** What the group submits when this choice is picked, and the group's `value` then. */
  value: string;
  /** The choice's name, shown to the right of its radio. */
  label: string;
  /** Supporting text under the label, read after it. */
  description?: ReactNode | undefined;
  /** Disables this one radio; the arrow keys skip it. */
  disabled?: boolean | undefined;
  /** Why this choice can't be picked now. Turns it off with `aria-disabled`: it stays focusable, picking does nothing, and the reason shows as its tooltip on hover and keyboard focus and is read as its description. */
  disabledReason?: string | undefined;
}
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```

# Radio

One choice in a `RadioGroup`, with its label to its right. Pass the choices as the group's `options` unless you need a layout they cannot express, such as a choice with a rich description; then render `Radio` children.

```tsx
import { Radio } from "@/components/ouro/radio-group/radio-group";

<RadioGroup legend="Size" name="size">
  <Radio value="small" label="Small" description="Serves 2." />
  <Radio value="large" label="Large" description="Serves 6." />
</RadioGroup>
```

- Use `Checkbox` inside a `CheckboxGroup` instead when several choices may be picked.

Props (* is required):
- className: string. Layout only: margins, width, grid placement. Appearance classes warn in development.
- description: ReactNode. Supporting text under the label, read after it through `aria-describedby`.
- disabled: boolean. Disables this one radio; the arrow keys skip it.
- disabledReason: string. Why this radio can't be picked now. Turns it off with `aria-disabled`: it stays focusable, picking does nothing, and the reason shows as its tooltip on hover and keyboard focus and is read as its description. The arrow keys skip it, as they skip a `disabled` radio; Tab reaches it, so a keyboard user can read why. It wins over `disabled`. Pass `undefined` while the radio is available.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the radio's name.
- label*: string. The choice's name, shown to the right of the radio. Required: every control needs a name.
- ref: Ref<HTMLElement>. The radio element, a `<button role="radio">`, which the label names with `for`.
- value*: string. What the group submits when this radio is picked, and the group's `value` then.
