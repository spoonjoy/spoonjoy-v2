"use client";

import { useCallback, type RefCallback } from "react";
import { drawScrollThumbs } from "~/lib/ouro/scroll-thumb";

/**
 * Makes a scroll container a tab stop while its content overflows, so a
 * keyboard user can focus it and scroll with the arrow keys. Overflow counts
 * across as well as down when the container scrolls across, as a dialog body
 * does around a table wider than a phone. A dialog body of
 * plain text has nothing else to focus, and without this its overflow is out
 * of keyboard reach (axe `scrollable-region-focusable`, WCAG 2.1.1). It adds no
 * tab stop while the content fits.
 *
 * Pass `false` when the app set its own `tabIndex`, so the app's choice stands.
 *
 * Either way it draws Ouro's scroll thumbs beside the container while it overflows (`drawScrollThumbs`), so a person
 * can see that it scrolls where the browser's own scrollbar shows nothing at rest.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * const scrollRef = useKeyboardScrollable<HTMLDivElement>(props.tabIndex === undefined);
 * @claim "It adds no tab stop while" registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx verify:testExists(registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx::keeps the tab stop while the body has focus, and drops it on blur once the content fits)
 * @claim "Overflow counts across as well" registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx verify:testExists(registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx::makes a container a tab stop when its content overflows across, unless it clips across)
 * @claim "A dialog body of plain text" registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx verify:testExists(registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx::makes an overflowing scroll container a tab stop, so a keyboard can scroll it)
 * @claim "It adds no tab stop while" registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx verify:testExists(registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx::makes an overflowing scroll container a tab stop, so a keyboard can scroll it)
 * @claim "A dialog body of plain text" https://dequeuniversity.com/rules/axe/4.10/scrollable-region-focusable verify:urlOk(https://dequeuniversity.com/rules/axe/4.10/scrollable-region-focusable)
 * @claim "A dialog body of plain text" https://www.w3.org/TR/WCAG22/#keyboard verify:urlOk(https://www.w3.org/TR/WCAG22/#keyboard)
 * @claim "Either way it draws Ouro's scroll thumbs beside the container while it overflows" registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx verify:testExists(registry/ouro/lib/ouro/use-keyboard-scrollable.test.tsx::draws Ouro's scroll thumb beside the container while it overflows, with or without the tab stop (%s))
 */
export function useKeyboardScrollable<T extends HTMLElement>(enabled: boolean): RefCallback<T> {
  return useCallback(
    (element: T | null) => {
      // React 19 calls a ref that returns a cleanup with the element only; the cleanup replaces the call with null.
      // Stryker disable next-line ConditionalExpression: as above, never called with null.
      /* istanbul ignore if @preserve -- never called with null */
      if (!element) return;
      const stopThumbs = drawScrollThumbs(element);
      if (!enabled) return stopThumbs;
      const update = () => {
        const across = element.scrollWidth > element.clientWidth && /auto|scroll/.test(getComputedStyle(element).overflowX);
        if (element.scrollHeight > element.clientHeight || across) element.setAttribute("tabindex", "0");
        // Removing the tab stop from the focused element would drop focus to
        // <body>, out of the dialog; keep it until focus leaves (see blur below).
        else if (element !== element.ownerDocument.activeElement) element.removeAttribute("tabindex");
      };
      // The container resizes with the viewport; its content changes size as
      // children come and go and as text changes (React updates a lone text
      // child through nodeValue, which no box resize reports), so watch the
      // container, each child, and every mutation below it. A child is watched
      // by its border box, since a change only to its padding resizes no
      // content box and makes no mutation (#5845).
      //
      // A mutation only observes afresh: the ResizeObserver reports each newly
      // observed box after the next layout, and `update` reads the sizes then.
      // Reading them in the mutation callback would force a layout of its own
      // right after every React commit, before the browser's own one, and for
      // a container in a closed `hidden="until-found"` panel a layout of the
      // skipped content (a ship's log the voyage's every press writes to).
      //
      // The mutation may come from another observer's callback, mid-delivery,
      // where a box observed afresh lands at or below the depth being delivered
      // and the browser skips it with a loop error. So the new observation waits
      // for a frame, and a burst of mutations makes one.
      const resize = new ResizeObserver(update);
      let frame = 0;
      const observe = () => {
        frame = 0;
        resize.disconnect();
        resize.observe(element);
        for (const child of element.children) resize.observe(child, { box: "border-box" });
      };
      // Typing in an editable control below the container changes its text only, and content below a scroller of its own
      // (a ScrollArea's or a MessageList's) scrolls there: the boxes they grow are children's, which the resize observer
      // already reports, so those mutations need no fresh observation.
      const quiet = (record: MutationRecord) => {
        const text = record.type === "characterData";
        const inner = (text ? record.target.parentElement : (record.target as Element))?.closest(
          text ? "textarea,[contenteditable]:not([contenteditable=false]),[data-scroll-viewport],[data-ouro-message-list-scroller]" : "[data-scroll-viewport],[data-ouro-message-list-scroller]",
        ) ?? element;
        return inner !== element && element.contains(inner);
      };
      const children = new MutationObserver((records) => {
        if (records.some((record) => !quiet(record))) frame ||= requestAnimationFrame(observe);
      });
      observe();
      children.observe(element, { childList: true, subtree: true, characterData: true });
      element.addEventListener("blur", update);
      return () => {
        cancelAnimationFrame(frame);
        resize.disconnect();
        children.disconnect();
        element.removeEventListener("blur", update);
        stopThumbs();
      };
    },
    [enabled],
  );
}
