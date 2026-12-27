# Switch

Generated from the source beside it and installed with it, so the two match.

A labeled on/off switch on the Field contract, with the label to its right: pass `label`, and `checked` with `onCheckedChange` (or `defaultChecked`). Clicking the label or pressing Space or Enter flips it; a pointer's thumb slides and stretches while pressed, and a key's lands at once. With `name`, a switch that is on submits `name=value` with its form.

```tsx
import { Switch } from "@/components/ouro/switch/switch";

<Switch label="Wi-Fi" checked={wifi} onCheckedChange={setWifi} />
<Switch label="Nightly backups" name="backups" description="At 2 a.m." defaultChecked />
```

- Use `Checkbox` instead for a choice that applies when a form is submitted, such as accepting terms.

Use it for a setting that takes effect at once.

Props (* is required):
- aria-describedby: string. Ids of other elements that describe the switch, a hint elsewhere on the page. They join the switch's own description and error, each id once, and never replace them.
- checked: boolean. Whether it is on, for a controlled switch; pair it with `onCheckedChange`.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style switches in your theme.
- defaultChecked: boolean. Whether it starts on, for an uncontrolled switch.
- description: ReactNode. Supporting text under the label, read after it through `aria-describedby`.
- disabled: boolean. Disables the switch and fades it.
- disabledReason: string. Why the switch can't be changed now. Passing a reason turns it off without taking it out of the tab order: it gets `aria-disabled`, clicks and keys do nothing, focus still reaches it, and the reason shows as its tooltip on hover and focus and is read through `aria-describedby`. Pass `undefined` while it can be changed: it keeps its place and focus as it turns off and on. It wins over `disabled`. Use `disabled` alone when no reason is needed.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check, shown under the label; the switch gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the switch's name.
- label*: string. The setting it turns on, shown to the right of the switch and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- name: string. The form field name it submits under when on.
- onCheckedChange: ((checked: boolean) => void). Called with the new state when it turns on or off.
- readOnly: boolean. Shows the state but ignores clicks and keys, unlike `disabled`, which also fades it.
- ref: Ref<HTMLElement>. The track element, a `<button role="switch">`, which the label names with `for`.
- required: boolean. The switch must be on to submit the form: it gets `required` and `aria-required`, and the label a marker.
- value: string. What it submits when on (`on` without one).

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
