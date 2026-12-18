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
  const hosts = new Set<Element>();
  const visit = (nodes: NodeList, fn: (element: Element) => void): void => {
    const match = selector || "style,link[rel=stylesheet]";
    nodes.forEach((node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(match)) fn(node);
      node.querySelectorAll(match).forEach(fn);
    });
  };
  const take = (element: Element) => {
    hosts.add(element);
    sizes.observe(element);
  };
  // A removed host is found by what stayed in the set and left the document, so a removal costs no subtree query.
  const sweep = (): void => {
    for (const element of hosts) {
      if (element.isConnected) continue;
      hosts.delete(element);
      sizes.unobserve(element);
    }
  };
  const read = (): void => {
    const listed = getComputedStyle(document.documentElement).getPropertyValue("--sq-hosts").trim();
    if (!listed || listed === selector) return;
    selector = listed;
    document.querySelectorAll(selector).forEach(take);
    added.observe(document, { childList: true, subtree: true });
    document.removeEventListener("load", onLoad, true);
  };
  // Images, frames and preloaded scripts fire load too; only a stylesheet link (the one target with that rel) can bring the list, so only it reads styles.
  const onLoad = (event: Event): void => {
    if ((event.target as HTMLLinkElement).rel === "stylesheet") read();
  };
  const added = new MutationObserver((records) => {
    for (const { addedNodes, removedNodes } of records) {
      if (!selector) visit(addedNodes, read);
      else {
        if (removedNodes.length > 0) sweep();
        visit(addedNodes, take);
      }
    }
  });
  read();
  if (!selector) {
    added.observe(document.head ?? document.documentElement, { childList: true });
    document.addEventListener("load", onLoad, true);
  }
  return () => {
    added.disconnect();
    sizes.disconnect();
    document.removeEventListener("load", onLoad, true);
  };
}
