# SkipLink

Generated from the source beside it and installed with it, so the two match.

The "Skip to main content" link a keyboard or screen-reader user meets first on every page, so one Tab and Enter jump past the header and navigation. It stays out of sight until it has focus, then shows at the top corner of the screen. It keeps `href="#main"` for pages without JavaScript; with it, the link moves focus to the target and scrolls it into view without adding a history entry, so Back still leaves the page.

```tsx
import { SkipLink } from "@/components/ouro/skip-link/skip-link";

<body>
  <SkipLink />
  <Navbar label="Main" items={items} />
  <main id="main">…</main>
</body>
```

- Use `Link` instead for a link that shows all the time, and a table of contents of `Link`s for jumps between sections of a long page.

Render it as the first element in the page's body, before the header, and give the main content its id: `<main id="main">`.

Props (* is required):
- children: ReactNode = "Skip to main content". The link's text.
- className: string. Layout only: rarely needed, since the link places itself at the top of the screen. Appearance classes warn in development.
- ref: Ref<HTMLAnchorElement>. Reaches the rendered element.
- target: string = "main". The `id` of the element the link skips to, without `#`: the page's main content, `<main id="main">`. It need not be focusable; the link makes it take focus.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
