import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { Field } from "~/components/ouro/field/field";
import { FieldControl } from "~/components/ouro/field/field-parts";
import { TextArea } from "~/components/ouro/text-field/text-area";
import { TextField } from "~/components/ouro/text-field/text-field";
import { act } from "~/lib/ouro/testing/act";
import { rotate } from "~/lib/ouro/testing/rotate";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

let root: Root | undefined;
const nodes: Element[] = [];
afterEach(async () => {
  await rotate(390, 844);
  await act(async () => root?.unmount());
  for (const node of nodes.splice(0)) node.remove();
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  document.body.append(host);
  nodes.push(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

it("keeps every TextField's box at least 44px tall to a finger, even at a compact --spacing", async () => {
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
  const host = await render(
    <>
      <TextField label="Small" size="sm" />
      <TextField label="Medium" />
      <TextField label="Large" size="lg" />
    </>,
  );
  const boxes = () => Array.from(host.querySelectorAll("input"), (input) => input.parentElement!.getBoundingClientRect().height);
  expect(boxes()).toEqual([expect.closeTo(44), expect.closeTo(44), expect.closeTo(56)]);
  host.style.setProperty("--spacing", "0.05rem");
  expect(boxes()).toEqual([expect.closeTo(44), expect.closeTo(44), expect.closeTo(44)]);
});

it("uses 16px text in TextField and TextArea, so iOS does not zoom on focus", async () => {
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
  const host = await render(
    <>
      <TextField label="Email" type="email" />
      <TextField label="Price" startAdornment="$" />
      <TextArea label="Notes" autoGrow />
    </>,
  );
  for (const control of host.querySelectorAll("input, textarea")) {
    expect(parseFloat(getComputedStyle(control).fontSize)).toBeGreaterThanOrEqual(16);
  }
});

it("keeps focus and the cursor in the input when the password toggle is tapped", async () => {
  const host = await render(<TextField label="Password" type="password" defaultValue="hunter22" />);
  const input = host.querySelector("input")!;
  await commands.tap("input");
  input.setSelectionRange(4, 4);
  await commands.tap('button[data-ouro-show-password]');
  expect(input.type).toBe("text");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4]);
});

it("refocuses the input when the clear button is tapped", async () => {
  const host = await render(<TextField label="Search" type="search" clearable defaultValue="pasta" />);
  const input = host.querySelector("input")!;
  await commands.tap('button[data-ouro-clear]');
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
});

it("gives the toggle a 44px hit area, though it is smaller than the box", async () => {
  const host = await render(<TextField label="Password" type="password" />);
  const toggle = host.querySelector<HTMLElement>('button[data-ouro-show-password]')!;
  const rect = toggle.getBoundingClientRect();
  expect(rect.height).toBeLessThan(44);
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  for (const [x, y] of [
    [cx, cy - 21],
    [cx, cy + 21],
  ] as const) {
    expect(document.elementFromPoint(x, y)?.closest("button")).toBe(toggle);
  }
});

it.each(["ltr", "rtl"] as const)("keeps the password toggle's hit area and a wider theme gap (%s)", async (direction) => {
  const host = await render(<TextField label="Password" type="password" defaultValue="secret" />);
  host.setAttribute("dir", direction);
  host.style.setProperty("--ouro-gap-min", "12px");
  const frame = host.querySelector<HTMLElement>("[data-ouro-input-group]")!;
  const toggle = host.querySelector<HTMLElement>('button[data-ouro-show-password]')!;
  const box = frame.getBoundingClientRect();
  const rect = toggle.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const clearance = direction === "ltr"
    ? box.right - parseFloat(style.borderRightWidth) - rect.right
    : rect.left - box.left - parseFloat(style.borderLeftWidth);
  expect(clearance).toBeGreaterThanOrEqual(11.9);
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  for (const x of [cx - 21, cx + 21]) {
    expect(document.elementFromPoint(x, cy)?.closest("button")).toBe(toggle);
  }
});

it("keeps 16px text and a 44px box on a landscape phone, past the sm breakpoint", async () => {
  await rotate(844, 390);
  expect(matchMedia("(min-width: 640px)").matches).toBe(true);
  const host = await render(
    <>
      <TextField label="Email" type="email" />
      <TextArea label="Notes" />
      <Field label="Name">
        <FieldControl />
      </Field>
    </>,
  );
  for (const control of host.querySelectorAll("input, textarea")) {
    expect(parseFloat(getComputedStyle(control).fontSize)).toBeGreaterThanOrEqual(16);
  }
  expect(host.querySelector<HTMLElement>("[data-ouro-input-group]")!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(host.querySelectorAll("input")[1]!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
});

it("keeps size sm readable and a 44px box on a coarse pointer, at phone and landscape widths", async () => {
  const host = await render(<TextField label="Filter" size="sm" />);
  const group = host.querySelector<HTMLElement>("[data-ouro-input-group]")!;
  const input = host.querySelector<HTMLInputElement>("input")!;
  expect(group.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
  await rotate(844, 390);
  expect(group.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
});

it("keeps the clear button's and the toggle's touch areas apart", async () => {
  const host = await render(<TextField label="PIN" type="password" clearable defaultValue="1234" />);
  host.style.setProperty("--ouro-gap-min", "12px");
  const clear = host.querySelector<HTMLElement>('button[data-ouro-clear]')!;
  const toggle = host.querySelector<HTMLElement>('button[data-ouro-show-password]')!;
  const clearHit = clear.querySelector<HTMLElement>("[data-ouro-touch-target]")!.getBoundingClientRect();
  const toggleHit = toggle.querySelector<HTMLElement>("[data-ouro-touch-target]")!.getBoundingClientRect();
  expect(clearHit.width).toBeGreaterThanOrEqual(44);
  expect(clearHit.height).toBeGreaterThanOrEqual(44);
  expect(toggleHit.width).toBeGreaterThanOrEqual(44);
  expect(toggleHit.height).toBeGreaterThanOrEqual(44);
  expect(clearHit.right).toBeLessThanOrEqual(toggleHit.left);
  const a = clear.getBoundingClientRect();
  const b = toggle.getBoundingClientRect();
  const y = a.top + a.height / 2;
  // Just past each button's visible edge, toward the other, the press still lands on it.
  expect(document.elementFromPoint(a.right + 3, y)?.closest("button")).toBe(clear);
  expect(document.elementFromPoint(b.left - 3, y)?.closest("button")).toBe(toggle);
});
