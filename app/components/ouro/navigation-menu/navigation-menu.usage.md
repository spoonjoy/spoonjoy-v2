# NavigationMenu

Generated from the source beside it and installed with it, so the two match.

A row of links where some open a panel of further links, each with a line of description: the navigation of a site with more pages than fit in a bar. Panels open on hover or click, move between each other without closing, and close on Escape, on an outside press and when a link is chosen. The current page is marked `aria-current="page"`, and the link of the section it is in `aria-current="true"`, both underlined in the primary colour, distinct from hover and press highlights. Built on Base UI's Navigation Menu.

```tsx
import { NavigationMenu } from "@/components/ouro/navigation-menu/navigation-menu";

<NavigationMenu
  label="Main"
  items={[
    {
      label: "Recipes",
      links: [
        { label: "Browse", href: "/recipes", description: "Everything you have saved." },
        { label: "Import", href: "/recipes/import", description: "Bring one in from a link." },
      ],
    },
    { label: "Pricing", href: "/pricing" },
  ]}
  currentPath={pathname}
/>
```

- Use `Navbar` instead when every item is a plain link; it also collapses into a drawer on a phone, which this row does not.

Use `Menu` for actions rather than pages, and `Sidebar` for a column of links. In a right-to-left page (`dir="rtl"` on `<html>`) ArrowLeft moves to the next button.

Props (* is required):
- className: string. Layout only: margins, grid placement (`ms-4`). Appearance classes warn in development.
- currentPath: string. The path of the page being shown, from your router (`useLocation().pathname`, or `usePathname()` in Next.js). The link to that path gets `aria-current="page"`, in the row or in a panel; else the longest link above it, the section the page is in, gets `aria-current="true"`, so a screen reader hears one current page.
- items*: readonly NavigationMenuItem[]. The row's items, in order: links, and buttons that open a panel of links.
- label*: string. Names the navigation for screen readers ("Main"). It is not shown.
- ref: Ref<HTMLElement>. Reaches the rendered element.

```ts
type NavigationMenuItem = NavigationMenuLinkItem | NavigationMenuPanelItem;
interface NavigationMenuLink {
  /** The link's text: "Browse". */
  label: string;
  /** Where it goes. Internal paths go through `OuroProvider`'s `linkComponent` (your router's link). */
  href: string;
  /** A line under the label that says what is there: "Everything you have saved." */
  description?: string | undefined;
  /** Marks this link as the current page, when the menu's `currentPath` cannot tell. */
  current?: boolean | undefined;
}
interface NavigationMenuLinkItem {
  /** The link's text: "Pricing". */
  label: string;
  /** Where it goes. Internal paths go through `OuroProvider`'s `linkComponent` (your router's link). */
  href: string;
  /** Marks this link as the current page, when the menu's `currentPath` cannot tell. */
  current?: boolean | undefined;
  /** Not with `href`. An item is a link (`href`) or a panel (`links`, `content`). */
  links?: never;
  /** Not with `href`. An item is a link (`href`) or a panel (`links`, `content`). */
  content?: never;
}
type NavigationMenuPanelItem = NavigationMenuPanelBase &
  (
    | {
        /** The links in the panel, each with an optional `description`. */
        links: readonly NavigationMenuLink[];
        /** Anything else in the panel, before its links (above them on a phone): a featured `Card`, an image, a line of text. A link in it closes the panel when it is followed. */
        content?: ReactNode;
      }
    | {
        links?: undefined;
        /** The panel's content, when it has no list of links. A link in it closes the panel when it is followed. */
        content: ReactNode;
      }
  );
```
