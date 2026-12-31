import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { keepFocusClear, type FocusClearHandle } from "~/lib/ouro/keep-focus-clear";
import { holdFrames } from "~/lib/ouro/testing/frames";
import { pressTab } from "~/lib/ouro/testing/tab";

// A 390 by 844 window, the toasts' stack at its bottom end: a 58px front toast over the window's
// bottom 16px and a 16px column, and an older toast peeking 12px above it. The stack covers 758px
// to 828px down the window; its front toast covers 770px to 828px. The fade and the settle time are
// the two delays the helper waits on, both on fake timers, so a test decides when they end.

const FADE_MS = 300;
const SETTLE_MS = 600;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A control that covers the stack's front toast and the bottom of its column. */
const COVERED: Box = { left: 100, top: 790, width: 100, height: 30 };
/** A control out of the stack's way, in the window's middle. */
const MIDDLE: Box = { left: 100, top: 300, width: 100, height: 30 };
/** A control at the window's top edge, under a stack that hangs from the top. */
const TOP: Box = { left: 100, top: 20, width: 100, height: 30 };

const added: Element[] = [];
let handle: FocusClearHandle | undefined;
let bodyMargin = "";

/** The toaster's fade, as its styles have it, but long: a test ends it, or the fallback does. */
const fadeStyle = document.createElement("style");
fadeStyle.textContent = '[data-ouro="toaster"] { transition: opacity 60s; } [data-ouro-toaster-fading] { opacity: 0; }';

beforeEach(async () => {
  document.head.append(fadeStyle);
  await page.viewport(390, 844);
  bodyMargin = document.body.style.margin;
  document.body.style.margin = "0";
  document.documentElement.style.scrollPaddingBottom = "";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  fadeStyle.remove();
  handle?.release();
  handle = undefined;
  for (const node of added.splice(0)) node.remove();
  document.body.style.margin = bodyMargin;
  document.documentElement.style.scrollPaddingBottom = "";
  vi.useRealTimers();
});

/** Places a node fixed in the window, at `rect` or with the CSS given, and adds it to the page. */
function fixed<T extends HTMLElement>(node: T, rect: Box | string): T {
  node.style.cssText = typeof rect === "string" ? rect : `position: fixed; left: ${rect.left}px; top: ${rect.top}px; width: ${rect.width}px; height: ${rect.height}px;`;
  document.body.append(node);
  added.push(node);
  return node;
}

/** A control that takes keyboard focus, named for `caseOf`. */
function control(name: string, rect: Box, tag: "button" | "input" = "button"): HTMLElement {
  const node = document.createElement(tag);
  node.dataset.case = name;
  if (tag === "button") node.textContent = name;
  return fixed(node, rect);
}

/** A control a pointer focuses by a click but keyboard focus does not show: a text input would show it. */
function pointerControl(name: string, rect: Box): HTMLElement {
  const node = document.createElement("div");
  node.dataset.case = name;
  node.tabIndex = -1;
  node.textContent = name;
  return fixed(node, rect);
}

/** A fixed element that touches the window's top edge, as a header does. */
const header = (rect: Box | string) => fixed(document.createElement("div"), rect);

const caseOf = (name: string) => document.querySelector<HTMLElement>(`[data-case="${name}"]`)!;

/** The toaster's viewport: a zero-height anchor 16px above the window's bottom, its toasts hung from it. */
function stage({ toasts = 2, edge = "bottom" }: { toasts?: number; edge?: string } = {}): HTMLElement {
  const bar = document.createElement("div");
  bar.dataset.ouro = "toaster";
  bar.dataset.edge = edge;
  fixed(bar, "position: fixed; left: 16px; bottom: 16px; width: 358px; height: 0;");
  if (toasts > 0) toast(bar, "bottom: 0; left: 0; width: 358px; height: 58px;");
  if (toasts > 1) toast(bar, "bottom: 12px; left: 2px; width: 322px; height: 58px;");
  return bar;
}

function toast(bar: HTMLElement, css: string): HTMLElement {
  const node = document.createElement("div");
  node.dataset.ouro = "toast";
  node.style.cssText = `position: absolute; ${css}`;
  bar.append(node);
  return node;
}

/** The page for one test: a control to Tab from, the toasts, and a keeper of them with focus on the control. */
function setup(options?: { toasts?: number; edge?: string }): HTMLElement {
  // Outside the column, and off the top edge: a control there is not a header.
  const start = control("start", { left: 380, top: 820, width: 10, height: 10 });
  const bar = stage(options);
  handle = keepFocusClear(bar);
  start.focus();
  return bar;
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
/** Waits for frames, so the frame that looks at focus has run. */
async function frames(count = 2) {
  for (let index = 0; index < count; index++) await frame();
}

/** Moves keyboard focus to the control named `name` with Tab presses, as a person does. */
async function tab(name: string) {
  for (let presses = 0; presses < 10 && document.activeElement?.getAttribute("data-case") !== name; presses++) await pressTab();
  expect(document.activeElement?.getAttribute("data-case")).toBe(name);
  // The browser's turn to scroll the control into view: a covered control moves the stack once it has ended.
  await frames(3);
}

const advance = (ms: number) => vi.advanceTimersByTime(ms);

const stateOf = (bar: HTMLElement) => ({
  moved: bar.getAttribute("data-ouro-toaster-moved"),
  collapsed: bar.hasAttribute("data-ouro-toaster-collapsed"),
  fading: bar.hasAttribute("data-ouro-toaster-fading"),
  edge: bar.getAttribute("data-edge"),
});

const realRect = Element.prototype.getBoundingClientRect;
/** Counts the boxes read from toasts, until the test's mocks are restored. */
function countToastReads(): { count: number } {
  const reads = { count: 0 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches('[data-ouro="toast"]')) reads.count++;
    return realRect.call(this);
  });
  return reads;
}

const padding = () => document.documentElement.style.scrollPaddingBottom;
const movedTop = (bar: HTMLElement) => bar.style.getPropertyValue("--ouro-toaster-moved-top");

/**
 * A control `top` px down a page tall enough to scroll (`TOP` once `scroller`, the window or a scroll container filling it,
 * is scrolled to its start), with the scroller scrolled 1000px down, so a control at `TOP` is above the window.
 */
function scrolledAway(name: string, scroller: "the window" | "a scroll container", top = TOP.top): { node: HTMLElement; scrollBack: () => void } {
  const box = scroller === "the window" ? document.body : fixed(document.createElement("div"), "position: absolute; inset: 0; overflow: auto;");
  const spacer = document.createElement("div");
  spacer.style.height = "4000px";
  const node = document.createElement("button");
  node.dataset.case = name;
  node.textContent = name;
  node.style.cssText = `position: absolute; left: ${TOP.left}px; top: ${top}px; width: ${TOP.width}px; height: ${TOP.height}px;`;
  box.append(spacer, node);
  added.push(spacer, node);
  const target = scroller === "the window" ? window : box;
  target.scrollTo(0, 1000);
  return { node, scrollBack: () => target.scrollTo(0, 0) };
}

describe("keepFocusClear", () => {
  describe("where the stack goes", () => {
    it("leaves the stack at the bottom for a control no part of it covers, however long it rests", async () => {
      const bar = setup();
      control("middle", MIDDLE);
      await tab("middle");
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      advance(SETTLE_MS);
      await frames();
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("moves the stack to the top for a control the bottom stack covers and the top edge clears", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      expect(bar.getAttribute("data-ouro-toaster-fading")).toBe("");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
      expect(movedTop(bar)).toBe("16px");
    });

    it("moves the stack to the top when the moved stack ends exactly at the window's bottom edge", async () => {
      const bar = setup();
      header({ left: 0, top: 0, width: 390, height: 758 });
      control("sliver", { left: 100, top: 770, width: 100, height: 4 });
      await tab("sliver");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
      expect(movedTop(bar)).toBe("774px");
    });

    it("leaves the stack where it is when the front toast covers the control and the top edge is out of reach", async () => {
      const bar = setup();
      header({ left: 0, top: 0, width: 390, height: 760 });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("moves the stack for a covered control once the edge reads bottom, when it read top as focus landed", async () => {
      const bar = setup({ edge: "top" });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
      bar.setAttribute("data-edge", "bottom");
      await frames();
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("stops watching the edge once released", async () => {
      const bar = setup({ edge: "top" });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      handle!.release();
      bar.setAttribute("data-edge", "bottom");
      await frames();
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
    });

    it("leaves a toaster at the top edge alone, and keeps the page's own padding for it", async () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      const bar = setup({ edge: "top" });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "top" });
      expect(padding()).toBe("7px");
      handle!.release();
      expect(bar.getAttribute("data-edge")).toBe("top");
    });

  });

  describe("what covers a control", () => {
    // A control that touches the stack's edge is not covered; one that overlaps it by a pixel is.
    it.each<[string, Box, boolean]>([
      ["a control touching the column's left edge leaves the stack at the bottom", { left: 0, top: 790, width: 16, height: 30 }, false],
      ["a control overlapping the column's left edge by a pixel moves the stack", { left: 0, top: 790, width: 17, height: 30 }, true],
      ["a control touching the column's right edge leaves the stack at the bottom", { left: 374, top: 790, width: 16, height: 30 }, false],
      ["a control overlapping the column's right edge by a pixel moves the stack", { left: 373, top: 790, width: 16, height: 30 }, true],
      ["a control touching the stack's top edge leaves the stack at the bottom", { left: 100, top: 728, width: 100, height: 30 }, false],
      ["a control overlapping the stack's top edge by a pixel moves the stack", { left: 100, top: 729, width: 100, height: 30 }, true],
      ["a control touching the stack's bottom edge leaves the stack at the bottom", { left: 100, top: 828, width: 100, height: 30 }, false],
      ["a control overlapping the stack's bottom edge by a pixel moves the stack", { left: 100, top: 827, width: 100, height: 30 }, true],
    ])("%s", async (_, rect, moves) => {
      const bar = setup();
      control("edge", rect);
      await tab("edge");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe(moves ? "top" : null);
    });

    it.each([
      ["a column's left edge", 17],
      ["the column's middle", 195],
      ["the column's right edge", 373],
    ])("counts a header over %s, which the stack moves below", async (_, left) => {
      const bar = setup();
      header({ left, top: 0, width: 1, height: 100 });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("116px");
    });

    it("counts a fixed header over the column, and moves the stack below it", async () => {
      const bar = setup();
      header({ left: 0, top: 0, width: 390, height: 100 });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("116px");
    });

    it("counts a fixed bar below the window's top edge whose child reaches it, and moves the stack below the bar", async () => {
      const bar = setup();
      const lower = header({ left: 0, top: 40, width: 390, height: 40 });
      const reach = document.createElement("div");
      reach.style.cssText = "position: absolute; left: 0; top: -40px; width: 390px; height: 10px;";
      lower.append(reach);
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("96px");
    });

    it("counts a sticky header at the window's top, and moves the stack below it", async () => {
      const bar = setup();
      const sticky = document.createElement("div");
      sticky.style.cssText = "position: sticky; top: 0; height: 100px;";
      document.body.prepend(sticky);
      added.push(sticky);
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("116px");
    });

    it("moves the stack below the lowest header at the top edge when two overlap", async () => {
      const bar = setup();
      header({ left: 0, top: 0, width: 390, height: 40 });
      header({ left: 0, top: 0, width: 390, height: 100 });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("116px");
    });

    it("does not count a fixed header outside the stack's column", async () => {
      const bar = setup();
      header({ left: 380, top: 0, width: 10, height: 760 });
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("16px");
    });

    it("does not count a fixed header that is hidden", async () => {
      const bar = setup();
      header("position: fixed; left: 0; top: 0; width: 390px; height: 760px; visibility: hidden;");
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("16px");
    });

    it("does not count a fixed header that is hidden, even when a visible child sits under the point", async () => {
      const bar = setup();
      const hidden = header("position: fixed; left: 0; top: 0; width: 390px; height: 760px; visibility: hidden;");
      const child = document.createElement("div");
      child.style.cssText = "visibility: visible; height: 20px;";
      hidden.append(child);
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("16px");
    });

    it("does not count the toaster's own elements at the window's top edge", async () => {
      const bar = setup();
      const own = document.createElement("div");
      bar.append(own);
      own.style.cssText = "position: fixed; top: 0; left: 16px; width: 358px; height: 60px;";
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(movedTop(bar)).toBe("16px");
    });

    it("does not treat a control inside the stack as a control to move the stack for", async () => {
      const bar = setup();
      const inside = document.createElement("button");
      inside.dataset.case = "inside";
      inside.textContent = "Undo";
      inside.style.cssText = "position: absolute; left: 0; top: 0;";
      bar.querySelector('[data-ouro="toast"]')!.append(inside);
      await tab("inside");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("does not move the stack for a pointer's focus on a control it covers", async () => {
      const bar = setup();
      const field = pointerControl("pointer", { left: 100, top: 752, width: 100, height: 17 });
      await userEvent.click(field);
      await frames(3);
      expect(document.activeElement).toBe(field);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("does not move the stack for a pointer's press on a text field it covers, which :focus-visible shows as keyboard focus", async () => {
      const bar = setup();
      const field = control("field", COVERED, "input");
      await userEvent.click(field);
      await frames(3);
      expect(document.activeElement).toBe(field);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("moves the stack for keyboard focus on a control it covers after a pointer press", async () => {
      const bar = setup();
      control("covered", COVERED);
      const field = control("field", MIDDLE, "input");
      await userEvent.click(field);
      await frames(3);
      await pressTab({ shift: true });
      expect(document.activeElement).toBe(caseOf("covered"));
      // The browser's turn to scroll the control into view: the stack moves once it has ended.
      await frames(3);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("moves the stack for a control it covers that a script focuses before anyone presses a key or a pointer", async () => {
      const bar = setup();
      control("covered", COVERED);
      caseOf("covered").focus();
      await frames(3);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("reads each element of the window's top edge once a measure, though several points sit under it", async () => {
      setup();
      const top = header({ left: 0, top: 0, width: 390, height: 100 });
      control("covered", COVERED);
      const points = vi.spyOn(document, "elementsFromPoint");
      const styles = vi.spyOn(window, "getComputedStyle");
      await tab("covered");
      advance(FADE_MS);
      // Each measure asks six points what is under them, and reads the header once.
      const measures = points.mock.calls.length / 6;
      expect(measures).toBeGreaterThan(0);
      expect(styles.mock.calls.filter(([node]) => node === top)).toHaveLength(measures);
      vi.restoreAllMocks();
    });
  });

  describe("a toast still sliding in", () => {
    it("moves the stack back to the bottom for a control the top stack covers, though a toast hung below the window as it moved up", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("top", TOP);
      // The front toast still sliding in from below the window, as a loaded machine draws it, when the stack moves up.
      const front = bar.querySelector<HTMLElement>('[data-ouro="toast"]')!;
      front.style.transform = "translateY(40px)";
      await tab("covered");
      advance(FADE_MS);
      await frames();
      expect(stateOf(bar).moved).toBe("top");
      // At rest, and focus lands under the top stack: the bottom fits again, and the stack goes back.
      front.style.transform = "";
      await tab("top");
      advance(FADE_MS);
      await frames();
      expect(stateOf(bar).moved).toBeNull();
    });
  });

  describe("a scroll that brings focus into view late", () => {
    /** Moves the stack to the top for a covered control, then puts focus on a control above the window, unscrolled, and lets the frame that looks at it pass. */
    async function focusBeforeTheScroll(scroller: "the window" | "a scroll container") {
      const bar = setup();
      control("covered", COVERED);
      const late = scrolledAway("late", scroller);
      await tab("covered");
      advance(FADE_MS);
      await frames();
      expect(stateOf(bar).moved).toBe("top");
      // The browser's scroll to the focused control comes after the frame that looks at it, as WebKit's sometimes does.
      late.node.focus({ preventScroll: true });
      await frames();
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
      return { bar, node: late.node, scrollBack: late.scrollBack };
    }

    it.each(["the window", "a scroll container"] as const)("looks again once the browser's scroll in %s has stopped, and moves the stack off the control it brought under it", async (scroller) => {
      const { bar, scrollBack } = await focusBeforeTheScroll(scroller);
      scrollBack();
      await frames(3);
      expect(stateOf(bar).fading).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
    });

    it("does not move the stack for a covered control before the browser's scroll on the second frame brings it clear", async () => {
      const bar = setup();
      // 790px down the window while the page is scrolled 1000px: under the bottom stack.
      const low = scrolledAway("low", "the window", 1790);
      await frames(3);
      low.node.focus({ preventScroll: true });
      await frame();
      // WebKit's scroll to the focused control starts on the second frame and leaves it 290px down the window.
      scrollTo(0, 1500);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("leaves a scroll that starts after the browser's turn, three frames from the focus change, to the person: the stack stays", async () => {
      const bar = setup();
      control("covered", COVERED);
      // In view already (500px down the window while scrolled 1000px): a focus change that needs no browser scroll.
      const inView = scrolledAway("in-view", "the window", 1500);
      await tab("covered");
      advance(FADE_MS);
      await frames();
      expect(stateOf(bar).moved).toBe("top");
      inView.node.focus({ preventScroll: true });
      // Its scroll starts on the fourth frame: a focus change that needed none, then a scroll the page hears no key or wheel for.
      await frames(3);
      scrollTo(0, 1480);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("waits up to 200ms for a browser scroll when focus lands on a control above the window, and leaves a scroll at 200ms to the person (#6021)", async () => {
      const runAt = async (top: number, waitMs: number, expectedFade: boolean) => {
        const bar = setup();
        control("covered", COVERED);
        const above = scrolledAway("above", "the window", top);
        await tab("covered");
        advance(FADE_MS);
        await frames();
        expect(stateOf(bar).moved).toBe("top");
        // An unrelated scroll before focus must not count as this control's browser scroll.
        document.dispatchEvent(new Event("scroll"));
        const held = holdFrames();
        try {
          above.node.focus({ preventScroll: true });
          let remaining = waitMs;
          while (remaining > 0) {
            const step = Math.min(16, remaining);
            held.step(step);
            remaining -= step;
          }
          const saw = new Promise<void>((resolve) => window.addEventListener("scroll", () => resolve(), { once: true }));
          scrollTo(0, top - 20);
          await saw;
          held.step(16);
          held.step(16);
          held.step(16);
          expect(stateOf(bar).fading).toBe(expectedFade);
          if (expectedFade) {
            advance(FADE_MS);
            expect(stateOf(bar).moved).toBeNull();
          }
        } finally {
          held.release();
          handle?.release();
          handle = undefined;
          for (const node of added.splice(0)) node.remove();
        }
      };
      // Bottom at 0 (wholly above the window): still watching at 199ms, finished at 200ms.
      await runAt(1000 - TOP.height, 199, true);
      await runAt(1000 - TOP.height, 200, false);
      // Bottom at 1 (1px inside the window): ends on the 3-frame in-view turn (64ms).
      await runAt(1000 - TOP.height + 1, 64, false);
    });

    it("waits up to 200ms for a browser scroll when focus lands on a control below the window (#6021)", async () => {
      const runAt = async (top: number, expectedFade: boolean) => {
        const bar = setup();
        const below = scrolledAway("below", "the window", top);
        await frames();
        const held = holdFrames();
        try {
          below.node.focus({ preventScroll: true });
          for (let index = 0; index < 5; index++) held.step(16);
          const saw = new Promise<void>((resolve) => window.addEventListener("scroll", () => resolve(), { once: true }));
          scrollTo(0, top - COVERED.top);
          await saw;
          held.step(16);
          held.step(16);
          held.step(16);
          expect(stateOf(bar).fading).toBe(expectedFade);
          if (expectedFade) {
            advance(FADE_MS);
            expect(stateOf(bar).moved).toBe("top");
          }
        } finally {
          held.release();
          handle?.release();
          handle = undefined;
          for (const node of added.splice(0)) node.remove();
        }
      };
      // Top at innerHeight (wholly below the window): still watching at 80ms (> 3 frames).
      await runAt(1000 + innerHeight, true);
      // Top at innerHeight - 1 (1px inside the window): ends on the 3-frame in-view turn (80ms).
      await runAt(1000 + innerHeight - 1, false);
    });

    it("gives each focus change its own turn: an earlier one's does not cut the next one's short", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      const late = scrolledAway("late", "the window");
      await tab("covered");
      advance(FADE_MS);
      caseOf("middle").focus();
      await frames();
      // Two frames into the middle control's turn, focus moves on; the scroll for it starts on its own third frame.
      late.node.focus({ preventScroll: true });
      await frames();
      late.scrollBack();
      await frames(3);
      expect(stateOf(bar).fading).toBe(true);
    });

    it("gives a focus change its own turn while an earlier control's scroll is still being waited out", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      const late = scrolledAway("late", "the window");
      await tab("covered");
      advance(FADE_MS);
      caseOf("middle").focus();
      // A scroll for the middle control, and focus moves on before it has been waited out.
      scrollTo(0, 900);
      await frame();
      late.node.focus({ preventScroll: true });
      await frames();
      late.scrollBack();
      await frames(3);
      expect(stateOf(bar).fading).toBe(true);
    });

    it("waits out the focus turn when an earlier scroll arrives on the first frame and this control's scroll arrives a quiet frame later (#5896)", async () => {
      const bar = setup();
      // Mirrors a two-Tab jump on a tall page: 834px down after the earlier focus's scroll to 964 (clear), then 820px after this control's scroll to 978 (covered).
      const foot = scrolledAway("foot", "the window", 1798);
      await frames();
      scrollTo(0, 964);
      await frames();
      foot.node.focus({ preventScroll: true });
      // Frame 1: the earlier focus's scroll event arrives while the page is still at 964 (uncovered).
      document.dispatchEvent(new Event("scroll"));
      // Frame 1 and a quiet Frame 2 pass before the browser scrolls the newly focused control on Frame 3.
      await frames(2);
      scrollTo(0, 978);
      await frames(3);
      expect(stateOf(bar).fading).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("keeps watching across a single quiet frame when a scroll arrives on the second frame and continues on the fourth (#5896)", async () => {
      const bar = setup();
      const foot = scrolledAway("foot", "the window", 1798);
      await frames();
      scrollTo(0, 964);
      await frames();
      foot.node.focus({ preventScroll: true });
      // Frame 1: no scroll yet.
      await frame();
      // Frame 2: the earlier focus's scroll event arrives while the page is still at 964 (uncovered).
      document.dispatchEvent(new Event("scroll"));
      // Frame 2 and a quiet Frame 3 pass before the browser scrolls the newly focused control on Frame 4.
      await frames(2);
      scrollTo(0, 978);
      await frames(3);
      expect(stateOf(bar).fading).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("waits for a scroll that lasts several frames to stop before it looks", async () => {
      const { bar } = await focusBeforeTheScroll("the window");
      // Over the control from the second frame on, the stack must not decide until the scroll has stopped.
      scrollTo(0, 500);
      await frame();
      scrollTo(0, 0);
      await frame();
      scrollTo(0, 1);
      await frame();
      expect(stateOf(bar).fading).toBe(false);
      await frames(2);
      expect(stateOf(bar).fading).toBe(true);
    });

    it.each([
      ["a key press", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }))],
      ["the wheel", () => document.dispatchEvent(new WheelEvent("wheel", { deltaY: -1000 }))],
      [
        "the wheel over a part of the page that keeps it to itself",
        (node: HTMLElement) => {
          node.addEventListener("wheel", (event) => event.stopPropagation());
          node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -1000 }));
        },
      ],
    ] as const)("leaves a scroll after %s to the person: the stack stays", async (_, press) => {
      const { bar, node, scrollBack } = await focusBeforeTheScroll("the window");
      press(node);
      scrollBack();
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("looks at a covered control as a key press ends the browser's turn, before the person's scroll", async () => {
      const bar = setup();
      control("top", TOP);
      control("covered", COVERED);
      await tab("top");
      caseOf("covered").focus();
      expect(stateOf(bar).fading).toBe(false);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
      expect(stateOf(bar).fading).toBe(true);
    });

    it("looks again for the first scroll after a focus change only: a later one is the person's", async () => {
      const bar = setup();
      // 790px down the window once the page is scrolled 2000px: under the bottom stack.
      const low = scrolledAway("low", "the window", 2790);
      // The page's own scroll lands before focus moves, so it is no part of the focus's turn.
      await frames();
      low.node.focus({ preventScroll: true });
      await frames();
      // The browser's scroll stops short of the stack, and the stack stays.
      scrollTo(0, 1500);
      await frames(3);
      expect(stateOf(bar).fading).toBe(false);
      // A scroll after it, with no key or wheel the page hears, as a screen reader's or the scrollbar's: the stack stays too.
      scrollTo(0, 2000);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      // A key press once the turn has ended, with no focus change, does not look again either.
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("leaves a scroll before any focus change to the person, as when the stack first shows", async () => {
      // 790px down the window once the page is scrolled 2000px: under the bottom stack. Focus is on it before the stack shows.
      const low = scrolledAway("low", "the window", 2790);
      low.node.focus({ preventScroll: true });
      const bar = stage();
      handle = keepFocusClear(bar);
      await frames();
      scrollTo(0, 2000);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    /** Puts focus on a control that a scroll of the page to 2000px brings under the bottom stack, within the browser's turn. */
    async function focusLow() {
      const bar = setup();
      // 790px down the window once the page is scrolled 2000px: under the bottom stack.
      const low = scrolledAway("low", "the window", 2790);
      // The page's own scroll lands before focus moves, so it is no part of the focus's turn.
      await frames();
      low.node.focus({ preventScroll: true });
      await frame();
      return bar;
    }

    it("does not look after it is released for a scroll that had started", async () => {
      const bar = await focusLow();
      scrollTo(0, 2000);
      await frame();
      handle!.release();
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("does not look after it is released for a scroll that starts after", async () => {
      const bar = await focusLow();
      handle!.release();
      scrollTo(0, 2000);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });
  });

  describe("settling", () => {
    it("moves back to the bottom only once the stack has rested for the settle time from its last move", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      advance(FADE_MS);
      await tab("middle");
      advance(SETTLE_MS - 1);
      expect(stateOf(bar).moved).toBe("top");
      advance(1);
      expect(stateOf(bar).fading).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      expect(movedTop(bar)).toBe("");
    });

    it("measures the settle time from each landing, so an earlier move's timer does not end a later rest", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("top", TOP);
      control("covered-again", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      advance(FADE_MS);
      advance(200);
      await tab("top");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
      await tab("covered-again");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
      await tab("middle");
      advance(SETTLE_MS - FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
      advance(FADE_MS);
      expect(stateOf(bar).fading).toBe(true);
    });

    it("forgets it has rested on each landing, so a rest that began before a move does not carry over", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("top", TOP);
      control("covered-again", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      await tab("top");
      advance(FADE_MS);
      await tab("covered-again");
      advance(FADE_MS);
      await tab("middle");
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("keeps a stack at the top for a pointer's focus on a control it covers, once it has rested", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      const field = pointerControl("pointer", { left: 100, top: 30, width: 100, height: 30 });
      await userEvent.click(field);
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("looks again once the stack lands, for focus that moved under its new place during the fade", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("top", TOP);
      await tab("covered");
      expect(stateOf(bar).fading).toBe(true);
      await tab("top");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: true, edge: "top" });
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("does not move a stack that has moved back to the bottom again once it has rested", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("top", TOP);
      await tab("covered");
      advance(FADE_MS);
      await tab("top");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
      advance(SETTLE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("moves back on the frame after focus falls to nothing, once the stack has rested", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      (document.activeElement as HTMLElement).blur();
      await frames();
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("stays at the top when focus moves to another control the bottom stack covers, once it has rested", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("covered-too", { left: 100, top: 800, width: 100, height: 20 });
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      await tab("covered-too");
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("stays at the top when focus moves to a control only the full stack at the bottom covers, once it has rested", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("peek", { left: 100, top: 752, width: 100, height: 17 });
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      await tab("peek");
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("moves the stack again for a control it covers once it has come back to the bottom", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      control("covered-again", { left: 100, top: 800, width: 100, height: 20 });
      await tab("covered");
      advance(FADE_MS);
      await tab("middle");
      advance(SETTLE_MS);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
      await tab("covered-again");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("does not move the stack for focus that changes while no toast is laid out", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      advance(FADE_MS);
      advance(SETTLE_MS);
      for (const toast of bar.querySelectorAll('[data-ouro="toast"]')) toast.remove();
      await tab("middle");
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });
  });

  it("does not decide at focusout when focus moves to another control, but once focus has landed on it", async () => {
    const bar = setup();
    control("covered", COVERED);
    control("middle", MIDDLE);
    await tab("covered");
    advance(FADE_MS);
    advance(SETTLE_MS);
    expect(stateOf(bar).moved).toBe("top");
    caseOf("middle").focus();
    expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    await frames();
    expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
  });

  it("does not move for focus that falls to nothing and lands on a control the bottom covers in the same task", async () => {
    const bar = setup();
    control("covered", COVERED);
    await tab("covered");
    advance(FADE_MS);
    advance(SETTLE_MS);
    expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    // A press blurs the control and focuses the next one before any frame; the stack looks once focus has landed.
    (document.activeElement as HTMLElement).blur();
    caseOf("covered").focus();
    await frames();
    expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
  });

  describe("the fade", () => {
    it("lands a move on the viewport's own opacity transition, without waiting for the fallback", async () => {
      const bar = setup();
      bar.style.transition = "";
      control("covered", COVERED);
      await tab("covered");
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      bar.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "opacity" }));
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("does not land on a transition of a toast in the stack, nor on another property of the viewport", async () => {
      const bar = setup();
      bar.style.transition = "";
      control("covered", COVERED);
      await tab("covered");
      bar.querySelector('[data-ouro="toast"]')!.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "opacity" }));
      bar.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "transform" }));
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      expect(bar.hasAttribute("data-ouro-toaster-moved")).toBe(false);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("lands a move after the fallback time when no transition ends", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS - 1);
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      advance(1);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("ignores full-screen fixed overlays in clearance so a sheet backdrop mounting mid-fade never moves the stack off screen (#6615)", async () => {
      const bar = setup();
      header({ left: 0, top: 0, width: 390, height: 60 });
      control("covered", COVERED);
      await tab("covered");
      expect(stateOf(bar).fading).toBe(true);
      // A full-screen sheet backdrop and viewport (fixed inset-0) mount during the fade.
      header({ left: 0, top: 0, width: 390, height: innerHeight });
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
      expect(movedTop(bar)).toBe("76px");
    });

    it("cancels a pending top move when the app moves the viewport to the top or a tall header leaves no room mid-fade (#6615)", async () => {
      // Case 1: app moves the viewport to the top via CSS during the fade (before markEdge updates data-edge).
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      expect(stateOf(bar).fading).toBe(true);
      bar.style.top = "16px";
      bar.style.removeProperty("bottom");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      expect(movedTop(bar)).toBe("");

      // Case 2: data-edge changes to top during the fade while the viewport still sits at the bottom.
      handle!.release();
      for (const node of added.splice(0)) node.remove();
      const barEdge = setup();
      control("covered", COVERED);
      await tab("covered");
      expect(stateOf(barEdge).fading).toBe(true);
      barEdge.setAttribute("data-edge", "top");
      advance(FADE_MS);
      expect(stateOf(barEdge)).toEqual({ moved: null, collapsed: false, fading: false, edge: "top" });
      expect(movedTop(barEdge)).toBe("");
      expect(padding()).toBe("");

      // Case 3: a real tall header (< innerHeight) mounts mid-fade so top + height > innerHeight; once removed, later moves still work.
      handle!.release();
      for (const node of added.splice(0)) node.remove();
      const barTall = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      expect(stateOf(barTall).fading).toBe(true);
      const tall = header({ left: 0, top: 0, width: 390, height: 760 });
      advance(FADE_MS);
      expect(stateOf(barTall)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      expect(movedTop(barTall)).toBe("");
      // Confirm fading cleared cleanly so a subsequent focus move works once the tall header is gone.
      tall.remove();
      await tab("middle");
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(barTall).moved).toBe("top");
    });

    it("keeps data-edge top when relaxing a moved stack whose own layout now sits at the top, and bottom when lifted by avoid (#6615)", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("middle", MIDDLE);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
      // App switches Toaster's own layout to top-4 bottom-auto while the stack is moved to top.
      bar.style.top = "16px";
      bar.style.removeProperty("bottom");
      await tab("middle");
      advance(SETTLE_MS);
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "top" });
      expect(movedTop(bar)).toBe("");

      // Exact middle (top === innerHeight / 2) is still bottom, and an inline bottom lift above middle stays bottom.
      handle!.release();
      for (const node of added.splice(0)) node.remove();
      for (const style of [`position: fixed; left: 16px; top: ${innerHeight / 2}px; width: 358px; height: 0;`, "position: fixed; left: 16px; bottom: 500px; width: 358px; height: 0;"]) {
        const lifted = setup();
        control("covered", COVERED);
        control("clear", { left: 100, top: 150, width: 100, height: 30 });
        await tab("covered");
        advance(FADE_MS);
        lifted.style.cssText = style;
        await tab("clear");
        advance(SETTLE_MS);
        advance(FADE_MS);
        expect(stateOf(lifted)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
        handle!.release();
        for (const node of added.splice(0)) node.remove();
      }
    });

    it("lands a move on the next frame when no fade starts, without waiting for the fallback", async () => {
      const bar = setup();
      bar.style.transition = "none";
      control("covered", COVERED);
      const fades: boolean[] = [];
      const watcher = new MutationObserver(() => fades.push(bar.hasAttribute("data-ouro-toaster-fading")));
      watcher.observe(bar, { attributes: true, attributeFilter: ["data-ouro-toaster-fading"] });
      // The fake clock never moves, so the fallback never runs.
      await tab("covered");
      await frames();
      watcher.disconnect();
      expect(fades).toEqual([true, false]);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("lands a move on the next frame when only another property of the viewport transitions", async () => {
      const bar = setup();
      bar.style.transition = "transform 60s";
      const style = document.createElement("style");
      style.textContent = "[data-ouro-toaster-fading] { transform: translateY(1px); }";
      document.head.append(style);
      added.push(style);
      control("covered", COVERED);
      await tab("covered");
      await frames();
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("does not land a move on a frame after the keeper lets go mid-fade", async () => {
      const bar = setup();
      bar.style.transition = "none";
      control("covered", COVERED);
      const held = holdFrames();
      await pressTab();
      held.until(() => bar.hasAttribute("data-ouro-toaster-fading"));
      handle!.release();
      handle = undefined;
      held.step();
      held.step();
      held.release();
      expect(bar.hasAttribute("data-ouro-toaster-moved")).toBe(false);
    });

    it("does not land a move on the cancel of the last landing's fade-in, which a new move causes", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      bar.dispatchEvent(new TransitionEvent("transitioncancel", { bubbles: true, propertyName: "opacity" }));
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });

    it("does not start a second fade while one is fading", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("covered-too", { left: 100, top: 795, width: 100, height: 20 });
      await tab("covered");
      const changes: string[] = [];
      const watcher = new MutationObserver((records) => changes.push(...records.map((record) => String(record.attributeName))));
      watcher.observe(bar, { attributes: true, attributeFilter: ["data-ouro-toaster-fading", "data-ouro-toaster-moved"] });
      await tab("covered-too");
      watcher.disconnect();
      expect(changes).toEqual([]);
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("keeps the stack where it is for a press on it while it fades out to move, and moves it for the next keyboard focus it covers (#6151)", async () => {
      const bar = setup();
      control("covered", COVERED);
      control("covered-too", { left: 100, top: 795, width: 100, height: 20 });
      await tab("covered");
      expect(bar.hasAttribute("data-ouro-toaster-fading")).toBe(true);
      // A press begins on a toast, and the fade ends before its release: a move then would send the release elsewhere.
      bar.querySelector('[data-ouro="toast"]')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      bar.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "opacity" }));
      advance(FADE_MS);
      await frames();
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      await tab("covered-too");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
    });

    it("lets a move land for a press outside the stack while it fades out", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      caseOf("covered").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: "top", collapsed: false, fading: false, edge: "top" });
    });
  });

  describe("the padding", () => {
    it("gives the page's scroll padding the stack's height and its bottom gap while the stack is at the bottom", () => {
      setup();
      expect(padding()).toBe("86px");
    });

    it("gives the page's own padding back while the stack is at the top, and its own again at the bottom", async () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      const bar = setup();
      expect(padding()).toBe("86px");
      control("covered", COVERED);
      control("top", TOP);
      await tab("covered");
      advance(FADE_MS);
      expect(padding()).toBe("7px");
      await tab("top");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBeNull();
      expect(padding()).toBe("86px");
    });

    it("measures the stack again when refreshed, so the padding follows the front toast's height", () => {
      setup();
      const front = document.querySelector<HTMLElement>('[data-ouro="toast"]')!;
      front.style.height = "100px";
      front.style.bottom = "0";
      handle!.refresh();
      expect(padding()).toBe("116px");
    });

    it("ignores a toast that is not displayed when it measures the stack", () => {
      const bar = setup();
      toast(bar, "display: none; bottom: 0; left: 0; width: 358px; height: 58px;");
      handle!.refresh();
      expect(padding()).toBe("86px");
    });

    it("keeps the page's own padding while no toast is laid out", () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      const bar = setup({ toasts: 0 });
      expect(bar.querySelectorAll('[data-ouro="toast"]')).toHaveLength(0);
      expect(padding()).toBe("7px");
    });

    it("keeps the page's own padding to give back when it is refreshed twice before it is released", () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      setup();
      handle!.refresh();
      handle!.refresh();
      handle!.release();
      expect(padding()).toBe("7px");
    });
  });

  describe("without an active element", () => {
    it("decides nothing while the document reports no active element", async () => {
      const bar = setup();
      Object.defineProperty(document, "activeElement", { configurable: true, get: () => null });
      try {
        document.dispatchEvent(new FocusEvent("focusin"));
        await frames(3);
        document.dispatchEvent(new FocusEvent("focusout"));
        handle!.refresh();
        expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      } finally {
        delete (document as { activeElement?: Element | null }).activeElement;
      }
    });
  });

  describe("releasing", () => {
    it("lets go of the page: restores its padding, moves the stack back to the bottom and clears its state", async () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar).moved).toBe("top");
      handle!.release();
      expect(padding()).toBe("7px");
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
      expect(movedTop(bar)).toBe("");
    });

    it("stops a move that is fading when it is released, so nothing lands after", async () => {
      const bar = setup();
      control("covered", COVERED);
      await tab("covered");
      handle!.release();
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("stops its settle timer when it is released, so a later rest moves nothing", async () => {
      const bar = setup();
      control("top", TOP);
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      handle!.release();
      await pressTab({ shift: true });
      await pressTab();
      await frames();
      advance(SETTLE_MS);
      await frames();
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("does not decide for a frame still pending when it is released", async () => {
      const bar = setup();
      control("covered", COVERED);
      await pressTab();
      handle!.release();
      await frames(3);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });

    it("measures a window resize after the page has laid out, not inside the listener, once for a burst", async () => {
      setup();
      await frames(4);
      const toastReads = countToastReads();
      await frames(2);
      expect(toastReads.count).toBe(0);
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      expect(toastReads.count).toBe(0);
      await expect.poll(() => toastReads.count).toBe(2);
      await frames(2);
      expect(toastReads.count).toBe(2);
      // Once the one-shot observer fires it disconnects, so later document resizes without a window resize do not refresh.
      const prevMinHeight = document.documentElement.style.minHeight;
      document.documentElement.style.minHeight = "2000px";
      try {
        await frames(2);
        expect(toastReads.count).toBe(2);
      } finally {
        document.documentElement.style.minHeight = prevMinHeight;
      }
      // A subsequent window resize arms a fresh one-shot observation.
      window.dispatchEvent(new Event("resize"));
      expect(toastReads.count).toBe(2);
      await expect.poll(() => toastReads.count).toBe(4);
    });

    it("measures again when only the visual viewport reports a new page size, not for a pinch or a keyboard (#7780)", async () => {
      const silence = (event: Event) => event.stopImmediatePropagation();
      addEventListener("resize", silence);
      const reported = () => window.visualViewport!.dispatchEvent(new Event("resize"));
      try {
        setup();
        await frames(4);
        const toastReads = countToastReads();
        reported();
        await frames(3);
        expect(toastReads.count).toBe(0);
        await page.viewport(390, 760);
        reported();
        await expect.poll(() => toastReads.count).toBeGreaterThan(0);
        await frames(3);
        const { count } = toastReads;
        reported();
        await frames(3);
        expect(toastReads.count).toBe(count);
      } finally {
        removeEventListener("resize", silence);
      }
    });

    it("measures a window resize that the visual viewport reports too, though the page keeps its size", async () => {
      setup();
      await frames(4);
      const toastReads = countToastReads();
      window.dispatchEvent(new Event("resize"));
      window.visualViewport!.dispatchEvent(new Event("resize"));
      await expect.poll(() => toastReads.count).toBe(2);
      // The window's resize is spent: the visual viewport's next one alone measures nothing.
      window.visualViewport!.dispatchEvent(new Event("resize"));
      await frames(3);
      expect(toastReads.count).toBe(2);
    });

    it("follows the window, and lets go of it, where the browser has no visual viewport", async () => {
      vi.stubGlobal("visualViewport", null);
      try {
        setup();
        await frames(4);
        const toastReads = countToastReads();
        window.dispatchEvent(new Event("resize"));
        await expect.poll(() => toastReads.count).toBe(2);
        handle!.release();
        window.dispatchEvent(new Event("resize"));
        await frames(3);
        expect(toastReads.count).toBe(2);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("cancels a pending resize observation when it is released", async () => {
      setup();
      await frames(4);
      const toastReads = countToastReads();
      window.dispatchEvent(new Event("resize"));
      handle!.release();
      await frames(3);
      expect(toastReads.count).toBe(0);
      window.dispatchEvent(new Event("resize"));
      await frames(3);
      expect(toastReads.count).toBe(0);
    });

    it("lets go of the visual viewport when it is released", async () => {
      setup();
      await frames(4);
      handle!.release();
      const toastReads = countToastReads();
      await page.viewport(390, 760);
      window.visualViewport!.dispatchEvent(new Event("resize"));
      await frames(3);
      expect(toastReads.count).toBe(0);
    });

    it("measures a window resize inside the listener where there is no ResizeObserver", () => {
      vi.stubGlobal("ResizeObserver", undefined);
      setup();
      const toastReads = countToastReads();
      window.dispatchEvent(new Event("resize"));
      vi.unstubAllGlobals();
      expect(toastReads.count).toBeGreaterThan(0);
    });

    it("stops listening to focus, the window's size and the viewport's transitions when it is released", async () => {
      document.documentElement.style.scrollPaddingBottom = "7px";
      const bar = setup();
      handle!.release();
      window.dispatchEvent(new Event("resize"));
      bar.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "opacity" }));
      await frames(2);
      expect(padding()).toBe("7px");
      control("covered", COVERED);
      await tab("covered");
      advance(FADE_MS);
      expect(stateOf(bar)).toEqual({ moved: null, collapsed: false, fading: false, edge: "bottom" });
    });
  });
});
