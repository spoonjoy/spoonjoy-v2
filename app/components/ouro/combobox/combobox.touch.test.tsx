import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Avatar } from "~/components/ouro/avatar/avatar";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { act } from "~/lib/ouro/testing/act";
import { mockInputMetrics } from "~/lib/ouro/testing/fonts";
import { watchAnnouncements } from "~/lib/ouro/testing/announcements";
import { pressTint } from "~/lib/ouro/testing/press";
import { rotate } from "~/lib/ouro/testing/rotate";
import { pressTab } from "~/lib/ouro/testing/tab";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

const herbs = ["Basil", "Chives", "Dill", "Mint", "Oregano", "Parsley", "Rosemary", "Sage", "Thyme"];
const many = Array.from({ length: 40 }, (_, index) => `Spice ${index + 1}`);

let root: Root | undefined;
const nodes: Element[] = [];
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root?.unmount());
  for (const node of nodes.splice(0)) node.remove();
  await rotate(390, 844);
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "16px";
  document.body.append(host);
  nodes.push(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

const sheet = () => document.querySelector<HTMLElement>('[data-ouro="sheet"]');
const TRIGGER = "[data-ouro-combobox-trigger]";
// The chevron, at the field's end, where no chip reaches: the chips sit over the button, so a tap
// on its middle can land on a chip's remove button, depending on how wide the app's font sets them.
const OPEN = `${TRIGGER} > svg`;
const chipLabels = (host: HTMLElement) => [...host.querySelectorAll("[data-ouro-combobox-chip] > span")].map((span) => span.textContent);

/** Waits for the sheet's entrance to finish. */
async function opened() {
  await expect
    .poll(() => {
      const element = sheet();
      return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
    })
    .toBe(true);
  return sheet()!;
}

describe("Combobox on a phone", () => {
  it("keeps the first result in place when the first selection is made", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const option = page.getByRole("option", { name: "Basil" });
    const top = option.element().getBoundingClientRect().top;
    await userEvent.click(option);
    expect(option.element().getBoundingClientRect().top).toBe(top);
    expect(panel.querySelector("[data-ouro-combobox-selected]")?.textContent).toContain("Basil");
  });

  it("keeps scrolled options clear of the search as its height changes", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const search = panel.querySelector<HTMLElement>("[data-ouro-combobox-search]")!;
    const scroller = search.closest<HTMLElement>("[data-ouro-sheet-content]")!;
    search.style.minHeight = "150px";
    await expect.poll(() => scroller.style.scrollPaddingTop).toContain(`${search.getBoundingClientRect().height}px`);
    expect(search.getBoundingClientRect().height).toBeGreaterThanOrEqual(150);
  });

  it("keeps the selection action in place when the query filters the list", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const clear = page.getByRole("dialog").getByRole("button", { name: "Clear all selections" }).element() as HTMLElement;
    const top = clear.getBoundingClientRect().top;
    await userEvent.type(input, "mi");
    expect(clear.getBoundingClientRect().top).toBeCloseTo(top, 0);
    expect(panel.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("Mint");
  });

  it("keeps search and results usable when a selected label is very long", async () => {
    const longLabel = "Supercalifragilisticexpialidocious".repeat(30);
    await render(<Combobox label="Herbs" multiple items={[{ value: "long", label: longLabel }, { value: "mint", label: "Mint" }]} defaultValue={["long"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const summary = panel.querySelector<HTMLElement>("[data-ouro-combobox-selected]")!;
    const search = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(getComputedStyle(summary).getPropertyValue("-webkit-line-clamp")).toBe("1");
    expect(summary.scrollHeight).toBeGreaterThan(summary.clientHeight);
    expect(summary.textContent).toContain(longLabel);
    expect(summary.hasAttribute("tabindex")).toBe(false);
    await userEvent.type(search, "mi");
    const option = panel.querySelector<HTMLElement>('[role="option"]')!;
    const panelBox = panel.getBoundingClientRect();
    expect(option.textContent).toContain("Mint");
    expect(option.getBoundingClientRect().bottom).toBeLessThanOrEqual(panelBox.bottom);
    await commands.tap('[data-ouro-part="search-clear"]');
    expect([...panel.querySelectorAll<HTMLElement>('[role="option"]')].some((item) =>
      item.getAttribute("aria-selected") === "true" && item.textContent?.includes(longLabel),
    )).toBe(true);
  });

  it.each([
    ["custom", 844], ["custom", 445], ["remote", 844], ["remote", 445],
  ] as const)("shows a complete %s selection without hiding results at %spx", async (mode, height) => {
    await rotate(390, height);
    const longLabel = "Lemon thyme from the garden ".repeat(40).trim();
    function Picker() {
      const [query, setQuery] = useState("");
      return mode === "custom" ? (
        <Combobox label="Tags" multiple allowCustomValue items={["Mint"]} defaultValue={[longLabel]} />
      ) : (
        <Combobox label="Herbs" multiple defaultValue={["long"]} items={query ? [] : [{ value: "long", label: longLabel }]} inputValue={query} onInputChange={setQuery} resultsFor={query} />
      );
    }
    await render(<Picker />);
    await commands.tap(OPEN);
    const panel = await opened();
    if (mode === "remote") await userEvent.type(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!, "mint");
    const show = panel.querySelector<HTMLElement>('[data-ouro-part="selected"]')!;
    expect(show.getAttribute("aria-expanded")).toBe("false");
    await commands.tap('[data-ouro-part="selected"]');
    await expect.poll(() => show.getAttribute("aria-expanded")).toBe("true");
    const details = panel.querySelector<HTMLElement>("[data-ouro-combobox-selection-details]")!;
    expect(details.textContent).toContain(longLabel);
    expect(details.scrollWidth).toBeLessThanOrEqual(details.clientWidth);
    expect(details.getBoundingClientRect().height).toBeGreaterThan(40);
    expect(details.scrollHeight).toBeGreaterThan(details.clientHeight);
    const detailsBox = details.getBoundingClientRect();
    const x = (detailsBox.left + detailsBox.right) / 2;
    let scrollEnded = false;
    details.addEventListener("scrollend", () => { scrollEnded = true; }, { once: true });
    await commands.touchDrag({ from: [x, detailsBox.bottom - 12], to: [x, detailsBox.top + 12], steps: 8, durationMs: 300 });
    await expect.poll(() => details.scrollTop).toBeGreaterThan(0);
    await expect.poll(() => scrollEnded).toBe(true);
    const result = mode === "custom"
      ? [...panel.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes("Mint"))!
      : [...panel.querySelectorAll<HTMLElement>("*")].find((item) => item.textContent === "No results" && !item.firstElementChild)!;
    const viewport = details.closest<HTMLElement>("[data-ouro-sheet-content]")!.getBoundingClientRect();
    const box = result.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(viewport.top);
    expect(box.bottom).toBeLessThanOrEqual(viewport.bottom);
    await commands.tap('[data-ouro-part="selected"]');
    await expect.poll(() => show.getAttribute("aria-expanded")).toBe("false");
    expect(details.hidden).toBe(true);
  });

  it("collapses selected details when the sheet closes or the selections are cleared", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await commands.tap(OPEN);
    await opened();
    await commands.tap('[data-ouro-part="selected"]');
    await commands.tap('[data-ouro-part="done"]');
    await commands.tap(OPEN);
    let panel = await opened();
    expect(panel.querySelector('[data-ouro-part="selected"]')!.getAttribute("aria-expanded")).toBe("false");
    await commands.tap('[data-ouro-part="selected"]');
    await commands.tap('[data-ouro-part="clear-selections"]');
    expect(panel.querySelector('[data-ouro-part="selected"]')).toBeNull();
    await userEvent.click(page.getByRole("option", { name: "Basil" }));
    panel = sheet()!;
    expect(panel.querySelector('[data-ouro-part="selected"]')!.getAttribute("aria-expanded")).toBe("false");
  });

  it("lets a keyboard reach and scroll long selected details", async () => {
    const longLabel = "Lemon thyme from the garden ".repeat(40).trim();
    await render(<Combobox label="Herbs" multiple items={[longLabel]} defaultValue={[longLabel]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const show = panel.querySelector<HTMLElement>('[data-ouro-part="selected"]')!;
    await commands.tap('[data-ouro-part="selected"]');
    const details = panel.querySelector<HTMLElement>("[data-ouro-combobox-selection-details]")!;
    expect(details.getAttribute("role")).toBe("list");
    expect(details.getAttribute("aria-label")).toBe("Selected");
    await expect.poll(() => details.tabIndex).toBe(0);
    show.focus();
    await pressTab();
    await pressTab();
    expect(document.activeElement).toBe(details);
    await userEvent.keyboard("{PageDown}");
    await expect.poll(() => details.scrollTop).toBeGreaterThan(0);
  });

  it("keeps selected details open when another option is picked", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    await commands.tap('[data-ouro-part="selected"]');
    await expect.poll(() => panel.querySelector('[data-ouro-part="selected"]')!.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(page.getByRole("option", { name: "Mint" }));
    expect(panel.querySelector('[data-ouro-part="selected"]')!.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows no search clear and no selected details until there is a query or a selection", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} />);
    await commands.tap(OPEN);
    const panel = await opened();
    expect(panel.querySelector('[data-ouro-part="search-clear"]')).toBeNull();
    expect(panel.querySelector("[data-ouro-combobox-selection-details]")).toBeNull();
    await userEvent.type(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!, "di");
    expect(panel.querySelector('[data-ouro-part="search-clear"]')).not.toBeNull();
  });

  it("gives a single picker's sheet no selected details and no multiple-field search clear", async () => {
    await render(<Combobox label="Herb" items={herbs} defaultValue="Basil" />);
    await commands.tap(OPEN);
    const panel = await opened();
    await userEvent.type(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!, "di");
    expect(panel.querySelector("[data-ouro-combobox-selection-details]")).toBeNull();
    expect(panel.querySelector('[data-ouro-part="selected"]')).toBeNull();
    expect(panel.querySelector('[data-ouro-part="search-clear"]')).toBeNull();
  });

  it("collapses selected details when a controlled selection is cleared and restored", async () => {
    let update!: (values: string[]) => void;
    function Picker() {
      const [values, setValues] = useState(["Basil"]);
      useEffect(() => {
        update = setValues;
      }, [setValues]);
      return <Combobox label="Herbs" multiple items={herbs} value={values} onValueChange={setValues} />;
    }
    await render(<Picker />);
    await commands.tap(OPEN);
    const panel = await opened();
    await commands.tap('[data-ouro-part="selected"]');
    await act(async () => update([]));
    await act(async () => update(["Basil"]));
    expect(panel.querySelector('[data-ouro-part="selected"]')!.getAttribute("aria-expanded")).toBe("false");
  });

  it("reaches both sheet clear actions by keyboard and returns focus to search", async () => {
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear search");
    expect(getComputedStyle(document.activeElement!).outlineStyle).toBe("solid");
    await userEvent.keyboard("{Enter}");
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(chipLabels(host)).toEqual(["Basil", "Mint"]);
    await userEvent.type(input, "mi");
    await pressTab();
    await pressTab();
    expect(document.activeElement).toBe(panel.querySelector('[data-ouro-part="selected"]'));
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    expect(getComputedStyle(document.activeElement!).outlineStyle).toBe("solid");
    const clear = document.activeElement as HTMLElement;
    const outline = getComputedStyle(clear);
    const clearance = clear.getBoundingClientRect().top - parseFloat(outline.outlineOffset) -
      parseFloat(outline.outlineWidth) - input.getBoundingClientRect().bottom;
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;width:calc(var(--spacing)*0.5)";
    panel.append(probe);
    const minimum = probe.getBoundingClientRect().width;
    probe.remove();
    expect(clearance).toBeGreaterThanOrEqual(minimum);
    await userEvent.keyboard("{Enter}");
    expect(input.value).toBe("mi");
    expect(chipLabels(host)).toEqual([]);
    expect(document.activeElement).toBe(input);
  });

  it("clears a sheet query without removing selected chips", async () => {
    const changed = vi.fn();
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} selectedLabel="Chosen" onValueChange={changed} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.type(input, "di");
    expect(panel.querySelector("[data-ouro-combobox-selected]")?.textContent).toContain("Chosen: Basil, Mint");
    const clear = page.getByRole("dialog").getByRole("button", { name: "Clear search" });
    await expect.element(clear).toBeVisible();
    await commands.tap('[data-ouro-part="search-clear"]');
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(chipLabels(host)).toEqual(["Basil", "Mint"]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("clears a sheet query without focusing search when the sheet has focus", async () => {
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.type(input, "mi");
    panel.focus();
    const focused = vi.fn();
    input.addEventListener("focus", focused);
    await commands.tap('[data-ouro-part="search-clear"]');
    expect(input.value).toBe("");
    expect(focused).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(panel);
    expect(chipLabels(host)).toEqual(["Basil"]);
  });

  it.each([
    ["Combobox", { defaultValue: ["Basil", "Mint"] }],
    ["the app", { value: ["Basil", "Mint"] }],
  ])("clears a sheet's selections by pointer when %s owns them", async (_owner, owned) => {
    const changed = vi.fn();
    await render(<Combobox label="Herbs" multiple items={herbs} {...owned} onValueChange={changed} />);
    await commands.tap(OPEN);
    await opened();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Clear all selections" }));
    expect(changed).toHaveBeenLastCalledWith([]);
  });

  it("puts a sheet's cleared selections back when its form resets", async () => {
    const changed = vi.fn();
    const host = await render(
      <form>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />
        <button type="reset">Reset</button>
      </form>,
    );
    await commands.tap(OPEN);
    await opened();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Clear all selections" }));
    expect(changed).toHaveBeenLastCalledWith([]);
    await act(async () => host.querySelector("form")!.reset());
    await expect.poll(() => changed.mock.calls.at(-1)).toEqual([["Basil", "Mint"]]);
  });

  it("clears a sheet's custom chips by pointer", async () => {
    const changed = vi.fn();
    await render(<Combobox label="Tags" multiple allowCustomValue items={["Mint"]} defaultValue={["Mint", "Odd"]} onValueChange={changed} />);
    await commands.tap(OPEN);
    await opened();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Clear all selections" }));
    expect(changed).toHaveBeenLastCalledWith([]);
    await expect.poll(() => page.getByRole("dialog").element().querySelector('[data-slot="combobox-selections-empty"]')?.textContent).toContain(": 0");
  });

  it("keeps keyboard-highlighted options below the sticky search while scrolling upward", async () => {
    await rotate(390, 445);
    await render(<Combobox label="Spices" multiple items={many} defaultValue={["Spice 1"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    const search = panel.querySelector<HTMLElement>("[data-ouro-combobox-search]")!;
    await userEvent.click(input);
    for (let index = 0; index < 18; index++) await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => body.scrollTop).toBeGreaterThan(0);
    for (let index = 0; index < 12; index++) {
      await userEvent.keyboard("{ArrowUp}");
      await expect.poll(() => panel.querySelector<HTMLElement>('[role="option"][data-highlighted]')!.getBoundingClientRect().top)
        .toBeGreaterThanOrEqual(search.getBoundingClientRect().bottom);
    }
  });

  it("keeps the first four option labels whole above the footer on a short phone viewport", async () => {
    await rotate(390, 445);
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.type(input, "mi");
    await commands.tap('[data-ouro-part="search-clear"]');
    const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    const label = [...panel.querySelectorAll<HTMLElement>('[role="option"]')][3]!.querySelector<HTMLElement>("span.col-start-2")!;
    expect(label.textContent).toBe("Mint");
    expect(label.getBoundingClientRect().bottom).toBeLessThanOrEqual(body.getBoundingClientRect().bottom);
  });

  const borderTokenColor = () => {
    const probe = document.createElement("div");
    probe.style.borderTop = "1px solid var(--border)";
    document.body.append(probe);
    const color = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return color;
  };

  it("draws a solid divider above Done only while the sheet list scrolls, and keeps scrolled options clear at the theme gap", async () => {
    const host = await render(
      <div style={{ "--ouro-gap-min": "28px" } as CSSProperties}>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint", "Thyme"]} />
      </div>,
    );
    document.documentElement.style.setProperty("--ouro-gap-min", "28px");
    try {
      await rotate(390, 445);
      await commands.tap(OPEN);
      const panel = await opened();
      const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
      const footer = panel.querySelector<HTMLElement>('[data-slot="sheet-footer"]')!;
      const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      // Suppress classic scrollbar width changes so viewport-height rotation exercises scroller observation directly.
      body.style.scrollbarWidth = "none";
      expect(getComputedStyle(body).paddingTop).toBe("0px");
      await expect.poll(() => body.scrollHeight > body.clientHeight).toBe(true);
      expect(footer.style.borderTopStyle).toBe("solid");
      await expect.poll(() => getComputedStyle(footer).borderTopStyle).toBe("solid");
      expect(getComputedStyle(footer).borderTopWidth).toBe("1px");
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(borderTokenColor());

      // Keyboard-scrolled options and the final scrolled option stay at least --ouro-gap-min (28px) clear of the footer.
      await userEvent.click(input);
      for (let index = 0; index < 6; index++) await userEvent.keyboard("{ArrowDown}");
      await expect.poll(() => body.scrollTop).toBeGreaterThan(0);
      await expect.poll(() => {
        const current = panel.querySelector<HTMLElement>('[role="option"][data-highlighted]');
        return current ? footer.getBoundingClientRect().top - current.getBoundingClientRect().bottom : -1;
      }).toBeGreaterThanOrEqual(27.5);
      body.scrollTop = body.scrollHeight;
      const last = [...panel.querySelectorAll<HTMLElement>('[role="option"]')].at(-1)!;
      expect(footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(27.5);

      // Filtering so the list fits turns the divider transparent without changing its 1px border width.
      await userEvent.type(input, "mi");
      await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(footer).borderTopWidth).toBe("1px");

      // Clearing search restores overflow and the divider; rotating taller so all herbs fit hides it again.
      await commands.tap('[data-ouro-part="search-clear"]');
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(borderTokenColor());
      await rotate(390, 844);
      await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      void host;
    } finally {
      document.documentElement.style.removeProperty("--ouro-gap-min");
    }
  });

  const openAtFitHeight = async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint", "Thyme"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    const footer = panel.querySelector<HTMLElement>('[data-slot="sheet-footer"]')!;
    body.style.scrollbarWidth = "none";
    await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
    const lastOption = [...panel.querySelectorAll<HTMLElement>('[role="option"]')].at(-1)!;
    const contentHeight = lastOption.getBoundingClientRect().bottom - body.getBoundingClientRect().top + parseFloat(getComputedStyle(body).paddingBottom);
    const fitHeight = 844 - Math.max(0, Math.floor(body.clientHeight - contentHeight - 20));
    await rotate(390, fitHeight);
    await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
    return { panel, body, footer };
  };

  it("updates the sheet footer divider for selected-details and container height changes", async () => {
    const { panel, body, footer } = await openAtFitHeight();
    await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");

    // Expanding selected details on a height where it tips the list into scrolling shows the divider.
    await commands.tap('[data-ouro-part="selected"]');
    await expect.poll(() => body.scrollHeight > body.clientHeight).toBe(true);
    await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(borderTokenColor());

    // Unmounting expanded selected details via clear-selections also removes the divider (childList mutation).
    await commands.tap('[data-ouro-part="clear-selections"]');
    await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
    await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");

    // With no selected details mounted, shrinking the sheet container vertically still shows the divider via ResizeObserver on the scroller.
    panel.style.height = "360px";
    await expect.poll(() => body.scrollHeight > body.clientHeight).toBe(true);
    await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(borderTokenColor());
    panel.style.height = "";
    await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("preserves the sheet footer divider in forced colours while scrolling and hides it when the list fits", async () => {
    try {
      await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint", "Thyme"]} />);
      await commands.tap(OPEN);
      const panel = await opened();
      const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
      const footer = panel.querySelector<HTMLElement>('[data-slot="sheet-footer"]')!;
      body.style.scrollbarWidth = "none";
      panel.style.height = "360px";
      await expect.poll(() => body.scrollHeight > body.clientHeight).toBe(true);

      await commands.emulateMedia({ forcedColors: "active" });
      await expect.poll(() => getComputedStyle(footer).borderTopStyle).toBe("solid");
      await expect.poll(() => getComputedStyle(footer).borderTopColor).not.toBe(getComputedStyle(panel).backgroundColor);
      panel.style.height = "";
      await expect.poll(() => body.scrollHeight <= body.clientHeight).toBe(true);
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(getComputedStyle(panel).backgroundColor);
      await commands.emulateMedia({ forcedColors: "none" });
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      await commands.emulateMedia({ forcedColors: "active" });
      await expect.poll(() => getComputedStyle(footer).borderTopColor).toBe(getComputedStyle(panel).backgroundColor);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("keeps the wide touch layout's search clear target away from the chevron", async () => {
    await rotate(900, 600);
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    const clear = host.querySelector<HTMLElement>('[data-ouro-part="clear"]')!;
    const target = clear.querySelector<HTMLElement>("[data-ouro-touch-target]")!.getBoundingClientRect();
    const arrow = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!.getBoundingClientRect();
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.right).toBeLessThanOrEqual(arrow.left);
    await commands.tap("[data-ouro-combobox-icon]");
    expect(input.value).toBe("mi");
  });

  it("clears the sheet's selected chips without discarding its query", async () => {
    const changed = vi.fn();
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.keyboard("di");
    expect(panel.querySelector("[data-ouro-combobox-selected]")?.textContent).toContain("Selected: Basil, Mint");
    await commands.tap('[data-ouro-part="clear-selections"]');
    expect(chipLabels(host)).toEqual([]);
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(input.value).toBe("di");
    expect(document.activeElement).toBe(input);
    expect(panel.querySelector("[data-ouro-combobox-selected]")).toBeNull();
  });

  it("clears sheet selections without opening search when search was not focused", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).not.toBe(input);
    const focused = vi.fn();
    input.addEventListener("focus", focused);
    await commands.tap('[data-ouro-part="clear-selections"]');
    await expect.poll(() => document.activeElement).toBe(panel);
    expect(focused).not.toHaveBeenCalled();
    expect(panel.querySelector("[data-ouro-combobox-selected]")).toBeNull();
  });

  it("finishes a selection after clearing the sheet's search and picks", async () => {
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.type(input, "mi");
    await commands.tap('[data-ouro-part="search-clear"]');
    await userEvent.type(input, "mi");
    await commands.tap('[data-ouro-part="clear-selections"]');
    expect(input.value).toBe("mi");
    await expect.poll(() => panel.querySelector("[data-ouro-combobox-selected]")).toBeNull();
    await commands.tap('[role="option"]');
    await expect.poll(() => chipLabels(host)).toEqual(["Mint"]);
    await commands.tap('[data-ouro-part="done"]');
    await expect.poll(sheet).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(TRIGGER));
  });

  it("keeps search focused while Done is pressed, then closes the sheet", async () => {
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    expect(document.activeElement).toBe(input);
    try {
      await commands.pointerPress({ selector: '[data-ouro-part="done"]', action: "down" });
      expect(document.activeElement).toBe(input);
    } finally {
      await commands.pointerPress({ action: "up" });
    }
    await expect.poll(sheet).toBeNull();
    expect(chipLabels(host)).toEqual(["Mint"]);
  });

  it("keeps the search and selection clear touch targets apart", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    await userEvent.type(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!, "mi");
    const search = panel.querySelector<HTMLElement>('[data-ouro-part="search-clear"] [data-ouro-touch-target]')!.getBoundingClientRect();
    const selections = panel.querySelector<HTMLElement>('[data-ouro-part="clear-selections"] [data-ouro-touch-target]')!.getBoundingClientRect();
    expect(search.width).toBeGreaterThanOrEqual(44);
    expect(search.height).toBeGreaterThanOrEqual(44);
    expect(selections.width).toBeGreaterThanOrEqual(44);
    expect(selections.height).toBeGreaterThanOrEqual(44);
    expect(selections.top).toBeGreaterThanOrEqual(search.bottom);
  });

  it("prompts the sheet's search with 'Search' unless told otherwise, and turns the selections chevron only when they show", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    expect(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!.placeholder).toBe("Search");
    const icon = panel.querySelector<HTMLElement>('[data-slot="combobox-selections-icon"]')!;
    expect(icon.classList.contains("rotate-180")).toBe(false);
    await commands.tap('[data-ouro-part="selected"]');
    await expect.poll(() => icon.classList.contains("rotate-180")).toBe(true);
  });

  it("identifies the sheet's empty search input, with a translatable prompt", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} searchPlaceholder="Find an herb" />);
    await commands.tap(OPEN);
    const panel = await opened();
    expect(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!.placeholder).toBe("Find an herb");
  });

  it("keeps long selected labels clear of the selection action when search results change", async () => {
    const longLabel = "Supercalifragilisticexpialidocious".repeat(3);
    function Picker() {
      const [query, setQuery] = useState("");
      const [value, setValue] = useState(["long"]);
      return (
        <Combobox
          label="Herbs" multiple value={value} onValueChange={setValue}
          inputValue={query} onInputChange={setQuery} selectedLabel="Chosen"
          items={query ? [] : [{ value: "long", label: longLabel }]}
        />
      );
    }
    await render(<Picker />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.type(input, "di");
    const selected = panel.querySelector<HTMLElement>("[data-ouro-combobox-selected]")!;
    const clear = page.getByRole("dialog").getByRole("button", { name: "Clear all selections" }).element() as HTMLElement;
    expect(selected.textContent).toBe(`Chosen: ${longLabel}`);
    expect(selected.scrollWidth).toBeLessThanOrEqual(selected.clientWidth);
    expect(selected.getBoundingClientRect().right).toBeLessThanOrEqual(clear.getBoundingClientRect().left);
    await userEvent.click(clear);
    expect(input.value).toBe("di");
    expect(panel.querySelector("[data-ouro-combobox-selected]")).toBeNull();
  });

  it("keeps the chevron's box and glyph, and each option, to a finger at a compact --spacing", async () => {
    const host = await render(<Combobox label="Herb" name="herb" items={herbs} placeholder="Pick a herb" />);
    await commands.tap(OPEN);
    const panel = await opened();
    const option = panel.querySelector<HTMLElement>('[role="option"]')!;
    const chevron = host.querySelector<HTMLElement>(`${TRIGGER} svg`)!;
    const measure = () => [chevron.getBoundingClientRect().width, option.getBoundingClientRect().height];
    expect(measure()).toEqual([16, 44]);
    document.body.style.setProperty("--spacing", "0.2rem");
    try {
      expect(measure()).toEqual([16, 44]);
    } finally {
      document.body.style.removeProperty("--spacing");
    }
  });

  /**
   * The phone field's trigger is a plain button that opens a dialog: no combobox role, and none of the attributes only a
   * combobox may carry; it names no popup that isn't there.
   */
  async function expectSheetButton(trigger: HTMLButtonElement) {
    const aria = () => Object.fromEntries(["role", "aria-haspopup", "aria-expanded", "aria-required", "aria-readonly", "aria-controls"].map((name) => [name, trigger.getAttribute(name)]));
    expect(trigger.tagName).toBe("BUTTON");
    expect(aria()).toEqual({ role: null, "aria-haspopup": "dialog", "aria-expanded": "false", "aria-required": null, "aria-readonly": null, "aria-controls": null });
    await expect.element(page.getByRole("button", { name: "Herb", exact: true })).toBe(trigger);
    await commands.tap(OPEN);
    await opened();
    expect(aria()).toEqual({ role: null, "aria-haspopup": "dialog", "aria-expanded": "true", "aria-required": null, "aria-readonly": null, "aria-controls": null });
  }

  it.each([false, true])("reads as a button that opens a dialog, required too, when multiple is %s", async (multiple) => {
    const host = await render(multiple ? <Combobox multiple required label="Herb" items={herbs} /> : <Combobox required label="Herb" items={herbs} />);
    // The sheet loads apart from the field, so a first render draws its trigger once it has.
    await expect.poll(() => host.querySelector(TRIGGER)).not.toBeNull();
    await expectSheetButton(host.querySelector<HTMLButtonElement>(TRIGGER)!);
    // Required still reaches a screen reader in the sheet, on its search box.
    expect(sheet()!.querySelector("input")!.getAttribute("aria-required")).toBe("true");
  });

  it("reads as a button when read-only, which still opens to browse", async () => {
    const host = await render(<Combobox readOnly label="Herb" items={herbs} defaultValue="Dill" />);
    await expect.poll(() => host.querySelector(TRIGGER)).not.toBeNull();
    await expectSheetButton(host.querySelector<HTMLButtonElement>(TRIGGER)!);
  });

  it("is a button in the field that opens a sheet titled with the label", async () => {
    const host = await render(<Combobox label="Herb" name="herb" items={herbs} placeholder="Pick a herb" description="For the sauce." />);
    const trigger = host.querySelector<HTMLButtonElement>(TRIGGER)!;
    expect(trigger.labels![0]!.textContent).toBe("Herb");
    expect(trigger.textContent).toContain("Pick a herb");
    expect(host.querySelector(`#${CSS.escape(trigger.getAttribute("aria-describedby")!.split(" ")[0]!)}`)!.textContent).toBe("For the sauce.");
    expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await commands.tap(OPEN);
    const panel = await opened();
    await expect.element(page.getByRole("dialog", { name: "Herb" })).toBeVisible();
    expect(panel.querySelectorAll('[role="option"]')).toHaveLength(herbs.length);
  });

  it("keeps a single picker's translated corner close action", async () => {
    await render(<Combobox label="Herb" items={herbs} closeLabel="Close picker" />);
    await commands.tap(OPEN);
    await opened();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Close picker" }));
    await expect.poll(sheet).toBeNull();
  });

  it("pins the search input at the top, with 16px text, and filters as you type", async () => {
    await render(<Combobox label="Herb" items={many} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input.getAttribute("aria-label")).toBe("Herb");
    expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
    const search = panel.querySelector<HTMLElement>("[data-ouro-combobox-search]")!;
    expect(getComputedStyle(search).position).toBe("sticky");
    for (const option of panel.querySelectorAll<HTMLElement>('[role="option"]')) {
      expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(input, "Spice 3");
    await expect
      .poll(() => [...panel.querySelectorAll('[role="option"]')].map((option) => option.textContent))
      .toEqual(["Spice 3", "Spice 30", "Spice 31", "Spice 32", "Spice 33", "Spice 34", "Spice 35", "Spice 36", "Spice 37", "Spice 38", "Spice 39"]);
  });

  it("scrolls a long list with a finger without closing the sheet", async () => {
    await render(<Combobox label="Spice" items={many} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const body = panel.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    const rect = body.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    // Scroll down first, then drag back down: the list scrolls rather than the sheet moving.
    await commands.touchDrag({ from: [x, rect.bottom - 40], to: [x, rect.top + 120], steps: 12 });
    await expect.poll(() => body.scrollTop).toBeGreaterThan(100);
    await commands.touchDrag({ from: [x, rect.top + 120], to: [x, rect.top + 220], steps: 12 });
    await expect.poll(() => body.scrollTop).toBeGreaterThan(0);
    await expect.poll(() => sheet()?.hasAttribute("data-ending-style") ?? true).toBe(false);
    expect(sheet()).not.toBeNull();
  });

  it("picks an item with a tap, closes the sheet and returns focus to the button", async () => {
    const onValueChange = vi.fn();
    const host = await render(<Combobox label="Herb" name="herb" items={herbs} onValueChange={onValueChange} />);
    await commands.tap(OPEN);
    await opened();
    await commands.tap('[role="option"]:nth-child(3)');
    expect(onValueChange).toHaveBeenLastCalledWith("Dill");
    await expect.poll(sheet).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>(TRIGGER)!;
    expect(trigger.textContent).toContain("Dill");
    expect(document.activeElement).toBe(trigger);
    expect(host.querySelector<HTMLInputElement>('input[name="herb"]')!.value).toBe("Dill");
  });

  it("picks several with multiple, and Done closes the sheet", async () => {
    function Picker() {
      const [value, setValue] = useState<string[]>(["Basil"]);
      return <Combobox label="Herbs" multiple items={herbs} value={value} onValueChange={setValue} doneLabel="Fertig" />;
    }
    const host = await render(<Picker />);
    expect(chipLabels(host)).toEqual(["Basil"]);
    await commands.tap(OPEN);
    await opened();
    await commands.tap('[role="option"]:nth-child(3)');
    await expect.poll(() => chipLabels(host)).toEqual(["Basil", "Dill"]);
    expect(sheet()).not.toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Fertig" }));
    await expect.poll(sheet).toBeNull();
  });

  it("closes a multiple picker from its header and returns focus to the field", async () => {
    function Picker() {
      const [value, setValue] = useState<string[]>(["Basil"]);
      return <Combobox label="Herbs" multiple items={herbs} value={value} onValueChange={setValue} />;
    }
    const host = await render(<Picker />);
    await commands.tap(OPEN);
    const panel = await opened();
    expect(page.getByRole("dialog").getByRole("button", { name: "Done" }).element()).toBeTruthy();
    expect(page.getByRole("dialog").getByRole("button", { name: "Close" }).element()).toBe(panel.querySelector("[data-ouro-sheet-close]"));
    await commands.tap("[data-ouro-sheet-close]");
    await expect.poll(sheet).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(TRIGGER));
  });

  it("keeps the popup on a landscape phone, past the sm breakpoint", async () => {
    await rotate(844, 390);
    const host = await render(<Combobox label="Herb" items={herbs} />);
    expect(host.querySelector(TRIGGER)).toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
    expect(host.querySelector<HTMLElement>("[data-ouro-input-group]")!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  });

  it("shows no clear button beside a read-only field, and no remove buttons on its chips", async () => {
    const host = await render(
      <>
        <Combobox label="Herb" items={herbs} defaultValue="Dill" readOnly />
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} readOnly />
      </>,
    );
    expect(host.querySelectorAll(TRIGGER)).toHaveLength(2);
    expect(host.querySelector("button[data-ouro-combobox-clear]")).toBeNull();
    expect(host.querySelector("[data-ouro-combobox-chip-remove]")).toBeNull();
    const value = host.querySelector<HTMLElement>(`${TRIGGER} > span`)!;
    expect(parseFloat(getComputedStyle(value).marginInlineEnd)).toBe(0);
    host.querySelectorAll(TRIGGER)[1]!.setAttribute("data-probe", "");
    await commands.tap("[data-probe]");
    const panel = await opened();
    await userEvent.type(panel.querySelector<HTMLInputElement>('input[role="combobox"]')!, "di");
    expect(panel.querySelector("[data-ouro-combobox-selection-details]")).toBeNull();
    expect(panel.querySelector('[data-ouro-part="selected"]')).toBeNull();
    expect(panel.querySelector('[data-ouro-part="search-clear"]')).toBeNull();
  });

  it("leaves no end space on an empty single trigger, which has no clear button beside it", async () => {
    const host = await render(
      <>
        <Combobox label="Herb" items={herbs} />
        <Combobox label="Tag" allowCustomValue items={["Mint"]} value="" onValueChange={() => {}} />
      </>,
    );
    expect(host.querySelector("button[data-ouro-combobox-clear]")).toBeNull();
    const triggers = host.querySelectorAll(TRIGGER);
    expect(triggers).toHaveLength(2);
    for (const trigger of triggers) {
      expect(parseFloat(getComputedStyle(trigger.querySelector<HTMLElement>(":scope > span")!).marginInlineEnd)).toBe(0);
    }
  });

  it.each(["ltr", "rtl"] as const)("keeps a single value clear of its exiting action in %s", async (direction) => {
    const longText = "An exceptionally long herb name that reaches the clear button";
    const host = await render(
      <div dir={direction}>
        <Combobox label="Herb" items={[longText]} defaultValue={longText} placeholder={longText} />
      </div>,
    );
    const trigger = host.querySelector<HTMLElement>(TRIGGER)!;
    const value = trigger.querySelector<HTMLElement>(":scope > span")!;
    const clear = () => host.querySelector<HTMLButtonElement>("button[data-ouro-combobox-clear]");
    expect(clear()).not.toBeNull();
    expect(parseFloat(getComputedStyle(value).marginInlineEnd)).toBeGreaterThan(0);
    // The exit waits on the button's running animations, so this one holds it open however long the tap takes.
    const hold = clear()!.animate({ opacity: [1, 1] }, { duration: 3_600_000 });

    await commands.tap("button[data-ouro-combobox-clear]");
    expect(trigger.textContent).toContain(longText);
    expect(clear()).not.toBeNull();
    expect(parseFloat(getComputedStyle(value).marginInlineEnd)).toBeGreaterThan(0);
    hold.finish();
    await expect.poll(clear).toBeNull();
    expect(parseFloat(getComputedStyle(value).marginInlineEnd)).toBe(0);
  });

  it("clears a single pick with a clear button beside the field, by tap or from the keyboard", async () => {
    const onValueChange = vi.fn();
    const host = await render(
      <form>
        <Combobox label="Herb" name="herb" items={herbs} defaultValue="Dill" placeholder="Pick a herb" onValueChange={onValueChange} />
      </form>,
    );
    const form = host.querySelector("form")!;
    const clear = () => host.querySelector<HTMLButtonElement>("button[data-ouro-combobox-clear]");
    expect(clear()).not.toBeNull();
    expect(clear()!.tabIndex).toBe(0);
    expect(clear()!.closest("[aria-hidden]")).toBeNull();
    // Its hit area is 44px, though the button is smaller.
    const rect = clear()!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    expect(document.elementFromPoint(cx, cy - 21)?.closest("button")).toBe(clear());
    expect(document.elementFromPoint(cx, cy + 21)?.closest("button")).toBe(clear());
    await commands.tap("button[data-ouro-combobox-clear]");
    expect(onValueChange).toHaveBeenLastCalledWith(null);
    expect(new FormData(form).get("herb")).toBe("");
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Pick a herb");
    // Clear's own press-release transition (160ms) is a real animation, so Base UI's exit
    // choreography waits for it before unmounting the button; a tap does not wait that long.
    await expect.poll(clear).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(TRIGGER));
    expect(sheet()).toBeNull();

    // From the keyboard: Tab from the field's button reaches Clear, and Enter clears.
    await commands.tap(OPEN);
    await opened();
    await commands.tap('[role="option"]:nth-child(2)');
    await expect.poll(sheet).toBeNull();
    expect(new FormData(form).get("herb")).toBe("Chives");
    host.querySelector<HTMLElement>(TRIGGER)!.focus();
    await pressTab();
    expect(document.activeElement).toBe(clear());
    await userEvent.keyboard("{Enter}");
    expect(new FormData(form).get("herb")).toBe("");
  });

  it("keeps the search input still while results filter and load", async () => {
    await render(<Combobox label="Spice" items={many} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const top = input.getBoundingClientRect().top;
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(input, "Spice 39");
    await expect.poll(() => panel.querySelectorAll('[role="option"]').length).toBe(1);
    expect(input.getBoundingClientRect().top).toBe(top);
    await userEvent.type(input, "9");
    await expect.poll(() => panel.querySelectorAll('[role="option"]').length).toBe(0);
    expect(input.getBoundingClientRect().top).toBe(top);
  });

  it("shows its empty content in the sheet when nothing matches, said politely once", async () => {
    const announced = watchAnnouncements();
    try {
      await render(<Combobox label="Herb" items={herbs} empty={<strong>No herbs by that name.</strong>} />);
      await commands.tap(OPEN);
      const panel = await opened();
      await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
      await userEvent.type(panel.querySelector("input")!, "zz");
      await expect.poll(() => panel.querySelector("strong")?.textContent).toBe("No herbs by that name.");
      expect(panel.querySelector("strong")!.closest('[role="status"]')!.getAttribute("aria-live")).toBe("polite");
      expect(panel.textContent).not.toContain("No results");
      await expect.poll(() => announced.count("No herbs by that name.")).toBe(1);
    } finally {
      announced.stop();
    }
  });

  it("does not say No results before a search has been typed", async () => {
    function Search() {
      const [items, setItems] = useState<string[]>([]);
      return <Combobox label="Recipe" items={items} onInputChange={(text) => setItems(text === "leek" ? ["Leek soup"] : [])} />;
    }
    await render(<Search />);
    await commands.tap(OPEN);
    const panel = await opened();
    expect(panel.textContent).not.toContain("No results");
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(panel.querySelector("input")!, "zz");
    await expect.poll(() => panel.textContent).toContain("No results");
  });

  it("uses the sheet with allowCustomValue too, with a row that keeps the typed text", async () => {
    const onValueChange = vi.fn();
    const host = await render(
      <form>
        <Combobox label="Cuisine" name="cuisine" allowCustomValue items={["Indian", "Thai"]} onValueChange={onValueChange} placeholder="Any cuisine" />
      </form>,
    );
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Any cuisine");
    await commands.tap(OPEN);
    const panel = await opened();
    const input = panel.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(input, "Georgian");
    await expect.poll(() => [...panel.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["Use “Georgian”"]);
    await commands.tap('[role="option"]:nth-child(1)');
    expect(onValueChange).toHaveBeenLastCalledWith("Georgian");
    await expect.poll(sheet).toBeNull();
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Georgian");
    expect(host.querySelector(TRIGGER)!.textContent).not.toContain("Use");
    expect(new FormData(host.querySelector("form")!).get("cuisine")).toBe("Georgian");

    // A suggestion picks as usual, and the row is not offered for text that is an item.
    await commands.tap(OPEN);
    await opened();
    await userEvent.clear(sheet()!.querySelector("input")!);
    await userEvent.type(sheet()!.querySelector("input")!, "Thai");
    await expect.poll(() => [...sheet()!.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["Thai"]);
    await commands.tap('[role="option"]:nth-child(1)');
    expect(onValueChange).toHaveBeenLastCalledWith("Thai");
  });

  it.each(["Italian", undefined])("keeps uncontrolled custom edits and clears across both responsive directions (%s)", async (defaultValue) => {
    await rotate(844, 390);
    const onValueChange = vi.fn();
    const host = await render(
      <form><Combobox label="Cuisine" name="cuisine" allowCustomValue defaultValue={defaultValue} items={["Italian", "Thai"]} placeholder="Any cuisine" onValueChange={onValueChange} /></form>,
    );
    const form = host.querySelector("form")!;
    await userEvent.fill(host.querySelector<HTMLInputElement>('input[role="combobox"]')!, "Sushi");
    expect(new FormData(form).get("cuisine")).toBe("Sushi");
    const changes = onValueChange.mock.calls.length;
    await rotate(390, 844);
    await expect.poll(() => host.querySelector(TRIGGER)?.textContent).toContain("Sushi");
    expect(new FormData(form).get("cuisine")).toBe("Sushi");
    await rotate(844, 390);
    await expect.poll(() => host.querySelector('input[role="combobox"]')).not.toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input.value).toBe("Sushi");
    expect(new FormData(form).get("cuisine")).toBe("Sushi");
    expect(onValueChange).toHaveBeenCalledTimes(changes);
    await userEvent.clear(input);
    const clears = onValueChange.mock.calls.length;
    await rotate(390, 844);
    await expect.poll(() => host.querySelector(TRIGGER)?.textContent).toContain("Any cuisine");
    expect(new FormData(form).get("cuisine")).toBe("");
    await rotate(844, 390);
    await expect.poll(() => host.querySelector('input[role="combobox"]')).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe("");
    expect(onValueChange).toHaveBeenCalledTimes(clears);
  });

  it("keeps an app-controlled custom value and emits no change solely for a responsive swap", async () => {
    const onValueChange = vi.fn();
    const host = await render(
      <form><Combobox label="Cuisine" name="cuisine" allowCustomValue value="Sushi" defaultValue="Italian" items={["Italian"]} onValueChange={onValueChange} /></form>,
    );
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Sushi");
    await rotate(844, 390);
    await expect.poll(() => host.querySelector('input[role="combobox"]')).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe("Sushi");
    expect(new FormData(host.querySelector("form")!).get("cuisine")).toBe("Sushi");
    await rotate(390, 844);
    await expect.poll(() => host.querySelector(TRIGGER)).not.toBeNull();
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Sushi");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it.each([
    [false, "Italian", "Italian"],
    [true, "Italian", "Italian"],
    [false, undefined, ""],
    [true, undefined, ""],
  ] as const)("restores an uncontrolled custom default on native form reset (sheet=%s, default=%s)", async (portrait, defaultValue, expected) => {
    await rotate(portrait ? 390 : 844, portrait ? 844 : 390);
    const onValueChange = vi.fn();
    const host = await render(
      <form><Combobox label="Cuisine" name="cuisine" allowCustomValue defaultValue={defaultValue} items={["Italian"]} placeholder="Any cuisine" onValueChange={onValueChange} /></form>,
    );
    if (portrait) {
      await commands.tap(OPEN);
      await opened();
      await userEvent.fill(sheet()!.querySelector("input")!, "Sushi");
      await expect.poll(() => sheet()!.querySelector('[role="option"]')?.textContent).toBe("Use “Sushi”");
      await commands.tap('[role="option"]:nth-child(1)');
      await expect.poll(sheet).toBeNull();
    } else {
      await userEvent.fill(host.querySelector<HTMLInputElement>('input[role="combobox"]')!, "Sushi");
    }
    const form = host.querySelector("form")!;
    expect(new FormData(form).get("cuisine")).toBe("Sushi");
    await act(async () => form.reset());
    await expect.poll(() => new FormData(form).get("cuisine")).toBe(expected);
    if (portrait) expect(host.querySelector(TRIGGER)!.textContent).toContain(expected || "Any cuisine");
    else expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe(expected);
    expect(onValueChange).toHaveBeenLastCalledWith(expected);
  });

  it("resets an unnamed uncontrolled custom field without needing an onValueChange callback", async () => {
    await rotate(844, 390);
    const host = await render(<form><Combobox label="Cuisine" allowCustomValue defaultValue="Italian" items={["Italian"]} /></form>);
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.fill(input, "Sushi");
    await act(async () => host.querySelector("form")!.reset());
    await expect.poll(() => input.value).toBe("Italian");
    await act(async () => host.querySelector("form")!.reset());
    expect(input.value).toBe("Italian");
  });

  it.each(["Sushi", "Thai"])("leaves ownership with the app when reset makes the custom field controlled (%s)", async (next) => {
    await rotate(844, 390);
    const onValueChange = vi.fn();
    function Picker() {
      const [value, setValue] = useState<string>();
      return <form onReset={() => flushSync(() => setValue(next))}>
        <Combobox label="Cuisine" name="cuisine" allowCustomValue value={value} defaultValue="Italian" items={["Italian", "Thai"]} onValueChange={onValueChange} />
      </form>;
    }
    const host = await render(<Picker />);
    await userEvent.fill(host.querySelector<HTMLInputElement>('input[role="combobox"]')!, "Sushi");
    onValueChange.mockClear();
    await act(async () => host.querySelector("form")!.reset());
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe(next);
    expect(new FormData(host.querySelector("form")!).get("cuisine")).toBe(next);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("keeps a custom selection on a prevented reset or another form's reset", async () => {
    await rotate(844, 390);
    let prevent = true;
    const host = await render(<form onReset={(event) => { if (prevent) event.preventDefault(); }}>
      <Combobox label="Cuisine" name="cuisine" allowCustomValue defaultValue="Italian" items={["Italian"]} />
    </form>);
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await userEvent.fill(input, "Sushi");
    await act(async () => host.querySelector("form")!.reset());
    expect(input.value).toBe("Sushi");
    prevent = false;
    const other = document.createElement("form");
    host.querySelector("form")!.append(other);
    await act(async () => other.reset());
    expect(input.value).toBe("Sushi");
  });

  it("does not reset a custom input that unmounts during reset", async () => {
    await rotate(844, 390);
    function Picker() {
      const [shown, setShown] = useState(true);
      return <form onReset={() => flushSync(() => setShown(false))}>
        {shown && <Combobox label="Cuisine" name="cuisine" allowCustomValue defaultValue="Italian" items={["Italian"]} />}
      </form>;
    }
    const host = await render(<Picker />);
    await userEvent.fill(host.querySelector<HTMLInputElement>('input[role="combobox"]')!, "Sushi");
    await act(async () => host.querySelector("form")!.reset());
    expect(host.querySelector('input[role="combobox"]')).toBeNull();
  });

  it("clears typed text to an empty string with allowCustomValue", async () => {
    const onValueChange = vi.fn();
    function Cuisine() {
      const [value, setValue] = useState("");
      return (
        <Combobox
          label="Cuisine"
          allowCustomValue
          items={["Thai"]}
          value={value}
          placeholder="Any cuisine"
          onValueChange={(next) => {
            onValueChange(next);
            setValue(next);
          }}
        />
      );
    }
    const host = await render(<Cuisine />);
    expect(host.querySelector("button[data-ouro-combobox-clear]")).toBeNull();
    await commands.tap(OPEN);
    const panel = await opened();
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(panel.querySelector("input")!, "Georgian");
    await commands.tap('[role="option"]:nth-child(1)');
    await expect.poll(sheet).toBeNull();
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Georgian");
    await commands.tap("button[data-ouro-combobox-clear]");
    expect(onValueChange).toHaveBeenLastCalledWith("");
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Any cuisine");
  });

  // Two full runs, a popup and a sheet, each opening, typing, picking and reopening: about 5s alone,
  // 11–16s on a loaded CI runner, so it gets more than the default 15s.
  it("submits the same text with allowCustomValue on a phone sheet as in the popup, for object items", async () => {
    const cuisines = [
      { value: "it", label: "Italian" },
      { value: "th", label: "Thai" },
    ];
    /** Picks Thai, then types Georgian, and returns the form values after each. */
    async function run(layout: "popup" | "sheet") {
      await rotate(layout === "popup" ? 844 : 390, layout === "popup" ? 390 : 844);
      const onValueChange = vi.fn();
      const host = await render(
        <form>
          <Combobox label="Cuisine" name="cuisine" allowCustomValue items={cuisines} onValueChange={onValueChange} />
        </form>,
      );
      const form = host.querySelector("form")!;
      const field = () =>
        layout === "sheet" ? sheet()!.querySelector<HTMLInputElement>('input[role="combobox"]')! : host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      const openAndType = async (text: string) => {
        if (layout === "sheet") {
          await commands.tap(OPEN);
          await opened();
          await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
        } else {
          await commands.tap('input[role="combobox"]');
        }
        await userEvent.clear(field());
        await userEvent.type(field(), text);
      };
      await openAndType("Tha");
      await expect.poll(() => document.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
      await userEvent.click(page.getByRole("option", { name: "Thai" }));
      await expect.poll(sheet).toBeNull();
      const picked = [new FormData(form).get("cuisine"), onValueChange.mock.lastCall?.[0]];
      await openAndType("Georgian");
      if (layout === "sheet") {
        await commands.tap('[role="option"]:nth-child(1)');
        await expect.poll(sheet).toBeNull();
      } else {
        field().blur();
      }
      const typed = [new FormData(form).get("cuisine"), onValueChange.mock.lastCall?.[0]];
      await act(async () => root?.unmount());
      root = undefined;
      return { picked, typed };
    }
    const popup = await run("popup");
    const phone = await run("sheet");
    expect(popup).toEqual({ picked: ["Thai", "Thai"], typed: ["Georgian", "Georgian"] });
    expect(phone).toEqual(popup);
  }, 30_000);

  it("translates the row that keeps the typed text", async () => {
    await render(<Combobox label="Küche" allowCustomValue items={[]} customValueLabel={(text) => `„${text}“ verwenden`} />);
    await commands.tap(OPEN);
    const panel = await opened();
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(panel.querySelector("input")!, "Thai");
    await expect.poll(() => panel.querySelector('[role="option"]')?.textContent).toBe("„Thai“ verwenden");
  });

  it("offers the sheet's row for typed text only, even when its label does not repeat the text", async () => {
    const onValueChange = vi.fn();
    await render(<Combobox label="Tags" multiple allowCustomValue items={["Weeknight", "Vegan"]} onValueChange={onValueChange} customValueLabel={() => "Add as a new tag"} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const rows = () => [...panel.querySelectorAll('[role="option"]')].map((option) => option.textContent);
    await expect.poll(rows).toEqual(["Weeknight", "Vegan"]);
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(panel.querySelector("input")!, "Picnic");
    await expect.poll(rows).toEqual(["Add as a new tag"]);
    const option = panel.querySelector<HTMLElement>('[role="option"]')!;
    const search = panel.querySelector<HTMLElement>("[data-ouro-combobox-search]")!;
    const optionBox = option.getBoundingClientRect();
    expect(optionBox.top).toBeGreaterThanOrEqual(search.getBoundingClientRect().bottom);
    const x = optionBox.left + optionBox.width / 2;
    const y = optionBox.top + 1;
    expect(document.elementFromPoint(x, y)?.closest('[role="option"]')).toBe(option);
    try {
      await commands.touchStep({ type: "touchStart", x, y });
    } finally {
      await commands.touchStep({ type: "touchEnd" });
    }
    await expect.poll(() => onValueChange.mock.lastCall?.[0]).toEqual(["Picnic"]);
  });

  it("adds typed text as a chip from the sheet's row with multiple and allowCustomValue", async () => {
    const onValueChange = vi.fn();
    const host = await render(
      <form>
        <Combobox
          label="Tags"
          name="tags"
          multiple
          allowCustomValue
          items={["Weeknight", "Vegan"]}
          defaultValue={["Vegan"]}
          onValueChange={onValueChange}
          customValueLabel={(text) => `Add “${text}”`}
        />
      </form>,
    );
    await commands.tap(OPEN);
    const panel = await opened();
    const rows = () => [...panel.querySelectorAll('[role="option"]')].map((option) => option.textContent);
    await commands.tap('[data-ouro="sheet"] input[role="combobox"]');
    await userEvent.type(panel.querySelector("input")!, "Date night");
    await expect.poll(rows).toEqual(["Add “Date night”"]);
    await commands.tap('[role="option"]:nth-child(1)');
    expect(onValueChange).toHaveBeenLastCalledWith(["Vegan", "Date night"]);
    await expect.poll(() => chipLabels(host)).toEqual(["Vegan", "Date night"]);
    expect(new FormData(host.querySelector("form")!).getAll("tags")).toEqual(["Vegan", "Date night"]);

    // Text that is an item, ignoring case, offers the item and no row of its own.
    if (!sheet()) {
      await commands.tap(OPEN);
      await opened();
    }
    const search = sheet()!.querySelector("input")!;
    await userEvent.clear(search);
    await userEvent.type(search, "weeknight");
    await expect.poll(() => [...sheet()!.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["Weeknight"]);
  });

  it("gives chip remove buttons a 44px hit area", async () => {
    await rotate(844, 390);
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const remove = host.querySelector<HTMLElement>("button[data-ouro-combobox-chip-remove]")!;
    const rect = remove.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    expect(document.elementFromPoint(cx, cy - 21)?.closest("button")).toBe(remove);
    expect(document.elementFromPoint(cx, cy + 21)?.closest("button")).toBe(remove);
  });

  const chipCases = (["0.2rem", "0.25rem", "0.3rem"] as const).flatMap((spacing) =>
    ([["upright", 390, 844], ["on its side", 844, 390]] as const).flatMap(([held, width, height]) => (["ltr", "rtl"] as const).map((dir) => [held, spacing, dir, width, height] as const)),
  );
  it.each(chipCases)("rounds a chip's start to fit its avatar's corner on a phone held %s, at a %s --spacing, %s", async (_, spacing, dir, width, height) => {
    await rotate(width, height);
    const items = [{ value: "iris", label: "Iris Okafor", media: <Avatar alt="" name="Iris Okafor" size="xs" /> }];
    const host = await render(<Combobox label="To" multiple items={items} defaultValue={["iris"]} />);
    host.style.setProperty("--spacing", spacing);
    host.dir = dir;
    const chip = host.querySelector<HTMLElement>("[data-ouro-combobox-chip]")!;
    const face = chip.querySelector<HTMLElement>("[data-ouro-avatar-surface]")!;
    const [box, at] = [chip.getBoundingClientRect(), face.getBoundingClientRect()];
    const before = dir === "ltr" ? at.left - box.left : box.right - at.right;
    // The avatar keeps its 24px, and the space around it is the same at its side as above and below it; 44% is its corner.
    expect(at.width).toBe(24);
    expect(before).toBeGreaterThan(0);
    expect(before).toBeCloseTo(at.top - box.top, 1);
    expect(before).toBeCloseTo(box.bottom - at.bottom, 1);
    expect(parseFloat(getComputedStyle(chip).borderTopLeftRadius)).toBeCloseTo(at.width * 0.44 + before, 1);
  });
});

describe("Combobox multiple on a phone", () => {
  const tags = ["Weeknight dinner", "Quick lunch", "Vegan", "One pot", "Make ahead"];
  const chipsIn = (host: HTMLElement) => [...host.querySelectorAll("[data-ouro-combobox-chip]")];
  const center = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2] as const;
  };

  it("shows each pick as a chip beside the field's button, wrapping onto more lines, with no text cut", async () => {
    const host = await render(<Combobox label="Tags" multiple items={tags} defaultValue={tags} placeholder="Add tags" />);
    const trigger = host.querySelector<HTMLButtonElement>(TRIGGER)!;
    const chips = chipsIn(host);
    expect(chips.map((chip) => chip.textContent)).toEqual(tags.map((tag) => `${tag}Remove ${tag}`));
    // A button can't hold buttons: the chips sit beside the field's button, which keeps the label as its name.
    expect(chips.every((chip) => !trigger.contains(chip))).toBe(true);
    expect(trigger.querySelector("button")).toBeNull();
    expect(trigger.labels![0]!.textContent).toBe("Tags");
    expect(trigger.textContent).not.toContain("Vegan");
    // Nor the placeholder, which the chips would cover.
    expect(trigger.textContent).not.toContain("Add tags");
    // Several rows of chips, the field grown around them, and every label whole.
    expect(new Set(chips.map((chip) => Math.round(chip.getBoundingClientRect().top))).size).toBeGreaterThanOrEqual(2);
    const field = host.querySelector<HTMLElement>("[data-ouro-combobox-field]")!.getBoundingClientRect();
    expect(field.height).toBeGreaterThan(44);
    for (const chip of chips) {
      const box = chip.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(field.top);
      expect(box.bottom).toBeLessThanOrEqual(field.bottom);
      const text = chip.querySelector("span")!;
      expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    }
    // The button's box is the field's: its outline and pressed tint cover the chips.
    expect(trigger.getBoundingClientRect().height).toBe(field.height);
  });

  it("opens the sheet from a tap anywhere on the field but a chip's remove button", async () => {
    const host = await render(<Combobox label="Tags" multiple items={tags} defaultValue={["Vegan", "One pot"]} />);
    const trigger = host.querySelector<HTMLButtonElement>(TRIGGER)!;
    const [chip] = chipsIn(host);
    const label = chip!.querySelector("span")!;
    expect(document.elementFromPoint(...center(label))?.closest("button")).toBe(trigger);
    const field = host.querySelector<HTMLElement>("[data-ouro-combobox-field]")!.getBoundingClientRect();
    expect(document.elementFromPoint(field.right - 60, field.top + field.height / 2)?.closest("button")).toBe(trigger);
    const remove = chip!.querySelector("button")!;
    expect(document.elementFromPoint(...center(remove))?.closest("button")).toBe(remove);
    // The chevron, at the end, which no chip covers.
    await commands.tap(`${TRIGGER} svg`);
    await opened();
  });

  it("removes a pick from its chip's Remove button without opening the sheet, and puts focus back on the field", async () => {
    const onValueChange = vi.fn();
    const host = await render(
      <form>
        <Combobox label="Tags" name="tags" multiple allowCustomValue items={tags} defaultValue={["Vegan", "Picnic", "One pot"]} onValueChange={onValueChange} removeLabel={(label) => `Drop ${label}`} />
      </form>,
    );
    const remove = page.getByRole("button", { name: "Drop Picnic" });
    await expect.element(remove).toBeVisible();
    await remove.click();
    expect(onValueChange).toHaveBeenLastCalledWith(["Vegan", "One pot"]);
    expect(chipsIn(host).map((chip) => chip.querySelector("span")!.textContent)).toEqual(["Vegan", "One pot"]);
    expect(new FormData(host.querySelector("form")!).getAll("tags")).toEqual(["Vegan", "One pot"]);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(TRIGGER));
  });

  it("reaches each Remove button with Tab after the field's button", async () => {
    const host = await render(<Combobox label="Tags" multiple items={tags} defaultValue={["Vegan", "One pot"]} />);
    host.querySelector<HTMLButtonElement>(TRIGGER)!.focus();
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Remove Vegan");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Remove One pot");
  });

  it("gives a chip's Remove button a 44px hit area in the field", async () => {
    const host = await render(<Combobox label="Tags" multiple items={tags} defaultValue={["Vegan"]} />);
    const remove = host.querySelector<HTMLElement>("button[data-ouro-combobox-chip-remove]")!;
    const [cx, cy] = center(remove);
    expect(document.elementFromPoint(cx, cy - 21)?.closest("button")).toBe(remove);
    expect(document.elementFromPoint(cx, cy + 21)?.closest("button")).toBe(remove);
  });

  it("shows the placeholder in the field's button while nothing is picked", async () => {
    const host = await render(<Combobox label="Tags" multiple items={tags} placeholder="Add tags" />);
    expect(chipsIn(host)).toHaveLength(0);
    expect(host.querySelector(TRIGGER)!.textContent).toContain("Add tags");
    expect(host.querySelector(TRIGGER)!.getBoundingClientRect().height).toBe(44);
  });
});

describe("Combobox chips on a phone clear the field's corner", () => {
  const tags = ["Weeknight dinner", "Quick lunch", "Vegan", "One pot", "Make ahead"];
  /** Spoonjoy's capsule: Apple's continuous capsule, whose ends are superellipse(1.05). */
  const continuousCapsule = { "--ouro-control-radius": "9999px", "--ouro-control-corner-shape": "superellipse(1.05)" } as CSSProperties;

  it("keeps adjacent chips at the theme's minimum gap", async () => {
    const host = await render(
      <div style={{ "--ouro-gap-min": "12px" } as CSSProperties}>
        <Combobox label="Tags" multiple items={tags} defaultValue={["Vegan", "One pot"]} />
      </div>,
    );
    const chips = [...host.querySelectorAll<HTMLElement>("[data-ouro-combobox-chip]")].map((chip) => chip.getBoundingClientRect());
    expect(chips).toHaveLength(2);
    expect(chips[1]!.top).toBe(chips[0]!.top);
    expect(chips[1]!.left - chips[0]!.right).toBeGreaterThanOrEqual(12);
  });

  it.each([
    ["Ouro's corner", {}],
    ["a continuous capsule", continuousCapsule],
  ])("starts one chip and wrapped rows of chips past %s, with a gap between the rows", async (_, theme) => {
    const host = await render(
      <div style={theme}>
        <Combobox label="Tags" multiple items={tags} defaultValue={tags} />
        <Combobox label="Category" multiple items={tags} defaultValue={["Vegan"]} />
      </div>,
    );
    const fields = [...host.querySelectorAll<HTMLElement>("[data-ouro-combobox-field]")];
    const corner = (field: HTMLElement) => field.querySelector<HTMLElement>(TRIGGER)!;
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      const box = field.getBoundingClientRect();
      const radius = Number.parseFloat(getComputedStyle(corner(field)).borderTopLeftRadius);
      expect(radius).toBeGreaterThan(6);
      const chips = [...field.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.getBoundingClientRect());
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) {
        // Past the corner's curve, where the top and bottom edges are flat, and clear of them.
        // Layout rounds to 1/64px.
        expect(chip.left - box.left).toBeGreaterThanOrEqual(radius - 0.05);
        expect(chip.top - box.top).toBeGreaterThanOrEqual(6);
        expect(box.bottom - chip.bottom).toBeGreaterThanOrEqual(6);
      }
      const rows = [...new Set(chips.map((chip) => Math.round(chip.top)))].sort((a, b) => a - b);
      for (let row = 1; row < rows.length; row += 1) expect(rows[row]! - rows[row - 1]! - chips[0]!.height).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("Combobox server error on a phone", () => {
  it("marks the sheet's trigger invalid and keeps the form submittable", async () => {
    let sent: FormData | null = null;
    const host = await render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sent = new FormData(event.currentTarget);
        }}
      >
        <Combobox label="Herb" name="herb" items={herbs} error="Pick a herb." defaultValue="Dill" />
      </form>,
    );
    expect(host.querySelector(TRIGGER)!.getAttribute("aria-invalid")).toBe("true");
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(sent!.get("herb")).toBe("Dill");
  });
});

describe("Combobox pressed on a phone", () => {
  it("tints the field's button on pointer-down", async () => {
    const host = await render(<Combobox label="Herb" items={herbs} />);
    const { rest, pressed, active } = await pressTint(host.querySelector<HTMLElement>(TRIGGER)!);
    expect(active).toBe(true);
    expect(pressed).not.toBe(rest);
  });

  it("tints an item in the sheet on pointer-down, from the press alone", async () => {
    await render(<Combobox label="Herb" items={herbs} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const item = [...panel.querySelectorAll<HTMLElement>('[role="option"]')][2]!;
    const { rest, pressed, active } = await pressTint(item, { clearHighlight: true });
    expect(active).toBe(true);
    expect(pressed).not.toBe(rest);
  });

  it("does not tint a disabled item", async () => {
    await render(<Combobox label="Herb" items={[{ value: "a", label: "Basil" }, { value: "b", label: "Dill", disabled: true }]} />);
    await commands.tap(OPEN);
    const panel = await opened();
    const item = [...panel.querySelectorAll<HTMLElement>('[role="option"]')][1]!;
    const rest = getComputedStyle(item).backgroundColor;
    item.setAttribute("data-press-target", "");
    await commands.pointerPress({ selector: "[data-press-target]", action: "down" });
    try {
      await expect.poll(() => item.matches(":active")).toBe(true);
      item.removeAttribute("data-highlighted");
      expect(getComputedStyle(item).backgroundColor).toBe(rest);
    } finally {
      await commands.pointerPress({ selector: "[data-press-target]", action: "up" });
    }
  });

  it("tints a chip's remove button on pointer-down in the wide layout, where hover is off for a finger", async () => {
    await rotate(844, 390);
    const host = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const { rest, pressed, active } = await pressTint(host.querySelector<HTMLElement>("[data-ouro-combobox-chip-remove]")!);
    expect(active).toBe(true);
    expect(pressed).not.toBe(rest);
  });

  it("applies font-metric centering padding to the phone sheet search input", async () => {
    mockInputMetrics();
    await render(<Combobox label="Herb" items={herbs} />);
    await commands.tap(OPEN);
    await opened();
    const input = document.querySelector<HTMLInputElement>('input[data-ouro-part="input"]')!;
    expect(getComputedStyle(input).paddingBlockEnd).toBe("2px");
  });
});
