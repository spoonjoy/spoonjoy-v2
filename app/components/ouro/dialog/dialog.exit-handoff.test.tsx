import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

// Runs in Chromium and WebKit. Once a person closes an overlay it is gone to them: during its exit the popup is
// inert and focus is back on the opener, so Tab and a screen reader never reach the fading layer.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  document.getElementById("exit-hold")?.remove();
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
});

async function mount(node: React.ReactNode) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(node));
}

const popup = () => document.querySelector<HTMLElement>('[data-ouro="dialog"], [data-ouro="sheet"]');

/** Holds every transition of an open overlay at its start, so its exit stays on screen. */
function holdExit() {
  const hold = document.createElement("style");
  hold.id = "exit-hold";
  hold.textContent = '[data-ouro="dialog"], [data-ouro="sheet"], [data-ouro="dialog-backdrop"], [data-ouro="sheet-backdrop"] { transition-duration: 60s !important; }';
  document.head.append(hold);
}

async function closeAndCheck(opener: () => HTMLElement) {
  await expect.poll(() => popup()?.contains(document.activeElement) ?? false).toBe(true);
  await expect.poll(() => popup()!.getAnimations().length).toBe(0);
  holdExit();
  const leaving = popup()!;
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => leaving.hasAttribute("data-ending-style")).toBe(true);
  await expect.poll(() => document.activeElement).toBe(opener());
  expect(leaving.inert).toBe(true);
  const leaked: Element[] = [];
  const onFocusIn = (event: FocusEvent) => {
    if (leaving.contains(event.target as Node)) leaked.push(event.target as Element);
  };
  document.addEventListener("focusin", onFocusIn, true);
  try {
    for (let press = 0; press < 4; press++) await pressTab();
  } finally {
    document.removeEventListener("focusin", onFocusIn, true);
  }
  expect(leaked).toEqual([]);
}

describe("an overlay's exit", () => {
  for (const presentation of ["dialog", "sheet"] as const) {
    it(`hands focus to the opener and goes inert as a ${presentation} starts to leave`, async () => {
      await mount(
        <Dialog title="Hand off" presentation={presentation} trigger={<Button>Open it</Button>}>
          <Button>First action</Button>
          <Button>Second action</Button>
        </Dialog>,
      );
      const opener = () => [...document.querySelectorAll<HTMLElement>('[data-ouro="button"]')].find((element) => element.textContent === "Open it")!;
      await userEvent.click(opener());
      await closeAndCheck(opener);
    });
  }

});
