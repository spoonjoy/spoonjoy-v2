# Link

Generated from the source beside it and installed with it, so the two match.

A text link that navigates through your router. Internal `href`s render through `OuroProvider`'s `linkComponent`, the same path `Button` with `href` takes, and `external` opens a new tab safely and says so.

```tsx
import { Link } from "@/components/ouro/link/link";

<Link href="/recipes">Browse recipes</Link>
<Link href="https://ouro.bot" external>Ouro</Link>
<Link href="/mcp" reloadDocument>MCP server metadata</Link>
<Text>Read the <Link href="/terms">terms</Link> first.</Text>
<Text size="sm"><Link href="/forgot" inline={false}>Forgot password?</Link></Text>
<Link href="/guide/2" current>Chapter 2</Link>
```

- Use `Button` with `href` instead when the link is the main action and should look like a button.
- Use `Card` with `href` instead when a whole card is the link, `Item` with `href` for a whole list row, and `Table` with `rowHref` (or `TableRow` with `href`) for a table row: each makes the surface one link with one tab stop, through the same router link, and keeps its own look.
- Use `Navbar` or `Sidebar` instead for the links that move between an app's pages, which mark the current one: `Tabs` and `SegmentedControl` switch a view in place and take no `href`.
- In running text it thickens the underline in the ring's colour instead, since an outline would cover the next character.

Link is for text links only: it sets the text color and the underline, so wrapping a card, a list row or a tab in it restyles their text. Inside running text, put the Link in a `Text`.

Props (* is required):
- children*: ReactNode. The link text. Make it say where the link goes: "Browse recipes", not "click here".
- className: string. Layout only: margins, display, grid placement (`ms-2`). Appearance classes warn in development; use `tone`.
- current: boolean | "page" | "step" | "location" | "date" | "time" | "true". Marks this link as the current one: the page you are on in a list of chapters, steps or sections. `true` sets `aria-current="page"`; pass another value (`"step"`, `"location"`, `"true"`) for a link that is not a page of its own. The link is then drawn as `Navbar` and `NavigationMenu` draw their current link: semibold, in the page's text colour, with a 2px underline in the primary colour, so a reader tells it from the others at a glance. Under forced colours it takes the selection's colours. `false` or unset marks nothing.
- external: boolean. Opens the link in a new tab: sets `target="_blank"`, adds `rel="noopener noreferrer"` (keeping your own `rel` tokens) and an icon, and tells screen readers "opens in a new tab".
- href*: string. Where the link goes. Internal paths render through `OuroProvider`'s `linkComponent` (your router's link), so navigation stays client-side; `http(s)://`, `mailto:` and other absolute URLs render as a plain `<a>`. Router links that take `to` take `href` here: the adapter maps it.
- inline: boolean. Whether the link sits in running text. On a touch screen a link that stands alone ("Forgot password?", "Back to recipes", a link in a list item or a table cell) is a box at least 44px tall and wide with its text centred, which takes its room in the layout; a link in running text stays as tall as its line. Unset, a link is in running text inside a `<p>`, a `<label>`, a `<dt>` or `<dd>`, a `Text`, and Ouro's own text (a field's description and error, a Form's message, an Alert's text, an Item's description). Pass `inline` for a sentence in another element, and `inline={false}` for a link that is alone in its `Text`.
- ref: Ref<HTMLAnchorElement>. Reaches the rendered element.
- reloadDocument: boolean. Navigates with a full page load: renders a plain `<a>` for an internal path too, skipping `OuroProvider`'s `linkComponent`, so your router never handles it. Use it for a path your router has no page for: a resource route (`/mcp`, `/feed.xml`), a file download, a sign-in that starts on the server (`/auth/github`). A link with `download` does the same.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning" = "primary". Text color from the theme, named after its token. `secondary` is the page's foreground, for links in navigation and lists; the underline still marks it as a link. `primary` reads `--primary`, not a theme's `--ouro-action`: a link is text in a sentence and the action colour is a fill. For a link that looks like the page's main action, use `<Button href>`.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
