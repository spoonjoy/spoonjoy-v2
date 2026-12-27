# useColorScheme

Generated from the source beside it and installed with it, so the two match.

The person's color scheme, the scheme the page shows, and the setter that changes both, for a control of your own. `ColorSchemeToggle` is that control, ready made.

```tsx
import { useColorScheme } from "@/lib/ouro/color-scheme";

const { resolved, setScheme } = useColorScheme();
<Switch label="Dark mode" checked={resolved === "dark"} onCheckedChange={(on) => setScheme(on ? "dark" : "light")} />
```

It works with or without `ColorSchemeProvider`, with the provider's options when there is one. Before hydration it reports the default scheme, as the server did.

Returns `ColorSchemeValue`.

```ts
type ColorScheme = "light" | "dark" | "system";
interface ColorSchemeValue {
  /** The person's choice: `light`, `dark` or `system`. */
  scheme: ColorScheme;
  /** The scheme the page shows: `system` resolved through the system's setting. */
  resolved: ResolvedColorScheme;
  /** Keeps a new choice and applies it to the page at once. */
  setScheme: (scheme: ColorScheme) => void;
}
type ResolvedColorScheme = "light" | "dark";
```

# ColorSchemeProvider

Keeps the page's color scheme: it applies the person's choice (`light`, `dark` or `system`) as the `.dark` class on `<html>`, which is how shadcn themes switch, syncs `<meta name="theme-color" data-ouro-theme-color>` to `--background`, keeps it in `localStorage`, and follows the system's setting live while the choice is `system`. Every `ColorSchemeToggle` and `useColorScheme` under it share its options.

```tsx
import { ColorSchemeProvider } from "@/lib/ouro/color-scheme";

// app/root.tsx (React Router), or app/layout.tsx (Next.js) with {children} for <Outlet />:
<html lang="en" suppressHydrationWarning>
  <head>
    <script dangerouslySetInnerHTML={{ __html: colorSchemeScript() }} />
  </head>
  <body>
    <ColorSchemeProvider>
      <Outlet />
    </ColorSchemeProvider>
  </body>
</html>
// src/main.tsx (Vite):
createRoot(document.getElementById("root")!).render(<ColorSchemeProvider><App /></ColorSchemeProvider>);
// vite.config.ts (Vite), with import { colorSchemeScript } from "./src/lib/ouro/color-scheme-script.ts":
const colorScheme = { name: "color-scheme", transformIndexHtml: () => [{ tag: "script", children: colorSchemeScript(), injectTo: "head-prepend" as const }] };
export default defineConfig({ plugins: [react(), tailwindcss(), colorScheme] });
```

Wrap the app once, in the root layout, and put `colorSchemeScript()` in `<head>` so the first paint already has the scheme. In a Vite app, where `index.html` holds the `<head>`, wrap `<App />` in `src/main.tsx`, and have Vite put the script in `index.html` from `vite.config.ts`, as the example's last lines do. Ouro UI components need neither: without them, dark mode is whatever `.dark` class the app sets.

Props (* is required):
- children*: ReactNode. Your app, or the part of it that shows the scheme.
- defaultScheme: "light" | "dark" | "system" = "system". The scheme before a person chooses one.
- storageKey: string = "ouro-color-scheme". The `localStorage` key that keeps the choice.
