import { useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Sheet, type SheetBaseProps } from "~/components/ouro/sheet/sheet";
import { act } from "~/lib/ouro/testing/act";
import { rotate } from "~/lib/ouro/testing/rotate";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

const DURATION_VARS = ["--ouro-duration-sheet", "--ouro-duration-column"] as const;
const setDuration = (value: string) => DURATION_VARS.forEach((name) => document.documentElement.style.setProperty(name, value));
const clearDuration = () => DURATION_VARS.forEach((name) => document.documentElement.style.removeProperty(name));

let root: Root | undefined;
const nodes: Element[] = [];
afterEach(async () => {
  await commands.touchStep({ type: "touchEnd" });
  clearDuration();
  await act(async () => root?.unmount());
  for (const node of nodes.splice(0)) node.remove();
  await rotate(390, 844);
});

const popup = () => document.querySelector<HTMLElement>('[data-ouro="sheet"]');

/** The sheet's translation in px, from its computed transform. */
function translation(element: HTMLElement): { x: number; y: number } {
  const matrix = new DOMMatrix(getComputedStyle(element).transform);
  return { x: matrix.m41, y: matrix.m42 };
}

/** Waits until the sheet stands still at rest: no animation, and two reads agree. */
async function settled() {
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const sheet = popup();
        if (!sheet || sheet.hasAttribute("data-starting-style")) return false;
        const { x, y } = translation(sheet);
        const still = Math.abs(x + y - last) < 0.01;
        last = x + y;
        return still && sheet.getAnimations().length === 0;
      },
      { interval: 50 },
    )
    .toBe(true);
}

/**
 * A sheet's entry and its way back to rest, where a test only waits for them, take this instead of
 * the theme's 500ms: each test then spends its time on the touches it checks, not on animations,
 * which take many times longer on a CI runner whose CPU is busy (browser (1/4), run 39776130394).
 */
const QUICK = "50ms";

type OpenProps = Partial<Omit<SheetBaseProps, "title" | "children">>;

function OpenSheet({ props, body }: { props: OpenProps; body: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Sheet title="Save to cookbook" open={open} onOpenChange={setOpen} {...props}>
      {body}
    </Sheet>
  );
}

/**
 * Renders the sheet open and waits for it to stand still. It opens by its own `open` state, not
 * a tap on a trigger: these tests are about what a finger does once it is open, and Playwright's
 * tap (`commands.tap`) first waits for the trigger to be visible, stable and hit, each a round
 * trip through Node: on a busy runner, seconds of the first test's 15.
 */
async function openSheet(props: OpenProps = {}, body: ReactNode = <p style={{ margin: 0, height: 320 }}>Pick a cookbook for this recipe.</p>) {
  const host = document.createElement("div");
  document.body.append(host);
  nodes.push(host);
  root = createRoot(host);
  setDuration(QUICK);
  await act(async () => root!.render(<OpenSheet props={props} body={body} />));
  await settled();
  clearDuration();
  return popup()!;
}

/** Where a finger takes the sheet by its header, outside the scrolling body. */
function grip(sheet: HTMLElement): [number, number] {
  const rect = sheet.getBoundingClientRect();
  return [rect.left + rect.width / 2, rect.top + 12];
}

/** A tap with no wait before it: touch input straight at the element's middle. Playwright's own tap first waits for the element to hold still. */
async function tapNow(element: Element) {
  const rect = element.getBoundingClientRect();
  await commands.touchStep({ type: "touchStart", x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  await commands.touchStep({ type: "touchEnd" });
}

/**
 * Stops the sheet where it stands, and resolves once it has stopped. `pause()` on a running
 * animation is itself pending: the animation runs on until the next frame, which takes the
 * hold time, so a read straight after `pause()` is a frame early (about 0.8px at 60 fps here,
 * and more on a slow runner, whose frames are longer). Waiting for `ready` reads where it stopped.
 */
async function freeze(sheet: HTMLElement) {
  const animations = sheet.getAnimations();
  for (const animation of animations) animation.pause();
  await Promise.all(animations.map((animation) => animation.ready));
}

/** The page's times of the touchmoves since the last touchstart: the `timeStamp`s Base UI reads. */
const moves: number[] = [];
addEventListener("touchstart", () => moves.splice(0), true);
addEventListener("touchmove", (event) => moves.push(event.timeStamp), true);

/**
 * Keeps the finger still until a lift reads as a finger at rest, by the times of the gesture's
 * own events, which Base UI's release reads: its last move is over 80ms old, so the release takes
 * no speed from it (`MAX_RELEASE_VELOCITY_AGE_MS` in Base UI's useSwipeDismiss), and the drag,
 * at most `distance` px from its first move, averages under 0.25px/ms, half the speed that flicks a
 * sheet away (`FAST_SWIPE_VELOCITY`). On a slow runner the moves are that slow already, and this
 * waits for nothing.
 */
async function restFinger(distance: number) {
  await expect
    .poll(() => {
      const now = performance.now();
      return now - (moves.at(-1) ?? -Infinity) > 100 && distance / (now - (moves[0] ?? -Infinity)) < 0.25;
    })
    .toBe(true);
}

/**
 * Drags the sheet by (dx, dy), lets go with a finger at rest, and stops its way back to
 * rest part-way: the sheet stands off its rest position, as it does for a moment after any
 * release. The settle is made long, and the page pauses it as its transition starts (`transitionrun`,
 * in the frame that starts it), so it stands near where the finger let go: a pause from the test
 * instead came after the lift's round trip and a poll, seconds into the settle on a busy runner,
 * by when the drawer's ease-out curve had carried it most of the way home (#1231).
 * Base UI counts from the first move it sees, and the second takes the sheet the rest of the
 * way: each step is a round trip into the page, which takes a second or more on a busy runner.
 * Returns where the sheet stands.
 */
async function releaseAndFreeze(sheet: HTMLElement, dx: number, dy: number, from = grip(sheet)) {
  setDuration("20s");
  const pauseAtStart = (event: Event) => {
    if (event.target !== sheet) return;
    for (const animation of sheet.getAnimations()) animation.pause();
  };
  const [x, y] = from;
  try {
    await commands.touchStep({ type: "touchStart", x, y });
    await commands.touchStep({ type: "touchMove", x: x + dx / 6, y: y + dy / 6 });
    await commands.touchStep({ type: "touchMove", x: x + dx, y: y + dy });
    await restFinger(Math.hypot(dx, dy));
    sheet.addEventListener("transitionrun", pauseAtStart);
  } finally {
    await commands.touchStep({ type: "touchEnd" });
  }
  await expect.poll(() => sheet.getAnimations().length).toBeGreaterThan(0);
  sheet.removeEventListener("transitionrun", pauseAtStart);
  await freeze(sheet);
  return translation(sheet);
}

describe("Sheet on a phone", () => {
  it("stays under the finger when it is caught on its way back to rest, and follows from there", async () => {
    const sheet = await openSheet();
    const frozen = (await releaseAndFreeze(sheet, 0, 120)).y;
    // Well off its rest position, where a jump to rest would show.
    expect(frozen).toBeGreaterThan(40);
    const [x, y] = grip(sheet);
    try {
      await commands.touchStep({ type: "touchStart", x, y });
      await act(async () => {});
      expect(sheet.hasAttribute("data-swiping")).toBe(true);
      expect(Math.abs(translation(sheet).y - frozen)).toBeLessThan(1);
      // Base UI counts from the first move it sees, 20px on, past Chromium's slop; from there the sheet follows 1:1.
      for (const step of [20, 40]) await commands.touchStep({ type: "touchMove", x, y: y + step });
      await expect.poll(() => Math.abs(translation(sheet).y - (frozen + 20))).toBeLessThan(1);
      await restFinger(40);
    } finally {
      setDuration(QUICK);
      await commands.touchStep({ type: "touchEnd" });
    }
    // Let go, it comes to rest where it belongs.
    await settled();
    expect(Math.abs(translation(sheet).y)).toBeLessThan(0.5);
  });

  it("does not jump when a finger comes down on it while it is still opening", async () => {
    setDuration("20s");
    const host = document.createElement("div");
    document.body.append(host);
    nodes.push(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
          <p style={{ margin: 0, height: 320 }}>Pick a cookbook for this recipe.</p>
        </Sheet>,
      ),
    );
    await tapNow(host.querySelector('[data-ouro="button"]')!);
    await expect.poll(() => (popup()?.getAnimations().length ?? 0) > 0 && !popup()!.hasAttribute("data-starting-style")).toBe(true);
    const sheet = popup()!;
    await freeze(sheet);
    const frozen = translation(sheet).y;
    expect(frozen).toBeGreaterThan(40);
    const [x, y] = grip(sheet);
    try {
      await commands.touchStep({ type: "touchStart", x, y });
      await act(async () => {});
      // Base UI starts no drag before the sheet is open. Drag or not, the sheet stays where it was.
      expect(Math.abs(translation(sheet).y - frozen)).toBeLessThan(1);
      await commands.touchStep({ type: "touchMove", x, y: y + 10 });
      await commands.touchStep({ type: "touchMove", x, y: y + 20 });
      expect(translation(sheet).y).toBeGreaterThanOrEqual(frozen - 1);
    } finally {
      clearDuration();
      await commands.touchStep({ type: "touchEnd" });
    }
  });

  it("stays under the finger when a sheet with snap points is caught on its way back to one", async () => {
    const sheet = await openSheet({ snapPoints: [0.5, 1] });
    const snap = translation(sheet).y;
    expect(snap).toBeGreaterThan(200);
    const frozen = (await releaseAndFreeze(sheet, 0, 120)).y;
    expect(frozen - snap).toBeGreaterThan(40);
    const [x, y] = grip(sheet);
    try {
      await commands.touchStep({ type: "touchStart", x, y });
      await act(async () => {});
      expect(Math.abs(translation(sheet).y - frozen)).toBeLessThan(1);
      for (const step of [20, 40]) await commands.touchStep({ type: "touchMove", x, y: y + step });
      await expect.poll(() => Math.abs(translation(sheet).y - (frozen + 20))).toBeLessThan(1);
      await restFinger(40);
    } finally {
      setDuration(QUICK);
      await commands.touchStep({ type: "touchEnd" });
    }
    await settled();
    expect(Math.abs(translation(sheet).y - snap)).toBeLessThan(0.5);
  });

  it("stays under the finger when a side sheet is caught on its way back to rest", async () => {
    const sheet = await openSheet({ side: "right" });
    const frozen = (await releaseAndFreeze(sheet, 110, 0)).x;
    // Side sheets read --ouro-duration-column, so releaseAndFreeze must slow it too (not just --ouro-duration-sheet, #5429).
    expect(sheet.getAnimations()[0]?.effect?.getTiming().duration).toBe(20_000);
    expect(frozen).toBeGreaterThan(40);
    const [x, y] = grip(sheet);
    try {
      await commands.touchStep({ type: "touchStart", x, y });
      await act(async () => {});
      expect(Math.abs(translation(sheet).x - frozen)).toBeLessThan(1);
      for (const step of [20, 40]) await commands.touchStep({ type: "touchMove", x: x + step, y });
      await expect.poll(() => Math.abs(translation(sheet).x - (frozen + 20))).toBeLessThan(1);
      await restFinger(40);
    } finally {
      setDuration(QUICK);
      await commands.touchStep({ type: "touchEnd" });
    }
    await settled();
    expect(Math.abs(translation(sheet).x)).toBeLessThan(0.5);
  });

  it("stays under a finger that catches it by its scrolling body, where the drag starts with the first move", async () => {
    const sheet = await openSheet({}, <div style={{ height: 2000 }}>A long list of cookbooks.</div>);
    const body = sheet.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    const frozen = (await releaseAndFreeze(sheet, 0, 120)).y;
    expect(frozen).toBeGreaterThan(40);
    const rect = body.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + 80;
    try {
      // The body is at its top, so a pull down drags the sheet, but only once the finger moves.
      await commands.touchStep({ type: "touchStart", x, y });
      await act(async () => {});
      expect(sheet.hasAttribute("data-swiping")).toBe(false);
      for (const step of [10, 20]) await commands.touchStep({ type: "touchMove", x, y: y + step });
      await expect.poll(() => sheet.hasAttribute("data-swiping")).toBe(true);
      // Counted from where the finger came down: the sheet is 20px on from where it was caught.
      await expect.poll(() => Math.abs(translation(sheet).y - (frozen + 20))).toBeLessThan(1);
      await commands.touchStep({ type: "touchMove", x, y: y + 30 });
      await expect.poll(() => Math.abs(translation(sheet).y - (frozen + 30))).toBeLessThan(1);
      await restFinger(30);
    } finally {
      setDuration(QUICK);
      await commands.touchStep({ type: "touchEnd" });
    }
    await settled();
    expect(Math.abs(translation(sheet).y)).toBeLessThan(0.5);
    expect(body.scrollTop).toBe(0);
  });

  it("gets the click of a tap made right after a flick that does not dismiss it", async () => {
    const save = vi.fn();
    const sheet = await openSheet({}, <Button onClick={save}>Save here</Button>);
    const button = sheet.querySelector('[data-ouro-sheet-content] [data-ouro="button"]')!;
    let clicks = 0;
    const count = () => clicks++;
    sheet.addEventListener("click", count);
    const [x, y] = grip(sheet);
    // A fast flick up: the sheet stretches and comes back. Chromium would start a fling when a
    // fast swipe ends, although nothing scrolls, and the tap that stops a fling gets no click.
    await commands.touchDrag({ from: [x, y], to: [x, y - 120], steps: 10, durationMs: 100 });
    expect(popup()).toBe(sheet);
    // The tap follows at once, on the button, while the sheet is still on its way back. The
    // sheet stays under the finger for the tap, so the click lands on the button. Where the
    // button is and the touch that lands there are two round trips apart, and the settle would
    // carry the button out from under that touch on a slow runner: it is held still for the tap,
    // as a finger already on it holds it, and goes on after.
    const settling = sheet.getAnimations();
    await freeze(sheet);
    await tapNow(button);
    await expect.poll(() => clicks).toBe(1);
    for (const animation of settling) animation.play();
    expect(save).toHaveBeenCalledTimes(1);
    expect(popup()).toBe(sheet);
    // At rest, the button is where the finger finds it.
    await settled();
    await tapNow(button);
    await expect.poll(() => save.mock.calls.length).toBe(2);
    expect(clicks).toBe(2);
  });

  it("lets a tap on a non-focusable composite option within 16px of an input select the option without stealing focus (#5022)", async () => {
    const picked: string[] = [];
    const sheet = await openSheet(
      {},
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <input type="text" aria-label="Filter items" style={{ height: 36 }} />
        <div role="listbox" aria-label="Items">
          <div role="option" aria-selected={false} onClick={() => picked.push("bare")} style={{ height: 44, display: "flex", alignItems: "center" }}>
            <span>Add custom value</span>
          </div>
          <div role="option" tabIndex={-1} aria-selected={false} onClick={() => picked.push("neg")} style={{ height: 44, display: "flex", alignItems: "center" }}>
            <span>Second option</span>
          </div>
        </div>
      </div>,
    );
    const input = sheet.querySelector<HTMLInputElement>('input[aria-label="Filter items"]')!;
    const [bare, neg] = sheet.querySelectorAll<HTMLElement>('[role="option"]') as unknown as [HTMLElement, HTMLElement];
    const bareRect = bare.getBoundingClientRect();
    // Tap 2px inside the first option's top edge, well inside Base UI's 16px input hit slop.
    await commands.touchStep({ type: "touchStart", x: bareRect.left + bareRect.width / 2, y: bareRect.top + 2 });
    await commands.touchStep({ type: "touchEnd" });
    await expect.poll(() => picked).toEqual(["bare"]);
    expect(document.activeElement).not.toBe(input);
    expect(bare.getAttribute("tabindex")).toBeNull();

    // A composite option with tabIndex={-1} keeps its tabindex and receives its tap too.
    const negRect = neg.getBoundingClientRect();
    await commands.touchStep({ type: "touchStart", x: negRect.left + negRect.width / 2, y: negRect.top + 2 });
    await commands.touchStep({ type: "touchEnd" });
    await expect.poll(() => picked).toEqual(["bare", "neg"]);
    expect(neg.getAttribute("tabindex")).toBe("-1");

    // Tapping empty whitespace 4px below the input still uses Base UI's hit slop to focus the input.
    const inputRect = input.getBoundingClientRect();
    await commands.touchStep({ type: "touchStart", x: inputRect.left + inputRect.width / 2, y: inputRect.bottom + 2 });
    await commands.touchStep({ type: "touchEnd" });
    await expect.poll(() => document.activeElement).toBe(input);
  });
});
