# Calendar

Generated from the source beside it and installed with it, so the two match.

A month grid to pick a day or a range of days, with the arrow keys or a press. It follows the ARIA grid pattern: one Tab stop, arrows move by day and week, Home and End to the week's ends, Page Up and Page Down by month (with Shift, by year), and Enter or Space picks. Month and weekday names, digits and the first day of the week come from `locale` through `Intl.DateTimeFormat`. Values are ISO dates (`"2026-10-11"`), the format a date input submits.

```tsx
import { Calendar } from "@/components/ouro/calendar/calendar";

<Calendar label="Delivery date" value={date} onValueChange={setDate} min="2026-10-11" />
<Calendar label="Trip" range value={trip} onValueChange={setTrip} locale="en-GB" />
<Calendar label="Booking" isDateDisabled={(date) => booked.has(date)} />
```

- Use `DatePicker` instead for a date in a form: it is a labeled field that opens this calendar on desktops and the phone's own picker on touch screens.

Props (* is required):
- className: string. Layout only: margins and grid placement (`mt-4`). Appearance classes warn in development; the calendar takes its colors from your theme.
- dateDisabledReason: string | ((date: string) => string | undefined). Gives the reason a day is unavailable: a sentence (`dateDisabledReason="Closed on weekends"`), or a function that takes the ISO date and returns the reason, or `undefined` to give nothing for a day. An unavailable day stays focusable and not pickable; the reason describes it and shows as its tooltip on hover and keyboard focus. Use it whenever the person can be told why.
- defaultMonth: string. The month shown first, as any ISO date in it. Without it, the selected date's month, or today's.
- defaultValue: (Range extends true ? DateRange | null : string). What is picked at first, when you do not control `value`: an ISO date, or with `range` a `{ start, end }`.
- isDateDisabled: ((date: string) => boolean). Marks single days unavailable: `isDateDisabled={(date) => booked.has(date)}`. It gets each day as an ISO date. Unavailable days stay in the arrow-key path, so screen readers still hear them, but cannot be picked.
- label*: string. What the dates are for, read by screen readers as the calendar's name: `"Delivery date"`. Required, because a grid of numbers says nothing on its own. It is not shown; put a visible heading beside the calendar if the page needs one.
- locale: string = "en-US". The BCP 47 locale for the month and weekday names, the digits and the first day of the week: `"en-GB"` starts weeks on Monday, `"en-US"` on Sunday. Pass your app's locale; the default is the same on the server and in the browser, so hydration matches.
- max: string. The latest day the user can pick, as an ISO date: `max="2026-12-31"`. Later days are unavailable.
- min: string. The earliest day the user can pick, as an ISO date: `min="2026-10-11"`. Earlier days are unavailable.
- nextMonthLabel: string = "Next month". The next month button's label. Translate it with your app.
- onValueChange: ((value: CalendarValue<Range>) => void). Called when the user picks: with the ISO date, or with `range` the `{ start, end }` in order once both ends are picked.
- previousMonthLabel: string = "Previous month". The previous month button's label. Translate it with your app.
- range: Range. Picks a range: the first press sets the start, the second the end, and Escape drops a start. A range never spans an unavailable day: the preview and the end stop at the last available day before it, so a stay cannot include a booked night. Without `range` the calendar picks one day.
- ref: Ref<HTMLDivElement>. The calendar's root element.
- today: string. Today, as an ISO date, from the app's own clock: give it when the app keeps one, so the month marks the day the app shows as today and moves past midnight with it. Without it, today in the browser's zone, read once.
- value: (Range extends true ? DateRange | null : string). The picked day as an ISO date (`"2026-10-11"`, `""` for none). With `range` it is the picked `{ start, end }` instead (`null` for none), and passing `{ start, end }` without `range` is a type error. Pass it with `onValueChange` to control the calendar.

```ts
type CalendarValue<Range extends boolean> = Range extends true ? DateRange : string;
interface DateRange {
  /** The first day. */
  start: string;
  /** The last day; the same as `start` for a one-day range. */
  end: string;
}
```
