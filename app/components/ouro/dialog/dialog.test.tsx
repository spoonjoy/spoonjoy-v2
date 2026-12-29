import { createRef, StrictMode, useEffect, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Dialog, type DialogProps } from "~/components/ouro/dialog/dialog";
import { guardDialogFocusListeners } from "~/components/ouro/dialog/dialog-styles";
import {
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogPopupUnchecked,
  DialogPortal,
  AlertDialogRoot,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  DialogViewport,
} from "~/components/ouro/dialog/dialog-parts";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { act } from "~/lib/ouro/testing/act";
import { pressDuringScroll } from "~/lib/ouro/testing/press";
import { pageCss } from "~/lib/ouro/testing/page-css";
import { fillWidenedText } from "~/lib/ouro/text-fill";
import { pressTab } from "~/lib/ouro/testing/tab";

// Runs in Chromium and WebKit.


const FIX = "Pass trigger={<Button>…</Button>} for an uncontrolled dialog, or open and onOpenChange to control it.";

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
  await page.viewport(1280, 800);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
});

const popup = () => document.querySelector<HTMLElement>("[data-ouro-presentation]");
const dialogPopup = () => document.querySelector<HTMLElement>('[data-ouro="dialog"]');
const backdrop = () => document.querySelector<HTMLElement>('[data-ouro="dialog-backdrop"]');
const trigger = () => document.querySelector<HTMLElement>('[data-ouro="button"]')!;

/** Resolves after the next frame's animation callbacks. */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Waits until the open popup has finished its entrance (no starting style, no running transitions). */
async function settled() {
  await expect
    .poll(
      () => {
        const element = popup();
        return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
      },
      { interval: 50 },
    )
    .toBe(true);
}

async function openUncontrolled(props: Partial<DialogProps> = {}) {
  const children = props.children ?? (
    <label>
      Name <input aria-label="Name" />
    </label>
  );
  await render(
    <Dialog title="Edit recipe" trigger={<Button>Edit</Button>} {...(props as object)}>
      {children}
    </Dialog>,
  );
  await userEvent.click(trigger());
  await settled();
  return popup()!;
}

describe("header actions", () => {
  it("keeps the centered header simple when actions are absent", async () => {
    const element = await openUncontrolled({ presentation: "dialog" });
    const header = element.querySelector<HTMLElement>('[data-slot="dialog-header"]')!;
    expect(header.querySelector('[data-slot="dialog-actions"]')).toBeNull();
    expect(header.querySelector('[data-slot="dialog-heading"]')).toBeNull();
    expect(header.querySelector('[data-slot="dialog-title"]')?.parentElement).toBe(header);
  });

  it.each(["dialog", "sheet"] as const)("shows the title and description beside actions in %s presentation", async (presentation) => {
    const element = await openUncontrolled({
      presentation,
      description: "Share this recipe.",
      actions: <Button>Share</Button>,
    });
    const heading = element.querySelector<HTMLElement>(`[data-slot="${presentation}-heading"]`)!;
    expect(heading.textContent).toContain("Edit recipe");
    expect(heading.textContent).toContain("Share this recipe.");
    const titleStyle = getComputedStyle(heading.querySelector<HTMLElement>("h2")!);
    expect(titleStyle.overflow).toBe("hidden");
    expect(titleStyle.textOverflow).toBe("ellipsis");
    expect(titleStyle.whiteSpace).toBe("nowrap");
    expect(element.querySelector(`[data-slot="${presentation}-actions"]`)?.textContent).toContain("Share");
    const descriptionId = element.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(heading.querySelector(`#${CSS.escape(descriptionId!)}`)?.textContent).toBe("Share this recipe.");
    await expect.element(page.getByRole("dialog", { name: "Edit recipe" })).toBeVisible();
  });

  it.each(["dialog", "sheet"] as const)("shows actions with a hidden title and a separate footer in %s presentation", async (presentation) => {
    const action = vi.fn();
    const element = await openUncontrolled({
      presentation,
      hideTitle: true,
      actions: <Button onClick={action}>Share</Button>,
      footer: <Button>Done</Button>,
    });
    expect(element.querySelector(`[data-slot="${presentation}-header"]`)?.textContent).toContain("Share");
    expect(element.querySelector(`[data-slot="${presentation}-description"]`)).toBeNull();
    expect(element.querySelector("[data-ouro-footer]")?.textContent).toContain("Done");
    await userEvent.click(page.getByRole("button", { name: "Share" }));
    expect(action).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("dialog", { name: "Edit recipe" })).toBeVisible();
  });

  it.each(["dialog", "sheet"] as const)("keeps actions clear of close with doubled text in %s presentation", async (presentation) => {
    await page.viewport(390, 844);
    document.documentElement.style.fontSize = "32px";
    try {
      const element = await openUncontrolled({
        presentation,
        title: "A long title for the dialog",
        actions: <><Button>Share</Button><Button>More options</Button></>,
      });
      const close = element.querySelector<HTMLElement>("[data-ouro-dialog-close], [data-ouro-sheet-close]")!.getBoundingClientRect();
      const actions = element.querySelectorAll<HTMLElement>(`[data-slot="${presentation}-actions"] button`);
      expect(actions).toHaveLength(2);
      for (const action of actions) {
        const rect = action.getBoundingClientRect();
        expect(rect.right).toBeLessThanOrEqual(close.left + 0.5);
        expect(rect.left).toBeGreaterThanOrEqual(element.getBoundingClientRect().left - 0.5);
      }
    } finally {
      document.documentElement.style.fontSize = "";
    }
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

describe("automatic presentation", () => {
  it("renders a centered dialog at 1280px", async () => {
    const element = await openUncontrolled();
    await expect.element(page.getByRole("dialog", { name: "Edit recipe" })).toBeVisible();
    expect(element.getAttribute("role")).toBe("dialog");
    expect(element.getAttribute("data-ouro")).toBe("dialog");
    expect(element.getAttribute("data-ouro-presentation")).toBe("dialog");
    expect(backdrop()).not.toBeNull();
    const rect = element.getBoundingClientRect();
    expect(Math.abs(rect.left + rect.width / 2 - innerWidth / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.top + rect.height / 2 - innerHeight / 2)).toBeLessThanOrEqual(1);
  }, 30_000);

  it("is modal to assistive technology, centered and as a sheet: aria-modal, with the page behind hidden", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Behind";
    document.body.append(outside);
    try {
      for (const width of [1280, 390]) {
        await page.viewport(width, 844);
        const element = await openUncontrolled();
        expect(element.getAttribute("aria-modal")).toBe("true");
        expect(outside.closest('[aria-hidden="true"]')).not.toBeNull();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
        await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      }
    } finally {
      outside.remove();
    }
  });

  it("gives the page behind back to assistive technology when it closes, by Escape or Close: nothing left inert, hidden or guarded", async () => {
    const outside = document.createElement("button");
    outside.textContent = "Behind";
    document.body.append(outside);
    // What a closed dialog may not leave on the page (ourostack/ouro-ui#1812): a screen reader would skip what it marks.
    const leftovers = () => ({
      inert: document.querySelectorAll("[inert]").length,
      hidden: document.querySelectorAll('[aria-hidden="true"]:not(svg, svg *)').length,
      guards: document.querySelectorAll("[data-base-ui-focus-guard]").length,
    });
    try {
      for (const close of ["Escape", "Close"]) {
        await render(
          <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
            <input aria-label="Name" />
          </Dialog>,
        );
        const before = leftovers();
        await userEvent.click(trigger());
        await settled();
        expect(outside.closest('[aria-hidden="true"], [inert]')).not.toBeNull();
        if (close === "Escape") await userEvent.keyboard("{Escape}");
        else await userEvent.click(page.getByRole("button", { name: "Close" }));
        await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
        expect(outside.closest('[aria-hidden="true"], [inert]')).toBeNull();
        expect(leftovers()).toEqual(before);
        await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      }
    } finally {
      outside.remove();
    }
  });

  it("renders the bottom sheet at 390px", async () => {
    await page.viewport(390, 844);
    const element = await openUncontrolled();
    expect(element.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(element.getAttribute("data-ouro")).toBe("sheet");
    expect(element.getAttribute("data-side")).toBe("bottom");
    expect(element.getAttribute("role")).toBe("dialog");
    expect(dialogPopup()).toBeNull();
    expect(Math.round(element.getBoundingClientRect().bottom)).toBe(innerHeight);
  });

  it("gives the sheet's first field focus as it opens at 390px, not the sheet itself", async () => {
    await page.viewport(390, 844);
    const element = await openUncontrolled();
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Name");
    expect(document.activeElement).not.toBe(element);
  });

  it("follows presentation over the viewport", async () => {
    expect((await openUncontrolled({ presentation: "sheet" })).getAttribute("data-ouro-presentation")).toBe("sheet");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await page.viewport(390, 844);
    expect((await openUncontrolled({ presentation: "dialog" })).getAttribute("data-ouro-presentation")).toBe("dialog");
  });

  it("stays open in the new presentation when a resize crosses 640px, keeping controlled state", async () => {
    const onOpenChange = vi.fn();
    function Controlled() {
      const [open, setOpen] = useState(true);
      return (
        <Dialog
          title="Edit recipe"
          open={open}
          onOpenChange={(next) => {
            onOpenChange(next);
            setOpen(next);
          }}
        >
          <input aria-label="Name" />
        </Dialog>
      );
    }
    await render(<Controlled />);
    await settled();
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("dialog");
    await page.viewport(390, 844);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("sheet");
    await settled();
    await expect.element(page.getByRole("dialog", { name: "Edit recipe" })).toBeVisible();
    await page.viewport(1280, 800);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("dialog");
    await settled();
    expect(onOpenChange).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([1280, 390])("tells onOpenChange why it closed: Escape, or the Close button, at %ipx", async (width) => {
    await page.viewport(width, 844);
    const onOpenChange = vi.fn();
    function Controlled() {
      const [open, setOpen] = useState(true);
      return (
        <Dialog
          title="Edit recipe"
          open={open}
          onOpenChange={(next, reason) => {
            onOpenChange(next, reason);
            setOpen(next);
          }}
        >
          <input aria-label="Name" />
        </Dialog>
      );
    }
    const { rerender } = await render(<Controlled />);
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false, "escape-key");
    await rerender(<Controlled key="again" />);
    await settled();
    await page.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => popup()).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false, "close-press");
  });

  it("keeps an uncontrolled dialog open across a resize, and its trigger still opens it afterwards", async () => {
    await openUncontrolled();
    await page.viewport(390, 844);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("sheet");
    await settled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await userEvent.click(trigger());
    await settled();
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
  });
});

describe("onOpenChangeComplete", () => {
  it("tells once an open and a close have finished, centered and as a sheet", async () => {
    for (const presentation of ["dialog", "sheet"] as const) {
      const complete = vi.fn();
      const frame = (open: boolean) => (
        <Dialog title="Edit recipe" presentation={presentation} open={open} onOpenChange={() => {}} onOpenChangeComplete={complete}>
          Body
        </Dialog>
      );
      const { rerender } = await render(frame(true));
      await expect.poll(() => complete.mock.calls, { message: presentation }).toEqual([[true]]);
      await rerender(frame(false));
      await expect.poll(() => complete.mock.calls, { message: presentation }).toEqual([[true], [false]]);
      await rerender(<></>);
    }
  });
});

describe("closeOnOutsidePress", () => {
  it.each([1280, 390])("closes on a press on the backdrop by default, at %ipx", async (width) => {
    await page.viewport(width, 844);
    await openUncontrolled();
    await userEvent.click(document.body, { position: { x: 5, y: 5 } });
    await expect.poll(() => popup()).toBeNull();
  });

  it.each([1280, 390])("false keeps it open on a backdrop press, yet Escape closes it and focus returns to the trigger, centered and as a sheet, at %ipx", async (width) => {
    await page.viewport(width, 844);
    await openUncontrolled({ closeOnOutsidePress: false });
    await userEvent.click(document.body, { position: { x: 5, y: 5 } });
    await act(async () => {});
    expect(popup()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
  });
});

describe("Dialog server rendering", () => {
  it("renders on the server without throwing or rendering the popup", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <Dialog title="t" trigger={<Button>o</Button>}>
        x
      </Dialog>,
    );
    expect(html).toContain(">o<");
    expect(html).not.toContain("data-ouro-presentation");
    expect(error).not.toHaveBeenCalled();
  });

  it("renders a trigger that a Server Component passed as a lazy wrapper", () => {
    // What React's Flight client hands a client component for an element prop
    // (https://github.com/facebook/react/issues/32392): no `type` and no `props`.
    const fromServer = { $$typeof: Symbol.for("react.lazy"), _payload: <Button>o</Button>, _init: (payload: unknown) => payload } as unknown as ReactElement;
    const html = renderToString(
      <Dialog title="t" trigger={fromServer}>
        x
      </Dialog>,
    );
    expect(html).toContain(">o<");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it.each([
    ["uncontrolled", () => <Dialog title="t" trigger={<Button>o</Button>}>x</Dialog>],
    ["closed and controlled", () => <Dialog title="t" open={false} onOpenChange={() => {}}>x</Dialog>],
  ])("hydrates a %s Dialog at 390px with no hydration error, then opens as a sheet", async (_name, app) => {
    await page.viewport(390, 844);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    host.innerHTML = renderToString(app());
    const serverTrigger = host.querySelector('[data-ouro="button"]');
    await act(async () => {
      roots.push(hydrateRoot(host, <StrictMode>{app()}</StrictMode>, { onRecoverableError: recoverable }));
    });
    // Let the media query settle on the phone width after hydration: React commits
    // inside act, and a frame passes, so any media change event has fired.
    await act(nextFrame);
    expect(error).not.toHaveBeenCalled();
    expect(recoverable).not.toHaveBeenCalled();
    // The server-rendered trigger node survives the switch to the sheet form.
    expect(host.querySelector('[data-ouro="button"]')).toBe(serverTrigger);
    if (serverTrigger) {
      await userEvent.click(trigger());
      await settled();
      expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
    }
  });
});

describe("trigger", () => {
  it("keeps the same trigger node, and its keyboard focus, across resizes past 640px", async () => {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        Body
      </Dialog>,
    );
    const node = trigger();
    node.focus();
    for (const [width, height, wide] of [[390, 844, false], [1280, 800, true], [390, 844, false]] as const) {
      await page.viewport(width, height);
      await expect.poll(() => matchMedia("(min-width: 640px)").matches).toBe(wide);
      // The media change event fires before the next frame's callbacks; act commits the re-render.
      await act(nextFrame);
      expect(trigger()).toBe(node);
      expect(document.activeElement).toBe(node);
    }
    await userEvent.keyboard("{Enter}");
    await settled();
    expect(popup()!.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(node.getAttribute("aria-expanded")).toBe("true");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(node);
    expect(node.getAttribute("aria-expanded")).toBe("false");
    expect(node.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("focuses the popup, not the first input, after a pen opens the centered dialog", async () => {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        <input aria-label="Name" />
      </Dialog>,
    );
    const node = trigger();
    // Separate dispatches, as a real pen press and its click are.
    await act(() => node.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "pen", bubbles: true })));
    await act(() => node.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true })));
    await settled();
    await expect.poll(() => document.activeElement).toBe(popup());
  });

  it("keeps the trigger's own ref and onClick, and stays closed when onClick prevents default", async () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    await render(
      <Dialog
        title="Edit recipe"
        trigger={
          <Button ref={ref} onClick={onClick}>
            Edit
          </Button>
        }
      >
        Body
      </Dialog>,
    );
    expect(ref.current).toBe(trigger());
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    // An open would be committed by now: the click is handled and React has flushed.
    await act(async () => {});
    expect(popup()).toBeNull();
  });

  it("opens from a trigger that a Server Component handed over as a lazy wrapper", async () => {
    const onClick = vi.fn();
    // What React's server-component client passes while the trigger's module is loading.
    const wrapper = { $$typeof: Symbol.for("react.lazy"), _payload: null, _init: () => <Button onClick={onClick}>Edit</Button> } as unknown as ReactElement;
    await render(
      <Dialog title="Edit recipe" trigger={wrapper}>
        Body
      </Dialog>,
    );
    expect(trigger().textContent).toBe("Edit");
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    await userEvent.click(trigger());
    expect(onClick).toHaveBeenCalledOnce();
    await expect.poll(() => popup()).not.toBeNull();
  });
});

describe("Dialog below an app's own bar", () => {
  const viewport = () => document.querySelector<HTMLElement>('[data-ouro="dialog-viewport"]')!;
  const setInset = () => document.documentElement.style.setProperty("--ouro-inset-top", "40px");

  afterEach(() => {
    document.documentElement.style.removeProperty("--ouro-inset-top");
  });

  it("starts the backdrop and the centered viewport below --ouro-inset-top, and centres in the space under it", async () => {
    setInset();
    const element = await openUncontrolled();
    const layer = backdrop()!.getBoundingClientRect();
    const frame = viewport().getBoundingClientRect();
    expect(layer.top).toBe(40);
    expect(Math.round(layer.bottom)).toBeGreaterThanOrEqual(innerHeight);
    expect(frame.top).toBe(40);
    expect(Math.round(frame.bottom)).toBe(innerHeight);
    const rect = element.getBoundingClientRect();
    expect(Math.abs(rect.top + rect.height / 2 - (40 + innerHeight) / 2)).toBeLessThanOrEqual(1);
  });

  it("starts the backdrop and the viewport at the window's top when the app sets no inset", async () => {
    await openUncontrolled();
    expect(backdrop()!.getBoundingClientRect().top).toBe(0);
    expect(viewport().getBoundingClientRect().top).toBe(0);
  });
});

describe("Dialog stacking above the app's fixed bars", () => {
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
  const portal = () => document.querySelector<HTMLElement>('[data-ouro="dialog-portal"]')!;

  it.each([true, false])("shows above a Sheet it is opened from, modal %s", async (modal) => {
    await page.viewport(1280, 800);
    await render(
      <Sheet title="Look" side="right" modal={modal} open onOpenChange={() => {}}>
        <Dialog title="Rename look" trigger={<Button>Rename</Button>}>
          <input aria-label="Name" />
        </Dialog>
      </Sheet>,
    );
    await userEvent.click(page.getByRole("button", { name: "Rename" }));
    const field = page.getByRole("textbox", { name: "Name" });
    await expect.element(field).toBeVisible();
    await expect.poll(() => onTop(field.element() as HTMLElement)).toBe(true);
    // The dialog's backdrop covers the sheet too: a press on the sheet lands on the backdrop, not the sheet.
    const sheet = document.querySelector<HTMLElement>('[data-ouro="sheet"]')!;
    expect(onTop(sheet)).toBe(false);
  });

  it("puts the portal on the --ouro-layer level, as its own stacking context", async () => {
    await render(
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        Body
      </Dialog>,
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
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        Body
      </Dialog>,
    );
    await settled();
    expect(document.body.lastElementChild).toBe(portal());
    expect(onTop(dialogPopup()!)).toBe(true);
  });

  // WebKit restyles all of an app that stops or starts being the last child of body (#2742).
  it("keeps an empty last element in body while closed, and none when it renders into a container", async () => {
    const ends = () => document.querySelectorAll("body > template").length;
    document.querySelector("body > template")?.remove();
    const { host } = await render(
      <DialogRoot>
        <DialogPortal container={document.body.appendChild(document.createElement("div"))}>Body</DialogPortal>
      </DialogRoot>,
    );
    mounted.push(document.body.lastElementChild as HTMLElement);
    expect(ends()).toBe(0);
    const closed = await render(
      <DialogRoot>
        <DialogPortal>Body</DialogPortal>
      </DialogRoot>,
    );
    expect(ends()).toBe(1);
    for (const app of [host, closed.host]) expect(app.matches(":last-child")).toBe(false);
  });

  it("stays above a fixed app bar added after it when the app raises --ouro-layer past the bar", async () => {
    const bar = layer();
    document.documentElement.style.setProperty("--ouro-layer", String(bar + 10));
    try {
      await render(
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        Body
      </Dialog>,
    );
      await settled();
      // After the portal in the DOM, so at an equal level the bar would cover it.
      appBar(bar);
      expect(getComputedStyle(portal()).zIndex).toBe(String(bar + 10));
      expect(onTop(dialogPopup()!)).toBe(true);
    } finally {
      document.documentElement.style.removeProperty("--ouro-layer");
    }
  });
});

describe("centered dialog", () => {
  it("keeps its fixed sizes at a compact --spacing: the close button's 32px box and its 16px icon", async () => {
    await page.viewport(1280, 800);
    await openUncontrolled();
    const close = document.querySelector<HTMLElement>("[data-ouro-dialog-close]")!;
    const sizes = () => [close, close.querySelector("svg")!].map((element) => parseFloat(getComputedStyle(element).width));
    expect(sizes()).toEqual([expect.closeTo(32), expect.closeTo(16)]);
    popup()!.style.setProperty("--spacing", "0.2rem");
    expect(sizes()).toEqual([expect.closeTo(32), expect.closeTo(16)]);
  });

  it("keeps the title clear of the close button in a right-to-left page", async () => {
    document.documentElement.dir = "rtl";
    try {
      await openUncontrolled({ title: "A title long enough to run into the close button if the header left it no room" });
      const close = (page.getByRole("dialog").getByRole("button", { name: "Close" }).element() as HTMLElement).getBoundingClientRect();
      const title = page.getByRole("dialog").getByRole("heading").element().getBoundingClientRect();
      // The close button sits at the inline end, the left in right-to-left text; the title stops short of it.
      expect(close.left).toBeLessThan(title.left);
      expect(title.left).toBeGreaterThanOrEqual(close.right);
    } finally {
      document.documentElement.removeAttribute("dir");
    }
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    await openUncontrolled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger());
  });

  it("closes from an outside press", async () => {
    await openUncontrolled();
    await userEvent.click(document.body, { position: { x: 10, y: 10 } });
    await expect.poll(() => popup()).toBeNull();
  });

  it("has a visible, compact close button in the top corner, labelled by closeLabel", async () => {
    const element = await openUncontrolled({ closeLabel: "Dismiss" });
    const close = page.getByRole("dialog").getByRole("button", { name: "Dismiss" });
    const button = close.element() as HTMLElement;
    const rect = button.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    expect(rect.width).toBeGreaterThanOrEqual(24);
    expect(rect.width).toBeLessThanOrEqual(40);
    expect(rect.height).toBe(rect.width);
    expect(box.right - rect.right).toBeLessThanOrEqual(20);
    expect(rect.top - box.top).toBeLessThanOrEqual(20);
    expect(button.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    await userEvent.click(close);
    await expect.poll(() => popup()).toBeNull();
  });

  it("labels the close button Close by default", async () => {
    await openUncontrolled();
    await expect.element(page.getByRole("dialog").getByRole("button", { name: "Close" })).toBeVisible();
  });

  it("shows the sheet's close icon button in the top corner in sheet presentation too", async () => {
    await page.viewport(390, 844);
    await openUncontrolled({ closeLabel: "Dismiss" });
    const close = page.getByRole("dialog").getByRole("button", { name: "Dismiss" }).element();
    expect(close.hasAttribute("data-ouro-sheet-close")).toBe(true);
    expect(close.getBoundingClientRect().width).toBeGreaterThanOrEqual(32);
    expect(close.querySelector("svg")).not.toBeNull();
  });

  it.each([
    ["auto", 896],
    ["sm", 384],
    ["md", 512],
    ["lg", 640],
    ["xl", 896],
    ["2xl", 1152],
    ["full", 1280 - 32],
  ] as const)("caps size %s at %ipx wide", async (size, max) => {
    const element = await openUncontrolled({ size, children: <div style={{ width: 2000 }} /> } as Partial<DialogProps>);
    expect(element.getAttribute("data-size")).toBe(size);
    expect(element.getBoundingClientRect().width).toBe(max);
  });

  it.each([
    ["sm", 384],
    ["md", 512],
    ["lg", 640],
  ] as const)("keeps size %s at %ipx whatever the content", async (size, width) => {
    for (const children of ["Delete?", <div key="wide" style={{ width: 2000 }} />]) {
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
      const element = await openUncontrolled({ size, children } as Partial<DialogProps>);
      expect(element.getBoundingClientRect().width).toBe(width);
    }
  });

  it.each([
    ["auto", 896, 640],
    ["xl", 896, 800 - 32],
    ["2xl", 1152, 800 - 32],
    ["full", 1280 - 32, 800 - 32],
  ] as const)("fits size %s to its content, from 32rem up to %ipx", async (size, cap, capAt800) => {
    // Short content keeps md's 512px; a 700px gallery widens the dialog to fit it and its padding.
    const short = await openUncontrolled({ size, children: "Delete?" } as Partial<DialogProps>);
    expect(short.getBoundingClientRect().width).toBe(512);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    const wide = await openUncontrolled({ size, children: <div data-gallery="" style={{ width: 700, height: 100 }} /> } as Partial<DialogProps>);
    const body = wide.querySelector<HTMLElement>("[data-ouro-dialog-content]")!;
    const padding = parseFloat(getComputedStyle(body).paddingInlineStart) + parseFloat(getComputedStyle(body).paddingInlineEnd);
    expect(wide.getBoundingClientRect().width).toBe(700 + padding);
    expect(wide.getBoundingClientRect().width).toBeLessThan(cap);
    // On a narrower screen the cap gives way: auto's to 40rem, the others' to the viewport less its margins.
    await page.viewport(800, 800);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    const capped = await openUncontrolled({ size, children: <div style={{ width: 2000 }} /> } as Partial<DialogProps>);
    expect(capped.getBoundingClientRect().width).toBe(capAt800);
    expect(capped.getBoundingClientRect().left).toBe((800 - capAt800) / 2);
  });

  it.each([
    [1024, 1024 * 0.7],
    [1280, 896],
    [1440, 896],
  ] as const)("follows the screen by default: a wide table makes it %ipx wide on a %ipx screen", async (screen, width) => {
    await page.viewport(screen, 800);
    const table = (
      <table>
        <tbody>
          <tr>
            {Array.from({ length: 12 }, (_, index) => (
              <td key={index} style={{ whiteSpace: "nowrap" }}>Column {index + 1} of the table</td>
            ))}
          </tr>
        </tbody>
      </table>
    );
    const element = await openUncontrolled({ children: table } as Partial<DialogProps>);
    expect(element.getAttribute("data-size")).toBe("auto");
    expect(element.getBoundingClientRect().width).toBeCloseTo(width, 0);
  });

  it.each(["auto", "xl", "2xl", "full"] as const)(
    "keeps running text at a readable 65ch in size %s, so text alone does not widen it",
    async (size) => {
      const prose = "A sentence that runs on. ".repeat(40);
      const element = await openUncontrolled({
        size,
        description: prose,
        children: (
          <>
            <h3>{prose}</h3>
            <p>{prose}</p>
            <ul style={{ paddingInlineStart: 0 }}>
              <li>{prose}</li>
            </ul>
            {/* A label lays out as a block in a form; an inline label's text joins its parent's line. */}
            <label style={{ display: "grid" }}>
              {prose} <input aria-label="Name" />
            </label>
            <div data-ouro-text="">{prose}</div>
          </>
        ),
      } as Partial<DialogProps>);
      const body = element.querySelector<HTMLElement>("[data-ouro-dialog-content]")!;
      const padding = parseFloat(getComputedStyle(body).paddingInlineStart) + parseFloat(getComputedStyle(body).paddingInlineEnd);
      const texts = [...element.querySelectorAll<HTMLElement>("[data-ouro-dialog-title], [data-ouro-dialog-description], h3, p, li, label, [data-ouro-text]")];
      expect(texts).toHaveLength(7);
      // 65ch at each element's own font size. The title is too short to count.
      const measures = texts.slice(1).map((text) => parseFloat(getComputedStyle(text).maxWidth));
      for (const measure of measures) {
        expect(measure).toBeGreaterThan(400);
        expect(measure).toBeLessThan(800);
      }
      expect(element.getBoundingClientRect().width).toBeCloseTo(Math.max(512, Math.max(...measures) + padding), 0);
    },
  );

  it.each(["auto", "xl", "2xl", "full"] as const)(
    "fills the dialog's width with running text beside a wide table in size %s",
    async (size) => {
      const prose = "A sentence that runs on. ".repeat(40);
      const element = await openUncontrolled({
        size,
        description: prose,
        children: (
          <>
            <p>{prose}</p>
            <div style={{ display: "grid", gap: 12 }}>
              <h3>{prose}</h3>
            </div>
            <div className="flex flex-col items-stretch gap-4">
              <p>{prose}</p>
            </div>
            <div className="p-4">
              <p>{prose}</p>
            </div>
            <ul>
              <li>{prose}</li>
            </ul>
            <ul className="mt-4 list-disc ps-5 text-sm">
              <li className="min-w-0 items-center text-yellow-700">{prose}</li>
            </ul>
            <div style={{ display: "contents" }}>
              <p>{prose}</p>
            </div>
            <table style={{ width: 820 }}>
              <tbody>
                <tr>
                  <td>07:40</td>
                </tr>
              </tbody>
            </table>
          </>
        ),
      } as Partial<DialogProps>);
      const texts = [...element.querySelectorAll<HTMLElement>("[data-ouro-dialog-description], [data-ouro-dialog-content] :is(h3, p, li)")];
      expect(texts).toHaveLength(8);
      const inner = (box: Element) => {
        const style = getComputedStyle(box);
        return box.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
      };
      for (const text of texts) {
        const parent = text.parentElement!;
        expect(text.getBoundingClientRect().width).toBeCloseTo(inner(parent.style.display === "contents" ? parent.parentElement! : parent), 0);
        expect(text.getBoundingClientRect().width).toBeGreaterThan(parseFloat(getComputedStyle(text).maxWidth) + 50);
      }
      const body = element.querySelector("[data-ouro-dialog-content]")!;
      expect(inner(body)).toBeCloseTo(820, 0);
      expect(body.scrollWidth).toBe(body.clientWidth);
    },
  );

  it("keeps text in a row, and text with its own width or side margin, at its measure beside a wide table", async () => {
    const prose = "A sentence that runs on. ".repeat(40);
    const element = await openUncontrolled({
      children: (
        <>
          <div style={{ width: 820, height: 40 }} />
          <div data-row="" className="flex gap-4 p-4">
            <p>{prose}</p>
            <button type="button">Copy</button>
          </div>
          <div data-row="" style={{ display: "flex", columnGap: 8 }}>
            <p>{prose}</p>
            <button type="button">Copy</button>
          </div>
          <div data-row="" className="flex flex-col gap-4 sm:flex-row">
            <p>{prose}</p>
            <button type="button">Copy</button>
          </div>
          <div data-row="" className="p-4" style={{ display: "flex" }}>
            <p>{prose}</p>
            <button type="button">Copy</button>
          </div>
          <p className="ms-6">{prose}</p>
          <p className="me-6">{prose}</p>
          <p className="max-w-sm">{prose}</p>
          <style>{".lede { max-width: 40ch }"}</style>
          <p className="lede">{prose}</p>
          <p className="w-40">Short</p>
          <p className="w-3/4">{prose}</p>
          <figure data-row="" style={{ position: "relative", margin: 0, height: 200 }}>
            <p style={{ position: "absolute", insetInline: 16, bottom: 16 }}>{prose}</p>
          </figure>
          <span>
            <h4 style={{ display: "inline-block" }}>Short</h4>
          </span>
        </>
      ),
    } as Partial<DialogProps>);
    for (const row of element.querySelectorAll("[data-row]")) expect(row.scrollWidth).toBe(row.clientWidth);
    const paragraphs = [...element.querySelectorAll<HTMLElement>("[data-ouro-dialog-content] :is(p, h4)")];
    expect(paragraphs).toHaveLength(12);
    for (const paragraph of paragraphs) {
      expect(paragraph.getBoundingClientRect().width).toBeLessThanOrEqual(parseFloat(getComputedStyle(paragraph).maxWidth) + 0.5);
    }
    const body = element.querySelector("[data-ouro-dialog-content]")!;
    expect(body.scrollWidth).toBe(body.clientWidth);
  });

  it("fills text added or changed after the dialog opened, and measures it again when the window crosses a breakpoint", async () => {
    const prose = "A sentence that runs on. ".repeat(40);
    let update!: (step: number) => void;
    function Steps() {
      const [step, setStep] = useState(0);
      useEffect(() => {
        update = setStep;
      }, []);
      return (
        <>
          <div style={{ width: 600, height: 40 }} />
          {step > 0 && <p data-added="">{prose}</p>}
          <p data-changed="" className={step > 0 ? "" : "max-w-sm"}>
            {prose}
          </p>
          <div data-stack="" className="flex flex-col gap-4 min-[1100px]:flex-row">
            <p>{prose}</p>
            <button type="button">Copy</button>
          </div>
        </>
      );
    }
    const element = await openUncontrolled({ children: <Steps /> } as Partial<DialogProps>);
    const filled = (selector: string) => element.querySelector(selector)!.hasAttribute("data-ouro-fill");
    expect(filled("[data-changed]")).toBe(false);
    await act(() => update(1));
    await expect.poll(() => filled("[data-added]") && filled("[data-changed]")).toBe(true);
    const { innerWidth, innerHeight } = window;
    try {
      await page.viewport(1000, 800);
      await expect.poll(() => filled("[data-stack] p")).toBe(true);
      await page.viewport(1200, 800);
      await expect.poll(() => filled("[data-stack] p")).toBe(false);
    } finally {
      await page.viewport(innerWidth, innerHeight);
    }
  });

  it("measures its text again when the dialog or a pane in it widens, when text changes in place, and when a style shows it", async () => {
    const prose = "A sentence that runs on. ".repeat(40);
    let update!: (step: number) => void;
    function Steps() {
      const [step, setStep] = useState(0);
      useEffect(() => {
        update = setStep;
      }, []);
      return (
        <>
          <div className="@container">
            <div data-stack="" className="flex flex-col gap-4 @min-[750px]:flex-row">
              <p>{prose}</p>
              <button type="button">Copy</button>
            </div>
          </div>
          <div className="flex flex-col items-center">
            <p data-status="">{step === 1 ? prose : "Done"}</p>
          </div>
          <p data-shown="" style={{ display: step < 2 ? "none" : "block" }}>
            {prose}
          </p>
          <div className="flex">
            <div style={{ flexShrink: 0, width: 240, display: step < 3 ? "block" : "none" }} />
            <div className="@container min-w-0 flex-1">
              <div data-pane="" className="flex flex-col gap-4 @min-[750px]:flex-row">
                <p>{prose}</p>
                <button type="button">Copy</button>
              </div>
            </div>
          </div>
          <div>{step > 0 && <div style={{ width: 820, height: 40 }} />}</div>
        </>
      );
    }
    const element = await openUncontrolled({ children: <Steps /> } as Partial<DialogProps>);
    const filled = () => ["[data-stack] p", "[data-status]", "[data-shown]", "[data-pane] p"].map((selector) => element.querySelector(selector)!.hasAttribute("data-ouro-fill"));
    expect(filled()).toEqual([true, false, false, true]);
    await act(() => update(1));
    await expect.poll(filled).toEqual([false, true, false, true]);
    await act(() => update(2));
    await expect.poll(filled).toEqual([false, false, true, true]);
    await act(() => update(3));
    await expect.poll(filled).toEqual([false, false, true, false]);
  });

  it("measures a kept-mounted dialog's text only once it is open, and keeps its marks while it is closed", async () => {
    const prose = "A sentence that runs on. ".repeat(40);
    const drawn = async () => {
      for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
    };
    const popup = document.createElement("div");
    popup.hidden = true;
    popup.style.width = "820px";
    const text = document.createElement("p");
    text.style.setProperty("--measure", "65ch");
    text.textContent = prose;
    popup.append(text);
    const sheet = document.createElement("style");
    sheet.textContent = "p:not([data-ouro-fill=measuring]) { max-width: var(--measure) }";
    document.body.append(sheet, popup);
    mounted.push(sheet, popup);
    const stop = fillWidenedText(popup);
    expect(text.hasAttribute("data-ouro-fill")).toBe(false);
    popup.hidden = false;
    await expect.poll(() => text.getAttribute("data-ouro-fill")).toBe("");
    popup.hidden = true;
    const added = text.cloneNode(true) as HTMLElement;
    added.removeAttribute("data-ouro-fill");
    popup.append(added);
    await drawn();
    expect([text, added].map((node) => node.hasAttribute("data-ouro-fill"))).toEqual([true, false]);
    popup.hidden = false;
    await expect.poll(() => added.getAttribute("data-ouro-fill")).toBe("");
    stop();
    text.className = "changed";
    text.removeAttribute("data-ouro-fill");
    window.dispatchEvent(new Event("resize"));
    await drawn();
    expect(text.hasAttribute("data-ouro-fill")).toBe(false);
  });

  it("measures no text in a popup that turns filling off, so typing in one costs nothing", async () => {
    const row = (fillText?: boolean) => (
      <DialogRoot open>
        <DialogPortal>
          <DialogViewport>
            <DialogPopupUnchecked size="auto" {...(fillText === undefined ? {} : { fillText })}>
              <DialogTitle>Go to</DialogTitle>
              <div style={{ width: 300 }}>
                <p>{"A sentence that runs on. ".repeat(40)}</p>
              </div>
            </DialogPopupUnchecked>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>
    );
    const filled = () => dialogPopup()!.querySelector("p")!.hasAttribute("data-ouro-fill");
    const { rerender } = await render(row());
    await expect.poll(filled).toBe(true);
    await rerender(null);
    await render(row(false));
    await settled();
    expect(filled()).toBe(false);
  });

  it("leaves running text its full width in the fixed sizes", async () => {
    const element = await openUncontrolled({ size: "lg", children: <p>{"A sentence that runs on. ".repeat(40)}</p> } as Partial<DialogProps>);
    expect(getComputedStyle(element.querySelector("p")!).maxWidth).toBe("none");
  });

  it("lets the app's own max-width class on a paragraph win over the 65ch measure", async () => {
    const element = await openUncontrolled({
      children: <p className="max-w-none">{"A sentence that runs on. ".repeat(40)}</p>,
    } as Partial<DialogProps>);
    expect(getComputedStyle(element.querySelector("p")!).maxWidth).toBe("none");
    expect(element.getBoundingClientRect().width).toBe(896);
  });

  it.each(["auto", "sm", "md", "lg", "xl", "2xl", "full"] as const)(
    "keeps size %s inside a 390px phone's 16px margins when presentation is dialog",
    async (size) => {
      await page.viewport(390, 844);
      for (const children of ["Delete?", <div key="wide" style={{ width: 2000 }} />]) {
        await act(async () => roots.splice(0).forEach((root) => root.unmount()));
        const element = await openUncontrolled({ size, presentation: "dialog", children } as Partial<DialogProps>);
        expect(element.getAttribute("data-size")).toBe(size);
        const rect = element.getBoundingClientRect();
        expect(rect.left).toBe(16);
        expect(rect.width).toBe(390 - 32);
      }
    },
  );

  it("defaults to auto", async () => {
    expect((await openUncontrolled()).getAttribute("data-size")).toBe("auto");
  });

  it("hides the title visually with hideTitle and describes the dialog with description", async () => {
    const element = await openUncontrolled({ hideTitle: true, description: "Change the name." });
    await expect.element(page.getByRole("dialog", { name: "Edit recipe" })).toBeVisible();
    const title = document.querySelector<HTMLElement>("[data-ouro-dialog-title]")!;
    expect(title.getBoundingClientRect().width).toBeLessThanOrEqual(1);
    const describedBy = element.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)!.textContent).toBe("Change the name.");
  });

  it("fits on a phone with side margins when presentation is dialog", async () => {
    await page.viewport(390, 844);
    const element = await openUncontrolled({ presentation: "dialog" });
    const rect = element.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(16);
    expect(innerWidth - rect.right).toBeGreaterThanOrEqual(16);
  });

  it("scrolls a tall body inside the dialog and keeps clear of the screen edges", async () => {
    const element = await openUncontrolled({ children: <div style={{ height: 3000 }} /> } as Partial<DialogProps>);
    const rect = element.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(16);
    expect(innerHeight - rect.bottom).toBeGreaterThanOrEqual(16);
    const body = element.querySelector<HTMLElement>("[data-ouro-dialog-content]")!;
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
  });

  it("marks the popup and backdrop with data-ouro, and the portal isolates its stacking", async () => {
    await openUncontrolled();
    expect(dialogPopup()).not.toBeNull();
    expect(backdrop()).not.toBeNull();
    const portal = document.querySelector<HTMLElement>('[data-ouro="dialog-portal"]')!;
    expect(getComputedStyle(portal).isolation).toBe("isolate");
  });
});

describe("Dialog's top edge while its content changes", () => {
  /** A dialog whose steps the test adds and removes, as a first-run checklist ticks. */
  function Steps({ count }: { count: number }) {
    return (
      <Dialog title="Getting set up" open onOpenChange={() => {}}>
        <ol>
          {Array.from({ length: count }, (_, step) => (
            <li key={step} style={{ height: 40 }}>
              Step {step + 1}
            </li>
          ))}
        </ol>
      </Dialog>
    );
  }
  const box = () => dialogPopup()!.getBoundingClientRect();

  function KeptSteps({ open, height, instant = false }: { open: boolean; height: number; instant?: boolean }) {
    return (
      <DialogRoot open={open} onOpenChange={() => {}}>
        <DialogPortal keepMounted>
          <DialogViewport>
            <DialogPopup style={{ transitionDuration: instant ? "0s" : undefined }}>
              <DialogTitle>Getting set up</DialogTitle>
              <div style={{ height }} />
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>
    );
  }

  it("skips placement measurements while a kept-mounted popup is closed", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
    const top = vi.spyOn(HTMLElement.prototype, "offsetTop", "get");
    const viewportHeight = vi.spyOn(Element.prototype, "clientHeight", "get");
    const { rerender } = await render(<KeptSteps open={false} height={80} />);
    const element = dialogPopup()!;
    expect(element).not.toBeNull();
    const viewport = element.parentElement!;
    await nextFrame();
    await nextFrame();
    await rerender(<KeptSteps open={false} height={240} />);
    await page.viewport(1280, 700);
    await nextFrame();
    await nextFrame();
    expect(height.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(top.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(viewportHeight.mock.contexts.filter((node) => node === viewport)).toHaveLength(0);

    await rerender(<KeptSteps open height={240} />);
    await nextFrame();
    expect(Math.abs(box().top - (700 - box().bottom))).toBeLessThanOrEqual(1);
    expect(height.mock.contexts.filter((node) => node === element).length).toBeGreaterThan(0);

    [height, top, viewportHeight].forEach((spy) => spy.mockClear());
    await rerender(<KeptSteps open={false} height={240} />);
    await expect.poll(() => element.hidden).toBe(true);
    expect(height.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(top.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(viewportHeight.mock.contexts.filter((node) => node === viewport)).toHaveLength(0);

    await rerender(<KeptSteps open height={240} />);
    expect(element.hasAttribute("data-closed")).toBe(false);
    [height, top, viewportHeight].forEach((spy) => spy.mockClear());
    await act(async () => { element.hidden = true; });
    await nextFrame();
    await nextFrame();
    expect(height.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(top.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    expect(viewportHeight.mock.contexts.filter((node) => node === viewport)).toHaveLength(0);
  });

  it("reads the viewport's height once across a close and a same-size reopen, and again after a resize", async () => {
    const viewportHeight = vi.spyOn(Element.prototype, "clientHeight", "get");
    const { rerender } = await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    const viewport = element.parentElement!;
    await nextFrame();
    await nextFrame();
    await rerender(<KeptSteps open={false} height={240} />);
    await expect.poll(() => element.hidden).toBe(true);
    await nextFrame();
    viewportHeight.mockClear();
    await rerender(<KeptSteps open height={240} />);
    await settled();
    await nextFrame();
    await nextFrame();
    expect(viewportHeight.mock.contexts.filter((node) => node === viewport)).toHaveLength(0);
    expect(Math.abs(box().top - (window.innerHeight - box().bottom))).toBeLessThanOrEqual(1);

    await page.viewport(1280, 560);
    await expect.poll(() => viewportHeight.mock.contexts.filter((node) => node === viewport).length).toBeGreaterThan(0);
    await expect.poll(() => Math.abs(box().top - (window.innerHeight - box().bottom))).toBeLessThanOrEqual(1);
    viewportHeight.mockRestore();
  });

  it("reads the viewport's padding once per viewport height, however often its content resizes", async () => {
    const { rerender } = await render(<KeptSteps open height={80} />);
    await settled();
    const viewport = dialogPopup()!.parentElement!;
    await nextFrame();
    await nextFrame();
    const styles = vi.spyOn(window, "getComputedStyle");
    await rerender(<KeptSteps open height={240} />);
    await expect.poll(() => box().height).toBeGreaterThan(200);
    await rerender(<KeptSteps open height={120} />);
    await expect.poll(() => box().height).toBeLessThan(200);
    await nextFrame();
    expect(styles.mock.calls.filter(([node]) => node === viewport)).toHaveLength(0);
    styles.mockRestore();
  });

  it("places a reopened popup a frame later, forcing no layout read in the reopening itself", async () => {
    const { rerender } = await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    await rerender(<KeptSteps open={false} height={240} />);
    await expect.poll(() => element.hidden).toBe(true);
    const tops = vi.spyOn(HTMLElement.prototype, "offsetTop", "get");
    element.hidden = false;
    element.removeAttribute("data-closed");
    await Promise.resolve();
    await Promise.resolve();
    expect(tops.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    await expect.poll(() => tops.mock.contexts.filter((node) => node === element).length).toBeGreaterThan(0);
    tops.mockRestore();
  });

  it("writes the popup's top only when it changes", async () => {
    await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    await nextFrame();
    await nextFrame();
    const real = element.style;
    const writes: string[] = [];
    const spy = new Proxy(real, {
      set(target, key, value) {
        if (key === "top") writes.push(value);
        return Reflect.set(target, key, value);
      },
      get(target, key) {
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    Object.defineProperty(element, "style", { configurable: true, get: () => spy });
    const viewport = element.parentElement!;
    const before = viewport.clientWidth;
    await page.viewport(window.innerWidth - 40, window.innerHeight);
    await expect.poll(() => viewport.clientWidth).toBeLessThan(before);
    await nextFrame();
    await nextFrame();
    delete (element as { style?: unknown }).style;
    expect(writes).toEqual([]);
  });

  it("does not place a popup whose open state was toggled and restored before its frame, as it never moved", async () => {
    await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    await nextFrame();
    await nextFrame();
    const tops = vi.spyOn(HTMLElement.prototype, "offsetTop", "get");
    await act(async () => {
      element.setAttribute("data-closed", "");
      element.removeAttribute("data-closed");
    });
    await nextFrame();
    await nextFrame();
    expect(tops.mock.contexts.filter((node) => node === element)).toHaveLength(0);
    tops.mockRestore();
  });

  it("hands the popup its own listener methods back when the dialog unmounts", async () => {
    const { rerender } = await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    expect(Object.prototype.hasOwnProperty.call(element, "addEventListener")).toBe(true);
    await rerender(<div />);
    expect(Object.prototype.hasOwnProperty.call(element, "addEventListener")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(element, "removeEventListener")).toBe(false);
  });

  it("cancels the pending placement frame when the popup changes state again and when it unmounts", async () => {
    const { rerender } = await render(<KeptSteps open height={240} />);
    await settled();
    const element = dialogPopup()!;
    await nextFrame();
    await nextFrame();
    const requests = vi.spyOn(window, "requestAnimationFrame");
    const cancels = vi.spyOn(window, "cancelAnimationFrame");
    const pending = () => requests.mock.results[requests.mock.results.length - 1]!.value as number;
    element.setAttribute("data-closed", "");
    element.removeAttribute("data-closed");
    await Promise.resolve();
    await Promise.resolve();
    const first = pending();
    element.setAttribute("data-closed", "");
    element.removeAttribute("data-closed");
    await Promise.resolve();
    await Promise.resolve();
    expect(cancels).toHaveBeenCalledWith(first);
    const second = pending();
    cancels.mockClear();
    await rerender(<div />);
    expect(cancels).toHaveBeenCalledWith(second);
    requests.mockRestore();
    cancels.mockRestore();
  });

  it.each(["full", "reduced", "instant"] as const)("reopens centred before paint without a resize notification, with %s motion", async (motion) => {
    await commands.emulateMedia({ reducedMotion: motion === "reduced" ? "reduce" : "no-preference" });
    try {
      const observe = vi.spyOn(ResizeObserver.prototype, "observe");
      const instant = motion === "instant";
      const { rerender } = await render(<KeptSteps open height={80} instant={instant} />);
      await settled();
      const element = dialogPopup()!;
      const opened = box();
      await rerender(<KeptSteps open height={240} instant={instant} />);
      await expect.poll(() => box().height).toBeGreaterThan(opened.height + 100);
      await expect.poll(() => Math.round(box().top)).toBe(Math.round(opened.top));
      expect(element.style.top).not.toBe("0px");

      const placementObservers = observe.mock.calls.flatMap(([target], index) => {
        const observer = observe.mock.contexts[index];
        return (target === element || target === element.parentElement) && observer instanceof ResizeObserver ? [observer] : [];
      });
      expect(placementObservers.length).toBeGreaterThanOrEqual(2);
      placementObservers.forEach((observer) => observer.disconnect());
      await rerender(<KeptSteps open={false} height={240} instant={instant} />);
      await expect.poll(() => element.hasAttribute("data-closed") && element.getAnimations().length === 0).toBe(true);
      expect(dialogPopup()).toBe(element);
      await rerender(<KeptSteps open height={240} instant={instant} />);
      await nextFrame();
      expect(Math.abs(box().top - (800 - box().bottom))).toBeLessThanOrEqual(1);
    } finally {
      await commands.emulateMedia({ reducedMotion: "no-preference" });
    }
  });

  it("opens centred, then keeps its top edge where it opened as its content grows", async () => {
    const { rerender } = await render(<Steps count={2} />);
    await settled();
    const opened = box();
    expect(Math.abs(opened.top - (800 - opened.bottom))).toBeLessThanOrEqual(1);
    await rerender(<Steps count={6} />);
    await expect.poll(() => box().height).toBeGreaterThan(opened.height + 150);
    // The hold runs in a resize observer, after the frame's animation callbacks and before its paint.
    await expect.poll(() => Math.round(box().top)).toBe(Math.round(opened.top));
  });

  it("keeps its top edge where it opened as its content shrinks", async () => {
    const { rerender } = await render(<Steps count={6} />);
    await settled();
    const opened = box();
    await rerender(<Steps count={2} />);
    await expect.poll(() => box().height).toBeLessThan(opened.height - 150);
    // The hold runs in a resize observer, after the frame's animation callbacks and before its paint.
    await expect.poll(() => Math.round(box().top)).toBe(Math.round(opened.top));
  });

  it("moves up only as far as it must when it grows past the screen's bottom margin", async () => {
    const { rerender } = await render(<Steps count={6} />);
    await settled();
    const opened = box();
    await rerender(<Steps count={24} />);
    await expect.poll(() => box().height).toBe(800 - 32);
    // The hold runs in a resize observer before the next paint: read after it has.
    await nextFrame();
    await nextFrame();
    expect(box().bottom).toBeCloseTo(800 - 16, 0);
    expect(box().top).toBeLessThan(opened.top);
    expect(box().top).toBeGreaterThanOrEqual(16);
  });

  it("centres itself again for a window of a new size", async () => {
    const { rerender } = await render(<Steps count={2} />);
    await settled();
    await rerender(<Steps count={6} />);
    await expect.poll(() => box().height).toBeGreaterThan(300);
    await page.viewport(1280, 700);
    // The window's new height reaches the dialog's viewport, and its resize observer, before the dialog moves.
    await expect.poll(() => document.querySelector<HTMLElement>('[data-ouro="dialog-viewport"]')!.clientHeight).toBe(700);
    await expect.poll(() => Math.round(box().top - (700 - box().bottom))).toBe(0);
    await nextFrame();
    await nextFrame();
    const centred = Math.round(box().top);
    await rerender(<Steps count={8} />);
    await expect.poll(() => Math.round(box().top)).toBe(centred);
    expect(Math.round(box().top - (700 - box().bottom))).toBeGreaterThan(0);
  });

  it("leaves a popup taller than the room where the viewport puts it, as a full-screen viewer is", async () => {
    await render(
      <DialogRoot open onOpenChange={() => {}}>
        <DialogPortal>
          <DialogViewport>
            <DialogPopup style={{ marginBlock: -16, height: "calc(100% + 32px)", maxHeight: "none" }}>
              <DialogTitle>Photos</DialogTitle>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    await settled();
    expect(box().top).toBe(0);
    expect(box().height).toBe(800);
    expect(dialogPopup()!.style.top).toBe("0px");
  });

  it("keeps its top edge when only the window's width changes, as when a page's scroll bar comes or goes", async () => {
    const { rerender } = await render(<Steps count={6} />);
    await settled();
    const opened = Math.round(box().top);
    await rerender(<Steps count={2} />);
    await expect.poll(() => Math.round(box().top)).toBe(opened);
    await page.viewport(1100, 800);
    await expect.poll(() => Math.round(box().left)).toBe(Math.round((1100 - box().width) / 2));
    await nextFrame();
    await nextFrame();
    expect(Math.round(box().top)).toBe(opened);
  });
});

describe("footer", () => {
  const footer = (
    <>
      <Button variant="outline" tone="secondary">
        Cancel
      </Button>
      <Button>Save</Button>
    </>
  );

  it("presses the footer's default action on Return from a field, in a dialog and in a sheet", async () => {
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      const save = vi.fn();
      await openUncontrolled({
        footer: (
          <>
            <Button variant="outline" tone="secondary">
              Cancel
            </Button>
            <Button default onClick={save}>
              Save
            </Button>
          </>
        ),
      });
      (page.getByRole("textbox", { name: "Name" }).element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      expect(save).toHaveBeenCalledTimes(1);
      expect((save.mock.calls[0]![0] as KeyboardEvent).isTrusted).toBe(true);
      await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    }
  });

  it("lays out actions in a row at the end on wide screens", async () => {
    const element = await openUncontrolled({ footer });
    const row = element.querySelector<HTMLElement>("[data-ouro-footer]")!;
    const [cancel, save] = [...row.children].map((child) => child.getBoundingClientRect());
    expect(Math.round(cancel!.top)).toBe(Math.round(save!.top));
    expect(cancel!.right).toBeLessThan(save!.left);
    expect(Math.abs(row.getBoundingClientRect().right - 20 - save!.right)).toBeLessThanOrEqual(1);
  });

  it.each(["dialog", "sheet"] as const)("stacks actions full width on phones, the primary at the bottom (%s)", async (presentation) => {
    await page.viewport(390, 844);
    const element = await openUncontrolled({ footer, presentation });
    const row = element.querySelector<HTMLElement>("[data-ouro-footer]")!;
    const [cancel, save] = [...row.children].map((child) => child.getBoundingClientRect());
    expect(cancel!.bottom).toBeLessThanOrEqual(save!.top);
    expect(cancel!.width).toBe(save!.width);
    expect(cancel!.width).toBeGreaterThan(row.getBoundingClientRect().width - 48);
  });
});

describe("motion", () => {
  const transitionOf = (element: HTMLElement, property: string) => {
    const style = getComputedStyle(element);
    const index = style.transitionProperty.split(", ").indexOf(property);
    return index === -1
      ? undefined
      : {
          duration: style.transitionDuration.split(", ")[index],
          easing: style.transitionTimingFunction.split(/,\s(?![^(]*\))/)[index],
        };
  };

  it("scales from 0.96 on the ease-out token and fades, entering in 300ms and leaving in 200ms", async () => {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        Body
      </Dialog>,
    );
    const seen: Array<{ phase: string; transform: string; opacity: string }> = [];
    const observer = new MutationObserver(() => {
      const element = dialogPopup();
      if (!element) return;
      for (const phase of ["data-starting-style", "data-ending-style"]) {
        if (element.hasAttribute(phase) && !seen.some((entry) => entry.phase === phase)) {
          // A running transition reports its in-between value; pause it to read the target.
          element.style.transition = "none";
          const style = getComputedStyle(element);
          seen.push({ phase, transform: style.transform, opacity: style.opacity });
          element.style.transition = "";
        }
      }
    });
    // Watch only the state attributes: the callback's own style writes must not re-trigger it.
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-starting-style", "data-ending-style"],
      childList: true,
      subtree: true,
    });
    await userEvent.click(trigger());
    await settled();
    const element = dialogPopup()!;
    const easeOut = "cubic-bezier(0.23, 1, 0.32, 1)";
    expect(transitionOf(element, "transform")).toEqual({ duration: "0.3s", easing: easeOut });
    expect(transitionOf(element, "opacity")).toEqual({ duration: "0.3s", easing: easeOut });
    expect(transitionOf(backdrop()!, "opacity")).toEqual({ duration: "0.3s", easing: easeOut });
    element.setAttribute("data-ending-style", "");
    backdrop()!.setAttribute("data-ending-style", "");
    for (const leaving of [element, backdrop()!]) {
      const style = getComputedStyle(leaving);
      expect(style.transitionDuration).toBe("0.2s");
      expect(style.transitionTimingFunction.split(/,\s(?![^(]*\))/)[0]).toBe(easeOut);
    }
    element.removeAttribute("data-ending-style");
    backdrop()!.removeAttribute("data-ending-style");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => popup()).toBeNull();
    observer.disconnect();
    const scale = (transform: string) => new DOMMatrix(transform).a;
    const start = seen.find((entry) => entry.phase === "data-starting-style")!;
    const end = seen.find((entry) => entry.phase === "data-ending-style")!;
    expect(scale(start.transform)).toBeCloseTo(0.96, 3);
    expect(start.opacity).toBe("0");
    expect(scale(end.transform)).toBeCloseTo(0.96, 3);
    expect(end.opacity).toBe("0");
  });

  it("reads its enter and exit timing from the --ouro-dialog tokens, on the popup and the backdrop", async () => {
    const root = document.documentElement.style;
    root.setProperty("--ouro-dialog-duration", "320ms");
    root.setProperty("--ouro-dialog-ease", "cubic-bezier(0.32, 0.72, 0, 1)");
    root.setProperty("--ouro-dialog-exit-duration", "400ms");
    root.setProperty("--ouro-dialog-exit-ease", "cubic-bezier(0.5, 0, 0.5, 1)");
    try {
      const element = await openUncontrolled();
      const layers = [element, backdrop()!];
      for (const layer of layers) {
        const style = getComputedStyle(layer);
        expect(style.transitionDuration.split(", ")).toContain("0.32s");
        expect(style.transitionTimingFunction).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
        layer.setAttribute("data-ending-style", "");
        const leaving = getComputedStyle(layer);
        expect(leaving.transitionDuration.split(", ")).toEqual(Array(leaving.transitionDuration.split(", ").length).fill("0.4s"));
        expect(leaving.transitionTimingFunction).toContain("cubic-bezier(0.5, 0, 0.5, 1)");
        layer.removeAttribute("data-ending-style");
      }
    } finally {
      for (const name of ["duration", "ease", "exit-duration", "exit-ease"]) root.removeProperty(`--ouro-dialog-${name}`);
    }
  });

  it("stays centred: the dialog scales about its own middle, not its trigger", async () => {
    const element = await openUncontrolled();
    const box = element.getBoundingClientRect();
    const [x, y] = getComputedStyle(element).transformOrigin.split(" ").map(parseFloat);
    expect(x).toBeCloseTo(box.width / 2, 0);
    expect(y).toBeCloseTo(box.height / 2, 0);
  });

  it("fades the backdrop in to --ouro-backdrop-max", async () => {
    await openUncontrolled();
    await expect.poll(() => Number(getComputedStyle(backdrop()!).opacity)).toBeCloseTo(0.4, 2);
  });

  it("drops the scale under reduced motion and keeps the fade", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    const element = await openUncontrolled();
    expect(transitionOf(element, "transform")).toBeUndefined();
    expect(transitionOf(element, "opacity")!.duration).not.toBe("0s");
    element.style.transition = "none";
    element.setAttribute("data-ending-style", "");
    expect(getComputedStyle(element).transform).toBe("none");
    expect(getComputedStyle(element).opacity).toBe("0");
    element.removeAttribute("data-ending-style");
  });
});

describe("Dialog close button press", () => {
  /** The close button's scale once the press transition has finished. (The tint is proven in dialog.touch.test.tsx, where hover cannot give the same colour.) */
  async function pressed() {
    const close = document.querySelector<HTMLElement>("[data-ouro-dialog-close]")!;
    await commands.pointerPress({ selector: "[data-ouro-dialog-close]", action: "down" });
    try {
      let last = "";
      await expect
        .poll(
          () => {
            const now = getComputedStyle(close).scale;
            const still = now === last && close.getAnimations().length === 0;
            last = now;
            return still;
          },
          { interval: 50 },
        )
        .toBe(true);
      return { scale: last, transition: getComputedStyle(close).transitionDuration };
    } finally {
      await commands.pointerPress({ selector: "[data-ouro-dialog-close]", action: "up" });
    }
  }

  it("shrinks to the press scale on pointer-down, in the press duration", async () => {
    await openUncontrolled();
    const result = await pressed();
    expect(result.scale).toBe("0.97");
    expect(result.transition.split(", ")[0]).toBe("0.16s");
  });

  it("does not scale under reduced motion", async () => {
    await commands.emulateMedia({ reducedMotion: "reduce" });
    await openUncontrolled();
    const result = await pressed();
    expect(result.scale).toBe("none");
  });
});

describe("Dialog iOS backdrop rule", () => {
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
    // Opened without a click, which would scroll the trigger into view.
    await render(
      <Dialog title="Scrolled" open onOpenChange={() => {}}>
        Body
      </Dialog>,
    );
    await settled();
    const layer = backdrop()!;
    expect(getComputedStyle(layer).position).toBe("absolute");
    await expect
      .poll(() => {
        const rect = layer.getBoundingClientRect();
        return rect.top <= 0 && rect.bottom >= innerHeight;
      })
      .toBe(true);
    expect(window.scrollY).toBe(2000);
    window.scrollTo(0, 0);
  });

  it("clips the backdrop below --ouro-inset-top, since its top is anchored to the screen", async () => {
    const ios = document.createElement("style");
    ios.textContent = withIosRules(pageCss());
    document.head.append(ios);
    mounted.push(ios);
    document.documentElement.style.setProperty("--ouro-inset-top", "40px");
    try {
      await render(
        <Dialog title="Inset" open onOpenChange={() => {}}>
          Body
        </Dialog>,
      );
      await settled();
      const layer = backdrop()!;
      expect(getComputedStyle(layer).position).toBe("absolute");
      expect(getComputedStyle(layer).clipPath).toBe("inset(40px 0px 0px)");
      const bar = document.elementFromPoint(100, 20);
      expect(layer.contains(bar)).toBe(false);
    } finally {
      document.documentElement.style.removeProperty("--ouro-inset-top");
    }
  });
});

describe("Dialog dev messages", () => {
  it("throws the exact fix when neither trigger nor open is passed", () => {
    // @ts-expect-error -- neither trigger nor open
    const dialog = <Dialog title="Edit">Body</Dialog>;
    expect(() => renderToString(dialog)).toThrow(`[ouro-ui] Dialog: needs trigger or open with onOpenChange. Fix: ${FIX}`);
  });

  it("throws the exact fix when both trigger and open are passed", () => {
    const dialog = (
      // @ts-expect-error -- both trigger and open
      <Dialog title="Edit" trigger={<Button>Edit</Button>} open onOpenChange={() => {}}>
        Body
      </Dialog>
    );
    expect(() => renderToString(dialog)).toThrow(`[ouro-ui] Dialog: takes trigger or open, not both. Fix: ${FIX}`);
  });

  it("throws the exact fix when open comes without onOpenChange", () => {
    // @ts-expect-error -- open without onOpenChange
    const dialog = <Dialog title="Edit" open>Body</Dialog>;
    expect(() => renderToString(dialog)).toThrow(`[ouro-ui] Dialog: open needs onOpenChange. Fix: ${FIX}`);
  });

  it.each([[""], [undefined]])("warns when the title is missing (%j): it names the dialog for screen readers", async (title) => {
    await openUncontrolled({ title } as object);
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] Dialog: title is required; it names the dialog for screen readers. Fix: <Dialog title="Edit recipe">.',
    ]);
  });

  it("says once when it mounts already open after a press, since its transitions can't run", async () => {
    document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse" }));
    const { rerender } = await render(
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        Body
      </Dialog>,
    );
    await rerender(
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        Body again
      </Dialog>,
    );
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "[ouro-ui] Dialog: mounted already open, so its open and close transitions don't run; mount it closed and change open. Fix: <Dialog open={open} onOpenChange={setOpen}>.",
    ]);
  });

  it("warns once about guessed props and drops them from the DOM", async () => {
    const guessed = { isOpen: true, onClose: () => {}, position: "bottom", side: "left", snapPoints: [0.5] } as object;
    const element = await openUncontrolled(guessed);
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "[ouro-ui] Dialog: isOpen is not a prop. Fix: <Dialog open={open} onOpenChange={setOpen}>.",
      "[ouro-ui] Dialog: onClose is not a prop. Fix: <Dialog open={open} onOpenChange={setOpen}>.",
      "[ouro-ui] Dialog: position is not a prop; a Dialog is centered, or a bottom sheet on phones. Fix: <Sheet side=\"bottom\">.",
      "[ouro-ui] Dialog: side is not a prop; a Dialog is centered, or a bottom sheet on phones. Fix: <Sheet side=\"left\">.",
      "[ouro-ui] Dialog: snapPoints is not a prop; a Dialog fits its content. Fix: <Sheet snapPoints={[0.5, 1]}>.",
    ]);
    for (const name of ["isopen", "position", "side", "snappoints"]) expect(element.hasAttribute(name)).toBe(false);
  });

  it("renders the auto size and auto presentation for values that are not Ouro UI's, and warns once with each fix", async () => {
    const element = await openUncontrolled({ size: "xs", presentation: "modal" } as object);
    expect(element.getAttribute("data-size")).toBe("auto");
    expect(element.getAttribute("data-ouro-presentation")).toBe("dialog");
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] Dialog: size="xs" is not a size; use "auto", "sm", "md", "lg", "xl", "2xl", "full". Fix: <Dialog size="md">.',
      '[ouro-ui] Dialog: presentation="modal" is not a presentation; use "auto", "dialog", "sheet". Fix: <Dialog presentation="auto">.',
    ]);
  });

  it.each([
    ["bg-white", ":root { --popover: …; } .dark { --popover: …; }"],
    ["rounded-none", ":root { --radius: 0px }"],
    ["text-lg", '<Dialog title="…"><div className="text-lg">…</div></Dialog>'],
  ])("warns about the appearance class %s once, as Dialog, in either presentation", async (token, fix) => {
    const element = await openUncontrolled({ className: `mt-4 ${token}` });
    expect(element.classList.contains("mt-4")).toBe(true);
    await page.viewport(390, 844);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("sheet");
    expect(popup()!.classList.contains("mt-4")).toBe(true);
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      `[ouro-ui] Dialog: "${token}" sets appearance, and className is for layout only. Fix: ${fix}.`,
    ]);
  });
});

describe("Dialog parts", () => {
  it("mark the buttons they render as the dialog's, and leave a rendered Button its own marker", async () => {
    await render(
      <DialogRoot>
        <DialogTrigger>Edit</DialogTrigger>
        <DialogTrigger render={<Button>Rename</Button>} />
        <DialogPortal>
          <DialogViewport>
            <DialogPopup>
              <DialogTitle>Parts</DialogTitle>
              <DialogContent>Body</DialogContent>
              <DialogClose>Close</DialogClose>
              <DialogClose render={<Button>Done</Button>} />
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    const marks = () => [...document.querySelectorAll("button")].map((element) => `${element.getAttribute("data-ouro-control")}/${element.getAttribute("data-ouro-part")}`);
    expect(marks()).toEqual(["dialog/trigger", "button/root"]);
    await userEvent.click(page.getByRole("button", { name: "Edit" }));
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    expect(marks()).toEqual(["dialog/trigger", "button/root", "dialog/close", "button/root"]);
    expect(document.querySelector("[data-ouro-dialog-content]")!.getAttribute("data-ouro-part")).toBe("content");
  });

  it("renders the auto DialogPopup for a size that is not one of Ouro UI's, and warns once with the fix", async () => {
    await render(
      <DialogRoot open>
        <DialogPortal>
          <DialogViewport>
            <DialogPopup {...({ size: "xs" } as object)}>
              <DialogTitle>Parts</DialogTitle>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    await expect.poll(() => dialogPopup()?.getAttribute("data-size")).toBe("auto");
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '[ouro-ui] DialogPopup: size="xs" is not a size; use "auto", "sm", "md", "lg", "xl", "2xl", "full". Fix: <DialogPopup size="md">.',
    ]);
  });

  it("AlertDialogRoot, the root ConfirmDialog uses, opens the same parts as an alert dialog", async () => {
    await render(
      <AlertDialogRoot open>
        <DialogPortal>
          <DialogViewport>
            <DialogPopup>
              <DialogTitle>Delete the recipe?</DialogTitle>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </AlertDialogRoot>,
    );
    await expect.element(page.getByRole("alertdialog", { name: "Delete the recipe?" })).toBeVisible();
  });

  it("compose into a working dialog", async () => {
    const ref = createRef<HTMLDivElement>();
    await render(
      <DialogRoot>
        <DialogTrigger render={<Button>Open</Button>} />
        <DialogPortal>
          <DialogBackdrop ref={ref} />
          <DialogViewport>
            <DialogPopup className="mt-4" size="sm">
              <DialogTitle>Parts</DialogTitle>
              <DialogDescription>Built from parts.</DialogDescription>
              <DialogContent className="mt-2">Body</DialogContent>
              <DialogFooter>
                <DialogClose render={<Button>Done</Button>} />
              </DialogFooter>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    await userEvent.click(trigger());
    await expect.element(page.getByRole("dialog", { name: "Parts" })).toBeVisible();
    expect(dialogPopup()!.getAttribute("data-size")).toBe("sm");
    expect(ref.current).toBe(backdrop());
    await userEvent.click(page.getByRole("button", { name: "Done" }));
    await expect.poll(() => dialogPopup()).toBeNull();
  });

  it.each([
    ["DialogPopup", "bg-white", ":root { --popover: …; } .dark { --popover: …; }"],
    ["DialogContent", "text-lg", '<DialogContent><div className="text-lg">…</div></DialogContent>'],
  ])("%s warns about the appearance class %s", async (part, token, fix) => {
    await render(
      <DialogRoot defaultOpen>
        <DialogPortal>
          <DialogViewport>
            <DialogPopup className={part === "DialogPopup" ? token : undefined}>
              <DialogTitle>Checked</DialogTitle>
              <DialogContent className={part === "DialogContent" ? token : undefined}>Body</DialogContent>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    await expect.poll(() => dialogPopup()).not.toBeNull();
    expect(warn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      `[ouro-ui] ${part}: "${token}" sets appearance, and className is for layout only. Fix: ${fix}.`,
    ]);
  });

  const shape = (inner: string) =>
    `<DialogRoot><DialogTrigger render={<Button>Open</Button>} /><DialogPortal><DialogBackdrop /><DialogViewport><DialogPopup>${inner}</DialogPopup></DialogViewport></DialogPortal></DialogRoot>`;

  it.each([
    ["DialogTrigger", <DialogTrigger key="t" />, shape("…")],
    ["DialogPortal", <DialogPortal key="p" />, shape("…")],
    ["DialogBackdrop", <DialogBackdrop key="b" />, shape("…")],
    ["DialogViewport", <DialogViewport key="v" />, shape("…")],
    ["DialogPopup", <DialogPopup key="pp" />, shape("…")],
    ["DialogTitle", <DialogTitle key="ti">T</DialogTitle>, shape("<DialogTitle>…</DialogTitle>…")],
    ["DialogDescription", <DialogDescription key="d">D</DialogDescription>, shape("<DialogTitle>…</DialogTitle><DialogDescription>…</DialogDescription>…")],
    ["DialogContent", <DialogContent key="c" />, shape("<DialogTitle>…</DialogTitle><DialogContent>…</DialogContent>")],
    ["DialogFooter", <DialogFooter key="f" />, shape("<DialogTitle>…</DialogTitle><DialogContent>…</DialogContent><DialogFooter>…</DialogFooter>")],
    ["DialogClose", <DialogClose key="cl" />, shape("<DialogTitle>…</DialogTitle><DialogFooter><DialogClose>…</DialogClose></DialogFooter>")],
  ])("%s outside DialogRoot throws with the correct JSX shape", (name, element, jsx) => {
    expect(() => renderToString(element)).toThrow(`[ouro-ui] ${name}: must be rendered inside <DialogRoot>. Fix: ${jsx}.`);
  });
});

describe("Dialog and the page's scroll", () => {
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
              <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
                <input aria-label="Name" />
              </Dialog>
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

  /** Far taller than the scroll goes, and kept at its size while pressed, so the press lands on it at any point of the scroll. */
  const tallButton = { height: 20000, "--ouro-press-scale": 1 } as CSSProperties;

  /** A dialog its own trigger opens, or one a Button opens that says it does (`aria-haspopup="dialog"`), as an app's controlled dialog. */
  function Controlled({ tall }: { tall: boolean }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button aria-haspopup="dialog" style={tall ? tallButton : undefined} onClick={() => setOpen(true)}>
          Sound the alarm
        </Button>
        <Dialog title="All hands" open={open} onOpenChange={setOpen}>
          <input aria-label="Name" />
        </Dialog>
      </>
    );
  }

  for (const opener of ["trigger", "controlled"] as const) {
    for (const reduced of [false, true]) {
      it(`opens and leaves the page where the press found it, pressed mid-scroll, by its ${opener === "trigger" ? "trigger" : "app's Button"}${reduced ? ", with reduced motion" : ""}`, async () => {
        // A smooth scroll is under way (a toast's, say) when the person presses the button. Had the
        // page gone on scrolling, it would no longer be where the press found it, and the release
        // could land on what moved under the pointer. The pointer goes to one place in the window
        // (the fixed mark's), on a button far taller than the scroll goes, so the press lands on it
        // however late it comes on a loaded runner, while the page sways between two places until
        // the press.
        if (reduced) await commands.emulateMedia({ reducedMotion: "reduce" });
        await render(
          <div style={{ height: 30000, paddingTop: 2300 }}>
            {opener === "trigger" ? (
              <Dialog title="All hands" trigger={<Button style={tallButton}>Sound the alarm</Button>}>
                <input aria-label="Name" />
              </Dialog>
            ) : (
              <Controlled tall />
            )}
            <div data-press-here="" style={{ position: "fixed", top: 500, left: 40, width: 1, height: 1, pointerEvents: "none" }} />
            <div data-rest-here="" style={{ position: "fixed", top: 100, left: 600, width: 10, height: 10 }} />
          </div>,
        );
        await userEvent.hover(document.querySelector("[data-rest-here]")!);
        const { pressedAt, moving } = await pressDuringScroll("[data-press-here]", { from: 2000, to: 14000, scroll: "underway" });
        await expect.poll(() => {
          const open = popup();
          return Boolean(open?.hasAttribute("data-open") && !open.hasAttribute("data-starting-style") && open.getAnimations().length === 0);
        }).toBe(true);
        await frame();
        await frame();
        expect(window.scrollY).toBe(pressedAt);
        // The page was moving when the press found it.
        expect(moving).toBe(true);
      });
    }
  }

  it("leaves the page free at an arrow key on a Button that opens a dialog, which opens nothing", async () => {
    // A button opens on its click, which Enter and Space make; an arrow on it only scrolls the page.
    await render(
      <div style={{ height: 5000 }}>
        <header style={{ position: "sticky", top: 0, height: 100 }}>
          <Controlled tall={false} />
        </header>
      </div>,
    );
    // scrollend fires once for every scroll, including the instant resets below; a listener added
    // right after one of those calls can catch its own scrollend instead of the arrow key's, so each
    // scroll here is awaited by its own listener, added before the scroll that it is for.
    const scrollEnd = () => new Promise<void>((resolve) => window.addEventListener("scrollend", () => resolve(), { once: true }));
    const toTwoThousand = scrollEnd();
    window.scrollTo({ top: 2000, behavior: "instant" });
    await toTwoThousand;
    document.documentElement.style.scrollBehavior = "smooth";
    document.querySelector<HTMLElement>('[data-ouro="button"]')!.focus({ preventScroll: true });
    const arrowScroll = scrollEnd();
    const scrollStarted = new Promise<boolean>((resolve) => {
      window.addEventListener("scroll", () => resolve(true), { once: true });
      // real clock: WebKit sends no scroll at all for a synthetic arrow key, so none is waited for past this
      setTimeout(() => resolve(false), 500);
    });
    await userEvent.keyboard("{ArrowDown}");
    if (await scrollStarted) await arrowScroll;
    // scrollend is not always the last word on a loaded runner: the arrow's scroll is over once the
    // page holds the same position across two frames.
    let last = -1;
    await expect
      .poll(async () => {
        await frame();
        await frame();
        const settled = window.scrollY === last;
        last = window.scrollY;
        return settled;
      })
      .toBe(true);
    window.scrollTo({ top: 1500, behavior: "instant" });
    await frame();
    await frame();
    expect(window.scrollY).toBe(1500);
    expect(popup()).toBeNull();
  });
});

describe("Dialog's trigger and a page scroll at the press", () => {
  // A smooth scroll begins as the press goes down, ahead of the trigger's own handlers: the press
  // stops it where it is, the release (or the key) clicks the trigger, and the dialog opens there.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const input of ["pointer", "Enter"] as const) {
    it(`stops a smooth scroll where ${input === "pointer" ? "a press" : "Enter"} on its trigger found it, and opens`, async () => {
      const pointerDown = vi.fn();
      const keyDown = vi.fn();
      await render(
        <div style={{ height: 5000 }}>
          <header style={{ position: "sticky", top: 0, height: 100 }}>
            <Dialog title="Edit recipe" trigger={<button type="button" data-opener="" onPointerDown={pointerDown} onKeyDown={keyDown}>
              Edit
            </button>}>
              <input aria-label="Name" />
            </Dialog>
          </header>
        </div>,
      );
      window.scrollTo({ top: 2000, behavior: "instant" });
      document.documentElement.style.scrollBehavior = "smooth";
      document.addEventListener(input === "pointer" ? "pointerdown" : "keydown", () => window.scrollTo({ top: 4000 }), { capture: true, once: true });
      const opener = document.querySelector<HTMLElement>('[data-opener]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-opener]', action: "down" });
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

describe("DialogTrigger and a page scroll at the press", () => {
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
            <DialogRoot>
              <DialogTrigger onPointerDown={pointerDown} onKeyDown={keyDown}>
                Open
              </DialogTrigger>
            </DialogRoot>
          </header>
        </div>,
      );
      window.scrollTo({ top: 2000, behavior: "instant" });
      document.documentElement.style.scrollBehavior = "smooth";
      document.addEventListener(input === "pointer" ? "pointerdown" : "keydown", () => window.scrollTo({ top: 4000 }), { capture: true, once: true });
      const opener = document.querySelector<HTMLElement>('[data-ouro-control="dialog"][data-ouro-part="trigger"]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-ouro-control="dialog"][data-ouro-part="trigger"]', action: "down" });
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

describe("DialogTrigger with no handlers of its own", () => {
  for (const input of ["pointer", "Enter"] as const) {
    it(`opens from ${input === "pointer" ? "a press" : "Enter"}, and the press hold raises no error`, async () => {
      await render(<DialogRoot><DialogTrigger>Open</DialogTrigger></DialogRoot>);
      const errors: string[] = [];
      const onError = (event: ErrorEvent) => {
        errors.push(event.message);
        event.preventDefault();
      };
      window.addEventListener("error", onError);
      const opener = document.querySelector<HTMLElement>('[data-ouro-control="dialog"][data-ouro-part="trigger"]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-ouro-control="dialog"][data-ouro-part="trigger"]', action: "down" });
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

describe("Dialog's Button trigger with no handlers of its own", () => {
  for (const input of ["pointer", "Enter"] as const) {
    it(`opens from ${input === "pointer" ? "a press" : "Enter"}, and the press hold raises no error`, async () => {
      await render(<Dialog title="Edit recipe" trigger={<Button>Edit</Button>}><input aria-label="Name" /></Dialog>);
      const errors: string[] = [];
      const onError = (event: ErrorEvent) => {
        errors.push(event.message);
        event.preventDefault();
      };
      window.addEventListener("error", onError);
      const opener = document.querySelector<HTMLElement>('[data-ouro="button"]')!;
      if (input === "pointer") {
        await commands.pointerPress({ selector: '[data-ouro="button"]', action: "down" });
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

describe("DialogTrigger rendered as another element", () => {
  // Base UI clicks a trigger that is no <button> itself, at Enter's keydown and Space's keyup, so its
  // click ends the press's hold there too, and an app's scroll right after the dialog opens is its own.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  for (const key of ["Enter", "Space"] as const) {
    it(`lets the page go at the click ${key} makes, with nativeButton={false}`, async () => {
      await render(
        <div style={{ height: 5000 }}>
          <header style={{ position: "sticky", top: 0, height: 100 }}>
            <DialogRoot>
              <DialogTrigger nativeButton={false} render={<span tabIndex={0} />}>
                Open
              </DialogTrigger>
            </DialogRoot>
          </header>
        </div>,
      );
      window.scrollTo({ top: 2000, behavior: "instant" });
      const opener = document.querySelector<HTMLElement>("header span")!;
      opener.focus({ preventScroll: true });
      await userEvent.keyboard(`{${key}}`);
      await expect.poll(() => opener.getAttribute("aria-expanded")).toBe("true");
      window.scrollTo({ top: 1500, behavior: "instant" });
      await frame();
      await frame();
      expect(window.scrollY).toBe(1500);
    });
  }
});

describe("first focus with a scrolling body", () => {
  const tall = <p style={{ margin: 0, height: 2000 }}>A long note.</p>;
  const name = () => document.querySelector<HTMLElement>('input[aria-label="Name"]');
  const body = () => document.querySelector<HTMLElement>("[data-ouro-dialog-content]");
  const close = () => document.querySelector<HTMLElement>("[data-ouro-dialog-close]");
  const field = (
    <label>
      Name <input aria-label="Name" />
    </label>
  );
  // A keyboard open: Enter on the trigger, which is what puts first focus on the first tab stop.
  async function openByKeyboard(children: ReactNode) {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        {children}
      </Dialog>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
  }

  it("puts first focus on the first control in a scrolling body, not on the body", async () => {
    await openByKeyboard(<>{field}{tall}</>);
    await expect.poll(() => body()?.getAttribute("tabindex")).toBe("0");
    await expect.poll(() => document.activeElement).toBe(name());
  });

  it("puts first focus on a control below the fold, not on the body", async () => {
    await openByKeyboard(<>{tall}{field}</>);
    await expect.poll(() => body()?.getAttribute("tabindex")).toBe("0");
    await expect.poll(() => document.activeElement).toBe(name());
  });

  it("puts first focus on the close button when the body has no control", async () => {
    await openByKeyboard(tall);
    await expect.poll(() => body()?.getAttribute("tabindex")).toBe("0");
    await expect.poll(() => document.activeElement).toBe(close());
  });

  it("keeps the scrolling body in reach of Tab", async () => {
    await openByKeyboard(<>{field}{tall}</>);
    await expect.poll(() => document.activeElement).toBe(name());
    await pressTab({ shift: true });
    await expect.poll(() => document.activeElement).toBe(body());
  });

  it("skips a disabled control and one that is hidden when it picks the first", async () => {
    await openByKeyboard(
      <>
        <button disabled>Off</button>
        <button hidden>Gone</button>
        <button>Edit name</button>
        {tall}
      </>,
    );
    await expect.poll(() => document.activeElement?.textContent).toBe("Edit name");
  });
});

describe("first focus with a field in the footer", () => {
  const empty = <p style={{ margin: 0 }}>No cookbooks yet.</p>;
  const newName = () => document.querySelector<HTMLElement>('input[aria-label="New cookbook"]');
  async function openByKeyboard(children: ReactNode, footer: ReactNode) {
    await render(
      <Dialog title="Save to cookbook" trigger={<Button>Save</Button>} footer={footer}>
        {children}
      </Dialog>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
  }

  it("puts first focus on a footer field, not on Close, when the body has no control", async () => {
    await openByKeyboard(
      empty,
      <>
        <input aria-label="New cookbook" />
        <Button>Create</Button>
      </>,
    );
    await expect.poll(() => document.activeElement).toBe(newName());
  });

  it("leaves the footer's buttons and checkboxes to Tab, and puts first focus on Close", async () => {
    await openByKeyboard(
      empty,
      <>
        <input type="checkbox" aria-label="Pin it" />
        <Button>Create</Button>
      </>,
    );
    await expect.poll(() => document.activeElement).toBe(document.querySelector("[data-ouro-dialog-close]"));
  });

  it("still puts first focus on the body's control before a footer field", async () => {
    await openByKeyboard(<button>Pick a cookbook</button>, <input aria-label="New cookbook" />);
    await expect.poll(() => document.activeElement?.textContent).toBe("Pick a cookbook");
  });
});

describe("first focus after the last press, with and without a trigger", () => {
  const tall = <p style={{ margin: 0, height: 2000 }}>A long note.</p>;
  const name = () => document.querySelector<HTMLElement>('input[aria-label="Name"]');
  const children = (
    <>
      <label>
        Name <input aria-label="Name" />
      </label>
      {tall}
    </>
  );

  // A press on the page, which the document's listener records as the last input.
  const press = (pointerType: string) => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { pointerType, bubbles: true }));
  };

  // An app's own button opens this dialog, which has no trigger of its own, after the given press.
  async function openControlled(pointerType: string) {
    const view = await render(
      <Dialog title="Edit recipe" open={false} onOpenChange={() => {}}>
        {children}
      </Dialog>,
    );
    press(pointerType);
    await view.rerender(
      <Dialog title="Edit recipe" open onOpenChange={() => {}}>
        {children}
      </Dialog>,
    );
    await settled();
    return popup()!;
  }

  // A press on the dialog's own trigger, then the click it makes.
  async function openWithTrigger(pointerType: string) {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        {children}
      </Dialog>,
    );
    const node = trigger();
    await act(() => node.dispatchEvent(new PointerEvent("pointerdown", { pointerType, bubbles: true })));
    await act(() => node.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true })));
    await settled();
    return popup()!;
  }

  it("focuses the popup after a touch, when the dialog has no trigger", async () => {
    const element = await openControlled("touch");
    await expect.poll(() => document.activeElement).toBe(element);
  });

  it("focuses the popup after a pen press, when the dialog has no trigger", async () => {
    const element = await openControlled("pen");
    await expect.poll(() => document.activeElement).toBe(element);
  });

  it("focuses the body's first control after a mouse press, when the dialog has no trigger", async () => {
    await openControlled("mouse");
    await expect.poll(() => document.activeElement).toBe(name());
  });

  it("focuses the body's first control after a mouse click opens a dialog with a trigger", async () => {
    await openWithTrigger("mouse");
    await expect.poll(() => document.activeElement).toBe(name());
  });

  it("focuses a phone sheet itself after a tap, so the keyboard stays down, and its first field after a mouse click", async () => {
    await page.viewport(390, 844);
    const element = await openWithTrigger("touch");
    await expect.poll(() => document.activeElement).toBe(element);
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    await openWithTrigger("mouse");
    await expect.poll(() => document.activeElement).toBe(name());
  });

  it("focuses the popup after a tap opens a dialog with a trigger", async () => {
    const element = await openWithTrigger("touch");
    await expect.poll(() => document.activeElement).toBe(element);
  });

  it("focuses the body's first control when a trigger's click has no press of its own, after a touch elsewhere", async () => {
    await render(
      <Dialog title="Edit recipe" trigger={<Button>Edit</Button>}>
        {children}
      </Dialog>,
    );
    press("touch");
    trigger().dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    await settled();
    await expect.poll(() => document.activeElement).toBe(name());
  });
});


describe("DialogContent", () => {
  it("draws its focus ring whole over content that sticks to an edge, and leaves the pointer to the content", async () => {
    // Opened by keyboard, so that focus on the body is shown as keyboard focus (the ring shows only then).
    await render(
      <Dialog title="Chats" trigger={<Button>Open</Button>}>
        {/* Sticky offsets count from the body's content box, below its 8px top padding, so top: -8px sticks the header to the edge. */}
        <div style={{ position: "sticky", top: -8, zIndex: 10, height: 40, background: "var(--background)" }}>Chats</div>
        <div style={{ height: 2000 }} />
      </Dialog>,
    );
    trigger().focus();
    await userEvent.keyboard("{Enter}");
    await settled();
    const element = popup()!;
    const body = element.querySelector<HTMLElement>("[data-ouro-dialog-content]")!;
    const overlay = element.querySelector<HTMLElement>("[data-dialog-focus-ring]")!;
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
    // One pixel in from the middle of each edge, inside the 2px ring.
    const edges = { top: [width / 2, 1], bottom: [width / 2, height - 1], start: [1, height / 2], end: [width - 1, height / 2] };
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

  it("matches the popup's bottom squircle corners when no footer follows it, and keeps square edges beside a header or footer", async () => {
    const native = CSS.supports("corner-shape", "squircle");
    await render(
      <Dialog title="Notes" trigger={<Button>Open</Button>}>
        <div style={{ height: 1200 }}>Body</div>
      </Dialog>,
    );
    await userEvent.click(trigger());
    await settled();
    const element = popup()!;
    const scroller = element.querySelector<HTMLElement>('[data-slot="dialog-scroller"]')!;
    const ring = element.querySelector<HTMLElement>('[data-slot="dialog-focus-ring"]')!;
    const expectMatchesPopup = () => {
      const popupStyle = getComputedStyle(element);
      const scrollerStyle = getComputedStyle(scroller);
      const ringStyle = getComputedStyle(ring);
      expect(popupStyle.boxShadow).not.toBe("none");
      expect(scrollerStyle.borderBottomLeftRadius).toBe(popupStyle.borderBottomLeftRadius);
      expect(scrollerStyle.borderBottomRightRadius).toBe(popupStyle.borderBottomRightRadius);
      expect(ringStyle.borderBottomLeftRadius).toBe(popupStyle.borderBottomLeftRadius);
      expect(ringStyle.borderBottomRightRadius).toBe(popupStyle.borderBottomRightRadius);
      expect(scrollerStyle.borderTopLeftRadius).toBe("0px");
      expect(scrollerStyle.borderTopRightRadius).toBe("0px");
      if (native) {
        expect(scrollerStyle.getPropertyValue("corner-shape")).toBe(popupStyle.getPropertyValue("corner-shape"));
        expect(ringStyle.getPropertyValue("corner-shape")).toBe(popupStyle.getPropertyValue("corner-shape"));
      } else {
        expect(scrollerStyle.clipPath).toMatch(/^shape\(/);
      }
      return popupStyle;
    };
    // First check style parity under whatever radius the app's own theme sets.
    expectMatchesPopup();

    // Small or square themes (such as --radius: 0.375rem -> 8.4px, whose squircle diagonal cutout is 1.34px)
    // leave no whole pixel outside the corner at 1px inset; pin a measurable radius for the geometry probes.
    const root = document.documentElement;
    const prevRadius = root.style.getPropertyValue("--radius");
    const prevScale = root.style.getPropertyValue("--ouro-radius-scale");
    root.style.setProperty("--radius", "0.9375rem");
    root.style.setProperty("--ouro-radius-scale", "1");
    try {
      const popupStyle = expectMatchesPopup();
      expect(parseFloat(popupStyle.borderBottomLeftRadius)).toBeGreaterThan(0);
      const box = scroller.getBoundingClientRect();
      expect(scroller.contains(document.elementFromPoint(box.left + 1, box.bottom - 1))).toBe(false);
      expect(scroller.contains(document.elementFromPoint(box.right - 1, box.bottom - 1))).toBe(false);
      // An opaque scroller surface must not spill outside the popup's bottom squircle corners.
      scroller.style.backgroundColor = "rgb(255, 0, 0)";
      const image = new Image();
      image.src = `data:image/png;base64,${await page.screenshot({ save: false, element, animations: "disabled" })}`;
      await image.decode();
      const shot = document.createElement("canvas");
      shot.width = image.naturalWidth;
      shot.height = image.naturalHeight;
      const context = shot.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const scale = image.naturalWidth / element.getBoundingClientRect().width;
      const inset = Math.max(1, Math.floor(1 * scale));
      const cornerPixel = [...context.getImageData(inset, shot.height - 1 - inset, 1, 1).data.slice(0, 3)];
      expect(cornerPixel[0]! - cornerPixel[1]!).toBeLessThan(40);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => popup()).toBeNull();

      // With a footer below the body, the normal-flow seam stays square and descendants keep --radius-ouro-xl.
      await render(
        <Dialog title="Notes" trigger={<Button>Open with footer</Button>} footer={<Button>Done</Button>}>
          <div data-inner-card="" className="rounded-ouro-xl">Body</div>
        </Dialog>,
      );
      await userEvent.click(page.getByRole("button", { name: "Open with footer" }));
      await settled();
      const withFooter = [...document.querySelectorAll<HTMLElement>('[data-ouro="dialog"]')].at(-1)!;
      const footerScroller = getComputedStyle(withFooter.querySelector<HTMLElement>('[data-slot="dialog-scroller"]')!);
      const footerRing = getComputedStyle(withFooter.querySelector<HTMLElement>('[data-slot="dialog-focus-ring"]')!);
      expect(footerScroller.borderBottomLeftRadius).toBe("0px");
      expect(footerScroller.borderBottomRightRadius).toBe("0px");
      expect(footerRing.borderBottomLeftRadius).toBe("0px");
      expect(footerRing.borderBottomRightRadius).toBe("0px");
      expect(parseFloat(getComputedStyle(withFooter.querySelector("[data-inner-card]")!).borderBottomLeftRadius)).toBeGreaterThan(0);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => popup()).toBeNull();
    } finally {
      if (prevRadius) root.style.setProperty("--radius", prevRadius);
      else root.style.removeProperty("--radius");
      if (prevScale) root.style.setProperty("--ouro-radius-scale", prevScale);
      else root.style.removeProperty("--ouro-radius-scale");
    }

    // In parts without a trailing DialogClose, DialogContent as :last-child still matches the popup's bottom corners.
    await render(
      <DialogRoot defaultOpen>
        <DialogPortal>
          <DialogViewport>
            <DialogPopup>
              <DialogTitle>Parts</DialogTitle>
              <DialogContent>Body</DialogContent>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal>
      </DialogRoot>,
    );
    await settled();
    const partsPopup = [...document.querySelectorAll<HTMLElement>('[data-ouro="dialog"]')].at(-1)!;
    const partsScroller = getComputedStyle(partsPopup.querySelector<HTMLElement>('[data-slot="dialog-scroller"]')!);
    expect(partsScroller.borderBottomLeftRadius).toBe(getComputedStyle(partsPopup).borderBottomLeftRadius);
    expect(partsScroller.borderBottomRightRadius).toBe(getComputedStyle(partsPopup).borderBottomRightRadius);
  });
});

let guarded: HTMLDivElement;
const fresh = () => {
  guarded = document.createElement("div");
  document.body.append(guarded);
  return guarded;
};

describe("guardDialogFocusListeners", () => {
  afterEach(() => guarded.remove());

  it("never attaches a bubbling focusin listener, and removing it is harmless", () => {
    const listener = vi.fn();
    guardDialogFocusListeners(fresh());
    guarded.addEventListener("focusin", listener);
    guarded.dispatchEvent(new FocusEvent("focusin"));
    guarded.removeEventListener("focusin", listener);
    expect(listener).not.toHaveBeenCalled();
  });

  it("skips a bubbling focusin listener given an options object, and removes a focusout listener it never saw", () => {
    const listener = vi.fn();
    const unseen = vi.fn();
    guardDialogFocusListeners(fresh());
    guarded.addEventListener("focusin", listener, { capture: false });
    guarded.dispatchEvent(new FocusEvent("focusin"));
    guarded.removeEventListener("focusout", unseen);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps capture listeners and other event types", () => {
    const capture = vi.fn();
    const click = vi.fn();
    guardDialogFocusListeners(fresh());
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
    guardDialogFocusListeners(fresh());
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
    guardDialogFocusListeners(fresh());
    guarded.addEventListener("focusout", spy);
    guarded.addEventListener("focusout", spy);
    guarded.addEventListener("focusout", null as unknown as EventListener);
    guarded.removeEventListener("focusout", null as unknown as EventListener);
    guarded.dispatchEvent(new FocusEvent("focusout"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.contexts[0]).toBe(guarded);
  });

  it("puts the popup's own methods back, whether or not it had its own", () => {
    const bare = fresh();
    const undo = guardDialogFocusListeners(bare);
    expect(Object.getOwnPropertyDescriptor(bare, "addEventListener")).toBeDefined();
    undo();
    expect(Object.getOwnPropertyDescriptor(bare, "addEventListener")).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(bare, "removeEventListener")).toBeUndefined();

    const own = fresh();
    const add = vi.fn();
    const remove = vi.fn();
    Object.defineProperty(own, "addEventListener", { value: add, configurable: true, writable: true });
    Object.defineProperty(own, "removeEventListener", { value: remove, configurable: true, writable: true });
    guardDialogFocusListeners(own)();
    expect(own.addEventListener).toBe(add);
    expect(own.removeEventListener).toBe(remove);
  });
});
