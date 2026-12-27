# ShowMore

Generated from the source beside it and installed with it, so the two match.

"Show more" for a long list or a long text. It cuts a list to its first items, clamps text to a number of lines, folds content of any kind (a long post with pictures) to a height on a hard edge, or grows a list a page at a time from the server, and moves focus to the first newly shown item, so keyboard and screen reader users land on what they asked for. A list that loads more also says how many items now show. The button names what it folds (`aria-controls`) and, unless it loads more, says whether it is open (`aria-expanded`).

```tsx
import { ShowMore } from "@/components/ouro/collapsible/show-more";

<ShowMore items={reviews.map((review) => <Review key={review.id} {...review} />)} initialCount={3} />
<ShowMore lines={3}>{recipe.description}</ShowMore>
<ShowMore maxHeight={180}><Post body={post.body} /></ShowMore>
<ShowMore maxHeight={180} minHidden={48}><Post body={post.body} /></ShowMore>
<ShowMore items={rows} hasMore={Boolean(nextCursor)} loading={loading} onShowMore={loadNext} href={nextHref} />
<ShowMore lines={3} open={open} onOpenChange={setOpen}>{recipe.description}</ShowMore>
```

- Use `Collapsible` instead to hide a whole section behind its title.
- Use `Pagination` instead when people need to jump to a page or share its URL.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-6`). Text classes go on a parent so the items inherit them.
- measureKey: string | number. A stable name for what this shows (a message id), for `lines` and `maxHeight`. A row that mounts again with the same key starts from its last measured fit, so it does not mount folded and then unfold. Without it, a mount measures afresh. The browser still measures and corrects it, so a changed width costs one write. With `maxHeight` and no key, content inside an element marked `data-ouro-fold-pending` is not measured: the host that marks it measures the fold itself, and a key that arrives later measures it.
- ref: Ref<HTMLDivElement>. Reaches the rendered element.
- showMoreLabel: string = "Show more". The button's text while there is more to show. Translate it here.

And the props of exactly one of these; mixing them is a type error.

Height. Long content of any kind folded to `maxHeight` pixels on a hard edge, with "Show more" and "Show less".
- children*: ReactNode. The content: rich text, pictures, cards. Screen readers always read all of it, and moving keyboard focus into the folded part unfolds it, so nothing focusable is out of sight. Mark a paragraph of plain text that the fold cuts with `data-ouro-fold-clamp`, and set `--ouro-fold-lines` on it to the number of its lines that show: while folded, it ends on those lines with an ellipsis instead of a line cut in half, and unfolded it shows whole again.
- estimate: ShowMoreEstimate. Not read: ShowMore does not guess whether content is longer than its fold, so this changes nothing. Kept so an app that passes it still compiles.
- maxHeight*: number. How tall the content shows while folded, in CSS pixels, cut on a hard edge. Without `minHidden`, content at most a fifth taller shows whole, since a button that reveals a line or two helps nobody. The button appears only when the content is folded.
- minHidden: number. How many CSS pixels must be hidden before ShowMore folds: content up to `maxHeight` plus this shows whole, with no button. Set it to the height of what is worth a button, such as two lines of the content's text. Without it, content up to a fifth taller than `maxHeight` shows whole.
- onOpenChange: ((open: boolean) => void). Called with the new state when the button is pressed, or when keyboard focus moving below a `maxHeight` fold unfolds it, whether or not `open` is set.
- open: boolean. Whether the content shows in full. With it, the app owns the state: "Show more" and "Show less" ask for the change through `onOpenChange`, and nothing changes until the app sets `open`. Without it, ShowMore keeps its own state, starting folded.
- showLessLabel: string = "Show less". The button's text while everything shows. Translate it here.

Items. A list cut to its first `initialCount` items, with "Show more" and "Show less".
- initialCount: number = 5. How many items show while collapsed.
- items*: readonly ReactNode[]. Every item, in order. Each renders in its own list item; give elements a `key`. With `onShowMore`, append each new page here.
- onOpenChange: ((open: boolean) => void). Called with the new state when the button is pressed, or when keyboard focus moving below a `maxHeight` fold unfolds it, whether or not `open` is set.
- open: boolean. Whether the content shows in full. With it, the app owns the state: "Show more" and "Show less" ask for the change through `onOpenChange`, and nothing changes until the app sets `open`. Without it, ShowMore keeps its own state, starting folded.
- ordered: boolean = false (`<ul>`). Renders an `<ol>`, for a ranked or numbered list.
- showLessLabel: string = "Show less". The button's text while everything shows. Translate it here.

Lines. Long text clamped to `lines` lines, with "Show more" and "Show less".
- children*: ReactNode. The text. Screen readers always read all of it.
- estimate: ShowMoreEstimate. Not read: ShowMore does not guess whether content is longer than its fold, so this changes nothing. Kept so an app that passes it still compiles.
- lines*: number. How many lines show while collapsed. The button appears only when the text is longer.
- onOpenChange: ((open: boolean) => void). Called with the new state when the button is pressed, or when keyboard focus moving below a `maxHeight` fold unfolds it, whether or not `open` is set.
- open: boolean. Whether the content shows in full. With it, the app owns the state: "Show more" and "Show less" ask for the change through `onOpenChange`, and nothing changes until the app sets `open`. Without it, ShowMore keeps its own state, starting folded.
- showLessLabel: string = "Show less". The button's text while everything shows. Translate it here.

Load. A list the server grows a page at a time: "Show more" asks for the next page and appends it.
- hasMore*: boolean. Whether there is another page. Without one, the button goes away.
- href: string. The next page's URL, so the button is a link that works before JavaScript loads. With JavaScript, pressing it calls `onShowMore` instead.
- items*: readonly ReactNode[]. Every item, in order. Each renders in its own list item; give elements a `key`. With `onShowMore`, append each new page here.
- loadedLabel: ((count: number) => string) = (count) => `Showing ${count} items`. What screen readers hear after each page, from the number of items now shown. Name the items and translate it here: `` (count) => `Showing ${count} recipes` ``.
- loading: boolean. Shows the button as busy, and keeps it from asking twice.
- loadingLabel: string = "Loading". What screen readers hear when loading starts. Translate it here.
- noMoreLabel: string = "No more items". What screen readers hear when a page comes back empty and there is no more. Translate it here.
- onShowMore*: () => void. Asks for the next page. The button is busy while `loading`, and focus moves to the first new item when it arrives.
- ordered: boolean = false (`<ul>`). Renders an `<ol>`, for a ranked or numbered list.

```ts
interface ShowMoreEstimate {
  /** Its plain text. Not read. */
  text?: string | undefined;
  /** The CSS pixels its pictures and cards take. Not read. */
  height?: number | undefined;
}
```
