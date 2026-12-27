# TextArea

Generated from the source beside it and installed with it, so the two match.

A labeled multi-line text field on the Field contract, a native `<textarea>`: pass `label`, and `error` from your server action or client check. `autoGrow` makes it grow with the text from `rows` lines up to `maxRows`.

```tsx
import { TextArea } from "@/components/ouro/text-field/text-area";

<TextArea label="Notes" name="notes" description="Only you see these." />
<TextArea label="Message" name="message" autoGrow rows={2} maxRows={8} required error={errors?.message} />
// Words an assistant suggested, marked in the person's draft; the marks follow edits.
<TextArea
  label="Reply"
  value={text}
  onValueChange={setText}
  highlights={[{ start: 0, end: 22, label: "Suggested by your assistant" }]}
  onHighlightsChange={setHighlights}
/>
// A chat composer: the box is the app's, and the textarea inside it has no frame.
<form className="flex items-end gap-2 rounded-ouro-xl border border-border p-2 focus-within:border-ring">
  <TextArea label="Message" hideLabel name="message" placeholder="Ask anything" variant="plain" autoGrow rows={1} maxRows={8} className="flex-1" />
  <Button type="submit">Send</Button>
</form>
```

- Use `TextField` instead for one line, `Composer` for a chat message box with its send button, and `Field` with `FieldControl` for a control that is not text.

`variant="plain"` draws no frame, for a textarea inside a box your app draws, and `size="lg"` sets 20px text. `highlights` marks ranges of the text in place, each with a tone and a label screen readers hear, and the marks follow their words as the person edits.

Props (* is required):
- autoGrow: boolean. Grows with the content, from `rows` lines up to `maxRows`, instead of scrolling. Use it for messages and notes, so people see what they wrote. Its first frame already has the height it settles at, with a starting value too. To change its vertical padding, set `--ouro-text-area-py` (`className="[&_textarea]:[--ouro-text-area-py:12px]"`), not a `py-*` class.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- defaultValue: string. The starting text, for an uncontrolled field.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the field and fades it.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the field, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the field's name.
- highlights: readonly TextAreaHighlight[]. Ranges of the text to mark in place, each with a tone and a label: words an assistant wrote in the person's draft, or spelling and grammar notes. The marks wrap with the words and scroll with them, and screen readers hear each label with the words it marks in the field's description. As the person types, pastes or undoes, the marks follow their words: what the person types is never marked, an edit inside a mark splits it, and undo brings back the marks the text had. Pass `[]` for none, rather than switching the prop off and on, which remounts the textarea: with no marks the layer draws nothing and costs nothing as the person types.
- highlightStyle: "line" | "calm" = "line". How `primary`, `secondary` and `success` highlights look. `"line"` draws a dotted underline on a faint tint, so colour is not the only sign of a mark. `"calm"` draws a soft rounded tint without a line, for a draft where marks should not compete with the words; forced colours and increased contrast draw an underline, and screen readers hear the labels. Keep the labels accessible, and where authors mix, give a cue that is not colour alone, not just a legend. `destructive` and `warning` marks stay wavy in both.
- label*: string. What the field is for, shown above it and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`. A placeholder is not a label.
- maxRows: number. With `autoGrow`, the most lines it grows to before it scrolls. Unset, it keeps growing.
- name: string. The form field name the text submits under.
- onHighlightsChange: ((highlights: TextAreaHighlight[]) => void). Called with the highlights moved to fit the text after the person edits it. Store them and pass them back as `highlights`, or recompute your own from your data.
- onValueChange: FieldControlProps["onValueChange"]. Called with the new text on every change.
- placeholder: string. An example of what to write, shown while the field is empty. It is not a label; pass `label`, which stays visible.
- ref: Ref<HTMLTextAreaElement>. The textarea element.
- required: boolean. The field must be filled: it gets `required` and `aria-required`, and the label a marker. In a `Form`, submitting it empty shows the browser's message under the field and never calls `onSubmit`, so write no check of your own.
- rows: number = 3. Lines of text it shows; with `autoGrow`, the fewest it shows.
- size: "md" | "lg" = "md". Text size. `md` is 16px on phones and steps down to 14px from the `sm` breakpoint (640px). `lg` is 20px at every width. The font family is inherited, so set a display font on a parent.
- value: string. The current text, for a controlled field; pair it with `onValueChange` or `onChange`.
- variant: "outline" | "plain" = "outline". The frame. `outline` draws the bordered box. `plain` draws no border, background or padding, for a textarea inside a frame your app draws (a chat composer with its send button in the same box); it keeps the focus outline, and the error message still shows under it, but with no border to turn red, color your own frame for an invalid field. Any other string is a type error whose message names the fix.

It also takes the element's own attributes and handlers, such as `id`, `aria-*`, `value`, `defaultValue` and `onChange`.

```ts
type ErrorMessage = string | ReactElement;
type FieldControlProps = Omit<BaseField.Control.Props, "className"> & {
  className?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
};
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
interface TextAreaHighlight {
  /** Where the mark starts: the index of its first character in the text. */
  start: number;
  /** Where it ends: the index just after its last character. */
  end: number;
  /** What the mark means, which screen readers hear with the words it marks: "Suggested by your assistant", "Possible spelling mistake". Required, so no mark is shown only to sighted people. */
  label: string;
  /** The mark's colour, a theme tone. `destructive` and `warning` draw a wavy underline, as spelling and grammar checkers do; the others a dotted underline on a faint tint. @default "primary" */
  tone?: "primary" | "secondary" | "destructive" | "success" | "warning" | undefined;
  /** Your own id for the mark. An edit inside a mark splits it, and both pieces keep its id. */
  id?: string | undefined;
}
```
