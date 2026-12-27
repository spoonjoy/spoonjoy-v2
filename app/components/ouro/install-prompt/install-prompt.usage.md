# InstallPrompt

Generated from the source beside it and installed with it, so the two match.

A quiet offer to install the web app, shown only where the browser can install it (Chromium on Android and desktops), never while it already runs installed, and not again for two weeks after Not now. Install opens the browser's own install dialog. It renders nothing otherwise, so it can sit in a layout unconditionally. The browser's install event is caught as soon as the module loads, so an offer is never missed because the page mounted late.

```tsx
import { InstallPrompt } from "@/components/ouro/install-prompt/install-prompt";

<InstallPrompt className="mt-6" />
```

- Use `useInstallPrompt` instead to offer installing from a control of your own, such as a menu item.

Props (* is required):
- className: string. Layout only: margins, width (`mt-6`, `max-w-md`). Appearance classes warn in development.
- description: ReactNode = "Add it to your home screen or dock and open it like any other app.". What installing gives the person.
- dismissLabel: string = "Not now". The label of the button that puts the offer away.
- headingLevel: 2 | 3 | 4 | 5 | 6 = 2. The title's heading level.
- installLabel: string = "Install". The label of the button that opens the browser's install dialog.
- media: ReactNode. A picture across the top, such as the app on a phone.
- onInstall: ((outcome: "accepted" | "dismissed") => void). Called with how the person answered the browser's install dialog.
- remindAfterDays: number = 14. Days before offering again after Not now.
- size: "sm" | "md" = "sm". The card's size. Use `md` between ordinary cards, so its text lines up with theirs.
- storageKey: string = "ouro-install-dismissed". The `localStorage` key that keeps when the person said Not now.
- title: string = "Install the app". The offer's title.
