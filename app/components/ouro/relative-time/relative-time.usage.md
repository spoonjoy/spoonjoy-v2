# RelativeTime

Generated from the source beside it and installed with it, so the two match.

How long ago (or how soon) something happens, in the reader's language: "3 days ago", "yesterday", "in 5 minutes", "now", kept current while it shows. It is a `<time>` with the exact instant, and its `title` gives the full local date and time. The server writes the UTC date (in en-US unless `locale` is set) and hydration repeats it, so the markup matches; the browser then shows the relative time in the reader's language.

```tsx
import { RelativeTime } from "@/components/ouro/relative-time/relative-time";

<RelativeTime value={comment.createdAt} />
```

- Use `LocalDate` instead where the date itself matters, such as a due date.

Props (* is required):
- className: string. Layout only. Appearance classes warn in development.
- locale: Intl.LocalesArgument = the reader's (en-US in the server's text, until the browser takes over). The language and region to write it in.
- numeric: "auto" | "always" = "auto". `auto` says "yesterday" and "now"; `always` says "1 day ago" and "in 0 seconds".
- ref: Ref<HTMLTimeElement>. Reaches the rendered element.
- value*: Date | string | number. The instant: a `Date`, an ISO string or a timestamp in milliseconds. A calendar date with no time (`"2026-06-01"`, or `"2026-06"` for a month) counts whole days (or months) in the reader's own calendar and is never moved into a time zone.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
