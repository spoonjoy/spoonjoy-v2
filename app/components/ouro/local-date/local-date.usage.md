# LocalDate

Generated from the source beside it and installed with it, so the two match.

A date (and time) in the reader's own time zone and language, in a `<time>` that carries the exact instant. Only the browser knows the reader's time zone and language, so the server writes the instant in UTC (in en-US unless `locale` is set), hydration repeats it so the markup matches, and the browser then shows the local one. A date then changes only when the instant falls near midnight, but a time (`time`, `datetime`) changes for every reader outside UTC, so the server's text names the zone ("9:30 AM UTC") until the browser takes over.

```tsx
import { LocalDate } from "@/components/ouro/local-date/local-date";

<LocalDate value={note.updatedAt} format="datetime" />
```

- Use `RelativeTime` instead for "3 days ago", and `Intl.DateTimeFormat` in your own text for a date inside a sentence you build.

Props (* is required):
- className: string. Layout only. Appearance classes warn in development.
- format: "date" | "time" | "month" | "datetime" = "date". `date` "Jun 1, 2026", `month` "Jun 2026", `datetime` "Jun 1, 2026, 9:30 AM", `time` "9:30 AM".
- locale: Intl.LocalesArgument = the reader's (en-US in the server's text, until the browser takes over). The language and region to write it in.
- ref: Ref<HTMLTimeElement>. Reaches the rendered element.
- value*: Date | string | number. The instant: a `Date`, an ISO string or a timestamp in milliseconds. A calendar date with no time (`"2026-06-01"`, or `"2026-06"` with `format="month"`) is that day for every reader and is never moved into a time zone.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
