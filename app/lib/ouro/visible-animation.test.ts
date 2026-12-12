import { afterEach, describe, expect, it, vi } from "vitest";
import { visibleAnimation } from "~/lib/ouro/visible-animation";

let host: HTMLElement;
const cleanups: (() => void)[] = [];
const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  host?.remove();
  vi.restoreAllMocks();
});

function render(html: string): SVGSVGElement[] {
  host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  const icons = [...host.querySelectorAll("svg")];
  for (const icon of icons) {
    icon.setAttribute("data-ouro-spinner", "");
    icon.style.cssText = "width:20px;height:20px;animation:ouro-spin .8s linear infinite";
    cleanups.push(visibleAnimation(icon));
  }
  return icons;
}

const running = (icon: Element) => icon.getAnimations().some((animation) => animation.playState === "running");

describe("visibleAnimation", () => {
  it("registers without reading layout and resumes before its first shown frame", async () => {
    const read = vi.spyOn(Element.prototype, "getBoundingClientRect");
    const [icon] = render("<svg></svg>");
    expect(read).not.toHaveBeenCalled();
    expect(running(icon!)).toBe(false);
    const firstFrame = new Promise<boolean>((resolve) => {
      const after = new ResizeObserver(() => {
        after.disconnect();
        resolve(running(icon!));
      });
      after.observe(icon!);
    });
    expect(await firstFrame).toBe(true);
  });

  it("reads no layout on later updates, taking sizes from the resize observer", async () => {
    const [icon] = render("<div><svg></svg></div>");
    await frames();
    const read = vi.spyOn(Element.prototype, "getBoundingClientRect");
    icon!.parentElement!.style.opacity = "0";
    await frames();
    expect(running(icon!)).toBe(false);
    icon!.parentElement!.style.opacity = "1";
    await frames();
    expect(running(icon!)).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("checks every icon once a frame however many batches of changes the frame holds", async () => {
    const icons = render("<div><svg></svg></div>".repeat(40));
    await frames();
    const check = vi.spyOn(Element.prototype, "checkVisibility");
    for (let i = 0; i < 5; i++) {
      const p = document.createElement("p");
      document.body.append(p);
      p.remove();
      await Promise.resolve();
    }
    await frames();
    expect(check).toHaveBeenCalledTimes(icons.length);
  });

  it("follows an icon that a :has() rule shows and hides from a change elsewhere", async () => {
    const style = document.createElement("style");
    style.textContent = ".pane:has([data-open]) .far { opacity: 0 }";
    document.head.append(style);
    cleanups.push(() => style.remove());
    const [icon] = render('<div class="pane"><div class="far"><svg></svg></div><div id="trigger"></div></div>');
    const trigger = host.querySelector<HTMLElement>("#trigger")!;
    await frames();
    expect(running(icon!)).toBe(true);
    trigger.setAttribute("data-open", "");
    await frames();
    expect(running(icon!)).toBe(false);
    trigger.removeAttribute("data-open");
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it("keeps closed details still, except their shown summary, and resumes on open", async () => {
    const [summary, content, direct] = render("<details><summary><svg></svg>More</summary><div><svg></svg></div><svg></svg></details>");
    await frames();
    expect([summary!, content!, direct!].map(running)).toEqual([true, false, false]);
    host.querySelector("details")!.open = true;
    await frames();
    expect([summary!, content!, direct!].map(running)).toEqual([true, true, true]);
    host.querySelector("details")!.open = false;
    await frames();
    expect([summary!, content!, direct!].map(running)).toEqual([true, false, false]);
  });

  it("reads ancestor classes and data states, not just inline styles", async () => {
    const [icon] = render('<style>.not-shown, [data-closed="true"] {opacity:0}</style><div class="not-shown"><svg></svg></div>');
    expect(running(icon!)).toBe(false);
    const ancestor = icon!.parentElement!;
    ancestor.className = "";
    await frames();
    expect(running(icon!)).toBe(true);
    ancestor.setAttribute("data-closed", "true");
    await frames();
    expect(running(icon!)).toBe(false);
    ancestor.removeAttribute("data-closed");
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it("pauses a pulse for an empty axis or an inert ancestor and resumes it on reveal", async () => {
    const [icon] = render("<div><svg></svg></div>");
    icon!.style.animation = "ouro-pulse 1.6s ease-in-out infinite";
    await frames();
    for (const axis of ["width", "height"] as const) {
      icon!.style[axis] = "0px";
      await frames();
      expect(running(icon!)).toBe(false);
      icon!.style[axis] = "20px";
      await frames();
      expect(running(icon!)).toBe(true);
    }
    icon!.parentElement!.inert = true;
    await frames();
    expect(running(icon!)).toBe(false);
    icon!.parentElement!.inert = false;
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it("tracks visibility controlled by siblings and replacement stylesheets", async () => {
    const [icon] = render('<style>.closed + .panel {opacity:0}</style><div class="closed"></div><div class="panel"><svg></svg></div>');
    const sibling = host.querySelector<HTMLElement>(".closed")!;
    expect(running(icon!)).toBe(false);
    sibling.className = "";
    await frames();
    expect(running(icon!)).toBe(true);
    host.querySelector("style")!.textContent = ".panel {opacity:0}";
    await frames();
    expect(running(icon!)).toBe(false);
    host.querySelector("style")!.textContent = ".panel {opacity:1}";
    await frames();
    expect(running(icon!)).toBe(true);
    const text = host.querySelector("style")!.firstChild!;
    text.nodeValue = ".panel {opacity:0}";
    await frames();
    expect(running(icon!)).toBe(false);
    text.nodeValue = ".panel {opacity:1}";
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it("ignores its own markers without dropping other changes in the same mutation batch", async () => {
    const [first, second] = render("<svg></svg><svg></svg>");
    await frames();
    const read = vi.spyOn(second!, "checkVisibility");
    first!.setAttribute("data-ouro-animation-paused", "");
    await frames();
    expect(read).not.toHaveBeenCalled();
    host.style.opacity = "0";
    first!.removeAttribute("data-ouro-animation-paused");
    await frames();
    expect(running(second!)).toBe(false);
  });

  it("tracks checkedness changed by native input without another focus or pointer event", async () => {
    const [icon] = render('<style>.panel:has(input:checked) {opacity:0}</style><div class="panel"><input type="checkbox"><svg></svg></div>');
    const input = host.querySelector("input")!;
    input.focus();
    input.click();
    await frames();
    expect(running(icon!)).toBe(false);
    input.click();
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it.each(["toggle", "focusin", "focusout", "pointerover", "pointerout", "input", "change", "animationend", "animationcancel", "resize"])("refreshes visibility on %s without an attribute mutation", async (type) => {
    const [icon] = render('<style>.panel:has(input:checked) {opacity:0}</style><div class="panel"><input type="checkbox"><svg></svg></div>');
    await frames();
    const input = host.querySelector("input")!;
    const target = type === "resize" ? window : input;
    input.checked = true;
    target.dispatchEvent(new Event(type, { bubbles: true }));
    expect(running(icon!)).toBe(false);
    input.checked = false;
    target.dispatchEvent(new Event(type, { bubbles: true }));
    expect(running(icon!)).toBe(true);
  });

  it("pauses after a fade out and resumes during a fade in, without a loop at rest", async () => {
    const [icon] = render('<div style="transition:opacity 160ms linear"><svg></svg></div>');
    const ancestor = icon!.parentElement!;
    await frames();
    ancestor.style.opacity = "0";
    await expect.poll(() => running(icon!)).toBe(false);
    expect(getComputedStyle(ancestor).opacity).toBe("0");
    ancestor.style.opacity = "1";
    await expect.poll(() => running(icon!)).toBe(true);
    await expect.poll(() => ancestor.getAnimations().length).toBe(0);
    const read = vi.spyOn(icon!, "checkVisibility");
    await frames();
    expect(read).not.toHaveBeenCalled();
  });

  it("pauses at the end of a visibility transition and resumes when revealed", async () => {
    const [icon] = render('<div style="transition:visibility 160ms linear"><svg></svg></div>');
    const ancestor = icon!.parentElement!;
    await frames();
    ancestor.style.visibility = "hidden";
    await expect.poll(() => running(icon!)).toBe(false);
    expect(getComputedStyle(ancestor).visibility).toBe("hidden");
    ancestor.style.visibility = "visible";
    await expect.poll(() => running(icon!)).toBe(true);
    await expect.poll(() => ancestor.getAnimations().length).toBe(0);
  });

  it("shares observers and disconnects them when the last active icon leaves", async () => {
    const mutations = vi.spyOn(MutationObserver.prototype, "disconnect");
    const resize = vi.spyOn(ResizeObserver.prototype, "disconnect");
    const unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    const windowAdded = vi.spyOn(window, "addEventListener");
    const windowRemoved = vi.spyOn(window, "removeEventListener");
    const [first, second] = render("<svg></svg><svg></svg>");
    const documentEvents = added.mock.calls.slice();
    const windowEvents = windowAdded.mock.calls.slice();
    const reads = vi.spyOn(second!, "checkVisibility");
    cleanups.shift()!();
    expect(unobserve).toHaveBeenCalledWith(first);
    expect(mutations).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    expect(windowRemoved).not.toHaveBeenCalled();
    host.style.opacity = "0";
    await frames();
    expect(running(second!)).toBe(false);
    expect(first!.hasAttribute("data-ouro-animation-paused")).toBe(false);
    cleanups.shift()!();
    expect(mutations).toHaveBeenCalledOnce();
    expect(resize).toHaveBeenCalledOnce();
    for (const args of documentEvents) expect(removed).toHaveBeenCalledWith(...args);
    for (const args of windowEvents) expect(windowRemoved).toHaveBeenCalledWith(...args);
    reads.mockClear();
    host.style.opacity = "1";
    await frames();
    expect(reads).not.toHaveBeenCalled();
  });

  it("stops sampling a removed fading subtree while another icon stays mounted", async () => {
    const [first, second] = render("<div><svg></svg></div><svg></svg>");
    const ancestor = first!.parentElement!;
    await frames();
    // Hold the lifecycle open: a native transitioncancel could hide a stale sampler on removal.
    const queued = vi.spyOn(window, "requestAnimationFrame");
    const cancelled = vi.spyOn(window, "cancelAnimationFrame");
    ancestor.dispatchEvent(new TransitionEvent("transitionrun", { propertyName: "opacity", bubbles: true }));
    expect(queued).toHaveBeenCalledOnce();
    cleanups.shift()!();
    expect(cancelled).toHaveBeenCalledWith(queued.mock.results[0]!.value);
    ancestor.remove();
    await frames();
    const read = vi.spyOn(second!, "checkVisibility");
    await frames();
    expect(read).not.toHaveBeenCalled();
    second!.parentElement!.dispatchEvent(new TransitionEvent("transitionrun", { propertyName: "opacity", bubbles: true }));
    await frames();
    expect(read).toHaveBeenCalled();
    second!.parentElement!.dispatchEvent(new TransitionEvent("transitioncancel", { propertyName: "opacity", bubbles: true }));
    await frames();
    read.mockClear();
    await frames();
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps sampling the remaining fade when a different fading icon leaves", async () => {
    const [first, second] = render("<div><svg></svg></div><div><svg></svg></div><svg></svg>");
    await frames();
    for (const icon of [first!, second!]) icon.parentElement!.dispatchEvent(new TransitionEvent("transitionrun", { propertyName: "opacity", bubbles: true }));
    cleanups.shift()!();
    first!.parentElement!.remove();
    await frames();
    const read = vi.spyOn(second!, "checkVisibility");
    await frames();
    expect(read).toHaveBeenCalled();
    second!.parentElement!.dispatchEvent(new TransitionEvent("transitionend", { propertyName: "opacity", bubbles: true }));
    await frames();
    read.mockClear();
    await frames();
    expect(read).not.toHaveBeenCalled();
  });

  it("ignores transitions unrelated to an icon's visibility", async () => {
    const [icon] = render('<div class="other"></div><svg></svg>');
    await frames();
    const other = host.querySelector<HTMLElement>(".other")!;
    const read = vi.spyOn(icon!, "checkVisibility");
    for (const [target, propertyName] of [[other, "opacity"], [host, "width"], [document, "opacity"]] as const) {
      target.dispatchEvent(new TransitionEvent("transitionrun", { propertyName, bubbles: true }));
      await frames();
      expect(read).not.toHaveBeenCalled();
    }
  });
});
