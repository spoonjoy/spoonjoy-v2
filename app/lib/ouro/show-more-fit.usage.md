# seedShowMoreHeightFit

Generated from the source beside it and installed with it, so the two match.

Records an answer a caller already measured for a height-folded ShowMore with this `measureKey`, `maxHeight` and `minHidden`, so a ShowMore that mounts with that key, or receives it, renders the answer in its first commit and leaves out its own first read. `box` is the content's measured width and height; the observer's first report of the same size is not read again, and a report of another size is.

```tsx
import { seedShowMoreHeightFit } from "@/lib/ouro/show-more-fit";

seedShowMoreHeightFit(message.id, 180, undefined, true, { w: 360, h: 420 });
```

Parameters (* is required):
- measureKey*: string | number | undefined
- maxHeight*: number
- minHidden*: number | undefined
- fit*: boolean
- box: { w: number; h: number }

Returns `void`.
