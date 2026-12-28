# Select

Generated from the source beside it and installed with it, so the two match.

A labeled list of choices on the Field contract: pass `label`, `options` (or `SelectItem` children) and `error` from your server action or client check. With `multiple` the value is a `string[]`. On a phone the list opens as a bottom sheet you scroll with your thumb; elsewhere it opens next to the trigger, over the chosen option. It submits its value under `name` in a plain form post. Covers Catalyst's Listbox.

```tsx
import { Select } from "@/components/ouro/select/select";

<Select
  label="Course"
  name="course"
  placeholder="Choose a course"
  options={[{ value: "starter", label: "Starter" }, { value: "main", label: "Main" }]}
  error={errors?.course}
/>
<Select label="Tags" name="tags" multiple defaultValue={["quick"]} options={tags} />
```

- Use `NativeSelect` instead for the operating system's own picker (long lists of plain text on phones, such as countries), `RadioGroup` for two to five choices that should all show, and `Combobox` when the user needs to type to filter.

A `multiple` Select posts one entry per chosen value, all under `name`, in the order they were chosen, and no entry when nothing is chosen: read them with `formData.getAll("tags")`, not `formData.get`. In a test, open the list and choose an option with real pointer events (`userEvent.click` in Vitest browser mode, `locator.click()` in Playwright): the options act on pointer events, so a synthetic `fireEvent.click` chooses nothing.

Props (* is required):
- autoComplete: string. Autofill hint for the hidden input that submits the value, such as `"country"`.
- children: ReactNode. `SelectItem`s and `SelectGroup`s, when you do not pass `options`.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the select and fades it.
- disabledReason: string. Why the select can't be used now. Passing a reason turns it off as `disabled` does, but it stays in the Tab order, opening it does nothing, and the reason shows as its tooltip on hover and focus and is read as its description. It wins over `disabled`. `undefined` leaves the select on and keeps its place. Use `disabled` alone when the reason is obvious.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the select, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- form: string. The id of a form outside which the select sits, so its value submits with that form.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the select's name.
- label*: string. What the select is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`. On phones it also heads the list.
- name: string. The form field name the value submits under. With `multiple`, each value submits under it.
- options: SelectOptions. The choices: `[{ value: "main", label: "Main" }]`, and groups as `{ label: "Fruit", options: [...] }`. Pass `SelectItem` children instead when an option needs more than text.
- placeholder: string. Shown in the trigger while nothing is chosen: `"Choose a course"`. It is not a label.
- readOnly: boolean. The value can be seen but not changed.
- ref: Ref<HTMLButtonElement>. The trigger button.
- required: boolean. A choice is required: the form will not submit without one, and the label gets a marker.

And the props of at most one of these; mixing them is a type error.

Multiple. A Select that picks several values, as a `string[]`.
- defaultValue: string[]. The value chosen at first, when the select keeps its own state: a `string` or `null`; with `multiple`, a `string[]`.
- multiple*: true. Pick several values: the list stays open while the user chooses, and the value is a `string[]` instead of `string | null`.
- onValueChange: ((value: string[]) => void). Called with the new value when the user chooses an option: a `string` or `null`; with `multiple`, every chosen value as a `string[]`.
- value: string[]. The chosen value, when you control it: a `string`, or `null` for none; with `multiple`, a `string[]`.

Single. A Select that picks one value: a `string`, or `null` while nothing is chosen.
- defaultValue: string | null. The value chosen at first, when the select keeps its own state: a `string` or `null`; with `multiple`, a `string[]`.
- multiple: false. Pick several values: the list stays open while the user chooses, and the value is a `string[]` instead of `string | null`.
- onValueChange: ((value: string | null) => void). Called with the new value when the user chooses an option: a `string` or `null`; with `multiple`, every chosen value as a `string[]`.
- value: string | null. The chosen value, when you control it: a `string`, or `null` for none; with `multiple`, a `string[]`.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
interface SelectOption {
  /** What the form submits and `onValueChange` receives. */
  value: string;
  /** What the list and the trigger show. */
  label: string;
  /** The option shows but cannot be chosen. */
  disabled?: boolean | undefined;
}
interface SelectOptionGroup {
  /** The group's heading. */
  label: string;
  /** The options in the group. */
  options: SelectOption[];
}
type SelectOptions = ReadonlyArray<SelectOption | SelectOptionGroup>;
```

For a layout these props can't express, see the parts in `select-parts.tsx`.
