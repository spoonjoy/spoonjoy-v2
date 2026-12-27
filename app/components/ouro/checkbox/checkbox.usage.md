# Checkbox

Generated from the source beside it and installed with it, so the two match.

A labeled checkbox on the Field contract, with the label to its right: pass `label`, and `checked` with `onCheckedChange` (or `defaultChecked`). Clicking the label toggles it, Space toggles it from the keyboard, the box fills and the tick draws, and `indeterminate` shows a dash announced as "mixed". With `name`, a checked box submits `name=value` with its form.

```tsx
import { Checkbox } from "@/components/ouro/checkbox/checkbox";

<Checkbox label="Email me new recipes" name="newsletter" defaultChecked />
<Checkbox label="I accept the terms" name="terms" required error={errors?.terms} />
```

- Use `CheckboxGroup` instead for several choices under one legend that submit together, `Switch` for a setting that applies at once, and `RadioGroup` when only one choice may be picked.

Props (* is required):
- checked: boolean. Whether it is checked, for a controlled checkbox; pair it with `onCheckedChange`.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style checkboxes in your theme.
- defaultChecked: boolean. Whether it starts checked, for an uncontrolled checkbox.
- description: ReactNode. Supporting text under the label, read after it through `aria-describedby`.
- disabled: boolean. Disables the checkbox and fades it.
- disabledReason: string. Why the checkbox can't be changed now. Passing a reason turns it off without taking it out of the tab order: it gets `aria-disabled`, clicks and keys do nothing, focus still reaches it, and the reason shows as its tooltip on hover and focus and is read through `aria-describedby`. Pass `undefined` while it can be changed: it keeps its place and focus as it turns off and on. It wins over `disabled`. Use `disabled` alone when no reason is needed.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check, shown under the label; the box gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid. In a `CheckboxGroup`, pass it to the group.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the checkbox's name.
- indeterminate: boolean. Shows a dash and announces "mixed": neither checked nor unchecked, as a "select all" box does when some of its items are checked. It is controlled: a click does not clear it, so clear it in `onCheckedChange`, as in `<Checkbox indeterminate={some} checked={all} onCheckedChange={toggleAll}>`. The box submits only while `checked`.
- label*: string. What checking it means, shown to the right of the box and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- name: string. The form field name it submits under when checked. In a `CheckboxGroup`, the group's `name` applies.
- onCheckedChange: ((checked: boolean) => void). Called with the new state when it is checked or unchecked.
- readOnly: boolean. Shows the state but ignores clicks and keys, unlike `disabled`, which also fades it.
- ref: Ref<HTMLElement>. The box element, a `<button role="checkbox">`, which the label names with `for`.
- required: boolean. The box must be checked to submit the form (accepting terms): it gets `required` and `aria-required`, and the label a marker. In a `CheckboxGroup`, pass it to the group.
- value: string. What a checked box submits (`on` without one). In a `CheckboxGroup`, it identifies the box in the group's `value`, so it is required there.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
