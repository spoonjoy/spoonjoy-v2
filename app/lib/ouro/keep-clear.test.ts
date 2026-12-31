import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { keepClear } from "~/lib/ouro/keep-clear";

// An element fixed at the bottom end of the window, as the toasts' viewport is: at 1280px wide its
// column runs from 896px to 1256px, 24px above the window's bottom. Its resting place comes from a
// style sheet, so taking its inline `bottom` away puts it back.

const added: Element[] = [];
const releases: (() => void)[] = [];
let element: HTMLElement;

function add<T extends Element>(node: T, parent: Element = document.body): T {
  parent.append(node);
  if (parent === document.body) added.push(node);
  return node;
}

/** A control fixed near the bottom end of the window, such as a call's Join button, inside a part of the page. */
function control(css = "") {
  const part = add(document.createElement("section"));
  const button = add(document.createElement("button"), part);
  button.textContent = "Join";
  button.setAttribute("data-keep-clear", "");
  button.style.cssText = `position: fixed; bottom: 16px; right: 16px; width: 140px; height: 44px; ${css}`;
  return button;
}

function start(selector = "[data-keep-clear]") {
  const release = keepClear(element, selector);
  releases.push(release);
  return release;
}

/** How far the element's bottom sits above the window's. */
const bottom = () => Math.round(document.documentElement.clientHeight - element.getBoundingClientRect().bottom);
/** How far the element's bottom sits above a control's top. */
const above = (button: HTMLElement) => Math.round(button.getBoundingClientRect().top - element.getBoundingClientRect().bottom);

beforeEach(async () => {
  await page.viewport(1280, 800);
  const sheet = add(document.createElement("style"));
  sheet.textContent = ".kept { position: fixed; bottom: 24px; right: 24px; width: 360px; height: 60px; }";
  element = add(document.createElement("div"));
  element.className = "kept";
});

afterEach(() => {
  for (const release of releases.splice(0)) release();
  for (const node of added.splice(0)) node.remove();
});

describe("keepClear", () => {
  it("lifts the element above a matched control under it, and lets it back down when the control goes", async () => {
    const join = control();
    start();
    expect(above(join)).toBe(8);
    join.style.display = "none";
    await expect.poll(bottom).toBe(24);
    join.style.display = "";
    await expect.poll(() => above(join)).toBe(8);
    join.parentElement!.remove();
    await expect.poll(bottom).toBe(24);
    const late = control();
    await expect.poll(() => above(late)).toBe(8);
  });

  it("sits above the highest of the matched controls under it", async () => {
    control();
    const high = control("bottom: 120px");
    start();
    expect(above(high)).toBe(8);
  });

  it("measures to the pixel: a control that ends where the column starts, starts where it ends, can't be seen or sits in the window's top half is clear of it, and one at the window's middle is under it", async () => {
    const clear = [
      control("right: auto; left: 756px"),
      control("right: 0; width: 24px"),
      control("visibility: hidden"),
      control("opacity: 0"),
      control("bottom: auto; top: 399px"),
    ];
    start();
    expect(bottom()).toBe(24);
    for (const button of clear) button.parentElement!.remove();
    const middle = control("bottom: auto; top: 400px");
    await expect.poll(() => above(middle)).toBe(8);
  });

  it("leaves the element where it is for selectors nothing matches", async () => {
    control();
    start("[data-call]");
    expect(bottom()).toBe(24);
  });

  it("reads no layout when it starts with nothing matched, and measures when a match is already there", async () => {
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    start("[data-call]");
    expect(reads).toBe(0);
    control();
    start();
    expect(reads).toBeGreaterThan(0);
  });

  it("reads no layout when the page changes while nothing is matched and nothing is lifted", async () => {
    start("[data-call]");
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => (reads++, clientHeight.get!.call(document.documentElement)) });
    try {
      document.body.append(document.createElement("p"));
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      expect(reads).toBe(0);
    } finally {
      delete (document.documentElement as { clientHeight?: number }).clientHeight;
    }
  });

  it("measures when the page changes in the same moment as the element does", async () => {
    const join = control("display: none");
    start();
    element.setAttribute("data-seen", "");
    join.style.display = "";
    await expect.poll(() => above(join)).toBe(8);
  });

  it("measures a page change once, in the next frame, not inside the change's own microtask", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    join.setAttribute("data-b", "");
    join.setAttribute("data-c", "");
    await Promise.resolve();
    expect(reads).toBe(0);
    await expect.poll(() => reads).toBeGreaterThan(0);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    expect(reads).toBe(1);
  });

  it("leaves a lift that still holds alone, so a page change writes nothing to the element", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    const writes: MutationRecord[] = [];
    const watch = new MutationObserver((records) => writes.push(...records));
    watch.observe(element, { attributes: true });
    join.setAttribute("data-a", "");
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    watch.disconnect();
    expect(writes).toHaveLength(0);
    expect(above(join)).toBe(8);
  });

  it("moves a lift that no longer holds, and lets go when a held element has no control left to clear", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    join.style.bottom = "100px";
    await expect.poll(() => above(join)).toBe(8);
    join.remove();
    await expect.poll(bottom).toBe(24);
  });

  it("does not measure after it is released, even for a change still waiting for its frame", async () => {
    const join = control();
    const release = start();
    await expect.poll(() => above(join)).toBe(8);
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    await Promise.resolve();
    release();
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    expect(reads).toBe(0);
  });

  it("measures again when the window resizes", async () => {
    const join = control("right: auto; left: 16px");
    start();
    expect(bottom()).toBe(24);
    await page.viewport(390, 844);
    // At 390px the column runs from 6px to 366px, over the control.
    await expect.poll(() => above(join)).toBe(8);
  });

  it("measures again when only the visual viewport reports that the page grew (#7780)", async () => {
    const join = control("right: auto; left: 16px");
    const silence = (event: Event) => event.stopImmediatePropagation();
    addEventListener("resize", silence);
    try {
      start();
      await page.viewport(390, 844);
      window.visualViewport!.dispatchEvent(new Event("resize"));
      await expect.poll(() => above(join)).toBe(8);
    } finally {
      removeEventListener("resize", silence);
    }
  });

  it("follows the window, and lets go of it, where the browser has no visual viewport", async () => {
    vi.stubGlobal("visualViewport", null);
    try {
      const join = control("right: auto; left: 16px");
      const release = start();
      await page.viewport(390, 844);
      await expect.poll(() => above(join)).toBe(8);
      release();
      window.dispatchEvent(new Event("resize"));
      // The keeper would measure at the end of a frame, so look after a few.
      for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(bottom()).toBe(24);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("measures a resize after the page has laid out, not inside the listener", async () => {
    control();
    start();
    const read = vi.spyOn(element, "getBoundingClientRect");
    dispatchEvent(new Event("resize"));
    dispatchEvent(new Event("resize"));
    expect(read).not.toHaveBeenCalled();
    await expect.poll(() => read.mock.calls.length).toBeGreaterThan(0);
  });

  it("coalesces resizes before the page has laid out into one observer", () => {
    control();
    start();
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    dispatchEvent(new Event("resize"));
    dispatchEvent(new Event("resize"));
    expect(observe.mock.calls.filter(([target]) => target === document.documentElement)).toHaveLength(1);
    observe.mockRestore();
  });

  it("measures a resize inside the listener where there is no ResizeObserver", () => {
    control();
    vi.stubGlobal("ResizeObserver", undefined);
    start();
    const read = vi.spyOn(element, "getBoundingClientRect");
    dispatchEvent(new Event("resize"));
    expect(read).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("lets go of the page and the window when released", async () => {
    const join = control("display: none");
    const release = start();
    release();
    join.style.display = "";
    const wide = control("right: auto; left: 16px");
    await page.viewport(390, 844);
    window.visualViewport!.dispatchEvent(new Event("resize"));
    for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(bottom()).toBe(24);
    expect(above(wide)).toBeLessThan(8);
  });

  it("lets the element back down when released", async () => {
    const join = control();
    const release = start();
    await expect.poll(() => above(join)).toBe(8);
    release();
    expect(bottom()).toBe(24);
  });

  it("measures nothing for a change inside an inert part of the page", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    join.parentElement!.setAttribute("inert", "");
    await new Promise((done) => setTimeout(done, 50));
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    join.append(document.createElement("i"));
    join.firstChild!.textContent = "x";
    await new Promise((done) => setTimeout(done, 100));
    expect(reads).toBe(0);
    join.parentElement!.removeAttribute("inert");
    await expect.poll(() => reads).toBeGreaterThan(0);
  });

  it("measures in the task after the frame that draws a change, not inside the frame", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    await Promise.resolve();
    await new Promise((done) => requestAnimationFrame(done));
    expect(reads).toBe(0);
    await expect.poll(() => reads).toBeGreaterThan(0);
  });

  it("measures once for a change that comes after the frame of an earlier one and before its task", async () => {
    const join = control();
    start();
    await expect.poll(() => above(join)).toBe(8);
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    await new Promise((done) => setTimeout(done, 100));
    const once = reads;
    expect(once).toBeGreaterThan(0);
    reads = 0;
    join.setAttribute("data-b", "");
    await Promise.resolve();
    await new Promise((done) => requestAnimationFrame(done));
    join.setAttribute("data-c", "");
    await Promise.resolve();
    await new Promise((done) => setTimeout(done, 100));
    expect(reads).toBe(once);
  });

  it("does not measure after it is released, even for a change whose frame has come", async () => {
    const join = control();
    const release = start();
    await expect.poll(() => above(join)).toBe(8);
    let reads = 0;
    const read = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => (reads++, read());
    join.setAttribute("data-a", "");
    await Promise.resolve();
    await new Promise((done) => requestAnimationFrame(done));
    release();
    await new Promise((done) => setTimeout(done, 100));
    expect(reads).toBe(0);
  });

  it("clears an opening layer that is still at opacity 0, and not a closing, hidden or inert one", async () => {
    const closing = control("opacity: 0");
    closing.setAttribute("data-open", "");
    closing.setAttribute("data-ending-style", "");
    const hidden = control("opacity: 0; visibility: hidden");
    hidden.setAttribute("data-open", "");
    const parked = control("opacity: 0");
    parked.setAttribute("data-open", "");
    parked.parentElement!.setAttribute("inert", "");
    const plain = control("opacity: 0");
    start();
    expect(bottom()).toBe(24);
    for (const node of [closing, hidden, parked, plain]) node.parentElement!.remove();
    const opening = control("opacity: 0");
    opening.setAttribute("data-open", "");
    await expect.poll(() => above(opening)).toBe(8);
  });

  it("clears an opening layer by the top it settles at while it is scaled down", async () => {
    const opening = control("height: 100px; opacity: 0; transform: scale(0.5); transform-origin: bottom");
    opening.setAttribute("data-open", "");
    start();
    expect(bottom()).toBe(124);
  });

  it("measures again when a matched control's transition ends, which changes no part of the page", async () => {
    const join = control("display: none");
    const sheet = add(document.createElement("style"));
    start();
    expect(bottom()).toBe(24);
    sheet.sheet!.insertRule("[data-keep-clear] { display: block !important; }");
    await new Promise((done) => setTimeout(done, 100));
    expect(bottom()).toBe(24);
    join.dispatchEvent(new Event("transitionend", { bubbles: true }));
    await expect.poll(() => above(join)).toBe(8);
  });

  it("ignores a transition's end on something it does not keep clear of, or inside the element, or on the document", async () => {
    const join = control("display: none");
    const inside = add(document.createElement("button"), element);
    inside.setAttribute("data-keep-clear", "");
    const other = add(document.createElement("p"));
    const sheet = add(document.createElement("style"));
    start();
    sheet.sheet!.insertRule("[data-keep-clear] { display: block !important; }");
    other.dispatchEvent(new Event("transitionend", { bubbles: true }));
    inside.dispatchEvent(new Event("transitionend", { bubbles: true }));
    document.dispatchEvent(new Event("transitionend"));
    await new Promise((done) => setTimeout(done, 100));
    expect(bottom()).toBe(24);
    join.dispatchEvent(new Event("transitionend", { bubbles: true }));
    await expect.poll(() => above(join)).toBe(8);
  });

  it("stops listening for a transition's end when released", async () => {
    const join = control("display: none");
    const sheet = add(document.createElement("style"));
    const release = start();
    release();
    sheet.sheet!.insertRule("[data-keep-clear] { display: block !important; }");
    join.dispatchEvent(new Event("transitionend", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 100));
    expect(bottom()).toBe(24);
  });
});
