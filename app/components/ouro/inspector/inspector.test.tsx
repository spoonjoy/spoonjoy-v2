import { useLayoutEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Badge } from "~/components/ouro/badge/badge";
import { itemFor } from "~/components/ouro/inspector/inspector-styles";
import { Button } from "~/components/ouro/button/button";
import { Card } from "~/components/ouro/card/card";
import { Checkbox } from "~/components/ouro/checkbox/checkbox";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Inspector, type InspectorProps } from "~/components/ouro/inspector/inspector";
import { Menu, MenuItem } from "~/components/ouro/menu/menu";
import { Popover } from "~/components/ouro/popover/popover";
import { RadioGroup } from "~/components/ouro/radio-group/radio-group";
import { Select } from "~/components/ouro/select/select";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { TabBar } from "~/components/ouro/tab-bar/tab-bar";
import { Heading } from "~/components/ouro/text/heading";
import { Text } from "~/components/ouro/text/text";
import { Link } from "~/components/ouro/link/link";
import { measureTextContrast } from "~/lib/ouro/testing/axe";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { act } from "~/lib/ouro/testing/act";
import { expectMotion, expectNoMotion, parseDuration } from "~/lib/ouro/testing/motion";
import { pressAndLetGo } from "~/lib/ouro/testing/press";
import { isMoving } from "~/lib/ouro/testing/settled";
import { squircleCorner, splitCornerRadii } from "~/lib/ouro/squircle-curve";

const roots: Root[] = [];
let mounted: Element[] = [];

/** A docs address of the app's own, so the tests tell it from the default. */
const docsHref = (item: string) => `https://docs.example.com/ui/${item}`;

/** A page of Ouro components with X-ray over it, whose state the test reads and sets. */
let setOpen: (open: boolean) => void = () => {};
let onOpenChange = vi.fn();

function Page(props: { children?: ReactNode; inspector?: Partial<InspectorProps>; open?: boolean }) {
  const [open, setState] = useState(props.open ?? true);
  useLayoutEffect(() => {
    setOpen = setState;
  }, []);
  return (
    <div>
      <div style={{ display: "grid", gap: 16, padding: 24, maxWidth: 420 }}>
        <Button>Save recipe</Button>
        <Badge>New</Badge>
        <Checkbox label="Vegetarian" />
        {props.children}
      </div>
      <div style={{ height: 1600 }} />
      <Inspector
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setState(next);
        }}
        docsHref={docsHref}
        {...props.inspector}
      />
    </div>
  );
}

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
  };
}

const layer = () => document.querySelector<HTMLElement>('[data-ouro="inspector"]');
const outlines = () => [...document.querySelectorAll<HTMLElement>("[data-ouro-inspector-outline]")];
const tags = () => [...document.querySelectorAll<HTMLAnchorElement>('[data-ouro-control="inspector"][data-ouro-part="tag"]')];
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Waits until X-ray has measured the page and drawn an outline per component, and its opening scan has shown them all. */
async function drawn(count: number) {
  await expect.poll(() => outlines().length).toBe(count);
  // Until the scan has passed, the outlines below it are cut away, tags and all, and take no pointer.
  await expect.poll(() => document.querySelector('[data-ouro="inspector"] [data-ouro-part="outlines"]')?.getAnimations().length ?? 0).toBe(0);
  await frame();
  await frame();
}

/** Whether an outline sits on its component's box, to within a pixel. */
function onTarget(outline: HTMLElement, target: Element) {
  const a = outline.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  return [a.left - b.left, a.top - b.top, a.width - b.width, a.height - b.height].every((delta) => Math.abs(delta) <= 1);
}

/** The middle of the scrollport, where scrollIntoView({ block: "center" }) centres: the screen less the root's scroll-padding. */
function scrollportMiddle() {
  const style = getComputedStyle(document.documentElement);
  // The initial scroll-padding is auto, which counts as 0 but computes to "auto".
  const top = Number.parseFloat(style.scrollPaddingTop) || 0;
  const bottom = Number.parseFloat(style.scrollPaddingBottom) || 0;
  return top + (innerHeight - top - bottom) / 2;
}

/** The tag of the outline on a component, once the outline is on it. */
const tagOn = (target: Element) => outlines().find((outline) => onTarget(outline, target))?.querySelector<HTMLElement>('[data-ouro-part="tag"]');

/** Whether a tag shows and takes a pointer. */
const live = (tag: HTMLElement | null | undefined) => !!tag && getComputedStyle(tag).visibility === "visible";

/** Whether the tag on a component, its outline on it, is hidden. */
const hidden = (target: Element) => {
  const tag = tagOn(target);
  return !!tag && getComputedStyle(tag).visibility === "hidden";
};

/** Waits until nothing on the page is moving: a transition WebKit still lists as finished counts too, and a
 * reposition X-ray made with no Animation object (a scroll, say) counts until it clears data-ouro-settling too
 * (ourostack/ouro-ui#3361). */
const settled = () => expect.poll(() => document.getAnimations().some(isMoving) || !!layer()?.hasAttribute("data-ouro-settling")).toBe(false);

/** The page's own component roots, in document order, as X-ray should see them. */
const pageRoots = (host: HTMLElement) => [...host.querySelectorAll('[data-ouro]:not([data-ouro$="-portal"])')];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  onOpenChange = vi.fn();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  scrollTo({ top: 0, behavior: "instant" });
});

// Exact geometry, on a bare page: where X-ray breaks an outline's edges, and where it puts a tag.
// The page's elements are fixed to the screen, and each line of text is placed by the box its
// glyphs fill, the box X-ray reads, so every edge a test names is exact.
describe("Inspector geometry", () => {
  /** A component X-ray outlines, fixed at a box on the screen. */
  function component(left: number, top: number, width: number, height: number) {
    const element = document.body.appendChild(document.createElement("div"));
    mounted.push(element);
    element.setAttribute("data-ouro", "badge");
    Object.assign(element.style, { position: "fixed", left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    return element;
  }

  /** The box the glyphs of an element's text fill on the screen, as X-ray reads it. */
  const glyphs = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element.firstChild!);
    return range.getClientRects()[0]!;
  };

  /** A line of text whose glyphs' box has its top left corner at `left`, `top`; `left` may name it by its width. */
  function line(text: string, left: number | ((width: number) => number), top: number | ((height: number) => number), style: Partial<CSSStyleDeclaration> = {}) {
    const span = document.body.appendChild(document.createElement("span"));
    mounted.push(span);
    Object.assign(span.style, { position: "fixed", left: "0px", top: "0px", whiteSpace: "pre", font: "16px/1 sans-serif" }, style);
    span.textContent = text;
    const box = glyphs(span);
    const x = typeof left === "number" ? left : left(box.width);
    const y = typeof top === "number" ? top : top(box.height);
    span.style.left = `${x - box.left}px`;
    span.style.top = `${y - box.top}px`;
    return glyphs(span);
  }

  async function xray() {
    await render(<Inspector open onOpenChange={() => {}} />);
  }

  const path = (index = 0) => outlines()[index]!.querySelector("path")!.getAttribute("d");

  it("separates radius axes around nested CSS math and repeated whitespace", () => {
    expect(splitCornerRadii("  min(calc(10% + 20px), max(10px, 30%))   40px ")).toEqual(["min(calc(10% + 20px), max(10px, 30%))", "40px"]);
    expect(splitCornerRadii("")).toEqual([]);
  });

  it("keeps paths finite when pixel snapping collapses either dimension", async () => {
    for (const [width, height] of [[0.25, 100], [100, 0.25]]) {
      const surface = component(100, 200, width!, height!);
      surface.style.borderTopLeftRadius = "40px";
    }
    await xray();
    await drawn(2);
    for (const outline of outlines()) expect(outline.querySelector("path")!.getAttribute("d")).not.toMatch(/NaN|Infinity/);
  });

  for (const fallback of [false, true]) {
    it(`follows a squircle surface's corner instead of painting a square or a circular arc, ${fallback ? "fallback" : "native"}`, async () => {
      const surface = component(100, 200, 200, 100);
      // The fallback's border radius is only its enclosing circle; --sq-* holds the surface's actual radius.
      surface.style.borderRadius = `${fallback ? 40 * 0.6 : 40}px`;
      if (fallback) {
        for (const corner of ["tl", "tr", "br", "bl"]) surface.style.setProperty(`--sq-${corner}`, "40px");
        const points = squircleCorner.map(([x, y]) => `${x * 40} ${y * 40}`);
        surface.style.clipPath = `path("M${points[0]}C${points.slice(1, 4).join(" ")}C${points.slice(4).join(" ")}H200V100H0Z")`;
        surface.style.setProperty("corner-shape", "round");
      } else surface.style.setProperty("corner-shape", "squircle");
      await xray();
      await drawn(1);
      const curve = outlines()[0]!.querySelector("path")!;
      // The n=4 superellipse crosses the corner diagonal here, not at the square or circle's corner.
      const diagonal = 39.5 * (1 - 2 ** -0.25) + 0.5;
      expect(curve.isPointInStroke(new DOMPoint(diagonal, diagonal))).toBe(true);
      expect(curve.isPointInStroke(new DOMPoint(diagonal - 0.3, diagonal - 0.3))).toBe(true);
      expect(curve.isPointInStroke(new DOMPoint(0.5, 0.5))).toBe(false);
      const circular = 40 * (1 - Math.SQRT1_2) + 0.5;
      expect(curve.isPointInStroke(new DOMPoint(circular, circular))).toBe(false);
      for (const [x, y] of [[0.5, 50], [100, 0.5], [199.5, 50], [100, 99.5]]) {
        expect(curve.isPointInStroke(new DOMPoint(x, y))).toBe(true);
      }
      if (fallback) {
        expect(document.elementFromPoint(100 + diagonal - 1, 200 + diagonal - 1)).not.toBe(surface);
        expect(document.elementFromPoint(100 + diagonal + 1, 200 + diagonal + 1)).toBe(surface);
      }
    });

    it(`clamps asymmetric corner radii together and keeps a zero corner square, ${fallback ? "fallback" : "native"}`, async () => {
      const cases = [
        { width: 100, height: 60, radii: [80, 40, 0, 20] },
        { width: 60, height: 100, radii: [20, 80, 40, 0] },
        { width: 100, height: 60, radii: [0, 20, 80, 40] },
        { width: 60, height: 100, radii: [40, 0, 20, 80] },
      ];
      for (const [index, { width, height, radii }] of cases.entries()) {
        const surface = component(100, 200 + index * 110, width, height);
        surface.style.borderRadius = radii.map((radius) => `${radius}px`).join(" ");
        if (fallback) {
          for (const [corner, radius] of radii.entries()) surface.style.setProperty(`--sq-${["tl", "tr", "br", "bl"][corner]}`, `${radius}px`);
        } else surface.style.setProperty("corner-shape", "squircle");
      }
      await xray();
      await drawn(4);
      const diagonal = (radius: number) => Math.max(0, radius * 0.6 - 0.5) * (1 - 2 ** -0.25);
      for (const [index, { width, height, radii }] of cases.entries()) {
        const curve = outlines()[index]!.querySelector("path")!;
        const [tl, tr, br, bl] = radii.map(diagonal);
        for (const [x, y] of [[0.5 + tl!, 0.5 + tl!], [width - 0.5 - tr!, 0.5 + tr!], [width - 0.5 - br!, height - 0.5 - br!], [0.5 + bl!, height - 0.5 - bl!]]) {
          expect(curve.isPointInStroke(new DOMPoint(x, y))).toBe(true);
        }
      }
    });
  }

  it("resolves elliptical percentage radii and mixed percentage fallback lengths on their own axes", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderTopLeftRadius = "20% 30%";
    surface.style.borderTopRightRadius = "30px";
    surface.style.setProperty("--sq-tr", "calc(10% + 10px)");
    surface.style.setProperty("corner-top-left-shape", "squircle");
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    const diagonal = 1 - 2 ** -0.25;
    expect(curve.isPointInStroke(new DOMPoint(0.5 + 39.5 * diagonal, 0.5 + 29.5 * diagonal))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(199.5 - 29.5 * diagonal, 0.5 + 19.5 * diagonal))).toBe(true);
  });

  it("includes the nonzero axis of a square elliptical corner in CSS overlap clamping", async () => {
    const surface = component(100, 200, 100, 100);
    surface.style.borderRadius = "0px 20px 120px 20px / 120px 20px 0px 20px";
    surface.style.setProperty("corner-shape", "round");
    expect(document.elementFromPoint(195, 205)).toBe(surface);
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    const diagonal = (20 * (100 / 140) - 0.5) * (1 - Math.SQRT1_2);
    expect(curve.isPointInStroke(new DOMPoint(99.5 - diagonal, 0.5 + diagonal))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(0.5 + diagonal, 99.5 - diagonal))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(0.5, 0.5))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(99.5, 99.5))).toBe(true);
  });

  it("keeps a mixed fallback radius when only its longer axis resolves above zero", async () => {
    const surface = component(100, 200, 100, 200);
    surface.style.borderRadius = "0px 20px 20px 20px";
    surface.style.setProperty("--sq-tl", "calc(400% - 500px)");
    surface.style.setProperty("corner-shape", "round");
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    const diagonal = (20 * (200 / 320) - 0.5) * (1 - Math.SQRT1_2);
    expect(curve.isPointInStroke(new DOMPoint(99.5 - diagonal, 0.5 + diagonal))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(0.5, 0.5))).toBe(true);
  });

  it("draws a plain frame when the engine reports no corner radius at all, as a DOM without layout does", async () => {
    component(100, 200, 200, 100);
    const read = CSSStyleDeclaration.prototype.getPropertyValue;
    const spy = vi.spyOn(CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (this: CSSStyleDeclaration, name: string) {
      return /-radius$/.test(name) ? "" : read.call(this, name);
    });
    try {
      await xray();
      await drawn(1);
      expect(outlines()[0]!.querySelector("path")).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("resolves CSS min, max and clamp radii instead of adding their terms", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderTopLeftRadius = "min(40px, 20%)";
    surface.style.borderTopRightRadius = "max(10px, 15%)";
    surface.style.borderBottomRightRadius = "clamp(10px, 20%, 30px)";
    surface.style.setProperty("corner-shape", "squircle");
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    const diagonal = 1 - 2 ** -0.25;
    for (const [x, y] of [[0.5 + 39.5 * diagonal, 0.5 + 19.5 * diagonal], [199.5 - 29.5 * diagonal, 0.5 + 14.5 * diagonal], [199.5 - 29.5 * diagonal, 99.5 - 19.5 * diagonal]]) {
      expect(curve.isPointInStroke(new DOMPoint(x, y))).toBe(true);
    }
  });

  it("keeps circular capsules round when the engine serializes their radius in exponent notation", async () => {
    const surface = component(100, 200, 200, 40);
    surface.style.borderRadius = "calc(infinity * 1px)";
    surface.style.setProperty("corner-shape", "round");
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    const diagonal = 19.5 * (1 - Math.SQRT1_2) + 0.5;
    expect(curve.isPointInStroke(new DOMPoint(diagonal, diagonal))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(0.5, 0.5))).toBe(false);
  });

  it("keeps a subpixel corner axis on the straight edge", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderTopLeftRadius = "0.25px 20px";
    surface.style.borderBottomRightRadius = "20px 0.25px";
    surface.style.setProperty("corner-shape", "squircle");
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector("path")!;
    expect(curve.isPointInStroke(new DOMPoint(0.5, 5))).toBe(true);
    expect(curve.isPointInStroke(new DOMPoint(5, 0.5))).toBe(true);
    const bounds = curve.getBBox();
    expect(bounds.x).toBeCloseTo(0.5, 5);
    expect(bounds.y).toBeCloseTo(0.5, 5);
    expect(bounds.width).toBeCloseTo(199, 5);
    expect(bounds.height).toBeCloseTo(99, 5);
  });

  it("avoids measuring the CSS math probe for already resolved radii", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderRadius = "40px";
    const read = vi.spyOn(window, "getComputedStyle");
    await xray();
    await drawn(1);
    expect(read.mock.calls.filter(([element]) => element.getAttribute("data-slot") === "inspector-radius-value")).toHaveLength(0);
  });

  it("limits text masks to intersecting lines with one pixel of clearance on every side", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderRadius = "40px";
    const first = line("corner", 102, 202);
    const second = line("middle", 160, 250);
    line("outside", 320, 350);
    await xray();
    await drawn(1);
    const bounds = outlines()[0]!.querySelector<SVGPathElement>("mask path")!.getBBox();
    expect(bounds.x).toBeCloseTo(first.left - 100 - 1);
    expect(bounds.y).toBeCloseTo(first.top - 200 - 1);
    expect(bounds.width).toBeCloseTo(second.right - first.left + 2);
    expect(bounds.height).toBeCloseTo(second.bottom - first.top + 2);
  });

  it("cuts text gaps through curved corners without removing the rest of the curve", async () => {
    const surface = component(100, 200, 200, 100);
    surface.style.borderRadius = "40px";
    surface.style.setProperty("corner-shape", "squircle");
    const text = line("corner", 102, 202);
    await xray();
    await drawn(1);
    const svg = outlines()[0]!.querySelector("svg")!;
    // Rasterize the actual outline with its text mask, independently of the page's text and tags.
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("width", "200");
    copy.setAttribute("height", "100");
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("fill", "none");
    copy.setAttribute("stroke", "black");
    const image = new Image();
    image.src = `data:image/svg+xml;base64,${btoa(new XMLSerializer().serializeToString(copy))}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, 200, 100).data;
    const alpha = (x: number, y: number) => pixels[(y * 200 + x) * 4 + 3]!;
    for (let y = Math.ceil(text.top - 200); y < Math.floor(text.bottom - 200); y++) {
      for (let x = Math.ceil(text.left - 100); x < Math.floor(text.right - 100); x++) expect(alpha(x, y)).toBe(0);
    }
    expect(alpha(193, 6)).toBeGreaterThan(0);
    expect(alpha(199, 0)).toBe(0);
  });

  it("keeps a focused control's ring clear of an enclosing outline and restores it on blur", async () => {
    const surface = component(100, 200, 200, 100);
    const button = surface.appendChild(document.createElement("button"));
    Object.assign(button.style, { position: "absolute", left: "0", top: "0", width: "40px", height: "20px", outline: "2px solid blue" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    expect(curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(true);
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(false);
    expect(curve.isPointInStroke(new DOMPoint(0.5, 60))).toBe(true);
    const tag = tags()[0]!;
    const target = button.getBoundingClientRect();
    const label = tag.getBoundingClientRect();
    expect(!live(tag) || label.right <= target.left - 2 || label.left >= target.right + 2 ||
      label.bottom <= target.top - 2 || label.top >= target.bottom + 2).toBe(true);
    button.blur();
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(true);
    button.style.outline = "none";
    button.style.boxShadow = "0 0 0 2px blue";
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(false);
    button.blur();
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(true);
  });

  it("keeps all four sides of a focus ring clear of an X-ray outline", async () => {
    const surface = component(100, 200, 200, 100);
    const acrossTop = surface.appendChild(document.createElement("button"));
    const acrossStart = surface.appendChild(document.createElement("button"));
    Object.assign(acrossTop.style, { position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", outline: "2px solid blue", outlineOffset: "4px" });
    Object.assign(acrossStart.style, { position: "absolute", left: "-10px", top: "30px", width: "20px", height: "40px", outline: "2px solid blue", outlineOffset: "4px" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    const hits = () => [[15, 0.5], [65, 0.5], [0.5, 25], [0.5, 75]].map(([x, y]) => curve.isPointInStroke(new DOMPoint(x, y)));
    expect(hits()).toEqual([true, true, true, true]);
    acrossTop.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([false, false, true, true]);
    acrossStart.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([true, true, false, false]);
    acrossStart.blur();
    await expect.poll(hits).toEqual([true, true, true, true]);
  });

  it("ignores an invisible focus-ring owner inside a focused control", async () => {
    const surface = component(100, 200, 200, 100);
    const button = surface.appendChild(document.createElement("button"));
    Object.assign(button.style, { position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", border: "0", padding: "0", outline: "none" });
    const ring = button.appendChild(document.createElement("span"));
    Object.assign(ring.style, { position: "absolute", inset: "0", visibility: "hidden", outline: "2px solid blue" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    const hits = () => [19, 61].map((x) => curve.isPointInStroke(new DOMPoint(x, 0.5)));
    await act(async () => {
      button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      await frame();
      await frame();
    });
    await settled();
    expect(hits()).toEqual([true, true]);
    ring.style.visibility = "visible";
    await expect.poll(hits).toEqual([false, false]);
    await act(async () => {
      ring.style.visibility = "hidden";
      await frame();
      await frame();
    });
    await settled();
    expect(ring.checkVisibility({ visibilityProperty: true, opacityProperty: true })).toBe(false);
    expect(document.activeElement).toBe(button);
    expect(hits()).toEqual([true, true]);
  });

  it("keeps a focused ancestor's ring clear without treating the body as a control", async () => {
    const body = document.body;
    const style = body.style.cssText;
    try {
      Object.assign(body.style, { position: "fixed", left: "100px", top: "200px", width: "200px", height: "100px", margin: "0", outline: "2px solid blue", outlineOffset: "-1px" });
      const surface = component(100, 200, 200, 100);
      const group = surface.appendChild(document.createElement("div"));
      Object.assign(group.style, { position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", outline: "2px solid blue" });
      const button = group.appendChild(document.createElement("button"));
      Object.assign(button.style, { position: "absolute", inset: "0", border: "0", outline: "none" });
      await xray();
      await drawn(1);
      const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
      const hits = () => [[19, 0.5], [61, 0.5], [0.5, 50]].map(([x, y]) => curve.isPointInStroke(new DOMPoint(x, y)));
      expect(hits()).toEqual([true, true, true]);
      button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      await expect.poll(hits).toEqual([false, false, true]);
      button.blur();
      await expect.poll(hits).toEqual([true, true, true]);
    } finally {
      body.style.cssText = style;
    }
  });

  it("keeps the shifted sides of a shadow focus ring clear", async () => {
    const surface = component(100, 200, 200, 100);
    const acrossTop = surface.appendChild(document.createElement("button"));
    const acrossStart = surface.appendChild(document.createElement("button"));
    Object.assign(acrossTop.style, { position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", outline: "none", boxShadow: "4px 3px 0 2px blue" });
    Object.assign(acrossStart.style, { position: "absolute", left: "-10px", top: "30px", width: "20px", height: "40px", outline: "none", boxShadow: "3px 4px 0 2px blue" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    const hits = () => [[23, 0.5], [65, 0.5], [0.5, 33], [0.5, 75]].map(([x, y]) => curve.isPointInStroke(new DOMPoint(x, y)));
    expect(hits()).toEqual([true, true, true, true]);
    acrossTop.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([false, false, true, true]);
    acrossStart.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([true, true, false, false]);
    acrossStart.blur();
    await expect.poll(hits).toEqual([true, true, true, true]);
  });

  it("keeps each sharp shadow ring clear while ignoring inset layers", async () => {
    const surface = component(100, 200, 200, 100);
    const button = surface.appendChild(document.createElement("button"));
    Object.assign(button.style, {
      position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", outline: "none",
      boxShadow: "inset 0 0 0 16px rgba(2, 20, 200, .5), 12.5px -2.25px 0 3px rgba(20, 40, 60, .5)",
    });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    const hits = () => [10, 30, 75, 90].map((x) => curve.isPointInStroke(new DOMPoint(x, 0.5)));
    expect(hits()).toEqual([true, true, true, true]);
    // CSSOM may serialize inset before the color, whose commas are not shadow separators.
    const computed = window.getComputedStyle.bind(window);
    let shadow = "inset rgba(2, 20, 200, 0.5) 0px 0px 0px 16px, rgba(20, 40, 60, 0.5) 12.5px -2.25px 0px 3px";
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      if (element !== button || pseudo) return style;
      return new Proxy(style, {
        get(target, property) {
          if (property === "boxShadow") return shadow;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([true, false, false, true]);
    button.blur();
    await expect.poll(hits).toEqual([true, true, true, true]);
    shadow = "rgba(20, 40, 60, 0.5) 12.5px -2.25px 0px 3px, rgba(2, 20, 200, 0.5) 0px 0px 1px 5px";
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([true, false, false, true]);
  });

  it("ignores blurred and empty shadows but clears a nearly sharp focus ring", async () => {
    const surface = component(100, 200, 200, 100);
    const button = surface.appendChild(document.createElement("button"));
    Object.assign(button.style, { position: "absolute", left: "20px", top: "-10px", width: "40px", height: "20px", outline: "none", boxShadow: "0 0 0.5px 2px blue" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    const hits = () => [20, 60].map((x) => curve.isPointInStroke(new DOMPoint(x, 0.5)));
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(hits).toEqual([false, false]);
    for (const shadow of ["0 0 1px 2px blue", "0 0 0 0 blue", "0 0 0 -2px blue", "inset 0 0 0 2px blue"]) {
      await act(async () => {
        button.style.boxShadow = shadow;
        await frame();
        await frame();
      });
      await settled();
      expect(hits()).toEqual([true, true]);
      button.style.boxShadow = "0 0 0.5px 2px blue";
      await expect.poll(hits).toEqual([false, false]);
    }
    await act(async () => {
      button.style.boxShadow = "none";
      button.style.outline = "0 solid blue";
      await frame();
      await frame();
    });
    await settled();
    expect(hits()).toEqual([true, true]);
  });

  it("leaves an outline intact when pointer focus is not focus-visible", async () => {
    const surface = component(100, 200, 200, 100);
    const button = surface.appendChild(document.createElement("button"));
    Object.assign(button.style, { position: "absolute", left: "0", top: "0", width: "40px", height: "20px", outline: "2px solid blue" });
    await xray();
    await drawn(1);
    const curve = outlines()[0]!.querySelector<SVGPathElement>("path")!;
    await userEvent.click(button);
    if (document.activeElement !== button) button.focus({ preventScroll: true });
    expect(document.activeElement).toBe(button);
    expect(button.matches(":focus-visible")).toBe(false);
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(true);
    button.blur();
    button.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    await expect.poll(() => curve.isPointInStroke(new DOMPoint(0.5, 21))).toBe(false);
  });

  it("leaves an outline intact when there is no active element", async () => {
    component(100, 200, 200, 100);
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(null);
    try {
      await xray();
      await drawn(1);
      expect(outlines()[0]!.querySelector<SVGPathElement>("path")!.isPointInStroke(new DOMPoint(0.5, 50))).toBe(true);
    } finally {
      active.mockRestore();
    }
  });

  it("does not treat the page body as a focused control", async () => {
    const body = document.body;
    const style = body.style.cssText;
    const tabindex = body.getAttribute("tabindex");
    try {
      Object.assign(body.style, { position: "relative", margin: "0", width: "200px", height: "100px", outline: "2px solid blue", outlineOffset: "-1px" });
      body.tabIndex = -1;
      component(0, 0, 200, 100);
      await xray();
      await drawn(1);
      body.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      expect(document.activeElement).toBe(body);
      expect(body.matches(":focus-visible")).toBe(true);
      await act(async () => { await frame(); await frame(); });
      expect(outlines()[0]!.querySelector<SVGPathElement>("path")!.isPointInStroke(new DOMPoint(0.5, 50))).toBe(true);
    } finally {
      body.blur();
      body.style.cssText = style;
      if (tabindex === null) body.removeAttribute("tabindex");
      else body.setAttribute("tabindex", tabindex);
    }
  });

  it("keeps a focused X-ray tag in place when its own ring is inset", async () => {
    component(100, 200, 200, 100);
    await xray();
    await drawn(1);
    const tag = tags()[0]!;
    const position = tag.style.transform;
    tag.style.outline = "2px solid blue";
    tag.style.outlineOffset = "-2px";
    await act(async () => {
      tag.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      await frame();
      await frame();
    });
    await settled();
    expect(document.activeElement).toBe(tag);
    expect(tag.style.transform).toBe(position);
    expect(live(tag)).toBe(true);
  });

  it("breaks each edge of an outline where a line of text crosses it, a pixel wider on each side, and nowhere else", async () => {
    component(100, 200, 200, 100);
    // Across the top edge: a short line inside a long one, before it in the page; a line that
    // starts on the edge; a line that only touches the edge from above, one that starts a pixel
    // below it, and one beyond the end.
    const short = line("ab", 140, 190);
    const long = line("a long line", 120, 192);
    const onEdge = line("t", 230, 200);
    line("x", 270, (height) => 200 - height);
    line("y", 280, 201);
    line("far", 340, 192);
    // Across the bottom edge: one from a pixel inside the start, one over the end. Lines a person
    // cannot see cross it too: blank, hidden and transparent ones.
    const first = line("from", 101, 290);
    const over = line("over the end", 280, 290);
    const blank = line("   ", first.right + 4, 290);
    const hidden = line("hidden", blank.right + 4, 290, { visibility: "hidden" });
    line("faded", hidden.right + 4, 290, { opacity: "0" });
    // Across the start edge: one line crosses it, one ends on it, one starts a pixel inside it.
    const crossing = line("left", 80, 230);
    line("abc", (width) => 100 - width, 260);
    line("q", 101, 262);
    // Across the end edge (its last pixel column is 299): one line crosses it, one ends on it, one
    // starts past it.
    const right = line("right", 290, 240);
    line("def", (width) => 299 - width, 266);
    line("z", 300, 268);
    await xray();
    await drawn(1);
    expect([short.left > long.left, short.right < long.right]).toEqual([true, true]);
    expect(over.right).toBeGreaterThan(300);
    const across = (y: number, from: number, to: number) => `M${from - 100} ${y - 200 + 0.5}H${to - 100}`;
    const down = (x: number, from: number, to: number) => `M${x - 100 + 0.5} ${from - 200}V${to - 200}`;
    expect(path()).toBe(
      [
        across(200, 100, long.left - 1) + across(200, long.right + 1, onEdge.left - 1) + across(200, onEdge.right + 1, 300),
        across(299, first.right + 1, over.left - 1),
        down(100, 200, crossing.top - 1) + down(100, crossing.bottom + 1, 300),
        down(299, 200, right.top - 1) + down(299, right.bottom + 1, over.top - 1),
      ].join(""),
    );
  });

  it("reads only the lines on the screen whose glyphs fill some area", async () => {
    // A component taller than the screen, its start edge crossed by lines that end where the
    // screen starts, start where it ends, fill no width or no height.
    component(20, -50, 40, innerHeight + 100);
    line("top", 10, (height) => -height);
    line("bottom", 10, innerHeight);
    line("\u200b", 20.5, 300);
    line("flat", 10, 400, { transform: "scaleY(0)" });
    await xray();
    await drawn(1);
    const height = innerHeight + 100;
    expect(path()).toBe(`M0 0.5H40M0 ${height - 0.5}H40M0.5 0V${height}M39.5 0V${height}`);
  });

  it("snaps a box at a fractional pixel to the whole pixel its crisp edges need, so the frame never lands half a device pixel off the grid (ourostack/ouro-ui#3361)", async () => {
    // A box whose edges fall between two device pixels, as a flex or grid layout often leaves one:
    // left 80.4, top 150.6, right 280.6, bottom 250.9, each rounding to a different whole pixel.
    component(80.4, 150.6, 200.2, 100.3);
    await xray();
    await drawn(1);
    expect(outlines()[0]!.style.transform).toBe("translate(80px, 151px)");
    expect(outlines()[0]!.style.width).toBe("201px");
    expect(outlines()[0]!.style.height).toBe("100px");
    // Every edge's crisp 1px line sits at a half-integer in the outline's own pixels, so translated
    // by the (now whole-pixel) box it lands on a device pixel's exact centre in every engine.
    expect(path()).toBe("M0 0.5H201M0 99.5H201M0.5 0V100M200.5 0V100");
  });

  /** Where the tag of the first outline sits, from its component's top left corner, and whether inside it or hidden. */
  const spot = () => {
    const tag = tags()[0]!;
    return { at: tag.style.transform, inside: tag.hasAttribute("data-inside"), crowded: tag.hasAttribute("data-crowded") };
  };
  const at = (x: number, y: number, inside: boolean) => ({ at: `translate(${x}px, ${y}px)`, inside, crowded: false });

  for (const dir of ["ltr", "rtl"] as const) {
    it(`puts a tag in the first place by its component clear of text, ${dir}: above the start corner, inside it, above the end corner, inside it, inside the bottom start corner, below it; and hides it where none is`, async () => {
      const element = component(100, 200, 200, 100);
      element.dir = dir;
      await xray();
      await drawn(1);
      const [width, height] = [tags()[0]!.offsetWidth, tags()[0]!.offsetHeight];
      const [start, end] = dir === "ltr" ? [0, 200 - width] : [200 - width, 0];
      // Each place in turn, from the component's corner, and a line of small text that fills it.
      const places = [
        [start, -height, false],
        [start, 0, true],
        [end, -height, false],
        [end, 0, true],
        [start, 100 - height, true],
        [start, 100, false],
      ] as const;
      // Text that only touches the first place, above, before and after it, and the second place below.
      line("a", 100 + start + 2, (lineHeight) => 200 - height - lineHeight, { font: "8px/1 sans-serif" });
      line("b", (lineWidth) => 100 + start - lineWidth, 200 - height + 2, { font: "8px/1 sans-serif" });
      line("c", 100 + start + width, 200 - height + 2, { font: "8px/1 sans-serif" });
      line("d", 100 + start + 2, 200 + height, { font: "8px/1 sans-serif" });
      // X-ray placed the tag again for that text, and its own tag's text does not push it on.
      await frame();
      await frame();
      expect(spot()).toEqual(at(start, -height, false));
      for (const [index, [x, y, inside]] of places.entries()) {
        await expect.poll(spot, { message: `place ${index + 1}` }).toEqual(at(x, y, inside));
        line("o", 100 + x + width / 2, 200 + y + height / 2 - 4, { font: "8px/1 sans-serif" });
      }
      await expect.poll(spot).toMatchObject({ crowded: true });
      expect(getComputedStyle(tags()[0]!).visibility).toBe("hidden");
    });
  }

  // Each component alone, where its tag goes by the edges of the screen and X-ray's bar.
  const edges: [string, () => Promise<HTMLElement>, (width: number) => ReturnType<typeof at>][] = [
    ["above its start corner at the screen's start", async () => component(0, 200, 200, 100), () => at(0, -16, false)],
    ["above its end corner where the start one is off the screen", async () => component(-10, 200, 200, 100), (width) => at(200 - width, -16, false)],
    [
      "above its start corner at the screen's end, right to left",
      async () => Object.assign(component(innerWidth - 200, 200, 200, 100), { dir: "rtl" }),
      (width) => at(200 - width, -16, false),
    ],
    ["above its end corner where the start one is off the screen, right to left", async () => Object.assign(component(innerWidth - 190, 200, 200, 100), { dir: "rtl" }), () => at(0, -16, false)],
    ["above its start corner where that reaches the top of the screen", async () => component(100, 16, 200, 100), () => at(0, -16, false)],
    ["inside its start corner where above is off the screen", async () => component(100, 10, 200, 100), () => at(0, 0, true)],
    [
      "inside its start corner, down to the bottom of the screen, where above lies under X-ray's bar",
      async () => {
        const bar = page.getByRole("region", { name: "X-ray" }).element().getBoundingClientRect();
        expect(bar.bottom).toBe(innerHeight - 16);
        return component(bar.left, innerHeight - 16, 200, 16);
      },
      () => at(0, 0, true),
    ],
  ];
  for (const [name, setup, expected] of edges) {
    it(`keeps a tag on the screen and off X-ray's bar: ${name}`, async () => {
      await xray();
      await setup();
      await drawn(1);
      await expect.poll(spot).toEqual(expected(tags()[0]!.offsetWidth));
    });
  }

  it("hides a tag that only fits off the bottom of the screen", async () => {
    component(0, innerHeight - 10, 200, 16);
    // Text over both places above it.
    line("text over the places above", 0, innerHeight - 30, { font: "16px/1 sans-serif" });
    await xray();
    await drawn(1);
    await expect.poll(spot).toMatchObject({ crowded: true });
  });

  /** A box at 100, 200, 200 by 100 on the screen that clips its overflow, with `content` inside. */
  async function scroller(content: ReactNode, scroll: (element: HTMLElement) => void) {
    const { host } = await render(
      <div data-scroller="" style={{ position: "fixed", left: 100, top: 200, width: 200, height: 100, overflow: "hidden" }}>
        {content}
      </div>,
    );
    scroll(host.querySelector<HTMLElement>("[data-scroller]")!);
  }

  it("puts a tag neither above nor below a component whose top and bottom a scrolling box cuts", async () => {
    await scroller(<div data-ouro="badge" style={{ marginTop: 100, height: 300 }} />, (element) => (element.scrollTop = 200));
    await xray();
    await drawn(1);
    // Within its part that shows, 200 to 300 on the screen.
    const box = document.querySelector('[data-ouro="badge"]')!.getBoundingClientRect();
    const top = 200 - box.top;
    await expect.poll(spot).toEqual(at(0, top, true));
    const width = tags()[0]!.offsetWidth;
    line("o", 104, 204, { font: "8px/1 sans-serif" });
    line("o", 300 - width / 2, 204, { font: "8px/1 sans-serif" });
    line("o", 104, 290, { font: "8px/1 sans-serif" });
    await expect.poll(spot).toMatchObject({ crowded: true });
  });

  it("gives no place to the tag of a component scrolled just out of a box, so the next one's tag can sit there", async () => {
    // Scrolled up so the first component's bottom meets the box's top, and the second's tag fits
    // above it only if the first's tag takes no place there.
    await scroller(
      <>
        <div data-ouro="badge" style={{ height: 40 }} />
        <div data-ouro="badge" style={{ marginTop: 8, height: 40 }} />
        <div style={{ height: 200 }} />
      </>,
      (element) => (element.scrollTop = 40),
    );
    await xray();
    await drawn(2);
    await expect.poll(() => outlines()[0]!.hasAttribute("data-clipped")).toBe(true);
    await expect.poll(() => tags()[1]!.style.transform).toBe("translate(0px, -16px)");
  });

  it("gives no place to the tag of a component scrolled just out of a box sideways", async () => {
    await scroller(
      <div style={{ display: "flex", width: 400 }}>
        <div data-ouro="badge" style={{ width: 40, height: 40, flex: "none" }} />
        <div data-ouro="badge" style={{ marginLeft: 8, width: 100, height: 40, flex: "none" }} />
      </div>,
      (element) => (element.scrollLeft = 40),
    );
    await xray();
    await drawn(2);
    await expect.poll(() => outlines()[0]!.hasAttribute("data-clipped")).toBe(true);
    await expect.poll(() => tags()[1]!.style.transform).toBe("translate(0px, -16px)");
  });

  it("keeps a tag clear of the tags placed before it", async () => {
    component(100, 200, 100, 50);
    component(120, 200, 100, 50);
    await xray();
    await drawn(2);
    await expect.poll(() => tags().map((tag) => [tag.style.transform, tag.hasAttribute("data-inside")])).toEqual([
      ["translate(0px, -16px)", false],
      ["translate(0px, 0px)", true],
    ]);
  });

  it("places the spotlit component's tag first, so it takes the best place", async () => {
    component(100, 200, 100, 50);
    component(120, 200, 100, 50).setAttribute("data-ouro", "button");
    // Without a spotlight the first in document order goes above (as in the test before); spotlit,
    // the second one's tag goes above and the first one's inside.
    const { rerender } = await render(<Inspector open onOpenChange={() => {}} spotlight="button" />);
    await drawn(2);
    await expect.poll(() => tags().map((tag) => [tag.textContent, tag.style.transform, tag.hasAttribute("data-inside")])).toEqual([
      ["badge", "translate(0px, 0px)", true],
      ["button", "translate(0px, -16px)", false],
    ]);
    // Spotlit in turn, the first one's tag takes the place back.
    await rerender(<Inspector open onOpenChange={() => {}} spotlight="badge" />);
    dispatchEvent(new Event("resize"));
    await expect.poll(() => tags().map((tag) => [tag.textContent, tag.style.transform, tag.hasAttribute("data-inside")])).toEqual([
      ["badge", "translate(0px, -16px)", false],
      ["button", "translate(0px, 0px)", true],
    ]);
  });

  it("hides a tag whose centre an overlay's popup covers, though its component's corner shows", async () => {
    component(100, 200, 200, 100);
    await xray();
    await drawn(1);
    await expect.poll(spot).toEqual(at(0, -16, false));
    const [width, height] = [tags()[0]!.offsetWidth, tags()[0]!.offsetHeight];
    // A popup with no text, over the tag's centre alone: a quarter of the tag around it.
    const popup = document.body.appendChild(document.createElement("div"));
    mounted.push(popup);
    popup.setAttribute("data-ouro", "popover-portal");
    Object.assign(popup.style, { position: "fixed", left: `${100 + width / 4}px`, top: `${184 + height / 4}px`, width: `${width / 2}px`, height: `${height / 2}px` });
    await expect.poll(() => tags()[0]!.hasAttribute("data-covered")).toBe(true);
    expect(getComputedStyle(tags()[0]!).visibility).toBe("hidden");
  });

  it("outlines a component whose own box has no area by the box its visible content fills, and not at all while nothing in it shows", async () => {
    const absolute = (left: number, bottom: number, width: number, height: number) => ({ position: "absolute", left, bottom, width, height }) as const;
    const { host } = await render(
      <>
        {/* No height, its content placed up from its bottom edge at 300: a box, a line, and, in a wrapper with no area, another box. */}
        <div data-ouro="badge" style={{ position: "fixed", left: 100, top: 300, width: 200, height: 0 }}>
          <div style={absolute(0, 0, 200, 60)} />
          <div style={absolute(0, 120, 200, 1)} />
          <div style={absolute(0, 0, 0, 0)}>
            <div style={absolute(20, 50, 160, 40)} />
          </div>
          {/* Neither an empty box, a transparent one nor a visually hidden one counts. */}
          <div />
          <div style={{ ...absolute(-50, 100, 300, 100), opacity: 0 }} />
          <span className="sr-only">Hidden</span>
        </div>
        {/* No width, and nothing in it. */}
        <div data-ouro="badge" style={{ position: "fixed", left: 400, top: 100, width: 0, height: 40 }} />
        {/* No height, and nothing in it. */}
        <div data-ouro="badge" style={{ position: "fixed", left: 100, top: 400, width: 200, height: 0 }} />
        {/* A one-pixel line, as a Separator draws, across or down, has area. */}
        <div data-ouro="badge" style={{ position: "fixed", left: 100, top: 500, width: 200, height: 1 }} />
        <div data-ouro="badge" style={{ position: "fixed", left: 500, top: 100, width: 1, height: 200 }} />
        {/* No width, its content a line drawn down. */}
        <div data-ouro="badge" style={{ position: "fixed", left: 600, top: 100, width: 0, height: 200 }}>
          <div style={{ position: "absolute", left: 0, top: 0, width: 1, height: 200 }} />
        </div>
      </>,
    );
    await xray();
    await drawn(4);
    const box = () => {
      const { left, top, width, height } = outlines()[0]!.getBoundingClientRect();
      return { left, top, width, height };
    };
    // From the line's top at 179 to the bottom edge, and from the region's start to its end.
    await expect.poll(box).toEqual({ left: 100, top: 179, width: 200, height: 121 });
    for (const child of host.querySelectorAll<HTMLElement>("[data-ouro] > div")) child.style.opacity = "0";
    await expect.poll(() => outlines().length).toBe(2);
    expect(outlines().map((outline) => outline.getBoundingClientRect()).map(({ width, height }) => ({ width, height }))).toEqual(expect.arrayContaining([{ width: 200, height: 1 }, { width: 1, height: 200 }]));
  });
});

describe("Inspector", () => {
  it("keeps its scan band 64px tall and its tags 192px wide at most, at a compact --spacing", async () => {
    const { host } = await render(<Page><Heading level={2}>Braised short ribs</Heading><Badge>Make ahead</Badge></Page>);
    await act(() => setOpen(true));
    const scanHeight = () => getComputedStyle(document.querySelector<HTMLElement>('[data-ouro-part="scan"]')!).height;
    expect(scanHeight()).toBe("64px");
    await drawn(pageRoots(host).length);
    const tagWidth = () => getComputedStyle(tags()[0]!).maxWidth;
    expect(tagWidth()).toBe("192px");
    document.documentElement.style.setProperty("--spacing", "0.2rem");
    try {
      expect(tagWidth()).toBe("192px");
    } finally {
      document.documentElement.style.removeProperty("--spacing");
    }
  });
  it("tags a part's own root with the item it ships in, and its docs", () => {
    expect([itemFor("time-grid-nav"), itemFor("toast"), itemFor("time-grid"), itemFor("snap-pip-frame"), itemFor("snap-pip-hint"), itemFor("page-section"), itemFor("model-picker-popup"), itemFor("agent-change-target")]).toEqual(["time-grid", "toaster", "time-grid", "snap-pip", "snap-pip", "page-shell", "model-picker", "agent-change"]);
  });

  it("outlines every Ouro component on the page, each tagged with its item and linked to its docs", async () => {
    const { host } = await render(<Page />);
    const components = pageRoots(host);
    expect(components.map((root) => root.getAttribute("data-ouro"))).toEqual(["button", "badge", "checkbox"]);
    await drawn(components.length);
    expect(tags().map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox"]);
    expect(tags().map((tag) => tag.getAttribute("href"))).toEqual(["button", "badge", "checkbox"].map(docsHref));
    outlines().forEach((outline, index) => expect(onTarget(outline, components[index]!), `outline ${index}`).toBe(true));
  });

  it("still outlines the page when its first scheduled frame never calls back, as a stalled renderer drops one (ourostack/ouro-ui#3740)", async () => {
    // A CI runner's compositor can stall under contention and drop a requestAnimationFrame callback
    // instead of merely delaying it (the same mechanism ourostack/ouro-ui#3314 found for a different
    // file): nothing else on this static page re-triggers X-ray's census, so a mount that depends
    // solely on that one frame would never outline anything.
    const real = window.requestAnimationFrame;
    vi.stubGlobal("requestAnimationFrame", () => 1);
    let host: HTMLElement;
    try {
      ({ host } = await render(<Page />));
    } finally {
      vi.stubGlobal("requestAnimationFrame", real);
    }
    await drawn(pageRoots(host).length);
  });

  it("cancels the frame its backstop beat, so that frame never measures a layer already unmounted", async () => {
    // The renderer holds the mount's frame past the 500ms backstop, then calls it after X-ray closed (#3761).
    const [real, realCancel] = [window.requestAnimationFrame, window.cancelAnimationFrame];
    const late = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => late.set(late.size + 1e6, callback).size + 1e6 - 1);
    vi.stubGlobal("cancelAnimationFrame", (id: number) => (late.delete(id) ? undefined : realCancel(id)));
    let host: HTMLElement;
    try {
      ({ host } = await render(<Page />));
    } finally {
      vi.stubGlobal("requestAnimationFrame", real);
    }
    await drawn(pageRoots(host).length);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    vi.stubGlobal("cancelAnimationFrame", realCancel);
    expect(() => late.forEach((callback) => callback(0))).not.toThrow();
  });

  it("puts its bar in a landmark named by its label", async () => {
    await render(<Page inspector={{ label: "Röntgen" }} />);
    await drawn(3);
    const bar = page.getByRole("region", { name: "Röntgen" });
    await expect.element(bar.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("fits its bar on a phone as narrow as 320px: the label on one line, the spotlit item named in full, both buttons in reach", async () => {
    for (const width of [390, 320]) {
      await page.viewport(width, 700);
      const { host } = await render(<Page inspector={{ spotlight: "navigation-menu" }} />);
      const region = page.getByRole("region", { name: "X-ray" });
      await expect.element(region.getByRole("status")).toHaveTextContent("No navigation-menu on this page");
      const bar = region.element().getBoundingClientRect();
      expect(bar.left, `${width}px: inside the screen`).toBeGreaterThanOrEqual(16);
      expect(bar.right, `${width}px: inside the screen`).toBeLessThanOrEqual(width - 16);
      const label = region.element().querySelector('[aria-hidden="true"]')!;
      expect(label.getBoundingClientRect().height, `${width}px: "X-ray" on one line`).toBe(Number.parseFloat(getComputedStyle(label).lineHeight) + 12);
      const status = region.getByRole("status").element() as HTMLElement;
      expect(status.scrollWidth, `${width}px: the status is not cut short`).toBeLessThanOrEqual(status.clientWidth);
      for (const name of [/components$/, "Close"]) {
        const button = region.getByRole("button", { name }).element().getBoundingClientRect();
        expect(button.top, `${width}px: ${String(name)} below the status`).toBeGreaterThanOrEqual(status.getBoundingClientRect().bottom);
        expect(button.right).toBeLessThanOrEqual(bar.right);
      }
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      host.remove();
    }
  });

  it("keeps its bar on one row on a phone with no spotlight, and on a wider screen", async () => {
    for (const [width, spotlight] of [[390, undefined], [800, "navigation-menu"]] as const) {
      await page.viewport(width, 700);
      const { host } = await render(<Page inspector={{ spotlight }} />);
      await drawn(3);
      const region = page.getByRole("region", { name: "X-ray" }).element();
      const close = page.getByRole("button", { name: "Close" }).element().getBoundingClientRect();
      expect(region.getBoundingClientRect().height, `${width}px`).toBe(close.height + 8);
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      host.remove();
    }
  });

  it("sits above a TabBar that shows, and above the distance the app sets", async () => {
    await page.viewport(390, 844);
    const icon = <svg viewBox="0 0 24 24"><path d="M3 10 12 3l9 7v11H3z" /></svg>;
    const items = ["Home", "Recipes", "Shopping"].map((label, index) => ({ label, href: `/${index}`, icon }));
    const { rerender } = await render(<Page><TabBar label="Main" items={items} currentPath="/0" hideFrom="sm" /></Page>);
    const region = () => page.getByRole("region", { name: "X-ray" }).element().getBoundingClientRect();
    const tabs = () => document.querySelector('[data-ouro="tab-bar"] > [data-ouro-part="bar"]')!.getBoundingClientRect();
    await expect.poll(() => tabs().top - region().bottom).toBe(8);
    // Where the TabBar hides, the bar goes back to the bottom of the screen.
    await page.viewport(800, 844);
    await expect.poll(() => innerHeight - region().bottom).toBe(16);
    // An app with chrome of its own pinned to the bottom sets the distance to keep.
    document.documentElement.style.setProperty("--ouro-inspector-bottom", "100px");
    try {
      await rerender(<Page />);
      await expect.poll(() => innerHeight - region().bottom).toBe(100);
    } finally {
      document.documentElement.style.removeProperty("--ouro-inspector-bottom");
    }
  });

  it("leaves every line of the page's text as readable as it was, in light and dark: outlines step around text, and tags sit clear of text and of each other", async () => {
    // A dense page: text right against the edges of the components above and below it, where a
    // tag above a component's corner would land on the line before. Narrow enough that the
    // page's maxWidth: 420 grid wraps its text: this used to come from the file's own afterEach
    // leaving the viewport at 414x896, which the kit's own reset (to the project's default, not
    // this file's) no longer does, so the test sets it itself.
    await page.viewport(414, 896);
    const { host } = await render(
      <Page>
        <div style={{ display: "grid", gap: 2 }}>
          <Heading level={2}>Braised short ribs</Heading>
          <Text>Brown the ribs, then braise them low for three hours.</Text>
          <Badge>Make ahead</Badge>
          <Text>Serves six, with polenta or mash.</Text>
          <Link href="/recipes/polenta">Soft polenta</Link>
          <Text size="sm">Keeps for four days in the fridge.</Text>
        </div>
      </Page>,
    );
    const texts = [...host.querySelectorAll<HTMLElement>("*")].filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim()) && element.checkVisibility());
    const required = (element: Element) => {
      const style = getComputedStyle(element);
      const size = Number.parseFloat(style.fontSize);
      return size >= 24 || (Number.parseInt(style.fontWeight, 10) >= 700 && size >= 18.66) ? 3 : 4.5;
    };
    for (const scheme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", scheme === "dark");
      await act(() => setOpen(false));
      // The switch to dark eases each control's colours, and X-ray's outlines fade as it closes: measure once they have
      // landed, not a frame in between, which a loaded runner can catch (#483).
      await settled();
      for (const text of texts) expect(await measureTextContrast(text, required(text)), `${scheme}, before X-ray: ${text.textContent}`).toEqual({ pass: true });
      await act(() => setOpen(true));
      await drawn(pageRoots(host).length);
      await settled();
      for (const text of texts) expect(await measureTextContrast(text, required(text)), `${scheme}, under X-ray: ${text.textContent}`).toEqual({ pass: true });
      const shown = tags().filter(live).map((tag) => tag.getBoundingClientRect());
      for (const [index, a] of shown.entries()) {
        for (const b of shown.slice(index + 1)) expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${scheme}: two tags overlap`).toBe(true);
      }
    }
    document.documentElement.classList.remove("dark");
    // Every line of text measured twice in each scheme: about 16 s in WebKit on CI, so the budget is twice that.
  }, 60_000);

  it("does not measure contrast while a transition is still listed as finished, as WebKit lists one for a moment after it ends (#3361)", async () => {
    await render(<Page />);
    // The page already rests: wait out any real animation the mount left running, so only the
    // faked entry below decides when settled() resolves.
    await settled();
    const real = document.getAnimations.bind(document);
    const stale = { playState: "finished", effect: { getTiming: () => ({ iterations: 1 }) } } as unknown as Animation;
    let listed = true;
    vi.spyOn(document, "getAnimations").mockImplementation(() => (listed ? [...real(), stale] : real()));
    setTimeout(() => {
      listed = false;
    }, 200);
    const before = performance.now();
    await settled();
    // A loaded runner can take longer than 200ms to reach this poll, but never less: settled() must
    // not resolve the instant nothing is "running", only once the finished entry is gone too, as a
    // measurement taken in between would read the page before WebKit's paint caught up to it (#3361: a
    // ratio of 2.49:1 measured against an outline WebKit had not yet finished drawing).
    expect(performance.now() - before).toBeGreaterThanOrEqual(200);
  });

  it("marks data-ouro-settling while a scroll repositions its outlines, with no Animation object to tell settled() apart (#3361)", async () => {
    // A scroll's reposition is a plain style write (place(), no CSS transition), so document.getAnimations()
    // never lists it: only this attribute tells a test the outlines have not caught up to the scroll yet.
    const { host } = await render(<Page />);
    const components = pageRoots(host);
    await drawn(components.length);
    const own = layer()!;
    const starts: boolean[] = [];
    const observer = new MutationObserver(() => starts.push(own.hasAttribute("data-ouro-settling")));
    observer.observe(own, { attributes: true, attributeFilter: ["data-ouro-settling"] });
    try {
      scrollBy(0, 200);
      await expect.poll(() => outlines().every((outline, index) => onTarget(outline, components[index]!))).toBe(true);
      await settled();
      expect(starts, "data-ouro-settling toggled true at least once while the scroll's reposition was pending").toContain(true);
      expect(own.hasAttribute("data-ouro-settling"), "cleared once the reposition is drawn and settled() may resolve").toBe(false);
    } finally {
      observer.disconnect();
    }
  });

  it("clears data-ouro-settling itself on unmount, even though a reference to the layer root can outlive the component", async () => {
    // A reposition can still be pending (the attribute set) the instant X-ray closes: its own next frame,
    // which would otherwise clear it, never comes once the component unmounts and cancels that frame. The
    // cleanup must clear the attribute itself, since this held reference to the now-detached root still
    // shows whatever it left behind.
    const { host } = await render(<Page />);
    await drawn(pageRoots(host).length);
    const own = layer()!;
    own.setAttribute("data-ouro-settling", "");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect(own.hasAttribute("data-ouro-settling"), "cleanup clears it, rather than leaving it for the cancelled frame").toBe(false);
  });

  it("does not measure contrast while a scroll-triggered reposition is still pending, with no Animation to catch it (#3361)", async () => {
    await render(<Page />);
    await settled();
    const own = layer()!;
    own.setAttribute("data-ouro-settling", "");
    setTimeout(() => own.removeAttribute("data-ouro-settling"), 200);
    const before = performance.now();
    await settled();
    // A loaded runner can take longer than 200ms to reach this poll, but never less: settled() must wait
    // out a reposition with no Animation object (a scroll, say) exactly as it waits out a transition, since
    // measureTextContrast's own settleTransitions() waits on the very same attribute (#3361).
    expect(performance.now() - before).toBeGreaterThanOrEqual(200);
  });

  it("does not outline itself, an overlay's wrappers, a hidden component or a part apart from its component", async () => {
    const { host } = await render(
      <Page>
        <RadioGroup
          legend="Size"
          defaultValue="s"
          options={[
            { value: "s", label: "Small" },
            { value: "m", label: "Medium" },
            { value: "l", label: "Large" },
            { value: "xl", label: "Extra large" },
          ]}
        />
        <div hidden>
          <Button>Hidden</Button>
        </div>
        {/* A visually hidden root, one pixel square. */}
        <span data-ouro="badge" className="sr-only">
          Hidden badge
        </span>
      </Page>,
    );
    await drawn(4);
    // A Radio's root is a part of the radio-group around it, so the group counts once, not once per option.
    expect(host.querySelectorAll('[data-ouro="radio"]')).toHaveLength(4);
    expect(tags().map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox", "radio-group"]);
    await expect.element(page.getByRole("button", { name: "4 components", exact: true })).toBeVisible();
    // X-ray's own bar holds Buttons, which it leaves out.
    expect(layer()!.querySelectorAll('[data-ouro="button"]').length).toBeGreaterThan(0);
    expect(host.querySelector("[hidden] [data-ouro]")).not.toBeNull();
    // A visually hidden root has nothing to outline.
    expect(host.querySelector<HTMLElement>(".sr-only[data-ouro]")!.getBoundingClientRect().width).toBe(1);
  });

  it("outlines a page's own controls by role and accessible name, with the action each is bound to, only when controls is set", async () => {
    const own = (
      <div>
        <button type="button" data-ax-action="pay-invoice">Pay invoice</button>
        <a href="/help">Help</a>
        <label>
          Email <input type="text" />
        </label>
        <button type="button" aria-label="Close panel">x</button>
      </div>
    );
    await render(<Page inspector={{ controls: true }}>{own}</Page>);
    await drawn(7);
    const names = tags().map((tag) => tag.textContent);
    expect(names.slice(3)).toEqual(["button: Pay invoice → pay-invoice", "link: Help", "textbox: Email", "button: Close panel"]);
    expect(tags().slice(3).every((tag) => !tag.hasAttribute("href"))).toBe(true);
  });

  it("names a page's own control from the elements aria-labelledby points to, and falls back when they are empty", async () => {
    await render(
      <Page inspector={{ controls: true }}>
        <div>
          <span id="first-part">Save</span>
          <span id="second-part">draft</span>
          <button type="button" aria-labelledby="first-part second-part">x</button>
          <button type="button" aria-labelledby="missing-part" aria-label="Fallback name">y</button>
        </div>
      </Page>,
    );
    await drawn(5);
    expect(tags().slice(3).map((tag) => tag.textContent)).toEqual(["button: Save draft", "button: Fallback name"]);
  });

  it("reads each kind of page control's role and name, skips what a person can't reach, and lists them in the sheet", async () => {
    await render(
      <Page inspector={{ controls: true }}>
        <div>
          <input type="checkbox" aria-label="Agree" />
          <input type="radio" aria-label="Pick" />
          <input type="range" aria-label="Volume" />
          <input type="submit" value="Send" />
          <input type="search" aria-label="Find" />
          <select aria-label="Size">
            <option>S</option>
          </select>
          <textarea placeholder="Notes" />
          <div role="switch" aria-checked="false" tabIndex={0}>Dark mode</div>
          <button type="button" role="tab  presentation">Overview</button>
          <input type="reset" value="Clear" />
          <input type="button" value="Plain" />
          <input type="image" alt="Go" style={{ width: 24, height: 24 }} />
          <input type="text" placeholder="Hint" defaultValue="typed" />
          <input id="two" type="text" />
          <label htmlFor="two">One</label>
          <label htmlFor="two">Two</label>
          <div data-ax-action="div-action" style={{ width: 24, height: 24 }} />
          <button type="button" aria-label="Narrow" style={{ width: 1, height: 24, padding: 0, border: 0 }} />
          <button type="button" aria-label="Flat" style={{ width: 24, height: 1, padding: 0, border: 0 }} />
          <button type="button" title="Titled" style={{ width: 24, height: 24 }} />
          <button type="button" data-ax-action="only-action" style={{ width: 24, height: 24 }} />
          <button type="button" aria-label="   Spaced   out   ">z</button>
          <input type="hidden" name="secret" />
          <button type="button" style={{ display: "none" }}>Hidden</button>
          <button type="button" style={{ width: 1, height: 1, padding: 0, border: 0, overflow: "hidden" }} aria-label="Tiny" />
        </div>
      </Page>,
    );
    await drawn(23);
    const text = tags().slice(3).map((tag) => tag.textContent);
    expect(text).toEqual([
      "checkbox: Agree",
      "radio: Pick",
      "slider: Volume",
      "button: Send",
      "textbox: Find",
      "combobox: Size",
      "textbox: Notes",
      "switch: Dark mode",
      "tab: Overview",
      "button: Clear",
      "button: Plain",
      "button",
      "textbox: Hint",
      "textbox: One Two",
      "button: div-action → div-action",
      "button: Narrow",
      "button: Flat",
      "button: Titled",
      "button: only-action → only-action",
      "button: Spaced out",
    ]);
    await userEvent.click(page.getByRole("button", { name: "23 components" }));
    const sheet = page.getByRole("dialog", { name: "X-ray" });
    await expect.element(sheet).toBeVisible();
    const rows = [...sheet.element().querySelectorAll("[data-ouro-inspector-list] li")];
    expect(rows.slice(3).map((row) => row.textContent)).toEqual(text);
    expect(rows.slice(3).every((row) => !row.querySelector("a"))).toBe(true);
    expect(sheet.element().textContent).toContain("Every Ouro HX component and every other control on this page, in order.");
  }, 15_000);

  it("leaves the page's own controls behind an open modal, and keeps its component links out of the tab order", async () => {
    await page.viewport(390, 844);
    await render(
      <Page inspector={{ controls: true }}>
        <button type="button">Outside</button>
        <Dialog title="Share" trigger={<Button>Share</Button>}>
          <Button>Copy link</Button>
        </Dialog>
      </Page>,
    );
    await drawn(5);
    expect(tags()[0]!.getAttribute("tabindex")).toBe("-1");
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await expect.poll(() => tags().map((tag) => tag.textContent)).toEqual(["sheet", "button"]);
  }, 15_000);

  it("says in the sheet that it lists only Ouro components when controls is off", async () => {
    await render(<Page />);
    await drawn(3);
    await userEvent.click(page.getByRole("button", { name: "3 components" }));
    const sheet = page.getByRole("dialog", { name: "X-ray" });
    await expect.element(sheet).toBeVisible();
    expect(sheet.element().textContent).toContain("Every Ouro HX component on this page, in order.");
  });

  it("shows an unnamed control by its role alone", async () => {
    await render(
      <Page inspector={{ controls: true }}>
        <div>
          <button type="button" style={{ width: 24, height: 24 }} />
        </div>
      </Page>,
    );
    await drawn(4);
    expect(tags()[3]!.textContent).toBe("button");
  });

  it("starts and stops outlining a page's own controls when controls changes while X-ray is open", async () => {
    function Toggle() {
      const [on, setOn] = useState(false);
      return (
        <Page inspector={{ controls: on }}>
          <button type="button" onClick={() => setOn((value) => !value)}>Switch</button>
        </Page>
      );
    }
    await render(<Toggle />);
    await drawn(3);
    await userEvent.click(page.getByRole("button", { name: "Switch" }));
    await drawn(4);
    expect(tags().map((tag) => tag.textContent)).toContain("button: Switch");
    await userEvent.click(page.getByRole("button", { name: "Switch" }));
    await drawn(3);
  });

  it("leaves a page's own controls alone unless controls is set", async () => {
    await render(
      <Page>
        <button type="button">Plain</button>
      </Page>,
    );
    await drawn(3);
    expect(tags().map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox"]);
  });

  it("does not outline a component no one can see, and outlines it while hover or focus shows it", async () => {
    const { host } = await render(
      <Page>
        <style>{".reveal [data-ouro] { opacity: 0 } .reveal:hover [data-ouro], .reveal:focus-within [data-ouro] { opacity: 1 }"}</style>
        {/* A message whose action shows only on hover or focus. The page stops those events on their way up, and X-ray still hears them. */}
        <div className="reveal" style={{ padding: 8 }} onPointerOver={(event) => event.stopPropagation()} onFocus={(event) => event.stopPropagation()} onBlur={(event) => event.stopPropagation()}>
          <p data-testid="message">See you at six</p>
          <Button>Reply</Button>
        </div>
        <div style={{ opacity: 0 }}>
          <Badge>Faded</Badge>
        </div>
        <div style={{ visibility: "hidden" }}>
          <Badge>Invisible</Badge>
        </div>
      </Page>,
    );
    const reply = host.querySelector<HTMLElement>(".reveal [data-ouro]")!;
    const names = () => tags().map((tag) => tag.textContent);
    await drawn(3);
    expect(names()).toEqual(["button", "badge", "checkbox"]);
    await settled();
    await userEvent.hover(host.querySelector("[data-testid=message]")!);
    await drawn(4);
    expect(names()).toEqual(["button", "badge", "checkbox", "button"]);
    expect(onTarget(outlines()[3]!, reply)).toBe(true);
    await userEvent.unhover(host.querySelector("[data-testid=message]")!);
    await drawn(3);
    await settled();
    await act(() => reply.focus());
    await drawn(4);
    // Once nothing moves, so X-ray hears the blur rather than measuring a transition's frames.
    await settled();
    await act(() => reply.blur());
    await drawn(3);
  });

  it("measures once more the frame after motion ends, as WebKit can read the old style in the frame a transition ends, then rests", async () => {
    const { host } = await render(
      <Page>
        <style>{".reveal [data-ouro] { opacity: 0 } .reveal:focus-within [data-ouro] { opacity: 1 }"}</style>
        <div className="reveal">
          <Button>Reply</Button>
        </div>
      </Page>,
    );
    const reply = host.querySelector<HTMLElement>(".reveal [data-ouro]")!;
    await drawn(3);
    await act(() => reply.focus());
    await drawn(4);
    await settled();
    // The frame a transition ends, read as WebKit read it on a CI runner: the button still shows, though nothing runs.
    const check = Element.prototype.checkVisibility;
    let ran = false;
    let stale = 0;
    vi.spyOn(Element.prototype, "checkVisibility").mockImplementation(function (this: Element, options?: CheckVisibilityOptions) {
      if (this !== reply) return check.call(this, options);
      const running = reply.getAnimations().some((animation) => animation.playState === "running");
      const old = ran && !running && stale === 0;
      ran = running;
      if (old) stale++;
      return old || check.call(this, options);
    });
    await act(() => reply.blur());
    await drawn(3);
    expect(stale).toBe(1);
    // Once nothing moves, X-ray measures nothing more until the page changes.
    const reads = vi.spyOn(document, "getAnimations");
    await settled();
    await frame();
    await frame();
    reads.mockClear();
    for (let index = 0; index < 5; index++) await frame();
    expect(reads).not.toHaveBeenCalled();
  });

  /**
   * Focuses, then blurs, an action shown only on focus. It still reads as shown while `stale` says so, given how many
   * times X-ray has measured since, and nothing is listed as moving. Returns that count.
   */
  async function blurWhile(stale: (measures: number) => boolean, beforeBlur = () => {}) {
    const { host } = await render(
      <Page>
        <style>{".reveal [data-ouro] { opacity: 0; transition: none } .reveal:focus-within [data-ouro] { opacity: 1 }"}</style>
        <div className="reveal">
          <Button>Reply</Button>
        </div>
      </Page>,
    );
    const reply = host.querySelector<HTMLElement>(".reveal [data-ouro]")!;
    await drawn(3);
    await act(() => reply.focus());
    await drawn(4);
    await settled();
    let measures = 0;
    const check = Element.prototype.checkVisibility;
    vi.spyOn(Element.prototype, "checkVisibility").mockImplementation(function (this: Element, options?: CheckVisibilityOptions) {
      return (this === reply && stale(measures)) || check.call(this, options);
    });
    // X-ray lists the page's animations once, at the end of each measure.
    vi.spyOn(document, "getAnimations").mockImplementation(() => {
      measures++;
      return [];
    });
    beforeBlur();
    await act(() => reply.blur());
    return () => measures;
  }

  /** Holds every frame from `hold()` on, so only the backstop measures, until `release()` runs the ones X-ray has not cancelled. */
  function heldFrames() {
    const [real, realCancel] = [window.requestAnimationFrame, window.cancelAnimationFrame];
    const held = new Map<number, FrameRequestCallback>();
    let holding = false;
    let next = 1e6;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      if (!holding) return real(callback);
      held.set(++next, callback);
      return next;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => (held.delete(id) ? undefined : realCancel(id)));
    const step = () => {
      const due = [...held.values()];
      held.clear();
      for (const callback of due) real(callback);
    };
    return {
      holding: () => holding,
      hold: () => void (holding = true),
      /** Runs the frame X-ray waits for, and holds the one it asks for next. */
      step,
      release: () => {
        holding = false;
        step();
      },
      restore: () => {
        vi.stubGlobal("requestAnimationFrame", real);
        vi.stubGlobal("cancelAnimationFrame", realCancel);
      },
    };
  }

  it("measures a second frame after focus leaves, as the first can read the old style before any transition starts (ourostack/ouro-ui#478)", async () => {
    const frames = heldFrames();
    const later = window.setTimeout;
    try {
      const measures = await blurWhile((count) => count === 0, () => {
        frames.hold();
        // No backstop, so only frames measure.
        vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, delay?: number) => (delay === 500 ? 0 : later(run, delay))) as typeof setTimeout);
      });
      frames.step();
      await expect.poll(measures).toBe(1);
      expect(outlines()).toHaveLength(4);
      frames.step();
      await expect.poll(measures).toBe(2);
      frames.release();
      await drawn(3);
      for (let index = 0; index < 3; index++) await frame();
      expect(measures()).toBe(2);
    } finally {
      frames.restore();
    }
  });

  it("keeps measuring until a frame comes when its backstop read the old style outside one, and says it has not settled (ourostack/ouro-ui#478)", async () => {
    const frames = heldFrames();
    try {
      const measures = await blurWhile(frames.holding, frames.hold);
      // A second one, so a renderer that drops the frame after the backstop cannot leave the outline behind.
      await expect.poll(measures).toBeGreaterThan(1);
      expect(outlines()).toHaveLength(4);
      expect(layer()!.hasAttribute("data-ouro-settling")).toBe(true);
      frames.release();
      await drawn(3);
      await expect.poll(() => layer()!.hasAttribute("data-ouro-settling")).toBe(false);
    } finally {
      frames.restore();
    }
  });

  it("sets no more backstops in a hidden tab, which has no frames, and measures again once it shows, even if its frame was dropped (ourostack/ouro-ui#478)", async () => {
    const frames = heldFrames();
    const timers = vi.spyOn(window, "setTimeout");
    let hidden: { mockRestore(): void } | undefined;
    const backstops = () => timers.mock.calls.filter(([, delay]) => delay === 500).length;
    try {
      const measures = await blurWhile(frames.holding, () => {
        frames.hold();
        hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        timers.mockClear();
      });
      await expect.poll(measures).toBe(1);
      expect(backstops()).toBe(1);
      expect(outlines()).toHaveLength(4);
      // The tab shows again, and the frame X-ray waited for never comes: the backstop is back.
      hidden!.mockRestore();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(layer()!.hasAttribute("data-ouro-settling")).toBe(true);
      expect(backstops()).toBe(2);
      await expect.poll(measures).toBeGreaterThan(1);
      frames.release();
      await drawn(3);
    } finally {
      frames.restore();
    }
  });

  it("follows its components as the page scrolls and resizes", async () => {
    const { host } = await render(<Page />);
    const components = pageRoots(host);
    await drawn(components.length);
    scrollBy(0, 200);
    await expect.poll(() => outlines().every((outline, index) => onTarget(outline, components[index]!))).toBe(true);
    expect(components[0]!.getBoundingClientRect().top).toBeLessThan(0);
    await page.viewport(800, 600);
    await expect.poll(() => outlines().every((outline, index) => onTarget(outline, components[index]!))).toBe(true);
    // A resize that changes no component's size still makes X-ray measure: a pinned component can move.
    await settled();
    dispatchEvent(new Event("resize"));
    expect(layer()!.hasAttribute("data-ouro-settling")).toBe(true);
  }, 15_000);

  it("follows a component that moves inside a scrolled box, and one that changes size", async () => {
    const { host } = await render(
      <Page>
        <div data-testid="scroller" style={{ height: 80, overflow: "auto" }}>
          <div style={{ height: 120 }} />
          <Button>Deep</Button>
          <div style={{ height: 120 }} />
        </div>
      </Page>,
    );
    const components = pageRoots(host);
    await drawn(components.length);
    host.querySelector<HTMLElement>('[data-testid="scroller"]')!.scrollTop = 90;
    await expect.poll(() => outlines().every((outline, index) => onTarget(outline, components[index]!))).toBe(true);
    (components[1] as HTMLElement).style.padding = "20px";
    await expect.poll(() => outlines().every((outline, index) => onTarget(outline, components[index]!))).toBe(true);
  });

  it("hides the outline and tag of a component scrolled out of view inside a box, and clips one partly out", async () => {
    const { host } = await render(
      <Page>
        <div data-testid="scroller" style={{ height: 80, overflow: "auto" }}>
          <div style={{ height: 120 }} />
          <Button>Deep</Button>
          <div style={{ height: 120 }} />
        </div>
      </Page>,
    );
    const components = pageRoots(host);
    await drawn(components.length);
    const deep = outlines()[3]!;
    const tag = tags()[3]!;
    expect(tag.textContent).toBe("button");
    // Below the box's bottom edge: nothing of it shows, so neither does its outline, and its tag takes no tap.
    expect(getComputedStyle(deep).visibility).toBe("hidden");
    const at = tag.getBoundingClientRect();
    expect(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)).not.toBe(tag);
    // Half in view: the outline shows only the part in the box.
    const scroller = host.querySelector<HTMLElement>('[data-testid="scroller"]')!;
    scroller.scrollTop = 60;
    await expect.poll(() => getComputedStyle(deep).visibility).toBe("visible");
    const frame = deep.querySelector<HTMLElement>("[data-ouro-inspector-frame]")!;
    const box = scroller.getBoundingClientRect();
    const visible = (components[3] as HTMLElement).getBoundingClientRect();
    await expect.poll(() => Number.parseFloat(getComputedStyle(frame).clipPath.match(/inset\(([\d.]+)px ([\d.]+)px ([\d.]+)px/)?.[3] ?? "0")).toBeCloseTo(visible.bottom - box.bottom, 0);
    // Its tag sits inside the part that shows.
    expect(tag.getBoundingClientRect().top).toBeGreaterThanOrEqual(box.top - 1);
    // All in view: no clip.
    scroller.scrollTop = 90;
    await expect.poll(() => getComputedStyle(frame).clipPath).toBe("none");
    expect(onTarget(deep, components[3]!)).toBe(true);
  });

  it("clips by each box a component's overflow belongs to, from the start edge on either axis", async () => {
    const { host } = await render(
      <Page>
        <div style={{ position: "relative" }}>
          <div style={{ height: 40, overflow: "hidden" }}>
            <div style={{ height: 60 }} />
            <div style={{ position: "absolute", top: 50 }}>
              <Button>Pinned</Button>
            </div>
            <div style={{ position: "fixed", right: 8, bottom: 80 }}>
              <Badge>Fixed</Badge>
            </div>
          </div>
          <div data-testid="across" style={{ overflowX: "clip", paddingTop: 24 }}>
            <div style={{ marginInlineStart: -20 }}>
              <Button>Across</Button>
            </div>
          </div>
        </div>
      </Page>,
    );
    const components = pageRoots(host);
    await drawn(components.length);
    // Out of the hidden box's overflow by their position, the pinned button and the fixed badge show in full.
    for (const index of [3, 4]) {
      expect(getComputedStyle(outlines()[index]!).visibility).toBe("visible");
      expect(getComputedStyle(outlines()[index]!.querySelector("[data-ouro-inspector-frame]")!).clipPath).toBe("none");
      expect(onTarget(outlines()[index]!, components[index]!)).toBe(true);
    }
    // Cut at its start edge, the button's outline starts at the box, and so does its tag.
    const across = outlines()[5]!;
    const box = host.querySelector('[data-testid="across"]')!.getBoundingClientRect();
    expect(getComputedStyle(across.querySelector("[data-ouro-inspector-frame]")!).clipPath).toBe("inset(0px 0px 0px 20px)");
    expect(tags()[5]!.getBoundingClientRect().left).toBeCloseTo(box.left, 0);
  });

  it("outlines only the components of an open modal, whose controls stay within reach", async () => {
    await page.viewport(390, 844);
    const onCopy = vi.fn();
    await render(
      <Page>
        <Dialog title="Share" trigger={<Button>Share</Button>}>
          <Button onClick={onCopy}>Copy link</Button>
        </Dialog>
      </Page>,
    );
    await drawn(4);
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    const copy = page.getByRole("button", { name: "Copy link" }).element() as HTMLElement;
    await expect.poll(() => document.getAnimations().filter((animation) => animation.playState === "running").length).toBe(0);
    // The page behind the modal is out of reach, so X-ray leaves it: only the dialog (a sheet at this width) and its button.
    await expect.poll(() => tags().map((tag) => tag.textContent)).toEqual(["sheet", "button"]);
    await expect.poll(() => onTarget(outlines()[1]!, copy)).toBe(true);
    // Nothing of X-ray's lies over the dialog's controls, its bar included.
    await expect
      .poll(() => {
        const box = copy.getBoundingClientRect();
        return copy.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })
      .toBe(true);
    expect(getComputedStyle(layer()!.querySelector('section')!).visibility).toBe("hidden");
    await userEvent.click(page.getByRole("button", { name: "Copy link" }));
    expect(onCopy).toHaveBeenCalledOnce();
  }, 15_000);

  it("outlines a non-modal sheet and the page beside it, whose components stay within reach", async () => {
    await page.viewport(1280, 800);
    await render(
      <Page>
        <Sheet title="Look" side="right" modal={false} open onOpenChange={() => {}}>
          <Badge>Ocean</Badge>
        </Sheet>
      </Page>,
    );
    await expect.poll(() => document.getAnimations().filter((animation) => animation.playState === "running").length).toBe(0);
    const sheet = document.querySelector<HTMLElement>('[data-ouro="sheet"]')!;
    await expect.poll(() => outlines().some((outline) => onTarget(outline, sheet))).toBe(true);
    expect(tags().map((tag) => tag.textContent)).toEqual(expect.arrayContaining(["button", "badge", "checkbox", "sheet"]));
    expect(layer()!.hasAttribute("data-modal")).toBe(false);
    const save = page.getByRole("button", { name: "Save recipe" }).element() as HTMLElement;
    const box = save.getBoundingClientRect();
    expect(save.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).toBe(true);
  }, 15_000);

  it("hides the tag of a component an open menu covers, and leaves the menu's items within reach", async () => {
    await page.viewport(1280, 800);
    const onEdit = vi.fn();
    await render(
      <Page>
        <Menu trigger={<Button>Actions</Button>}>
          <MenuItem onClick={onEdit}>Edit</MenuItem>
          <MenuItem>Print</MenuItem>
          <MenuItem>Duplicate</MenuItem>
          <MenuItem>Delete</MenuItem>
        </Menu>
        <Button>Under</Button>
      </Page>,
    );
    await drawn(5);
    const under = page.getByRole("button", { name: "Under" }).element();
    await expect.poll(() => live(tagOn(under))).toBe(true);
    await userEvent.click(page.getByRole("button", { name: "Actions" }));
    await expect.element(page.getByRole("menu")).toBeVisible();
    await settled();
    await expect.poll(() => hidden(under)).toBe(true);
    await expect.poll(() => live(tagOn(page.getByRole("button", { name: "Actions" }).element()))).toBe(true);
    await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledOnce();
    // With the menu gone, the tag is back.
    await expect.poll(() => live(tagOn(under))).toBe(true);
  }, 15_000);

  it("hides the tag of a component an open select list covers, and leaves its options within reach", async () => {
    await page.viewport(1280, 800);
    const onValueChange = vi.fn();
    await render(
      <Page>
        <Select
          label="Course"
          placeholder="Choose a course"
          onValueChange={onValueChange}
          options={["Starter", "Main", "Side", "Dessert", "Drink"].map((label) => ({ value: label.toLowerCase(), label }))}
        />
        <Button>Under</Button>
      </Page>,
    );
    await drawn(5);
    const under = page.getByRole("button", { name: "Under" }).element();
    await expect.poll(() => live(tagOn(under))).toBe(true);
    // Hold the timer clock across press and release so a runner stall cannot let Base UI's 400ms
    // SELECTED_DELAY expire and make pointerup select an aligned option and close the list (#6610).
    await pressAndLetGo('[data-ouro-control="select"][data-ouro-part="trigger"]', { frames: 1 });
    await expect.element(page.getByRole("listbox")).toBeVisible();
    await settled();
    await expect.poll(() => hidden(under)).toBe(true);
    await userEvent.click(page.getByRole("option", { name: "Dessert" }));
    expect(onValueChange).toHaveBeenCalledWith("dessert");
  }, 15_000);

  it("hides a tag an overlay lies over though its component shows", async () => {
    const { host } = await render(
      <Page>
        <Button>Under</Button>
      </Page>,
    );
    await drawn(4);
    const under = host.querySelectorAll('[data-ouro="button"]')[1]!;
    await expect.poll(() => tagOn(under)).toBeTruthy();
    const tag = tagOn(under)!;
    const box = tag.getBoundingClientRect();
    // An overlay's popup in its portal, lying over the tag but not the button.
    const portal = document.createElement("div");
    portal.setAttribute("data-ouro", "popover-portal");
    portal.style.cssText = `position: fixed; left: ${box.left}px; top: ${box.top}px; width: ${box.width}px; height: ${box.height}px; background: white`;
    document.body.append(portal);
    mounted.push(portal);
    await expect.poll(() => live(tag)).toBe(false);
    portal.style.left = `${box.right + 40}px`;
    await expect.poll(() => live(tag)).toBe(true);
  });

  it("hides the tag of a component the page covers where its tag points, right to left too", async () => {
    const { host } = await render(
      <Page>
        <div dir="rtl" style={{ position: "relative" }}>
          <Button>Covered</Button>
          <div data-testid="cover" style={{ position: "absolute", top: 0, insetInlineStart: 0, width: 24, height: 24, background: "white" }} />
        </div>
      </Page>,
    );
    await drawn(4);
    await expect.poll(() => tagOn(host.querySelectorAll('[data-ouro="button"]')[1]!)).toBeTruthy();
    const tag = tagOn(host.querySelectorAll('[data-ouro="button"]')[1]!)!;
    await expect.poll(() => live(tag)).toBe(false);
    // Moved to the far end, the cover leaves the corner the tag points to.
    const cover = host.querySelector<HTMLElement>('[data-testid="cover"]')!;
    cover.style.insetInlineStart = "auto";
    cover.style.insetInlineEnd = "0";
    await expect.poll(() => live(tag)).toBe(true);
  });

  it("keeps the tags of components inside a linked card, whose link stretches over them", async () => {
    const { host } = await render(
      <Page>
        <Card title="Overnight oats" href="/recipes/oats">
          <Badge>Vegan</Badge>
        </Card>
      </Page>,
    );
    await drawn(pageRoots(host).length);
    const badge = host.querySelectorAll('[data-ouro="badge"]')[1]!;
    // The card's link lies over the badge, but it is the card's own: the badge still shows its tag.
    const box = badge.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + 4, box.top + 4)?.closest("[data-stretched-link]")).not.toBeNull();
    await expect.poll(() => live(tagOn(badge))).toBe(true);
    const tag = tagOn(badge)!;
    const at = tag.getBoundingClientRect();
    expect(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)).toBe(tag);
  });

  it("keeps its bar while a combobox list is open inside a popover, which leaves the page within reach", async () => {
    await page.viewport(1280, 800);
    await render(
      <Page>
        <Popover title="Filters" modal={false} trigger={<Button>Filters</Button>}>
          <Combobox label="Herb" items={["Basil", "Dill", "Thyme"]} />
        </Popover>
      </Page>,
    );
    await drawn(4);
    await userEvent.click(page.getByRole("button", { name: "Filters" }));
    await userEvent.click(page.getByRole("combobox", { name: "Herb" }));
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("listbox")).toBeVisible();
    await settled();
    // The open list leaves the page, X-ray included, to assistive technology, and no modal dialog shuts it off.
    expect(layer()!.closest('[aria-hidden="true"], [inert]')).toBeNull();
    await frame();
    expect(layer()!.hasAttribute("data-modal")).toBe(false);
    expect(getComputedStyle(layer()!.querySelector('section')!).visibility).toBe("visible");
    expect(tags().slice(0, 4).map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox", "button"]);
  }, 15_000);

  it("keeps its bar while a popover is open, which leaves the page within reach", async () => {
    await page.viewport(1280, 800);
    await render(
      <Page>
        <Popover title="Share recipe" modal={false} trigger={<Button>Share</Button>}>
          <p>Send it to a friend.</p>
        </Popover>
      </Page>,
    );
    await drawn(4);
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await expect.element(page.getByRole("dialog", { name: "Share recipe" })).toBeVisible();
    await settled();
    await frame();
    expect(layer()!.hasAttribute("data-modal")).toBe(false);
    const bar = layer()!.querySelector<HTMLElement>('section')!;
    expect(getComputedStyle(bar).visibility).toBe("visible");
    // The page's own components keep their tags.
    expect(tags().slice(0, 4).map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox", "button"]);
    await userEvent.click(page.getByRole("region", { name: "X-ray" }).getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  }, 15_000);

  it("outlines a component added while it is open, and drops one that goes", async () => {
    const { rerender } = await render(<Page />);
    await drawn(3);
    await rerender(
      <Page>
        <Button>Added</Button>
      </Page>,
    );
    await drawn(4);
    expect(tags().map((tag) => tag.textContent)).toEqual(["button", "badge", "checkbox", "button"]);
    await rerender(<Page />);
    await drawn(3);
  });

  it("follows a component inside an overlay as it opens", async () => {
    // A centered dialog, not the sheet a phone width shows.
    await page.viewport(1280, 800);
    await render(
      <Page>
        <Dialog title="Share" trigger={<Button>Share</Button>}>
          <Button>Copy link</Button>
        </Dialog>
      </Page>,
    );
    await drawn(4);
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    const copy = page.getByRole("button", { name: "Copy link" }).element();
    await expect.poll(() => tags().some((tag) => tag.textContent === "dialog")).toBe(true);
    await expect.poll(() => document.getAnimations().filter((animation) => animation.playState === "running").length).toBe(0);
    // The outlines follow on the inspector's next frame, which a loaded runner can draw late.
    await expect.poll(() => tags().some((tag, index) => tag.textContent === "button" && outlines()[index] !== undefined && onTarget(outlines()[index]!, copy))).toBe(true);
    // The outlines are above the dialog, so its components show theirs.
    expect(Number(getComputedStyle(layer()!).zIndex)).toBeGreaterThan(Number(getComputedStyle(document.querySelector('[data-ouro="dialog-portal"]')!).zIndex));
  }, 15_000);

  it("lets a click through an outline reach the control underneath, and only the tags take a pointer", async () => {
    const onClick = vi.fn();
    await render(
      <Page>
        <Button onClick={onClick}>Underneath</Button>
      </Page>,
    );
    await drawn(4);
    const button = page.getByRole("button", { name: "Underneath" }).element();
    const box = button.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + box.width / 2, box.bottom - 4)).toBe(button);
    await userEvent.click(button, { position: { x: box.width / 2, y: box.height - 4 } });
    expect(onClick).toHaveBeenCalledOnce();
    for (const outline of outlines()) expect(getComputedStyle(outline).pointerEvents).toBe("none");
    for (const tag of tags()) expect(getComputedStyle(tag).pointerEvents).toBe("auto");
  });

  it("lists every component in document order in its sheet, with docs and source links", async () => {
    const sourceHref = (item: string, element: Element) => (item === "badge" ? undefined : `https://github.com/spoonjoy/spoonjoy-v2/blob/main/app/${item}.tsx#${element.tagName.toLowerCase()}`);
    await render(<Page inspector={{ sourceHref }} />);
    await drawn(3);
    await userEvent.click(page.getByRole("button", { name: "3 components" }));
    const sheet = page.getByRole("dialog", { name: "X-ray" });
    await expect.element(sheet).toBeVisible();
    const items = [...sheet.element().querySelectorAll("[data-ouro-inspector-list] li")];
    expect(items.map((item) => item.querySelector("code")!.textContent)).toEqual(["button", "badge", "checkbox"]);
    await expect.element(page.getByRole("link", { name: "Docs for checkbox (opens in a new tab)" })).toHaveAttribute("href", docsHref("checkbox"));
    await expect.element(page.getByRole("link", { name: "Source of button (opens in a new tab)" })).toHaveAttribute("href", "https://github.com/spoonjoy/spoonjoy-v2/blob/main/app/button.tsx#button");
    expect(items[1]!.textContent).not.toContain("Source");
    // The outlines hide while the list is open, so none crosses it.
    expect(getComputedStyle(layer()!).visibility).toBe("hidden");
    // Escape closes the list first, and X-ray stays on.
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(getComputedStyle(layer()!).visibility).toBe("visible");
  }, 15_000);

  it("closes with Escape and with its Close button, and gives focus back", async () => {
    await render(<Page open={false} />);
    const before = page.getByRole("button", { name: "Save recipe" }).element() as HTMLElement;
    before.focus();
    await act(() => setOpen(true));
    await drawn(3);
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await expect.poll(layer).toBeNull();
    expect(document.activeElement).toBe(before);
    await act(() => setOpen(true));
    await drawn(3);
    await userEvent.click(page.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    await expect.poll(layer).toBeNull();
    expect(document.activeElement).toBe(before);
  }, 15_000);

  it("leaves Escape to another overlay that has focus", async () => {
    await render(
      <Page>
        <Dialog title="Share" trigger={<Button>Share</Button>}>
          <p>Send it to a friend.</p>
        </Dialog>
      </Page>,
    );
    await drawn(4);
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    await expect.element(page.getByRole("dialog", { name: "Share" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Share" })).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(layer()).not.toBeNull();
  }, 15_000);

  it("leaves an Escape the page has handled", async () => {
    await render(
      <Page>
        <input aria-label="Note" onKeyDown={(event) => event.key === "Escape" && event.preventDefault()} />
      </Page>,
    );
    await drawn(3);
    await userEvent.click(page.getByRole("textbox", { name: "Note" }));
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(layer()).not.toBeNull();
  });

  it("leaves Escape to an open combobox list, and closes on the next one", async () => {
    await render(
      <Page>
        <Combobox label="Herb" items={["Basil", "Dill", "Thyme"]} />
      </Page>,
    );
    await drawn(4);
    const input = page.getByRole("combobox", { name: "Herb" });
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("listbox")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(layer()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await expect.poll(layer).toBeNull();
  }, 15_000);

  it("fades in when it opens, and appears at once with reduced motion", async () => {
    const base = parseDuration(getComputedStyle(document.documentElement).getPropertyValue("--ouro-duration-base"));
    await render(<Page open={false} />);
    for (const reduced of [false, true]) {
      await commands.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
      // Opened synchronously, so the check runs before the frame in which a layer with nothing to fade drops its entering state.
      flushSync(() => setOpen(true));
      const opened = layer()!;
      expect(opened.getAttribute("data-starting-style")).toBe("");
      if (reduced) {
        await expectNoMotion(opened, { stem: "inspector", state: "data-starting-style", reduced });
        // Nothing moves: no transform runs on any outline either.
        for (const animation of document.getAnimations()) expect((animation as CSSTransition).transitionProperty).not.toMatch(/transform|translate|scale/);
      } else {
        await expectMotion(opened, { stem: "inspector", state: "data-starting-style", properties: { opacity: base }, reduced });
      }
      await expect.poll(() => opened.hasAttribute("data-starting-style")).toBe(false);
      expect(getComputedStyle(opened).opacity).toBe("1");
      await act(() => setOpen(false));
    }
  }, 15_000);

  it("opens with a scan down the screen that shows the outlines as it passes, and at once with reduced motion", async () => {
    await render(<Page open={false} />);
    for (const reduced of [false, true]) {
      await commands.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
      flushSync(() => setOpen(true));
      const opened = layer()!;
      const outlines = opened.querySelector<HTMLElement>('[data-ouro-part="outlines"]')!;
      const scan = opened.querySelector<HTMLElement>('[data-ouro-part="scan"]')!;
      // A named token the layer sets, which Ouro Feel reads as the sweep's duration.
      const sweep = parseDuration(getComputedStyle(outlines).getPropertyValue("--ouro-duration-scan"));
      expect(sweep).toBe(600);
      if (reduced) {
        await Promise.all([
          expectNoMotion(outlines, { stem: "inspector", state: "data-starting-style", reduced }),
          expectNoMotion(scan, { stem: "inspector", state: "data-starting-style", reduced }),
        ]);
        // No scan at all: nothing moves.
        expect(getComputedStyle(scan).display).toBe("none");
      } else {
        await Promise.all([
          expectMotion(outlines, { stem: "inspector", state: "data-starting-style", properties: { "clip-path": sweep }, reduced }),
          expectMotion(scan, { stem: "inspector", state: "data-starting-style", properties: { translate: sweep }, reduced }),
        ]);
        // The scan has gone below the screen, and every outline shows.
        expect(scan.getBoundingClientRect().top).toBeGreaterThanOrEqual(innerHeight);
        // Its slide over, the band is hidden, so a browser still reading the old style cannot draw it moving.
        expect(scan.style.visibility).toBe("hidden");
        // Another property's transition ending leaves the band as it is.
        scan.style.visibility = "";
        scan.dispatchEvent(new TransitionEvent("transitionend", { propertyName: "opacity", bubbles: true }));
        expect(scan.style.visibility).toBe("");
      }
      // Every outline shows: the clip ends as the whole screen, and the tags take the pointer where they sit.
      expect(getComputedStyle(outlines).clipPath).toBe("inset(0px)");
      expect(outlines.getBoundingClientRect()).toMatchObject({ top: 0, left: 0, width: innerWidth, height: innerHeight });
      await drawn(3);
      const tag = tags()[0]!.getBoundingClientRect();
      expect(document.elementFromPoint(tag.left + tag.width / 2, tag.top + tag.height / 2)).toBe(tags()[0]);
      await act(() => setOpen(false));
    }
  }, 15_000);

  it("puts a tag inside its outline at the top of the screen", async () => {
    const { host } = await render(<Page />);
    await drawn(3);
    scrollTo(0, pageRoots(host)[0]!.getBoundingClientRect().top + scrollY - 4);
    await expect.poll(() => tags()[0]!.hasAttribute("data-inside")).toBe(true);
    expect(tags()[1]!.hasAttribute("data-inside")).toBe(false);
  });

  it("counts one component in the singular, and links Ouro's public docs by default", async () => {
    await render(
      <div>
        <Button>Only one</Button>
        <Inspector open onOpenChange={() => {}} />
      </div>,
    );
    await drawn(1);
    await expect.element(page.getByRole("button", { name: "1 component", exact: true })).toBeVisible();
    expect(tags()[0]!.getAttribute("href")).toBe("https://ui.ouroboros.bot/docs/button/");
  });

  /** A page with its components far below the first screen, X-ray pointing one item out. */
  const Far = ({ spotlight, extra }: { spotlight: string; extra?: ReactNode }) => (
    <div>
      <Button>Near</Button>
      <div style={{ height: 2400 }} />
      <Badge>First</Badge>
      <Badge>Second</Badge>
      {extra}
      <div style={{ height: 2400 }} />
      <Inspector open onOpenChange={() => {}} docsHref={docsHref} spotlight={spotlight} />
    </div>
  );
  const status = () => page.getByRole("region", { name: "X-ray" }).getByRole("status");
  const spotlit = () => outlines().filter((outline) => outline.hasAttribute("data-spotlight"));

  it("points out the spotlit item: scrolls the first one into view, draws its outline stronger and names it on the bar", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host, rerender } = await render(<Far spotlight="badge" />);
    await drawn(3);
    const [, first, second] = pageRoots(host);
    // The outline follows the scroll on X-ray's next frame.
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, first!)).toBe(true);
    expect(into).toHaveBeenCalledTimes(1);
    expect(into.mock.contexts[0]).toBe(first);
    expect(spotlit()[0]!.getAttribute("data-spotlight")).toBe("");
    expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "smooth" }]);
    // The first badge comes to the middle of the scrollport, which scroll-padding can shorten.
    await expect.poll(() => Math.abs(first!.getBoundingClientRect().top + first!.getBoundingClientRect().height / 2 - scrollportMiddle()) < 2).toBe(true);
    await expect.element(status()).toHaveTextContent("Showing badge");
    // The spotlit frame is the primary color in full, two pixels wide; the others stay as they were.
    const stroke = (outline: HTMLElement) => getComputedStyle(outline.querySelector("[data-ouro-inspector-frame]")!);
    const other = outlines().find((outline) => onTarget(outline, second!))!;
    expect(stroke(spotlit()[0]!).strokeWidth).toBe("2px");
    expect(stroke(other).strokeWidth).toBe("1px");
    expect(stroke(spotlit()[0]!).stroke).not.toBe(stroke(other).stroke);
    // Scrolling on does not bring it back, nor does a change to the page.
    // Instant even where the app scrolls smoothly, so the check below reads where the page stays.
    // On a slow runner the smooth scroll can still be easing its last pixel; let it settle first,
    // or it carries on past the scroll back.
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await expect.poll(async () => {
      const before = scrollY;
      await frames();
      return scrollY === before;
    }).toBe(true);
    scrollTo({ top: 0, behavior: "instant" });
    await expect.poll(() => scrollY).toBe(0);
    await rerender(<Far spotlight="badge" extra={<Checkbox label="Added" />} />);
    await drawn(4);
    expect(into).toHaveBeenCalledTimes(1);
    expect(first!.getBoundingClientRect().top).toBeGreaterThan(innerHeight);
  });

  it("centres the spotlit item in the scrollport its root's scroll-padding leaves, as a phone's tab bar does", async () => {
    document.documentElement.style.scrollPaddingBottom = "96px";
    try {
      const { host } = await render(<Far spotlight="badge" />);
      await drawn(3);
      const [, first] = pageRoots(host);
      await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, first!)).toBe(true);
      await expect.poll(() => Math.abs(first!.getBoundingClientRect().top + first!.getBoundingClientRect().height / 2 - (innerHeight - 96) / 2) < 2).toBe(true);
    } finally {
      document.documentElement.style.removeProperty("scroll-padding-bottom");
    }
  });

  it("prefers the first spotlit item in the page's main content to one in its header", async () => {
    const { host } = await render(
      <div>
        <header>
          <Badge>Header</Badge>
        </header>
        <main>
          <Badge>Content</Badge>
          <Badge>Later</Badge>
        </main>
        <Inspector open onOpenChange={() => {}} docsHref={docsHref} spotlight="badge" />
      </div>,
    );
    await drawn(3);
    const [, content] = pageRoots(host);
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, content!)).toBe(true);
    // With nothing of the item in a main, the first anywhere.
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    const { host: bare } = await render(<Far spotlight="button" />);
    await drawn(3);
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, pageRoots(bare)[0]!)).toBe(true);
  });

  it("scrolls to the spotlit item at once with reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    await render(<Far spotlight="badge" />);
    await drawn(3);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "instant" }]);
  });

  it("scrolls to the spotlit item at once under OuroProvider's motion=\"reduced\", and smoothly under \"full\", whatever the device says", async () => {
    await commands.emulateMedia({ reducedMotion: "no-preference" });
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    await render(
      <OuroProvider motion="reduced">
        <Far spotlight="badge" />
      </OuroProvider>,
    );
    await drawn(3);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]![0]).toEqual(expect.objectContaining({ behavior: "instant" }));
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await render(
      <OuroProvider motion="full">
        <Far spotlight="badge" />
      </OuroProvider>,
    );
    await drawn(3);
    await expect.poll(() => into.mock.calls.length).toBe(2);
    expect(into.mock.calls[1]![0]).toEqual(expect.objectContaining({ behavior: "smooth" }));
  });

  /** A phone's page: an opener button at `buttonTop` and a badge at `badgeTop`, both fixed to the page, so the spotlit badge's place is exact. */
  const Opened = ({ buttonTop = 120, badgeTop, spotlight }: { buttonTop?: number; badgeTop: number; spotlight?: string }) => (
    <div style={{ position: "relative", height: 3400 }}>
      <div style={{ position: "absolute", top: buttonTop, left: 16, display: "flex" }}>
        <Button autoFocus>Show me the parts</Button>
      </div>
      <div style={{ position: "absolute", top: badgeTop, left: 16, display: "flex" }}>
        <Badge>Spotlit</Badge>
      </div>
      <Inspector open onOpenChange={() => {}} docsHref={docsHref} spotlight={spotlight} />
    </div>
  );
  const frames = async () => {
    await frame();
    await frame();
  };

  it("keeps the opener on screen when the spotlit item is far below it, scrolling only as far as that keeps it there", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host } = await render(<Opened badgeTop={880} spotlight="badge" />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    // Positions in the page do not change as it scrolls, so these are where the button and badge start.
    const buttonAt = button.getBoundingClientRect().top + scrollY;
    expect(badge.getBoundingClientRect().top + scrollY).toBeGreaterThanOrEqual(innerHeight);
    // Centring the badge would scroll the button past the top of the screen, so the page stops with the button at its top edge.
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, badge)).toBe(true);
    await expect.poll(() => Math.abs(scrollY - buttonAt) <= 1).toBe(true);
    await frames();
    expect(Math.abs(scrollY - buttonAt)).toBeLessThanOrEqual(1);
    expect(into).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    const shown = button.getBoundingClientRect();
    expect(shown.top).toBeGreaterThanOrEqual(-1);
    expect(shown.bottom).toBeLessThanOrEqual(innerHeight + 1);
    expect(badge.getBoundingClientRect().top).toBeLessThan(innerHeight);
  });

  it("keeps the opener on screen on a page whose body hides sideways overflow, which body's overflow-y then reads as auto", async () => {
    await page.viewport(390, 844);
    document.body.style.overflowX = "hidden";
    try {
      expect(getComputedStyle(document.body).overflowY).toBe("auto");
      const into = vi.spyOn(Element.prototype, "scrollIntoView");
      const { host } = await render(<Opened badgeTop={880} spotlight="badge" />);
      await drawn(2);
      const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
      const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
      const buttonAt = button.getBoundingClientRect().top + scrollY;
      await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, badge)).toBe(true);
      await expect.poll(() => Math.abs(scrollY - buttonAt) <= 1).toBe(true);
      expect(into).not.toHaveBeenCalled();
    } finally {
      document.body.style.overflowX = "";
    }
  });

  it("does not scroll at all when the spotlit item already shows beside a focused opener", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host } = await render(<Opened badgeTop={780} spotlight="badge" />);
    await drawn(2);
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, badge)).toBe(true);
    await frames();
    expect(scrollY).toBe(0);
    expect(into).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(host.querySelector('[data-ouro="button"]'));
  });

  it("still centres the spotlit item when the opener stays on screen after it", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host } = await render(<Opened buttonTop={500} badgeTop={900} spotlight="badge" />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "smooth" }]);
    expect(into.mock.contexts[0]).toBe(badge);
    await expect.poll(() => Math.abs(badge.getBoundingClientRect().top + badge.getBoundingClientRect().height / 2 - scrollportMiddle()) < 2).toBe(true);
    expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
  });

  it("centres the spotlit item as before when the focused opener is already off screen", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host, rerender } = await render(<Opened badgeTop={2400} />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    scrollTo({ top: 1200, behavior: "instant" });
    expect(document.activeElement).toBe(button);
    expect(button.getBoundingClientRect().bottom).toBeLessThan(0);
    await rerender(<Opened badgeTop={2400} spotlight="badge" />);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "smooth" }]);
    expect(into.mock.contexts[0]).toBe(badge);
  });

  it("counts an item that starts where a tab bar's scroll-padding begins as off screen, and keeps the opener on screen as it scrolls", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host, rerender } = await render(<Opened badgeTop={700} />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    const buttonAt = button.getBoundingClientRect().top + scrollY;
    // The bar covers the screen from the badge's top edge down, so the badge does not show, though it is inside the viewport.
    document.documentElement.style.scrollPaddingBottom = `${innerHeight - badge.getBoundingClientRect().top}px`;
    try {
      await rerender(<Opened badgeTop={700} spotlight="badge" />);
      await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, badge)).toBe(true);
      await expect.poll(() => Math.abs(scrollY - buttonAt) <= 1).toBe(true);
      expect(into).not.toHaveBeenCalled();
    } finally {
      document.documentElement.style.scrollPaddingBottom = "";
    }
  });

  it("counts an opener that ends where a header's scroll-padding ends as off screen, and centres the spotlit item", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host, rerender } = await render(<Opened badgeTop={880} />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    const badge = host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    expect(document.activeElement).toBe(button);
    // The header covers the screen down to the opener's bottom edge, so the opener is no longer on screen to keep there.
    document.documentElement.style.scrollPaddingTop = `${button.getBoundingClientRect().bottom}px`;
    try {
      await rerender(<Opened badgeTop={880} spotlight="badge" />);
      await expect.poll(() => into.mock.calls.length).toBe(1);
      expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "smooth" }]);
      expect(into.mock.contexts[0]).toBe(badge);
    } finally {
      document.documentElement.style.scrollPaddingTop = "";
    }
  });

  /** The badge's and the button's heights, from a first render of a phone's page with nothing spotlit. */
  const heights = async (buttonTop: number) => {
    await page.viewport(390, 844);
    const view = await render(<Opened buttonTop={buttonTop} badgeTop={3000} />);
    await drawn(2);
    const badge = view.host.querySelector<HTMLElement>('[data-ouro="badge"]')!;
    const button = view.host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    return { ...view, badge, button, badgeHeight: badge.getBoundingClientRect().height, buttonHeight: button.getBoundingClientRect().height };
  };

  it("centres the spotlit item when centring leaves the opener's top exactly at the screen's top, and stops short when the item's middle is lower", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { badge, badgeHeight, rerender } = await heights(500);
    // The badge's middle lands on the screen's middle (422px) when the page scrolls by the button's top, so the button stays.
    await rerender(<Opened buttonTop={500} badgeTop={922 - badgeHeight / 2} spotlight="badge" />);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.contexts[0]).toBe(badge);
    await expect.poll(() => Math.abs(badge.getBoundingClientRect().top + badgeHeight / 2 - scrollportMiddle()) < 2).toBe(true);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    scrollTo({ top: 0, behavior: "instant" });
    into.mockClear();
    // Half the badge lower, centring would carry the button off the top, so the page stops with the button at the top.
    const lower = await heights(500);
    const buttonAt = lower.button.getBoundingClientRect().top + scrollY;
    await lower.rerender(<Opened buttonTop={500} badgeTop={922} spotlight="badge" />);
    await expect.poll(() => Math.abs(scrollY - buttonAt) <= 1).toBe(true);
    expect(into).not.toHaveBeenCalled();
  });

  it("centres a spotlit item above when centring leaves the opener's bottom exactly at the screen's bottom", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { badge, button, badgeHeight, buttonHeight, rerender } = await heights(1500);
    scrollTo({ top: 1200, behavior: "instant" });
    expect(document.activeElement).toBe(button);
    // Scrolling up to centre the badge moves the button down until its bottom is the screen's bottom edge, and no further.
    await rerender(<Opened buttonTop={1500} badgeTop={1500 + buttonHeight - 422 - badgeHeight / 2} spotlight="badge" />);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]).toEqual([{ block: "center", inline: "nearest", behavior: "smooth" }]);
    expect(into.mock.contexts[0]).toBe(badge);
  });

  it("stops a scroll down with the opener at the bottom of a header's scroll-padding", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { button, rerender } = await heights(120);
    const buttonAt = button.getBoundingClientRect().top + scrollY;
    document.documentElement.style.scrollPaddingTop = "50px";
    try {
      await rerender(<Opened badgeTop={880} spotlight="badge" />);
      await expect.poll(() => Math.abs(scrollY - (buttonAt - 50)) <= 1).toBe(true);
      expect(into).not.toHaveBeenCalled();
    } finally {
      document.documentElement.style.scrollPaddingTop = "";
    }
  });

  it("centres the spotlit item when the page's root element is what has focus", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { badge, rerender } = await heights(120);
    document.documentElement.tabIndex = -1;
    try {
      document.documentElement.focus();
      expect(document.activeElement).toBe(document.documentElement);
      await rerender(<Opened badgeTop={880} spotlight="badge" />);
      await expect.poll(() => into.mock.calls.length).toBe(1);
      expect(into.mock.contexts[0]).toBe(badge);
    } finally {
      document.documentElement.removeAttribute("tabindex");
    }
  });

  it("scrolls back up only as far as keeps an opener on screen, when the spotlit item is above it", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host, rerender } = await render(<Opened buttonTop={1980} badgeTop={200} />);
    await drawn(2);
    const button = host.querySelector<HTMLElement>('[data-ouro="button"]')!;
    // Scrolled so the button sits near the bottom of the screen, with the badge well above it.
    scrollTo({ top: 1200, behavior: "instant" });
    await expect.poll(() => scrollY).toBe(1200);
    const bottom = button.getBoundingClientRect().bottom;
    const expected = scrollY - (innerHeight - bottom);
    await rerender(<Opened buttonTop={1980} badgeTop={200} spotlight="badge" />);
    await expect.poll(() => Math.abs(scrollY - expected) <= 1).toBe(true);
    await frames();
    expect(Math.abs(scrollY - expected)).toBeLessThanOrEqual(1);
    expect(into).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight + 1);
  });

  it("leaves a spotlit item inside its own scroll container to scrollIntoView's nearest, with an opener focused", async () => {
    await page.viewport(390, 844);
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { host } = await render(
      <div style={{ position: "relative", height: 3400 }}>
        <div style={{ position: "absolute", top: 120, left: 16, display: "flex" }}>
          <Button autoFocus>Show me the parts</Button>
        </div>
        <div style={{ position: "absolute", top: 200, left: 0, width: 300, height: 300, overflowY: "auto" }}>
          <div style={{ height: 900 }} />
          <Badge>Inside</Badge>
        </div>
        <Inspector open onOpenChange={() => {}} docsHref={docsHref} spotlight="badge" />
      </div>,
    );
    await drawn(2);
    await expect.poll(() => into.mock.calls.length).toBe(1);
    expect(into.mock.calls[0]).toEqual([{ block: "nearest", inline: "nearest", behavior: "smooth" }]);
    expect(into.mock.contexts[0]).toBe(host.querySelector('[data-ouro="badge"]'));
  });

  it("says when the page has no spotlit item, and points one out when it appears", async () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const { rerender, host } = await render(<Far spotlight="checkbox" />);
    await drawn(3);
    await expect.element(status()).toHaveTextContent("No checkbox on this page");
    expect(spotlit()).toEqual([]);
    expect(into).not.toHaveBeenCalled();
    await rerender(<Far spotlight="checkbox" extra={<Checkbox label="Late" />} />);
    await drawn(4);
    await expect.element(status()).toHaveTextContent("Showing checkbox");
    const late = host.querySelector('[data-ouro="checkbox"]')!;
    await expect.poll(() => spotlit().length === 1 && onTarget(spotlit()[0]!, late)).toBe(true);
    expect(into.mock.contexts).toEqual([late]);
    // Another item to point out: X-ray goes to it.
    await rerender(<Far spotlight="button" extra={<Checkbox label="Late" />} />);
    await expect.element(status()).toHaveTextContent("Showing button");
    await expect.poll(() => into.mock.contexts.length).toBe(2);
    expect(into.mock.contexts[1]).toBe(host.querySelector('[data-ouro="button"]'));
  });

  it("says nothing on its bar until it has looked, and nothing without a spotlight", async () => {
    // Before X-ray's first measure (a frame later) the status is empty, so no "none" is announced
    // for a page it has yet to read. A mutation observer's callback runs before that frame.
    let first: string | undefined;
    const watch = new MutationObserver(() => {
      first ??= document.querySelector('[data-ouro="inspector"] [role="status"]')?.textContent ?? undefined;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await render(<Far spotlight="checkbox" />);
    watch.disconnect();
    expect(first).toBe("");
    await drawn(3);
    await expect.element(status()).toHaveTextContent("No checkbox on this page");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await render(<Page />);
    await drawn(3);
    expect(document.querySelector('[data-ouro="inspector"] [role="status"]')).toBeNull();
    expect(spotlit()).toEqual([]);
  });

  it("renders nothing while closed, and nothing on the server", async () => {
    await render(<Page open={false} />);
    expect(layer()).toBeNull();
    expect(renderToString(<Inspector open onOpenChange={() => {}} docsHref={docsHref} />)).toBe("");
  });

  it("reads no component layout or corner styles and starts no observers while closed", async () => {
    const read = vi.spyOn(window, "getComputedStyle");
    const box = vi.spyOn(Element.prototype, "getBoundingClientRect");
    const resize = vi.spyOn(ResizeObserver.prototype, "observe");
    const mutations = vi.spyOn(MutationObserver.prototype, "observe");
    await render(<Inspector open={false} onOpenChange={() => {}} />);
    await frame();
    expect(box).not.toHaveBeenCalled();
    expect(read.mock.calls.filter(([element]) => element !== document.documentElement)).toEqual([]);
    expect(resize).not.toHaveBeenCalled();
    expect(mutations).not.toHaveBeenCalled();
  });

  it("names a guessed prop, and has no messages for valid props", async () => {
    await render(<Page inspector={{ label: "Components" }} />);
    await act(async () => {});
    expect(warn).not.toHaveBeenCalled();
    const guessed = { isOpen: true, onClose: () => {}, label: "" } as unknown as Partial<InspectorProps>;
    await render(<Inspector open={false} onOpenChange={() => {}} docsHref={docsHref} {...guessed} />);
    await expect.poll(() => warn.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([
      '[ouro-ui] Inspector: label is empty; it names the bar and its list. Fix: <Inspector label="X-ray">.',
      "[ouro-ui] Inspector: isOpen is not a prop. Fix: <Inspector open={xray} onOpenChange={setXray}>.",
      "[ouro-ui] Inspector: onClose is not a prop; onOpenChange gets false when X-ray closes. Fix: <Inspector open={xray} onOpenChange={setXray}>.",
    ]);
  });
});
