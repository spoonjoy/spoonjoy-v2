import { type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { Item } from "~/components/ouro/item/item";
import { ItemGroup } from "~/components/ouro/item/item-group";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.width = "480px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, group: host.querySelector<HTMLElement>('[data-ouro="item-group"]')! };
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

const tokens = ["CLI", "Sync", "Backup"];

describe("ItemGroup", () => {
  it("lines its label up with rows a person chooses, in a divided or plain group, and leaves it in an outlined group or one with none", async () => {
    const pad = async (variant: "divided" | "plain" | "outline", node: ReactNode) => {
      const { group } = await render(<ItemGroup label="Recipes" variant={variant}>{node}</ItemGroup>);
      return getComputedStyle(group.querySelector("[id]")!).paddingInlineStart;
    };
    expect(await pad("divided", <Item onSelect={() => {}} title="Short ribs" />)).toBe("12px");
    expect(await pad("plain", <Item onSelect={() => {}} title="Short ribs" />)).toBe("12px");
    expect(await pad("outline", <Item onSelect={() => {}} title="Short ribs" />)).toBe("0px");
    expect(await pad("divided", <Item title="Lentil soup" />)).toBe("0px");
  });

  it("is a list labelled by its label, with each Item a list item", async () => {
    await render(
      <ItemGroup label="Bearer credentials">
        {tokens.map((name) => (
          <Item key={name} title={name} />
        ))}
      </ItemGroup>,
    );
    const list = page.getByRole("list", { name: "Bearer credentials" });
    await expect.element(list).toBeVisible();
    expect(list.element().tagName).toBe("UL");
    const items = page.getByRole("listitem").elements();
    expect(items.map((item) => item.textContent)).toEqual(tokens);
    expect(getComputedStyle(list.element()).listStyleType).toBe("none");
    expect(getComputedStyle(list.element()).paddingInlineStart).toBe("0px");
  });

  it("draws a line between rows by default, not after the last", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Tokens">
        {tokens.map((name) => (
          <Item key={name} title={name} />
        ))}
      </ItemGroup>,
    );
    const items = [...group.querySelectorAll("li")];
    expect(getComputedStyle(items[0]!).borderBottomWidth).toBe("1px");
    expect(getComputedStyle(items[1]!).borderBottomWidth).toBe("1px");
    expect(getComputedStyle(items[2]!).borderBottomWidth).toBe("0px");
    expect(getComputedStyle(group.querySelector('[data-ouro="item"]')!).paddingInlineStart).toBe("0px");
  });

  it.each(["divided", "plain"] as const)("removes each row's own frame in a %s group", async (variant) => {
    const { group } = await render(
      <ItemGroup label="Recipes" variant={variant}>
        <Item title="Soup" variant="outline" />
      </ItemGroup>,
    );
    const row = group.querySelector<HTMLElement>('[data-ouro="item"]')!;
    expect(getComputedStyle(row).borderTopWidth).toBe("0px");
    expect(getComputedStyle(row).borderTopLeftRadius).toBe("0px");
    expect(getComputedStyle(row).paddingInlineStart).toBe("0px");
  });

  it.each(["divided", "plain"] as const)("keeps the right padding for framed, linked and chosen rows in a %s group", async (variant) => {
    const { group } = await render(
      <ItemGroup label="Recipes" variant={variant}>
        <Item title="Static" variant="outline" />
        <Item title="Linked" variant="outline" href="#linked" />
        <Item title="Chosen" onSelect={() => {}} />
      </ItemGroup>,
    );
    const rows = [...group.querySelectorAll<HTMLElement>('[data-ouro="item"]')];
    expect(rows.map((row) => getComputedStyle(row).paddingInlineStart)).toEqual(["0px", "8px", "12px"]);
    expect(rows.map((row) => getComputedStyle(row).borderTopWidth)).toEqual(["0px", "0px", "0px"]);
  });

  it.each(["divided", "plain", "outline"] as const)("keeps a linked row's text clear of its focus ring in a %s group", async (variant) => {
    const { group } = await render(
      <ItemGroup label="Recipes" variant={variant}>
        <div><Item href="#soup" title="Lentil soup" description="Forty minutes" /></div>
      </ItemGroup>,
    );
    const row = group.querySelector<HTMLElement>('[data-ouro="item"]')!;
    const link = row.querySelector<HTMLAnchorElement>("a")!;
    await pressTab();
    expect(document.activeElement).toBe(link);
    const edge = parseFloat(getComputedStyle(row).outlineWidth);
    expect(edge).toBeGreaterThan(0);
    const bounds = row.getBoundingClientRect();
    for (const element of [link, row.querySelector<HTMLElement>('[id$="_description"]')!]) {
      const ink = document.createRange();
      ink.selectNodeContents(element);
      const box = ink.getBoundingClientRect();
      expect(box.left - bounds.left).toBeGreaterThanOrEqual(edge);
      expect(bounds.right - box.right).toBeGreaterThanOrEqual(edge);
    }
  });

  it("frames the rows in a bordered surface and pads them with variant=outline", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Tokens" variant="outline">
        {tokens.map((name) => (
          <Item key={name} title={name} variant="outline" />
        ))}
      </ItemGroup>,
    );
    const list = group.querySelector("ul")!;
    expect(getComputedStyle(list).borderTopWidth).toBe("1px");
    const item = group.querySelector<HTMLElement>('[data-ouro="item"]')!;
    expect(getComputedStyle(item).paddingInlineStart).toBe("16px");
    // An Item's own outline gives way to the group's frame.
    expect(getComputedStyle(item).borderTopWidth).toBe("0px");
  });

  it("does not clip an outlined list: its first and last rows round its corners and clip only their own highlight", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Tokens" variant="outline">
        {tokens.map((name) => (
          <Item key={name} title={name} onSelect={() => {}} />
        ))}
      </ItemGroup>,
    );
    const list = group.querySelector<HTMLElement>("ul")!;
    const outer = parseFloat(getComputedStyle(list).borderTopLeftRadius);
    expect(outer).toBeGreaterThan(1);
    expect(getComputedStyle(list).overflow).toBe("visible");
    const [first, middle, last] = [...group.querySelectorAll<HTMLElement>("li")];
    expect(getComputedStyle(first!).overflow).toBe("clip");
    expect(parseFloat(getComputedStyle(first!).borderTopLeftRadius)).toBeCloseTo(outer - 1, 2);
    expect(parseFloat(getComputedStyle(first!).borderTopRightRadius)).toBeCloseTo(outer - 1, 2);
    expect(getComputedStyle(first!).borderBottomLeftRadius).toBe("0px");
    expect(getComputedStyle(middle!).overflow).toBe("visible");
    expect(getComputedStyle(middle!).borderTopLeftRadius).toBe("0px");
    expect(getComputedStyle(last!).overflow).toBe("clip");
    expect(parseFloat(getComputedStyle(last!).borderBottomLeftRadius)).toBeCloseTo(outer - 1, 2);
    expect(parseFloat(getComputedStyle(last!).borderBottomRightRadius)).toBeCloseTo(outer - 1, 2);
    expect(getComputedStyle(last!).borderTopLeftRadius).toBe("0px");
  });

  it("rounds all four corners of the one row of an outlined list", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Tokens" variant="outline">
        <Item title="Only" onSelect={() => {}} />
      </ItemGroup>,
    );
    const outer = parseFloat(getComputedStyle(group.querySelector("ul")!).borderTopLeftRadius);
    const row = group.querySelector<HTMLElement>("li")!;
    expect(getComputedStyle(row).overflow).toBe("clip");
    expect(parseFloat(getComputedStyle(row).borderTopLeftRadius)).toBeCloseTo(outer - 1, 2);
    expect(parseFloat(getComputedStyle(row).borderBottomRightRadius)).toBeCloseTo(outer - 1, 2);
  });

  it("has no lines with variant=plain", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Tokens" variant="plain">
        <Item title="A" />
        <Item title="B" />
      </ItemGroup>,
    );
    expect(getComputedStyle(group.querySelector("li")!).borderBottomWidth).toBe("0px");
  });

  it("shows empty, outside any list, when there are no rows", async () => {
    const { group } = await render(
      <ItemGroup label="OAuth app connections" empty="No active OAuth app connections.">
        {[]}
      </ItemGroup>,
    );
    await expect.element(page.getByText("OAuth app connections", { exact: true })).toBeVisible();
    await expect.element(page.getByText("No active OAuth app connections.", { exact: true })).toBeVisible();
    expect(group.querySelector("ul")).toBeNull();
  });

  it("renders nothing for the list with no rows and no empty", async () => {
    const { group } = await render(<ItemGroup aria-label="x">{null}</ItemGroup>);
    expect(group.querySelector("ul")).toBeNull();
  });

  it("wraps a loose text child in a list item too", async () => {
    const { group } = await render(
      <ItemGroup aria-label="x">
        <Item title="A" />
        More soon
      </ItemGroup>,
    );
    expect([...group.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["A", "More soon"]);
  });

  it("renders an ordered list with ordered", async () => {
    const { group } = await render(
      <ItemGroup aria-label="Steps" ordered>
        <Item title="Sear" />
        <Item title="Braise" />
      </ItemGroup>,
    );
    expect(group.querySelector("ol")).not.toBeNull();
  });

  it("passes attributes and a ref to the wrapper, and lets layout classes win", async () => {
    let node: HTMLDivElement | null = null;
    const { group } = await render(
      <ItemGroup aria-label="x" id="tokens" className="mt-4" ref={(element) => void (node = element)}>
        <Item title="A" />
      </ItemGroup>,
    );
    expect(group.id).toBe("tokens");
    expect(node).toBe(group);
    expect(getComputedStyle(group).marginTop).toBe("16px");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("ItemGroup development messages", () => {
  it.each([
    ["title", { title: "Tokens" }, "title is not a prop", '<ItemGroup label="Tokens">'],
    ["items", { items: [] }, "items is not a prop; ItemGroup takes Items as children", "<ItemGroup>{rows.map((row) => <Item key={row.id} title={row.name} />)}</ItemGroup>"],
    ["divided", { divided: true }, "divided is not a prop", '<ItemGroup variant="divided">'],
    ["variant", { variant: "separated" }, 'variant="separated" is not a variant; use "divided", "outline", "plain"', '<ItemGroup variant="divided">'],
  ])("warns for %s with the fix", async (_name, extra, problem, fix) => {
    const { group } = await render(
      <ItemGroup {...({ "aria-label": "x", ...extra } as unknown as Parameters<typeof ItemGroup>[0])}>
        <Item title="A" />
      </ItemGroup>,
    );
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] ItemGroup: ${problem}. Fix: ${fix}.`);
    for (const attribute of ["title", "items", "divided"]) expect(group.hasAttribute(attribute)).toBe(false);
  });

  it("warns when an Item inside renders its own <li>", async () => {
    // React reports the nested list item too.
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render(
      <ItemGroup aria-label="x">
        <Item as="li" title="A" />
      </ItemGroup>,
    );
    expect(warn).toHaveBeenCalledWith('[ouro-ui] ItemGroup: <Item as="li"> puts a list item inside the list item ItemGroup already wraps each row in. Fix: <Item title="…"> without as.');
  });

  it("warns when the list has no name", async () => {
    await render(
      <ItemGroup>
        <Item title="A" />
      </ItemGroup>,
    );
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] ItemGroup: the list has no name. Fix: <ItemGroup label="Bearer credentials">, or aria-label="…" to name it without showing a label.',
    );
  });

  it("checks the className", async () => {
    await render(
      <ItemGroup aria-label="x" className="divide-y border">
        <Item title="A" />
      </ItemGroup>,
    );
    expect(warn).toHaveBeenCalledWith('[ouro-ui] ItemGroup: "border" sets appearance, and className is for layout only. Fix: <ItemGroup variant="outline">.');
  });

  it("renders to a string without warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <ItemGroup label="Tokens">
        <Item title="A" />
      </ItemGroup>,
    );
    expect(html).toContain('data-ouro="item-group"');
    expect(html).toMatch(/<ul[^>]*aria-labelledby="[^"]+"/);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
