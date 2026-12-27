# Badge

Generated from the source beside it and installed with it, so the two match.

A short label for a status, category or count: "Draft", "Vegan", "3". With `href` it becomes a link and with `onClick` a button, with press feedback and a 44px touch target on phones, the same way `Button` does. Without `onClick` or `href` a Badge is not a button: it is a static `<span>`, and `disabled` and `type` do nothing.

```tsx
import { Badge } from "@/components/ouro/badge/badge";

<Badge>Draft</Badge>
<Badge tone="success" variant="soft">Published</Badge>
<Badge href="/tags/vegan">Vegan</Badge>
<Badge onClick={toggle} aria-pressed={active}>Quick</Badge>
```

- Use `Button` instead for an action that needs a clear call to action, and `Alert` for a message the reader must notice.

Props (* is required):
- children*: ReactNode. The label: a short word, or a count.
- className: string. Layout only: margins, grid placement (`ms-2`). Appearance classes warn in development; use `tone` and `variant`.
- count: boolean = false. Draws the badge as a count over a toolbar icon: a small round pill in the notification red with white figures, aligned and tabular, whose numeral is centred on its cap height. It ignores `tone` and `variant`, and grows with the number it holds. Pass a number or a short string such as `9+`, and name what it counts in the control's own label.
- dot: boolean = false. A status dot before the label, in the tone's colour: `<Badge tone="success" dot>Published</Badge>`. The dot is decorative; the label names the status.
- icon: BadgeIcon. Icon before the label. Pass the component, not an element: `icon={CheckIcon}`.
- onClick: MouseEventHandler<HTMLElement>. Runs when the badge is pressed. Without `href` it makes the badge a `<button>` (pass `aria-pressed` too when it toggles a filter); with `href` it runs before the link navigates.
- overlay: boolean = false. With `count`, places the pill at the top end corner of its nearest positioned ancestor (the icon button), at a fixed offset set by `--ouro-count-x` and `--ouro-count-y`, so it works under a notch cut into the glyph.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning" = "secondary". Color role from the theme, named after its token. `secondary` is a quiet neutral label; use `success`, `warning` and `destructive` for status. shadcn's `variant="destructive"` is `tone="destructive"`.
- variant: "solid" | "soft" | "outline" = "solid". Visual weight: `solid` fills the badge with the tone, `soft` tints it, `outline` draws only the border. shadcn's `default` is `tone="primary"`, its `secondary` and `destructive` are tones, and `ghost` is `soft`.

And the props of at most one of these; mixing them is a type error.

With href:
- href*: string. Where the link goes. Internal paths render through `OuroProvider`'s `linkComponent` (your router's link); absolute URLs render as a plain `<a>`, and with `target="_blank"` always get `rel="noopener noreferrer"`.
- ref: Ref<HTMLAnchorElement>. Reaches the rendered element.

With type:
- ref: Ref<HTMLButtonElement & HTMLSpanElement>. Reaches the rendered element.
- type: "button" | "submit" | "reset" = "button". With `onClick`, the button's role in a form.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type BadgeIcon = ComponentType<SVGProps<SVGSVGElement>>;
```
