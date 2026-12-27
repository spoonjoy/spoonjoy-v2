# AspectRatio

Generated from the source beside it and installed with it, so the two match.

A frame that keeps an image, video or map at a fixed shape while its width follows the layout, so the page does not jump when the media loads. The media fills it and is cropped to fit.

```tsx
import { AspectRatio } from "@/components/ouro/aspect-ratio/aspect-ratio";

<AspectRatio ratio={16 / 9}>
  <img src={recipe.coverUrl} alt={recipe.title} />
</AspectRatio>
```

- Use `Card` with `media` instead for a photo at the top of a card (put the AspectRatio in `media`), and `Item` with `media` for a thumbnail beside a row's title.

Props (* is required):
- children*: ReactNode. The media: one `<img>`, `<video>`, `<iframe>` or element, which fills the frame. Give an image `alt` text, or `alt=""` when it is decoration.
- className: string. Layout only: width, margins, grid placement (`w-40`). Appearance classes warn in development; put the frame in a `Card` for rounded corners.
- fit: "cover" | "contain" = "cover". How an image or video fills the frame: `cover` crops it to fill, `contain` shows all of it with bars.
- ratio*: number. Width divided by height, as a number: `16 / 9` for video, `4 / 3` for a photo, `1` for a square. The frame is as wide as its container and this much shorter.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
