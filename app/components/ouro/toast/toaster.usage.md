# Toaster

Generated from the source beside it and installed with it, so the two match.

Shows the toasts you send with `toast("Saved")` from `@/lib/ouro/toast`: render it once, at the root of your app, inside `OuroProvider` if you use one, or alone. Adding Toaster installs `toast` with it. Toasts stack at the bottom of the screen, full width on phones by default; `className` adjusts viewport layout/clearance, not each toast's appearance. Up to three show, and later ones wait their turn, a `destructive` toast ahead of the others.

```tsx
import { Toaster } from "@/components/ouro/toast/toaster";

<OuroProvider>
  <App />
  <Toaster />
</OuroProvider>
// Anywhere in the app:
toast("Recipe saved", { tone: "success" });
```

- Use `Alert` instead for a message that stays on the page, and `Dialog` when the user must answer before going on.

Put it at the top with layout classes (`className="top-4 bottom-auto"`) and the stack hangs from the top: the newest toast is at the top, older ones peek out below it, it fans out downward, toasts slide in from above, and a swipe up dismisses one.

Props (* is required):
- avoid: string. A CSS selector for controls the toasts must stay clear of, such as a call's Join button in a corner. While one is on screen in the lower half of the window, under the toasts' column, the toasts rise to sit 8px above it, and they come back down when it goes. They measure again when the page changes outside the toasts and when the window resizes. An open popover or suggestion list is kept clear of without a selector. Mark the controls and pass the selector: `<Toaster avoid="[data-keep-clear]" />`. It clears controls for a toaster at the bottom only; at the top, set the app's own top offset to keep the toasts clear of its header.
- className: string. Layout classes on the actual portaled toast viewport, not on each toast. For example, `bottom-[calc(5rem+max(1rem,env(safe-area-inset-bottom)))]` clears persistent bottom controls. A bottom override replaces the default safe-area expression; include the appropriate inset in your own clearance. Use statically written classes matching your app's visibility/breakpoints, which need not match the Toaster's `sm` breakpoint.
- closeLabel: string = "Dismiss". The accessible name of each toast's dismiss button, which shows an icon only.
- label: string = "Notifications". The name screen readers give the region the toasts appear in. Translate it with the rest of your interface.
