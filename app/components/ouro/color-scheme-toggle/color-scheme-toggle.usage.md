# ColorSchemeToggle

Generated from the source beside it and installed with it, so the two match.

The dark mode control: it switches the app between light, dark and the system's scheme, and keeps the choice. `variant="menu"`, the default, is an icon button for a header: the sun or the moon of the scheme the page shows, opening a menu of Light, Dark and System, the current one checked. `variant="segmented"` shows the three side by side, for a settings page. Either way the choice applies at once, as the `.dark` class on `<html>` that shadcn themes switch on, and is kept in `localStorage`.

```tsx
import { ColorSchemeToggle } from "@/components/ouro/color-scheme-toggle/color-scheme-toggle";

<Navbar label="Main" items={items} actions={<ColorSchemeToggle />} />
<ColorSchemeToggle variant="segmented" label="Appearance" />
```

- Use `Switch` with `useColorScheme()` instead for a plain dark-mode on/off, and `SegmentedControl` for other choices of how a view looks.

It works on its own, but the choice then shows only once the toggle changes it: wrap the app in `ColorSchemeProvider` (`import { ColorSchemeProvider } from "@/lib/ouro/color-scheme"`), which applies the kept choice on every page and follows the system's setting live, and put `colorSchemeScript()` (from `@/lib/ouro/color-scheme-script`) in `<head>` so a reload never flashes the wrong scheme; `ColorSchemeProvider`'s page shows both for React Router, Next.js and Vite. For a control of your own, `useColorScheme()` gives the scheme and its setter.

Props (* is required):
- className: string. Layout only: margins, grid placement (`ms-auto`). Appearance classes warn in development.
- label: string = "Color scheme". Names the control for screen readers: the button's name, or the segmented control's label.
- labels: ColorSchemeLabels. The words for each scheme.
- ref: Ref<HTMLElement>. Reaches the menu button, or the segmented control's group.
- variant: "menu" | "segmented" = "menu". `menu` is an icon button, the sun or the moon of the scheme the page shows, that opens a menu of Light, Dark and System, for a header. `segmented` shows the three side by side, for a settings page.

```ts
interface ColorSchemeLabels {
  /** @default "Light" */
  light?: string | undefined;
  /** @default "Dark" */
  dark?: string | undefined;
  /** @default "System" */
  system?: string | undefined;
}
```
