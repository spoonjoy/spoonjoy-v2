# CodeBlock

Generated from the source beside it and installed with it, so the two match.

Code or a command on a muted surface in the theme's monospace font, with a caption and a button that copies it. The code shows exactly as given and scrolls sideways rather than wrapping (unless `wrap`), scrolling sideways where a long line goes on, and the block becomes a tab stop while it overflows, so a keyboard can scroll it. Copying says "Copied" to screen readers.

```tsx
import { CodeBlock } from "@/components/ouro/code-block/code-block";

<CodeBlock language="bash" code="npx shadcn@latest add button" />
<CodeBlock title="vite.config.ts" code={config} className="max-h-80" />
<CodeBlock language="ansi" title="What I saw" code={capture} copy={false} wrap />
```

- Use `Kbd` instead for a key or shortcut in a sentence, `<code>` for a short name in running text, and `CopyButton` for one value without a block around it.

It does not color code; to highlight it, set colors on the `data-language` block from a highlighter of your own, or pass highlighted code to your own `<pre>`. Terminal output is the exception: with `language="ansi"`, its escape codes color and dim it, on the server too. With `catalogue`, the emoji characters in the code show as an image catalogue's pictures.

Props (* is required):
- catalogue: EmojiCatalogue. An image emoji catalogue: emoji characters in the code that it lists show as its pictures, 1em square, over the characters themselves, which stay in place unseen. The lines keep their length and wrapping, and copying or selecting gives the code's own characters. `:shortcode:` text stays text, since in code it means something else.
- className: string. Layout only: margins, width, a maximum height that scrolls (`max-h-80`). Appearance classes warn in development.
- code*: string. The code, as plain text. It shows exactly as given, whitespace and all, and is what the copy button copies. Terminal output with escape codes takes `language="ansi"`.
- copy: boolean = true. The copy button in the bar above the code. Turn it off for code nobody should paste, such as output.
- copyLabel: string = "Copy code". The copy button's name for screen readers.
- language: string. The language, shown in the block's caption when there is no `title` and set as `data-language` on the block for a highlighter of your own: `language="bash"`. `language="ansi"` reads `code` as terminal output, such as `tmux capture-pane -e` gives: its escape codes style the text instead of showing. Bold, dim, italic, underline, strikethrough and the 16 basic and bright foreground colors show, in colors mixed from the theme so they keep their contrast in light and dark; dim text is the theme's muted text color. Every other escape code is dropped, and copying gives the text without them.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- title: ReactNode. A caption above the code, such as its file name: `title="vite.config.ts"`.
- wrap: boolean. Wraps long lines instead of scrolling them sideways. Scrolling keeps code as written, so leave it off for code and turn it on for prose-like text such as a long command.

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
