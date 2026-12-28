/** Marks a control the toasts stay clear of; `KEEP_CLEAR` is the selector HX's Toaster takes as `avoid`. */
const KEEP_CLEAR_ATTRIBUTE = "data-keep-clear";
export const KEEP_CLEAR = `[${KEEP_CLEAR_ATTRIBUTE}]`;

// A photo field's button clicks a file input for the person, and HX's checkbox its aria-hidden one: neither is what they pressed.
const CONTROL = ["a[href]", "button", 'input:not([type="file"])', "select", "textarea", "summary", "label", '[role="checkbox"]', '[role="switch"]', '[role="radio"]', '[role="menuitem"]', '[role="option"]']
  .map((control) => `${control}:not([aria-hidden="true"])`)
  .join(", ");
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const TOASTS = '[data-ouro="toaster"]';

let pressed: Element[] = [];

function onClick({ target }: Event) {
  const control = (target as Element).closest(CONTROL);
  if (!control || control.closest(TOASTS)) return;
  // A dialog or menu closes as its choice is sent, so what opened it is what the person presses next.
  pressed = control.closest(LAYER) ? [...pressed.filter((earlier) => !earlier.closest(LAYER)), control] : [control];
}

// The toaster measures when the page changes, and scrolling alone changes nothing, so the marks are written again.
function onScroll() {
  for (const control of document.querySelectorAll(KEEP_CLEAR)) control.setAttribute(KEEP_CLEAR_ATTRIBUTE, "");
}

/** Remembers what the person presses, by mouse, touch or keyboard: each ends in a click, Enter in a field too. Returns what stops it. */
export function watchPressedControls(): () => void {
  document.addEventListener("click", onClick, true);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("scroll", onScroll, { capture: true });
    pressed = [];
  };
}

/** The control pressed last and, when it is in a dialog or menu, the one on the page that opened that. */
export function pressedControls(): readonly Element[] {
  return pressed;
}

/** Keeps the toasts clear of the controls, or no longer. */
export function setKeptClear(controls: readonly Element[], kept: boolean) {
  for (const control of controls) control.toggleAttribute(KEEP_CLEAR_ATTRIBUTE, kept);
}
