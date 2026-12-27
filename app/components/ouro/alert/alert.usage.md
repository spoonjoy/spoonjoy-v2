# Alert

Generated from the source beside it and installed with it, so the two match.

An inline message in the page: something saved, something failed, something to know before going on. It has a title, an optional description and action, and a close button when you pass `onDismiss`. Destructive and warning alerts are spoken at once (`role="alert"`); the others politely (`role="status"`). A long word in the title or description, such as an address in an error, wraps inside the alert however narrow it is.

```tsx
import { Alert } from "@/components/ouro/alert/alert";

<Alert tone="success" title="Recipe saved" />
<Alert
  tone="destructive"
  title="Not saved: you're offline"
  description="Check your connection and try again."
  action={<Button size="sm" onClick={retry}>Try again</Button>}
  onDismiss={() => setError(null)}
/>
```

- Use `Toast` instead for a brief message that disappears by itself, `ConfirmDialog` to ask before a destructive action, and `Field`'s `error` for a message about one field.
- Use `Form`'s `errors` instead for what a submit returned: a field's name as the key puts the message under that field, and the `form` key shows it at the top of the form.

In and around forms, use Alert for a message that belongs to neither a field nor the form as a whole: a reorder or a deletion the server refused, an imported step the parser rejected. Render it where the action was taken, with `action` for the way out.

Props (* is required):
- action: ReactNode. A control, usually a small Button: `action={<Button size="sm">Retry</Button>}`. It sits at the end of the same row as the text where they fit, and under the text where they don't.
- className: string. Layout only: margins, width, grid placement (`mt-4`). Appearance classes warn in development; use `tone`.
- description: ReactNode. More detail, or what to do next, under the title.
- dismissLabel: string = "Dismiss". The close button's accessible name, for other languages.
- icon: AlertIcon | null. The icon at the start, as a component: `icon={WifiOffIcon}`. Destructive, success and warning have their own by default, and primary and secondary a small tone dot. Pass `null` to show none.
- onDismiss: (() => void). Shows a close button that calls this. Remove the alert from your state in it. When the alert goes, keyboard focus moves to the next control after it, or to the one before it when nothing follows, so it is not lost to the page.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- title*: ReactNode. What happened, in a few words: "Recipe saved", "Not saved: you're offline". Required, so every alert says what it is about.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning" = "secondary". Color role from the theme, which also sets how urgently screen readers hear it: `destructive` and `warning` are `role="alert"` (spoken at once), the others `role="status"` (spoken politely). `primary` is for information, `secondary` for a neutral note. shadcn's `variant="destructive"` is `tone="destructive"`.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type AlertIcon = ComponentType<SVGProps<SVGSVGElement>>;
```
