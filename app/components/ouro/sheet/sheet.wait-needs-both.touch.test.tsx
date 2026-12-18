import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { loadSheet, useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// Held in a file of its own because the loader keeps one load for a whole file.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

function Probe({ open, wanted }: { open: boolean; wanted: boolean }) {
  const { waiting } = useLatchedSheet(wanted, open);
  return <span data-waiting={String(waiting)} />;
}

const read = () => host?.querySelector("span")?.dataset.waiting;

it("holds an opening only while the overlay is open and wants the sheet, with the code still on its way", async () => {
  const held = new Promise<never>(() => {});
  await act(async () => void loadSheet(() => held).catch(() => {}));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open wanted />));
  expect(read()).toBe("true");
  await act(async () => root!.render(<Probe open={false} wanted />));
  expect(read()).toBe("false");
  await act(async () => root!.render(<Probe open wanted={false} />));
  expect(read()).toBe("false");
});
