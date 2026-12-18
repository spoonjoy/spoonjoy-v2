import { createRef, useEffect, useLayoutEffect, useState, type ReactNode, type SVGProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Toolbar, type ToolbarEntry, type ToolbarProps } from "~/components/ouro/toolbar/toolbar";
import { fitCount, splitEntries } from "~/components/ouro/toolbar/toolbar-styles";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";
import { watchLayoutReads } from "~/lib/ouro/testing/layout-reads";

const roots: Root[] = [];
/** A render long enough that React's scheduler yields before it runs the commit's passive effects, as a big page's first render does. */
function SlowRender() {
  const end = performance.now() + 30;
  while (performance.now() < end);
  return null;
}
let mounted: Element[] = [];

/** Lets a frame pass: the row is measured in the resize observer's first report, once the page is laid out. */
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))));

async function render(node: ReactNode, width?: number) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  if (width !== undefined) host.style.width = `${width}px`;
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  await frame();
  // A frame can pass before the row's first resize report (WebKit under load), and the component applies
  // the fit in the frame after that report so it never mutates layout inside a ResizeObserver delivery.
  await act(async () => {
    await new Promise<void>((done) => {
      const after = new ResizeObserver(() => {
        after.disconnect();
        done();
      });
      after.observe(host.querySelector('[data-ouro="toolbar"]')!);
    });
    await frame();
  });
  return {
    host,
    // Only the first measure waits for a frame: later ones are in the commit that asks for them.
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    // Commits at once and returns before any observer reports, so only the commit's own reads show.
    commit: (next: ReactNode) => flushSync(() => root.render(next)),
    get toolbar() {
      return host.querySelector<HTMLElement>('[data-ouro="toolbar"]')!;
    },
    get buttons() {
      return [...host.querySelectorAll<HTMLButtonElement>('[data-ouro="toolbar"] button')];
    },
    get more() {
      return host.querySelector<HTMLButtonElement>('[data-ouro-part="more"]');
    },
  };
}

function Icon(props: SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 16 16" {...props} />;
}

const tooltip = () => document.querySelector<HTMLElement>('[data-ouro="tooltip"]');

async function shownTooltip() {
  await expect
    .poll(() => {
      const element = tooltip();
      return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
    })
    .toBe(true);
  return tooltip()!;
}

/** A child's width with its margins, as the row lays it out. */
const outer = (child: Element) => {
  const style = getComputedStyle(child);
  return child.getBoundingClientRect().width + parseFloat(style.marginInlineStart) + parseFloat(style.marginInlineEnd);
};

const names = (buttons: HTMLElement[]) => buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent);

const formatting: ToolbarEntry[] = [
  { type: "toggle", label: "Bold", icon: Icon, hideLabel: true, shortcut: ["mod", "b"] },
  { type: "toggle", label: "Italic", icon: Icon, hideLabel: true },
  { type: "separator" },
  { label: "Insert link", icon: Icon, hideLabel: true, shortcut: ["mod", "k"] },
  { type: "separator" },
  {
    type: "group",
    label: "Lists",
    items: [
      { label: "Bulleted list", icon: Icon, hideLabel: true },
      { label: "Numbered list", icon: Icon, hideLabel: true },
    ],
  },
];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await page.viewport(1280, 800);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await userEvent.unhover(document.body);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  delete (navigator as { userAgentData?: unknown }).userAgentData;
  delete (navigator as { platform?: unknown }).platform;
  await page.viewport(414, 896);
});

/** Pretends the browser runs on `platform`, through the modern API and the legacy one, so a shortcut's form is deterministic. */
function onPlatform(platform: "macOS" | "Windows") {
  const legacy = { macOS: "MacIntel", Windows: "Win32" }[platform];
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: { platform } });
  Object.defineProperty(navigator, "platform", { configurable: true, value: legacy });
}

describe("Toolbar", () => {
  it.each(["2px", "4px", "6px"])("keeps neighboring controls clear of focus rings with %s spacing", async (spacing) => {
    const { host, buttons } = await render(<Toolbar label="Formatting" items={[
      { label: "Bold" },
      { label: "Insert link" },
      { type: "group", label: "View", items: [{ label: "Outline" }, { label: "Preview" }] },
    ]} />, 900);
    host.style.setProperty("--spacing", spacing);
    await userEvent.keyboard("{ArrowDown}");
    for (const [before, focused] of [[buttons[0]!, buttons[1]!], [buttons[2]!, buttons[3]!]] as const) {
      await act(async () => focused.focus({ focusVisible: true } as FocusOptions));
      const style = getComputedStyle(focused);
      const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      const gap = focused.getBoundingClientRect().left - before.getBoundingClientRect().right;
      expect(gap).toBeGreaterThanOrEqual(ring + parseFloat(spacing) - 0.1);
    }
  });

  it("keeps its fixed sizes at a compact --spacing: a 20px divider between its controls", async () => {
    const { host } = await render(<Toolbar label="Formatting" items={[{ label: "Bold" }, { type: "separator" }, { label: "Italic" }]} />);
    const divider = () => parseFloat(getComputedStyle(host.querySelector('[role="separator"]')!).height);
    expect(divider()).toBeCloseTo(20);
    host.style.setProperty("--spacing", "0.2rem");
    expect(divider()).toBeCloseTo(20);
  });

  it("is a labeled toolbar of Ouro Toggles and Buttons, groups and separators", async () => {
    const ref = createRef<HTMLDivElement>();
    const { toolbar, buttons } = await render(<Toolbar ref={ref} label="Formatting" items={formatting} />, 900);
    const twoGroups = await render(
      <Toolbar label="Lists and quotes" items={[{ type: "group", label: "Outline", items: [{ label: "Bullets" }] }, { type: "group", label: "Quotes", items: [{ label: "Quote" }] }]} />,
      900,
    );
    expect(twoGroups.toolbar.querySelectorAll('[role="group"]')).toHaveLength(2);
    expect(ref.current).toBe(toolbar);
    expect(toolbar.getAttribute("role")).toBe("toolbar");
    expect(toolbar.getAttribute("aria-orientation")).toBe("horizontal");
    expect(toolbar.getAttribute("data-size")).toBe("md");
    await expect.element(page.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    expect(names(buttons)).toEqual(["Bold", "Italic", "Insert link", "Bulleted list", "Numbered list"]);
    expect(buttons.map((button) => button.getAttribute("data-ouro"))).toEqual(["toggle", "toggle", "button", "button", "button"]);
    expect(buttons.map((button) => button.getAttribute("data-ouro-control"))).toEqual(Array(5).fill("toolbar"));
    expect(buttons.map((button) => button.getAttribute("data-ouro-part"))).toEqual(["toggle", "toggle", "button", "button", "button"]);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(buttons[2]!.hasAttribute("aria-pressed")).toBe(false);
    expect(toolbar.querySelectorAll('[role="separator"]')).toHaveLength(2);
    expect(toolbar.querySelector('[role="separator"]')!.getAttribute("aria-orientation")).toBe("vertical");
    await expect.element(page.getByRole("group", { name: "Lists" })).toBeVisible();
    expect(page.getByRole("group", { name: "Lists" }).getByRole("button").all()).toHaveLength(2);
    // Everything fits, so there is no More button.
    expect(buttons.some((button) => button.getAttribute("data-ouro-part") === "more")).toBe(false);
  });

  it("is one tab stop, and the arrow keys, Home and End move between its controls", async () => {
    const { buttons } = await render(
      <>
        <button type="button" data-test-harness="">Before</button>
        <Toolbar label="Formatting" items={formatting} />
        <button type="button" data-test-harness="">After</button>
      </>,
      900,
    );
    page.getByRole("button", { name: "Before" }).element().focus();
    await pressTab();
    expect(document.activeElement).toBe(buttons[0]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(buttons[1]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(buttons[2]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(buttons[3]);
    let prevented: boolean | undefined;
    const watch = (event: KeyboardEvent) => (prevented = event.defaultPrevented);
    document.addEventListener("keydown", watch);
    await userEvent.keyboard("{End}");
    document.removeEventListener("keydown", watch);
    // The page does not scroll as well.
    expect(prevented).toBe(true);
    expect(document.activeElement).toBe(buttons[4]);
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(buttons[0]);
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(buttons[4]);
    await pressTab();
    expect(document.activeElement).toBe(page.getByRole("button", { name: "After" }).element());
  });

  it("brings Tab back to the control focus was last in, and moves the way the text runs in a right-to-left page", async () => {
    const { buttons, host } = await render(
      <>
        <button type="button" data-test-harness="">Before</button>
        <Toolbar label="Formatting" items={formatting} />
        <button type="button" data-test-harness="">After</button>
      </>,
      900,
    );
    page.getByRole("button", { name: "Before" }).element().focus();
    await pressTab();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(document.activeElement).toBe(buttons[2]);
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, -1, 0, -1, -1]);
    await pressTab();
    await pressTab({ shift: true });
    expect(document.activeElement).toBe(buttons[2]);
    host.dir = "rtl";
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(buttons[3]);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(document.activeElement).toBe(buttons[1]);
  });

  it("leaves an arrow key pressed with a modifier to the page", async () => {
    const { buttons } = await render(<Toolbar label="Formatting" items={formatting} />, 900);
    buttons[1]!.focus();
    for (const modifier of ["Shift", "Control", "Alt", "Meta"]) {
      let prevented: boolean | undefined;
      const watch = (event: KeyboardEvent) => (prevented = event.defaultPrevented);
      document.addEventListener("keydown", watch);
      await userEvent.keyboard(`{${modifier}>}{ArrowRight}{/${modifier}}`);
      document.removeEventListener("keydown", watch);
      expect(document.activeElement, modifier).toBe(buttons[1]);
      expect(prevented, modifier).toBe(false);
    }
  });

  it("keeps an uncontrolled toggle's state, and reports each change", async () => {
    const onPressedChange = vi.fn();
    const { buttons } = await render(
      <Toolbar label="Formatting" items={[{ type: "toggle", label: "Bold", defaultPressed: true, onPressedChange }, { type: "toggle", label: "Italic" }]} />,
      900,
    );
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    await userEvent.click(buttons[0]!);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(onPressedChange).toHaveBeenLastCalledWith(false);
    await userEvent.click(buttons[1]!);
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(buttons[0]!);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(onPressedChange).toHaveBeenLastCalledWith(true);
  });

  it("follows a controlled toggle", async () => {
    function Controlled() {
      const [bold, setBold] = useState(true);
      return (
        <>
          <Toolbar label="Formatting" items={[{ type: "toggle", label: "Bold", pressed: bold, onPressedChange: setBold }]} />
          <output>{String(bold)}</output>
        </>
      );
    }
    const { host, buttons } = await render(<Controlled />, 900);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(buttons[0]!);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector("output")!.textContent).toBe("false");
  });

  it("runs a button's onClick", async () => {
    const onClick = vi.fn();
    const { buttons } = await render(<Toolbar label="Formatting" items={[{ label: "Insert link", onClick }]} />, 900);
    expect(buttons[0]!.textContent).toBe("Insert link");
    expect(buttons[0]!.hasAttribute("aria-label")).toBe(false);
    await userEvent.click(buttons[0]!);
    expect(onClick).toHaveBeenCalledTimes(1);
    buttons[0]!.focus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("shows a visible label with its icon, and an icon-only control as a square named by its label", async () => {
    const { buttons } = await render(
      <Toolbar label="Formatting" items={[{ label: "Insert link", icon: Icon }, { label: "Quote", icon: Icon, hideLabel: true }, { type: "toggle", label: "Code", icon: Icon, hideLabel: true }]} />,
      900,
    );
    expect(buttons[0]!.textContent).toBe("Insert link");
    expect(buttons[0]!.querySelector("svg")).not.toBeNull();
    for (const button of buttons.slice(1)) {
      expect(button.textContent).toBe("");
      const box = button.getBoundingClientRect();
      expect(Math.abs(box.width - box.height)).toBeLessThan(1);
      expect(button.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    }
    await expect.element(page.getByRole("button", { name: "Quote" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Code", pressed: false })).toBeVisible();
  });

  it("shows an icon-only control's label and shortcut in a tooltip, and sets aria-keyshortcuts", async () => {
    onPlatform("macOS");
    const { buttons } = await render(<Toolbar label="Formatting" items={formatting} />, 900);
    expect(buttons[0]!.getAttribute("aria-keyshortcuts")).toBe("Meta+B");
    expect(buttons[1]!.hasAttribute("aria-keyshortcuts")).toBe(false);
    await userEvent.hover(buttons[0]!);
    const shown = await shownTooltip();
    expect(shown.firstElementChild!.firstChild!.textContent).toBe("Bold");
    expect(shown.querySelector('[data-ouro="kbd"]')).not.toBeNull();
    await userEvent.hover(buttons[1]!);
    await expect.poll(() => tooltip()?.textContent).toBe("Italic");
  });

  it("gives a labeled control with a shortcut a tooltip of its label and keys, and one without none", async () => {
    const { buttons } = await render(
      <Toolbar label="Document" items={[{ label: "Save", shortcut: ["mod", "s"] }, { label: "Share" }]} />,
      900,
    );
    await userEvent.hover(buttons[0]!);
    const shown = await shownTooltip();
    expect(shown.firstElementChild!.firstChild!.textContent).toBe("Save");
    expect(shown.querySelector('[data-ouro="kbd"]')).not.toBeNull();
    // A labeled control with no shortcut has no tooltip at all.
    expect(buttons[0]!.hasAttribute("data-base-ui-tooltip-trigger")).toBe(true);
    expect(buttons[1]!.hasAttribute("data-base-ui-tooltip-trigger")).toBe(false);
  });

  it("treats an empty shortcut as none", async () => {
    const { buttons } = await render(<Toolbar label="Formatting" items={[{ label: "Quote", shortcut: [] }, { label: "Code", icon: Icon, hideLabel: true, shortcut: [] }]} />, 900);
    expect(buttons.map((button) => button.hasAttribute("aria-keyshortcuts"))).toEqual([false, false]);
    expect(buttons[0]!.hasAttribute("data-base-ui-tooltip-trigger")).toBe(false);
    await userEvent.hover(buttons[1]!);
    const shown = await shownTooltip();
    expect(shown.textContent).toBe("Code");
    expect(shown.querySelector('[data-ouro="kbd"]')).toBeNull();
  });

  it("does nothing when a button with no onClick is pressed", async () => {
    const { buttons } = await render(<Toolbar label="Formatting" items={[{ label: "Quote" }]} />, 900);
    await userEvent.click(buttons[0]!);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("keeps a disabled control reachable, faded, and inert to presses", async () => {
    const onClick = vi.fn();
    const onPressedChange = vi.fn();
    const { buttons } = await render(
      <Toolbar
        label="Formatting"
        items={[
          { label: "Undo", onClick },
          { label: "Redo", onClick, disabled: true },
          { type: "toggle", label: "Bold", onPressedChange, disabled: true },
        ]}
      />,
      900,
    );
    expect(buttons[1]!.getAttribute("aria-disabled")).toBe("true");
    expect(buttons[1]!.getAttribute("data-disabled")).toBe("");
    expect(buttons[0]!.hasAttribute("data-disabled")).toBe(false);
    expect(getComputedStyle(buttons[1]!).opacity).toBe("0.5");
    await userEvent.click(buttons[1]!, { force: true });
    await userEvent.click(buttons[2]!, { force: true });
    expect(onClick).not.toHaveBeenCalled();
    expect(onPressedChange).not.toHaveBeenCalled();
    expect(buttons[2]!.getAttribute("aria-pressed")).toBe("false");
    buttons[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(buttons[1]);
  });

  it("disables every control with disabled", async () => {
    const onClick = vi.fn();
    const { buttons, toolbar } = await render(<Toolbar label="Formatting" disabled items={[{ label: "Undo", onClick }, { type: "toggle", label: "Bold" }]} />, 900);
    expect(toolbar.getAttribute("data-disabled")).toBe("");
    expect(buttons.map((button) => button.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    await userEvent.click(buttons[0]!, { force: true });
    await userEvent.click(buttons[1]!, { force: true });
    expect(onClick).not.toHaveBeenCalled();
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false");
  });

  it("with keepFocus, leaves focus in a text field when a control is clicked", async () => {
    const onClick = vi.fn();
    const { host, buttons } = await render(
      <>
        <Toolbar label="Formatting" keepFocus items={[{ type: "toggle", label: "Bold" }, { label: "Insert link", onClick }]} />
        <textarea aria-label="Message" data-test-harness="" defaultValue="Hello there" />
      </>,
      900,
    );
    const textarea = host.querySelector("textarea")!;
    textarea.focus();
    textarea.setSelectionRange(0, 5);
    await userEvent.click(buttons[0]!);
    expect(document.activeElement).toBe(textarea);
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([0, 5]);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(buttons[1]!);
    expect(document.activeElement).toBe(textarea);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("with keepFocus, a click focuses the control when nothing else has focus", async () => {
    const { buttons } = await render(<Toolbar label="Formatting" keepFocus items={[{ type: "toggle", label: "Bold" }]} />, 900);
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.click(buttons[0]!);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("without keepFocus, a click focuses the control", async () => {
    const { host, buttons } = await render(
      <>
        <Toolbar label="Formatting" items={[{ type: "toggle", label: "Bold" }]} />
        <textarea aria-label="Message" data-test-harness="" />
      </>,
      900,
    );
    host.querySelector("textarea")!.focus();
    await userEvent.click(buttons[0]!);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("exports no agent side of its own", async () => {
    const exports = Object.keys(await import("~/components/ouro/toolbar/toolbar"));
    expect(exports).toContain("Toolbar");
    expect(exports.filter((name) => /ax$/i.test(name))).toEqual([]);
  });

  it("takes the size of every control", async () => {
    const { buttons, toolbar, rerender } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 900);
    expect(toolbar.getAttribute("data-size")).toBe("sm");
    const small = buttons[0]!.getBoundingClientRect().height;
    await rerender(<Toolbar label="Formatting" size="lg" items={formatting} />);
    expect(toolbar.getAttribute("data-size")).toBe("lg");
    expect(buttons[0]!.getBoundingClientRect().height).toBeGreaterThan(small);
  });
});

describe("Toolbar overflow", () => {
  it("keeps More at every width when it has a menu, with the menu's entries after the overflowed controls", async () => {
    const view = await render(<Toolbar label="Call" size="sm" items={formatting} menu={[{ label: "Print", onClick: () => {} }]} />, 900);
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).not.toBeNull();
    expect(view.host.querySelectorAll("[data-ouro-toolbar-entry]")).toHaveLength(formatting.length);
    view.host.style.width = "130px";
    await frames();
    const more = view.host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!;
    expect(more).not.toBeNull();
    await userEvent.click(more);
    await expect.element(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
    const items = page.getByRole("menuitem").all();
    expect(items.length).toBeGreaterThan(1);
    expect(items.at(-1)!.element().textContent).toBe("Print");
  });

  it("keeps no More for an empty menu or none, and a separator only where controls overflowed before the menu", async () => {
    const none = await render(<Toolbar label="Call" size="sm" items={formatting} menu={[]} />, 900);
    expect(none.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    await none.rerender(<Toolbar label="Call" size="sm" items={formatting} />);
    expect(none.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    const wide = await render(<Toolbar label="Call" size="sm" items={formatting} menu={[{ label: "Print", onClick: () => {} }]} />, 900);
    await userEvent.click(wide.host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!);
    await expect.element(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
    expect(page.getByRole("menuitem").all()).toHaveLength(1);
    expect(page.getByRole("menu").getByRole("separator").all()).toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    wide.host.style.width = "130px";
    await frames();
    await userEvent.click(wide.host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!);
    await expect.element(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
    const withMenu = page.getByRole("menu").getByRole("separator").all().length;
    await userEvent.keyboard("{Escape}");
    await wide.rerender(<Toolbar label="Call" size="sm" items={formatting} />);
    await frames();
    await userEvent.click(wide.host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(withMenu).toBe(page.getByRole("menu").getByRole("separator").all().length + 1);
  });

  it("leaves room for More when every control would just fit without it, and when a menu is added later", async () => {
    const print = [{ label: "Print", onClick: () => {} }];
    const view = await render(<Toolbar label="Call" size="sm" items={formatting} />, 900);
    const style = getComputedStyle(view.toolbar);
    const gap = parseFloat(style.columnGap);
    const children = [...view.toolbar.children].map(outer);
    const padding = parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
    const around = view.host.offsetWidth - view.toolbar.clientWidth;
    const whole = Math.ceil(children.reduce((sum, width) => sum + width, 0) + gap * (children.length - 1) + padding + around);
    view.host.style.width = `${whole}px`;
    await frames();
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    const empty = await render(<Toolbar label="Call" size="sm" items={formatting} menu={[]} />, whole);
    await frames();
    expect(empty.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    expect(empty.host.querySelectorAll("[data-ouro-toolbar-entry]")).toHaveLength(formatting.length);
    await view.rerender(<Toolbar label="Call" size="sm" items={formatting} menu={print} />);
    await frames();
    view.host.style.width = `${whole + 1}px`;
    await frames();
    const more = view.host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!;
    expect(more).not.toBeNull();
    expect(view.host.querySelectorAll("[data-ouro-toolbar-entry]").length).toBeLessThan(formatting.length);
    expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(view.toolbar.getBoundingClientRect().right);
    expect(view.toolbar.scrollWidth).toBeLessThanOrEqual(view.toolbar.clientWidth);
  });

  it("draws no end slot for an end that is null or left out", async () => {
    const slot = (host: HTMLElement) => host.querySelector('[data-slot="toolbar-end"]');
    const left = await render(<Toolbar label="Call" items={formatting} />, 900);
    expect(slot(left.host)).toBeNull();
    const none = await render(<Toolbar label="Call" items={formatting} end={null} />, 900);
    expect(slot(none.host)).toBeNull();
    const shown = await render(<Toolbar label="Call" items={formatting} end="Done" />, 900);
    expect(slot(shown.host)).not.toBeNull();
  });

  it("keeps the end slot in the bar at every width, with its own Tab stop, while the items and More share what is left", async () => {
    const leave = <button type="button">Leave</button>;
    const view = await render(<Toolbar label="Call" size="sm" items={formatting} end={leave} />, 900);
    const slot = () => view.host.querySelector<HTMLElement>('[data-slot="toolbar-end"]')!;
    expect(slot().parentElement).toBe(view.toolbar);
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    view.host.style.width = "170px";
    await frames();
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).not.toBeNull();
    expect(slot().textContent).toBe("Leave");
    expect(slot().getBoundingClientRect().right).toBeLessThanOrEqual(view.toolbar.getBoundingClientRect().right + 0.5);
    expect(view.toolbar.scrollWidth).toBeLessThanOrEqual(view.toolbar.clientWidth);
    const stops = [...view.toolbar.querySelectorAll<HTMLElement>("button")].filter((button) => button.tabIndex === 0);
    expect(stops).toHaveLength(2);
    expect(stops.at(-1)!.textContent).toBe("Leave");
    const first = view.buttons[0]!;
    first.focus();
    await userEvent.keyboard("{End}");
    expect(document.activeElement).not.toBe(slot().querySelector("button"));
  });

  it("reserves the end slot and the gap before it: one pixel short of the whole row brings More", async () => {
    const view = await render(<Toolbar label="Call" size="sm" items={formatting} end={<button type="button">Leave</button>} />, 900);
    const style = getComputedStyle(view.toolbar);
    const gap = parseFloat(style.columnGap);
    const children = [...view.toolbar.children].map(outer);
    const padding = parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
    const around = view.host.offsetWidth - view.toolbar.clientWidth;
    const whole = children.reduce((sum, width) => sum + width, 0) + gap * (children.length - 1) + padding + around;
    view.host.style.width = `${Math.ceil(whole)}px`;
    await frames();
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    view.host.style.width = `${Math.floor(whole) - 2}px`;
    await frames();
    expect(view.host.querySelector("[data-ouro-toolbar-more]")).not.toBeNull();
  });

  it("fits a row that narrows, widens and narrows again exactly as one drawn at that width from the start", async () => {
    const row = (view: { host: HTMLElement }) => ({
      shown: view.host.querySelectorAll("[data-ouro-toolbar-entry]").length,
      more: view.host.querySelector("[data-ouro-toolbar-more]") !== null,
    });
    const reference = row(await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 130));
    expect(reference.more).toBe(true);
    expect(reference.shown).toBeGreaterThan(0);
    const view = await render(<Toolbar label="Formatting" size="sm" items={formatting.slice(0, 2)} />, 900);
    // New items that still fit are measured in their commit, and the row they settle on is the one resizes start from.
    await view.rerender(<Toolbar label="Formatting" size="sm" items={formatting} />);
    expect(row(view)).toEqual({ shown: formatting.length, more: false });
    for (const [width, expected] of [
      [130, reference],
      [900, { shown: formatting.length, more: false }],
      [130, reference],
    ] as const) {
      view.host.style.width = `${width}px`;
      await frames();
      expect(row(view), `${width}px`).toEqual(expected);
      const toolbar = view.host.querySelector<HTMLElement>('[data-ouro="toolbar"]')!;
      expect(toolbar.scrollWidth, `${width}px`).toBeLessThanOrEqual(toolbar.clientWidth);
    }
    // A resize fits the row to the widths already measured: it reads no entry's width again.
    view.host.style.width = "900px";
    await frames();
    await frames();
    const reads = vi.spyOn(Element.prototype, "getBoundingClientRect");
    view.host.style.width = "800px";
    await frames();
    await frames();
    const entryReads = reads.mock.contexts.filter((element) => (element as Element).hasAttribute("data-ouro-toolbar-entry")).length;
    reads.mockRestore();
    expect(entryReads).toBe(0);
    expect(row(view)).toEqual({ shown: formatting.length, more: false });
  });

  it("draws a row that fits as its final row from the first frame, never adding More to take it away", async () => {
    const host = document.createElement("div");
    host.style.width = "900px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    let added = 0;
    const watch = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && node.closest("[data-ouro-toolbar-more]")) added += 1;
    });
    watch.observe(host, { childList: true, subtree: true });
    flushSync(() => root.render(<Toolbar label="Formatting" items={formatting} />));
    const rows = [host.querySelectorAll('[data-ouro="toolbar"] button').length];
    // A frame's animation callbacks run before its resize observers, so they see the row as the commit left it.
    rows.push(await new Promise<number>((done) => requestAnimationFrame(() => done(host.querySelectorAll('[data-ouro="toolbar"] button').length))));
    await frames();
    watch.disconnect();
    rows.push(host.querySelectorAll('[data-ouro="toolbar"] button').length);
    expect(rows).toEqual([5, 5, 5]);
    expect(added).toBe(0);
    expect(host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
  });

  it("watches its row from the commit that mounts it, so no observer of the row starts during a resize delivery", async () => {
    const host = document.createElement("div");
    host.style.width = "900px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const watchers = () =>
      new Set(observe.mock.calls.flatMap(([target], index) => (target.matches('[data-ouro="toolbar"]') ? [observe.mock.contexts[index]] : []))).size;
    let atCommit = -1;
    // A later sibling's layout effect runs at the end of the commit's layout phase, before any passive effect.
    function AfterRow() {
      useLayoutEffect(() => {
        atCommit = watchers();
      }, []);
      return null;
    }
    try {
      await act(async () => root.render(<><Toolbar label="Formatting" items={formatting} /><AfterRow /></>));
      await frames();
    } finally {
      observe.mockRestore();
    }
    // The first measure's observer, and the one that fits the row to later resizes.
    expect(atCommit).toBe(2);
  });

  it("cancels the frame that would watch its entries when it unmounts before the frame", async () => {
    const asked = vi.spyOn(window, "requestAnimationFrame");
    const cancelled = vi.spyOn(window, "cancelAnimationFrame");
    try {
      const host = document.createElement("div");
      document.body.append(host);
      mounted.push(host);
      const root = createRoot(host);
      await act(async () => root.render(<Toolbar label="Formatting" items={formatting} />));
      const ids = asked.mock.results.map((result) => result.value as number);
      await act(async () => root.unmount());
      expect(ids.some((id) => cancelled.mock.calls.some(([cancel]) => cancel === id))).toBe(true);
    } finally {
      asked.mockRestore();
      cancelled.mockRestore();
    }
  });

  it("lays nothing out as it mounts, and settles the row in the frame after its first resize report", async () => {
    // Development's once-a-page theme check reads the page's style; let it run first.
    await render(<Toolbar label="Warm-up" items={formatting} />);
    const host = document.createElement("div");
    host.style.width = "130px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    const reads = watchLayoutReads();
    flushSync(() => root.render(<Toolbar label="Formatting" size="sm" items={formatting} />));
    reads.stop();
    expect(reads.names()).toEqual([]);
    // The row measures in the observer's first report without mutating layout mid-delivery, then settles in the next frame.
    await new Promise<void>((done) => {
      const after = new ResizeObserver(() => {
        after.disconnect();
        done();
      });
      after.observe(host);
    });
    await frame();
    expect(host.querySelectorAll("[data-ouro-toolbar-entry]").length).toBeLessThan(formatting.length);
    expect(host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
  });

  it("draws its controls again only when they change, not when the menu does", async () => {
    let draws = 0;
    function Counted(props: SVGProps<SVGSVGElement>) {
      draws++;
      return <svg viewBox="0 0 16 16" {...props} />;
    }
    const items: ToolbarEntry[] = [{ label: "Undo", icon: Counted }, { type: "toggle", label: "Bold", icon: Counted }];
    const { rerender } = await render(<Toolbar label="Formatting" items={items} menu={[{ label: "One" }]} />, 600);
    const first = draws;
    expect(first).toBeGreaterThan(0);
    await rerender(<Toolbar label="Formatting" items={items} menu={[{ label: "One" }, { label: "Two" }]} />);
    expect(draws).toBe(first);
    await rerender(<Toolbar label="Formatting" items={[...items]} menu={[{ label: "One" }, { label: "Two" }]} />);
    expect(draws).toBeGreaterThan(first);
  });

  it("lays nothing out when it renders again with new items that look the same, and measures again when a label changes", async () => {
    const same = () => formatting.map((entry) => (entry.type === "group" ? { ...entry, items: entry.items.map((item) => ({ ...item })) } : { ...entry }));
    const { rerender, buttons } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 200);
    // The resize observer reports the row a frame later, and measures then, where layout is free.
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    for (let count = 0; count < 5; count++) {
      const reads = watchLayoutReads();
      await rerender(<Toolbar label="Formatting" size="sm" items={same().map((entry) => (entry.type === "toggle" ? { ...entry, pressed: count % 2 === 0, onPressedChange: () => {} } : entry))} />);
      reads.stop();
      expect(reads.names()).toEqual([]);
    }
    const before = names(buttons);
    const renamed = same().map((entry) => (entry.type === "toggle" && entry.label === "Bold" ? { ...entry, label: "Strong text", hideLabel: false } : entry));
    const reads = watchLayoutReads();
    await rerender(<Toolbar label="Formatting" size="sm" items={renamed} />);
    reads.stop();
    expect(reads.names().length).toBeGreaterThan(0);
    expect(names(buttons)).not.toEqual(before);
  });

  it("measures again for each thing that decides an entry's width: its type, label, label shown, icon, and a group's label and controls", async () => {
    const base = (): ToolbarEntry[] => [
      { type: "toggle", label: "Bold", icon: Icon, hideLabel: true },
      { label: "Link", icon: Icon, hideLabel: true },
      { type: "separator" },
      { label: "Quote", icon: Icon },
      { type: "group", label: "Lists", items: [{ label: "Bulleted", icon: Icon, hideLabel: true }, { label: "Numbered" }] },
    ];
    const edits: Record<string, (items: ToolbarEntry[]) => ToolbarEntry[]> = {
      "a type": (items) => [{ label: "Bold", icon: Icon, hideLabel: true }, ...items.slice(1)],
      "a label": (items) => [...items.slice(0, 3), { label: "Blockquote", icon: Icon }, items[4]!],
      "a label hidden with no icon": (items) => [...items.slice(0, 4), { type: "group", label: "Lists", items: [{ label: "Bulleted", icon: Icon, hideLabel: true }, { label: "Numbered", hideLabel: true }] }],
      "a label shown": (items) => [items[0]!, { label: "Link", icon: Icon }, ...items.slice(2)],
      "an icon": (items) => [items[0]!, { label: "Link", hideLabel: true }, ...items.slice(2)],
      "a separator for a control": (items) => [items[0]!, items[1]!, { label: "Divide" }, ...items.slice(3)],
      "a control for a separator": (items) => [...items.slice(0, 3), { type: "separator" }, items[4]!],
      "a group's label": (items) => [...items.slice(0, 4), { type: "group", label: "Items", items: (items[4] as unknown as { items: Extract<ToolbarEntry, { type: "group" }>["items"] }).items }],
      "a group's control": (items) => [...items.slice(0, 4), { type: "group", label: "Lists", items: [{ label: "Bulleted", icon: Icon, hideLabel: true }, { label: "Ordered" }] }],
      "a group's control's icon": (items) => [...items.slice(0, 4), { type: "group", label: "Lists", items: [{ label: "Bulleted", hideLabel: true }, { label: "Numbered" }] }],
    };
    for (const [name, edit] of Object.entries(edits)) {
      const { commit } = await render(<Toolbar label="Formatting" size="sm" items={base()} />, 400);
      await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      // A measure reads the row's style to fit its entries; nothing else does while the row keeps its size.
      const measured = vi.spyOn(window, "getComputedStyle");
      commit(<Toolbar label="Formatting" size="sm" items={edit(base())} />);
      await frame();
      const reads = measured.mock.calls.filter(([element]) => element.getAttribute("data-ouro") === "toolbar").length;
      measured.mockRestore();
      expect(reads, name).toBeGreaterThan(0);
    }
  });

  it("measures again when a control with an icon and a shown label is renamed while it waits in More", async () => {
    const items = (label: string): ToolbarEntry[] => [
      { type: "toggle", label: "Bold", icon: Icon, hideLabel: true },
      { label: "Insert a table of contents", icon: Icon },
      { label, icon: Icon },
    ];
    const view = await render(<Toolbar label="Formatting" size="sm" items={items("Quote")} />, 160);
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(view.more).not.toBeNull();
    // The renamed control is in More, so no observer sees its width: only its label in the width key measures the row.
    const measured = vi.spyOn(window, "getComputedStyle");
    view.commit(<Toolbar label="Formatting" size="sm" items={items("Q")} />);
    await frame();
    const reads = measured.mock.calls.filter(([element]) => element.getAttribute("data-ouro") === "toolbar").length;
    measured.mockRestore();
    expect(reads).toBeGreaterThan(0);
  });

  it("lays nothing out when an icon-only control's hidden label changes, since its width does not", async () => {
    const items = (label: string): ToolbarEntry[] => [
      { type: "toggle", label: "Bold", icon: Icon, hideLabel: true },
      { label, icon: Icon, hideLabel: true },
      { label: "Quote" },
    ];
    const { rerender } = await render(<Toolbar label="Formatting" size="sm" items={items("Mute")} />, 400);
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const reads = watchLayoutReads();
    await rerender(<Toolbar label="Formatting" size="sm" items={items("Unmute")} />);
    reads.stop();
    expect(reads.names()).toEqual([]);
  });

  // An app's stylesheet may set its own font on buttons; the toolbar's labels must take the row's face here.
  const inheritFont = <style>{'[data-ouro="toolbar"] :is(button, [role="button"]) { font-family: inherit !important; }'}</style>;
  const fontFace = (name: string, adjust: string) =>
    new FontFace(name, 'local("DejaVu Sans"), local("Helvetica"), local("Arial"), local("Liberation Sans")', { sizeAdjust: adjust } as FontFaceDescriptors);

  it("measures its entries again when a font loads, so a face that widens the labels moves the controls that no longer fit into More", async () => {
    const face = fontFace("OuroToolbarWide", "300%");
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(
      <div lang="zxx" style={{ fontFamily: "OuroToolbarWide, sans-serif" }}>
        {inheritFont}
        <Toolbar label="Formatting" size="sm" items={items} />
      </div>,
      560,
    );
    expect(view.more).toBeNull();
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    document.fonts.add(face);
    try {
      await act(async () => {
        await face.load();
        await document.fonts.ready;
      });
      await expect.poll(() => view.more).not.toBeNull();
    } finally {
      document.fonts.delete(face);
    }
  });

  it("measures its entries again when a font loads that is narrower, so a control that was in More comes back into the row", async () => {
    const face = fontFace("OuroToolbarNarrow", "40%");
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const row = (family: string) => (
      <div lang="zxx" style={{ fontFamily: `${family}, sans-serif` }}>
        {inheritFont}
        <Toolbar label="Formatting" size="sm" items={items} />
      </div>
    );
    // The room is the row as the same face sets it, so it does not depend on how wide an app's buttons and gaps are.
    const probe = fontFace("OuroToolbarNarrowProbe", "40%");
    document.fonts.add(probe);
    let room: number;
    try {
      await act(async () => {
        await probe.load();
        await document.fonts.ready;
      });
      const roomy = await render(row("OuroToolbarNarrowProbe"), 900);
      const first = roomy.buttons[0]!.getBoundingClientRect();
      const last = roomy.buttons.at(-1)!.getBoundingClientRect();
      const style = getComputedStyle(roomy.toolbar);
      const edges = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((sum, key) => sum + parseFloat(style[key as "paddingLeft"]), 0);
      // The host adds its own 24px of padding on each side to the width it is given.
      room = Math.ceil(last.right - first.left + edges) + 4 + 48;
    } finally {
      document.fonts.delete(probe);
    }
    const view = await render(row("OuroToolbarNarrow"), room);
    expect(view.more).not.toBeNull();
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    document.fonts.add(face);
    try {
      await act(async () => {
        await face.load();
        await document.fonts.ready;
      });
      await expect.poll(() => view.more).toBeNull();
    } finally {
      document.fonts.delete(face);
    }
  });

  const frames = () => act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // Only the measuring reads the More button's width, so these reads count the times the entries were measured.
  const measuredWhile = async (change: () => Promise<void> | void) => {
    // A measure reads the row's style to fit its entries; nothing else does while the row keeps its size.
    const spy = vi.spyOn(window, "getComputedStyle");
    try {
      await change();
      await frames();
      return spy.mock.calls.filter(([element]) => element.getAttribute("data-ouro") === "toolbar").length;
    } finally {
      spy.mockRestore();
    }
  };

  it("does not measure again, nor replace its More button, when a font starts loading that changes no label's width", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 260);
    await frames();
    const more = view.more;
    expect(more).not.toBeNull();
    // WebKit reports a font loading again and again; each report used to unmount the More button, so a click on it was lost.
    for (let load = 0; load < 3; load++) {
      const measured = await measuredWhile(() => act(async () => {
        document.fonts.dispatchEvent(new Event("loading"));
        await document.fonts.ready;
      }));
      expect(measured).toBe(0);
      expect(view.more).toBe(more);
    }
  });

  it("does not fit the row again when only its height changes", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 260);
    await frames();
    const taller = await measuredWhile(() => void (view.toolbar.style.minHeight = "80px"));
    // The observer reads the room once to see it is the same; a refit reads the row's style again.
    expect(taller).toBe(1);
  });

  it("keeps its fit while an ancestor is undisplayed, and shows every entry again when it is shown", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 600);
    await frames();
    expect(view.more).toBeNull();
    view.host.style.display = "none";
    await frames();
    view.host.style.display = "";
    // A frame's animation callbacks run before its resize observers, so they see the row as it was left while hidden.
    const first = await new Promise<number>((done) => requestAnimationFrame(() => done(view.buttons.length)));
    expect(first).toBe(items.length);
    expect(view.more).toBeNull();
  });

  it("measures a row that mounts undisplayed once it is shown, and does not collapse it first", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const host = document.createElement("div");
    host.style.width = "600px";
    host.style.display = "none";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<Toolbar label="Formatting" size="sm" items={items} />));
    await frames();
    host.style.display = "";
    const first = await new Promise<number>((done) => requestAnimationFrame(() => done(host.querySelectorAll('[data-ouro="toolbar"] button').length)));
    expect(first).toBe(items.length);
    await frames();
    expect(host.querySelector('[data-ouro-part="more"]')).toBeNull();
  });

  it("fits a row that mounts undisplayed in the frame after the observer reports it shown, never inside that report", async () => {
    const host = document.createElement("div");
    host.style.width = "160px";
    host.style.display = "none";
    document.body.append(host);
    mounted.push(host);
    // Observers report in the order they were made: this one, made before the row's, opens each delivery that reports the
    // row shown, and one made after the row's closes it. A commit inside the row's report lands between the two, and the
    // mutation records it makes are read in the checkpoint after the row's callback, while the delivery is still open.
    let delivering = false;
    const opens = new ResizeObserver(() => void (delivering = host.offsetHeight > 0));
    opens.observe(host);
    // No font event measures the row again: only the observer's report of the row shown can fit it.
    const fonts = vi.spyOn(document.fonts, "addEventListener").mockImplementation(() => {});
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<Toolbar label="Formatting" size="sm" items={Array.from({ length: 11 }, (_, index) => ({ label: `Action ${index + 1}`, icon: Icon, hideLabel: true }))} />));
    await frames();
    const bar = host.querySelector<HTMLElement>('[data-ouro="toolbar"]')!;
    const closes = new ResizeObserver(() => void (delivering = false));
    closes.observe(bar);
    const drawnInReport: boolean[] = [];
    const watch = new MutationObserver((records) => {
      if (records.some((record) => [...record.addedNodes].some((node) => node instanceof Element && node.matches("[data-ouro-toolbar-more]")))) drawnInReport.push(delivering);
    });
    watch.observe(bar, { childList: true });
    try {
      host.style.display = "";
      await expect.poll(() => bar.querySelector(":scope > [data-ouro-toolbar-more]")).not.toBeNull();
      expect(drawnInReport, "More drawn inside the observer's delivery").not.toContain(true);
    } finally {
      fonts.mockRestore();
      watch.disconnect();
      opens.disconnect();
      closes.disconnect();
    }
  });

  it("starts watching a new entry in the next frame, not in the commit that draws it", async () => {
    const view = await render(<Toolbar label="Formatting" items={[{ label: "Bold" }]} />, 600);
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const entries = () => observe.mock.calls.filter(([target]) => (target as Element).hasAttribute("data-ouro-toolbar-entry")).length;
    try {
      view.commit(<Toolbar label="Formatting" items={[{ label: "Bold" }, { label: "Italic" }]} />);
      expect(entries()).toBe(0);
      await frames();
      expect(entries()).toBeGreaterThan(0);
    } finally {
      observe.mockRestore();
    }
  });

  it("measures again for each face that changes the widths of labels no button shows, so a menu entry's room follows the font", async () => {
    const wide = fontFace("OuroToolbarLabelWide", "300%");
    const narrow = fontFace("OuroToolbarLabelNarrow", "50%");
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label, icon: Icon, hideLabel: true }));
    await render(
      <div lang="zxx" style={{ fontFamily: "OuroToolbarLabelNarrow, OuroToolbarLabelWide, sans-serif" }}>
        {inheritFont}
        <Toolbar label="Formatting" size="sm" items={items} />
      </div>,
      560,
    );
    await frames();
    const load = async (face: FontFace) => {
      document.fonts.add(face);
      return measuredWhile(() => act(async () => {
        await face.load();
        await document.fonts.ready;
      }));
    };
    try {
      expect(await load(wide)).toBeGreaterThan(0);
      expect(await load(narrow)).toBeGreaterThan(0);
    } finally {
      document.fonts.delete(wide);
      document.fonts.delete(narrow);
    }
  });

  it("keeps its row when a font loads in a browser whose canvas draws nothing", async () => {
    await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 560);
    await frames();
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    try {
      await act(async () => {
        document.fonts.dispatchEvent(new Event("loading"));
        await document.fonts.ready;
      });
      await frames();
      expect(document.querySelector('[role="toolbar"]')).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps its row when a font loads and the row holds no button", async () => {
    await render(<Toolbar label="Formatting" size="sm" items={[]} />, 560);
    await frames();
    await act(async () => {
      document.fonts.dispatchEvent(new Event("loading"));
      await document.fonts.ready;
    });
    await frames();
    expect(document.querySelector('[role="toolbar"]')).not.toBeNull();
  });

  it("reports no ResizeObserver loop error on first layout when an ancestor passive effect observes body, after a render long enough that React yields before that effect runs, and cancels pending resize frames on unmount", async () => {
    const errors: string[] = [];
    const record = (event: ErrorEvent) => void errors.push(String(event.message || event.error));
    window.addEventListener("error", record);
    function AncestorObserver({ children }: { children: ReactNode }) {
      useEffect(() => {
        const ro = new ResizeObserver(() => {});
        ro.observe(document.body);
        return () => ro.disconnect();
      }, []);
      return <>{children}</>;
    }
    // SlowRender makes React's scheduler yield before it runs the commit's passive effects, as a big page's first render
    // does: the frame lays out and the row's observer reports while AncestorObserver's effect is still pending.
    const host = document.createElement("div");
    host.style.width = "160px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    try {
      await new Promise<void>((done) =>
        requestAnimationFrame(() => {
          root.render(
            <AncestorObserver>
              <SlowRender />
              <Toolbar label="Formatting" size="sm" items={formatting} />
            </AncestorObserver>,
          );
          done();
        }),
      );
      await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
      await frames();

      // Resizing and unmounting before the deferred refit frame runs cancels that frame instead of reading a null root.
      host.style.width = "400px";
      await new Promise<void>((done) => {
        const after = new ResizeObserver(() => {
          after.disconnect();
          done();
        });
        after.observe(host.querySelector('[data-ouro="toolbar"]')!);
      });
      roots.splice(roots.indexOf(root), 1);
      await act(async () => root.unmount());
      await frames();

    } finally {
      window.removeEventListener("error", record);
    }
    expect(errors).toEqual([]);
  });

  it("paints its first frame already fitted at every width from 130 to 260 px, with More and nothing past the row, mounted at once or after a slow render", async () => {
    const found: string[] = [];
    for (const mode of ["at once", "after a slow render"] as const) {
      for (let width = 130; width <= 260; width += 10) {
        const host = document.createElement("div");
        host.style.width = `${width}px`;
        document.body.append(host);
        mounted.push(host);
        const root = createRoot(host);
        roots.push(root);
        // A frame lays the row out, and its observers report, before that frame paints: a read in the frame after it is
        // of the geometry that frame painted (DOM boxes read in a frame callback, not pixels captured from the screen).
        let laidOut = false;
        const layout = new ResizeObserver(() => void (laidOut = host.offsetHeight > 0));
        layout.observe(host);
        const painted = await new Promise<{ past: number; more: boolean }>((done) => {
          const read = () => {
            const bar = host.querySelector<HTMLElement>('[data-ouro="toolbar"]');
            if (!bar || !laidOut) return void requestAnimationFrame(read);
            const right = Math.max(...[...bar.children].map((child) => child.getBoundingClientRect().right));
            done({ past: Math.max(0, Math.round(right - bar.getBoundingClientRect().right)), more: bar.querySelector(":scope > [data-ouro-toolbar-more]") !== null });
          };
          requestAnimationFrame(() => {
            requestAnimationFrame(read);
            const row = <Toolbar label="Formatting" size="sm" items={Array.from({ length: 11 }, (_, index) => ({ label: `Action ${index + 1}`, icon: Icon, hideLabel: true }))} />;
            // At once is a synchronous mount from a task, as an event handler makes. A synchronous mount inside another frame
            // callback is the one it does not cover: the frame the row asks for runs a frame later, and that frame's only
            // hook before it paints is the observer's delivery, where a commit would run the page's pending passive effects.
            if (mode === "at once") setTimeout(() => flushSync(() => root.render(row)));
            else
              setTimeout(() =>
                root.render(
                  <>
                    <SlowRender />
                    {row}
                  </>,
                ),
              );
          });
        });
        layout.disconnect();
        if (painted.past !== 0 || !painted.more) found.push(`${mode}, ${width}px: ${painted.past}px past the row, More ${painted.more ? "drawn" : "missing"}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("reports no ResizeObserver loop error while the row's width changes at 390px", async () => {
    const view = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 390);
    await frames();
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => void errors.push(event.error ?? event.message);
    window.addEventListener("error", record);
    // A frame's callbacks run before it lays out and paints: the resize observer measures on the first frame after a
    // width change and applies the fit in the next frame, so the first two samples after a change are skipped.
    let skip = 0;
    const overflowed: number[] = [];
    let sampling = true;
    const sample = () => {
      const root = view.host.querySelector<HTMLElement>("[data-ouro=toolbar]")!;
      if (skip > 0) skip -= 1;
      else if (root.scrollWidth > root.clientWidth) overflowed.push(root.clientWidth);
      if (sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    try {
      for (const width of [200, 390, 150, 390]) {
        view.host.style.width = `${width}px`;
        skip = 2;
        await frames();
        await frames();
      }
    } finally {
      sampling = false;
      window.removeEventListener("error", record);
    }
    expect(errors).toEqual([]);
    expect(overflowed).toEqual([]);
  });

  it("waits for its first measure when a font starts loading before the first frame", async () => {
    const host = document.createElement("div");
    host.style.width = "130px";
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => void errors.push(event.error ?? event.message);
    window.addEventListener("error", record);
    try {
      // The font's measure starts again before any observer has reported, so the observers made at mount report first.
      await act(async () => {
        flushSync(() => root.render(<Toolbar label="Formatting" size="sm" items={formatting} />));
        document.fonts.dispatchEvent(new Event("loading"));
        await document.fonts.ready;
      });
      await frames();
    } finally {
      window.removeEventListener("error", record);
    }
    expect(errors).toEqual([]);
    expect(host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    expect(host.querySelectorAll("[data-ouro-toolbar-entry]").length).toBeLessThan(formatting.length);
  });

  it("measures again in the commit a font's loading asks for, so no frame shows More over a row that fits", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
    expect(view.more).toBeNull();
    await act(async () => {
      document.fonts.dispatchEvent(new Event("loading"));
      await document.fonts.ready;
    });
    // The measure's render shows More to read its width, and the same commit takes it away again.
    expect(view.more).toBeNull();
    await frames();
    expect(view.more).toBeNull();
  });

  it("keeps the More menu open on the same items when a font's loading re-measures a row that still fits as it did", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    expect(more).not.toBeNull();
    await userEvent.click(more!);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    const menuElement = menu.element();
    const itemElement = page.getByRole("menuitem").last().element();
    // Nothing a person sees changes size; the loading face only asks the row to check its widths again.
    await act(async () => {
      document.fonts.dispatchEvent(new Event("loading"));
      await document.fonts.ready;
    });
    await frames();
    // The re-measure must not tear the open menu down and stand a new one up in its place: the same
    // popup and the same item a person was pointing at stay in the page throughout.
    expect(menu.element()).toBe(menuElement);
    expect(itemElement.isConnected).toBe(true);
    await expect.element(menu).toBeVisible();
  });

  it("keeps the More menu open on the same button and items when the toolbar is resized while it is open", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    for (const width of ["600px", "120px"]) {
      const { host, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
      await userEvent.click(more!);
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      const menuElement = menu.element();
      const itemElement = page.getByRole("menuitem").last().element();
      // Room for every control, or less than before: either would move entries in or out of More under the person's pointer.
      host.style.width = width;
      await frames();
      await frames();
      expect(menu.element(), width).toBe(menuElement);
      expect(itemElement.isConnected, width).toBe(true);
      expect(host.querySelector("[data-ouro-toolbar-more]"), width).toBe(more);
      await expect.element(menu).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    }
  });

  it("re-fits a row it held for the menu once, when the menu closes, and not again the next time it closes", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { host, more, toolbar } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    // A fit draws every entry in the row for a moment to read More's width, so the row gains children each time it runs.
    const added = async (change: () => Promise<void>) => {
      let count = 0;
      const watch = new MutationObserver((records) => (count += records.reduce((sum, record) => sum + record.addedNodes.length, 0)));
      watch.observe(toolbar, { childList: true });
      try {
        await change();
        await frames();
        return count;
      } finally {
        watch.disconnect();
      }
    };
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    host.style.width = "150px";
    await frames();
    expect(await added(() => userEvent.keyboard("{Escape}"))).toBeGreaterThan(0);
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await userEvent.click(host.querySelector<HTMLElement>("[data-ouro-toolbar-more]")!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(await added(() => userEvent.keyboard("{Escape}"))).toBe(0);
  });

  it("fits the row it held once the menu closes, with focus on a control in the toolbar", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { host, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    host.style.width = "600px";
    await frames();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    // Every control fits now, so More goes, and focus, which the menu gave back to More, stays in the toolbar.
    await expect.poll(() => host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
    await frames();
    expect(document.activeElement?.closest('[data-ouro="toolbar"]')).toBe(host.querySelector('[data-ouro="toolbar"]'));
    expect(document.activeElement?.getAttribute("data-ouro-control")).toBe("toolbar");
  });

  it("hands focus to the toolbar once for a row it held, and leaves a later focus on the page alone", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { host, more, rerender } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    host.style.width = "600px";
    await frames();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement?.getAttribute("data-ouro-control")).toBe("toolbar");
    (document.activeElement as HTMLElement).blur();
    // A later render of the toolbar is no reason to take focus from the page.
    await rerender(<Toolbar label="Formatting" size="sm" items={[...items]} />);
    await frames();
    expect(document.activeElement).toBe(document.body);
  });

  it("gives focus back to More when the menu closes with Escape after a font's loading asked for a measure while it was open", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { host, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    await act(async () => {
      document.fonts.dispatchEvent(new Event("loading"));
      await document.fonts.ready;
    });
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await frames();
    await expect.poll(() => document.activeElement).toBe(host.querySelector("[data-ouro-toolbar-more]"));
  });

  it("leaves focus where a menu item's action put it when the menu closes after a font's loading asked for a measure", async () => {
    const outside = document.createElement("input");
    outside.setAttribute("aria-label", "Outside");
    outside.setAttribute("data-test-harness", "");
    document.body.append(outside);
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline"].map((label) => ({ label }));
    items.push({ label: "Strike", onClick: () => requestAnimationFrame(() => outside.focus()) });
    const { host, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    const wider = document.createElement("style");
    try {
      await userEvent.click(more!);
      await expect.element(page.getByRole("menu")).toBeVisible();
      // The face that loads sets the labels wider, so the font's loading does ask for a measure.
      wider.textContent = "[data-ouro-toolbar-entry], [data-ouro-toolbar-entry] button { font-size: 20px !important; }";
      document.head.append(wider);
      await act(async () => {
        document.fonts.dispatchEvent(new Event("loading"));
        await document.fonts.ready;
      });
      await page.getByRole("menuitem", { name: "Strike" }).click();
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
      await expect.poll(() => document.activeElement).toBe(outside);
      await frames();
      expect(document.activeElement).toBe(outside);
      expect(host.querySelector("[data-ouro-toolbar-more]")).not.toBeNull();
    } finally {
      wider.remove();
      outside.remove();
    }
  });

  it("draws the whole row without More when the entries a font's loading narrowed fit once the menu closes", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { host, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    const narrow = document.createElement("style");
    try {
      await userEvent.click(more!);
      await expect.element(page.getByRole("menu")).toBeVisible();
      // The face that finished loading is narrower: every entry now fits beside the others.
      narrow.textContent = "[data-ouro-toolbar-entry], [data-ouro-toolbar-entry] button { font-size: 6px !important; } [data-ouro-toolbar-entry] { width: 8px !important; min-width: 0 !important; padding: 0 !important; overflow: hidden !important; }";
      document.head.append(narrow);
      await act(async () => {
        document.fonts.dispatchEvent(new Event("loading"));
        await document.fonts.ready;
      });
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
      await frames();
      expect(host.querySelector("[data-ouro-toolbar-more]")).toBeNull();
      expect(host.querySelectorAll("[data-ouro-toolbar-entry]")).toHaveLength(items.length);
    } finally {
      narrow.remove();
    }
  });

  it("does not move focus to More when a font's loading measures the row while its menu is closed", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const { more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 160);
    expect(more).not.toBeNull();
    // Mounting measures the row too, and no menu held that measure back: focus stays where it was.
    await frames();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      document.fonts.dispatchEvent(new Event("loading"));
      await document.fonts.ready;
    });
    await frames();
    expect(document.activeElement).toBe(document.body);
  });

  it("measures its entries again when any one of them changes size, not only when all do", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
    expect(view.more).toBeNull();
    await frames();
    const wide = view.host.querySelectorAll<HTMLElement>("[data-ouro-toolbar-entry]")[1]!;
    wide.style.flexShrink = "0";
    wide.style.minWidth = "500px";
    await expect.poll(() => view.more).not.toBeNull();
  });

  it("does not measure again for an entry that changed by half a pixel, and does for more than that", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
    await frames();
    const entry = view.host.querySelector<HTMLElement>("[data-ouro-toolbar-entry]")!;
    const width = entry.getBoundingClientRect().width;
    entry.style.flexShrink = "0";
    entry.style.boxSizing = "border-box";
    const half = await measuredWhile(() => {
      entry.style.width = `${width + 0.5}px`;
    });
    expect(half).toBe(0);
    const more = await measuredWhile(() => {
      entry.style.width = `${width + 2}px`;
    });
    expect(more).toBeGreaterThan(0);
  });

  it("measures its entries again when the text grows without the row resizing, as with a larger root font size", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
    expect(view.more).toBeNull();
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    document.documentElement.style.fontSize = "48px";
    try {
      await expect.poll(() => view.more).not.toBeNull();
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });

  it("measures its entries again when the text shrinks without the row resizing, and shows the entries that fit again", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    document.documentElement.style.fontSize = "48px";
    try {
      const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
      await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(view.more).not.toBeNull();
      const shown = names(view.buttons.filter((button) => button !== view.more)).length;
      document.documentElement.style.fontSize = "";
      await expect.poll(() => view.more).toBeNull();
      expect(view.buttons).toHaveLength(4);
      expect(shown).toBeLessThan(4);
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });

  it("measures its entries again for every change in the text, not only the first", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic", "Underline", "Strike"].map((label) => ({ label }));
    const view = await render(<Toolbar label="Formatting" size="sm" items={items} />, 560);
    await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    try {
      document.documentElement.style.fontSize = "48px";
      await expect.poll(() => view.more).not.toBeNull();
      document.documentElement.style.fontSize = "";
      await expect.poll(() => view.more).toBeNull();
      document.documentElement.style.fontSize = "48px";
      await expect.poll(() => view.more).not.toBeNull();
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });

  it("listens for fonts once, and lets go of its listener and its observer when it unmounts", async () => {
    const items: ToolbarEntry[] = ["Bold", "Italic"].map((label) => ({ label }));
    const added = vi.spyOn(document.fonts, "addEventListener");
    const removed = vi.spyOn(document.fonts, "removeEventListener");
    const Native = window.ResizeObserver;
    const made: ResizeObserver[] = [];
    window.ResizeObserver = class extends Native {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        made.push(this);
      }
    };
    const disconnected = vi.spyOn(Native.prototype, "disconnect");
    try {
      const host = document.createElement("div");
      document.body.append(host);
      mounted.push(host);
      const root = createRoot(host);
      await act(async () => root.render(<Toolbar label="Formatting" size="sm" items={items} />));
      await act(async () => root.render(<Toolbar label="Formatting" size="sm" items={[...items]} />));
      expect(added.mock.calls.filter(([type]) => type === "loading")).toHaveLength(1);
      await act(async () => root.unmount());
      expect(removed.mock.calls.filter(([type]) => type === "loading")).toHaveLength(1);
      expect(made.length).toBeGreaterThan(0);
      for (const observer of made) expect(disconnected.mock.contexts).toContain(observer);
    } finally {
      window.ResizeObserver = Native;
    }
  });

  it("moves the controls that do not fit into a More menu at the end", async () => {
    const { buttons, more } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 200);
    expect(more).not.toBeNull();
    expect(more!.getAttribute("aria-label")).toBe("More");
    expect(more!.getAttribute("aria-haspopup")).toBe("menu");
    // Three dots, hidden from screen readers.
    expect(more!.querySelectorAll("svg[aria-hidden='true'] circle")).toHaveLength(3);
    const shown = names(buttons.filter((button) => button !== more));
    expect(shown.length).toBeLessThan(5);
    expect(shown).toEqual(["Bold", "Italic", "Insert link", "Bulleted list", "Numbered list"].slice(0, shown.length));
    // The row never sticks out of its box.
    const toolbar = more!.closest<HTMLElement>('[data-ouro="toolbar"]')!;
    expect(more!.getBoundingClientRect().right).toBeLessThanOrEqual(toolbar.getBoundingClientRect().right + 0.5);
    await userEvent.click(more!);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    const hidden = ["Bold", "Italic", "Insert link", "Bulleted list", "Numbered list"].slice(shown.length);
    for (const name of hidden) await expect.element(menu.getByText(name, { exact: true })).toBeVisible();
  });

  it("shows each hidden toggle as a checkbox item that shares its state, a button as an item that runs it, and a group under its label", async () => {
    const onClick = vi.fn();
    const onPressedChange = vi.fn();
    const items: ToolbarEntry[] = [
      { label: "Undo", icon: Icon, hideLabel: true },
      { type: "separator" },
      { type: "toggle", label: "Bold", shortcut: ["mod", "b"], defaultPressed: true, onPressedChange },
      { label: "Insert link", onClick },
      { type: "group", label: "Lists", items: [{ label: "Bulleted list" }] },
    ];
    const bar = await render(<Toolbar label="Formatting" size="sm" items={items} />, 130);
    const { more, rerender } = bar;
    expect(names([...more!.parentElement!.querySelectorAll("button")].filter((b) => b !== more))).toEqual(["Undo"]);
    await userEvent.click(more!);
    // The menu's open state is committed before the face loads, so the re-measure waits for it to close.
    await expect.element(page.getByRole("menu")).toBeVisible();
    // A face loading while the menu is open re-measures the row when it closes, which draws More anew.
    document.fonts.dispatchEvent(new Event("loading"));
    await document.fonts.ready;
    const bold = page.getByRole("menuitemcheckbox", { name: /Bold/ });
    await expect.element(bold).toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByRole("menu").getByRole("group", { name: "Lists" })).toBeVisible();
    // The menu starts after the row, with no separator at its top.
    expect(page.getByRole("menu").element().querySelector('[role="separator"]')).toBeNull();
    await userEvent.click(bold);
    expect(onPressedChange).toHaveBeenLastCalledWith(false);
    // A checkbox item keeps the menu open, so its new state shows at once.
    await expect.element(bold).toHaveAttribute("aria-checked", "false");
    await userEvent.click(page.getByRole("menuitem", { name: "Insert link" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    // A wider row shows Bold again, still off.
    await rerender(<Toolbar label="Formatting" size="sm" items={items} />);
    (bar.toolbar.parentElement as HTMLElement).style.width = "900px";
    await expect.poll(() => page.getByRole("button", { name: "Bold" }).query()).not.toBeNull();
    expect(page.getByRole("button", { name: "Bold" }).element().getAttribute("aria-pressed")).toBe("false");
  });

  it("sets each control's axAction as data-ax-action on the control in the row and on its More-menu item", async () => {
    const items: ToolbarEntry[] = [
      { label: "Undo", icon: Icon, hideLabel: true, axAction: "undo" },
      { type: "separator" },
      { type: "toggle", label: "Bold", axAction: "bold" },
      { label: "Insert link", axAction: "insert-link" },
      { type: "group", label: "Lists", items: [{ label: "Bulleted list" }] },
    ];
    const wide = await render(<Toolbar label="Formatting" size="sm" items={items} />, 900);
    expect(wide.more).toBeNull();
    expect(wide.buttons.map((button) => button.getAttribute("data-ax-action"))).toEqual(["undo", "bold", "insert-link", null]);
    wide.host.remove();
    const { buttons, more } = await render(<Toolbar label="Formatting" size="sm" items={items} />, 130);
    expect(buttons[0]!.getAttribute("data-ax-action")).toBe("undo");
    await userEvent.click(more!);
    await expect.element(page.getByRole("menuitemcheckbox", { name: "Bold" })).toHaveAttribute("data-ax-action", "bold");
    await expect.element(page.getByRole("menuitem", { name: "Insert link" })).toHaveAttribute("data-ax-action", "insert-link");
    await expect.element(page.getByRole("menuitem", { name: "Bulleted list" })).not.toHaveAttribute("data-ax-action");
  });

  it("names the More button with moreLabel, and disables it with the rest", async () => {
    const { more } = await render(
      <Toolbar label="Formatting" size="sm" moreLabel="More formatting" disabled items={formatting} />,
      200,
    );
    expect(more!.getAttribute("aria-label")).toBe("More formatting");
    // Everything is disabled, the More button too; it stays reachable with the arrow keys.
    expect(more!.getAttribute("aria-disabled")).toBe("true");
  });

  it("follows the row's width: narrower hides more, wider shows them again", async () => {
    const { host, buttons } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 900);
    expect(names(buttons)).toHaveLength(5);
    host.style.width = "160px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    host.style.width = "900px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    expect(host.querySelectorAll('[data-ouro="toolbar"] button')).toHaveLength(5);
  });

  it("keeps the row's one tab stop on a control in the row: the one focus was last in, a grouped one or More, or else the first", async () => {
    const { host, toolbar, buttons } = await render(
      <>
        <button type="button" data-test-harness="">Before</button>
        <Toolbar label="Formatting" size="sm" items={[{ type: "separator" }, ...formatting]} />
      </>,
      900,
    );
    const stops = () => [...toolbar.querySelectorAll<HTMLElement>('[data-ouro-control="toolbar"]')].filter((control) => control.tabIndex === 0);
    // A row that starts with a separator still starts its Tab order at its first control.
    expect(stops()).toEqual([buttons[0]]);
    // A grouped control keeps the stop.
    await act(async () => buttons[4]!.focus());
    expect(stops()).toEqual([buttons[4]]);
    // A control that moves into More while focus is elsewhere gives the stop back to the first control.
    await act(async () => (page.getByRole("button", { name: "Before" }).element() as HTMLElement).focus());
    host.style.width = "160px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    expect(stops()).toEqual([toolbar.querySelector('[data-ouro-control="toolbar"]')]);
    // More keeps the stop when focus was last on it.
    const more = host.querySelector<HTMLElement>('[data-ouro-part="more"]')!;
    await act(async () => more.focus());
    expect(stops()).toEqual([more]);
    // Once everything fits again, More goes and the first control has the stop.
    host.style.width = "900px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    expect(stops()).toEqual([toolbar.querySelector('[data-ouro-control="toolbar"]')]);
  });

  it("moves focus to More when the focused control moves into the menu", async () => {
    const { host, buttons } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 900);
    buttons[4]!.focus();
    host.style.width = "160px";
    await expect.poll(() => document.activeElement?.getAttribute("data-ouro-part")).toBe("more");
  });

  it("keeps focus where it is when the focused control still fits", async () => {
    const { host, buttons } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 900);
    buttons[0]!.focus();
    host.style.width = "200px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("measures again when the items or the size change", async () => {
    const { host, rerender } = await render(<Toolbar label="Formatting" size="sm" items={formatting.slice(0, 2)} />, 220);
    expect(host.querySelector('[data-ouro-part="more"]')).toBeNull();
    // A third control that still fits shows with the others.
    await rerender(<Toolbar label="Formatting" size="sm" items={formatting.slice(0, 4)} />);
    expect(host.querySelector('[data-ouro-part="more"]')).toBeNull();
    expect(host.querySelectorAll('[data-ouro="toolbar"] button')).toHaveLength(3);
    await rerender(<Toolbar label="Formatting" size="sm" items={formatting} />);
    expect(host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    await rerender(<Toolbar label="Formatting" size="sm" items={formatting.slice(0, 2)} />);
    expect(host.querySelector('[data-ouro-part="more"]')).toBeNull();
    // The same items at a larger size no longer fit.
    const labeled = ["One", "Two", "Three"].map((label) => ({ label }));
    host.style.width = "auto";
    await rerender(<Toolbar label="Formatting" size="sm" items={labeled} />);
    const toolbar = host.querySelector<HTMLElement>('[data-ouro="toolbar"]')!;
    host.style.width = `${toolbar.lastElementChild!.getBoundingClientRect().right - toolbar.getBoundingClientRect().left + 48 + 2}px`;
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    await rerender(<Toolbar label="Formatting" size="lg" items={labeled} />);
    expect(host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
  });

  it("leaves Home and End inside the More menu to the menu", async () => {
    const { more } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 160);
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    await expect.poll(() => page.getByRole("menu").getByRole("menuitem").all().length).toBeGreaterThan(1);
    const items = page.getByRole("menu").getByRole("menuitem").all();
    items[0]!.element().focus();
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(items.at(-1)!.element());
    expect(document.activeElement!.closest('[data-ouro="toolbar"]')).toBeNull();
    await userEvent.keyboard("{Escape}");
  });

  it("leaves Home and End from anything but its controls alone", async () => {
    const { toolbar, buttons } = await render(<Toolbar label="Formatting" items={formatting} />, 900);
    buttons[2]!.focus();
    const event = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
    toolbar.querySelector('[role="separator"]')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(buttons[2]);
  });

  it("takes no focus when it mounts too narrow", async () => {
    const { host } = await render(
      <>
        <textarea aria-label="Message" data-test-harness="" autoFocus />
        <Toolbar label="Formatting" size="sm" items={formatting} />
      </>,
      160,
    );
    expect(host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("subtracts its own padding from the room it has", async () => {
    const six = ["One", "Two", "Three", "Four", "Five", "Six"].map((label) => ({ label }));
    const { host, toolbar } = await render(<Toolbar label="Numbers" size="sm" items={six} />, 2000);
    const first = toolbar.firstElementChild!.getBoundingClientRect();
    const last = toolbar.lastElementChild!.getBoundingClientRect();
    // Room for every control with 10px to spare (the host's 48px of padding is inside its width), less than the 80px of padding px-10 adds.
    host.style.width = `${last.right - first.left + 48 + 10}px`;
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    const { host: padded } = await render(<Toolbar label="Numbers" size="sm" items={six} className="px-10" />, last.right - first.left + 48 + 10);
    expect(padded.querySelector('[data-ouro-part="more"]')).not.toBeNull();
  });

  it("moves focus to More when the first control to move is the focused one, and only then", async () => {
    const six = ["One", "Two", "Three", "Four", "Five", "Six"].map((label) => ({ label }));
    const { host, toolbar } = await render(
      <>
        <Toolbar label="Numbers" size="sm" items={six} />
        <textarea aria-label="Message" data-test-harness="" />
      </>,
      900,
    );
    host.style.width = "220px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).not.toBeNull();
    const kept = toolbar.querySelectorAll('[data-ouro-part="button"]').length;
    host.style.width = "900px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    // The first control that will move: its index is the count that stays.
    toolbar.querySelectorAll<HTMLElement>('[data-ouro-part="button"]')[kept]!.focus();
    host.style.width = "220px";
    await expect.poll(() => document.activeElement?.getAttribute("data-ouro-part")).toBe("more");
    // Focus elsewhere stays there through later resizes.
    host.querySelector("textarea")!.focus();
    host.style.width = "140px";
    await expect.poll(() => toolbar.querySelectorAll('[data-ouro-part="button"]').length).toBeLessThan(kept);
    host.style.width = "900px";
    await expect.poll(() => host.querySelector('[data-ouro-part="more"]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("shows a separator between hidden controls in the menu, and a control's own disabled there", async () => {
    const { more } = await render(
      <Toolbar
        label="Formatting"
        size="sm"
        items={[
          { label: "Undo", icon: Icon, hideLabel: true },
          { label: "Insert link" },
          { type: "separator" },
          { label: "Insert table", disabled: true },
          { type: "toggle", label: "Show grid", disabled: true },
        ]}
      />,
      120,
    );
    await userEvent.click(more!);
    await expect.element(page.getByRole("menu")).toBeVisible();
    const menu = page.getByRole("menu").element();
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1);
    await expect.element(page.getByRole("menuitem", { name: "Insert link" })).not.toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByRole("menuitem", { name: "Insert table" })).toHaveAttribute("aria-disabled", "true");
    await expect.element(page.getByRole("menuitemcheckbox", { name: "Show grid" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
  });

  it("keeps everything in the menu when nothing fits", async () => {
    const { buttons, more } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 40);
    expect(buttons).toEqual([more]);
  });
});

describe("Toolbar fit with separators", () => {
  const frames = () => act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  it("never draws a control past its own right edge at any width, a separator's margins counted", async () => {
    const { host, toolbar, buttons } = await render(<Toolbar label="Formatting" size="sm" items={formatting} />, 600);
    const past: string[] = [];
    for (let width = 600; width >= 60; width -= 3) {
      host.style.width = `${width}px`;
      await frames();
      const edge = toolbar.getBoundingClientRect().right - parseFloat(getComputedStyle(toolbar).paddingRight);
      for (const button of host.querySelectorAll<HTMLElement>('[data-ouro="toolbar"] button:not([data-ouro-part="more"])')) {
        const over = button.getBoundingClientRect().right - edge;
        if (over > 0.5) past.push(`${width}px: ${button.getAttribute("aria-label") ?? button.textContent} ends ${over.toFixed(1)} past`);
      }
    }
    expect(buttons.length).toBeGreaterThan(0);
    expect(past).toEqual([]);
  });
});

describe("Toolbar overflow arithmetic", () => {
  it("fits every entry when they and their gaps fit, with half a pixel of slack", () => {
    expect(fitCount([30, 30, 30], 30, 2, 94)).toBe(3);
    expect(fitCount([30, 30, 30], 30, 2, 93.5)).toBe(3);
    expect(fitCount([], 30, 2, 0)).toBe(0);
  });

  it("fits as many as leave room for More and its gap", () => {
    expect(fitCount([30, 30, 30], 30, 2, 93)).toBe(1);
    expect(fitCount([30, 30, 30], 30, 2, 94 - 0.6)).toBe(1);
    expect(fitCount([30, 30, 30, 30], 30, 2, 96)).toBe(2);
    expect(fitCount([30, 30, 30, 30], 30, 2, 93)).toBe(1);
    expect(fitCount([30, 30, 30], 30, 0, 60)).toBe(1);
    expect(fitCount([30, 30, 30], 30, 2, 20)).toBe(0);
    expect(fitCount([10, 50, 10], 20, 0, 60)).toBe(1);
  });

  it("leaves no gap before the first entry, and lets an entry end exactly at the edge", () => {
    // 15 fits beside More (10) and its gap (5) in 34, with no gap before it.
    expect(fitCount([15, 10, 10], 10, 5, 34)).toBe(1);
    // 9.5 ends exactly where More's room begins.
    expect(fitCount([9.5, 10, 10], 10, 0, 19)).toBe(1);
  });

  it("drops a separator at the end of the row and at the start of the menu", () => {
    const entries = [{ type: "toggle" }, { type: "separator" }, { type: "separator" }, { type: undefined }];
    expect(splitEntries(entries, 2)).toEqual({ visible: [{ type: "toggle" }], overflow: [{ type: undefined }] });
    expect(splitEntries(entries, 3)).toEqual({ visible: [{ type: "toggle" }], overflow: [{ type: undefined }] });
    expect(splitEntries(entries, 4)).toEqual({ visible: entries, overflow: [] });
    expect(splitEntries(entries, 0)).toEqual({ visible: [], overflow: [{ type: "toggle" }, { type: "separator" }, { type: "separator" }, { type: undefined }] });
  });
});

describe("Toolbar development messages", () => {
  const first = () => warn.mock.calls.map((call: unknown[]) => String(call[0]));

  it.each<[string, Record<string, unknown>, string]>([
    ["an unknown size", { size: "xl" }, '[ouro-ui] Toolbar: size="xl" is not a size. Fix: <Toolbar size="md">.'],
    ["an empty label", { label: "" }, '[ouro-ui] Toolbar: label is empty, so the toolbar has no name. Fix: <Toolbar label="Formatting">.'],
    [
      "an icon-only control with no icon",
      { items: [{ label: "Quote mark", hideLabel: true }] },
      '[ouro-ui] Toolbar: "Quote mark" hides its label without an icon. Fix: { label: "Quote mark", icon: QuotemarkIcon, hideLabel: true }.',
    ],
    [
      "a shortcut as a string",
      { items: [{ type: "group", label: "Text", items: [{ label: "Bold", shortcut: "mod+b" as never }] }] },
      '[ouro-ui] Toolbar: "Bold" has shortcut="mod+b", a string; shortcut takes an array. Fix: { shortcut: ["mod", "b"] }.',
    ],
    [
      "a group with no label",
      { items: [{ label: "Undo" }, { type: "group", label: "", items: [{ label: "Bold" }] }] },
      "[ouro-ui] Toolbar: a group's label is empty, so screen readers cannot name it. Fix: { type: \"group\", label: \"Lists\", items: […] }.",
    ],
    [
      "children",
      { children: "Bold" as never },
      '[ouro-ui] Toolbar: children is not a prop; the controls come from items. Fix: <Toolbar items={[{ label: "Bold", type: "toggle" }]}>.',
    ],
    ["orientation", { orientation: "vertical" as never }, "[ouro-ui] Toolbar: orientation is not a prop; a Toolbar is a row. Fix: <Toolbar label=\"Formatting\" items={…}>."],
    ["actions", { actions: [] as never }, "[ouro-ui] Toolbar: actions is not a prop. Fix: <Toolbar items={[…]}>."],
  ])("names the fix for %s", async (_case, extra, message) => {
    await render(<Toolbar {...({ label: "Formatting", items: [{ label: "Redo" }], ...extra } as ToolbarProps)} />, 900);
    expect(first()).toContain(message);
  });

  it("renders the default size for an unknown one", async () => {
    const { toolbar } = await render(<Toolbar label="Formatting" size={"xl" as never} items={[{ label: "Undo" }]} />, 900);
    expect(toolbar.getAttribute("data-size")).toBe("md");
  });

  it("names the fix for an appearance class", async () => {
    await render(<Toolbar label="Formatting" className="bg-red-500 mt-2" items={[{ label: "Undo" }]} />, 900);
    expect(first().some((text: string) => text === '[ouro-ui] Toolbar: "bg-red-500" sets appearance, and className is for layout only. Fix: remove "bg-red-500"; Toolbar takes its colors from the theme.')).toBe(true);
  });

  it("throws with the fix when two controls share a label", () => {
    expect(() =>
      renderToString(
        <Toolbar
          label="Formatting"
          items={[{ label: "Bold" }, { type: "separator" }, { label: "Italic" }, { type: "separator" }, { type: "group", label: "More", items: [{ label: "Bold" }] }]}
        />,
      ),
    ).toThrow('[ouro-ui] Toolbar: two controls are labeled "Bold". Fix: give each control its own label.');
  });

  it("is quiet for a valid toolbar", async () => {
    await render(<Toolbar label="Formatting" items={formatting} />, 900);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Toolbar server rendering", () => {
  it("renders every control on the server and hydrates with no warning", async () => {
    onPlatform("macOS");
    const error = vi.spyOn(console, "error");
    const node = <Toolbar label="Formatting" items={formatting} />;
    const html = renderToString(node);
    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Formatting"');
    expect(html).toContain('data-ouro="toolbar"');
    expect(html).toContain('aria-keyshortcuts="Control+B Meta+B"');
    const host = document.createElement("div");
    host.style.width = "900px";
    host.innerHTML = html;
    document.body.append(host);
    mounted.push(host);
    const recoverable = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    // The row settles in the resize observer's first report, before the first paint.
    await frame();
    expect(host.querySelectorAll("button")).toHaveLength(5);
    // Once hydrated, each control names only the platform's modifier.
    expect(host.querySelector('[data-ouro-toolbar-entry="0"]')!.getAttribute("aria-keyshortcuts")).toBe("Meta+B");
    expect(host.querySelector('[data-ouro-toolbar-entry="3"]')!.getAttribute("aria-keyshortcuts")).toBe("Meta+K");
  });
});
