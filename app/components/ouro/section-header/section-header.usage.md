# SectionHeader

Generated from the source beside it and installed with it, so the two match.

The head of a section inside a page: its title in the theme's heading font, a short count in small capitals at the end of the row (`meta`), an optional text action such as a link to the whole list, and a hairline under it. The action stays on the title's row on phones.

```tsx
import { SectionHeader } from "@/components/ouro/section-header/section-header";

<SectionHeader
  title="Your recipes"
  meta="2 recipes · 2 cookbooks"
  actions={<Link href="/recipes">See all</Link>}
/>
```

- Use `PageHeader` instead for the top of the page, with its eyebrow, description and buttons, and `Heading` instead for a title with nothing around it.

Props (* is required):
- actions: ReactNode. A text action at the end of the row, such as a `Link` to the whole list. It stays on the title's row at every width.
- className: string. Layout only: margins, width (`mt-8`). Appearance classes warn in development.
- divider: boolean = true. The hairline under the row, between the header and the section's content.
- level: 2 | 3 = 2. The title's heading level: `2` under the page's `<h1>`, `3` for a section inside one.
- meta: ReactNode. A short count or status at the end of the row, in small tracked capitals: "2 recipes · 2 cookbooks". It wraps under the title when the row is too narrow for both.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- title*: ReactNode. The section's title, its `<h2>` (or `<h3>` with `level={3}`), in the theme's heading font.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
