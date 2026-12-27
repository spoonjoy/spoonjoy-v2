# Breadcrumb

Generated from the source beside it and installed with it, so the two match.

The trail from the top of the site to the current page: a labelled `<nav>` with an ordered list of links, the last item marked `aria-current="page"`. A long trail keeps its first and last steps and collapses the middle into a `Menu`.

```tsx
import { Breadcrumb } from "@/components/ouro/breadcrumb/breadcrumb";

<Breadcrumb
  items={[
    { label: "Home", href: "/" },
    { label: "Recipes", href: "/recipes" },
    { label: "Short ribs" },
  ]}
/>
```

- Use `Navbar` or `Sidebar` instead for the app's main sections, and `Tabs` for views of one page.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mb-4`). Appearance classes warn in development.
- closeLabel: string = "Close". The text of the item that closes the hidden steps' sheet on a phone.
- items*: readonly BreadcrumbItem[]. The trail from the top of the site to the current page, which is the last item.
- label: string = "Breadcrumb". Names the navigation for screen readers.
- maxItems: number = 4. The longest trail shown in full. A longer one keeps the first item and the last ones (`maxItems - 2` of them, at least the current page) and puts the middle in a menu, which is a bottom sheet below 640px.
- moreLabel: string = "More". The name of the "…" button that opens the hidden steps.
- ref: Ref<HTMLElement>. Reaches the rendered element.

```ts
interface BreadcrumbItem {
  /** The page's name: "Recipes". */
  label: string;
  /** Where the step goes; internal paths go through `OuroProvider`'s `linkComponent`. Every item needs one except the last, the current page, which renders as text. */
  href?: string | undefined;
  /** An icon before the label, as an element: `icon: <HomeIcon />`. It is hidden from screen readers, so the label still names the step. */
  icon?: ReactNode;
}
```
