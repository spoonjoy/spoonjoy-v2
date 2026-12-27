# Celebrate

Generated from the source beside it and installed with it, so the two match.

A small moment of celebration for something the person finished: confetti bursts from a badge with the message ("List cleared") and screen readers hear the message once. The confetti stays inside Celebrate's own box and never flies over what is around it: give it room with layout classes (`h-24 w-full`) for a wider burst. The message waits about 1.5 s to leave time for the triggering control's announcement; this does not detect when a screen reader finishes speaking. With reduced motion nothing flies: the badge only fades in.

```tsx
import { Celebrate } from "@/components/ouro/celebrate/celebrate";

<Celebrate show={items.every((item) => item.checked)} message="List cleared" />
```

- Use `toast()` instead to confirm an everyday action (saved, sent), and `Alert` for a message that should stay.

Under `OuroProvider`'s `quiet`, for people who want less, only the message shows and is heard: no confetti.

Props (* is required):
- cap: CelebrateCap | readonly CelebrateCap[]. How often the confetti may burst: at most `times` times `per` day, week, 30-day month or ever, counted in `localStorage` under `capKey` (or the cap's own `key`). Pass several to hold to all of them, such as once per conversation and three times a day across the app: `` cap={[{ times: 1, per: "ever", key: `cleared:${id}` }, { times: 3, per: "day", key: "celebrations" }]} ``. Past a cap the message still shows and is heard, with no confetti. `Moment` counts under the same keys, so the two can share a cap.
- capKey: string. The key a cap without its own `key` counts under, such as "list-cleared". Falls back to `id`.
- className: string. Layout only: placement (`mx-auto`, `mt-4`). Appearance classes warn in development.
- hideMessage: boolean. Speaks the message without showing the badge, for a screen that already says it. The confetti still bursts.
- message*: string. What was achieved, in a few words: "List cleared", "Steps done". Shown in a badge and spoken.
- ref: Ref<HTMLSpanElement>. Reaches the rendered element.
- show*: boolean. Whether the moment is happening. When it turns `true`, confetti bursts from the message and screen readers hear the message, once; set it back to `false` to clear it, and to `true` again for another burst.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface CelebrateCap {
  times: number;
  per: CelebrationPeriod;
  key?: string | undefined;
}
type CelebrationPeriod = "day" | "week" | "month" | "ever";
```
