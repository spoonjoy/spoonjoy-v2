import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadSheet, sheetWaitMs, useLatchedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// A held load that never arrives and one that arrives in time, in a file of its own because the loader keeps one load for a whole file.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  host?.remove();
});

function Probe({ open }: { open: boolean }) {
  const { asSheet, waiting } = useLatchedSheet(true, open);
  return <span data-as-sheet={String(asSheet)} data-waiting={String(waiting)} />;
}

const read = () => host?.querySelector("span")?.dataset;
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

it("waits exactly the wait for a sheet's code, then opens in its wide form, and a wait that was met runs no clock", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let arrive!: () => void;
  const held = loadSheet(() => new Promise((resolve) => (arrive = () => resolve(import("~/components/ouro/sheet/sheet-lazy")))));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  await advance(sheetWaitMs - 1);
  expect(read()?.waiting).toBe("true");
  await advance(1);
  expect(read()?.waiting).toBe("false");
  expect(read()?.asSheet).toBe("false");

  // Closed and reopened, the code arrives within the wait: it opens as the sheet and stays one past the wait.
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  await act(async () => {
    arrive();
    await held;
  });
  expect(read()?.asSheet).toBe("true");
  await advance(sheetWaitMs * 2);
  expect(read()?.asSheet).toBe("true");
});
