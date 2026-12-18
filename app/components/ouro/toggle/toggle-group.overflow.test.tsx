import { Activity, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { ToggleGroup, type ToggleGroupItem } from "~/components/ouro/toggle/toggle-group";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "8px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get row() {
      return host.querySelector<HTMLElement>('[role="group"]')!;
    },
    get toggles() {
      return [...host.querySelectorAll<HTMLButtonElement>("button")];
    },
  };
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await page.viewport(1024, 768);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await page.viewport(1024, 768);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const filters: ToggleGroupItem[] = [
  { value: "all", label: "All conversations" },
  { value: "unread", label: "Unread messages" },
  { value: "flagged", label: "Flagged for follow-up" },
  { value: "archived", label: "Archived threads" },
  { value: "drafts", label: "Saved drafts" },
];

describe("ToggleGroup overflow scroll", () => {
  it("keeps a pressed scrolling pill in HighlightText under forced colours", async () => {
    const { toggles } = await render(
      <ToggleGroup label="Show" overflow="scroll" shape="pill" items={filters} defaultValue="all" />,
    );
    const probe = document.createElement("span");
    probe.style.color = "HighlightText";
    document.body.append(probe);
    try {
      await commands.emulateMedia({ forcedColors: "active" });
      expect(getComputedStyle(toggles[0]!).color).toBe(getComputedStyle(probe).color);
    } finally {
      probe.remove();
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it.each(["light", "dark"])("distinguishes a clipped row from the page surface in %s", async (scheme) => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    root.classList.toggle("dark", scheme === "dark");
    const pageSurface = document.createElement("div");
    try {
      await page.viewport(320, 400);
      const { row } = await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      pageSurface.style.backgroundColor = "var(--background)";
      document.body.append(pageSurface);
      expect(row.scrollWidth).toBeGreaterThan(row.clientWidth);
      expect(getComputedStyle(row).backgroundColor).not.toBe(getComputedStyle(pageSurface).backgroundColor);
      expect(getComputedStyle(row).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    } finally {
      pageSurface.remove();
      root.classList.toggle("dark", wasDark);
    }
  });

  it("does not scroll a row that fits, though its padding takes more than the room", async () => {
    const { row } = await render(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters.slice(0, 3)} value="all" onValueChange={() => {}} />,
    );
    const host = row.parentElement!;
    host.style.width = "2000px";
    const natural = row.scrollWidth;
    // The row's margin gives its padding back, so it may be that much wider than the room.
    host.style.width = `${natural - 4}px`;
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  });

  it("stays one line tall, narrower than the toggles, instead of wrapping", async () => {
    await page.viewport(320, 400);
    const { row, toggles } = await render(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
    );
    expect(row.scrollWidth).toBeGreaterThan(row.clientWidth);
    const rowHeight = row.getBoundingClientRect().height;
    const toggleHeight = toggles[0]!.getBoundingClientRect().height;
    // The row pads 4px a side, so a focused toggle's ring fits.
    expect(rowHeight).toBeLessThanOrEqual(toggleHeight + 2 + 8);
  });

  it("brings the last toggle fully into view when End moves focus to it", async () => {
    await page.viewport(320, 400);
    const { row, toggles } = await render(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
    );
    await pressTab();
    expect(document.activeElement).toBe(toggles[0]);
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    await expect.poll(() => document.activeElement).toBe(toggles.at(-1));
    const box = row.getBoundingClientRect();
    const at = toggles.at(-1)!.getBoundingClientRect();
    await expect.poll(() => at.left >= box.left - 1 && at.right <= box.right + 1).toBe(true);
  });

  it("scrolls the pressed toggle into view when the value changes", async () => {
    await page.viewport(320, 400);
    const { row, rerender, toggles } = await render(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
    );
    expect(row.scrollLeft).toBe(0);
    await rerender(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />,
    );
    const box = row.getBoundingClientRect();
    const at = toggles.at(-1)!.getBoundingClientRect();
    await expect.poll(() => at.left >= box.left - 1 && at.right <= box.right + 1).toBe(true);
  });

  it("asks the browser to scroll the pressed toggle fully into view, not just closer", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { rerender } = await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      spy.mockClear();
      await rerender(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />,
      );
      expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("does not scroll again when Activity shows the row with the value it already scrolled to", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const row = (mode: "visible" | "hidden") => (
        <Activity mode={mode}>
          <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />
        </Activity>
      );
      const { rerender } = await render(row("visible"));
      expect(spy).toHaveBeenCalledTimes(1);
      await rerender(row("hidden"));
      await rerender(row("visible"));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("keeps the pressed toggle in view after Activity hides and shows the row, with no mocked scroll", async () => {
    await page.viewport(320, 400);
    const row = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />
      </Activity>
    );
    const view = await render(row("visible"));
    const inView = () => {
      const box = view.row.getBoundingClientRect();
      const at = view.toggles.at(-1)!.getBoundingClientRect();
      return at.left >= box.left - 1 && at.right <= box.right + 1;
    };
    await expect.poll(inView).toBe(true);
    expect(view.row.scrollLeft).toBeGreaterThan(0);
    await view.rerender(row("hidden"));
    await view.rerender(row("visible"));
    await expect.poll(inView).toBe(true);
    expect(view.row.scrollLeft).toBeGreaterThan(0);
  });

  it("scrolls as a change when a value is first chosen after mounting with none", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { rerender } = await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value={null} onValueChange={() => {}} />,
      );
      expect(spy).not.toHaveBeenCalled();
      await rerender(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("does not scroll on mount when the pressed toggle is the first, and does when it is a later one", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      expect(spy).not.toHaveBeenCalled();
      await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />,
      );
      expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("scrolls back to the first toggle when the value changes to it after mount", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { rerender } = await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="drafts" onValueChange={() => {}} />,
      );
      spy.mockClear();
      await rerender(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("re-scrolls on a multiple value change that joins to the same string without a separator", async () => {
    const collisionItems: ToggleGroupItem[] = [
      { value: "a", label: "A" },
      { value: "ab", label: "AB" },
      { value: "bc", label: "BC" },
      { value: "c", label: "C" },
    ];
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { rerender } = await render(
        <ToggleGroup
          label="Show"
          hideLabel
          multiple
          overflow="scroll"
          items={collisionItems}
          value={["a", "bc"]}
          onValueChange={() => {}}
        />,
      );
      spy.mockClear();
      // "a" + "bc" and "ab" + "c" join to the same "abc" with no separator between values.
      await rerender(
        <ToggleGroup
          label="Show"
          hideLabel
          multiple
          overflow="scroll"
          items={collisionItems}
          value={["ab", "c"]}
          onValueChange={() => {}}
        />,
      );
      expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("mounts with nothing pressed without throwing", async () => {
    await page.viewport(320, 400);
    const { toggles } = await render(
      <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value={undefined} onValueChange={() => {}} />,
    );
    expect(toggles.length).toBe(filters.length);
  });

  it("asks the browser to scroll the arrow-focused toggle into view, only when overflow is scroll", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { toggles } = await render(
        <ToggleGroup label="Show" hideLabel overflow="scroll" items={filters} value="all" onValueChange={() => {}} />,
      );
      await pressTab();
      spy.mockClear();
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      });
      await expect.poll(() => document.activeElement).toBe(toggles[1]);
      expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("does not ask the browser to scroll on arrow navigation when overflow is wrap", async () => {
    const spy = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      await page.viewport(320, 400);
      const { toggles } = await render(
        <ToggleGroup label="Show" hideLabel items={filters} value="all" onValueChange={() => {}} />,
      );
      await pressTab();
      spy.mockClear();
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      });
      await expect.poll(() => document.activeElement).toBe(toggles[1]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });
});
