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
 * TODO(ouro-hx: early-presses, ourostack/ouro-ui#7879): any server-rendered app needs this. Ouro UI's site has its own (site/src/early-input.ts),
 * which no app can install and which keeps only the last tap.
 */

interface EarlyPress {
  control: HTMLElement;
  /** What the browser made of a radio or checkbox of its own. */
  checked?: boolean;
}

declare global {
  interface Window {
    sjEarlyPresses?: { held: EarlyPress[]; ready: boolean; giving: boolean; stop: () => void };
  }
}

/**
 * Plain ES5 with no imports, so it can run before the app's bundle. It also keeps the parts of a press (mousedown and
 * the like) from React: a menu that opened on mousedown would be closed again by the press that is given back.
 */
export const EARLY_PRESSES_BOOTSTRAP = `function (w) {
  var held = [];
  var parts = ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend"];
  var choices = 'input[type="checkbox"],input[type="radio"]';
  var controls = 'a[href],summary,button,input[type="button"],input[type="submit"],[role="button"],[role="checkbox"],[role="switch"],[role="radio"],[role="tab"],' + choices;
  var counts = '[data-ouro-part="increment"],[data-ouro-part="decrement"]';
  // A change the page hasn't made yet: sending the form now would send it without that change. Before the page is ready
  // only these count, so a button like "Show password" can't keep somebody from signing in.
  var changes = '[role="checkbox"],[role="switch"],[role="radio"],' + counts;
  var unmade = function (form) {
    return held.some(function (one) { return form.contains(one.control) && (w.sjEarlyPresses.ready || one.control.matches(changes)); });
  };
  var waiting = function (event) {
    if (w.sjEarlyPresses.giving) return null;
    var control = event.target.closest && event.target.closest(controls);
    if (!control || control.matches("a[href],summary")) return null;
    if (control.type === "submit" && control.form && control.form.hasAttribute("method") && !unmade(control.form)) return null;
    return control;
  };
  var part = function (event) {
    if (waiting(event)) event.stopImmediatePropagation();
  };
  var press = function (event) {
    var control = waiting(event);
    if (!control) return;
    event.stopImmediatePropagation();
    // Nothing seems to happen, so people press again: only a stepper means each press. Of the others the last one
    // counts, so somebody who changes their mind and back ends on what they pressed last.
    var again = function (one) {
      return one === control || (control.type === "radio" && one.type === "radio" && one.name === control.name && one.form === control.form);
    };
    if (!control.matches(counts)) {
      for (var i = held.length - 1; i >= 0; i--) if (again(held[i].control)) held.splice(i, 1);
    }
    if (control.matches(choices)) {
      held.push({ control: control, checked: control.checked });
    } else {
      event.preventDefault();
      held.push({ control: control });
    }
  };
  // A checkbox that is a button: Enter sends its form, and only Space turns it.
  var key = function (event) {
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
    ready: false,
    giving: false,
    stop: function () {
      parts.forEach(function (type) { w.removeEventListener(type, part, true); });
      w.removeEventListener("click", press, true);
      w.removeEventListener("keydown", key, true);
    }
  };
}`;

/**
 * Call once React has taken the page over. Each press gets a turn of its own, so the page can answer the one before.
 * A press made meanwhile joins the end, so it is never overtaken or undone by an older one.
 */
export function replayEarlyPresses(): void {
  const early = window.sjEarlyPresses;
  if (!early) return;
  early.ready = true;
  const done = () => {
    early.stop();
    delete window.sjEarlyPresses;
  };
  if (!early.held.length) return done();
  const next = () => {
    const press = early.held.shift();
    if (!press) return done();
    early.giving = true;
    const { control, checked } = press;
    // The browser has made a radio's or checkbox's change already; making it again from the other side tells React.
    if (checked !== undefined) (control as HTMLInputElement).checked = !checked;
    // Skipped: a button gone from the page, or behind a dialog that an earlier press opened. A finger couldn't reach it.
    if (checked !== undefined || (control.isConnected && !control.parentElement?.closest('[inert],[aria-hidden="true"]'))) control.click();
    early.giving = false;
    setTimeout(next);
  };
  setTimeout(next);
}
