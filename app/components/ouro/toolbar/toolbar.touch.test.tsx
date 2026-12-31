import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { Button } from "~/components/ouro/button/button";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { SegmentedControl } from "~/components/ouro/segmented-control/segmented-control";
import { TextField } from "~/components/ouro/text-field/text-field";
import { Toolbar, type ToolbarEntry } from "~/components/ouro/toolbar/toolbar";
import { act } from "~/lib/ouro/testing/act";
import { rotate } from "~/lib/ouro/testing/rotate";

// Runs in the `touch` project: Chromium as a 390x844 phone with a coarse pointer.

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(async () => {
  await rotate(390, 844);
  await act(async () => root?.unmount());
  host?.remove();
});

// On a tablet Button steps down where Toggle keeps its touch height, so a bar that mixes them has two heights to settle.
it.each(["sm", "md", "lg"] as const)("Toolbar keeps the space even round a floating bar's ends on a touch tablet, with toggles between buttons, at %s", async (size) => {
  await rotate(820, 1180);
  const items: ToolbarEntry[] = [{ label: "Share" }, { type: "toggle", label: "Mute" }, { label: "Leave" }];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Toolbar label="Call controls" className="w-fit" floating size={size} items={items} end={<div><Button>Join</Button></div>} />));
  const toolbar = host.querySelector('[role="toolbar"]')!;
  const buttons = [...toolbar.querySelectorAll("button")];
  const space = parseFloat(getComputedStyle(toolbar).paddingTop);
  expect(buttons.map((button) => button.getBoundingClientRect().height)).toEqual(buttons.map(() => ({ sm: 36, md: 44, lg: 48 })[size]));
  const [bar, first, last] = [toolbar, buttons[0]!, buttons.at(-1)!].map((el) => el.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
  for (const inset of [first.left - bar.left, first.top - bar.top, bar.right - last.right, last.top - bar.top]) expect(inset).toBeCloseTo(space, 1);
  const radius = (el: Element) => Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius), el.getBoundingClientRect().height / 2);
  for (const button of buttons) expect(radius(toolbar), button.textContent!).toBeCloseTo(radius(button) + space, 1);
});

it.each([[390, 844, "sm"], [390, 844, "md"], [390, 844, "lg"], [820, 1180, "sm"], [820, 1180, "md"], [820, 1180, "lg"]] as const)("Toolbar leaves a segmented control, and the buttons of a field, in a floating bar's end slot the size and corner they have without the bar, on a touch screen %s wide and %s tall, at %s", async (width, height, size) => {
  await rotate(width, height);
  for (const [name, field] of [
    ["combobox", <Combobox key="combobox" label="Fruit" hideLabel name="fruit" items={["Apple", "Pear"]} defaultValue="Apple" />],
    ["text field", <TextField key="text field" label="Find" hideLabel name="find" type="search" clearable defaultValue="Ari" />],
    ["segmented control", <SegmentedControl key="segmented control" label="View" hideLabel name="view" items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} defaultValue="day" />],
  ] as const) {
    const held = <div data-field="" style={{ width: 200 }}>{field}</div>;
    const sizes: Array<Array<Array<number | string>>> = [];
    for (const tree of [held, <Toolbar key="toolbar" label="Find" className="w-fit" floating size={size} items={[{ label: "Go" }]} end={held} />]) {
      host = document.createElement("div");
      // Capsules: each corner is half its own control's height.
      host.style.setProperty("--ouro-control-radius", "9999px");
      document.body.append(host);
      root = createRoot(host);
      await act(async () => root!.render(tree));
      sizes.push([...host.querySelectorAll("[data-field] button")].map((button) => {
        const box = button.getBoundingClientRect();
        return [Math.round(box.width * 10) / 10, Math.round(box.height * 10) / 10, getComputedStyle(button).borderTopLeftRadius];
      }));
      await act(async () => root!.unmount());
      root = undefined;
      host.remove();
    }
    expect(sizes[0]!.length, name).toBeGreaterThan(0);
    expect(sizes[1], name).toEqual(sizes[0]);
  }
});
