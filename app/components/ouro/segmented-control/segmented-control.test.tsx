import { StrictMode, startTransition, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import {
  SegmentedControl,
  type SegmentedControlProps,
} from "~/components/ouro/segmented-control/segmented-control";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.width = "420px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get root() {
      return host.querySelector<HTMLElement>('[data-ouro="segmented-control"]')!;
    },
    get segments() {
      return [...host.querySelectorAll<HTMLButtonElement>("[data-ouro-segment]")];
    },
    get thumb() {
      return host.querySelector<HTMLElement>("[data-ouro-segment-thumb]")!;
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
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const items = [
  { value: "list", label: "List" },
  { value: "grid", label: "Grid" },
  { value: "map", label: "Map" },
];

/** A transform as the browser computes it: WebKit writes `translate(1px, 0px)` back as `translate(1px)`. */
const matrix = (transform: string) => String(new DOMMatrix(transform));

async function settled(element: Element) {
  await expect.poll(() => element.getAnimations({ subtree: true }).length).toBe(0);
}

describe("SegmentedControl", () => {
  it("formats actual counts in the reader's locale without a hydration mismatch", async () => {
    const format = vi.spyOn(Number.prototype, "toLocaleString");
    const runtimeLocale = (locale: string) => {
      format.mockImplementation(function (this: number, requested?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
        return new Intl.NumberFormat(requested ?? locale, options).format(this);
      });
    };
    const countItems = [
      { value: "all", label: "All", count: 121043 },
      { value: "new", label: "New", count: 1000 },
      { value: "none", label: "None", count: 0 },
    ];
    const control = <SegmentedControl label="View" items={countItems} />;
    try {
      runtimeLocale("de-DE");
      const html = renderToString(control);
      const server = new DOMParser().parseFromString(html, "text/html");
      expect([...server.querySelectorAll("[data-ouro-feel-count]")].map((element) => element.textContent)).toEqual(["121K", "1K", "0"]);
      expect(server.querySelector('[data-slot="segmented-control-count"] .sr-only')?.textContent).toBe("121043");
      runtimeLocale("de-DE");
      const host = document.createElement("div");
      host.style.width = "800px";
      host.innerHTML = html;
      document.body.append(host);
      mounted.push(host);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const recoverable = vi.fn();
      let root!: Root;
      await act(async () => {
        root = hydrateRoot(host, control, { onRecoverableError: recoverable });
      });
      roots.push(root);
      const compact = new Intl.NumberFormat("de-DE", { notation: "compact", useGrouping: "always", maximumFractionDigits: 1 });
      expect([...host.querySelectorAll("[data-ouro-feel-count]")].map((element) => element.textContent)).toEqual(
        [121043, 1000, 0].map((value) => compact.format(value)),
      );
      await expect.element(page.getByRole("radio", { name: "All 121043", exact: true })).toBeVisible();
      await expect.element(page.getByRole("radio", { name: "New 1000", exact: true })).toBeVisible();
      expect(recoverable).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      format.mockRestore();
    }
  });

  it("keeps a count that needs no compact form in the radio's accessible name", async () => {
    const { segments } = await render(<SegmentedControl label="View" items={[{ value: "places", label: "Places", count: 14 }]} />);
    const pill = segments[0]!.querySelector('[data-slot="segmented-control-count"]')!;
    expect(pill.textContent).toBe("14");
    expect(pill.querySelector('[data-slot="segmented-control-count-full"]')).toBeNull();
    await expect.element(page.getByRole("radio", { name: "Places 14", exact: true })).toBeVisible();
  });

  it("announces the full count once when its visible form is compact, including fractional digits", async () => {
    const format = vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, requested?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      return new Intl.NumberFormat(requested ?? "en-US", options).format(this);
    });
    try {
      const { segments } = await render(<SegmentedControl label="View" items={[{ value: "all", label: "All", count: 121043.12345 }]} />);
      expect(segments[0]!.querySelector("[data-ouro-feel-count]")!.textContent).toBe("121K");
      expect(segments[0]!.querySelector('[data-slot="segmented-control-count-full"]')!.textContent).toBe("121043.12345");
      await expect.element(page.getByRole("radio", { name: "All 121043.12345", exact: true })).toBeVisible();
    } finally {
      format.mockRestore();
    }
  });

  it("keeps small and negative fractional counts exact and compacts large negative counts", async () => {
    const format = vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, requested?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      return new Intl.NumberFormat(requested ?? "en-US", options).format(this);
    });
    try {
      const { segments } = await render(<SegmentedControl label="View" items={[
        { value: "small", label: "Small", count: 999.12345 },
        { value: "negative", label: "Negative", count: -121043 },
      ]} />);
      expect(segments[0]!.querySelector("[data-ouro-feel-count]")!.textContent).toBe("999.12345");
      expect(segments[1]!.querySelector("[data-ouro-feel-count]")!.textContent).toBe("-121K");
      await expect.element(page.getByRole("radio", { name: "Small 999.12345", exact: true })).toBeVisible();
      await expect.element(page.getByRole("radio", { name: "Negative -121043", exact: true })).toBeVisible();
    } finally {
      format.mockRestore();
    }
  });

  it("renders a labelled radio group with the first segment checked", async () => {
    const { root, segments } = await render(<SegmentedControl label="View" items={items} />);
    expect(root.getAttribute("data-ouro")).toBe("segmented-control");
    await expect.element(page.getByRole("radiogroup", { name: "View" })).toBeVisible();
    expect(segments.map((segment) => segment.textContent)).toEqual(["List", "Grid", "Map"]);
    expect(segments.map((segment) => segment.getAttribute("role"))).toEqual(["radio", "radio", "radio"]);
    expect(segments.map((segment) => segment.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(segments.some((segment) => segment.hasAttribute("aria-pressed"))).toBe(false);
    expect(segments.map((segment) => segment.getAttribute("data-pressed"))).toEqual(["", null, null]);
    await expect.element(page.getByRole("radio", { name: "List" })).toBeChecked();
    await expect.element(page.getByText("View", { exact: true })).toBeVisible();
  });

  it("hides the label visually with hideLabel, and still names the group", async () => {
    const { host } = await render(<SegmentedControl label="View" hideLabel items={items} />);
    await expect.element(page.getByRole("radiogroup", { name: "View" })).toBeInTheDocument();
    const label = [...host.querySelectorAll("span")].find((span) => span.textContent === "View")!;
    expect(label.getBoundingClientRect().width).toBeLessThanOrEqual(1);
  });

  it("presses a segment on click and calls onValueChange with its value", async () => {
    const onValueChange = vi.fn();
    const { segments } = await render(<SegmentedControl label="View" items={items} onValueChange={onValueChange} />);
    await userEvent.click(segments[1]!);
    expect(onValueChange).toHaveBeenCalledWith("grid");
    expect(segments.map((segment) => segment.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  });

  it("keeps one segment pressed: pressing the pressed one again does nothing", async () => {
    const onValueChange = vi.fn();
    const { segments } = await render(<SegmentedControl label="View" items={items} onValueChange={onValueChange} />);
    await userEvent.click(segments[0]!);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(segments[0]!.getAttribute("aria-checked")).toBe("true");
  });

  it("starts on defaultValue and follows a controlled value", async () => {
    function Controlled() {
      const [value, setValue] = useState("map");
      return (
        <>
          <SegmentedControl label="View" items={items} value={value} onValueChange={setValue} />
          <output>{value}</output>
        </>
      );
    }
    const { host, segments } = await render(<Controlled />);
    expect(segments[2]!.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(segments[0]!);
    expect(host.querySelector("output")!.textContent).toBe("list");
    expect(segments[0]!.getAttribute("aria-checked")).toBe("true");
    const other = await render(<SegmentedControl label="Other" items={items} defaultValue="grid" />);
    expect(other.segments[1]!.getAttribute("aria-checked")).toBe("true");
  });

  it("selects with the arrow keys, as radio buttons do, and tabs to the checked segment", async () => {
    const onValueChange = vi.fn();
    const { segments } = await render(<SegmentedControl label="View" items={items} defaultValue="grid" onValueChange={onValueChange} />);
    await pressTab();
    expect(document.activeElement).toBe(segments[1]);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(getComputedStyle(segments[1]!).outlineStyle).toBe("solid");
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[2]);
    expect(onValueChange).toHaveBeenLastCalledWith("map");
    expect(segments.map((segment) => segment.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(document.activeElement).toBe(segments[0]);
    expect(segments[0]!.getAttribute("aria-checked")).toBe("true");
    // Space on the checked segment keeps it checked.
    await userEvent.keyboard(" ");
    expect(segments[0]!.getAttribute("aria-checked")).toBe("true");
    expect(onValueChange).toHaveBeenCalledTimes(3);
  });

  it("never reports the checked value again, even after an arrow key that moves nowhere", async () => {
    const onValueChange = vi.fn();
    const only = [items[0]!, { ...items[1]!, disabled: true }, { ...items[2]!, disabled: true }];
    const { segments } = await render(
      <>
        <SegmentedControl label="View" items={only} onValueChange={onValueChange} />
        <button>After</button>
      </>,
    );
    await pressTab();
    expect(document.activeElement).toBe(segments[0]);
    // The only enabled segment: the arrow key keeps focus where it is.
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[0]);
    // Leave with the pointer, so no key clears the arrow, then come back with the keyboard.
    await userEvent.click(page.getByRole("button", { name: "After" }));
    await pressTab({ shift: true });
    expect(document.activeElement).toBe(segments[0]);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("reports a pointer press once after an arrow key that moved nowhere", async () => {
    const onValueChange = vi.fn();
    // Controlled, with the app not yet updating value, so each report shows.
    const { segments } = await render(<SegmentedControl label="View" items={items} value="list" onValueChange={onValueChange} />);
    await pressTab();
    expect(document.activeElement).toBe(segments[0]);
    // Up in a row moves nowhere.
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(segments[0]);
    expect(onValueChange).not.toHaveBeenCalled();
    await userEvent.click(segments[1]!);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("grid");
  });

  it("never reports the checked value when the arrow keys come back to it", async () => {
    const onValueChange = vi.fn();
    // Controlled, with the app not updating value: "list" stays checked.
    const { segments } = await render(<SegmentedControl label="View" items={items} value="list" onValueChange={onValueChange} />);
    await pressTab();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[1]);
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(segments[0]);
    expect(onValueChange.mock.calls).toEqual([["grid"]]);
  });

  it("goes to the ends with Home and End, and wraps with the arrow keys", async () => {
    const onValueChange = vi.fn();
    const { segments } = await render(<SegmentedControl label="View" items={items} onValueChange={onValueChange} />);
    await pressTab();
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(segments[2]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[0]);
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(segments[2]);
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(segments[0]);
    expect(onValueChange.mock.calls).toEqual([["map"], ["list"], ["map"], ["list"]]);
  });

  it("keeps the page from scrolling on the keys it moves with, and leaves every other key to the page", async () => {
    const { segments } = await render(
      <>
        <SegmentedControl label="View" items={items} />
        <button>After</button>
      </>,
    );
    await pressTab();
    const prevented: Record<string, boolean> = {};
    const record = (event: KeyboardEvent) => void (prevented[event.key] = event.defaultPrevented);
    document.addEventListener("keydown", record);
    try {
      await userEvent.keyboard("{ArrowRight}{ArrowLeft}{End}{Home}{Enter}{a}");
      expect(prevented).toEqual({ ArrowRight: true, ArrowLeft: true, End: true, Home: true, Enter: false, a: false });
      expect(document.activeElement).toBe(segments[0]);
      await pressTab();
      expect(prevented.Tab).toBe(false);
      expect(document.activeElement).toBe(page.getByRole("button", { name: "After" }).element());
    } finally {
      document.removeEventListener("keydown", record);
    }
  });

  it("moves nothing on a key from a segment disabled while it had focus", async () => {
    const onValueChange = vi.fn();
    const { segments, rerender } = await render(<SegmentedControl label="View" items={items} defaultValue="grid" onValueChange={onValueChange} />);
    await pressTab();
    expect(document.activeElement).toBe(segments[1]);
    await rerender(<SegmentedControl label="View" items={[items[0]!, { ...items[1]!, disabled: true }, items[2]!]} defaultValue="grid" onValueChange={onValueChange} />);
    // Dispatched from the disabled segment itself, so the guard runs whether or not the engine moved focus off it.
    segments[1]!.focus();
    for (const key of ["ArrowRight", "ArrowLeft", "Home"]) {
      await act(() => {
        segments[1]!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    }
    expect(document.activeElement === segments[0] || document.activeElement === segments[2]).toBe(false);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("moves the way the text runs in a right-to-left page", async () => {
    const { segments } = await render(
      <div dir="rtl">
        <SegmentedControl label="View" items={items} />
      </div>,
    );
    await pressTab();
    // The first segment is on the right, so the left arrow goes on to the second.
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(segments[1]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[0]);
  });

  it("checks nothing when focus comes back after an arrow key that moved nothing", async () => {
    const onValueChange = vi.fn();
    const r = await render(
      <>
        <SegmentedControl label="View" items={items} onValueChange={onValueChange} />
        <button type="button">Elsewhere</button>
      </>,
    );
    await act(async () => r.segments[0]!.focus());
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await act(async () => [...r.host.querySelectorAll("button")].at(-1)!.focus());
    await act(async () => r.segments[1]!.focus());
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("follows a right-to-left page's arrow keys inside a shadow root", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const inside = document.createElement("div");
    host.attachShadow({ mode: "open" }).append(inside);
    const root = createRoot(inside);
    roots.push(root);
    const onValueChange = vi.fn();
    document.documentElement.dir = "rtl";
    try {
      await act(async () => root.render(<SegmentedControl label="View" items={items} onValueChange={onValueChange} />));
      const first = inside.querySelector<HTMLElement>("[data-ouro-segment]")!;
      await act(async () => first.focus());
      await act(async () => first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })));
      expect(onValueChange.mock.calls).toEqual([["grid"]]);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("leaves an arrow key pressed with a modifier to the page", async () => {
    const onValueChange = vi.fn();
    const { segments } = await render(<SegmentedControl label="View" items={items} onValueChange={onValueChange} />);
    await pressTab();
    for (const modifier of ["Alt", "Control", "Meta", "Shift"]) {
      let prevented = true;
      const record = (event: KeyboardEvent) => void (prevented = event.defaultPrevented);
      document.addEventListener("keydown", record);
      await userEvent.keyboard(`{${modifier}>}{ArrowRight}{/${modifier}}`);
      document.removeEventListener("keydown", record);
      expect(prevented).toBe(false);
      expect(document.activeElement).toBe(segments[0]);
    }
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("skips a disabled segment with the arrow keys", async () => {
    const { segments } = await render(<SegmentedControl label="View" items={[items[0]!, { ...items[1]!, disabled: true }, items[2]!]} />);
    await pressTab();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(segments[2]);
    expect(segments[2]!.getAttribute("aria-checked")).toBe("true");
  });

  it("tabs to the first enabled segment when the controlled value matches none and the first segment is disabled", async () => {
    const { segments } = await render(
      <SegmentedControl label="View" value="missing" onValueChange={() => {}} items={[{ ...items[0]!, disabled: true }, items[1]!, items[2]!]} />,
    );
    expect(segments.map((segment) => segment.tabIndex)).toEqual([-1, 0, -1]);
    await pressTab();
    expect(document.activeElement).toBe(segments[1]);
  });

  it("moves focus to the segment the app checks, so the ring and the thumb mark one segment", async () => {
    const theme = [
      { value: "system", label: "Match my computer" },
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ];
    const r = await render(
      <>
        <button type="button">Before</button>
        <SegmentedControl label="Theme" items={theme} value="system" onValueChange={() => {}} />
      </>,
    );
    r.host.querySelector("button")!.focus();
    await pressTab();
    expect(document.activeElement).toBe(r.segments[0]);
    // The setting changes elsewhere while the segment has focus.
    await r.rerender(
      <>
        <button type="button">Before</button>
        <SegmentedControl label="Theme" items={theme} value="light" onValueChange={() => {}} />
      </>,
    );
    expect(document.activeElement).toBe(r.segments[1]);
    expect(r.segments[1]!.matches(":focus-visible")).toBe(true);
    expect(r.segments[1]!.getAttribute("aria-checked")).toBe("true");
  });

  it("draws a focused segment the app left unchecked with a ring alone, its fill as at rest", async () => {
    const r = await render(<SegmentedControl label="View" items={items} value="grid" onValueChange={() => {}} />);
    const look = (segment: HTMLElement) => {
      const style = getComputedStyle(segment);
      return { background: style.backgroundColor, shadow: style.boxShadow, color: style.color };
    };
    const atRest = look(r.segments[0]!);
    r.segments[1]!.focus();
    // The app keeps "grid": focus is on List, unchecked.
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(r.segments[0]);
    expect(r.segments[0]!.getAttribute("aria-checked")).toBe("false");
    expect(getComputedStyle(r.segments[0]!).outlineStyle).toBe("solid");
    expect(look(r.segments[0]!)).toEqual(atRest);
  });

  it("leaves focus where the arrow keys put it when the app checks their earlier segment late", async () => {
    const changes: string[] = [];
    const r = await render(<SegmentedControl label="View" items={items} value="list" onValueChange={(next) => changes.push(next)} />);
    r.segments[0]!.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(changes).toEqual(["grid", "map"]);
    expect(document.activeElement).toBe(r.segments[2]);
    await r.rerender(<SegmentedControl label="View" items={items} value="grid" onValueChange={(next) => changes.push(next)} />);
    expect(document.activeElement).toBe(r.segments[2]);
  });

  it("follows a check from the app again once focus has left and come back", async () => {
    const r = await render(
      <>
        <button type="button">Before</button>
        <SegmentedControl label="View" items={items} value="list" onValueChange={() => {}} />
      </>,
    );
    r.segments[0]!.focus();
    // The app keeps "list" when the arrow key asks for "grid".
    await userEvent.keyboard("{ArrowRight}");
    r.host.querySelector("button")!.focus();
    await pressTab();
    expect(document.activeElement).toBe(r.segments[0]);
    await r.rerender(
      <>
        <button type="button">Before</button>
        <SegmentedControl label="View" items={items} value="grid" onValueChange={() => {}} />
      </>,
    );
    expect(document.activeElement).toBe(r.segments[1]);
  });

  it("leaves focus alone when it is outside the control, or no segment has the new value", async () => {
    const two = (first: string, second: string) => (
      <>
        <SegmentedControl label="View" items={items} value={first} onValueChange={() => {}} />
        <SegmentedControl label="Sort" items={items} value={second} onValueChange={() => {}} />
      </>
    );
    const r = await render(two("list", "list"));
    r.segments[0]!.focus();
    await r.rerender(two("list", "map"));
    expect(document.activeElement).toBe(r.segments[0]);
    await r.rerender(two("table", "map"));
    expect(document.activeElement).toBe(r.segments[0]);
    expect(warn).toHaveBeenCalled();
    r.segments[0]!.blur();
    await r.rerender(two("grid", "map"));
    expect(document.activeElement).toBe(document.body);
  });

  it("submits the checked value with a form when given a name", async () => {
    const { host, segments } = await render(
      <form>
        <SegmentedControl label="View" name="view" items={items} defaultValue="grid" />
      </form>,
    );
    const form = host.querySelector("form")!;
    expect(new FormData(form).get("view")).toBe("grid");
    await userEvent.click(segments[2]!);
    expect(new FormData(form).get("view")).toBe("map");
    const unnamed = await render(
      <form>
        <SegmentedControl label="View" items={items} />
      </form>,
    );
    expect([...new FormData(unnamed.host.querySelector("form")!).keys()]).toEqual([]);
    // With nothing checked, the name submits an empty value.
    const empty = await render(
      <form>
        <SegmentedControl label="View" name="view" items={items.map((item) => ({ ...item, disabled: true }))} />
      </form>,
    );
    expect(new FormData(empty.host.querySelector("form")!).get("view")).toBe("");
    // A disabled control submits nothing, as a disabled native control does.
    const disabled = await render(
      <form>
        <SegmentedControl label="View" name="view" items={items} defaultValue="grid" disabled />
      </form>,
    );
    expect([...new FormData(disabled.host.querySelector("form")!).keys()]).toEqual([]);
  });

  it("gives every segment the same width", async () => {
    const { segments } = await render(
      <SegmentedControl label="View" items={[{ value: "a", label: "A" }, { value: "b", label: "A much longer label" }]} />,
    );
    const [a, b] = segments.map((segment) => segment.getBoundingClientRect().width);
    expect(Math.abs(a! - b!)).toBeLessThan(1);
  });

  it("stretches to its container with fullWidth", async () => {
    const { root, host } = await render(<SegmentedControl label="View" items={items} fullWidth hideLabel />);
    const group = root.querySelector('[role="radiogroup"]')!;
    expect(Math.round(group.getBoundingClientRect().width)).toBe(Math.round(host.getBoundingClientRect().width - 48));
    expect(group.className.split(" ")).toContain("w-full");
  });

  it("leaves the group's own grid-flow columns without fullWidth", async () => {
    const { root } = await render(<SegmentedControl label="View" items={items} hideLabel />);
    const group = root.querySelector('[role="radiogroup"]')!;
    expect(group.className.split(" ")).not.toEqual(expect.arrayContaining(["w-full"]));
  });

  it("stretches its label across with fullWidth, and keeps it to its text without", async () => {
    const wide = await render(<SegmentedControl label="View" items={items} fullWidth />);
    const narrow = await render(<SegmentedControl label="View" items={items} />);
    const labelWidth = (root: HTMLElement) => root.firstElementChild!.getBoundingClientRect().width;
    expect(labelWidth(wide.root)).toBe(wide.root.getBoundingClientRect().width);
    expect(labelWidth(narrow.root)).toBeLessThan(narrow.root.getBoundingClientRect().width);
  });

  it("shows every label whole: equal segments when they fit, and a long label keeps its width when they don't", async () => {
    const theme = [
      { value: "system", label: "Match my computer" },
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ];
    const whole = (segments: HTMLElement[]) => segments.every((segment) => {
      const label = segment.querySelector<HTMLElement>("span:not([data-ouro-touch-target])")!;
      return label.scrollWidth <= label.clientWidth;
    });
    const widths = (segments: HTMLElement[]) => segments.map((segment) => Math.round(segment.getBoundingClientRect().width));
    const spills = () => warn.mock.calls.filter((call: unknown[]) => String(call[0]).includes("spill"));
    // The docs example at its default width: three short labels across 320px.
    const docs = await render(
      <div style={{ width: 320 }}>
        <SegmentedControl label="View" hideLabel fullWidth items={[{ value: "list", label: "List" }, { value: "grid", label: "Grid" }, { value: "calendar", label: "Calendar" }]} />
      </div>,
    );
    expect(whole(docs.segments)).toBe(true);
    expect(Math.max(...widths(docs.segments)) - Math.min(...widths(docs.segments))).toBeLessThanOrEqual(1);
    // At its own width, with room, every segment is as wide as the longest label.
    const own = await render(
      <div style={{ width: 640 }}>
        <SegmentedControl label="Theme" items={theme} defaultValue="light" />
      </div>,
    );
    expect(whole(own.segments)).toBe(true);
    expect(Math.max(...widths(own.segments)) - Math.min(...widths(own.segments))).toBeLessThanOrEqual(1);
    // Too narrow for three equal segments: the long label keeps its width, and the others share the rest equally.
    const tight = await render(
      <div style={{ width: 340 }}>
        <SegmentedControl label="Theme" hideLabel fullWidth items={theme} defaultValue="light" />
      </div>,
    );
    expect(whole(tight.segments)).toBe(true);
    const [long, light, dark] = widths(tight.segments);
    expect(long).toBeGreaterThan(light!);
    expect(Math.abs(light! - dark!)).toBeLessThanOrEqual(1);
    // The thumb sits under the pressed segment, whatever its width.
    await settled(tight.thumb);
    const [thumb, pressed] = [tight.thumb.getBoundingClientRect(), tight.segments[1]!.getBoundingClientRect()];
    expect(Math.abs(thumb.left - pressed.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(thumb.width - pressed.width)).toBeLessThanOrEqual(1);
    await userEvent.click(tight.segments[0]!);
    await settled(tight.thumb);
    const [moved, first] = [tight.thumb.getBoundingClientRect(), tight.segments[0]!.getBoundingClientRect()];
    expect(Math.abs(moved.left - first.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(moved.width - first.width)).toBeLessThanOrEqual(1);
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(spills()).toEqual([]);
  });

  it("ends the thumb's shadow at the track's edge, on a rounded corner", async () => {
    const r = await render(<SegmentedControl label="View" items={items} defaultValue="list" />);
    const track = r.thumb.parentElement!;
    const [, outset, corner] = /^inset\(-([\d.]+)px round ([\d.]+)px/.exec(getComputedStyle(r.thumb).clipPath) ?? [];
    expect(Number(outset)).toBeCloseTo(r.thumb.getBoundingClientRect().left - track.getBoundingClientRect().left, 1);
    expect(Number(corner)).toBeGreaterThan(0);
  });

  it("slides the thumb from the old segment's box: its offset and width ratio, set with no transition, once per change", async () => {
    const r = await render(<SegmentedControl label="View" items={items} />);
    const seen: { transform: string; transition: string }[] = [];
    Object.defineProperty(r.thumb, "offsetWidth", {
      configurable: true,
      get: () => (seen.push({ transform: matrix(r.thumb.style.transform), transition: r.thumb.style.transition }), 1),
    });
    const [a, b] = [r.segments[0]!, r.segments[2]!];
    await userEvent.click(b);
    expect(seen).toEqual([
      { transform: matrix(`translate(${a.offsetLeft - b.offsetLeft + (a.offsetWidth - b.offsetWidth) / 2}px, 0px) scaleX(${a.offsetWidth / b.offsetWidth})`), transition: "none" },
    ]);
    expect([r.thumb.style.transform, r.thumb.style.transition]).toEqual(["", ""]);
    await userEvent.click(b);
    expect(seen).toHaveLength(1);
  });

  it("measures nothing for a slide when it first appears", async () => {
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!.get!;
    let reads = 0;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-ouro-segment-thumb")) reads++;
      return width.call(this) as number;
    });
    const r = await render(<SegmentedControl label="View" items={items} value="grid" onValueChange={() => {}} />);
    expect(reads).toBe(0);
    await r.rerender(<SegmentedControl label="View" items={items} value="map" onValueChange={() => {}} />);
    expect(reads).toBe(1);
  });

  it("does not slide a thumb whose group has no width", async () => {
    const r = await render(<SegmentedControl label="View" items={items} value="grid" onValueChange={() => {}} />);
    let reads = 0;
    Object.defineProperty(r.thumb, "offsetWidth", { configurable: true, get: () => (reads++, 1) });
    r.host.style.display = "none";
    await r.rerender(<SegmentedControl label="View" items={items} value="map" onValueChange={() => {}} />);
    expect(reads).toBe(0);
  });

  it("adds a form field only when it has a name", async () => {
    const r = await render(<SegmentedControl label="View" items={items} />);
    expect(r.root.querySelector("input")).toBeNull();
    await r.rerender(<SegmentedControl label="View" name="view" items={items} />);
    expect(r.root.querySelector<HTMLInputElement>('input[name="view"]')!.value).toBe("list");
  });

  describe("when the app takes away the segment the control chose itself", () => {
    const [list, grid, map] = [items[0]!, items[1]!, items[2]!];
    const setup = async (start: SegmentedControlProps["items"], extra: Partial<SegmentedControlProps> = {}) => {
      const onValueChange = vi.fn();
      const ui = (shown: SegmentedControlProps["items"]) => (
        <StrictMode>
          <form>
            <SegmentedControl label="View" name="view" items={shown} onValueChange={onValueChange} {...extra} />
          </form>
        </StrictMode>
      );
      const r = await render(ui(start));
      return {
        ...r,
        onValueChange,
        show: (shown: SegmentedControlProps["items"]) => r.rerender(ui(shown)),
        checked: () => Array.from(r.host.querySelectorAll('[aria-checked="true"]'), (segment) => segment.textContent),
        submits: () => new FormData(r.host.querySelector("form")!).get("view"),
      };
    };

    it("chooses the first enabled segment, submits it and tells the app once", async () => {
      const r = await setup(items, { defaultValue: "map" });
      await r.show([{ ...list, disabled: true }, grid]);
      expect(r.checked()).toEqual([grid.label]);
      expect(r.submits()).toBe("grid");
      expect(getComputedStyle(r.thumb).opacity).toBe("1");
      expect(r.onValueChange.mock.calls).toEqual([["grid"]]);
      // The default was there at first, so nothing says it matches no item.
      expect(warn).not.toHaveBeenCalled();
    });

    it("replaces a choice the person made, and a choice made for them", async () => {
      const r = await setup(items);
      await userEvent.click(r.segments[2]!);
      await r.show([list, grid]);
      expect(r.checked()).toEqual([list.label]);
      await r.show([grid]);
      expect(r.checked()).toEqual([grid.label]);
      expect(r.onValueChange.mock.calls).toEqual([["map"], ["list"], ["grid"]]);
    });

    it("replaces a choice whose segment the app takes away as it is pressed", async () => {
      const onValueChange = vi.fn();
      function Page() {
        const [shown, setShown] = useState<SegmentedControlProps["items"]>(items);
        return (
          <SegmentedControl
            label="View"
            items={shown}
            onValueChange={(next) => {
              onValueChange(next);
              if (next === "map") setShown([list, grid]);
            }}
          />
        );
      }
      const r = await render(<Page />);
      await userEvent.click(r.segments[2]!);
      expect(r.segments).toHaveLength(2);
      expect(r.root.querySelector('[aria-checked="true"]')?.textContent).toBe("List");
      expect(onValueChange.mock.calls).toEqual([["map"], ["list"]]);
    });

    it("keeps the new choice when the old segment comes back", async () => {
      const r = await setup(items, { defaultValue: "map" });
      await r.show([list, grid]);
      await r.show(items);
      expect(r.checked()).toEqual([list.label]);
      expect(r.submits()).toBe("list");
      expect(r.onValueChange.mock.calls).toEqual([["list"]]);
    });

    it("chooses nothing and submits nothing stale until a segment can be chosen", async () => {
      const r = await setup(items, { defaultValue: "map" });
      await r.show([]);
      expect(r.submits()).toBe("");
      await r.show([{ ...list, disabled: true }]);
      expect(r.checked()).toEqual([]);
      expect(r.submits()).toBe("");
      expect(r.onValueChange).not.toHaveBeenCalled();
      await r.show([{ ...list, disabled: true }, grid]);
      expect(r.checked()).toEqual([grid.label]);
      expect(r.onValueChange.mock.calls).toEqual([["grid"]]);
    });

    it("keeps its choice while the segments reload", async () => {
      const r = await setup(items, { defaultValue: "map" });
      await r.show([]);
      await r.show(items);
      expect(r.checked()).toEqual([map.label]);
      expect(r.submits()).toBe("map");
      expect(r.onValueChange).not.toHaveBeenCalled();
    });

    it("waits for a default whose segment arrives later, then replaces it once it goes", async () => {
      const r = await setup([list, grid], { defaultValue: "map" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(r.checked()).toEqual([]);
      expect(r.submits()).toBe("");
      await r.show(items);
      expect(r.checked()).toEqual([map.label]);
      expect(r.onValueChange).not.toHaveBeenCalled();
      await r.show([list, grid]);
      expect(r.checked()).toEqual([list.label]);
      expect(r.onValueChange.mock.calls).toEqual([["list"]]);
    });

    it("waits for a default that starts with no segments, telling the app nothing when it comes", async () => {
      const r = await setup([], { defaultValue: "map" });
      await r.show([list, grid]);
      expect(r.checked()).toEqual([]);
      await r.show(items);
      expect(r.checked()).toEqual([map.label]);
      expect(r.onValueChange).not.toHaveBeenCalled();
    });

    const why = "Pick a recipe first";
    it("passes over segments that are off with a reason, and waits when all are", async () => {
      const r = await setup([{ ...list, disabledReason: why }, grid, map], { defaultValue: "map" });
      await r.show([{ ...list, disabledReason: why }, grid]);
      expect(r.checked()).toEqual([grid.label]);
      expect(r.submits()).toBe("grid");
      await r.show([{ ...list, disabledReason: why }]);
      // Off with a reason, it stays reachable by Tab, so the reason can be read.
      expect(r.host.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      expect(r.host.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
      expect(r.submits()).toBe("");
      expect(r.onValueChange.mock.calls).toEqual([["grid"]]);
      await r.show([{ ...list, disabledReason: "" }]);
      expect(r.checked()).toEqual([list.label]);
      expect(r.onValueChange.mock.calls).toEqual([["grid"], ["list"]]);
    });

    it("starts on the first segment that can be pressed, telling the app nothing", async () => {
      const r = await setup([{ ...list, disabledReason: why }, { ...grid, disabled: true }, map]);
      expect(r.checked()).toEqual([map.label]);
      expect(r.submits()).toBe("map");
      expect(r.onValueChange).not.toHaveBeenCalled();
    });

    it.each([
      ["no segments", []],
      ["every segment off", [{ ...list, disabled: true }, { ...grid, disabled: true }]],
    ])("chooses once one can be pressed when it starts with %s", async (_name, start) => {
      const r = await setup(start);
      expect(r.checked()).toEqual([]);
      await r.show([list, grid]);
      expect(r.checked()).toEqual([list.label]);
      expect(r.submits()).toBe("list");
      // The thumb fades in.
      await expect.poll(() => getComputedStyle(r.thumb).opacity).toBe("1");
      expect(r.onValueChange.mock.calls).toEqual([["list"]]);
    });

    // A layout effect presses Map in the commit itself, before the browser or a passive effect gets a turn: one placed
    // after the control runs once the control's own layout effects have, and one before it runs ahead of them.
    it.each([
      ["a plain rerender", "after", items, undefined, [["map"]]],
      ["the app moving value itself", "after", items, "grid", [["map"]]],
      ["the chosen segment going away", "after", items.slice(1), undefined, [["grid"], ["map"]]],
      ["the chosen segment going away, ahead of its report,", "before", items.slice(1), undefined, [["map"]]],
    ])("reports a press right after %s once, with no older choice after it", async (_name, place, shown, value, calls) => {
      const onValueChange = vi.fn();
      function Press({ now }: { now: boolean }) {
        useLayoutEffect(() => {
          if (now) Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]')).find((segment) => segment.textContent === "Map")!.click();
        }, [now]);
        return null;
      }
      const ui = (changed: boolean) => (
        <div>
          {place === "before" && <Press now={changed} />}
          <SegmentedControl
            label="View"
            items={changed ? shown : items}
            value={value && (changed ? value : "list")}
            onValueChange={onValueChange}
          />
          {place === "after" && <Press now={changed} />}
        </div>
      );
      const r = await render(ui(false));
      await act(async () => startTransition(() => roots.at(-1)!.render(ui(true))));
      expect(onValueChange.mock.calls).toEqual(calls);
      if (!value) expect(r.root.querySelector('[aria-checked="true"]')!.textContent).toBe("Map");
    });

    it("moves focus to the new choice even when the person had been on it before", async () => {
      const r = await setup([list, grid, { ...map, disabledReason: why }], { defaultValue: "grid" });
      r.segments[1]!.focus();
      await userEvent.keyboard("{ArrowLeft}{ArrowRight}{ArrowRight}");
      expect(document.activeElement).toBe(r.segments[2]);
      r.onValueChange.mockClear();
      await r.show([list, { ...map, disabledReason: why }]);
      expect(r.checked()).toEqual([list.label]);
      expect(document.activeElement).toBe(r.segments[0]);
      expect(r.onValueChange.mock.calls).toEqual([["list"]]);
    });

    it.each([
      ["in the same commit", false],
      ["one commit earlier", true],
    ])("keeps focus where the latest key put it when the old segment goes %s as the app's late answer", async (_name, first) => {
      const onValueChange = vi.fn();
      const ui = (shown: typeof items, value: string) => <SegmentedControl label="View" items={shown} value={value} onValueChange={onValueChange} />;
      const r = await render(ui(items, "list"));
      r.segments[0]!.focus();
      await userEvent.keyboard("{ArrowRight}{ArrowRight}");
      if (first) await r.rerender(ui([grid, map], "list"));
      await r.rerender(ui([grid, map], "grid"));
      expect(document.activeElement!.textContent).toBe("Map");
      await r.rerender(ui([grid, map], "map"));
      expect(document.activeElement!.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement!.textContent).toBe("Map");
      expect(onValueChange.mock.calls).toEqual([["grid"], ["map"]]);
    });

    it("moves focus to the app's new choice even when the person had been on it before", async () => {
      function Page({ shown, forced }: { shown: SegmentedControlProps["items"]; forced?: string }) {
        const [value, setValue] = useState("grid");
        return <SegmentedControl label="View" items={shown} value={forced ?? value} onValueChange={setValue} />;
      }
      const off = { ...map, disabledReason: why };
      const r = await render(<Page shown={[list, grid, off]} />);
      r.segments[1]!.focus();
      await userEvent.keyboard("{ArrowLeft}{ArrowRight}{ArrowRight}");
      expect(document.activeElement).toBe(r.segments[2]);
      await r.rerender(<Page shown={[list, off]} forced="list" />);
      expect(document.activeElement).toBe(r.segments[0]);
    });

    it("keeps focus through late answers when the same keys are asked for twice", async () => {
      const ui = (value: string) => <SegmentedControl label="View" items={items} value={value} onValueChange={() => {}} />;
      const r = await render(ui("list"));
      r.segments[0]!.focus();
      await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}{ArrowRight}");
      for (const value of ["grid", "map", "grid", "map"]) {
        await r.rerender(ui(value));
        expect(document.activeElement).toBe(r.segments[2]);
      }
    });

    it.each([
      ["refused", "grid", "{ArrowRight}", ["list", "map"], [["map"]]],
      ["asked for twice", "list", "{ArrowRight}{ArrowLeft}{ArrowRight}", ["grid", "list", "grid"], [["grid"], ["grid"]]],
    ])("follows the app's own checks after a segment was %s", async (_name, start, keys, checks, calls) => {
      const onValueChange = vi.fn();
      const ui = (value: string) => <SegmentedControl label="View" items={items} value={value} onValueChange={onValueChange} />;
      const r = await render(ui(start));
      r.segments.find((segment) => segment.getAttribute("aria-checked") === "true")!.focus();
      await userEvent.keyboard(keys);
      for (const value of checks) {
        await r.rerender(ui(value));
        expect(document.activeElement!.getAttribute("aria-checked")).toBe("true");
      }
      expect(onValueChange.mock.calls).toEqual(calls);
    });

    it("leaves the choice to an app that passes value", async () => {
      const r = await setup(items, { value: "map", defaultValue: "map" });
      await r.show([list, grid]);
      expect(r.checked()).toEqual([]);
      expect(r.submits()).toBe("");
      expect(r.onValueChange).not.toHaveBeenCalled();
    });
  });

  describe("when the app changes the segments", () => {
    const [list, grid, map] = [items[0]!, items[1]!, items[2]!];
    const control = (shown: typeof items, value: string) => (
      <SegmentedControl label="View" items={shown} value={value} onValueChange={() => {}} />
    );
    // A slide sets its starting transform, then reads the thumb's width.
    const slidesOf = (thumb: HTMLElement) => {
      const slides: string[] = [];
      Object.defineProperty(thumb, "offsetWidth", {
        configurable: true,
        get: () => {
          if (thumb.style.transform) slides.push(matrix(thumb.style.transform));
          return 1;
        },
      });
      return slides;
    };
    const expectThumbOn = async (thumb: HTMLElement, name: string) => {
      const checked = thumb.parentElement!.querySelector('[aria-checked="true"]')!;
      expect(checked.textContent).toContain(name);
      expect(getComputedStyle(thumb).opacity).toBe("1");
      expect(Math.abs(thumb.getBoundingClientRect().left - checked.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
    };

    it("puts the thumb on the new choice without a slide when the chosen segment goes away", async () => {
      const r = await render(control(items, "map"));
      const slides = slidesOf(r.thumb);
      await r.rerender(control([list, grid], "list"));
      expect(slides).toEqual([]);
      await expectThumbOn(r.thumb, "List");
    });

    it("does not slide from a segment that took the old choice's place", async () => {
      const r = await render(control(items, "list"));
      const slides = slidesOf(r.thumb);
      await r.rerender(control([grid, map], "map"));
      expect(slides).toEqual([]);
      await expectThumbOn(r.thumb, "Map");
    });

    it("keeps the thumb on the same choice without a slide when another segment goes away", async () => {
      const r = await render(control(items, "map"));
      const slides = slidesOf(r.thumb);
      await r.rerender(control([grid, map], "map"));
      expect(slides).toEqual([]);
      await expectThumbOn(r.thumb, "Map");
    });

    it("slides from where the old choice is now when the segments are reordered first", async () => {
      const r = await render(control(items, "grid"));
      const slides = slidesOf(r.thumb);
      await r.rerender(control([list, map, grid], "grid"));
      expect(slides).toEqual([]);
      await r.rerender(control([list, map, grid], "list"));
      const { segments } = r;
      const [a, b] = [segments[2]!, segments[0]!];
      expect(a.offsetLeft).toBeGreaterThan(b.offsetLeft);
      expect(slides).toEqual([
        matrix(`translate(${a.offsetLeft - b.offsetLeft + (a.offsetWidth - b.offsetWidth) / 2}px, 0px) scaleX(${a.offsetWidth / b.offsetWidth})`),
      ]);
    });

    const slideOf = (thumb: HTMLElement) =>
      thumb.getAnimations().find((animation) => (animation as CSSTransition).transitionProperty === "transform");

    it.each([
      ["the chosen segment goes away", "list", "map", [list, grid], "list", "List"],
      ["the segment it left goes away", "list", "grid", [grid, map], "grid", "Grid"],
      ["a segment between goes away", "list", "map", [list, map], "map", "Map"],
      ["the segments are reordered", "list", "grid", [grid, map, list], "grid", "Grid"],
    ])("ends a slide under way when %s", async (_, first, second, left, value, name) => {
      const r = await render(control(items, first));
      r.host.style.setProperty("--ouro-duration-base", "10s");
      await r.rerender(control(items, second));
      const slide = slideOf(r.thumb);
      expect(slide?.playState).toBe("running");
      await r.rerender(control(left, value));
      expect(slide!.playState).toBe("idle");
      await expectThumbOn(r.thumb, name);
    });

    it("lets a slide run on when the segments are only made again", async () => {
      const r = await render(control(items, "list"));
      r.host.style.setProperty("--ouro-duration-base", "10s");
      await r.rerender(control(items, "map"));
      const slide = slideOf(r.thumb);
      expect(slide?.playState).toBe("running");
      await r.rerender(control(items.map((item) => ({ ...item })), "map"));
      expect(slideOf(r.thumb)).toBe(slide);
      expect(slide!.playState).toBe("running");
    });

    it.each(["ltr", "rtl"])("ends a slide measured on one row once a new choice wraps the segments: %s", async (dir) => {
      const page = (shown: typeof items, value: string) => <div dir={dir}>{control(shown, value)}</div>;
      const r = await render(page([list, grid], "list"));
      const group = r.thumb.parentElement!;
      r.root.style.width = `${group.offsetWidth + 4}px`;
      r.host.style.setProperty("--ouro-duration-base", "10s");
      await r.rerender(page(items, "map"));
      await expect.poll(() => r.segments[2]!.offsetTop).toBeGreaterThan(r.segments[0]!.offsetTop);
      expect(slideOf(r.thumb)).toBeUndefined();
      await expectThumbOn(r.thumb, "Map");
    });

    describe("while one has focus", () => {
      const focusable = (shown: SegmentedControlProps["items"], value: string, onValueChange: (next: string) => void) => (
        <>
          <button type="button">Before</button>
          <SegmentedControl label="View" items={shown} value={value} onValueChange={onValueChange} />
        </>
      );

      it("moves focus to the new choice when the focused segment goes away, and the arrow keys go on from it", async () => {
        const changes: string[] = [];
        const change = (next: string) => changes.push(next);
        const r = await render(focusable(items, "map", change));
        r.segments[2]!.focus();
        await r.rerender(focusable([list, grid], "list", change));
        expect(document.activeElement).toBe(r.segments[0]);
        expect(changes).toEqual([]);
        await userEvent.keyboard("{ArrowRight}");
        expect(changes).toEqual(["grid"]);
      });

      it("moves focus to the new choice when the focused segment goes away while the window is in the back", async () => {
        const r = await render(focusable(items, "map", () => {}));
        const segment = r.segments[2]!;
        segment.focus();
        // What a window that goes to the back sends: the segment stays the page's active element.
        await act(async () => void segment.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
        expect(document.activeElement).toBe(segment);
        await r.rerender(focusable([list, grid], "list", () => {}));
        expect(document.activeElement).toBe(r.segments[0]);
      });

      it.each([
        ["the new choice goes away too", [list, grid], [grid], "grid"],
        ["the choice changed first", items, [grid, map], "grid"],
      ])("keeps focus on the choice through changes while the window is in the back: %s", async (_, first, second, value) => {
        const changes: string[] = [];
        const change = (next: string) => changes.push(next);
        const r = await render(focusable(items, "map", change));
        const segment = r.segments[2]!;
        segment.focus();
        await act(async () => void segment.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
        // A window in the back moves the page's active element without an event.
        const silence = (event: Event) => event.stopPropagation();
        window.addEventListener("focusin", silence, true);
        window.addEventListener("focusout", silence, true);
        try {
          await r.rerender(focusable(first, "list", change));
          expect(document.activeElement).toBe(r.segments[0]);
          await r.rerender(focusable(second, value, change));
          expect(document.activeElement).toBe(r.segments[0]);
        } finally {
          window.removeEventListener("focusin", silence, true);
          window.removeEventListener("focusout", silence, true);
        }
        expect(changes).toEqual([]);
      });

      describe("inside a shadow root", () => {
        const renderInside = async () => {
          const host = document.createElement("div");
          document.body.append(host);
          mounted.push(host);
          const shadow = host.attachShadow({ mode: "open" });
          const inside = shadow.appendChild(document.createElement("div"));
          const root = createRoot(inside);
          roots.push(root);
          const changes: string[] = [];
          const show = (shown: typeof items, value: string) => act(async () => root.render(focusable(shown, value, (next) => changes.push(next))));
          await show(items, "map");
          const segment = (at: number) => inside.querySelectorAll<HTMLElement>("[data-ouro-segment]")[at]!;
          return { shadow, inside, changes, show, segment };
        };

        it.each([false, true])("moves focus to the new choice after a rerender, with the window in the back: %s", async (back) => {
          const { shadow, changes, show, segment } = await renderInside();
          const map = segment(2);
          map.focus();
          if (back) await act(async () => void map.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true })));
          await show(items, "map");
          expect(shadow.activeElement).toBe(map);
          await show([list, grid], "list");
          expect(shadow.activeElement).toBe(segment(0));
          expect(changes).toEqual([]);
        });

        it("moves focus with the choice, and leaves it on another element there", async () => {
          const { shadow, inside, show, segment } = await renderInside();
          segment(2).focus();
          await show(items, "grid");
          expect(shadow.activeElement).toBe(segment(1));
          const outside = inside.querySelector("button")!;
          outside.focus();
          await show([list, map], "list");
          expect(shadow.activeElement).toBe(outside);
        });
      });

      it("moves focus to the segment Tab reaches while none is chosen, then to the choice, though it was pressed before", async () => {
        const r = await render(focusable(items, "map", () => {}));
        await userEvent.click(r.segments[1]!);
        r.segments[2]!.focus();
        await r.rerender(focusable([list, grid], "map", () => {}));
        expect(document.activeElement).toBe(r.segments[0]);
        await r.rerender(focusable([list, grid], "grid", () => {}));
        expect(document.activeElement).toBe(r.segments[1]);
        expect(warn).toHaveBeenCalled();
      });

      it("chooses nothing by moving focus, even after an arrow key that moved nowhere", async () => {
        const changes: string[] = [];
        const change = (next: string) => changes.push(next);
        const r = await render(focusable([{ ...list, disabled: true }, { ...grid, disabled: true }, map], "map", change));
        r.segments[2]!.focus();
        await userEvent.keyboard("{ArrowRight}");
        await r.rerender(focusable([list, grid], "map", change));
        expect(document.activeElement).toBe(r.segments[0]);
        expect(changes).toEqual([]);
      });

      it("leaves focus alone when it had left before the segment went, or the app has put it elsewhere", async () => {
        const r = await render(focusable(items, "map", () => {}));
        const outside = r.host.querySelector("button")!;
        r.segments[2]!.focus();
        r.segments[2]!.blur();
        await r.rerender(focusable([list, grid], "list", () => {}));
        expect(document.activeElement).toBe(document.body);
        r.segments[1]!.focus();
        const moveOn = (element: HTMLElement | null) => {
          if (element) outside.focus();
        };
        await r.rerender(
          <>
            <button type="button">Before</button>
            <SegmentedControl label="View" items={[list]} value="list" onValueChange={() => {}} />
            <span ref={moveOn} />
          </>,
        );
        expect(document.activeElement).toBe(outside);
      });

      it("puts focus nowhere when no segment is left", async () => {
        const r = await render(focusable(items, "map", () => {}));
        r.segments[2]!.focus();
        await r.rerender(focusable([], "map", () => {}));
        expect(document.activeElement).toBe(document.body);
        expect(warn).toHaveBeenCalled();
      });
    });
  });

  it("slides the thumb under the pressed segment with a transition", async () => {
    const r = await render(<SegmentedControl label="View" items={items} />);
    const thumb = r.thumb;
    const offset = (segment: HTMLElement) => Math.round(thumb.getBoundingClientRect().left - segment.getBoundingClientRect().left) + 0;
    // Within a pixel: the thumb's width is a fraction of the track, and WebKit rounds it.
    expect(Math.abs(offset(r.segments[0]!))).toBeLessThanOrEqual(1);
    // The thumb slides as a transform, which the GPU draws, never as layout.
    let slideStarted = false;
    const record = (event: TransitionEvent) => {
      if (event.target === thumb && event.propertyName === "transform") slideStarted = true;
    };
    thumb.addEventListener("transitionrun", record);
    try {
      await userEvent.click(r.segments[2]!);
      await settled(thumb);
      await expect.poll(() => slideStarted).toBe(true);
    } finally {
      thumb.removeEventListener("transitionrun", record);
    }
    await settled(thumb);
    expect(Math.abs(offset(r.segments[2]!))).toBeLessThanOrEqual(1);
    expect(Math.abs(thumb.getBoundingClientRect().width - r.segments[2]!.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  });

  it.each(["ltr", "rtl"])("starts the slide with the thumb exactly over the old segment: %s", async (dir) => {
    const r = await render(
      <div dir={dir}>
        <SegmentedControl label="View" items={[{ value: "a", label: "A" }, { value: "b", label: "A much longer label" }]} fullWidth />
      </div>,
    );
    let start: DOMRect | undefined;
    Object.defineProperty(r.thumb, "offsetWidth", { configurable: true, get: () => ((start = r.thumb.getBoundingClientRect()), 1) });
    // Unequal, so the thumb changes width on the way.
    r.segments[1]!.style.flexGrow = "3";
    const old = r.segments[0]!.getBoundingClientRect();
    expect(old.width).toBeLessThan(r.segments[1]!.getBoundingClientRect().width - 20);
    await act(async () => r.segments[1]!.click());
    expect(Math.abs(start!.left - old.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(start!.right - old.right)).toBeLessThanOrEqual(1);
  });

  it("puts the thumb under the pressed segment in a right-to-left page, where the first segment is on the right", async () => {
    const r = await render(
      <div dir="rtl">
        <SegmentedControl label="View" items={items} defaultValue="grid" />
      </div>,
    );
    await settled(r.thumb);
    const [first, second] = [r.segments[0]!.getBoundingClientRect(), r.segments[1]!.getBoundingClientRect()];
    expect(first.left).toBeGreaterThan(second.left);
    expect(Math.abs(r.thumb.getBoundingClientRect().left - second.left)).toBeLessThanOrEqual(1);
    await userEvent.click(r.segments[0]!);
    await settled(r.thumb);
    expect(Math.abs(r.thumb.getBoundingClientRect().left - r.segments[0]!.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
  });

  it("keeps its edge and shows the pressed segment under forced colours", async () => {
    await commands.emulateMedia({ forcedColors: "active" });
    try {
      const r = await render(<SegmentedControl label="View" items={items} defaultValue="grid" />);
      const group = r.segments[0]!.parentElement!;
      // Forced colours drop the track's and the thumb's fills, so the track draws a border and the
      // thumb and pressed segment take the system's Highlight pair.
      expect(parseFloat(getComputedStyle(group).borderTopWidth)).toBeGreaterThan(0);
      expect(getComputedStyle(group).borderTopStyle).toBe("solid");
      expect(getComputedStyle(r.segments[1]!).color).not.toBe(getComputedStyle(r.segments[0]!).color);
      expect(getComputedStyle(r.thumb).backgroundColor).not.toBe(getComputedStyle(group).backgroundColor);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("draws the pressed label in HighlightText under forced colours at rest, not the thumb's own colour", async () => {
    try {
      const r = await render(<SegmentedControl label="View" items={items} defaultValue="grid" />);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const { backgroundColor: highlight, color: highlightText } = getComputedStyle(probe);
      probe.remove();
      await settled(r.root);
      const pressed = r.segments[1]!;
      // Without forced-color-adjust: none, the browser's own override can draw the pressed label
      // the same colour as the thumb behind it (both forced to the page's foreground), reading as
      // black on black instead of HighlightText on Highlight.
      expect(getComputedStyle(pressed).color).toBe(highlightText);
      expect(getComputedStyle(pressed).color).not.toBe(getComputedStyle(r.thumb).backgroundColor);
      expect(getComputedStyle(r.thumb).backgroundColor).toBe(highlight);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("keeps HighlightText on the pressed segment under forced colours while the pointer rests on it", async () => {
    try {
      const r = await render(<SegmentedControl label="View" items={items} defaultValue="grid" />);
      const pressed = r.segments[1]!;
      expect(pressed.hasAttribute("data-pressed")).toBe(true);
      // The pointer rests on the pressed segment, as one a test or a person leaves there does.
      await userEvent.hover(pressed);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      // The system colours a contrast theme gives a selection, set on a probe for comparison.
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const { backgroundColor: highlight, color: highlightText } = getComputedStyle(probe);
      probe.remove();
      expect(pressed.matches(":hover")).toBe(true);
      await settled(r.root);
      expect(getComputedStyle(pressed).color).toBe(highlightText);
      expect(getComputedStyle(r.thumb).backgroundColor).toBe(highlight);
    } finally {
      await userEvent.hover(document.documentElement, { position: { x: -8, y: -8 }, force: true });
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("keeps the thumb Highlight and the pressed label readable under forced colours in the dark theme", async () => {
    document.documentElement.classList.add("dark");
    try {
      const r = await render(<SegmentedControl label="View" items={items} defaultValue="grid" />);
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "background-color: Highlight; color: HighlightText";
      const { backgroundColor: highlight } = getComputedStyle(probe);
      probe.remove();
      await settled(r.root);
      const pressed = r.segments[1]!;
      const thumbStyle = getComputedStyle(r.thumb);
      expect(thumbStyle.backgroundColor).toBe(highlight);
      // The label's colour must differ from the thumb behind it, or it is unreadable.
      expect(getComputedStyle(pressed).color).not.toBe(thumbStyle.backgroundColor);
    } finally {
      document.documentElement.classList.remove("dark");
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("slides the thumb on the ease-out token, and moves it at once on an arrow key", async () => {
    const r = await render(<SegmentedControl label="View" items={items} />);
    const style = () => getComputedStyle(r.thumb);
    expect(style().transitionProperty).toBe("transform, opacity");
    expect(style().transitionDuration).toBe("0.2s, 0.15s");
    expect(style().transitionTimingFunction).toBe("cubic-bezier(0.23, 1, 0.32, 1), ease");
    r.segments[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(r.thumb.parentElement!.hasAttribute("data-ouro-keyboard")).toBe(true);
    expect(style().transitionProperty).toBe("none");
    await userEvent.click(r.segments[2]!);
    expect(r.thumb.parentElement!.hasAttribute("data-ouro-keyboard")).toBe(false);
    expect(style().transitionProperty).toBe("transform, opacity");
  });

  it("moves the thumb without a transition under reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const { thumb } = await render(<SegmentedControl label="View" items={items} />);
    expect(getComputedStyle(thumb).transitionProperty).not.toMatch(/translate|transform|inset|left|right/);
  });

  it("hides the thumb when no item has the value", async () => {
    const props = { label: "View", items, value: "table" } as SegmentedControlProps;
    const { thumb } = await render(<SegmentedControl {...props} />);
    expect(getComputedStyle(thumb).opacity).toBe("0");
  });

  it("disables one segment, or the whole control", async () => {
    const { segments, rerender } = await render(
      <SegmentedControl label="View" items={[items[0]!, { ...items[1]!, disabled: true }, items[2]!]} />,
    );
    expect(segments[1]!.disabled).toBe(true);
    expect(segments[1]!.parentElement!.hasAttribute("data-disabled")).toBe(false);
    await rerender(<SegmentedControl label="View" items={items} disabled />);
    expect(segments.every((segment) => segment.disabled)).toBe(true);
    expect(segments[0]!.parentElement!.getAttribute("data-disabled")).toBe("");
  });

  it("lets app layout classes win", async () => {
    const { root } = await render(<SegmentedControl label="View" items={items} className="mt-4" />);
    expect(getComputedStyle(root).marginTop).toBe("16px");
  });

  it("forwards a ref to the group", async () => {
    let element: HTMLDivElement | null = null;
    await render(<SegmentedControl label="View" items={items} ref={(node) => void (element = node)} />);
    expect(element!.getAttribute("role")).toBe("radiogroup");
  });

  it("keeps the label id and pressed state in server HTML and hydrates without a mismatch", async () => {
    const node = <SegmentedControl label="View" items={items} defaultValue="grid" />;
    const html = renderToString(node);
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    mounted.push(host);
    const group = host.querySelector('[role="radiogroup"]')!;
    const labelId = group.getAttribute("aria-labelledby")!;
    expect(host.querySelector(`[id="${labelId}"]`)!.textContent).toBe("View");
    expect(host.querySelector('[aria-checked="true"]')!.textContent).toBe("Grid");
    const recoverable = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    await userEvent.click(host.querySelectorAll<HTMLElement>("[data-ouro-segment]")[2]!);
    expect(host.querySelector('[aria-checked="true"]')!.textContent).toBe("Map");
  });
});

/** The four units of a recipe, in a phone's width (less a page's 16px at each side) at twice the usual text size. */
const units = ["Original", "Metric", "US", "Imperial"].map((label) => ({ value: label.toLowerCase(), label }));

describe("SegmentedControl on a phone at twice the text size", () => {
  beforeEach(() => void (document.documentElement.style.fontSize = "32px"));
  afterEach(() => void document.documentElement.style.removeProperty("font-size"));

  const twoFrames = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const rows = (segments: HTMLElement[]) => [...new Set(segments.map((segment) => Math.round(segment.getBoundingClientRect().top)))];
  const under = (thumb: HTMLElement, segment: HTMLElement) => {
    const [a, b] = [thumb.getBoundingClientRect(), segment.getBoundingClientRect()];
    for (const side of ["left", "top", "right", "bottom"] as const) expect(Math.abs(a[side] - b[side]), side).toBeLessThanOrEqual(1);
  };

  const phones = [320, 360, 375, 390].flatMap((width) => [
    { width, fullWidth: true },
    { width, fullWidth: false },
  ]);
  it.each(phones)("wraps its segments onto more rows at $width px, each whole and about as tall as before: fullWidth $fullWidth", async ({ width, fullWidth }) => {
    const oneRow = await render(<SegmentedControl label="View" hideLabel items={items.slice(0, 1)} />);
    const height = oneRow.segments[0]!.getBoundingClientRect().height;
    const r = await render(
      <div style={{ width: width - 32 }}>
        <SegmentedControl label="Units" hideLabel fullWidth={fullWidth} items={units} />
      </div>,
    );
    await expect.poll(() => rows(r.segments).length).toBeGreaterThan(1);
    const room = r.root.getBoundingClientRect();
    expect(r.root.scrollWidth).toBeLessThanOrEqual(r.root.clientWidth);
    for (const segment of r.segments) {
      const box = segment.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(room.left);
      expect(box.right).toBeLessThanOrEqual(room.right);
      expect(box.height).toBeGreaterThanOrEqual(height * 0.9);
      const label = segment.querySelector<HTMLElement>('[data-slot="segmented-control-label"]')!;
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    }
    under(r.thumb, r.segments[0]!);
    await twoFrames();
    // Wrapped, nothing spills, so development has nothing to say.
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["ltr", "rtl"])("slides the thumb to a segment on another row, and moves it at once on an arrow key: %s", async (dir) => {
    const r = await render(
      <div dir={dir} style={{ width: 358 }}>
        <SegmentedControl label="Units" hideLabel fullWidth items={units} />
      </div>,
    );
    // Its first measurement puts the still thumb in place again, which is no slide.
    await twoFrames();
    const seen: string[] = [];
    Object.defineProperty(r.thumb, "offsetWidth", { configurable: true, get: () => (seen.push(matrix(r.thumb.style.transform)), 1) });
    const [first, last] = [r.segments[0]!, r.segments[3]!];
    await expect.poll(() => last.offsetTop).toBeGreaterThan(first.offsetTop);
    await userEvent.click(last);
    expect(seen).toEqual([
      matrix(`translate(${first.offsetLeft - last.offsetLeft + (first.offsetWidth - last.offsetWidth) / 2}px, ${first.offsetTop - last.offsetTop}px) scaleX(${first.offsetWidth / last.offsetWidth})`),
    ]);
    await settled(r.thumb);
    under(r.thumb, last);
    // The arrow keys go through the segments in order, over the ends of the rows.
    await userEvent.keyboard(dir === "rtl" ? "{ArrowLeft}" : "{ArrowRight}");
    expect(document.activeElement).toBe(first);
    expect(r.thumb.getAnimations()).toEqual([]);
    under(r.thumb, first);
  });

  it("is wrapped, with its thumb in place, in server HTML with fullWidth", async () => {
    const host = document.createElement("div");
    host.style.width = "358px";
    host.innerHTML = renderToString(<SegmentedControl label="Units" hideLabel fullWidth items={units} defaultValue="imperial" />);
    document.body.append(host);
    mounted.push(host);
    const segments = [...host.querySelectorAll<HTMLElement>("[data-ouro-segment]")];
    expect(rows(segments).length).toBeGreaterThan(1);
    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
    under(host.querySelector<HTMLElement>("[data-ouro-segment-thumb]")!, segments[3]!);
  });

  it("goes back to one row of equal segments when it gets the room", async () => {
    const ui = (width: number) => (
      <div style={{ width }}>
        <SegmentedControl label="Units" hideLabel items={units} />
      </div>
    );
    const r = await render(ui(358));
    await expect.poll(() => rows(r.segments).length).toBeGreaterThan(1);
    await r.rerender(ui(900));
    await expect.poll(() => rows(r.segments).length).toBe(1);
    await expect.poll(() => {
      const widths = r.segments.map((segment) => segment.getBoundingClientRect().width);
      return Math.max(...widths) - Math.min(...widths);
    }).toBeLessThan(1);
    under(r.thumb, r.segments[0]!);
  });

  it("wraps a full-width track when a parent that grows with it narrows, and keeps its rows while it is hidden", async () => {
    const ui = (width: number) => (
      <div style={{ display: "flex", width }}>
        <div>
          <SegmentedControl label="Units" hideLabel fullWidth items={units} />
        </div>
      </div>
    );
    const r = await render(ui(900));
    await twoFrames();
    expect(rows(r.segments)).toHaveLength(1);
    await r.rerender(ui(358));
    await twoFrames();
    expect(rows(r.segments).length).toBeGreaterThan(1);
    expect(r.root.getBoundingClientRect().width).toBeLessThanOrEqual(358);
    r.host.style.display = "none";
    await twoFrames();
    r.host.style.display = "";
    expect(rows(r.segments).length).toBeGreaterThan(1);
  });

  it("wraps when its room narrows, and is still wrapped when it shows again after being hidden", async () => {
    const ui = (width: number) => (
      <div style={{ width }}>
        <SegmentedControl label="Units" hideLabel items={units} />
      </div>
    );
    const r = await render(ui(900));
    await twoFrames();
    const group = r.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const [height, corner] = [group.offsetHeight, getComputedStyle(group).borderTopLeftRadius];
    expect(getComputedStyle(r.thumb).opacity).toBe("1");
    await r.rerender(ui(358));
    await twoFrames();
    expect(rows(r.segments)).toHaveLength(2);
    // The track holds both rows, each about as tall as the one it had.
    expect(group.offsetHeight).toBeGreaterThanOrEqual(height * 1.8);
    expect(group.getBoundingClientRect().bottom).toBeGreaterThan(r.segments[3]!.getBoundingClientRect().bottom);
    // It keeps its corners, up to half of one row and the track's inset, where a theme of capsules stops.
    const row = r.segments[0]!.offsetHeight + 2 * r.segments[0]!.offsetTop;
    expect(parseFloat(getComputedStyle(group).borderTopLeftRadius)).toBe(Math.min(parseFloat(corner), row / 2));
    r.host.style.display = "none";
    await twoFrames();
    r.host.style.display = "";
    expect(rows(r.segments)).toHaveLength(2);
  });

  it("stays on one row when it is a single pixel over its room, as two rounded widths can be", async () => {
    // Labels alike, so the track can't give any width up.
    const alike = ["a", "b", "c"].map((value) => ({ value, label: "Same" }));
    const ui = (width: number) => (
      <div style={{ width }}>
        <SegmentedControl label="Units" hideLabel items={alike} />
      </div>
    );
    const r = await render(ui(900));
    const group = r.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const natural = group.offsetWidth;
    await r.rerender(ui(natural - 1));
    await twoFrames();
    expect(group.offsetWidth - r.root.clientWidth).toBe(1);
    expect(rows(r.segments)).toHaveLength(1);
    await r.rerender(ui(natural - 2));
    await expect.poll(() => rows(r.segments).length).toBe(2);
  });

  it("wraps when longer labels no longer fit the room it has", async () => {
    const ui = (shown: typeof units) => (
      <div style={{ width: 420 }}>
        <SegmentedControl label="Units" hideLabel items={shown} />
      </div>
    );
    const r = await render(ui(units.slice(1, 3)));
    await twoFrames();
    expect(rows(r.segments)).toHaveLength(1);
    await r.rerender(ui(units));
    await expect.poll(() => rows(r.segments).length).toBeGreaterThan(1);
  });

  it.each([
    ["glass", { glass: true }, {}],
    ["plain", {}, {}],
    ["glass, in a theme of capsules", { glass: true }, { "--ouro-control-radius": "9999px" }],
    ["plain, in a theme of capsules", {}, { "--ouro-control-radius": "9999px" }],
  ])("keeps its thumb inside the track's corners on two rows: %s", async (_name, look, theme) => {
    const r = await render(
      <div style={{ width: 358, ...theme } as CSSProperties}>
        <SegmentedControl label="Units" hideLabel fullWidth items={units} {...look} />
      </div>,
    );
    await twoFrames();
    const group = r.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const [track, segment] = [group.getBoundingClientRect(), r.segments[0]!.getBoundingClientRect()];
    // A track rounder than one row's half height would cut the corner of the thumb inside it.
    expect(parseFloat(getComputedStyle(group).borderTopLeftRadius)).toBeLessThanOrEqual(segment.height / 2 + segment.top - track.top + 0.5);
  });
});

describe("SegmentedControl corners", () => {
  it("rounds the thumb and each segment to the track's corner less the inset", async () => {
    const { root } = await render(<SegmentedControl label="Units" hideLabel items={["a", "b"].map((value) => ({ value, label: value }))} />);
    const track = getComputedStyle(root.querySelector('[role="radiogroup"]')!);
    for (const part of root.querySelectorAll("[data-ouro-segment], [data-ouro-segment-thumb]")) {
      expect(parseFloat(getComputedStyle(part).borderTopLeftRadius)).toBeCloseTo(parseFloat(track.borderTopLeftRadius) - parseFloat(track.paddingTop), 1);
    }
  });
});

describe("SegmentedControl on one row", () => {
  const [width, height] = [window.innerWidth, window.innerHeight];
  afterEach(() => page.viewport(width, height));

  it("stays on one row, equal, where short labels fit a narrow desktop column", async () => {
    const r = await render(
      <div style={{ width: 200 }}>
        <SegmentedControl label="Day" hideLabel fullWidth items={["I", "J", "K", "L", "1"].map((label) => ({ value: label, label }))} />
      </div>,
    );
    expect(new Set(r.segments.map((segment) => segment.offsetTop)).size).toBe(1);
  });

  it("settles, whatever fraction of a pixel its room starts and ends on", async () => {
    let settledOn = "";
    const watch = new MutationObserver(() => (settledOn += "."));
    const theme = [{ value: "light", label: "Light" }, { value: "system", label: "Match my computer" }, { value: "dark", label: "Dark" }];
    const frames = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Room for the three labels, not for three segments as wide as the longest.
    for (const [start, width] of [[0.3, 330.7], [0.5, 330.5], [0.7, 330.3], [0.6, 330.9]] as const) {
      const r = await render(
        <div style={{ marginLeft: start, width }}>
          <SegmentedControl label="Theme" hideLabel items={theme} />
        </div>,
      );
      await frames();
      watch.observe(r.host, { subtree: true, attributes: true, attributeFilter: ["class"] });
      await frames();
      await frames();
      watch.disconnect();
    }
    expect(settledOn).toBe("");
  });

  it.each([390, 1000])("keeps its height whatever draws its edge, at %ipx", async (width) => {
    await page.viewport(width, 844);
    const heights = async () => {
      const own = await render(<SegmentedControl label="View" hideLabel items={items.slice(0, 1)} />);
      const wide = await render(<SegmentedControl label="View" hideLabel fullWidth items={items.slice(0, 1)} />);
      const glass = await render(<SegmentedControl label="View" hideLabel glass items={items.slice(0, 1)} />);
      const wideGlass = await render(<SegmentedControl label="View" hideLabel glass fullWidth items={items.slice(0, 1)} />);
      return [own, wide, glass, wideGlass].map((r) => r.root.querySelector('[role="radiogroup"]')!.getBoundingClientRect().height);
    };
    const [own, wide, glass, wideGlass] = await heights();
    expect([wide, wideGlass]).toEqual([own, glass]);
    await commands.emulateMedia({ forcedColors: "active" });
    try {
      const [own, wide, glass, wideGlass] = await heights();
      expect([wide, wideGlass]).toEqual([own, glass]);
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });
});

describe("SegmentedControl development messages", () => {
  it("checks again when its labels change, naming the new longest label", async () => {
    const ui = (items: SegmentedControlProps["items"]) => (
      <div style={{ width: 150 }}>
        <SegmentedControl label="Theme" hideLabel fullWidth items={items} />
      </div>
    );
    const r = await render(ui([{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]));
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(warn).not.toHaveBeenCalled();
    await r.rerender(ui([{ value: "light", label: "Light" }, { value: "system", label: "Follow the computer's own setting" }]));
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn.mock.calls[0]![0]).toMatch(/Fix: \{ value: "system", label: "Follow" \}\.$/);
  });

  it("says when a label needs more room than it has, and names a shorter one", async () => {
    const r = await render(
      <div style={{ width: 100 }}>
        <SegmentedControl label="Theme" hideLabel fullWidth items={[{ value: "light", label: "Light" }, { value: "system", label: "Match my computer" }, { value: "dark", label: "Dark" }]} />
      </div>,
    );
    const group = r.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn.mock.calls[0]![0]).toBe(
      `[ouro-ui] SegmentedControl: its longest label needs ${group.offsetWidth}px and it has ${r.root.clientWidth}px, so it spills out. Fix: { value: "system", label: "Match" }.`,
    );
  });

  it.each([
    ["enough room", 640, false],
    ["too little room", 100, true],
  ])("waits out a root that is 0px wide, then judges the room it gets: %s", async (_name, width, spills) => {
    const theme = [{ value: "light", label: "Light" }, { value: "system", label: "Match my computer" }, { value: "dark", label: "Dark" }];
    const ui = (room: number) => (
      <div style={{ width: room }}>
        <SegmentedControl label="Theme" hideLabel fullWidth items={theme} />
      </div>
    );
    const r = await render(ui(0));
    const group = r.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The root has no width yet, though its labels do: nothing spills from a control that has not been laid out.
    expect(r.root.clientWidth).toBe(0);
    expect(group.offsetWidth).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();
    await r.rerender(ui(width));
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (spills) {
      await expect.poll(() => warn.mock.calls.length).toBe(1);
      expect(warn.mock.calls[0]![0]).toBe(
        `[ouro-ui] SegmentedControl: its longest label needs ${group.offsetWidth}px and it has ${r.root.clientWidth}px, so it spills out. Fix: { value: "system", label: "Match" }.`,
      );
    } else expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["options", { options: items }, "options is not a prop", "<SegmentedControl items={[{ value, label }]}>"],
    ["onChange", { onChange: () => {} }, "onChange is not a prop", "<SegmentedControl onValueChange={(value) => …}>"],
    ["unknown value", { value: "table" }, 'value="table" matches no item', '<SegmentedControl value="list">'],
    ["unknown defaultValue", { defaultValue: "table" }, 'defaultValue="table" matches no item', '<SegmentedControl defaultValue="list">'],
    ["href", { items: [{ value: "a", label: "A", href: "/a" }] }, "a segment switches a view in place, so it has no href", "<Tabs> or links in a <nav>"],
  ])("warns for %s with the fix", async (_name, extra, problem, fix) => {
    const props = { label: "View", items, ...extra } as unknown as SegmentedControlProps;
    const { root } = await render(<SegmentedControl {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] SegmentedControl: ${problem}. Fix: ${fix}.`);
    expect(root.querySelector("[options]")).toBeNull();
    expect(root.querySelector("[href]")).toBeNull();
  });

  it("names a placeholder value and presses nothing when there are no items", async () => {
    const { segments, thumb } = await render(<SegmentedControl label="View" items={[]} value="table" defaultValue="grid" />);
    expect(warn).toHaveBeenCalledWith('[ouro-ui] SegmentedControl: value="table" matches no item. Fix: <SegmentedControl value="…">.');
    expect(warn).toHaveBeenCalledWith('[ouro-ui] SegmentedControl: defaultValue="grid" matches no item. Fix: <SegmentedControl defaultValue="…">.');
    expect(segments).toHaveLength(0);
    expect(getComputedStyle(thumb).opacity).toBe("0");
  });

  it("presses nothing when every segment is disabled", async () => {
    const { segments } = await render(<SegmentedControl label="View" items={items.map((item) => ({ ...item, disabled: true }))} />);
    expect(segments.every((segment) => segment.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("throws for two items with one value", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderToString(<SegmentedControl label="View" items={[items[0]!, items[0]!]} />)).toThrow(
      '[ouro-ui] SegmentedControl: two items have the value "list". Fix: give each item its own value.',
    );
    error.mockRestore();
  });

  it("checks the className", async () => {
    await render(<SegmentedControl label="View" items={items} className="bg-muted" />);
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] SegmentedControl: "bg-muted" sets appearance, and className is for layout only. Fix: remove "bg-muted"; SegmentedControl sets its own look.',
    );
  });

  it("renders to a string without warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(<SegmentedControl label="View" items={items} className="bg-red-500" />);
    expect(html).toContain('data-ouro="segmented-control"');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("SegmentedControl revealOnHover", () => {
  function opacity(element: Element) {
    let last = "";
    return expect.poll(() => {
      const value = getComputedStyle(element).opacity;
      const still = value === last && element.getAnimations().length === 0;
      last = value;
      return still ? value : undefined;
    }, { interval: 50 });
  }

  it("stays transparent, keeping its room, until the pointer rests on it or focus is in it", async () => {
    await commands.parkPointer();
    const screen = await render(<SegmentedControl label="Show as" hideLabel items={items} revealOnHover />);
    const box = screen.root.getBoundingClientRect();
    await opacity(screen.root).toBe("0");
    expect(box.height).toBeGreaterThan(0);
    await expect.element(page.getByRole("radiogroup", { name: "Show as" })).toBeInTheDocument();
    await userEvent.hover(screen.segments[1]!);
    await opacity(screen.root).toBe("1");
    await commands.parkPointer();
    await opacity(screen.root).toBe("0");
    const start = document.createElement("button");
    screen.host.prepend(start);
    start.focus();
    await pressTab();
    expect(screen.root.contains(document.activeElement)).toBe(true);
    await opacity(screen.root).toBe("1");
    expect(screen.root.getBoundingClientRect().height).toBe(box.height);
    expect(warn).not.toHaveBeenCalled();
  });

  it("shows at once with revealOnHover={false} or unset", async () => {
    await commands.parkPointer();
    const screen = await render(
      <>
        <SegmentedControl label="One" items={items} revealOnHover={false} />
        <SegmentedControl label="Two" items={items} />
      </>,
    );
    for (const root of screen.host.querySelectorAll('[data-ouro="segmented-control"]')) expect(getComputedStyle(root).opacity).toBe("1");
  });

  it("reports a right-click, the context-menu key and ⇧F10 on a segment, and a double-click", async () => {
    const menu = vi.fn();
    const twice = vi.fn();
    const icon = <svg width="16" height="16" />;
    const screen = await render(
      <SegmentedControl
        label="Places"
        hideLabel
        glass
        defaultValue="a"
        items={[
          { value: "a", label: "A", icon },
          { value: "b", label: "B", icon, onContextMenu: menu, onDoubleClick: twice },
          { value: "c", label: "C", icon },
        ]}
      />,
    );
    const [a, b] = screen.segments;
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 11, clientY: 12 });
    await act(async () => void b!.dispatchEvent(right));
    expect(right.defaultPrevented).toBe(true);
    expect(menu).toHaveBeenLastCalledWith({ x: 11, y: 12 });
    await act(async () => void b!.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })));
    expect(menu).toHaveBeenLastCalledWith(b);
    const key = new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true });
    await act(async () => void b!.dispatchEvent(key));
    expect(key.defaultPrevented).toBe(true);
    expect(menu).toHaveBeenCalledTimes(3);
    // Neither F10 alone, nor Shift with another key, nor any other key opens the menu or keeps its default.
    for (const init of [{ key: "F10" }, { key: "x", shiftKey: true }, { key: "x" }]) {
      const other = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      await act(async () => void b!.dispatchEvent(other));
      expect(other.defaultPrevented, init.key).toBe(false);
    }
    expect(menu).toHaveBeenCalledTimes(3);
    await act(async () => void b!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(twice).toHaveBeenCalledTimes(1);
    const plain = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => void a!.dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(false);
  });
});
