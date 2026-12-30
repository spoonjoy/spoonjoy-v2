import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { dropState, keptState, noteState } from "~/lib/kept-typing";

/** What stands for "nothing" in storage: `undefined` has no JSON. */
const asText = (value: unknown) => JSON.stringify(value) ?? "";

/**
 * `useState` for unsent work that isn't in a field of its own, such as a recipe's steps. It comes back when the page is
 * opened again (~/lib/kept-typing), if the page still starts from the same value.
 */
export function useKeptState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(initial);
  const [start] = useState(() => asText(initial));
  const shown = useRef(start);

  // After the first draw, which has to match the server's.
  useEffect(() => {
    const path = window.location.pathname;
    const kept = keptState(name, start);
    if (kept !== undefined) setValue(JSON.parse(kept) as T);
    return () => dropState(path, name);
  }, [name, start]);

  useEffect(() => {
    const text = asText(value);
    if (text === shown.current) return;
    shown.current = text;
    noteState(window.location.pathname, name, start, text);
  }, [name, start, value]);

  return [value, setValue];
}
