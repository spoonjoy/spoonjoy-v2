type Props = Record<string, unknown>;
type Handler = (...args: unknown[]) => unknown;
type Preventable = { nativeEvent?: unknown; baseUIHandlerPrevented?: boolean; preventBaseUIHandler?: () => void };

const isHandler = (key: string, value: unknown) =>
  /^on[A-Z]/.test(key) && (typeof value === "function" || value === undefined);

const preventable = (event: unknown): Preventable | undefined => {
  if (event === null || typeof event !== "object" || !("nativeEvent" in event)) return undefined;
  const marked = event as Preventable;
  marked.preventBaseUIHandler = () => {
    marked.baseUIHandlerPrevented = true;
  };
  return marked;
};

function chain(ours: Handler | undefined, theirs: Handler): Handler {
  return (...args) => {
    const marked = preventable(args[0]);
    const result = theirs(...args);
    if (!marked?.baseUIHandlerPrevented) ours?.(...args);
    return result;
  };
}

/**
 * Merges trigger props left to right: the rightmost value wins, event handlers run right to left (a handler stops the
 * ones to its left with `event.preventBaseUIHandler()`), class names join rightmost first and styles merge.
 *
 * Internal: a trigger's own props, a parent's and the component's, without Base UI's merge code in the first load.
 */
export function mergeTriggerProps(...sets: Props[]): Props {
  const merged: Props = {};
  for (const set of sets) {
    for (const key in set) {
      const value = set[key];
      if (key === "style") {
        merged[key] = merged[key] && value ? { ...(merged[key] as object), ...(value as object) } : (merged[key] ?? value);
      } else if (key === "className") {
        merged[key] = value ? (merged[key] ? `${value as string} ${merged[key] as string}` : value) : merged[key];
      } else if (isHandler(key, value)) {
        const ours = merged[key] as Handler | undefined;
        merged[key] = value ? chain(ours, value as Handler) : ours;
      } else {
        merged[key] = value;
      }
    }
  }
  return merged;
}
