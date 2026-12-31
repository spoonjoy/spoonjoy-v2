import { createRef, StrictMode, useRef, useState, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import { Popover, type PopoverProps } from "~/components/ouro/popover/popover";
import {
  PopoverClose,
  PopoverDescription,
  PopoverPopup,
  PopoverPortal,
  PopoverPositioner,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ouro/popover/popover-parts";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { act } from "~/lib/ouro/testing/act";
import { contrastRatio } from "~/lib/ouro/testing/color";
import { pressDuringScroll } from "~/lib/ouro/testing/press";
import { pressTab } from "~/lib/ouro/testing/tab";
import { expectFirstFramesInPlace, placeFarBelow, recordPopupFrames } from "~/lib/ouro/testing/popup-frames";

/** Whether the element is what a press at its centre would reach. */
const onTop = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
};

// Runs in Chromium and WebKit.

const FIX = "Pass trigger={<Button>…</Button>} for an uncontrolled popover, or open and onOpenChange to control it.";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "200px 400px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, rerender: (next: ReactNode) => act(async () => root.render(next)) };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await page.viewport(1280, 800);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const warnings = () => warn.mock.calls.map((call: unknown[]) => call[0]);
const popup = () => document.querySelector<HTMLElement>("[data-ouro-presentation]");
const popoverPopup = () => document.querySelector<HTMLElement>('[data-ouro="popover"]');
const trigger = () => document.querySelector<HTMLElement>('[data-ouro="button"]')!;
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Whether the popup's entrance has finished: out of its starting style, with every current
 * animation in a terminal playState. A browser can report "finished" a tick before it drops
 * that animation from getAnimations(); under load that bookkeeping step can lag far more than
 * the animation itself took, so the terminal playState is the signal to trust, not the list.
 */
function entranceDone(element: HTMLElement | null) {
  return Boolean(
    element &&
      !element.hasAttribute("data-starting-style") &&
      element.getAnimations().every((animation) => animation.playState === "finished" || animation.playState === "idle"),
  );
}

/** Waits until the open popup has finished its entrance, with its place settled. */
async function settled() {
  await expect.poll(() => entranceDone(popup()), { interval: 50 }).toBe(true);
  // playState can turn "finished" a frame before the entrance transform snaps to its end
  // value; read the popup's place once two frame-apart reads agree, as Tooltip's settle does.
  const place = () => JSON.stringify(popup()?.getBoundingClientRect());
  let rest = place();
  await expect
    .poll(async () => {
      await nextFrame();
      const now = place();
      const same = now === rest;
      rest = now;
      return same;
    })
    .toBe(true);
}

async function openUncontrolled(props: Partial<PopoverProps> = {}) {
  await render(
    <Popover title="Share recipe" trigger={<Button>Share</Button>} {...(props as object)}>
      {props.children ?? <input aria-label="Link" />}
    </Popover>,
  );
  await userEvent.click(trigger());
  await settled();
  return popup()!;
}

describe("Popover", () => {
  it("keeps its fixed sizes at a compact --spacing: an 18rem panel", async () => {
    // Layout width does not depend on the entrance, so this test need not wait for it.
    await render(
      <Popover title="Share recipe" presentation="popover" trigger={<Button>Share</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    await userEvent.click(trigger());
    await expect.poll(() => popup()).not.toBeNull();
    const panel = popup()!;
    const width = () => parseFloat(getComputedStyle(panel).width);
    expect(width()).toBeCloseTo(288);
    panel.style.setProperty("--spacing", "0.2rem");
    expect(width()).toBeCloseTo(288);
  });

  it("draws no description part, and describes nothing, when it has none", async () => {
    const element = await openUncontrolled({});
    expect(element.querySelector("[data-ouro-popover-description]")).toBeNull();
    expect(element.getAttribute("aria-describedby")).toBeNull();
  });

  it("fills a fixed-height popup with its content when there is no description", async () => {
    const element = await openUncontrolled({ className: "h-60" });
    const body = element.querySelector<HTMLElement>('[data-slot="popover-body"]')!.getBoundingClientRect();
    const bottom = element.getBoundingClientRect().bottom - parseFloat(getComputedStyle(element).paddingBottom);
    expect(body.bottom).toBeCloseTo(bottom, 0);
  });

  it("opens below its trigger as a dialog named by its title", async () => {
    const element = await openUncontrolled({ description: "Anyone with the link can view it." });
    await expect.element(page.getByRole("dialog", { name: "Share recipe" })).toBeVisible();
    expect(element.getAttribute("data-ouro")).toBe("popover");
    expect(element.getAttribute("data-ouro-presentation")).toBe("popover");
    expect(element.getAttribute("aria-describedby")).toBe(document.querySelector("[data-ouro-popover-description]")!.id);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    const box = element.getBoundingClientRect();
    const anchor = trigger().getBoundingClientRect();
    expect(Math.round(box.top - anchor.bottom)).toBe(8);
    expect(Math.abs(box.left + box.width / 2 - (anchor.left + anchor.width / 2))).toBeLessThanOrEqual(1);
    // No dimmed backdrop: the page behind it stays in view.
    expect(document.querySelector('[data-ouro="dialog-backdrop"], [data-ouro="sheet-backdrop"]')).toBeNull();
  });

  it.each([false, true])("places the description before the content with hideTitle=%s", async (hideTitle) => {
    const element = await openUncontrolled({ hideTitle, description: "Anyone can view this." });
    const title = element.querySelector<HTMLElement>("[data-ouro-popover-title]")!.getBoundingClientRect();
    const description = element.querySelector<HTMLElement>("[data-ouro-popover-description]")!.getBoundingClientRect();
    const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!.getBoundingClientRect();
    const input = element.querySelector<HTMLInputElement>("input")!.getBoundingClientRect();
    if (!hideTitle) expect(description.top - Math.max(title.bottom, close.bottom)).toBeCloseTo(8, 0);
    expect(input.top - Math.max(description.bottom, hideTitle ? close.bottom : 0)).toBeCloseTo(8, 0);
  });

  it.each([
    ["top", "start"],
    ["right", "end"],
    ["left", "center"],
  ] as const)("sits on side %s, aligned %s", async (side, align) => {
    // Own the surface size: native pixel snapping can shift fractional content by half a pixel.
    const element = await openUncontrolled({ side, align, className: "h-[96px]" });
    const box = element.getBoundingClientRect();
    const anchor = trigger().getBoundingClientRect();
    expect(box.height).toBe(96);
    expect(warn).not.toHaveBeenCalled();
    if (side === "top") expect(Math.round(anchor.top - box.bottom)).toBe(8);
    if (side === "right") expect(Math.round(box.left - anchor.right)).toBe(8);
    if (side === "left") expect(Math.round(anchor.left - box.right)).toBe(8);
    if (align === "start") expect(Math.round(box.left)).toBe(Math.round(anchor.left));
    if (align === "end") expect(Math.round(box.bottom)).toBe(Math.round(anchor.bottom));
    if (align === "center") expect(Math.abs(box.top + box.height / 2 - (anchor.top + anchor.height / 2))).toBeLessThanOrEqual(1);
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    await openUncontrolled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes from an outside press, and the trigger toggles it", async () => {
    await openUncontrolled();
    await userEvent.click(document.body, { position: { x: 5, y: 5 } });
    await expect.poll(() => popup()).toBeNull();
    await userEvent.click(trigger());
    await expect.poll(() => popup()).not.toBeNull();
    await userEvent.click(trigger());
    await expect.poll(() => popup()).toBeNull();
  });

  it("has a close button for screen readers, hidden until it has keyboard focus, labelled by closeLabel", async () => {
    const element = await openUncontrolled({ closeLabel: "Done" });
    const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
    expect(close.textContent).toBe("Done");
    expect(getComputedStyle(close).opacity).toBe("0");
    expect(getComputedStyle(close).pointerEvents).toBe("none");
    // Focus starts on the first control; Tab reaches the close button last.
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Link");
    await pressTab();
    expect(document.activeElement).toBe(close);
    await expect.poll(() => getComputedStyle(close).opacity).toBe("1");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => popup()).toBeNull();
  });

  it("keeps Tab and Shift+Tab inside a modal popover, past its last and first control", async () => {
    const element = await openUncontrolled();
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Link");
    for (let press = 0; press < 6; press++) {
      await pressTab();
      await expect.poll(() => element.contains(document.activeElement) && !document.activeElement?.hasAttribute("data-type")).toBe(true);
    }
    for (let press = 0; press < 6; press++) {
      await pressTab({ shift: true });
      await expect.poll(() => element.contains(document.activeElement) && !document.activeElement?.hasAttribute("data-type")).toBe(true);
    }
  });

  it("marks a modal popover with data-ouro-modal", async () => {
    expect((await openUncontrolled()).getAttribute("data-ouro-modal")).toBe("");
  });

  it("leaves a popover that is not modal without data-ouro-modal", async () => {
    expect((await openUncontrolled({ modal: false })).hasAttribute("data-ouro-modal")).toBe(false);
  });

  it("labels the close button Close by default", async () => {
    const element = await openUncontrolled();
    expect(element.querySelector("[data-ouro-popover-close]")!.textContent).toBe("Close");
  });

  it("keeps the hidden close label on one line until it receives focus", async () => {
    const element = await openUncontrolled({ hideTitle: true });
    const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
    const range = document.createRange();
    range.selectNodeContents(close);
    const lines = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
    expect(new Set(lines.map((rect) => rect.top)).size).toBe(1);
  });

  it("keeps the content in place when the close button gains focus beside the title", async () => {
    const element = await openUncontrolled({ closeLabel: "Close this detailed panel" });
    const content = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
    const measure = () => {
      const frame = element.getBoundingClientRect();
      const body = content.getBoundingClientRect();
      return [frame.height, body.top - frame.top, body.left - frame.left, body.width];
    };
    const before = measure();
    const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
    await userEvent.keyboard("{ArrowRight}");
    await act(async () => close.focus({ preventScroll: true, focusVisible: true } as FocusOptions));
    expect(close.matches(":focus-visible")).toBe(true);
    measure().forEach((value, index) => expect(value).toBeCloseTo(before[index]!, 1));
  });

  it("shows a clear close button after the content when there is no visible header", async () => {
    const element = await openUncontrolled({ hideTitle: true, className: "p-1", closeLabel: "Close this detailed panel" });
    const content = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
    const before = content.getBoundingClientRect().top - element.getBoundingClientRect().top;
    const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
    await userEvent.keyboard("{ArrowRight}");
    await act(async () => close.focus({ preventScroll: true, focusVisible: true } as FocusOptions));
    expect(close.matches(":focus-visible")).toBe(true);
    const frame = element.getBoundingClientRect();
    const body = content.getBoundingClientRect();
    const button = close.getBoundingClientRect();
    const style = getComputedStyle(close);
    const ringOutset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    expect(body.top - frame.top).toBeCloseTo(before, 1);
    expect(button.top - body.bottom).toBeGreaterThanOrEqual(ringOutset);
    expect(frame.bottom - button.bottom).toBeGreaterThanOrEqual(ringOutset);
    expect(frame.right - button.right).toBeGreaterThanOrEqual(ringOutset);
  });

  it.each(["ltr", "rtl"] as const)("keeps the focused close button beside the title and clear of the popup in %s", async (direction) => {
    const root = document.documentElement;
    const gap = root.style.getPropertyValue("--ouro-gap-min");
    const dir = root.getAttribute("dir");
    root.style.setProperty("--ouro-gap-min", "12px");
    root.setAttribute("dir", direction);
    try {
      const element = await openUncontrolled({ className: "p-1", title: "Share a recipe with everyone" });
      const restHeight = element.getBoundingClientRect().height;
      const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
      await userEvent.keyboard("{ArrowRight}");
      await act(async () => close.focus({ preventScroll: true, focusVisible: true } as FocusOptions));
      expect(close.matches(":focus-visible")).toBe(true);
      expect(getComputedStyle(close).outlineStyle).toBe("solid");
      const frame = element.getBoundingClientRect();
      const button = close.getBoundingClientRect();
      const title = element.querySelector<HTMLElement>("[data-ouro-popover-title]")!.getBoundingClientRect();
      const scroller = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
      const content = scroller.getBoundingClientRect();
      const contentStyle = getComputedStyle(scroller);
      const style = getComputedStyle(close);
      const ringOutset = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
      expect(ringOutset).toBeGreaterThanOrEqual(4);
      expect(button.top - frame.top - ringOutset).toBeGreaterThanOrEqual(11.9);
      expect(direction === "ltr" ? frame.right - button.right : button.left - frame.left).toBeGreaterThanOrEqual(ringOutset);
      expect(direction === "ltr" ? button.right : button.left).toBeCloseTo(
        direction === "ltr" ? content.right - parseFloat(contentStyle.paddingRight) : content.left + parseFloat(contentStyle.paddingLeft), 0,
      );
      expect(direction === "ltr" ? button.left - title.right : title.left - button.right).toBeGreaterThanOrEqual(4);
      expect(Math.abs((button.top + button.bottom - title.top - title.bottom) / 2)).toBeLessThanOrEqual(1);
      expect(content.top + parseFloat(contentStyle.paddingTop) - button.bottom).toBeGreaterThanOrEqual(4);
      expect(frame.height - restHeight).toBeLessThanOrEqual(24);
    } finally {
      if (gap) root.style.setProperty("--ouro-gap-min", gap);
      else root.style.removeProperty("--ouro-gap-min");
      if (dir === null) root.removeAttribute("dir");
      else root.setAttribute("dir", dir);
    }
  });

  it.each([
    [false, "ltr"], [false, "rtl"], [true, "ltr"], [true, "rtl"],
  ] as const)("keeps a long close label in a narrow popup, hidden title %s and direction %s", async (hideTitle, direction) => {
    const root = document.documentElement;
    const dir = root.getAttribute("dir");
    root.setAttribute("dir", direction);
    try {
      const element = await openUncontrolled({
        className: hideTitle ? "p-0" : "p-1",
        hideTitle,
        title: "AnExceptionallyLongUnbrokenPopoverTitle",
        closeLabel: "Close this detailed panel and return to the previous screen",
      });
      element.style.width = "192px";
      element.style.setProperty("--ouro-gap-min", "12px");
      const input = element.querySelector<HTMLInputElement>("input")!;
      const close = element.querySelector<HTMLElement>("[data-ouro-popover-close]")!;
      await act(async () => input.focus());
      await pressTab();
      expect(document.activeElement).toBe(close);
      const frame = element.getBoundingClientRect();
      const button = close.getBoundingClientRect();
      const content = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!.getBoundingClientRect();
      expect(button.left).toBeGreaterThanOrEqual(frame.left);
      expect(button.right).toBeLessThanOrEqual(frame.right);
      if (hideTitle) {
        expect(button.top).toBeGreaterThan(content.bottom);
        const style = getComputedStyle(close);
        const ringOutset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        expect(button.left - frame.left - ringOutset).toBeGreaterThanOrEqual(12);
        expect(frame.right - button.right - ringOutset).toBeGreaterThanOrEqual(12);
      }
      else expect(button.bottom).toBeLessThan(content.top);
      expect(close.scrollWidth).toBeLessThanOrEqual(close.clientWidth);
      if (!hideTitle) {
        const title = element.querySelector<HTMLElement>("[data-ouro-popover-title]")!;
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
      }
    } finally {
      if (dir === null) root.removeAttribute("dir");
      else root.setAttribute("dir", dir);
    }
  });

  it("hides the title visually with hideTitle and still names the popover", async () => {
    await openUncontrolled({ hideTitle: true });
    await expect.element(page.getByRole("dialog", { name: "Share recipe" })).toBeInTheDocument();
    expect(getComputedStyle(document.querySelector("[data-ouro-popover-title]")!).position).toBe("absolute");
  });

  it("starts the content at the padding when the title and description are hidden", async () => {
    const element = await openUncontrolled({ hideTitle: true });
    const content = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
    const top = content.getBoundingClientRect().top + parseFloat(getComputedStyle(content).paddingTop);
    expect(top - element.getBoundingClientRect().top).toBeCloseTo(parseFloat(getComputedStyle(element).paddingTop), 1);
  });

  it("starts a description at the padding when the title is hidden", async () => {
    const element = await openUncontrolled({ hideTitle: true, description: "Anyone can view this." });
    const description = element.querySelector<HTMLElement>("[data-ouro-popover-description]")!;
    const offset = description.getBoundingClientRect().top - element.getBoundingClientRect().top;
    expect(offset - parseFloat(getComputedStyle(element).paddingTop)).toBeLessThanOrEqual(2);
  });

  it("is 18rem wide by default, and className sets layout", async () => {
    expect((await openUncontrolled()).getBoundingClientRect().width).toBe(288);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect((await openUncontrolled({ className: "w-96" })).getBoundingClientRect().width).toBe(384);
  });

  it.each([undefined, "Anyone can view this."])("scrolls a tall body inside the screen with description %s", async (description) => {
    await page.viewport(1280, 500);
    const element = await openUncontrolled({ description, children: <div style={{ height: 2000 }}>Tall</div> });
    expect(element.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight);
    const body = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    if (description) {
      const text = element.querySelector<HTMLElement>("[data-ouro-popover-description]")!;
      expect(text.getBoundingClientRect().bottom).toBeLessThan(body.getBoundingClientRect().top);
    }
  });

  it.each(["default", "compact"] as const)("keeps all four edges of a full-width action's focus ring inside the scrollport at %s spacing", async (spacing) => {
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--spacing");
    if (spacing === "compact") root.style.setProperty("--spacing", "0.2rem");
    try {
      const element = await openUncontrolled({ children: <Button fullWidth>Copy link</Button> });
      const body = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
      const button = body.querySelector<HTMLElement>("button")!;
      await userEvent.keyboard("{ArrowRight}");
      await act(async () => button.focus({ preventScroll: true, focusVisible: true } as FocusOptions));
      const style = getComputedStyle(button);
      const outset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      expect(style.outlineStyle).toBe("solid");
      expect(outset).toBeGreaterThan(0);
      const scrollport = body.getBoundingClientRect();
      const action = button.getBoundingClientRect();
      expect(action.left - scrollport.left).toBeGreaterThanOrEqual(outset);
      expect(scrollport.right - action.right).toBeGreaterThanOrEqual(outset);
      expect(action.top - scrollport.top).toBeGreaterThanOrEqual(outset);
      expect(scrollport.bottom - action.bottom).toBeGreaterThanOrEqual(outset);
    } finally {
      if (previous) root.style.setProperty("--spacing", previous);
      else root.style.removeProperty("--spacing");
    }
  });

  it("draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content", async () => {
    // Opened by keyboard, so that focus on the body is shown as keyboard focus (the ring shows only then).
    await render(
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        <div style={{ position: "sticky", top: 0, zIndex: 10, height: 40, background: "var(--background)" }}>Chats</div>
        <div style={{ height: 2000 }} />
      </Popover>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    const element = popup()!;
    const body = element.querySelector<HTMLElement>("[data-ouro-popover-content]")!;
    const overlay = element.querySelector<HTMLElement>("[data-popover-focus-ring]")!;
    await expect.poll(() => body.tabIndex).toBe(0);
    // Scrolled, the header sticks to the content edge inside the focus-ring gutter.
    body.scrollTop = 200;
    const header = body.querySelector<HTMLElement>("[style*='sticky']")!;
    await expect.poll(() => header.getBoundingClientRect().top).toBe(body.getBoundingClientRect().top + parseFloat(getComputedStyle(body).paddingTop));
    // At rest nothing lies over the content, so a contrast check sees the text's own background.
    expect(getComputedStyle(overlay).display).toBe("none");
    body.focus();
    expect(getComputedStyle(overlay).display).toBe("block");
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The ring's colour as pixels, and the body's pixels as the screen shows them.
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--ring");
    probe.fillRect(0, 0, 1, 1);
    const ring = [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    const image = new Image();
    image.src = `data:image/png;base64,${await page.screenshot({ save: false, element: body, animations: "disabled" })}`;
    await image.decode();
    const shot = document.createElement("canvas");
    shot.width = image.naturalWidth;
    shot.height = image.naturalHeight;
    const context = shot.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const scale = image.naturalWidth / body.getBoundingClientRect().width;
    const { width, height } = body.getBoundingClientRect();
    // One pixel in from the middle of each edge, inside the 2px ring.
    const edges = { top: [width / 2, 1], bottom: [width / 2, height - 1], start: [1, height / 2], end: [width - 1, height / 2] };
    const shown = Object.fromEntries(
      Object.entries(edges).map(([edge, [x, y]]) => {
        const pixel = [...context.getImageData(Math.floor(x! * scale), Math.floor(y! * scale), 1, 1).data.slice(0, 3)];
        return [edge, pixel.every((value, index) => Math.abs(value - ring[index]!) <= 24)];
      }),
    );
    expect(shown).toEqual({ top: true, bottom: true, start: true, end: true });
    // The ring takes no pointer: a press on the sticky header lands on the header.
    const box = header.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + box.width / 2, box.top + 1)).toBe(header);
  });

  it("keeps the trigger's own ref and onClick", async () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    await render(
      <Popover
        title="Share recipe"
        trigger={
          <Button ref={ref} onClick={onClick}>
            Share
          </Button>
        }
      >
        Body
      </Popover>,
    );
    expect(ref.current).toBe(trigger());
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    await expect.poll(() => popup()).not.toBeNull();
  });
});

describe("Popover modal", () => {
  /** Whether the page's scroll is locked: Base UI hides the overflow of the element that scrolls the page. */
  const locked = () => [document.documentElement, document.body].some((element) => /hidden|clip/.test(getComputedStyle(element).overflowY));

  async function openBeside(outside: () => void, props: Partial<PopoverProps> = {}) {
    await render(
      <>
        <Popover title="Share recipe" trigger={<Button>Share</Button>} {...(props as object)}>
          <input aria-label="Link" />
        </Popover>
        <button type="button" data-testid="outside" onClick={outside}>
          Outside
        </button>
      </>,
    );
    await userEvent.click(trigger());
    await settled();
    return document.querySelector<HTMLElement>("[data-testid=outside]")!;
  }

  it("holds the page while open: its scroll is locked, and a click outside only closes it", async () => {
    const outside = vi.fn();
    const button = await openBeside(outside);
    await expect.poll(locked).toBe(true);
    // Forced: the open popover keeps the pointer from the page, so the click lands where the button is.
    await userEvent.click(button, { force: true });
    await expect.poll(() => popup()).toBeNull();
    expect(outside).not.toHaveBeenCalled();
    await expect.poll(locked).toBe(false);
  });

  it("takes the page behind out of the accessibility tree while open, so a role query finds only the popover, and gives it back on close", async () => {
    const outside = () => page.getByRole("button", { name: "Outside" }).query();
    const button = await openBeside(() => {});
    expect(outside()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(outside).toBe(button);
  });

  it("leaves the page behind in the accessibility tree with modal={false}", async () => {
    await openBeside(() => {}, { modal: false });
    expect(page.getByRole("button", { name: "Outside" }).query()).not.toBeNull();
  });

  it("closes on a right-click outside, with no menu of the browser's", async () => {
    const button = await openBeside(() => {});
    const shown: boolean[] = [];
    const browserMenu = (event: Event) => shown.push(!event.defaultPrevented);
    window.addEventListener("contextmenu", browserMenu);
    try {
      await userEvent.click(button, { button: "right", force: true });
      await expect.poll(() => popup()).toBeNull();
    } finally {
      window.removeEventListener("contextmenu", browserMenu);
    }
    expect(shown).toEqual([false]);
    // A right-click inside the popover is the page's to answer, as anywhere else.
    await userEvent.click(trigger());
    await settled();
    window.addEventListener("contextmenu", browserMenu);
    try {
      await userEvent.click(page.getByRole("textbox", { name: "Link" }), { button: "right" });
    } finally {
      window.removeEventListener("contextmenu", browserMenu);
    }
    expect(shown).toEqual([false, true]);
    expect(popup()).not.toBeNull();
  });

  it("with modal={false}, leaves the page scrolling and its controls live: a click outside reaches them and closes the popover", async () => {
    const outside = vi.fn();
    const button = await openBeside(outside, { modal: false });
    expect(locked()).toBe(false);
    await userEvent.click(button);
    expect(outside).toHaveBeenCalledOnce();
    await expect.poll(() => popup()).toBeNull();
  });

  it("keeps the sheet holding the page with modal={false}", async () => {
    const outside = vi.fn();
    const button = await openBeside(outside, { modal: false, presentation: "sheet" });
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
    await expect.poll(locked).toBe(true);
    await userEvent.click(button, { force: true });
    await expect.poll(() => popup()).toBeNull();
    expect(outside).not.toHaveBeenCalled();
  });
});

describe("Popover presentation", () => {
  it("stays a popover on a phone by default", async () => {
    await page.viewport(390, 844);
    expect((await openUncontrolled()).getAttribute("data-ouro-presentation")).toBe("popover");
  });

  it("is a bottom sheet below 640px with presentation auto, and a popover from 640px up", async () => {
    expect((await openUncontrolled({ presentation: "auto" })).getAttribute("data-ouro-presentation")).toBe("popover");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await page.viewport(390, 844);
    const element = await openUncontrolled({ presentation: "auto", description: "Anyone with the link." });
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(element.getAttribute("data-ouro")).toBe("sheet");
    expect(Math.round(element.getBoundingClientRect().bottom)).toBe(innerHeight);
    await expect.element(page.getByRole("dialog", { name: "Share recipe" })).toBeVisible();
    expect(element.textContent).toContain("Anyone with the link.");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(popoverPopup()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("is always a sheet with presentation sheet", async () => {
    expect((await openUncontrolled({ presentation: "sheet" })).getAttribute("data-ouro-presentation")).toBe("sheet");
  });

  it("stays open, with the same trigger node, when a resize crosses 640px", async () => {
    await openUncontrolled({ presentation: "auto" });
    const node = trigger();
    await page.viewport(390, 844);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(trigger()).toBe(node);
    await page.viewport(1280, 800);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("popover");
    expect(trigger()).toBe(node);
  });

  it.each([
    ["uncontrolled", () => <Popover title="t" presentation="auto" trigger={<Button>o</Button>}>x</Popover>],
  ])("hydrates a %s auto Popover at 390px with no hydration error, keeping the server's trigger node", async (_name, app) => {
    await page.viewport(390, 844);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    host.innerHTML = renderToString(app());
    const serverTrigger = host.querySelector('[data-ouro="button"]');
    expect(serverTrigger).not.toBeNull();
    await act(async () => {
      roots.push(hydrateRoot(host, <StrictMode>{app()}</StrictMode>, { onRecoverableError: recoverable }));
    });
    await act(nextFrame);
    expect(error).not.toHaveBeenCalled();
    expect(recoverable).not.toHaveBeenCalled();
    expect(host.querySelector('[data-ouro="button"]')).toBe(serverTrigger);
    await userEvent.click(trigger());
    await settled();
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
  });
});

describe("controlled Popover", () => {
  function Controlled({
    onOpenChange,
    onToggle,
    presentation,
    height,
    modal,
  }: {
    onOpenChange?: (open: boolean) => void;
    onToggle?: () => void;
    presentation?: "auto";
    height?: string;
    modal?: boolean;
  }) {
    const [open, setOpen] = useState(false);
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button
          ref={anchor}
          type="button"
          style={height ? { height } : undefined}
          onClick={() => {
            onToggle?.();
            setOpen((value) => !value);
          }}
        >
          Filters
        </button>
        <Popover
          title="Filters"
          open={open}
          anchor={anchor}
          presentation={presentation}
          {...(modal !== undefined ? { modal } : {})}
          onOpenChange={(next) => {
            onOpenChange?.(next);
            setOpen(next);
          }}
        >
          <input aria-label="Search" />
        </Popover>
      </>
    );
  }

  // The positioner sits on whole device pixels, so below an anchor whose edge falls between pixels (an app's
  // font or padding can put it there) the gap is the offset to within half a device pixel, not the offset exactly.
  function expectGapBelow(anchor: Element, offset: number) {
    const gap = popup()!.getBoundingClientRect().top - anchor.getBoundingClientRect().bottom;
    expect(Math.abs(gap - offset)).toBeLessThanOrEqual(0.5 / devicePixelRatio);
  }

  it("sits its offset below an anchor whose edge falls between pixels, to within half a device pixel", async () => {
    const view = await render(<Controlled />);
    const toggle = page.getByRole("button", { name: "Filters" }).element() as HTMLElement;
    for (const height of ["30.25px", "30.5px", "30.75px"]) {
      await view.rerender(<Controlled height={height} />);
      await userEvent.click(toggle);
      await settled();
      expect(toggle.getBoundingClientRect().bottom % 1, height).not.toBe(0);
      expectGapBelow(toggle, 8);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => popup()).toBeNull();
    }
  });

  it("positions against anchor, and a press on the anchor only closes it, without its onClick", async () => {
    const onOpenChange = vi.fn();
    const onToggle = vi.fn();
    await render(<Controlled onOpenChange={onOpenChange} onToggle={onToggle} />);
    const toggle = page.getByRole("button", { name: "Filters" }).element() as HTMLElement;
    await userEvent.click(toggle);
    await settled();
    expectGapBelow(toggle, 8);
    expect(onToggle).toHaveBeenCalledOnce();
    // Forced: the open popover keeps the pointer from the page, so the click lands where the anchor is.
    await userEvent.click(toggle, { force: true });
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("with modal={false}, leaves a press on the anchor to its own onClick, which closes it without reopening", async () => {
    const onOpenChange = vi.fn();
    await render(<Controlled onOpenChange={onOpenChange} modal={false} />);
    const toggle = page.getByRole("button", { name: "Filters" });
    await userEvent.click(toggle);
    await settled();
    await userEvent.click(toggle);
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("calls onOpenChange(false) on Escape and from an outside press", async () => {
    const onOpenChange = vi.fn();
    await render(<Controlled onOpenChange={onOpenChange} />);
    await userEvent.click(page.getByRole("button", { name: "Filters" }));
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await userEvent.click(page.getByRole("button", { name: "Filters" }));
    await settled();
    await userEvent.click(document.body, { position: { x: 5, y: 5 } });
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it("focuses its first control after a keyboard open, and its popup after a pen tap", async () => {
    await render(<Controlled />);
    const toggle = page.getByRole("button", { name: "Filters" }).element() as HTMLElement;
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Search");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await act(() => toggle.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "pen", bubbles: true })));
    await act(() => toggle.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true })));
    await settled();
    await expect.poll(() => document.activeElement).toBe(popup());
  });

  it("returns focus to the element finalFocus names, drawn after the popover closed, as a popover and as a sheet", async () => {
    function Elsewhere({ label }: { label: string }) {
      const [open, setOpen] = useState(false);
      const [later, setLater] = useState(false);
      const anchor = useRef<HTMLButtonElement>(null);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={anchor} type="button" onClick={() => setOpen(true)}>
            {label}
          </button>
          {later ? <button ref={target} type="button">Landing</button> : null}
          <Popover title={label} presentation="auto" open={open} onOpenChange={setOpen} anchor={anchor} finalFocus={target}>
            <button type="button" onClick={() => { setOpen(false); setLater(true); }}>Apply</button>
          </Popover>
        </>
      );
    }
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await render(<Elsewhere label={`Filters ${width}`} />);
      await userEvent.click(page.getByRole("button", { name: `Filters ${width}`, exact: true }));
      await settled();
      await userEvent.click(page.getByRole("button", { name: "Apply" }).last());
      await expect.poll(() => document.activeElement?.textContent).toBe("Landing");
    }
    await page.viewport(1280, 800);
  });

  it("returns a sheet's focus to its trigger even when finalFocus is set", async () => {
    // The types forbid both props together; this checks a plain-JS caller still gets the trigger.
    await page.viewport(390, 844);
    const other = createRef<HTMLButtonElement>();
    const Loose = Popover as unknown as (props: Record<string, unknown>) => ReactNode;
    await render(
      <>
        <button ref={other} type="button">Elsewhere</button>
        <Loose title="Filters" presentation="auto" trigger={<button type="button">Open filters</button>} finalFocus={other}>
          <p>Body</p>
        </Loose>
      </>,
    );
    const trigger = page.getByRole("button", { name: "Open filters" }).element() as HTMLElement;
    await userEvent.click(trigger);
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger);
    await page.viewport(1280, 800);
  });

  it("returns focus to anchor after a mouse open, as a popover and as a sheet", async () => {
    // Safari does not focus a button on click, so focus must go back to anchor by name.
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await render(<Controlled presentation="auto" />);
      const toggle = page.getByRole("button", { name: "Filters" }).element() as HTMLElement;
      await userEvent.click(toggle);
      await settled();
      expect(popup()!.getAttribute("data-ouro-presentation")).toBe(width === 390 ? "sheet" : "popover");
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => popup()).toBeNull();
      await expect.poll(() => document.activeElement).toBe(toggle);
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
  });

  it("presents as a sheet below 640px with presentation auto", async () => {
    await page.viewport(390, 844);
    await render(<Controlled presentation="auto" />);
    await userEvent.click(page.getByRole("button", { name: "Filters" }));
    await settled();
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
  });

  it("leaves focus in a dialog opened while it closes, instead of pulling it back to anchor (#3612)", async () => {
    // A press inside the popover can close it and open a sibling dialog in the same handler, as a
    // calendar's Edit action does: setOpen(false) and the dialog's open state change together, so the
    // popover is still mid-exit when the dialog opens. Its anchor-named finalFocus must not then steal
    // focus back from the dialog.
    function Overlap() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      const [dialogOpen, setDialogOpen] = useState(false);
      return (
        <>
          <button ref={anchor} type="button" onClick={() => setOpen((value) => !value)}>
            Filters
          </button>
          <Popover title="Filters" open={open} anchor={anchor} onOpenChange={setOpen}>
            <Button
              onClick={() => {
                setOpen(false);
                setDialogOpen(true);
              }}
            >
              Edit
            </Button>
          </Popover>
          <Dialog title="Edit event" open={dialogOpen} onOpenChange={setDialogOpen}>
            <input aria-label="Name" />
          </Dialog>
        </>
      );
    }

    await render(<Overlap />);
    const toggle = page.getByRole("button", { name: "Filters" }).element() as HTMLElement;
    await userEvent.click(toggle);
    await settled();
    await userEvent.click(page.getByRole("button", { name: "Edit" }));
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
    await expect.poll(() => dialog()?.hasAttribute("data-open")).toBe(true);
    await expect.poll(() => dialog()?.contains(document.activeElement)).toBe(true);
  });
});

describe("nested overlays", () => {
  const tooltip = () => document.querySelector('[data-ouro="tooltip"]');
  const popovers = () => document.querySelectorAll('[data-ouro="popover"]').length;

  it("closes only a Popover inside a Dialog on Escape, and returns focus to its trigger", async () => {
    await render(
      <Dialog title="Edit" trigger={<Button>Edit</Button>}>
        <Popover title="Share" trigger={<Button>Share</Button>}>
          <input aria-label="Link" />
        </Popover>
      </Dialog>,
    );
    await userEvent.click(page.getByRole("button", { name: "Edit" }));
    await expect.element(page.getByRole("dialog", { name: "Edit" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popoverPopup()).toBeNull();
    expect(document.querySelector('[data-ouro="dialog"]')).not.toBeNull();
    await expect.poll(() => document.activeElement?.textContent).toBe("Share");
  });

  it("closes only a Tooltip open inside a Popover on Escape", async () => {
    await render(
      <Popover title="Share" trigger={<Button>Share</Button>}>
        <Tooltip content="Copy link">
          <Button aria-label="Copy">C</Button>
        </Tooltip>
      </Popover>,
    );
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await settled();
    await pressTab();
    await pressTab({ shift: true });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Copy");
    await expect.poll(() => tooltip()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => tooltip()).toBeNull();
    await act(nextFrame);
    expect(popoverPopup()).not.toBeNull();
  });

  it("keeps the outer Popover open on a press inside an inner one, and Escape closes only the inner", async () => {
    await render(
      <Popover title="Outer" trigger={<Button>Outer</Button>}>
        <Popover title="Inner" trigger={<Button>Inner</Button>}>
          Inner body
        </Popover>
      </Popover>,
    );
    await userEvent.click(page.getByRole("button", { name: "Outer" }));
    await expect.element(page.getByRole("dialog", { name: "Outer" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Inner" }));
    await expect.element(page.getByRole("dialog", { name: "Inner" })).toBeVisible();
    await userEvent.click(page.getByText("Inner body"));
    await act(nextFrame);
    expect(popovers()).toBe(2);
    await userEvent.keyboard("{Escape}");
    await expect.poll(popovers).toBe(1);
    await expect.element(page.getByRole("dialog", { name: "Outer" })).toBeVisible();
  });

  it("opens from a trigger wrapped in a Tooltip, which still shows on hover", async () => {
    await render(
      <Popover
        title="Share"
        trigger={
          <Tooltip content="Share recipe">
            <Button aria-label="Share">S</Button>
          </Tooltip>
        }
      >
        Body
      </Popover>,
    );
    const button = page.getByRole("button", { name: "Share" });
    await userEvent.hover(button);
    await expect.poll(() => tooltip()?.textContent).toBe("Share recipe");
    await userEvent.click(button);
    await settled();
    expect(button.element().getAttribute("aria-expanded")).toBe("true");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popoverPopup()).toBeNull();
    await userEvent.unhover(document.body);
    expect(warnings()).toEqual([]);
  });

  it("warns with the fix when a Tooltip wraps a Popover, which takes no trigger props", async () => {
    await render(
      <Tooltip content="Share recipe">
        <Popover title="Share" trigger={<Button aria-label="Share">S</Button>}>
          Body
        </Popover>
      </Tooltip>,
    );
    expect(warnings()).toEqual([
      '[ouro-ui] Tooltip: the trigger never received the tooltip\'s ref, so the tooltip cannot open; the child must pass its props and ref to an element, and Popover and Dialog do not. Fix: put the Tooltip inside the trigger: trigger={<Tooltip content="…"><Button …/></Tooltip>}.',
    ]);
  });
});

describe("Popover stacking", () => {
  const layer = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer"));

  it("puts the portal on the --ouro-layer level, as its own stacking context", async () => {
    await openUncontrolled();
    const portal = document.querySelector<HTMLElement>('[data-ouro="popover-portal"]')!;
    const style = getComputedStyle(portal);
    expect(style.position).toBe("relative");
    expect(style.isolation).toBe("isolate");
    expect(style.zIndex).toBe(String(layer()));
    expect(document.body.lastElementChild).toBe(portal);
  });

  it.each(["Sheet", "Dialog"] as const)("shows above a %s it is opened from", async (layer) => {
    await page.viewport(1280, 800);
    const popover = (
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        <input aria-label="Link" />
      </Popover>
    );
    await render(
      layer === "Sheet" ? (
        <Sheet title="Look" side="right" modal={false} open onOpenChange={() => {}}>
          {popover}
        </Sheet>
      ) : (
        <Dialog title="Look" open onOpenChange={() => {}}>
          {popover}
        </Dialog>
      ),
    );
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await expect.poll(() => popoverPopup() !== null && onTop(popoverPopup()!)).toBe(true);
  });
});

describe("Popover motion", () => {
  const transitionOf = (element: HTMLElement, property: string) => {
    const style = getComputedStyle(element);
    const index = style.transitionProperty.split(", ").indexOf(property);
    return index === -1
      ? undefined
      : { duration: style.transitionDuration.split(", ")[index], easing: style.transitionTimingFunction.split(/,\s(?![^(]*\))/)[index] };
  };

  it("grows from the trigger's side on the ease-out token and fades", async () => {
    const element = await openUncontrolled();
    expect(transitionOf(element, "transform")!.easing).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(transitionOf(element, "transform")!.duration).toBe("0.2s");
    element.style.setProperty("--transform-origin", "7px 3px");
    expect(getComputedStyle(element).transformOrigin).toBe("7px 3px");
    element.style.transition = "none";
    element.setAttribute("data-starting-style", "");
    expect(new DOMMatrix(getComputedStyle(element).transform).a).toBeCloseTo(0.96, 3);
    expect(getComputedStyle(element).opacity).toBe("0");
    element.removeAttribute("data-starting-style");
    element.style.transition = "";
    element.setAttribute("data-ending-style", "");
    expect(getComputedStyle(element).transitionDuration).toBe("0.15s");
    element.removeAttribute("data-ending-style");
  });

  it("drops the scale under reduced motion and keeps the fade, over the fast duration", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const element = await openUncontrolled();
    expect(transitionOf(element, "transform")).toBeUndefined();
    expect(transitionOf(element, "opacity")!.duration).toBe(`${parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ouro-duration-fast")) / 1000}s`);
    element.style.transition = "none";
    element.setAttribute("data-ending-style", "");
    expect(getComputedStyle(element).transform).toBe("none");
    expect(getComputedStyle(element).opacity).toBe("0");
    element.removeAttribute("data-ending-style");
  });

  it("treats an entrance animation whose playState is finished as done, even if the browser has not yet dropped it from getAnimations()", async () => {
    const element = await openUncontrolled();
    // A browser can report an animation's playState as "finished" a tick before it
    // actually drops that animation from the element's getAnimations() list; under
    // CI load, that bookkeeping step can lag far more than the animation itself took
    // (#3103). A stuck-but-finished entry must not block the entrance from reading
    // as done.
    vi.spyOn(element, "getAnimations").mockReturnValue([{ playState: "finished" } as Animation]);
    expect(entranceDone(element)).toBe(true);
  });
});

describe("Popover server rendering", () => {
  it("renders the trigger on the server without the popup", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <Popover title="t" trigger={<Button>o</Button>}>
        x
      </Popover>,
    );
    expect(html).toContain(">o<");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("data-ouro-presentation");
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Popover dev messages", () => {
  it("warns when its open popover renders outside every landmark of a page that has a main", async () => {
    const main = document.body.appendChild(document.createElement("main"));
    mounted.push(main);
    await render(
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    await userEvent.click(trigger());
    await settled();
    expect(warnings()).toEqual([
      "[ouro-ui] Popover: the open popup renders outside every landmark, so screen reader users who move by landmark miss it. Fix: <OuroProvider portalContainer={popups}> around the app, with <div ref={popups} /> inside <main>.",
    ]);
  });

  it("throws the exact fix when neither trigger nor open is passed", () => {
    // @ts-expect-error -- neither trigger nor open
    const popover = <Popover title="Share">Body</Popover>;
    expect(() => renderToString(popover)).toThrow(`[ouro-ui] Popover: needs trigger or open with onOpenChange. Fix: ${FIX}`);
  });

  it("throws the exact fix when both trigger and open are passed", () => {
    // @ts-expect-error -- both trigger and open
    const popover = <Popover title="Share" trigger={<Button>Share</Button>} open onOpenChange={() => {}}>Body</Popover>;
    expect(() => renderToString(popover)).toThrow(`[ouro-ui] Popover: takes trigger or open, not both. Fix: ${FIX}`);
  });

  it("throws the exact fix when open comes without anchor", () => {
    // @ts-expect-error -- open without anchor
    const popover = <Popover title="Share" open onOpenChange={() => {}}>Body</Popover>;
    expect(() => renderToString(popover)).toThrow(
      "[ouro-ui] Popover: open needs anchor, the element it points at. Fix: <Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>.",
    );
  });

  it.each([[""], [undefined]])("warns when the title is missing (%j)", async (title) => {
    await openUncontrolled({ title } as object);
    expect(warnings()).toEqual([
      '[ouro-ui] Popover: title is required; it names the popover for screen readers. Fix: <Popover title="Share recipe">.',
    ]);
  });

  it("warns once about guessed props and drops them from the DOM", async () => {
    const element = await openUncontrolled({ isOpen: true, onClose: () => {}, placement: "bottom-start", content: "x" } as object);
    expect(warnings()).toEqual([
      '[ouro-ui] Popover: placement is not a prop; Ouro UI splits it into side and align. Fix: <Popover side="bottom" align="start">.',
      "[ouro-ui] Popover: isOpen is not a prop. Fix: <Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>.",
      "[ouro-ui] Popover: onClose is not a prop. Fix: <Popover open={open} onOpenChange={setOpen} anchor={buttonRef}>.",
      '[ouro-ui] Popover: content is not a prop; the body is children. Fix: <Popover title="…" trigger={…}>…</Popover>.',
    ]);
    for (const name of ["isopen", "placement", "content"]) expect(element.hasAttribute(name)).toBe(false);
  });

  it("renders the defaults for values that are not Ouro UI's, and warns once with each fix", async () => {
    const element = await openUncontrolled({ side: "above", align: "left", presentation: "modal" } as object);
    expect(element.getAttribute("data-side")).toBe("bottom");
    expect(element.getAttribute("data-align")).toBe("center");
    expect(element.getAttribute("data-ouro-presentation")).toBe("popover");
    expect(warnings()).toEqual([
      '[ouro-ui] Popover: side="above" is not a side; use "top", "bottom", "left", "right". Fix: <Popover side="bottom">.',
      '[ouro-ui] Popover: align="left" is not an alignment; use "start", "center", "end" (left is "start", right is "end"). Fix: <Popover align="start">.',
      '[ouro-ui] Popover: presentation="modal" is not a presentation; use "auto", "popover", "sheet". Fix: <Popover presentation="auto">.',
    ]);
  });

  it.each([
    ["bg-white", ":root { --popover: …; } .dark { --popover: …; }"],
    ["text-lg", '<Popover title="…"><div className="text-lg">…</div></Popover>'],
  ])("warns about the appearance class %s once", async (token, fix) => {
    const element = await openUncontrolled({ className: `mt-4 ${token}` });
    expect(element.classList.contains("mt-4")).toBe(true);
    expect(warnings()).toEqual([`[ouro-ui] Popover: "${token}" sets appearance, and className is for layout only. Fix: ${fix}.`]);
  });
});

describe("Popover parts", () => {
  it("mark the buttons they render as the popover's, and leave a rendered Button its own marker", async () => {
    await render(
      <PopoverRoot>
        <PopoverTrigger>Share</PopoverTrigger>
        <PopoverTrigger render={<Button>Send</Button>} />
        <PopoverPortal>
          <PopoverPositioner>
            <PopoverPopup>
              <PopoverTitle>Parts</PopoverTitle>
              <PopoverClose>Close</PopoverClose>
              <PopoverClose render={<Button>Done</Button>} />
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>,
    );
    const marks = () => [...document.querySelectorAll("button")].map((element) => `${element.getAttribute("data-ouro-control")}/${element.getAttribute("data-ouro-part")}`);
    expect(marks()).toEqual(["popover/trigger", "button/root"]);
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    expect(marks()).toEqual(["popover/trigger", "button/root", "popover/close", "button/root"]);
  });

  it("compose into a working popover", async () => {
    await render(
      <PopoverRoot>
        <PopoverTrigger render={<Button>Open</Button>} />
        <PopoverPortal>
          <PopoverPositioner side="top" align="start">
            <PopoverPopup className="w-60">
              <PopoverTitle>Parts</PopoverTitle>
              <PopoverDescription>Built from parts.</PopoverDescription>
              <PopoverClose render={<Button>Done</Button>} />
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>,
    );
    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    expect(popoverPopup()!.getAttribute("data-side")).toBe("top");
    await expect.poll(() => popoverPopup()!.getBoundingClientRect().width).toBe(240);
    await userEvent.click(page.getByRole("button", { name: "Done" }));
    await expect.poll(() => popoverPopup()).toBeNull();
  });

  it("PopoverTitle hides visually, and PopoverClose without render is the screen-reader close button", async () => {
    await render(
      <PopoverRoot defaultOpen>
        <PopoverPortal>
          <PopoverPositioner>
            <PopoverPopup>
              <PopoverTitle visuallyHidden>Hidden</PopoverTitle>
              <PopoverClose>Close</PopoverClose>
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>,
    );
    await expect.poll(() => popoverPopup()).not.toBeNull();
    expect(document.querySelector("[data-ouro-popover-title]")!.className).toBe("sr-only");
    expect(page.getByRole("button", { name: "Close" }).element().className).toContain("sr-only");
  });

  it("PopoverPositioner renders bottom center for values that are not Ouro UI's, and warns", async () => {
    await render(
      <PopoverRoot defaultOpen>
        <PopoverPortal>
          <PopoverPositioner {...({ side: "under", align: "middle" } as object)}>
            <PopoverPopup>
              <PopoverTitle>Checked</PopoverTitle>
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>,
    );
    await expect.poll(() => popoverPopup()?.getAttribute("data-side")).toBe("bottom");
    expect(popoverPopup()!.getAttribute("data-align")).toBe("center");
    expect(warnings()).toEqual([
      '[ouro-ui] PopoverPositioner: side="under" is not a side; use "top", "bottom", "left", "right". Fix: <PopoverPositioner side="bottom">.',
      '[ouro-ui] PopoverPositioner: align="middle" is not an alignment; use "start", "center", "end" (left is "start", right is "end"). Fix: <PopoverPositioner align="start">.',
    ]);
  });

  it("PopoverPopup warns about an appearance class", async () => {
    await render(
      <PopoverRoot defaultOpen>
        <PopoverPortal>
          <PopoverPositioner>
            <PopoverPopup className="bg-white">
              <PopoverTitle>Checked</PopoverTitle>
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>,
    );
    await expect.poll(() => popoverPopup()).not.toBeNull();
    expect(warnings()).toEqual([
      '[ouro-ui] PopoverPopup: "bg-white" sets appearance, and className is for layout only. Fix: :root { --popover: …; } .dark { --popover: …; }.',
    ]);
  });

  const shape = (inner: string) =>
    `<PopoverRoot><PopoverTrigger render={<Button>Open</Button>} /><PopoverPortal><PopoverPositioner><PopoverPopup>${inner}</PopoverPopup></PopoverPositioner></PopoverPortal></PopoverRoot>`;

  it.each([
    ["PopoverTrigger", <PopoverTrigger key="t" />, shape("…")],
    ["PopoverPortal", <PopoverPortal key="p" />, shape("…")],
    ["PopoverPositioner", <PopoverPositioner key="pos" />, shape("…")],
    ["PopoverPopup", <PopoverPopup key="pp" />, shape("…")],
    ["PopoverTitle", <PopoverTitle key="ti">T</PopoverTitle>, shape("<PopoverTitle>…</PopoverTitle>…")],
    ["PopoverDescription", <PopoverDescription key="d">D</PopoverDescription>, shape("<PopoverTitle>…</PopoverTitle><PopoverDescription>…</PopoverDescription>…")],
    ["PopoverClose", <PopoverClose key="c" />, shape("<PopoverTitle>…</PopoverTitle><PopoverClose>Close</PopoverClose>")],
  ])("%s outside PopoverRoot throws with the correct JSX shape", (name, element, jsx) => {
    expect(() => renderToString(element)).toThrow(`[ouro-ui] ${name}: must be rendered inside <PopoverRoot>. Fix: ${jsx}.`);
  });
});

describe("Popover trigger press", () => {
  it.each([
    ["an object", { color: "rgb(255, 0, 0)" }],
    ["a function of the state", () => ({ color: "rgb(255, 0, 0)" })],
  ] as const)("keeps the style a part's trigger is given as %s, and still cancels the press scale", async (_name, style) => {
    await render(
      <PopoverRoot>
        <PopoverTrigger render={<Button>Open</Button>} style={style} />
      </PopoverRoot>,
    );
    expect(getComputedStyle(trigger()).color).toBe("rgb(255, 0, 0)");
    expect(getComputedStyle(trigger()).getPropertyValue("--ouro-press-scale")).toBe("1");
  });

  const selector = '[data-ouro="button"]';

  it("keeps the trigger's box untransformed during a press and shows Button's pressed wash instead", async () => {
    await render(
      <Popover title="Share recipe" align="start" trigger={<Button>Share this recipe with others</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    const box = JSON.stringify(trigger().getBoundingClientRect());
    await commands.pointerPress({ selector, action: "down" });
    try {
      await expect.poll(() => String(parseFloat(getComputedStyle(trigger()).getPropertyValue("--ouro-state")) / 100)).toBe(String(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ouro-state-pressed")) / 100));
      // Button reads --ouro-press-scale, which the trigger sets to 1, so nothing scales.
      expect(["none","1"]).toContain(getComputedStyle(trigger()).scale);
      expect(JSON.stringify(trigger().getBoundingClientRect())).toBe(box);
    } finally {
      await commands.pointerPress({ selector, action: "up" });
    }
  });

  it("places the popover once: its positioner does not move while it enters", async () => {
    await render(
      <Popover title="Share recipe" align="start" trigger={<Button>Share this recipe with others</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    const restLeft = trigger().getBoundingClientRect().left;
    const seen: Array<{ left: number; top: number }> = [];
    let sampling = true;
    const sample = () => {
      const positioner = document.querySelector<HTMLElement>('[data-ouro="popover-positioner"]');
      if (positioner) {
        const rect = positioner.getBoundingClientRect();
        if (!seen.length || seen.at(-1)!.left !== rect.left || seen.at(-1)!.top !== rect.top) seen.push({ left: rect.left, top: rect.top });
      }
      if (sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    await commands.pointerPress({ selector, action: "down" });
    // Hold until the press has fully arrived, so a scaled trigger would be at its smallest.
    await expect.poll(() => String(parseFloat(getComputedStyle(trigger()).getPropertyValue("--ouro-state")) / 100)).toBe(String(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ouro-state-pressed")) / 100));
    await commands.pointerPress({ selector, action: "up" });
    await settled();
    await nextFrame();
    sampling = false;
    // Base UI mounts the positioner unplaced, then places it; a scaled trigger would add a third position.
    expect(seen.length).toBeLessThanOrEqual(2);
    expect(seen.at(-1)!.left).toBeCloseTo(restLeft, 1);
  });
});

describe("Popover and the page's scroll", () => {
  // A long page with smooth scrolling and a scroll padding under its sticky header (a docs site's,
  // say), scrolled to 2000px, with the trigger in that header. Opening focuses and scrolls to what
  // the popup holds, which the browser did for the page too, as far as its end.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const reduced of [false, true]) {
    for (const input of ["pointer", "keyboard"] as const) {
      it(`leaves the page where it is as it opens and closes, by ${input}${reduced ? ", with reduced motion" : ""}`, async () => {
        if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
        await render(
          <div style={{ height: 5000 }}>
            <header style={{ position: "sticky", top: 0, height: 100 }}>
              <Popover title="Share recipe" trigger={<Button>Share</Button>}>
                <input aria-label="Link" />
              </Popover>
            </header>
          </div>,
        );
        window.scrollTo({ top: 2000, behavior: "instant" });
        Object.assign(document.documentElement.style, { scrollBehavior: "smooth", scrollPaddingTop: "120px" });
        const painted: number[] = [];
        let reading = true;
        const read = () => {
          painted.push(window.scrollY);
          if (reading) requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
        const opener = document.querySelector<HTMLElement>('[data-ouro="button"]')!;
        if (input === "pointer") {
          await commands.pointerPress({ selector: '[data-ouro="button"]', action: "down" });
          await commands.pointerPress({ action: "up" });
        } else {
          opener.focus({ preventScroll: true });
          await userEvent.keyboard("{Enter}");
        }
        await expect.poll(() => {
          const open = popoverPopup();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => {
          const open = popoverPopup();
          return !open || (open.hasAttribute("data-closed") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        reading = false;
        expect(painted.length).toBeGreaterThan(2);
        expect(new Set(painted)).toEqual(new Set([2000]));
      });
    }
  }

  it("stays open and stops the page where it is, pressed as a smooth scroll begins", async () => {
    // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
    // stops it where it is, holding the page from then on, not only once the popup opens, and the
    // popup opens and stays open.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Popover title="Share recipe" trigger={<Button>Share</Button>}>
            <input aria-label="Link" />
          </Popover>
        </header>
      </div>,
    );
    const { behaviorAtPress } = await pressDuringScroll('[data-ouro="button"]', { from: 2000, to: 4000, scroll: "begins" });
    await expect.poll(() => {
      const open = popoverPopup();
      return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
    }).toBe(true);
    await frame();
    await frame();
    expect(popoverPopup()!.hasAttribute("data-open")).toBe(true);
    expect(behaviorAtPress).toBe("auto");
    expect(window.scrollY).toBe(2000);
  });

  it("keeps the trigger part's own pointerdown and keydown handlers beside the press that holds the page", async () => {
    const pointerDown = vi.fn();
    const keyDown = vi.fn();
    await render(
      <PopoverRoot>
        <PopoverTrigger onPointerDown={pointerDown} onKeyDown={keyDown}>Share</PopoverTrigger>
      </PopoverRoot>,
    );
    const html = document.documentElement;
    html.style.scrollBehavior = "smooth";
    // The press holds the page, so its scrolls are instant, until a second passes with no popup.
    // Read it as the key reaches the window, since a loaded runner's keyboard command can return after that second.
    let atPress = "";
    window.addEventListener("keydown", () => (atPress = html.style.scrollBehavior), { once: true });
    document.querySelector<HTMLElement>('[data-ouro-control="popover"]')!.focus();
    await userEvent.keyboard("{Enter}");
    expect(atPress).toBe("auto");
    await commands.pointerPress({ selector: '[data-ouro-control="popover"][data-ouro-part="trigger"]', action: "down" });
    await commands.pointerPress({ action: "up" });
    expect([pointerDown.mock.calls.length, keyDown.mock.calls.length]).toEqual([1, 1]);
    await expect.poll(() => html.style.scrollBehavior).toBe("smooth");
  });

  it("leaves the page free at an arrow key on its trigger, which opens nothing", async () => {
    // Base UI's Popover opens on its trigger's click only, so an arrow held down on it (an emoji
    // picker's button, say) must not hold the page, or each repeat would hold it a second more.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Popover title="Share recipe" trigger={<Button>Share</Button>}>
            <input aria-label="Link" />
          </Popover>
        </header>
      </div>,
    );
    window.scrollTo({ top: 2000, behavior: "instant" });
    const html = document.documentElement;
    html.style.scrollBehavior = "smooth";
    let atPress = "";
    window.addEventListener("keydown", () => (atPress = html.style.scrollBehavior), { once: true });
    document.querySelector<HTMLElement>('[data-ouro="button"]')!.focus({ preventScroll: true });
    await userEvent.keyboard("{ArrowDown}");
    expect(atPress).toBe("smooth");
    expect(html.style.scrollBehavior).toBe("smooth");
    // The arrow scrolls the page a little, smoothly, as on any button; then an app's scroll still moves it.
    let last = -1;
    while (window.scrollY !== last) {
      last = window.scrollY;
      await frame();
      await frame();
    }
    window.scrollTo({ top: 1500, behavior: "instant" });
    await frame();
    await frame();
    expect(window.scrollY).toBe(1500);
    expect(popoverPopup()).toBeNull();
  });
});

describe("Popover first frame", () => {
  const positioner = () => document.querySelector<HTMLElement>('[data-ouro="popover-positioner"]');

  it("is in place from its first visible frame when its trigger opens it", async () => {
    placeFarBelow();
    await render(
      <Popover title="Share recipe" trigger={<Button>Share</Button>}>
        <input aria-label="Link" />
      </Popover>,
    );
    const recording = recordPopupFrames(positioner);
    await userEvent.click(trigger());
    await settled();
    expectFirstFramesInPlace(await recording.stop());
  });

  it("is in place from its first visible frame when the app opens it with open and anchor", async () => {
    placeFarBelow();
    function Anchored() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button ref={anchor} onClick={() => setOpen(true)}>
            Share
          </Button>
          <Popover title="Share recipe" open={open} onOpenChange={setOpen} anchor={anchor}>
            <input aria-label="Link" />
          </Popover>
        </>
      );
    }
    await render(<Anchored />);
    const recording = recordPopupFrames(positioner);
    await userEvent.click(trigger());
    await settled();
    expectFirstFramesInPlace(await recording.stop());
  });
});

describe("Popover under forced colours", () => {
  it("keeps its own edge, whether or not a plain button inside it draws one (#3103)", async () => {
    await render(
      <Popover title="Reactions" trigger={<Button>React</Button>}>
        <Button variant="plain">👍</Button>
      </Popover>,
    );
    await userEvent.click(trigger());
    await settled();
    const panel = popoverPopup()!;
    await commands.emulateMedia({ forcedColors: "active" });
    try {
      await expect.poll(() => parseFloat(getComputedStyle(panel).borderTopWidth)).toBeGreaterThan(0);
      expect(getComputedStyle(panel).borderTopStyle).toBe("solid");
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });
});

describe("Popover glass", () => {
  const open = async (props: { glass?: boolean; presentation?: "popover" | "sheet" } = {}) => {
    await render(
      <Popover title="Profile" trigger={<Button>Open</Button>} {...(props.glass === undefined ? {} : { glass: props.glass })} {...(props.presentation === undefined ? {} : { presentation: props.presentation })}>
        <p>Details</p>
      </Popover>,
    );
    await userEvent.click(trigger());
    await settled();
  };

  it("keeps its content readable in light and dark", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    await commands.emulateMedia({ contrast: "more" });
    try {
      await open({ glass: true });
      const panel = popoverPopup()!;
      const content = panel.querySelector<HTMLElement>("p")!;
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        expect(contrastRatio(getComputedStyle(content).color, getComputedStyle(panel).backgroundColor), dark ? "dark" : "light").toBeGreaterThanOrEqual(4.5);
        expect(getComputedStyle(panel).backdropFilter).toBe("none");
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });

  it("draws a blurred, tinted surface with a shadow and is marked as glass", async () => {
    await open({ glass: true });
    const panel = popoverPopup()!;
    const style = getComputedStyle(panel);
    expect(panel.getAttribute("data-ouro-glass")).toBe("");
    expect(style.backdropFilter).toMatch(/^blur\(/);
    expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(style.boxShadow).not.toBe("none");
  });

  it("rounds its corners a step wider than the plain popover, as the theme's other glass panels do", async () => {
    await open({ glass: true });
    const glass = parseFloat(getComputedStyle(popoverPopup()!).borderTopLeftRadius);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    for (const node of mounted) node.remove();
    mounted = [];
    await open();
    expect(glass).toBeGreaterThan(parseFloat(getComputedStyle(popoverPopup()!).borderTopLeftRadius));
  });

  it("is a solid, unblurred surface without glass", async () => {
    await open();
    const panel = popoverPopup()!;
    expect(panel.hasAttribute("data-ouro-glass")).toBe(false);
    expect(getComputedStyle(panel).backdropFilter).toBe("none");
  });

  it("has a see-through fill where the plain popover's is opaque", async () => {
    await open({ glass: true });
    const glass = getComputedStyle(popoverPopup()!).backgroundColor;
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    for (const node of mounted) node.remove();
    mounted = [];
    await open();
    const solid = getComputedStyle(popoverPopup()!).backgroundColor;
    expect(glass).not.toBe(solid);
  });

  it("is solid with a defined edge under more contrast", async () => {
    await commands.emulateMedia({ contrast: "more" } as never);
    try {
      await open({ glass: true });
      expect(getComputedStyle(popoverPopup()!).backdropFilter).toBe("none");
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" } as never);
    }
  });

  it("keeps the bottom sheet solid", async () => {
    await open({ glass: true, presentation: "sheet" });
    const sheet = popup()!;
    expect(sheet.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(sheet.hasAttribute("data-ouro-glass")).toBe(false);
    expect(getComputedStyle(sheet).backdropFilter).toBe("none");
  });
});

describe("Popover handing focus to a layer opened from inside it", () => {
  it("leaves focus in the dialog the popover's own button opened, a second later", async () => {
    function App() {
      const [popover, setPopover] = useState(true);
      const [dialog, setDialog] = useState(false);
      const anchor = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={anchor} type="button">Event</button>
          <Popover title="Details" presentation="popover" open={popover} onOpenChange={setPopover} anchor={anchor}>
            <Button
              onClick={() => {
                setPopover(false);
                setDialog(true);
              }}
            >
              Edit
            </Button>
          </Popover>
          <Dialog title="Edit event" open={dialog} onOpenChange={setDialog} presentation="dialog">
            <input aria-label="Title" />
          </Dialog>
        </>
      );
    }
    await render(<App />);
    await act(async () => document.querySelector<HTMLElement>('[data-ouro-popover-content] button')!.click());
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Title");
    await new Promise((resolve) => setTimeout(resolve, 1000)); // real clock: a late focus return is the bug, and it lands after Base UI's own frames
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Title");
  });

  it("still returns focus to its anchor when it opens inside a dialog", async () => {
    function App() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <Dialog title="Outer" open onOpenChange={() => {}} presentation="dialog">
          <button ref={anchor} type="button" onClick={() => setOpen(true)}>Anchor</button>
          <Popover title="Inner" presentation="popover" open={open} onOpenChange={setOpen} anchor={anchor}>
            <Button>Inside</Button>
          </Popover>
        </Dialog>
      );
    }
    await render(<App />);
    const anchor = [...document.querySelectorAll("button")].find((button) => button.textContent === "Anchor")!;
    await act(async () => anchor.click());
    await expect.poll(() => document.querySelector('[data-ouro-popover-content]')?.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector('[data-ouro-popover-content]')).toBeNull();
    await expect.poll(() => document.activeElement).toBe(anchor);
  });

  it("returns focus to its anchor while a closing or hidden dialog elsewhere on the page holds none", async () => {
    function App() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          <div role="dialog" aria-label="Closing" data-ending-style="">
            <button type="button">Closing action</button>
          </div>
          <div hidden>
            <div role="dialog" aria-label="Hidden">
              <button type="button">Hidden action</button>
            </div>
          </div>
          <button ref={anchor} type="button" onClick={() => setOpen(true)}>Anchor</button>
          <Popover title="Details" presentation="popover" open={open} onOpenChange={setOpen} anchor={anchor}>
            <Button>Inside</Button>
          </Popover>
        </>
      );
    }
    await render(<App />);
    const anchor = [...document.querySelectorAll("button")].find((button) => button.textContent === "Anchor")!;
    await act(async () => anchor.click());
    await expect.poll(() => document.querySelector("[data-ouro-popover-content]")?.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-ouro-popover-content]")).toBeNull();
    await expect.poll(() => document.activeElement).toBe(anchor);
  });

  it("returns focus to its anchor when it closes while another popover holds focus", async () => {
    function App() {
      const anchor = useRef<HTMLButtonElement>(null);
      const other = useRef<HTMLButtonElement>(null);
      const [first, setFirst] = useState(true);
      return (
        <>
          <button ref={anchor} type="button">First anchor</button>
          <button ref={other} type="button">Second anchor</button>
          <Popover title="First" presentation="popover" open={first} onOpenChange={setFirst} anchor={anchor}>
            <Button>First inside</Button>
          </Popover>
          <Popover title="Second" presentation="popover" open onOpenChange={() => {}} anchor={other}>
            <Button onClick={() => setFirst(false)}>Close first</Button>
          </Popover>
        </>
      );
    }
    await render(<App />);
    const anchor = [...document.querySelectorAll("button")].find((button) => button.textContent === "First anchor")!;
    const findClose = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Close first");
    await expect.poll(findClose).toBeDefined();
    const closeFirst = findClose()!;
    await act(async () => closeFirst.focus());
    await act(async () => closeFirst.click());
    await expect.poll(() => [...document.querySelectorAll("[data-ouro-popover-content]")].some((panel) => panel.textContent?.includes("First inside"))).toBe(false);
    await expect.poll(() => document.activeElement).toBe(anchor);
  });

  it("returns focus to its anchor when it closes while focus is elsewhere in the dialog that holds the anchor", async () => {
    function App() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(true);
      return (
        <Dialog title="Outer" open onOpenChange={() => {}} presentation="dialog">
          <button ref={anchor} type="button">Anchor</button>
          <button type="button" onClick={() => setOpen(false)}>Close popover</button>
          <Popover title="Inner" presentation="popover" open={open} onOpenChange={setOpen} anchor={anchor}>
            <Button>Inside</Button>
          </Popover>
        </Dialog>
      );
    }
    await render(<App />);
    const anchor = [...document.querySelectorAll("button")].find((button) => button.textContent === "Anchor")!;
    const closer = [...document.querySelectorAll("button")].find((button) => button.textContent === "Close popover")!;
    await act(async () => closer.focus());
    await act(async () => closer.click());
    await expect.poll(() => document.querySelector("[data-ouro-popover-content]")).toBeNull();
    await expect.poll(() => document.activeElement).toBe(anchor);
  });

  it("returns focus to the button that opened it when its anchor ref holds no element", async () => {
    function App() {
      const [open, setOpen] = useState(false);
      const empty = useRef<HTMLElement>(null);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Opener</button>
          <Popover title="Loose" presentation="popover" open={open} onOpenChange={setOpen} anchor={empty}>
            <Button>Inside</Button>
          </Popover>
        </>
      );
    }
    await render(<App />);
    const opener = [...document.querySelectorAll("button")].find((button) => button.textContent === "Opener")!;
    await act(async () => opener.focus());
    await act(async () => opener.click());
    await expect.poll(() => document.querySelector("[data-ouro-popover-content]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(opener);
  });
});
