import { createRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Avatar } from "~/components/ouro/avatar/avatar";
import { Badge } from "~/components/ouro/badge/badge";
import { Button } from "~/components/ouro/button/button";
import { Combobox, type ComboboxItem, type ComboboxProps } from "~/components/ouro/combobox/combobox";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Form } from "~/components/ouro/form/form";
import { act } from "~/lib/ouro/testing/act";
import { mockInputMetrics } from "~/lib/ouro/testing/fonts";
import { expectHiddenSpinner } from "~/lib/ouro/testing/hidden-spinner";
import { watchAnnouncements } from "~/lib/ouro/testing/announcements";
import { drawn, expectFirstFramesInPlace, placeFarBelow, recordPopupFrames } from "~/lib/ouro/testing/popup-frames";
import { settled as settledBox } from "~/lib/ouro/testing/settled";
import { pressDuringScroll } from "~/lib/ouro/testing/press";
import { pressTab } from "~/lib/ouro/testing/tab";
import { audit, axeExclude, describeFindings } from "~/lib/ouro/testing/axe";
import { OuroProvider } from "~/lib/ouro/ouro-provider";

/** The colour behind an element: the nearest background around it that is not transparent. */
function behind(element: Element): string {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return "rgb(255, 255, 255)";
}


const herbs = ["Basil", "Chives", "Dill", "Mint", "Oregano", "Parsley", "Rosemary", "Sage", "Thyme"];
const cheeses = [
  { value: "brie", label: "Brie" },
  { value: "cheddar", label: "Cheddar" },
  { value: "feta", label: "Feta", disabled: true },
  { value: "gouda", label: "Gouda" },
];

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.maxWidth = "420px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get root() {
      return host.querySelector<HTMLElement>('[data-ouro="combobox"]')!;
    },
    get input() {
      return host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    },
    get group() {
      return host.querySelector<HTMLElement>("[data-ouro-input-group]")!;
    },
    button(name: string) {
      return [...host.querySelectorAll("button")].find((button) => button.textContent === name) ?? null;
    },
  };
}

/** The open listbox's options, as their text. */
const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((option) => option.textContent);
const popup = () => document.querySelector<HTMLElement>('[data-ouro="combobox-popup"]');
const describedBy = (element: Element) => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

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

describe("Combobox", () => {
  it.each([
    ["ltr", false],
    ["rtl", false],
    ["ltr", true],
    ["rtl", true],
  ] as const)("keeps its trailing icon clear of the field frame (%s, multiple %s)", async (direction, multiple) => {
    const { host, group } = await render(multiple
      ? <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />
      : <Combobox label="Herb" items={herbs} defaultValue="Basil" />);
    host.setAttribute("dir", direction);
    host.style.setProperty("--ouro-gap-min", "12px");
    const icon = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!;
    const box = group.getBoundingClientRect();
    const end = icon.getBoundingClientRect();
    const style = getComputedStyle(group);
    const clearance = direction === "ltr"
      ? box.right - parseFloat(style.borderRightWidth) - end.right
      : end.left - box.left - parseFloat(style.borderLeftWidth);
    expect(clearance).toBeGreaterThanOrEqual(11.9);
  });

  it("pauses its loading animation while hidden and resumes when shown", async () => {
    const { input } = await render(<Combobox label="Herb" items={[]} loading />);
    await userEvent.click(input);
    await userEvent.type(input, "x");
    const icon = document.querySelector<SVGElement>("[data-ouro-spinner]")!;
    const host = icon.parentElement!;
    host.style.opacity = "0";
    await expectHiddenSpinner(icon, host);
  });
  it("is a labeled combobox input built on the Field contract", async () => {
    const { root, input } = await render(<Combobox label="Herb" name="herb" items={herbs} placeholder="Pick a herb" />);
    expect(root.getAttribute("data-ouro")).toBe("combobox");
    expect(input.labels![0]!.textContent).toBe("Herb");
    expect(input.placeholder).toBe("Pick a herb");
    await expect.element(page.getByRole("combobox", { name: "Herb" })).toBeVisible();
    expect(warn).not.toHaveBeenCalled();
  });

  it("wires description, error, required and disabled through Field", async () => {
    const { host, input, rerender } = await render(
      <Combobox label="Herb" items={herbs} description="For the sauce." error="Pick a herb." required />,
    );
    expect(describedBy(input).map((id) => host.querySelector(`#${CSS.escape(id)}`)!.textContent)).toEqual(["For the sauce.", "Pick a herb."]);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-required")).toBe("true");
    await rerender(<Combobox label="Herb" items={herbs} disabled />);
    expect(input.disabled).toBe(true);
  });

  it("shows the highlighted option in the system's highlight colours under forced colours, where its fill is dropped", async () => {
    const { input } = await render(<Combobox label="Herb" name="herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')).not.toBeNull();
    await commands.emulateMedia({ forcedColors: "active" });
    try {
      const highlighted = document.querySelector('[role="option"][data-highlighted]')!;
      expect(getComputedStyle(highlighted).backgroundColor).not.toBe(behind(highlighted));
    } finally {
      await commands.emulateMedia({ forcedColors: "none" });
    }
  });

  it("outlines the highlighted option, not just its fill, so it is unmistakable against bg-accent's low contrast (#3821)", async () => {
    const { input } = await render(<Combobox label="Herb" name="herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')).not.toBeNull();
    const highlighted = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!;
    const style = getComputedStyle(highlighted);
    expect(style.outlineStyle).toBe("solid");
    expect(parseFloat(style.outlineWidth)).toBeGreaterThan(0);
  });

  it("paints the highlighted option from --ouro-option-highlighted-bg and -outline, and keeps the accent fill and ring outline without them", async () => {
    const { input } = await render(<Combobox label="Herb" name="herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')).not.toBeNull();
    const highlighted = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!;
    const before = getComputedStyle(highlighted);
    const fill = before.backgroundColor;
    const ring = before.outlineColor;
    expect(before.outlineWidth).toBe("2px");
    document.documentElement.style.setProperty("--ouro-option-highlighted-bg", "rgb(1, 2, 3)");
    document.documentElement.style.setProperty("--ouro-option-highlighted-outline", "3px dashed rgb(4, 5, 6)");
    try {
      const style = getComputedStyle(highlighted);
      expect(style.backgroundColor).toBe("rgb(1, 2, 3)");
      expect([style.outlineWidth, style.outlineStyle, style.outlineColor]).toEqual(["3px", "dashed", "rgb(4, 5, 6)"]);
    } finally {
      document.documentElement.style.removeProperty("--ouro-option-highlighted-bg");
      document.documentElement.style.removeProperty("--ouro-option-highlighted-outline");
    }
    expect(getComputedStyle(highlighted).backgroundColor).toBe(fill);
    expect(getComputedStyle(highlighted).outlineColor).toBe(ring);
  });

  it("leaves the rest of the page exposed while its list is open, so the gate passes from the page's main landmark", async () => {
    const main = document.createElement("main");
    main.innerHTML = '<h1>Recipes</h1><a href="#notes">Notes</a><span> for each recipe</span><span aria-hidden="true" data-ornament="">~</span>';
    document.body.append(main);
    mounted.push(main);
    const host = document.createElement("div");
    main.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        <OuroProvider portalContainer={main}>
          <div className="grid gap-4">
            <Combobox label="Herb" name="herb" items={herbs} />
            <Combobox label="Garnish" name="garnish" items={herbs} />
          </div>
        </OuroProvider>,
      ),
    );
    // What the page hides outside the list is what it hid before the list opened.
    const hidden = () => [...main.querySelectorAll('[aria-hidden="true"]')].filter((element) => !element.closest('[data-ouro="combobox-portal"]'));
    const before = hidden();
    await userEvent.click(host.querySelector<HTMLInputElement>('input[role="combobox"]')!);
    await expect.poll(popup).not.toBeNull();
    await expect.poll(hidden).toEqual(before);
    // The list lies over the middle of main, where axe reads the background of the block the link
    // sits in, as on an app's page whose main reaches past the list (main holds no text of its own).
    const list = popup()!.getBoundingClientRect();
    main.style.height = `${2 * (list.top + list.height / 2 - main.getBoundingClientRect().top)}px`;
    const middle = main.getBoundingClientRect();
    expect(popup()!.contains(document.elementFromPoint(middle.left + middle.width / 2, middle.top + middle.height / 2))).toBe(true);
    expect(describeFindings(await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) }))).toBe("");
    // What the list hides itself, what the page hides inside what Base UI marked, what a dialog
    // opened over the list hides, and what anything hides once the list is closed, stays hidden.
    const option = popup()!.querySelector('[role="option"]')!;
    option.setAttribute("aria-hidden", "true");
    const note = main.querySelector("h1")!.appendChild(document.createElement("span"));
    note.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve));
    expect(option.getAttribute("aria-hidden")).toBe("true");
    expect(note.getAttribute("aria-hidden")).toBe("true");
    option.removeAttribute("aria-hidden");
    const heading = main.querySelector("h1")!;
    expect(heading.hasAttribute("data-base-ui-inert")).toBe(true);
    // A dialog opened over the list hides the page around itself, main among it, with the input and
    // the list inside, and what it hides in the same change beside them.
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    main.setAttribute("aria-hidden", "true");
    heading.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve));
    expect(main.getAttribute("aria-hidden")).toBe("true");
    expect(heading.getAttribute("aria-hidden")).toBe("true");
    dialog.remove();
    main.removeAttribute("aria-hidden");
    heading.removeAttribute("aria-hidden");
    await userEvent.keyboard("{Escape}");
    await expect.poll(popup).toBeNull();
    const link = main.querySelector("a")!;
    link.setAttribute("data-base-ui-inert", "");
    link.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve));
    expect(link.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens its list without searching the whole page, while it keeps the page exposed", async () => {
    const heading = document.body.appendChild(document.createElement("h1"));
    mounted.push(heading);
    heading.textContent = "Recipes";
    const { host } = await render(<Combobox label="Herb" name="herb" description="Pick one." items={herbs} />);
    // What the page hides outside the list, read without the document's own search.
    const hidden = () => [...document.body.querySelectorAll('[aria-hidden="true"]')].filter((element) => !element.closest('[data-ouro="combobox-portal"]'));
    const before = hidden();
    const searches = vi.spyOn(document, "querySelectorAll");
    // A real press, found outside the page, so the only searches counted are the page's own.
    await commands.pointerPress({ selector: 'input[role="combobox"]', action: "click" });
    await expect.poll(popup).not.toBeNull();
    expect(searches).not.toHaveBeenCalled();
    expect(hidden()).toEqual(before);
    // A dialog opened over the list hides the page around itself in one change: the field's part
    // of the page, the list's portal and the rest. All of it stays hidden.
    const portal = popup()!.closest('[data-ouro="combobox-portal"]')!;
    for (const element of [host, portal, heading]) element.setAttribute("aria-hidden", "true");
    await new Promise((resolve) => setTimeout(resolve));
    expect([host, portal, heading].map((element) => element.getAttribute("aria-hidden"))).toEqual(["true", "true", "true"]);
    for (const element of [host, portal, heading]) element.removeAttribute("aria-hidden");
  });

  it("warns when its open list renders outside every landmark of a page that has a main", async () => {
    const main = document.body.appendChild(document.createElement("main"));
    mounted.push(main);
    const { input } = await render(<Combobox label="Herb" name="herb" items={herbs} />);
    await userEvent.click(input);
    await expect.poll(popup).not.toBeNull();
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "[ouro-ui] Combobox: the open popup renders outside every landmark, so screen reader users who move by landmark miss it. Fix: <OuroProvider portalContainer={popups}> around the app, with <div ref={popups} /> inside <main>.",
    ]);
  });

  it("filters the items as you type and picks one", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(<Combobox label="Herb" name="herb" items={herbs} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "ma");
    await expect.poll(options).toEqual(["Rosemary"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith("Rosemary");
    expect(input.value).toBe("Rosemary");
    expect(host.querySelector<HTMLInputElement>('input[name="herb"]')!.value).toBe("Rosemary");
    await expect.poll(popup).toBeNull();
  });

  it("takes items with a value and a label, and submits the value", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(
      <Combobox label="Cheese" name="cheese" items={cheeses} defaultValue="gouda" onValueChange={onValueChange} />,
    );
    expect(input.value).toBe("Gouda");
    expect(host.querySelector<HTMLInputElement>('input[name="cheese"]')!.value).toBe("gouda");
    // Pressing the chevron opens the list.
    await userEvent.click(host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!);
    await expect.poll(options).toEqual(["Brie", "Cheddar", "Feta", "Gouda"]);
    const feta = [...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === "Feta")!;
    expect(feta.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(page.getByRole("option", { name: "Brie" }));
    expect(onValueChange).toHaveBeenLastCalledWith("brie");
  });

  it("follows a controlled value", async () => {
    function Controlled() {
      const [value, setValue] = useState<string | null>("brie");
      return (
        <>
          <Combobox label="Cheese" items={cheeses} value={value} onValueChange={setValue} />
          <button type="button" onClick={() => setValue("cheddar")}>
            Sharp
          </button>
          <output>{String(value)}</output>
        </>
      );
    }
    const { input } = await render(<Controlled />);
    expect(input.value).toBe("Brie");
    await userEvent.click(page.getByRole("button", { name: "Sharp" }));
    expect(input.value).toBe("Cheddar");
  });

  it("shows the empty message when nothing matches", async () => {
    const { input } = await render(<Combobox label="Herb" items={herbs} emptyLabel="No herbs match." />);
    await userEvent.click(input);
    await userEvent.type(input, "zz");
    await expect.element(page.getByText("No herbs match.")).toBeVisible();
  });

  it("takes content for its empty state, such as a picture with words, said politely once each time nothing matches", async () => {
    const announced = watchAnnouncements();
    try {
      const empty = (
        <figure data-testid="nothing" style={{ margin: 0 }}>
          <svg aria-hidden="true" width="48" height="48" />
          <figcaption>No herbs by that name.</figcaption>
        </figure>
      );
      const { input } = await render(<Combobox label="Herb" items={herbs} empty={empty} emptyLabel="Unused" />);
      await userEvent.click(input);
      await userEvent.type(input, "zz");
      await expect.element(page.getByText("No herbs by that name.")).toBeVisible();
      const region = document.querySelector('[data-testid="nothing"]')!.closest('[role="status"]')!;
      expect(region.getAttribute("aria-live")).toBe("polite");
      expect(document.body.textContent).not.toContain("Unused");
      // Typing on while nothing matches leaves it as it was, so it is not said again.
      await userEvent.type(input, "z");
      await act(async () => {});
      expect(announced.count("No herbs by that name.")).toBe(1);
      // Matching again, and then nothing again, is a change, said once more.
      await userEvent.clear(input);
      await userEvent.type(input, "b");
      await expect.element(page.getByRole("option", { name: "Basil" })).toBeVisible();
      await userEvent.type(input, "q");
      await expect.poll(() => announced.count("No herbs by that name.")).toBe(2);
    } finally {
      announced.stop();
    }
  });

  it("clears the value with the clear button and puts focus back in the input", async () => {
    const onValueChange = vi.fn();
    const { input, button } = await render(<Combobox label="Herb" items={herbs} defaultValue="Dill" onValueChange={onValueChange} />);
    await userEvent.click(button("Clear")!);
    expect(onValueChange).toHaveBeenLastCalledWith(null);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("translates its button labels", async () => {
    const { button } = await render(<Combobox label="Kraut" items={herbs} defaultValue="Dill" clearLabel="Leeren" />);
    expect(button("Leeren")).not.toBeNull();
  });

  it("forwards its ref to the input", async () => {
    const ref = createRef<HTMLInputElement>();
    const { input } = await render(<Combobox label="Herb" items={herbs} ref={ref} />);
    expect(ref.current).toBe(input);
  });

  it("lets app layout classes win on the root", async () => {
    const { root } = await render(<Combobox label="Herb" items={herbs} className="mt-6" />);
    expect(getComputedStyle(root).marginTop).toBe("24px");
  });
});

describe("Combobox async", () => {
  it("hands typing to onInputChange and shows the app's items unfiltered", async () => {
    // The search answers when the test says so, so the loading state lasts as long as the checks need.
    let answer = () => {};
    function Search() {
      const [results, setResults] = useState<string[]>([]);
      const [loading, setLoading] = useState(false);
      return (
        <Combobox
          label="Recipe"
          items={results}
          loading={loading}
          onInputChange={(text) => {
            setLoading(true);
            answer = () => {
              setResults(text ? [`${text} soup`, `${text} pie`] : []);
              setLoading(false);
            };
          }}
        />
      );
    }
    const { input } = await render(<Search />);
    await userEvent.click(input);
    await userEvent.type(input, "leek");
    await expect.element(page.getByText("Loading…")).toBeVisible();
    expect(popup()!.getAttribute("aria-busy")).toBe("true");
    await act(async () => answer());
    // The app's items are shown as given: "leek pie" does not contain "leek soup" and both show.
    await expect.poll(options).toEqual(["leek soup", "leek pie"]);
    expect(popup()!.hasAttribute("aria-busy")).toBe(false);
  });

  it("does not search again when an item is picked", async () => {
    const onInputChange = vi.fn();
    const { input } = await render(<Combobox label="Recipe" items={["Leek soup"]} onInputChange={onInputChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "l");
    expect(onInputChange).toHaveBeenLastCalledWith("l");
    const calls = onInputChange.mock.calls.length;
    await userEvent.click(page.getByRole("option", { name: "Leek soup" }));
    expect(input.value).toBe("Leek soup");
    expect(onInputChange.mock.calls.length).toBe(calls);
  });

  it("keeps a picked item's label when the results change", async () => {
    const { input, rerender } = await render(<Combobox label="Cheese" items={cheeses} defaultValue="brie" onInputChange={() => {}} />);
    expect(input.value).toBe("Brie");
    await rerender(<Combobox label="Cheese" items={[]} defaultValue="brie" onInputChange={() => {}} />);
    expect(input.value).toBe("Brie");
  });

  it("shows a value it has not seen among the items as the value itself", async () => {
    const { input } = await render(<Combobox label="Cheese" items={[]} defaultValue="comté" onInputChange={() => {}} />);
    expect(input.value).toBe("comté");
  });

  it("waits for a search before saying nothing matched", async () => {
    const { input } = await render(<Combobox label="Recipe" items={[]} onInputChange={() => {}} />);
    await userEvent.click(input);
    await expect.poll(popup).not.toBeNull();
    expect(popup()!.textContent).not.toContain("No results");
    await userEvent.type(input, "zz");
    await expect.element(page.getByText("No results")).toBeVisible();
  });

  it("translates the loading message", async () => {
    const { input } = await render(<Combobox label="Rezept" items={[]} loading loadingLabel="Lädt…" />);
    await userEvent.click(input);
    await userEvent.type(input, "x");
    await expect.element(page.getByText("Lädt…")).toBeVisible();
  });
});

describe("Combobox multiple", () => {
  it("updates a selected chip when its item's label changes", async () => {
    const { host, rerender } = await render(
      <Combobox label="Cheese" multiple items={[{ value: "brie", label: "Brie" }]} defaultValue={["brie"]} />,
    );
    expect(host.querySelector("[data-ouro-combobox-chip]")!.textContent).toContain("Brie");
    await rerender(<Combobox label="Cheese" multiple items={[{ value: "brie", label: "Soft cheese" }]} defaultValue={["brie"]} />);
    expect(host.querySelector("[data-ouro-combobox-chip]")!.textContent).toContain("Soft cheese");
  });

  it("keeps the search clear at the trailing edge without growing the field", async () => {
    const { host, input, button } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    host.style.maxWidth = "388px";
    const group = host.querySelector<HTMLElement>("[data-ouro-input-group]")!;
    const height = group.getBoundingClientRect().height;
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    const clear = button("Clear search")!.getBoundingClientRect();
    const arrow = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!.getBoundingClientRect();
    const box = group.getBoundingClientRect();
    expect(box.height).toBeCloseTo(height, 0);
    expect(box.right - arrow.right).toBeGreaterThanOrEqual(0);
    expect(box.right - arrow.right).toBeLessThan(14);
    expect(clear.right).toBeLessThanOrEqual(arrow.left);
    expect(arrow.left - clear.right).toBeLessThanOrEqual(8);
  });

  it("wraps the search to its own row before it truncates its placeholder", async () => {
    const { host, input } = await render(<Combobox label="Herbs" multiple items={herbs} placeholder="Add a herb" defaultValue={["Basil", "Mint"]} />);
    host.style.maxWidth = "388px";
    expect(input.getBoundingClientRect().width).toBeGreaterThanOrEqual(96);
  });

  it("keeps a long search and its clear action inside a narrow field", async () => {
    const { host, input, button } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    host.style.maxWidth = "260px";
    await userEvent.click(input);
    await userEvent.type(input, "mint leaves for the whole family");
    const clear = button("Clear search")!;
    const group = host.querySelector<HTMLElement>("[data-ouro-input-group]")!.getBoundingClientRect();
    const arrow = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!.getBoundingClientRect();
    expect(clear.getBoundingClientRect().right).toBeLessThanOrEqual(arrow.left);
    expect(arrow.right).toBeLessThanOrEqual(group.right);
    await userEvent.click(clear);
    expect(input.value).toBe("");
  });

  it("keeps the search row inside a narrow field whose corners are round enough to push the chips in", async () => {
    // A capsule's corner insets the chips by its radius, here half the field's height.
    const { host, input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    host.style.maxWidth = "260px";
    host.style.setProperty("--ouro-control-radius", "9999px");
    await userEvent.click(input);
    await userEvent.type(input, "mint leaves for the whole family");
    const field = host.querySelector<HTMLElement>("[data-ouro-input-group]")!;
    const inset = Number.parseFloat(getComputedStyle(field).paddingInlineStart);
    expect(inset).toBeGreaterThan(20);
    const row = host.querySelector<HTMLElement>('[data-slot="combobox-input-row"]')!.getBoundingClientRect();
    const arrow = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    expect(row.left - box.left).toBeGreaterThanOrEqual(inset);
    expect(row.right).toBeLessThanOrEqual(box.right);
    expect(arrow.right).toBeLessThanOrEqual(box.right);
  });

  it("keeps search clear at the trailing edge in right-to-left layouts", async () => {
    const { host, input, button } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    host.dir = "rtl";
    host.style.maxWidth = "388px";
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    const clear = button("Clear search")!.getBoundingClientRect();
    const arrow = host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!.getBoundingClientRect();
    const group = host.querySelector<HTMLElement>("[data-ouro-input-group]")!.getBoundingClientRect();
    expect(arrow.left - group.left).toBeGreaterThanOrEqual(0);
    expect(arrow.left - group.left).toBeLessThan(14);
    expect(arrow.right).toBeLessThanOrEqual(clear.left);
    expect(clear.left - arrow.right).toBeLessThanOrEqual(8);
  });

  it("uses only the pressed border after clicking the multiple input, and keeps the keyboard outline", async () => {
    const { input, group } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    expect(getComputedStyle(group).outlineStyle).toBe("none");
    await userEvent.keyboard("{ArrowDown}");
    expect(getComputedStyle(group).outlineStyle).toBe("solid");
  });

  it("shows what the search clear button does on keyboard focus", async () => {
    const { input, group } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    await expect.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Clear search");
    const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')!;
    expect(tooltip.getBoundingClientRect().bottom).toBeLessThanOrEqual(group.getBoundingClientRect().top - 4);
  });

  it("shows what the search clear button does on hover", async () => {
    const { input, button } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await userEvent.hover(button("Clear search")!);
    await expect.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Clear search");
  });

  it("groups the selection action beneath the results and aligns it with their labels", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    const clear = page.getByRole("button", { name: "Clear all selections" }).element() as HTMLElement;
    const footer = clear.parentElement!;
    const option = document.querySelector<HTMLElement>('[role="option"] span.col-start-2')!;
    const label = clear.querySelector<HTMLElement>('[data-slot="button-label"] > span')!;
    expect(getComputedStyle(footer).borderTopStyle).toBe("solid");
    expect(parseFloat(getComputedStyle(footer).borderTopWidth)).toBeGreaterThanOrEqual(1);
    expect(Math.abs(label.getBoundingClientRect().left - option.getBoundingClientRect().left)).toBeLessThanOrEqual(2);
    const reference = document.createElement("span");
    reference.style.color = "var(--primary)";
    footer.append(reference);
    expect(getComputedStyle(clear).color).toBe(getComputedStyle(reference).color);
    reference.remove();
  });

  it("offers the selection action only to a multiple field with a query", async () => {
    const { input } = await render(
      <>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />
        <Combobox label="Herb" items={herbs} defaultValue="Basil" />
      </>,
    );
    const [multiple, single] = page.getByRole("combobox").elements() as HTMLInputElement[];
    expect(input).toBe(multiple);
    await userEvent.click(multiple!);
    await expect.poll(popup).not.toBeNull();
    expect(document.querySelector('[data-slot="combobox-selections"]')).toBeNull();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(single!);
    await userEvent.keyboard("m");
    await expect.poll(popup).not.toBeNull();
    expect(document.querySelector('[data-slot="combobox-selections"]')).toBeNull();
  });

  it("keeps the selection action's focus ring clear of the popup and divider", async () => {
    const { host, input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    await pressTab();
    await pressTab();
    const clear = page.getByRole("button", { name: "Clear all selections" }).element() as HTMLElement;
    expect(document.activeElement).toBe(clear);
    const style = getComputedStyle(clear);
    expect(style.outlineStyle).toBe("solid");
    const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const box = clear.getBoundingClientRect();
    const footer = clear.parentElement!;
    const popup = footer.closest<HTMLElement>('[data-ouro="combobox-popup"]')!;
    const popupBox = popup.getBoundingClientRect();
    const popupStyle = getComputedStyle(popup);
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:calc(var(--spacing, 0.25rem) * 0.5)";
    host.append(probe);
    const minimum = probe.getBoundingClientRect().width;
    probe.remove();
    expect(box.top - reach - footer.getBoundingClientRect().top - parseFloat(getComputedStyle(footer).borderTopWidth)).toBeGreaterThanOrEqual(minimum);
    expect(box.left - reach - popupBox.left - parseFloat(popupStyle.borderLeftWidth)).toBeGreaterThanOrEqual(minimum);
    expect(popupBox.right - parseFloat(popupStyle.borderRightWidth) - box.right - reach).toBeGreaterThanOrEqual(minimum);
    expect(popupBox.bottom - parseFloat(popupStyle.borderBottomWidth) - box.bottom - reach).toBeGreaterThanOrEqual(minimum);
  });

  it("clears a query without removing the selected chips", async () => {
    const changed = vi.fn();
    const { host, input } = await render(
      <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    const clear = host.querySelector<HTMLButtonElement>('[data-ouro-part="clear"]')!;
    await userEvent.click(clear);
    expect([...host.querySelectorAll("[data-ouro-combobox-chip] > span")].map((chip) => chip.textContent)).toEqual(["Basil", "Mint"]);
    expect(changed).not.toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("clears selected chips from the field in one press when there is no query", async () => {
    const changed = vi.fn();
    const { host, input } = await render(
      <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />,
    );
    const clear = host.querySelector<HTMLButtonElement>('[data-ouro-part="clear"]');
    expect(clear?.textContent).toBe("Clear all selections");
    await userEvent.click(clear!);
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    expect(input.value).toBe("");
  });

  it("shows no clear button in the field while nothing is selected", async () => {
    const { host } = await render(<Combobox label="Herbs" multiple items={herbs} />);
    expect(host.querySelector('[data-ouro-part="clear"]')).toBeNull();
  });

  it("keeps both multiple-field clear icons inside their controls at compact density", async () => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    onTestFinished(() => page.viewport(before.width, before.height));
    await page.viewport(1280, 800);
    const { host, input } = await render(
      <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />,
    );
    host.style.setProperty("--spacing", "2.4px");
    const check = () => {
      const clear = host.querySelector<HTMLElement>('[data-ouro-part="clear"]')!;
      const icon = clear.querySelector<SVGElement>("svg")!;
      expect(clear.getBoundingClientRect().height).toBeGreaterThanOrEqual(icon.getBoundingClientRect().height);
      expect(clear.getBoundingClientRect().width).toBeGreaterThanOrEqual(icon.getBoundingClientRect().width);
    };
    check();
    await userEvent.type(input, "mi");
    check();
  });

  it("clears controlled custom chips from the field after clearing a search", async () => {
    function Tags() {
      const [picked, setPicked] = useState(["Homemade", "Mint"]);
      const [query, setQuery] = useState("");
      return <Combobox label="Tags" multiple allowCustomValue items={herbs} value={picked} onValueChange={setPicked} inputValue={query} onInputChange={setQuery} />;
    }
    const { host, input, button } = await render(<Tags />);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await userEvent.click(button("Clear search")!);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(2);
    await userEvent.click(button("Clear all selections")!);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("restores uncontrolled multiple selections when their form resets", async () => {
    const changed = vi.fn();
    let cancel = false;
    const { host, button } = await render(
      <form onReset={(event) => { if (cancel) event.preventDefault(); }}>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />
        <button type="reset">Reset</button>
      </form>,
    );
    await userEvent.click(button("Clear all selections")!);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    await userEvent.click(button("Reset")!);
    await expect.poll(() => [...host.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.textContent)).toEqual([
      expect.stringContaining("Basil"), expect.stringContaining("Mint"),
    ]);
    expect(changed.mock.calls).toEqual([[[]], [["Basil", "Mint"]]]);
    await userEvent.click(button("Clear all selections")!);
    cancel = true;
    await userEvent.click(button("Reset")!);
    // Let the reset's post-dispatch task run before asserting that it did not restore.
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  const resetForm = (changed: (value: string[]) => void, defaultValue?: string[]) => (
    <form>
      <Combobox label="Herbs" multiple items={herbs} {...(defaultValue ? { defaultValue } : {})} onValueChange={changed} />
      <button type="reset">Reset</button>
    </form>
  );

  it("resets to no selections without a default", async () => {
    const changed = vi.fn();
    const first = await render(resetForm(changed));
    await userEvent.click(first.input);
    await userEvent.type(first.input, "Bas");
    await userEvent.click(page.getByRole("option", { name: "Basil" }));
    expect(first.host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(1);
    await userEvent.click(first.button("Reset")!);
    await expect.poll(() => first.host.querySelectorAll("[data-ouro-combobox-chip]").length).toBe(0);
    expect(changed).toHaveBeenLastCalledWith([]);
  });

  it("leaves selections already back at the default when the form resets", async () => {
    const changed = vi.fn();
    const second = await render(resetForm(changed, ["Basil"]));
    await userEvent.click(second.button("Clear all selections")!);
    await userEvent.click(second.input);
    await userEvent.type(second.input, "Bas");
    await userEvent.click(page.getByRole("option", { name: "Basil" }));
    changed.mockClear();
    await userEvent.click(second.button("Reset")!);
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps cleared selections when a later document listener cancels a reset", async () => {
    const changed = vi.fn();
    const { host, button } = await render(
      <form>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />
        <button type="reset">Reset</button>
      </form>,
    );
    await userEvent.click(button("Clear all selections")!);
    const cancel = vi.fn((event: Event) => event.preventDefault());
    document.addEventListener("reset", cancel);
    try {
      await userEvent.click(button("Reset")!);
      await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
      expect(cancel).toHaveBeenCalledOnce();
      expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
      expect(changed.mock.calls).toEqual([[[]]]);
    } finally {
      document.removeEventListener("reset", cancel);
    }
  });

  it("reaches the multiple query clear action by Tab and keeps the selected chips", async () => {
    const { host, input } = await render(
      <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    const clear = host.querySelector<HTMLButtonElement>('[data-ouro-part="clear"]')!;
    expect(document.activeElement).toBe(clear);
    expect(clear.textContent).toBe("Clear search");
    await userEvent.keyboard("{Enter}");
    expect(input.value).toBe("");
    expect([...host.querySelectorAll("[data-ouro-combobox-chip] > span")].map((chip) => chip.textContent)).toEqual(["Basil", "Mint"]);
  });

  it("clears all selected chips by an explicitly named action without clearing the query", async () => {
    const changed = vi.fn();
    const { host, input } = await render(
      <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await userEvent.click(page.getByRole("button", { name: "Clear all selections" }));
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    expect(input.value).toBe("di");
  });

  it("clears search text when there are no selected chips", async () => {
    const changed = vi.fn();
    const searched = vi.fn();
    const { input, button } = await render(<Combobox label="Herbs" multiple items={herbs} onValueChange={changed} onInputChange={searched} />);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await userEvent.click(button("Clear search")!);
    expect(input.value).toBe("");
    expect(searched).toHaveBeenLastCalledWith("");
    expect(changed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("keeps controlled search and selections separate, with translated clear actions", async () => {
    function Herbs() {
      const [picked, setPicked] = useState(["Basil", "Mint"]);
      const [query, setQuery] = useState("");
      return (
        <Combobox label="Kräuter" multiple items={herbs} value={picked} onValueChange={setPicked}
          inputValue={query} onInputChange={setQuery} clearLabel="Auswahl löschen" clearSearchLabel="Suche löschen" />
      );
    }
    const { host, input, button } = await render(<Herbs />);
    const chipLabels = () => [...host.querySelectorAll("[data-ouro-combobox-chip] > span")].map((chip) => chip.textContent);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await userEvent.click(button("Suche löschen")!);
    expect(input.value).toBe("");
    expect(chipLabels()).toEqual(["Basil", "Mint"]);
    await userEvent.type(input, "di");
    await userEvent.click(page.getByRole("button", { name: "Auswahl löschen" }));
    expect(chipLabels()).toEqual([]);
    expect(input.value).toBe("di");
  });

  it("lets Tab leave the query clear action", async () => {
    const { host, input } = await render(
      <><Combobox label="Herbs" multiple items={herbs} /><button type="button">Next</button></>,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    expect(document.activeElement).toBe(host.querySelector('[data-ouro-part="clear"]'));
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Next");
    await expect.poll(popup).toBeNull();
  });

  it("reaches selection clear by Tab without discarding the search", async () => {
    const changed = vi.fn();
    const { host, input } = await render(
      <><Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} onValueChange={changed} /><button type="button">Next</button></>,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    expect(document.activeElement).toBe(host.querySelector('[data-ouro-part="clear"]'));
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('[role="option"]')).not.toBeNull();
    await pressTab({ shift: true });
    expect(document.activeElement).toBe(host.querySelector('[data-ouro-part="clear"]'));
    await pressTab();
    await userEvent.keyboard("{Enter}");
    expect(changed).toHaveBeenLastCalledWith([]);
    expect(input.value).toBe("di");
    expect(document.activeElement).toBe(input);
  });

  it("shows the focused clear action's ring and returns it to the option", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Mint"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    await userEvent.keyboard("{ArrowDown}");
    const option = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!;
    expect(getComputedStyle(option).outlineStyle).toBe("solid");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear search");
    expect(getComputedStyle(document.activeElement!).outlineStyle).toBe("solid");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    expect(getComputedStyle(document.activeElement!).outlineStyle).toBe("solid");
    await pressTab({ shift: true });
    await pressTab({ shift: true });
    expect(document.activeElement).toBe(input);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('[role="option"]')).not.toBeNull();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')).not.toBeNull();
    const highlighted = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!;
    expect(getComputedStyle(highlighted).outlineStyle).toBe("solid");
  });

  it("keeps the input focused when the clear actions are pressed with the mouse", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "mi");
    const clear = page.getByRole("button", { name: "Clear search" }).element();
    expect(clear.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
  });

  it("returns from selection clear to the next control in page order", async () => {
    const { input } = await render(
      <><Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} /><button type="button">Next</button></>,
    );
    await userEvent.click(input);
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Next");
    await expect.poll(popup).toBeNull();
  });

  it("closes the popup when Tab moves focus straight out of the field", async () => {
    const { input } = await render(<><Combobox label="Herbs" items={herbs} /><button type="button">Next</button></>);
    await userEvent.click(input);
    expect(popup()).not.toBeNull();
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Next");
    await expect.poll(popup).toBeNull();
  });

  it("keeps the popup open when Shift+Tab returns from selection clear to the input", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    await pressTab({ shift: true });
    expect(document.activeElement).toBe(input);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(popup()).not.toBeNull();
  });

  it("returns focus to the input when Escape closes selection clear", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    expect(popup()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(popup).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("returns focus to the input when Escape closes the popup's selection clear", async () => {
    const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    expect(popup()!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(popup).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("returns from selection clear to the next control with a search present", async () => {
    const { input } = await render(
      <><Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} /><button type="button">Next</button></>,
    );
    await userEvent.click(input);
    await userEvent.type(input, "di");
    await pressTab();
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Clear all selections");
    await pressTab();
    expect(document.activeElement?.textContent).toBe("Next");
    await expect.poll(popup).toBeNull();
  });

  it("does not enable the search clear action on a disabled field", async () => {
    const searched = vi.fn();
    const { button } = await render(<Combobox label="Herbs" multiple disabled items={herbs} inputValue="di" onInputChange={searched} />);
    expect(button("Clear search")!.disabled).toBe(true);
    expect(searched).not.toHaveBeenCalled();
  });

  it("keeps its fixed sizes at a compact --spacing: a chip's remove glyph, the chevron's glyph, a chosen option's check and the loading spinner", async () => {
    await page.viewport(1024, 768);
    const { host } = await render(
      <>
        <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />
        <Combobox label="Rezept" items={[]} loading loadingLabel="Lädt…" />
      </>,
    );
    const both = async (expected: number[], read: () => number[]) => {
      expect(read()).toEqual(expected);
      host.style.setProperty("--spacing", "0.2rem");
      expect(read()).toEqual(expected);
      host.style.removeProperty("--spacing");
    };
    const width = (element: Element | null | undefined) => element!.getBoundingClientRect().width;
    await both([14, 24, 16], () => [width(host.querySelector("[data-ouro-combobox-chip-remove] svg")), width(host.querySelector("[data-ouro-combobox-icon]")), width(host.querySelector("[data-ouro-combobox-icon] svg"))]);
    await userEvent.click(host.querySelector<HTMLElement>("[data-ouro-combobox-icon]")!);
    await expect.poll(() => document.querySelector('[role="option"][aria-selected="true"] svg')).not.toBeNull();
    await both([16], () => [width(document.querySelector('[role="option"][aria-selected="true"] svg'))]);
    await userEvent.keyboard("{Escape}");
    const rezept = page.getByLabelText("Rezept");
    await userEvent.click(rezept);
    await userEvent.type(rezept, "x");
    await expect.poll(() => [...document.querySelectorAll("svg")].find((svg) => svg.getAttribute("class")?.includes("ouro-spin"))).toBeDefined();
    await both([16], () => [parseFloat(getComputedStyle([...document.querySelectorAll("svg")].find((svg) => svg.getAttribute("class")?.includes("ouro-spin"))!).width)]);
  });

  it("shows a chip per pick and submits each value", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(
      <Combobox label="Herbs" name="herbs" multiple items={herbs} defaultValue={["Basil"]} onValueChange={onValueChange} />,
    );
    const chips = () => [...host.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.firstChild!.textContent);
    expect(chips()).toEqual(["Basil"]);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith(["Basil", "Thyme"]);
    expect(chips()).toEqual(["Basil", "Thyme"]);
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="herbs"]')].map((hidden) => hidden.value)).toEqual(["Basil", "Thyme"]);
  });

  it("removes a chip with its remove button", async () => {
    const onValueChange = vi.fn();
    const { button, input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Dill"]} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "m");
    const removeIcon = button("Remove Basil")!.querySelector("svg")!;
    const clearIcon = button("Clear search")!.querySelector("svg")!;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(removeIcon.getBoundingClientRect().width).toBe(rem * 0.875);
    expect(clearIcon.getBoundingClientRect().width).toBe(rem);
    expect(getComputedStyle(removeIcon).pointerEvents).toBe("none");
    await userEvent.click(button("Remove Basil")!);
    expect(onValueChange).toHaveBeenLastCalledWith(["Dill"]);
  });

  it("keeps a focused chip remove ring clear of its label", async () => {
    const { host } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const chip = host.querySelector<HTMLElement>("[data-ouro-combobox-chip]")!;
    const label = chip.querySelector<HTMLElement>(":scope > span")!;
    const remove = chip.querySelector<HTMLButtonElement>("[data-ouro-combobox-chip-remove]")!;
    await userEvent.keyboard("{ArrowDown}");
    await act(async () => remove.focus({ focusVisible: true } as FocusOptions));
    const style = getComputedStyle(remove);
    expect(style.outlineStyle).toBe("solid");
    const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:calc(var(--spacing, 0.25rem) * 0.5)";
    host.append(probe);
    const minimum = probe.getBoundingClientRect().width;
    probe.remove();
    expect(remove.getBoundingClientRect().left - reach - label.getBoundingClientRect().right).toBeGreaterThanOrEqual(minimum);
  });

  it("moves between its chips with the arrow keys of a right-to-left page, where the last chip sits right of the input", async () => {
    document.documentElement.dir = "rtl";
    try {
      const { input } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil", "Dill"]} />);
      input.focus();
      const focused = () => document.activeElement?.closest("[data-ouro-combobox-chip]")?.firstChild?.textContent ?? document.activeElement?.tagName;
      const path: (string | undefined)[] = [];
      for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft"]) {
        await userEvent.keyboard(`{${key}}`);
        path.push(focused());
      }
      expect(path).toEqual(["Dill", "Basil", "Dill", "INPUT"]);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("translates the remove label", async () => {
    const { button } = await render(
      <Combobox label="Kräuter" multiple items={herbs} defaultValue={["Dill"]} removeLabel={(item) => `${item} entfernen`} />,
    );
    expect(button("Dill entfernen")).not.toBeNull();
  });
});

describe("Combobox allowCustomValue", () => {
  it("honors a cancelled or uncancelled reset of typed text", async () => {
    const changed = vi.fn();
    let cancel = true;
    const { input, button } = await render(
      <form onReset={(event) => { if (cancel) event.preventDefault(); }}>
        <Combobox label="Cuisine" allowCustomValue items={["Thai"]} defaultValue="Thai" onValueChange={changed} />
        <button type="reset">Reset</button>
      </form>,
    );
    await userEvent.click(input);
    await userEvent.type(input, " food{Escape}");
    await userEvent.click(button("Reset")!);
    // Let the reset's post-dispatch task run before asserting that it did not restore.
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    expect(input.value).toBe("Thai food");
    expect(changed).toHaveBeenLastCalledWith("Thai food");
    cancel = false;
    await userEvent.click(button("Reset")!);
    await expect.poll(() => input.value).toBe("Thai");
    expect(changed).toHaveBeenLastCalledWith("Thai");
  });

  it("shows the end of long text on End in a right-to-left page, where the end is on the left", async () => {
    document.documentElement.dir = "rtl";
    try {
      const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={["Thai"]} defaultValue={"Cooking with ".repeat(12)} />);
      input.focus();
      input.setSelectionRange(0, 0);
      await userEvent.keyboard("{End}");
      expect(input.scrollWidth).toBeGreaterThan(input.clientWidth);
      expect(input.scrollLeft).toBeLessThan(0);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("keeps what people type and suggests matching items", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(
      <Combobox label="Cuisine" name="cuisine" allowCustomValue items={["Italian", "Indian", "Thai"]} onValueChange={onValueChange} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "Ind");
    await expect.poll(options).toEqual(["Indian"]);
    await userEvent.type(input, "onesian");
    expect(onValueChange).toHaveBeenLastCalledWith("Indonesian");
    input.blur();
    expect(input.value).toBe("Indonesian");
    expect(host.querySelector<HTMLInputElement>('input[name="cuisine"]')!.value).toBe("Indonesian");
  });

  it("fills the input with a picked suggestion", async () => {
    const onValueChange = vi.fn();
    const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={["Italian", "Thai"]} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "Th");
    await userEvent.click(page.getByRole("option", { name: "Thai" }));
    expect(input.value).toBe("Thai");
    expect(onValueChange).toHaveBeenLastCalledWith("Thai");
  });

  it("can be controlled", async () => {
    function Cuisine() {
      const [value, setValue] = useState("Thai");
      return (
        <>
          <Combobox label="Cuisine" allowCustomValue items={["Italian", "Thai"]} value={value} onValueChange={setValue} />
          <output>{value}</output>
        </>
      );
    }
    const { input, host } = await render(<Cuisine />);
    expect(input.value).toBe("Thai");
    await userEvent.click(input);
    await userEvent.type(input, "!");
    expect(host.querySelector("output")!.textContent).toBe("Thai!");
  });

  it("does not search again when a suggestion is picked", async () => {
    const onInputChange = vi.fn();
    const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={["Thai", "Thali"]} onInputChange={onInputChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "Tha");
    const calls = onInputChange.mock.calls.length;
    await userEvent.click(page.getByRole("option", { name: "Thali" }));
    expect(input.value).toBe("Thali");
    expect(onInputChange.mock.calls.length).toBe(calls);
  });

  it("waits for a search before saying nothing matched", async () => {
    const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={[]} onInputChange={() => {}} />);
    await userEvent.click(input);
    expect(document.body.textContent).not.toContain("No results");
    await userEvent.type(input, "zz");
    await expect.element(page.getByText("No results")).toBeVisible();
  });

  it("says nothing matched for a controlled search with no results", async () => {
    const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={[]} value="zz" onInputChange={() => {}} />);
    await userEvent.click(input);
    await expect.element(page.getByText("No results")).toBeVisible();
  });

  it("leaves filtering to onInputChange, which hears every keystroke", async () => {
    const onInputChange = vi.fn();
    const { input } = await render(<Combobox label="Cuisine" allowCustomValue items={["Italian", "Thai"]} onInputChange={onInputChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "Zz");
    expect(onInputChange).toHaveBeenLastCalledWith("Zz");
    expect(options()).toEqual(["Italian", "Thai"]);
  });
});

describe("Combobox multiple allowCustomValue", () => {
  const tags = ["Weeknight", "Quick lunch", "Vegan"];
  const chips = (host: HTMLElement) => [...host.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.querySelector("span")!.textContent);
  const submitted = (host: HTMLElement) => [...host.querySelectorAll<HTMLInputElement>('input[name="tags"]')].map((hidden) => hidden.value);
  /** Pastes text into the input as a person would, with the clipboard's text on the event; false when Combobox took the paste over. */
  const paste = async (input: HTMLInputElement, text: string) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    let kept = true;
    await act(async () => {
      kept = input.dispatchEvent(event);
    });
    return kept;
  };

  it("makes typed text a chip on Enter when no suggestion is highlighted, and submits one entry per chip", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(<Combobox label="Tags" name="tags" multiple allowCustomValue items={tags} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "Date   night");
    // The popup offers no row for typed text: Enter is how it becomes a chip.
    expect(options()).toEqual([]);
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith(["Date night"]);
    expect(chips(host)).toEqual(["Date night"]);
    expect(input.value).toBe("");
    expect(submitted(host)).toEqual(["Date night"]);
  });

  it("makes a chip on Enter in a form without submitting it, and leaves Enter in an empty input to the form", async () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault());
    const { input, host } = await render(
      <form onSubmit={(event) => onSubmit(event.nativeEvent)}>
        <Combobox label="Tags" multiple allowCustomValue items={tags} />
        <button type="submit" data-test-harness="">
          Save
        </button>
      </form>,
    );
    await userEvent.click(input);
    await userEvent.type(input, "Picnic{Enter}");
    expect(chips(host)).toEqual(["Picnic"]);
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("picks a highlighted suggestion on Enter", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(<Combobox label="Tags" multiple allowCustomValue items={tags} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "veg");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith(["Vegan"]);
    expect(chips(host)).toEqual(["Vegan"]);
  });

  it("suggests items ignoring case and extra spaces", async () => {
    const { input } = await render(<Combobox label="Tags" multiple allowCustomValue items={tags} />);
    await userEvent.click(input);
    await userEvent.type(input, "  QUICK   lu");
    await expect.poll(options).toEqual(["Quick lunch"]);
  });

  it("picks the item that typed text matches ignoring case, so no duplicate chip appears", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(
      <Combobox label="Tags" name="tags" multiple allowCustomValue items={[{ value: "weeknight", label: "Weeknight" }]} onValueChange={onValueChange} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "  weeknight ");
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith(["weeknight"]);
    await userEvent.type(input, "WEEKNIGHT");
    await userEvent.keyboard("{Enter}");
    // The same chip again changes nothing, so the app hears nothing.
    expect(onValueChange).toHaveBeenCalledTimes(1);
    await userEvent.type(input, "Picnic{Enter}picnic{Enter}");
    expect(chips(host)).toEqual(["Weeknight", "Picnic"]);
    expect(submitted(host)).toEqual(["weeknight", "Picnic"]);
  });

  it("matches an item past its stray spaces and with ß as SS, and keeps a space that is not extra", async () => {
    const { input, host } = await render(<Combobox label="Tags" name="tags" multiple allowCustomValue items={["Quick lunch", "Straße", "Vegan "]} />);
    await userEvent.click(input);
    await userEvent.type(input, "quicklunch{Enter}strasse{Enter}vegan{Enter}");
    expect(chips(host)).toEqual(["quicklunch", "Straße", "Vegan "]);
    expect(submitted(host)).toEqual(["quicklunch", "Straße", "Vegan "]);
  });

  it("makes no chip of a disabled item's name, and keeps a disabled item already picked", async () => {
    const items = [
      { value: "feta", label: "Feta", disabled: true },
      { value: "gouda", label: "Gouda", disabled: true },
      "Brie",
    ];
    const { input, host } = await render(<Combobox label="Cheeses" multiple allowCustomValue items={items} defaultValue={["feta"]} />);
    await userEvent.click(input);
    await userEvent.type(input, "gouda{Enter}");
    expect(chips(host)).toEqual(["Feta"]);
    await userEvent.type(input, "Picnic{Enter}");
    expect(chips(host)).toEqual(["Feta", "Picnic"]);
  });

  it("makes a chip at each comma, and a pasted list becomes a chip per entry", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(<Combobox label="Tags" multiple allowCustomValue items={tags} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "spicy,");
    expect(chips(host)).toEqual(["spicy"]);
    expect(input.value).toBe("");
    // Blank entries make no chip, and Combobox takes the paste over so the text does not land in the input.
    expect(await paste(input, "quick lunch, ,one pot")).toBe(false);
    expect(chips(host)).toEqual(["spicy", "Quick lunch", "one pot"]);
    expect(onValueChange).toHaveBeenLastCalledWith(["spicy", "Quick lunch", "one pot"]);
    expect(input.value).toBe("");
    // Text with no comma pastes as text.
    expect(await paste(input, "Picnic")).toBe(true);
    expect(chips(host)).toEqual(["spicy", "Quick lunch", "one pot"]);
  });

  it("splits at a comma where the text is, and pastes over the selected text", async () => {
    const { input, host } = await render(<Combobox label="Tags" multiple allowCustomValue items={tags} />);
    await userEvent.click(input);
    await userEvent.type(input, "vegan dinner");
    input.setSelectionRange(6, 12);
    await paste(input, "lunch, picnic");
    expect(chips(host)).toEqual(["vegan lunch", "picnic"]);
    await userEvent.type(input, "date night");
    input.setSelectionRange(4, 4);
    await userEvent.keyboard(",");
    expect(chips(host)).toEqual(["vegan lunch", "picnic", "date"]);
    expect(input.value).toBe("night");
  });

  it("leaves commas alone without allowCustomValue", async () => {
    const onValueChange = vi.fn();
    const { input, host } = await render(<Combobox label="Herbs" multiple items={herbs} onValueChange={onValueChange} />);
    await userEvent.click(input);
    await userEvent.type(input, "Basil,");
    expect(input.value).toBe("Basil,");
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(0);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("removes a typed chip with its remove button", async () => {
    const onValueChange = vi.fn();
    const { button } = await render(<Combobox label="Tags" multiple allowCustomValue items={tags} defaultValue={["Date night", "Vegan"]} onValueChange={onValueChange} />);
    await userEvent.click(button("Remove Vegan")!);
    expect(onValueChange).toHaveBeenLastCalledWith(["Date night"]);
    await userEvent.click(button("Remove Date night")!);
    expect(onValueChange).toHaveBeenLastCalledWith([]);
  });

  /**
   * Shared setup for the form-reset tests below: a form with an uncontrolled multiple Tags field
   * (with a starting chip), an uncontrolled multiple Tools field (empty), a controlled multiple
   * Moods field, and a single-select Herb field never typed into. One test drove all four fields
   * in sequence (~4s of real typing unloaded); split so a contended shard never has to fit that
   * much real work inside one test's budget (issue #3719).
   */
  const renderResetForm = async () => {
    const onHerb = vi.fn();
    function Fields() {
      const [value, setValue] = useState<string[]>(["Date night"]);
      return (
        <form>
          <Combobox label="Tags" name="tags" multiple allowCustomValue items={tags} defaultValue={["Weeknight", "Vegan"]} />
          <Combobox label="Tools" name="tools" multiple allowCustomValue items={["Wok"]} />
          <Combobox label="Moods" multiple allowCustomValue items={tags} value={value} onValueChange={setValue} />
          <Combobox label="Herb" name="herb" items={herbs} defaultValue="Dill" onValueChange={onHerb} />
          <output>{value.join("|")}</output>
        </form>
      );
    }
    const { host, button } = await render(<Fields />);
    const field = (name: string) => page.getByRole("combobox", { name, exact: true }).element() as HTMLInputElement;
    const chipsOf = (name: string) => chips(field(name).closest<HTMLElement>("[data-ouro-input-group]")!);
    return { host, button, field, chipsOf, onHerb };
  };

  it("puts Tags' chips back when its form resets", async () => {
    const { host, button, field, chipsOf } = await renderResetForm();
    await userEvent.click(button("Remove Vegan")!);
    // Tags is already focused by the click above, so skipClick spares a loaded shard the round
    // trip type() would otherwise spend re-focusing it.
    await userEvent.click(field("Tags"));
    await userEvent.type(field("Tags"), "Picnic{Enter}{Escape}", { skipClick: true });
    expect(chipsOf("Tags")).toEqual(["Weeknight", "Picnic"]);
    await act(async () => host.querySelector("form")!.reset());
    await expect.poll(() => chipsOf("Tags")).toEqual(["Weeknight", "Vegan"]);
  });

  it("puts Tools' chips back when its form resets", async () => {
    const { host, field, chipsOf } = await renderResetForm();
    await userEvent.click(field("Tools"));
    await userEvent.type(field("Tools"), "Skillet{Enter}{Escape}", { skipClick: true });
    expect(chipsOf("Tools")).toEqual(["Skillet"]);
    await act(async () => host.querySelector("form")!.reset());
    await expect.poll(() => chipsOf("Tools")).toEqual([]);
  });

  it("leaves Moods, a controlled field, to the app when its form resets", async () => {
    const { host, field, chipsOf } = await renderResetForm();
    await userEvent.click(field("Moods"));
    await userEvent.type(field("Moods"), "Cozy{Enter}{Escape}", { skipClick: true });
    expect(chipsOf("Moods")).toEqual(["Date night", "Cozy"]);
    await act(async () => host.querySelector("form")!.reset());
    expect(host.querySelector("output")!.textContent).toBe("Date night|Cozy");
  });

  it("never mistakes Herb, a single-select field, for a multi-select one when its form resets", async () => {
    const { host, onHerb } = await renderResetForm();
    await act(async () => host.querySelector("form")!.reset());
    expect(onHerb.mock.calls.some(([next]) => Array.isArray(next))).toBe(false);
  });

  it("follows a controlled value of typed text", async () => {
    function Tags() {
      const [value, setValue] = useState<string[]>(["Date night"]);
      return (
        <>
          <Combobox label="Tags" multiple allowCustomValue items={tags} value={value} onValueChange={setValue} />
          <output>{value.join("|")}</output>
        </>
      );
    }
    const { input, host } = await render(<Tags />);
    expect(chips(host)).toEqual(["Date night"]);
    await userEvent.click(input);
    await userEvent.type(input, "Picnic{Enter}");
    expect(host.querySelector("output")!.textContent).toBe("Date night|Picnic");
    expect(chips(host)).toEqual(["Date night", "Picnic"]);
  });

  it("adds nothing to a read-only field", async () => {
    const { input, host } = await render(<Combobox label="Tags" multiple allowCustomValue readOnly items={tags} defaultValue={["Vegan"]} />);
    input.focus();
    await paste(input, "a, b");
    expect(chips(host)).toEqual(["Vegan"]);
  });
});

describe("Combobox chips clear the field's corner", () => {
  const tags = ["Weeknight dinner", "Quick lunch", "Vegan", "One pot", "Make ahead", "Freezer friendly", "Kid approved"];
  const continuousCapsule = { "--ouro-control-radius": "9999px", "--ouro-control-corner-shape": "superellipse(1.05)" } as CSSProperties;

  it("keeps adjacent chips at the theme's minimum gap", async () => {
    const { host } = await render(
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
    const { host } = await render(
      <div style={{ ...theme, width: 360 }}>
        <Combobox label="Tags" multiple items={tags} defaultValue={tags} />
        <Combobox label="Category" multiple items={tags} defaultValue={["Vegan"]} />
      </div>,
    );
    const fields = [...host.querySelectorAll<HTMLElement>("[data-ouro-input-group]")];
    const corner = (field: HTMLElement) => field;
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
        expect(chip.top - box.top).toBeGreaterThanOrEqual(8);
        expect(box.bottom - chip.bottom).toBeGreaterThanOrEqual(8);
      }
      const rows = [...new Set(chips.map((chip) => Math.round(chip.top)))].sort((a, b) => a - b);
      for (let row = 1; row < rows.length; row += 1) expect(rows[row]! - rows[row - 1]! - chips[0]!.height).toBeGreaterThanOrEqual(8);
    }
  });
});

describe("Combobox looks", () => {
  it("draws TextField's bordered box around the input", async () => {
    const { group } = await render(<Combobox label="Herb" items={herbs} />);
    const box = getComputedStyle(group);
    expect(box.borderTopStyle).toBe("solid");
    expect(parseFloat(box.borderTopWidth)).toBeGreaterThan(0);
    expect(parseFloat(box.paddingLeft)).toBeGreaterThan(0);
  });

  it("uses a 16px font and a 44px box on phones, stepping down with a mouse on wider screens", async () => {
    await page.viewport(390, 844);
    const { input, group } = await render(<Combobox label="Herb" items={herbs} />);
    expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
    expect(group.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await page.viewport(1280, 800);
    await expect.poll(() => group.getBoundingClientRect().height).toBeLessThan(44);
  });

  it.each(["0.375rem", "1rem"])("keeps an item inside the popup's corner with a %s theme radius", async (radius) => {
    const rootStyle = document.documentElement.style;
    const previousRadius = rootStyle.getPropertyValue("--radius");
    rootStyle.setProperty("--radius", radius);
    try {
      const { input } = await render(<Combobox label="Herb" items={herbs} />);
      await userEvent.click(input);
      await expect.poll(options).not.toHaveLength(0);
      const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
      const item = getComputedStyle(list.querySelector('[role="option"]')!);
      const frame = getComputedStyle(popup()!);
      const inset = parseFloat(getComputedStyle(list).paddingTop) + parseFloat(frame.borderTopWidth);
      const outer = parseFloat(frame.borderTopLeftRadius);
      const inner = parseFloat(item.borderTopLeftRadius);
      expect(inner).toBeCloseTo(Math.max(0, outer - inset), 1);
    } finally {
      if (previousRadius) rootStyle.setProperty("--radius", previousRadius);
      else rootStyle.removeProperty("--radius");
    }
  });

  const chipCases = (["0.2rem", "0.25rem", "0.3rem"] as const).flatMap((spacing) =>
    ([["with a mouse", 1280], ["on a phone", 390]] as const).flatMap(([where, width]) => (["ltr", "rtl"] as const).map((dir) => [where, spacing, dir, width] as const)),
  );
  it.each(chipCases)("rounds a chip's start to fit its avatar's corner, %s at a %s --spacing, %s", async (_, spacing, dir, width) => {
    await page.viewport(width, 800);
    const { host } = await render(<Combobox label="To" multiple items={people} defaultValue={["iris"]} />);
    host.style.setProperty("--spacing", spacing);
    host.dir = dir;
    const chip = host.querySelector<HTMLElement>("[data-ouro-combobox-chip]")!;
    const face = chip.querySelector<HTMLElement>("[data-ouro-avatar-surface]")!;
    const [box, at] = [chip.getBoundingClientRect(), face.getBoundingClientRect()];
    const before = dir === "ltr" ? at.left - box.left : box.right - at.right;
    // The avatar keeps its size, and the space around it is the same at its side as above and below it.
    expect(at.width).toBe(24);
    expect(before).toBeGreaterThanOrEqual(-0.05);
    expect(before).toBeCloseTo(at.top - box.top, 1);
    expect(before).toBeCloseTo(box.bottom - at.bottom, 1);
    // 44% is the avatar's corner.
    expect(parseFloat(getComputedStyle(chip).borderTopLeftRadius)).toBeCloseTo(at.width * 0.44 + before, 1);
    const remove = chip.querySelector("[data-ouro-combobox-chip-remove]")!;
    expect(getComputedStyle(remove).borderTopRightRadius).toBe(getComputedStyle(chip).borderTopRightRadius);
  });

  it.each(chipCases)("fits a group's picture in its chip as it does a person's, in one field, %s at a %s --spacing, %s", async (_, spacing, dir, width) => {
    await page.viewport(width, 800);
    const crew = <Avatar alt="" name="Crew" size="xs" members={[{ name: "Ana Lind" }, { name: "Bo Reyes" }]} />;
    const items = [people[0]!, { value: "crew", label: "Crew", media: crew }];
    const { host } = await render(<Combobox label="To" multiple items={items} defaultValue={["rowan", "crew"]} />);
    host.style.setProperty("--spacing", spacing);
    host.dir = dir;
    const [person, group] = [...host.querySelectorAll<HTMLElement>("[data-ouro-combobox-chip]")].map((chip) => {
      const [box, at] = [chip.getBoundingClientRect(), chip.querySelector("[data-ouro-avatar-surface]")!.getBoundingClientRect()];
      return { before: dir === "ltr" ? at.left - box.left : box.right - at.right, above: at.top - box.top, below: box.bottom - at.bottom, radius: parseFloat(getComputedStyle(chip).borderTopLeftRadius) };
    });
    for (const side of [group!.before, group!.above, group!.below]) {
      expect(side).toBeGreaterThanOrEqual(-0.05);
      expect(side).toBeCloseTo(person!.before, 1);
    }
    expect(group!.radius).toBe(person!.radius);
  });

  it.each(["square", "agent"] as const)("keeps a chip as tall as its %s avatar at a compact --spacing", async (shape) => {
    await page.viewport(1280, 800);
    const items = [{ value: "ouro", label: "Ouro", media: <Avatar alt="" name="Ouro" size="xs" shape={shape} /> }];
    const { host } = await render(<Combobox label="To" multiple items={items} defaultValue={["ouro"]} />);
    host.style.setProperty("--spacing", "0.2rem");
    const chip = host.querySelector<HTMLElement>("[data-ouro-combobox-chip]")!.getBoundingClientRect();
    const face = host.querySelector<HTMLElement>("[data-ouro-avatar-surface]")!.getBoundingClientRect();
    expect(face.top).toBeGreaterThanOrEqual(chip.top - 0.05);
    expect(face.bottom).toBeLessThanOrEqual(chip.bottom + 0.05);
  });

  it.each([["with a mouse", 1280], ["on a phone", 390]] as const)("keeps a chip without an avatar at least 24px tall at a compact --spacing, %s", async (_, width) => {
    await page.viewport(width, 800);
    const { host } = await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const chip = host.querySelector("[data-ouro-combobox-chip]")!;
    const usual = chip.getBoundingClientRect().height;
    host.style.setProperty("--spacing", "0.15rem");
    expect(chip.getBoundingClientRect().height).toBe(24);
    expect(usual).toBeGreaterThanOrEqual(24);
  });

  it.each(["0.125rem", "0.625rem", "1rem"])("draws one field's chips as one set, with and without an avatar, in a theme with a %s radius", async (radius) => {
    await page.viewport(1280, 800);
    const root = document.documentElement;
    root.style.setProperty("--radius", radius);
    try {
      const items = [people[0]!, { value: "team", label: "Everyone" }];
      const { host } = await render(
        <>
          <Combobox label="To" multiple items={items} defaultValue={["rowan", "team"]} />
          <Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />
        </>,
      );
      const chips = [...host.querySelectorAll<HTMLElement>("[data-ouro-combobox-chip]")];
      const drawn = chips.map((chip) => [chip.getBoundingClientRect().height, getComputedStyle(chip).borderTopLeftRadius]);
      expect(drawn).toHaveLength(3);
      expect(drawn[1]).toEqual(drawn[0]);
      // Without an avatar, a field's chips keep the theme's own small step.
      const probe = host.appendChild(document.createElement("div"));
      probe.style.borderRadius = "var(--radius-ouro-sm)";
      expect(drawn[2]![1]).toBe(getComputedStyle(probe).borderTopLeftRadius);
    } finally {
      root.style.removeProperty("--radius");
    }
  });

  /** How far, in pixels, the avatar's start and top corner reaches past the chip's rounded edge: 0 or less when it is inside. */
  const pastChipCorner = (chip: HTMLElement) => {
    const [box, at] = [chip, chip.querySelector("[data-ouro-avatar-surface]")!].map((el) => el.getBoundingClientRect()) as [DOMRect, DOMRect];
    // 24% is a square or agent avatar's corner. This reads both corners as circles, a little tighter than the squircles drawn.
    const [outer, inner] = [parseFloat(getComputedStyle(chip).borderTopLeftRadius), at.width * 0.24];
    const steps = Array.from({ length: 19 }, (_, step) => (step * Math.PI) / 36);
    return Math.max(
      ...steps.map((angle) => {
        const x = at.left - box.left + inner * (1 - Math.cos(angle));
        const y = at.top - box.top + inner * (1 - Math.sin(angle));
        return x < outer && y < outer ? Math.hypot(outer - x, outer - y) - outer : Math.max(-x, -y);
      }),
    );
  };

  it.each(["square", "agent"] as const)("keeps a %s avatar inside its chip's corners with a mouse", async (shape) => {
    await page.viewport(1280, 800);
    const items = [people[0]!, { value: "ouro", label: "Ouro", media: <Avatar alt="" name="Ouro" size="xs" shape={shape} /> }];
    const { host } = await render(
      <>
        <Combobox label="From" multiple items={items} defaultValue={["ouro"]} />
        <Combobox label="To" multiple items={items} defaultValue={["rowan", "ouro"]} />
      </>,
    );
    // Beside a round avatar, the whole field takes the rounder corner that one needs.
    const [alone, , beside] = [...host.querySelectorAll<HTMLElement>("[data-ouro-combobox-chip]")];
    expect(beside!.textContent).toContain("Ouro");
    expect(pastChipCorner(alone!)).toBeLessThanOrEqual(0.25);
    expect(pastChipCorner(beside!)).toBeLessThanOrEqual(0.25);
    // The measure finds an avatar that does stick out.
    alone!.querySelector<HTMLElement>("[data-ouro-avatar-surface]")!.style.translate = "-6px -2px";
    expect(pastChipCorner(alone!)).toBeGreaterThan(1);
  });

  it("outlines the box when the input has keyboard focus and marks it when invalid", async () => {
    const { host } = await render(
      <>
        <Combobox label="Valid" items={herbs} />
        <Combobox label="Invalid" items={herbs} error="Pick one." />
      </>,
    );
    const [valid, invalid] = [...host.querySelectorAll<HTMLElement>("[data-ouro-input-group]")];
    expect(getComputedStyle(invalid!).borderTopColor).not.toBe(getComputedStyle(valid!).borderTopColor);
    await pressTab();
    await expect.poll(() => getComputedStyle(valid!).outlineStyle).toBe("solid");
  });

  it("opens the popup at the input's width, above the page's layer", async () => {
    const { input, group } = await render(<Combobox label="Herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(popup).not.toBeNull();
    expect(Math.round(popup()!.getBoundingClientRect().width)).toBe(Math.round(group.getBoundingClientRect().width));
    expect(popup()!.closest('[data-ouro="combobox-portal"]')).not.toBeNull();
  });

  it("leaves a clear gap between the field and the popup at the wide-screen type step", async () => {
    const before = { width: innerWidth, height: innerHeight };
    onTestFinished(() => page.viewport(before.width, before.height));
    await page.viewport(2560, 1440);
    const { input, group } = await render(<Combobox label="Herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(popup).not.toBeNull();
    const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) / 2;
    await expect.poll(() => popup()!.getBoundingClientRect().top - group.getBoundingClientRect().bottom).toBeCloseTo(gap, 1);
  });

  it("reads the text size for the popup's gap once, and again when the text size changes", async () => {
    document.documentElement.style.fontSize = "17px";
    onTestFinished(() => {
      document.documentElement.style.removeProperty("font-size");
    });
    const { input, group } = await render(<Combobox label="Herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(popup).not.toBeNull();
    const gap = () => popup()!.getBoundingClientRect().top - group.getBoundingClientRect().bottom;
    // The browser puts the popup on a whole pixel, so half of 17px is drawn as 8 or 9.
    await expect.poll(gap).toBeGreaterThanOrEqual(8);
    expect(gap()).toBeLessThanOrEqual(9);
    const original = window.getComputedStyle;
    let reads = 0;
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      if (element === document.documentElement && new Error().stack!.includes("combobox.tsx")) reads++;
      return original(element, pseudo);
    });
    for (let step = 0; step < 3; step++) {
      window.dispatchEvent(new Event("resize"));
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
    expect(reads).toBe(0);
    document.documentElement.style.fontSize = "24px";
    await page.viewport(innerWidth, innerHeight - 20);
    onTestFinished(() => page.viewport(innerWidth, innerHeight + 20));
    await expect.poll(gap).toBeGreaterThanOrEqual(11);
    expect(reads).toBe(1);
  });

  it("reads the text size for the popup's gap again when the page's density changes", async () => {
    const style = document.createElement("style");
    style.textContent = 'html[data-density="roomy"] { font-size: 30px; }';
    document.head.append(style);
    onTestFinished(() => {
      style.remove();
      document.documentElement.removeAttribute("data-density");
    });
    const { input, group } = await render(<Combobox label="Herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(popup).not.toBeNull();
    const gap = () => popup()!.getBoundingClientRect().top - group.getBoundingClientRect().bottom;
    await expect.poll(gap).toBeLessThan(10);
    document.documentElement.setAttribute("data-density", "roomy");
    window.dispatchEvent(new Event("resize"));
    await expect.poll(gap).toBeGreaterThanOrEqual(14);
  });

  it("closes with only a fade when reduced motion is on", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    try {
      const { input } = await render(<Combobox label="Herb" items={herbs} />);
      await userEvent.click(input);
      await userEvent.keyboard("{ArrowDown}");
      await expect.poll(popup).not.toBeNull();
      await expect.poll(() => popup()!.hasAttribute("data-starting-style")).toBe(false);
      expect(getComputedStyle(popup()!).transitionProperty).toBe("opacity");
    } finally {
      await commands.emulateMedia({ reducedMotion: "no-preference" });
    }
  });
});

describe("Combobox motion", () => {
  const timing = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    return { duration: style.transitionDuration.split(", ")[0], easing: style.transitionTimingFunction.split(/,\s(?![^(]*\))/)[0] };
  };

  it("scales about the point Base UI computes next to its input, and leaves on the ease-out token", async () => {
    const { input } = await render(<Combobox label="Herb" items={herbs} />);
    await userEvent.click(input);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(popup).not.toBeNull();
    const element = popup()!;
    // The opening frame draws with no transition (data-starting-style); the leave is read once that frame is over (#1839).
    await expect.poll(() => element.hasAttribute("data-starting-style")).toBe(false);
    element.style.setProperty("--transform-origin", "7px 3px");
    expect(getComputedStyle(element).transformOrigin).toBe("7px 3px");
    element.setAttribute("data-ending-style", "");
    expect(timing(element)).toEqual({ duration: "0.15s", easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    element.removeAttribute("data-ending-style");
  });

  it("leaves a loose label lookup for the field on the input, not on its clear or remove buttons", async () => {
    const { host } = await render(
      <>
        <Combobox label="Herb" items={herbs} defaultValue="Basil" clearLabel="Clear herb" />
        <Combobox label="Basil" multiple items={herbs} defaultValue={["Basil"]} />
      </>,
    );
    const [single, multiple] = [...host.querySelectorAll<HTMLInputElement>('input[role="combobox"]')];
    expect(page.getByLabelText("Herb", { exact: false }).elements()).toEqual([single]);
    expect(page.getByLabelText("Basil", { exact: false }).elements()).toEqual([multiple]);
    for (const name of ["Clear herb", "Remove Basil"]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect.element(button).toBeInTheDocument();
      expect(button.element().hasAttribute("aria-label")).toBe(false);
    }
  });

  it("shrinks a chip's remove button on pointer-down", async () => {
    await render(<Combobox label="Herbs" multiple items={herbs} defaultValue={["Basil"]} />);
    const selector = "[data-ouro-combobox-chip-remove]";
    const remove = document.querySelector<HTMLElement>(selector)!;
    await settledBox(remove);
    await commands.pointerPress({ selector, action: "down" });
    try {
      await expect.poll(() => getComputedStyle(remove).scale).toBe("0.97");
    } finally {
      await commands.pointerPress({ selector, action: "up" });
    }
  });
});

describe("Combobox development messages", () => {
  it.each([
    ["errorMessage", { errorMessage: "Required." }, "errorMessage is not a prop", '<Combobox error="Required.">'],
    ["helperText", { helperText: "Hint" }, "helperText is not a prop", '<Combobox description="Hint">'],
    ["isInvalid", { isInvalid: true }, "isInvalid is not a prop", '<Combobox error="What is wrong">'],
    ["invalid", { invalid: true }, "invalid is not a prop", '<Combobox error="What is wrong">'],
    ["isRequired", { isRequired: true }, "isRequired is not a prop", "<Combobox required>"],
    ["isDisabled", { isDisabled: true }, "isDisabled is not a prop", "<Combobox disabled>"],
    ["options", { options: ["a"] }, "options is not a prop", "<Combobox items={[…]}>"],
    ["isLoading", { isLoading: true }, "isLoading is not a prop", "<Combobox loading>"],
    ["isMulti", { isMulti: true }, "isMulti is not a prop", "<Combobox multiple>"],
    ["freeSolo", { freeSolo: true }, "freeSolo is not a prop", "<Combobox allowCustomValue>"],
    ["creatable", { creatable: true }, "creatable is not a prop", "<Combobox allowCustomValue>"],
    ["onSearch", { onSearch: () => {} }, "onSearch is not a prop", "<Combobox onInputChange={(text) => …}>"],
    ["onInputValueChange", { onInputValueChange: () => {} }, "onInputValueChange is not a prop", "<Combobox onInputChange={(text) => …}>"],
    ["onChange", { onChange: () => {} }, "onChange is not a prop", "<Combobox onValueChange={(value) => …}>"],
    ["noOptionsMessage", { noOptionsMessage: "None" }, "noOptionsMessage is not a prop", '<Combobox emptyLabel="None">'],
    ["isClearable", { isClearable: true }, "isClearable is not a prop; clear actions appear when there is something to clear", "<Combobox>"],
    ["inputValue", { inputValue: "Ba" }, "inputValue needs onInputChange, or the text can never change", "<Combobox inputValue={text} onInputChange={setText}>"],
  ])("warns for %s with the fix", async (name, extra, problem, fix) => {
    const props = { label: "Herb", items: herbs, ...extra } as unknown as ComboboxProps;
    const { host } = await render(<Combobox {...props} />);
    expect(warn).toHaveBeenCalledWith(`[ouro-ui] Combobox: ${problem}. Fix: ${fix}.`);
    for (const element of host.querySelectorAll("*")) expect(element.hasAttribute(name.toLowerCase())).toBe(false);
  });

  it("says nothing when multiple and allowCustomValue are both set, which makes a token input", async () => {
    await render(<Combobox label="Tags" items={herbs} multiple allowCustomValue />);
    expect(warn).not.toHaveBeenCalled();
  });

  it("names Combobox in Field's messages", async () => {
    const { rerender } = await render(<Combobox label="" items={herbs} className="bg-red-500" />);
    await rerender(<Combobox label="" items={herbs} className="bg-red-500" />);
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] Combobox: "bg-red-500" sets appearance, and className is for layout only. Fix: <Combobox error="What is wrong">.',
      '[ouro-ui] Combobox: label is empty, so the control has no name. Fix: <Combobox label="Email" hideLabel> to hide a label you still need.',
    ]);
  });
});

describe("Combobox server rendering", () => {
  const node = (
    <div>
      <Combobox label="Herb" name="herb" items={herbs} description="For the sauce." error="Pick a herb." required defaultValue="Dill" />
      <Combobox label="Herbs" name="herbs" multiple items={herbs} defaultValue={["Basil"]} description="As many as you like." />
      <Combobox label="Cuisine" allowCustomValue items={["Thai"]} defaultValue="Thai" />
    </div>
  );

  it("renders the label, description and error ids on the server", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = new DOMParser().parseFromString(renderToString(node), "text/html");
    const [herb, multi, cuisine] = [...doc.querySelectorAll('input[role="combobox"]')];
    expect(doc.querySelector(`label[for="${herb!.id}"]`)!.textContent).toContain("Herb");
    expect(describedBy(herb!).map((id) => doc.getElementById(id)!.textContent)).toEqual(["For the sauce.", "Pick a herb."]);
    expect(herb!.getAttribute("aria-invalid")).toBe("true");
    expect(herb!.getAttribute("value")).toBe("Dill");
    expect(describedBy(multi!).map((id) => doc.getElementById(id)!.textContent)).toEqual(["As many as you like."]);
    expect(doc.querySelector("[data-ouro-combobox-chip]")!.firstChild!.textContent).toBe("Basil");
    expect(doc.querySelector(`label[for="${cuisine!.id}"]`)!.textContent).toBe("Cuisine");
    expect(error).not.toHaveBeenCalled();
  });

  it("hydrates with the same ids and no hydration warning", async () => {
    const host = document.createElement("div");
    host.innerHTML = renderToString(node);
    document.body.append(host);
    mounted.push(host);
    // Base UI's hidden form inputs (out of the tab order, not announced) gain the field's
    // description ids on the client; what people perceive is the combobox input.
    const snapshot = () =>
      [...host.querySelectorAll('label, input[role="combobox"], :not(input)[id]')].map((el) => [el.tagName, el.id, el.getAttribute("for"), el.getAttribute("aria-describedby")]);
    const before = snapshot();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(snapshot()).toEqual(before);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Combobox server error", () => {
  it("marks the custom-value input invalid too", async () => {
    const view = await render(<Combobox label="Herb" items={herbs} allowCustomValue error="Pick a herb." />);
    expect(view.input.getAttribute("aria-invalid")).toBe("true");
  });

  it.each([
    [["Too much.", ""], "true"],
    [["", ""], null],
  ] as const)("reads an error list %j as invalid: %s", async (error, expected) => {
    const view = await render(<Combobox label="Herb" items={herbs} error={[...error]} />);
    for (const control of [view.input]) expect(control.getAttribute("aria-invalid")).toBe(expected);
  });

  // The error is Ouro's own field state: the control gets aria-invalid from it, and Base UI
  // never counts it as a failed check, so the form can be sent again to the server.
  it("marks the control invalid and keeps the form submittable", async () => {
    let sent: FormData | null = null;
    const view = await render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sent = new FormData(event.currentTarget);
        }}
      >
        <Combobox label="Herb" name="herb" items={herbs} error="Pick a herb." defaultValue="Dill" />
      </form>,
    );
    const controls = [view.input];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control.getAttribute("aria-invalid")).toBe("true");
    await act(async () => view.host.querySelector("form")!.requestSubmit());
    expect(sent).not.toBeNull();
    expect(sent!.get("herb")).toEqual("Dill");
  });
});

describe("Combobox in a Form", () => {
  it("shows the Form's error for its name and drops it once the user changes the value", async () => {
    const view = await render(
      <Form errors={{ herb: "Not that one." }}>
        <Combobox label="Herb" name="herb" items={herbs} defaultValue="Dill" />
      </Form>,
    );
    for (const control of [view.input]) expect(control.getAttribute("aria-invalid")).toBe("true");
    await userEvent.click(view.input);
    await userEvent.click(page.getByRole("option", { name: "Basil" }));
    for (const control of [view.input]) await expect.poll(() => control.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("Combobox and the page's scroll", () => {
  // A long page with smooth scrolling and a scroll padding under its sticky header (a docs site's,
  // say), scrolled to 2000px, with the trigger in that header. Opening focuses and scrolls to what
  // the popup holds, which the browser did for the page too, as far as its end.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  beforeEach(async () => {
    await page.viewport(1280, 800);
    await expect.poll(() => innerWidth).toBe(1280);
  });
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const reduced of [false, true]) {
    for (const input of ["pointer", "keyboard"] as const) {
      it(`leaves the page where it is as it opens and closes, by ${input}${reduced ? ", with reduced motion" : ""}`, async () => {
        if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
        await render(
          <div style={{ height: 5000 }}>
            <header style={{ position: "sticky", top: 0, height: 100 }}>
              <Combobox label="Herb" items={herbs} />
            </header>
          </div>,
        );
        window.scrollTo({ top: 2000, behavior: "instant" });
        Object.assign(document.documentElement.style, { scrollBehavior: "smooth", scrollPaddingTop: "120px" });
        const painted: number[] = [];
        let reading = true;
        const read = () => {
          painted.push(window.scrollY);
          if (reading) requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
        const opener = document.querySelector<HTMLElement>('[data-ouro-control="combobox"][data-ouro-part="input"]')!;
        if (input === "pointer") {
          await commands.pointerPress({ selector: '[data-ouro-control="combobox"][data-ouro-part="input"]', action: "down" });
          await commands.pointerPress({ action: "up" });
        } else {
          opener.focus({ preventScroll: true });
          await userEvent.keyboard("{ArrowDown}");
        }
        await expect.poll(() => {
          const open = popup();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => {
          const open = popup();
          return !open || (open.hasAttribute("data-closed") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        reading = false;
        expect(painted.length).toBeGreaterThan(2);
        expect(new Set(painted)).toEqual(new Set([2000]));
      });
    }
  }

  it("stays open and stops the page where it is, pressed as a smooth scroll begins", async () => {
    // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
    // stops it where it is, holding the page from then on, not only once the popup opens, and the
    // popup opens and stays open.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Combobox label="Herb" items={herbs} />
        </header>
      </div>,
    );
    const { behaviorAtPress } = await pressDuringScroll('[data-ouro-control="combobox"][data-ouro-part="input"]', { from: 2000, to: 4000, scroll: "begins" });
    await expect.poll(() => {
      const open = popup();
      return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
    }).toBe(true);
    await frame();
    await frame();
    expect(popup()!.hasAttribute("data-open")).toBe(true);
    expect(behaviorAtPress).toBe("auto");
    expect(window.scrollY).toBe(2000);
  });

  it("stays open and stops the page where it is, pressed as a smooth scroll begins, with a value of its own", async () => {
    // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
    // stops it where it is, holding the page from then on, not only once the popup opens, and the
    // popup opens and stays open.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Combobox label="Herb" items={herbs} allowCustomValue />
        </header>
      </div>,
    );
    const { behaviorAtPress } = await pressDuringScroll('[data-ouro-control="combobox"][data-ouro-part="input"]', { from: 2000, to: 4000, scroll: "begins" });
    await expect.poll(() => {
      const open = popup();
      return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
    }).toBe(true);
    await frame();
    await frame();
    expect(popup()!.hasAttribute("data-open")).toBe(true);
    expect(behaviorAtPress).toBe("auto");
    expect(window.scrollY).toBe(2000);
  });

  for (const custom of [false, true]) {
    it(`leaves the page to the app at Enter in its closed input, which submits the form${custom ? ", with a value of its own" : ""}`, async () => {
      // Enter in a closed combobox opens nothing; the form's submit may scroll the page (to its
      // results, or to a field to fix), and that scroll is the app's.
      await render(
        <div style={{ height: 5000 }}>
          <header style={{ position: "sticky", top: 0, height: 100 }}>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                window.scrollTo({ top: 1500, behavior: "instant" });
              }}
            >
              {custom ? <Combobox label="Herb" items={herbs} allowCustomValue /> : <Combobox label="Herb" items={herbs} />}
              <button type="submit" data-test-harness="">
                Find
              </button>
            </form>
          </header>
        </div>,
      );
      window.scrollTo({ top: 2000, behavior: "instant" });
      const html = document.documentElement;
      html.style.scrollBehavior = "smooth";
      let atPress = "";
      window.addEventListener("keydown", () => (atPress = html.style.scrollBehavior), { once: true });
      document.querySelector<HTMLElement>('[data-ouro-control="combobox"][data-ouro-part="input"]')!.focus({ preventScroll: true });
      await userEvent.keyboard("{Enter}");
      await frame();
      await frame();
      expect(atPress).toBe("smooth");
      expect(html.style.scrollBehavior).toBe("smooth");
      expect(window.scrollY).toBe(1500);
      expect(popup()).toBeNull();
    });
  }
});

const people: ComboboxItem[] = [
  {
    value: "rowan",
    label: "Rowan Vale",
    description: "Principal Engineer, Platform Services and Developer Experience, North Harbor office",
    media: <Avatar name="Rowan Vale" alt="" size="xs" />,
    meta: <Badge>1:1</Badge>,
  },
  { value: "iris", label: "Iris Okafor", description: "Designer", media: <Avatar name="Iris Okafor" alt="" size="xs" presence="available" presenceLabel="Available" /> },
  { value: "theo", label: "Theo Brandt" },
];

describe("Combobox rich items", () => {
  it("keeps the input and its clear button on one row as people chips wrap", async () => {
    const { input, host } = await render(<Combobox label="To" multiple
      items={[{ value: "iris", label: "Iris Okafor", media: <Avatar name="Iris Okafor" alt="" size="xs" /> }, { value: "rowan", label: "Rowan Vale", media: <Avatar name="Rowan Vale" alt="" size="xs" /> }]}
      defaultValue={["iris", "rowan"]} placeholder="Add someone" />);
    await userEvent.click(input);
    await userEvent.type(input, "i");
    const clear = host.querySelector<HTMLElement>("[data-ouro-combobox-clear]")!;
    const middle = (element: HTMLElement) => { const rect = element.getBoundingClientRect(); return rect.y + rect.height / 2; };
    const before = { width: innerWidth, height: innerHeight };
    try {
      for (const width of [320, 390, 1280]) {
        await page.viewport(width, 844);
        expect(Math.abs(middle(input) - middle(clear))).toBeLessThan(1);
      }
    } finally {
      await page.viewport(before.width, before.height);
    }
  });

  it("shows media, a description and a mark on a row, and media on its chip", async () => {
    const { input, host } = await render(<Combobox label="To" multiple items={people} defaultValue={["iris"]} />);
    await userEvent.click(input);
    await expect.poll(options).toHaveLength(3);
    const [rowan, iris, theo] = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    // Read in order: the name, the second line, then the mark.
    // The avatar's initials ("RV") are drawn, not text, and hidden from screen readers with alt="".
    expect(rowan!.textContent).toBe("Rowan Vale" + "Principal Engineer, Platform Services and Developer Experience, North Harbor office" + "1:1");
    const media = rowan!.querySelector<HTMLElement>("[data-ouro-combobox-media]")!;
    const description = rowan!.querySelector<HTMLElement>("[data-ouro-combobox-description]")!;
    const meta = rowan!.querySelector<HTMLElement>("[data-ouro-combobox-meta]")!;
    expect(media.querySelector('[data-ouro="avatar"]')).not.toBeNull();
    expect(meta.textContent).toBe("1:1");
    // The picture comes first, the mark at the row's end; the second line is cut, whole in its title.
    expect(media.getBoundingClientRect().right).toBeLessThanOrEqual(description.getBoundingClientRect().left);
    expect(meta.getBoundingClientRect().left).toBeGreaterThanOrEqual(description.getBoundingClientRect().right);
    expect(meta.getBoundingClientRect().right).toBeGreaterThan(rowan!.getBoundingClientRect().right - 16);
    expect(description.getBoundingClientRect().top).toBeGreaterThan(rowan!.querySelector(".truncate")!.getBoundingClientRect().top);
    expect(description.scrollWidth).toBeGreaterThan(description.clientWidth);
    expect(getComputedStyle(description).textOverflow).toBe("ellipsis");
    expect(description.title).toBe("Principal Engineer, Platform Services and Developer Experience, North Harbor office");
    expect(rowan!.getBoundingClientRect().right).toBeLessThanOrEqual(popup()!.getBoundingClientRect().right);
    // The picked row keeps its 16px check; the avatar's presence glyph draws its mark even at this size.
    expect(iris!.querySelector("[data-ouro-combobox-media]")).not.toBeNull();
    const check = iris!.firstElementChild!.querySelector("svg")!;
    expect(check.getBoundingClientRect().width).toBe(16);
    const dot = iris!.querySelector<HTMLElement>("[data-ouro-avatar-presence]")!;
    expect(dot.querySelector("svg")!.getBoundingClientRect().width).toBe(dot.getBoundingClientRect().width);
    expect(dot.querySelector("svg path")).not.toBeNull();
    // A plain item keeps its plain row.
    expect(theo!.querySelector("[data-ouro-combobox-media], [data-ouro-combobox-description], [data-ouro-combobox-meta]")).toBeNull();
    expect(theo!.textContent).toBe("Theo Brandt");
    // The chip shows the picture before the name, inside the chip.
    const chip = host.querySelector<HTMLElement>("[data-ouro-combobox-chip]")!;
    const chipMedia = chip.querySelector<HTMLElement>("[data-ouro-combobox-chip-media]")!;
    expect(chipMedia.querySelector('[data-ouro="avatar"]')).not.toBeNull();
    expect(chip.querySelector(":scope > span")!.textContent).toBe("Iris Okafor");
    expect(chipMedia.getBoundingClientRect().left).toBeGreaterThanOrEqual(chip.getBoundingClientRect().left);
    expect(chipMedia.getBoundingClientRect().height).toBeLessThanOrEqual(chip.getBoundingClientRect().height);
  });

  it("lays out a row for whichever of media, description and meta it has, and keeps a plain row's long label whole", async () => {
    const long = "Theo Brandt from the support team, who answers on weekends and holidays";
    const { input } = await render(
      <Combobox
        label="To"
        items={[
          { value: "media", label: "Only a picture", media: <Avatar name="Only Picture" alt="" size="xs" /> },
          { value: "description", label: "Only a line", description: "Designer" },
          { value: "meta", label: "Only a mark", meta: <Badge>1:1</Badge> },
          { value: "plain", label: long },
        ]}
      />,
    );
    await userEvent.click(input);
    await expect.poll(options).toHaveLength(4);
    const rows = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    const parts = (row: HTMLElement) =>
      ["media", "description", "meta"].filter((part) => row.querySelector(`[data-ouro-combobox-${part}]`)).join(",");
    expect(rows.map(parts)).toEqual(["media", "description", "meta", ""]);
    // A rich row's label stays on one line; a plain row's label wraps, whole.
    for (const row of rows.slice(0, 3)) expect(row.getBoundingClientRect().height).toBeLessThan(60);
    const plain = rows[3]!.lastElementChild as HTMLElement;
    expect(plain.textContent).toBe(long);
    expect(plain.scrollWidth).toBeLessThanOrEqual(plain.clientWidth);
    expect(plain.getBoundingClientRect().height).toBeGreaterThan(2 * parseFloat(getComputedStyle(plain).lineHeight) - 1);
  });

  it("shows rich suggestions with allowCustomValue too", async () => {
    const { input } = await render(<Combobox label="To" allowCustomValue items={people} />);
    await userEvent.click(input);
    await expect.poll(options).toHaveLength(3);
    expect(document.querySelector('[role="option"] [data-ouro-combobox-description]')!.textContent).toBe(
      "Principal Engineer, Platform Services and Developer Experience, North Harbor office",
    );
  });
});

describe("Combobox keys", () => {
  it("waits for the typed query's answer on Enter, then picks one enabled unpicked result", async () => {
    const changed = vi.fn();
    const searched = vi.fn();
    const props = { label: "To", multiple: true, autoHighlight: true, onValueChange: changed, onInputChange: searched } as const;
    const { input, host, rerender } = await render(<Combobox {...props} defaultValue={["Basil"]} items={herbs} resultsFor="" />);
    await act(async () => input.focus());
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}{Enter}");
    expect(changed).not.toHaveBeenCalled();
    expect(input.value).toBe("thy");
    expect(popup()?.getAttribute("aria-busy")).toBe("true");
    await userEvent.keyboard("{Home}");
    expect(input.getAttribute("aria-busy")).toBe("true");
    await rerender(<Combobox {...props} defaultValue={["Basil"]} items={["Mint"]} resultsFor="th" loading />);
    expect(changed).not.toHaveBeenCalled();
    await rerender(<Combobox {...props} defaultValue={["Basil"]} items={["Thyme"]} resultsFor="thy" loading />);
    expect(changed).not.toHaveBeenCalled();
    await rerender(<Combobox {...props} defaultValue={["Basil"]} items={["Basil", { value: "Mint", label: "Mint", disabled: true }, "Thyme"]} resultsFor=" THY " />);
    await expect.poll(() => changed.mock.calls).toEqual([[["Basil", "Thyme"]]]);
    expect(input.value).toBe("");
    expect(searched).toHaveBeenLastCalledWith("");
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(2);
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
  });

  it("uses a current answer immediately without offering picked people again", async () => {
    const changed = vi.fn();
    const { input, host } = await render(
      <Combobox label="To" multiple autoHighlight defaultValue={["Basil"]} items={["Basil", "Thyme"]}
        onInputChange={() => {}} resultsFor="thy" onValueChange={changed} />,
    );
    await act(async () => input.focus());
    await userEvent.type(input, "thy");
    await expect.poll(options).toEqual(["Thyme"]);
    await userEvent.keyboard("{Enter}");
    expect(changed).toHaveBeenLastCalledWith(["Basil", "Thyme"]);
    expect(input.value).toBe("");
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(2);
  });

  it("uses the highlighted current answer instead of queuing its first result", async () => {
    const changed = vi.fn();
    const { input } = await render(
      <Combobox label="Herb" autoHighlight items={["Thyme", "Tarragon"]}
        resultsFor="t" onInputChange={() => {}} onValueChange={changed} />,
    );
    await userEvent.click(input);
    await userEvent.type(input, "t");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')?.textContent).toBe("Thyme");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')?.textContent).toBe("Tarragon");
    await userEvent.keyboard("{Enter}");
    expect(changed).toHaveBeenLastCalledWith("Tarragon");
  });

  it("waits when Enter reaches a current answer that is still loading", async () => {
    const changed = vi.fn();
    const props = { label: "Herb", autoHighlight: true, inputValue: "thy", resultsFor: "thy", onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={["Thyme"]} loading />);
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    expect(input.value).toBe("thy");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(changed).not.toHaveBeenCalled();
    await rerender(<Combobox {...props} items={["Thyme"]} />);
    await expect.poll(() => changed.mock.calls).toEqual([["Thyme"]]);
  });

  it("leaves whitespace-only Enter to the form without a pending pick", async () => {
    const changed = vi.fn();
    const { input } = await render(
      <Combobox label="Herb" autoHighlight inputValue="   " items={[]} resultsFor={null} onValueChange={changed} />,
    );
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    expect(input.getAttribute("aria-busy")).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    { autoHighlight: false, resultsFor: null },
    { autoHighlight: true },
  ])("does not defer Enter without query-aware automatic highlighting (%j)", async (mode) => {
    const props = { label: "Herb", inputValue: "thy", items: [], onInputChange: vi.fn(), ...mode };
    const { input, rerender } = await render(<Combobox {...props} loading />);
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    await rerender(<Combobox {...props} />);
    expect(input.getAttribute("aria-busy")).toBeNull();
  });

  it.each([{ readOnly: true }, { disabled: true }])("does not consume Enter from an unavailable query field (%j)", async (state) => {
    const { input } = await render(
      <Combobox label="Herb" autoHighlight inputValue="thy" items={[]} resultsFor={null} {...state} />,
    );
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-busy")).toBeNull();
  });

  it("hides stale and incomplete answers even without automatic highlighting", async () => {
    const props = { label: "To", multiple: true, onInputChange: vi.fn() } as const;
    const { input, rerender } = await render(<Combobox {...props} items={["Basil"]} resultsFor="" />);
    await act(async () => input.focus());
    await userEvent.type(input, "thy");
    await expect.poll(options).toEqual([]);
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" loading />);
    await expect.poll(options).toEqual([]);
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
    await expect.poll(options).toEqual(["Thyme"]);
  });

  it("keeps externally selected people out of a waiting pick, including an initially empty selection", async () => {
    const changed = vi.fn();
    const props = { label: "To", multiple: true, autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed } as const;
    const { input, host, rerender } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]]]);
    expect(host.querySelectorAll("[data-ouro-combobox-chip]")).toHaveLength(1);
    await rerender(<Combobox {...props} value={["Basil"]} items={["Basil"]} resultsFor={null} />);
    await userEvent.type(input, "mint");
    await userEvent.keyboard("{Enter}");
    await rerender(<Combobox {...props} value={["Basil", "Mint"]} items={["Basil", "Mint", "Thyme"]} resultsFor="mint" />);
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]], [["Basil", "Mint", "Thyme"]]]);
  });

  it("cancels a waiting pick when the field stops identifying its query", async () => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, value: "Basil", onInputChange: vi.fn(), onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={["Basil"]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.fill(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<Combobox {...props} items={["Thyme"]} />);
    await expect.poll(() => input.getAttribute("aria-busy")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it("cancels a waiting pick when focus moves to a chip or an edit keeps the normalized query", async () => {
    const changed = vi.fn();
    const props = { label: "To", multiple: true as const, autoHighlight: true, defaultValue: ["Basil"], onInputChange: vi.fn(), onValueChange: changed };
    const { input, host, rerender } = await render(<Combobox {...props} items={["Basil"]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    await expect.poll(() => input.getAttribute("aria-busy")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(input.getAttribute("aria-busy")).toBe("true");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-ouro-combobox-chip-remove]")!.focus());
    await expect.poll(() => input.getAttribute("aria-busy")).toBeNull();
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not commit an answer when the picker is removed before the queued pick", async () => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed };
    const { input } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    const root = roots.at(-1)!;
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await act(async () => {
      flushSync(() => root.render(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />));
      flushSync(() => root.render(null));
    });
    expect(changed).not.toHaveBeenCalled();
  });

  it("finishes a waiting single pick with its label and closes the list", async () => {
    const changed = vi.fn();
    const props = { label: "Herb", autoHighlight: true, onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<Combobox {...props} items={[{ value: "thyme", label: "Thyme" }]} resultsFor="thy" />);
    await expect.poll(() => changed.mock.calls).toEqual([["thyme"]]);
    expect(input.value).toBe("Thyme");
    expect(document.activeElement).toBe(input);
    await expect.poll(popup).toBeNull();
  });

  it("keeps a query-aware single field's initial selected label", async () => {
    const { input } = await render(
      <Combobox label="Herb" autoHighlight items={[{ value: "thyme", label: "Thyme" }]} defaultValue="thyme" resultsFor="" />,
    );
    expect(input.value).toBe("Thyme");
  });

  it("cancels a waiting pick when controlled search text changes outside the input", async () => {
    const changed = vi.fn();
    const props = { label: "Herb", autoHighlight: true, onValueChange: changed, onInputChange: vi.fn() };
    const { input, rerender } = await render(<Combobox {...props} inputValue="thy" items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    expect(input.getAttribute("aria-busy")).toBe("true");
    await rerender(<Combobox {...props} inputValue="mint" items={["Mint"]} resultsFor="mint" />);
    await expect.poll(() => input.getAttribute("aria-busy")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(input.value).toBe("mint");
  });

  it("does not queue composing or modified Enter", async () => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    for (const extra of [{ isComposing: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
      await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...extra })); });
      expect(input.getAttribute("aria-busy")).toBeNull();
    }
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each(["ArrowDown", "ArrowUp"])("gives %s precedence over a waiting pick", async (key) => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    expect(input.getAttribute("aria-busy")).toBe("true");
    await userEvent.keyboard(`{${key}}`);
    await rerender(<Combobox {...props} items={["Thyme", "Mint"]} resultsFor="thy" />);
    expect(changed).not.toHaveBeenCalled();
    await expect.poll(options).toEqual(["Thyme", "Mint"]);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelector('[role="option"][data-highlighted]')).not.toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("cancels a waiting Enter on edit, Escape, blur or a closed list", async () => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={["Basil"]} resultsFor={null} />);
    for (const cancel of ["edit", "escape", "blur", "close"]) {
      await rerender(<Combobox {...props} items={["Basil"]} resultsFor={null} />);
      await userEvent.click(input);
      await userEvent.fill(input, "thy");
      await userEvent.keyboard("{Enter}");
      if (cancel === "edit") await userEvent.keyboard("m");
      if (cancel === "escape") await userEvent.keyboard("{Escape}");
      if (cancel === "blur") await act(async () => input.blur());
      if (cancel === "close") await userEvent.click(document.body);
      await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
      await act(async () => {});
      expect(changed).not.toHaveBeenCalled();
    }
  });

  it("ends a waiting Enter with no result and never commits while read-only or disabled", async () => {
    const changed = vi.fn();
    const props = { label: "To", autoHighlight: true, onInputChange: vi.fn(), onValueChange: changed };
    const { input, rerender } = await render(<Combobox {...props} items={[]} resultsFor={null} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<Combobox {...props} items={[]} resultsFor="thy" />);
    await expect.poll(() => popup()?.getAttribute("aria-busy")).toBeNull();
    expect(input.value).toBe("thy");
    await rerender(<Combobox {...props} items={["Thyme"]} resultsFor="thy" />);
    expect(changed).not.toHaveBeenCalled();
    for (const state of [{ readOnly: true }, { disabled: true }]) {
      await rerender(<Combobox {...props} items={[]} resultsFor={null} />);
      await userEvent.click(input);
      await userEvent.keyboard("{Enter}");
      await rerender(<Combobox {...props} {...state} items={["Thyme"]} resultsFor="thy" />);
      expect(changed).not.toHaveBeenCalled();
    }
  });

  it("lets an app prevent a queued pick and finish after a controlled search picks", async () => {
    const changed = vi.fn();
    const done = vi.fn();
    function People({ answer, prevent = false }: { answer: boolean; prevent?: boolean }) {
      const [text, setText] = useState("");
      const [value, setValue] = useState<string[]>([]);
      return <Combobox label="To" multiple autoHighlight items={answer ? ["Thyme"] : ["Basil"]} resultsFor={answer ? "thy" : null}
        inputValue={text} onInputChange={setText} value={value}
        onValueChange={(next) => { changed(next); setValue(next); setText(""); }}
        onInputKeyDown={(event) => {
          if (event.key === "Enter" && (prevent || (!text && value.length))) {
            event.preventDefault();
            if (!prevent) done();
          }
        }} />;
    }
    const { input, rerender } = await render(<People answer={false} prevent />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<People answer />);
    expect(changed).not.toHaveBeenCalled();
    await rerender(<People answer={false} />);
    expect(input.value).toBe("thy");
    await userEvent.keyboard("{Enter}");
    expect(popup()?.getAttribute("aria-busy")).toBe("true");
    await rerender(<People answer />);
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]]]);
    expect(input.value).toBe("");
    await userEvent.keyboard("{Enter}");
    expect(done).toHaveBeenCalledOnce();
  });

  function SearchForm({ answer, controlled = false, changed }: { answer: boolean; controlled?: boolean; changed: (next: string[]) => void }) {
    const [value, setValue] = useState<string[]>([]);
    return (
      <form>
        <Combobox label="To" multiple autoHighlight items={answer ? ["Thyme"] : ["Basil"]} resultsFor={answer ? "thy" : null}
          {...(controlled ? { value, onValueChange: (next: string[]) => { setValue(next); changed(next); } } : { onValueChange: changed })} />
      </form>
    );
  }

  it("resets a selection that a queued search pick made", async () => {
    const changed = vi.fn();
    const { input, host, rerender } = await render(<SearchForm answer={false} changed={changed} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await userEvent.keyboard("{Enter}");
    await rerender(<SearchForm answer changed={changed} />);
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]]]);
    await act(async () => host.querySelector("form")!.reset());
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]], [[]]]);
  });

  it("leaves a controlled field's selection alone when its form resets", async () => {
    const changed = vi.fn();
    const { input, host } = await render(<SearchForm answer controlled changed={changed} />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await expect.poll(options).toEqual(["Thyme"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.poll(() => changed.mock.calls).toEqual([[["Thyme"]]]);
    changed.mockClear();
    await act(async () => host.querySelector("form")!.reset());
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    expect(changed).not.toHaveBeenCalled();
  });

  it("picks the first match on Enter with autoHighlight, and nothing without it", async () => {
    const first = vi.fn();
    const plain = vi.fn();
    await render(
      <>
        <Combobox label="First herb" items={herbs} autoHighlight onValueChange={first} />
        <Combobox label="Plain herb" items={herbs} onValueChange={plain} />
      </>,
    );
    const field = (name: string) => page.getByRole("combobox", { name, exact: true }).element() as HTMLInputElement;
    await userEvent.click(field("First herb"));
    await userEvent.type(field("First herb"), "ma");
    await expect.poll(options).toEqual(["Rosemary"]);
    await userEvent.keyboard("{Enter}");
    expect(first).toHaveBeenLastCalledWith("Rosemary");
    expect(field("First herb").value).toBe("Rosemary");
    await userEvent.click(field("Plain herb"));
    await userEvent.type(field("Plain herb"), "ma");
    await expect.poll(options).toEqual(["Rosemary"]);
    await userEvent.keyboard("{Enter}");
    expect(plain).not.toHaveBeenCalled();
  });

  it("hands the app each key first, and leaves a key the app prevents alone", async () => {
    const seen: string[] = [];
    const picked = vi.fn();
    const { input } = await render(
      <Combobox
        label="Herbs"
        multiple
        items={herbs}
        autoHighlight
        onValueChange={picked}
        onInputKeyDown={(event) => {
          seen.push(`${event.key} after ${picked.mock.calls.length} picks`);
          if (event.key === "ArrowDown" || (event.key === "Enter" && event.currentTarget.value === "ma")) event.preventDefault();
        }}
      />,
    );
    await act(async () => input.focus());
    // A prevented arrow leaves the list closed.
    await userEvent.keyboard("{ArrowDown}");
    await act(async () => {});
    expect(popup()).toBeNull();
    await userEvent.type(input, "ma");
    await expect.poll(options).toEqual(["Rosemary"]);
    // A prevented Enter picks nothing, and the list stays open.
    await userEvent.keyboard("{Enter}");
    expect(picked).not.toHaveBeenCalled();
    expect(popup()).not.toBeNull();
    // An Enter the app lets through picks, after the app has seen it.
    await userEvent.keyboard("{Backspace}{Backspace}thy");
    await expect.poll(options).toEqual(["Thyme"]);
    await userEvent.keyboard("{Enter}");
    expect(picked).toHaveBeenLastCalledWith(["Thyme"]);
    await pressTab();
    expect(seen).toContain("ArrowDown after 0 picks");
    expect(seen.filter((key) => key.startsWith("Enter"))).toEqual(["Enter after 0 picks", "Enter after 0 picks"]);
    expect(seen).toContain("Tab after 1 picks");
  });

  it("takes its text from inputValue, and clears it after a pick when the app says so", async () => {
    function People() {
      const [text, setText] = useState("Ro");
      const [picked, setPicked] = useState<string[]>([]);
      return (
        <Combobox
          label="To"
          multiple
          autoHighlight
          items={herbs.filter((herb) => picked.includes(herb) || herb.toLowerCase().includes(text.toLowerCase()))}
          inputValue={text}
          onInputChange={setText}
          value={picked}
          onValueChange={(next) => {
            setPicked(next);
            setText("");
          }}
        />
      );
    }
    const { input, host } = await render(<People />);
    expect(input.value).toBe("Ro");
    await userEvent.click(input);
    await userEvent.keyboard("{Backspace}{Backspace}thy");
    expect(input.value).toBe("thy");
    await expect.poll(options).toEqual(["Thyme"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => [...host.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.textContent)).toEqual(["ThymeRemove Thyme"]);
    expect(input.value).toBe("");
  });

  it("shows a single pick's label in a controlled input once the list closes", async () => {
    const changes: string[] = [];
    function Herb() {
      const [text, setText] = useState("");
      return (
        <Combobox
          label="Herb"
          items={herbs.filter((herb) => herb.toLowerCase().includes(text.toLowerCase()))}
          inputValue={text}
          onInputChange={(next) => {
            changes.push(next);
            setText(next);
          }}
        />
      );
    }
    const { input } = await render(<Herb />);
    await userEvent.click(input);
    await userEvent.type(input, "thy");
    await expect.poll(options).toEqual(["Thyme"]);
    await userEvent.click(document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!);
    await expect.poll(() => input.value).toBe("Thyme");
    expect(changes.at(-1)).toBe("Thyme");
  });

  it("keeps a read-only field as it is", async () => {
    const changed = vi.fn();
    const { host } = await render(
      <>
        <Combobox label="Herbs" multiple readOnly items={herbs} defaultValue={["Basil"]} onValueChange={changed} />
        <Combobox label="Herb" readOnly items={herbs} defaultValue="Dill" onValueChange={changed} />
        <Combobox label="Cuisine" readOnly allowCustomValue items={["Thai"]} defaultValue="Thai" onValueChange={changed} />
      </>,
    );
    const inputs = [...host.querySelectorAll<HTMLInputElement>('input[role="combobox"]')];
    expect(inputs).toHaveLength(3);
    for (const input of inputs) {
      expect(input.readOnly).toBe(true);
      // The list opens to browse, but a key or a press picks nothing.
      await userEvent.click(input);
      await expect.poll(popup).not.toBeNull();
      await userEvent.keyboard("x{ArrowDown}{Enter}");
      const option = document.querySelector<HTMLElement>('[role="listbox"] [role="option"]');
      if (option) await userEvent.click(option);
      await userEvent.keyboard("{Escape}");
      await expect.poll(popup).toBeNull();
    }
    expect(inputs.map((input) => input.value)).toEqual(["", "Dill", "Thai"]);
    expect(changed).not.toHaveBeenCalled();
    expect([...host.querySelectorAll("[data-ouro-combobox-chip]")].map((chip) => chip.textContent)).toEqual(["Basil"]);
    expect(host.querySelector("[data-ouro-combobox-chip-remove], [data-ouro-combobox-clear]")).toBeNull();
    // A chip has no role that may carry aria-readonly; the input's readonly says it.
    expect(host.querySelector("[data-ouro-combobox-chip][aria-readonly]")).toBeNull();
  });
});

describe("Combobox in a Dialog", () => {
  it("draws its list above the dialog it sits in", async () => {
    await render(
      <Dialog title="New chat" trigger={<Button>New chat</Button>}>
        <Combobox label="To" items={herbs} />
      </Dialog>,
    );
    await userEvent.click(page.getByRole("button", { name: "New chat" }));
    await expect.element(page.getByRole("dialog", { name: "New chat" })).toBeVisible();
    // What a failure reports (#1830): where focus is, whether the input says its list is open, the list's state, and whether
    // the dialog was still opening when the click landed, so a dialog's initial focus that lands after the click shows itself.
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const opening = { before: "", after: "" };
    const state = (element: HTMLElement) => `${[...element.attributes].filter((a) => a.name.startsWith("data-")).map((a) => a.name).join(" ")} animations=${element.getAnimations().length}`;
    const focusLog: string[] = [];
    const onFocus = (event: FocusEvent) => focusLog.push(`${Math.round(performance.now())} ${(event.target as HTMLElement).tagName}${(event.target as HTMLElement).getAttribute("role") ? `[${(event.target as HTMLElement).getAttribute("role")}]` : ""}`);
    document.addEventListener("focusin", onFocus);
    onTestFinished(() => document.removeEventListener("focusin", onFocus));
    opening.before = state(dialog);
    const input = page.getByRole("combobox", { name: "To" });
    await userEvent.click(input);
    opening.after = `${Math.round(performance.now())} ${state(dialog)}`;
    try {
      await expect.poll(options).toHaveLength(herbs.length);
    } catch (error) {
      const active = document.activeElement as HTMLElement | null;
      const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
      throw new Error(
        `${(error as Error).message}\nfocus: ${active?.tagName}[${active?.getAttribute("role") ?? ""}] ${active?.getAttribute("aria-label") ?? active?.id ?? ""}; ` +
          `aria-expanded=${input.element().getAttribute("aria-expanded")}; listbox=${listbox ? state(listbox) : "none"}; ` +
          `dialog before click: ${opening.before}; after: ${opening.after}; focusin: ${focusLog.join(", ")}`,
        { cause: error },
      );
    }
    const option = document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!;
    const box = option.getBoundingClientRect();
    // What is drawn at the option's middle is the option, not the dialog over it.
    await expect.poll(() => option.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).toBe(true);
  });

  it("keeps its pick on Escape over a closed list, and the dialog around it closes", async () => {
    for (const multiple of [false, true]) {
      const changed = vi.fn();
      const title = multiple ? "Invite" : "New chat";
      await render(
        <Dialog title={title} trigger={<Button>{title}</Button>}>
          {multiple
            ? <Combobox label="To" multiple items={herbs} defaultValue={["Dill"]} onValueChange={changed} />
            : <Combobox label="To" items={herbs} defaultValue="Dill" onValueChange={changed} />}
        </Dialog>,
      );
      await userEvent.click(page.getByRole("button", { name: title }));
      const dialog = page.getByRole("dialog", { name: title });
      await expect.element(dialog).toBeVisible();
      // The first Escape closes the open list and nothing else.
      await userEvent.click(page.getByRole("combobox", { name: "To" }));
      await expect.poll(popup).not.toBeNull();
      await userEvent.keyboard("{Escape}");
      await expect.poll(popup).toBeNull();
      await expect.element(dialog).toBeVisible();
      // The second, over the closed list, leaves the pick alone and reaches the dialog.
      await userEvent.keyboard("{Escape}");
      await expect.element(dialog).not.toBeInTheDocument();
      expect(changed).not.toHaveBeenCalled();
    }
  });

  it("clears what was typed on Escape over a closed list when nothing is picked", async () => {
    for (const multiple of [false, true]) {
      const searched = vi.fn();
      const { input } = await render(multiple
        ? <Combobox label="Herbs" multiple items={herbs} inputValue="Ba" onInputChange={searched} />
        : <Combobox label="Herb" items={herbs} inputValue="Ba" onInputChange={searched} />);
      await act(async () => input.focus());
      expect(popup()).toBeNull();
      await userEvent.keyboard("{Escape}");
      expect(searched).toHaveBeenLastCalledWith("");
    }
  });
});

describe("Combobox first frame", () => {
  const positioner = () => popup()?.parentElement ?? null;

  it("is in place from its first visible frame when its input opens it", async () => {
    placeFarBelow();
    const { input } = await render(<Combobox label="Herb" name="herb" items={herbs} />);
    const recording = recordPopupFrames(positioner);
    await userEvent.click(input);
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });

  it("applies font-metric centering padding to its input in picker and custom-value modes", async () => {
    mockInputMetrics();
    const picker = await render(<Combobox label="Herb" items={herbs} />);
    expect(getComputedStyle(picker.input).paddingBlockEnd).toBe("2px");
    const custom = await render(<Combobox label="Tag" items={herbs} allowCustomValue />);
    expect(getComputedStyle(custom.input).paddingBlockEnd).toBe("2px");
  });
});
