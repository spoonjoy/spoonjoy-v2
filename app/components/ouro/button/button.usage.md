# Button

Generated from the source beside it and installed with it, so the two match.

A button, or a link styled as one. The obvious name for any action: pressing it gives physical feedback, it has a 44px touch target on phones, and `loading` handles the busy state without the layout jumping.

```tsx
import { Button } from "@/components/ouro/button/button";

<Button onClick={save} loading={saving}>Save</Button>
<Button href="/recipes/new" startIcon={PlusIcon}>New recipe</Button>
<Button tone="destructive" variant="soft" type="submit">Delete</Button>
```

- Use `Text` with an `<a>` instead when a link sits inside running text.

Use `href` to navigate (it renders a link); use `type="submit"` in a form.

Props (* is required):
- children*: ReactNode. The label. For an icon-only button, also pass `aria-label`.
- className: string. Layout only: margins, width, grid placement (`mt-4`, `col-span-2`). Your classes always win over Ouro UI's. Appearance classes warn in development; use `tone`, `variant` and `size` instead.
- endIcon: ButtonIcon. Icon after the label. Pass the component, not an element: `endIcon={ArrowRightIcon}`. On a button wider than its label, such as one with `fullWidth`, it sits at the end and the label stays centred in the rest, or at the start with `className="justify-start"`.
- fullWidth: boolean. Stretches the button to the width of its container.
- loading: boolean. Shows a centered spinner, keeps the width, sets `aria-busy` and disables the button. It stays focusable, so focus is not lost when a pressed button turns busy.
- loadingLabel: string = "Loading". What screen readers hear, politely, when `loading` turns on. It is spoken through a shared live region, so the button's name stays its label. Use the action in progress: `loadingLabel="Saving recipe"`.
- size: "sm" | "md" | "lg" | "inline" = "md". Control size. `sm`, `md` and `lg` are taller on phones and step down to desktop density from the `sm` breakpoint (640px). `inline` is an action inside a line of text, such as Undo in a note: it takes the text's size, leaves the line's height as it was and keeps a target at least 24px tall and wide (44px on a coarse pointer). shadcn's `default` is `md`; for an icon-only button, pass the icon as children and an `aria-label`: Button sizes the icon as it sizes `startIcon`, unless the icon has a size class of its own, and makes the button at least as wide as it is tall, so an icon's button is square (a circle where the theme's controls are capsules). Wider content keeps its width, and a picture whose `width` and `height` differ, such as a logo, keeps the label's padding. Any other string is a type error whose message names the fix.
- startIcon: ButtonIcon. Icon before the label. Pass the component, not an element: `startIcon={PlusIcon}`.
- tone: "primary" | "secondary" | "destructive" | "success" | "warning" = "primary". Color role from the theme, named after its token: `primary` reads `--primary`. A solid primary button, the page's main action, reads `--ouro-action` and `--ouro-action-foreground` instead when the theme sets them, with `href` too, so a theme can give its actions their own colour. Only the solid look reads them: soft, outline and plain primary buttons keep `--primary`, as do `Link`, checkboxes, switches and the current tab. Optional `--ouro-action-hover` and `--ouro-action-active` set its state fills without changing the state layers. `--ouro-action-disabled`, `--ouro-action-disabled-foreground` and `--ouro-action-disabled-opacity` set its disabled look; opacity defaults to 0.5. shadcn's `variant="destructive"` is `tone="destructive"`, and its `variant="secondary"` is `tone="secondary"`.
- variant: "solid" | "soft" | "outline" | "plain" | "glass" = "solid". Visual weight: `solid` for the primary action, `soft` for secondary actions, `outline` for a quiet bordered control, `plain` for a borderless one, and `glass` for a Liquid Glass capsule (a circle when it holds only an icon) that floats over content, such as a window toolbar's button. A glass button stays pressed while the popup it opens is open (`aria-expanded`), draws solid with a defined edge under reduced transparency or more contrast, and takes the tone's text colour. `size="sm"` makes a glass button the height of a macOS Tahoe window toolbar, a circle for an icon. shadcn's `default` is `solid` (the default), `ghost` and `link` are `plain`, and `destructive` and `secondary` are tones: `tone="destructive"`. Any other string is a type error whose message names the fix. Variant is visual only. For a toggle, pass `aria-pressed`; for the current nav item, `aria-current="page"`.

And the props of at most one of these; mixing them is a type error.

Button. A Button without `href`: renders a native `<button>`.
- default: boolean. The dialog's default action, as on a Mac: Return presses it from anywhere in the dialog around it, unless focus is in a multi-line field (where Command or Control Return presses it), on a control that takes Return itself (another button, a link, an option) or in a list that is open, or Shift or Option is held. Return calls `onClick` with the key's own `KeyboardEvent`, so an action that needs a person's gesture still gets one, and a submit button then sends its form once. It tells assistive technology so with `aria-keyshortcuts`. Give it to one button per dialog, the main action, and keep the solid look; outside a dialog it does nothing, since Return there belongs to the page.
- disabledReason: string. Why the button can't be pressed now. Passing a reason turns the button off without removing it from the tab order: it takes `aria-disabled`, a press does nothing, keyboard focus still reaches it, and the reason shows as its tooltip on hover and focus and is read as its description. Plain `disabled` stays as it is, removed from the tab order and silent. Pass `undefined` while the button is available, so it keeps its place and focus as it turns off and on. Use it whenever a button is off and a person would ask why; a loading button needs no reason, since `loading` says what is happening.
- ref: Ref<HTMLButtonElement>. Reaches the rendered element.
- type: "button" | "submit" | "reset" = "button" (never submits a form by accident). The button's role in a form: `submit` sends it, `reset` clears it.

Link. A Button with `href`: renders a link that looks like a button.
- href*: string. Where the link goes. Internal paths render through `OuroProvider`'s `linkComponent` (your router's link); `http(s)://`, `mailto:` and other absolute URLs render as a plain `<a>`. An absolute URL with `target="_blank"` always gets `rel="noopener noreferrer"`, merged with any `rel` you pass.
- ref: Ref<HTMLAnchorElement>. Reaches the rendered element.
- reloadDocument: boolean. Loads the document instead of using the provider's router link, for a server sign-in or a resource route. A present `download` attribute does the same.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
type ButtonIcon = ComponentType<SVGProps<SVGSVGElement>>;
```
