# Timer

Generated from the source beside it and installed with it, so the two match.

A countdown timer with its own controls: the time left in large numbers, Start, then Pause and Cancel, Resume when paused, and at zero "Time's up" with Dismiss and Restart. It keeps time by the clock, so it stays right in a background tab and, with `timerId`, across a reload. At zero it chimes and vibrates (unless `silent`), again every 2.5 seconds until stopped with `alert="repeat"`, and screen readers hear "Pasta: Time's up" once; the time itself is a `timer` region, read when the person asks rather than every second.

```tsx
import { Timer } from "@/components/ouro/timer/timer";

<Timer label="Pasta" duration={600} timerId="pasta" />
<Timer label="Roast" duration={5400} timerId="roast" alert="repeat" />
```

- Use `Progress` instead for how far a task has got, and `useTimer` for a timer of your own design.

Give timers that should outlive their screen a `timerId` and list them in a `TimerTray`, so a person who moves on can still see and stop them.

Props (* is required):
- alert: "once" | "repeat" = "once". How it sounds when the time is up. `once` chimes and vibrates once. `repeat` chimes and vibrates again every 2.5 seconds, for a timer that may finish while the person is across the room, until they dismiss, restart or cancel it (here, in a `TimerTray` or in any view with its `timerId`) or `repeatFor` seconds pass. Either way screen readers hear "Time's up" once, and `silent` keeps it quiet.
- className: string. Layout only: margins, width (`mt-6`). Appearance classes warn in development.
- duration*: number. How long it runs, in seconds: `duration={600}`.
- hint: string. Optional instruction shown in place of the label caption while the timer is idle, such as "Tap to start or check both". `label` still names the timer for screen readers, `TimerTray` entries and done alerts, and returns as the caption once the timer starts.
- label*: string. What the timer is for, shown as its caption (unless `hint` is shown while idle) and naming it for screen readers and done alerts: "Pasta", "Break".
- labels: TimerLabels. The words it shows and says, for apps in other languages.
- onDone: ((event: TimerDoneEvent) => void). Called once when the timer reaches zero, including when it ended while the page was closed.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- repeatFor: number = 120. With `alert="repeat"`, how long it keeps sounding, in seconds from when the time was up, unless stopped. A value that is not finite and above 0 is taken as 120, and development warns. The alert also stops once no view of the timer (a `Timer` or a `TimerTray` row with its `timerId`) is left on the page.
- silent: boolean. No chime and no vibration at zero; it still shows and says that the time is up.
- size: "md" | "lg" = "md". How large the time is: `md` beside other content, `lg` as a screen's focus.
- timerId: string. Keeps the timer through a reload and a closed tab, and shares it with a `TimerTray` and every other `Timer` or `useTimer` given the same `timerId`. Without it the timer ends with the component. (`id` is the element's, as on any `<div>`.)
- variant: "plain" | "ring" = "plain". How it is drawn. `plain` is the time over its buttons. `ring` sets the time, in light figures, and its Start, Pause or Resume inside a ring whose arc shows the time left, for a screen where the timer is the focus, such as a cooking step; Cancel or Restart sits under the ring.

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
```
