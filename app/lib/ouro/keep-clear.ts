export { keepClear, KEEP_CLEAR_GAP };

/** How far above a control a kept-clear element sits, in px. */
const KEEP_CLEAR_GAP = 8;

/**
 * Keeps an element fixed at the bottom of the window, such as the toasts' viewport, clear of the
 * elements `selector` matches: one on screen in the lower half of the window, across the element's
 * column, lifts the element to sit 8px above it, and the element comes back down when it goes. It
 * measures again when the page changes outside the element (an element added, removed, restyled or
 * moved) and when the window or the visual viewport resizes: an open iPhone Duo reports a page's last growth on the visual
 * viewport alone (#7780). Changes inside an inert part of the page do not count. A layer that is opening
 * (`data-open`) counts while it fades and scales in. Returns what lets go of the page and the window, and lets the
 * element back down.
 *
 * @claim "lifts the element to sit 8px above it" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > lifts the element above a matched control under it, and lets it back down when the control goes)
 * @claim "It measures again when the page" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > measures again when the window resizes)
 * @claim "reports a page's last growth on the visual" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > measures again when only the visual viewport reports that the page grew (#7780))
 * @claim "Returns what lets go of the" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > lets go of the page and the window when released)
 */
function keepClear(element: HTMLElement, selector: string): () => void {
  const lifts = (controls: NodeListOf<Element>, column: DOMRect, height: number) => {
    let lift = 0;
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      // An opening layer (`data-open`) starts at opacity 0 and fades in by a CSS transition, with no change to the page to
      // measure on, so it counts as seen while it opens; a closing or inert one does not.
      const seen =
        control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
        (control.matches("[data-open]:not([data-ending-style])") && !control.closest("[inert]") && control.checkVisibility({ visibilityProperty: true }));
      // An opening layer also starts scaled down, so its box sits lower than where it settles: its unscaled height gives the settled top.
      const top = Math.min(box.top, box.bottom - ((control as HTMLElement).offsetHeight || 0));
      if (!seen || top < height / 2 || box.right <= column.left || box.left >= column.right) continue;
      lift = Math.max(lift, height - top + KEEP_CLEAR_GAP);
    }
    return lift;
  };
  const place = () => {
    const controls = document.querySelectorAll(selector);
    // Nothing lifted and nothing to lift for: a page change reads no layout.
    if (!element.style.bottom && !controls.length) return;
    const height = document.documentElement.clientHeight;
    // Measuring the column unlifted writes `bottom` away and back, and every such write is a change to the page that X-ray
    // (and any other observer) measures again on, which writes again: a lift that holds is left alone.
    const held = element.style.bottom;
    const lift = lifts(controls, element.getBoundingClientRect(), height);
    // Stryker disable next-line EqualityOperator,ConditionalExpression: a gap equal to the tolerance puts the lift where it already is, and with nothing held a lift of 0 falls through to the same no-op.
    if (held ? Math.abs(parseFloat(held) - lift) < 0.01 : lift === 0) return;
    // Stryker disable next-line ConditionalExpression: removing a property the element does not have changes nothing.
    if (held) element.style.removeProperty("bottom");
    const column = element.getBoundingClientRect();
    // Stryker disable next-line EqualityOperator: at equal values the lift puts the element where it already is.
    if (lift > height - column.bottom) element.style.bottom = `${lift}px`;
  };
  // The element's own changes, its lift among them, are not the page's: measuring on them would never end.
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Measured in the task after the frame that draws the change: read inside the frame, the measure lays the page out before the frame's own render does.
  const later = () => {
    if (frame || timer !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      timer = setTimeout(() => {
        timer = undefined;
        place();
      });
    });
  };
  // A change inside an inert subtree, a parked part of the page, is not one to measure on.
  const page = new MutationObserver((records) => {
    if (records.some(({ target }) => !element.contains(target) && !(target as Element).closest("[inert]"))) later();
  });
  // A transition changes a box without changing the page, so its end is the moment to measure.
  const ended = ({ target }: Event) => {
    if (target instanceof Element && !element.contains(target) && target.matches(selector)) later();
  };
  page.observe(document.body, { childList: true, subtree: true, attributes: true });
  document.addEventListener("transitionend", ended, true);
  // A resize is placed once the page has laid out, in the one-shot observer's first delivery, rather than inside the listener where the read lays the page out early.
  let afterLayout: ResizeObserver | undefined;
  const onResize = () => {
    if (typeof ResizeObserver === "undefined") return place();
    if (afterLayout) return;
    afterLayout = new ResizeObserver(() => {
      // Stryker disable next-line OptionalChaining: equivalent; the observer reports only after the assignment below, so afterLayout is set here.
      afterLayout?.disconnect();
      afterLayout = undefined;
      place();
    });
    afterLayout.observe(document.documentElement);
  };
  addEventListener("resize", onResize);
  window.visualViewport?.addEventListener("resize", onResize);
  // With nothing to keep clear of there is nothing to measure, so mounting reads no layout.
  place();
  return () => {
    page.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    document.removeEventListener("transitionend", ended, true);
    removeEventListener("resize", onResize);
    window.visualViewport?.removeEventListener("resize", onResize);
    afterLayout?.disconnect();
    element.style.removeProperty("bottom");
  };
}
