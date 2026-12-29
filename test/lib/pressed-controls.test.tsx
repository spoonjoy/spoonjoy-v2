import { useState } from "react";
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Form, createMemoryRouter, redirect, RouterProvider, useFetcher, useNavigation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavToaster } from "~/components/navigation/mobile-nav";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { useFormElsewhere } from "~/hooks/use-send-elsewhere";
import { keepPageWhenLost } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { KEEP_CLEAR, pressedControls } from "~/lib/pressed-controls";

// A wait ends when what it waits for happens, however slow the machine; only a test that would never pass runs into this.
const NEVER_MS = 60_000;
configure({ asyncUtilTimeout: NEVER_MS });
vi.setConfig({ testTimeout: NEVER_MS });

const WINDOW_HEIGHT = 900;
// At rest the message covers 776 to 876, from 896 to 1256 across.
const MESSAGE_HEIGHT = 100;
// Where each control is, by its text: the test DOM lays nothing out.
let tops: Record<string, number>;
let lefts: Record<string, number>;
let heights: Record<string, number>;
let messageHeight: number;
let resized: () => void;
// How far the sheet is drawn below where it is laid out, as while it slides.
let slid: number;
// What is watched for coming under the message, by each watch so far, and the message for the last of them to say so.
let watches: (string | null)[][];
let arrive: () => void;
let leave: () => void;
let stopped: () => void;
const scrollBy = vi.fn(({ top }: ScrollToOptions) => {
  for (const name of Object.keys(tops)) tops[name] -= top!;
});

const scrollInside = vi.fn(function (this: Element, { top }: ScrollToOptions) {
  this.scrollTop += top!;
  tops["Add note"] -= top!;
});

beforeEach(() => {
  tops = {};
  lefts = {};
  heights = {};
  messageHeight = MESSAGE_HEIGHT;
  slid = 0;
  watches = [];
  scrollBy.mockClear();
  scrollInside.mockClear();
  vi.spyOn(Element.prototype, "scrollBy").mockImplementation(scrollInside as never);
  stopped = vi.fn();
  vi.stubGlobal("scrollBy", scrollBy);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly deliver: () => void) {}
    observe(element: Element) { if (element.matches('[data-ouro="toast"]')) resized = this.deliver; }
    unobserve() {}
    disconnect() { stopped(); }
  });
  vi.stubGlobal("IntersectionObserver", class {
    private readonly watched: (string | null)[] = [];
    constructor(deliver: (entries: { isIntersecting: boolean }[]) => void, private readonly options: IntersectionObserverInit) {
      arrive = () => deliver([{ isIntersecting: false }, { isIntersecting: true }]);
      leave = () => deliver([{ isIntersecting: false }]);
    }
    observe(element: Element) {
      // Each control is watched for passing the end too, by a watch that starts with this one.
      if (this.options.rootMargin!.startsWith("-100%")) return;
      if (!this.watched.length) watches.push(this.watched);
      this.watched.push(element.textContent);
    }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-ouro="toast"]') ? messageHeight : heights[this.textContent ?? ""] ?? 0;
  });
  // Only a sheet or dialog's body, or a confirm box, has a place in the layout, the same as where it shows.
  const laidOut = (name: "offsetTop" | "offsetLeft" | "offsetWidth", place: (text: string) => number | undefined) =>
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
      return (this.matches("[data-ouro-sheet-content], [data-ouro-dialog-content], [data-ouro-confirm]") && place(this.textContent ?? "")) || 0;
    });
  laidOut("offsetTop", (text) => tops[text]);
  laidOut("offsetLeft", (text) => lefts[text] ?? 1000);
  laidOut("offsetWidth", () => 160);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(WINDOW_HEIGHT);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const name = this.textContent ?? "";
    const top = tops[name];
    // Whatever has no place of its own is the toaster's viewport: 24 from the window's bottom, or as far as it is raised.
    const fromBottom = parseFloat((this as HTMLElement).style.bottom) || 24;
    return top === undefined ? new DOMRect(896, WINDOW_HEIGHT - fromBottom, 360, 0) : new DOMRect(lefts[name] ?? 1000, top + (this.closest("[data-ouro-sheet-content]") ? slid : 0), 160, heights[name] ?? 44);
  });
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const button = (name: string) => screen.getByRole("button", { name });
const keptClear = () => [...document.querySelectorAll(KEEP_CLEAR)].map((control) => control.textContent);
const scrolls = () => scrollBy.mock.calls.map(([{ top }]) => top);
const lift = () => screen.getByRole("region", { name: "Notifications" }).style.bottom;
const hasRoom = (body: Element) => body.hasAttribute("data-message-room");
const roomInside = () => document.documentElement.style.getPropertyValue("--sj-message-room");
const bodyOf = (control: Element) => control.closest<HTMLElement>("[data-ouro-sheet-content], [data-ouro-dialog-content]")!;
/** The phone's keyboard closes: Base UI drops the inset it wrote on the sheet's viewport. */
const closeKeyboard = (body: Element) =>
  act(async () => { body.closest<HTMLElement>('[data-slot="sheet-viewport"]')!.style.setProperty("--drawer-keyboard-inset", "0px"); });
const message = () => screen.findByRole("alertdialog", { name: NETWORK_FAILURE_MESSAGE });

function Item({ name }: { name: string }) {
  const { Form: ItemForm } = useFetcher();
  return <ItemForm method="post"><button type="submit">{name}</button></ItemForm>;
}

function LogOut() {
  const { onSubmit } = useFormElsewhere(useFetcher(), "routes/logout");
  return <form method="post" action="/logout" onSubmit={onSubmit}><button type="submit">Log out</button></form>;
}

function Page() {
  const [adding, setAdding] = useState<"sheet" | "dialog" | null>(null);
  const layer = {
    title: "Add a meal",
    // The style stands in for HX's stylesheet, which keeps the sheet itself fixed.
    footer: <Form method="post" style={{ position: "fixed" }}><button type="submit">Add from footer</button></Form>,
    children: <Form method="post"><p>Scale</p><button type="submit">Add note</button></Form>,
  };
  const [confirming, setConfirming] = useState(false);
  const [askingInline, setAskingInline] = useState(false);
  const saving = useNavigation().state !== "idle";
  return (
    <>
      <Form method="post">
        <button type="submit">Save name</button>
        <button type="submit">Save photo</button>
        <input type="file" aria-label="Photo file" />
        <input type="checkbox" aria-label="Hidden twin" aria-hidden="true" />
        <p>Some words</p>
      </Form>
      <Item name="Tick rice" />
      <Item name="Tick beans" />
      <LogOut />
      <button type="button" onClick={() => setConfirming(true)}>Delete list</button>
      <button type="button" onClick={() => setAdding("sheet")}>Open sheet</button>
      <button type="button" onClick={() => setAdding("dialog")}>Open dialog</button>
      {/* As in the app, whose phone menu is on every page, hidden. */}
      <Sheet keepMounted open={false} onOpenChange={() => {}} title="Menu"><p>Menu links</p></Sheet>
      <Sheet open={adding === "sheet"} onOpenChange={() => setAdding(null)} {...layer} />
      <Dialog open={adding === "dialog"} onOpenChange={() => setAdding(null)} {...layer} />
      <ul aria-label="People">
        <li>
          ben
          {saving ? <span>Saving</span> : <Form method="post"><button type="submit">Make view-only</button></Form>}
        </li>
      </ul>
      <section aria-label="Sessions">
        {askingInline ? (
          <Form method="post" onSubmit={() => setAskingInline(false)}><button type="submit">Confirm</button></Form>
        ) : (
          <div><button type="button" onClick={() => setAskingInline(true)}>Sign out everywhere</button></div>
        )}
      </section>
      <Form method="post" role="dialog" aria-label="Log cook" style={{ position: "fixed" }}><button type="submit">Log it</button></Form>
      {confirming ? (
        <Form method="post" role="alertdialog" aria-label="Delete it?" onSubmit={() => setConfirming(false)}>
          <button type="submit">Yes, delete</button>
        </Form>
      ) : null}
    </>
  );
}

async function openPage(serverAction: () => Promise<unknown>) {
  const router = createMemoryRouter([
    { path: "/", element: <><Page /><MobileNavToaster isAuthenticated /></>, action: (args) => keepPageWhenLost({ ...args, serverAction: serverAction as never }) },
  ]);
  const view = render(<RouterProvider router={router} />);
  await screen.findByRole("button", { name: "Save name" });
  return view;
}

describe("the lost-request message and the control that was pressed", () => {
  it("stays in its place while the page scrolls the covered button just above it, once for each lost press", async () => {
    tops = { "Save name": 600, "Save photo": 830 };
    await openPage(lost);
    fireEvent.click(button("Save photo"));
    await message();
    expect(scrollBy.mock.calls).toEqual([[{ top: 106, behavior: "instant" }]]);
    expect(tops["Save photo"] + 44).toBe(768);
    expect(lift()).toBe("");
    expect(keptClear()).toEqual([]);

    // Something else on the page changes, after the person has scrolled away.
    tops["Save photo"] = 800;
    act(() => { toast("Saved", { duration: Infinity }); });
    await screen.findAllByText("Saved");
    expect(scrolls()).toEqual([106]);

    fireEvent.click(button("Save photo"));
    // 12 more this time, for the edge of "Saved" behind the message.
    await waitFor(() => expect(scrolls()).toEqual([106, 88]));
  });

  it.each([
    ["above the message", { tops: 732 }],
    ["below the message", { tops: 876 }],
    ["left of the message", { tops: 800, lefts: 736 }],
    ["right of the message", { tops: 800, lefts: 1256 }],
  ])("does not scroll for a button that is %s", async (_, at: { tops: number; lefts?: number }) => {
    tops = { "Save name": at.tops };
    if (at.lefts !== undefined) lefts = { "Save name": at.lefts };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    expect(scrolls()).toEqual([]);
  });

  it("gives the page the message's height as room, and follows it when the message grows", async () => {
    const room = () => document.documentElement.style.getPropertyValue("--sj-message-height");
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    expect(room()).toBe("100px");
    messageHeight = 160;
    resized();
    expect(room()).toBe("160px");
  });

  it("scrolls a create form's button clear of the message about what its first send saved", async () => {
    tops = { "Save name": 830 };
    await openPage(vi.fn().mockResolvedValue({ savedEarlier: { message: "“Soups” was saved.", href: "/cookbooks/soups" } }));
    fireEvent.click(button("Save name"));
    await screen.findAllByText("“Soups” was saved.");
    expect(scrolls()).toEqual([106]);
  });

  it("stays with the button that posts to another page when something else is pressed while that page's code loads", async () => {
    tops = { "Log out": 830, "Delete list": 860 };
    let drop = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise((_, reject) => { drop = () => reject(new TypeError("Load failed")); })));
    vi.stubGlobal("__reactRouterManifest", { routes: { "routes/logout": { module: "/assets/logout.js" } } });
    vi.stubGlobal("__reactRouterRouteModules", {});
    await openPage(lost);
    fireEvent.click(button("Log out"));
    fireEvent.click(button("Delete list"));
    drop();
    await message();
    expect(scrolls()).toEqual([106]);
  });

  it("stays with the button that sent the form when something else is pressed during the wait", async () => {
    tops = { "Save name": 830, "Delete list": 860 };
    let drop = () => {};
    const serverAction = vi.fn(() => new Promise((_, reject) => { drop = () => reject(new TypeError("Failed to fetch")); }));
    await openPage(serverAction);
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(serverAction).toHaveBeenCalled());
    fireEvent.click(button("Delete list"));
    drop();
    await message();
    expect(scrolls()).toEqual([106]);
  });

  it("scrolls to the button that opened a dialog when the dialog's button is gone", async () => {
    tops = { "Delete list": 830 };
    await openPage(lost);
    fireEvent.click(button("Delete list"));
    fireEvent.click(button("Yes, delete"));
    await message();
    expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull();
    expect(scrolls()).toEqual([106]);
  });

  it("rises above a button in an open dialog, which the page can't scroll, until a press is answered", async () => {
    tops = { "Log it": 830 };
    await openPage(vi.fn().mockImplementationOnce(lost).mockResolvedValue({ ok: true }));
    fireEvent.click(button("Log it"));
    await message();
    await waitFor(() => expect(lift()).toBe("78px"));
    expect(keptClear()).toEqual(["Log it"]);
    expect(scrolls()).toEqual([]);

    fireEvent.click(button("Log it"));
    await waitFor(() => expect(keptClear()).toEqual([]));
  });

  it.each(["sheet", "dialog"])("stays in its place while an open %s gets room and scrolls its covered button clear, and the page behind keeps still", async (kind) => {
    tops = { [`Open ${kind}`]: 800, "ScaleAdd note": 300, "Add note": 830 };
    heights = { "ScaleAdd note": 600 };
    await openPage(lost);
    fireEvent.click(button(`Open ${kind}`));
    fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    await message();
    const body = scrollInside.mock.contexts[0] as HTMLElement;
    expect(body.textContent).toBe("ScaleAdd note");
    expect(scrollInside.mock.calls).toEqual([[{ top: 106, behavior: "instant" }]]);
    // From the window's bottom to 8 above the message.
    expect([hasRoom(body), roomInside()]).toEqual([true, "132px"]);
    messageHeight = 160;
    resized();
    expect([hasRoom(body), roomInside()]).toEqual([true, "192px"]);
    expect(lift()).toBe("");
    expect(keptClear()).toEqual([]);
    expect(scrolls()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(hasRoom(body)).toBe(false));
  });

  describe("in a sheet the phone's keyboard holds up", () => {
    async function loseNoteAboveKeyboard(scrolledTo = 0) {
      tops = { "ScaleAdd note": 100, "Add note": 430 };
      heights = { "ScaleAdd note": 400 };
      const view = await openPage(vi.fn().mockImplementationOnce(lost).mockResolvedValue({ ok: true }));
      fireEvent.click(button("Open sheet"));
      const add = await screen.findByRole("button", { name: "Add note" });
      const body = bodyOf(add);
      vi.spyOn(body, "clientHeight", "get").mockReturnValue(400);
      vi.spyOn(body, "scrollHeight", "get").mockReturnValue(1000);
      body.scrollTop = scrolledTo;
      fireEvent.click(add);
      await message();
      expect(hasRoom(body)).toBe(false);
      expect(scrollInside).not.toHaveBeenCalled();
      tops = { "Open sheet": 800, "ScaleAdd note": 500, "Add note": 830 };
      return { body, view };
    }

    it("gives room and scrolls the button clear once the keyboard closes and the sheet drops under the message", async () => {
      const { body } = await loseNoteAboveKeyboard();
      await closeKeyboard(body);
      expect(hasRoom(body)).toBe(true);
      expect(scrollInside.mock.calls).toEqual([[{ top: 106, behavior: "instant" }]]);
      expect(scrolls()).toEqual([]);
      expect(lift()).toBe("");

      fireEvent.click(screen.getByRole("button", { name: "Add note" }));
      await waitFor(() => expect(hasRoom(body)).toBe(false));
    });

    it("scrolls the button back when it moves past the end of a sheet that ends above the message", async () => {
      await loseNoteAboveKeyboard();
      tops = { "ScaleAdd note": 100, "Add note": 700 };
      act(arrive);
      expect(scrollInside.mock.calls).toEqual([[{ top: 244, behavior: "instant" }]]);
    });

    it("gives room but leaves the scrolling to a person who has scrolled since, however often the layout moves", async () => {
      const { body } = await loseNoteAboveKeyboard();
      body.scrollTop = 40;
      tops["Add note"] = 790;
      await closeKeyboard(body);
      expect(hasRoom(body)).toBe(true);
      body.scrollTop = 0;
      tops["Add note"] = 830;
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(scrollInside).not.toHaveBeenCalled();
    });

    it("still scrolls when the sheet moved up by itself, to an end the closing keyboard brought nearer", async () => {
      const { body } = await loseNoteAboveKeyboard(40);
      vi.spyOn(body, "scrollHeight", "get").mockReturnValue(420);
      body.scrollTop = 20;
      tops["Add note"] = 850;
      await closeKeyboard(body);
      expect(scrollInside.mock.calls).toEqual([[{ top: 126, behavior: "instant" }]]);
    });

    it("stops measuring, and takes the room back, when the toaster goes", async () => {
      const { body, view } = await loseNoteAboveKeyboard();
      const removed = vi.spyOn(window, "removeEventListener");
      const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect");
      await closeKeyboard(body);
      expect(hasRoom(body)).toBe(true);
      disconnected.mockClear();
      view.unmount();
      expect(document.querySelector("[data-message-room]")).toBeNull();
      expect(removed).toHaveBeenCalledWith("resize", expect.any(Function));
      expect(disconnected).toHaveBeenCalled();
    });
  });

  it.each(["sheet", "dialog"])("gives room to a %s opened while the message is up, with nothing scrolled, and brings the page's button clear once it closes", async (kind) => {
    tops = { "Save name": 300, "ScaleAdd note": 300, "Add note": 830 };
    heights = { "ScaleAdd note": 600 };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    fireEvent.click(button(`Open ${kind}`));
    const body = bodyOf(await screen.findByRole("button", { name: "Add note" }));
    await waitFor(() => expect(hasRoom(body)).toBe(true));
    expect(roomInside()).toBe("132px");

    // The window changes while it is open, and puts the page's own button under the message.
    tops["Save name"] = 830;
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(scrolls()).toEqual([]);
    expect(scrollInside).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(body.isConnected).toBe(false));
    await waitFor(() => expect(scrolls()).toEqual([106]));
  });

  it("measures nothing while keyboard focus has sent the message to the window's top, and catches up once it is back", async () => {
    tops = { "Save name": 300, "ScaleAdd note": 300, "Add note": 830 };
    heights = { "ScaleAdd note": 600 };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    const toaster = screen.getByRole("region", { name: "Notifications" });
    const before = roomInside();
    await act(async () => { toaster.setAttribute("data-ouro-toaster-moved", "top"); });
    fireEvent.click(button("Open sheet"));
    const body = bodyOf(await screen.findByRole("button", { name: "Add note" }));
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(hasRoom(body)).toBe(false);
    expect(roomInside()).toBe(before);
    toaster.removeAttribute("data-ouro-toaster-moved");
    await waitFor(() => expect(hasRoom(body)).toBe(true));
    expect(roomInside()).toBe("132px");
  });

  describe("with a confirm box opened again after its answer was lost", () => {
    const box = () => screen.findByRole("alertdialog", { name: "Delete step" });

    function StepPage({ barred }: { barred: boolean }) {
      const [asking, setAsking] = useState(false);
      const { submit } = useFetcher();
      return (
        <>
          <div style={barred ? { position: "fixed" } : undefined}><button type="button" onClick={() => setAsking(true)}>Delete</button></div>
          <ConfirmDialog open={asking} onOpenChange={setAsking} title="Delete step" confirmLabel="Confirm" onConfirm={() => { void submit({}, { method: "post" }); }} />
        </>
      );
    }

    async function loseThenAskAgain(barred: boolean) {
      const router = createMemoryRouter([
        { path: "/", element: <><StepPage barred={barred} /><MobileNavToaster isAuthenticated /></>, action: (args) => keepPageWhenLost({ ...args, serverAction: lost as never }) },
      ]);
      render(<RouterProvider router={router} />);
      fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
      fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
      await message();
      await waitFor(() => expect(document.querySelector("[data-ouro-confirm]")).toBeNull());
      if (barred) await waitFor(() => expect(lift()).toBe("78px"));
      fireEvent.click(button("Delete"));
      return (await box()).parentElement!;
    }

    it("centres the box above the message, which stays up", async () => {
      tops = { Delete: 300, "Delete stepCancelConfirm": 700 };
      heights = { "Delete stepCancelConfirm": 160 };
      const around = await loseThenAskAgain(false);
      await waitFor(() => expect(hasRoom(around)).toBe(true));
      expect(roomInside()).toBe("132px");
      expect(await message()).toBeInTheDocument();
    });

    it("brings the button with focus back into sight in a box the message has just made shorter, once", async () => {
      tops = { Delete: 300, "Delete stepCancelConfirm": 370 };
      heights = { "Delete stepCancelConfirm": 160 };
      const around = await loseThenAskAgain(false);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      await waitFor(() => expect(cancel).toHaveFocus());
      const intoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
      // The window gets shorter, and the message is over the box.
      tops["Delete stepCancelConfirm"] = 700;
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(hasRoom(around)).toBe(true);
      expect(intoView.mock.contexts).toEqual([cancel]);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(intoView).toHaveBeenCalledTimes(1);
    });

    it("gives the box its room while keyboard focus has the message at the window's top, which it stays at", async () => {
      tops = { Delete: 300, "Delete stepCancelConfirm": 370 };
      heights = { "Delete stepCancelConfirm": 160 };
      const around = await loseThenAskAgain(false);
      const toaster = screen.getByRole("region", { name: "Notifications" });
      toaster.setAttribute("data-ouro-toaster-moved", "top");
      tops["Delete stepCancelConfirm"] = 700;
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(hasRoom(around)).toBe(true);
      expect(toaster).toHaveAttribute("data-ouro-toaster-moved", "top");
    });

    it("gives room to a box with focus nowhere in it", async () => {
      tops = { Delete: 300, "Delete stepCancelConfirm": 370 };
      heights = { "Delete stepCancelConfirm": 160 };
      const around = await loseThenAskAgain(false);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      await waitFor(() => expect(cancel).toHaveFocus());
      cancel.blur();
      tops["Delete stepCancelConfirm"] = 700;
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(hasRoom(around)).toBe(true);
    });

    it("leaves a box the message is not over where it is", async () => {
      tops = { Delete: 300, "Delete stepCancelConfirm": 370 };
      heights = { "Delete stepCancelConfirm": 160 };
      const around = await loseThenAskAgain(false);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(hasRoom(around)).toBe(false);
    });

    it("comes down from above the fixed button that opened the box, and rises again once the box closes", async () => {
      tops = { Delete: 830, "Delete stepCancelConfirm": 370 };
      heights = { "Delete stepCancelConfirm": 160 };
      await loseThenAskAgain(true);
      await waitFor(() => expect(lift()).toBe(""));
      expect(keptClear()).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(lift()).toBe("78px"));
    });
  });

  it("leaves a sheet beside the message as it is", async () => {
    tops = { "ScaleAdd note": 300, "Add note": 830 };
    heights = { "ScaleAdd note": 600 };
    lefts = { "ScaleAdd note": 500, "Add note": 500 };
    await openPage(lost);
    fireEvent.click(button("Open sheet"));
    const add = await screen.findByRole("button", { name: "Add note" });
    fireEvent.click(add);
    await message();
    expect(scrollInside).not.toHaveBeenCalled();
    expect(hasRoom(bodyOf(add))).toBe(false);
  });

  it("rises above a button in a sheet's footer, then brings what opened the sheet into reach once it closes", async () => {
    tops = { "Open sheet": 830, "Add from footer": 830 };
    await openPage(lost);
    fireEvent.click(button("Open sheet"));
    fireEvent.click(await screen.findByRole("button", { name: "Add from footer" }));
    await message();
    await waitFor(() => expect(lift()).toBe("78px"));
    expect(scrolls()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(scrolls()).toEqual([106]));
    expect(keptClear()).toEqual([]);
  });

  it("allows for the edges of older toasts that stick out above it", async () => {
    tops = { "Save name": 830 };
    await openPage(lost);
    act(() => { toast("Saved", { duration: Infinity }); });
    await screen.findAllByText("Saved");
    fireEvent.click(button("Save name"));
    await message();
    expect(scrolls()).toEqual([118]);
    const room = () => document.documentElement.style.getPropertyValue("--sj-message-height");
    expect(room()).toBe("112px");
    act(() => { toast("Shared", { duration: Infinity }); });
    await waitFor(() => expect(room()).toBe("124px"));
    expect(scrolls()).toEqual([118]);
  });

  it("comes back down for later messages once the person closes it", async () => {
    tops = { "Log it": 830 };
    await openPage(lost);
    fireEvent.click(button("Log it"));
    await message();
    await waitFor(() => expect(lift()).toBe("78px"));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(keptClear()).toEqual([]));
  });

  it("does not count words, a control's hidden twin, a file input or a toast's own button as the press", async () => {
    tops = { "Save name": 830 };
    await openPage(lost);
    act(() => { toast("Saved", { duration: Infinity }); });
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(scrolls()).toEqual([118]));
    const [[pressed]] = pressedControls();
    fireEvent.click(screen.getByText("Some words"));
    fireEvent.click(screen.getByLabelText("Hidden twin"));
    fireEvent.click(screen.getByLabelText("Photo file"));
    fireEvent.click(dismiss);
    expect(pressedControls()).toHaveLength(1);
    expect(pressedControls()[0][0]).toBe(pressed);
    expect(pressed).toBe(button("Save name"));
  });

  it("lets go of the first button when a different one is lost next", async () => {
    tops = { "Save photo": 830, "Save name": 300 };
    await openPage(lost);
    fireEvent.click(button("Save photo"));
    await message();
    expect(scrolls()).toEqual([106]);
    tops["Save photo"] = 830;
    tops["Save name"] = 780;
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(scrolls()).toEqual([106, 56]));
  });

  it("scrolls clear of both buttons when two saves are lost together, the second brought under it by the first", async () => {
    tops = { "Tick rice": 760, "Tick beans": 880 };
    const drops: (() => void)[] = [];
    await openPage(() => new Promise((_, reject) => { drops.push(() => reject(new TypeError("Failed to fetch"))); }));
    fireEvent.click(button("Tick beans"));
    fireEvent.click(button("Tick rice"));
    await waitFor(() => expect(drops).toHaveLength(2));
    // Beans is below the message, and in reach.
    drops[0]();
    await message();
    expect(scrolls()).toEqual([]);
    drops[1]();
    await waitFor(() => expect(scrolls()).toEqual([156]));
    expect(tops).toEqual({ "Tick rice": 604, "Tick beans": 724 });
  });

  it.each([
    ["another button's save works", () => Promise.resolve({ ok: true })],
    ["another button's save answers with a redirect", () => Promise.reject(redirect("/"))],
  ])("lets go of a dialog's button once %s", async (_, answer) => {
    tops = { "Log it": 830 };
    const serverAction = vi.fn().mockImplementationOnce(lost).mockImplementation(answer);
    await openPage(serverAction);
    fireEvent.click(button("Log it"));
    await message();
    await waitFor(() => expect(lift()).toBe("78px"));
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(serverAction).toHaveBeenCalledTimes(2));
    expect(keptClear()).toEqual([]);
    act(() => { toast("Saved", { duration: Infinity }); });
    await screen.findAllByText("Saved");
    await waitFor(() => expect(lift()).toBe(""));
  });

  it("scrolls again when the page moves the button under the message, until the person scrolls", async () => {
    tops = { "Save name": 600 };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    expect(scrolls()).toEqual([]);
    tops["Save name"] = 830;
    act(leave);
    expect(scrolls()).toEqual([]);
    act(arrive);
    expect(scrolls()).toEqual([106]);
    tops["Save name"] = 800;
    act(arrive);
    expect(scrolls()).toEqual([106, 76]);

    // A pixel at a time.
    for (const scrollY of [1, 2]) {
      vi.stubGlobal("scrollY", scrollY);
      tops["Save name"] -= 1;
      fireEvent.scroll(window);
    }
    tops["Save name"] = 800;
    act(arrive);
    expect(scrolls()).toEqual([106, 76]);
  });

  it("still scrolls after the browser has scrolled by itself, to keep what shows in place when the page above it grew", async () => {
    tops = { "Save name": 600 };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    vi.stubGlobal("scrollY", 500);
    fireEvent.scroll(window);
    tops["Save name"] = 830;
    act(arrive);
    expect(scrolls()).toEqual([106]);
  });

  describe("past the window's bottom", () => {
    async function loseAt(top: number) {
      tops = { "Save name": top };
      await openPage(lost);
      fireEvent.click(button("Save name"));
      await message();
    }

    it("brings back a button the page moves there from above the message in one go", async () => {
      await loseAt(600);
      tops["Save name"] = 1300;
      act(arrive);
      expect(scrolls()).toEqual([576]);
      expect(tops["Save name"] + 44).toBe(768);
    });

    it("brings back one that is beside the message, not in line with it", async () => {
      lefts["Save name"] = 40;
      await loseAt(600);
      tops["Save name"] = 1300;
      act(arrive);
      expect(scrolls()).toEqual([576]);
    });

    it("leaves it there when it was there to begin with, as when Enter in a field sends the form, until it comes under the message", async () => {
      await loseAt(1300);
      act(arrive);
      expect(scrolls()).toEqual([]);
      tops["Save name"] = 830;
      act(arrive);
      expect(scrolls()).toEqual([106]);
    });

    it("leaves it there once the person has pressed something else, whose result it would take off the screen", async () => {
      await loseAt(600);
      fireEvent.click(button("Delete list"));
      tops["Save name"] = 1300;
      act(arrive);
      expect(scrolls()).toEqual([]);
      tops["Save name"] = 830;
      act(arrive);
      expect(scrolls()).toEqual([106]);
    });
  });

  it("starts a new watch only for a change in what it watches or where the message rests", async () => {
    tops = { "Log it": 830 };
    await openPage(lost);
    fireEvent.click(button("Log it"));
    await message();
    await waitFor(() => expect(lift()).toBe("78px"));
    expect(watches).toEqual([["Log it"]]);
    // It stays where it is, so a watch started for this would say the same again, for good.
    act(arrive);
    act(arrive);
    expect(watches).toHaveLength(1);
    messageHeight = 160;
    act(resized);
    expect(watches).toEqual([["Log it"], ["Log it"]]);
    act(() => { toast("Saved", { duration: Infinity }); });
    await waitFor(() => expect(watches).toHaveLength(3));
  });

  it("watches the button that opened a sheet once the sheet, and the button pressed in it, have gone", async () => {
    tops = { "Open sheet": 600, "Add from footer": 600 };
    await openPage(lost);
    fireEvent.click(button("Open sheet"));
    fireEvent.click(await screen.findByRole("button", { name: "Add from footer" }));
    await message();
    expect(watches.at(-1)).toEqual(["Add from footer"]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(watches.at(-1)).toEqual(["Open sheet"]));
    tops["Open sheet"] = 830;
    act(arrive);
    expect(scrolls()).toEqual([106]);
  });

  it("goes by where a sliding sheet will rest, not where it is drawn", async () => {
    tops = { "ScaleAdd note": 100, "Add note": 430 };
    heights = { "ScaleAdd note": 700 };
    await openPage(lost);
    fireEvent.click(button("Open sheet"));
    fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    await message();
    slid = 400;
    act(arrive);
    expect(scrollInside).not.toHaveBeenCalled();
    tops["Add note"] = 830;
    act(arrive);
    expect(scrollInside.mock.calls).toEqual([[{ top: 106, behavior: "instant" }]]);
  });

  it("scrolls to a button's row when the page swaps the button while it saves", async () => {
    tops = { benSaving: 800, "benMake view-only": 800 };
    await openPage(lost);
    const before = button("Make view-only");
    fireEvent.click(before);
    await message();
    expect(await screen.findByRole("button", { name: "Make view-only" })).not.toBe(before);
    expect(scrolls()).toEqual([76]);
  });

  it("keeps the top of a tall section on screen when its question closes as the answer is sent", async () => {
    tops = { "Sign out everywhere": 200 };
    heights = { "Sign out everywhere": 1200 };
    await openPage(lost);
    fireEvent.click(button("Sign out everywhere"));
    fireEvent.click(button("Confirm"));
    await message();
    expect(scrolls()).toEqual([200]);
  });

  it("stops watching when the toaster goes", async () => {
    tops = { "Log it": 830 };
    const view = await openPage(lost);
    fireEvent.click(button("Log it"));
    await message();
    expect(pressedControls()).toHaveLength(1);
    vi.mocked(stopped).mockClear();
    view.unmount();
    expect(pressedControls()).toEqual([]);
    expect(stopped).toHaveBeenCalled();

    const later = document.body.appendChild(document.createElement("button"));
    fireEvent.click(later);
    expect(pressedControls()).toEqual([]);
    later.remove();
  });
});
