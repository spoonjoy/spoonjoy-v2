# buzz

Generated from the source beside it and installed with it, so the two match.

Vibrates the device in a short alert pattern, where it can (most Android phones; not iOS or desktops). Returns whether it did. Call it with `chime()`, so a phone on silent still gets the alert.

```tsx
import { buzz } from "@/lib/ouro/feedback";

buzz();
```

Returns `boolean`.

# chime

Plays a short alert, three soft tones, for something that just finished: a timer at zero. It resolves `true` once the tones are scheduled and `false` when the browser has no Web Audio or keeps the page silent (no interaction yet), so the caller can rely on what shows on screen instead. It settles within about 300 ms even when the browser never lets sound start, and a context it made for itself is always closed. It never throws. Pair it with `buzz()` for phones on silent.

```tsx
import { chime } from "@/lib/ouro/feedback";

const played = await chime({ context });
```

- Use `toast()` instead to tell the person something in words; a chime only draws their attention back to the screen.

Parameters (* is required):
- { context }: ChimeOptions = {}

Returns `Promise<boolean>`.

```ts
interface ChimeOptions {
  /** The audio context to play on, from `createChimeContext()` in a click handler. */
  context?: AudioContext | null | undefined;
}
```

# createChimeContext

Makes an audio context for `chime`, or returns `null` where the browser has no Web Audio. Call it from a click or key handler, where browsers allow sound to start, and pass it to every later `chime`.

```tsx
import { createChimeContext } from "@/lib/ouro/feedback";

const context = useRef<AudioContext | null>(null);
const start = () => {
  context.current ??= createChimeContext();
  timer.start();
};
```

Returns `AudioContext | null`.
