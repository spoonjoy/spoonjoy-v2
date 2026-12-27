# Kbd

Generated from the source beside it and installed with it, so the two match.

A keyboard shortcut, in the reader's platform's notation: `keys={["mod", "k"]}` shows ⌘K on a Mac, iPhone or iPad and Ctrl+K elsewhere. Symbols carry their spoken name for screen readers, and draw as text even where they are also emoji (↩). It sizes itself to the surrounding text, so it fits in a Menu item, a Tooltip or a sentence.

```tsx
import { Kbd } from "@/components/ouro/kbd/kbd";

<Kbd keys={["mod", "k"]} />
<Text>Press <Kbd keys={["shift", "enter"]} /> for a new line.</Text>
```

- Use plain `Text` instead for a key named in prose that isn't a shortcut to press.

The server can't know the platform, so server HTML shows the key names (Ctrl+K) and Apple devices switch to the glyphs after hydration.

Props (* is required):
- className: string. Layout only: margins (`ms-2`). Appearance classes warn in development; Kbd sizes itself to the surrounding text.
- keys*: readonly string[]. The keys to press together, by name: `["mod", "k"]`. `mod` is ⌘ on Apple platforms and Ctrl elsewhere, the portable choice for an app shortcut. Modifier names: `mod`, `cmd` (`meta`: ⌘ on Apple, Win on Windows, Ctrl on Linux and ChromeOS), `ctrl`, `alt` (`option`), `shift`. Modifiers show in the platform's order (⌃⌥⇧⌘ on Apple, Win+Ctrl+Alt+Shift elsewhere), then the other keys as given. Other names: `enter`, `escape`, `tab`, `backspace`, `delete`, `space`, `up`, `down`, `left`, `right`. Any other string shows as written, a single letter in capitals.
- ref: Ref<HTMLElement>. Reaches the rendered element.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
