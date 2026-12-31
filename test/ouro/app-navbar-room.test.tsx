// The signed-in desktop bar keeps its links at 1280px, on every page they lead to. Navbar folds the
// links behind Menu when they need more room than the bar has, and, once folded, shows them again
// only when they fit with room to spare (willOverflow). It measures when the page hydrates, which
// can come before or after the web fonts arrive, so a bar whose links only just fit showed them on
// one run and folded them on the next (main's Journeys run 49717570653, HX census cookbooks-newbie).
// So the links must fit under the app's own fonts, in Chromium and WebKit, with room to spare: more
// than Navbar's margin, since the same text renders a few pixels wider on one system than another
// (the links fit here with 11px to spare, and folded on CI's Linux).
import "~/styles/fonts.css";
import { act, cleanup, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { AppNavbar } from "~/components/navigation/app-navbar";
import { ColorSchemeProvider } from "~/lib/ouro/color-scheme";

afterEach(cleanup);

/** Room the links keep spare: Navbar's own margin for showing folded links again, and the difference between systems. */
const SPARE = 32;

// The signed-in count starts empty and arrives after the bar has drawn (useCookingNow), so a test can change it on the
// same bar.
const cookingNow = { count: 0, listeners: new Set<() => void>() };

function setCookingNow(count: number) {
  cookingNow.count = count;
  for (const listener of cookingNow.listeners) listener();
}

function subscribe(listener: () => void) {
  cookingNow.listeners.add(listener);
  return () => cookingNow.listeners.delete(listener);
}

function Bar() {
  const count = useSyncExternalStore(subscribe, () => cookingNow.count);
  return <ColorSchemeProvider storageKey="spoonjoy-theme"><AppNavbar userId="user-1" cookingNowCount={count} /></ColorSchemeProvider>;
}

async function renderBarAt(path: string, cookingNowCount = 0) {
  await page.viewport(1280, 720);
  cookingNow.count = cookingNowCount;
  const router = createMemoryRouter(
    [{ path: "*", element: <Bar /> }],
    { initialEntries: [path] },
  );
  const { container } = render(<RouterProvider router={router} />);
  await document.fonts.ready;
  return container;
}

/** The room Navbar gives the links, and the width they take (the list's own width only grows to fit them). */
function linksAndRoom(container: HTMLElement) {
  const slot = container.querySelector<HTMLElement>("[data-ouro-navbar-links]")!;
  const list = slot.querySelector("ul")!;
  const menu = container.querySelector<HTMLElement>('button[aria-label="Menu"]')!;
  const needed = Math.ceil(list.lastElementChild!.getBoundingClientRect().right - list.getBoundingClientRect().left);
  return { needed, room: slot.clientWidth + menu.offsetWidth };
}

describe("the signed-in desktop bar at 1280px", () => {
  // With a recipe in progress the bar also carries "Cooking · N", and a cook is the one who wants Plan and Shopping List
  // one click away. A cook's list holds up to 50 recipes (cooking-now.server.ts), so the pill can carry two digits.
  it.each([0, 1, 50])("shows every link on each of their pages, with room to spare, with %i in Cooking now", async (cooking) => {
    const hrefs = [...(await renderBarAt("/", cooking)).querySelectorAll("[data-ouro-navbar-links] a")].map((link) => link.getAttribute("href")!);
    cleanup();
    expect(hrefs).toHaveLength(9);

    for (const href of hrefs) {
      const container = await renderBarAt(href, cooking);
      const { needed, room } = linksAndRoom(container);
      expect(room - needed, `${href}: the links take ${needed}px of the bar's ${room}px`).toBeGreaterThanOrEqual(SPARE);
      await expect.element(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Kitchen", exact: true })).toBeVisible();
      cleanup();
    }
  });

  it.each(["/", "/plan", "/shopping-list", "/account/settings"])("keeps Plan in the bar at %s when Cooking now fills in after the bar has drawn", async (path) => {
    await renderBarAt(path);
    const plan = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Plan", exact: true });
    await expect.element(plan).toBeVisible();

    await act(async () => setCookingNow(50));
    await expect.element(page.getByTestId("cooking-now-pill")).toBeVisible();
    await expect.element(plan).toBeVisible();
  });
});
