import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { act } from "~/lib/ouro/testing/act";
import { Button } from "~/components/ouro/button/button";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { loadSheet } from "~/components/ouro/sheet/sheet-loader";

// Runs in the `touch` project. In a file of its own, so the sheet's code is held until this test lets it arrive.

let root: Root | undefined;
const host = document.createElement("div");
afterEach(async () => {
  await act(() => root?.unmount());
  host.remove();
});

it("shows the trigger busy and pressed while a tap waits for the sheet's code, then opens as a sheet that slides in", async () => {
  let arrive!: () => void;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const loading = loadSheet(async () => {
    await held;
    return import("~/components/ouro/sheet/sheet-lazy");
  });
  document.body.append(host);
  root = createRoot(host);
  await act(() =>
    root!.render(
      <Dialog title="Edit" presentation="auto" trigger={<Button>Edit</Button>}>
        <div>Body</div>
      </Dialog>,
    ),
  );
  const trigger = () => host.querySelector<HTMLElement>('[data-ouro="button"]')!;
  await commands.tap('[data-ouro="button"]');
  await expect.poll(() => trigger().getAttribute("aria-busy")).toBe("true");
  expect(document.querySelector("[data-ouro-presentation]")).toBeNull();
  // A resting button draws no wash layer, so a drawn one is the pressed look.
  await expect.poll(() => getComputedStyle(trigger()).backgroundImage).not.toBe("none");
  // Whether the sheet had its starting style each time it changed: mounted open, it would first draw at rest, with no entrance.
  const starts: boolean[] = [];
  const watch = new MutationObserver(() => {
    const sheet = document.querySelector('[data-ouro="sheet"]');
    if (sheet) starts.push(sheet.hasAttribute("data-starting-style"));
  });
  watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-starting-style"] });
  arrive();
  await act(() => loading);
  await expect.poll(() => document.querySelector("[data-ouro-presentation]")?.getAttribute("data-ouro-presentation")).toBe("sheet");
  await expect.poll(() => document.querySelector('[data-ouro="sheet"]')!.getAnimations({ subtree: true }).length).toBe(0);
  watch.disconnect();
  expect(starts[0]).toBe(true);
  expect(trigger().hasAttribute("aria-busy")).toBe(false);
});
