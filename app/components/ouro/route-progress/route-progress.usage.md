# RouteProgress

Generated from the source beside it and installed with it, so the two match.

The thin bar across the top of the screen while the app loads the next page or submits a form, so a click that waits on the server never feels frozen: one global affordance instead of a pending state on every action. Once `active` has held for 150ms the bar fades in, and screen readers hear "Loading" once; a faster navigation shows and says nothing. While it shows, it creeps toward 90% of the width, more slowly the nearer it gets; when `active` turns false it fills to the end and fades out. With reduced motion it is the whole width from the start and only fades.

```tsx
import { RouteProgress } from "@/components/ouro/route-progress/route-progress";

// React Router, in the root route:
const navigation = useNavigation();
<RouteProgress active={navigation.state !== "idle"} />
```

- Use `Progress` instead for a task whose amount is known, `Spinner` inside the control that is busy, and `Button`'s `loading` for the one action a person just took.

Render it once, in the root layout, with your router's navigation state.

Props (* is required):
- active*: boolean. Whether a navigation or a form submission is under way: in React Router, `useNavigation().state !== "idle"`; in Next.js, the pending state of `useTransition` around `router.push`.
- className: string. Layout only: rarely needed, since the bar places itself at the top of the screen. Appearance classes warn in development.
- label: string = "Loading". What screen readers hear when a navigation starts.
- ref: Ref<HTMLDivElement>. Reaches the root, the status region.
