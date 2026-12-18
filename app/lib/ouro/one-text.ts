import type { ReactNode } from "react";

export { oneText };

/**
 * Joins the words in a label's children into one text node. JSX like `Back to {title}` renders
 * adjacent text nodes, and NVDA can read a flex box's separate text nodes run together, though the
 * accessible name keeps the space. React renders nothing for false, true, null and undefined, so they are dropped first. Children that still include an element are left as they are.
 *
 * @internal
 */
function oneText(children: ReactNode): ReactNode {
  if (!Array.isArray(children)) return children;
  const shown = children.filter((x) => x !== false && x !== true && x != null);
  return shown.every((x) => typeof x == "string" || typeof x == "number") ? shown.join("") : children;
}
