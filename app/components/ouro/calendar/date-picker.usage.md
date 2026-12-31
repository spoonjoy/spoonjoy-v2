# DatePicker

Generated from the source beside it and installed with it, so the two match.

A labeled date field. With a mouse or trackpad it is a text box you can type the date into (in the locale's numbers, or ISO; a two-digit year is the one within 50 years of today) with a button that opens a `Calendar` in a popover; on a touch screen it is the phone's own date picker (`<input type="date">`). Either way the value is an ISO date (`"2026-10-11"`) and the form submits it under `name`, as a native date input does.

```tsx
import { DatePicker } from "@/components/ouro/calendar/date-picker";

<DatePicker label="Delivery date" name="delivery" min="2026-10-11" required error={errors?.delivery} />
<DatePicker label="Birthday" value={birthday} onValueChange={setBirthday} locale="en-GB" />
```

- Use `Calendar` instead for a calendar always on the page or for a range of dates, and `TextField type="time"` for a time.

Props (* is required):
- chooseDateLabel: string = "Choose date". The name of the button that opens the calendar, as visually hidden text and not an `aria-label`, so a test's `getByLabel("Date")` finds the text box alone. Translate it with your app.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Appearance classes warn in development; style fields in your theme.
- closeLabel: string = "Close". The label of the calendar's close button, which only screen readers and the keyboard reach. Translate it with your app.
- dateDisabledReason: string | ((date: string) => string | undefined). Gives the reason a day is unavailable: a sentence (`dateDisabledReason="Closed on weekends"`), or a function that takes the ISO date and returns the reason, or `undefined` to give nothing for a day. An unavailable day stays focusable and not pickable; the reason describes it and shows as its tooltip on hover and keyboard focus. Use it whenever the person can be told why.
- defaultValue: string. The date at first, as an ISO date, when you do not control `value`.
- description: ReactNode. Supporting text under the label, read after the label through `aria-describedby`.
- disabled: boolean. Disables the field and its calendar button, and fades it.
- error: ReadonlyErrorMessages. What is wrong, from your server action or client check. The message (or several, as a list) shows under the field, which gets `aria-invalid`. A message is text or a React node (one with a link); an empty string or array means valid.
- hideLabel: boolean. Hides the label visually; screen readers still read it as the field's name.
- invalidDateMessage: string = "Enter a valid date.". The browser's message for typed text that is not a date, or a date `isDateDisabled` names. Translate it with your app.
- isDateDisabled: ((date: string) => boolean). Marks single days unavailable: `isDateDisabled={(date) => booked.has(date)}`. It gets each day as an ISO date. Such a day, typed or picked in the phone's own picker, is invalid.
- label*: string. What the date is for, shown above the field and read as its name. Required: every control needs a name. To hide it visually, keep it and add `hideLabel`.
- locale: string = "en-US". The BCP 47 locale for the calendar and the typed format: `"en-GB"` reads 11/10/2026 as 11 October and starts weeks on Monday. Pass your app's locale; the default is the same on the server and in the browser. Phones show their own picker in the phone's language.
- max: string. The latest date allowed, as an ISO date. Later days are unavailable in the calendar, and a typed one is invalid.
- min: string. The earliest date allowed, as an ISO date. Earlier days are unavailable in the calendar, and a typed one is invalid.
- name: string. The form field name. The form submits the ISO date (`2026-10-11`) under it, or an empty string.
- nextMonthLabel: string = "Next month". The calendar's next month button's label. Translate it with your app.
- onValueChange: ((value: string) => void). Called with the ISO date when the user picks or types an allowed date, and with `""` when the field no longer holds one. A date before `min`, after `max` or named by `isDateDisabled`, typed or chosen in the phone's own picker, is not a value: it reports `""`, and the field shows why and blocks the submit.
- outOfRangeMessage: string = "Enter a date in the allowed range.". The browser's message for a typed date before `min` or after `max`. Translate it with your app.
- placeholder: string. An example of what to type, shown while the field is empty: `"MM/DD/YYYY"`. It is not a label.
- previousMonthLabel: string = "Previous month". The calendar's previous month button's label. Translate it with your app.
- readOnly: boolean. The field shows its date but cannot be changed; its calendar button is disabled.
- ref: Ref<HTMLInputElement>. The input element.
- required: boolean. A date must be given: the field gets `required` and `aria-required`, and the label a marker.
- value: string. The date as an ISO date (`"2026-10-11"`), or `""` for none. Pass it with `onValueChange` to control the field.

```ts
type ErrorMessage = string | ReactElement;
type ReadonlyErrorMessages = ErrorMessage | readonly ErrorMessage[];
```
