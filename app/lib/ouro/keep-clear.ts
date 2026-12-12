export { keepClear, KEEP_CLEAR_GAP };

/** How far above a control a kept-clear element sits, in px. */
const KEEP_CLEAR_GAP = 8;

/**
 * Keeps an element fixed at the bottom of the window, such as the toasts' viewport, clear of the
 * elements `selector` matches: one on screen in the lower half of the window, across the element's
 * column, lifts the element to sit 8px above it, and the element comes back down when it goes. It
 * measures again when the page changes outside the element (an element added, removed, restyled or
 * moved) and when the window resizes. Returns what lets go of the page and the window.
 *
 * @claim "lifts the element to sit 8px above it" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > lifts the element above a matched control under it, and lets it back down when the control goes)
 * @claim "It measures again when the page" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > measures again when the window resizes)
 * @claim "Returns what lets go of the" registry/ouro/lib/ouro/keep-clear.test.ts verify:testExists(registry/ouro/lib/ouro/keep-clear.test.ts::keepClear > lets go of the page and the window when released)
 */
function keepClear(element: HTMLElement, selector: string): () => void {
  const lifts = (column: DOMRect, height: number) => {
    let lift = 0;
    for (const control of document.querySelectorAll(selector)) {
      const box = control.getBoundingClientRect();
      if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || box.top < height / 2 || box.right <= column.left || box.left >= column.right) continue;
      lift = Math.max(lift, height - box.top + KEEP_CLEAR_GAP);
    }
    return lift;
  };
  const place = () => {
    // Nothing lifted and nothing to lift for: a page change reads no layout.
    if (!element.style.bottom && !document.querySelector(selector)) return;
    const height = document.documentElement.clientHeight;
    // Measuring the column unlifted writes `bottom` away and back, and every such write is a change to the page that X-ray
    // (and any other observer) measures again on, which writes again: a lift that holds is left alone.
    const held = element.style.bottom;
    const lift = lifts(element.getBoundingClientRect(), height);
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
  const later = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  };
  const page = new MutationObserver((records) => {
    if (records.some((record) => !element.contains(record.target))) later();
  });
  page.observe(document.body, { childList: true, subtree: true, attributes: true });
  addEventListener("resize", place);
  // With nothing to keep clear of there is nothing to measure, so mounting reads no layout.
  if (document.querySelector(selector)) place();
  return () => {
    page.disconnect();
    cancelAnimationFrame(frame);
    removeEventListener("resize", place);
  };
}
