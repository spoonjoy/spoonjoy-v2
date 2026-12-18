import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { loadSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// Runs in the `touch` project: Chromium as a phone with a coarse pointer. In a file of its own, so the sheet's code is
// not here until this test lets it arrive (sheet-loader.ts keeps it for the page); combobox.custom-arrival.touch.test.tsx
// holds the same for a field that takes custom text.

let root: Root | undefined;
const host = document.createElement("div");
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it("keeps an open picker's input, focus and text when the sheet's code arrives while it is typed in", async () => {
  let arrive!: () => void;
  const held = loadSheet(() => new Promise((resolve) => (arrive = () => resolve(import("~/components/ouro/sheet/sheet")))));
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Combobox label="Herb" items={["Basil", "Chives", "Dill"]} />));
  const input = host.querySelector<HTMLInputElement>('input[data-ouro-part="input"]')!;
  let clicked = false;
  input.addEventListener("click", () => (clicked = true), { once: true });
  await commands.tap('input[data-ouro-part="input"]');
  // A tap's compatibility mouse events can land after the command resolves; one that lands after Escape would reopen the list.
  await expect.poll(() => clicked).toBe(true);
  await userEvent.type(input, "Ba");
  await expect.poll(() => document.querySelector('[role="listbox"]')).not.toBeNull();

  await act(async () => {
    arrive();
    await held;
  });

  expect(input.isConnected).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Ba");
  expect(document.querySelector('[data-ouro="sheet"]')).toBeNull();
  expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["Basil"]);
  await userEvent.type(input, "s");
  expect(input.value).toBe("Bas");

  // Closed and left, the field takes the sheet's form: the next open is the sheet.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector('[role="listbox"]')).toBeNull();
  await act(async () => input.blur());
  await commands.tap("[data-ouro-combobox-trigger]");
  await expect.poll(() => document.querySelector('[data-ouro="sheet"]')).not.toBeNull();
});
