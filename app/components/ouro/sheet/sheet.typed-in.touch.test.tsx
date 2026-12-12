import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { loadSheet, useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// A held load, in a file of its own because the loader keeps one load for a whole file.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

function Probe({ open }: { open: boolean }) {
  const { asSheet, waiting } = useLatchedSheet(true, open, true);
  return <span data-as-sheet={String(asSheet)} data-waiting={String(waiting)} />;
}

const read = () => host?.querySelector("span")?.dataset;

it("keeps the form an overlay opened in while a person types in it, never waiting, and takes the sheet at the next open", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => void loadSheet(async () => {
    await held;
    return import("~/components/ouro/sheet/sheet-lazy");
  }));
  await act(async () => root!.render(<Probe open />));
  expect(read()?.waiting).toBe("false");
  expect(read()?.asSheet).toBe("false");

  release();
  await act(async () => void (await loadSheet()));
  expect(read()?.asSheet).toBe("false");

  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  expect(read()?.asSheet).toBe("true");
});
