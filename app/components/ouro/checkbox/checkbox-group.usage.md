# CheckboxGroup

Generated from the source beside it and installed with it, so the two match.

A group of checkboxes under one legend, on the Field contract, for picking any number of choices: pass `legend`, and `options` (or `Checkbox` children). `value` is the list of checked values; with `name`, each checked box submits `name=value` with its form. `error` and `required` apply to the whole group.

```tsx
import { CheckboxGroup } from "@/components/ouro/checkbox/checkbox-group";

<CheckboxGroup
  legend="Herbs"
  name="herbs"
  defaultValue={["basil"]}
  options={[
    { value: "basil", label: "Basil", description: "Sweet and peppery." },
    { value: "mint", label: "Mint" },
  ]}
/>
```

- Use `RadioGroup` instead when exactly one choice may be picked, `Checkbox` for a single yes-or-no choice, and `Fieldset` to group different fields.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style checkboxes in your theme.
- defaultValue: string[]. The values checked at first, for an uncontrolled group.
- description: ReactNode. Supporting text under the legend, read after it through `aria-describedby`.
- disabled: boolean. Disables every box and fades the group.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check, shown under the choices; every box gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLegend: boolean. Hides the legend visually; screen readers still read it as the group's name.
- legend*: string. What the group is, shown above the choices and read as the group's name. Required: a group of controls needs a name. To hide it visually, keep it and add `hideLegend`.
- name: string. The form field name every checked box submits under, once per checked value.
- onValueChange: ((value: string[]) => void). Called with every checked value, in the order they were checked, when one is checked or unchecked.
- ref: Ref<HTMLDivElement>. The group element, a `<div role="group">`.
- required: boolean. At least one box must be checked to submit the form: the legend gets a marker (and `requiredLabel` for screen readers), and the browser shows `requiredMessage` until one is checked. HTML has no native "at least one" rule for checkboxes, so this check runs only once the page has hydrated: your server action must still check it.
- requiredLabel: string = "(required)". What screen readers hear after the legend when `required`, since no box can carry `aria-required`; the asterisk is what shows. Translate it here.
- requiredMessage: string = "Choose at least one.". What the browser says when `required` and nothing is checked. Translate it here.
- value: string[]. The checked values, for a controlled group; pair it with `onValueChange`.

And the props of exactly one of these; mixing them is a type error.

With children:
- children*: ReactNode. The choices as `Checkbox` elements, each with a `value`, for a layout `options` cannot express.

With options:
- options*: CheckboxGroupOption[]. The choices, one box each, in order.

```ts
interface CheckboxGroupOption {
  /** What the box submits, and its entry in the group's `value`. */
  value: string;
  /** The choice's name, shown to the right of its box. */
  label: string;
  /** Supporting text under the label, read after it. */
  description?: ReactNode | undefined;
  /** Disables this one box. */
  disabled?: boolean | undefined;
  /** Why this box can't be changed now. It stays in the tab order with `aria-disabled`, clicks and keys do nothing, and the reason shows as its tooltip on hover and focus. */
  disabledReason?: string | undefined;
}
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
