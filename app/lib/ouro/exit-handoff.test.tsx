import { useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useExitHandoff } from "~/lib/ouro/exit-handoff";
import { act } from "~/lib/ouro/testing/act";

type Focus = Parameters<typeof useExitHandoff>[0];

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const host of hosts.splice(0)) host.remove();
});

/** A button outside any popup, focused, as the control that opened it. */
function opener(name = "opener"): HTMLButtonElement {
  const host = document.createElement("div");
  host.innerHTML = `<button>${name}</button>`;
  document.body.append(host);
  hosts.push(host);
  const button = host.querySelector("button")!;
  button.focus();
  return button;
}

/**
 * Mounts a popup that uses the hook, as Dialog and Sheet do, and returns it with what the hook gave the popup.
 * `rerender` gives it new focus props.
 */
async function mount(
  finalFocus: Focus,
  initialFocus?: Focus,
  children: ReactNode = <button>inside</button>,
) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  const given: { finalFocus?: Focus } = {};
  function Popup(props: { finalFocus: Focus; initialFocus?: Focus }) {
    const handoff = useExitHandoff(props.finalFocus, props.initialFocus);
    useLayoutEffect(() => {
      given.finalFocus = handoff.finalFocus;
    });
    return (
      <div ref={handoff.ref} tabIndex={-1} data-testid="popup">
        {children}
      </div>
    );
  }
  await act(() =>
    root.render(<Popup finalFocus={finalFocus} initialFocus={initialFocus} />),
  );
  const popup = host.querySelector<HTMLElement>("[data-testid='popup']")!;
  return {
    popup,
    given,
    unmount: async () => {
      roots.splice(roots.indexOf(root), 1);
      await act(() => root.unmount());
    },
    rerender: (next: Focus) =>
      act(() =>
        root.render(<Popup finalFocus={next} initialFocus={initialFocus} />),
      ),
  };
}

/** Starts the popup's exit, as Base UI does by setting data-ending-style, and lets the observer run. */
async function leave(popup: HTMLElement) {
  popup.setAttribute("data-ending-style", "");
  await Promise.resolve();
}

/** Reopens the popup mid-exit, as Base UI does by removing data-ending-style, and lets the observer run. */
async function reopen(popup: HTMLElement) {
  popup.removeAttribute("data-ending-style");
  await Promise.resolve();
}

describe("useExitHandoff", () => {
  it("hands focus back to the opener and goes inert as the exit starts, once", async () => {
    const back = opener();
    const { popup } = await mount(undefined);
    popup.querySelector("button")!.focus();
    await leave(popup);
    expect(document.activeElement).toBe(back);
    expect(popup.inert).toBe(true);
    const focus = vi.spyOn(back, "focus");
    await leave(popup);
    expect(focus).not.toHaveBeenCalled();
  });

  it("is already inert when focus moves, so the press works out the page's styles once, and focus goes straight from the popup to the opener", async () => {
    const back = opener();
    const { popup } = await mount(undefined);
    const inside = popup.querySelector("button")!;
    inside.focus();
    const moves: { inert: boolean; from: EventTarget | null }[] = [];
    back.addEventListener("focus", (event) => moves.push({ inert: popup.inert, from: event.relatedTarget }));
    await leave(popup);
    expect(moves).toEqual([{ inert: true, from: inside }]);
  });

  it("hands focus to the opener when finalFocus is true, and leaves focus that is already outside where it is", async () => {
    const back = opener();
    const { popup } = await mount(true);
    popup.querySelector("button")!.focus();
    await leave(popup);
    expect(document.activeElement).toBe(back);
    const other = await mount(true);
    const elsewhere = opener("elsewhere");
    await leave(other.popup);
    expect(document.activeElement).toBe(elsewhere);
    expect(other.popup.inert).toBe(true);
  });

  it("hands focus to the element a finalFocus ref holds, read from the props the popup last rendered with", async () => {
    opener();
    const first = opener("first");
    const second = opener("second");
    const { popup, given, rerender } = await mount({ current: first });
    await rerender({ current: second });
    popup.querySelector("button")!.focus();
    await leave(popup);
    expect(document.activeElement).toBe(second);
    // A ref reaches the popup as it is: only a function needs its answer kept.
    expect(given.finalFocus).toEqual({ current: second });
  });

  it("hands nothing back, and stays reachable, when finalFocus says false, holds no element or holds one that is gone", async () => {
    const gone = document.createElement("button");
    for (const finalFocus of [false, { current: null }, { current: gone }]) {
      opener();
      const { popup } = await mount(
        finalFocus,
        undefined,
        <>
          <button>first</button>
          <button>inside</button>
        </>,
      );
      const inside = popup.querySelectorAll("button")[1]!;
      inside.focus();
      await leave(popup);
      expect(document.activeElement).toBe(inside);
      expect(popup.inert).toBe(false);
      // Nothing was made inert, so the reopen has nothing to undo and moves no focus.
      await reopen(popup);
      expect(document.activeElement).toBe(inside);
    }
  });

  it("asks a finalFocus function once per close, and gives the popup that answer, then asks it again", async () => {
    opener();
    const target = opener("target");
    const answers = [target, null];
    const finalFocus = vi.fn(() => answers.shift());
    const { popup, given } = await mount(finalFocus);
    popup.querySelector("button")!.focus();
    await leave(popup);
    expect(document.activeElement).toBe(target);
    // An exit already under way asks nothing again.
    await leave(popup);
    expect(finalFocus).toHaveBeenCalledTimes(1);
    const asked = given.finalFocus as () => unknown;
    expect(asked()).toBe(target);
    expect(finalFocus).toHaveBeenCalledTimes(1);
    // Its next answer comes from the function itself.
    expect(asked()).toBe(null);
    expect(finalFocus).toHaveBeenCalledTimes(2);
  });

  it("on a reopen mid-exit, stops being inert and focuses the first control, as a normal open does", async () => {
    opener();
    const { popup } = await mount(
      undefined,
      undefined,
      <>
        <p>text</p>
        <button>first</button>
        <button>second</button>
      </>,
    );
    popup.querySelector("button")!.focus();
    await leave(popup);
    const first = popup.querySelector("button")!;
    const focus = vi.spyOn(first, "focus");
    await reopen(popup);
    expect(popup.inert).toBe(false);
    expect(document.activeElement).toBe(first);
    // Reopening never scrolls the page to the control.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("stops watching a popup once it unmounts", async () => {
    opener();
    const { popup, unmount } = await mount(undefined);
    await unmount();
    await leave(popup);
    expect(popup.inert).toBe(false);
  });

  it("on a reopen, focuses initialFocus's element, the popup itself when it has no control, or nothing when initialFocus says false", async () => {
    opener();
    const wanted = { current: null as HTMLElement | null };
    const named = await mount(
      undefined,
      wanted,
      <>
        <button>first</button>
        <button
          ref={(element) => {
            wanted.current = element;
          }}
        >
          wanted
        </button>
      </>,
    );
    named.popup.querySelector("button")!.focus();
    await leave(named.popup);
    await reopen(named.popup);
    expect(document.activeElement).toBe(wanted.current);

    const back = opener();
    const bare = await mount(undefined, () => true, <p>no control</p>);
    bare.popup.focus();
    await leave(bare.popup);
    expect(document.activeElement).toBe(back);
    await reopen(bare.popup);
    expect(document.activeElement).toBe(bare.popup);

    const stay = opener();
    const none = await mount(undefined, false);
    none.popup.querySelector("button")!.focus();
    await leave(none.popup);
    await reopen(none.popup);
    expect(none.popup.inert).toBe(false);
    expect(document.activeElement).toBe(stay);
  });
});
