export { firstCharacter };

let characters: Intl.Segmenter | undefined;

/**
 * The first character of `text` as a reader sees it, or "" for empty text. A flag, a family, a skin-toned emoji or an
 * accented letter is several code points and one character, so taking the first code point draws a piece of it.
 *
 * Internal: Ouro UI components use it for initials; apps don't need to.
 *
 * @example
 * firstCharacter("👩‍🍳 Ana"); // "👩‍🍳"
 */
function firstCharacter(text: string): string {
  // Most names start with two plain characters. They need no segmenter, which is slow to build.
  if (/^[ -~](?![^ -~])/.test(text)) return text[0]!;
  // Stryker disable next-line ObjectLiteral: grapheme is Intl.Segmenter's default granularity, named here for the reader.
  characters ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of characters.segment(text)) return segment;
  return "";
}
