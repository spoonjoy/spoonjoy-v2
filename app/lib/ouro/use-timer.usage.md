# useTimer

Generated from the source beside it and installed with it, so the two match.

A countdown timer that keeps time by the clock, not by ticks, so it stays right in a background tab, across a reload (with `timerId`) and when the screen sleeps. It re-renders four times a second while it runs, and calls `onDone` once at zero. Every `useTimer`, `Timer` and `TimerTray` with the same `timerId` shares one timer, in this tab and in others.

```tsx
import { useTimer } from "@/lib/ouro/use-timer";

const timer = useTimer({ duration: 600, timerId: "pasta", onDone: () => chime() });
<Button onClick={timer.start}>Start</Button>
<p>{formatDuration(timer.remaining)}</p>
```

- Use `Timer` instead for the whole control (the time, Start, Pause and the alert), and this hook for a timer of your own design.

Parameters (* is required):
- { duration, timerId, onDone, fallback }*: TimerOptions

Returns `TimerControls`.

```ts
interface TimerControls {
  status: TimerStatus;
  /** Whole seconds left, rounded up: the full duration before it starts, 0 once it is done. */
  remaining: number;
  /** The timer's length in seconds, as it was started. */
  duration: number;
  /** When it reached zero, or `null` until it does. */
  endedAt: number | null;
  /** Starts from the full duration, from any status. */
  start: () => void;
  /** Stops a running timer where it is. */
  pause: () => void;
  /** Carries a paused timer on from where it stopped. */
  resume: () => void;
  /** Cancels or dismisses the timer: back to `idle` at the full duration, and forgotten. */
  reset: () => void;
}
interface TimerDoneEvent {
  /** When it reached zero, in milliseconds since the epoch: in the past when the page was closed at the time. */
  endedAt: number;
  /** Whether this `useTimer` is the one on the page that should sound the alert: the first with the timer's `timerId` to hear it, not counting `fallback` ones unless only those are mounted. */
  first: boolean;
}
interface TimerOptions {
  /** How long the timer runs, in seconds. */
  duration: number;
  /** Keeps the timer in `localStorage` under this name, so it carries on through a reload and a closed tab, and shares it with every `useTimer`, `Timer` and `TimerTray` given the same `timerId`, in this tab and in others. */
  timerId?: string | undefined;
  /** Called once when the timer reaches zero, including when it ended while the page was closed. */
  onDone?: ((event: TimerDoneEvent) => void) | undefined;
  /** For a view that watches a timer shown elsewhere, as `TimerTray` does: its `onDone` hears `first: true` only while no `useTimer` without `fallback` shares the timer. */
  fallback?: boolean | undefined;
}
type TimerStatus = "idle" | "running" | "paused" | "done";
```

# formatDuration

Seconds as a clock reads them: `9:05`, or `1:02:03` from an hour up.

```tsx
import { formatDuration } from "@/lib/ouro/use-timer";

formatDuration(545); // "9:05"
```

Parameters (* is required):
- seconds*: number

Returns `string`.

# resetTimer

Cancels or dismisses a timer by its timerId, including when its screen is not mounted. Mounted readers return to idle. A false return means `localStorage` threw when it removed the timer (storage the browser blocks), so a reload brings it back; mounted state still resets.

```tsx
import { resetTimer } from "@/lib/ouro/use-timer";

resetTimer("pasta");
```

Parameters (* is required):
- timerId*: string

Returns `boolean`.

# restoreTimer

Imports a saved countdown, leaving an existing native timer intact. A false return means storage is unavailable: keep the original saved data. When a write fails, mounted readers still receive the import in memory. An unreadable store is left untouched. Invalid state throws before changing the timer.

```tsx
import { restoreTimer } from "@/lib/ouro/use-timer";

restoreTimer("pasta", { status: "paused", duration: 600, remainingMs: 120000 });
```

Parameters (* is required):
- timerId*: string
- state*: TimerState

Returns `boolean`.

```ts
type TimerState =
  | { status: "running"; duration: number; endsAt: number }
  | { status: "paused"; duration: number; remainingMs: number }
  | { status: "done"; duration: number; endedAt: number };
```
