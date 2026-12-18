export { bootSquircle };

/** Runs `run` after the first frames have laid out, on a one-shot size report of the root, so its reads stay off the launch style pass. */
function afterFirstLayout(run: () => void): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      new ResizeObserver((_, once) => {
        once.disconnect();
        run();
      }).observe(document.documentElement);
    }),
  );
}

/**
 * Starts the squircle size watcher in an engine without `corner-shape`, which draws corners with `clip-path: shape()` and needs the hosts' size.
 *
 * Internal: runs once when this module loads.
 *
 * @example
 * bootSquircle();
 */
function bootSquircle(): void {
  if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && !CSS.supports("corner-shape", "squircle")) {
    afterFirstLayout(() => void import("~/lib/ouro/squircle-size").then((module) => module.watchSquircleHosts()));
  }
}

bootSquircle();
