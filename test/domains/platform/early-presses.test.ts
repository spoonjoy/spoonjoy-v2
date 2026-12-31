import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EARLY_PRESSES_BOOTSTRAP, replayEarlyPresses } from "~/domains/platform";

/** Puts the server's page up with the inline script running, before React. */
function serve(html: string): void {
  document.body.innerHTML = html;
  new Function("w", `(${EARLY_PRESSES_BOOTSTRAP})(w);`)(window);
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

/** What React would hear, on the document, once it listens. */
function listen(type = "click"): string[] {
  const heard: string[] = [];
  const note = (event: Event) => heard.push((event.target as HTMLElement).id);
  document.addEventListener(type, note, true);
  stops.push(() => document.removeEventListener(type, note, true));
  return heard;
}

let stops: (() => void)[] = [];

describe("early presses", () => {
  beforeEach(() => vi.useFakeTimers());

  afterEach(() => {
    window.sjEarlyPresses?.stop();
    delete window.sjEarlyPresses;
    for (const stop of stops) stop();
    stops = [];
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("holds a press on a button and gives it back once, from the icon inside it too", () => {
    serve('<button type="button" id="report"><span id="icon"></span></button>');
    const heard = listen();
    get("#icon").click();
    expect(heard).toEqual([]);
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["report"]);
    replayEarlyPresses();
    get("#report").click();
    vi.runAllTimers();
    expect(heard).toEqual(["report", "report"]);
  });

  it("gives presses back in order, the last one of a button pressed again and each one of a stepper's", () => {
    serve('<button type="button" id="save"></button><button type="button" id="more" data-ouro-part="increment"></button><i role="switch" id="unit"></i>');
    const heard = listen();
    for (const id of ["more", "save", "more", "save", "unit"]) get(`#${id}`).click();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["more", "more", "save", "unit"]);
  });

  it("keeps a press's mousedown from React until the page is ready", () => {
    serve('<button type="button" id="menu"></button><p id="text"></p>');
    const heard = listen("mousedown");
    const down = () => new MouseEvent("mousedown", { bubbles: true });
    get("#menu").dispatchEvent(down());
    get("#text").dispatchEvent(down());
    expect(heard).toEqual(["text"]);
    replayEarlyPresses();
    get("#menu").dispatchEvent(down());
    expect(heard).toEqual(["text", "menu"]);
  });

  it("ends on the choice pressed last, after a change of mind and back", () => {
    serve('<button role="radio" id="need"></button><button role="radio" id="basket"></button>');
    const heard = listen();
    for (const id of ["need", "basket", "need"]) get(`#${id}`).click();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["basket", "need"]);
  });

  it("lets the browser turn its own checkboxes and radios at once, and tells React once it listens", () => {
    serve('<label id="label"><input type="checkbox" id="done"></label><input type="radio" name="from" id="file" checked><input type="radio" name="from" id="other">');
    const heard = listen();
    get("#label").click();
    get("#other").click();
    const states = () => ["done", "file", "other"].map((id) => get<HTMLInputElement>(`#${id}`).checked);
    expect(states()).toEqual([true, false, true]);
    expect(heard).not.toContain("done");
    const changed = listen("change");
    replayEarlyPresses();
    vi.runAllTimers();
    expect(changed).toEqual(["done", "other"]);
    expect(states()).toEqual([true, false, true]);
  });

  it("tells React only the last choice of a group, after the choices it depends on", () => {
    serve('<input type="radio" name="app" id="mealie" checked><input type="radio" name="app" id="spoonjoy"><input type="radio" name="from" id="backup">');
    for (const id of ["spoonjoy", "backup", "mealie"]) get(`#${id}`).click();
    const changed = listen("change");
    replayEarlyPresses();
    vi.runAllTimers();
    expect(changed).toEqual(["backup", "mealie"]);
  });

  it("holds a form's send button back while a change in that form is still to be made", () => {
    serve('<form method="post" id="form"><button type="button" role="checkbox" id="box"></button><button id="send"></button></form><form method="post"><input type="checkbox" id="own"><button id="other"></button></form>');
    const sent: string[] = [];
    for (const form of document.querySelectorAll("form")) form.addEventListener("submit", (event) => { event.preventDefault(); sent.push(form.id || "other"); });
    get("#box").click();
    get("#own").click();
    get("#send").click();
    get("#other").click();
    expect(sent).toEqual(["other"]);
    const heard = listen();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["box", "own", "send"]);
    expect(sent).toEqual(["other", "form"]);
  });

  it("leaves the send to the browser after a press that changes nothing the form sends", () => {
    serve('<form method="post"><button type="button" id="reveal" aria-pressed="false"></button><button id="send"></button></form>');
    const sent = vi.fn((event: Event) => event.preventDefault());
    get("form").addEventListener("submit", sent);
    get("#reveal").click();
    get("#send").click();
    expect(sent).toHaveBeenCalledOnce();
  });

  it("lets a press made while the older ones are given back come after them", () => {
    serve('<button type="button" id="first"></button><input type="radio" name="from" id="server" checked><input type="radio" name="from" id="backup"><form method="post"><button type="button" role="checkbox" id="box"></button><button id="send"></button></form>');
    get("form").addEventListener("submit", (event) => event.preventDefault());
    for (const id of ["first", "server", "box"]) get(`#${id}`).click();
    const heard = listen();
    replayEarlyPresses();
    get("#backup").click();
    get("#send").click();
    vi.runAllTimers();
    expect(heard).toEqual(["first", "box", "backup", "send"]);
    expect(get<HTMLInputElement>("#backup").checked).toBe(true);
  });

  it("holds a send behind any press in its form while presses are given back", () => {
    serve('<form method="post"><button type="button" id="remove"></button><button id="send"></button></form>');
    get("form").addEventListener("submit", (event) => event.preventDefault());
    get("#remove").click();
    const heard = listen();
    replayEarlyPresses();
    get("#send").click();
    vi.runAllTimers();
    expect(heard).toEqual(["remove", "send"]);
  });

  it("sends the form on Enter in a checkbox that is a button, and leaves the box as it is", () => {
    serve('<form><button type="button" role="checkbox" id="box"></button><button id="send"></button></form><button type="button" role="checkbox" id="alone"></button><button type="button" id="plain"></button>');
    get("form").addEventListener("submit", (event) => event.preventDefault());
    const enter = (id: string, key = "Enter") => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      get(`#${id}`).dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([enter("box"), enter("alone"), enter("plain"), enter("box", " ")]).toEqual([true, true, false, false]);
    const heard = listen();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["send"]);
  });

  it("leaves links, disclosures, form sends and plain text to the browser", () => {
    serve('<a href="#cook" id="cook"></a><details><summary id="more"></summary></details><form method="post"><button id="send"></button></form><p id="text"></p>');
    get("form").addEventListener("submit", (event) => event.preventDefault());
    const heard = listen();
    for (const id of ["cook", "more", "send", "text"]) get(`#${id}`).click();
    expect(heard).toEqual(["cook", "more", "send", "text"]);
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toHaveLength(4);
  });

  it("holds the send of a form only React can send", () => {
    serve('<form><button id="send"></button></form><button id="alone"></button>');
    const sent = vi.fn((event: Event) => event.preventDefault());
    get("form").addEventListener("submit", sent);
    const heard = listen();
    get("#send").click();
    get("#alone").click();
    expect(heard).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["send", "alone"]);
    expect(sent).toHaveBeenCalledOnce();
  });

  it("drops a press on something an earlier press covered or took away", () => {
    serve('<main><button type="button" id="open"></button><button type="button" id="behind"></button></main><button type="button" id="gone"></button><button type="button" id="last"></button>');
    get("#open").addEventListener("click", () => {
      get("main").setAttribute("aria-hidden", "true");
      get("#gone").remove();
    });
    for (const id of ["open", "behind", "gone", "last"]) get(`#${id}`).click();
    const heard = listen();
    replayEarlyPresses();
    vi.runAllTimers();
    expect(heard).toEqual(["open", "last"]);
  });

  it("does nothing on a page without the script", () => {
    expect(() => replayEarlyPresses()).not.toThrow();
  });
});
