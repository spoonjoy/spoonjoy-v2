export { watchRowFade };

/**
 * Marks which ends of a row that scrolls sideways hide more of it, for the `ouro-fade-scroll` class to fade: `data-before`
 * at its start and `data-more` at its end, kept right as the row scrolls and as it or `contents` change size. It takes
 * over from the fade the stylesheet draws before script runs. Returns what stops it.
 *
 * The first reading waits for the browser's own layout, which the observer reports.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * useLayoutEffect(() => watchRowFade(row.current!, row.current!.children), []);
 */
function watchRowFade(row: HTMLElement, contents: Iterable<Element>): () => void {
  row.dataset.ouroMeasured = "";
  const measure = () => {
    // Negative in a right-to-left row.
    const offset = Math.abs(row.scrollLeft);
    row.toggleAttribute("data-before", offset > 1);
    // Stryker disable next-line EqualityOperator: 1px allows for rounding at the row's end.
    row.toggleAttribute("data-more", row.scrollWidth - row.clientWidth - offset > 1);
  };
  row.addEventListener("scroll", measure);
  const observer = new ResizeObserver(measure);
  observer.observe(row);
  for (const content of contents) observer.observe(content);
  return () => {
    row.removeEventListener("scroll", measure);
    observer.disconnect();
  };
}
