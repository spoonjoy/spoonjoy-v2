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

/** Each render's state: waiting (`w`), entering (`e`), or neither (`-`). */
const renders: string[] = [];

function Probe({ open }: { open: boolean }) {
  const { waiting, entering } = useLatchedSheet(true, open);
  renders.push(waiting ? "w" : entering ? "e" : "-");
  return null;
}

it("enters for one render once the code arrives after a wait, so the caller opens its sheet in the render after", async () => {
  let arrive!: () => void;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const loading = loadSheet(async () => {
    await held;
    return import("~/components/ouro/sheet/sheet-lazy");
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Probe open={false} />));
  await act(async () => root!.render(<Probe open />));
  expect(renders.at(-1)).toBe("w");
  await act(async () => {
    arrive();
    await loading;
  });
  await expect.poll(() => renders.at(-1)).toBe("-");
  // Repeats collapsed: each state the probe went through, in order.
  expect(renders.filter((state, index) => state !== renders[index - 1])).toEqual(["-", "w", "e", "-"]);
});
