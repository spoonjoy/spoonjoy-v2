import { StrictMode, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";
import { Toaster, type ToasterProps } from "~/components/ouro/toast/toaster";
import { announceUpdated, toast, TOAST_PENDING_EVENT, type ToastOptions } from "~/lib/ouro/toast";
import { rubberband, springAt } from "~/lib/ouro/spring";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";
import { holdFrames } from "~/lib/ouro/testing/frames";
import { watchAnnouncements } from "~/lib/ouro/testing/announcements";
import { watchLayoutReads } from "~/lib/ouro/testing/layout-reads";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  // A second render in a test reads its edge on a real frame too.
  held?.release();
  held = undefined;
  const root = createRoot(host);
  roots.push(root);
  // A Toaster's live regions take their first text 100ms after they appear (Safari drops it sooner),
  // so its settle timer runs on a clock the test moves on, unless the test already holds one.
  const own = !vi.isFakeTimers();
  if (own) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => root.render(node));
  if (viewport()) await act(async () => void (await vi.advanceTimersByTimeAsync(150)));
  if (own) vi.useRealTimers();
  // The Toaster reads its edge on the page's next frame.
  if (viewport()) await until(() => viewport()!.hasAttribute("data-edge"), true);
  if (holdAfterRender && !held) holdPageFrames();
  return { host, root, unmount: () => act(async () => root.unmount()) };
}

const viewport = () => document.querySelector<HTMLElement>('[data-ouro="toaster"]');
const toasts = () => [...document.querySelectorAll<HTMLElement>('[data-ouro="toast"]')];
const toastNamed = (message: string) => toasts().find((item) => item.querySelector("[data-ouro-toast-title]")?.textContent === message);
const showing = (message: string) => {
  const item = toastNamed(message);
  return Boolean(item && !item.hasAttribute("data-ending-style"));
};

let held: ReturnType<typeof holdFrames> | undefined;
/**
 * Holds the page's animation frames and performance.now for a test, so a spring that settles on frames settles as
 * fast as the test steps it: `frame()` moves it on 16ms instead of waiting for a real frame.
 */
const holdPageFrames = () => void (held = holdFrames());
/** Set by a describe that holds the page's frames once its Toaster has read its edge, which takes a real frame. */
let holdAfterRender = false;
/** One frame: a real one, or 16ms of the held ones. */
const frame = () => (held ? act(async () => held!.step(16)) : new Promise((resolve) => requestAnimationFrame(resolve)));

/**
 * Waits on frames until `read()` equals `expected`. Unlike expect.poll it never moves a fake
 * clock on, so a test that took over the toasts' countdowns (`fakeClock`) decides alone when they run.
 */
async function until<T>(read: () => T, expected: T) {
  const same = () => JSON.stringify(read()) === JSON.stringify(expected);
  const deadline = performance.now() + 10_000;
  while (!same() && performance.now() < deadline) await frame();
  expect(read(), same() ? undefined : toasterState()).toEqual(expected);
}

/**
 * The focus events, presses and scrolls of the test so far, kept so a wait that fails can say what the page heard: a
 * WebKit install run once left the stack under a Tab-focused control and never started a move (#5543).
 */
let heard: string[] = [];
let heardFrom = 0;
for (const type of ["focusin", "focusout", "keydown", "pointerdown", "scroll", "blur", "focus"]) {
  window.addEventListener(
    type,
    (event) => {
      const target = event.target instanceof Element ? (event.target.getAttribute("data-case") ?? event.target.tagName.toLowerCase()) : event.target === window ? "window" : "document";
      // It reads no layout (not even scrollY), so it neither moves the timing it records nor counts in watchLayoutReads.
      if (heard.length < 200) heard.push(`${Math.round(performance.now() - heardFrom)}ms ${type} ${target}`);
    },
    { capture: true, passive: true },
  );
}

/** What a failing wait reports of the Toaster: its state attributes, where focus is and whether it shows, and what the page heard. */
function toasterState(): string | undefined {
  const bar = viewport();
  if (!bar) return undefined;
  const active = document.activeElement;
  const box = (rect: DOMRect) => `${Math.round(rect.top)}..${Math.round(rect.bottom)}`;
  const top = document
    .elementsFromPoint(innerWidth / 2, 0)
    .filter((node) => ["fixed", "sticky"].includes(getComputedStyle(node).position))
    .map((node) => `${node.tagName.toLowerCase()}${node.getAttribute("data-ouro") ? `[${node.getAttribute("data-ouro")}]` : ""} ${box(node.getBoundingClientRect())}`);
  return [
    `edge=${bar.getAttribute("data-edge")} moved=${bar.getAttribute("data-ouro-toaster-moved")} fading=${bar.hasAttribute("data-ouro-toaster-fading")} opacity=${getComputedStyle(bar).opacity}`,
    `focus on ${active?.getAttribute("data-case") ?? active?.tagName.toLowerCase()} ${active ? box(active.getBoundingClientRect()) : ""} focus-visible=${active?.matches(":focus-visible")} document has focus=${document.hasFocus()}`,
    `window ${innerHeight}px scrolled ${Math.round(scrollY)}, toasts ${toasts().map((item) => box(item.getBoundingClientRect())).join(", ")}, viewport ${box(bar.getBoundingClientRect())}`,
    `fixed or sticky at the top edge: ${top.join(", ") || "none"}`,
    `heard: ${heard.join(" | ") || "nothing"}`,
  ].join("\n");
}

/**
 * Takes over the toasts' countdowns (Date, setTimeout and clearTimeout), not animation frames, so a
 * timed toast stays until the test moves the clock on (`advance`): a loaded runner can take longer
 * than a toast's duration between two steps. The afterEach hook gives the real clock back.
 */
const fakeClock = () => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
/** Moves the fake clock on by `ms`. */
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** Shows a toast inside act, so React commits it. */
async function show(message: string, options?: ToastOptions, { play = false } = {}) {
  await act(async () => {
    toast(message, options);
  });
  await until(() => showing(message), true);
  const item = toastNamed(message)!;
  // Wait for it to finish sliding in, so a pointer lands where the test measured.
  // Most tests read the stack once it is in place; one that reads it as it settles passes `play`.
  if (!play) viewport()?.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
  await until(() => item.getAnimations().length, 0);
  return item;
}

/** Like expect.poll, but lets every running animation end first, so a leaving toast is gone at once instead of after its exit. */
const settled = <T,>(read: () => T) =>
  expect.poll(() => {
    viewport()?.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
    return read();
  });

/** The toasts' messages, in page order. */
const titles = () => toasts().map((item) => item.querySelector("[data-ouro-toast-title]")!.textContent);

/** Waits until the toast is gone from the page. */
const gone = async (message: string) => {
  // Let the exit animation end now instead of waiting it out.
  await frame();
  viewport()?.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
  await until(() => toastNamed(message) === undefined, true);
};

/** Waits on real frames until `ms` milliseconds have passed, leaving a fake clock where it is. */
async function elapse(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end) await new Promise((resolve) => requestAnimationFrame(resolve));
}

let pointer = { x: 0, y: 0 };
window.addEventListener("pointermove", (event) => (pointer = { x: event.clientX, y: event.clientY }), true);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  heard = [];
  heardFrom = performance.now();
  // A pointer left where an earlier test pressed a toast would hover new ones and pause them.
  if (pointer.x > 8 || pointer.y > 8) await moveMouseAway();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** Moves the pointer to the top corner of the page, away from the toasts. */
async function moveMouseAway() {
  const corner = document.createElement("div");
  Object.assign(corner.style, { position: "fixed", top: "0", left: "0", width: "8px", height: "8px" });
  document.body.append(corner);
  await userEvent.hover(corner);
  corner.remove();
}
afterEach(async () => {
  vi.useRealTimers();
  held?.release();
  held = undefined;
  holdAfterRender = false;
  await act(async () => toast.dismiss());
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const warnings = () => warn.mock.calls.map((call: unknown[]) => String(call[0]));

describe("Toaster", () => {
  it("lays nothing out when it mounts, and reads its edge once the page is laid out", async () => {
    // The first Toaster of a page checks the theme once, which reads layout and is not what this measures.
    await (await render(<Toaster />)).unmount();
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    const reads = watchLayoutReads();
    // Synchronously: a slow runner can reach a frame, where the observer's first read is allowed, before an awaited act returns.
    flushSync(() => root.render(<Toaster />));
    reads.stop();
    expect(reads.names()).toEqual([]);
    await act(async () => {});
    expect(viewport()).not.toBeNull();
    await until(() => viewport()!.getAttribute("data-edge"), "bottom");
  });

  it("reads its edge when a toast arrives, and not when the last one leaves", async () => {
    await render(<Toaster />);
    await show("Only", { duration: 0 });
    // The arrival's own read comes on the next frame; let it pass before watching.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const reads = watchLayoutReads();
    await act(async () => toast.dismiss());
    await gone("Only");
    // A read the departure asked for would come on the next frame.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    reads.stop();
    expect(reads.reads.filter((read) => read.name === "getBoundingClientRect" && read.target === viewport())).toEqual([]);
    const arriving = watchLayoutReads();
    await show("Next", { duration: 0 });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    arriving.stop();
    expect(arriving.reads.some((read) => read.name === "getBoundingClientRect" && read.target === viewport())).toBe(true);
  });

  it("reads no layout in the commit that brings a toast or changes its classes, only on the next frame", async () => {
    await render(<Toaster />);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const reads = watchLayoutReads();
    flushSync(() => {
      toast("Sync", { duration: 0 });
    });
    reads.stop();
    expect(reads.reads.filter((read) => read.name === "getBoundingClientRect" && read.target === viewport())).toEqual([]);
    const classes = watchLayoutReads();
    flushSync(() => roots.at(-1)!.render(<Toaster className="top-4 bottom-auto" />));
    classes.stop();
    expect(classes.reads.filter((read) => read.name === "getBoundingClientRect" && read.target === viewport())).toEqual([]);
    const frame = watchLayoutReads();
    flushSync(() => roots.at(-1)!.render(<Toaster className="top-2 bottom-auto" />));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    frame.stop();
    // The arrival and both class changes asked before the frame; the page is read once.
    expect(frame.reads.filter((read) => read.name === "getBoundingClientRect" && read.target === viewport())).toHaveLength(1);
    await until(() => viewport()!.getAttribute("data-edge"), "top");
  });

  it("hangs from the top and unfurls downward when its layout classes put it at the top", async () => {
    const box = (message: string) => toastNamed(message)!.getBoundingClientRect();
    // At the bottom, by default: the older toast peeks out above the newest.
    const { unmount } = await render(<Toaster />);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(viewport()!.getAttribute("data-edge")).toBe("bottom");
    await show("Older", { duration: 0 });
    await show("Newer", { duration: 0 });
    expect(box("Older").top).toBeLessThan(box("Newer").top);
    await act(async () => toast.dismiss());
    await gone("Older");
    await gone("Newer");
    const removed = vi.spyOn(window, "removeEventListener");
    const disconnected = vi.spyOn(ResizeObserver.prototype, "disconnect");
    await unmount();
    expect(removed).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(disconnected).toHaveBeenCalledTimes(1);
    removed.mockRestore();
    disconnected.mockRestore();
    // At the top: the newest at the top, the older one peeking out below it.
    await render(<Toaster className="top-4 bottom-auto" />);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(viewport()!.getAttribute("data-edge")).toBe("top");
    await show("Older", { duration: 0 });
    await show("Newer", { duration: 0 });
    expect(Math.abs(box("Newer").top - viewport()!.getBoundingClientRect().top)).toBeLessThan(2);
    expect(box("Older").bottom).toBeGreaterThan(box("Newer").bottom);
    // Fanned out, the older one sits below the newest.
    await userEvent.hover(toastNamed("Newer")!);
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    await until(() => toastNamed("Older")!.getAnimations().length, 0);
    expect(box("Older").top).toBeGreaterThanOrEqual(box("Newer").bottom);
    // Layout classes that move it to the bottom read the edge again, with no resize.
    await act(async () => roots.at(-1)!.render(<Toaster className="bottom-4" />));
    await until(() => viewport()!.getAttribute("data-edge"), "bottom");
    await act(async () => roots.at(-1)!.render(<Toaster className="top-4 bottom-auto" />));
    await until(() => viewport()!.getAttribute("data-edge"), "top");
    // A toast arriving reads the edge again, after the app's own CSS moved the toaster with no resize.
    await act(async () => toast.dismiss());
    await gone("Older");
    await gone("Newer");
    await act(async () => roots.at(-1)!.render(<Toaster />));
    await until(() => viewport()!.getAttribute("data-edge"), "bottom");
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = '[data-ouro="toaster"] { top: 72px !important; bottom: auto !important; }';
    try {
      await show("Moved", { duration: 0 });
      await until(() => viewport()!.getAttribute("data-edge"), "top");
    } finally {
      sheet.remove();
    }
    // The attribute is written only when the edge changes.
    const writes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => writes.push(...records));
    observer.observe(viewport()!, { attributeFilter: ["data-edge"] });
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    observer.disconnect();
    expect(writes.length).toBe(1);
    expect(viewport()!.getAttribute("data-edge")).toBe("bottom");
    // A bottom toaster `avoid` lifted past the middle (an inline bottom) stays at the bottom.
    viewport()!.style.bottom = `${window.innerHeight / 2 + 40}px`;
    const synchronous = vi.spyOn(viewport()!, "getBoundingClientRect");
    window.dispatchEvent(new Event("resize"));
    expect(synchronous).not.toHaveBeenCalled();
    synchronous.mockRestore();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(viewport()!.getAttribute("data-edge")).toBe("bottom");
    viewport()!.style.bottom = "";
    await act(async () => roots.at(-1)!.render(<Toaster className="top-4 bottom-auto" />));
    // A resize reads the edge again: a viewport whose top edge is at the middle counts as the bottom.
    viewport()!.style.top = "50vh";
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(viewport()!.getAttribute("data-edge")).toBe("bottom");
  });

  it("defers ResizeObserver edge reads to the next animation frame and cancels them on unmount", async () => {
    const OrigRO = window.ResizeObserver;
    const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      function WrappedRO(cb: ResizeObserverCallback) {
        const rec = { cb, targets: [] as Element[] };
        observers.push(rec);
        const ro = new OrigRO(cb);
        const observe = ro.observe.bind(ro);
        ro.observe = (target: Element, options?: ResizeObserverOptions) => {
          rec.targets.push(target);
          return observe(target, options);
        };
        return ro;
      } as unknown as typeof ResizeObserver,
    );
    try {
      const { unmount } = await render(<Toaster />);
      held?.release();
      held = undefined;
      const bar = viewport()!;
      const vpObserver = observers.find((o) => o.targets.includes(bar));
      expect(vpObserver).toBeDefined();
      bar.removeAttribute("data-edge");
      const reads = vi.spyOn(bar, "getBoundingClientRect");
      // Invoking the observer callback must not read layout or write data-edge synchronously mid-delivery.
      vpObserver!.cb([{ target: bar } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      expect(reads).not.toHaveBeenCalled();
      expect(bar.getAttribute("data-edge")).toBeNull();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(reads).toHaveBeenCalledTimes(1);
      expect(bar.getAttribute("data-edge")).toBe("bottom");
      // Unmounting while a deferred edge read is queued cancels it without reading the detached viewport.
      vpObserver!.cb([{ target: bar } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      await unmount();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(reads).toHaveBeenCalledTimes(1);
      reads.mockRestore();
    } finally {
      vi.stubGlobal("ResizeObserver", OrigRO);
    }
  });

  // Prospective cast lets the RED browser run reach unchanged pre-className runtime.
  // toaster.test-d.ts independently checks the real public API without a cast.
  const layoutProps = (className: string) => ({ className }) as unknown as ToasterProps;

  it("lets unprefixed app clearance and width win on the actual viewport at phone and desktop widths", async () => {
    const { root } = await render(<Toaster />);
    for (const width of [414, 639, 640, 1024]) {
      await page.viewport(width, 896);
      for (const className of ["bottom-20", "w-80", "bottom-20 w-80"]) {
        await act(async () => root.render(<Toaster {...layoutProps(className)} />));
        const region = viewport()!;
        const css = getComputedStyle(region);
        const rect = region.getBoundingClientRect();
        if (className.includes("bottom-20")) {
          expect(css.bottom).toBe("80px");
          expect(896 - rect.bottom).toBeCloseTo(80, 1);
        }
        if (className.includes("w-80")) expect(rect.width).toBeCloseTo(320, 1);
        expect(region.className).toContain(className);
        expect(region.parentElement!.className).not.toContain(className);
      }
    }
    expect(warnings()).toEqual([]);
  });

  it("stays inside the viewport at doubled text on a window just over the phone breakpoint", async () => {
    const html = document.documentElement;
    const old = html.style.fontSize;
    onTestFinished(() => {
      html.style.fontSize = old;
    });
    html.style.fontSize = "200%";
    await page.viewport(700, 800);
    await render(<Toaster />);
    const rect = viewport()!.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(700);
  });

  async function checkDefaultGeometry(onMutated?: () => void) {
    const { root } = await render(<Toaster />);
    const region = viewport()!;
    const html = document.documentElement;
    const oldDir = html.getAttribute("dir");
    const oldSpacing = { value: html.style.getPropertyValue("--spacing"), priority: html.style.getPropertyPriority("--spacing") };
    try {
      for (const spacing of ["0.25rem", "0.3rem"]) {
        html.style.setProperty("--spacing", spacing, oldSpacing.priority);
        const unit = spacing === "0.25rem" ? 4 : 4.8;
        for (const dir of ["ltr", "rtl"]) {
          html.setAttribute("dir", dir);
          onMutated?.();
          for (const width of [414, 639, 640, 1024]) {
            await page.viewport(width, 896);
            await act(async () => root.render(<Toaster />));
            const rect = region.getBoundingClientRect();
            const css = getComputedStyle(region);
            const desktop = width >= 640;
            expect(parseFloat(css.bottom)).toBeCloseTo(desktop ? 6 * unit : 16, 1);
            expect(rect.width).toBeCloseTo(desktop ? 90 * unit : width - 8 * unit, 1);
            expect(dir === "rtl" && desktop ? rect.left : width - rect.right).toBeCloseTo(desktop ? 6 * unit : 4 * unit, 1);
            // Phone bottom is max(1rem, env(safe-area-inset-bottom)), not spacing(4).
            const safeArea = document.createElement("div");
            safeArea.style.bottom = "max(1rem, env(safe-area-inset-bottom))";
            document.body.append(safeArea);
            try {
              if (!desktop) expect(css.bottom).toBe(getComputedStyle(safeArea).bottom);
            } finally {
              safeArea.remove();
            }
          }
        }
      }
    } finally {
      if (oldDir === null) html.removeAttribute("dir");
      else html.setAttribute("dir", oldDir);
      if (oldSpacing.value) html.style.setProperty("--spacing", oldSpacing.value, oldSpacing.priority);
      else html.style.removeProperty("--spacing");
    }
  }

  it("preserves logical default geometry across sm, RTL and a nonstandard spacing scale", async () => {
    await checkDefaultGeometry();
  });

  it("updates viewport layout without replacing or reannouncing a live toast or resetting its countdown", async () => {
    const announced = watchAnnouncements();
    try {
      const { root } = await render(<Toaster {...layoutProps("bottom-20")} />);
      const region = viewport()!;
      // Control the countdown's Date/setTimeout clock, not animation frames or
      // polling. Real host round trips may outlive a finite toast on busy WebKit.
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      await act(async () => { toast("Layout survives", { duration: 2400 }); });
      const item = toastNamed("Layout survives")!;
      expect(item).toBeDefined();
      const count = announced.count("Layout survives");
      expect(count).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1400); });
      await act(async () => root.render(<Toaster {...layoutProps("bottom-24 w-80")} />));
      expect(viewport()).toBe(region);
      expect(toastNamed("Layout survives")).toBe(item);
      expect(getComputedStyle(region).bottom).toBe("96px");
      expect(announced.count("Layout survives")).toBe(count);
      expect(document.querySelectorAll('[data-ouro="toaster"]')).toHaveLength(1);
      // Exact original deadline: neither an early close nor a reset is allowed.
      await act(async () => { await vi.advanceTimersByTimeAsync(999); });
      expect(showing("Layout survives")).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(showing("Layout survives")).toBe(false);
    } finally {
      vi.useRealTimers();
      announced.stop();
    }
  });

  async function checkNamedGeometry(onMutated?: () => void) {
    const style = document.documentElement.style;
    const tokens = ["--spacing-4", "--spacing-6", "--spacing-90"];
    const before = tokens.map((token) => ({ value: style.getPropertyValue(token), priority: style.getPropertyPriority(token) }));
    try {
      style.setProperty("--spacing-4", "18px", before[0]!.priority);
      style.setProperty("--spacing-6", "28px", before[1]!.priority);
      style.setProperty("--spacing-90", "400px", before[2]!.priority);
      onMutated?.();
      await render(<Toaster />);
      await page.viewport(414, 896);
      expect(viewport()!.getBoundingClientRect().width).toBeCloseTo(378, 1);
      expect(viewport()!.getBoundingClientRect().left).toBeCloseTo(18, 1);
      expect(getComputedStyle(viewport()!).bottom).toBe("16px");
      await page.viewport(1024, 896);
      const rect = viewport()!.getBoundingClientRect();
      expect(rect.width).toBeCloseTo(400, 1);
      const rtl = getComputedStyle(viewport()!).direction === "rtl";
      expect(rtl ? rect.left : 1024 - rect.right).toBeCloseTo(28, 1);
      expect(getComputedStyle(viewport()!).bottom).toBe("28px");
    } finally {
      tokens.forEach((token, index) => {
        if (before[index]!.value) style.setProperty(token, before[index]!.value, before[index]!.priority);
        else style.removeProperty(token);
      });
    }
  }

  it("keeps named spacing-scale values on the viewport as well as the universal spacing fallback", async () => {
    await checkNamedGeometry();
  });

  const ambientCases = (["default", "named"] as const).flatMap((kind) =>
    ([null, "", "rtl"] as const).flatMap((dir) =>
      [false, true].map((fail) => ({ kind, dir, dirLabel: dir === null ? "absent" : dir === "" ? "empty" : dir, fail })),
    ),
  );
  it.each(ambientCases)("preserves ambient state for $kind / $dirLabel / thrown=$fail", async ({ kind, dir, fail }) => {
    const html = document.documentElement;
    const ambientDir = html.getAttribute("dir");
    const ambientCss = html.style.cssText;
    const properties = kind === "default" ? ["--spacing"] : ["--spacing-4", "--spacing-6", "--spacing-90"];
    try {
      if (dir === null) html.removeAttribute("dir");
      else html.setAttribute("dir", dir);
      properties.forEach((property, index) => html.style.setProperty(property, kind === "default" ? "0.23rem" : `${19 + index}px`, "important"));
      const expected = properties.map((property) => [html.style.getPropertyValue(property), html.style.getPropertyPriority(property)]);
      const check = kind === "default" ? checkDefaultGeometry : checkNamedGeometry;
      const failure = new Error("ambient-state control");
      if (fail) await expect(check(() => { throw failure; })).rejects.toBe(failure);
      else await check();
      expect(html.hasAttribute("dir")).toBe(dir !== null);
      expect(html.getAttribute("dir")).toBe(dir);
      properties.forEach((property, index) => {
        expect([html.style.getPropertyValue(property), html.style.getPropertyPriority(property)]).toEqual(expected[index]);
      });
    } finally {
      if (ambientDir === null) html.removeAttribute("dir");
      else html.setAttribute("dir", ambientDir);
      html.style.cssText = ambientCss;
    }
  });

  it.each([
    ["bg-red-500", "sets appearance", ":root { --popover"],
    ["text-center", "aligns content", "Toaster owns toast-content alignment; use <Toaster /> without the alignment class"],
  ])("warns once after hydration for %s without recommending a portal wrapper", async (className, problem, hint) => {
    const props = layoutProps(className);
    const host = document.createElement("div");
    host.innerHTML = renderToString(<Toaster {...props} />);
    expect(host.innerHTML).toBe("");
    expect(warnings()).toEqual([]);
    document.body.append(host);
    mounted.push(host);
    let root!: Root;
    await act(async () => { root = hydrateRoot(host, <Toaster {...props} />); });
    roots.push(root);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain(problem);
    expect(warnings()[0]).toContain(hint);
    expect(warnings()[0]).not.toContain("<div");
    await act(async () => root.render(<Toaster {...props} />));
    expect(warnings()).toHaveLength(1);
  });

  it("renders an empty Notifications landmark in a portal, which holds its own live regions", async () => {
    const { host } = await render(<Toaster />);
    const region = viewport()!;
    expect(region).not.toBeNull();
    expect(host.contains(region)).toBe(false);
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBe("Notifications");
    // The toasts are not read out from the region they sit in; two live regions inside it speak for them.
    expect(region.getAttribute("aria-live")).toBe("off");
    expect([...region.querySelectorAll("[aria-live]:not([aria-live=off])")].map((live) => live.getAttribute("aria-live"))).toEqual(["polite", "assertive"]);
    expect(region.textContent).toBe("");
    expect(toasts()).toEqual([]);
  });

  it("translates the region name and the dismiss button with label and closeLabel", async () => {
    await render(<Toaster label="Benachrichtigungen" closeLabel="Schließen" />);
    expect(viewport()!.getAttribute("aria-label")).toBe("Benachrichtigungen");
    const item = await show("Gespeichert", { duration: 0 });
    expect(item.querySelector('button[aria-label="Schließen"]')).not.toBeNull();
  });

  it("stacks above dialogs and sheets, one level over --ouro-layer", async () => {
    await render(<Toaster />);
    const portal = viewport()!.parentElement!;
    // --ouro-layer is 50 from ouro-base, unless the app raised it.
    const layer = Number(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer"));
    expect(layer).toBeGreaterThanOrEqual(50);
    expect(getComputedStyle(portal).zIndex).toBe(String(layer + 1));
    expect(getComputedStyle(portal).isolation).toBe("isolate");
  });

  it("renders nothing on the server", () => {
    expect(renderToString(<Toaster />)).toBe("");
  });

  it("warns once for Sonner's props, with the fix", async () => {
    const props = { position: "top-center", richColors: true, theme: "dark", duration: 3000 } as unknown as ToasterProps;
    await render(<Toaster {...props} />);
    expect(warnings()).toEqual([
      "[ouro-ui] Toaster: position is not a prop; toasts show at the bottom, full width on phones. Fix: <Toaster />.",
      '[ouro-ui] Toaster: richColors is not a prop. Fix: toast("Saved", { tone: "success" }).',
      "[ouro-ui] Toaster: theme is not a prop; dark mode follows the .dark class. Fix: <Toaster />.",
      '[ouro-ui] Toaster: duration is not a prop. Fix: toast("Saved", { duration: 3000 }).',
    ]);
  });

  it("shows toasts in one Toaster only, warns when a second is rendered, and lets the second take over when the first unmounts", async () => {
    const first = await render(<Toaster label="First" />);
    await render(<Toaster label="Second" />);
    expect(document.querySelectorAll('[data-ouro="toaster"]')).toHaveLength(1);
    expect(viewport()!.getAttribute("aria-label")).toBe("First");
    await show("Saved", { duration: 0 });
    expect(toasts()).toHaveLength(1);
    expect(warnings()).toContain(
      "[ouro-ui] Toaster: another <Toaster /> is already mounted, so this one shows toasts only after that one unmounts. Fix: render <Toaster /> once, at the root of your app.",
    );
    await first.unmount();
    await expect.poll(() => viewport()?.getAttribute("aria-label")).toBe("Second");
    await show("Saved again", { duration: 0 });
    expect(document.querySelectorAll('[data-ouro="toaster"]')).toHaveLength(1);
  });

  it("hands toasts to the next Toaster after the first unmounts", async () => {
    const first = await render(<Toaster />);
    await first.unmount();
    await render(<Toaster />);
    await show("Saved", { duration: 0 });
    expect(toasts()).toHaveLength(1);
  });

  it("works under StrictMode, which mounts effects twice", async () => {
    await render(
      <StrictMode>
        <Toaster />
      </StrictMode>,
    );
    await show("Saved", { duration: 0 });
    expect(toasts()).toHaveLength(1);
    expect(warnings()).toEqual([]);
  });
});

describe("toast()", () => {
  it("shows a toast named by its message, with its description, and returns its id", async () => {
    await render(<Toaster />);
    fakeClock();
    let id = "";
    await act(async () => {
      id = toast("Recipe saved", { description: "Find it in your cookbook." });
    });
    expect(id).toMatch(/^ouro-toast-\d+$/);
    await until(() => showing("Recipe saved"), true);
    expect(page.getByRole("dialog", { name: "Recipe saved" }).element()).toBeVisible();
    const item = toastNamed("Recipe saved")!;
    expect(item.getAttribute("aria-modal")).toBe("false");
    expect(item.querySelector("[data-ouro-toast-description]")!.textContent).toBe("Find it in your cookbook.");
    expect(document.getElementById(item.getAttribute("aria-describedby")!)!.textContent).toBe("Find it in your cookbook.");
  });

  it("marks the tone and shows an icon for every tone but secondary", async () => {
    await render(<Toaster />);
    const icons: Record<string, boolean> = {};
    for (const tone of ["secondary", "primary", "success", "warning", "destructive"] as const) {
      const item = await show(`A ${tone} toast`, { tone, duration: 0 });
      expect(item.getAttribute("data-tone")).toBe(tone);
      const icon = item.querySelector("[data-ouro-toast-icon]");
      icons[tone] = icon !== null;
      if (icon) expect(icon.getAttribute("aria-hidden")).toBe("true");
      // Three show at once; make room for the next.
      await act(async () => toast.dismiss());
      await gone(`A ${tone} toast`);
    }
    expect(icons).toEqual({ secondary: false, primary: true, success: true, warning: true, destructive: true });
  });

  it("defaults to secondary, and an unknown tone renders secondary and warns with the tone to use", async () => {
    await render(<Toaster />);
    fakeClock();
    expect((await show("Plain")).getAttribute("data-tone")).toBe("secondary");
    const options = { tone: "error" } as unknown as ToastOptions;
    expect((await show("Upload paused", options)).getAttribute("data-tone")).toBe("secondary");
    const odd = { tone: "loud" } as unknown as ToastOptions;
    await show("Odd", odd);
    expect(warnings()).toEqual([
      '[ouro-ui] toast: tone: "error" is not a tone; use "primary", "secondary", "destructive", "success", "warning". Fix: toast("…", { tone: "destructive" }).',
      '[ouro-ui] toast: tone: "loud" is not a tone; use "primary", "secondary", "destructive", "success", "warning". Fix: toast("…", { tone: "secondary" }).',
    ]);
  });

  it("warns for Sonner's options and shortcuts, with the Ouro UI call, and still shows the toast", async () => {
    await render(<Toaster />);
    fakeClock();
    const guessed = [
      { type: "success" },
      { variant: "error" },
      { variant: "odd" },
      { timeout: 8000 },
      { title: "Saved" },
    ] as unknown as ToastOptions[];
    for (const [index, options] of guessed.entries()) {
      await show(`Guess ${index}`, options);
      // Three show at once; make room for the next.
      await act(async () => toast.dismiss());
      await gone(`Guess ${index}`);
    }
    const shortcuts = toast as unknown as Record<"success" | "error" | "warning" | "info", (message: string, options?: ToastOptions) => string>;
    let saved = "";
    await act(async () => {
      saved = shortcuts.success("Saved");
      shortcuts.error("Not saved: you are offline");
      shortcuts.warning("Careful");
      shortcuts.info("Heads up", { description: "More" });
    });
    await until(() => toasts().length >= 3, true);
    expect(warnings()).toEqual([
      '[ouro-ui] toast: type is not an option. Fix: toast("…", { tone: "success" }).',
      '[ouro-ui] toast: variant is not an option. Fix: toast("…", { tone: "destructive" }).',
      '[ouro-ui] toast: variant is not an option. Fix: toast("…", { tone: "secondary" }).',
      '[ouro-ui] toast: timeout is not an option. Fix: toast("…", { duration: 8000 }).',
      '[ouro-ui] toast: title is not an option; the message is the first argument. Fix: toast("Saved").',
      '[ouro-ui] toast: toast.success is not a function. Fix: toast("Saved", { tone: "success" }).',
      '[ouro-ui] toast: toast.error is not a function. Fix: toast("Not saved: you are offline", { tone: "destructive" }).',
      '[ouro-ui] toast: toast.warning is not a function. Fix: toast("Careful", { tone: "warning" }).',
      '[ouro-ui] toast: toast.info is not a function. Fix: toast("Heads up", { tone: "primary" }).',
    ]);
    // The fourth waits for a slot.
    await act(async () => toast.dismiss(saved));
    await until(() => toastNamed("Heads up")?.getAttribute("data-tone"), "primary");
  });

  it("runs the action, then dismisses the toast", async () => {
    await render(<Toaster />);
    const onClick = vi.fn();
    const item = await show("Recipe deleted", { action: { label: "Undo", onClick }, duration: 0 });
    const undo = [...item.querySelectorAll("button")].find((button) => button.textContent === "Undo")!;
    expect(undo.getAttribute("type")).toBe("button");
    await userEvent.click(undo);
    expect(onClick).toHaveBeenCalledTimes(1);
    await gone("Recipe deleted");
  });

  it("closes from the dismiss button", async () => {
    await render(<Toaster />);
    const item = await show("Saved", { duration: 0 });
    await userEvent.click(item.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!);
    await gone("Saved");
  });

  it.each([
    ["the next toast", ["Saved", "Copied"], () => toastNamed("Copied")?.contains(document.activeElement)],
    // Not the page's last control (a footer link after the toasts in the page): where focus was before it entered the toasts.
    ["the control focus came from when it was the last", ["Saved"], () => document.activeElement?.textContent === "Before"],
  ])("hands focus to %s when its dismiss button closes it from the keyboard", async (_case, messages, focused) => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
        <a href="#footer">Footer</a>
      </>,
    );
    for (const message of messages) await show(message, { duration: 0 });
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Before")!.focus();
    (toastNamed("Saved")!.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!).focus();
    await userEvent.keyboard("{Enter}");
    await gone("Saved");
    await expect.poll(focused).toBe(true);
  });

  // Chromium only: a press focuses a button there, not in WebKit.
  it.skipIf(server.browser !== "chromium")("hands focus back to the control that showed the toasts when a press closes the last, after the toasts passed it along", async () => {
    // As the conformance check uses the WithAction story: Undo closes its toast and shows another,
    // which takes focus from it; that one's dismiss button then closes the last toast.
    const Show = () => (
      <button type="button" onClick={() => toast("Recipe deleted", { duration: 0, action: { label: "Undo", onClick: () => toast("Recipe restored", { duration: 0 }) } })}>
        Delete recipe
      </button>
    );
    await render(
      <>
        <Show />
        <Toaster />
        <a href="#footer">Footer</a>
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Delete recipe" }));
    await expect.poll(() => toastNamed("Recipe deleted")).not.toBeUndefined();
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await gone("Recipe deleted");
    await expect.poll(() => toastNamed("Recipe restored")?.contains(document.activeElement)).toBe(true);
    await userEvent.click(toastNamed("Recipe restored")!.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!);
    await gone("Recipe restored");
    await expect.poll(() => document.activeElement?.textContent).toBe("Delete recipe");
  });

  it("leaves focus on the page when the last toast goes and focus came from nowhere, rather than moving it to the page's last control", async () => {
    await render(
      <>
        <Toaster />
        <a href="#footer">Footer</a>
      </>,
    );
    await show("Saved", { duration: 0 });
    (document.activeElement as HTMLElement | null)?.blur();
    (toastNamed("Saved")!.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!).focus();
    await userEvent.keyboard("{Enter}");
    await gone("Saved");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
  });

  it("closes one toast with toast.dismiss(id), and all with toast.dismiss()", async () => {
    await render(<Toaster />);
    let first = "";
    await act(async () => {
      first = toast("First", { duration: 0 });
      toast("Second", { duration: 0 });
      toast("Third", { duration: 0 });
    });
    await settled(() => toasts().length).toBe(3);
    await act(async () => toast.dismiss(first));
    await gone("First");
    expect(showing("Second") && showing("Third")).toBe(true);
    await act(async () => toast.dismiss());
    await settled(() => toasts().length).toBe(0);
  });

  it("replaces a showing toast that has the same id", async () => {
    await render(<Toaster />);
    await show("Uploading", { id: "upload", duration: 0 });
    await act(async () => {
      toast("Uploaded", { id: "upload", tone: "success", duration: 0 });
    });
    await expect.poll(() => showing("Uploaded")).toBe(true);
    expect(toasts()).toHaveLength(1);
  });

  it("grows and shrinks a showing toast to fit new words", async () => {
    await render(<Toaster />);
    const item = await show("Uploading", { id: "upload", duration: 0 });
    const height = () => parseFloat(item.style.getPropertyValue("--toast-height"));
    const short = height();
    expect(short).toBeGreaterThan(0);
    const long = "Every photo in the album, its captions and the order they were taken in. ".repeat(4);
    await act(async () => {
      toast("Uploading", { id: "upload", description: long, duration: 0 });
    });
    await expect.poll(height).toBeGreaterThan(short + 40);
    await act(async () => {
      toast("Uploading", { id: "upload", duration: 0 });
    });
    await expect.poll(height).toBe(short);
  });

  it("keeps a toast that has an action until it is dismissed, unless duration is given", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("Recipe deleted", { action: { label: "Undo", onClick: () => {} } });
      toast("Brief undo", { duration: 100, action: { label: "Undo", onClick: () => {} } });
      toast("Plain");
    });
    await until(() => [showing("Brief undo"), showing("Plain")], [true, true]);
    await advance(99);
    expect(showing("Brief undo")).toBe(true);
    await advance(1);
    await gone("Brief undo");
    // A toast with no action goes after the default 5s; the one with an action stays.
    await advance(4899);
    expect(showing("Plain")).toBe(true);
    await advance(1);
    await gone("Plain");
    await advance(60_000);
    expect(showing("Recipe deleted")).toBe(true);
  });

  it("confirms an update with a toast whose What's new action opens the release", async () => {
    await render(<Toaster />);
    fakeClock();
    const open = vi.fn();
    await act(async () => void announceUpdated({ appName: "Tandem", version: "1.4", onOpenRelease: open }));
    await until(() => showing("Tandem updated to 1.4"), true);
    const action = toastNamed("Tandem updated to 1.4")!.querySelector<HTMLButtonElement>('[data-ouro-part="action"]')!;
    expect(action.textContent).toBe("What's new");
    await act(async () => action.click());
    expect(open).toHaveBeenCalledOnce();
  });

  it("confirms an update with a toast that has no action and goes by itself after 5 seconds", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => void announceUpdated({ appName: "Tandem", version: "1.5" }));
    await advance(150);
    expect(showing("Tandem updated to 1.5")).toBe(true);
    expect(toastNamed("Tandem updated to 1.5")!.querySelector('[data-ouro-part="action"]')).toBeNull();
    await advance(4849);
    expect(showing("Tandem updated to 1.5")).toBe(true);
    await advance(1);
    expect(toastNamed("Tandem updated to 1.5")!.hasAttribute("data-ending-style")).toBe(true);
  });

  it("warns for a negative or NaN duration and uses the default", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("Negative", { duration: -1 });
      toast("Not a number", { duration: Number.NaN });
    });
    expect(warnings()).toEqual([
      '[ouro-ui] toast: duration: -1 is not a duration; use milliseconds, or 0 to keep the toast. Fix: toast("…", { duration: 5000 }).',
      '[ouro-ui] toast: duration: NaN is not a duration; use milliseconds, or 0 to keep the toast. Fix: toast("…", { duration: 5000 }).',
    ]);
    await until(() => [showing("Negative"), showing("Not a number")], [true, true]);
    await advance(4999);
    expect([showing("Negative"), showing("Not a number")]).toEqual([true, true]);
    await advance(1);
    await gone("Negative");
    await gone("Not a number");
  });

  it("dismisses itself after duration; 0 and Infinity keep it", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("Kept", { duration: 0 });
      toast("Kept forever", { duration: Infinity });
      toast("Brief", { duration: 100 });
    });
    await until(() => [showing("Kept"), showing("Kept forever"), showing("Brief")], [true, true, true]);
    await advance(99);
    expect(showing("Brief")).toBe(true);
    await advance(1);
    await gone("Brief");
    await advance(60_000);
    expect(showing("Kept") && showing("Kept forever")).toBe(true);
  });

  it("queues: up to three show, and later ones wait, out of the page, until a slot frees", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (const n of [1, 2, 3, 4, 5]) ids.push(toast(`Toast ${n}`, { duration: 0 }));
    });
    await settled(() => titles()).toEqual(["Toast 3", "Toast 2", "Toast 1"]);
    expect(toasts().some((item) => item.inert || item.hasAttribute("data-limited"))).toBe(false);
    await act(async () => toast.dismiss(ids[1]));
    await settled(() => titles()).toEqual(["Toast 4", "Toast 3", "Toast 1"]);
    await act(async () => toast.dismiss(ids[0]));
    await settled(() => titles()).toEqual(["Toast 5", "Toast 4", "Toast 3"]);
  });

  it("starts a waiting toast's countdown only when it shows, so it shows for its full duration and is announced once", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (const n of [1, 2, 3]) ids.push(toast(`Kept ${n}`, { duration: 0 }));
    });
    const announced = watchAnnouncements();
    fakeClock();
    await act(async () => {
      toast("Timed", { duration: 1500 });
    });
    // Longer than its duration: it is still waiting, unseen and unspoken, not expired.
    await advance(2000);
    expect(toastNamed("Timed")).toBeUndefined();
    expect(announced.count("Timed")).toBe(0);
    await act(async () => toast.dismiss(ids[0]));
    await until(() => showing("Timed"), true);
    await advance(1499);
    expect(showing("Timed")).toBe(true);
    await advance(1);
    await gone("Timed");
    expect(announced.count("Timed")).toBe(1);
    announced.stop();
  });

  it("shows a timed toast for its full duration when three newer ones arrive, then shows the next", async () => {
    await render(<Toaster />);
    fakeClock();
    await show("Timed first", { duration: 1500 });
    await act(async () => {
      for (const n of [2, 3, 4]) toast(`Toast ${n}`, { duration: 0 });
    });
    await until(titles, ["Toast 3", "Toast 2", "Timed first"]);
    await advance(1499);
    expect(showing("Timed first")).toBe(true);
    await advance(1);
    await gone("Timed first");
    await until(titles, ["Toast 4", "Toast 3", "Toast 2"]);
  });

  it("dismisses a waiting toast by id, so it never shows", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    let waiting = "";
    await act(async () => {
      for (const n of [1, 2, 3]) ids.push(toast(`Kept ${n}`, { duration: 0 }));
      waiting = toast("Never shown", { duration: 0 });
      toast("Shown later", { duration: 0 });
    });
    await act(async () => toast.dismiss(waiting));
    await act(async () => toast.dismiss(ids[0]));
    await settled(() => titles()).toEqual(["Shown later", "Kept 3", "Kept 2"]);
    await act(async () => toast.dismiss(ids[1]));
    await settled(() => titles()).toEqual(["Shown later", "Kept 3"]);
    expect(toastNamed("Never shown")).toBeUndefined();
  });

  it("moves a destructive toast ahead of other waiting toasts, without pushing out a shown one", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (const n of [1, 2, 3]) ids.push(toast(`Undo ${n}`, { action: { label: "Undo", onClick: () => {} } }));
      toast("Synced", { tone: "primary", duration: 0 });
      toast("Not saved: you're offline", { tone: "destructive", duration: 0 });
      toast("Upload stopped: the disk is full", { tone: "destructive", duration: 0 });
    });
    await settled(() => titles()).toEqual(["Undo 3", "Undo 2", "Undo 1"]);
    await act(async () => toast.dismiss(ids[0]));
    await settled(() => titles()).toEqual(["Not saved: you're offline", "Undo 3", "Undo 2"]);
    await act(async () => toast.dismiss(ids[1]));
    await settled(() => titles()).toEqual(["Upload stopped: the disk is full", "Not saved: you're offline", "Undo 3"]);
    await act(async () => toast.dismiss(ids[2]));
    await settled(() => titles()).toEqual(["Synced", "Upload stopped: the disk is full", "Not saved: you're offline"]);
  });

  /** Shows three kept toasts, runs `queue` while they show, then frees all three slots and returns what showed next. */
  async function waitingOrder(queue: () => void): Promise<Array<string | null>> {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (const n of [1, 2, 3]) ids.push(toast(`Kept ${n}`, { duration: 0 }));
      queue();
    });
    await settled(() => titles()).toEqual(["Kept 3", "Kept 2", "Kept 1"]);
    await act(async () => {
      for (const id of ids) toast.dismiss(id);
    });
    await settled(() => titles().filter((title) => !title!.startsWith("Kept"))).toHaveLength(3);
    return titles().reverse();
  }

  it("moves a waiting toast replaced to a tone that is no longer destructive to the end of the destructive ones", async () => {
    const shown = await waitingOrder(() => {
      toast("D1", { id: "d1", tone: "destructive", duration: 0 });
      toast("D2", { tone: "destructive", duration: 0 });
      toast("N", { duration: 0 });
      toast("D1 resolved", { id: "d1", tone: "success", duration: 0 });
      toast("D3", { tone: "destructive", duration: 0 });
    });
    // Oldest first: D2 and D3 lead, then the replaced toast, then the others.
    expect(shown).toEqual(["D2", "D3", "D1 resolved"]);
  });

  it("moves a waiting toast replaced to a destructive tone ahead of the others", async () => {
    const shown = await waitingOrder(() => {
      toast("N0", { duration: 0 });
      toast("N1", { id: "n1", duration: 0 });
      toast("N2", { duration: 0 });
      toast("N1 failed", { id: "n1", tone: "destructive", duration: 0 });
    });
    expect(shown).toEqual(["N1 failed", "N0", "N2"]);
  });

  it("warns once when more than ten toasts are waiting, and keeps them all", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (let n = 1; n <= 16; n++) ids.push(toast(`Toast ${n}`, { duration: 0 }));
    });
    expect(warnings()).toEqual([
      '[ouro-ui] Toaster: more than 10 toasts are waiting to show. Fix: send fewer toasts, or update one in place with toast("…", { id }).',
    ]);
    // No cap: the last one still shows once the others are dismissed.
    await act(async () => {
      for (const id of ids.slice(0, 13)) toast.dismiss(id);
    });
    await settled(() => titles()).toEqual(["Toast 16", "Toast 15", "Toast 14"]);
  });

  it("replaces a waiting toast that has the same id, in its place in the queue", async () => {
    await render(<Toaster />);
    const ids: string[] = [];
    await act(async () => {
      for (const n of [1, 2, 3]) ids.push(toast(`Kept ${n}`, { duration: 0 }));
      toast("Uploading", { id: "upload", duration: 0 });
      toast("Next", { duration: 0 });
      toast("Uploaded", { id: "upload", duration: 0 });
    });
    await act(async () => toast.dismiss(ids[0]));
    await settled(() => titles()).toEqual(["Uploaded", "Kept 3", "Kept 2"]);
  });

  it("puts the newest toast first in the page, where F6 then Tab reaches it, then each older one", async () => {
    await render(<Toaster />);
    await act(async () => {
      toast("First", { duration: 0 });
      toast("Second", { duration: 0 });
    });
    await act(async () => {
      toast("Third", { duration: 0 });
    });
    await settled(() => toasts().length).toBe(3);
    expect(titles()).toEqual(["Third", "Second", "First"]);
    // The newest is in front.
    expect(Number(getComputedStyle(toastNamed("Third")!).zIndex)).toBeGreaterThan(Number(getComputedStyle(toastNamed("First")!).zIndex));
  });

  it("keeps every toast, its action and its dismiss button reachable by a screen reader while the stack rests collapsed", async () => {
    await render(<Toaster />);
    await show("Recipe saved", { tone: "success", duration: Infinity });
    await show("Not synced: the server didn't answer", { tone: "destructive", action: { label: "Retry", onClick: () => {} } });
    // At rest: nothing has focus in the toasts and no pointer is over them, so the stack is collapsed.
    expect(viewport()!.hasAttribute("data-expanded")).toBe(false);
    // A touch screen reader (VoiceOver on iPhone) moves only through what is exposed, and a
    // collapsed stack cannot be focused or hovered first: every toast and button must be exposed now.
    const hidden = (element: Element) => element.closest('[aria-hidden="true"], [inert]') !== null;
    for (const item of toasts()) expect(hidden(item), item.textContent ?? "").toBe(false);
    const buttons = [...viewport()!.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["Retry", "Dismiss", "Dismiss"]);
    for (const button of buttons) expect(hidden(button), button.outerHTML).toBe(false);
    // The destructive toast is still told apart: an alertdialog, named by its message.
    expect(toastNamed("Not synced: the server didn't answer")!.getAttribute("role")).toBe("alertdialog");
    expect(toastNamed("Recipe saved")!.getAttribute("role")).toBe("dialog");
    expect(toasts().map((item) => item.getAttribute("data-ouro-part"))).toEqual(["alert", "toast"]);
  });

  it("fans the stack out and waits while focus is in a toast though no key moved it there, as a screen reader moves it, and folds it when focus leaves", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    // A pointer press puts focus on the page without a focus ring, so later moves by script show none either.
    await userEvent.click(page.getByRole("button", { name: "Before" }));
    await moveMouseAway();
    await show("Older", { duration: Infinity });
    fakeClock();
    await act(async () => {
      toast("Newer", { duration: 3000 });
    });
    await until(() => showing("Newer"), true);
    const behind = toastNamed("Older")!.querySelector<HTMLButtonElement>('[data-ouro-part="close"]')!;
    await act(async () => behind.focus());
    expect(behind.matches(":focus-visible")).toBe(false);
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    // The toast it reached shows in full, where its focus outline can be seen, and the newer one waits.
    await advance(6000);
    expect(showing("Newer")).toBe(true);
    await act(async () => page.getByRole("button", { name: "Before" }).element().focus());
    await until(() => viewport()!.hasAttribute("data-expanded"), false);
    // Its countdown goes on with the time it had left.
    await advance(3000);
    await gone("Newer");
  });

  it("keeps the stack fanned out while focus moves from toast to toast, and while the pointer is over it after focus leaves", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Before" }));
    await moveMouseAway();
    await show("Older", { duration: Infinity });
    await show("Newer", { duration: Infinity });
    const dismiss = (message: string) => toastNamed(message)!.querySelector<HTMLButtonElement>('[data-ouro-part="close"]')!;
    await act(async () => dismiss("Older").focus());
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    const folds: string[] = [];
    const watch = new MutationObserver(() => {
      if (!viewport()!.hasAttribute("data-expanded")) folds.push("folded");
    });
    watch.observe(viewport()!, { attributes: true, attributeFilter: ["data-expanded"] });
    await act(async () => dismiss("Newer").focus());
    await elapse(200);
    // A key moves focus outside React's batch, so a fold between the two toasts would reach the page.
    await pressTab();
    expect(toastNamed("Older")!.contains(document.activeElement)).toBe(true);
    await elapse(200);
    watch.disconnect();
    expect(folds).toEqual([]);
    await userEvent.hover(toastNamed("Newer")!);
    await act(async () => page.getByRole("button", { name: "Before" }).element().focus());
    await elapse(200);
    expect(viewport()!.hasAttribute("data-expanded")).toBe(true);
    await moveMouseAway();
    await until(() => viewport()!.hasAttribute("data-expanded"), false);
  });

  it("gives its live regions text only once they have been on the page a moment, as Safari needs", async () => {
    // Before the fake clock, so the check for a missing Toaster runs on the real one and is done.
    toast("Early", { duration: 0 });
    fakeClock();
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<Toaster />));
    await until(() => showing("Early"), true);
    const polite = () => document.querySelector('[data-ouro-toast-announcer] [aria-live="polite"]');
    expect(polite()).not.toBeNull();
    expect(polite()!.textContent).toBe("");
    await advance(99);
    expect(polite()!.textContent).toBe("");
    await advance(1);
    expect(polite()!.textContent).toBe("Early");
  });

  it("says nothing for a toast with no words, and only the description of one with no message", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("", { duration: Infinity });
      toast("", { duration: Infinity, description: "Only the description" });
    });
    await until(() => toasts().length, 2);
    await advance(100);
    const polite = viewport()!.querySelector('[data-ouro-toast-announcer] [aria-live="polite"]')!;
    expect(polite.textContent).toBe("Only the description");
    expect(polite.children).toHaveLength(1);
  });

  it("says a description's words without copying its link, and lets the words go a few seconds after they are said", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("Recipe saved", { duration: Infinity, description: <a href="#cookbook">Open your cookbook</a> });
    });
    await until(() => showing("Recipe saved"), true);
    const polite = () => viewport()!.querySelector('[data-ouro-toast-announcer] [aria-live="polite"]')!;
    expect(polite().textContent).toBe("Recipe savedOpen your cookbook");
    expect(viewport()!.querySelectorAll("a")).toHaveLength(1);
    expect(polite().querySelector("a, button, [tabindex]")).toBeNull();
    const announced = watchAnnouncements();
    await advance(6900);
    expect(polite().textContent).toBe("Recipe savedOpen your cookbook");
    // Gone from the region, so a screen reader moving through the landmark meets the toast once.
    await advance(200);
    expect(polite().textContent).toBe("");
    expect(showing("Recipe saved")).toBe(true);
    announced.stop();
    expect(announced.changes).toEqual([]);
  });

  it("tells nothing outside the toasts that a pointer came or went when focus fans the stack out and folds it", async () => {
    const outside = { enter: 0, leave: 0, page: [] as string[] };
    // What the page hears: the event, and whether it went from one node of the toasts to another.
    const count = (event: Event) => {
      const { target, relatedTarget } = event as MouseEvent;
      const toasts = viewport()!.parentElement!;
      outside.page.push(`${event.type} ${toasts.contains(target as Node) && toasts.contains(relatedTarget as Node) ? "within the toasts" : "outside"}`);
    };
    for (const type of ["mouseover", "mouseout", "mousemove"]) document.addEventListener(type, count);
    try {
      await render(
        <div onMouseEnter={() => outside.enter++} onMouseLeave={() => outside.leave++}>
          <button type="button">Before</button>
          <Toaster />
        </div>,
      );
      await userEvent.click(page.getByRole("button", { name: "Before" }));
      await moveMouseAway();
      await show("Older", { duration: Infinity });
      await show("Newer", { duration: Infinity });
      // Rest the pointer on Before with a real move, so the page has heard where it is before counting: a pointer the
      // layout moved under, as the corner's removal leaves it, is reported only a frame or a timer later.
      await userEvent.hover(page.getByRole("button", { name: "Before" }));
      Object.assign(outside, { enter: 0, leave: 0, page: [] });
      await act(async () => toastNamed("Older")!.querySelector<HTMLElement>('[data-ouro-part="close"]')!.focus());
      await until(() => viewport()!.hasAttribute("data-expanded"), true);
      await act(async () => page.getByRole("button", { name: "Before" }).element().focus());
      await until(() => viewport()!.hasAttribute("data-expanded"), false);
      expect(outside).toEqual({ enter: 0, leave: 0, page: [] });
    } finally {
      for (const type of ["mouseover", "mouseout", "mousemove"]) document.removeEventListener(type, count);
    }
  });

  it("keeps the stack fanned out and waiting while focus is in a toast and a pointer passes over and away", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Before" }));
    await moveMouseAway();
    await show("Older", { duration: Infinity });
    fakeClock();
    await act(async () => {
      toast("Newer", { duration: 3000 });
    });
    await until(() => showing("Newer"), true);
    await act(async () => toastNamed("Older")!.querySelector<HTMLElement>('[data-ouro-part="close"]')!.focus());
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    await userEvent.hover(toastNamed("Newer")!);
    await moveMouseAway();
    await elapse(200);
    expect(viewport()!.hasAttribute("data-expanded")).toBe(true);
    await advance(6000);
    expect(showing("Newer")).toBe(true);
    await act(async () => page.getByRole("button", { name: "Before" }).element().focus());
    await until(() => viewport()!.hasAttribute("data-expanded"), false);
    await advance(3000);
    await gone("Newer");
  });

  it("is announced once, its message and description only: politely, and a destructive toast assertively (Review Focus 5)", async () => {
    await render(<Toaster />);
    const announced = watchAnnouncements();
    fakeClock();
    await act(async () => {
      toast("Recipe saved", { tone: "success", description: "In your cookbook." });
    });
    await act(async () => {
      toast("Photo added", { tone: "primary" });
    });
    await act(async () => {
      toast("Not synced: the server didn't answer", { tone: "destructive", description: "Check your connection.", action: { label: "Retry", onClick: () => {} } });
    });
    await until(() => toasts().length, 3);
    // Let height measurement and the enter transition run, which must not repeat the text.
    await elapse(400);
    await advance(1000);
    announced.stop();
    expect(announced.count("Recipe saved")).toBe(1);
    expect(announced.count("In your cookbook.")).toBe(1);
    expect(announced.count("Photo added")).toBe(1);
    expect(announced.count("Not synced: the server didn't answer")).toBe(1);
    expect(announced.count("Check your connection.")).toBe(1);
    // The toasts' buttons are reachable, but nobody hears them read out as a toast arrives.
    expect(announced.count("Dismiss")).toBe(0);
    expect(announced.count("Retry")).toBe(0);
    const politely = announced.matching("Recipe saved")[0]!.region;
    const assertively = announced.matching("Not synced: the server didn't answer")[0]!.region;
    expect(politely.getAttribute("aria-live")).toBe("polite");
    expect(announced.matching("Photo added")[0]!.region).toBe(politely);
    expect(assertively.getAttribute("aria-live")).toBe("assertive");
    expect(assertively.getAttribute("role")).toBe("alert");
    // Both speak from inside the Notifications landmark, which is not itself a live region.
    expect(viewport()!.contains(politely) && viewport()!.contains(assertively)).toBe(true);
    expect(viewport()!.getAttribute("aria-live")).toBe("off");
    expect(document.querySelector("[data-ouro-announcer]")?.textContent ?? "").toBe("");
    // Polite toasts are spoken in the order they were added.
    const texts = announced.changes.map((change) => change.text);
    expect(texts.findIndex((text) => text.includes("Recipe saved"))).toBeLessThan(texts.findIndex((text) => text.includes("Photo added")));
  });

  it("says a toast's words once while other toasts come and go", async () => {
    await render(<Toaster />);
    await show("Recipe saved", { id: "saved", duration: 0 });
    await show("Photo uploaded", { id: "photo", duration: 0 });
    await until(() => viewport()!.querySelector('[data-ouro-toast-announcer] [aria-live="polite"]')!.children.length, 2);
    const announced = watchAnnouncements();
    await show("Step added", { id: "step", duration: 0 });
    await act(async () => toast.dismiss("saved"));
    await gone("Recipe saved");
    announced.stop();
    expect(announced.changes.map((change) => change.text)).toEqual(["Step added"]);
  });

  it("lets each toast's words go seven seconds after they were said, the earliest first", async () => {
    await render(<Toaster />);
    fakeClock();
    await act(async () => {
      toast("Recipe saved", { duration: Infinity });
    });
    await until(() => showing("Recipe saved"), true);
    await advance(3000);
    await act(async () => {
      toast("Photo uploaded", { duration: Infinity });
    });
    await until(() => showing("Photo uploaded"), true);
    const polite = () => viewport()!.querySelector('[data-ouro-toast-announcer] [aria-live="polite"]')!.textContent;
    expect(polite()).toBe("Photo uploadedRecipe saved");
    await advance(4000);
    expect(polite()).toBe("Photo uploaded");
    await advance(2900);
    expect(polite()).toBe("Photo uploaded");
    await advance(100);
    expect(polite()).toBe("");
  });

  it("announces a toast again when it is replaced with new text, and not when it leaves", async () => {
    await render(<Toaster />);
    await show("Uploading", { id: "upload", duration: 0 });
    // Spoken already: the watch starts after.
    await until(() => viewport()!.textContent!.includes("UploadingUploading"), true);
    const announced = watchAnnouncements();
    await act(async () => {
      toast("Uploaded", { id: "upload", tone: "success", duration: 0 });
    });
    await until(() => showing("Uploaded"), true);
    await act(async () => toast.dismiss("upload"));
    await gone("Uploaded");
    announced.stop();
    expect(announced.changes.map((change) => change.text)).toEqual(["Uploaded"]);
  });

  it("waits for the Toaster when called before it mounts", async () => {
    fakeClock();
    let early = "";
    await act(async () => {
      early = toast("Early", { duration: 0 });
      const gone = toast("Early and gone", { duration: 0 });
      toast.dismiss(gone);
    });
    toast("Early and replaced", { id: "dup", duration: 0 });
    toast("Early, replacing", { id: "dup", duration: 0 });
    expect(early).toMatch(/^ouro-toast-/);
    await render(<Toaster />);
    await until(() => showing("Early"), true);
    expect(showing("Early, replacing")).toBe(true);
    expect(toastNamed("Early and replaced")).toBeUndefined();
    expect(toastNamed("Early and gone")).toBeUndefined();
    await act(async () => toast.dismiss("ouro-toast-unknown"));
    // The check for a missing Toaster runs later, and finds this one.
    await advance(1200);
    expect(warnings()).toEqual([]);
  });

  it("drops waiting toasts with toast.dismiss() and keeps only the newest twenty", async () => {
    for (let n = 1; n <= 22; n++) toast(`Waiting ${n}`, { duration: 0 });
    await render(<Toaster />);
    // The oldest two were dropped; the next three show, and the other fifteen wait their turn.
    await settled(() => titles()).toEqual(["Waiting 5", "Waiting 4", "Waiting 3"]);
    await act(async () => toast.dismiss());
    await settled(() => toasts().length).toBe(0);
    roots.splice(0).forEach((root) => root.unmount());
    toast("Dropped", { duration: 0 });
    toast.dismiss();
    await render(<Toaster />);
    await act(async () => {});
    expect(toastNamed("Dropped")).toBeUndefined();
  });

  it("tells the window when a toast waits for a Toaster, so an app can load one, and stops saying so once none waits", async () => {
    const heard = vi.fn();
    window.addEventListener(TOAST_PENDING_EVENT, heard);
    onTestFinished(() => window.removeEventListener(TOAST_PENDING_EVENT, heard));
    const flag = () => (window as unknown as { __ouroToastPending?: boolean }).__ouroToastPending;
    expect(flag()).toBeUndefined();
    toast("Waiting", { duration: 0 });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(flag()).toBe(true);
    toast.dismiss();
    expect(flag()).toBeUndefined();
    toast("Waiting again", { duration: 0 });
    expect(flag()).toBe(true);
    await render(<Toaster />);
    expect(flag()).toBeUndefined();
    toast.dismiss();
    await act(async () => {});
    toast("Shown", { duration: 0 });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("keeps saying a toast waits while others still wait, and names its event ouro:toast-pending", async () => {
    const heard = vi.fn();
    window.addEventListener("ouro:toast-pending", heard);
    onTestFinished(() => window.removeEventListener("ouro:toast-pending", heard));
    const flag = () => (window as unknown as { __ouroToastPending?: boolean }).__ouroToastPending;
    toast("First", { id: "first", duration: 0 });
    toast("Second", { id: "second", duration: 0 });
    expect(heard).toHaveBeenCalledTimes(2);
    toast.dismiss("first");
    expect(flag()).toBe(true);
    toast.dismiss("second");
    expect(flag()).toBeUndefined();
  });

  it("warns when no Toaster mounts", async () => {
    // real clock: with no Toaster, no toast shows or counts down; the check for one runs a little later.
    for (const message of ["Nobody sees this", "Nor this"]) toast(message);
    await expect
      .poll(() => warnings())
      .toEqual(['[ouro-ui] toast: no <Toaster /> is mounted, so "Nobody sees this" is not shown. Fix: render <Toaster /> once, at the root of your app.']);
    toast.dismiss();
  });
});

describe("keyboard", () => {
  it("reaches and runs the oldest toast's action with F6, then Tab", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    const undo = vi.fn();
    for (const name of ["A", "B", "C"]) {
      await show(name, { action: { label: `Undo ${name}`, onClick: name === "A" ? undo : () => {} } });
    }
    await userEvent.click(page.getByRole("button", { name: "Before" }));
    await userEvent.keyboard("{F6}");
    await expect.poll(() => viewport()!.contains(document.activeElement)).toBe(true);
    const reached: string[] = [];
    for (let presses = 0; presses < 12 && document.activeElement?.textContent !== "Undo A"; presses++) {
      await pressTab();
      reached.push(document.activeElement?.textContent ?? "");
    }
    expect(document.activeElement?.textContent).toBe("Undo A");
    expect(reached.filter((text) => text.startsWith("Undo "))).toEqual(["Undo C", "Undo B", "Undo A"]);
    await userEvent.keyboard("{Enter}");
    expect(undo).toHaveBeenCalledTimes(1);
    await gone("A");
  });

  it.each([
    ["past the last one", false],
    ["before the first one", true],
  ])("folds the stack and goes on counting when Tab leaves the toasts %s after F6", async (_end, shift) => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    const before = page.getByRole("button", { name: "Before" });
    await userEvent.click(before);
    await moveMouseAway();
    await show("Older", { duration: Infinity });
    fakeClock();
    await act(async () => {
      toast("Newer", { duration: 3000 });
    });
    await until(() => showing("Newer"), true);
    await userEvent.keyboard("{F6}");
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    await pressTab();
    expect(toastNamed("Newer")!.contains(document.activeElement)).toBe(true);
    for (let presses = 0; presses < 12 && viewport()!.contains(document.activeElement); presses++) await pressTab({ shift });
    expect(document.activeElement).toBe(before.element());
    await until(() => viewport()!.hasAttribute("data-expanded"), false);
    await advance(3000);
    await gone("Newer");
  });
});

describe("pausing", () => {
  /**
   * Shows a 3s toast on a fake Date/setTimeout clock and waits on real frames until it has slid
   * in. A real countdown can run out during a busy WebKit's host round trip for the hover or key
   * that pauses it, and expect.poll would advance the fake clock on each retry.
   */
  async function showOnFakeClock(message: string) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    await act(async () => {
      toast(message, { duration: 3000 });
    });
    const item = toastNamed(message)!;
    while (item.getAnimations().length > 0) await new Promise((resolve) => requestAnimationFrame(resolve));
    return item;
  }

  it("folds and goes on counting for a pointer that passes, after a toast left the page with focus in it", async () => {
    await render(<Toaster />);
    await show("First", { duration: Infinity });
    await act(async () => {
      const dismiss = toastNamed("First")!.querySelector<HTMLButtonElement>('[data-ouro-part="close"]')!;
      dismiss.focus();
      dismiss.click();
    });
    await gone("First");
    await moveMouseAway();
    try {
      const item = await showOnFakeClock("Next");
      await userEvent.hover(item);
      await until(() => viewport()!.hasAttribute("data-expanded"), true);
      await moveMouseAway();
      await until(() => viewport()!.hasAttribute("data-expanded"), false);
      await advance(3000);
      await gone("Next");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses while the pointer is over the toasts, and resumes after", async () => {
    await render(
      <>
        <button type="button">Elsewhere</button>
        <Toaster />
      </>,
    );
    try {
      const item = await showOnFakeClock("Paused");
      await userEvent.hover(item);
      await expect.poll(() => viewport()!.hasAttribute("data-expanded")).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(showing("Paused")).toBe(true);
      await userEvent.hover(page.getByRole("button", { name: "Elsewhere" }));
      // It resumes with the whole 3s it had left when the pointer came.
      await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
      expect(showing("Paused")).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(showing("Paused")).toBe(false);
      await gone("Paused");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses while a toast has keyboard focus; F6 moves focus to the toasts", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Toaster />
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Before" }));
    try {
      await showOnFakeClock("Focused");
      await userEvent.keyboard("{F6}");
      await expect.poll(() => viewport()!.contains(document.activeElement)).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(showing("Focused")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("swiping", () => {
  beforeEach(() => void (holdAfterRender = true));
  /**
   * A pointer on the toast's message whose events carry the times the test gives them, so
   * a release velocity is exact on any machine and in every browser. `send(type, dx, at)`
   * dispatches one event `dx` px from where the pointer came down, `at` ms after it did.
   */
  function pointerOn(item: HTMLElement, target: Element = item.querySelector("[data-ouro-toast-title]")!) {
    const rect = item.getBoundingClientRect();
    const x = rect.left + 60;
    const y = rect.top + rect.height / 2;
    const start = performance.now();
    return (type: string, dx: number, at: number, init: PointerEventInit = {}) => {
      const event = new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, pointerId: 41, pointerType: "touch", clientX: x + dx, clientY: y, ...init });
      Object.defineProperty(event, "timeStamp", { value: start + at });
      target.dispatchEvent(event);
    };
  }
  /**
   * A mouse on the toast's message, as `pointerOn`, along both axes: `send(type, dx, dy, at)`. Its moves reach the page at
   * once and carry their own times, so a test of many drags runs in the same time on a busy machine; real drags
   * wait on the browser for every move, and on a loaded runner one 200ms drag has taken over 8 s.
   */
  function mouseOn(item: HTMLElement) {
    const rect = item.getBoundingClientRect();
    const y = rect.top + rect.height / 2;
    const send = pointerOn(item);
    // The button is down from the press to the release, as a real drag's moves say.
    return (type: string, dx: number, dy: number, at: number) => send(type, dx, at, { pointerType: "mouse", clientY: y + dy, buttons: type === "pointerup" ? 0 : 1 });
  }
  /** A mouse drag of `steps` moves over `durationMs`, let go where it stops at once, unless `hold`: then the button stays down. */
  function mouseDrag(item: HTMLElement, dx: number, dy: number, { steps, durationMs, hold = false }: { steps: number; durationMs: number; hold?: boolean }) {
    const send = mouseOn(item);
    send("pointerdown", 0, 0, 0);
    for (let step = 1; step <= steps; step++) send("pointermove", (dx * step) / steps, (dy * step) / steps, (durationMs * step) / steps);
    // A mouse held still before it is let go has no velocity: the distance decides.
    const release = (at = durationMs) => send("pointerup", dx, dy, at);
    if (!hold) release();
    return release;
  }
  const offsetOf = (item: HTMLElement) => parseFloat(getComputedStyle(item).translate.replace("none", "0"));
  const atRest = (item: HTMLElement) => expect.poll(() => (held?.step(16), !item.hasAttribute("data-ouro-settling")) && item.style.translate === "").toBe(true);

  it("dismisses with a swipe down, right or left", async () => {
    await render(<Toaster />);
    for (const [message, dx, dy] of [
      ["Down", 0, 120],
      ["Right", 200, 0],
      ["Left", -200, 0],
    ] as const) {
      const item = await show(message, { duration: 0 });
      await act(async () => void mouseDrag(item, dx, dy, { steps: 12, durationMs: 200 }));
      await gone(message);
    }
  });

  it("springs back after a short swipe, and a swipe up does not dismiss", async () => {
    await render(<Toaster />);
    const item = await show("Stays", { duration: 0 });
    await act(async () => void mouseDrag(item, 0, -120, { steps: 12, durationMs: 200 }));
    await atRest(item);
    await act(async () => void mouseDrag(item, 0, 4, { steps: 12, durationMs: 200 }));
    await atRest(item);
    expect(showing("Stays")).toBe(true);
  });

  it("follows the mouse 1:1 once it has moved 10px, and springs back when let go short of 40px", async () => {
    await render(<Toaster />);
    const item = await show("Follows", { duration: 0 });
    let release: ReturnType<typeof mouseDrag> | undefined;
    try {
      await act(async () => void (release = mouseDrag(item, 30, 0, { steps: 6, durationMs: 200, hold: true })));
      expect(getComputedStyle(item).translate).toBe("30px");
    } finally {
      // A mouse held still 150ms has no velocity: the distance decides.
      await act(async () => release?.(350));
    }
    await expect.poll(() => (held?.step(16), !item.hasAttribute("data-ouro-settling") && item.style.translate === "")).toBe(true);
    expect(showing("Follows")).toBe(true);
  });

  it("holds a mouse drag back toward the screen's edge it cannot leave by, and follows it 1:1 the way it can, at either edge", async () => {
    const dragY = async (item: HTMLElement, dy: number, dx = 0) => {
      let release: (at?: number) => void = () => {};
      try {
        await act(async () => void (release = mouseDrag(item, dx, dy, { steps: 8, durationMs: 200, hold: true })));
        const [shiftX = "0", shiftY = "0"] = getComputedStyle(item).translate.replace("none", "0").split(" ");
        return dx ? parseFloat(shiftX) : parseFloat(shiftY);
      } finally {
        await act(async () => release(400));
        await expect.poll(() => (held?.step(16), !item.hasAttribute("data-ouro-settling") && item.style.translate === "")).toBe(true);
      }
    };
    const { unmount } = await render(<Toaster />);
    let item = await show("Bottom", { duration: 0 });
    const height = item.offsetHeight;
    // At the bottom: up is held back, down follows the mouse (short of the 40px that would dismiss).
    expect(await dragY(item, -60)).toBeCloseTo(rubberband(-60, height), 0);
    expect(await dragY(item, 30)).toBe(30);
    // Sideways follows 1:1 both ways: the band is only along the edge's axis.
    expect(await dragY(item, 0, -30)).toBe(-30);
    // Let go far up, where even the held-back offset is past the 40px a slow release needs: it comes back rather than leaving.
    expect(Math.abs(rubberband(-300, height))).toBeGreaterThan(40);
    await act(async () => void mouseDrag(item, 0, -300, { steps: 12, durationMs: 400 }));
    await atRest(item);
    expect(item.hasAttribute("data-ouro-swiped")).toBe(false);
    expect(showing("Bottom")).toBe(true);
    await act(async () => toast.dismiss());
    await gone("Bottom");
    await unmount();
    await render(<Toaster className="top-4 bottom-auto" />);
    item = await show("Top", { duration: 0 });
    // At the top: down is held back, up follows the mouse.
    expect(await dragY(item, 60)).toBeCloseTo(rubberband(60, height), 0);
    expect(await dragY(item, -30)).toBe(-30);
    // Let go 60px up, past the 40px a slow release needs: it leaves.
    await act(async () => void mouseDrag(item, 0, -60, { steps: 8, durationMs: 300 }));
    await gone("Top");
  });

  it("dismisses on a quick flick of 30px, short of the 40px a slow release needs", async () => {
    await render(<Toaster />);
    const item = await show("Flicked", { duration: 0 });
    await act(async () => void mouseDrag(item, 30, 0, { steps: 4, durationMs: 60 }));
    await gone("Flicked");
  });

  it("comes back when the pointer turns round and flicks it home, though it is far out", async () => {
    await render(<Toaster />);
    const item = await show("Changed my mind", { duration: 0 });
    const send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 12, 16);
    send("pointermove", 60, 32);
    send("pointermove", 120, 48);
    expect(getComputedStyle(item).translate).toBe("120px");
    // It rests, then goes back toward rest fast, and is let go while still 70px out.
    send("pointermove", 120, 400);
    send("pointermove", 100, 416);
    send("pointermove", 70, 432);
    send("pointerup", 70, 440);
    expect(item.hasAttribute("data-ouro-swiped")).toBe(false);
    await atRest(item);
    expect(showing("Changed my mind")).toBe(true);
  });

  it("comes back when it is let go far out but moving home slowly, and leaves when let go there at rest", async () => {
    await render(<Toaster />);
    const item = await show("Slowly home", { duration: 0 });
    let send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 12, 16);
    send("pointermove", 120, 48);
    // Home at 0.05 px/ms, half the speed of a flick, and let go 70px out, still moving.
    for (let step = 1; step <= 10; step++) send("pointermove", 120 - step * 5, 400 + step * 100);
    send("pointerup", 67.5, 1450);
    expect(item.hasAttribute("data-ouro-swiped")).toBe(false);
    await atRest(item);
    expect(showing("Slowly home")).toBe(true);
    // The same place with the pointer at rest: far enough, and not on its way back.
    send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 12, 16);
    send("pointermove", 70, 48);
    send("pointerup", 70, 400);
    expect(item.hasAttribute("data-ouro-swiped")).toBe(true);
    await gone("Slowly home");
  });

  it("starts its way back with the speed it was let go at", async () => {
    await render(<Toaster />);
    const item = await show("Carried", { duration: 0 });
    const frames = holdFrames();
    const send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 12, 16);
    send("pointermove", 22, 116);
    send("pointermove", 30, 216);
    // Let go 30px out, still moving out at 0.08 px/ms: under a flick, and short of 40px, so it will come back.
    send("pointerup", 30, 216);
    expect(item.hasAttribute("data-ouro-settling")).toBe(true);
    frames.step(16);
    // Exactly where a spring handed that speed is after 16ms: further out than one started from rest, by most of the 1.3px the speed alone covers.
    expect(offsetOf(item)).toBeCloseTo(springAt(30, 0, 0.08, 16).value, 1);
    expect(offsetOf(item) - springAt(30, 0, 0, 16).value).toBeGreaterThan(0.5);
    frames.release();
    await atRest(item);
  });

  it("leaves with the speed it was thrown at", async () => {
    await render(<Toaster />);
    const item = await show("Thrown", { duration: 0 });
    // A long fade, so the toast is still on the page to be measured.
    item.style.transitionDuration = "20s";
    const frames = holdFrames();
    const send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 15, 15);
    send("pointermove", 30, 30);
    // 1 px/ms at 30px out: a flick.
    await act(async () => send("pointerup", 30, 30));
    expect(item.hasAttribute("data-ouro-swiped")).toBe(true);
    const target = 30 + item.offsetWidth * 1.5;
    frames.step(16);
    expect(offsetOf(item)).toBeCloseTo(springAt(30, target, 1, 16).value, 1);
    // Further than the same exit started from rest, by most of the 16px the throw alone covers.
    expect(offsetOf(item) - springAt(30, target, 0, 16).value).toBeGreaterThan(10);
    frames.release();
    await expect.poll(() => item.hasAttribute("data-ending-style") && item.getAnimations().length > 0).toBe(true);
    for (const animation of item.getAnimations()) animation.finish();
    await gone("Thrown");
  });

  it("fades a swiped toast on the way it was thrown, and a closed one where it is, shrinking a little", async () => {
    await render(<Toaster />);
    /** The toast's own `transform` once its exit has run. */
    const endsAt = (item: HTMLElement) => {
      for (const animation of item.getAnimations()) animation.finish();
      return new DOMMatrix(getComputedStyle(item).transform);
    };
    const slidesTo = (item: HTMLElement) => endsAt(item).m42;
    const swiped = await show("Swiped", { duration: 0 });
    swiped.style.transitionDuration = "20s";
    const send = pointerOn(swiped);
    send("pointerdown", 0, 0);
    send("pointermove", 15, 15);
    send("pointermove", 30, 30);
    await act(async () => send("pointerup", 30, 30));
    await expect.poll(() => swiped.hasAttribute("data-ending-style")).toBe(true);
    // The swipe carries it off sideways; the stack's transform takes it nowhere.
    expect(slidesTo(swiped)).toBe(0);
    await gone("Swiped");
    const closed = await show("Closed", { duration: 0 });
    closed.style.transitionDuration = "20s";
    await userEvent.click(closed.querySelector("button")!);
    await expect.poll(() => closed.hasAttribute("data-ending-style")).toBe(true);
    // It stays where it was, a little smaller, rather than sliding off past the toasts in front of it.
    const end = endsAt(closed);
    expect(end.m42).toBeCloseTo(0, 0);
    expect(end.a).toBeCloseTo(0.96, 2);
    await gone("Closed");
  });

  it("fades a closed toast where it sat in a fanned-out stack, shrinking a little, not where a folded stack would put it", async () => {
    // Its fades are CSS animations, which run on the real clock.
    holdAfterRender = false;
    await render(<Toaster />);
    await show("Older", { duration: 0 });
    await show("Newer", { duration: 0 });
    await userEvent.hover(toastNamed("Newer")!);
    await until(() => viewport()!.hasAttribute("data-expanded"), true);
    const older = toastNamed("Older")!;
    await until(() => older.getAnimations().length, 0);
    const sat = new DOMMatrix(getComputedStyle(older).transform).m42;
    older.style.transitionDuration = "20s";
    await userEvent.click(older.querySelector<HTMLButtonElement>('[data-ouro-part="close"]')!);
    await expect.poll(() => older.hasAttribute("data-ending-style")).toBe(true);
    for (const animation of older.getAnimations()) animation.finish();
    const end = new DOMMatrix(getComputedStyle(older).transform);
    expect(end.m42).toBeCloseTo(sat, 0);
    expect(end.a).toBeCloseTo(0.96, 2);
    await gone("Older");
  });

  it("throws a swiped toast on under OuroProvider's motion=\"full\", and lets it fade where it is under \"reduced\", whatever the device says", async () => {
    // Its fades are CSS animations, which run on the real clock.
    holdAfterRender = false;
    const swipeAway = async (item: HTMLElement) => {
      const send = pointerOn(item);
      send("pointerdown", 0, 0);
      send("pointermove", 15, 15);
      send("pointermove", 30, 30);
      await act(async () => send("pointerup", 30, 30));
    };
    const { unmount } = await render(
      <OuroProvider motion="reduced">
        <Toaster />
      </OuroProvider>,
    );
    const still = await show("Still", { duration: 0 });
    await swipeAway(still);
    const seen: string[] = [];
    await expect.poll(() => (seen.push(still.style.translate), still.isConnected)).toBe(false);
    expect([...new Set(seen.map((translate) => parseFloat(translate)))]).toEqual([30]);
    await unmount();

    await commands.emulateMedia({ reducedMotion: "reduce" });
    await render(
      <OuroProvider motion="full">
        <Toaster />
      </OuroProvider>,
    );
    const thrown = await show("Thrown", { duration: 0 });
    thrown.style.transitionDuration = "20s";
    await swipeAway(thrown);
    await expect.poll(() => parseFloat(thrown.style.translate)).toBeGreaterThan(30);
    for (const animation of thrown.getAnimations()) animation.finish();
    await gone("Thrown");
  });

  it("brings a toast let go short of a swipe back at once after OuroProvider's motion changes to \"reduced\"", async () => {
    const { root } = await render(
      <OuroProvider motion="full">
        <Toaster />
      </OuroProvider>,
    );
    const item = await show("Held", { duration: 0 });
    await act(async () =>
      root.render(
        <OuroProvider motion="reduced">
          <Toaster />
        </OuroProvider>,
      ),
    );
    const send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 10, 100);
    send("pointermove", 20, 400);
    await act(async () => send("pointerup", 20, 800));
    expect(item.style.translate).toBe("");
  });

  it("shows a toast sent again with the id of one just swiped away, where a toast belongs, and it can be swiped again", async () => {
    await render(<Toaster />);
    const item = await show("Syncing", { id: "sync", duration: 0 });
    item.style.transitionDuration = "20s";
    let send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 15, 15);
    send("pointermove", 30, 30);
    await act(async () => send("pointerup", 30, 30));
    expect(item.hasAttribute("data-ouro-swiped")).toBe(true);
    // The app sends the same toast again while it is still fading out: Base UI brings it back on the same element.
    await act(async () => {
      toast("Synced", { id: "sync", duration: 0 });
    });
    item.style.transitionDuration = "";
    await expect.poll(() => toastNamed("Synced")).toBe(item);
    expect(item.hasAttribute("data-ouro-swiped")).toBe(false);
    expect(item.hasAttribute("data-ouro-settling")).toBe(false);
    expect(item.style.translate).toBe("");
    await expect.poll(() => item.getAnimations().length).toBe(0);
    expect(showing("Synced")).toBe(true);
    const rect = item.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(innerWidth);
    // And it is the pointer's again.
    send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 15, 15);
    expect(offsetOf(item)).toBe(15);
    await act(async () => send("pointerup", 30, 30));
    await gone("Synced");
  });

  it("keeps following the pointer when the toast is updated in the middle of a swipe, and when it is updated on its way back", async () => {
    await render(<Toaster />);
    const item = await show("Saving", { id: "save", duration: 0 });
    const frames = holdFrames();
    const send = pointerOn(item, item);
    send("pointerdown", 0, 0);
    send("pointermove", 12, 16);
    send("pointermove", 30, 32);
    await act(async () => {
      toast("Saved", { id: "save", duration: 0 });
    });
    expect(toastNamed("Saved")).toBe(item);
    expect(offsetOf(item)).toBe(30);
    send("pointermove", 36, 300);
    expect(offsetOf(item)).toBe(36);
    send("pointerup", 36, 600);
    // On its way back, another update: the spring carries on from where it is.
    frames.step(16);
    const flying = offsetOf(item);
    expect(flying).toBeLessThan(36);
    await act(async () => {
      toast("Saved again", { id: "save", duration: 0 });
    });
    expect(toastNamed("Saved again")).toBe(item);
    expect(item.hasAttribute("data-ouro-settling")).toBe(true);
    expect(offsetOf(item)).toBe(flying);
    frames.release();
    await atRest(item);
    expect(showing("Saved again")).toBe(true);
  });

  it("takes its press from the first pointer: a second one on a button does not stop the swipe, and one that began on a button starts none", async () => {
    await render(<Toaster />);
    const item = await show("Two fingers", { duration: 0 });
    const close = item.querySelector("button")!;
    // A finger on the message, then a second finger and a right click on the dismiss button, inside the first 10px.
    let send = pointerOn(item);
    send("pointerdown", 0, 0);
    send("pointermove", 6, 16);
    pointerOn(item, close)("pointerdown", 200, 20, { isPrimary: false, pointerId: 42 });
    pointerOn(item, close)("pointerdown", 200, 24, { button: 2, pointerId: 43, pointerType: "mouse" });
    send("pointermove", 20, 400);
    expect(offsetOf(item)).toBe(20);
    send("pointerup", 20, 800);
    await atRest(item);
    // A finger on the dismiss button, then a second one on the message: the button's press starts no swipe.
    send = pointerOn(item, close);
    send("pointerdown", 0, 0);
    pointerOn(item)("pointerdown", -100, 10, { isPrimary: false, pointerId: 42 });
    send("pointermove", -30, 400);
    expect(item.style.translate).toBe("");
    send("pointerup", -30, 800);
    expect(showing("Two fingers")).toBe(true);
  });

  it("starts no swipe from content marked data-swipe-ignore or data-base-ui-swipe-ignore, as before", async () => {
    await render(<Toaster />);
    for (const mark of ["data-swipe-ignore", "data-base-ui-swipe-ignore"]) {
      const item = await show(`Ignore ${mark}`, { duration: 0, description: <span {...{ [mark]: "" }}>Drag me and nothing moves</span> });
      const send = pointerOn(item, item.querySelector(`[${mark}]`)!);
      send("pointerdown", 0, 0);
      send("pointermove", 30, 400);
      expect(item.style.translate).toBe("");
      send("pointerup", 30, 800);
    }
  });

  it("does not start a swipe from the dismiss button", async () => {
    await render(<Toaster />);
    const item = await show("Button", { duration: 0 });
    const send = pointerOn(item, item.querySelector("button")!);
    const mouse = { pointerType: "mouse", buttons: 1 };
    await act(async () => {
      send("pointerdown", 0, 0, mouse);
      for (let step = 1; step <= 6; step++) send("pointermove", (-80 * step) / 6, (200 * step) / 6, mouse);
    });
    expect(item.style.translate).toBe("");
    await act(async () => send("pointerup", -80, 200, { pointerType: "mouse", buttons: 0 }));
    expect(showing("Button")).toBe(true);
  });
});

describe("motion", () => {
  it("slides on the ease-out curve in 300ms or less, never animates height, and only fades with reduced motion", async () => {
    await render(<Toaster />);
    const item = await show("Moving", { duration: 0 });
    const style = getComputedStyle(item);
    expect(style.transitionProperty).toBe("transform, opacity");
    expect(style.transitionDuration).toBe("0.3s, 0.2s");
    expect(style.transitionTimingFunction).toBe("cubic-bezier(0.23, 1, 0.32, 1), cubic-bezier(0.23, 1, 0.32, 1)");
    const content = item.firstElementChild!;
    expect(getComputedStyle(content).transitionTimingFunction).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    await commands.emulateMedia({ reducedMotion: "reduce" });
    // WebKit hasn't always applied the emulated media by the next statement (#3518): poll instead of reading once.
    await expect.poll(() => getComputedStyle(item).transitionProperty).toBe("opacity");
    const fresh = await show("Still", { duration: 0 });
    expect(getComputedStyle(fresh).transitionProperty).toBe("opacity");
  });
});

describe("Toaster avoid", () => {
  /** A control fixed in a corner of the window, such as a call's Join button, inside a part of the page. */
  function corner(side: "left" | "right", place: "bottom" | "top" = "bottom", css = "") {
    const part = document.createElement("section");
    const button = document.createElement("button");
    button.textContent = "Join";
    button.setAttribute("data-keep-clear", "");
    button.style.cssText = `position: fixed; ${place}: 16px; ${side}: 16px; width: 140px; height: 44px; z-index: 0; ${css}`;
    part.append(button);
    document.body.append(part);
    mounted.push(part);
    return button;
  }
  const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const above = (item: HTMLElement, control: HTMLElement) => Math.round(control.getBoundingClientRect().top - item.getBoundingClientRect().bottom);

  it("keeps the toasts clear of a control the selector matches under them, and comes back down when it goes", async () => {
    await page.viewport(1280, 800);
    await render(<Toaster avoid="[data-keep-clear]" />);
    const item = await show("Recording saved", { duration: Infinity });
    const resting = Math.round(item.getBoundingClientRect().bottom);
    const join = corner("right");
    await until(() => above(item, join), 8);
    join.style.display = "none";
    await until(() => Math.round(item.getBoundingClientRect().bottom), resting);
    join.style.display = "";
    await until(() => above(item, join), 8);
    join.remove();
    await until(() => Math.round(item.getBoundingClientRect().bottom), resting);
  });

  it("stays lifted above a text field with keyboard focus while its toast slides in", async () => {
    await page.viewport(800, 760);
    const field = document.createElement("input");
    field.style.cssText = "position: fixed; bottom: 16px; left: 16px; width: 400px; height: 44px; z-index: 0";
    field.setAttribute("data-keep-clear", "");
    document.body.append(field);
    mounted.push(field);
    await render(<Toaster className="start-4 end-auto bottom-4" avoid="[data-keep-clear]" />);
    field.focus();
    await userEvent.keyboard("hi");
    const seen = new Set<string | null>();
    const watch = new MutationObserver(() => seen.add(viewport()!.getAttribute("data-ouro-toaster-moved")));
    watch.observe(document.body, { attributes: true, subtree: true });
    const item = await show("Recording saved", { duration: Infinity }, { play: true });
    for (let frame = 0; frame < 40; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
    watch.disconnect();
    expect([...seen]).not.toContain("top");
    expect(viewport()!.getAttribute("data-ouro-toaster-moved")).toBeNull();
    expect(overlaps(item.getBoundingClientRect(), field.getBoundingClientRect())).toBe(false);
  });

  it("keeps the toasts clear of an open popover or suggestion list without avoid, and comes back down when it closes", async () => {
    await page.viewport(1280, 800);
    const part = document.createElement("section");
    const list = document.createElement("div");
    list.setAttribute("data-ouro", "autocomplete");
    list.setAttribute("data-open", "");
    list.style.cssText = "position: fixed; bottom: 16px; right: 16px; width: 300px; height: 200px; z-index: 0;";
    part.append(list);
    document.body.append(part);
    mounted.push(part);
    await render(<Toaster />);
    const item = await show("Recording saved", { duration: Infinity });
    await until(() => above(item, list), 8);
    list.removeAttribute("data-open");
    await until(() => Math.round(800 - item.getBoundingClientRect().bottom), 24);
  });

  it("covers the same control without avoid, as it always has", async () => {
    await page.viewport(1280, 800);
    const join = corner("right");
    // Without avoid, the selector does not include literal "undefined" (a valid CSS tag selector).
    const undef = document.createElement("undefined");
    undef.style.cssText = "position: fixed; bottom: 16px; right: 16px; width: 140px; height: 44px; z-index: 0";
    document.body.append(undef);
    mounted.push(undef);
    await render(<Toaster />);
    const item = await show("Recording saved", { duration: Infinity });
    expect(overlaps(item.getBoundingClientRect(), join.getBoundingClientRect())).toBe(true);
    expect(overlaps(item.getBoundingClientRect(), undef.getBoundingClientRect())).toBe(true);
  });

  it("stays where it is for a matched control away from its column or in the window's top half", async () => {
    await page.viewport(1280, 800);
    corner("left");
    corner("right", "top");
    await render(<Toaster avoid="[data-keep-clear]" />);
    const item = await show("Recording saved", { duration: Infinity });
    expect(Math.round(800 - item.getBoundingClientRect().bottom)).toBe(24);
  });

  it("measures again when the window resizes: a control beside the column on a wide screen is under it on a phone", async () => {
    await page.viewport(1280, 800);
    const join = corner("left");
    await render(<Toaster avoid="[data-keep-clear]" />);
    const item = await show("Recording saved", { duration: Infinity });
    expect(overlaps(item.getBoundingClientRect(), join.getBoundingClientRect())).toBe(false);
    await page.viewport(390, 844);
    await until(() => above(item, join), 8);
  });

  it("keeps clear of what a new selector matches when avoid changes", async () => {
    await page.viewport(1280, 800);
    const join = corner("right");
    join.removeAttribute("data-keep-clear");
    join.setAttribute("data-call", "");
    const { root } = await render(<Toaster avoid="[data-keep-clear]" />);
    const item = await show("Recording saved", { duration: Infinity });
    expect(overlaps(item.getBoundingClientRect(), join.getBoundingClientRect())).toBe(true);
    await act(async () => root.render(<Toaster avoid="[data-call]" />));
    await until(() => above(item, join), 8);
  });

  it("attaches no body MutationObserver while no toasts are showing, and starts watching once one arrives", async () => {
    const observed = vi.spyOn(MutationObserver.prototype, "observe");
    await render(<Toaster avoid="[data-keep-clear]" />);
    expect(observed.mock.calls.filter(([target]) => target === document.body)).toEqual([]);
    await show("Recording saved", { duration: Infinity });
    expect(observed.mock.calls.filter(([target]) => target === document.body).length).toBeGreaterThan(0);
  });

  it("lets go of the page and the window when avoid goes", async () => {
    await page.viewport(1280, 800);
    const { root } = await render(<Toaster />);
    await show("Recording saved", { duration: Infinity });
    const added = vi.spyOn(window, "addEventListener");
    const observed = vi.spyOn(MutationObserver.prototype, "observe");
    await act(async () => root.render(<Toaster avoid="[data-keep-clear]" />));
    const resize = added.mock.calls.find(([type]) => type === "resize")![1];
    const watcher = observed.mock.contexts[observed.mock.calls.findIndex(([target]) => target === document.body)];
    const removed = vi.spyOn(window, "removeEventListener");
    const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect");
    await act(async () => root.render(<Toaster />));
    expect(removed).toHaveBeenCalledWith("resize", resize);
    expect(disconnected.mock.contexts).toContain(watcher);
  });
});

describe("keyboard focus under the stack", () => {
  const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const stack = () => toasts().map((item) => item.getBoundingClientRect());
  const covered = (control: Element) => stack().some((box) => intersects(control.getBoundingClientRect(), box));
  const moved = () => viewport()!.getAttribute("data-ouro-toaster-moved");
  const focused = () => document.activeElement?.getAttribute("data-case");
  const caseOf = (name: string) => document.querySelector<HTMLElement>(`[data-case="${name}"]`)!;
  /** Waits for `count` frames, so the frame that looks at focus has run. */
  const frames = async (count = 2) => {
    for (let frame = 0; frame < count; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
  };

  /**
   * A page taller than the window: a button at its top, a button mid-window once it is scrolled to its
   * foot, and `foot` at the very foot, where the stack covers it and the page has no room to scroll.
   */
  async function longPage(foot: ReactNode, toaster: ReactNode = <Toaster />, lead?: ReactNode) {
    await page.viewport(390, 844);
    await render(
      <>
        {lead}
        <button type="button" data-case="before">
          Before
        </button>
        <div style={{ height: "160vh" }} />
        <button type="button" data-case="middle">
          Middle
        </button>
        <div style={{ height: 400 }} />
        <div style={{ display: "flex", gap: 8 }}>{foot}</div>
        {toaster}
      </>,
    );
  }

  /** A text field fixed at the left of the window, appended to the page for a test to place: a click focuses it in every browser. */
  function pointerField(): HTMLInputElement {
    const field = document.createElement("input");
    field.setAttribute("data-case", "pointer");
    Object.assign(field.style, { position: "fixed", left: "16px", width: "120px", zIndex: "40" });
    document.body.append(field);
    mounted.push(field);
    return field;
  }

  beforeEach(() => window.scrollTo(0, 0));
  afterEach(() => window.scrollTo(0, 0));

  it("lets the browser scroll a control above a stack in the middle of the page, and leaves the stack at the bottom", async () => {
    await page.viewport(390, 844);
    await render(
      <>
        <button type="button" data-case="before">
          Before
        </button>
        <div style={{ height: 790 }} />
        <button type="button" data-case="mid">
          Mid
        </button>
        <div style={{ height: "160vh" }} />
        <Toaster />
      </>,
    );
    await show("Recording saved", { duration: Infinity }, { play: true });
    const mid = caseOf("mid");
    expect(covered(mid)).toBe(true);
    caseOf("before").focus();
    await pressTab();
    await until(focused, "mid");
    await until(() => covered(mid), false);
    await frames();
    expect(moved()).toBeNull();
    expect(parseFloat(document.documentElement.style.scrollPaddingBottom)).toBeGreaterThan(0);
  });

  it("moves the stack to the top when focus lands under it at the page's end, and back once focus has left and it has rested", async () => {
    fakeClock();
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
        <button type="button" data-case="foot-two">
          Two
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(focused, "foot-one");
    await until(moved, "top");
    expect(covered(caseOf("foot-one"))).toBe(false);
    await show("Second", { duration: Infinity });
    expect(viewport()!.getAttribute("data-edge")).toBe("top");
    // An inline bottom, as avoid's lift writes, says a toaster is at the bottom, but not one moved to the top: a resize reads the edge again.
    viewport()!.style.bottom = "120px";
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(viewport()!.getAttribute("data-edge")).toBe("top");
    viewport()!.style.removeProperty("bottom");
    await pressTab({ shift: true });
    await until(focused, "middle");
    await frames();
    expect(moved()).toBe("top");
    await advance(600);
    await until(moved, null);
  });

  it("moves the stack once for a form tabbed through at the foot of the page, and back only after focus leaves and it rests", async () => {
    fakeClock();
    await longPage(
      <>
        <input aria-label="Name" data-case="field-one" style={{ width: 90 }} />
        <input aria-label="Email" data-case="field-two" style={{ width: 90 }} />
        <input aria-label="Phone" data-case="field-three" style={{ width: 90 }} />
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    const moves: Array<string | null> = [];
    const watcher = new MutationObserver(() => moves.push(moved()));
    watcher.observe(viewport()!, { attributes: true, attributeFilter: ["data-ouro-toaster-moved"] });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await pressTab();
    await pressTab();
    await until(focused, "field-three");
    // Rested with focus still under the stack: it stays.
    await advance(600);
    await frames();
    expect(moved()).toBe("top");
    await pressTab({ shift: true });
    await pressTab({ shift: true });
    await pressTab({ shift: true });
    await until(focused, "middle");
    await until(moved, null);
    watcher.disconnect();
    expect(moves.filter((value) => value === "top")).toHaveLength(1);
  });

  it("does not move the stack for a pointer click on a control it covers", async () => {
    await longPage(<button type="button" data-case="foot-one">One</button>);
    await show("Recording saved", { duration: Infinity });
    const top = Math.min(...stack().map((box) => box.top));
    // Its middle sits above the stack, so the click lands on the control and not on a toast.
    const control = pointerField();
    Object.assign(control.style, { top: `${top - 40}px`, height: "60px" });
    expect(covered(control)).toBe(true);
    await userEvent.click(control);
    await until(focused, "pointer");
    await frames();
    expect(moved()).toBeNull();
    expect(viewport()!.hasAttribute("data-ouro-toaster-collapsed")).toBe(false);
  });

  it("keeps the stack at the top for a pointer focus under it, and does not bring it back while it is covered", async () => {
    fakeClock();
    await longPage(<button type="button" data-case="foot-one">One</button>);
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await advance(600);
    const bottom = Math.max(...stack().map((box) => box.bottom));
    // Its box reaches into the stack at the top, and its middle is below the stack.
    const control = pointerField();
    Object.assign(control.style, { top: `${bottom - 10}px`, height: "40px" });
    expect(covered(control)).toBe(true);
    await userEvent.click(control);
    await until(focused, "pointer");
    await frames();
    expect(moved()).toBe("top");
  });

  it("leaves the stack where it is when the front toast covers the control and the top edge is out of reach", async () => {
    await page.viewport(390, 844);
    await render(
      <>
        <button type="button" data-case="before">
          Before
        </button>
        <button type="button" data-case="peek" style={{ position: "fixed", top: 0, left: 16, width: 120, height: 40, zIndex: 40 }}>
          Peek
        </button>
        <div aria-hidden style={{ position: "fixed", top: 0, left: 0, right: 0, height: 760 }} />
        <Toaster />
      </>,
    );
    await show("Older", { duration: Infinity });
    await show("Newer", { duration: Infinity });
    const front = toasts()[0]!.getBoundingClientRect();
    const peek = caseOf("peek");
    peek.style.top = `${front.top + 10}px`;
    expect(covered(peek)).toBe(true);
    caseOf("before").focus();
    await pressTab();
    await until(focused, "peek");
    await frames(3);
    expect(moved()).toBeNull();
    expect(viewport()!.hasAttribute("data-ouro-toaster-collapsed")).toBe(false);
  });

  it("counts a sticky header that touches the top edge, and moves the stack below the lowest header there", async () => {
    await longPage(
      <button type="button" data-case="foot-one">
        One
      </button>,
      <Toaster />,
      <>
        <div aria-hidden style={{ position: "fixed", top: 0, left: 0, right: 0, height: 40 }} />
        <div aria-hidden style={{ position: "sticky", top: 0, height: 100 }} />
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await until(() => Math.round(Math.min(...stack().map((box) => box.top))), 116);
  });

  it("does not count a fixed header outside the stack's column, so the stack moves to the top edge", async () => {
    await longPage(
      <button type="button" data-case="foot-one">
        One
      </button>,
      <Toaster />,
      <div aria-hidden style={{ position: "fixed", top: 0, left: 380, width: 10, height: 760 }} />,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await until(() => Math.round(Math.min(...stack().map((box) => box.top))), 16);
  });

  it("measures the stack again when a toast's words grow, so the scroll padding keeps its height", async () => {
    await page.viewport(390, 844);
    await render(<Toaster />);
    await show("Short", { id: "grow", duration: Infinity });
    const padded = () => Math.round(parseFloat(document.documentElement.style.scrollPaddingBottom));
    const expected = () => Math.round(innerHeight - Math.min(...stack().map((box) => box.top)));
    await until(padded, expected());
    const before = expected();
    await act(async () => {
      toast("A longer message, long enough to wrap over several lines of the toast, so that the stack grows taller than it was before", { id: "grow", duration: Infinity });
    });
    await until(padded, expected());
    expect(expected()).toBeGreaterThan(before);
  });

  it("moves the stack back to the bottom when focus lands under the top stack, and up again for a control the bottom covers", async () => {
    fakeClock();
    await longPage(
      <button type="button" data-case="foot-one">
        One
      </button>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await pressTab({ shift: true });
    await pressTab({ shift: true });
    await until(focused, "before");
    // The top edge covers the page's first control, and the bottom does not: the stack goes back down at once.
    // It stayed up once in an app's WebKit run (ourostack/ouro-ui#1764), so a failure says what the keeper decides from.
    await until(moved, null).catch(async (error: Error) => {
      const box = caseOf("before").getBoundingClientRect();
      const bar = viewport()!;
      const marks = bar.getAttributeNames().filter((name) => name.startsWith("data-")).map((name) => `${name}=${bar.getAttribute(name)}`);
      const boxes = stack();
      const animations = bar.getAnimations({ subtree: true }).map((animation) => `${(animation as CSSTransition).transitionProperty ?? (animation as CSSAnimation).animationName} ${animation.playState}`);
      const state = `Focus on ${focused()} (focus-visible ${document.activeElement?.matches(":focus-visible")}), Before at ${Math.round(box.top)} to ${Math.round(box.bottom)}, the stack at ${Math.round(Math.min(...boxes.map((item) => item.top)))} to ${Math.round(Math.max(...boxes.map((item) => item.bottom)))}, scrolled ${Math.round(scrollY)}, the viewport ${marks.join(" ")}, opacity ${getComputedStyle(bar).opacity}, animations ${animations.join("; ") || "none"}`;
      // Whether the keeper missed the focus or saw it and kept the stack (#1764): told the focus came again, does it start moving?
      caseOf("before").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await frames(3);
      throw new Error(`${error.message}. ${state}. Told the focus again, fading is ${bar.hasAttribute("data-ouro-toaster-fading")} and the stack is ${moved() ?? "back at the bottom"}`, { cause: error });
    });
    await pressTab();
    await pressTab();
    await until(focused, "foot-one");
    await until(moved, "top");
  });

  it("moves the stack back at once when focus falls to nothing after it has rested", async () => {
    fakeClock();
    await longPage(
      <button type="button" data-case="foot-one">
        One
      </button>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    // It never moved in a WebKit run (ourostack/ouro-ui#5543), so a failure says where the move stopped.
    await until(moved, "top").catch((error: Error) => {
      const bar = viewport()!;
      const animations = bar.getAnimations({ subtree: true }).map((animation) => `${(animation as CSSTransition).transitionProperty ?? (animation as CSSAnimation).animationName} ${animation.playState}`);
      throw new Error(`${error.message}. Focus on ${focused()} (focus-visible ${document.activeElement?.matches(":focus-visible")}), fading ${bar.hasAttribute("data-ouro-toaster-fading")}, edge ${bar.getAttribute("data-edge")}, scrolled ${Math.round(scrollY)}, fake timers pending ${vi.getTimerCount()}, animations ${animations.join("; ") || "none"}`, { cause: error });
    });
    await advance(600);
    await frames();
    expect(moved()).toBe("top");
    (document.activeElement as HTMLElement).blur();
    await until(moved, null);
  });

  it("keeps the stack at the top while focus moves between two controls under the bottom stack, once it has rested", async () => {
    fakeClock();
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
        <button type="button" data-case="foot-two">
          Two
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await advance(600);
    const changes: string[] = [];
    const watcher = new MutationObserver((records) => changes.push(...records.map((record) => String(record.attributeName))));
    watcher.observe(viewport()!, { attributes: true, attributeFilter: ["data-ouro-toaster-fading", "data-ouro-toaster-moved"] });
    await pressTab();
    await until(focused, "foot-two");
    await frames(10);
    watcher.disconnect();
    expect(changes).toEqual([]);
    expect(moved()).toBe("top");
  });

  it("cross-fades the move in opacity only under reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    const runs: string[] = [];
    viewport()!.addEventListener("transitionrun", (event) => {
      if (event.target === viewport()) runs.push(event.propertyName);
    });
    expect(getComputedStyle(viewport()!).transitionProperty).toBe("opacity");
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    await until(() => runs.length, 2);
    expect(runs).toEqual(["opacity", "opacity"]);
  });

  it("moves the stack on the next frame when the browser runs no fade, without waiting for the fallback", async () => {
    fakeClock();
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    viewport()!.style.transition = "none";
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    // With no fade to wait for, the move lands on the next frame: the fallback's clock never moves.
    await until(moved, "top");
  });

  it("keeps the fade on until the viewport's own fade ends, not a transition of a toast in it", async () => {
    fakeClock();
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    // A fade that runs and has not ended, so only the viewport's own end, or the fallback, lands the move.
    viewport()!.style.transition = "opacity 60s";
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(() => viewport()!.hasAttribute("data-ouro-toaster-fading"), true);
    toasts()[0]!.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true, propertyName: "transform" }));
    await frames();
    expect(moved()).toBeNull();
    expect(viewport()!.hasAttribute("data-ouro-toaster-fading")).toBe(true);
    await advance(300);
    expect(moved()).toBe("top");
  });

  it("never moves a toaster at the top edge, and sets no scroll padding for it", async () => {
    await page.viewport(390, 844);
    await render(
      <>
        <button type="button" data-case="before">
          Before
        </button>
        <Toaster className="top-4 bottom-auto" />
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    await pressTab();
    await until(focused, "before");
    expect(covered(caseOf("before"))).toBe(true);
    await frames(3);
    expect(moved()).toBeNull();
    expect(viewport()!.getAttribute("data-edge")).toBe("top");
    expect(document.documentElement.style.scrollPaddingBottom).toBe("");
  });

  it("moves the stack back when focus leaves the page altogether, once it has rested", async () => {
    fakeClock();
    await longPage(
      <>
        <button type="button" data-case="foot-one">
          One
        </button>
      </>,
    );
    await show("Recording saved", { duration: Infinity });
    caseOf("before").focus();
    await pressTab();
    await pressTab();
    await until(moved, "top");
    (document.activeElement as HTMLElement).blur();
    await frames();
    expect(moved()).toBe("top");
    await advance(600);
    await until(moved, null);
  });

  it("sets the page's scroll padding to the stack's height while toasts show, and gives back the app's own value after", async () => {
    document.documentElement.style.scrollPaddingBottom = "7px";
    onTestFinished(() => {
      document.documentElement.style.scrollPaddingBottom = "";
    });
    await page.viewport(390, 844);
    await render(<Toaster />);
    await show("Recording saved", { duration: Infinity });
    const expected = innerHeight - Math.min(...stack().map((box) => box.top));
    await until(() => Math.round(parseFloat(document.documentElement.style.scrollPaddingBottom)), Math.round(expected));
    await act(async () => toast.dismiss());
    await gone("Recording saved");
    await until(() => document.documentElement.style.scrollPaddingBottom, "7px");
  });
});
