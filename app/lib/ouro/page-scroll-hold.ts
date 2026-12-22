import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

export { holdPageAtPress, holdPageScroll, preloadPageScrollHold };

type PageScrollHold = typeof import("~/lib/ouro/page-scroll-hold-impl");
type Kind = "button" | "listButton" | "listInput" | "dialog" | "contextMenu";

let loaded: PageScrollHold | undefined;
let loading: Promise<PageScrollHold | undefined> | undefined;

/**
 * Loads the page scroll hold's code, once. It loads by itself after the first paint, so the page's first load leaves it out;
 * a press on a trigger loads it too, and until it has loaded a press or a popup holds nothing.
 * A load can fail because the person left the page meanwhile, which Safari reports as an error if nothing handles it. The page works
 * without the hold, so a failed load gives `undefined` and is forgotten, and the next call tries again. `load` is the import, which
 * a test can stand in for.
 *
 * Internal: Ouro UI components load it as they need it; apps don't need to.
 *
 * @example
 * void preloadPageScrollHold();
 */
function preloadPageScrollHold(
  load: () => Promise<PageScrollHold> = () => import("~/lib/ouro/page-scroll-hold-impl"),
): Promise<PageScrollHold | undefined> {
  return (loading ??= load().then(
    (module) => (loaded = module),
    () => (loading = undefined),
  ));
}

function lazyPress(kind: Kind) {
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => (loaded ? loaded.holdPageAtPress[kind].onPointerDown(event) : void preloadPageScrollHold()),
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => (loaded ? loaded.holdPageAtPress[kind].onKeyDown(event) : void preloadPageScrollHold()),
  };
}

/**
 * Event props that hold the page from a press on a trigger, as {@link holdPageScroll}'s hold does from a popup:
 * the same props as the page scroll hold's own, which run once its code has loaded.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * <BaseMenu.Trigger render={trigger} {...holdPageAtPress.listButton} />
 */
const holdPageAtPress = {
  button: lazyPress("button"),
  listButton: lazyPress("listButton"),
  listInput: lazyPress("listInput"),
  dialog: lazyPress("dialog"),
  contextMenu: lazyPress("contextMenu"),
};

/**
 * Keeps the page where it is while an overlay in `portal` is open, once the page scroll hold's code has loaded;
 * a portal that opens before then is held as soon as it loads, unless it was released or removed first or that load fails.
 * Returns what stops holding the page for this portal.
 *
 * Internal: Ouro UI components use it, through `usePortalContainer`; apps don't need to.
 *
 * @example
 * const stop = holdPageScroll(portalElement);
 */
function holdPageScroll(portal: HTMLElement): () => void {
  if (loaded) return loaded.holdPageScroll(portal);
  let stopped = false;
  let release: (() => void) | undefined;
  void preloadPageScrollHold().then((module) => {
    if (!stopped && portal.isConnected) release = module?.holdPageScroll(portal);
  });
  return () => {
    stopped = true;
    release?.();
  };
}

if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(preloadPageScrollHold));
