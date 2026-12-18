import { Activity, type ReactNode, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, server, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { ScrollArea } from "~/components/ouro/scroll-area/scroll-area";
import { useScrolledUnder } from "~/lib/ouro/scroll-header";
import { watchLayoutReads } from "~/lib/ouro/testing/layout-reads";
import { act } from "~/lib/ouro/testing/act";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.width = "300px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  const area = host.querySelector<HTMLElement>('[data-ouro="scroll-area"]')!;
  return { host, area, viewport: area?.firstElementChild as HTMLElement };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const lines = Array.from({ length: 40 }, (_, index) => `Step ${index + 1}: stir.`);
const tall = (
  <div>
    {lines.map((line) => (
      <p key={line} style={{ margin: 0, height: 20, lineHeight: "20px" }}>
        {line}
      </p>
    ))}
  </div>
);
const wide = <div style={{ width: 900, height: 40 }}>A long row of tags</div>;

describe("ScrollArea", () => {
  it("scrolls its content inside the height the app gives it", async () => {
    const { area, viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    expect(area.getBoundingClientRect().height).toBe(160);
    expect(viewport.clientHeight).toBe(160);
    expect(viewport.scrollHeight).toBe(800);
    viewport.scrollTop = 200;
    expect(viewport.scrollTop).toBe(200);
  });

  it("grows with its content up to a max height", async () => {
    const { area } = await render(<ScrollArea className="max-h-40">{tall}</ScrollArea>);
    expect(area.getBoundingClientRect().height).toBe(160);
    const { area: short } = await render(
      <ScrollArea className="max-h-40">
        <p style={{ margin: 0, height: 40 }}>Short</p>
      </ScrollArea>,
    );
    expect(short.getBoundingClientRect().height).toBe(40);
  });

  it("draws a thin native scrollbar in the theme's muted color, and scrolls only the way it is asked to", async () => {
    const { viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    expect(getComputedStyle(viewport).overflowY).toBe("auto");
    expect(getComputedStyle(viewport).overflowX).toBe("hidden");
    expect(getComputedStyle(viewport).scrollbarWidth).toBe("thin");
    expect(getComputedStyle(viewport).scrollbarColor).not.toBe("auto");
    const { viewport: row } = await render(<ScrollArea orientation="horizontal">{wide}</ScrollArea>);
    expect(getComputedStyle(row).overflowX).toBe("auto");
    expect(getComputedStyle(row).overflowY).toBe("hidden");
    const { viewport: both } = await render(<ScrollArea orientation="both">{wide}</ScrollArea>);
    expect(getComputedStyle(both).overflowX).toBe("auto");
    expect(getComputedStyle(both).overflowY).toBe("auto");
  });

  it("reads no layout while mounting, so the commit forces none", async () => {
    await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    const watch = watchLayoutReads();
    // Stops as soon as the commit is done: the browser's resize report comes later, after layout, so it forces none.
    flushSync(() => root.render(<ScrollArea className="h-40" label="Method">{tall}</ScrollArea>));
    watch.stop();
    expect(watch.names()).toEqual([]);
  });

  it("keeps a vertical area's content to the viewport's width, so a child that cannot wrap does not widen the text beside it", async () => {
    const unbroken = "a".repeat(300);
    const { area, viewport } = await render(
      <ScrollArea className="h-40 w-[380px]" label="Method">
        <div>
          <p>Stir the sauce until it thickens, then pour it over the rice.</p>
          <Button>{unbroken}</Button>
        </div>
      </ScrollArea>,
    );
    expect(area.getBoundingClientRect().width).toBe(380);
    const content = viewport.firstElementChild as HTMLElement;
    const paragraph = content.querySelector("p")!;
    await expect.poll(() => paragraph.getBoundingClientRect().height).toBeGreaterThan(20);
    expect(content.getBoundingClientRect().width).toBe(viewport.clientWidth);
    expect(paragraph.getBoundingClientRect().width).toBeLessThanOrEqual(380);
  });

  it("lets a horizontal or both area's content grow wider than the viewport", async () => {
    const { viewport } = await render(
      <ScrollArea orientation="horizontal" className="w-[380px]">
        <div style={{ width: 900 }}>{tall}</div>
      </ScrollArea>,
    );
    const content = viewport.firstElementChild as HTMLElement;
    expect(content.getBoundingClientRect().width).toBe(900);
    const { viewport: both } = await render(
      <ScrollArea orientation="both" className="h-40 w-[380px]">
        <div style={{ width: 900 }}>{tall}</div>
      </ScrollArea>,
    );
    expect((both.firstElementChild as HTMLElement).getBoundingClientRect().width).toBe(900);
  });

  it("scrolls horizontally with orientation=horizontal", async () => {
    const { viewport } = await render(<ScrollArea orientation="horizontal">{wide}</ScrollArea>);
    expect(viewport.scrollWidth).toBe(900);
    await expect.poll(() => viewport.tabIndex).toBe(0);
  });

  it("draws its focus ring over a row that scrolls sideways, and keeps keyboard scrolling", async () => {
    const { area, viewport } = await render(
      <ScrollArea orientation="horizontal" label="Tags">
        {wide}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const ring = area.querySelector<HTMLElement>("[data-scroll-focus-ring]")!;
    expect(getComputedStyle(ring).outlineStyle).toBe("none");
    viewport.focus();
    expect(getComputedStyle(viewport).outlineStyle).toBe("none");
    expect(getComputedStyle(ring).outlineStyle).toBe("solid");
    expect(getComputedStyle(ring).outlineWidth).toBe("2px");
    // WebKit under Playwright scrolls a focused box with no arrow key, so it scrolls by script there.
    if (server.browser === "chromium") await userEvent.keyboard("{ArrowRight}");
    else viewport.scrollLeft = 40;
    await expect.poll(() => viewport.scrollLeft).toBeGreaterThan(0);
  });

  it("draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content", async () => {
    const { area, viewport } = await render(
      <ScrollArea className="h-40" label="Chats">
        <div style={{ position: "sticky", top: 0, zIndex: 10, height: 40, background: "var(--background)" }}>Chats</div>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    // At rest nothing lies over the content, so a contrast check sees the text's own background.
    const overlay = area.querySelector<HTMLElement>("[data-scroll-focus-ring]")!;
    expect(getComputedStyle(overlay).display).toBe("none");
    viewport.focus();
    expect(getComputedStyle(overlay).display).toBe("block");
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The ring's colour as pixels, and the area's pixels as the screen shows them.
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--ring");
    probe.fillRect(0, 0, 1, 1);
    const ring = [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    const image = new Image();
    image.src = `data:image/png;base64,${await page.screenshot({ save: false, element: area, animations: "disabled" })}`;
    await image.decode();
    const shot = document.createElement("canvas");
    shot.width = image.naturalWidth;
    shot.height = image.naturalHeight;
    const context = shot.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const scale = image.naturalWidth / area.getBoundingClientRect().width;
    const { width, height } = area.getBoundingClientRect();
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
    const header = viewport.querySelector<HTMLElement>("[style*='sticky']")!;
    const box = header.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + box.width / 2, box.top + 1)).toBe(header);
  });

  it("starts watching its size in the commit, so the observer's first report comes before the first frame is drawn (#4688)", async () => {
    const Real = globalThis.ResizeObserver;
    let made = 0;
    vi.stubGlobal("ResizeObserver", class extends Real {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        made++;
      }
    });
    let madeByLayoutEffects = -1;
    function Probe() {
      // Runs after the ScrollArea's layout effect in the same commit, and before any passive effect.
      useLayoutEffect(() => {
        madeByLayoutEffects = made;
      }, []);
      return null;
    }
    await render(<><ScrollArea className="h-40">{tall}</ScrollArea><Probe /></>);
    vi.unstubAllGlobals();
    // The area's own observer and its scroll thumbs'.
    expect(madeByLayoutEffects).toBe(2);
  });

  it("draws Ouro's scroll thumb beside the content while it overflows, down a vertical area and across a horizontal one", async () => {
    const { area, viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    const thumb = (from: HTMLElement, axis: "x" | "y") => from.querySelector<HTMLElement>(`:scope > [data-ouro-scroll-affordance="${axis}"]`)!;
    await expect.poll(() => thumb(area, "y").hidden).toBe(false);
    expect(thumb(area, "y").getBoundingClientRect().right).toBeCloseTo(viewport.getBoundingClientRect().right - 2, 0);
    const { area: row } = await render(<ScrollArea orientation="horizontal">{wide}</ScrollArea>);
    await expect.poll(() => thumb(row, "x").hidden).toBe(false);
    expect(thumb(row, "y").hidden).toBe(true);
  });

  it("says how far it is scrolled, from the scroll event", async () => {
    const { viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    const hidden = () => viewport.scrollHeight - viewport.clientHeight;
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    expect(viewport.hasAttribute("data-overflow-y-start")).toBe(false);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-start")).toBe("0px");
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe(`${hidden()}px`);
    expect(getComputedStyle(viewport).maskImage).toBe("none");
    viewport.scrollTop = 40;
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-start")).toBe(true);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-start")).toBe(`${viewport.scrollTop}px`);
    viewport.scrollTop = hidden();
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(false);
    // A row that scrolls sideways, or content that fits, marks no vertical overflow.
    const { viewport: row } = await render(<ScrollArea orientation="horizontal">{wide}</ScrollArea>);
    await act(async () => new Promise(requestAnimationFrame));
    expect(row.hasAttribute("data-overflow-y-start")).toBe(false);
    const { viewport: fits } = await render(<ScrollArea className="h-80">{<div style={{ height: 20 }} />}</ScrollArea>);
    await act(async () => new Promise(requestAnimationFrame));
    expect(fits.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("0px");
  });

  it("reads no style to know its viewport scrolls up and down: not on a scroll, nor when an Activity hides it and shows it again", async () => {
    const area = (mode: "visible" | "hidden", orientation: "vertical" | "horizontal" = "vertical") => (
      <Activity mode={mode}><ScrollArea className="h-40" orientation={orientation}>{tall}</ScrollArea></Activity>
    );
    const host = document.createElement("div");
    host.style.width = "300px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(area("visible")));
    const viewport = host.querySelector<HTMLElement>('[data-ouro-part="viewport"]')!;
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    // The area's own reads of its viewport's style, not the scroll thumbs', which measure their track from it after a resize.
    const own: Element[] = [];
    const read = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      if (!new Error().stack!.includes("scroll-thumb")) own.push(element);
      return read(element, pseudo);
    });
    viewport.scrollTop = 40;
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-start")).toBe(true);
    await act(async () => root.render(area("hidden")));
    await act(async () => root.render(area("visible")));
    viewport.scrollTop = 80;
    await expect.poll(() => viewport.style.getPropertyValue("--scroll-area-overflow-y-start")).toBe("80px");
    // A horizontal area's viewport does not scroll up and down, so it marks no vertical overflow, from its orientation.
    await act(async () => root.render(area("visible", "horizontal")));
    viewport.dispatchEvent(new Event("scroll"));
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-start")).toBe(false);
    expect(own.filter((element) => element === viewport)).toEqual([]);
  });

  it("marks no vertical overflow for content one pixel taller than its viewport, which only rounding makes", async () => {
    const { viewport } = await render(<ScrollArea className="h-40"><div style={{ height: 161 }} /></ScrollArea>);
    await expect.poll(() => viewport.scrollHeight - viewport.clientHeight).toBe(1);
    await act(async () => new Promise(requestAnimationFrame));
    viewport.dispatchEvent(new Event("scroll"));
    await act(async () => new Promise(requestAnimationFrame));
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("0px");
    expect(viewport.hasAttribute("data-overflow-y-end")).toBe(false);
  });

  it("pauses overflow and focusable updates while inert or resizing and flushes once when released", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("640px");
    const content = viewport.firstElementChild as HTMLElement;
    const query = vi.spyOn(viewport, "querySelector");

    // Scrolling reuses the cached focusable answer without re-querying the subtree.
    viewport.scrollTop = 40;
    await expect.poll(() => viewport.style.getPropertyValue("--scroll-area-overflow-y-start")).toBe("40px");
    expect(query).not.toHaveBeenCalled();

    // Resizing an enclosing split pauses overflow updates until the drag ends.
    host.setAttribute("data-ouro-resizing", "");
    content.style.height = "1000px";
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("600px");
    expect(query).not.toHaveBeenCalled();

    host.removeAttribute("data-ouro-resizing");
    await expect.poll(() => viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("800px");

    // An inert offscreen ancestor pauses overflow updates until revealed.
    query.mockClear();
    host.setAttribute("inert", "");
    content.style.height = "1200px";
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("800px");
    expect(query).not.toHaveBeenCalled();

    host.removeAttribute("inert");
    await expect.poll(() => viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe("1000px");
  });

  it("fades the edge that hides content sideways, until scrolled to the end, with no ring and no overlay", async () => {
    const { area, viewport } = await render(<ScrollArea orientation="horizontal" label="Tags" className="w-60">{wide}</ScrollArea>);
    const hidden = () => viewport.scrollWidth - viewport.clientWidth;
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(true);
    expect(viewport.hasAttribute("data-overflow-x-start")).toBe(false);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-end")).toBe(`${hidden()}px`);
    expect(viewport.style.getPropertyValue("--scroll-area-fade-left")).toBe("0px");
    expect(viewport.style.getPropertyValue("--scroll-area-fade-right")).toBe("32px");
    expect(getComputedStyle(viewport).maskImage).not.toBe("none");
    viewport.scrollLeft = 10;
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-start")).toBe(true);
    expect(viewport.style.getPropertyValue("--scroll-area-fade-left")).toBe("10px");
    viewport.scrollLeft = hidden();
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(false);
    expect(viewport.style.getPropertyValue("--scroll-area-fade-right")).toBe("0px");
    expect(viewport.style.getPropertyValue("--scroll-area-fade-left")).toBe("32px");
    // Scrolled to the end, only the start hides content, and its edge still fades.
    expect(getComputedStyle(viewport).maskImage).not.toBe("none");
    // Nothing lies over the content, and the keyboard still scrolls it.
    expect(getComputedStyle(area.querySelector("[data-scroll-focus-ring]")!).outlineStyle).toBe("none");
    viewport.scrollLeft = 0;
    viewport.focus();
    if (server.browser === "chromium") {
      await userEvent.keyboard("{ArrowRight}");
      await expect.poll(() => viewport.scrollLeft).toBeGreaterThan(0);
    }
    const { viewport: fits } = await render(<ScrollArea orientation="horizontal"><div style={{ width: 20 }} /></ScrollArea>);
    await act(async () => new Promise(requestAnimationFrame));
    expect(getComputedStyle(fits).maskImage).toBe("none");
  });

  it("toggles no sideways marker on a scroll that leaves both edges as they were", async () => {
    const { viewport } = await render(<ScrollArea orientation="horizontal" className="w-60"><div style={{ width: 600, height: 40, flex: "none" }} /></ScrollArea>);
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(true);
    viewport.scrollLeft = 10;
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-start")).toBe(true);
    const toggles = vi.spyOn(viewport, "toggleAttribute");
    viewport.scrollLeft = 20;
    viewport.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-start")).toBe("20px");
    expect(toggles).not.toHaveBeenCalled();
  });

  it("drops the fade once content that ran past the edge fits again", async () => {
    const { viewport } = await render(<ScrollArea orientation="horizontal" className="w-60"><div data-probe style={{ width: 600, height: 40, flex: "none" }} /></ScrollArea>);
    await expect.poll(() => getComputedStyle(viewport).maskImage).not.toBe("none");
    viewport.querySelector<HTMLElement>("[data-probe]")!.style.width = "20px";
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(false);
    expect(getComputedStyle(viewport).maskImage).toBe("none");
  });

  it("treats a single pixel of sideways overflow as a fit: no fade, no marks", async () => {
    const { viewport } = await render(<ScrollArea orientation="horizontal" className="w-60"><div data-probe style={{ width: 1, height: 40, flex: "none" }} /></ScrollArea>);
    const probe = viewport.querySelector<HTMLElement>("[data-probe]")!;
    probe.style.width = `${viewport.clientWidth + 1}px`;
    await act(async () => new Promise(requestAnimationFrame));
    expect(viewport.scrollWidth - viewport.clientWidth).toBe(1);
    expect(viewport.hasAttribute("data-overflow-x-end")).toBe(false);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-end")).toBe("0px");
    expect(viewport.style.getPropertyValue("--scroll-area-fade-right")).toBe("0px");
  });

  it("marks no sideways overflow on an area that scrolls only up and down, however wide its content", async () => {
    const { viewport } = await render(<ScrollArea orientation="vertical" label="Steps" className="w-60 h-20">{wide}</ScrollArea>);
    await expect.poll(() => viewport.scrollWidth > viewport.clientWidth).toBe(true);
    await act(async () => new Promise(requestAnimationFrame));
    expect(getComputedStyle(viewport).overflowX).toBe("hidden");
    expect(viewport.hasAttribute("data-overflow-x-end")).toBe(false);
    expect(viewport.hasAttribute("data-overflow-x-start")).toBe(false);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-end")).toBe("0px");
    expect(viewport.style.getPropertyValue("--scroll-area-fade-right")).toBe("0px");
    expect(getComputedStyle(viewport).maskImage).toBe("none");
  });

  it("reads the sideways distance from the right edge in a right-to-left area", async () => {
    const { viewport } = await render(<div dir="rtl"><ScrollArea orientation="horizontal" label="Tags" className="w-60">{wide}</ScrollArea></div>);
    const hidden = () => viewport.scrollWidth - viewport.clientWidth;
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(true);
    expect(viewport.hasAttribute("data-overflow-x-start")).toBe(false);
    viewport.scrollLeft = -10;
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-start")).toBe(true);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-start")).toBe("10px");
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-x-end")).toBe(`${hidden() - 10}px`);
    viewport.scrollLeft = -hidden();
    await expect.poll(() => viewport.hasAttribute("data-overflow-x-end")).toBe(false);
    expect(viewport.hasAttribute("data-overflow-x-start")).toBe(true);
  });

  it("is a keyboard-scrollable region named by label", async () => {
    const { area, viewport } = await render(
      <ScrollArea className="h-40" label="Method">
        {tall}
      </ScrollArea>,
    );
    const region = page.getByRole("region", { name: "Method" });
    await expect.element(region).toBeVisible();
    expect(region.element()).toBe(viewport);
    await expect.poll(() => viewport.tabIndex).toBe(0);
    viewport.focus();
    expect(getComputedStyle(area.querySelector("[data-scroll-focus-ring]")!).outlineStyle).toBe("solid");
    await userEvent.keyboard("{PageDown}");
    await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
  });

  it("adds no tab stop when the content fits", async () => {
    const { viewport } = await render(
      <ScrollArea className="h-40">
        <p>Short</p>
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(-1);
  });

  it("follows the content: a tab stop once it overflows, none again once it fits", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40" label="Method"><p>Short</p></ScrollArea>);
    await expect.poll(() => viewport.tabIndex).toBe(-1);
    const content = viewport.firstElementChild as HTMLElement;
    content.style.height = "600px";
    await expect.poll(() => viewport.tabIndex).toBe(0);
    content.style.height = "10px";
    await expect.poll(() => viewport.tabIndex).toBe(-1);
    expect(host.contains(viewport)).toBe(true);
  });

  it("gives no extra tab stop to a scrolling area whose content holds buttons, but keeps one for plain text", async () => {
    const { viewport: withButtons } = await render(
      <ScrollArea className="h-40">
        {lines.map((line) => (
          <Button key={line}>{line}</Button>
        ))}
      </ScrollArea>,
    );
    await expect.poll(() => withButtons.scrollHeight).toBeGreaterThan(withButtons.clientHeight);
    expect(withButtons.tabIndex).toBe(-1);
    const { viewport: plainText } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => plainText.tabIndex).toBe(0);
  });

  it("drops the tab stop once a button is added to content that scrolled with none", async () => {
    const { viewport, area } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => viewport.tabIndex).toBe(0);
    await act(async () => {
      viewport.prepend(area.ownerDocument.createElement("button"));
    });
    await expect.poll(() => viewport.tabIndex).toBe(-1);
  });

  it("reads sizes once for a burst of changes inside, in the next frame, not after each change", async () => {
    const { viewport, area } = await render(
      <ScrollArea className="h-40">
        <button disabled>Go</button>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const button = area.querySelector("button")!;
    const reads = vi.spyOn(viewport, "querySelector");
    const rafs = vi.spyOn(window, "requestAnimationFrame");
    const setProps = vi.spyOn(viewport.style, "setProperty");
    const toggles = vi.spyOn(viewport, "toggleAttribute");
    // Each change is heard on its own, before the next frame; the button ends as it began.
    for (const disabled of [false, true]) {
      button.disabled = disabled;
      await Promise.resolve();
    }
    expect(reads).not.toHaveBeenCalled();
    expect(rafs).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    // One focusable check in the next frame for the burst of mutations, with zero redundant attribute/style writes.
    expect(reads).toHaveBeenCalledTimes(1);
    expect(setProps).not.toHaveBeenCalled();
    expect(toggles).not.toHaveBeenCalled();

    // Mixing a self-tabindex record with a child disabled change in the same turn still schedules (records.some, not every).
    viewport.setAttribute("tabindex", "0");
    button.disabled = false;
    await expect.poll(() => viewport.tabIndex).toBe(-1);
  });

  it("schedules no update when a roving tabindex moves between focusable items, and still reads one that changes whether anything inside takes focus", async () => {
    const { viewport, area } = await render(
      <ScrollArea className="h-40">
        <button tabIndex={0}>One</button>
        <span tabIndex={-1}>Two</span>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(viewport.tabIndex).toBe(-1);
    const button = area.querySelector("button")!;
    const span = area.querySelector("span")!;
    const rafs = vi.spyOn(window, "requestAnimationFrame");
    const reads = vi.spyOn(viewport, "querySelector");
    button.tabIndex = -1;
    span.tabIndex = 0;
    await act(async () => new Promise((resolve) => setTimeout(resolve)));
    expect(rafs).not.toHaveBeenCalled();
    expect(reads).not.toHaveBeenCalled();

    // A tabindex that takes an element out of the tab order can leave the content with nothing to focus, so it is read.
    button.remove();
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(viewport.tabIndex).toBe(-1);
    span.tabIndex = -1;
    await expect.poll(() => viewport.tabIndex).toBe(0);
    // With nothing focusable inside, an element joining the tab order is read too, and the viewport gives up its own stop.
    span.tabIndex = 0;
    await expect.poll(() => viewport.tabIndex).toBe(-1);
  });

  it("establishes baseline overflow markers even when mounted inside [inert] and skips focusable queries on scroll-only updates", async () => {
    const { viewport } = await render(
      <div inert>
        <ScrollArea className="h-40">{tall}</ScrollArea>
      </div>,
    );
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    const reads = vi.spyOn(viewport, "querySelector");
    const toggles = vi.spyOn(viewport, "toggleAttribute");

    // Scrolling while paused (and after release) updates overflow markers without querying focusable descendants.
    viewport.scrollTop = 60;
    viewport.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(viewport.hasAttribute("data-overflow-y-start")).toBe(false);
    expect(reads).not.toHaveBeenCalled();

    const host = viewport.closest("[inert]") as HTMLElement;
    host.removeAttribute("inert");
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-start")).toBe(true);
    expect(reads).not.toHaveBeenCalled();

    // Subsequent unpaused scroll keeps both overflow flags unchanged (only CSS offsets update, zero redundant toggleAttribute).
    toggles.mockClear();
    viewport.scrollTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    expect(reads).not.toHaveBeenCalled();
    expect(toggles).not.toHaveBeenCalled();

    // Subsequent unpaused resize runs focusable check by default (check = true).
    const area = viewport.closest('[data-ouro="scroll-area"]') as HTMLElement;
    area.style.height = "120px";
    await expect.poll(() => reads.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps the overflow markers it set while display:none collapses its box, and returns to them without writing the same values again", async () => {
    const { viewport, area } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    const endBefore = viewport.style.getPropertyValue("--scroll-area-overflow-y-end");
    const set = vi.spyOn(viewport.style, "setProperty");
    area.style.display = "none";
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    expect(viewport.style.getPropertyValue("--scroll-area-overflow-y-end")).toBe(endBefore);
    area.style.display = "";
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(set).not.toHaveBeenCalled();
  });

  it("keeps the markers only while every dimension of its box reads zero", async () => {
    const { viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    const end = () => viewport.style.getPropertyValue("--scroll-area-overflow-y-end");
    const tallEnd = end();
    const read = (box: Partial<Record<"clientHeight" | "clientWidth" | "scrollHeight" | "scrollWidth", number>>) => {
      for (const key of ["clientHeight", "clientWidth", "scrollHeight", "scrollWidth"] as const) {
        Object.defineProperty(viewport, key, { configurable: true, get: () => box[key] ?? 0 });
      }
      viewport.dispatchEvent(new Event("scroll"));
    };
    const restore = () => {
      for (const key of ["clientHeight", "clientWidth", "scrollHeight", "scrollWidth"]) delete (viewport as unknown as Record<string, unknown>)[key];
      viewport.dispatchEvent(new Event("scroll"));
      expect(end()).toBe(tallEnd);
    };
    read({});
    expect(end()).toBe(tallEnd);
    expect(viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    restore();
    for (const box of [{ clientHeight: 50 }, { clientWidth: 300 }, { scrollWidth: 300 }]) {
      read(box);
      expect(end()).toBe("0px");
      expect(viewport.hasAttribute("data-overflow-y-end")).toBe(false);
      restore();
    }
    read({ scrollHeight: 100 });
    expect(end()).toBe("100px");
  });

  it("writes no overflow property again when an Activity hides its area and shows it again at the same size", async () => {
    const area = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <ScrollArea className="h-40">{tall}</ScrollArea>
      </Activity>
    );
    const host = document.createElement("div");
    host.style.width = "300px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(area("visible")));
    const viewport = host.querySelector<HTMLElement>('[data-ouro-part="viewport"]')!;
    await expect.poll(() => viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    const set = vi.spyOn(viewport.style, "setProperty");
    await act(async () => root.render(area("hidden")));
    await act(async () => root.render(area("visible")));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(viewport.hasAttribute("data-overflow-y-end")).toBe(true);
    expect(set).not.toHaveBeenCalled();
  });

  it("pauses layout reads while inside [inert] or [data-ouro-resizing], hands off nested blockers, and defers release flush to the next frame", async () => {
    const { viewport, area } = await render(
      <div data-testid="outer">
        <div data-testid="inner">
          <ScrollArea className="h-40">
            <button disabled>Go</button>
            {tall}
          </ScrollArea>
        </div>
      </div>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const outer = area.closest('[data-testid="outer"]') as HTMLElement;
    const inner = area.closest('[data-testid="inner"]') as HTMLElement;
    const button = area.querySelector("button")!;
    const reads = vi.spyOn(viewport, "querySelector");
    const disconnects = vi.spyOn(MutationObserver.prototype, "disconnect");
    const observes = vi.spyOn(MutationObserver.prototype, "observe");

    // Pause under nested blockers: outer resizing + inner inert. Multiple mid-drag updates attach pauseWatch once.
    outer.setAttribute("data-ouro-resizing", "");
    inner.setAttribute("inert", "");
    button.disabled = false;
    area.style.height = "140px";
    viewport.scrollTop = 20;
    viewport.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(reads).not.toHaveBeenCalled();
    const observesAfterPause = observes.mock.calls.filter(([t]) => t === inner).length;
    expect(observesAfterPause).toBe(1);

    // Toggling the attribute on the same blocker keeps watching it without re-observing or flushing.
    inner.setAttribute("inert", "");
    await Promise.resolve();
    expect(reads).not.toHaveBeenCalled();
    expect(observes.mock.calls.filter(([t]) => t === inner).length).toBe(1);

    // Removing the inner blocker disconnects the inner pause watcher and hands off to the outer blocker without flushing yet.
    const disconnectsBeforeHandoff = disconnects.mock.calls.length;
    inner.removeAttribute("inert");
    await Promise.resolve();
    expect(reads).not.toHaveBeenCalled();
    expect(disconnects.mock.calls.length).toBeGreaterThan(disconnectsBeforeHandoff);

    // Removing the outer blocker disconnects the outer pause watcher and schedules the flush into the next animation frame.
    const disconnectsBeforeRelease = disconnects.mock.calls.length;
    outer.removeAttribute("data-ouro-resizing");
    await Promise.resolve();
    expect(reads).not.toHaveBeenCalled();
    expect(disconnects.mock.calls.length).toBeGreaterThan(disconnectsBeforeRelease);

    await expect.poll(() => viewport.tabIndex).toBe(-1);
    expect(reads).toHaveBeenCalledTimes(1);

    // After a focusable-check flush (frameCheck reset to false), a scroll-only release performs zero focusable queries.
    outer.setAttribute("data-ouro-resizing", "");
    viewport.scrollTop = 40;
    viewport.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    outer.removeAttribute("data-ouro-resizing");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("follows a disabled button turning enabled, with no resize", async () => {
    const { viewport, area } = await render(
      <ScrollArea className="h-40">
        <button disabled>Go</button>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const button = area.querySelector("button")!;
    await act(async () => {
      button.disabled = false;
    });
    await expect.poll(() => viewport.tabIndex).toBe(-1);
    await act(async () => {
      button.disabled = true;
    });
    await expect.poll(() => viewport.tabIndex).toBe(0);
  });

  it("follows a link gaining or losing its href, with no resize", async () => {
    const { viewport, area } = await render(
      <ScrollArea className="h-40">
        <a>Go</a>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const link = area.querySelector("a")!;
    await act(async () => {
      link.setAttribute("href", "#top");
    });
    await expect.poll(() => viewport.tabIndex).toBe(-1);
    await act(async () => {
      link.removeAttribute("href");
    });
    await expect.poll(() => viewport.tabIndex).toBe(0);
  });

  it("follows a tabindex added to or removed from plain content, with no resize", async () => {
    const { viewport, area } = await render(
      <ScrollArea className="h-40">
        <div data-testid="probe" tabIndex={-1}>
          Go
        </div>
        {tall}
      </ScrollArea>,
    );
    await expect.poll(() => viewport.tabIndex).toBe(0);
    const div = area.querySelector('[data-testid="probe"]')!;
    await act(async () => {
      div.setAttribute("tabindex", "0");
    });
    await expect.poll(() => viewport.tabIndex).toBe(-1);
    await act(async () => {
      div.setAttribute("tabindex", "-1");
    });
    await expect.poll(() => viewport.tabIndex).toBe(0);
  });

  it("lets the page scroll on once the area reaches its end, unless contain is set", async () => {
    const { viewport } = await render(
      <ScrollArea className="h-40" label="Method">
        {tall}
      </ScrollArea>,
    );
    expect(getComputedStyle(viewport).overscrollBehaviorY).toBe("auto");
    const { viewport: contained } = await render(
      <ScrollArea className="h-40" label="Chat" contain>
        {tall}
      </ScrollArea>,
    );
    expect(getComputedStyle(contained).overscrollBehaviorY).toBe("contain");
    expect(getComputedStyle(contained).overscrollBehaviorX).toBe("contain");
  });

  it("passes attributes and a ref to the root, and lets layout classes win", async () => {
    let node: HTMLDivElement | null = null;
    const { area } = await render(
      <ScrollArea id="method" label="Method" className="mt-4 h-20 w-40" ref={(element) => void (node = element)}>
        {tall}
      </ScrollArea>,
    );
    expect(area.id).toBe("method");
    expect(node).toBe(area);
    expect(getComputedStyle(area).marginTop).toBe("16px");
    expect(area.getBoundingClientRect().width).toBe(160);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("ScrollArea development messages", () => {
  it.each([
    ["type", { type: "always" }, "type is not a prop; the scrollbar is the browser's own", "<ScrollArea>"],
    ["maxHeight", { maxHeight: 320 }, "maxHeight is not a prop", '<ScrollArea className="max-h-80">'],
    ["height", { height: "200px" }, "height is not a prop", '<ScrollArea className="h-72">'],
    ["orientation", { orientation: "x" }, 'orientation="x" is not an orientation; use "vertical", "horizontal", "both"', '<ScrollArea orientation="horizontal">'],
    ["orientation y", { orientation: "y" }, 'orientation="y" is not an orientation; use "vertical", "horizontal", "both"', '<ScrollArea orientation="vertical">'],
  ])("warns for %s with the fix", async (_name, extra, problem, fix) => {
    const { area } = await render(<ScrollArea {...({ children: tall, className: "h-40", ...extra } as unknown as Parameters<typeof ScrollArea>[0])} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] ScrollArea: ${problem}. Fix: ${fix}.`);
    for (const attribute of ["type", "maxheight", "height"]) expect(area.hasAttribute(attribute)).toBe(false);
  });

  it("warns when the area takes keyboard focus to scroll but has no name", async () => {
    const { viewport } = await render(<ScrollArea className="h-40">{tall}</ScrollArea>);
    await expect.poll(() => viewport.tabIndex).toBe(0);
    await expect
      .poll(() => warn.mock.calls.map((call: unknown[]) => call[0]))
      .toContain('[ouro-ui] ScrollArea: the area takes keyboard focus to scroll, and has no name. Fix: <ScrollArea label="Method">.');
  });

  it.each([
    ["a label", 0, <ScrollArea key="k0" className="h-40" label="Method">{tall}</ScrollArea>],
    // A focusable child can already take focus and scroll the viewport to it, so the viewport
    // itself needs no tab stop of its own, and so no name either.
    ["a focusable child", -1, <ScrollArea key="k1" className="h-40"><a href="#top">Top</a>{tall}</ScrollArea>],
    ["content that fits", -1, <ScrollArea key="k2" className="h-40"><p>Short</p></ScrollArea>],
  ] as const)("does not ask for a name with %s", async (_name, tabIndex, node) => {
    const { viewport } = await render(node);
    await expect.poll(() => viewport.tabIndex).toBe(tabIndex);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(warn).not.toHaveBeenCalled();
  });

  it("scrolls vertically for an unknown orientation", async () => {
    const { viewport } = await render(<ScrollArea {...({ children: tall, className: "h-40", orientation: "x" } as unknown as Parameters<typeof ScrollArea>[0])} />);
    expect(getComputedStyle(viewport).overflowY).toBe("auto");
  });

  it("checks the className", async () => {
    await render(
      <ScrollArea className="h-40 rounded-ouro-md border">
        {tall}
      </ScrollArea>,
    );
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] ScrollArea: "rounded-ouro-md" sets appearance, and className is for layout only. Fix: put the ScrollArea inside a <Card> for a frame.',
    );
  });

  it("renders to a string without warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <ScrollArea className="h-40 bg-muted" label="Method">
        {tall}
      </ScrollArea>,
    );
    expect(html).toContain('data-ouro="scroll-area"');
    expect(html).toContain('aria-label="Method"');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

const headerRows = Array.from({ length: 40 }, (_, index) => `Row ${index + 1}`).map((line) => (
  <p key={line} style={{ margin: 0, height: 20, lineHeight: "20px" }}>
    {line}
  </p>
));
const plainHeader = <div style={{ height: 52 }}>Inbox</div>;

describe("ScrollArea header part", () => {
  it("scrolls focus clear of the header with scroll-padding-top, and drops it with the header", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40" header={plainHeader}><button type="button" style={{ marginTop: 600 }}>Far</button></ScrollArea>);
    const part = host.querySelector<HTMLElement>('[data-slot="scroll-area-header"]')!;
    await expect.poll(() => viewport.style.scrollPaddingTop).toBe(`${part.offsetHeight}px`);
    host.querySelector("button")!.focus();
    await expect.poll(() => host.querySelector("button")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(part.getBoundingClientRect().bottom);
    const root = roots[roots.length - 1]!;
    await act(async () => root.render(<ScrollArea className="h-40">{headerRows}</ScrollArea>));
    expect(host.querySelector('[data-slot="scroll-area-header"]')).toBeNull();
    expect(viewport.style.scrollPaddingTop).toBe("");
  });

  it("allows overlap on the header part only once content is scrolled under it", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40" header={plainHeader}>{headerRows}</ScrollArea>);
    const part = () => host.querySelector<HTMLElement>('[data-slot="scroll-area-header"]')!;
    expect(part().hasAttribute("data-ouro-allow")).toBe(false);
    expect(part().hasAttribute("data-ouro-allow-why")).toBe(false);
    viewport.scrollTop = 40;
    await expect.poll(() => part().getAttribute("data-ouro-allow")).toBe("overlap");
    expect(part().getAttribute("data-ouro-allow-why")).toBe("scrolls under");
    viewport.scrollTop = 0;
    await expect.poll(() => part().hasAttribute("data-ouro-allow")).toBe(false);
  });

  it("renders no header part without a header", async () => {
    const { host } = await render(<ScrollArea className="h-40">{headerRows}</ScrollArea>);
    expect(host.querySelector('[data-slot="scroll-area-header"]')).toBeNull();
  });
});

describe("ScrollArea header slot with plain elements", () => {
  const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  const strip = (extra: object = {}) => (
    <div style={{ display: "flex", flexDirection: "column", height: 240, ...extra }}>
      <div data-test-harness="" style={{ height: 44, background: "rgb(255, 255, 255)", ...extra }}>Actions</div>
      <ScrollArea className="min-h-0 flex-1" label="List">{headerRows}</ScrollArea>
    </div>
  );
  const message = '[ouro-ui] ScrollArea: an opaque strip above the area cuts its content off at a hard edge. Fix: <ScrollArea header={<PaneHeader flush title="Inbox" />}>.';

  it("names the header slot when an opaque borderless strip sits above the area in a column", async () => {
    await render(strip());
    await expect.poll(() => warn.mock.calls.some(([text]: unknown[]) => text === message)).toBe(true);
  });

  it.each([
    ["a bordered strip", { borderBottom: "1px solid gray" }],
    ["a translucent strip", { background: "rgba(255, 255, 255, 0.5)" }],
    ["a blurred strip", { backdropFilter: "blur(8px)" }],
    ["a tall block", { height: 200 }],
  ])("is quiet for %s", async (_name, extra) => {
    await render(
      <div style={{ display: "flex", flexDirection: "column", height: 400 }}>
        <div data-test-harness="" style={{ height: 44, background: "rgb(255, 255, 255)", ...extra }}>Actions</div>
        <ScrollArea className="min-h-0 flex-1" label="List">{headerRows}</ScrollArea>
      </div>,
    );
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
  });

  it("is quiet when the area holds its header, or sits outside a column", async () => {
    await render(
      <div style={{ display: "flex", flexDirection: "column", height: 240 }}>
        <div data-test-harness="" style={{ height: 44, background: "rgb(255, 255, 255)" }}>Actions</div>
        <ScrollArea className="min-h-0 flex-1" header={plainHeader}>{headerRows}</ScrollArea>
      </div>,
    );
    await render(
      <div style={{ display: "flex", flexDirection: "row", height: 240 }}>
        <div data-test-harness="" style={{ width: 300, background: "rgb(255, 255, 255)" }}>Side</div>
        <ScrollArea className="min-h-0 flex-1" label="List">{headerRows}</ScrollArea>
      </div>,
    );
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
  });

  it("judges a strip by its height: 120px is a shelf, 121px is not", async () => {
    await render(strip({ height: 121 }));
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
    await render(strip({ height: 120 }));
    await expect.poll(() => warn.mock.calls.some(([text]: unknown[]) => text === message)).toBe(true);
  });

  it("is quiet for an empty strip with no height", async () => {
    await render(strip({ height: 0 }));
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
  });

  it("is quiet with no strip above, and treats header={false} and null as no header", async () => {
    const { host } = await render(
      <div style={{ display: "flex", flexDirection: "column", height: 240 }}>
        <ScrollArea className="min-h-0 flex-1" header={false}>{headerRows}</ScrollArea>
      </div>,
    );
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
    expect(host.querySelector('[data-slot="scroll-area-header"]')).toBeNull();
    await render(<ScrollArea className="h-40" header={null}>{headerRows}</ScrollArea>);
    expect(document.querySelectorAll('[data-slot="scroll-area-header"]')).toHaveLength(0);
  });
});

describe("useScrolledUnder", () => {
  function Probe() {
    return <span data-probe="">{String(useScrolledUnder())}</span>;
  }

  it("is undefined outside a held header, and follows the scroll inside one", async () => {
    const outside = await render(<Probe />);
    expect(outside.host.querySelector("[data-probe]")!.textContent).toBe("undefined");
    const { host, viewport } = await render(<ScrollArea className="h-40" header={<Probe />}>{headerRows}</ScrollArea>);
    const text = () => host.querySelector("[data-probe]")!.textContent;
    expect(text()).toBe("false");
    viewport.scrollTop = 40;
    await expect.poll(text).toBe("true");
    viewport.scrollTop = 0;
    await expect.poll(text).toBe("false");
  });

  it("starts scrolled when the area is already scrolled as the header arrives", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40">{headerRows}</ScrollArea>);
    viewport.scrollTop = 40;
    const root = roots[roots.length - 1]!;
    await act(async () => root.render(<ScrollArea className="h-40" header={<Probe />}>{headerRows}</ScrollArea>));
    await expect.poll(() => host.querySelector("[data-probe]")!.textContent).toBe("true");
    await act(async () => root.render(<ScrollArea className="h-40">{headerRows}</ScrollArea>));
    expect(viewport.style.scrollPaddingTop).toBe("");
  });
});

describe("ScrollArea header sync wiring", () => {
  const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

  it("reads false on every render it starts, never a stale true from before", async () => {
    const seen: (boolean | undefined)[] = [];
    function Record() {
      seen.push(useScrolledUnder());
      return <span />;
    }
    const { viewport } = await render(<ScrollArea className="h-40" header={<Record />}>{headerRows}</ScrollArea>);
    expect(seen[0]).toBe(false);
    viewport.scrollTop = 40;
    await expect.poll(() => seen[seen.length - 1]).toBe(true);
    const root = roots[roots.length - 1]!;
    await act(async () => root.render(<ScrollArea className="h-40">{headerRows}</ScrollArea>));
    seen.length = 0;
    await act(async () => root.render(<ScrollArea className="h-40" header={<Record />}>{headerRows}</ScrollArea>));
    expect(seen[0]).toBe(false);
  });

  it("reads the scroll as the header arrives, without waiting for a scroll event", async () => {
    const { host, viewport } = await render(<ScrollArea className="h-40">{headerRows}</ScrollArea>);
    viewport.scrollTop = 40;
    await frames();
    const root = roots[roots.length - 1]!;
    function Show() {
      return <span data-probe="">{String(useScrolledUnder())}</span>;
    }
    await act(async () => root.render(<ScrollArea className="h-40" header={<Show />}>{headerRows}</ScrollArea>));
    expect(host.querySelector("[data-probe]")!.textContent).toBe("true");
  });

  it("listens passively to the scroll, and lets go of the listener and the size observer when the header goes", async () => {
    const add = vi.spyOn(EventTarget.prototype, "addEventListener");
    const remove = vi.spyOn(EventTarget.prototype, "removeEventListener");
    const Real = globalThis.ResizeObserver;
    let disconnected = 0;
    vi.stubGlobal("ResizeObserver", class extends Real {
      override disconnect() {
        disconnected++;
        super.disconnect();
      }
    });
    const passiveScrolls = () => add.mock.calls.filter(([type, , options]) => type === "scroll" && (options as AddEventListenerOptions | undefined)?.passive === true).length;
    const scrollRemovals = () => remove.mock.calls.filter(([type]) => type === "scroll").length;
    try {
      await render(<ScrollArea className="h-40">{headerRows}</ScrollArea>);
      const without = passiveScrolls();
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      add.mockClear();
      remove.mockClear();
      disconnected = 0;
      await render(<ScrollArea className="h-40" header={<header>Title</header>}>{headerRows}</ScrollArea>);
      expect(passiveScrolls()).toBe(without + 1);
      const root = roots[roots.length - 1]!;
      const removalsBefore = scrollRemovals();
      const disconnectedBefore = disconnected;
      await act(async () => root.render(<ScrollArea className="h-40">{headerRows}</ScrollArea>));
      expect(scrollRemovals()).toBe(removalsBefore + 1);
      expect(disconnected).toBe(disconnectedBefore + 1);
    } finally {
      add.mockRestore();
      remove.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe("ScrollArea opaque strip check cleanup", () => {
  const message = '[ouro-ui] ScrollArea: an opaque strip above the area cuts its content off at a hard edge. Fix: <ScrollArea header={<PaneHeader flush title="Inbox" />}>.';
  const shelf = (header: ReactNode) => (
    <div style={{ display: "flex", flexDirection: "column", height: 240 }}>
      <div data-test-harness="" style={{ height: 44, background: "rgb(255, 255, 255)" }}>Actions</div>
      <ScrollArea className="min-h-0 flex-1" label="List" header={header}>{headerRows}</ScrollArea>
    </div>
  );

  it("cancels the frame it asked for when the area goes before it comes", async () => {
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    try {
      const cancelled = async (header: ReactNode) => {
        await render(shelf(header));
        cancel.mockClear();
        await act(async () => roots.splice(0).forEach((root) => root.unmount()));
        return cancel.mock.calls.length;
      };
      const held = await cancelled(plainHeader);
      expect(await cancelled(false)).toBe(held + 1);
    } finally {
      cancel.mockRestore();
    }
  });

  it("checks again when the area stops holding a header", async () => {
    await render(shelf(plainHeader));
    await act(async () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(warn).not.toHaveBeenCalledWith(message);
    const root = roots[roots.length - 1]!;
    await act(async () => root.render(shelf(false)));
    await expect.poll(() => warn.mock.calls.some(([text]: unknown[]) => text === message)).toBe(true);
  });
});

describe("ScrollArea opaque strip check edges", () => {
  const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  const message = '[ouro-ui] ScrollArea: an opaque strip above the area cuts its content off at a hard edge. Fix: <ScrollArea header={<PaneHeader flush title="Inbox" />}>.';
  const column = (display: string, direction?: string) => (
    <div style={{ display, flexDirection: direction as "row", height: 240, width: 300 }}>
      <div data-test-harness="" style={{ height: 44, background: "rgb(255, 255, 255)" }}>Actions</div>
      <ScrollArea className="min-h-0 flex-1" label="List">{headerRows}</ScrollArea>
    </div>
  );

  it("is quiet in a block parent and in an inline-flex row", async () => {
    await render(column("block", "column"));
    await render(column("inline-flex", "row"));
    await frames();
    expect(warn).not.toHaveBeenCalledWith(message);
  });

  it("flags an inline-flex column too", async () => {
    await render(column("inline-flex", "column"));
    await expect.poll(() => warn.mock.calls.some(([text]: unknown[]) => text === message)).toBe(true);
  });

  it("is quiet when the area unmounts before the frame that reads the strip", async () => {
    const { host } = await render(<div />);
    const root = roots[roots.length - 1]!;
    flushSync(() => root.render(column("flex", "column")));
    flushSync(() => root.render(<div />));
    await frames();
    expect(host.querySelector('[data-ouro="scroll-area"]')).toBeNull();
    expect(warn).not.toHaveBeenCalledWith(message);
  });
});
