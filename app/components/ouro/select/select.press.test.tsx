import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { Select } from "~/components/ouro/select/select";
import { act } from "~/lib/ouro/testing/act";

// A mouse press on a closed Select, between the press and the list: Base UI opens the list from the animation frame after
// the press, and Select waits one task more, so that frame paints the trigger pressed (#7100).

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

const courses = [
  { value: "starter", label: "Starter" },
  { value: "main", label: "Main" },
  { value: "dessert", label: "Dessert" },
];

async function render(props: { onValueChange?: (value: string | null) => void; disabledReason?: string | undefined } = {}) {
  host = document.createElement("div");
  host.style.padding = "24px";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Select label="Course" options={courses} {...props} />));
  return host.querySelector<HTMLElement>('[role="combobox"]')!;
}

const TRIGGER = '[data-ouro-control="select"][data-ouro-part="trigger"]';
const popup = () => document.querySelector<HTMLElement>('[data-ouro="select-popup"]');
const isOpen = (trigger: HTMLElement) => trigger.getAttribute("aria-expanded") === "true";
const drawnOpen = () => Boolean(popup()?.hasAttribute("data-open") && !popup()!.hasAttribute("data-starting-style") && popup()!.getAnimations().length === 0);
/** Long enough for an open to be drawn, had one been asked for: two frames, and the task after them. */
const drawn = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))));

const mouse = { bubbles: true, cancelable: true, button: 0, detail: 1 };
const pointer = { ...mouse, pointerType: "mouse", pointerId: 1, isPrimary: true, width: 1, height: 1, pressure: 0.5 };

/** Sends a mouse press's events to the trigger, and resolves in the frame Base UI opens the list from, before the task Select opens it in. */
function pressAndWaitForItsFrame(trigger: HTMLElement): Promise<void> {
  trigger.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  trigger.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
  // Asked for after Base UI's own frame, so it runs after it, in the same frame.
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Sends a release's events to an element. */
function release(target: Element, at: { clientX: number; clientY: number }) {
  target.dispatchEvent(new PointerEvent("pointerup", { ...pointer, ...at, buttons: 0 }));
  target.dispatchEvent(new MouseEvent("mouseup", { ...mouse, ...at, buttons: 0 }));
}

const middle = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { clientX: left + width / 2, clientY: top + height / 2 };
};

describe("Select between a mouse press and its list", () => {
  // The list is in the page, hidden, from the first press on, so a later press is a different case.
  for (const press of ["first", "second"]) {
    it(`draws the trigger pressed in the frame before the one that has the list, on the ${press} press`, async () => {
      const trigger = await render();
      if (press === "second") {
        await userEvent.click(trigger);
        await expect.poll(drawnOpen).toBe(true);
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => isOpen(trigger) || popup()?.checkVisibility()).toBeFalsy();
        await drawn();
      }
      const rest = getComputedStyle(trigger).backgroundColor;
      const frame = new Promise<{ background: string; expanded: boolean; fading: boolean }>((resolve) => {
        const inFrame = () =>
          requestAnimationFrame(() => {
            // React commits what the frame's own callbacks asked for in a microtask, so read after it, still before the paint.
            queueMicrotask(() => {
              const background = getComputedStyle(trigger).backgroundColor;
              // WebKit can drop :active once the list opens over the trigger, so all of it is read in this frame.
              const fading = trigger.getAnimations().some((entry) => (entry as CSSTransition).transitionProperty === "background-color");
              resolve({ background, expanded: isOpen(trigger), fading });
            });
          });
        window.addEventListener("mousedown", inFrame, { once: true });
      });
      await commands.pointerPress({ selector: TRIGGER, action: "down" });
      try {
        const { background, expanded, fading } = await frame;
        expect(expanded).toBe(false);
        // The pressed colour is whole on its first frame, not on its way there.
        expect(fading).toBe(false);
        expect(background).not.toBe(rest);
        await expect.poll(() => isOpen(trigger)).toBe(true);
      } finally {
        await commands.pointerPress({ action: "up" });
      }
    });
  }

  it("asks for the list's task ahead of the page's other work, where the browser can order tasks", async () => {
    const postTask = vi.fn((task: () => void) => Promise.resolve().then(task));
    vi.stubGlobal("scheduler", { postTask });
    try {
      const trigger = await render();
      await pressAndWaitForItsFrame(trigger);
      await expect.poll(drawnOpen).toBe(true);
      expect(postTask.mock.calls).toEqual([[expect.any(Function), { priority: "user-blocking" }]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens after its frame in a browser without scheduler.postTask", async () => {
    vi.stubGlobal("scheduler", undefined);
    try {
      const trigger = await render();
      await pressAndWaitForItsFrame(trigger);
      expect(isOpen(trigger)).toBe(false);
      await expect.poll(drawnOpen).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens and stays open when the press is let go before the list opens", async () => {
    const trigger = await render();
    await pressAndWaitForItsFrame(trigger);
    expect(isOpen(trigger)).toBe(false);
    release(trigger, middle(trigger));
    trigger.dispatchEvent(new PointerEvent("click", { ...pointer, ...middle(trigger) }));
    await expect.poll(drawnOpen).toBe(true);
    expect(isOpen(trigger)).toBe(true);
  });

  it("never opens when the press is let go away from it before the list opens", async () => {
    const trigger = await render();
    await pressAndWaitForItsFrame(trigger);
    expect(isOpen(trigger)).toBe(false);
    release(document.body, { clientX: innerWidth - 1, clientY: innerHeight - 1 });
    await drawn();
    expect(isOpen(trigger)).toBe(false);
    // And the next press opens it, as any press does.
    await userEvent.click(trigger);
    await expect.poll(drawnOpen).toBe(true);
  });

  it("chooses the option a held press is dragged to and let go over", async () => {
    const onValueChange = vi.fn();
    const trigger = await render({ onValueChange });
    await pressAndWaitForItsFrame(trigger);
    await expect.poll(drawnOpen).toBe(true);
    const main = [...popup()!.querySelectorAll('[role="option"]')].find((entry) => entry.textContent === "Main")!;
    main.dispatchEvent(new PointerEvent("pointermove", { ...pointer, ...middle(main), buttons: 1, movementY: 20 }));
    main.dispatchEvent(new MouseEvent("mousemove", { ...mouse, ...middle(main), buttons: 1, movementY: 20 }));
    await expect.poll(() => main.hasAttribute("data-highlighted")).toBe(true);
    release(main, middle(main));
    await expect.poll(() => trigger.textContent).toBe("Main");
    expect(onValueChange.mock.calls).toEqual([["main"]]);
    expect(isOpen(trigger)).toBe(false);
  });

  it("opens while a key's or a screen reader's press is still being handled, as Base UI does", async () => {
    const trigger = await render();
    await act(async () => {
      // A screen reader's press: no pressure and no size.
      trigger.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, width: 0, height: 0, pressure: 0, detail: 0 }));
      trigger.dispatchEvent(new MouseEvent("mousedown", { ...mouse, detail: 0 }));
      await Promise.resolve();
      expect(isOpen(trigger)).toBe(true);
    });
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => isOpen(trigger)).toBe(false);
    await expect.poll(() => document.activeElement).toBe(trigger);
    let afterKey: boolean | undefined;
    window.addEventListener("keydown", () => queueMicrotask(() => (afterKey = isOpen(trigger))), { once: true });
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => afterKey).toBe(true);
  });

  it("never opens a Select that says why it is off, by mouse or by key", async () => {
    const trigger = await render({ disabledReason: "Pick a table first" });
    await pressAndWaitForItsFrame(trigger);
    await drawn();
    expect(isOpen(trigger)).toBe(false);
    trigger.focus();
    for (const key of ["{ArrowDown}", "{ArrowUp}", "{Enter}", " "]) {
      await userEvent.keyboard(key);
      await drawn();
      expect(isOpen(trigger), key).toBe(false);
    }
  });

  it("still closes a list that was open when the Select was turned off with a reason", async () => {
    const trigger = await render({ disabledReason: undefined });
    await userEvent.click(trigger);
    await expect.poll(drawnOpen).toBe(true);
    await act(async () => root!.render(<Select label="Course" options={courses} disabledReason="Pick a table first" />));
    expect(isOpen(trigger)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => isOpen(trigger)).toBe(false);
  });
});
