import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { loadSheet, sheetLoad } from "~/components/ouro/sheet/sheet-loader";
import { act } from "~/lib/ouro/testing/act";

// In a file of its own because the loader keeps one load for a whole file, and here the first one fails.

const [width, height] = [window.innerWidth, window.innerHeight];
let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  await page.viewport(width, height);
});

const form = () => document.querySelector("[data-ouro-presentation]")?.getAttribute("data-ouro-presentation");
const draw = (open: boolean) =>
  act(async () =>
    root!.render(
      <Dialog title="Edit recipe" open={open} onOpenChange={() => {}}>
        <p>Pancakes</p>
      </Dialog>,
    ),
  );

it("asks for the sheet's code again when a dialog already on the page opens after a failed load", async () => {
  await page.viewport(390, 844);
  let fail: (error: Error) => void = () => {};
  const first = loadSheet(() => new Promise((_, reject) => (fail = reject)));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await draw(false);
  await act(async () => {
    fail(new Error("made-up network failure"));
    await first.catch(() => {});
  });
  expect(sheetLoad()).toBeUndefined();

  // Only the dialog asks from here on. It opens in its wide form at once, rather than wait on a load that just failed.
  await draw(true);
  expect(form()).toBe("dialog");
  await expect.poll(sheetLoad).toBeDefined();
  await act(async () => void (await sheetLoad()));
  // The code came while it was open, and the form a person is using never changes under them.
  expect(form()).toBe("dialog");

  await draw(false);
  await expect.poll(form).toBeUndefined();
  await draw(true);
  await expect.poll(form).toBe("sheet");
});
