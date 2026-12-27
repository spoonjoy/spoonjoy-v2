# TextField

Generated from the source beside it and installed with it, so the two match.

A labeled one-line text input on the Field contract: pass `label`, and `error` from your server action or client check. The `type` sets the phone keyboard and autofill, `password` gets a show/hide button that keeps focus in the input, `clearable` adds a clear button, and `startAdornment`/`endAdornment` put text or icons inside the box. Escape empties a filled `type="search"` field, as Chromium's own search field does.

```tsx
import { TextField } from "@/components/ouro/text-field/text-field";

<TextField label="Email" type="email" name="email" required error={errors?.email} />
<TextField label="Password" type="password" name="password" autoComplete="new-password" />
<TextField label="Search recipes" hideLabel type="search" clearable startAdornment={<SearchIcon />} />
<TextField label="Price" startAdornment="$" endAdornment="per jar" />
// A hero search: the row draws the rules, the field has no frame and large text.
<form action="/recipes" className="flex items-center gap-3 border-y border-border font-mono">
  <SearchIcon aria-hidden="true" className="size-5 shrink-0" />
  <TextField label="Search recipes" hideLabel type="search" name="q" placeholder="tomato, beans, lemon" variant="plain" size="lg" className="flex-1" />
  <Button type="submit">Search</Button>
</form>
```

- Use `TextArea` instead for several lines, `NumberField` for numbers, `DatePicker` for a date picked from a calendar, `FileField` for files, and `Field` with `FieldControl` when the control is not a text input.

`variant="plain"` draws no frame, and `size="lg"` sets 20px text: together they put the field inside a row your app frames, such as a page's main search between two rules.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- clearable: boolean. Adds a button that empties the field and puts focus back in it. It shows while there is text.
- clearLabel: string = "Clear". The name of the clear button that `clearable` adds, as visually hidden text. Translate it with your app.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the field, its buttons included, and fades it.
- endAdornment: ReactNode. Text or an icon inside the box, after the input: `"kg"`, `<CheckIcon />`. Text is also read as part of the description.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the field, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the field's name.
- label*: string. What the field is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`. A placeholder is not a label.
- name: string. The form field name the value submits under.
- placeholder: string. An example of what to type, shown while the field is empty: `"you@example.com"`. It is not a label; pass `label`, which stays visible.
- ref: Ref<HTMLInputElement>. The input element.
- required: boolean. The field must be filled: it gets `required` and `aria-required`, and the label a marker. In a `Form`, submitting it empty shows the browser's message under the field and never calls `onSubmit`, so write no check of your own.
- showPasswordLabel: string = "Show password". The name of a password field's show/hide button, as visually hidden text and not an `aria-label`, so a test's `getByLabel("Password")` finds the input alone; find the button with `getByRole("button", { name: "Show password" })`. It stays the same while the password shows; the button's pressed state (`aria-pressed`) says whether it does. Translate it with your app.
- size: "sm" | "md" | "lg" = "md". Control size. `sm` matches Button's `sm`: 36px tall (32px from the `sm` breakpoint) with 14px text for fine pointers and 16px text for coarse pointers, with 12px side padding (10px) and a 44px coarse-pointer box. Adornment icons size to the field (1.25em at `sm`, 16px at `md`, 20px at `lg`). `md` is 44px tall with 16px text on phones and steps down to desktop density from the `sm` breakpoint (640px). `lg` is 56px tall (48px on desktop) with 20px text at every width, for a page's main search. The font family is inherited, so set a display font on a parent. It replaces the input's own `size` attribute (a width in characters); set the width with `className`.
- startAdornment: ReactNode. Text or an icon inside the box, before the input: `"$"`, `<SearchIcon />`. Text is also read as part of the field's description. Replaces shadcn's InputGroup.
- type: "text" | "url" | "date" | "time" | "search" | "email" | "password" | "tel" = "text". What kind of text it holds. Each type sets the phone keyboard (`inputMode`) and autofill (`autoComplete`) for you; pass either to override. `password` adds a show/hide button; `date` and `time` open the OS picker. Other kinds of value have their own component: `NumberField` for numbers (`inputMode="numeric"` here for digit codes), `DatePicker` for a date picked from a calendar, `DatePicker` beside a `type="time"` TextField for a date and time (there is no `datetime-local`), and `FileField` for files. Any other string is a type error whose message names them.
- variant: "outline" | "plain" = "outline". The frame. `outline` draws the bordered box. `plain` draws no border, background or side padding, for a field inside a frame your app draws (a search row with its own rules and a button beside the input); it keeps the focus outline, and the error message still shows under it, but with no border to turn red, color your own frame for an invalid field. Any other string is a type error whose message names the fix.

It also takes the element's own attributes and handlers, such as `id`, `aria-*`, `value`, `defaultValue` and `onChange`.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
