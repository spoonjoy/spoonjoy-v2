export { bootSquircle };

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
    void import("~/lib/ouro/squircle-size").then((module) => module.watchSquircleHosts());
  }
}

bootSquircle();
