import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { Toolbar } from "~/components/ouro/toolbar/toolbar";
import { PaneHeader } from "~/components/ouro/pane-header/pane-header";
import { act } from "~/lib/ouro/testing/act";
import { contrastRatio } from "~/lib/ouro/testing/color";
import { pageCss } from "~/lib/ouro/testing/page-css";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.width = "400px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, header: host.querySelector<HTMLElement>('[data-ouro="pane-header"]')! };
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

describe("PaneHeader", () => {
  it("is a header with the title first, the controls after it and the actions pinned to the end", async () => {
    const { header } = await render(<PaneHeader title={<b>Calendar</b>} controls={<button type="button">Today</button>} actions={<button type="button">New</button>} />);
    expect(header.tagName).toBe("HEADER");
    const [title, controls, actions] = [header.querySelector("b")!, header.querySelectorAll("button")[0]!, header.querySelectorAll("button")[1]!].map((element) => element.getBoundingClientRect());
    expect(title!.right).toBeLessThanOrEqual(controls!.left);
    expect(controls!.right).toBeLessThanOrEqual(actions!.left);
    expect(Math.round(actions!.right)).toBe(Math.round(header.getBoundingClientRect().right));
    expect(Math.abs(title!.top + title!.height / 2 - (actions!.top + actions!.height / 2))).toBeLessThan(1);
  });

  it("renders only the slots it is given, with children after the controls", async () => {
    const { header } = await render(<PaneHeader title="Plain">{" more"}</PaneHeader>);
    expect(header.textContent).toBe("Plain more");
    expect(header.querySelector('[data-slot="pane-header-actions"]')).toBeNull();
  });

  it("forwards a ref, passes attributes through, and its margin is the app's", async () => {
    let element: HTMLElement | null = null;
    const { header } = await render(<PaneHeader title="Ref" className="mb-8" id="top" ref={(node) => void (element = node)} />);
    expect(element).toBe(header);
    expect(header.id).toBe("top");
    expect(getComputedStyle(header).marginBottom).toBe("32px");
  });

  it("names its root pane-header, unless the app names it", async () => {
    const { header } = await render(<PaneHeader title="Named" />);
    expect(header.getAttribute("data-slot")).toBe("pane-header");
    const { header: renamed } = await render(<PaneHeader title="Renamed" data-slot="inbox-header" />);
    expect(renamed.getAttribute("data-slot")).toBe("inbox-header");
  });

  it("keeps a long title inside the row, with the actions still in view", async () => {
    const { header } = await render(<PaneHeader title={<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{"A very long pane title ".repeat(20)}</span>} actions={<button type="button">New</button>} />);
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  });
});

describe("PaneHeader glass", () => {
  it("keeps the title readable on its glass pill in light and dark", async () => {
    const wasDark = document.documentElement.classList.contains("dark");
    await commands.emulateMedia({ contrast: "more" });
    try {
      const { header } = await render(<PaneHeader floating title={<span data-glass-title="">Calendar</span>} />);
      const pill = header.querySelector<HTMLElement>('[data-slot="pane-header-pill"]')!;
      const title = header.querySelector<HTMLElement>("[data-glass-title]")!;
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        const pillStyle = getComputedStyle(pill);
        expect(contrastRatio(getComputedStyle(title).color, pillStyle.backgroundColor), dark ? "dark" : "light").toBeGreaterThanOrEqual(4.5);
        expect(pillStyle.backdropFilter).toBe("none");
      }
    } finally {
      document.documentElement.classList.toggle("dark", wasDark);
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });
});

describe("PaneHeader development messages", () => {
  it.each([
    ["heading", { heading: "Calendar" }, "heading is not a prop", '<PaneHeader title="Calendar" />'],
    ["action", { action: null }, "action is not a prop", "<PaneHeader actions={<Button>New</Button>} />"],
  ])("names the fix for %s", async (_name, props, message, fix) => {
    await render(<PaneHeader {...(props as object)} />);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] PaneHeader: ${message}. Fix: ${fix}.`);
  });

  it("warns once about an appearance class", async () => {
    await render(<PaneHeader title="T" className="bg-red-500" />);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[ouro-ui] PaneHeader: "bg-red-500"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('remove "bg-red-500"; PaneHeader sets its own look from the theme'));
  });

  it("names the fix for floating with flush, and renders floating", async () => {
    const { header } = await render(<PaneHeader floating flush title="Both" />);
    expect(header.hasAttribute("data-floating")).toBe(true);
    expect(header.hasAttribute("data-flush")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[ouro-ui] PaneHeader: floating and flush are two looks, so it rendered floating. Fix: <PaneHeader flush scrolled={scrolled} />.");
  });

  it("says nothing about floating or flush when only one of them is passed", async () => {
    const { header: floating } = await render(<PaneHeader floating title="Floating" />);
    expect(floating.hasAttribute("data-floating")).toBe(true);
    const { header: flush } = await render(<PaneHeader flush title="Flush" />);
    expect(flush.hasAttribute("data-flush")).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("names the fix for scrolled on a header that is not flush", async () => {
    const { header } = await render(<PaneHeader scrolled title="Flat" />);
    expect(header.hasAttribute("data-scrolled")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[ouro-ui] PaneHeader: scrolled changes only a flush header. Fix: <PaneHeader flush scrolled={scrolled} />.");
  });
});

describe("PaneHeader floating", () => {
  it("holds the title and controls in one pill and the actions in another, at the end", async () => {
    const { header } = await render(<PaneHeader floating title={<b>Calendar</b>} controls={<button type="button">Today</button>} actions={<button type="button">New</button>} />);
    const pills = header.querySelectorAll<HTMLElement>(":scope > div");
    expect(pills).toHaveLength(2);
    expect(pills[0]!.querySelector("b")).not.toBeNull();
    expect(pills[0]!.querySelector("button")!.textContent).toBe("Today");
    expect(pills[1]!.querySelector("button")!.textContent).toBe("New");
    expect(pills[0]!.getBoundingClientRect().height).toBe(44);
    expect(pills[1]!.getBoundingClientRect().right).toBeGreaterThan(pills[0]!.getBoundingClientRect().right);
  });

  it("draws a pill for the title, the controls or the children alone, and the actions pill only when there are actions", async () => {
    const only = async (node: ReactNode) => (await render(node)).header.querySelectorAll<HTMLElement>(":scope > div");
    const title = await only(<PaneHeader floating title={<b>Calendar</b>} />);
    expect([...title].map((p) => p.dataset.slot)).toEqual(["pane-header-pill"]);
    const controls = await only(<PaneHeader floating controls={<button type="button">Today</button>} />);
    expect([...controls].map((p) => p.dataset.slot)).toEqual(["pane-header-pill"]);
    const children = await only(<PaneHeader floating>Hello</PaneHeader>);
    expect([...children].map((p) => p.dataset.slot)).toEqual(["pane-header-pill"]);
    const actions = await only(<PaneHeader floating actions={<button type="button">New</button>} />);
    expect([...actions].map((p) => p.dataset.slot)).toEqual(["pane-header-actions"]);
    const none = await only(<PaneHeader floating />);
    expect(none).toHaveLength(0);
  });

  it("keeps a Toolbar in the actions inside the head as the head narrows then widens again", async () => {
    const items = ["Reply", "Reply all", "Archive", "Delete", "Forward", "Flag"].map((label) => ({ label, hideLabel: true, onClick: () => {} }));
    const { host, header } = await render(
      <PaneHeader floating title={<b style={{ display: "inline-block", width: 300 }}>Inbox</b>} actions={<Toolbar label="Message" size="sm" items={items} menu={[{ label: "Print", onClick: () => {} }]} />} />,
    );
    for (const width of [900, 360, 610]) {
      host.style.width = `${width}px`;
      const actions = header.querySelector<HTMLElement>("[data-slot=pane-header-actions]")!;
      await vi.waitFor(() => {
        const edge = header.getBoundingClientRect().right;
        expect(actions.getBoundingClientRect().right).toBeLessThanOrEqual(edge + 0.5);
        expect(Math.max(...[...actions.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right))).toBeLessThanOrEqual(edge + 0.5);
      }, { timeout: 10_000 });
    }
  });
});

/** A colour, such as `var(--background)`, as the page computes it for a background or a border. */
function themeColor(value: string, property: "backgroundColor" | "borderBottomColor" = "backgroundColor"): string {
  const probe = document.createElement("div");
  probe.style.border = "0 solid transparent";
  probe.style[property] = value;
  document.body.append(probe);
  const computed = getComputedStyle(probe)[property];
  probe.remove();
  return computed;
}

/** Whether every property a transition runs on is a colour, as reduced motion allows. */
const onlyColours = (properties: string) => properties.split(", ").every((property) => /color$|^fill$|^stroke$|^--tw-gradient-/.test(property));

/** Resolves once the header's own transitions have finished, so its computed colours are their end values. */
async function settled(header: HTMLElement) {
  await expect.poll(() => header.getAnimations().filter((animation) => animation instanceof CSSTransition).length).toBe(0);
}

describe("PaneHeader flush", () => {
  it("is one row 52px tall on the pane's surface, with neither pills nor an edge", async () => {
    const { header } = await render(<PaneHeader flush title={<b>Calendar</b>} controls={<button type="button">Today</button>} actions={<button type="button">New</button>} />);
    const style = getComputedStyle(header);
    expect(header.getAttribute("data-flush")).toBe("");
    expect(header.hasAttribute("data-scrolled")).toBe(false);
    expect(header.hasAttribute("data-floating")).toBe(false);
    expect(header.getBoundingClientRect().height).toBe(52);
    expect(header.querySelector('[data-slot="pane-header-pill"]')).toBeNull();
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(style.backdropFilter).toBe("none");
    expect(style.borderBottomColor).toBe("rgba(0, 0, 0, 0)");
    expect(parseFloat(style.borderTopWidth) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)).toBe(0);
    const actions = header.querySelector<HTMLElement>('[data-slot="pane-header-actions"]')!.getBoundingClientRect();
    expect(Math.round(header.getBoundingClientRect().right - actions.right)).toBe(parseFloat(style.paddingInlineEnd));
  });

  it("draws at full opacity from its first frame when flush, with no arrival fade", async () => {
    const { header } = await render(<PaneHeader flush title="Inbox" />);
    expect(header.getAnimations()).toEqual([]);
    expect(getComputedStyle(header).opacity).toBe("1");
  });

  it("renders only the slots it is given when flush", async () => {
    const { header } = await render(<PaneHeader flush title="Plain">{" more"}</PaneHeader>);
    expect(header.textContent).toBe("Plain more");
    expect(header.querySelector('[data-slot="pane-header-actions"]')).toBeNull();
  });

  it("turns to glass with a hairline under it when scrolled, over the fast duration", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<PaneHeader flush title="Inbox" />));
    const header = host.querySelector<HTMLElement>('[data-ouro="pane-header"]')!;
    const style = getComputedStyle(header);
    const properties = style.transitionProperty.split(", ");
    expect(properties).toEqual(expect.arrayContaining(["background-color", "border-color"]));
    expect(onlyColours(style.transitionProperty)).toBe(true);
    const fast = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ouro-duration-fast")) / 1000;
    expect(new Set(style.transitionDuration.split(", ").map(parseFloat))).toEqual(new Set([fast]));
    await act(async () => root.render(<PaneHeader flush scrolled title="Inbox" />));
    expect(header.getAttribute("data-scrolled")).toBe("");
    await settled(header);
    expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(style.backdropFilter).toContain("blur");
    expect(style.backgroundColor).toBe(themeColor("color-mix(in oklab, var(--background) 80%, transparent)"));
    expect(style.borderBottomColor).toBe(themeColor("color-mix(in oklab, var(--border) 60%, transparent)", "borderBottomColor"));
    expect(header.getBoundingClientRect().height).toBe(52);
    await act(async () => root.render(<PaneHeader flush scrolled={false} title="Inbox" />));
    expect(header.hasAttribute("data-scrolled")).toBe(false);
    await settled(header);
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("changes only its colours when scrolled with reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    try {
      const { header } = await render(<PaneHeader flush scrolled title="Inbox" />);
      expect(getComputedStyle(header).transitionProperty).toContain("background-color");
      expect(onlyColours(getComputedStyle(header).transitionProperty)).toBe(true);
    } finally {
      await commands.emulateMedia({ reducedMotion: "no-preference" });
    }
  });

  it("is a solid surface when scrolled with reduced transparency or more contrast", async () => {
    const { header } = await render(<PaneHeader flush scrolled title="Inbox" />);
    const style = getComputedStyle(header);
    await settled(header);
    // Test browsers cannot ask for reduced transparency, so the page's own rules for it apply to every page here.
    const reduced = document.createElement("style");
    reduced.textContent = pageCss().replace(/@media ?\(prefers-reduced-transparency: ?reduce\)/g, "@media all");
    expect(reduced.textContent).not.toBe(pageCss());
    document.head.append(reduced);
    mounted.push(reduced);
    await expect.poll(() => style.backgroundColor).toBe(themeColor("var(--background)"));
    expect(style.backdropFilter).toBe("none");
    reduced.remove();
    await commands.emulateMedia({ contrast: "more" });
    try {
      await expect.poll(() => style.backgroundColor).toBe(themeColor("var(--background)"));
      await expect.poll(() => style.borderBottomColor).toBe(style.color);
      expect(style.backdropFilter).toBe("none");
    } finally {
      await commands.emulateMedia({ contrast: "no-preference" });
    }
  });
});
