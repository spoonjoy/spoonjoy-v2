import { useState, type ComponentProps, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { SegmentedControl } from "~/components/ouro/segmented-control/segmented-control";
import { Tabs, type TabsProps } from "~/components/ouro/tabs/tabs";
import { TabsIndicator, TabsList, TabsPanel, TabsRoot, TabsTab, type TabsRootProps } from "~/components/ouro/tabs/tabs-parts";
import { OuroProvider, type OuroLinkComponent } from "~/lib/ouro/ouro-provider";
import { act } from "~/lib/ouro/testing/act";
import { holdFrames } from "~/lib/ouro/testing/frames";
import { pressTab } from "~/lib/ouro/testing/tab";
import { computedValue } from "~/lib/ouro/testing/computed";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.maxWidth = "560px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get root() {
      return host.querySelector<HTMLElement>('[data-ouro="tabs"]')!;
    },
    get tabs() {
      return [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    },
    get indicator() {
      return host.querySelector<HTMLElement>("[data-ouro-tabs-indicator]");
    },
  };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await commands.emulateMedia({ reducedMotion: "no-preference" });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await page.viewport(414, 896);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const items = [
  { value: "ingredients", label: "Ingredients", content: <p>Two cups of flour</p> },
  { value: "method", label: "Method", content: <p>Knead for ten minutes</p> },
  { value: "notes", label: "Notes", content: <p>Rest overnight</p> },
];

/** Waits until the element's spring has finished. */
async function settled(element: Element) {
  await expect.poll(() => element.hasAttribute("data-ouro-settling")).toBe(false);
}

/** Records whether the line slides from here on, so a slide that ends before the next look still counts. */
function watchSlide(indicator: Element) {
  let slid = false;
  const observer = new MutationObserver(() => {
    slid ||= indicator.hasAttribute("data-ouro-settling");
  });
  observer.observe(indicator, { attributeFilter: ["data-ouro-settling", "style"] });
  onTestFinished(() => observer.disconnect());
  return () => slid;
}

describe("Tabs", () => {
  it.each(["horizontal", "vertical"] as const)("keeps the selection line clear of a focused tab in %s", async (orientation) => {
    await page.viewport(1280, 800);
    const r = await render(<Tabs label="Recipe" items={items} orientation={orientation} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    await settled(r.indicator!);
    await userEvent.keyboard("{ArrowDown}");
    for (const spacing of [2, 4, 6]) {
      r.host.style.setProperty("--spacing", `${spacing}px`);
      const tab = r.tabs[0]!;
      await act(async () => tab.focus({ focusVisible: true } as FocusOptions));
      const style = getComputedStyle(tab);
      const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      const box = tab.getBoundingClientRect();
      const line = r.indicator!.getBoundingClientRect();
      const gap = orientation === "horizontal" ? line.top - box.bottom - ring : line.left - box.right - ring;
      expect(gap).toBeGreaterThanOrEqual(spacing / 2 - 0.1);
      const face = tab.querySelector('[data-slot="tabs-face"]')!.getBoundingClientRect();
      const inset = -parseFloat(style.outlineOffset);
      expect(face.top - box.top - inset).toBeGreaterThanOrEqual(spacing / 2 - 0.1);
      expect(box.bottom - face.bottom - inset).toBeGreaterThanOrEqual(spacing / 2 - 0.1);
      expect(face.left - box.left - inset).toBeGreaterThanOrEqual(spacing / 2 - 0.1);
      expect(box.right - face.right - inset).toBeGreaterThanOrEqual(spacing / 2 - 0.1);
    }
  });

  it("keeps a 2px underline and room for the focus outline at a compact --spacing", async () => {
    await page.viewport(1280, 800);
    const { host, tabs } = await render(<Tabs label="Recipe" items={items} />);
    const underline = () => {
      const style = getComputedStyle(host.querySelector<HTMLElement>("[data-ouro-tabs-indicator]")!);
      return [style.width, style.height].map((px) => parseFloat(px));
    };
    await expect.poll(() => host.querySelector("[data-ouro-tabs-indicator]")).not.toBeNull();
    const tabHeight = () => parseFloat(getComputedStyle(tabs[0]!).height);
    expect(underline()).toEqual([expect.closeTo(1), expect.closeTo(2)]);
    expect(tabHeight()).toBeCloseTo(36);
    host.style.setProperty("--spacing", "0.05rem");
    expect(underline()).toEqual([expect.closeTo(1), expect.closeTo(2)]);
    expect(tabHeight()).toBeGreaterThanOrEqual(28);
  });

  it("draws each tab's edge under forced colours, where its fill and the underline drop away", async () => {
    try {
      const { tabs } = await render(<Tabs label="Recipe" items={items} />);
      const edge = (tab: HTMLElement) => ["top", "right", "bottom", "left"].every((side) => parseFloat(getComputedStyle(tab).getPropertyValue(`border-${side}-width`)) > 0 && getComputedStyle(tab).getPropertyValue(`border-${side}-style`) === "solid");
      expect(tabs.some(edge)).toBe(false);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      expect(tabs.every(edge)).toBe(true);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("shows which tab is selected under forced colours: Highlight behind it and HighlightText on it", async () => {
    try {
      const { tabs } = await render(<Tabs label="Recipe" items={items} />);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const look = (tab: HTMLElement) => `${getComputedStyle(tab).backgroundColor} ${getComputedStyle(tab).color}`;
      const [selected, ...others] = tabs;
      expect(selected!.getAttribute("aria-selected")).toBe("true");
      // The system colours a contrast theme gives a selection, set on a probe for comparison.
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const highlight = look(probe);
      probe.remove();
      // The tab's colours change with a transition, so read them once it has run.
      await expect.poll(() => look(selected!)).toBe(highlight);
      for (const tab of others) expect(look(tab)).not.toBe(look(selected!));
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("keeps HighlightText on the selected tab under forced colours while the pointer rests on it", async () => {
    try {
      const { tabs } = await render(<Tabs label="Recipe" items={items} />);
      const [selected] = tabs;
      const look = (tab: HTMLElement) => `${getComputedStyle(tab).backgroundColor} ${getComputedStyle(tab).color}`;
      // The pointer rests on the selected tab, as one a test or a person leaves there does.
      await userEvent.hover(selected!);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const highlight = look(probe);
      probe.remove();
      expect(selected!.matches(":hover")).toBe(true);
      await settled(selected!);
      expect(look(selected!)).toBe(highlight);
    } finally {
      await userEvent.hover(document.documentElement, { position: { x: -8, y: -8 }, force: true });
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("renders a labelled tab list with the first tab selected and its panel shown", async () => {
    const { root, tabs } = await render(<Tabs label="Recipe" items={items} />);
    expect(root.getAttribute("data-ouro")).toBe("tabs");
    await expect.element(page.getByRole("tablist", { name: "Recipe" })).toBeVisible();
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Ingredients", "Method", "Notes"]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    await expect.element(page.getByRole("tabpanel", { name: "Ingredients" })).toHaveTextContent("Two cups of flour");
    expect(page.getByText("Knead for ten minutes").query()).toBeNull();
  });

  it("selects a tab on click and calls onValueChange with its value", async () => {
    const onValueChange = vi.fn();
    await render(<Tabs label="Recipe" items={items} onValueChange={onValueChange} />);
    await userEvent.click(page.getByRole("tab", { name: "Method" }));
    expect(onValueChange).toHaveBeenCalledWith("method");
    await expect.element(page.getByRole("tabpanel", { name: "Method" })).toHaveTextContent("Knead for ten minutes");
  });

  it("starts on defaultValue", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items} defaultValue="notes" />);
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
  });

  it("follows a controlled value", async () => {
    function Controlled() {
      const [value, setValue] = useState("method");
      return (
        <>
          <Tabs label="Recipe" items={items} value={value} onValueChange={setValue} />
          <output>{value}</output>
        </>
      );
    }
    const { host, tabs } = await render(<Controlled />);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    await userEvent.click(page.getByRole("tab", { name: "Notes" }));
    expect(host.querySelector("output")!.textContent).toBe("notes");
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
  });

  it("starts on the first enabled tab when the first is disabled", async () => {
    const { tabs } = await render(
      <Tabs label="Recipe" items={[{ ...items[0]!, disabled: true }, items[1]!, items[2]!]} />,
    );
    expect(tabs[0]!.hasAttribute("disabled") || tabs[0]!.getAttribute("aria-disabled") === "true").toBe(true);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("activates a tab when the arrow keys focus it (automatic activation)", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items} />);
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("doesn't scroll the row on mount, and scrolls an overflowing row to the tab an arrow key focuses", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ value: `tab-${i}`, label: `Tab number ${i}`, content: <p>{i}</p> }));
    const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo");
    const { tabs, host } = await render(<Tabs label="Many" items={many} />);
    host.style.maxWidth = "200px";
    expect(scrollTo).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => scrollTo.mock.calls.length).toBeGreaterThan(0);
  });

  describe("the frame after the tabs mount", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ value: `tab-${i}`, label: `Tab number ${i}`, content: <p>{i}</p> }));
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const inView = (host: HTMLElement) => {
      const row = host.querySelector<HTMLElement>('[role="tablist"]')!.getBoundingClientRect();
      const tab = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!.getBoundingClientRect();
      return tab.left >= row.left - 1 && tab.right <= row.right + 1;
    };

    it("brings a selected tab past the row's end into view, no further", async () => {
      const { host } = await render(<Tabs label="Many" items={many} defaultValue="tab-6" />);
      const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
      expect(list.scrollWidth).toBeGreaterThan(list.clientWidth);
      await expect.poll(() => list.scrollLeft).toBeGreaterThan(0);
      expect(inView(host)).toBe(true);
    });

    it("brings a selected tab before the row's start into view in a right-to-left page", async () => {
      document.documentElement.dir = "rtl";
      try {
        const { host } = await render(<Tabs label="Many" items={many} defaultValue="tab-11" />);
        const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
        await expect.poll(() => list.scrollLeft).toBeLessThan(0);
        expect(inView(host)).toBe(true);
      } finally {
        document.documentElement.dir = "";
      }
    });

    it("leaves the row where it is when the selected tab is already in view", async () => {
      const { host } = await render(<Tabs label="Many" items={many} defaultValue="tab-0" />);
      await frames();
      expect(host.querySelector<HTMLElement>('[role="tablist"]')!.scrollLeft).toBe(0);
    });

    it("places the row once, and leaves it where the user put it when the row is later resized", async () => {
      const { host } = await render(<Tabs label="Many" items={many} defaultValue="tab-6" />);
      host.style.maxWidth = "";
      host.style.width = "320px";
      const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
      await expect.poll(() => list.scrollLeft).toBeGreaterThan(0);
      list.scrollLeft = 0;
      host.style.width = "321px";
      await frames();
      await frames();
      expect(list.scrollLeft).toBe(0);
    });

    it("leaves alone a selected tab that is gone by then", async () => {
      const errors: unknown[] = [];
      const onError = (event: ErrorEvent) => errors.push(event.error);
      addEventListener("error", onError);
      try {
        const { tabs, rerender } = await render(<Tabs label="Many" items={many} defaultValue="tab-11" />);
        await rerender(<Tabs label="Many" items={many.slice(0, 11)} defaultValue="tab-11" />);
        expect(tabs[11]!.isConnected).toBe(false);
        await frames();
        expect(errors).toEqual([]);
      } finally {
        removeEventListener("error", onError);
      }
    });
  });

  it("moves to the next tab with ArrowLeft in a right-to-left page, where it sits on the left", async () => {
    document.documentElement.dir = "rtl";
    try {
      const { tabs } = await render(<Tabs label="Recipe" items={items} />);
      await expect.poll(() => tabs[1]!.getBoundingClientRect().left < tabs[0]!.getBoundingClientRect().left).toBe(true);
      tabs[0]!.focus();
      await userEvent.keyboard("{ArrowLeft}");
      expect(document.activeElement).toBe(tabs[1]);
      await userEvent.keyboard("{ArrowRight}");
      expect(document.activeElement).toBe(tabs[0]);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("moves focus without activating with activation=\"manual\", and Enter activates", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items} activation="manual" />);
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{Enter}");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("lays out vertically with orientation=\"vertical\" and moves with the up and down keys", async () => {
    await page.viewport(1024, 768);
    const { root, tabs } = await render(<Tabs label="Recipe" items={items} orientation="vertical" />);
    const list = root.querySelector('[role="tablist"]')!;
    expect(list.getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs[1]!.getBoundingClientRect().top).toBeGreaterThan(tabs[0]!.getBoundingClientRect().top);
    expect(tabs[1]!.getBoundingClientRect().left).toBe(tabs[0]!.getBoundingClientRect().left);
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("puts vertical tabs in a row above the panel on a narrow screen", async () => {
    await page.viewport(1024, 768);
    const { root, tabs } = await render(<Tabs label="Recipe" items={items} orientation="vertical" />);
    const list = root.querySelector('[role="tablist"]')!;
    expect(list.getAttribute("aria-orientation")).toBe("vertical");
    await page.viewport(390, 844);
    await expect.poll(() => list.getAttribute("data-orientation")).toBe("horizontal");
    expect(list.getAttribute("aria-orientation")).not.toBe("vertical");
    expect(root.getAttribute("data-orientation")).toBe("horizontal");
    expect(tabs[1]!.getBoundingClientRect().top).toBe(tabs[0]!.getBoundingClientRect().top);
    // The arrow keys follow the row.
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("slides the indicator under the selected tab", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    const indicator = r.indicator!;
    await settled(indicator);
    const under = (tab: HTMLElement) => {
      const a = indicator.getBoundingClientRect();
      const b = tab.getBoundingClientRect();
      return [Math.round(a.left - b.left) + 0, Math.round(a.width - b.width) + 0];
    };
    expect(under(r.tabs[0]!)).toEqual([0, 0]);
    const slid = watchSlide(indicator);
    await userEvent.click(r.tabs[2]!);
    await expect.poll(slid).toBe(true);
    await settled(indicator);
    expect(under(r.tabs[2]!)).toEqual([0, 0]);
  });

  /** The line's start and length along the row or column, and the selected tab's. */
  const along = (element: Element, vertical = false) => {
    const box = element.getBoundingClientRect();
    return vertical ? { start: box.top, length: box.height } : { start: box.left, length: box.width };
  };
  const choose = (tab: HTMLElement) => act(async () => tab.click());

  it.each(["horizontal", "vertical"] as const)(
    "slides the indicator with translate and scale on a spring, one frame at a time, from tab to tab (%s)",
    async (orientation) => {
      await page.viewport(1024, 800);
      const vertical = orientation === "vertical";
      const r = await render(<Tabs label="Recipe" items={items} orientation={orientation} />);
      await expect.poll(() => r.indicator?.hidden).toBe(false);
      const indicator = r.indicator!;
      const { start: from, length } = along(indicator, vertical);
      // A longer last tab, so the line's length changes on the way there in either orientation.
      r.tabs[2]!.style[vertical ? "height" : "width"] = `${length + 40}px`;
      const travel = along(r.tabs[2]!, vertical).start - from;
      const across = vertical ? indicator.offsetWidth : indicator.offsetHeight;
      const frames = holdFrames();
      await choose(r.tabs[2]!);
      expect(along(indicator, vertical).start).toBeCloseTo(from, 1);
      expect(along(indicator, vertical).length).toBeCloseTo(length, 1);
      expect(indicator.hasAttribute("data-ouro-settling")).toBe(true);
      let last = from;
      frames.until(() => {
        const { start } = along(indicator, vertical);
        // No step covers much of the way, so the line never jumps, and it never turns back.
        expect(start - last).toBeLessThan(travel * 0.3);
        expect(start - last).toBeGreaterThan(-0.5);
        last = start;
        const box = indicator.getBoundingClientRect();
        expect(vertical ? box.width : box.height).toBeCloseTo(across, 1);
        return !indicator.hasAttribute("data-ouro-settling");
      });
      expect(along(indicator, vertical).start).toBeCloseTo(along(r.tabs[2]!, vertical).start, 0);
      expect(along(indicator, vertical).length).toBeCloseTo(along(r.tabs[2]!, vertical).length, 0);
      // At rest the classes place it, so it follows its tab.
      expect([indicator.style.translate, indicator.style.scale]).toEqual(["", ""]);
    },
  );

  it("slides the indicator all the way to a tab of the same length", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator?.hidden).toBe(false);
    const indicator = r.indicator!;
    const { start: from, length } = along(indicator);
    r.tabs[2]!.style.width = `${length}px`;
    const travel = along(r.tabs[2]!).start - from;
    const frames = holdFrames();
    await choose(r.tabs[2]!);
    let last = from;
    frames.until(() => {
      const { start } = along(indicator);
      // The length has nowhere to go and rests at once, which must not end the slide.
      expect(start - last).toBeLessThan(travel * 0.3);
      last = start;
      return !indicator.hasAttribute("data-ouro-settling");
    });
    expect(last).toBeCloseTo(along(r.tabs[2]!).start, 0);
  });

  it("keeps the indicator moving at its current speed when another tab is chosen mid-slide", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator?.hidden).toBe(false);
    const indicator = r.indicator!;
    const start = () => along(indicator).start;
    const frames = holdFrames();
    await choose(r.tabs[1]!);
    for (let frame = 0; frame < 4; frame++) frames.step(8);
    const before = start();
    frames.step(8);
    const at = start();
    // The press lands late in the frame, which must not cost the line that time.
    const drawn = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(drawn + 7);
    await choose(r.tabs[2]!);
    clock.mockRestore();
    expect(start()).toBeCloseTo(at, 1);
    frames.step(8);
    expect(start() - at).toBeGreaterThan((at - before) * 0.75);
    // It slides on to the newly chosen tab: it doesn't stop at the first one and jump the rest of the way.
    const travel = along(r.tabs[2]!).start - at;
    let last = start();
    frames.until(() => {
      const now = start();
      expect(now - last).toBeLessThan(travel * 0.3);
      last = now;
      return !indicator.hasAttribute("data-ouro-settling");
    });
    expect(start()).toBeCloseTo(along(r.tabs[2]!).start, 0);
  });

  it("puts the indicator on the tab at once when a key moves the selection mid-slide", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator?.hidden).toBe(false);
    const indicator = r.indicator!;
    const frames = holdFrames();
    await choose(r.tabs[2]!);
    frames.step(16);
    frames.step(16);
    r.tabs[2]!.focus();
    await act(async () => {
      for (const key of ["ArrowLeft", "Enter"]) document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    expect(r.tabs[1]!.getAttribute("aria-selected")).toBe("true");
    for (let look = 0; look < 2; look++) {
      expect(indicator.hasAttribute("data-ouro-settling")).toBe(false);
      expect(along(indicator).start).toBeCloseTo(along(r.tabs[1]!).start, 0);
      frames.step(16);
    }
  });

  it("puts the indicator straight on the first tab chosen, then slides it", async () => {
    const r = await render(
      <TabsRoot defaultValue={null}>
        <TabsList aria-label="Parts">
          <TabsTab value="first">First</TabsTab>
          <TabsTab value="second">Second</TabsTab>
          <TabsIndicator />
        </TabsList>
      </TabsRoot>,
    );
    expect(r.indicator).toBeNull();
    const frames = holdFrames();
    await choose(r.tabs[1]!);
    expect(r.indicator!.hasAttribute("data-ouro-settling")).toBe(false);
    expect(along(r.indicator!).start).toBeCloseTo(along(r.tabs[1]!).start, 0);
    await choose(r.tabs[0]!);
    expect(r.indicator!.hasAttribute("data-ouro-settling")).toBe(true);
    frames.until(() => !r.indicator!.hasAttribute("data-ouro-settling"));
  });

  it("puts the indicator straight on its tab when hidden tabs are shown", async () => {
    const tabs = (shown: boolean) => (
      <div style={{ display: shown ? "block" : "none" }}>
        <Tabs label="Recipe" items={items} defaultValue="notes" />
      </div>
    );
    const r = await render(tabs(false));
    await expect.poll(() => r.indicator?.style.getPropertyValue("--active-tab-width")).toBe("0px");
    const slid = watchSlide(r.indicator!);
    await r.rerender(tabs(true));
    await expect.poll(() => along(r.indicator!).length).toBeGreaterThan(0);
    expect(slid()).toBe(false);
    expect(along(r.indicator!).start).toBeCloseTo(along(r.tabs[2]!).start, 0);
  });

  it("resizes the indicator with its tab when only the tab's width changes", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator?.hidden).toBe(false);
    const indicator = r.indicator!;
    const { length } = along(indicator);
    const frames = holdFrames();
    await r.rerender(<Tabs label="Recipe" items={[{ ...items[0]!, label: "Ingredients and equipment" }, ...items.slice(1)]} />);
    await expect.poll(() => indicator.hasAttribute("data-ouro-settling")).toBe(true);
    expect(along(indicator).length).toBeCloseTo(length, 0);
    frames.until(() => !indicator.hasAttribute("data-ouro-settling"));
    expect(along(indicator).length).toBeCloseTo(along(r.tabs[0]!).length, 0);
  });

  it("ends the slide when the tabs go away, and stops sliding once the app reduces motion", async () => {
    const tabs = (motion: "full" | "reduced") => (
      <OuroProvider motion={motion}>
        <Tabs label="Recipe" items={items} />
      </OuroProvider>
    );
    const r = await render(tabs("full"));
    await expect.poll(() => r.indicator?.hidden).toBe(false);
    const indicator = r.indicator!;
    const frames = holdFrames();
    await choose(r.tabs[1]!);
    expect(indicator.hasAttribute("data-ouro-settling")).toBe(true);
    await r.rerender(tabs("reduced"));
    expect(indicator.hasAttribute("data-ouro-settling")).toBe(false);
    await choose(r.tabs[2]!);
    expect(indicator.hasAttribute("data-ouro-settling")).toBe(false);
    // Nothing left from before moves it on a later frame either.
    frames.step(16);
    expect([indicator.style.translate, indicator.style.scale]).toEqual(["", ""]);
    expect(along(indicator).start).toBeCloseTo(along(r.tabs[2]!).start, 0);
    await r.rerender(tabs("full"));
    await choose(r.tabs[1]!);
    expect(indicator.hasAttribute("data-ouro-settling")).toBe(true);
    await r.rerender(null);
    expect(indicator.hasAttribute("data-ouro-settling")).toBe(false);
  });

  it("resizes the indicator between tabs of different width without ever changing its layout box, and keeps its ends square", async () => {
    const wide = [
      { value: "a", label: "Ingredients and equipment", content: <p>One</p> },
      { value: "b", label: "Go", content: <p>Two</p> },
    ];
    const r = await render(<Tabs label="Recipe" items={wide} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    const indicator = r.indicator!;
    await settled(indicator);
    await expect.poll(() => Math.abs(indicator.getBoundingClientRect().width - r.tabs[0]!.getBoundingClientRect().width)).toBeLessThan(0.5);
    const widths = new Set<number>();
    const sizes: number[] = [];
    const frames = holdFrames();
    await choose(r.tabs[1]!);
    frames.until(() => {
      widths.add(indicator.offsetWidth);
      sizes.push(indicator.getBoundingClientRect().width);
      return !indicator.hasAttribute("data-ouro-settling");
    });
    // Only transforms changed: the box stayed 1px wide, and the drawn width moved between the two tabs.
    expect([...widths]).toEqual([1]);
    // Smooth: some frame draws between the old width and the new one, not just the two ends.
    const final = r.tabs[1]!.getBoundingClientRect().width;
    expect(sizes.some((size) => size > final + 5 && size < r.tabs[0]!.getBoundingClientRect().width - 5)).toBe(true);
    expect(Math.abs(indicator.getBoundingClientRect().width - r.tabs[1]!.getBoundingClientRect().width)).toBeLessThan(0.5);
    expect(getComputedStyle(indicator).borderRadius).toBe("0px");
    for (const tab of r.tabs) expect(getComputedStyle(tab).scale).toBe("none");
  });

  it("switches by key without animating the indicator, and by pointer slides it while the panel appears at once", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    const panel = () => r.host.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(r.root.hasAttribute("data-ouro-keyboard")).toBe(false);
    expect(getComputedStyle(panel()).transitionDuration).toBe("0s");
    r.tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("{Enter}");
    expect(r.root.hasAttribute("data-ouro-keyboard")).toBe(true);
    expect(getComputedStyle(r.indicator!).transitionDuration).toBe("0s");
    expect(Math.abs(r.indicator!.getBoundingClientRect().left - r.tabs[1]!.getBoundingClientRect().left)).toBeLessThan(0.5);
    const slid = watchSlide(r.indicator!);
    await userEvent.click(r.tabs[2]!);
    expect(r.root.hasAttribute("data-ouro-keyboard")).toBe(false);
    await expect.poll(slid).toBe(true);
    expect(getComputedStyle(panel()).transitionDuration).toBe("0s");
  });

  it("shows the pressed tab's content fully opaque within two frames of the press, however heavy it is", async () => {
    const heavy = Array.from({ length: 400 }, (_, i) => <p key={i}>Row {i}</p>);
    const r = await render(<Tabs label="Recipe" items={[...items, { value: "heavy", label: "Heavy", content: <div>{heavy}</div> }]} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    await userEvent.click(r.tabs[r.tabs.length - 1]!);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const panel = r.host.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(panel.textContent).toContain("Row 399");
    expect(getComputedStyle(panel).opacity).toBe("1");
  });

  it("lets a pointer anywhere inside the tabs, such as a control in a panel, end the keyboard's quiet spell", async () => {
    const r = await render(
      <Tabs
        label="Recipe"
        items={[
          { value: "a", label: "A", content: <SegmentedControl label="View" items={[{ value: "x", label: "X" }, { value: "y", label: "Y" }]} /> },
          { value: "b", label: "B", content: <p>Two</p> },
        ]}
      />,
    );
    r.tabs[0]!.focus();
    await userEvent.keyboard("{Enter}");
    expect(r.root.hasAttribute("data-ouro-keyboard")).toBe(true);
    const thumb = r.host.querySelector<HTMLElement>("[data-ouro-segment-thumb]")!;
    expect(getComputedStyle(thumb).transitionProperty).toBe("none");
    await userEvent.click(page.getByRole("radio", { name: "Y" }));
    expect(r.root.hasAttribute("data-ouro-keyboard")).toBe(false);
    expect(getComputedStyle(thumb).transitionProperty).toBe("transform, opacity");
  });

  it("still calls the key and pointer handlers a list is given", async () => {
    const onKeyDownCapture = vi.fn();
    const onPointerDownCapture = vi.fn();
    const r = await render(
      <TabsRoot defaultValue="a">
        <TabsList aria-label="Recipe" onKeyDownCapture={onKeyDownCapture} onPointerDownCapture={onPointerDownCapture}>
          <TabsTab value="a">A</TabsTab>
          <TabsTab value="b">B</TabsTab>
        </TabsList>
        <TabsPanel value="a">One</TabsPanel>
        <TabsPanel value="b">Two</TabsPanel>
      </TabsRoot>,
    );
    r.tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onKeyDownCapture).toHaveBeenCalled();
    await userEvent.click(r.tabs[1]!);
    expect(onPointerDownCapture).toHaveBeenCalled();
  });

  it("keeps the indicator on the tab when it re-measures during a press", async () => {
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    const indicator = r.indicator!;
    const tab = r.tabs[0]!;
    await settled(indicator);
    // The press scale sits on the tab or on a wrapper inside it; either way it must reach 0.97.
    const scale = () => Math.min(...[tab, tab.firstElementChild].filter((element) => element !== null).map((element) => Number.parseFloat(getComputedStyle(element).scale) || 1));
    await commands.pointerPress({ selector: '[role="tab"][data-active]', action: "down" });
    try {
      await expect.poll(scale).toBeCloseTo(0.97, 2);
      // Resizing the list makes Base UI measure the tab again, mid-press.
      r.host.querySelector<HTMLElement>('[role="tablist"]')!.style.width = "400px";
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } finally {
      await commands.pointerPress({ action: "up" });
    }
    await expect.poll(scale).toBeCloseTo(1, 3);
    await settled(indicator);
    expect(Math.abs(indicator.getBoundingClientRect().left - tab.getBoundingClientRect().left)).toBeLessThan(0.3);
  });

  it("moves the indicator without a transition under reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const r = await render(<Tabs label="Recipe" items={items} />);
    await expect.poll(() => r.indicator).not.toBeNull();
    expect(getComputedStyle(r.indicator!).transitionDuration).toBe("0s");
    await userEvent.click(r.tabs[2]!);
    expect(r.indicator!.hasAttribute("data-ouro-settling")).toBe(false);
    expect(Math.abs(r.indicator!.getBoundingClientRect().left - r.tabs[2]!.getBoundingClientRect().left)).toBeLessThan(0.5);
  });

  it("marks the selected tab with the foreground color and others muted", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items} />);
    expect(getComputedStyle(tabs[0]!).color).not.toBe(getComputedStyle(tabs[1]!).color);
  });

  it("shows a focus outline on keyboard focus", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items} />);
    await pressTab();
    expect(document.activeElement).toBe(tabs[0]);
    expect(getComputedStyle(tabs[0]!).outlineStyle).toBe("solid");
  });

  it("lets app layout classes win", async () => {
    const { root } = await render(<Tabs label="Recipe" items={items} className="mt-4" />);
    expect(getComputedStyle(root).marginTop).toBe("16px");
  });

  it("forwards a ref to the root", async () => {
    let element: HTMLDivElement | null = null;
    await render(<Tabs label="Recipe" items={items} ref={(node) => void (element = node)} />);
    expect(element).toBeInstanceOf(HTMLDivElement);
  });

  it("keeps ids and selection in server HTML and hydrates without a mismatch", async () => {
    const node = <Tabs label="Recipe" items={items} defaultValue="method" />;
    const html = renderToString(node);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Recipe"');
    expect(html).toContain("Knead for ten minutes");
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    mounted.push(host);
    const tab = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(tab.textContent).toBe("Method");
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    const recoverable = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    await userEvent.click(host.querySelectorAll<HTMLElement>('[role="tab"]')[2]!);
    await expect.poll(() => [...host.querySelectorAll('[role="tabpanel"]')].map((panel) => panel.textContent)).toEqual(["Rest overnight"]);
  });

  it("draws no panel for an item with no content, so Tab never stops on an empty panel and no tab controls a missing one", async () => {
    const { host, rerender } = await render(
      <>
        <Tabs
          label="Settings"
          orientation="vertical"
          items={[
            { value: "profile", label: "Profile", content: undefined },
            { value: "billing", label: "Billing", content: null, disabled: true },
          ]}
        />
        <button type="button">After</button>
      </>,
    );
    const profile = host.querySelector<HTMLElement>('[role="tab"]')!;
    expect(host.querySelector('[role="tabpanel"]')).toBeNull();
    expect(profile.hasAttribute("aria-controls")).toBe(false);
    await pressTab();
    expect(document.activeElement).toBe(profile);
    await pressTab();
    expect(document.activeElement?.textContent).toBe("After");

    // Content that is there gets its panel and the tab that controls it, and content that is false or empty does not.
    for (const [content, panels] of [[<p key="p">Your name</p>, 1], [false, 0], ["", 0]] as const) {
      await rerender(<Tabs label="Settings" items={[{ value: "profile", label: "Profile", content }]} />);
      expect(host.querySelectorAll('[role="tabpanel"]')).toHaveLength(panels);
      expect(host.querySelector('[role="tab"]')!.getAttribute("aria-controls")).toBe(panels ? host.querySelector('[role="tabpanel"]')!.id : null);
    }
    // Only the selected tab names its panel: a tab whose panel isn't drawn yet controls nothing.
    await rerender(<Tabs label="Settings" items={[{ value: "profile", label: "Profile", content: "Your name" }, { value: "billing", label: "Billing", content: "Your plan" }]} />);
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.hasAttribute("aria-controls"))).toEqual([true, false]);
  });
});

/** A router link that never leaves the test page. */
const StayLink: OuroLinkComponent = ({ onClick, ...props }: ComponentProps<OuroLinkComponent>) => (
  <a
    data-router=""
    {...props}
    onClick={(event) => {
      event.preventDefault();
      onClick?.(event);
    }}
  />
);

const pages = [
  { value: "all", label: "All recipes", href: "/recipes" },
  { value: "mine", label: "My recipes", href: "/my-recipes" },
  { value: "saved", label: "Saved", href: "/saved-recipes" },
];

describe("Tabs show the chosen panel", () => {
  const frames = async () => {
    for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
  };
  const tall = (text: string, height = 600) => <p style={{ height, margin: 0 }}>{text}</p>;
  type Options = { sticky?: boolean; panels?: number; orientation?: "vertical"; disabled?: boolean; onValueChange?: TabsRootProps["onValueChange"]; height?: number; padding?: number; after?: number };
  const tabs = ({ sticky, panels = 2, orientation, disabled, onValueChange, height }: Options = {}) => (
    <TabsRoot defaultValue="first" orientation={orientation} onValueChange={onValueChange}>
      <TabsList aria-label="Parts" sticky={sticky}>
        <TabsTab value="first" disabled={disabled}>
          First
        </TabsTab>
        <TabsTab value="second">Second</TabsTab>
        <TabsIndicator />
      </TabsList>
      {panels > 0 ? <TabsPanel value="first">{tall("The first part", height)}</TabsPanel> : null}
      {panels > 1 ? <TabsPanel value="second">{tall("The second part")}</TabsPanel> : null}
    </TabsRoot>
  );
  // A box 300px tall that scrolls, with `above` px over the tabs.
  const inBox = (above: number, options?: Options) => (
    <div data-box="" style={{ height: 300, overflowY: "auto", scrollPaddingTop: options?.padding }}>
      <div style={{ height: above }} />
      {tabs(options)}
      <div style={{ height: options?.after }} />
    </div>
  );
  const parts = (host: HTMLElement) => {
    const box = host.querySelector<HTMLElement>("[data-box]")!;
    const at = (selector: string) => host.querySelector(selector)!.getBoundingClientRect().top - box.getBoundingClientRect().top;
    return { box, at, list: host.querySelector<HTMLElement>('[role="tablist"]')!, panel: () => at('[role="tabpanel"]') };
  };

  it("brings a panel whose start is below the fold up under the tabs, in the nearest box that scrolls, past one its content overflows in view", async () => {
    const { host } = await render(
      <div data-box="" style={{ height: 300, overflowY: "auto" }}>
        <div style={{ height: 100 }}>
          <div style={{ height: 240 }} />
          {tabs()}
        </div>
      </div>,
    );
    const { box, at, list, panel } = parts(host);
    expect(panel() + list.offsetHeight).toBeGreaterThan(300);
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(240);
    expect(at('[data-ouro="tabs"]')).toBe(0);
    await expect.element(page.getByRole("tabpanel")).toHaveTextContent("The second part");
    expect(getComputedStyle(list).position).toBe("relative");
  });

  it("moves nothing when the chosen panel's start shows a row's height under the tabs, to the pixel", async () => {
    const { host, rerender } = await render(inBox(0));
    const { box, at, list, panel } = parts(host);
    await rerender(inBox(300 - list.offsetHeight - (panel() - at('[role="tablist"]'))));
    expect(panel() + list.offsetHeight).toBe(300);
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(0);
  });

  it("keeps a sticky row at the top of the box, filled with its surface, brings back a start scrolled under it, and leaves one just under it", async () => {
    const { host } = await render(<div style={{ ["--ouro-scroller-surface" as string]: "rgb(10, 20, 30)" }}>{inBox(240, { sticky: true })}</div>);
    const { box, at, list, panel } = parts(host);
    expect(getComputedStyle(list).backgroundColor).toBe("rgb(10, 20, 30)");
    const start = panel();
    box.scrollTop = start - list.offsetHeight + 10;
    expect([at('[role="tablist"]'), getComputedStyle(list).position]).toEqual([0, "sticky"]);
    expect(panel()).toBe(list.offsetHeight - 10);
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(240);
    box.scrollTop = start - list.offsetHeight;
    await userEvent.click(page.getByRole("tab", { name: "First" }));
    await frames();
    expect([box.scrollTop, panel()]).toEqual([start - list.offsetHeight, list.offsetHeight]);
  });

  it("uses the nested dark theme's muted surface for the sticky row", async () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    root.classList.remove("dark");
    try {
      const { host } = await render(<div className="dark">{inBox(240, { sticky: true })}</div>);
      const row = parts(host).list;
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--muted)";
      row.append(probe);
      expect(getComputedStyle(row).backgroundColor).toBe(getComputedStyle(probe).backgroundColor);
    } finally {
      root.classList.toggle("dark", wasDark);
    }
  });

  it("keeps a sticky row still while a panel shorter than the box leaves, whether it brings the tabs up or not", async () => {
    const { host } = await render(inBox(240, { sticky: true, height: 150, after: 300 }));
    const { box } = parts(host);
    box.scrollTop = 240;
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(240);
    await userEvent.click(page.getByRole("tab", { name: "First" }));
    await frames();
    box.scrollTop = 0;
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(240);
  });

  it("brings the tabs to the box's scroll-padding-top, under a bar that sticks there", async () => {
    const { host } = await render(inBox(240, { padding: 40 }));
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(parts(host).at('[data-ouro="tabs"]')).toBe(40);
  });

  it("switches tabs with nothing selected first, or in a shadow root", async () => {
    await render(
      <TabsRoot defaultValue={null}>
        <TabsList aria-label="Parts">
          <TabsTab value="first">First</TabsTab>
          <TabsTab value="second">Second</TabsTab>
        </TabsList>
        <TabsPanel value="first" keepMounted>
          The first part
        </TabsPanel>
      </TabsRoot>,
    );
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await expect.element(page.getByRole("tab", { name: "Second" })).toHaveAttribute("aria-selected", "true");
    const outer = document.createElement("div");
    document.body.append(outer);
    mounted.push(outer);
    const inner = document.createElement("div");
    outer.attachShadow({ mode: "open" }).append(inner);
    const shadow = createRoot(inner);
    roots.push(shadow);
    await act(async () =>
      shadow.render(
        <TabsRoot defaultValue="third">
          <TabsList aria-label="Shadow parts">
            <TabsTab value="third">Third</TabsTab>
            <TabsTab value="fourth">Fourth</TabsTab>
          </TabsList>
          <TabsPanel value="third">The third part</TabsPanel>
          <TabsPanel value="fourth">The fourth part</TabsPanel>
        </TabsRoot>,
      ),
    );
    await userEvent.click(page.getByRole("tab", { name: "Fourth" }));
    await expect.element(page.getByRole("tab", { name: "Fourth" })).toHaveAttribute("aria-selected", "true");
  });

  it("measures the selected tab's own panel, where hidden panels stay mounted", async () => {
    const kept = (
      <div data-box="" style={{ height: 300, overflowY: "auto" }}>
        <div style={{ height: 50 }} />
        <TabsRoot defaultValue="second">
          <TabsList aria-label="Parts">
            <TabsTab value="first">First</TabsTab>
            <TabsTab value="second">Second</TabsTab>
          </TabsList>
          <TabsPanel value="first" keepMounted>
            {tall("The first part")}
          </TabsPanel>
          <TabsPanel value="second" keepMounted>
            {tall("The second part")}
          </TabsPanel>
        </TabsRoot>
      </div>
    );
    const { host } = await render(kept);
    await userEvent.click(page.getByRole("tab", { name: "First" }));
    await frames();
    expect(parts(host).box.scrollTop).toBe(0);
  });

  it("moves nothing for a column of tabs beside a panel whose start shows, though the column runs below it", async () => {
    await page.viewport(800, 896);
    const { host } = await render(inBox(50, { orientation: "vertical" }));
    const { box, list, panel } = parts(host);
    expect(list.getBoundingClientRect().bottom - box.getBoundingClientRect().top).toBeGreaterThan(panel());
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(0);
  });

  it("scrolls the page when no box around the tabs scrolls, past one that fits what it holds, with the page's own scrollbar kept", async () => {
    const { host } = await render(
      <div style={{ overflowY: "auto" }}>
        <div style={{ height: innerHeight - 50 }} />
        {tabs()}
        <div style={{ height: innerHeight }} />
      </div>,
    );
    document.documentElement.style.overflowY = "scroll";
    try {
      const root = host.querySelector('[data-ouro="tabs"]')!;
      scrollTo(0, 50);
      await userEvent.click(page.getByRole("tab", { name: "Second" }));
      await frames();
      expect(scrollY).toBeGreaterThan(0);
      expect(root.getBoundingClientRect().top).toBe(0);
    } finally {
      document.documentElement.style.overflowY = "";
      scrollTo(0, 0);
    }
  });

  it("moves nothing when the choice doesn't take, the chosen tab has no panel, or the app scrolled the box itself", async () => {
    const { host, rerender } = await render(inBox(240, { onValueChange: (_value, details) => details.cancel() }));
    const { box } = parts(host);
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect([box.scrollTop, page.getByRole("tab", { name: "Second" }).element().getAttribute("aria-selected")]).toEqual([0, "false"]);
    await rerender(inBox(240, { panels: 1 }));
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(box.scrollTop).toBe(0);
    await rerender(inBox(240, { onValueChange: () => (box.scrollTop = 20) }));
    await userEvent.click(page.getByRole("tab", { name: "First" }));
    await frames();
    expect(box.scrollTop).toBe(20);
  });

  it("moves nothing when Base UI moves the selection itself, off a tab that becomes disabled, and lets anchoring follow again after a swap", async () => {
    const { host, rerender } = await render(inBox(240));
    const { box } = parts(host);
    await rerender(inBox(240, { disabled: true }));
    await frames();
    expect([box.scrollTop, page.getByRole("tab", { name: "Second" }).element().getAttribute("aria-selected")]).toEqual([0, "true"]);
    expect(getComputedStyle(host.querySelector('[role="tabpanel"]')!).overflowAnchor).toBe("auto");
  });

  it("moves nothing when the tabs have no panel", async () => {
    await render(
      <>
        <div style={{ height: innerHeight - 100 }} />
        {tabs({ panels: 0 })}
        <div style={{ height: innerHeight }} />
      </>,
    );
    await userEvent.click(page.getByRole("tab", { name: "Second" }));
    await frames();
    expect(scrollY).toBe(0);
  });
});

const scopes = [
  { value: "all", label: "All", href: "/search" },
  { value: "recipes", label: "Recipes", href: "/search?scope=recipes" },
  { value: "chefs", label: "Chefs", href: "/search?scope=chefs" },
];

describe("Tabs as links", () => {
  const links = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("a")];
  const current = (host: HTMLElement) => links(host).filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent);

  it("renders a named nav of links, marking the current page, with the tabs' look", async () => {
    const { host, root } = await render(<Tabs label="Recipes" items={pages} currentPath="/my-recipes" />);
    expect(root.getAttribute("data-ouro")).toBe("tabs");
    const nav = page.getByRole("navigation", { name: "Recipes" });
    await expect.element(nav).toBeInTheDocument();
    expect(host.querySelector('[role="tablist"], [role="tab"], [role="tabpanel"]')).toBeNull();
    expect(nav.getByRole("listitem").elements()).toHaveLength(3);
    expect(links(host).map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["All recipes", "/recipes"],
      ["My recipes", "/my-recipes"],
      ["Saved", "/saved-recipes"],
    ]);
    expect(current(host)).toEqual(["My recipes"]);
    const [all, mine] = links(host);
    // The current link takes the foreground and the line; the others are muted, with no line.
    expect(getComputedStyle(mine!).color).not.toBe(getComputedStyle(all!).color);
    expect(getComputedStyle(mine!).textDecorationLine).toBe("none");
    expect(mine!.getAttribute("data-active")).toBe("");
    expect(all!.hasAttribute("data-active")).toBe(false);
    expect(all!.getAttribute("data-ouro-control")).toBe("tabs");
    expect(all!.getAttribute("data-ouro-part")).toBe("link");
    const line = host.querySelectorAll<HTMLElement>("[data-ouro-tabs-indicator]");
    expect(line).toHaveLength(1);
    expect(mine!.contains(line[0]!)).toBe(true);
    expect(line[0]!.getAttribute("aria-hidden")).toBe("true");
    const [box, under] = [mine!.getBoundingClientRect(), line[0]!.getBoundingClientRect()];
    expect(under.height).toBe(2);
    expect([under.left, under.width, under.bottom]).toEqual([box.left, box.width, box.bottom]);
    // The tab row's look: the same height and type as a tab with a panel.
    const { tabs } = await render(<Tabs label="Recipe" items={items} />);
    expect(getComputedStyle(all!).height).toBe(getComputedStyle(tabs[0]!).height);
    expect(getComputedStyle(all!).fontSize).toBe(getComputedStyle(tabs[0]!).fontSize);
  });

  it("clips a current link's indicator to the same rounded surface in both orientations", async () => {
    await page.viewport(1024, 768);
    const { host, rerender } = await render(<Tabs label="Search scope" items={scopes} currentPath="/search?scope=recipes" />);
    for (const orientation of ["horizontal", "vertical"] as const) {
      await rerender(<Tabs label="Search scope" items={scopes} currentPath="/search?scope=recipes" orientation={orientation} />);
      const link = host.querySelector<HTMLElement>('[aria-current="page"]')!;
      const line = link.querySelector<HTMLElement>("[data-ouro-tabs-indicator]")!;
      const clip = line.parentElement!;
      expect(clip).not.toBe(link);
      expect(clip.getAttribute("data-slot")).toBe("tabs-indicator-clip");
      expect(getComputedStyle(clip).overflow).toBe("hidden");
      expect(getComputedStyle(clip).borderTopLeftRadius).toBe(getComputedStyle(link).borderTopLeftRadius);
      const box = link.getBoundingClientRect();
      const bounds = clip.getBoundingClientRect();
      expect([bounds.left, bounds.top, bounds.width, bounds.height]).toEqual([box.left, box.top, box.width, box.height]);
    }
  });

  it("renders each link through the app's router link", async () => {
    const { host } = await render(
      <OuroProvider linkComponent={StayLink}>
        <Tabs label="Recipes" items={pages} currentPath="/recipes" />
      </OuroProvider>,
    );
    expect(links(host).every((link) => link.hasAttribute("data-router"))).toBe(true);
    await userEvent.click(links(host)[1]!);
    expect(location.pathname).not.toBe("/my-recipes");
  });

  it("moves between the links with Tab, and leaves the arrow keys to the page", async () => {
    const { host } = await render(<Tabs label="Recipes" items={pages} currentPath="/recipes" />);
    const [all, mine, saved] = links(host);
    expect(links(host).every((link) => !link.hasAttribute("tabindex"))).toBe(true);
    await pressTab();
    expect(document.activeElement).toBe(all);
    expect(getComputedStyle(all!).outlineStyle).toBe("solid");
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(all);
    await pressTab();
    expect(document.activeElement).toBe(mine);
    await pressTab();
    expect(document.activeElement).toBe(saved);
  });

  it("marks the tab for the current path, by its query when the tabs share a path", async () => {
    const { host, rerender } = await render(<Tabs label="Search scope" items={scopes} currentPath="/search?q=soup&scope=chefs" />);
    expect(current(host)).toEqual(["Chefs"]);
    await rerender(<Tabs label="Search scope" items={scopes} currentPath="/search?q=soup" />);
    expect(current(host)).toEqual(["All"]);
    await rerender(<Tabs label="Recipes" items={pages} currentPath="/my-recipes/12" />);
    expect(current(host)).toEqual(["My recipes"]);
    await rerender(<Tabs label="Recipes" items={pages} currentPath="/cookbooks" />);
    expect(current(host)).toEqual([]);
    expect(host.querySelector("[data-ouro-tabs-indicator]")).toBeNull();
    await rerender(<Tabs label="Recipes" items={pages} />);
    expect(current(host)).toEqual([]);
  });

  it("marks the tab named by value, which wins over currentPath", async () => {
    const { host, rerender } = await render(<Tabs label="Search scope" items={scopes} value="recipes" />);
    expect(current(host)).toEqual(["Recipes"]);
    await rerender(<Tabs label="Search scope" items={scopes} value="recipes" currentPath="/search?scope=chefs" />);
    expect(current(host)).toEqual(["Recipes"]);
  });

  it("stacks the links in a column with orientation=\"vertical\", with the line on the end edge, and in a row on a narrow screen", async () => {
    await page.viewport(1024, 768);
    const { host, root } = await render(<Tabs label="Search scope" items={scopes} currentPath="/search?scope=recipes" orientation="vertical" />);
    const list = root.querySelector<HTMLElement>("ul")!;
    expect(list.getAttribute("data-orientation")).toBe("vertical");
    expect(getComputedStyle(list).flexDirection).toBe("column");
    const [all, recipes, chefs] = links(host);
    expect(recipes!.getBoundingClientRect().top).toBeGreaterThan(all!.getBoundingClientRect().top);
    expect(recipes!.getBoundingClientRect().left).toBe(all!.getBoundingClientRect().left);
    // Every link is as wide as the column, so the line sits on the column's hairline.
    expect(all!.getBoundingClientRect().width).toBe(list.getBoundingClientRect().width);
    const line = recipes!.querySelector<HTMLElement>("[data-ouro-tabs-indicator]")!.getBoundingClientRect();
    expect([line.width, line.right, line.height]).toEqual([2, list.getBoundingClientRect().right, recipes!.getBoundingClientRect().height]);
    expect(getComputedStyle(chefs!).justifyContent).toBe(computedValue("justify-content", "flex-start"));
    await page.viewport(390, 844);
    await expect.poll(() => list.getAttribute("data-orientation")).toBe("horizontal");
    expect(root.getAttribute("data-orientation")).toBe("horizontal");
    expect(recipes!.getBoundingClientRect().top).toBe(all!.getBoundingClientRect().top);
  });

  it("keeps the hairline and the current line together on the left of a vertical column in a right-to-left page", async () => {
    await page.viewport(1024, 768);
    const { host } = await render(
      <div dir="rtl">
        <Tabs label="Search scope" items={scopes} currentPath="/search?scope=recipes" orientation="vertical" />
        <Tabs label="Recipe" items={items} orientation="vertical" />
      </div>,
    );
    const hairline = (list: Element) => getComputedStyle(list).boxShadow.match(/(-?\d+)px 0px 0px 0px inset/)?.[1];
    const column = host.querySelector<HTMLElement>("ul")!;
    const tablist = host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(hairline(column)).toBe("1");
    expect(hairline(tablist)).toBe("1");
    const line = host.querySelector('[aria-current="page"] [data-ouro-tabs-indicator]')!.getBoundingClientRect();
    expect(line.left).toBe(column.getBoundingClientRect().left);
    host.firstElementChild!.setAttribute("dir", "ltr");
    expect(hairline(column)).toBe("-1");
    expect(hairline(tablist)).toBe("-1");
  });

  it("scrolls a row of links to the current page's link, at either end and in a right-to-left row", async () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ value: `s${index}`, label: `Section ${index + 1}`, href: `/s/${index}` }));
    const inView = (host: HTMLElement) => {
      const list = host.querySelector("ul")!.getBoundingClientRect();
      const link = host.querySelector('[aria-current="page"]')!.getBoundingClientRect();
      return link.left >= list.left - 1 && link.right <= list.right + 1;
    };
    const narrow = (node: ReactNode) => (
      <div style={{ width: 320 }}>
        {node}
      </div>
    );
    const { host, rerender } = await render(narrow(<Tabs label="Sections" items={many} currentPath="/s/9" />));
    const list = host.querySelector<HTMLElement>("ul")!;
    expect(list.scrollWidth).toBeGreaterThan(list.clientWidth);
    await expect.poll(() => list.scrollLeft).toBeGreaterThan(0);
    expect(inView(host)).toBe(true);
    // Back to the first link, which sits before the row's scrolled edge.
    await rerender(narrow(<Tabs label="Sections" items={many} currentPath="/s/0" />));
    await expect.poll(() => list.scrollLeft).toBe(0);
    expect(inView(host)).toBe(true);
    // A link already in view leaves the row where it is.
    await rerender(narrow(<Tabs label="Sections" items={many} currentPath="/s/1" />));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(list.scrollLeft).toBe(0);
    const rtl = await render(<div dir="rtl">{narrow(<Tabs label="Sections" items={many} currentPath="/s/9" />)}</div>);
    await expect.poll(() => rtl.host.querySelector("ul")!.scrollLeft).toBeLessThan(0);
    expect(inView(rtl.host)).toBe(true);
    const none = await render(narrow(<Tabs label="Sections" items={many} currentPath="/elsewhere" />));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(none.host.querySelector("ul")!.scrollLeft).toBe(0);
  });

  it.each(["ltr", "rtl"] as const)("fades a row's end only while more links are cut off there, and keeps the current link clear of it, in %s", async (dir) => {
    const many = Array.from({ length: 10 }, (_, index) => ({ value: `s${index}`, label: `Section ${index + 1}`, href: `/s/${index}` }));
    const row = (width: number, path: string, node?: ReactNode) => (
      <div dir={dir} style={{ width }}>{node ?? <Tabs label="Sections" items={many} currentPath={path} />}</div>
    );
    const { host } = await render(row(320, "/s/4"));
    const list = host.querySelector<HTMLElement>("ul")!;
    await expect.poll(() => Math.abs(list.scrollLeft)).toBeGreaterThan(0);
    const [box, link] = [list.getBoundingClientRect(), host.querySelector('[aria-current="page"]')!.getBoundingClientRect()];
    expect(link.left).toBeGreaterThanOrEqual(box.left + 47);
    expect(link.right).toBeLessThanOrEqual(box.right - 47);
    const fades = (of: HTMLElement) => ["data-before", "data-more"].map((name) => of.hasAttribute(name));
    await expect.poll(() => fades(list)).toEqual([true, true]);
    expect(getComputedStyle(list).maskImage).toContain("linear-gradient");
    list.scrollLeft = 0;
    await expect.poll(() => fades(list)).toEqual([false, true]);
    list.scrollLeft = (dir === "rtl" ? -1 : 1) * list.scrollWidth;
    await expect.poll(() => fades(list)).toEqual([true, false]);
    const fits = await render(row(1600, "/s/0"));
    expect(fades(fits.host.querySelector<HTMLElement>("ul")!)).toEqual([false, false]);
    expect(getComputedStyle(fits.host.querySelector("ul")!).maskImage).toBe("none");
  });

  it("fades a row of tabs with panels too, but not a column or a sticky row", async () => {
    // A column becomes a row on a phone.
    await page.viewport(1280, 800);
    const parts = (sticky: boolean, orientation: "horizontal" | "vertical" = "horizontal") => (
      <TabsRoot defaultValue="a" orientation={orientation}>
        <TabsList aria-label="Parts" sticky={sticky}>
          <TabsTab value="a">Ingredients</TabsTab>
        </TabsList>
        <TabsPanel value="a">Rice</TabsPanel>
      </TabsRoot>
    );
    const padding: string[] = [];
    const pages = [{ value: "all", label: "All", href: "/all" }];
    for (const node of [parts(false), parts(true), parts(false, "vertical"), <Tabs key="links" label="Pages" items={pages} currentPath="/all" orientation="vertical" />]) {
      const { host } = await render(node);
      padding.push(getComputedStyle(host.querySelector('[data-slot="tabs-list"]')!).scrollPaddingLeft);
    }
    expect(padding).toEqual(["48px", "auto", "auto", "auto"]);
  });

  it("brings a sticky row's selected tab right up to the row's edge, since it has no fade to clear", async () => {
    const names = Array.from({ length: 10 }, (_, index) => `s${index}`);
    const { host } = await render(
      <div style={{ width: 320 }}>
        <TabsRoot defaultValue="s5">
          <TabsList aria-label="Parts" sticky>
            {names.map((name, index) => <TabsTab key={name} value={name}>{`Section ${index + 1}`}</TabsTab>)}
          </TabsList>
          <TabsPanel value="s5">Rice</TabsPanel>
        </TabsRoot>
      </div>,
    );
    const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
    await expect.poll(() => list.scrollLeft).toBeGreaterThan(0);
    const tab = host.querySelector('[role="tab"][aria-selected="true"]')!;
    expect(Math.abs(tab.getBoundingClientRect().right - list.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
  });

  it.each(["links", "tabs"] as const)("marks a row's cut end when more %s are added to it", async (kind) => {
    const names = Array.from({ length: 10 }, (_, index) => ({ value: `s${index}`, label: `Section ${index + 1}` }));
    const row = (count: number) => (
      <div style={{ width: 320 }}>
        {kind === "links" ? (
          <Tabs label="Sections" items={names.slice(0, count).map((name) => ({ ...name, href: `/s/${name.value}` }))} currentPath="/s/s0" />
        ) : (
          <Tabs label="Sections" items={names.slice(0, count).map((name) => ({ ...name, content: "Panel" }))} />
        )}
      </div>
    );
    const { host, rerender } = await render(row(1));
    const list = host.querySelector<HTMLElement>('[data-slot="tabs-list"]')!;
    await act(async () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))));
    expect(list.hasAttribute("data-more")).toBe(false);
    await rerender(row(10));
    await expect.poll(() => list.hasAttribute("data-more")).toBe(true);
  });

  it("places a row of links once, and stops watching the row when the links go", async () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ value: `s${index}`, label: `Section ${index + 1}`, href: `/s/${index}` }));
    const { host } = await render(<div style={{ width: 320 }}><Tabs label="Sections" items={many} currentPath="/s/9" /></div>);
    const list = host.querySelector<HTMLElement>("ul")!;
    await expect.poll(() => list.scrollLeft).toBeGreaterThan(0);
    list.scrollLeft = 0;
    (host.firstElementChild as HTMLElement).style.width = "321px";
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(list.scrollLeft).toBe(0);
  });

  it("disconnects its row watcher when the links unmount before the row is laid out", async () => {
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect = disconnect;
      },
    );
    try {
      const { rerender } = await render(<Tabs label="Sections" items={pages} currentPath="/recipes" />);
      expect(disconnect).not.toHaveBeenCalled();
      await rerender(null);
      expect(disconnect).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps each link's edge under forced colours, and fills the current one with Highlight", async () => {
    try {
      const { host } = await render(<Tabs label="Recipes" items={pages} currentPath="/recipes" />);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const [all, ...others] = links(host);
      for (const link of links(host)) expect(getComputedStyle(link).borderTopStyle).toBe("solid");
      const look = (element: HTMLElement) => `${getComputedStyle(element).backgroundColor} ${getComputedStyle(element).color}`;
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const highlight = look(probe);
      probe.remove();
      await expect.poll(() => look(all!)).toBe(highlight);
      for (const link of others) expect(look(link)).not.toBe(highlight);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("lets app layout classes win and forwards a ref to the root", async () => {
    let element: HTMLDivElement | null = null;
    const { root } = await render(<Tabs label="Recipes" items={pages} className="mt-4" ref={(node) => void (element = node)} />);
    expect(getComputedStyle(root).marginTop).toBe("16px");
    expect(element).toBe(root);
  });

  it("puts the links and the current page in server HTML and hydrates without a mismatch", async () => {
    const node = <Tabs label="Recipes" items={pages} currentPath="/saved-recipes" />;
    const html = renderToString(node);
    expect(html).toContain('<nav aria-label="Recipes"');
    expect(html).toMatch(/aria-current="page"[^>]*>.*Saved/);
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    mounted.push(host);
    const recoverable = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(current(host)).toEqual(["Saved"]);
  });

  it.each([
    ["defaultValue", { defaultValue: "mine" }],
    ["onValueChange", { onValueChange: () => {} }],
    ["activation", { activation: "manual" as const }],
  ])("says %s does nothing when the tabs are links", async (name, extra) => {
    const { host } = await render(<Tabs label="Recipes" items={pages} currentPath="/recipes" {...extra} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Tabs: ${name} does nothing when the tabs are links. Fix: <Tabs currentPath={pathname}>.`);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(current(host)).toEqual(["All recipes"]);
  });

  it("says nothing for tabs with panels given only what panels take", async () => {
    await render(<Tabs label="Recipe" items={items} defaultValue="method" activation="manual" onValueChange={() => {}} />);
    expect(warn).not.toHaveBeenCalled();
  });

  it("says currentPath marks a link when the tabs have panels", async () => {
    await render(<Tabs label="Recipe" items={items} currentPath="/recipes" />);
    expect(warn).toHaveBeenCalledWith('[ouro-ui] Tabs: currentPath marks a link, and these tabs have panels. Fix: <Tabs value="…">.');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("says nothing for link tabs given only what links take", async () => {
    await render(<Tabs label="Recipes" items={pages} currentPath="/recipes" value="mine" orientation="vertical" />);
    expect(warn).not.toHaveBeenCalled();
  });

  it("renders panels, and says how to fix it, when only some items have an href", async () => {
    const mixed = [items[0]!, { value: "mine", label: "Mine", href: "/my-recipes" }];
    const props = { label: "Recipes", items: mixed } as unknown as TabsProps;
    const { host } = await render(<Tabs {...props} />);
    expect(host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(host.querySelector("nav")).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Tabs: some items have an href and some do not, so they render as panels. Fix: <Tabs items={[{ value: "…", label: "…", href: "/…" }]}> for links, or { value, label, content } for panels.',
    );
  });
});

describe("Tabs development messages", () => {
  it.each([
    ["onChange", { onChange: () => {} }, "onChange is not a prop", "<Tabs onValueChange={(value) => …}>"],
    ["activateOnFocus", { activateOnFocus: false }, "activateOnFocus is not a prop", '<Tabs activation="manual">'],
    ["tabs", { tabs: [] }, "tabs is not a prop", '<Tabs items={[{ value, label, content }]}>'],
    ["pathname", { pathname: "/recipes" }, "pathname is not a prop", "<Tabs currentPath={pathname}>"],
    ["orientation", { orientation: "row" }, 'orientation="row" is not an orientation; use "horizontal", "vertical"', '<Tabs orientation="horizontal">'],
    ["activation", { activation: "focus" }, 'activation="focus" is not an activation; use "automatic", "manual"', '<Tabs activation="automatic">'],
    ["unknown defaultValue", { defaultValue: "steps" }, 'defaultValue="steps" matches no item', '<Tabs defaultValue="ingredients">'],
    ["unknown value", { value: "steps" }, 'value="steps" matches no item', '<Tabs value="ingredients">'],
  ])("warns for %s with the fix", async (_name, extra, problem, fix) => {
    const props = { label: "Recipe", items, ...extra } as unknown as TabsProps;
    const { root } = await render(<Tabs {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Tabs: ${problem}. Fix: ${fix}.`);
    expect(root.hasAttribute("activateonfocus")).toBe(false);
    expect(root.hasAttribute("tabs")).toBe(false);
    expect(root.hasAttribute("pathname")).toBe(false);
  });

  it("points activateOnFocus={true} to automatic activation", async () => {
    const props = { label: "Recipe", items, activateOnFocus: true } as unknown as TabsProps;
    await render(<Tabs {...props} />);
    expect(warn).toHaveBeenCalledWith('[ouro-ui] Tabs: activateOnFocus is not a prop. Fix: <Tabs activation="automatic">.');
  });

  it("names a placeholder value when there are no items", async () => {
    const { host } = await render(<Tabs label="Recipe" items={[]} defaultValue="steps" />);
    // No items make an empty tab list, not a nav of links.
    expect(host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(warn).toHaveBeenCalledWith('[ouro-ui] Tabs: defaultValue="steps" matches no item. Fix: <Tabs defaultValue="…">.');
  });

  it("selects nothing when every tab is disabled", async () => {
    const { tabs } = await render(<Tabs label="Recipe" items={items.map((item) => ({ ...item, disabled: true }))} />);
    expect(tabs.some((tab) => tab.getAttribute("aria-selected") === "true")).toBe(false);
  });

  it("renders horizontal automatic tabs for an unknown orientation and activation", async () => {
    const props = { label: "Recipe", items, orientation: "row", activation: "focus" } as unknown as TabsProps;
    const { root, tabs } = await render(<Tabs {...props} />);
    expect(root.querySelector('[role="tablist"]')!.getAttribute("data-orientation")).toBe("horizontal");
    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("throws for two items with one value", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderToString(<Tabs label="Recipe" items={[items[0]!, items[0]!]} />)).toThrow(
      '[ouro-ui] Tabs: two items have the value "ingredients". Fix: give each item its own value.',
    );
    error.mockRestore();
  });

  it.each([
    ["bg-muted", 'remove "bg-muted"; Tabs sets its own look'],
    ["text-center", "<div className=\"text-center\"><Tabs /></div>"],
  ])("checks the className %s", async (className, fix) => {
    await render(<Tabs label="Recipe" items={items} className={className} />);
    const kind = className.startsWith("text-center") ? "aligns content" : "sets appearance";
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Tabs: "${className}" ${kind}, and className is for layout only. Fix: ${fix}.`);
  });

  it("renders to a string without warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(<Tabs label="Recipe" items={items} className="bg-red-500" />);
    expect(html).toContain('data-ouro="tabs"');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Tabs parts", () => {
  it("builds tabs from parts", async () => {
    const { tabs } = await render(
      <TabsRoot defaultValue="b">
        <TabsList aria-label="Parts">
          <TabsTab value="a">A</TabsTab>
          <TabsTab value="b">B</TabsTab>
          <TabsIndicator />
        </TabsList>
        <TabsPanel value="a">Panel A</TabsPanel>
        <TabsPanel value="b">Panel B</TabsPanel>
      </TabsRoot>,
    );
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    await expect.element(page.getByRole("tabpanel")).toHaveTextContent("Panel B");
    await userEvent.click(tabs[0]!);
    await expect.element(page.getByRole("tabpanel")).toHaveTextContent("Panel A");
  });

  it("checks the parts' classNames", async () => {
    await render(
      <TabsRoot defaultValue="a" className="bg-muted">
        <TabsList aria-label="Parts" className="border-red-500">
          <TabsTab value="a" className="text-red-500">
            A
          </TabsTab>
        </TabsList>
        <TabsPanel value="a" className="shadow-lg">
          Panel A
        </TabsPanel>
      </TabsRoot>,
    );
    for (const [part, token] of [
      ["TabsRoot", "bg-muted"],
      ["TabsList", "border-red-500"],
      ["TabsTab", "text-red-500"],
      ["TabsPanel", "shadow-lg"],
    ]) {
      expect(warn).toHaveBeenCalledWith(
        `[ouro-ui] ${part}: "${token}" sets appearance, and className is for layout only. Fix: remove "${token}"; ${part} sets its own look.`,
      );
    }
  });

  it.each([
    ["TabsList", () => <TabsList aria-label="x" />, "<TabsList aria-label=\"…\">…</TabsList>"],
    ["TabsTab", () => <TabsTab value="a">A</TabsTab>, '<TabsTab value="…">…</TabsTab>'],
    ["TabsIndicator", () => <TabsIndicator />, "<TabsIndicator />"],
    ["TabsPanel", () => <TabsPanel value="a">A</TabsPanel>, '<TabsPanel value="…">…</TabsPanel>'],
  ])("throws for %s outside TabsRoot with the JSX it belongs in", async (part, make, inner) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderToString(make())).toThrow(`[ouro-ui] ${part}: must be rendered inside <TabsRoot>. Fix: `);
    expect(() => renderToString(make())).toThrow(inner.slice(0, 12));
    error.mockRestore();
  });
});
