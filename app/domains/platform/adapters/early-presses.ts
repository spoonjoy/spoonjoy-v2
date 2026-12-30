/**
 * Keeps a press made before React has taken the page over, and gives it back once it has.
 *
 * The server's page shows its buttons at once, but on a slow phone they can do nothing for seconds. A press in that
 * time used to be dropped without a word (#1845). `EARLY_PRESSES_BOOTSTRAP` runs inline, first in the body, and holds
 * each press on a control that needs React; `replayEarlyPresses` presses them again, in order, once the page is ready.
 *
 * What the browser does by itself is left to it: links, disclosures, and sending a form that says how it is sent.
 *
 * TODO(ouro-hx: early-presses): any server-rendered app needs this, so it belongs in Ouro UI.
 */

interface EarlyPresses {
  held: HTMLElement[];
  stop: () => void;
}

declare global {
  interface Window {
    sjEarlyPresses?: EarlyPresses;
  }
}

/**
 * Plain ES5 with no imports, so it can run before the app's bundle. It also keeps the parts of a press (mousedown and
 * the like) from React: a menu that opened on mousedown would be closed again by the click that is given back.
 */
export const EARLY_PRESSES_BOOTSTRAP = `function (w) {
  var held = [];
  var parts = ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend"];
  var controls = 'a[href],summary,button,input[type="checkbox"],input[type="radio"],input[type="button"],input[type="submit"],[role="button"],[role="checkbox"],[role="switch"],[role="radio"],[role="tab"]';
  var counts = '[data-ouro-part="increment"],[data-ouro-part="decrement"]';
  var waiting = function (event) {
    var control = event.target.closest && event.target.closest(controls);
    if (!control || control.matches("a[href],summary")) return null;
    if (control.type === "submit" && control.form && control.form.hasAttribute("method")) return null;
    return control;
  };
  var part = function (event) {
    if (waiting(event)) event.stopImmediatePropagation();
  };
  var press = function (event) {
    var control = waiting(event);
    if (!control) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Nothing seems to happen, so people press again: only a stepper means each press.
    if (held.indexOf(control) < 0 || control.matches(counts)) held.push(control);
  };
  parts.forEach(function (type) { w.addEventListener(type, part, { capture: true, passive: true }); });
  w.addEventListener("click", press, true);
  w.sjEarlyPresses = {
    held: held,
    stop: function () {
      parts.forEach(function (type) { w.removeEventListener(type, part, true); });
      w.removeEventListener("click", press, true);
    }
  };
}`;

/** Call once React has taken the page over. Each press gets a turn of its own, so the page can answer the one before. */
export function replayEarlyPresses(): void {
  const early = window.sjEarlyPresses;
  if (!early) return;
  delete window.sjEarlyPresses;
  early.stop();
  const next = () => {
    const control = early.held.shift();
    if (!control) return;
    // Behind a dialog that an earlier press opened, or gone from the page: a finger couldn't reach it either. A
    // checkbox's own input is always hidden from screen readers, so only what is around the control counts.
    if (control.isConnected && !control.parentElement?.closest('[inert],[aria-hidden="true"]')) control.click();
    setTimeout(next);
  };
  setTimeout(next);
}
