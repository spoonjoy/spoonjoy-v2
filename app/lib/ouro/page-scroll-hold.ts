import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

export { holdPageAtPress, holdPageScroll, preloadPageScrollHold };

type PageScrollHold = typeof import("~/lib/ouro/page-scroll-hold-impl");
type Kind = "button" | "listButton" | "listInput" | "dialog" | "contextMenu";

let loaded: PageScrollHold | undefined;
let loading: Promise<PageScrollHold> | undefined;

/**
 * Loads the page scroll hold's code, once. It loads by itself after the first paint, so the page's first load leaves it out;
 * a press on a trigger loads it too, and until it has loaded a press or a popup holds nothing.
 *
 * Internal: Ouro UI components load it as they need it; apps don't need to.
 *
 * @example
 * void preloadPageScrollHold();
 */
function preloadPageScrollHold(): Promise<PageScrollHold> {
  return (loading ??= import("~/lib/ouro/page-scroll-hold-impl").then((module) => (loaded = module)));
}

const load = (): void => void preloadPageScrollHold();

function lazyPress(kind: Kind) {
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => (loaded ? loaded.holdPageAtPress[kind].onPointerDown(event) : load()),
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => (loaded ? loaded.holdPageAtPress[kind].onKeyDown(event) : load()),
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
 * a portal that opens before then is held as soon as it loads, unless it was released or removed first.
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
    if (!stopped && portal.isConnected) release = module.holdPageScroll(portal);
  });
  return () => {
    stopped = true;
    release?.();
  };
}

if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(load));
