/** Marks a control the toasts stay clear of; `KEEP_CLEAR` is the selector HX's Toaster takes as `avoid`. */
const KEEP_CLEAR_ATTRIBUTE = "data-keep-clear";
export const KEEP_CLEAR = `[${KEEP_CLEAR_ATTRIBUTE}]`;

// A photo field's button clicks a file input for the person, and HX's checkbox its aria-hidden one: neither is what they pressed.
const CONTROL = ["a[href]", "button", 'input:not([type="file"])', "select", "textarea", "summary", "label", '[role="checkbox"]', '[role="switch"]', '[role="radio"]', '[role="menuitem"]', '[role="option"]']
  .map((control) => `${control}:not([aria-hidden="true"])`)
  .join(", ");
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const TOASTS = '[data-ouro="toaster"]';

/** A pressed control, then what it was in, innermost first. A control in a dialog or menu has only what is inside that. */
export type Press = readonly [Element, ...Element[]];

let pressed: readonly Press[] = [];

function pressOf(control: Element): Press {
  const around: Element[] = [];
  const end = control.closest(LAYER)?.parentElement ?? document.body;
  for (let element = control.parentElement; element && element !== end; element = element.parentElement) around.push(element);
  return [control, ...around];
}

function onClick({ target }: Event) {
  const control = (target as Element).closest(CONTROL);
  if (!control || control.closest(TOASTS)) return;
  // A dialog or menu closes as its choice is sent, so what opened it is what the person presses next.
  pressed = control.closest(LAYER) ? [...pressed.filter(([earlier]) => !earlier.closest(LAYER)), pressOf(control)] : [pressOf(control)];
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
export function pressedControls(): readonly Press[] {
  return pressed;
}

/**
 * Keeps the toasts clear of these controls too, until `letGoOfAll`: several saves can be lost at once, and one message
 * speaks for them all. A page may swap a control for another while it saves, or once it is pressed, so for one that is
 * gone it is the closest thing around it still there.
 */
export function keepClearOf(presses: readonly Press[]) {
  for (const press of presses) press.find((element) => element.isConnected)?.setAttribute(KEEP_CLEAR_ATTRIBUTE, "");
}

/** Lets go of every control the toasts were kept clear of. */
export function letGoOfAll() {
  for (const kept of document.querySelectorAll(KEEP_CLEAR)) kept.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
}
