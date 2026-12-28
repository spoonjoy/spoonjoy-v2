# Field

Generated from the source beside it and installed with it, so the two match.

A labeled form control: the label, an optional description, the control and its error, wired together with ids that match between the server and the browser. Every Ouro form control takes these props and is built on the same parts.

```tsx
import { Field } from "@/components/ouro/field/field";

<Field label="Email" name="email" required description="We never share it." error={errors?.email}>
  <FieldControl type="email" autoComplete="email" />
</Field>
// Helper text after the control: a FieldDescription placed where it shows.
<Field label="Password" name="password" required error={errors?.password}>
  <FieldControl type="password" autoComplete="new-password" />
  <FieldDescription>Use 8 or more characters.</FieldDescription>
</Field>
```

- Use `Fieldset` instead to group several controls under one legend, and the `FieldRoot` parts when the label, control and error need another layout.

Pass `error` straight from a server action or a client check: it shows the message and sets `aria-invalid`. The error only shows: it never blocks the form's next submit, so the user can always send the form again (only the browser's own checks, such as `required`, block). Inside a `Form`, a field with a `name` shows the form's error for that name when it has no `error` of its own. The control is `FieldControl`, from `field-parts`.

Props (* is required):
- children*: ReactNode. The control: `<FieldControl />`, or `<FieldControl render={<textarea />} />` for another element.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the control and fades the field.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. A message (or several, as an array, each shown once as a list item) shows under the control, which gets `aria-invalid` and points at the message with `aria-describedby`. A message is text or a React node, so it can carry a link: `error={<>Already imported. <Link href="/recipes/soup">Open it</Link></>}`. An empty string or array means valid. It only shows: it never blocks the next submit of the form around it.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the control's name.
- label*: string. What the control is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- name: string. The form field name the control submits under. A `Form`'s `errors` for this name show here when there is no `error` prop, and go away once the user changes the control.
- required: boolean. The control must be filled: it gets `required` and `aria-required`, and the label a marker.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```

For a layout these props can't express, see the parts in `field-parts.tsx`.
