/** Marks a control that no scrolling moves, in a fixed bar or a dialog's footer, for the toasts to rise above; `KEEP_CLEAR` is the selector HX's Toaster takes as `avoid`. */
const KEEP_CLEAR_ATTRIBUTE = "data-keep-clear";
export const KEEP_CLEAR = `[${KEEP_CLEAR_ATTRIBUTE}]`;

// A photo field's button clicks a file input for the person, and HX's checkbox its aria-hidden one: neither is what they pressed.
const CONTROL = ["a[href]", "button", 'input:not([type="file"])', "select", "textarea", "summary", "label", '[role="checkbox"]', '[role="switch"]', '[role="radio"]', '[role="menuitem"]', '[role="option"]']
  .map((control) => `${control}:not([aria-hidden="true"])`)
  .join(", ");
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const TOASTS = '[data-ouro="toaster"]';
// The part of HX's sheets and dialogs that scrolls; a footer stays put below it.
const LAYER_SCROLLER = "[data-ouro-sheet-content], [data-ouro-dialog-content]";

/** A pressed control, then what it was in, innermost first. A control in a dialog or menu has only what is inside that. */
export type Press = readonly [Element, ...Element[]];

/** How far above the message a control ends up, in px: as far as HX's Toaster keeps from one it rises above. */
const GAP = 8;
/** How far each older toast sticks out above the one in front of it, in rem: HX's Toaster's `--peek`. */
const PEEK = 0.75;

let pressed: readonly Press[] = [];
// Each lost request's presses, as pressedControls gave them.
let kept: readonly (readonly Press[])[] = [];
let withRoom: readonly HTMLElement[] = [];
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

const isOnPage = (element: Element) => element.isConnected;
const controlOf = (press: Press) => press.find(isOnPage)!;

/** What scrolls this in the window: the page, the body of the sheet or dialog it is in, or null when nothing does. */
function scrollerOf(element: Element): Window | HTMLElement | null {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.matches(LAYER_SCROLLER)) return node as HTMLElement;
    if (["fixed", "sticky"].includes(getComputedStyle(node).position)) return null;
  }
  return window;
}

function toastsBehind(message: HTMLElement): number {
  const showing = message.closest(TOASTS)!.querySelectorAll('[data-ouro="toast"]:not([data-limited]):not([data-ending-style])');
  return [...showing].filter((toast) => toast !== message).length;
}

/** The message's height, with the edges of the older toasts that stick out above it. */
function heightOf(message: HTMLElement): number {
  return message.offsetHeight + toastsBehind(message) * PEEK * parseFloat(getComputedStyle(document.documentElement).fontSize);
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** Where the message rests when it isn't raised. The toast itself is still sliding in, so this reads its viewport. */
function restOf(message: HTMLElement): Box {
  const toaster = message.closest<HTMLElement>(TOASTS)!;
  const raised = toaster.style.bottom;
  if (raised) toaster.style.bottom = "";
  const { left, right, bottom } = toaster.getBoundingClientRect();
  if (raised) toaster.style.bottom = raised;
  return { left, right, bottom, top: bottom - heightOf(message) };
}

const overlap = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** How far to scroll so that the message covers none of `controls`, which start at `start` in the window: 0 when it covers none now. */
function scrollNeeded(controls: readonly Element[], message: Box, start: number): number {
  const boxes = controls.map((control) => control.getBoundingClientRect()).sort((a, b) => a.bottom - b.bottom);
  let by = 0;
  // From the highest down: scrolling for one can bring the next one under the message.
  for (const { left, right, top, bottom } of boxes) {
    const covered = overlap({ left, right, top: top - by, bottom: bottom - by }, message);
    // What is left of a swapped control can be taller than the window: its top stays on screen.
    if (covered) by = Math.max(by, Math.min(bottom + GAP - message.top, top - start));
  }
  return by;
}

function unmark() {
  for (const marked of document.querySelectorAll(KEEP_CLEAR)) marked.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
  for (const scroller of withRoom) scroller.style.paddingBottom = "";
  withRoom = [];
}

/**
 * Keeps these controls in reach while the message with this toast id shows, until `letGoOfAll`. The page gets room at
 * its end for the message (tailwind.css), as does the body of a sheet or dialog the message is over, and whichever holds
 * the control scrolls once if the message covers it. For a control neither can scroll, the toasts rise instead. What
 * opened a dialog counts once the dialog has gone. Several saves can be lost at once and one message speaks for them
 * all, so these join the ones already kept. A page may swap a control for another while it saves, or once it is
 * pressed, so for one that is gone it is the closest thing around it still there.
 */
export function keepInReach(presses: readonly Press[], messageId: string) {
  stopKeeping();
  kept = [...kept, presses];
  let shown: HTMLElement | null = null;
  let behind = 0;
  let settled: readonly Press[] = [];
  const makeRoom = () => {
    behind = toastsBehind(shown!);
    document.documentElement.style.setProperty("--sj-message-height", `${heightOf(shown!)}px`);
    const rest = restOf(shown!);
    const scrollers = settled.map(controlOf).map(scrollerOf).filter((scroller) => scroller instanceof HTMLElement);
    // Room already given stays: it is what moved the scroller's end.
    withRoom = [...new Set([...withRoom, ...scrollers.filter((scroller) => overlap(scroller.getBoundingClientRect(), rest))])];
    // Enough wherever the scroller ends, since that is never below the window.
    for (const scroller of withRoom) scroller.style.paddingBottom = `${document.documentElement.clientHeight - rest.top + GAP}px`;
  };
  // The message grows when the window narrows.
  const size = new ResizeObserver(makeRoom);
  const settle = () => {
    const message = document.querySelector<HTMLElement>(`[data-ouro-toast-id="${messageId}"]`);
    if (message !== shown) {
      shown = message;
      settled = [];
      size.disconnect();
      unmark();
      if (message) size.observe(message);
    }
    if (!message) return;
    // The last press with anything still on the page: the one in the dialog, then the one that opened it.
    const current = kept.flatMap((group) => group.filter((press) => press.some(isOnPage)).slice(-1));
    const due = current.filter((press) => !settled.includes(press)).map(controlOf);
    settled = current;
    if (!due.length && toastsBehind(message) === behind) return;
    makeRoom();
    for (const scroller of new Set(due.map(scrollerOf))) {
      const controls = due.filter((control) => scrollerOf(control) === scroller);
      if (!scroller) {
        for (const control of controls) control.setAttribute(KEEP_CLEAR_ATTRIBUTE, "");
        continue;
      }
      const start = scroller instanceof HTMLElement ? scroller.getBoundingClientRect().top : 0;
      const by = scrollNeeded(controls, restOf(message), start);
      if (by) scroller.scrollBy({ top: by, behavior: "instant" });
    }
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
