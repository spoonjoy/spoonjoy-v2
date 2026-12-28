# colorSchemeScript

Generated from the source beside it and installed with it, so the two match.

The script that sets the page's color scheme before it paints, so a reload in dark mode never flashes light. It reads the choice `ColorSchemeProvider` keeps in `localStorage`, resolves `system` through `prefers-color-scheme`, sets the `.dark` class and the `color-scheme` property on `<html>`, and syncs `<meta name="theme-color" data-ouro-theme-color>` to `--background` once styles resolve. Put it in `<head>` as an inline script, with the same options as the provider, and add `suppressHydrationWarning` to `<html>`, whose class the script changes before React hydrates.

```tsx
import { colorSchemeScript } from "@/lib/ouro/color-scheme-script";

<html lang="en" suppressHydrationWarning>
  <head>
    <script dangerouslySetInnerHTML={{ __html: colorSchemeScript() }} />
  </head>
  <body>
    <ColorSchemeProvider>{children}</ColorSchemeProvider>
  </body>
</html>
```

Parameters (* is required):
- options: ColorSchemeOptions = {}

Returns `string`.

```ts
type ColorScheme = "light" | "dark" | "system";
interface ColorSchemeOptions {
  /** The `localStorage` key that keeps the choice. @default "ouro-color-scheme" */
  storageKey?: string | undefined;
  /** The scheme before a person chooses one. @default "system" */
  defaultScheme?: ColorScheme | undefined;
}
```
