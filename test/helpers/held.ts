/**
 * `text`, matched exactly, except that each no-break space in it may also be an ordinary space. Ouro UI v1.3.1408 holds a
 * long last word to the word before it with a no-break space (`holdLastWords`); a test writes `\u00a0` where that happens,
 * and passes with either release. For assertions that compare text as it is: `toHaveAccessibleDescription`, or an
 * element's `textContent` through `expect.stringMatching`.
 */
export function held(text: string): RegExp {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\u00a0/g, "[ \\u00a0]")}$`);
}
