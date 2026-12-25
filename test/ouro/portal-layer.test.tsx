import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Button } from "~/components/ouro/button/button";
import { Dialog } from "~/components/ouro/dialog/dialog";
import { Menu, MenuItem } from "~/components/ouro/menu/menu";
import { Sheet } from "~/components/ouro/sheet/sheet";
import { TabBar } from "~/components/ouro/tab-bar/tab-bar";
import { OuroProvider } from "~/lib/ouro/ouro-provider";
import { act } from "~/lib/ouro/testing/act";

// Ouro UI's dialogs and sheets render into <body> inside a portal that stacks at --ouro-layer, 50 by
// default, which only ties with the phone tab bar (z-50). Spoonjoy raises the token to 60 in its own
// :root rule (app/styles/tailwind.css), below its toasts (z-80). These render the real Ouro components,
// so a renamed portal or a dropped token fails here, not only in the journey. The tab bar is added
// after the portal, so at a tie it would win by DOM order: only the raised layer keeps the sheet on top.
// This runs in real browsers (vitest.ouro.config.ts loads app/styles/tailwind.css).

const roots: Root[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.innerHTML = "";
});

async function render(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
}

const noop = () => undefined;

const overlays = [
  {
    name: "Dialog",
    portal: "dialog-portal",
    node: (
      <Dialog title="Save to cookbook" presentation="dialog" open onOpenChange={noop}>
        Weeknights
      </Dialog>
    ),
  },
  {
    name: "Sheet",
    portal: "sheet-portal",
    node: (
      <Sheet title="Save to cookbook" open onOpenChange={noop}>
        Weeknights
      </Sheet>
    ),
  },
];

const fixedStrip = (id: string, zIndex: number) => {
  const strip = document.createElement("div");
  strip.id = id;
  strip.style.cssText = `position: fixed; inset: auto 0 0 0; height: 80px; z-index: ${zIndex}`;
  return strip;
};

const atBottom = () => document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 10);

it("raises --ouro-layer to 60 in Spoonjoy's stylesheet", () => {
  expect(getComputedStyle(document.documentElement).getPropertyValue("--ouro-layer").trim()).toBe("60");
});

it.each(overlays)("lifts Ouro UI's $name portal to z-60, above the phone tab bar", async ({ portal, node }) => {
  await render(node);
  document.body.append(fixedStrip("tab-bar", 50));

  const rendered = document.querySelector<HTMLElement>(`[data-ouro="${portal}"]`);
  expect(rendered).not.toBeNull();
  expect(getComputedStyle(rendered!).zIndex).toBe("60");
  expect(getComputedStyle(rendered!).position).toBe("relative");
  expect(rendered!.contains(atBottom())).toBe(true);
});

it.each(overlays)("keeps Spoonjoy's toasts above Ouro UI's $name", async ({ portal, node }) => {
  await render(node);
  document.body.append(fixedStrip("toast", 80));

  expect(document.querySelector(`[data-ouro="${portal}"]`)).not.toBeNull();
  expect(atBottom()?.id).toBe("toast");
});

// Last, because it clicks: after a press, Ouro UI warns about a dialog that mounts already open, as the ones above do.
it("opens a menu above the phone tab bar, though it renders inside <main>, before the bar (app/root.tsx)", async () => {
  const main = document.createElement("main");
  document.body.append(main);
  await render(
    <OuroProvider portalContainer={{ current: main }}>
      <TabBar label="Spoonjoy navigation" currentPath="/" hideFrom="never" className="sj-tab-bar" items={[{ label: "Home", href: "/", icon: <svg /> }]} />
      <Menu trigger={<Button>More</Button>}>
        <MenuItem onClick={noop}>Print and layout</MenuItem>
      </Menu>
    </OuroProvider>,
  );

  await userEvent.click(page.getByRole("button", { name: "More" }));
  await expect.element(page.getByRole("menuitem", { name: "Print and layout" })).toBeVisible();

  const layer = (element: Element) => Number(getComputedStyle(element).zIndex);
  const portal = main.querySelector('[data-ouro="menu-portal"]')!;
  const bar = [...document.querySelectorAll(".sj-tab-bar, .sj-tab-bar *")].find((element) => getComputedStyle(element).position === "fixed")!;
  expect(layer(bar)).toBe(50);
  expect(layer(portal)).toBe(60);
});
