# Spinner

Generated from the source beside it and installed with it, so the two match.

A small spinning ring that says an action is under way, inline: in a field's adornment, a toast's or a menu entry's icon, or beside the words that say what is happening. Screen readers hear its `label` as a status; with reduced motion it pulses instead of spinning.

```tsx
import { Spinner } from "@/components/ouro/spinner/spinner";

<TextField label="Find" endAdornment={<Spinner size="sm" label="Searching" />} />
```

- Use `Skeleton` instead to hold the place of content that is loading (a spinner alone where content will be fails the source rule's `content-spinner`), `Button`'s `loading` when the wait follows a press, and `Progress` when you know how far along the work is.

Props (* is required):
- className: string. Layout only: margins, alignment in a flex row (`ms-2`). Appearance classes warn in development; use `tone` and `size`.
- label: string = "Loading". What is loading, for screen readers: "Loading recipes". It is not shown; put visible text next to the spinner when you want one.
- ref: Ref<HTMLSpanElement>. Reaches the rendered element.
- size: "sm" | "md" | "lg" = "md". The spinner's size: 16px, 20px or 32px. To match running text, use `sm`.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning". Color role from the theme, named after its token. Without a tone the spinner takes the surrounding text color, so it matches the button or text it sits in. `secondary` is the muted foreground.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
