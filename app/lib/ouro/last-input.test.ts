import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { lastInput, lastPress } from "~/lib/ouro/last-input";
import { pressTab } from "~/lib/ouro/testing/tab";

const move = (pointerType: string) => document.dispatchEvent(new PointerEvent("pointermove", { pointerType }));
const press = (pointerType: string) => document.dispatchEvent(new PointerEvent("pointerdown", { pointerType }));

// First in this file's fresh page: no earlier test may establish an input modality.
it("hides the ring on script focus before any input, shows it on the first Tab, and hides it on script focus after a press", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = '<button data-ouro="button" data-variant="plain" class="outline-ring focus-visible:outline-2 focus-visible:outline-solid">First</button><button data-ouro="button" class="outline-ring focus-visible:outline-2 focus-visible:outline-solid">Second</button>';
  const [first, second] = [...host.children] as HTMLElement[];
  const direct = host.appendChild(document.createElement("div"));
  direct.setAttribute("data-ouro-input-group", "");
  direct.className = "outline-2 outline-solid";
  direct.innerHTML = "<input>";
  const nested = host.appendChild(document.createElement("div"));
  nested.className = "ouro-field-cue outline-2 outline-solid";
  nested.innerHTML = "<span><textarea></textarea></span>";
  const marks = new MutationObserver(() => {});
  marks.observe(host, { attributes: true, subtree: true, attributeFilter: ["data-ouro-pressed-focus", "data-ouro-pressed-within"] });
  try {
    expect(modality()).toBeNull();
    expect(lastInput()).toBe("");
    expect(lastPress()).toBe("");
    first!.focus();
    expect(document.activeElement).toBe(first);
    expect(first!.matches(":focus-visible")).toBe(true);
    expect(pressedFocus(first!)).toBe(false);
    expect(host.hasAttribute("data-ouro-pressed-within")).toBe(false);
    expect(getComputedStyle(first!).outlineStyle).toBe("none");
    for (const group of [direct, nested]) {
      const input = group.querySelector("input, textarea") as HTMLElement;
      input.focus();
      expect(input.matches(":focus-visible")).toBe(true);
      expect(getComputedStyle(group).outlineStyle).toBe("none");
    }
    expect(marks.takeRecords()).toEqual([]);
    marks.disconnect();
    first!.focus();
    await userEvent.keyboard("a");
    expect(modality()).toBeNull();
    expect(getComputedStyle(first!).outlineStyle).toBe("none");
    await pressTab();
    expect(modality()).toBe("keyboard");
    expect(document.activeElement).toBe(second);
    expect(pressedFocus(second!)).toBe(false);
    expect(host.hasAttribute("data-ouro-pressed-within")).toBe(false);
    expect(getComputedStyle(second!).outlineStyle).toBe("solid");
    expect(getComputedStyle(second!).outlineWidth).toBe("2px");
    first!.focus();
    expect(getComputedStyle(first!).outlineStyle).toBe("solid");
    const rootWrites: string[] = [];
    const observer = new MutationObserver((records) => records.forEach((record) => rootWrites.push(record.attributeName ?? "")));
    observer.observe(document.documentElement, { attributes: true });
    for (const group of [direct, nested]) {
      (group.querySelector("input, textarea") as HTMLElement).focus();
      expect(getComputedStyle(group).outlineStyle).toBe("solid");
    }
    await userEvent.click(second!);
    expect(modality()).toBe("pointer");
    first!.focus();
    expect(document.activeElement).toBe(first);
    expect(pressedFocus(first!)).toBe(true);
    expect(getComputedStyle(first!).outlineStyle).toBe("none");
    for (const group of [direct, nested]) {
      (group.querySelector("input, textarea") as HTMLElement).focus();
      expect(getComputedStyle(group).outlineStyle).toBe("none");
    }
    await Promise.resolve();
    observer.disconnect();
    expect(rootWrites).toEqual(["data-ouro-modality"]);
  } finally {
    marks.disconnect();
    host.remove();
  }
});

it("records the pointer type of a press, and keyboard after a key press", () => {
  press("touch");
  expect(lastInput()).toBe("touch");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
  expect(lastInput()).toBe("keyboard");
});

it("counts a moving mouse or pen as in use again after a touch, but not a moving finger", () => {
  press("touch");
  move("touch");
  expect(lastInput()).toBe("touch");
  move("mouse");
  expect(lastInput()).toBe("mouse");
  press("touch");
  move("pen");
  expect(lastInput()).toBe("pen");
});

it("does not let a moving finger or an unknown pointer replace the keyboard, or a mouse move that comes before any input count", () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
  move("touch");
  expect(lastInput()).toBe("keyboard");
  move("");
  expect(lastInput()).toBe("keyboard");
});

const modality = () => document.documentElement.getAttribute("data-ouro-modality");
const key = (name: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: name }));

it("writes data-ouro-input-seen once, at the first input, and never changes it after", () => {
  const root = document.documentElement;
  root.removeAttribute("data-ouro-input-seen");
  const writes = () => observer.takeRecords().length;
  const observer = new MutationObserver(() => undefined);
  observer.observe(root, { attributes: true, attributeFilter: ["data-ouro-input-seen"] });
  key("Tab");
  expect(writes()).toBe(1);
  press("mouse");
  key("ArrowDown");
  press("touch");
  expect(writes()).toBe(0);
  observer.disconnect();
  expect(root.hasAttribute("data-ouro-input-seen")).toBe(true);
});

it("marks the page's modality: pointer after a press, keyboard after a key, and not for a lone modifier", () => {
  press("mouse");
  expect(modality()).toBe("pointer");
  key("Shift");
  expect(modality()).toBe("pointer");
  key("Control");
  key("Alt");
  key("Meta");
  key("AltGraph");
  key("CapsLock");
  expect(modality()).toBe("pointer");
  key("Tab");
  expect(modality()).toBe("keyboard");
  press("touch");
  expect(modality()).toBe("pointer");
  key("ArrowDown");
  expect(modality()).toBe("keyboard");
});

it("switches to keyboard only on a key that moves focus: Tab and Shift+Tab, the arrows, Home, End, Page Up and Page Down", () => {
  for (const name of ["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]) {
    press("mouse");
    key(name);
    expect(modality(), name).toBe("keyboard");
  }
  press("mouse");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }));
  expect(modality()).toBe("keyboard");
});

it("stays in pointer modality for Escape, Enter, Space, a command shortcut and typed characters, though lastInput() still says keyboard", () => {
  for (const name of ["Escape", "Enter", " ", "k", "a", "Backspace", "Delete", "F6"]) {
    press("mouse");
    key(name);
    expect(modality(), name).toBe("pointer");
    expect(lastInput()).toBe("keyboard");
  }
  press("mouse");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  expect(modality()).toBe("pointer");
});

it("keeps the modality value and the input-seen mark as they were when the modality has not changed", async () => {
  key("Tab");
  const seen: string[] = [];
  const observer = new MutationObserver((records) =>
    records.forEach((record) => seen.push(`${record.attributeName}:${record.oldValue}`)),
  );
  observer.observe(document.documentElement, { attributes: true, attributeOldValue: true });
  key("ArrowDown");
  await Promise.resolve();
  expect(seen).toEqual([]);
  expect(document.documentElement.dataset.ouroModality).toBe("keyboard");
  press("mouse");
  await Promise.resolve();
  seen.length = 0;
  press("mouse");
  await Promise.resolve();
  observer.disconnect();
  expect(seen).toEqual([]);
  expect(document.documentElement.dataset.ouroModality).toBe("pointer");
});

it("sees a press or key that a handler below stops, because it listens in the capture phase", () => {
  const target = document.body.appendChild(document.createElement("button"));
  const stop = (event: Event) => event.stopPropagation();
  target.addEventListener("pointerdown", stop);
  target.addEventListener("keydown", stop);
  try {
    key("Tab");
    target.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }));
    expect(modality()).toBe("pointer");
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(modality()).toBe("keyboard");
  } finally {
    target.remove();
  }
});

const pressedFocus = (element: Element) => element.hasAttribute("data-ouro-pressed-focus");

it("marks the focused element after a press and unmarks it after a key, when focus leaves, and never marks the page", () => {
  const first = document.body.appendChild(document.createElement("button"));
  const second = document.body.appendChild(document.createElement("button"));
  try {
    key("Tab");
    first.focus();
    expect(pressedFocus(first)).toBe(false);
    press("mouse");
    expect(pressedFocus(first)).toBe(true);
    second.focus();
    expect([pressedFocus(first), pressedFocus(second)]).toEqual([false, true]);
    key("ArrowDown");
    expect(pressedFocus(second)).toBe(false);
    second.blur();
    press("mouse");
    expect([pressedFocus(document.body), pressedFocus(document.documentElement)]).toEqual([false, false]);
    // A focus event an app dispatches on the document itself has no element to mark or unmark, and is let through.
    expect([document.dispatchEvent(new FocusEvent("focusin")), document.dispatchEvent(new FocusEvent("focusout"))]).toEqual([true, true]);
  } finally {
    first.remove();
    second.remove();
  }
});

it("marks and unmarks focus that a handler below stops, because it listens to focus in the capture phase", () => {
  const target = document.body.appendChild(document.createElement("button"));
  const stop = (event: Event) => event.stopPropagation();
  target.addEventListener("focusin", stop);
  target.addEventListener("focusout", stop);
  try {
    press("mouse");
    target.focus();
    expect(pressedFocus(target)).toBe(true);
    target.blur();
    expect(pressedFocus(target)).toBe(false);
  } finally {
    target.remove();
  }
});

it("marks only the field wrappers around pressed focus, not the page's chrome around them, and unmarks them after a key that moves focus or when focus leaves", () => {
  // The rules that read the mark: a field box one or two levels above its input, a field cue, an input group, a
  // number field's group and a composer frame anywhere above what has focus.
  const shell = document.body.appendChild(document.createElement("div"));
  shell.innerHTML = `
    <section><div class="ouro-field-cue"><div data-ouro-number-field-group><div data-ouro-input-group><div><span><label><input></label></span></div></div></div></div></section>
    <section><div data-ouro-composer-frame><div><div><button>Send</button><div contenteditable data-ouro-composer-editor></div></div></div></div></section>`;
  const [fieldSection, composerSection] = [...shell.children] as [HTMLElement, HTMLElement];
  const input = shell.querySelector("input")!;
  const label = input.parentElement!;
  const span = label.parentElement!;
  const cue = shell.querySelector(".ouro-field-cue")!;
  const numberGroup = shell.querySelector("[data-ouro-number-field-group]")!;
  const inputGroup = shell.querySelector("[data-ouro-input-group]")!;
  const frame = shell.querySelector("[data-ouro-composer-frame]")!;
  const button = shell.querySelector("button")!;
  const editor = shell.querySelector<HTMLElement>("[data-ouro-composer-editor]")!;
  const marked = () => [...shell.querySelectorAll("*"), shell].filter((element) => element.hasAttribute("data-ouro-pressed-within"));
  try {
    press("mouse");
    input.focus();
    // Two levels up from the input, and every field host above it; the plain wrapper a third level up, the sections and
    // the shell around them stay unmarked.
    expect(new Set(marked())).toEqual(new Set([label, span, inputGroup, numberGroup, cue]));
    expect([span.parentElement!, fieldSection, shell, document.body].some((element) => element.hasAttribute("data-ouro-pressed-within"))).toBe(false);
    key("Tab");
    expect(marked()).toEqual([]);
    press("mouse");
    expect(new Set(marked())).toEqual(new Set([label, span, inputGroup, numberGroup, cue]));
    input.blur();
    expect(marked()).toEqual([]);
    // A button is no field: only the composer frame around it is marked, not its own wrappers.
    press("mouse");
    button.focus();
    expect(marked()).toEqual([frame]);
    // The composer's editor is a field: its two nearest wrappers and the frame.
    editor.focus();
    expect(new Set(marked())).toEqual(new Set([editor.parentElement, editor.parentElement!.parentElement, frame]));
    expect(composerSection.hasAttribute("data-ouro-pressed-within")).toBe(false);
    key("Tab");
    expect(marked()).toEqual([]);
    // An input straight in the body marks neither the body nor the page.
    const bare = document.body.appendChild(document.createElement("input"));
    press("mouse");
    bare.focus();
    expect([document.body, document.documentElement].map((element) => element.hasAttribute("data-ouro-pressed-within"))).toEqual([false, false]);
    bare.remove();
  } finally {
    shell.remove();
  }
});

it("leaves an element's wrappers alone when a focus event finds it already marked as wanted", () => {
  const shell = document.body.appendChild(document.createElement("div"));
  shell.innerHTML = '<div class="ouro-field-cue"><input></div>';
  const input = shell.querySelector("input")!;
  const cue = shell.firstElementChild!;
  try {
    press("mouse");
    input.focus();
    expect(cue.hasAttribute("data-ouro-pressed-within")).toBe(true);
    cue.removeAttribute("data-ouro-pressed-within");
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(cue.hasAttribute("data-ouro-pressed-within")).toBe(false);
    input.blur();
    input.focus();
    expect(cue.hasAttribute("data-ouro-pressed-within")).toBe(true);
  } finally {
    shell.remove();
  }
});

it("records the last press or key, which a moving mouse or pen leaves as it was", () => {
  press("touch");
  expect(lastPress()).toBe("touch");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
  expect(lastPress()).toBe("keyboard");
  move("mouse");
  move("pen");
  expect(lastInput()).toBe("pen");
  expect(lastPress()).toBe("keyboard");
  press("mouse");
  expect(lastPress()).toBe("mouse");
});
