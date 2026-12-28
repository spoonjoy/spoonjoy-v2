# useInstallPrompt

Generated from the source beside it and installed with it, so the two match.

Whether the browser offers to install this web app, and the means to offer it at a good moment rather than when the browser chooses: `install()` opens the browser's own install dialog, `dismiss()` puts the offer away for two weeks. It is `available` only where the browser fires `beforeinstallprompt` (Chromium on Android and desktops; not Safari or Firefox), and never while the app already runs installed.

```tsx
import { useInstallPrompt } from "@/lib/ouro/use-install-prompt";

const { available, install } = useInstallPrompt();
if (available) return <Button onClick={install}>Install the app</Button>;
```

- Use `InstallPrompt` instead for the whole offer, a card with Install and Not now.

Parameters (* is required):
- { remindAfterDays = 14, storageKey = "ouro-install-dismissed" }: InstallPromptOptions = {}

Returns `InstallPromptState`.

```ts
interface InstallPromptOptions {
  /** Days to wait before offering again after the person says not now. @default 14 */
  remindAfterDays?: number | undefined;
  /** The `localStorage` key that keeps when the person last said not now. @default "ouro-install-dismissed" */
  storageKey?: string | undefined;
}
interface InstallPromptState {
  /** Whether to offer installing now: the browser can install the app, it is not installed, and the person has not said not now lately. */
  available: boolean;
  /** Whether the app runs installed (standalone) or was installed from this page. */
  installed: boolean;
  /** Opens the browser's install dialog and resolves how the person answered. */
  install: () => Promise<"accepted" | "dismissed" | "unavailable">;
  /** Hides the offer and remembers it for `remindAfterDays`. */
  dismiss: () => void;
}
```
