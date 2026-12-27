/**
 * Layout for an HX Button whose label may be longer than its room, as on a phone with larger text: the label wraps and
 * the button grows to hold it. On one line the button keeps its own height. A button that is a link takes its lines'
 * alignment from its parent, so give that `text-center`.
 */
export const WRAPPING_BUTTON = "h-auto min-h-(--ouro-button-h) max-w-full shrink py-1 whitespace-normal";
