import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Form, createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavToaster } from "~/components/navigation/mobile-nav";
import { keepPageWhenLost } from "~/lib/lost-request";
import { NETWORK_FAILURE_MESSAGE } from "~/lib/network-failure";
import { toast } from "~/lib/ouro/toast";
import { KEEP_CLEAR } from "~/lib/pressed-controls";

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

function Page() {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Form method="post">
        <button type="submit">Save name</button>
        <button type="submit">Save photo</button>
        <input type="file" aria-label="Photo file" />
        <input type="checkbox" aria-label="Hidden twin" aria-hidden="true" />
        <p>Some words</p>
      </Form>
      <button type="button" onClick={() => setConfirming(true)}>Delete list</button>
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

  it("forgets the press when the toaster goes", async () => {
    const view = await openPage(lost);
    fireEvent.click(button("Delete list"));
    view.unmount();
    await openPage(lost);
    fireEvent.submit(button("Save name").closest("form")!);
    await message();
    expect(keptClear()).toEqual([]);
  });
});
