import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { loadSheet, sheetLoad, useLatchedSheet, useLoadedSheet } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// This file imports no sheet itself, so the sheet's code arrives only through sheet-loader.ts, as it does in an app whose
// first load leaves it out. Nothing has failed before the first load. That load is held, then fails, to show a failed load
// keeps the wide form and is tried again when a narrow window wants the sheet again.

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  await page.viewport(1280, 800);
});

const popup = () => document.querySelector<HTMLElement>("[data-ouro-presentation]");

function Latched({ wanted }: { wanted: boolean }) {
  const { asSheet } = useLatchedSheet(wanted, false);
  return <span data-as-sheet={String(asSheet)} />;
}

function Harness({ open, wanted }: { open: boolean | undefined; wanted?: boolean | undefined }) {
  const { sheet, failed } = useLoadedSheet(false);
  return (
    <>
      <output data-failed={String(failed)} data-loaded={String(sheet !== undefined)} />
      {wanted !== undefined && <Latched wanted={wanted} />}
      {open !== undefined && (
        <Dialog title="Edit recipe" open={open} onOpenChange={() => {}}>
          <input aria-label="Name" />
        </Dialog>
      )}
    </>
  );
}
const lastFailed = () => host?.querySelector("output")?.dataset.failed === "true";
const loaded = () => host?.querySelector("output")?.dataset.loaded === "true";
const asSheet = () => host?.querySelector("span")?.dataset.asSheet;

async function render(open: boolean | undefined, wanted?: boolean) {
  if (!root) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  await act(async () => root!.render(<Harness open={open} wanted={wanted} />));
}

describe("the sheet's code loads only once a narrow window could want it", () => {
  it("draws the wide form when the load fails, and tries again, and an overlay that opened before the code came keeps its form until it closes", async () => {
    await render(undefined);
    expect(lastFailed()).toBe(false);
    // Nothing asked for the code yet, so there is no load to wait on.
    expect(sheetLoad()).toBeUndefined();

    let fail: (error: Error) => void = () => {};
    const first = loadSheet(() => new Promise((_, reject) => (fail = reject)));
    expect(sheetLoad()).toBe(first);
    // Wanted but not here yet: still the wide form.
    await render(undefined, true);
    expect(asSheet()).toBe("false");
    await page.viewport(390, 844);
    await render(true);
    // Opened on a phone before the code came: nothing is drawn while it is awaited, so no wide form is latched.
    expect(popup()).toBeNull();
    // real clock: the wait is a set time on a load that never settles
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("dialog");
    await act(async () => {
      fail(new Error("made-up network failure"));
      await first.catch(() => {});
    });
    expect(lastFailed()).toBe(true);
    expect(sheetLoad()).toBeUndefined();
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("dialog");

    // A retry clears the failure as it starts, not when it ends.
    let failAgain: (error: Error) => void = () => {};
    let second: Promise<unknown> = Promise.resolve();
    await act(async () => void (second = loadSheet(() => new Promise((_, reject) => (failAgain = reject))).catch(() => {})));
    expect(lastFailed()).toBe(false);
    await act(async () => {
      failAgain(new Error("made-up network failure"));
      await second;
    });
    expect(lastFailed()).toBe(true);

    // Wanting the sheet again, as a window narrowed past 640px does, tries the load again.
    await page.viewport(1280, 800);
    await expect.poll(() => matchMedia("(min-width: 640px)").matches).toBe(true);
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await page.viewport(390, 844);
    await expect.poll(lastFailed).toBe(false);
    await act(async () => void (await loadSheet()));
    expect(loaded()).toBe(true);
    // The load that brought the code stays, so a wait on it ends at once.
    expect(sheetLoad()).toBe(loadSheet());
    expect(popup()?.getAttribute("data-ouro-presentation")).toBe("dialog");

    await render(false);
    await expect.poll(() => popup()).toBeNull();
    await render(true);
    await expect.poll(() => popup()?.getAttribute("data-ouro-presentation")).toBe("sheet");
  });

  it("loads the code once, and draws a sheet only where one is wanted", async () => {
    await act(async () => void (await loadSheet()));
    let calls = 0;
    await loadSheet(() => {
      calls++;
      return Promise.reject(new Error("made-up second load"));
    });
    expect(calls).toBe(0);

    await render(undefined, false);
    expect(asSheet()).toBe("false");
    await render(undefined, true);
    expect(asSheet()).toBe("true");
  });
});
