export { holdLastWords };

import type { ReactNode } from "react";
import { oneText } from "~/lib/ouro/one-text";

/** The space before a long last word, after a word that fits beside it in a narrow box, in a text long enough to wrap on a phone. */
const LAST_TWO = /(.{14}\s\S{1,12}) (?=\S{7,14}\s*$)/;

/**
 * The same text with a no-break space before a long last word, so it doesn't end on that word alone, which Chromium's
 * `text-wrap: pretty` allows. A short text, a short last word, a pair too long for a narrow box and a text with an element in
 * it come back as they are.
 *
 * @claim "The same text with a no-break space before a long last word, so it doesn't end on that word alone, which Chromium's `text-wrap: pretty` allows." registry/ouro/components/ouro/text/text.test.tsx verify:testExists(registry/ouro/components/ouro/text/text.test.tsx::Text > does not leave a long last word alone at any phone width, in either engine)
 * @claim "A short text, a short last word, a pair too long for a narrow box and a text with an element in it come back as they are." registry/ouro/lib/ouro/hold-last-words.test.ts verify:testExists(registry/ouro/lib/ouro/hold-last-words.test.ts::holdLastWords > leaves a short text, a short last word, a long pair, a break of the writer's own and an element as they are)
 * @internal
 */
function holdLastWords(node: ReactNode): ReactNode {
  const text = oneText(node);
  return typeof text === "string" ? text.replace(LAST_TWO, "$1\u00a0") : text;
}
