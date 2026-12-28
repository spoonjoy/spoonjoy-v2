/** Marks a control in a dialog or a fixed bar, which the page can't scroll, for the toasts to rise above; `KEEP_CLEAR` is the selector HX's Toaster takes as `avoid`. */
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

/** How far above the message a control ends up, in px: as far as HX's Toaster keeps from one it rises above. */
const GAP = 8;

let pressed: readonly Press[] = [];
let kept: readonly Press[] = [];
let stopKeeping = () => {};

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

/** Remembers what the person presses, by mouse, touch or keyboard: each ends in a click, Enter in a field too. Returns what stops it. */
export function watchPressedControls(): () => void {
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    pressed = [];
    letGoOfAll();
  };
}

/** The control pressed last and, when it is in a dialog or menu, the one on the page that opened that. */
export function pressedControls(): readonly Press[] {
  return pressed;
}

/** Whether the page's own scrolling leaves this where it is in the window. */
function staysPut(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (["fixed", "sticky"].includes(getComputedStyle(node).position)) return true;
  }
  return false;
}

/** How far to scroll the page so that `message` covers none of `controls`: 0 when it covers none now. */
function scrollNeeded(controls: readonly Element[], message: HTMLElement): number {
  // The toast itself is still sliding in; its viewport is where it will rest.
  const { left, right, bottom } = message.closest(TOASTS)!.getBoundingClientRect();
  const top = bottom - message.offsetHeight;
  const boxes = controls.map((control) => control.getBoundingClientRect()).sort((a, b) => a.bottom - b.bottom);
  let by = 0;
  // From the highest down: scrolling for one can bring the next one under the message.
  for (const box of boxes) {
    const covered = box.left < right && box.right > left && box.top - by < bottom && box.bottom - by > top;
    // What is left of a swapped control can be taller than the window: its top stays on screen.
    if (covered) by = Math.max(by, Math.min(box.bottom + GAP - top, box.top));
  }
  return by;
}

function unmark() {
  for (const marked of document.querySelectorAll(KEEP_CLEAR)) marked.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
}

/**
 * Keeps these controls in reach while the message with this toast id shows, until `letGoOfAll`. The page gets room at
 * its end for the message (tailwind.css), and scrolls once if the message covers one of them. For a control the page
 * can't scroll, the toasts rise instead. Several saves can be lost at once and one message speaks for them all, so
 * these join the ones already kept. A page may swap a control for another while it saves, or once it is pressed, so
 * for one that is gone it is the closest thing around it still there.
 */
export function keepInReach(presses: readonly Press[], messageId: string) {
  stopKeeping();
  kept = [...kept, ...presses];
  let shown: HTMLElement | null = null;
  const makeRoom = () => document.documentElement.style.setProperty("--sj-message-height", `${shown!.offsetHeight}px`);
  // The message grows when the window narrows.
  const size = new ResizeObserver(makeRoom);
  const settle = () => {
    const message = document.querySelector<HTMLElement>(`[data-ouro-toast-id="${messageId}"]`);
    if (message === shown) return;
    shown = message;
    size.disconnect();
    unmark();
    if (!message) return;
    makeRoom();
    size.observe(message);
    const controls = kept.flatMap((press) => press.find((element) => element.isConnected) ?? []);
    const by = scrollNeeded(controls.filter((control) => !staysPut(control)), message);
    if (by) window.scrollBy({ top: by, behavior: "instant" });
    for (const control of controls.filter(staysPut)) control.setAttribute(KEEP_CLEAR_ATTRIBUTE, "");
  };
  // The toaster draws the message later, and draws a new one when the last was still leaving.
  const page = new MutationObserver(settle);
  page.observe(document.body, { childList: true, subtree: true });
  stopKeeping = () => {
    page.disconnect();
    size.disconnect();
  };
  settle();
}

/** Lets go of every control that was kept in reach. */
export function letGoOfAll() {
  stopKeeping();
  kept = [];
  unmark();
}
