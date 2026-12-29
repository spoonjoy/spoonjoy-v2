const TOASTER_MOVED = "data-ouro-toaster-moved";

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
// HX's ConfirmDialog: all question and buttons, with no part that scrolls. The viewport around it centres it.
const CONFIRM_BOX = "[data-ouro-confirm]";
// A sheet's phone keyboard moves it by a style on this.
const SHEET_VIEWPORT = '[data-slot="sheet-viewport"]';
/** Gives a sheet or dialog's body, or the viewport around a confirm box, room at its end for the message (tailwind.css). Its inline padding is Base UI's, for the keyboard. */
const ROOM_ATTRIBUTE = "data-message-room";

/** A pressed control, then what it was in, innermost first. A control in a dialog or menu has only what is inside that. */
export type Press = readonly [Element, ...Element[]];

/** How far above the message a control ends up, in px: as far as HX's Toaster keeps from one it rises above. */
const GAP = 8;
/** How far each older toast sticks out above the one in front of it, in rem: HX's Toaster's `--peek`. */
const PEEK = 0.75;

let pressed: readonly Press[] = [];
// Each lost request's presses, as pressedControls gave them.
let kept: readonly (readonly Press[])[] = [];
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

/** Where the message rests when it is neither raised nor at the window's top. The toast itself is still sliding in, so this reads its viewport. */
function restOf(message: HTMLElement): Box {
  const toaster = message.closest<HTMLElement>(TOASTS)!;
  const raised = toaster.style.bottom;
  const moved = toaster.getAttribute(TOASTER_MOVED);
  if (raised) toaster.style.bottom = "";
  if (moved) toaster.removeAttribute(TOASTER_MOVED);
  const { left, right, bottom } = toaster.getBoundingClientRect();
  if (raised) toaster.style.bottom = raised;
  if (moved) toaster.setAttribute(TOASTER_MOVED, moved);
  return { left, right, bottom, top: bottom - heightOf(message) };
}

/** Where a sheet or dialog's body, or a confirm box, is laid out, wherever its opening, closing or a drag has moved it for now. */
function layoutOf(element: HTMLElement): Box {
  let [left, top] = [0, 0];
  for (let node: Element | null = element; node instanceof HTMLElement; node = node.offsetParent) {
    left += node.offsetLeft;
    top += node.offsetTop;
  }
  return { left, top, right: left + element.offsetWidth, bottom: top + element.offsetHeight };
}

type Place = { scroller: Window | HTMLElement; at: number };

const scrolledTo = (scroller: Window | HTMLElement) => (scroller instanceof HTMLElement ? scroller.scrollTop : scroller.scrollY);

/** Whether the person has scrolled away from where this was left. A scroller that got shorter moves up to its new end by itself. */
function hasScrolledFrom({ scroller, at }: Place): boolean {
  const now = scrolledTo(scroller);
  const { scrollHeight, clientHeight } = scroller instanceof HTMLElement ? scroller : document.documentElement;
  const atEnd = now >= scrollHeight - clientHeight - 1;
  return Math.abs(now - at) > 1 && !(now < at && atEnd);
}

/** Where the message is to a sheet or dialog's body as it is drawn now, which its opening, closing or a drag can have moved from its place. */
function asDrawnIn(scroller: HTMLElement, { left, right, top, bottom }: Box): Box {
  const drawn = scroller.getBoundingClientRect();
  const place = layoutOf(scroller);
  const [across, down] = [drawn.left - place.left, drawn.top - place.top];
  return { left: left + across, right: right + across, top: top + down, bottom: bottom + down };
}

const isSame = (a: readonly Element[], b: readonly Element[]) => a.length === b.length && a.every((element, index) => element === b[index]);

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
  for (const scroller of document.querySelectorAll(`[${ROOM_ATTRIBUTE}]`)) scroller.removeAttribute(ROOM_ATTRIBUTE);
}

/**
 * Keeps these controls in reach while the message with this toast id shows, until `letGoOfAll`. The page gets room at
 * its end for the message (tailwind.css), as does the body of any open sheet or dialog the message is over, and
 * whichever holds the control scrolls if the message covers it. For a control neither can scroll, the toasts rise
 * instead. A confirm box the message is over is centred in what is above the message, and nothing behind it counts until
 * it has gone. This measures again when the layout moves, such as when a phone's keyboard closes and its sheet drops, or
 * when anything on the page puts a control under the message, and scrolls again only if the person hasn't. What opened a
 * dialog counts once the dialog has gone. Several saves can be lost at once and one message speaks for them all, so these
 * join the ones already kept. A page may swap a control for another while it saves, or once it is pressed, so for one
 * that is gone it is the closest thing around it still there.
 */
export function keepInReach(presses: readonly Press[], messageId: string) {
  stopKeeping();
  kept = [...kept, presses];
  let shown: HTMLElement | null = null;
  let behind = 0;
  // Where each press's scroller was left, or null once the person has scrolled it.
  let left = new Map<Press, Place | null>();
  // Presses measured before the layout last moved.
  const unmeasured = new Set<Press>();
  // What `arrivals` watches, and the part of the window it watches for them.
  let watched: readonly Element[] = [];
  let place = "";
  /** Where the message rests. Reading that can take the toaster's mark off and put it back, which isn't a change to measure again for. */
  const measureRest = (message: HTMLElement): Box => {
    const rest = restOf(message);
    page.takeRecords();
    return rest;
  };
  /** Measures again when one of these comes under the message, whatever moved it. */
  const watch = (controls: readonly Element[], rest: Box) => {
    const { clientWidth, clientHeight } = document.documentElement;
    const rootMargin = [-rest.top, rest.right - clientWidth, rest.bottom - clientHeight, -rest.left].map((side) => `${side}px`).join(" ");
    // A new watch reports what is under the message already, which would start another for good.
    if (rootMargin === place && isSame(controls, watched)) return;
    [watched, place] = [controls, rootMargin];
    arrivals.disconnect();
    // The root is named because rootMargin otherwise counts from the outermost window, not a frame's own.
    // Beside the message with nothing under it still counts as meeting it, so a hundredth has to be.
    arrivals = new IntersectionObserver((entries) => { if (entries.some(({ isIntersecting }) => isIntersecting)) onMove(); }, { root: document, rootMargin, threshold: 0.01 });
    for (const control of controls) arrivals.observe(control);
  };
  const settle = (moved: boolean) => {
    const message = document.querySelector<HTMLElement>(`[data-ouro-toast-id="${messageId}"]`);
    if (message !== shown) {
      shown = message;
      left = new Map();
      size.disconnect();
      arrivals.disconnect();
      watched = [];
      unmark();
      if (message) size.observe(message);
    }
    if (!message) return;
    // The last press with anything still on the page: the one in the dialog, then the one that opened it.
    const current = kept.flatMap((group) => group.filter((press) => press.some(isOnPage)).slice(-1));
    // The phone's menu keeps its sheet on the page, hidden, while it is closed.
    const scrollers = [...document.querySelectorAll<HTMLElement>(LAYER_SCROLLER)].filter((scroller) => !scroller.closest("[hidden]"));
    if (moved) for (const press of current) unmeasured.add(press);
    const controls = current.map(controlOf);
    if (moved || toastsBehind(message) !== behind || !isSame(controls, watched)) watch(controls, measureRest(message));
    const boxes = [...document.querySelectorAll<HTMLElement>(CONFIRM_BOX)];
    // Keyboard focus under the message sends it to the window's top: this measures once it is back. A confirm box gets its
    // room meanwhile, because the message comes back only once the box's focused button is clear of the bottom.
    if (!boxes.length && message.closest(TOASTS)!.hasAttribute(TOASTER_MOVED)) return;
    // Rising above a control behind a confirm box would put the message over the box.
    if (boxes.length) for (const press of current) {
      const control = controlOf(press);
      if (!control.matches(KEEP_CLEAR)) continue;
      control.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
      left.delete(press);
    }
    // The page behind an open sheet or dialog stays still. Its control's turn comes once that has gone.
    const due = boxes.length ? [] : current.filter((press) => (unmeasured.has(press) || !left.has(press)) && !(scrollers.length && scrollerOf(controlOf(press)) === window));
    if (!due.length && !scrollers.length && !boxes.length && toastsBehind(message) === behind) return;
    for (const press of due) unmeasured.delete(press);
    behind = toastsBehind(message);
    // Before the room below makes a scroller longer.
    for (const [press, place] of left) if (place && hasScrolledFrom(place)) left.set(press, null);

    const rest = measureRest(message);
    const root = document.documentElement;
    root.style.setProperty("--sj-message-height", `${heightOf(message)}px`);
    // Enough wherever a sheet or dialog's body ends, since that is never below the window.
    root.style.setProperty("--sj-message-room", `${root.clientHeight - rest.top + GAP}px`);
    // Room already given stays: it is what moved the body's end.
    for (const scroller of scrollers) if (overlap(layoutOf(scroller), rest)) scroller.setAttribute(ROOM_ATTRIBUTE, "");
    for (const box of boxes) {
      const around = box.parentElement!;
      if (around.hasAttribute(ROOM_ATTRIBUTE) || !overlap(layoutOf(box), rest)) continue;
      around.setAttribute(ROOM_ATTRIBUTE, "");
      // A box that now has to scroll starts at its title, which can leave the button with focus out of sight below.
      box.querySelector(":focus")?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }

    const unscrolled = due.filter((press) => left.get(press) !== null);
    for (const scroller of new Set(unscrolled.map(controlOf).map(scrollerOf))) {
      const here = unscrolled.filter((press) => scrollerOf(controlOf(press)) === scroller);
      const controls = here.map(controlOf);
      if (!scroller) {
        for (const control of controls) control.setAttribute(KEEP_CLEAR_ATTRIBUTE, "");
        for (const press of here) left.set(press, { scroller: window, at: window.scrollY });
        continue;
      }
      const by = scroller instanceof HTMLElement ? scrollNeeded(controls, asDrawnIn(scroller, rest), scroller.getBoundingClientRect().top) : scrollNeeded(controls, rest, 0);
      if (by) scroller.scrollBy({ top: by, behavior: "instant" });
      for (const press of here) left.set(press, { scroller, at: scrolledTo(scroller) });
    }
  };
  const onMove = () => settle(true);
  // The message grows when the window narrows.
  const size = new ResizeObserver(onMove);
  let arrivals = new IntersectionObserver(onMove);
  // The toaster draws the message later, and draws a new one when the last was still leaving.
  const page = new MutationObserver((changes) => {
    const moved = changes.some(({ type, target }) => type === "attributes" && (target as Element).matches(SHEET_VIEWPORT));
    if (moved || changes.some(({ attributeName }) => attributeName !== "style")) settle(moved);
  });
  page.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden", TOASTER_MOVED] });
  window.addEventListener("resize", onMove);
  stopKeeping = () => {
    page.disconnect();
    size.disconnect();
    arrivals.disconnect();
    window.removeEventListener("resize", onMove);
  };
  settle(false);
}

/** Lets go of every control that was kept in reach. */
export function letGoOfAll() {
  stopKeeping();
  kept = [];
  unmark();
}
