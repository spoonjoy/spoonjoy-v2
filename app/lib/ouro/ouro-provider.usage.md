# OuroProvider

Generated from the source beside it and installed with it, so the two match.

Optional app-level provider that routes internal `href`s through your router's link and groups tooltips: once one `Tooltip` shows, its neighbours open instantly instead of each waiting its own delay. Ouro UI components work without it: they honor reduced motion themselves, in CSS (`motion-reduce:` variants and `prefers-reduced-motion` queries), and need no animation library. If your app animates with Motion, wrap it in `<MotionConfig reducedMotion="user">` for the same behavior.

```tsx
import { OuroProvider } from "@/lib/ouro/ouro-provider";

// React Router. app/components/ouro-router-link.tsx:
import type { ComponentProps } from "react";
import { Link } from "react-router";
import type { OuroLinkComponent } from "@/lib/ouro/use-ouro";

export function OuroRouterLink({ href, ...props }: ComponentProps<OuroLinkComponent>) {
  return <Link to={href} {...props} />;
}

// app/root.tsx:
import { Outlet } from "react-router";
import { OuroProvider } from "@/lib/ouro/ouro-provider";
import { OuroRouterLink } from "@/components/ouro-router-link";

export default function App() {
  return (
    <OuroProvider linkComponent={OuroRouterLink}>
      <Outlet />
    </OuroProvider>
  );
}

// Next.js App Router. app/providers.tsx:
"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { OuroProvider } from "@/lib/ouro/ouro-provider";

export function Providers({ children }: { children: ReactNode }) {
  return <OuroProvider linkComponent={Link}>{children}</OuroProvider>;
}

// app/layout.tsx, a Server Component:
import type { ReactNode } from "react";
import { Providers } from "./providers";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
```

An app with a motion setting of its own passes it as `motion`: `<OuroProvider motion={still ? "reduced" : "system"}>`. Its springs, scrolls and moving pictures then follow the app's setting, and your components can too, through `useReducedMotion()`.

Props (* is required):
- children*: ReactNode. Your app, or the part of it that uses Ouro UI.
- linkComponent: OuroLinkComponent. Renders internal `href`s, for example an adapter around a router's `Link`.
- motion: "full" | "system" | "reduced" = "system". How much Ouro UI moves, for an app with a motion setting of its own. `system` follows the device's reduced-motion setting, as Ouro UI does without a provider. `reduced` moves as if that setting were on, whatever the device says: springs settle at once, scrolls jump, and a moment or an emoji holds still. `full` keeps that motion running even where the device asks for less. Ouro UI's motion in script reads it, as does `useReducedMotion` for your own: it is in `lib/ouro/use-reduced-motion`, which you can add by name, `lib-use-reduced-motion`. A provider that sets it wraps its children in an element with `data-motion` set to it (and `display: contents`, so it adds no box), so your CSS can follow the setting too, beside the `prefers-reduced-motion` media query: `[data-motion="reduced"] .wave { animation: none }`.
- portalContainer: HTMLElement | RefObject<HTMLElement | null> | null. The element floating popups render into: the lists of `Select` and `Combobox`, and `Menu`, `Popover`, `DatePicker`, `Tooltip`, `HoverCard` and `NavigationMenu`. Unset, they render at the end of `<body>`, outside every landmark, where screen reader users who move by landmark miss them. Pass an element, or a ref to one, inside `<main>` that does not clip what it holds (no `overflow` other than `visible`) and is not inside an element with a `transform`, `filter` or `contain`, which would hold the phone sheets' `position: fixed`. Render it last in `<main>`, after the content, so popups stack over the page; a ref works even when the element comes after a popup that is open at once.
- quiet: boolean = false. For people who want less: `Moment` shows its words without art or a celebration, and `Celebrate` its message without confetti. While it is on, `<html>` carries `data-ouro-quiet`, so an app hides its own decoration with one rule: `[data-ouro-quiet] [data-ouro-quiet-hide] { display: none; }`. A provider inside another keeps the outer one's setting when it sets none. Store the person's choice as you store their other settings, and pass it here.
- strictCsp: boolean = false. For a page whose Content Security Policy refuses inline styles: `style-src 'self'`, without `'unsafe-inline'` or a nonce. Ouro UI then adds no `<style>` element: the Base UI parts it is built on render none (Base UI's `CSPProvider` with `disableStyleElements`, which this sets for you), and `motion="reduced"` stills the page with a constructed stylesheet (`document.adoptedStyleSheets`), which the policy allows, from the first render in the browser. Styles that components set from script still apply. Wrap the app in it once, at the root; a provider inside another keeps the outer one's setting when it sets none.

```ts
type OuroLinkComponent = ComponentType<
  AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; ref?: Ref<HTMLAnchorElement> }
>;
```
