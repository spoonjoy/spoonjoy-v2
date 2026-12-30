/**
 * Keeps a press made before React has taken the page over, and gives it back once it has.
 *
 * The server's page shows its buttons at once, but on a slow phone they can do nothing for seconds. A press in that
 * time used to be dropped without a word (#1845). `EARLY_PRESSES_BOOTSTRAP` runs inline, first in the body, and holds
 * each press on a control that needs React; `replayEarlyPresses` presses them again, in order, once the page is ready.
 *
 * What the browser does by itself is left to it: links, disclosures, choosing a radio or a checkbox, and sending a form
 * that says how it is sent.
 *
 * TODO(ouro-hx: early-presses): any server-rendered app needs this, so it belongs in Ouro UI.
 */

interface EarlyPress {
  control: HTMLElement;
  /** "mouse", "touch" or "pen", or "" for a press from the keyboard or a screen reader. */
  pointer: string;
  /** What the browser made of a radio or checkbox of its own. */
  checked?: boolean;
}

declare global {
  interface Window {
    sjEarlyPresses?: { held: EarlyPress[]; stop: () => void };
  }
}

/**
 * Plain ES5 with no imports, so it can run before the app's bundle. It also keeps the parts of a press (mousedown and
 * the like) from React: a menu that opened on mousedown would be closed again by the press that is given back.
 */
export const EARLY_PRESSES_BOOTSTRAP = `function (w) {
  var held = [];
  var pointer = "";
  var parts = ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend"];
  var choices = 'input[type="checkbox"],input[type="radio"]';
  var controls = 'a[href],summary,button,input[type="button"],input[type="submit"],[role="button"],[role="checkbox"],[role="switch"],[role="radio"],[role="tab"],' + choices;
  var counts = '[data-ouro-part="increment"],[data-ouro-part="decrement"]';
  var waiting = function (event) {
    var control = event.target.closest && event.target.closest(controls);
    if (!control || control.matches("a[href],summary")) return null;
    if (control.type === "submit" && control.form && control.form.hasAttribute("method")) return null;
    return control;
  };
  var part = function (event) {
    if (event.type === "pointerdown") pointer = event.pointerType;
    if (waiting(event)) event.stopImmediatePropagation();
  };
  var press = function (event) {
    var control = waiting(event);
    var by = pointer;
    pointer = "";
    if (!control) return;
    event.stopImmediatePropagation();
    // Nothing seems to happen, so people press again: only a stepper means each press. Of the others the last one
    // counts, so somebody who changes their mind and back ends on what they pressed last.
    if (control.matches(counts)) {
      by = "";
    } else {
      for (var i = held.length - 1; i >= 0; i--) if (held[i].control === control) held.splice(i, 1);
    }
    if (control.matches(choices)) {
      held.push({ control: control, pointer: by, checked: control.checked });
    } else {
      event.preventDefault();
      held.push({ control: control, pointer: by });
    }
  };
  // A checkbox that is a button: Enter sends its form, and only Space turns it.
  var key = function (event) {
    pointer = "";
    var box = event.key === "Enter" && event.target.closest && event.target.closest('button[role="checkbox"]');
    if (!box) return;
    event.preventDefault();
    var send = box.form && box.form.querySelector('button:not([type="button"]):not([type="reset"]),input[type="submit"]');
    if (send) send.click();
  };
  parts.forEach(function (type) { w.addEventListener(type, part, { capture: true, passive: true }); });
  w.addEventListener("click", press, true);
  w.addEventListener("keydown", key, true);
  w.sjEarlyPresses = {
    held: held,
    stop: function () {
      parts.forEach(function (type) { w.removeEventListener(type, part, true); });
      w.removeEventListener("click", press, true);
      w.removeEventListener("keydown", key, true);
    }
  };
}`;

/**
 * A press without a pointer is a click alone, and so is a stepper's: it would count the parts of a press as well.
 * Any other is the whole press, as a finger or a mouse makes it: a menu opens on its mousedown, and a dialog that a
 * finger opened keeps the phone's keyboard down.
 */
function pressAgain(control: HTMLElement, pointerType: string): void {
  if (!pointerType) return control.click();
  const init = { bubbles: true, cancelable: true, composed: true, detail: 1 };
  control.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType, isPrimary: true }));
  control.dispatchEvent(new MouseEvent("mousedown", init));
  control.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerType, isPrimary: true }));
  control.dispatchEvent(new MouseEvent("mouseup", init));
  control.dispatchEvent(new MouseEvent("click", init));
}

/** Call once React has taken the page over. Each press gets a turn of its own, so the page can answer the one before. */
export function replayEarlyPresses(): void {
  const early = window.sjEarlyPresses;
  if (!early) return;
  delete window.sjEarlyPresses;
  early.stop();
  const next = () => {
    const press = early.held.shift();
    if (!press) return;
    const { control, pointer, checked } = press;
    if (checked !== undefined) {
      // The browser has made this choice already; making it again from the other side is what tells React.
      (control as HTMLInputElement).checked = !checked;
      control.click();
    } else if (control.isConnected && !control.parentElement?.closest('[inert],[aria-hidden="true"]')) {
      // Otherwise it is gone from the page, or behind a dialog that an earlier press opened: a finger couldn't reach it either.
      pressAgain(control, pointer);
    }
    setTimeout(next);
  };
  setTimeout(next);
}
