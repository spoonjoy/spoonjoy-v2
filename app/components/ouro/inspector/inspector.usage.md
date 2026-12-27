# Inspector

Generated from the source beside it and installed with it, so the two match.

X-ray for a page built with Ouro HX: outlines every Ouro component on the page with its name, linked to its docs, and lists them all for keyboard and screen reader users. Each tag names the component's registry item; the bar at the bottom opens the list (a `Sheet`), every component in document order with its "Docs" and, from `sourceHref`, "Source" links. Outlines follow their components through scrolling, resizing, overlays and changes to the page, measured once a frame at most; they never take a pointer, so the page stays usable underneath, and only the tags do.

```tsx
import { Inspector } from "@/components/ouro/inspector/inspector";

const [xray, setXray] = useState(false);
<Switch label="X-ray" checked={xray} onCheckedChange={setXray} />
<Inspector open={xray} onOpenChange={setXray} />
<Inspector open={xray} onOpenChange={setXray} sourceHref={(item) => sourceOf(item)} />
```

- Use your browser's developer tools instead when you need more than which component is where; the `data-ouro`, `data-ouro-control` and `data-ouro-part` attributes X-ray reads are there too.

The bar floats above the bottom of the screen and above a `TabBar` that shows. To keep it clear of other chrome the app pins to the bottom, set `--ouro-inspector-bottom` to the distance to keep, such as `:root { --ouro-inspector-bottom: 6rem; }`.

Props (* is required):
- controls: boolean = false. Also outline the page's own controls (buttons, links, fields, checkboxes, switches, tabs and menu items outside Ouro components), whichever library draws them. A tag says the control's role and accessible name, and the action it is bound to (its `data-ax-action`) where it has one; it is a plain label, since the control is not an Ouro item. Use it on a page of another library's components, or to see which controls an agent's actions reach. Leave it off to outline Ouro components only.
- docsHref: ((item: string) => string). The address of an item's docs page, from its registry name, where each tag and the list link. Without it they link to Ouro's public docs, `https://ui.ouroboros.bot/docs/<item>/`.
- label: string = "X-ray". What X-ray is called, on its bar and as its list's title. Translate it here.
- onOpenChange*: (open: boolean) => void. Called with `false` when the person closes X-ray (its Close button, or Escape).
- open*: boolean. Whether X-ray is on: outlines over every Ouro component, and the bar with the list. Pair it with `onOpenChange`.
- sourceHref: ((item: string, element: Element) => string | undefined). The address of the source that renders a component, if you publish it: the list shows a Source link where this returns one.
- spotlight: string. A registry item to point out, such as `"button"`: X-ray scrolls the first one in the page's `main` (or else the first anywhere) to the middle of the screen (at once with reduced motion) and draws its outline stronger, with its tag placed first. If that would scroll the control that opened X-ray off the screen, it scrolls only as far as keeps that control in view, and leaves the page where it is when the item already shows. Its bar says which item it shows, or that the page has none, and points one out when it appears.
