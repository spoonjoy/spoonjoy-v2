import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listButtonPress } from "~/lib/ouro/list-button-press";
import { holdPageAtPress } from "~/lib/ouro/page-scroll-hold";
import { act } from "~/lib/ouro/testing/act";

const hosts: Array<{ host: HTMLElement; root: Root }> = [];

/** Two buttons with the props under test; the first says to ignore a Space with `ignoreSpace`. */
async function buttons({ ignoreSpace = false } = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  hosts.push({ host, root });
  await act(async () =>
    root.render(
      <>
        <div onKeyDownCapture={(event) => (ignoreSpace || event.key === "Escape") && event.preventDefault()}>
          <button type="button" {...listButtonPress}>One</button>
        </div>
        <button type="button" {...listButtonPress}>Two</button>
      </>,
    ),
  );
  const [one, two] = [...host.querySelectorAll("button")] as [HTMLButtonElement, HTMLButtonElement];
  return { one, two };
}

/** Sends one key event and says whether the button let it through. */
function sends(target: HTMLElement, type: "keydown" | "keyup", key: string, repeat = false) {
  const event = new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return !event.defaultPrevented;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { host, root } of hosts.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
});

describe("listButtonPress", () => {
  it.each(["Enter", " "])("lets a fresh %s through and stops its repeats", async (key) => {
    const { one } = await buttons();
    expect(sends(one, "keydown", key)).toBe(true);
    expect(sends(one, "keydown", key, true)).toBe(false);
    expect(sends(one, "keyup", key)).toBe(true);
  });

  it("leaves another key's repeats and its release alone", async () => {
    const { one } = await buttons();
    expect(sends(one, "keydown", "ArrowDown", true)).toBe(true);
    expect(sends(one, "keyup", "ArrowDown")).toBe(true);
    expect(sends(one, "keyup", "Enter")).toBe(true);
  });

  it("keeps a held Space through another key's press and release", async () => {
    const { one } = await buttons();
    sends(one, "keydown", " ");
    sends(one, "keydown", "Shift");
    sends(one, "keyup", "Shift");
    // A key the page prevents, such as its own shortcut, is not the Space either.
    expect(sends(one, "keydown", "Escape")).toBe(false);
    expect(sends(one, "keyup", " ")).toBe(true);
  });

  it("stops a Space release whose press began elsewhere: nowhere, on another button, or as a repeat", async () => {
    const { one, two } = await buttons();
    expect(sends(one, "keyup", " ")).toBe(false);
    sends(two, "keydown", " ");
    expect(sends(one, "keyup", " ")).toBe(false);
    sends(one, "keydown", " ", true);
    expect(sends(one, "keyup", " ")).toBe(false);
  });

  it("does not take an Enter press for the start of a Space press", async () => {
    const { one } = await buttons();
    sends(one, "keydown", "Enter");
    expect(sends(one, "keyup", " ")).toBe(false);
  });

  it("forgets a Space press at its release, and when focus leaves", async () => {
    const { one } = await buttons();
    sends(one, "keydown", " ");
    sends(one, "keyup", " ");
    expect(sends(one, "keyup", " ")).toBe(false);
    one.focus();
    sends(one, "keydown", " ");
    one.blur();
    expect(sends(one, "keyup", " ")).toBe(false);
  });

  it("does not count a Space press the app prevented", async () => {
    const { one } = await buttons({ ignoreSpace: true });
    sends(one, "keydown", " ");
    expect(sends(one, "keyup", " ")).toBe(false);
  });

  it("holds the page from a pointer's press and a key's first press, not from its repeats", async () => {
    const pointer = vi.spyOn(holdPageAtPress.listButton, "onPointerDown");
    const press = vi.spyOn(holdPageAtPress.listButton, "onKeyDown");
    const { one } = await buttons();
    one.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(pointer).toHaveBeenCalledOnce();
    sends(one, "keydown", "Enter");
    sends(one, "keydown", "Enter", true);
    expect(press).toHaveBeenCalledOnce();
    // An arrow key opens a list at a repeat too.
    sends(one, "keydown", "ArrowDown", true);
    expect(press).toHaveBeenCalledTimes(2);
  });
});
