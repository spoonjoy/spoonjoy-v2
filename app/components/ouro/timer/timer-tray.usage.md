# TimerTray

Generated from the source beside it and installed with it, so the two match.

The timers that are running, paused or finished, in one strip, so a person who leaves a timer's screen can still see it count down, hear it at zero, and stop it. Pass every timer the app has, by the `timerId` its `Timer` uses; the tray shows only those not idle, and hides itself while none are. When a timer reaches zero while only the tray shows it, the tray chimes and says so; when its `Timer` is on the page too, the `Timer` alerts instead (with its own `silent`), whichever of the two mounted first.

```tsx
import { TimerTray } from "@/components/ouro/timer/timer-tray";

<TimerTray timers={[{ timerId: "pasta", label: "Pasta", duration: 600, href: "/steps/2" }]} />
```

- Use `Timer` instead for one timer with all its controls.

Put it where it stays in view, such as under the header (`className="sticky top-0"`), and leave out the timer on the screen in view.

Props (* is required):
- alert: "once" | "repeat" = "once". How it sounds when a timer reaches zero while only the tray shows it, as `Timer`'s `alert`: `once`, or `repeat`, again every 2.5 seconds until the timer is dismissed or `repeatFor` seconds pass. Dismiss or Cancel in the tray also stops a `Timer`'s repeating alert.
- className: string. Layout only: margins, sticky placement (`sticky top-0`). Appearance classes warn in development.
- finalFocus: RefObject<HTMLElement | null>. Where focus goes when Cancel or Dismiss stops the tray's last timer, such as the page heading (give it `tabIndex={-1}`): `finalFocus={headingRef}`. Stopping any other timer moves focus to the next timer's button, or the previous one's. Without it focus goes to the tray, which stays in view, empty, until focus leaves it.
- label: string = "Timers". Names the tray for screen readers, as a region.
- labels: TimerLabels. The words it shows and says, for apps in other languages.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- repeatFor: number = 120. With `alert="repeat"`, how long it keeps sounding, in seconds from when the time was up. A value that is not finite and above 0 is taken as 120, and development warns.
- silent: boolean. No chime and no vibration when a timer reaches zero while only the tray shows it. A `Timer` on the page that shows the same timer alerts instead of the tray, by its own `silent`.
- timers*: readonly TimerTrayItem[]. The timers to watch, by `timerId`. Only those that are running, paused or finished show.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface TimerDoneEvent {
  /** When it reached zero, in milliseconds since the epoch: in the past when the page was closed at the time. */
  endedAt: number;
  /** Whether this `useTimer` is the one on the page that should sound the alert: the first with the timer's `timerId` to hear it, not counting `fallback` ones unless only those are mounted. */
  first: boolean;
}
interface TimerLabels {
  /** @default "Start" */
  start?: string | undefined;
  /** @default "Pause" */
  pause?: string | undefined;
  /** @default "Resume" */
  resume?: string | undefined;
  /** @default "Cancel" */
  cancel?: string | undefined;
  /** @default "Dismiss" */
  dismiss?: string | undefined;
  /** @default "Restart" */
  restart?: string | undefined;
  /** What it shows, and screen readers hear, at zero. @default "Time's up" */
  done?: string | undefined;
  /** What it shows after the time while paused. @default "Paused" */
  paused?: string | undefined;
  /** TimerTray's link to the timer's page. @default "Go to" */
  goTo?: string | undefined;
}
interface TimerTrayItem {
  /** The `timerId` the timer's `Timer` or `useTimer` has. */
  timerId: string;
  /** What it is for, as its `Timer` says it: "Pasta". */
  label: string;
  /** Its length in seconds, as its `Timer` has it. */
  duration: number;
  /** Where the timer's own screen is, for a "Go to" link. */
  href?: string | undefined;
  /** Called once when this timer finishes. `event.first` says whether this view owns the alert; when a Timer shares it, that Timer owns it instead. */
  onDone?: ((event: TimerDoneEvent) => void) | undefined;
}
```
