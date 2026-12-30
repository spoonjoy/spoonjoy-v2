import type { KeyboardEvent, PointerEvent } from "react";
import { holdPageAtPress } from "~/lib/ouro/page-scroll-hold";

export { listButtonPress };

// The button a Space went down on, until it is released or focus leaves.
let spaceDownOn: EventTarget | null = null;

/**
 * Event props for a button that opens a list or menu: {@link holdPageAtPress}'s `listButton`, and a guard that opens it only for a
 * key pressed on the button itself. An item is chosen as its key goes down, which closes the popup and gives the button focus, so
 * the rest of that press (its repeats and its release) reaches the button and would open the popup again.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * <BaseMenu.Trigger render={trigger} {...listButtonPress} />
 */
const listButtonPress = {
  onPointerDown: (event: PointerEvent<HTMLElement>) => holdPageAtPress.listButton.onPointerDown(event),
  // The guard runs as the key goes down the page, before the button's own handlers: a button that turns Base UI's key handlers off
  // (an arrow key moves through its rail or grid) skips every handler here that waits for the key to come back up.
  onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    // Enter clicks at every repeat, and a repeated Space readies a native button to click on release.
    if (event.repeat) event.preventDefault();
    else if (event.key === " ") spaceDownOn = event.currentTarget;
  },
  onKeyDown: (event: KeyboardEvent<HTMLElement> & { preventBaseUIHandler?: () => void }) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      // In a tab list or a radio group, Base UI clicks at every Space, even a prevented one.
      event.preventBaseUIHandler?.();
      return;
    }
    holdPageAtPress.listButton.onKeyDown(event);
    // The app prevented this Space, so its release opens nothing.
    if (event.key === " " && event.defaultPrevented) spaceDownOn = null;
  },
  onKeyUpCapture: (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== " ") return;
    // Base UI clicks a button that isn't a native one at any Space release, wherever the press began.
    if (spaceDownOn !== event.currentTarget) event.preventDefault();
    // Not left to onBlur: focus moves into the popup a moment later, and not at all when the popup closes first.
    spaceDownOn = null;
  },
  onBlur: () => {
    spaceDownOn = null;
  },
};
