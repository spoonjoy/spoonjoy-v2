import type { CSSProperties, ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Alert } from "~/components/ouro/alert/alert";
import { DescriptionList } from "~/components/ouro/description-list/description-list";
import { Field } from "~/components/ouro/field/field";
import { FieldControl, FieldDescription } from "~/components/ouro/field/field-parts";
import { Form } from "~/components/ouro/form/form";
import { Item } from "~/components/ouro/item/item";
import { Link } from "~/components/ouro/link/link";
import { Text } from "~/components/ouro/text/text";
import { TextField } from "~/components/ouro/text-field/text-field";
import { act } from "~/lib/ouro/testing/act";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

let root: Root | undefined;
const nodes: Element[] = [];
it("keeps its link a 44px target at a compact --spacing", async () => {
  const host = await render(<Link href="/forgot">Forgot password?</Link>);
  const link = () => getComputedStyle(host.querySelector<HTMLElement>('[data-ouro="link"]')!);
  expect([link().minHeight, link().minWidth]).toEqual(["44px", "44px"]);
  host.style.setProperty("--spacing", "0.2rem");
  expect([link().minHeight, link().minWidth]).toEqual(["44px", "44px"]);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  for (const node of nodes.splice(0)) node.remove();
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "40px";
  document.body.append(host);
  nodes.push(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

/** The link a tap at this point would follow, if any. */
const linkAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-ouro="link"]') ?? null;
const links = (host: Element) => [...host.querySelectorAll<HTMLElement>('[data-ouro="link"]')];

it("gives a link on its own line a 44px box, centred on its text", async () => {
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
  const host = await render(
    <div>
      <Link href="/forgot">Forgot password?</Link>
    </div>,
  );
  const [link] = links(host);
  const rect = link!.getBoundingClientRect();
  expect(rect.height).toBe(44);
  // The box takes its room in the layout: its line is 44px too.
  expect(link!.parentElement!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  const y = rect.top + rect.height / 2;
  expect(linkAt(rect.left + 4, y - 21)).toBe(link);
  expect(linkAt(rect.left + 4, y + 21)).toBe(link);
});

it.each(["automatic", "forced"] as const)("gives a short %s standalone link a 44px-wide layout and hit target", async (mode) => {
  const shortLink = <Link href="/go" {...(mode === "forced" ? { inline: false } : {})}>Go</Link>;
  const host = await render(
    <div style={{ display: "inline-flex" }}>
      {mode === "forced" ? <Text>{shortLink}</Text> : shortLink}
    </div>,
  );
  const [link] = links(host);
  const rect = link!.getBoundingClientRect();
  expect(rect.width).toBeGreaterThanOrEqual(44);
  expect(rect.height).toBeGreaterThanOrEqual(44);
  expect(host.firstElementChild!.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
  // Both dimensions belong to the anchor itself, not an overlapping invisible child.
  for (let x = Math.ceil(rect.left); x < rect.right; x += 1) {
    expect(linkAt(x, rect.top + rect.height / 2)).toBe(link);
  }
});

/** How far the middle of a link's words sits from the middle of its box, in CSS pixels. */
function offCentre(link: HTMLElement): number {
  const words = document.createRange();
  words.selectNodeContents(link.querySelector("[data-slot=link-text]") ?? link);
  const text = words.getBoundingClientRect();
  const box = link.getBoundingClientRect();
  return Math.abs((text.left + text.right) / 2 - (box.left + box.right) / 2);
}

describe("a short standalone link's words sit in the middle of its target", () => {
  it.each<[string, ReactNode]>([
    ["on its own", <Link key="own" href="/go">Go</Link>],
    ["with inline={false} in a Text", <Text key="text"><Link href="/go" inline={false}>Go</Link></Text>],
    ["right to left", <div key="rtl" dir="rtl"><Link href="/go">Go</Link></div>],
    ["with an icon", <Link key="icon" href="/go"><svg aria-hidden="true" width="8" height="8" />Go</Link>],
    ["with the external icon", <Link key="external" href="https://ouro.bot" external>A</Link>],
    ["with an icon and inline={false}", <Link key="alone" href="/go" inline={false}><svg aria-hidden="true" width="8" height="8" />Go</Link>],
  ])("%s", async (_name, node) => {
    const host = await render(node);
    const [link] = links(host);
    expect(link!.getBoundingClientRect().width).toBe(44);
    expect(offCentre(link!)).toBeLessThanOrEqual(1);
  });
});

// An app's own font can put a link's edges inside a pixel, so the row also starts at each quarter of one.
it.each([0, 0.25, 0.5, 0.75])("leaves the same room on each side of a short link between two others, and each takes its own taps: %spx along", async (marginLeft) => {
  const host = await render(
    <nav style={{ display: "flex", gap: 16, marginLeft }}>
      <Link href="/browse">Browse recipes</Link>
      <Link href="/go">Go</Link>
      <Link href="/plan">Plan a week</Link>
    </nav>,
  );
  const row = links(host);
  const words = row.map((link) => {
    const range = document.createRange();
    range.selectNodeContents(link);
    return range.getBoundingClientRect();
  });
  expect(Math.abs(words[1]!.left - words[0]!.right - (words[2]!.left - words[1]!.right))).toBeLessThanOrEqual(1);
  for (const link of row) {
    const box = link.getBoundingClientRect();
    const y = box.top + box.height / 2;
    // Each whole pixel in the box: the browser rounds an edge inside a pixel to the nearest one.
    for (let x = Math.ceil(box.left); x < Math.floor(box.right); x += 1) expect(linkAt(x, y)).toBe(link);
  }
});

it("keeps an icon and its text at the start of a link that its column stretches", async () => {
  const host = await render(
    <div style={{ display: "flex", flexDirection: "column", width: 240 }}>
      <Link href="/go"><svg aria-hidden="true" width="8" height="8" />Go</Link>
    </div>,
  );
  const [link] = links(host);
  expect(link!.querySelector("svg")!.getBoundingClientRect().left).toBeCloseTo(link!.getBoundingClientRect().left, 1);
});

it.each(["Go", "Browse recipes"])("keeps %s at the start of a link that its column stretches", async (label) => {
  const host = await render(
    <div style={{ display: "flex", flexDirection: "column", width: 240 }}>
      <Link href="/go">{label}</Link>
    </div>,
  );
  const [link] = links(host);
  const words = document.createRange();
  words.selectNodeContents(link!);
  expect(link!.getBoundingClientRect().width).toBe(240);
  expect(words.getBoundingClientRect().left).toBe(link!.getBoundingClientRect().left);
});

/** Where the first line of an element's words sits: the bottom of its first line box, in CSS pixels. */
function firstLine(element: Element): number {
  const words = document.createRange();
  words.selectNodeContents(element);
  return [...words.getClientRects()].find((rect) => rect.width > 1)!.bottom;
}

describe("a standalone link's words stay level with the text beside them", () => {
  it.each<[string, string, CSSProperties]>([
    ["a short link in a line", "Go", {}],
    ["a long link in a line", "Browse recipes", {}],
    ["a short link in a row", "Go", { display: "flex", alignItems: "baseline", gap: 8 }],
    ["a wrapped link in a row", "Browse all the recipes", { display: "flex", alignItems: "baseline", gap: 8, width: 160 }],
  ])("%s", async (_name, label, style) => {
    const host = await render(<div style={style}><span>See also</span> <Link href="/go">{label}</Link></div>);
    expect(Math.abs(firstLine(host.querySelector("span")!) - firstLine(links(host)[0]!))).toBeLessThanOrEqual(0.5);
  });
});

it("lays out a link in a paragraph as its className says, with no spacer and no alignment of its own", async () => {
  const host = await render(<p><Link href="/go" className="flex items-start"><span>Go</span><span style={{ height: 60 }}>now</span></Link></p>);
  const [link] = links(host);
  const [first] = [...link!.children].map((part) => part.getBoundingClientRect());
  expect(first!.top).toBeCloseTo(link!.getBoundingClientRect().top, 1);
  expect(first!.left).toBeCloseTo(link!.getBoundingClientRect().left, 1);
  expect(getComputedStyle(link!, "::before").content).toBe("none");
});

it("starts words too long for a link's box at the box's start", async () => {
  const host = await render(<div style={{ width: 60 }}><Link href="/go" className="max-w-full">Unbreakablelongword</Link></div>);
  const words = document.createRange();
  words.selectNodeContents(links(host)[0]!);
  expect(words.getBoundingClientRect().left).toBeGreaterThanOrEqual(links(host)[0]!.getBoundingClientRect().left - 0.1);
});

describe("a link whose className arranges its own contents keeps that arrangement", () => {
  it.each([undefined, false])("an after: overlay takes taps over its whole card, with inline %s", async (inline) => {
    const host = await render(
      <div style={{ position: "relative", width: 300, height: 120 }}>
        <Link href="/go" inline={inline} className="after:absolute after:inset-0">Go</Link>
      </div>,
    );
    const card = host.querySelector("div")!.getBoundingClientRect();
    expect(linkAt(card.right - 4, card.bottom - 4)).toBe(links(host)[0]);
  });

  it.each(["gap-3", "[gap:12px]", "justify-between", "place-content-center", "flex-col", "flex-row-reverse", "flex-wrap", "before:block", "grid!", "block!"])("%s gets no spacer", async (className) => {
    const host = await render(<Link href="/go" className={className}>Go</Link>);
    expect(getComputedStyle(links(host)[0]!, "::before").flexGrow).toBe("0");
  });

  it.each([undefined, "ms-2", "justify-self-end", "place-self-end", "block", "after:absolute"])("%s keeps the spacer, since it leaves the words' row alone", async (className) => {
    const host = await render(<Link href="/go" className={className}>Go</Link>);
    expect(getComputedStyle(links(host)[0]!, "::before").flexGrow).toBe("1");
    expect(offCentre(links(host)[0]!)).toBeLessThanOrEqual(1);
  });

  // `squircleCorners()` draws a focus ring's corners in the ::after of an element whose classes leave it free.
  it.each([undefined, false])("leaves ::after to the focus ring's corners, with inline %s", async (inline) => {
    const host = await render(<Link href="/go" inline={inline}><svg aria-hidden="true" width="8" height="8" />Go</Link>);
    expect(links(host)[0]!.className).not.toMatch(/after/);
  });

  it.each([undefined, false])("a stretched link's own elements keep their places, with inline %s", async (inline) => {
    const host = await render(
      <div style={{ display: "flex", flexDirection: "column", width: 240 }}>
        <Link href="/go" inline={inline}><span>Recipes</span><span className="ms-auto">12</span></Link>
        <Link href="/go" inline={inline}><span className="grow">Recipes</span><span>12</span></Link>
      </div>,
    );
    for (const link of links(host)) {
      const box = link.getBoundingClientRect();
      expect(link.firstElementChild!.getBoundingClientRect().left).toBeCloseTo(box.left, 1);
      expect(link.lastElementChild!.getBoundingClientRect().right).toBeCloseTo(box.right, 1);
    }
  });

  it.each([undefined, false])("an icon pushed to a stretched link's far end stays there, with inline %s", async (inline) => {
    const host = await render(
      <div style={{ display: "flex", flexDirection: "column", width: 240 }}>
        <Link href="/go" inline={inline}>Go<svg aria-hidden="true" width="8" height="8" className="ms-auto" /></Link>
      </div>,
    );
    const [link] = links(host);
    expect(link!.querySelector("svg")!.getBoundingClientRect().right).toBeCloseTo(link!.getBoundingClientRect().right, 1);
  });

  it.each<CSSProperties>([{ gap: 12 }, { columnGap: 12 }, { justifyContent: "flex-end" }, { flexWrap: "wrap" }, { flexDirection: "row-reverse" }])("a style of %o gets no spacer", async (style) => {
    const host = await render(<Link href="/go" style={style}>Go</Link>);
    expect(getComputedStyle(links(host)[0]!, "::before").flexGrow).toBe("0");
  });

  it("gap-3 sits between its parts only", async () => {
    const host = await render(<Link href="/go" className="gap-3"><span>Browse recipes</span><span>12</span></Link>);
    const [link] = links(host);
    const [first, last] = [...link!.children].map((part) => part.getBoundingClientRect());
    expect(last!.left - first!.right).toBeCloseTo(12, 1);
    expect(link!.getBoundingClientRect().width).toBeCloseTo(first!.width + 12 + last!.width, 1);
  });

  it("justify-between keeps its parts at the two ends", async () => {
    const host = await render(
      <div style={{ display: "flex", flexDirection: "column", width: 240 }}>
        <Link href="/go" className="justify-between"><span>Browse recipes</span><span>12</span></Link>
      </div>,
    );
    const [link] = links(host);
    const box = link!.getBoundingClientRect();
    const [first, last] = [...link!.children].map((part) => part.getBoundingClientRect());
    expect(first!.left).toBeCloseTo(box.left, 1);
    expect(last!.right).toBeCloseTo(box.right, 1);
  });
});

it.each(["ancestry", "explicit"] as const)("does not widen a short link in %s running text", async (mode) => {
  const shortLink = <Link href="/go" {...(mode === "explicit" ? { inline: true } : {})}>Go</Link>;
  const host = await render(mode === "ancestry" ? <p>{shortLink}</p> : <div>{shortLink}</div>);
  const [link] = links(host);
  expect(getComputedStyle(link!).display).toBe("inline");
  expect(link!.getBoundingClientRect().width).toBeLessThan(44);
  expect(link!.getBoundingClientRect().height).toBeLessThan(30);
});

it("never lets one of two stacked links in an app's list take a tap on the other", async () => {
  const host = await render(
    <ul style={{ listStyle: "none", padding: 0, margin: 0, lineHeight: "24px", fontSize: 16 }}>
      <li>
        <Link href="/terms">Terms</Link>
      </li>
      <li>
        <Link href="/privacy">Privacy</Link>
      </li>
    </ul>,
  );
  const [terms, privacy] = links(host);
  const upper = terms!.getBoundingClientRect();
  const lower = privacy!.getBoundingClientRect();
  // A list item is not running text, so each link has its own 44px box, one under the other.
  expect(upper.height).toBe(44);
  expect(lower.top).toBeGreaterThanOrEqual(upper.bottom);
  for (let y = Math.ceil(upper.top); y < upper.bottom; y += 1) expect(linkAt(upper.left + 4, y)).toBe(terms);
  for (let y = Math.ceil(lower.top); y < lower.bottom; y += 1) expect(linkAt(lower.left + 4, y)).toBe(privacy);
});

it("takes no tap from the field above when it sits in the field's error", async () => {
  const host = await render(<TextField label="Recipe link" error={<>Already imported. <Link href="/recipes/soup">Open it</Link></>} />);
  const input = host.querySelector("input")!.getBoundingClientRect();
  const [link] = links(host);
  const box = link!.getBoundingClientRect();
  expect(box.height).toBeLessThan(30);
  const x = box.left + box.width / 2;
  for (let y = Math.ceil(input.top); y < input.bottom; y += 1) expect(linkAt(x, y)).toBeNull();
});

describe("a link in running text keeps to its line", () => {
  const sentence = (
    <>
      Read the <Link href="/terms">terms</Link> first.
    </>
  );
  it.each<[string, ReactNode]>([
    ["an app's <p>", <p key="p">{sentence}</p>],
    ["an app's <label>", <label key="label">{sentence}</label>],
    ["a Text", <Text key="text">{sentence}</Text>],
    ["a Text as a span", <Text key="span" as="span">{sentence}</Text>],
    ["a field's description", <TextField key="d" label="Email" description={sentence} />],
    ["a field's error", <TextField key="e" label="Email" error={sentence} />],
    ["a Field's helper text after the control", <Field key="f" label="Email"><FieldControl /><FieldDescription>{sentence}</FieldDescription></Field>],
    ["a Form's message", <Form key="form" errors={{ form: sentence }}><span /></Form>],
    ["an Alert", <Alert key="alert" title="Saved" description={sentence} />],
    ["an Item's description", <Item key="item" title="Short ribs" description={sentence} />],
    ["a DescriptionList detail", <DescriptionList key="dl" items={[{ term: "Source", details: sentence }]} />],
    ["a link marked inline", <div key="inline">Read the <Link href="/terms" inline>terms</Link> first.</div>],
  ])("in %s", async (_name, node) => {
    const host = await render(node);
    const [link] = links(host);
    expect(getComputedStyle(link!).display).toBe("inline");
    expect(link!.getBoundingClientRect().height).toBeLessThan(30);
  });
});

it("gives a link that is alone in a Text its box when it says inline={false}", async () => {
  const host = await render(
    <Text>
      <Link href="/forgot" inline={false}>
        Forgot password?
      </Link>
    </Text>,
  );
  expect(links(host)[0]!.getBoundingClientRect().height).toBe(44);
});

it("keeps a standalone external link's icon on its last word's line across a sweep of touch widths (#3205)", async () => {
  const text =
    "Every page here is built with Ouro UI, our open library that helps agents make great interfaces, " +
    "with a design system, a token set and a full catalog of components for teams that ship fast";
  const host = await render(
    <div style={{ width: 150 }}>
      <Link href="https://ouro.bot" external>
        {text}
      </Link>
    </div>,
  );
  const container = host.firstElementChild as HTMLElement;
  const link = links(host)[0]!;
  const icon = link.querySelector<SVGElement>("[data-ouro-external]")!;
  const glue = link.querySelector('[data-slot="link-icon"]')!;
  // The link's visible text, up to (not including) the glued icon span: its
  // last line is the one the icon must visually share.
  const words = document.createRange();
  words.setStart(link, 0);
  words.setEndBefore(glue);
  const alone: number[] = [];
  for (let width = 150; width <= 390; width += 4) {
    container.style.width = `${width}px`;
    const last = [...words.getClientRects()].at(-1)!;
    const box = icon.getBoundingClientRect();
    const middle = (box.top + box.bottom) / 2;
    if (middle < last.top || middle > last.bottom) alone.push(width);
  }
  expect(alone).toEqual([]);
});
