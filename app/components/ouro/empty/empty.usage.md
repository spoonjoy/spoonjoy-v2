# Empty

Generated from the source beside it and installed with it, so the two match.

What a list, search or page shows when it has nothing in it: an icon, a title that says what is empty, a sentence on what to do, and the action that does it.

```tsx
import { Empty } from "@/components/ouro/empty/empty";

<Empty
  icon={<BookIcon />}
  title="No recipes yet"
  description="Start by creating your first recipe."
  action={<Button href="/recipes/new">Create recipe</Button>}
/>
```

- Use `Alert` instead for an error or a warning, `Skeleton` while the content is still loading, and `Moment` for a state with art of its own, a first run, a success that celebrates, or one the person can dismiss.

Signed out, show the way in (a "You're signed out" title and a Sign in action) instead of the empty state a signed-in person would see, which tells a signed-out person nothing is wrong. Mark the app's shell `data-ouro-session="signed-out"` and Ouro check's `signed-out-empty` fails an Empty, or words that say there is nothing, under it, unless the Empty holds the way in: `<Empty title="You're signed out" action={<Button>Sign in</Button>} />` passes.

Props (* is required):
- action: ReactNode. The way out, usually one `Button`: `action={<Button href="/recipes/new">Create recipe</Button>}`.
- align: "start" | "center" = "center". `center` centers everything, for a page or panel; `start` lines it up with the text around it (flush with it when `variant="plain"`, with no room at its sides).
- children: ReactNode. Anything else under the description, such as a search field.
- className: string. Layout only: margins, width (a `max-w-` class holds the whole Empty to a column), grid placement (`mt-6`). Appearance classes warn in development; use `variant`.
- description: ReactNode. What the person can do about it, in a sentence: "Start by creating your first recipe."
- headingLevel: 2 | 3 | 4 | 5 | 6 = 3. The title's heading level. Pick the level below the section the Empty sits in.
- icon: ReactNode. A decorative icon above the title, in a muted circle. Hidden from screen readers.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- title*: string. What is empty, as a short heading: "No recipes yet". Required, because it is what a screen reader finds.
- variant: "outline" | "plain" = "outline". `outline` draws a dashed border around the empty area; `plain` has none, for an Empty inside a `Card` or a list that already has an edge.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
