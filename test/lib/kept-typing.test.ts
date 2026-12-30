import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bringBackState, dropState, keepSent, keepTyping, noteState, sendTyping, setRouterBusy, typingChanged, typingTaken, typingUsed } from "~/lib/kept-typing";

function keptState(name: string, start: string): string | undefined {
  let kept: string | undefined;
  bringBackState(name, start, (text) => { kept = text; });
  return kept;
}

type AnyField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const NOTE = `<form method="post" action="/plan"><input type="hidden" name="date" value="2027-03-01"><input type="hidden" name="entryToken" value="t1"><input name="note"></form>`;

// happy-dom lacks this property, which browsers read from the attribute.
Object.defineProperty(HTMLOptionElement.prototype, "defaultSelected", {
  configurable: true,
  get(this: HTMLOptionElement) { return this.hasAttribute("selected"); },
});

let stop = () => {};

/** Shows a page and starts keeping its typing, as opening it does. */
function open(html: string, { path = "/plan", as = "ana" as string | null } = {}) {
  stop();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", path);
  document.body.innerHTML = html;
  stop = keepTyping(as);
}

const field = <T extends AnyField = HTMLInputElement>(name: string) => document.querySelector<T>(`[name="${name}"]`)!;

function write(name: string, text: string) {
  const target = field<AnyField>(name);
  target.value = text;
  target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

const submit = (selector = "form") => document.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const redrawn = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
/** What a page opened now would find for this path. */
const stored = (path = "/plan", as = "ana") => localStorage.getItem(`spoonjoy-typing:user:${as}:${path}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  localStorage.clear();
});

afterEach(() => {
  setRouterBusy(false);
  stop();
  stop = () => {};
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("typing kept across a closed page", () => {
  it("comes back in the same field, and tells the page it changed", () => {
    open(NOTE);
    write("note", "Eat out");
    const heard = vi.fn();
    document.addEventListener("input", heard, { once: true });
    open(NOTE);
    expect(field("note").value).toBe("Eat out");
    expect(heard).toHaveBeenCalledOnce();
  });

  it("comes back in a dialog's field once the dialog opens", async () => {
    open(NOTE);
    write("note", "Eat out");
    open("<main></main>");
    document.querySelector("main")!.innerHTML = NOTE;
    await redrawn();
    expect(field("note").value).toBe("Eat out");
  });

  it("stays with its own day, page and account", () => {
    open(NOTE);
    write("note", "Eat out");
    open(NOTE.replace("2027-03-01", "2027-03-02"));
    expect(field("note").value).toBe("");
    open(NOTE, { path: "/shopping-list" });
    expect(field("note").value).toBe("");
    open(NOTE);
    expect(field("note").value).toBe("Eat out");
    open(NOTE, { as: "ben" });
    expect(field("note").value).toBe("");
    open(NOTE);
    expect(field("note").value).toBe("");
  });

  it("gives way to a page that starts from something newer", () => {
    const bio = (text: string) => `<form method="post"><textarea name="bio">${text}</textarea></form>`;
    open(bio("Cook"));
    write("bio", "Cook and baker");
    open(bio("Chef"));
    expect(field("bio").value).toBe("Chef");
    open(bio("Cook"));
    expect(field("bio").value).toBe("Cook and baker");
  });

  it("forgets text the page now starts from, so it never comes back over a later save", () => {
    const bio = (text: string) => `<form method="post"><input name="motto" value="${text}"></form>`;
    localStorage.setItem("spoonjoy-typing:user:ana:/plan", JSON.stringify({
      at: Date.now(),
      kept: { [`${JSON.stringify(["", "", "motto"])}#0`]: { from: ["Cook"], text: "Baker", id: "d1", at: 1 } },
    }));
    open(bio("Baker"));
    expect(stored()).toBeNull();
  });

  it("drops what an edit page kept before saved text could be told from typing, and nothing else", () => {
    const pages = ["/recipes/a/edit", "/recipes/new"];
    for (const path of pages) localStorage.setItem(`spoonjoy-typing:user:ana:${path}`, JSON.stringify({ at: Date.now(), kept: {} }));
    open(NOTE);
    expect(pages.map((path) => stored(path) !== null)).toEqual([false, true]);
    open(NOTE, { path: "/recipes/a/edit" });
    write("note", "Eat out");
    open(NOTE);
    open(NOTE, { path: "/recipes/a/edit" });
    expect(field("note").value).toBe("Eat out");
  });

  it("doesn't put back what a tab opened before the update writes on an edit page later", async () => {
    const path = "/recipes/a/edit/";
    const bio = '<form method="post"><textarea name="bio"></textarea></form>';
    open(NOTE);
    localStorage.setItem(`spoonjoy-typing:user:ana:${path}`, JSON.stringify({
      at: Date.now(),
      kept: { [`${JSON.stringify(["", "", "bio"])}#0`]: { from: [""], text: "Old words", id: "d1", at: 1 } },
    }));
    window.history.replaceState(null, "", path);
    document.body.innerHTML = bio;
    await redrawn();
    expect(field("bio").value).toBe("");
    write("bio", "New words");
    open(bio, { path });
    expect(field("bio").value).toBe("New words");
  });

  it("follows a part of the page that moved, and goes with one that was removed", () => {
    const step = (id: string) => `<article data-typing-part="${id}" data-keep-typing="on"><textarea aria-label="Ingredients" id="${id}"></textarea></article>`;
    const text = (id: string) => (document.getElementById(id) as HTMLTextAreaElement).value;
    open(step("a") + step("b"));
    (document.getElementById("b") as HTMLTextAreaElement).value = "2 eggs";
    document.getElementById("b")!.dispatchEvent(new Event("input", { bubbles: true }));
    open(step("b") + step("a"));
    expect([text("a"), text("b")]).toEqual(["", "2 eggs"]);
    open(step("a"));
    expect(text("a")).toBe("");
  });

  it("keeps a number changed by its buttons, and written another way when its field is left", () => {
    const page = NOTE.replace('name="note"', 'name="scale" value="1"');
    open(page);
    typingChanged(field("scale"), "1");
    expect(stored()).toBeNull();
    field("scale").value = "1.25";
    typingChanged(field("scale"), "1");
    expect(stored()).toContain('"1.25"');
    write("scale", "1.50");
    field("scale").value = "1.5";
    window.dispatchEvent(new Event("pagehide"));
    open(page);
    expect(field("scale").value).toBe("1.5");
  });

  it("forgets text put back to how it started", () => {
    open(NOTE);
    write("note", "Eat out");
    write("note", "");
    expect(stored()).toBeNull();
    write("note", "");
    expect(stored()).toBeNull();
  });

  it("keeps a choice while the page still offers it", () => {
    const meal = (options: string) => `<form method="post"><select name="meal">${options}</select></form>`;
    const all = '<option value="lunch">Lunch</option><option value="dinner" selected>Dinner</option>';
    open(meal(all));
    write("meal", "lunch");
    open(meal('<option value="dinner">Dinner</option>'));
    expect(field("meal").value).toBe("dinner");
    open(meal(all));
    expect(field("meal").value).toBe("lunch");
  });

  it("reads a choice's start when none is marked, or there is none", () => {
    open('<form method="post"><select name="meal"><option>lunch</option><option>dinner</option></select><select name="none"></select></form>');
    write("meal", "dinner");
    write("none", "");
    write("meal", "lunch");
    expect(stored()).toBeNull();
  });

  it("brings back a time whose form starts at now", () => {
    const at = (time: string) => `<form method="post"><input type="datetime-local" name="cookedAt" value="${time}"></form>`;
    open(at("2027-03-01T10:00"));
    write("cookedAt", "2027-02-27T19:00");
    open(at("2027-03-01T11:30"));
    expect(field("cookedAt").value).toBe("2027-02-27T19:00");
  });

  it("tells apart fields without names by their labels, then by their order", () => {
    const page = '<div data-keep-typing="on"><label>Amount <input id="a"></label><input id="b" aria-label="Unit"><input id="c"><input id="d"></div>';
    const type = (id: string, text: string) => {
      const input = document.getElementById(id) as HTMLInputElement;
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    open(page);
    type("a", "2");
    type("b", "cups");
    type("d", "sifted");
    open(page);
    expect(["a", "b", "c", "d"].map((id) => (document.getElementById(id) as HTMLInputElement).value)).toEqual(["2", "cups", "", "sifted"]);
  });

  it("keeps what was typed before the page was ready to listen", () => {
    stop();
    document.body.innerHTML = NOTE;
    field("note").value = "Eat out";
    stop = keepTyping("ana");
    open(NOTE);
    expect(field("note").value).toBe("Eat out");
  });

  it("lasts a week", () => {
    localStorage.setItem("spoonjoy-typing:user:ana:/old", JSON.stringify({ at: Date.now() - 8 * 24 * 60 * 60_000, kept: {} }));
    localStorage.setItem("spoonjoy-typing:user:ana:/recent", JSON.stringify({ at: Date.now() - 6 * 24 * 60 * 60_000, kept: {} }));
    localStorage.setItem("spoonjoy-typing:user:ana:/broken", "{");
    localStorage.setItem("something-else", "stays");
    open(NOTE);
    expect(Object.keys(localStorage).sort()).toEqual(["something-else", "spoonjoy-typing:owner", "spoonjoy-typing:user:ana:/recent"]);
  });
});

describe("what isn't kept", () => {
  it.each([
    ["a password", '<form method="post"><input name="x" type="password"></form>'],
    ["a password being shown", '<form method="post"><input name="x" type="text" autocomplete="current-password"></form>'],
    ["a sign-in code", '<form method="post"><input name="x" autocomplete="one-time-code"></form>'],
    ["a search that suggests", '<form method="post"><input name="x" role="combobox"></form>'],
    ["a form that opts out", '<form method="post" data-keep-typing="off"><input name="x"></form>'],
    ["a search form", '<form method="get"><input name="x"></form>'],
    ["a form that names no method", '<form><input name="x"></form>'],
    ["a field outside any form", '<input name="x">'],
  ])("%s", (_what, html) => {
    open(html);
    write("x", "secret");
    expect(stored()).toBeNull();
  });

  it("an event from the document or a form itself", () => {
    open(NOTE);
    document.dispatchEvent(new Event("input"));
    document.querySelector("form")!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(stored()).toBeNull();
  });

  it("a secret of the app's own: each password field says so to the browser, or sits in a form that opts out", () => {
    const loose = readdirSync("app", { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.startsWith("components/ouro/"))
      .flatMap((file) => {
        const source = readFileSync(`app/${file}`, "utf8");
        return [...source.matchAll(/type="password"/g)]
          .filter(({ index }) => {
            const element = source.slice(source.lastIndexOf("<", index), source.indexOf("/>", index));
            const form = source.slice(source.lastIndexOf("orm method=\"post\"", index), index);
            return !/autoComplete="(new|current)-password"/.test(element) && !/^[^>]*data-keep-typing="off"/.test(form);
          })
          .map(() => file);
      });
    // The API playground's bearer token is in no form.
    expect(loose).toEqual(["routes/developers.playground.tsx"]);
  });
});

describe("signing out", () => {
  it("clears it all", () => {
    open(NOTE);
    write("note", "Eat out");
    open(NOTE, { as: null });
    expect(localStorage).toHaveLength(0);
    write("note", "Not mine to keep");
    noteState("/plan", "steps", "[]", "[1]");
    expect(localStorage).toHaveLength(0);
    expect(keptState("steps", "[]")).toBeUndefined();
    dropState("/plan", "steps");
  });

  it("leaves nothing for the next account, not even what the page still shows", () => {
    open(NOTE);
    write("note", "Eat out");
    noteState("/plan", "steps", "[]", "[1]");
    stop();
    keepTyping(null)();
    stop = keepTyping("ben");
    keepSent();
    expect(stored("/plan", "ben")).toBeNull();
  });

  it("in another tab stops this one writing it back", () => {
    open(NOTE);
    write("note", "Eat out");
    localStorage.clear();
    write("note", "Eat out tonight");
    expect(localStorage).toHaveLength(0);
  });
});

describe("sending", () => {
  it("takes it out of storage, so a page closed now doesn't offer to send it twice", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    setRouterBusy(true);
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(5000);
    expect(stored()).toBeNull();
  });

  it("keeps it again when the page still shows it once the answer is in", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    submit();
    setRouterBusy(true);
    setRouterBusy(false);
    open(NOTE);
    expect(field("note").value).toBe("Eat out");
  });

  it("keeps it again when the send never started", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    vi.advanceTimersByTime(1000);
    expect(stored()).toContain("Eat out");
  });

  it("takes it out again when the send starts late", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    vi.advanceTimersByTime(1000);
    setRouterBusy(true);
    expect(stored()).toBeNull();
    setRouterBusy(false);
    expect(stored()).toContain("Eat out");
  });

  it("takes it out when the send starts after another request ended", () => {
    open(NOTE);
    setRouterBusy(true);
    write("note", "Eat out");
    submit();
    setRouterBusy(false);
    expect(stored()).toContain("Eat out");
    setRouterBusy(true);
    expect(stored()).toBeNull();
  });

  it("finds the form again when its address gained a query", () => {
    open(NOTE);
    write("note", "Eat out");
    open(NOTE.replace("/plan", "/plan?week=2027-03-01"));
    expect(field("note").value).toBe("Eat out");
  });

  it("forgets it when the form emptied itself after the answer", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    setRouterBusy(true);
    field("note").value = "";
    setRouterBusy(false);
    expect(stored()).toBeNull();
  });

  it("keeps what is typed meanwhile", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    setRouterBusy(true);
    write("note", "Eat in");
    expect(stored()).toContain("Eat in");
  });

  it("knows a saved value as one to start from, so a later edit comes back over it", () => {
    const bio = (text: string) => `<form method="post"><input name="bio" value="${text}"></form>`;
    open(bio("Cook"));
    write("bio", "Baker");
    submit();
    write("bio", "Baker and cook");
    open(bio("Baker"));
    expect(field("bio").value).toBe("Baker and cook");
  });

  it("stays in storage through later requests once it was refused, even when it was sent during another request", () => {
    open(NOTE);
    setRouterBusy(true);
    write("note", "Eat out");
    submit();
    setRouterBusy(false);
    vi.advanceTimersByTime(10_000);
    setRouterBusy(true);
    expect(stored()).toContain("Eat out");
  });

  it("leaves another form's text, and a search form's submit, alone", () => {
    open(`${NOTE}<form method="post" id="other"><input name="other"></form><form method="get" id="search"></form>`);
    write("note", "Eat out");
    submit("#other");
    submit("#search");
    expect(stored()).toContain("Eat out");
  });

  it("takes the whole page's when the page sends it itself", () => {
    open('<form data-keep-typing="on"><input name="title"></form>');
    write("title", "Stew");
    noteState("/plan", "steps", "[]", "[1]");
    sendTyping();
    expect(stored()).toBeNull();
    keepSent();
    expect(stored()).toContain("Stew");
    expect(keptState("steps", "[]")).toBe("[1]");
    dropState("/elsewhere", "steps");
  });
});

describe("text that is finished with while the page still shows it", () => {
  it("isn't kept once the server took it, until it is changed or sent again", () => {
    open(`${NOTE}<div data-keep-typing="on"><input name="loose"></div>`);
    write("loose", "No form");
    write("note", "Eat out");
    submit();
    setRouterBusy(true);
    setRouterBusy(false);
    expect(stored()).toContain("Eat out");
    typingTaken("another form's");
    expect(stored()).toContain("Eat out");
    typingTaken("t1");
    keepSent();
    expect(stored()).not.toContain("Eat out");
    submit();
    keepSent();
    expect(stored()).toContain("Eat out");
    typingTaken("t1");
    write("note", "Eat out again");
    expect(stored()).toContain("Eat out again");
  });

  it("is still kept when it changed after it was sent", () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    write("note", "Eat in");
    typingTaken("t1");
    expect(stored()).toContain("Eat in");
  });

  it("isn't kept by leaving a box whose text was used", () => {
    open(NOTE);
    write("note", "2 eggs");
    typingUsed(field("note"));
    field("note").dispatchEvent(new Event("change", { bubbles: true }));
    expect(stored()).toBeNull();
  });
});

describe("another tab", () => {
  /** What this tab tells the others the server took while `act` runs. */
  async function told(act: () => void | Promise<void>): Promise<string[]> {
    // Not on Storage.prototype: happy-dom gives localStorage its own copy of the method when it is first used.
    const set = vi.spyOn(localStorage, "setItem");
    await act();
    return set.mock.calls.filter(([key]) => key === "spoonjoy-typing:taken").map(([, value]) => value);
  }
  const hear = (newValue: string | null, key = "spoonjoy-typing:taken") => window.dispatchEvent(new StorageEvent("storage", { key, newValue }));

  /** What another tab hears when this one sends its text and the form goes. */
  const sendAndGo = () => told(async () => {
    submit();
    document.body.innerHTML = "";
    await redrawn();
  });
  const justGo = () => told(async () => {
    document.body.innerHTML = "";
    await redrawn();
  });
  const inStorage = () => localStorage.getItem("spoonjoy-typing:user:ana:/plan")!;

  it("that carried on with this one's draft and sent it finishes with it here", async () => {
    open(NOTE);
    write("note", "Eat out");
    const kept = inStorage();
    open(NOTE);
    write("note", "Eat out tonight");
    const [taken] = await sendAndGo();

    localStorage.setItem("spoonjoy-typing:user:ana:/plan", kept);
    open(NOTE);
    hear(taken!);
    keepSent();
    expect(stored()).toBeNull();
    write("note", "Eat in");
    hear(taken!);
    expect(stored()).toContain("Eat in");
  });

  it("where the draft began finishes with it here too, unless it was changed here", async () => {
    open(NOTE);
    write("note", "Eat out");
    const kept = inStorage();
    write("note", "Eat out tonight");
    const [taken] = await sendAndGo();

    for (const [change, stays] of [[undefined, false], ["Eat in", true], ["Eat out tonight", false]] as const) {
      localStorage.setItem("spoonjoy-typing:user:ana:/plan", kept);
      open(NOTE);
      if (change) write("note", change);
      hear(taken!);
      keepSent();
      expect(stored() !== null, change).toBe(stays);
    }
  });

  it("that began the draft finishes with it once a copy of it was sent", async () => {
    open(NOTE);
    write("note", "Eat out");
    const { kept } = JSON.parse(inStorage()) as { kept: Record<string, { id: string; at: number }> };
    const [[key, { id, at }]] = Object.entries(kept) as [[string, { id: string; at: number }]];
    const taken = { page: "spoonjoy-typing:user:ana:/plan", key, id, text: "Eat out tonight", at: at + 1 };
    hear(JSON.stringify({ ...taken, id: "another draft", base: at }));
    hear(JSON.stringify({ ...taken, base: at - 1 }));
    expect(stored()).toContain("Eat out");
    hear(JSON.stringify({ ...taken, base: at }));
    expect(stored()).toBeNull();
  });

  it("that sent an older text leaves the newer one here, even after this tab was reloaded", async () => {
    open(NOTE);
    write("note", "Eat out");
    const kept = inStorage();
    const [taken] = await sendAndGo();
    localStorage.setItem("spoonjoy-typing:user:ana:/plan", kept);
    open(NOTE);
    write("note", "Eat out tonight");
    open(NOTE);
    hear(taken!);
    keepSent();
    expect(stored()).toContain("Eat out tonight");
  });

  it("hears of a send that only started once another request had long ended", async () => {
    open(NOTE);
    setRouterBusy(true);
    write("note", "Eat out");
    submit();
    setRouterBusy(false);
    vi.advanceTimersByTime(2000);
    setRouterBusy(true);
    expect(await justGo()).toHaveLength(1);
  });

  it("hears of a form that emptied itself once it was sent, the second time after a refusal", async () => {
    open(NOTE);
    write("note", "Eggs");
    for (let send = 0; send < 2; send += 1) {
      setRouterBusy(false);
      submit();
      setRouterBusy(true);
    }
    vi.advanceTimersByTime(1000);
    const reset = () => document.querySelector("form")!.dispatchEvent(new Event("reset", { bubbles: true }));
    expect(await told(reset)).toHaveLength(1);
  });

  it("hears nothing of text that was refused and then cancelled", async () => {
    open(NOTE);
    write("note", "Eat out");
    submit();
    setRouterBusy(true);
    setRouterBusy(false);
    vi.advanceTimersByTime(1000);
    expect(await justGo()).toEqual([]);
  });

  it("with an older draft doesn't stand in the way of this one's, sent and refused", () => {
    open(NOTE);
    write("note", "Eat out");
    const older = inStorage();
    write("note", "Eat out tonight");
    submit();
    setRouterBusy(true);
    localStorage.setItem("spoonjoy-typing:user:ana:/plan", older);
    setRouterBusy(false);
    expect(stored()).toContain("Eat out tonight");
  });

  it("hears it about a part of the page that isn't a field", async () => {
    open(NOTE);
    noteState("/plan", "steps", "[]", "[1]");
    const [taken] = await told(() => {
      sendTyping();
      window.history.replaceState(null, "", "/recipes/new-one");
      dropState("/plan", "steps");
    });
    open(NOTE);
    noteState("/plan", "steps", "[]", "[1]");
    noteState("/plan", "other", "[]", "[1]");
    hear(taken!);
    expect(keptState("steps", "[]")).toBeUndefined();
    expect(keptState("other", "[]")).toBe("[1]");
    dropState("/elsewhere", "steps");
    dropState("/elsewhere", "other");
  });

  it("leaves this one's text alone when it is about another page, or says nothing of it", async () => {
    open(NOTE);
    write("note", "Eat out");
    const [taken] = await told(() => { submit(); typingTaken("t1"); });
    open(NOTE, { path: "/other-plan" });
    write("note", "Eat out");
    hear(taken!);
    hear(null);
    hear("{}", "spoonjoy-theme");
    expect(stored("/other-plan")).toContain("Eat out");
  });

  it("that threw the text away doesn't lose it here, where it still shows", async () => {
    open(NOTE);
    write("note", "Eat out");
    expect(await told(() => {
      localStorage.removeItem("spoonjoy-typing:user:ana:/plan");
      window.dispatchEvent(new Event("pagehide"));
    })).toEqual([]);
    expect(stored()).toContain("Eat out");
  });

  it("that wrote more keeps its newer text when this one closes", () => {
    open(NOTE);
    write("note", "Eat out");
    localStorage.setItem("spoonjoy-typing:user:ana:/plan", stored()!.replace("Eat out", "Eat out tonight").replace(/"at":(\d+)\}/, (_, at) => `"at":${Number(at) + 1}}`));
    window.dispatchEvent(new Event("pagehide"));
    keepSent();
    expect(stored()).toContain("Eat out tonight");
  });
});

describe("throwing it away", () => {
  it("happens when the field leaves the page: Cancel, or a closed dialog", async () => {
    open(NOTE);
    write("note", "Eat out");
    document.body.innerHTML = "<p>Your week</p>";
    await redrawn();
    expect(stored()).toBeNull();
  });

  it("happens when the page closes just as the field left", () => {
    open(NOTE);
    write("note", "Eat out");
    document.body.innerHTML = "";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(stored()).toBeNull();
  });

  it("doesn't happen when the form is drawn again", async () => {
    open(NOTE);
    write("note", "Eat out");
    document.body.innerHTML = NOTE;
    await redrawn();
    expect(field("note").value).toBe("Eat out");
    expect(stored()).toContain("Eat out");
  });

  it("doesn't happen when the form is drawn again with the text in it", async () => {
    open(NOTE);
    write("note", "Eat out");
    document.body.innerHTML = NOTE.replace('name="note"', 'name="note" value="Eat out"');
    await redrawn();
    expect(stored()).toContain("Eat out");
  });

  it("doesn't happen when an error page took the form's place, but does once the page is left from there", async () => {
    open(NOTE);
    write("note", "Eat out");
    document.body.innerHTML = "<div data-route-error></div>";
    await redrawn();
    expect(stored()).toContain("Eat out");

    open(NOTE);
    window.history.replaceState(null, "", "/recipes");
    document.body.innerHTML = "<div data-route-error></div>";
    await redrawn();
    expect(stored()).toBeNull();
  });

  it("happens when a form is reset, for that form", () => {
    open(`${NOTE}<form method="post" id="other"><input name="other"></form>`);
    write("note", "Eat out");
    write("other", "Stays");
    document.querySelector("form")!.dispatchEvent(new Event("reset", { bubbles: true }));
    expect(stored()).not.toContain("Eat out");
    expect(stored()).toContain("Stays");
  });

  it("happens once a box's text was used", () => {
    open(NOTE);
    typingUsed(field("note"));
    write("note", "2 eggs");
    typingUsed(field("note"));
    expect(stored()).toBeNull();
  });
});

describe("a part of the page that isn't a field", () => {
  it("comes back when the page starts from the same value", () => {
    open("");
    noteState("/plan", "steps", "[]", "[1]");
    noteState("/plan", "steps", "[]", "[1,2]");
    expect(keptState("steps", "[]")).toBe("[1,2]");
    expect(keptState("steps", "[9]")).toBeUndefined();
    expect(keptState("other", "[]")).toBeUndefined();
    // Behind an error page the path is the same; Cancel leads somewhere else.
    dropState("/plan", "steps");
    expect(keptState("steps", "[]")).toBe("[1,2]");
    noteState("/plan", "steps", "[]", "[3]");
    window.history.replaceState(null, "", "/recipes");
    dropState("/plan", "steps");
    dropState("/plan", "steps");
    expect(stored()).toBeNull();
  });
});

it("carries on when the browser refuses storage", () => {
  open(NOTE);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("refused"); });
  expect(() => write("note", "Eat out")).not.toThrow();
  expect(field("note").value).toBe("Eat out");
});
