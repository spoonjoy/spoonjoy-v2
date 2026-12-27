# Tabs

Generated from the source beside it and installed with it, so the two match.

Tabs that switch between panels in place: an accessible tab list with roving focus, arrow-key navigation, a line that slides to the selected tab, and 44px tabs on touch screens. Pass the tabs and their panels as `items`. Under forced colours (Windows contrast themes) each tab keeps a border and the selected one is filled with Highlight.

```tsx
import { Tabs } from "@/components/ouro/tabs/tabs";

<Tabs
  label="Recipe"
  items={[
    { value: "ingredients", label: "Ingredients", content: <IngredientList /> },
    { value: "method", label: "Method", content: <Steps /> },
  ]}
/>
<Tabs
  label="Recipes"
  currentPath={location.pathname}
  items={[
    { value: "all", label: "All", href: "/recipes" },
    { value: "mine", label: "Mine", href: "/my-recipes" },
  ]}
/>
```

- Use `SegmentedControl` instead when the choice changes how one view looks (list or grid) rather than which content shows.
- Use `Navbar` or `Sidebar` instead for the site's own navigation.

When each tab is a view of one page with a URL of its own (a section's pages, a search's scopes), give each item an `href` instead of `content`: the tabs render as a `<nav>` of links in the same look, through your router's link, with the current one marked `aria-current="page"` from `currentPath`, and Tab moves between them as between any links.

Props (* is required):
- activation: "automatic" | "manual" = "automatic". How the keyboard selects a tab with a panel. `automatic` selects it as soon as the arrow keys focus it, which suits panels that show at once. `manual` moves focus only and waits for Enter or Space, for panels that load slowly.
- className: string. Layout only: margins, width, grid placement (`mt-6`). Appearance classes warn in development.
- currentPath: string. Links only: the path of the page being shown, from your router, with its query when the tabs differ by query (`location.pathname + location.search`). The link at that path whose parameters the path carries gets `aria-current="page"` and the current look; with links at other paths, the longest one the path sits under (`/recipes` for `/recipes/12`).
- defaultValue: string = the first enabled item. The tab selected first, when the component keeps its own state. Panels only.
- items*: readonly TabsItem[] | readonly TabsLinkItem[]. The tabs, in order: each with the panel it shows (`content`), or each a link to its own page (`href`). Links render as a `<nav>` of links named by `label`, and Tab moves between them as between any links.
- label*: string. Names the tab list for screen readers ("Recipe sections"), or the nav of links. It is not shown: the tabs' own labels are the visible text.
- onValueChange: ((value: string) => void). Called with the new tab's value when the person selects a tab. Panels only: a link opens its page.
- orientation: "vertical" | "horizontal" = "horizontal". `horizontal` puts the tabs in a row above the panel; `vertical` in a column beside it, from the `sm` breakpoint (640px) up, and in a row on a phone. With panels, the arrow keys follow: left and right in a row, up and down in a column.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- value: string. The selected tab's value, when you control it. Pair it with `onValueChange`. With links, the current page's value, when `currentPath` cannot tell; it wins over `currentPath`.

```ts
interface TabsItem {
  /** Identifies the tab: `value`, `defaultValue` and `onValueChange` use it. Unique within the tabs. */
  value: string;
  /** The tab's text. Keep it short: one or two words. */
  label: ReactNode;
  /** What the panel shows while this tab is selected. With nothing to show (`null`, `undefined`, `false` or `""`) the tab gets no panel, so Tab doesn't stop on an empty one. */
  content: ReactNode;
  /** Shows the tab but keeps it from being selected. */
  disabled?: boolean | undefined;
  /** Why this tab can't be selected now. Turns it off with `aria-disabled`: it stays focusable, selecting it does nothing, and the reason shows as its tooltip on hover and keyboard focus and is read as its description. */
  disabledReason?: string | undefined;
  /** Not set: a tab with a panel. Give every item an `href`, and no `content`, for tabs that are links. */
  href?: never;
}
interface TabsLinkItem {
  /** Identifies the tab: `value` names the current one with it. Unique within the tabs. */
  value: string;
  /** The tab's text. Keep it short: one or two words. */
  label: ReactNode;
  /** The page the tab opens. Internal paths render through `OuroProvider`'s `linkComponent` (your router's link). */
  href: string;
  /** Not set: the page at `href` is the tab's content. */
  content?: never;
  /** A link cannot be disabled. Leave the item out instead. */
  disabled?: never;
  /** A link cannot be disabled. Leave the item out instead. */
  disabledReason?: never;
}
```

For a layout these props can't express, see the parts in `tabs-parts.tsx`.
