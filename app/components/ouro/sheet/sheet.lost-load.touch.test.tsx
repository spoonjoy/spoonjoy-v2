import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { loadSheet, useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// A held load that fails, in a file of its own because the loader keeps one load for a whole file.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

function Probe({ open }: { open: boolean }) {
  const { asSheet, waiting } = useLatchedSheet(true, open);
  return <span data-as-sheet={String(asSheet)} data-waiting={String(waiting)} />;
}

const read = () => host?.querySelector("span")?.dataset;

it("stops waiting the moment the sheet's code fails to load, without running out the wait", async () => {
  let fail!: (error: Error) => void;
  const load = loadSheet(() => new Promise((_, reject) => (fail = reject)));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  expect(read()?.waiting).toBe("true");

  await act(async () => {
    fail(new Error("made-up network failure"));
    await load.catch(() => {});
  });
  expect(read()?.waiting).toBe("false");
  expect(read()?.asSheet).toBe("false");

  // A later load that succeeds does not turn the open overlay into a sheet: it keeps the wide form until it closes.
  await act(async () => void (await loadSheet(() => import("~/components/ouro/sheet/sheet-lazy"))));
  expect(read()?.asSheet).toBe("false");
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  expect(read()?.asSheet).toBe("true");
});
