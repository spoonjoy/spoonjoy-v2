import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Form, createMemoryRouter, redirect, RouterProvider, useFetcher, useNavigation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavToaster } from "~/components/navigation/mobile-nav";
import { keepPageWhenLost } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { KEEP_CLEAR, pressedControls } from "~/lib/pressed-controls";

const WINDOW_HEIGHT = 900;
// Where each button's top edge is, by its text: the test DOM lays nothing out. All are in the toasts' column.
let tops: Record<string, number>;

beforeEach(() => {
  tops = {};
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(WINDOW_HEIGHT);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = tops[this.textContent ?? ""];
    return top === undefined ? new DOMRect(896, WINDOW_HEIGHT - 24, 360, 0) : new DOMRect(1000, top, 160, 44);
  });
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.restoreAllMocks();
});

const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const button = (name: string) => screen.getByRole("button", { name });
const keptClear = () => [...document.querySelectorAll(KEEP_CLEAR)].map((control) => control.textContent);
const lift = () => screen.getByRole("region", { name: "Notifications" }).style.bottom;
const message = () => screen.findByRole("alertdialog", { name: NETWORK_FAILURE_MESSAGE });

function Item({ name }: { name: string }) {
  const { Form: ItemForm } = useFetcher();
  return <ItemForm method="post"><button type="submit">{name}</button></ItemForm>;
}

function Page() {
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
      <button type="button" onClick={() => setConfirming(true)}>Delete list</button>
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
  it("rises above the one submit button that was pressed, and lets go of it once a press is answered", async () => {
    tops = { "Save name": 600, "Save photo": 830 };
    await openPage(vi.fn().mockImplementationOnce(lost).mockResolvedValue({ ok: true }));
    fireEvent.click(button("Save photo"));
    await message();
    expect(keptClear()).toEqual(["Save photo"]);
    expect(lift()).toBe("78px");

    fireEvent.click(button("Save photo"));
    await waitFor(() => expect(keptClear()).toEqual([]));
  });

  it("follows the button when the page scrolls", async () => {
    tops = { "Save name": 830 };
    await openPage(lost);
    fireEvent.click(button("Save name"));
    await message();
    expect(lift()).toBe("78px");
    tops["Save name"] = 700;
    fireEvent.scroll(document);
    await waitFor(() => expect(lift()).toBe("208px"));
  });

  it("stays with the button that sent the form when something else is pressed during the wait", async () => {
    let drop = () => {};
    const serverAction = vi.fn(() => new Promise((_, reject) => { drop = () => reject(new TypeError("Failed to fetch")); }));
    await openPage(serverAction);
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(serverAction).toHaveBeenCalled());
    fireEvent.click(button("Delete list"));
    drop();
    await message();
    expect(keptClear()).toEqual(["Save name"]);
  });

  it("stays clear of the button that opened a dialog when the dialog's button is gone", async () => {
    tops = { "Delete list": 830 };
    await openPage(lost);
    fireEvent.click(button("Delete list"));
    fireEvent.click(button("Yes, delete"));
    await message();
    expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull();
    expect(keptClear()).toEqual(["Delete list"]);
    expect(lift()).toBe("78px");
  });

  it("does not count words, a control's hidden twin, a file input or a toast's own button as the press", async () => {
    await openPage(lost);
    act(() => { toast("Saved", { duration: Infinity }); });
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    fireEvent.click(button("Save name"));
    await message();
    fireEvent.click(screen.getByText("Some words"));
    fireEvent.click(screen.getByLabelText("Hidden twin"));
    fireEvent.click(screen.getByLabelText("Photo file"));
    fireEvent.click(dismiss);
    fireEvent.submit(button("Save name").closest("form")!);
    await message();
    expect(keptClear()).toEqual(["Save name"]);
  });

  it("moves to the second button when two different ones are lost in turn", async () => {
    tops = { "Save photo": 500, "Save name": 420 };
    await openPage(lost);
    fireEvent.click(button("Save photo"));
    await message();
    expect(lift()).toBe("408px");
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(keptClear()).toEqual(["Save name"]));
    // Lifted over Save photo still, the message would be on top of this button. At rest, it is far below.
    await waitFor(() => expect(lift()).toBe(""));
  });

  it("stays clear of both buttons when two saves are lost together", async () => {
    tops = { "Tick rice": 700, "Tick beans": 760 };
    const drops: (() => void)[] = [];
    await openPage(() => new Promise((_, reject) => { drops.push(() => reject(new TypeError("Failed to fetch"))); }));
    fireEvent.click(button("Tick rice"));
    fireEvent.click(button("Tick beans"));
    await waitFor(() => expect(drops).toHaveLength(2));
    drops[0]();
    await message();
    drops[1]();
    await waitFor(() => expect(keptClear()).toEqual(["Tick rice", "Tick beans"]));
    await waitFor(() => expect(lift()).toBe("208px"));
  });

  it.each([
    ["another button's save works", () => Promise.resolve({ ok: true })],
    ["another button's save answers with a redirect", () => Promise.reject(redirect("/"))],
  ])("goes back to its usual place once %s", async (_, answer) => {
    tops = { "Save photo": 830 };
    const serverAction = vi.fn().mockImplementationOnce(lost).mockImplementation(answer);
    await openPage(serverAction);
    fireEvent.click(button("Save photo"));
    await message();
    expect(lift()).toBe("78px");
    fireEvent.click(button("Save name"));
    await waitFor(() => expect(serverAction).toHaveBeenCalledTimes(2));
    expect(keptClear()).toEqual([]);
    act(() => { toast("Saved", { duration: Infinity }); });
    await screen.findAllByText("Saved");
    await waitFor(() => expect(lift()).toBe(""));
  });

  it("stays clear of a button's row when the page swaps the button while it saves", async () => {
    tops = { benSaving: 700, "benMake view-only": 700 };
    await openPage(lost);
    const before = button("Make view-only");
    fireEvent.click(before);
    await message();
    const after = await screen.findByRole("button", { name: "Make view-only" });
    expect(after).not.toBe(before);
    expect(document.querySelector(KEEP_CLEAR)).toBe(after.closest("li"));
    await waitFor(() => expect(lift()).toBe("208px"));
  });

  it("stays clear of the section when its question closes as the answer is sent", async () => {
    await openPage(lost);
    fireEvent.click(button("Sign out everywhere"));
    fireEvent.click(button("Confirm"));
    await message();
    expect(document.querySelector(KEEP_CLEAR)).toBe(screen.getByRole("region", { name: "Sessions" }));
    expect(screen.getByRole("region", { name: "Sessions" })).toContainElement(button("Sign out everywhere"));
  });

  it("stops watching when the toaster goes", async () => {
    const view = await openPage(lost);
    fireEvent.click(button("Delete list"));
    expect(pressedControls()).toHaveLength(1);
    view.unmount();
    expect(pressedControls()).toEqual([]);

    const later = document.body.appendChild(document.createElement("button"));
    later.toggleAttribute("data-keep-clear", true);
    const rewrite = vi.spyOn(later, "setAttribute");
    fireEvent.click(later);
    fireEvent.scroll(document);
    expect(pressedControls()).toEqual([]);
    expect(rewrite).not.toHaveBeenCalled();
    later.remove();
  });
});
