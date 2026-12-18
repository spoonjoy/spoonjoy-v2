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

  it("reads no visibility for an icon inside an inert subtree, nor for changes made inside one", async () => {
    const [icon, other] = render("<div><svg></svg></div><svg></svg>");
    await frames();
    const inside = icon!.parentElement!;
    inside.inert = true;
    await frames();
    expect(running(icon!)).toBe(false);
    const read = vi.spyOn(other!, "checkVisibility");
    inside.setAttribute("data-state", "busy");
    inside.append(document.createElement("span"));
    await frames();
    expect(read).not.toHaveBeenCalled();
    inside.inert = false;
    await frames();
    expect(read).toHaveBeenCalled();
    expect(running(icon!)).toBe(true);
  });

  it("reads no visibility inside a listener, and reads once after the layout for a burst of events", async () => {
    const [icon] = render("<div><svg></svg></div>");
    await frames();
    const read = vi.spyOn(icon!, "checkVisibility");
    for (const type of ["pointerover", "pointerout", "input", "focusin"]) document.body.dispatchEvent(new Event(type, { bubbles: true }));
    expect(read).not.toHaveBeenCalled();
    await frames();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads no visibility on an event while every icon is inert or has no size", async () => {
    const [icon] = render("<div><svg></svg></div>");
    await frames();
    const read = vi.spyOn(icon!, "checkVisibility");
    icon!.parentElement!.inert = true;
    await frames();
    read.mockClear();
    document.body.dispatchEvent(new Event("pointerout", { bubbles: true }));
    await frames();
    expect(read).not.toHaveBeenCalled();
  });

  it("asks for no frame on an event while every icon is inert", async () => {
    const [icon] = render("<div><svg></svg></div>");
    await frames();
    icon!.parentElement!.inert = true;
    await frames();
    const ask = vi.spyOn(window, "requestAnimationFrame");
    document.body.dispatchEvent(new Event("pointerout", { bubbles: true }));
    expect(ask).not.toHaveBeenCalled();
  });

  it("still reads a live icon on an event while another icon is inert", async () => {
    const [icon, live] = render("<div><svg></svg></div><svg></svg>");
    await frames();
    icon!.parentElement!.inert = true;
    await frames();
    const read = vi.spyOn(live!, "checkVisibility");
    document.body.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await frames();
    expect(read).toHaveBeenCalled();
  });

  it("lets go of its one-shot layout observer after each read", async () => {
    render("<div><svg></svg></div>");
    await frames();
    const stop = vi.spyOn(ResizeObserver.prototype, "disconnect");
    document.body.dispatchEvent(new Event("pointerout", { bubbles: true }));
    await frames();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not check visibility for a change to text outside a stylesheet", async () => {
    const [icon] = render("<p>one</p><svg></svg>");
    await frames();
    const read = vi.spyOn(icon!, "checkVisibility");
    host.querySelector("p")!.firstChild!.textContent = "two";
    await frames();
    expect(read).not.toHaveBeenCalled();
  });

  it("reads the other icons once an ancestor becomes inert, and survives a changed text node that has left the page", async () => {
    const [icon, other] = render("<div><svg></svg></div><p>one</p><svg></svg>");
    await frames();
    const read = vi.spyOn(other!, "checkVisibility");
    icon!.parentElement!.setAttribute("inert", "");
    await frames();
    expect(read).toHaveBeenCalled();
    const text = host.querySelector("p")!.firstChild!;
    text.textContent = "two";
    text.remove();
    await frames();
    expect(running(icon!)).toBe(false);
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

  it("reads once an ancestor's visibility changes after the first sizes and transitions have settled, and not for its own paused marker", async () => {
    const [icon] = render("<div><svg></svg></div>");
    await frames();
    await frames();
    const read = vi.spyOn(icon!, "checkVisibility");
    icon!.toggleAttribute("data-ouro-animation-paused", true);
    icon!.toggleAttribute("data-ouro-animation-paused", false);
    await frames();
    expect(read).not.toHaveBeenCalled();
    icon!.parentElement!.style.visibility = "hidden";
    await frames();
    expect(read).toHaveBeenCalled();
    expect(running(icon!)).toBe(false);
    icon!.parentElement!.style.visibility = "";
    await frames();
    expect(running(icon!)).toBe(true);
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
    await frames();
    expect(running(icon!)).toBe(false);
    input.checked = false;
    target.dispatchEvent(new Event(type, { bubbles: true }));
    await frames();
    expect(running(icon!)).toBe(true);
  });

  it.each(["input", "change"])("refreshes visibility on a %s that no element sent", async (type) => {
    const [icon] = render('<style>.panel:has(input:checked) {opacity:0}</style><div class="panel"><input type="checkbox"><svg></svg></div>');
    await frames();
    host.querySelector("input")!.checked = true;
    document.dispatchEvent(new Event(type));
    await frames();
    expect(running(icon!)).toBe(false);
  });

  describe("a change away from every live icon", () => {
    const away = async () => {
      const [icon] = render('<div class="near"><svg></svg></div><div class="away"><button id="one"></button><button id="two"></button><input></div>');
      await frames();
      return { read: vi.spyOn(icon!, "checkVisibility"), one: host.querySelector<HTMLElement>("#one")!, two: host.querySelector<HTMLElement>("#two")!, input: host.querySelector("input")! };
    };

    it.each(["pointerover", "pointerout", "focusin", "focusout"])("reads no visibility on %s between two elements that neither hold nor sit beside it", async (type) => {
      const { read, one, two } = await away();
      one.dispatchEvent(new FocusEvent(type, { bubbles: true, relatedTarget: two }));
      await frames();
      expect(read).not.toHaveBeenCalled();
    });

    it.each(["input", "change"])("reads no visibility on %s from a control that neither holds nor sits beside it", async (type) => {
      const { read, input } = await away();
      input.dispatchEvent(new Event(type, { bubbles: true }));
      await frames();
      expect(read).not.toHaveBeenCalled();
    });

    it("reads no visibility for a mutation that neither holds nor sits beside it", async () => {
      const { read, one } = await away();
      one.setAttribute("data-x", "");
      await frames();
      expect(read).not.toHaveBeenCalled();
    });

    it("reads when the pointer leaves the page, whatever it left", async () => {
      const { read, one } = await away();
      one.dispatchEvent(new FocusEvent("pointerout", { bubbles: true, relatedTarget: null }));
      await frames();
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("reads when the pointer moves between two elements beside it, and when it leaves a branch of an ancestor", async () => {
      const [icon] = render('<section><div><svg></svg><b id="a"></b><i id="b"></i></div><p id="far"></p></section><u id="out"></u>');
      await frames();
      const read = vi.spyOn(icon!, "checkVisibility");
      host.querySelector("#a")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: host.querySelector("#b") }));
      await frames();
      expect(read).toHaveBeenCalledTimes(1);
      host.querySelector("#far")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: host.querySelector("#out") }));
      await frames();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("reads nothing between two elements beside an icon that sits directly in the body or the root", async () => {
      render('<button id="one"></button><button id="two"></button>');
      const stop = [document.body, document.documentElement].map((parent) => {
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("data-ouro-spinner", "");
        icon.style.cssText = "width:20px;height:20px;animation:ouro-spin .8s linear infinite";
        parent.append(icon);
        cleanups.push(visibleAnimation(icon));
        return icon;
      });
      await frames();
      const reads = stop.map((icon) => vi.spyOn(icon, "checkVisibility"));
      host.querySelector("#one")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: host.querySelector("#two") }));
      await frames();
      const counts = reads.map((read) => read.mock.calls.length);
      stop.forEach((icon) => icon.remove());
      expect(counts).toEqual([0, 0]);
    });

    it("reads when only one of two icons is held by what changed", async () => {
      const [, second] = render('<section><div id="one"><svg></svg></div></section><section><div id="two"><svg></svg></div></section>');
      await frames();
      const read = vi.spyOn(second!, "checkVisibility");
      host.querySelector("#two")!.setAttribute("data-x", "");
      await frames();
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("asks for no frame on an input or a finished animation while every icon is inert", async () => {
      const [icon] = render("<div><svg></svg></div>");
      await frames();
      icon!.parentElement!.inert = true;
      await frames();
      const ask = vi.spyOn(window, "requestAnimationFrame");
      document.body.dispatchEvent(new Event("input", { bubbles: true }));
      document.dispatchEvent(new Event("change"));
      document.body.dispatchEvent(new Event("animationend", { bubbles: true }));
      expect(ask).not.toHaveBeenCalled();
    });

    it("still reads when the pointer moves into the element that holds it", async () => {
      const [icon] = render('<div class="near"><svg></svg></div><div class="away"><button id="one"></button></div>');
      await frames();
      const read = vi.spyOn(icon!, "checkVisibility");
      host.querySelector(".near")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, relatedTarget: host.querySelector("#one") }));
      await frames();
      expect(read).toHaveBeenCalledTimes(1);
    });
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
    // The one-shot observers a frame's read uses disconnect themselves; only the shared one is left.
    resize.mockClear();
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

  it("cancels a queued frame when the last icon leaves", async () => {
    render("<svg></svg>");
    await frames();
    const queued = vi.spyOn(window, "requestAnimationFrame");
    const cancelled = vi.spyOn(window, "cancelAnimationFrame");
    document.body.dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(queued).toHaveBeenCalledOnce();
    cleanups.shift()!();
    expect(cancelled).toHaveBeenCalledWith(queued.mock.results[0]!.value);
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
