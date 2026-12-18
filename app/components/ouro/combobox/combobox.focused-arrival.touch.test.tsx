import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { loadSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// Runs in the `touch` project, in a file of its own so the sheet's code is not here until this test lets it arrive.

let root: Root | undefined;
const host = document.createElement("div");
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it("keeps a focused, closed field's input and focus when the sheet's code arrives", async () => {
  let arrive!: () => void;
  const held = loadSheet(() => new Promise((resolve) => (arrive = () => resolve(import("~/components/ouro/sheet/sheet")))));
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Combobox label="Herb" items={["Basil", "Chives", "Dill"]} />));
  const input = host.querySelector<HTMLInputElement>('input[data-ouro-part="input"]')!;
  await act(async () => input.focus());
  await act(async () => {
    arrive();
    await held;
  });

  expect(input.isConnected).toBe(true);
  expect(document.activeElement).toBe(input);
});
