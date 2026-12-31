# PageHeader

Generated from the source beside it and installed with it, so the two match.

The top of a page: its title with an optional line above it (`eyebrow`), a description under it, the page's actions beside it, and a trail and an image above. The actions move below the heading when they need more room or would split a title word. The title is the page's `<h1>`, in the theme's heading font; with `level={2}` the header heads a section instead.

```tsx
import { PageHeader } from "@/components/ouro/page-header/page-header";

<PageHeader
  eyebrow="Settings"
  title="Billing"
  description="Your plan, invoices and payment method."
  actions={<Button>Change plan</Button>}
/>
```

- Use `Heading` instead for a plain title with nothing around it, and `Card` for a block of content with its own title inside a page.

Props (* is required):
- actions: ReactNode. The page's actions, such as Edit and Share buttons: level with the title where they fit, on a row of their own below when they need more room.
- breadcrumb: ReactNode. A trail above everything else, such as a `Breadcrumb`.
- children: ReactNode. More under the description, such as badges or a byline.
- className: string. Layout only: margins, width (`mb-8`, `max-w-5xl`). Appearance classes warn in development.
- description: ReactNode. A short sentence under the title.
- divider: boolean. A line under the header, between it and the page's content.
- eyebrow: ReactNode. A short line above the title that says what kind of page this is or where it sits: "Settings", "Project".
- level: 1 | 2 = 1. The title's heading level. `1` for the page title; `2` when the header heads a section inside a page that already has its `<h1>`.
- media: ReactNode. An image or illustration above the title, at the header's full width with rounded corners. Give an `<img>` its `alt`, or `alt=""` when the title already says what it shows.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- size: "md" | "lg" = "md". How large the title is: `md` for an app page, `lg` for a landing or profile page.
- title*: ReactNode. The page's title, its `<h1>` (or `<h2>` with `level={2}`).

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
