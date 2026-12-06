import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { Combobox } from "~/components/ouro/combobox/combobox";
import { loadSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// Runs in the `touch` project: Chromium as a phone with a coarse pointer. In a file of its own, so the sheet's code is
// not here until this test lets it arrive (sheet-loader.ts keeps it for the page).

let root: Root | undefined;
const host = document.createElement("div");
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it("gives a custom field that was never focused the sheet's form once the sheet's code arrives", async () => {
  let arrive!: () => void;
  const held = loadSheet(() => new Promise((resolve) => (arrive = () => resolve(import("~/components/ouro/sheet/sheet")))));
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Combobox label="Herb" items={["Basil", "Chives", "Dill"]} allowCustomValue />));

  await act(async () => {
    arrive();
    await held;
  });

  await commands.tap("[data-ouro-combobox-trigger]");
  await expect.poll(() => document.querySelector('[data-ouro="sheet"]')).not.toBeNull();
});
