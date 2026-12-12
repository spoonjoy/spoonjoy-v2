import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { loadSheet, useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// Typed-in overlays that did not want the sheet when they opened, in a file of its own because the loader keeps one load for a whole file.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

function Probe({ open, wanted }: { open: boolean; wanted: boolean }) {
  const { asSheet } = useLatchedSheet(wanted, open, true);
  return <span data-as-sheet={String(asSheet)} />;
}

const read = () => host?.querySelector("span")?.dataset.asSheet;

it("is never the sheet on a wide screen, whether the code has arrived or the screen turns narrow while it is open", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open wanted={false} />));
  expect(read()).toBe("false");

  // The screen turns narrow with the code still held: nothing to draw yet.
  await act(async () => void loadSheet(async () => {
    await held;
    return import("~/components/ouro/sheet/sheet-lazy");
  }));
  await act(async () => root!.render(<Probe open wanted />));
  expect(read()).toBe("false");

  release();
  await act(async () => void (await loadSheet()));
  await act(async () => root!.render(<Probe open={false} wanted={false} />));
  await act(async () => root!.render(<Probe open wanted={false} />));
  expect(read()).toBe("false");
});
