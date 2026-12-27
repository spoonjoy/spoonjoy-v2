# markPicturesReady

Generated from the source beside it and installed with it, so the two match.

Marks pictures the app has already loaded and decoded as ready, so an `Avatar` with the same `src` draws the picture on its first frame instead of its initials. An image that is not loaded, or failed, is skipped. Give it images whose `src` attribute is the exact string you pass `Avatar` as `src`.

```tsx
import { markPicturesReady } from "@/lib/ouro/avatar-pictures";

const image = new Image();
image.src = "/people/ana.jpg";
await image.decode();
markPicturesReady([image]);
// <Avatar name="Ana Lind" src="/people/ana.jpg" /> now draws the picture on its first frame.
```

Use it after warming pictures ahead of time, such as in a list's preload. Without it, an avatar whose picture the browser holds may still draw its initials first.

Parameters (* is required):
- images*: Iterable<HTMLImageElement>

Returns `void`.
