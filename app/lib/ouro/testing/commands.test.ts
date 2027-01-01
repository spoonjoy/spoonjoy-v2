import { cdp, commands, server, userEvent } from "vitest/browser";
import { expect, test, vi } from "vitest";

test("projectDefaultViewport reads the page's own unconfigured viewport instead of a hardcoded guess", async () => {
  // ouro-chromium and ouro-webkit (where this file runs) set no page size, so the project's default
  // must come from the page's own real size, not a constant: this would fail against a guessed value
  // that doesn't match what the browser actually launched at. That is the top-level window's size;
  // this test frame is Vitest's browser.viewport (414x896 unless set), a different size.
  const state = await commands.viewportState();
  expect(state).toEqual({ width: window.top!.innerWidth, height: window.top!.innerHeight });
});

test("emulateMedia switches reduced motion and color scheme", async () => {
  await commands.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
  expect(matchMedia("(prefers-color-scheme: dark)").matches).toBe(true);
  await commands.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" });
  expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(false);
});

test("emulateMedia returns once the frame matches the preference, so the next line reads its styles", async () => {
  // Read on the very next line, with no await between: a frame that has not re-evaluated its media
  // queries still gives the old value here, which is the race this test guards.
  const style = document.createElement("style");
  style.textContent = ".media-probe{transition-property:height}@media (prefers-reduced-motion: reduce){.media-probe{transition-property:opacity}}.scheme-probe{transition-property:height}@media (prefers-color-scheme: dark){.scheme-probe{transition-property:color}}";
  const motion = document.createElement("div");
  motion.className = "media-probe";
  const scheme = document.createElement("div");
  scheme.className = "scheme-probe";
  document.head.append(style);
  document.body.append(motion, scheme);
  try {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    expect(getComputedStyle(motion).transitionProperty).toBe("opacity");
    await commands.emulateMedia({ reducedMotion: "no-preference" });
    expect(getComputedStyle(motion).transitionProperty).toBe("height");
    await commands.emulateMedia({ colorScheme: "dark" });
    expect(getComputedStyle(scheme).transitionProperty).toBe("color");
    await commands.emulateMedia({ colorScheme: "light" });
    expect(getComputedStyle(scheme).transitionProperty).toBe("height");
  } finally {
    motion.remove();
    scheme.remove();
    style.remove();
  }
});

test("emulateMedia throws, naming the query, when the frame never matches it", async () => {
  // Stub the frame's matchMedia so the reduced-motion query never matches, whatever the page emulates.
  const real = window.matchMedia;
  window.matchMedia = ((query: string) => (query === "(prefers-reduced-motion: reduce)" ? { matches: false } : real.call(window, query))) as typeof window.matchMedia;
  try {
    await expect(commands.emulateMedia({ reducedMotion: "reduce" })).rejects.toThrow("does not match (prefers-reduced-motion: reduce)");
  } finally {
    window.matchMedia = real;
    await commands.emulateMedia({ reducedMotion: "no-preference" });
  }
}, 20_000);

test("emulateMedia names the query the frame never matched, even when its last read does not answer", async () => {
  // The query never matches, and the first read after 6 s holds the frame: starting this early in the 10 s wait, that
  // read's own deadline (the wait's remainder, floored at 3 s) lands at the wait's own end, around 10 s, not later, so
  // holding past 11.5 s is margin enough to cross it, a loaded runner's jitter included, without the 14 s this once held.
  const real = window.matchMedia;
  const start = performance.now();
  let stalled = false;
  window.matchMedia = ((query: string) => {
    if (query !== "(prefers-reduced-motion: reduce)") return real.call(window, query);
    if (!stalled && performance.now() - start > 6000) {
      stalled = true;
      while (performance.now() < start + 11_500);
    }
    return { matches: false };
  }) as typeof window.matchMedia;
  try {
    await expect(commands.emulateMedia({ reducedMotion: "reduce" })).rejects.toThrow("does not match (prefers-reduced-motion: reduce)");
    expect(stalled).toBe(true);
  } finally {
    window.matchMedia = real;
    await commands.emulateMedia({ reducedMotion: "no-preference" });
  }
}, 30_000);

test("emulateMedia returns while the test's fake timers are on", async () => {
  // The frame's timers are faked, so a wait that relied on them would never end.
  vi.useFakeTimers();
  try {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
  } finally {
    vi.useRealTimers();
    await commands.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test.skipIf(server.browser !== "chromium")("emulateMedia returns once forced colours have settled, past any transition the switch started", async () => {
  // A fill with a transition (the `press` utility's) eases to the forced value: read at once,
  // it is a colour between the two, which no rule set.
  const style = document.createElement("style");
  style.textContent = ".settle-box{width:40px;height:40px;background-color:rgb(255,0,0);transition:background-color 300ms linear}@media (forced-colors:active){.settle-box{background-color:Highlight}}";
  const box = document.createElement("div");
  box.className = "settle-box";
  document.head.append(style);
  document.body.append(box);
  try {
    expect(getComputedStyle(box).backgroundColor).toBe("rgb(255, 0, 0)");
    await commands.emulateMedia({ forcedColors: "active" });
    expect(document.getAnimations().filter((animation) => animation.playState === "running")).toHaveLength(0);
  } finally {
    await commands.emulateMedia({ forcedColors: "none" });
    box.remove();
    style.remove();
  }
});

test.skipIf(server.browser !== "chromium")("drag command sends mouse down, moves and up", async () => {
  // Chromium only: WebKit drag is covered by the video feel check (plan Task 5).
  const events: string[] = [];
  const target = document.createElement("div");
  target.style.cssText = "position:fixed;inset:0;";
  document.body.append(target);
  for (const type of ["mousedown", "mousemove", "mouseup"]) {
    target.addEventListener(type, () => events.push(type));
  }
  await commands.drag({ from: [10, 10], to: [10, 100], steps: 4, durationMs: 40 });
  target.remove();
  const down = events.indexOf("mousedown");
  expect(down).toBeGreaterThanOrEqual(0);
  expect(events.slice(down).filter((e) => e === "mousemove").length).toBeGreaterThanOrEqual(4);
  expect(events.at(-1)).toBe("mouseup");
});

test.skipIf(server.browser !== "chromium")("drag with hold keeps the button down until pointerPress up", async () => {
  const events: string[] = [];
  const target = document.createElement("div");
  target.style.cssText = "position:fixed;inset:0;";
  document.body.append(target);
  for (const type of ["mousedown", "mouseup"]) target.addEventListener(type, () => events.push(type));
  await commands.drag({ from: [10, 10], to: [10, 60], steps: 2, durationMs: 20, hold: true });
  expect(events).toEqual(["mousedown"]);
  await commands.pointerPress({ action: "up" });
  target.remove();
  expect(events).toEqual(["mousedown", "mouseup"]);
});

test("pointerPress click presses and releases in one command, leaving the page's scroll alone", async () => {
  // userEvent.click scrolls its target into view first, and a page with scroll-padding counts a
  // target under a sticky header as out of view.
  const events: string[] = [];
  const page = document.createElement("div");
  page.style.cssText = "height:5000px;";
  page.innerHTML = '<header style="position:sticky;top:0;height:100px"><button data-click-here style="height:40px">Press</button></header>';
  document.body.append(page);
  window.scrollTo({ top: 2000, behavior: "instant" });
  document.documentElement.style.scrollPaddingTop = "120px";
  const target = page.querySelector("button")!;
  for (const type of ["mousedown", "mouseup", "click"]) target.addEventListener(type, () => events.push(type));
  try {
    await commands.pointerPress({ selector: "[data-click-here]", action: "click" });
    expect(events).toEqual(["mousedown", "mouseup", "click"]);
    expect(window.scrollY).toBe(2000);
  } finally {
    document.documentElement.style.removeProperty("scroll-padding-top");
    window.scrollTo({ top: 0, behavior: "instant" });
    page.remove();
  }
});

const PAGE_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointercancel", "click", "keydown", "dragstart", "drag", "dragenter", "dragover", "dragleave", "drop", "dragend"];

/** A draggable with a button under it, on a page that accepts a drop anywhere, and the events the page sees. */
function dragPage() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;";
  host.innerHTML = '<div data-drag-here draggable="true" style="width:200px;height:40px">Drag</div><button data-press-here style="width:200px;height:40px">Press</button>';
  document.body.append(host);
  const events: string[] = [];
  const log = (event: Event) => events.push(event.type);
  for (const type of PAGE_EVENTS) window.addEventListener(type, log, true);
  // A page hears `drop` only where it accepts one.
  const accept = (event: Event) => event.preventDefault();
  for (const type of ["dragenter", "dragover"]) window.addEventListener(type, accept, true);
  const frame = window.frameElement!.getBoundingClientRect();
  const at = (x: number, y = 20): [number, number] => [frame.left + x, frame.top + y];
  return {
    events,
    at,
    /** Presses the button twice, and expects both presses and nothing of an old drag. */
    async expectPresses() {
      events.length = 0;
      for (let press = 0; press < 2; press++) await commands.pointerPress({ selector: "[data-press-here]", action: "click" });
      const pressed = ["pointerdown", "pointerup", "click"];
      await expect.poll(() => events.filter((type) => type !== "pointermove")).toEqual([...pressed, ...pressed]);
    },
    async done() {
      await commands.resetPointer();
      for (const type of PAGE_EVENTS) window.removeEventListener(type, log, true);
      for (const type of ["dragenter", "dragover"]) window.removeEventListener(type, accept, true);
      host.remove();
    },
  };
}

async function frames(count: number) {
  for (let frame = 0; frame < count; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * Opens the DevTools session `rawMouse` uses. When several messages arrive at once before it exists, Vitest 4 can open one for
 * each, and a drag whose press and moves come from different sessions can crash Chromium 158, which ends the whole run.
 */
async function openSession() {
  await cdp().send("Browser.getVersion");
}

/** Sends mouse input Playwright does not know of (Chromium only), after `openSession`. Chromium may not answer a move once a drag has started, so nothing waits for it. */
function rawMouse(type: "mouseMoved" | "mousePressed", [x, y]: [number, number], buttons: number) {
  cdp().send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 }).catch(() => {});
}

test("resetPointer ends a native drag Playwright does not know of, so the next presses arrive", async (context) => {
  context.skip(server.browser !== "chromium", "CDP is Chromium only");
  const { events, at, expectPresses, done } = dragPage();
  try {
    await openSession();
    // The page hears dragstart before the browser's drag takes hold, and a press in between still arrives. So each try starts again.
    await expect
      .poll(async () => {
        await commands.resetPointer();
        events.length = 0;
        rawMouse("mouseMoved", at(20), 0);
        rawMouse("mousePressed", at(20), 1);
        for (const x of [30, 40, 60, 80]) rawMouse("mouseMoved", at(x), 1);
        await expect.poll(() => events).toContain("dragstart");
        await frames(2);
        events.length = 0;
        await commands.pointerPress({ selector: "[data-press-here]", action: "click" });
        return events;
      })
      .toEqual([]);

    await commands.resetPointer();
    await frames(2);
    expect(events).not.toContain("drop");
    await expectPresses();
  } finally {
    await done();
  }
});

test("resetPointer ends a drag the mouse still holds, with no drop, so the next presses arrive", async () => {
  const { events, at, expectPresses, done } = dragPage();
  try {
    // Let go here, the same drag drops.
    await commands.drag({ from: at(20), to: at(80, 60), steps: 4, durationMs: 0 });
    await expect.poll(() => events).toContain("drop");
    events.length = 0;
    await commands.drag({ from: at(20), to: at(80, 60), steps: 4, durationMs: 0, hold: true });
    await expect.poll(() => events).toContain("dragstart");
    await commands.resetPointer();
    await frames(2);
    expect(events).not.toContain("drop");
    await expectPresses();
  } finally {
    await done();
  }
});

test("resetPointer releases a button left down on a draggable, and no drag opens after it", async () => {
  const { expectPresses, done } = dragPage();
  try {
    await commands.pointerPress({ selector: "[data-drag-here]", action: "down" });
    await commands.resetPointer();
    await expectPresses();
  } finally {
    await done();
  }
});

test("resetPointer releases the right and middle buttons too, alone or with another", async () => {
  const { expectPresses, done } = dragPage();
  const noMenu = (event: Event) => event.preventDefault();
  window.addEventListener("contextmenu", noMenu);
  try {
    for (const buttons of [["right"], ["middle"], ["left", "right"], ["right", "left"], ["left", "middle"], ["middle", "left"], ["middle", "right"]] as const) {
      for (const button of buttons) await commands.pointerPress({ selector: "[data-press-here]", action: "down", button });
      await commands.resetPointer();
      await expectPresses();
    }
  } finally {
    await done();
    window.removeEventListener("contextmenu", noMenu);
  }
});

test("resetPointer ends a drag that a move still running opens", async (context) => {
  context.skip(server.browser !== "chromium", "CDP is Chromium only");
  const { events, at, expectPresses, done } = dragPage();
  // The page is slow to handle the move that opens the drag, so resetPointer has begun by the time it opens.
  let slow = false;
  const stall = () => {
    if (!slow) return;
    slow = false;
    const until = performance.now() + 300;
    while (performance.now() < until);
  };
  window.addEventListener("mousemove", stall, true);
  try {
    await openSession();
    for (let round = 0; round < 3; round++) {
      await commands.pointerPress({ selector: "[data-drag-here]", action: "down" });
      events.length = 0;
      slow = true;
      for (const x of [120, 140, 160]) rawMouse("mouseMoved", at(x), 1);
      await commands.resetPointer();
      expect(events).toContain("dragstart");
      expect(events).not.toContain("drop");
      await expectPresses();
    }
  } finally {
    window.removeEventListener("mousemove", stall, true);
    await done();
  }
});

test("resetPointer ends a drag the page has only just heard start, before it takes hold", async (context) => {
  context.skip(server.browser !== "chromium", "CDP is Chromium only");
  const { events, at, expectPresses, done } = dragPage();
  try {
    await openSession();
    for (let round = 0; round < 8; round++) {
      events.length = 0;
      rawMouse("mouseMoved", at(20), 0);
      rawMouse("mousePressed", at(20), 1);
      for (const x of [30, 40, 60, 80]) rawMouse("mouseMoved", at(x), 1);
      await expect.poll(() => events, { interval: 1 }).toContain("dragstart");
      await commands.resetPointer();
      // Long enough for a drag that was still on its way to take hold.
      await frames(20);
      expect(events).not.toContain("drop");
      await expectPresses();
    }
  } finally {
    await done();
  }
});

test("resetPointer ends a drag whose frame has gone, so presses arrive in the frame after it", async () => {
  const { events, at, expectPresses, done } = dragPage();
  const old = document.createElement("iframe");
  old.style.cssText = "position:fixed;left:0;top:120px;width:300px;height:100px;border:0;";
  old.srcdoc = '<body style="margin:0"><div draggable="true" style="height:40px">Drag</div></body>';
  try {
    const loaded = new Promise((resolve) => old.addEventListener("load", resolve, { once: true }));
    document.body.append(old);
    await loaded;
    let dragged = false;
    old.contentWindow!.addEventListener("dragstart", () => (dragged = true));
    await commands.drag({ from: at(20, 140), to: at(80, 140), steps: 4, durationMs: 0, hold: true });
    await expect.poll(() => dragged).toBe(true);
    old.remove();
    await commands.resetPointer();
    await frames(2);
    expect(events).not.toContain("drop");
    await expectPresses();
  } finally {
    old.remove();
    await done();
  }
});

test("resetPointer sends the page no press, click or drag when nothing was left", async () => {
  const { events, done } = dragPage();
  try {
    // The mouse rests on the page, where a release sent before the mouse is moved off would reach it.
    await userEvent.hover(document.querySelector("[data-press-here]")!);
    await expect.poll(() => events).toContain("pointermove");
    await commands.resetPointer();
    await frames(2);
    expect(events.filter((type) => type !== "pointermove")).toEqual([]);
  } finally {
    await done();
  }
});

// The setup's hook, which runs it for every test. These two prove something only in this order,
// which Vitest keeps for the tests of one file unless shuffled.
test("a test leaves a drag open", async () => {
  const { events, at } = dragPage();
  await commands.drag({ from: at(20), to: at(80), steps: 4, durationMs: 0, hold: true });
  await expect.poll(() => events).toContain("dragstart");
  document.querySelector("[data-drag-here]")!.parentElement!.remove();
});

test("the next test's presses arrive after a drag was left open", async () => {
  const { expectPresses, done } = dragPage();
  try {
    await expectPresses();
  } finally {
    await done();
  }
});

test.skipIf(server.browser !== "chromium")("compositedLayers lists a layer for an element only while it has will-change: transform", async () => {
  const box = document.createElement("div");
  box.dataset.ouro = "layer-probe";
  box.style.cssText = "width:40px;height:30px;background:rgb(255,0,0)";
  document.body.append(box);
  try {
    const own = (layers: { element: string | null }[]) => layers.filter((layer) => layer.element === 'DIV[data-ouro="layer-probe"]');
    const before = await commands.compositedLayers();
    expect(own(before)).toEqual([]);
    box.style.willChange = "transform";
    const layered = await commands.compositedLayers();
    expect(own(layered)).toEqual([{ element: 'DIV[data-ouro="layer-probe"]', width: 40, height: 30 }]);
    expect(layered).toHaveLength(before.length + 1);
    box.style.willChange = "";
    expect(await commands.compositedLayers()).toHaveLength(before.length);
    // A page that holds still draws no frame of its own; the count still comes, the same each time.
    expect(await commands.compositedLayers()).toHaveLength(before.length);
  } finally {
    box.remove();
  }
});

test.skipIf(server.browser === "chromium")("compositedLayers throws outside Chromium", async () => {
  await expect(commands.compositedLayers()).rejects.toThrow("compositedLayers: CDP is Chromium only");
});
