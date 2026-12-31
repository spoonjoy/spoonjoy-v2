"use client";

import { useCallback, useLayoutEffect, useRef, type RefCallback } from "react";

type InitialFocus = boolean | ((...args: never[]) => unknown) | { current: HTMLElement | null } | undefined;
type FinalFocus = boolean | ((...args: never[]) => unknown) | { current: HTMLElement | null } | undefined;

// What a focus prop points at: a function's answer, a ref's element, or the prop itself.
const pick = (choice: FinalFocus) => (typeof choice === "function" ? choice() : choice && typeof choice === "object" ? choice.current : choice);

/**
 * Hands an overlay's focus back the moment it starts to leave. Once a person closes an overlay it is gone to
 * them, so while its exit transition runs the popup turns `inert` and focus goes to where `finalFocus` says
 * (or to what had focus when it opened), instead of staying in a fading layer that Tab and screen readers can
 * still reach.
 *
 * @internal Shared by Dialog, Sheet and Lightbox; apps don't need it. Pass the popup's `finalFocus`, put the
 * returned `ref` on the popup and give it the returned `finalFocus`: a `finalFocus` function is asked once per close,
 * so one that answers differently the second time (a palette's restoreFocus, a viewer's returnFocus) still decides.
 */
export function useExitHandoff(
  finalFocus: FinalFocus,
  initialFocus?: InitialFocus,
): { ref: RefCallback<HTMLElement>; finalFocus: FinalFocus } {
  const latest = useRef(finalFocus);
  const initial = useRef(initialFocus);
  // What a finalFocus function answered when the exit started, for the popup's own close to reuse.
  const answered = useRef<{ value: unknown } | undefined>(undefined);
  // Synced after each commit, not during render, so the observer reads the props the popup last rendered with.
  useLayoutEffect(() => {
    latest.current = finalFocus;
    initial.current = initialFocus;
  });
  const ref = useCallback((popup: HTMLElement) => {
    // What had focus when the popup mounted; a focused SVG part is not an element to hand focus back to.
    const opener = document.activeElement;
    const observer = new MutationObserver(() => {
      // A popup reopened mid-exit keeps its element, so it must stop being inert.
      if (!popup.hasAttribute("data-ending-style")) {
        if (!popup.inert) return;
        popup.inert = false;
        // A reopen lands focus where a normal open does: the popup's own initialFocus target. Focus can't be in the
        // popup yet, since it was inert until now.
        const picked = pick(initial.current);
        if (picked !== false) {
          const first = popup.querySelector<HTMLElement>("input,select,textarea,button,a[href],[tabindex]:not([tabindex='-1'])");
          (picked instanceof HTMLElement ? picked : first ?? popup).focus({ preventScroll: true });
        }
        return;
      }
      if (popup.inert) return;
      const target = pick(latest.current);
      answered.current = { value: target };
      const element = target === true || latest.current === undefined ? opener : target;
      // Another dialog took over focus (finalFocus says undefined), so there is nothing to hand back.
      if (!(element instanceof HTMLElement) || !element.isConnected) return;
      const inside = popup.contains(document.activeElement);
      // Inert first: focus() works out the page's styles there and then, and turning inert after it makes the
      // browser work out the popup's a second time before the press can paint.
      popup.inert = true;
      if (inside) element.focus({ preventScroll: true });
    });
    observer.observe(popup, { attributes: true, attributeFilter: ["data-ending-style"] });
    return () => observer.disconnect();
  },
  // Stryker disable next-line ArrayDeclaration: equivalent; any constant dependency list keeps the callback the same for the popup's life.
  []);
  const asked = useCallback((...args: never[]) => {
    const answer = answered.current;
    answered.current = undefined;
    return answer ? answer.value : (latest.current as (...args: never[]) => unknown)(...args);
  },
  // Stryker disable next-line ArrayDeclaration: equivalent; any constant dependency list keeps the callback the same for the popup's life.
  []);
  return { ref, finalFocus: typeof finalFocus === "function" ? asked : finalFocus };
}
