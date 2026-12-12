export { watchSquircleHosts };

/**
 * Keeps `--sq-m`, half the shorter side, on squircle hosts in engines that draw corners with `clip-path: shape()`.
 * A percentage radius there resolves per axis, so a short box would get elliptical corners where `corner-shape` gives circles;
 * the plugin reads `--sq-m` as the radius cap, and `50%` until it is written. The plugin lists the hosts in `--sq-hosts`.
 *
 * Internal: loaded only by engines without `corner-shape`.
 *
 * @example
 * if (!CSS.supports("corner-shape", "squircle")) import("./squircle-size").then((m) => m.watchSquircleHosts());
 */
function watchSquircleHosts(): () => void {
  let selector = "";
  const sizes = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const value = `${Math.round(Math.min(borderBoxSize[0]!.inlineSize, borderBoxSize[0]!.blockSize) * 50) / 100}px`;
      const style = (target as HTMLElement).style;
      if (style.getPropertyValue("--sq-m") !== value) style.setProperty("--sq-m", value);
    }
  });
  const visit = (node: Node, fn: (element: Element) => void): void => {
    if (!(node instanceof Element)) return;
    if (node.matches(selector)) fn(node);
    node.querySelectorAll(selector).forEach(fn);
  };
  const take = (element: Element) => sizes.observe(element);
  const drop = (element: Element) => sizes.unobserve(element);
  const read = (): void => {
    const listed = getComputedStyle(document.documentElement).getPropertyValue("--sq-hosts");
    if (!listed) return;
    selector = listed;
    document.querySelectorAll(selector).forEach(take);
    added.observe(document, { childList: true, subtree: true });
    document.removeEventListener("load", read, true);
  };
  const added = new MutationObserver((records) => {
    if (!selector) return read();
    for (const { addedNodes, removedNodes } of records) {
      removedNodes.forEach((node) => visit(node, drop));
      addedNodes.forEach((node) => visit(node, take));
    }
  });
  read();
  if (!selector) {
    added.observe(document.head, { childList: true });
    document.addEventListener("load", read, true);
  }
  return () => {
    added.disconnect();
    sizes.disconnect();
    document.removeEventListener("load", read, true);
  };
}
