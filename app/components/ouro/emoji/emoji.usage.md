# Emoji

Generated from the source beside it and installed with it, so the two match.

One emoji from an image catalogue, drawn as an `<img>` the size of the text around it, named by its `alt` (the emoji's name). An animated emoji shows its still image until it plays: while the mouse is on it or on the button around it, or that button has focus, or while `play` says so. Its animation is fetched once the still image has loaded, at low priority, so the first play starts at once; not for a still given `fetchPriority="low"`, nor while the browser asks to save data. With reduced motion it always shows the still image, and the animation is not fetched.

```tsx
import { Emoji } from "@/components/ouro/emoji/emoji";

<Emoji item={party} />
<Emoji item={party} placeholder="/emoji/waiting.svg" />
<Button variant="plain" aria-label="Party popper"><Emoji item={party} alt="" /></Button>
```

- Use `EmojiText` instead to draw the emoji in a message's text, and an emoji character for an app that uses the platform's emoji font.

Props (* is required):
- alt: string = the emoji's `name`. The image's text alternative.
- className: string. Layout only: margins, and a size other than the text's (`size-8`). Appearance classes warn in development.
- item*: EmojiItem. The emoji to draw, from the app's catalogue.
- placeholder: string | ReactElement. Shows in the emoji's place until its picture has loaded and decoded: an image's address, or an element (centred in the emoji's box, which it does not change). The picture then fades in over it, at once with reduced motion (the device's setting, or OuroProvider's `motion`). The placeholder is hidden from screen readers, so the emoji keeps its name, and a picture that fails to load or decode leaves it showing. It shows again for a new picture (another emoji, tone or `src`), not while an animated emoji plays. With it, the `<img>` sits in a `<span>` that takes `className`.
- play: boolean. Plays an animated emoji now (`true`) or keeps it still (`false`). Without it, the emoji plays while the mouse is on it or on the button, link or option around it, or that has focus. Reduced motion keeps it still whatever this says.
- ref: Ref<HTMLImageElement>. The `<img>`.
- skinTone: "default" | "light" | "medium-light" | "medium" | "medium-dark" | "dark" = "default". The skin tone to draw it in, for an emoji with `skinTones`.

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface EmojiFilmstrip {
  /** The filmstrip image's address. */
  src: string;
  /** Frames a second. */
  fps: number;
}
interface EmojiItem {
  /** Identifies the emoji, unique in the catalogue: `"party"`. Reactions, recents and `:id:` tokens use it. */
  id: string;
  /** Its name, which is the image's `alt`, what screen readers hear and what the search matches first: `"Party popper"`. */
  name: string;
  /** The still image's address. It shows whenever the emoji is not playing, and always with reduced motion. */
  src: string;
  /** Sizes of the still image for sharper screens, as `<img srcset>`: `"party-2x.png 2x"`. */
  srcSet?: string | undefined;
  /** An animated image (GIF, animated WebP or PNG), which plays while the pointer is on the emoji or on the button around it, or that button has focus. With reduced motion it never plays. */
  animatedSrc?: string | undefined;
  /** The animation as a filmstrip, square frames stacked top to bottom in one image, for an emoji without `animatedSrc`: while the emoji plays, it steps through the frames at `fps`; otherwise, and always with reduced motion, `src` shows. */
  filmstrip?: EmojiFilmstrip | undefined;
  /** The still image's width in pixels, given to the `<img>` so the page keeps its shape while it loads. It shows at the text's size. */
  width?: number | undefined;
  /** The still image's height in pixels, as `width`. */
  height?: number | undefined;
  /** Short names typed between colons, without them: `["party", "tada"]`. The first makes the emoji's token, `:party:`. */
  shortcodes?: readonly string[] | undefined;
  /** More words the search matches: `["celebrate", "hooray"]`. */
  keywords?: readonly string[] | undefined;
  /** The emoji as plain text, such as its Unicode character (`"🎉"`), for places an image cannot go (a copied message, a notification). `EmojiText` finds it in messages and draws the image; Ouro never draws it as text. */
  text?: string | undefined;
  /** It is the organization's or app's own emoji rather than one of the standard set. Ouro draws it the same; apps can label or treat it apart. */
  custom?: boolean | undefined;
  /** The emoji in Unicode's five skin tones, light to dark; leave it out for an emoji without tones. */
  skinTones?: readonly EmojiItemTone[] | undefined;
}
interface EmojiItemTone {
  /** Identifies the emoji in this tone, unique in the catalogue: `"thumbs-up-tone3"`. Reactions and tokens use it. */
  id: string;
  /** The still image's address. */
  src: string;
  /** Sizes of the still image for sharper screens, as `<img srcset>`: `"wave-2x.png 2x"`. */
  srcSet?: string | undefined;
  /** An animated image (GIF, animated WebP or PNG), shown while the emoji plays; the still one shows otherwise. */
  animatedSrc?: string | undefined;
  /** The animation as a filmstrip of square frames, played while the emoji plays, for a tone without `animatedSrc`. */
  filmstrip?: EmojiFilmstrip | undefined;
  /** The emoji in this tone as text (`"👍🏽"`), which `EmojiText` finds in messages; Ouro never draws it as text. */
  text?: string | undefined;
}
```

# EmojiText

A message's text with its emoji drawn from an image catalogue: each token (`:party:`, an emoji's first shortcode or else its id, as `EmojiPicker` and `Autocomplete` put into a `Composer`) and each emoji's `text` the catalogue lists becomes the emoji's image, which screen readers hear by name. A token the catalogue does not know stays as typed. `enlarge` shows a message of only emoji large. When items share a text, the first item listing it wins.

```tsx
import { EmojiText } from "@/components/ouro/emoji/emoji";

<Message author={author} time={sentAt}>
  <EmojiText text={message.body} catalogue={catalogue} enlarge />
</Message>
```

- Use `Emoji` instead for a single emoji outside text, and plain text for an app that uses the platform's emoji font.

Props (* is required):
- catalogue*: EmojiCatalogue. The emoji to draw, which the app supplies.
- className: string. Layout only: margins, width (`mt-1`). Appearance classes warn in development.
- enlarge: boolean. Draws emoji that stand alone, up to three with nothing else but spaces, at more than twice the size, as chat apps show a message of only emoji.
- ref: Ref<HTMLSpanElement>. The `<span>`.
- text*: string. The text, with emoji as tokens (`:party:`, `:thumbs-up-tone3:`) or as the text the catalogue lists (`"🎉"`).

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.

```ts
interface EmojiCatalogue {
  /** Names this set of emoji, for an app that makes a new catalogue object, emoji and all, each time it draws: catalogues with the same id share one index of their emoji, so change it when the emoji change (`"contoso-2026-11"`), an emoji edited in place included. */
  id?: string | undefined;
  /** The categories, in the order they show. An emoji in more than one counts once, by its id. */
  categories: readonly EmojiCatalogueCategory[];
}
interface EmojiCatalogueCategory {
  /** Identifies the category, unique in the catalogue: `"people"`, `"custom"`. */
  id: string;
  /** Its name, shown as its heading and read for its button: `"People"`, or the organization's name for its custom emoji. */
  label: string;
  /** What its button in a picker's category bar shows: an icon element. Defaults to its first emoji's image. */
  icon?: ReactNode;
  /** Its emoji, in the order they show. */
  items: readonly EmojiItem[];
}
interface EmojiFilmstrip {
  /** The filmstrip image's address. */
  src: string;
  /** Frames a second. */
  fps: number;
}
interface EmojiItem {
  /** Identifies the emoji, unique in the catalogue: `"party"`. Reactions, recents and `:id:` tokens use it. */
  id: string;
  /** Its name, which is the image's `alt`, what screen readers hear and what the search matches first: `"Party popper"`. */
  name: string;
  /** The still image's address. It shows whenever the emoji is not playing, and always with reduced motion. */
  src: string;
  /** Sizes of the still image for sharper screens, as `<img srcset>`: `"party-2x.png 2x"`. */
  srcSet?: string | undefined;
  /** An animated image (GIF, animated WebP or PNG), which plays while the pointer is on the emoji or on the button around it, or that button has focus. With reduced motion it never plays. */
  animatedSrc?: string | undefined;
  /** The animation as a filmstrip, square frames stacked top to bottom in one image, for an emoji without `animatedSrc`: while the emoji plays, it steps through the frames at `fps`; otherwise, and always with reduced motion, `src` shows. */
  filmstrip?: EmojiFilmstrip | undefined;
  /** The still image's width in pixels, given to the `<img>` so the page keeps its shape while it loads. It shows at the text's size. */
  width?: number | undefined;
  /** The still image's height in pixels, as `width`. */
  height?: number | undefined;
  /** Short names typed between colons, without them: `["party", "tada"]`. The first makes the emoji's token, `:party:`. */
  shortcodes?: readonly string[] | undefined;
  /** More words the search matches: `["celebrate", "hooray"]`. */
  keywords?: readonly string[] | undefined;
  /** The emoji as plain text, such as its Unicode character (`"🎉"`), for places an image cannot go (a copied message, a notification). `EmojiText` finds it in messages and draws the image; Ouro never draws it as text. */
  text?: string | undefined;
  /** It is the organization's or app's own emoji rather than one of the standard set. Ouro draws it the same; apps can label or treat it apart. */
  custom?: boolean | undefined;
  /** The emoji in Unicode's five skin tones, light to dark; leave it out for an emoji without tones. */
  skinTones?: readonly EmojiItemTone[] | undefined;
}
interface EmojiItemTone {
  /** Identifies the emoji in this tone, unique in the catalogue: `"thumbs-up-tone3"`. Reactions and tokens use it. */
  id: string;
  /** The still image's address. */
  src: string;
  /** Sizes of the still image for sharper screens, as `<img srcset>`: `"wave-2x.png 2x"`. */
  srcSet?: string | undefined;
  /** An animated image (GIF, animated WebP or PNG), shown while the emoji plays; the still one shows otherwise. */
  animatedSrc?: string | undefined;
  /** The animation as a filmstrip of square frames, played while the emoji plays, for a tone without `animatedSrc`. */
  filmstrip?: EmojiFilmstrip | undefined;
  /** The emoji in this tone as text (`"👍🏽"`), which `EmojiText` finds in messages; Ouro never draws it as text. */
  text?: string | undefined;
}
```
