export { lastInput, lastPress };

// The keys that move focus, as in Fluent's keyborg. Shift+Tab is Tab with a modifier.
const focusKeys = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/** The marks ouro-base's keyboard-only focus rings read after a press: on the focused element, and on the elements around it. */
const PRESSED_FOCUS = "data-ouro-pressed-focus";
const PRESSED_WITHIN = "data-ouro-pressed-within";
// The elements ouro-base's rules read the within-mark on: the box one or two levels above a field's input, textarea or
// rich editor, and these field hosts anywhere above what has focus.
const FIELD_INPUT = "input,textarea,[data-ouro-composer-editor]";
const PRESSED_WITHIN_HOST = ".ouro-field-cue,[data-ouro-composer-frame],[data-ouro-input-group],[data-ouro-number-field-group]";

// The modality of the last press or key that moves focus, once there has been one.
let current: "keyboard" | "pointer" | undefined;

// Marks an element that has focus after a press, and the field wrappers around it, and unmarks them after a key that moves
// focus: attributes on the focused element and the ancestors ouro-base's rules read, so a switch between keyboard and
// pointer restyles them, not every element a rule on <html> reaches (#2524). The fields' rules read the ancestors' mark
// rather than a :has() on the focused one, because a :has() on an attribute that changes restyles far more than its
// subjects (an open X-ray's outlines). Only the field wrappers are marked, not every ancestor up to <body>: a mark on the
// page's own chrome restyles all of it on each press.
function mark(element: EventTarget | null, pressed = current === "pointer"): void {
  // The page itself holds focus when nothing does; it is no control and draws no ring.
  if (!(element instanceof Element) || element === document.body) return;
  // An element already marked as wanted has had its wrappers marked with it, so a repeated focus event walks nothing.
  if (element.hasAttribute(PRESSED_FOCUS) === pressed) return;
  // Forced, toggleAttribute writes only when a mark changes, so a press on an element already marked restyles nothing.
  element.toggleAttribute(PRESSED_FOCUS, pressed);
  const field = element.matches(FIELD_INPUT);
  // A field's own box is its parent or grandparent; depth counts only for a field.
  for (let around = element.parentElement, depth = 0; around && around !== document.body; around = around.parentElement)
    if ((field && ++depth < 3) || around.matches(PRESSED_WITHIN_HOST)) around.toggleAttribute(PRESSED_WITHIN, pressed);
}

// Written to <html> only after the first press or key: the server HTML and the
// first client render carry no attribute, so hydration never differs, and reading it forces no layout. Ouro-base
// reads only data-ouro-input-seen, written once at the first input and never changed, so no later switch restyles
// the page; no rule reads data-ouro-modality, whose value switches.
function modality(next: "keyboard" | "pointer"): void {
  const root = document.documentElement;
  if (root.getAttribute("data-ouro-modality") === next && root.hasAttribute("data-ouro-input-seen")) return;
  current = next;
  root.toggleAttribute("data-ouro-input-seen", true);
  root.setAttribute("data-ouro-modality", next);
  mark(document.activeElement);
}

// The pointer type of the last `pointerdown` (or mouse or pen `pointermove`) on the document, or "keyboard" after a later key press.
let input = "";
// The same, for presses and keys only: a moving pointer leaves it as it was.
let pressed = "";

/**
 * How the user last interacted with the page: "mouse", "touch" or "pen" (the last
 * `pointerdown`, or a mouse or pen moving), "keyboard" after a later key press, or ""
 * before any of these.
 * Overlays read it when they open: a controlled `Dialog` focuses its popup rather
 * than its first input after a tap (the app's own button opened it, so Dialog never
 * saw the press), and a `Tooltip` never opens after a touch.
 *
 * The same listeners keep `data-ouro-modality="keyboard"` or `"pointer"` on `<html>`: `pointer` after a press and
 * `keyboard` after a key that moves focus (Tab and Shift+Tab, the arrows, Home, End, Page Up, Page Down), as in Fluent's
 * keyborg; Escape, Enter, a shortcut or a typed character leaves it as it was. For `ouro-base`'s keyboard-only focus rings
 * they mark the focused element with `data-ouro-pressed-focus` after a press. Before any input they write no marks,
 * and focus a script moves wears no ring: a ring follows a key that moves focus. Moving the mouse changes neither.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * const tapped = lastInput() === "touch" || lastInput() === "pen";
 * @claim "Overlays read it when they open" registry/ouro/lib/ouro/last-input.test.ts verify:testExists(registry/ouro/lib/ouro/last-input.test.ts::records the pointer type of a press, and keyboard after a key press)
 * @claim "Overlays read it when they open" registry/ouro/components/ouro/dialog/dialog.touch.test.tsx verify:testExists(registry/ouro/components/ouro/dialog/dialog.touch.test.tsx::initial focus in a controlled dialog opened from the app's own button > focuses the centered popup, not its first input, after a tap)
 * @claim "The same listeners keep" registry/ouro/lib/ouro/last-input.test.ts verify:testExists(registry/ouro/lib/ouro/last-input.test.ts::switches to keyboard only on a key that moves focus: Tab and Shift+Tab, the arrows, Home, End, Page Up and Page Down)
 * @claim "they mark the focused element" registry/ouro/lib/ouro/last-input.test.ts verify:testExists(registry/ouro/lib/ouro/last-input.test.ts::marks the focused element after a press and unmarks it after a key, when focus leaves, and never marks the page)
 * @claim "Before any input they write no marks" registry/ouro/lib/ouro/last-input.test.ts verify:testExists(registry/ouro/lib/ouro/last-input.test.ts::hides the ring on script focus before any input, shows it on the first Tab, and hides it on script focus after a press)
 */
function lastInput(): string {
  return input;
}

/**
 * What the user last pressed on the page's document: "mouse", "touch" or "pen" after a
 * `pointerdown`, "keyboard" after a later key, or "" before either. Unlike `lastInput()`,
 * a moving mouse or pen leaves it as it was, so a change a key asked for is still the
 * key's when the mouse moves before it lands: a `Switch` turned by a key lands its thumb at once.
 *
 * Internal: Ouro UI components use it; apps don't need to.
 *
 * @example
 * const keyed = lastPress() === "keyboard";
 * @claim "a moving mouse or pen leaves it as it was" registry/ouro/lib/ouro/last-input.test.ts verify:testExists(registry/ouro/lib/ouro/last-input.test.ts::records the last press or key, which a moving mouse or pen leaves as it was)
 */
function lastPress(): string {
  return pressed;
}

// From module load, not from the first overlay's mount: an app that mounts its Dialog on
// the tap that opens it (`{editing && <Dialog open … />}`) must still see that tap. The
// capture phase means nothing can stop it.
/* istanbul ignore else @preserve -- the else path is server rendering, which has no document */
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      input = pressed = event.pointerType;
      modality("pointer");
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      input = pressed = "keyboard";
      // Only a key that moves focus shows the keyboard is steering: Escape, Enter, a shortcut such as ⌘K or a typed character is not.
      if (focusKeys.has(event.key)) modality("keyboard");
    },
    true,
  );
  // Focus that lands takes the mark the last press or key calls for; focus that leaves takes none away with it.
  document.addEventListener("focusin", (event) => mark(event.target), true);
  document.addEventListener(
    "focusout",
    (event) => {
      mark(event.target, false);
    },
    true,
  );
  // A moving mouse or pen is in use again, so a device with both a touchscreen and a
  // trackpad gets its hover back after a tap. Touch moves only during a press.
  document.addEventListener(
    "pointermove",
    (event) => {
      // A mouse that moves before any press or key is no input: WebKit reports one when a page lays out under a resting pointer.
      if (event.pointerType === "pen" || (event.pointerType === "mouse" && input)) input = event.pointerType;
    },
    true,
  );
}
