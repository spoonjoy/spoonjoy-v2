import axe from "axe-core";
import { createRef, StrictMode, useEffect, useState, type AnchorHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Button } from "~/components/ouro/button/button";
import { Tooltip } from "~/components/ouro/tooltip/tooltip";
import {
  Menu,
  MenuBar,
  MenuCheckboxItem,
  MenuEntries,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  type MenuEntry,
  type MenuProps,
} from "~/components/ouro/menu/menu";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { DialogBackdrop, DialogClose, DialogPopup, DialogPortal, DialogRoot, DialogTitle, DialogTrigger, DialogViewport } from "~/components/ouro/dialog/dialog-parts";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { act } from "~/lib/ouro/testing/act";
import { drawn, expectFirstFramesInPlace, placeFarBelow, recordPopupFrames } from "~/lib/ouro/testing/popup-frames";
import { settled as settledBox } from "~/lib/ouro/testing/settled";
import { holdFrames } from "~/lib/ouro/testing/frames";
import { pressTab } from "~/lib/ouro/testing/tab";
import { pressDuringScroll } from "~/lib/ouro/testing/press";
import { isTransparent } from "~/lib/ouro/testing/color";
import { audit, axeExclude, describeFindings } from "~/lib/ouro/testing/axe";

/** Whether the element is what a press at its centre would reach. */
const onTop = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
};

/** The colour behind an element: the nearest background around it that is not transparent. */
function behind(element: Element): string {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return "rgb(255, 255, 255)";
}


/**
 * Gives every Base UI focus guard on the page the role WebKit on Apple platforms gives it, where Base UI's FocusGuard
 * makes it a button for VoiceOver and drops its aria-hidden. CI's WebKit runs on Linux, where the guards stay hidden.
 */
function guardsAsOnApple(): void {
  for (const guard of document.querySelectorAll("[data-base-ui-focus-guard]")) {
    guard.setAttribute("role", "button");
    guard.removeAttribute("aria-hidden");
  }
}

/** The gate's findings on the page, but for content outside a landmark: these tests render no main. */
async function structureFindings() {
  return (await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) })).filter((finding) => finding.rule !== "region");
}

/** The menu bar's or a menu's own focus guards: the ones in it, not in a popup it owns. */
function guardsIn(element: Element): Element[] {
  return [...element.querySelectorAll("[data-base-ui-focus-guard]")];
}


// Runs in Chromium and WebKit.

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode, parent: Element = document.body) {
  const host = document.createElement("div");
  host.style.padding = "160px 400px";
  parent.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, rerender: (next: ReactNode) => act(async () => root.render(next)) };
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
  delete (navigator as { userAgentData?: unknown }).userAgentData;
  delete (navigator as { platform?: unknown }).platform;
});

/** Pretends the browser runs on `platform`, through the modern API and the legacy one, so a shortcut's form is deterministic. */
function onPlatform(platform: "macOS" | "Windows" | "Linux") {
  const legacy = { macOS: "MacIntel", Windows: "Win32", Linux: "Linux x86_64" }[platform];
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: { platform } });
  Object.defineProperty(navigator, "platform", { configurable: true, value: legacy });
}

const warnings = () => warn.mock.calls.map((call: unknown[]) => call[0]);
const menus = () => [...document.querySelectorAll<HTMLElement>('[data-ouro="menu"]')];
const menu = () => menus()[0] ?? null;
const trigger = () => document.querySelector<HTMLElement>('[data-ouro="button"]')!;

// First in this file's fresh page, before any focus key or pointer press.
it("keeps an Enter-opened menu highlighted before a focus key and rings its item on the first arrow", async () => {
  expect(document.documentElement.hasAttribute("data-ouro-input-seen")).toBe(false);
  await render(<Menu trigger={<Button>Account</Button>}><MenuItem onClick={() => {}}>Edit</MenuItem><MenuItem onClick={() => {}}>Duplicate</MenuItem></Menu>);
  trigger().focus();
  await userEvent.keyboard("{Enter}");
  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  await expect.element(edit).toHaveAttribute("data-highlighted");
  await expect.poll(() => document.activeElement).toBe(edit.element());
  expect(edit.element().hasAttribute("data-ouro-pressed-focus")).toBe(false);
  expect(getComputedStyle(edit.element()).outlineStyle).toBe("none");
  expect(getComputedStyle(edit.element()).backgroundColor).not.toBe(behind(edit.element()));
  await userEvent.keyboard("{ArrowDown}");
  const duplicate = page.getByRole("menuitem", { name: "Duplicate", exact: true });
  await expect.element(duplicate).toHaveAttribute("data-highlighted");
  await expect.poll(() => document.activeElement).toBe(duplicate.element());
  expect(duplicate.element().hasAttribute("data-ouro-pressed-focus")).toBe(false);
  expect(getComputedStyle(duplicate.element()).outlineStyle).toBe("solid");
  expect(getComputedStyle(duplicate.element()).outlineWidth).toBe("2px");
});

describe("Menu current-page forced colors", () => {
  afterEach(() => document.documentElement.removeAttribute("dir"));
  /** The highlighted item's fill against its popup's, under forced colours, which paint plain fills in the canvas colour. */
  const highlightShows = (highlighted: Element) => getComputedStyle(highlighted).backgroundColor !== behind(highlighted);

  it("shows the highlighted item in the system's highlight colours, where its fill is dropped", async () => {
    await render(<Menu trigger={<Button>Account</Button>}><MenuItem onClick={() => {}}>Edit</MenuItem><MenuItem onClick={() => {}}>Duplicate</MenuItem></Menu>);
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
    await expect.element(edit).toHaveAttribute("data-highlighted");
    await commands.emulateMedia({ forcedColors: "active" });
    expect(highlightShows(edit.element())).toBe(true);
    expect(getComputedStyle(edit.element()).color).not.toBe(getComputedStyle(page.getByRole("menuitem", { name: "Duplicate", exact: true }).element()).color);
  });

  for (const direction of ["ltr", "rtl"] as const) {
    it(`keeps its ${direction} start-edge mark visible in the system palette`, async () => {
      document.documentElement.dir = direction;
      await render(<Menu trigger={<Button>Account</Button>}><MenuItem href="/settings" current>Settings</MenuItem></Menu>);
      await userEvent.click(trigger());
      const current = page.getByRole("menuitem", { name: "Settings", exact: true });
      await expect.element(current).toBeVisible();
      await commands.emulateMedia({ forcedColors: "active" });
      expect(matchMedia("(forced-colors: active)").matches).toBe(true);
      const marker = getComputedStyle(current.element(), "::before");
      expect(marker[direction === "rtl" ? "borderRightWidth" : "borderLeftWidth"]).toBe("2px");
      expect(marker.borderInlineStartColor).toBe(getComputedStyle(current.element()).color);
      expect(marker.borderInlineStartColor).not.toBe(getComputedStyle(current.element()).backgroundColor);
    });
  }
});
const item = (name: string) => page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Waits until the open menu has finished any entrance. */
async function settled() {
  await expect
    .poll(() => {
      const element = menu();
      return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
    })
    .toBe(true);
  return menu()!;
}

const basicItems = (
  <>
    <MenuItem onClick={() => {}}>Edit</MenuItem>
    <MenuItem onClick={() => {}}>Duplicate</MenuItem>
  </>
);

async function openDropdown(props: Partial<MenuProps> = {}, children: ReactNode = basicItems) {
  await render(
    <Menu trigger={<Button>Actions</Button>} {...(props as object)}>
      {children}
    </Menu>,
  );
  await userEvent.click(trigger());
  return settled();
}

describe("Menu dropdown", () => {
  it("opens a menu below its trigger, aligned to its start, named by the trigger", async () => {
    const element = await openDropdown();
    await expect.element(page.getByRole("menu", { name: "Actions" })).toBeVisible();
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(element.getAttribute("data-ouro-presentation")).toBe("menu");
    const box = element.getBoundingClientRect();
    const anchor = trigger().getBoundingClientRect();
    expect(Math.abs(box.top - anchor.bottom - 4)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.left - anchor.left)).toBeLessThanOrEqual(1);
    expect(document.querySelector('[data-ouro="menu-backdrop"]')).toBeNull();
  });

  it("keeps the popup inside collisionBoundary, short of its edge by collisionPadding, where the viewport would let it reach further", async () => {
    const free = (await openDropdown({ className: "w-[320px]" })).getBoundingClientRect();
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    for (const node of mounted) node.remove();
    mounted = [];
    const element = await openDropdown({ className: "w-[320px]", collisionBoundary: new DOMRect(0, 0, 700, 800), collisionPadding: 40 });
    const box = element.getBoundingClientRect();
    expect(free.right).toBeGreaterThan(660);
    expect(box.right).toBeLessThanOrEqual(660 + 1);
    expect(box.left).toBeGreaterThanOrEqual(40 - 1);
  });

  it("runs an item's onClick, closes and returns focus to the trigger after a mouse open", async () => {
    // Safari does not focus a button on click, so focus must go back to the trigger by name.
    const onClick = vi.fn();
    await openDropdown({}, <MenuItem onClick={onClick}>Edit</MenuItem>);
    await userEvent.click(item("Edit"));
    expect(onClick).toHaveBeenCalledOnce();
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
  });

  it("ignores a held Space's repeats in a tab list, where Base UI clicks a button as Space goes down", async () => {
    await render(
      <BaseTabs.Root defaultValue="first">
        <BaseTabs.List aria-label="Parts">
          <BaseTabs.Tab value="first">First</BaseTabs.Tab>
          <Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>
        </BaseTabs.List>
      </BaseTabs.Root>,
    );
    trigger().focus();
    const space = (repeat: boolean) => act(async () => void trigger().dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat, bubbles: true, cancelable: true })));
    await space(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    await space(false);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    await settled();
  });

  it("leaves focus with the action destination when the menu finishes closing", async () => {
    const destination = createRef<HTMLButtonElement>();
    const content = (open: boolean) => (
      <>
        <Menu open={open} onOpenChange={() => {}} trigger={<Button>Actions</Button>}>
          {basicItems}
        </Menu>
        <button ref={destination}>Next action</button>
      </>
    );
    const { rerender } = await render(content(true));
    await settled();
    await expect.poll(() => menu()?.contains(document.activeElement)).toBe(true);
    destination.current!.focus();
    expect(document.activeElement).toBe(destination.current);
    await rerender(content(false));
    await expect.poll(menu).toBeNull();
    await nextFrame();
    expect(document.activeElement).toBe(destination.current);
  });

  it("opens from the keyboard on its first item, moves with the arrows and closes on Escape", async () => {
    await render(<Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>);
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect.poll(() => document.activeElement?.textContent).toBe("Edit");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Duplicate");
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it.each([
    ["top", "end"],
    ["right", "start"],
  ] as const)("sits on side %s, aligned %s", async (side, align) => {
    const element = await openDropdown({ side, align });
    const box = element.getBoundingClientRect();
    const anchor = trigger().getBoundingClientRect();
    if (side === "top") expect(Math.abs(anchor.top - box.bottom - 4)).toBeLessThanOrEqual(1);
    if (side === "right") expect(Math.abs(box.left - anchor.right - 4)).toBeLessThanOrEqual(1);
    if (align === "end") expect(Math.abs(box.right - anchor.right)).toBeLessThanOrEqual(1);
    if (align === "start") expect(Math.abs(box.top - anchor.top)).toBeLessThanOrEqual(1);
  });

  it("is at least 12rem wide, and className sets layout", async () => {
    expect((await openDropdown()).getBoundingClientRect().width).toBeGreaterThanOrEqual(192);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    expect((await openDropdown({ className: "w-80" })).getBoundingClientRect().width).toBe(320);
  });

  it("keeps the trigger's own ref and onClick", async () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    await render(
      <Menu
        trigger={
          <Button ref={ref} onClick={onClick}>
            Actions
          </Button>
        }
      >
        {basicItems}
      </Menu>,
    );
    expect(ref.current).toBe(trigger());
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    await settled();
  });

  it("shares its trigger with a Tooltip, which still shows on hover", async () => {
    await render(
      <Menu
        trigger={
          <Tooltip content="More actions">
            <Button aria-label="More">…</Button>
          </Tooltip>
        }
      >
        {basicItems}
      </Menu>,
    );
    const button = page.getByRole("button", { name: "More" });
    await userEvent.hover(button);
    await expect.poll(() => document.querySelector('[data-ouro="tooltip"]')?.textContent).toBe("More actions");
    await userEvent.click(button);
    await settled();
    expect(button.element().getAttribute("aria-haspopup")).toBe("menu");
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    expect(warnings()).toEqual([]);
  });

  it("can be controlled with open and onOpenChange", async () => {
    function Controlled() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <span data-testid="state">{open ? "open" : "closed"}</span>
          <Menu trigger={<Button>Actions</Button>} open={open} onOpenChange={setOpen}>
            {basicItems}
          </Menu>
        </>
      );
    }
    await render(<Controlled />);
    await userEvent.click(trigger());
    await settled();
    expect(page.getByTestId("state").element().textContent).toBe("open");
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    expect(page.getByTestId("state").element().textContent).toBe("closed");
  });
});

describe("Menu items", () => {
  for (const gap of [8, 12]) {
    it(`keeps focused and highlighted items ${gap}px clear of the popup edge when the theme sets that gap`, async () => {
      const root = document.documentElement;
      const previous = root.style.getPropertyValue("--ouro-gap-min");
      root.style.setProperty("--ouro-gap-min", `${gap}px`);
      try {
        await render(<Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>);
        trigger().focus();
        await userEvent.keyboard("{Enter}");
        const popup = await settled();
        const first = item("Edit").element();
        const last = item("Duplicate").element();
        expect(document.activeElement).toBe(first);
        const edges = () => {
          const outer = popup.getBoundingClientRect();
          const top = first.getBoundingClientRect();
          const bottom = last.getBoundingClientRect();
          return [top.top - outer.top, top.left - outer.left, outer.right - top.right, outer.bottom - bottom.bottom];
        };
        for (const distance of edges()) expect(distance).toBeGreaterThanOrEqual(gap - 0.1);
        await userEvent.hover(last);
        await expect.element(item("Duplicate")).toHaveAttribute("data-highlighted");
        for (const distance of edges()) expect(distance).toBeGreaterThanOrEqual(gap - 0.1);
      } finally {
        if (previous) root.style.setProperty("--ouro-gap-min", previous);
        else root.style.removeProperty("--ouro-gap-min");
      }
    });
  }

  it("shows an entry's icon before its label, at 16px, out of its name", async () => {
    const icon = (
      <svg viewBox="0 0 16 16" data-testid="pencil">
        <path d="M2 14 14 2" />
      </svg>
    );
    await render(<Menu trigger={<Button>Actions</Button>} items={[{ label: "Edit", icon, onClick: () => {} }, { label: "Copy link" }]} />);
    await userEvent.click(page.getByRole("button", { name: "Actions" }));
    await expect.element(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
    const edit = item("Edit").element() as HTMLElement;
    const svg = edit.querySelector("svg")!;
    expect(svg.closest("[data-ouro-menu-icon]")!.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getBoundingClientRect().width).toBe(16);
    const text = document.createRange();
    const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && walker.currentNode.textContent !== "Edit");
    text.selectNodeContents(walker.currentNode);
    expect(svg.getBoundingClientRect().right).toBeLessThan(text.getBoundingClientRect().left);
    expect(item("Copy link").element().querySelector("[data-ouro-menu-icon]")).toBeNull();
  });

  it("shows a submenu's icon before its label, level with an item's, out of its name", async () => {
    const icon = (name: string) => (
      <svg viewBox="0 0 16 16" data-testid={name}>
        <path d="M2 14 14 2" />
      </svg>
    );
    await render(
      <Menu
        trigger={<Button>Actions</Button>}
        items={[
          { label: "Pin", icon: icon("pin"), onClick: () => {} },
          { type: "submenu", label: "Move to", icon: icon("folder"), items: [{ label: "Favorites" }] },
          { type: "submenu", label: "Share", items: [{ label: "Copy link" }] },
        ]}
      />,
    );
    await userEvent.click(page.getByRole("button", { name: "Actions" }));
    await expect.element(item("Move to")).toBeVisible();
    const trigger = item("Move to").element() as HTMLElement;
    const svg = trigger.querySelector("svg")!;
    expect(svg.closest("[data-ouro-menu-icon]")!.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getBoundingClientRect().width).toBe(16);
    expect(svg.getBoundingClientRect().left).toBe((item("Pin").element() as HTMLElement).querySelector("svg")!.getBoundingClientRect().left);
    expect(page.getByRole("menuitem", { name: "Move to", exact: true }).query()).not.toBeNull();
    expect(item("Share").element().querySelector("[data-ouro-menu-icon]")).toBeNull();
  });

  it("sets an entry's axAction as data-ax-action on its item or checkbox item, and nothing without one", async () => {
    const items: MenuEntry[] = [
      { label: "Mute", axAction: "mute" },
      { type: "checkbox", label: "Captions", axAction: "toggle-captions" },
      { label: "Leave" },
      { type: "checkbox", label: "Noise suppression" },
    ];
    await render(<Menu trigger={<Button>Call</Button>} items={items} />);
    await userEvent.click(page.getByRole("button", { name: "Call" }));
    await expect.element(page.getByRole("menuitem", { name: "Mute" })).toHaveAttribute("data-ax-action", "mute");
    // Its part attributes stay as they were.
    await expect.element(page.getByRole("menuitem", { name: "Mute" })).toHaveAttribute("data-ouro-control", "menu");
    await expect.element(page.getByRole("menuitem", { name: "Mute" })).toHaveAttribute("data-ouro-part", "item");
    await expect.element(page.getByRole("menuitemcheckbox", { name: "Captions" })).toHaveAttribute("data-ax-action", "toggle-captions");
    await expect.element(page.getByRole("menuitem", { name: "Leave" })).not.toHaveAttribute("data-ax-action");
    await expect.element(page.getByRole("menuitemcheckbox", { name: "Noise suppression" })).not.toHaveAttribute("data-ax-action");
  });

  it("shows a shortcut with Kbd at the end of the item", async () => {
    await openDropdown({}, <MenuItem shortcut={["mod", "e"]}>Edit</MenuItem>);
    const kbd = item("Edit").element().querySelector<HTMLElement>('[data-ouro="kbd"]')!;
    expect(kbd).not.toBeNull();
    expect(kbd.textContent).toMatch(/E$/);
    const box = item("Edit").element().getBoundingClientRect();
    expect(Math.abs(kbd.getBoundingClientRect().right - (box.right - 8))).toBeLessThanOrEqual(1);
  });

  it("paints tone destructive in the destructive color", async () => {
    await openDropdown({}, <MenuItem tone="destructive">Delete</MenuItem>);
    const element = item("Delete").element() as HTMLElement;
    expect(element.getAttribute("data-tone")).toBe("destructive");
    const probe = document.createElement("span");
    probe.style.color = "color-mix(in oklab, var(--destructive) 80%, var(--foreground))";
    document.body.append(probe);
    mounted.push(probe);
    expect(getComputedStyle(element).color).toBe(getComputedStyle(probe).color);
  });

  it("keeps the shortcut out of the item's name and announces it with aria-keyshortcuts", async () => {
    onPlatform("macOS");
    await openDropdown(
      {},
      <>
        <MenuItem shortcut={["mod", "shift", "e"]}>Edit</MenuItem>
        <MenuCheckboxItem shortcut={["alt", "backspace"]}>Pin</MenuCheckboxItem>
      </>,
    );
    const edit = page.getByRole("menuitem", { name: "Edit", exact: true }).element();
    expect(edit.getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+E");
    expect(edit.querySelector('[data-ouro="kbd"]')!.getAttribute("aria-hidden")).toBe("true");
    const pin = page.getByRole("menuitemcheckbox", { name: "Pin", exact: true }).element();
    expect(pin.getAttribute("aria-keyshortcuts")).toBe("Alt+Backspace");
  });

  it("lets a modifier-click on an href item through, so the browser opens the link in a new tab", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem href="/recipes/1">Open recipe</MenuItem>
        <MenuItem href="https://example.com/recipes">Website</MenuItem>
      </Menu>,
    );
    const prevented: boolean[] = [];
    // Runs after every handler of the page; it records the outcome, then keeps the test page from opening tabs.
    const record = (event: MouseEvent) => {
      prevented.push(event.defaultPrevented);
      event.preventDefault();
    };
    window.addEventListener("click", record);
    try {
      for (const name of ["Open recipe", "Website"]) {
        await userEvent.click(trigger());
        await settled();
        await userEvent.click(item(name), { modifiers: ["ControlOrMeta"] });
        await expect.poll(menu).toBeNull();
      }
    } finally {
      window.removeEventListener("click", record);
    }
    expect(prevented.slice(-2)).toEqual([false, false]);
  });

  it("marks a link item as the current page with current, and shows it", async () => {
    await render(
      <Menu trigger={<Button>Settings</Button>}>
        <MenuItem href="/settings/profile">Profile</MenuItem>
        <MenuItem href="/settings/billing" current>
          Billing
        </MenuItem>
        <MenuItem onClick={() => {}} current>
          Sign out
        </MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    const element = (name: string) => item(name).element() as HTMLElement;
    expect(element("Billing").getAttribute("aria-current")).toBe("page");
    expect(element("Profile").hasAttribute("aria-current")).toBe(false);
    // Only a link can be the current page.
    expect(element("Sign out").hasAttribute("aria-current")).toBe(false);
  });

  it("tells the current item from the highlighted one without relying on color", async () => {
    await render(
      <Menu trigger={<Button>Settings</Button>}>
        <MenuItem href="/settings/profile">Profile</MenuItem>
        <MenuItem href="/settings/billing" current>
          Billing
        </MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    const element = (name: string) => item(name).element() as HTMLElement;
    const look = (target: HTMLElement) => {
      const style = getComputedStyle(target);
      return { background: style.backgroundColor, weight: style.fontWeight, bar: getComputedStyle(target, "::before").width };
    };
    element("Profile").setAttribute("data-highlighted", "");
    element("Billing").removeAttribute("data-highlighted");
    const highlighted = look(element("Profile"));
    const current = look(element("Billing"));
    // The highlight is a tint; the current page is a heavier label with a bar at the start edge.
    expect(isTransparent(highlighted.background)).toBe(false);
    expect(isTransparent(current.background)).toBe(true);
    expect(Number(current.weight)).toBeGreaterThan(Number(highlighted.weight));
    expect(parseFloat(current.bar)).toBeGreaterThan(0);
    expect(highlighted.bar).not.toBe(current.bar);
  });

  it("renders href as a link through OuroProvider's linkComponent, and closes on click", async () => {
    const seen: string[] = [];
    function AppLink(props: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
      seen.push(props.href);
      return <a {...props} data-app-link="" onClick={(event) => (event.preventDefault(), props.onClick?.(event))} />;
    }
    await render(
      <OuroProvider linkComponent={AppLink}>
        <Menu trigger={<Button>Actions</Button>}>
          <MenuItem href="/recipes/1">Open recipe</MenuItem>
          <MenuItem href="https://example.com" disabled>
            Website
          </MenuItem>
        </Menu>
      </OuroProvider>,
    );
    await userEvent.click(trigger());
    await settled();
    const link = item("Open recipe").element();
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/recipes/1");
    expect(link.hasAttribute("data-app-link")).toBe(true);
    expect(seen).toContain("/recipes/1");
    // A disabled link is a disabled item, with no href to follow.
    const disabled = item("Website").element();
    expect(disabled.hasAttribute("href")).toBe(false);
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(link);
    await expect.poll(menu).toBeNull();
  });

  it("keeps a checkbox item's mark its size and where it sits, with the room its label keeps, at a compact --spacing", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuCheckboxItem defaultChecked>Show ingredients</MenuCheckboxItem>
        <MenuItem>Print</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    const measure = () => {
      const item = page.getByRole("menuitemcheckbox", { name: /Show ingredients/ }).element() as HTMLElement;
      const mark = item.querySelector("[data-ouro-menu-indicator]")!.getBoundingClientRect();
      const label = item.querySelector("[data-ouro-menu-label]")!.getBoundingClientRect();
      const start = item.getBoundingClientRect().left;
      return { size: [mark.width, mark.height], markAt: Math.round(mark.left - start), labelAt: Math.round(label.left - start) };
    };
    const roomy = measure();
    expect(roomy).toEqual({ size: [16, 16], markAt: 8, labelAt: 32 });
    // The menu is portaled out of the test's host, so the spacing scale is set on the page to reach it.
    document.documentElement.style.setProperty("--spacing", "0.2rem");
    try {
      expect(measure()).toEqual(roomy);
    } finally {
      document.documentElement.style.removeProperty("--spacing");
    }
  });

  it("toggles a checkbox item and stays open", async () => {
    const onCheckedChange = vi.fn();
    await openDropdown(
      {},
      <MenuCheckboxItem defaultChecked onCheckedChange={onCheckedChange} shortcut={["mod", "b"]}>
        Show ingredients
      </MenuCheckboxItem>,
    );
    const box = page.getByRole("menuitemcheckbox", { name: /Show ingredients/ });
    expect(box.element().getAttribute("aria-checked")).toBe("true");
    expect(box.element().querySelector("[data-ouro-menu-indicator] svg")).not.toBeNull();
    await userEvent.click(box);
    expect(onCheckedChange).toHaveBeenCalledWith(false);
    expect(box.element().getAttribute("aria-checked")).toBe("false");
    expect(menu()).not.toBeNull();
  });

  it("picks one radio item in a labelled group", async () => {
    const onValueChange = vi.fn();
    await openDropdown(
      {},
      <MenuRadioGroup label="Sort by" defaultValue="name" onValueChange={onValueChange}>
        <MenuRadioItem value="name">Name</MenuRadioItem>
        <MenuRadioItem value="date">Date</MenuRadioItem>
      </MenuRadioGroup>,
    );
    await expect.element(page.getByRole("group", { name: "Sort by" })).toBeVisible();
    const name = page.getByRole("menuitemradio", { name: "Name" });
    const date = page.getByRole("menuitemradio", { name: "Date" });
    expect(name.element().getAttribute("aria-checked")).toBe("true");
    await userEvent.click(date);
    expect(onValueChange).toHaveBeenCalledWith("date");
    expect(date.element().getAttribute("aria-checked")).toBe("true");
    expect(name.element().getAttribute("aria-checked")).toBe("false");
  });

  it("omits the radio group label when none is given", async () => {
    await openDropdown(
      {},
      <MenuRadioGroup defaultValue="name">
        <MenuRadioItem value="name">Name</MenuRadioItem>
      </MenuRadioGroup>,
    );
    expect(document.querySelector('[data-slot="menu-label"]')).toBeNull();
  });

  it("indents every item when the menu has checkbox or radio items, so labels line up", async () => {
    await openDropdown(
      {},
      <>
        <MenuItem>Plain</MenuItem>
        <MenuCheckboxItem>Checked</MenuCheckboxItem>
      </>,
    );
    const plain = item("Plain").element().getBoundingClientRect();
    const plainText = (item("Plain").element().firstChild as Text | null)?.parentElement;
    const range = document.createRange();
    range.selectNodeContents(plainText!);
    const checked = page.getByRole("menuitemcheckbox", { name: "Checked" }).element();
    const label = checked.querySelector<HTMLElement>("[data-ouro-menu-label]")!.getBoundingClientRect();
    const plainLabel = item("Plain").element().querySelector<HTMLElement>("[data-ouro-menu-label]")!.getBoundingClientRect();
    expect(Math.round(plainLabel.left)).toBe(Math.round(label.left));
    expect(plainLabel.left - plain.left).toBeGreaterThan(20);
  });

  it("labels a group, and separates items with a separator", async () => {
    await openDropdown(
      {},
      <>
        <MenuGroup label="Recipe">
          <MenuItem>Edit</MenuItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem>Sign out</MenuItem>
      </>,
    );
    await expect.element(page.getByRole("group", { name: "Recipe" })).toBeVisible();
    expect(menu()!.querySelector('[role="separator"]')).not.toBeNull();
  });

  it("opens a submenu beside its item from the keyboard, and closes it with ArrowLeft", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Share");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => menus().length).toBe(2);
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
    const [parent, child] = menus();
    expect(child!.getBoundingClientRect().left).toBeGreaterThanOrEqual(parent!.getBoundingClientRect().right - 8);
    const item = parent!.querySelector("[data-ouro-part=submenu-trigger]")!;
    const place = child!.closest("[data-ouro=menu-positioner]")!;
    // Beside its item with a gap, not flush against it as a menu at the pointer is.
    await expect.poll(() => place.getBoundingClientRect().left - item.getBoundingClientRect().right).toBeCloseTo(4, 0);
    // The Back item is for the phone sheet only.
    expect(child!.querySelector("[data-ouro-menu-back]")).toBeNull();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => menus().length).toBe(1);
  });

  it.each([
    ["across", 4, 0],
    ["down", 0, 4],
  ])("keeps a submenu the keyboard closed shut under a pointer resting where it was, and opens it once the pointer moves %s", async (_, dx, dy) => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => menus().length).toBe(1);
    const share = document.activeElement as HTMLElement;
    expect(share.textContent).toContain("Share");
    const box = share.getBoundingClientRect();
    const [x, y] = [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)];
    // What a browser sends to a pointer that stayed still while the submenu, which lay under it, closed: the item it now rests on is entered.
    const pointerAt = (left: number, top: number) => {
      share.dispatchEvent(new MouseEvent("mouseenter", { clientX: left, clientY: top }));
      share.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: left, clientY: top }));
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        pointerAt(x, y);
        pointerAt(x, y);
        vi.advanceTimersByTime(2000);
      });
      expect(share.getAttribute("aria-expanded")).toBe("false");
      expect(menus().length).toBe(1);
      await act(async () => {
        pointerAt(x + dx, y + dy);
        vi.advanceTimersByTime(2000);
      });
    } finally {
      vi.useRealTimers();
    }
    await expect.poll(() => share.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a submenu the pointer closed by leaving it as soon as the pointer comes back", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    const share = page.getByRole("menuitem", { name: "Share" });
    await userEvent.hover(share);
    await expect.element(share).toHaveAttribute("aria-expanded", "true");
    // While the pointer heads for the submenu, Base UI marks the menu inert to the pointer; a pointer that moves on still reaches Edit.
    await userEvent.hover(page.getByRole("menuitem", { name: "Edit" }), { force: true });
    await expect.element(share).toHaveAttribute("aria-expanded", "false");
    await userEvent.hover(share);
    await expect.element(share).toHaveAttribute("aria-expanded", "true");
    await commands.parkPointer();
  });

  it("opens a submenu the keyboard closed again from the keyboard", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => menus().length).toBe(1);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
  });

  it("opens a submenu the keyboard closed when its item is clicked where the pointer rests", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => menus().length).toBe(1);
    const share = document.activeElement as HTMLElement;
    const box = share.getBoundingClientRect();
    const at = { clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + box.height / 2) };
    // The pointer enters the item and is held there, then presses it without moving.
    await act(async () => {
      share.dispatchEvent(new MouseEvent("mouseenter", at));
      share.dispatchEvent(new MouseEvent("mousemove", { ...at, bubbles: true }));
    });
    // A mouse's press, as a browser sends it: Base UI leaves a mouse's press on a hover trigger to the hover.
    await act(async () => {
      const mouse = { ...at, bubbles: true, cancelable: true, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true };
      share.dispatchEvent(new PointerEvent("pointerdown", mouse));
      share.dispatchEvent(new MouseEvent("mousedown", { ...mouse, detail: 1 }));
      share.dispatchEvent(new PointerEvent("pointerup", mouse));
      share.dispatchEvent(new MouseEvent("mouseup", { ...mouse, detail: 1 }));
      share.dispatchEvent(new PointerEvent("click", { ...mouse, detail: 1 }));
    });
    await expect.poll(() => share.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a submenu with ArrowLeft in a right-to-left page, where it opens to the left, and closes it with ArrowRight", async () => {
    document.documentElement.dir = "rtl";
    try {
      await render(
        <Menu trigger={<Button>Actions</Button>}>
          <MenuItem>Edit</MenuItem>
          <MenuSub label="Share">
            <MenuItem>Copy link</MenuItem>
          </MenuSub>
        </Menu>,
      );
      trigger().focus();
      await userEvent.keyboard("{Enter}");
      await settled();
      await userEvent.keyboard("{ArrowDown}");
      expect(document.activeElement?.textContent).toContain("Share");
      await userEvent.keyboard("{ArrowLeft}");
      await expect.poll(() => menus().length).toBe(2);
      await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
      const [parent, child] = menus();
      expect(child!.getBoundingClientRect().right).toBeLessThanOrEqual(parent!.getBoundingClientRect().left + 8);
      await userEvent.keyboard("{ArrowRight}");
      await expect.poll(() => menus().length).toBe(1);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it.each(["trigger", "context", "anchor", "bar"] as const)("keeps a %s menu left to right in a left-to-right section of a right-to-left page", async (mode) => {
    document.documentElement.dir = "rtl";
    try {
      const sub = (
        <>
          <MenuItem>Edit</MenuItem>
          <MenuSub label="Share">
            <MenuItem>Copy link</MenuItem>
          </MenuSub>
        </>
      );
      function Anchored() {
        const [anchor, setAnchor] = useState<Element | null>(null);
        return (
          <>
            <Button ref={setAnchor}>Actions</Button>
            {anchor && (
              <Menu anchor={anchor} open onOpenChange={() => {}} aria-label="Actions">
                {sub}
              </Menu>
            )}
          </>
        );
      }
      const menu =
        mode === "trigger" ? (
          <Menu trigger={<Button>Actions</Button>}>{sub}</Menu>
        ) : mode === "context" ? (
          <Menu contextTrigger={<div style={{ width: 200, height: 80 }}>Card</div>}>{sub}</Menu>
        ) : mode === "anchor" ? (
          <Anchored />
        ) : (
          <MenuBar>
            <Menu label="Actions">{sub}</Menu>
          </MenuBar>
        );
      const { host } = await render(<div dir="ltr">{menu}</div>);
      if (mode === "context") {
        const card = host.querySelector<HTMLElement>("div[dir] div")!;
        const box = card.getBoundingClientRect();
        card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 10, clientY: box.top + 10 }));
      } else if (mode !== "anchor") {
        host.querySelector<HTMLElement>("button")!.focus();
        await userEvent.keyboard("{Enter}");
      }
      await settled();
      await expect.poll(() => menus().length).toBe(1);
      page.getByRole("menuitem", { name: "Share" }).element().focus();
      await userEvent.keyboard("{ArrowRight}");
      await expect.poll(() => menus().length).toBe(2);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("keeps an open submenu's focus guards out of its menu, where WebKit on Apple platforms makes them buttons", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    await expect.poll(() => menus().length).toBe(2);
    const [parent, child] = menus();
    expect(guardsIn(parent!)).toHaveLength(2);
    guardsAsOnApple();
    // The parent menu holds items only (aria-required-children).
    await expect.poll(() => guardsIn(parent!).map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden")])).toEqual([
      [null, "true"],
      [null, "true"],
    ]);
    expect(describeFindings(await structureFindings())).toBe("");
    expect(child!.closest("[data-ouro='menu-portal']")).not.toBeNull();
    // Tab still stops on them: they keep their place in the focus order.
    expect(guardsIn(parent!).map((guard) => guard.getAttribute("tabindex"))).toEqual(["0", "0"]);
  });

  it("hides the focus guards around a submenu's items and its parent menu's from VoiceOver's cursor, and Tab still stops on them", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
        <MenuItem>Delete</MenuItem>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    await expect.poll(() => menus().length).toBe(2);
    const [parent, child] = menus();
    const around = (popup: Element) => [...popup.parentElement!.children].filter((element) => element.hasAttribute("data-base-ui-focus-guard"));
    expect(around(child!)).toHaveLength(2);
    expect(around(parent!)).toHaveLength(2);
    guardsAsOnApple();
    for (const popup of [child!, parent!]) {
      await expect.poll(() => around(popup).map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden"), guard.getAttribute("tabindex")])).toEqual([
        [null, "true", "0"],
        [null, "true", "0"],
      ]);
    }
  });

  it("hides the focus guards around a menubar menu's items from VoiceOver's cursor, and Tab still stops on them", async () => {
    await render(
      <MenuBar aria-label="Recipe editor">
        <Menu label="File">
          <MenuItem>New recipe</MenuItem>
        </Menu>
      </MenuBar>,
    );
    document.querySelector<HTMLElement>('[role="menubar"] [role="menuitem"]')!.focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect.poll(() => menus().length).toBe(1);
    const around = [...menus()[0]!.parentElement!.children].filter((element) => element.hasAttribute("data-base-ui-focus-guard"));
    expect(around).toHaveLength(2);
    guardsAsOnApple();
    await expect.poll(() => around.map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden"), guard.getAttribute("tabindex")])).toEqual([
      [null, "true", "0"],
      [null, "true", "0"],
    ]);
  });

  it("keeps a menubar's open menu out of the bar for screen readers, and a submenu in its menu", async () => {
    await render(
      <MenuBar aria-label="Recipe editor">
        <Menu label="File">
          <MenuItem>New recipe</MenuItem>
          <MenuSub label="Share">
            <MenuItem>Copy link</MenuItem>
          </MenuSub>
        </Menu>
      </MenuBar>,
    );
    const file = document.querySelector<HTMLElement>('[role="menubar"] [role="menuitem"]')!;
    const bar = file.closest('[role="menubar"]')!;
    // Opened twice, since each opening mounts the popup and the element that owned it again.
    for (let opening = 0; opening < 2; opening++) {
      file.focus();
      await userEvent.keyboard("{Enter}");
      await settled();
      await expect.poll(() => menus().length).toBe(1);
      await expect.poll(() => guardsIn(bar).length).toBe(2);
      expect(bar.querySelectorAll("[aria-owns], [role=group]")).toHaveLength(0);
      if (opening === 0) {
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => menus().length).toBe(0);
      }
    }
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    await expect.poll(() => menus().length).toBe(2);
    const owner = menus()[0]!.querySelector("[aria-owns]")!;
    expect(document.getElementById(owner.getAttribute("aria-owns")!)!.contains(menus()[1]!)).toBe(true);
  });

  /**
   * Gives the guards around a trigger their role as they are made: on Apple platforms they have it before the menu's
   * positioner mounts. The other guards name their place in `data-type`.
   */
  function triggerGuardsAsOnApple() {
    const setAttribute = Element.prototype.setAttribute;
    return vi.spyOn(Element.prototype, "setAttribute").mockImplementation(function (this: Element, name: string, value: string) {
      setAttribute.call(this, name, value);
      if (name !== "data-base-ui-focus-guard" || this.hasAttribute("data-type")) return;
      setAttribute.call(this, "role", "button");
      this.removeAttribute("aria-hidden");
    });
  }

  it("hides a dropdown's focus guards from VoiceOver's cursor, around its items and beside its trigger, and leaves other popups' guards alone", async () => {
    const early = triggerGuardsAsOnApple();
    const menu = (open: boolean) => (
      <>
        <span data-testid="other" data-type="inside" data-base-ui-focus-guard="" tabIndex={0} />
        <p>Recipe</p>
        <Menu trigger={<Button>Actions</Button>} open={open} onOpenChange={() => {}}>
          <MenuItem>Edit</MenuItem>
        </Menu>
      </>
    );
    const own = () => guardsIn(document.body).filter((guard) => guard.getAttribute("data-testid") !== "other");
    const expectHidden = async () => {
      await expect.poll(own).toHaveLength(6);
      expect(own()).toContain(trigger().previousElementSibling);
      expect(own()).toContain(trigger().nextElementSibling);
      await expect
        .poll(() => own().map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden"), guard.getAttribute("tabindex")]))
        .toEqual(own().map(() => [null, "true", "0"]));
    };
    const r = await render(menu(true));
    await expectHidden();
    early.mockRestore();
    // An item given its role in the same moment keeps it.
    const item = menus()[0]!.querySelector('[role="menuitem"]')!;
    item.setAttribute("role", "menuitem");
    guardsAsOnApple();
    await expectHidden();
    expect([item.getAttribute("role"), item.getAttribute("aria-hidden")]).toEqual(["menuitem", null]);
    expect(document.querySelector('[data-testid="other"]')!.getAttribute("role")).toBe("button");
    // Nothing is added around the trigger, so an app's layout still reaches it.
    expect(document.querySelector("[data-ouro-menu-guards]")).toBeNull();
    // Opened again at once, while it closes, and then after it has closed: the trigger's guards are new ones each time.
    for (const closed of [false, true]) {
      const before = trigger().previousElementSibling;
      const positioner = document.querySelector('[data-ouro="menu-positioner"]');
      await r.rerender(menu(false));
      if (closed) await expect.poll(() => document.querySelector('[data-ouro="menu-positioner"]')).toBeNull();
      await r.rerender(menu(true));
      if (!closed) expect(document.querySelector('[data-ouro="menu-positioner"]')).toBe(positioner);
      await expect.poll(own).toHaveLength(6);
      expect(trigger().previousElementSibling).not.toBe(before);
      guardsAsOnApple();
      await expectHidden();
    }
  });

  it("hides an anchored menu's focus guards, around its items and where the app renders it", async () => {
    await render(
      <Menu anchor={{ x: 20, y: 20 }} open onOpenChange={() => {}} aria-label="Actions">
        <MenuItem>Edit</MenuItem>
      </Menu>,
    );
    await expect.poll(() => guardsIn(document.body)).toHaveLength(4);
    guardsAsOnApple();
    await expect
      .poll(() => guardsIn(document.body).map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden"), guard.getAttribute("tabindex")]))
      .toEqual(Array.from({ length: 4 }, () => [null, "true", "0"]));
  });

  it("hides the focus guards beside a dropdown's trigger in a dialog that another menu holds", async () => {
    triggerGuardsAsOnApple();
    await render(
      <Menu trigger={<Button>Recipe</Button>} open onOpenChange={() => {}}>
        <Dialog open onOpenChange={() => {}} title="Share">
          <Menu trigger={<Button>Actions</Button>} open onOpenChange={() => {}}>
            <MenuItem>Edit</MenuItem>
          </Menu>
        </Dialog>
      </Menu>,
    );
    const inner = [...document.querySelectorAll('[data-ouro="button"]')].find((button) => button.textContent === "Actions")!;
    const beside = () => [inner.previousElementSibling!, inner.nextElementSibling!];
    await expect.poll(() => beside().map((guard) => guard?.hasAttribute("data-base-ui-focus-guard"))).toEqual([true, true]);
    await expect.poll(() => beside().map((guard) => [guard.getAttribute("role"), guard.getAttribute("aria-hidden"), guard.getAttribute("tabindex")])).toEqual([
      [null, "true", "0"],
      [null, "true", "0"],
    ]);
  });

  it("renders every entry type from items", async () => {
    const onClick = vi.fn();
    const entries: MenuEntry[] = [
      { label: "Edit", onClick, shortcut: ["mod", "e"] },
      { label: "Open", href: "/recipes/1" },
      { type: "separator" },
      { type: "checkbox", label: "Pin", defaultChecked: true },
      { type: "radio", label: "Sort", defaultValue: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }] },
      { type: "group", label: "Danger", items: [{ label: "Delete", tone: "destructive", disabled: true }] },
      { type: "submenu", label: "Share", items: [{ label: "Copy link" }] },
    ];
    await render(<Menu trigger={<Button>Actions</Button>} items={entries} />);
    await userEvent.click(trigger());
    await settled();
    expect([...menu()!.querySelectorAll("[role^=menuitem]")].map((element) => element.getAttribute("role"))).toEqual([
      "menuitem",
      "menuitem",
      "menuitemcheckbox",
      "menuitemradio",
      "menuitemradio",
      "menuitem",
      "menuitem",
    ]);
    expect(menu()!.querySelectorAll('[role="separator"]')).toHaveLength(1);
    await expect.element(page.getByRole("group", { name: "Danger" })).toBeVisible();
    await expect.element(page.getByRole("group", { name: "Sort" })).toBeVisible();
    expect(page.getByRole("menuitemradio", { name: "B" }).element().getAttribute("aria-disabled")).toBe("true");
    expect(item("Open").element().getAttribute("href")).toBe("/recipes/1");
    expect(item("Edit").element().querySelector('[data-ouro="kbd"]')).not.toBeNull();
    await userEvent.click(item("Edit"));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("takes a submenu's backLabel from items, for the phone sheet's Back item", async () => {
    await page.viewport(390, 844);
    await render(<Menu trigger={<Button>Actions</Button>} items={[{ type: "submenu", label: "Partager", backLabel: "Retour", items: [{ label: "Copier le lien" }] }]} />);
    await userEvent.click(trigger());
    await settled();
    await userEvent.click(item("Partager"));
    await expect.element(item("Retour")).toBeVisible();
    expect(document.body.textContent).not.toContain("Back");
  });

  it("passes the accessibility gate open, with every item type, in light and dark, inside the page's main landmark", async () => {
    // As an app places it: in the page's main, under its heading, with popups rendered inside main (OuroProvider's portalContainer).
    const main = document.createElement("main");
    main.innerHTML = "<h1>Recipes</h1>";
    document.body.append(main);
    mounted.push(main);
    await render(
      <OuroProvider portalContainer={main}>
        <Menu trigger={<Button>Actions</Button>}>
          <MenuGroup label="Recipe">
            <MenuItem shortcut={["mod", "e"]}>Edit</MenuItem>
            <MenuItem tone="destructive">Delete</MenuItem>
          </MenuGroup>
          <MenuSeparator />
          <MenuCheckboxItem defaultChecked>Pin</MenuCheckboxItem>
          <MenuRadioGroup label="Sort" defaultValue="a">
            <MenuRadioItem value="a">A</MenuRadioItem>
          </MenuRadioGroup>
          <MenuSub label="Share">
            <MenuItem>Copy link</MenuItem>
          </MenuSub>
        </Menu>
      </OuroProvider>,
      main,
    );
    await userEvent.click(trigger());
    await settled();
    for (const scheme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", scheme === "dark");
      expect(describeFindings(await audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) }))).toBe("");
    }
    document.documentElement.classList.remove("dark");
  });

  it("warns when its open menu renders outside every landmark of a page that has a main", async () => {
    const main = document.body.appendChild(document.createElement("main"));
    mounted.push(main);
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    expect(warnings()).toEqual([
      "[ouro-ui] Menu: the open popup renders outside every landmark, so screen reader users who move by landmark miss it. Fix: <OuroProvider portalContainer={popups}> around the app, with <div ref={popups} /> inside <main>.",
    ]);
  });
});

describe("Menu focus", () => {
  it("closes when focus moves outside it, so a forward Tab from before its trigger goes on to the trigger", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>
        <button type="button">After</button>
      </>,
    );
    await userEvent.click(trigger());
    await settled();
    const before = page.getByRole("button", { name: "Before", exact: true }).element() as HTMLElement;
    await act(async () => before.focus());
    await expect.poll(menu).toBeNull();
    expect(document.activeElement).toBe(before);
    // Left open, Base UI's focus guard before the trigger sent this Tab back to Before.
    await pressTab();
    expect(document.activeElement).toBe(trigger());
    await pressTab();
    expect(document.activeElement?.textContent).toBe("After");
  });

  it("stays open while focus is in it, in its submenu or on its trigger", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    await act(async () => trigger().focus());
    await act(nextFrame);
    expect(menu()).not.toBeNull();
    await act(async () => (item("Edit").element() as HTMLElement).focus());
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Copy link");
    await act(nextFrame);
    expect(menus()).toHaveLength(2);
  });
});

describe("Menu focus ring", () => {
  /** An item's outline: solid while the keyboard focuses it, none at rest. */
  const outline = (element: Element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: style.outlineWidth };
  };

  it("draws the ring on the item the keyboard focuses, while the item at rest has none", async () => {
    await render(<Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>);
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect.poll(() => document.activeElement?.textContent).toBe("Edit");
    const edit = item("Edit").element();
    const duplicate = item("Duplicate").element();
    expect(outline(edit).style).toBe("solid");
    expect(outline(edit).width).not.toBe("0px");
    expect(outline(duplicate).style).toBe("none");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Duplicate");
    expect(outline(duplicate).style).toBe("solid");
    expect(outline(edit).style).toBe("none");
  });

  it("draws the ring on a submenu trigger the keyboard focuses", async () => {
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.activeElement?.textContent?.includes("Share")).toBe(true);
    expect(outline(document.activeElement!).style).toBe("solid");
    expect(outline(item("Edit").element()).style).toBe("none");
  });

  it("draws the ring on a checkbox item and a radio item the keyboard focuses", async () => {
    await render(
      <Menu trigger={<Button>View</Button>}>
        <MenuCheckboxItem defaultChecked onCheckedChange={() => {}}>
          Show ingredients
        </MenuCheckboxItem>
        <MenuRadioGroup label="Sort by" defaultValue="name">
          <MenuRadioItem value="name">Name</MenuRadioItem>
          <MenuRadioItem value="date">Date</MenuRadioItem>
        </MenuRadioGroup>
      </Menu>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect.poll(() => document.activeElement?.textContent).toBe("Show ingredients");
    const checkbox = page.getByRole("menuitemcheckbox", { name: /Show ingredients/ }).element();
    expect(outline(checkbox).style).toBe("solid");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(() => document.activeElement?.textContent).toBe("Date");
    const date = page.getByRole("menuitemradio", { name: "Date" }).element();
    expect(outline(date).style).toBe("solid");
    expect(outline(checkbox).style).toBe("none");
  });
});

describe("Menu presentation", () => {
  it("is a bottom sheet below 640px, with a backdrop, and its submenu is a sheet with a Back item", async () => {
    await page.viewport(390, 844);
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
        <MenuSub label="Share" backLabel="Return">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    await userEvent.click(trigger());
    const element = await settled();
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    const box = element.getBoundingClientRect();
    expect(Math.round(box.bottom)).toBe(innerHeight);
    expect(Math.round(box.left)).toBe(0);
    expect(Math.round(box.width)).toBe(innerWidth);
    expect(document.querySelector('[data-ouro="menu-backdrop"]')).not.toBeNull();
    await userEvent.click(item("Share"));
    await expect.poll(() => menus().length).toBe(2);
    const sub = menus()[1]!;
    expect(sub.getAttribute("data-ouro-presentation")).toBe("sheet");
    await expect.poll(() => Math.round(sub.getBoundingClientRect().bottom)).toBe(innerHeight);
    // The submenu's sheet goes back with Back; only the menu's own sheet ends with Close.
    expect(sub.querySelector("[data-ouro-menu-close]")).toBeNull();
    await userEvent.click(item("Return"));
    await expect.poll(() => menus().length).toBe(1);
    expect(menu()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
  });

  it("ends the phone sheet with a Close item that screen-reader and switch users can reach, and closes on Escape", async () => {
    await page.viewport(390, 844);
    await render(
      <Menu trigger={<Button>Actions</Button>} closeLabel="Fermer">
        <MenuItem>Edit</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    const element = await settled();
    const entries = [...element.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const close = entries.at(-1)!;
    expect(close.textContent).toBe("Fermer");
    expect(close.getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
    expect(getComputedStyle(close).visibility).toBe("visible");
    await userEvent.click(close);
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
    // Escape closes the sheet too, from the keyboard (and from VoiceOver's escape gesture, which sends it).
    await userEvent.click(trigger());
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
  });

  it("labels the sheet's Close item Close by default, and has none beside its trigger", async () => {
    await page.viewport(390, 844);
    const { rerender } = await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    await expect.element(page.getByRole("menuitem", { name: "Close", exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await page.viewport(1280, 800);
    await rerender(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    expect(menu()!.querySelector("[data-ouro-menu-close]")).toBeNull();
  });

  it("labels the submenu's Back item Back by default", async () => {
    await page.viewport(390, 844);
    await render(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuSub label="Share">
          <MenuItem>Copy link</MenuItem>
        </MenuSub>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    await userEvent.click(item("Share"));
    await expect.element(item("Back")).toBeVisible();
  });

  it("stays open, with the same trigger node, when a resize crosses 640px", async () => {
    await openDropdown();
    const node = trigger();
    await page.viewport(390, 844);
    await expect.poll(() => menu()?.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(trigger()).toBe(node);
    await page.viewport(1280, 800);
    await expect.poll(() => menu()?.getAttribute("data-ouro-presentation")).toBe("menu");
  });

  it("slides the sheet up on the drawer easing token, and only fades under reduced motion", async () => {
    await page.viewport(390, 844);
    const element = await openDropdown();
    expect(getComputedStyle(element).transitionTimingFunction.split(/,\s(?![^(]*\))/)[0]).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(getComputedStyle(element).transitionDuration.split(", ")[0]).toBe("0.5s");
    element.style.transition = "none";
    element.setAttribute("data-starting-style", "");
    expect(new DOMMatrix(getComputedStyle(element).transform).f).toBeGreaterThan(10);
    element.removeAttribute("data-starting-style");
    element.style.transition = "";
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await userEvent.click(trigger());
    const reduced = await settled();
    reduced.style.transition = "none";
    reduced.setAttribute("data-starting-style", "");
    expect(getComputedStyle(reduced).transform).toBe("none");
    expect(getComputedStyle(reduced).opacity).toBe("0");
    reduced.removeAttribute("data-starting-style");
  });
});

describe("Menu modal", () => {
  /** Whether the page's scroll is locked: Base UI hides the overflow of the element that scrolls the page. */
  const locked = () => [document.documentElement, document.body].some((element) => /hidden|clip/.test(getComputedStyle(element).overflowY));

  it("holds the page while open: its scroll is locked, and a click outside only closes it", async () => {
    const outside = vi.fn();
    await render(
      <>
        <Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>
        <button type="button" data-testid="outside" onClick={outside}>
          Outside
        </button>
      </>,
    );
    await expect.poll(locked).toBe(false);
    await userEvent.click(trigger());
    await settled();
    await expect.poll(locked).toBe(true);
    // Forced: the open menu keeps the pointer from the page, so the click lands where the button is.
    await userEvent.click(document.querySelector<HTMLElement>("[data-testid=outside]")!, { force: true });
    await expect.poll(menu).toBeNull();
    expect(outside).not.toHaveBeenCalled();
    await expect.poll(locked).toBe(false);
  });

  it("with modal={false}, leaves the page's scroll alone while a modal Menu's lock comes and goes", async () => {
    function Pair() {
      const [held, setHeld] = useState(false);
      return (
        <>
          <Menu modal={false} open onOpenChange={() => {}} trigger={<Button>Light</Button>}>
            <MenuItem onClick={() => {}}>Paint</MenuItem>
          </Menu>
          <Menu open={held} onOpenChange={setHeld} trigger={<Button>Heavy</Button>}>
            <MenuItem onClick={() => {}}>Hoist</MenuItem>
          </Menu>
        </>
      );
    }
    await render(<Pair />);
    await expect.element(page.getByRole("menuitem", { name: "Paint", exact: true })).toBeVisible();
    // The positive control: the modal Menu, opened while the light one stays open, locks the page...
    await userEvent.click(page.getByRole("button", { name: "Heavy", exact: true }));
    await expect.poll(locked).toBe(true);
    // ...and unlocks it as it closes, which a lock of the light menu's own would prevent.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.body.textContent?.includes("Hoist")).toBe(false);
    await expect.poll(locked).toBe(false);
    await expect.element(page.getByRole("menuitem", { name: "Paint", exact: true })).toBeVisible();
  });

  it("gives focus back to its trigger when a press on the page's blank space closes it, and leaves focus that moved on", async () => {
    await render(
      <>
        <Menu modal={false} trigger={<Button>Actions</Button>}>
          {basicItems}
        </Menu>
        <div data-testid="blank" style={{ height: 80 }} />
        <input aria-label="Elsewhere" data-test-harness="" />
      </>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    await userEvent.click(page.getByTestId("blank"));
    await expect.poll(menu).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await userEvent.keyboard("{Enter}");
    await settled();
    // A text field takes focus from a press in every engine, where Safari leaves a button unfocused.
    const elsewhere = page.getByRole("textbox", { name: "Elsewhere" });
    await userEvent.click(elsewhere);
    await expect.poll(menu).toBeNull();
    expect(document.activeElement).toBe(elsewhere.element());
  });

  it("leaves a menu that opened while another closed open, when the closing one would give focus back to its trigger", async () => {
    await render(
      <>
        <Menu modal={false} trigger={<Button>Edit</Button>}>
          <MenuItem onClick={() => {}}>Copy</MenuItem>
        </Menu>
        <Menu modal={false} trigger={<Button>View</Button>}>
          <MenuItem onClick={() => {}}>Zoom</MenuItem>
        </Menu>
      </>,
    );
    const edit = page.getByRole("button", { name: "Edit", exact: true }).element() as HTMLElement;
    const view = page.getByRole("button", { name: "View", exact: true }).element() as HTMLElement;
    await userEvent.click(edit);
    await settled();
    const copy = page.getByRole("menuitem", { name: "Copy", exact: true }).element() as HTMLElement;
    const closing = copy.closest('[data-ouro="menu"]')!;
    copy.focus();
    // A busy page: the menu that opens next takes focus only once the closing one has left the page,
    // as on a loaded runner, where the closing menu's exit can end first.
    const focus = HTMLElement.prototype.focus;
    const held: HTMLElement[] = [];
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      const popup = this.closest('[data-ouro="menu"]');
      if (closing.isConnected && popup !== null && popup !== closing) held.push(this);
      else focus.call(this, options);
    });
    // Choosing an item closes the menu with focus still on the item; the next press takes no focus.
    copy.click();
    view.click();
    await expect.poll(() => closing.isConnected).toBe(false);
    vi.mocked(HTMLElement.prototype.focus).mockRestore();
    for (const element of held) if (element.isConnected) element.focus();
    expect(view.getAttribute("aria-expanded")).toBe("true");
    await expect.element(page.getByRole("menuitem", { name: "Zoom", exact: true })).toBeVisible();
    expect(view.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).not.toBe(edit);
  });

  it("with modal={false}, leaves the page's controls live: a click outside reaches them and closes the menu", async () => {
    const outside = vi.fn();
    await render(
      <>
        <Menu modal={false} trigger={<Button>Actions</Button>}>
          {basicItems}
        </Menu>
        <button type="button" onClick={outside}>
          Outside
        </button>
      </>,
    );
    await userEvent.click(trigger());
    await settled();
    await userEvent.click(page.getByRole("button", { name: "Outside", exact: true }));
    expect(outside).toHaveBeenCalledOnce();
    await expect.poll(menu).toBeNull();
    // A dropdown takes modal without a word.
    expect(warnings()).toEqual([]);
  });

  it("keeps the phone sheet holding the page with modal={false}", async () => {
    await page.viewport(390, 844);
    await render(
      <Menu modal={false} trigger={<Button>Actions</Button>}>
        {basicItems}
      </Menu>,
    );
    await userEvent.click(trigger());
    expect((await settled()).getAttribute("data-ouro-presentation")).toBe("sheet");
    await expect.poll(locked).toBe(true);
  });

  it("warns that a context menu does not use modal, and drops it", async () => {
    await render(
      <Menu contextTrigger={<div>Area</div>} {...({ modal: false } as object)}>
        {basicItems}
      </Menu>,
    );
    await act(nextFrame);
    expect(warnings()).toEqual(["[ouro-ui] Menu: modal is not used by a context menu, which holds the page while open. Fix: remove modal."]);
  });

  it("warns that a menu in a MenuBar does not use modal: the bar decides", async () => {
    await render(
      <MenuBar aria-label="Recipe editor">
        <Menu label="File" {...({ modal: false } as object)}>
          {basicItems}
        </Menu>
      </MenuBar>,
    );
    await act(nextFrame);
    expect(warnings()).toEqual(["[ouro-ui] Menu: modal is not used by a menu in <MenuBar>; the bar decides. Fix: remove modal."]);
  });
});

describe("Menu context trigger", () => {
  const area = () => document.querySelector<HTMLElement>("[data-testid=area]")!;

  async function renderContext(onClick = vi.fn()) {
    await render(
      <Menu contextTrigger={<div data-testid="area" style={{ width: 300, height: 200 }}>Recipe card text</div>}>
        <MenuItem onClick={onClick}>Copy</MenuItem>
      </Menu>,
    );
    return onClick;
  }

  it("opens at the pointer on right-click", async () => {
    const onClick = await renderContext();
    expect(area().hasAttribute("aria-haspopup")).toBe(false);
    await userEvent.click(area(), { button: "right", position: { x: 40, y: 30 } });
    const element = await settled();
    expect(element.getAttribute("data-ouro-presentation")).toBe("menu");
    const box = element.getBoundingClientRect();
    const where = area().getBoundingClientRect();
    expect(Math.abs(box.left - (where.left + 40))).toBeLessThanOrEqual(12);
    expect(Math.abs(box.top - (where.top + 30))).toBeLessThanOrEqual(12);
    await userEvent.click(item("Copy"));
    expect(onClick).toHaveBeenCalledOnce();
    await expect.poll(menu).toBeNull();
  });

  it("stays a menu at the pointer on a phone, not a sheet", async () => {
    await page.viewport(390, 844);
    await renderContext();
    await userEvent.click(area(), { button: "right", position: { x: 20, y: 20 } });
    expect((await settled()).getAttribute("data-ouro-presentation")).toBe("menu");
  });

  it("keeps the area's text selectable and its callout until a press starts", async () => {
    await renderContext();
    expect(area().style.getPropertyValue("-webkit-touch-callout")).toBe("");
    expect(getComputedStyle(area()).userSelect).not.toBe("none");
    expect(area().hasAttribute("data-ouro-pressing")).toBe(false);
  });
});

describe("Menu anchor", () => {
  /** A list's one menu, opened by the app at a row: here, a button that opens it at a point or beside a row. */
  function Shared({
    at,
    onCopy = () => {},
    onChoose,
    align,
    modal,
  }: {
    at: (row: HTMLElement) => Element | { x: number; y: number };
    onCopy?: () => void;
    onChoose?: () => void;
    align?: "start" | "end";
    modal?: boolean;
  }) {
    const [open, setOpen] = useState(false);
    const [row, setRow] = useState<HTMLElement | null>(null);
    return (
      <>
        <div data-testid="row" tabIndex={-1} style={{ width: 300, height: 40 }}>
          A row
        </div>
        <Button
          onClick={() => {
            setRow(document.querySelector<HTMLElement>("[data-testid=row]"));
            setOpen(true);
          }}
        >
          Open
        </Button>
        <input aria-label="Elsewhere" />
        {row && (
          <Menu anchor={at(row)} open={open} onOpenChange={setOpen} aria-label="Actions for the row" returnFocus={row} {...(align ? { align } : {})} {...(modal !== undefined ? { modal } : {})}>
            <MenuItem onClick={onCopy}>Copy</MenuItem>
            <MenuItem onClick={onChoose}>Choose</MenuItem>
          </Menu>
        )}
      </>
    );
  }
  const row = () => document.querySelector<HTMLElement>("[data-testid=row]")!;

  it("opens at a point the app gives, named by its aria-label, and puts focus back where the app says when it closes", async () => {
    await render(<Shared at={(target) => ({ x: target.getBoundingClientRect().left + 40, y: target.getBoundingClientRect().top + 20 })} />);
    // Where the menu is in each frame it is drawn: at the point from its first, never somewhere else first.
    const drawn: { left: number; top: number }[] = [];
    let watching = true;
    const watch = () => {
      const shown = menu()?.getBoundingClientRect();
      if (shown) drawn.push({ left: shown.left, top: shown.top });
      if (watching) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    const element = await settled();
    await expect.element(page.getByRole("menu", { name: "Actions for the row" })).toBeVisible();
    expect(element.getAttribute("data-ouro-presentation")).toBe("menu");
    // Focus moves into the menu on the frame after it opens (Base UI's), so Escape comes once it is there.
    await expect.poll(() => element.contains(document.activeElement)).toBe(true);
    // Focus can land in the task the popup attaches, before any frame runs: wait for a frame that drew it.
    await expect.poll(() => drawn.length).toBeGreaterThan(0);
    watching = false;
    const at = { left: row().getBoundingClientRect().left + 40, top: row().getBoundingClientRect().top + 20 };
    expect(drawn.length).toBeGreaterThan(0);
    for (const box of drawn) {
      expect(Math.abs(box.left - at.left)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.top - at.top)).toBeLessThanOrEqual(2);
    }
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(row());
  });

  it("opens beside an element, as a bottom sheet below 640px, and at a point as a menu", async () => {
    await render(<Shared at={(target) => target} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    const beside = (await settled()).getBoundingClientRect();
    expect(Math.abs(beside.top - row().getBoundingClientRect().bottom - 4)).toBeLessThanOrEqual(2);
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await page.viewport(390, 844);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    expect((await settled()).getAttribute("data-ouro-presentation")).toBe("sheet");
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await act(async () => roots.pop()!.unmount());
    await render(<Shared at={() => ({ x: 20, y: 20 })} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    expect((await settled()).getAttribute("data-ouro-presentation")).toBe("menu");
  });

  it("leaves focus where a chosen item moved it", async () => {
    const onChoose = () => page.getByRole("textbox", { name: "Elsewhere" }).element().focus();
    await render(<Shared at={(target) => target} onChoose={onChoose} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await settled();
    await userEvent.click(item("Choose"));
    await expect.poll(menu).toBeNull();
    expect(document.activeElement).toBe(page.getByRole("textbox", { name: "Elsewhere" }).element());
  });

  it("focuses the popup when reopened while closing and returns focus on a programmatic close", async () => {
    function Reopen() {
      const [open, setOpen] = useState(false);
      const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
      return (
        <>
          <button type="button" data-test-harness="" aria-controls={open && anchor?.textContent === "First" ? "shared-menu" : undefined} onClick={(event) => { setAnchor(event.currentTarget); setOpen(true); }}>
            First
          </button>
          <button type="button" data-test-harness="" onClick={(event) => { setAnchor(event.currentTarget); setOpen(true); }}>
            Second
          </button>
          <button type="button" data-test-harness="" onClick={() => setOpen(false)}>
            Close programmatically
          </button>
          {anchor && (
            <Menu id="shared-menu" anchor={anchor} returnFocus={anchor} open={open} onOpenChange={setOpen} aria-label="Shared menu" modal={false}>
              <MenuItem onClick={() => {}}>Action</MenuItem>
            </Menu>
          )}
        </>
      );
    }
    await render(<Reopen />);
    const first = page.getByRole("button", { name: "First" }).element() as HTMLButtonElement;
    const second = page.getByRole("button", { name: "Second" }).element() as HTMLButtonElement;
    await userEvent.click(first);
    const opened = await settled();
    expect(opened.id).toBe("shared-menu");
    // Focusing the button that controls the menu (aria-controls={id}) leaves it open (like a trigger); closing
    // programmatically while focus is already there must not pull focus back onto the closing popup.
    await act(async () => {
      first.focus();
    });
    expect(menu()?.hasAttribute("data-open")).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        (page.getByRole("button", { name: "Close programmatically" }).element() as HTMLElement).click();
      });
      expect(document.activeElement).toBe(first);
    } finally {
      vi.useRealTimers();
    }
    await expect.poll(menu).toBeNull();
    // Focusing returnFocus without aria-controls (as when returnFocus is a whole message row) closes the menu.
    await userEvent.click(second);
    await settled();
    await act(async () => {
      second.focus();
    });
    await expect.poll(menu).toBeNull();
    await userEvent.click(first);
    await settled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames = holdFrames();
    try {
      // Choose an item (schedules returnFocus timer), then reopen on Second before that timer fires
      // and before Base UI's next-frame focus effect, while the popup is still mounted and closing.
      await act(async () => {
        (item("Action").element() as HTMLElement).click();
      });
      first.focus();
      await act(async () => {
        second.click();
      });
      // Focus lands in the reopening commit itself, before any timer or animation frame.
      expect(menu()?.contains(document.activeElement)).toBe(true);
      // Flushing timers must not fire the cancelled close timer to pull focus out of the reopened menu.
      await act(async () => {
        vi.runOnlyPendingTimers();
      });
      expect(menu()?.contains(document.activeElement)).toBe(true);
    } finally {
      frames.release();
      vi.useRealTimers();
    }
    // Closing programmatically via open={false} still returns focus to the anchor.
    await act(async () => {
      (page.getByRole("button", { name: "Close programmatically" }).element() as HTMLElement).click();
    });
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(second);
  });

  it("takes focus in the task that opens it, so keys pressed before the page's next frame reach its items", async () => {
    const onCopy = vi.fn();
    await render(<Shared at={(target) => target} onCopy={onCopy} />);
    page.getByRole("button", { name: "Open" }).element().focus();
    const frames = holdFrames();
    // A slow machine holds the frame Base UI focuses the menu on: Enter opens it, and the next keys come before that frame.
    await userEvent.keyboard("{Enter}");
    await new Promise((done) => setTimeout(done, 50));
    expect(menu()).not.toBeNull();
    expect(menu()!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    frames.release();
    // The keys reached the item, which chose and closed the menu; Enter did not open it again.
    await expect.poll(() => menu()?.hasAttribute("data-closed") ?? true).toBe(true);
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("leaves a dropdown's focus to Base UI's frame: held, focus stays on its trigger", async () => {
    await render(<Menu trigger={<Button>Account</Button>}><MenuItem onClick={() => {}}>Edit</MenuItem></Menu>);
    const trigger = page.getByRole("button", { name: "Account" }).element() as HTMLElement;
    trigger.focus();
    const frames = holdFrames();
    await userEvent.keyboard("{Enter}");
    await new Promise((done) => setTimeout(done, 50));
    expect(menu()).not.toBeNull();
    expect(menu()!.contains(document.activeElement)).toBe(false);
    frames.release();
  });

  it("leaves focus where a chosen item moved it once the menu had gone, as a dialog it opens does", async () => {
    const field = () => page.getByRole("textbox", { name: "Elsewhere" }).element() as HTMLElement;
    await render(<Shared at={(target) => target} onChoose={() => setTimeout(() => field().focus())} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await settled();
    await userEvent.click(item("Choose"));
    await expect.poll(menu).toBeNull();
    await new Promise((done) => setTimeout(done, 50));
    expect(document.activeElement).toBe(field());
  });

  it("puts focus back without scrolling to it", async () => {
    function Far() {
      const [open, setOpen] = useState(true);
      const [to, setTo] = useState<HTMLElement | null>(null);
      return (
        <div data-testid="scroller" style={{ height: 100, overflow: "auto" }}>
          <div style={{ height: 600 }} />
          <div ref={setTo} data-testid="far" tabIndex={-1}>
            Far
          </div>
          <Menu anchor={{ x: 20, y: 20 }} open={open} onOpenChange={setOpen} aria-label="Actions" returnFocus={to}>
            <MenuItem>Copy</MenuItem>
          </Menu>
        </div>
      );
    }
    await render(<Far />);
    await settled();
    await userEvent.click(item("Copy"));
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement?.getAttribute("data-testid")).toBe("far");
    expect(document.querySelector("[data-testid=scroller]")!.scrollTop).toBe(0);
  });

  it("puts focus back on the returnFocus of its latest render", async () => {
    let retarget: (to: HTMLElement) => void = () => {};
    function Moving() {
      const [open, setOpen] = useState(true);
      const [to, setTo] = useState<HTMLElement | undefined>(undefined);
      useEffect(() => {
        retarget = setTo;
      }, [setTo]);
      return (
        <>
          <div data-testid="first" tabIndex={-1}>
            First
          </div>
          <div data-testid="second" tabIndex={-1}>
            Second
          </div>
          <Menu anchor={{ x: 20, y: 80 }} open={open} onOpenChange={setOpen} aria-label="Actions" returnFocus={to}>
            <MenuItem>Copy</MenuItem>
          </Menu>
        </>
      );
    }
    await render(<Moving />);
    await settled();
    const second = document.querySelector<HTMLElement>("[data-testid=second]")!;
    await act(async () => retarget(document.querySelector<HTMLElement>("[data-testid=first]")!));
    await act(async () => retarget(second));
    await userEvent.click(item("Copy"));
    await expect.poll(menu).toBeNull();
    await expect.poll(() => document.activeElement).toBe(second);
  });

  it("lines up with an element by align, and starts at a point whatever the align", async () => {
    await render(<Shared at={(target) => target} align="end" />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    const beside = (await settled()).getBoundingClientRect();
    expect(Math.abs(beside.right - row().getBoundingClientRect().right)).toBeLessThanOrEqual(2);
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
    await act(async () => roots.pop()!.unmount());
    await render(<Shared at={(target) => ({ x: target.getBoundingClientRect().left + 200, y: target.getBoundingClientRect().top + 20 })} align="end" />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    const at = (await settled()).getBoundingClientRect();
    expect(Math.abs(at.left - (row().getBoundingClientRect().left + 200))).toBeLessThanOrEqual(2);
  });

  it("holds the page while open: a click outside only closes it, and the button under it gets no click", async () => {
    const outside = vi.fn();
    await render(
      <>
        <Shared at={(target) => target} />
        <button type="button" data-testid="outside" onClick={outside}>
          Outside
        </button>
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await settled();
    // Forced: the open menu keeps the pointer from the page, so the click lands where the button is.
    await userEvent.click(document.querySelector<HTMLElement>("[data-testid=outside]")!, { force: true });
    await expect.poll(menu).toBeNull();
    expect(outside).not.toHaveBeenCalled();
  });

  it("with modal={false}, leaves the page's controls live: a click outside reaches them and closes the menu", async () => {
    const outside = vi.fn();
    await render(
      <>
        <Shared at={(target) => target} modal={false} />
        <button type="button" onClick={outside}>
          Outside
        </button>
      </>,
    );
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await settled();
    await userEvent.click(page.getByRole("button", { name: "Outside", exact: true }));
    expect(outside).toHaveBeenCalledOnce();
    await expect.poll(menu).toBeNull();
  });

  it("closes when focus moves outside it", async () => {
    await render(<Shared at={(target) => target} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await settled();
    await act(async () => page.getByRole("textbox", { name: "Elsewhere" }).element().focus());
    await expect.poll(menu).toBeNull();
  });

  it("puts entries after items of its own with MenuEntries", async () => {
    const onCopy = vi.fn();
    await render(
      <Menu anchor={{ x: 20, y: 20 }} open onOpenChange={() => {}} aria-label="Actions">
        <MenuItem>Reply</MenuItem>
        <MenuSeparator />
        <MenuEntries entries={[{ label: "Copy", onClick: onCopy }, { type: "separator" }, { label: "Delete" }]} />
      </Menu>,
    );
    const element = await settled();
    expect([...element.querySelectorAll("[role=menuitem]")].map((entry) => entry.textContent)).toEqual(["Reply", "Copy", "Delete"]);
    expect(element.querySelectorAll("[role=separator]")).toHaveLength(2);
    await userEvent.click(item("Copy"));
    expect(onCopy).toHaveBeenCalledOnce();
  });

  it("follows a point that moves while it is open", async () => {
    const at = (x: number, y: number) => (
      <Menu anchor={{ x, y }} open onOpenChange={() => {}} aria-label="Actions">
        <MenuItem>Reply</MenuItem>
      </Menu>
    );
    const { rerender } = await render(at(20, 20));
    const before = (await settled()).getBoundingClientRect();
    await rerender(at(20, 220));
    await expect.poll(() => menu()!.getBoundingClientRect().top - before.top).toBeGreaterThan(150);
  });

  it("throws the exact fix without open or aria-label", () => {
    const fix = `<Menu anchor={row} open={open} onOpenChange={setOpen} aria-label="Actions for Ana's message">`;
    const point = { x: 0, y: 0 };
    const Loose = Menu as unknown as (props: Record<string, unknown>) => ReactNode;
    expect(() => renderToString(<Loose anchor={point} aria-label="Actions" items={[{ label: "Copy" }]} />)).toThrow(
      `[ouro-ui] Menu: anchor needs open: the app opens a menu it anchors. Fix: ${fix}.`,
    );
    expect(() => renderToString(<Loose anchor={point} open={false} onOpenChange={() => {}} items={[{ label: "Copy" }]} />)).toThrow(
      `[ouro-ui] Menu: anchor needs aria-label: no button names the menu. Fix: ${fix}.`,
    );
  });
});

describe("MenuBar", () => {
  async function renderBar() {
    await render(
      <MenuBar aria-label="Recipe editor">
        <Menu label="File">
          <MenuItem>New</MenuItem>
          <MenuItem>Open</MenuItem>
        </Menu>
        <Menu label="Edit">
          <MenuItem>Undo</MenuItem>
        </Menu>
      </MenuBar>,
    );
  }
  const barTrigger = (name: string) => page.getByRole("menuitem", { name, exact: true });

  it("is a menubar of menus that the arrow keys move between", async () => {
    await renderBar();
    const bar = page.getByRole("menubar", { name: "Recipe editor" });
    await expect.element(bar).toBeVisible();
    expect(bar.element().getAttribute("data-ouro")).toBe("menu-bar");
    (barTrigger("File").element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("Edit");
    await userEvent.keyboard("{ArrowDown}");
    await settled();
    await expect.poll(() => document.activeElement?.textContent).toBe("Undo");
    await userEvent.keyboard("{Escape}");
    await expect.poll(menu).toBeNull();
  });

  it("switches instantly to the next menu on hover once one is open", async () => {
    await renderBar();
    await userEvent.click(barTrigger("File"));
    await settled();
    expect(item("New").element()).toBeTruthy();
    await userEvent.hover(barTrigger("Edit"));
    await expect.poll(() => menu()?.textContent).toBe("Undo");
    expect(barTrigger("Edit").element().hasAttribute("data-popup-open")).toBe(true);
  });

  it("holds only its menus while one is open, where WebKit on Apple platforms makes the focus guards beside it buttons", async () => {
    await renderBar();
    const bar = page.getByRole("menubar", { name: "Recipe editor" }).element();
    await userEvent.click(barTrigger("File"));
    await settled();
    expect(guardsIn(bar)).toHaveLength(2);
    guardsAsOnApple();
    await expect.poll(() => guardsIn(bar).every((guard) => !guard.hasAttribute("role") && guard.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(describeFindings(await structureFindings())).toBe("");
    // The next menu's guards are new elements, and are hidden too.
    await userEvent.hover(barTrigger("Edit"));
    await expect.poll(() => menu()?.textContent).toBe("Undo");
    guardsAsOnApple();
    await expect.poll(() => guardsIn(bar).map((guard) => guard.getAttribute("role"))).toEqual([null, null]);
  });

  it("moves focus from an open menu past the bar on Tab, closing it, and back to its trigger on Shift+Tab, with its guards hidden as on Apple platforms", async () => {
    await render(
      <>
        <button type="button">Before</button>
        <MenuBar aria-label="Recipe editor">
          <Menu label="File">
            <MenuItem>New</MenuItem>
          </Menu>
        </MenuBar>
        <button type="button">After</button>
      </>,
    );
    const bar = page.getByRole("menubar").element();
    for (const [shift, lands] of [[false, "After"], [true, "File"]] as const) {
      (barTrigger("File").element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.poll(() => document.activeElement?.textContent).toBe("New");
      guardsAsOnApple();
      await expect.poll(() => guardsIn(bar).map((guard) => guard.getAttribute("role"))).toEqual([null, null]);
      await pressTab({ shift });
      await expect.poll(() => document.activeElement?.textContent).toBe(lands);
      if (!shift) await expect.poll(menu).toBeNull();
      else await userEvent.keyboard("{Escape}");
    }
  });

  it("keeps its menus' gap, closed and open", async () => {
    await renderBar();
    const gap = parseFloat(getComputedStyle(page.getByRole("menubar").element()).columnGap);
    const between = () => barTrigger("Edit").element().getBoundingClientRect().left - barTrigger("File").element().getBoundingClientRect().right;
    expect(between()).toBeCloseTo(gap, 1);
    await userEvent.click(barTrigger("File"));
    await settled();
    expect(between()).toBeCloseTo(gap, 1);
  });

  it("gives its triggers a 32px row with a fine pointer", async () => {
    await renderBar();
    expect(Math.round(barTrigger("File").element().getBoundingClientRect().height)).toBe(32);
  });

  it("opens each menu as a bottom sheet below 640px", async () => {
    await page.viewport(390, 844);
    await renderBar();
    await userEvent.click(barTrigger("Edit"));
    const element = await settled();
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(Math.round(element.getBoundingClientRect().bottom)).toBe(innerHeight);
    expect(Math.round(element.getBoundingClientRect().width)).toBe(innerWidth);
    // The bar decides how its menus hold the page: a menu in it passes Base UI no modal, which would warn.
    expect(warnings().filter((message: unknown) => String(message).includes("modal"))).toEqual([]);
  });
});

describe("Menu motion", () => {
  it("opens instantly and closes with a quick scale and fade from its origin", async () => {
    const element = await openDropdown();
    // No entrance: the popup is at full size and opacity as soon as it mounts.
    element.style.transition = "none";
    element.setAttribute("data-starting-style", "");
    expect(getComputedStyle(element).opacity).toBe("1");
    expect(getComputedStyle(element).transform).toBe("none");
    element.removeAttribute("data-starting-style");
    element.setAttribute("data-ending-style", "");
    expect(new DOMMatrix(getComputedStyle(element).transform).a).toBeCloseTo(0.96, 3);
    expect(getComputedStyle(element).opacity).toBe("0");
    element.style.transition = "";
    // The fast duration on the ease-out token; `ease-in` is never used.
    expect(getComputedStyle(element).transitionDuration.split(", ")[0]).toBe("0.15s");
    expect(getComputedStyle(element).transitionTimingFunction.split(/,\s(?![^(]*\))/)[0]).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    element.removeAttribute("data-ending-style");
  });

  it("scales about the point Base UI computes next to its trigger", async () => {
    const element = await openDropdown();
    element.style.setProperty("--transform-origin", "7px 3px");
    expect(getComputedStyle(element).transformOrigin).toBe("7px 3px");
  });

  it("closes with only a fade under reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const element = await openDropdown();
    element.style.transition = "none";
    element.setAttribute("data-ending-style", "");
    expect(getComputedStyle(element).transform).toBe("none");
    expect(getComputedStyle(element).opacity).toBe("0");
    element.removeAttribute("data-ending-style");
  });
});

describe("Menu stacking", () => {
  it("puts the portal on the --ouro-layer level, as its own stacking context", async () => {
    await openDropdown();
    const layer = Number(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer"));
    const portal = document.querySelector<HTMLElement>('[data-ouro="menu-portal"]')!;
    const style = getComputedStyle(portal);
    expect(style.position).toBe("relative");
    expect(style.isolation).toBe("isolate");
    expect(style.zIndex).toBe(String(layer));
  });

  it.each(["Sheet", "Dialog"] as const)("shows above a %s it is opened from", async (layer) => {
    await page.viewport(1280, 800);
    const menu = (
      <Menu trigger={<Button>Sort</Button>}>
        <MenuItem>Newest first</MenuItem>
      </Menu>
    );
    await render(
      layer === "Sheet" ? (
        <Sheet title="Look" side="right" modal={false} open onOpenChange={() => {}}>
          {menu}
        </Sheet>
      ) : (
        <Dialog title="Look" open onOpenChange={() => {}}>
          {menu}
        </Dialog>
      ),
    );
    await userEvent.click(page.getByRole("button", { name: "Sort" }));
    const item = page.getByRole("menuitem", { name: "Newest first" });
    await expect.element(item).toBeVisible();
    await expect.poll(() => onTop(item.element() as HTMLElement)).toBe(true);
  });
});

describe("Menu server rendering", () => {
  it("renders the trigger on the server without the menu, and hydrates at 390px without errors", async () => {
    await page.viewport(390, 844);
    const app = () => (
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem>Edit</MenuItem>
      </Menu>
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(app());
    expect(html).toContain(">Actions<");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain("data-ouro-presentation");
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    host.innerHTML = html;
    const serverTrigger = host.querySelector('[data-ouro="button"]');
    const recoverable = vi.fn();
    await act(async () => {
      roots.push(hydrateRoot(host, <StrictMode>{app()}</StrictMode>, { onRecoverableError: recoverable }));
    });
    await act(nextFrame);
    expect(error).not.toHaveBeenCalled();
    expect(recoverable).not.toHaveBeenCalled();
    expect(host.querySelector('[data-ouro="button"]')).toBe(serverTrigger);
    await userEvent.click(trigger());
    expect((await settled()).getAttribute("data-ouro-presentation")).toBe("sheet");
  });

  it("renders a menubar and a context area on the server", () => {
    const html = renderToString(
      <>
        <MenuBar>
          <Menu label="File">
            <MenuItem>New</MenuItem>
          </Menu>
        </MenuBar>
        <Menu contextTrigger={<div>Area</div>}>
          <MenuItem>Copy</MenuItem>
        </Menu>
      </>,
    );
    expect(html).toContain('role="menubar"');
    expect(html).toContain(">File<");
    expect(html).toContain(">Area<");
  });
});

describe("Menu shortcuts' platform", () => {
  it.each([
    ["macOS", "Meta"],
    ["Windows", "Control"],
    ["Linux", "Control"],
  ] as const)("names mod as %s's own modifier on every kind of item, and no other", async (platform, modifier) => {
    onPlatform(platform);
    await openDropdown(
      {},
      <>
        <MenuItem shortcut={["mod", "e"]}>Edit</MenuItem>
        <MenuCheckboxItem shortcut={["mod", "p"]}>Pin</MenuCheckboxItem>
        <MenuRadioGroup label="Sort" defaultValue="name">
          <MenuRadioItem value="name" shortcut={["mod", "n"]}>
            Name
          </MenuRadioItem>
        </MenuRadioGroup>
      </>,
    );
    expect(page.getByRole("menuitem", { name: "Edit", exact: true }).element().getAttribute("aria-keyshortcuts")).toBe(`${modifier}+E`);
    expect(page.getByRole("menuitemcheckbox", { name: "Pin", exact: true }).element().getAttribute("aria-keyshortcuts")).toBe(`${modifier}+P`);
    expect(page.getByRole("menuitemradio", { name: "Name", exact: true }).element().getAttribute("aria-keyshortcuts")).toBe(`${modifier}+N`);
  });
});

describe("Menu dev messages", () => {
  const OPEN_FIX =
    "Pass trigger={<Button>…</Button>} for a dropdown, contextTrigger={<div>…</div>} for a right-click or long-press area, label inside <MenuBar>, or anchor={element} with open for a menu the app opens";

  it("throws the exact fix with no way to open", () => {
    // @ts-expect-error -- no trigger, contextTrigger or label
    const element = <Menu>{basicItems}</Menu>;
    expect(() => renderToString(element)).toThrow(`[ouro-ui] Menu: needs trigger, contextTrigger, label or anchor. Fix: ${OPEN_FIX}.`);
  });

  it("throws the exact fix with two ways to open", () => {
    // @ts-expect-error -- both trigger and contextTrigger
    const element = <Menu trigger={<Button>A</Button>} contextTrigger={<div>B</div>}>{basicItems}</Menu>;
    expect(() => renderToString(element)).toThrow(`[ouro-ui] Menu: takes one of trigger, contextTrigger, label and anchor. Fix: ${OPEN_FIX}.`);
  });

  it("throws the exact fix for label outside a MenuBar, and for a trigger inside one", () => {
    expect(() => renderToString(<Menu label="File">{basicItems}</Menu>)).toThrow(
      '[ouro-ui] Menu: label is for a Menu inside <MenuBar>. Fix: <MenuBar><Menu label="File">…</Menu></MenuBar>, or trigger={<Button>File</Button>} for a dropdown.',
    );
    expect(() =>
      renderToString(
        <MenuBar>
          <Menu trigger={<Button>File</Button>}>{basicItems}</Menu>
        </MenuBar>,
      ),
    ).toThrow('[ouro-ui] Menu: a Menu inside <MenuBar> takes label, not trigger or contextTrigger. Fix: <MenuBar><Menu label="File">…</Menu></MenuBar>.');
  });

  it("throws the exact fix without items or children, and with both", () => {
    expect(() => renderToString(<Menu trigger={<Button>A</Button>} />)).toThrow(
      '[ouro-ui] Menu: needs items or children. Fix: <Menu trigger={…} items={[{ label: "Edit", onClick: edit }]} />.',
    );
    expect(() => renderToString(<Menu trigger={<Button>A</Button>} items={[{ label: "Edit" }]}>{basicItems}</Menu>)).toThrow(
      "[ouro-ui] Menu: takes items or children, not both. Fix: move the children into items, or the items into <MenuItem> children.",
    );
  });

  it.each([
    ["MenuItem", <MenuItem key="i">Edit</MenuItem>, "<MenuItem>Edit</MenuItem>"],
    ["MenuCheckboxItem", <MenuCheckboxItem key="c">Pin</MenuCheckboxItem>, "<MenuCheckboxItem>Pin</MenuCheckboxItem>"],
    ["MenuRadioGroup", <MenuRadioGroup key="r">x</MenuRadioGroup>, '<MenuRadioGroup><MenuRadioItem value="a">A</MenuRadioItem></MenuRadioGroup>'],
    ["MenuGroup", <MenuGroup key="g" label="G">x</MenuGroup>, '<MenuGroup label="Recipe">…</MenuGroup>'],
    ["MenuSub", <MenuSub key="s" label="S">x</MenuSub>, '<MenuSub label="Share">…</MenuSub>'],
    ["MenuSeparator", <MenuSeparator key="sep" />, "<MenuSeparator />"],
  ])("%s outside a Menu throws with the correct JSX shape", (name, element, inner) => {
    expect(() => renderToString(element)).toThrow(
      `[ouro-ui] ${name}: must be rendered inside <Menu>. Fix: <Menu trigger={<Button>Actions</Button>}>${inner}</Menu>.`,
    );
  });

  it("MenuRadioItem outside a MenuRadioGroup throws with the correct JSX shape", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      render(
        <Menu trigger={<Button>A</Button>} open onOpenChange={() => {}}>
          <MenuRadioItem value="a">A</MenuRadioItem>
        </Menu>,
      ),
    ).rejects.toThrow(
      '[ouro-ui] MenuRadioItem: must be rendered inside <MenuRadioGroup>. Fix: <MenuRadioGroup value={sort} onValueChange={setSort}><MenuRadioItem value="name">Name</MenuRadioItem></MenuRadioGroup>.',
    );
  });

  it("throws the exact fix for open without onOpenChange", () => {
    const element = <Menu trigger={<Button>A</Button>} open>{basicItems}</Menu>;
    expect(() => renderToString(element)).toThrow("[ouro-ui] Menu: open needs onOpenChange. Fix: <Menu open={open} onOpenChange={setOpen} trigger={…}>.");
  });

  it("warns once about guessed Menu props and drops them from the DOM", async () => {
    await openDropdown({ isOpen: true, onClose: () => {}, placement: "bottom-start", asChild: true, options: [] } as object);
    expect(warnings()).toEqual([
      '[ouro-ui] Menu: placement is not a prop; Ouro UI splits it into side and align. Fix: <Menu side="bottom" align="start">.',
      "[ouro-ui] Menu: isOpen is not a prop. Fix: <Menu open={open} onOpenChange={setOpen} trigger={…}>.",
      "[ouro-ui] Menu: onClose is not a prop. Fix: <Menu open={open} onOpenChange={setOpen} trigger={…}>.",
      "[ouro-ui] Menu: asChild is not a prop; the trigger element is the button. Fix: trigger={<Button>Actions</Button>}.",
      '[ouro-ui] Menu: options is not a prop; the entries are items. Fix: <Menu trigger={…} items={[{ label: "Edit", onClick: edit }]} />.',
    ]);
    expect(trigger().hasAttribute("isopen")).toBe(false);
  });

  it("warns about side and align on a context menu, which opens at the pointer", async () => {
    await render(
      <Menu contextTrigger={<div>Area</div>} {...({ side: "top", align: "end" } as object)}>
        {basicItems}
      </Menu>,
    );
    await act(nextFrame);
    expect(warnings()).toEqual([
      "[ouro-ui] Menu: side is not used by a context menu, which opens at the pointer. Fix: remove side.",
      "[ouro-ui] Menu: align is not used by a context menu, which opens at the pointer. Fix: remove align.",
    ]);
  });

  it("renders the defaults for side and align that are not Ouro UI's, and warns once with each fix", async () => {
    const element = await openDropdown({ side: "under", align: "middle" } as object);
    expect(element.getAttribute("data-side")).toBe("bottom");
    expect(element.getAttribute("data-align")).toBe("start");
    expect(warnings()).toEqual([
      '[ouro-ui] Menu: side="under" is not a side; use "top", "bottom", "left", "right". Fix: <Menu side="bottom">.',
      '[ouro-ui] Menu: align="middle" is not an alignment; use "start", "center", "end" (left is "start", right is "end"). Fix: <Menu align="start">.',
    ]);
  });

  it("warns about an appearance class on the menu", async () => {
    const element = await openDropdown({ className: "mt-2 bg-white" });
    expect(element.classList.contains("mt-2")).toBe(true);
    expect(warnings()).toEqual(['[ouro-ui] Menu: "bg-white" sets appearance, and className is for layout only. Fix: :root { --popover: …; } .dark { --popover: …; }.']);
  });

  it("warns once about guessed MenuItem props, a tone that is not one, and a shortcut string", async () => {
    await openDropdown(
      {},
      <>
        <MenuItem {...({ onSelect: () => {}, variant: "destructive", asChild: true, checked: true } as object)}>Edit</MenuItem>
        <MenuItem tone={"danger" as "destructive"} shortcut={"mod+d" as unknown as string[]}>
          Delete
        </MenuItem>
        <MenuItem tone={"primary" as "destructive"}>Share</MenuItem>
      </>,
    );
    expect(item("Delete").element().getAttribute("data-tone")).toBeNull();
    expect(item("Delete").element().querySelector('[data-ouro="kbd"]')).not.toBeNull();
    expect(warnings()).toEqual([
      "[ouro-ui] MenuItem: onSelect is not a prop. Fix: <MenuItem onClick={edit}>.",
      '[ouro-ui] MenuItem: variant is not a prop; a menu item takes tone. Fix: <MenuItem tone="destructive">.',
      "[ouro-ui] MenuItem: asChild is not a prop. Fix: <MenuItem href=\"/recipes/1\"> for a link.",
      "[ouro-ui] MenuItem: checked is not a prop; a checkable item is a MenuCheckboxItem. Fix: <MenuCheckboxItem checked={pinned} onCheckedChange={setPinned}>.",
      '[ouro-ui] MenuItem: tone="danger" is not a tone. Fix: <MenuItem tone="destructive">.',
      '[ouro-ui] MenuItem: shortcut="mod+d" is a string; shortcut takes an array. Fix: <MenuItem shortcut={["mod", "k"]}>.',
      '[ouro-ui] MenuItem: tone="primary" is not a tone; use "destructive". Fix: <MenuItem tone="destructive">.',
    ]);
  });

  it("warns about a MenuGroup without a label", async () => {
    await openDropdown(
      {},
      <MenuGroup {...({} as { label: string })}>
        <MenuItem>Edit</MenuItem>
      </MenuGroup>,
    );
    expect(warnings()).toEqual(['[ouro-ui] MenuGroup: label is required; it names the group for screen readers. Fix: <MenuGroup label="Recipe">.']);
  });

  it("warns about an appearance class on MenuBar", async () => {
    await render(
      <MenuBar className="bg-muted">
        <Menu label="File">{basicItems}</Menu>
      </MenuBar>,
    );
    expect(warnings()).toEqual(['[ouro-ui] MenuBar: "bg-muted" sets appearance, and className is for layout only. Fix: wrap the MenuBar in an element with that class.']);
  });
});

describe("Menu and the page's scroll", () => {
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
              <Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>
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
          const open = menu();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => {
          const open = menu();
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

  it("takes focus without scrolling the page as an anchored menu opens", async () => {
    let show: (open: boolean) => void = () => {};
    function Opens() {
      const [open, setOpen] = useState(false);
      useEffect(() => {
        show = setOpen;
      }, [setOpen]);
      return (
        <div style={{ height: 5000, position: "relative" }}>
          <div data-testid="spot" style={{ position: "absolute", top: 0, left: 20, width: 10, height: 10 }} />
          <Menu anchor={document.querySelector("[data-testid=spot]") ?? { getBoundingClientRect: () => new DOMRect(20, 0, 10, 10) }} open={open} onOpenChange={setOpen} aria-label="Actions">
            {basicItems}
          </Menu>
        </div>
      );
    }
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      await render(<Opens />);
      await act(async () => show(true));
      await expect.poll(() => menu()?.contains(document.activeElement) ?? false).toBe(true);
      const popupCalls = focus.mock.calls.filter((_, i) => focus.mock.contexts[i] === menu());
      expect(popupCalls.length).toBeGreaterThan(0);
      for (const call of popupCalls) expect(call[0]).toEqual({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
  });

  /** Kept at its size while pressed, so a press near the top of the sway does not shrink the tall trigger out from under the pointer before release. */
  const tallButton = { height: 2500, "--ouro-press-scale": 1 } as CSSProperties;

  for (const reduced of [false, true]) {
    it(`stays open and stops the page where it is, pressed mid-scroll${reduced ? ", with reduced motion" : ""}`, async () => {
      // A smooth scroll to an anchor is under way when the person presses the trigger. The menu opens
      // on pointerdown and renders a little later; had the page gone on scrolling, it would no longer
      // be where the press found it. The pointer goes to one place in the window (the fixed mark's),
      // which is over the tall trigger wherever the page is between 2000 and 4000, the two places the
      // page sways between until the press. The menu opens beside the trigger, away from the pointer.
      if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
      await render(
        <div style={{ height: 9000, paddingTop: 2140 }}>
          <Menu side="right" trigger={<Button style={tallButton}>Actions</Button>}>{basicItems}</Menu>
          <div data-press-here="" style={{ position: "fixed", top: 310, left: 420, width: 1, height: 1, pointerEvents: "none" }} />
          <div data-rest-here="" style={{ position: "fixed", top: 100, left: 100, width: 10, height: 10 }} />
        </div>,
      );
      await userEvent.hover(document.querySelector("[data-rest-here]")!);
      // What the press found, so a press that did not open the menu says where it landed.
      let landed = "no pointerdown";
      const note = (event: PointerEvent) => {
        const hit = document.elementFromPoint(event.clientX, event.clientY);
        landed = `pointerdown at ${event.clientX},${event.clientY} on <${event.target instanceof Element ? event.target.localName : "?"}>, the page at ${window.scrollY}, the trigger ${document.querySelector("[data-ouro='button']")?.getBoundingClientRect().top}px from the top, ${hit === null ? "nothing" : `<${hit.localName}>`} under it`;
      };
      document.addEventListener("pointerdown", note, { capture: true, once: true });
      const { pressedAt, moving } = await pressDuringScroll("[data-press-here]", { from: 2000, to: 4000, scroll: "underway" });
      document.removeEventListener("pointerdown", note, { capture: true });
      await expect.poll(
        () => {
          const open = menu();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        },
        { message: `the menu did not finish opening (${landed}; the page at ${window.scrollY}; ${menus().length} menu(s) in the page; trigger expanded: ${document.querySelector("[data-ouro='button']")?.getAttribute("aria-expanded")})` },
      ).toBe(true);
      await frame();
      await frame();
      expect(menu()!.hasAttribute("data-open")).toBe(true);
      expect(window.scrollY).toBe(pressedAt);
      // The page was moving when the press found it.
      expect(moving).toBe(true);
    });
  }

  for (const reduced of [false, true]) {
    it(`stays open and stops the page where it is, pressed mid-scroll on a menubar's trigger${reduced ? ", with reduced motion" : ""}`, async () => {
      // The bar's trigger is 44px tall, so the style below makes it as tall as the dropdown's
      // trigger above, for the press to stay on it while the page sways.
      if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
      await render(
        <div style={{ height: 9000, paddingTop: 2140 }}>
          <style>{'[data-ouro-part="bar-trigger"] { height: 2500px; }'}</style>
          <MenuBar>
            <Menu label="Actions">{basicItems}</Menu>
          </MenuBar>
          <div data-press-here="" style={{ position: "fixed", top: 310, left: 420, width: 1, height: 1, pointerEvents: "none" }} />
          <div data-rest-here="" style={{ position: "fixed", top: 100, left: 100, width: 10, height: 10 }} />
        </div>,
      );
      await userEvent.hover(document.querySelector("[data-rest-here]")!);
      // What the press found, so a press that did not open the menu says where it landed.
      let landed = "no pointerdown";
      const note = (event: PointerEvent) => {
        const hit = document.elementFromPoint(event.clientX, event.clientY);
        landed = `pointerdown at ${event.clientX},${event.clientY} on <${event.target instanceof Element ? event.target.localName : "?"}>, the page at ${window.scrollY}, the trigger ${document.querySelector("[data-ouro-part='bar-trigger']")?.getBoundingClientRect().top}px from the top, ${hit === null ? "nothing" : `<${hit.localName}>`} under it`;
      };
      document.addEventListener("pointerdown", note, { capture: true, once: true });
      const { pressedAt, moving } = await pressDuringScroll("[data-press-here]", { from: 2000, to: 4000, scroll: "underway" });
      document.removeEventListener("pointerdown", note, { capture: true });
      await expect.poll(
        () => {
          const open = menu();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        },
        { message: `the menu did not finish opening (${landed}; the page at ${window.scrollY}; ${menus().length} menu(s) in the page; trigger expanded: ${document.querySelector("[data-ouro-part='bar-trigger']")?.getAttribute("aria-expanded")})` },
      ).toBe(true);
      await frame();
      await frame();
      expect(menu()!.hasAttribute("data-open")).toBe(true);
      expect(window.scrollY).toBe(pressedAt);
      expect(moving).toBe(true);
    });

    it(`stays open and stops the page where it is, right-pressed mid-scroll on a context menu's area${reduced ? ", with reduced motion" : ""}`, async () => {
      // The right button's press is the one that opens a context menu, at the pointer. The area is
      // as tall as the dropdown's trigger above, so the press stays on it while the page sways.
      if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
      await render(
        <div style={{ height: 9000, paddingTop: 2140 }}>
          <Menu contextTrigger={<div style={{ width: 300, height: 2500 }}>Recipe card</div>}>{basicItems}</Menu>
          <div data-press-here="" style={{ position: "fixed", top: 310, left: 420, width: 1, height: 1, pointerEvents: "none" }} />
          <div data-rest-here="" style={{ position: "fixed", top: 100, left: 100, width: 10, height: 10 }} />
        </div>,
      );
      await userEvent.hover(document.querySelector("[data-rest-here]")!);
      const { pressedAt, moving } = await pressDuringScroll("[data-press-here]", { from: 2000, to: 4000, scroll: "underway", button: "right" });
      await expect.poll(() => {
        const open = menu();
        return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
      }).toBe(true);
      await frame();
      await frame();
      expect(menu()!.hasAttribute("data-open")).toBe(true);
      expect(window.scrollY).toBe(pressedAt);
      expect(moving).toBe(true);
    });
  }
});

/**
 * Base UI puts focus guards around each popup that holds focus. Plain axe reports them, and the
 * gate leaves them out (axeExclude).
 */
describe("Menu focus guards", () => {
  const GUARD_RULES = ["aria-hidden-focus", "aria-command-name"];
  const guards = () => [...document.querySelectorAll<HTMLElement>("[data-base-ui-focus-guard]")];
  /** The rule axe reports the open guards under: role="button" on Apple platforms' WebKit (for VoiceOver), else aria-hidden. */
  const guardRule = () => (guards()[0]?.getAttribute("role") === "button" ? "aria-command-name" : "aria-hidden-focus");

  /** Renders `node` in a main landmark whose OuroProvider portals popups into it, as an app places a menu. */
  async function renderInMain(node: ReactNode) {
    const main = document.createElement("main");
    main.innerHTML = "<h1>Recipes</h1>";
    document.body.append(main);
    mounted.push(main);
    await render(<OuroProvider portalContainer={main}>{node}</OuroProvider>, main);
  }

  /**
   * Plain axe, with nothing excluded, reports each guard under guardRule(). In Chromium the report is
   * undecided (`incomplete`), not a violation, because axe cannot tell whether a guard is tabbable while
   * a modal popup is open.
   */
  async function expectGuardsReported() {
    expect(guards().length).toBeGreaterThan(0);
    const rule = guardRule();
    const results = await axe.run(document.documentElement);
    const nodes = (list: axe.Result[]) => list.filter((result) => GUARD_RULES.includes(result.id)).flatMap((result) => result.nodes.map((node) => ({ rule: result.id, html: node.html })));
    const reported = [...nodes(results.violations), ...nodes(results.incomplete)];
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.every((entry) => entry.rule === rule && entry.html.includes("data-base-ui-focus-guard"))).toBe(true);
    if (server.browser === "chromium") expect(nodes(results.violations)).toEqual([]);
  }

  const gated = () => audit({ include: [document.documentElement], exclude: axeExclude.map((selector) => [selector]) });

  it("reports a context menu's focus guards to plain axe, and the gate passes with them left out", async () => {
    await renderInMain(
      <Menu contextTrigger={<div data-testid="area" style={{ width: 300, height: 200 }}>Recipe card text</div>}>
        <MenuItem onClick={() => {}}>Copy</MenuItem>
      </Menu>,
    );
    await userEvent.click(document.querySelector<HTMLElement>("[data-testid=area]")!, { button: "right", position: { x: 40, y: 30 } });
    await settled();
    await expectGuardsReported();
    expect(describeFindings(await gated())).toBe("");
  });

  it("reports a trigger menu's focus guards to plain axe, and the gate passes with them left out", async () => {
    await renderInMain(
      <Menu trigger={<Button>Actions</Button>}>
        <MenuItem onClick={() => {}}>Copy</MenuItem>
      </Menu>,
    );
    await userEvent.click(trigger());
    await settled();
    await expectGuardsReported();
    expect(describeFindings(await gated())).toBe("");
  });
});

describe("Menu first frame", () => {
  const positioner = () => document.querySelector<HTMLElement>('[data-ouro="menu-positioner"]');

  it("is in place from its first visible frame when its trigger opens it", async () => {
    placeFarBelow();
    await render(<Menu trigger={<Button>Actions</Button>}>{basicItems}</Menu>);
    const recording = recordPopupFrames(positioner);
    await userEvent.click(trigger());
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });

  it("is in place from its first visible frame when a right click opens it", async () => {
    placeFarBelow();
    await render(
      <Menu contextTrigger={<div data-testid="area" style={{ width: 300, height: 200 }}>Recipe card</div>}>{basicItems}</Menu>,
    );
    const recording = recordPopupFrames(positioner);
    await userEvent.click(document.querySelector<HTMLElement>('[data-testid="area"]')!, { button: "right", position: { x: 40, y: 30 } });
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });

  it("is in place from its first visible frame when the app opens it with open and anchor", async () => {
    placeFarBelow();
    function Anchored() {
      const [anchor, setAnchor] = useState<Element | null>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button ref={setAnchor} onClick={() => setOpen(true)}>
            Actions
          </Button>
          {anchor && (
            <Menu anchor={anchor} open={open} onOpenChange={setOpen} aria-label="Actions">
              {basicItems}
            </Menu>
          )}
        </>
      );
    }
    await render(<Anchored />);
    const recording = recordPopupFrames(positioner);
    await userEvent.click(trigger());
    await settledBox(drawn(positioner));
    expectFirstFramesInPlace(await recording.stop());
  });
});

describe("Dialog closed from a menu inside it", () => {
  const dialogPopup = () => document.querySelector<HTMLElement>('[data-ouro="dialog"]');
  function Edit() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Edit</Button>
        <Dialog title="Edit recipe" open={open} onOpenChange={setOpen}>
          <Menu trigger={<Button>More</Button>}>
            <MenuItem onClick={() => setOpen(false)}>Discard</MenuItem>
          </Menu>
        </Dialog>
      </>
    );
  }

  it.each(["Enter", "Space"])("stays closed while the %s that chose the item is held and let go, and opens at a fresh press", async (key) => {
    await render(<Edit />);
    trigger().focus();
    await userEvent.keyboard(`[${key}]`);
    await settledBox(dialogPopup);
    await act(async () => (page.getByRole("button", { name: "More" }).element() as HTMLElement).focus());
    await userEvent.keyboard("[Enter]");
    await expect.element(page.getByRole("menuitem", { name: "Discard" })).toHaveFocus();
    // One keyboard lets go of a key it holds before pressing it again; a second one repeats it.
    await userEvent.setup().keyboard(`[${key}>]`);
    await expect.poll(() => document.activeElement).toBe(trigger());
    await userEvent.setup().keyboard(`[${key}>3/]`);
    await expect.poll(dialogPopup).toBeNull();
    await userEvent.keyboard(`[${key}]`);
    await expect.poll(dialogPopup).not.toBeNull();
  });

  /** A dialog whose opener is a span: Base UI clicks one at any Space release. */
  function SpanOpener() {
    const [open, setOpen] = useState(false);
    return (
      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogTrigger nativeButton={false} render={<span id="span-opener" tabIndex={0} />}>Edit</DialogTrigger>
        <DialogPortal>
          <DialogBackdrop />
          <DialogViewport>
            <DialogPopup>
              <DialogTitle>Edit recipe</DialogTitle>
              <Menu trigger={<Button>More</Button>}>
                <MenuItem onClick={() => setOpen(false)}>Discard</MenuItem>
              </Menu>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>
    );
  }

  it.each(["Enter", "Space"])("stays closed when the %s that chose the item is let go on an opener that isn't a button, held or tapped", async (key) => {
    await render(<SpanOpener />);
    const opener = document.querySelector<HTMLElement>("#span-opener")!;
    for (const repeats of [0, 3]) {
      opener.focus();
      await userEvent.keyboard(`[${key}]`);
      await expect.poll(dialogPopup).not.toBeNull();
      await settledBox(dialogPopup);
      await act(async () => (page.getByRole("button", { name: "More" }).element() as HTMLElement).focus());
      await userEvent.keyboard("[Enter]");
      await expect.element(page.getByRole("menuitem", { name: "Discard" })).toHaveFocus();
      const keyboard = userEvent.setup();
      await keyboard.keyboard(`[${key}>]`);
      await expect.poll(() => document.activeElement).toBe(opener);
      if (repeats) await userEvent.setup().keyboard(`[${key}>${repeats}/]`);
      else await keyboard.keyboard(`[/${key}]`);
      await expect.poll(dialogPopup).toBeNull();
      expect(opener.getAttribute("aria-expanded")).toBe("false");
    }
  });

  it("stays open when the Space that chose a menu item is let go on its close, which isn't a button", async () => {
    function FromMenu() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Menu trigger={<Button>More</Button>}>
            <MenuItem onClick={() => setOpen(true)}>Edit</MenuItem>
          </Menu>
          <DialogRoot open={open} onOpenChange={setOpen}>
            <DialogPortal>
              <DialogBackdrop />
              <DialogViewport>
                <DialogPopup>
                  <DialogTitle>Edit recipe</DialogTitle>
                  <DialogClose nativeButton={false} render={<span id="span-close" tabIndex={0} />}>Done</DialogClose>
                </DialogPopup>
              </DialogViewport>
            </DialogPortal>
          </DialogRoot>
        </>
      );
    }
    await render(<FromMenu />);
    trigger().focus();
    await userEvent.keyboard("[Enter]");
    await expect.element(page.getByRole("menuitem", { name: "Edit" })).toHaveFocus();
    const keyboard = userEvent.setup();
    await keyboard.keyboard("[Space>]");
    await expect.poll(() => document.activeElement?.id).toBe("span-close");
    await keyboard.keyboard("[/Space]");
    await settledBox(dialogPopup);
    expect(document.activeElement?.id).toBe("span-close");
    await userEvent.keyboard("[Space]");
    await expect.poll(dialogPopup).toBeNull();
  });
});
