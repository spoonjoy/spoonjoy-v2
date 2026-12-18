import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { commands } from "vitest/browser";
import { act } from "~/lib/ouro/testing/act";
import { Button } from "~/components/ouro/button/button";
import { Popover } from "~/components/ouro/popover/popover";
import { loadSheet } from "~/components/ouro/sheet/sheet-loader";
import { rotate } from "~/lib/ouro/testing/rotate";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

let root: Root | undefined;
const nodes: Element[] = [];
afterEach(async () => {
  await act(() => root?.unmount());
  for (const node of nodes.splice(0)) node.remove();
  await rotate(390, 844);
});

const popup = () => document.querySelector<HTMLElement>("[data-ouro-presentation]");
const TRIGGER = '[data-ouro="button"]';

async function mount(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "120px 16px";
  document.body.append(host);
  nodes.push(host);
  root = createRoot(host);
  await act(() => root!.render(node));
}

/** Waits for the open popup's entrance, then for the initial focus to land in it. */
async function opened() {
  await expect
    .poll(() => {
      const element = popup();
      return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
    })
    .toBe(true);
  await expect.poll(() => popup()!.contains(document.activeElement)).toBe(true);
  return popup()!;
}

describe("Popover on a phone", () => {
  // Module state lasts for the file: the first call to `loadSheet` decides how the sheet's code arrives, so this test runs first.
  it("shows the trigger busy while a tap waits for the sheet's code, then opens as a sheet that slides in when it arrives", async () => {
    let arrive!: () => void;
    const held = new Promise<void>((resolve) => (arrive = resolve));
    const loading = loadSheet(async () => {
      await held;
      return import("~/components/ouro/sheet/sheet-lazy");
    });
    await mount(
      <Popover title="Filters" presentation="auto" trigger={<Button>Filters</Button>}>
        <div>List</div>
      </Popover>,
    );
    await commands.tap(TRIGGER);
    await expect.poll(() => document.querySelector(TRIGGER)!.getAttribute("aria-busy")).toBe("true");
    expect(popup()).toBeNull();
    // A resting button draws no wash layer, so a drawn one is the pressed look.
    await expect.poll(() => getComputedStyle(document.querySelector(TRIGGER)!).backgroundImage).not.toBe("none");
    // Whether the sheet had its starting style each time it changed: mounted open, it would first draw at rest, with no entrance.
    const starts: boolean[] = [];
    const watch = new MutationObserver(() => {
      const sheet = document.querySelector('[data-ouro="sheet"]');
      if (sheet) starts.push(sheet.hasAttribute("data-starting-style"));
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-starting-style"] });
    arrive();
    await act(() => loading);
    const element = await opened();
    watch.disconnect();
    expect(starts[0]).toBe(true);
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(document.querySelector(TRIGGER)!.hasAttribute("aria-busy")).toBe(false);
  });

  it("opens as a bottom sheet from a tap with presentation auto, and the sheet scrolls without closing", async () => {
    // Alone, this is the first call: the sheet's code must be here before the tap, or the popup opens in its popover form.
    await loadSheet();
    await mount(
      <Popover title="Filters" presentation="auto" trigger={<Button>Filters</Button>}>
        <div style={{ height: 2000 }}>Long list</div>
      </Popover>,
    );
    await commands.tap(TRIGGER);
    const element = await opened();
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(Math.round(element.getBoundingClientRect().bottom)).toBe(innerHeight);
    const content = element.querySelector<HTMLElement>("[data-ouro-sheet-content]") ?? element;
    content.scrollTop = 400;
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(popup()).toBe(element);
  });

  it("stays a popover beside the trigger by default, and focuses the popup, not its input, after a tap", async () => {
    await mount(
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    await commands.tap(TRIGGER);
    const element = await opened();
    expect(element.getAttribute("data-ouro-presentation")).toBe("popover");
    expect(document.activeElement).toBe(element);
    // Fits the phone with 8px to spare at the edges.
    const box = element.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(8);
    expect(box.right).toBeLessThanOrEqual(innerWidth - 8);
  });

  it("closes from a tap outside, and the button under the tap gets no click", async () => {
    await mount(
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        Body
      </Popover>,
    );
    // On the page before the popover opens: Base UI ignores presses on elements added after it.
    const outside = document.createElement("button");
    Object.assign(outside.style, { position: "fixed", left: "0", bottom: "0", width: "100%", height: "80px" });
    outside.id = "outside";
    outside.setAttribute("data-test-harness", "");
    let clicks = 0;
    outside.addEventListener("click", () => clicks++);
    document.body.append(outside);
    nodes.push(outside);
    const box = outside.getBoundingClientRect();
    // A tap at a point: the open popover covers the button, so a tap on it by selector would wait for it forever.
    const tapOutside = () => commands.touchDrag({ from: [box.left + 40, box.top + 40], to: [box.left + 40, box.top + 40], steps: 1, durationMs: 50 });
    // The positive control: with the popover closed, the tap reaches the button.
    await tapOutside();
    await expect.poll(() => clicks).toBe(1);
    await commands.tap(TRIGGER);
    await opened();
    await tapOutside();
    await expect.poll(() => popup()).toBeNull();
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(clicks).toBe(1);
  });
});
