import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { ColorSchemeToggle } from "~/components/ouro/color-scheme-toggle/color-scheme-toggle";
import { Menu } from "~/components/ouro/menu/menu";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { Toggle } from "~/components/ouro/toggle/toggle";
import { act } from "~/lib/ouro/testing/act";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    root,
    get header() {
      return host.querySelector<HTMLElement>('[data-ouro="page-header"]')!;
    },
    part(name: string) {
      return host.querySelector<HTMLElement>(`[data-slot="page-header-${name}"]`);
    },
  };
}

function muted() {
  const element = document.createElement("span");
  element.style.color = "var(--muted-foreground)";
  document.body.append(element);
  mounted.push(element);
  return getComputedStyle(element).color;
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await page.viewport(414, 896);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const full = (
  <PageHeader
    breadcrumb={<nav aria-label="Breadcrumb">Home / Settings</nav>}
    media={<img alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='200'/%3E" />}
    eyebrow="Settings"
    title="Billing"
    description="Your plan, invoices and payment method."
    actions={<button type="button">Change plan</button>}
  >
    <span>Pro plan</span>
  </PageHeader>
);

describe("PageHeader", () => {
  it("is the page's h1 with the eyebrow above it and the description under it, both muted", async () => {
    const { header, part } = await render(full);
    await expect.element(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
    expect(header.tagName).toBe("DIV");
    expect(part("eyebrow")!.textContent).toBe("Settings");
    expect(getComputedStyle(part("eyebrow")!).color).toBe(muted());
    expect(getComputedStyle(part("description")!).color).toBe(muted());
    const heading = header.querySelector("h1")!;
    expect(part("eyebrow")!.getBoundingClientRect().bottom).toBeLessThanOrEqual(heading.getBoundingClientRect().top);
    expect(part("description")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(heading.getBoundingClientRect().bottom);
    expect(getComputedStyle(part("eyebrow")!).marginTop).toBe("0px");
    expect(header.textContent).toContain("Pro plan");
  });

  it("puts the trail and the image above the title, the image at full width", async () => {
    const { header, part } = await render(<div style={{ width: 800 }}>{full}</div>);
    const title = header.querySelector("h1")!.getBoundingClientRect();
    const media = part("media")!.getBoundingClientRect();
    expect(part("breadcrumb")!.getBoundingClientRect().bottom).toBeLessThanOrEqual(media.top);
    expect(media.bottom).toBeLessThanOrEqual(title.top);
    expect(media.width).toBe(800);
    expect(part("media")!.querySelector("img")!.getBoundingClientRect().width).toBe(800);
  });

  const plainIcon = (name: string) => (
    <Button key={name} variant="plain" tone="secondary" aria-label={name}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16" stroke="currentColor" /></svg>
    </Button>
  );
  const middle = (box: DOMRect) => box.top + box.height / 2;
  function firstLine(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0]!;
  }

  it.each([
    [320, "ltr"],
    [390, "ltr"],
    [390, "rtl"],
    [1440, "ltr"],
  ] as const)("puts a single icon button level with the title at %ipx in %s, under any eyebrow", async (width, dir) => {
    await page.viewport(width, 844);
    const { host, header, part } = await render(
      <div dir={dir} style={{ maxWidth: 576, paddingInline: 16 }}>
        <PageHeader eyebrow="Account" title="Settings" description="Your profile and how we reach you." actions={<ColorSchemeToggle />} />
      </div>,
    );
    const title = firstLine(part("title")!);
    const icon = host.querySelector("button svg")!.getBoundingClientRect();
    const action = part("actions")!.getBoundingClientRect();
    expect(Math.abs(middle(icon) - middle(title))).toBeLessThanOrEqual(4);
    if (dir === "ltr") {
      expect(icon.left).toBeGreaterThanOrEqual(title.right);
      expect(action.right).toBeCloseTo(header.getBoundingClientRect().right, 0);
    } else {
      expect(icon.right).toBeLessThanOrEqual(title.left);
      expect(action.left).toBeCloseTo(header.getBoundingClientRect().left, 0);
    }
    expect(part("description")!.getBoundingClientRect().top).toBeLessThanOrEqual(action.bottom + 8);
  });

  it("keeps a single icon button level with the first line of a title that wraps", async () => {
    await page.viewport(390, 844);
    const { host, part } = await render(
      <PageHeader title="Everything we cooked for the family over the long winter" actions={<ColorSchemeToggle />} />,
    );
    const title = part("title")!;
    const line = firstLine(title);
    expect(title.getBoundingClientRect().height).toBeGreaterThan(line.height * 1.8);
    expect(Math.abs(middle(host.querySelector("button svg")!.getBoundingClientRect()) - middle(line))).toBeLessThanOrEqual(4);
  });

  it.each([
    [390, "lg", 1],
    [1440, "lg", 1],
    [1440, "md", 2],
  ] as const)("centres a single icon button on the title's first line at %ipx with size %s and level %i", async (width, size, level) => {
    await page.viewport(width, 844);
    const { host, part } = await render(<PageHeader title="Plan" size={size} level={level} actions={<ColorSchemeToggle />} />);
    const icon = host.querySelector("button svg")!.getBoundingClientRect();
    expect(Math.abs(middle(icon) - middle(firstLine(part("title")!)))).toBeLessThanOrEqual(4);
    const [line, titleType] = [getComputedStyle(part("actions")!, "::before"), getComputedStyle(part("title")!)];
    expect([line.fontSize, line.lineHeight]).toEqual([titleType.fontSize, titleType.lineHeight]);
  });

  it("starts every line of plain icon buttons in line with the title", async () => {
    await page.viewport(390, 844);
    const { part } = await render(
      <div style={{ width: 240, marginInline: 24 }}>
        <PageHeader title="Settings" actions={["Undo", "Redo", "Pin", "Copy", "Move", "Share"].map(plainIcon)} />
      </div>,
    );
    const icons = [...part("actions")!.querySelectorAll("svg")].map((icon) => icon.getBoundingClientRect());
    const starts = icons.filter((icon, index) => index === 0 || icon.top > icons[index - 1]!.bottom);
    expect(starts).toHaveLength(2);
    for (const icon of starts) expect(Math.abs(icon.left - part("title")!.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
  });

  it.each([
    ["leads them", ["Undo", "Redo", "Pin", "Copy"]],
    ["is the only one", []],
  ])("keeps its actions where they are while a menu that %s is open", async (_place, others) => {
    await page.viewport(390, 844);
    const { part } = await render(
      <div style={{ width: 300, marginInline: 24 }}>
        <PageHeader
          title="Settings"
          description="Your profile and how we reach you."
          actions={[<Menu key="more" trigger={plainIcon("More")} items={[{ label: "Archive" }]} />, ...others.map(plainIcon)]}
        />
      </div>,
    );
    const lefts = () => [...part("actions")!.querySelectorAll("button")].map((button) => button.getBoundingClientRect().left);
    const closed = lefts();
    await page.getByRole("button", { name: "More" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    await expect.poll(lefts).toEqual(closed);
  });

  it.each([
    ["ltr", 390, "icon buttons", ["Undo", "Redo", "Pin", "Copy", "Move"].map(plainIcon), "svg"],
    ["rtl", 390, "icon buttons", ["Undo", "Redo", "Pin", "Copy", "Move"].map(plainIcon), "svg"],
    ["ltr", 1440, "icon buttons", ["Undo", "Redo", "Pin", "Copy", "Move"].map(plainIcon), "svg"],
    ["ltr", 390, "a scheme toggle", [<ColorSchemeToggle key="scheme" />, ...["Undo", "Redo", "Pin", "Copy"].map(plainIcon)], "svg"],
    ["ltr", 1440, "a scheme toggle", [<ColorSchemeToggle key="scheme" />, ...["Undo", "Redo", "Pin", "Copy"].map(plainIcon)], "svg"],
    ["ltr", 390, "a plain label", [<Button key="a" variant="plain">Duplicate</Button>, <Button key="b">Publish now</Button>], "[data-ouro-label]"],
    ["ltr", 390, "a filled button", [<Button key="a">Duplicate</Button>, <Button key="b">Publish now</Button>], "button"],
  ] as const)("starts a wrapped action row in line with the text in %s at %ipx, led by %s", async (dir, width, _led, actions, mark) => {
    await page.viewport(width, 844);
    const { header, part } = await render(
      <div dir={dir} style={{ width: 300, marginInline: 24 }}>
        <PageHeader title="Settings" description="Your profile and how we reach you." actions={actions} />
      </div>,
    );
    const title = part("title")!.getBoundingClientRect();
    const row = part("actions")!;
    const first = row.querySelector(mark)!.getBoundingClientRect();
    expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(part("description")!.getBoundingClientRect().bottom);
    expect(Math.abs(dir === "ltr" ? first.left - title.left : first.right - title.right)).toBeLessThanOrEqual(1);
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  });

  it("keeps the usual space between a plain button and a filled one", async () => {
    await page.viewport(390, 844);
    const { part } = await render(<PageHeader title="Settings" actions={[<Button key="a" variant="plain">Copy</Button>, <Button key="b">Save</Button>]} />);
    const [plain, filled] = [...part("actions")!.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
    expect(filled!.left - plain!.right).toBeCloseTo(parseFloat(getComputedStyle(part("actions")!).columnGap), 0);
  });

  it("keeps the usual space between a plain toggle and the plain button after it", async () => {
    await page.viewport(390, 844);
    const { part } = await render(<PageHeader title="Settings" actions={[<Toggle key="a" label="Pin" />, <Button key="b" variant="plain">Copy</Button>]} />);
    const [toggle, plain] = [...part("actions")!.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
    expect(plain!.left - toggle!.right).toBeCloseTo(parseFloat(getComputedStyle(part("actions")!).columnGap), 0);
  });

  it("gives several text buttons their own row on a phone rather than squeeze the title", async () => {
    await page.viewport(390, 844);
    const { header, part } = await render(
      <div style={{ paddingInline: 16 }}>
        <PageHeader title="Plan" description="What you pay and when." actions={<><Button>Share</Button><Button>Copy</Button><Button>Edit</Button></>} />
      </div>,
    );
    expect(part("actions")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(part("description")!.getBoundingClientRect().bottom);
    expect(part("heading")!.getBoundingClientRect().width).toBeCloseTo(header.getBoundingClientRect().width, 0);
  });

  it("moves actions below the heading before a title word splits in a narrow pane on a wide screen", async () => {
    await page.viewport(951, 669);
    const { host, part } = await render(
      <PageHeader size="lg" title="Weeknight Dinners" actions={<button type="button" style={{ width: 148 }}>Share</button>} />,
    );
    await document.fonts.ready;
    const title = part("title")!;
    const actions = part("actions")!;
    const word = document.createRange();
    word.setStart(title.firstChild!, 0);
    word.setEnd(title.firstChild!, "Weeknight".length);
    const gap = parseFloat(getComputedStyle(part("row")!).columnGap);
    const beside = word.getBoundingClientRect().width + gap + actions.getBoundingClientRect().width;
    host.style.width = `${beside - 12}px`;
    expect(word.getClientRects()).toHaveLength(1);
    expect(actions.getBoundingClientRect().top).toBeGreaterThanOrEqual(title.getBoundingClientRect().bottom);
    host.style.width = `${beside + 12}px`;
    expect(word.getClientRects()).toHaveLength(1);
    expect(actions.getBoundingClientRect().left).toBeGreaterThanOrEqual(title.getBoundingClientRect().right);
  });

  it("breaks a title word wider than the whole pane without pushing the actions outside", async () => {
    await page.viewport(951, 669);
    const { host, header, part } = await render(
      <PageHeader title={"W".repeat(64)} size="lg" actions={<button type="button">Share</button>} />,
    );
    host.style.width = "320px";
    const word = document.createRange();
    word.selectNodeContents(part("title")!);
    expect(word.getClientRects().length).toBeGreaterThan(1);
    expect(header.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
    expect(part("actions")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(part("title")!.getBoundingClientRect().bottom);
  });

  it("heads a section as an h2 with level={2}", async () => {
    await render(<PageHeader level={2} title="Members" />);
    await expect.element(page.getByRole("heading", { level: 2, name: "Members" })).toBeVisible();
    expect(warn).not.toHaveBeenCalled();
  });

  it("sets a larger title with size lg", async () => {
    const { host } = await render(
      <>
        <PageHeader title="Regular" />
        <PageHeader title="Large" size="lg" />
        <PageHeader title="Section" level={2} />
      </>,
    );
    const [regular, large, section] = [...host.querySelectorAll("h1, h2")].map((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(large).toBeGreaterThan(regular!);
    expect(regular).toBeGreaterThan(section!);
  });

  it("renders only the title when it has nothing else", async () => {
    const { header } = await render(<PageHeader title="Plain" />);
    expect(header.querySelector('[data-slot="page-header-breadcrumb"], [data-slot="page-header-media"], [data-slot="page-header-eyebrow"], [data-slot="page-header-description"], [data-slot="page-header-actions"], [data-slot="page-header-extra"]')).toBeNull();
    const titleStyle = getComputedStyle(header.querySelector<HTMLElement>('[data-slot="page-header-title"]')!);
    expect(titleStyle.minWidth).toBe("0px");
    expect(titleStyle.overflowWrap).toBe("break-word");
    expect(header.textContent).toBe("Plain");
  });

  it("draws a line under itself with divider", async () => {
    const { header } = await render(<PageHeader title="Ruled" divider />);
    const style = getComputedStyle(header);
    expect(style.borderBottomWidth).toBe("1px");
    expect(style.borderTopWidth).toBe("0px");
    const probe = document.createElement("span");
    probe.style.borderColor = "var(--border)";
    document.body.append(probe);
    mounted.push(probe);
    expect(style.borderBottomColor).toBe(getComputedStyle(probe).borderTopColor);
  });

  it("forwards a ref, passes attributes through, and its margin is the app's", async () => {
    let element: HTMLDivElement | null = null;
    const { header } = await render(<PageHeader title="Ref" className="mb-8" id="top" ref={(node) => void (element = node)} />);
    expect(element).toBe(header);
    expect(header.id).toBe("top");
    expect(getComputedStyle(header).marginBottom).toBe("32px");
  });
});

describe("PageHeader development messages", () => {
  it.each([
    ["level", { level: 3 }, "level={3} is not a level; use 1 or 2", "<PageHeader level={2} />"],
    ["size", { size: "xl" }, 'size="xl" is not a size; use "md" or "lg"', '<PageHeader size="lg" />'],
    ["subtitle", { subtitle: "Plan" }, "subtitle is not a prop", '<PageHeader description="Plan" />'],
    ["subtitle", { subtitle: <b>Plan</b> }, "subtitle is not a prop", '<PageHeader description="..." />'],
    ["overline", { overline: "Settings" }, "overline is not a prop", '<PageHeader eyebrow="Settings" />'],
    ["overline", { overline: 1 }, "overline is not a prop", '<PageHeader eyebrow="..." />'],
    ["action", { action: <button type="button">Edit</button> }, "action is not a prop", "<PageHeader actions={<Button>Edit</Button>} />"],
    ["image", { image: "/a.png" }, "image is not a prop", '<PageHeader media={<img src={src} alt="" />} />'],
    ["heading", { heading: "Billing" }, "heading is not a prop", '<PageHeader title="Billing" />'],
    ["heading", { heading: true }, "heading is not a prop", '<PageHeader title="..." />'],
  ])("explains %s with the fix", async (_name, extra, problem, fix) => {
    const props = { title: "T", ...extra } as unknown as Parameters<typeof PageHeader>[0];
    const { header } = await render(<PageHeader {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] PageHeader: ${problem}. Fix: ${fix}.`);
    for (const name of ["subtitle", "overline", "action", "image", "heading"]) expect(header.hasAttribute(name)).toBe(false);
  });

  it("renders an h1 at the regular size for an unknown level and size", async () => {
    const props = { title: "T", level: 4, size: "xl" } as unknown as Parameters<typeof PageHeader>[0];
    const { header } = await render(<PageHeader {...props} />);
    expect(header.querySelector("h1")).not.toBeNull();
    expect(header.getAttribute("data-size")).toBe("md");
  });

  it.each([
    ["bg-muted", 'remove "bg-muted"; PageHeader sets its own look from the theme'],
    ["text-center", "text-center"],
    ["max-w-5xl", ""],
  ])("checks the className %s", async (className, fix) => {
    await render(<PageHeader title="T" className={className} />);
    if (fix) expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[ouro-ui] PageHeader: "${className}"`));
    else expect(warn).not.toHaveBeenCalled();
  });

  it("renders to a string", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(full);
    expect(html).toContain('data-ouro="page-header"');
    expect(html).toContain("<h1");
    expect(error).not.toHaveBeenCalled();
  });
});
