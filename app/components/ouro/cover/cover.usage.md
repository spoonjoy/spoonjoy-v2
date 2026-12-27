# Cover

Generated from the source beside it and installed with it, so the two match.

A thing's cover: its picture, or, without one, the first letter of its title in the theme's heading font on a solid tint of the muted color toward the primary. Use it beside a recipe, a book or an album in a list row, on a card, or at full width as a page's hero. A theme sets the fill with `--ouro-cover-from`, and the letter's color with `--ouro-cover-ink`.

```tsx
import { Cover } from "@/components/ouro/cover/cover";

<Cover title="Lemon rice" src={recipe.coverUrl} />
```

- Use `Avatar` instead for a person or an account, and `AspectRatio` instead for a picture that always has one.

Props (* is required):
- alt: string = "". What the cover shows, for a screen reader. Leave it out where the title is already beside the cover, as in a list row: the cover is then decoration.
- className: string. Layout only: margins, aspect for `size="fill"` (`aspect-video`). Appearance classes warn in development.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- shape: "square" | "rounded" = "rounded". `rounded` (the theme's lg corner) or `square`, for a cover that runs to the edges of its slot, such as a page's hero on a phone.
- size: "sm" | "md" | "lg" | "fill" = "md". How big the cover is: `sm` (40px) for a dense row, `md` (56px) for a list row, `lg` (96px) for a card, and `fill`, as wide as its container, for a page's hero (set its aspect with `className`, such as `aspect-video`).
- src: string. The picture's address. Without it, or when it fails to load, the cover is the title's initial on a tinted tile.
- title*: string. What the cover belongs to: "Lemon rice". Without a picture, its first letter is the tile's mark. Required, so a tile without a picture still has a letter.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
