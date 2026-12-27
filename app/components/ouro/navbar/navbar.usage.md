# Navbar

Generated from the source beside it and installed with it, so the two match.

The bar across the top of an app: your brand, the main links and a few controls, with the current page marked `aria-current="page"`, and the link of the section it is in `aria-current="true"`, both underlined in the primary colour, distinct from hover and press highlights. A group of links (`{ label, links }`) opens a panel, as in `NavigationMenu`.

```tsx
import { Navbar } from "@/components/ouro/navbar/navbar";

<Navbar
  label="Main"
  brand={<Link href="/">Spoonjoy</Link>}
  items={[
    { label: "Recipes", href: "/recipes" },
    { label: "Cookbooks", href: "/cookbooks" },
  ]}
  currentPath={pathname}
  actions={<Button href="/recipes/new">New recipe</Button>}
/>
```

- Use `Sidebar` instead for more than a handful of destinations, or sections of them.

The phone menu opens once JavaScript has loaded (after hydration). Both the links and the menu button are in the server HTML, and CSS shows one of them at the `collapseBelow` breakpoint, so the bar does not change when the page hydrates; only links that do not fit the bar, on a tablet, collapse once the page has measured them. A tap on the menu button before then does nothing unless your app keeps it: this site's head script keeps a tap on any control React has not yet hydrated, shows the control pressed, and presses it again once it has (`site/src/early-input.ts` in the repository).

Props (* is required):
- actions: ReactNode. Controls at the end of the bar, at every width: a search button, an account `Menu`.
- brand: ReactNode. Your logo or product name, at the start of the bar. Link it to the home page.
- className: string. Layout only: margins, position (`sticky top-0`). Appearance classes warn in development.
- closeLabel: string = "Close". The label of that sheet's close button.
- collapseBelow: "sm" | "md" | "lg" | "xl" = "sm". The Tailwind breakpoint below which the links collapse behind the menu button: `sm`, `md`, `lg` or `xl`. The server HTML and the first paint use it too, so the bar matches on hydration at every width. Use `lg` when the links need more room than a tablet's bar has.
- currentPath: string. The path of the page being shown, from your router (`useLocation().pathname`, or `usePathname()` in Next.js). The link to that path gets `aria-current="page"` and the current look. On a deeper page, the longest link above it, the section (`/recipes` for `/recipes/12`), gets the same look and `aria-current="true"`, so a screen reader hears one current page.
- items*: readonly NavbarItem[]. The links, in order, and groups of links (`{ label, links }`), which open a panel in the bar. When they do not fit, as on a phone, they move into a sheet.
- label*: string. Names the navigation for screen readers ("Main"). It is not shown.
- menu: ReactNode. What the sheet behind the menu button holds in place of the `items` links, when a phone needs more than the bar, such as a section's own pages under its name, or a filter over a long list. It replaces them, so list the links they held too. It sits in the sheet's `nav`; mark the current page yourself (`aria-current="page"`). Choosing a link in it closes the sheet. Once the page has been idle it mounts, hidden, ahead of the first press (a press before then mounts it as it opens), and it mounts afresh the same way after each close, so each open starts with the state it first had.
- menuLabel: string = "Menu". The name of the button that opens the links below `collapseBelow` (640px by default), and the title of the sheet it opens.
- ref: Ref<HTMLElement>. Reaches the rendered element.

```ts
type NavbarGroup = NavbarGroupBase &
  (
    | {
        /** The group's links, each with an optional `description`. */
        links: readonly NavbarLink[];
        /** Anything else in the panel, before its links. */
        content?: ReactNode;
      }
    | {
        links?: undefined;
        /** The panel's own content, in place of a list of links. Its links close the panel when followed. In the sheet it shows under the group's name; give the Navbar a `menu` to lay the sheet out yourself. */
        content: ReactNode;
      }
  );
type NavbarItem = NavbarLink | NavbarGroup;
interface NavbarLink {
  /** The link's text: "Recipes". */
  label: string;
  /** Where it goes. Internal paths go through `OuroProvider`'s `linkComponent` (your router's link). */
  href: string;
  /** In a group: a line under the label in the bar's panel, "Everything you have saved." */
  description?: string | undefined;
  /** Marks this link as the current page (`aria-current="page"`), when the Navbar's `currentPath` cannot tell: a link whose page lives at another path. */
  current?: boolean | undefined;
  /** Not with `href`. An item is a link (`href`) or a group of links (`links`). */
  links?: never;
}
```
