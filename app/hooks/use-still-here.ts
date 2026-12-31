import { useEffect, useRef, type RefObject } from "react";
import { useNavigation } from "react-router";

/**
 * Whether the person will still have this component in front of them when a later answer comes: false once it is off
 * the page, or once they are on their way to another one. Read it as the answer comes (`tellWhenAnswered`).
 */
export function useStillHere(): RefObject<boolean> {
  const here = useRef(false);
  const leaving = useNavigation().state !== "idle";
  useEffect(() => {
    here.current = !leaving;
    return () => { here.current = false; };
  }, [leaving]);
  return here;
}
