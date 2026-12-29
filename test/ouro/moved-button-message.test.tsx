import { useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider, useFetcher } from "react-router";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { MobileNavToaster } from "~/components/navigation/mobile-nav";
import { RecipeBuilder } from "~/components/recipe/RecipeBuilder";
import { keepPageWhenLost } from "~/lib/lost-request";
import { act } from "~/lib/ouro/testing/act";
import { toast } from "~/lib/ouro/toast";

// "No answer from Spoonjoy" and a pressed button that the page moves under it afterwards, with Spoonjoy's stylesheet.
// The unit tests in test/lib/pressed-controls.test.tsx lay nothing out.

let root: Root | undefined;
let loseAnswer: () => void;
let stopSaving: () => void;
const { innerWidth: width, innerHeight: height } = window;

afterEach(async () => {
  await act(async () => { toast.dismiss(); root?.unmount(); });
  root = undefined;
  document.body.innerHTML = "";
  await page.viewport(width, height);
});

const recipe = { id: "r1", title: "Lemon rice", description: "", servings: "4", steps: [] };

/** Edit recipe's form. In the app the message can be drawn before React Router has said the save is over; here the test says when it is. */
function EditPage() {
  const { submit } = useFetcher();
  const [saving, setSaving] = useState(false);
  useEffect(() => { stopSaving = () => setSaving(false); }, []);
  return (
    <>
      <div data-testid="above" style={{ height: 1000 }} />
      <RecipeBuilder recipe={recipe} loading={saving} onSave={() => { setSaving(true); void submit({}, { method: "post" }); }} />
      <div style={{ height: 1000 }} />
      <MobileNavToaster isAuthenticated />
    </>
  );
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const message = () => find('[data-ouro-toast-id="lost-request"]');
const save = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Save recipe")!;
const frame = () => new Promise(requestAnimationFrame);

/** How much of the button the message is over, in px down. 0 when it is clear of it. */
function covered() {
  const [over, under] = [message().getBoundingClientRect(), save().getBoundingClientRect()];
  if (over.left >= under.right || over.right <= under.left) return 0;
  return Math.max(0, Math.min(over.bottom, under.bottom) - Math.max(over.top, under.top));
}

function takesPress() {
  const { left, top, width: across, height: down } = save().getBoundingClientRect();
  return save().contains(document.elementFromPoint(left + across / 2, top + down / 2));
}

const messageSettled = () => expect.poll(() => {
  const shown = message();
  return Boolean(shown && !shown.hasAttribute("data-starting-style") && shown.getAnimations().length === 0);
}).toBe(true);

/** Shows the page in a window of this size, with Save recipe this far above the window's bottom. */
async function showPage(across: number, down: number, fromBottom: number) {
  await page.viewport(across, down);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const unanswered = () => new Promise((_, reject) => { loseAnswer = () => reject(new TypeError("Failed to fetch")); });
  const router = createMemoryRouter(
    [{ path: "*", element: <EditPage />, action: (args) => keepPageWhenLost({ ...args, serverAction: unanswered as never }) }],
    { initialEntries: ["/recipes/r1/edit"] },
  );
  await act(async () => root!.render(<RouterProvider router={router} />));
  await document.fonts.ready;
  window.scrollBy({ top: save().getBoundingClientRect().bottom - (down - fromBottom), behavior: "instant" });
}

const PLACES: [string, number, number, number][] = [
  ["a desktop window", 1280, 900, 19],
  ["a desktop window", 1280, 900, 24],
  ["a phone on its side", 734, 343, 19],
  ["a phone on its side", 734, 343, 24],
  ["an upright phone", 390, 844, 0],
  ["an upright phone", 390, 844, 10],
];

it.each(PLACES)("keeps Save recipe clear of the message once \"Saving recipe...\" has gone from above it, on %s, %i by %i, %i from its bottom", async (_, across, down, fromBottom) => {
  await showPage(across, down, fromBottom);
  const before = save().getBoundingClientRect().top;
  await act(async () => save().click());
  await expect.poll(() => save().getBoundingClientRect().top - before).toBeGreaterThan(30);

  await act(async () => loseAnswer());
  await messageSettled();
  await act(async () => stopSaving());
  await expect.poll(covered).toBe(0);
  await expect.poll(takesPress).toBe(true);
});

const MOVABLE = PLACES.filter(([, , , fromBottom]) => fromBottom > 0);

/** Moves the button down this far, with nothing added to the page, taken off it or resized. */
function moveDown(by: number) {
  Object.assign(save().parentElement!.style, { position: "relative", top: `${by}px` });
}

it.each(MOVABLE)("keeps it clear when only its place changes while the message shows, on %s, %i by %i, %i from its bottom", async (_, across, down, fromBottom) => {
  await showPage(across, down, fromBottom);
  await act(async () => save().click());
  await act(async () => { loseAnswer(); stopSaving(); });
  await messageSettled();
  await expect.poll(takesPress).toBe(true);
  await expect.poll(covered).toBe(0);
  const clearBy = message().getBoundingClientRect().top - save().getBoundingClientRect().bottom;
  expect(clearBy).toBeGreaterThanOrEqual(0);

  moveDown(clearBy + 30);
  expect(covered()).toBeGreaterThan(0);
  await expect.poll(covered).toBe(0);
  expect(takesPress()).toBe(true);
});

it.each(MOVABLE)("brings it back when one change moves it from above the message to past the window's bottom, on %s, %i by %i, %i from its bottom", async (_, across, down, fromBottom) => {
  await showPage(across, down, fromBottom);
  await act(async () => save().click());
  await act(async () => { loseAnswer(); stopSaving(); });
  await messageSettled();
  await expect.poll(takesPress).toBe(true);

  moveDown(300);
  expect(save().getBoundingClientRect().top).toBeGreaterThan(down);
  await expect.poll(takesPress).toBe(true);
  expect(covered()).toBe(0);
});

it.each(MOVABLE.filter(([, across]) => across > 700))("brings back a left-aligned one, which is beside the message, on %s, %i by %i, %i from its bottom", async (_, across, down, fromBottom) => {
  await showPage(across, down, fromBottom);
  Object.assign(save().style, { position: "relative", width: "120px", minWidth: "0" });
  save().style.left = `${24 - save().getBoundingClientRect().left}px`;
  await act(async () => save().click());
  await act(async () => { loseAnswer(); stopSaving(); });
  await messageSettled();
  await expect.poll(takesPress).toBe(true);
  expect(save().getBoundingClientRect().right).toBeLessThan(message().getBoundingClientRect().left);

  moveDown(300);
  expect(save().getBoundingClientRect().top).toBeGreaterThan(down);
  await expect.poll(takesPress).toBe(true);
});

it.each(MOVABLE)("keeps it clear after the page above the window has grown, which the browser scrolls for by itself, on %s, %i by %i, %i from its bottom", async (_, across, down, fromBottom) => {
  await showPage(across, down, fromBottom);
  await act(async () => save().click());
  await act(async () => { loseAnswer(); stopSaving(); });
  await messageSettled();
  await expect.poll(takesPress).toBe(true);

  const { scrollY } = window;
  find('[data-testid="above"]').style.height = "1200px";
  await expect.poll(() => window.scrollY).toBeGreaterThan(scrollY + 100);
  await expect.poll(takesPress).toBe(true);
  await frame();
  await frame();
  moveDown(message().getBoundingClientRect().top - save().getBoundingClientRect().bottom + 30);
  expect(covered()).toBeGreaterThan(0);
  await expect.poll(covered).toBe(0);
  expect(takesPress()).toBe(true);
});

it("leaves the page to a person who has scrolled the button under the message", async () => {
  await showPage(1280, 900, 24);
  await act(async () => save().click());
  await act(async () => { loseAnswer(); stopSaving(); });
  await messageSettled();
  await expect.poll(covered).toBe(0);
  window.scrollBy({ top: -40, behavior: "instant" });
  const { scrollY } = window;
  // Long enough for the page to have been measured again.
  for (let frames = 0; frames < 5; frames += 1) await frame();
  expect(covered()).toBeGreaterThan(0);
  expect(window.scrollY).toBe(scrollY);
});
