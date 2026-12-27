# NativeSelect

Generated from the source beside it and installed with it, so the two match.

A labeled native `<select>` on the Field contract: pass `label`, `options` (or `<option>` children) and `error`. Phones open the operating system's own picker (a wheel on iOS, a list on Android), which is quick for long plain-text lists such as countries, and works before JavaScript loads.

```tsx
import { NativeSelect } from "@/components/ouro/select/native-select";

<NativeSelect
  label="Country"
  name="country"
  autoComplete="country"
  placeholder="Choose a country"
  options={[{ value: "nz", label: "New Zealand" }, { value: "za", label: "South Africa" }]}
  error={errors?.country}
/>
```

- Use `Select` instead for a styled list (icons, groups with headings, several values with `multiple`), and `RadioGroup` for two to five choices that should all show.

Props (* is required):
- children: ReactNode. `<option>` and `<optgroup>` elements, when you do not pass `options`.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the select and fades it.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the select, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the select's name.
- label*: string. What the select is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- name: string. The form field name the value submits under.
- onChange: SelectHTMLAttributes<HTMLSelectElement>["onChange"]. Called with the change event when the user picks an option. `onValueChange` gets the value.
- options: ReadonlyArray<NativeSelectOption | NativeSelectOptionGroup>. The choices: `[{ value: "nz", label: "New Zealand" }]`, and groups as `{ label: "Oceania", options: [...] }`. Or pass `<option>` children.
- placeholder: string. An empty first option shown, muted, while nothing is chosen: `"Choose a country"`. With `required` it cannot be chosen back, so the browser asks for a real choice.
- ref: Ref<HTMLSelectElement>. The select element.
- required: boolean. A choice is required: the form will not submit without one, and the label gets a marker.

It also takes the element's own attributes and handlers, such as `id`, `aria-*`, `value`, `defaultValue` and `onChange`.

```ts
type ErrorMessage = string | ReactElement;
interface NativeSelectOption {
  /** What the form submits. */
  value: string;
  /** What the picker shows. */
  label: string;
  /** The option shows but cannot be chosen. */
  disabled?: boolean | undefined;
}
interface NativeSelectOptionGroup {
  /** The group's heading. */
  label: string;
  /** The options in the group. */
  options: NativeSelectOption[];
}
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
