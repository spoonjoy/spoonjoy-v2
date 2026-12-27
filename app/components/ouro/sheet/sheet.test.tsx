import { createRef, useState, type ReactNode, type Ref } from "react";
import { Menu } from "@base-ui/react/menu";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import {
  SheetBackdrop,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHandle,
  SheetPopup,
  SheetScrim,
  SheetPortal,
  SheetRoot,
  SheetTitle,
  SheetTrigger,
  SheetViewport,
} from "~/components/ouro/sheet/sheet-parts";
import { guardCompositeTouchEnd, guardSheetFocusListeners, registerSheetProperties, releaseCompositeTouchEnd } from "~/components/ouro/sheet/sheet-styles";
import { Sheet, SheetFrame, type SheetProps, type SheetSnapPoint } from "~/components/ouro/sheet/sheet";
import { springAt, STIFFEST_RESPONSE } from "~/lib/ouro/spring";
import { act } from "~/lib/ouro/testing/act";
import { audit, axeExclude, describeFindings } from "~/lib/ouro/testing/axe";
import { paintedColor } from "~/lib/ouro/testing/color";
import { pageCss } from "~/lib/ouro/testing/page-css";
import { pressTab } from "~/lib/ouro/testing/tab";

// Drag and velocity tests run in Chromium only (plan amendment): WebKit drag is covered
// by the recorded feel check. Everything else runs in Chromium and WebKit at 390x844.


const FIX = "Pass trigger={<Button>…</Button>} for an uncontrolled sheet, or open and onOpenChange to control it.";
const chromiumOnly = it.skipIf(server.browser !== "chromium");

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, rerender: (next: ReactNode) => act(async () => root.render(next)) };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await page.viewport(390, 844);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  await commands.emulateMedia({ reducedMotion: "no-preference" });
});

const popup = () => document.querySelector<HTMLElement>('[data-ouro="sheet"]');
const backdrop = () => document.querySelector<HTMLElement>('[data-ouro="sheet-backdrop"]');
const viewport = () => document.querySelector<HTMLElement>('[data-ouro="sheet-viewport"]');
const trigger = () => document.querySelector<HTMLElement>('[data-ouro="button"]')!;

/** The popup's translation in px, from its computed transform (0 for `none`). */
function translation(element: HTMLElement): { x: number; y: number } {
  const transform = getComputedStyle(element).transform;
  if (transform === "none") return { x: 0, y: 0 };
  const matrix = new DOMMatrix(transform);
  return { x: matrix.m41, y: matrix.m42 };
}
const isIdentity = (element: HTMLElement) => {
  const { x, y } = translation(element);
  return Math.abs(x) < 0.5 && Math.abs(y) < 0.5;
};

/** Waits until the open sheet has finished its entrance: no starting style and a position that holds still. */
async function settled() {
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const sheet = popup();
        if (!sheet || sheet.hasAttribute("data-starting-style")) return false;
        const { y, x } = translation(sheet);
        const still = Math.abs(y + x - last) < 0.01;
        last = y + x;
        return still && getAnimations(sheet) === 0;
      },
      { interval: 50 },
    )
    .toBe(true);
}
const getAnimations = (element: HTMLElement) => element.getAnimations().length;

it.each(["light", "dark"] as const)("keeps the sheet handle visible against its surface in %s", async (scheme) => {
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  root.classList.toggle("dark", scheme === "dark");
  try {
    await openUncontrolled();
    const handle = document.querySelector<HTMLElement>('[data-slot="sheet-handle-bar"]')!;
    const luminance = (color: string) => {
      const channels = paintedColor(color).slice(0, 3).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };
    const a = luminance(getComputedStyle(handle).backgroundColor);
    const b = luminance(getComputedStyle(popup()!).backgroundColor);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(3);
  } finally {
    root.classList.toggle("dark", wasDark);
  }
});

function Body() {
  return (
    <>
      <p style={{ margin: 0, height: 220 }}>Pick a cookbook for this recipe.</p>
      <label>
        Note <input aria-label="Note" />
      </label>
    </>
  );
}

/** A bottom SheetFrame whose snap points and held snap point its caller sets, as Command holds its phone sheet's size. */
function HeldSheet({ snapPoints, snapPoint }: { snapPoints: SheetSnapPoint[]; snapPoint: number }) {
  const [open, setOpen] = useState(true);
  return (
    <SheetFrame title="Save to cookbook" closeLabel="Close" side="bottom" snapPoints={snapPoints} snapPoint={snapPoint} open={open} onOpenChange={setOpen}>
      <Body />
    </SheetFrame>
  );
}

async function openUncontrolled(props: Partial<SheetProps> = {}) {
  await render(
    <Sheet title="Save to cookbook" trigger={<Button>Save</Button>} {...(props as object)}>
      <Body />
    </Sheet>,
  );
  await userEvent.click(trigger());
  await settled();
  return popup()!;
}

describe("header actions", () => {
  it("renders a description beside header actions only when supplied", async () => {
    const sheet = await openUncontrolled({ description: "Choose a cookbook.", actions: <Button>Share</Button> });
    const heading = sheet.querySelector<HTMLElement>('[data-slot="sheet-heading"]')!;
    expect(heading.querySelector('[data-slot="sheet-description"]')?.textContent).toBe("Choose a cookbook.");
    const titleStyle = getComputedStyle(heading.querySelector<HTMLElement>("h2")!);
    expect(titleStyle.overflow).toBe("hidden");
    expect(titleStyle.textOverflow).toBe("ellipsis");
    expect(titleStyle.whiteSpace).toBe("nowrap");
    expect(sheet.querySelector('[data-slot="sheet-actions"]')?.textContent).toContain("Share");
  });

  it("does not render a description when none is supplied", async () => {
    const sheet = await openUncontrolled();
    expect(sheet.querySelector('[data-slot="sheet-description"]')).toBeNull();
  });

  it("keeps the title and description directly in the header when no actions are supplied", async () => {
    const sheet = await openUncontrolled({ description: "Choose a cookbook." });
    const header = sheet.querySelector<HTMLElement>('[data-slot="sheet-header"]')!;
    expect(header.querySelector('[data-slot="sheet-actions"]')).toBeNull();
    expect(header.querySelector('[data-slot="sheet-heading"]')).toBeNull();
    expect(header.querySelector('[data-slot="sheet-title"]')?.parentElement).toBe(header);
    expect(getComputedStyle(header.querySelector<HTMLElement>('[data-slot="sheet-title"]')!).textOverflow).not.toBe("ellipsis");
    expect(header.querySelector('[data-slot="sheet-description"]')?.parentElement).toBe(header);
    expect(header.textContent).toContain("Choose a cookbook.");
  });

  it("shows actions with a hidden title, separately from the footer", async () => {
    const action = vi.fn();
    const sheet = await openUncontrolled({
      hideTitle: true,
      actions: <Button onClick={action}>Share</Button>,
      footer: <Button>Done</Button>,
    });
    expect(sheet.querySelector('[data-slot="sheet-header"]')?.textContent).toContain("Share");
    expect(sheet.querySelector('[data-slot="sheet-description"]')).toBeNull();
    expect(sheet.querySelector("[data-ouro-footer]")?.textContent).toContain("Done");
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    expect(action).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("dialog", { name: "Save to cookbook" })).toBeVisible();
  });

  it.each(["bottom", "top", "left", "right"] as const)("keeps actions clear of close with doubled text on the %s side", async (side) => {
    document.documentElement.style.fontSize = "32px";
    try {
      const sheet = await openUncontrolled({
        side,
        title: "A long title for the sheet",
        actions: <><Button>Share</Button><Button>More options</Button></>,
      });
      const close = sheet.querySelector<HTMLElement>("[data-ouro-sheet-close]")!.getBoundingClientRect();
      const actions = sheet.querySelectorAll<HTMLElement>('[data-slot="sheet-actions"] button');
      expect(actions).toHaveLength(2);
      for (const action of actions) {
        const rect = action.getBoundingClientRect();
        expect(rect.right).toBeLessThanOrEqual(close.left + 0.5);
        expect(rect.left).toBeGreaterThanOrEqual(sheet.getBoundingClientRect().left - 0.5);
      }
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });
});

/**
 * Flicks the sheet by its handle area with exact event timestamps (CDP), so the
 * page measures the velocity the test asks for even on a loaded CI runner.
 */
async function flickSheet(dy: number, durationMs: number) {
  const rect = popup()!.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + 10;
  await commands.flick({ from: [x, y], to: [x, y + dy], steps: 4, durationMs });
}

/** A CSS time ("0.375s", "750ms") in milliseconds. */
const ms = (time: string) => (time.trim().endsWith("ms") ? parseFloat(time) : parseFloat(time) * 1000);

/**
 * Runs a gesture, waits for the sheet to spring back to rest, and returns the longest
 * transform transition the release scheduled, in ms (0 when the sheet never moved). It is read from the transition as it
 * starts (`transitionrun`), not from the wall clock, so a loaded runner cannot change it.
 */
async function springBack(sheet: HTMLElement, gesture: () => Promise<void>): Promise<number> {
  const durations: number[] = [];
  const record = (event: TransitionEvent) => {
    if (event.target !== sheet || event.propertyName !== "transform") return;
    const style = getComputedStyle(sheet);
    const index = style.transitionProperty.split(", ").indexOf("transform");
    durations.push(ms(style.transitionDuration.split(", ")[index]!));
  };
  sheet.addEventListener("transitionrun", record);
  try {
    await gesture();
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  } finally {
    sheet.removeEventListener("transitionrun", record);
  }
  return Math.max(0, ...durations);
}

/** The theme's sheet duration, the longest a release may take (--drawer-swipe-strength is at most 1). */
const springDuration = () => ms(getComputedStyle(document.documentElement).getPropertyValue("--ouro-duration-sheet"));

/** Drags the sheet by its handle area (outside Drawer.Content, so a mouse drag swipes). */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * A finger on the middle of the sheet, as Base UI hears one: its touch events, which follow the pointer events. Its moves come
 * a frame apart and it lifts at once, so how fast it moved when it lifted does not hang on how busy the machine is.
 */
function fingerOn(sheet: HTMLElement, pointerType: "touch" | "mouse" = "touch") {
  const box = sheet.getBoundingClientRect();
  // A mouse drags the sheet by its handle: on the body it selects text.
  const [x, y] = [box.left + box.width / 2, pointerType === "mouse" ? box.top + 10 : box.top + box.height / 2];
  const target = document.elementFromPoint(x, y)!;
  let at = 0;
  // Each press and move, as the sheet reads them: when (the event's own time) and where.
  let moves: { t: number; at: number }[] = [];
  const fire = (type: "down" | "move" | "up") => {
    const point = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y + at };
    const pointer = new PointerEvent(`pointer${type}`, { ...point, pointerId: 9, pointerType, isPrimary: true, button: type === "move" ? -1 : 0, buttons: type === "up" ? 0 : 1 });
    if (type === "down") moves = [];
    if (type !== "up") moves.push({ t: pointer.timeStamp, at });
    target.dispatchEvent(pointer);
    if (pointerType === "mouse") return;
    const touch = new Touch({ identifier: 9, target, clientX: x, clientY: y + at });
    const held = type === "up" ? [] : [touch];
    target.dispatchEvent(new TouchEvent({ down: "touchstart", move: "touchmove", up: "touchend" }[type], { ...point, touches: held, targetTouches: held, changedTouches: [touch] }));
  };
  return {
    /** Presses, then moves `dy` px down in `steps` moves, a frame apart, ending on the final move so an immediate lift stays inside the 100 ms velocity window (#6528). */
    async drag(dy: number, steps: number) {
      fire("down");
      if (steps === 0) {
        await nextFrame();
        return;
      }
      for (let step = 1; step <= steps; step++) {
        await nextFrame();
        at = (dy * step) / steps;
        fire("move");
      }
    },
    /** Waits a frame, then moves to `dy` px below where it pressed so an immediate lift stays inside the 100 ms velocity window. */
    async to(dy: number) {
      await nextFrame();
      at = dy;
      fire("move");
    },
    up: () => fire("up"),
    /** The finger's speed (px/ms) over its last 100 ms of moving, from the events' own times, as the sheet reads it at the lift. */
    speed() {
      const last = moves.at(-1)!;
      const first = moves.find((each) => last.t - each.t <= 100)!;
      return (last.at - first.at) / (last.t - first.t || 1);
    },
  };
}

/**
 * Expects a sheet let go at `letGo` to go on as Ouro's stiffest spring carries it from there to `rest` at the finger's speed.
 * Read on the settle's own clock, not the runner's: a frame of the runner's is as long as its load makes it (#5323). The speed
 * is the events' own (a loaded runner sends them closer together, or further apart), so it is read from them, not assumed
 * (#5631). Read at the settle's first linear() point, which is the spring itself, rounded to four places.
 */
function expectCarried(sheet: HTMLElement, { rest, letGo, speed }: { rest: number; letGo: number; speed: number }) {
  const settle = sheet.getAnimations().at(-1)!;
  const timing = settle.effect!.getTiming();
  expect(String(timing.easing)).toMatch(/^linear\(/);
  settle.pause();
  settle.currentTime = 0;
  expect(Math.abs(sheet.getBoundingClientRect().top - letGo)).toBeLessThan(1);
  const step = Number(timing.duration) / 40;
  settle.currentTime = step;
  const carried = rest + springAt(letGo - rest, 0, speed, step, { response: STIFFEST_RESPONSE }).value;
  expect(Math.abs(sheet.getBoundingClientRect().top - carried)).toBeLessThan(0.5);
  settle.play();
}

async function dragSheet(dy: number, { durationMs = 600, steps = 12, hold = false } = {}) {
  const rect = popup()!.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + 10;
  await commands.drag({ from: [x, y], to: [x, y + dy], steps, durationMs, hold });
}

describe("opening and closing", () => {
  it("opens from the trigger as a dialog named by the title", async () => {
    await render(
      <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
        <Body />
      </Sheet>,
    );
    expect(popup()).toBeNull();
    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Save to cookbook" })).toBeVisible();
    expect(popup()!.getAttribute("role")).toBe("dialog");
  });

  it("hands a scroller inside it the popover fill its own surface is painted with (ourostack/ouro-ui#2891)", async () => {
    document.documentElement.style.setProperty("--popover", "rgb(250, 240, 250)");
    try {
      await render(
        <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
          <Body />
        </Sheet>,
      );
      await userEvent.click(trigger());
      await expect.element(page.getByRole("dialog", { name: "Save to cookbook" })).toBeVisible();
      expect(getComputedStyle(popup()!).getPropertyValue("--ouro-scroller-surface").trim()).toBe("rgb(250, 240, 250)");
    } finally {
      document.documentElement.style.removeProperty("--popover");
    }
  });

  it("is modal to assistive technology: aria-modal, with the page behind hidden", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Behind";
    document.body.append(outside);
    try {
      await render(
        <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
          <Body />
        </Sheet>,
      );
      await userEvent.click(trigger());
      await expect.element(page.getByRole("dialog", { name: "Save to cookbook" })).toBeVisible();
      expect(popup()!.getAttribute("aria-modal")).toBe("true");
      expect(outside.closest('[aria-hidden="true"]')).not.toBeNull();
    } finally {
      outside.remove();
    }
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    await openUncontrolled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
  });

  it("sits at the bottom edge, fits its content and keeps clear of the top", async () => {
    const sheet = await openUncontrolled();
    expect(isIdentity(sheet)).toBe(true);
    const rect = sheet.getBoundingClientRect();
    expect(Math.round(rect.bottom)).toBe(innerHeight);
    expect(rect.width).toBe(innerWidth);
    expect(rect.height).toBeLessThan(innerHeight / 2);
    expect(getComputedStyle(sheet).maxHeight).toBe(`${innerHeight - 32}px`);
  });

  it("squares the corners of a side sheet docked full height, and keeps a bottom sheet's rounded top corners", async () => {
    for (const side of ["left", "right"] as const) {
      const docked = await openUncontrolled({ side });
      expect(Math.round(docked.getBoundingClientRect().height), side).toBe(innerHeight);
      const style = getComputedStyle(docked);
      for (const radius of [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]) {
        expect(radius, side).toBe("0px");
      }
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      for (const node of mounted) node.remove();
      mounted = [];
    }
    const style = getComputedStyle(await openUncontrolled());
    expect(parseFloat(style.borderTopLeftRadius)).toBeGreaterThan(0);
    expect(parseFloat(style.borderTopRightRadius)).toBeGreaterThan(0);
    expect(style.borderBottomLeftRadius).toBe("0px");
  });

  it("stays on the bottom edge after something scrolls a control into view while the sheet is off it", async () => {
    // Scrolling a control into view while the sheet sits lower than its resting place (as it
    // does while it enters) must not scroll the full-screen viewport: the offset would stay
    // once the sheet came to rest, and the sheet would float mid-screen above a blank strip.
    const sheet = await openUncontrolled();
    sheet.style.translate = "0 400px";
    page.getByRole("textbox", { name: "Note" }).element().scrollIntoView({ block: "center" });
    sheet.style.translate = "";
    expect(viewport()!.scrollTop).toBe(0);
    expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(innerHeight);
  });

  it("is controlled with open and onOpenChange", async () => {
    const onOpenChange = vi.fn();
    function Controlled() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Edit</Button>
          <Sheet
            title="Edit recipe"
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
              setOpen(next);
            }}
          >
            <Body />
          </Sheet>
        </>
      );
    }
    await render(<Controlled />);
    await userEvent.click(trigger());
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes from an outside press on the backdrop area", async () => {
    await openUncontrolled();
    await userEvent.click(document.body, { position: { x: 20, y: 20 } });
    await expect.poll(() => popup()).toBeNull();
  });

  it("marks the popup, backdrop and viewport with data-ouro, and the portal isolates its stacking", async () => {
    const sheet = await openUncontrolled();
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(backdrop()).not.toBeNull();
    expect(viewport()).not.toBeNull();
    const portal = document.querySelector<HTMLElement>('[data-ouro="sheet-portal"]')!;
    expect(getComputedStyle(portal).isolation).toBe("isolate");
  });

  it("renders on the server without throwing or rendering the popup", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <Sheet title="Save" trigger={<Button>Save</Button>}>
        Body
      </Sheet>,
    );
    expect(html).toContain("Save");
    expect(html).not.toContain('data-ouro="sheet"');
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Sheet stacking above the app's fixed bars", () => {
  /** The app's `--ouro-layer`: 50 from ouro-base, unless the app raised it. */
  const layer = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer"));
  /** A fixed, full-screen app layer at the given z-index, like a tab bar or a header. */
  function appBar(zIndex: number): HTMLElement {
    const bar = document.createElement("div");
    Object.assign(bar.style, { position: "fixed", inset: "0", zIndex: String(zIndex) });
    document.body.append(bar);
    mounted.push(bar);
    return bar;
  }
  /** Whether the popup is what a press at its center lands on. */
  const onTop = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  };
  const portal = () => document.querySelector<HTMLElement>('[data-ouro="sheet-portal"]')!;

  it("puts the portal on the --ouro-layer level, as its own stacking context", async () => {
    await render(
      <Sheet title="Save to cookbook" open onOpenChange={() => {}}>
        <Body />
      </Sheet>,
    );
    await settled();
    const style = getComputedStyle(portal());
    expect(style.position).toBe("relative");
    expect(layer()).toBeGreaterThanOrEqual(50);
    expect(style.zIndex).toBe(String(layer()));
    expect(style.isolation).toBe("isolate");
  });

  it("stays above a fixed app bar at the same level: a tie, which the portal wins as the last child of body", async () => {
    appBar(layer());
    await render(
      <Sheet title="Save to cookbook" open onOpenChange={() => {}}>
        <Body />
      </Sheet>,
    );
    await settled();
    expect(document.body.lastElementChild).toBe(portal());
    expect(onTop(popup()!)).toBe(true);
  });

  // WebKit restyles all of an app that stops or starts being the last child of body (#2742).
  it("keeps an empty last element in body while closed, and none when it renders into a container", async () => {
    const ends = () => document.querySelectorAll("body > template").length;
    document.querySelector("body > template")?.remove();
    const { host } = await render(
      <SheetRoot>
        <SheetPortal container={document.body.appendChild(document.createElement("div"))}><Body /></SheetPortal>
      </SheetRoot>,
    );
    mounted.push(document.body.lastElementChild as HTMLElement);
    expect(ends()).toBe(0);
    const closed = await render(
      <SheetRoot>
        <SheetPortal><Body /></SheetPortal>
      </SheetRoot>,
    );
    expect(ends()).toBe(1);
    for (const app of [host, closed.host]) expect(app.matches(":last-child")).toBe(false);
  });

  it("stays above a fixed app bar added after it when the app raises --ouro-layer past the bar", async () => {
    const bar = layer();
    document.documentElement.style.setProperty("--ouro-layer", String(bar + 10));
    try {
      await render(
      <Sheet title="Save to cookbook" open onOpenChange={() => {}}>
        <Body />
      </Sheet>,
    );
      await settled();
      // After the portal in the DOM, so at an equal level the bar would cover it.
      appBar(bar);
      expect(getComputedStyle(portal()).zIndex).toBe(String(bar + 10));
      expect(onTop(popup()!)).toBe(true);
    } finally {
      document.documentElement.style.removeProperty("--ouro-layer");
    }
  });
});

describe("footer", () => {
  it("renders footer as the actions row after the body, and closes from an action wrapped in SheetClose", async () => {
    const element = await openUncontrolled({
      footer: (
        <>
          <Button variant="soft">Send to a friend</Button>
          <SheetClose render={<Button>Copy link</Button>} />
        </>
      ),
    });
    const footer = element.querySelector<HTMLElement>("[data-ouro-footer]")!;
    expect(footer).not.toBeNull();
    expect(footer.textContent).toBe("Send to a friend" + "Copy link");
    // After the body, before the hidden close button.
    expect(element.querySelector("[data-ouro-sheet-content]")!.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Stacked full width on a phone.
    const buttons = [...footer.querySelectorAll<HTMLElement>('[data-ouro="button"]')];
    expect(buttons.map((button) => Math.round(button.getBoundingClientRect().width))).toEqual(
      buttons.map(() => Math.round(footer.getBoundingClientRect().width - parseFloat(getComputedStyle(footer).paddingLeft) - parseFloat(getComputedStyle(footer).paddingRight))),
    );
    await userEvent.click(page.getByRole("button", { name: "Copy link" }));
    await expect.poll(() => popup()).toBeNull();
  });

  it("renders no actions row without footer", async () => {
    const element = await openUncontrolled();
    expect(element.querySelector("[data-ouro-footer]")).toBeNull();
  });
});

describe("title and description", () => {
  it("hides the title visually with hideTitle and keeps it as the accessible name", async () => {
    await openUncontrolled({ hideTitle: true });
    await expect.element(page.getByRole("dialog", { name: "Save to cookbook" })).toBeVisible();
    const title = document.querySelector<HTMLElement>("[data-ouro-sheet-title]")!;
    const rect = title.getBoundingClientRect();
    expect(rect.width).toBeLessThanOrEqual(1);
    expect(rect.height).toBeLessThanOrEqual(1);
  });

  it("shows a visible title and describes the dialog with description", async () => {
    await openUncontrolled({ description: "Pick where it goes." });
    const title = document.querySelector<HTMLElement>("[data-ouro-sheet-title]")!;
    expect(title.getBoundingClientRect().height).toBeGreaterThan(10);
    const describedBy = popup()!.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)!.textContent).toBe("Pick where it goes.");
  });
});

describe("feel", () => {
  it("fades the backdrop with --drawer-swipe-progress up to --ouro-backdrop-max", async () => {
    await openUncontrolled();
    const layer = backdrop()!;
    await expect.poll(() => Number(getComputedStyle(layer).opacity)).toBeCloseTo(0.4, 2);
    layer.style.transition = "none";
    layer.style.setProperty("--drawer-swipe-progress", "0.5");
    expect(Number(getComputedStyle(layer).opacity)).toBeCloseTo(0.2, 2);
  });

  it("releases on the drawer curve over the sheet duration, scaled by --drawer-swipe-strength", async () => {
    const sheet = await openUncontrolled();
    const style = getComputedStyle(sheet);
    const index = style.transitionProperty.split(", ").indexOf("transform");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(style.transitionDuration.split(", ")[index]).toBe("0.5s");
    // The curve has no overshoot: a sheet that is let go comes to rest without a bounce.
    expect(style.transitionTimingFunction).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    sheet.style.setProperty("--drawer-swipe-strength", "0.5");
    const scaled = getComputedStyle(sheet);
    expect(scaled.transitionDuration.split(", ")[index]).toBe("0.25s");
  });

  it("fades the backdrop in step with the sheet: the same duration and curve", async () => {
    await openUncontrolled();
    const style = getComputedStyle(backdrop()!);
    expect(style.transitionProperty).toBe("opacity");
    expect(style.transitionDuration).toBe("0.5s");
    expect(style.transitionTimingFunction).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
  });

  it("keeps the variables a drag rewrites out of the sheet's content", async () => {
    const sheet = await openUncontrolled();
    const inside = sheet.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    sheet.style.setProperty("--drawer-swipe-movement-y", "40px");
    expect(getComputedStyle(sheet).getPropertyValue("--ouro-sheet-y")).toBe("40px");
    // Not inherited: the content's value is the registered initial one, so a drag frame restyles the sheet alone.
    for (const name of ["--ouro-sheet-y", "--ouro-sheet-x", "--ouro-sheet-grab"]) {
      expect(getComputedStyle(inside).getPropertyValue(name), name).toBe("0px");
    }
    expect(getComputedStyle(inside).getPropertyValue("--ouro-sheet-transform")).toBe("");
  });

  it("SheetFrame tells onOpenChangeComplete once an open and a close have finished", async () => {
    const complete = vi.fn();
    const frame = (open: boolean) => (
      <SheetFrame title="Filters" closeLabel="Close" side="left" open={open} onOpenChange={() => {}} onOpenChangeComplete={complete}>
        <p>Body</p>
      </SheetFrame>
    );
    const { rerender } = await render(frame(true));
    await expect.poll(() => complete.mock.calls).toEqual([[true]]);
    await rerender(frame(false));
    await expect.poll(() => complete.mock.calls).toEqual([[true], [false]]);
  });

  it("registers its own variables and Base UI's drawer ones, each with its syntax and starting value, none inherited", () => {
    const register = vi.spyOn(CSS, "registerProperty").mockImplementation(() => undefined);
    registerSheetProperties();
    const length = (name: string) => ({ name, syntax: "<length>", inherits: false, initialValue: "0px" });
    expect(register.mock.calls.map(([definition]) => definition)).toEqual([
      length("--ouro-sheet-x"),
      length("--ouro-sheet-y"),
      length("--ouro-sheet-grab"),
      { name: "--ouro-sheet-transform", syntax: "*", inherits: false },
      length("--drawer-swipe-movement-x"),
      length("--drawer-swipe-movement-y"),
      length("--drawer-snap-point-offset"),
      { name: "--drawer-swipe-progress", syntax: "<number>", inherits: false, initialValue: "0" },
      { name: "--drawer-swipe-strength", syntax: "<number>", inherits: false, initialValue: "1" },
      { name: "--drawer-frontmost-height", syntax: "*", inherits: false },
    ]);
  });

  it("registers its variables once: a second copy of the module finds them registered and does nothing", () => {
    expect(() => registerSheetProperties()).not.toThrow();
  });

  it("pads a sheet at a lower snap point by the part below the screen, and holds that padding through a drag", async () => {
    const sheet = await openUncontrolled({ snapPoints: [0.5, 1] });
    const offset = Number.parseFloat(getComputedStyle(sheet).getPropertyValue("--drawer-snap-point-offset"));
    expect(offset).toBeGreaterThan(100);
    const padding = Number.parseFloat(getComputedStyle(sheet).paddingBottom);
    expect(padding).toBeGreaterThanOrEqual(offset);
    // A drag moves the sheet, not its layout: the padding follows the snap point, never the finger.
    sheet.style.setProperty("--drawer-swipe-movement-y", "60px");
    expect(Number.parseFloat(getComputedStyle(sheet).paddingBottom)).toBe(padding);
  });

  it("drops transform motion under reduced motion and keeps an opacity fade", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await render(
      <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
        <Body />
      </Sheet>,
    );
    await userEvent.click(trigger());
    await expect.poll(() => popup()).not.toBeNull();
    const style = getComputedStyle(popup()!);
    const properties = style.transitionProperty.split(", ");
    const durations = style.transitionDuration.split(", ");
    expect(durations[properties.indexOf("transform")]).toBe("0s");
    expect(durations[properties.indexOf("opacity")]).not.toBe("0s");
  });

  it("opens without restyling its content for Base UI's variables: the keyboard inset is already 0px above the viewport, and the frontmost height is not inherited", async () => {
    const sheet = await openUncontrolled();
    expect(getComputedStyle(viewport()!.parentElement!).getPropertyValue("--drawer-keyboard-inset").trim()).toBe("0px");
    sheet.style.setProperty("--drawer-frontmost-height", "844px");
    const inside = sheet.querySelector<HTMLElement>("[data-ouro-sheet-close]")!;
    expect(getComputedStyle(inside).getPropertyValue("--drawer-frontmost-height")).toBe("");
  });

  it("pads the popup bottom by var(--drawer-keyboard-inset, 0px) so the keyboard never covers inputs", async () => {
    expect(pageCss()).toMatch(/var\(--drawer-keyboard-inset, ?0px\)/);
    const sheet = await openUncontrolled();
    const before = Number.parseFloat(getComputedStyle(sheet).paddingBottom);
    viewport()!.style.setProperty("--drawer-keyboard-inset", "300px");
    expect(Number.parseFloat(getComputedStyle(sheet).paddingBottom)).toBe(before + 300);
  });

  it("opens at the first snap point, as a fraction of the viewport", async () => {
    const sheet = await openUncontrolled({ snapPoints: [0.5, 1] });
    expect(sheet.hasAttribute("data-snap-points")).toBe(true);
    expect(Math.abs(innerHeight - sheet.getBoundingClientRect().top - innerHeight / 2)).toBeLessThanOrEqual(2);
  });

  it("rests at the snap point its caller holds, not the first one, and moves when the caller changes it, with no warning", async () => {
    await render(<HeldSheet snapPoints={[0.5, 1]} snapPoint={1} />);
    await settled();
    // Uncontrolled, this sheet would rest at its first snap point, half the viewport.
    expect(innerHeight - popup()!.getBoundingClientRect().top).toBeGreaterThan(innerHeight * 0.9);
    await act(async () => roots.at(-1)!.render(<HeldSheet snapPoints={[0.5, 1]} snapPoint={0.5} />));
    await settled();
    expect(Math.abs(innerHeight - popup()!.getBoundingClientRect().top - innerHeight / 2)).toBeLessThanOrEqual(2);
  });

  it("gives a top sheet with snap points the full height less the gap, and fits a top sheet without them", async () => {
    const fitted = await openUncontrolled({ side: "top" });
    const fittedHeight = fitted.getBoundingClientRect().height;
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    const snapped = await openUncontrolled({ side: "top", snapPoints: [0.5, 1] });
    expect(snapped.getBoundingClientRect().height).toBeGreaterThan(fittedHeight);
    // --ouro-sheet-gap is 2rem.
    expect(Math.abs(snapped.getBoundingClientRect().height - (innerHeight - 32))).toBeLessThanOrEqual(2);
  });
});

describe("dragging (Chromium)", () => {
  chromiumOnly("closes after a drag down past 60% of the sheet's height", async () => {
    const sheet = await openUncontrolled();
    await dragSheet(sheet.offsetHeight * 0.6, { durationMs: 600, steps: 12 });
    await expect.poll(() => popup()).toBeNull();
  });

  chromiumOnly("springs back after a 10% drag and settles at identity within the theme spring", async () => {
    const sheet = await openUncontrolled();
    const duration = await springBack(sheet, async () => {
      await dragSheet(sheet.offsetHeight * 0.1, { durationMs: 400, steps: 8 });
      expect(popup()).toBe(sheet);
    });
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(springDuration());
  });

  chromiumOnly("keeps going the way it was dragged when let go short of closing, before it springs back to rest", async () => {
    const sheet = await openUncontrolled();
    const rest = sheet.getBoundingClientRect().top;
    const finger = fingerOn(sheet);
    // A tenth of the sheet's height down, a move a frame, and let go mid-move.
    await finger.drag(sheet.offsetHeight * 0.1, 6);
    const letGo = sheet.getBoundingClientRect().top;
    finger.up();
    await nextFrame();
    expect(popup()).toBe(sheet);
    // It goes on at the speed it had, rather than turning back at once.
    expectCarried(sheet, { rest, letGo, speed: finger.speed() });
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("keeps going the way a finger flicked it, though a touch's release reads the layout first", async () => {
    const sheet = await openUncontrolled();
    const rest = sheet.getBoundingClientRect().top;
    const finger = fingerOn(sheet);
    await finger.drag(24, 3);
    const letGo = sheet.getBoundingClientRect().top;
    finger.up();
    await nextFrame();
    expect(popup()).toBe(sheet);
    // At the finger's speed: not turning back, and not flung off.
    expectCarried(sheet, { rest, letGo, speed: finger.speed() });
    // On a spring, which takes the time it takes to rest: longer than a fixed tenth of a second.
    expect(Number(sheet.getAnimations().at(-1)!.effect!.getTiming().duration)).toBeGreaterThan(300);
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("leaves a release from a still finger, and a dismiss, on Base UI's own timing, after a flick it carried", async () => {
    const sheet = await openUncontrolled();
    const easing = () => String(sheet.getAnimations()[0]?.effect?.getTiming().easing);
    const flick = fingerOn(sheet);
    await flick.drag(24, 3);
    flick.up();
    await nextFrame();
    expect(easing()).toMatch(/^linear\(/);
    await expect.poll(() => isIdentity(sheet)).toBe(true);
    // Held still before it lifts: the settle is the theme's.
    const still = fingerOn(sheet);
    await still.drag(40, 4);
    await new Promise((done) => setTimeout(done, 150));
    still.up();
    await nextFrame();
    expect(easing()).not.toMatch(/^linear\(/);
    await expect.poll(() => isIdentity(sheet)).toBe(true);
    // Base UI measures from the first move. Four of five steps carry the sheet past halfway
    // even when the frames are too far apart for a flick to dismiss it (#7052).
    const height = sheet.offsetHeight;
    const away = fingerOn(sheet);
    await away.drag(height * 0.7, 5);
    const distance = translation(sheet).y;
    away.up();
    expect(distance).toBeGreaterThan(height / 2);
    await nextFrame();
    expect(sheet.hasAttribute("data-ending-style")).toBe(true);
    expect(easing()).not.toMatch(/^linear\(/);
    await expect.poll(() => popup()).toBeNull();
  });

  chromiumOnly("settles a sheet moved once after a long hold on the carried spring, from a standstill", async () => {
    const sheet = await openUncontrolled();
    const finger = fingerOn(sheet);
    await finger.drag(16, 2);
    // Held still past the window a release's speed is read over, then one move and the lift.
    await new Promise((done) => setTimeout(done, 150));
    await finger.to(24);
    finger.up();
    await nextFrame();
    expect(String(sheet.getAnimations()[0]?.effect?.getTiming().easing)).toMatch(/^linear\(/);
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("leaves an animation the app paused on the sheet paused through a press", async () => {
    const sheet = await openUncontrolled();
    const held = sheet.animate([{ opacity: 1 }, { opacity: 0.99 }], { duration: 60_000 });
    held.pause();
    // One running beside it, so the press measures and holds what is moving.
    const moving = sheet.animate([{ opacity: 1 }, { opacity: 0.98 }], { duration: 60_000 });
    try {
      const finger = fingerOn(sheet);
      await finger.drag(0, 0);
      expect(moving.playState).toBe("paused");
      finger.up();
      expect(moving.playState).toBe("running");
      expect(held.playState).toBe("paused");
    } finally {
      held.cancel();
      moving.cancel();
    }
  });

  chromiumOnly("keeps going the way a mouse flicked it", async () => {
    const sheet = await openUncontrolled();
    const rest = sheet.getBoundingClientRect().top;
    const mouse = fingerOn(sheet, "mouse");
    await mouse.drag(24, 3);
    const letGo = sheet.getBoundingClientRect().top;
    mouse.up();
    await nextFrame();
    expect(popup()).toBe(sheet);
    expectCarried(sheet, { rest, letGo, speed: mouse.speed() });
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("keeps the speed of the finger's last moves, not of the whole drag, when it held still first", async () => {
    const sheet = await openUncontrolled();
    const rest = sheet.getBoundingClientRect().top;
    const finger = fingerOn(sheet);
    await finger.drag(8, 1);
    // Held still a while, then flicked: over the whole drag the speed is a crawl.
    await new Promise((done) => setTimeout(done, 400));
    for (const dy of [16, 24, 32]) await finger.to(dy);
    const letGo = sheet.getBoundingClientRect().top;
    finger.up();
    await nextFrame();
    expect(popup()).toBe(sheet);
    expectCarried(sheet, { rest, letGo, speed: finger.speed() });
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("lets a settle that a finger catches and drags stay gone: the next release settles from where that finger let go", async () => {
    const sheet = await openUncontrolled();
    const rest = sheet.getBoundingClientRect().top;
    // A long settle from a standstill, so the next press lands while it runs.
    document.documentElement.style.setProperty("--ouro-duration-sheet", "20s");
    try {
      const first = fingerOn(sheet);
      await first.drag(100, 4);
      await new Promise((done) => setTimeout(done, 150));
      first.up();
      await expect.poll(() => sheet.getAnimations().length).toBeGreaterThan(0);
      // Caught: the press holds the settle, and the drag that follows ends it.
      const second = fingerOn(sheet);
      await second.drag(24, 3);
      const letGo = sheet.getBoundingClientRect().top;
      second.up();
      await nextFrame();
      // It starts where the finger let go, not where the caught settle was headed.
      expectCarried(sheet, { rest, letGo, speed: second.speed() });
    } finally {
      document.documentElement.style.removeProperty("--ouro-duration-sheet");
    }
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("hears a finger's press that Base UI stops at the document, and measures the settle under it", async () => {
    const sheet = await openUncontrolled();
    document.documentElement.style.setProperty("--ouro-duration-sheet", "20s");
    // Base UI begins a touch drag from a listener on the document that stops the event there.
    const stop = (event: Event) => event.stopPropagation();
    document.addEventListener("pointerdown", stop);
    try {
      const first = fingerOn(sheet);
      await first.drag(100, 4);
      await new Promise((done) => setTimeout(done, 150));
      first.up();
      await expect.poll(() => sheet.getAnimations().length).toBeGreaterThan(0);
      // The press measures where the settling sheet shows, so Base UI's drag starts from there.
      const finger = fingerOn(sheet);
      await finger.drag(0, 0);
      expect(parseFloat(sheet.style.getPropertyValue("--ouro-sheet-grab"))).toBeGreaterThan(10);
      finger.up();
    } finally {
      document.removeEventListener("pointerdown", stop);
      document.documentElement.style.removeProperty("--ouro-duration-sheet");
    }
  });

  chromiumOnly("takes its window listeners away with the sheet, as it added them", async () => {
    const added: string[] = [];
    const removed: string[] = [];
    const key = (type: string, options?: boolean | EventListenerOptions) => `${type} ${typeof options === "object" ? options.capture : options}`;
    const watch = [vi.spyOn(window, "addEventListener"), vi.spyOn(window, "removeEventListener")];
    watch[0]!.mockImplementation(function (this: Window, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if (type.startsWith("pointer")) added.push(key(type, options));
      return EventTarget.prototype.addEventListener.call(this, type, listener, options);
    });
    watch[1]!.mockImplementation(function (this: Window, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
      if (type.startsWith("pointer")) removed.push(key(type, options));
      return EventTarget.prototype.removeEventListener.call(this, type, listener, options);
    });
    try {
      await openUncontrolled();
      expect(added.filter((entry) => entry.endsWith("true")).length).toBeGreaterThan(0);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => popup()).toBeNull();
      expect([...removed].sort()).toEqual([...added].sort());
    } finally {
      for (const spy of watch) spy.mockRestore();
    }
  });

  chromiumOnly("lets go of a sheet dragged back to where it rests as Base UI does, with no settle to carry", async () => {
    const sheet = await openUncontrolled();
    const finger = fingerOn(sheet);
    // Down and back up: Base UI follows from the first move, so the sheet is at rest as the finger lifts, still moving.
    await finger.drag(24, 3);
    await finger.to(16);
    await finger.to(8);
    expect(isIdentity(sheet)).toBe(true);
    finger.up();
    await nextFrame();
    expect(popup()).toBe(sheet);
    expect(isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("holds a settling sheet where it shows under a press on its body, and lets it settle on when the press lifts", async () => {
    const sheet = await openUncontrolled();
    await dragSheet(sheet.offsetHeight * 0.1, { durationMs: 400, steps: 8 });
    await commands.pointerPress({ selector: "[data-ouro-sheet-content]", action: "down" });
    try {
      // animation.pause() stays pending until the compositor commits the pause; read caught once every animation is ready.
      await Promise.all(sheet.getAnimations().map((animation) => animation.ready));
      const caught = sheet.getBoundingClientRect().top;
      for (let frame = 0; frame < 3; frame++) await new Promise((done) => requestAnimationFrame(done));
      expect(sheet.getBoundingClientRect().top).toBe(caught);
    } finally {
      await commands.pointerPress({ action: "up" });
    }
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("dismisses on a quick flick even over a short distance", async () => {
    const sheet = await openUncontrolled();
    await flickSheet(sheet.offsetHeight * 0.2, 40);
    await expect.poll(() => popup()).toBeNull();
  });

  chromiumOnly("springs back from the same distance moved slowly (the flick test's control)", async () => {
    const sheet = await openUncontrolled();
    const duration = await springBack(sheet, async () => {
      await flickSheet(sheet.offsetHeight * 0.2, 400);
      expect(popup()).toBe(sheet);
    });
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(springDuration());
    expect(popup()).toBe(sheet);
  });

  // One test per pull: each is a real mouse drag, and Vitest's Node process can stall for seconds while it
  // transforms a large module graph for another file (#1481). Six drags in one test's time limit left no room for that.
  for (const pull of [1, 2, 5, 12, 40, 80]) {
    chromiumOnly(`never moves the sheet further than the finger when pulled ${pull}px past the edge`, async () => {
      const sheet = await openUncontrolled();
      let lift = 0;
      // The sheet is taken where it stands, which may be a fraction of a pixel short of rest.
      const from = translation(sheet).y;
      const duration = await springBack(sheet, async () => {
        await dragSheet(-pull, { durationMs: 200, steps: Math.max(2, Math.min(pull, 10)), hold: true });
        lift = from - translation(sheet).y;
        await commands.pointerPress({ action: "up" });
      });
      expect(lift, `lift for a ${pull}px pull`).toBeLessThanOrEqual(pull + 0.01);
      expect(duration, `release after a ${pull}px pull`).toBeLessThanOrEqual(springDuration());
    });
  }

  chromiumOnly("fades the backdrop out quickly when a flick dismisses the sheet", async () => {
    const sheet = await openUncontrolled();
    const layer = backdrop()!;
    const durations: string[] = [];
    const observer = new MutationObserver(() => {
      if (layer.hasAttribute("data-swipe-dismiss") && layer.hasAttribute("data-ending-style")) {
        durations.push(getComputedStyle(layer).transitionDuration);
      }
    });
    observer.observe(layer, { attributes: true });
    await flickSheet(sheet.offsetHeight * 0.2, 40);
    await expect.poll(() => popup()).toBeNull();
    observer.disconnect();
    expect(durations.length).toBeGreaterThan(0);
    expect(durations.at(-1)).toBe("0.15s");
  });

  chromiumOnly("keeps Tab inside the sheet, wrapping from the last control to the first", async () => {
    await render(
      <Sheet title="Pick" trigger={<Button>Open</Button>}>
        <Button>First</Button>
        <Button>Second</Button>
      </Sheet>,
    );
    await userEvent.click(trigger());
    await settled();
    const sheet = popup()!;
    const seen: string[] = [];
    for (const name of ["First", "Second", "Close", "First"]) {
      await pressTab();
      await expect.poll(() => document.activeElement?.textContent).toBe(name);
      expect(sheet.contains(document.activeElement)).toBe(true);
      seen.push(document.activeElement!.textContent ?? "");
    }
    // Close is the last control; Tab from it wraps back to the first.
    // A mouse open focuses the popup itself, so Tab starts at the first control.
    expect(seen).toEqual(["First", "Second", "Close", "First"]);
  });

  chromiumOnly("stretches when pulled past the open edge, with the bleed filling the gap", async () => {
    const sheet = await openUncontrolled();
    let lift = 0;
    const duration = await springBack(sheet, async () => {
      await dragSheet(-80, { durationMs: 400, steps: 8, hold: true });
      lift = -translation(sheet).y;
      await commands.pointerPress({ action: "up" });
    });
    expect(lift).toBeGreaterThanOrEqual(24);
    expect(lift).toBeLessThan(80);
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(springDuration());
  });

  chromiumOnly("lightens the backdrop in step with a drag down", async () => {
    const sheet = await openUncontrolled();
    const layer = backdrop()!;
    await expect.poll(() => Number(getComputedStyle(layer).opacity)).toBeCloseTo(0.4, 2);
    await dragSheet(sheet.offsetHeight * 0.4, { durationMs: 800, steps: 16, hold: true });
    const progress = Number(layer.style.getPropertyValue("--drawer-swipe-progress"));
    const opacity = Number(getComputedStyle(layer).opacity);
    await commands.pointerPress({ action: "up" });
    expect(progress).toBeGreaterThan(0.2);
    expect(opacity).toBeCloseTo(0.4 * (1 - progress), 2);
  });

  chromiumOnly("stays under the mouse when it is caught on its way back to rest, and follows from there", async () => {
    const sheet = await openUncontrolled();
    // A long settle, stopped part-way: the sheet stands off its rest position, as it does for a moment after any release. The
    // mouse holds still before it lifts, so the settle is the theme's, from a standstill, not a release carried at its speed.
    document.documentElement.style.setProperty("--ouro-duration-sheet", "20s");
    try {
      await dragSheet(100, { durationMs: 600, steps: 12, hold: true });
      await new Promise((done) => setTimeout(done, 150));
      await commands.pointerPress({ action: "up" });
      await expect.poll(() => getAnimations(sheet)).toBeGreaterThan(0);
      for (const animation of sheet.getAnimations()) animation.pause();
      const frozen = translation(sheet).y;
      expect(frozen).toBeGreaterThan(40);
      // Base UI measures from the first of the four moves, so the sheet moves 30px of the 40.
      await dragSheet(40, { durationMs: 200, steps: 4, hold: true });
      expect(sheet.hasAttribute("data-swiping")).toBe(true);
      expect(Math.abs(translation(sheet).y - (frozen + 30))).toBeLessThan(1);
    } finally {
      document.documentElement.style.removeProperty("--ouro-duration-sheet");
      await commands.pointerPress({ action: "up" });
    }
    await expect.poll(() => isIdentity(sheet)).toBe(true);
  });

  chromiumOnly("reopens fully after a partial drag, release and Escape (review focus 3)", async () => {
    const sheet = await openUncontrolled();
    const openTop = sheet.getBoundingClientRect().top;
    await dragSheet(sheet.offsetHeight * 0.3, { durationMs: 900, steps: 18 });
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await userEvent.click(trigger());
    await settled();
    const reopened = popup()!;
    expect(isIdentity(reopened)).toBe(true);
    expect(reopened.style.transform).toBe("");
    expect(Math.round(reopened.getBoundingClientRect().top)).toBe(Math.round(openTop));
  });
});

describe("sides", () => {
  for (const direction of ["ltr", "rtl"]) {
    it.each([
      ["top", (r: DOMRect) => Math.round(r.top) === 0 && Math.round(r.width) === innerWidth],
      ["left", (r: DOMRect) => Math.round(r.left) === 0 && Math.round(r.height) === innerHeight],
      ["right", (r: DOMRect) => Math.round(r.right) === innerWidth && Math.round(r.height) === innerHeight],
    ] as const)(`slides in from the %s edge in ${direction}`, async (side, atEdge) => {
      const previous = document.documentElement.getAttribute("dir");
      document.documentElement.dir = direction;
      try {
        const sheet = await openUncontrolled({ side });
        expect(sheet.getAttribute("data-side")).toBe(side);
        expect(atEdge(sheet.getBoundingClientRect())).toBe(true);
        expect(sheet.getBoundingClientRect().width).toBeLessThanOrEqual(innerWidth);
      } finally {
        if (previous === null) document.documentElement.removeAttribute("dir");
        else document.documentElement.setAttribute("dir", previous);
      }
    });
  }
});

describe("close control", () => {
  it("shows a Close icon button in the top corner without focus, last in the sheet, that closes it", async () => {
    await render(
      <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
        <Button>Weeknight dinners</Button>
      </Sheet>,
    );
    await userEvent.click(trigger());
    await settled();
    const close = page.getByRole("dialog").getByRole("button", { name: "Close" });
    const element = close.element() as HTMLElement;
    const focusable = popup()!.querySelectorAll("button, [href], input, [tabindex]:not([tabindex='-1'])");
    expect(focusable[focusable.length - 1]).toBe(element);
    // In view with no focus on it: a mouse user sees how to close the sheet.
    expect(element.matches(":focus")).toBe(false);
    expect(element.checkVisibility({ opacityProperty: true, visibilityProperty: true })).toBe(true);
    const [box, sheet] = [element.getBoundingClientRect(), popup()!.getBoundingClientRect()];
    expect(box.width).toBeGreaterThanOrEqual(32);
    expect(box.height).toBeGreaterThanOrEqual(32);
    expect(Math.round(sheet.right - box.right)).toBe(12);
    expect(element.querySelector("svg")).not.toBeNull();
    // The title keeps clear of it.
    const title = popup()!.querySelector("h2")!.getBoundingClientRect();
    expect(title.right).toBeLessThanOrEqual(box.left);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement!.textContent).toBe("Weeknight dinners");
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(element);
    await userEvent.click(close);
    await expect.poll(() => popup()).toBeNull();
  });

  it.each([["left", "0.2s"], ["right", "0.2s"], ["bottom", "0.5s"], ["top", "0.5s"]] as const)("slides in from the %s over %s: a side sheet takes the column motion, a bottom or top sheet the sheet's", async (side, duration) => {
    await render(<Sheet title="Filters" side={side} open onOpenChange={() => {}}>Body</Sheet>);
    await settled();
    expect(ms(getComputedStyle(popup()!).transitionDuration.split(",")[0]!)).toBe(ms(duration));
  });

  it("follows a side that changes while open, through the memoized context", async () => {
    const { rerender } = await render(<Sheet title="Filters" side="bottom" open onOpenChange={() => {}}>Body</Sheet>);
    await settled();
    expect(popup()!.getAttribute("data-side")).toBe("bottom");
    await rerender(<Sheet title="Filters" side="right" open onOpenChange={() => {}}>Body</Sheet>);
    expect(popup()!.getAttribute("data-side")).toBe("right");
  });

  it.each(["bottom", "top", "left", "right"] as const)("puts the Close button level with the title from the %s, and at the top corner with the title hidden", async (side) => {
    const { rerender } = await render(<Sheet title="Filters" side={side} open onOpenChange={() => {}}>Body</Sheet>);
    await settled();
    const middle = (box: DOMRect) => box.top + box.height / 2;
    const close = () => popup()!.querySelector<HTMLElement>("[data-ouro-sheet-close]")!.getBoundingClientRect();
    const titleMiddle = () => {
      const title = popup()!.querySelector("h2")!;
      return title.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(title).lineHeight) / 2;
    };
    for (const [spacing, size] of [["", ""], ["0.2rem", ""], ["0.2rem", "2.5rem"]] as const) {
      popup()!.style.setProperty("--spacing", spacing);
      popup()!.style.setProperty("--ouro-size-8", size);
      expect(Math.abs(middle(close()) - titleMiddle())).toBeLessThan(0.5);
    }
    popup()!.style.removeProperty("--spacing");
    popup()!.style.removeProperty("--ouro-size-8");
    await rerender(<Sheet title="Filters" hideTitle side={side} open onOpenChange={() => {}}>Body</Sheet>);
    expect(Math.round(close().top - popup()!.getBoundingClientRect().top)).toBe(12);
    await rerender(<Sheet title="Filters" hideTitle description="Pick filters" side={side} open onOpenChange={() => {}}>Body</Sheet>);
    expect(Math.round(close().top - popup()!.getBoundingClientRect().top)).toBe(side === "bottom" ? 33 : 12);
  });

  it("takes its label from closeLabel and closes a controlled sheet through onOpenChange", async () => {
    const onOpenChange = vi.fn();
    await render(
      <Sheet title="Filters" open onOpenChange={onOpenChange} closeLabel="Done">
        Body
      </Sheet>,
    );
    await settled();
    const done = page.getByRole("dialog").getByRole("button", { name: "Done" }).element();
    for (let i = 0; i < 5 && document.activeElement !== done; i++) await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(done);
    await userEvent.keyboard("{Enter}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("sheet in a sheet", () => {
  it.each([true, false])("shows a Sheet opened from inside a Sheet above it, outer modal %s", async (modal) => {
    await page.viewport(390, 844);
    await render(
      <Sheet title="Look" modal={modal} open onOpenChange={() => {}}>
        <Sheet title="Rename look" trigger={<Button>Rename</Button>}>
          <input aria-label="Name" />
        </Sheet>
      </Sheet>,
    );
    await userEvent.click(page.getByRole("button", { name: "Rename" }));
    const field = page.getByRole("textbox", { name: "Name" });
    await expect.element(field).toBeVisible();
    await expect
      .poll(() => {
        const box = (field.element() as HTMLElement).getBoundingClientRect();
        return field.element().contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })
      .toBe(true);
  });
});

describe("non-modal sheet", () => {
  /** A page with its own controls and a side sheet beside it that leaves it in use. */
  function Preview({
    onPage = () => {},
    onOpenChange = () => {},
    closeOnOutsidePress,
    scrim,
    children = <Button>Ocean</Button>,
  }: {
    onPage?: () => void;
    onOpenChange?: (open: boolean) => void;
    closeOnOutsidePress?: boolean;
    scrim?: boolean;
    children?: ReactNode;
  }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <main style={{ height: 1600 }}>
          <Button onClick={onPage}>Page action</Button>
          <input aria-label="Page field" />
        </main>
        <Sheet
          title="Look"
          side="right"
          modal={false}
          closeOnOutsidePress={closeOnOutsidePress}
          scrim={scrim}
          open={open}
          onOpenChange={(next) => {
            onOpenChange(next);
            setOpen(next);
          }}
        >
          {children}
        </Sheet>
      </>
    );
  }

  it("draws no backdrop and leaves the page at full strength, in reach and scrolling", async () => {
    await page.viewport(1280, 800);
    const onPage = vi.fn();
    await render(<Preview onPage={onPage} />);
    await settled();
    expect(backdrop()).toBeNull();
    const action = page.getByRole("button", { name: "Page action" }).element() as HTMLElement;
    expect(action.closest("[inert], [aria-hidden='true']")).toBeNull();
    const box = action.getBoundingClientRect();
    expect(action.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).toBe(true);
    await userEvent.click(action);
    expect(onPage).toHaveBeenCalledOnce();
    expect(popup()).not.toBeNull();
    expect(getComputedStyle(document.documentElement).overflow).not.toBe("hidden");
    window.scrollTo(0, 200);
    await expect.poll(() => window.scrollY).toBe(200);
    window.scrollTo(0, 0);
  });

  it("is a dialog without aria-modal, lets focus leave it, and stays open when focus or a press goes to the page", async () => {
    await page.viewport(1280, 800);
    const onOpenChange = vi.fn();
    await render(<Preview onOpenChange={onOpenChange} />);
    await settled();
    const dialog = page.getByRole("dialog", { name: "Look" }).element();
    expect(dialog.hasAttribute("aria-modal")).toBe(false);
    await userEvent.click(page.getByRole("textbox", { name: "Page field" }));
    expect(document.activeElement).toBe(page.getByRole("textbox", { name: "Page field" }).element());
    await userEvent.keyboard("abc");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(popup()).not.toBeNull();
  });

  /** A control the person uses, and a non-modal sheet it opens beside them with `initialFocus`. */
  function Beside({ initialFocus }: { initialFocus: SheetProps["initialFocus"] }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Show the look</Button>
        <Sheet title="Look" side="right" modal={false} initialFocus={initialFocus} open={open} onOpenChange={setOpen}>
          <Button>Ocean</Button>
          <Button ref={focusRef}>Forest</Button>
        </Sheet>
      </>
    );
  }
  const focusRef = createRef<HTMLButtonElement>();

  it("with initialFocus={false}, opens beside the control in use and leaves focus on it", async () => {
    await page.viewport(1280, 800);
    await render(<Beside initialFocus={false} />);
    const opener = page.getByRole("button", { name: "Show the look" });
    await userEvent.click(opener);
    await expect.poll(() => popup()).not.toBeNull();
    await settled();
    expect(document.activeElement).toBe(opener.element());
  });

  it("with initialFocus as a ref, opens with focus on that element", async () => {
    await page.viewport(1280, 800);
    await render(<Beside initialFocus={focusRef} />);
    await userEvent.click(page.getByRole("button", { name: "Show the look" }));
    await expect.poll(() => popup()).not.toBeNull();
    await settled();
    await expect.poll(() => document.activeElement).toBe(focusRef.current);
  });

  it("closes on Escape from inside it, and from its close button, which shows at its top corner", async () => {
    await page.viewport(1280, 800);
    const onOpenChange = vi.fn();
    await render(<Preview onOpenChange={onOpenChange} />);
    await settled();
    const close = page.getByRole("dialog").getByRole("button", { name: "Close" }).element() as HTMLElement;
    const sheet = popup()!.getBoundingClientRect();
    const corner = close.getBoundingClientRect();
    expect(corner.width).toBeGreaterThanOrEqual(24);
    expect(corner.top - sheet.top).toBeLessThan(24);
    expect(sheet.right - corner.right).toBeLessThan(24);
    await userEvent.click(close);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await expect.poll(() => popup()).toBeNull();
    await act(async () => roots[0]!.render(<Preview key="again" onOpenChange={onOpenChange} />));
    await settled();
    (page.getByRole("button", { name: "Ocean" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
  });

  it("with closeOnOutsidePress, closes on a press on the page, and the press still reaches the page", async () => {
    await page.viewport(1280, 800);
    const onPage = vi.fn();
    const onOpenChange = vi.fn();
    await render(<Preview onPage={onPage} onOpenChange={onOpenChange} closeOnOutsidePress />);
    await settled();
    await userEvent.click(page.getByRole("button", { name: "Ocean" }));
    expect(onOpenChange).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Page action" }));
    expect(onPage).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await expect.poll(() => popup()).toBeNull();
  });

  it("with scrim, the page keeps its colours and contrast, the layer takes no presses, and a press on the page still closes it", async () => {
    await page.viewport(1280, 800);
    const onPage = vi.fn();
    const onOpenChange = vi.fn();
    await render(<Preview onPage={onPage} onOpenChange={onOpenChange} closeOnOutsidePress scrim />);
    await settled();
    const scrim = document.querySelector<HTMLElement>('[data-ouro="sheet-scrim-backdrop"]')!;
    expect(scrim).not.toBeNull();
    expect(backdrop()).toBeNull();
    const style = getComputedStyle(scrim);
    expect(style.pointerEvents).toBe("none");
    expect(scrim.getAttribute("aria-hidden")).toBe("true");
    // The page beside a non-modal sheet is in use: a tint over it lowers its text's contrast, and an app's text near
    // 4.5:1 falls under it (spoonjoy-v2#770's "Change look" button, 4.56:1 to about 4.2:1 under a 10% tint).
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(style.backgroundImage).toBe("none");
    expect(style.backdropFilter === "none" || style.backdropFilter === "").toBe(true);
    expect(getComputedStyle(popup()!).boxShadow).not.toBe("none");
    await userEvent.click(page.getByRole("button", { name: "Page action" }));
    expect(onPage).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await expect.poll(() => popup()).toBeNull();
  });

  it("draws no scrim unless asked, and not on a modal sheet, which has its backdrop", async () => {
    await page.viewport(1280, 800);
    await render(<Preview />);
    await settled();
    expect(document.querySelector('[data-ouro="sheet-scrim-backdrop"]')).toBeNull();
    await render(
      <Sheet title="Modal" open onOpenChange={() => {}} scrim>
        <Body />
      </Sheet>,
    );
    await settled();
    expect(document.querySelector('[data-ouro="sheet-scrim-backdrop"]')).toBeNull();
    expect(backdrop()).not.toBeNull();
  });

  it("with closeOnOutsidePress, stays open on a press in a menu or a dialog opened from inside it", async () => {
    await page.viewport(1280, 800);
    const onOpenChange = vi.fn();
    const onPick = vi.fn();
    await render(
      <Preview onOpenChange={onOpenChange} closeOnOutsidePress>
        <Menu.Root>
          <Menu.Trigger>Sort</Menu.Trigger>
          <Menu.Portal>
            {/* Its portal nests in the sheet's, so it clears the sheet's own layers (z-1000). */}
            <Menu.Positioner style={{ zIndex: 1001 }}>
              <Menu.Popup>
                <Menu.Item onClick={onPick}>Newest first</Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <Sheet title="Rename" trigger={<Button>Rename</Button>}>
          <input aria-label="Name" />
        </Sheet>
      </Preview>,
    );
    await settled();
    await userEvent.click(page.getByRole("button", { name: "Sort" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Newest first" }));
    expect(onPick).toHaveBeenCalledOnce();
    await userEvent.click(page.getByRole("button", { name: "Rename" }));
    await expect.element(page.getByRole("dialog", { name: "Rename" })).toBeVisible();
    await userEvent.click(page.getByRole("textbox", { name: "Name" }));
    await userEvent.keyboard("Tide");
    expect(onOpenChange).not.toHaveBeenCalled();
    // The panel is still open beneath the dialog, which hides it from the accessibility tree while it is open.
    expect(document.querySelectorAll('[data-ouro="sheet"]')).toHaveLength(2);
  });

  it("with closeOnOutsidePress, closes when Tab moves focus out of it, not when code does, and leaves focus where it went", async () => {
    await page.viewport(1280, 800);
    await render(
      <>
        <input aria-label="Page field" />
        <Sheet title="Look" side="right" modal={false} closeOnOutsidePress trigger={<Button>Open look</Button>}>
          <Button>Ocean</Button>
        </Sheet>
        <input aria-label="Next field" />
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Open look" }));
    await settled();
    const ocean = page.getByRole("button", { name: "Ocean" }).element() as HTMLElement;
    const field = page.getByRole("textbox", { name: "Page field" }).element() as HTMLElement;
    ocean.focus();
    field.focus();
    await settled();
    expect(popup()!.hasAttribute("data-open")).toBe(true);
    expect(document.activeElement).toBe(field);
    ocean.focus();
    for (let presses = 0; presses < 4 && popup()?.contains(document.activeElement); presses++) await pressTab();
    await expect.poll(() => popup()).toBeNull();
    expect(document.activeElement).toBe(page.getByRole("textbox", { name: "Next field" }).element());
  });

  it("closeOnOutsidePress={false} keeps a modal sheet open on a press on its backdrop", async () => {
    const onOpenChange = vi.fn();
    await render(
      <Sheet title="Save to cookbook" open onOpenChange={onOpenChange} closeOnOutsidePress={false}>
        <Body />
      </Sheet>,
    );
    await settled();
    expect(backdrop()).not.toBeNull();
    await userEvent.click(document.body, { position: { x: 20, y: 20 } });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(popup()).not.toBeNull();
  });

  it("built from parts, stays open on a press on the page, unless the app passes disablePointerDismissal={false}", async () => {
    await page.viewport(1280, 800);
    for (const dismiss of [undefined, false] as const) {
      await render(
        <>
          <Button>Page action</Button>
          <SheetRoot side="right" modal={false} defaultOpen {...(dismiss === undefined ? {} : { disablePointerDismissal: dismiss })}>
            <SheetPortal>
              <SheetViewport>
                <SheetPopup>
                  <SheetTitle>Look</SheetTitle>
                  <SheetContent>Pick a look.</SheetContent>
                </SheetPopup>
              </SheetViewport>
            </SheetPortal>
          </SheetRoot>
        </>,
      );
      await settled();
      expect(popup()!.getAttribute("data-modal")).toBe("false");
      await userEvent.click(page.getByRole("button", { name: "Page action" }));
      if (dismiss === undefined) expect(popup()).not.toBeNull();
      else await expect.poll(() => popup()).toBeNull();
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
  });

  it("keeps a header row for its close button with the title hidden, where a modal sheet shows one only for a title or a description", async () => {
    const cases = [
      { hideTitle: false, description: undefined, modal: true, header: true },
      { hideTitle: true, description: undefined, modal: true, header: false },
      { hideTitle: true, description: "Pick a look.", modal: true, header: true },
      { hideTitle: true, description: undefined, modal: false, header: true },
    ];
    for (const { header, ...props } of cases) {
      await render(
        <Sheet title="Look" open onOpenChange={() => {}} {...props}>
          Body
        </Sheet>,
      );
      await settled();
      expect(popup()!.querySelector("[data-ouro-sheet-header]") !== null, JSON.stringify(props)).toBe(header);
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
  });

  it("stays modal by default, with its backdrop", async () => {
    await openUncontrolled();
    expect(backdrop()).not.toBeNull();
    expect(trigger().closest("[inert], [aria-hidden='true']")).not.toBeNull();
  });
});

/**
 * The compiled app CSS with its iOS-only rules (`@supports (-webkit-touch-callout: none)`)
 * switched on. Desktop test browsers never match that query, so the test swaps it for one
 * every browser matches, instead of the components carrying a test-only selector.
 */
function withIosRules(css: string): string {
  return css.replace(/@supports \(-webkit-touch-callout: ?none\)/g, "@supports (display: block)");
}

describe("Sheet iOS backdrop rule", () => {
  it("ships no test-only selector", () => {
    expect(pageCss()).not.toContain("data-ouro-test-ios");
    expect(pageCss()).toMatch(/@supports \(-webkit-touch-callout: ?none\)/);
    expect(withIosRules(pageCss())).not.toBe(pageCss());
  });

  it("reads no layout as the backdrop mounts, where the backdrop is fixed", async () => {
    const reads: Element[] = [];
    const rect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      reads.push(this);
      return rect.call(this);
    });
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetBackdrop />
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Fixed</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const layer = backdrop()!;
    expect(getComputedStyle(layer).position).toBe("fixed");
    expect(reads).not.toContain(layer);
    expect(layer.style.getPropertyValue("--ouro-backdrop-top")).toBe("");
  });

  // The rule applies under @supports (-webkit-touch-callout: none), which only iOS
  // matches, so the test switches the shipped rule on (withIosRules).
  it("covers the visible screen on a page scrolled 2000px", async () => {
    // The anchor follows the same query, so it is switched on with the rules.
    const supports = CSS.supports.bind(CSS);
    const ios = document.createElement("style");
    vi.spyOn(CSS, "supports").mockImplementation((...query: [string, string?]) =>
      query[0] === "-webkit-touch-callout" && query[1] === "none" ? true : supports(...(query as [string, string])),
    );
    ios.textContent = withIosRules(pageCss());
    document.head.append(ios);
    mounted.push(ios);
    const tall = document.createElement("div");
    tall.style.height = "5000px";
    document.body.append(tall);
    mounted.push(tall);
    window.scrollTo(0, 2000);
    expect(window.scrollY).toBe(2000);
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetBackdrop />
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Scrolled</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    const layer = backdrop()!;
    expect(getComputedStyle(layer).position).toBe("absolute");
    await expect
      .poll(() => {
        const rect = layer.getBoundingClientRect();
        return rect.top <= 0 && rect.bottom >= innerHeight && rect.left <= 0 && rect.right >= innerWidth;
      })
      .toBe(true);
    expect(window.scrollY).toBe(2000);
    window.scrollTo(0, 0);
  });
});

describe("Sheet dev messages", () => {
  it("throws the exact fix when neither trigger nor open is passed", () => {
    // @ts-expect-error -- neither trigger nor open
    const sheet = <Sheet title="Save">Body</Sheet>;
    expect(() => renderToString(sheet)).toThrow(`[ouro-ui] Sheet: needs trigger or open with onOpenChange. Fix: ${FIX}`);
  });

  it("throws the exact fix when both trigger and open are passed", () => {
    const sheet = (
      // @ts-expect-error -- both trigger and open
      <Sheet title="Save" trigger={<Button>Save</Button>} open onOpenChange={() => {}}>
        Body
      </Sheet>
    );
    expect(() => renderToString(sheet)).toThrow(`[ouro-ui] Sheet: takes trigger or open, not both. Fix: ${FIX}`);
  });

  it("throws the exact fix when open comes without onOpenChange", () => {
    // @ts-expect-error -- open without onOpenChange
    const sheet = <Sheet title="Save" open>Body</Sheet>;
    expect(() => renderToString(sheet)).toThrow(`[ouro-ui] Sheet: open needs onOpenChange. Fix: ${FIX}`);
  });

  it("warns once about guessed props and drops them", async () => {
    const guessed = { isOpen: true, onClose: () => {}, position: "bottom", size: 400 } as object;
    await render(
      <Sheet title="Save" trigger={<Button>Save</Button>} {...guessed}>
        Body
      </Sheet>,
    );
    const messages = warn.mock.calls.map((call: unknown[]) => call[0]);
    expect(messages).toEqual([
      "[ouro-ui] Sheet: isOpen is not a prop. Fix: <Sheet open={open} onOpenChange={setOpen}>.",
      "[ouro-ui] Sheet: onClose is not a prop. Fix: <Sheet open={open} onOpenChange={setOpen}>.",
      '[ouro-ui] Sheet: position is not a prop. Fix: <Sheet side="bottom">.',
      "[ouro-ui] Sheet: size is not a prop; a sheet fits its content. Fix: <Sheet snapPoints={[0.5, 1]}>.",
    ]);
  });

  it.each([[""], [undefined]])("warns when the title is missing (%j): it names the sheet for screen readers", async (title) => {
    await openUncontrolled({ title } as object);
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] Sheet: title is required; it names the sheet for screen readers. Fix: <Sheet title="Share">.',
    ]);
  });

  it("renders a bottom sheet for a side that is not one of the four, and warns once with the fix", async () => {
    const element = await openUncontrolled({ side: "left-ish" } as object);
    expect(element.getAttribute("data-side")).toBe("bottom");
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] Sheet: side="left-ish" is not a side; use "bottom", "top", "left", "right". Fix: <Sheet side="bottom">.',
    ]);
  });

  it.each([
    ["bg-white", ":root { --popover: …; } .dark { --popover: …; }"],
    ["rounded-none", ":root { --radius: 0px }"],
    ["rounded-ouro-3xl", ":root { --radius: 0.75rem }"],
    ["text-lg", '<Sheet title="…"><div className="text-lg">…</div></Sheet>'],
  ])("warns about the appearance class %s on the popup", async (token, fix) => {
    await openUncontrolled({ className: `mx-auto ${token}` });
    expect(popup()!.classList.contains("mx-auto")).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      `[ouro-ui] Sheet: "${token}" sets appearance, and className is for layout only. Fix: ${fix}.`,
    );
  });
});

describe("Sheet parts", () => {
  it("keeps its fixed sizes at a compact --spacing: the 32px close button with its 16px icon, and the 36px handle bar", async () => {
    await page.viewport(1280, 800);
    await openUncontrolled();
    const close = document.querySelector<HTMLElement>("[data-ouro-sheet-close]")!;
    const bar = document.querySelector<HTMLElement>('[data-slot="sheet-handle-bar"]')!;
    const sizes = () => [close, close.querySelector("svg")!, bar].map((element) => parseFloat(getComputedStyle(element).width));
    expect(sizes()).toEqual([expect.closeTo(32), expect.closeTo(16), expect.closeTo(36)]);
    popup()!.style.setProperty("--spacing", "0.2rem");
    expect(sizes()).toEqual([expect.closeTo(32), expect.closeTo(16), expect.closeTo(36)]);
  });

  it("mark the buttons they render as the sheet's, and leave a rendered Button its own marker", async () => {
    await render(
      <SheetRoot>
        <SheetTrigger>Edit</SheetTrigger>
        <SheetTrigger render={<Button>Rename</Button>} />
        <SheetPortal>
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Parts</SheetTitle>
              <SheetContent>
                <SheetClose>Close</SheetClose>
                <SheetClose render={<Button>Done</Button>} />
              </SheetContent>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    const marks = () => [...document.querySelectorAll("button")].map((element) => `${element.getAttribute("data-ouro-control")}/${element.getAttribute("data-ouro-part")}`);
    expect(marks()).toEqual(["sheet/trigger", "button/root"]);
    await userEvent.click(page.getByRole("button", { name: "Edit" }));
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    expect(marks()).toEqual(["sheet/trigger", "button/root", "sheet/close", "button/root"]);
    expect(document.querySelector("[data-ouro-sheet-content]")!.getAttribute("data-ouro-part")).toBe("content");
  });

  it("renders a bottom SheetRoot for a side that is not one of the four, and warns once with the fix", async () => {
    await render(
      <SheetRoot {...({ side: "left-ish" } as object)} defaultOpen>
        <SheetPortal>
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Parts</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.poll(() => popup()?.getAttribute("data-side")).toBe("bottom");
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] SheetRoot: side="left-ish" is not a side; use "bottom", "top", "left", "right". Fix: <SheetRoot side="bottom">.',
    ]);
  });

  it("compose into a working sheet", async () => {
    // What Done receives and what Base UI is told, so a press that is lost says where (ourostack/ouro-ui#1756).
    const changes: string[] = [];
    await render(
      <SheetRoot onOpenChange={(open, details) => changes.push(`${open ? "open" : "close"} (${details.reason})`)}>
        <SheetTrigger render={<Button>Open</Button>} />
        <SheetPortal>
          <SheetBackdrop />
          <SheetViewport>
            <SheetPopup className="mx-auto">
              <SheetHandle />
              <SheetTitle>Parts</SheetTitle>
              <SheetDescription>Built from parts.</SheetDescription>
              <SheetContent>
                <SheetClose render={<Button>Done</Button>} />
              </SheetContent>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    // Visible is not still: a press while the sheet rises lands where Done was, and Done receives nothing (#1756).
    await settled();
    expect(popup()!.getAttribute("data-side")).toBe("bottom");
    expect(document.querySelector("[data-ouro-sheet-handle]")!.getAttribute("aria-hidden")).toBe("true");
    const done = page.getByRole("button", { name: "Done" });
    const received: string[] = [];
    for (const type of ["pointerdown", "pointerup", "click"]) done.element().addEventListener(type, () => received.push(type));
    await userEvent.click(done);
    await expect
      .poll(() => popup())
      .toBeNull()
      .catch((error: Error) => {
        throw new Error(`${error.message}. Done received ${received.join(", ") || "no event"}; Base UI was told ${changes.join(", ")}; the popup is ${popup()?.getAttributeNames().filter((name) => name.startsWith("data-")).join(" ")}`, { cause: error });
      });
    expect(received).toEqual(["pointerdown", "pointerup", "click"]);
    expect(changes).toEqual(["open (trigger-press)", "close (close-press)"]);
  });

  it("forwards a ref passed to SheetViewport", async () => {
    const ref = createRef<HTMLDivElement>();
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetViewport ref={ref}>
            <SheetPopup>
              <SheetTitle>Ref</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.poll(() => viewport()).not.toBeNull();
    expect(ref.current).toBe(viewport());
  });

  it("measures where the sheet is only for a press inside its viewport, and not once it is let go", async () => {
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Grab</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await settled();
    const sheet = popup()!;
    const grab = () => sheet.style.getPropertyValue("--ouro-sheet-grab");
    const fire = (target: Element, type: string) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7 }));
    // A press elsewhere on the page, then a move: nothing is measured.
    fire(document.body, "pointerdown");
    fire(document.body, "pointermove");
    expect(grab()).toBe("");
    // A move with nothing pressed: nothing either.
    fire(document.body, "pointerup");
    fire(sheet, "pointermove");
    expect(grab()).toBe("");
    // A press on the sheet at rest: it is 0px from rest, and stays so for that press.
    fire(sheet, "pointerdown");
    expect(grab()).toBe("0px");
    fire(sheet, "pointerup");
    // A press while the sheet is still moving: each move measures again.
    const moving = sheet.animate([{ transform: "translateY(25px)" }, { transform: "translateY(25px)" }], { duration: 60_000 });
    fire(sheet, "pointerdown");
    expect(grab()).toBe("25px");
    moving.effect!.updateTiming({ duration: 60_001 });
    (moving.effect as KeyframeEffect).setKeyframes([{ transform: "translateY(20px)" }, { transform: "translateY(20px)" }]);
    fire(sheet, "pointermove");
    expect(grab()).toBe("20px");
    // Once a move finds it standing still, the measuring stops for the rest of the press: no style is read on later moves.
    moving.cancel();
    fire(sheet, "pointermove");
    expect(grab()).toBe("0px");
    const read = vi.spyOn(window, "getComputedStyle");
    sheet.style.transform = "translateY(50px)";
    fire(sheet, "pointermove");
    fire(sheet, "pointermove");
    expect(read).not.toHaveBeenCalled();
    expect(grab()).toBe("0px");
    read.mockRestore();
    sheet.style.transform = "";
    // A new press measures afresh, and the end of a press stops it too.
    const again = sheet.animate([{ transform: "translateY(25px)" }, { transform: "translateY(25px)" }], { duration: 60_000 });
    fire(sheet, "pointerdown");
    expect(grab()).toBe("25px");
    fire(sheet, "pointercancel");
    again.cancel();
    fire(sheet, "pointermove");
    expect(grab()).toBe("25px");
    // Released, the measurement no longer moves the sheet.
    expect(getComputedStyle(sheet).getPropertyValue("--ouro-sheet-grab")).toBe("0px");
  });

  it("measures nothing in a viewport that holds no popup, and stops listening when it unmounts", async () => {
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetViewport>
            <p>No popup yet</p>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.poll(() => viewport()).not.toBeNull();
    const layer = viewport()!;
    expect(() => layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))).not.toThrow();
    const removed = vi.spyOn(window, "removeEventListener");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect(removed.mock.calls.map((call) => call[0])).toEqual(expect.arrayContaining(["pointercancel", "pointerdown", "pointermove", "pointerup"]));
    removed.mockRestore();
  });

  it("forwards a ref passed to SheetBackdrop, as an object or a callback", async () => {
    const objectRef = createRef<HTMLDivElement>();
    const callbackRef = vi.fn();
    const sheet = (ref: Ref<HTMLDivElement>) => (
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetBackdrop ref={ref} />
          <SheetViewport>
            <SheetPopup>
              <SheetTitle>Ref</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>
    );
    await render(sheet(objectRef));
    await expect.poll(() => backdrop()).not.toBeNull();
    expect(objectRef.current).toBe(backdrop());
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect(objectRef.current).toBeNull();
    await render(sheet(callbackRef));
    await expect.poll(() => backdrop()).not.toBeNull();
    expect(callbackRef).toHaveBeenLastCalledWith(backdrop());
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect(callbackRef).toHaveBeenLastCalledWith(null);
    const cleanup = vi.fn();
    const withCleanup = vi.fn(() => cleanup);
    await render(sheet(withCleanup));
    await expect.poll(() => backdrop()).not.toBeNull();
    expect(withCleanup).toHaveBeenCalledExactlyOnceWith(backdrop());
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect(cleanup).toHaveBeenCalledOnce();
    expect(withCleanup).toHaveBeenCalledOnce();
  });

  it("does not draw a handle on a side sheet", async () => {
    await render(
      <SheetRoot side="left" defaultOpen>
        <SheetPortal>
          <SheetViewport>
            <SheetPopup>
              <SheetHandle />
              <SheetTitle>Side</SheetTitle>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.poll(() => popup()).not.toBeNull();
    expect(document.querySelector("[data-ouro-sheet-handle]")).toBeNull();
  });

  it.each([
    ["SheetPopup", "bg-white", ":root { --popover: …; } .dark { --popover: …; }"],
    ["SheetContent", "text-lg", '<SheetContent><div className="text-lg">…</div></SheetContent>'],
  ])("%s warns about the appearance class %s", async (part, token, fix) => {
    await render(
      <SheetRoot defaultOpen>
        <SheetPortal>
          <SheetViewport>
            <SheetPopup className={part === "SheetPopup" ? token : undefined}>
              <SheetTitle>Checked</SheetTitle>
              <SheetContent className={part === "SheetContent" ? token : undefined}>Body</SheetContent>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.poll(() => popup()).not.toBeNull();
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      `[ouro-ui] ${part}: "${token}" sets appearance, and className is for layout only. Fix: ${fix}.`,
    ]);
  });

  it("warns once, as Sheet, when Sheet passes an appearance class to its popup", async () => {
    await openUncontrolled({ className: "bg-white" });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  const shape = (inner: string) =>
    `<SheetRoot><SheetTrigger render={<Button>Open</Button>} /><SheetPortal><SheetBackdrop /><SheetViewport><SheetPopup>${inner}</SheetPopup></SheetViewport></SheetPortal></SheetRoot>`;

  it.each([
    ["SheetTrigger", <SheetTrigger key="t" />, shape("…")],
    ["SheetPortal", <SheetPortal key="p" />, shape("…")],
    ["SheetBackdrop", <SheetBackdrop key="b" />, shape("…")],
    ["SheetScrim", <SheetScrim key="s" />, shape("…")],
    ["SheetViewport", <SheetViewport key="v" />, shape("…")],
    ["SheetPopup", <SheetPopup key="pp" />, shape("…")],
    ["SheetHandle", <SheetHandle key="h" />, shape("<SheetHandle />…")],
    ["SheetTitle", <SheetTitle key="ti">T</SheetTitle>, shape("<SheetTitle>…</SheetTitle>…")],
    ["SheetDescription", <SheetDescription key="d">D</SheetDescription>, shape("<SheetDescription>…</SheetDescription>…")],
    ["SheetContent", <SheetContent key="c" />, shape("<SheetContent>…</SheetContent>")],
    ["SheetClose", <SheetClose key="cl" />, shape("<SheetContent><SheetClose>…</SheetClose></SheetContent>")],
  ])("%s outside SheetRoot throws with the correct JSX shape", (name, element, jsx) => {
    expect(() => renderToString(element)).toThrow(`[ouro-ui] ${name}: must be rendered inside <SheetRoot>. Fix: ${jsx}.`);
  });
});

describe("Sheet and the page's scroll", () => {
  // A long page with smooth scrolling and a scroll padding under its sticky header (a docs site's,
  // say), scrolled to 2000px, with the trigger in that header. Opening focuses and scrolls to what
  // the popup holds, which the browser did for the page too, as far as its end.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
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
              <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
                <input aria-label="Name" />
              </Sheet>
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
        const opener = document.querySelector<HTMLElement>('[data-ouro="button"]')!;
        if (input === "pointer") {
          await commands.pointerPress({ selector: '[data-ouro="button"]', action: "down" });
          await commands.pointerPress({ action: "up" });
        } else {
          opener.focus({ preventScroll: true });
          await userEvent.keyboard("{Enter}");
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
});

describe("SheetTrigger and a page scroll at the press", () => {
  // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
  // stops it where it is, the release (or the key) clicks the trigger, and the dialog opens there.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const input of ["pointer", "Enter"] as const) {
    it(`stops a smooth scroll where ${input === "pointer" ? "a press" : "Enter"} on the part found it, and opens`, async () => {
      const pointerDown = vi.fn();
      const keyDown = vi.fn();
      await render(
        <div style={{ height: 5000 }}>
          <header style={{ position: "sticky", top: 0, height: 100 }}>
            <SheetRoot>
              <SheetTrigger onPointerDown={pointerDown} onKeyDown={keyDown}>
                Open
              </SheetTrigger>
            </SheetRoot>
          </header>
        </div>,
      );
      window.scrollTo({ top: 2000, behavior: "instant" });
      document.documentElement.style.scrollBehavior = "smooth";
      document.addEventListener(input === "pointer" ? "pointerdown" : "keydown", () => window.scrollTo({ top: 4000 }), { capture: true, once: true });
      const opener = document.querySelector<HTMLElement>('[data-ouro-control="sheet"][data-ouro-part="trigger"]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-ouro-control="sheet"][data-ouro-part="trigger"]', action: "down" });
        for (let index = 0; index < 10; index++) await frame();
        await commands.pointerPress({ action: "up" });
      } else {
        opener.focus({ preventScroll: true });
        await userEvent.keyboard("{Enter}");
      }
      await expect.poll(() => opener.getAttribute("aria-expanded") === "true").toBe(true);
      await frame();
      await frame();
      expect(window.scrollY).toBe(2000);
      expect((input === "pointer" ? pointerDown : keyDown).mock.calls.length).toBe(1);
    });
  }
});

describe("SheetTrigger with no handlers of its own", () => {
  for (const input of ["pointer", "Enter"] as const) {
    it(`opens from ${input === "pointer" ? "a press" : "Enter"}, and the press hold raises no error`, async () => {
      await render(<SheetRoot><SheetTrigger>Open</SheetTrigger></SheetRoot>);
      const errors: string[] = [];
      const onError = (event: ErrorEvent) => {
        errors.push(event.message);
        event.preventDefault();
      };
      window.addEventListener("error", onError);
      const opener = document.querySelector<HTMLElement>('[data-ouro-control="sheet"][data-ouro-part="trigger"]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-ouro-control="sheet"][data-ouro-part="trigger"]', action: "down" });
        await commands.pointerPress({ action: "up" });
      } else {
        opener.focus();
        await userEvent.keyboard("{Enter}");
      }
      await expect.poll(() => opener.getAttribute("aria-expanded")).toBe("true");
      window.removeEventListener("error", onError);
      expect(errors).toEqual([]);
    });
  }
});

describe("sheet first focus with a scrolling body", () => {
  const tall = <p style={{ margin: 0, height: 2000 }}>A long note.</p>;
  const body = () => document.querySelector<HTMLElement>("[data-ouro-sheet-content]");
  const field = (
    <label>
      Note <input aria-label="Note" />
    </label>
  );
  async function openWith(children: ReactNode) {
    await render(
      <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
        {children}
      </Sheet>,
    );
    // A keyboard open: Enter on the trigger, which is what puts first focus on the first tab stop.
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
  }

  it("gives first focus to the sheet, not its scrolling body, with a control above the fold", async () => {
    await openWith(<>{field}{tall}</>);
    await expect.poll(() => body()?.getAttribute("tabindex")).toBe("0");
    await expect.poll(() => document.activeElement).toBe(popup());
  });

  it("gives first focus to the sheet, not its scrolling body, with a control below the fold", async () => {
    await openWith(<>{tall}{field}</>);
    await expect.poll(() => body()?.getAttribute("tabindex")).toBe("0");
    await expect.poll(() => document.activeElement).toBe(popup());
  });

  it("keeps the scrolling body in reach of Tab", async () => {
    await openWith(<>{field}{tall}</>);
    await expect.poll(() => document.activeElement).toBe(popup());
    await pressTab();
    await expect.poll(() => document.activeElement).toBe(body());
  });
});

describe("SheetContent", () => {
  it("draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content", async () => {
    // Opened by keyboard, so that focus on the body is shown as keyboard focus (the ring shows only then).
    await render(
      <Sheet title="Save to cookbook" trigger={<Button>Save</Button>}>
        {/* Sticky offsets count from the body's content box, below its 8px top padding, so top: -8px sticks the header to the edge. */}
        <div style={{ position: "sticky", top: -8, zIndex: 10, height: 40, background: "var(--background)" }}>Chats</div>
        <div style={{ height: 2000 }} />
      </Sheet>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    const sheet = popup()!;
    const body = sheet.querySelector<HTMLElement>("[data-ouro-sheet-content]")!;
    const overlay = sheet.querySelector<HTMLElement>("[data-sheet-focus-ring]")!;
    await expect.poll(() => body.tabIndex).toBe(0);
    // Scrolled, the header sticks to the body's top edge, over the ring's place.
    body.scrollTop = 200;
    const header = body.querySelector<HTMLElement>("[style*='sticky']")!;
    await expect.poll(() => header.getBoundingClientRect().top).toBe(body.getBoundingClientRect().top);
    // At rest nothing lies over the content, so a contrast check sees the text's own background.
    expect(getComputedStyle(overlay).display).toBe("none");
    body.focus();
    expect(getComputedStyle(overlay).display).toBe("block");
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The ring's colour as pixels, and the body's pixels as the screen shows them.
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--ring");
    probe.fillRect(0, 0, 1, 1);
    const ring = [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    const image = new Image();
    image.src = `data:image/png;base64,${await page.screenshot({ save: false, element: body, animations: "disabled" })}`;
    await image.decode();
    const shot = document.createElement("canvas");
    shot.width = image.naturalWidth;
    shot.height = image.naturalHeight;
    const context = shot.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const scale = image.naturalWidth / body.getBoundingClientRect().width;
    const { width, height } = body.getBoundingClientRect();
    // One pixel in from the middle of each edge, inside the 2px ring. The sheet's bottom is the screen's last row, which
    // the ring does not paint in either version (the original outline included), so the bottom probe is the ring's inner row.
    const edges = { top: [width / 2, 1], bottom: [width / 2, height - 2], start: [1, height / 2], end: [width - 1, height / 2] };
    const shown = Object.fromEntries(
      Object.entries(edges).map(([edge, [x, y]]) => {
        const pixel = [...context.getImageData(Math.floor(x! * scale), Math.floor(y! * scale), 1, 1).data.slice(0, 3)];
        return [edge, pixel.every((value, index) => Math.abs(value - ring[index]!) <= 24)];
      }),
    );
    expect(shown).toEqual({ top: true, bottom: true, start: true, end: true });
    // The ring takes no pointer: a press on the sticky header lands on the header.
    const box = header.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + box.width / 2, box.top + 1)).toBe(header);
  });
});

describe("keepMounted", () => {
  it.each([true, false])("keeps a closed sheet mounted, hidden and non-interactive, and opens the same node cleanly (modal %s)", async (modal) => {
    await page.viewport(1280, 800);
    const onPage = vi.fn();
    const onOpenChange = vi.fn();
    function KeptPage() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <main style={{ height: 1600 }}>
            <h1>Settings</h1>
            <Button onClick={onPage}>Page action</Button>
            <Button onClick={() => setOpen(true)}>Open sheet</Button>
            <Button>After page</Button>
          </main>
          <Sheet
            title="Details"
            side="right"
            modal={modal}
            {...(!modal ? { scrim: true, closeOnOutsidePress: true } : {})}
            keepMounted
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
              setOpen(next);
            }}
          >
            <input aria-label="Note" style={{ background: "var(--background)", color: "var(--foreground)", border: "1px solid var(--border)" }} />
            <Button>Inside action</Button>
          </Sheet>
        </>
      );
    }
    await render(<KeptPage />);

    // Pre-mounted while closed, hidden from sight, pointer, keyboard and assistive technology.
    const sheet = popup();
    expect(sheet).not.toBeNull();
    expect(sheet!.hidden).toBe(true);
    expect(getComputedStyle(sheet!).display).toBe("none");
    expect(sheet!.checkVisibility()).toBe(false);
    expect(viewport()!.hidden).toBe(true);
    expect(getComputedStyle(viewport()!).display).toBe("none");
    const layer = modal ? backdrop() : document.querySelector<HTMLElement>('[data-ouro="sheet-scrim-backdrop"]');
    expect(layer).not.toBeNull();
    expect(layer!.hidden).toBe(true);
    expect(getComputedStyle(layer!).display).toBe("none");
    expect(page.getByRole("dialog").elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Inside action" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Close" }).elements()).toHaveLength(0);
    expect(describeFindings(await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) }))).toBe("");

    const pageAction = page.getByRole("button", { name: "Page action" }).element() as HTMLElement;
    const openSheet = page.getByRole("button", { name: "Open sheet" }).element() as HTMLElement;
    const afterPage = page.getByRole("button", { name: "After page" }).element() as HTMLElement;
    expect(pageAction.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(document.querySelectorAll("[data-base-ui-focus-guard]")).toHaveLength(0);
    expect(getComputedStyle(document.documentElement).overflow).not.toBe("hidden");

    // Tab walks the page and skips the hidden sheet completely.
    pageAction.focus();
    await pressTab();
    expect(document.activeElement).toBe(openSheet);
    await pressTab();
    expect(document.activeElement).toBe(afterPage);
    expect(sheet!.contains(document.activeElement)).toBe(false);

    // Page stays reachable by pointer without spuriously calling onOpenChange.
    const box = pageAction.getBoundingClientRect();
    expect(pageAction.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).toBe(true);
    await userEvent.click(pageAction);
    expect(onPage).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    // Opening reveals the same mounted DOM node with proper modal/non-modal semantics and zero axe violations.
    await userEvent.click(openSheet);
    await expect.element(page.getByRole("dialog", { name: "Details" })).toBeVisible();
    await settled();
    expect(popup()).toBe(sheet);
    expect(sheet!.hidden).toBe(false);
    expect(sheet!.checkVisibility()).toBe(true);
    expect(sheet!.getAttribute("aria-modal")).toBe(modal ? "true" : null);
    expect(sheet!.contains(document.activeElement)).toBe(true);
    if (modal) expect(pageAction.closest('[aria-hidden="true"], [inert]')).not.toBeNull();
    else expect(pageAction.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(describeFindings(await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) }))).toBe("");

    // Closing hides the same node again and leaves no focus guards or hidden/inert state on the page.
    if (modal) await userEvent.keyboard("{Escape}");
    else await userEvent.click(pageAction);
    await expect.poll(() => popup()?.hidden).toBe(true);
    expect(popup()).toBe(sheet);
    expect(getComputedStyle(sheet!).display).toBe("none");
    expect(page.getByRole("dialog").elements()).toHaveLength(0);
    expect(pageAction.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(document.querySelectorAll("[data-base-ui-focus-guard]")).toHaveLength(0);
    if (!modal) expect(onPage).toHaveBeenCalledTimes(2);
  });

  it("keeps child state across close and reopen with keepMounted, and unmounts when keepMounted is false", async () => {
    await render(
      <Sheet title="Draft" keepMounted trigger={<Button>Open</Button>}>
        <input aria-label="Draft note" />
      </Sheet>,
    );
    const sheet = popup();
    expect(sheet).not.toBeNull();
    expect(sheet!.hidden).toBe(true);

    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Draft" })).toBeVisible();
    await settled();
    expect(popup()).toBe(sheet);
    await userEvent.type(page.getByRole("textbox", { name: "Draft note" }), "remember me");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()?.hidden).toBe(true);
    expect(popup()).toBe(sheet);

    // Reopening shows the same node with the typed input value preserved.
    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Draft" })).toBeVisible();
    await settled();
    expect(popup()).toBe(sheet);
    expect((page.getByRole("textbox", { name: "Draft note" }).element() as HTMLInputElement).value).toBe("remember me");

    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    for (const node of mounted.splice(0)) node.remove();

    // Without keepMounted (or keepMounted={false}), the closed sheet is not mounted in the page.
    await render(
      <Sheet title="Ephemeral" keepMounted={false} trigger={<Button>Open</Button>}>
        <p>Body</p>
      </Sheet>,
    );
    expect(popup()).toBeNull();
  });
});

let guarded: HTMLDivElement;
const fresh = () => {
  guarded = document.createElement("div");
  document.body.append(guarded);
  return guarded;
};

describe("guardSheetFocusListeners", () => {
  afterEach(() => guarded.remove());

  it("leaves off a bubbling focusin listener, and removing it is harmless", () => {
    const listener = vi.fn();
    guardSheetFocusListeners(fresh());
    guarded.addEventListener("focusin", listener);
    guarded.dispatchEvent(new FocusEvent("focusin"));
    guarded.removeEventListener("focusin", listener);
    expect(listener).not.toHaveBeenCalled();
  });

  it("skips a bubbling focusin listener given an options object, and removes a focusout listener it never saw", () => {
    const listener = vi.fn();
    const unseen = vi.fn();
    guardSheetFocusListeners(fresh());
    guarded.addEventListener("focusin", listener, { capture: false });
    guarded.dispatchEvent(new FocusEvent("focusin"));
    guarded.removeEventListener("focusout", unseen);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps capture listeners and other event types", () => {
    const capture = vi.fn();
    const click = vi.fn();
    guardSheetFocusListeners(fresh());
    const object = vi.fn();
    guarded.addEventListener("focusin", capture, true);
    guarded.addEventListener("focusin", object, { capture: true });
    guarded.addEventListener("click", click);
    guarded.dispatchEvent(new FocusEvent("focusin"));
    guarded.click();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(object).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    guarded.removeEventListener("focusin", capture, true);
    guarded.removeEventListener("click", click);
    guarded.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("runs a focusout listener while open, and skips it once closed or ending", () => {
    const fn = vi.fn();
    const object = { handleEvent: vi.fn() };
    guardSheetFocusListeners(fresh());
    guarded.addEventListener("focusout", fn);
    guarded.addEventListener("focusout", object);
    guarded.dispatchEvent(new FocusEvent("focusout"));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(object.handleEvent).toHaveBeenCalledTimes(1);
    guarded.setAttribute("data-closed", "");
    guarded.dispatchEvent(new FocusEvent("focusout"));
    guarded.removeAttribute("data-closed");
    guarded.setAttribute("data-ending-style", "");
    guarded.dispatchEvent(new FocusEvent("focusout"));
    expect(fn).toHaveBeenCalledTimes(1);
    guarded.removeAttribute("data-ending-style");
    guarded.removeEventListener("focusout", fn);
    guarded.dispatchEvent(new FocusEvent("focusout"));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("calls a focusout listener on the popup, once for a repeated add, and ignores a null listener", () => {
    const spy = vi.fn();
    guardSheetFocusListeners(fresh());
    guarded.addEventListener("focusout", spy);
    guarded.addEventListener("focusout", spy);
    guarded.addEventListener("focusout", null as unknown as EventListener);
    guarded.removeEventListener("focusout", null as unknown as EventListener);
    guarded.dispatchEvent(new FocusEvent("focusout"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.contexts[0]).toBe(guarded);
  });

  it("hands the popup its own listener methods back when the sheet unmounts", async () => {
    const { rerender } = await render(
      <Sheet title="Save" open onOpenChange={() => {}}>
        <Body />
      </Sheet>,
    );
    await expect.element(page.getByRole("dialog", { name: "Save" })).toBeVisible();
    const element = popup()!;
    expect(Object.prototype.hasOwnProperty.call(element, "addEventListener")).toBe(true);
    await rerender(<div />);
    expect(Object.prototype.hasOwnProperty.call(element, "addEventListener")).toBe(false);
  });

  it("puts the popup's own methods back, whether or not it had its own", () => {
    const bare = fresh();
    const undo = guardSheetFocusListeners(bare);
    expect(Object.getOwnPropertyDescriptor(bare, "addEventListener")).toBeDefined();
    undo();
    expect(Object.getOwnPropertyDescriptor(bare, "addEventListener")).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(bare, "removeEventListener")).toBeUndefined();

    const own = fresh();
    const add = vi.fn();
    const remove = vi.fn();
    Object.defineProperty(own, "addEventListener", { value: add, configurable: true, writable: true });
    Object.defineProperty(own, "removeEventListener", { value: remove, configurable: true, writable: true });
    guardSheetFocusListeners(own)();
    expect(own.addEventListener).toBe(add);
    expect(own.removeEventListener).toBe(remove);
  });
});

describe("guardCompositeTouchEnd", () => {
  it("marks a touched composite item focusable until released or microtasked, and leaves inputs, non-composite elements, and outside items alone (#5022)", async () => {
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;inset:0;padding:16px;background:white;z-index:9999";
    const inside = document.createElement("div");
    const option = document.createElement("div");
    option.setAttribute("role", "option");
    option.style.cssText = "width:120px;height:40px;display:flex;align-items:center";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    option.append(svg);

    const menuitem = document.createElement("div");
    menuitem.setAttribute("role", "menuitem");
    menuitem.setAttribute("tabindex", "-1");
    menuitem.style.cssText = "width:120px;height:40px";
    menuitem.textContent = "Menu item";

    const cell = document.createElement("div");
    cell.setAttribute("role", "gridcell");
    cell.style.cssText = "width:120px;height:40px";
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    editable.style.cssText = "width:120px;height:40px";
    cell.append(editable);

    const inputCell = document.createElement("div");
    inputCell.setAttribute("role", "gridcell");
    inputCell.style.cssText = "width:120px;height:40px";
    const input = document.createElement("input");
    input.style.cssText = "width:120px;height:36px;display:block";
    inputCell.append(input);

    const plain = document.createElement("div");
    plain.style.cssText = "width:120px;height:36px";
    plain.textContent = "Plain";

    inside.append(option, menuitem, cell, inputCell, plain);

    const outside = document.createElement("div");
    outside.setAttribute("role", "option");
    outside.style.cssText = "width:120px;height:40px";
    outside.textContent = "Outside";

    container.append(inside, outside);
    document.body.append(container);
    try {
      const center = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      };
      const fakeTouch = (pt?: { clientX: number; clientY: number }) => ({
        currentTarget: inside,
        changedTouches: pt ? [pt] : [],
      });

      // Empty changedTouches and off-screen coordinates are no-ops.
      guardCompositeTouchEnd(fakeTouch());
      guardCompositeTouchEnd(fakeTouch({ clientX: -9999, clientY: -9999 }));
      expect(option.getAttribute("tabindex")).toBeNull();

      // Native input inside a composite cell, contentEditable inside a gridcell, plain div, and an outside option are left untouched.
      guardCompositeTouchEnd(fakeTouch(center(input)));
      expect(inputCell.getAttribute("tabindex")).toBeNull();
      guardCompositeTouchEnd(fakeTouch(center(editable)));
      expect(cell.getAttribute("tabindex")).toBeNull();
      guardCompositeTouchEnd(fakeTouch(center(plain)));
      expect(plain.getAttribute("tabindex")).toBeNull();
      guardCompositeTouchEnd(fakeTouch(center(outside)));
      expect(outside.getAttribute("tabindex")).toBeNull();

      // Tapping an SVG child inside a bare [role="option"] sets tabindex="0", and release restores null synchronously;
      // a stale microtask does not clobber a tabindex set afterward.
      guardCompositeTouchEnd(fakeTouch(center(svg)));
      expect(option.getAttribute("tabindex")).toBe("0");
      releaseCompositeTouchEnd();
      expect(option.getAttribute("tabindex")).toBeNull();
      option.setAttribute("tabindex", "0");
      await Promise.resolve();
      expect(option.getAttribute("tabindex")).toBe("0");
      option.removeAttribute("tabindex");

      // A subsequent guardCompositeTouchEnd releases the previous item synchronously before checking the new target.
      guardCompositeTouchEnd(fakeTouch(center(svg)));
      expect(option.getAttribute("tabindex")).toBe("0");
      guardCompositeTouchEnd(fakeTouch(center(plain)));
      expect(option.getAttribute("tabindex")).toBeNull();

      // A composite item with tabindex="-1" restores to "-1" via microtask when release is not called explicitly.
      guardCompositeTouchEnd(fakeTouch(center(menuitem)));
      expect(menuitem.getAttribute("tabindex")).toBe("0");
      await Promise.resolve();
      expect(menuitem.getAttribute("tabindex")).toBe("-1");
    } finally {
      releaseCompositeTouchEnd();
      container.remove();
    }
  });

  it("forwards consumer onTouchEnd handlers on SheetPortal and SheetPopup while guarding composite touches (#5022)", async () => {
    const seen: string[] = [];
    await render(
      <SheetRoot open onOpenChange={() => {}}>
        <SheetPortal onTouchEnd={() => seen.push(`portal:${document.querySelector('[role="option"]')!.getAttribute("tabindex")}`)}>
          <SheetBackdrop />
          <SheetViewport>
            <SheetPopup onTouchEnd={() => seen.push(`popup:${document.querySelector('[role="option"]')!.getAttribute("tabindex")}`)}>
              <SheetTitle>Touch parts</SheetTitle>
              <SheetContent>
                <div role="option" aria-selected={false} style={{ height: 40 }}>
                  Choice
                </div>
              </SheetContent>
            </SheetPopup>
          </SheetViewport>
        </SheetPortal>
      </SheetRoot>,
    );
    await expect.element(page.getByRole("dialog", { name: "Touch parts" })).toBeVisible();
    const choice = document.querySelector<HTMLElement>('[role="option"]')!;
    const rect = choice.getBoundingClientRect();
    const touchEnd = new Event("touchend", { bubbles: true, cancelable: true });
    Object.defineProperty(touchEnd, "changedTouches", { value: [{ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }] });
    await act(async () => {
      choice.dispatchEvent(touchEnd);
    });
    expect(seen).toEqual(["popup:0", "portal:null"]);
    expect(choice.getAttribute("tabindex")).toBeNull();
  });
});
