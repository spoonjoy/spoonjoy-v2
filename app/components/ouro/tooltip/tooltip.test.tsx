import type { ComponentProps, ReactNode } from "react";
import { useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Kbd } from "~/components/ouro/kbd/kbd";
import { Menu, MenuItem } from "~/components/ouro/menu/menu";
import { Popover } from "~/components/ouro/popover/popover";
import { Tooltip, type TooltipProps } from "~/components/ouro/tooltip/tooltip";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { TooltipsHidden } from "~/lib/ouro/tooltip-context";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { act } from "~/lib/ouro/testing/act";
import { drawn, expectFirstFramesInPlace, placeFarBelow, recordPopupFrames } from "~/lib/ouro/testing/popup-frames";
import { settled as settledBox } from "~/lib/ouro/testing/settled";
import { pressTab } from "~/lib/ouro/testing/tab";

/** Whether the element is what a press at its centre would reach. */
const onTop = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
};
// Runs in Chromium and WebKit.

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "120px 400px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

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
  await commands.emulateMedia({ reducedMotion: "no-preference" });
});

const warnings = () => warn.mock.calls.map((call: unknown[]) => call[0]);
const tooltip = () => document.querySelector<HTMLElement>('[data-ouro="tooltip"]');
const trigger = () => document.querySelector<HTMLElement>('[data-ouro="button"]')!;

async function shown() {
  await expect
    .poll(() => {
      const element = tooltip();
      return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
    })
    .toBe(true);
  return tooltip()!;
}

function DetailsButton() {
  const [shownDetails, setShownDetails] = useState(false);
  return (
    <>
      <Tooltip content="Show details">
        <Button aria-label="Details" onClick={() => setShownDetails(true)}>
          Details
        </Button>
      </Tooltip>
      {shownDetails && <p>Details shown</p>}
    </>
  );
}

function DropsRef(props: ComponentProps<"button">) {
  // A custom component that passes on its props but not its ref, so the tooltip never gets the trigger element.
  const { ref, ...rest } = props;
  void ref;
  return <button type="button" {...rest} />;
}

function renderMenuTooltip() {
  return render(
    <Menu trigger={<Tooltip content="More actions"><Button aria-label="More">More</Button></Tooltip>}>
      <MenuItem onClick={() => {}}>Edit</MenuItem>
    </Menu>,
  );
}

// Leaves the trigger and comes back, then runs past the open delay on a held clock: a tooltip the hover still opens would show.
async function hoverAgainPastDelay() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await userEvent.unhover(trigger());
    await userEvent.hover(trigger());
    await act(async () => vi.advanceTimersByTime(1000));
  } finally {
    vi.useRealTimers();
  }
}

async function renderTooltip(props: Partial<TooltipProps> = {}) {
  return render(
    <Tooltip content="Add to cookbook" {...(props as object)}>
      {props.children ?? <Button>Save</Button>}
    </Tooltip>,
  );
}

describe("Tooltip", () => {
  it.each(["top", "bottom", "left", "right"] as const)("keeps a tooltip outside a marked surface on its %s side", async (side) => {
    const host = await render(
      <div data-ouro-tooltip-boundary="" style={{ width: 200, padding: 32 }}>
        <Tooltip content="Save" side={side}><Button>Save</Button></Tooltip>
      </div>,
    );
    await pressTab();
    const tip = (await shown()).getBoundingClientRect();
    const surface = host.querySelector<HTMLElement>("[data-ouro-tooltip-boundary]")!.getBoundingClientRect();
    const gap = side === "top" ? surface.top - tip.bottom : side === "bottom" ? tip.top - surface.bottom
      : side === "left" ? surface.left - tip.right : tip.left - surface.right;
    expect(gap).toBeGreaterThanOrEqual(5.5);
  });

  it.each(["popover", "sheet"] as const)("keeps a tooltip outside the enclosing %s, not just its marked content", async (surface) => {
    const host = await render(
      <div data-ouro={surface} style={{ width: 200, padding: 32 }}>
        <div data-ouro-tooltip-boundary="overlay" style={{ padding: 16 }}>
          <Tooltip content="Save"><Button>Save</Button></Tooltip>
        </div>
      </div>,
    );
    await pressTab();
    const tip = (await shown()).getBoundingClientRect();
    const edge = host.querySelector<HTMLElement>(`[data-ouro="${surface}"]`)!.getBoundingClientRect().top;
    expect(edge - tip.bottom).toBeGreaterThanOrEqual(5.5);
  });

  it("measures a plain marked surface inside a popover from that surface, not from the popover", async () => {
    const host = await render(
      <div data-ouro="popover" style={{ width: 300, padding: 24 }}>
        <div data-ouro-tooltip-boundary="" style={{ width: 200, padding: 32 }}>
          <Tooltip content="Save"><Button>Save</Button></Tooltip>
        </div>
      </div>,
    );
    await pressTab();
    const tip = (await shown()).getBoundingClientRect();
    const edge = host.querySelector<HTMLElement>("[data-ouro-tooltip-boundary]")!.getBoundingClientRect().top;
    expect(edge - tip.bottom).toBeGreaterThanOrEqual(5.5);
    expect(edge - tip.bottom).toBeLessThanOrEqual(6.5);
  });

  it("keeps a tooltip outside a marked overlay with no enclosing popover or sheet", async () => {
    const host = await render(
      <div data-ouro-tooltip-boundary="overlay" style={{ width: 200, padding: 32 }}>
        <Tooltip content="Save"><Button>Save</Button></Tooltip>
      </div>,
    );
    await pressTab();
    const tip = (await shown()).getBoundingClientRect();
    const edge = host.querySelector<HTMLElement>("[data-ouro-tooltip-boundary]")!.getBoundingClientRect().top;
    expect(edge - tip.bottom).toBeGreaterThanOrEqual(5.5);
  });

  it("keeps a tooltip six pixels from its trigger with no marked surface", async () => {
    const host = await render(<Tooltip content="Save" side="bottom"><Button>Save</Button></Tooltip>);
    await pressTab();
    const tip = (await shown()).getBoundingClientRect();
    const gap = tip.top - host.querySelector<HTMLElement>("button")!.getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(5.5);
    expect(gap).toBeLessThanOrEqual(6.5);
  });

  it.each([["empty", ""], ["null", null]] as const)(
    "leaves its trigger and Escape alone when content is %s",
    async (_label, content) => {
      const host = await render(<Tooltip content={content}><Button>Save</Button></Tooltip>);
      let escapes = 0;
      host.addEventListener("keydown", (event) => {
        if (event.key === "Escape") escapes++;
      });
      expect(trigger().hasAttribute("data-base-ui-tooltip-trigger")).toBe(false);
      await pressTab();
      expect(document.activeElement).toBe(trigger());
      expect(trigger().hasAttribute("data-popup-open")).toBe(false);
      expect(tooltip()).toBeNull();
      await userEvent.keyboard("{Escape}");
      expect(escapes).toBe(1);
      await hoverAgainPastDelay();
      expect(trigger().hasAttribute("data-popup-open")).toBe(false);
      expect(tooltip()).toBeNull();
    },
  );

  it("leaves a shortcut clear of the tooltip's top and bottom edges", async () => {
    await render(
      <Tooltip content={<span className="inline-flex items-center gap-2">Bold <Kbd keys={["mod", "b"]} /></span>}>
        <Button>Bold</Button>
      </Tooltip>,
    );
    await pressTab();
    const popup = await shown();
    const shortcut = popup.querySelector<HTMLElement>('[data-ouro="kbd"]')!.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    const minimum = parseFloat(getComputedStyle(document.documentElement).fontSize) / 2;
    expect(Math.min(shortcut.top - box.top, box.bottom - shortcut.bottom)).toBeGreaterThanOrEqual(minimum);
  });

  it("leaves a shortcut clear of the tooltip's sides as it opens", async () => {
    await render(
      <Tooltip content={<span className="inline-flex items-center gap-2">Mute <Kbd keys={["ctrl", "shift", "m"]} /></span>}>
        <Button>Mute</Button>
      </Tooltip>,
    );
    await pressTab();
    const popup = await shown();
    popup.style.transition = "none";
    popup.style.transform = "scale(0.96)";
    const shortcut = popup.querySelector<HTMLElement>('[data-ouro="kbd"]')!.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    const minimum = parseFloat(getComputedStyle(document.documentElement).fontSize) / 2;
    expect(Math.min(shortcut.left - box.left, box.right - shortcut.right)).toBeGreaterThanOrEqual(minimum);
  });

  it("shows its content above the trigger on hover, and hides it when the pointer leaves", async () => {
    await renderTooltip();
    await userEvent.hover(trigger());
    const element = await shown();
    expect(element.textContent).toBe("Add to cookbook");
    const box = element.getBoundingClientRect();
    const anchor = trigger().getBoundingClientRect();
    // The trigger's edge can be fractional, and the tooltip lands on a whole pixel.
    expect(Math.abs(anchor.top - box.bottom - 6)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.left + box.width / 2 - (anchor.left + anchor.width / 2))).toBeLessThanOrEqual(1);
    await userEvent.unhover(trigger());
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("closes an open tooltip when its content becomes empty, so no blank popup shows", async () => {
    function Emptied() {
      const [text, setText] = useState("Add to cookbook");
      useEffect(() => {
        const empty = () => setText("");
        window.addEventListener("empty-tooltip", empty);
        return () => window.removeEventListener("empty-tooltip", empty);
      }, []);
      return (
        <Tooltip content={text}>
          <Button>Save</Button>
        </Tooltip>
      );
    }
    await render(<Emptied />);
    await userEvent.hover(trigger());
    await shown();
    await act(async () => window.dispatchEvent(new Event("empty-tooltip")));
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("shows on keyboard focus and hides on Escape", async () => {
    await renderTooltip();
    await pressTab();
    expect(document.activeElement).toBe(trigger());
    await shown();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("lets Escape go on to the focused control when a hovered tooltip closes", async () => {
    const seen: string[] = [];
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && seen.push(event.key);
    // The window is past where Base UI listens, so it hears Escape only when the tooltip lets it through.
    window.addEventListener("keydown", onKeyDown);
    try {
      await render(
        <div>
          <input aria-label="Notes" />
          <Tooltip content="Add to cookbook">
            <Button>Save</Button>
          </Tooltip>
        </div>,
      );
      await userEvent.hover(trigger());
      await shown();
      document.querySelector<HTMLInputElement>("input")!.focus();
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => tooltip()).toBeNull();
      expect(seen).toEqual(["Escape"]);
    } finally {
      window.removeEventListener("keydown", onKeyDown);
    }
  });

  it("takes the first Escape itself, so what holds the trigger sees only the next", async () => {
    const onKeyDown = vi.fn();
    await render(
      <div onKeyDown={(event) => onKeyDown(event.key)}>
        <Tooltip content="Add to cookbook">
          <Button>Save</Button>
        </Tooltip>
      </div>,
    );
    await pressTab();
    await shown();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => tooltip()).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onKeyDown).toHaveBeenCalledExactlyOnceWith("Escape");
  });

  it("stays open while the pointer crosses onto it, and closes once the pointer leaves it", async () => {
    await renderTooltip();
    await userEvent.hover(trigger());
    const element = await shown();
    // The clock is held, so the trigger's pending close can only be what the tooltip's own hover clears.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await userEvent.hover(element);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(element.hasAttribute("data-open")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await userEvent.unhover(element);
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("opens no tooltip once the pointer has left, or a press came, before the delay ran out", async () => {
    await renderTooltip();
    // The clock is held, so only a pending open the leave or the press failed to cancel could show it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await userEvent.hover(trigger());
      await userEvent.unhover(trigger());
      await act(async () => vi.advanceTimersByTime(1000));
      expect(tooltip()).toBeNull();
      await userEvent.hover(trigger());
      await act(async () => trigger().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })));
      await act(async () => vi.advanceTimersByTime(1000));
      expect(tooltip()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows at once, with no entrance, on keyboard focus", async () => {
    await renderTooltip();
    await pressTab();
    expect((await shown()).getAttribute("data-instant")).toBe("focus");
  });

  it("leaves at once, with no exit, when it opened at once", async () => {
    await renderTooltip();
    await pressTab();
    await shown();
    await act(async () => trigger().blur());
    const leaving = tooltip();
    if (leaving) expect(leaving.getAttribute("data-instant")).toBe("focus");
  });

  it("runs no transition, in or out, when it opened at once", async () => {
    await renderTooltip();
    await pressTab();
    const zero = (element: HTMLElement) => getComputedStyle(element).transitionDuration.split(", ").every((duration) => duration === "0s");
    expect(zero(await shown())).toBe(true);
    await act(async () => trigger().blur());
    const leaving = tooltip();
    if (leaving) expect(zero(leaving)).toBe(true);
  });

  it("keeps the same trigger element, focused, as it first shows", async () => {
    await renderTooltip();
    const before = trigger();
    await pressTab();
    expect(document.activeElement).toBe(before);
    await shown();
    expect(trigger()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(before.hasAttribute("data-popup-open")).toBe(true);
  });

  it("lets the child's own props win over a parent trigger's, as Base UI's render does", async () => {
    const onClick = vi.fn();
    const parentClick = vi.fn();
    await render(
      <Tooltip content="Add to cookbook" {...({ tabIndex: 0, onClick: parentClick } as object)}>
        <Button tabIndex={-1} onClick={onClick}>
          Save
        </Button>
      </Tooltip>,
    );
    expect(trigger().tabIndex).toBe(-1);
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    expect(parentClick).toHaveBeenCalledOnce();
  });

  it("reads as shown outside any container that hides its controls", async () => {
    function Probe() {
      return <span data-probe="" data-hidden={String(useContext(TooltipsHidden))} />;
    }
    const host = await render(<Probe />);
    expect(host.querySelector("[data-probe]")!.getAttribute("data-hidden")).toBe("false");
  });

  it("closes as the container it is in hides, and opens again as usual after", async () => {
    const inside = (hidden: boolean) => (
      <>
        <button type="button" data-test-harness="">
          Before
        </button>
        <TooltipsHidden value={hidden}>
          <Tooltip content="Add to cookbook">
            <Button>Save</Button>
          </Tooltip>
        </TooltipsHidden>
      </>
    );
    const tabToTrigger = async () => {
      page.getByRole("button", { name: "Before" }).element().focus();
      await pressTab();
      expect(document.activeElement).toBe(trigger());
    };
    await render(inside(false));
    const root = roots.at(-1)!;
    await tabToTrigger();
    await shown();
    await act(async () => root.render(inside(true)));
    await expect.poll(() => tooltip()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    // Focus that comes back opens it, and the container showing again leaves it open.
    await tabToTrigger();
    await shown();
    await act(async () => root.render(inside(false)));
    await act(async () => {});
    expect(tooltip()).not.toBeNull();
  });

  it.each([
    ["bottom", "start"],
    ["right", "end"],
  ] as const)("sits on side %s, aligned %s", async (side, align) => {
    await renderTooltip({ side, align });
    await userEvent.hover(trigger());
    const element = await shown();
    expect(element.getAttribute("data-side")).toBe(side);
    expect(element.getAttribute("data-align")).toBe(align);
  });

  it("never opens after a touch on the trigger, even when the touch focuses it", async () => {
    await renderTooltip();
    await act(() => trigger().dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true })));
    await act(async () => trigger().focus({ focusVisible: true } as FocusOptions));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(tooltip()).toBeNull();
    // A later key press counts as the keyboard again.
    trigger().blur();
    await userEvent.keyboard("{Shift}");
    await act(async () => trigger().focus());
    await shown();
  });

  it("opens on mouse hover after a touch elsewhere, as on a laptop with a touchscreen", async () => {
    await render(
      <>
        <button type="button">Other</button>
        <Tooltip content="Add to cookbook">
          <Button>Save</Button>
        </Tooltip>
      </>,
    );
    const other = page.getByRole("button", { name: "Other" }).element();
    await act(() => other.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true })));
    await userEvent.hover(trigger());
    await shown();
  });

  it("keeps the trigger's own props and ref", async () => {
    const onClick = vi.fn();
    let received: HTMLElement | null = null;
    await renderTooltip({
      children: (
        <Button onClick={onClick} ref={(node) => void (received = node)}>
          Save
        </Button>
      ),
    });
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    expect(received).toBe(trigger());
  });

  it("portals at the --ouro-layer level, as its own stacking context", async () => {
    await renderTooltip();
    await userEvent.hover(trigger());
    await shown();
    const portal = document.querySelector<HTMLElement>('[data-ouro="tooltip-portal"]')!;
    const style = getComputedStyle(portal);
    expect(style.position).toBe("relative");
    expect(style.isolation).toBe("isolate");
    expect(style.zIndex).toBe(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer").trim());
  });

  it.each(["Sheet", "Dialog"] as const)("shows above a %s it is opened from", async (layer) => {
    await page.viewport(1280, 800);
    const tip = (
      <Tooltip content="Add to cookbook">
        <Button>Save</Button>
      </Tooltip>
    );
    await render(
      layer === "Sheet" ? (
        <Sheet title="Look" side="right" modal={false} open onOpenChange={() => {}}>
          {tip}
        </Sheet>
      ) : (
        <Dialog title="Look" open onOpenChange={() => {}}>
          {tip}
        </Dialog>
      ),
    );
    await userEvent.hover(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => tooltip() !== null && onTop(tooltip()!)).toBe(true);
  });

  it("grows from its trigger in 150ms on the ease-out token", async () => {
    await renderTooltip();
    await userEvent.hover(trigger());
    const element = await shown();
    element.style.setProperty("--transform-origin", "7px 3px");
    expect(getComputedStyle(element).transformOrigin).toBe("7px 3px");
    const style = getComputedStyle(element);
    expect(style.transitionProperty).toBe("transform, opacity");
    expect(style.transitionDuration.split(", ")[0]).toBe("0.15s");
    expect(style.transitionTimingFunction.split(/,\s(?![^(]*\))/)[0]).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
  });

  it("closes or stays put when its button is pressed, never moving against the scaled button", async () => {
    await renderTooltip();
    await userEvent.hover(trigger());
    await shown();
    const place = () => JSON.stringify(document.querySelector<HTMLElement>('[data-ouro="tooltip-positioner"]')!.getBoundingClientRect());
    // The positioner settles over a frame or two after the fade; read its rest place once two reads agree.
    let rest = place();
    await expect
      .poll(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const now = place();
        const same = now === rest;
        rest = now;
        return same;
      })
      .toBe(true);
    await commands.pointerPress({ selector: '[data-ouro="button"]', action: "down" });
    try {
      await expect.poll(() => getComputedStyle(trigger()).scale).toBe("0.97");
      // Base UI closes a tooltip on pointer-down; if it were kept, it must not have moved.
      // A closing tooltip is read while it leaves, so wait for it to be gone or at rest.
      await expect
        .poll(() => {
          const kept = document.querySelector<HTMLElement>('[data-ouro="tooltip-positioner"]');
          return kept === null || JSON.stringify(kept.getBoundingClientRect()) === rest;
        })
        .toBe(true);
    } finally {
      await commands.pointerPress({ selector: '[data-ouro="button"]', action: "up" });
    }
  });

  it("fades without scaling under reduced motion, over the fast duration as it does with motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await renderTooltip();
    await userEvent.hover(trigger());
    const element = await shown();
    expect(getComputedStyle(element).transitionProperty).toBe("opacity");
    expect(getComputedStyle(element).transitionDuration).toBe(`${parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ouro-duration-fast")) / 1000}s`);
  });

  it("closes on a click, and stays closed while its trigger's menu is open", async () => {
    await renderMenuTooltip();
    await userEvent.hover(trigger());
    await shown();
    await userEvent.click(trigger());
    await expect.poll(() => trigger().getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => tooltip()).toBeNull();
    await hoverAgainPastDelay();
    expect(tooltip()).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
  });

  it("closes when Enter opens its trigger's menu, and stays closed while the menu is open", async () => {
    await renderMenuTooltip();
    await pressTab();
    expect(document.activeElement).toBe(trigger());
    await shown();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => trigger().getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => tooltip()).toBeNull();
    await hoverAgainPastDelay();
    expect(tooltip()).toBeNull();
  });

  it("closes on Enter when the press opens something and focus stays on the trigger", async () => {
    await render(<DetailsButton />);
    await pressTab();
    await shown();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.body.textContent).toContain("Details shown");
    expect(document.activeElement).toBe(trigger());
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("shows on keyboard focus again once the menu it opened by keyboard closes", async () => {
    await renderMenuTooltip();
    await pressTab();
    await shown();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => tooltip()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => trigger().getAttribute("aria-expanded")).not.toBe("true");
    await expect.poll(() => document.activeElement).toBe(trigger());
    expect((await shown()).getAttribute("data-instant")).toBe("focus");
  });

  it("does not open on keyboard focus while its trigger's popup is open", async () => {
    await render(
      <Tooltip content="Add to cookbook">
        <Button aria-expanded="true" aria-haspopup="menu">Save</Button>
      </Tooltip>,
    );
    await pressTab();
    expect(document.activeElement).toBe(trigger());
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(tooltip()).toBeNull();
  });

  it.each([true, "true"] as const)("closes when its trigger's popup opens while it shows, with aria-expanded %s", async (expanded) => {
    const save = (open: boolean) => (
      <Tooltip content="Add to cookbook">
        <Button aria-expanded={open ? expanded : false} aria-haspopup="menu">Save</Button>
      </Tooltip>
    );
    await render(save(false));
    await userEvent.hover(trigger());
    await shown();
    await act(async () => roots.at(-1)!.render(save(true)));
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("closes when its menu is opened by the app while the tooltip shows", async () => {
    const menu = (open: boolean) => (
      <Menu open={open} onOpenChange={() => {}} trigger={<Tooltip content="More actions"><Button aria-label="More">More</Button></Tooltip>}>
        <MenuItem onClick={() => {}}>Edit</MenuItem>
      </Menu>
    );
    await render(menu(false));
    await userEvent.hover(trigger());
    await shown();
    await act(async () => roots.at(-1)!.render(menu(true)));
    await expect.poll(() => trigger().getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => tooltip()).toBeNull();
  });

  it("closes on a click, and stays closed while its trigger's popover is open", async () => {
    await render(
      <Popover title="Share recipe" trigger={<Tooltip content="Share recipe"><Button aria-label="Share">Share</Button></Tooltip>}>
        <p>Link copied</p>
      </Popover>,
    );
    await userEvent.hover(trigger());
    await shown();
    await userEvent.click(trigger());
    await expect.poll(() => trigger().getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => tooltip()).toBeNull();
    await hoverAgainPastDelay();
    expect(tooltip()).toBeNull();
  });

  it.each([
    ["no aria-haspopup", undefined],
    ['aria-haspopup="false"', "false"],
  ] as const)("shows on hover and keyboard focus while a disclosure is expanded, with %s", async (_label, haspopup) => {
    await render(
      <Tooltip content="Collapse panel">
        <Button aria-expanded="true" aria-haspopup={haspopup}>
          Collapse
        </Button>
      </Tooltip>,
    );
    await userEvent.hover(trigger());
    await shown();
    await userEvent.unhover(trigger());
    await expect.poll(() => tooltip()).toBeNull();
    await pressTab();
    expect(document.activeElement).toBe(trigger());
    await shown();
  });

  it.each([
    ["no aria-haspopup", undefined],
    ['aria-haspopup="false"', false],
  ] as const)("keeps its tooltip open when a disclosure with %s expands under it", async (_label, haspopup) => {
    const toggle = (expanded: "true" | "false") => (
      <Tooltip content="Collapse panel">
        <Button aria-expanded={expanded} aria-haspopup={haspopup}>
          Collapse
        </Button>
      </Tooltip>
    );
    await render(toggle("false"));
    await userEvent.hover(trigger());
    await shown();
    await act(async () => roots.at(-1)!.render(toggle("true")));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(tooltip()!.hasAttribute("data-open")).toBe(true);
  });

  it("clears a pending open when its trigger unmounts before the delay", async () => {
    await renderTooltip();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await userEvent.hover(trigger());
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => roots.pop()!.unmount());
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not throw when a pending open fires for a trigger that never took its ref", async () => {
    await render(
      <Tooltip content="Add to cookbook">
        <DropsRef>Save</DropsRef>
      </Tooltip>,
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await userEvent.hover(document.querySelector<HTMLElement>("button")!);
      await act(async () => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the trigger's data-popup-open from its menu while the tooltip is closed", async () => {
    await renderMenuTooltip();
    expect(trigger().hasAttribute("data-popup-open")).toBe(false);
    await userEvent.click(trigger());
    await expect.poll(() => trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().hasAttribute("data-popup-open")).toBe(true);
  });

  it("renders only its trigger on the server", () => {
    const html = renderToString(
      <Tooltip content="Add">
        <Button>Save</Button>
      </Tooltip>,
    );
    expect(html).toContain(">Save<");
    expect(html).not.toContain("Add");
  });
});

/**
 * Watches how many tooltips show at once, counting each change to the page (a closing one counts until it starts to leave),
 * and how each that leaves goes: `data-instant` as it starts to leave, "delay" for one that goes at once, with no exit.
 */
function watchShownTooltips() {
  let most = 0;
  const left: (string | null)[] = [];
  const count = () => {
    const showing = [...document.querySelectorAll('[data-ouro="tooltip"]')].filter((element) => !element.hasAttribute("data-ending-style") && !element.hasAttribute("data-closed"));
    most = Math.max(most, showing.length);
  };
  const observer = new MutationObserver((records) => {
    for (const { target, attributeName, oldValue } of records) {
      if (target instanceof Element && target.matches('[data-ouro="tooltip"]') && attributeName === "data-ending-style" && oldValue === null) left.push(target.getAttribute("data-instant"));
    }
    count();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true });
  return () => {
    count();
    observer.disconnect();
    return { most, left };
  };
}

function Neighbours() {
  return (
    <OuroProvider>
      <Tooltip content="First">
        <Button>One</Button>
      </Tooltip>
      <Tooltip content="Second">
        <Button>Two</Button>
      </Tooltip>
    </OuroProvider>
  );
}

describe("Tooltip delay group", () => {
  it("opens a neighbour instantly only while one shows, and with the usual delay once they have all closed", async () => {
    await render(
      <OuroProvider>
        <Tooltip content="First">
          <Button>One</Button>
        </Tooltip>
        <Tooltip content="Second">
          <Button>Two</Button>
        </Tooltip>
      </OuroProvider>,
    );
    const [one, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    await userEvent.hover(one!);
    await shown();
    // The first closes as if long ago, so only a tooltip still counted as showing could open the next at once.
    const now = performance.now.bind(performance);
    const ago = vi.spyOn(performance, "now").mockImplementation(() => now() - 10_000);
    await userEvent.unhover(one!);
    await expect.poll(() => tooltip()).toBeNull();
    ago.mockRestore();
    await userEvent.hover(two!);
    expect((await shown()).getAttribute("data-instant")).toBeNull();
    await userEvent.hover(one!);
    await expect.poll(() => tooltip()?.textContent).toBe("First");
    expect(tooltip()!.getAttribute("data-instant")).toBe("delay");
  });

  it("opens a neighbour instantly once one tooltip is showing, inside OuroProvider", async () => {
    await render(
      <OuroProvider>
        <Tooltip content="First">
          <Button>One</Button>
        </Tooltip>
        <Tooltip content="Second">
          <Button>Two</Button>
        </Tooltip>
      </OuroProvider>,
    );
    const [one, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    await userEvent.hover(one!);
    await shown();
    await userEvent.hover(two!);
    await expect.poll(() => tooltip()?.textContent).toBe("Second");
    expect(tooltip()!.getAttribute("data-instant")).not.toBeNull();
  });

  it("closes the one showing as the pointer moves onto a neighbour, so only one shows at a time", async () => {
    await render(<Neighbours />);
    const [one, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    await userEvent.hover(one!);
    await shown();
    const watched = watchShownTooltips();
    await userEvent.hover(two!);
    await expect.poll(() => tooltip()?.textContent).toBe("Second");
    // The first goes at once, with no exit, so the second never draws over it fading.
    expect(watched()).toEqual({ most: 1, left: ["delay"] });
  });

  it("stays open when the pointer returns, before the close a leave asked for, to one that had not shown", async () => {
    await render(<Neighbours />);
    const [one, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    // The last tooltip closes as if long ago, so the second's first hover waits out the usual delay.
    await userEvent.hover(one!);
    await shown();
    const now = performance.now.bind(performance);
    const ago = vi.spyOn(performance, "now").mockImplementation(() => now() - 10_000);
    await userEvent.unhover(one!);
    await expect.poll(() => tooltip()).toBeNull();
    ago.mockRestore();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Each event commits before the next line, and nothing polls: a poll would move the held clock on, and the usual delay
      // could then open the second and clear the pending close itself.
      const pointer = (type: "pointerover" | "pointerout") =>
        act(async () => two!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" })));
      // On and off the second before its tooltip opens, so only the close its leave asked for is pending.
      await pointer("pointerover");
      await pointer("pointerout");
      expect(two!.hasAttribute("data-popup-open")).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      // The first shows by keyboard, so the second opens at once as the pointer returns.
      await pressTab();
      expect(one!.hasAttribute("data-popup-open")).toBe(true);
      await pointer("pointerover");
      expect(two!.hasAttribute("data-popup-open")).toBe(true);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(two!.hasAttribute("data-popup-open")).toBe(true);
      // A real leave still closes it.
      await pointer("pointerout");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(two!.hasAttribute("data-popup-open")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes one shown by keyboard focus as the pointer opens a neighbour's", async () => {
    await render(<Neighbours />);
    const [, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    await pressTab();
    expect((await shown()).textContent).toBe("First");
    const watched = watchShownTooltips();
    await userEvent.hover(two!);
    await expect.poll(() => [...document.querySelectorAll('[data-ouro="tooltip"]')].map((element) => element.textContent)).toEqual(["Second"]);
    expect(watched()).toEqual({ most: 1, left: ["delay"] });
  });

  it.each(["light", "dark"] as const)("closes one still fading out as a neighbour opens, so no two are painted at once, in %s", async (scheme) => {
    document.documentElement.classList.toggle("dark", scheme === "dark");
    // The frame count below runs until the test ends, a failed assertion too, so no loop outlives it.
    let watching = true;
    try {
      // The first outside the group, so it opens after the delay and fades out whatever closed before; the second inside it,
      // so it opens at once while the first fades.
      await render(
        <>
          <Tooltip content="First">
            <Button>One</Button>
          </Tooltip>
          <OuroProvider>
            <Tooltip content="Second">
              <Button>Two</Button>
            </Tooltip>
          </OuroProvider>
        </>,
      );
      const [one, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
      await userEvent.hover(one!);
      expect((await shown()).getAttribute("data-instant")).toBeNull();
      // A long fade, so a loaded runner still reaches the second while the first is plainly visible; a tooltip that goes at once
      // runs no transition whatever the token says.
      document.documentElement.style.setProperty("--ouro-duration-fast", "10s");
      // Off the first, past its close delay, onto a gap, until it starts to fade out: watched as the attribute is set, since
      // a poll can miss a fade that starts and ends between two of its reads.
      const fading = new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          if (!tooltip()?.hasAttribute("data-ending-style")) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(document.body, { subtree: true, attributeFilter: ["data-ending-style"] });
      });
      await userEvent.unhover(one!);
      await fading;
      // Every frame from here, how many tooltips are painted: a fading one counts while it can still be seen.
      let most = 0;
      const count = () => {
        const painted = [...document.querySelectorAll<HTMLElement>('[data-ouro="tooltip"]')].filter((element) => Number(getComputedStyle(element).opacity) > 0.05);
        most = Math.max(most, painted.length);
        if (watching) requestAnimationFrame(count);
      };
      count();
      // How visible the first is as the pointer reaches the second, before the page answers it: still fading, not faded.
      let firstAsReached: number | undefined;
      const reached = (event: PointerEvent) => {
        if (firstAsReached !== undefined || !(event.target instanceof Node) || !two!.contains(event.target)) return;
        const first = [...document.querySelectorAll<HTMLElement>('[data-ouro="tooltip"]')].find((element) => element.textContent === "First");
        firstAsReached = first ? Number(getComputedStyle(first).opacity) : 0;
      };
      window.addEventListener("pointerover", reached, true);
      try {
        await userEvent.hover(two!);
      } finally {
        window.removeEventListener("pointerover", reached, true);
      }
      expect(firstAsReached).toBeGreaterThan(0.05);
      await expect.poll(() => [...document.querySelectorAll('[data-ouro="tooltip"]')].map((element) => element.textContent)).toEqual(["Second"]);
      await expect.poll(() => Number(getComputedStyle(tooltip()!).opacity)).toBeGreaterThan(0.05);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(most).toBe(1);
    } finally {
      watching = false;
      document.documentElement.classList.remove("dark");
      document.documentElement.style.removeProperty("--ouro-duration-fast");
    }
  });

  // Keyboard focus moves onto the first trigger, which the second follows, while the pointer rests on the second.
  async function focusFirstWhileHoveringSecond(second: "showing" | "closed" | "never") {
    await render(
      <>
        <Tooltip content="First">
          <Button>One</Button>
        </Tooltip>
        <Tooltip content="Second">
          <Button>Two</Button>
        </Tooltip>
      </>,
    );
    const [, two] = [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      if (second !== "never") {
        await userEvent.hover(two!);
        await act(async () => vi.advanceTimersByTime(1000));
      }
      if (second === "closed") {
        await userEvent.unhover(two!);
        await act(async () => vi.advanceTimersByTime(1000));
        // Closed means its exit has finished too: one still fading out is closed at once with what it asked for.
        await expect.poll(() => tooltip()).toBeNull();
      }
      // Onto the second, which asks to open after the delay.
      await userEvent.unhover(two!);
      await userEvent.hover(two!);
      await pressTab();
      await act(async () => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }
  }

  it("keeps closed one a neighbour closed, though it asked to open again", async () => {
    await focusFirstWhileHoveringSecond("showing");
    await expect.poll(() => [...document.querySelectorAll('[data-ouro="tooltip"]')].map((element) => element.textContent)).toEqual(["First"]);
  });

  it("leaves alone one closed already, which opens once its own delay runs out", async () => {
    await focusFirstWhileHoveringSecond("closed");
    await expect.poll(() => [...document.querySelectorAll('[data-ouro="tooltip"]')].map((element) => element.textContent)).toEqual(["Second"]);
  });

  it("leaves alone one that has never shown, which opens once its own delay runs out", async () => {
    await focusFirstWhileHoveringSecond("never");
    await expect.poll(() => [...document.querySelectorAll('[data-ouro="tooltip"]')].map((element) => element.textContent)).toEqual(["Second"]);
  });
});

describe("Tooltip dev messages", () => {
  const essential = (detail: string) =>
    `[ouro-ui] Tooltip: ${detail}; a tooltip never opens on touch, so phone users never see it. Fix: move essential information out of the tooltip, into the page or a <Popover title="…">.`;

  it("warns when the content is long", async () => {
    const long = "Saving adds this recipe to the cookbook you pick, and everyone who shares that cookbook sees it.";
    await renderTooltip({ content: long });
    expect(warnings()).toEqual([essential(`content is ${long.length} characters, more than a label`)]);
  });

  it("warns when the content holds a link or a control, once it shows", async () => {
    await renderTooltip({ content: <a href="/help">Help</a> });
    expect(warnings()).toEqual([]);
    await userEvent.hover(trigger());
    await shown();
    expect(warnings()).toEqual([essential("content holds a link or control, which no one can reach")]);
    await act(async () => roots.at(-1)!.render(
      <Tooltip content={<a href="/help">Help</a>}><Button>Save</Button></Tooltip>,
    ));
    expect(warnings()).toEqual([essential("content holds a link or control, which no one can reach")]);
  });

  it("does not count an element with tabindex -1 as a control", async () => {
    await renderTooltip({ content: <span tabIndex={-1}>Add</span> });
    await userEvent.hover(trigger());
    await shown();
    expect(warnings()).toEqual([]);
  });

  it("warns when the trigger has no name of its own", async () => {
    await renderTooltip({ children: <button type="button"><svg aria-hidden="true" width="16" height="16" /></button> });
    expect(warnings()).toEqual([
      '[ouro-ui] Tooltip: the trigger has no accessible name, and a tooltip is not one. Fix: <Button aria-label="Add to cookbook">.',
    ]);
  });

  it("warns for a trigger whose only text is whitespace", async () => {
    await renderTooltip({ children: <button type="button">{"  \n "}</button> });
    expect(warnings()).toHaveLength(1);
  });

  it.each([
    ["aria-label", <button key="a" type="button" aria-label="Save" />],
    ["aria-labelledby", <button key="b" type="button" aria-labelledby="save-name" />],
  ] as const)("does not warn for an icon-only trigger named by %s", async (_attribute, child) => {
    await renderTooltip({ children: child });
    expect(warnings()).toEqual([]);
  });

  it("names no label in the fix when the content is not text", async () => {
    await renderTooltip({ content: <strong>Add</strong>, children: <button type="button" /> });
    expect(warnings()).toEqual([
      '[ouro-ui] Tooltip: the trigger has no accessible name, and a tooltip is not one. Fix: <Button aria-label="…">.',
    ]);
  });

  it("warns once about guessed props and renders the defaults for values that are not Ouro UI's", async () => {
    await renderTooltip({ title: "x", delayDuration: 0, delay: 300, asChild: true, placement: "top", side: "above", align: "left" } as object);
    await userEvent.hover(trigger());
    const element = await shown();
    expect(element.getAttribute("data-side")).toBe("top");
    expect(element.getAttribute("data-align")).toBe("center");
    expect(warnings()).toEqual([
      '[ouro-ui] Tooltip: side="above" is not a side; use "top", "bottom", "left", "right". Fix: <Tooltip side="top">.',
      '[ouro-ui] Tooltip: align="left" is not an alignment; use "start", "center", "end" (left is "start", right is "end"). Fix: <Tooltip align="start">.',
      '[ouro-ui] Tooltip: placement is not a prop; Ouro UI splits it into side and align. Fix: <Tooltip side="bottom" align="start">.',
      '[ouro-ui] Tooltip: title is not a prop; the text is content. Fix: <Tooltip content="…">.',
      "[ouro-ui] Tooltip: delayDuration is not a prop; Ouro UI sets the delay, and OuroProvider groups tooltips. Fix: <OuroProvider><App /></OuroProvider>.",
      "[ouro-ui] Tooltip: delay is not a prop; Ouro UI sets the delay, and OuroProvider groups tooltips. Fix: <OuroProvider><App /></OuroProvider>.",
      '[ouro-ui] Tooltip: asChild is not a prop; the child is the trigger. Fix: <Tooltip content="…"><Button>…</Button></Tooltip>.',
    ]);
    expect(trigger().hasAttribute("title")).toBe(false);
  });
});

describe("Tooltip first frame", () => {
  const positioner = () => document.querySelector<HTMLElement>('[data-ouro="tooltip-positioner"]');

  it("is in place from its first visible frame when its trigger opens it", async () => {
    placeFarBelow();
    await renderTooltip();
    const recording = recordPopupFrames(positioner);
    await userEvent.hover(trigger());
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });
});
