import { afterEach, describe, expect, it } from "vitest";
import { server } from "vitest/browser";
import { drawScrollThumbs, scrollOwed, scrollThumbsRef } from "~/lib/ouro/scroll-thumb";
import { watchLayoutReads } from "~/lib/ouro/testing/layout-reads";

const stops: (() => void)[] = [];
const hosts: HTMLElement[] = [];

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  hosts.splice(0).forEach((host) => host.remove());
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** Mounted, past the frame a thumb first shows in: the one after its first measure. */
const shown = async () => {
  await frame();
  await frame();
};

/** A positioned host with a 200 by 100 px scroller holding content of the given size, its thumbs drawn. */
async function scroller(content: { width: number; height: number }, style = "", className = "") {
  const host = document.createElement("div");
  host.style.cssText = "position: relative; padding: 16px; width: 260px";
  const element = document.createElement("div");
  element.style.cssText = `width: 200px; height: 100px; overflow: auto; ${style}`;
  element.className = className;
  const inner = document.createElement("div");
  inner.style.cssText = `width: ${content.width}px; height: ${content.height}px`;
  element.append(inner);
  host.append(element);
  document.body.append(host);
  hosts.push(host);
  stops.push(drawScrollThumbs(element));
  await shown();
  const thumb = (axis: "x" | "y") => host.querySelector<HTMLElement>(`[data-ouro-scroll-affordance="${axis}"]`)!;
  return { host, element, inner, y: thumb("y"), x: thumb("x") };
}

const box = (element: HTMLElement) => element.getBoundingClientRect();

describe("drawScrollThumbs", () => {
  it("shows a thumb on each axis that scrolls, sized by the share in view and placed by the scroll", async () => {
    const { element, y, x } = await scroller({ width: 800, height: 400 });
    expect(y.hidden).toBe(false);
    expect(x.hidden).toBe(false);
    expect(y.getAttribute("aria-hidden")).toBe("true");
    expect(y.dataset.slot).toBe("scroll-thumb");
    expect(getComputedStyle(y).opacity).not.toBe("0");
    const at = box(element);
    // Down the inline-end edge, 2px in: 4px wide, as long as the quarter of the content in view.
    expect(box(y).right).toBeCloseTo(at.right - 2, 0);
    expect(box(y).width).toBeCloseTo(4, 0);
    expect(box(y).top).toBeCloseTo(at.top + 2, 0);
    expect(box(y).height).toBeCloseTo((100 - 4) * (100 / 400), 0);
    // Across the bottom edge, as long as the quarter of the content in view.
    expect(box(x).bottom).toBeCloseTo(at.bottom - 2, 0);
    expect(box(x).height).toBeCloseTo(4, 0);
    expect(box(x).left).toBeCloseTo(at.left + 2, 0);
    expect(box(x).width).toBeCloseTo((200 - 4) * (200 / 800), 0);
    // Halfway down and across the content, each thumb is halfway along its track; at the end, at the end.
    element.scrollTop = 150;
    element.scrollLeft = 300;
    await frame();
    expect(box(y).top - at.top - 2).toBeCloseTo((96 - 24) / 2, 0);
    expect(box(x).left - at.left - 2).toBeCloseTo((196 - 49) / 2, 0);
    element.scrollTop = 300;
    await frame();
    expect(box(y).bottom).toBeCloseTo(at.bottom - 2, 0);
  });

  it("moves the thumb of a thousand-row list in the frame it scrolls in, reading only how far it is scrolled", async () => {
    const { element, inner, y } = await scroller({ width: 100, height: 0 });
    inner.remove();
    element.append(...Array.from({ length: 1000 }, (_, index) => Object.assign(document.createElement("div"), { textContent: `Row ${index + 1}` })));
    await expect.poll(() => y.hidden).toBe(false);
    await frame();
    const hidden = element.scrollHeight - element.clientHeight;
    const travel = 96 - y.getBoundingClientRect().height;
    const base = parseFloat(y.style.top);
    for (const at of [hidden / 3, hidden]) {
      const reads = watchLayoutReads();
      // A frame callback a scroll listener after the thumbs' asks for runs after theirs, before the frame is drawn: the thumb has moved by then.
      const drawn = new Promise<[string, string]>((resolve) => element.addEventListener("scroll", () => requestAnimationFrame(() => resolve([y.style.translate, y.style.top])), { once: true }));
      element.scrollTop = at;
      const [moved, placed] = await drawn;
      reads.stop();
      // Once the scroll ends the thumb takes its place and lets go of the translation, staying where it was drawn.
      const shown = y.getBoundingClientRect().top;
      await expect.poll(() => y.style.translate).toBe("");
      expect(y.getBoundingClientRect().top).toBeCloseTo(shown, 1);
      expect(getComputedStyle(y).translate).toBe("none");
      // Translated by the scroll, or already in its place if the scroll ended within the frame.
      expect(moved).toMatch(/^(0px [\d.]+px)?$/);
      expect((moved ? parseFloat(moved.split(" ")[1]!) : 0) + parseFloat(placed) - base).toBeCloseTo(travel * (element.scrollTop / hidden), 2);
      expect(reads.names().filter((name) => name !== "scrollTop")).toEqual([]);
    }
    expect(y.getBoundingClientRect().bottom).toBeCloseTo(element.getBoundingClientRect().bottom - 2, 0);
  });

  it("never draws a thumb where the scroll isn't, when the surface scrolls itself before its first frame is drawn", async () => {
    const host = document.createElement("div");
    host.style.cssText = "position: relative";
    const element = document.createElement("div");
    element.style.cssText = "width: 200px; height: 100px; overflow: auto";
    element.innerHTML = "<div style='height: 400px'></div>";
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    stops.push(drawScrollThumbs(element));
    // As TimeGrid opens at now: its own resize observer, made after the thumbs', scrolls the surface after they measure and
    // before the first frame is drawn, and the scroll event comes only in the next frame.
    const opens = new ResizeObserver(() => {
      element.scrollTop = 150;
      opens.disconnect();
    });
    opens.observe(element);
    const y = host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    // Where each frame drew the thumb, from the top of the scroller, read at the start of the next one's callbacks.
    const drawn: (number | null)[] = [];
    await new Promise<void>((resolve) => {
      const read = () => {
        drawn.push(y.hidden ? null : Math.round(box(y).top - box(element).top));
        if (drawn.length < 5) requestAnimationFrame(read);
        else resolve();
      };
      requestAnimationFrame(read);
    });
    // Halfway down: 2px in, then half of the 72px a 24px thumb travels on a 96px track.
    expect(drawn.filter((top) => top !== null && top !== 38)).toEqual([]);
    expect(drawn.at(-1)).toBe(38);
    // A surface already scrolled when its thumbs are drawn, with no scroll to come, shows it there too.
    const free = document.createElement("div");
    free.style.cssText = "width: 200px; height: 100px; overflow: auto";
    free.innerHTML = "<div style='height: 400px'></div>";
    host.append(free);
    free.scrollTop = 300;
    await frame();
    stops.push(drawScrollThumbs(free));
    await shown();
    // The thumbs come right after their scroller, down first.
    const end = free.nextElementSibling as HTMLElement;
    expect(end.hidden).toBe(false);
    expect(box(end).bottom).toBeCloseTo(box(free).bottom - 2, 0);
  });

  it("never draws a thumb on the way while the surface's content settles over its first frames", async () => {
    const host = document.createElement("div");
    host.style.cssText = "position: relative";
    const element = document.createElement("div");
    element.style.cssText = "width: 200px; height: 100px; overflow: auto";
    const inner = document.createElement("div");
    inner.style.height = "200px";
    element.append(inner);
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    stops.push(drawScrollThumbs(element));
    const y = host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    // As MessageList lays out its rows: the content grows over its first frames, and the frame after it has, the surface
    // goes to its end. Each frame reads where, from the top of the scroller, and how long the one before drew the thumb,
    // before the content changes again.
    const heights = [300, 400, 500];
    const drawn: (string | null)[] = [];
    await new Promise<void>((resolve) => {
      const step = () => {
        drawn.push(y.hidden ? null : `${Math.round(box(y).top - box(element).top)}x${Math.round(box(y).height)}`);
        const height = heights.shift();
        if (height !== undefined) inner.style.height = `${height}px`;
        if (drawn.length === 4) element.scrollTop = element.scrollHeight;
        if (drawn.length < 9) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    // At the end: 2px in, then all of the 72px a 24px thumb travels on a 96px track.
    expect(drawn.filter((at) => at !== null && at !== "74x24")).toEqual([]);
    expect(drawn.at(-1)).toBe("74x24");
  });

  it("never draws a thumb on the way when rows arrive in the frame it would first show in", async () => {
    const host = document.createElement("div");
    host.style.cssText = "position: relative";
    const element = document.createElement("div");
    element.style.cssText = "width: 200px; height: 100px; overflow: auto";
    element.innerHTML = "<div style='height: 200px'></div>";
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    stops.push(drawScrollThumbs(element));
    const y = host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    // A frame with nothing new, then, in the frame the thumbs would first show in, rows arrive as new children and the
    // surface goes to its end, before any resize report can say so.
    const drawn: (string | null)[] = [];
    await new Promise<void>((resolve) => {
      const step = () => {
        drawn.push(y.hidden ? null : `${Math.round(box(y).top - box(element).top)}x${Math.round(box(y).height)}`);
        if (drawn.length === 3) {
          element.append(Object.assign(document.createElement("div"), { style: "height: 300px" }));
          element.scrollTop = element.scrollHeight;
        }
        if (drawn.length < 9) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    // 400 of 500 hidden, at its end: 2px in, then all of the 72px a 24px thumb travels on a 96px track.
    expect(drawn.filter((at) => at !== null && at !== "74x24")).toEqual([]);
    expect(drawn.at(-1)).toBe("74x24");
  });

  it("still shows a thumb on a list that streams a row every frame from the start, while it streams", async () => {
    const host = document.createElement("div");
    host.style.cssText = "position: relative";
    const element = document.createElement("div");
    element.style.cssText = "width: 200px; height: 100px; overflow: auto";
    element.innerHTML = "<div style='height: 200px'></div>";
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    const started = performance.now();
    stops.push(drawScrollThumbs(element));
    const y = host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    // A row every frame for two seconds, as a reply streams in from the moment the chat mounts, keeping to its end.
    let shownAt: number | undefined;
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        if (!y.hidden) shownAt ??= now - started;
        if (now - started > 2000) return resolve();
        element.append(Object.assign(document.createElement("div"), { style: "height: 4px" }));
        element.scrollTop = element.scrollHeight;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    // Shown while the rows still came, which a wait for a quiet frame alone never allows: the limit, half a second, is
    // well inside the two seconds of rows however slow the runner's frames are.
    expect(shownAt).toBeDefined();
  });

  it("waits for a scroll its surface says is still to come before its thumb first shows", async () => {
    const host = document.createElement("div");
    host.style.cssText = "position: relative";
    const element = document.createElement("div");
    element.style.cssText = "width: 200px; height: 100px; overflow: auto";
    element.innerHTML = "<div style='height: 400px'></div>";
    // As a list whose find opens at its match does while the find's code loads.
    element.setAttribute(scrollOwed, "");
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    stops.push(drawScrollThumbs(element));
    const y = host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    // A few quiet frames, then, from a frame callback, the owed scroll lands at the end and the mark goes, as the find
    // scrolls to its match. Each frame reads where the one before drew the thumb.
    const drawn: (string | null)[] = [];
    await new Promise<void>((resolve) => {
      const step = () => {
        drawn.push(y.hidden ? null : `${Math.round(box(y).top - box(element).top)}x${Math.round(box(y).height)}`);
        if (drawn.length === 6) {
          element.scrollTop = element.scrollHeight;
          element.removeAttribute(scrollOwed);
        }
        if (drawn.length < 12) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    // At the end: 2px in, then all of the 72px a 24px thumb travels on a 96px track; never at the top it was leaving.
    expect(drawn.filter((at) => at !== null && at !== "74x24")).toEqual([]);
    expect(drawn.at(-1)).toBe("74x24");
  });

  it("still shows its thumb when a scroll its surface said was to come never does", async () => {
    const { element, y } = await scroller({ width: 100, height: 0 });
    stops.pop()!();
    element.firstElementChild!.setAttribute("style", "height: 400px");
    element.setAttribute(scrollOwed, "");
    stops.push(drawScrollThumbs(element));
    const thumb = element.nextElementSibling as HTMLElement;
    expect(thumb).not.toBe(y);
    await expect.poll(() => thumb.hidden).toBe(false);
    expect(element.hasAttribute(scrollOwed)).toBe(true);
  });

  it("keeps its track clear of the rounded corners of the nearest box around the scroller that has them", async () => {
    const { host, element, inner, y } = await scroller({ width: 100, height: 400 });
    // A box around the scroller's own parent, as a ScrollArea's viewport sits in its root in the app's rounded card.
    const card = document.createElement("div");
    card.style.borderRadius = "16px";
    host.before(card);
    card.append(host);
    hosts.push(card);
    // The thumbs measure when a box resizes.
    inner.style.height = "401px";
    await expect.poll(() => Math.round(box(y).top - box(element).top)).toBe(16);
    element.scrollTop = 300;
    await frame();
    expect(box(y).bottom).toBeCloseTo(box(element).bottom - 16, 0);
    expect(box(y).right).toBeCloseTo(box(element).right - 2, 0);
    // A corner rounder than a quarter of the scroller keeps the track clear by that quarter only, so the thumb still has room.
    card.style.borderRadius = "40px";
    inner.style.height = "402px";
    element.scrollTop = 0;
    await expect.poll(() => Math.round(box(y).top - box(element).top)).toBe(25);
  });

  it("moves each thumb before the frame it scrolls in is drawn, down and across, from where it came to rest after the last scroll", async () => {
    const { element, y, x } = await scroller({ width: 800, height: 400 });
    // Down: 300px hidden, a 24px thumb on a 96px track. Across: 600px hidden, a 49px thumb on a 196px track.
    const top = parseFloat(y.style.top);
    element.scrollTop = 100;
    await expect.poll(() => parseFloat(y.style.top)).toBeCloseTo(top + 24, 1);
    await expect.poll(() => y.style.translate).toBe("");
    // The scroll's end is held back, so the frame after the scroll moves the thumbs rather than placing them.
    const hold = (event: Event) => event.stopImmediatePropagation();
    document.addEventListener("scrollend", hold, true);
    try {
      const seen = new Promise<[string, string]>((resolve) => element.addEventListener("scroll", () => requestAnimationFrame(() => resolve([y.style.translate, x.style.translate])), { once: true }));
      element.scrollTop = 250;
      element.scrollLeft = 300;
      const [down, across] = await seen;
      // From the place it rested at: 60px along its track now, 24px of it already in its place.
      expect(down).toBe("0px 36px");
      expect(across).toMatch(/^73\.5px( 0px)?$/);
    } finally {
      document.removeEventListener("scrollend", hold, true);
    }
    // When the scroll ends, the thumb takes the place it was drawn at and lets go of the translation.
    element.dispatchEvent(new Event("scrollend"));
    await expect.poll(() => y.style.translate).toBe("");
    expect(parseFloat(y.style.top)).toBeCloseTo(top + 60, 1);
  });

  it("writes nothing in a scroll listener, so a surface's own listener after it reads the scroll position with no style to recompute", async () => {
    const { element, y } = await scroller({ width: 100, height: 400 });
    const before = y.style.cssText;
    const hold = (event: Event) => event.stopImmediatePropagation();
    document.addEventListener("scrollend", hold, true);
    try {
      const seen = new Promise<[string, string]>((resolve) =>
        element.addEventListener(
          "scroll",
          () => {
            const inListener = y.style.cssText;
            requestAnimationFrame(() => resolve([inListener, y.style.translate]));
          },
          { once: true },
        ),
      );
      element.scrollTop = 150;
      const [inListener, drawn] = await seen;
      expect(inListener).toBe(before);
      expect(drawn).toBe("0px 36px");
    } finally {
      document.removeEventListener("scrollend", hold, true);
    }
  });

  it("keeps a long scroll's thumb at least 24px long", async () => {
    const { y } = await scroller({ width: 100, height: 4000 });
    expect(box(y).height).toBeCloseTo(24, 0);
  });

  it("draws a thumb whose length is whole pixels where the share in view is not", async () => {
    const { y } = await scroller({ width: 100, height: 333 });
    expect(box(y).height).toBe(Math.round(box(y).height));
  });

  it("sits on the inline-end edge and runs from the inline start, right to left too", async () => {
    const { element, y, x } = await scroller({ width: 800, height: 400 }, "direction: rtl");
    const at = box(element);
    expect(box(y).left).toBeCloseTo(at.left + 2, 0);
    // At the start of a right-to-left scroll the thumb is at the right, and it runs left as the content scrolls.
    expect(box(x).right).toBeCloseTo(at.right - 2, 0);
    element.scrollLeft = -600;
    await frame();
    expect(box(x).left).toBeCloseTo(at.left + 2, 0);
  });

  it("draws none beside a scrollbar of the browser's that takes room, and none where nothing scrolls", async () => {
    const style = document.createElement("style");
    style.textContent = ".roomy::-webkit-scrollbar { width: 12px; height: 12px } .roomy::-webkit-scrollbar-thumb { background: gray }";
    document.head.append(style);
    try {
      const roomy = await scroller({ width: 800, height: 400 }, "", "roomy");
      // Headless WebKit draws a styled scrollbar that takes room; headless Chromium hides every scrollbar.
      const room = roomy.element.offsetWidth - roomy.element.clientWidth;
      expect(room).toBe(server.browser === "webkit" ? 12 : 0);
      expect(roomy.y.hidden).toBe(room > 0);
      expect(roomy.x.hidden).toBe(room > 0);
    } finally {
      style.remove();
    }
    const fits = await scroller({ width: 200, height: 100 });
    expect(fits.y.hidden).toBe(true);
    expect(fits.x.hidden).toBe(true);
    const clipped = await scroller({ width: 800, height: 400 }, "overflow: hidden");
    expect(clipped.y.hidden).toBe(true);
    expect(clipped.x.hidden).toBe(true);
  });

  it("follows content that changes, adds nothing to it, and takes the thumbs away when stopped", async () => {
    const { host, element, inner, y } = await scroller({ width: 100, height: 100 });
    expect(y.hidden).toBe(true);
    inner.style.height = "200px";
    await expect.poll(() => y.hidden).toBe(false);
    expect(box(y).height).toBeCloseTo(96 / 2, 0);
    const more = document.createElement("div");
    more.style.height = "200px";
    element.append(more);
    await expect.poll(() => Math.round(box(y).height)).toBe(Math.round(96 / 4));
    expect(element.scrollHeight).toBe(400);
    // Content that grows while the surface is scrolled keeps the scroll where it was, with no scroll to move the thumb:
    // measured again, it is placed from the scroll, 300 of 500 hidden along a 72px travel.
    element.scrollTop = 300;
    await expect.poll(() => Math.round(box(y).bottom)).toBe(Math.round(box(element).bottom - 2));
    more.style.height = "400px";
    await expect.poll(() => box(y).top - box(element).top).toBeCloseTo(2 + (72 * 300) / 500, 0);
    // The thumbs are beside the scroller, not in it, and say nothing to a screen reader.
    expect(element.contains(y)).toBe(false);
    expect(y.previousElementSibling).toBe(element);
    stops.pop()!();
    expect(host.querySelector("[data-ouro-scroll-affordance]")).toBeNull();
    const drawn = y.style.cssText;
    // Stopped, it no longer reads the scroller: a resize, a new child, a scroll and its end change nothing on the thumb it took away.
    inner.style.height = "600px";
    element.append(Object.assign(document.createElement("div"), { style: "height: 200px" }));
    element.scrollTop = 100;
    await frame();
    await frame();
    expect(element.scrollTop).toBe(100);
    expect(y.style.cssText).toBe(drawn);
    expect(host.querySelector("[data-ouro-scroll-affordance]")).toBeNull();
  });

  it("follows a change only to its content's padding, or to its own, that leaves each observed box its size (#5815)", async () => {
    const { element, inner, y } = await scroller({ width: 100, height: 200 }, "box-sizing: border-box");
    expect(box(y).height).toBeCloseTo(96 / 2, 0);
    // As MessageList makes room under its last message for a floating composer that grows as the person types: the
    // content's own box keeps its size, and only its padding grows.
    inner.style.boxSizing = "content-box";
    inner.style.paddingBottom = "120px";
    await expect.poll(() => box(y).height).toBeCloseTo((96 * 100) / 320, 0);
    // The scroller's own padding grows what it scrolls inside a border box that keeps its size.
    element.style.paddingBottom = "60px";
    expect(element.scrollHeight).toBeGreaterThan(320);
    await expect.poll(() => box(y).height).toBeCloseTo((96 * 100) / element.scrollHeight, 0);
  });

  it("drops the frames it was waiting for when it is stopped", async () => {
    const { host, element, y } = await scroller({ width: 100, height: 400 });
    // A scroll just before it stops leaves the thumb's move waiting for the frame's callbacks, and a child that comes
    // then leaves a look at the new children waiting too.
    const scrolled = new Promise((resolve) => element.addEventListener("scroll", resolve, { once: true }));
    element.scrollTop = 50;
    await scrolled;
    element.append(Object.assign(document.createElement("div"), { style: "height: 400px" }));
    await Promise.resolve();
    stops.pop()!();
    const drawn = y.style.cssText;
    await frame();
    await frame();
    expect(y.style.cssText).toBe(drawn);
    expect(host.querySelector("[data-ouro-scroll-affordance]")).toBeNull();
    // Stopped after its first measure and before the frame that shows its thumbs, it never shows them.
    const early = document.createElement("div");
    early.style.cssText = "width: 200px; height: 100px; overflow: auto";
    early.innerHTML = "<div style='height: 400px'></div>";
    document.body.append(early);
    hosts.push(early);
    const stop = drawScrollThumbs(early);
    const thumb = early.nextElementSibling as HTMLElement;
    await new Promise<void>((resolve) => {
      const after = new ResizeObserver(() => {
        after.disconnect();
        stop();
        resolve();
      });
      after.observe(early);
    });
    await frame();
    await frame();
    expect(thumb.hidden).toBe(true);
  });

  it("places the thumbs against a scrolled containing block, and against the page where there is none", async () => {
    const outer = document.createElement("div");
    outer.style.cssText = "position: relative; height: 120px; overflow: auto; border: 3px solid";
    const spacer = document.createElement("div");
    spacer.style.height = "80px";
    const element = document.createElement("div");
    // A border of its own: the thumb sits inside it, 2px from the scroller's padding edge.
    element.style.cssText = "width: 200px; height: 100px; overflow: auto; border: 3px solid";
    element.innerHTML = "<div style='height: 400px'></div>";
    const after = document.createElement("div");
    after.style.height = "200px";
    outer.append(spacer, element, after);
    document.body.append(outer);
    hosts.push(outer);
    outer.scrollTop = 50;
    stops.push(drawScrollThumbs(element));
    await shown();
    const y = outer.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    expect(box(y).top).toBeCloseTo(box(element).top + 3 + 2, 0);
    expect(box(y).right).toBeCloseTo(box(element).right - 3 - 2, 0);
    // With no positioned ancestor, the thumb is placed against the page, scrolled or not.
    const page = document.createElement("div");
    const free = document.createElement("div");
    free.style.cssText = "width: 200px; height: 100px; overflow: auto; margin-top: 40px";
    free.innerHTML = "<div style='height: 400px'></div>";
    page.append(free);
    document.body.append(page);
    hosts.push(page);
    stops.push(drawScrollThumbs(free));
    await shown();
    const pageThumb = page.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!;
    expect(box(pageThumb).top).toBeCloseTo(box(free).top + 2, 0);
    expect(box(pageThumb).right).toBeCloseTo(box(free).right - 2, 0);
  });
});

describe("scrollThumbsRef", () => {
  it("draws the thumbs for the element it is given, and takes them away when React lets it go", async () => {
    const host = document.createElement("div");
    host.style.position = "relative";
    const element = document.createElement("div");
    element.style.cssText = "height: 100px; overflow: auto";
    element.innerHTML = "<div style='height: 400px'></div>";
    host.append(element);
    document.body.append(host);
    hosts.push(host);
    expect(scrollThumbsRef(null)).toBeUndefined();
    const stop = scrollThumbsRef(element)!;
    await shown();
    expect(host.querySelector<HTMLElement>('[data-ouro-scroll-affordance="y"]')!.hidden).toBe(false);
    stop();
    expect(host.querySelector("[data-ouro-scroll-affordance]")).toBeNull();
  });
});
