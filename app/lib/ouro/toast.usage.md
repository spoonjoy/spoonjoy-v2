# toast

Generated from the source beside it and installed with it, so the two match.

Shows a toast: a short message that appears at the bottom of the screen, is read to screen readers once, and dismisses itself. Call it from anywhere, such as an event handler or an action's result, after rendering `<Toaster />` once. Returns the toast's id; `toast.dismiss(id)` closes it, and `toast.dismiss()` closes them all.

```tsx
import { toast } from "@/lib/ouro/toast";

toast("Recipe saved", { tone: "success" });
toast("Recipe deleted", { action: { label: "Undo", onClick: restore } });
toast("Not saved: you're offline", { tone: "destructive", description: "Check your connection." });
```

- Use `Alert` instead when the message must stay on the page, such as a form's errors, and `Dialog` when the user must answer before going on.

A toast called before the Toaster mounts waits for it. Up to three show at once, the newest in front; later ones wait their turn, a `destructive` toast ahead of the others, and each one's countdown starts when it shows. Hovering or focusing them (or pressing F6) pauses the countdown, and a swipe down or sideways dismisses one. A toast with an `action` stays until it is dismissed unless you pass a `duration`.

Parameters (* is required):
- message*: string
- options: ToastOptions = {}

Returns `string`.

```ts
interface ToastAction {
  /** The button's text: a short verb, such as "Undo" or "View". */
  label: string;
  /** Runs when the button is pressed, before the toast is dismissed. */
  onClick: () => void;
}
interface ToastOptions {
  /** Color role from the theme, named after its token, shown as an icon: `success` for a check, `warning` and `destructive` for a problem, `primary` for information. `secondary`, the default, has no icon. @default "secondary" */
  tone?:
    | "primary"
    | "secondary"
    | "destructive"
    | "success"
    | "warning"
    | undefined;
  /** A second line under the message. */
  description?: ReactNode;
  /** A button in the toast, such as Undo: `{ label: "Undo", onClick: undo }`. Pressing it dismisses the toast. */
  action?: ToastAction | undefined;
  /** How long the toast stays once it shows, in milliseconds. Hovering or focusing the toasts pauses the countdown. `0` or `Infinity` keeps it until it is dismissed. @default 5000, or until dismissed with an action */
  duration?: number | undefined;
  /** An id of your own. A toast with the id of one still showing replaces it in place. */
  id?: string | undefined;
}
```

# announceUpdated

Confirms an app update after restart with a small, self-dismissing toast. Render `Toaster` at the app root, and call this from the startup result, not from render. Keep release notes available in About or settings too: the optional What's new action opens them elsewhere.

```tsx
import { announceUpdated } from "@/lib/ouro/toast";

announceUpdated({ appName: "Tandem", version: "1.4", onOpenRelease: openReleaseNotes });
```

- Use `UpdateChit` instead when an update is ready, and `UpdateSurface` inline in About or settings.

Focus stays where it was; screen readers hear the update politely, once.

Parameters (* is required):
- { appName, version, onOpenRelease }*: { /** The app that restarted. */ appName: string; /** The version now running. */ version: string; /** Opens release notes outside the toast. Keep them available in About or settings too. */ onOpenRelease?: (() => void) | undefined; }

Returns `string`.
