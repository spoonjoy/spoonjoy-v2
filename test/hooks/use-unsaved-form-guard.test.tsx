import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RELOAD_NEEDED_EVENT, useUnsavedFormGuard } from "~/hooks/use-unsaved-form-guard";

const toast = vi.hoisted(() => vi.fn());
vi.mock("~/lib/ouro/toast", () => ({ toast }));

function Guarded({ children }: { children: React.ReactNode }) {
  useUnsavedFormGuard();
  return <>{children}</>;
}

function unload(): BeforeUnloadEvent {
  const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
  window.dispatchEvent(event);
  return event;
}

/** Whether the page may reload by itself, as React Router asks when a page's code fails to load. */
function mayReload(): boolean {
  return window.dispatchEvent(new Event(RELOAD_NEEDED_EVENT, { cancelable: true }));
}

afterEach(() => {
  cleanup();
  toast.mockReset();
});

describe("useUnsavedFormGuard", () => {
  it("lets the page unload when nothing was typed", () => {
    render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    expect(unload().defaultPrevented).toBe(false);
  });

  it("asks to confirm unloading while a post form holds unsubmitted input", () => {
    const { getByRole } = render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    fireEvent.input(getByRole("textbox"), { target: { value: "Shakshuka" } });
    const event = unload();
    expect(event.defaultPrevented).toBe(true);
    expect(event.returnValue).toBe("");
  });

  it("counts a select change as unsaved input", () => {
    const { getByRole } = render(
      <Guarded><form method="post"><select name="unit"><option>g</option><option>kg</option></select></form></Guarded>,
    );
    fireEvent.change(getByRole("combobox"), { target: { value: "kg" } });
    expect(unload().defaultPrevented).toBe(true);
  });

  it("clears the warning once the form is submitted or reset", () => {
    const { getAllByRole, container } = render(
      <Guarded>
        <form method="post" data-testid="a"><input name="a" /></form>
        <form method="post" data-testid="b"><input name="b" /></form>
      </Guarded>,
    );
    const [a, b] = getAllByRole("textbox");
    const [formA, formB] = container.querySelectorAll("form");
    fireEvent.input(a, { target: { value: "1" } });
    fireEvent.input(b, { target: { value: "2" } });
    fireEvent.submit(formA);
    expect(unload().defaultPrevented).toBe(true);
    fireEvent.reset(formB);
    expect(unload().defaultPrevented).toBe(false);
  });

  it("forgets a dirty form that has left the page", () => {
    const { getByRole, rerender } = render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    fireEvent.input(getByRole("textbox"), { target: { value: "draft" } });
    rerender(<Guarded><p>next page</p></Guarded>);
    expect(unload().defaultPrevented).toBe(false);
  });

  it.each([
    ["a get form", <form method="get"><input name="q" /></form>],
    ["a form that opts out", <form method="post" data-unsaved-guard="off"><input name="q" /></form>],
    ["an input outside any form", <input name="q" />],
  ])("ignores %s", (_label, markup) => {
    const { getByRole } = render(<Guarded>{markup}</Guarded>);
    fireEvent.input(getByRole("textbox"), { target: { value: "x" } });
    expect(unload().defaultPrevented).toBe(false);
  });

  it("ignores input events that come from the document itself", () => {
    render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    document.dispatchEvent(new Event("input", { bubbles: true }));
    fireEvent.input(document.querySelector("form")!);
    expect(unload().defaultPrevented).toBe(true);
  });

  it("lets the page reload by itself when nothing typed would be lost", () => {
    const { getByRole, rerender } = render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    expect(mayReload()).toBe(true);
    fireEvent.input(getByRole("textbox"), { target: { value: "draft" } });
    fireEvent.reset(document.querySelector("form")!);
    expect(mayReload()).toBe(true);
    fireEvent.input(getByRole("textbox"), { target: { value: "draft" } });
    rerender(<Guarded><p>next page</p></Guarded>);
    expect(mayReload()).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it("offers the reload instead while a form holds what was typed, even just after it was sent", () => {
    const { getByRole } = render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    fireEvent.input(getByRole("textbox"), { target: { value: "draft" } });
    expect(mayReload()).toBe(false);
    fireEvent.submit(document.querySelector("form")!);
    expect(mayReload()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Spoonjoy was updated", expect.objectContaining({ action: expect.objectContaining({ label: "Reload" }) }));

    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    toast.mock.lastCall![1].action.onClick();
    expect(reload).toHaveBeenCalledOnce();
    reload.mockRestore();
  });

  it("stops listening when unmounted", () => {
    const { getByRole, unmount } = render(<Guarded><form method="post"><input name="title" /></form></Guarded>);
    const input = getByRole("textbox");
    fireEvent.input(input, { target: { value: "draft" } });
    unmount();
    expect(unload().defaultPrevented).toBe(false);
  });
});
