import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider, useFetcher } from "react-router";
import { afterEach, expect, it } from "vitest";
import { commands, page } from "vitest/browser";
import { MobileNavToaster } from "~/components/navigation/mobile-nav";
import { ConfirmDialog } from "~/components/ouro/dialog/confirm-dialog";
import { keepPageWhenLost } from "~/lib/lost-request";
import { act } from "~/lib/ouro/testing/act";
import { toast } from "~/lib/ouro/toast";

// A confirm box that is open while "No answer from Spoonjoy" is up, with Spoonjoy's stylesheet. The unit tests in
// test/lib/pressed-controls.test.tsx lay nothing out.

let root: Root | undefined;
let loseAnswer: () => void;
const { innerWidth: width, innerHeight: height } = window;

afterEach(async () => {
  await commands.throttleCpu(1);
  await act(async () => { toast.dismiss(); root?.unmount(); });
  root = undefined;
  document.body.innerHTML = "";
  await page.viewport(width, height);
});

const LONG = "This removes the step and everything it uses from the recipe. ".repeat(8);

function StepPage({ description }: { description: string }) {
  const [asking, setAsking] = useState(false);
  const { submit } = useFetcher();
  return (
    <>
      <button type="button" onClick={() => setAsking(true)}>Delete</button>
      <button type="button" onClick={() => { void submit({}, { method: "post" }); }}>Save</button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Delete step"
        description={description}
        confirmLabel="Confirm"
        onConfirm={() => { void submit({}, { method: "post" }); }}
      />
      <MobileNavToaster isAuthenticated />
    </>
  );
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const part = (name: string) => find(`[data-ouro-confirm] [data-ouro-part="${name}"]`)!;
const message = () => find('[data-ouro-toast-id="lost-request"]')!;
const settled = (selector: string) => expect.poll(() => {
  const element = find(selector);
  return Boolean(element && !element.hasAttribute("data-starting-style") && element.getAnimations().length === 0);
}).toBe(true);

/** Whether a press on the middle of this reaches it. */
function takesPress(element: HTMLElement) {
  const { left, top, width: across, height: down } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + across / 2, top + down / 2));
}

function covers(over: HTMLElement, under: HTMLElement) {
  const [a, b] = [over.getBoundingClientRect(), under.getBoundingClientRect()];
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Shows the page in a window of this size. Its requests wait for `loseAnswer`. */
async function showPage(across: number, down: number, path: string, description: string) {
  await page.viewport(across, down);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const unanswered = () => new Promise((_, reject) => { loseAnswer = () => reject(new TypeError("Failed to fetch")); });
  const router = createMemoryRouter(
    [{
      path: "*",
      element: <StepPage description={description} />,
      action: (args) => keepPageWhenLost({ ...args, serverAction: unanswered as never }),
    }],
    { initialEntries: [path] },
  );
  await act(async () => root!.render(<RouterProvider router={router} />));
  return (name: string) => [...host.querySelectorAll("button")].find((button) => button.textContent === name)!;
}

async function expectBothPressable() {
  for (const name of ["cancel", "confirm"]) {
    // Only a box longer than the room above the message has anywhere to scroll.
    part(name).scrollIntoView({ block: "nearest" });
    await expect.poll(() => takesPress(part(name)), name).toBe(true);
  }
}

const SIZES: [string, number, number, string, string][] = [
  ["a phone on its side, on Edit recipe", 734, 343, "/recipes/1/edit", "Delete this step?"],
  ["a phone on its side, on a page with the tab bar", 734, 343, "/", "Delete this step?"],
  ["a phone on its side, with a long question", 734, 343, "/", LONG],
  ["an upright phone", 390, 664, "/", "Delete this step?"],
  ["a short upright phone, with a long question", 320, 480, "/", LONG],
  ["a desktop window", 1280, 800, "/", "Delete this step?"],
];

// On a slow phone the first box closes while the message is on its way to the window's top, clear of Cancel.
const REOPENED: [...(typeof SIZES)[number], slowed?: number][] = [
  ...SIZES,
  ["a slow phone on its side, with a long question", 734, 343, "/", LONG, 6],
  ["a slow, short upright phone, with a long question", 320, 480, "/", LONG, 6],
];

// The toaster is raised over the tab bar on "/", below 1024 across, and not on a recipe's edit page.
it.each(REOPENED)("keeps a box opened again, and its buttons, clear of the message on %s", async (_, across, down, path, description, slowed = 1) => {
  await commands.throttleCpu(slowed);
  const button = await showPage(across, down, path, description);
  await act(async () => button("Delete").click());
  await settled("[data-ouro-confirm]");
  await act(async () => part("confirm").click());
  await act(async () => loseAnswer());
  await settled('[data-ouro-toast-id="lost-request"]');
  await expect.poll(() => find("[data-ouro-confirm]")).toBeNull();

  await act(async () => button("Delete").click());
  await settled("[data-ouro-confirm]");
  await expect.poll(() => covers(message(), find("[data-ouro-confirm]")!)).toBe(false);
  expect(message().checkVisibility()).toBe(true);
  await expectBothPressable();

  await act(async () => toast.dismiss());
  await expect.poll(message).toBeNull();
  await expectBothPressable();
});

it.each(SIZES)("keeps the button with focus in reach when the message comes while the box is open, on %s", async (_, across, down, path, description) => {
  const button = await showPage(across, down, path, description);
  await act(async () => button("Save").click());
  await act(async () => button("Delete").click());
  await settled("[data-ouro-confirm]");
  await expect.poll(() => document.activeElement).toBe(part("cancel"));

  await act(async () => loseAnswer());
  await settled('[data-ouro-toast-id="lost-request"]');
  await expect.poll(() => covers(message(), find("[data-ouro-confirm]")!)).toBe(false);
  await expect.poll(() => takesPress(part("cancel"))).toBe(true);
  await expectBothPressable();
});
